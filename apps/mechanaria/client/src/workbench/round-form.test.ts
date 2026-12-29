import win from "mechanaria-pocket-lines/math/rounds/win.json" with { type: "json" };
import { afterEach, expect, it, vi } from "vitest";
import { openHeadless } from "../game.test-support.ts";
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
