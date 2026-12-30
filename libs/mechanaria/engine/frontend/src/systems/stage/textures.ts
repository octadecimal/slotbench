import { coveragePicture, type Clip } from "@slotbench/scene";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import { BufferImageSource, ImageSource, Texture } from "pixi.js";
import type { Scene, SceneElement, SceneImage } from "../../scene/index.ts";
import { identity } from "../../scene/matrix.ts";

export interface CroppedMask {
  readonly texture: Texture;
  readonly offset: { readonly x: number; readonly y: number };
  readonly fullSize: { readonly width: number; readonly height: number };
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
    const addedTextures = new Map<
      string,
      { texture: Texture; empty: boolean }
    >();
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
        addedTextures.set(id, entry);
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
      for (const [id, entry] of addedTextures) {
        if (!textures.has(id)) {
          const committed = [...decoded.values()].find(
            (e) => e === entry || e.texture === entry.texture,
          );
          const resolved = committed ?? entry;
          if (!resolved.texture.destroyed) {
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

  return {
    textures,
    emptyImages: emptyImages as ReadonlySet<string>,
    reelMasks,
    close,
    decodeExtra,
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
