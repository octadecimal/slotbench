import {
  defineGroup,
  defineModule,
  type GroupLibrary,
} from "mechanaria-engine-core/contract";
import type { SceneElement } from "mechanaria-engine-frontend/scene";
import { expect, it } from "vitest";
import { child, defaultRoots, gameOf, type Choices } from "./library-game.ts";

const element = (
  id: string,
  name: string,
  children: SceneElement[] = [],
): SceneElement => ({
  id,
  name,
  kind: "group",
  placement: {
    position: { x: 0, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    visible: true,
    opacity: 1,
  },
  children,
});
// As in a scene where one group holds everything that a player reads or presses.
const scenes = {
  table: {
    revision: "r1",
    elements: [
      element("lamp", "lamp"),
      element("hud", "hud", [
        element("win", "win", [
          element("win-box", "box", [element("win-value", "value")]),
          element("win-label", "label"),
        ]),
        element("bet", "bet", [element("bet-label", "label")]),
      ]),
    ],
  },
};
const root = { kind: "element", title: "Root" } as const;
const part = (name: string) =>
  ({ kind: "element", title: name, part: name }) as const;
const on = (element: string) => ({ scene: "table", element });

it("puts a module on the innermost element that has all its parts", () => {
  expect(
    defaultRoots({ root, label: part("label"), value: part("value") }, scenes),
  ).toEqual({ root: on("win") });
  expect(defaultRoots({ root, box: part("box") }, scenes)).toEqual({
    root: on("win"),
  });
  expect(defaultRoots({ root, face: part("face") }, scenes)).toEqual({});
  expect(
    defaultRoots(
      {
        root,
        box: part("box"),
        missing: { ...part("missing"), optional: true },
      },
      scenes,
    ),
  ).toEqual({ root: on("win") });
  // Without parts, the first element will do.
  expect(defaultRoots({ root }, scenes)).toEqual({ root: on("lamp") });
  expect(defaultRoots({ label: part("label") }, scenes)).toEqual({});
});

it("gives modules with the same parts an element each, while there are enough", () => {
  const references = {
    "one.root": root,
    "one.label": part("label"),
    "inner.two.root": root,
    "inner.two.label": part("label"),
    "three.root": root,
    "three.label": part("label"),
    "other.root": root,
    "other.value": part("value"),
    "other.label": part("label"),
  };
  expect(defaultRoots(references, scenes)).toEqual({
    "one.root": on("win"),
    "inner.two.root": on("bet"),
    "three.root": on("win"),
    "other.root": on("win"),
  });
});

const version = "0.1.0";
const about = "Only for this test.";
const readout = defineModule(
  {
    name: "test-readout-frontend",
    version,
    title: "Readout",
    about,
    settings: { time: { type: "number", title: "Time", default: 5 } },
    references: { root, label: part("label") },
  },
  () => {
    throw new Error("Nothing runs here.");
  },
);
const group = (name: string, more: object): GroupLibrary =>
  defineGroup({ name, version, title: name, about, ...more });
const world = (...libraries: GroupLibrary[]) => ({
  libraries: [readout, ...libraries],
  systems: [],
  engineFields: {},
});

it("makes a game of one library, where what a person chose wins", () => {
  const nothing = { settings: {}, references: {} };
  const { game } = gameOf(readout, world(), scenes, nothing);
  expect(game.scenes).toEqual({ table: { revision: "r1", plays: [] } });
  expect(game.frontend.children).toEqual({
    [child]: {
      library: "test-readout-frontend",
      version,
      settings: {},
      references: { root: on("win") },
      orchestrations: {},
    },
  });
  const chosen = { settings: { time: 9 }, references: { root: on("bet") } };
  expect(gameOf(readout, world(), scenes, chosen).choices).toEqual(chosen);
});

it("keeps what a group sets for what is in it, at any depth", () => {
  const chime = defineModule(
    {
      name: "test-chime-frontend",
      version,
      title: "Chime",
      about,
      references: {
        root,
        ring: { kind: "sound", title: "Ring" },
        hum: { kind: "sound", title: "Hum" },
      },
      template: {
        sounds: {
          ring: { title: "Ring", kind: "effect", file: "sounds/ring.wav" },
          hum: { title: "Hum", kind: "effect", file: "sounds/hum.wav" },
        },
      },
    },
    () => {
      throw new Error("Nothing runs here.");
    },
  );
  const link = { library: "test-chime-frontend", version };
  const quiet = { root: on("bet-label"), ring: { sound: "hum" } };
  const inner = group("test-inner-frontend", {
    children: {
      near: { ...link, references: { ring: { sound: "hum" } } },
      far: { ...link, references: quiet },
    },
  });
  const outer = group("test-outer-frontend", {
    children: {
      deep: {
        library: "test-inner-frontend",
        version,
        references: { "far.root": on("bet"), "far.hum": { sound: "ring" } },
      },
      own: {
        title: "Own",
        group: {
          children: { chime: { ...link, references: { root: on("hud") } } },
        },
      },
    },
  });
  const all = { ...world(inner, outer), libraries: [chime, inner, outer] };
  const referencesOf = (references: Choices["references"]) =>
    gameOf(outer, all, scenes, { settings: {}, references }).choices.references;
  const given = {
    "deep.near.root": on("lamp"),
    "deep.near.ring": { sound: "hum" },
    "deep.near.hum": { sound: "hum" },
    // Here the outer group has set two of the three again or for the first time.
    "deep.far.root": on("bet"),
    "deep.far.ring": { sound: "hum" },
    "deep.far.hum": { sound: "ring" },
    "own.chime.root": on("hud"),
    "own.chime.ring": { sound: "ring" },
    "own.chime.hum": { sound: "hum" },
  };
  expect(referencesOf({})).toEqual(given);
  // What a person chose still wins over both.
  const chosen = { "deep.far.root": on("win") };
  expect(referencesOf(chosen)).toEqual({ ...given, ...chosen });
});

it("gives each sound reference the template sound of its module", () => {
  const ringing = defineModule(
    {
      name: "test-bell-frontend",
      version,
      title: "Bell",
      about,
      references: {
        ring: { kind: "sound", title: "Ring" },
        hum: { kind: "sound", title: "Hum" },
      },
      template: {
        sounds: {
          ring: { title: "Ring", kind: "effect", file: "sounds/bell-ring.wav" },
        },
      },
    },
    () => {
      throw new Error("Nothing runs here.");
    },
  );
  const inner = group("test-inner-frontend", {
    children: { bell: { library: "test-bell-frontend", version } },
  });
  const outer = group("test-outer-frontend", {
    children: { deep: { library: "test-inner-frontend", version } },
  });
  const all = { ...world(inner, outer), libraries: [ringing, inner, outer] };
  const nothing = { settings: {}, references: {} };
  const { game, choices } = gameOf(outer, all, scenes, nothing);
  expect(game.sounds).toEqual({
    "bell-ring": {
      title: "Ring",
      kind: "effect",
      loops: false,
      volume: 1,
      placeholder: true,
    },
  });
  expect(choices.references).toEqual({
    "deep.bell.ring": { sound: "bell-ring" },
  });
});

it("has a word for each key that a module names, also inside a group", () => {
  const sign = defineModule(
    {
      name: "test-sign-frontend",
      version,
      title: "Sign",
      about,
      settings: { word: { type: "word", title: "Word", default: "openNow" } },
    },
    () => {
      throw new Error("Nothing runs here.");
    },
  );
  const signs = group("test-signs-frontend", {
    children: {
      one: { library: "test-sign-frontend", version },
      other: {
        library: "test-sign-frontend",
        version,
        settings: { word: "bye" },
      },
    },
  });
  const libraries = [sign, signs];
  const nothing = { settings: {}, references: {} };
  const { game } = gameOf(signs, { ...world(), libraries }, scenes, nothing);
  expect(game.text).toEqual({ en: { openNow: "Open now", bye: "Bye" } });
});

it("leaves a group that links to itself to the check of the graph", () => {
  const circle = group("test-circle-frontend", {
    children: { again: { library: "test-circle-frontend", version } },
  });
  const nothing = { settings: {}, references: {} };
  const { face } = gameOf(circle, world(circle), scenes, nothing);
  expect(face).toBeUndefined();
});
