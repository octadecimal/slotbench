import {
  drawScene,
  provisionalSymbols,
  transformPoint,
  type BuiltScene,
  type DrawnCell,
} from "@slotbench/scene";
import type { Place, PlaceBox, ReelPosition, ResolvedPlace } from "./place.js";

type Sprite = ReturnType<typeof drawScene>["sprites"][number];

function layoutDrawing(scene: BuiltScene) {
  const landscape = scene.layouts.landscape;
  const placements = Object.fromEntries(
    Object.entries(landscape.placements).map(([id, placement]) => [
      id,
      { ...placement, visible: true },
    ]),
  );
  return drawScene({
    ...scene,
    layouts: { landscape: { ...landscape, placements } },
    grid:
      scene.symbols === undefined
        ? {
            ...scene.grid,
            symbols: scene.grid.symbols.map(() => provisionalSymbols[0]!),
          }
        : scene.grid,
  });
}

export function isGridPosition(
  { columns, rows }: BuiltScene["grid"],
  { column, row }: ReelPosition,
): boolean {
  return (
    Number.isSafeInteger(column) &&
    column >= 0 &&
    column < columns &&
    Number.isSafeInteger(row) &&
    row >= 0 &&
    row < rows
  );
}

function bounds(
  sprites: readonly Sprite[],
  cells: readonly DrawnCell[] = [],
): PlaceBox | undefined {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const {
    size: { width, height },
    transform,
  } of sprites) {
    for (const u of [0, width]) {
      for (const v of [0, height]) {
        const { x, y } = transformPoint(transform, { x: u, y: v });
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
  }
  for (const cell of cells) {
    left = Math.min(left, cell.x);
    top = Math.min(top, cell.y);
    right = Math.max(right, cell.x + cell.width);
    bottom = Math.max(bottom, cell.y + cell.height);
  }
  if (!sprites.length && !cells.length) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Resolve a place in landscape pixels, with the scene element it appears in front of. */
export function resolvePlace(
  scene: BuiltScene,
  place: Place,
  position?: ReelPosition,
): ResolvedPlace {
  if (place.kind === "screen") {
    return {
      kind: "placed",
      box: { x: 0, y: 0, ...scene.layouts.landscape.size },
    };
  }
  const { elements } = scene.hierarchy;
  if (place.kind === "element") {
    const byId = new Map(elements.map((element) => [element.id, element]));
    if (!byId.has(place.id))
      return { kind: "refused", reason: "missing-element" };
    const { sprites, cells } = layoutDrawing(scene);
    const pending = [place.id];
    for (const id of pending) {
      const element = byId.get(id)!;
      if ("children" in element) {
        for (const child of element.children) pending.push(child);
      }
    }
    const included = new Set(pending);
    const reelsId = elements.find((e) => e.kind === "reels")?.id;
    const box = bounds(
      sprites.filter(
        (sprite) =>
          included.has(sprite.elementId) &&
          !sprite.extra &&
          sprite.kind !== "reels" &&
          sprite.kind !== "symbolShadow" &&
          (sprite.elementId === place.id ||
            (sprite.kind !== "shadow" && sprite.kind !== "glow")),
      ),
      reelsId && included.has(reelsId) ? cells : [],
    );
    return box
      ? { kind: "placed", box, elementId: place.id }
      : { kind: "refused", reason: "no-bounds" };
  }
  const cell = place.kind === "reel" ? place : position;
  if (!cell) return { kind: "refused", reason: "missing-position" };
  const { columns } = scene.grid;
  const { column, row } = cell;
  if (!isGridPosition(scene.grid, cell)) {
    return { kind: "refused", reason: "position-out-of-grid" };
  }
  const reelsId = elements.find((e) => e.kind === "reels")?.id;
  const resolved = layoutDrawing(scene).cells[row * columns + column];
  return resolved && reelsId
    ? {
        kind: "placed",
        box: {
          x: resolved.x,
          y: resolved.y,
          width: resolved.width,
          height: resolved.height,
        },
        elementId: reelsId,
      }
    : { kind: "refused", reason: "no-bounds" };
}
