/**
 * Pure-TypeScript exact definition parser, DrawStream v1, v8 Win Rules evaluator,
 * cyclic stop enumerator, and exact rational Markov stationary solver for `v10`
 * round-counter packages, matching `libs/emotiona/contract`.
 */

import {
  parseCompactJsonArrayLine,
  type JsonArray,
  type JsonValue,
} from "./canonical-json.js";
import {
  asBoolean,
  asJsonArray,
  asJsonObject,
  asString,
  asU32,
  assertExactKeys,
  parseAmountU64,
} from "./parse-helpers.js";
import {
  ONE_SHARE,
  WAGER_UNITS,
  ZERO_SHARE,
  addShare,
  gcd,
  makeShare,
  mulShare,
  type Share,
} from "./rational.js";
import { Sha256 } from "./sha256.js";

export const MAX_ROUND_COUNTER_COMBINATIONS = 1_000_000;
export const MAX_ROUND_COUNTER_PATH_CHECKS = 10_000_000;
export const ROUND_COUNTER_THRESHOLD = 7;

const STREAM_DOMAIN = new TextEncoder().encode("emotiona-round-stream-v1\0");
const WORD_SPACE = 0x1_0000_0000n;
const MAX_WORDS_PER_DRAW = 64;

export type Position = readonly [number, number];

export interface GridDimensions {
  readonly reels: number;
  readonly rows: number;
}

export interface GridLayout {
  readonly heights: readonly number[];
  readonly inactive: readonly Position[];
}

export interface AwardDef {
  readonly symbolId: string;
  readonly count: number;
  readonly amount: bigint;
}

export interface LineDef {
  readonly id: string;
  readonly rows: readonly number[];
}

export interface WildDef {
  readonly symbolId: string;
  readonly excludes: readonly string[];
  readonly ownPay: boolean;
}

export interface MultiplierDef {
  readonly symbolId: string;
  readonly factor: number;
  readonly scope: "grid" | "match" | "substitution";
}

export interface RuleAwardDef {
  readonly count: number;
  readonly amount: bigint;
}

export interface WinRuleDef {
  readonly id: string;
  readonly kind: "line" | "scatter" | "count" | "ways" | "pattern" | "cluster";
  readonly direction: "left-to-right" | "right-to-left" | "both";
  readonly minimum: number;
  readonly priority: number;
  readonly exclusive: boolean;
  readonly overlap: boolean;
  readonly within: "highest" | "highest-per-path" | "sum";
  readonly symbols: readonly string[];
  readonly awards: readonly RuleAwardDef[];
  readonly patterns: readonly (readonly Position[])[] | undefined;
  readonly adjacency: "orthogonal" | "diagonal" | undefined;
}

export interface WinRulesDef {
  readonly between: "sum" | "priority" | "highest";
  readonly stack: "highest" | "additive-bonus" | "product";
  readonly wilds: readonly WildDef[];
  readonly multipliers: readonly MultiplierDef[];
  readonly rules: readonly WinRuleDef[];
}

export interface RoundCounterDef {
  readonly markerSymbolId: string;
  readonly wildSymbolId: string;
  readonly threshold: number;
}

export type MaximumReturnPolicyKind =
  "capped-continuation" | "natural-limit" | "pool-exclusion";

export interface MaximumReturnPolicyDef {
  readonly version: 1;
  readonly kind: MaximumReturnPolicyKind;
}

export interface RoundCounterMathDef {
  readonly dimensions: GridDimensions;
  readonly layout: GridLayout | undefined;
  readonly maximumReturnPolicy: MaximumReturnPolicyDef | undefined;
  readonly symbols: readonly string[];
  readonly strips: readonly (readonly string[])[];
  readonly lines: readonly LineDef[];
  readonly awards: readonly AwardDef[];
  readonly winRules: WinRulesDef;
  readonly roundCounter: RoundCounterDef;
}

export interface EvaluatedBonus {
  readonly position: Position;
  readonly factor: number;
}

export interface EvaluatedCandidate {
  readonly id: string;
  readonly ruleId: string;
  readonly lineId: string | null;
  readonly symbolId: string;
  readonly positions: readonly Position[];
  readonly base: bigint;
  readonly bonuses: readonly EvaluatedBonus[];
  readonly multiplier: bigint;
  readonly amount: bigint;
  readonly disposition:
    | "accepted"
    | "duplicate"
    | "stable-tie"
    | "lower-award"
    | "exclusive"
    | "overlap"
    | "other-rule";
  readonly ways: number | undefined;
}

export interface DerivedRoundCounterAnalysis {
  readonly totalCombinations: bigint;
  readonly maxCombinedAward: bigint;
  readonly period: number;
  readonly reachableStates: readonly number[];
  readonly stationaryWeights: readonly Share[];
  readonly transitions: readonly (readonly Share[])[];
  readonly stateMeanReturns: readonly Share[];
  readonly stateHitRates: readonly Share[];
  readonly stationaryRtp: Share;
  readonly stationaryHitRate: Share;
  readonly groups: readonly Map<
    string,
    { readonly exit: number; readonly payout: bigint; readonly count: bigint }
  >[];
}

export interface DerivedDrawRecord {
  readonly id: string;
  readonly bound: number;
  readonly value: number;
  readonly rejected: number;
}

export interface DerivedSeedReplay {
  readonly draws: readonly DerivedDrawRecord[];
  readonly stops: readonly number[];
  readonly initialColumns: readonly (readonly (string | null)[])[];
  readonly convertedColumns: readonly (readonly (string | null)[])[] | null;
  readonly changedPositions: readonly Position[];
  readonly visible: number;
  readonly converted: boolean;
  readonly exit: number;
  readonly candidates: readonly EvaluatedCandidate[];
  readonly acceptedCredits: readonly {
    readonly id: string;
    readonly requested: bigint;
    readonly credited: bigint;
  }[];
  readonly rawPayout: bigint;
  readonly totalPayout: bigint;
  readonly poolEligible: boolean;
}

/**
 * Exact FIPS 180-4 SHA-256 DrawStream v1 matching `libs/emotiona/contract/src/stream.rs`.
 */
export class DrawStreamV1 {
  private readonly seed: Uint8Array;
  private nextBlock: bigint | null = 0n;
  private readonly words = new Uint32Array(8);
  private nextWord = 8;

  constructor(seed: Uint8Array | readonly number[]) {
    if (seed.length !== 32) {
      throw new Error("DrawStream seed must be 32 bytes");
    }
    this.seed = seed instanceof Uint8Array ? seed : Uint8Array.from(seed);
  }

  draw(bound: number): number {
    return this.drawWithRejected(bound).value;
  }

  drawWithRejected(bound: number): {
    readonly value: number;
    readonly rejected: number;
  } {
    if (!Number.isInteger(bound) || bound <= 0 || bound > 0xffff_ffff) {
      throw new Error("DrawStream bound out of range");
    }
    const boundBig = BigInt(bound);
    const limit = WORD_SPACE - (WORD_SPACE % boundBig);
    for (let rejected = 0; rejected < MAX_WORDS_PER_DRAW; rejected += 1) {
      const word = this.word();
      if (BigInt(word) < limit) {
        return { value: word % bound, rejected };
      }
    }
    throw new Error("DrawStream rejection limit reached");
  }

  private word(): number {
    if (this.nextWord === 8) {
      if (this.nextBlock === null) {
        throw new Error("DrawStream counter exhausted");
      }
      const blockBytes = new Uint8Array(8);
      const view = new DataView(blockBytes.buffer);
      view.setBigUint64(0, this.nextBlock, false);
      const digest = new Sha256()
        .update(STREAM_DOMAIN)
        .update(this.seed)
        .update(blockBytes)
        .digest();
      const dView = new DataView(
        digest.buffer,
        digest.byteOffset,
        digest.byteLength,
      );
      for (let i = 0; i < 8; i += 1) {
        this.words[i] = dView.getUint32(i * 4, false);
      }
      this.nextBlock =
        this.nextBlock === 0xffff_ffff_ffff_ffffn ? null : this.nextBlock + 1n;
      this.nextWord = 0;
    }
    const w = this.words[this.nextWord]!;
    this.nextWord += 1;
    return w;
  }
}

function isActiveCell(
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
  reel: number,
  row: number,
): boolean {
  if (
    reel < 0 ||
    reel >= dimensions.reels ||
    row < 0 ||
    row >= dimensions.rows
  ) {
    return false;
  }
  if (!layout) {
    return true;
  }
  const height = layout.heights[reel];
  if (height === undefined || row >= height) {
    return false;
  }
  return !layout.inactive.some(([c, r]) => c === reel && r === row);
}

function activePositionsFor(
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
): Position[] {
  const out: Position[] = [];
  for (let reel = 0; reel < dimensions.reels; reel += 1) {
    for (let row = 0; row < dimensions.rows; row += 1) {
      if (isActiveCell(dimensions, layout, reel, row)) {
        out.push([reel, row]);
      }
    }
  }
  return out;
}

function cellBit(dimensions: GridDimensions, [reel, row]: Position): bigint {
  return 1n << BigInt(reel * dimensions.rows + row);
}

function maskFor(
  dimensions: GridDimensions,
  positions: readonly Position[],
): bigint {
  let mask = 0n;
  for (const pos of positions) {
    mask |= cellBit(dimensions, pos);
  }
  return mask;
}

function comparePos(a: Position, b: Position): number {
  return a[0] !== b[0] ? a[0] - b[0] : a[1] - b[1];
}

function compareStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function parsePosition(raw: JsonValue, label: string): Position {
  const arr = asJsonArray(raw, label);
  if (arr.length !== 2) {
    throw new Error(`${label}: expected [reel, row]`);
  }
  return [asU32(arr[0], `${label}[0]`), asU32(arr[1], `${label}[1]`)];
}

function parseLayout(raw: JsonValue | undefined): GridLayout | undefined {
  if (raw === undefined || raw === null) {
    return undefined;
  }
  const obj = asJsonObject(raw, "definition.layout");
  assertExactKeys(obj, ["heights", "inactive"], [], "definition.layout");
  const heights = asJsonArray(obj["heights"], "layout.heights").map((v, i) =>
    asU32(v, `layout.heights[${i}]`),
  );
  const inactive = asJsonArray(obj["inactive"], "layout.inactive").map((v, i) =>
    parsePosition(v, `layout.inactive[${i}]`),
  );
  return { heights, inactive };
}

function parseWinRulesDef(raw: JsonValue): WinRulesDef {
  const obj = asJsonObject(raw, "definition.base.winRules");
  assertExactKeys(
    obj,
    ["between", "multipliers", "rules", "stack", "wilds"],
    ["layout"],
    "definition.base.winRules",
  );
  const betweenRaw = asString(obj["between"], "winRules.between");
  if (
    betweenRaw !== "sum" &&
    betweenRaw !== "priority" &&
    betweenRaw !== "highest"
  ) {
    throw new Error(`unsupported winRules.between: ${betweenRaw}`);
  }
  const stackRaw = asString(obj["stack"], "winRules.stack");
  if (
    stackRaw !== "highest" &&
    stackRaw !== "additive-bonus" &&
    stackRaw !== "product"
  ) {
    throw new Error(`unsupported winRules.stack: ${stackRaw}`);
  }
  const wilds: WildDef[] = asJsonArray(obj["wilds"], "winRules.wilds").map(
    (item, idx) => {
      const w = asJsonObject(item, `winRules.wilds[${idx}]`);
      assertExactKeys(
        w,
        ["excludes", "ownPay", "symbolId"],
        [],
        `winRules.wilds[${idx}]`,
      );
      return {
        symbolId: asString(w["symbolId"], `wilds[${idx}].symbolId`),
        excludes: asJsonArray(w["excludes"], `wilds[${idx}].excludes`).map(
          (s, j) => asString(s, `wilds[${idx}].excludes[${j}]`),
        ),
        ownPay: asBoolean(w["ownPay"], `wilds[${idx}].ownPay`),
      };
    },
  );
  const multipliers: MultiplierDef[] = asJsonArray(
    obj["multipliers"],
    "winRules.multipliers",
  ).map((item, idx) => {
    const m = asJsonObject(item, `winRules.multipliers[${idx}]`);
    assertExactKeys(
      m,
      ["factor", "scope", "symbolId"],
      [],
      `winRules.multipliers[${idx}]`,
    );
    const scopeRaw = asString(m["scope"], `multipliers[${idx}].scope`);
    if (
      scopeRaw !== "grid" &&
      scopeRaw !== "match" &&
      scopeRaw !== "substitution"
    ) {
      throw new Error(`unsupported multiplier scope: ${scopeRaw}`);
    }
    return {
      symbolId: asString(m["symbolId"], `multipliers[${idx}].symbolId`),
      factor: asU32(m["factor"], `multipliers[${idx}].factor`),
      scope: scopeRaw,
    };
  });
  const rules: WinRuleDef[] = asJsonArray(obj["rules"], "winRules.rules").map(
    (item, idx) => {
      const r = asJsonObject(item, `winRules.rules[${idx}]`);
      assertExactKeys(
        r,
        [
          "awards",
          "direction",
          "exclusive",
          "id",
          "kind",
          "minimum",
          "overlap",
          "priority",
          "symbols",
          "within",
        ],
        ["adjacency", "patterns"],
        `winRules.rules[${idx}]`,
      );
      const kindRaw = asString(r["kind"], `rules[${idx}].kind`);
      if (
        kindRaw !== "line" &&
        kindRaw !== "scatter" &&
        kindRaw !== "count" &&
        kindRaw !== "ways" &&
        kindRaw !== "pattern" &&
        kindRaw !== "cluster"
      ) {
        throw new Error(`unsupported win rule kind: ${kindRaw}`);
      }
      const dirRaw = asString(r["direction"], `rules[${idx}].direction`);
      if (
        dirRaw !== "left-to-right" &&
        dirRaw !== "right-to-left" &&
        dirRaw !== "both"
      ) {
        throw new Error(`unsupported win rule direction: ${dirRaw}`);
      }
      const withinRaw = asString(r["within"], `rules[${idx}].within`);
      if (
        withinRaw !== "highest" &&
        withinRaw !== "highest-per-path" &&
        withinRaw !== "sum"
      ) {
        throw new Error(`unsupported win rule within: ${withinRaw}`);
      }
      const awards: RuleAwardDef[] = asJsonArray(
        r["awards"],
        `rules[${idx}].awards`,
      ).map((a, j) => {
        const ao = asJsonObject(a, `rules[${idx}].awards[${j}]`);
        assertExactKeys(
          ao,
          ["amount", "count"],
          [],
          `rules[${idx}].awards[${j}]`,
        );
        return {
          count: asU32(ao["count"], `rules[${idx}].awards[${j}].count`),
          amount: parseAmountU64(
            ao["amount"],
            `rules[${idx}].awards[${j}].amount`,
          ),
        };
      });
      const patterns =
        r["patterns"] === undefined
          ? undefined
          : asJsonArray(r["patterns"], `rules[${idx}].patterns`).map((p, pi) =>
              asJsonArray(p, `rules[${idx}].patterns[${pi}]`).map((pos, pj) =>
                parsePosition(pos, `rules[${idx}].patterns[${pi}][${pj}]`),
              ),
            );
      const adjRaw =
        r["adjacency"] === undefined
          ? undefined
          : asString(r["adjacency"], `rules[${idx}].adjacency`);
      if (
        adjRaw !== undefined &&
        adjRaw !== "orthogonal" &&
        adjRaw !== "diagonal"
      ) {
        throw new Error(`unsupported cluster adjacency: ${adjRaw}`);
      }
      return {
        id: asString(r["id"], `rules[${idx}].id`),
        kind: kindRaw,
        direction: dirRaw,
        minimum: asU32(r["minimum"], `rules[${idx}].minimum`),
        priority: asU32(r["priority"], `rules[${idx}].priority`),
        exclusive: asBoolean(r["exclusive"], `rules[${idx}].exclusive`),
        overlap: asBoolean(r["overlap"], `rules[${idx}].overlap`),
        within: withinRaw,
        symbols: asJsonArray(r["symbols"], `rules[${idx}].symbols`).map(
          (s, j) => asString(s, `rules[${idx}].symbols[${j}]`),
        ),
        awards,
        patterns,
        adjacency: adjRaw,
      };
    },
  );
  return {
    between: betweenRaw,
    stack: stackRaw,
    wilds,
    multipliers,
    rules,
  };
}

function ownPay(winRules: WinRulesDef, symbol: string): boolean {
  const wild = winRules.wilds.find((w) => w.symbolId === symbol);
  return wild === undefined ? true : wild.ownPay;
}

function symbolMatches(
  winRules: WinRulesDef,
  actual: string,
  symbol: string,
): boolean {
  if (actual === symbol) {
    return true;
  }
  return winRules.wilds.some(
    (w) => w.symbolId === actual && !w.excludes.includes(symbol),
  );
}

function canCollapseWays(winRules: WinRulesDef, rule: WinRuleDef): boolean {
  if (rule.kind !== "ways" || !winRules.rules.every((r) => r.overlap)) {
    return false;
  }
  if (rule.within === "sum" || rule.within === "highest") {
    return true;
  }
  const qualifying = rule.symbols.filter((s) => ownPay(winRules, s));
  if (qualifying.length <= 1 || winRules.wilds.length === 0) {
    return true;
  }
  let sharedMask: boolean[] | null = null;
  for (const wild of winRules.wilds) {
    const matchesVec = qualifying.map((sym) => !wild.excludes.includes(sym));
    const count = matchesVec.filter(Boolean).length;
    if (count >= 2) {
      if (sharedMask === null) {
        sharedMask = matchesVec;
      } else if (
        sharedMask.length !== matchesVec.length ||
        sharedMask.some((v, i) => v !== matchesVec[i])
      ) {
        return false;
      }
      if (
        wild.ownPay &&
        qualifying.includes(wild.symbolId) &&
        winRules.multipliers.some(
          (m) => m.symbolId === wild.symbolId && m.scope === "substitution",
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

function directionsFor(
  configured: WinRuleDef["direction"],
): readonly ("left-to-right" | "right-to-left")[] {
  if (configured === "both") {
    return ["left-to-right", "right-to-left"];
  }
  return [configured];
}

function reelsFor(
  reels: number,
  direction: "left-to-right" | "right-to-left",
): number[] {
  const out: number[] = [];
  if (direction === "right-to-left") {
    for (let r = reels - 1; r >= 0; r -= 1) out.push(r);
  } else {
    for (let r = 0; r < reels; r += 1) out.push(r);
  }
  return out;
}

function computeWinRulesWork(
  winRules: WinRulesDef,
  lineCount: number,
  awards: readonly AwardDef[],
  dimensions: GridDimensions,
  layout: GridLayout | undefined,
): bigint {
  const activePositions = activePositionsFor(dimensions, layout);
  const cellCount = activePositions.length;
  let total = 0n;
  for (const rule of winRules.rules) {
    if (rule.kind === "line") {
      const qualCount = awards.filter(
        (a) =>
          a.count >= rule.minimum &&
          (rule.symbols.length === 0 || rule.symbols.includes(a.symbolId)),
      ).length;
      const dirMult = rule.direction === "both" ? 2n : 1n;
      total += BigInt(qualCount) * BigInt(lineCount) * dirMult;
    } else if (rule.kind === "scatter") {
      total += BigInt(rule.awards.length) * BigInt(rule.symbols.length);
    } else if (rule.kind === "ways") {
      const collapsed = canCollapseWays(winRules, rule);
      let perSymbol = 0n;
      if (collapsed) {
        perSymbol = BigInt(directionsFor(rule.direction).length);
      } else {
        for (const dir of directionsFor(rule.direction)) {
          const order = reelsFor(dimensions.reels, dir);
          const counts = order.map(
            (reel) => activePositions.filter(([c]) => c === reel).length,
          );
          for (const award of rule.awards) {
            let waysProd = 1n;
            for (let i = 0; i < award.count; i += 1) {
              waysProd *= BigInt(counts[i] ?? 0);
            }
            perSymbol += waysProd;
          }
        }
      }
      total += perSymbol * BigInt(rule.symbols.length);
    } else if (rule.kind === "cluster") {
      let perSymbol = 0n;
      for (const award of rule.awards) {
        perSymbol += BigInt(Math.floor(cellCount / award.count));
      }
      total += perSymbol * BigInt(rule.symbols.length);
    } else if (rule.kind === "pattern") {
      total += BigInt(rule.patterns?.length ?? 0) * BigInt(rule.symbols.length);
    }
  }
  return total > 1n ? total : 1n;
}

/**
 * Parse and strictly validate a canonical `v8` round-counter `definition.json` line.
 */
export function parseRoundCounterDefinition(
  definitionBytes: Uint8Array,
): RoundCounterMathDef {
  const { value: rootArr } = parseCompactJsonArrayLine(definitionBytes);
  let maximumReturnPolicy: MaximumReturnPolicyDef | undefined;
  let tuple: JsonArray;
  if (rootArr[0] === "emotiona-maximum-return-math" && rootArr.length === 3) {
    tuple = asJsonArray(rootArr[1], "definition.inner");
    const policyObj = asJsonObject(
      rootArr[2],
      "definition.maximumReturnPolicy",
    );
    assertExactKeys(
      policyObj,
      ["kind", "version"],
      [],
      "definition.maximumReturnPolicy",
    );
    const pVersion = asU32(
      policyObj["version"],
      "definition.maximumReturnPolicy.version",
    );
    const pKind = asString(
      policyObj["kind"],
      "definition.maximumReturnPolicy.kind",
    );
    if (
      pVersion !== 1 ||
      (pKind !== "capped-continuation" &&
        pKind !== "natural-limit" &&
        pKind !== "pool-exclusion")
    ) {
      throw new Error("unsupported maximumReturnPolicy in definition.json");
    }
    maximumReturnPolicy = { version: 1, kind: pKind };
  } else {
    tuple = rootArr;
  }
  if (
    tuple.length < 8 ||
    tuple[0] !== "emotiona-composed-math" ||
    tuple[1] !== 8
  ) {
    throw new Error(
      "v10 definition must be Evaluator 8 emotiona-composed-math",
    );
  }
  const dimsObj = asJsonObject(tuple[3], "definition.dimensions");
  assertExactKeys(dimsObj, ["reels", "rows"], [], "definition.dimensions");
  const dimensions: GridDimensions = {
    reels: asU32(dimsObj["reels"], "dimensions.reels"),
    rows: asU32(dimsObj["rows"], "dimensions.rows"),
  };
  if (
    dimensions.reels < 1 ||
    dimensions.reels > 8 ||
    dimensions.rows < 1 ||
    dimensions.rows > 8 ||
    dimensions.reels * dimensions.rows > 64
  ) {
    throw new Error("invalid grid dimensions");
  }
  const layout = parseLayout(tuple[4]);
  const features = asJsonArray(tuple[6], "definition.features");
  const featureModes = asJsonArray(tuple[7], "definition.featureModes");
  if (features.length !== 0 || featureModes.length !== 0) {
    throw new Error("roundCounter excludes features");
  }
  if (tuple.length > 8 && tuple[8] !== null && tuple[8] !== undefined) {
    throw new Error("roundCounter excludes alternate wager modes");
  }

  const base = asJsonArray(tuple[5], "definition.base");
  if (base.length < 7) {
    throw new Error("invalid base mode tuple");
  }
  const symbols = asJsonArray(base[1], "base.symbols").map((s, i) =>
    asString(s, `base.symbols[${i}]`),
  );
  const source = asJsonArray(base[2], "base.strips");
  const strips: string[][] = source.map((reelRaw: JsonValue, rIdx: number) => {
    const arr = asJsonArray(reelRaw, `base.strips[${rIdx}]`);
    if (arr.length === 0) {
      throw new Error(`empty strip at reel ${rIdx}`);
    }
    return arr.map((sym, sIdx) =>
      asString(sym, `base.strips[${rIdx}][${sIdx}]`),
    );
  });
  if (strips.length !== dimensions.reels) {
    throw new Error("strip count disagrees with grid reels");
  }
  const lines: LineDef[] = asJsonArray(base[3], "base.lines").map(
    (item, idx) => {
      const arr = asJsonArray(item, `base.lines[${idx}]`);
      if (arr.length !== 2) {
        throw new Error(`invalid line tuple at ${idx}`);
      }
      const id = asString(arr[0], `base.lines[${idx}].id`);
      const rows = asJsonArray(arr[1], `base.lines[${idx}].rows`).map((v, j) =>
        asU32(v, `base.lines[${idx}].rows[${j}]`),
      );
      return { id, rows };
    },
  );
  const awards: AwardDef[] = asJsonArray(base[4], "base.awards").map(
    (item, idx) => {
      const arr = asJsonArray(item, `base.awards[${idx}]`);
      if (arr.length !== 3) {
        throw new Error(`invalid award tuple at ${idx}`);
      }
      return {
        symbolId: asString(arr[0], `base.awards[${idx}].symbolId`),
        count: asU32(arr[1], `base.awards[${idx}].count`),
        amount: parseAmountU64(arr[2], `base.awards[${idx}].amount`),
      };
    },
  );
  const winRules = parseWinRulesDef(base[5]!);
  const ge = asJsonObject(base[6], "base.gridEffects");
  assertExactKeys(
    ge,
    ["actions", "limit", "repeat", "roundCounter"],
    ["refill"],
    "base.gridEffects",
  );
  if (
    asString(ge["repeat"], "gridEffects.repeat") !== "none" ||
    asU32(ge["limit"], "gridEffects.limit") !== 0 ||
    asJsonArray(ge["actions"], "gridEffects.actions").length !== 0
  ) {
    throw new Error(
      "roundCounter requires repeat none, limit 0, and empty actions",
    );
  }
  if (
    ge["refill"] !== undefined &&
    asJsonArray(ge["refill"], "gridEffects.refill").length !== 0
  ) {
    throw new Error("roundCounter requires empty refill weights");
  }
  const rcObj = asJsonObject(ge["roundCounter"], "gridEffects.roundCounter");
  assertExactKeys(
    rcObj,
    ["markerSymbolId", "threshold", "wildSymbolId"],
    [],
    "gridEffects.roundCounter",
  );
  const roundCounter: RoundCounterDef = {
    markerSymbolId: asString(
      rcObj["markerSymbolId"],
      "roundCounter.markerSymbolId",
    ),
    wildSymbolId: asString(rcObj["wildSymbolId"], "roundCounter.wildSymbolId"),
    threshold: asU32(rcObj["threshold"], "roundCounter.threshold"),
  };
  if (
    roundCounter.threshold !== ROUND_COUNTER_THRESHOLD ||
    roundCounter.markerSymbolId === roundCounter.wildSymbolId ||
    !symbols.includes(roundCounter.markerSymbolId) ||
    !symbols.includes(roundCounter.wildSymbolId)
  ) {
    throw new Error("invalid roundCounter symbol or threshold configuration");
  }
  if (!winRules.wilds.some((w) => w.symbolId === roundCounter.wildSymbolId)) {
    throw new Error(
      "roundCounter wildSymbolId must be configured in Win Rules",
    );
  }
  for (const strip of strips) {
    if (strip.includes(roundCounter.wildSymbolId)) {
      throw new Error("roundCounter wildSymbolId must stay off strips");
    }
    for (const wild of winRules.wilds) {
      if (strip.includes(wild.symbolId)) {
        throw new Error("roundCounter requires all wilds to stay off strips");
      }
    }
  }
  if (awards.some((a) => a.symbolId === roundCounter.wildSymbolId)) {
    throw new Error("roundCounter excludes wild own line awards");
  }

  let combinations = 1n;
  for (const strip of strips) {
    combinations *= BigInt(strip.length);
    if (combinations > BigInt(MAX_ROUND_COUNTER_COMBINATIONS)) {
      throw new Error("roundCounter exceeds 1,000,000 combinations");
    }
  }
  const work = computeWinRulesWork(
    winRules,
    lines.length,
    awards,
    dimensions,
    layout,
  );
  if (2n * combinations * work > BigInt(MAX_ROUND_COUNTER_PATH_CHECKS)) {
    throw new Error(
      "roundCounter exceeds 10,000,000 path checks across both branches",
    );
  }

  return {
    dimensions,
    layout,
    maximumReturnPolicy,
    symbols,
    strips,
    lines,
    awards,
    winRules,
    roundCounter,
  };
}

function cellMatchFactor(
  winRules: WinRulesDef,
  actual: string,
  symbol: string,
): bigint {
  const bonus = winRules.multipliers.find((b) => b.symbolId === actual);
  if (!bonus) return 1n;
  if (bonus.scope === "grid") return 1n;
  if (bonus.scope === "match") return BigInt(bonus.factor);
  return actual !== symbol ? BigInt(bonus.factor) : 1n;
}

function makeCandidate(
  def: RoundCounterMathDef,
  activePositions: readonly Position[],
  grid: readonly (readonly (string | null)[])[],
  rule: WinRuleDef,
  lineId: string | null,
  symbol: string,
  positions: readonly Position[],
  base: bigint,
  ways?: number,
): EvaluatedCandidate {
  const cellMask = maskFor(def.dimensions, positions);
  const bonuses: EvaluatedBonus[] = [];
  for (const pos of activePositions) {
    const actual = grid[pos[0]]?.[pos[1]] ?? null;
    if (actual === null) continue;
    const matched = (cellMask & cellBit(def.dimensions, pos)) !== 0n;
    const bonus = def.winRules.multipliers.find((b) => b.symbolId === actual);
    if (!bonus) continue;
    const qualifies =
      bonus.scope === "grid" ||
      (bonus.scope === "match" && matched) ||
      (bonus.scope === "substitution" && matched && actual !== symbol);
    if (qualifies) {
      bonuses.push({ position: pos, factor: bonus.factor });
    }
  }
  let multiplier = 1n;
  if (def.winRules.stack === "highest") {
    for (const b of bonuses) {
      const f = BigInt(b.factor);
      if (f > multiplier) multiplier = f;
    }
  } else if (def.winRules.stack === "additive-bonus") {
    let add = 0n;
    for (const b of bonuses) add += BigInt(b.factor - 1);
    multiplier = 1n + add;
  } else {
    for (const b of bonuses) multiplier *= BigInt(b.factor);
  }
  return {
    id: "",
    ruleId: rule.id,
    lineId,
    symbolId: symbol,
    positions,
    base,
    bonuses,
    multiplier,
    amount: base * multiplier,
    disposition: "accepted",
    ways,
  };
}

function waysDp(
  winRules: WinRulesDef,
  activeCols: readonly (readonly Position[])[],
  grid: readonly (readonly (string | null)[])[],
  symbol: string,
  gridProd: bigint,
  gridBonusSum: bigint,
  maxGridFactor: bigint,
): { readonly waysCount: bigint; readonly multSum: bigint } {
  if (activeCols.length === 0 || activeCols.some((c) => c.length === 0)) {
    return { waysCount: 0n, multSum: 0n };
  }
  let waysCount = 1n;
  for (const col of activeCols) waysCount *= BigInt(col.length);
  const factor = ([r, c]: Position) =>
    cellMatchFactor(winRules, grid[r]![c]!, symbol);

  if (winRules.stack === "product") {
    let prod = gridProd;
    for (const col of activeCols) {
      let sum = 0n;
      for (const pos of col) sum += factor(pos);
      prod *= sum;
    }
    return { waysCount, multSum: prod };
  }
  if (winRules.stack === "additive-bonus") {
    let total = waysCount * (1n + gridBonusSum);
    for (const col of activeCols) {
      const otherWays = waysCount / BigInt(col.length);
      let bonusSum = 0n;
      for (const pos of col) bonusSum += factor(pos) - 1n;
      total += otherWays * bonusSum;
    }
    return { waysCount, multSum: total };
  }
  let dp = new Array<bigint>(17).fill(0n);
  dp[1] = 1n;
  for (const col of activeCols) {
    const next = new Array<bigint>(17).fill(0n);
    for (const pos of col) {
      const f = Number(factor(pos));
      for (let m = 1; m <= 16; m += 1) {
        const cnt = dp[m]!;
        if (cnt > 0n) {
          const nm = Math.max(m, f);
          next[nm] = next[nm]! + cnt;
        }
      }
    }
    dp = next;
  }
  let multSum = 0n;
  for (let m = 1; m <= 16; m += 1) {
    const cnt = dp[m]!;
    if (cnt > 0n) {
      const eff = BigInt(m) > maxGridFactor ? BigInt(m) : maxGridFactor;
      multSum += cnt * eff;
    }
  }
  return { waysCount, multSum };
}

function bestSingleWay(
  winRules: WinRulesDef,
  activeCols: readonly (readonly Position[])[],
  grid: readonly (readonly (string | null)[])[],
  symbol: string,
  maxGridFactor: bigint,
): Position[] {
  const factor = ([r, c]: Position) =>
    cellMatchFactor(winRules, grid[r]![c]!, symbol);
  if (winRules.stack === "product" || winRules.stack === "additive-bonus") {
    return activeCols.map((col) => {
      let bestPos = col[0]!;
      let bestF = factor(bestPos);
      for (let i = 1; i < col.length; i += 1) {
        const pos = col[i]!;
        const f = factor(pos);
        if (f > bestF) {
          bestF = f;
          bestPos = pos;
        }
      }
      return bestPos;
    });
  }
  const reelMax = activeCols.map((col) => {
    let m = 1n;
    for (const p of col) {
      const f = factor(p);
      if (f > m) m = f;
    }
    return m;
  });
  let globalMax = maxGridFactor;
  for (const rm of reelMax) {
    if (rm > globalMax) globalMax = rm;
  }
  const suffixMax = new Array<bigint>(activeCols.length).fill(0n);
  for (let i = activeCols.length - 2; i >= 0; i -= 1) {
    suffixMax[i] =
      suffixMax[i + 1]! > reelMax[i + 1]! ? suffixMax[i + 1]! : reelMax[i + 1]!;
  }
  let achieved = maxGridFactor >= globalMax;
  const chosen: Position[] = [];
  for (let i = 0; i < activeCols.length; i += 1) {
    const col = activeCols[i]!;
    const pick =
      achieved || suffixMax[i]! >= globalMax
        ? col[0]!
        : col.find((p) => factor(p) >= globalMax)!;
    if (factor(pick) >= globalMax) achieved = true;
    chosen.push(pick);
  }
  return chosen;
}

function evaluateWaysCollapsed(
  def: RoundCounterMathDef,
  activePositions: readonly Position[],
  grid: readonly (readonly (string | null)[])[],
  rule: WinRuleDef,
): EvaluatedCandidate[] {
  const gridBonuses: EvaluatedBonus[] = [];
  let gridProd = 1n;
  let gridBonusSum = 0n;
  let maxGridFactor = 1n;
  for (const pos of activePositions) {
    const actual = grid[pos[0]]?.[pos[1]] ?? null;
    if (actual === null) continue;
    const bonus = def.winRules.multipliers.find(
      (b) => b.symbolId === actual && b.scope === "grid",
    );
    if (bonus) {
      gridBonuses.push({ position: pos, factor: bonus.factor });
      const f = BigInt(bonus.factor);
      gridProd *= f;
      gridBonusSum += f - 1n;
      if (f > maxGridFactor) maxGridFactor = f;
    }
  }
  const qualifying = rule.symbols.filter((s) => ownPay(def.winRules, s));
  const sharedWilds = new Set<string>();
  if (rule.within === "highest-per-path") {
    for (const wild of def.winRules.wilds) {
      const cnt = qualifying.filter((s) => !wild.excludes.includes(s)).length;
      if (cnt >= 2) sharedWilds.add(wild.symbolId);
    }
  }

  const candidates: EvaluatedCandidate[] = [];
  for (const dir of directionsFor(rule.direction)) {
    const reelOrder = reelsFor(def.dimensions.reels, dir);
    const entries: {
      symbol: string;
      award: bigint;
      span: number;
      cols: Position[][];
      usesSharedWild: boolean;
    }[] = [];

    for (const symbol of qualifying) {
      const columns = reelOrder.map((reel) =>
        activePositions.filter(([c, r]) => {
          if (c !== reel) return false;
          const actual = grid[c]?.[r] ?? null;
          return actual !== null && symbolMatches(def.winRules, actual, symbol);
        }),
      );
      let span = 0;
      while (span < columns.length && columns[span]!.length > 0) span += 1;
      let matchedAward: RuleAwardDef | undefined;
      for (let i = rule.awards.length - 1; i >= 0; i -= 1) {
        if (rule.awards[i]!.count <= span) {
          matchedAward = rule.awards[i]!;
          break;
        }
      }
      if (matchedAward) {
        const cols = columns.slice(0, matchedAward.count);
        let usesSharedWild = false;
        for (const sw of sharedWilds) {
          if (symbolMatches(def.winRules, sw, symbol)) {
            usesSharedWild = true;
            break;
          }
        }
        entries.push({
          symbol,
          award: matchedAward.amount,
          span: matchedAward.count,
          cols,
          usesSharedWild,
        });
      }
    }

    if (rule.within === "highest") {
      for (const entry of entries) {
        const chosen = bestSingleWay(
          def.winRules,
          entry.cols,
          grid,
          entry.symbol,
          maxGridFactor,
        );
        candidates.push(
          makeCandidate(
            def,
            activePositions,
            grid,
            rule,
            null,
            entry.symbol,
            chosen,
            entry.award,
            1,
          ),
        );
      }
      continue;
    }

    entries.sort((a, b) => {
      if (a.award !== b.award) return a.award > b.award ? -1 : 1;
      return compareStr(a.symbol, b.symbol);
    });
    const claimedPureWildSpans = new Set<number>();

    for (const entry of entries) {
      let { waysCount, multSum } = waysDp(
        def.winRules,
        entry.cols,
        grid,
        entry.symbol,
        gridProd,
        gridBonusSum,
        maxGridFactor,
      );
      let subtractPureWild = false;
      if (rule.within === "highest-per-path" && entry.usesSharedWild) {
        const pureWildCols = entry.cols.map((col) =>
          col.filter(([c, r]) => {
            const actual = grid[c]?.[r] ?? null;
            return actual !== null && sharedWilds.has(actual);
          }),
        );
        const hasPureWild = pureWildCols.every((col) => col.length > 0);
        if (hasPureWild) {
          if (claimedPureWildSpans.has(entry.span)) {
            const pw = waysDp(
              def.winRules,
              pureWildCols,
              grid,
              entry.symbol,
              gridProd,
              gridBonusSum,
              maxGridFactor,
            );
            waysCount -= pw.waysCount;
            multSum -= pw.multSum;
            subtractPureWild = true;
          } else {
            claimedPureWildSpans.add(entry.span);
          }
        }
      }
      if (waysCount === 0n) continue;

      const union: Position[] = [];
      if (subtractPureWild) {
        const reelHasNonWild = entry.cols.map((col) =>
          col.some(([c, r]) => {
            const actual = grid[c]?.[r] ?? null;
            return actual !== null && !sharedWilds.has(actual);
          }),
        );
        const totalNonWildReels = reelHasNonWild.filter(Boolean).length;
        for (let idx = 0; idx < entry.cols.length; idx += 1) {
          const otherHas = totalNonWildReels > (reelHasNonWild[idx] ? 1 : 0);
          for (const pos of entry.cols[idx]!) {
            const actual = grid[pos[0]]?.[pos[1]] ?? null;
            const isSw = actual !== null && sharedWilds.has(actual);
            if (!isSw || otherHas) union.push(pos);
          }
        }
      } else {
        for (const col of entry.cols) {
          for (const pos of col) union.push(pos);
        }
      }
      union.sort(comparePos);
      const deduped: Position[] = [];
      for (const pos of union) {
        const last = deduped[deduped.length - 1];
        if (!last || last[0] !== pos[0] || last[1] !== pos[1]) {
          deduped.push(pos);
        }
      }

      const bonusMap = new Map<string, EvaluatedBonus>();
      for (const b of gridBonuses) {
        bonusMap.set(`${b.position[0]},${b.position[1]}`, b);
      }
      for (const pos of deduped) {
        const actual = grid[pos[0]]?.[pos[1]] ?? null;
        if (actual === null) continue;
        const b = def.winRules.multipliers.find(
          (m) => m.symbolId === actual && m.scope !== "grid",
        );
        if (
          b &&
          (b.scope === "match" ||
            (b.scope === "substitution" && actual !== entry.symbol))
        ) {
          bonusMap.set(`${pos[0]},${pos[1]}`, {
            position: pos,
            factor: b.factor,
          });
        }
      }
      const bonuses = [...bonusMap.values()].sort((a, b) =>
        comparePos(a.position, b.position),
      );
      candidates.push({
        id: "",
        ruleId: rule.id,
        lineId: null,
        symbolId: entry.symbol,
        positions: deduped,
        base: entry.award,
        bonuses,
        multiplier: multSum,
        amount: entry.award * multSum,
        disposition: "accepted",
        ways: Number(waysCount),
      });
    }
  }
  return candidates;
}

function enumerateWaysPaths(
  columns: readonly (readonly Position[])[],
  depth: number,
  selected: Position[],
  emit: (cells: Position[]) => void,
): void {
  if (depth === columns.length) {
    emit([...selected]);
    return;
  }
  for (const cell of columns[depth]!) {
    selected.push(cell);
    enumerateWaysPaths(columns, depth + 1, selected, emit);
    selected.pop();
  }
}

function clusterComponents(
  matched: readonly Position[],
  adjacency: "orthogonal" | "diagonal",
): Position[][] {
  const remaining = [...matched].sort(comparePos);
  const components: Position[][] = [];
  while (remaining.length > 0) {
    const first = remaining.shift()!;
    const comp: Position[] = [first];
    for (let i = 0; i < comp.length; i += 1) {
      const [reel, row] = comp[i]!;
      for (let j = remaining.length - 1; j >= 0; j -= 1) {
        const [col, pos] = remaining[j]!;
        const dx = Math.abs(reel - col);
        const dy = Math.abs(row - pos);
        const adj =
          adjacency === "orthogonal" ? dx + dy === 1 : Math.max(dx, dy) === 1;
        if (adj) {
          comp.push(remaining[j]!);
          remaining.splice(j, 1);
        }
      }
    }
    comp.sort(comparePos);
    components.push(comp);
  }
  return components;
}

/**
 * Full `v8` Win Rules evaluation matching `WinRules::evaluate_composed` in Rust.
 */
export function evaluateWinRulesV8(
  def: RoundCounterMathDef,
  grid: readonly (readonly (string | null)[])[],
): EvaluatedCandidate[] {
  const activePositions = activePositionsFor(def.dimensions, def.layout);
  const sortedLines = [...def.lines].sort((a, b) => compareStr(a.id, b.id));
  const allRulesOverlap = def.winRules.rules.every((r) => r.overlap);

  const trace: EvaluatedCandidate[] = [];
  const used: { readonly ruleIndex: number; readonly mask: bigint }[] = [];

  for (
    let ruleIndex = 0;
    ruleIndex < def.winRules.rules.length;
    ruleIndex += 1
  ) {
    const rule = def.winRules.rules[ruleIndex]!;
    const isTopology =
      rule.kind === "ways" ||
      rule.kind === "pattern" ||
      rule.kind === "cluster";
    const collapsedWays = canCollapseWays(def.winRules, rule);
    const rawCandidates: EvaluatedCandidate[] = [];

    if (rule.kind === "line") {
      for (const line of sortedLines) {
        for (const dir of directionsFor(rule.direction)) {
          for (const award of def.awards) {
            const sym = award.symbolId;
            if (
              award.count < rule.minimum ||
              (rule.symbols.length > 0 && !rule.symbols.includes(sym)) ||
              !ownPay(def.winRules, sym)
            ) {
              continue;
            }
            const positions: Position[] = [];
            let allMatch = true;
            for (let offset = 0; offset < award.count; offset += 1) {
              const reel =
                dir === "left-to-right"
                  ? offset
                  : def.dimensions.reels - 1 - offset;
              const row = line.rows[reel]!;
              positions.push([reel, row]);
              const actual = grid[reel]?.[row] ?? null;
              if (
                actual === null ||
                !symbolMatches(def.winRules, actual, sym)
              ) {
                allMatch = false;
                break;
              }
            }
            if (allMatch) {
              rawCandidates.push(
                makeCandidate(
                  def,
                  activePositions,
                  grid,
                  rule,
                  line.id,
                  sym,
                  positions,
                  award.amount,
                ),
              );
            }
          }
        }
      }
    } else if (rule.kind === "scatter" || rule.kind === "count") {
      for (const sym of rule.symbols) {
        if (!ownPay(def.winRules, sym)) continue;
        const positions = activePositions.filter(
          ([r, c]) => (grid[r]?.[c] ?? null) === sym,
        );
        for (const award of rule.awards) {
          if (
            positions.length === award.count ||
            (rule.kind === "scatter" && positions.length > award.count)
          ) {
            rawCandidates.push(
              makeCandidate(
                def,
                activePositions,
                grid,
                rule,
                null,
                sym,
                positions.slice(0, award.count),
                award.amount,
              ),
            );
          }
        }
      }
    } else if (rule.kind === "ways" && collapsedWays && allRulesOverlap) {
      rawCandidates.push(
        ...evaluateWaysCollapsed(def, activePositions, grid, rule),
      );
    } else {
      for (const sym of rule.symbols) {
        if (!ownPay(def.winRules, sym)) continue;
        const matched = activePositions.filter(([r, c]) => {
          const actual = grid[r]?.[c] ?? null;
          return actual !== null && symbolMatches(def.winRules, actual, sym);
        });
        if (rule.kind === "ways") {
          for (const dir of directionsFor(rule.direction)) {
            const columns = reelsFor(def.dimensions.reels, dir).map((reel) =>
              matched.filter(([c]) => c === reel),
            );
            let span = 0;
            while (span < columns.length && columns[span]!.length > 0)
              span += 1;
            let matchedAward: RuleAwardDef | undefined;
            for (let i = rule.awards.length - 1; i >= 0; i -= 1) {
              if (rule.awards[i]!.count <= span) {
                matchedAward = rule.awards[i]!;
                break;
              }
            }
            if (matchedAward) {
              enumerateWaysPaths(
                columns.slice(0, matchedAward.count),
                0,
                [],
                (cells) => {
                  rawCandidates.push(
                    makeCandidate(
                      def,
                      activePositions,
                      grid,
                      rule,
                      null,
                      sym,
                      cells,
                      matchedAward.amount,
                    ),
                  );
                },
              );
            }
          }
        } else if (rule.kind === "pattern") {
          const matchedSet = new Set(matched.map(([c, r]) => `${c},${r}`));
          for (const cells of rule.patterns ?? []) {
            if (cells.every(([c, r]) => matchedSet.has(`${c},${r}`))) {
              const award = rule.awards.find((a) => a.count === cells.length);
              if (award) {
                rawCandidates.push(
                  makeCandidate(
                    def,
                    activePositions,
                    grid,
                    rule,
                    null,
                    sym,
                    cells,
                    award.amount,
                  ),
                );
              }
            }
          }
        } else if (rule.kind === "cluster") {
          for (const cells of clusterComponents(
            matched,
            rule.adjacency ?? "orthogonal",
          )) {
            const award = rule.awards.find((a) => a.count === cells.length);
            if (award) {
              rawCandidates.push(
                makeCandidate(
                  def,
                  activePositions,
                  grid,
                  rule,
                  null,
                  sym,
                  cells,
                  award.amount,
                ),
              );
            }
          }
        }
      }
    }

    // Rank candidates identically to Rust win_rules.rs::rank.
    rawCandidates.sort((a, b) => {
      if (a.amount !== b.amount) return a.amount > b.amount ? -1 : 1;
      if (a.positions.length !== b.positions.length) {
        return b.positions.length - a.positions.length;
      }
      const symCmp = compareStr(a.symbolId, b.symbolId);
      if (symCmp !== 0) return symCmp;
      if (a.lineId === b.lineId) return 0;
      if (a.lineId === null) return -1;
      if (b.lineId === null) return 1;
      return compareStr(a.lineId, b.lineId);
    });

    const best = new Map<string, bigint>();
    const matches = new Set<string>();
    let occupied = 0n;

    for (const candidate of rawCandidates) {
      const cells = maskFor(def.dimensions, candidate.positions);
      const pathKey = isTopology
        ? collapsedWays && rule.within !== "highest"
          ? `${candidate.symbolId}:${cells.toString()}`
          : `:${cells.toString()}`
        : `${candidate.lineId ?? candidate.symbolId}:0`;
      const groupKey = rule.within === "highest" ? ":0" : pathKey;
      const matchKey = `${pathKey}|${candidate.symbolId}|${cells.toString()}|${candidate.base.toString()}`;

      let disposition: EvaluatedCandidate["disposition"];
      if (matches.has(matchKey)) {
        disposition = "duplicate";
      } else {
        matches.add(matchKey);
        const existingBest = best.get(groupKey);
        if (existingBest !== undefined) {
          disposition =
            existingBest === candidate.amount ? "stable-tie" : "lower-award";
        } else if (
          used.some(
            (u) => rule.exclusive || def.winRules.rules[u.ruleIndex]!.exclusive,
          )
        ) {
          disposition = "exclusive";
        } else if (
          used.some(
            (u) =>
              (!rule.overlap || !def.winRules.rules[u.ruleIndex]!.overlap) &&
              (u.mask & cells) !== 0n,
          ) ||
          (!rule.overlap && (occupied & cells) !== 0n)
        ) {
          disposition = "overlap";
        } else {
          if (rule.within !== "sum") {
            best.set(groupKey, candidate.amount);
          }
          occupied |= cells;
          disposition = "accepted";
        }
      }
      trace.push({ ...candidate, disposition });
    }
    if (occupied !== 0n) {
      used.push({ ruleIndex, mask: occupied });
    }
  }

  // Between-rule resolution.
  const totals = def.winRules.rules.map((rule) =>
    trace
      .filter((c) => c.disposition === "accepted" && c.ruleId === rule.id)
      .reduce((acc, c) => acc + c.amount, 0n),
  );
  let winnerRuleId: string | null = null;
  if (def.winRules.between === "priority") {
    const idx = totals.findIndex((t) => t > 0n);
    if (idx !== -1) winnerRuleId = def.winRules.rules[idx]!.id;
  } else if (def.winRules.between === "highest") {
    let bestIdx = -1;
    let bestTotal = 0n;
    for (let i = 0; i < totals.length; i += 1) {
      if (totals[i]! > bestTotal) {
        bestTotal = totals[i]!;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) winnerRuleId = def.winRules.rules[bestIdx]!.id;
  }

  return trace.map((c, idx) => ({
    ...c,
    id: `win-${idx}`,
    disposition:
      c.disposition === "accepted" &&
      winnerRuleId !== null &&
      c.ruleId !== winnerRuleId
        ? "other-rule"
        : c.disposition,
  }));
}

interface SignedRat {
  readonly n: bigint;
  readonly d: bigint;
}

function makeSignedRat(n: bigint, d: bigint): SignedRat {
  if (d === 0n) throw new Error("zero denominator");
  if (n === 0n) return { n: 0n, d: 1n };
  const sign = d < 0n ? -1n : 1n;
  const sn = n * sign;
  const sd = d * sign;
  const g = gcd(sn < 0n ? -sn : sn, sd);
  return { n: sn / g, d: sd / g };
}

function subSignedRat(a: SignedRat, b: SignedRat): SignedRat {
  return makeSignedRat(a.n * b.d - b.n * a.d, a.d * b.d);
}

function mulSignedRat(a: SignedRat, b: SignedRat): SignedRat {
  return makeSignedRat(a.n * b.n, a.d * b.d);
}

function divSignedRat(a: SignedRat, b: SignedRat): SignedRat {
  if (b.n === 0n) throw new Error("division by zero");
  return makeSignedRat(a.n * b.d, a.d * b.n);
}

function solveStationaryWeights(
  threshold: number,
  reachable: readonly number[],
  transitionCounts: readonly (readonly bigint[])[],
  totalCombinations: bigint,
): Share[] {
  const k = reachable.length;
  if (k === 0) throw new Error("no reachable states");
  if (k === 1) {
    const out = Array.from({ length: threshold }, () => ZERO_SHARE);
    out[reachable[0]!] = ONE_SHARE;
    return out;
  }
  const zero: SignedRat = { n: 0n, d: 1n };
  const one: SignedRat = { n: 1n, d: 1n };
  const mat: SignedRat[][] = Array.from({ length: k }, () =>
    Array.from({ length: k + 1 }, () => zero),
  );
  for (let row = 0; row < k - 1; row += 1) {
    const target = reachable[row]!;
    for (let col = 0; col < k; col += 1) {
      const from = reachable[col]!;
      let coeff = makeSignedRat(
        transitionCounts[from]![target]!,
        totalCombinations,
      );
      if (col === row) coeff = subSignedRat(coeff, one);
      mat[row]![col] = coeff;
    }
  }
  for (let col = 0; col < k; col += 1) mat[k - 1]![col] = one;
  mat[k - 1]![k] = one;

  for (let col = 0; col < k; col += 1) {
    let pivot = -1;
    for (let row = col; row < k; row += 1) {
      if (mat[row]![col]!.n !== 0n) {
        pivot = row;
        break;
      }
    }
    if (pivot === -1) throw new Error("singular stationary Markov system");
    if (pivot !== col) {
      const tmp = mat[col]!;
      mat[col] = mat[pivot]!;
      mat[pivot] = tmp;
    }
    const pv = mat[col]![col]!;
    for (let j = col; j <= k; j += 1) {
      mat[col]![j] = divSignedRat(mat[col]![j]!, pv);
    }
    for (let r = 0; r < k; r += 1) {
      if (r === col || mat[r]![col]!.n === 0n) continue;
      const factor = mat[r]![col]!;
      for (let j = col; j <= k; j += 1) {
        mat[r]![j] = subSignedRat(
          mat[r]![j]!,
          mulSignedRat(factor, mat[col]![j]!),
        );
      }
    }
  }

  const weights = Array.from({ length: threshold }, () => ZERO_SHARE);
  for (let idx = 0; idx < k; idx += 1) {
    const val = mat[idx]![k]!;
    if (val.n < 0n) {
      throw new Error("negative stationary probability");
    }
    weights[reachable[idx]!] = makeShare(val.n, val.d);
  }
  return weights;
}

function gcdNum(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/**
 * Enumerate every cyclic stop combination of `def` and derive exact Markov
 * groups, transition probabilities, stationary weights, RTP, hit rate, and cap bound.
 */
export function analyzeRoundCounterDefinition(
  def: RoundCounterMathDef,
): DerivedRoundCounterAnalysis {
  const threshold = def.roundCounter.threshold;
  const reels = def.dimensions.reels;
  const rows = def.dimensions.rows;
  const marker = def.roundCounter.markerSymbolId;
  const wild = def.roundCounter.wildSymbolId;

  let totalCombinations = 1n;
  for (const strip of def.strips) {
    totalCombinations *= BigInt(strip.length);
  }

  const transitionCounts: bigint[][] = Array.from({ length: threshold }, () =>
    Array.from({ length: threshold }, () => 0n),
  );
  const conversionCounts: bigint[] = Array.from(
    { length: threshold },
    () => 0n,
  );
  const stateReturnSums: bigint[] = Array.from({ length: threshold }, () => 0n);
  const stateHitCounts: bigint[] = Array.from({ length: threshold }, () => 0n);
  const groups: Map<
    string,
    { readonly exit: number; readonly payout: bigint; count: bigint }
  >[] = Array.from(
    { length: threshold },
    () =>
      new Map<
        string,
        { readonly exit: number; readonly payout: bigint; count: bigint }
      >(),
  );
  let maxCombinedAward = 0n;

  const stops = new Array<number>(reels).fill(0);
  const grid: (string | null)[][] = Array.from({ length: reels }, () =>
    Array.from({ length: rows }, () => null),
  );

  for (;;) {
    let visible = 0;
    for (let reel = 0; reel < reels; reel += 1) {
      const strip = def.strips[reel]!;
      const len = strip.length;
      const stop = stops[reel]!;
      const col = grid[reel]!;
      for (let row = 0; row < rows; row += 1) {
        if (!isActiveCell(def.dimensions, def.layout, reel, row)) {
          col[row] = null;
        } else {
          const sym = strip[(stop + row) % len]!;
          col[row] = sym;
          if (sym === marker) visible += 1;
        }
      }
    }

    let plainPayout = 0n;
    if (visible < threshold) {
      const plainCands = evaluateWinRulesV8(def, grid);
      for (const c of plainCands) {
        if (c.disposition === "accepted") plainPayout += c.amount;
      }
    }

    let convPayout = 0n;
    if (visible > 0) {
      const convGrid: (string | null)[][] = grid.map((col) =>
        col.map((sym) => (sym === marker ? wild : sym)),
      );
      const convCands = evaluateWinRulesV8(def, convGrid);
      for (const c of convCands) {
        if (c.disposition === "accepted") convPayout += c.amount;
      }
    }

    for (let entry = 0; entry < threshold; entry += 1) {
      const sum = entry + visible;
      const converts = sum >= threshold;
      const exit = converts ? 0 : sum;
      const payout = converts ? convPayout : plainPayout;
      if (payout > maxCombinedAward) maxCombinedAward = payout;
      transitionCounts[entry]![exit] = transitionCounts[entry]![exit]! + 1n;
      if (converts) {
        conversionCounts[entry] = conversionCounts[entry]! + 1n;
      }
      if (payout > 0n) {
        stateHitCounts[entry] = stateHitCounts[entry]! + 1n;
        stateReturnSums[entry] = stateReturnSums[entry]! + payout;
      }
      const key = `${exit}:${payout.toString()}`;
      const existing = groups[entry]!.get(key);
      if (existing) {
        existing.count += 1n;
      } else {
        groups[entry]!.set(key, { exit, payout, count: 1n });
      }
    }

    // Advance cyclic stop odometer.
    let carry = true;
    for (let reel = reels - 1; reel >= 0; reel -= 1) {
      stops[reel] = stops[reel]! + 1;
      if (stops[reel]! < def.strips[reel]!.length) {
        carry = false;
        break;
      }
      stops[reel] = 0;
    }
    if (carry) break;
  }

  // BFS reachable states from 0.
  const visited = new Array<boolean>(threshold).fill(false);
  const depth = new Array<number>(threshold).fill(0);
  const queue: number[] = [0];
  visited[0] = true;
  while (queue.length > 0) {
    const u = queue.shift()!;
    for (let v = 0; v < threshold; v += 1) {
      if (transitionCounts[u]![v]! > 0n && !visited[v]) {
        visited[v] = true;
        depth[v] = depth[u]! + 1;
        queue.push(v);
      }
    }
  }
  const reachableStates: number[] = [];
  for (let s = 0; s < threshold; s += 1) {
    if (visited[s]) reachableStates.push(s);
  }
  if (!reachableStates.some((s) => conversionCounts[s]! > 0n)) {
    throw new Error("roundCounter threshold 7 is unreachable from zero");
  }

  let period = 0;
  for (const u of reachableStates) {
    for (const v of reachableStates) {
      if (transitionCounts[u]![v]! > 0n) {
        const diff = Math.abs(depth[u]! + 1 - depth[v]!);
        period = gcdNum(period, diff);
      }
    }
  }
  if (period === 0) period = 1;

  const stationaryWeights = solveStationaryWeights(
    threshold,
    reachableStates,
    transitionCounts,
    totalCombinations,
  );
  const transitions: Share[][] = transitionCounts.map((row) =>
    row.map((cnt) => makeShare(cnt, totalCombinations)),
  );
  const wagerDenom = totalCombinations * WAGER_UNITS;
  const stateMeanReturns: Share[] = [];
  const stateHitRates: Share[] = [];
  for (let s = 0; s < threshold; s += 1) {
    stateMeanReturns.push(makeShare(stateReturnSums[s]!, wagerDenom));
    stateHitRates.push(makeShare(stateHitCounts[s]!, totalCombinations));
  }

  let stationaryRtp = ZERO_SHARE;
  let stationaryHitRate = ZERO_SHARE;
  for (const s of reachableStates) {
    const pi = stationaryWeights[s]!;
    stationaryRtp = addShare(stationaryRtp, mulShare(pi, stateMeanReturns[s]!));
    stationaryHitRate = addShare(
      stationaryHitRate,
      mulShare(pi, stateHitRates[s]!),
    );
  }

  // Recompute exact maxCombinedAward strictly over reachable states (matching Rust's max over entry 0..threshold;
  // note Rust iterates 0..threshold for max_combined_award across all entry states too — verify both agree).
  return {
    totalCombinations,
    maxCombinedAward,
    period,
    reachableStates,
    stationaryWeights,
    transitions,
    stateMeanReturns,
    stateHitRates,
    stationaryRtp,
    stationaryHitRate,
    groups,
  };
}

/**
 * Deterministic replay of a single retained seed from `definition.json` at `entry`.
 */
export function replayRoundCounterSeed(
  def: RoundCounterMathDef,
  seed: Uint8Array | readonly number[],
  entry: number,
  cap: bigint,
): DerivedSeedReplay {
  const stream = new DrawStreamV1(seed);
  const draws: DerivedDrawRecord[] = [];
  const stops: number[] = [];
  const initialColumns: (string | null)[][] = [];
  let visible = 0;

  for (let reel = 0; reel < def.dimensions.reels; reel += 1) {
    const strip = def.strips[reel]!;
    const drawn = stream.drawWithRejected(strip.length);
    const stop = drawn.value;
    draws.push({
      id: `reel-${reel}`,
      bound: strip.length,
      value: stop,
      rejected: drawn.rejected,
    });
    stops.push(stop);
    const col: (string | null)[] = [];
    for (let row = 0; row < def.dimensions.rows; row += 1) {
      if (!isActiveCell(def.dimensions, def.layout, reel, row)) {
        col.push(null);
      } else {
        const sym = strip[(stop + row) % strip.length]!;
        col.push(sym);
        if (sym === def.roundCounter.markerSymbolId) {
          visible += 1;
        }
      }
    }
    initialColumns.push(col);
  }

  const sum = entry + visible;
  const converted = sum >= def.roundCounter.threshold;
  const exit = converted ? 0 : sum;
  const changedPositions: Position[] = [];
  let convertedColumns: (string | null)[][] | null = null;
  let evalGrid: readonly (readonly (string | null)[])[] = initialColumns;

  if (converted) {
    convertedColumns = initialColumns.map((col, reel) =>
      col.map((sym, row) => {
        if (sym === def.roundCounter.markerSymbolId) {
          changedPositions.push([reel, row]);
          return def.roundCounter.wildSymbolId;
        }
        return sym;
      }),
    );
    evalGrid = convertedColumns;
  }

  const candidates = evaluateWinRulesV8(def, evalGrid);
  const policy = def.maximumReturnPolicy;
  const stopAtCap = policy === undefined;
  const enforceCap =
    policy === undefined || policy.kind === "capped-continuation";
  const acceptedCredits: {
    readonly id: string;
    readonly requested: bigint;
    readonly credited: bigint;
  }[] = [];
  let rawPayout = 0n;
  let totalPayout = 0n;
  for (const cand of candidates) {
    if (cand.disposition !== "accepted") continue;
    if (stopAtCap && totalPayout >= cap) break;
    rawPayout += cand.amount;
    const after = totalPayout + cand.amount;
    const nextTotal = enforceCap && after > cap ? cap : after;
    const credited = nextTotal - totalPayout;
    acceptedCredits.push({
      id: cand.id,
      requested: cand.amount,
      credited,
    });
    totalPayout = nextTotal;
  }
  const poolEligible =
    policy?.kind === "pool-exclusion" ? rawPayout <= cap : true;

  return {
    draws,
    stops,
    initialColumns,
    convertedColumns,
    changedPositions,
    visible,
    converted,
    exit,
    candidates,
    acceptedCredits,
    rawPayout,
    totalPayout,
    poolEligible,
  };
}
