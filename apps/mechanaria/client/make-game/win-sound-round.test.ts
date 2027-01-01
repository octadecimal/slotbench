import { join } from "node:path";
import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import {
  checkRecordedRound,
  toMinorUnits,
  type RecordedRound,
} from "mechanaria-engine-core/wire";
import { readGameFolder } from "mechanaria-game-folder";
import { describe, expect, it } from "vitest";
import { scenesOf } from "../src/game-parts.ts";
import { openHeadlessGame, settleMicrotasks } from "../src/headless-game.ts";

/** A falling round of two wins that ends at a cap, during its second. */
function capped<Round extends Pick<RecordedRound, "events" | "rules">>(
  round: Round,
  cap: string,
) {
  const events = structuredClone(round.events.slice(0, 16));
  const last = events[15]!;
  last.delta = String(BigInt(cap) - BigInt(events[14]!.runningTotal));
  last.runningTotal = cap;
  events.push({
    sequence: 16,
    modePath: last.modePath,
    delta: "0",
    runningTotal: cap,
    payload: { kind: "round-completed", reason: "hard-cap" },
  });
  return { ...round, rules: { ...round.rules, cap }, total: cap, events };
}

/** Falling Six with two win sounds, whose server answers each spin with this round. */
async function playing(name: string, cap?: string) {
  const folder = await readGameFolder(
    join(import.meta.dirname, "../../../../libs/mechanaria/games/falling-six"),
  );
  const { scene, rounds } = folder;
  const document = structuredClone(folder.game);
  const tone = { title: "Tone", kind: "effect", loops: false, volume: 1 };
  const presentation = document.frontend.children["winPresentation"]!;
  const game = mustPass(
    "The game",
    checkGame({
      ...document,
      sounds: {
        ...document.sounds,
        "tone-low": { ...tone, placeholder: false },
        "tone-high": { ...tone, placeholder: false },
      },
      frontend: {
        ...document.frontend,
        children: {
          ...document.frontend.children,
          winPresentation: {
            ...presentation,
            references: {
              ...("references" in presentation && presentation.references),
              "counter.winSound": { sound: "tone-low" },
              "counter.bigWinSound": { sound: "tone-high" },
            },
          },
        },
      },
    }),
  );
  const recorded = rounds.get(name)!;
  const round = cap
    ? mustPass("The round", checkRecordedRound(capped(recorded, cap)))
    : recorded;
  const session = {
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
  };
  const opened = openHeadlessGame({
    game,
    scenes: scenesOf({ scene }),
    post: (path, message) => {
      if (path === "/api/session") return Promise.resolve(session);
      const { requestId } = message as Record<string, string>;
      return Promise.resolve({
        outcome: "settled",
        requestId,
        bet: "100",
        balance: String(
          100_000 - 100 + Number(toMinorUnits(round.total, "100", round.wager)),
        ),
        round,
      });
    },
  });
  const { network, engine, clock, input, model, audio } = opened;
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 2_000; i++) {
      await settleMicrotasks();
      if (done()) return;
      clock.advance(16);
    }
    throw new Error("It did not come.");
  };
  network.start(engine);
  await until(() => model.read("lifecycle") === "idle");
  const heard = () => audio.started().filter((id) => id.startsWith("tone-"));
  /** One round: left to play, skipped at once, or skipped once its sound is heard. */
  const playRound = async (skip: "never" | "at once" | "when heard") => {
    const before = heard().length;
    input.pressSpace();
    await until(() => model.read("lifecycle") === "presenting");
    await until(() => {
      const pressed =
        skip === "at once" ||
        (skip === "when heard" && heard().length > before);
      if (pressed && model.read("lifecycle") === "presenting") {
        input.pressSpace();
      }
      return model.read("lifecycle") === "idle";
    });
    return heard().slice(before);
  };
  return { ...opened, playRound, until };
}

describe.each<[string, string, readonly string[], string?]>([
  ["a loss", "loss", []],
  ["just the bet", "just-the-bet", []],
  ["half the bet", "one-win", []],
  ["several wins of falling symbols", "two-wins", ["tone-low"]],
  ["a big win", "big-win", ["tone-high"]],
  ["a special win", "feature", ["tone-low"]],
  ["a round capped below the bet", "two-wins", [], "900000"],
  ["a round capped above the bet", "two-wins", ["tone-low"], "2000000"],
])("the sound of %s", (_case, name, expected, cap) => {
  it.each(["never", "at once", "when heard"] as const)(
    "is started once at most in each round, skipped %s",
    async (skip) => {
      const { playRound, audio } = await playing(name, cap);
      expect(await playRound(skip)).toEqual(expected);
      // A skip does not cut the sound that it brings.
      if (skip !== "never") {
        expect(audio.playing().filter((id) => id.startsWith("tone-"))).toEqual(
          expected,
        );
      }
      expect(await playRound(skip)).toEqual(expected);
    },
  );
});

it("ends a win's sound before the next round can show anything", async () => {
  const { playRound, input, model, until, audio } = await playing("big-win");
  await playRound("at once");
  expect(audio.playing()).toContain("tone-high");
  input.pressSpace();
  await until(() => model.read("lifecycle") !== "idle");
  expect(audio.playing()).not.toContain("tone-high");
});
