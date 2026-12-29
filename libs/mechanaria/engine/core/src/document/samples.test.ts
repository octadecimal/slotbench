import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  checkModuleDescriptor,
  checkSystemDescriptor,
  libraryGroupSchema,
  check,
  moduleDescriptorSchema,
  published,
  systemDescriptorSchema,
  type Problem,
} from "../contract/index.ts";
import { gameCheck, type CheckedScene } from "../game-check/index.ts";
import { resolveGraph, type SceneTrees } from "../graph/index.ts";
import type { MathFacts } from "../math/index.ts";
import { clock } from "../systems/clock/index.ts";
import { wire } from "../wire/wire.test-support.ts";
import {
  checkGame,
  checkGraph,
  checkPage,
  gameSchema,
  libraryGroupProblems,
  moduleProblems,
} from "./index.ts";
import {
  sampleWorld,
  samplesIn,
  schemas,
  sides,
} from "./samples.test-support.ts";

const worlds = {
  frontend: sampleWorld("frontend"),
  backend: sampleWorld("backend"),
};

const sideOf = (json: unknown) =>
  (json as { name?: string }).name?.endsWith("-backend")
    ? "backend"
    : "frontend";

/** What a game is checked with. Without math, only its references are. */
interface Beside {
  readonly scenes?: SceneTrees;
  readonly math?: MathFacts;
}

/** Everything wrong with a document, checked as its kind is checked for real. */
const problemsOf: Record<
  string,
  (json: unknown, beside: Beside) => readonly Problem[]
> = {
  page(json) {
    const checked = checkPage(json);
    return checked.ok ? [] : checked.problems;
  },
  ...Object.fromEntries(
    Object.entries(wire).map(([kind, { problems }]) => [kind, problems]),
  ),
  module(json) {
    const checked = checkModuleDescriptor(json);
    return checked.ok
      ? moduleProblems(checked.value, worlds[sideOf(json)])
      : checked.problems;
  },
  system(json) {
    const checked = checkSystemDescriptor(json);
    return checked.ok ? [] : checked.problems;
  },
  group(json) {
    const checked = check(libraryGroupSchema, json);
    return checked.ok
      ? libraryGroupProblems(checked.value, worlds[sideOf(json)])
      : checked.problems;
  },
  game(json, { scenes, math }) {
    const checked = checkGame(json);
    if (!checked.ok) return checked.problems;
    return sides.flatMap((side) => {
      const world = worlds[side];
      if (!scenes) return checkGraph(checked.value, side, world);
      if (math) {
        const { errors, warnings } = gameCheck({
          game: checked.value,
          side,
          world,
          math,
          scenes: scenes as Record<string, CheckedScene>,
        });
        return [...errors, ...warnings];
      }
      const resolved = resolveGraph(checked.value, side, world, scenes);
      return [...resolved.problems, ...resolved.warnings];
    });
  },
};

const valid = [
  ...sides.flatMap((side) => [
    { kind: "module", samples: samplesIn(`valid/${side}/modules`) },
    { kind: "group", samples: samplesIn(`valid/${side}/groups`) },
    { kind: "system", samples: samplesIn(`valid/${side}/systems`) },
  ]),
  { kind: "system", samples: samplesIn("valid/shared/systems") },
  { kind: "game", samples: samplesIn("valid/games") },
].flatMap(({ kind, samples }) =>
  samples.map(({ name, json }) => ({ kind, name, json })),
);

interface Invalid extends Beside {
  readonly fails: { readonly rule: "schema" | number; readonly at: string };
  readonly why: string;
  readonly document: unknown;
}

const invalid = readdirSync(new URL("samples/invalid/", schemas)).flatMap(
  (kind) =>
    samplesIn(`invalid/${kind}`).map(({ name, json }) => ({
      kind,
      name,
      ...(json as Invalid),
    })),
);

describe("a valid sample passes", () => {
  it.each(valid)("$kind $name", ({ kind, json }) => {
    expect(problemsOf[kind]?.(json, {})).toEqual([]);
  });
});

describe("an invalid sample fails for its one reason", () => {
  it.each(invalid)(
    "$kind $name",
    ({ kind, document, fails, why, ...beside }) => {
      expect(why).not.toBe("");
      const problems = problemsOf[kind]?.(document, beside) ?? [];
      expect([
        ...new Set(problems.map(({ rule, at }) => `${rule} at ${at}`)),
      ]).toEqual([`${fails.rule} at ${fails.at}`]);
    },
  );
});

it("has a sample for every numbered rule, and a rule for every sample", () => {
  const rules = readFileSync(new URL("RULES.md", schemas), "utf8");
  const numbered = [...rules.matchAll(/^(\d+)\. /gm)].map(([, n]) => Number(n));
  const sampled = invalid.flatMap(({ fails: { rule } }) =>
    rule === "schema" ? [] : [rule],
  );
  // The numbers go up, and none is there twice. There may be gaps.
  expect([...new Set(sampled)].sort((a, b) => a - b)).toEqual(numbered);
});

it("reads every descriptor back unchanged after it is written as text", () => {
  const checkers = {
    module: moduleDescriptorSchema,
    system: systemDescriptorSchema,
    group: libraryGroupSchema,
    game: gameSchema,
  };
  for (const { kind, json } of valid) {
    const schema = checkers[kind as keyof typeof checkers];
    const once = schema.parse(json);
    expect(schema.parse(JSON.parse(JSON.stringify(once)))).toEqual(once);
    // Nothing of the file is lost. What is added is a default.
    expect(once).toMatchObject(json as object);
  }
});

it("uses the clock's own descriptor as its sample", () => {
  const [sample] = samplesIn("valid/shared/systems");
  expect(systemDescriptorSchema.parse(sample?.json)).toEqual(clock.descriptor);
});

it("has a draft of every library in the first set", () => {
  const names = sides.flatMap((side) =>
    worlds[side].libraries.map((library) => published(library).title),
  );
  expect(names.sort()).toEqual([
    "Button",
    "Counter",
    "HUD",
    "Label",
    "Play money operator",
    "Reel set",
    "Reels",
    "Round picker",
    "Round store",
    "Session",
    "Symbols",
    "Wallet",
    "Win highlight",
    "Win presentation",
  ]);
});
