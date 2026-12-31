import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { prepareStandaloneData, readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it } from "vitest";
import { startServer } from "./start.ts";

const sampleSixDir = fileURLToPath(
  new URL("../../../../libs/mechanaria/games/sample-six", import.meta.url),
);

function withOperatorSettings(
  game: Awaited<ReturnType<typeof readGameFolder>>["game"],
  settings: Readonly<Record<string, unknown>>,
) {
  const operator = game.backend.children["operator"];
  if (!operator || !("library" in operator)) {
    throw new Error("Sample Six must have an operator child.");
  }
  return {
    ...game,
    backend: {
      ...game.backend,
      children: {
        ...game.backend.children,
        operator: {
          ...operator,
          settings: {
            ...operator.settings,
            ...settings,
          },
        },
      },
    },
  };
}

describe("standalone build matches server backend checks", () => {
  it("refuses the exact same invalid operator settings as startServer", async () => {
    const opened = await readGameFolder(sampleSixDir);
    const badSettings: readonly {
      readonly name: string;
      readonly settings: Readonly<Record<string, unknown>>;
    }[] = [
      { name: "startBalance as number", settings: { startBalance: 5000 } },
      { name: "betLevels as number", settings: { betLevels: 100 } },
      { name: "minimumSpinMs as text", settings: { minimumSpinMs: "250" } },
      { name: "negative minimumSpinMs", settings: { minimumSpinMs: -1 } },
      { name: "autoplay as text", settings: { autoplay: "true" } },
      { name: "turbo as number", settings: { turbo: 1 } },
      {
        name: "unsorted betLevels",
        settings: { betLevels: "500 100" },
      },
      { name: "invalid currency", settings: { currency: "US" } },
      { name: "empty language", settings: { language: "" } },
      { name: "unknown setting", settings: { unknownFlag: true } },
    ];

    const temp = await mkdtemp(join(tmpdir(), "mechanaria-parity-"));
    try {
      for (const [index, entry] of badSettings.entries()) {
        const badGame = withOperatorSettings(opened.game, entry.settings);
        let serverError: unknown;
        try {
          const running = await startServer({
            game: badGame,
            math: opened.math,
            data: join(temp, `srv-${index}`),
            port: 0,
          });
          await running.stop();
        } catch (err) {
          serverError = err;
        }
        expect(
          serverError,
          `server must refuse "${entry.name}"`,
        ).toBeInstanceOf(Error);

        let standaloneError: unknown;
        try {
          prepareStandaloneData({
            ...opened,
            game: badGame as typeof opened.game,
          });
        } catch (err) {
          standaloneError = err;
        }
        expect(
          standaloneError,
          `standalone build must refuse "${entry.name}" just like the server`,
        ).toBeInstanceOf(Error);
      }
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });
});
