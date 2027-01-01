import { Button } from "@slotbench/ui/button";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  composedEvaluatorVersion,
  conversionSpins,
  conversionStageMarkers,
  conversionStages,
  conversionStageSpins,
  conversionTriggerMarkers,
  defaultDimensions,
  maxComposedSteps,
} from "../round-contract/composed";
import type { GridDimensions } from "../round-contract/composed";
import { RoundPlayer } from "../round-player/player";
import { readFeatureTestPlayback, readPlayback } from "../round-player/source";
import type { RoundPlayback } from "../round-player/source";
import { resolveLines } from "../round-contract/resolution";
import {
  activeCells,
  fullLayoutFor,
  isActive,
  isFullLayout,
} from "../round-contract/topology";
import type { Layout } from "../round-contract/topology";
import { ensure } from "../round-contract/wire";
import { sendStudioRequest } from "../auth/service-transport";
import {
  formatRoundFailureMessage,
  readRoundFailureDetail,
} from "../runs/client";
import { draftDimensions } from "../model/grid-dimensions";
import { activeLines, linesAuthoringJson } from "../model/lines-draft";
import type {
  DraftFreeSpinsConfig,
  LinesDraft,
  LinesSymbol,
} from "../model/lines-draft";
import { resolveModeDraft } from "../model/mode-overrides";
import { pluralizeSymbol } from "../model/symbol-label";
import { emitTourEvent } from "../stage-kit/signals";
import { SymbolGlyph } from "../stage-kit/symbol-glyph";

const maxSampleSpins = 12;
/** Markers on each sample spin: uneven, and enough to cross all four stages. */
const sampleConversionMarkers = [1, 2, 0, 3, 0, 1, 2, 3] as const;

export interface SampleRuleBreakdown {
  readonly label: string;
  readonly amount: number;
}

export interface SampleFeatureFrame {
  readonly index: number;
  readonly triggerCount: number;
  readonly grid: readonly (LinesSymbol | undefined)[];
  readonly baseWin: number;
  readonly multiplier: number;
  readonly spinWin: number;
  readonly roundTotal: number;
  readonly spinsLeft: number;
  readonly retriggers: number;
  /** Set only for a symbol conversion feature. */
  readonly conversion?: { readonly progress: number; readonly stage: number };
  readonly breakdown: readonly SampleRuleBreakdown[];
  readonly summary: string;
}

export function formatSampleMultiplier(amount: number): string {
  const rounded = Number(amount.toFixed(4));
  return `${rounded}×`;
}

function parseAwardAmount(multiplier: string): number {
  const parsed = Number(multiplier);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

const classicTriggerSlots = [
  0, 12, 4, 9, 13, 2, 10, 14, 1, 11, 3, 8, 5, 6, 7,
] as const;

function spreadTriggerSlots(
  dimensions: GridDimensions,
  layout: Layout,
  reserved: ReadonlySet<number>,
): readonly number[] {
  const { reels, rows } = dimensions;
  if (reels === 5 && rows === 3 && isFullLayout(layout, dimensions)) {
    return classicTriggerSlots;
  }
  const activeIndices: number[] = [];
  for (let row = 0; row < rows; row++) {
    for (let reel = 0; reel < reels; reel++) {
      if (isActive(layout, [reel, row])) {
        activeIndices.push(row * reels + reel);
      }
    }
  }
  const preferred = activeIndices.filter((idx) => !reserved.has(idx));
  const trailing = activeIndices.filter((idx) => reserved.has(idx));
  const spread: number[] = [];
  const stride = Math.max(1, Math.floor(preferred.length / 3));
  const seen = new Set<number>();
  for (let offset = 0; offset < stride; offset++) {
    for (let i = offset; i < preferred.length; i += stride) {
      const idx = preferred[i];
      if (idx !== undefined && !seen.has(idx)) {
        seen.add(idx);
        spread.push(idx);
      }
    }
  }
  for (const idx of trailing) {
    if (!seen.has(idx)) {
      seen.add(idx);
      spread.push(idx);
    }
  }
  return spread;
}

function buildSampleGrid(
  spinIndex: number,
  triggerCount: number,
  trigger: LinesSymbol,
  others: readonly LinesSymbol[],
  dimensions: GridDimensions,
  layout: Layout,
): readonly (LinesSymbol | undefined)[] {
  const { reels, rows } = dimensions;
  const totalCells = reels * rows;
  const pool = others.length > 0 ? others : [trigger];
  const cells: (LinesSymbol | undefined)[] = Array.from(
    { length: totalCells },
    (_, cell) => {
      const reel = cell % reels;
      const row = Math.floor(cell / reels);
      if (!isActive(layout, [reel, row])) return undefined;
      const pick = (spinIndex * 2 + cell + row * 2) % pool.length;
      return pool[pick];
    },
  );
  // Seed a clean 3-of-a-kind middle row on most free spins so multiplier scaling is visible.
  const midRow = Math.floor(rows / 2);
  const winCols = Math.min(3, reels);
  const reserved = new Set<number>();
  for (let col = 0; col < winCols; col++) {
    if (isActive(layout, [col, midRow])) {
      reserved.add(midRow * reels + col);
    }
  }
  if (spinIndex > 0 && spinIndex % 3 !== 0) {
    const winSymbol =
      pool[
        spinIndex % 2 === 1 ? Math.min(2, pool.length - 1) : pool.length - 1
      ];
    for (const idx of reserved) {
      cells[idx] = winSymbol;
    }
  }
  const slots = spreadTriggerSlots(dimensions, layout, reserved);
  const placed = Math.min(triggerCount, slots.length);
  for (let i = 0; i < placed; i++) {
    const slot = slots[i];
    if (slot !== undefined) cells[slot] = trigger;
  }
  return cells;
}

function evaluateSampleGrid(
  value: LinesDraft,
  grid: readonly (LinesSymbol | undefined)[],
  trigger: LinesSymbol,
  dimensions: GridDimensions,
  layout: Layout,
): {
  readonly baseWin: number;
  readonly breakdown: readonly SampleRuleBreakdown[];
} {
  const { reels } = dimensions;
  const awardMap = new Map<string, number>();
  for (const award of value.awards) {
    awardMap.set(
      `${award.symbolId}:${award.count}`,
      parseAwardAmount(award.multiplier),
    );
  }
  const enabledLines = activeLines(value.lines);
  let lineWin = 0;
  for (const line of enabledLines) {
    const firstRow = line.rows[0];
    if (firstRow === undefined || !isActive(layout, [0, firstRow])) continue;
    const first = grid[firstRow * reels];
    if (!first) continue;
    let count = 1;
    while (count < reels) {
      const row = line.rows[count];
      if (row === undefined || !isActive(layout, [count, row])) break;
      const cell = grid[row * reels + count];
      if (!cell || cell.id !== first.id) break;
      count += 1;
    }
    const matchedAward = awardMap.get(`${first.id}:${count}`);
    if (matchedAward !== undefined) {
      lineWin += matchedAward;
    }
  }
  const breakdown: SampleRuleBreakdown[] = [
    { label: "Line wins", amount: lineWin },
  ];
  let extraWin = 0;
  if (value.winRules) {
    for (const rule of value.winRules.rules) {
      if (rule.kind === "scatter") {
        const matchSet = new Set(
          rule.symbols.length > 0 ? rule.symbols : [trigger.id],
        );
        const count = grid.filter(
          (cell) => cell !== undefined && matchSet.has(cell.id),
        ).length;
        const qualifying = rule.awards
          .filter((entry) => count >= entry.count)
          .at(-1);
        const amount =
          count >= rule.minimum && qualifying
            ? Number(qualifying.amount) / 1_000_000
            : 0;
        breakdown.push({ label: rule.id, amount });
        extraWin += amount;
      }
    }
  }
  const resolveHighest = value.winRules?.between === "highest";
  const baseWin = resolveHighest
    ? Math.max(0, ...breakdown.map((entry) => entry.amount))
    : lineWin + extraWin;
  return { baseWin, breakdown };
}

/** Stage crossings replace the sample retrigger of other Free Spins. */
function buildConversionFrames(
  value: LinesDraft,
  sources: readonly string[],
  destinationId: string,
  marker: LinesSymbol,
  paidTriggerCount: number,
): readonly SampleFeatureFrame[] {
  const dimensions = draftDimensions(value);
  const layout = value.winRules?.layout ?? fullLayoutFor(dimensions);
  const activeCount = activeCells(layout).length;
  const others = value.symbols.filter(
    ({ enabled, id }) => enabled && id !== marker.id,
  );
  const destination = value.symbols.find(({ id }) => id === destinationId);
  const name = (id: string) =>
    value.symbols.find((symbol) => symbol.id === id)?.name ?? id;
  const frames: SampleFeatureFrame[] = [];
  let spinsLeft = 0;
  let progress = 0;
  let roundTotal = 0;

  for (let k = 0; k === 0 || spinsLeft > 0; k++) {
    const triggerCount = Math.min(
      k === 0
        ? paidTriggerCount
        : sampleConversionMarkers[(k - 1) % sampleConversionMarkers.length]!,
      activeCount,
    );
    const shown = buildSampleGrid(
      k,
      triggerCount,
      marker,
      others,
      dimensions,
      layout,
    );
    const notes: string[] = [];
    let grid = shown;
    let conversion: SampleFeatureFrame["conversion"];
    if (k === 0) {
      if (triggerCount >= conversionTriggerMarkers) {
        spinsLeft = conversionSpins;
        notes.push(`Awarded ${spinsLeft} free spins.`);
      } else {
        notes.push(
          `Trigger needs ${conversionTriggerMarkers} ${pluralizeSymbol(marker.name, conversionTriggerMarkers)}.`,
        );
      }
    } else {
      spinsLeft -= 1;
      const before = Math.floor(progress / conversionStageMarkers);
      progress = Math.min(
        progress + triggerCount,
        conversionStages * conversionStageMarkers,
      );
      const stage = Math.floor(progress / conversionStageMarkers);
      conversion = { progress, stage };
      const added = (stage - before) * conversionStageSpins;
      spinsLeft += added;
      const unlocked = sources.slice(0, stage);
      grid = shown.map((symbol) =>
        symbol && unlocked.includes(symbol.id) ? destination : symbol,
      );
      notes.push(
        `${progress} of ${conversionStages * conversionStageMarkers} markers.`,
      );
      if (added > 0) notes.push(`New stage added ${added} spins.`);
      if (unlocked.length > 0)
        notes.push(
          `${unlocked.map(name).join(", ")} ${unlocked.length === 1 ? "shows" : "show"} as ${name(destinationId)}.`,
        );
      const next = sources[stage];
      if (next !== undefined) notes.push(`Next: ${name(next)}.`);
    }
    if (spinsLeft === 0) notes.push("Round complete.");
    const { baseWin, breakdown } = evaluateSampleGrid(
      value,
      grid,
      marker,
      dimensions,
      layout,
    );
    roundTotal += baseWin;
    frames.push({
      index: k,
      triggerCount,
      grid,
      baseWin,
      multiplier: 1,
      spinWin: baseWin,
      roundTotal,
      spinsLeft,
      retriggers: 0,
      ...(conversion && { conversion }),
      breakdown,
      summary: notes.join(" "),
    });
  }
  return frames;
}

export function buildSampleFeatureFrames(
  value: LinesDraft,
  config: DraftFreeSpinsConfig,
  paidTriggerCount: number,
): readonly SampleFeatureFrame[] {
  const dimensions = draftDimensions(value);
  const layout = value.winRules?.layout ?? fullLayoutFor(dimensions);
  const activeCount = activeCells(layout).length;
  const enabled = value.symbols.filter(({ enabled }) => enabled);
  const trigger =
    enabled.find(({ id }) => id === config.symbolId) ??
    value.symbols.find(({ id }) => id === config.symbolId) ??
    enabled[0] ??
    value.symbols[0];
  if (!trigger) return [];
  if (config.conversion) {
    return buildConversionFrames(
      value,
      config.conversion.sources,
      config.conversion.destination,
      trigger,
      paidTriggerCount,
    );
  }
  const others = enabled.filter(({ id }) => id !== trigger.id);
  const frames: SampleFeatureFrame[] = [];
  let spinsLeft = 0;
  let nextMultiplier = config.initialMultiplier;
  let retriggers = 0;
  let roundTotal = 0;
  const triggerPlural = pluralizeSymbol(trigger.name, config.entryThreshold);

  for (
    let k = 0;
    (k === 0 || spinsLeft > 0) && frames.length <= maxSampleSpins;
    k++
  ) {
    const triggerCount =
      k === 0
        ? Math.min(paidTriggerCount, activeCount)
        : retriggers === 0 && k === Math.min(config.initialSpins, 2)
          ? Math.min(config.retriggerThreshold, activeCount)
          : k % 3 === 1
            ? Math.min(1, activeCount)
            : 0;
    const grid = buildSampleGrid(
      k,
      triggerCount,
      trigger,
      others,
      dimensions,
      layout,
    );
    const { baseWin, breakdown } = evaluateSampleGrid(
      value,
      grid,
      trigger,
      dimensions,
      layout,
    );
    const multiplier = k === 0 ? 1 : nextMultiplier;
    const spinWin = baseWin * multiplier;
    roundTotal += spinWin;
    const notes: string[] = [];

    if (k === 0) {
      if (triggerCount >= config.entryThreshold) {
        spinsLeft = config.initialSpins;
        nextMultiplier = config.initialMultiplier;
        notes.push(
          `Awarded ${spinsLeft} free ${spinsLeft === 1 ? "spin" : "spins"}.`,
        );
      } else {
        notes.push(`Trigger needs ${config.entryThreshold} ${triggerPlural}.`);
      }
    } else {
      spinsLeft -= 1;
      const updatedMultiplier = nextMultiplier + config.multiplierIncrement;
      if (
        retriggers === 0 &&
        triggerCount >= config.retriggerThreshold &&
        frames.length + spinsLeft < maxSampleSpins
      ) {
        spinsLeft += config.retriggerSpins;
        retriggers += 1;
        notes.push(
          `Retrigger added ${config.retriggerSpins} ${config.retriggerSpins === 1 ? "spin" : "spins"}.`,
        );
      }
      if (spinsLeft > 0 && updatedMultiplier !== multiplier) {
        notes.push(`Next multiplier ${updatedMultiplier}×.`);
      }
      nextMultiplier = updatedMultiplier;
    }
    if (spinsLeft === 0) {
      notes.push("Round complete.");
    } else if (frames.length === maxSampleSpins) {
      notes.push(`Sample preview capped at ${maxSampleSpins} free spins.`);
    }

    frames.push({
      index: k,
      triggerCount,
      grid,
      baseWin,
      multiplier,
      spinWin,
      roundTotal,
      spinsLeft,
      retriggers,
      breakdown,
      summary: notes.join(" ") || "Continue with the remaining spins.",
    });
  }

  return frames;
}

export function FeatureSampleReplay({
  config,
  triggerSymbol,
  dimensions = defaultDimensions,
  layout,
  frames,
  step,
  playing,
  onStep,
  onTogglePlay,
}: {
  config: DraftFreeSpinsConfig;
  triggerSymbol: LinesSymbol;
  dimensions?: GridDimensions;
  layout?: Layout;
  frames: readonly SampleFeatureFrame[];
  step: number;
  playing: boolean;
  onStep: (next: number) => void;
  onTogglePlay: () => void;
}) {
  const end = Math.max(0, frames.length - 1);
  const clampedStep = Math.min(step, end);
  const frame = frames[clampedStep];
  if (!frame) return null;

  const { reels, rows } = dimensions;
  const effectiveLayout = layout ?? fullLayoutFor(dimensions);
  const dense = reels >= 6 || rows >= 5;
  const triggerLabel = pluralizeSymbol(triggerSymbol.name, frame.triggerCount);
  const spinLabel = frame.spinsLeft === 1 ? "spin" : "spins";

  return (
    <div
      className="studio-feature-replay"
      role="region"
      aria-label="Free Spins sample replay"
    >
      <div className="studio-feature-row">
        <b>{clampedStep === 0 ? "Paid spin" : `Free spin ${clampedStep}`}</b>
        <span className="studio-feature-little">
          {frame.triggerCount} {triggerLabel} · {frame.spinsLeft} {spinLabel}{" "}
          left
        </span>
      </div>
      <div
        className="studio-feature-grid"
        data-dense={dense ? "true" : undefined}
        style={
          {
            "--grid-reels": reels,
            "--grid-rows": rows,
          } as CSSProperties
        }
        role="img"
        aria-label={`${reels} by ${rows} sample grid, ${frame.triggerCount} ${triggerLabel}`}
      >
        {frame.grid.map((symbol, index) => {
          const reel = index % reels;
          const row = Math.floor(index / reels);
          const active = isActive(effectiveLayout, [reel, row]);
          return (
            <div
              key={index}
              data-inactive={!active ? "true" : undefined}
              className={`studio-feature-tile${!active ? " is-inactive" : symbol?.id === config.symbolId ? " is-trigger" : ""}`}
            >
              {active && symbol && <SymbolGlyph symbol={symbol} />}
            </div>
          );
        })}
      </div>
      <div className="studio-feature-statebar">
        <div>
          <small>Spin award</small>
          <b>{formatSampleMultiplier(frame.spinWin)}</b>
        </div>
        <div>
          <small>Multiplier</small>
          <b>{frame.multiplier}×</b>
        </div>
        <div>
          <small>Round total</small>
          <b>{formatSampleMultiplier(frame.roundTotal)}</b>
        </div>
      </div>
      <div className="studio-feature-simlog">
        <b>
          {formatSampleMultiplier(frame.baseWin)} × {frame.multiplier} ={" "}
          {formatSampleMultiplier(frame.spinWin)}
        </b>
        <p>{frame.summary}</p>
      </div>
      <div className="studio-feature-playbar">
        <Button
          type="button"
          variant="secondary"
          wrap
          disabled={clampedStep === 0}
          onClick={() => onStep(clampedStep - 1)}
        >
          ← Back
        </Button>
        <Button
          type="button"
          variant="primary"
          wrap
          disabled={end === 0}
          onClick={onTogglePlay}
        >
          {playing ? "Pause" : clampedStep === end ? "Replay" : "Play"}
        </Button>
        <Button
          type="button"
          variant="secondary"
          wrap
          data-tour="features-test-step"
          disabled={clampedStep === end}
          onClick={() => onStep(clampedStep + 1)}
        >
          Step →
        </Button>
      </div>
      <p className="studio-feature-hint">
        Sample grids · No seed search. Awards use the current Win Rules.
      </p>
    </div>
  );
}

export function FeatureTest({ value }: { value: LinesDraft }) {
  const [pending, setPending] = useState(false);
  const [playback, setPlayback] = useState<RoundPlayback>();
  const [error, setError] = useState("");
  const [enterFsOnForcedGrid, setEnterFsOnForcedGrid] = useState(false);
  const [enterHsOnForcedGrid, setEnterHsOnForcedGrid] = useState(false);
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);
  const config = value.freeSpins;
  const holdSpin = value.holdSpin;
  const featureGridEffects = config
    ? resolveModeDraft(value, config.modeId).draft.gridEffects
    : undefined;
  const holdSpinGridEffects = holdSpin
    ? resolveModeDraft(value, holdSpin.modeId).draft.gridEffects
    : undefined;
  const hasGridEffects = Boolean(
    value.gridEffects || featureGridEffects || holdSpinGridEffects,
  );
  const canForceGrid =
    hasGridEffects &&
    !value.gridEffects?.reelShift &&
    !value.gridEffects?.symbolDrops;
  const fsSymbolName = value.symbols.find(
    ({ id }) => id === config?.symbolId,
  )?.name;
  const hsSymbolName = value.symbols.find(
    ({ id }) => id === holdSpin?.symbolId,
  )?.name;

  type TestScenario =
    | "seeded"
    | "forced-retrigger"
    | "forced-hold-spin"
    | "forced-hold-spin-full"
    | "forced-both"
    | "forced-grid";

  async function run(
    seedNumber: number,
    scenario: TestScenario,
    symbol: FormDataEntryValue | null,
    alsoEnterFs: boolean,
    alsoEnterHs: boolean,
  ) {
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setError("");
    setPlayback(undefined);
    emitTourEvent({ type: "features:test-step" });
    const forced = scenario !== "seeded";
    try {
      const bytes = new Uint8Array(32);
      new DataView(bytes.buffer).setUint32(28, seedNumber);
      const draft = linesAuthoringJson(value);
      const parsedDraft: unknown = JSON.parse(draft);
      const isV8 =
        typeof parsedDraft === "object" &&
        parsedDraft !== null &&
        "evaluatorVersion" in parsedDraft &&
        parsedDraft.evaluatorVersion === composedEvaluatorVersion;
      const optionParts: string[] = [];
      if (scenario === "forced-grid" && typeof symbol === "string") {
        optionParts.push(`"forcedSymbol":${JSON.stringify(symbol)}`);
        if (isV8) {
          const enterModes: string[] = [];
          if (config && alsoEnterFs) enterModes.push(config.modeId);
          if (holdSpin && alsoEnterHs) enterModes.push(holdSpin.modeId);
          if (enterModes.length > 0) {
            optionParts.push(
              `"forceEnterFeatures":${JSON.stringify(enterModes)}`,
            );
          }
        }
      } else if (scenario === "forced-retrigger" && isV8 && config) {
        optionParts.push(
          `"forceEnterFeatures":[${JSON.stringify(config.modeId)}]`,
        );
        // A conversion never retriggers, so force a stage on that spin.
        optionParts.push(
          config.conversion
            ? `"forceStageCrossing":true`
            : `"forceFinalSpinRetrigger":true`,
        );
      } else if (scenario === "forced-hold-spin" && isV8 && holdSpin) {
        optionParts.push(
          `"forceEnterFeatures":[${JSON.stringify(holdSpin.modeId)}]`,
        );
        optionParts.push(`"forceFinalSpinReset":true`);
      } else if (scenario === "forced-hold-spin-full" && isV8 && holdSpin) {
        optionParts.push(
          `"forceEnterFeatures":[${JSON.stringify(holdSpin.modeId)}]`,
        );
        optionParts.push(`"forceHoldSpinFullGrid":true`);
      } else if (scenario === "forced-both" && isV8 && config && holdSpin) {
        optionParts.push(
          `"forceEnterFeatures":${JSON.stringify([config.modeId, holdSpin.modeId])}`,
        );
      }
      const forcedOptions =
        optionParts.length > 0 ? `,${optionParts.join(",")}` : "";
      const expectedExecution = {
        stepLimit: isV8 ? maxComposedSteps : 4096,
        cap: value.targets.cap,
        policy: value.maximumReturnPolicy,
      };
      const body = `{"draft":${draft},"seed":${JSON.stringify(Array.from(bytes))},"rules":{"stepLimit":${expectedExecution.stepLimit},"cap":"${expectedExecution.cap.toString()}"}${forced ? ',"includeExecutionEvidence":true' : ""}${forcedOptions}}`;
      const response = await sendStudioRequest(
        forced ? "/api/studio/feature-test" : "/api/studio/seeded-round",
        body,
        controller.signal,
      );
      const data: unknown = await response.json();
      if (!response.ok) {
        const problem =
          typeof data === "object" && data !== null && "error" in data
            ? data.error
            : null;
        const baseMessage =
          problem &&
          typeof problem === "object" &&
          "message" in problem &&
          typeof problem.message === "string"
            ? problem.message
            : "The round could not be completed.";
        throw new Error(
          formatRoundFailureMessage(
            baseMessage,
            readRoundFailureDetail(problem),
          ),
        );
      }
      if (forced) {
        setPlayback(
          readFeatureTestPlayback(
            data,
            expectedExecution,
            isV8
              ? "forced-composed"
              : scenario === "forced-grid"
                ? "forced-grid-effects"
                : "forced-final-spin",
            value.winRules?.layout,
          ),
        );
      } else {
        const { mathHash } = await resolveLines(draft);
        ensure(
          typeof data === "object" &&
            data !== null &&
            "snapshotId" in data &&
            data.snapshotId === mathHash,
          "The replay does not match the current math hash.",
        );
        setPlayback(
          readPlayback({
            kind: "natural",
            protocol: "seeded-v1",
            round: data,
            expectedExecution,
            ...(value.winRules?.layout !== undefined && {
              layout: value.winRules.layout,
            }),
          }),
        );
      }
    } catch (problem) {
      if (!controller.signal.aborted)
        setError(
          problem instanceof Error
            ? problem.message
            : "The round could not be completed.",
        );
    } finally {
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <div
      className={`studio-feature-test${config ? " studio-preview-line" : ""}`}
    >
      {config && (
        <p className="studio-feature-notice">
          {config.conversion
            ? `Entry needs ${conversionTriggerMarkers} ${fsSymbolName} symbols, and every ${conversionStageMarkers} collected in Free Spins unlock a stage.`
            : `Entry needs ${config.entryThreshold} ${fsSymbolName} symbols and a retrigger needs ${config.retriggerThreshold}.`}
        </p>
      )}
      {holdSpin && (
        <p className="studio-feature-notice">
          Hold &amp; Spin enters on {holdSpin.entryThreshold} {hsSymbolName}{" "}
          symbols with {holdSpin.initialSpins} resetting{" "}
          {holdSpin.initialSpins === 1 ? "respin" : "respins"}
          {holdSpin.carryTriggerHolds ? " and carried trigger coins" : ""}.
        </p>
      )}
      <form
        className="studio-feature-seed-form"
        onSubmit={(event) => {
          event.preventDefault();
          const fields = new FormData(
            event.currentTarget,
            event.nativeEvent.submitter,
          );
          const rawScenario = fields.get("scenario");
          const scenario: TestScenario =
            rawScenario === "forced-grid" ||
            rawScenario === "forced-retrigger" ||
            rawScenario === "forced-hold-spin" ||
            rawScenario === "forced-hold-spin-full" ||
            rawScenario === "forced-both"
              ? rawScenario
              : "seeded";
          void run(
            Number(fields.get("seed")),
            scenario,
            fields.get("symbol"),
            enterFsOnForcedGrid,
            enterHsOnForcedGrid,
          );
        }}
      >
        <div className="studio-feature-seed-row">
          <label className="studio-feature-seed-input">
            Seed
            <input
              name="seed"
              type="number"
              min={0}
              max={0xffff_ffff}
              step={1}
              defaultValue={3}
              required
            />
          </label>
          {canForceGrid && (
            <label className="studio-feature-seed-input">
              Forced grid symbol
              <select name="symbol">
                {value.symbols
                  .filter(({ enabled }) => enabled)
                  .map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
              </select>
            </label>
          )}
        </div>
        {config && hasGridEffects && (
          <label className="studio-feature-switchline">
            <input
              type="checkbox"
              checked={enterFsOnForcedGrid}
              onChange={(event) =>
                setEnterFsOnForcedGrid(event.currentTarget.checked)
              }
            />
            Enter Free Spins on forced grid
          </label>
        )}
        {holdSpin && hasGridEffects && (
          <label className="studio-feature-switchline">
            <input
              type="checkbox"
              checked={enterHsOnForcedGrid}
              onChange={(event) =>
                setEnterHsOnForcedGrid(event.currentTarget.checked)
              }
            />
            Enter Hold &amp; Spin on forced grid
          </label>
        )}
        <div className="studio-preview-actions">
          <Button
            type="submit"
            variant="secondary"
            wrap
            data-tour="features-test-run"
            disabled={pending}
          >
            Run seeded round
          </Button>
          {config && (
            <Button
              type="submit"
              wrap
              name="scenario"
              value="forced-retrigger"
              disabled={pending}
            >
              {config?.conversion
                ? "Force stage crossing"
                : "Force final-spin retrigger"}
            </Button>
          )}
          {holdSpin && (
            <>
              <Button
                type="submit"
                wrap
                name="scenario"
                value="forced-hold-spin"
                disabled={pending}
              >
                Force Hold &amp; Spin reset
              </Button>
              <Button
                type="submit"
                wrap
                name="scenario"
                value="forced-hold-spin-full"
                disabled={pending}
              >
                Force Hold &amp; Spin full grid
              </Button>
            </>
          )}
          {config && holdSpin && (
            <Button
              type="submit"
              wrap
              name="scenario"
              value="forced-both"
              disabled={pending}
            >
              Force both features
            </Button>
          )}
          {canForceGrid && (
            <Button
              type="submit"
              wrap
              name="scenario"
              value="forced-grid"
              disabled={pending}
            >
              Run forced grid
            </Button>
          )}
        </div>
      </form>
      <p className="studio-feature-notice">
        {value.gridEffects?.reelShift
          ? "Run a seeded round to test the preceding stops on the eligible reels."
          : value.gridEffects?.symbolDrops
            ? "Run a seeded round and step through every board. A forced grid has no stops to drop from."
            : holdSpin
              ? "Forced tests verify Hold & Spin carry-lock, respin counter resets, full-grid bonuses, and sibling feature execution order. Forced tests stay outside generation and the reusable library."
              : config && hasGridEffects
                ? "Forced tests let you verify final-spin retriggers, forced starting grids, and composed cascades + Free Spins. Forced tests stay outside generation and the reusable library."
                : hasGridEffects
                  ? "A forced grid fills the starting layout with the chosen symbol. Forced tests stay outside generation and the reusable library."
                  : config?.conversion
                    ? "The forced test enters Free Spins and unlocks the next stage on the last starting spin. It cannot be used for generation."
                    : "Forced tests enter Free Spins and add one retrigger on the last starting spin, with other retriggers suppressed. They cannot be used for generation."}
      </p>
      {pending && <p role="status">Running round…</p>}
      {error && <p role="alert">{error}</p>}
      {playback && <RoundPlayer playback={playback} />}
    </div>
  );
}
