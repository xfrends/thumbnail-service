import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import sharp from 'sharp';
import { createApp } from '../src/app.ts';
import { hashPassword, newTotpSecret, totp, totpStep } from '../src/auth.ts';
import { loadConfig } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { templates } from '../src/templates.ts';

const KEY = 'test-key-1234567890'; const PASSWORD = 'correct horse battery'; const TOTP = newTotpSecret();
let passwordHash: string;
let server: Server; let dir: string; let store: Store; let app: ReturnType<typeof createApp>;
let calls: string[]; let plan: { scene: string; headline: string }; let quota: boolean;
let jpeg: string;

before(async () => {
  passwordHash = await hashPassword(PASSWORD);
  jpeg = (await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#336699' } }).jpeg().toBuffer()).toString('base64');
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(chunk)).on('end', () => {
      const send = (status: number, body: unknown) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };
      const url = request.url!;
      if (url.includes('/ai/models/search')) return send(request.headers.authorization === 'Bearer good-cloudflare-token' ? 200 : 403, {});
      if (url.includes('/ai/run/')) {
        if (quota) return send(429, { success: false, errors: [{ message: 'daily free allocation used' }] });
        calls.push(url.includes('flux') ? 'draw' : 'direct');
        return send(200, { success: true, result: url.includes('flux') ? { image: jpeg } : { response: plan } });
      }
      return send(404, {});
    });
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
});
after(() => server.close());

beforeEach(async () => {
  calls = []; quota = false;
  plan = { scene: 'A blue cube.', headline: 'ignored on create' };
  dir = await mkdtemp(join(tmpdir(), 'thumb-'));
  store = new Store(dir);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  app = createApp(loadConfig({ API_KEY: KEY, CLOUDFLARE_API_BASE: base, CLOUDFLARE_ACCOUNT_ID: 'a', CLOUDFLARE_API_TOKEN: 't' }), store);
});

afterEach(async () => { store.close(); await rm(dir, { recursive: true }); });

const request = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${KEY}` }) => {
  const response = await app.request(path, { method, headers: { ...headers, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const json: any = await response.clone().json().catch(() => null);
  return { status: response.status, data: json?.data, error: json?.error, response };
};
const create = async (body: unknown = { title: 'Backup Self-Hosted' }) => (await request('POST', '/api/thumbnails', body)).data;

test('the API takes the key as a bearer token, and nothing else gets in', async () => {
  for (const path of ['/api/thumbnails', '/api/templates', '/api/thumbnails/1/versions/1/image']) assert.equal((await request('GET', path, undefined, {})).status, 401);
  assert.equal((await request('GET', '/api/templates', undefined, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await request('GET', '/api/templates', undefined, { Cookie: `thumbnail_session=${KEY}` })).status, 401);
});

test('TOTP matches the RFC 6238 vectors and allows one step of drift', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [2000000000, '279037']] as const) {
    assert.equal(totp(secret, Math.floor(seconds / 30)), code);
    assert.equal(totpStep(secret, code, seconds * 1000 + 30_000), Math.floor(seconds / 30));
    assert.equal(totpStep(secret, code, seconds * 1000 + 90_000), null);
  }
});

const code = () => totp(TOTP, Math.floor(Date.now() / 30_000));
const account = { email: 'me@example.com', password: PASSWORD };
const addAccount = (totpSecret: string | null = null) => store.createAccount({ id: 'a', email: 'me@example.com', passwordHash, totpSecret });
const login = (body: object = {}, headers = {}) => request('POST', '/api/session', { email: 'Me@Example.com', password: PASSWORD, ...body }, headers);
const cookieOf = (response: Response) => ({ Cookie: response.headers.get('set-cookie')!.split(';')[0] });
const wrongCode = () => (code() === '000000' ? '000001' : '000000');

test('the first visitor registers, then registration is closed until a reset', async () => {
  assert.deepEqual((await request('GET', '/api/setup', undefined, {})).data, { needed: true });
  assert.equal((await login()).status, 409);
  for (const wrong of [{ email: 'me' }, { password: 'short' }]) assert.equal((await request('POST', '/api/setup', { ...account, ...wrong }, {})).status, 422);
  assert.equal((await app.request('/api/setup', { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify(account) })).status, 415);
  assert.deepEqual((await request('GET', '/api/setup', undefined, {})).data, { needed: true });

  const results = await Promise.all(['one', 'two', 'three'].map((name) => request('POST', '/api/setup', { ...account, email: `${name}@example.com` }, {})));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 409, 409], 'only one of several at once');
  const Cookie = cookieOf(results.find(({ status }) => status === 200)!.response);
  assert.equal((await request('GET', '/api/templates', undefined, Cookie)).status, 200, 'signed in right away');
  assert.deepEqual((await request('GET', '/api/setup', undefined, {})).data, { needed: false });

  store.removeAccount();
  assert.equal((await request('GET', '/api/templates', undefined, Cookie)).status, 401, 'a reset ends the sessions');
  assert.deepEqual((await request('GET', '/api/setup', undefined, {})).data, { needed: true });
});

test('without TOTP email and password are enough; logout ends the session', async () => {
  addAccount();
  for (const wrong of [{ email: 'you@example.com' }, { password: 'wrong' }]) {
    const { status, error } = await login(wrong);
    assert.deepEqual([status, error], [401, 'Incorrect email or password']);
  }
  const { status, response } = await login({}, { 'CF-Visitor': '{"scheme":"https"}' });
  assert.equal(status, 200);
  const header = response.headers.get('set-cookie')!;
  assert.match(header, /HttpOnly/); assert.match(header, /Secure/); assert.match(header, /SameSite=Strict/);
  assert.equal((await request('GET', '/api/templates', undefined, cookieOf(response))).status, 200);
  await request('DELETE', '/api/session', undefined, cookieOf(response));
  assert.equal((await request('GET', '/api/templates', undefined, cookieOf(response))).status, 401);
});

test('TOTP is turned on and off in the settings', async () => {
  addAccount();
  const mine = cookieOf((await login()).response); const other = cookieOf((await login()).response);
  assert.equal((await request('GET', '/api/account')).status, 403, 'not with the API key');
  assert.equal((await request('PUT', '/api/account/totp', { password: PASSWORD, totp_secret: TOTP, code: code() })).status, 403);
  assert.deepEqual((await request('GET', '/api/account', undefined, mine)).data, { email: 'me@example.com', totp: false, other_sessions: 1 });
  const offer = (await request('POST', '/api/account/totp/new', undefined, mine)).data;
  assert.match(offer.totp_secret, /^[A-Z2-7]{32}$/); assert.match(offer.qr, /^data:image\/svg\+xml;base64,/);
  const on = (body: object = {}) => request('PUT', '/api/account/totp', { password: PASSWORD, totp_secret: TOTP, code: code(), ...body }, mine);
  assert.equal((await on({ password: 'wrong' })).status, 422);
  assert.equal((await on({ code: wrongCode() })).status, 422);
  const used = code();
  assert.equal((await on({ code: used })).status, 200);
  assert.equal((await request('GET', '/api/templates', undefined, mine)).status, 200);
  assert.equal((await request('GET', '/api/templates', undefined, other)).status, 401, 'other sessions end');
  assert.equal((await login({ code: used })).status, 401, 'the code from the settings does not work again');

  const replacement = newTotpSecret();
  assert.equal((await on({ totp_secret: replacement })).status, 422, 'the code must come from the new app');
  assert.equal((await on({ totp_secret: replacement, code: totp(replacement, Math.floor(Date.now() / 30_000)) })).status, 200);
  assert.equal(store.account()!.totpSecret, replacement);

  assert.equal((await request('DELETE', '/api/account/totp', { password: 'wrong' }, mine)).status, 422);
  assert.equal((await request('DELETE', '/api/account/totp', { password: PASSWORD }, mine)).status, 200);
  assert.equal((await request('DELETE', '/api/account/totp', { password: PASSWORD }, mine)).status, 409);
  assert.ok((await login()).response.headers.get('set-cookie'));
});

test('other sessions can be ended', async () => {
  addAccount();
  const mine = cookieOf((await login()).response); const other = cookieOf((await login()).response);
  assert.equal((await request('DELETE', '/api/account/sessions')).status, 403, 'not with the API key');
  assert.equal((await request('DELETE', '/api/account/sessions', undefined, mine)).status, 200);
  assert.equal((await request('GET', '/api/account', undefined, mine)).data.other_sessions, 0);
  assert.equal((await request('GET', '/api/account', undefined, other)).status, 401);
});

test('API keys: made and removed on the dashboard, shown once, stored as a hash', async () => {
  addAccount();
  const mine = cookieOf((await login()).response);
  const made = await request('POST', '/api/keys', { name: 'n8n' }, mine);
  assert.equal(made.status, 201);
  assert.match(made.data.key, /^thumb_[\w-]{43}$/);
  const bearer = { Authorization: `Bearer ${made.data.key}` };
  assert.equal((await request('GET', '/api/thumbnails', undefined, bearer)).status, 200);
  // A key opens the API, not the account or other keys.
  for (const [method, path] of [['GET', '/api/keys'], ['POST', '/api/keys'], ['DELETE', `/api/keys/${made.data.id}`], ['GET', '/api/account']]) for (const headers of [bearer, undefined]) assert.equal((await request(method, path, method === 'POST' ? { name: 'x' } : undefined, headers)).status, 403);
  const { response, data: [listed] } = await request('GET', '/api/keys', undefined, mine);
  assert.ok(!(await response.text()).includes(made.data.key));
  assert.ok(listed.last_used_at && listed.hint.endsWith(made.data.key.slice(-4)));
  assert.equal((await request('POST', '/api/keys', { name: 'N8N' }, mine)).status, 409);
  assert.equal((await request('POST', '/api/keys', { name: ' ' }, mine)).status, 422);
  assert.equal((await request('DELETE', `/api/keys/${made.data.id}`, undefined, mine)).status, 200);
  assert.equal((await request('DELETE', `/api/keys/${made.data.id}`, undefined, mine)).status, 404);
  assert.equal((await request('GET', '/api/thumbnails', undefined, bearer)).status, 401);
  for (const file of (await readdir(dir)).filter((name) => name.startsWith('thumbnails.db'))) assert.ok(!(await readFile(join(dir, file))).includes(made.data.key));
});

test('the documentation covers every endpoint a key can use, and its example works', async () => {
  const response = await app.request('/api/docs', { headers: { Authorization: `Bearer ${KEY}`, 'CF-Visitor': '{"scheme":"https"}' } });
  const docs = await response.text();
  assert.match(response.headers.get('content-type')!, /^text\/markdown/);
  assert.ok(docs.includes('Base URL: `https://localhost`') && !docs.includes(KEY) && !/undefined|\[object/.test(docs));
  assert.equal((await app.request('/api/docs')).status, 401);
  const endpoints = app.routes.filter(({ method, path }) => method !== 'ALL' && path.startsWith('/api/') && !/^\/api\/(setup|session|account|keys|settings|docs)/.test(path));
  assert.ok(endpoints.length > 15);
  const headings = new Set(docs.split('\n').filter((line) => line.startsWith('### ')));
  for (const { method, path } of endpoints) assert.ok(headings.has(`### ${method} ${path.replace(/:(\w+)/g, '{$1}')}`), `${method} ${path}`);
  // The documented response has the fields of a real one.
  const example = JSON.parse(docs.match(/```json\n([\s\S]*?)```/)![1]).data; const real = await create(JSON.parse(docs.match(/-d '(.*)'/)![1]));
  assert.deepEqual(Object.keys(example).sort(), Object.keys(real).sort());
  assert.deepEqual(Object.keys(example.versions[0]).sort(), Object.keys(real.versions[0]).sort());
  assert.deepEqual(example.versions[0].images, JSON.parse(JSON.stringify(real.versions[0].images)));
});

test('the page asks for its script and styles by version, so a cache cannot mix releases', async () => {
  const font = await app.request('/fonts/400.woff2');
  assert.equal(font.headers.get('Content-Type'), 'font/woff2');
  assert.equal(Buffer.from(await font.arrayBuffer()).toString('latin1', 0, 4), 'wOF2');
  assert.equal((await app.request('/fonts/..%2f400.woff2')).status, 404);
  const page = await app.request('/');
  assert.equal(page.headers.get('cache-control'), 'no-cache');
  const urls = [...(await page.text()).matchAll(/"(\/(?:app\.js|style\.css)\?v=[0-9a-f]{12})"/g)].map(([, url]) => url);
  assert.equal(urls.length, 2);
  for (const url of urls) { const file = await app.request(url); assert.deepEqual([file.status, file.headers.get('cache-control')], [200, 'no-cache']); }
});

test('email and password can be changed; a new password ends the other sessions', async () => {
  addAccount();
  const mine = cookieOf((await login()).response); const other = cookieOf((await login()).response);
  const change = (body: object, headers: Record<string, string> = mine) => request('PATCH', '/api/account', { password: PASSWORD, ...body }, headers);
  assert.equal((await change({ email: 'x@example.com' }, { Authorization: `Bearer ${KEY}` })).status, 403);
  for (const wrong of [{}, { email: 'x' }, { new_password: 'short' }, { email: 'x@example.com', password: 'wrong' }]) assert.equal((await change(wrong)).status, 422);
  assert.deepEqual((await change({ email: 'New@Example.com' })).data, { email: 'new@example.com' });
  assert.equal((await request('GET', '/api/account', undefined, other)).status, 200);
  assert.equal((await change({ new_password: 'another long password' })).status, 200);
  assert.equal((await request('GET', '/api/account', undefined, other)).status, 401);
  assert.equal((await request('GET', '/api/account', undefined, mine)).status, 200);
  assert.equal((await login({ email: 'new@example.com' })).status, 401);
  assert.equal((await login({ email: 'new@example.com', password: 'another long password' })).status, 200);
});

test('with TOTP the login also needs a fresh code', async () => {
  addAccount(TOTP);
  const first = await login();
  assert.deepEqual([first.status, first.data, first.response.headers.get('set-cookie')], [200, { code_required: true }, null]);
  assert.equal((await login({ code: wrongCode() })).status, 401);
  assert.equal((await login({ code: code(), password: 'wrong' })).status, 401);
  const used = code();
  assert.ok((await login({ code: used })).response.headers.get('set-cookie'));
  assert.equal((await login({ code: used })).status, 401, 'a code works once');
});

test('five failures block that address only, also when sent at once', async () => {
  addAccount();
  const from = (ip: string) => ({ 'CF-Connecting-IP': ip });
  const statuses = (await Promise.all(Array.from({ length: 8 }, () => login({ password: 'wrong' }, from('203.0.113.1'))))).map(({ status }) => status);
  assert.deepEqual(statuses.sort(), [401, 401, 401, 401, 401, 429, 429, 429]);
  assert.equal((await login({}, from('203.0.113.1'))).status, 429);
  assert.equal((await login({}, from('203.0.113.2'))).status, 200);
});

test('every template renders a 1200x630 WebP, also with a long headline', async () => {
  for (const { id } of templates) {
    const made = await create({ title: `${'Mengamankan Self-Hosted '.repeat(8)}🚀`.slice(0, 190), template: id });
    const image = await request('GET', made.versions[0].image_url);
    const meta = await sharp(Buffer.from(await image.response.arrayBuffer())).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 1200, 630], id);
    assert.equal((await request('GET', `/api/templates/${id}/preview`)).status, 200);
  }
});

test('the template list tells another system what it can choose from, with samples', async () => {
  const { data } = await request('GET', '/api/templates');
  assert.deepEqual(data.map((item: any) => item.id), templates.map(({ id }) => id));
  for (const item of data) {
    assert.ok(item.name && item.description && item.best_for && !('preview' in item), item.id);
    assert.equal(item.image !== null, item.uses_ai, item.id);
  }
  await request('POST', '/api/brands', { id: 'merah', name: 'Merah', accent: '#aa0000', default_template: 'type' });
  const branded = (await request('GET', '/api/templates?brand=merah&previews=true')).data;
  assert.deepEqual(branded.filter((item: any) => item.is_default).map((item: any) => item.id), ['type']);
  for (const item of branded) assert.match(item.preview, /^data:image\/webp;base64,/);
  const type = branded.find((item: any) => item.id === 'type');
  const sample = Buffer.from(type.preview.split(',')[1], 'base64');
  const { width, height } = await sharp(sample).metadata();
  assert.deepEqual([width, height], [1200, 630]);
  const [red, green] = await sharp(sample).removeAlpha().extract({ left: 5, top: 5, width: 1, height: 1 }).raw().toBuffer();
  assert.ok(red > 150 && green < 20, 'in the colours of the brand');
  assert.deepEqual(Buffer.from(await (await request('GET', type.preview_url)).response.arrayBuffer()), sample);
  assert.equal((await request('GET', '/api/templates?brand=nope')).status, 404);
  assert.equal((await request('GET', '/api/templates?previews=ya')).status, 422);
});

test('create keeps the title as headline', async () => {
  const made = await create();
  assert.equal(made.versions[0].headline, 'Backup Self-Hosted');
  assert.deepEqual(calls, ['direct', 'draw']);
});

test('a comment on the picture redraws, a comment on the text does not', async () => {
  const { id } = await create(); calls = [];
  plan = { scene: 'A red cube.', headline: 'Backup Self-Hosted' };
  await request('POST', `/api/thumbnails/${id}/versions`, { comment: 'jadi merah' });
  assert.deepEqual(calls, ['direct', 'draw']); calls = [];
  plan = { scene: 'A red cube.', headline: 'Backup' };
  const { data } = await request('POST', `/api/thumbnails/${id}/versions`, { comment: 'judul dipendekkan' });
  assert.deepEqual(calls, ['direct']);
  assert.equal(data.versions[2].headline, 'Backup'); calls = [];
  plan = { scene: 'A red cube.', headline: 'Backup' };
  await request('POST', `/api/thumbnails/${id}/versions`, { comment: 'coba gambar lain' });
  assert.deepEqual(calls, ['direct', 'draw']);
});

test('switching template reuses the picture when its background fits', async () => {
  const { id } = await create(); calls = [];
  const change = (body: unknown) => request('POST', `/api/thumbnails/${id}/versions`, body);
  await change({ template: 'cover' }); assert.deepEqual(calls, []);
  await change({ template: 'type' }); assert.deepEqual(calls, []);
  await change({ template: 'split' }); assert.deepEqual(calls, []);
  await change({ headline: 'Judul baru' }); assert.deepEqual(calls, []);
  await change({ template: 'light' }); assert.deepEqual(calls, ['draw']);
  assert.equal((await change({})).status, 422);
  assert.equal((await change({ from: 1 })).status, 422);
  assert.equal((await change({ template: 'nope' })).status, 422);
  assert.equal((await change({ comment: 'x', from: 99 })).status, 404);
});

test('without quota: clear error, nothing left behind, text template still works', async () => {
  quota = true;
  const failed = await request('POST', '/api/thumbnails', { title: 'Tes' });
  assert.equal(failed.status, 429); assert.match(failed.error, /daily quota/);
  assert.deepEqual((await request('GET', '/api/thumbnails')).data, []);
  assert.equal((await request('POST', '/api/thumbnails', { title: 'Tes', template: 'type' })).status, 201);
});

const picture = (width = 1600, height = 900, background: string | object = '#00ff00') => sharp({ create: { width, height, channels: 4, background: background as string } });
const send = async (path: string, fields: Record<string, string | string[] | Buffer>) => {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (Buffer.isBuffer(value)) form.append(name, new File([new Uint8Array(value)], 'photo.png', { type: 'image/png' }));
    else for (const item of [value].flat()) form.append(name, item);
  }
  const response = await app.request(path, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: form });
  const { data, error }: any = await response.json();
  return { status: response.status, data, error };
};
const pixelOf = async (url: string, left: number, top: number) => {
  const { response } = await request('GET', `${url}?format=png`);
  return [...(await sharp(Buffer.from(await response.arrayBuffer())).removeAlpha().extract({ left, top, width: 1, height: 1 }).raw().toBuffer())];
};
const isGreen = ([r, g, b]: number[]) => r < 30 && g > 220 && b < 30;

test('an uploaded picture is used without AI, as a file or as base64', async () => {
  quota = true; // any AI call would fail
  const png = await picture().png().toBuffer();
  const made = await send('/api/thumbnails', { title: 'Foto', summary: '', tags: ['a, b', 'c'], brand: '{"name":"Sekali"}', template: 'light', image: png });
  assert.equal(made.status, 201, made.error);
  assert.deepEqual([made.data.tags, made.data.brand.name, made.data.summary, made.data.versions[0].image_source, made.data.versions[0].scene], [['a', 'b', 'c'], 'Sekali', null, 'upload', null]);
  assert.ok(isGreen(await pixelOf(made.data.versions[0].image_url, 900, 300)));
  for (const image of [png.toString('base64'), `data:image/png;base64,${png.toString('base64')}`]) {
    const { status, data } = await request('POST', '/api/thumbnails', { title: 'Foto', template: 'light', image });
    assert.equal(status, 201);
    assert.ok(isGreen(await pixelOf(data.versions[0].image_url, 900, 300)));
  }
  assert.deepEqual(calls, []);
});

test('every template with a picture takes an upload of any shape, also a transparent one', async () => {
  const shapes = await Promise.all([picture(2000, 400).jpeg().toBuffer(), picture(400, 2000, { r: 0, g: 0, b: 0, alpha: 0 }).png().toBuffer(), picture(300, 300).webp().toBuffer()]);
  for (const [index, { id, tone }] of templates.entries()) {
    if (!tone) { assert.equal((await send('/api/thumbnails', { title: 'Foto', template: id, image: shapes[0] })).status, 422, id); continue; }
    assert.equal((await send('/api/thumbnails', { title: 'Foto', template: id, image: shapes[index % shapes.length] })).status, 201, id);
  }
  // Transparent parts take the card's background, not black.
  const clear = await send('/api/thumbnails', { title: 'Foto', template: 'light', brand: '{"name":"X","light":"#ffeecc"}', image: shapes[1] });
  assert.ok((await pixelOf(clear.data.versions[0].image_url, 900, 300)).every((value, index) => Math.abs(value - [0xff, 0xee, 0xcc][index]) < 4));
});

test('unusable images are refused and leave nothing behind', async () => {
  const post = (image: Buffer) => send('/api/thumbnails', { title: 'Foto', image });
  assert.match((await post(Buffer.from('bukan gambar'))).error, /PNG, JPEG, or WebP/);
  assert.match((await post(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900"/>'))).error, /PNG, JPEG, or WebP/);
  assert.match((await post(await picture(299, 900).png().toBuffer())).error, /300×300/);
  assert.match((await post((await picture().png().toBuffer()).subarray(0, 200))).error, /damaged|Cannot read/);
  assert.match((await post(Buffer.alloc(10 * 1024 * 1024 + 1))).error, /10 MB/);
  assert.equal((await post(Buffer.alloc(16 * 1024 * 1024))).status, 413);
  assert.equal((await send('/api/thumbnails', { title: 'Foto', image: 'https://example.com/a.png' })).status, 422);
  assert.equal((await send('/api/thumbnails', { title: ['Dua', 'Judul'] })).status, 422);
  assert.equal((await send('/api/thumbnails', { title: 'Foto', nope: 'x' })).status, 422);
  assert.equal((await request('POST', '/api/brands', { id: 'x', name: 'x'.repeat(7 * 1024 * 1024) })).status, 413, 'other bodies stay small');
  assert.equal((await app.request('/api/thumbnails', { method: 'POST', body: new FormData() })).status, 401);
  assert.deepEqual((await request('GET', '/api/thumbnails')).data, []);
  assert.deepEqual(await readdir(join(dir, 'images')), []);
});

test('later versions keep an uploaded picture until another one or AI is asked for', async () => {
  const { data: { id } } = await send('/api/thumbnails', { title: 'Foto', template: 'light', image: await picture().png().toBuffer() });
  const versions = `/api/thumbnails/${id}/versions`;
  const last = async (body: object) => { const { status, data, error } = await request('POST', versions, body); assert.equal(status, 201, error); return data.versions.at(-1); };
  assert.equal((await last({ template: 'split' })).image_source, 'upload', 'also on the other background');
  assert.equal((await last({ template: 'type' })).image_source, 'upload');
  assert.equal((await last({ template: 'light', headline: 'Baru' })).image_source, 'upload');
  assert.deepEqual(calls, []);
  plan = { scene: 'A red cube.', headline: 'Pendek' };
  const shorter = await last({ comment: 'judul dipendekkan' });
  assert.deepEqual([shorter.headline, shorter.image_source, calls], ['Pendek', 'upload', ['direct']]);
  assert.match((await request('POST', versions, { comment: 'jadi merah' })).error, /cannot change an uploaded picture/);
  calls = [];
  assert.equal((await last({ generate: true })).image_source, 'ai');
  assert.deepEqual(calls, ['direct', 'draw']); calls = [];
  const replaced = await send(versions, { from: '1', image: await picture(800, 800, '#00ff00').png().toBuffer() });
  assert.equal(replaced.status, 201, replaced.error);
  assert.deepEqual([replaced.data.versions.at(-1).image_source, replaced.data.versions.at(-1).from_version, calls], ['upload', 1, []]);
  assert.equal((await request('POST', versions, { template: 'type', generate: true })).status, 422);
  assert.equal((await send(versions, { generate: 'true', image: await picture().png().toBuffer() })).status, 422);
  await request('DELETE', `/api/thumbnails/${id}`);
  assert.deepEqual(await readdir(join(dir, 'images')), []);
});

test('versions made at the same time get their own numbers; delete removes the files', async () => {
  const { id } = await create();
  await Promise.all(['a', 'b', 'c'].map((headline) => request('POST', `/api/thumbnails/${id}/versions`, { headline })));
  assert.deepEqual((await request('GET', `/api/thumbnails/${id}`)).data.versions.map((item: any) => item.version), [1, 2, 3, 4]);
  await request('DELETE', `/api/thumbnails/${id}`);
  assert.deepEqual(await readdir(join(dir, 'images')), []);
  assert.equal((await request('GET', `/api/thumbnails/${id}`)).status, 404);
});

test('saved brands: create, use, edit, delete', async () => {
  const logo = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="50"><rect width="200" height="50" fill="red"/></svg>').toString('base64')}`;
  const brand = { id: 'valueloop', name: 'ValueLoop', accent: '#0F9D58', heading_font: 'poppins', default_template: 'type', logo };
  const made = await request('POST', '/api/brands', brand);
  assert.equal(made.status, 201);
  assert.match(made.data.logo, /^data:image\/png;base64,/);
  assert.equal((await request('POST', '/api/brands', brand)).status, 409);
  for (const bad of [{ accent: 'red' }, { heading_font: 'comic' }, { default_template: 'x' }, { radius: 99 }, { logo: 'bukan gambar' }, { nope: 1 }]) assert.equal((await request('PATCH', '/api/brands/valueloop', bad)).status, 422, JSON.stringify(bad));

  const thumbnail = await create({ title: 'Tes', brand: 'valueloop' });
  assert.deepEqual([thumbnail.versions[0].template, thumbnail.brand], ['type', { id: 'valueloop', name: 'ValueLoop' }]);
  const pixel = async (version: number) => {
    const { response } = await request('GET', `/api/thumbnails/${thumbnail.id}/versions/${version}/image?format=png`);
    return [...(await sharp(Buffer.from(await response.arrayBuffer())).removeAlpha().extract({ left: 5, top: 5, width: 1, height: 1 }).raw().toBuffer())];
  };
  assert.deepEqual(await pixel(1), [0x0f, 0x9d, 0x58]);
  await request('PATCH', '/api/brands/valueloop', { accent: '#aa0000' });
  await request('POST', `/api/thumbnails/${thumbnail.id}/versions`, { template: 'type' });
  assert.deepEqual(await pixel(2), [0xaa, 0, 0]);
  assert.equal((await request('DELETE', '/api/brands/valueloop')).status, 200);
  assert.equal((await request('POST', `/api/thumbnails/${thumbnail.id}/versions`, { headline: 'Baru' })).status, 201);
  assert.equal((await request('POST', '/api/thumbnails', { title: 'Tes', brand: 'valueloop' })).status, 404);
});

test('there is always one default brand', async () => {
  assert.equal((await create()).brand.id, 'frendi');
  assert.equal((await request('DELETE', '/api/brands/frendi')).status, 422);
  assert.equal((await request('PATCH', '/api/brands/frendi', { is_default: false })).status, 422);
  await request('POST', '/api/brands', { id: 'b', name: 'B', is_default: true });
  assert.deepEqual((await request('GET', '/api/brands')).data.map((item: any) => [item.id, item.is_default]), [['b', true], ['frendi', false]]);
  assert.equal((await create()).brand.id, 'b');
});

test('a brand can be described in the request', async () => {
  const made = await create({ title: 'Tes', template: 'light', brand: { name: 'Sekali Pakai', light: '#ffeecc' } });
  assert.deepEqual(made.brand, { id: null, name: 'Sekali Pakai' });
  assert.equal((await request('POST', '/api/thumbnails', { title: 'Tes', brand: { accent: '#ffffff' } })).status, 422);
});

test('images come as WebP, PNG, or JPEG', async () => {
  const { versions: [version] } = await create({ title: 'Tes', template: 'type' });
  for (const [format, url] of Object.entries<string>(version.images)) {
    const { response } = await request('GET', url);
    assert.equal(response.headers.get('content-type'), `image/${format}`);
    assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).format, format);
  }
  assert.equal((await request('GET', `${version.image_url}?format=gif`)).status, 422);
});

test('starts without any configuration; platform keys are set on the dashboard', async () => {
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  app = createApp(loadConfig({ CLOUDFLARE_API_BASE: base }), store);
  for (const Authorization of ['Bearer ', 'Bearer undefined', 'Bearer']) assert.equal((await request('GET', '/api/templates', undefined, { Authorization })).status, 401);
  const me = cookieOf((await request('POST', '/api/setup', account, {})).response);
  const as = (method: string, path: string, body?: unknown) => request(method, path, body, me);
  assert.deepEqual((await as('GET', '/api/settings')).data, {
    cloudflare: { account_id: '', api_token: null, ready: false, source: null } });
  assert.equal((await as('POST', '/api/thumbnails', { title: 'Teks', template: 'type' })).status, 201);
  const missing = await as('POST', '/api/thumbnails', { title: 'Gambar' });
  assert.equal(missing.status, 503); assert.match(missing.error, /Settings/);

  const account_id = 'a'.repeat(32); const cloudflare = '/api/settings/cloudflare';
  assert.equal((await as('PUT', cloudflare, { account_id })).status, 422, 'a token is needed');
  assert.equal((await as('PUT', cloudflare, { account_id: 'x', api_token: 'good-cloudflare-token' })).status, 422);
  assert.equal((await as('PUT', cloudflare, { account_id, api_token: 'refused-token' })).status, 422);
  assert.equal((await as('GET', '/api/settings')).data.cloudflare.ready, false, 'a refused token is not saved');
  const saved = await as('PUT', cloudflare, { account_id, api_token: 'good-cloudflare-token' });
  assert.deepEqual(saved.data.cloudflare, { account_id, api_token: '…oken', ready: true, source: 'dashboard' });
  assert.equal((await as('PUT', cloudflare, { account_id: 'b'.repeat(32) })).status, 200, 'the token stays when left out');
  assert.equal((await as('POST', '/api/thumbnails', { title: 'Gambar' })).status, 201, 'works without a restart');
  assert.equal((await stat(join(dir, 'thumbnails.db'))).mode & 0o777, 0o600);

  assert.equal((await as('DELETE', '/api/settings/other')).status, 404);
});

test('settings: the environment is used until something is saved, and API keys cannot reach them', async () => {
  assert.equal((await request('GET', '/api/settings')).status, 403);
  assert.equal((await request('DELETE', '/api/settings/cloudflare')).status, 403);
  addAccount();
  const me = cookieOf((await login()).response);
  const { data, response } = await request('GET', '/api/settings', undefined, me);
  assert.equal(data.cloudflare.source, 'env');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const body = { account_id: 'a'.repeat(32), api_token: 'good-cloudflare-token' };
  assert.equal((await request('PUT', '/api/settings/cloudflare', body, me)).data.cloudflare.source, 'dashboard');
  assert.equal((await request('DELETE', '/api/settings/cloudflare', undefined, me)).data.cloudflare.source, 'env');
});

test('a database from before articles were removed still opens, without the leftovers', async () => {
  const old = await mkdtemp(join(tmpdir(), 'thumb-old-'));
  const db = new DatabaseSync(join(old, 'thumbnails.db'));
  db.exec(`CREATE TABLE thumbnails (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT, title TEXT NOT NULL, summary TEXT, category TEXT NOT NULL, tags TEXT NOT NULL, brand_id TEXT, design TEXT NOT NULL, applied_version INTEGER, created_at TEXT NOT NULL);
    CREATE TABLE settings (name TEXT PRIMARY KEY, value TEXT NOT NULL); INSERT INTO settings VALUES ('site', '{"key":"secret"}');
    INSERT INTO thumbnails (slug, title, category, tags, design, created_at) VALUES ('post', 'Lama', 'Blog', '[]', '{}', '2026-01-01');`);
  db.close();
  const upgraded = new Store(old);
  assert.equal(upgraded.setting('site'), null);
  assert.equal(upgraded.get(1)!.title, 'Lama'); assert.ok(!('slug' in upgraded.get(1)!));
  assert.equal(upgraded.create({ title: 'Baru', summary: null, category: 'Blog', tags: [], brand_id: null, design: upgraded.get(1)!.design }), 2);
  upgraded.close(); await rm(old, { recursive: true });
});
