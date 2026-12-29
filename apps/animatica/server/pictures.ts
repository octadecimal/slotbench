import sharp from "sharp";
import { sha256Buffer } from "./json-file.ts";

export const MAX_PICTURE_SIDE = 4096;

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export type CheckedPng =
  | {
      readonly ok: true;
      readonly width: number;
      readonly height: number;
      readonly sha256: string;
      readonly storedBytes: Buffer;
      readonly deliveryBytes: Buffer;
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
 * Produces lossless PNG delivery bytes while keeping the original stored bytes untouched.
 */
export async function decodeAndCheckPng(
  input: Uint8Array,
  expectedSize?: { readonly width: number; readonly height: number },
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

  const deliveryBytes = await sharp(rgba, {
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
  };
}
