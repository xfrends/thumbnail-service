import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import satori, { type Font } from 'satori';
import sharp from 'sharp';
import { FONTS, type Design, type FontId } from './brand.ts';
import type { CardInput, Template, Tone } from './templates.ts';

export const FORMATS = { webp: 'image/webp', png: 'image/png', jpeg: 'image/jpeg' } as const;
export type Format = keyof typeof FORMATS;

/** Cards are stored as PNG and converted when asked for, so no format is a copy of a lossy one. */
export const convert = (png: Buffer, format: Format): Promise<Buffer> => {
  if (format === 'png') return Promise.resolve(png);
  return format === 'webp' ? sharp(png).webp({ quality: 88 }).toBuffer() : sharp(png).jpeg({ quality: 90, mozjpeg: true, chromaSubsampling: '4:4:4' }).toBuffer();
};

const files = new Map<string, Promise<Buffer>>();
const load = (id: FontId, subset: 'latin' | 'latin-ext', weight: number) => {
  const path = `@fontsource/${id}/files/${id}-${subset}-${weight}-normal.woff`;
  let file = files.get(path);
  if (!file) files.set(path, file = readFile(fileURLToPath(import.meta.resolve(path))));
  return file;
};
/** Templates use the names Heading and Body; the latin-ext files only serve letters the first two do not have. */
const fontsOf = (design: Design): Promise<Font[]> => {
  const heading = FONTS[design.heading_font].heading;
  return Promise.all(([
    ['Heading', design.heading_font, 'latin', heading], ['Body', design.body_font, 'latin', 500],
    ['Heading Ext', design.heading_font, 'latin-ext', heading], ['Body Ext', design.body_font, 'latin-ext', 500],
  ] as const).map(async ([name, id, subset, weight]) => ({ name, data: await load(id, subset, weight), weight })));
};

/** Emoji and invisible characters have no glyph in the fonts and would show as boxes. */
const printable = (text: string) => text.replace(/[\p{Extended_Pictographic}\p{Cf}\uFE0F]/gu, '').replace(/\u2011/g, '-').replace(/\s+/g, ' ').trim();

/** Square picture to 1200x630 with the subject on the right; the plain background is continued to the left. */
const widen = async (art: Buffer) => {
  const cropped = await sharp(art).resize(800, 800).extract({ left: 0, top: 85, width: 800, height: 630 }).toBuffer();
  return sharp(cropped).extend({ left: 400, extendWith: 'copy' }).jpeg({ quality: 92 }).toBuffer();
};

/** A PNG. */
export async function renderCard(template: Template, input: Omit<CardInput, 'art'> & { art: Buffer | null }): Promise<Buffer> {
  const picture = template.tone && input.art ? (template.wide ? await widen(input.art) : input.art) : null;
  const art = picture && `data:image/jpeg;base64,${picture.toString('base64')}`;
  const card = template.card({ ...input, headline: printable(input.headline), category: printable(input.category), art });
  const svg = await satori(card as Parameters<typeof satori>[0], { width: 1200, height: 630, fonts: await fontsOf(input.design) });
  return new Resvg(svg).render().asPng();
}

/** Stand-in illustration for previews, so they cost no AI quota. */
const sampleArt = (tone: Tone) => {
  const [back, front, side, top] = tone === 'dark' ? ['#24272d', '#3f7de0', '#2a5cb0', '#7fb0ff'] : ['#e9e5e0', '#4f86e8', '#386bc6', '#9cc1ff'];
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024"><rect width="1024" height="1024" fill="${back}"/><path d="M512 292 722 402 512 512 302 402Z" fill="${top}"/><path d="M302 402 512 512V752L302 642Z" fill="${front}"/><path d="M722 402 512 512V752L722 642Z" fill="${side}"/></svg>`)).jpeg().toBuffer();
};

const previews = new Map<string, Promise<Buffer>>();
export const renderPreview = (template: Template, design: Design): Promise<Buffer> => {
  const key = createHash('sha1').update(template.id).update(JSON.stringify(design)).digest('hex');
  let preview = previews.get(key);
  if (!preview) {
    if (previews.size >= 100) previews.clear();
    preview = (async () => convert(await renderCard(template, { headline: 'Your headline goes here', category: 'Tutorial', design, art: template.tone && await sampleArt(template.tone) }), 'webp'))();
    preview.catch(() => previews.delete(key));
    previews.set(key, preview);
  }
  return preview;
};
