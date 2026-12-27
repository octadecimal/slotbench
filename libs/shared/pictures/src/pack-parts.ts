import {
  IMAGE_HOST_LIMITS,
  ImageHostError,
  type ImageSize,
} from "@slotbench/image-host";
import {
  assertRgbaPicture,
  assertSheetFitsLimits,
  type Effects,
  type PixelPicture,
  type Region,
} from "./types.js";

export interface PartOutlineInput {
  readonly id: string;
  readonly mask: Uint8Array;
}

export interface CutPartPixels {
  readonly id: string;
  readonly region: Region;
  readonly picture: PixelPicture;
  readonly effects?: Effects<PixelPicture>;
}

export interface PackedPartPlacement {
  readonly id: string;
  readonly sourceRegion: Region;
  readonly packedRegion: Region;
}

export interface PackedRigPartRef {
  readonly size: ImageSize;
  readonly region: Region;
}

export interface PackedCutParts {
  readonly size: ImageSize;
  readonly parts: readonly PackedPartPlacement[];
  readonly packedById: Readonly<Record<string, PackedRigPartRef>>;
  readonly picture: PixelPicture;
  readonly effects?: Effects<PixelPicture>;
}

function cutRegionFromPicture(
  source: PixelPicture,
  mask: Uint8Array,
  region: Region,
): PixelPicture {
  const out = new Uint8Array(region.width * region.height * 4);
  for (let ry = 0; ry < region.height; ry++) {
    const sy = region.y + ry;
    for (let rx = 0; rx < region.width; rx++) {
      const sx = region.x + rx;
      const srcIdx = sy * source.width + sx;
      const m = mask[srcIdx]!;
      if (m === 0) continue;
      const srcOff = srcIdx * 4;
      const dstOff = (ry * region.width + rx) * 4;
      out[dstOff] = source.data[srcOff]!;
      out[dstOff + 1] = source.data[srcOff + 1]!;
      out[dstOff + 2] = source.data[srcOff + 2]!;
      out[dstOff + 3] =
        m === 255
          ? source.data[srcOff + 3]!
          : Math.round((source.data[srcOff + 3]! * m) / 255);
    }
  }
  return { width: region.width, height: region.height, data: out };
}

/**
 * Cut each part from `source.picture` and its optional `source.effects` (`shadow` and `glow`)
 * using the exact same mask outline and bounding region.
 */
export function cutPartsWithEffects(
  source: {
    readonly picture: PixelPicture;
    readonly effects?: Effects<PixelPicture>;
  },
  outlines: readonly PartOutlineInput[],
): readonly CutPartPixels[] {
  assertRgbaPicture(source.picture, "source picture");
  const { width, height } = source.picture;
  if (source.effects) {
    assertRgbaPicture(source.effects.shadow, "source shadow");
    assertRgbaPicture(source.effects.glow, "source glow");
    if (
      source.effects.shadow.width !== width ||
      source.effects.shadow.height !== height ||
      source.effects.glow.width !== width ||
      source.effects.glow.height !== height
    ) {
      throw new ImageHostError(
        "failed",
        "Source effects dimensions must match source picture",
      );
    }
  }
  if (outlines.length === 0) {
    throw new ImageHostError("failed", "Expected at least one part outline");
  }
  if (new Set(outlines.map((item) => item.id)).size !== outlines.length) {
    throw new ImageHostError("failed", "Duplicate part IDs");
  }

  const pixelCount = width * height;
  const pending: {
    readonly id: string;
    readonly mask: Uint8Array;
    readonly region: Region;
  }[] = [];
  let totalBoxPixels = 0;

  for (const { id, mask } of outlines) {
    if (mask.byteLength !== pixelCount) {
      throw new ImageHostError(
        "failed",
        `Part mask ${id} does not match source dimensions`,
      );
    }
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        if (mask[y * width + x]! > 0) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) {
      throw new ImageHostError("failed", `Part mask ${id} is empty`);
    }
    const region: Region = {
      x: minX,
      y: minY,
      width: maxX - minX + 1,
      height: maxY - minY + 1,
    };
    totalBoxPixels += region.width * region.height;
    pending.push({ id, mask, region });
  }

  const budgetMultiplier = source.effects ? 3 : 1;
  if (totalBoxPixels * budgetMultiplier > IMAGE_HOST_LIMITS.maxTotalPixels) {
    throw new ImageHostError(
      "failed",
      "Total cut part pixels exceed 33,554,432 pixel limit",
    );
  }

  return pending.map(({ id, mask, region }) => {
    const picture = cutRegionFromPicture(source.picture, mask, region);
    const effects = source.effects
      ? {
          shadow: cutRegionFromPicture(source.effects.shadow, mask, region),
          glow: cutRegionFromPicture(source.effects.glow, mask, region),
        }
      : undefined;

    return {
      id,
      region,
      picture,
      ...(effects ? { effects } : {}),
    };
  });
}

/**
 * Pack cut parts deterministically into one atlas on even coordinates with at least 2 px
 * transparent borders around every part for half-size encoding, and return `packedById`
 * `{ size, region }` entries to substitute into a `@slotbench/motion` rig in place of
 * `buildRig`'s tighter regions.
 */
export function packCutParts(parts: readonly CutPartPixels[]): PackedCutParts {
  if (parts.length === 0) {
    throw new ImageHostError("failed", "Expected at least one cut part");
  }
  if (new Set(parts.map((part) => part.id)).size !== parts.length) {
    throw new ImageHostError("failed", "Duplicate cut part ID");
  }

  const hasEffects = parts.some((part) => part.effects !== undefined);
  let totalBoxPixels = 0;
  for (const part of parts) {
    assertRgbaPicture(part.picture, `part ${part.id}`);
    totalBoxPixels += part.region.width * part.region.height;
    if (
      part.picture.width !== part.region.width ||
      part.picture.height !== part.region.height
    ) {
      throw new ImageHostError(
        "failed",
        `Part ${part.id} pixels do not match its region`,
      );
    }
    if (hasEffects) {
      if (!part.effects) {
        throw new ImageHostError(
          "failed",
          `Part ${part.id} is missing shadow/glow effects`,
        );
      }
      assertRgbaPicture(part.effects.shadow, `part ${part.id} shadow`);
      assertRgbaPicture(part.effects.glow, `part ${part.id} glow`);
      if (
        part.effects.shadow.width !== part.region.width ||
        part.effects.shadow.height !== part.region.height ||
        part.effects.glow.width !== part.region.width ||
        part.effects.glow.height !== part.region.height
      ) {
        throw new ImageHostError(
          "failed",
          `Part ${part.id} effects do not match its region`,
        );
      }
    }
  }
  const budgetMultiplier = hasEffects ? 3 : 1;
  if (totalBoxPixels * budgetMultiplier > IMAGE_HOST_LIMITS.maxTotalPixels) {
    throw new ImageHostError(
      "failed",
      "Total cut part pixels exceed 33,554,432 pixel limit",
    );
  }

  const evenAtLeast = (value: number): number =>
    value % 2 === 0 ? value : value + 1;

  const area = parts.reduce(
    (sum, { region: { width, height } }) =>
      sum + evenAtLeast(width + 4) * evenAtLeast(height + 4),
    0,
  );
  const rowWidth = evenAtLeast(
    Math.max(
      Math.ceil(Math.sqrt(area)),
      ...parts.map(({ region }) => evenAtLeast(region.width + 4)),
    ),
  );

  let width = 0;
  let height = 0;
  let x = 0;
  let y = 0;
  let rowHeight = 0;

  const placements: PackedPartPlacement[] = parts.map((part) => {
    const { width: w, height: h } = part.region;
    const cellW = evenAtLeast(w + 4);
    const cellH = evenAtLeast(h + 4);
    if (x + cellW > rowWidth) {
      x = 0;
      y += rowHeight;
      rowHeight = 0;
    }
    const packedRegion: Region = { x: x + 2, y: y + 2, width: w, height: h };
    rowHeight = Math.max(rowHeight, cellH);
    x += cellW;
    width = evenAtLeast(Math.max(width, x));
    height = evenAtLeast(y + rowHeight);
    return {
      id: part.id,
      sourceRegion: part.region,
      packedRegion,
    };
  });

  const size: ImageSize = { width, height };
  assertSheetFitsLimits(width, height);
  const blit = (
    select: (part: CutPartPixels) => PixelPicture,
  ): PixelPicture => {
    const data = new Uint8Array(width * height * 4);
    parts.forEach((part, index) => {
      const src = select(part);
      const dst = placements[index]!.packedRegion;
      const stride = dst.width * 4;
      for (let row = 0; row < dst.height; row++) {
        data.set(
          src.data.subarray(row * stride, (row + 1) * stride),
          ((dst.y + row) * width + dst.x) * 4,
        );
      }
    });
    return { width, height, data };
  };

  const picture = blit((part) => part.picture);
  const effects = hasEffects
    ? {
        shadow: blit((part) => part.effects!.shadow),
        glow: blit((part) => part.effects!.glow),
      }
    : undefined;
  const packedById: Record<string, PackedRigPartRef> = {};
  for (const placement of placements) {
    packedById[placement.id] = {
      size,
      region: placement.packedRegion,
    };
  }

  return {
    size,
    parts: placements,
    packedById,
    picture,
    ...(effects ? { effects } : {}),
  };
}
