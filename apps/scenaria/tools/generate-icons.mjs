import { copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

export const masters = new URL('../studio/brand/', import.meta.url);
export const assets = new URL('../studio/public/assets/', import.meta.url);
export const icons = [
  { name: 'scenaria-32.png', master: 'dusk-small.svg', size: 32 },
  { name: 'scenaria-apple-touch.png', master: 'dusk-bleed.svg', size: 180 },
  { name: 'scenaria-192.png', master: 'dusk.svg', size: 192 },
  { name: 'scenaria-512.png', master: 'dusk.svg', size: 512 },
  { name: 'scenaria-maskable.png', master: 'dusk-bleed.svg', size: 512 },
];

export function renderIcon({ master, size }) {
  return sharp(fileURLToPath(new URL(master, masters))).resize(size, size).png();
}

if (import.meta.main) {
  await copyFile(new URL('dusk-small.svg', masters), new URL('scenaria-icon.svg', assets));
  await Promise.all(icons.map(icon => renderIcon(icon).toFile(fileURLToPath(new URL(icon.name, assets)))));
}
