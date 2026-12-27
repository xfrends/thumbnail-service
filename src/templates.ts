/**
 * Card layouts (1200x630). To add one, append it to `templates`: the API, the dashboard, and the
 * previews pick it up. Take colours, fonts, and corners from the design, never hard-coded, so it works for every brand.
 * `tone` is the background an AI illustration is drawn on; null means no picture, so the template
 * works without Workers AI. `picture` is the size the card shows it at: any picture, drawn or uploaded, is
 * made to fit. `side` keeps the subject of a drawn picture on the right, away from the text; `crop` keeps the
 * top of an uploaded one, for screenshots.
 */
import { FONTS, type Design } from './brand.ts';
import { alpha, isDark, mix, readable } from './color.ts';

export type Tone = 'dark' | 'light';
export type CardInput = { headline: string; category: string; art: string | null; uploaded: boolean; design: Design };
export type Picture = { width: number; height: number; side?: 'right'; crop?: 'top' };
export type Template = { id: string; name: string; description: string; /** Helps people and other systems choose. */ best_for: string; tone: Tone | null; picture?: Picture; card: (input: CardInput) => Node };
export type Node = { type: string; props: Record<string, unknown> };

type Style = Record<string, string | number>;
const box = (style: Style, ...children: Array<Node | string>): Node => ({ type: 'div', props: { style: { display: 'flex', boxSizing: 'border-box', ...style }, children } });
const image = (src: string | null, width: number, height: number, style: Style): Node[] => (src ? [{ type: 'img', props: { src, width, height, style: { position: 'absolute', ...style } } }] : []);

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

/** Keeps the brand and the address readable on a photo that may be bright at the top. */
const topShade = (shade: string) => box({ position: 'absolute', left: 0, top: 0, width: 1200, height: 200, backgroundImage: `linear-gradient(180deg, ${alpha(shade, 0.85)} 0%, ${alpha(shade, 0.6)} 45%, ${alpha(shade, 0)} 100%)` });

export const templates: Template[] = [
  {
    id: 'split', name: 'Split dark', description: 'Headline on the left, blended illustration on the right', best_for: 'Articles and tutorials in general', tone: 'dark', picture: { width: 582, height: 582 },
    card: ({ headline, category, art, design }) => box({ width: 1200, height: 630, padding: 24, background: mix(design.dark, '#000000', 0.35) },
      box({ position: 'relative', width: 1152, height: 582, borderRadius: design.radius, overflow: 'hidden', background: design.dark },
        ...image(art, 582, 582, { right: 0, top: 0 }),
        box({ position: 'absolute', right: 382, top: 0, width: 201, height: 582, backgroundImage: `linear-gradient(90deg, ${design.dark}, ${alpha(design.dark, 0)})` }),
        box({ position: 'absolute', left: 44, top: 40, width: 560, height: 502, flexDirection: 'column', justifyContent: 'space-between' },
          brandMark(design, design.dark),
          box({ flexDirection: 'column', gap: 18 }, eyebrow(category, design, design.dark), heading(headline, design, design.dark, { width: 560, height: 330, max: 56, min: 32 })),
          link(design, design.dark)))),
  },
  {
    id: 'cover', name: 'Full cover', description: 'Full-bleed illustration, headline at the bottom left', best_for: 'Pictures with the subject on the right and calm space on the left', tone: 'dark', picture: { width: 1200, height: 630, side: 'right' },
    card: ({ headline, category, art, uploaded, design }) => {
      const shade = mix(design.dark, '#000000', 0.35);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.dark },
        ...image(art, 1200, 630, { left: 0, top: 0 }),
        box({ position: 'absolute', left: 0, top: 0, width: 1200, height: 630, backgroundImage: `linear-gradient(75deg, ${alpha(shade, 0.95)} 0%, ${alpha(shade, 0.82)} ${uploaded ? 52 : 38}%, ${alpha(shade, 0)} ${uploaded ? 86 : 68}%)` }),
        ...(uploaded ? [topShade(shade)] : []),
        box({ position: 'absolute', left: 56, top: 48, width: 1088, height: 534, flexDirection: 'column', justifyContent: 'space-between' },
          box({ justifyContent: 'space-between', alignItems: 'center' }, brandMark(design, shade), link(design, shade)),
          box({ flexDirection: 'column', gap: 16 }, eyebrow(category, design, shade), heading(headline, design, shade, { width: 570, height: 370, max: 62, min: 32 }))));
    },
  },
  {
    id: 'light', name: 'Split light', description: 'Light background, framed illustration', best_for: 'Bright, clean blogs and product news', tone: 'light', picture: { width: 550, height: 550 },
    card: ({ headline, category, art, design }) => box({ width: 1200, height: 630, padding: 40, background: design.light, justifyContent: 'space-between' },
      box({ width: 540, height: 550, padding: '12px 0 12px 16px', flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, design.light),
        box({ flexDirection: 'column', gap: 18 }, eyebrow(category, design, design.light), heading(headline, design, design.light, { width: 520, height: 350, max: 56, min: 32 })),
        link(design, design.light)),
      box({ position: 'relative', width: 550, height: 550, borderRadius: design.radius, overflow: 'hidden', background: mix(design.light, '#000000', 0.06) },
        ...image(art, 550, 550, { left: 0, top: 0 }))),
  },
  {
    id: 'spotlight', name: 'Spotlight', description: 'Centered illustration and headline', best_for: 'One object, a logo, or a portrait', tone: 'dark', picture: { width: 284, height: 284 },
    card: ({ headline, category, art, design }) => {
      const back = mix(design.dark, '#000000', 0.25);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: back, backgroundImage: `radial-gradient(circle at 50% 30%, ${mix(back, design.accent, 0.4)} 0%, ${back} 62%)`, flexDirection: 'column', alignItems: 'center' },
        box({ position: 'absolute', left: 48, top: 40 }, brandMark(design, back)),
        box({ position: 'absolute', right: 48, top: 44 }, link(design, back)),
        box({ position: 'relative', width: 290, height: 290, marginTop: 48, borderRadius: 145, overflow: 'hidden', background: design.dark, border: `3px solid ${readable(design.accent, back, 4.5)}` },
          ...image(art, 284, 284, { left: 0, top: 0 })),
        box({ width: 1000, marginTop: 22, flexDirection: 'column', alignItems: 'center', gap: 12 },
          eyebrow(category, design, back), heading(headline, design, back, { width: 1000, height: 180, max: 54, min: 30 }, { justifyContent: 'center' })));
    },
  },
  {
    id: 'banner', name: 'Photo banner', description: 'Full-bleed picture, headline across the bottom', best_for: 'Landscape photos and event coverage', tone: 'dark', picture: { width: 1200, height: 630 },
    card: ({ headline, category, art, design }) => {
      const shade = mix(design.dark, '#000000', 0.35);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.dark },
        ...image(art, 1200, 630, { left: 0, top: 0 }),
        topShade(shade),
        box({ position: 'absolute', left: 0, bottom: 0, width: 1200, height: 430, backgroundImage: `linear-gradient(0deg, ${alpha(shade, 0.96)} 0%, ${alpha(shade, 0.84)} 52%, ${alpha(shade, 0)} 100%)` }),
        box({ position: 'absolute', left: 56, top: 48, width: 1088, height: 534, flexDirection: 'column', justifyContent: 'space-between' },
          box({ justifyContent: 'space-between', alignItems: 'center' }, brandMark(design, shade), link(design, shade)),
          box({ flexDirection: 'column', gap: 14 }, eyebrow(category, design, shade), heading(headline, design, shade, { width: 1088, height: 180, max: 64, min: 32 }))));
    },
  },
  {
    id: 'panel', name: 'Floating panel', description: 'Full-bleed picture, headline in a light panel', best_for: 'Busy photos where text needs its own background', tone: 'dark', picture: { width: 1200, height: 630, side: 'right' },
    card: ({ headline, category, art, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.dark },
      ...image(art, 1200, 630, { left: 0, top: 0 }),
      box({ position: 'absolute', left: 48, bottom: 48, width: 600, padding: 38, borderRadius: design.radius, background: design.light, flexDirection: 'column', gap: 30, boxShadow: '0 18px 50px rgba(0,0,0,0.35)' },
        brandMark(design, design.light),
        box({ flexDirection: 'column', gap: 14 }, eyebrow(category, design, design.light), heading(headline, design, design.light, { width: 524, height: 290, max: 50, min: 30 })),
        link(design, design.light))),
  },
  {
    id: 'editorial', name: 'Editorial', description: 'Magazine page: tall picture on the left, headline on the right', best_for: 'Interviews, stories, and portrait photos', tone: 'light', picture: { width: 500, height: 630 },
    card: ({ headline, category, art, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.light },
      box({ position: 'absolute', left: 0, top: 0, width: 500, height: 630, overflow: 'hidden', background: mix(design.light, '#000000', 0.08) }, ...image(art, 500, 630, { left: 0, top: 0 })),
      box({ position: 'absolute', left: 560, top: 52, width: 584, height: 526, flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, design.light),
        box({ flexDirection: 'column', gap: 18 }, box({ width: 72, height: 8, background: design.accent }), eyebrow(category, design, design.light), heading(headline, design, design.light, { width: 584, height: 330, max: 62, min: 32 })),
        box({ paddingTop: 18, borderTop: `1px solid ${mix(design.light, ink(design.light), 0.2)}` }, link(design, design.light)))),
  },
  {
    id: 'diagonal', name: 'Diagonal', description: 'Slanted brand-colour panel over the picture', best_for: 'Announcements and promotions with strong brand colour', tone: 'dark', picture: { width: 640, height: 630 },
    card: ({ headline, category, art, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.dark },
      ...image(art, 640, 630, { right: 0, top: 0 }),
      box({ position: 'absolute', left: -200, top: 0, width: 866, height: 630, background: mix(design.accent, isDark(design.accent) ? '#ffffff' : '#000000', 0.25), transform: 'skewX(-8deg)' }),
      box({ position: 'absolute', left: -200, top: 0, width: 846, height: 630, background: design.accent, transform: 'skewX(-8deg)' }),
      box({ position: 'absolute', left: 56, top: 52, width: 520, height: 526, flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, design.accent),
        box({ flexDirection: 'column', gap: 18 }, eyebrow(category, design, design.accent), heading(headline, design, design.accent, { width: 520, height: 350, max: 58, min: 32 })),
        link(design, design.accent))),
  },
  {
    id: 'window', name: 'App window', description: 'Browser window for screenshots, headline above', best_for: 'Screenshots of websites and apps', tone: 'light', picture: { width: 920, height: 316, crop: 'top' },
    card: ({ headline, category, art, design }) => {
      const back = mix(design.dark, design.accent, 0.18);
      const bar = mix(design.light, '#000000', 0.06);
      const corner = Math.min(design.radius, 20);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: back, backgroundImage: `linear-gradient(160deg, ${mix(design.dark, design.accent, 0.05)} 0%, ${mix(design.dark, design.accent, 0.45)} 100%)`, flexDirection: 'column', alignItems: 'center' },
        box({ width: 1104, height: 44, marginTop: 32, justifyContent: 'space-between', alignItems: 'center' }, brandMark(design, back), link(design, back)),
        box({ width: 1040, height: 184, marginTop: 6, flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10 },
          eyebrow(category, design, back), heading(headline, design, back, { width: 1040, height: 136, max: 54, min: 30 }, { justifyContent: 'center' })),
        box({ position: 'absolute', left: 140, top: 276, width: 920, height: 354, flexDirection: 'column', overflow: 'hidden', borderRadius: `${corner}px ${corner}px 0 0`, background: bar },
          box({ height: 38, paddingLeft: 18, alignItems: 'center', gap: 9 }, ...[0, 1, 2].map(() => box({ width: 12, height: 12, borderRadius: 6, background: mix(bar, ink(bar), 0.25) }))),
          box({ position: 'relative', width: 920, height: 316 }, ...image(art, 920, 316, { left: 0, top: 0 }))));
    },
  },
  {
    id: 'polaroid', name: 'Polaroid', description: 'Tilted photo print on a light background', best_for: 'Personal stories, travel, and behind the scenes', tone: 'light', picture: { width: 420, height: 420 },
    card: ({ headline, category, art, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: mix(design.light, design.accent, 0.1) },
      box({ position: 'absolute', left: 664, top: 52, width: 460, height: 520, background: mix(design.light, design.accent, 0.35), transform: 'rotate(-5deg)' }),
      box({ position: 'absolute', left: 664, top: 52, width: 460, height: 520, padding: 20, background: '#ffffff', transform: 'rotate(4deg)', boxShadow: '0 14px 36px rgba(0,0,0,0.22)' },
        box({ position: 'relative', width: 420, height: 420, overflow: 'hidden', background: mix(design.light, '#000000', 0.08) }, ...image(art, 420, 420, { left: 0, top: 0 }))),
      box({ position: 'absolute', left: 836, top: 26, width: 140, height: 40, background: alpha(design.accent, 0.8), transform: 'rotate(2deg)' }),
      box({ position: 'absolute', left: 60, top: 52, width: 540, height: 526, flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, mix(design.light, design.accent, 0.1)),
        box({ flexDirection: 'column', gap: 18 }, eyebrow(category, design, mix(design.light, design.accent, 0.1)), heading(headline, design, mix(design.light, design.accent, 0.1), { width: 540, height: 350, max: 58, min: 32 })),
        link(design, mix(design.light, design.accent, 0.1)))),
  },
  {
    id: 'arch', name: 'Arch', description: 'Picture in an arch on a light background', best_for: 'Lifestyle, food, and design topics', tone: 'light', picture: { width: 420, height: 540 },
    card: ({ headline, category, art, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.light },
      box({ position: 'absolute', right: 40, top: 58, width: 484, height: 600, borderRadius: '242px 242px 0 0', background: design.accent }),
      box({ position: 'absolute', right: 72, top: 90, width: 420, height: 540, borderRadius: '210px 210px 0 0', overflow: 'hidden', background: mix(design.light, '#000000', 0.08) }, ...image(art, 420, 540, { left: 0, top: 0 })),
      box({ position: 'absolute', left: 60, top: 52, width: 560, height: 526, flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, design.light),
        box({ flexDirection: 'column', gap: 18 }, eyebrow(category, design, design.light), heading(headline, design, design.light, { width: 560, height: 350, max: 60, min: 32 })),
        link(design, design.light))),
  },
  {
    id: 'strip', name: 'Top strip', description: 'Wide picture on top, headline below', best_for: 'Wide photos with a long headline', tone: 'light', picture: { width: 1200, height: 312 },
    card: ({ headline, category, art, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.light },
      box({ position: 'absolute', left: 0, top: 0, width: 1200, height: 312, background: mix(design.light, '#000000', 0.08) }, ...image(art, 1200, 312, { left: 0, top: 0 })),
      box({ position: 'absolute', left: 0, top: 312, width: 1200, height: 8, background: design.accent }),
      box({ position: 'absolute', left: 56, top: 346, width: 1088, height: 252, flexDirection: 'column', justifyContent: 'space-between' },
        box({ flexDirection: 'column', gap: 10 }, eyebrow(category, design, design.light), heading(headline, design, design.light, { width: 1088, height: 146, max: 58, min: 30 })),
        box({ justifyContent: 'space-between', alignItems: 'center' }, brandMark(design, design.light), link(design, design.light)))),
  },
  {
    id: 'type', name: 'Typography', description: 'Text only, no AI and no quota usage', best_for: 'Short, bold titles without a picture', tone: null,
    card: ({ headline, category, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.accent },
      box({ position: 'absolute', right: -150, top: -190, width: 620, height: 620, borderRadius: 310, border: `90px solid ${mix(design.accent, '#ffffff', 0.08)}` }),
      box({ position: 'absolute', right: 90, bottom: -210, width: 360, height: 360, borderRadius: 180, background: mix(design.accent, '#000000', 0.16) }),
      box({ position: 'absolute', left: 64, top: 56, width: 960, height: 518, flexDirection: 'column', justifyContent: 'space-between' },
        brandMark(design, design.accent),
        box({ flexDirection: 'column', gap: 22 }, eyebrow(category, design, design.accent), heading(headline, design, design.accent, { width: 960, height: 350, max: 80, min: 40 })),
        link(design, design.accent))),
  },
  {
    id: 'gradient', name: 'Gradient', description: 'Centered text on a soft colour gradient', best_for: 'Announcements and release notes without a picture', tone: null,
    card: ({ headline, category, design }) => {
      const back = mix(design.dark, design.accent, 0.12);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: back },
        box({ position: 'absolute', left: 0, top: 0, width: 1200, height: 630, backgroundImage: `radial-gradient(circle at 8% 0%, ${alpha(design.accent, 0.75)} 0%, ${alpha(design.accent, 0)} 55%)` }),
        box({ position: 'absolute', left: 0, top: 0, width: 1200, height: 630, backgroundImage: `radial-gradient(circle at 96% 110%, ${alpha(mix(design.accent, '#ffffff', 0.25), 0.5)} 0%, ${alpha(design.accent, 0)} 50%)` }),
        box({ position: 'absolute', left: 100, top: 52, width: 1000, height: 526, flexDirection: 'column', alignItems: 'center', justifyContent: 'space-between' },
          brandMark(design, back),
          box({ flexDirection: 'column', alignItems: 'center', gap: 20 }, eyebrow(category, design, back), heading(headline, design, back, { width: 1000, height: 340, max: 80, min: 40 }, { justifyContent: 'center' })),
          link(design, back)));
    },
  },
  {
    id: 'grid', name: 'Blueprint', description: 'Text on a dark technical grid', best_for: 'Technical and engineering articles without a picture', tone: null,
    card: ({ headline, category, design }) => {
      const line = mix(design.dark, readable(design.accent, design.dark, 3), 0.35);
      const accent = readable(design.accent, design.dark, 4.5);
      const plus = (left: number, top: number) => [box({ position: 'absolute', left: left - 11, top: top - 1, width: 24, height: 3, background: accent }), box({ position: 'absolute', left: left - 1, top: top - 11, width: 3, height: 24, background: accent })];
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.dark },
        ...Array.from({ length: 19 }, (_, index) => box({ position: 'absolute', left: 60 + index * 60, top: 0, width: 1, height: 630, background: line })),
        ...Array.from({ length: 10 }, (_, index) => box({ position: 'absolute', left: 0, top: 45 + index * 60, width: 1200, height: 1, background: line })),
        box({ position: 'absolute', left: 60, top: 105, width: 1081, height: 421, background: design.dark, border: `1px solid ${line}` }),
        ...plus(60, 105), ...plus(1140, 105), ...plus(60, 525), ...plus(1140, 525),
        box({ position: 'absolute', left: 60, top: 48, height: 54, paddingRight: 16, alignItems: 'center', background: design.dark }, brandMark(design, design.dark)),
        box({ position: 'absolute', right: 60, top: 530, height: 54, paddingLeft: 16, alignItems: 'center', background: design.dark }, link(design, design.dark)),
        box({ position: 'absolute', left: 104, top: 129, width: 992, height: 372, flexDirection: 'column', justifyContent: 'center', gap: 22 },
          eyebrow(category, design, design.dark), heading(headline, design, design.dark, { width: 992, height: 310, max: 82, min: 38 })));
    },
  },
  {
    id: 'poster', name: 'Poster', description: 'Oversized headline on a light background, brand-colour footer', best_for: 'Short statements and lists without a picture', tone: null,
    card: ({ headline, category, design }) => box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: design.light },
      box({ position: 'absolute', left: 60, top: 52, width: 1080, height: 430, flexDirection: 'column', gap: 22 },
        eyebrow(category, design, design.light), heading(headline, design, design.light, { width: 1080, height: 380, max: 108, min: 44 })),
      box({ position: 'absolute', left: 0, bottom: 0, width: 1200, height: 112, padding: '0 60px', alignItems: 'center', justifyContent: 'space-between', background: design.accent },
        brandMark(design, design.accent), link(design, design.accent))),
  },
  {
    id: 'quote', name: 'Quote', description: 'Large quotation mark, for quotes and opinions', best_for: 'Quotes and opinion pieces', tone: null,
    card: ({ headline, category, design }) => {
      const back = mix(design.light, design.accent, 0.08);
      return box({ position: 'relative', width: 1200, height: 630, overflow: 'hidden', background: back },
        box({ position: 'absolute', left: 0, top: 0, width: 20, height: 630, background: design.accent }),
        box({ position: 'absolute', left: 72, top: 28, fontFamily: 'Heading', fontSize: 300, lineHeight: 1, color: design.accent }, '\u201c'),
        box({ position: 'absolute', left: 260, top: 64, width: 860, height: 502, flexDirection: 'column', justifyContent: 'space-between' },
          eyebrow(category, design, back),
          heading(headline, design, back, { width: 860, height: 360, max: 68, min: 36 }),
          box({ justifyContent: 'space-between', alignItems: 'center' }, brandMark(design, back), link(design, back))));
    },
  },
];

export const findTemplate = (id: string) => templates.find((template) => template.id === id);
