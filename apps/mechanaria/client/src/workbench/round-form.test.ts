import { readFileSync } from "node:fs";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { readScene } from "mechanaria-engine-frontend/scene";
import win from "mechanaria-pocket-lines/math/rounds/win.json" with { type: "json" };
import { afterEach, expect, it, vi } from "vitest";
import { scenesOf } from "../game-parts.ts";
import { openHeadless } from "../game.test-support.ts";
import { openHeadlessGame, settleMicrotasks } from "../headless-game.ts";
import { createRoundForm } from "./round-form.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("reports an unsettleable bet on change, clears old settlement, and recovers on a valid bet", () => {
  type Listener = () => void;
  const listeners = new Map<string, Listener[]>();
  const created: Record<string, { value: string; selectedIndex: number }[]> =
    {};
  vi.stubGlobal("document", {
    createElement: (tag: string) => {
      const el = {
        tagName: tag.toUpperCase(),
        value: "",
        selectedIndex: 0,
        append: vi.fn(),
        addEventListener: (type: string, fn: Listener) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        checkValidity: () => true,
      };
      const list = created[tag] ?? [];
      list.push(el);
      created[tag] = list;
      return el;
    },
    createTextNode: (text: string) => ({ textContent: text }),
  });

  const { graph } = openHeadless(() => Promise.resolve({}));
  graph.model.writeMany({
    "settled.bet": "100",
    "settled.win": "500",
    "settled.winMultiple": { numerator: "5", denominator: "1" },
  });

  const cappedRound = { ...win, wager: "7" };

  const notes: string[] = [];
  const { form } = createRoundForm(graph, { capped: cappedRound }, (msg) =>
    notes.push(msg),
  );
  expect(form).toBeDefined();

  const select = created["select"]?.[0];
  const betInput = created["input"]?.[0];
  expect(select).toBeDefined();
  expect(betInput).toBeDefined();

  // Bad bet "1" for wager "7": reports failure and clears old settlement.
  select!.selectedIndex = 0;
  betInput!.value = "1";
  for (const fn of listeners.get("change") ?? []) fn();

  expect(notes.some((n) => n.startsWith("failed:"))).toBe(true);
  expect(graph.model.reader.read("settled.bet")).toBe("0");
  expect(graph.model.reader.read("settled.win")).toBe("0");
  expect(graph.model.reader.read("settled.winMultiple")).toEqual({
    numerator: "0",
    denominator: "1",
  });

  // Valid bet "700" afterwards recovers cleanly.
  betInput!.value = "700";
  for (const fn of listeners.get("change") ?? []) fn();
  expect(graph.model.reader.read("settled.bet")).toBe("700");
  expect(Number(graph.model.reader.read("settled.win"))).toBeGreaterThan(0);
});

it("follows the player's celebration rule in two-wins: no early line-win or count-up-tick at half the bet", async () => {
  type Listener = (event?: {
    preventDefault: () => void;
    submitter: unknown;
  }) => void;
  const listeners = new Map<string, Listener[]>();
  const created: Record<
    string,
    {
      value: string;
      selectedIndex: number;
      disabled: boolean;
      textContent?: string;
    }[]
  > = {};
  vi.stubGlobal("document", {
    createElement: (tag: string) => {
      const el = {
        tagName: tag.toUpperCase(),
        value: "",
        selectedIndex: 0,
        disabled: false,
        append: vi.fn(),
        addEventListener: (type: string, fn: Listener) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        checkValidity: () => true,
      };
      const list = created[tag] ?? [];
      list.push(el);
      created[tag] = list;
      return el;
    },
    createTextNode: (text: string) => ({ textContent: text }),
  });

  const readFallingSix = (rel: string): unknown =>
    JSON.parse(
      readFileSync(
        new URL(
          `../../../../../libs/mechanaria/games/falling-six/${rel}`,
          import.meta.url,
        ),
        "utf8",
      ),
    );
  const twoWins = readFallingSix("math/rounds/two-wins.json");
  const fallingSix = mustPass(
    "falling-six",
    checkGame(readFallingSix("game.json")),
  );
  const fallingSixScene = readScene(readFallingSix("scene/scene.json"));
  const { engine, graph, clock, audio } = openHeadlessGame({
    game: fallingSix,
    scenes: scenesOf({ scene: fallingSixScene }),
    post: () => Promise.resolve({}),
  });
  try {
    graph.model.writeMany({
      "session.currency": "EUR",
      "session.language": "en",
      "shown.bet": "100",
      "shown.balance": "100000",
    });

    const notes: string[] = [];
    const { form } = createRoundForm(graph, { "two-wins": twoWins }, (msg) =>
      notes.push(msg),
    );
    expect(form).toBeDefined();

    const buttons = created["button"] ?? [];
    const nextButton = buttons[0];
    expect(nextButton).toBeDefined();

    const stepEvent = async () => {
      for (const fn of listeners.get("submit") ?? []) {
        fn({ preventDefault: () => {}, submitter: nextButton });
      }
      for (let i = 0; i < 600 && nextButton!.disabled; i += 1) {
        clock.advance(16);
        await settleMicrotasks();
      }
      expect(nextButton!.disabled).toBe(false);
    };

    const playedBeforeEnd: { event: string; sounds: string[] }[] = [];
    let ended = false;
    while (!ended) {
      const before = audio.started().length;
      await stepEvent();
      const note = notes.at(-1) ?? "";
      if (note === "the round has ended") {
        ended = true;
        break;
      }
      const newSounds = audio
        .started()
        .slice(before)
        .filter((s) => s === "line-win" || s === "count-up-tick");
      if (!note.includes("round-completed")) {
        expect(
          graph.model.reader.read("settled.celebrates"),
          `settled.celebrates must stay false before round-completed (${note})`,
        ).toBe(false);
        if (newSounds.length > 0) {
          playedBeforeEnd.push({ event: note, sounds: newSounds });
        }
      }
    }

    // No line-win or count-up-tick during the falls (especially not at events 9 & 10 when total is half the bet).
    expect(playedBeforeEnd).toEqual([]);
    // At the end (round-completed), celebrates is true, aboveBet is true, and the final count-up plays once.
    expect(graph.model.reader.read("settled.celebrates")).toBe(true);
    expect(graph.model.reader.read("settled.aboveBet")).toBe(true);
    expect(graph.model.reader.read("shown.win")).toBe("550");
    expect(audio.started().filter((s) => s === "line-win")).toEqual([
      "line-win",
    ]);
    expect(
      audio.started().filter((s) => s === "count-up-tick").length,
    ).toBeGreaterThan(0);
  } finally {
    engine.stop();
  }
});
