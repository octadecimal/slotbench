// How symbols fall into empty cells: gravity, so that a longer way takes longer and
// every symbol is fastest as it lands. Reels start one after another, and in a reel the
// lowest symbol goes first. Times are in ms and distances in cells.
import { fallSources } from "mechanaria-engine-core/falls";

/** What a symbol is made of, as far as its fall and its knock go. */
export type Kind = "light" | "hanging" | "heavy" | "ringing";

/** In cells per ms². */
export const gravity: Readonly<Record<Kind, number>> = {
  light: 5.42e-5,
  heavy: 4.58e-5,
  ringing: 4.3e-5,
  hanging: 4.11e-5,
};
/** After the cells became empty, before anything moves. */
export const letGoMs = 65;
/** From one reel's start to the next one's. */
const columnMs = 26;
/** From one symbol's start to that of the one above it. */
const nextMs = 46;
/** No symbol lands sooner than this after the one below it. */
const clearMs = 30;

/** A symbol that lands in this cell, from `cells` above it. */
export interface Move {
  readonly reel: number;
  readonly row: number;
  readonly cells: number;
  readonly kind: Kind;
}

export interface Placed extends Move {
  readonly start: number;
  readonly hit: number;
}

type Grid = readonly (readonly (string | null)[])[];

/** The cells that move in a fall from `before` to `after`, which `removed` emptied. */
export function fallMoves(
  before: Grid,
  after: Grid,
  removed: readonly (readonly [reel: number, row: number])[],
  kindOf: (symbol: string | null) => Kind,
): Move[] {
  return fallSources(before.length, before[0]?.length ?? 0, removed).flatMap(
    (rows, reel) =>
      rows.flatMap((source, row) =>
        source === row
          ? []
          : [
              {
                reel,
                row,
                cells: row - source,
                kind: kindOf(after[reel]![row]!),
              },
            ],
      ),
  );
}

/** When each move starts and lands, counted from when the symbols are let go. */
export function fallPlan(moves: readonly Move[]): Placed[] {
  const order = new Map<number, number>();
  const below = new Map<number, number>();
  return moves
    .filter((move) => move.cells > 0)
    .sort((a, b) => a.reel - b.reel || b.row - a.row)
    .map((move) => {
      const nth = order.get(move.reel) ?? 0;
      order.set(move.reel, nth + 1);
      let start = move.reel * columnMs + nth * nextMs;
      let hit = start + Math.sqrt((2 * move.cells) / gravity[move.kind]);
      const late = (below.get(move.reel) ?? -Infinity) + clearMs - hit;
      if (late > 0) {
        start += late;
        hit += late;
      }
      below.set(move.reel, hit);
      return { ...move, start, hit };
    });
}

/** How many cells above its place a symbol is, `ms` after the symbols were let go. */
export function aboveAt({ cells, kind, start, hit }: Placed, ms: number) {
  if (ms >= hit) return 0;
  const on = Math.max(0, ms - start);
  return cells - 0.5 * gravity[kind] * on * on;
}
