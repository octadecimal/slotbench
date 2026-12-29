import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { clock as clockSystem } from "mechanaria-engine-core/systems/clock";
import { audio as audioSystem } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type ReelFrame,
  type StageElement,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };
import { speedUpMs, spinning, stopping, type Strip } from "./motion.ts";

/** One spin, from its start until every reel is at rest. */
interface Spin {
  readonly since: number;
  /** Whether a frame has shown full speed. */
  isFull: boolean;
  /** The `spin` triggers that wait for full speed. */
  readonly spins: (() => void)[];
  /** The `stop` triggers that wait for the end. It stops when there is one. */
  readonly stops: (() => void)[];
  /** Where the reels were when they began to stop, and when that was. */
  landing?: {
    readonly from: number;
    readonly distance: number;
    readonly since: number;
  };
  readonly callOffFrames: () => void;
}

export const reels = defineModule(descriptor, (context, descriptor) => {
  const clock = context.system(clockSystem);
  const cells = context.system(stage).element(context.references["cells"]);
  const parts = cells ? reelsOf(cells) : [];
  const audio = context.system(audioSystem);
  const spinLoop = audio.sound(context.references["spinLoop"]);
  const stopSound = audio.sound(context.references["stopSound"]);
  const setting = (name: string) => context.settings[name] as number;
  const strip: Strip = {
    length: cells?.grid.rows ?? 1,
    speed: setting("speed") / 1000,
  };
  const stagger = setting("stagger");
  const bounce = setting("bounce");
  const listed = (cells?.grid.symbols.size ?? 0) > 0;
  const travel = { ...strip, length: Infinity };
  const padding = cells?.grid.stripPadding;
  const overhang = Math.max((padding?.above ?? 1) - 1, padding?.below ?? 0);

  return createRunning(descriptor, (announce) => {
    let spin: Spin | undefined;
    let snaps = 0;
    const moving = parts.map(() => false);
    const positionsOf = (reel: number) =>
      Array.from({ length: strip.length }, (_, row) => [reel, row]);
    const publishMoving = () =>
      announce("movingChanged", { reels: [...moving] });
    const setAllMoving = (value: boolean) => {
      if (moving.every((item) => item === value)) return;
      moving.fill(value);
      publishMoving();
    };

    /** Asks for no more frames. Returns the spin that was going on. */
    const end = () => {
      const ended = spin;
      spin = undefined;
      ended?.callOffFrames();
      spinLoop?.stop();
      return ended;
    };
    const settle = (waiting: (() => void)[]) => {
      for (const done of waiting.splice(0)) done();
    };

    const onFrame = (now: number) => {
      const mine = spin;
      if (!mine) return;
      const { since, landing } = mine;
      if (!landing) {
        const ms = now - since;
        const from = spinning(strip, ms);
        const distance = listed ? spinning(travel, ms) : from;
        const frame = listed ? { distance } : undefined;
        for (const part of parts) part.place(from, frame);
        if (ms < speedUpMs) return;
        mine.isFull = true;
        settle(mine.spins);
        if (mine.stops.length > 0)
          mine.landing = { from, distance, since: now };
        return;
      }
      for (const [reel, part] of parts.entries()) {
        if (part.isAtRest()) continue;
        const landsIn = strip.length / strip.speed + reel * stagger;
        const { from, distance } = landing;
        const ms = now - landing.since;
        const offset = stopping(strip, { from, landsIn, bounce }, ms);
        if (listed) {
          // Leave enough room for the whole result to enter from above the mask.
          const landsAt = Math.max(
            Math.ceil(distance + strip.length + overhang),
            Math.round(distance + strip.speed * landsIn),
          );
          if (offset === undefined) {
            part.place(undefined, {
              distance: landsAt,
              landsAt,
              settled: true,
            });
          } else {
            const traveled =
              ms < landsIn
                ? distance + ((landsAt - distance) * ms) / landsIn
                : landsAt + offset;
            part.place(offset, { distance: traveled, landsAt });
          }
        } else part.place(offset);
        if (!part.isAtRest()) continue;
        stopSound?.play();
        if (moving[reel]) {
          moving[reel] = false;
          publishMoving();
          if (spin !== mine) return;
        }
        announce("reelStopped", { reel, positions: positionsOf(reel) });
        // Whoever heard it may have ended this spin.
        if (spin !== mine) return;
      }
      if (parts.some((part) => !part.isAtRest())) return;
      end();
      settle(mine.stops);
    };

    /**
     * Settles every trigger that waits, also when a listener fails. Returns false when a
     * snap came in between.
     */
    const putAtRest = () => {
      const before = snaps;
      const ended = end();
      stopSound?.stop();
      const movingParts = [...parts.entries()].filter(
        ([, part]) => !part.isAtRest(),
      );
      for (const [, part] of movingParts) part.stop();
      try {
        if (moving.some(Boolean)) {
          moving.fill(false);
          publishMoving();
          if (snaps !== before) return false;
        }
        for (const [reel] of movingParts) {
          announce("reelStopped", { reel, positions: positionsOf(reel) });
          if (snaps !== before) return false;
        }
        return true;
      } finally {
        if (snaps === before) {
          // The spins first, so that `stopped` is the last event.
          settle(ended?.spins ?? []);
          settle(ended?.stops ?? []);
        }
      }
    };

    // These are not async functions. What each settles is then announced in the order
    // in which it was settled, and before the next frame.
    return {
      triggers: {
        spin() {
          if (spin && spin.stops.length > 0 && !putAtRest()) return;
          const before = snaps;
          spinLoop?.play();
          const started = !spin;
          // The first frame moves them. Until then they are at rest, as is seen.
          const mine =
            spin ??
            (spin = {
              since: clock.now(),
              isFull: false,
              spins: [],
              stops: [],
              callOffFrames: clock.eachFrame(onFrame),
            });
          if (started && parts.length > 0) {
            setAllMoving(true);
            if (snaps !== before || spin !== mine) return;
          }
          const { isFull, spins } = mine;
          if (isFull) return;
          return new Promise<void>((resolve) => void spins.push(resolve));
        },
        stop() {
          const stops = spin?.stops;
          if (!stops) return;
          return new Promise<void>((resolve) => void stops.push(resolve));
        },
        stopAtOnce() {
          putAtRest();
        },
      },
      reads: {
        isSpinning: () => parts.some((part) => !part.isAtRest()),
        movingReels: () => [...moving],
      },
      snap() {
        snaps += 1;
        end();
        stopSound?.stop();
        moving.fill(false);
        for (const part of parts) part.place(undefined);
      },
    };
  });
});

/** The reels of an area, each placed by how many cells it is below rest. */
function reelsOf(area: StageElement) {
  const { cells, opening, rows, symbols } = area.grid;
  const height = opening.height / rows;
  return cells.map((_, column) => {
    const part = area.reel(column);
    let atRest = true;
    let distance = 0;
    const place = (cells: number | undefined, frame?: ReelFrame) => {
      atRest = cells === undefined;
      if (symbols.size === 0) part.move(0, (cells ?? 0) * height);
      else if (atRest) {
        part.roll(0, frame);
        distance = 0;
      } else if (frame) {
        distance = frame.distance;
        part.roll((distance % 1) * height, frame);
      }
    };
    return {
      isAtRest: () => atRest,
      /** Undefined puts it at rest. */
      place,
      stop: () =>
        place(undefined, { distance: Math.floor(distance), settled: true }),
    };
  });
}
