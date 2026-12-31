/**
 * Exact BigInt rational weighted pool sampling and summary statistics matching
 * `libs/emotiona/contract/src/generation/sampling.rs`.
 *
 * Uses single-stage common-denominator cumulative tables and bit-masked
 * rejection sampling (no modulo bias, no IEEE-754 floating-point drift).
 */

import type { JsonObject } from "./canonical-json.js";
import { asJsonArray, asJsonObject, asString } from "./parse-helpers.js";
import {
  ONE_SHARE,
  WAGER_UNITS,
  ZERO_SHARE,
  addShare,
  bitLength,
  gcd,
  makeShare,
  mulShare,
  shareToNumber,
  subShare,
  wagerRatio,
  wagerShare,
  type Share,
} from "./rational.js";
import { sha256Hex, bytesToHex, sha256Bytes } from "./sha256.js";
import type {
  RoundCounterPoolRound,
  RoundCounterStateSpec,
  VerifiedArchive,
  VerifiedRoundCounterArchive,
} from "./types.js";

/** Maximum bit-length allowed for common denominators and sampling bounds, matching Rust `sampling.rs`. */
export const MAX_INTEGER_BITS = 16_384;

/** Maximum rejection-sampling attempts before failing, matching Rust `sampling.rs`. */
export const MAX_ATTEMPTS = 64;

/** Domain separator for deterministic SHA-256 counter-mode pool draws. */
export const POOL_SAMPLER_DOMAIN = "emotiona-consumer-pool-v1\0";

const MAX_U64 = 0xffff_ffff_ffff_ffffn;
const VOLATILITY_Z_95 = 1.96;
const DOMAIN_BYTES = new TextEncoder().encode(POOL_SAMPLER_DOMAIN);

export class PoolSamplerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PoolSamplerError";
  }
}

export interface PoolRoundEntry {
  readonly poolIndex: number;
  readonly round: JsonObject;
  readonly probability: Share;
  readonly payout: bigint;
  readonly ordinal: number | undefined;
  readonly roundId: string | undefined;
}

export interface SampledRound extends PoolRoundEntry {
  readonly draw: bigint;
}

export interface DrawSampleResult extends SampledRound {
  readonly drawAttempts: number;
}

export interface PoolPayoutBucket {
  readonly payout: bigint;
  readonly probability: Share;
  readonly roundCount: number;
  readonly poolIndices: readonly number[];
}

export interface BoundedSampleResult {
  readonly value: bigint;
  readonly attempts: number;
}

export type RandomBytesProvider = (length: number) => Uint8Array;

export interface PayoutTableEntry {
  readonly payout: bigint;
  readonly multiplier: number;
  readonly returnMultiple: number;
  readonly probability: Share;
  readonly probabilityNumber: number;
  readonly roundCount: number;
}

export type PayoutBandId =
  "zero" | "sub-1x" | "1x-2x" | "2x-5x" | "5x-20x" | "20x-plus";

export interface PayoutBand {
  readonly id: PayoutBandId;
  readonly label: string;
  readonly minPayout: bigint;
  readonly maxPayoutExclusive: bigint | null;
  readonly probability: Share;
  readonly probabilityNumber: number;
  readonly roundCount: number;
}

export interface PoolStats {
  readonly wager: bigint;
  readonly rtp: Share;
  readonly rtpNumber: number;
  readonly hitRate: Share;
  readonly hitRateNumber: number;
  readonly totalMass: Share;
  readonly roundCount: number;
  readonly eventCount: number;
  readonly minPayout: bigint;
  readonly maxPayout: bigint;
  readonly payoutTable: readonly PayoutTableEntry[];
  readonly payoutBands: readonly PayoutBand[];
  readonly varianceShare: Share;
  readonly variance: number;
  readonly standardDeviation: number;
  readonly volatilityIndex: number;
  readonly coefficientOfVariation: number;
  readonly capHitRate: Share;
  readonly capHitRateNumber: number;
  readonly featureEntryRate: Share;
  readonly featureEntryRateNumber: number;
}

function bytesToBigIntBE(bytes: Uint8Array): bigint {
  if (bytes.length === 0) {
    return 0n;
  }
  return BigInt(`0x${bytesToHex(bytes)}`);
}

function validateSeed32(seed32: Uint8Array): void {
  if (!(seed32 instanceof Uint8Array) || seed32.length !== 32) {
    throw new RangeError("seed32 must be a 32-byte Uint8Array");
  }
}

function normalizeCounterU64(counter: bigint | number | undefined): bigint {
  if (counter === undefined) {
    return 0n;
  }
  if (typeof counter === "number") {
    if (!Number.isSafeInteger(counter) || counter < 0) {
      throw new RangeError(
        "counter must be a nonnegative safe integer or unsigned 64-bit bigint",
      );
    }
    return BigInt(counter);
  }
  if (counter < 0n || counter > MAX_U64) {
    throw new RangeError(
      "counter must be an unsigned 64-bit integer (0 <= counter <= 2^64 - 1)",
    );
  }
  return counter;
}

function defaultRandomBytes(length: number): Uint8Array {
  const cryptoObj = globalThis.crypto;
  if (
    cryptoObj === undefined ||
    typeof cryptoObj.getRandomValues !== "function"
  ) {
    throw new PoolSamplerError(
      "CSPRNG unavailable: globalThis.crypto.getRandomValues is missing; pass a custom randomBytes provider",
    );
  }
  const out = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65_536) {
    cryptoObj.getRandomValues(
      out.subarray(offset, Math.min(offset + 65_536, length)),
    );
  }
  return out;
}

/**
 * Derive a deterministic 32-byte seed from any UTF-8 label string via SHA-256.
 */
export function deriveSeedFromString(label: string): Uint8Array {
  return sha256Bytes(label);
}

/**
 * Exact bit-masked rejection sampling over `[0, bound)` matching
 * `libs/emotiona/contract/src/generation/sampling.rs::bounded`.
 */
export function boundedRejectionSample(
  bound: bigint,
  fill: (attempt: number, bytes: Uint8Array) => void,
): BoundedSampleResult {
  if (bound <= 0n || bitLength(bound) > MAX_INTEGER_BITS) {
    throw new PoolSamplerError(
      `Sampling bound must be positive and at most ${MAX_INTEGER_BITS} bits`,
    );
  }
  const bits = bitLength(bound - 1n);
  if (bits === 0) {
    return { value: 0n, attempts: 1 };
  }
  const byteCount = Math.ceil(bits / 8);
  const topBitRemainder = bits % 8;
  const mask =
    topBitRemainder === 0 ? 0xff : 0xff >>> ((8 - topBitRemainder) % 8);
  const bytes = new Uint8Array(byteCount);

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    bytes.fill(0);
    fill(attempt, bytes);
    bytes[0] = bytes[0]! & mask;
    const candidate = bytesToBigIntBE(bytes);
    if (candidate < bound) {
      return { value: candidate, attempts: attempt + 1 };
    }
  }
  throw new PoolSamplerError(
    `Sampling rejection limit (${MAX_ATTEMPTS} attempts) exceeded`,
  );
}

/**
 * Fill `target` using the domain-separated SHA-256 counter-mode stream:
 * `SHA256("emotiona-consumer-pool-v1\0" || seed32 || counter_u64_be || attempt_u32_be || block_u32_be)`.
 */
function fillSeededStream(
  seed32: Uint8Array,
  counter: bigint,
  attempt: number,
  target: Uint8Array,
): void {
  const input = new Uint8Array(DOMAIN_BYTES.length + 32 + 8 + 4 + 4);
  input.set(DOMAIN_BYTES, 0);
  input.set(seed32, DOMAIN_BYTES.length);
  const metaOffset = DOMAIN_BYTES.length + 32;
  const view = new DataView(input.buffer, input.byteOffset + metaOffset, 16);
  view.setBigUint64(0, counter, false);
  view.setUint32(8, attempt >>> 0, false);

  let block = 0;
  for (let offset = 0; offset < target.length; offset += 32) {
    view.setUint32(12, block >>> 0, false);
    const digest = sha256Bytes(input);
    const take = Math.min(32, target.length - offset);
    target.set(digest.subarray(0, take), offset);
    block += 1;
  }
}

function compareBigInt(left: bigint, right: bigint): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * Exact single-stage weighted sampler over a verified `v1` or `v2`–`v8` archive pool.
 */
export class PoolSampler {
  readonly poolSize: number;
  readonly totalWeight: bigint;
  readonly payoutBuckets: readonly PoolPayoutBucket[];

  private readonly cumulative: readonly bigint[];
  private readonly entries: readonly PoolRoundEntry[];
  private readonly byOrdinal: ReadonlyMap<number, PoolRoundEntry>;
  private readonly byRoundId: ReadonlyMap<string, PoolRoundEntry>;
  private readonly byPayout: ReadonlyMap<bigint, readonly PoolRoundEntry[]>;

  constructor(archive: VerifiedArchive) {
    if (archive.kind === "round-counter-package") {
      throw new PoolSamplerError(
        "Use StatefulPoolSampler for v10 state-conditioned round-counter packages",
      );
    }
    if (archive.pool.length === 0) {
      throw new PoolSamplerError("Cannot construct PoolSampler for empty pool");
    }
    if (archive.rounds.length !== archive.pool.length) {
      throw new PoolSamplerError(
        `Pool length (${archive.pool.length}) does not match rounds length (${archive.rounds.length})`,
      );
    }

    const cumulative: bigint[] = [];
    const entries: PoolRoundEntry[] = [];
    const byOrdinal = new Map<number, PoolRoundEntry>();
    const byRoundId = new Map<string, PoolRoundEntry>();
    const byPayoutMutable = new Map<bigint, PoolRoundEntry[]>();

    let totalWeight: bigint;

    if (archive.kind === "v1-illustrative") {
      let running = 0n;
      for (let i = 0; i < archive.pool.length; i += 1) {
        const row = archive.pool[i]!;
        if (row.weight <= 0n) {
          throw new PoolSamplerError(
            `Pool row ${i} weight must be positive (got ${row.weight})`,
          );
        }
        running += row.weight;
        if (bitLength(running) > MAX_INTEGER_BITS) {
          throw new PoolSamplerError(
            `Pool totalWeight exceeds MAX_INTEGER_BITS (${MAX_INTEGER_BITS})`,
          );
        }
        cumulative.push(running);
      }
      if (running !== archive.totalWeight) {
        throw new PoolSamplerError(
          "v1 pool cumulative weight disagrees with archive.totalWeight",
        );
      }
      totalWeight = running;

      for (let i = 0; i < archive.pool.length; i += 1) {
        const row = archive.pool[i]!;
        const entry: PoolRoundEntry = {
          poolIndex: i,
          round: archive.rounds[i]!,
          probability: makeShare(row.weight, totalWeight),
          payout: row.grossReturn,
          ordinal: undefined,
          roundId: row.roundId,
        };
        entries.push(entry);
        byRoundId.set(row.roundId, entry);
        let list = byPayoutMutable.get(row.grossReturn);
        if (list === undefined) {
          list = [];
          byPayoutMutable.set(row.grossReturn, list);
        }
        list.push(entry);
      }
    } else {
      // Exact common denominator across all pool rational weights, checking
      // MAX_INTEGER_BITS on every step (matching Rust sampling.rs).
      let denominator = 1n;
      for (let i = 0; i < archive.pool.length; i += 1) {
        const row = archive.pool[i]!;
        if (row.weight.numerator <= 0n || row.weight.denominator <= 0n) {
          throw new PoolSamplerError(`Pool row ${i} weight must be positive`);
        }
        const divisor = row.weight.denominator;
        if (bitLength(divisor) > MAX_INTEGER_BITS) {
          throw new PoolSamplerError(
            `Pool row ${i} denominator exceeds MAX_INTEGER_BITS (${MAX_INTEGER_BITS})`,
          );
        }
        const reduced = denominator / gcd(denominator, divisor);
        if (bitLength(reduced) + bitLength(divisor) - 1 > MAX_INTEGER_BITS) {
          throw new PoolSamplerError(
            `Pool common denominator exceeds MAX_INTEGER_BITS (${MAX_INTEGER_BITS})`,
          );
        }
        denominator = reduced * divisor;
        if (bitLength(denominator) > MAX_INTEGER_BITS) {
          throw new PoolSamplerError(
            `Pool common denominator exceeds MAX_INTEGER_BITS (${MAX_INTEGER_BITS})`,
          );
        }
      }

      let running = 0n;
      for (let i = 0; i < archive.pool.length; i += 1) {
        const row = archive.pool[i]!;
        const scaled =
          (denominator / row.weight.denominator) * row.weight.numerator;
        running += scaled;
        cumulative.push(running);

        const entry: PoolRoundEntry = {
          poolIndex: i,
          round: archive.rounds[i]!,
          probability: row.weight,
          payout: row.payout,
          ordinal: row.ordinal,
          roundId: undefined,
        };
        entries.push(entry);
        byOrdinal.set(row.ordinal, entry);
        let list = byPayoutMutable.get(row.payout);
        if (list === undefined) {
          list = [];
          byPayoutMutable.set(row.payout, list);
        }
        list.push(entry);
      }

      if (running !== denominator) {
        throw new PoolSamplerError(
          "Run-package pool weights do not sum to 1/1",
        );
      }
      totalWeight = denominator;
    }

    const sortedPayouts = [...byPayoutMutable.keys()].sort(compareBigInt);
    const payoutBuckets: PoolPayoutBucket[] = [];
    const byPayout = new Map<bigint, readonly PoolRoundEntry[]>();
    for (const payout of sortedPayouts) {
      const list = byPayoutMutable.get(payout)!;
      let prob = ZERO_SHARE;
      const poolIndices: number[] = [];
      for (const item of list) {
        prob = addShare(prob, item.probability);
        poolIndices.push(item.poolIndex);
      }
      payoutBuckets.push({
        payout,
        probability: prob,
        roundCount: list.length,
        poolIndices,
      });
      byPayout.set(payout, list);
    }

    this.poolSize = entries.length;
    this.totalWeight = totalWeight;
    this.payoutBuckets = payoutBuckets;
    this.cumulative = cumulative;
    this.entries = entries;
    this.byOrdinal = byOrdinal;
    this.byRoundId = byRoundId;
    this.byPayout = byPayout;
  }

  /**
   * Exact O(log N) binary search over cumulative integer weights for `0n <= draw < totalWeight`.
   */
  sampleAt(draw: bigint): SampledRound {
    if (draw < 0n || draw >= this.totalWeight) {
      throw new RangeError(
        `draw must satisfy 0 <= draw < ${this.totalWeight.toString()}`,
      );
    }
    let lo = 0;
    let hi = this.cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (this.cumulative[mid]! <= draw) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    const entry = this.entries[lo]!;
    return {
      ...entry,
      draw,
    };
  }

  /**
   * Deterministic bit-masked rejection draw driven by a 32-byte seed and unsigned 64-bit counter.
   */
  sampleBySeed(
    seed32: Uint8Array,
    counter?: bigint | number,
  ): DrawSampleResult {
    validateSeed32(seed32);
    const normalizedCounter = normalizeCounterU64(counter);
    const { value, attempts } = boundedRejectionSample(
      this.totalWeight,
      (attempt, bytes) => {
        fillSeededStream(seed32, normalizedCounter, attempt, bytes);
      },
    );
    const sampled = this.sampleAt(value);
    return {
      ...sampled,
      drawAttempts: attempts,
    };
  }

  /**
   * CSPRNG-backed bit-masked rejection draw over `[0, totalWeight)`.
   * Defaults to `globalThis.crypto.getRandomValues`.
   */
  sampleRandom(randomBytes?: RandomBytesProvider): DrawSampleResult {
    const provider = randomBytes ?? defaultRandomBytes;
    const { value, attempts } = boundedRejectionSample(
      this.totalWeight,
      (_attempt, bytes) => {
        const provided = provider(bytes.length);
        if (
          !(provided instanceof Uint8Array) ||
          provided.length !== bytes.length
        ) {
          throw new PoolSamplerError(
            `randomBytes provider must return a Uint8Array of length ${bytes.length}`,
          );
        }
        bytes.set(provided);
      },
    );
    const sampled = this.sampleAt(value);
    return {
      ...sampled,
      drawAttempts: attempts,
    };
  }

  getEntry(poolIndex: number): PoolRoundEntry | undefined {
    if (!Number.isInteger(poolIndex) || poolIndex < 0) {
      return undefined;
    }
    return this.entries[poolIndex];
  }

  getRoundByOrdinal(ordinal: number): PoolRoundEntry | undefined {
    return this.byOrdinal.get(ordinal);
  }

  getRoundById(roundId: string): PoolRoundEntry | undefined {
    return this.byRoundId.get(roundId);
  }

  roundsByPayout(payout: bigint): readonly PoolRoundEntry[] {
    return this.byPayout.get(payout) ?? [];
  }
}

interface BandDefinition {
  readonly id: PayoutBandId;
  readonly label: string;
  readonly minPayout: bigint;
  readonly maxPayoutExclusive: bigint | null;
}

function buildStandardBands(wager: bigint): readonly BandDefinition[] {
  const costSuffix = wager === WAGER_UNITS ? "" : " cost";
  return [
    { id: "zero", label: "0x", minPayout: 0n, maxPayoutExclusive: 1n },
    {
      id: "sub-1x",
      label: `< 1x${costSuffix}`,
      minPayout: 1n,
      maxPayoutExclusive: wager,
    },
    {
      id: "1x-2x",
      label: `1x–<2x${costSuffix}`,
      minPayout: wager,
      maxPayoutExclusive: 2n * wager,
    },
    {
      id: "2x-5x",
      label: `2x–<5x${costSuffix}`,
      minPayout: 2n * wager,
      maxPayoutExclusive: 5n * wager,
    },
    {
      id: "5x-20x",
      label: `5x–<20x${costSuffix}`,
      minPayout: 5n * wager,
      maxPayoutExclusive: 20n * wager,
    },
    {
      id: "20x-plus",
      label: `20x+${costSuffix}`,
      minPayout: 20n * wager,
      maxPayoutExclusive: null,
    },
  ];
}

function classifyBandIndex(payout: bigint, wager: bigint): number {
  if (payout === 0n) return 0;
  if (payout < wager) return 1;
  if (payout < 2n * wager) return 2;
  if (payout < 5n * wager) return 3;
  if (payout < 20n * wager) return 4;
  return 5;
}

function inspectRoundFlags(
  roundObj: JsonObject,
  cap: bigint | null,
  rowPayout: bigint,
  rowRawAward: bigint | undefined,
): { readonly hitCap: boolean; readonly enteredFeature: boolean } {
  let enteredFeature = false;
  let hardCap = false;

  const rawEvents = roundObj["events"];
  if (Array.isArray(rawEvents)) {
    const events = asJsonArray(rawEvents, "round.events");
    for (let i = 0; i < events.length; i += 1) {
      const ev = asJsonObject(events[i], `round.events[${i}]`);
      const payload = asJsonObject(ev["payload"], `round.events[${i}].payload`);
      const kind = asString(payload["kind"], `round.events[${i}].payload.kind`);
      if (kind === "feature-entered") {
        enteredFeature = true;
      } else if (kind === "round-completed") {
        const reason = payload["reason"];
        if (reason === "hard-cap") {
          hardCap = true;
        }
      }
    }
  }

  let clippedOrAtLimit = hardCap;
  if (!clippedOrAtLimit && cap !== null) {
    if (rowRawAward !== undefined) {
      if (rowRawAward > rowPayout || rowRawAward >= cap) {
        clippedOrAtLimit = true;
      }
    } else if (rowPayout >= cap) {
      clippedOrAtLimit = true;
    }
  }

  return { hitCap: clippedOrAtLimit, enteredFeature };
}

/**
 * Compute exact rational pool summary statistics, payout table, payout bands,
 * exact common-denominator moments (variance, SD, volatility index, CV),
 * cap hit rate, and feature entry rate for any verified archive.
 */
export function computePoolStats(archive: VerifiedArchive): PoolStats {
  if (archive.kind === "round-counter-package") {
    throw new PoolSamplerError(
      "Independent-spin pool variance is disabled for v10 state-conditioned round-counter packages; use archive.stateTable stationary metrics instead",
    );
  }
  if (archive.pool.length === 0) {
    throw new PoolSamplerError("Cannot compute pool stats for empty pool");
  }
  if (archive.rounds.length !== archive.pool.length) {
    throw new PoolSamplerError(
      `Pool length (${archive.pool.length}) does not match rounds length (${archive.rounds.length})`,
    );
  }

  const bucketMap = new Map<bigint, { probability: Share; count: number }>();
  let totalMass = ZERO_SHARE;
  let hitRate = ZERO_SHARE;
  let capHitRate = ZERO_SHARE;
  let featureEntryRate = ZERO_SHARE;

  const cap =
    archive.kind === "run-package" ? archive.allocation.identity.cap : null;

  for (let i = 0; i < archive.pool.length; i += 1) {
    let payout: bigint;
    let probability: Share;
    let rawAward: bigint | undefined;

    if (archive.kind === "v1-illustrative") {
      const row = archive.pool[i]!;
      payout = row.grossReturn;
      probability = makeShare(row.weight, archive.totalWeight);
      rawAward = undefined;
    } else {
      const row = archive.pool[i]!;
      payout = row.payout;
      probability = row.weight;
      rawAward = row.rawAward;
    }

    totalMass = addShare(totalMass, probability);
    if (payout > 0n) {
      hitRate = addShare(hitRate, probability);
    }

    const existing = bucketMap.get(payout);
    if (existing === undefined) {
      bucketMap.set(payout, { probability, count: 1 });
    } else {
      existing.probability = addShare(existing.probability, probability);
      existing.count += 1;
    }

    if (archive.kind === "run-package") {
      const { hitCap, enteredFeature } = inspectRoundFlags(
        archive.rounds[i]!,
        cap,
        payout,
        rawAward,
      );
      if (hitCap) {
        capHitRate = addShare(capHitRate, probability);
      }
      if (enteredFeature) {
        featureEntryRate = addShare(featureEntryRate, probability);
      }
    }
  }

  const sortedPayouts = [...bucketMap.keys()].sort(compareBigInt);
  const minPayout = sortedPayouts[0]!;
  const maxPayout = sortedPayouts[sortedPayouts.length - 1]!;

  const wager = archive.kind === "run-package" ? archive.wager : WAGER_UNITS;
  const standardBands = buildStandardBands(wager);
  const payoutTable: PayoutTableEntry[] = [];
  const bandProbabilities: Share[] = standardBands.map(() => ZERO_SHARE);
  const bandCounts: number[] = standardBands.map(() => 0);

  let rtp = ZERO_SHARE;
  let secondMoment = ZERO_SHARE;

  for (const payout of sortedPayouts) {
    const bucket = bucketMap.get(payout)!;
    const x = wagerRatio(payout, wager);
    const prob = bucket.probability;

    rtp = addShare(rtp, mulShare(prob, x));
    secondMoment = addShare(secondMoment, mulShare(prob, mulShare(x, x)));

    payoutTable.push({
      payout,
      multiplier: shareToNumber(wagerShare(payout)),
      returnMultiple: shareToNumber(x),
      probability: prob,
      probabilityNumber: shareToNumber(prob),
      roundCount: bucket.count,
    });

    const bandIdx = classifyBandIndex(payout, wager);
    bandProbabilities[bandIdx] = addShare(bandProbabilities[bandIdx]!, prob);
    bandCounts[bandIdx] = bandCounts[bandIdx]! + bucket.count;
  }

  const payoutBands: PayoutBand[] = standardBands.map((def, idx) => {
    const probability = bandProbabilities[idx]!;
    return {
      id: def.id,
      label: def.label,
      minPayout: def.minPayout,
      maxPayoutExclusive: def.maxPayoutExclusive,
      probability,
      probabilityNumber: shareToNumber(probability),
      roundCount: bandCounts[idx]!,
    };
  });

  // Exact rational variance: Var(X) = E[X^2] - (E[X])^2 (normalized to wager = 1x).
  const meanSquared = mulShare(rtp, rtp);
  const varianceShare = subShare(secondMoment, meanSquared);
  const rtpNumber = shareToNumber(rtp);
  const hitRateNumber = shareToNumber(hitRate);
  const variance = shareToNumber(varianceShare);
  const standardDeviation = Math.sqrt(variance);
  const volatilityIndex = VOLATILITY_Z_95 * standardDeviation;
  const coefficientOfVariation =
    rtpNumber > 0 ? standardDeviation / rtpNumber : 0;

  const eventCount =
    archive.kind === "v1-illustrative"
      ? archive.eventCount
      : archive.odds.eventCount;

  return {
    wager,
    rtp,
    rtpNumber,
    hitRate,
    hitRateNumber,
    totalMass:
      totalMass.numerator === totalMass.denominator ? ONE_SHARE : totalMass,
    roundCount: archive.pool.length,
    eventCount,
    minPayout,
    maxPayout,
    payoutTable,
    payoutBands,
    varianceShare,
    variance,
    standardDeviation,
    volatilityIndex,
    coefficientOfVariation,
    capHitRate,
    capHitRateNumber: shareToNumber(capHitRate),
    featureEntryRate,
    featureEntryRateNumber: shareToNumber(featureEntryRate),
  };
}

// ---------------------------------------------------------------------------
// v10 State-Conditioned Two-Stage Sampler & Reference Paid-Consumer Host
// ---------------------------------------------------------------------------

export interface StatefulSampledRound {
  readonly entry: number;
  readonly exit: number;
  readonly converted: boolean;
  readonly payout: bigint;
  readonly poolIndex: number;
  readonly ordinal: number;
  readonly round: JsonObject;
  readonly groupMass: Share;
  readonly drawAttempts: number;
}

interface StatefulGroupBucket {
  readonly exit: number;
  readonly payout: bigint;
  readonly mass: Share;
  readonly entries: readonly {
    readonly poolIndex: number;
    readonly row: RoundCounterPoolRound;
    readonly round: JsonObject;
  }[];
}

interface StatefulStateTable {
  readonly entry: number;
  readonly totalWeight: bigint;
  readonly cumulative: readonly bigint[];
  readonly groups: readonly StatefulGroupBucket[];
}

/**
 * Two-stage unbiased BigInt rejection sampler for `v10` state-conditioned
 * round-counter packages:
 * 1) Samples a positive `(exit, payout)` group for the current entry state by
 *    exact group mass (`sum = 1/1`).
 * 2) Samples uniformly among the distinct retained seeds in that group.
 */
export class StatefulPoolSampler {
  readonly archive: VerifiedRoundCounterArchive;
  readonly threshold: number;
  private readonly tables: readonly StatefulStateTable[];

  constructor(archive: VerifiedRoundCounterArchive) {
    this.archive = archive;
    this.threshold = archive.stateTable.threshold;

    const bucketsByState = Array.from(
      { length: this.threshold },
      () =>
        new Map<
          string,
          { poolIndex: number; row: RoundCounterPoolRound; round: JsonObject }[]
        >(),
    );
    for (let i = 0; i < archive.pool.length; i += 1) {
      const row = archive.pool[i]!;
      const round = archive.rounds[i]!;
      const key = `${row.exit}:${row.payout.toString()}`;
      const stateMap = bucketsByState[row.entry];
      if (stateMap === undefined) {
        throw new PoolSamplerError(
          `Pool row ${i} entry ${row.entry} out of range`,
        );
      }
      let list = stateMap.get(key);
      if (list === undefined) {
        list = [];
        stateMap.set(key, list);
      }
      list.push({ poolIndex: i, row, round });
    }

    const tables: StatefulStateTable[] = [];
    for (let s = 0; s < this.threshold; s += 1) {
      const spec = archive.stateTable.states[s]!;
      const stateMap = bucketsByState[s]!;
      const groups: StatefulGroupBucket[] = [];
      let denominator = 1n;

      for (const g of spec.groups) {
        const key = `${g.exit}:${g.payout.toString()}`;
        const entries = stateMap.get(key) ?? [];
        if (entries.length === 0) {
          throw new PoolSamplerError(
            `Missing retained seeds for state ${s} group (${g.exit}, ${g.payout})`,
          );
        }
        const divisor = g.mass.denominator;
        if (bitLength(divisor) > MAX_INTEGER_BITS) {
          throw new PoolSamplerError(
            "Group denominator exceeds MAX_INTEGER_BITS",
          );
        }
        const reduced = denominator / gcd(denominator, divisor);
        if (bitLength(reduced) + bitLength(divisor) - 1 > MAX_INTEGER_BITS) {
          throw new PoolSamplerError(
            "State common denominator exceeds MAX_INTEGER_BITS",
          );
        }
        denominator = reduced * divisor;
        groups.push({ exit: g.exit, payout: g.payout, mass: g.mass, entries });
      }

      const cumulative: bigint[] = [];
      let running = 0n;
      for (const g of groups) {
        running += (denominator / g.mass.denominator) * g.mass.numerator;
        cumulative.push(running);
      }
      if (running !== denominator || groups.length === 0) {
        throw new PoolSamplerError(`State ${s} group masses do not sum to 1/1`);
      }
      tables.push({ entry: s, totalWeight: denominator, cumulative, groups });
    }
    this.tables = tables;
  }

  stateSpec(entryState: number): RoundCounterStateSpec {
    this.assertEntryState(entryState);
    return this.archive.stateTable.states[entryState]!;
  }

  private assertEntryState(entryState: number): StatefulStateTable {
    if (
      !Number.isInteger(entryState) ||
      entryState < 0 ||
      entryState >= this.threshold
    ) {
      throw new RangeError(
        `entryState must be an integer in 0..${this.threshold - 1} (got ${entryState})`,
      );
    }
    return this.tables[entryState]!;
  }

  private pickGroup(
    table: StatefulStateTable,
    draw: bigint,
  ): StatefulGroupBucket {
    let lo = 0;
    let hi = table.cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (table.cumulative[mid]! <= draw) {
        lo = mid + 1;
      } else {
        hi = mid;
      }
    }
    return table.groups[lo]!;
  }

  sampleBySeed(
    entryState: number,
    seed32: Uint8Array,
    counter?: bigint | number,
  ): StatefulSampledRound {
    validateSeed32(seed32);
    const table = this.assertEntryState(entryState);
    const normalizedCounter = normalizeCounterU64(counter);
    const stage1Counter = normalizedCounter * 2n;
    const stage2Counter = stage1Counter + 1n;

    const s1 = boundedRejectionSample(table.totalWeight, (attempt, bytes) => {
      fillSeededStream(seed32, stage1Counter, attempt, bytes);
    });
    const group = this.pickGroup(table, s1.value);
    const s2 = boundedRejectionSample(
      BigInt(group.entries.length),
      (attempt, bytes) => {
        fillSeededStream(seed32, stage2Counter, attempt, bytes);
      },
    );
    const picked = group.entries[Number(s2.value)]!;
    const rc = picked.round["roundCounter"] as JsonObject | undefined;
    const converted = rc?.["converted"] === true;
    return {
      entry: entryState,
      exit: group.exit,
      converted,
      payout: group.payout,
      poolIndex: picked.poolIndex,
      ordinal: picked.row.ordinal,
      round: picked.round,
      groupMass: group.mass,
      drawAttempts: s1.attempts + s2.attempts,
    };
  }

  sampleRandom(
    entryState: number,
    randomBytes?: RandomBytesProvider,
  ): StatefulSampledRound {
    const table = this.assertEntryState(entryState);
    const provider = randomBytes ?? defaultRandomBytes;
    const fill = (_attempt: number, bytes: Uint8Array): void => {
      const provided = provider(bytes.length);
      if (
        !(provided instanceof Uint8Array) ||
        provided.length !== bytes.length
      ) {
        throw new PoolSamplerError(
          `randomBytes provider must return a Uint8Array of length ${bytes.length}`,
        );
      }
      bytes.set(provided);
    };
    const s1 = boundedRejectionSample(table.totalWeight, fill);
    const group = this.pickGroup(table, s1.value);
    const s2 = boundedRejectionSample(BigInt(group.entries.length), fill);
    const picked = group.entries[Number(s2.value)]!;
    const rc = picked.round["roundCounter"] as JsonObject | undefined;
    const converted = rc?.["converted"] === true;
    return {
      entry: entryState,
      exit: group.exit,
      converted,
      payout: group.payout,
      poolIndex: picked.poolIndex,
      ordinal: picked.row.ordinal,
      round: picked.round,
      groupMass: group.mass,
      drawAttempts: s1.attempts + s2.attempts,
    };
  }
}

export type StatefulHostErrorCode =
  | "stale_revision_state"
  | "stale_counter_state"
  | "round_id_conflict"
  | "invalid_stake"
  | "wallet_failed";

export class StatefulHostError extends Error {
  readonly code: StatefulHostErrorCode;

  constructor(code: StatefulHostErrorCode, message: string) {
    super(message);
    this.name = "StatefulHostError";
    this.code = code;
  }
}

export interface StatefulRoundRequest {
  readonly roundId: string;
  readonly playerId: string;
  readonly gameRevision: string;
  readonly normalizedStakeMicros: bigint;
  readonly expectedEntryCounter: number;
  readonly seed32?: Uint8Array;
  readonly counter?: bigint | number;
  readonly randomBytes?: RandomBytesProvider;
}

export interface StatefulRoundSettlement {
  readonly roundId: string;
  readonly playerId: string;
  readonly gameRevision: string;
  readonly normalizedStakeMicros: bigint;
  readonly replayed: boolean;
  readonly entryCounter: number;
  readonly exitCounter: number;
  readonly converted: boolean;
  readonly wagerMicros: bigint;
  readonly payoutMicros: bigint;
  readonly poolIndex: number;
  readonly ordinal: number;
  readonly round: JsonObject;
}

export interface StatefulRoundSettlementRecord {
  readonly digest: string;
  readonly settlement: StatefulRoundSettlement;
}

export interface StatefulRoundCommitParams {
  readonly roundId: string;
  readonly digest: string;
  readonly playerId: string;
  readonly gameRevision: string;
  readonly normalizedStakeMicros: bigint;
  readonly entryCounter: number;
  readonly exitCounter: number;
  readonly wagerMicros: bigint;
  readonly payoutMicros: bigint;
  readonly settlement: StatefulRoundSettlement;
}

export interface StatefulRoundTransaction {
  readonly getCounter: (
    playerId: string,
    gameRevision: string,
    normalizedStakeMicros: bigint,
  ) => Promise<number> | number;
  readonly getSettlement: (
    roundId: string,
  ) =>
    | Promise<StatefulRoundSettlementRecord | undefined>
    | StatefulRoundSettlementRecord
    | undefined;
  readonly commitRound: (
    params: StatefulRoundCommitParams,
  ) => Promise<void> | void;
}

/**
 * Single-transaction persistence contract for paid-round counter hosts.
 * Implementations must execute debit, payout credit, `(player, gameRevision, stake)`
 * counter update, and `roundId` idempotency persistence inside one atomic transaction,
 * rolling back every change on failure.
 */
export interface StatefulRoundStore {
  readonly getCounter: (
    playerId: string,
    gameRevision: string,
    normalizedStakeMicros: bigint,
  ) => Promise<number> | number;
  readonly runTransaction: <T>(
    work: (tx: StatefulRoundTransaction) => Promise<T> | T,
  ) => Promise<T>;
}

export interface TransactionalStoreSnapshot {
  readonly balances: Readonly<Record<string, string>>;
  readonly debitedRounds: Readonly<Record<string, number>>;
  readonly counters: Readonly<Record<string, number>>;
  readonly settlements: Readonly<
    Record<
      string,
      {
        readonly digest: string;
        readonly settlement: {
          readonly roundId: string;
          readonly playerId: string;
          readonly gameRevision: string;
          readonly normalizedStakeMicros: string;
          readonly replayed: boolean;
          readonly entryCounter: number;
          readonly exitCounter: number;
          readonly converted: boolean;
          readonly wagerMicros: string;
          readonly payoutMicros: string;
          readonly poolIndex: number;
          readonly ordinal: number;
          readonly round: JsonObject;
        };
      }
    >
  >;
}

/**
 * Reference serialized transactional store supporting atomic debit/payout/counter/idempotency
 * commits, full rollback on failure, and durable JSON snapshot save/restore across restarts.
 */
export class InMemoryTransactionalRoundStore implements StatefulRoundStore {
  private balances = new Map<string, bigint>();
  private debitedRounds = new Map<string, number>();
  private counters = new Map<string, number>();
  private settlements = new Map<string, StatefulRoundSettlementRecord>();
  private lockTail: Promise<void> = Promise.resolve();
  private readonly defaultBalanceMicros: bigint;
  private readonly beforeCommitHook:
    ((params: StatefulRoundCommitParams) => Promise<void> | void) | undefined;

  constructor(options?: {
    readonly defaultBalanceMicros?: bigint;
    readonly beforeCommit?: (
      params: StatefulRoundCommitParams,
    ) => Promise<void> | void;
    readonly snapshot?: TransactionalStoreSnapshot;
  }) {
    this.defaultBalanceMicros = options?.defaultBalanceMicros ?? 100_000_000n;
    this.beforeCommitHook = options?.beforeCommit;
    if (options?.snapshot !== undefined) {
      for (const [k, v] of Object.entries(options.snapshot.balances)) {
        this.balances.set(k, BigInt(v));
      }
      for (const [k, v] of Object.entries(options.snapshot.debitedRounds)) {
        this.debitedRounds.set(k, v);
      }
      for (const [k, v] of Object.entries(options.snapshot.counters)) {
        this.counters.set(k, v);
      }
      for (const [k, rec] of Object.entries(options.snapshot.settlements)) {
        this.settlements.set(k, {
          digest: rec.digest,
          settlement: {
            ...rec.settlement,
            normalizedStakeMicros: BigInt(rec.settlement.normalizedStakeMicros),
            wagerMicros: BigInt(rec.settlement.wagerMicros),
            payoutMicros: BigInt(rec.settlement.payoutMicros),
          },
        });
      }
    }
  }

  private stateKey(
    playerId: string,
    gameRevision: string,
    normalizedStakeMicros: bigint,
  ): string {
    return `${playerId}\0${gameRevision}\0${normalizedStakeMicros.toString()}`;
  }

  getBalance(playerId: string): bigint {
    return this.balances.get(playerId) ?? this.defaultBalanceMicros;
  }

  getDebitedRounds(playerId: string): number {
    return this.debitedRounds.get(playerId) ?? 0;
  }

  getCounter(
    playerId: string,
    gameRevision: string,
    normalizedStakeMicros: bigint,
  ): number {
    return (
      this.counters.get(
        this.stateKey(playerId, gameRevision, normalizedStakeMicros),
      ) ?? 0
    );
  }

  exportSnapshot(): TransactionalStoreSnapshot {
    const balances: Record<string, string> = {};
    for (const [k, v] of this.balances) balances[k] = v.toString();
    const debitedRounds: Record<string, number> = {};
    for (const [k, v] of this.debitedRounds) debitedRounds[k] = v;
    const counters: Record<string, number> = {};
    for (const [k, v] of this.counters) counters[k] = v;
    const settlements: Record<
      string,
      TransactionalStoreSnapshot["settlements"][string]
    > = {};
    for (const [k, rec] of this.settlements) {
      settlements[k] = {
        digest: rec.digest,
        settlement: {
          ...rec.settlement,
          normalizedStakeMicros:
            rec.settlement.normalizedStakeMicros.toString(),
          wagerMicros: rec.settlement.wagerMicros.toString(),
          payoutMicros: rec.settlement.payoutMicros.toString(),
        },
      };
    }
    return { balances, debitedRounds, counters, settlements };
  }

  async runTransaction<T>(
    work: (tx: StatefulRoundTransaction) => Promise<T> | T,
  ): Promise<T> {
    const prev = this.lockTail;
    let release!: () => void;
    this.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;

    // Stage copies so any error rolls back all balance, counter, and settlement writes atomically.
    const stagedBalances = new Map(this.balances);
    const stagedDebited = new Map(this.debitedRounds);
    const stagedCounters = new Map(this.counters);
    const stagedSettlements = new Map(this.settlements);

    const tx: StatefulRoundTransaction = {
      getCounter: (playerId, gameRevision, stake) =>
        stagedCounters.get(this.stateKey(playerId, gameRevision, stake)) ?? 0,
      getSettlement: (roundId) => stagedSettlements.get(roundId),
      commitRound: async (params) => {
        if (stagedSettlements.has(params.roundId)) {
          throw new StatefulHostError(
            "round_id_conflict",
            "roundId already committed in transaction",
          );
        }
        const currentBalance =
          stagedBalances.get(params.playerId) ?? this.defaultBalanceMicros;
        const nextBalance =
          currentBalance - params.wagerMicros + params.payoutMicros;
        const nextDebited = (stagedDebited.get(params.playerId) ?? 0) + 1;
        stagedBalances.set(params.playerId, nextBalance);
        stagedDebited.set(params.playerId, nextDebited);
        stagedCounters.set(
          this.stateKey(
            params.playerId,
            params.gameRevision,
            params.normalizedStakeMicros,
          ),
          params.exitCounter,
        );
        stagedSettlements.set(params.roundId, {
          digest: params.digest,
          settlement: params.settlement,
        });
        if (this.beforeCommitHook !== undefined) {
          await this.beforeCommitHook(params);
        }
      },
    };

    try {
      const result = await work(tx);
      // Single atomic commit swap.
      this.balances = stagedBalances;
      this.debitedRounds = stagedDebited;
      this.counters = stagedCounters;
      this.settlements = stagedSettlements;
      return result;
    } finally {
      release();
    }
  }
}

/**
 * Reference paid-consumer host delegating all state, wallet debit/payout,
 * and `roundId` idempotency persistence to a single atomic `StatefulRoundStore`
 * transaction — with zero post-commit in-memory shadow state.
 */
export class StatefulRoundHost {
  readonly sampler: StatefulPoolSampler;
  readonly store: StatefulRoundStore;

  constructor(archive: VerifiedRoundCounterArchive, store: StatefulRoundStore) {
    this.sampler = new StatefulPoolSampler(archive);
    this.store = store;
  }

  async getCounter(
    playerId: string,
    gameRevision: string,
    normalizedStakeMicros: bigint,
  ): Promise<number> {
    return this.store.getCounter(playerId, gameRevision, normalizedStakeMicros);
  }

  async playRound(
    request: StatefulRoundRequest,
  ): Promise<StatefulRoundSettlement> {
    if (request.normalizedStakeMicros <= 0n) {
      throw new StatefulHostError(
        "invalid_stake",
        "normalizedStakeMicros must be positive",
      );
    }
    if (request.gameRevision !== this.sampler.archive.mathHash) {
      throw new StatefulHostError(
        "stale_revision_state",
        "gameRevision does not match the verified v10 archive mathHash",
      );
    }

    const reqDigest = sha256Hex(
      `${request.playerId}\0${request.gameRevision}\0${request.normalizedStakeMicros.toString()}\0${request.expectedEntryCounter}\0${request.seed32 !== undefined ? bytesToHex(request.seed32) : ""}\0${String(request.counter ?? "")}`,
    );

    return this.store.runTransaction(async (tx) => {
      // 1. Idempotent retry under original roundId inside the transaction.
      const existing = await tx.getSettlement(request.roundId);
      if (existing !== undefined) {
        if (existing.digest !== reqDigest) {
          throw new StatefulHostError(
            "round_id_conflict",
            "roundId was already settled with different parameters",
          );
        }
        return { ...existing.settlement, replayed: true };
      }

      // 2. Reject stale counter state before drawing or debiting.
      const currentCounter = await tx.getCounter(
        request.playerId,
        request.gameRevision,
        request.normalizedStakeMicros,
      );
      if (currentCounter !== request.expectedEntryCounter) {
        throw new StatefulHostError(
          "stale_counter_state",
          `Stale counter: expected ${request.expectedEntryCounter}, current persisted counter is ${currentCounter}`,
        );
      }

      // 3. Two-stage exact sampling at currentCounter.
      const sampled =
        request.seed32 !== undefined
          ? this.sampler.sampleBySeed(
              currentCounter,
              request.seed32,
              request.counter,
            )
          : this.sampler.sampleRandom(currentCounter, request.randomBytes);

      const wager = this.sampler.archive.wager;
      const scaledNum = sampled.payout * request.normalizedStakeMicros;
      if (scaledNum % wager !== 0n) {
        throw new StatefulHostError(
          "invalid_stake",
          "Scaled payout is not an exact micro-unit integer for the selected stake",
        );
      }
      const payoutMicros = scaledNum / wager;

      const settlement: StatefulRoundSettlement = {
        roundId: request.roundId,
        playerId: request.playerId,
        gameRevision: request.gameRevision,
        normalizedStakeMicros: request.normalizedStakeMicros,
        replayed: false,
        entryCounter: sampled.entry,
        exitCounter: sampled.exit,
        converted: sampled.converted,
        wagerMicros: request.normalizedStakeMicros,
        payoutMicros,
        poolIndex: sampled.poolIndex,
        ordinal: sampled.ordinal,
        round: sampled.round,
      };

      // 4. Commit debit, payout, counter, and settlement in one atomic transaction.
      try {
        await tx.commitRound({
          roundId: request.roundId,
          digest: reqDigest,
          playerId: request.playerId,
          gameRevision: request.gameRevision,
          normalizedStakeMicros: request.normalizedStakeMicros,
          entryCounter: sampled.entry,
          exitCounter: sampled.exit,
          wagerMicros: request.normalizedStakeMicros,
          payoutMicros,
          settlement,
        });
      } catch (err) {
        if (err instanceof StatefulHostError) {
          throw err;
        }
        throw new StatefulHostError(
          "wallet_failed",
          err instanceof Error ? err.message : "Transaction commit failed",
        );
      }

      return settlement;
    });
  }
}
