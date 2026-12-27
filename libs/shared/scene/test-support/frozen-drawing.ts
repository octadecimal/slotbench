// Frozen copy of @slotbench/scene's drawing from commit 8872d06f (test-only; never shipped).
import type { Dimensions, Grid, Point, Region } from "../src/geometry.js";
import type { Clip, Matrix, SceneNode, Sprite } from "../src/drawing.js";
import {
  BuiltScene as FrozenBuiltScene,
  type Element as FrozenElement,
  type Placement as FrozenPlacement,
} from "./frozen-schema.js";

const provisionalSymbols: readonly string[] = Object.freeze([
  "sun",
  "moon",
  "star",
]);
const symbolSize = Object.freeze({ width: 32, height: 32 });

function translation(tx: number, ty: number): Matrix {
  return { a: 1, b: 0, c: 0, d: 1, tx, ty };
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

function inherit(parent: SceneNode, placement: FrozenPlacement): SceneNode {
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

export function frozenReelLength({ rows }: Pick<Grid, "rows">) {
  return rows + 2 * provisionalSymbols.length;
}

function reelCells(
  input: Grid,
  window: Pick<Region, "y" | "height">,
  offset = 0,
) {
  const { opening, columns, rows, symbols } = input;
  const unknown = symbols.find(
    (symbol) => !provisionalSymbols.includes(symbol),
  );
  if (unknown !== undefined) {
    throw new RangeError("Unknown provisional symbol " + unknown);
  }
  const turned = Math.floor(offset);
  const part = offset - turned;
  const length = frozenReelLength({ rows });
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

export function frozenGridSprites(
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
    : Number.isInteger(offset)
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

export function frozenDrawScene(input: unknown, offset = 0) {
  const { hierarchy, layouts, variants, grid } = FrozenBuiltScene.parse(input);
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
    prop?: Extract<FrozenElement, { kind: "prop" }>;
  };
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
      for (const sprite of frozenGridSprites(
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
    const pivot: Point =
      owner.pivots && Object.hasOwn(owner.pivots, variant.id)
        ? owner.pivots[variant.id]!
        : variant.pivot;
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
