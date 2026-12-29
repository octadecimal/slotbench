import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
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
  expect([...opened.rounds.keys()].sort()).toEqual(["loss", "win"]);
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
  expect([...opened.rounds.keys()]).toEqual(["feature", "line-win", "loss"]);
});

it("names facts from other math", async () => {
  await cp(join(sample, "math/facts.json"), join(folder, "math/facts.json"));
  await expect(readGameFolder(folder)).rejects.toThrow(
    /math\/facts\.json:.*package/,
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
  ["sounds", "reel-spin", /assets\/manifest\.json:.*sound "reel-spin"/],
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
    pictures: [],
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
  expect(broken.warnings).toContainEqual(
    expect.objectContaining({
      kind: "animation",
      file: brokenFile,
    }),
  );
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

it("refuses a motion file linked outside the game folder", async () => {
  const outside = join(temp, "outside-scene");
  const sceneDir = join(folder, "scene");
  await addMotion(folder, sampleMotion);
  await cp(sceneDir, outside, { recursive: true });
  await rm(sceneDir, { recursive: true });
  await symlink(outside, sceneDir, "junction");
  await expect(readGameFolder(folder)).rejects.toThrow(/outside/);
});
