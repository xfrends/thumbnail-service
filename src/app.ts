import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { renderSVG } from 'uqr';
import { z } from 'zod';
import { Auth, clientOf, CLOSED, newTotpSecret, same, SESSION_DAYS, TOTP_SECRET } from './auth.ts';
import { BASE, brandCreate, brandPatch, FONTS, inlineBrand, withCleanLogos, type Brand } from './brand.ts';
import type { Config } from './config.ts';
import { apiDocs } from './docs.ts';
import { extractDesign } from './extract.ts';
import { AppError } from './errors.ts';
import { convert, FORMATS, renderPreview, type Format } from './render.ts';
import { ThumbnailService } from './service.ts';
import { Settings } from './settings.ts';
import { isUpload, type Store, type Thumbnail } from './store.ts';
import { findTemplate, templates } from './templates.ts';

const COOKIE = 'thumbnail_session';
const text = (max: number) => z.string().trim().min(1).max(max);
const newPassword = z.string().min(12, 'must have at least 12 characters').max(200);
const secret = z.string().min(1).max(200);
const address = z.string().trim().max(200).pipe(z.email('invalid email'));
const optional = <T extends z.ZodType>(schema: T) => schema.nullish().transform((value) => value ?? undefined);

const platformKey = z.string().trim().min(1).max(500).regex(/^[\x21-\x7e]+$/, 'contains invalid characters');

const MAX_IMAGE = 10 * 1024 * 1024;
/** A file from a form, or base64 (a data: URL is fine) in JSON. Whether it is a picture is checked when it is read. */
const upload = z.union([
  z.instanceof(File).refine(({ size }) => size <= MAX_IMAGE).transform(async (file) => Buffer.from(await file.arrayBuffer())),
  z.string().transform((value) => value.replace(/^data:[^,]*,/, '').trim()).pipe(z.string().min(1).max(Math.ceil(MAX_IMAGE / 3) * 4).regex(/^[\w+/=\s-]+$/)).transform((value) => Buffer.from(value, 'base64')),
], 'must be a file or base64, 10 MB or smaller');

const createBody = z.strictObject({
  title: text(200), summary: optional(z.string().trim().max(1000)),
  category: optional(z.string().trim().max(40)), tags: optional(z.array(text(60)).max(30)), template: optional(text(40)),
  brand: optional(z.union([text(40), inlineBrand])), image: optional(upload),
});
const versionBody = z.strictObject({ comment: optional(text(1000)), template: optional(text(40)), headline: optional(text(200)), from: optional(z.int().positive()), image: optional(upload), generate: optional(z.boolean()) });
const cloudflareBody = z.strictObject({ account_id: z.string().trim().toLowerCase().regex(/^[0-9a-f]{32}$/, 'must be 32 hex characters'), api_token: optional(platformKey) });

/** Form fields as the JSON body would have them: empty ones left out, tags repeated or separated by commas. */
const fromForm = (form: FormData) => {
  const body: Record<string, unknown> = {};
  form.forEach((value, name) => {
    if (value === '' || (value instanceof File && !value.size && !value.name)) return; // a file input left empty
    if (name === 'tags' && typeof value === 'string') body.tags = [...(body.tags as string[] | undefined) ?? [], ...value.split(',').map((tag) => tag.trim()).filter(Boolean)];
    else if (Object.hasOwn(body, name)) throw new AppError(422, `${name}: sent more than once`);
    else if (name === 'from' && /^\d+$/.test(String(value))) body.from = Number(value);
    else if (name === 'generate' && (value === 'true' || value === 'false')) body.generate = value === 'true';
    else if (name === 'brand' && typeof value === 'string' && value.trim().startsWith('{')) try { body.brand = JSON.parse(value); } catch { throw new AppError(422, 'brand: must be an ID or a JSON object'); }
    else body[name] = value;
  });
  return body;
};

const idParam = (value: string) => {
  if (!/^\d{1,12}$/.test(value)) throw new AppError(404, 'Not found');
  return Number(value);
};

/** File names and logos stay internal; callers get URLs. */
const present = ({ design, brand_id, ...thumbnail }: Thumbnail) => ({
  ...thumbnail,
  brand: { id: brand_id, name: design.name },
  versions: thumbnail.versions.map(({ card: _card, art, art_tone, ...version }) => {
    const image_url = `/api/thumbnails/${thumbnail.id}/versions/${version.version}/image`;
    return { ...version, image_source: art === null ? null : isUpload({ art, art_tone }) ? 'upload' : 'ai', image_url, images: Object.fromEntries(Object.keys(FORMATS).map((format) => [format, `${image_url}?format=${format}`])) };
  }),
});

export function createApp(config: Config, store: Store) {
  const settings = new Settings(config, store);
  const service = new ThumbnailService(settings, store);
  const auth = new Auth(store);
  const app = new Hono();

  const parse = async <T extends z.ZodType>(request: { json: () => Promise<unknown> }, schema: T): Promise<z.infer<T>> => {
    return check(await request.json().catch(() => { throw new AppError(400, 'Body must be JSON'); }), schema);
  };
  const check = async <T extends z.ZodType>(body: unknown, schema: T): Promise<z.infer<T>> => {
    const result = await schema.safeParseAsync(body);
    if (!result.success) throw new AppError(422, result.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`).join('; '));
    return result.data;
  };

  /** JSON, or a form with the picture as a file. */
  const parseWithImage = async <T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> => {
    if (!c.req.header('Content-Type')?.toLowerCase().startsWith('multipart/form-data')) return parse(c.req, schema);
    return check(fromForm(await c.req.raw.formData().catch(() => { throw new AppError(400, 'Cannot read the form data'); })), schema);
  };

  app.onError((error, c) => {
    if (error instanceof AppError) return c.json({ error: error.message }, error.status);
    console.error(error);
    return c.json({ error: 'Internal server error' }, 500);
  });
  app.use(async (c, next) => {
    await next();
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('X-Frame-Options', 'DENY');
    c.header('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; frame-ancestors 'none'");
  });
  const limit = (megabytes: number) => bodyLimit({ maxSize: megabytes * 1024 * 1024, onError: (c) => c.json({ error: 'Body too large' }, 413) });
  // Large enough for two logos. Pictures may be larger; their limit comes after the sign-in check.
  const small = limit(6);
  const withImage = /^\/api\/thumbnails(\/|$)/;
  app.use('/api/*', (c, next) => (withImage.test(c.req.path) ? next() : small(c, next)));

  app.get('/health', (c) => c.json({ ok: true }));

  // Traefik reports http behind the tunnel, Cloudflare's own header has the real scheme. On the LAN it can be plain http.
  const isHttps = (c: Context) => c.req.header('CF-Visitor')?.includes('"https"') || c.req.header('X-Forwarded-Proto') === 'https';
  const signIn = (c: Context, token: string) => {
    setCookie(c, COOKIE, token, { httpOnly: true, secure: isHttps(c), sameSite: 'Strict', path: '/', maxAge: 60 * 60 * 24 * SESSION_DAYS });
    return c.json({ data: { ok: true } });
  };

  /** Registration, open until there is an account. JSON only, so another site cannot post a plain form here. */
  app.use('/api/setup', async (c, next) => {
    if (c.req.method !== 'GET' && !c.req.header('Content-Type')?.startsWith('application/json')) throw new AppError(415, 'Body must be JSON');
    await next();
  });
  app.get('/api/setup', (c) => c.json({ data: { needed: !auth.registered } }));
  app.post('/api/setup', async (c) => signIn(c, await auth.register(await parse(c.req, z.strictObject({ email: address, password: newPassword })))));

  app.post('/api/session', async (c) => {
    const input = await parse(c.req, z.strictObject({ email: text(200), password: secret, code: optional(text(20)) }));
    const socket = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress;
    const token = await auth.login(input, clientOf(c.req.header('CF-Connecting-IP'), socket));
    return token ? signIn(c, token) : c.json({ data: { code_required: true } });
  });

  app.use('/api/*', async (c, next) => {
    const bearer = c.req.header('Authorization')?.match(/^Bearer (.+)$/i)?.[1].trim();
    if (!(bearer && ((config.apiKey && same(bearer, config.apiKey)) || auth.validKey(bearer))) && !auth.valid(getCookie(c, COOKIE))) throw new AppError(401, 'Unauthorized');
    await next();
  });

  // A 10 MB picture is 13.4 MB in base64.
  const large = limit(15);
  app.use('/api/*', (c, next) => (withImage.test(c.req.path) ? large(c, next) : next()));

  app.delete('/api/session', (c) => { auth.logout(getCookie(c, COOKIE)); deleteCookie(c, COOKIE, { path: '/' }); return c.json({ data: { ok: true } }); });

  /** Only for someone signed in on the dashboard, not for an API key, so a leaked key cannot make more keys or change the platforms. */
  for (const path of ['/api/account/*', '/api/keys/*', '/api/settings/*']) app.use(path, async (c, next) => {
    if (!auth.valid(getCookie(c, COOKIE))) throw new AppError(403, 'Dashboard session required');
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.get('/api/keys', (c) => c.json({ data: store.apiKeys() }));
  app.post('/api/keys', async (c) => c.json({ data: auth.createKey((await parse(c.req, z.strictObject({ name: text(60) }))).name) }, 201));
  app.delete('/api/keys/:id', (c) => {
    if (!store.removeApiKey(c.req.param('id'))) throw new AppError(404, 'Key not found');
    return c.json({ data: { deleted: true } });
  });
  app.get('/api/settings', (c) => c.json({ data: settings.present() }));
  app.put('/api/settings/cloudflare', async (c) => { await settings.saveCloudflare(await parse(c.req, cloudflareBody)); return c.json({ data: settings.present() }); });
  app.delete('/api/settings/cloudflare', (c) => { settings.removeCloudflare(); return c.json({ data: settings.present() }); });
  app.get('/api/account', (c) => { const { email, totpSecret } = store.account()!; return c.json({ data: { email, totp: totpSecret !== null, other_sessions: auth.otherSessions(getCookie(c, COOKIE)!) } }); });
  app.delete('/api/account/sessions', (c) => { auth.endOtherSessions(getCookie(c, COOKIE)!); return c.json({ data: { ok: true } }); });
  app.patch('/api/account', async (c) => {
    const input = await parse(c.req, z.strictObject({ password: secret, email: optional(address), new_password: optional(newPassword) }));
    if (!input.email && !input.new_password) throw new AppError(422, 'Provide a new email or password');
    await auth.changeAccount(input, getCookie(c, COOKIE)!);
    return c.json({ data: { email: store.account()!.email } });
  });
  app.post('/api/account/totp/new', (c) => {
    const totp_secret = newTotpSecret();
    const issuer = encodeURIComponent('Thumbnail generator');
    const svg = renderSVG(`otpauth://totp/${issuer}:${encodeURIComponent(store.account()!.email)}?secret=${totp_secret}&issuer=${issuer}`, { border: 2 });
    return c.json({ data: { totp_secret, qr: `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}` } });
  });
  app.put('/api/account/totp', async (c) => {
    const { password, totp_secret, code } = await parse(c.req, z.strictObject({ password: secret, totp_secret: z.string().regex(TOTP_SECRET), code: text(20) }));
    await auth.setTotp({ password, totp: { secret: totp_secret, code } }, getCookie(c, COOKIE)!);
    return c.json({ data: { totp: true } });
  });
  app.delete('/api/account/totp', async (c) => {
    await auth.setTotp(await parse(c.req, z.strictObject({ password: secret })), getCookie(c, COOKIE)!);
    return c.json({ data: { totp: false } });
  });

  /** For people and AI assistants; follows the brands and templates of this server. */
  app.get('/api/docs', (c) => {
    const { protocol, host } = new URL(c.req.url);
    const base = `${isHttps(c) ? 'https:' : protocol}//${host}`;
    return c.body(apiDocs({ base, brands: store.brands() }), 200, { 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'private, no-cache' });
  });

  /** For another system to offer the choice. `previews=true` puts the samples in the answer, so its page needs no key to show them. */
  app.get('/api/templates', async (c) => {
    const { brand: brandId, previews = 'false' } = c.req.query();
    if (previews !== 'true' && previews !== 'false') throw new AppError(422, 'previews must be true or false');
    const brand = brandId ? service.brand(brandId) : store.brand()!;
    const data = [];
    for (const template of templates) {
      const { id, name, description, best_for, tone, picture } = template;
      data.push({
        id, name, description, best_for, uses_ai: tone !== null, image: picture ? { width: picture.width, height: picture.height } : null, is_default: id === brand.default_template,
        preview_url: `/api/templates/${id}/preview${brandId ? `?brand=${brand.id}` : ''}`,
        ...(previews === 'true' ? { preview: `data:image/webp;base64,${(await renderPreview(template, brand)).toString('base64')}` } : {}),
      });
    }
    return c.json({ data });
  });
  app.get('/api/templates/:id/preview', async (c) => {
    const template = findTemplate(c.req.param('id'));
    if (!template) throw new AppError(404, 'Template not found');
    return c.body(new Uint8Array(await renderPreview(template, c.req.query('brand') ? service.brand(c.req.query('brand')!) : store.brand()!)), 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'private, no-cache' });
  });

  app.get('/api/fonts', (c) => c.json({ data: Object.entries(FONTS).map(([id, { name }]) => ({ id, name })) }));
  app.get('/api/brands', (c) => c.json({ data: store.brands() }));
  app.get('/api/brands/:id', (c) => c.json({ data: service.brand(c.req.param('id')) }));
  app.post('/api/brands', async (c) => {
    const input = await withCleanLogos(await parse(c.req, brandCreate));
    if (store.brand(input.id)) throw new AppError(409, `Brand "${input.id}" already exists`);
    store.saveBrand({ ...BASE, ...input, is_default: input.is_default ?? false });
    return c.json({ data: service.brand(input.id) }, 201);
  });
  /** A website's colours, fonts, corners, name and logo, as a starting point. Nothing is saved. */
  app.post('/api/brands/extract', async (c) => {
    const { url } = await parse(c.req, z.strictObject({ url: text(500) }));
    return c.json({ data: await extractDesign(url, config.allowPrivateSites) });
  });
  app.patch('/api/brands/:id', async (c) => {
    const input = await withCleanLogos(await parse(c.req, brandPatch));
    const current: Brand = service.brand(c.req.param('id'));
    if (current.is_default && input.is_default === false) throw new AppError(422, 'Set another brand as default first');
    store.saveBrand({ ...current, ...input });
    return c.json({ data: service.brand(current.id) });
  });
  app.delete('/api/brands/:id', (c) => {
    const brand = service.brand(c.req.param('id'));
    if (brand.is_default) throw new AppError(422, 'The default brand cannot be deleted');
    store.removeBrand(brand.id);
    return c.json({ data: { deleted: true } });
  });
  /** A template with a design that is not saved, for the brand editor. */
  app.post('/api/templates/:id/preview', async (c) => {
    const template = findTemplate(c.req.param('id'));
    if (!template) throw new AppError(404, 'Template not found');
    const design = { ...BASE, ...await withCleanLogos(await parse(c.req, inlineBrand)) };
    return c.body(new Uint8Array(await renderPreview(template, design)), 200, { 'Content-Type': 'image/webp' });
  });

  app.get('/api/thumbnails', (c) => c.json({ data: store.list().map(present) }));
  app.post('/api/thumbnails', async (c) => c.json({ data: present(await service.create(await parseWithImage(c, createBody))) }, 201));
  app.get('/api/thumbnails/:id', (c) => c.json({ data: present(service.get(idParam(c.req.param('id')))) }));
  app.delete('/api/thumbnails/:id', async (c) => { await service.remove(idParam(c.req.param('id'))); return c.json({ data: { deleted: true } }); });
  app.post('/api/thumbnails/:id/versions', async (c) => c.json({ data: present(await service.addVersion(idParam(c.req.param('id')), await parseWithImage(c, versionBody))) }, 201));
  app.get('/api/thumbnails/:id/versions/:version/image', async (c) => {
    const format = c.req.query('format') ?? 'webp';
    if (!Object.hasOwn(FORMATS, format)) throw new AppError(422, 'format must be webp, png, or jpeg');
    const thumbnail = service.get(idParam(c.req.param('id')));
    const version = service.version(thumbnail, idParam(c.req.param('version')));
    return c.body(new Uint8Array(await convert(await store.readFile(version.card), format as Format)), 200, {
      'Content-Type': FORMATS[format as Format], 'Content-Disposition': `inline; filename="thumbnail-${thumbnail.id}-v${version.version}.${format === 'jpeg' ? 'jpg' : format}"`,
      'Cache-Control': 'private, max-age=31536000, immutable' });
  });
  app.all('/api/*', () => { throw new AppError(404, 'Endpoint not found'); });

  // Cloudflare keeps .js and .css for hours by default. The version in their URL changes with their content, so a new page never gets old files.
  const page = async (c: Context) => {
    const [html, ...assets] = await Promise.all(['index.html', 'app.js', 'style.css'].map((name) => readFile(new URL(`../public/${name}`, import.meta.url))));
    const version = createHash('sha256').update(Buffer.concat(assets)).digest('hex').slice(0, 12);
    return c.html(html.toString().replace(/"\/(app\.js|style\.css)"/g, `"/$1?v=${version}"`), 200, { 'Cache-Control': 'no-cache' });
  };
  app.get('/', page);
  app.get('/index.html', page);
  /** The dashboard's own fonts, from the same packages the cards use. */
  app.get('/fonts/:file{(inter-)?[456]00\\.woff2}', async (c) => {
    const [, inter, weight] = /^(inter-)?(\d+)/.exec(c.req.param('file'))!;
    const family = inter ? 'inter' : 'host-grotesk';
    return c.body(new Uint8Array(await readFile(new URL(`../node_modules/@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`, import.meta.url))), 200, {
      'Content-Type': 'font/woff2', 'Cache-Control': 'public, max-age=2592000' });
  });
  app.use('/*', serveStatic({ root: new URL('../public', import.meta.url).pathname, onFound: (_path, c) => { c.header('Cache-Control', 'no-cache'); } }));
  return app;
}
