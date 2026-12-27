import {
  drawScene,
  Id,
  provisionalSymbols,
  transformPoint,
  type BuiltScene,
} from "@slotbench/scene";
import { z } from "zod";

const reelPosition = {
  column: z.int().nonnegative(),
  row: z.int().nonnegative(),
};

/** Zero-based indices into the scene's reel grid. */
export const ReelPosition = z.strictObject(reelPosition);
export type ReelPosition = z.infer<typeof ReelPosition>;

export const Place = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("screen") }),
  z.strictObject({ kind: z.literal("element"), id: Id }),
  z.strictObject({ kind: z.literal("reel"), ...reelPosition }),
  z.strictObject({ kind: z.literal("game") }),
]);
export type Place = z.infer<typeof Place>;
export type PlacedAt = Exclude<Place, { kind: "game" }>;

export function placedAt(
  place: Place,
  position?: ReelPosition,
): PlacedAt | undefined {
  return place.kind !== "game"
    ? place
    : position && { kind: "reel", column: position.column, row: position.row };
}

export type PlaceBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

type Refused<Reason extends string> = { kind: "refused"; reason: Reason };
export type MissingPosition = Refused<"missing-position">;
export type ResolvedPlace =
  | { kind: "placed"; box: PlaceBox; elementId?: string }
  | MissingPosition
  | Refused<"missing-element" | "no-bounds" | "position-out-of-grid">;

type Sprite = ReturnType<typeof drawScene>["sprites"][number];

function layoutSprites(scene: BuiltScene): Sprite[] {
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
    grid: {
      ...scene.grid,
      symbols: scene.grid.symbols.map(() => provisionalSymbols[0]!),
    },
  }).sprites;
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

function bounds(sprites: readonly Sprite[]): PlaceBox | undefined {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const {
    size: { width, height },
    transform,
  } of sprites) {
    for (const point of [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: 0, y: height },
      { x: width, y: height },
    ]) {
      const { x, y } = transformPoint(transform, point);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
  }
  if (!sprites.length) return undefined;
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
    const sprites = layoutSprites(scene);
    const pending = [place.id];
    for (const id of pending) {
      const element = byId.get(id)!;
      if ("children" in element) {
        for (const child of element.children) pending.push(child);
      }
    }
    const included = new Set(pending);
    const box = bounds(
      sprites.filter(
        (sprite) =>
          included.has(sprite.elementId) &&
          !sprite.extra &&
          (sprite.elementId === place.id ||
            (sprite.kind !== "shadow" && sprite.kind !== "glow")),
      ),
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
  const sprite = layoutSprites(scene).filter(
    (sprite) => sprite.kind === "reels" && !sprite.extra,
  )[row * columns + column];
  return sprite
    ? { kind: "placed", box: bounds([sprite])!, elementId: sprite.elementId }
    : { kind: "refused", reason: "no-bounds" };
}

/** A stable unsigned seed from the clip identity and requested placement. */
export function defaultSeed(
  clipId: string,
  place: Place,
  position?: ReelPosition,
): number {
  const key = JSON.stringify([
    clipId,
    placeKey(place),
    position ? [position.column, position.row] : null,
  ]);
  let hash = 2166136261;
  for (const byte of new TextEncoder().encode(key)) {
    hash = Math.imul(hash ^ byte, 16777619);
  }
  return hash >>> 0;
}

export function placeKey(place: Place): string {
  switch (place.kind) {
    case "element":
      return `element:${place.id}`;
    case "reel":
      return `reel:${place.column},${place.row}`;
    default:
      return place.kind;
  }
}
