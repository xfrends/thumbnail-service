/**
 * Card layouts (1200x630). To add one, append it to `templates`: the API, the dashboard, and the
 * previews pick it up. Take colours, fonts, and corners from the design, never hard-coded, so it works for every brand.
 * `tone` is the background the illustration is drawn on; null means no illustration, so the template
 * works without Workers AI. `wide` gives the card a 1200x630 picture with the subject on the right,
 * instead of the square one.
 */
import { FONTS, type Design } from './brand.ts';
import { alpha, isDark, mix, readable } from './color.ts';

export type Tone = 'dark' | 'light';
export type CardInput = { headline: string; category: string; art: string | null; design: Design };
export type Template = { id: string; name: string; description: string; tone: Tone | null; wide?: boolean; card: (input: CardInput) => Node };
export type Node = { type: string; props: Record<string, unknown> };

type Style = Record<string, string | number>;
const box = (style: Style, ...children: Array<Node | string>): Node => ({ type: 'div', props: { style: { display: 'flex', boxSizing: 'border-box', ...style }, children } });
const image = (src: string, size: number, style: Style): Node => ({ type: 'img', props: { src, width: size, height: size, style: { position: 'absolute', ...style } } });

const ink = (background: string) => (isDark(background) ? '#ffffff' : '#1f1c1d');

const brandMark = (design: Design, background: string) => {
  const logo = isDark(background) ? design.logo_dark : design.logo; // the other one could be invisible here
  if (logo) {
    const header = Buffer.from(logo.slice(logo.indexOf(',') + 1, logo.indexOf(',') + 45), 'base64'); // PNG: width and height at 16 and 20
    const scale = Math.min(44 / header.readUInt32BE(20), 280 / header.readUInt32BE(16));
    return { type: 'img', props: { src: logo, width: Math.round(header.readUInt32BE(16) * scale), height: Math.round(header.readUInt32BE(20) * scale) } };
  }
  const accent = readable(design.accent, background, 4.5);
  const style = { fontFamily: 'Heading', fontSize: 28, color: ink(background) };
  return design.mark === 'code'
    ? box(style, box({ color: accent, marginRight: 2 }, '<'), design.name, box({ color: accent, marginLeft: 8 }, '/>'))
    : box(style, design.name);
};
const eyebrow = (text: string, design: Design, background: string) => box({ fontFamily: 'Body', fontSize: 18, letterSpacing: 2.2, color: readable(design.accent, background, 6) }, text.toUpperCase());
const link = (design: Design, background: string) => box({ fontFamily: 'Body', fontSize: 20, color: mix(ink(background), background, 0.3) }, design.url);

/** The largest size that fits: four lines at most until `min` is reached, and never taller than `height`. */
const fit = (words: string[], letter: number, { width, height, max, min }: Fit) => {
  for (let size = max; size > min; size -= 2) {
    const room = width / (size * letter);
    let lines = 1; let used = 0; let tooLong = false;
    for (const { length } of words) {
      if (length > room) tooLong = true;
      if (used && used + 1 + length > room) { lines += 1; used = length; } else used += (used ? 1 : 0) + length;
    }
    if (!tooLong && lines <= 4 && lines * size * 1.12 <= height) return size;
  }
  return min;
};
type Fit = { width: number; height: number; max: number; min: number };

/** One box per word, so "Self-Hosted" is not split at its hyphen; only a word wider than the line breaks. */
const heading = (text: string, design: Design, background: string, room: Fit, style: Style = {}) => {
  const words = text.split(/\s+/);
  const letter = FONTS[design.heading_font].width;
  const size = fit(words, letter, room);
  return box({ width: room.width, flexWrap: 'wrap', fontFamily: 'Heading', fontSize: size, lineHeight: 1.12, letterSpacing: -size / 45, color: ink(background), ...style },
    ...words.map((word) => box({ maxWidth: room.width, marginRight: size * 0.24, ...(word.length * size * letter <= room.width ? { whiteSpace: 'nowrap' } : { wordBreak: 'break-all' }) }, word)));
};

export const templates: Template[] = [
  {
    id: 'split', name: 'Split dark', description: 'Headline on the left, blended illustration on the right', tone: 'dark',
    card: ({ headline, category, art, design }) => box({ width: 1200, height: 630, padding: 24, background: mix(design.dark, '#000000', 0.35) },
      box({ position: 'relative', width: 1152, height: 582, borderRadius: design.radius, overflow: 'hidden', background: design.dark },
        ...(art ? [image(art, 582, { right: 0, top: 0 })] : []),
        box({ position: 'absolute', right: 382, top: 0, width: 201, height: 582, backgroundImage: `linear-gradient(90deg, ${design.dark}, ${alpha(design.dark, 0)})` }),
        box({ position: 'absolute', left: 44, top: 40, width: 560, height: 502, flexDirection: 'column', justifyContent: 'space-between' },
          brandMark(design, design.dark),
          box({ flexDirection: 'column', gap: 18 }, eyebrow(category, design, design.dark), heading(headline, design, design.dark, { width: 560, height: 330, max: 56, min: 32 })),
          link(design, design.dark)))),
  },
  {
    id: 'cover', name: 'Full cover', description: 'Full-bleed illustration, headline at the bottom left', tone: 'dark', wide: true,
    card: ({ headline, category, art, design }) => {
      const shade = mix(design.dark, '#000000', 0.35);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.dark },
        ...(art ? [{ type: 'img', props: { src: art, width: 1200, height: 630, style: { position: 'absolute', left: 0, top: 0 } } }] : []),
        box({ position: 'absolute', left: 0, top: 0, width: 1200, height: 630, backgroundImage: `linear-gradient(75deg, ${alpha(shade, 0.95)} 0%, ${alpha(shade, 0.82)} 38%, ${alpha(shade, 0)} 68%)` }),
        box({ position: 'absolute', left: 56, top: 48, width: 1088, height: 534, flexDirection: 'column', justifyContent: 'space-between' },
          box({ justifyContent: 'space-between', alignItems: 'center' }, brandMark(design, shade), link(design, shade)),
          box({ flexDirection: 'column', gap: 16 }, eyebrow(category, design, shade), heading(headline, design, shade, { width: 570, height: 370, max: 62, min: 32 }))));
    },
  },
  {
    id: 'light', name: 'Split light', description: 'Light background, framed illustration', tone: 'light',
    card: ({ headline, category, art, design }) => box({ width: 1200, height: 630, padding: 40, background: design.light, justifyContent: 'space-between' },
      box({ width: 540, height: 550, padding: '12px 0 12px 16px', flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, design.light),
        box({ flexDirection: 'column', gap: 18 }, eyebrow(category, design, design.light), heading(headline, design, design.light, { width: 520, height: 350, max: 56, min: 32 })),
        link(design, design.light)),
      box({ position: 'relative', width: 550, height: 550, borderRadius: design.radius, overflow: 'hidden', background: mix(design.light, '#000000', 0.06) },
        ...(art ? [image(art, 550, { left: 0, top: 0 })] : []))),
  },
  {
    id: 'spotlight', name: 'Spotlight', description: 'Centered illustration and headline', tone: 'dark',
    card: ({ headline, category, art, design }) => {
      const back = mix(design.dark, '#000000', 0.25);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: back, backgroundImage: `radial-gradient(circle at 50% 30%, ${mix(back, design.accent, 0.4)} 0%, ${back} 62%)`, flexDirection: 'column', alignItems: 'center' },
        box({ position: 'absolute', left: 48, top: 40 }, brandMark(design, back)),
        box({ position: 'absolute', right: 48, top: 44 }, link(design, back)),
        box({ position: 'relative', width: 290, height: 290, marginTop: 48, borderRadius: 145, overflow: 'hidden', background: design.dark, border: `3px solid ${readable(design.accent, back, 4.5)}` },
          ...(art ? [image(art, 284, { left: 0, top: 0 })] : [])),
        box({ width: 1000, marginTop: 22, flexDirection: 'column', alignItems: 'center', gap: 12 },
          eyebrow(category, design, back), heading(headline, design, back, { width: 1000, height: 180, max: 54, min: 30 }, { justifyContent: 'center' })));
    },
  },
  {
    id: 'type', name: 'Typography', description: 'Text only, no AI and no quota usage', tone: null,
    card: ({ headline, category, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.accent },
      box({ position: 'absolute', right: -150, top: -190, width: 620, height: 620, borderRadius: 310, border: `90px solid ${mix(design.accent, '#ffffff', 0.08)}` }),
      box({ position: 'absolute', right: 90, bottom: -210, width: 360, height: 360, borderRadius: 180, background: mix(design.accent, '#000000', 0.16) }),
      box({ position: 'absolute', left: 64, top: 56, width: 960, height: 518, flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, design.accent),
        box({ flexDirection: 'column', gap: 22 }, eyebrow(category, design, design.accent), heading(headline, design, design.accent, { width: 960, height: 350, max: 80, min: 40 })),
        link(design, design.accent))),
  },
];

export const findTemplate = (id: string) => templates.find((template) => template.id === id);
