import type { JsonArray, JsonObject, JsonValue } from "./canonical-json.js";
import { compareUtf8Bytes } from "./canonical-json.js";
import { isCellActive } from "./layout.js";
import {
  asJsonArray,
  asJsonObject,
  asString,
  asU32,
  assertExactKeys,
  parseAmountU64,
} from "./parse-helpers.js";
import type { GridDimensions, GridLayout, SymbolDrops } from "./types.js";

export const MAX_DROPS = 32;
const MAX_COIN = 1_000_000_000_000n;

/** Which operations belong to symbol drops. Their names stay free for actions. */
export function isSymbolDropOperation(operation: unknown): boolean {
  return operation === "symbol-leave" || operation === "symbol-fall";
}

/**
 * Removes the `removed` rows of one reel, lets the other tiles fall and fills
 * the reel from the stops above its previous top stop. A tile is its stop.
 */
function fall(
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

const window = (stop: number, rows: number, length: number) =>
  Array.from({ length: rows }, (_, row) => (stop + row) % length);

function dropCount(
  strip: readonly string[],
  isValue: (symbol: string) => boolean,
  stop: number,
  rows: number,
): number {
  let stops = window(stop, rows, strip.length);
  let drops = 0;
  for (;;) {
    const removed = new Set(
      stops.flatMap((tile, row) => (isValue(strip[tile]!) ? [row] : [])),
    );
    if (removed.size === 0 || drops > MAX_DROPS) return drops;
    stops = fall(stops, removed, strip.length);
    drops += 1;
  }
}

interface DropMode {
  readonly symbols: readonly string[];
  readonly source: JsonValue | undefined;
  readonly lines: JsonValue | undefined;
  readonly awards: JsonValue | undefined;
  readonly winRules: JsonObject;
  readonly gridEffects: JsonValue | undefined;
}

/** Reads the frozen settings, strips, paylines and line awards of the option. */
export function parseSymbolDrops(
  mode: DropMode,
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
): SymbolDrops {
  const fail = (message: string): never => {
    throw new Error(`symbol drops ${message}`);
  };
  const config = asJsonObject(mode.gridEffects, "symbol drop grid effects");
  assertExactKeys(config, ["repeat", "limit", "actions", "symbolDrops"]);
  if (
    config["repeat"] !== "none" ||
    config["limit"] !== 0 ||
    asJsonArray(config["actions"], "grid actions").length !== 0
  ) {
    fail("exclude repeats and other grid actions");
  }
  const option = asJsonObject(config["symbolDrops"], "symbolDrops");
  assertExactKeys(option, ["collector", "values"], ["leave"]);
  if (Object.hasOwn(option, "leave") && option["leave"] !== "collected") {
    fail("have an unknown leave setting");
  }
  const enabled = new Set(mode.symbols);
  const collector = asString(option["collector"], "symbol drop collector");
  const values = asJsonArray(option["values"], "symbol drop values").map(
    (entry) => {
      const pair = asJsonArray(entry, "symbol drop value");
      if (pair.length !== 2) fail("need symbol and amount pairs");
      return [
        asString(pair[0], "value symbol"),
        parseAmountU64(pair[1], "value amount"),
      ] as const;
    },
  );
  if (
    !enabled.has(collector) ||
    values.length < 1 ||
    values.length > 8 ||
    values.some(
      ([symbol, amount], i) =>
        !enabled.has(symbol) ||
        symbol === collector ||
        amount < 1n ||
        amount > MAX_COIN ||
        (i > 0 && compareUtf8Bytes(values[i - 1]![0], symbol) >= 0),
    )
  ) {
    fail("have an invalid collector or value");
  }
  const isValue = (symbol: string) => values.some(([id]) => id === symbol);

  if (dimensions.reels < 3) fail("need at least three reels");
  for (let reel = 0; reel < dimensions.reels; reel += 1) {
    for (let row = 0; row < dimensions.rows; row += 1) {
      if (!isCellActive(layout, dimensions, reel, row)) {
        fail("need every cell active");
      }
    }
  }
  const rules = asJsonArray(mode.winRules["rules"], "win rules");
  const rule = asJsonObject(rules[0], "line rule");
  if (
    rules.length !== 1 ||
    rule["kind"] !== "line" ||
    rule["direction"] !== "left-to-right" ||
    rule["minimum"] !== 3 ||
    rule["within"] !== "highest-per-path" ||
    rule["overlap"] !== true ||
    rule["exclusive"] !== false ||
    asJsonArray(mode.winRules["wilds"], "wilds").length !== 0 ||
    asJsonArray(mode.winRules["multipliers"], "multipliers").length !== 0
  ) {
    fail("need one plain left-to-right line rule with minimum 3");
  }
  const lineSymbols = asJsonArray(rule["symbols"], "rule symbols");
  const strips = asJsonArray(mode.source, "cyclic strips").map((strip) =>
    asJsonArray(strip, "cyclic strip").map((symbol) =>
      asString(symbol, "strip symbol"),
    ),
  );
  if (
    strips.length !== dimensions.reels ||
    strips.some(
      (strip) =>
        strip.length === 0 ||
        strip.length > 4096 ||
        strip.some((symbol) => !enabled.has(symbol)) ||
        strip.filter((symbol) => !isValue(symbol)).length < dimensions.rows,
    )
  ) {
    fail("have invalid strips or too few staying stops");
  }
  for (const strip of strips) {
    for (let stop = 0; stop < strip.length; stop += 1) {
      if (dropCount(strip, isValue, stop, dimensions.rows) > MAX_DROPS) {
        fail(`allow ${MAX_DROPS} drops`);
      }
    }
  }
  const lines = asJsonArray(mode.lines, "paylines").map((entry) => {
    const [id, rows] = asJsonArray(entry, "payline");
    const parsed = asJsonArray(rows, "payline rows").map((row) =>
      asU32(row, "payline row"),
    );
    const row = parsed[0]!;
    if (
      parsed.length !== dimensions.reels ||
      row >= dimensions.rows ||
      parsed.some((other) => other !== row)
    ) {
      fail("need paylines that stay on one row");
    }
    return { id: asString(id, "payline id"), row };
  });
  if (new Set(lines.map(({ row }) => row)).size !== lines.length) {
    fail("cannot repeat a payline");
  }
  const awards = new Map<string, Map<number, bigint>>();
  for (const entry of asJsonArray(mode.awards, "line awards")) {
    const [symbolValue, countValue, amountValue] = asJsonArray(entry, "award");
    const symbol = asString(symbolValue, "award symbol");
    const count = asU32(countValue, "award count");
    const amount = parseAmountU64(amountValue, "award amount");
    const runs = awards.get(symbol) ?? new Map<number, bigint>();
    if (
      count < 3 ||
      count > dimensions.reels ||
      isValue(symbol) ||
      runs.has(count) ||
      [...runs].some(([other, paid]) =>
        other < count ? paid > amount : paid < amount,
      )
    ) {
      fail("have an award they cannot use");
    }
    awards.set(symbol, runs.set(count, amount));
  }
  for (const symbol of [...awards.keys()]) {
    if (lineSymbols.length > 0 && !lineSymbols.includes(symbol)) {
      awards.delete(symbol);
    }
  }
  return {
    collector,
    values,
    onlyWhenCollected: option["leave"] === "collected",
    strips,
    lines,
    awards,
  };
}

interface Win {
  readonly id: string;
  readonly row: number;
  readonly due: bigint;
}

/** Reads the recorded ledger event by event and rebuilds every board of a round. */
export function verifySymbolDropRound(
  events: JsonArray,
  drops: SymbolDrops,
  dimensions: GridDimensions,
) {
  let cursor = 0;
  const next = (kind: string) => {
    const event = asJsonObject(events[cursor], "symbol drop event");
    const payload = asJsonObject(event["payload"], "symbol drop payload");
    if (payload["kind"] !== kind) {
      throw new Error(`expected ${kind} in symbol drop ledger`);
    }
    cursor += 1;
    return payload;
  };
  const completion = asJsonObject(
    asJsonObject(events.at(-1), "round completion")["payload"],
    "round completion payload",
  );
  const hardCap = completion["reason"] === "hard-cap";
  // The shared ledger checks require a hard cap to end right at the cap.
  const capped = () => hardCap && cursor === events.length - 1;
  const differs = (left: unknown, right: unknown) =>
    JSON.stringify(left) !== JSON.stringify(right);
  const credit = (id: string, amount: bigint) => {
    const award = next("award-applied");
    if (award["id"] !== id || award["requested"] !== amount.toString()) {
      throw new Error("symbol drop credit disagrees with the rebuilt board");
    }
  };

  const start = next("round-started");
  if (
    Object.hasOwn(start, "wagerMode") ||
    Object.hasOwn(start, "entryCounter")
  ) {
    throw new Error("symbol drops require ordinary base play");
  }
  next("spin-started");
  const drawn = drops.strips.map((strip, reel) => {
    const draw = next("drawn");
    if (draw["id"] !== `reel-${reel}` || draw["bound"] !== strip.length) {
      throw new Error("symbol drop draw disagrees with the frozen strip");
    }
    return asU32(draw["value"], "drawn stop");
  });
  let stops = drops.strips.map((strip, reel) =>
    window(drawn[reel]!, dimensions.rows, strip.length),
  );
  const board = () =>
    stops.map((reel, index) => reel.map((stop) => drops.strips[index]![stop]!));
  const reveal = next("grid-revealed");
  if (
    differs(reveal["stops"], drawn) ||
    differs(reveal["columns"], board()) ||
    Object.hasOwn(reveal, "heldCells") ||
    Object.hasOwn(reveal, "lockedValues")
  ) {
    throw new Error("symbol drop reveal disagrees with the frozen strips");
  }

  /** The full award already requested for each trio of stops. */
  const paid = new Map<string, bigint>();

  const expectedWins = (grid: readonly (readonly string[])[]) => {
    const wins = new Map<string, { symbol: string; run: number }>();
    for (const line of drops.lines) {
      const symbol = grid[0]![line.row]!;
      let run = 1;
      while (run < dimensions.reels && grid[run]![line.row] === symbol) {
        run += 1;
      }
      // Awards never fall as a run grows, so the longest one pays the most.
      const counts = [...(drops.awards.get(symbol)?.keys() ?? [])].filter(
        (count) => count <= run,
      );
      if (counts.length > 0) {
        wins.set(line.id, { symbol, run: Math.max(...counts) });
      }
    }
    return wins;
  };

  const evaluate = (grid: readonly (readonly string[])[]) => {
    const sequence = cursor;
    const evaluation = next("win-rules-evaluated");
    const expected = expectedWins(grid);
    const wins: Win[] = [];
    for (const value of asJsonArray(evaluation["candidates"], "candidates")) {
      const candidate = asJsonObject(value, "candidate");
      if (candidate["disposition"] !== "accepted") continue;
      const lineId = asString(candidate["lineId"], "candidate line");
      const win = expected.get(lineId);
      const line = drops.lines.find(({ id }) => id === lineId);
      const id = asString(candidate["id"], "candidate ID");
      if (!win || !line || !id.startsWith(`grid-${sequence}.`)) {
        throw new Error("symbol drop win is not on the rebuilt board");
      }
      expected.delete(lineId);
      const amount = drops.awards.get(win.symbol)!.get(win.run)!;
      const positions = Array.from({ length: win.run }, (_, reel) => [
        reel,
        line.row,
      ]);
      if (
        candidate["symbolId"] !== win.symbol ||
        candidate["amount"] !== amount.toString() ||
        differs(candidate["positions"], positions)
      ) {
        throw new Error("symbol drop win disagrees with the rebuilt board");
      }
      const trio = [0, 1, 2].map((reel) => stops[reel]![line.row]).join(",");
      const before = paid.get(trio) ?? 0n;
      paid.set(trio, amount > before ? amount : before);
      wins.push({ id, row: line.row, due: amount - before });
    }
    if (expected.size > 0) {
      throw new Error("symbol drop ledger omits a winning line");
    }
    for (const { id, due } of wins) {
      if (due <= 0n) continue;
      if (capped()) return;
      credit(id, due);
    }
  };

  const transform = (
    operation: "symbol-leave" | "symbol-fall",
    before: unknown,
    after: unknown,
    positions: unknown,
    extra: Readonly<Record<string, unknown>>,
  ) => {
    const change = next("grid-transformed");
    const expected = {
      operation,
      action: operation,
      before,
      after,
      positions,
      held: [],
      drawSequences: [],
      ...extra,
    };
    for (const [key, value] of Object.entries(expected)) {
      if (differs(change[key], value)) {
        throw new Error(`${operation} ${key} disagrees with the rebuilt board`);
      }
    }
  };

  for (;;) {
    const grid = board();
    evaluate(grid);
    if (capped()) break;
    let subtotal = 0n;
    let collectors = 0;
    const leaving = grid.map(() => new Set<number>());
    const positions: number[][] = [];
    grid.forEach((reel, index) =>
      reel.forEach((symbol, row) => {
        const value = drops.values.find(([id]) => id === symbol);
        if (value) {
          subtotal += value[1];
          leaving[index]!.add(row);
          positions.push([index, row]);
        } else if (symbol === drops.collector) {
          collectors += 1;
        }
      }),
    );
    if (
      positions.length === 0 ||
      (drops.onlyWhenCollected && collectors === 0)
    ) {
      break;
    }
    const collected = subtotal * BigInt(collectors);
    const emptied = grid.map((reel, index) =>
      reel.map((symbol, row) => (leaving[index]!.has(row) ? null : symbol)),
    );
    const leaveSequence = cursor;
    transform("symbol-leave", grid, emptied, positions, {
      subtotal: subtotal.toString(),
      markerCount: collectors,
      collected: collected.toString(),
    });
    if (collected > 0n) {
      if (capped()) break;
      credit(`grid-${leaveSequence}.collection`, collected);
    }
    if (capped()) break;
    const moves: number[][] = [];
    stops = stops.map((reel, index) => {
      const fallen = fall(reel, leaving[index]!, drops.strips[index]!.length);
      if (leaving[index]!.size > 0) moves.push([index, reel[0]!, fallen[0]!]);
      return fallen;
    });
    const filled = board();
    const changed = filled.flatMap((reel, index) =>
      reel.flatMap((symbol, row) =>
        emptied[index]![row] === symbol ? [] : [[index, row]],
      ),
    );
    transform("symbol-fall", emptied, filled, changed, {
      reelMoves: moves,
      collected: "0",
    });
  }
  next("round-completed");
  if (cursor !== events.length) throw new Error("extra symbol drop events");
}
