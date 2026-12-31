import {
  clampFramesSize,
  FRAMES_COUNT_MAX,
  FRAMES_COUNT_MIN,
  FRAMES_DEFAULTS,
  framesColumnsForCount,
  pickSourceFrameIndices,
  type FramesKind,
  type FramesSourceMeta,
} from "@slotbench/animatica-document";
import {
  DEFAULT_COIN_EDGE_COLOR,
  DELIVERY_WEBP_OPTIONS,
  extractBrightnessAlpha,
  packCoinFramesIntoSheet,
  packFrameSheet,
  type CoinEdgeColor,
  type PixelPicture,
} from "@slotbench/pictures";
import sharp from "sharp";

/**
 * Failure limits for generated frames pictures, calibrated with
 * `C:\code\animatica-trial\evidence\effects\` (read-only):
 * - Good coin cutout (`coin-mask-12-0.png`): 43.11% visible pixels, 0.00% edge touches (0 / 3068).
 * - Failed burst take 1 (`explosion-10-*.png`, static candle flame): 14.54% visible, 0.0242 mean neighbor diff (6 frames).
 * - Burst take 2 (`explosion-2-10-*.png`, radial explosion): 76.31% visible, 0.1389 mean neighbor diff (6 frames).
 */
export const FRAMES_FAILURE_LIMITS = {
  /** Minimum share of pixels with alpha >= 24; below this, nothing visible came out. */
  minVisiblePixelFraction: 0.005,
  /** Maximum share of 1-px perimeter pixels with alpha >= 24 for a turning object; above this, it touches the edge. */
  maxTurnEdgeVisibleFraction: 0.01,
  /** Minimum mean normalized brightness-alpha difference between neighboring frames of a 6-frame burst sample; below this, it hardly moved. */
  minBurstNeighborDiff: 0.05,
  /** Max bright perimeter share. The trial reached 39.0%, and the first real run reached 7.9%. */
  maxBurstEdgeVisibleFraction: 0.01,
  burstEdgeAlphaThreshold: 64,
  /** Min growth in radius. Measured first/peak radii (half-width = 1): trial 1.00/1.00, first real run 0.82/0.95. */
  minBurstRadiusGrowth: 1.3,
  burstRadiusLightFraction: 0.9,
  minBurstFrameLightFraction: 0.02,
  /** Alpha cutoff (of 255) that counts a pixel as visible. */
  visibleAlphaThreshold: 24,
} as const;

/** Fraction of width/height at each outer border of a burst frame over which alpha fades to 0. */
export const BURST_EDGE_FADE_FRACTION = 0.08;
/** Normalized time at which a burst begins easing out (last third). */
export const BURST_FADE_START_FRACTION = 2 / 3;
/** Small rest opacity factor reached at the final burst frame so it fades softly rather than cutting off. */
export const BURST_END_REST_OPACITY = 0.12;
/** Brightness floor for extracting burst alpha from black backdrop (matches `@slotbench/pictures`). */
export const BURST_BRIGHTNESS_FLOOR = 12;

/**
 * In `@slotbench/pictures` (`renderCoinFrame`), the coin radius is `doubleSide * 0.439`,
 * so the visible diameter is `2 * 0.439 = 0.878` of `side`.
 */
const TURN_DIAMETER_RATIO = 0.878;

function smoothstep(t: number): number {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
}

export interface TurnQualityResult {
  readonly ok: boolean;
  readonly code?: "nothing-visible" | "touches-edge";
  readonly reason?: string;
  readonly visibleFraction: number;
  readonly edgeVisibleFraction: number;
}

/** Measures visible coverage and border clipping on a turning object's transparent cutout. */
export function checkTurnSourceQuality(
  source: PixelPicture,
): TurnQualityResult {
  const { width, height, data } = source;
  const total = width * height;
  if (total <= 0) {
    return {
      ok: false,
      code: "nothing-visible",
      reason: "Nothing visible came out.",
      visibleFraction: 0,
      edgeVisibleFraction: 0,
    };
  }
  const threshold = FRAMES_FAILURE_LIMITS.visibleAlphaThreshold;
  let visible = 0;
  let edgeVisible = 0;
  let edgeTotal = 0;
  for (let y = 0; y < height; y += 1) {
    const onYEdge = y === 0 || y === height - 1;
    for (let x = 0; x < width; x += 1) {
      const a = data[(y * width + x) * 4 + 3] ?? 0;
      const isVis = a >= threshold;
      if (isVis) visible += 1;
      if (onYEdge || x === 0 || x === width - 1) {
        edgeTotal += 1;
        if (isVis) edgeVisible += 1;
      }
    }
  }
  const visibleFraction = visible / total;
  const edgeVisibleFraction = edgeTotal > 0 ? edgeVisible / edgeTotal : 0;

  if (visibleFraction < FRAMES_FAILURE_LIMITS.minVisiblePixelFraction) {
    return {
      ok: false,
      code: "nothing-visible",
      reason: "Nothing visible came out.",
      visibleFraction,
      edgeVisibleFraction,
    };
  }
  if (edgeVisibleFraction > FRAMES_FAILURE_LIMITS.maxTurnEdgeVisibleFraction) {
    return {
      ok: false,
      code: "touches-edge",
      reason: "It was cut off at the edge.",
      visibleFraction,
      edgeVisibleFraction,
    };
  }
  return { ok: true, visibleFraction, edgeVisibleFraction };
}

export interface BurstQualityResult {
  readonly ok: boolean;
  readonly code?:
    "nothing-visible" | "touches-edge" | "hardly-differs" | "did-not-spread";
  readonly reason?: string;
  readonly maxVisibleFraction: number;
  readonly meanNeighborDiff: number;
}

function measureBurstFrame({ width, height, data }: PixelPicture) {
  const centerX = (width - 1) / 2;
  const centerY = (height - 1) / 2;
  const alphaByDistance = new Map<number, number>();
  let light = 0;
  let visible = 0;
  let edgeVisible = 0;
  const edgePixels =
    width * height - Math.max(0, width - 2) * Math.max(0, height - 2);
  for (let y = 0; y < height; y += 1) {
    const dySquared = (y - centerY) ** 2;
    const onRowEdge = y === 0 || y === height - 1;
    for (let x = 0; x < width; x += 1) {
      const alpha = data[(y * width + x) * 4 + 3] ?? 0;
      if (alpha === 0) continue;
      light += alpha;
      if (alpha >= FRAMES_FAILURE_LIMITS.visibleAlphaThreshold) visible += 1;
      if (
        alpha >= FRAMES_FAILURE_LIMITS.burstEdgeAlphaThreshold &&
        (onRowEdge || x === 0 || x === width - 1)
      ) {
        edgeVisible += 1;
      }
      const distance = (x - centerX) ** 2 + dySquared;
      alphaByDistance.set(
        distance,
        (alphaByDistance.get(distance) ?? 0) + alpha,
      );
    }
  }
  let cumulativeLight = 0;
  let radius = 0;
  const targetLight = light * FRAMES_FAILURE_LIMITS.burstRadiusLightFraction;
  for (const [distance, alpha] of [...alphaByDistance].sort(
    ([a], [b]) => a - b,
  )) {
    cumulativeLight += alpha;
    if (cumulativeLight >= targetLight) {
      radius = Math.sqrt(distance);
      break;
    }
  }
  return {
    light,
    radius,
    visibleFraction: visible / (width * height),
    edgeFraction: edgeVisible / edgePixels,
  };
}

/**
 * Checks each kept frame before edge fade. The separate motion check compares
 * the faded playback sample at the default 6 frames.
 */
export function checkBurstSourceQuality(
  rawFrames: readonly PixelPicture[],
  brightnessFloor = BURST_BRIGHTNESS_FLOOR,
): BurstQualityResult {
  if (rawFrames.length === 0) {
    return {
      ok: false,
      code: "nothing-visible",
      reason: "Nothing visible came out.",
      maxVisibleFraction: 0,
      meanNeighborDiff: 0,
    };
  }
  const sampleCount = Math.min(FRAMES_DEFAULTS.burst.count, rawFrames.length);
  const indices = new Set(
    pickSourceFrameIndices(rawFrames.length, sampleCount),
  );
  const sampled: PixelPicture[] = [];
  let maxVisibleFraction = 0;
  let maxEdgeFraction = 0;
  let peakLight = 0;
  const frames = rawFrames.map((raw, index) => {
    const frame = {
      width: raw.width,
      height: raw.height,
      data: extractBrightnessAlpha(raw.data, raw, brightnessFloor),
    };
    const measured = measureBurstFrame(frame);
    maxVisibleFraction = Math.max(maxVisibleFraction, measured.visibleFraction);
    maxEdgeFraction = Math.max(maxEdgeFraction, measured.edgeFraction);
    peakLight = Math.max(peakLight, measured.light);
    if (indices.has(index)) sampled.push(applyBurstEdgeFade(frame));
    return measured;
  });

  let diffSum = 0;
  let pairCount = 0;
  for (let i = 1; i < sampled.length; i += 1) {
    const prev = sampled[i - 1];
    const curr = sampled[i];
    if (!prev || !curr) continue;
    const total = curr.width * curr.height;
    let absDiff = 0;
    for (let p = 3; p < curr.data.length; p += 4) {
      absDiff += Math.abs((curr.data[p] ?? 0) - (prev.data[p] ?? 0));
    }
    diffSum += total > 0 ? absDiff / (total * 255) : 0;
    pairCount += 1;
  }
  const meanNeighborDiff = pairCount > 0 ? diffSum / pairCount : 0;

  if (maxVisibleFraction < FRAMES_FAILURE_LIMITS.minVisiblePixelFraction) {
    return {
      ok: false,
      code: "nothing-visible",
      reason: "Nothing visible came out.",
      maxVisibleFraction,
      meanNeighborDiff,
    };
  }
  if (maxEdgeFraction > FRAMES_FAILURE_LIMITS.maxBurstEdgeVisibleFraction) {
    return {
      ok: false,
      code: "touches-edge",
      reason: "It was cut off at the edge.",
      maxVisibleFraction,
      meanNeighborDiff,
    };
  }
  if (meanNeighborDiff < FRAMES_FAILURE_LIMITS.minBurstNeighborDiff) {
    return {
      ok: false,
      code: "hardly-differs",
      reason: "It hardly moved.",
      maxVisibleFraction,
      meanNeighborDiff,
    };
  }
  const visible = frames.filter(
    ({ light }) =>
      light >= peakLight * FRAMES_FAILURE_LIMITS.minBurstFrameLightFraction,
  );
  const firstRadius = visible[0]?.radius ?? 0;
  const largestRadius = Math.max(...visible.map(({ radius }) => radius));
  if (
    largestRadius === 0 ||
    largestRadius < firstRadius * FRAMES_FAILURE_LIMITS.minBurstRadiusGrowth
  ) {
    return {
      ok: false,
      code: "did-not-spread",
      reason: "It didn’t spread out.",
      maxVisibleFraction,
      meanNeighborDiff,
    };
  }
  return { ok: true, maxVisibleFraction, meanNeighborDiff };
}

/**
 * Fades opacity smoothly to 0 across the outer 8% of each side of a burst frame
 * so no spark ever terminates in a hard straight line at the picture boundary.
 */
export function applyBurstEdgeFade(frame: PixelPicture): PixelPicture {
  const { width, height, data } = frame;
  const out = new Uint8Array(data);
  const mx = width * BURST_EDGE_FADE_FRACTION;
  const my = height * BURST_EDGE_FADE_FRACTION;
  for (let y = 0; y < height; y += 1) {
    const dy = Math.min(y, height - 1 - y);
    const fy = my > 0 && dy < my ? smoothstep(dy / my) : 1;
    for (let x = 0; x < width; x += 1) {
      const dx = Math.min(x, width - 1 - x);
      const fx = mx > 0 && dx < mx ? smoothstep(dx / mx) : 1;
      const factor = fx * fy;
      if (factor < 1) {
        const idx = (y * width + x) * 4;
        const a = Math.round((out[idx + 3] ?? 0) * factor);
        out[idx + 3] = a;
        if (a === 0) {
          out[idx] = 0;
          out[idx + 1] = 0;
          out[idx + 2] = 0;
        }
      }
    }
  }
  return { width, height, data: out };
}

/** Opacity multiplier for burst frame `index` of `count`: 1 until 2/3, then eases smoothly to 0.12. */
export function burstFrameOpacityFactor(index: number, count: number): number {
  if (count <= 1) return 1;
  const u = index / (count - 1);
  if (u <= BURST_FADE_START_FRACTION) return 1;
  const p = (u - BURST_FADE_START_FRACTION) / (1 - BURST_FADE_START_FRACTION);
  return 1 - (1 - BURST_END_REST_OPACITY) * smoothstep(p);
}

/** Applies last-third opacity ease-out to one burst frame. */
export function applyBurstLastThirdFade(
  frame: PixelPicture,
  index: number,
  count: number,
): PixelPicture {
  const factor = burstFrameOpacityFactor(index, count);
  if (factor >= 1) return frame;
  const out = new Uint8Array(frame.data);
  for (let i = 0; i < out.length; i += 4) {
    const a = Math.round((out[i + 3] ?? 0) * factor);
    out[i + 3] = a;
    if (a === 0) {
      out[i] = 0;
      out[i + 1] = 0;
      out[i + 2] = 0;
    }
  }
  return { width: frame.width, height: frame.height, data: out };
}

function visibleBoundsOf(
  frames: readonly PixelPicture[],
  alphaMin: number,
):
  | {
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
    }
  | undefined {
  const first = frames[0];
  if (!first) return undefined;
  let minX = first.width;
  let minY = first.height;
  let maxX = -1;
  let maxY = -1;
  for (const frame of frames) {
    for (let y = 0; y < frame.height; y += 1) {
      for (let x = 0; x < frame.width; x += 1) {
        if ((frame.data[(y * frame.width + x) * 4 + 3] ?? 0) >= alphaMin) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
  }
  if (maxX < minX || maxY < minY) return undefined;
  return {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };
}

export async function decodePngToPixels(
  pngBytes: Uint8Array,
): Promise<PixelPicture> {
  const decoded = await sharp(Buffer.from(pngBytes), { failOn: "error" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    width: decoded.info.width,
    height: decoded.info.height,
    data: new Uint8Array(
      decoded.data.buffer,
      decoded.data.byteOffset,
      decoded.data.byteLength,
    ),
  };
}

export async function encodeRgbaToPng(picture: PixelPicture): Promise<Buffer> {
  return sharp(Buffer.from(picture.data), {
    raw: { width: picture.width, height: picture.height, channels: 4 },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

export async function encodeRgbaToWebp(picture: PixelPicture): Promise<Buffer> {
  return sharp(Buffer.from(picture.data), {
    raw: { width: picture.width, height: picture.height, channels: 4 },
  })
    .webp(DELIVERY_WEBP_OPTIONS)
    .toBuffer();
}

/**
 * Packs all kept full-size burst frames into a single lossless PNG source grid
 * alongside its dimensions and maximum visible side.
 */
export async function packBurstSource(
  rawFrames: readonly PixelPicture[],
  brightnessFloor = BURST_BRIGHTNESS_FLOOR,
): Promise<{
  readonly sourcePng: Buffer;
  readonly sourceMeta: Omit<FramesSourceMeta, "file">;
}> {
  const first = rawFrames[0];
  if (!first) {
    throw new Error("Burst source requires at least one frame.");
  }
  const frames = rawFrames.length;
  const columns = Math.ceil(Math.sqrt(frames));
  const rows = Math.ceil(frames / columns);
  const frameWidth = first.width;
  const frameHeight = first.height;
  const atlasWidth = columns * frameWidth;
  const atlasHeight = rows * frameHeight;
  const atlas = new Uint8Array(atlasWidth * atlasHeight * 4);

  const extracted: PixelPicture[] = [];
  for (let i = 0; i < frames; i += 1) {
    const f = rawFrames[i];
    if (!f) continue;
    if (f.width !== frameWidth || f.height !== frameHeight) {
      throw new Error("All burst source frames must share one size.");
    }
    const col = i % columns;
    const row = Math.floor(i / columns);
    const dstX = col * frameWidth;
    const dstY = row * frameHeight;
    const stride = frameWidth * 4;
    for (let y = 0; y < frameHeight; y += 1) {
      const srcOff = y * stride;
      const dstOff = ((dstY + y) * atlasWidth + dstX) * 4;
      atlas.set(f.data.subarray(srcOff, srcOff + stride), dstOff);
    }
    extracted.push(
      applyBurstEdgeFade({
        width: frameWidth,
        height: frameHeight,
        data: extractBrightnessAlpha(
          f.data,
          { width: frameWidth, height: frameHeight },
          brightnessFloor,
        ),
      }),
    );
  }

  const bounds = visibleBoundsOf(extracted, 1);
  const maxVisibleSide = bounds
    ? Math.max(bounds.width, bounds.height)
    : Math.max(frameWidth, frameHeight);
  const sourcePng = await encodeRgbaToPng({
    width: atlasWidth,
    height: atlasHeight,
    data: atlas,
  });
  return {
    sourcePng,
    sourceMeta: {
      frames,
      columns,
      frameWidth,
      frameHeight,
      maxVisibleSide,
    },
  };
}

/** Measures and packages a transparent turning cutout PNG as a frames source. */
export async function packTurnSource(cutout: PixelPicture): Promise<{
  readonly sourcePng: Buffer;
  readonly sourceMeta: Omit<FramesSourceMeta, "file">;
}> {
  const bounds = visibleBoundsOf([cutout], 32);
  if (!bounds) {
    throw new Error("Turn cutout has no visible pixels.");
  }
  const sourcePng = await encodeRgbaToPng(cutout);
  return {
    sourcePng,
    sourceMeta: {
      frames: 1,
      columns: 1,
      frameWidth: cutout.width,
      frameHeight: cutout.height,
      maxVisibleSide: Math.max(bounds.width, bounds.height),
    },
  };
}

export async function unpackBurstSourcePng(
  sourcePng: Uint8Array,
  sourceMeta: Omit<FramesSourceMeta, "file">,
): Promise<readonly PixelPicture[]> {
  const atlas = await decodePngToPixels(sourcePng);
  const expectedWidth = sourceMeta.frameWidth * sourceMeta.columns;
  const expectedRows = Math.ceil(sourceMeta.frames / sourceMeta.columns);
  const expectedHeight = sourceMeta.frameHeight * expectedRows;
  if (atlas.width !== expectedWidth || atlas.height !== expectedHeight) {
    throw new Error("Burst source dimensions do not match its record.");
  }
  const out: PixelPicture[] = [];
  const stride = sourceMeta.frameWidth * 4;
  for (let i = 0; i < sourceMeta.frames; i += 1) {
    const col = i % sourceMeta.columns;
    const row = Math.floor(i / sourceMeta.columns);
    const srcX = col * sourceMeta.frameWidth;
    const srcY = row * sourceMeta.frameHeight;
    const buf = new Uint8Array(
      sourceMeta.frameWidth * sourceMeta.frameHeight * 4,
    );
    for (let y = 0; y < sourceMeta.frameHeight; y += 1) {
      const srcOff = ((srcY + y) * atlas.width + srcX) * 4;
      buf.set(atlas.data.subarray(srcOff, srcOff + stride), y * stride);
    }
    out.push({
      width: sourceMeta.frameWidth,
      height: sourceMeta.frameHeight,
      data: buf,
    });
  }
  return out;
}

export interface BuiltFramesSheet {
  readonly kind: FramesKind;
  readonly count: number;
  readonly columns: number;
  readonly rows: number;
  readonly fps: number;
  readonly repeat: boolean;
  readonly effectiveSize: number;
  readonly width: number;
  readonly height: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly storedPng: Buffer;
  readonly deliveryWebp: Buffer;
}

/**
 * Deterministically builds a frames sheet (stored lossless PNG + delivery WebP)
 * straight from its saved source PNG, for any count in [4, 12] and size in [32, 320].
 * Calling with the same (kind, sourcePng, sourceMeta, count, size) always yields
 * identical stored PNG and WebP bytes, byte for byte.
 */
export async function buildSheetFromSource(params: {
  readonly kind: FramesKind;
  readonly sourcePng: Uint8Array;
  readonly sourceMeta: Omit<FramesSourceMeta, "file">;
  readonly count: number;
  readonly size: number;
  readonly fps: number;
  readonly edgeColor?: CoinEdgeColor;
  readonly brightnessFloor?: number;
  readonly signal?: AbortSignal;
}): Promise<BuiltFramesSheet> {
  const count = Math.max(
    FRAMES_COUNT_MIN,
    Math.min(FRAMES_COUNT_MAX, Math.round(params.count)),
  );
  const effectiveSize = clampFramesSize(
    params.size,
    params.sourceMeta.maxVisibleSide,
  );
  const columns = framesColumnsForCount(count);

  if (params.kind === "turn") {
    const sourcePixels = await decodePngToPixels(params.sourcePng);
    const side = Math.min(
      512,
      Math.max(16, Math.round(effectiveSize / TURN_DIAMETER_RATIO)),
    );
    const packed = await packCoinFramesIntoSheet(
      sourcePixels,
      "source",
      "source",
      {
        count,
        columns,
        fps: params.fps,
        repeat: true,
        side,
        edgeColor: params.edgeColor ?? DEFAULT_COIN_EDGE_COLOR,
      },
      params.signal,
    );
    const sheetPic: PixelPicture = {
      width: packed.width,
      height: packed.height,
      data: packed.rgba,
    };
    const [storedPng, deliveryWebp] = await Promise.all([
      encodeRgbaToPng(sheetPic),
      encodeRgbaToWebp(sheetPic),
    ]);
    return {
      kind: "turn",
      count: packed.count,
      columns: packed.columns,
      rows: packed.rows,
      fps: params.fps,
      repeat: true,
      effectiveSize,
      width: packed.width,
      height: packed.height,
      cellWidth: packed.cellSize.width,
      cellHeight: packed.cellSize.height,
      storedPng,
      deliveryWebp,
    };
  }

  // Burst: unpack kept source frames, pick purely by count, extract brightness + outer 8% edge fade,
  // crop to common union bounds, scale longest visible side to effectiveSize, ease out last third, pack!
  const allFrames = await unpackBurstSourcePng(
    params.sourcePng,
    params.sourceMeta,
  );
  const indices = pickSourceFrameIndices(allFrames.length, count);
  const floor = params.brightnessFloor ?? BURST_BRIGHTNESS_FLOOR;

  const extracted: PixelPicture[] = [];
  for (const idx of indices) {
    params.signal?.throwIfAborted();
    const raw = allFrames[idx];
    if (!raw) continue;
    const rgba = extractBrightnessAlpha(
      raw.data,
      { width: raw.width, height: raw.height },
      floor,
    );
    extracted.push(
      applyBurstEdgeFade({
        width: raw.width,
        height: raw.height,
        data: rgba,
      }),
    );
  }

  const union = visibleBoundsOf(extracted, 1);
  if (!union) {
    throw new Error("Burst frames contain no visible pixels.");
  }

  const longest = Math.max(union.width, union.height);
  const scale = effectiveSize / longest;
  const targetW = Math.max(1, Math.round(union.width * scale));
  const targetH = Math.max(1, Math.round(union.height * scale));

  const scaledFrames: PixelPicture[] = [];
  for (let i = 0; i < extracted.length; i += 1) {
    params.signal?.throwIfAborted();
    const frame = extracted[i];
    if (!frame) continue;
    const cropped = new Uint8Array(union.width * union.height * 4);
    const cropStride = union.width * 4;
    for (let y = 0; y < union.height; y += 1) {
      const srcOff = ((union.y + y) * frame.width + union.x) * 4;
      cropped.set(
        frame.data.subarray(srcOff, srcOff + cropStride),
        y * cropStride,
      );
    }
    let resizedPic: PixelPicture;
    if (targetW === union.width && targetH === union.height) {
      resizedPic = { width: union.width, height: union.height, data: cropped };
    } else {
      const resized = await sharp(Buffer.from(cropped), {
        raw: { width: union.width, height: union.height, channels: 4 },
      })
        .resize(targetW, targetH, {
          fit: "fill",
          kernel: "lanczos3",
        })
        .raw()
        .toBuffer();
      resizedPic = {
        width: targetW,
        height: targetH,
        data: new Uint8Array(
          resized.buffer,
          resized.byteOffset,
          resized.byteLength,
        ),
      };
    }
    scaledFrames.push(applyBurstLastThirdFade(resizedPic, i, count));
  }

  const packed = packFrameSheet(scaledFrames, {
    columns,
    fps: params.fps,
    repeat: false,
  });
  const sheetPic: PixelPicture = {
    width: packed.width,
    height: packed.height,
    data: packed.rgba,
  };
  const [storedPng, deliveryWebp] = await Promise.all([
    encodeRgbaToPng(sheetPic),
    encodeRgbaToWebp(sheetPic),
  ]);
  return {
    kind: "burst",
    count: packed.count,
    columns: packed.columns,
    rows: packed.rows,
    fps: params.fps,
    repeat: false,
    effectiveSize,
    width: packed.width,
    height: packed.height,
    cellWidth: packed.cellSize.width,
    cellHeight: packed.cellSize.height,
    storedPng,
    deliveryWebp,
  };
}
