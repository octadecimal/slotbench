import { describe, expect, it } from "vitest";
import type { Json } from "../contract/index.ts";
import {
  hear,
  keep,
  lamp,
  library,
  link,
  move,
  onEvent,
  onRound,
  onTrigger,
  set,
  settle,
  shown,
  wait,
} from "../graph/stand-ins.test-support.ts";
import { answer, everything, play, rounds } from "./stage.test-support.ts";
import { createStandInClock } from "../systems/clock/index.ts";
import { createStandInStage } from "../systems/frontend/stage/index.ts";

const { frontend, options } = everything;

/** A round walked straight: the model at each stop of the cursor, and at the end. */
async function straight(name: "win" | "loss") {
  const stage = play(frontend, options);
  const stops: Record<string, Json>[] = [];
  stage.graph.model.reader.subscribe(["round.cursor"], () =>
    stops.push(stage.all()),
  );
  stage.engine.present(answer(rounds[name]));
  stops.unshift({ ...stage.all(), ahead: null });
  await stage.untilIdle();
  return { stops, end: stage.all(), took: stage.clock.system.now() };
}

describe.each(["win", "loss"] as const)("in the sample %s", (name) => {
  const steps = rounds[name].events.map((_, step) => step);

  it("a jump to any step gives the model that the walk had there", async () => {
    const { stops } = await straight(name);
    for (const step of steps) {
      const stage = play(frontend, options);
      stage.engine.resumeAt(answer(rounds[name]), step);
      // A step that is claimed goes on to the end of the claim.
      const there = stops.find(
        (model) => (model["round.cursor"] as number) >= step,
      );
      expect(stage.all(), `step ${step}`).toEqual(there);
      expect(stage.allDrawn()).toBe(true);
      // It holds there.
      await stage.advance(50);
      expect(stage.all(), `step ${step}`).toEqual(there);
    }
  });

  it("walking on from any step ends as the straight walk does", async () => {
    const { end } = await straight(name);
    for (const step of [...steps, rounds[name].events.length, Infinity]) {
      const stage = play(frontend, options);
      stage.engine.resumeAt(answer(rounds[name]), step);
      stage.engine.walkOn();
      await stage.untilIdle();
      expect(stage.all(), `step ${step}`).toEqual(end);
      expect(stage.reported).toEqual([]);
    }
  });

  it("a jump at any time of the walk changes nothing of its end", async () => {
    const { end, took } = await straight(name);
    expect(took).toBeGreaterThan(20);
    for (let time = 0; time < took; time += 1) {
      for (const step of steps) {
        const stage = play(frontend, options);
        stage.engine.present(answer(rounds[name]));
        await stage.advance(time);
        stage.engine.jumpTo(step);
        const when = `at ${time} to ${step}`;
        expect(stage.allDrawn(), when).toBe(true);
        expect(stage.clock.waiting(), when).toBe(0);
        stage.engine.walkOn();
        await stage.untilIdle();
        expect(stage.all(), when).toEqual(end);
      }
    }
  });

  it("a skip at any time ends the round at once, as the walk does", async () => {
    const { end, took } = await straight(name);
    for (let time = 0; time < took; time += 1) {
      const stage = play(frontend, options);
      stage.engine.present(answer(rounds[name]));
      await stage.advance(time);
      stage.engine.skip();
      expect(stage.all(), `at ${time}`).toEqual(end);
      expect(stage.allDrawn()).toBe(true);
      expect(stage.clock.waiting()).toBe(0);
      await stage.advance(50);
      expect(stage.all(), `at ${time}`).toEqual(end);
    }
  });
});

/** Counts the spins, and so depends on what it was before the round. */
const counting = {
  children: { grid: lamp("grid"), button: lamp("button") },
  fields: {
    ...shown("grid", "button"),
    last: { type: "text", start: "none" },
    before: { type: "text", start: "" },
    muted: { type: "boolean", start: false },
  },
  orchestrations: {
    begin: onRound("round-started", [keep("before", "last")]),
    stop: onRound("grid-revealed", [
      set("last", "stopping"),
      move("grid", "landing"),
      hear("button", "pressed"),
      set("last", "stopped"),
    ]),
    mute: onEvent("button", "pressed", set("muted", true)),
  },
};

describe("a jump", () => {
  it("restores the stage look at the cursor on resume, jump back and skip", async () => {
    const stage = createStandInStage(createStandInClock().system, {
      table: { elements: {}, looks: ["bonus", "dusk"] },
    });
    const setLook = (look?: string) => ({
      block: "call",
      target: "stage",
      trigger: "setLook",
      with: {
        scene: { value: "table" },
        ...(look && { look: { value: look } }),
      },
    });
    const { engine } = play(
      {
        orchestrations: {
          special: onRound("grid-revealed", [setLook("bonus")]),
          finish: onRound("round-completed", [setLook()]),
        },
      },
      { systems: [stage], scenes: { table: { elements: [] } } },
    );
    const look = () => stage.running.read("look", { scene: "table" });
    const heard: string[] = [];
    stage.running.listen((event) => heard.push(event));
    await stage.running.call("setLook", { scene: "table", look: "dusk" });
    const round = rounds.win;
    const during =
      round.events.findIndex(
        ({ payload }) => payload.kind === "grid-revealed",
      ) + 1;
    expect(during).toBeGreaterThan(0);
    engine.resumeAt(answer(round), during);
    expect(look()).toBe("bonus");
    engine.jumpTo(0);
    expect(look()).toBe("dusk");
    engine.jumpTo(during);
    expect(look()).toBe("bonus");
    engine.skip();
    expect(look()).toBeNull();
    expect(heard).toEqual(["lookSet"]);
  });

  it("cuts a timed look transition at once on skip and jump, while keeping a soft way-out across the next spin", async () => {
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: { elements: {}, looks: ["bonus"] },
    });
    const setLook = (look?: string, ms?: number, wait = true) => ({
      block: "call",
      target: "stage",
      trigger: "setLook",
      ...(wait ? {} : { wait: false }),
      with: {
        scene: { value: "table" },
        ...(look && { look: { value: look } }),
        ...(ms !== undefined && { ms: { value: ms } }),
      },
    });
    const { engine } = play(
      {
        orchestrations: {
          special: onRound("grid-revealed", [setLook("bonus", 600)]),
          finish: onRound("round-completed", [setLook(undefined, 600, false)]),
        },
      },
      { systems: [stage], scenes: { table: { elements: [] } } },
    );
    const look = () => stage.running.read("look", { scene: "table" });

    // Skip at 300 ms of the way in: ends immediately in normal look with no waiting clock listener.
    engine.present(answer(rounds.win));
    await settle();
    clock.advance(300);
    await settle();
    expect(look()).toBe("bonus");
    expect(clock.waiting()).toBeGreaterThan(0);
    engine.skip();
    expect(look()).toBeNull();
    expect(clock.waiting()).toBe(0);

    // Jump into the round at 300 ms of the way out: ends immediately in bonus look with no waiting listener.
    engine.present(answer(rounds.win));
    await settle();
    clock.advance(608);
    await settle();
    expect(look()).toBeNull();
    // Way-out is running (600 ms non-blocking)
    clock.advance(304);
    expect(clock.waiting()).toBeGreaterThan(0);
    const during =
      rounds.win.events.findIndex(
        ({ payload }) => payload.kind === "grid-revealed",
      ) + 1;
    engine.jumpTo(during);
    expect(look()).toBe("bonus");
    expect(clock.waiting()).toBe(0);
    engine.skip();
    expect(look()).toBeNull();
    expect(clock.waiting()).toBe(0);

    // Start next spin during way-out: way-out is NOT cut by the spin, and skipping that spin ends in normal look.
    engine.present(answer(rounds.win));
    await settle();
    clock.advance(608);
    await settle();
    // Now idle with way-out running for 600 ms
    clock.advance(208);
    expect(clock.waiting()).toBeGreaterThan(0);
    engine.wait();
    expect(clock.waiting()).toBeGreaterThan(0);
    engine.present(answer(rounds.loss));
    expect(clock.waiting()).toBeGreaterThan(0);
    engine.skip();
    expect(look()).toBeNull();
    expect(clock.waiting()).toBe(0);
  });
  it("starts from the fields as they were when the round came", async () => {
    const stage = play(counting);
    stage.engine.resumeAt(answer(rounds.loss));
    expect(stage.all()).toMatchObject({ before: "none", last: "stopped" });
    stage.engine.present(answer(rounds.win));
    await stage.untilCursor(7);
    await stage.advance(2);
    expect(stage.all()).toMatchObject({ before: "stopped", last: "stopping" });
    for (const [step, last] of [
      [3, "stopped"],
      [8, "stopped"],
      [0, "stopped"],
    ] as const) {
      stage.engine.jumpTo(step);
      expect(stage.all()).toMatchObject({ "round.cursor": step, last });
      expect(stage.read("before")).toBe(step === 0 ? "none" : "stopped");
    }
  });

  it("leaves a field alone that the round does not set", async () => {
    const stage = play(counting);
    stage.engine.present(answer(rounds.win));
    await stage.untilCursor(3);
    stage.lamp("button").press();
    expect(stage.read("muted")).toBe(true);
    stage.engine.skip();
    expect(stage.read("muted")).toBe(true);
  });

  it("back, and to the current step while an answer waits, starts that event again", async () => {
    const stage = play(counting);
    stage.engine.present(answer(rounds.win));
    await stage.untilCursor(7);
    await stage.advance(20);
    // It waits for a press now.
    expect(stage.lamp("grid").calls).toHaveLength(1);
    stage.engine.jumpTo(7);
    expect(stage.all()).toMatchObject({ "round.cursor": 7, last: "none" });
    stage.lamp("button").press();
    await settle();
    expect(stage.read("last")).toBe("none");
    stage.engine.walkOn();
    expect(stage.lamp("grid").calls).toHaveLength(2);
    await stage.advance(20);
    stage.lamp("button").press();
    await stage.untilIdle();
    expect(stage.read("last")).toBe("stopped");
  });

  it("calls no trigger, waits for nothing and draws each module once", () => {
    const stage = play(frontend, options);
    const before = stage.lamp("grid").snaps();
    stage.engine.resumeAt(answer(rounds.win));
    expect(stage.read("lifecycle")).toBe("idle");
    for (const name of ["grid", "wins", "bulb"]) {
      expect(stage.lamp(name).calls).toEqual([]);
      expect(stage.lamp(name).snaps()).toBe(before + 1);
    }
  });

  it("in the middle of a walk draws each module once too, after all is set", async () => {
    const stage = play({
      children: {
        one: lamp("one", { settings: { speaks: true } }),
        two: lamp("two"),
      },
      fields: { ...shown("one", "two"), heard: { type: "data", start: null } },
      orchestrations: {
        begin: onRound("round-started", [move("one", "on")]),
        end: onRound("round-completed", [set("shown.two", "over")]),
        speak: onEvent("one", "pressed", keep("heard", "shown.two")),
      },
    });
    const snaps = () => ["one", "two"].map((name) => stage.lamp(name).snaps());
    stage.engine.present(answer(rounds.loss));
    await stage.advance(3);
    const before = snaps();
    stage.engine.skip();
    expect(snaps()).toEqual(before.map((count) => count + 1));
    await stage.advance(1);
    expect(stage.read("heard")).toBe("over");
  });

  it("takes the first branch of a first-of, and nothing of the others", () => {
    const stage = play({
      fields: { by: { type: "text", start: "" } },
      orchestrations: {
        it: onRound("drawn", [
          {
            block: "first-of",
            do: [
              { block: "sequence", do: [wait(9), set("by", "first")] },
              set("by", "second"),
            ],
          },
        ]),
      },
    });
    stage.engine.resumeAt(answer(rounds.win), 3);
    expect(stage.read("by")).toBe("first");
  });

  it("keeps what `into` would set as it was before the round", async () => {
    const stage = play({
      children: { one: lamp("one") },
      fields: { ...shown("one"), kept: { type: "data", start: "old" } },
      orchestrations: {
        it: onRound("drawn", [move("one", "new", { into: "kept" })]),
      },
    });
    stage.engine.present(answer(rounds.win));
    await stage.untilCursor(3);
    expect(stage.read("kept")).toEqual({ to: "new" });
    stage.engine.jumpTo(3);
    expect(stage.read("kept")).toBe("old");
  });

  it("stops a group's trigger that an earlier event left going", async () => {
    const slow = library("test-slow-frontend", {
      fields: { slow: { type: "number", start: 0 } },
      triggers: { go: { finishes: "gone" } },
      orchestrations: { go: onTrigger("go", wait(30), set("slow", 1)) },
    });
    const stage = play(
      {
        children: { slow: link("test-slow-frontend") },
        orchestrations: {
          it: onRound("drawn", [
            { block: "call", target: "slow", trigger: "go", wait: false },
          ]),
        },
      },
      { groups: [slow] },
    );
    stage.engine.present(answer(rounds.win));
    await stage.untilCursor(4);
    stage.engine.jumpTo(1);
    await stage.advance(50);
    expect(stage.read("slow")).toBe(0);
    expect(stage.clock.waiting()).toBe(0);
  });

  it("two at once leave the last one's step", () => {
    const stage = play(frontend, options);
    stage.engine.present(answer(rounds.win));
    stage.engine.jumpTo(9);
    stage.engine.jumpTo(2);
    expect(stage.read("round.cursor")).toBe(2);
  });

  it("asked for by a module, in the middle of a walk or of another jump, comes after it", async () => {
    for (const how of ["walk", "jump"]) {
      const stage = play(frontend, options);
      let asked = false;
      stage.graph.model.reader.subscribe(["drawn"], () => {
        if (asked) return;
        asked = true;
        stage.engine.jumpTo(1);
        stage.engine.jumpTo(4);
      });
      stage.engine.present(answer(rounds.win));
      if (how === "jump") stage.engine.jumpTo(8);
      await stage.advance(100);
      expect([how, stage.read("round.cursor")]).toEqual([how, 4]);
      expect(stage.read("drawn")).toEqual(rounds.win.events[3]?.payload);
      expect(stage.allDrawn()).toBe(true);
      expect(stage.reported).toEqual([]);
    }
  });

  it("goes nowhere without a round, and a skip does nothing outside one", () => {
    const stage = play(frontend, options);
    const before = stage.all();
    stage.engine.jumpTo(3);
    stage.engine.walkOn();
    stage.engine.skip();
    expect(stage.all()).toEqual(before);
    stage.engine.wait();
    stage.engine.skip();
    stage.engine.jumpTo(3);
    expect(stage.read("lifecycle")).toBe("waiting");
  });

  it("goes back into a round that is over", async () => {
    const stage = play(frontend, options);
    stage.engine.present(answer(rounds.win));
    await stage.untilIdle();
    stage.engine.jumpTo(3);
    expect(stage.all()).toMatchObject({
      lifecycle: "presenting",
      "round.cursor": 3,
      "shown.balance": "4400",
    });
    stage.engine.skip();
    expect(stage.read("lifecycle")).toBe("idle");
  });

  it("places a moveTo element at its target on resume, jump, and skip", async () => {
    const gem = { scene: "table", element: "gem" };
    const setup = () => {
      const clock = createStandInClock();
      const stage = createStandInStage(clock.system, {
        table: {
          elements: {
            gem: { x: 0, y: 0, width: 20, height: 20 },
            drum: { x: 100, y: 40, width: 40, height: 40 },
          },
        },
      });
      const { engine, reported } = play(
        {
          orchestrations: {
            travel: onRound("grid-revealed", [
              {
                block: "call",
                target: "stage",
                trigger: "moveTo",
                with: {
                  element: { value: gem },
                  target: { value: { element: "drum" } },
                  ms: { value: 400 },
                },
              },
            ]),
          },
        },
        {
          systems: [stage],
          scenes: {
            table: {
              elements: [
                { id: "gem", name: "gem", children: [] },
                { id: "drum", name: "drum", children: [] },
              ],
            },
          },
        },
      );
      return {
        clock,
        engine,
        reported,
        gemPose: () => stage.system.element(gem).pose,
      };
    };

    const round = rounds.win;
    const during =
      round.events.findIndex(
        ({ payload }) => payload.kind === "grid-revealed",
      ) + 1;

    const resumed = setup();
    // Reload / resume after grid-revealed puts gem at drum's center: (120 - 10, 60 - 10) = (110, 50).
    resumed.engine.resumeAt(answer(round), during);
    expect(resumed.reported).toEqual([]);
    expect(resumed.gemPose()).toMatchObject({ x: 110, y: 50 });

    // Jump back to step 0 restores gem to rest.
    resumed.engine.jumpTo(0);
    expect(resumed.gemPose()).toMatchObject({ x: 0, y: 0 });

    // Jump forward to during puts gem at drum's center again.
    resumed.engine.jumpTo(during);
    expect(resumed.gemPose()).toMatchObject({ x: 110, y: 50 });

    // Skip mid-flight in a fresh round puts gem at drum's center (away from rest),
    // proving moveTo replayed during skip rather than merely snapping back to 0, 0.
    const skipped = setup();
    skipped.engine.present(answer(round));
    await settle();
    skipped.clock.advance(200);
    await settle();
    expect(skipped.gemPose().x).toBeGreaterThan(0);
    expect(skipped.gemPose().x).toBeLessThan(110);
    skipped.engine.skip();
    expect(skipped.gemPose()).toMatchObject({ x: 110, y: 50 });
    expect(skipped.clock.waiting()).toBe(0);
  });

  it("leaves plain stage.move unchanged on resume, jump, and skip in a round without moveTo (A4)", () => {
    const clock = createStandInClock();
    const stage = createStandInStage(clock.system, {
      table: {
        elements: {
          gem: { x: 0, y: 0, width: 20, height: 20 },
        },
      },
    });
    const gem = { scene: "table", element: "gem" };
    const { engine } = play(
      {
        orchestrations: {
          slide: onRound("grid-revealed", [
            {
              block: "call",
              target: "stage",
              trigger: "move",
              with: {
                element: { value: gem },
                x: { value: 80 },
                y: { value: 40 },
              },
            },
          ]),
        },
      },
      {
        systems: [stage],
        scenes: {
          table: {
            elements: [{ id: "gem", name: "gem", children: [] }],
          },
        },
      },
    );
    const gemPose = () => stage.system.element(gem).pose;
    const round = rounds.win;
    const during =
      round.events.findIndex(
        ({ payload }) => payload.kind === "grid-revealed",
      ) + 1;
    engine.resumeAt(answer(round), during);
    expect(gemPose()).toMatchObject({ x: 0, y: 0 });
    engine.jumpTo(during);
    expect(gemPose()).toMatchObject({ x: 0, y: 0 });
    engine.skip();
    expect(gemPose()).toMatchObject({ x: 0, y: 0 });
  });
});
