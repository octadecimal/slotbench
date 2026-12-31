import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { BuiltScene } from "@slotbench/scene";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import sharp from "sharp";
import { sampleOpening } from "../make-game/sample-pictures.ts";

const ink = (data: Buffer, at: number) =>
  data[at]! >= 115 && data[at + 1]! <= 95 && data[at + 2]! >= 95;

export async function cutPicture(
  file: string,
  cut: { x: number; y: number; width: number; height: number },
  mask = false,
) {
  const { data, info } = await sharp(file)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  for (let y = cut.y; y < cut.y + cut.height; y++) {
    for (let x = cut.x; x < cut.x + cut.width; x++) {
      const at = 4 * (y * info.width + x);
      if (mask) data.fill(0, at, at + 3);
      else data[at + 3] = 0;
    }
  }
  return sharp(data, {
    raw: { width: info.width, height: info.height, channels: 4 },
  })
    .png()
    .toBuffer();
}

/** Full-cell pictures let the browser show where symbols can reach. */
export async function tileReels(folder: string, tiles: "cell" | "shadow") {
  const sceneFile = join(folder, "scene", "scene.json");
  const manifestFile = join(folder, "assets", "manifest.json");
  const scene = BuiltScene.parse(JSON.parse(await readFile(sceneFile, "utf8")));
  const manifest = assetManifestSchema.parse(
    JSON.parse(await readFile(manifestFile, "utf8")),
  );
  if (!scene.symbols?.length)
    throw new Error("Sample Six has no pictures to replace.");
  const variants = new Map(
    scene.variants.map((variant) => [variant.id, variant]),
  );
  const largest = Math.ceil(
    Math.max(
      ...scene.symbols.map(({ shadow, scale, variantId }) => {
        const art = variants.get(variantId)!.crop.output;
        if (!shadow)
          throw new Error("The Sample Six proof needs each symbol's shadow.");
        const blur = variants.get(shadow.variantId)!.crop.output;
        return (
          Math.max(blur.width, blur.height) *
          Math.min(100 / art.width, 90 / art.height) *
          (scale ?? 1)
        );
      }),
    ),
  );
  const shadowSize = Math.max(112, largest);
  const size =
    tiles === "cell"
      ? { width: 100, height: 90 }
      : { width: shadowSize, height: shadowSize };
  const scale = Math.max(size.width / 100, size.height / 90);
  const oldAssets = new Set(
    scene.symbols.flatMap(({ assetId, shadow }) =>
      shadow ? [assetId, shadow.assetId] : [assetId],
    ),
  );
  scene.variants = scene.variants.filter(
    ({ assetId }) => !oldAssets.has(assetId),
  );
  scene.symbols = await Promise.all(
    scene.symbols.map(async ({ id, name }, index) => {
      const tile = `proof-${id}`;
      const file = `images/${tile}.png`;
      scene.variants.push({
        id: tile,
        assetId: tile,
        sourceId: tile,
        crop: { source: size, region: { ...size, x: 0, y: 0 }, output: size },
        pivot: { x: size.width / 2, y: size.height / 2 },
      });
      manifest.images[tile] = { levels: [{ file }] };
      await sharp({
        create: {
          ...size,
          channels: 4,
          background: {
            r: 254 - index * 8,
            g: 0,
            b: 204 + index * 10,
            alpha: 1,
          },
        },
      })
        .png()
        .toFile(join(folder, "assets", file));
      return { id, name, assetId: tile, variantId: tile, scale };
    }),
  );
  await writeFile(sceneFile, JSON.stringify(scene));
  await writeFile(manifestFile, JSON.stringify(manifest));
}

export async function measureReelPicture(
  page: Page,
  layout: "landscape" | "portrait",
) {
  const { width, height, x, y, scale } =
    layout === "landscape"
      ? { width: 1200, height: 675, x: 120, y: 60, scale: 1 }
      : { width: 480, height: 800, x: -120, y: 190, scale: 0.75 };
  const truth = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${sampleOpening(x, y, scale)}</svg>`,
    ),
  )
    .raw()
    .toBuffer();
  const interior: number[] = [];
  const exterior: number[] = [];
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const at = y * width + x;
      const alpha = truth[4 * at + 3];
      if (alpha !== 0 && alpha !== 255) continue;
      let solid = true;
      for (let dy = -2; dy <= 2 && solid; dy++) {
        for (let dx = -2; dx <= 2 && solid; dx++) {
          solid = truth[4 * (at + dy * width + dx) + 3] === alpha;
        }
      }
      if (solid) (alpha === 255 ? interior : exterior).push(at);
    }
  }
  return async () => {
    const shot = await page.locator("canvas").screenshot();
    const { data, info } = await sharp(shot)
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    if (info.width !== width || info.height !== height)
      throw new Error(`Expected ${width} × ${height} reel proof.`);
    return {
      lip: exterior.filter((at) => ink(data, 3 * at)).length,
      gap: interior.filter((at) => !ink(data, 3 * at)).length,
      covered: interior.length,
      stripe: interior
        .filter((_, i) => i % 351 === 0)
        .map((at) => data[3 * at])
        .join(","),
    };
  };
}

/** Points in the flat ink of the original pictures, in the sample artist's coordinates. */
export async function compareRestPicture(
  page: Page,
  folder: string,
  layout: "landscape" | "portrait",
) {
  const tall = layout === "portrait";
  const frame = tall ? { x: -120, y: 190, s: 0.75 } : { x: 120, y: 60, s: 1 };
  const figure = tall ? { x: 33, y: 490, s: 0.6 } : { x: 892, y: 230, s: 1 };
  const plant = tall
    ? { x: 343, y: 455, s: 117 / 170 }
    : { x: 200, y: 205, s: 1 };
  const absolute = { x: 0, y: 0, s: 1 };
  const checks: { file: string; u: number; v: number; x: number; y: number }[] =
    [];
  const mark = (file: string, u: number, v: number, place: typeof absolute) => {
    checks.push({
      file,
      u,
      v,
      x: Math.floor(place.x + (u + 0.5) * place.s),
      y: Math.floor(place.y + (v + 0.5) * place.s),
    });
  };
  mark(layout + "-background", 8, 8, absolute);
  mark("frame", 480, 64, frame);
  mark("gardener", 75, 125, figure);
  mark("plant", 85, 190, plant);
  const resting = [
    ["low-2", "low-3", "low-3", "low-2", "top"],
    ["low-3", "low-1", "high-1", "low-3", "high-2"],
    ["high-1", "high-1", "low-1", "high-2", "low-2"],
  ];
  for (const [row, ids] of resting.entries()) {
    for (const [column, id] of ids.entries()) {
      const scale = 0.7875 * frame.s;
      const x = frame.x + (280 + 100 * column) * frame.s - 48 * scale;
      const y = frame.y + (125 + 90 * row) * frame.s - 48 * scale;
      for (const [u, v] of [
        [48, 48],
        [48, 30],
        [48, 66],
        [32, 55],
        [64, 55],
      ] as const)
        mark(id, u, v, { x, y, s: scale });
    }
  }
  const shot = await page.locator("canvas").screenshot();
  const {
    data,
    info: { width },
  } = await sharp(shot)
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { readFile } = await import("node:fs/promises");
  const loadPicture = async (file: string) => {
    const primary = join(folder, "assets", "images", "pictures", file + ".png");
    try {
      return await sharp(await readFile(primary))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    } catch {
      const figurePath = join(
        folder,
        "assets",
        "images",
        "figures",
        `piece-${file}-1.png`,
      );
      return await sharp(await readFile(figurePath))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    }
  };
  const images = new Map(
    await Promise.all(
      [...new Set(checks.map(({ file }) => file))].map(
        async (file) => [file, await loadPicture(file)] as const,
      ),
    ),
  );
  const differences = [];
  let compared = 0;
  for (const { file, u, v, x, y } of checks) {
    const { data: pixels, info } = images.get(file)!;
    const point = 4 * (v * info.width + u);
    const color = pixels.subarray(point, point + 4);
    const flat = [-1, 0, 1].every((dy) =>
      [-1, 0, 1].every((dx) => {
        const neighbor = point + 4 * (dy * info.width + dx);
        return color.equals(pixels.subarray(neighbor, neighbor + 4));
      }),
    );
    if (!flat || color[3] !== 255) continue;
    compared++;
    const at = 3 * (y * width + x);
    if (
      !color
        .subarray(0, 3)
        .every((value, i) => Math.abs(value - data[at + i]!) <= 12)
    )
      differences.push({ file, x, y });
  }
  return { compared, differences };
}
