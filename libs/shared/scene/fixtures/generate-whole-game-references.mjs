import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { BuiltScene, drawScene } from "../dist/index.js";
import { portraitRowsFixture } from "../test-support/portrait-rows.ts";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..", "..", "..", "..");
const require = createRequire(
  join(repoRoot, "apps", "scenaria", "package.json"),
);
const sharp = require("sharp");
const { composite } = await import(
  pathToFileURL(join(repoRoot, "libs", "scenaria", "scene", "index.ts")).href
);

const doc = BuiltScene.parse(
  JSON.parse(readFileSync(join(here, "whole-game.json"), "utf8")),
);
const files = JSON.parse(
  readFileSync(join(here, "whole-game-images.json"), "utf8"),
);
const images = new Map();
for (const [id, file] of Object.entries(files)) {
  const { data } = await sharp(join(here, file))
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  images.set(id, new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
}

const targets = [
  { layout: "landscape", look: undefined, file: "whole-game-landscape.png" },
  {
    layout: "landscape",
    look: "bonus",
    file: "whole-game-landscape-bonus.png",
  },
  { layout: "portrait", look: undefined, file: "whole-game-portrait.png" },
  { layout: "portrait", look: "bonus", file: "whole-game-portrait-bonus.png" },
];

const portraitRows = ["none", "lamp", "night"].map((lighting) => ({
  layout: "portrait",
  look: undefined,
  file: `whole-game-portrait-rows-${lighting}.png`,
  scene: portraitRowsFixture(doc, lighting),
}));
const selected = process.argv.includes("--portrait-rows")
  ? portraitRows
  : [...targets, ...portraitRows];

for (const { layout, look, file, scene = doc } of selected) {
  const { sprites, smooth } = drawScene(
    scene,
    0,
    look ? { layout, look } : { layout },
  );
  const { size } =
    layout === "portrait" ? scene.layouts.portrait : scene.layouts.landscape;
  const rgba = composite(size, sprites, images, smooth);
  await sharp(rgba, { raw: { ...size, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toFile(join(here, file));
  console.log(`wrote ${file} (${size.width}x${size.height})`);
}
