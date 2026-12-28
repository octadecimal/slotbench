export const size = { width: 304, height: 224 };
export const count = size.width * size.height;
export type Edge = (x: number, y: number) => boolean;
export const box = (x: number, y: number, inset = 0) =>
  x >= 30 + inset && x < 274 - inset && y >= 28 + inset && y < 196 - inset;
export const rectangle: Edge = (x, y) => box(x, y);
export const carved: Edge = (x, y) => box(x, y) && !(y < 40 && Math.abs(x - 150) < 43 - 3 * (y - 28));
export const rounded: Edge = (x, y) => box(x, y)
  && Math.hypot(x - Math.max(44, Math.min(259, x)), y - Math.max(42, Math.min(181, y))) <= 14;
export const bars: Edge = (x, y) => box(x, y) && ![79, 128, 177, 226].some(center => Math.abs(x - center) <= 2);

export function fixture(edge: Edge, look: string, hasFrame: boolean, alreadyFits: boolean) {
  const reel = new Uint8Array(count), concept = new Uint8Array(count * 4);
  const frame = new Uint8Array(count), background = new Uint8Array(count * 4);
  const foreground = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const x = i % size.width, y = Math.floor(i / size.width);
    const outside = !box(x, y, -14);
    const board = [70, 56, 50, 255];
    const scenery = [119, 116, 80, 255];
    const lip = look === 'low contrast' ? [69, 55, 49, 255] : [174, 134, 76, 255];
    const color = outside ? scenery : edge(x, y)
      ? look === 'shadow' && y >= 185 && y < 192 ? [34, 25, 22, 255]
        : look === 'faint dividers' && x % 49 === 30 ? [63, 50, 46, 255] : board
      : look === 'paired lines' && !box(x, y, -2) ? [103, 81, 54, 255] : lip;
    reel[i] = (alreadyFits ? edge(x, y) : box(x, y, -5)) ? 255 : 0;
    frame[i] = !outside && !box(x, y, -8) ? 255 : 0;
    concept.set(color, i * 4);
    background.set(hasFrame ? scenery : color, i * 4);
  }
  const picture = (pixels: Uint8Array) => ({ ...size, pixels });
  return { concept, state: { bare: concept, reel, split: {
    foreground: picture(foreground),
    background: picture(background),
    ...(hasFrame && { frame: { coverage: picture(frame), fill: picture(concept) } }),
  } } };
}
