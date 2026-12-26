import { expect, it } from "vitest";
import { defineGroup, jsonSchema } from "mechanaria-engine-core/contract";
import { gameSchema } from "mechanaria-engine-core/document";
import { pocketWorld } from "../create-document/samples.test-support.ts";
import { read } from "../reading/index.ts";
import {
  standInGame,
  standInMath,
  standInScenes,
  standInWorld,
} from "../stand-in/index.ts";
import { soundUses } from "./index.ts";

function usesOf(document: object, libraries = standInWorld.libraries) {
  const game = gameSchema.parse(jsonSchema.parse(document));
  const reading = read({
    game,
    math: standInMath,
    scenes: standInScenes,
    // The stand-in has no audio system, so this takes the sample's.
    world: { ...standInWorld, libraries, systems: pocketWorld.systems },
  });
  return soundUses(game, reading);
}

it("finds a sound that a module, a scene and an orchestration use", () => {
  const uses = usesOf({
    ...standInGame,
    sounds: {
      ...standInGame.sounds,
      // A sound may be called what every object has.
      constructor: { title: "Nobody's", kind: "effect" },
    },
    scenes: { main: { revision: "1", plays: ["ping"] } },
    frontend: {
      ...standInGame.frontend,
      orchestrations: {
        ...standInGame.frontend.orchestrations,
        started: {
          title: "Round started",
          on: { round: "round-started" },
          do: [{ block: "run", orchestration: "chime" }],
        },
        chime: {
          title: "Chime",
          do: [
            {
              block: "if",
              condition: {
                left: { value: 1 },
                is: "equal",
                right: { value: 1 },
              },
              then: [
                {
                  block: "call",
                  target: "audio",
                  trigger: "play",
                  with: { sound: { value: "ping" } },
                },
              ],
            },
          ],
        },
      },
    },
  });
  expect(uses.get("ping")?.map(({ by, title }) => [by, title])).toEqual([
    ["module", "Lamp"],
    // Not the one that runs it.
    ["orchestration", "Chime"],
    ["scene", "main"],
  ]);
  expect(uses.get("click")).toEqual([
    {
      by: "module",
      title: "Button",
      part: "Press",
      target: { kind: "module", path: "frontend/children/button/" },
    },
  ]);
  expect(uses.get("constructor")).toEqual([]);
});

const play = (sound: object) => ({
  block: "call",
  target: "audio",
  trigger: "play",
  with: { sound },
});

/** The stand-in game with sounds of the test's own, and what plays them. */
function withOrchestrations(
  orchestrations: object,
  { fields = {}, children = {} } = {},
) {
  const extra = ["horn", "drum", "bell", "gong"].map(
    (id) => [id, { title: id, kind: "effect" }] as const,
  );
  return {
    ...standInGame,
    sounds: { ...standInGame.sounds, ...Object.fromEntries(extra) },
    frontend: {
      ...standInGame.frontend,
      fields,
      children: { ...standInGame.frontend.children, ...children },
      orchestrations,
    },
  };
}

const byOrchestration = (uses: ReturnType<typeof usesOf>, sound: string) =>
  uses
    .get(sound)
    ?.filter(({ by }) => by === "orchestration")
    .map(({ title }) => title);

it("counts what a field starts with and what a block sets it to", () => {
  const uses = usesOf(
    withOrchestrations(
      {
        choose: {
          title: "Choose",
          do: [{ block: "set", field: "chosen", to: { value: "drum" } }],
        },
      },
      { fields: { chosen: { type: "sound", start: "horn" } } },
    ),
  );
  expect(uses.get("horn")?.map(({ by, title }) => [by, title])).toEqual([
    ["field", "chosen"],
  ]);
  expect(byOrchestration(uses, "drum")).toEqual(["Choose"]);
  expect(uses.get("bell")).toEqual([]);
});

it("takes every text of a data field and of a list for a sound", () => {
  const uses = usesOf(
    withOrchestrations(
      {
        fill: {
          title: "Fill",
          do: [
            { block: "set", field: "table", to: { value: { win: "drum" } } },
          ],
        },
        fromData: {
          title: "From data",
          do: [play({ from: "table.first" })],
        },
        fromList: {
          title: "From a list",
          do: [
            {
              block: "for-each",
              item: "one",
              in: { value: ["bell"] },
              do: [play({ from: "one" })],
            },
          ],
        },
        fromField: {
          title: "From a list in a field",
          do: [
            {
              block: "for-each",
              item: "one",
              in: { from: "queue" },
              do: [play({ from: "one.sound" })],
            },
          ],
        },
      },
      {
        fields: {
          table: { type: "data", start: { first: "horn" } },
          queue: { type: "data", start: [{ sound: "gong" }] },
        },
      },
    ),
  );
  expect(byOrchestration(uses, "horn")).toEqual(["From data"]);
  expect(byOrchestration(uses, "drum")).toEqual(["From data"]);
  expect(byOrchestration(uses, "bell")).toEqual(["From a list"]);
  expect(byOrchestration(uses, "gong")).toEqual(["From a list in a field"]);
});

const chimes = defineGroup({
  name: "stand-in-chimes",
  version: "1.0.0",
  title: "Chimes",
  about: "Rings.",
  orchestrations: {
    ring: { title: "Ring", do: [play({ value: "bell" })] },
  },
});

it("finds a sound inside a library group, and in what replaces it there", () => {
  const linked = (orchestrations: object) =>
    usesOf(
      withOrchestrations(
        {},
        {
          children: {
            chimes: {
              library: "stand-in-chimes",
              version: "1.0.0",
              orchestrations,
            },
          },
        },
      ),
      [...standInWorld.libraries, chimes],
    );
  const own = linked({});
  expect(byOrchestration(own, "bell")).toEqual(["Ring"]);
  const replaced = linked({
    ring: { title: "Other ring", do: [play({ value: "gong" })] },
  });
  expect(byOrchestration(replaced, "bell")).toEqual([]);
  expect(byOrchestration(replaced, "gong")).toEqual(["Other ring"]);
});

it("follows a reference that the game changes", () => {
  const { button } = standInGame.frontend.children;
  const uses = usesOf(
    withOrchestrations(
      {},
      {
        children: {
          button: {
            ...button,
            references: { ...button.references, press: { sound: "horn" } },
          },
        },
      },
    ),
  );
  expect(uses.get("horn")?.map(({ title }) => title)).toEqual(["Button"]);
  expect(uses.get("click")).toEqual([]);
});
