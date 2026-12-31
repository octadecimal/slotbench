/** Maximum bit-length allowed for total weights, matching the math package sampler. */
export const MAX_WEIGHT_BITS = 16_384;

/** Maximum rejection-sampling attempts before failing, matching the math package sampler. */
export const MAX_DRAW_ATTEMPTS = 64;

export type RandomBytesSource = (length: number) => Uint8Array;

function bitLength(value: bigint): number {
  return value <= 0n ? 0 : value.toString(2).length;
}

function bytesToBigIntBE(bytes: Uint8Array): bigint {
  let result = 0n;
  for (let i = 0; i < bytes.length; i += 1) {
    result = (result << 8n) | BigInt(bytes[i]!);
  }
  return result;
}

interface GlobalWithCrypto {
  readonly crypto?: {
    readonly getRandomValues?: (array: Uint8Array) => Uint8Array;
  };
}

function secureRandomBytes(length: number): Uint8Array {
  const cryptoObj = (globalThis as GlobalWithCrypto).crypto;
  if (
    cryptoObj === undefined ||
    typeof cryptoObj.getRandomValues !== "function"
  ) {
    throw new Error(
      "Secure random numbers are unavailable: crypto.getRandomValues is missing.",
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
 * Draws an unbiased integer in `[0, bound)` using bit-masked rejection sampling on whole
 * BigInt values. Uses the exact same byte consumption and mask as `@emotiona/consumer`'s
 * `boundedRejectionSample`.
 */
export function drawUnbiasedIndex(
  bound: bigint,
  randomBytes: RandomBytesSource = secureRandomBytes,
): bigint {
  if (bound <= 0n || bitLength(bound) > MAX_WEIGHT_BITS) {
    throw new RangeError(
      `Sampling bound must be positive and at most ${MAX_WEIGHT_BITS} bits.`,
    );
  }
  const bits = bitLength(bound - 1n);
  if (bits === 0) return 0n;
  const byteCount = Math.ceil(bits / 8);
  const topBitRemainder = bits % 8;
  const mask =
    topBitRemainder === 0 ? 0xff : 0xff >>> ((8 - topBitRemainder) % 8);
  const buffer = new Uint8Array(byteCount);

  for (let attempt = 0; attempt < MAX_DRAW_ATTEMPTS; attempt += 1) {
    const provided = randomBytes(byteCount);
    if (!(provided instanceof Uint8Array) || provided.length !== byteCount) {
      throw new Error(
        `Random bytes provider must return a Uint8Array of length ${byteCount}.`,
      );
    }
    buffer.set(provided);
    buffer[0] = buffer[0]! & mask;
    const candidate = bytesToBigIntBE(buffer);
    if (candidate < bound) return candidate;
  }
  throw new Error(
    `Sampling rejection limit (${MAX_DRAW_ATTEMPTS} attempts) exceeded.`,
  );
}

export interface WeightedSampler {
  readonly totalWeight: bigint;
  readonly weights: readonly bigint[];
  /** Returns the index for an exact draw value `0n <= draw < totalWeight`. */
  readonly indexAt: (draw: bigint) => number;
  /** Draws one index by weight using unbiased bit-masked rejection sampling. */
  readonly pickIndex: (randomBytes?: RandomBytesSource) => number;
}

/**
 * Builds an exact whole-number weighted sampler from positive integer weights.
 * Binary-searches the cumulative table with zero floating-point arithmetic.
 */
export function createWeightedSampler(
  rawWeights: readonly (bigint | string)[],
): WeightedSampler {
  if (rawWeights.length === 0) {
    throw new RangeError("Weighted sampler requires at least one weight.");
  }
  const weights: bigint[] = [];
  const cumulative: bigint[] = [];
  let running = 0n;
  for (let i = 0; i < rawWeights.length; i += 1) {
    const item = rawWeights[i]!;
    if (typeof item === "string" && !/^[1-9][0-9]*$/.test(item)) {
      throw new RangeError(`Weight ${i} must be a positive whole number.`);
    }
    const weight = typeof item === "bigint" ? item : BigInt(item);
    if (weight <= 0n) {
      throw new RangeError(`Weight ${i} must be positive.`);
    }
    running += weight;
    if (bitLength(running) > MAX_WEIGHT_BITS) {
      throw new RangeError(`Total weight exceeds ${MAX_WEIGHT_BITS} bits.`);
    }
    weights.push(weight);
    cumulative.push(running);
  }
  const totalWeight = running;

  const indexAt = (draw: bigint): number => {
    if (draw < 0n || draw >= totalWeight) {
      throw new RangeError(
        `Draw must satisfy 0 <= draw < ${totalWeight.toString()}.`,
      );
    }
    let lo = 0;
    let hi = cumulative.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (cumulative[mid]! <= draw) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };

  return {
    totalWeight,
    weights,
    indexAt,
    pickIndex(randomBytes) {
      return indexAt(drawUnbiasedIndex(totalWeight, randomBytes));
    },
  };
}
