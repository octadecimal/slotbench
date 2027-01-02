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

/** A recorded round with every amount of money scaled, so that it pays `total`. */
function paying(recorded: RecordedRound, total: string) {
  const amounts = ["amount", "base", "requested", "delta", "runningTotal"];
  const scaled = (value: string) =>
    String((BigInt(value) * BigInt(total)) / BigInt(recorded.total));
  const events: unknown = JSON.parse(
    JSON.stringify(recorded.events),
    (key, value: unknown) =>
      amounts.includes(key) && typeof value === "string"
        ? scaled(value)
        : value,
  );
  return mustPass(
    "The round",
    checkRecordedRound({ ...recorded, total, events }),
  );
}

/**
 * A game with two win sounds, whose server answers its spins with these rounds, in turn
 * and then again from the first.
 */
async function playingRounds(
  gameName: string,
  roundsOf: (recorded: ReadonlyMap<string, RecordedRound>) => RecordedRound[],
) {
  const folder = await readGameFolder(
    join(import.meta.dirname, "../../../../libs/mechanaria/games", gameName),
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
  const inTurn = roundsOf(rounds);
  let answered = 0;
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
      const round = inTurn[answered++ % inTurn.length]!;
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

/** Falling Six, whose server answers each spin with this recorded round. */
const playing = (name: string, cap?: string) =>
  playingRounds("falling-six", (rounds) => {
    const recorded = rounds.get(name)!;
    return [
      cap
        ? mustPass("The round", checkRecordedRound(capped(recorded, cap)))
        : recorded,
    ];
  });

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

// A game without falls knows at once whether its round celebrates, while the counter can
// still hold the amount of the round before.
const half = ["just-the-bet", "500000", "€0.50", []] as const;
const justTheBet = ["just-the-bet", "1000000", "€1.00", []] as const;
const justAbove = ["just-the-bet", "1100000", "€1.10", ["tone-low"]] as const;
const big = ["big-win", "8000000", "€8.00", ["tone-high"]] as const;

describe.each([
  ["half the bet, then just above it", [half, justAbove]],
  ["just the bet, then a big win", [justTheBet, big]],
  ["a win after a win", [justAbove, big]],
])("the sound of a win in a game without falls: %s", (_case, inTurn) => {
  it.each(["never", "at once", "when heard"] as const)(
    "starts with the first celebrated amount of its own round, skipped %s",
    async (skip) => {
      const { stage, audio, input, model, clock } = await playingRounds(
        "opening-six",
        (rounds) =>
          inTurn.map(([name, total]) => paying(rounds.get(name)!, total)),
      );
      const shown = () =>
        Object.values(stage.snapshot().scenes)
          .flatMap((scene) => Object.entries(scene.elements))
          .filter(([name]) => name.includes("win"))
          .flatMap(([, element]) => element.attached)
          .map((attached) => ("text" in attached ? attached.text : ""))
          .filter((text) => text.startsWith("€"))
          .join("");
      for (const [, , amount, expected] of inTurn) {
        const before = audio.started().length;
        input.pressSpace();
        let emptied = false;
        let soundAt: number | undefined;
        let amountAt: number | undefined;
        let textThen = "";
        let presented = false;
        for (let step = 0; step < 2_000; step++) {
          await settleMicrotasks();
          const lifecycle = model.read("lifecycle");
          presented ||= lifecycle === "presenting";
          const text = shown();
          emptied ||= text === "";
          if (emptied && text !== "") amountAt ??= step;
          if (soundAt === undefined) {
            const heard = audio.started().slice(before);
            if (heard.some((id) => id.startsWith("tone-"))) {
              soundAt = step;
              textThen = text;
              // A reel stops with its sound, unless a skip ends them all.
              if (skip !== "at once") {
                expect(heard.indexOf("reel-stop")).toBeGreaterThanOrEqual(0);
                expect(heard.lastIndexOf("reel-stop")).toBeLessThan(
                  heard.findIndex((id) => id.startsWith("tone-")),
                );
              }
            }
          }
          if (presented && lifecycle === "idle") break;
          const press =
            skip === "at once" ||
            (skip === "when heard" && soundAt !== undefined);
          if (press && lifecycle === "presenting") input.pressSpace();
          clock.advance(16);
        }
        const heard = audio
          .started()
          .slice(before)
          .filter((id) => id.startsWith("tone-"));
        expect(heard).toEqual(expected);
        if (expected.length === 0) continue;
        if (skip === "at once") expect(textThen).toBe(amount);
        else expect(soundAt).toBe(amountAt);
      }
    },
  );
});

// A jump and a resumed round never wait for an answer, which a spin does.
describe("the sound of a win after a jump", () => {
  /** A game with one recorded round, shown as the studio shows it, not spun. */
  async function holding(gameName: string, name: string) {
    let round: RecordedRound | undefined;
    const opened = await playingRounds(gameName, (rounds) => {
      round = rounds.get(name)!;
      return [round];
    });
    const heard = () =>
      opened.audio.started().filter((id) => id.startsWith("tone-")).length;
    const resume = (requestId: string) => {
      opened.engine.resumeAt(
        {
          outcome: "settled",
          requestId,
          bet: "100",
          balance: "100000",
          round: round!,
        },
        0,
      );
      return settleMicrotasks();
    };
    const jumpTo = (step: number) => {
      opened.engine.jumpTo(step);
      return settleMicrotasks();
    };
    /** Lets the round go on to its end, and says how many win sounds that brought. */
    const walkOn = async () => {
      const before = heard();
      opened.engine.walkOn();
      await settleMicrotasks();
      await opened.until(() => opened.model.read("lifecycle") === "idle");
      return heard() - before;
    };
    return { ...opened, resume, jumpTo, walkOn };
  }

  it("is heard again when the round is played again from its start", async () => {
    const { resume, jumpTo, walkOn } = await holding("pocket-lines", "win");
    await resume("first");
    expect(await walkOn()).toBe(1);
    await jumpTo(0);
    expect(await walkOn()).toBe(1);
  });

  it("is heard after the round was passed while the audio was held", async () => {
    const { resume, jumpTo, walkOn, audio } = await holding(
      "pocket-lines",
      "win",
    );
    audio.allow(false);
    await resume("first");
    await jumpTo(Infinity);
    await jumpTo(0);
    audio.allow(true);
    expect(await walkOn()).toBe(1);
  });

  it("is heard again after a jump to before the win that celebrates", async () => {
    const { playRound, jumpTo, walkOn } = await holding(
      "falling-six",
      "two-wins",
    );
    expect(await playRound("never")).toHaveLength(1);
    await jumpTo(14);
    expect(await walkOn()).toBe(1);
  });

  it("is heard in another round that is resumed", async () => {
    const { playRound, resume, walkOn } = await holding(
      "opening-six",
      "big-win",
    );
    expect(await playRound("never")).toHaveLength(1);
    await resume("another");
    expect(await walkOn()).toBe(1);
  });
});

// A round that is resumed or presented comes with no wait, which would end the last one.
describe("the sound of a win when another round takes the place of one", () => {
  type Held = readonly [string, string];
  const justTheBet: Held = ["just-the-bet", "1000000"];
  const half: Held = ["just-the-bet", "500000"];
  const justAbove: Held = ["just-the-bet", "1100000"];
  const bigWin: Held = ["big-win", "8000000"];

  /** A game without falls, which can be given any of these rounds without a spin. */
  async function holding(first: Held) {
    let rounds!: ReadonlyMap<string, RecordedRound>;
    const opened = await playingRounds("opening-six", (recorded) => {
      rounds = recorded;
      return [paying(recorded.get(first[0])!, first[1])];
    });
    const heard = () =>
      opened.audio.started().filter((id) => id.startsWith("tone-"));
    const ringing = () =>
      opened.audio.playing().filter((id) => id.startsWith("tone-"));
    const answer = ([name, total]: Held) => ({
      outcome: "settled" as const,
      requestId: `${name}-${total}`,
      bet: "100",
      balance: "100000",
      round: paying(rounds.get(name)!, total),
    });
    const settled = () =>
      opened.until(() => opened.model.read("lifecycle") === "idle");
    return { ...opened, heard, ringing, answer, settled };
  }

  it("starts none before the reels of a resumed round have rolled", async () => {
    const { playRound, engine, answer, heard, settled } =
      await holding(justTheBet);
    expect(await playRound("never")).toEqual([]);
    engine.resumeAt(answer(bigWin), 0);
    await settleMicrotasks();
    expect(heard()).toEqual([]);
    engine.walkOn();
    await settleMicrotasks();
    await settled();
    expect(heard()).toEqual(["tone-high"]);
  });

  it("is heard for another winning round that is resumed at its amount", async () => {
    const { playRound, engine, answer, heard } = await holding(bigWin);
    expect(await playRound("never")).toEqual(["tone-high"]);
    engine.resumeAt(answer(justAbove));
    await settleMicrotasks();
    expect(heard()).toEqual(["tone-high", "tone-low"]);
  });

  it.each([
    ["resumed at its start", 0],
    ["resumed at its end", Infinity],
    ["presented", undefined],
  ] as const)(
    "stops, and starts none, for a small return %s",
    async (_how, step) => {
      const { playRound, engine, answer, heard, ringing, settled } =
        await holding(bigWin);
      await playRound("when heard");
      expect(ringing()).toEqual(["tone-high"]);
      if (step === undefined) engine.present(answer(half));
      else engine.resumeAt(answer(half), step);
      await settleMicrotasks();
      expect(ringing()).toEqual([]);
      engine.walkOn();
      await settleMicrotasks();
      await settled();
      expect(heard()).toEqual(["tone-high"]);
    },
  );
});

it("cuts a win's sound at a jump to before the win that celebrates", async () => {
  const { playRound, engine, audio } = await playing("two-wins");
  await playRound("when heard");
  const ringing = () => audio.playing().filter((id) => id.startsWith("tone-"));
  expect(ringing()).toEqual(["tone-low"]);
  engine.jumpTo(14);
  await settleMicrotasks();
  expect(ringing()).toEqual([]);
});
