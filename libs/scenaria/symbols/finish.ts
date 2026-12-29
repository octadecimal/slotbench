import type { Dimensions, Region } from '../contracts/index.ts';
import {
  DEFAULT_FINISH_LIMITS,
  SYMBOL_SETTINGS_VERSION,
  type FinishLimits,
  type SymbolFinishMode,
} from './settings.ts';

export interface SceneMeasurements {
  readonly bright: number;
  readonly spread: number;
  readonly sat: number;
  readonly light: readonly [number, number, number];
  readonly side: 'left' | 'right';
  readonly sideBy: number;
}

export interface SetMeasurements {
  readonly bright: number;
  readonly spread: number;
  readonly sat: number;
}

export interface MatchedFinishFactors {
  readonly saturation: number;
  readonly contrast: number;
  readonly gain: number;
  readonly sideAmount: number;
  readonly side: 'left' | 'right';
  readonly tint: readonly [number, number, number];
}

export interface MatchedFinishRecord {
  readonly settingsVersion: string;
  readonly mode: 'matched';
  readonly limits: FinishLimits;
  readonly scene: SceneMeasurements;
  readonly set: SetMeasurements;
  readonly factors: MatchedFinishFactors;
  readonly limitsReached: readonly string[];
}

export interface NoneFinishRecord {
  readonly settingsVersion: string;
  readonly mode: 'none';
}

export type SymbolFinishRecord = MatchedFinishRecord | NoneFinishRecord;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function pixelStats(r: number, g: number, b: number) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max > 0 ? (max - min) / max : 0;
  return { bright: max, sat };
}

function inside(x: number, y: number, rect: Region): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

/**
 * Measure brightness, spread, saturation, brightest-tenth light color, and
 * left/right side brightness difference on the concept outside the reel opening.
 */
export function measureScene(
  rgba: Uint8Array,
  dimensions: Dimensions,
  opening: Region,
  limits: FinishLimits = DEFAULT_FINISH_LIMITS,
): SceneMeasurements {
  const { width, height } = dimensions;
  if (rgba.length !== width * height * 4) {
    throw new RangeError('Expected RGBA image matching scene dimensions');
  }
  const step = limits.sceneSampleStep;
  const samples: { r: number; g: number; b: number; bright: number; sat: number; isLeft: boolean }[] = [];
  const halfX = width / 2;

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (inside(x, y, opening)) continue;
      const i = (y * width + x) * 4;
      const r = rgba[i]!;
      const g = rgba[i + 1]!;
      const b = rgba[i + 2]!;
      const { bright, sat } = pixelStats(r, g, b);
      samples.push({ r, g, b, bright, sat, isLeft: x < halfX });
    }
  }

  if (samples.length === 0) {
    return { bright: 0, spread: 0, sat: 0, light: [1, 1, 1], side: 'left', sideBy: 0 };
  }

  let sumBright = 0;
  let sumSat = 0;
  let leftSum = 0;
  let leftCount = 0;
  let rightSum = 0;
  let rightCount = 0;

  for (const s of samples) {
    sumBright += s.bright;
    sumSat += s.sat;
    if (s.isLeft) {
      leftSum += s.bright;
      leftCount++;
    } else {
      rightSum += s.bright;
      rightCount++;
    }
  }

  const meanBright = sumBright / samples.length;
  const meanSat = sumSat / samples.length;
  let varianceSum = 0;
  for (const s of samples) {
    const diff = s.bright - meanBright;
    varianceSum += diff * diff;
  }
  const spread = Math.sqrt(varianceSum / samples.length);

  const leftMean = leftCount > 0 ? leftSum / leftCount : meanBright;
  const rightMean = rightCount > 0 ? rightSum / rightCount : meanBright;
  const side: 'left' | 'right' = leftMean >= rightMean ? 'left' : 'right';
  const sideBy = Math.abs(leftMean - rightMean);

  // Mean color of the brightest tenth of sampled pixels, divided by its largest channel.
  const sorted = [...samples].sort((a, b) => b.bright - a.bright);
  const topCount = Math.max(1, Math.floor(samples.length * 0.1));
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < topCount; i++) {
    const s = sorted[i]!;
    sumR += s.r;
    sumG += s.g;
    sumB += s.b;
  }
  const meanR = sumR / topCount;
  const meanG = sumG / topCount;
  const meanB = sumB / topCount;
  const maxChannel = Math.max(meanR, meanG, meanB);
  const light: readonly [number, number, number] = maxChannel > 0
    ? [meanR / maxChannel, meanG / maxChannel, meanB / maxChannel]
    : [1, 1, 1];

  return { bright: meanBright, spread, sat: meanSat, light, side, sideBy };
}

/**
 * Measure mean brightness, spread, and mean saturation across all symbols of a
 * sheet or board together where alpha > alphaThreshold.
 */
export function measureSymbolSet(
  pieces: readonly { rgba: Uint8Array; dimensions: Dimensions }[],
  limits: FinishLimits = DEFAULT_FINISH_LIMITS,
): SetMeasurements {
  const step = limits.setSampleStep;
  const threshold = limits.alphaThreshold;
  const samples: { bright: number; sat: number }[] = [];

  for (const piece of pieces) {
    const { rgba, dimensions } = piece;
    if (rgba.length !== dimensions.width * dimensions.height * 4) {
      throw new RangeError('Expected RGBA image matching symbol dimensions');
    }
    const pixelCount = dimensions.width * dimensions.height;
    for (let p = 0; p < pixelCount; p += step) {
      const i = p * 4;
      if (rgba[i + 3]! <= threshold) continue;
      samples.push(pixelStats(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!));
    }
  }

  // Fallback to all opaque pixels if subsampling yielded none on a tiny sprite.
  if (samples.length === 0) {
    for (const piece of pieces) {
      const { rgba } = piece;
      for (let i = 0; i < rgba.length; i += 4) {
        if (rgba[i + 3]! <= threshold) continue;
        samples.push(pixelStats(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!));
      }
    }
  }

  if (samples.length === 0) {
    return { bright: 0, spread: 0, sat: 0 };
  }

  let sumBright = 0;
  let sumSat = 0;
  for (const s of samples) {
    sumBright += s.bright;
    sumSat += s.sat;
  }
  const bright = sumBright / samples.length;
  const sat = sumSat / samples.length;

  let varianceSum = 0;
  for (const s of samples) {
    const diff = s.bright - bright;
    varianceSum += diff * diff;
  }
  const spread = Math.sqrt(varianceSum / samples.length);

  return { bright, spread, sat };
}

function clampFactor(
  raw: number,
  bounds: readonly [number, number],
  name: string,
  limitsReached: string[],
): number {
  if (raw <= bounds[0]) {
    if (raw < bounds[0]) limitsReached.push(`${name}.min`);
    return bounds[0];
  }
  if (raw >= bounds[1]) {
    if (raw > bounds[1]) limitsReached.push(`${name}.max`);
    return bounds[1];
  }
  return raw;
}

export function computeMatchedFinish(
  scene: SceneMeasurements,
  set: SetMeasurements,
  limits: FinishLimits = DEFAULT_FINISH_LIMITS,
  settingsVersion = SYMBOL_SETTINGS_VERSION,
): MatchedFinishRecord {
  const limitsReached: string[] = [];
  const rawSat = set.sat > 0 ? scene.sat / set.sat : 1;
  const rawContrast = set.spread > 0 ? scene.spread / set.spread : 1;
  const rawGain = set.bright > 0 ? Math.max(scene.bright, limits.gainSceneFloor) / set.bright : 1;

  const saturation = clampFactor(rawSat, limits.saturation, 'saturation', limitsReached);
  const contrast = clampFactor(rawContrast, limits.contrast, 'contrast', limitsReached);
  const gain = clampFactor(rawGain, limits.gain, 'gain', limitsReached);

  const sideAmount = scene.sideBy > limits.sideLightThreshold ? limits.sideLightAmount : 0;
  const tint: readonly [number, number, number] = [
    1 + (scene.light[0] - 1) * limits.tintStrength,
    1 + (scene.light[1] - 1) * limits.tintStrength,
    1 + (scene.light[2] - 1) * limits.tintStrength,
  ];

  return {
    settingsVersion,
    mode: 'matched',
    limits,
    scene,
    set,
    factors: {
      saturation,
      contrast,
      gain,
      sideAmount,
      side: scene.side,
      tint,
    },
    limitsReached,
  };
}

/**
 * Apply a precomputed finish record to a symbol's RGBA buffer.
 * Order: saturation, contrast, gain and side, tint; then clamp to 0..255.
 */
export function applySymbolFinish(
  rgba: Uint8Array,
  dimensions: Dimensions,
  record: SymbolFinishRecord | { mode: SymbolFinishMode },
): Uint8Array {
  const { width, height } = dimensions;
  if (rgba.length !== width * height * 4) {
    throw new RangeError('Expected RGBA image matching symbol dimensions');
  }
  if (record.mode === 'none' || !('factors' in record)) {
    return new Uint8Array(rgba);
  }
  const { set, factors } = record;
  const { saturation, contrast, gain, sideAmount, side, tint } = factors;
  const out = new Uint8Array(rgba.length);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const a = rgba[i + 3]!;
      out[i + 3] = a;
      if (a === 0) {
        out[i] = rgba[i]!;
        out[i + 1] = rgba[i + 1]!;
        out[i + 2] = rgba[i + 2]!;
        continue;
      }

      let r = rgba[i]!;
      let g = rgba[i + 1]!;
      let b = rgba[i + 2]!;

      // 1. Saturation: each channel moves toward or away from the pixel's own mean.
      const mean = (r + g + b) / 3;
      r = mean + (r - mean) * saturation;
      g = mean + (g - mean) * saturation;
      b = mean + (b - mean) * saturation;

      // 2. Contrast: each channel moves toward or away from the set's mean brightness.
      r = set.bright + (r - set.bright) * contrast;
      g = set.bright + (g - set.bright) * contrast;
      b = set.bright + (b - set.bright) * contrast;

      // 3. Gain and 4. Side light.
      let sideMult = 1;
      if (sideAmount > 0 && width > 1) {
        const t = x / (width - 1);
        sideMult = side === 'left'
          ? (1 + sideAmount) - 2 * sideAmount * t
          : (1 - sideAmount) + 2 * sideAmount * t;
      }
      const gSide = gain * sideMult;
      r *= gSide;
      g *= gSide;
      b *= gSide;

      // 5. Tint.
      r *= tint[0];
      g *= tint[1];
      b *= tint[2];

      out[i] = Math.round(clamp(r, 0, 255));
      out[i + 1] = Math.round(clamp(g, 0, 255));
      out[i + 2] = Math.round(clamp(b, 0, 255));
    }
  }
  return out;
}
