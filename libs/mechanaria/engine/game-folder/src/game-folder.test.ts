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
