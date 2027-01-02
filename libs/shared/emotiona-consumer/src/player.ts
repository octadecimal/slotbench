/**
 * Pure, framework-agnostic round event frame projector and playback controller
 * supporting both `v1` illustrative and `v2`–`v8` seeded/feature/composed rounds.
 *
 * Matches frame projection semantics in `apps/emotiona/studio/src/round-player/frame.ts`
 * and `apps/emotiona/studio/src/export/round.tsx` with immutable per-event snapshots.
 */

import {
  parseCompactJsonArrayLine,
  type JsonArray,
  type JsonObject,
  type JsonValue,
} from "./canonical-json.js";
import { parseMaximumReturnPolicy } from "./identities.js";
import { WAGER_UNITS } from "./rational.js";
import { readReelMoves } from "./reel-shift.js";
import {
  asBoolean,
  asJsonArray,
  asJsonObject,
  asString,
  asU32,
  parseAmountU64,
  parseRoundAwardU128,
} from "./parse-helpers.js";
import type {
  GridDimensions,
  GridLayout,
  ReelMove,
  RoundMaximumReturn,
  VerifiedArchive,
} from "./types.js";

const DEFAULT_DIMENSIONS: GridDimensions = Object.freeze({
  reels: 5,
  rows: 3,
});

const DEFAULT_STEP_MS = 450;

export type GridPosition = readonly [number, number];
export type GridMatrix = readonly (readonly (string | null)[])[];
export type HoldScope = "spin" | "feature";
export type VariableScope = "round" | "feature" | "spin";

export type RoundEventKind =
  | "round-started"
  | "spin-started"
  | "drawn"
  | "grid-revealed"
  | "cells-revealed"
  | "grid-transformed"
  | "wins-evaluated"
  | "win-rules-evaluated"
  | "feature-entered"
  | "feature-exited"
  | "variable-set"
  | "award-applied"
  | "round-completed";

export type WinDisposition =
  | "accepted"
  | "duplicate"
  | "stable-tie"
  | "lower-award"
  | "exclusive"
  | "overlap"
  | "other-rule";

const VALID_EVENT_KINDS = new Set<string>([
  "round-started",
  "spin-started",
  "drawn",
  "grid-revealed",
  "cells-revealed",
  "grid-transformed",
  "wins-evaluated",
  "win-rules-evaluated",
  "feature-entered",
  "feature-exited",
  "variable-set",
  "award-applied",
  "round-completed",
]);

const VALID_WIN_DISPOSITIONS = new Set<string>([
  "accepted",
  "duplicate",
  "stable-tie",
  "lower-award",
  "exclusive",
  "overlap",
  "other-rule",
]);

const VALID_VARIABLE_SCOPES = new Set<string>(["round", "feature", "spin"]);

function parseRoundEventKind(
  raw: JsonValue | undefined,
  label: string,
): RoundEventKind {
  const kind = asString(raw, label);
  if (!VALID_EVENT_KINDS.has(kind)) {
    throw new Error(`Unknown round event kind "${kind}" at ${label}`);
  }
  return kind as RoundEventKind;
}

function parseWinDisposition(
  raw: JsonValue | undefined,
  label: string,
): WinDisposition {
  const disposition = asString(raw, label);
  if (!VALID_WIN_DISPOSITIONS.has(disposition)) {
    throw new Error(`Unknown win disposition "${disposition}" at ${label}`);
  }
  return disposition as WinDisposition;
}

function parseVariableScope(
  raw: JsonValue | undefined,
  label: string,
): VariableScope {
  const scope = asString(raw, label);
  if (!VALID_VARIABLE_SCOPES.has(scope)) {
    throw new Error(`Unknown variable scope "${scope}" at ${label}`);
  }
  return scope as VariableScope;
}

export interface HeldCell {
  readonly position: GridPosition;
  readonly scope: HoldScope;
}

export interface WinBonus {
  readonly position: GridPosition;
  readonly factor: number;
}

export interface WinRuleCandidate {
  readonly id: string;
  readonly ruleId: string;
  readonly lineId: string | null;
  readonly symbolId: string;
  readonly positions: readonly GridPosition[];
  readonly base: bigint;
  readonly bonuses: readonly WinBonus[];
  readonly multiplier: bigint;
  readonly amount: bigint;
  readonly disposition: WinDisposition;
  readonly ways: number | undefined;
}

export interface V1WinSummary {
  readonly lineId: string;
  readonly symbolId: string;
  readonly positions: readonly GridPosition[];
  readonly amount: bigint;
}

export interface GridTransformationFrame {
  readonly action: string;
  readonly operation: string;
  readonly before: GridMatrix;
  readonly after: GridMatrix;
  readonly positions: readonly GridPosition[];
  /**
   * For cascades, all non-held accepted winning positions from the preceding
   * evaluation (including cells whose refill drew the identical symbol).
   */
  readonly removedPositions: readonly GridPosition[];
  readonly held: readonly GridPosition[];
  readonly heldCells: readonly HeldCell[] | undefined;
  readonly drawSequences: readonly number[];
  readonly collected: bigint;
  /** A marker collection's coin sum before the visible marker count. */
  readonly subtotal?: bigint;
  readonly markerCount?: number;
  readonly reelMoves?: readonly ReelMove[];
}

export type VariableValue =
  | { readonly type: "counter"; readonly value: number }
  | { readonly type: "amount"; readonly value: bigint }
  | { readonly type: "flag"; readonly value: boolean }
  | { readonly type: "text"; readonly value: string };

export interface ScopedVariablesSnapshot {
  readonly round: ReadonlyMap<string, VariableValue>;
  readonly feature: ReadonlyMap<string, VariableValue> | undefined;
  readonly spin: ReadonlyMap<string, VariableValue> | undefined;
}

export interface RoundSettlementInfo {
  readonly cap: bigint | null;
  readonly maximumReturn: RoundMaximumReturn | undefined;
  readonly completionReason: "finished" | "hard-cap" | undefined;
  readonly isCapped: boolean;
  readonly rawAwardTotal: bigint;
  readonly clippedAmount: bigint;
}

export interface RoundFrame {
  readonly eventIndex: number;
  readonly totalEvents: number;
  readonly sequence: number;
  readonly kind: RoundEventKind;
  readonly title: string;
  readonly modePath: readonly string[];
  readonly delta: bigint;
  readonly runningTotal: bigint;
  readonly dimensions: GridDimensions;
  readonly layout: GridLayout | undefined;
  readonly grid: GridMatrix | undefined;
  readonly gridRevealSequence: number;
  readonly winningPositions: readonly GridPosition[];
  readonly winningCellKeys: ReadonlySet<string>;
  readonly v1Wins: readonly V1WinSummary[];
  readonly winCandidates: readonly WinRuleCandidate[];
  readonly acceptedWinCandidates: readonly WinRuleCandidate[];
  readonly transformation: GridTransformationFrame | undefined;
  readonly held: readonly GridPosition[];
  readonly heldCells: readonly HeldCell[];
  readonly spinHeld: ReadonlySet<string>;
  readonly featureHeld: ReadonlySet<string>;
  readonly lockedValues: ReadonlyMap<string, bigint>;
  readonly collected: bigint;
  readonly variables: ScopedVariablesSnapshot;
  readonly settlement: RoundSettlementInfo;
  readonly rawEvent: JsonObject;
}

export interface ClassicLinesDefinition {
  readonly lines: readonly {
    readonly id: string;
    readonly rows: readonly number[];
  }[];
  readonly awards: readonly {
    readonly symbolId: string;
    readonly count: number;
    readonly amount: bigint;
  }[];
}

export interface ProjectRoundOptions {
  readonly dimensions?: GridDimensions;
  readonly layout?: GridLayout | undefined;
  readonly classicDefinition?: ClassicLinesDefinition | undefined;
}

export interface PlayerScheduler {
  readonly setTimeout: (callback: () => void, delayMs: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
}

export interface RoundPlayerOptions {
  /** Base delay in milliseconds between events at 1x speed (default: 450). */
  readonly baseStepMs?: number;
  /** Optional per-step delay calculator in milliseconds at 1x speed. */
  readonly stepDelayMs?: (frame: RoundFrame, nextFrame: RoundFrame) => number;
  /** Initial playback speed multiplier (default: 1). */
  readonly speed?: number;
  /** Initial frame index (default: 0). */
  readonly initialIndex?: number;
  /** Whether playback loops back to frame 0 after reaching the end (default: false). */
  readonly loop?: boolean;
  /** Custom timer scheduler for deterministic headless tests or custom runtimes. */
  readonly scheduler?: PlayerScheduler;
}

export interface RoundPlayerState {
  readonly index: number;
  readonly totalFrames: number;
  readonly frame: RoundFrame;
  readonly frames: readonly RoundFrame[];
  readonly playing: boolean;
  readonly speed: number;
  readonly atStart: boolean;
  readonly atEnd: boolean;
  readonly disposed: boolean;
}

export type RoundPlayerListener = (state: RoundPlayerState) => void;

/**
 * Return the ordered list of symbol IDs declared by a verified archive.
 */
export function getArchiveSymbols(archive: VerifiedArchive): readonly string[] {
  if (archive.kind === "v1-illustrative") {
    return archive.snapshot.definition.symbols;
  }
  return archive.math.symbols;
}

/**
 * Return the optional game-wide staggered/masked grid layout from a verified archive.
 */
export function getArchiveLayout(
  archive: VerifiedArchive,
): GridLayout | undefined {
  if (archive.kind === "v1-illustrative") {
    return undefined;
  }
  return archive.math.layout;
}

/**
 * Return the grid dimensions (`reels × rows`) declared by a verified archive.
 */
export function getArchiveDimensions(archive: VerifiedArchive): GridDimensions {
  if (archive.kind === "v1-illustrative") {
    return DEFAULT_DIMENSIONS;
  }
  return archive.math.dimensions;
}

/**
 * Return the round wager in micro-units declared by a verified archive (`1_000_000n` for standard 1×).
 */
export function getArchiveWager(archive: VerifiedArchive): bigint {
  if (archive.kind === "v1-illustrative") {
    return WAGER_UNITS;
  }
  return archive.wager;
}

function posKey(reel: number, row: number): string {
  return `${reel},${row}`;
}

function parsePosKey(key: string): GridPosition {
  const comma = key.indexOf(",");
  return [Number(key.slice(0, comma)), Number(key.slice(comma + 1))];
}

function parsePosition(
  raw: JsonValue | undefined,
  label: string,
): GridPosition {
  const pair = asJsonArray(raw, label);
  if (pair.length !== 2) {
    throw new Error(`Invalid grid position at ${label}`);
  }
  return [asU32(pair[0], `${label}[0]`), asU32(pair[1], `${label}[1]`)];
}

function parseGridMatrix(
  raw: JsonValue | undefined,
  label: string,
): GridMatrix {
  const cols = asJsonArray(raw, label);
  return cols.map((colRaw, reel) => {
    const col = asJsonArray(colRaw, `${label}[${reel}]`);
    return col.map((cellRaw, row) => {
      if (cellRaw === null) {
        return null;
      }
      return asString(cellRaw, `${label}[${reel}][${row}]`);
    });
  });
}

function parseHeldCellsList(
  raw: JsonValue | undefined,
  label: string,
): readonly HeldCell[] {
  const arr = asJsonArray(raw, label);
  return arr.map((item, idx) => {
    const obj = asJsonObject(item, `${label}[${idx}]`);
    const position = parsePosition(
      obj["position"],
      `${label}[${idx}].position`,
    );
    const scope = asString(obj["scope"], `${label}[${idx}].scope`);
    if (scope !== "spin" && scope !== "feature") {
      throw new Error(`Invalid held cell scope at ${label}[${idx}]`);
    }
    return { position, scope };
  });
}

function parseLockedValuesList(
  raw: JsonValue | undefined,
  label: string,
): readonly (readonly [GridPosition, bigint])[] {
  const arr = asJsonArray(raw, label);
  return arr.map((item, idx) => {
    const pair = asJsonArray(item, `${label}[${idx}]`);
    if (pair.length !== 2) {
      throw new Error(`Invalid lockedValues entry at ${label}[${idx}]`);
    }
    const position = parsePosition(pair[0], `${label}[${idx}][0]`);
    const amount = parseAmountU64(pair[1], `${label}[${idx}][1]`);
    return [position, amount] as const;
  });
}

function parseVariableValue(
  raw: JsonValue | undefined,
  label: string,
): VariableValue {
  const obj = asJsonObject(raw, label);
  const type = asString(obj["type"], `${label}.type`);
  switch (type) {
    case "counter":
      return { type, value: asU32(obj["value"], `${label}.value`) };
    case "amount":
      return { type, value: parseAmountU64(obj["value"], `${label}.value`) };
    case "flag":
      return { type, value: asBoolean(obj["value"], `${label}.value`) };
    case "text":
      return { type, value: asString(obj["value"], `${label}.value`) };
    default:
      throw new Error(`Unknown variable type: ${type}`);
  }
}

function parseV1Wins(raw: JsonValue | undefined): readonly V1WinSummary[] {
  const arr = asJsonArray(raw, "wins-evaluated.wins");
  return arr.map((item, idx) => {
    const obj = asJsonObject(item, `wins[${idx}]`);
    const positionsArr = asJsonArray(
      obj["positions"],
      `wins[${idx}].positions`,
    );
    return {
      lineId: asString(obj["lineId"], `wins[${idx}].lineId`),
      symbolId: asString(obj["symbolId"], `wins[${idx}].symbolId`),
      positions: positionsArr.map((p, pi) =>
        parsePosition(p, `wins[${idx}].positions[${pi}]`),
      ),
      amount: parseAmountU64(obj["amount"], `wins[${idx}].amount`),
    };
  });
}

function parseWinCandidates(
  raw: JsonValue | undefined,
): readonly WinRuleCandidate[] {
  const arr = asJsonArray(raw, "win-rules-evaluated.candidates");
  return arr.map((item, idx) => {
    const obj = asJsonObject(item, `candidates[${idx}]`);
    const lineIdRaw = obj["lineId"];
    const lineId =
      lineIdRaw === null
        ? null
        : asString(lineIdRaw, `candidates[${idx}].lineId`);
    const positionsArr = asJsonArray(
      obj["positions"],
      `candidates[${idx}].positions`,
    );
    const bonusesArr = asJsonArray(
      obj["bonuses"],
      `candidates[${idx}].bonuses`,
    );
    const ways =
      Object.hasOwn(obj, "ways") && obj["ways"] !== undefined
        ? asU32(obj["ways"], `candidates[${idx}].ways`)
        : undefined;
    return {
      id: asString(obj["id"], `candidates[${idx}].id`),
      ruleId: asString(obj["ruleId"], `candidates[${idx}].ruleId`),
      lineId,
      symbolId: asString(obj["symbolId"], `candidates[${idx}].symbolId`),
      positions: positionsArr.map((p, pi) =>
        parsePosition(p, `candidates[${idx}].positions[${pi}]`),
      ),
      base: parseAmountU64(obj["base"], `candidates[${idx}].base`),
      bonuses: bonusesArr.map((b, bi) => {
        const bObj = asJsonObject(b, `candidates[${idx}].bonuses[${bi}]`);
        return {
          position: parsePosition(
            bObj["position"],
            `candidates[${idx}].bonuses[${bi}].position`,
          ),
          factor: asU32(
            bObj["factor"],
            `candidates[${idx}].bonuses[${bi}].factor`,
          ),
        };
      }),
      multiplier: parseAmountU64(
        obj["multiplier"],
        `candidates[${idx}].multiplier`,
      ),
      amount: parseAmountU64(obj["amount"], `candidates[${idx}].amount`),
      disposition: parseWinDisposition(
        obj["disposition"],
        `candidates[${idx}].disposition`,
      ),
      ways,
    };
  });
}

function parseDimensionsObject(
  raw: JsonValue | undefined,
  label: string,
): GridDimensions {
  const obj = asJsonObject(raw, label);
  const reels = asU32(obj["reels"], `${label}.reels`);
  const rows = asU32(obj["rows"], `${label}.rows`);
  if (reels < 1 || reels > 8 || rows < 1 || rows > 8 || reels * rows > 64) {
    throw new Error(`Invalid grid dimensions (${reels}x${rows}) at ${label}`);
  }
  return { reels, rows };
}

function parseRoundMaximumReturnField(
  round: JsonObject,
): RoundMaximumReturn | undefined {
  if (
    !Object.hasOwn(round, "maximumReturn") ||
    round["maximumReturn"] === undefined
  ) {
    return undefined;
  }
  const mrObj = asJsonObject(round["maximumReturn"], "round.maximumReturn");
  return {
    policy: parseMaximumReturnPolicy(mrObj["policy"]),
    rawAward: parseRoundAwardU128(
      mrObj["rawAward"],
      "round.maximumReturn.rawAward",
    ),
    creditedAward: parseRoundAwardU128(
      mrObj["creditedAward"],
      "round.maximumReturn.creditedAward",
    ),
    poolEligible: asBoolean(
      mrObj["poolEligible"],
      "round.maximumReturn.poolEligible",
    ),
  };
}

function parseRoundCap(round: JsonObject): bigint | null {
  if (!Object.hasOwn(round, "rules") || round["rules"] === undefined) {
    return null;
  }
  const rulesObj = asJsonObject(round["rules"], "round.rules");
  if (rulesObj["cap"] === null || rulesObj["cap"] === undefined) {
    return null;
  }
  return parseAmountU64(rulesObj["cap"], "round.rules.cap");
}

function extractClassicLinesDefinition(
  archive: VerifiedArchive,
): ClassicLinesDefinition | undefined {
  if (archive.kind === "v1-illustrative") {
    return {
      lines: archive.snapshot.definition.lines,
      awards: archive.snapshot.definition.awards,
    };
  }
  if (
    archive.math.evaluatorVersion !== 1 &&
    archive.math.evaluatorVersion !== 3
  ) {
    return undefined;
  }
  const defFile = archive.files.find((f) => f.path === "definition.json");
  if (defFile === undefined) {
    return undefined;
  }
  try {
    const { value: rootArr } = parseCompactJsonArrayLine(defFile.rawBytes);
    const inner =
      rootArr[0] === "emotiona-maximum-return-math"
        ? asJsonArray(rootArr[1], "definition.inner")
        : rootArr;
    if (inner[0] !== "emotiona-lines-math" || inner.length !== 10) {
      return undefined;
    }
    const linesArr = asJsonArray(inner[8], "definition.lines");
    const awardsArr = asJsonArray(inner[9], "definition.awards");
    const lines = linesArr.map((item, idx) => {
      const pair = asJsonArray(item, `lines[${idx}]`);
      const id = asString(pair[0], `lines[${idx}][0]`);
      const rowsArr = asJsonArray(pair[1], `lines[${idx}][1]`);
      const rows = rowsArr.map((r, ri) => asU32(r, `lines[${idx}][1][${ri}]`));
      return { id, rows };
    });
    const awards = awardsArr.map((item, idx) => {
      const tuple = asJsonArray(item, `awards[${idx}]`);
      return {
        symbolId: asString(tuple[0], `awards[${idx}][0]`),
        count: asU32(tuple[1], `awards[${idx}][1]`),
        amount: parseAmountU64(tuple[2], `awards[${idx}][2]`),
      };
    });
    return { lines, awards };
  } catch {
    return undefined;
  }
}

function classicLinePositions(
  definition: ClassicLinesDefinition | undefined,
  grid: GridMatrix,
  lineId: string,
  amount: bigint,
): readonly GridPosition[] {
  if (definition === undefined) {
    return [];
  }
  const line = definition.lines.find((entry) => entry.id === lineId);
  if (line === undefined || line.rows.length !== grid.length) {
    return [];
  }
  const firstRow = line.rows[0];
  if (firstRow === undefined) {
    return [];
  }
  const symbol = grid[0]?.[firstRow];
  if (symbol === null || symbol === undefined) {
    return [];
  }
  let matchLen = 0;
  for (let reel = 0; reel < line.rows.length; reel += 1) {
    const row = line.rows[reel]!;
    if (grid[reel]?.[row] !== symbol) {
      break;
    }
    matchLen += 1;
  }
  let count = 0;
  for (const award of definition.awards) {
    if (
      award.symbolId === symbol &&
      award.count <= matchLen &&
      award.amount === amount &&
      award.count > count
    ) {
      count = award.count;
    }
  }
  const positions: GridPosition[] = [];
  for (let reel = 0; reel < count; reel += 1) {
    positions.push([reel, line.rows[reel]!]);
  }
  return positions;
}

function deduplicatePositions(positions: readonly GridPosition[]): {
  readonly positions: readonly GridPosition[];
  readonly keys: ReadonlySet<string>;
} {
  const keys = new Set<string>();
  const unique: GridPosition[] = [];
  for (const [reel, row] of positions) {
    const key = posKey(reel, row);
    if (!keys.has(key)) {
      keys.add(key);
      unique.push([reel, row]);
    }
  }
  return { positions: unique, keys };
}

/** Every changed cell of a conversion holds the one destination symbol. */
function convertTitle(payload: JsonObject): string {
  const [position] = asJsonArray(payload["positions"], "positions");
  const [reel, row] = asJsonArray(position, "position");
  const column = asJsonArray(payload["after"], "after")[asU32(reel, "reel")];
  const symbol = asJsonArray(column, "after reel")[asU32(row, "row")];
  return `Convert symbols to ${asString(symbol, "converted symbol")}`;
}

function formatEventTitle(
  kind: RoundEventKind,
  payload: JsonObject,
  v1WinsCount: number,
): string {
  switch (kind) {
    case "round-started":
      return "Round starts";
    case "spin-started":
      return "Spin starts";
    case "grid-revealed":
    case "cells-revealed":
      return "Grid revealed";
    case "grid-transformed": {
      const action = asString(payload["action"], "grid-transformed.action");
      const operation = asString(
        payload["operation"],
        "grid-transformed.operation",
      );
      if (operation === "reel-shift") {
        const reels = readReelMoves(payload["reelMoves"]).map(
          ([reel]) => reel + 1,
        );
        return `Shift reels ${reels.join(", ")} down`;
      }
      if (operation === "symbol-leave") {
        const count = asU32(
          payload["markerCount"],
          "grid-transformed.markerCount",
        );
        return `Value symbols leave · ×${count} ${count === 1 ? "collector" : "collectors"}`;
      }
      if (operation === "symbol-fall") return "Symbols fall";
      if (operation === "symbol-convert") return convertTitle(payload);
      if (Object.hasOwn(payload, "markerCount")) {
        const count = asU32(
          payload["markerCount"],
          "grid-transformed.markerCount",
        );
        return `Collect ×${count} visible ${count === 1 ? "marker" : "markers"}`;
      }
      return `Grid action · ${operation}${action === operation ? "" : ` · ${action}`}`;
    }
    case "drawn":
      return `Draw · ${asString(payload["id"], "drawn.id")}`;
    case "variable-set": {
      const id = asString(payload["id"], "variable-set.id");
      if (id === "cascade-multiplier") {
        const step = parseVariableValue(payload["value"], "variable-set.value");
        if (step.type === "counter") {
          return `Cascade multiplier ×${step.value}`;
        }
      }
      return `State change · ${id}`;
    }
    case "win-rules-evaluated":
      return "Win Rules evaluated";
    case "wins-evaluated":
      return v1WinsCount > 0 ? "Accepted wins" : "No accepted wins";
    case "award-applied": {
      const label = Object.hasOwn(payload, "id")
        ? asString(payload["id"], "award-applied.id")
        : asString(payload["lineId"], "award-applied.lineId");
      return `Award · ${label}`;
    }
    case "feature-entered":
      return "Feature entered";
    case "feature-exited":
      return "Feature exited";
    case "round-completed":
      return payload["reason"] === "hard-cap"
        ? "Round complete · Hard cap"
        : "Round complete";
    default: {
      const exhaustive: never = kind;
      throw new Error(`Unknown round event kind: ${String(exhaustive)}`);
    }
  }
}

function cloneGrid(grid: GridMatrix): GridMatrix {
  return grid.map((col) => [...col]);
}

function buildHeldSnapshot(
  spinHeld: ReadonlySet<string>,
  featureHeld: ReadonlySet<string>,
): {
  readonly held: readonly GridPosition[];
  readonly heldCells: readonly HeldCell[];
  readonly spinHeldSnapshot: ReadonlySet<string>;
  readonly featureHeldSnapshot: ReadonlySet<string>;
} {
  const spinHeldSnapshot = new Set(spinHeld);
  const featureHeldSnapshot = new Set(featureHeld);
  const heldCells: HeldCell[] = [];
  const unionKeys = new Set<string>();
  const held: GridPosition[] = [];

  for (const key of spinHeldSnapshot) {
    const pos = parsePosKey(key);
    heldCells.push({ position: pos, scope: "spin" });
    if (!unionKeys.has(key)) {
      unionKeys.add(key);
      held.push(pos);
    }
  }
  for (const key of featureHeldSnapshot) {
    const pos = parsePosKey(key);
    heldCells.push({ position: pos, scope: "feature" });
    if (!unionKeys.has(key)) {
      unionKeys.add(key);
      held.push(pos);
    }
  }

  return {
    held,
    heldCells,
    spinHeldSnapshot,
    featureHeldSnapshot,
  };
}

/**
 * Project a raw verified round object (`v1` or `v2`–`v8`) into an immutable
 * array of `RoundFrame` snapshots, one per event in the round ledger.
 */
/** The awards a round credits, for rounds whose value symbols left. */
function symbolDropCredits(events: JsonArray) {
  const creditedIds = new Set<string>();
  let hasDrops = false;
  for (const event of events) {
    const payload = asJsonObject(
      asJsonObject(event, "round event")["payload"],
      "round event payload",
    );
    if (payload["operation"] === "symbol-leave") hasDrops = true;
    const id = payload["id"];
    if (payload["kind"] === "award-applied" && typeof id === "string") {
      creditedIds.add(id);
    }
  }
  return { creditedIds, hasDrops };
}

export function projectRawRoundTimeline(
  round: JsonObject,
  options?: ProjectRoundOptions,
): readonly RoundFrame[] {
  const eventsArr = asJsonArray(round["events"], "round.events");
  if (eventsArr.length === 0) {
    throw new RangeError("Round contains no events to project");
  }

  // Resolve grid dimensions: explicit round.dimensions > round-started.dimensions > options.dimensions > 5x3
  let dimensions: GridDimensions = options?.dimensions ?? DEFAULT_DIMENSIONS;
  if (Object.hasOwn(round, "dimensions") && round["dimensions"] !== undefined) {
    dimensions = parseDimensionsObject(round["dimensions"], "round.dimensions");
  } else {
    const firstEv = asJsonObject(eventsArr[0], "round.events[0]");
    const firstPayload = asJsonObject(
      firstEv["payload"],
      "round.events[0].payload",
    );
    if (
      Object.hasOwn(firstPayload, "dimensions") &&
      firstPayload["dimensions"] !== undefined
    ) {
      dimensions = parseDimensionsObject(
        firstPayload["dimensions"],
        "round.events[0].payload.dimensions",
      );
    }
  }

  const layout = options?.layout;
  const classicDef = options?.classicDefinition;
  const cap = parseRoundCap(round);
  const { creditedIds, hasDrops } = symbolDropCredits(eventsArr);
  const maximumReturn = parseRoundMaximumReturnField(round);
  const creditCap =
    maximumReturn === undefined ||
    maximumReturn.policy.kind === "capped-continuation"
      ? cap
      : null;

  // Mutable accumulator state cloned into immutable snapshots per event.
  let currentGrid: GridMatrix | undefined;
  let gridRevealSequence = -1;
  let currentV1Wins: readonly V1WinSummary[] = [];
  let currentWinCandidates: readonly WinRuleCandidate[] = [];
  let lastTransform: GridTransformationFrame | undefined;

  const spinHeld = new Set<string>();
  const featureHeld = new Set<string>();
  const lockedValues = new Map<string, bigint>();
  const featureEntrySeqs: number[] = [];

  const roundVars = new Map<string, VariableValue>();
  const featureVarsStack: Map<string, VariableValue>[] = [];
  let spinVars: Map<string, VariableValue> | undefined;

  let rawAwardTotal = 0n;
  let completionReason: "finished" | "hard-cap" | undefined;

  const frames: RoundFrame[] = [];
  const totalEvents = eventsArr.length;

  for (let idx = 0; idx < totalEvents; idx += 1) {
    const rawEvent = asJsonObject(eventsArr[idx], `round.events[${idx}]`);
    const sequence = asU32(
      rawEvent["sequence"],
      `round.events[${idx}].sequence`,
    );
    const modePathArr = asJsonArray(
      rawEvent["modePath"],
      `round.events[${idx}].modePath`,
    );
    const modePath = modePathArr.map((m, mi) =>
      asString(m, `round.events[${idx}].modePath[${mi}]`),
    );
    const delta = parseAmountU64(
      rawEvent["delta"],
      `round.events[${idx}].delta`,
    );
    const runningTotal = parseRoundAwardU128(
      rawEvent["runningTotal"],
      `round.events[${idx}].runningTotal`,
    );
    const payload = asJsonObject(
      rawEvent["payload"],
      `round.events[${idx}].payload`,
    );
    const kind = parseRoundEventKind(
      payload["kind"],
      `round.events[${idx}].payload.kind`,
    );

    let frameTransformation: GridTransformationFrame | undefined;
    let frameCollected = 0n;
    let shouldPopFeatureAfterFrame = false;

    switch (kind) {
      case "round-started":
        break;
      case "spin-started":
        currentGrid = undefined;
        gridRevealSequence = -1;
        currentV1Wins = [];
        currentWinCandidates = [];
        lastTransform = undefined;
        spinHeld.clear();
        spinVars = new Map();
        break;
      case "drawn":
        break;
      case "grid-revealed":
      case "cells-revealed": {
        currentGrid = parseGridMatrix(payload["columns"], `${kind}.columns`);
        gridRevealSequence = sequence;
        currentV1Wins = [];
        currentWinCandidates = [];
        lastTransform = undefined;
        spinHeld.clear();
        if (
          Object.hasOwn(payload, "heldCells") &&
          payload["heldCells"] !== undefined
        ) {
          featureHeld.clear();
          const parsed = parseHeldCellsList(
            payload["heldCells"],
            `${kind}.heldCells`,
          );
          for (const cell of parsed) {
            const key = posKey(cell.position[0], cell.position[1]);
            if (cell.scope === "feature") {
              featureHeld.add(key);
            } else {
              spinHeld.add(key);
            }
          }
        }
        if (
          Object.hasOwn(payload, "lockedValues") &&
          payload["lockedValues"] !== undefined
        ) {
          lockedValues.clear();
          const parsed = parseLockedValuesList(
            payload["lockedValues"],
            `${kind}.lockedValues`,
          );
          for (const [position, amount] of parsed) {
            lockedValues.set(posKey(position[0], position[1]), amount);
          }
        }
        break;
      }
      case "grid-transformed": {
        const before = parseGridMatrix(
          payload["before"],
          "grid-transformed.before",
        );
        const after = parseGridMatrix(
          payload["after"],
          "grid-transformed.after",
        );
        const positions = asJsonArray(
          payload["positions"],
          "grid-transformed.positions",
        ).map((p, pi) => parsePosition(p, `grid-transformed.positions[${pi}]`));
        const heldList = asJsonArray(
          payload["held"],
          "grid-transformed.held",
        ).map((p, pi) => parsePosition(p, `grid-transformed.held[${pi}]`));
        const drawSequences = asJsonArray(
          payload["drawSequences"],
          "grid-transformed.drawSequences",
        ).map((s, si) => asU32(s, `grid-transformed.drawSequences[${si}]`));
        const collected = parseAmountU64(
          payload["collected"],
          "grid-transformed.collected",
        );
        const heldCells =
          Object.hasOwn(payload, "heldCells") &&
          payload["heldCells"] !== undefined
            ? parseHeldCellsList(
                payload["heldCells"],
                "grid-transformed.heldCells",
              )
            : undefined;

        const operation = asString(
          payload["operation"],
          "grid-transformed.operation",
        );
        const heldKeySet = new Set<string>(
          heldCells !== undefined
            ? heldCells.map((cell) =>
                posKey(cell.position[0], cell.position[1]),
              )
            : heldList.map((pos) => posKey(pos[0], pos[1])),
        );
        const removedPositions: GridPosition[] =
          operation === "cascade"
            ? deduplicatePositions(
                currentWinCandidates
                  .filter((c) => c.disposition === "accepted")
                  .flatMap((c) => c.positions)
                  .filter((pos) => !heldKeySet.has(posKey(pos[0], pos[1]))),
              )
                .positions.slice()
                .sort((a, b) => a[0] - b[0] || a[1] - b[1])
            : operation === "symbol-leave"
              ? positions
              : [];

        currentGrid = after;
        gridRevealSequence = sequence;
        currentWinCandidates = [];

        if (heldCells !== undefined) {
          spinHeld.clear();
          featureHeld.clear();
          for (const cell of heldCells) {
            const key = posKey(cell.position[0], cell.position[1]);
            if (cell.scope === "feature") {
              featureHeld.add(key);
            } else {
              spinHeld.add(key);
            }
          }
        } else {
          spinHeld.clear();
          for (const pos of heldList) {
            spinHeld.add(posKey(pos[0], pos[1]));
          }
        }

        if (
          Object.hasOwn(payload, "lockedValues") &&
          payload["lockedValues"] !== undefined
        ) {
          lockedValues.clear();
          const parsed = parseLockedValuesList(
            payload["lockedValues"],
            "grid-transformed.lockedValues",
          );
          for (const [position, amount] of parsed) {
            lockedValues.set(posKey(position[0], position[1]), amount);
          }
        }

        frameTransformation = {
          action: asString(payload["action"], "grid-transformed.action"),
          operation,
          before: cloneGrid(before),
          after: cloneGrid(after),
          positions,
          removedPositions,
          held: heldList,
          heldCells,
          drawSequences,
          collected,
          ...((operation === "reel-shift" || operation === "symbol-fall") && {
            reelMoves: readReelMoves(payload["reelMoves"]),
          }),
          ...(Object.hasOwn(payload, "markerCount") && {
            subtotal: parseAmountU64(
              payload["subtotal"],
              "grid-transformed.subtotal",
            ),
            markerCount: asU32(
              payload["markerCount"],
              "grid-transformed.markerCount",
            ),
          }),
        };
        lastTransform = frameTransformation;
        frameCollected = collected;
        break;
      }
      case "wins-evaluated":
        currentV1Wins = parseV1Wins(payload["wins"]);
        break;
      case "win-rules-evaluated":
        currentWinCandidates = parseWinCandidates(payload["candidates"]);
        break;
      case "feature-entered":
        currentGrid = undefined;
        gridRevealSequence = -1;
        currentV1Wins = [];
        currentWinCandidates = [];
        lastTransform = undefined;
        featureEntrySeqs.push(sequence);
        featureVarsStack.push(new Map());
        spinVars = undefined;
        spinHeld.clear();
        featureHeld.clear();
        lockedValues.clear();
        break;
      case "feature-exited":
        currentGrid = undefined;
        gridRevealSequence = -1;
        currentV1Wins = [];
        currentWinCandidates = [];
        lastTransform = undefined;
        spinHeld.clear();
        featureHeld.clear();
        lockedValues.clear();
        // Departing scope remains visible on the feature-exited frame itself,
        // matching `apps/emotiona/studio/src/round-player/frame.ts`, then pops after emission.
        shouldPopFeatureAfterFrame = true;
        break;
      case "variable-set": {
        const scope = parseVariableScope(
          payload["scope"],
          "variable-set.scope",
        );
        const varId = asString(payload["id"], "variable-set.id");
        const val = parseVariableValue(payload["value"], "variable-set.value");
        if (scope === "round") {
          roundVars.set(varId, val);
        } else if (scope === "feature") {
          const activeFeature = featureVarsStack[featureVarsStack.length - 1];
          if (activeFeature !== undefined) {
            activeFeature.set(varId, val);
          }
        } else if (scope === "spin") {
          if (spinVars !== undefined) {
            spinVars.set(varId, val);
          }
        }
        break;
      }
      case "award-applied": {
        if (Object.hasOwn(payload, "requested")) {
          rawAwardTotal += parseAmountU64(
            payload["requested"],
            "award-applied.requested",
          );
        } else {
          rawAwardTotal += delta;
        }
        break;
      }
      case "round-completed": {
        const rawReason = payload["reason"];
        completionReason = rawReason === "hard-cap" ? "hard-cap" : "finished";
        break;
      }
      default: {
        const exhaustive: never = kind;
        throw new Error(`Unknown round event kind: ${String(exhaustive)}`);
      }
    }

    // Compute active winning highlights for this event frame.
    const acceptedCandidates = currentWinCandidates.filter(
      (c) => c.disposition === "accepted",
    );
    let rawHighlightPositions: GridPosition[] = [];

    if (kind === "wins-evaluated") {
      for (const win of currentV1Wins) {
        for (const pos of win.positions) {
          rawHighlightPositions.push(pos);
        }
      }
    } else if (kind === "win-rules-evaluated") {
      // A line whose trio was already paid in full receives nothing again.
      for (const candidate of acceptedCandidates.filter(
        (win) => !hasDrops || creditedIds.has(win.id),
      )) {
        for (const pos of candidate.positions) {
          rawHighlightPositions.push(pos);
        }
      }
    } else if (kind === "award-applied") {
      if (Object.hasOwn(payload, "lineId")) {
        const lineId = asString(payload["lineId"], "award-applied.lineId");
        for (const win of currentV1Wins) {
          if (win.lineId === lineId) {
            for (const pos of win.positions) {
              rawHighlightPositions.push(pos);
            }
          }
        }
      } else if (Object.hasOwn(payload, "id")) {
        const awardId = asString(payload["id"], "award-applied.id");
        const matchedRuleWins = currentWinCandidates.filter(
          (c) => c.id === awardId,
        );
        if (matchedRuleWins.length > 0) {
          for (const candidate of matchedRuleWins) {
            for (const pos of candidate.positions) {
              rawHighlightPositions.push(pos);
            }
          }
        } else if (
          lastTransform !== undefined &&
          lastTransform.collected > 0n &&
          awardId === `grid-${gridRevealSequence}.collection`
        ) {
          rawHighlightPositions = [...lastTransform.positions];
        } else {
          let resolvedSpecial = false;
          const entrySeq = featureEntrySeqs[featureEntrySeqs.length - 1];
          if (entrySeq !== undefined) {
            if (awardId === `feat-${entrySeq}-full-grid`) {
              rawHighlightPositions = [...lockedValues.keys()].map(parsePosKey);
              resolvedSpecial = true;
            } else {
              const lockPrefix = `feat-${entrySeq}-lock-`;
              if (awardId.startsWith(lockPrefix)) {
                const parts = awardId.slice(lockPrefix.length).split("-");
                if (parts.length === 2) {
                  const reel = Number(parts[0]);
                  const row = Number(parts[1]);
                  if (Number.isInteger(reel) && Number.isInteger(row)) {
                    rawHighlightPositions = [[reel, row]];
                    resolvedSpecial = true;
                  }
                }
              }
            }
          }
          if (!resolvedSpecial && currentGrid !== undefined) {
            const requested = parseAmountU64(
              payload["requested"],
              "award-applied.requested",
            );
            rawHighlightPositions = [
              ...classicLinePositions(
                classicDef,
                currentGrid,
                awardId,
                requested,
              ),
            ];
          }
        }
      }
    }

    const { positions: winningPositions, keys: winningCellKeys } =
      deduplicatePositions(rawHighlightPositions);

    const { held, heldCells, spinHeldSnapshot, featureHeldSnapshot } =
      buildHeldSnapshot(spinHeld, featureHeld);

    const activeFeatureVars = featureVarsStack[featureVarsStack.length - 1];
    const variablesSnapshot: ScopedVariablesSnapshot = {
      round: new Map(roundVars),
      feature:
        activeFeatureVars !== undefined
          ? new Map(activeFeatureVars)
          : undefined,
      spin: spinVars !== undefined ? new Map(spinVars) : undefined,
    };

    const clippedAmount =
      rawAwardTotal > runningTotal ? rawAwardTotal - runningTotal : 0n;
    const isCapped =
      completionReason === "hard-cap" ||
      clippedAmount > 0n ||
      (maximumReturn !== undefined &&
        maximumReturn.rawAward > maximumReturn.creditedAward &&
        kind === "round-completed") ||
      (creditCap !== null && runningTotal >= creditCap);

    frames.push({
      eventIndex: idx,
      totalEvents,
      sequence,
      kind,
      title: formatEventTitle(kind, payload, currentV1Wins.length),
      modePath,
      delta,
      runningTotal,
      dimensions: { ...dimensions },
      layout,
      grid: currentGrid !== undefined ? cloneGrid(currentGrid) : undefined,
      gridRevealSequence,
      winningPositions,
      winningCellKeys,
      v1Wins: [...currentV1Wins],
      winCandidates: [...currentWinCandidates],
      acceptedWinCandidates: acceptedCandidates,
      transformation: frameTransformation,
      held,
      heldCells,
      spinHeld: spinHeldSnapshot,
      featureHeld: featureHeldSnapshot,
      lockedValues: new Map(lockedValues),
      collected: frameCollected,
      variables: variablesSnapshot,
      settlement: {
        cap,
        maximumReturn,
        completionReason,
        isCapped,
        rawAwardTotal,
        clippedAmount,
      },
      rawEvent,
    });

    if (shouldPopFeatureAfterFrame) {
      featureVarsStack.pop();
      featureEntrySeqs.pop();
      spinVars = undefined;
    }
  }

  return frames;
}

function resolveRoundObject(
  archive: VerifiedArchive,
  roundOrIndex: number | JsonObject,
): JsonObject {
  if (typeof roundOrIndex === "number") {
    if (
      !Number.isInteger(roundOrIndex) ||
      roundOrIndex < 0 ||
      roundOrIndex >= archive.rounds.length
    ) {
      throw new RangeError(
        `roundIndex ${roundOrIndex} is out of bounds for archive with ${archive.rounds.length} rounds`,
      );
    }
    return archive.rounds[roundOrIndex]!;
  }
  return roundOrIndex;
}

/**
 * Project every event of a verified archive round (selected by pool index or direct round object)
 * into an immutable timeline of `RoundFrame` snapshots.
 */
export function projectRoundTimeline(
  archive: VerifiedArchive,
  roundOrIndex: number | JsonObject,
): readonly RoundFrame[] {
  const round = resolveRoundObject(archive, roundOrIndex);
  return projectRawRoundTimeline(round, {
    dimensions: getArchiveDimensions(archive),
    layout: getArchiveLayout(archive),
    classicDefinition: extractClassicLinesDefinition(archive),
  });
}

/**
 * Project a single event frame at `eventIndex` for a verified archive round.
 */
export function projectRoundFrame(
  archive: VerifiedArchive,
  roundOrIndex: number | JsonObject,
  eventIndex: number,
): RoundFrame {
  const timeline = projectRoundTimeline(archive, roundOrIndex);
  if (
    !Number.isInteger(eventIndex) ||
    eventIndex < 0 ||
    eventIndex >= timeline.length
  ) {
    throw new RangeError(
      `eventIndex ${eventIndex} is out of bounds for round with ${timeline.length} events`,
    );
  }
  return timeline[eventIndex]!;
}

const DEFAULT_SCHEDULER: PlayerScheduler = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

/**
 * Lightweight, framework-agnostic playback state machine for stepping through
 * projected `RoundFrame` timelines in React, PixiJS, Phaser, Canvas, or Node.js.
 */
export class RoundPlayerController {
  private readonly frames: readonly RoundFrame[];
  private readonly baseStepMs: number;
  private readonly stepDelayMs:
    ((frame: RoundFrame, nextFrame: RoundFrame) => number) | undefined;
  private readonly loop: boolean;
  private readonly scheduler: PlayerScheduler;
  private readonly listeners = new Set<RoundPlayerListener>();

  private index: number;
  private playing = false;
  private speed: number;
  private disposed = false;
  private timerHandle: unknown = undefined;
  private hasTimer = false;
  private timerToken = 0;

  constructor(frames: readonly RoundFrame[], options?: RoundPlayerOptions) {
    if (frames.length === 0) {
      throw new RangeError("RoundPlayerController requires at least one frame");
    }
    const baseStepMs = options?.baseStepMs ?? DEFAULT_STEP_MS;
    if (!Number.isFinite(baseStepMs) || baseStepMs < 0) {
      throw new RangeError("baseStepMs must be a nonnegative finite number");
    }
    const speed = options?.speed ?? 1;
    if (!Number.isFinite(speed) || speed <= 0) {
      throw new RangeError("speed must be a positive finite number");
    }
    const rawInitialIndex = options?.initialIndex ?? 0;
    if (!Number.isFinite(rawInitialIndex)) {
      throw new RangeError("initialIndex must be a finite number");
    }
    const clampedIndex = Math.max(
      0,
      Math.min(frames.length - 1, Math.trunc(rawInitialIndex)),
    );

    this.frames = [...frames];
    this.baseStepMs = baseStepMs;
    this.stepDelayMs = options?.stepDelayMs;
    this.loop = options?.loop ?? false;
    this.scheduler = options?.scheduler ?? DEFAULT_SCHEDULER;
    this.speed = speed;
    this.index = clampedIndex;
  }

  static fromArchive(
    archive: VerifiedArchive,
    roundOrIndex: number | JsonObject,
    options?: RoundPlayerOptions,
  ): RoundPlayerController {
    return new RoundPlayerController(
      projectRoundTimeline(archive, roundOrIndex),
      options,
    );
  }

  getState(): RoundPlayerState {
    return {
      index: this.index,
      totalFrames: this.frames.length,
      frame: this.frames[this.index]!,
      frames: this.frames,
      playing: this.playing,
      speed: this.speed,
      atStart: this.index === 0,
      atEnd: this.index >= this.frames.length - 1,
      disposed: this.disposed,
    };
  }

  subscribe(listener: RoundPlayerListener): () => void {
    if (this.disposed) {
      return () => {};
    }
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  play(): void {
    if (this.disposed) {
      return;
    }
    if (this.frames.length <= 1) {
      return;
    }
    if (this.playing) {
      return;
    }
    if (this.index >= this.frames.length - 1) {
      this.index = 0;
    }
    this.playing = true;
    this.notify();
    this.scheduleNext();
  }

  pause(): void {
    this.clearTimer();
    if (!this.playing) {
      return;
    }
    this.playing = false;
    this.notify();
  }

  stepForward(): boolean {
    if (this.disposed) {
      return false;
    }
    const wasPlaying = this.playing;
    if (wasPlaying) {
      this.clearTimer();
      this.playing = false;
    }
    if (this.index >= this.frames.length - 1) {
      if (wasPlaying) {
        this.notify();
      }
      return false;
    }
    this.index += 1;
    this.notify();
    return true;
  }

  stepBackward(): boolean {
    if (this.disposed) {
      return false;
    }
    const wasPlaying = this.playing;
    if (wasPlaying) {
      this.clearTimer();
      this.playing = false;
    }
    if (this.index <= 0) {
      if (wasPlaying) {
        this.notify();
      }
      return false;
    }
    this.index -= 1;
    this.notify();
    return true;
  }

  seek(index: number): void {
    if (this.disposed) {
      return;
    }
    if (!Number.isFinite(index)) {
      throw new RangeError("seek index must be a finite number");
    }
    const nextIndex = Math.max(
      0,
      Math.min(this.frames.length - 1, Math.trunc(index)),
    );
    const changed = nextIndex !== this.index;
    this.index = nextIndex;
    if (this.playing) {
      this.clearTimer();
      if (this.index >= this.frames.length - 1 && !this.loop) {
        this.playing = false;
        this.notify();
        return;
      }
      if (changed) {
        this.notify();
      }
      this.scheduleNext();
      return;
    }
    if (changed) {
      this.notify();
    }
  }

  setSpeed(multiplier: number): void {
    if (this.disposed) {
      return;
    }
    if (!Number.isFinite(multiplier) || multiplier <= 0) {
      throw new RangeError("speed multiplier must be a positive finite number");
    }
    if (multiplier === this.speed) {
      return;
    }
    this.speed = multiplier;
    if (this.playing) {
      this.clearTimer();
      this.scheduleNext();
    }
    this.notify();
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.clearTimer();
    this.playing = false;
    this.disposed = true;
    this.listeners.clear();
  }

  private clearTimer(): void {
    this.timerToken += 1;
    if (this.hasTimer) {
      this.scheduler.clearTimeout(this.timerHandle);
      this.timerHandle = undefined;
      this.hasTimer = false;
    }
  }

  private scheduleNext(): void {
    this.clearTimer();
    if (this.disposed || !this.playing) {
      return;
    }
    const nextIndex =
      this.index >= this.frames.length - 1
        ? this.loop
          ? 0
          : -1
        : this.index + 1;
    if (nextIndex === -1) {
      this.playing = false;
      this.notify();
      return;
    }
    const token = this.timerToken;
    const currentFrame = this.frames[this.index]!;
    const nextFrame = this.frames[nextIndex]!;
    let baseDelay = this.baseStepMs;
    if (this.stepDelayMs !== undefined) {
      const rawDelay = this.stepDelayMs(currentFrame, nextFrame);
      if (!Number.isFinite(rawDelay)) {
        this.playing = false;
        throw new RangeError("stepDelayMs must return a finite number");
      }
      if (this.disposed || !this.playing || token !== this.timerToken) {
        return;
      }
      baseDelay = Math.max(0, rawDelay);
    }
    const delayMs = baseDelay / this.speed;
    if (!Number.isFinite(delayMs)) {
      this.playing = false;
      throw new RangeError("computed step delay must be a finite number");
    }

    this.hasTimer = true;
    this.timerHandle = this.scheduler.setTimeout(() => {
      if (this.disposed || !this.playing || token !== this.timerToken) {
        return;
      }
      this.hasTimer = false;
      this.timerHandle = undefined;
      this.index = nextIndex;
      if (this.index >= this.frames.length - 1 && !this.loop) {
        this.playing = false;
        this.notify();
        return;
      }
      this.notify();
      if (this.playing && token === this.timerToken) {
        this.scheduleNext();
      }
    }, delayMs);
  }

  private notify(): void {
    const snapshot = this.getState();
    for (const listener of [...this.listeners]) {
      listener(snapshot);
    }
  }
}
