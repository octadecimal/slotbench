import type { Matrix } from "@slotbench/scene";
import type {
  Box,
  ReelGrid,
} from "mechanaria-engine-core/systems/frontend/stage";
import { around, boxThrough, identity, relative } from "./matrix.ts";
import type { Scene, SceneLayout, SceneElement } from "./read-scene.ts";

/** What an element is at rest, in its own coordinates. */
export interface RestBox {
  /** What it covers. Glow and shadow do not count. */
  readonly own: Box;
  /** The reel area of the scene. */
  readonly grid: ReelGrid;
}

/** Measures every element of a scene, by id, from `drawScene`'s transforms and sprites. */
export function restBoxes(scene: SceneLayout): ReadonlyMap<string, RestBox> {
  const measured = new Map<string, { own: Box; toScene: Matrix }>();
  const { columns, rows, rest } = scene.grid;
  const symbols = new Set(scene.symbols.keys());
  const materials = new Map(
    [...scene.symbols].flatMap(([id, { material }]) =>
      material ? [[id, material] as const] : [],
    ),
  );

  let reelsToScene: Matrix | undefined;
  let reels: ReelGrid | undefined;
  const reelsGridIn = (toScene: Matrix): ReelGrid => {
    const cells: Box[][] = Array.from({ length: columns }, () => []);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const cell = scene.cells[row * columns + col];
        if (!cell) throw new Error(`Missing reel cell (${col}, ${row}).`);
        const local = relative(toScene, cell.transform);
        cells[col]!.push(
          boxThrough(local, {
            x: 0,
            y: 0,
            width: cell.size.width,
            height: cell.size.height,
          }),
        );
      }
    }
    return {
      opening: around(cells.flat()),
      columns,
      rows,
      cells,
      symbols,
      ...(materials.size > 0 && { materials }),
      rest,
    };
  };

  const measure = (element: SceneElement, parent: Matrix): Box | undefined => {
    const { id, kind, image, children } = element;
    const node = scene.nodes.get(id);
    if (!node) throw new Error(`"${id}" was not drawn.`);
    const toScene = node.world;
    const toParent = relative(parent, toScene);
    const inside = children.flatMap((child) => measure(child, toScene) ?? []);
    if (kind === "reels") {
      reelsToScene = toScene;
      reels = reelsGridIn(toScene);
    }
    const own =
      kind === "reels" ? reels!.opening : (image?.box ?? around(inside));
    measured.set(id, { own, toScene });
    return kind === "glow" || kind === "shadow"
      ? undefined
      : boxThrough(toParent, own);
  };

  for (const element of scene.elements) measure(element, identity);
  if (!reels || !reelsToScene) {
    throw new Error("The scene has no reel area.");
  }

  const resolvedReels = reels;
  const resolvedReelsToScene = reelsToScene;
  const gridIn = (toScene: Matrix): ReelGrid => {
    if (toScene === resolvedReelsToScene) return resolvedReels;
    const fromReels = relative(toScene, resolvedReelsToScene);
    const seen = (box: Box) => boxThrough(fromReels, box);
    return {
      ...resolvedReels,
      opening: seen(resolvedReels.opening),
      cells: resolvedReels.cells.map((reel) => reel.map(seen)),
    };
  };
  return new Map(
    [...measured].map(([id, { own, toScene }]) => [
      id,
      { own, grid: gridIn(toScene) },
    ]),
  );
}

/** Vertical motion-blur radius (in scene pixels) for a reel cell of `cellHeight`. */
export function symbolSmearRadius(cellHeight: number): number {
  return Math.max(4, Math.round(cellHeight * 0.25));
}

/**
 * Extra strip rows needed above and below the reel opening across layouts and looks:
 * sharp `above`/`below` (matching non-blur reels) and blurred `blurAbove`/`blurBelow`
 * (including vertical smear overhang). Shared by the stage builder and picture budget.
 */
export function reelStripPadding(scene: Scene): {
  readonly above: number;
  readonly below: number;
  readonly blurAbove: number;
  readonly blurBelow: number;
} {
  let above = 1;
  let below = 0;
  let blurAbove = 1;
  let blurBelow = 1;
  for (const layout of [
    scene,
    ...(scene.portrait ? [scene.portrait] : []),
    ...[...(scene.looks?.values() ?? [])].flatMap(({ landscape, portrait }) =>
      portrait ? [landscape, portrait] : [landscape],
    ),
  ]) {
    const cellHeight =
      layout.grid.opening.height / Math.max(1, layout.grid.rows);
    const smearRadius = symbolSmearRadius(cellHeight);
    const resized = layout.grid.opening.height !== scene.grid.opening.height;
    for (const { symbol, shadow } of layout.symbols.values()) {
      for (const image of shadow ? [symbol, shadow] : [symbol]) {
        const box = boxThrough(image.transform, {
          x: 0,
          y: 0,
          width: image.width,
          height: image.height,
        });
        above = Math.max(
          above,
          Math.ceil((box.y + box.height) / cellHeight + 0.5),
        );
        below = Math.max(below, Math.ceil(-box.y / cellHeight - 0.5));
        const extra =
          image === symbol
            ? smearRadius *
              (resized ? box.height / Math.max(1, Math.round(box.height)) : 1)
            : 0;
        blurAbove = Math.max(
          blurAbove,
          Math.ceil((box.y + box.height + extra) / cellHeight + 0.5),
        );
        blurBelow = Math.max(
          blurBelow,
          Math.ceil((-box.y + extra) / cellHeight - 0.5),
        );
      }
    }
  }
  return {
    above,
    below,
    blurAbove: Math.max(blurAbove, above),
    blurBelow: Math.max(blurBelow, below),
  };
}
