/**
 * Games with a marker-guarded Collect: their frozen grid actions, and the
 * check of one round's recorded events against those actions and draws.
 *
 * Such a game has one paid grid without features or repeats, so every draw
 * after the reveal belongs to the next recorded action, and the grid, held
 * cells and starting markers decide which actions must record an event. The
 * seed is not rerun; only Rust seeded replay checks the drawn values.
 */

import {
  CanonicalJsonError,
  compareUtf8Bytes,
  type JsonArray,
  type JsonObject,
  type JsonValue,
} from "./canonical-json.js";
import { isCellActive } from "./layout.js";
import { isValidResolutionId, parseAmountU64 } from "./parse-helpers.js";
import type {
  GridDimensions,
  GridLayout,
  MarkerGrid,
  MarkerGridAction,
  MarkerGridSelection,
  WeightedCoin,
} from "./types.js";

const MAX_COIN = 1_000_000_000_000n;
const MAX_WEIGHT = 10_000;
const MAX_COIN_VALUES = 8;
const MAX_ACTIONS = 8;
// The engine names its own grid events with these.
const RESERVED_IDS = ["cascade", "respin", "forced-grid", "carry-lock"];

// A lock needs a Reset feature, which a marker game cannot have.
const ACTION_KINDS = [
  "mystery",
  "expand",
  "hold",
  "collect",
  "remove",
  "refill",
] as const;

function invalid(what: string): never {
  throw new CanonicalJsonError(`invalid marker collect ${what}`);
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isArray(value: JsonValue | undefined): value is JsonArray {
  return Array.isArray(value);
}

function list(value: JsonValue | undefined, what: string): JsonArray {
  return isArray(value) ? value : invalid(what);
}

function text(value: JsonValue | undefined, what: string): string {
  return typeof value === "string" && value !== "" ? value : invalid(what);
}

function integer(
  value: JsonValue | undefined,
  minimum: number,
  maximum: number,
  what: string,
): number {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= minimum &&
    value <= maximum
    ? value
    : invalid(what);
}

/** Canonical settings write each field they use and no other. */
function shape(
  value: JsonValue | undefined,
  required: readonly string[],
  optional: readonly string[],
  what: string,
): JsonObject {
  if (
    !isObject(value) ||
    !required.every((key) => Object.hasOwn(value, key)) ||
    !Object.keys(value).every(
      (key) => required.includes(key) || optional.includes(key),
    )
  ) {
    return invalid(what);
  }
  return value;
}

/** Canonical weights share no common factor. */
function reduced(rows: readonly (readonly [unknown, number])[]): boolean {
  return (
    rows.reduce((divisor, [, weight]) => {
      let [a, b] = [divisor, weight];
      while (b !== 0) [a, b] = [b, a % b];
      return a;
    }, 0) === 1
  );
}

/** Whether these grid settings guard any action with a marker. */
export function hasMarkerAction(raw: JsonValue | undefined): boolean {
  if (!isObject(raw) || !isArray(raw["actions"])) return false;
  return raw["actions"].some(
    (action) => isObject(action) && Object.hasOwn(action, "marker"),
  );
}

function parseSelection(
  raw: JsonValue | undefined,
  symbols: readonly string[],
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
): MarkerGridSelection {
  const kind = isObject(raw) ? raw["kind"] : undefined;
  switch (kind) {
    case "all":
    case "random":
      shape(raw, ["kind"], [], "selection");
      return { kind };
    case "symbol": {
      const id = text(
        shape(raw, ["kind", "id"], [], "selection")["id"],
        "selection",
      );
      return symbols.includes(id) ? { kind, id } : invalid("selection");
    }
    case "position": {
      const wire = shape(raw, ["kind", "column", "row"], [], "selection");
      const last = Number.MAX_SAFE_INTEGER;
      const column = integer(wire["column"], 0, last, "selection");
      const row = integer(wire["row"], 0, last, "selection");
      return isCellActive(layout, dimensions, column, row)
        ? { kind, column, row }
        : invalid("selection");
    }
    default:
      return invalid("selection");
  }
}

/** Canonical coin values ascend by amount and never repeat one. */
function parseCoins(raw: JsonValue | undefined): readonly WeightedCoin[] {
  const rows = list(raw, "coin values");
  if (rows.length < 1 || rows.length > MAX_COIN_VALUES) {
    return invalid("coin values");
  }
  let previous = 0n;
  const coins = rows.map((row) => {
    const pair = list(row, "coin value");
    const amount = text(pair[0], "coin value");
    if (pair.length !== 2 || !/^[1-9][0-9]{0,12}$/u.test(amount)) {
      return invalid("coin value");
    }
    const coin = BigInt(amount);
    if (coin <= previous || coin > MAX_COIN) return invalid("coin value");
    previous = coin;
    return [coin, integer(pair[1], 1, MAX_WEIGHT, "coin weight")] as const;
  });
  return reduced(coins) ? coins : invalid("coin weight");
}

/** Canonical refill weights ascend by symbol and never repeat one. */
function parseRefill(
  raw: JsonValue | undefined,
  symbols: readonly string[],
): MarkerGrid["refill"] {
  let previous: string | undefined;
  const refill = list(raw, "refill weights").map((row) => {
    const pair = list(row, "refill weight");
    const symbol = text(pair[0], "refill symbol");
    if (
      pair.length !== 2 ||
      !symbols.includes(symbol) ||
      (previous !== undefined && compareUtf8Bytes(previous, symbol) >= 0)
    ) {
      return invalid("refill weight");
    }
    previous = symbol;
    return [symbol, integer(pair[1], 1, MAX_WEIGHT, "refill weight")] as const;
  });
  // An empty list has no common factor of one either.
  return reduced(refill) ? refill : invalid("refill weights");
}

/** The base mode's grid actions, when any of them has a marker. */
export function parseMarkerGrid(
  raw: JsonValue | undefined,
  symbols: readonly string[],
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
): MarkerGrid | undefined {
  if (!hasMarkerAction(raw)) return undefined;
  const wire = shape(
    raw,
    ["repeat", "limit", "actions"],
    ["refill"],
    "grid settings",
  );
  if (wire["repeat"] !== "none" || wire["limit"] !== 0) {
    return invalid("grid settings");
  }
  const refill = Object.hasOwn(wire, "refill")
    ? parseRefill(wire["refill"], symbols)
    : [];
  const items = list(wire["actions"], "actions");
  if (items.length > MAX_ACTIONS) return invalid("actions");
  const ids = new Set<string>();
  const actions = items.map((entry): MarkerGridAction => {
    const item = shape(
      entry,
      ["id", "kind", "select"],
      ["values", "marker"],
      "action",
    );
    const id = text(item["id"], "action ID");
    const kind = ACTION_KINDS.find((name) => name === item["kind"]);
    if (
      kind === undefined ||
      ids.has(id) ||
      !isValidResolutionId(id) ||
      RESERVED_IDS.includes(id)
    ) {
      return invalid("action");
    }
    ids.add(id);
    if ((kind === "collect") !== Object.hasOwn(item, "values")) {
      return invalid("coin values");
    }
    const marker = Object.hasOwn(item, "marker")
      ? text(item["marker"], "marker")
      : undefined;
    if (
      marker !== undefined &&
      (kind !== "collect" || !symbols.includes(marker))
    ) {
      return invalid("marker condition");
    }
    const select = parseSelection(item["select"], symbols, dimensions, layout);
    if (kind === "refill" && select.kind === "symbol") {
      return invalid("selection");
    }
    return {
      id,
      kind,
      select,
      values: kind === "collect" ? parseCoins(item["values"]) : undefined,
      marker,
    };
  });
  // Without repeats, only Mystery and Refill draw from refill weights.
  const draws = actions.some(
    ({ kind }) => kind === "mystery" || kind === "refill",
  );
  if (draws !== refill.length > 0) return invalid("refill weights");
  return { actions, refill };
}

function fail(what: string): never {
  throw new Error(`marker collect ${what}`);
}

type Grid = (string | null)[][];
type Cell = readonly [reel: number, row: number];

interface Draw {
  readonly sequence: number;
  readonly id: string;
  readonly bound: number;
  readonly value: number;
}

function pick<T>(
  rows: readonly (readonly [T, number])[],
  draw: Draw,
  id: string,
): T {
  const total = rows.reduce((sum, [, weight]) => sum + weight, 0);
  if (draw.id !== id || draw.bound !== total) {
    return fail("draw does not match its weight table");
  }
  let ticket = draw.value;
  for (const [choice, weight] of rows) {
    if (ticket < weight) return choice;
    ticket -= weight;
  }
  return fail("draw is outside its weight table");
}

function readGrid(raw: JsonValue | undefined): Grid {
  return list(raw, "grid").map((column) =>
    list(column, "grid column").map((symbol) =>
      symbol === null || typeof symbol === "string"
        ? symbol
        : fail("grid cell"),
    ),
  );
}

function matches(raw: JsonValue | undefined, expected: unknown): boolean {
  return JSON.stringify(raw) === JSON.stringify(expected);
}

/** Checks one round of a marker game, event by event. */
export class MarkerRoundAudit {
  private readonly cells: readonly Cell[];
  private readonly inactive: ReadonlySet<string>;
  private readonly held = new Set<string>();
  private starting: Grid | undefined;
  private grid: Grid | undefined;
  private draws: Draw[] = [];
  private nextAction = 0;
  private credit:
    { readonly id: string; readonly requested: bigint } | undefined;

  constructor(
    private readonly rules: MarkerGrid,
    dimensions: GridDimensions,
    layout: GridLayout | undefined,
  ) {
    this.cells = Array.from({ length: dimensions.reels }, (_, reel) =>
      Array.from({ length: dimensions.rows }, (_, row): Cell => [reel, row]),
    ).flat();
    this.inactive = new Set(
      this.cells
        .filter(([reel, row]) => !isCellActive(layout, dimensions, reel, row))
        .map(String),
    );
  }

  isGuarded(action: JsonValue | undefined): boolean {
    return this.rules.actions.some(
      (rule) => rule.id === action && rule.marker !== undefined,
    );
  }

  /**
   * Nothing may come between a collection and its credit, or between draws and
   * their action. Any other event after the reveal, a win award included, ends
   * the actions; `capped` is the state before this event, so an award that
   * reaches the cap excuses nothing. A round ends with its own event.
   */
  event(kind: string, capped: boolean): void {
    if (this.credit !== undefined && kind !== "award-applied") {
      fail("credit is missing");
    }
    if (
      this.draws.length > 0 &&
      kind !== "drawn" &&
      kind !== "grid-transformed"
    ) {
      fail("draws belong to no recorded action");
    }
    // A credit still pending here is the collection's own.
    if (
      capped ||
      this.credit !== undefined ||
      kind === "drawn" ||
      kind === "grid-transformed"
    ) {
      return;
    }
    if (this.grid !== undefined) {
      this.skip(this.rules.actions.length);
    } else if (kind === "award-applied" || kind === "round-completed") {
      fail("grid was never revealed");
    }
  }

  draw(sequence: number, id: string, bound: number, value: number): void {
    // Reel draws before the reveal belong to no action.
    if (this.grid !== undefined) {
      this.draws.push({ sequence, id, bound, value });
    }
  }

  reveal(payload: JsonObject): void {
    if (this.grid !== undefined) fail("grid was revealed twice");
    if (
      Object.hasOwn(payload, "heldCells") ||
      Object.hasOwn(payload, "lockedValues")
    ) {
      fail("reveal holds cells before any action");
    }
    const grid = readGrid(payload["columns"]);
    for (const cell of this.cells) {
      const [reel, row] = cell;
      if ((grid[reel]?.[row] === null) !== this.inactive.has(String(cell))) {
        fail("reveal disagrees with the layout");
      }
    }
    this.grid = grid;
    this.starting = grid;
  }

  award(id: string, requested: bigint): void {
    if (this.credit === undefined) {
      if (id.endsWith(".collection")) fail("credit has no collection");
      return;
    }
    if (this.credit.id !== id || this.credit.requested !== requested) {
      fail("credit disagrees with its collection");
    }
    this.credit = undefined;
  }

  transform(sequence: number, payload: JsonObject): void {
    const index = this.rules.actions.findIndex(
      (rule) => rule.id === payload["action"],
    );
    const rule = this.rules.actions[index];
    if (rule === undefined || index < this.nextAction) {
      return fail("action is unknown or out of order");
    }
    const before = this.grid;
    if (
      before === undefined ||
      payload["operation"] !== rule.kind ||
      !matches(payload["before"], before)
    ) {
      return fail("action does not follow the recorded grid");
    }
    this.skip(index);
    this.nextAction = index + 1;

    const draws = this.draws;
    this.draws = [];
    if (
      !matches(
        payload["drawSequences"],
        draws.map((draw) => draw.sequence),
      )
    ) {
      return fail("draw list disagrees with the recorded draws");
    }

    const markers = this.markers(rule);
    if (
      rule.marker !== undefined &&
      (markers === 0 || payload["markerCount"] !== markers)
    ) {
      return fail("count disagrees with the starting grid");
    }

    const eligible = this.cells.filter((cell) => this.selects(rule, cell));
    let selected = eligible;
    let used = 0;
    if (rule.select.kind === "random") {
      const draw = draws[used++];
      const chosen = draw === undefined ? undefined : eligible[draw.value];
      if (
        draw === undefined ||
        chosen === undefined ||
        draw.bound !== eligible.length ||
        draw.id !== `grid-${draw.sequence}-position`
      ) {
        return fail("selection draw disagrees with the eligible cells");
      }
      selected = [chosen];
    }
    if (selected.length === 0) return fail("action has no eligible cell");

    const after = before.map((column) => [...column]);
    const set = ([reel, row]: Cell, symbol: string | null) => {
      after[reel]![row] = symbol;
    };
    const cellDraw = <T>(
      [reel, row]: Cell,
      rows: readonly (readonly [T, number])[],
    ): T => {
      const draw = draws[used++];
      if (draw === undefined) return fail("draw is missing");
      return pick(rows, draw, `grid-${draw.sequence}-${reel}-${row}`);
    };
    let subtotal = 0n;
    for (const cell of selected) {
      switch (rule.kind) {
        case "mystery":
        case "refill":
          set(cell, cellDraw(cell, this.rules.refill));
          break;
        case "collect":
          subtotal += cellDraw(cell, rule.values ?? []);
          set(cell, null);
          break;
        case "remove":
          set(cell, null);
          break;
        case "hold":
          this.held.add(String(cell));
          break;
        case "expand":
          break;
      }
    }
    if (rule.kind === "expand") this.expand(before, after, selected);
    if (used !== draws.length) return fail("draws exceed the action's cells");

    // Playback prefers the scoped list, so it must say the same.
    const held = this.cells.filter((cell) => this.held.has(String(cell)));
    const scoped =
      held.length === 0
        ? !Object.hasOwn(payload, "heldCells")
        : matches(
            payload["heldCells"],
            held.map((position) => ({ position, scope: "spin" })),
          );
    if (!scoped || Object.hasOwn(payload, "lockedValues")) {
      return fail("held cells disagree with the holds");
    }

    const changed = this.cells.filter(
      ([reel, row]) => before[reel]?.[row] !== after[reel]?.[row],
    );
    if (
      !matches(payload["after"], after) ||
      !matches(payload["positions"], changed) ||
      !matches(payload["held"], held)
    ) {
      return fail("cells disagree with the action");
    }
    this.grid = after;

    const collected = subtotal * BigInt(markers);
    if (
      parseAmountU64(payload["collected"], "grid-transformed.collected") !==
        collected ||
      (rule.marker !== undefined &&
        parseAmountU64(payload["subtotal"], "grid-transformed.subtotal") !==
          subtotal)
    ) {
      return fail("amount disagrees with its coin draws");
    }
    if (rule.kind === "collect") {
      this.credit = {
        id: `grid-${sequence}.collection`,
        requested: collected,
      };
    }
  }

  /** The factor on a collection: inactive cells are null, so none counts. */
  private markers(rule: MarkerGridAction): number {
    return rule.marker === undefined
      ? 1
      : this.cells.filter(
          ([reel, row]) => this.starting?.[reel]?.[row] === rule.marker,
        ).length;
  }

  /** Actions without an event up to here must have had nothing to do. */
  private skip(until: number): void {
    for (const rule of this.rules.actions.slice(this.nextAction, until)) {
      if (
        this.markers(rule) > 0 &&
        this.cells.some((cell) => this.selects(rule, cell))
      ) {
        fail("action was left out");
      }
    }
    this.nextAction = Math.max(this.nextAction, until);
  }

  private blocked(cell: Cell): boolean {
    const key = String(cell);
    return this.inactive.has(key) || this.held.has(key);
  }

  private selects(rule: MarkerGridAction, cell: Cell): boolean {
    const [reel, row] = cell;
    const symbol = this.grid?.[reel]?.[row] ?? null;
    if (this.blocked(cell) || (symbol === null) !== (rule.kind === "refill")) {
      return false;
    }
    switch (rule.select.kind) {
      case "all":
      case "random":
        return true;
      case "symbol":
        return symbol === rule.select.id;
      case "position":
        return reel === rule.select.column && row === rule.select.row;
    }
  }

  /** Each selected reel takes the symbol of its first selected cell. */
  private expand(before: Grid, after: Grid, selected: readonly Cell[]): void {
    for (const cell of this.cells) {
      const [reel, row] = cell;
      const source = selected.find(([column]) => column === reel);
      if (source !== undefined && !this.blocked(cell)) {
        after[reel]![row] = before[reel]?.[source[1]] ?? null;
      }
    }
  }
}
