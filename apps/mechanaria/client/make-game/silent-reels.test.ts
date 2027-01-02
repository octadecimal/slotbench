import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame, type Game } from "mechanaria-engine-core/document";
import { toMinorUnits } from "mechanaria-engine-core/wire";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";

const root = join(import.meta.dirname, "../../../../libs/mechanaria");
const games = ["pocket-lines", "sample-six", "opening-six", "falling-six"];
const read = (game: string) => readGameFolder(join(root, "games", game));

/** The sounds that start from the press of Spin up to the first stop of a reel. */
async function heardWhileRolling(name: string, change?: (game: Game) => Game) {
  const folder = await read(name);
  const game = change ? change(structuredClone(folder.game)) : folder.game;
  const round = folder.rounds.get("loss")!;
  const opened = openHeadlessGame({
    game,
    scenes: scenesOf({ scene: folder.scene }),
    post: (path, message) => {
      if (path === "/api/session") {
        return Promise.resolve({
          sessionId: "a".repeat(32),
          balance: "100000",
          currency: "EUR",
          language: "en",
          rules: {
            betLevels: ["100"],
            minimumSpinMs: 0,
            autoplay: false,
            turbo: false,
          },
        });
      }
      const { requestId } = message as Record<string, string>;
      return Promise.resolve({
        outcome: "settled",
        requestId,
        bet: "100",
        balance: String(
          99_900 + Number(toMinorUnits(round.total, "100", round.wager)),
        ),
        round,
      });
    },
  });
  const { network, engine, input, model, audio, until } = opened;
  network.start(engine);
  await until(() => model.read("lifecycle") === "idle");
  const before = audio.started().length;
  input.pressSpace();
  await settleMicrotasks();
  await until(() => audio.started().slice(before).includes("reel-stop"));
  const heard = audio.started().slice(before);
  return heard.slice(0, heard.indexOf("reel-stop"));
}

const descriptorSchema = z.object({
  references: z.object({ spinLoop: z.object({ optional: z.literal(true) }) }),
  template: z.object({
    sounds: z.record(z.string(), z.object({ loops: z.boolean().optional() })),
  }),
});

describe("reels roll in silence", () => {
  it("has no sound for the roll, and no loop, in the reels' template", async () => {
    const descriptor = descriptorSchema.parse(
      JSON.parse(
        await readFile(
          join(root, "modules/reels/frontend/src/descriptor.json"),
          "utf8",
        ),
      ),
    );
    const { sounds } = descriptor.template;
    expect(Object.keys(sounds)).toEqual(["stopSound"]);
    expect(Object.values(sounds).filter((sound) => sound.loops)).toEqual([]);
  });

  it.each(games)(
    "starts no sound before the first stop in %s",
    async (name) => {
      const { game, manifest } = await read(name);
      expect(JSON.stringify(game)).not.toContain("spinLoop");
      expect(Object.keys(manifest.sounds)).not.toContain("reel-spin");
      expect(await heardWhileRolling(name)).toEqual([]);
    },
  );

  it("plays the loop that a game brings itself", async () => {
    const heard = await heardWhileRolling("pocket-lines", (game) => {
      const reels = game.frontend.children["reelSet"]!;
      return mustPass(
        "The game",
        checkGame({
          ...game,
          sounds: {
            ...game.sounds,
            rumble: {
              title: "Rumble",
              kind: "effect",
              loops: true,
              volume: 1,
              placeholder: false,
            },
          },
          frontend: {
            ...game.frontend,
            children: {
              ...game.frontend.children,
              reelSet: {
                ...reels,
                references: {
                  ...("references" in reels && reels.references),
                  "reels.spinLoop": { sound: "rumble" },
                },
              },
            },
          },
        }),
      );
    });
    expect(heard).toEqual(["rumble"]);
  });
});
