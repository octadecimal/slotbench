import {
  drawScene,
  transformPoint,
  type BuiltScene,
  type Matrix,
} from "@slotbench/scene";
import type { Place, PlaceBox, ReelPosition, ResolvedPlace } from "./place.js";
import { visibleSceneForLayout } from "./scene-pictures.js";

function layoutDrawing(
  scene: BuiltScene,
  layout: "landscape" | "portrait" = "landscape",
  look?: string,
) {
  return drawScene(visibleSceneForLayout(scene, layout), 0, {
    layout,
    look,
    lighting: false,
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
  boxes: readonly {
    size: { width: number; height: number };
    transform: Matrix;
  }[],
): PlaceBox | undefined {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const {
    size: { width, height },
    transform,
  } of boxes) {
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
  if (!boxes.length) return undefined;
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Resolve a place in the selected layout's pixels, with the scene element it appears in front of. */
export function resolvePlace(
  scene: BuiltScene,
  place: Place,
  position?: ReelPosition,
  layout: "landscape" | "portrait" = "landscape",
  look?: string,
): ResolvedPlace {
  const selected =
    layout === "portrait" ? scene.layouts.portrait : scene.layouts.landscape;
  if (!selected) return { kind: "refused", reason: "missing-layout" };
  if (look !== undefined && !scene.looks?.some((l) => l.id === look)) {
    return { kind: "refused", reason: "missing-look" };
  }
  if (place.kind === "screen") {
    return {
      kind: "placed",
      box: { x: 0, y: 0, ...selected.size },
    };
  }
  const { elements } = scene.hierarchy;
  if (place.kind === "element") {
    const byId = new Map(elements.map((element) => [element.id, element]));
    if (!byId.has(place.id))
      return { kind: "refused", reason: "missing-element" };
    const { sprites, cells } = layoutDrawing(scene, layout, look);
    const pending = [place.id];
    for (const id of pending) {
      const element = byId.get(id)!;
      if ("children" in element) {
        for (const child of element.children) pending.push(child);
      }
    }
    const included = new Set(pending);
    const reelsId = elements.find((e) => e.kind === "reels")?.id;
    const box = bounds([
      ...sprites.filter(
        (sprite) =>
          included.has(sprite.elementId) &&
          !sprite.extra &&
          sprite.kind !== "reels" &&
          sprite.kind !== "symbolShadow" &&
          sprite.kind !== "lightEffect" &&
          (sprite.elementId === place.id ||
            (sprite.kind !== "shadow" && sprite.kind !== "glow")),
      ),
      ...(reelsId && included.has(reelsId) ? cells : []),
    ]);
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
  const resolved = layoutDrawing(scene, layout, look).cells[
    row * columns + column
  ];
  return resolved && reelsId
    ? {
        kind: "placed",
        box: bounds([resolved])!,
        elementId: reelsId,
      }
    : { kind: "refused", reason: "no-bounds" };
}
