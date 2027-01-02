import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { assetManifestSchema } from "mechanaria-engine-core/systems/frontend/assets";
import {
  motionChecksum,
  motionFileName,
  type MotionDocument,
} from "mechanaria-engine-frontend/motion";
import { afterEach, beforeEach, expect, it } from "vitest";
import { readGameFolder } from "./index.ts";

const games = new URL("../../../games/", import.meta.url);
const pocket = fileURLToPath(new URL("pocket-lines/", games));
const sample = fileURLToPath(new URL("sample-six/", games));
let temp: string;
let folder: string;

beforeEach(async () => {
  temp = await mkdtemp(join(tmpdir(), "mechanaria ü "));
  folder = join(temp, "a game");
  await mkdir(folder);
  await Promise.all(
    ["game.json", "scene", "assets", "math"].map((part) =>
      cp(join(pocket, part), join(folder, part), { recursive: true }),
    ),
  );
});

afterEach(async () => rm(temp, { recursive: true }));

it("reads the same game in two places and leaves the archive and extra files private", async () => {
  await writeFile(join(folder, "extra.txt"), "extra");
  const opened = await readGameFolder(folder);
  const original = await readGameFolder(pocket);
  expect(opened.game.title).toBe("Pocket Lines");
  expect(opened.scene.id).toBe(Object.keys(opened.game.scenes)[0]);
  expect(opened.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  expect(opened.fingerprint).toBe(original.fingerprint);
  expect([...opened.rounds.keys()].sort()).toEqual([
    "largest-win",
    "loss",
    "win",
  ]);
  expect([...opened.files.keys()]).toEqual(
    expect.arrayContaining([
      "game.json",
      "scene/scene.json",
      "assets/manifest.json",
      "math/facts.json",
    ]),
  );
  expect(
    [...opened.files.keys()].every(
      (file) =>
        !file.endsWith(".tar") &&
        file !== "extra.txt" &&
        file !== "math/identity.json",
    ),
  ).toBe(true);
});

it("names a nonexistent folder and a file given as a folder", async () => {
  await expect(readGameFolder(join(temp, "missing"))).rejects.toThrow(
    "missing",
  );
  await expect(readGameFolder(join(folder, "game.json"))).rejects.toThrow(
    "folder",
  );
});

it("reports two separate faults together", async () => {
  await writeFile(join(folder, "game.json"), "{");
  await rm(join(folder, "assets/images/table.png"));
  await expect(readGameFolder(folder)).rejects.toThrow(
    /game\.json:[\s\S]*assets\/images\/table\.png:/,
  );
});

it("refuses a picture linked outside the folder", async () => {
  const source = join(temp, "outside");
  await mkdir(source);
  const images = join(folder, "assets/images");
  await cp(images, source, { recursive: true });
  await rm(images, { recursive: true });
  await symlink(source, images, "junction");
  await expect(readGameFolder(folder)).rejects.toThrow(
    /assets\/images\/table\.png:.*outside/,
  );
});

it("names a picture of the wrong size", async () => {
  const small = await readFile(join(folder, "assets/images/clear.png"));
  await writeFile(join(folder, "assets/images/table.png"), small);
  await expect(readGameFolder(folder)).rejects.toThrow(
    /assets\/images\/table\.png:.*pixels/,
  );
});

it("names a scene of another revision", async () => {
  const path = join(folder, "scene/scene.json");
  const scene = (await readFile(path, "utf8")).replace(
    /"revisionId": "[^"]+"/,
    '"revisionId": "a-different-revision"',
  );
  await writeFile(path, scene);
  await expect(readGameFolder(folder)).rejects.toThrow(
    /scene\/scene\.json:.*revision/,
  );
});

it("names the archive when it is damaged and its checksum differs", async () => {
  await writeFile(join(folder, "math/pocket-lines.tar"), "damaged");
  await expect(readGameFolder(folder)).rejects.toThrow(
    /math\/pocket-lines\.tar:.*damaged[\s\S]*math\/pocket-lines\.tar:.*checksum/,
  );
});

it("refuses an intact archive with a different pinned checksum", async () => {
  const path = join(folder, "math/identity.json");
  const identity = (await readFile(path, "utf8")).replace(
    /"sha256": "[a-f0-9]+"/,
    `"sha256": "${"0".repeat(64)}"`,
  );
  await writeFile(path, identity);
  await expect(readGameFolder(folder)).rejects.toThrow(
    /math\/pocket-lines\.tar:.*checksum/,
  );
});

it("accepts the Sample Six folder copied by hand", async () => {
  const made = join(temp, "Sample Six");
  await mkdir(made);
  await Promise.all(
    ["game.json", "scene", "assets", "math"].map((part) =>
      cp(join(sample, part), join(made, part), { recursive: true }),
    ),
  );
  const opened = await readGameFolder(made);
  expect([...opened.facts.symbols].sort()).toEqual([
    "high-1",
    "high-2",
    "low-1",
    "low-2",
    "low-3",
    "top",
  ]);
  expect([...opened.rounds.keys()]).toEqual([
    "big-win",
    "feature",
    "line-win",
    "loss",
    "small-win",
    "tension-miss",
  ]);
});

/** A copy of a game whose list of wins was changed by hand. */
async function withQuiet(name: string, quiet: "box" | "amount") {
  const from = fileURLToPath(new URL(`${name}/`, games));
  const made = join(temp, name);
  await mkdir(made);
  await Promise.all(
    ["game.json", "scene", "assets", "math"].map((part) =>
      cp(join(from, part), join(made, part), { recursive: true }),
    ),
  );
  const file = join(made, "game.json");
  const game = JSON.parse(await readFile(file, "utf8")) as {
    frontend: {
      children: { winPresentation: { settings: Record<string, unknown> } };
    };
  };
  game.frontend.children.winPresentation.settings["highlight.quiet"] = quiet;
  await writeFile(file, JSON.stringify(game));
  return made;
}

it("refuses amount by name for a game whose symbols fall", async () => {
  const made = await withQuiet("falling-six", "amount");
  await expect(readGameFolder(made)).rejects.toThrow(
    /game\.json: frontend\/children\/winPresentation\/settings\/highlight\.quiet: wins\.quiet "amount" is only for games without falls.*Choose "box"/,
  );
});

it.each([
  ["no sample rounds", []],
  ["only a losing sample", ["loss.json"]],
] as const)(
  "refuses amount for falls in the math, with %s",
  async (_what, kept) => {
    const made = await withQuiet("falling-six", "amount");
    const samples = join(made, "math/rounds");
    const files = await readdir(samples);
    await Promise.all(
      files
        .filter((file) => !(kept as readonly string[]).includes(file))
        .map((file) => rm(join(samples, file))),
    );
    await expect(readGameFolder(made)).rejects.toThrow(
      /wins\.quiet "amount" is only for games without falls/,
    );
  },
);

it.each([
  ["opening-six", "amount"],
  ["falling-six", "box"],
] as const)("opens %s with %s", async (name, quiet) => {
  await expect(
    readGameFolder(await withQuiet(name, quiet)),
  ).resolves.toBeDefined();
});

it("names facts from other math", async () => {
  await cp(join(sample, "math/facts.json"), join(folder, "math/facts.json"));
  await expect(readGameFolder(folder)).rejects.toThrow(
    /math\/facts\.json:.*package/,
  );
});

it("reads optional page.json without changing the fingerprint and refuses invalid settings by name", async () => {
  const baseline = await readGameFolder(folder);
  expect(baseline.page).toBeUndefined();
  await writeFile(
    join(folder, "page.json"),
    JSON.stringify({ maxFrameRate: 60, maxSharpness: { phone: 1.5 } }),
  );
  const withPage = await readGameFolder(folder);
  expect(withPage.page).toEqual({
    maxFrameRate: 60,
    maxSharpness: { phone: 1.5 },
  });
  expect(withPage.fingerprint).toBe(baseline.fingerprint);

  await writeFile(
    join(folder, "page.json"),
    JSON.stringify({ maxFrameRate: 20 }),
  );
  await expect(readGameFolder(folder)).rejects.toThrow(
    /page\.json:.*maxFrameRate/s,
  );

  await writeFile(
    join(folder, "page.json"),
    JSON.stringify({ maxSharpness: { desktop: 4 } }),
  );
  await expect(readGameFolder(folder)).rejects.toThrow(
    /page\.json:.*maxSharpness\/desktop/s,
  );

  await writeFile(
    join(folder, "page.json"),
    JSON.stringify({
      loading: { poweredBy: true },
      borders: true,
      fullscreen: true,
      credit: true,
      info: {
        title: "Pocket Lines",
        summary: "Test summary.",
        points: ["Point one."],
      },
      recordedRounds: [{ round: "win", label: "Win" }],
      noIndex: true,
    }),
  );
  const fullPage = await readGameFolder(folder);
  expect(fullPage.fingerprint).toBe(baseline.fingerprint);
  expect(fullPage.page?.recordedRounds).toEqual([
    { round: "win", label: "Win" },
  ]);

  await writeFile(
    join(folder, "page.json"),
    JSON.stringify({
      recordedRounds: [{ round: "no-such-round", label: "Missing" }],
    }),
  );
  await expect(readGameFolder(folder)).rejects.toThrow(
    /page\.json:.*recordedRounds\/0\/round.*no-such-round/s,
  );
});

it("accepts a game without recorded rounds", async () => {
  await rm(join(folder, "math/rounds"), { recursive: true });
  expect((await readGameFolder(folder)).rounds.size).toBe(0);
});

it("prefixes each fingerprint part with its byte length and includes the math identity", async () => {
  const bytes = await Promise.all(
    ["game.json", "scene/scene.json", "math/identity.json"].map((name) =>
      readFile(join(folder, name)),
    ),
  );
  const framed = bytes.flatMap((part) => [
    Buffer.from(part.length.toString(16).padStart(16, "0"), "hex"),
    part,
  ]);
  expect((await readGameFolder(folder)).fingerprint).toBe(
    createHash("sha256").update(Buffer.concat(framed)).digest("hex"),
  );
});

it.each([
  [
    "scene/scene.json",
    '"sceneId": "pocket-table"',
    '"sceneId": "another-table"',
    /scene\/scene\.json:.*another-table/,
  ],
  [
    "math/identity.json",
    /"mathHash": "[a-f0-9]{64}"/,
    `"mathHash": "${"0".repeat(64)}"`,
    /math\/identity\.json:.*game\.json/,
  ],
  [
    "math/rounds/win.json",
    /"snapshotId": "[a-f0-9]{64}"/,
    `"snapshotId": "${"0".repeat(64)}"`,
    /math\/rounds\/win\.json:.*other math/,
  ],
] as const)(
  "refuses a mismatched identity in %s",
  async (file, before, after, message) => {
    const path = join(folder, file);
    const original = await readFile(path, "utf8");
    const changed = original.replace(before, after);
    expect(changed).not.toBe(original);
    await writeFile(path, changed);
    await expect(readGameFolder(folder)).rejects.toThrow(message);
  },
);

it("names an invalid recorded round filename", async () => {
  await cp(
    join(folder, "math/rounds/win.json"),
    join(folder, "math/rounds/bad name.json"),
  );
  await expect(readGameFolder(folder)).rejects.toThrow(
    /math\/rounds\/bad name\.json:.*portable/,
  );
});

it.each([
  ["images", "table-1", /assets\/manifest\.json:.*picture "table-1"/],
  ["sounds", "reel-stop", /assets\/manifest\.json:.*sound "reel-stop"/],
] as const)(
  "names a missing manifest entry in %s",
  async (kind, id, message) => {
    const path = join(folder, "assets/manifest.json");
    const manifest = assetManifestSchema.parse(
      JSON.parse(await readFile(path, "utf8")),
    );
    expect(Object.hasOwn(manifest[kind], id)).toBe(true);
    delete manifest[kind][id];
    await writeFile(path, JSON.stringify(manifest));
    await expect(readGameFolder(folder)).rejects.toThrow(message);
  },
);

it("refuses a junction even when it points within the game", async () => {
  const images = join(folder, "assets/images");
  const linked = join(folder, "real-images");
  await cp(images, linked, { recursive: true });
  await rm(images, { recursive: true });
  await symlink(linked, images, "junction");
  await expect(readGameFolder(folder)).rejects.toThrow(
    /assets\/images\/table\.png:.*link/,
  );
});

async function addMotion(
  targetFolder: string,
  motionDoc: MotionDocument,
  options?: {
    skipFile?: boolean;
    fileContent?: string;
    checksumOverride?: string;
    pictures?: readonly string[];
  },
) {
  const checksum =
    options?.checksumOverride ?? (await motionChecksum(motionDoc));
  const motionFile = motionFileName(checksum);
  const scenePath = join(targetFolder, "scene/scene.json");
  const scene = JSON.parse(await readFile(scenePath, "utf8")) as Record<
    string,
    unknown
  >;
  scene["animation"] = {
    motion: checksum,
    pictures: options?.pictures ?? [],
    fitted: [],
  };
  await writeFile(scenePath, JSON.stringify(scene));
  if (!options?.skipFile) {
    await writeFile(
      join(targetFolder, motionFile),
      options?.fileContent ?? JSON.stringify(motionDoc),
    );
  }
  return motionFile;
}

const sampleMotion: MotionDocument = {
  schemaVersion: 1,
  rigs: [],
  clips: [
    {
      kind: "sequence",
      id: "seq-1",
      name: "flourish",
      length: 400,
      markers: [{ name: "chime", at: 100 }],
      blocks: [],
    },
  ],
};

it("serves a valid scene motion file and exposes its clips", async () => {
  const motionFile = await addMotion(folder, sampleMotion);
  const opened = await readGameFolder(folder);
  expect(opened.files.has(motionFile)).toBe(true);
  expect(opened.warnings).toEqual([]);
  expect(opened.scene.clips?.map((clip) => clip.name)).toEqual(["flourish"]);
});

it("warns and plays nothing when the motion file is missing, damaged, or fails its checksum", async () => {
  const missingFile = await addMotion(folder, sampleMotion, { skipFile: true });
  const missing = await readGameFolder(folder);
  expect(missing.scene.motion).toBeUndefined();
  expect(missing.warnings).toContainEqual(
    expect.objectContaining({
      kind: "animation",
      file: missingFile,
      code: "missing-document",
    }),
  );

  const wrongFile = await addMotion(folder, sampleMotion, {
    fileContent: JSON.stringify({ ...sampleMotion, clips: [] }),
  });
  const wrong = await readGameFolder(folder);
  expect(wrong.scene.motion).toBeUndefined();
  expect(wrong.warnings).toContainEqual(
    expect.objectContaining({
      kind: "animation",
      file: wrongFile,
      code: "wrong-checksum",
    }),
  );

  const brokenFile = await addMotion(folder, sampleMotion, {
    fileContent: "{not json",
  });
  const broken = await readGameFolder(folder);
  expect(broken.scene.motion).toBeUndefined();
  expect(broken.warnings).toHaveLength(1);
  expect(broken.warnings[0]).toMatchObject({
    kind: "animation",
    file: brokenFile,
  });
});

it("reports motion problems with file and path without stopping the game", async () => {
  const badMotion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "e-missing",
        name: "bad-effect",
        place: { kind: "element", id: "no-such-element" },
        length: 200,
        recipe: {
          kind: "glow",
          color: 0xffffff,
          opacity: 1,
          radius: 10,
        },
      },
    ],
  };
  const motionFile = await addMotion(folder, badMotion);
  const opened = await readGameFolder(folder);
  const problem = opened.warnings.find(
    (warning) =>
      warning.kind === "animation" &&
      warning.file === motionFile &&
      warning.path?.join("/") === "clips/0/place/id",
  );
  expect(problem).toBeDefined();
});

it("warns and opens cleanly when only the motion path is linked outside the game folder", async () => {
  const motionFile = await addMotion(folder, sampleMotion, { skipFile: true });
  const motionPath = join(folder, motionFile);
  if (process.platform === "win32") {
    const outsideDir = join(temp, "outside-motion-dir");
    await mkdir(outsideDir, { recursive: true });
    await writeFile(
      join(outsideDir, "secret.json"),
      JSON.stringify(sampleMotion),
    );
    await symlink(outsideDir, motionPath, "junction");
  } else {
    const outsideFile = join(temp, "outside-motion.json");
    await writeFile(outsideFile, JSON.stringify(sampleMotion));
    await symlink(outsideFile, motionPath);
  }
  const opened = await readGameFolder(folder);
  expect(opened.scene.motion).toBeUndefined();
  expect(opened.files.has(motionFile)).toBe(false);
  expect(opened.warnings).toContainEqual(
    expect.objectContaining({
      kind: "animation",
      file: motionFile,
    }),
  );
});

it("warns once and skips reading a motion file larger than 2 MiB", async () => {
  const padded = `${" ".repeat(2 * 1024 * 1024 + 64)}${JSON.stringify(sampleMotion)}`;
  const motionFile = await addMotion(folder, sampleMotion, {
    fileContent: padded,
  });
  const opened = await readGameFolder(folder);
  expect(opened.scene.motion).toBeUndefined();
  expect(opened.files.has(motionFile)).toBe(false);
  expect(opened.warnings).toHaveLength(1);
  expect(opened.warnings[0]).toMatchObject({
    kind: "animation",
    file: motionFile,
  });
});

it("warns and disables animation when an animation-only PNG is truncated (half a picture)", async () => {
  const spinBytes = await readFile(join(folder, "assets/images/spin.png"));
  const halfBytes = spinBytes.subarray(0, Math.floor(spinBytes.length / 2));
  await writeFile(join(folder, "assets/images/orphan.png"), halfBytes);
  const manifestPath = join(folder, "assets/manifest.json");
  const manifest = assetManifestSchema.parse(
    JSON.parse(await readFile(manifestPath, "utf8")),
  );
  manifest.images["orphan"] = { levels: [{ file: "images/orphan.png" }] };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const motionFile = await addMotion(folder, sampleMotion, {
    pictures: ["orphan"],
  });

  const opened = await readGameFolder(folder);
  expect(opened.scene.motion).toBeUndefined();
  expect(opened.files.has(motionFile)).toBe(false);
  expect(opened.files.has("assets/images/orphan.png")).toBe(false);
  expect(opened.warnings).toHaveLength(1);
  expect(opened.warnings[0]).toMatchObject({
    kind: "animation",
    file: "assets/images/orphan.png",
  });
});

it("drops a motion-only picture from the published manifest when animation is disabled (missing or half file)", async () => {
  const spinBytes = await readFile(join(folder, "assets/images/spin.png"));
  const halfBytes = spinBytes.subarray(0, Math.floor(spinBytes.length / 2));
  const sceneJson = JSON.parse(
    await readFile(join(folder, "scene/scene.json"), "utf8"),
  ) as {
    variants: {
      id: string;
      assetId: string;
      sourceId: string;
      crop: {
        source: { width: number; height: number };
        region: { x: number; y: number; width: number; height: number };
        output: { width: number; height: number };
      };
      pivot: { x: number; y: number };
    }[];
  };
  const spinVariant = sceneJson.variants[0]!;
  const motionWithOrphanPart: MotionDocument = {
    schemaVersion: 1,
    rigs: [
      {
        target: { kind: "element", id: "spin-button" },
        variant: spinVariant,
        bones: [{ id: "root", name: "root", joint: { x: 10, y: 10 } }],
        parts: [
          {
            id: "body",
            pictureId: "orphan",
            region: { x: 0, y: 0, width: 10, height: 10 },
            mesh: {
              vertices: [
                [0, 0, [["root", 1]]],
                [10, 0, [["root", 1]]],
                [0, 10, [["root", 1]]],
              ],
              indices: [0, 1, 2],
            },
          },
        ],
      },
    ],
    clips: sampleMotion.clips,
  };

  for (const mode of ["missing", "half"] as const) {
    const manifestPath = join(folder, "assets/manifest.json");
    const manifest = assetManifestSchema.parse(
      JSON.parse(await readFile(manifestPath, "utf8")),
    );
    manifest.images["orphan"] = { levels: [{ file: "images/orphan.png" }] };
    await writeFile(manifestPath, JSON.stringify(manifest));
    const orphanPath = join(folder, "assets/images/orphan.png");
    if (mode === "half") {
      await writeFile(orphanPath, halfBytes);
    } else {
      await rm(orphanPath, { force: true });
    }
    // Leave animation.pictures EMPTY — only the motion file's rig part names "orphan".
    const motionFile = await addMotion(folder, motionWithOrphanPart, {
      pictures: [],
    });

    const opened = await readGameFolder(folder);
    expect(opened.scene.motion).toBeUndefined();
    expect(opened.files.has(motionFile)).toBe(false);
    expect(opened.files.has("assets/images/orphan.png")).toBe(false);
    expect(opened.warnings).toContainEqual(
      expect.objectContaining({
        kind: "animation",
        file: "assets/images/orphan.png",
      }),
    );
    expect(Object.hasOwn(opened.manifest.images, "orphan")).toBe(false);
    const publishedManifest = assetManifestSchema.parse(
      JSON.parse(opened.files.get("assets/manifest.json")!.toString("utf8")),
    );
    expect(Object.hasOwn(publishedManifest.images, "orphan")).toBe(false);
  }
});

it("warns and omits animation without failing when an animation-only picture is missing, broken, or linked", async () => {
  // 1. Animation-only picture missing from manifest.json.
  const motionFile = await addMotion(folder, sampleMotion, {
    pictures: ["anim-only-pic"],
  });
  const missingManifest = await readGameFolder(folder);
  expect(missingManifest.scene.motion).toBeUndefined();
  expect(missingManifest.files.has(motionFile)).toBe(false);
  expect(
    missingManifest.warnings.some(
      (w) => w.kind === "animation" && w.message.includes("anim-only-pic"),
    ),
  ).toBe(true);

  // 2. Listed in manifest.json but missing on disk.
  const manifestPath = join(folder, "assets/manifest.json");
  const manifest = JSON.parse(await readFile(manifestPath, "utf8")) as {
    images: Record<string, { levels: { file: string }[] }>;
  };
  manifest.images["anim-only-pic"] = {
    levels: [{ file: "images/anim-only-pic.png" }],
  };
  await writeFile(manifestPath, JSON.stringify(manifest));
  const missingDisk = await readGameFolder(folder);
  expect(missingDisk.scene.motion).toBeUndefined();
  expect(missingDisk.files.has(motionFile)).toBe(false);
  expect(
    missingDisk.warnings.some(
      (w) =>
        w.kind === "animation" && w.file === "assets/images/anim-only-pic.png",
    ),
  ).toBe(true);

  // 3. Listed in manifest.json and present on disk, but corrupted image bytes.
  const animAssetPath = join(folder, "assets/images/anim-only-pic.png");
  await mkdir(join(folder, "assets/images"), { recursive: true });
  await writeFile(animAssetPath, "not a png");
  const brokenPng = await readGameFolder(folder);
  expect(brokenPng.scene.motion).toBeUndefined();
  expect(brokenPng.files.has(motionFile)).toBe(false);
  expect(brokenPng.files.has("assets/images/anim-only-pic.png")).toBe(false);
  expect(
    brokenPng.warnings.some(
      (w) =>
        w.kind === "animation" && w.file === "assets/images/anim-only-pic.png",
    ),
  ).toBe(true);

  // 4. Linked outside the game folder: never read, warns, omits animation, opens game.
  await rm(animAssetPath);
  if (process.platform === "win32") {
    const outsideImgDir = join(temp, "outside-img-dir");
    await mkdir(outsideImgDir, { recursive: true });
    await symlink(outsideImgDir, animAssetPath, "junction");
  } else {
    const outsideImg = join(temp, "outside-img.png");
    await writeFile(outsideImg, "not a png");
    await symlink(outsideImg, animAssetPath);
  }
  const linkedImg = await readGameFolder(folder);
  expect(linkedImg.scene.motion).toBeUndefined();
  expect(linkedImg.files.has("assets/images/anim-only-pic.png")).toBe(false);
  expect(
    linkedImg.warnings.some(
      (w) =>
        w.kind === "animation" && w.file === "assets/images/anim-only-pic.png",
    ),
  ).toBe(true);
});

it("requires pictures for math symbols outside the resting grid only when portrait rows change height", async () => {
  const opened = await readGameFolder(folder);
  const document = structuredClone(opened.scene.document);
  const lemon = document.symbols!.find(({ id }) => id === "lemon")!;
  document.grid.symbols = document.grid.symbols.map(() => "cherry");
  document.symbols = document.symbols?.filter(({ id }) => id !== "lemon") ?? [];
  document.variants = document.variants.filter(
    ({ assetId }) =>
      assetId !== lemon.assetId && assetId !== lemon.shadow?.assetId,
  );
  delete document.animation;
  const portrait = document.layouts.portrait!;
  const scenePath = join(folder, "scene/scene.json");
  await writeFile(scenePath, JSON.stringify(document));
  expect((await readGameFolder(folder)).facts.symbols).toContain("lemon");

  portrait.rowScale = 1.25;
  await writeFile(scenePath, JSON.stringify(document));
  await expect(readGameFolder(folder).then(() => undefined)).rejects.toThrow(
    'scene/scene.json: Mechanaria cannot draw layouts.portrait.rowScale because symbol "lemon" has no picture',
  );

  portrait.rowScale = 1;
  await writeFile(scenePath, JSON.stringify(document));
  expect((await readGameFolder(folder)).facts.symbols).toContain("lemon");
});

it("refuses mismatched grid sizes across scene, facts, and recorded rounds naming both sizes and whose they are", async () => {
  // 1. Scene 5 by 2 with math 5 by 3 (using sample-six or pocket-lines).
  const scenePath = join(folder, "scene/scene.json");
  const rawScene = JSON.parse(await readFile(scenePath, "utf8")) as {
    grid: { columns: number; rows: number; symbols?: string[] };
  };
  const badScene = structuredClone(rawScene);
  badScene.grid.rows = 2;
  if (badScene.grid.symbols) {
    badScene.grid.symbols = badScene.grid.symbols.slice(0, 10);
  }
  await writeFile(scenePath, JSON.stringify(badScene));
  await expect(readGameFolder(folder)).rejects.toThrow(
    /scene.*5 by 2.*math.*5 by 3|5 by 2.*5 by 3/i,
  );
  await writeFile(scenePath, JSON.stringify(rawScene));

  // 2. Recorded round 3 by 3 with math 5 by 3.
  const identity = JSON.parse(
    await readFile(join(folder, "math/identity.json"), "utf8"),
  ) as { mathHash: string };
  const badRound = {
    version: 1,
    streamVersion: 1,
    evaluatorVersion: 8,
    dimensions: { reels: 3, rows: 3 },
    snapshotId: identity.mathHash,
    seed: Array(32).fill(0),
    wager: "1000000",
    rules: { cap: "8000000", stepLimit: 4096 },
    total: "0",
    events: [
      {
        sequence: 0,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "round-started",
          dimensions: { reels: 3, rows: 3 },
        },
      },
      {
        sequence: 1,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: {
          kind: "grid-revealed",
          stops: [0, 0, 0],
          columns: [
            ["cherry", "lemon", "plum"],
            ["lemon", "plum", "cherry"],
            ["plum", "cherry", "lemon"],
          ],
        },
      },
      {
        sequence: 2,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "win-rules-evaluated", candidates: [] },
      },
      {
        sequence: 3,
        modePath: ["base"],
        delta: "0",
        runningTotal: "0",
        payload: { kind: "round-completed", reason: "finished" },
      },
    ],
  };
  await writeFile(
    join(folder, "math/rounds/wrong-size.json"),
    JSON.stringify(badRound),
  );
  await expect(readGameFolder(folder)).rejects.toThrow(
    /wrong-size\.json:.*3 by 3.*5 by 3/i,
  );
  await rm(join(folder, "math/rounds/wrong-size.json"));

  // 3. Facts 3 by 3 with math package 5 by 3.
  const factsPath = join(folder, "math/facts.json");
  const rawFacts = JSON.parse(await readFile(factsPath, "utf8")) as {
    grid: { reels: number; rows: number };
  };
  const badFacts = structuredClone(rawFacts);
  badFacts.grid = { reels: 3, rows: 3 };
  await writeFile(factsPath, JSON.stringify(badFacts));
  await expect(readGameFolder(folder)).rejects.toThrow(
    /facts.*3 by 3.*package.*5 by 3/i,
  );
});
