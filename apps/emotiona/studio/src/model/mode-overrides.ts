import { withoutCascadeMultipliers } from "../round-contract/grid-effects";
import type { GridEffectsConfigV8 } from "../round-contract/grid-effects";
import { classicWinRules } from "../round-contract/win-rules";
import type { WinRules } from "../round-contract/win-rules";
import type {
  DraftLine,
  LinesAward,
  LinesDraft,
  LinesSymbol,
  ReelStop,
} from "./lines-draft";
import type { PaytableSettings } from "./paytable-model";
import type { ReelConstraints } from "./reel-constraints";
import { cellWeightRows } from "./reel-source";
import type { CellWeights, ReelSource } from "./reel-source";
import type { ReelWeighting } from "./reel-weighting";

export const linesMode = { id: "base", label: "Base game" } as const;

export const modeOverrideSections = [
  "reels",
  "paytable",
  "lines",
  "winRules",
  "gridEffects",
] as const;

export type ModeOverrideSection = (typeof modeOverrideSections)[number];

export interface ModeReelsOverride {
  readonly source: ReelSource;
  readonly strips: readonly (readonly string[])[];
  readonly cellWeights?: CellWeights;
  readonly reelWeights?: readonly ReelWeighting[];
  readonly lockedStops?: readonly ReelStop[];
  readonly reelConstraints?: readonly ReelConstraints[];
}

export interface ModePaytableOverride {
  readonly awards: readonly LinesAward[];
  readonly paytable?: PaytableSettings;
}

export type ModeWinRules = Omit<WinRules, "layout">;

export interface ModeOverride {
  readonly reels?: ModeReelsOverride;
  readonly paytable?: ModePaytableOverride;
  readonly lines?: readonly DraftLine[];
  readonly winRules?: ModeWinRules;
  readonly gridEffects?: GridEffectsConfigV8 | null;
}

export interface ModeInfo {
  readonly id: string;
  readonly label: string;
}

export interface ModeInheritanceMap {
  readonly source?: boolean;
  readonly awards?: boolean;
  readonly lines?: boolean;
  readonly winRules?: boolean;
  readonly gridEffects?: boolean;
}

export interface ResolvedModeDraft {
  readonly modeId: string;
  readonly modeLabel: string;
  readonly isChild: boolean;
  readonly draft: LinesDraft;
  readonly inherited: Readonly<Record<ModeOverrideSection, boolean>>;
  readonly overridden: Readonly<Record<ModeOverrideSection, boolean>>;
}

const sectionNames: Readonly<Record<ModeOverrideSection, string>> = {
  reels: "reels",
  paytable: "paytable",
  lines: "paylines",
  winRules: "win rules",
  gridEffects: "grid effects",
};

const baseOnlyModes: readonly ModeInfo[] = Object.freeze([linesMode]);
const modeListCache = new Map<string, readonly ModeInfo[]>([
  [`${linesMode.id}:${linesMode.label}`, baseOnlyModes],
]);

/**
 * Memoized reactive list of enabled game modes for `useStudioSelector`.
 * Always returns a referentially stable array when the set of enabled modes
 * is unchanged, preventing `useSyncExternalStore` render loops.
 */
export function enabledModes(draft: LinesDraft): readonly ModeInfo[] {
  const entries: ModeInfo[] = [linesMode];
  if (draft.wagerModes) {
    for (const wagerMode of draft.wagerModes) {
      if (wagerMode.kind === "ante-bet" && wagerMode.enabled) {
        entries.push({
          id: wagerMode.id,
          label: wagerMode.label,
        });
      }
    }
  }
  if (draft.freeSpins) {
    entries.push({
      id: draft.freeSpins.modeId,
      label:
        draft.freeSpins.modeId === "free-spins"
          ? "Free Spins"
          : draft.freeSpins.modeId,
    });
  }
  if (draft.holdSpin) {
    entries.push({
      id: draft.holdSpin.modeId,
      label:
        draft.holdSpin.modeId === "hold-spin"
          ? "Hold & Spin"
          : draft.holdSpin.modeId,
    });
  }
  const key = entries.map(({ id, label }) => `${id}:${label}`).join("|");
  const cached = modeListCache.get(key);
  if (cached) return cached;
  const frozen = Object.freeze(entries.map((entry) => Object.freeze(entry)));
  modeListCache.set(key, frozen);
  return frozen;
}

export function enabledFeatureModeIds(draft: LinesDraft): readonly string[] {
  const ids: string[] = [];
  if (draft.freeSpins) ids.push(draft.freeSpins.modeId);
  if (draft.holdSpin) ids.push(draft.holdSpin.modeId);
  return ids;
}

/**
 * Derives the effective active mode ID from stored mode state, automatically
 * falling back to `"base"` whenever the stored mode is no longer enabled
 * (for example after undo/redo or disabling a feature).
 */
export function effectiveModeId(
  draft: LinesDraft,
  storedModeId: string,
): string {
  const modes = enabledModes(draft);
  return modes.some(({ id }) => id === storedModeId)
    ? storedModeId
    : linesMode.id;
}

export function modeLabel(draft: LinesDraft, modeId: string): string {
  const match = enabledModes(draft).find(({ id }) => id === modeId);
  if (match) return match.label;
  const wagerMatch = draft.wagerModes?.find(({ id }) => id === modeId);
  if (wagerMatch) return wagerMatch.label;
  if (modeId === linesMode.id) return linesMode.label;
  if (modeId === "free-spins") return "Free Spins";
  if (modeId === "hold-spin") return "Hold & Spin";
  return modeId;
}

export function modeEditLabel(
  draft: LinesDraft,
  modeId: string,
  baseLabel: string,
): string {
  if (modeId === linesMode.id) return baseLabel;
  const label = modeLabel(draft, modeId);
  if (baseLabel.includes(label)) return baseLabel;
  return `${label}: ${baseLabel}`;
}

export function modeTransitionLabel(
  label: string,
  kind: "override" | "revert" | "detach-all" | "revert-all",
  section?: ModeOverrideSection,
): string {
  switch (kind) {
    case "override":
      return `Override ${label} ${section ? sectionNames[section] : "section"}`;
    case "revert":
      return `Revert ${label} ${section ? sectionNames[section] : "section"} to Base`;
    case "detach-all":
      return `Detach all ${label} sections`;
    case "revert-all":
      return `Revert all ${label} sections to Base`;
  }
}

export function cellWeightRowsForSymbols(
  symbols: readonly LinesSymbol[],
  cellWeights: CellWeights | undefined,
): CellWeights {
  const weights = new Map(cellWeights);
  return symbols
    .filter(({ enabled }) => enabled)
    .map(({ id, weight }) => [id, weights.get(id) ?? weight.value]);
}

function stripWinRulesLayout(winRules: WinRules): ModeWinRules {
  return {
    between: winRules.between,
    stack: winRules.stack,
    wilds: structuredClone(winRules.wilds),
    multipliers: structuredClone(winRules.multipliers),
    rules: structuredClone(winRules.rules),
  };
}

function baseReelsSnapshot(draft: LinesDraft): ModeReelsOverride {
  return {
    source: draft.source ?? "cyclic",
    strips: draft.strips.map((strip) => [...strip]),
    cellWeights: cellWeightRows(draft).map(([id, weight]) => [id, weight]),
    reelWeights: draft.reelWeights ? structuredClone(draft.reelWeights) : [],
    lockedStops: draft.lockedStops
      ? draft.lockedStops.map((stop) => ({ ...stop }))
      : [],
    reelConstraints: draft.reelConstraints
      ? structuredClone(draft.reelConstraints)
      : [],
  };
}

function basePaytableSnapshot(draft: LinesDraft): ModePaytableOverride {
  return {
    awards: draft.awards.map((award) => ({ ...award })),
    ...(draft.paytable !== undefined && {
      paytable: structuredClone(draft.paytable),
    }),
  };
}

function baseLinesSnapshot(draft: LinesDraft): readonly DraftLine[] {
  return draft.lines.map((line) => ({
    ...line,
    rows: [...line.rows],
  }));
}

function baseWinRulesSnapshot(draft: LinesDraft): ModeWinRules {
  return stripWinRulesLayout(draft.winRules ?? classicWinRules);
}

/** Settings that only base play can use are never copied into a feature. */
function isInheritableGridEffects(settings: GridEffectsConfigV8) {
  return !settings.reelShift && !settings.symbolDrops;
}

function baseGridEffectsSnapshot(
  draft: LinesDraft,
): GridEffectsConfigV8 | null {
  return draft.gridEffects && isInheritableGridEffects(draft.gridEffects)
    ? structuredClone(withoutCascadeMultipliers(draft.gridEffects))
    : null;
}

function setModeOverride(
  draft: LinesDraft,
  modeId: string,
  nextOverride: ModeOverride | undefined,
): LinesDraft {
  const existing = draft.modeOverrides ?? {};
  const cleanedEntries: [string, ModeOverride][] = [];
  for (const [id, entry] of Object.entries(existing)) {
    if (id === modeId) continue;
    if (Object.keys(entry).length > 0) cleanedEntries.push([id, entry]);
  }
  if (nextOverride && Object.keys(nextOverride).length > 0) {
    cleanedEntries.push([modeId, nextOverride]);
  }
  if (cleanedEntries.length === 0) {
    if (draft.modeOverrides === undefined) return draft;
    const next = { ...draft };
    delete next.modeOverrides;
    return next;
  }
  return {
    ...draft,
    modeOverrides: Object.fromEntries(cleanedEntries),
  };
}

export function resolveModeDraft(
  draft: LinesDraft,
  requestedModeId: string,
): ResolvedModeDraft {
  const modeId = requestedModeId || linesMode.id;
  const label = modeLabel(draft, modeId);
  const isChild = modeId !== linesMode.id;
  if (!isChild) {
    return {
      modeId: linesMode.id,
      modeLabel: linesMode.label,
      isChild: false,
      draft,
      inherited: {
        reels: false,
        paytable: false,
        lines: false,
        winRules: false,
        gridEffects: false,
      },
      overridden: {
        reels: false,
        paytable: false,
        lines: false,
        winRules: false,
        gridEffects: false,
      },
    };
  }

  const override = draft.modeOverrides?.[modeId];
  const reelsOverridden = override?.reels !== undefined;
  const paytableOverridden = override?.paytable !== undefined;
  const linesOverridden = override?.lines !== undefined;
  const winRulesOverridden = override?.winRules !== undefined;
  const gridEffectsOverridden = override?.gridEffects !== undefined;

  const baseLayout = draft.winRules?.layout;
  const resolvedWinRules: WinRules | undefined = winRulesOverridden
    ? {
        ...override.winRules,
        ...(baseLayout !== undefined && { layout: baseLayout }),
      }
    : draft.winRules;

  const resolvedGridEffects: GridEffectsConfigV8 | undefined =
    gridEffectsOverridden
      ? (override.gridEffects ?? undefined)
      : draft.gridEffects && isInheritableGridEffects(draft.gridEffects)
        ? withoutCascadeMultipliers(draft.gridEffects)
        : undefined;

  const resolvedDraft: LinesDraft = {
    ...draft,
    ...(reelsOverridden
      ? {
          source: override.reels.source,
          strips: override.reels.strips,
          cellWeights: override.reels.cellWeights ?? [],
          reelWeights: override.reels.reelWeights ?? [],
          lockedStops: override.reels.lockedStops ?? [],
          reelConstraints: override.reels.reelConstraints ?? [],
        }
      : {}),
    ...(paytableOverridden
      ? {
          awards: override.paytable.awards,
          ...(override.paytable.paytable !== undefined
            ? { paytable: override.paytable.paytable }
            : {}),
        }
      : {}),
    ...(linesOverridden ? { lines: override.lines } : {}),
    ...(resolvedWinRules !== undefined ? { winRules: resolvedWinRules } : {}),
    ...(resolvedGridEffects !== undefined
      ? { gridEffects: resolvedGridEffects }
      : {}),
  };

  if (paytableOverridden && override.paytable.paytable === undefined) {
    delete (resolvedDraft as { paytable?: PaytableSettings }).paytable;
  }
  if (resolvedWinRules === undefined) {
    delete (resolvedDraft as { winRules?: WinRules }).winRules;
  }
  if (resolvedGridEffects === undefined) {
    delete (resolvedDraft as { gridEffects?: GridEffectsConfigV8 }).gridEffects;
  }

  return {
    modeId,
    modeLabel: label,
    isChild: true,
    draft: resolvedDraft,
    inherited: {
      reels: !reelsOverridden,
      paytable: !paytableOverridden,
      lines: !linesOverridden,
      winRules: !winRulesOverridden,
      gridEffects: !gridEffectsOverridden,
    },
    overridden: {
      reels: reelsOverridden,
      paytable: paytableOverridden,
      lines: linesOverridden,
      winRules: winRulesOverridden,
      gridEffects: gridEffectsOverridden,
    },
  };
}

export function overrideSection(
  draft: LinesDraft,
  modeId: string,
  section: ModeOverrideSection,
): LinesDraft {
  if (modeId === linesMode.id) return draft;
  const existing = draft.modeOverrides?.[modeId] ?? {};
  if (existing[section] !== undefined) return draft;

  let patch: ModeOverride;
  switch (section) {
    case "reels":
      patch = { reels: baseReelsSnapshot(draft) };
      break;
    case "paytable":
      patch = { paytable: basePaytableSnapshot(draft) };
      break;
    case "lines":
      patch = { lines: baseLinesSnapshot(draft) };
      break;
    case "winRules":
      patch = { winRules: baseWinRulesSnapshot(draft) };
      break;
    case "gridEffects":
      patch = { gridEffects: baseGridEffectsSnapshot(draft) };
      break;
  }
  return setModeOverride(draft, modeId, { ...existing, ...patch });
}

export function revertSection(
  draft: LinesDraft,
  modeId: string,
  section: ModeOverrideSection,
): LinesDraft {
  if (modeId === linesMode.id) return draft;
  const existing = draft.modeOverrides?.[modeId];
  if (!existing || existing[section] === undefined) return draft;
  const next: { -readonly [K in keyof ModeOverride]?: ModeOverride[K] } = {
    ...existing,
  };
  delete next[section];
  return setModeOverride(draft, modeId, next);
}

export function detachAllSections(
  draft: LinesDraft,
  modeId: string,
): LinesDraft {
  if (modeId === linesMode.id) return draft;
  let next = draft;
  for (const section of modeOverrideSections) {
    next = overrideSection(next, modeId, section);
  }
  return next;
}

export function revertAllSections(
  draft: LinesDraft,
  modeId: string,
): LinesDraft {
  if (modeId === linesMode.id) return draft;
  if (!draft.modeOverrides?.[modeId]) return draft;
  return setModeOverride(draft, modeId, undefined);
}

/**
 * Sets a mode's Grid Effects directly:
 * - On Base: `undefined` / `null` clears `draft.gridEffects`; an object sets it.
 * - On a child mode: `undefined` reverts to Inherit from Base, `null` explicitly
 *   disables Grid Effects in this mode, and an object overrides Grid Effects.
 */
export function setModeGridEffects(
  draft: LinesDraft,
  modeId: string,
  next: GridEffectsConfigV8 | null | undefined,
): LinesDraft {
  if (modeId === linesMode.id) {
    if (!next) {
      const updated = { ...draft };
      delete updated.gridEffects;
      return updated;
    }
    return { ...draft, gridEffects: next };
  }
  if (next === undefined) {
    return revertSection(draft, modeId, "gridEffects");
  }
  if (next?.reelShift) {
    throw new Error("Reel shift is allowed only in the base mode.");
  }
  if (next?.symbolDrops) {
    throw new Error("Symbol drops is allowed only in the base mode.");
  }
  const existing = draft.modeOverrides?.[modeId] ?? {};
  return setModeOverride(draft, modeId, {
    ...existing,
    gridEffects: next && withoutCascadeMultipliers(next),
  });
}

/**
 * Applies a section-scoped edit to either the base mode or an overridden child
 * mode section. Refuses to silently mutate base when editing an inherited
 * child mode section.
 */
export function editModeSection(
  draft: LinesDraft,
  modeId: string,
  section: ModeOverrideSection,
  updater: (resolvedDraft: LinesDraft) => LinesDraft,
): LinesDraft {
  if (modeId === linesMode.id) {
    return updater(draft);
  }
  const resolved = resolveModeDraft(draft, modeId);
  if (resolved.inherited[section]) {
    throw new Error(
      `Override ${resolved.modeLabel} ${sectionNames[section]} before editing.`,
    );
  }
  const updated = updater(resolved.draft);
  if (updated === resolved.draft) return draft;
  const existing = draft.modeOverrides?.[modeId] ?? {};
  switch (section) {
    case "reels":
      return setModeOverride(draft, modeId, {
        ...existing,
        reels: {
          source: updated.source ?? "cyclic",
          strips: updated.strips,
          ...(updated.cellWeights !== undefined && {
            cellWeights: updated.cellWeights,
          }),
          ...(updated.reelWeights !== undefined && {
            reelWeights: updated.reelWeights,
          }),
          ...(updated.lockedStops !== undefined && {
            lockedStops: updated.lockedStops,
          }),
          ...(updated.reelConstraints !== undefined && {
            reelConstraints: updated.reelConstraints,
          }),
        },
      });
    case "paytable":
      return setModeOverride(draft, modeId, {
        ...existing,
        paytable: {
          awards: updated.awards,
          ...(updated.paytable !== undefined && { paytable: updated.paytable }),
        },
      });
    case "lines":
      return setModeOverride(draft, modeId, {
        ...existing,
        lines: updated.lines,
      });
    case "winRules":
      if (!updated.winRules) {
        throw new Error(
          `[${modeId} · winRules] Use Revert to Base instead of clearing Win Rules.`,
        );
      }
      return setModeOverride(draft, modeId, {
        ...existing,
        winRules: stripWinRulesLayout(updated.winRules),
      });
    case "gridEffects":
      return setModeOverride(draft, modeId, {
        ...existing,
        gridEffects: updated.gridEffects ?? null,
      });
  }
}

/**
 * Produces explicit per-mode inheritance flags for `lines-optimizer-v2`
 * (`GeneticSettings.inheritedFromBase`). Only active feature modes are included.
 */
export function inheritedFromBaseForDraft(
  draft: LinesDraft,
): Readonly<Record<string, ModeInheritanceMap>> | undefined {
  const activeIds = enabledFeatureModeIds(draft);
  if (activeIds.length === 0) return undefined;
  const entries = activeIds.map((modeId): [string, ModeInheritanceMap] => {
    const ov = draft.modeOverrides?.[modeId];
    return [
      modeId,
      {
        source: ov?.reels === undefined,
        awards: ov?.paytable === undefined,
        lines: ov?.lines === undefined,
        winRules: ov?.winRules === undefined,
        gridEffects: ov?.gridEffects === undefined,
      },
    ];
  });
  return Object.fromEntries(entries);
}

/**
 * Returns the explicit independent cell weights override for an active feature
 * mode (replacing the legacy top-level `featureWeights` field).
 */
export function featureIndependentWeights(
  draft: LinesDraft,
  modeId?: string,
): CellWeights | undefined {
  const id = modeId ?? draft.freeSpins?.modeId;
  if (!id) return undefined;
  const reels = draft.modeOverrides?.[id]?.reels;
  if (!reels || reels.source !== "independent") return undefined;
  return cellWeightRowsForSymbols(draft.symbols, reels.cellWeights);
}

/**
 * Sets or clears an explicit independent cell weights override for a feature
 * mode inside `modeOverrides[modeId].reels`.
 */
export function withFeatureIndependentWeights(
  draft: LinesDraft,
  weights: CellWeights | undefined,
  modeId?: string,
): LinesDraft {
  const id = modeId ?? draft.freeSpins?.modeId;
  if (!id) return draft;
  if (weights === undefined) {
    return revertSection(draft, id, "reels");
  }
  const existingOverride = draft.modeOverrides?.[id] ?? {};
  const existingReels = existingOverride.reels ?? baseReelsSnapshot(draft);
  return setModeOverride(draft, id, {
    ...existingOverride,
    reels: {
      ...existingReels,
      source: "independent",
      cellWeights: weights,
    },
  });
}
