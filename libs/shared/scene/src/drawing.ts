import { drawLight, sceneLight, sceneSun } from "./light.js";
import { propContact } from "./contact.js";
import {
  DrawingGrid,
  type Grid,
  type CropTransform,
  type Dimensions,
  Point,
  type Region,
} from "./geometry.js";
import {
  BuiltScene,
  gridForLayout,
  isLamp,
  isSun,
  type Element,
  type Look,
  type Placement,
  type SceneNight,
  type SceneSymbol,
  type VariantRef,
} from "./scene.js";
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
  kind:
    | Exclude<Element["kind"], "group" | "prop" | "light">
    | "symbolShadow"
    | "lightEffect";
  imageId: string;
  size: Dimensions;
  transform: Matrix;
  opacity: number;
  tint: string;
  clip?: Clip;
  blend?: "screen" | "multiply" | "lighten";
  /** A symbol above or below the reel's cells. */
  extra?: true;
  /** A symbol drawn from a stored picture rather than a provisional shape. */
  stored?: true;
  /** A lamp shadow clamped by a night shadow floor. */
  nightShadow?: true;
  /** Optional layout-space rectangles excluded when finer local patches cover them. */
  holes?: Region[];
  /** Optional layout-space rectangle that clips a fine local patch (excluding its gutter). */
  bounds?: Region;
};
/** Shows a sprite only inside this area: a whole rectangle, or a gray picture's coverage. */
export type Clip = { transform: Matrix; size: Dimensions; imageId?: string };
export type SceneNode = { world: Matrix; opacity: number; visible: boolean };

export type DrawSceneOptions = {
  layout?: "landscape" | "portrait" | undefined;
  look?: string | undefined;
  lighting?: false;
  ground?: NonNullable<BuiltScene["layouts"]["landscape"]["ground"]>;
  height?: number;
  sun?: { direction: number; rise: number };
  night?: SceneNight | false;
};

export type DrawnCell = {
  row: number;
  column: number;
  symbol: string;
  size: { width: number; height: number };
  transform: Matrix;
};

export type GridSpritesOptions = {
  symbols?: readonly SceneSymbol[] | undefined;
  variants?:
    ReadonlyMap<string, VariantRef> | readonly VariantRef[] | undefined;
  look?: Look | undefined;
};

export type SceneWarning =
  | {
      kind: "missing-portrait-look-picture";
      elementId: string;
      lookId: string;
      message: string;
    }
  | {
      kind: "uneven-portrait-reels-scale";
      elementId: string;
      message: string;
    };

export function transformPoint(m: Matrix, { x, y }: Point): Point {
  return { x: m.a * x + m.c * y + m.tx, y: m.b * x + m.d * y + m.ty };
}

function translation(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, tx, ty };
}

function own<T>(
  record: Readonly<Record<string, T>> | undefined,
  key: string,
): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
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

/** Each reel repeats after this many cells: its own symbols, then the strip twice. */
export function reelLength(
  { rows }: Pick<Grid, "rows">,
  symbols?: readonly Pick<SceneSymbol, "id">[],
) {
  const stripLength =
    symbols && symbols.length > 0 ? symbols.length : provisionalSymbols.length;
  return rows + 2 * stripLength;
}

// Every symbol needed to cover `window` when the reels have moved `offset` cells
// down, starting with the grid's own places. A reel shows partial symbols wherever
// the window is taller than the grid, and this is the only place that decides it.
function reelCells(
  input: Grid,
  window: Pick<Region, "y" | "height">,
  offset = 0,
  listedSymbols?: readonly Pick<SceneSymbol, "id">[],
  checkSymbols = false,
  reach: { above: number; below: number } = { above: 0, below: 0 },
) {
  const { opening, columns, rows, symbols } = DrawingGrid.parse(input);
  if (checkSymbols) {
    if (listedSymbols !== undefined) {
      const listedIds = new Set(listedSymbols.map((s) => s.id));
      const unknown = symbols.find(
        (symbol) =>
          !listedIds.has(symbol) && !provisionalSymbols.includes(symbol),
      );
      if (unknown !== undefined) {
        throw new RangeError("Unknown symbol " + unknown);
      }
    } else {
      const unknown = symbols.find(
        (symbol) => !provisionalSymbols.includes(symbol),
      );
      if (unknown !== undefined) {
        throw new RangeError("Unknown provisional symbol " + unknown);
      }
    }
  }
  const strip =
    listedSymbols && listedSymbols.length > 0
      ? listedSymbols.map((s) => s.id)
      : provisionalSymbols;
  const turned = Math.floor(offset);
  const part = offset - turned;
  const length = rows + 2 * strip.length;
  const maxExtraReach = 64;
  // The format has no largest scale, so cap how many extra rows a picture's reach can add on each side.
  const reachAbove = Math.min(reach.above, maxExtraReach);
  const reachBelow = Math.min(reach.below, maxExtraReach);
  const x = (i: number) => opening.x + (i * opening.width) / columns;
  const y = (i: number) => opening.y + (i * opening.height) / rows;
  const place = (at: number) =>
    ((at - opening.y) * rows) / opening.height - part;
  const first = Math.floor(place(window.y) - reachBelow);
  const last = Math.ceil(place(window.y + window.height) + reachAbove);
  const rowOrder =
    listedSymbols !== undefined
      ? Array.from(
          { length: Math.max(rows, last) - Math.min(0, first) },
          (_, i) => Math.min(0, first) + i,
        )
      : [
          ...Array.from({ length: rows }, (_, row) => row),
          ...Array.from({ length: last - first }, (_, i) => first + i).filter(
            (row) => row < 0 || row >= rows,
          ),
        ];
  return rowOrder.flatMap((row) =>
    Array.from({ length: columns }, (_, col) => {
      const index = (((row - turned) % length) + length) % length;
      const end = strip.indexOf(symbols[(rows - 1) * columns + col]!);
      const symbol =
        index < rows
          ? symbols[index * columns + col]!
          : strip[(end + index - rows + 1) % strip.length]!;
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
export function gridCells(grid: Grid, symbols?: readonly SceneSymbol[]) {
  return reelCells(grid, grid.opening, 0, symbols).map(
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
  options?: GridSpritesOptions,
): Sprite[] {
  const { maskId, opening } = grid;
  const symbolsById = options?.symbols
    ? new Map(options.symbols.map((s) => [s.id, s]))
    : undefined;
  const variantsById = options?.variants
    ? "get" in options.variants
      ? options.variants
      : new Map(options.variants.map((v) => [v.id, v]))
    : undefined;
  const look = options?.look;
  const reelsTint = own(look?.tints, elementId);
  const lookSymbols = look?.symbols
    ? new Map(look.symbols.map((s) => [s.id, s]))
    : undefined;
  const symbolScale = grid.symbolScale ?? 1;
  let maxAbove = 0;
  let maxBelow = 0;
  if (options?.symbols && variantsById) {
    const cellWidth = opening.width / grid.columns;
    const cellHeight = opening.height / grid.rows;
    const addReach = (
      variantId: string,
      symScale: number,
      fitScale: number,
    ) => {
      const v = variantsById.get(variantId);
      if (!v) return;
      const s = fitScale * symScale;
      maxAbove = Math.max(
        maxAbove,
        (v.pivot.y * s - cellHeight / 2) / cellHeight,
      );
      maxBelow = Math.max(
        maxBelow,
        ((v.crop.output.height - v.pivot.y) * s - cellHeight / 2) / cellHeight,
      );
    };
    for (const sym of options.symbols) {
      const lookEntry = lookSymbols?.get(sym.id);
      const vId = lookEntry?.variantId ?? sym.variantId;
      const v = variantsById.get(vId);
      if (!v) continue;
      const fit = Math.min(
        cellWidth / v.crop.output.width,
        cellHeight / v.crop.output.height,
      );
      const totalScale = symbolScale * (sym.scale ?? 1);
      addReach(vId, totalScale, fit);
      if (sym.shadow) {
        addReach(
          lookEntry?.shadowVariantId ?? sym.shadow.variantId,
          totalScale,
          fit,
        );
      }
    }
  }

  const cells = reelCells(
    grid,
    maskId ? { y: 0, height: size.height } : opening,
    offset,
    options?.symbols,
    true,
    { above: maxAbove, below: maxBelow },
  );
  const hasStored =
    symbolsById !== undefined && cells.some((c) => symbolsById.has(c.symbol));
  const clip: Clip | undefined = maskId
    ? { transform, size, imageId: maskId }
    : // At rest built-in cells fill the opening exactly, so nothing needs cutting;
      // listed symbols and their shadows can exceed their cell.
      Number.isInteger(offset) && !hasStored
      ? undefined
      : {
          transform: multiply(transform, translation(opening.x, opening.y)),
          size: { width: opening.width, height: opening.height },
        };

  const shadowSprites: Sprite[] = [];
  const symbolSprites: Sprite[] = [];

  for (const cell of cells) {
    const sym = symbolsById?.get(cell.symbol);
    const lookEntry = lookSymbols?.get(cell.symbol);
    const tint =
      lookEntry?.variantId !== undefined
        ? "#ffffff"
        : (lookEntry?.tint ?? reelsTint ?? "#ffffff");

    if (sym !== undefined) {
      const variantId = lookEntry?.variantId ?? sym.variantId;
      const variant = variantsById?.get(variantId);
      if (!variant) {
        throw new RangeError("Missing variant " + variantId);
      }
      const { output } = variant.crop;
      const { pivot } = variant;
      const cx = cell.x + cell.width / 2;
      const cy = cell.y + cell.height / 2;
      const fit = Math.min(
        cell.width / output.width,
        cell.height / output.height,
      );
      const scale = fit * symbolScale * (sym.scale ?? 1);

      if (sym.shadow) {
        const shVariantId = lookEntry?.shadowVariantId ?? sym.shadow.variantId;
        const shVariant = variantsById?.get(shVariantId);
        if (!shVariant) {
          throw new RangeError("Missing variant " + shVariantId);
        }
        const shOutput = shVariant.crop.output;
        const shPivot = shVariant.pivot;
        shadowSprites.push({
          elementId,
          kind: "symbolShadow",
          imageId: shVariant.id,
          size: shOutput,
          transform: multiply(transform, {
            a: scale,
            b: 0,
            c: 0,
            d: scale,
            tx: cx - shPivot.x * scale,
            ty: cy - shPivot.y * scale,
          }),
          opacity,
          tint: "#ffffff",
          ...(clip && { clip }),
          ...(cell.extra && { extra: true }),
        });
      }

      symbolSprites.push({
        elementId,
        kind: "reels",
        imageId: variant.id,
        size: output,
        transform: multiply(transform, {
          a: scale,
          b: 0,
          c: 0,
          d: scale,
          tx: cx - pivot.x * scale,
          ty: cy - pivot.y * scale,
        }),
        opacity,
        tint,
        ...(clip && { clip }),
        ...(cell.extra && { extra: true }),
        stored: true,
      });
    } else {
      symbolSprites.push({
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
        tint,
        ...(clip && { clip }),
        ...(cell.extra && { extra: true }),
      });
    }
  }

  return [...shadowSprites, ...symbolSprites];
}

function resolveElementPicture(
  elementId: string,
  ownVariantId: string,
  layoutName: "landscape" | "portrait",
  portraitPictures: Record<string, string> | undefined,
  look: Look | undefined,
): { variantId: string; fromLook: boolean } {
  if (layoutName === "portrait") {
    const fromPortraitLook = own(look?.portraitPictures, elementId);
    if (fromPortraitLook !== undefined) {
      return { variantId: fromPortraitLook, fromLook: true };
    }
    const fromPortraitLayout = own(portraitPictures, elementId);
    if (fromPortraitLayout !== undefined) {
      return { variantId: fromPortraitLayout, fromLook: false };
    }
  }
  const fromLook = own(look?.pictures, elementId);
  if (fromLook !== undefined) {
    return { variantId: fromLook, fromLook: true };
  }
  return { variantId: ownVariantId, fromLook: false };
}

// World matrices map anchor-local coordinates. Sprite matrices map actual
// cropped pixels, so renderers never need to reapply a pivot or safe area.
// `offset` moves the reels down by that many cells, for a spin.
export function drawScene(
  input: BuiltScene,
  offset = 0,
  options?: DrawSceneOptions,
) {
  return drawValidatedScene(BuiltScene.parse(input), offset, options);
}

/** Parse once for a sequence of poses. The interactive caller supplies positions in the selected layout. */
export function prepareSceneDrawing(input: BuiltScene) {
  const parsed = BuiltScene.parse(input);
  return (
    offset = 0,
    options?: DrawSceneOptions,
    positions?: ReadonlyMap<string, Point>,
  ) => drawValidatedScene(parsed, offset, options, positions);
}

function drawValidatedScene(
  parsed: BuiltScene,
  offset: number,
  options?: DrawSceneOptions,
  positions?: ReadonlyMap<string, Point>,
) {
  const { hierarchy, layouts, variants, symbols, looks } = parsed;
  const layoutName = options?.layout ?? "landscape";
  if (layoutName === "portrait" && !layouts.portrait) {
    throw new RangeError("Scene has no portrait layout");
  }
  const savedLayout =
    layoutName === "portrait" ? layouts.portrait! : layouts.landscape;
  const grid = gridForLayout(parsed, layoutName);
  const ground = options?.ground;
  if (
    ground &&
    (!Number.isFinite(ground.top) ||
      ground.top < 0 ||
      ground.top > savedLayout.size.height ||
      !Number.isFinite(ground.depth) ||
      ground.depth < 0.1 ||
      ground.depth > 1)
  ) {
    throw new RangeError("Invalid preview ground");
  }
  const layout = ground ? { ...savedLayout, ground } : savedLayout;
  const previewHeight = options?.height;
  if (
    previewHeight !== undefined &&
    (!Number.isFinite(previewHeight) || previewHeight <= 0)
  ) {
    throw new RangeError("Invalid preview height");
  }
  const previewNight = options?.night;
  if (
    previewNight !== undefined &&
    previewNight !== false &&
    (!Number.isFinite(previewNight.amount) ||
      previewNight.amount <= 0 ||
      previewNight.amount > 1 ||
      !/^#[\da-fA-F]{6}$/.test(previewNight.tint) ||
      !Number.isFinite(previewNight.reels) ||
      previewNight.reels < 0 ||
      previewNight.reels > 1)
  ) {
    throw new RangeError("Invalid preview night");
  }
  const activeNight =
    options?.lighting === false
      ? undefined
      : previewNight === false
        ? undefined
        : (previewNight ?? parsed.night);
  let look: Look | undefined;
  if (options?.look !== undefined) {
    look = looks?.find((l) => l.id === options.look);
    if (!look) {
      throw new RangeError(`Unknown look "${options.look}"`);
    }
  }
  const hasLight = hierarchy.elements.some((e) => e.kind === "light");
  const smooth =
    layouts.portrait !== undefined ||
    symbols !== undefined ||
    looks !== undefined ||
    hasLight ||
    activeNight !== undefined;

  const { placements, safeArea } = layout;
  const portraitPictures =
    layoutName === "portrait" ? layouts.portrait?.pictures : undefined;
  const landscapeSafeArea = layouts.landscape.safeArea;
  const landscapeSize = layouts.landscape.size;
  const elements = new Map(hierarchy.elements.map((e) => [e.id, e]));
  const artwork = new Map(variants.map((v) => [v.id, v]));
  const nodes = new Map<string, SceneNode>();
  const sprites: Sprite[] = [];
  const litPieces: {
    sprite: Sprite;
    foot: Point;
    elementId: string;
    amount: number;
  }[] = [];
  const litFrames = new Set<string>();
  const shadowOwners = new Map<Sprite, Element | undefined>();
  let lighting: ReturnType<typeof sceneLight>;
  let daylight: ReturnType<typeof sceneSun>;
  let reelsBox: { transform: Matrix; opening: Region } | undefined;
  const cells: DrawnCell[] = [];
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
    const placement = own(placements, id)!;
    const position = positions?.get(id);
    const node = inherit(
      parent,
      position === undefined
        ? placement
        : { ...placement, position: Point.parse(position) },
    );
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
    if (element.kind === "light") {
      if (options?.lighting !== false) {
        if (isLamp(element))
          lighting = sceneLight(
            previewHeight !== undefined
              ? { ...element, height: previewHeight }
              : element,
            node,
            layout,
            look,
            parent,
            placement,
          );
        if (isSun(element))
          daylight = sceneSun(
            element,
            node,
            layout,
            look,
            parent,
            placement,
            options?.sun,
          );
      }
      continue;
    }
    if (element.kind === "reels") {
      const relative = multiply(
        world,
        translation(-landscapeSafeArea.x, -landscapeSafeArea.y),
      );
      const restCells = gridCells(grid, symbols);
      for (const [i, cell] of restCells.entries()) {
        cells.push({
          row: Math.floor(i / grid.columns),
          column: i % grid.columns,
          symbol: cell.symbol,
          size: { width: cell.width, height: cell.height },
          transform: multiply(relative, translation(cell.x, cell.y)),
        });
      }
      if (!visible) continue;
      reelsBox = { transform: relative, opening: grid.opening };
      for (const sprite of gridSprites(
        grid,
        landscapeSize,
        id,
        offset,
        relative,
        opacity,
        { symbols, variants: artwork, look },
      )) {
        sprites.push(sprite);
      }
      continue;
    }
    const frameLight =
      hasLight && element.kind === "frame" ? element.lit : undefined;
    if (!visible && !frameLight) continue;
    const owner = "variantId" in element ? element : prop!;
    const resolved = resolveElementPicture(
      owner.id,
      owner.variantId,
      layoutName,
      portraitPictures,
      look,
    );
    const foot = own(frameLight?.feet, resolved.variantId);
    if (foot) litFrames.add(id);
    if (!visible) continue;
    const variant = artwork.get(resolved.variantId)!;
    const pivot =
      owner.pivots && Object.hasOwn(owner.pivots, variant.id)
        ? owner.pivots[variant.id]!
        : variant.pivot;
    // Artwork and its masks share output pixels. Convert offsets from the
    // pivot to source-region units before applying any local placement.
    const { region, output } = variant.crop;
    const sx = region.width / output.width;
    const sy = region.height / output.height;
    const isPlainEffect =
      (element.kind === "shadow" || element.kind === "glow") &&
      !("variantId" in element);
    const isOwnEffect =
      (element.kind === "shadow" || element.kind === "glow") &&
      "variantId" in element;
    const tint =
      isPlainEffect || isOwnEffect
        ? element.tint
        : resolved.fromLook
          ? "#ffffff"
          : (own(look?.tints, owner.id) ?? "#ffffff");
    const sprite: Sprite = {
      elementId: id,
      kind: element.kind,
      size: output,
      opacity,
      imageId: isPlainEffect ? variant.effects![element.kind] : variant.id,
      transform: multiply(world, {
        a: sx,
        b: 0,
        c: 0,
        d: sy,
        tx: -pivot.x * sx,
        ty: -pivot.y * sy,
      }),
      tint,
    };
    sprites.push(sprite);
    if (hasLight && prop?.lit && element.kind === "artwork" && opacity > 0) {
      const { tx: x, ty: y } = world;
      litPieces.push({
        sprite,
        foot: { x, y },
        elementId: prop.id,
        amount: prop.lit.amount,
      });
    }
    if (frameLight && foot && opacity > 0) {
      litPieces.push({
        sprite,
        foot: transformPoint(sprite.transform, foot),
        elementId: id,
        amount: frameLight.amount,
      });
    }
    if (hasLight && element.kind === "shadow") {
      shadowOwners.set(
        sprite,
        prop ??
          ("castBy" in element && element.castBy
            ? elements.get(element.castBy)
            : undefined),
      );
    }
  }
  if (!lighting && !daylight && !activeNight) {
    return { nodes, sprites, cells, smooth };
  }
  const hasBackground = sprites.some((s) => s.kind === "background");
  const effects = drawLight(
    lighting,
    litPieces,
    daylight,
    activeNight
      ? {
          night: activeNight,
          size: layout.size,
          hasBackground,
          reelsBox,
        }
      : undefined,
  );
  const drawn: Sprite[] = [];
  if (!hasBackground) {
    drawn.push(...effects.ground);
    if (effects.nightShadows.length) {
      drawn.push(...effects.nightShadows);
      drawn.push(...effects.nightShadowFloor);
    }
  }
  for (const sprite of sprites) {
    const owner = shadowOwners.get(sprite);
    if (
      (lighting || daylight) &&
      ((owner?.kind === "prop" && owner.lit) ||
        (owner && litFrames.has(owner.id)))
    ) {
      continue;
    }
    drawn.push(sprite);
    if (sprite.kind === "background") {
      drawn.push(...effects.ground);
      if (effects.nightShadows.length) {
        drawn.push(...effects.nightShadows);
        drawn.push(...effects.nightShadowFloor);
      }
      drawn.push(...effects.nightBack);
    }
  }
  drawn.push(...effects.nightFront);
  if (effects.halo) drawn.push(effects.halo);
  return { nodes, sprites: drawn, cells, smooth };
}

/** Lists non-fatal warnings about a scene's upright layout and looks. */
export function sceneWarnings(input: BuiltScene): SceneWarning[] {
  const parsed = BuiltScene.parse(input);
  const warnings: SceneWarning[] = [];
  const portrait = parsed.layouts.portrait;
  if (!portrait) return warnings;

  if (portrait.pictures && parsed.looks) {
    for (const look of parsed.looks) {
      if (!look.pictures) continue;
      for (const elementId of Object.keys(look.pictures)) {
        if (
          Object.hasOwn(portrait.pictures, elementId) &&
          own(look.portraitPictures, elementId) === undefined
        ) {
          warnings.push({
            kind: "missing-portrait-look-picture",
            elementId,
            lookId: look.id,
            message: `Element "${elementId}" has a portrait picture and a "${look.id}" look picture, but no portrait picture for look "${look.id}".`,
          });
        }
      }
    }
  }

  const reels = parsed.hierarchy.elements.find((e) => e.kind === "reels");
  if (reels) {
    const { nodes } = drawScene(parsed, 0, { layout: "portrait" });
    const node = nodes.get(reels.id);
    if (node) {
      const sx = Math.hypot(node.world.a, node.world.b);
      const sy = Math.hypot(node.world.c, node.world.d);
      const dot = node.world.a * node.world.c + node.world.b * node.world.d;
      if (Math.abs(sx - sy) > 1e-6 || Math.abs(dot) > 1e-6 * sx * sy) {
        warnings.push({
          kind: "uneven-portrait-reels-scale",
          elementId: reels.id,
          message: `Reels "${reels.id}" has an uneven scale (${sx} x ${sy}) in the portrait layout.`,
        });
      }
    }
  }

  return warnings;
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
