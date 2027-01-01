import type { readSeededEvents } from "./seeded";
import { ensure } from "./wire";

export const maxSymbolDrops = 32;

export interface SymbolDropsConfig {
  readonly collector: string;
  /** Value symbols and their fixed values in micro units, sorted by symbol. */
  readonly values: readonly (readonly [string, string])[];
  readonly leave?: "collected";
}

/**
 * Removes the `removed` rows of one reel, lets the other tiles fall and fills
 * the reel from the stops above its previous top stop. A tile is its stop.
 */
function fallingStops(
  stops: readonly number[],
  removed: ReadonlySet<number>,
  length: number,
): number[] {
  const count = removed.size;
  if (count === 0) return [...stops];
  const top = (stops[0]! + length - (count % length)) % length;
  return [
    ...Array.from({ length: count }, (_, row) => (top + row) % length),
    ...stops.filter((_, row) => !removed.has(row)),
  ];
}

const reelWindow = (stop: number, rows: number, length: number) =>
  Array.from({ length: rows }, (_, row) => (stop + row) % length);

/** How many times one reel removes value symbols when it starts at `stop`. */
export function symbolDropCount(
  strip: readonly string[],
  isValue: (symbol: string) => boolean,
  stop: number,
  rows: number,
): number {
  let stops = reelWindow(stop, rows, strip.length);
  let drops = 0;
  for (;;) {
    const removed = new Set(
      stops.flatMap((tile, row) => (isValue(strip[tile]!) ? [row] : [])),
    );
    if (removed.size === 0 || drops > strip.length) return drops;
    stops = fallingStops(stops, removed, strip.length);
    drops += 1;
  }
}

type Events = ReturnType<typeof readSeededEvents>["events"];
type Payload = Events[number]["payload"];

const differs = (left: unknown, right: unknown) =>
  JSON.stringify(left) !== JSON.stringify(right);

/**
 * Checks what a ledger alone supports. It cannot tell a wrong entering symbol,
 * collector count, unpaid removal or missing drop, which need the definition.
 */
export function verifySymbolDrops(
  events: Events,
  composed: boolean,
  dimensions: { readonly reels: number; readonly rows: number },
) {
  if (
    !events.some(
      ({ payload }) =>
        payload.kind === "grid-transformed" &&
        (payload.operation === "symbol-leave" ||
          payload.operation === "symbol-fall"),
    )
  )
    return;

  let cursor = 0;
  function next<K extends Payload["kind"]>(
    kind: K,
  ): Extract<Payload, { kind: K }> {
    const payload = events[cursor]?.payload;
    ensure(
      payload?.kind === kind,
      `Expected ${kind} in the symbol drop ledger.`,
    );
    cursor += 1;
    return payload as Extract<Payload, { kind: K }>;
  }
  const completion = events.at(-1)?.payload;
  const hardCap =
    completion?.kind === "round-completed" && completion.reason === "hard-cap";
  // The shared ledger checks require a hard cap to end right at the cap.
  const capped = () => hardCap && cursor === events.length - 1;
  const credit = (id: string, amount: bigint) => {
    const award = next("award-applied");
    ensure(
      award.id === id && award.requested === amount,
      "Symbol drop credit disagrees with its board.",
    );
  };

  const start = next("round-started");
  ensure(
    composed && !start.wagerMode && start.entryCounter === undefined,
    "Symbol drops require ordinary base play.",
  );
  next("spin-started");
  const draws = Array.from({ length: dimensions.reels }, (_, reel) => {
    const draw = next("drawn");
    ensure(draw.id === `reel-${reel}`, "Invalid symbol drop draw.");
    return draw;
  });
  const reveal = next("grid-revealed");
  ensure(
    !reveal.heldCells &&
      !reveal.lockedValues &&
      !differs(
        reveal.stops,
        draws.map(({ value }) => value),
      ),
    "Symbol drop reveal stops disagree with their draws.",
  );
  let stops = draws.map(({ value, bound }) =>
    reelWindow(value, dimensions.rows, bound),
  );
  let board = reveal.columns;

  const tiles = new Map<string, string>();
  const identify = () => {
    board.forEach((column, reel) => {
      column.forEach((symbol, row) => {
        const key = `${reel},${stops[reel]![row]}`;
        ensure(
          symbol !== null && (tiles.get(key) ?? symbol) === symbol,
          "A strip stop changed its symbol on a later board.",
        );
        tiles.set(key, symbol);
      });
    });
  };

  /** The full award already requested for each trio of stops. */
  const paid = new Map<string, bigint>();
  for (;;) {
    identify();
    const sequence = cursor;
    const evaluation = next("win-rules-evaluated");
    const wins = evaluation.candidates
      .filter(({ disposition }) => disposition === "accepted")
      .map(({ id, amount, positions }) => {
        const row = positions[0]?.[1];
        // A winning line is one straight row from the first reel.
        ensure(
          id.startsWith(`grid-${sequence}.`) &&
            row !== undefined &&
            positions.length >= 3 &&
            positions.length <= dimensions.reels &&
            positions.every(
              ([reel, other], index) => reel === index && other === row,
            ),
          "Invalid symbol drop win.",
        );
        const trio = [0, 1, 2].map((reel) => stops[reel]![row]).join(",");
        const before = paid.get(trio) ?? 0n;
        paid.set(trio, amount > before ? amount : before);
        return { id, due: amount - before };
      });
    for (const { id, due } of wins) {
      if (due > 0n && !capped()) credit(id, due);
    }
    if (capped()) break;
    const pending = events[cursor]?.payload;
    ensure(
      pending?.kind !== "award-applied",
      "Symbol drop credit repeats a run that was already paid.",
    );
    if (pending?.kind !== "grid-transformed") break;

    const leaveSequence = cursor;
    const leave = next("grid-transformed");
    const removed = board.map(() => new Set<number>());
    const positions: number[][] = [];
    const emptied = board.map((column, reel) =>
      column.map((symbol, row) => {
        if (leave.after[reel]?.[row] !== null) return symbol;
        removed[reel]!.add(row);
        positions.push([reel, row]);
        return null;
      }),
    );
    ensure(
      leave.operation === "symbol-leave" &&
        leave.action === "symbol-leave" &&
        leave.heldCells === undefined &&
        leave.lockedValues === undefined &&
        leave.reelMoves === undefined &&
        positions.length > 0 &&
        leave.held.length === 0 &&
        leave.drawSequences.length === 0 &&
        !differs(leave.before, board) &&
        !differs(leave.after, emptied) &&
        !differs(leave.positions, positions),
      "Symbols leaving disagree with the board.",
    );
    const { subtotal, markerCount, collected } = leave;
    ensure(
      subtotal !== undefined &&
        markerCount !== undefined &&
        markerCount <= dimensions.reels * dimensions.rows &&
        collected === subtotal * BigInt(markerCount),
      "Symbol drop collection disagrees with its values.",
    );
    if (collected > 0n) {
      if (capped()) break;
      credit(`grid-${leaveSequence}.collection`, collected);
    }
    if (capped()) break;

    const fall = next("grid-transformed");
    const moves: number[][] = [];
    stops = stops.map((reel, index) => {
      const fallen = fallingStops(reel, removed[index]!, draws[index]!.bound);
      if (removed[index]!.size > 0) moves.push([index, reel[0]!, fallen[0]!]);
      return fallen;
    });
    ensure(
      fall.operation === "symbol-fall" && !differs(fall.reelMoves, moves),
      "Symbol fall stops disagree with the board.",
    );
    const filled = emptied.map((column, reel) => {
      const staying = column.filter((symbol) => symbol !== null);
      return [
        ...(fall.after[reel] ?? []).slice(0, removed[reel]!.size),
        ...staying,
      ];
    });
    const changed = filled.flatMap((column, reel) =>
      column.flatMap((symbol, row) =>
        emptied[reel]![row] === symbol ? [] : [[reel, row]],
      ),
    );
    ensure(
      fall.action === "symbol-fall" &&
        fall.heldCells === undefined &&
        fall.lockedValues === undefined &&
        fall.subtotal === undefined &&
        fall.markerCount === undefined &&
        fall.held.length === 0 &&
        fall.drawSequences.length === 0 &&
        fall.collected === 0n &&
        !differs(fall.before, emptied) &&
        !differs(fall.after, filled) &&
        !differs(fall.positions, changed),
      "Symbol fall disagrees with the board.",
    );
    board = filled;
  }
  next("round-completed");
  ensure(cursor === events.length, "Unexpected symbol drop events.");
}
