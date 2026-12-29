import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const pocketLines = join(repoRoot, "libs", "mechanaria", "games", "pocket-lines");
const animaticaRequire = createRequire(
  join(repoRoot, "apps", "animatica", "package.json"),
);
const sharp = animaticaRequire("sharp");

const { openSceneFolder } = await import(
  pathToFileURL(join(repoRoot, "apps", "animatica", "server", "scene-folder.ts"))
    .href,
);
const { readGameFolder } = await import(
  pathToFileURL(
    join(
      repoRoot,
      "libs",
      "mechanaria",
      "engine",
      "game-folder",
      "src",
      "index.ts",
    ),
  ).href,
);

async function makePng(width, height, r, g, b) {
  return sharp({
    create: { width, height, channels: 4, background: { r, g, b, alpha: 1 } },
  })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function copyPocketLines() {
  const tempRepo = await mkdtemp(join(tmpdir(), "animatica-mechanaria-"));
  const copy = join(tempRepo, "games", "pocket-lines");
  await mkdir(copy, { recursive: true });
  for (const entry of ["game.json", "scene", "assets", "math"]) {
    await cp(join(pocketLines, entry), join(copy, entry), { recursive: true });
  }
  return { tempRepo, copy };
}

test("Mechanaria reads Pocket Lines after Animatica adds a picture, replaces a picture, and saves with unknown files in the folder", async (t) => {
  const { tempRepo, copy } = await copyPocketLines();
  t.after(() => rm(tempRepo, { recursive: true, force: true }));

  // Place unknown pre-existing files (including Animatica-pattern and motion-pattern names)
  // AND another manifest ID referencing an Animatica-named delivery file before Animatica opens.
  const preMotion = join(copy, "scene", "motion-deadbeef.json");
  await writeFile(preMotion, '{"preExisting":true}\n', "utf8");
  const prePng = await makePng(32, 32, 30, 60, 90);
  const preArt = join(copy, "scene", "art", "animatica-unknown-12345678.png");
  const preDelivery = join(
    copy,
    "assets",
    "images",
    "animatica-unknown-12345678.png",
  );
  await writeFile(preArt, prePng);
  await writeFile(preDelivery, prePng);

  const manifestPath = join(copy, "assets", "manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  manifest.images["external-alias"] = {
    levels: [{ file: "images/animatica-unknown-12345678.png" }],
  };
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  const store = await openSceneFolder(tempRepo, copy);
  const opened = await store.open();

  // 1. Save with no edits while unknown files stand in the folder -> Mechanaria still reads cleanly!
  const unchanged = await store.saveAnimations({
    revision: opened.revision,
    motion: opened.motion,
    pictures: [],
    fitted: [],
  });
  assert.equal(unchanged.ok, true, "unchanged save should succeed");
  const afterUnchanged = await readGameFolder(copy);
  assert.ok(
    afterUnchanged.files.has("assets/images/animatica-unknown-12345678.png"),
    "pre-existing referenced delivery file must survive unchanged save",
  );

  // 2. Add a picture + clip -> Mechanaria reads cleanly!
  const addedPng = await makePng(64, 64, 240, 140, 40);
  const added = await store.addPictures({
    revision: unchanged.revision,
    pictures: [{ subject: { kind: "scene" }, png: addedPng }],
    motion: {
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "effect",
          id: "sparkle",
          name: "Sparkle",
          place: { kind: "screen" },
          length: 1000,
          recipe: {
            kind: "glow",
            color: 0xffd700,
            opacity: 0.9,
            radius: 24,
          },
        },
      ],
    },
  });
  assert.equal(added.ok, true, "addPictures should succeed");
  const addedId = added.added[0].id;
  const afterAdd = await readGameFolder(copy);
  assert.ok(Object.hasOwn(afterAdd.manifest.images, addedId));
  assert.ok(afterAdd.files.has(`assets/images/${addedId}.png`));
  assert.ok(afterAdd.files.has("assets/images/animatica-unknown-12345678.png"));

  // 3. Replace a symbol picture -> Mechanaria reads cleanly!
  const replacementPng = await makePng(320, 320, 220, 20, 60);
  const replaced = await store.replacePicture({
    revision: added.revision,
    target: { kind: "symbol", id: "cherry" },
    expectedPictureId: "cherry-1",
    png: replacementPng,
  });
  assert.equal(replaced.ok, true, "replacePicture should succeed");
  const replacedId = replaced.pictureId;

  const afterReplace = await readGameFolder(copy);
  assert.ok(Object.hasOwn(afterReplace.manifest.images, replacedId));
  assert.ok(afterReplace.files.has(`assets/images/${replacedId}.png`));
  assert.ok(
    afterReplace.files.has("assets/images/animatica-unknown-12345678.png"),
  );
  assert.equal(
    await readFile(preMotion, "utf8"),
    '{"preExisting":true}\n',
    "pre-existing unknown motion file must survive saves",
  );
});
