import { z } from 'zod';
import { Id } from '../contracts/index.ts';

export const colorWorkflow = { id: 'guided-color', version: 'v1' };
export const ColorEdit = z.strictObject({ variantId: Id, toneSourceId: Id, hex: z.string().regex(/^#[0-9a-f]{6}$/) });

const colors = new Map(Object.entries({
  red: '#ff0000', crimson: '#dc143c', 'ruby red': '#e0115f', scarlet: '#ff2400',
  orange: '#ff8000', yellow: '#ffdc00', gold: '#ffd700', green: '#008c45',
  emerald: '#009b77', 'emerald green': '#009b77', teal: '#008080', cyan: '#00ffff',
  blue: '#0000ff', cobalt: '#0047ab', 'cobalt blue': '#0047ab', 'navy blue': '#000080',
  purple: '#800080', violet: '#8f00ff', magenta: '#ff00ff', pink: '#ff69b4',
  black: '#000000', white: '#ffffff', grey: '#808080', gray: '#808080',
}));

// Match the entire instruction. An unknown subject, extra design clause or
// second color must stay with the image workflow. Never interpolate a name
// into a regular expression.
export function colorTarget(prompt: string, name: string) {
  const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, ' ');
  const instruction = normalize(prompt).replace(/^please /, '').replace(/[.!]$/, '')
    .replace(/, (?:keep|preserve) (?:the )?(?:shape|texture|silhouette|lighting|details)(?: and (?:texture|lighting|details))?$/, '');
  const match = instruction.match(/^(change the colou?r of|make|turn|paint|(?:re)?colou?r) (.+)$/);
  if (!match) return;
  const words = match[2]!.split(' ');
  const label = normalize(name);
  const names = new Set(['prop', 'object', 'item', 'element', 'asset', label, label.replace(/^(left|right) /, '')]);
  for (const length of [2, 1]) {
    const color = words.slice(-length).join(' ');
    const hex = /^#[0-9a-f]{6}$/.test(color) ? color : colors.get(color);
    if (!hex) continue;
    const prefix = words.slice(0, -length).join(' ');
    if (match[1]!.startsWith('change') && !prefix.endsWith(' to')) continue;
    const subject = prefix.replace(/ to$/, '');
    const noun = subject.replace(/^(?:the |this |my )?(?:(?:whole|entire|selected) )?/, '');
    if (/^(it|this)$/.test(subject) || (noun && names.has(noun))) return hex;
  }
}

function tone(pixels: Uint8Array, i: number) {
  return Math.round(.2126 * pixels[i]! + .7152 * pixels[i + 1]! + .0722 * pixels[i + 2]!);
}

// Center the ramp on the dominant visible tone. Weight by coverage so a
// near-transparent fringe can't set the paint color for the whole prop.
export function recolor(pixels: Uint8Array, hex: string) {
  const weights = new Float64Array(256);
  let total = 0, peak = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3]!;
    if (!alpha) continue;
    weights[tone(pixels, i)]! += alpha;
    peak = Math.max(peak, alpha);
    total += alpha;
  }
  if (!total) return;
  let center = 0, below = 0;
  while (below + weights[center]! < total / 2) below += weights[center++]!;
  const rgb = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  // Reserve room for shading in proportion to coverage up to one solid
  // sample. A lone faint outlier cannot shift a flat black or white prop.
  const above = total - below - weights[center]!;
  const shadows = Math.min(1, below / peak) * Math.max(0, 40 - Math.max(...rgb));
  const highlights = Math.min(1, above / peak) * Math.max(0, Math.min(...rgb) - 215);
  const offset = shadows - highlights;
  const target = rgb.map(value => value + offset);
  for (let i = 0; i < pixels.length; i += 4) {
    if (!pixels[i + 3]) continue;
    const y = tone(pixels, i);
    for (let channel = 0; channel < 3; channel++) {
      const mid = target[channel]!;
      pixels[i + channel] = Math.round(y === center ? mid : y < center
        ? y * mid / center : mid + (y - center) * (255 - mid) / (255 - center));
    }
  }
}
