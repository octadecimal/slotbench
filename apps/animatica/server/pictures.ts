import { DELIVERY_WEBP_OPTIONS } from "@slotbench/pictures";
import sharp from "sharp";
import { sha256Buffer } from "./json-file.ts";

export const MAX_PICTURE_SIDE = 4096;

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

const RIFF_SIGNATURE = Buffer.from([0x52, 0x49, 0x46, 0x46]);
const WEBP_SIGNATURE = Buffer.from([0x57, 0x45, 0x50, 0x50]);

export type DeliveryFormat = "png" | "webp";

export function sniffPictureMediaType(
  bytes: Uint8Array,
): "image/png" | "image/webp" {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).equals(RIFF_SIGNATURE) &&
    buf.subarray(8, 12).equals(WEBP_SIGNATURE)
  ) {
    return "image/webp";
  }
  return "image/png";
}

export type CheckedPng =
  | {
      readonly ok: true;
      readonly width: number;
      readonly height: number;
      readonly sha256: string;
      readonly storedBytes: Buffer;
      readonly deliveryBytes: Buffer;
      readonly deliveryExt: DeliveryFormat;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

/**
 * Decodes and checks incoming PNG bytes:
 * - real PNG (magic signature + sharp format check + full RGBA decode)
 * - width and height in [1, 4096]
 * - matches expectedSize when provided
 * Produces lossless PNG or WebP (DELIVERY_WEBP_OPTIONS) delivery bytes
 * while keeping the original stored PNG bytes untouched.
 */
export async function decodeAndCheckPng(
  input: Uint8Array,
  expectedSize?: { readonly width: number; readonly height: number },
  deliveryFormat: DeliveryFormat = "png",
): Promise<CheckedPng> {
  const storedBytes = Buffer.from(input);
  if (
    storedBytes.length < PNG_SIGNATURE.length ||
    !storedBytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  ) {
    return { ok: false, message: "The picture must be a valid PNG file." };
  }

  let width: number;
  let height: number;
  let rgba: Buffer;
  try {
    const pipeline = sharp(storedBytes, {
      failOn: "error",
      limitInputPixels: MAX_PICTURE_SIDE * MAX_PICTURE_SIDE,
    });
    const meta = await pipeline.metadata();
    if (meta.format !== "png") {
      return { ok: false, message: "The picture must be a valid PNG file." };
    }
    if (
      !Number.isInteger(meta.width) ||
      !Number.isInteger(meta.height) ||
      meta.width < 1 ||
      meta.height < 1
    ) {
      return { ok: false, message: "The picture has invalid dimensions." };
    }
    if (meta.width > MAX_PICTURE_SIDE || meta.height > MAX_PICTURE_SIDE) {
      return {
        ok: false,
        message: `The picture is ${meta.width.toString()} × ${meta.height.toString()} pixels, which exceeds the ${MAX_PICTURE_SIDE.toString()} pixel limit.`,
      };
    }
    if (
      expectedSize !== undefined &&
      (meta.width !== expectedSize.width || meta.height !== expectedSize.height)
    ) {
      return {
        ok: false,
        message: `Picture is ${meta.width.toString()} × ${meta.height.toString()} pixels, expected ${expectedSize.width.toString()} × ${expectedSize.height.toString()}.`,
      };
    }
    const decoded = await pipeline
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    width = decoded.info.width;
    height = decoded.info.height;
    rgba = decoded.data;
  } catch {
    return {
      ok: false,
      message: "The picture could not be decoded as a valid PNG.",
    };
  }

  if (width > MAX_PICTURE_SIDE || height > MAX_PICTURE_SIDE) {
    return {
      ok: false,
      message: `The picture exceeds the ${MAX_PICTURE_SIDE.toString()} pixel limit.`,
    };
  }

  const deliveryBytes =
    deliveryFormat === "webp"
      ? await sharp(rgba, {
          raw: { width, height, channels: 4 },
        })
          .webp(DELIVERY_WEBP_OPTIONS)
          .toBuffer()
      : await sharp(rgba, {
          raw: { width, height, channels: 4 },
        })
          .png({ compressionLevel: 9 })
          .toBuffer();

  return {
    ok: true,
    width,
    height,
    sha256: sha256Buffer(storedBytes),
    storedBytes,
    deliveryBytes,
    deliveryExt: deliveryFormat,
  };
}

/**
 * Fast synchronous PNG / WebP header dimension reader (reads only the first 30 bytes).
 * Returns undefined if the buffer is not a recognized PNG/WebP header.
 */
export function parsePictureHeaderDimensions(
  bytes: Uint8Array,
): { readonly width: number; readonly height: number } | undefined {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // PNG: 8-byte signature + 4-byte length + "IHDR" + 4-byte BE width + 4-byte BE height
  if (
    buf.length >= 24 &&
    buf.subarray(0, 8).equals(PNG_SIGNATURE) &&
    buf[12] === 0x49 &&
    buf[13] === 0x48 &&
    buf[14] === 0x44 &&
    buf[15] === 0x52
  ) {
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (
      width >= 1 &&
      height >= 1 &&
      width <= MAX_PICTURE_SIDE &&
      height <= MAX_PICTURE_SIDE
    ) {
      return { width, height };
    }
    return undefined;
  }

  // WebP: RIFF....WEBP + chunk FourCC
  if (
    buf.length >= 30 &&
    buf.subarray(0, 4).equals(RIFF_SIGNATURE) &&
    buf.subarray(8, 12).equals(WEBP_SIGNATURE)
  ) {
    const chunk = buf.subarray(12, 16).toString("ascii");
    let width = 0;
    let height = 0;
    if (chunk === "VP8X") {
      width =
        1 + ((buf[24] ?? 0) | ((buf[25] ?? 0) << 8) | ((buf[26] ?? 0) << 16));
      height =
        1 + ((buf[27] ?? 0) | ((buf[28] ?? 0) << 8) | ((buf[29] ?? 0) << 16));
    } else if (chunk === "VP8L" && buf[20] === 0x2f) {
      const bits = buf.readUInt32LE(21);
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
    } else if (
      chunk === "VP8 " &&
      buf[23] === 0x9d &&
      buf[24] === 0x01 &&
      buf[25] === 0x2a
    ) {
      width = buf.readUInt16LE(26) & 0x3fff;
      height = buf.readUInt16LE(28) & 0x3fff;
    }
    if (
      width >= 1 &&
      height >= 1 &&
      width <= MAX_PICTURE_SIDE &&
      height <= MAX_PICTURE_SIDE
    ) {
      return { width, height };
    }
  }
  return undefined;
}

/** Reads width/height metadata from a PNG or WebP buffer without full decode. */
export async function readPictureDimensions(
  bytes: Uint8Array,
): Promise<{ readonly width: number; readonly height: number } | undefined> {
  const fast = parsePictureHeaderDimensions(bytes);
  if (fast !== undefined) return fast;
  try {
    const meta = await sharp(Buffer.from(bytes), {
      failOn: "error",
      limitInputPixels: MAX_PICTURE_SIDE * MAX_PICTURE_SIDE,
    }).metadata();
    if (
      (meta.format === "png" || meta.format === "webp") &&
      Number.isInteger(meta.width) &&
      Number.isInteger(meta.height) &&
      meta.width >= 1 &&
      meta.height >= 1
    ) {
      return { width: meta.width, height: meta.height };
    }
  } catch {
    return undefined;
  }
  return undefined;
}
