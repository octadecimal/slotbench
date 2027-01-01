import { freeSpinsVersion, readFreeSpins } from "./free-spins";
import {
  gridEffectsVersion,
  readGridEffects,
  readGridEffectsV8,
  withoutCascadeMultipliers,
  hasMarkerCollect,
} from "./grid-effects";
import type { GridEffectsConfigV8 } from "./grid-effects";
import {
  composedEvaluatorVersion,
  composedMathTag,
  defaultDimensions,
  maxComposedAwards,
  maxComposedBytes,
  maxComposedFeatures,
  maxComposedLines,
  readDimensions,
  readFeatureConfig,
  readWagerMode,
  sortFeatures,
  validateComposedFeatures,
  validateRoundCounter,
  validateReelShift,
  validateSymbolDrops,
  validateWagerMode,
} from "./composed";
import type { FeatureConfig, GridDimensions, WagerMode } from "./composed";
import { readDefinition } from "./consumer";
import {
  independentEvaluatorVersion,
  normalizeIndependentWeights,
  readIndependentWeights,
} from "./independent";
import { readWinRules, readWinRulesV8, winRulesVersion } from "./win-rules";
import { readLayout, topologyEvaluatorVersion, usesTopology } from "./topology";
import type { Layout } from "./topology";
import {
  maximumReturnMathTag,
  readMaximumReturnPolicy,
} from "./maximum-return";
import { awardUnits } from "./resolution-exact";
import { readDraftJson, requireValue } from "./resolution-json";

function object(value: unknown, fields: string): Record<string, unknown> {
  requireValue(
    typeof value === "object" && value !== null && !Array.isArray(value),
    "expected resolution object",
  );
  const allowed = new Set(fields.split(" "));
  requireValue(
    Object.keys(value).every((key) => allowed.has(key)),
    "unknown resolution field",
  );
  return value as Record<string, unknown>;
}

function string(value: unknown): string {
  requireValue(typeof value === "string", "expected string");
  return value;
}

function id(value: unknown): string {
  const result = string(value);
  requireValue(/^[A-Za-z0-9_.-]{1,64}$/u.test(result), "invalid math ID");
  return result;
}

function integer(value: unknown): number {
  requireValue(typeof value === "number", "expected unsigned integer");
  return value;
}

function list<T>(value: unknown, read: (item: unknown) => T, size?: number) {
  requireValue(
    Array.isArray(value) && (size === undefined || value.length === size),
    "invalid resolution array size",
  );
  return Array.from(value, read);
}

function optional<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value == null ? null : read(value);
}

function readAward(value: unknown) {
  const wire = object(value, "symbolId count amount quantize");
  const { quantize } = wire;
  requireValue(
    quantize === "exact" || quantize === "floor" || quantize === "half-up",
    "invalid award quantization",
  );
  return {
    symbolId: string(wire.symbolId),
    count: integer(wire.count),
    amount: list(wire.amount, string),
    quantize,
  } as const;
}

type ModeGridEffectsRaw =
  | { readonly kind: "inherit" }
  | { readonly kind: "disabled" }
  | { readonly kind: "override"; readonly value: unknown };

function readMode(value: unknown, v8: boolean) {
  const wire = object(
    value,
    v8
      ? "id parent symbols strips independentWeights lines awards winRules gridEffects"
      : "id parent symbols strips independentWeights lines awards",
  );
  const strips = optional(wire.strips, (value) =>
    list(value, (strip) => list(strip, string), v8 ? undefined : 5),
  );
  const independentWeights = optional(
    wire.independentWeights,
    readIndependentWeights,
  );
  requireValue(
    strips === null || independentWeights === null,
    "mixed Lines sources",
  );
  const gridEffects: ModeGridEffectsRaw = !Object.hasOwn(wire, "gridEffects")
    ? { kind: "inherit" }
    : wire.gridEffects === null
      ? { kind: "disabled" }
      : { kind: "override", value: wire.gridEffects };
  return {
    id: id(wire.id),
    parent: optional(wire.parent, string),
    symbols: optional(wire.symbols, (value) => list(value, string)),
    source:
      strips !== null
        ? { strips }
        : independentWeights !== null
          ? { independentWeights }
          : null,
    lines: optional(wire.lines, (value) =>
      list(value, (item) => {
        const line = object(item, "id rows");
        return {
          id: string(line.id),
          rows: list(line.rows, integer, v8 ? undefined : 5),
        };
      }),
    ),
    awards: optional(wire.awards, (value) => list(value, readAward)),
    winRules: Object.hasOwn(wire, "winRules") ? wire.winRules : undefined,
    gridEffects,
  };
}

type Mode = ReturnType<typeof readMode>;

function inheritance(id: string, modes: ReadonlyMap<string, Mode>): Mode[] {
  const chain: Mode[] = [];
  let next: string | null = id;
  while (next !== null) {
    requireValue(!chain.some((mode) => mode.id === next), "cyclic inheritance");
    requireValue(chain.length < 16, "inheritance exceeds depth limit");
    const mode = modes.get(next);
    requireValue(mode, "unknown mode reference");
    chain.push(mode);
    next = mode.parent;
  }
  return chain;
}

function inherited<T>(chain: Mode[], field: (mode: Mode) => T | null): T {
  for (const mode of chain) {
    const value = field(mode);
    if (value !== null) return value;
  }
  throw new Error("missing inherited math");
}

function byId(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

type Immutable<T> = T extends object
  ? { readonly [K in keyof T]: Immutable<T[K]> }
  : T;

function freeze<T>(value: T): Immutable<T> {
  if (typeof value === "object" && value !== null) {
    for (const member of Object.values(value)) freeze(member);
    Object.freeze(value);
  }
  return value as Immutable<T>;
}

function resolveMode(
  chain: Mode[],
  definitionId: string,
  version: number,
  streamVersion: number,
) {
  const modeId = chain[0]?.id;
  requireValue(modeId, "missing resolved mode");
  const symbols = inherited(chain, (mode) => mode.symbols)
    .map(id)
    .sort();
  const source = inherited(chain, (mode) => mode.source);
  const independentWeights =
    source.independentWeights &&
    normalizeIndependentWeights(source.independentWeights, symbols);
  const sourceVersion = independentWeights ? independentEvaluatorVersion : 1;
  const strips = source.strips ?? [[], [], [], [], []];
  const lines = inherited(chain, (mode) => mode.lines)
    .map((line) => ({ id: id(line.id), rows: line.rows }))
    .sort((left, right) => byId(left.id, right.id));
  const awards = inherited(chain, (mode) => mode.awards)
    .map(({ symbolId, count, amount, quantize }) => ({
      symbolId,
      count,
      amount: awardUnits(amount, quantize),
    }))
    .sort(
      (left, right) =>
        byId(left.symbolId, right.symbolId) || left.count - right.count,
    );
  const executable = {
    version,
    id: definitionId,
    modeId,
    symbols,
    strips,
    lines,
    awards,
  };
  readDefinition(executable, Boolean(independentWeights));
  const definition = {
    ...executable,
    ...(independentWeights && { independentWeights }),
  };
  const math = [
    "emotiona-lines-math",
    version,
    definition.version,
    sourceVersion,
    streamVersion,
    modeId,
    symbols,
    independentWeights ? { independentWeights } : strips,
    lines.map(({ id, rows }) => [id, rows]),
    awards.map(({ symbolId, count, amount }) => [symbolId, count, amount]),
  ];
  return { definition, math, sourceVersion };
}

// Pay-once conflicts span two editor sections, so name the one to change.
function inSection<T>(
  modeId: string,
  section: "winRules" | "gridEffects",
  read: () => T,
): T {
  try {
    return read();
  } catch (error) {
    if (
      error instanceof Error &&
      /^(Pay once per symbol|Until no win)/u.test(error.message)
    ) {
      throw new Error(`[${modeId} · ${section}] ${error.message}`, {
        cause: error,
      });
    }
    throw error;
  }
}

function resolveComposedMode(
  chain: Mode[],
  draftWinRules: unknown,
  draftGridEffects: unknown,
  dimensions: GridDimensions,
  layout: Layout | undefined,
  /** For a feature mode, the modes whose settings are the base mode's. */
  baseModeIds?: ReadonlySet<string>,
) {
  const modeId = chain[0]?.id;
  requireValue(modeId, "missing resolved mode");
  const symbols = inherited(chain, (mode) => mode.symbols)
    .map(id)
    .sort(byId);
  requireValue(
    symbols.length > 0 && new Set(symbols).size === symbols.length,
    "invalid symbol IDs",
  );
  const source = inherited(chain, (mode) => mode.source);
  const independentWeights =
    source.independentWeights &&
    normalizeIndependentWeights(source.independentWeights, symbols);
  let strips: string[][] | undefined;
  if (!independentWeights) {
    requireValue(
      source.strips !== undefined &&
        source.strips.length === dimensions.reels &&
        source.strips.every(
          (strip) =>
            strip.length > 0 && strip.every((sym) => symbols.includes(sym)),
        ),
      "invalid strip",
    );
    strips = source.strips;
  }
  const linesRaw = inherited(chain, (mode) => mode.lines);
  requireValue(linesRaw.length <= maxComposedLines, "too many lines");
  const lines = linesRaw
    .map((line) => ({ id: id(line.id), rows: line.rows }))
    .sort((left, right) => byId(left.id, right.id));
  const lineGeometries = new Set<string>();
  requireValue(
    new Set(lines.map((l) => l.id)).size === lines.length &&
      lines.every(
        (line) =>
          line.rows.length === dimensions.reels &&
          line.rows.every((row) => row >= 0 && row < dimensions.rows) &&
          (() => {
            const key = line.rows.join(",");
            if (lineGeometries.has(key)) return false;
            lineGeometries.add(key);
            return true;
          })(),
      ),
    "invalid lines",
  );
  const awardsRaw = inherited(chain, (mode) => mode.awards);
  requireValue(awardsRaw.length <= maxComposedAwards, "too many awards");
  const awards = awardsRaw
    .map(({ symbolId, count, amount, quantize }) => ({
      symbolId,
      count,
      amount: awardUnits(amount, quantize),
    }))
    .sort(
      (left, right) =>
        byId(left.symbolId, right.symbolId) || left.count - right.count,
    );
  const awardKeys = new Set<string>();
  requireValue(
    awards.every((award) => {
      const key = `${award.symbolId}:${award.count}`;
      if (awardKeys.has(key)) return false;
      awardKeys.add(key);
      return (
        symbols.includes(award.symbolId) &&
        award.count >= 1 &&
        award.count <= dimensions.reels &&
        BigInt(award.amount) > 0n
      );
    }),
    "invalid awards",
  );

  let rawWinRules: unknown = draftWinRules;
  for (const mode of chain) {
    if (mode.winRules !== undefined) {
      rawWinRules = mode.winRules;
      break;
    }
  }
  requireValue(rawWinRules !== undefined, "Evaluator 8 requires Win Rules");
  let rawGrid: unknown = draftGridEffects;
  let resolvedGridDisabled = false;
  let gridOwner: string | undefined;
  for (const mode of chain) {
    if (mode.gridEffects.kind === "disabled") {
      resolvedGridDisabled = true;
      break;
    }
    if (mode.gridEffects.kind === "override") {
      rawGrid = mode.gridEffects.value;
      gridOwner = mode.id;
      break;
    }
  }
  let gridEffects: GridEffectsConfigV8 | null =
    resolvedGridDisabled || rawGrid === undefined
      ? null
      : inSection(modeId, "gridEffects", () =>
          readGridEffectsV8(rawGrid, symbols, dimensions, layout),
        );
  if (gridEffects && baseModeIds) {
    // A feature takes over the base settings without their cascade
    // multipliers, and cannot list its own.
    requireValue(
      gridEffects.cascadeMultipliers === undefined ||
        gridOwner === undefined ||
        baseModeIds.has(gridOwner),
      "Cascade multipliers are allowed only in the base mode.",
    );
    gridEffects = withoutCascadeMultipliers(gridEffects);
  }
  // The largest cascade multiplier counts against the base award bounds.
  const winRules = inSection(modeId, "winRules", () =>
    readWinRulesV8(
      rawWinRules,
      { symbols, lines, awards },
      dimensions,
      layout,
      gridEffects?.cascadeMultipliers?.at(-1) ?? 1,
    ),
  );
  if (gridEffects?.untilNoWin) {
    inSection(modeId, "gridEffects", () => {
      requireValue(
        winRules.rules.length > 0 &&
          winRules.rules.every((rule) => rule.payOnce === true),
        "Until no win cascades require Pay once per symbol Ways rules.",
      );
    });
  }

  const canonicalSource = independentWeights ? { independentWeights } : strips!;
  const canonicalLines = lines.map(({ id, rows }) => [id, rows] as const);
  const canonicalAwards = awards.map(
    ({ symbolId, count, amount }) => [symbolId, count, amount] as const,
  );

  return {
    modeId,
    symbols,
    strips,
    independentWeights,
    lines,
    awards,
    rawWinRules,
    winRules,
    gridEffects,
    canonicalSource,
    canonicalLines,
    canonicalAwards,
  };
}

function resolveComposedDraft(
  draft: Record<string, unknown>,
  definitionId: string,
  modeId: string,
  version: number,
  streamVersion: number,
  presentation: { label: string; layout: string } | null,
  targetHash: string | null,
) {
  requireValue(
    draft.freeSpins === undefined,
    "Evaluator 8 uses features instead of legacy freeSpins",
  );
  const dimensions =
    draft.dimensions === undefined
      ? defaultDimensions
      : readDimensions(draft.dimensions);
  const layout =
    draft.layout === undefined
      ? undefined
      : readLayout(draft.layout, dimensions);

  const modes = new Map<string, Mode>();
  for (const mode of list(draft.modes, (m) => readMode(m, true))) {
    requireValue(!modes.has(mode.id), "duplicate mode ID");
    modes.set(mode.id, mode);
  }
  for (const mode of modes.keys()) inheritance(mode, modes);

  const baseChain = inheritance(modeId, modes);
  const baseModeIds = new Set(baseChain.map((mode) => mode.id));
  const base = resolveComposedMode(
    baseChain,
    draft.winRules,
    draft.gridEffects,
    dimensions,
    layout,
  );

  const rawFeatures =
    draft.features === undefined ? [] : list(draft.features, readFeatureConfig);
  requireValue(rawFeatures.length <= maxComposedFeatures, "too many features");
  const features: FeatureConfig[] = sortFeatures(rawFeatures);

  const featureModeMap = new Map<
    string,
    ReturnType<typeof resolveComposedMode>
  >();
  for (const feature of features) {
    requireValue(
      !featureModeMap.has(feature.modeId),
      "duplicate feature mode ID",
    );
    featureModeMap.set(
      feature.modeId,
      resolveComposedMode(
        inheritance(feature.modeId, modes),
        draft.winRules,
        draft.gridEffects,
        dimensions,
        layout,
        baseModeIds,
      ),
    );
  }

  validateComposedFeatures(
    features,
    {
      modeId: base.modeId,
      symbols: base.symbols,
      gridEffects: base.gridEffects,
    },
    featureModeMap,
    dimensions,
    layout,
    (featModeId, maxMult) => {
      const fm = featureModeMap.get(featModeId)!;
      readWinRulesV8(
        fm.rawWinRules,
        { symbols: fm.symbols, lines: fm.lines, awards: fm.awards },
        dimensions,
        layout,
        maxMult,
      );
    },
  );

  const baseSymbolsJson = JSON.stringify(base.symbols);
  const baseSourceJson = JSON.stringify(base.canonicalSource);
  const baseLinesJson = JSON.stringify(base.canonicalLines);
  const baseAwardsJson = JSON.stringify(base.canonicalAwards);
  const baseWinRulesJson = JSON.stringify(base.winRules);
  const baseGridEffectsJson = JSON.stringify(
    base.gridEffects && withoutCascadeMultipliers(base.gridEffects),
  );

  const sortedFeatureModes = [...featureModeMap.values()].sort((a, b) =>
    byId(a.modeId, b.modeId),
  );
  const wagerMode: WagerMode | undefined =
    draft.wagerMode === undefined ? undefined : readWagerMode(draft.wagerMode);
  validateWagerMode(
    wagerMode,
    base.modeId,
    features,
    sortedFeatureModes.map((fm) => fm.modeId),
  );
  requireValue(
    wagerMode === undefined ||
      base.gridEffects?.cascadeMultipliers === undefined,
    "Cascade multipliers cannot be used with an Ante Bet or Buy Bonus.",
  );
  for (const fm of sortedFeatureModes) {
    requireValue(
      fm.gridEffects?.roundCounter === undefined,
      "Paid-round counter is allowed only on the base mode",
    );
  }
  requireValue(
    wagerMode === undefined ||
      features.every(
        (feature) => feature.behavior.kind !== "symbol-conversion",
      ),
    "Symbol conversion cannot be used with an Ante Bet or Buy Bonus.",
  );
  validateRoundCounter(base, features, wagerMode, dimensions, layout);
  validateReelShift(base, sortedFeatureModes, wagerMode);
  validateSymbolDrops(base, sortedFeatureModes, wagerMode, dimensions, layout);
  if (
    [base, ...sortedFeatureModes].some(
      (mode) => mode.gridEffects && hasMarkerCollect(mode.gridEffects),
    )
  ) {
    requireValue(
      features.length === 0,
      "A collect marker cannot be used with features.",
    );
    requireValue(
      wagerMode === undefined,
      "A collect marker cannot be used with an Ante Bet or Buy Bonus.",
    );
  }
  const featureOverrides = sortedFeatureModes.map((fm) => {
    const sparse: Record<string, unknown> = {};
    if (JSON.stringify(fm.symbols) !== baseSymbolsJson)
      sparse.symbols = fm.symbols;
    if (JSON.stringify(fm.canonicalSource) !== baseSourceJson)
      sparse.source = fm.canonicalSource;
    if (JSON.stringify(fm.canonicalLines) !== baseLinesJson)
      sparse.lines = fm.canonicalLines;
    if (JSON.stringify(fm.canonicalAwards) !== baseAwardsJson)
      sparse.awards = fm.canonicalAwards;
    if (JSON.stringify(fm.winRules) !== baseWinRulesJson)
      sparse.winRules = fm.winRules;
    if (JSON.stringify(fm.gridEffects) !== baseGridEffectsJson)
      sparse.gridEffects = fm.gridEffects;
    return [fm.modeId, sparse] as const;
  });

  const baseTuple = [
    base.modeId,
    base.symbols,
    base.canonicalSource,
    base.canonicalLines,
    base.canonicalAwards,
    base.winRules,
    base.gridEffects,
  ];
  const executableMath =
    wagerMode === undefined
      ? [
          composedMathTag,
          composedEvaluatorVersion,
          streamVersion,
          dimensions,
          layout ?? null,
          baseTuple,
          featureOverrides,
          features,
        ]
      : [
          composedMathTag,
          composedEvaluatorVersion,
          streamVersion,
          dimensions,
          layout ?? null,
          baseTuple,
          featureOverrides,
          features,
          wagerMode,
        ];
  const maximumReturnPolicy = readMaximumReturnPolicy(
    draft.maximumReturnPolicy,
  );
  const canonicalMath = JSON.stringify(
    maximumReturnPolicy
      ? [maximumReturnMathTag, executableMath, maximumReturnPolicy]
      : executableMath,
  );
  requireValue(
    new TextEncoder().encode(canonicalMath).length <= maxComposedBytes,
    "canonical math exceeds byte limit",
  );

  const definition = {
    version,
    id: definitionId,
    modeId: base.modeId,
    symbols: base.symbols,
    strips: base.strips ?? Array.from({ length: dimensions.reels }, () => []),
    lines: base.lines,
    awards: base.awards,
    ...(base.independentWeights && {
      independentWeights: base.independentWeights,
    }),
  };

  return {
    version,
    evaluatorVersion: composedEvaluatorVersion,
    streamVersion,
    dimensions,
    layout,
    definition,
    canonicalMath,
    freeSpins: undefined,
    gridEffects: undefined,
    winRules: undefined,
    composed: {
      dimensions,
      layout,
      base,
      featureModes: sortedFeatureModes,
      features,
      ...(wagerMode && { wagerMode }),
    },
    wagerMode,
    maximumReturnPolicy,
    presentation,
    targetHash,
  };
}

/** Validates bounded v1 Lines authoring JSON and prepares its canonical bytes. */
export function resolveLinesMath(json: string) {
  const raw = readDraftJson(json);
  const isV8 =
    typeof raw === "object" &&
    raw !== null &&
    !Array.isArray(raw) &&
    "evaluatorVersion" in raw &&
    (raw as Record<string, unknown>).evaluatorVersion ===
      composedEvaluatorVersion;
  if (!isV8) {
    requireValue(
      new TextEncoder().encode(json).length <= 256 * 1024,
      "draft exceeds byte limit",
    );
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
      requireValue(
        Object.keys(raw).length <= 12,
        "object exceeds resolution limit",
      );
    }
  }
  const draft = object(
    raw,
    "version evaluatorVersion streamVersion id modeId modes presentation targetHash dimensions layout winRules freeSpins gridEffects features wagerMode maximumReturnPolicy",
  );
  const { version, evaluatorVersion, streamVersion } = draft;
  const definitionId = id(draft.id);
  const modeId = id(draft.modeId);
  const presentation = optional(draft.presentation, (value) => {
    const wire = object(value, "label layout");
    const label = string(wire.label);
    const layout = string(wire.layout);
    const encoder = new TextEncoder();
    requireValue(
      encoder.encode(label).length <= 1024 &&
        encoder.encode(layout).length <= 1024,
      "presentation exceeds byte limit",
    );
    return { label, layout };
  });
  const targetHash = optional(draft.targetHash, (value) => {
    const hash = string(value);
    requireValue(/^[0-9a-f]{64}$/u.test(hash), "invalid target hash");
    return hash;
  });

  if (evaluatorVersion === composedEvaluatorVersion) {
    requireValue(version === 1 && streamVersion === 1, "unsupported version");
    return resolveComposedDraft(
      draft,
      definitionId,
      modeId,
      version,
      streamVersion,
      presentation,
      targetHash,
    );
  }

  requireValue(
    draft.dimensions === undefined &&
      draft.layout === undefined &&
      draft.features === undefined &&
      draft.wagerMode === undefined,
    "dimensions, top-level layout, features, and wagerMode require Evaluator 8",
  );
  requireValue(
    version === 1 &&
      streamVersion === 1 &&
      (draft.winRules === undefined
        ? evaluatorVersion === 1 ||
          evaluatorVersion === independentEvaluatorVersion
        : evaluatorVersion === winRulesVersion ||
          evaluatorVersion === topologyEvaluatorVersion ||
          evaluatorVersion === freeSpinsVersion ||
          evaluatorVersion === gridEffectsVersion) &&
      (evaluatorVersion === freeSpinsVersion) ===
        (draft.freeSpins !== undefined) &&
      (evaluatorVersion === gridEffectsVersion) ===
        (draft.gridEffects !== undefined),
    "unsupported version",
  );
  const modes = new Map<string, Mode>();
  for (const mode of list(draft.modes, (m) => readMode(m, false))) {
    requireValue(!modes.has(mode.id), "duplicate mode ID");
    requireValue(
      (mode.lines === null || mode.lines.length <= 243) &&
        (mode.awards === null || mode.awards.length <= 640),
      "array exceeds resolution limit",
    );
    modes.set(mode.id, mode);
  }
  for (const mode of modes.keys()) inheritance(mode, modes);
  const chain = inheritance(modeId, modes);
  const { definition, math, sourceVersion } = resolveMode(
    chain,
    definitionId,
    version,
    streamVersion,
  );
  requireValue(
    draft.winRules !== undefined || evaluatorVersion === sourceVersion,
    "unsupported version or Lines source",
  );
  const freeSpins =
    draft.freeSpins === undefined ? undefined : readFreeSpins(draft.freeSpins);
  const feature =
    freeSpins &&
    resolveMode(
      inheritance(freeSpins.modeId, modes),
      definitionId,
      version,
      streamVersion,
    );
  if (freeSpins && feature) {
    requireValue(
      modeId !== freeSpins.modeId &&
        definition.symbols.includes(freeSpins.symbolId) &&
        feature.definition.symbols.includes(freeSpins.symbolId),
      "Free Spins require a distinct mode and a trigger symbol in both modes",
    );
  }

  const gridEffects =
    draft.gridEffects === undefined
      ? undefined
      : readGridEffects(draft.gridEffects);
  const topology =
    evaluatorVersion === topologyEvaluatorVersion ||
    (gridEffects !== undefined && usesTopology(draft.winRules));
  const winRules =
    draft.winRules === undefined
      ? undefined
      : readWinRules(draft.winRules, definition, topology);
  if (gridEffects) {
    const layout = winRules?.layout;
    requireValue(
      gridEffects.refill.every(([id]) => definition.symbols.includes(id)),
      "Unknown grid refill symbol.",
    );
    for (const { select } of gridEffects.actions) {
      if (select.kind === "symbol")
        requireValue(
          definition.symbols.includes(select.id),
          "Invalid grid action symbol.",
        );
      if (select.kind === "position" && layout)
        requireValue(
          select.row < (layout.heights[select.column] ?? 0) &&
            !layout.inactive.some(
              ([column, row]) => column === select.column && row === select.row,
            ),
          "Grid action position is inactive.",
        );
    }
  }
  const baseMath = winRules
    ? [
        "emotiona-win-rules-math",
        topology ? topologyEvaluatorVersion : winRulesVersion,
        math,
        winRules,
      ]
    : math;
  if (feature && freeSpins)
    readWinRules(
      draft.winRules,
      feature.definition,
      false,
      freeSpins.initialMultiplier + 4096 * freeSpins.multiplierIncrement,
    );
  const executableMath = feature
    ? [
        "emotiona-free-spins-math",
        freeSpinsVersion,
        baseMath,
        feature.math,
        freeSpins,
      ]
    : gridEffects
      ? [
          "emotiona-grid-effects-math",
          gridEffectsVersion,
          baseMath,
          gridEffects,
        ]
      : baseMath;
  const maximumReturnPolicy = readMaximumReturnPolicy(
    draft.maximumReturnPolicy,
  );
  const canonicalMath = JSON.stringify(
    maximumReturnPolicy
      ? [maximumReturnMathTag, executableMath, maximumReturnPolicy]
      : executableMath,
  );
  requireValue(
    new TextEncoder().encode(canonicalMath).length <= 256 * 1024,
    "canonical math exceeds byte limit",
  );
  return {
    version,
    evaluatorVersion,
    streamVersion,
    definition,
    canonicalMath,
    freeSpins,
    gridEffects,
    winRules,
    composed: undefined,
    dimensions: undefined,
    layout: undefined,
    wagerMode: undefined,
    maximumReturnPolicy,
    presentation,
    targetHash,
  };
}

/** Resolves bounded v1 Lines authoring JSON into executable math and an immutable identity. */
export async function resolveLines(json: string) {
  const {
    version,
    evaluatorVersion,
    streamVersion,
    definition,
    canonicalMath,
    freeSpins,
    gridEffects,
    winRules,
    composed,
    dimensions,
    layout,
    wagerMode,
    maximumReturnPolicy,
    presentation,
    targetHash,
  } = resolveLinesMath(json);
  const bytes = new TextEncoder().encode(canonicalMath);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const mathHash = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");

  return freeze({
    snapshot: { version, id: mathHash, evaluatorVersion, definition },
    streamVersion,
    canonicalMath,
    freeSpins,
    gridEffects,
    winRules,
    ...(composed && { composed }),
    ...(dimensions && { dimensions }),
    ...(layout && { layout }),
    ...(wagerMode && { wagerMode }),
    ...(maximumReturnPolicy && { maximumReturnPolicy }),
    mathHash,
    presentation,
    targetHash,
  });
}
