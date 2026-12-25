// Reads a website's design system (colours, fonts, corners, name, logo) from its HTML and CSS, as a starting point for a brand.
import { converter, formatHex, parse as parseColor } from 'culori';
import { parse as parseHtml, type HTMLElement } from 'node-html-parser';
import sharp from 'sharp';
import { cleanLogo, FONTS, type FontId } from './brand.ts';
import { AppError } from './errors.ts';
import { fetchPublic } from './fetch-public.ts';

export type FoundFont = { site: string; id: FontId; exact: boolean };
export type FoundLogo = { source: string; logo: string | null; logo_dark: string | null };
export type Extracted = {
  /** Only what was found; the rest keeps its default. */
  design: { name: string; url: string; accent?: string; dark?: string; light?: string; heading_font?: FontId; body_font?: FontId; radius?: number; logo: string | null; logo_dark: string | null };
  found: { colors: string[]; heading_font: FoundFont | null; body_font: FoundFont | null; logos: FoundLogo[] };
};

const oklch = converter('oklch');
type Declaration = { selector: string; property: string; value: string; dark: boolean };

/** Flat list of declarations. Good enough for reading values; it does not have to be a full CSS parser. */
export function declarations(css: string): Declaration[] {
  const text = css.replace(/\/\*[^]*?(\*\/|$)/g, ' ');
  const result: Declaration[] = [];
  const stack: string[] = [];
  let start = 0; let quote = ''; let depth = 0;
  const flush = (end: number) => {
    const part = text.slice(start, end); const colon = part.indexOf(':');
    if (colon < 1 || !stack.length) return;
    const selector = stack.filter((item) => !item.startsWith('@')).join(' ');
    const dark = stack.some((item) => /prefers-color-scheme:\s*dark/.test(item)) || /\.dark\b|theme[-\w]*=["']?dark/.test(selector);
    result.push({ selector, property: part.slice(0, colon).trim().toLowerCase(), value: part.slice(colon + 1).replace(/!important/i, '').trim(), dark });
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote) { if (char === '\\') index += 1; else if (char === quote) quote = ''; continue; }
    if (char === '"' || char === "'") quote = char;
    else if (char === '(') depth += 1;
    else if (char === ')') depth = Math.max(0, depth - 1);
    else if (depth) continue; // for example a data: URL
    else if (char === '{') { stack.push(text.slice(start, index).trim()); start = index + 1; }
    else if (char === ';') { flush(index); start = index + 1; }
    else if (char === '}') { flush(index); stack.pop(); start = index + 1; }
  }
  return result;
}

const ROOT = /(^|[\s,])(:root|:host|html|body)(?![-\w])/;

/** Values with var() filled in, for the light or the dark theme. */
function resolver(list: Declaration[]) {
  const themes = [new Map<string, string>(), new Map<string, string>()];
  for (const { selector, property, value, dark } of list) {
    if (!property.startsWith('--')) continue;
    const at = Number(dark);
    if (!themes[at].has(property) || ROOT.test(selector)) themes[at].set(property, value);
  }
  const resolve = (value: string, dark: boolean, depth = 0): string => (depth > 8 || value.length > 2000 ? '' : value.replace(/var\(\s*(--[-\w]+)\s*(?:,((?:[^()]|\([^()]*\))*))?\)/g, (_all, name: string, fallback?: string) => {
    const next = (dark ? themes[1].get(name) : undefined) ?? themes[0].get(name) ?? fallback;
    return next === undefined ? '' : resolve(next, dark, depth + 1);
  }));
  return { resolve, themes };
}

/** #rrggbb of an opaque colour, also for shadcn's bare "222 47% 11%" and light-dark(). */
export function toHex(value: string, dark = false): string | null {
  let text = value.trim();
  const pair = text.match(/^light-dark\(((?:[^(),]|\([^()]*\))+),((?:[^(),]|\([^()]*\))+)\)$/i);
  if (pair) text = pair[dark ? 2 : 1].trim();
  if (/^[\d.]+(deg)?\s+[\d.]+%\s+[\d.]+%$/.test(text)) text = `hsl(${text})`;
  if (/^\d{1,3}[\s,]+\d{1,3}[\s,]+\d{1,3}$/.test(text)) text = `rgb(${text})`;
  let color;
  try { color = parseColor(text); } catch { return null; } // culori throws on some broken values
  return color && (color.alpha ?? 1) > 0.95 ? formatHex(color) : null;
}
/** The colour in a `background` shorthand. */
const firstColor = (value: string, dark: boolean) => toHex(value, dark) ?? toHex(value.match(/#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab|lab|lch)\([^()]*\)/i)?.[0] ?? '', dark);

const look = (hex: string) => { const { l, c } = oklch(hex)!; return { l, c }; };
const isColorful = (hex: string) => { const { l, c } = look(hex); return c > 0.06 && l > 0.25 && l < 0.93; };

/** A rule for one class, like Tailwind's ".bg-white", that sits on the element itself. */
const onElement = (selector: string, classes: Set<string>) => selector.startsWith('.') && classes.has(selector.slice(1).replace(/\\/g, ''));

export function readColors(list: Declaration[], themeColor: string | null, rootClasses = new Set<string>()) {
  const { resolve, themes } = resolver(list);
  const scores = new Map<string, number>();
  const add = (hex: string | null, points: number) => { if (hex && isColorful(hex)) scores.set(hex, (scores.get(hex) ?? 0) + points); };
  for (const [name, value] of themes[0]) {
    // Palettes that ship with WordPress and Bootstrap say nothing about the site.
    if (/^--(wp--preset|bs-(?!primary$|link-color$)|tw-)/.test(name) || /foreground|text|hover|contrast|on-/.test(name)) continue;
    const hex = toHex(resolve(value, false));
    if (/^--(?:[-\w]*-)?(primary|brand|accent)(-(color|default|base|main|500|600))?$/.test(name)) add(hex, /accent/.test(name) ? 45 : 60);
    else if (/primary|brand|accent/.test(name)) add(hex, 12);
    else add(hex, 1);
  }
  add(themeColor && toHex(themeColor), 25);
  const lights: string[] = []; const darks: string[] = []; const inks: string[] = [];
  const surface = (hex: string | null) => { if (hex) { const { l, c } = look(hex); if (l > 0.9 && c < 0.05) lights.push(hex); else if (l < 0.32) darks.push(hex); } };
  for (const { selector, property, value, dark } of list) {
    if (property.startsWith('--')) continue;
    const background = property === 'background' || property === 'background-color';
    if (!background && !['color', 'fill', 'border-color'].includes(property)) continue;
    const hex = firstColor(resolve(value, dark), dark);
    const root = /^(:root|html|body)$/.test(selector.split(',').at(-1)!.trim()) || /^(html|body)\b[^\s,>]*$/.test(selector) || onElement(selector, rootClasses);
    if (root && background) surface(hex);
    if (root && property === 'color' && !dark && hex && look(hex).l < 0.32) inks.push(hex);
    if (!/:(hover|focus|active)|error|danger|warning|success|alert/.test(selector)) add(hex, background && /btn|button|cta|primary/i.test(selector) ? 8 : /^a$|(^|,)a(,|$)/.test(selector) ? 8 : 1);
  }
  for (const [at, theme] of themes.entries()) for (const [name, value] of theme) if (/^--(color-)?(background|bg|surface|canvas|page)(-(color|primary|default|base))?$/.test(name)) {
    surface(toHex(resolve(value, at === 1), at === 1));
    if (/light-dark/.test(value)) surface(toHex(resolve(value, true), true));
  }
  for (const name of ['--foreground', '--color-foreground', '--text', '--color-text', '--ink']) { const hex = toHex(resolve(themes[0].get(name) ?? '', false)); if (hex && look(hex).l < 0.32) inks.push(hex); }

  const accents: string[] = [];
  for (const [hex] of [...scores].sort((a, b) => b[1] - a[1])) {
    const near = accents.some((other) => { const [a, b] = [oklch(hex)!, oklch(other)!]; const hue = Math.abs((a.h ?? 0) - (b.h ?? 0)); return Math.abs(a.l - b.l) < 0.08 && Math.abs(a.c - b.c) < 0.06 && Math.min(hue, 360 - hue) < 15; });
    if (!near) accents.push(hex);
    if (accents.length === 6) break;
  }
  return { accent: accents[0], dark: darks[0] ?? inks[0], light: lights[0], colors: [...new Set([...accents, ...darks.slice(0, 2), ...inks.slice(0, 1), ...lights.slice(0, 2)])].slice(0, 10) };
}

const GENERIC = /^(inherit|initial|unset|revert|var|serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[-\w]+|-apple-system|blinkmacsystemfont|segoe ui.*|apple color emoji|noto color emoji|arial|helvetica|helvetica neue|roboto)$/i;
/** next/font writes names like "__Inter_a1b2c3" and "Inter Fallback". */
const cleanFont = (name: string) => name.trim().replace(/^["']|["']$/g, '').replace(/^__(.+)_[0-9a-f]{4,}$/i, '$1').replace(/_/g, ' ').replace(/ (Fallback|Variable|VF)$/i, '').trim();
const SIMILAR: Array<[RegExp, FontId]> = [
  [/serif(?!.*sans)|garamond|georgia|playfair|merriweather|lora|times|baskerville|bodoni|caslon|fraunces|newsreader|tiempos|charter|crimson|spectral/i, 'source-serif-4'],
  [/montserrat|outfit|nunito|quicksand|raleway|urbanist|lexend|gilroy|futura|circular|sora|rubik|comfortaa|varela|josefin|league spartan/i, 'poppins'],
  [/jakarta|dm sans|manrope|figtree|onest|satoshi|general sans|red hat|albert|be vietnam|mulish|gantari/i, 'plus-jakarta-sans'],
  [/space|syne|unbounded|chakra|orbitron|archivo|clash/i, 'space-grotesk'],
  [/grotesk|grotesque|bricolage|instrument sans|schibsted|familjen|hanken/i, 'host-grotesk'],
];
export function matchFont(site: string): FoundFont {
  const exact = (Object.keys(FONTS) as FontId[]).find((id) => FONTS[id].name.toLowerCase() === site.toLowerCase().replace(/^source serif( pro)?$/, 'source serif 4'));
  return { site, id: exact ?? SIMILAR.find(([pattern]) => pattern.test(site))?.[1] ?? 'inter', exact: exact !== undefined };
}
export function readFonts(list: Declaration[], linked: string[], rootClasses = new Set<string>(), headingClasses = new Set<string>()) {
  const { resolve, themes } = resolver(list);
  const first = (value: string | undefined) => {
    const families = resolve(value ?? '', false).split(',').map(cleanFont).filter(Boolean);
    return families[0] && !GENERIC.test(families[0]) && !/mono|code|icon|awesome|emoji/i.test(families[0]) ? families[0] : undefined;
  };
  const rule = (pattern: RegExp, classes: Set<string>) => list.filter(({ selector, property }) => ['font-family', 'font'].includes(property) && (onElement(selector, classes) || selector.split(',').some((item) => pattern.test(item.trim()))))
    .map(({ property, value }) => first(property === 'font' ? resolve(value, false).replace(/^.*?\d[\w.%]*(\s*\/\s*[\w.%]+)?\s+/, '') : value)).find(Boolean);
  const variable = (pattern: RegExp) => [...themes[0]].filter(([name]) => pattern.test(name)).map(([, value]) => first(value)).find(Boolean);
  const text = linked.filter((name) => !/mono|code|icon|symbols/i.test(name));
  const body = rule(/^(body|html|:root|:host)$/, rootClasses) ?? variable(/^--(default-)?(font|ff)(-family)?-(sans|body|base|text|primary)$/) ?? text[0];
  const heading = rule(/^(h1|h2|\.h1|\.heading|\.title|\.display)$/, headingClasses) ?? variable(/^--(font|ff)(-family)?-(heading|headings|display|title|serif)$/) ?? text.find((name) => name !== body) ?? body;
  return { heading: heading ? matchFont(heading) : null, body: body ? matchFont(body) : null };
}

/** Corners of the site's buttons and cards, doubled because the card is about twice as large as anything on a page. */
export function readRadius(list: Declaration[]) {
  const { resolve, themes } = resolver(list);
  const pixels = (value: string) => { const match = value.trim().match(/^([\d.]+)(px|rem|em)?$/); return match ? Number(match[1]) * (match[2] && match[2] !== 'px' ? 16 : 1) : NaN; };
  const fromVariable = [...themes[0]].filter(([name]) => /^--(border-)?radius(-(default|base|md|lg|card))?$/.test(name)).map(([, value]) => pixels(resolve(value, false))).find((value) => value >= 0);
  const counts = new Map<number, number>();
  for (const { selector, property, value } of list) if (property === 'border-radius' && /btn|button|card|panel|input/i.test(selector)) {
    const size = pixels(resolve(value, false));
    if (size >= 0 && size <= 32) counts.set(size, (counts.get(size) ?? 0) + 1);
  }
  const value = fromVariable ?? [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  return value === undefined ? undefined : Math.min(40, Math.round(value * 2));
}

/** Sorts a logo into the version for light and for dark backgrounds. One-colour logos get the other version too. */
export async function sortLogo(bytes: Buffer): Promise<{ logo: string | null; logo_dark: string | null } | null> {
  const png = await cleanLogo(`data:;base64,${bytes.toString('base64')}`).catch(() => null);
  if (!png) return null;
  const { data, info } = await sharp(Buffer.from(png.replace(/^data:[^,]*,/, ''), 'base64')).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  if (info.width < 16 || info.height < 16) return null;
  let visible = 0; let light = 0; let colored = 0; let bright = 0; let dim = 0;
  for (let at = 0; at < data.length; at += 4) {
    if (data[at + 3] < 128) continue;
    const [r, g, b] = [data[at], data[at + 1], data[at + 2]]; const max = Math.max(r, g, b);
    const level = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
    visible += 1; light += level; if (max - Math.min(r, g, b) > 40) colored += 1; if (level > 0.8) bright += 1; if (level < 0.25) dim += 1;
  }
  const total = info.width * info.height;
  if (visible < total * 0.005) return null;
  if (visible > total * 0.97) { // a picture with its own background
    const corner = (0.2126 * data[0] + 0.7152 * data[1] + 0.0722 * data[2]) / 255;
    return { logo: png, logo_dark: corner > 0.85 ? null : png };
  }
  light /= visible;
  if (colored / visible < 0.03 && (light < 0.35 || light > 0.75)) {
    const other = Buffer.from(data); const level = light < 0.35 ? 255 : 24;
    for (let at = 0; at < other.length; at += 4) other.fill(level, at, at + 3);
    const flipped = `data:image/png;base64,${(await sharp(other, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer()).toString('base64')}`;
    return light < 0.35 ? { logo: png, logo_dark: flipped } : { logo: flipped, logo_dark: png };
  }
  // Part of it would disappear on a background of the same brightness.
  return { logo: bright / visible > 0.3 ? null : png, logo_dark: dim / visible > 0.3 ? null : png };
}

type LogoSource = { source: string; svg?: string; href?: string };
function logoSources(root: HTMLElement, jsonLd: any[]): LogoSource[] {
  const list: LogoSource[] = [];
  const named = (node: HTMLElement) => /logo|brand/i.test(`${node.getAttribute('class')} ${node.getAttribute('id')} ${node.getAttribute('alt')} ${node.getAttribute('src')?.slice(0, 300)} ${node.getAttribute('aria-label')}`);
  const inHome = (node: HTMLElement) => { for (let at: HTMLElement | null = node; at; at = at.parentNode) if (at.rawTagName?.toLowerCase() === 'a') return /^(\/|\.\/|#|https?:\/\/[^/]+\/?)$/.test(at.getAttribute('href') ?? '') || named(at); return false; };
  const graphics = root.querySelectorAll('header img, header svg, nav img, nav svg');
  const header = new Set(graphics.filter((node) => inHome(node) || named(node)));
  // Outside the header it is often a customer's or partner's logo, so those are only offered.
  const others = root.querySelectorAll('img').filter((node) => !header.has(node) && named(node));
  for (const node of [...[...header].slice(0, 3), ...others.slice(0, 2)]) {
    const source = header.has(node) ? 'Site header' : 'Page image';
    if (node.rawTagName.toLowerCase() === 'svg') list.push({ source, svg: node.outerHTML });
    else { const href = node.getAttribute('src') || node.getAttribute('data-src'); if (href) list.push({ source, href }); }
  }
  for (const item of jsonLd) { const href = typeof item?.logo === 'string' ? item.logo : item?.logo?.url; if (typeof href === 'string') list.push({ source: 'Site metadata', href }); }
  const links = root.querySelectorAll('link[rel]');
  const icon = links.find((node) => /apple-touch-icon/i.test(node.getAttribute('rel')!)) ?? links.find((node) => /\bicon\b/i.test(node.getAttribute('rel')!) && /svg|png/i.test(`${node.getAttribute('type')} ${node.getAttribute('href')}`));
  if (icon?.getAttribute('href')) list.push({ source: 'Site icon', href: icon.getAttribute('href')! });
  return list;
}

const parseSite = (input: string) => {
  try { return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(input) ? input : `https://${input}`); } catch { throw new AppError(422, 'Invalid URL'); }
};

export async function extractDesign(input: string, allowPrivate = false): Promise<Extracted> {
  const signal = AbortSignal.timeout(20_000);
  const get = (url: string, maxBytes: number) => fetchPublic(url, { maxBytes, signal, allowPrivate });
  const page = await get(parseSite(input).href, 5_000_000).catch((error) => {
    if (error instanceof AppError) throw error;
    if (signal.aborted) throw new AppError(422, 'The site took too long to respond');
    throw new AppError(422, error.code === 'ENOTFOUND' ? 'Site not found. Check the URL' : `Cannot open the site (${error.code ?? 'failed'})`);
  });
  if (!/html/i.test(page.type)) throw new AppError(422, 'That URL is not a web page');
  const root = parseHtml(page.body.toString('utf8'), { blockTextElements: { script: true, style: true, noscript: false } });
  const absolute = (href: string) => { try { return new URL(href.trim(), page.url).href; } catch { return null; } };
  const meta = (name: string) => root.querySelectorAll('meta').find((node) => (node.getAttribute('property') ?? node.getAttribute('name'))?.toLowerCase() === name)?.getAttribute('content')?.trim() || null;

  const links = root.querySelectorAll('link[rel]').filter((node) => /stylesheet/i.test(`${node.getAttribute('rel')} ${node.getAttribute('as') === 'style' ? 'stylesheet' : ''}`)).map((node) => absolute(node.getAttribute('href') ?? '')).filter((href) => href !== null);
  const linked = [...links, ...root.querySelectorAll('style').map((node) => node.text)].flatMap((text) => [...text.matchAll(/fonts\.(?:googleapis|bunny)\.[a-z]+\/css2?\?[^"')\s]+/g)].flatMap(([url]) => [...url.matchAll(/family=([^&:]+)/g)].map(([, name]) => cleanFont(decodeURIComponent(name.replace(/\+/g, ' ')).split('|')[0]))));
  // One broken stylesheet does not matter.
  const sheets = await Promise.all([...new Set(links)].filter((href) => !/fonts\.(googleapis|bunny)/.test(href)).slice(0, 10).map((href) => get(href, 3_000_000).then(({ body }) => body.toString('utf8'), () => '')));
  const css = [...sheets, ...root.querySelectorAll('style').map((node) => node.text)].join('\n').slice(0, 8_000_000);
  const list = declarations(css);

  const classes = (selector: string) => new Set(root.querySelectorAll(selector).slice(0, 3).flatMap((node) => (node.getAttribute('class') ?? '').split(/\s+/)).filter(Boolean));
  const rootClasses = new Set([...classes('html'), ...classes('body')]);

  const colors = readColors(list, meta('theme-color'), rootClasses);
  const fonts = readFonts(list, linked, rootClasses, classes('h1'));
  const radius = readRadius(list);

  const jsonLd = root.querySelectorAll('script[type="application/ld+json"]').flatMap((node) => { try { const data = JSON.parse(node.text); return [data, ...(Array.isArray(data) ? data : data['@graph'] ?? [])].flat(); } catch { return []; } })
    .filter((item) => /Organization|WebSite|Person|Brand|Corporation/.test(String(item?.['@type'])));
  const logos: FoundLogo[] = [];
  for (const { source, svg, href } of logoSources(root, jsonLd)) {
    if (logos.length === 5) break;
    try {
      const url = href && !href.startsWith('data:') ? absolute(href) : null;
      let bytes = svg ? Buffer.from(svg) : url ? (await get(url, 2_000_000)).body : null;
      if (href?.startsWith('data:')) bytes = /;base64,/.test(href) ? Buffer.from(href.replace(/^[^,]*,/, ''), 'base64') : Buffer.from(decodeURIComponent(href.replace(/^[^,]*,/, '')));
      if (!bytes) continue;
      // Inline SVG leans on the page: its colour, its namespace and var().
      if (svg) bytes = Buffer.from(svg.replace(/currentColor|var\([^)]*\)/gi, '#181818').replace(/^<svg(?![^>]*xmlns=)/i, '<svg xmlns="http://www.w3.org/2000/svg"'));
      const sorted = await sortLogo(bytes);
      if (sorted && (sorted.logo || sorted.logo_dark) && !logos.some((item) => item.logo === sorted.logo && item.logo_dark === sorted.logo_dark)) logos.push({ source, ...sorted });
    } catch { /* the next one */ }
  }

  const host = new URL(page.url).hostname.replace(/^www\./, '');
  const title = root.querySelector('title')?.text.trim().split(/\s+[|–—·•-]\s+/) ?? [];
  const short = title.filter(Boolean).sort((a, b) => a.length - b.length)[0];
  const name = (meta('og:site_name') ?? jsonLd.find((item) => typeof item?.name === 'string')?.name ?? meta('application-name') ?? (short && short.length <= 30 ? short : host)).trim().slice(0, 40);
  // An icon alone does not say whose card it is, so that one is only offered.
  const best = logos.find((item) => ['Site header', 'Site metadata'].includes(item.source));
  return {
    design: {
      name, url: host.slice(0, 60), logo: best?.logo ?? null, logo_dark: best?.logo_dark ?? null,
      ...(colors.accent ? { accent: colors.accent } : {}), ...(colors.dark ? { dark: colors.dark } : {}), ...(colors.light ? { light: colors.light } : {}),
      ...(fonts.heading ? { heading_font: fonts.heading.id } : {}), ...(fonts.body ? { body_font: fonts.body.id } : {}), ...(radius === undefined ? {} : { radius }),
    },
    found: { colors: colors.colors, heading_font: fonts.heading, body_font: fonts.body, logos },
  };
}
