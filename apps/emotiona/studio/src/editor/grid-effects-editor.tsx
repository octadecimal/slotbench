import { SymbolDropsFields, type SymbolDropsView } from "./symbol-drops-fields";
import { segmentedClassName } from "@slotbench/ui/segmented";
import { Button } from "@slotbench/ui/button";
import { FeatureActions } from "./feature-editor/controls";
import { useState } from "react";
import { defaultDimensions } from "../round-contract/composed";
import type { GridDimensions } from "../round-contract/composed";
import {
  areRisingCascadeSteps,
  gridActions,
  gridActionsV8,
  maxCascadeMultipliers,
  maxGridActions,
  maxGridRepeats,
  maxGridWeight,
  maxUntilNoWinRepeats,
  repeatsV8,
  roundCounterThreshold,
} from "../round-contract/grid-effects";
import type {
  GridEffectActionV8,
  GridEffectsConfigV8,
} from "../round-contract/grid-effects";
import { classicWinRules, winRulesWorkFor } from "../round-contract/win-rules";
import {
  activeCells,
  fullLayoutFor,
  isActive,
} from "../round-contract/topology";
import type { Layout } from "../round-contract/topology";
import { formatAmount } from "../round-player/frame";
import { FeatureTest } from "./feature-test";
import { draftDimensions } from "../model/grid-dimensions";
import { StageInspector } from "../stage-kit/inspector-slot";
import { activeLines, withoutGridEffects } from "../model/lines-draft";
import type { LinesDraft, LinesSymbol } from "../model/lines-draft";

const labels = {
  mystery: "Mystery replacement",
  expand: "Expand on reel",
  hold: "Hold sticky cells",
  collect: "Collect weighted coins",
  remove: "Remove symbols",
  refill: "Refill empty cells",
} as const satisfies Record<(typeof gridActions)[number], string>;

const repeatLabels: Readonly<Record<(typeof repeatsV8)[number], string>> = {
  none: "No repeat (actions only)",
  respin: "Respin unheld cells",
  cascade: "Remove wins and cascade",
};

const views = ["Flow", "Rules", "Test"] as const;
type Edit = (label: string, change: (draft: LinesDraft) => unknown) => void;

function actionLabel(kind: GridEffectActionV8["kind"]): string {
  if (kind === "lock") return "Lock weighted coins";
  return labels[kind];
}

export function gridEffectsNeedsRefill(config: {
  readonly repeat: GridEffectsConfigV8["repeat"];
  readonly actions: readonly Pick<GridEffectActionV8, "kind">[];
}): boolean {
  return (
    config.repeat !== "none" ||
    config.actions.some(
      (action) => action.kind === "mystery" || action.kind === "refill",
    )
  );
}

export function normalizeGridEffectsForSave(
  config: GridEffectsConfigV8,
  symbols: readonly LinesSymbol[],
): GridEffectsConfigV8 {
  if (config.symbolDrops !== undefined) {
    return {
      repeat: "none",
      limit: 0,
      actions: [],
      symbolDrops: config.symbolDrops,
    };
  }
  if (config.reelShift !== undefined) {
    return {
      repeat: "none",
      limit: 0,
      actions: [],
      reelShift: config.reelShift,
    };
  }
  if (config.roundCounter !== undefined) {
    return {
      repeat: "none",
      limit: 0,
      actions: [],
      roundCounter: config.roundCounter,
    };
  }
  const needsRefill = gridEffectsNeedsRefill(config);
  const untilNoWin = config.repeat === "cascade" && config.untilNoWin === true;
  const limit = untilNoWin
    ? maxUntilNoWinRepeats
    : config.repeat === "none"
      ? 0
      : Math.max(1, Math.min(maxGridRepeats, config.limit));
  const refill = needsRefill
    ? config.refill && config.refill.length > 0
      ? config.refill
      : symbols.map(({ id }) => [id, 1] as [string, number])
    : undefined;
  return {
    repeat: config.repeat,
    limit,
    ...(untilNoWin && { untilNoWin: true }),
    ...(config.repeat === "cascade" &&
      config.cascadeMultipliers !== undefined && {
        cascadeMultipliers: config.cascadeMultipliers,
      }),
    ...(refill !== undefined && refill.length > 0 ? { refill } : {}),
    actions: config.actions,
  };
}

const CROSSING_PRIZE_RULE_ID = "crossing-prize";

function roundCounterCombinations(
  strips: readonly (readonly string[])[],
): bigint {
  return strips.reduce((acc, strip) => acc * BigInt(strip.length), 1n);
}

/** Whether an Ante Bet or Buy Bonus is in use beside the ordinary wager. */
export function hasAlternateWager(draft: LinesDraft): boolean {
  return (
    draft.wagerModes?.some((mode) => mode.enabled) === true ||
    draft.activeWagerModeId !== undefined
  );
}

/**
 * Non-destructive compatibility check for enabling a paid-round counter.
 * Returns actionable guidance strings without mutating any authored game data.
 */
export function roundCounterEligibilityIssues(
  draft: LinesDraft,
): readonly string[] {
  const issues: string[] = [];
  if (draft.freeSpins !== undefined || draft.holdSpin !== undefined) {
    issues.push(
      "Disable Free Spins and Hold & Spin before enabling a paid-round counter.",
    );
  }
  if (hasAlternateWager(draft)) {
    issues.push(
      "Disable Ante Bet and Buy Bonus wager modes before enabling a paid-round counter.",
    );
  }
  if (draft.source === "independent") {
    issues.push(
      "Switch Reels to cyclic strips before enabling a paid-round counter.",
    );
  }
  if (
    draft.gridEffects &&
    draft.gridEffects.roundCounter === undefined &&
    (draft.gridEffects.repeat !== "none" ||
      draft.gridEffects.limit !== 0 ||
      draft.gridEffects.actions.length > 0 ||
      draft.gridEffects.reelShift !== undefined ||
      draft.gridEffects.symbolDrops !== undefined)
  ) {
    issues.push(
      "Set Repeat behavior to No repeat and remove ordered grid actions before enabling a paid-round counter.",
    );
  }
  if (
    (draft.lockedStops?.length ?? 0) > 0 ||
    (draft.reelConstraints?.length ?? 0) > 0
  ) {
    issues.push(
      "Clear locked stops and reel constraints before enabling a paid-round counter.",
    );
  }

  const enabled = draft.symbols.filter(({ enabled: on }) => on);
  if (enabled.length < 2) {
    issues.push("Enable at least two symbols for a paid-round counter.");
    return issues;
  }

  const existingWinRules = draft.winRules ?? classicWinRules;
  const wildsOnStrip = existingWinRules.wilds.filter((w) =>
    draft.strips.some((strip) => strip.includes(w.symbolId)),
  );
  if (wildsOnStrip.length > 0) {
    issues.push(
      `Remove configured wild symbols (${wildsOnStrip.map((w) => w.symbolId).join(", ")}) from all reel strips.`,
    );
  }

  const offStripWildCandidates = enabled.filter(
    (s) =>
      !draft.strips.some((strip) => strip.includes(s.id)) &&
      draft.awards.every((award) => award.symbolId !== s.id),
  );
  if (offStripWildCandidates.length === 0) {
    issues.push(
      "Keep at least one enabled symbol off all reel strips with no own line awards to act as the conversion wild.",
    );
  }

  const wildId = offStripWildCandidates[0]?.id;
  const markerCandidates = enabled.filter(
    (s) =>
      s.id !== wildId && draft.strips.some((strip) => strip.includes(s.id)),
  );
  if (markerCandidates.length === 0) {
    issues.push(
      "Place at least one marker symbol on the reel strips so threshold 7 is reachable from 0.",
    );
  }

  const combinations = roundCounterCombinations(draft.strips);
  if (combinations > 1_000_000n) {
    issues.push(
      `Shorten cyclic strips to at most 1,000,000 total stop combinations (currently ${combinations.toLocaleString()}).`,
    );
  } else {
    const dimensions = draftDimensions(draft);
    const work = winRulesWorkFor(
      existingWinRules,
      {
        symbols: enabled.map(({ id }) => id),
        lines: activeLines(draft.lines),
        awards: draft.awards.map(({ symbolId, count, multiplier }) => ({
          symbolId,
          count,
          amount: String(
            Math.max(1, Math.round(Number(multiplier) * 1_000_000)),
          ),
        })),
      },
      dimensions,
      existingWinRules.layout,
    );
    const pathChecks = 2n * combinations * BigInt(work);
    if (pathChecks > 10_000_000n) {
      issues.push(
        `Reduce strip lengths or active rules to stay within 10,000,000 path checks across both branches (currently ${pathChecks.toLocaleString()}).`,
      );
    }
  }

  if (existingWinRules.between !== "sum") {
    issues.push(
      "Set Win Rules between-rule resolution to Sum so crossing prizes combine with line wins.",
    );
  }
  if (existingWinRules.rules.some((rule) => rule.exclusive)) {
    issues.push(
      "Disable exclusive Win Rules so line wins cannot suppress a crossing prize.",
    );
  }
  if (
    existingWinRules.multipliers.some(
      (m) =>
        m.scope === "grid" || (wildId !== undefined && m.symbolId === wildId),
    )
  ) {
    issues.push(
      "Remove grid-wide or conversion-wild multipliers before enabling a paid-round counter.",
    );
  }

  return issues;
}

function isCounterCrossingRuleFor(
  rule: NonNullable<LinesDraft["winRules"]>["rules"][number],
  wildSymbolId: string | undefined,
): boolean {
  return (
    wildSymbolId !== undefined &&
    rule.id === CROSSING_PRIZE_RULE_ID &&
    rule.kind === "scatter" &&
    rule.symbols.length === 1 &&
    rule.symbols[0] === wildSymbolId
  );
}

export function applyRoundCounterConfig(
  draft: LinesDraft,
  markerSymbolId: string,
  wildSymbolId: string,
  options?: { readonly crossingPrizeMicros?: string | null },
): LinesDraft {
  const issues = roundCounterEligibilityIssues(draft);
  if (issues.length > 0) {
    throw new Error(
      issues[0] ?? "Draft is incompatible with paid-round counter.",
    );
  }
  const enabled = draft.symbols.filter(({ enabled: on }) => on);
  if (
    markerSymbolId === wildSymbolId ||
    !enabled.some((s) => s.id === markerSymbolId) ||
    !enabled.some((s) => s.id === wildSymbolId)
  ) {
    throw new Error(
      "Choose distinct enabled marker and off-strip wild symbols.",
    );
  }
  if (draft.strips.some((strip) => strip.includes(wildSymbolId))) {
    throw new Error(
      `Wild symbol ${wildSymbolId} must stay off all reel strips.`,
    );
  }
  if (draft.awards.some((award) => award.symbolId === wildSymbolId)) {
    throw new Error(
      `Remove own line awards for wild symbol ${wildSymbolId} before selecting it.`,
    );
  }
  if (!draft.strips.some((strip) => strip.includes(markerSymbolId))) {
    throw new Error(
      `Marker symbol ${markerSymbolId} must appear on at least one reel strip so threshold 7 is reachable from 0.`,
    );
  }

  const existingWinRules = draft.winRules ?? classicWinRules;
  const currentRcWildId = draft.gridEffects?.roundCounter?.wildSymbolId;
  const prevAuto = draft.autoRoundCounter;
  const isCounterOwnedCrossing = (
    r: (typeof existingWinRules.rules)[number],
  ): boolean =>
    prevAuto?.crossingPrize === true &&
    isCounterCrossingRuleFor(r, currentRcWildId);

  const otherWilds = existingWinRules.wilds.filter(
    (w) =>
      w.symbolId !== wildSymbolId &&
      (prevAuto?.wildSymbolId !== w.symbolId ||
        currentRcWildId === undefined ||
        currentRcWildId === wildSymbolId ||
        w.symbolId !== currentRcWildId ||
        draft.strips.some((strip) => strip.includes(w.symbolId)) ||
        existingWinRules.rules.some(
          (r) => !isCounterOwnedCrossing(r) && r.symbols.includes(w.symbolId),
        )),
  );
  const existingWild = existingWinRules.wilds.find(
    (w) => w.symbolId === wildSymbolId,
  );
  const existingCrossing = existingWinRules.rules.find(isCounterOwnedCrossing);
  const hasForeignCrossingId = existingWinRules.rules.some(
    (r) => r.id === CROSSING_PRIZE_RULE_ID && !isCounterOwnedCrossing(r),
  );
  // Preserve current counter-owned crossing-prize state across marker/wild edits (never re-enable if opted out!).
  const crossingAmount =
    options?.crossingPrizeMicros === undefined
      ? (existingCrossing?.awards[0]?.amount ?? null)
      : options.crossingPrizeMicros;
  const baseRules = existingWinRules.rules.filter(
    (r) => !isCounterOwnedCrossing(r),
  );
  if (crossingAmount !== null) {
    if (hasForeignCrossingId) {
      throw new Error(
        `Rename or remove the existing "${CROSSING_PRIZE_RULE_ID}" win rule before enabling the optional flat crossing prize.`,
      );
    }
    if (existingWinRules.between !== "sum") {
      throw new Error(
        "Set Win Rules between = sum before enabling the optional flat crossing prize.",
      );
    }
    if (baseRules.some((r) => r.exclusive || !r.overlap)) {
      throw new Error(
        "Allow overlap and disable exclusive on existing Win Rules before enabling the optional flat crossing prize.",
      );
    }
    if (existingWild && !existingWild.ownPay) {
      throw new Error(
        `Enable ownPay on wild symbol ${wildSymbolId} in Win Rules before enabling the optional flat crossing prize.`,
      );
    }
  }

  const wildIsOwnedByCounter =
    existingWild === undefined || prevAuto?.wildSymbolId === wildSymbolId;
  const nextWilds = [
    ...otherWilds,
    existingWild
      ? existingWild
      : {
          symbolId: wildSymbolId,
          excludes: [],
          ownPay: true,
        },
  ];
  const nextRules =
    crossingAmount !== null
      ? [
          ...baseRules,
          {
            id: CROSSING_PRIZE_RULE_ID,
            kind: "scatter" as const,
            direction: "left-to-right" as const,
            minimum: 1,
            priority: 5,
            exclusive: false,
            overlap: true,
            within: "highest" as const,
            symbols: [wildSymbolId],
            awards: [{ count: 1, amount: crossingAmount }],
          },
        ]
      : baseRules;
  const nextWinRules = {
    ...existingWinRules,
    wilds: nextWilds,
    rules: nextRules,
  };
  const nextAuto: {
    winRules?: true;
    wildSymbolId?: string;
    crossingPrize?: true;
  } = {};
  if (draft.winRules === undefined || prevAuto?.winRules === true) {
    nextAuto.winRules = true;
  }
  if (wildIsOwnedByCounter) {
    nextAuto.wildSymbolId = wildSymbolId;
  }
  if (crossingAmount !== null) {
    nextAuto.crossingPrize = true;
  }

  // Validate 10M path-check bound with the resulting Win Rules WITHOUT truncating strips.
  const combinations = roundCounterCombinations(draft.strips);
  const dimensions = draftDimensions(draft);
  const work = winRulesWorkFor(
    nextWinRules,
    {
      symbols: enabled.map(({ id }) => id),
      lines: activeLines(draft.lines),
      awards: draft.awards.map(({ symbolId, count, multiplier }) => ({
        symbolId,
        count,
        amount: String(Math.max(1, Math.round(Number(multiplier) * 1_000_000))),
      })),
    },
    dimensions,
    existingWinRules.layout,
  );
  if (2n * combinations * BigInt(work) > 10_000_000n) {
    throw new Error(
      "Paid-round counter exceeds the 10,000,000 path-check limit across both branches.",
    );
  }

  const { autoRoundCounter: _removedAuto, ...draftBase } = draft;
  void _removedAuto;
  return {
    ...draftBase,
    winRules: nextWinRules,
    ...(Object.keys(nextAuto).length > 0 && { autoRoundCounter: nextAuto }),
    gridEffects: {
      repeat: "none",
      limit: 0,
      actions: [],
      roundCounter: {
        markerSymbolId,
        wildSymbolId,
        threshold: roundCounterThreshold,
      },
    },
  };
}

export function enableRoundCounter(draft: LinesDraft): LinesDraft {
  const issues = roundCounterEligibilityIssues(draft);
  if (issues.length > 0) {
    throw new Error(
      issues[0] ?? "Draft is incompatible with paid-round counter.",
    );
  }
  const enabled = draft.symbols.filter(({ enabled: on }) => on);
  const offStripWilds = enabled.filter(
    (s) =>
      !draft.strips.some((strip) => strip.includes(s.id)) &&
      draft.awards.every((award) => award.symbolId !== s.id),
  );
  const wildCandidate =
    offStripWilds.find((s) =>
      draft.winRules?.wilds.some((w) => w.symbolId === s.id),
    )?.id ??
    offStripWilds.find((s) => /wild|^w$/i.test(s.id) || /wild/i.test(s.name))
      ?.id ??
    offStripWilds[0]!.id;
  const markerCandidate = enabled.find(
    (s) =>
      s.id !== wildCandidate &&
      draft.strips.some((strip) => strip.includes(s.id)),
  )!.id;
  const existingWinRules = draft.winRules ?? classicWinRules;
  const existingWild = existingWinRules.wilds.find(
    (w) => w.symbolId === wildCandidate,
  );
  const canAddDefaultCrossing =
    existingWinRules.between === "sum" &&
    (existingWild === undefined || existingWild.ownPay) &&
    existingWinRules.rules.every(
      (r) =>
        !r.exclusive &&
        r.overlap &&
        r.id !== CROSSING_PRIZE_RULE_ID &&
        (r.kind === "line" || !r.symbols.includes(wildCandidate)),
    );
  return applyRoundCounterConfig(draft, markerCandidate, wildCandidate, {
    crossingPrizeMicros: canAddDefaultCrossing ? "2000000" : null,
  });
}

export function disableRoundCounter(draft: LinesDraft): LinesDraft {
  const rc = draft.gridEffects?.roundCounter;
  if (!rc) return draft;
  const auto = draft.autoRoundCounter;
  const {
    gridEffects: _removedGridEffects,
    autoRoundCounter: _removedAuto,
    ...rest
  } = draft;
  void _removedGridEffects;
  void _removedAuto;
  const next: { -readonly [K in keyof LinesDraft]: LinesDraft[K] } = {
    ...rest,
  };
  if (draft.winRules) {
    const remainingRules =
      auto?.crossingPrize === true
        ? draft.winRules.rules.filter(
            (rule) => !isCounterCrossingRuleFor(rule, rc.wildSymbolId),
          )
        : draft.winRules.rules;
    const canRemoveWild =
      auto?.wildSymbolId === rc.wildSymbolId &&
      !draft.strips.some((strip) => strip.includes(rc.wildSymbolId)) &&
      !draft.awards.some((award) => award.symbolId === rc.wildSymbolId) &&
      !remainingRules.some((rule) => rule.symbols.includes(rc.wildSymbolId)) &&
      !draft.winRules.multipliers.some((m) => m.symbolId === rc.wildSymbolId);
    const updatedWinRules = {
      ...draft.winRules,
      wilds: canRemoveWild
        ? draft.winRules.wilds.filter((w) => w.symbolId !== rc.wildSymbolId)
        : draft.winRules.wilds,
      rules: remainingRules,
    };
    if (
      auto?.winRules === true &&
      updatedWinRules.layout === undefined &&
      JSON.stringify(updatedWinRules) === JSON.stringify(classicWinRules)
    ) {
      delete next.winRules;
    } else {
      next.winRules = updatedWinRules;
    }
  }
  return next;
}

function centerActiveCell(
  dimensions: GridDimensions,
  layout: Layout,
): readonly [number, number] {
  const center: readonly [number, number] = [
    Math.floor(dimensions.reels / 2),
    Math.floor(dimensions.rows / 2),
  ];
  if (isActive(layout, center)) return center;
  return activeCells(layout)[0] ?? [0, 0];
}

export function enableGridEffects(draft: LinesDraft): LinesDraft {
  const dimensions = draftDimensions(draft);
  const layout = draft.winRules?.layout ?? fullLayoutFor(dimensions);
  const [column, row] = centerActiveCell(dimensions, layout);
  return {
    ...draft,
    ...(!draft.winRules && {
      winRules: classicWinRules,
      autoGridEffectsWinRules: true,
    }),
    gridEffects: {
      repeat: "respin",
      limit: 2,
      refill: draft.symbols
        .filter(({ enabled }) => enabled)
        .map(({ id }) => [id, 1]),
      actions: [
        {
          id: "hold-center",
          kind: "hold",
          select: { kind: "position", column, row },
        },
      ],
    },
  };
}

export function defaultFeatureGridEffects(
  draft: LinesDraft,
): GridEffectsConfigV8 {
  const dimensions = draftDimensions(draft);
  const layout = draft.winRules?.layout ?? fullLayoutFor(dimensions);
  const wildSymbol = draft.winRules?.wilds[0]?.symbolId;
  const [column, row] = centerActiveCell(dimensions, layout);
  return {
    repeat: "none",
    limit: 0,
    actions: [
      {
        id: "sticky-hold",
        kind: "hold",
        select: wildSymbol
          ? { kind: "symbol", id: wildSymbol }
          : { kind: "position", column, row },
        scope: "feature",
      },
    ],
  };
}

const defaultCascadeMultipliers = [1, 2, 3, 5];

function CascadeMultiplierFields({
  steps,
  change,
}: {
  steps: readonly number[] | undefined;
  change: (steps: number[] | undefined) => void;
}) {
  const valid = steps === undefined || areRisingCascadeSteps(steps);
  return (
    <fieldset>
      <legend>Cascade multipliers</legend>
      <label>
        <input
          type="checkbox"
          checked={steps !== undefined}
          onChange={(event) =>
            change(
              event.currentTarget.checked
                ? [...defaultCascadeMultipliers]
                : undefined,
            )
          }
        />{" "}
        Pay more with each cascade
      </label>
      {steps && (
        <>
          <div className="studio-feature-weights">
            {steps.map((step, index) => (
              <label key={index}>
                Winning grid {index + 1} multiplier
                <input
                  type="number"
                  min={steps[index - 1] ?? 1}
                  max={0xffff_ffff}
                  step={1}
                  value={Number.isNaN(step) ? "" : step}
                  onChange={(event) => {
                    const next = event.currentTarget.valueAsNumber;
                    change(
                      steps.map((current, at) =>
                        at === index ? next : current,
                      ),
                    );
                  }}
                  required
                />
              </label>
            ))}
          </div>
          <div className="studio-preview-actions">
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={steps.length >= maxCascadeMultipliers}
              onClick={() => change([...steps, steps.at(-1) ?? 1])}
            >
              Add step
            </Button>
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={steps.length <= 1}
              onClick={() => change(steps.slice(0, -1))}
            >
              Remove last step
            </Button>
          </div>
          {valid ? (
            <p className="studio-feature-notice">
              Each winning grid in a spin takes the next step and multiplies its
              Win Rules wins, not coin awards. ×{steps.at(-1)} holds for later
              winning grids, and the next paid spin starts again at ×{steps[0]}.
              Free Spins and other features do not use this list.
            </p>
          ) : (
            <p className="studio-feature-warning" role="alert">
              Steps must be positive whole numbers that never decrease.
            </p>
          )}
        </>
      )}
    </fieldset>
  );
}

function RepeatRules({
  config,
  symbols,
  allowCascadeMultipliers,
  save,
}: {
  config: GridEffectsConfigV8;
  symbols: readonly LinesSymbol[];
  allowCascadeMultipliers: boolean;
  save: (config: GridEffectsConfigV8) => void;
}) {
  const [cascadeMultipliers, setCascadeMultipliers] = useState(
    config.cascadeMultipliers,
  );
  const [repeat, setRepeat] = useState<GridEffectsConfigV8["repeat"]>(
    config.repeat,
  );
  const [untilNoWin, setUntilNoWin] = useState<boolean>(
    config.repeat === "cascade" && config.untilNoWin === true,
  );
  const [limit, setLimit] = useState<number>(
    config.repeat === "none"
      ? 0
      : config.repeat === "cascade" && config.untilNoWin === true
        ? maxUntilNoWinRepeats
        : Math.max(1, Math.min(maxGridRepeats, config.limit)),
  );
  const needsRefill = gridEffectsNeedsRefill({
    repeat,
    actions: config.actions,
  });

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const activeUntilNoWin = repeat === "cascade" && untilNoWin;
        const nextLimit = activeUntilNoWin
          ? maxUntilNoWinRepeats
          : repeat === "none"
            ? 0
            : Number(fields.get("limit"));
        const nextRefill = needsRefill
          ? symbols
              .map(
                ({ id }) =>
                  [id, Number(fields.get(`weight-${id}`))] as [string, number],
              )
              .filter(([, weight]) => weight > 0)
          : undefined;
        const nextConfig: GridEffectsConfigV8 = {
          repeat,
          limit: nextLimit,
          ...(activeUntilNoWin && { untilNoWin: true }),
          ...(repeat === "cascade" &&
            cascadeMultipliers !== undefined && {
              cascadeMultipliers,
            }),
          ...(nextRefill !== undefined ? { refill: nextRefill } : {}),
          actions: config.actions,
        };
        save(nextConfig);
      }}
    >
      <div className="studio-feature-fields">
        <label>
          Repeat behavior
          <select
            name="repeat"
            value={repeat}
            onChange={(event) => {
              const next = repeatsV8.find(
                (item) => item === event.currentTarget.value,
              );
              if (!next) return;
              setRepeat(next);
              if (next !== "cascade") {
                setUntilNoWin(false);
                setLimit((current) =>
                  next === "none"
                    ? 0
                    : Math.max(1, Math.min(maxGridRepeats, current || 2)),
                );
              } else {
                setLimit((current) =>
                  untilNoWin
                    ? maxUntilNoWinRepeats
                    : Math.max(1, Math.min(maxGridRepeats, current || 2)),
                );
              }
            }}
          >
            {repeatsV8.map((option) => (
              <option key={option} value={option}>
                {repeatLabels[option]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Repeat limit
          <input
            name="limit"
            type="number"
            min={repeat === "none" ? 0 : 1}
            max={
              repeat === "none"
                ? 0
                : repeat === "cascade" && untilNoWin
                  ? maxUntilNoWinRepeats
                  : maxGridRepeats
            }
            value={
              repeat === "none"
                ? 0
                : repeat === "cascade" && untilNoWin
                  ? maxUntilNoWinRepeats
                  : limit
            }
            disabled={repeat === "none" || (repeat === "cascade" && untilNoWin)}
            onChange={(event) => setLimit(Number(event.currentTarget.value))}
            required={
              repeat !== "none" && !(repeat === "cascade" && untilNoWin)
            }
          />
        </label>
      </div>
      {repeat === "cascade" && (
        <div className="studio-feature-fields">
          <label>
            <input
              type="checkbox"
              name="untilNoWin"
              checked={untilNoWin}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setUntilNoWin(checked);
                setLimit(
                  checked
                    ? maxUntilNoWinRepeats
                    : Math.min(maxGridRepeats, limit || 2),
                );
              }}
            />{" "}
            Until no win (32-fall safety bound)
          </label>
        </div>
      )}
      <p className="studio-feature-notice">
        {repeat === "none"
          ? "Actions run once before Win Rules with no repeat loop."
          : repeat === "cascade" && untilNoWin
            ? "Cascades continue until a losing grid, up to a 32-fall safety bound. A losing grid after fall 32 settles normally; a further win after fall 32 fails the round without crediting that win or drawing again. Requires Pay once per symbol Win Rules and excludes Hold and Lock actions."
            : "Cascades stop when no unheld winning cells remain or at the repeat limit, settling the spin cleanly."}
      </p>
      {repeat === "cascade" && allowCascadeMultipliers && (
        <CascadeMultiplierFields
          steps={cascadeMultipliers}
          change={setCascadeMultipliers}
        />
      )}
      {needsRefill && (
        <>
          <h3>Replacement and refill weights</h3>
          <div className="studio-feature-weights">
            {symbols.map(({ id, name }) => (
              <label key={id}>
                {name} weight
                <input
                  name={`weight-${id}`}
                  type="number"
                  min={0}
                  max={maxGridWeight}
                  defaultValue={
                    config.refill?.find(([symbol]) => symbol === id)?.[1] ??
                    (config.refill ? 0 : 1)
                  }
                  required
                />
              </label>
            ))}
          </div>
        </>
      )}
      <div className="studio-preview-actions">
        <Button
          type="submit"
          variant="primary"
          wrap
          disabled={
            repeat === "cascade" &&
            cascadeMultipliers !== undefined &&
            !areRisingCascadeSteps(cascadeMultipliers)
          }
        >
          Apply repeat and weights
        </Button>
      </div>
    </form>
  );
}

function ActionForm({
  action,
  symbols,
  dimensions = defaultDimensions,
  allowFeatureScope,
  allowLock = false,
  defaultLockSymbolId,
  collectMarker,
  save,
}: {
  action: GridEffectActionV8;
  symbols: readonly LinesSymbol[];
  dimensions?: GridDimensions;
  allowFeatureScope: boolean;
  allowLock?: boolean;
  defaultLockSymbolId?: string;
  /** Present where a collect marker may be chosen. */
  collectMarker?: { readonly singleGrid: boolean };
  save: (action: GridEffectActionV8) => void;
}) {
  const [marker, setMarker] = useState(action.marker ?? "");
  const availableKinds: readonly GridEffectActionV8["kind"][] = allowLock
    ? gridActionsV8
    : gridActions;
  const editableKind: GridEffectActionV8["kind"] =
    action.kind === "lock" && !allowLock ? "hold" : action.kind;
  const [kind, setKind] = useState<GridEffectActionV8["kind"]>(editableKind);
  const [select, setSelect] = useState(action.select.kind);
  const [holdScope, setHoldScope] = useState<"spin" | "feature">(
    allowFeatureScope && action.kind === "hold" && action.scope === "feature"
      ? "feature"
      : "spin",
  );
  const [coins, setCoins] = useState(
    () =>
      action.values ??
      ([
        ["1000000", 3],
        ["2000000", 2],
        ["5000000", 1],
      ] as [string, number][]),
  );
  const initial = action.select;
  function updateCoin(
    index: number,
    update: (coin: [string, number]) => [string, number],
  ) {
    setCoins(
      coins.map((coin, position) => (position === index ? update(coin) : coin)),
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const symbol = fields.get("symbol");
        const selection =
          select === "symbol"
            ? {
                kind: select,
                id:
                  typeof symbol === "string"
                    ? symbol
                    : (defaultLockSymbolId ?? symbols[0]?.id ?? ""),
              }
            : select === "position"
              ? {
                  kind: select,
                  column: Number(fields.get("column")) - 1,
                  row: Number(fields.get("row")) - 1,
                }
              : { kind: select };
        save({
          id: action.id,
          kind,
          select: selection,
          ...((kind === "collect" || kind === "lock") && { values: coins }),
          ...(kind === "collect" && marker !== "" && { marker }),
          ...(kind === "lock" && { scope: "feature" as const }),
          ...(kind === "hold" &&
            allowFeatureScope &&
            holdScope === "feature" && { scope: "feature" as const }),
        });
      }}
    >
      <div className="studio-feature-fields">
        <label>
          Action
          <select
            value={kind}
            onChange={(event) => {
              const next = availableKinds.find(
                (item) => item === event.target.value,
              );
              if (!next) return;
              setKind(next);
              if (next === "refill" && select === "symbol") setSelect("all");
              if (next === "lock") setSelect("symbol");
            }}
          >
            {availableKinds.map((item) => (
              <option key={item} value={item}>
                {actionLabel(item)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Select cells
          <select
            value={select}
            onChange={(event) => {
              const next = (
                ["all", "random", "position", "symbol"] as const
              ).find((item) => item === event.target.value);
              if (next) setSelect(next);
            }}
          >
            <option value="all">All eligible cells</option>
            <option value="random">One random eligible cell</option>
            <option value="position">Specific cell</option>
            {kind !== "refill" && (
              <option value="symbol">Matching symbol</option>
            )}
          </select>
        </label>
        {kind === "hold" && allowFeatureScope && (
          <label>
            Hold duration
            <select
              name="scope"
              value={holdScope}
              onChange={(event) =>
                setHoldScope(
                  event.currentTarget.value === "feature" ? "feature" : "spin",
                )
              }
            >
              <option value="spin">This spin only</option>
              <option value="feature">
                {allowLock
                  ? "Sticky across Hold & Spin"
                  : "Sticky across Free Spins"}
              </option>
            </select>
          </label>
        )}
        {select === "symbol" && (
          <label>
            Matching symbol
            <select
              name="symbol"
              defaultValue={
                initial.kind === "symbol"
                  ? initial.id
                  : (defaultLockSymbolId ?? symbols[0]?.id)
              }
            >
              {symbols.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {select === "position" && (
          <>
            <label>
              Column
              <input
                name="column"
                type="number"
                min={1}
                max={dimensions.reels}
                defaultValue={
                  initial.kind === "position"
                    ? Math.min(dimensions.reels, initial.column + 1)
                    : 1
                }
                required
              />
            </label>
            <label>
              Row
              <input
                name="row"
                type="number"
                min={1}
                max={dimensions.rows}
                defaultValue={
                  initial.kind === "position"
                    ? Math.min(dimensions.rows, initial.row + 1)
                    : 1
                }
                required
              />
            </label>
          </>
        )}
      </div>
      {kind === "hold" && !allowFeatureScope && (
        <p className="studio-feature-notice">
          Base game holds stay fixed across repeats on the current spin.
        </p>
      )}
      {(kind === "collect" || kind === "lock") && (
        <>
          <p className="studio-feature-notice">
            {kind === "lock"
              ? "Each matching unheld coin locks for the duration of Hold & Spin, resets the respin counter, and settles on exit. Enter values in millionths of the paid wager (1,000,000 = 1×)."
              : "Each selected coin is removed and credits one weighted value. Enter values in millionths of the paid wager (1,000,000 = 1×)."}
          </p>
          {kind === "collect" &&
            (collectMarker !== undefined || marker !== "") && (
              <>
                <div className="studio-feature-fields">
                  <label>
                    Collect marker
                    <select
                      name="marker"
                      value={marker}
                      disabled={
                        collectMarker?.singleGrid !== true && marker === ""
                      }
                      onChange={(event) => setMarker(event.currentTarget.value)}
                    >
                      <option value="">None, always collect</option>
                      {symbols.map(({ id, name }) => (
                        <option key={id} value={id}>
                          {name}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <p className="studio-feature-notice">
                  {marker !== ""
                    ? "The collected value is multiplied by the number of markers visible on the starting grid. With no marker, nothing is selected or drawn."
                    : collectMarker?.singleGrid === true
                      ? "Choose a marker to collect only when it shows, multiplied by how many show."
                      : "Set Repeat behavior to None to choose a marker."}
                </p>
              </>
            )}
          {coins.map(([value, weight], index) => (
            <div className="studio-feature-fields" key={index}>
              <label>
                Coin {index + 1} value
                <input
                  type="number"
                  value={value}
                  min={1}
                  max={1_000_000_000_000}
                  required
                  onChange={(event) =>
                    updateCoin(index, ([, weight]) => [
                      event.target.value,
                      weight,
                    ])
                  }
                />
              </label>
              <label>
                Coin {index + 1} weight
                <input
                  type="number"
                  value={weight || ""}
                  min={1}
                  max={maxGridWeight}
                  required
                  onChange={(event) =>
                    updateCoin(index, ([value]) => [
                      value,
                      Number(event.target.value),
                    ])
                  }
                />
              </label>
            </div>
          ))}
          <div className="studio-preview-actions">
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={coins.length >= 8}
              onClick={() => setCoins([...coins, ["", 1]])}
            >
              Add coin value
            </Button>
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={coins.length <= 1}
              onClick={() => setCoins(coins.slice(0, -1))}
            >
              Remove last coin value
            </Button>
          </div>
        </>
      )}
      <div className="studio-preview-actions">
        <Button type="submit" wrap>
          Apply action
        </Button>
      </div>
    </form>
  );
}

export function GridEffectsConfigForm({
  config,
  symbols,
  dimensions = defaultDimensions,
  allowFeatureScope,
  allowCascadeMultipliers = false,
  allowCollectMarker = false,
  allowLock = false,
  requiredLockSymbolId,
  onRestoreDefaultLock,
  onSave,
}: {
  config: GridEffectsConfigV8;
  symbols: readonly LinesSymbol[];
  dimensions?: GridDimensions;
  allowFeatureScope: boolean;
  allowCascadeMultipliers?: boolean;
  /** Only the paid grid of a game without features can have a marker. */
  allowCollectMarker?: boolean;
  allowLock?: boolean;
  requiredLockSymbolId?: string;
  onRestoreDefaultLock?: () => void;
  onSave: (label: string, next: GridEffectsConfigV8) => void;
}) {
  function commit(label: string, next: GridEffectsConfigV8) {
    onSave(label, normalizeGridEffectsForSave(next, symbols));
  }
  function move(index: number, offset: number) {
    const actions = config.actions.slice();
    const previous = actions[index];
    const next = actions[index + offset];
    if (!previous || !next) return;
    actions[index + offset] = previous;
    actions[index] = next;
    commit("Reorder grid actions", { ...config, actions });
  }

  const totalLocks = config.actions.filter(
    (action) => action.kind === "lock",
  ).length;
  const triggerLocks = requiredLockSymbolId
    ? config.actions.filter(
        (action) =>
          action.kind === "lock" &&
          action.select.kind === "symbol" &&
          action.select.id === requiredLockSymbolId,
      ).length
    : 0;
  const lockConstraintViolated =
    requiredLockSymbolId !== undefined &&
    (totalLocks !== 1 || triggerLocks !== 1);
  const requiredSymbolName = requiredLockSymbolId
    ? (symbols.find(({ id }) => id === requiredLockSymbolId)?.name ??
      requiredLockSymbolId)
    : "";

  return (
    <>
      {lockConstraintViolated && (
        <div className="studio-feature-warning" role="alert">
          Hold &amp; Spin requires exactly one Lock weighted coins action
          targeting {requiredSymbolName}.
          {onRestoreDefaultLock && (
            <div className="studio-preview-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={onRestoreDefaultLock}
              >
                Restore default Lock action
              </Button>
            </div>
          )}
        </div>
      )}
      <RepeatRules
        key={JSON.stringify([
          config.repeat,
          config.limit,
          config.untilNoWin ?? false,
          config.cascadeMultipliers,
          config.refill,
          config.actions.map((a) => a.kind),
        ])}
        config={config}
        symbols={symbols}
        allowCascadeMultipliers={allowCascadeMultipliers}
        save={(next) => commit("Edit grid repeat and weights", next)}
      />
      <h3>Ordered grid actions</h3>
      <p className="studio-feature-notice">
        {allowLock
          ? `Actions run in order before Win Rules. Keep exactly one Lock weighted coins action targeting ${requiredSymbolName || "the Hold & Spin trigger symbol"}.`
          : allowFeatureScope
            ? "Actions run in order before Win Rules, including after each refill or respin. Feature-scoped holds persist across Free Spins."
            : "Actions run in order before Win Rules, including after each refill or respin. Sticky cells stay fixed for this spin."}
      </p>
      <ol className="studio-grid-effect-actions">
        {config.actions.map((action, index) => (
          <li key={action.id}>
            <fieldset>
              <legend>
                {index + 1}. {actionLabel(action.kind)}
                {action.kind === "lock"
                  ? " (Hold & Spin)"
                  : action.kind === "hold" && action.scope === "feature"
                    ? allowLock
                      ? " (Sticky across Hold & Spin)"
                      : " (Sticky across Free Spins)"
                    : ""}
                {action.marker !== undefined &&
                  ` (times visible ${symbols.find(({ id }) => id === action.marker)?.name ?? action.marker})`}
              </legend>
              <ActionForm
                key={JSON.stringify([
                  action,
                  dimensions.reels,
                  dimensions.rows,
                  allowFeatureScope,
                  allowLock,
                  config.repeat,
                ])}
                action={action}
                symbols={symbols}
                dimensions={dimensions}
                allowFeatureScope={allowFeatureScope}
                allowLock={allowLock}
                {...(requiredLockSymbolId !== undefined && {
                  defaultLockSymbolId: requiredLockSymbolId,
                })}
                {...(allowCollectMarker && {
                  collectMarker: { singleGrid: config.repeat === "none" },
                })}
                save={(next) =>
                  commit("Edit grid action", {
                    ...config,
                    actions: config.actions.map((item) =>
                      item.id === action.id ? next : item,
                    ),
                  })
                }
              />
              <div className="studio-preview-actions">
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  disabled={index === 0}
                  aria-label={`Move action ${index + 1} up`}
                  onClick={() => move(index, -1)}
                >
                  Move up
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  disabled={index === config.actions.length - 1}
                  aria-label={`Move action ${index + 1} down`}
                  onClick={() => move(index, 1)}
                >
                  Move down
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  aria-label={`Remove action ${index + 1}`}
                  onClick={() =>
                    commit("Remove grid action", {
                      ...config,
                      actions: config.actions.filter(
                        (item) => item.id !== action.id,
                      ),
                    })
                  }
                >
                  Remove action
                </Button>
              </div>
            </fieldset>
          </li>
        ))}
      </ol>
      <div className="studio-preview-actions">
        <Button
          type="button"
          wrap
          disabled={config.actions.length >= maxGridActions}
          onClick={() =>
            commit("Add grid action", {
              ...config,
              actions: [
                ...config.actions,
                {
                  id: `action-${crypto.randomUUID()}`,
                  kind: "mystery",
                  select: { kind: "random" },
                },
              ],
            })
          }
        >
          Add action
        </Button>
      </div>
    </>
  );
}

export function GridEffectsEditor({
  value,
  config,
  edit,
  revisionId,
  onEnableFreeSpins,
  onEnableHoldSpin,
  onOpenGameView,
}: {
  onOpenGameView?: (view: SymbolDropsView) => void;
  value: LinesDraft;
  config: GridEffectsConfigV8;
  edit: Edit;
  revisionId: number;
  onEnableFreeSpins?: () => void;
  onEnableHoldSpin?: () => void;
}) {
  const [view, setView] = useState<(typeof views)[number]>("Flow");
  const symbols = value.symbols.filter(({ enabled }) => enabled);
  const roundCounter = config.roundCounter;
  const reelShift = config.reelShift;
  const symbolDrops = config.symbolDrops;
  const dimensions = draftDimensions(value);
  const layout = value.winRules?.layout;
  const shiftBlocker =
    value.source === "independent" ||
    value.freeSpins ||
    value.holdSpin ||
    hasAlternateWager(value)
      ? "Reel shift requires cyclic reels on an ordinary paid spin without features."
      : config.repeat !== "none" ||
          config.actions.length > 0 ||
          roundCounter ||
          symbolDrops
        ? "Set Repeat behavior to No repeat and remove other grid actions first."
        : layout &&
            layout.inactive.some(([reel, row]) =>
              isActive(layout, [reel, row + 1]),
            )
          ? "Active cells must start at the top and have no gaps."
          : undefined;
  const crossingRule =
    value.autoRoundCounter?.crossingPrize === true
      ? value.winRules?.rules.find((r) =>
          isCounterCrossingRuleFor(r, roundCounter?.wildSymbolId),
        )
      : undefined;
  const crossingAmountMicros = crossingRule?.awards[0]?.amount ?? null;
  function change(label: string, next: GridEffectsConfigV8) {
    edit(label, (current) => ({ ...current, gridEffects: next }));
  }

  return (
    <>
      <StageInspector title="Inspector">
        <div className="studio-feature-inspector">
          <h2>Grid effects</h2>
          <p>
            {roundCounter
              ? "Paid-round counter carries 0–6 markers across paid spins, converts at 7 via Mystery, and resets to 0."
              : reelShift
                ? "Score the starting grid and score again if any selected reel shifts."
                : symbolDrops
                  ? "Score each board, collect, then drop until no value symbol is due to leave."
                  : "Actions run in order before Win Rules, including after each refill or respin."}
          </p>
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>Paid-round counter</span>
              <b>
                {roundCounter
                  ? `${roundCounter.markerSymbolId} → ${roundCounter.wildSymbolId} (at ${roundCounter.threshold})`
                  : "Off"}
              </b>
            </div>
            <div className="studio-feature-row">
              <span>Repeat behavior</span>
              <b>
                {config.repeat === "cascade"
                  ? config.untilNoWin
                    ? "Cascade (until no win)"
                    : "Cascade"
                  : config.repeat === "respin"
                    ? "Respin"
                    : "None"}
              </b>
            </div>
            <div className="studio-feature-row">
              <span>{config.untilNoWin ? "Safety bound" : "Repeat limit"}</span>
              <b>{config.limit}</b>
            </div>
            <div className="studio-feature-row">
              <span>Ordered actions</span>
              <b>{config.actions.length}</b>
            </div>
          </div>
          {view !== "Rules" && (
            <Button
              type="button"
              variant="secondary"
              wrap
              className="studio-preview-full"
              onClick={() => setView("Rules")}
            >
              Edit grid rules
            </Button>
          )}
          {view !== "Test" && (
            <Button
              type="button"
              variant="secondary"
              wrap
              className="studio-preview-full"
              onClick={() => setView("Test")}
            >
              Test round →
            </Button>
          )}
        </div>
      </StageInspector>

      <div className="studio-feature-head">
        <h2>Grid effects</h2>
        <div
          className={segmentedClassName()}
          role="group"
          aria-label="Feature views"
        >
          {views.map((name) => (
            <button
              type="button"
              key={name}
              aria-pressed={view === name}
              onClick={() => setView(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {view === "Flow" && (
        <>
          <ol className="studio-grid-effect-flow" aria-label="Grid effect flow">
            <li>Reveal starting grid</li>
            {roundCounter ? (
              <>
                <li>
                  Add visible {roundCounter.markerSymbolId} markers to saved
                  counter (0–6)
                </li>
                <li>
                  At {roundCounter.threshold}+: convert all visible{" "}
                  {roundCounter.markerSymbolId} to {roundCounter.wildSymbolId}{" "}
                  via Mystery and reset counter to 0
                </li>
              </>
            ) : (
              config.actions.map((action) => (
                <li key={action.id}>
                  {actionLabel(action.kind)}
                  {action.kind === "hold" && action.scope === "feature"
                    ? " (Free Spins)"
                    : ""}
                  {action.values &&
                    ` (${action.values.map(([amount]) => formatAmount(BigInt(amount))).join(", ")})`}
                </li>
              ))
            )}
            <li>Evaluate and credit Win Rules</li>
            <li>
              {reelShift
                ? `Shift eligible reels with ${reelShift.marker} just above the window, then evaluate and credit again`
                : symbolDrops
                  ? `Collect, remove value symbols ${symbolDrops.leave ? "once collected" : "always"}, drop the next stops and evaluate again`
                  : config.repeat === "cascade"
                    ? config.untilNoWin
                      ? `Remove accepted wins, drop and refill until no win · safety bound ${config.limit}`
                      : `Remove accepted wins, drop and refill · up to ${config.limit}`
                    : config.repeat === "respin"
                      ? `Respin unheld cells · up to ${config.limit}`
                      : "No repeat · settle spin"}
            </li>
            <li>Settle round</li>
          </ol>
          <div className="studio-preview-actions">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setView("Rules")}
            >
              Edit grid rules
            </Button>
          </div>
        </>
      )}
      {view === "Rules" && (
        <fieldset className="studio-feature-card">
          <legend>Reel shift</legend>
          <p className="studio-note">
            After the starting grid pays, selected reels with the marker one
            stop above the window move down together. If any reel moves, the new
            grid pays once more.
          </p>
          {reelShift ? (
            <div className="studio-reel-shift-fields">
              <label>
                Shift marker
                <select
                  className="studio-reel-shift-control"
                  value={reelShift.marker}
                  onChange={(event) => {
                    change("Change reel shift marker", {
                      ...config,
                      reelShift: {
                        ...reelShift,
                        marker: event.currentTarget.value,
                      },
                    });
                  }}
                >
                  {symbols.map((symbol) => (
                    <option key={symbol.id} value={symbol.id}>
                      {symbol.name}
                    </option>
                  ))}
                </select>
              </label>
              <div
                className="studio-reel-shift-reels"
                role="group"
                aria-label="Eligible reels"
              >
                {Array.from({ length: dimensions.reels }, (_, reel) => {
                  const selected = reelShift.reels.includes(reel);
                  return (
                    <label key={reel} className="studio-reel-shift-control">
                      Reel {reel + 1}
                      <input
                        type="checkbox"
                        checked={selected}
                        disabled={selected && reelShift.reels.length === 1}
                        onChange={() => {
                          const reels = selected
                            ? reelShift.reels.filter((item) => item !== reel)
                            : [...reelShift.reels, reel].sort((a, b) => a - b);
                          change("Change eligible shift reels", {
                            ...config,
                            reelShift: { ...reelShift, reels },
                          });
                        }}
                      />
                    </label>
                  );
                })}
              </div>
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  change("Disable reel shift", {
                    repeat: "none",
                    limit: 0,
                    actions: [],
                  })
                }
              >
                Disable reel shift
              </Button>
            </div>
          ) : (
            <>
              {shiftBlocker && <p className="studio-note">{shiftBlocker}</p>}
              <Button
                type="button"
                variant="secondary"
                disabled={shiftBlocker !== undefined || symbols.length === 0}
                onClick={() => {
                  const marker = symbols[0]?.id;
                  if (marker !== undefined)
                    change("Enable reel shift", {
                      ...config,
                      reelShift: {
                        marker,
                        reels: Array.from(
                          { length: dimensions.reels },
                          (_, reel) => reel,
                        ),
                      },
                    });
                }}
              >
                Enable reel shift
              </Button>
            </>
          )}
        </fieldset>
      )}
      {view === "Rules" && (
        <SymbolDropsFields
          value={value}
          config={config}
          change={change}
          onOpenView={onOpenGameView}
        />
      )}
      {view === "Rules" && !reelShift && !symbolDrops && (
        <>
          <fieldset
            className="studio-feature-card"
            aria-label="Paid-round counter"
          >
            <legend>Paid-round counter (0–6 → 7)</legend>
            <p className="studio-note">
              Optional. Carry a bounded counter across paid rounds on small
              cyclic strips (no features or repeats). At 7+, Mystery converts
              visible markers to an off-strip wild before Win Rules and resets
              the counter to 0.
            </p>
            {!roundCounter ? (
              (() => {
                const blockers = roundCounterEligibilityIssues(value);
                return (
                  <div className="studio-feature-fields">
                    {blockers.length > 0 && (
                      <div
                        role="note"
                        aria-label="Paid-round counter requirements"
                      >
                        <p className="studio-note">
                          Resolve these items before enabling a paid-round
                          counter (your current game settings will not be
                          discarded automatically):
                        </p>
                        <ul className="studio-note">
                          {blockers.map((reason) => (
                            <li key={reason}>{reason}</li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="studio-preview-actions">
                      <Button
                        type="button"
                        variant="secondary"
                        wrap
                        disabled={blockers.length > 0}
                        onClick={() =>
                          edit("Enable paid-round counter", enableRoundCounter)
                        }
                      >
                        Enable paid-round counter
                      </Button>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="studio-feature-fields">
                <label>
                  Marker symbol
                  <select
                    aria-label="Counter marker symbol"
                    value={roundCounter.markerSymbolId}
                    onChange={(event) => {
                      const nextMarker = event.currentTarget.value;
                      if (nextMarker === roundCounter.wildSymbolId) return;
                      edit("Set counter marker symbol", (current) =>
                        applyRoundCounterConfig(
                          current,
                          nextMarker,
                          roundCounter.wildSymbolId,
                        ),
                      );
                    }}
                  >
                    {symbols
                      .filter((s) => s.id !== roundCounter.wildSymbolId)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.id})
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Off-strip wild symbol
                  <select
                    aria-label="Counter wild symbol"
                    value={roundCounter.wildSymbolId}
                    onChange={(event) => {
                      const nextWild = event.currentTarget.value;
                      if (nextWild === roundCounter.markerSymbolId) return;
                      edit("Set counter wild symbol", (current) =>
                        applyRoundCounterConfig(
                          current,
                          roundCounter.markerSymbolId,
                          nextWild,
                        ),
                      );
                    }}
                  >
                    {symbols
                      .filter((s) => s.id !== roundCounter.markerSymbolId)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({s.id})
                        </option>
                      ))}
                  </select>
                </label>
                <label className="studio-checkbox">
                  <input
                    type="checkbox"
                    checked={crossingAmountMicros !== null}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      edit(
                        checked
                          ? "Enable 2× crossing prize"
                          : "Remove crossing prize",
                        (current) =>
                          applyRoundCounterConfig(
                            current,
                            roundCounter.markerSymbolId,
                            roundCounter.wildSymbolId,
                            {
                              crossingPrizeMicros: checked ? "2000000" : null,
                            },
                          ),
                      );
                    }}
                  />
                  Include proposed flat crossing prize (scatter on wild, default
                  2×)
                </label>
                {crossingAmountMicros !== null && (
                  <label>
                    Crossing prize (wager ×)
                    <input
                      type="number"
                      aria-label="Crossing prize multiplier"
                      min={1}
                      max={1000}
                      step={1}
                      value={Math.max(
                        1,
                        Math.round(Number(crossingAmountMicros) / 1_000_000),
                      )}
                      onChange={(event) => {
                        const mult = Math.max(
                          1,
                          Math.min(
                            1000,
                            Math.trunc(Number(event.currentTarget.value) || 1),
                          ),
                        );
                        edit("Set crossing prize", (current) =>
                          applyRoundCounterConfig(
                            current,
                            roundCounter.markerSymbolId,
                            roundCounter.wildSymbolId,
                            {
                              crossingPrizeMicros: (
                                BigInt(mult) * 1_000_000n
                              ).toString(),
                            },
                          ),
                        );
                      }}
                    />
                  </label>
                )}
                <div className="studio-preview-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    wrap
                    onClick={() =>
                      edit("Disable paid-round counter", disableRoundCounter)
                    }
                  >
                    Disable paid-round counter
                  </Button>
                </div>
              </div>
            )}
          </fieldset>
          {roundCounter ? (
            <p className="studio-note">
              Repeats and other grid actions are disabled while the paid-round
              counter is active.
            </p>
          ) : (
            <GridEffectsConfigForm
              config={config}
              symbols={symbols}
              dimensions={draftDimensions(value)}
              allowFeatureScope={false}
              allowCascadeMultipliers
              allowCollectMarker={!hasAlternateWager(value)}
              onSave={change}
            />
          )}
        </>
      )}
      {view === "Test" && <FeatureTest key={revisionId} value={value} />}
      <FeatureActions
        canEnable={
          symbols.length > 0 && !roundCounter && !reelShift && !symbolDrops
        }
        onEnableFreeSpins={onEnableFreeSpins}
        onEnableHoldSpin={onEnableHoldSpin}
        disable={[
          {
            label: "Disable Grid effects",
            onClick: () => edit("Disable Grid Effects", withoutGridEffects),
          },
        ]}
      />
    </>
  );
}
