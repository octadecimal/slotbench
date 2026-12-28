import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  BuiltScene,
  clipCoverage,
  drawScene,
  pixelAt,
  transformPoint,
  type Sprite,
} from "@slotbench/scene";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import sharp from "sharp";
import type { Size } from "./pictures.ts";
import { layouts, png, raster, type Raster } from "./reel-pictures.ts";

export async function readMadeScene(folder: string) {
  const document = BuiltScene.parse(
    JSON.parse(await readFile(join(folder, "scene/scene.json"), "utf8")),
  );
  const manifest = assetManifestSchema.parse(
    JSON.parse(await readFile(join(folder, "assets/manifest.json"), "utf8")),
  );
  const images = new Map(
    await Promise.all(
      Object.entries(manifest.images).map(async ([id, { levels }]) => {
        return [
          id,
          await raster(join(folder, "assets", levels[0]!.file)),
        ] as const;
      }),
    ),
  );
  return { document, images };
}

export function compose(
  size: Size,
  sprites: readonly Sprite[],
  images: ReadonlyMap<string, Raster>,
) {
  const output = Buffer.alloc(size.width * size.height * 4);
  const pixels = new Map([...images].map(([id, { data }]) => [id, data]));
  for (const sprite of sprites) {
    const image = images.get(sprite.imageId);
    if (!image) throw new Error("Missing capture image " + sprite.imageId);
    const locate = pixelAt(sprite.transform);
    const clip = sprite.clip ? clipCoverage(sprite.clip, pixels) : () => 1;
    const tint = Number.parseInt(sprite.tint.slice(1), 16);
    const channels = [tint >> 16, (tint >> 8) & 255, tint & 255];
    const corners = [0, sprite.size.width].flatMap((x) =>
      [0, sprite.size.height].map((y) =>
        transformPoint(sprite.transform, { x, y }),
      ),
    );
    const left = Math.max(
      0,
      Math.floor(Math.min(...corners.map(({ x }) => x))),
    );
    const right = Math.min(
      size.width,
      Math.ceil(Math.max(...corners.map(({ x }) => x))),
    );
    const top = Math.max(0, Math.floor(Math.min(...corners.map(({ y }) => y))));
    const bottom = Math.min(
      size.height,
      Math.ceil(Math.max(...corners.map(({ y }) => y))),
    );
    for (let y = top; y < bottom; y++) {
      for (let x = left; x < right; x++) {
        const point = { x: x + 0.5, y: y + 0.5 };
        const { u, v } = locate(point);
        if (u < 0 || v < 0 || u >= sprite.size.width || v >= sprite.size.height)
          continue;
        const from =
          4 *
          (Math.floor((v * image.height) / sprite.size.height) * image.width +
            Math.floor((u * image.width) / sprite.size.width));
        const opacity =
          (image.data[from + 3]! / 255) * clip(point) * sprite.opacity;
        if (opacity === 0) continue;
        const to = 4 * (y * size.width + x);
        const behind = (output[to + 3]! / 255) * (1 - opacity);
        const total = opacity + behind;
        for (const [channel, color] of channels.entries()) {
          const ink = (image.data[from + channel]! * color) / 255;
          output[to + channel] = Math.round(
            (ink * opacity + output[to + channel]! * behind) / total,
          );
        }
        output[to + 3] = Math.round(total * 255);
      }
    }
  }
  return output;
}

async function capture(folder: string, output: string) {
  const { document, images } = await readMadeScene(folder);
  await mkdir(output, { recursive: true });
  for (const layout of layouts) {
    const { size } = document.layouts[layout]!;
    for (const look of [undefined, "second"]) {
      const { nodes, sprites } = drawScene(document, 0, { layout, look });
      const text: string[] = [];
      for (const [id, title, value] of [
        ["balance", "Balance", "1,000.00"],
        ["bet", "Bet", "1.00"],
        ["win", "Win", "0.00"],
      ]) {
        for (const [part, word, font, color] of [
          ["label", title, 24, "#a9c6c0"],
          ["value", value, 34, "#ffffff"],
        ] as const) {
          const {
            world: { a, d, tx, ty },
          } = nodes.get(`${id}-${part}`)!;
          text.push(
            `<text font-family="sans-serif" font-weight="600" font-size="${font}" fill="${color}" text-anchor="middle" dominant-baseline="central" transform="translate(${tx} ${ty}) scale(${a} ${d})">${word}</text>`,
          );
        }
      }
      const labels = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size.width}" height="${size.height}">${text.join("")}</svg>`,
      );
      const rgba = compose(size, sprites, images);
      await sharp(rgba, { raw: { ...size, channels: 4 } })
        .composite([{ input: labels }])
        .png(png)
        .toFile(join(output, `${layout}-${look ?? "normal"}.png`));
    }
  }
}

if (import.meta.main) {
  const [folder, output] = process.argv.slice(2);
  if (!folder || !output)
    throw new Error("Supply the made game and captures folders.");
  await capture(folder, output);
}
