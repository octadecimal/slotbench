import type { Matrix } from "@slotbench/scene";
import type {
  Box,
  ReelGrid,
} from "mechanaria-engine-core/systems/frontend/stage";
import { around, boxThrough, identity, relative } from "./matrix.ts";
import type { SceneLayout, SceneElement } from "./read-scene.ts";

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
