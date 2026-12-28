import { expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import {
  createRunning,
  defineGroup,
  defineModule,
  jsonSchema,
  type Problem,
} from "mechanaria-engine-core/contract";
import {
  checkGame,
  gameSchema,
  type Game,
} from "mechanaria-engine-core/document";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { z } from "zod";
import {
  pocketMath,
  pocketWorld,
} from "../create-document/samples.test-support.ts";
import { read } from "../reading/index.ts";
import type { Target } from "../selection/index.ts";
import {
  openStandIn,
  standInGame,
  standInMath,
  standInScenes,
  standInWorld,
} from "../stand-in/index.ts";
import { checksOf, issuesOf } from "./index.ts";

const folder = new URL(
  "../../../../engine/core/schemas/samples/invalid/game/",
  import.meta.url,
);
const sampleSchema = z.object({
  fails: z.object({ rule: z.union([z.number(), z.string()]), at: z.string() }),
  math: z.unknown().optional(),
  scenes: z
    .record(
      z.string(),
      z.object({
        elements: z.array(z.unknown()),
        grid: z.object({ columns: z.number(), rows: z.number() }).optional(),
      }),
    )
    .optional(),
  document: z.unknown(),
});
const elementSchema: z.ZodType<{
  id: string;
  name: string;
  kind: string;
  children: z.output<typeof elementSchema>[];
}> = z.lazy(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    kind: z.string().default("shape"),
    children: z.array(elementSchema),
  }),
);

/** The list of one of the core's samples of a game that fails one rule. */
function sample(name: string) {
  const parsed = sampleSchema.parse(
    JSON.parse(readFileSync(new URL(`${name}.json`, folder), "utf8")),
  );
  const checked = checkGame(jsonSchema.parse(parsed.document));
  if (!checked.ok) return undefined;
  const game: Game = checked.value;
  let math = { ...pocketMath, identity: game.math.identity };
  if (parsed.math !== undefined) {
    const facts = checkMathFacts(parsed.math);
    if (!facts.ok) throw new Error("The sample's math cannot be read.");
    math = facts.value;
  }
  const scenes = Object.fromEntries(
    Object.keys(game.scenes).map((id) => [
      id,
      {
        id,
        revision: "1",
        grid: parsed.scenes?.[id]?.grid ?? {
          columns: math.grid.reels,
          rows: math.grid.rows,
        },
        symbols: [],
        elements: z
          .array(elementSchema)
          .parse(parsed.scenes?.[id]?.elements ?? []),
      },
    ]),
  );
  const reading = read({ game, world: pocketWorld, math, scenes });
  return { fails: parsed.fails, reading, issues: issuesOf({ game, reading }) };
}

const orchestration = "Show the orchestration";
const action = "Show the action";
const unanswered =
  "The math package records this event. The game cannot run until it is answered.";

interface Row {
  readonly title: string;
  /** What the first button says, when there is one. */
  readonly show?: string;
  readonly target?: Target;
  /** The core's own words, when left out. */
  readonly text?: string;
}

/** By sample, its row. */
const rows: Readonly<Record<string, Row>> = {
  "rule-06-inside-a-group": {
    title: "Probe · names something it cannot reach",
    show: action,
    target: {
      kind: "block",
      at: "frontend/children/intro/group/orchestrations/probe/do/0",
    },
  },
  "rule-18-element-not-in-its-scene": {
    title: "Label · names something the game does not have",
    show: "Show the module",
    target: { kind: "module", path: "frontend/children/win/" },
  },
  "rule-18-moves-an-element-of-no-scene": {
    title: "Probe · names something the game does not have",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/drawn/do/0" },
  },
  "rule-18-plays-no-sound": {
    title: "Probe · names something the game does not have",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/drawn/do/0" },
  },
  "rule-18-sets-no-element": {
    title: "Probe · names something the game does not have",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/drawn/do/0" },
  },
  "rule-18-sets-no-scene": {
    title: "Probe · names something the game does not have",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/drawn/do/0" },
  },
  "rule-18-sets-no-sound": {
    title: "Probe · names something the game does not have",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/drawn/do/0" },
  },
  "rule-18-starts-with-no-element": {
    title: "The game · names something the game does not have",
  },
  "rule-18-starts-with-no-scene": {
    title: "The game · names something the game does not have",
  },
  "rule-18-starts-with-no-sound": {
    title: "The game · names something the game does not have",
  },
  "rule-30-nothing-to-fill-a-reference": {
    title: "Label · value is not set",
    show: "Show the module",
    target: { kind: "module", path: "frontend/children/win/" },
    text: 'Pick an element. Nothing under the root is called "value".',
  },
  "rule-50-another-math": {
    title: "The game is made for another math",
    show: "Show the math",
    target: { kind: "math" },
  },
  "rule-51-nothing-answers": {
    title: "Stop drawn has no orchestration",
    show: "Show on the mode map",
    target: { kind: "mode-map" },
    text: unanswered,
  },
  "rule-51-only-claimed": {
    title: "Award applied has no orchestration",
    show: "Show on the mode map",
    target: { kind: "mode-map" },
    text: `${unanswered} It is claimed, but one that no claim reaches would be passed over.`,
  },
  "rule-52-no-such-symbol": {
    title: "Answer · compares a symbol that the math does not have",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/win/do/0/do/0" },
  },
  "rule-53-another-grid": {
    title: "Scene table · does not fit the math's grid",
    show: "Show the scene",
    target: { kind: "scene", scene: "table" },
  },
  "rule-54-drawn-by-code": {
    title: "Label draws in code",
    show: "Show the module",
    target: { kind: "module", path: "frontend/children/win/" },
    text: "The text until Scenaria has a text element.",
  },
  "rule-55-reads-what-is-kept": {
    title: "Answer · may differ after a jump",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/start/do/1" },
  },
  "rule-56-branches-differ": {
    title: "Answer · may differ after a jump",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/start/do/0" },
  },
  "rule-57-answers-to-one-trigger": {
    title: "Answer · may differ after a jump",
    show: orchestration,
    target: {
      kind: "orchestration",
      at: "frontend/children/box/group/orchestrations/quick",
    },
  },
  "rule-57-at-the-same-time": {
    title: "Answer · may differ after a jump",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/start/do/0/do/1" },
  },
  "rule-57-nobody-waits": {
    title: "Answer · may differ after a jump",
    show: action,
    target: { kind: "block", at: "frontend/orchestrations/start/do/0" },
  },
};

it("has a row for every sample of the core's check that can be opened", () => {
  const opened = readdirSync(folder)
    .filter((file) => file.startsWith("rule-"))
    .map((file) => file.replace(".json", ""))
    .filter((name) => sample(name));
  expect(opened).toEqual(Object.keys(rows));
});

it.each(Object.entries(rows))("lists %s", (name, expected) => {
  const found = sample(name);
  if (!found) throw new Error("The sample does not open.");
  const { fails, reading, issues } = found;
  const problem = [...reading.errors, ...reading.warnings].find(
    ({ rule, at }) => rule === fails.rule && at === fails.at,
  );
  if (!problem) throw new Error("The core does not find it.");
  const row = issues.find((issue) => issue.title === expected.title);
  expect(row?.severity).toBe(
    reading.errors.includes(problem) ? "error" : "warning",
  );
  expect(row?.text).toBe(expected.text ?? problem.message);
  expect(row?.places[0]?.show).toBe(expected.show);
  expect(row?.places[0]?.target).toEqual(expected.target);
});

/** The list of the stand-in game with problems of the test's own. */
async function listed(errors: Problem[], warnings: Problem[] = []) {
  const { studio } = await openStandIn();
  const { game, reading } = studio.document.read();
  return issuesOf({ game, reading: { ...reading, errors, warnings } });
}

const lamp = "frontend/children/meter//children/lamp/";
const link = "frontend/children/meter";

it.each([
  [2, "a value does not fit"],
  [5, "a name is taken"],
  [6, "names something it cannot reach"],
  [7, "a call has the wrong parameters"],
  [8, "a call keeps what it does not wait for"],
  [9, "reads what nothing declares"],
  [10, "sets a field of the engine"],
  [11, "a field is declared twice"],
  [12, "leads back to itself"],
  [13, "links a library that is not there"],
  [14, "changes what the library does not have"],
  [15, "shows what its children do not have"],
  [16, "a trigger has no answer"],
  [17, "replaces what is locked"],
  [18, "names something the game does not have"],
  [52, "compares a symbol that the math does not have"],
  [53, "does not fit the math's grid"],
  [55, "may differ after a jump"],
  [56, "may differ after a jump"],
  [57, "may differ after a jump"],
])("words rule %i and leads to its place", async (rule, words) => {
  const [issue] = await listed([
    { rule, at: `${link}/library`, message: "Why." },
  ]);
  expect(issue).toMatchObject({
    severity: "error",
    title: `Meter · ${words}`,
    text: "Why.",
    places: [
      {
        show: "Show the group",
        target: { kind: "module", path: `${link}/` },
      },
    ],
  });
});

it("leads from inside a library group to the nearest place first", async () => {
  const [issue] = await listed([
    { rule: 6, at: `${link}/orchestrations/lamp.look/do/0`, message: "Why." },
  ]);
  expect(issue?.places.map(({ target }) => target)).toEqual([
    { kind: "module", path: `${link}/` },
  ]);
  const [root] = await listed(
    [],
    [
      {
        rule: 30,
        at: `${link}/references/lamp.root`,
        message: 'The element "root" is not set.',
      },
    ],
  );
  expect(root).toMatchObject({
    title: "Lamp · root is not set",
    text: "Pick an element.",
    places: [{ show: "Show the module", target: { path: lamp } }],
  });
});

it("leads to an orchestration, to a scene and to the math", async () => {
  const at = "frontend/orchestrations/started";
  const issues = await listed([
    { rule: 6, at: `${at}/do/0`, message: "Why." },
    { rule: 53, at: "scenes/main", message: "Why." },
    { rule: 18, at: "stage/0", message: "Why." },
    { rule: 50, at: "math/identity", message: "Why." },
    { rule: 9, at: "frontend/fields/nothing", message: "Why." },
    { rule: 51, at: "frontend/orchestrations", message: 'x "variable-set"' },
  ]);
  expect(
    issues.map(({ title, places }) => [
      title,
      places.map(({ show, target }) => `${show}: ${target.kind}`),
    ]),
  ).toEqual([
    [
      "Round started · names something it cannot reach",
      ["Show the orchestration: orchestration"],
    ],
    ["Scene main · does not fit the math's grid", ["Show the scene: scene"]],
    [
      "The stage · names something the game does not have",
      ["Show the scene: scene"],
    ],
    ["The game is made for another math", ["Show the math: math"]],
    // No view shows the fields of the game, so the row has no button.
    ["The game · reads what nothing declares", []],
    ["Variable-set has no orchestration", ["Show on the mode map: mode-map"]],
  ]);
  expect(issues.at(-1)?.text).toBe(
    "The math package records this event. The game cannot run until it is answered.",
  );
});

it("puts errors first, then unset references, unused sounds and code", async () => {
  const { studio } = await openStandIn({
    document: {
      ...standInGame,
      sounds: {
        ...standInGame.sounds,
        coin: { title: "Coin shower", kind: "effect" },
      },
      frontend: { ...standInGame.frontend, orchestrations: {} },
    },
  });
  studio.document.run({
    command: "clear-reference",
    at: { link: "frontend/children/button", name: "press" },
  });
  expect(
    issuesOf(studio.document.read()).map(({ severity, title }) => [
      severity,
      title,
    ]),
  ).toEqual([
    ["error", "Round started has no orchestration"],
    ["error", "Round completed has no orchestration"],
    ["warning", "Button · press is not set"],
    ["warning", "Click is not used"],
    ["warning", "Coin shower is not used"],
    ["warning", "Lamp draws in code"],
  ]);
});

it("counts one row more for a cleared root with its parts, until undo", async () => {
  const { studio } = await openStandIn();
  const list = () => issuesOf(studio.document.read());
  const before = list().length;
  expect(
    studio.document.run({
      command: "clear-reference",
      at: { link: "frontend/children/button", name: "root" },
    }),
  ).toEqual([]);
  expect(list()).toHaveLength(before + 1);
  expect(list()).toContainEqual(
    expect.objectContaining({
      title: "Button · root is not set",
      text: "Pick an element. 1 part takes its element from it.",
    }),
  );
  // The panel counts it as the list does.
  const { game, reading } = studio.document.read();
  expect(checksOf(game, reading).references).toEqual({ unset: 1, lost: 0 });
  studio.document.undo();
  expect(list()).toHaveLength(before);
});

it("works the list out once for each reading", async () => {
  const { studio } = await openStandIn();
  const state = studio.document.read();
  expect(issuesOf(state)).toBe(issuesOf(state));
});

it("counts only references as unset or lost", async () => {
  const { studio } = await openStandIn();
  const { game, reading } = studio.document.read();
  const at = (rule: number, at: string, message = "Why.") => ({
    rule,
    at,
    message,
  });
  const inside = (where: string) => `Inside it, at ${where}: Why.`;
  expect(
    checksOf(game, {
      ...reading,
      warnings: [at(30, `${link}/references/lamp.glow`)],
      errors: [
        at(18, `${link}/references/lamp.root/element`),
        at(
          18,
          `${link}/library`,
          inside("children/lamp/references/root/element"),
        ),
        // A call inside the group with a sound that is not there.
        at(
          18,
          `${link}/library`,
          inside("orchestrations/look/do/0/with/sound"),
        ),
        at(14, `${link}/references/nothing`),
        at(18, "stage/0"),
      ],
    }).references,
  ).toEqual({ unset: 1, lost: 2 });
});

/** What the core and the list say of a document of the test's own. */
function readWith(
  document: object,
  { world = standInWorld, scenes = standInScenes, math = standInMath } = {},
) {
  const game = gameSchema.parse(jsonSchema.parse(document));
  const reading = read({ game, world, scenes, math });
  return { game, reading };
}

it("says nothing of the events while a library is missing", () => {
  const { game, reading } = readWith({
    ...standInGame,
    frontend: {
      ...standInGame.frontend,
      children: { gone: { library: "stand-in-gone", version: "1.0.0" } },
    },
  });
  expect(checksOf(game, reading).events).toBeUndefined();
});

it("still counts the events when an orchestration runs itself", () => {
  const { game, reading } = readWith({
    ...standInGame,
    frontend: {
      ...standInGame.frontend,
      orchestrations: {
        ...standInGame.frontend.orchestrations,
        again: {
          title: "Again",
          do: [{ block: "run", orchestration: "again" }],
        },
      },
    },
  });
  expect(reading.errors.map(({ rule }) => rule)).toContain(12);
  expect(checksOf(game, reading).events).toEqual({ answered: 2, of: 2 });
});

it("keeps a scene's whole id when it holds a slash", () => {
  const { main } = standInScenes;
  if (!main) throw new Error("There is no scene.");
  const id = "harbor/day";
  const issues = issuesOf(
    readWith(
      {
        ...standInGame,
        scenes: { [id]: { revision: "1" } },
        stage: [id],
        frontend: { ...standInGame.frontend, children: {} },
      },
      { scenes: { [id]: { ...main, id, grid: { columns: 1, rows: 1 } } } },
    ),
  );
  expect(issues).toContainEqual(
    expect.objectContaining({
      title: "Scene harbor/day · does not fit the math's grid",
      places: [
        { show: "Show the scene", target: { kind: "scene", scene: id } },
      ],
    }),
  );
});

it("tells apart two looks of which one begins as the other", () => {
  const drawing = (name: string, title: string, what: string) =>
    defineModule(
      {
        name,
        version: "1.0.0",
        title,
        about: "Draws.",
        drawnByCode: [{ what, until: "later." }],
      },
      (_context, published) =>
        createRunning(published, () => ({ triggers: {} })),
    );
  const issues = issuesOf(
    readWith(
      {
        ...standInGame,
        frontend: {
          ...standInGame.frontend,
          children: {
            bold: { library: "stand-in-bold", version: "1.0.0" },
            plain: { library: "stand-in-plain", version: "1.0.0" },
          },
        },
      },
      {
        world: {
          ...standInWorld,
          libraries: [
            drawing("stand-in-plain", "Plain", "Text"),
            drawing("stand-in-bold", "Bold", "Text (bold)"),
          ],
        },
      },
    ),
  );
  expect(
    issues
      .filter(({ title }) => title.endsWith("in code"))
      .map(({ title, places }) => [title, places[0]?.target]),
  ).toEqual([
    ["Bold draws in code", { kind: "module", path: "frontend/children/bold/" }],
    [
      "Plain draws in code",
      { kind: "module", path: "frontend/children/plain/" },
    ],
  ]);
});

it("leads to an orchestration inside a library group, then to the group", () => {
  const broken = defineGroup({
    name: "stand-in-broken",
    version: "1.0.0",
    title: "Broken",
    about: "Sets what nothing declares.",
    orchestrations: {
      look: {
        title: "Look",
        do: [{ block: "set", field: "nothing", to: { value: 1 } }],
      },
    },
  });
  const [issue] = issuesOf(
    readWith(
      {
        ...standInGame,
        frontend: {
          ...standInGame.frontend,
          children: {
            broken: { library: "stand-in-broken", version: "1.0.0" },
          },
        },
      },
      { world: { ...standInWorld, libraries: [broken] } },
    ),
  );
  // The core reports it at the link, so the group is as near as the list gets.
  expect(issue?.places.map(({ target }) => target)).toEqual([
    { kind: "module", path: "frontend/children/broken/" },
  ]);
});

it("works the list out again for another game", async () => {
  const { studio } = await openStandIn();
  const { game, reading } = studio.document.read();
  const first = issuesOf({ game, reading });
  const sounds = {
    ...game.sounds,
    coin: {
      title: "Coin",
      kind: "effect",
      loops: false,
      volume: 1,
      placeholder: false,
    } as const,
  };
  expect(issuesOf({ game: { ...game, sounds }, reading })).toHaveLength(
    first.length + 1,
  );
});

it("leads a missing symbol picture warning to the Symbols module", () => {
  const symbolsModule = defineModule(
    {
      name: "stand-in-symbols",
      version: "1.0.0",
      title: "Symbols",
      about: "Draws symbols.",
      references: {
        root: { kind: "element", title: "Reel area" },
      },
      drawnByCode: [
        {
          what: "The symbols",
          until: "the scene has a picture for it.",
          forEachSymbol: "root",
        },
      ],
    },
    (_context, published) => createRunning(published, () => ({ triggers: {} })),
  );
  const readSymbols = (pictured: readonly string[]) =>
    readWith(
      {
        ...standInGame,
        frontend: {
          ...standInGame.frontend,
          children: {
            symbols: {
              library: "stand-in-symbols",
              version: "1.0.0",
              references: {
                root: { scene: "main", element: "spare" },
              },
            },
          },
        },
      },
      {
        world: { ...standInWorld, libraries: [symbolsModule] },
        math: { ...standInMath, symbols: ["cherry", "lemon"] },
        scenes: {
          main: {
            ...standInScenes.main!,
            symbols: pictured,
          },
        },
      },
    );
  const reading = readSymbols(["cherry"]);
  const issues = issuesOf(reading);
  const missing = issues.filter(({ text }) => text.includes('"lemon"'));
  expect(missing).toHaveLength(1);
  expect(missing[0]?.places[0]?.target).toEqual({
    kind: "module",
    path: "frontend/children/symbols/",
  });
  expect(issues.filter(({ text }) => text.includes('"cherry"'))).toEqual([]);
  expect(reading.reading.top.children[0]?.drawnByCode).toHaveLength(1);
  expect(
    readSymbols(["cherry", "lemon"]).reading.top.children[0]?.drawnByCode,
  ).toEqual([]);
});
