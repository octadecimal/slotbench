import type { readSeededEvents } from "./seeded";
import type { SymbolDropsConfig } from "./symbol-drops";
import { amount, array, ensure, index, object } from "./wire";

export const gridEffectsVersion = 7;
export const roundCounterThreshold = 7;
export const maxRoundCounterCombinations = 1_000_000;
export const maxRoundCounterPathChecks = 10_000_000;
export const maxGridActions = 8;

export interface RoundCounterConfig {
  readonly markerSymbolId: string;
  readonly wildSymbolId: string;
  readonly threshold: number;
}
export const maxGridRepeats = 8;
export const maxUntilNoWinRepeats = 32;
export const maxCascadeMultipliers = 9;
export const maxGridWeight = 10_000;
export const gridActions = [
  "mystery",
  "expand",
  "hold",
  "collect",
  "remove",
  "refill",
] as const;
export const gridActionsV8 = [
  "mystery",
  "expand",
  "hold",
  "collect",
  "lock",
  "remove",
  "refill",
] as const;
const repeats = ["cascade", "respin"] as const;
export const repeatsV8 = ["none", "cascade", "respin"] as const;
const holdScopes = ["spin", "feature"] as const;

function choice<const T extends readonly string[]>(
  input: unknown,
  options: T,
): T[number] {
  const match = options.find((option) => option === input);
  ensure(match, "Unknown grid effect.");
  return match;
}

function id(input: unknown) {
  ensure(
    typeof input === "string" && /^[A-Za-z0-9_.-]{1,64}$/u.test(input),
    "Invalid grid effect ID.",
  );
  return input;
}

function position(
  column: unknown,
  row: unknown,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
): [number, number] {
  const cell = [index(column), index(row)] as const;
  ensure(
    cell[0] < dimensions.reels && cell[1] < dimensions.rows,
    "Invalid grid position.",
  );
  return [...cell];
}

function selection(
  input: unknown,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
) {
  ensure(
    typeof input === "object" && input !== null && "kind" in input,
    "Missing grid selection.",
  );
  const { kind } = input;
  switch (kind) {
    case "all":
    case "random":
      object(input, "kind");
      return { kind };
    case "symbol": {
      const wire = object(input, "kind id");
      return { kind, id: id(wire.id) };
    }
    case "position": {
      const wire = object(input, "kind column row");
      const [column, row] = position(wire.column, wire.row, dimensions);
      return { kind, column, row };
    }
    default:
      throw new Error("Unknown grid selection.");
  }
}

function weighted<T extends string>(
  input: unknown,
  read: (value: unknown) => T,
  limit: number,
  compare: (left: T, right: T) => number,
): [T, number][] {
  ensure(
    Array.isArray(input) && input.length > 0 && input.length <= limit,
    "Invalid grid distribution size.",
  );
  const rows = array(input, (row): [T, number] => {
    ensure(
      Array.isArray(row) && row.length === 2,
      "Expected a grid choice and weight.",
    );
    const weight = index(row[1]);
    ensure(
      weight >= 1 && weight <= maxGridWeight,
      "Invalid grid choice weight.",
    );
    return [read(row[0]), weight];
  });
  rows.sort(([left], [right]) => compare(left, right));
  ensure(
    new Set(rows.map(([value]) => value)).size === rows.length,
    "Duplicate grid choice.",
  );
  const divisor = rows.reduce((a, [, weight]) => {
    let b = weight;
    while (b > 0) [a, b] = [b, a % b];
    return a;
  }, 0);
  return rows.map(([value, weight]) => [value, weight / divisor]);
}

function coinValue(input: unknown) {
  const value = amount(input);
  ensure(value >= 1n && value <= 1_000_000_000_000n, "Invalid coin value.");
  return value.toString();
}

function readSymbolDrops(
  input: unknown,
  symbols: readonly string[],
): SymbolDropsConfig {
  const hasLeave =
    typeof input === "object" && input !== null && "leave" in input;
  const wire = object(input, `collector values${hasLeave ? " leave" : ""}`);
  ensure(
    !hasLeave || wire.leave === "collected",
    "Value symbols leave always or only when collected.",
  );
  const collector = id(wire.collector);
  ensure(
    symbols.includes(collector),
    "The symbol drop collector must be an enabled symbol.",
  );
  const values = array(wire.values, (entry): [string, string] => {
    ensure(
      Array.isArray(entry) && entry.length === 2,
      "Expected a value symbol and its value.",
    );
    return [id(entry[0]), coinValue(entry[1])];
  }).sort(([left], [right]) => lexical(left, right));
  ensure(
    values.length >= 1 &&
      values.length <= 8 &&
      new Set(values.map(([symbol]) => symbol)).size === values.length,
    "Symbol drops needs one to eight distinct value symbols.",
  );
  ensure(
    values.every(
      ([symbol]) => symbols.includes(symbol) && symbol !== collector,
    ),
    "Each value symbol must be enabled and differ from the collector.",
  );
  return {
    collector,
    values,
    ...(hasLeave && { leave: "collected" as const }),
  };
}

function readAction(input: unknown) {
  ensure(
    typeof input === "object" && input !== null && "kind" in input,
    "Missing grid action.",
  );
  const kind = choice(input.kind, gridActions);
  const wire = object(
    input,
    kind === "collect" ? "id kind select values" : "id kind select",
  );
  const actionId = id(wire.id);
  const select = selection(wire.select);
  ensure(
    ![
      "cascade",
      "respin",
      "forced-grid",
      "carry-lock",
      "symbol-convert",
    ].includes(actionId),
    "Reserved grid action ID.",
  );
  ensure(
    kind !== "refill" || select.kind !== "symbol",
    "Refill selects empty cells.",
  );
  return {
    id: actionId,
    kind,
    select,
    ...(kind === "collect" && {
      values: weighted(
        wire.values,
        coinValue,
        8,
        (left, right) => left.length - right.length || lexical(left, right),
      ),
    }),
  };
}

function lexical(left: string, right: string) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export type GridEffectAction = Readonly<ReturnType<typeof readAction>>;

export function readGridEffects(input: unknown) {
  const wire = object(input, "repeat limit refill actions");
  const repeat = choice(wire.repeat, repeats);
  const limit = index(wire.limit);
  ensure(limit >= 1 && limit <= maxGridRepeats, "Invalid grid repeat limit.");
  const refill = weighted(wire.refill, id, 128, lexical);
  ensure(
    Array.isArray(wire.actions) && wire.actions.length <= maxGridActions,
    "Too many grid actions.",
  );
  const actions = array(wire.actions, readAction);
  ensure(
    new Set(actions.map((action) => action.id)).size === actions.length,
    "Duplicate grid action ID.",
  );
  return { repeat, limit, refill, actions };
}

export type GridEffectsConfig = Readonly<ReturnType<typeof readGridEffects>>;

function readActionV8(
  input: unknown,
  symbols: readonly string[],
  dimensions: { readonly reels: number; readonly rows: number },
  layout:
    | {
        readonly heights: readonly number[];
        readonly inactive: readonly (readonly [number, number])[];
      }
    | undefined,
) {
  ensure(
    typeof input === "object" && input !== null && "kind" in input,
    "Missing grid action.",
  );
  const kind = choice(input.kind, gridActionsV8);
  const hasScope = "scope" in input && input.scope !== undefined;
  const hasMarker = "marker" in input && input.marker !== undefined;
  const allowed =
    kind === "collect"
      ? hasMarker
        ? "id kind select values marker"
        : "id kind select values"
      : kind === "lock"
        ? hasScope
          ? "id kind select values scope"
          : "id kind select values"
        : kind === "hold" && hasScope
          ? "id kind select scope"
          : "id kind select";
  const wire = object(input, allowed);
  const actionId = id(wire.id);
  const select = selection(wire.select, dimensions);
  ensure(
    ![
      "cascade",
      "respin",
      "forced-grid",
      "carry-lock",
      "symbol-convert",
    ].includes(actionId),
    "Reserved grid action ID.",
  );
  ensure(
    kind !== "refill" || select.kind !== "symbol",
    "Refill selects empty cells.",
  );
  if (select.kind === "symbol") {
    ensure(symbols.includes(select.id), "Invalid grid action symbol.");
  }
  if (select.kind === "position" && layout) {
    ensure(
      select.row < (layout.heights[select.column] ?? 0) &&
        !layout.inactive.some(
          ([col, row]) => col === select.column && row === select.row,
        ),
      "Grid action position is inactive.",
    );
  }
  let marker: string | undefined;
  if (kind === "collect" && hasMarker) {
    marker = id(wire.marker);
    ensure(
      symbols.includes(marker),
      "The collect marker must be an enabled symbol.",
    );
  }
  let scope: "feature" | undefined;
  if (kind === "hold") {
    const rawScope = hasScope ? choice(wire.scope, holdScopes) : undefined;
    scope = rawScope === "feature" ? "feature" : undefined;
  } else if (kind === "lock") {
    if (hasScope) {
      ensure(
        choice(wire.scope, holdScopes) === "feature",
        "lock actions require feature scope",
      );
    }
    scope = "feature";
  }
  return {
    id: actionId,
    kind,
    select,
    ...(kind === "collect" || kind === "lock"
      ? {
          values: weighted(
            wire.values,
            coinValue,
            8,
            (left, right) => left.length - right.length || lexical(left, right),
          ),
        }
      : {}),
    ...(scope !== undefined && { scope }),
    ...(marker !== undefined && { marker }),
  };
}

export type GridEffectActionV8 = Readonly<ReturnType<typeof readActionV8>>;

/** One to nine positive whole numbers that never decrease. */
/** Positive u32 factors that never decrease. */
export function areRisingCascadeSteps(
  steps: readonly unknown[],
): steps is readonly number[] {
  let previous = 1;
  return steps.every((step) => {
    if (
      typeof step !== "number" ||
      !Number.isInteger(step) ||
      step < previous ||
      step > 0xffff_ffff
    )
      return false;
    previous = step;
    return true;
  });
}

export function readCascadeMultipliers(input: unknown): number[] {
  const list: readonly unknown[] = Array.isArray(input) ? input : [];
  ensure(
    list.length >= 1 &&
      list.length <= maxCascadeMultipliers &&
      areRisingCascadeSteps(list),
    "Cascade multipliers need one to nine positive whole numbers that never decrease.",
  );
  return [...list];
}

/** The settings a feature takes over from the base mode. */
export function withoutCascadeMultipliers<
  T extends { readonly cascadeMultipliers?: readonly number[] },
>(config: T): Omit<T, "cascadeMultipliers"> {
  const rest: { -readonly [K in keyof T]: T[K] } = { ...config };
  delete rest.cascadeMultipliers;
  return rest;
}

export function readGridEffectsV8(
  input: unknown,
  symbols: readonly string[],
  dimensions: { readonly reels: number; readonly rows: number },
  layout:
    | {
        readonly heights: readonly number[];
        readonly inactive: readonly (readonly [number, number])[];
      }
    | undefined,
) {
  const hasRefill =
    typeof input === "object" &&
    input !== null &&
    "refill" in input &&
    input.refill !== undefined;
  const hasUntilNoWin =
    typeof input === "object" &&
    input !== null &&
    "untilNoWin" in input &&
    input.untilNoWin !== undefined;
  const hasRoundCounter =
    typeof input === "object" &&
    input !== null &&
    "roundCounter" in input &&
    input.roundCounter !== undefined;
  const hasCascadeMultipliers =
    typeof input === "object" &&
    input !== null &&
    "cascadeMultipliers" in input &&
    input.cascadeMultipliers !== undefined;
  const hasReelShift =
    typeof input === "object" &&
    input !== null &&
    "reelShift" in input &&
    input.reelShift !== undefined;
  const hasSymbolDrops =
    typeof input === "object" &&
    input !== null &&
    "symbolDrops" in input &&
    input.symbolDrops !== undefined;
  const wire = object(
    input,
    `repeat limit${hasUntilNoWin ? " untilNoWin" : ""}${hasCascadeMultipliers ? " cascadeMultipliers" : ""}${hasRefill ? " refill" : ""} actions${hasRoundCounter ? " roundCounter" : ""}${hasReelShift ? " reelShift" : ""}${hasSymbolDrops ? " symbolDrops" : ""}`,
  );
  const repeat = choice(wire.repeat, repeatsV8);
  const limit = index(wire.limit);
  const untilNoWin = hasUntilNoWin
    ? (ensure(
        typeof wire.untilNoWin === "boolean",
        "Expected a boolean untilNoWin flag.",
      ),
      wire.untilNoWin)
    : false;
  if (untilNoWin) {
    ensure(repeat === "cascade", "Until no win requires cascade repeat.");
    ensure(
      limit === maxUntilNoWinRepeats,
      "Until no win requires a fixed limit of 32 falls.",
    );
  } else if (repeat === "none") {
    ensure(limit === 0, "repeat 'none' requires limit 0");
  } else {
    ensure(limit >= 1 && limit <= maxGridRepeats, "Invalid grid repeat limit.");
  }
  let cascadeMultipliers: number[] | undefined;
  if (hasCascadeMultipliers) {
    ensure(repeat === "cascade", "Cascade multipliers require cascade repeat.");
    cascadeMultipliers = readCascadeMultipliers(wire.cascadeMultipliers);
  }
  ensure(
    Array.isArray(wire.actions) && wire.actions.length <= maxGridActions,
    "Too many grid actions.",
  );
  const actions = array(wire.actions, (item) =>
    readActionV8(item, symbols, dimensions, layout),
  );
  ensure(
    new Set(actions.map((action) => action.id)).size === actions.length,
    "Duplicate grid action ID.",
  );
  ensure(
    repeat === "none" || !hasMarkerCollect({ actions }),
    "A collect marker requires Repeat behavior None.",
  );
  if (untilNoWin) {
    ensure(
      !actions.some((a) => a.kind === "hold" || a.kind === "lock"),
      "Until no win excludes Hold and Lock actions.",
    );
  }
  let roundCounter: RoundCounterConfig | undefined;
  if (hasRoundCounter) {
    const rcWire = object(
      wire.roundCounter,
      "markerSymbolId wildSymbolId threshold",
    );
    const markerSymbolId = id(rcWire.markerSymbolId);
    const wildSymbolId = id(rcWire.wildSymbolId);
    const threshold = index(rcWire.threshold);
    ensure(
      threshold === roundCounterThreshold,
      "Paid-round counter threshold must be 7.",
    );
    ensure(
      symbols.includes(markerSymbolId),
      "Paid-round counter marker symbol must be enabled in base mode.",
    );
    ensure(
      symbols.includes(wildSymbolId),
      "Paid-round counter wild symbol must be enabled in base mode.",
    );
    ensure(
      markerSymbolId !== wildSymbolId,
      "Paid-round counter marker and wild symbols must be distinct.",
    );
    ensure(
      repeat === "none" && limit === 0 && actions.length === 0,
      "Paid-round counter excludes repeats and other grid actions.",
    );
    roundCounter = { markerSymbolId, wildSymbolId, threshold };
  }
  let reelShift: { marker: string; reels: number[] } | undefined;
  if (hasReelShift) {
    const shift = object(wire.reelShift, "marker reels");
    const marker = id(shift.marker);
    const reels = array(shift.reels, index);
    ensure(
      symbols.includes(marker),
      "The reel shift marker must be an enabled symbol.",
    );
    ensure(
      reels.length > 0 &&
        reels.every(
          (reel, i) =>
            reel < dimensions.reels && (i === 0 || reels[i - 1]! < reel),
        ),
      "Reel shift requires sorted distinct in-range reels.",
    );
    ensure(
      repeat === "none" && actions.length === 0 && roundCounter === undefined,
      "Reel shift excludes repeats and other grid actions.",
    );
    if (layout) {
      const inactive = new Set(layout.inactive.map(String));
      ensure(
        layout.heights.every((height, reel) =>
          Array.from({ length: height - 1 }, (_, i) => i + 1).every(
            (row) =>
              inactive.has(String([reel, row])) ||
              !inactive.has(String([reel, row - 1])),
          ),
        ),
        "Reel shift requires contiguous active rows from the top.",
      );
    }
    reelShift = { marker, reels };
  }
  let symbolDrops: SymbolDropsConfig | undefined;
  if (hasSymbolDrops) {
    ensure(
      repeat === "none" &&
        actions.length === 0 &&
        roundCounter === undefined &&
        reelShift === undefined,
      "Symbol drops excludes repeats, grid actions, reel shifts and round counters.",
    );
    symbolDrops = readSymbolDrops(wire.symbolDrops, symbols);
  }
  const needsRefill =
    repeat !== "none" ||
    actions.some((a) => a.kind === "mystery" || a.kind === "refill");
  let refill: [string, number][] | undefined;
  if (needsRefill) {
    ensure(hasRefill, "Grid refill weights are required.");
    refill = weighted(wire.refill, id, symbols.length, lexical);
    ensure(
      refill.every(([symbolId]) => symbols.includes(symbolId)),
      "Unknown grid refill symbol.",
    );
  } else if (hasRefill) {
    ensure(
      Array.isArray(wire.refill) && wire.refill.length === 0,
      "unused grid refill weights must be omitted when repeat is none",
    );
  }
  return {
    repeat,
    limit,
    ...(untilNoWin ? { untilNoWin: true as const } : {}),
    ...(cascadeMultipliers && { cascadeMultipliers }),
    ...(refill !== undefined && refill.length > 0 ? { refill } : {}),
    actions,
    ...(roundCounter !== undefined && { roundCounter }),
    ...(reelShift !== undefined && { reelShift }),
    ...(symbolDrops !== undefined && { symbolDrops }),
  };
}

export type GridEffectsConfigV8 = Readonly<
  ReturnType<typeof readGridEffectsV8>
>;

export function hasLockActions(config: GridEffectsConfigV8): boolean {
  return config.actions.some((action) => action.kind === "lock");
}

/** Whether any Collect action multiplies by a visible marker count. */
export function hasMarkerCollect(config: {
  readonly actions: readonly { readonly marker?: string }[];
}): boolean {
  return config.actions.some((action) => action.marker !== undefined);
}

export function hasFeatureScopedHold(config: GridEffectsConfigV8): boolean {
  return config.actions.some(
    (action) => action.kind === "hold" && action.scope === "feature",
  );
}

export function gridCascadeLimit(config: GridEffectsConfigV8): number {
  return config.repeat === "cascade" ? config.limit : 0;
}

export function canGridRemoveTriggerSymbol(
  config: GridEffectsConfigV8,
  symbolId: string,
  layout:
    | {
        readonly heights: readonly number[];
        readonly inactive: readonly (readonly [number, number])[];
      }
    | undefined,
): boolean {
  return config.actions.some((action) => {
    if (action.kind !== "collect" && action.kind !== "remove") return false;
    switch (action.select.kind) {
      case "all":
      case "random":
        return true;
      case "symbol":
        return action.select.id === symbolId;
      case "position": {
        const { column, row } = action.select;
        return (
          !layout ||
          (row < (layout.heights[column] ?? 0) &&
            !layout.inactive.some(([c, r]) => c === column && r === row))
        );
      }
    }
  });
}

export function checkGridCoinOverflow(
  config: GridEffectsConfigV8,
  activeCellCount: number,
  maxCoinMult: number,
) {
  const maxU64 = (1n << 64n) - 1n;
  for (const action of config.actions) {
    if (!action.values) continue;
    // A marker coin also scales by the marker count, at most every active cell.
    const markers = action.marker === undefined ? 1 : activeCellCount;
    for (const [value] of action.values) {
      const scaled =
        BigInt(value) *
        BigInt(activeCellCount) *
        BigInt(maxCoinMult) *
        BigInt(markers);
      ensure(scaled <= maxU64, "Coin award can exceed the exact payout limit");
    }
  }
}

export function readGridTransformation(
  input: unknown,
  dimensions: { readonly reels: number; readonly rows: number } = {
    reels: 5,
    rows: 3,
  },
) {
  const hasHeldCells =
    typeof input === "object" &&
    input !== null &&
    "heldCells" in input &&
    input.heldCells !== undefined;
  const hasLockedValues =
    typeof input === "object" &&
    input !== null &&
    "lockedValues" in input &&
    input.lockedValues !== undefined;
  const hasScale =
    typeof input === "object" &&
    input !== null &&
    (("subtotal" in input && input.subtotal !== undefined) ||
      ("markerCount" in input && input.markerCount !== undefined));
  const hasReelMoves =
    typeof input === "object" &&
    input !== null &&
    "operation" in input &&
    (input.operation === "reel-shift" || input.operation === "symbol-fall");
  const wire = object(
    input,
    `kind action operation before after positions held${hasHeldCells ? " heldCells" : ""}${hasLockedValues ? " lockedValues" : ""} drawSequences collected${hasScale ? " subtotal markerCount" : ""}${hasReelMoves ? " reelMoves" : ""}`,
  );
  const maxCells = dimensions.reels * dimensions.rows;
  const grid = (value: unknown) =>
    array(
      value,
      (column) =>
        array(
          column,
          (cell) => (cell === null ? null : id(cell)),
          dimensions.rows,
        ),
      dimensions.reels,
    );
  const cells = (value: unknown) => {
    ensure(
      Array.isArray(value) && value.length <= maxCells,
      "Too many grid positions.",
    );
    const positions = array(value, (cell) => {
      const [column, row] = array(cell, index, 2);
      return position(column, row, dimensions);
    });
    ensure(
      new Set(positions.map(String)).size === positions.length,
      "Duplicate grid position.",
    );
    return positions;
  };
  const heldCells = hasHeldCells
    ? array(wire.heldCells, (entry) => {
        const cell = object(entry, "position scope");
        const [column, row] = array(cell.position, index, 2);
        return {
          position: position(column, row, dimensions),
          scope: choice(cell.scope, holdScopes),
        };
      })
    : undefined;
  const lockedValues = hasLockedValues
    ? array(wire.lockedValues, (entry): [[number, number], bigint] => {
        ensure(
          Array.isArray(entry) && entry.length === 2,
          "Invalid locked coin value.",
        );
        const [column, row] = array(entry[0], index, 2);
        return [position(column, row, dimensions), amount(entry[1])];
      })
    : undefined;
  ensure(
    Array.isArray(wire.drawSequences) &&
      wire.drawSequences.length <= maxCells + 1,
    "Too many grid draws.",
  );
  return {
    kind: "grid-transformed" as const,
    action: id(wire.action),
    operation: choice(wire.operation, [
      ...gridActionsV8,
      ...repeats,
      "forced-grid",
      "carry-lock",
      "reel-shift",
      "symbol-leave",
      "symbol-fall",
      "symbol-convert",
    ] as const),
    before: grid(wire.before),
    after: grid(wire.after),
    positions: cells(wire.positions),
    held: cells(wire.held),
    ...(heldCells !== undefined && { heldCells }),
    ...(lockedValues !== undefined && { lockedValues }),
    drawSequences: array(wire.drawSequences, index),
    collected: amount(wire.collected),
    ...(hasReelMoves && {
      reelMoves: array(wire.reelMoves, (move): [number, number, number] => {
        const parts = array(move, index, 3);
        return [parts[0]!, parts[1]!, parts[2]!];
      }),
    }),
    ...(hasScale && {
      subtotal: amount(wire.subtotal),
      markerCount: index(wire.markerCount),
    }),
  };
}

type Ledger = ReturnType<typeof readSeededEvents>;
type Payload = Ledger["events"][number]["payload"];
type Win = Extract<
  Payload,
  { kind: "win-rules-evaluated" }
>["candidates"][number];

export function verifyGridEffects(
  { events, completion }: Ledger,
  forced = false,
) {
  ensure(
    events[1]?.payload.kind === "spin-started",
    "Missing grid effects spin.",
  );
  const cellSource = events[17]?.payload.kind === "cells-revealed";
  const start = cellSource ? 17 : 7;
  const reveal = events[start]?.payload;
  ensure(
    reveal?.kind === "cells-revealed" || reveal?.kind === "grid-revealed",
    "Missing grid effects reveal.",
  );
  const initial = events.slice(2, start);
  ensure(
    initial.every(
      ({ payload }, index) =>
        payload.kind === "drawn" &&
        (reveal.kind === "cells-revealed"
          ? payload.id === `cell-${Math.floor(index / 3)}-${index % 3}` &&
            payload.bound <= 128 * 60 &&
            initial[0]?.payload.kind === "drawn" &&
            payload.bound === initial[0].payload.bound
          : payload.id === `reel-${index}` &&
            payload.value === reveal.stops[index] &&
            payload.bound <= 4096),
    ),
    "Invalid grid effects starting draw.",
  );
  let grid: (string | null)[][] = reveal.columns;
  let held: [number, number][] = [];
  let draws: number[] = [];
  let credits: Pick<Win, "id" | "amount">[] = [];
  let evaluated = false;
  let repeats = 0;
  for (const { payload, sequence } of events.slice(start + 1, -1)) {
    if (payload.kind === "award-applied") {
      const credit = credits.shift();
      ensure(
        credit?.id === payload.id && credit.amount === payload.requested,
        "Unexpected grid credit.",
      );
      continue;
    }
    ensure(credits.length === 0, "Missing grid credit.");
    if (payload.kind === "drawn") {
      ensure(
        payload.id.startsWith(`grid-${sequence}-`),
        "Invalid grid draw ID.",
      );
      draws.push(sequence);
      continue;
    }
    if (payload.kind === "grid-transformed") {
      ensure(
        String(draws) === String(payload.drawSequences),
        "Unmatched grid draw.",
      );
      ensure(
        JSON.stringify(grid) === JSON.stringify(payload.before),
        "Grid transformation starts from a different grid.",
      );
      ensure(
        held.every(
          ([column, row]) =>
            grid[column]?.[row] === payload.after[column]?.[row] &&
            payload.held.some(([c, r]) => c === column && r === row),
        ),
        "A held cell changed.",
      );
      ensure(
        payload.operation === "hold" || held.length === payload.held.length,
        "Unexpected sticky cell.",
      );
      const changed = grid.flatMap((column, reel) =>
        column.flatMap((cell, row) =>
          cell === payload.after[reel]?.[row] ? [] : [`${reel},${row}`],
        ),
      );
      ensure(
        changed.join(";") === payload.positions.map(String).join(";"),
        "Grid change positions disagree.",
      );
      if (payload.operation === "respin" || payload.operation === "cascade") {
        ensure(
          evaluated && ++repeats <= maxGridRepeats,
          "Unexpected grid repeat.",
        );
        evaluated = false;
      } else {
        ensure(!evaluated, "Grid action followed evaluation without a repeat.");
      }
      ensure(
        payload.operation !== "forced-grid" ||
          (forced && sequence === start + 1),
        "Forced grid found in a seeded round.",
      );
      ensure(
        payload.markerCount === undefined,
        "Marker collection requires Evaluator 8.",
      );
      ensure(
        payload.collected > 0n === (payload.operation === "collect"),
        "Invalid coin collection.",
      );
      if (payload.collected > 0n)
        credits.push({
          id: `grid-${sequence}.collection`,
          amount: payload.collected,
        });
      grid = payload.after;
      held = payload.held;
      draws = [];
      continue;
    }
    ensure(
      payload.kind === "win-rules-evaluated" &&
        !evaluated &&
        draws.length === 0,
      "Unexpected grid effects event.",
    );
    ensure(
      payload.candidates.every(
        (win, index) => win.id === `grid-${sequence}.win-${index}`,
      ),
      "Invalid grid win identity.",
    );
    credits = payload.candidates.filter(
      ({ disposition }) => disposition === "accepted",
    );
    evaluated = true;
  }
  ensure(
    draws.length === 0 &&
      (completion === "hard-cap" || (evaluated && credits.length === 0)),
    "Unfinished grid effects trace.",
  );
}
