import { describe, expect, it } from "vitest";
import { defineGroup, type Problem } from "../contract/index.ts";
import { gameSchema, type Game } from "../document/index.ts";
import {
  sampleWorld,
  samplesIn,
  sides,
} from "../document/samples.test-support.ts";
import { demo, math, scenes, world } from "./demo.test-support.ts";
import { gameCheck, modeMap } from "./index.ts";

const places = (problems: readonly Problem[]) =>
  problems.map(({ rule, at }) => `${rule} at ${at}`);
const check = (more: Partial<Parameters<typeof gameCheck>[0]> = {}) =>
  gameCheck({ game: demo, side: "frontend", world, math, scenes, ...more });

it("requires pictures for the math's symbols when portrait rows change height", () => {
  const scene = { ...scenes["pocket-table"]!, symbols: ["cherry"] };
  const errorsFor = (
    pictured: typeof scene & { portraitRowsScaled?: boolean },
  ) => check({ scenes: { "pocket-table": pictured } }).errors;
  expect(errorsFor(scene)).toEqual([]);
  expect(errorsFor({ ...scene, portraitRowsScaled: true })).toEqual([
    {
      rule: "schema",
      at: "scenes/pocket-table",
      message:
        'Mechanaria cannot draw layouts.portrait.rowScale because symbol "lemon" has no picture.',
    },
  ]);
  expect(
    errorsFor({
      ...scene,
      symbols: ["cherry", "lemon"],
      portraitRowsScaled: true,
    }),
  ).toEqual([]);
});

it("refuses a soft edge at reels it cannot be drawn with, by name", () => {
  const reelSet = demo.frontend.children["reelSet"]!;
  if (!("settings" in reelSet)) throw new Error("The reel set has settings.");
  const soft = (edgeFade: number): Game => ({
    ...demo,
    frontend: {
      ...demo.frontend,
      children: {
        ...demo.frontend.children,
        reelSet: { ...reelSet, settings: { ...reelSet.settings, edgeFade } },
      },
    },
  });
  const table = { ...scenes["pocket-table"]!, symbols: ["cherry", "lemon"] };
  const errorsFor = (edgeFade: number, scene: typeof table) =>
    check({
      game: soft(edgeFade),
      scenes: { "pocket-table": scene },
    }).errors.map(({ message }) => message);
  const refused = (reason: string) =>
    `Mechanaria cannot draw the soft edge (edgeFade) ${reason}, in scene "pocket-table".`;

  expect(errorsFor(0.3, table)).toEqual([]);
  expect(errorsFor(0.3, { ...table, reelClip: {} })).toEqual([
    refused("with a mask picture at the reels"),
  ]);
  expect(
    errorsFor(0.3, { ...table, grid: { ...table.grid, rest: [] } }),
  ).toEqual([
    refused("on reels that repeat their grid, as the scene lists no symbols"),
  ]);
  expect(errorsFor(0.3, { ...table, symbols: ["cherry"] })).toEqual([
    refused('because symbol "lemon" has no picture'),
  ]);
  expect(errorsFor(0, { ...table, reelClip: {} })).toEqual([]);

  // The module moves what "cells" names, so a game without a root for it is seen too.
  const { "reels.root": root, ...others } = reelSet.references ?? {};
  expect(root).toBeDefined();
  const rootless = check({
    game: {
      ...demo,
      frontend: {
        ...demo.frontend,
        children: {
          ...demo.frontend.children,
          reelSet: {
            ...reelSet,
            references: {
              ...others,
              "reels.cells": { scene: "pocket-table", element: "cells" },
            },
            settings: { ...reelSet.settings, edgeFade: 0.3 },
          },
        },
      },
    },
    scenes: { "pocket-table": { ...table, reelClip: {} } },
  });
  expect(rootless.errors.map(({ message }) => message)).toEqual([
    refused("with a mask picture at the reels"),
  ]);
});

it("refuses a faint copy together with the blur, and a color it cannot read", () => {
  const reelSet = demo.frontend.children["reelSet"]!;
  if (!("settings" in reelSet)) throw new Error("The reel set has settings.");
  const errorsFor = (settings: Record<string, number | string>) =>
    check({
      game: {
        ...demo,
        frontend: {
          ...demo.frontend,
          children: {
            ...demo.frontend.children,
            reelSet: {
              ...reelSet,
              settings: { ...reelSet.settings, ...settings },
            },
          },
        },
      },
    }).errors.map(({ message }) => message);
  const both =
    "Mechanaria cannot draw both the faint copy (trail) and the blur (blurSpeed): set trail to 0 for a game that blurs.";

  expect(errorsFor({})).toEqual([]);
  // The copy is on unless a game turns it off.
  expect(errorsFor({ blurSpeed: 14 })).toEqual([both]);
  expect(errorsFor({ blurSpeed: 14, trail: 0 })).toEqual([]);
  expect(errorsFor({ rollTint: "#C0c8D8" })).toEqual([]);
  expect(errorsFor({ rollTint: "gray" })).toEqual([
    'Mechanaria cannot read the rollTint "gray": give a color as #rrggbb.',
  ]);
});

it("refuses anticipation at reels whose stops lie too close together", () => {
  const reelSet = demo.frontend.children["reelSet"]!;
  if (!("settings" in reelSet)) throw new Error("The reel set has settings.");
  const table = { ...scenes["pocket-table"]!, symbols: ["cherry", "lemon"] };
  const errorsFor = (
    stagger: number,
    scene: typeof table = table,
    more: Record<string, number> = {},
    references: Extract<
      typeof reelSet,
      { settings: object }
    >["references"] = reelSet.references,
  ) =>
    check({
      game: {
        ...demo,
        frontend: {
          ...demo.frontend,
          children: {
            ...demo.frontend.children,
            reelSet: {
              ...reelSet,
              references,
              settings: {
                ...reelSet.settings,
                tensionSymbol: "cherry",
                tensionCount: 3,
                stagger,
                ...more,
              },
            },
          },
        },
      },
      scenes: { "pocket-table": scene },
    }).errors.map(({ message }) => message);
  const refused = (left: number, needed: number) =>
    `Mechanaria cannot hold back a reel for the tensionSymbol "cherry": with this stagger, speed and startStagger, the next reel is ${left} cells from its stop when one lands, and ${needed} are needed, in scene "pocket-table".`;

  // 286 ms at 14 cells a second are four cells, for three rows.
  expect(errorsFor(286)).toEqual([]);
  expect(errorsFor(140)).toEqual([refused(2, 3)]);
  // The module moves what "cells" names, so a game without a root for it is seen too.
  const { "reels.root": root, ...others } = reelSet.references ?? {};
  expect(root).toBeDefined();
  expect(
    errorsFor(
      140,
      table,
      {},
      {
        ...others,
        "reels.cells": { scene: "pocket-table", element: "cells" },
      },
    ),
  ).toEqual([refused(2, 3)]);
  // A reel that starts later has further to roll when the one before it lands.
  expect(errorsFor(286, table, { startStagger: 143 })).toEqual([]);
  expect(errorsFor(143, table, { startStagger: 71 })).toEqual([
    refused(1.9, 3),
  ]);
  const tall = {
    ...table,
    reelPadding: { above: 3, below: 0, blurAbove: 4, blurBelow: 1 },
  };
  expect(errorsFor(286, tall)).toEqual([refused(4, 5)]);
  // The blurred pictures count only for a reel that blurs.
  const smeared = {
    ...table,
    reelPadding: { above: 1, below: 0, blurAbove: 3, blurBelow: 1 },
  };
  expect(errorsFor(214, smeared)).toEqual([]);
  expect(errorsFor(214, smeared, { blurSpeed: 14, trail: 0 })).toEqual([
    refused(3, 5),
  ]);
  expect(errorsFor(214, table, { edgeFade: 0.3 })).toEqual([refused(3, 4)]);
});

/** The demo with other orchestrations in its top group. */
const answering = (
  orchestrations: Game["frontend"]["orchestrations"],
): Game => ({
  ...demo,
  frontend: { ...demo.frontend, orchestrations },
});

describe("the demo", () => {
  it("passes, with a warning for each of its three looks", () => {
    const { errors, warnings } = check();
    expect(errors).toEqual([]);
    expect(places(warnings)).toEqual([
      "54 at frontend/children/reelSet",
      "54 at frontend/children/reelSet",
      "54 at frontend/children/winPresentation",
      "54 at frontend/children/winPresentation",
    ]);
    expect(warnings.map(({ message }) => message).join()).toContain(
      "The text (Counter, Label)",
    );
  });

  it("fails without one orchestration, and names the event", () => {
    const { drawn, ...rest } = demo.frontend.orchestrations;
    const { errors } = check({ game: answering(rest) });
    expect(places(errors)).toEqual(["51 at frontend/orchestrations"]);
    expect(errors[0]?.message).toContain('"drawn"');
    // It is there again as "answer with nothing".
    expect(drawn && "nothing" in drawn).toBe(true);
    expect(check().errors).toEqual([]);
  });

  it("warns of a reference that is not set", () => {
    const [scene] = Object.values(scenes);
    if (!scene) throw new Error("There is no scene.");
    const { errors, warnings } = check({
      scenes: {
        "pocket-table": {
          ...scene,
          elements: scene.elements.map((element) =>
            element.id === "spin-button"
              ? { ...element, children: [] }
              : element,
          ),
        },
      },
    });
    expect(errors).toEqual([]);
    expect(places(warnings)).toContain(
      "30 at frontend/children/hud/references/spinButton.face",
    );
  });

  it("gives every problem at once", () => {
    const [name, scene] = Object.entries(scenes)[0] ?? [];
    if (!name || !scene) throw new Error("There is no scene.");
    const { errors } = check({
      game: { ...answering({}), math: { identity: "0".repeat(64) } },
      scenes: { [name]: { ...scene, grid: { columns: 5, rows: 4 } } },
    });
    expect(places(errors)).toEqual([
      "50 at math/identity",
      "51 at frontend/orchestrations",
      "53 at scenes/pocket-table",
    ]);
  });
});

describe("when a link leads nowhere, what answers is not known, and nothing is said of it", () => {
  const link = (library: string) => ({
    library,
    version: "0.1.0",
    settings: {},
    references: {},
    orchestrations: {},
  });
  const holding = (library: string, child: string) =>
    defineGroup({
      name: library,
      version: "0.1.0",
      title: library,
      about: library,
      children: { inner: { library: child, version: "0.1.0" } },
    });

  it.each([
    ["in the document", "test-gone-frontend", []],
    [
      "inside a library group",
      "test-box-frontend",
      [holding("test-box-frontend", "test-gone-frontend")],
    ],
    [
      "in a circle",
      "test-one-frontend",
      [
        holding("test-one-frontend", "test-two-frontend"),
        holding("test-two-frontend", "test-one-frontend"),
      ],
    ],
  ])("%s", (_, library, groups) => {
    const { children } = demo.frontend;
    const { errors } = check({
      game: {
        ...demo,
        frontend: {
          ...demo.frontend,
          children: { ...children, more: link(library) },
          orchestrations: {},
        },
      },
      world: { ...world, libraries: [...world.libraries, ...groups] },
    });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.map(({ rule }) => rule)).not.toContain(51);
  });
});

it.each([
  { columns: 5, rows: 4 },
  { columns: 6, rows: 3 },
])("fails for a scene of $columns reels of $rows", (grid) => {
  const [scene] = Object.values(scenes);
  if (!scene) throw new Error("There is no scene.");
  const { errors } = check({ scenes: { "pocket-table": { ...scene, grid } } });
  expect(places(errors)).toEqual(["53 at scenes/pocket-table"]);
  expect(errors[0]?.message).toContain(`${grid.columns} reels of ${grid.rows}`);
});

it("fails for a scene that nobody gave", () => {
  const { errors } = check({ scenes: {} });
  expect(places(errors)).toContain("53 at scenes/pocket-table");
});

describe("a symbol in a condition", () => {
  const path = "event.payload.columns";
  const problemsWith = (left: string, right: string, loops = 0) => {
    let blocks: object[] = [
      {
        block: "if",
        condition: {
          left: { value: right },
          is: "equal",
          right: { from: left },
        },
        then: [{ block: "wait-for-time", ms: 1 }],
      },
    ];
    const lists = [
      ["cell", "reel"],
      ["reel", path],
    ].slice(2 - loops);
    for (const [item, from] of lists) {
      blocks = [{ block: "for-each", item, in: { from }, do: blocks }];
    }
    const { orchestrations } = gameSchema.parse({
      ...demo,
      frontend: {
        orchestrations: {
          look: { title: "Look", on: { round: "grid-revealed" }, do: blocks },
        },
      },
    }).frontend;
    const { errors } = check({
      game: answering({ ...demo.frontend.orchestrations, ...orchestrations }),
    });
    return places(errors);
  };

  it.each([
    ["a cell", `${path}.0.1`, 0],
    ["a cell of each reel", "reel.1", 1],
    ["each cell", "cell", 2],
    ["a win ahead", "round.events.8.payload.candidates.0.symbolId", 0],
  ])("is in the math when it is compared with %s", (_, left, loops) => {
    expect(problemsWith(left, "cherry", loops)).toEqual([]);
    expect(problemsWith(left, "wild", loops)).toEqual([
      `52 at frontend/orchestrations/look/do/0${"/do/0".repeat(loops)}/condition/left`,
    ]);
  });

  it("is not taken for one when it is compared with something else", () => {
    expect(problemsWith("lifecycle", "wild")).toEqual([]);
    expect(problemsWith("event.payload.kind", "wild")).toEqual([]);
  });
});

it("asks nothing of a backend graph but the math's identity", () => {
  const parts = { side: "backend", world: sampleWorld("backend") } as const;
  expect(gameCheck({ game: demo, math, ...parts })).toEqual({
    errors: [],
    warnings: [],
  });
  const other = { ...math, identity: "1".repeat(64) };
  const { errors } = gameCheck({ game: demo, ...parts, math: other });
  expect(places(errors)).toEqual(["50 at math/identity"]);
});

it("never throws, whatever a document that passes the schema holds", () => {
  let checked = 0;
  for (const { json } of samplesIn("invalid/game")) {
    const { document } = json as { document: unknown };
    const parsed = gameSchema.safeParse(document);
    if (!parsed.success) continue;
    checked += 1;
    for (const side of sides) {
      const { errors, warnings } = gameCheck({
        game: parsed.data,
        side,
        world: sampleWorld(side),
        math,
      });
      for (const { at } of [...errors, ...warnings]) expect(at).not.toBe("");
    }
    modeMap(parsed.data, world, math);
  }
  expect(checked).toBeGreaterThan(10);

  // The same with what the group samples do wrong.
  for (const { json } of samplesIn("invalid/group")) {
    const { document } = json as { document: Record<string, unknown> };
    const { children, orchestrations, exposes, triggers, fields } = document;
    const parsed = gameSchema.safeParse({
      ...demo,
      frontend: { children, orchestrations, exposes, triggers, fields },
    });
    if (!parsed.success) continue;
    expect(check({ game: parsed.data }).errors).not.toEqual([]);
    modeMap(parsed.data, world, math);
  }
});

describe("the mode map", () => {
  it("has the demo's one mode, with every kind of event", () => {
    const { modes, lifecycle } = modeMap(demo, world, math);
    expect(lifecycle.map(({ state }) => state)).toEqual([
      "loading",
      "idle",
      "waiting",
      "presenting",
    ]);
    expect(modes).toHaveLength(1);
    expect(modes[0]?.mode).toBe("base");
    expect(
      modes[0]?.events.map(({ kind, answered, by }) => [
        kind,
        answered,
        by.map(({ title, phase }) => `${phase}: ${title}`),
      ]),
    ).toEqual([
      ["round-started", "answered", ["before: Start the amount again"]],
      [
        "spin-started",
        "answered",
        ["main: Spin the reels", "before: Clear the last marks"],
      ],
      ["drawn", "nothing", []],
      ["grid-revealed", "answered", ["main: Stop on the grid"]],
      [
        "win-rules-evaluated",
        "answered",
        ["after: Sparkle each winning symbol", "main: Mark the wins"],
      ],
      [
        "award-applied",
        "answered",
        ["main: Count the award up", "after: Show each win by itself"],
      ],
      [
        "round-completed",
        "answered",
        [
          "main: Play the win flourish",
          "after: Clear the marks when the round ends",
        ],
      ],
    ]);
    expect(modes[0]?.events[3]?.by[0]?.at).toBe(
      "frontend/children/reelSet/orchestrations/stopOnGrid",
    );
  });

  it("shows what is missing, what is claimed and what starts outside", () => {
    const every = samplesIn("valid/games").find(
      ({ name }) => name === "every-part",
    );
    const map = modeMap(gameSchema.parse(every?.json), world, {
      ...math,
      modes: ["base", "free-spins"],
    });
    expect(map.modes.map(({ mode }) => mode)).toEqual(["base", "free-spins"]);
    const events = map.modes[1]?.events ?? [];
    expect(events.find(({ kind }) => kind === "drawn")).toEqual({
      kind: "drawn",
      answered: "missing",
      by: [],
      claimedBy: [],
    });
    expect(
      events.find(({ kind }) => kind === "award-applied")?.claimedBy,
    ).toEqual([
      {
        title: "Show the wins until a press",
        phase: "after",
        at: "frontend/orchestrations/showWins",
      },
      {
        title: "Count the award up",
        phase: "main",
        at: "frontend/children/winPresentation/orchestrations/countUp",
      },
    ]);
    expect(map.outside).toEqual([
      {
        title: "Hold while disconnected",
        phase: "main",
        at: "frontend/orchestrations/holdWhileAway",
        target: "network",
        event: "disconnected",
      },
      {
        title: "Tell symbols which reels move",
        phase: "main",
        at: "frontend/children/reelSet/orchestrations/syncMoving",
        target: "reels",
        event: "movingChanged",
      },
    ]);
  });

  it("is plain data", () => {
    const map = modeMap(demo, world, math);
    expect(JSON.parse(JSON.stringify(map))).toEqual(map);
  });
});

describe("symbol pictures in rule 54", () => {
  const pocket = scenes["pocket-table"]!;
  const symbolWarnings = (
    override: Record<string, (typeof scenes)[string]>,
  ): readonly Problem[] =>
    check({ scenes: { ...scenes, ...override } }).warnings.filter(
      ({ rule, at }) => rule === 54 && at === "frontend/children/reelSet",
    );

  it("is silent when every symbol of the math has a picture, ignoring extra ids", () => {
    expect(
      symbolWarnings({
        "pocket-table": { ...pocket, symbols: ["cherry", "lemon", "wild"] },
      }),
    ).toEqual([]);
  });

  it("warns once for each missing math symbol, naming the symbol and scene", () => {
    const oneMissing = symbolWarnings({
      "pocket-table": { ...pocket, symbols: ["cherry"] },
    });
    expect(oneMissing).toHaveLength(1);
    expect(oneMissing[0]?.message).toContain('"lemon"');
    expect(oneMissing[0]?.message).toContain('"pocket-table"');

    const allMissing = symbolWarnings({
      "pocket-table": { ...pocket, symbols: [] },
    });
    expect(allMissing).toHaveLength(2);
    expect(allMissing.map(({ message }) => message).join()).toContain(
      '"cherry"',
    );
    expect(allMissing.map(({ message }) => message).join()).toContain(
      '"lemon"',
    );
  });

  it("checks the module's own scene even when another scene has the pictures", () => {
    const warnings = symbolWarnings({
      "pocket-table": { ...pocket, symbols: [] },
      other: { ...pocket, symbols: ["cherry", "lemon"] },
    });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]?.message).toContain('"pocket-table"');
  });

  it("warns for each scene missing a symbol when two scenes are used", () => {
    const reelSet = demo.frontend.children["reelSet"];
    if (!reelSet || !("references" in reelSet))
      throw new Error("reelSet missing");
    const otherGame: Game = {
      ...demo,
      scenes: { ...demo.scenes, other: { revision: "1", plays: [] } },
      frontend: {
        ...demo.frontend,
        children: {
          ...demo.frontend.children,
          otherReelSet: {
            ...reelSet,
            references: Object.fromEntries(
              Object.entries(reelSet.references).map(([k, v]) => [
                k,
                "scene" in v && v.scene === "pocket-table"
                  ? { ...v, scene: "other" }
                  : v,
              ]),
            ),
          },
        },
      },
    };
    const warnings = gameCheck({
      game: otherGame,
      side: "frontend",
      world,
      math,
      scenes: {
        "pocket-table": { ...pocket, symbols: ["cherry", "lemon"] },
        other: { ...pocket, symbols: ["cherry"] },
      },
    }).warnings.filter(
      ({ rule, at }) => rule === 54 && at === "frontend/children/otherReelSet",
    );
    expect(warnings.map(({ at, message }) => [at, message])).toEqual([
      [
        "frontend/children/otherReelSet",
        expect.stringContaining('Symbol "lemon" in scene "other"'),
      ],
    ]);
  });

  it("refuses a scene whose portrait layout grid differs from the math", () => {
    const { errors } = gameCheck({
      game: demo,
      side: "frontend",
      world,
      math,
      scenes: {
        "pocket-table": {
          ...pocket,
          portrait: { ...pocket, grid: { columns: 5, rows: 2 } },
        },
      },
    });
    expect(errors.map(({ rule, message }) => [rule, message])).toEqual([
      [53, expect.stringMatching(/portrait.*5 reels of 2.*5 of 3/i)],
    ]);
  });
});

describe("moveTo checks at game load", () => {
  const pocket = scenes["pocket-table"]!;
  const withMoveTo = (
    element: { readonly scene: string; readonly element: string },
    target: unknown,
    overrideScene = pocket,
    targetExpr?: { readonly from: string },
  ) =>
    gameCheck({
      game: {
        ...demo,
        frontend: {
          ...demo.frontend,
          orchestrations: {
            ...demo.frontend.orchestrations,
            travel: {
              title: "Travel",
              phase: "main" as const,
              on: { round: "grid-revealed" as const },
              do: [
                {
                  block: "call" as const,
                  target: "stage",
                  trigger: "moveTo",
                  wait: true,
                  with: {
                    element: { value: element },
                    target: targetExpr ?? { value: target as never },
                  },
                },
              ],
            },
          },
        },
      },
      side: "frontend",
      world,
      math,
      scenes: { ...scenes, "pocket-table": overrideScene },
    }).errors;

  it("refuses an unknown moving element or unknown target element by name, even with a variable target", () => {
    const missingMoving = withMoveTo(
      { scene: "pocket-table", element: "ghost" },
      { column: 0, row: 0 },
    );
    expect(missingMoving.map((e) => e.message).join()).toContain("ghost");

    const missingMovingVarTarget = withMoveTo(
      { scene: "pocket-table", element: "ghost" },
      undefined,
      pocket,
      { from: "event.payload" },
    );
    expect(missingMovingVarTarget.map((e) => e.message).join()).toContain(
      "ghost",
    );

    const missingTarget = withMoveTo(
      { scene: "pocket-table", element: "table" },
      { element: "drum" },
    );
    expect(missingTarget.map((e) => e.message).join()).toContain("drum");
  });

  it("refuses a cell outside the reels by coordinates", () => {
    const out = withMoveTo(
      { scene: "pocket-table", element: "table" },
      { column: 5, row: 0 },
    );
    expect(out.map((e) => e.message).join()).toContain("5");
  });

  it("refuses a target that only landscape has and portrait lacks, by name", () => {
    const landscapeOnly = "spin-button";
    expect(pocket.elements.some((el) => el.id === landscapeOnly)).toBe(true);
    const oneLayout = withMoveTo(
      { scene: "pocket-table", element: "table" },
      { element: landscapeOnly },
      {
        ...pocket,
        portrait: {
          ...pocket,
          elements: pocket.elements.filter((el) => el.id !== landscapeOnly),
        },
      },
    );
    expect(oneLayout.map((e) => e.message).join()).toContain(landscapeOnly);
    expect(oneLayout.map((e) => e.message).join()).toContain("portrait");
  });

  it("refuses an element that would travel to itself, by name", () => {
    const self = withMoveTo(
      { scene: "pocket-table", element: "table" },
      { element: "table" },
    );
    expect(self.map((e) => e.message).join()).toContain("table");
  });

  it("refuses a target element that names another scene", () => {
    const crossScene = withMoveTo(
      { scene: "pocket-table", element: "table" },
      { scene: "other-scene", element: "spin-button" },
    );
    const messages = crossScene.map((e) => e.message).join();
    expect(messages).toContain("spin-button");
    expect(messages).toContain("pocket-table");
  });
});
