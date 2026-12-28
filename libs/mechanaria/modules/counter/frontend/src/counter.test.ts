import { readFileSync } from "node:fs";
import type { Data } from "mechanaria-engine-core/contract";
import { engineFields } from "mechanaria-engine-core/engine";
import { createModel } from "mechanaria-engine-core/model";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInAudio } from "mechanaria-engine-core/systems/frontend/audio";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import json from "./descriptor.json" with { type: "json" };
import { counter } from "./index.ts";

const value = { scene: "table", element: "value" };
const tick = { sound: "tick" };

function open({
  countUpTime = 100,
  references = { value, tick },
  session = true,
}: {
  countUpTime?: number;
  references?: Record<string, typeof value | typeof tick>;
  session?: boolean;
} = {}) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { value: { x: 0, y: 0, width: 200, height: 50 } },
      portrait: { elements: { value: { x: 0, y: 0, width: 80, height: 30 } } },
    },
  });
  const audio = createStandInAudio(clock.system, {
    tick: { kind: "effect", loops: true, volume: 1 },
  });
  const model = createModel(engineFields);
  if (session) {
    model.write("session.currency", "USD");
    model.write("session.language", "en");
  }
  const systems = [clock, stage, audio];
  const running = counter.create({
    settings: { countUpTime, amount: "shown.win" },
    references,
    model: model.reader,
    word: (key) => key,
    system: ({ descriptor: { name } }) =>
      systems.find(({ contract }) => contract.descriptor.name === name)
        ?.system as never,
  });
  const heard: [string, Data][] = [];
  running.listen((event, data) => heard.push([event, data]));
  return {
    clock,
    model,
    running,
    heard,
    playing: audio.playing,
    started: audio.started,
    turn: stage.turn.bind(stage),
    text: () => {
      const [first] = stage.attached(stage.system.element(value));
      return first && "text" in first ? first.text : undefined;
    },
    drawn: () => stage.attached(stage.system.element(value)),
    count: (amount: string) => void running.call("countTo", { amount }),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));
const minor = (text = "") => BigInt(text.replaceAll(/\D/g, "") || 0);

it("is described as its sample says", () => {
  const sample = new URL(
    "../../../../engine/core/schemas/samples/valid/frontend/modules/counter.json",
    import.meta.url,
  );
  expect(json).toEqual(JSON.parse(readFileSync(sample, "utf8")));
});

describe("at rest", () => {
  it("shows the amount in the model, in the money of the session", () => {
    const { model, text } = open();
    model.write("shown.win", "123456");
    expect(text()).toBe("$1,234.56");
    model.write("session.language", "de");
    model.write("session.currency", "EUR");
    expect(text()?.replaceAll(/\s/g, " ")).toBe("1.234,56 €");
  });

  it("looks like the value of a label, and leaves the sides free", () => {
    expect(open().drawn()).toMatchObject([
      {
        look: {
          size: 34,
          color: "#ffffff",
          within: { x: -88, y: -25, width: 176, height: 50 },
        },
      },
    ]);
  });

  it("shows nothing for zero, and nothing before the session", () => {
    expect(open().text()).toBe("");
    const { model, text } = open({ session: false });
    model.write("shown.win", "300");
    expect(text()).toBe("");
  });
});

describe("a count", () => {
  it("refits the running amount in portrait and keeps playing the same tick", async () => {
    const { count, clock, text, turn, drawn, started, heard } = open();
    count("1000");
    clock.advance(48);
    expect(text()).toBe("$4.80");
    turn(true);
    expect(drawn()).toMatchObject([
      {
        text: "$4.80",
        look: { within: { x: -28, y: -15, width: 56, height: 30 } },
      },
    ]);
    clock.advance(100);
    await settle();
    expect(started()).toEqual(["tick"]);
    expect(heard).toEqual([["counted", { amount: "1000" }]]);
    expect(text()).toBe("$10.00");
  });
  it("goes up in whole minor units and ends on its amount", async () => {
    const { clock, count, text, running, heard, playing } = open();
    count("9007199254740993000001");
    const seen = [minor(text())];
    expect(running.read("isCounting")).toBe(true);
    expect(playing()).toEqual(["tick"]);
    while (clock.waiting() > 0) {
      clock.advance(1);
      seen.push(minor(text()));
    }
    expect(seen).toEqual(
      [...seen].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    expect(new Set(seen).size).toBeGreaterThan(4);
    expect(seen.at(-1)).toBe(9007199254740993000001n);
    expect(playing()).toEqual([]);
    expect(running.read("isCounting")).toBe(false);
    await settle();
    expect(heard).toEqual([["counted", { amount: "9007199254740993000001" }]]);
  });

  it("starts from what is shown now", () => {
    const { clock, count, text } = open();
    count("200");
    clock.advance(200);
    count("300");
    clock.advance(16);
    expect(minor(text())).toBe(216n);
  });

  it("settles when another overtakes it, which goes on from there", async () => {
    const { clock, count, text, heard, playing } = open();
    count("1000");
    clock.advance(48);
    count("2000");
    await settle();
    expect(heard).toEqual([["counted", { amount: "1000" }]]);
    expect(playing()).toEqual(["tick"]);
    expect(minor(text())).toBe(480n);
    clock.advance(200);
    await settle();
    expect(heard.slice(1)).toEqual([["counted", { amount: "2000" }]]);
    expect(text()).toBe("$20.00");
    expect(clock.waiting()).toBe(0);
  });

  it.each([
    ["there is no time to count", 0, "300"],
    ["the amount is lower than what is shown", 100, "50"],
    ["the amount is shown already", 100, "100"],
  ])("shows its amount at once when %s", async (_, countUpTime, amount) => {
    const { model, clock, count, text, heard, playing } = open({ countUpTime });
    model.write("shown.win", "100");
    count(amount);
    expect(minor(text())).toBe(BigInt(amount));
    expect(playing()).toEqual([]);
    expect(clock.waiting()).toBe(0);
    await settle();
    expect(heard).toEqual([["counted", { amount }]]);
  });

  it("is not disturbed by the model, and is written in a new language", () => {
    const { model, clock, count, text } = open();
    count("1000");
    clock.advance(48);
    model.write("shown.win", "5");
    expect(text()).toBe("$4.80");
    model.write("session.currency", "EUR");
    expect(text()).toBe("€4.80");
    clock.advance(200);
    expect(text()).toBe("€10.00");
  });

  it("ends when it is reset, and nothing is shown until the model changes", async () => {
    const { model, clock, running, count, text, heard, playing } = open();
    model.write("shown.win", "100");
    count("1000");
    clock.advance(48);
    await running.call("reset");
    await settle();
    expect(text()).toBe("");
    expect(playing()).toEqual([]);
    expect(clock.waiting()).toBe(0);
    expect(heard.map(([event]) => event).sort()).toEqual([
      "counted",
      "wasReset",
    ]);
    model.write("shown.win", "200");
    expect(text()).toBe("$2.00");
  });
});

describe("a snap", () => {
  const steps = Array.from({ length: 15 }, (_, step) => step * 8);

  it.each(steps)("%i ms into a count shows the model at once", async (ms) => {
    const { model, clock, running, count, text, heard, playing } = open();
    count("200");
    clock.advance(ms);
    // As a skip does: the model has the end first, and then everything is drawn.
    model.write("shown.win", "300");
    running.snap();
    const isStill = () => {
      expect(text()).toBe("$3.00");
      expect(playing()).toEqual([]);
      expect(clock.waiting()).toBe(0);
      expect(running.read("isCounting")).toBe(false);
    };
    isStill();
    running.snap();
    clock.advance(1000);
    await settle();
    isStill();
    expect(heard).toEqual([]);
    count("400");
    clock.advance(200);
    expect(text()).toBe("$4.00");
  });

  it("works before the first trigger, and puts back what a reset hid", async () => {
    const { model, running, text } = open();
    running.snap();
    expect(text()).toBe("");
    model.write("shown.win", "100");
    await running.call("reset");
    running.snap();
    expect(text()).toBe("$1.00");
  });
});

it("counts with nothing to show it on and no sound", async () => {
  const { clock, count, running, heard } = open({ references: {} });
  count("300");
  clock.advance(48);
  running.snap();
  count("300");
  clock.advance(200);
  await settle();
  expect(heard).toEqual([["counted", { amount: "300" }]]);
});
