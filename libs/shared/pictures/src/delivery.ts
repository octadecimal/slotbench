import { ImageHostError, type ImageSize } from "@slotbench/image-host";
import sharp from "sharp";
import type { PackedCutParts } from "./pack-parts.js";
import {
  assertRgbaPicture,
  assertSheetFitsLimits,
  type PixelPicture,
} from "./types.js";

async function yieldToEventLoop(signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await new Promise<void>((resolve) => {
    globalThis.setTimeout(resolve, 0);
  });
  signal?.throwIfAborted();
}

export const DELIVERY_WEBP_OPTIONS = Object.freeze({
  quality: 82,
  alphaQuality: 90,
  effort: 4,
});

export const DELIVERY_AVIF_OPTIONS = Object.freeze({
  quality: 55,
  effort: 4,
});

export interface EncodedDeliverySize {
  readonly size: ImageSize;
  readonly webp: Uint8Array;
  readonly avif: Uint8Array;
}

export interface DeliveryVariants {
  readonly full: EncodedDeliverySize;
  readonly half: EncodedDeliverySize;
}

async function encodePair(
  rgba: Uint8Array,
  size: ImageSize,
): Promise<EncodedDeliverySize> {
  const raw = {
    width: size.width,
    height: size.height,
    channels: 4 as const,
  };
  const [webp, avif] = await Promise.all([
    sharp(rgba, { raw }).webp(DELIVERY_WEBP_OPTIONS).toBuffer(),
    sharp(rgba, { raw }).avif(DELIVERY_AVIF_OPTIONS).toBuffer(),
  ]);
  return {
    size,
    webp: new Uint8Array(webp),
    avif: new Uint8Array(avif),
  };
}

/**
 * Encode full-size and half-size WebP and AVIF delivery files from RGBA pixels.
 * Never modifies the input buffer or replaces any original file.
 */
export async function encodeDeliveryVariants(
  picture: PixelPicture,
  signal?: AbortSignal,
): Promise<DeliveryVariants> {
  signal?.throwIfAborted();
  assertRgbaPicture(picture, "delivery source");
  const fullSize: ImageSize = {
    width: picture.width,
    height: picture.height,
  };
  const halfSize: ImageSize = {
    width: Math.max(1, Math.round(picture.width / 2)),
    height: Math.max(1, Math.round(picture.height / 2)),
  };

  const halfRaw = await sharp(picture.data, {
    raw: { width: picture.width, height: picture.height, channels: 4 },
  })
    .resize(halfSize.width, halfSize.height, {
      fit: "contain",
      background: { r: 0, g: 0, b: 0, alpha: 0 },
      kernel: "lanczos3",
    })
    .raw()
    .toBuffer();
  signal?.throwIfAborted();

  const [full, half] = await Promise.all([
    encodePair(picture.data, fullSize),
    encodePair(new Uint8Array(halfRaw), halfSize),
  ]);
  signal?.throwIfAborted();

  return { full, half };
}

function extractSubRect(
  src: Uint8Array,
  srcWidth: number,
  x: number,
  y: number,
  width: number,
  height: number,
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  const stride = width * 4;
  for (let row = 0; row < height; row++) {
    const srcOff = ((y + row) * srcWidth + x) * 4;
    out.set(src.subarray(srcOff, srcOff + stride), row * stride);
  }
  return out;
}

function blitSubRect(
  dst: Uint8Array,
  dstWidth: number,
  x: number,
  y: number,
  width: number,
  height: number,
  src: Uint8Array,
): void {
  const stride = width * 4;
  for (let row = 0; row < height; row++) {
    const dstOff = ((y + row) * dstWidth + x) * 4;
    dst.set(src.subarray(row * stride, (row + 1) * stride), dstOff);
  }
}

export async function buildHalfSheetPixels(
  sheet: {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array;
    readonly columns: number;
    readonly rows: number;
    readonly cellSize: ImageSize;
  },
  signal?: AbortSignal,
): Promise<PixelPicture> {
  signal?.throwIfAborted();
  assertRgbaPicture(
    { width: sheet.width, height: sheet.height, data: sheet.data },
    "delivery sheet",
  );
  if (
    !Number.isInteger(sheet.columns) ||
    sheet.columns < 1 ||
    !Number.isInteger(sheet.rows) ||
    sheet.rows < 1
  ) {
    throw new ImageHostError(
      "failed",
      "Sheet columns and rows must be whole numbers of at least 1",
    );
  }
  const cellW = sheet.cellSize.width;
  const cellH = sheet.cellSize.height;
  if (
    !Number.isInteger(cellW) ||
    !Number.isInteger(cellH) ||
    cellW < 6 ||
    cellW % 2 !== 0 ||
    cellH < 6 ||
    cellH % 2 !== 0
  ) {
    throw new ImageHostError(
      "failed",
      "Sheet cell dimensions must be even and at least 6",
    );
  }
  if (
    sheet.width !== sheet.columns * cellW ||
    sheet.height !== sheet.rows * cellH
  ) {
    throw new ImageHostError(
      "failed",
      "Sheet dimensions must equal columns * cellWidth and rows * cellHeight",
    );
  }
  const halfCellW = cellW / 2;
  const halfCellH = cellH / 2;
  const halfWidth = sheet.columns * halfCellW;
  const halfHeight = sheet.rows * halfCellH;
  assertSheetFitsLimits(halfWidth, halfHeight);
  const halfRgba = new Uint8Array(halfWidth * halfHeight * 4);

  const innerW = cellW - 4;
  const innerH = cellH - 4;
  const halfInnerW = halfCellW - 2;
  const halfInnerH = halfCellH - 2;

  for (let row = 0; row < sheet.rows; row++) {
    for (let col = 0; col < sheet.columns; col++) {
      await yieldToEventLoop(signal);
      const srcX = col * cellW;
      const srcY = row * cellH;
      const dstX = col * halfCellW;
      const dstY = row * halfCellH;
      const inner = extractSubRect(
        sheet.data,
        sheet.width,
        srcX + 2,
        srcY + 2,
        innerW,
        innerH,
      );
      const shrunk = await sharp(inner, {
        raw: { width: innerW, height: innerH, channels: 4 },
      })
        .resize(halfInnerW, halfInnerH, {
          fit: "fill",
          kernel: "lanczos3",
        })
        .raw()
        .toBuffer();
      signal?.throwIfAborted();
      blitSubRect(
        halfRgba,
        halfWidth,
        dstX + 1,
        dstY + 1,
        halfInnerW,
        halfInnerH,
        new Uint8Array(shrunk),
      );
    }
  }
  signal?.throwIfAborted();
  return { width: halfWidth, height: halfHeight, data: halfRgba };
}

/**
 * Encode a frame sheet at full and half size, shrinking each cell individually
 * so nothing leaks into neighbor cells and outer rows/columns of each half cell stay empty.
 */
export async function encodeSheetDeliveryVariants(
  sheet: {
    readonly width: number;
    readonly height: number;
    readonly data: Uint8Array;
    readonly columns: number;
    readonly rows: number;
    readonly cellSize: ImageSize;
  },
  signal?: AbortSignal,
): Promise<DeliveryVariants> {
  signal?.throwIfAborted();
  const half = await buildHalfSheetPixels(sheet, signal);
  signal?.throwIfAborted();
  const [fullEncoded, halfEncoded] = await Promise.all([
    encodePair(sheet.data, { width: sheet.width, height: sheet.height }),
    encodePair(half.data, { width: half.width, height: half.height }),
  ]);
  signal?.throwIfAborted();
  return { full: fullEncoded, half: halfEncoded };
}

export async function buildHalfPackedPartsPixels(
  packed: PackedCutParts,
  signal?: AbortSignal,
): Promise<PixelPicture> {
  signal?.throwIfAborted();
  assertRgbaPicture(packed.picture, "delivery packed parts");
  if (
    packed.picture.width !== packed.size.width ||
    packed.picture.height !== packed.size.height
  ) {
    throw new ImageHostError(
      "failed",
      "Packed parts picture dimensions must match stated atlas size",
    );
  }
  if (packed.size.width % 2 !== 0 || packed.size.height % 2 !== 0) {
    throw new ImageHostError(
      "failed",
      "Packed parts atlas dimensions must be even",
    );
  }
  for (const part of packed.parts) {
    const r = part.packedRegion;
    if (
      !Number.isInteger(r.x) ||
      !Number.isInteger(r.y) ||
      !Number.isInteger(r.width) ||
      !Number.isInteger(r.height) ||
      r.x < 0 ||
      r.y < 0 ||
      r.width < 1 ||
      r.height < 1
    ) {
      throw new ImageHostError(
        "failed",
        `Packed part ${part.id} region must have valid non-negative coordinates and positive size`,
      );
    }
    if (r.x % 2 !== 0 || r.y % 2 !== 0) {
      throw new ImageHostError(
        "failed",
        `Packed part ${part.id} position must be even`,
      );
    }
    if (
      r.x + r.width > packed.size.width ||
      r.y + r.height > packed.size.height
    ) {
      throw new ImageHostError(
        "failed",
        `Packed part ${part.id} region exceeds atlas bounds`,
      );
    }
  }

  const halfWidth = packed.size.width / 2;
  const halfHeight = packed.size.height / 2;
  assertSheetFitsLimits(halfWidth, halfHeight);
  const halfRgba = new Uint8Array(halfWidth * halfHeight * 4);

  for (const part of packed.parts) {
    await yieldToEventLoop(signal);
    const r = part.packedRegion;
    const paddedW = r.width % 2 === 0 ? r.width : r.width + 1;
    const paddedH = r.height % 2 === 0 ? r.height : r.height + 1;
    const partRaw = extractSubRect(
      packed.picture.data,
      packed.size.width,
      r.x,
      r.y,
      r.width,
      r.height,
    );
    let srcBuf = partRaw;
    if (paddedW !== r.width || paddedH !== r.height) {
      srcBuf = new Uint8Array(paddedW * paddedH * 4);
      blitSubRect(srcBuf, paddedW, 0, 0, r.width, r.height, partRaw);
    }
    const hw = paddedW / 2;
    const hh = paddedH / 2;
    const shrunk = await sharp(srcBuf, {
      raw: { width: paddedW, height: paddedH, channels: 4 },
    })
      .resize(hw, hh, {
        fit: "fill",
        kernel: "lanczos3",
      })
      .raw()
      .toBuffer();
    signal?.throwIfAborted();
    blitSubRect(
      halfRgba,
      halfWidth,
      r.x / 2,
      r.y / 2,
      hw,
      hh,
      new Uint8Array(shrunk),
    );
  }
  signal?.throwIfAborted();
  return { width: halfWidth, height: halfHeight, data: halfRgba };
}

/**
 * Encode packed cut parts at full and half size, shrinking each part individually
 * so parts never bleed into each other.
 */
export async function encodePackedPartsDeliveryVariants(
  packed: PackedCutParts,
  signal?: AbortSignal,
): Promise<DeliveryVariants> {
  signal?.throwIfAborted();
  const half = await buildHalfPackedPartsPixels(packed, signal);
  signal?.throwIfAborted();
  const [fullEncoded, halfEncoded] = await Promise.all([
    encodePair(packed.picture.data, packed.size),
    encodePair(half.data, { width: half.width, height: half.height }),
  ]);
  signal?.throwIfAborted();
  return { full: fullEncoded, half: halfEncoded };
}
