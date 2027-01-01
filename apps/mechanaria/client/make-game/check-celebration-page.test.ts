import { join } from "node:path";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import { readGameFolder } from "mechanaria-game-folder";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { checkCelebration } from "../src/check-celebration.ts";
import type * as PageReadout from "../src/page-readout.ts";

// The check plays many rounds, which takes a slow machine a while.
vi.setConfig({ testTimeout: 90_000 });

/** What the page does wrong, if anything. */
const lie = vi.hoisted(() => ({
  current: undefined as "amount" | "word" | "leaving" | undefined,
}));

vi.mock("../src/page-readout.ts", async (original) => {
  const real = await original<typeof PageReadout>();
  return {
    ...real,
    // "Win" once the next round has put its place back, while the amount leaves.
    createPageResult: (...args: Parameters<typeof real.createPageResult>) => {
      const read = real.createPageResult(...args);
      let cursor = 0;
      let back = false;
      return () => {
        const result = read();
        const now = Number(args[0].read("round.cursor"));
        back = result.shownWin > 0 && (back || now < cursor);
        cursor = now;
        return lie.current === "leaving" && back
          ? { ...result, word: "Win" as const }
          : result;
      };
    },
    resultText: (...shown: Parameters<typeof real.resultText>) => {
      const text = real.resultText(...shown);
      if (lie.current === "word") return { ...text, word: "Win" };
      if (lie.current === "amount" && shown[0] > 0) {
        return { ...text, amount: real.money(shown[0] + 100) };
      }
      return text;
    },
  };
});

/** A sample game with the shared interface, and no displays of its own. */
async function withInterface(name = "opening-six") {
  const folder = await readGameFolder(
    join(import.meta.dirname, "../../../../libs/mechanaria/games", name),
  );
  const game = structuredClone(folder.game) as unknown;
  const drop = (owner: unknown, path: readonly string[]) => {
    const last = path.at(-1)!;
    const parent = path
      .slice(0, -1)
      .reduce<unknown>(
        (value, key) => Reflect.get(value as object, key),
        owner,
      );
    Reflect.deleteProperty(parent as object, last);
  };
  drop(game, ["frontend", "children", "hud", "references"]);
  drop(game, [
    "frontend",
    "children",
    "winPresentation",
    "references",
    "counter.root",
  ]);
  return {
    ...folder,
    game: mustPass("The game", checkGame(game)),
    page: { controls: true },
  };
}

/** The game with its symbols lit for a win, and the others darkened. */
function dimmed(game: Awaited<ReturnType<typeof withInterface>>) {
  const json = structuredClone(game.game);
  const child = json.frontend.children["winPresentation"];
  if (!child || !("settings" in child)) {
    throw new Error("The game has no presentation of its wins.");
  }
  Object.assign(child.settings, {
    "highlight.style": "symbols",
    "highlight.dim": 0.5,
    "highlight.grow": 0.14,
  });
  return { ...game, game: mustPass("The game", checkGame(json)) };
}

describe("celebration check of the amount on the page", () => {
  beforeEach(() => {
    lie.current = undefined;
  });

  it("passes when the page shows what was won", async () => {
    expect(await checkCelebration(await withInterface())).toEqual([]);
  });

  // Its rounds pay in steps, the first below the bet and the last above it.
  it("passes a game whose rounds pay in several steps", async () => {
    expect(await checkCelebration(await withInterface("falling-six"))).toEqual(
      [],
    );
  });

  // A round that pays up to its bet is then neither dimmed nor enlarged, nor called a win.
  it("passes such a game when it dims the losing symbols", async () => {
    const game = await withInterface("falling-six");
    expect(await checkCelebration(dimmed(game))).toEqual([]);
  });

  it("reports a false amount on the page", async () => {
    lie.current = "amount";
    expect(
      (await checkCelebration(await withInterface())).join("\n"),
    ).toContain("Unexpected win amount");
  });

  it('reports "Win" on a return up to the bet', async () => {
    lie.current = "word";
    expect(
      (await checkCelebration(await withInterface())).join("\n"),
    ).toContain('(expected "Returned"');
  });

  // Only the round after shows it, which the check therefore starts.
  it("reports a word that turns as the amount leaves", async () => {
    lie.current = "leaving";
    expect(
      (await checkCelebration(await withInterface())).join("\n"),
    ).toContain('turned from "Returned" to "Win"');
  });

  it("fails when the amount is shown nowhere", async () => {
    const game = await withInterface();
    expect(await checkCelebration({ ...game, page: undefined })).toContainEqual(
      expect.stringContaining("shown nowhere"),
    );
  });
});
