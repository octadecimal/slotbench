import { describe, expect, it } from "vitest";
import {
  createRunning,
  systemDescriptorSchema,
  type Data,
  type RunningSystem,
} from "../contract/index.ts";
import { checkGame } from "../document/index.ts";
import { sampleWorld, samplesIn } from "../document/samples.test-support.ts";
import { engineFields } from "../engine/index.ts";
import { createStandInClock } from "../systems/clock/index.ts";
import { createStandInStage } from "../systems/frontend/stage/index.ts";
import { buildGraph } from "./index.ts";
import {
  call,
  createLamps,
  event,
  gameOf,
  hear,
  keep,
  lamp as lampOf,
  library,
  link,
  move,
  onEvent,
  onRound,
  onTrigger,
  own,
  run,
  set,
  settle,
  shown,
  wait,
} from "./stand-ins.test-support.ts";

const sealed = library("test-sealed-frontend", {
  children: { hidden: link("test-lamp-frontend") },
});

describe("a document that does not fit is refused before a module is made", () => {
  it.each([
    [
      "it reaches into a sealed group",
      {
        children: { box: link("test-sealed-frontend") },
        orchestrations: { it: { title: "It", do: [move("box.hidden", 1)] } },
      },
      "6 at frontend/orchestrations/it/do/0/target",
    ],
    [
      "it listens to a child of a sealed group",
      {
        children: { box: own({ children: { hidden: lampOf("lamp") } }) },
        orchestrations: { it: onEvent("box.hidden", "pressed", wait(1)) },
      },
      "6 at frontend/orchestrations/it/on/target",
    ],
    [
      "it links to a library that is not registered",
      { children: { it: link("test-gone-frontend") } },
      "13 at frontend/children/it/library",
    ],
    [
      "it links to another version",
      {
        children: { it: { ...link("test-sealed-frontend"), version: "9.0.0" } },
      },
      "13 at frontend/children/it/version",
    ],
    [
      "it overrides something that is not there",
      {
        children: { it: link("test-sealed-frontend", { settings: { ms: 1 } }) },
      },
      "14 at frontend/children/it/settings/ms",
    ],
    [
      "it names an element that is not in its scene",
      {
        children: {
          it: link("test-lamp-frontend", {
            references: { root: { scene: "table", element: "gone" } },
          }),
        },
      },
      "18 at frontend/children/it/references/root/element",
    ],
  ])("when %s", (_, frontend, place) => {
    const { library, lamps } = createLamps();
    const built = buildGraph({
      game: gameOf(frontend),
      side: "frontend",
      libraries: [library, sealed],
      systems: [createStandInClock()],
      engineFields,
      scenes: { table: { elements: [] } },
      report: () => {},
    });
    const problems = built.ok ? [] : built.problems;
    expect(problems.map(({ rule, at }) => `${rule} at ${at}`)).toEqual([place]);
    expect(lamps).toEqual({});
  });
});

it("is refused, and does not throw, when a library group exposes a child that is not registered", () => {
  const { library: lamps } = createLamps();
  const front = library("test-front-frontend", {
    children: { it: link("test-gone-frontend") },
    exposes: { children: { front: "it" } },
  });
  const built = buildGraph({
    game: gameOf({ children: { box: link("test-front-frontend") } }),
    side: "frontend",
    libraries: [lamps, front],
    systems: [createStandInClock()],
    engineFields,
    report: () => {},
  });
  expect(built).toMatchObject({
    ok: false,
    problems: [{ rule: 13, at: "frontend/children/box/library" }],
  });
});

it.each([
  [
    "links to itself",
    [
      library("test-start-frontend", {
        children: { again: link("test-start-frontend") },
      }),
    ],
  ],
  [
    "links to itself through another",
    [
      library("test-start-frontend", {
        children: { next: link("test-next-frontend") },
      }),
      library("test-next-frontend", {
        children: {
          mine: own({ children: { back: link("test-start-frontend") } }),
        },
      }),
    ],
  ],
])("is refused, with one problem, when a library group %s", (_, groups) => {
  const built = buildGraph({
    game: gameOf({
      children: {
        box: link("test-start-frontend"),
        lamp: lampOf("lamp"),
      },
    }),
    side: "frontend",
    libraries: [createLamps().library, ...groups],
    systems: [createStandInClock()],
    engineFields,
    report: () => {},
  });
  expect(built).toMatchObject({
    ok: false,
    problems: [{ rule: 12, at: "frontend/children/box/library" }],
  });
});

it("gives a module its settings, references, words, systems and the model", () => {
  const glass = { id: "glass", name: "face", children: [] };
  const stage = run(
    {
      fields: shown("one"),
      children: {
        one: lampOf("one", {
          references: { root: { scene: "table", element: "lamp" } },
        }),
      },
    },
    {
      game: { text: { en: { win: "Win" }, "pt-BR": { win: "Ganho" } } },
      scenes: {
        table: { elements: [{ id: "lamp", name: "lamp", children: [glass] }] },
      },
    },
  );
  const { settings, references, context } = stage.lamp("one");
  expect(settings).toEqual({
    name: "one",
    ms: 10,
    speaks: false,
    shows: "shown.one",
  });
  expect(references["face"]).toEqual({ scene: "table", element: "glass" });
  expect(stage.graph.warnings.map(({ at }) => at)).toEqual([
    "frontend/children/one/references/click",
  ]);
  expect([context.word("win"), context.word("constructor")]).toEqual([
    "Win",
    "constructor",
  ]);
  const { contract, system } = stage.clock;
  expect(context.system(contract)).toBe(system);
  const other = { descriptor: { ...contract.descriptor, name: "other" } };
  expect(() => context.system(other)).toThrow('"other"');
  expect(context.model.read("lifecycle")).toBe("loading");
  expect(() => Object.assign(context.model, { read: () => 1 })).toThrow();
});

/** A system with an event, as the network has when it loses the server. */
function createDoor() {
  const contract = {
    descriptor: systemDescriptorSchema.parse({
      name: "door",
      about: "Opens and closes.",
      triggers: { ring: { finishes: "rang" } },
      events: {
        opened: { with: { by: { type: "text" } } },
        closed: {},
        rang: {},
      },
    }),
  };
  let announce: (event: string, data?: Data) => void = () => {};
  let listeners = 0;
  let snaps = 0;
  const running = createRunning(contract.descriptor, (say) => {
    announce = say;
    return { triggers: { ring() {} }, snap: () => void (snaps += 1) };
  });
  const system: RunningSystem<object> = {
    contract,
    system: {},
    running: {
      ...running,
      listen(listener) {
        const stop = running.listen(listener);
        listeners += 1;
        return () => {
          listeners -= 1;
          stop();
        };
      },
    },
  };
  return {
    ...system,
    announce: (event: string, data?: Data) => announce(event, data),
    listeners: () => listeners,
    snaps: () => snaps,
  };
}

/** A game with something of everything that a graph starts or listens to. */
function open(door = createDoor()) {
  const inner = library("test-inner-frontend", {
    fields: { by: { type: "text", start: "" }, ...shown("in") },
    children: { it: lampOf("in") },
    triggers: { play: { finishes: "played" } },
    exposes: { events: { tapped: { child: "it", event: "pressed" } } },
    orchestrations: {
      opened: onEvent(
        "door",
        "opened",
        keep("by", "event.by"),
        move("it", "on"),
      ),
      play: onTrigger("play", move("it", "on"), wait(20)),
    },
  });
  const stage = run(
    {
      fields: { ...shown("out"), taps: { type: "data", start: null } },
      children: { inner: link("test-inner-frontend"), out: lampOf("out") },
      orchestrations: {
        opened: onEvent("door", "opened", call("out", "fail")),
        tapped: onEvent(
          "inner",
          "tapped",
          keep("taps", "event.by"),
          call("inner", "play", { wait: false }),
        ),
        pressed: onEvent(
          "out",
          "pressed",
          set("taps", "waiting"),
          hear("door", "rang"),
          keep("taps", "event.by"),
        ),
        rung: onEvent("door", "rang", wait(1)),
        closed: onEvent("door", "closed", move("out", "on", { wait: false })),
      },
    },
    { groups: [inner], systems: [door] },
  );
  const read = (field: string) => stage.graph.model.reader.read(field);
  return { ...stage, door, read };
}

describe("from outside the round", () => {
  it("a module's event starts what answers it, also through a group", async () => {
    const { lamp, read, advance } = open();
    lamp("in").press(3);
    expect(read("taps")).toBe(3);
    await advance(5);
    expect(lamp("in").calls).toEqual([{ to: "on" }]);
  });

  it("a system's event starts what answers it in every group, and a failure is reported", async () => {
    const { door, lamp, read, advance, reported } = open();
    door.announce("opened", { by: "wind" });
    expect(read("by")).toBe("wind");
    expect(lamp("in").calls).toHaveLength(1);
    await advance(20);
    expect(reported.map(String)).toEqual(["Error: it broke"]);
  });

  it("an event that comes again while its answer runs starts it once more", () => {
    const { door, lamp, log } = open();
    const press = lamp("out").press;
    press("first");
    press("second");
    expect(door.listeners()).toBe(3);
    door.announce("rang");
    expect(log.filter((line) => line.includes("taps"))).toEqual([
      '0 taps "waiting"',
      '0 taps "first"',
      '0 taps "second"',
    ]);
  });
});

it("stops with nothing left behind, whatever it was doing", async () => {
  for (const when of [0, 3, 12]) {
    const stage = open();
    const { graph, door, clock, lamp, advance, read, reported } = stage;
    const heard: string[] = [];
    stage.child("inner").listen((event) => heard.push(event));
    lamp("in").press(1);
    lamp("out").press("waits");
    door.announce("closed");
    await advance(when);
    expect(door.listeners()).toBe(2);
    expect(clock.waiting()).toBeGreaterThan(0);
    const snaps = () => ["in", "out"].map((name) => lamp(name).snaps());
    const before = snaps();

    graph.stop();
    graph.stop();
    expect(door.listeners()).toBe(0);
    expect(clock.waiting()).toBe(0);
    expect([lamp("in").drawn(), lamp("out").drawn()]).toEqual(["off", "off"]);
    expect(door.snaps()).toBe(1);
    expect(snaps()).toEqual(before.map((count) => count + 1));

    const told = lamp("in").told();
    const calls = lamp("in").calls.length;
    heard.length = 0;
    graph.model.write("shown.in", "later");
    door.announce("opened", { by: "wind" });
    lamp("in").press(2);
    await advance(50);
    expect(lamp("in").told()).toBe(told);
    expect(lamp("in").calls).toHaveLength(calls);
    expect(heard).toEqual([]);
    expect(read("taps")).toBe("waiting");
    expect(() => graph.start([])).toThrow("stopped");
    expect(reported).toEqual([]);
  }
});

it("snaps each system and module once as it stops, however deep a run is in them", async () => {
  const door = createDoor();
  const deep = library("test-deep-frontend", {
    children: { it: lampOf("deep"), idle: lampOf("idle") },
    fields: shown("deep", "idle"),
    triggers: { play: { finishes: "played" } },
    orchestrations: { play: onTrigger("play", move("it", "on")) },
  });
  const outer = library("test-outer-frontend", {
    children: { deep: link("test-deep-frontend"), near: lampOf("near") },
    fields: shown("near"),
    triggers: { all: { finishes: "allDone" } },
    orchestrations: {
      all: onTrigger(
        "all",
        move("near", "on", { wait: false }),
        call("deep", "play"),
      ),
    },
  });
  const { graph, lamp, advance } = run(
    {
      children: { outer: link("test-outer-frontend"), top: lampOf("top") },
      fields: shown("top"),
      orchestrations: {
        it: onRound("drawn", [
          move("top", "on", { wait: false }),
          call("outer", "all"),
        ]),
      },
    },
    { groups: [deep, outer], systems: [door] },
  );
  graph.start(graph.answersTo(event("drawn")).phases);
  await advance(5);
  graph.stop();
  const names = ["top", "near", "deep", "idle"];
  expect(names.map((name) => lamp(name).snaps())).toEqual([1, 1, 1, 1]);
  expect(door.snaps()).toBe(1);
});

it("ends a run that waits for a trigger which somebody else cut short", async () => {
  const box = library("test-box-frontend", {
    children: { it: lampOf("in") },
    fields: shown("in"),
    triggers: { play: { finishes: "played" } },
    orchestrations: { play: onTrigger("play", move("it", "on")) },
  });
  const { graph, child, clock, advance } = run(
    {
      children: { box: link("test-box-frontend"), out: lampOf("out") },
      fields: shown("out"),
      orchestrations: {
        module: onRound("drawn", [move("out", "on")]),
        group: onRound("grid-revealed", [call("box", "play")]),
      },
    },
    { groups: [box] },
  );
  const ended: string[] = [];
  for (const kind of ["drawn", "grid-revealed"]) {
    const { done } = graph.start(graph.answersTo(event(kind)).phases);
    void done.then((how) => ended.push(how));
  }
  await advance(5);
  child("out").snap();
  child("box").snap();
  await advance(50);
  expect(ended).toEqual([]);
  graph.stop();
  await settle();
  expect(ended).toEqual(["cancelled", "cancelled"]);
  expect(clock.waiting()).toBe(0);
});

it("can be stopped from inside an event that it answers", async () => {
  const { graph, door, lamp, read, reported } = open();
  graph.model.reader.subscribe(["taps", "by"], () => graph.stop());
  lamp("in").press(1);
  expect(read("taps")).toBe(1);
  await settle();
  expect(door.listeners()).toBe(0);
  expect(lamp("in").calls).toEqual([]);
  expect(reported).toEqual([]);
});

it("starts nothing more for an event that is being announced as it stops", () => {
  const door = createDoor();
  let stop = () => {};
  door.running.listen(() => stop());
  const { graph, read } = open(door);
  stop = graph.stop;
  door.announce("opened", { by: "wind" });
  expect(read("by")).toBe("");
});

it("ends every run before a snap can be heard by one", () => {
  const { graph, lamp } = run({
    fields: { ...shown("loud"), heard: { type: "data", start: null } },
    children: { loud: lampOf("loud", { settings: { speaks: true } }) },
    orchestrations: {
      moves: onRound("drawn", [move("loud", "on")]),
      hears: onRound("grid-revealed", [
        hear("loud", "pressed"),
        set("heard", true),
      ]),
    },
  });
  for (const kind of ["drawn", "grid-revealed"]) {
    graph.start(graph.answersTo(event(kind)).phases);
  }
  graph.stop();
  expect(lamp("loud").snaps()).toBeGreaterThan(0);
  expect(graph.model.reader.read("heard")).toBeNull();
});

it("notifies stage walk listeners only on graph.start, not on events outside the round (A4)", () => {
  const clock = createStandInClock();
  const door = createDoor();
  const stage = createStandInStage(clock.system, {
    table: {
      size: { x: 0, y: 0, width: 100, height: 100 },
      elements: {},
    },
  });
  let walkCalls = 0;
  stage.system.onWalk?.(() => {
    walkCalls += 1;
  });

  const built = buildGraph({
    game: gameOf({
      fields: { outside: { type: "boolean", start: false } },
      orchestrations: {
        outsideEvent: onEvent("door", "opened", set("outside", true)),
        roundEvent: onRound("drawn", [set("outside", false)]),
      },
    }),
    side: "frontend",
    libraries: [],
    systems: [clock, door, stage],
    engineFields,
    scenes: { table: { elements: [] } },
    report: () => {},
  });
  if (!built.ok) throw new Error("Graph did not build.");
  const { value: graph } = built;

  // Firing an event outside the round must NOT trigger stage walk listeners.
  door.announce("opened", { by: "wind" });
  expect(graph.model.reader.read("outside")).toBe(true);
  expect(walkCalls).toBe(0);

  // Starting a round walk step DOES notify stage walk listeners.
  graph.start(graph.answersTo(event("drawn")).phases);
  expect(walkCalls).toBe(1);
  graph.stop();
});

describe.each(["frontend", "backend"] as const)("the draft %s", (side) => {
  it.each(samplesIn("valid/games"))(
    "of $name becomes one graph",
    ({ json }) => {
      const checked = checkGame(json);
      if (!checked.ok) throw new Error("The sample is not valid.");
      const { value: game } = checked;
      const { libraries, systems, engineFields } = sampleWorld(side);
      // Every element that the document names, each in its scene.
      const named = [
        ...JSON.stringify(game).matchAll(
          /"scene":"([^"]+)","element":"([^"]+)"/g,
        ),
      ];
      const scenes = Object.fromEntries(
        Object.keys(game.scenes).map((scene) => {
          const ids = named.filter(([, of]) => of === scene);
          const elements = ids.map(([, , id = ""]) => ({
            id,
            name: id,
            children: [],
          }));
          return [scene, { elements }];
        }),
      );
      const clock = createStandInClock();
      const built = buildGraph({
        game,
        side,
        libraries,
        systems: systems.map((descriptor) => {
          if (descriptor.name === "clock") return clock;
          const running = createRunning(descriptor, () => ({ triggers: {} }));
          return { contract: { descriptor }, system: {}, running };
        }),
        engineFields,
        scenes,
        report: () => {},
      });
      expect(built.ok ? [] : built.problems).toEqual([]);
      if (built.ok) built.value.stop();
    },
  );
});
