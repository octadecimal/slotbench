import {
  digestPattern,
  generationRecord,
  invalidGeneration,
  isCount,
  jobIdPattern,
  maxOrdinal,
  maxRetainedSeeds,
  newGenerationId,
  readGenerationJson,
  requestGeneration,
  requireGenerationOwner,
} from "../runs/client";
import type { RetentionPolicy } from "../runs/client";
import type { SavedGenerationRun } from "../runs/selection";
import {
  baseWager,
  composedEvaluatorVersion,
  composedMathTag,
  readWagerMode,
  wagerModeCost,
  type WagerMode,
} from "../round-contract/composed";
import { freeSpinsVersion } from "../round-contract/free-spins";
import { gridEffectsVersion } from "../round-contract/grid-effects";
import { independentEvaluatorVersion } from "../round-contract/independent";
import { readFrozenMaximumReturnPolicy } from "../round-contract/maximum-return";
import { readSeededRound } from "../round-contract/seeded";
import { topologyEvaluatorVersion } from "../round-contract/topology";
import { winRulesVersion } from "../round-contract/win-rules";

export type PackageKind = "verified" | "development";
export type Supplements = {
  mathReport: boolean;
  replayEvidence: boolean;
  visualKit: boolean;
};

/** The server's limit on distinct artwork files in one visual kit. */
export const maxVisualKitAssets = 32;

function path(run: SavedGenerationRun) {
  if (
    !jobIdPattern.test(run.id) ||
    !digestPattern.test(run.inputDigest) ||
    !digestPattern.test(run.resultDigest)
  )
    invalidGeneration();
  return `/api/generation/jobs/${run.id}`;
}

// Checkpoint ranges describe the seeds actually searched, including gaps.
export function searchedRoundCount(checkpoint: unknown): number | undefined {
  if (
    !checkpoint ||
    typeof checkpoint !== "object" ||
    !("ranges" in checkpoint)
  )
    return;
  const ranges: unknown = checkpoint.ranges;
  if (!Array.isArray(ranges)) return;
  let searched = 0;
  let previousEnd = 0;
  for (const range of ranges as unknown[]) {
    if (
      !range ||
      typeof range !== "object" ||
      !("start" in range) ||
      !("end" in range)
    )
      return;
    const { start, end } = range;
    if (!isCount(start) || !isCount(end) || start < previousEnd || end <= start)
      return;
    searched += end - start;
    previousEnd = end;
  }
  return searched;
}

function list(value: unknown, limit: number): unknown[] {
  if (!Array.isArray(value) || value.length > limit) invalidGeneration();
  return value;
}

function count(value: unknown, limit = maxOrdinal) {
  if (!isCount(value, limit)) invalidGeneration();
  return value;
}

function text(value: unknown) {
  if (typeof value !== "string") invalidGeneration();
  return value;
}

function digest(value: unknown) {
  if (typeof value !== "string" || !digestPattern.test(value))
    invalidGeneration();
  return value;
}

function quantity(value: unknown) {
  const result = text(value);
  if (!/^\d{1,20}$/u.test(result)) invalidGeneration();
  return result;
}

function share(value: unknown) {
  const { numerator, denominator } = generationRecord(value);
  const n = text(numerator);
  const d = text(denominator);
  if (!/^\d{1,301031}$/u.test(n) || !/^[1-9]\d{0,301030}$/u.test(d))
    invalidGeneration();
  return { numerator: n, denominator: d };
}

export function percentage({
  numerator,
  denominator,
}: ReturnType<typeof share>) {
  return `${Number((BigInt(numerator) * 1_000_000n) / BigInt(denominator)) / 10_000}%`;
}

function diversity(value: unknown) {
  const { distinctSeeds, grids, patterns, experiences } =
    generationRecord(value);
  if (
    !isCount(distinctSeeds) ||
    !isCount(grids) ||
    !isCount(patterns) ||
    !isCount(experiences)
  )
    invalidGeneration();
  return { distinctSeeds, grids, patterns, experiences };
}

const capabilitiesByEvaluator = new Map<number, readonly string[]>([
  [1, []],
  [independentEvaluatorVersion, []],
  [winRulesVersion, []],
  [freeSpinsVersion, ["feature-transitions", "scoped-variables"]],
  [topologyEvaluatorVersion, ["topology-win-rules"]],
  [gridEffectsVersion, ["topology-win-rules", "grid-transformations"]],
]);

function hasTopologyRules(winRules: unknown): boolean {
  if (
    typeof winRules !== "object" ||
    winRules === null ||
    Array.isArray(winRules)
  )
    return false;
  const rules: unknown = (winRules as Record<string, unknown>).rules;
  if (!Array.isArray(rules)) return false;
  return rules.some(
    (rule: unknown) =>
      typeof rule === "object" &&
      rule !== null &&
      "kind" in rule &&
      (rule.kind === "ways" ||
        rule.kind === "pattern" ||
        rule.kind === "cluster"),
  );
}

function parseComposedWagerMode(
  baseDefinition: readonly unknown[],
):
  | { readonly ok: true; readonly wagerMode: WagerMode | undefined }
  | { readonly ok: false } {
  if (baseDefinition.length === 8) {
    return { ok: true, wagerMode: undefined };
  }
  if (baseDefinition.length !== 9) {
    return { ok: false };
  }
  const raw = baseDefinition[8];
  if (raw === null || raw === undefined) {
    return { ok: false };
  }
  try {
    return { ok: true, wagerMode: readWagerMode(raw) };
  } catch {
    return { ok: false };
  }
}

export function requiredEventCapabilitiesForDefinition(
  evaluatorVersion: number,
  baseDefinition: readonly unknown[],
): readonly string[] | undefined {
  if (evaluatorVersion === composedEvaluatorVersion) {
    if (
      (baseDefinition.length !== 8 && baseDefinition.length !== 9) ||
      baseDefinition[0] !== composedMathTag ||
      baseDefinition[1] !== composedEvaluatorVersion
    ) {
      return undefined;
    }
    const parsedWager = parseComposedWagerMode(baseDefinition);
    if (!parsedWager.ok) {
      return undefined;
    }
    const { wagerMode } = parsedWager;
    const layout = baseDefinition[4];
    const baseTuple = baseDefinition[5];
    const featureOverrides = baseDefinition[6];
    const features = baseDefinition[7];
    if (
      !Array.isArray(baseTuple) ||
      baseTuple.length !== 7 ||
      !Array.isArray(featureOverrides) ||
      !Array.isArray(features)
    ) {
      return undefined;
    }
    const overrideMap = new Map<string, Record<string, unknown>>();
    for (const entry of featureOverrides) {
      if (!Array.isArray(entry) || entry.length !== 2) return undefined;
      const modeId: unknown = entry[0];
      const sparse: unknown = entry[1];
      if (
        typeof modeId !== "string" ||
        typeof sparse !== "object" ||
        sparse === null ||
        Array.isArray(sparse)
      ) {
        return undefined;
      }
      overrideMap.set(modeId, sparse as Record<string, unknown>);
    }
    const hasFeatures = features.length > 0;
    const hasLockedCoins = features.some((feature) => {
      if (typeof feature !== "object" || feature === null) return false;
      const behavior = (feature as Record<string, unknown>).behavior;
      return (
        typeof behavior === "object" &&
        behavior !== null &&
        "kind" in behavior &&
        behavior.kind === "reset"
      );
    });
    const hasConversion = features.some((feature) => {
      if (typeof feature !== "object" || feature === null) return false;
      const behavior = (feature as Record<string, unknown>).behavior;
      return (
        typeof behavior === "object" &&
        behavior !== null &&
        "kind" in behavior &&
        behavior.kind === "symbol-conversion"
      );
    });
    const baseWinRules: unknown = baseTuple[5];
    const baseGridEffects: unknown = baseTuple[6];
    const isBuyBonus = wagerMode?.kind === "buy-bonus";
    let hasTopology =
      layout !== null || (!isBuyBonus && hasTopologyRules(baseWinRules));
    let hasGridEffects = !isBuyBonus && baseGridEffects !== null;
    if (isBuyBonus) {
      for (const feature of features) {
        if (typeof feature !== "object" || feature === null) return undefined;
        const modeId: unknown = (feature as Record<string, unknown>).modeId;
        if (typeof modeId !== "string") return undefined;
        const record = overrideMap.get(modeId);
        const hasWinRulesOverride =
          record !== undefined &&
          Object.prototype.hasOwnProperty.call(record, "winRules") &&
          record.winRules !== undefined;
        const effectiveWinRules = hasWinRulesOverride
          ? record.winRules
          : baseWinRules;
        if (hasTopologyRules(effectiveWinRules)) {
          hasTopology = true;
        }
        const hasGridEffectsOverride =
          record !== undefined &&
          Object.prototype.hasOwnProperty.call(record, "gridEffects") &&
          record.gridEffects !== undefined;
        const effectiveGridEffects = hasGridEffectsOverride
          ? record.gridEffects
          : baseGridEffects;
        if (effectiveGridEffects !== null) {
          hasGridEffects = true;
        }
      }
    } else {
      for (const record of overrideMap.values()) {
        if (
          record.winRules !== undefined &&
          hasTopologyRules(record.winRules)
        ) {
          hasTopology = true;
        }
        if (record.gridEffects !== undefined && record.gridEffects !== null) {
          hasGridEffects = true;
        }
      }
    }
    const hasRoundCounter =
      typeof baseGridEffects === "object" &&
      baseGridEffects !== null &&
      !Array.isArray(baseGridEffects) &&
      "roundCounter" in baseGridEffects &&
      (baseGridEffects as Record<string, unknown>).roundCounter !== undefined &&
      (baseGridEffects as Record<string, unknown>).roundCounter !== null;
    const hasCascadeMultipliers =
      !isBuyBonus &&
      typeof baseGridEffects === "object" &&
      baseGridEffects !== null &&
      "cascadeMultipliers" in baseGridEffects;
    const capabilities: string[] = [];
    if (hasFeatures) {
      capabilities.push("feature-transitions", "scoped-variables");
    } else if (hasRoundCounter || hasCascadeMultipliers) {
      capabilities.push("scoped-variables");
    }
    if (hasTopology) {
      capabilities.push("topology-win-rules");
    }
    // A conversion rewrites the grid without any Grid Effects.
    if (hasGridEffects || hasConversion) {
      capabilities.push("grid-transformations");
    }
    if (hasLockedCoins) {
      capabilities.push("locked-coins");
    }
    if (wagerMode !== undefined) {
      capabilities.push("alternate-wager");
    }
    if (hasRoundCounter) {
      capabilities.push("round-counter");
    }
    if (
      typeof baseGridEffects === "object" &&
      baseGridEffects !== null &&
      "reelShift" in baseGridEffects
    ) {
      capabilities.push("reel-shift");
    }
    if (
      typeof baseGridEffects === "object" &&
      baseGridEffects !== null &&
      "symbolDrops" in baseGridEffects
    ) {
      capabilities.push("symbol-drops");
    }
    const actions =
      typeof baseGridEffects === "object" &&
      baseGridEffects !== null &&
      "actions" in baseGridEffects
        ? baseGridEffects.actions
        : undefined;
    if (
      Array.isArray(actions) &&
      actions.some(
        (action) =>
          typeof action === "object" && action !== null && "marker" in action,
      )
    ) {
      capabilities.push("scaled-collect");
    }
    if (hasConversion) capabilities.push("symbol-conversion");
    return capabilities;
  }
  return capabilitiesByEvaluator.get(evaluatorVersion);
}

export function readReadiness(value: unknown) {
  const data = generationRecord(value);
  const nullableText = (value: unknown) =>
    value === null ? null : text(value);
  if (typeof data.coverageComplete !== "boolean") invalidGeneration();
  const { visualKitAvailable } = data;
  if (typeof visualKitAvailable !== "boolean") invalidGeneration();
  const visualKitAssetCount = count(
    data.visualKitAssetCount,
    visualKitAvailable ? maxVisualKitAssets : 0,
  );
  const rounds = list(data.rounds, maxRetainedSeeds).map((value) => {
    const [ordinal, payout] = list(value, 2);
    return { ordinal: count(ordinal, maxOrdinal), payout: quantity(payout) };
  });
  if (count(data.roundCount, maxRetainedSeeds) !== rounds.length)
    invalidGeneration();
  const missing = share(data.missingProbability);
  const retainedMass = {
    numerator: (
      BigInt(missing.denominator) - BigInt(missing.numerator)
    ).toString(),
    denominator: missing.denominator,
  };
  const definition = list(data.definition, 10);
  const maximumReturnPolicy = readFrozenMaximumReturnPolicy(definition);
  const targets = generationRecord(data.targets);
  let retentionPolicy: RetentionPolicy = "global-limit";
  if (targets.settings !== undefined) {
    const settings = generationRecord(targets.settings);
    if (settings.retentionPolicy !== undefined) {
      if (
        settings.retentionPolicy !== "per-bucket" &&
        settings.retentionPolicy !== "global-limit"
      )
        invalidGeneration();
      retentionPolicy = settings.retentionPolicy;
    }
  }
  const baseDefinition = maximumReturnPolicy
    ? list(definition[1], 10)
    : definition;
  const evaluatorVersion = count(data.evaluatorVersion);
  const expected = requiredEventCapabilitiesForDefinition(
    evaluatorVersion,
    baseDefinition,
  );
  const parsedWager =
    evaluatorVersion === composedEvaluatorVersion
      ? parseComposedWagerMode(baseDefinition)
      : { ok: true as const, wagerMode: undefined };
  const wagerMode = parsedWager.ok ? parsedWager.wagerMode : undefined;
  const wager = wagerMode ? wagerModeCost(wagerMode) : baseWager;
  const delivered = data.requiredEventCapabilities;
  const blocked = {
    verified: nullableText(data.verifiedBlock),
    development: nullableText(data.developmentBlock),
  };
  if (expected === undefined) {
    if (delivered !== null || !blocked.verified || !blocked.development)
      invalidGeneration();
  } else if (
    !Array.isArray(delivered) ||
    delivered.length !== expected.length ||
    expected.some((capability, index) => capability !== delivered[index])
  ) {
    invalidGeneration();
  }
  return {
    blocked,
    revision:
      data.revision === null
        ? null
        : text(generationRecord(data.revision).revisionId),
    mathHash: digest(data.mathHash),
    runHash: digest(data.runHash),
    distributionHash:
      data.distributionHash == null ? null : digest(data.distributionHash),
    planHash: digest(data.planHash),
    evaluatorVersion,
    wager,
    ...(wagerMode !== undefined ? { wagerMode } : {}),
    requiredEventCapabilities: expected ?? null,
    streamVersion: count(data.streamVersion),
    rounds,
    cap: quantity(data.cap),
    maximum: data.maximum === null ? null : quantity(data.maximum),
    coverageComplete: data.coverageComplete,
    visualKitAvailable,
    visualKitAssetCount,
    missing,
    retainedMass,
    missingPayouts: list(data.missingPayouts, 1024).map(quantity),
    assignedRtp: share(data.assignedRtp),
    assignedHitRate: share(data.assignedHitRate),
    plannedRtp: share(data.plannedRtp),
    plannedHitRate: share(data.plannedHitRate),
    shortfalls: list(data.shortfalls, 1536).map((value) => {
      const { scope, lower, upper, actual, required } = generationRecord(value);
      return {
        scope: text(scope),
        lower: quantity(lower),
        upper: quantity(upper),
        actual: diversity(actual),
        required: diversity(required),
      };
    }),
    definition,
    baseDefinition,
    maximumReturnPolicy,
    targets,
    retentionPolicy,
    samplePool: list(data.samplePool, 5),
    payoutWeights: list(data.payoutWeights, 1024),
    developmentGaps:
      data.developmentGaps === null ? null : list(data.developmentGaps, 1536),
    checkpointSha256: digest(data.checkpointSha256),
  };
}

export type Readiness = ReturnType<typeof readReadiness>;

export async function reviewRun(
  run: SavedGenerationRun,
  owner: string,
  signal: AbortSignal,
) {
  await requireGenerationOwner(owner, signal);
  const response = await requestGeneration(
    `${path(run)}/package-readiness`,
    signal,
    {
      owner,
      inputDigest: run.inputDigest,
      resultDigest: run.resultDigest,
    },
  );
  const review = readReadiness(await readGenerationJson(response));
  await requireGenerationOwner(owner, signal);
  return review;
}

export async function readReplay(
  run: SavedGenerationRun,
  owner: string,
  review: Readiness,
  round: Readiness["rounds"][number],
  signal: AbortSignal,
) {
  await requireGenerationOwner(owner, signal);
  const response = await requestGeneration(
    `${path(run)}/trace/${round.ordinal}`,
    signal,
  );
  const raw = generationRecord(await readGenerationJson(response));
  const { events, maximumReturn } = readSeededRound(raw);
  if (
    raw.snapshotId !== review.mathHash ||
    raw.evaluatorVersion !== review.evaluatorVersion ||
    raw.streamVersion !== review.streamVersion ||
    generationRecord(raw.rules).cap !== review.cap ||
    maximumReturn?.policy.kind !== review.maximumReturnPolicy?.kind ||
    maximumReturn?.poolEligible === false ||
    events.at(-1)?.runningTotal !== BigInt(round.payout)
  )
    invalidGeneration();
  await requireGenerationOwner(owner, signal);
  return { raw, events };
}

export type Replay = Awaited<ReturnType<typeof readReplay>>;

export async function downloadPackage(
  run: SavedGenerationRun,
  owner: string,
  kind: PackageKind,
  supplements: Supplements,
  signal: AbortSignal,
) {
  await requireGenerationOwner(owner, signal);
  const id = newGenerationId();
  const endpoint = `${path(run)}/packages`;
  const release = await requestGeneration(endpoint, signal, {
    owner,
    id,
    kind,
    inputDigest: run.inputDigest,
    resultDigest: run.resultDigest,
    supplements,
  });
  const body = generationRecord(await readGenerationJson(release));
  if (
    body.id !== id ||
    body.kind !== kind ||
    !isCount(body.bytes) ||
    body.bytes === 0
  )
    invalidGeneration();
  const sha = digest(body.sha256);
  const response = await requestGeneration(`${endpoint}/${id}`, signal);
  if (response.headers.get("ETag") !== `"${sha}"`) invalidGeneration();
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const actual = Array.from(hash, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (bytes.byteLength !== body.bytes || actual !== sha) invalidGeneration();
  await requireGenerationOwner(owner, signal);
  signal.throwIfAborted();
  const url = URL.createObjectURL(
    new Blob([bytes], { type: "application/x-tar" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "emotiona-rounds.tar";
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
