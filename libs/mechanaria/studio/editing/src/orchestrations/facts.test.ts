import type { Json } from "mechanaria-engine-core/contract";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import { expect, it } from "vitest";
import {
  openStandIn,
  orchestrationsGame,
  orchestrationsWorld,
  standInMath,
  standInRound,
} from "../stand-in/index.ts";
import { readOrchestrations, type BlockView } from "./index.ts";

const version = "1.0.0";
const top = "frontend/orchestrations/";

const world = {
  ...orchestrationsWorld,
  systems: [
    {
      name: "audio",
      about: "Plays sounds.",
      triggers: {
        play: {
          with: {
            name: { type: "text" as const, optional: false },
            volume: { type: "number" as const, optional: false },
          },
          finishes: "played",
        },
      },
      events: { played: { with: {} } },
      reads: {},
    },
    stage.descriptor,
  ],
};

const call = (
  target: string,
  trigger: string,
  more: Readonly<Record<string, Json>> = {},
) => ({ block: "call", target, trigger, ...more });

async function read(
  orchestrations: Readonly<Record<string, Json>>,
  session = standInRound.session,
) {
  const { frontend } = orchestrationsGame;
  const { studio } = await openStandIn({
    world,
    document: {
      ...orchestrationsGame,
      frontend: {
        fields: {
          ...frontend.fields,
          "shown.total": { type: "money", start: "0" },
        },
        children: {
          ...frontend.children,
          cabinet: {
            title: "Cabinet",
            group: {
              children: { inner: { library: "stand-in-drum", version } },
              exposes: { children: { light: "inner" } },
            },
          },
        },
        orchestrations,
      },
    },
  });
  const state = studio.document.read();
  return { state, ...readOrchestrations(state, session) };
}

const one = (...blocks: Json[]) => ({ one: { title: "One", do: blocks } });

function line({ words, then }: BlockView): string {
  const written = words
    .map((word) => ("verb" in word ? word.verb : word.code))
    .join(" ");
  return then === undefined ? written : `${written} | ${then}`;
}

async function lines(...blocks: Json[]) {
  const { byAt } = await read(one(...blocks));
  return byAt.get(top + "one")?.blocks.map(line);
}

it("writes what a block keeps, and every kind of fixed value", async () => {
  expect(
    await lines(
      call("drum", "stop", { into: "answer" }),
      {
        block: "wait-for-event",
        target: "drum",
        event: "pressed",
        into: "press",
      },
      { block: "set", field: "shown.count", to: { value: true } },
      { block: "set", field: "shown.count", to: { value: false } },
      { block: "set", field: "shown.count", to: { value: null } },
      { block: "set", field: "shown.count", to: { value: [1, "a"] } },
      { block: "set", field: "shown.count", to: { value: { a: 1 } } },
    ),
  ).toEqual([
    "call drum.stop() | wait for stopped, keep it in answer",
    "wait for drum.pressed | keep it in press",
    "set shown.count to true",
    "set shown.count to false",
    "set shown.count to null",
    'set shown.count to [1,"a"]',
    'set shown.count to {"a":1}',
  ]);
});

it("names an exposed child and a system by what they are", async () => {
  const { blocks } = await read(
    one(call("cabinet.light", "stop"), call("audio", "play")),
  );
  const targets = [...blocks.values()]
    .filter(({ orchestration }) => orchestration.title === "One")
    .map(({ block }) =>
      block.detail.kind === "call" ? block.detail.target : undefined,
    );
  expect(targets).toEqual([
    { name: "cabinet.light", kind: "module", title: "Drum" },
    { name: "audio", kind: "system", title: "audio" },
  ]);
});

it("says that a target, a trigger or an orchestration is not there", async () => {
  const { blocks } = await read(
    one(
      call("nowhere", "stop"),
      call("drum", "jump"),
      call("cabinet.gone", "stop"),
      { block: "run", orchestration: "lost" },
    ),
  );
  const found = [...blocks.values()]
    .filter(({ orchestration }) => orchestration.title === "One")
    .map(({ block }) => block);
  expect(found.map(line)).toEqual([
    "call nowhere.stop() | no such target",
    "call drum.jump() | no such trigger",
    "call cabinet.gone.stop() | no such target",
    "run lost | no such orchestration",
  ]);
  expect(found[0]?.detail).toMatchObject({
    missing: "target",
    target: { kind: "missing" },
  });
  expect(found[1]?.detail).toMatchObject({
    missing: "trigger",
    target: { kind: "module" },
  });
});

it("opens itself when it runs itself", async () => {
  const { blocks } = await read(one({ block: "run", orchestration: "one" }));
  expect([...blocks.values()][0]?.block.detail).toMatchObject({
    at: top + "one",
  });
});

it("lists values in the descriptor's order, with names when one is left out", async () => {
  expect(
    await lines(
      call("audio", "play", {
        with: { volume: { value: 2 }, name: { value: "win" } },
      }),
      call("audio", "play", { with: { volume: { value: 2 } } }),
      call("drum", "spin", { with: { bet: { value: "500" } } }),
    ),
  ).toEqual([
    'call audio.play("win", 2) | wait for played',
    "call audio.play(volume: 2) | wait for played",
    "call drum.spin(bet: $5.00) | wait for spun",
  ]);
});

it("writes a fixed amount beside a money field as money", async () => {
  const when = (left: Json, right: Json) => ({
    block: "if",
    condition: { left, is: "above", right },
    then: [call("drum", "stop")],
  });
  expect(
    await lines(
      when({ from: "shown.total" }, { value: "500" }),
      when({ value: "500" }, { from: "shown.total" }),
      when({ from: "shown.count" }, { value: "500" }),
    ),
  ).toEqual([
    "if shown.total > $5.00",
    "if $5.00 > shown.total",
    'if shown.count > "500"',
  ]);
});

it("shows an amount as it is written when the currency is not one", async () => {
  const { byAt } = await read(
    one({ block: "set", field: "shown.total", to: { value: "500" } }),
    { ...standInRound.session, currency: "coins" },
  );
  expect(byAt.get(top + "one")?.blocks.map(line)).toEqual([
    'set shown.total to "500"',
  ]);
});

it("does not take a field that the fields do not have from their prototype", async () => {
  expect(
    await lines({
      block: "set",
      field: "constructor",
      to: { value: "500" },
    }),
  ).toEqual(['set constructor to "500"']);
});

it("finds a sequence that a branch shows as its list, and does not count it", async () => {
  const { byAt, blocks } = await read(
    one({
      block: "together",
      do: [
        { block: "sequence", do: [call("drum", "stop")] },
        call("drum", "stop"),
      ],
    }),
  );
  const at = `${top}one/do/0/do/0`;
  expect(blocks.get(at)?.orchestration.title).toBe("One");
  expect(blocks.get(at)?.block.detail).toEqual({ kind: "sequence", count: 1 });
  expect(byAt.get(top + "one")?.count).toBe(3);
});

it("is worked out again for another game or session", async () => {
  const { state } = await read(one(call("drum", "stop")));
  const first = readOrchestrations(state, standInRound.session);
  expect(readOrchestrations(state, standInRound.session)).toBe(first);
  expect(
    readOrchestrations(state, { ...standInRound.session, currency: "EUR" }),
  ).not.toBe(first);
  const second = readOrchestrations(state, standInRound.session);
  expect(
    readOrchestrations(
      { ...state, game: { ...state.game } },
      standInRound.session,
    ),
  ).not.toBe(second);
});

it("names the mode only when the math has just one", async () => {
  const started = {
    title: "Start",
    on: { round: "round-started" },
    nothing: true,
  };
  const { state } = await read({ started });
  expect(readOrchestrations(state).byAt.get(top + "started")?.mode).toBe(
    "Base game",
  );
  const two = {
    ...state,
    reading: {
      ...state.reading,
      math: { ...standInMath, modes: ["base", "free-spins"] },
    },
  };
  expect(
    readOrchestrations(two).byAt.get(top + "started")?.mode,
  ).toBeUndefined();
});

it("lists and describes stage.moveTo with its parameters and finishing event", async () => {
  const { byAt } = await read(
    one(
      call("stage", "moveTo", {
        wait: true,
        with: {
          element: { value: { scene: "table", element: "gem" } },
          target: { value: { column: 1, row: 0 } },
          ms: { value: 400 },
          arc: { value: 0.25 },
        },
      }),
    ),
  );
  const block = byAt.get(top + "one")?.blocks[0];
  expect(block?.detail).toEqual({
    kind: "call",
    target: { name: "stage", kind: "system", title: "stage" },
    signature: "moveTo(element, target, ms, arc)",
    args: '{"scene":"table","element":"gem"}, {"column":1,"row":0}, 400, 0.25',
    named:
      'element: {"scene":"table","element":"gem"}, target: {"column":1,"row":0}, ms: 400, arc: 0.25',
    finishes: "moved",
    wait: true,
  });
  expect(block?.then).toBe("wait for moved");
});
