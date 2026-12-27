import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Resvg } from '@resvg/resvg-js';
import satori, { type Font } from 'satori';
import sharp from 'sharp';
import { FONTS, type Design, type FontId } from './brand.ts';
import { AppError } from './errors.ts';
import type { CardInput, Picture, Template, Tone } from './templates.ts';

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

/** The largest picture that is read, in pixels, so a small file cannot unpack into gigabytes. */
const MAX_PIXELS = 50_000_000;
const MIN_SIDE = 300;

/** An uploaded picture, upright, without metadata, and no larger than a card can use. */
export async function cleanPicture(bytes: Buffer): Promise<{ bytes: Buffer; extension: 'png' | 'jpg' }> {
  const options = { limitInputPixels: MAX_PIXELS };
  const meta = await sharp(bytes, options).metadata().catch(() => null);
  if (!meta || !['png', 'jpeg', 'webp'].includes(meta.format ?? '')) throw new AppError(422, 'Cannot read the image; send a PNG, JPEG, or WebP up to 50 megapixels');
  if (Math.min(meta.width, meta.height) < MIN_SIDE) throw new AppError(422, `The image must be at least ${MIN_SIDE}×${MIN_SIDE} pixels`);
  try {
    const picture = sharp(bytes, options).rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true });
    // Transparent parts take the card's background later, which differs per template.
    return meta.hasAlpha ? { bytes: await picture.png().toBuffer(), extension: 'png' } : { bytes: await picture.jpeg({ quality: 92 }).toBuffer(), extension: 'jpg' };
  } catch {
    throw new AppError(422, 'The image file is damaged');
  }
}

/** An uploaded picture fills the space; what does not fit is cut off around its most striking part. */
const cropUpload = (art: Buffer, { width, height, crop }: Picture, background: string) =>
  sharp(art).flatten({ background }).resize(width, height, { fit: 'cover', position: crop ?? sharp.strategy.attention }).jpeg({ quality: 92 }).toBuffer();

/** A drawn picture is square with one object on a plain background, which is continued sideways in a wide space so the object stays whole. */
const fitDrawing = async (art: Buffer, { width, height, side }: Picture) => {
  if (width === height) return art;
  if (width < height) return sharp(art).resize(width, height).jpeg({ quality: 92 }).toBuffer();
  const size = Math.min(width, Math.round(height * 1.27));
  const cropped = await sharp(art).resize(size, size).extract({ left: 0, top: Math.floor((size - height) / 2), width: size, height }).toBuffer();
  const left = side === 'right' ? width - size : Math.floor((width - size) / 2);
  return sharp(cropped).extend({ left, right: width - size - left, extendWith: 'copy' }).jpeg({ quality: 92 }).toBuffer();
};

/** A PNG. */
export async function renderCard(template: Template, input: Omit<CardInput, 'art'> & { art: Buffer | null }): Promise<Buffer> {
  const { design, uploaded } = input;
  const space = template.picture;
  const picture = space && input.art ? await (uploaded ? cropUpload(input.art, space, template.tone === 'light' ? design.light : design.dark) : fitDrawing(input.art, space)) : null;
  const art = picture && `data:image/jpeg;base64,${picture.toString('base64')}`;
  const card = template.card({ ...input, headline: printable(input.headline), category: printable(input.category), art });
  const svg = await satori(card as Parameters<typeof satori>[0], { width: 1200, height: 630, fonts: await fontsOf(design) });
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
    if (previews.size >= 200) previews.clear();
    preview = (async () => convert(await renderCard(template, { headline: 'Your headline goes here', category: 'Tutorial', design, uploaded: false, art: template.tone && await sampleArt(template.tone) }), 'webp'))();
    preview.catch(() => previews.delete(key));
    previews.set(key, preview);
  }
  return preview;
};
