import { reportUnauthenticated } from "../auth/client";
import { baseWager, maxWagerCost } from "../round-contract/composed";
import {
  readMaximumReturnPolicy,
  type MaximumReturnKind,
} from "../round-contract/maximum-return";
import type {
  CandidateEdits,
  CompactGenome,
  FreeSpinsRuleEdit,
  GeneticCandidateEdits,
  HoldSpinRuleEdit,
  ModeCompactGenome,
  ModeGeneticEdits,
} from "./fit-candidate";
import type { FitSettings, GeneticFitSettings } from "./fit-settings";

const endpoint = "/api/generation/jobs";
const driver = "lines-optimizer-v1";
const geneticDriver = "lines-optimizer-v2";
const reasons = [
  "no-adjustable-parameters",
  "space-exhausted",
  "iteration-limit",
  "time-limit",
  "target-reached",
  "user-stopped",
  "safety-limit",
] as const;
const rejectionReasons = [
  "award-order",
  "reel-count-bounds",
  "invalid-snapshot",
  "rtp-bounds",
  "hit-bounds",
  "incomplete-natural-evidence",
  "required-payout-missing",
  "required-payout-unobserved",
] as const;
const geneticPhases = [
  "queued",
  "evolving",
  "holdout",
  "complete",
  "time-limit",
  "failed",
  "cancelled",
] as const;
const geneticOrigins = [
  "baseline",
  "seeded",
  "elite",
  "crossover",
  "mutation",
  "immigrant",
] as const;

export type GeneticPhase = (typeof geneticPhases)[number];
export type GeneticOrigin = (typeof geneticOrigins)[number];
export type RejectionReason = (typeof rejectionReasons)[number];

function invalid(): never {
  throw new Error("The fitting service returned invalid evidence.");
}

function record(value: unknown) {
  if (typeof value !== "object" || !value || Array.isArray(value))
    return invalid();
  return value as Record<string, unknown>;
}

function choice<const T extends string>(value: unknown, options: readonly T[]) {
  return options.find((option) => option === value) ?? invalid();
}

function integer(value: unknown, min: number, max: number) {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    value <= max
    ? value
    : invalid();
}

function string(value: unknown, pattern: RegExp) {
  return typeof value === "string" && pattern.test(value) ? value : invalid();
}

function hash(value: unknown) {
  return string(value, /^[0-9a-f]{64}$/u);
}

function list<T>(value: unknown, max: number, read: (item: unknown) => T) {
  return Array.isArray(value) && value.length <= max
    ? Array.from(value, read)
    : invalid();
}

const maxU128 = (1n << 128n) - 1n;

function units(value: unknown) {
  const raw = string(value, /^(0|[1-9]\d{0,38})$/u);
  return BigInt(raw) <= maxU128 ? raw : invalid();
}

function wagerAmount(value: unknown) {
  const raw = units(value);
  const parsed = BigInt(raw);
  if (parsed < baseWager || parsed > maxWagerCost) return invalid();
  return raw;
}

function exactShare(value: unknown): {
  readonly numerator: string;
  readonly denominator: string;
} {
  const wire = record(value);
  const numerator = string(wire.numerator, /^(0|[1-9]\d*)$/u);
  const denominator = string(wire.denominator, /^[1-9]\d*$/u);
  return { numerator, denominator };
}

function metrics(
  value: unknown,
  rounds: number,
  cap: bigint,
  allowUncapped = false,
  maxRounds?: number,
) {
  const wire = record(value);
  const actualRounds =
    maxRounds !== undefined
      ? integer(wire.rounds, rounds, maxRounds)
      : wire.rounds === rounds
        ? rounds
        : invalid();
  const totalUnits = units(wire.totalUnits);
  if (!allowUncapped && BigInt(totalUnits) > cap * BigInt(actualRounds))
    return invalid();
  const wager = wire.wager === undefined ? undefined : wagerAmount(wire.wager);
  const eligibleRounds =
    wire.eligibleRounds === undefined
      ? actualRounds
      : integer(wire.eligibleRounds, 0, actualRounds);
  const hits = integer(wire.hits, 0, eligibleRounds);
  if (eligibleRounds === 0 && (totalUnits !== "0" || hits !== 0)) {
    return invalid();
  }
  const exactRtp =
    wire.exactRtp === undefined ? undefined : exactShare(wire.exactRtp);
  const exactHitRate =
    wire.exactHitRate === undefined ? undefined : exactShare(wire.exactHitRate);
  if (exactHitRate !== undefined) {
    if (BigInt(exactHitRate.numerator) > BigInt(exactHitRate.denominator)) {
      return invalid();
    }
  }
  if (exactRtp !== undefined && !allowUncapped) {
    const wagerMicros = wager !== undefined ? BigInt(wager) : baseWager;
    if (
      BigInt(exactRtp.numerator) * wagerMicros >
      cap * BigInt(exactRtp.denominator)
    ) {
      return invalid();
    }
  }
  const clipped =
    wire.clipped === undefined
      ? undefined
      : integer(wire.clipped, 0, actualRounds);
  const overLimit =
    wire.overLimit === undefined
      ? undefined
      : integer(wire.overLimit, 0, actualRounds);
  const excluded =
    wire.excluded === undefined
      ? undefined
      : integer(wire.excluded, 0, actualRounds);
  const unclassified =
    wire.unclassified === undefined
      ? undefined
      : integer(wire.unclassified, 0, actualRounds);
  if (eligibleRounds + (excluded ?? 0) + (unclassified ?? 0) > actualRounds) {
    return invalid();
  }
  const minDistinct = eligibleRounds === 0 ? 0 : 1;
  const maxDistinct =
    exactRtp !== undefined ? Math.max(eligibleRounds, 10_000) : eligibleRounds;
  return {
    rounds: actualRounds,
    totalUnits,
    hits,
    distinctPayouts: integer(wire.distinctPayouts, minDistinct, maxDistinct),
    ...(wager !== undefined && { wager }),
    ...(wire.eligibleRounds !== undefined && { eligibleRounds }),
    ...(exactRtp !== undefined && { exactRtp }),
    ...(exactHitRate !== undefined && { exactHitRate }),
    ...(clipped !== undefined && { clipped }),
    ...(overLimit !== undefined && { overLimit }),
    ...(excluded !== undefined && { excluded }),
    ...(unclassified !== undefined && { unclassified }),
    ...(wire.maxPayout !== undefined && {
      maxPayout: units(wire.maxPayout),
    }),
  };
}

export type FitMetrics = ReturnType<typeof metrics>;

function edits(value: unknown): CandidateEdits {
  const wire = record(value);
  const symbol = (value: unknown) => string(value, /^[A-Za-z0-9_.-]{1,64}$/u);
  return {
    awards: list(wire.awards, 32, (item) => {
      const { symbolId, count, amount } = record(item);
      return {
        symbolId: symbol(symbolId),
        count: integer(count, 1, 5),
        amount: units(amount),
      };
    }),
    counts: list(wire.counts, 32, (item) => {
      const { reel, symbolId, count } = record(item);
      return {
        reel: integer(reel, 0, 4),
        symbolId: symbol(symbolId),
        count: integer(count, 0, 4096),
      };
    }),
  };
}

export function decodeFitReport(
  input: unknown,
  expected: { mathHash: string; targetHash: string; settings: FitSettings },
  status: { cursor: number; seedCount: number; failure: unknown },
) {
  const { settings } = expected;
  const wire = record(input);
  const stopReason = choice(wire.stopReason, reasons);
  if (
    wire.version !== 1 ||
    wire.driver !== driver ||
    wire.snapshotHash !== expected.mathHash ||
    wire.targetHash !== expected.targetHash ||
    wire.iterationBudget !== settings.iterations ||
    wire.maxSeconds !== settings.maxSeconds ||
    wire.pointsInBudget !== status.seedCount ||
    wire.iterationsEvaluated !== status.cursor ||
    (stopReason === "time-limit") !== (status.failure === "time_limit")
  )
    return invalid();

  const method = choice(wire.method, ["sampled", "exact"]);
  if (settings.variants && method !== "sampled") return invalid();
  const rounds = integer(
    wire.roundsPerCandidate,
    1,
    method === "exact" ? 1024 : settings.samples,
  );
  const cap = BigInt(settings.cap);
  const ranked = list(wire.ranked, status.cursor, (item) => {
    const row = record(item);
    const iteration = integer(row.iteration, 0, status.cursor - 1);
    const changes = edits(row.edits);
    if (settings.variants) {
      const limit =
        settings.variants.kind === "strip"
          ? settings.variants.patches.length
          : settings.variants.values.length;
      if (iteration > limit || changes.awards.length || changes.counts.length)
        return invalid();
    }
    return {
      iteration,
      snapshotHash: hash(row.snapshotHash),
      edits: changes,
      metrics: metrics(row.metrics, rounds, cap),
    };
  });
  const byIteration = new Map(ranked.map((row) => [row.iteration, row]));
  if (
    byIteration.size !== ranked.length ||
    (status.cursor === 0 && wire.baselineMetrics !== null) ||
    (!settings.variants && status.cursor > 0 && wire.baselineMetrics === null)
  )
    return invalid();
  const convergence = list(wire.convergence, ranked.length, (item) => {
    const point = record(item);
    const iteration = integer(point.afterIteration, 0, status.cursor - 1);
    const candidate = byIteration.get(iteration);
    if (!candidate || candidate.snapshotHash !== point.snapshotHash)
      return invalid();
    return candidate;
  });
  const rejections = Object.entries(record(wire.rejections)).map(
    ([reason, count]) => ({
      reason: choice(reason, [
        "award-order",
        "reel-count-bounds",
        "invalid-snapshot",
        "rtp-bounds",
        "hit-bounds",
        "incomplete-natural-evidence",
        "required-payout-missing",
        "required-payout-unobserved",
      ]),
      count: integer(count, 1, status.cursor),
    }),
  );
  if (
    ranked.length +
      rejections.reduce((sum, rejection) => sum + rejection.count, 0) !==
    status.cursor
  )
    return invalid();
  return {
    method,
    rounds,
    ranked,
    convergence,
    rejections,
    stopReason,
    baseline:
      wire.baselineMetrics === null
        ? null
        : metrics(wire.baselineMetrics, rounds, cap),
    iterationsEvaluated: status.cursor,
    pointsInBudget: status.seedCount,
  };
}

export type FitReport = ReturnType<typeof decodeFitReport>;
export type FitCandidate = FitReport["ranked"][number];

interface Request {
  id: string;
  owner: string;
  authoring: string;
  mathHash: string;
  targetHash: string;
  settings: FitSettings;
  gameId?: string;
  ephemeral?: boolean;
}

async function json(path: string, body?: string) {
  const response = await fetch(endpoint + path, {
    signal: AbortSignal.timeout(8_000),
    ...(body !== undefined && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
    }),
  });
  if (response.status === 401) reportUnauthenticated();
  if (
    response.status === 404 ||
    response.status === 405 ||
    response.status === 503
  )
    throw new Error(
      "The fitting service is unavailable. Try again when generation jobs are available.",
    );
  if (response.status === 429)
    throw new Error("The fitting service is busy. Try again shortly.");
  if (!response.ok) {
    if (response.status === 409) {
      const data: unknown = await response.json().catch(() => null);
      if (
        data &&
        typeof data === "object" &&
        "error" in data &&
        data.error &&
        typeof data.error === "object" &&
        "code" in data.error &&
        data.error.code === "game_archived" &&
        "message" in data.error &&
        typeof data.error.message === "string"
      ) {
        throw new Error(data.error.message);
      }
    }
    throw new Error(
      response.status === 400
        ? "The fitting service rejected this source or search scope."
        : "The fitting service could not complete this request.",
    );
  }
  const value: unknown = await response.json();
  return value;
}

function readStatus(value: unknown, request: Request) {
  const wire = record(value);
  if (wire.id !== request.id || wire.snapshotHash !== request.mathHash)
    return invalid();
  const seedCount = integer(wire.seedCount, 1, request.settings.iterations);
  return {
    state: choice(wire.state, [
      "queued",
      "running",
      "succeeded",
      "failed",
      "cancelled",
    ]),
    failure: wire.failure,
    seedCount,
    cursor: integer(wire.cursor, 0, seedCount),
  };
}

export async function cancelFit({ id, owner }: Pick<Request, "id" | "owner">) {
  await json(`/${id}/cancel`, JSON.stringify({ owner }));
}

export async function stopFit({ id, owner }: Pick<Request, "id" | "owner">) {
  await json(`/${id}/stop`, JSON.stringify({ owner }));
}

export async function runFit(
  request: Request,
  active: () => boolean,
  progress: (status: { cursor: number; seedCount: number }) => void,
) {
  const { id, owner, authoring, settings, gameId, ephemeral } = request;
  const gameIdField =
    gameId !== undefined ? `,"gameId":${JSON.stringify(gameId)}` : "";
  const ephemeralField = ephemeral === true ? `,"ephemeral":true` : "";
  // Inline validated authoring JSON so its exact decimal strings reach the resolver.
  const body = `{"version":1,"driver":"${driver}","id":${JSON.stringify(id)},"owner":${JSON.stringify(owner)}${gameIdField}${ephemeralField},"settings":${JSON.stringify(settings)},"draft":${authoring}}`;
  const deadline = Date.now() + (settings.maxSeconds + 25) * 1_000;
  let status = readStatus(await json("", body), request);
  while (active()) {
    progress(status);
    if (status.state === "cancelled") return { kind: "cancelled" } as const;
    if (
      status.state === "succeeded" ||
      (status.state === "failed" && status.failure === "time_limit")
    ) {
      const report = decodeFitReport(
        await json(`/${id}/result`),
        request,
        status,
      );
      return { kind: "report", report } as const;
    }
    if (status.state === "failed")
      throw new Error("The fitting job failed. Run a new comparison to retry.");
    if (Date.now() >= deadline)
      throw new Error(
        "The fitting service stopped reporting progress. Run a new comparison to retry.",
      );
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (!active()) break;
    status = readStatus(await json(`/${id}`), request);
  }
  return { kind: "cancelled" } as const;
}

function symbolId(value: unknown) {
  return string(value, /^[A-Za-z0-9_.-]{1,64}$/u);
}

function nonNegativeTelemetry(value: unknown, allowUncapped = false) {
  if (!allowUncapped) return integer(value, 0, Number.MAX_SAFE_INTEGER);
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    Math.floor(value) === value &&
    value <= 1e25
    ? value
    : invalid();
}

function decodeExactLoss(value: unknown) {
  const wire = record(value);
  return {
    numerator: units(wire.numerator),
    denominator: string(wire.denominator, /^[1-9]\d{0,38}$/u),
  };
}

function decodeHoldoutConfidence(value: unknown, allowUncapped = false) {
  const wire = record(value);
  return {
    rtpLowPpm: nonNegativeTelemetry(wire.rtpLowPpm, allowUncapped),
    rtpHighPpm: nonNegativeTelemetry(wire.rtpHighPpm, allowUncapped),
    rtpSePpm: nonNegativeTelemetry(wire.rtpSePpm, allowUncapped),
    hitLowPpm: integer(wire.hitLowPpm, 0, 1_000_000),
    hitHighPpm: integer(wire.hitHighPpm, 0, 1_000_000),
  };
}

export type GeneticHoldoutConfidence = ReturnType<
  typeof decodeHoldoutConfidence
>;

function decodeStripPatch(value: unknown) {
  const wire = record(value);
  return {
    length: integer(wire.length, 1, 4096),
    stops: list(wire.stops, 4096, (item): readonly [number, string] => {
      if (!Array.isArray(item) || item.length !== 2) return invalid();
      return [integer(item[0], 0, 4095), symbolId(item[1])];
    }),
  };
}

export function decodeGeneticEdits(value: unknown): GeneticCandidateEdits {
  const wire = record(value);
  return {
    awards:
      wire.awards === undefined
        ? []
        : list(wire.awards, 256, (item) => {
            const row = record(item);
            return {
              symbolId: symbolId(row.symbolId),
              count: integer(row.count, 1, 8),
              amount: units(row.amount),
            };
          }),
    counts:
      wire.counts === undefined
        ? []
        : list(wire.counts, 512, (item) => {
            const row = record(item);
            return {
              reel: integer(row.reel, 0, 7),
              symbolId: symbolId(row.symbolId),
              count: integer(row.count, 0, 4096),
            };
          }),
    baseWeights:
      wire.baseWeights === undefined
        ? []
        : list(wire.baseWeights, 128, (item) => {
            const row = record(item);
            return {
              symbolId: symbolId(row.symbolId),
              weight: integer(row.weight, 0, 60),
            };
          }),
    featureWeights:
      wire.featureWeights === undefined
        ? []
        : list(wire.featureWeights, 128, (item) => {
            const row = record(item);
            return {
              symbolId: symbolId(row.symbolId),
              weight: integer(row.weight, 0, 60),
            };
          }),
    stripArrangements:
      wire.stripArrangements === undefined
        ? []
        : list(wire.stripArrangements, 8, (item) => {
            const row = record(item);
            return {
              reel: integer(row.reel, 0, 7),
              patch: decodeStripPatch(row.patch),
            };
          }),
    ...(wire.ruleAwards !== undefined && {
      ruleAwards: list(wire.ruleAwards, 256, (item) => {
        const row = record(item);
        return {
          ruleId: symbolId(row.ruleId),
          count: integer(row.count, 1, 64),
          amount: units(row.amount),
        };
      }),
    }),
    ...(wire.gridRefillWeights !== undefined && {
      gridRefillWeights: list(wire.gridRefillWeights, 128, (item) => {
        const row = record(item);
        return {
          symbolId: symbolId(row.symbolId),
          weight: integer(row.weight, 1, 10_000),
        };
      }),
    }),
    ...(wire.gridCollectWeights !== undefined && {
      gridCollectWeights: list(wire.gridCollectWeights, 64, (item) => {
        const row = record(item);
        return {
          actionId: symbolId(row.actionId),
          amount: units(row.amount),
          weight: integer(row.weight, 1, 10_000),
        };
      }),
    }),
    ...(wire.freeSpinsRules !== undefined &&
      wire.freeSpinsRules !== null && {
        freeSpinsRules: decodeFreeSpinsRules(wire.freeSpinsRules),
      }),
    ...(wire.wagerCost !== undefined &&
      wire.wagerCost !== null && {
        wagerCost: wagerAmount(wire.wagerCost),
      }),
    ...(wire.modes !== undefined &&
      wire.modes !== null && {
        modes: decodeModeGeneticEditsMap(wire.modes),
      }),
  };
}

function decodeHoldSpinRules(value: unknown): HoldSpinRuleEdit {
  const wire = record(value);
  return {
    ...(wire.initialSpins !== undefined && {
      initialSpins: integer(wire.initialSpins, 1, 16_384),
    }),
    ...(wire.fullGridBonus !== undefined && {
      fullGridBonus: units(wire.fullGridBonus),
    }),
    ...(wire.initialMultiplier !== undefined && {
      initialMultiplier: integer(wire.initialMultiplier, 1, 0xffff_ffff),
    }),
    ...(wire.multiplierIncrement !== undefined && {
      multiplierIncrement: integer(wire.multiplierIncrement, 0, 0xffff_ffff),
    }),
  };
}

function decodeModeGeneticEditsMap(
  value: unknown,
): Readonly<Record<string, ModeGeneticEdits>> {
  const wire = record(value);
  const entries = Object.entries(wire);
  if (entries.length > 8) return invalid();
  const out: Record<string, ModeGeneticEdits> = {};
  for (const [modeId, raw] of entries) {
    const id = symbolId(modeId);
    const modeWire = record(raw);
    out[id] = {
      ...(modeWire.awards !== undefined && {
        awards: list(modeWire.awards, 256, (item) => {
          const row = record(item);
          return {
            symbolId: symbolId(row.symbolId),
            count: integer(row.count, 1, 8),
            amount: units(row.amount),
          };
        }),
      }),
      ...(modeWire.counts !== undefined && {
        counts: list(modeWire.counts, 512, (item) => {
          const row = record(item);
          return {
            reel: integer(row.reel, 0, 7),
            symbolId: symbolId(row.symbolId),
            count: integer(row.count, 0, 4096),
          };
        }),
      }),
      ...(modeWire.weights !== undefined && {
        weights: list(modeWire.weights, 128, (item) => {
          const row = record(item);
          return {
            symbolId: symbolId(row.symbolId),
            weight: integer(row.weight, 0, 60),
          };
        }),
      }),
      ...(modeWire.stripArrangements !== undefined && {
        stripArrangements: list(modeWire.stripArrangements, 8, (item) => {
          const row = record(item);
          return {
            reel: integer(row.reel, 0, 7),
            patch: decodeStripPatch(row.patch),
          };
        }),
      }),
      ...(modeWire.gridRefillWeights !== undefined && {
        gridRefillWeights: list(modeWire.gridRefillWeights, 128, (item) => {
          const row = record(item);
          return {
            symbolId: symbolId(row.symbolId),
            weight: integer(row.weight, 1, 10_000),
          };
        }),
      }),
      ...(modeWire.gridCoinWeights !== undefined && {
        gridCoinWeights: list(modeWire.gridCoinWeights, 64, (item) => {
          const row = record(item);
          return {
            actionId: symbolId(row.actionId),
            amount: units(row.amount),
            weight: integer(row.weight, 1, 10_000),
          };
        }),
      }),
      ...(modeWire.freeSpinsRules !== undefined &&
        modeWire.freeSpinsRules !== null && {
          freeSpinsRules: decodeFreeSpinsRules(modeWire.freeSpinsRules),
        }),
      ...(modeWire.holdSpinRules !== undefined &&
        modeWire.holdSpinRules !== null && {
          holdSpinRules: decodeHoldSpinRules(modeWire.holdSpinRules),
        }),
    };
  }
  return out;
}

function decodeModeCompactGenomeMap(
  value: unknown,
): Readonly<Record<string, ModeCompactGenome>> {
  const wire = record(value);
  const entries = Object.entries(wire);
  if (entries.length > 8) return invalid();
  const out: Record<string, ModeCompactGenome> = {};
  for (const [modeId, raw] of entries) {
    const id = symbolId(modeId);
    const modeWire = record(raw);
    out[id] = {
      ...(modeWire.awards !== undefined && {
        awards: list(modeWire.awards, 256, (v) => units(v)),
      }),
      ...(modeWire.reelCounts !== undefined && {
        reelCounts: list(modeWire.reelCounts, 8, (reel) =>
          list(reel, 128, (c) => integer(c, 0, 4096)),
        ),
      }),
      ...(modeWire.weights !== undefined && {
        weights: list(modeWire.weights, 128, (w) => integer(w, 0, 60)),
      }),
      ...(modeWire.stripArrangements !== undefined && {
        stripArrangements: list(
          modeWire.stripArrangements,
          8,
          decodeStripPatch,
        ),
      }),
      ...(modeWire.gridRefillWeights !== undefined && {
        gridRefillWeights: list(modeWire.gridRefillWeights, 128, (w) =>
          integer(w, 1, 10_000),
        ),
      }),
      ...(modeWire.gridCoinWeights !== undefined && {
        gridCoinWeights: list(modeWire.gridCoinWeights, 8, (group) =>
          list(group, 8, (w) => integer(w, 1, 10_000)),
        ),
      }),
      ...(modeWire.freeSpinsRules !== undefined &&
        modeWire.freeSpinsRules !== null && {
          freeSpinsRules: decodeFreeSpinsRules(modeWire.freeSpinsRules),
        }),
      ...(modeWire.holdSpinRules !== undefined &&
        modeWire.holdSpinRules !== null && {
          holdSpinRules: decodeHoldSpinRules(modeWire.holdSpinRules),
        }),
    };
  }
  return out;
}

function decodeFreeSpinsRules(value: unknown): FreeSpinsRuleEdit {
  const wire = record(value);
  return {
    ...(wire.initialSpins !== undefined && {
      initialSpins: integer(wire.initialSpins, 1, 16_384),
    }),
    ...(wire.retriggerSpins !== undefined && {
      retriggerSpins: integer(wire.retriggerSpins, 1, 16_384),
    }),
    ...(wire.initialMultiplier !== undefined && {
      initialMultiplier: integer(wire.initialMultiplier, 1, 0xffff_ffff),
    }),
    ...(wire.multiplierIncrement !== undefined && {
      multiplierIncrement: integer(wire.multiplierIncrement, 0, 0xffff_ffff),
    }),
  };
}

function decodeCompactGenome(value: unknown): CompactGenome {
  const wire = record(value);
  return {
    awards:
      wire.awards === undefined ? [] : list(wire.awards, 256, (v) => units(v)),
    reelCounts:
      wire.reelCounts === undefined
        ? []
        : list(wire.reelCounts, 8, (reel) =>
            list(reel, 128, (c) => integer(c, 0, 4096)),
          ),
    baseWeights:
      wire.baseWeights === undefined
        ? []
        : list(wire.baseWeights, 128, (w) => integer(w, 0, 60)),
    featureWeights:
      wire.featureWeights === undefined
        ? []
        : list(wire.featureWeights, 128, (w) => integer(w, 0, 60)),
    stripArrangements:
      wire.stripArrangements === undefined
        ? []
        : list(wire.stripArrangements, 8, decodeStripPatch),
    ...(wire.ruleAwards !== undefined && {
      ruleAwards: list(wire.ruleAwards, 256, (v) => units(v)),
    }),
    ...(wire.gridRefillWeights !== undefined && {
      gridRefillWeights: list(wire.gridRefillWeights, 128, (w) =>
        integer(w, 1, 10_000),
      ),
    }),
    ...(wire.gridCollectWeights !== undefined && {
      gridCollectWeights: list(wire.gridCollectWeights, 8, (group) =>
        list(group, 8, (w) => integer(w, 1, 10_000)),
      ),
    }),
    ...(wire.freeSpinsRules !== undefined &&
      wire.freeSpinsRules !== null && {
        freeSpinsRules: decodeFreeSpinsRules(wire.freeSpinsRules),
      }),
    ...(wire.wagerCost !== undefined &&
      wire.wagerCost !== null && {
        wagerCost: wagerAmount(wire.wagerCost),
      }),
    ...(wire.modes !== undefined &&
      wire.modes !== null && {
        modes: decodeModeCompactGenomeMap(wire.modes),
      }),
  };
}

function decodeRejectionsMap(value: unknown) {
  const entries = Object.entries(record(value));
  return entries.map(([reason, count]) => ({
    reason: choice(reason, rejectionReasons),
    count: integer(count, 1, 10_000_000),
  }));
}

function decodeTargetStopConfig(value: unknown) {
  const wire = record(value);
  return {
    ...(wire.rtpTolerancePpm !== undefined && {
      rtpTolerancePpm: integer(wire.rtpTolerancePpm, 100, 50_000),
    }),
    ...(wire.hitTolerancePpm !== undefined && {
      hitTolerancePpm: integer(wire.hitTolerancePpm, 500, 50_000),
    }),
    ...(wire.confirmRounds !== undefined && {
      confirmRounds: integer(wire.confirmRounds, 32_000, 512_000),
    }),
  };
}

export type GeneticTargetStop = ReturnType<typeof decodeTargetStopConfig>;

function decodeConfirmationStatus(value: unknown, allowUncapped = false) {
  const wire = record(value);
  return {
    checks: integer(wire.checks, 1, 100_000),
    generation: integer(wire.generation, 0, 25_000),
    roundsChecked: integer(wire.roundsChecked, 1, 512_000),
    rtpPpm: nonNegativeTelemetry(wire.rtpPpm, allowUncapped),
    hitPpm: integer(wire.hitPpm, 0, 1_000_000),
    passed: typeof wire.passed === "boolean" ? wire.passed : invalid(),
    trainingEpoch: integer(wire.trainingEpoch, 0, 100_000),
    trainingRounds: integer(wire.trainingRounds, 1, 4_096),
  };
}

export type GeneticConfirmationStatus = ReturnType<
  typeof decodeConfirmationStatus
>;

function decodePopulationPoint(value: unknown, allowUncapped = false) {
  const wire = record(value);
  return {
    snapshotHash: hash(wire.snapshotHash),
    rtpPpm: nonNegativeTelemetry(wire.rtpPpm, allowUncapped),
    hitPpm: integer(wire.hitPpm, 0, 1_000_000),
    lossPpm: nonNegativeTelemetry(wire.lossPpm, allowUncapped),
    editCount: integer(wire.editCount, 0, 4096),
    distinctPayouts: integer(wire.distinctPayouts, 1, 100_000),
    origin: choice(wire.origin, geneticOrigins),
    ...(wire.parentRtpPpm !== undefined && {
      parentRtpPpm: nonNegativeTelemetry(wire.parentRtpPpm, allowUncapped),
    }),
    ...(wire.parentHitPpm !== undefined && {
      parentHitPpm: integer(wire.parentHitPpm, 0, 1_000_000),
    }),
  };
}

export type GeneticPopulationPoint = ReturnType<typeof decodePopulationPoint>;

function decodeGenerationSnapshot(
  value: unknown,
  trainingRounds: number,
  cap: bigint,
  allowUncapped = false,
  maxTrainingRounds?: number,
) {
  const wire = record(value);
  return {
    generation: integer(wire.generation, 0, 25_000),
    bestSnapshotHash: hash(wire.bestSnapshotHash),
    bestLoss: decodeExactLoss(wire.bestLoss),
    bestLossPpm: nonNegativeTelemetry(wire.bestLossPpm, allowUncapped),
    medianLossPpm: nonNegativeTelemetry(wire.medianLossPpm, allowUncapped),
    p25LossPpm: nonNegativeTelemetry(wire.p25LossPpm, allowUncapped),
    p75LossPpm: nonNegativeTelemetry(wire.p75LossPpm, allowUncapped),
    worstLossPpm: nonNegativeTelemetry(wire.worstLossPpm, allowUncapped),
    bestMetrics:
      wire.bestMetrics === undefined || wire.bestMetrics === null
        ? null
        : metrics(
            wire.bestMetrics,
            trainingRounds,
            cap,
            allowUncapped,
            maxTrainingRounds,
          ),
    bestEdits: decodeGeneticEdits(wire.bestEdits),
    isBreakthrough:
      typeof wire.isBreakthrough === "boolean"
        ? wire.isBreakthrough
        : invalid(),
    population: list(wire.population, 64, (pt) =>
      decodePopulationPoint(pt, allowUncapped),
    ),
    rejectedCount: integer(wire.rejectedCount, 0, 64),
    rejections: decodeRejectionsMap(wire.rejections),
    uniqueEvaluated: integer(wire.uniqueEvaluated, 0, 10_000_000),
    totalEvaluated: integer(wire.totalEvaluated, 0, 10_000_000),
  };
}

export type GeneticGenerationSnapshot = ReturnType<
  typeof decodeGenerationSnapshot
>;

export function decodeGeneticProgress(
  input: unknown,
  expected: {
    id: string;
    mathHash: string;
    cap: bigint;
    allowUncapped?: boolean;
  },
) {
  const wire = record(input);
  if (
    wire.version !== 2 ||
    wire.driver !== geneticDriver ||
    wire.id !== expected.id ||
    wire.snapshotHash !== expected.mathHash
  )
    return invalid();
  const seedCount = integer(wire.seedCount, 1, 25_002);
  const cursor = integer(wire.cursor, 0, seedCount);
  const method = choice(wire.method, ["sampled", "exact"]);
  const maxAllowedTraining = method === "exact" ? 1_000_000 : 4_096;
  const trainingRounds = integer(wire.trainingRounds, 1, maxAllowedTraining);
  const holdoutRounds = integer(wire.holdoutRounds, 0, 32_768);
  const allowUncapped = Boolean(expected.allowUncapped);
  const untilTarget = wire.untilTarget === true;
  const maxTrainingRounds = untilTarget ? maxAllowedTraining : undefined;
  return {
    id: expected.id,
    state: choice(wire.state, [
      "queued",
      "running",
      "succeeded",
      "failed",
      "cancelled",
    ]),
    failure:
      wire.failure === undefined || wire.failure === null
        ? null
        : typeof wire.failure === "string"
          ? wire.failure
          : invalid(),
    phase: choice(wire.phase, geneticPhases),
    cursor,
    seedCount,
    since: integer(wire.since, 0, 25_001),
    method,
    trainingRounds,
    holdoutRounds,
    ...(wire.confirmRounds !== undefined && {
      confirmRounds: integer(wire.confirmRounds, 32_000, 512_000),
    }),
    ...(untilTarget && { untilTarget: true }),
    ...(wire.stopRequested === true && { stopRequested: true }),
    ...(wire.targetStop !== undefined && {
      targetStop: decodeTargetStopConfig(wire.targetStop),
    }),
    ...(wire.lastConfirmation !== undefined &&
      wire.lastConfirmation !== null && {
        lastConfirmation: decodeConfirmationStatus(
          wire.lastConfirmation,
          allowUncapped,
        ),
      }),
    ...(wire.bestScreenedRtpPpm !== undefined && {
      bestScreenedRtpPpm: nonNegativeTelemetry(
        wire.bestScreenedRtpPpm,
        allowUncapped,
      ),
    }),
    ...(wire.bestScreenedHitPpm !== undefined && {
      bestScreenedHitPpm: integer(wire.bestScreenedHitPpm, 0, 1_000_000),
    }),
    ...(wire.trainingEpoch !== undefined && {
      trainingEpoch: integer(wire.trainingEpoch, 0, 100_000),
    }),
    ...(wire.activeTrainingRounds !== undefined && {
      activeTrainingRounds: integer(
        wire.activeTrainingRounds,
        1,
        maxAllowedTraining,
      ),
    }),
    totalGenerations: integer(wire.totalGenerations, 0, 25_000),
    generationsCompleted: integer(wire.generationsCompleted, 0, 25_000),
    holdoutSteps: integer(wire.holdoutSteps, 0, 1),
    populationSize: integer(wire.populationSize, 4, 64),
    totalEvaluated: integer(wire.totalEvaluated, 0, 10_000_000),
    uniqueEvaluated: integer(wire.uniqueEvaluated, 0, 10_000_000),
    ...(wire.evalsPerSecond !== undefined && {
      evalsPerSecond: integer(wire.evalsPerSecond, 1, Number.MAX_SAFE_INTEGER),
    }),
    baselineTrainingMetrics:
      wire.baselineTrainingMetrics === undefined ||
      wire.baselineTrainingMetrics === null
        ? null
        : metrics(
            wire.baselineTrainingMetrics,
            trainingRounds,
            expected.cap,
            allowUncapped,
          ),
    rejections: decodeRejectionsMap(wire.rejections),
    generations: list(wire.generations, 65, (entry) =>
      decodeGenerationSnapshot(
        entry,
        trainingRounds,
        expected.cap,
        allowUncapped,
        maxTrainingRounds,
      ),
    ),
  };
}

export type GeneticProgress = ReturnType<typeof decodeGeneticProgress>;

export function decodeGeneticReport(
  input: unknown,
  expected: {
    mathHash: string;
    targetHash: string;
    settings: GeneticFitSettings;
    expectedPolicyKind?: MaximumReturnKind | null;
  },
  status: { cursor: number; seedCount: number; failure: unknown },
) {
  const { settings } = expected;
  const wire = record(input);
  const stopReason = choice(wire.stopReason, reasons);
  if (
    wire.version !== 2 ||
    wire.driver !== geneticDriver ||
    wire.snapshotHash !== expected.mathHash ||
    wire.targetHash !== expected.targetHash ||
    (stopReason === "time-limit") !== (status.failure === "time_limit")
  )
    return invalid();

  const method = choice(wire.method, ["sampled", "exact"]);
  const maximumReturnPolicy =
    wire.maximumReturnPolicy === undefined || wire.maximumReturnPolicy === null
      ? undefined
      : readMaximumReturnPolicy(wire.maximumReturnPolicy);
  if (
    expected.expectedPolicyKind !== undefined &&
    (maximumReturnPolicy?.kind ?? null) !== expected.expectedPolicyKind
  ) {
    return invalid();
  }
  const allowUncapped =
    expected.expectedPolicyKind !== undefined
      ? expected.expectedPolicyKind === "natural-limit"
      : maximumReturnPolicy?.kind === "natural-limit";
  const maxAllowedTraining = method === "exact" ? 1_000_000 : 4_096;
  const trainingRounds = integer(wire.trainingRounds, 1, maxAllowedTraining);
  const holdoutRounds = integer(wire.holdoutRounds, 0, 32_768);
  const targetStop =
    wire.targetStop === undefined || wire.targetStop === null
      ? undefined
      : decodeTargetStopConfig(wire.targetStop);
  const confirmRounds =
    wire.confirmRounds === undefined || wire.confirmRounds === null
      ? undefined
      : integer(wire.confirmRounds, 32_000, 512_000);
  const maxTrainingRounds =
    targetStop !== undefined ? maxAllowedTraining : undefined;
  const maxHoldoutRounds =
    confirmRounds !== undefined
      ? Math.max(holdoutRounds, confirmRounds)
      : undefined;
  const holdoutVerified =
    typeof wire.holdoutVerified === "boolean"
      ? wire.holdoutVerified
      : invalid();
  const cap = BigInt(settings.cap);
  const priorityWire = record(wire.priority);
  const priority = {
    rtp: integer(priorityWire.rtp, 0, 100),
    hit: integer(priorityWire.hit, 0, 100),
    edits: integer(priorityWire.edits, 0, 100),
    diversity: integer(priorityWire.diversity, 0, 100),
  };

  const ranked = list(wire.ranked, 129, (item) => {
    const row = record(item);
    const hasHoldout =
      row.holdoutMetrics !== undefined && row.holdoutMetrics !== null;
    if (holdoutVerified && !hasHoldout) return invalid();
    return {
      snapshotHash: hash(row.snapshotHash),
      genome: decodeCompactGenome(row.genome),
      edits: decodeGeneticEdits(row.edits),
      editCount: integer(row.editCount, 0, 4096),
      firstGeneration: integer(row.firstGeneration, 0, 25_000),
      origin: choice(row.origin, geneticOrigins),
      trainingMetrics: metrics(
        row.trainingMetrics,
        trainingRounds,
        cap,
        allowUncapped,
        maxTrainingRounds,
      ),
      holdoutMetrics: hasHoldout
        ? metrics(
            row.holdoutMetrics,
            holdoutRounds,
            cap,
            allowUncapped,
            maxHoldoutRounds,
          )
        : null,
      holdoutConfidence:
        row.holdoutConfidence === undefined || row.holdoutConfidence === null
          ? null
          : decodeHoldoutConfidence(row.holdoutConfidence, allowUncapped),
      trainingLoss: decodeExactLoss(row.trainingLoss),
      holdoutLoss:
        row.holdoutLoss === undefined || row.holdoutLoss === null
          ? null
          : decodeExactLoss(row.holdoutLoss),
    };
  });

  const baselineRounds = holdoutVerified ? holdoutRounds : trainingRounds;
  return {
    method,
    ...(maximumReturnPolicy && { maximumReturnPolicy }),
    trainingRounds,
    holdoutRounds,
    ...(confirmRounds !== undefined && { confirmRounds }),
    ...(targetStop !== undefined && { targetStop }),
    ...(wire.confirmationChecks !== undefined && {
      confirmationChecks: integer(wire.confirmationChecks, 0, 100_000),
    }),
    ...(wire.trainingEpoch !== undefined && {
      trainingEpoch: integer(wire.trainingEpoch, 0, 100_000),
    }),
    totalGenerations: integer(wire.totalGenerations, 0, 25_000),
    generationsCompleted: integer(wire.generationsCompleted, 0, 25_000),
    populationSize: integer(wire.populationSize, 4, 64),
    eligibleEdits: integer(wire.eligibleEdits, 0, 4096),
    priority,
    totalEvaluated: integer(wire.totalEvaluated, 0, 10_000_000),
    uniqueEvaluated: integer(wire.uniqueEvaluated, 0, 10_000_000),
    holdoutVerified,
    stopReason,
    baseline:
      wire.baselineMetrics === undefined || wire.baselineMetrics === null
        ? null
        : metrics(wire.baselineMetrics, baselineRounds, cap, allowUncapped),
    baselineTraining:
      wire.baselineTrainingMetrics === undefined ||
      wire.baselineTrainingMetrics === null
        ? null
        : metrics(
            wire.baselineTrainingMetrics,
            trainingRounds,
            cap,
            allowUncapped,
          ),
    baselineHoldout:
      wire.baselineHoldoutMetrics === undefined ||
      wire.baselineHoldoutMetrics === null
        ? null
        : metrics(
            wire.baselineHoldoutMetrics,
            holdoutRounds,
            cap,
            allowUncapped,
          ),
    baselineHoldoutConfidence:
      wire.baselineHoldoutConfidence === undefined ||
      wire.baselineHoldoutConfidence === null
        ? null
        : decodeHoldoutConfidence(
            wire.baselineHoldoutConfidence,
            allowUncapped,
          ),
    ranked,
    rejections: decodeRejectionsMap(wire.rejections),
    generations: list(wire.generations, 65, (entry) =>
      decodeGenerationSnapshot(
        entry,
        trainingRounds,
        cap,
        allowUncapped,
        maxTrainingRounds,
      ),
    ),
  };
}

export type GeneticReport = ReturnType<typeof decodeGeneticReport>;
export type GeneticCandidate = GeneticReport["ranked"][number];

interface GeneticRequest {
  readonly id: string;
  readonly owner: string;
  readonly authoring: string;
  readonly mathHash: string;
  readonly targetHash: string;
  readonly settings: GeneticFitSettings;
  readonly expectedPolicyKind?: MaximumReturnKind | null;
  readonly allowUncapped?: boolean;
  readonly gameId?: string;
  readonly ephemeral?: boolean;
}

class RetryablePollError extends Error {}

async function pollJson(path: string) {
  let response: Response;
  try {
    response = await fetch(endpoint + path, {
      signal: AbortSignal.timeout(8_000),
    });
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof DOMException && error.name === "TimeoutError")
    ) {
      throw new RetryablePollError("Transient network or timeout error.", {
        cause: error,
      });
    }
    throw error;
  }
  if (response.status === 401) reportUnauthenticated();
  if (
    response.status === 429 ||
    response.status === 502 ||
    response.status === 503 ||
    response.status === 504
  ) {
    throw new RetryablePollError(`Transient HTTP ${response.status}`);
  }
  if (response.status === 404 || response.status === 405)
    throw new Error(
      "The fitting service is unavailable. Try again when generation jobs are available.",
    );
  if (response.status === 409) {
    const data: unknown = await response.json().catch(() => null);
    if (
      data &&
      typeof data === "object" &&
      "error" in data &&
      data.error &&
      typeof data.error === "object" &&
      "code" in data.error &&
      data.error.code === "incompatible_checkpoint" &&
      "message" in data.error &&
      typeof data.error.message === "string"
    ) {
      throw new Error(data.error.message);
    }
  }
  if (!response.ok)
    throw new Error("The fitting service could not complete this request.");
  const value: unknown = await response.json();
  return value;
}

export async function runGeneticFit(
  request: GeneticRequest,
  active: () => boolean,
  onProgress: (progress: GeneticProgress) => void,
) {
  const { id, owner, authoring, settings, gameId, ephemeral } = request;
  const gameIdField =
    gameId !== undefined ? `,"gameId":${JSON.stringify(gameId)}` : "";
  const ephemeralField = ephemeral === true ? `,"ephemeral":true` : "";
  const body = `{"version":1,"driver":"${geneticDriver}","id":${JSON.stringify(id)},"owner":${JSON.stringify(owner)}${gameIdField}${ephemeralField},"settings":${JSON.stringify(settings)},"draft":${authoring}}`;
  const deadline =
    Date.now() +
    (settings.maxSeconds + (settings.config.targetStop ? 120 : 45)) * 1_000;
  const cap = BigInt(settings.cap);

  // Initial enqueue uses the standard non-retryable POST path.
  const initialRaw = record(await json("", body));
  if (initialRaw.id !== id || initialRaw.snapshotHash !== request.mathHash)
    return invalid();
  let nextGen = 0;
  let backoffMs = 250;

  while (active()) {
    try {
      const progress = decodeGeneticProgress(
        await pollJson(`/${id}/progress?since=${nextGen}`),
        {
          id,
          mathHash: request.mathHash,
          cap,
          ...(request.allowUncapped ? { allowUncapped: true } : {}),
        },
      );
      backoffMs = 250;
      const lastGen = progress.generations[progress.generations.length - 1];
      if (lastGen) {
        nextGen = Math.max(nextGen, lastGen.generation + 1);
      }
      onProgress(progress);

      if (progress.state === "cancelled") {
        return { kind: "cancelled" } as const;
      }
      if (
        progress.state === "succeeded" ||
        (progress.state === "failed" && progress.failure === "time_limit")
      ) {
        // Fetch terminal report with retryable backoff on transient 429/network errors.
        while (active()) {
          try {
            const report = decodeGeneticReport(
              await pollJson(`/${id}/result`),
              request,
              {
                cursor: progress.cursor,
                seedCount: progress.seedCount,
                failure: progress.failure,
              },
            );
            return { kind: "report", report } as const;
          } catch (error) {
            if (!(error instanceof RetryablePollError)) throw error;
            if (Date.now() >= deadline)
              throw new Error(
                "The fitting service stopped reporting progress. Run a new comparison to retry.",
                { cause: error },
              );
            await new Promise((resolve) => setTimeout(resolve, backoffMs));
            backoffMs = Math.min(3_000, backoffMs * 2);
          }
        }
        return { kind: "cancelled" } as const;
      }
      if (progress.state === "failed") {
        throw new Error(
          "The fitting job failed. Run a new comparison to retry.",
        );
      }
    } catch (error) {
      if (!(error instanceof RetryablePollError)) throw error;
      if (Date.now() >= deadline) {
        throw new Error(
          "The fitting service stopped reporting progress. Run a new comparison to retry.",
          { cause: error },
        );
      }
      await new Promise((resolve) => setTimeout(resolve, backoffMs));
      backoffMs = Math.min(3_000, backoffMs * 2);
      continue;
    }

    if (Date.now() >= deadline) {
      throw new Error(
        "The fitting service stopped reporting progress. Run a new comparison to retry.",
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  return { kind: "cancelled" } as const;
}
