import { readFileSync } from "node:fs";
import { mustPass, type Json } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { engineFields } from "mechanaria-engine-core/engine";
import { buildGraph } from "mechanaria-engine-core/graph";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { createStandInStage } from "mechanaria-engine-core/systems/frontend/stage";
import { describe, expect, it } from "vitest";
import { label } from "./index.ts";

const box = { x: 0, y: 0, width: 200, height: 40 };
const part = (id: string, name: string) => ({ id, name, children: [] });

/** One label in a game. The session has not started unless the model says so. */
function open(
  settings: object,
  model: Record<string, Json> = {},
  parts = [part("over", "label"), part("plate", "value")],
) {
  const clock = createStandInClock();
  const stage = createStandInStage(clock.system, {
    table: {
      elements: { readout: box, over: box, plate: box },
      portrait: {
        elements: { readout: box, over: box, plate: { ...box, width: 100 } },
      },
    },
  });
  const reported: string[] = [];
  const game = {
    schemaVersion: 1,
    title: "Test",
    math: { identity: "0".repeat(64) },
    scenes: { table: { revision: "1" } },
    stage: ["table"],
    text: { en: { balance: "Balance" }, de: { balance: "Guthaben" } },
    frontend: {
      children: {
        label: {
          library: "mechanaria-label-frontend",
          version: "0.1.0",
          settings,
          references: { root: { scene: "table", element: "readout" } },
        },
      },
      fields: { rounds: { type: "number", start: 1234567.5 } },
    },
    backend: {},
  };
  const graph = mustPass(
    "The graph",
    buildGraph({
      game: mustPass("The game", checkGame(game)),
      side: "frontend",
      libraries: [label],
      systems: [clock, stage],
      engineFields,
      scenes: {
        table: {
          elements: [{ id: "readout", name: "readout", children: parts }],
        },
      },
      report: (failure) => reported.push(String(failure)),
    }),
  );
  const set = (values: Record<string, Json>) => {
    for (const [field, value] of Object.entries(values)) {
      graph.model.write(field, value);
    }
  };
  set(model);
  return {
    set,
    reported,
    snap: () => graph.snap(),
    turn: stage.turn.bind(stage),
    looks: () =>
      ["over", "plate"].map((element) => {
        const [text] = stage.attached(
          stage.system.element({ scene: "table", element }),
        );
        return text && "look" in text
          ? { size: text.look.size, color: text.look.color }
          : undefined;
      }),
    /** Where the value has to fit, from the middle of its plate. */
    room: () => {
      const plate = stage.system.element({ scene: "table", element: "plate" });
      const [value] = stage.attached(plate);
      return value && "look" in value ? value.look.within : undefined;
    },
    /** The word and the value, with the spaces of a language as plain ones. */
    shown: () =>
      ["over", "plate"].map((element) =>
        stage
          .attached(stage.system.element({ scene: "table", element }))
          .map((one) => ("text" in one ? one.text : "a drawing"))
          .join()
          .replaceAll(/\s/g, " "),
      ),
  };
}

const session = (language: string, currency: string) => ({
  "session.language": language,
  "session.currency": currency,
});
const balance = { word: "balance", format: "money" };

it("equals its sample", () => {
  const sample = new URL(
    "../../../../engine/core/schemas/samples/valid/frontend/modules/label.json",
    import.meta.url,
  );
  const mine = new URL("descriptor.json", import.meta.url);
  const json = (url: URL) => JSON.parse(readFileSync(url, "utf8")) as unknown;
  expect(json(sample)).toEqual(json(mine));
});

describe("words and money", () => {
  it("uses the configured size and color for both lines", () => {
    const look = { size: 36, color: "#ffeebb" };
    expect(open({ ...balance, ...look }).looks()).toEqual([look, look]);
    expect(open(balance).looks()).toEqual([
      { size: 24, color: "#a9c6c0" },
      { size: 34, color: "#ffffff" },
    ]);
  });
  it.each([
    ["en", "USD", ["Balance", "$1,234.56"]],
    ["en", "EUR", ["Balance", "€1,234.56"]],
    ["de", "USD", ["Guthaben", "1.234,56 $"]],
    ["de", "EUR", ["Guthaben", "1.234,56 €"]],
    ["en", "JPY", ["Balance", "¥123,456"]],
    ["en", "KWD", ["Balance", "KWD 123.456"]],
  ])("are in the session's language, %s, and currency, %s", (...given) => {
    const [language, currency, text] = given;
    const { shown } = open(balance, {
      ...session(language, currency),
      "shown.balance": "123456",
    });
    expect(shown()).toEqual(text);
  });

  it("follow the model, and the session when it changes", () => {
    const { shown, set, snap } = open(balance, session("en", "USD"));
    expect(shown()).toEqual(["Balance", "$0.00"]);
    set({ "shown.balance": "5" });
    expect(shown()).toEqual(["Balance", "$0.05"]);
    set(session("de", "EUR"));
    expect(shown()).toEqual(["Guthaben", "0,05 €"]);
    snap();
    snap();
    expect(shown()).toEqual(["Guthaben", "0,05 €"]);
  });

  it("fit the box of the current layout, with a margin at each side", () => {
    const { room, turn } = open(balance, session("en", "USD"));
    expect(room()).toEqual({ x: -88, y: -20, width: 176, height: 40 });
    turn(true);
    expect(room()).toEqual({ x: -38, y: -20, width: 76, height: 40 });
  });

  it("are not there before the session starts", () => {
    const { shown, reported } = open(balance);
    expect(shown()).toEqual(["", ""]);
    expect(reported).toEqual([]);
  });

  it("show the key of a word that is missing, which is reported", () => {
    const { shown, reported } = open(
      { ...balance, word: "jackpot" },
      session("en", "USD"),
    );
    expect(shown()).toEqual(["jackpot", "$0.00"]);
    expect(reported).toEqual([
      'Error: The text table has no word "jackpot" in "en".',
    ]);
  });
});

describe("a language that the browser refuses", () => {
  it.each([
    ["money", "shown.balance", "300", "500", "US$5.00"],
    ["number", "rounds", 1000, 2000, "2,000"],
  ])("still shows new %s", (format, shows, before, after, text) => {
    const { set, shown, reported } = open(
      { word: "balance", format, shows },
      { ...session("zh-cmn", "USD"), [shows]: before },
    );
    set({ [shows]: after });
    expect(shown()[1]).toBe(text);
    // The text table has no such language, and nothing else is wrong.
    expect(reported).toEqual([
      'Error: The text table has no word "balance" in "zh-cmn".',
    ]);
  });
});

describe("other values", () => {
  it("writes a number as the language does", () => {
    const number = { format: "number", shows: "rounds" };
    const english = open(number, session("en", "USD"));
    expect(english.shown()[1]).toBe("1,234,567.5");
    const german = open(number, session("de", "USD"));
    expect(german.shown()[1]).toBe("1.234.567,5");
  });

  it("writes text as it is", () => {
    const text = { format: "text", shows: "session.currency" };
    expect(open(text, session("en", "USD")).shown()[1]).toBe("USD");
  });

  it("leaves the value alone when it has no format", () => {
    expect(open({ word: "balance" }, session("en", "USD")).shown()).toEqual([
      "Balance",
      "",
    ]);
  });

  it("skips a part that its element does not have", () => {
    const value = open(balance, session("en", "USD"), [part("plate", "value")]);
    expect(value.shown()).toEqual(["", "$0.00"]);
    const word = open(balance, session("en", "USD"), [part("over", "label")]);
    expect(word.shown()).toEqual(["Balance", ""]);
  });
});
