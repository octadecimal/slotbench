import type { Region, VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { outlineBounds, type Picture } from '../../../../libs/scenaria/shapes/index.ts';

export type Files = ReadonlyMap<string, Uint8Array>;

/** A cutout placed in a room-sized picture, at its place in the source picture. */
export function cutoutIn(variant: VariantRef, room: Region, files: Files): Picture | undefined {
  const cut = files.get(variant.id);
  const { region, output } = variant.crop;
  if (!cut || cut.length !== output.width * output.height * 4) return;
  const rgba = new Uint8Array(room.width * room.height * 4), alpha = new Uint8Array(room.width * room.height);
  for (let y = 0; y < region.height; y++) {
    const row = y + region.y - room.y;
    if (row < 0 || row >= room.height) continue;
    const sy = Math.min(output.height - 1, Math.floor((y + 0.5) * output.height / region.height));
    for (let x = 0; x < region.width; x++) {
      const column = x + region.x - room.x;
      if (column < 0 || column >= room.width) continue;
      const sx = Math.min(output.width - 1, Math.floor((x + 0.5) * output.width / region.width));
      const from = 4 * (sy * output.width + sx), to = row * room.width + column;
      rgba.set(cut.subarray(from, from + 3), to * 4);
      rgba[to * 4 + 3] = 255;
      alpha[to] = cut[from + 3]!;
    }
  }
  return { width: room.width, height: room.height, rgba, alpha };
}

/** The prop as a drawing starts from it. The worker uses the source picture's own pixels, so the preview does too. */
export function basePicture(variant: VariantRef, room: Region, files: Files) {
  const picture = cutoutIn(variant, room, files);
  const source = files.get(variant.sourceId);
  const { width, height } = variant.crop.source;
  if (!picture || !source || source.length !== width * height * 4) return;
  for (let y = 0; y < room.height; y++) {
    const from = 4 * ((y + room.y) * width + room.x);
    picture.rgba.set(source.subarray(from, from + room.width * 4), y * room.width * 4);
  }
  return picture;
}

/** The part Stretch starts with: the bottom of the prop, where a base is. */
export function defaultPart(base: Picture, within: Region): Region | undefined {
  const bounds = outlineBounds(base.alpha, within);
  if (!bounds) return;
  const height = Math.max(4, Math.round(bounds.height * 0.16) + 1);
  const left = Math.max(0, bounds.x - 3), right = Math.min(within.width, bounds.x + bounds.width + 3);
  return { x: within.x + left, y: within.y + bounds.y + bounds.height - height, width: right - left, height };
}
