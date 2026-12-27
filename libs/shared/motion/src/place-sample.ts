import type { Place, PlacedAt, ReelPosition } from "./place.js";

export function placedAt(
  place: Place,
  position?: ReelPosition,
): PlacedAt | undefined {
  return place.kind !== "game"
    ? place
    : position && { kind: "reel", column: position.column, row: position.row };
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
