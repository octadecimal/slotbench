import { type ImageSize } from "@slotbench/image-host";
import sharp from "sharp";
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
    .resize(halfSize.width, halfSize.height, { kernel: "lanczos3" })
    .raw()
    .toBuffer();

  const [full, half] = await Promise.all([
    encodePair(picture.data, fullSize),
    encodePair(new Uint8Array(halfRaw), halfSize),
  ]);

  return { full, half };
}
