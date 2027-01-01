import type { GenerationSettings, SweepParameterKind } from "../runs/client";
import {
  baseWager,
  defaultDimensions,
  maxComposedSteps,
} from "../round-contract/composed";
import { freeSpinsFields } from "../round-contract/free-spins";
import {
  gridCascadeLimit,
  maxGridRepeats,
  maxGridWeight,
} from "../round-contract/grid-effects";
import { maxCellWeight } from "../round-contract/independent";
import { awardUnits } from "../round-contract/resolution-exact";
import { activeCells } from "../round-contract/topology";
import type { WinRules } from "../round-contract/win-rules";
import type { StudioDraft } from "../model/draft";
import {
  decodeLinesDraft,
  linesAuthoringJson,
  type LinesDraft,
} from "../model/lines-draft";
import {
  editModeSection,
  effectiveModeId,
  linesMode,
  modeEditLabel,
  overrideSection,
  resolveModeDraft,
  type ModeOverrideSection,
} from "../model/mode-overrides";
import { applyPayRow, multiplier, readPayCell } from "../model/paytable-model";
import {
  assertReelConstraints,
  countStops,
  reelConstraints,
  type ReelConstraints,
} from "../model/reel-constraints";
import { cellWeightRows } from "../model/reel-source";
import {
  regenerateReel,
  reelWeightRows,
  type ReelWeight,
} from "../model/reel-weighting";
import { feasibilityPlan } from "../runs/feasibility-client";
import { resolveActiveTargets } from "../model/active-targets";
import { buildAllocationLedger } from "../model/lines-allocation";

type Draft = StudioDraft<LinesDraft>;
type Revision = ReturnType<Draft["revision"]["get"]>;

export const sweepBudgets = [64, 256, 512] as const;
export const sweepPointCounts = [3, 5, 7, 9] as const;
export const maxSweepPoints = 10;

export type SweepPointCount = (typeof sweepPointCounts)[number];
export type SweepParameterFamily =
  "awards" | "weights" | "free-spins" | "hold-spin" | "grid-effects";

export const sweepParameterFamilyLabels: Readonly<
  Record<SweepParameterFamily, string>
> = {
  awards: "Paytable & Win Rules",
  weights: "Weights & Reels",
  "free-spins": "Free Spins",
  "hold-spin": "Hold & Spin",
  "grid-effects": "Grid Effects",
};

export type FreeSpinsSweepField =
  | "entryThreshold"
  | "retriggerThreshold"
  | "initialSpins"
  | "retriggerSpins"
  | "multiplierIncrement";

export type HoldSpinSweepField =
  "initialSpins" | "entryThreshold" | "fullGridBonus";

type NonLineRuleKind = Exclude<WinRules["rules"][number]["kind"], "line">;

interface SweepParameterBase {
  readonly kind: SweepParameterKind;
  readonly family: SweepParameterFamily;
  readonly key: string;
  readonly label: string;
  readonly modeId: string;
  readonly overrideSection?: ModeOverrideSection;
  readonly willOverrideSection: boolean;
  readonly symbolId?: string;
  readonly inputKind: "decimal" | "integer";
  readonly unit: string;
  readonly currentValue: string;
  readonly currentLabel: string;
  readonly defaultLower: string;
  readonly defaultUpper: string;
  readonly min?: string;
  readonly max?: string;
  readonly increment?: string;
}

export interface PaytableAwardSweepParameter extends SweepParameterBase {
  readonly kind: "paytable-award";
  readonly family: "awards";
  readonly overrideSection: "paytable";
  readonly symbolId: string;
  readonly cell: { readonly symbolId: string; readonly count: number };
  readonly amount: string;
  readonly increment: string;
  readonly inputKind: "decimal";
}

export interface WinRuleAwardSweepParameter extends SweepParameterBase {
  readonly kind: "win-rule-award";
  readonly family: "awards";
  readonly overrideSection: "winRules";
  readonly ruleId: string;
  readonly ruleKind: NonLineRuleKind;
  readonly count: number;
  readonly inputKind: "decimal";
}

export interface CellWeightSweepParameter extends SweepParameterBase {
  readonly kind: "cell-weight";
  readonly family: "weights";
  readonly overrideSection: "reels";
  readonly symbolId: string;
  readonly inputKind: "integer";
}

export interface ReelStopCountSweepParameter extends SweepParameterBase {
  readonly kind: "reel-stop-count";
  readonly family: "weights";
  readonly overrideSection: "reels";
  readonly symbolId: string;
  readonly reel: number;
  readonly stripLength: number;
  readonly inputKind: "integer";
}

export interface FreeSpinsSweepParameter extends SweepParameterBase {
  readonly kind: "free-spins";
  readonly family: "free-spins";
  readonly modeId: "game";
  readonly field: FreeSpinsSweepField;
  readonly inputKind: "integer";
}

export interface HoldSpinSweepParameter extends SweepParameterBase {
  readonly kind: "hold-spin";
  readonly family: "hold-spin";
  readonly modeId: "game";
  readonly field: HoldSpinSweepField;
  readonly inputKind: "decimal" | "integer";
}

export interface GridEffectsSweepParameter extends SweepParameterBase {
  readonly kind: "grid-effects";
  readonly family: "grid-effects";
  readonly overrideSection: "gridEffects";
  readonly target:
    | { readonly kind: "limit" }
    | { readonly kind: "refill"; readonly symbolId: string };
  readonly inputKind: "integer";
}

export type SweepParameter =
  | PaytableAwardSweepParameter
  | WinRuleAwardSweepParameter
  | CellWeightSweepParameter
  | ReelStopCountSweepParameter
  | FreeSpinsSweepParameter
  | HoldSpinSweepParameter
  | GridEffectsSweepParameter;

const maxAwardUnits = (1n << 64n) - 1n;
const maxU32 = 0xffff_ffff;
const decimalPattern = /^\d{1,14}(?:\.\d{1,6})?$/u;
const integerPattern = /^\d+$/u;
const sweepLabelMaxChars = 160;
const sweepLabelMaxBytes = 512;
const controlCharsPattern = /\p{Cc}/gu;
const utf8Encoder = new TextEncoder();

function sanitizeSweepLabel(raw: string, fallback = "Parameter"): string {
  const cleaned = raw
    .replace(controlCharsPattern, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const base = cleaned || fallback;
  let out = "";
  let chars = 0;
  let bytes = 0;
  for (const ch of base) {
    if (chars >= sweepLabelMaxChars) break;
    const chBytes = utf8Encoder.encode(ch).byteLength;
    if (bytes + chBytes > sweepLabelMaxBytes) break;
    out += ch;
    chars += 1;
    bytes += chBytes;
  }
  return out.trim() || fallback;
}

function sweepSymbolName(symbol: {
  readonly id: string;
  readonly name: string;
}): string {
  return sanitizeSweepLabel(symbol.name, symbol.id);
}

const winRuleKindLabels: Readonly<Record<NonLineRuleKind, string>> = {
  ways: "Ways",
  cluster: "Cluster",
  scatter: "Scatter",
  count: "Count",
  pattern: "Pattern",
};

export function hasAppliedRoundTargets(value: LinesDraft) {
  return Boolean(value.targets.roundTargets?.length);
}

function parseDecimalUnits(input: string, allowZero = false): bigint {
  const trimmed = input.trim();
  if (!decimalPattern.test(trimmed)) {
    throw new Error(
      allowZero
        ? "Enter non-negative values with up to six decimal places."
        : "Enter positive awards with up to six decimal places.",
    );
  }
  const [whole = "0", tail = ""] = trimmed.split(".");
  const exact = BigInt(whole + tail.padEnd(6, "0"));
  if (exact > maxAwardUnits) {
    throw new Error(
      "An award must be at most 18446744073709.551615× the paid-round wager.",
    );
  }
  if (!allowZero && exact <= 0n) {
    throw new Error("Enter positive awards with up to six decimal places.");
  }
  return exact;
}

function parseInteger(input: string, label: string): number {
  const trimmed = input.trim();
  if (!integerPattern.test(trimmed)) {
    throw new Error(`Enter whole numbers for ${label}.`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} exceeds the supported integer range.`);
  }
  return value;
}

function ceilStep(value: bigint, step: bigint): bigint {
  return ((value + step - 1n) / step) * step;
}

function floorStep(value: bigint, step: bigint): bigint {
  return (value / step) * step;
}

function defaultIntBounds(
  current: number,
  min: number,
  max: number,
  preferredDelta: number,
): { readonly lower: string; readonly upper: string } {
  const delta = Math.max(1, preferredDelta);
  let lower = Math.max(min, current - delta);
  let upper = Math.min(max, current + delta);
  if (lower === upper) {
    if (upper < max) upper = Math.min(max, current + delta);
    else if (lower > min) lower = Math.max(min, current - delta);
  }
  return { lower: String(lower), upper: String(upper) };
}

function defaultPaytableBounds(
  current: bigint,
  step: bigint,
  minStr: string | undefined,
  maxStr: string | undefined,
): { readonly lower: string; readonly upper: string } {
  const minBound =
    minStr !== undefined
      ? ceilStep(BigInt(awardUnits([minStr], "exact")), step)
      : step;
  const maxBound =
    maxStr !== undefined
      ? floorStep(BigInt(awardUnits([maxStr], "exact")), step)
      : maxAwardUnits;
  const delta = current >= step * 4n ? step * 2n : step;
  let low = current - delta >= minBound ? current - delta : minBound;
  let high = current + delta <= maxBound ? current + delta : maxBound;
  if (low > current) low = current;
  if (high < current) high = current;
  if (low === high) {
    if (current + step <= maxBound) high = current + step;
    else if (current - step >= minBound) low = current - step;
  }
  return { lower: multiplier(low), upper: multiplier(high) };
}

/**
 * Symbol drops pays a longer run the difference, so an award may not leave the
 * range set by the same symbol's next shorter and longer runs.
 */
function boundedByRuns(
  draft: LinesDraft,
  cell: { readonly symbolId: string; readonly count: number },
  rule:
    | { readonly min?: string | undefined; readonly max?: string | undefined }
    | undefined,
): { readonly min?: string; readonly max?: string } {
  const units = (value: string) => BigInt(awardUnits([value], "exact"));
  const runs = draft.awards
    .filter(({ symbolId }) => symbolId === cell.symbolId)
    .sort((a, b) => a.count - b.count)
    .flatMap(({ symbolId, count }) => {
      const { amount } = readPayCell(draft, { symbolId, count });
      return amount ? [{ count, amount }] : [];
    });
  const shorter = runs.filter(({ count }) => count < cell.count).at(-1);
  const longer = runs.find(({ count }) => count > cell.count);
  const min = [rule?.min, shorter?.amount]
    .filter((value) => value !== undefined)
    .sort((a, b) => (units(a) < units(b) ? 1 : -1))[0];
  const max = [rule?.max, longer?.amount]
    .filter((value) => value !== undefined)
    .sort((a, b) => (units(a) > units(b) ? 1 : -1))[0];
  return {
    ...(min !== undefined && { min }),
    ...(max !== undefined && { max }),
  };
}

function defaultDecimalAwardBounds(current: bigint): {
  readonly lower: string;
  readonly upper: string;
} {
  const step =
    current >= 1_000_000n ? 100_000n : current >= 100_000n ? 10_000n : 1n;
  const rawDelta = current / 5n;
  const delta = rawDelta >= step ? floorStep(rawDelta, step) : step;
  const low = current > delta ? current - delta : 1n;
  const high =
    current + delta <= maxAwardUnits ? current + delta : maxAwardUnits;
  return { lower: multiplier(low), upper: multiplier(high) };
}

function cyclicStopMax(length: number, rule: ReelWeight): number {
  return Math.min(
    Math.floor((length * rule.maxVisible) / 3),
    Math.floor(length / (rule.minSeparation + 1)),
    rule.maxStack < length
      ? Math.floor((length * rule.maxStack) / (rule.maxStack + 1))
      : length,
  );
}

function cyclicStopBounds(
  resolvedDraft: LinesDraft,
  reel: number,
  symbolId: string,
): { readonly min: number; readonly max: number; readonly current: number } {
  const strip = resolvedDraft.strips[reel];
  if (!strip) throw new Error("Choose an existing reel.");
  const length = strip.length;
  const constraints = reelConstraints(resolvedDraft, reel);
  const lockedCounts = new Map(
    constraints.counts.map((lock) => [lock.symbolId, lock.count]),
  );
  const pinned = new Map<string, number>();
  for (const lock of resolvedDraft.lockedStops ?? []) {
    if (lock.reel !== reel) continue;
    const id = strip[lock.stop];
    if (id !== undefined) pinned.set(id, (pinned.get(id) ?? 0) + 1);
  }
  const rows = reelWeightRows(resolvedDraft, reel);
  const targetRow = rows.find((row) => row.symbolId === symbolId);
  if (!targetRow) throw new Error("Choose an enabled symbol.");

  const targetPinned = pinned.get(symbolId) ?? 0;
  const targetCyclicMax = cyclicStopMax(length, targetRow);
  let otherMinSum = 0;
  let otherMaxSum = 0;
  for (const row of rows) {
    if (row.symbolId === symbolId) continue;
    const exact = lockedCounts.get(row.symbolId);
    const pinCount = pinned.get(row.symbolId) ?? 0;
    if (exact !== undefined) {
      otherMinSum += exact;
      otherMaxSum += exact;
    } else {
      otherMinSum += pinCount;
      otherMaxSum += row.weight === 0 ? pinCount : cyclicStopMax(length, row);
    }
  }
  const min = Math.max(targetPinned, length - otherMaxSum);
  const max = Math.min(targetCyclicMax, length - otherMinSum);
  const current = countStops(strip, symbolId);
  return { min, max, current };
}

function formatSweepPointValue(
  parameter: SweepParameter,
  rawValue: bigint,
): {
  readonly value: string;
  readonly valueLabel: string;
  readonly numericValue: number;
  readonly units?: string;
} {
  switch (parameter.kind) {
    case "paytable-award":
    case "win-rule-award": {
      const text = multiplier(rawValue);
      return {
        value: text,
        valueLabel: `${text}×`,
        numericValue: Number(text),
        units: rawValue.toString(),
      };
    }
    case "hold-spin": {
      if (parameter.field === "fullGridBonus") {
        const text = rawValue === 0n ? "0" : multiplier(rawValue);
        return {
          value: text,
          valueLabel: rawValue === 0n ? "0× (off)" : `${text}×`,
          numericValue: Number(text),
          units: rawValue.toString(),
        };
      }
      const n = Number(rawValue);
      const label =
        parameter.field === "initialSpins"
          ? `${n} ${n === 1 ? "respin" : "respins"}`
          : `${n} ${n === 1 ? "symbol" : "symbols"}`;
      return { value: String(n), valueLabel: label, numericValue: n };
    }
    case "cell-weight": {
      const n = Number(rawValue);
      return { value: String(n), valueLabel: String(n), numericValue: n };
    }
    case "reel-stop-count": {
      const n = Number(rawValue);
      return {
        value: String(n),
        valueLabel: `${n} ${n === 1 ? "stop" : "stops"}`,
        numericValue: n,
      };
    }
    case "free-spins": {
      const n = Number(rawValue);
      let valueLabel: string;
      switch (parameter.field) {
        case "entryThreshold":
        case "retriggerThreshold":
          valueLabel = `${n} ${n === 1 ? "symbol" : "symbols"}`;
          break;
        case "initialSpins":
        case "retriggerSpins":
          valueLabel = `${n} ${n === 1 ? "spin" : "spins"}`;
          break;
        case "multiplierIncrement":
          valueLabel = `+${n}×`;
          break;
      }
      return { value: String(n), valueLabel, numericValue: n };
    }
    case "grid-effects": {
      const n = Number(rawValue);
      return {
        value: String(n),
        valueLabel:
          parameter.target.kind === "limit"
            ? `${n} ${n === 1 ? "repeat" : "repeats"}`
            : String(n),
        numericValue: n,
      };
    }
  }
}

function activeCellCount(draft: LinesDraft): number {
  return draft.winRules?.layout
    ? activeCells(draft.winRules.layout).length
    : defaultDimensions.reels * defaultDimensions.rows;
}

function freeSpinsMaxMultiplierIncrement(draft: LinesDraft): number {
  const fs = draft.freeSpins;
  if (!fs) return 0;
  const resolved = resolveModeDraft(draft, fs.modeId);
  const cascadeLimit = resolved.draft.gridEffects
    ? gridCascadeLimit(resolved.draft.gridEffects)
    : 0;
  const composedSteps =
    fs.stepOn === "cascade" && fs.resetPerSpin
      ? cascadeLimit
      : maxComposedSteps;
  // readFreeSpins enforces initial + 4096 * increment <= maxU32 in addition to composed steps.
  const effectiveSteps = Math.max(4096, composedSteps);
  return Math.max(
    0,
    Math.floor((maxU32 - fs.initialMultiplier) / effectiveSteps),
  );
}

export function sweepParameters(
  draft: LinesDraft,
  modeId: string = linesMode.id,
): SweepParameter[] {
  const activeMode = effectiveModeId(draft, modeId);
  const resolved = resolveModeDraft(draft, activeMode);
  const resolvedDraft = resolved.draft;
  const isChild = resolved.isChild;
  const enabledSymbols = draft.symbols.filter((symbol) => symbol.enabled);
  const symbolsById = new Map(enabledSymbols.map((s) => [s.id, s]));
  const result: SweepParameter[] = [];

  // 1a. Paytable awards (active mode)
  for (const { symbolId, count } of resolvedDraft.awards) {
    const symbol = symbolsById.get(symbolId);
    const cell = { symbolId, count };
    const pay = readPayCell(resolvedDraft, cell);
    if (!symbol || !pay.amount || pay.policy === "Locked") continue;
    const currentUnits = BigInt(awardUnits([pay.amount], "exact"));
    const stepUnits = BigInt(awardUnits([pay.increment], "exact"));
    const { min, max } = resolvedDraft.gridEffects?.symbolDrops
      ? boundedByRuns(resolvedDraft, cell, pay.rule)
      : (pay.rule ?? {});
    const defaults = defaultPaytableBounds(currentUnits, stepUnits, min, max);
    result.push({
      kind: "paytable-award",
      family: "awards",
      key: `paytable:${symbolId}:${count}`,
      label: sanitizeSweepLabel(
        `${sweepSymbolName(symbol)} · ${count} matches`,
        `paytable:${symbolId}:${count}`,
      ),
      modeId: resolved.modeId,
      overrideSection: "paytable",
      willOverrideSection: isChild && resolved.inherited.paytable,
      symbolId,
      cell,
      amount: pay.amount,
      increment: pay.increment,
      inputKind: "decimal",
      unit: "×",
      currentValue: pay.amount,
      currentLabel: `${pay.amount}×`,
      defaultLower: defaults.lower,
      defaultUpper: defaults.upper,
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
    });
  }

  // 1b. Non-line Win Rule awards (active mode)
  for (const rule of resolvedDraft.winRules?.rules ?? []) {
    if (rule.kind === "line") continue;
    const ruleKind: NonLineRuleKind = rule.kind;
    for (const award of rule.awards) {
      const currentUnits = BigInt(award.amount);
      const currentText = multiplier(currentUnits);
      const defaults = defaultDecimalAwardBounds(currentUnits);
      result.push({
        kind: "win-rule-award",
        family: "awards",
        key: `win-rule:${rule.id}:${award.count}`,
        label: sanitizeSweepLabel(
          `${winRuleKindLabels[ruleKind]} (${rule.id}) · ${award.count} matches`,
          `win-rule:${rule.id}:${award.count}`,
        ),
        modeId: resolved.modeId,
        overrideSection: "winRules",
        willOverrideSection: isChild && resolved.inherited.winRules,
        ruleId: rule.id,
        ruleKind,
        count: award.count,
        inputKind: "decimal",
        unit: "×",
        currentValue: currentText,
        currentLabel: `${currentText}×`,
        defaultLower: defaults.lower,
        defaultUpper: defaults.upper,
        min: "0.000001",
        increment: "0.000001",
      });
    }
  }

  // 2a. Independent cell weights (active mode when source === "independent")
  if (resolvedDraft.source === "independent") {
    const rows = cellWeightRows(resolvedDraft);
    const weightBySymbol = new Map(rows);
    for (const symbol of enabledSymbols) {
      if (symbol.weight.policy === "Locked") continue;
      const current = weightBySymbol.get(symbol.id) ?? symbol.weight.value;
      const otherPositive = rows.some(
        ([id, weight]) => id !== symbol.id && weight > 0,
      );
      const min = otherPositive ? 0 : 1;
      const max = maxCellWeight;
      if (min >= max) continue;
      const defaults = defaultIntBounds(
        current,
        min,
        max,
        Math.max(2, Math.round(current * 0.25)),
      );
      result.push({
        kind: "cell-weight",
        family: "weights",
        key: `cell-weight:${symbol.id}`,
        label: sanitizeSweepLabel(
          `${sweepSymbolName(symbol)} · cell weight`,
          `cell-weight:${symbol.id}`,
        ),
        modeId: resolved.modeId,
        overrideSection: "reels",
        willOverrideSection: isChild && resolved.inherited.reels,
        symbolId: symbol.id,
        inputKind: "integer",
        unit: "weight",
        currentValue: String(current),
        currentLabel: String(current),
        defaultLower: defaults.lower,
        defaultUpper: defaults.upper,
        min: String(min),
        max: String(max),
        increment: "1",
      });
    }
  } else if (
    !resolvedDraft.gridEffects?.reelShift &&
    !resolvedDraft.gridEffects?.symbolDrops
  ) {
    // 2b. Cyclic per-reel symbol stop counts (active mode when source === "cyclic")
    for (let reel = 0; reel < resolvedDraft.strips.length; reel++) {
      const strip = resolvedDraft.strips[reel];
      if (!strip) continue;
      const lockedSymbols = new Set(
        reelConstraints(resolvedDraft, reel).counts.map((c) => c.symbolId),
      );
      for (const symbol of enabledSymbols) {
        if (lockedSymbols.has(symbol.id)) continue;
        const { min, max, current } = cyclicStopBounds(
          resolvedDraft,
          reel,
          symbol.id,
        );
        if (min >= max || current < min || current > max) continue;
        const defaults = defaultIntBounds(
          current,
          min,
          max,
          Math.max(1, Math.min(2, Math.floor((max - min) / 2))),
        );
        result.push({
          kind: "reel-stop-count",
          family: "weights",
          key: `reel-stop:${reel}:${symbol.id}`,
          label: sanitizeSweepLabel(
            `Reel ${reel + 1} · ${sweepSymbolName(symbol)} stops`,
            `reel-stop:${reel}:${symbol.id}`,
          ),
          modeId: resolved.modeId,
          overrideSection: "reels",
          willOverrideSection: isChild && resolved.inherited.reels,
          symbolId: symbol.id,
          reel,
          stripLength: strip.length,
          inputKind: "integer",
          unit: "stops",
          currentValue: String(current),
          currentLabel: `${current} ${current === 1 ? "stop" : "stops"}`,
          defaultLower: defaults.lower,
          defaultUpper: defaults.upper,
          min: String(min),
          max: String(max),
          increment: "1",
        });
      }
    }
  }

  const maxThreshold = Math.min(15, activeCellCount(draft));

  // 3. Free Spins parameters (game-level when draft.freeSpins is set).
  // A symbol conversion fixes all of these rules.
  if (draft.freeSpins && !draft.freeSpins.conversion) {
    const fs = draft.freeSpins;
    const maxMultInc = freeSpinsMaxMultiplierIncrement(draft);
    const fsSpecs: readonly {
      readonly field: FreeSpinsSweepField;
      readonly label: string;
      readonly current: number;
      readonly min: number;
      readonly max: number;
      readonly delta: number;
      readonly unit: string;
      readonly format: (n: number) => string;
    }[] = [
      {
        field: "entryThreshold",
        label: "Free Spins · Entry threshold",
        current: fs.entryThreshold,
        min: freeSpinsFields.entryThreshold.min,
        max: maxThreshold,
        delta: 1,
        unit: "symbols",
        format: (n) => `${n} ${n === 1 ? "symbol" : "symbols"}`,
      },
      {
        field: "retriggerThreshold",
        label: "Free Spins · Retrigger threshold",
        current: fs.retriggerThreshold,
        min: freeSpinsFields.retriggerThreshold.min,
        max: maxThreshold,
        delta: 1,
        unit: "symbols",
        format: (n) => `${n} ${n === 1 ? "symbol" : "symbols"}`,
      },
      {
        field: "initialSpins",
        label: "Free Spins · Starting spins",
        current: fs.initialSpins,
        min: freeSpinsFields.initialSpins.min,
        max: freeSpinsFields.initialSpins.max,
        delta: Math.max(2, Math.round(fs.initialSpins * 0.25)),
        unit: "spins",
        format: (n) => `${n} ${n === 1 ? "spin" : "spins"}`,
      },
      {
        field: "retriggerSpins",
        label: "Free Spins · Extra spins",
        current: fs.retriggerSpins,
        min: freeSpinsFields.retriggerSpins.min,
        max: freeSpinsFields.retriggerSpins.max,
        delta: Math.max(1, Math.round(fs.retriggerSpins * 0.25)),
        unit: "spins",
        format: (n) => `${n} ${n === 1 ? "spin" : "spins"}`,
      },
      {
        field: "multiplierIncrement",
        label: "Free Spins · Multiplier increment",
        current: fs.multiplierIncrement,
        min: freeSpinsFields.multiplierIncrement.min,
        max: maxMultInc,
        delta: Math.max(1, Math.min(2, Math.max(1, fs.multiplierIncrement))),
        unit: "×",
        format: (n) => `+${n}×`,
      },
    ];
    for (const spec of fsSpecs) {
      if (spec.min >= spec.max) continue;
      const defaults = defaultIntBounds(
        spec.current,
        spec.min,
        spec.max,
        spec.delta,
      );
      result.push({
        kind: "free-spins",
        family: "free-spins",
        key: `free-spins:${spec.field}`,
        label: sanitizeSweepLabel(spec.label, `free-spins:${spec.field}`),
        modeId: "game",
        willOverrideSection: false,
        symbolId: fs.symbolId,
        field: spec.field,
        inputKind: "integer",
        unit: spec.unit,
        currentValue: String(spec.current),
        currentLabel: spec.format(spec.current),
        defaultLower: defaults.lower,
        defaultUpper: defaults.upper,
        min: String(spec.min),
        max: String(spec.max),
        increment: "1",
      });
    }
  }

  // 4. Hold & Spin parameters (game-level when draft.holdSpin is set)
  if (draft.holdSpin) {
    const hs = draft.holdSpin;
    const spinsDefaults = defaultIntBounds(
      hs.initialSpins,
      1,
      maxComposedSteps,
      1,
    );
    result.push({
      kind: "hold-spin",
      family: "hold-spin",
      key: "hold-spin:initialSpins",
      label: sanitizeSweepLabel(
        "Hold & Spin · Starting respins",
        "hold-spin:initialSpins",
      ),
      modeId: "game",
      willOverrideSection: false,
      symbolId: hs.symbolId,
      field: "initialSpins",
      inputKind: "integer",
      unit: "respins",
      currentValue: String(hs.initialSpins),
      currentLabel: `${hs.initialSpins} ${hs.initialSpins === 1 ? "respin" : "respins"}`,
      defaultLower: spinsDefaults.lower,
      defaultUpper: spinsDefaults.upper,
      min: "1",
      max: String(maxComposedSteps),
      increment: "1",
    });

    if (maxThreshold > 1) {
      const threshDefaults = defaultIntBounds(
        hs.entryThreshold,
        1,
        maxThreshold,
        1,
      );
      result.push({
        kind: "hold-spin",
        family: "hold-spin",
        key: "hold-spin:entryThreshold",
        label: sanitizeSweepLabel(
          "Hold & Spin · Entry threshold",
          "hold-spin:entryThreshold",
        ),
        modeId: "game",
        willOverrideSection: false,
        symbolId: hs.symbolId,
        field: "entryThreshold",
        inputKind: "integer",
        unit: "symbols",
        currentValue: String(hs.entryThreshold),
        currentLabel: `${hs.entryThreshold} ${hs.entryThreshold === 1 ? "symbol" : "symbols"}`,
        defaultLower: threshDefaults.lower,
        defaultUpper: threshDefaults.upper,
        min: "1",
        max: String(maxThreshold),
        increment: "1",
      });
    }

    const bonusUnits =
      hs.fullGridBonus !== undefined ? BigInt(hs.fullGridBonus) : 0n;
    const bonusText = bonusUnits === 0n ? "0" : multiplier(bonusUnits);
    const bonusLower =
      bonusUnits === 0n
        ? "0"
        : multiplier(
            bonusUnits > bonusUnits / 2n ? bonusUnits - bonusUnits / 2n : 0n,
          );
    const bonusUpper =
      bonusUnits === 0n
        ? "100"
        : multiplier(
            bonusUnits +
              (bonusUnits / 2n > 0n ? bonusUnits / 2n : 1_000_000n) <=
              maxAwardUnits
              ? bonusUnits +
                  (bonusUnits / 2n > 0n ? bonusUnits / 2n : 1_000_000n)
              : maxAwardUnits,
          );
    result.push({
      kind: "hold-spin",
      family: "hold-spin",
      key: "hold-spin:fullGridBonus",
      label: sanitizeSweepLabel(
        "Hold & Spin · Full-grid bonus",
        "hold-spin:fullGridBonus",
      ),
      modeId: "game",
      willOverrideSection: false,
      symbolId: hs.symbolId,
      field: "fullGridBonus",
      inputKind: "decimal",
      unit: "×",
      currentValue: bonusText,
      currentLabel: bonusUnits === 0n ? "0× (off)" : `${bonusText}×`,
      defaultLower: bonusLower,
      defaultUpper: bonusUpper,
      min: "0",
      increment: "0.000001",
    });
  }

  // 5. Grid Effects parameters (active mode when resolved gridEffects is present)
  if (resolvedDraft.gridEffects) {
    const ge = resolvedDraft.gridEffects;
    if (ge.repeat !== "none" && !ge.untilNoWin) {
      const defaults = defaultIntBounds(ge.limit, 1, maxGridRepeats, 2);
      const repeatName = ge.repeat === "cascade" ? "Cascade" : "Respin";
      result.push({
        kind: "grid-effects",
        family: "grid-effects",
        key: "grid-effects:limit",
        label: sanitizeSweepLabel(
          `Grid Effects · ${repeatName} limit`,
          "grid-effects:limit",
        ),
        modeId: resolved.modeId,
        overrideSection: "gridEffects",
        willOverrideSection: isChild && resolved.inherited.gridEffects,
        target: { kind: "limit" },
        inputKind: "integer",
        unit: "repeats",
        currentValue: String(ge.limit),
        currentLabel: `${ge.limit} ${ge.limit === 1 ? "repeat" : "repeats"}`,
        defaultLower: defaults.lower,
        defaultUpper: defaults.upper,
        min: "1",
        max: String(maxGridRepeats),
        increment: "1",
      });
    }
    if (ge.refill && ge.refill.length > 0) {
      for (const [symbolId, weight] of ge.refill) {
        const symbol = symbolsById.get(symbolId);
        const defaults = defaultIntBounds(
          weight,
          1,
          maxGridWeight,
          Math.max(1, Math.round(weight * 0.5)),
        );
        result.push({
          kind: "grid-effects",
          family: "grid-effects",
          key: `grid-effects:refill:${symbolId}`,
          label: sanitizeSweepLabel(
            `Grid refill · ${symbol ? sweepSymbolName(symbol) : symbolId} weight`,
            `grid-effects:refill:${symbolId}`,
          ),
          modeId: resolved.modeId,
          overrideSection: "gridEffects",
          willOverrideSection: isChild && resolved.inherited.gridEffects,
          symbolId,
          target: { kind: "refill", symbolId },
          inputKind: "integer",
          unit: "weight",
          currentValue: String(weight),
          currentLabel: String(weight),
          defaultLower: defaults.lower,
          defaultUpper: defaults.upper,
          min: "1",
          max: String(maxGridWeight),
          increment: "1",
        });
      }
    }
  }

  return result;
}

function buildQuantizedGrid(
  low: bigint,
  cur: bigint,
  high: bigint,
  pointCount: number,
  step: bigint,
): { readonly values: readonly bigint[]; readonly centerIndex: number } {
  if (low < cur && cur < high && pointCount < 3) {
    throw new Error(
      "Choose at least 3 sweep points when the current value is between the two bounds.",
    );
  }
  const quantize = (raw: bigint) => {
    if (step <= 1n) return raw;
    const rounded = ((raw * 2n + step) / (2n * step)) * step;
    if (rounded < low) return low;
    if (rounded > high) return high;
    return rounded;
  };
  const set = new Set<bigint>([low, cur, high]);
  if (low === cur || high === cur) {
    const intervals = BigInt(pointCount - 1);
    const span = high - low;
    for (let i = 1; i < pointCount - 1; i++) {
      const raw = low + (span * BigInt(i) * 2n + intervals) / (2n * intervals);
      set.add(quantize(raw));
    }
  } else {
    const leftSpan = cur - low;
    const totalSpan = high - low;
    const rawLeft = Number(
      (leftSpan * BigInt(pointCount - 1) * 2n + totalSpan) / (2n * totalSpan),
    );
    const leftSteps = Math.max(1, Math.min(pointCount - 2, rawLeft));
    const rightSteps = pointCount - 1 - leftSteps;
    for (let i = 1; i < leftSteps; i++) {
      const raw =
        low +
        (leftSpan * BigInt(i) * 2n + BigInt(leftSteps)) /
          (2n * BigInt(leftSteps));
      set.add(quantize(raw));
    }
    const rightSpan = high - cur;
    for (let j = 1; j < rightSteps; j++) {
      const raw =
        cur +
        (rightSpan * BigInt(j) * 2n + BigInt(rightSteps)) /
          (2n * BigInt(rightSteps));
      set.add(quantize(raw));
    }
  }
  const values = [...set].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const centerIndex = values.indexOf(cur);
  if (values.length < 2 || values.length > maxSweepPoints || centerIndex < 0) {
    throw new Error("Could not construct a valid sweep point grid.");
  }
  return { values, centerIndex };
}

function mutateResolvedDraft(
  resolvedDraft: LinesDraft,
  parameter: SweepParameter,
  rawValue: bigint,
): LinesDraft {
  switch (parameter.kind) {
    case "paytable-award": {
      const value = multiplier(rawValue);
      return applyPayRow(
        resolvedDraft,
        parameter.cell.symbolId,
        new Map([[parameter.cell.count, value]]),
      );
    }
    case "win-rule-award": {
      const winRules = resolvedDraft.winRules;
      if (!winRules) throw new Error("Win Rules are not enabled.");
      let matched = false;
      const rules = winRules.rules.map((rule) => {
        if (rule.id !== parameter.ruleId) return rule;
        return {
          ...rule,
          awards: rule.awards.map((award) => {
            if (award.count !== parameter.count) return award;
            matched = true;
            return { ...award, amount: rawValue.toString() };
          }),
        };
      });
      if (!matched)
        throw new Error("The selected Win Rule award was not found.");
      return {
        ...resolvedDraft,
        winRules: { ...winRules, rules },
      };
    }
    case "cell-weight": {
      const weight = Number(rawValue);
      const nextRows = cellWeightRows(resolvedDraft).map(
        ([id, existing]): readonly [string, number] =>
          id === parameter.symbolId ? [id, weight] : [id, existing],
      );
      if (!nextRows.some(([, w]) => w > 0)) {
        throw new Error("Enter at least one positive independent weight.");
      }
      return {
        ...resolvedDraft,
        cellWeights: nextRows,
      };
    }
    case "reel-stop-count": {
      const targetCount = Number(rawValue);
      const { min, max } = cyclicStopBounds(
        resolvedDraft,
        parameter.reel,
        parameter.symbolId,
      );
      if (targetCount < min || targetCount > max) {
        throw new Error(
          `Reel ${parameter.reel + 1} stop count must be between ${min} and ${max} under current locks and cyclic limits.`,
        );
      }
      const existing = reelConstraints(resolvedDraft, parameter.reel);
      const tempRule: ReelConstraints = {
        ...existing,
        counts: [
          ...existing.counts.filter((c) => c.symbolId !== parameter.symbolId),
          { symbolId: parameter.symbolId, count: targetCount },
        ],
      };
      const tempConstraints: ReelConstraints[] = [
        ...(resolvedDraft.reelConstraints ?? []).filter(
          (r) => r.reel !== parameter.reel,
        ),
        tempRule,
      ];
      const draftWithTempLock: LinesDraft = {
        ...resolvedDraft,
        reelConstraints: tempConstraints,
      };
      const regenerated = regenerateReel(
        draftWithTempLock,
        parameter.reel,
        reelWeightRows(resolvedDraft, parameter.reel),
      );
      const nextStrip = regenerated.strips[parameter.reel];
      if (
        !nextStrip ||
        countStops(nextStrip, parameter.symbolId) !== targetCount
      ) {
        throw new Error(
          `Reel ${parameter.reel + 1} could not reach ${targetCount} stops under current locks and cyclic limits.`,
        );
      }
      // Verify all reel constraints (including the temporary target count lock) before releasing it.
      assertReelConstraints(regenerated);
      if (resolvedDraft.reelConstraints === undefined) {
        const cleaned = { ...regenerated };
        delete cleaned.reelConstraints;
        return cleaned;
      }
      return {
        ...regenerated,
        reelConstraints: resolvedDraft.reelConstraints,
      };
    }
    case "grid-effects": {
      const ge = resolvedDraft.gridEffects;
      if (!ge) throw new Error("Grid Effects are not enabled in this mode.");
      if (parameter.target.kind === "limit") {
        return {
          ...resolvedDraft,
          gridEffects: { ...ge, limit: Number(rawValue) },
        };
      }
      const targetSymbolId = parameter.target.symbolId;
      if (!ge.refill)
        throw new Error("Grid refill weights are not configured.");
      let matched = false;
      const refill = ge.refill.map(([id, weight]): [string, number] => {
        if (id !== targetSymbolId) return [id, weight];
        matched = true;
        return [id, Number(rawValue)];
      });
      if (!matched)
        throw new Error("The selected grid refill symbol was not found.");
      return {
        ...resolvedDraft,
        gridEffects: { ...ge, refill },
      };
    }
    case "free-spins":
    case "hold-spin":
      return resolvedDraft;
  }
}

function applySweepParameterValue(
  draft: LinesDraft,
  parameter: SweepParameter,
  rawValue: bigint,
): LinesDraft {
  if (parameter.kind === "free-spins") {
    if (!draft.freeSpins) throw new Error("Free Spins is not enabled.");
    return {
      ...draft,
      freeSpins: {
        ...draft.freeSpins,
        [parameter.field]: Number(rawValue),
      },
    };
  }
  if (parameter.kind === "hold-spin") {
    if (!draft.holdSpin) throw new Error("Hold & Spin is not enabled.");
    if (parameter.field === "fullGridBonus") {
      const nextHoldSpin = { ...draft.holdSpin };
      if (rawValue === 0n) {
        delete nextHoldSpin.fullGridBonus;
      } else {
        nextHoldSpin.fullGridBonus = rawValue.toString();
      }
      return { ...draft, holdSpin: nextHoldSpin };
    }
    return {
      ...draft,
      holdSpin: {
        ...draft.holdSpin,
        [parameter.field]: Number(rawValue),
      },
    };
  }
  const section = parameter.overrideSection;
  let next = draft;
  if (parameter.modeId !== linesMode.id) {
    next = overrideSection(next, parameter.modeId, section);
  }
  return editModeSection(next, parameter.modeId, section, (resolvedDraft) =>
    mutateResolvedDraft(resolvedDraft, parameter, rawValue),
  );
}

function resolveLiveParameter(
  source: LinesDraft,
  parameter: SweepParameter,
): SweepParameter {
  const modeScope =
    parameter.modeId === "game" ? linesMode.id : parameter.modeId;
  const live = sweepParameters(source, modeScope).find(
    (candidate) =>
      candidate.key === parameter.key && candidate.modeId === parameter.modeId,
  );
  if (!live) {
    if (parameter.kind === "paytable-award") {
      throw new Error("Choose an enabled award that is unlocked.");
    }
    throw new Error(
      "The selected sweep parameter is unavailable or locked in this draft.",
    );
  }
  return live;
}

export function previewSweep(
  source: Revision,
  parameter: SweepParameter,
  lower: string,
  upper: string,
  pointCount: number,
  seedBudget: number,
) {
  if (!sweepBudgets.some((budget) => budget === seedBudget)) {
    throw new Error("Choose a supported sweep budget.");
  }
  if (
    !Number.isInteger(pointCount) ||
    pointCount < 2 ||
    pointCount > maxSweepPoints
  ) {
    throw new Error(`Choose between 2 and ${maxSweepPoints} sweep points.`);
  }
  const live = resolveLiveParameter(source.value, parameter);

  let low: bigint;
  let high: bigint;
  let current: bigint;
  let step = 1n;

  if (live.inputKind === "decimal") {
    const allowZero =
      live.kind === "hold-spin" && live.field === "fullGridBonus";
    low = parseDecimalUnits(lower, allowZero);
    high = parseDecimalUnits(upper, allowZero);
    current =
      live.currentValue === "0" && allowZero
        ? 0n
        : BigInt(awardUnits([live.currentValue], "exact"));
    if (low > current || current > high || low >= high) {
      throw new Error(
        "Bounds must include the current value with lower strictly less than upper.",
      );
    }
    if (live.kind === "paytable-award") {
      step = BigInt(awardUnits([live.increment], "exact"));
      if (low % step !== 0n || high % step !== 0n) {
        throw new Error(
          `Bounds must be multiples of the ${live.increment}× increment.`,
        );
      }
    }
  } else {
    const lowInt = parseInteger(lower, live.label);
    const highInt = parseInteger(upper, live.label);
    const curInt = parseInteger(live.currentValue, live.label);
    const minInt = live.min !== undefined ? Number(live.min) : 0;
    const maxInt =
      live.max !== undefined ? Number(live.max) : Number.MAX_SAFE_INTEGER;
    if (lowInt < minInt || highInt > maxInt) {
      if (live.kind === "reel-stop-count") {
        throw new Error(
          `Reel ${live.reel + 1} stop count must be between ${minInt} and ${maxInt} under current locks and cyclic limits.`,
        );
      }
      throw new Error(`${live.label} must be between ${minInt} and ${maxInt}.`);
    }
    if (lowInt > curInt || curInt > highInt || lowInt >= highInt) {
      throw new Error(
        "Bounds must include the current value with lower strictly less than upper.",
      );
    }
    low = BigInt(lowInt);
    high = BigInt(highInt);
    current = BigInt(curInt);
  }

  const { values, centerIndex } = buildQuantizedGrid(
    low,
    current,
    high,
    pointCount,
    step,
  );

  const points = values.map((rawValue, index) => ({
    ...formatSweepPointValue(live, rawValue),
    rawValue,
    isCenter: index === centerIndex,
  }));

  const settings: GenerationSettings = {
    // The fixed prefix makes every sweep point use the same seed ordinals and
    // permits a byte-for-byte reproduction of the center.
    seedPrefix: Array<number>(24).fill(0),
    seedBudget,
    maxRetained: seedBudget,
    evidenceSeeds: 0,
    enumerationLimit: 10_000,
  };

  return {
    source,
    parameter: live,
    modeId: live.modeId,
    points,
    centerIndex,
    requestedPointCount: pointCount,
    deduplicated: points.length < pointCount,
    settings,
    seedCost: points.length * seedBudget,
  };
}

export function prepareSweep(
  source: Revision,
  parameter: SweepParameter,
  lower: string,
  upper: string,
  pointCount: number,
  seedBudget: number,
  approvedRevision?: Revision,
) {
  const payoutOnly = hasAppliedRoundTargets(source.value);
  if (payoutOnly && approvedRevision !== source) {
    throw new Error(
      "Choose payout-only sweep to proceed with complete-round targets applied.",
    );
  }
  const setup = previewSweep(
    source,
    parameter,
    lower,
    upper,
    pointCount,
    seedBudget,
  );
  const points = setup.points.map((point) => ({
    ...point,
    authoring: point.isCenter
      ? linesAuthoringJson(source.value)
      : linesAuthoringJson(
          decodeLinesDraft(
            applySweepParameterValue(
              source.value,
              setup.parameter,
              point.rawValue,
            ),
          ),
        ),
  }));
  const activeTargets = resolveActiveTargets(source.value);
  const planLedger = buildAllocationLedger(
    activeTargets.mix,
    activeTargets.capWarning !== undefined ? baseWager : activeTargets.wager,
  );

  return { ...setup, points, payoutOnly, plan: feasibilityPlan(planLedger) };
}

export type PreparedSweep = ReturnType<typeof prepareSweep>;
export type SweepPoint = PreparedSweep["points"][number];

export async function runSweep(
  points: readonly SweepPoint[],
  signal: AbortSignal,
  run: (point: SweepPoint, index: number) => Promise<unknown>,
) {
  for (const [index, point] of points.entries()) {
    if (signal.aborted) break;
    await run(point, index);
  }
}

function adoptEditLabel(draft: LinesDraft, parameter: SweepParameter): string {
  const baseLabel =
    parameter.kind === "paytable-award"
      ? "Adopt swept award"
      : `Adopt swept ${parameter.label}`;
  if (parameter.modeId === "game" || parameter.modeId === linesMode.id) {
    return baseLabel;
  }
  return modeEditLabel(draft, parameter.modeId, baseLabel);
}

export function adoptSweepPoint(
  draft: Draft,
  sweep: PreparedSweep,
  pointIndex: number,
  status: string,
) {
  if (
    !Number.isInteger(pointIndex) ||
    pointIndex < 0 ||
    pointIndex >= sweep.points.length
  ) {
    throw new Error("Choose a completed sweep point.");
  }
  if (pointIndex === sweep.centerIndex) {
    throw new Error("The center point already matches the current draft.");
  }
  if (status !== "succeeded") {
    throw new Error("Choose a completed sweep point.");
  }
  const target = sweep.points[pointIndex];
  if (!target) {
    throw new Error("Choose a completed sweep point.");
  }
  if (draft.pending.get() || draft.revision.get() !== sweep.source) {
    throw new Error("The draft changed. Preview a new sweep before adopting.");
  }
  const label = adoptEditLabel(draft.revision.get().value, sweep.parameter);
  draft.edit(label, (value) =>
    decodeLinesDraft(
      applySweepParameterValue(value, sweep.parameter, target.rawValue),
    ),
  );
}
