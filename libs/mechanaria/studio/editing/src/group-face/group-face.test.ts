import { defineGroup, type Json } from "mechanaria-engine-core/contract";
import type { World } from "mechanaria-engine-core/document";
import { describe, expect, it } from "vitest";
import { groupsGame, groupsWorld, openStandIn } from "../stand-in/index.ts";
import { gameBoard, groupBoard, groupTrail, type GroupBoard } from "./index.ts";

async function opened(document: Json = groupsGame, world: World = groupsWorld) {
  const { studio } = await openStandIn({ document, world });
  const { game, reading } = studio.document.read();
  const scenes = studio.scenes.read();
  const group = (title: string) => {
    const node = reading.top.children.find((child) => child.title === title);
    if (!node) throw new Error(`No group called ${title}.`);
    const board = groupBoard(game, reading, node.path);
    if (!board) throw new Error(`${title} is no group.`);
    return board;
  };
  return { game, reading, scenes, group };
}

describe("the edges of a group", () => {
  it("leads an exposed trigger and its event to the child", async () => {
    const { group } = await opened();
    const { triggers, events } = group("Cabinet");
    expect(triggers.find(({ name }) => name === "spin")).toEqual({
      name: "spin",
      text: "spin(speed)",
      finishes: "spun",
      behind: [{ kind: "trigger", child: "wheel", name: "spin" }],
    });
    expect(events.find(({ name }) => name === "spun")?.behind).toEqual([
      { kind: "event", child: "wheel", name: "spun" },
    ]);
    expect(events.find(({ name }) => name === "clicked")?.behind).toEqual([
      { kind: "event", child: "wheel", name: "tick" },
    ]);
  });

  it("leads its own trigger to the orchestration that answers it", async () => {
    const { group } = await opened();
    const { triggers, events, orchestrations } = group("Cabinet");
    expect(triggers.find(({ name }) => name === "celebrate")?.behind).toEqual([
      { kind: "answer", orchestration: "celebrateIt" },
    ]);
    expect(events.find(({ name }) => name === "celebrated")?.behind).toEqual([
      { kind: "answer", orchestration: "celebrateIt" },
    ]);
    expect(orchestrations.find(({ name }) => name === "celebrateIt")).toEqual(
      expect.objectContaining({
        on: "celebrate",
        announces: "celebrated",
        calls: ["wheel.stop"],
        runs: ["Rest"],
      }),
    );
    expect(
      orchestrations.find(({ name }) => name === "rest"),
    ).not.toHaveProperty("on");
  });

  it("names a child that is exposed whole, and the exposed setting", async () => {
    const { group } = await opened();
    const { whole, settings, children } = group("Cabinet");
    expect(whole).toEqual([{ name: "light", child: "lamp" }]);
    expect(children.find(({ name }) => name === "lamp")?.whole).toEqual([
      "light",
    ]);
    expect(settings).toContainEqual({
      name: "turns",
      title: "Turns",
      from: "Wheel",
    });
  });

  it("shows a group inside a group, with its path back to the game", async () => {
    const { game, reading, group } = await opened();
    const { triggers, children } = group("Cabinet");
    const drawer = children.find(({ name }) => name === "drawer");
    if (!drawer) throw new Error("No drawer.");
    expect(drawer.node.kind).toBe("group");
    expect(drawer.triggers).toEqual([
      { name: "shut", text: "shut()", outside: ["shut"] },
    ]);
    expect(drawer.events).toEqual([{ name: "closed", outside: ["closed"] }]);
    expect(triggers.find(({ name }) => name === "shut")?.behind).toEqual([
      { kind: "trigger", child: "drawer", name: "shut" },
    ]);
    expect(
      groupTrail(reading.top, drawer.node.path).map(({ title }) => title),
    ).toEqual(["Stand-in", "Cabinet", "Drawer"]);
    expect(
      groupBoard(game, reading, drawer.node.path)?.triggers.map(
        ({ behind }) => behind,
      ),
    ).toEqual([[{ kind: "answer", orchestration: "shutIt" }]]);
  });

  it("marks the orchestration that the game replaces", async () => {
    const { group } = await opened();
    expect(
      group("Turner").orchestrations.map(({ title, overridden, on }) => ({
        title,
        overridden,
        on,
      })),
    ).toEqual([
      { title: "Turn at the start", overridden: false, on: "round-started" },
      { title: "Turn twice", overridden: true, on: "wheel.tick" },
    ]);
  });

  it("is only for the game and groups", async () => {
    const { game, reading, group } = await opened();
    const wheel = group("Cabinet").children[0];
    expect(wheel?.node.kind).toBe("module");
    expect(groupTrail(reading.top, wheel?.node.path ?? "")).toEqual([]);
    expect(groupBoard(game, reading, "nowhere")).toBeUndefined();
  });
});

describe("the game as the top group", () => {
  it("has a card for each child with its references", async () => {
    const { reading, scenes } = await opened();
    const { cards, orchestrations } = gameBoard(reading, scenes);
    expect(cards.map(({ node, type }) => [node.title, type])).toEqual([
      ["Cabinet", undefined],
      ["Turner", undefined],
    ]);
    expect(cards[1]?.references).toEqual([
      {
        label: "Wheel",
        byName: 0,
        moved: false,
        target: ["main", "spare"],
      },
    ]);
    expect(cards[0]?.references).toEqual([
      { label: "Wheel", byName: 0, moved: false },
      { label: "Lamp", byName: 0, moved: false },
      { label: "Drawer · Wheel", byName: 0, moved: false },
    ]);
    // Nothing answers the round's events, which the whole list is missing.
    expect(orchestrations).toEqual({ count: 0, problem: true });
  });

  it("counts the parts found by name, and marks a part set by hand", async () => {
    const { studio } = await openStandIn();
    const { reading } = studio.document.read();
    const [meter, button] = gameBoard(reading, studio.scenes.read()).cards;
    expect([meter?.type, button?.type]).toEqual([undefined, "Button"]);
    expect(button?.references).toEqual([
      {
        label: "root",
        byName: 1,
        moved: false,
        target: ["main", "button"],
      },
    ]);
    expect(meter?.references).toEqual([
      {
        label: "Lamp",
        byName: 0,
        moved: false,
        target: ["main", "lamp"],
      },
      {
        label: "Counter",
        byName: 0,
        moved: false,
        target: ["main", "counter"],
      },
      {
        label: "Counter · Number",
        byName: 0,
        moved: true,
        target: ["main", "spare"],
      },
    ]);
  });
});

const version = "1.0.0";
const wheel = { library: "stand-in-wheel", version };
const stop = { block: "call", target: "wheel", trigger: "stop" };

/** A game whose only child is one inline group. */
const gameWith = (children: Json) => ({
  ...groupsGame,
  frontend: { children, orchestrations: {} },
});

describe("names and links that are less usual", () => {
  it("leads a trigger under other names, and one exposed twice", async () => {
    const { group } = await opened(
      gameWith({
        box: {
          title: "Box",
          group: {
            children: { wheel },
            exposes: {
              triggers: {
                go: { child: "wheel", trigger: "spin" },
                again: { child: "wheel", trigger: "spin" },
              },
            },
          },
        },
      }),
    );
    const { triggers, events, children } = group("Box");
    expect(triggers.map(({ name, behind }) => [name, behind])).toEqual([
      ["go", [{ kind: "trigger", child: "wheel", name: "spin" }]],
      ["again", [{ kind: "trigger", child: "wheel", name: "spin" }]],
    ]);
    expect(children[0]?.triggers[0]?.outside).toEqual(["go", "again"]);
    expect(events).toEqual([
      {
        name: "spun",
        behind: [{ kind: "event", child: "wheel", name: "spun" }],
      },
    ]);
  });

  it("keeps a whole child apart from a trigger that it also exposes", async () => {
    const { group } = await opened(
      gameWith({
        box: {
          title: "Box",
          group: {
            children: { wheel },
            exposes: {
              triggers: { spin: { child: "wheel", trigger: "spin" } },
              children: { all: "wheel" },
              settings: { pace: { child: "wheel", setting: "turns" } },
            },
          },
        },
      }),
    );
    const board = group("Box");
    expect(board.whole).toEqual([{ name: "all", child: "wheel" }]);
    expect(board.triggers.map(({ name }) => name)).toEqual(["spin"]);
    expect(board.children[0]).toMatchObject({ whole: ["all"] });
    // Under another name, and through the whole child.
    expect(board.settings.map(({ name, from }) => [name, from])).toEqual([
      ["pace", "Wheel"],
      ["all.turns", "Wheel"],
    ]);
  });

  it("names every source of an event", async () => {
    const { group } = await opened(
      gameWith({
        box: {
          title: "Box",
          group: {
            children: { wheel, other: wheel },
            triggers: { rest: { finishes: "done" } },
            exposes: {
              events: {
                done: { child: "wheel", event: "stopped" },
              },
              triggers: { halt: { child: "other", trigger: "stop" } },
            },
            orchestrations: {
              restIt: {
                title: "Rest",
                on: { trigger: "rest" },
                do: [stop],
              },
            },
          },
        },
      }),
    );
    expect(
      group("Box").events.find(({ name }) => name === "done")?.behind,
    ).toEqual([
      { kind: "event", child: "wheel", name: "stopped" },
      { kind: "answer", orchestration: "restIt" },
    ]);
  });

  it("marks a link inside a group of the game's own, not inside a library's", async () => {
    const outer = defineGroup({
      name: "stand-in-outer",
      version,
      title: "Outer",
      about: "Holds a turner.",
      children: { turner: { library: "stand-in-turner", version } },
    });
    const world = {
      ...groupsWorld,
      libraries: [...groupsWorld.libraries, outer],
    };
    const replaced = {
      again: {
        title: "Turn twice",
        on: { target: "wheel", event: "tick" },
        do: [stop],
      },
    };
    const { game, reading, group } = await opened(
      gameWith({
        box: {
          title: "Box",
          group: {
            children: {
              turner: {
                library: "stand-in-turner",
                version,
                orchestrations: replaced,
              },
            },
          },
        },
        outer: { library: "stand-in-outer", version },
      }),
      world,
    );
    const overridden = (board: GroupBoard) => {
      const path = board.children[0]?.node.path ?? "";
      return groupBoard(game, reading, path)?.orchestrations.map(
        (one) => one.overridden,
      );
    };
    expect(overridden(group("Box"))).toEqual([false, true]);
    expect(overridden(group("Outer"))).toEqual([false, false]);
  });

  it("takes `constructor` as a name like any other", async () => {
    const { group } = await opened(
      gameWith({
        constructor: {
          title: "Box",
          group: {
            children: { constructor: wheel },
            triggers: { constructor: { finishes: "toString" } },
            exposes: {
              settings: {
                constructor: { child: "constructor", setting: "turns" },
              },
            },
            orchestrations: {
              constructor: {
                title: "Build",
                on: { trigger: "constructor" },
                do: [{ block: "run", orchestration: "toString" }],
              },
              toString: {
                title: "Say",
                do: [{ block: "wait-for-time", ms: 10 }],
              },
            },
          },
        },
      }),
    );
    const board = group("Box");
    expect(board.settings).toMatchObject([{ name: "constructor" }]);
    expect(board.events).toEqual([
      {
        name: "toString",
        behind: [{ kind: "answer", orchestration: "constructor" }],
      },
    ]);
    expect(board.orchestrations[0]).toMatchObject({
      announces: "toString",
      runs: ["Say"],
      overridden: false,
    });
  });
});

it("has no mark on the game's orchestrations when all is answered", async () => {
  const { studio } = await openStandIn();
  const { reading } = studio.document.read();
  expect(gameBoard(reading, studio.scenes.read()).orchestrations.problem).toBe(
    false,
  );
});
