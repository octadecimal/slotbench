import { readFileSync } from "node:fs";
import { mustPass, type Json } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { gameCheck } from "mechanaria-engine-core/game-check";
import { buildGraph } from "mechanaria-engine-core/graph";
import { checkMathFacts } from "mechanaria-engine-core/math";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInInput } from "mechanaria-engine-core/systems/frontend/input";
import { createStandInNetwork } from "mechanaria-engine-core/systems/frontend/network";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { createEngine } from "mechanaria-engine-core/walk";
import {
  checkRecordedRound,
  type RoundAnswer,
} from "mechanaria-engine-core/wire";
import { button } from "mechanaria-button-frontend";
import { label } from "mechanaria-label-frontend";
import { describe, expect, it } from "vitest";
import { hud } from "./index.ts";

const samples = new URL(
  "../../../../engine/core/schemas/samples/valid/",
  import.meta.url,
);
const json = (url: URL) => JSON.parse(readFileSync(url, "utf8")) as unknown;
const sample = (path: string) => json(new URL(path, samples));
const roundOf = (name: string) =>
  mustPass(
    name,
    checkRecordedRound(sample(`wire/recorded-round/${name}.json`)),
  );
const win = roundOf("win");
const loss = roundOf("loss");
const math = mustPass(
  "The math facts",
  checkMathFacts(sample("wire/math-facts/pocket-lines.json")),
);

const at = (element: string) => ({ scene: "table", element });
const buttons = {
  spinButton: at("spin"),
  lessBet: at("less"),
  moreBet: at("more"),
};
const readouts = { balance: at("balance"), bet: at("bet"), win: at("win") };
const roots = { ...buttons, ...readouts };
const box = { x: 0, y: 0, width: 200, height: 40 };
const scenes = {
  table: {
    grid: { columns: 5, rows: 3 },
    symbols: new Set(),
    elements: Object.values(roots).map(({ element }) => ({
      id: element,
      name: element,
      children: ["face", "label", "value"].map((name) => ({
        id: `${element}-${name}`,
        name,
        children: [],
      })),
    })),
  },
};

const game = mustPass(
  "The game",
  checkGame({
    schemaVersion: 1,
    title: "Test",
    math: { identity: math.identity },
    scenes: { table: { revision: "1" } },
    stage: ["table"],
    text: {
      en: {
        balance: "Balance",
        bet: "Bet",
        win: "Win",
        spin: "Spin",
        lessBet: "Less",
        moreBet: "More",
      },
    },
    frontend: {
      children: {
        hud: {
          library: "mechanaria-hud-frontend",
          version: "0.1.0",
          references: Object.fromEntries(
            Object.entries(roots).map(([name, root]) => [`${name}.root`, root]),
          ),
        },
      },
      orchestrations: Object.fromEntries(
        math.events.map((round, index) => [
          `quiet${index}`,
          index === 0
            ? // Takes time, so that a round is on screen for a while.
              {
                title: round,
                on: { round },
                do: [{ block: "wait-for-time", ms: 100 }],
              }
            : { title: round, on: { round }, nothing: true },
        ]),
      ),
    },
    backend: {},
  }),
);

const session = {
  balance: "5000",
  currency: "USD",
  language: "en",
  rules: {
    betLevels: ["100", "200", "500"],
    minimumSpinMs: 0,
    autoplay: false,
    quickStop: false,
    turbo: false,
  },
};
const libraries = [button, label, hud];

/**
 * The HUD in a game with the real engine. The network waits as the real one will, and
 * the skip goes to the engine as the app will pass it on.
 */
function open(betLevels = session.rules.betLevels) {
  const clock = createStandInClock();
  const input = createStandInInput();
  const elements = scenes.table.elements.flatMap(({ id, children }) =>
    [id, ...children.map((child) => child.id)].map(
      (name): [string, typeof box] => [name, box],
    ),
  );
  const stage = createStandInStage(clock.system, {
    table: { elements: Object.fromEntries(elements) },
  });
  const bets: string[] = [];
  const failures: unknown[] = [];
  const report = (failure: unknown) => failures.push(failure);
  const network = createStandInNetwork((bet) => {
    bets.push(bet);
    engine.wait();
  });
  const graph = mustPass(
    "The graph",
    buildGraph({
      game,
      side: "frontend",
      libraries,
      systems: [clock, input, stage, network],
      engineFields,
      scenes,
      report,
    }),
  );
  const engine = createEngine({ graph, clock: clock.system, report });
  input.running.listen((event) => {
    if (event === "skipPressed") engine.skip();
  });
  const start = (levels = betLevels) =>
    engine.start({
      ...session,
      rules: { ...session.rules, betLevels: levels },
    });
  const answer = (round = win): RoundAnswer => ({
    outcome: "settled",
    requestId: "request-1",
    bet: bets.at(-1) ?? "100",
    balance: "5400",
    round,
  });
  start();
  return {
    ...input,
    engine,
    bets,
    failures,
    start,
    answer,
    set: (field: string, value: Json) => graph.model.write(field, value),
    read: (field: string) => graph.model.reader.read(field),
    advance: async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 10) {
        await settle();
        clock.advance(10);
      }
      await settle();
    },
    /** Which of the three can be pressed. */
    on: () =>
      Object.entries(buttons)
        .filter(([, { element }]) =>
          input
            .buttons()
            .some(
              (one) => one.on && Object.values(one.element).includes(element),
            ),
        )
        .map(([name]) => name),
    shown: (name: keyof typeof readouts, part: string) =>
      stage
        .attached(stage.system.element(at(`${name}-${part}`)))
        .map((one) => ("text" in one ? one.text : ""))
        .join(),
    faces: () =>
      Object.values(buttons).map(
        ({ element }) => stage.system.element(at(`${element}-face`)).pose,
      ),
  };
}
/** Lets everything that waits for no clock happen. */
const settle = async () => {
  for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
};

it("equals its sample", () => {
  expect(sample("frontend/groups/hud.json")).toEqual(
    json(new URL("group.json", import.meta.url)),
  );
});

it("passes the game check, with only its known warning", () => {
  const systems = [
    createStandInClock(),
    createStandInInput(),
    createStandInNetwork(() => {}),
    createStandInStage(createStandInClock().system, {}),
  ];
  const { errors, warnings } = gameCheck({
    game,
    side: "frontend",
    world: {
      libraries,
      systems: systems.map(({ contract }) => contract.descriptor),
      engineFields,
    },
    math,
    scenes,
  });
  expect(errors).toEqual([]);
  // The sound of each button is not set, and the labels draw their text by code.
  expect(warnings.map(({ rule }) => rule)).toEqual([30, 30, 30, 54]);
});

describe("the bet", () => {
  it("starts at the lowest level when the session starts", () => {
    const { read, shown, failures } = open();
    expect(read("chosen.bet")).toBe("100");
    expect(shown("bet", "value")).toBe("$1.00");
    expect(shown("bet", "label")).toBe("Bet");
    expect(failures).toEqual([]);
  });

  it("goes up and down through the levels, and stops at each end", () => {
    const { read, on, press } = open();
    expect(on()).toEqual(["spinButton", "moreBet"]);
    press(buttons.lessBet);
    expect(read("chosen.bet")).toBe("100");
    press(buttons.moreBet);
    expect(read("chosen.bet")).toBe("200");
    expect(on()).toEqual(["spinButton", "lessBet", "moreBet"]);
    press(buttons.moreBet);
    expect(read("chosen.bet")).toBe("500");
    expect(on()).toEqual(["spinButton", "lessBet"]);
    press(buttons.moreBet);
    expect(read("chosen.bet")).toBe("500");
    press(buttons.lessBet);
    expect(read("chosen.bet")).toBe("200");
  });

  it("stays when a new session still allows it, and goes to a lower one if not", () => {
    const { read, press, start } = open();
    press(buttons.moreBet);
    start(["50", "200"]);
    expect(read("chosen.bet")).toBe("200");
    start(["50", "150", "900"]);
    expect(read("chosen.bet")).toBe("150");
    start(["300", "900"]);
    expect(read("chosen.bet")).toBe("300");
  });

  it("cannot be changed when there is one level, or none", () => {
    const one = open(["100"]);
    expect([one.read("chosen.bet"), one.on()]).toEqual(["100", ["spinButton"]]);
    one.set("rules.betLevels", []);
    expect([one.read("chosen.bet"), one.on()]).toEqual(["100", ["spinButton"]]);
  });
});

const ways = [
  [
    "the button",
    ({ press }: ReturnType<typeof open>) => press(buttons.spinButton),
  ],
  ["Space", ({ pressSpace }: ReturnType<typeof open>) => pressSpace()],
] as const;

describe.each(ways)("a spin with %s", (_, spin) => {
  it("asks for one round, with the chosen bet", async () => {
    const hud = open();
    hud.press(buttons.moreBet);
    spin(hud);
    expect(hud.bets).toEqual(["200"]);
    expect(hud.on()).toEqual([]);
    // Nothing more while the answer is awaited.
    spin(hud);
    await hud.advance(50);
    spin(hud);
    expect(hud.bets).toEqual(["200"]);
    expect(hud.failures).toEqual([]);
  });

  it("means skip while a round is shown, and asks for none", async () => {
    const hud = open();
    spin(hud);
    hud.engine.present(hud.answer());
    await hud.advance(50);
    expect(hud.read("lifecycle")).toBe("presenting");
    expect(hud.on()).toEqual(["spinButton"]);
    spin(hud);
    await hud.advance(0);
    expect(hud.read("lifecycle")).toBe("idle");
    expect(hud.read("shown.win")).toBe(hud.read("settled.win"));
    expect(hud.bets).toEqual(["100"]);
    spin(hud);
    expect(hud.bets).toEqual(["100", "100"]);
    expect(hud.failures).toEqual([]);
  });
});

describe.each([
  ["win", win],
  ["loss", loss],
])("the sample %s", (_, round) => {
  const atRest = { x: 0, y: 0, visible: true, opacity: 1 };

  it("shows the balance as it changes, and has the buttons back at the end", async () => {
    const { engine, answer, press, advance, shown, on, failures } = open();
    expect(shown("balance", "value")).toBe("$50.00");
    press(buttons.spinButton);
    expect(shown("balance", "value")).toBe("$50.00");
    engine.present(answer(round));
    await advance(50);
    const won = BigInt(round.total) * 100n;
    const after = 5400n - won / BigInt(round.wager);
    expect(shown("balance", "value")).toBe(`$${after / 100n}.00`);
    await advance(500);
    expect(shown("balance", "value")).toBe("$54.00");
    expect(on()).toEqual(["spinButton", "moreBet"]);
    // Another group writes the amount.
    expect(shown("win", "label")).toBe("Win");
    expect(shown("win", "value")).toBe("");
    expect(failures).toEqual([]);
  });

  it("ends the same after a skip at each step", async () => {
    for (let step = 0; step < round.events.length; step += 1) {
      const hud = open();
      hud.press(buttons.spinButton);
      hud.engine.present(hud.answer(round));
      await hud.advance(10);
      hud.engine.jumpTo(step);
      hud.press(buttons.spinButton);
      await hud.advance(0);
      expect(hud.read("lifecycle")).toBe("idle");
      expect(hud.read("shown.win")).toBe(hud.read("settled.win"));
      expect(hud.shown("balance", "value")).toBe("$54.00");
      expect(hud.on()).toEqual(["spinButton", "moreBet"]);
      expect(hud.bets).toEqual(["100"]);
      expect(hud.failures).toEqual([]);
    }
  });

  it("ends the same after a jump to each step, and a press under way is dropped", async () => {
    for (let step = 0; step <= round.events.length; step += 1) {
      const hud = open();
      const { engine, answer, press, advance, shown, on, faces } = hud;
      press(buttons.moreBet);
      press(buttons.spinButton);
      engine.present(answer(round));
      await advance(10);
      hud.hold(buttons.spinButton);
      engine.jumpTo(step);
      const isOver = step === round.events.length;
      expect(faces()[0]).toEqual(atRest);
      expect(on()).toEqual(
        isOver ? ["spinButton", "lessBet", "moreBet"] : ["spinButton"],
      );
      hud.release(true);
      await advance(0);
      expect(hud.bets).toEqual(["200"]);
      expect(hud.read("round.cursor")).toBe(step);
      engine.walkOn();
      await advance(500);
      expect(hud.read("lifecycle")).toBe("idle");
      expect(hud.read("chosen.bet")).toBe("200");
      expect(shown("balance", "value")).toBe("$54.00");
      expect(faces()).toEqual([atRest, atRest, atRest]);
      expect(hud.failures).toEqual([]);
    }
  });
});

it("goes back to the bet that was chosen when the server refuses the spin", async () => {
  const hud = open();
  hud.press(buttons.spinButton);
  hud.engine.present({
    outcome: "refused",
    requestId: "request-1",
    bet: "100",
    balance: "40",
  });
  await hud.advance(0);
  expect(hud.shown("balance", "value")).toBe("$0.40");
  expect(hud.read("chosen.bet")).toBe("100");
  expect(hud.on()).toEqual(["spinButton", "moreBet"]);
});
