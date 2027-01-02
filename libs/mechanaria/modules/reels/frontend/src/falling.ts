// A fall on screen: the winners leave, and what stays and what is new drop into their
// cells. It moves the symbols of single cells, while the reels themselves stand.
import type { Data, Json } from "mechanaria-engine-core/contract";
import type { Clock } from "mechanaria-engine-core/systems/clock";
import type { Sound } from "mechanaria-engine-core/systems/frontend/audio";
import type { StageElement } from "mechanaria-engine-core/systems/frontend/stage";
import type { RecordedRound } from "mechanaria-engine-core/wire";
import {
  aboveAt,
  fallMoves,
  fallPlan,
  letGoMs,
  type Kind,
  type Move,
} from "./fall.ts";
import { knockAt, materialKnock, type Knock } from "./motion.ts";

/** In which the winners fade out. With less movement, every cell that changes. */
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
  const { materials } = area.grid;
  const gameKind: Kind = knock.shape === "spring" ? "light" : knock.shape;
  const materialOf = (symbol: string | null) =>
    symbol === null ? undefined : materials?.get(symbol);
  const moves = fallMoves(
    before,
    after,
    removed,
    (symbol) => materialOf(symbol) ?? gameKind,
  );
  /** A symbol that names its material knocks as that, each other one as the game says. */
  const knockOf = ({ reel, row }: Move) => {
    const material = materialOf(after[reel]![row]!);
    return material
      ? materialKnock(material, knock.restMs, knock.size > 0 ? 1 : 0)
      : knock;
  };
  const reels = [...new Set(moves.map(({ reel }) => reel))];
  const plan = reducedMotion ? [] : fallPlan(moves);
  const lastHit = Math.max(0, ...plan.map(({ hit }) => hit));
  /**
   * Each reel's first hit, the earliest first. A sound belongs to its hit, so it is
   * never played later: a reel whose turn comes too soon stays silent.
   */
  const toSound = reels
    .map((reel) => ({
      reel,
      hit: Math.min(
        ...plan.filter((move) => move.reel === reel).map(({ hit }) => hit),
      ),
    }))
    .sort((a, b) => a.hit - b.hit);
  let soundedAt = -Infinity;
  /** When the rows take what the fall brings. */
  const dropAt = reducedMotion ? fadeMs : fadeMs + letGoMs;
  const since = clock.now();
  let dropped = false;

  /**
   * The winners leave. With less movement nothing moves, so every cell that changes
   * leaves with them and comes back with what it now holds.
   */
  const leaving: readonly Cell[] = reducedMotion
    ? moves.map(({ reel, row }) => [reel, row])
    : removed;
  const fade = (opacity: number) => {
    for (const [reel, row] of leaving) area.reel(reel).fadeSlot(row, opacity);
  };
  const drop = () => {
    dropped = true;
    for (const reel of reels) area.reel(reel).drop(after[reel]!);
    if (!reducedMotion) fade(1);
  };
  const rest = () => {
    for (const { reel, row } of moves) area.reel(reel).moveSlot(row, 0);
    fade(1);
  };

  // A winner's clip eases back as it leaves.
  area.stopSymbolClips({ columns: reels });
  const stop = clock.eachFrame((now) => {
    const ms = now - since;
    if (ms < dropAt) {
      fade(1 - smooth(ms / fadeMs));
      return;
    }
    if (!dropped) drop();
    if (reducedMotion) {
      fade(smooth((ms - dropAt) / fadeMs));
      if (ms >= dropAt + fadeMs) finish();
      return;
    }
    const falling = ms - dropAt;
    for (const move of plan) {
      const { reel, row, cells, hit } = move;
      const down =
        falling < hit
          ? -aboveAt(move, falling)
          : knockAt(knockOf(move), falling - hit);
      // Only on its way in. Its knock keeps what hangs over the opening, as at rest.
      area.reel(reel).moveSlot(row, down, falling < hit && row < cells);
    }
    while (toSound[0] && falling >= toSound[0].hit) {
      const { reel, hit } = toSound.shift()!;
      // A hit that no picture showed in time, as in a hidden page, is not heard either.
      // The gap is between sounds as they play, which a late picture moves.
      if (falling - hit < soundGapMs && falling - soundedAt >= soundGapMs) {
        soundedAt = falling;
        sound?.play(reel, landingLevel);
      }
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
