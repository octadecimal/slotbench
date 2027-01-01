import { coveragePicture, type Clip } from "@slotbench/scene";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import {
  symbolGlowDimensions,
  symbolGlowPadRatio,
} from "mechanaria-engine-core/systems/frontend/stage";
import { BufferImageSource, ImageSource, Texture } from "pixi.js";
import type { Scene, SceneElement, SceneImage } from "../../scene/index.ts";
import { identity } from "../../scene/matrix.ts";

export { symbolGlowDimensions, symbolGlowPadRatio };

export interface CroppedMask {
  readonly texture: Texture;
  readonly offset: { readonly x: number; readonly y: number };
  readonly fullSize: { readonly width: number; readonly height: number };
}

export interface SymbolGlow {
  readonly texture: Texture;
  readonly coreWidth: number;
  readonly coreHeight: number;
  readonly padX: number;
  readonly padY: number;
}

/** The pixels of a picture. */
export interface Pixels {
  readonly data: Uint8ClampedArray;
  readonly width: number;
  readonly height: number;
}

export function pixelsOf(texture: Texture): Pixels | undefined {
  const bitmap = texture.source.resource as ImageBitmap | undefined;
  if (!bitmap || typeof OffscreenCanvas === "undefined") return undefined;
  const { width, height } = bitmap;
  const ctx = new OffscreenCanvas(width, height).getContext("2d", {
    willReadFrequently: true,
  });
  if (!ctx) return undefined;
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, width, height);
}

export interface SymbolBlur {
  readonly texture: Texture;
  readonly offsetX: number;
  readonly offsetY: number;
  readonly width: number;
  readonly height: number;
}

export interface SymbolBlurSpec {
  readonly imageId: string;
  readonly width: number;
  readonly height: number;
  readonly smearRadius: number;
}

/**
 * Decodes every image of the scenes, into a texture for each image id, plus a coverage
 * texture for any scene whose reels carry a mask. `close` lets go of them all. When one
 * image fails, those before it are closed.
 */
export async function loadTextures(scenes: readonly Scene[], assets: Assets) {
  const layouts = scenes.flatMap((scene) =>
    [
      { landscape: scene, portrait: scene.portrait },
      ...(scene.looks?.values() ?? []),
    ].flatMap(({ landscape, portrait }) =>
      portrait ? [landscape, portrait] : [landscape],
    ),
  );
  const images = [
    ...layouts.flatMap(({ elements }) => elements.flatMap(imagesIn)),
    ...layouts.flatMap(({ symbols }) =>
      [...symbols.values()].flatMap(({ symbol, shadow }) => [
        symbol,
        ...(shadow ? [shadow] : []),
      ]),
    ),
  ];
  // Several images may be one file. Every opened bitmap has one owner in `owned` from
  // the moment it exists, so timeout, cancellation, concurrency, and close() never leak.
  const decoded = new Map<Uint8Array, { texture: Texture; empty: boolean }>();
  const owned = new Set<Texture>();
  const disposeTexture = (texture: Texture) => {
    if (!owned.delete(texture)) return;
    const image = texture.source.resource as ImageBitmap;
    texture.destroy(true);
    // Pixi does not close it.
    image.close();
  };
  const decodeOwned = async (bytes: Uint8Array<ArrayBuffer>) => {
    const entry = await decode(bytes);
    owned.add(entry.texture);
    if (closed) {
      disposeTexture(entry.texture);
    }
    return entry;
  };
  const reelMasks = new Map<string, CroppedMask>();
  const symbolGlows = new Map<string, SymbolGlow>();
  const ownedGlows = new Set<SymbolGlow>();
  const glowsByTexture = new Map<Texture, SymbolGlow>();
  const symbolBlurs = new Map<string, SymbolBlur>();
  const ownedBlurs = new Set<SymbolBlur>();
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    for (const texture of [...owned]) {
      disposeTexture(texture);
    }
    decoded.clear();
    for (const mask of reelMasks.values()) {
      mask.texture.destroy(true);
    }
    reelMasks.clear();
    for (const glow of ownedGlows) {
      glow.texture.destroy(true);
    }
    ownedGlows.clear();
    glowsByTexture.clear();
    symbolGlows.clear();
    for (const blur of ownedBlurs) {
      blur.texture.destroy(true);
    }
    ownedBlurs.clear();
    symbolBlurs.clear();
  };
  const textures = new Map<string, Texture>();
  const emptyImages = new Set<string>();
  try {
    for (const { id, width, height } of images) {
      let texture = textures.get(id);
      if (!texture) {
        const bytes = assets.image(id);
        let entry = decoded.get(bytes);
        if (!entry) {
          entry = await decodeOwned(bytes);
          decoded.set(bytes, entry);
        }
        texture = entry.texture;
        textures.set(id, texture);
        if (entry.empty) emptyImages.add(id);
      }
      checkSize(id, texture, { width, height });
    }
    for (const { reelClip } of layouts) {
      const id = reelClip?.imageId;
      if (!reelClip || id === undefined) continue;
      const mask =
        reelMasks.get(id) ?? (await decodeMask(id, reelClip, assets));
      reelMasks.set(id, mask);
      checkSize(id, mask.fullSize, reelClip.size);
    }
  } catch (error) {
    close();
    throw error;
  }

  /**
   * Loads and decodes optional animation-only pictures for one scene. If any fails to
   * fetch or decode, or if the preload is cancelled/closed before completion, newly
   * created bitmaps are closed cleanly.
   */
  const decodeExtra = async (
    ids: Iterable<string>,
    fetchImage: (id: string) => Promise<Uint8Array<ArrayBuffer>>,
    isCancelled: () => boolean = () => false,
    onCancel?: (cleanup: () => void) => void,
  ) => {
    const addedDecoded = new Map<
      Uint8Array,
      { texture: Texture; empty: boolean }
    >();
    const addedTextures = new Map<string, Uint8Array>();
    const disposeAdded = () => {
      for (const { texture } of addedDecoded.values()) {
        disposeTexture(texture);
      }
      addedDecoded.clear();
      addedTextures.clear();
    };
    onCancel?.(disposeAdded);
    try {
      for (const id of ids) {
        if (closed || isCancelled()) {
          disposeAdded();
          return;
        }
        if (textures.has(id) || addedTextures.has(id)) continue;
        const bytes = await fetchImage(id);
        if (closed || isCancelled()) {
          disposeAdded();
          return;
        }
        let entry = decoded.get(bytes) ?? addedDecoded.get(bytes);
        if (!entry) {
          try {
            entry = await decodeOwned(bytes);
          } catch (cause) {
            throw new Error(
              `Could not decode animation picture "${id}": ${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            );
          }
          if (closed || isCancelled()) {
            disposeTexture(entry.texture);
            disposeAdded();
            return;
          }
          const existing = decoded.get(bytes);
          if (existing) {
            disposeTexture(entry.texture);
            entry = existing;
          } else {
            addedDecoded.set(bytes, entry);
          }
        }
        addedTextures.set(id, bytes);
      }
      if (closed || isCancelled()) {
        disposeAdded();
        return;
      }
      for (const [bytes, entry] of addedDecoded) {
        const existing = decoded.get(bytes);
        if (existing) {
          disposeTexture(entry.texture);
        } else {
          decoded.set(bytes, entry);
        }
      }
      for (const [id, bytes] of addedTextures) {
        if (!textures.has(id)) {
          const resolved = decoded.get(bytes);
          if (resolved && !resolved.texture.destroyed) {
            textures.set(id, resolved.texture);
            if (resolved.empty) emptyImages.add(id);
          }
        }
      }
      addedDecoded.clear();
      addedTextures.clear();
    } catch (error) {
      disposeAdded();
      throw error;
    }
  };

  /**
   * Lazily builds pre-baked symbol glow textures for the given symbol image ids (only
   * called when a game uses `symbols` win presentation). Destroys any newly built glow
   * textures if a later symbol throws, and leaves `close()` owning every committed glow.
   */
  const prepareSymbolGlows = (
    imageIds: Iterable<string>,
  ): ReadonlyMap<string, SymbolGlow> => {
    const result = new Map<string, SymbolGlow>();
    if (closed) return result;
    const newlyBuilt = new Map<Texture, SymbolGlow>();
    const newlyMapped = new Map<string, SymbolGlow>();
    try {
      for (const id of imageIds) {
        const existing = symbolGlows.get(id) ?? newlyMapped.get(id);
        if (existing) {
          result.set(id, existing);
          continue;
        }
        const texture = textures.get(id);
        if (!texture || texture.destroyed || emptyImages.has(id)) continue;
        let glow = glowsByTexture.get(texture) ?? newlyBuilt.get(texture);
        if (!glow) {
          const built = buildSymbolGlow(texture.source.resource as ImageBitmap);
          if (built) {
            newlyBuilt.set(texture, built);
            glow = built;
          }
        }
        if (glow) {
          newlyMapped.set(id, glow);
          result.set(id, glow);
        }
      }
    } catch (error) {
      for (const glow of newlyBuilt.values()) {
        glow.texture.destroy(true);
      }
      throw error;
    }
    for (const [texture, glow] of newlyBuilt) {
      ownedGlows.add(glow);
      glowsByTexture.set(texture, glow);
    }
    for (const [id, glow] of newlyMapped) {
      symbolGlows.set(id, glow);
    }
    return result;
  };

  /**
   * Builds pre-baked vertical motion-blur textures for symbols at their exact displayed
   * scene dimensions, deduplicating identical source textures and sizes across looks.
   */
  const prepareSymbolBlurs = (
    specs: Iterable<SymbolBlurSpec>,
  ): ReadonlyMap<string, SymbolBlur> => {
    const result = new Map<string, SymbolBlur>();
    if (closed) return result;
    const newlyBuilt = new Map<string, SymbolBlur>();
    try {
      for (const spec of specs) {
        const texture = textures.get(spec.imageId);
        if (!texture || texture.destroyed || emptyImages.has(spec.imageId)) {
          continue;
        }
        const shownW = Math.max(1, Math.round(spec.width));
        const shownH = Math.max(1, Math.round(spec.height));
        const radius = Math.max(2, Math.round(spec.smearRadius));
        const key = `${texture.uid}:${shownW}x${shownH}:${radius}`;
        let blur = symbolBlurs.get(key) ?? newlyBuilt.get(key);
        if (!blur) {
          blur = buildSymbolBlur(
            texture.source.resource as ImageBitmap,
            shownW,
            shownH,
            radius,
          );
          if (blur) newlyBuilt.set(key, blur);
        }
        if (blur) {
          result.set(`${spec.imageId}:${shownW}x${shownH}:${radius}`, blur);
        }
      }
    } catch (error) {
      for (const blur of newlyBuilt.values()) {
        blur.texture.destroy(true);
      }
      throw error;
    }
    for (const [key, blur] of newlyBuilt) {
      ownedBlurs.add(blur);
      symbolBlurs.set(key, blur);
    }
    return result;
  };

  return {
    textures,
    emptyImages: emptyImages as ReadonlySet<string>,
    reelMasks,
    prepareSymbolGlows,
    prepareSymbolBlurs,
    close,
    decodeExtra,
  };
}

/**
 * Builds one pre-baked vertical motion-blur texture from shifted and thinned copies of
 * `bitmap` at its displayed size `shownW` × `shownH`, trimming empty transparent edges.
 */
export function buildSymbolBlur(
  bitmap: ImageBitmap,
  shownW: number,
  shownH: number,
  smearRadius: number,
): SymbolBlur | undefined {
  if (
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    (typeof OffscreenCanvas === "undefined" && typeof document === "undefined")
  ) {
    return undefined;
  }
  const rawW = shownW;
  const rawH = shownH + smearRadius * 2;
  const ctx =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(rawW, rawH).getContext("2d")
      : (() => {
          const canvas = document.createElement("canvas");
          canvas.width = rawW;
          canvas.height = rawH;
          return canvas.getContext("2d");
        })();
  if (!ctx) return undefined;
  ctx.clearRect(0, 0, rawW, rawH);
  ctx.drawImage(bitmap, 0, smearRadius, shownW, shownH);
  const src = ctx.getImageData(0, 0, rawW, rawH).data;

  // Convolve vertically in premultiplied RGBA at 1-pixel steps (Safari-safe, no ctx.filter),
  // preserving center brightness/opacity (weights sum to 1) and avoiding dark rims.
  const halfSteps = Math.max(5, Math.ceil(smearRadius));
  const sigma = Math.max(1, halfSteps * 0.45);
  const weights = new Float32Array(halfSteps * 2 + 1);
  let weightSum = 0;
  for (let i = -halfSteps; i <= halfSteps; i += 1) {
    const w = Math.exp(-(i * i) / (2 * sigma * sigma));
    weights[i + halfSteps] = w;
    weightSum += w;
  }
  for (let i = 0; i < weights.length; i += 1) {
    weights[i]! /= weightSum;
  }

  const premul = new Float32Array(rawW * rawH * 4);
  for (let i = 0; i < premul.length; i += 4) {
    const a = src[i + 3]! / 255;
    premul[i] = (src[i]! / 255) * a;
    premul[i + 1] = (src[i + 1]! / 255) * a;
    premul[i + 2] = (src[i + 2]! / 255) * a;
    premul[i + 3] = a;
  }

  let topOpaque = true;
  let bottomOpaque = true;
  const topEdgeY = smearRadius;
  const bottomEdgeY = smearRadius + shownH - 1;
  for (let x = 0; x < rawW; x += 1) {
    if (src[(topEdgeY * rawW + x) * 4 + 3]! < 250) topOpaque = false;
    if (src[(bottomEdgeY * rawW + x) * 4 + 3]! < 250) bottomOpaque = false;
    if (!topOpaque && !bottomOpaque) break;
  }
  const clampEdges = topOpaque && bottomOpaque;
  const yStart = clampEdges ? topEdgeY : 0;
  const yEnd = clampEdges ? bottomEdgeY : rawH - 1;

  const out = new Uint8Array(rawW * rawH * 4);
  let minX = rawW;
  let minY = rawH;
  let maxX = -1;
  let maxY = -1;
  for (let y = yStart; y <= yEnd; y += 1) {
    for (let x = 0; x < rawW; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let s = -halfSteps; s <= halfSteps; s += 1) {
        let sy = y + s;
        if (clampEdges) {
          if (sy < topEdgeY) sy = topEdgeY;
          else if (sy > bottomEdgeY) sy = bottomEdgeY;
        } else if (sy < 0 || sy >= rawH) {
          continue;
        }
        const w = weights[s + halfSteps]!;
        const idx = (sy * rawW + x) * 4;
        r += w * premul[idx]!;
        g += w * premul[idx + 1]!;
        b += w * premul[idx + 2]!;
        a += w * premul[idx + 3]!;
      }
      const aByte = Math.min(255, Math.round(a * 255));
      if (aByte > 0) {
        const outIdx = (y * rawW + x) * 4;
        out[outIdx] = Math.min(aByte, Math.round(r * 255));
        out[outIdx + 1] = Math.min(aByte, Math.round(g * 255));
        out[outIdx + 2] = Math.min(aByte, Math.round(b * 255));
        out[outIdx + 3] = aByte;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return undefined;
  const trimW = maxX - minX + 1;
  const trimH = maxY - minY + 1;
  const trimmed = new Uint8Array(trimW * trimH * 4);
  for (let y = 0; y < trimH; y += 1) {
    const srcStart = ((minY + y) * rawW + minX) * 4;
    trimmed.set(out.subarray(srcStart, srcStart + trimW * 4), y * trimW * 4);
  }

  return {
    texture: new Texture({
      source: new BufferImageSource({
        width: trimW,
        height: trimH,
        resource: trimmed,
        format: "rgba8unorm",
        alphaMode: "premultiplied-alpha",
        scaleMode: "linear",
        autoGenerateMipmaps: false,
      }),
    }),
    offsetX: minX - rawW / 2,
    offsetY: minY - rawH / 2,
    width: trimW,
    height: trimH,
  };
}

/**
 * Builds one pre-baked premultiplied additive halo texture (`A = 0`) from a decoded
 * symbol bitmap so `symbols` win presentation draws soft glows in the normal sprite batch
 * without creating canvases, shaders, or textures during a round.
 */
function buildSymbolGlow(bitmap: ImageBitmap): SymbolGlow | undefined {
  if (
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    (typeof OffscreenCanvas === "undefined" && typeof document === "undefined")
  ) {
    return undefined;
  }
  const { coreWidth, coreHeight, padX, padY, width, height } =
    symbolGlowDimensions(bitmap.width, bitmap.height);

  const ctx =
    typeof OffscreenCanvas !== "undefined"
      ? new OffscreenCanvas(width, height).getContext("2d")
      : (() => {
          const canvas = document.createElement("canvas");
          canvas.width = width;
          canvas.height = height;
          return canvas.getContext("2d");
        })();
  if (!ctx) return undefined;
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(bitmap, padX, padY, coreWidth, coreHeight);
  const { data } = ctx.getImageData(0, 0, width, height);

  const count = width * height;
  const src = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const a = data[i * 4 + 3]! / 255;
    if (a <= 0) continue;
    const r = data[i * 4]!;
    const g = data[i * 4 + 1]!;
    const b = data[i * 4 + 2]!;
    // Blend symbol hue with warm sunlit gold so dark symbols also emit a clear soft halo.
    const hr = Math.min(255, (r * 0.5 + 255 * 0.5) * 1.12 + 24);
    const hg = Math.min(255, (g * 0.5 + 224 * 0.5) * 1.12 + 20);
    const hb = Math.min(255, (b * 0.5 + 148 * 0.5) * 1.12 + 12);
    src[i * 3] = hr * a;
    src[i * 3 + 1] = hg * a;
    src[i * 3 + 2] = hb * a;
  }

  const radius = Math.max(3, Math.min(padX, padY) - 2);
  const sigma = Math.max(1.5, radius * 0.48);
  const kernel = new Float32Array(radius * 2 + 1);
  let kSum = 0;
  for (let d = -radius; d <= radius; d++) {
    const w = Math.exp(-(d * d) / (2 * sigma * sigma));
    kernel[d + radius] = w;
    kSum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i]! /= kSum;

  const tmp = new Float32Array(count * 3);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let d = -radius; d <= radius; d++) {
        const sx = Math.min(width - 1, Math.max(0, x + d));
        const w = kernel[d + radius]!;
        const idx = (row + sx) * 3;
        r += src[idx]! * w;
        g += src[idx + 1]! * w;
        b += src[idx + 2]! * w;
      }
      const out = (row + x) * 3;
      tmp[out] = r;
      tmp[out + 1] = g;
      tmp[out + 2] = b;
    }
  }

  const rgba = new Uint8Array(count * 4);
  const gain = 1.15;
  for (let y = 0; y < height; y++) {
    const edgeY = Math.min(1, y / 2, (height - 1 - y) / 2);
    for (let x = 0; x < width; x++) {
      const edgeX = Math.min(1, x / 2, (width - 1 - x) / 2);
      const edge = Math.min(edgeX, edgeY);
      if (edge <= 0) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let d = -radius; d <= radius; d++) {
        const sy = Math.min(height - 1, Math.max(0, y + d));
        const w = kernel[d + radius]!;
        const idx = (sy * width + x) * 3;
        r += tmp[idx]! * w;
        g += tmp[idx + 1]! * w;
        b += tmp[idx + 2]! * w;
      }
      const out = (y * width + x) * 4;
      const factor = gain * edge;
      rgba[out] = Math.min(255, Math.round(r * factor));
      rgba[out + 1] = Math.min(255, Math.round(g * factor));
      rgba[out + 2] = Math.min(255, Math.round(b * factor));
      // A = 0 with premultiplied-alpha blends additively under normal blend mode.
      rgba[out + 3] = 0;
    }
  }

  return {
    texture: new Texture({
      source: new BufferImageSource({
        width,
        height,
        resource: rgba,
        format: "rgba8unorm",
        alphaMode: "premultiplied-alpha",
        scaleMode: "linear",
        autoGenerateMipmaps: false,
      }),
    }),
    coreWidth,
    coreHeight,
    padX,
    padY,
  };
}

function checkSize(
  id: string,
  actual: { width: number; height: number },
  expected: { width: number; height: number },
) {
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error(
      `The image "${id}" is ${actual.width} by ${actual.height}, not ${expected.width} by ${expected.height}.`,
    );
  }
}

function imagesIn({ image, children }: SceneElement): SceneImage[] {
  return [...(image ? [image] : []), ...children.flatMap(imagesIn)];
}

function isEmptyBitmap(bitmap: ImageBitmap, bytes: Uint8Array): boolean {
  // Completely transparent stand-in PNGs compress well below 4 KB; skip scanning large art.
  if (bytes.byteLength > 4096 || typeof OffscreenCanvas === "undefined") {
    return false;
  }
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
  for (let i = 3; i < data.length; i += 4) {
    if (data[i]! > 0) return false;
  }
  return true;
}

async function decode(bytes: Uint8Array<ArrayBuffer>) {
  const resource = await createImageBitmap(new Blob([bytes]), {
    premultiplyAlpha: "premultiply",
    colorSpaceConversion: "none",
  });
  try {
    const empty = isEmptyBitmap(resource, bytes);
    const texture = new Texture({
      source: new ImageSource({
        resource,
        alphaMode: "premultiplied-alpha",
        // For a window that is much smaller than the scene.
        autoGenerateMipmaps: true,
      }),
    });
    return { texture, empty };
  } catch (error) {
    resource.close();
    throw error;
  }
}

async function decodeMask(
  imageId: string,
  clip: Clip,
  assets: Assets,
): Promise<CroppedMask> {
  const bytes = assets.image(imageId);
  const bitmap = await createImageBitmap(new Blob([bytes]), {
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
  });
  try {
    const { width, height } = clip.size;
    checkSize(imageId, bitmap, clip.size);
    const context = new OffscreenCanvas(width, height).getContext("2d");
    if (!context) throw new Error("There is no 2D canvas.");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const pixels = new Uint8Array(
      data.buffer,
      data.byteOffset,
      data.byteLength,
    );
    // Keep the complete mask in its own local coordinates so moving a scene element
    // that began outside the scene bounds never loses mask pixels, then crop empty margins.
    const coverage = coveragePicture(
      { ...clip, transform: identity },
      clip.size,
      new Map([[imageId, pixels]]),
    );
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
      const row = y * width * 4;
      for (let x = 0; x < width; x++) {
        if (coverage[row + x * 4]! > 0) {
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) {
      return {
        texture: new Texture({
          source: new BufferImageSource({
            width: 1,
            height: 1,
            resource: new Uint8Array(4),
            format: "rgba8unorm",
            scaleMode: "nearest",
          }),
        }),
        offset: { x: 0, y: 0 },
        fullSize: clip.size,
      };
    }
    const cropX = Math.max(0, minX - 1);
    const cropY = Math.max(0, minY - 1);
    const cropW = Math.min(width, maxX + 2) - cropX;
    const cropH = Math.min(height, maxY + 2) - cropY;
    const cropped = new Uint8Array(cropW * cropH * 4);
    for (let y = 0; y < cropH; y++) {
      const srcStart = ((cropY + y) * width + cropX) * 4;
      cropped.set(
        coverage.subarray(srcStart, srcStart + cropW * 4),
        y * cropW * 4,
      );
    }
    return {
      texture: new Texture({
        source: new BufferImageSource({
          width: cropW,
          height: cropH,
          resource: cropped,
          format: "rgba8unorm",
          scaleMode: "nearest",
        }),
      }),
      offset: { x: cropX, y: cropY },
      fullSize: clip.size,
    };
  } finally {
    bitmap.close();
  }
}
