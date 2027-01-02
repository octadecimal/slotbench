import { readdirSync, readFileSync } from "node:fs";
import { published } from "mechanaria-engine-core/contract";
import {
  assetManifestSchema,
  soundFiles,
} from "mechanaria-engine-core/systems/frontend/assets";
import { expect, it } from "vitest";
import { registry } from "./registry.ts";
import { bankOf } from "./workbench/sounds.ts";

const libraries = new URL("../../../../libs/mechanaria/", import.meta.url);
const assets = new URL("games/pocket-lines/assets/", libraries);
const { sounds } = assetManifestSchema.parse(
  JSON.parse(readFileSync(new URL("manifest.json", assets), "utf8")),
);
const templates = registry.flatMap((library) => {
  if (!("descriptor" in library)) return [];
  const folder = published(library).name.replace(
    /^mechanaria-(.*)-frontend$/,
    "modules/$1/frontend/",
  );
  return Object.values(library.descriptor.template.sounds).map(({ file }) => ({
    file,
    url: new URL(folder + file, libraries),
  }));
});

it.each(templates)(
  "has a copy of $file as its module has it",
  ({ file, url }) => {
    const copy = readFileSync(new URL(file, assets));
    expect(copy.equals(readFileSync(url))).toBe(true);
    // "A few kilobytes each", because the first load has them.
    expect(copy.length).toBeLessThan(16_000);
  },
);

it("lists each sound that a module brings, and no file is left over", () => {
  expect(Object.keys(sounds)).toEqual(
    expect.arrayContaining(Object.keys(bankOf(registry))),
  );
  const listed = Object.values(sounds).flatMap((sound) =>
    soundFiles(sound).flat(),
  );
  const files = readdirSync(new URL("sounds/", assets));
  expect(files.map((name) => `sounds/${name}`).sort()).toEqual(listed.sort());
});

it("says how long each sound is", () => {
  for (const [id, sound] of Object.entries(sounds)) {
    const { seconds } = sound;
    const wav = readFileSync(new URL(soundFiles(sound)[0]?.[0] ?? "", assets));
    // A WAV file has its bytes for each second at 28, and the bytes of its sound at 40.
    const length = wav.readUInt32LE(40) / wav.readUInt32LE(28);
    expect([id, Math.round(length * 1000)]).toEqual([id, seconds * 1000]);
  }
});
