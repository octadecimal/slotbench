import { mustPass } from "mechanaria-engine-core/contract";
import { checkGame } from "mechanaria-engine-core/document";
import type { Game } from "mechanaria-studio-editing/core";
import type { SampleRound } from "mechanaria-studio-editing/rounds";
import { runPreview, type Build } from "./run-preview.ts";

/** Lets everything run that waits only for promises. */
export const settle = () =>
  new Promise<void>((resolve) => void setImmediate(resolve));

/** Only its name matters here, because the stand-in builds read nothing of a game. */
export const gameNamed = (title: string): Game =>
  mustPass(
    "The game",
    checkGame({
      schemaVersion: 1,
      title,
      math: { identity: "0".repeat(64) },
      scenes: {},
      stage: [],
      frontend: {},
      backend: {},
    }),
  );

export const roundNamed = (id: string): SampleRound => ({
  id,
  title: id,
  session: {
    balance: "0",
    currency: "USD",
    language: "en",
    rules: {
      betLevels: [],
      minimumSpinMs: 0,
      autoplay: false,
      quickStop: false,
      turbo: false,
    },
  },
  answer: {
    outcome: "settled",
    requestId: id,
    bet: "0",
    balance: "0",
    round: {
      version: 1,
      streamVersion: 1,
      evaluatorVersion: 4,
      snapshotId: "none",
      seed: [],
      wager: "1",
      rules: { cap: null, stepLimit: 1 },
      total: "0",
      events: [],
    },
  },
});

/** Every round here has 10 steps, and the events 5 and 6 are claimed by the one before. */
export const steps = 10;
const past = (step: number) =>
  step > 4 && step < 7 ? 7 : Math.max(0, Math.min(step, steps));

/** A build that goes on only when the test says so. */
export interface StandInBuild {
  readonly game: string;
  readonly round: string;
  state: "opening" | "open" | "on the page" | "stopped" | "failed";
  /** The steps that it was told to go to. */
  readonly jumps: number[];
  /** What it showed when it appeared. */
  appearedAt?: number;
  /** Why its picture cannot be drawn. */
  drawFailure?: string;
  step: number;
  walking: boolean;
  /** What goes wrong when it is stopped. */
  stopFailure?: Error;
  open(): void;
  fail(reason: string): void;
  /** Plays up to a step. */
  walkTo(step: number): void;
}

/** A preview over stand-in builds. */
export function setUp() {
  const builds: StandInBuild[] = [];
  const preview = runPreview(
    (game, round, changed) =>
      new Promise<Build>((resolve, reject) => {
        const one: StandInBuild = {
          game: game.title,
          round: round.id,
          state: "opening",
          jumps: [],
          step: 0,
          walking: false,
          open() {
            one.state = "open";
            resolve({
              round,
              now: () => ({
                lifecycle: one.step < steps ? "presenting" : "idle",
                step: one.step,
                steps,
                values: { win: { settled: "9", shown: String(one.step) } },
                onStage: ["table"],
              }),
              jumpTo(step) {
                one.jumps.push(step);
                one.walking = false;
                one.step = past(step);
                changed();
              },
              walkOn: () => void (one.walking = one.step < steps),
              cutSound() {},
              appear() {
                if (one.drawFailure) throw new Error(one.drawFailure);
                one.state = "on the page";
                one.appearedAt = one.step;
              },
              stop() {
                one.state = "stopped";
                one.walking = false;
                if (one.stopFailure) throw one.stopFailure;
              },
            });
          },
          fail(reason) {
            one.state = "failed";
            reject(new Error(reason));
          },
          walkTo(step) {
            if (!one.walking) throw new Error("It does not play.");
            one.step = step;
            one.walking = step < steps;
            changed();
          },
        };
        builds.push(one);
      }),
  );
  const build = (at: number) => {
    const found = builds.at(at);
    if (!found) throw new Error(`There is no build ${at}.`);
    return found;
  };
  /** Lets a build open, and what follows from that. */
  const open = async (at = -1) => {
    build(at).open();
    await settle();
  };
  return { preview, builds, build, open };
}

/** With the first build on the page, at step 2 of the round "win". */
export async function setUpShown() {
  const all = setUp();
  all.preview.show(gameNamed("first"));
  all.preview.showRound(win, 2);
  await all.open();
  return all;
}

export const win = roundNamed("win");
export const loss = roundNamed("loss");
