import sharp from 'sharp';
import { z } from 'zod';
import { AppError } from './errors.ts';
import { templates } from './templates.ts';

/** Bundled fonts. `width` is the average letter width, used to size headlines. */
export const FONTS = {
  'host-grotesk': { name: 'Host Grotesk', heading: 500, width: 0.53 },
  inter: { name: 'Inter', heading: 600, width: 0.56 },
  'plus-jakarta-sans': { name: 'Plus Jakarta Sans', heading: 600, width: 0.57 },
  'space-grotesk': { name: 'Space Grotesk', heading: 600, width: 0.56 },
  poppins: { name: 'Poppins', heading: 600, width: 0.61 },
  'source-serif-4': { name: 'Source Serif 4', heading: 600, width: 0.52 },
} as const;
export type FontId = keyof typeof FONTS;
const fontIds = Object.keys(FONTS) as [FontId, ...FontId[]];

const color = z.string().trim().regex(/^#[0-9a-f]{6}$/i, 'color must be #rrggbb').transform((value) => value.toLowerCase());
const logo = z.string().max(2_800_000).nullable();

const fields = {
  name: z.string().trim().min(1).max(40),
  /** Text shown on the card, usually the domain. */
  url: z.string().trim().max(60),
  /** Without a logo: the plain name, or the name written as <name />. */
  mark: z.enum(['text', 'code']),
  accent: color, dark: color, light: color,
  heading_font: z.enum(fontIds), body_font: z.enum(fontIds),
  radius: z.int().min(0).max(40),
  /** How FLUX should draw, in English, e.g. "flat vector illustration, bold shapes". */
  illustration_style: z.string().trim().max(300).nullable().transform((value) => value || null),
  default_template: z.string().refine((id) => templates.some((template) => template.id === id), 'template not found'),
  /** PNG, JPEG, WebP, or SVG in base64 (a data: URL is fine): `logo` for light backgrounds, `logo_dark` for dark ones. */
  logo, logo_dark: logo,
};
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'id may contain only lowercase letters, digits, and hyphens');

export type Design = z.infer<z.ZodObject<typeof fields>>;
export type Brand = Design & { id: string; is_default: boolean };

export const BASE: Omit<Design, 'name'> = {
  url: '', mark: 'text', accent: '#3867d6', dark: '#171617', light: '#f4f2ef', heading_font: 'host-grotesk', body_font: 'inter',
  radius: 28, illustration_style: null, default_template: 'split', logo: null, logo_dark: null,
};
/** Created on the first start. */
export const FIRST_BRAND: Brand = { ...BASE, id: 'frendi', name: 'frendi', url: 'frendi.web.id', mark: 'code', is_default: true };

const partial = z.strictObject(fields).partial();
export const inlineBrand = partial.required({ name: true });
export const brandCreate = inlineBrand.extend({ id, is_default: z.boolean().optional() });
export const brandPatch = partial.extend({ is_default: z.boolean().optional() });

export const cleanLogo = async (value: string | null | undefined) => {
  if (!value) return value;
  try {
    const bytes = Buffer.from(value.replace(/^data:[^,]*,/, ''), 'base64');
    const { format } = await sharp(bytes).metadata();
    if (!['png', 'jpeg', 'webp', 'svg'].includes(format ?? '')) throw new Error(`format ${format}`);
    const png = await sharp(bytes, format === 'svg' ? { density: 300 } : {}).resize({ width: 560, height: 112, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    return `data:image/png;base64,${png.toString('base64')}`;
  } catch {
    throw new AppError(422, 'Cannot read the logo; send a PNG, JPEG, WebP, or SVG in base64');
  }
};

/** Logos are stored as small PNGs, whatever was sent. */
export async function withCleanLogos<T extends { logo?: string | null; logo_dark?: string | null }>(input: T): Promise<T> {
  const [light, dark] = await Promise.all([cleanLogo(input.logo), cleanLogo(input.logo_dark)]);
  return { ...input, ...(light === undefined ? {} : { logo: light }), ...(dark === undefined ? {} : { logo_dark: dark }) };
}
