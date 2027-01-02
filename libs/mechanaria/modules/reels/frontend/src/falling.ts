// A fall on screen: the winners leave, and what stays and what is new drop into their
// cells. It moves the symbols of single cells, while the reels themselves stand.
import type { Data, Json } from "mechanaria-engine-core/contract";
import type { Clock } from "mechanaria-engine-core/systems/clock";
import type { Sound } from "mechanaria-engine-core/systems/frontend/audio";
import type { StageElement } from "mechanaria-engine-core/systems/frontend/stage";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import { aboveAt, fallMoves, fallPlan, letGoMs, type Kind } from "./fall.ts";
import { knockAt, type Knock } from "./motion.ts";

/** In which the winners fade out, and with less movement the new symbols fade in. */
const fadeMs = 180;
/** A symbol that lands is softer than a reel that stops. */
const landingLevel = 0.6;
/** A reel that lands this soon after another that sounded stays silent. */
const soundGapMs = 55;

type Cell = readonly [reel: number, row: number];
type Grid = readonly (readonly (string | null)[])[];

const smooth = (share: number) => {
  const at = Math.min(1, Math.max(0, share));
  return at * at * (3 - 2 * at);
};

const isReel = (reel: unknown): reel is readonly (string | null)[] =>
  Array.isArray(reel) &&
  reel.every((id) => id === null || typeof id === "string");

function gridOf(value: Json | undefined): Grid {
  const reels: readonly unknown[] = Array.isArray(value) ? value : [];
  if (reels.length > 0 && reels.every(isReel)) return reels;
  throw new Error("A fall needs the grid before and after it.");
}

/** The cells of the accepted wins of the last count that has been shown. */
export function wonCells(events: Json, cursor: number): Cell[] {
  // The engine writes the events, from a round that it has checked.
  const shown = (events as readonly unknown[]).slice(
    0,
    cursor,
  ) as RecordedRound["events"];
  const count = shown.findLast(
    (event) => event.payload.kind === "win-rules-evaluated",
  );
  if (count?.payload.kind !== "win-rules-evaluated") return [];
  return count.payload.candidates.flatMap((win) =>
    win.disposition === "accepted" ? win.positions : [],
  );
}

export interface FallLook {
  readonly clock: Clock;
  readonly area: StageElement;
  readonly sound: Sound | undefined;
  readonly knock: Knock;
  readonly reducedMotion: boolean;
}

/** Runs one fall. `cancel` puts every cell back, whenever it is called. */
export function startFall(
  { clock, area, sound, knock, reducedMotion }: FallLook,
  data: Data,
  removed: readonly Cell[],
  done: () => void,
): { cancel: () => void } {
  const before = gridOf(data["before"]);
  const after = gridOf(data["after"]);
  const kind: Kind = knock.shape === "spring" ? "light" : knock.shape;
  const moves = fallMoves(before, after, removed, () => kind);
  const reels = [...new Set(moves.map(({ reel }) => reel))];
  /** How many new symbols each reel gets, in its highest rows. */
  const fresh = new Map(
    reels.map((reel) => [
      reel,
      new Set(removed.filter(([of]) => of === reel).map(([, row]) => row)).size,
    ]),
  );
  const plan = reducedMotion ? [] : fallPlan(moves);
  const lastHit = Math.max(0, ...plan.map(({ hit }) => hit));
  /**
   * The first hit of each reel that sounds, the earliest first. A sound belongs to its
   * hit, so it is never played later: a reel whose turn comes too soon stays silent.
   */
  const toSound: { readonly reel: number; readonly hit: number }[] = [];
  for (const next of reels
    .map((reel) => ({
      reel,
      hit: Math.min(
        ...plan.filter((move) => move.reel === reel).map(({ hit }) => hit),
      ),
    }))
    .sort((a, b) => a.hit - b.hit)) {
    const last = toSound.at(-1)?.hit ?? -Infinity;
    if (next.hit - last >= soundGapMs) toSound.push(next);
  }
  /** When the rows take what the fall brings. */
  const dropAt = reducedMotion ? fadeMs : fadeMs + letGoMs;
  const since = clock.now();
  let dropped = false;

  const fadeRemoved = (opacity: number) => {
    for (const [reel, row] of removed) area.reel(reel).fadeSlot(row, opacity);
  };
  const fadeFresh = (opacity: number) => {
    for (const [reel, count] of fresh) {
      for (let row = 0; row < count; row += 1) {
        area.reel(reel).fadeSlot(row, opacity);
      }
    }
  };
  const drop = () => {
    dropped = true;
    for (const reel of reels) area.reel(reel).drop(after[reel]!);
    fadeRemoved(1);
    if (reducedMotion) fadeFresh(0);
  };
  const rest = () => {
    for (const { reel, row } of moves) area.reel(reel).moveSlot(row, 0);
    fadeRemoved(1);
    fadeFresh(1);
  };

  // A winner's clip eases back as it leaves.
  area.stopSymbolClips({ columns: reels });
  const stop = clock.eachFrame((now) => {
    const ms = now - since;
    if (ms < dropAt) {
      fadeRemoved(1 - smooth(ms / fadeMs));
      return;
    }
    if (!dropped) drop();
    if (reducedMotion) {
      fadeFresh(smooth((ms - dropAt) / fadeMs));
      if (ms >= dropAt + fadeMs) finish();
      return;
    }
    const falling = ms - dropAt;
    for (const move of plan) {
      const { reel, row, cells, hit } = move;
      const down =
        falling < hit ? -aboveAt(move, falling) : knockAt(knock, falling - hit);
      area.reel(reel).moveSlot(row, down, row < cells);
    }
    while (toSound[0] && falling >= toSound[0].hit) {
      const { reel, hit } = toSound.shift()!;
      // A hit that no picture showed in time, as in a hidden page, is not heard either.
      if (falling - hit < soundGapMs) sound?.play(reel, landingLevel);
    }
    if (falling >= lastHit + knock.restMs) finish();
  });
  const finish = () => {
    stop();
    rest();
    done();
  };
  return {
    cancel() {
      stop();
      rest();
      done();
    },
  };
}
