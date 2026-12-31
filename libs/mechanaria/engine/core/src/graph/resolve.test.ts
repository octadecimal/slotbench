import { describe, expect, it } from "vitest";
import type { Registry } from "../contract/index.ts";
import { checkGame, gameSchema } from "../document/index.ts";
import { engineFields } from "../engine/index.ts";
import {
  resolveGraph,
  type ResolvedGroup,
  type ResolvedModule,
  type SceneTrees,
} from "./index.ts";
import {
  createLamps,
  gameOf,
  lamp,
  library,
  link,
  onTrigger,
  own,
  shown,
  wait,
} from "./stand-ins.test-support.ts";

const node = (id: string, name = id, ...children: object[]) =>
  ({ id, name, children }) as SceneTrees[string]["elements"][number];

const scenes: SceneTrees = {
  table: {
    elements: [
      node("hud", "hud", node("one-lamp", "lamp", node("one-face", "face"))),
      node("two-lamp", "lamp", node("two-face", "face")),
      node("dark-lamp", "lamp", node("shade")),
    ],
  },
};
const element = (id: string) => ({ scene: "table", element: id });

function resolve(
  frontend: object,
  groups: Registry = [],
  trees = scenes,
  optionalFace = false,
) {
  const { library } = createLamps({ optionalFace });
  return resolveGraph(
    gameOf(frontend),
    "frontend",
    { libraries: [library, ...groups], systems: [], engineFields },
    trees,
  );
}
/** The module at a path such as `pair.left`. */
function moduleAt(top: ResolvedGroup, path: string): ResolvedModule {
  let at: ResolvedGroup | ResolvedModule | undefined = top;
  for (const name of path.split(".")) {
    at = at && "children" in at ? at.children[name] : undefined;
  }
  if (!at || !("library" in at)) throw new Error(`There is no ${path}.`);
  return at;
}
const places = (problems: readonly { rule: unknown; at: string }[]) =>
  problems.map(({ rule, at }) => `${String(rule)} at ${at}`);

const pair = library("test-pair-frontend", {
  children: {
    left: link("test-lamp-frontend", { settings: { name: "left", ms: 20 } }),
    right: link("test-lamp-frontend", { settings: { name: "right" } }),
  },
  triggers: { play: { finishes: "played" }, end: { finishes: "ended" } },
  exposes: {
    settings: { time: { child: "left", setting: "ms" } },
    children: { second: "right" },
  },
  orchestrations: {
    play: onTrigger("play", wait(1)),
    end: onTrigger("end", wait(1)),
  },
});

describe("a link's overrides", () => {
  const plain = resolve({ children: { pair: link("test-pair-frontend") } }, [
    pair,
  ]);
  const changed = resolve(
    {
      children: {
        pair: link("test-pair-frontend", {
          settings: { time: 70 },
          references: { "right.root": element("two-lamp") },
          orchestrations: {
            end: { ...onTrigger("end", wait(9)), title: "Mine" },
          },
        }),
      },
    },
    [pair],
  );

  it("start from the library's own values, then the defaults", () => {
    expect(moduleAt(plain.top, "pair.left").settings).toEqual({
      name: "left",
      ms: 20,
      speaks: false,
      shows: "shown.lamp",
    });
    expect(moduleAt(plain.top, "pair.right").settings["ms"]).toBe(10);
  });

  it("change one setting, one reference and one orchestration, and nothing else", () => {
    expect(changed.problems).toEqual([]);
    const [before, after] = [plain, changed].map(({ top }) => {
      const group = top.children["pair"] as ResolvedGroup;
      const left = moduleAt(top, "pair.left");
      const right = moduleAt(top, "pair.right");
      return {
        left: [left.settings, left.references],
        right: [right.settings, right.references],
        orchestrations: group.group.orchestrations,
      };
    });
    expect(after).toEqual({
      left: [{ ...before?.left[0], ms: 70 }, {}],
      right: [
        before?.right[0],
        { root: element("two-lamp"), face: element("two-face") },
      ],
      orchestrations: {
        play: before?.orchestrations["play"],
        end: { ...before?.orchestrations["end"], title: "Mine", do: [wait(9)] },
      },
    });
  });

  it("reach a setting of a whole child that is exposed", () => {
    const { top } = resolve(
      {
        children: {
          pair: link("test-pair-frontend", { settings: { "second.ms": 5 } }),
        },
      },
      [pair],
    );
    expect(moduleAt(top, "pair.right").settings["ms"]).toBe(5);
    expect(moduleAt(top, "pair.left").settings["ms"]).toBe(20);
  });

  it("win over those of a library in between, also under another name", () => {
    const outer = library("test-outer-frontend", {
      children: {
        inner: link("test-pair-frontend", {
          settings: { time: 30, "second.ms": 31 },
          references: { "left.click": { sound: "gong" } },
        }),
      },
      exposes: {
        settings: { slow: { child: "inner", setting: "second.ms" } },
        children: { inner: "inner" },
      },
    });
    const { top } = resolve(
      {
        children: {
          outer: link("test-outer-frontend", {
            settings: { "inner.time": 40, slow: 41 },
            references: { "inner.left.click": { sound: "chime" } },
          }),
        },
      },
      [pair, outer],
    );
    const left = moduleAt(top, "outer.inner.left");
    expect(left.settings["ms"]).toBe(40);
    expect(left.references["click"]).toEqual({ sound: "chime" });
    expect(moduleAt(top, "outer.inner.right").settings["ms"]).toBe(41);
  });
});

describe("a reference", () => {
  const one = (
    references: object,
    trees = scenes,
    { optionalFace = false } = {},
  ) => {
    const { top, ...rest } = resolve(
      { fields: shown("one"), children: { one: lamp("one", { references }) } },
      [],
      trees,
      optionalFace,
    );
    return { ...rest, references: moduleAt(top, "one").references };
  };
  const at = (name: string) => `frontend/children/one/references/${name}`;
  const click = { sound: "chime" };

  it("that is not set takes the named part under the module's root", () => {
    const result = one({ root: element("one-lamp"), click });
    expect(result.references).toEqual({
      root: element("one-lamp"),
      face: element("one-face"),
      click,
    });
    expect([...result.problems, ...result.warnings]).toEqual([]);
  });

  it("that is set wins over the named part", () => {
    const result = one({
      root: element("one-lamp"),
      face: { ...element("shade"), note: "It is darker." },
      click,
    });
    expect(result.references["face"]).toMatchObject(element("shade"));
    expect(result.warnings).toEqual([]);
  });

  it("with no match stays unset, and is a warning", () => {
    const result = one({ root: element("dark-lamp"), click });
    expect(result.references).toEqual({ root: element("dark-lamp"), click });
    expect(result.problems).toEqual([]);
    expect(places(result.warnings)).toEqual([`30 at ${at("face")}`]);
    expect(result.warnings[0]?.message).toContain('"face"');
  });

  it("with nothing to look under stays unset, as a root or a sound does", () => {
    const result = one({});
    expect(result.references).toEqual({});
    expect(result.problems).toEqual([]);
    expect(places(result.warnings)).toEqual([
      `30 at ${at("root")}`,
      `30 at ${at("face")}`,
      `30 at ${at("click")}`,
    ]);
  });

  describe("that a module can do without", () => {
    const optional = { optionalFace: true };
    const two = {
      table: {
        elements: [node("lamp", "lamp", node("a", "face"), node("b", "face"))],
      },
    };

    it("stays quiet when no part of its name lies under the root", () => {
      const root = element("dark-lamp");
      const result = one({ root, click }, scenes, optional);
      expect(result.references).toEqual({ root, click });
      expect([...result.problems, ...result.warnings]).toEqual([]);
    });

    it("is a warning when two parts are as near", () => {
      const result = one({ root: element("lamp"), click }, two, optional);
      expect(places(result.warnings)).toEqual([`30 at ${at("face")}`]);
    });

    it("is a warning when the root is not set", () => {
      const result = one({ click }, scenes, optional);
      expect(places(result.warnings)).toEqual([
        `30 at ${at("root")}`,
        `30 at ${at("face")}`,
      ]);
    });

    it("is a problem when it names an element that its scene lacks", () => {
      const references = {
        root: element("one-lamp"),
        face: element("gone"),
        click,
      };
      const result = one(references, scenes, optional);
      expect(places(result.problems)).toEqual([`18 at ${at("face")}/element`]);
    });
  });

  it("takes the nearest part, and none when two are as near", () => {
    const deep = (...children: object[]) => ({
      table: { elements: [node("lamp", "lamp", ...children)] },
    });
    const root = element("lamp");
    const nearest = one(
      { root, click },
      deep(node("box", "box", node("far", "face")), node("near", "face")),
    );
    expect(nearest.references["face"]).toEqual(element("near"));
    const two = one(
      { root, click },
      deep(node("a", "face"), node("b", "face")),
    );
    expect(two.references["face"]).toBeUndefined();
    expect(two.warnings[0]?.message).toContain("2");
  });

  it.each([
    ["an element that its scene lacks", element("gone"), "element"],
    [
      "a scene that nobody passed in",
      { scene: "table", element: "x" },
      "scene",
      {},
    ],
  ])(
    "to %s is a problem, and nothing takes its place",
    (_, face, where, trees = scenes) => {
      const root = where === "element" ? element("one-lamp") : face;
      const result = one(
        where === "element" ? { root, face, click } : { root, click },
        trees,
      );
      const name = where === "element" ? "face" : "root";
      expect(places(result.problems)).toEqual([`18 at ${at(name)}/${where}`]);
      expect(result.references["face"]).not.toEqual(element("one-face"));
      // What cannot be found under a missing root is not one more thing to fix.
      expect(result.warnings).toEqual([]);
    },
  );
});

/** A library that holds a group of its own. */
const box = library("test-box-frontend", {
  children: { inner: own({ children: { it: link("test-lamp-frontend") } }) },
});

it("says where the document can set a reference, however deep the module is", () => {
  const { warnings } = resolve(
    {
      children: {
        pair: link("test-pair-frontend"),
        box: link("test-box-frontend"),
        mine: own({
          children: { deep: own({ children: { it: lamp("lamp") } }) },
        }),
      },
    },
    [pair, box],
  );
  const roots = places(warnings).filter((place) => place.endsWith("root"));
  expect(roots).toEqual([
    "30 at frontend/children/pair/references/left.root",
    "30 at frontend/children/pair/references/right.root",
    "30 at frontend/children/box/references/inner.it.root",
    "30 at frontend/children/mine/group/children/deep/group/children/it/references/root",
  ]);
});

it("reports a library that a group of a library links to and that is not registered", () => {
  const holds = (name: string, it: object) =>
    library(name, { children: { deep: own({ children: { it } }) } });
  const gone = holds("test-holds-gone-frontend", link("test-gone-frontend"));
  const old = holds("test-holds-old-frontend", {
    ...link("test-pair-frontend"),
    version: "0.2.0",
  });
  const outer = library("test-outer-frontend", {
    children: { gone: link("test-holds-gone-frontend") },
  });
  const { problems } = resolve(
    {
      children: {
        outer: link("test-outer-frontend"),
        mine: own({ children: { old: link("test-holds-old-frontend") } }),
      },
    },
    [pair, gone, old, outer],
  );
  // The document can only change the link that leads there.
  expect(places(problems)).toEqual([
    "13 at frontend/children/outer/library",
    "13 at frontend/children/mine/group/children/old/library",
  ]);
  expect(problems.map(({ message }) => message)).toEqual([
    'Inside it, at children/gone/children/deep/group/children/it/library: The registry has no library "test-gone-frontend".',
    "Inside it, at children/deep/group/children/it/version: The registry has version 0.1.0 of test-pair-frontend.",
  ]);
});

describe.each([
  ["a library group", "test-named-frontend", "it", "children/it"],
  [
    "a library group inside another",
    "test-around-frontend",
    "deep.named.it",
    "children/deep/group/children/named/children/it",
  ],
])("a reference that %s sets", (_, linked, path, inside) => {
  const unlisted = { scene: "unlisted", element: "one-lamp" };
  // The document does not list this scene, so its tree does not make it part of the game.
  const more = { ...scenes, unlisted: { elements: [node("one-lamp")] } };
  const around = library("test-around-frontend", {
    children: {
      deep: own({ children: { named: link("test-named-frontend") } }),
    },
  });
  const problemsWith = (
    name: string,
    target: object,
    trees: SceneTrees,
    references = {},
  ) => {
    const named = library("test-named-frontend", {
      children: {
        it: link("test-lamp-frontend", { references: { [name]: target } }),
      },
    });
    return resolve(
      { children: { box: link(linked, { references }) } },
      [named, around],
      trees,
    ).problems;
  };

  it.each([
    [
      "a sound that the bank lacks",
      "click",
      { sound: "gong" },
      { sound: "chime" },
      scenes,
      'sound: The sound bank has no "gong".',
    ],
    [
      "a scene that the game lacks",
      "root",
      unlisted,
      element("one-lamp"),
      scenes,
      'scene: The game has no scene "unlisted".',
    ],
    [
      "a scene that the game lacks and that has a tree",
      "root",
      unlisted,
      element("one-lamp"),
      more,
      'scene: The game has no scene "unlisted".',
    ],
    [
      "an element that its scene lacks",
      "root",
      element("gone"),
      element("one-lamp"),
      scenes,
      'element: The scene "table" has no element "gone".',
    ],
  ])(
    "to %s counts once, and not when the game's link replaces it",
    (_, name, target, instead, trees, message) => {
      expect(problemsWith(name, target, trees)).toEqual([
        {
          rule: 18,
          at: "frontend/children/box/library",
          message: `Inside it, at ${inside}/references/${name}/${message}`,
        },
      ]);
      const replaced = { [`${path}.${name}`]: instead };
      expect(problemsWith(name, target, trees, replaced)).toEqual([]);
    },
  );
});

it("says which link inside a library set the reference that counts", () => {
  const named = library("test-named-frontend", {
    children: {
      it: link("test-lamp-frontend", {
        references: { click: { sound: "gong" } },
      }),
    },
  });
  const around = library("test-around-frontend", {
    children: {
      named: link("test-named-frontend", {
        references: { "it.click": { sound: "bell" } },
      }),
    },
  });
  const { problems } = resolve(
    { children: { box: link("test-around-frontend") } },
    [named, around],
  );
  expect(problems.map(({ message }) => message)).toEqual([
    'Inside it, at children/named/references/it.click/sound: The sound bank has no "bell".',
  ]);
});

it("reports a sound that the document itself names and lacks once", () => {
  const json = {
    schemaVersion: 1,
    title: "Test",
    math: { identity: "0".repeat(64) },
    frontend: {
      children: {
        it: link("test-lamp-frontend", {
          references: { click: { sound: "gong" } },
        }),
      },
    },
    backend: {},
    scenes: {},
    stage: [],
  };
  const problem = {
    rule: 18,
    at: "frontend/children/it/references/click/sound",
    message: 'The sound bank has no "gong".',
  };
  // Such a document gives no game, so nobody gets to resolve it and hear of it again.
  expect(checkGame(json)).toEqual({ ok: false, problems: [problem] });
  // Whoever skips that check still hears of it.
  const world = {
    libraries: [createLamps().library],
    systems: [],
    engineFields,
  };
  const game = gameSchema.parse(json);
  expect(resolveGraph(game, "frontend", world, {}).problems).toEqual([problem]);
});

it("reports every problem of the document and of its references together", () => {
  const { problems } = resolve(
    {
      children: {
        gone: link("test-gone-frontend"),
        old: { ...link("test-pair-frontend"), version: "0.2.0" },
        pair: link("test-pair-frontend", {
          references: { "left.root": element("gone") },
          orchestrations: { stop: onTrigger("end", wait(1)) },
        }),
      },
      orchestrations: {
        reach: {
          title: "Reach in",
          do: [{ block: "call", target: "pair.left", trigger: "move" }],
        },
      },
    },
    [pair],
  );
  expect(places(problems)).toEqual([
    "13 at frontend/children/gone/library",
    "13 at frontend/children/old/version",
    "14 at frontend/children/pair/orchestrations/stop",
    "6 at frontend/orchestrations/reach/do/0/target",
    "18 at frontend/children/pair/references/left.root/element",
  ]);
});

it("knows the fields of everything inside, each once", () => {
  const { fields } = resolve(
    { fields: shown("top"), children: { pair: link("test-pair-frontend") } },
    [pair],
  );
  expect(Object.keys(fields)).toEqual(["shown.top", "shown.lamp"]);
});
