import { coveragePicture, type Clip } from "@slotbench/scene";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import { BufferImageSource, ImageSource, Texture } from "pixi.js";
import type { Scene, SceneElement, SceneImage } from "../../scene/index.ts";
import { identity } from "../../scene/matrix.ts";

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
  // Several images may be one file.
  const decoded = new Map<Uint8Array, Texture>();
  const reelMasks = new Map<string, Texture>();
  const close = () => {
    for (const texture of decoded.values()) {
      const image = texture.source.resource as ImageBitmap;
      texture.destroy(true);
      // Pixi does not close it.
      image.close();
    }
    for (const texture of reelMasks.values()) {
      texture.destroy(true);
    }
  };
  const textures = new Map<string, Texture>();
  try {
    for (const { id, width, height } of images) {
      let texture = textures.get(id);
      if (!texture) {
        const bytes = assets.image(id);
        texture = decoded.get(bytes) ?? (await decode(bytes));
        decoded.set(bytes, texture);
        textures.set(id, texture);
      }
      checkSize(id, texture, { width, height });
    }
    for (const { reelClip } of layouts) {
      const id = reelClip?.imageId;
      if (!reelClip || id === undefined) continue;
      const texture =
        reelMasks.get(id) ?? (await decodeMask(id, reelClip, assets));
      reelMasks.set(id, texture);
      checkSize(id, texture, reelClip.size);
    }
  } catch (error) {
    close();
    throw error;
  }

  /**
   * Loads and decodes optional animation-only pictures for one scene. If any fails to
   * fetch or decode, newly created bitmaps are closed before rethrowing.
   */
  const decodeExtra = async (
    ids: Iterable<string>,
    fetchImage: (id: string) => Promise<Uint8Array<ArrayBuffer>>,
  ) => {
    const addedDecoded = new Map<Uint8Array, Texture>();
    const addedTextures = new Map<string, Texture>();
    try {
      for (const id of ids) {
        if (textures.has(id) || addedTextures.has(id)) continue;
        const bytes = await fetchImage(id);
        let texture = decoded.get(bytes) ?? addedDecoded.get(bytes);
        if (!texture) {
          try {
            texture = await decode(bytes);
          } catch (cause) {
            throw new Error(
              `Could not decode animation picture "${id}": ${cause instanceof Error ? cause.message : String(cause)}`,
              { cause },
            );
          }
          addedDecoded.set(bytes, texture);
        }
        addedTextures.set(id, texture);
      }
      for (const [bytes, texture] of addedDecoded) decoded.set(bytes, texture);
      for (const [id, texture] of addedTextures) textures.set(id, texture);
    } catch (error) {
      for (const texture of addedDecoded.values()) {
        const image = texture.source.resource as ImageBitmap;
        texture.destroy(true);
        image.close();
      }
      throw error;
    }
  };

  return { textures, reelMasks, close, decodeExtra };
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

async function decode(bytes: Uint8Array<ArrayBuffer>) {
  const resource = await createImageBitmap(new Blob([bytes]), {
    premultiplyAlpha: "premultiply",
    colorSpaceConversion: "none",
  });
  return new Texture({
    source: new ImageSource({
      resource,
      alphaMode: "premultiplied-alpha",
      // For a window that is much smaller than the scene.
      autoGenerateMipmaps: true,
    }),
  });
}

async function decodeMask(imageId: string, clip: Clip, assets: Assets) {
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
    // that began outside the scene bounds never loses mask pixels.
    const coverage = coveragePicture(
      { ...clip, transform: identity },
      clip.size,
      new Map([[imageId, pixels]]),
    );
    return new Texture({
      source: new BufferImageSource({
        ...clip.size,
        resource: coverage,
        format: "rgba8unorm",
        scaleMode: "nearest",
      }),
    });
  } finally {
    bitmap.close();
  }
}
