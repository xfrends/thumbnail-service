/** Small helpers for #rrggbb colours, so three brand colours are enough for every template. */
const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

export const mix = (from: string, to: string, amount: number) => {
  const target = channels(to);
  return `#${channels(from).map((value, index) => Math.round(value + (target[index] - value) * amount).toString(16).padStart(2, '0')).join('')}`;
};
export const alpha = (hex: string, opacity: number) => `rgba(${channels(hex).join(',')},${opacity})`;

const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map((value) => value / 255).map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (left: string, right: string) => {
  const [high, low] = [luminance(left), luminance(right)].sort((a, b) => b - a);
  return (high + 0.05) / (low + 0.05);
};
export const isDark = (hex: string) => contrast(hex, '#ffffff') >= contrast(hex, '#000000');

/** The colour itself, or the nearest tint/shade of it that is readable on the background. */
export const readable = (color: string, background: string, ratio: number) => {
  const target = isDark(background) ? '#ffffff' : '#000000';
  for (let amount = 0; amount < 1; amount += 0.05) {
    const candidate = mix(color, target, amount);
    if (contrast(candidate, background) >= ratio) return candidate;
  }
  return target;
};

/** Image models follow colour words better than hex codes. */
export const describe = (hex: string) => {
  const [r, g, b] = channels(hex).map((value) => value / 255);
  const max = Math.max(r, g, b); const min = Math.min(r, g, b); const light = (max + min) / 2; const spread = max - min;
  const shade = light < 0.38 ? 'dark ' : light > 0.9 ? 'very light ' : light > 0.72 ? 'light ' : '';
  if (spread < 0.06) return light < 0.18 ? 'very dark charcoal' : light > 0.97 ? 'white' : `${shade}grey`;
  const hue = (max === r ? ((g - b) / spread + 6) % 6 : max === g ? (b - r) / spread + 2 : (r - g) / spread + 4) * 60;
  const names: Array<[number, string]> = [[15, 'red'], [42, 'orange'], [68, 'yellow'], [160, 'green'], [195, 'teal'], [255, 'blue'], [290, 'purple'], [340, 'pink'], [361, 'red']];
  const name = names.find(([limit]) => hue < limit)![1];
  // A pale or near-black tint named by its hue ("very light orange") gets painted as the full colour.
  if (light > 0.85) return hue >= 15 && hue < 68 ? 'off-white cream' : `almost white, faintly ${name}`;
  if (light < 0.18) return `almost black ${name === 'orange' ? 'brown' : name}`;
  return `${shade}${name === 'orange' && light < 0.38 ? 'brown' : name}`;
};
