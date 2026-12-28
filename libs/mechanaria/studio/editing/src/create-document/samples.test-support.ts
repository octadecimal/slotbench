// The engine's Pocket Lines sample, with what its libraries and systems publish.
import { readdirSync, readFileSync } from "node:fs";
import {
  checkSystemDescriptor,
  createRunning,
  defineGroup,
  defineModule,
  fieldsSchema,
  jsonSchema,
  mustPass,
  type Json,
} from "mechanaria-engine-core/contract";
import { checkGame, type World } from "mechanaria-engine-core/document";
import { checkMathFacts, type MathFacts } from "mechanaria-engine-core/math";
import type { StudioScene } from "../scenes/index.ts";

const samples = new URL(
  "../../../../engine/core/schemas/samples/valid/",
  import.meta.url,
);

function read(path: string): Json {
  return jsonSchema.parse(
    JSON.parse(readFileSync(new URL(path, samples), "utf8")),
  );
}

function all(folder: string): Json[] {
  return readdirSync(new URL(`${folder}/`, samples)).map((file) =>
    read(`${folder}/${file}`),
  );
}

export const pocketLines = read("games/pocket-lines.json");

export const pocketMath: MathFacts = mustPass(
  "The math facts",
  checkMathFacts(read("wire/math-facts/pocket-lines.json")),
);

export const pocketWorld: World = {
  systems: [...all("shared/systems"), ...all("frontend/systems")].map((json) =>
    mustPass("A system", checkSystemDescriptor(json)),
  ),
  libraries: [
    ...all("frontend/modules").map((json) =>
      defineModule(json, (_context, descriptor) =>
        createRunning(descriptor, () => ({ triggers: {} })),
      ),
    ),
    ...all("frontend/groups").map((json) => defineGroup(json)),
  ],
  engineFields: fieldsSchema.parse(read("frontend/fields/engine.json")),
};

const game = mustPass("The sample", checkGame(pocketLines));
const elements = Object.values(game.frontend.children).flatMap((child) =>
  "references" in child
    ? Object.values(child.references).flatMap((target) =>
        "element" in target ? [target.element] : [],
      )
    : [],
);

/** A scene that has every element the sample names, each with every part. */
export const pocketScenes: Readonly<Record<string, StudioScene>> = {
  "pocket-table": {
    id: "pocket-table",
    revision: "1",
    grid: { columns: 5, rows: 3 },
    symbols: [],
    elements: [...new Set(elements)].map((id) => ({
      id,
      name: id,
      kind: "group",
      children: ["label", "value", "face", "mask", "cells"].map((part) => ({
        id: `${id}-${part}`,
        name: part,
        kind: "shape",
        children: [],
      })),
    })),
  },
};
