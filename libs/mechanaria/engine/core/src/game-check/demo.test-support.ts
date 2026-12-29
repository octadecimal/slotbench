import { mustPass } from "../contract/index.ts";
import { checkGame, type Game } from "../document/index.ts";
import { sampleWorld, samplesIn } from "../document/samples.test-support.ts";
import type { SceneNode } from "../graph/index.ts";
import { checkMathFacts } from "../math/index.ts";
import type { CheckedScene } from "./index.ts";

const sample = (folder: string) =>
  samplesIn(folder).find(({ name }) => name === "pocket-lines")?.json;

export const math = mustPass(
  "The math facts",
  checkMathFacts(sample("valid/wire/math-facts")),
);

/** The draft of the demo, made for its real math. */
export const demo: Game = {
  ...mustPass("The demo", checkGame(sample("valid/games"))),
  math: { identity: math.identity },
};
export const world = sampleWorld("frontend");

const parts = ["label", "value", "face", "mask", "cells"].map(
  (name): SceneNode => ({ id: name, name, children: [] }),
);
const elements = Object.values(demo.frontend.children).flatMap((child) =>
  "references" in child
    ? Object.values(child.references).flatMap((target) =>
        "element" in target ? [target.element] : [],
      )
    : [],
);

/** A scene that has every element the demo names, each with every part. */
export const scenes: Record<string, CheckedScene> = {
  "pocket-table": {
    grid: { columns: 5, rows: 3 },
    symbols: new Set(),
    elements: [...new Set(elements)].map((id) => ({
      id,
      name: id,
      children: parts,
    })),
    clips: [
      {
        name: "win-sparkle",
        subject: { kind: "scene" },
        length: 1000,
        repeating: false,
        needsPosition: true,
      },
      {
        name: "win-flourish",
        subject: { kind: "scene" },
        length: 620,
        repeating: false,
        markers: [{ name: "chime", at: 180 }],
      },
      {
        name: "land",
        subject: { kind: "symbol", id: "cherry" },
        length: 300,
        repeating: false,
      },
      {
        name: "win",
        subject: { kind: "symbol", id: "cherry" },
        length: 900,
        repeating: false,
      },
      {
        name: "land",
        subject: { kind: "symbol", id: "lemon" },
        length: 300,
        repeating: false,
      },
      {
        name: "win",
        subject: { kind: "symbol", id: "lemon" },
        length: 900,
        repeating: false,
      },
    ],
  },
};
