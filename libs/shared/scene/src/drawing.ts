import { propContact } from "./contact.js";
import {
  Grid,
  type CropTransform,
  type Dimensions,
  type Point,
  type Region,
} from "./geometry.js";
import { BuiltScene, type Element, type Placement } from "./scene.js";
import { provisionalSymbols, symbolSize } from "./symbols.js";

export type Matrix = {
  a: number;
  b: number;
  c: number;
  d: number;
  tx: number;
  ty: number;
};
export type Sprite = {
  elementId: string;
  kind: Exclude<Element["kind"], "group" | "prop">;
  imageId: string;
  size: Dimensions;
  transform: Matrix;
  opacity: number;
  tint: string;
  clip?: Clip;
  /** A symbol above or below the reel's cells. */
  extra?: true;
};
/** Shows a sprite only inside this area: a whole rectangle, or a gray picture's coverage. */
export type Clip = { transform: Matrix; size: Dimensions; imageId?: string };
export type SceneNode = { world: Matrix; opacity: number; visible: boolean };

export function transformPoint(m: Matrix, { x, y }: Point): Point {
  return { x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty };
}

function translation(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, tx, ty };
}

/** The image pixel under a point, whole numbers from the image's top left. It can lie outside the image. */
export function pixelAt(m: Matrix) {
  const determinant = m.a * m.d - m.b * m.c;
  if (!determinant || !Number.isFinite(determinant)) {
    throw new RangeError("Invalid transform");
  }
  return ({ x, y }: Point) => {
    const dx = x - m.tx;
    const dy = y - m.ty;
    return {
      u: Math.floor((m.d * dx - m.c * dy) / determinant),
      v: Math.floor((m.a * dy - m.b * dx) / determinant),
    };
  };
}

/** A reel mask that is anything but a solid gray picture. Other kinds would read differently in a browser and in the worker. */
export class ReelMaskError extends RangeError {}

type Mask = { pixels: Uint8Array; width: number; shown: Region };
// Pictures never change once loaded, so each mask is read through only once at its size.
const masks = new WeakMap<Uint8Array, Mask>();

function clipMask(
  { size: { width, height }, imageId }: Clip,
  images: ReadonlyMap<string, Uint8Array>,
): Mask | undefined {
  if (imageId === undefined) return;
  const pixels = images.get(imageId);
  if (pixels?.length !== width * height * 4) {
    throw new RangeError("Missing or incorrectly sized mask " + imageId);
  }
  let mask = masks.get(pixels);
  // The length is checked above, so the same width means the same size.
  if (mask?.width === width) return mask;
  let left = width,
    top = height,
    right = 0,
    bottom = 0;
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      if (
        pixels[i] !== pixels[i + 1] ||
        pixels[i] !== pixels[i + 2] ||
        pixels[i + 3] !== 255
      ) {
        throw new ReelMaskError(
          "Reel mask " + imageId + " must be a solid gray picture",
        );
      }
      if (!pixels[i]) continue;
      if (x < left) left = x;
      if (x >= right) right = x + 1;
      if (y < top) top = y;
      bottom = y + 1;
    }
  }
  mask = {
    pixels,
    width,
    shown: { x: left, y: top, width: right - left, height: bottom - top },
  };
  masks.set(pixels, mask);
  return mask;
}

/** Clip coverage from 0 to 1 at a point in the same coordinates as the sprites. */
export function clipCoverage(
  clip: Clip,
  images: ReadonlyMap<string, Uint8Array>,
) {
  const {
    transform,
    size: { width, height },
  } = clip;
  const locate = pixelAt(transform);
  const mask = clipMask(clip, images)?.pixels;
  return (point: Point) => {
    const { u, v } = locate(point);
    if (u < 0 || v < 0 || u >= width || v >= height) return 0;
    return mask ? mask[(v * width + u) * 4]! / 255 : 1;
  };
}

const black = new Uint32Array(Uint8Array.of(0, 0, 0, 255).buffer)[0]!;
const white = 0xffffffff;

/**
 * `clipCoverage` at every pixel center of a picture, as solid gray. The editor draws one at each
 * step of a drag, so this repeats the arithmetic of `pixelAt` without a call or an object per pixel.
 */
export function coveragePicture(
  clip: Clip,
  { width, height }: Dimensions,
  images: ReadonlyMap<string, Uint8Array>,
) {
  const { transform } = clip;
  const { a, b, c, d, tx, ty } = transform;
  // `clipCoverage` compares whole pixels, so it shows all of a pixel that an opening's edge cuts.
  const size = {
    width: Math.ceil(clip.size.width),
    height: Math.ceil(clip.size.height),
  };
  const mask = clipMask(clip, images);
  const determinant = a * d - b * c;
  if (!determinant || !Number.isFinite(determinant)) {
    throw new RangeError("Invalid transform");
  }
  const picture = new Uint32Array(width * height).fill(black);
  const bytes = new Uint8Array(picture.buffer);
  const shown = mask?.shown ?? { x: 0, y: 0, ...size };
  if (shown.width <= 0) return bytes;
  // The mask is solid gray already, so whole pixels can be copied from it.
  const pixels =
    mask && (mask.pixels.byteOffset % 4 ? mask.pixels.slice() : mask.pixels);
  const source =
    pixels &&
    new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
  // Nothing shows outside this box. The extra pixel on each side allows for rounding.
  const corners = [shown.x, shown.x + shown.width].flatMap((x) =>
    [shown.y, shown.y + shown.height].map((y) =>
      transformPoint(transform, { x, y }),
    ),
  );
  const xs = corners.map((p) => p.x);
  const ys = corners.map((p) => p.y);
  const x0 = Math.max(0, Math.floor(Math.min(...xs)) - 1);
  const y0 = Math.max(0, Math.floor(Math.min(...ys)) - 1);
  const x1 = Math.min(width, Math.ceil(Math.max(...xs)) + 1);
  const y1 = Math.min(height, Math.ceil(Math.max(...ys)) + 1);
  for (let y = y0; y < y1; y++) {
    const dy = y + 0.5 - ty;
    const across = c * dy;
    const down = a * dy;
    for (let x = x0; x < x1; x++) {
      const dx = x + 0.5 - tx;
      const u = (d * dx - across) / determinant;
      const v = (down - b * dx) / determinant;
      if (u >= 0 && v >= 0 && u < size.width && v < size.height) {
        picture[y * width + x] = source
          ? source[Math.floor(v) * size.width + Math.floor(u)]!
          : white;
      }
    }
  }
  return bytes;
}

/** Each reel repeats after this many cells: its own symbols, then the provisional set twice. */
export function reelLength({ rows }: Pick<Grid, "rows">) {
  return rows + 2 * provisionalSymbols.length;
}

// Every symbol needed to cover `window` when the reels have moved `offset` cells
// down, starting with the grid's own places. A reel shows partial symbols wherever
// the window is taller than the grid, and this is the only place that decides it.
function reelCells(
  input: Grid,
  window: Pick<Region, "y" | "height">,
  offset = 0,
) {
  const { opening, columns, rows, symbols, symbolScale } = Grid.parse(input);
  if (symbolScale !== undefined) {
    throw new RangeError("grid.symbolScale is not yet supported");
  }
  const unknown = symbols.find(
    (symbol) => !provisionalSymbols.includes(symbol),
  );
  if (unknown !== undefined) {
    throw new RangeError("Unknown provisional symbol " + unknown);
  }
  const turned = Math.floor(offset);
  const part = offset - turned;
  const length = reelLength({ rows });
  const x = (i: number) => opening.x + (i * opening.width) / columns;
  const y = (i: number) => opening.y + (i * opening.height) / rows;
  const place = (at: number) =>
    ((at - opening.y) * rows) / opening.height - part;
  const first = Math.floor(place(window.y));
  const last = Math.ceil(place(window.y + window.height));
  const own = Array.from({ length: rows }, (_, row) => row);
  const added = Array.from(
    { length: last - first },
    (_, i) => first + i,
  ).filter((row) => row < 0 || row >= rows);
  return [...own, ...added].flatMap((row) =>
    Array.from({ length: columns }, (_, col) => {
      const index = (((row - turned) % length) + length) % length;
      const end = provisionalSymbols.indexOf(
        symbols[(rows - 1) * columns + col]!,
      );
      const symbol =
        index < rows
          ? symbols[index * columns + col]!
          : provisionalSymbols[
              (end + index - rows + 1) % provisionalSymbols.length
            ]!;
      return {
        symbol,
        x: x(col),
        y: y(row) + (part * opening.height) / rows,
        width: x(col + 1) - x(col),
        height: y(row + 1) - y(row),
        extra: row < 0 || row >= rows,
      };
    }),
  );
}

/** The grid's cells at rest. */
export function gridCells(grid: Grid) {
  return reelCells(grid, grid.opening).map(
    ({ symbol, x, y, width, height }) => ({ symbol, x, y, width, height }),
  );
}

function multiply(p: Matrix, m: Matrix): Matrix {
  return {
    a: p.a * m.a + p.c * m.b,
    b: p.b * m.a + p.d * m.b,
    c: p.a * m.c + p.c * m.d,
    d: p.b * m.c + p.d * m.d,
    tx: p.a * m.tx + p.c * m.ty + p.tx,
    ty: p.b * m.tx + p.d * m.ty + p.ty,
  };
}

function inherit(parent: SceneNode, placement: Placement): SceneNode {
  const { position, rotation, scaleX, scaleY } = placement;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const world = multiply(parent.world, {
    a: cos * scaleX,
    b: sin * scaleX,
    c: -sin * scaleY,
    d: cos * scaleY,
    tx: position.x,
    ty: position.y,
  });
  return {
    world,
    visible: parent.visible && placement.visible,
    opacity: parent.opacity * placement.opacity,
  };
}

// The concept overlay uses identity. Runtime cells receive the transform from
// rest scene coordinates to their current pose, including the reels' ancestors.
// `size` is the whole picture, which the reel mask also has. `offset` moves the reels
// down by that many cells. Only the mask cuts the symbols, or the opening without one.
export function gridSprites(
  grid: Grid,
  size: Dimensions,
  elementId: string,
  offset = 0,
  transform = translation(0, 0),
  opacity = 1,
): Sprite[] {
  const { maskId, opening } = grid;
  const clip: Clip | undefined = maskId
    ? { transform, size, imageId: maskId }
    : // At rest the cells fill the opening exactly, so nothing needs cutting.
      Number.isInteger(offset)
      ? undefined
      : {
          transform: multiply(transform, translation(opening.x, opening.y)),
          size: { width: opening.width, height: opening.height },
        };
  return reelCells(
    grid,
    maskId ? { y: 0, height: size.height } : opening,
    offset,
  ).map((cell) => ({
    elementId,
    kind: "reels",
    imageId: cell.symbol,
    size: symbolSize,
    transform: multiply(transform, {
      a: cell.width / symbolSize.width,
      d: cell.height / symbolSize.height,
      b: 0,
      c: 0,
      tx: cell.x,
      ty: cell.y,
    }),
    opacity,
    tint: "#ffffff",
    ...(clip && { clip }),
    ...(cell.extra && { extra: true }),
  }));
}

// World matrices map anchor-local coordinates. Sprite matrices map actual
// cropped pixels, so renderers never need to reapply a pivot or safe area.
// `offset` moves the reels down by that many cells, for a spin.
export function drawScene(input: BuiltScene, offset = 0) {
  const parsed = BuiltScene.parse(input);
  const { hierarchy, layouts, variants, grid, symbols, looks } = parsed;
  if (
    layouts.portrait !== undefined ||
    symbols !== undefined ||
    looks !== undefined ||
    grid.symbolScale !== undefined ||
    hierarchy.elements.some(
      (e) =>
        e.kind === "overlay" ||
        ((e.kind === "shadow" || e.kind === "glow") && "variantId" in e) ||
        (e.kind === "prop" && e.children.length < 3),
    )
  ) {
    throw new Error(
      "drawScene does not yet support portrait layouts, listed symbols, looks, symbolScale, overlays, or custom prop shadows/glows",
    );
  }
  const { placements, safeArea, size } = layouts.landscape;
  const elements = new Map(hierarchy.elements.map((e) => [e.id, e]));
  const artwork = new Map(variants.map((v) => [v.id, v]));
  const nodes = new Map<string, SceneNode>();
  const sprites: Sprite[] = [];
  const root = {
    world: translation(safeArea.x, safeArea.y),
    opacity: 1,
    visible: true,
  };
  type Item = {
    id: string;
    parent: SceneNode;
    prop?: Extract<Element, { kind: "prop" }>;
  };
  // Popping the frontmost-first lists draws the backmost subtree first.
  const pending: Item[] = hierarchy.roots.map((id) => ({ id, parent: root }));
  while (pending.length) {
    const { id, parent, prop } = pending.pop()!;
    const element = elements.get(id)!;
    const node = inherit(parent, placements[id]!);
    nodes.set(id, node);
    const { visible, world, opacity } = node;
    if ("children" in element) {
      for (const child of element.children) {
        pending.push(
          element.kind === "prop"
            ? { id: child, parent: node, prop: element }
            : { id: child, parent: node },
        );
      }
      continue;
    }
    if (!visible) continue;
    if (element.kind === "reels") {
      const relative = multiply(world, translation(-safeArea.x, -safeArea.y));
      for (const sprite of gridSprites(
        grid,
        size,
        id,
        offset,
        relative,
        opacity,
      )) {
        sprites.push(sprite);
      }
      continue;
    }
    const owner = "variantId" in element ? element : prop!;
    const variant = artwork.get(owner.variantId)!;
    const pivot =
      owner.pivots && Object.hasOwn(owner.pivots, variant.id)
        ? owner.pivots[variant.id]!
        : variant.pivot;
    // Artwork and its masks share output pixels. Convert offsets from the
    // pivot to source-region units before applying any local placement.
    const { region, output } = variant.crop;
    const sx = region.width / output.width;
    const sy = region.height / output.height;
    sprites.push({
      elementId: id,
      kind: element.kind,
      size: output,
      opacity,
      imageId: "tint" in element ? variant.effects![element.kind] : variant.id,
      transform: multiply(world, {
        a: sx,
        b: 0,
        c: 0,
        d: sy,
        tx: -pivot.x * sx,
        ty: -pivot.y * sy,
      }),
      tint: "tint" in element ? element.tint : "#ffffff",
    });
  }
  return { nodes, sprites };
}

export function propPivot(size: Dimensions, rgba: Uint8Array): Point {
  if (rgba.length !== size.width * size.height * 4) {
    throw new RangeError("Expected an RGBA cutout");
  }
  const alpha = new Uint8Array(size.width * size.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3]!;
  const contact = propContact(size, alpha);
  if (contact) return contact.pivot;
  throw new RangeError("No contact edge in a transparent cutout");
}

// The measured opening and the crop region are in the same source space.
export function framePivot(
  { region, output }: CropTransform,
  opening: Region,
): Point {
  return {
    x:
      ((opening.x + opening.width / 2 - region.x) * output.width) /
      region.width,
    y:
      ((opening.y + opening.height / 2 - region.y) * output.height) /
      region.height,
  };
}
