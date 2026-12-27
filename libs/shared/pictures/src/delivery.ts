import { type ImageSize } from "@slotbench/image-host";
import sharp from "sharp";
import type { PackedCutParts } from "./pack-parts.js";
import { assertRgbaPicture, type PixelPicture } from "./types.js";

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
): Promise<DeliveryVariants> {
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

  const [full, half] = await Promise.all([
    encodePair(picture.data, fullSize),
    encodePair(new Uint8Array(halfRaw), halfSize),
  ]);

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

/**
 * Encode a frame sheet at full and half size, shrinking each cell individually
 * so nothing leaks into neighbor cells and outer rows/columns of each half cell stay empty.
 */
export async function encodeSheetDeliveryVariants(sheet: {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  readonly columns: number;
  readonly rows: number;
  readonly cellSize: ImageSize;
}): Promise<DeliveryVariants> {
  assertRgbaPicture(
    { width: sheet.width, height: sheet.height, data: sheet.data },
    "delivery sheet",
  );
  const cellW = sheet.cellSize.width;
  const cellH = sheet.cellSize.height;
  const halfCellW = Math.max(1, Math.floor(cellW / 2));
  const halfCellH = Math.max(1, Math.floor(cellH / 2));
  const halfWidth = sheet.columns * halfCellW;
  const halfHeight = sheet.rows * halfCellH;
  const halfRgba = new Uint8Array(halfWidth * halfHeight * 4);

  for (let row = 0; row < sheet.rows; row++) {
    for (let col = 0; col < sheet.columns; col++) {
      const srcX = col * cellW;
      const srcY = row * cellH;
      const dstX = col * halfCellW;
      const dstY = row * halfCellH;

      if (cellW >= 6 && cellH >= 6 && halfCellW >= 4 && halfCellH >= 4) {
        const innerW = cellW - 4;
        const innerH = cellH - 4;
        const halfInnerW = halfCellW - 2;
        const halfInnerH = halfCellH - 2;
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
            fit: "contain",
            background: { r: 0, g: 0, b: 0, alpha: 0 },
            kernel: "lanczos3",
          })
          .raw()
          .toBuffer();
        blitSubRect(
          halfRgba,
          halfWidth,
          dstX + 1,
          dstY + 1,
          halfInnerW,
          halfInnerH,
          new Uint8Array(shrunk),
        );
      } else {
        const cell = extractSubRect(
          sheet.data,
          sheet.width,
          srcX,
          srcY,
          cellW,
          cellH,
        );
        const shrunk = await sharp(cell, {
          raw: { width: cellW, height: cellH, channels: 4 },
        })
          .resize(halfCellW, halfCellH, {
            fit: "contain",
            background: { r: 0, g: 0, b: 0, alpha: 0 },
            kernel: "lanczos3",
          })
          .raw()
          .toBuffer();
        blitSubRect(
          halfRgba,
          halfWidth,
          dstX,
          dstY,
          halfCellW,
          halfCellH,
          new Uint8Array(shrunk),
        );
      }
    }
  }

  const [full, half] = await Promise.all([
    encodePair(sheet.data, { width: sheet.width, height: sheet.height }),
    encodePair(halfRgba, { width: halfWidth, height: halfHeight }),
  ]);
  return { full, half };
}

/**
 * Encode packed cut parts at full and half size, shrinking each part individually
 * so parts never bleed into each other.
 */
export async function encodePackedPartsDeliveryVariants(
  packed: PackedCutParts,
): Promise<DeliveryVariants> {
  assertRgbaPicture(packed.picture, "delivery packed parts");
  const halfWidth = Math.max(1, Math.ceil(packed.size.width / 2));
  const halfHeight = Math.max(1, Math.ceil(packed.size.height / 2));
  const halfRgba = new Uint8Array(halfWidth * halfHeight * 4);

  for (const part of packed.parts) {
    const r = part.packedRegion;
    const partRaw = extractSubRect(
      packed.picture.data,
      packed.size.width,
      r.x,
      r.y,
      r.width,
      r.height,
    );
    const hw = Math.max(1, Math.round(r.width / 2));
    const hh = Math.max(1, Math.round(r.height / 2));
    const dx = Math.min(halfWidth - hw, Math.max(0, Math.floor(r.x / 2)));
    const dy = Math.min(halfHeight - hh, Math.max(0, Math.floor(r.y / 2)));
    const shrunk = await sharp(partRaw, {
      raw: { width: r.width, height: r.height, channels: 4 },
    })
      .resize(hw, hh, {
        fit: "contain",
        background: { r: 0, g: 0, b: 0, alpha: 0 },
        kernel: "lanczos3",
      })
      .raw()
      .toBuffer();
    blitSubRect(halfRgba, halfWidth, dx, dy, hw, hh, new Uint8Array(shrunk));
  }

  const [full, half] = await Promise.all([
    encodePair(packed.picture.data, packed.size),
    encodePair(halfRgba, { width: halfWidth, height: halfHeight }),
  ]);
  return { full, half };
}
