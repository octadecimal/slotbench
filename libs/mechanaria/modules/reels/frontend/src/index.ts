import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { clock as clockSystem } from "mechanaria-engine-core/systems/clock";
import { audio as audioSystem } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type ReelFrame,
  type StageElement,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };
import {
  landingAt,
  speedUpMs,
  spinning,
  spinVelocity,
  stopping,
  type SpinMotion,
  type Strip,
} from "./motion.ts";

interface ReelLanding {
  readonly since: number;
  readonly from: number;
  readonly fromDistance: number;
  readonly landsAt: number;
  readonly landsIn: number;
  readonly startVelocity?: number;
  landed: boolean;
}

/** One spin, from its start until every reel is at rest. */
interface Spin {
  readonly since: number;
  readonly motion: SpinMotion;
  readonly bounce: number;
  /** Whether a frame has shown full speed on every reel. */
  isFull: boolean;
  /** The `spin` triggers that wait for full speed. */
  readonly spins: (() => void)[];
  /** The `stop` triggers that wait for the end. It stops when there is one. */
  readonly stops: (() => void)[];
  /** Per-reel landing plans once stopping begins. */
  landing?: ReelLanding[];
  tensionHits: number;
  tensionActive: boolean;
  tensionFinished: boolean;
  readonly blur: number[];
  readonly blurAt: number[];
  readonly callOffFrames: () => void;
}

export const reels = defineModule(descriptor, (context, descriptor) => {
  const clock = context.system(clockSystem);
  const stageSystem = context.system(stage);
  const cells = stageSystem.element(context.references["cells"]);
  const background = stageSystem.element(context.references["background"]);
  const parts = cells ? reelsOf(cells) : [];
  const audio = context.system(audioSystem);
  const spinLoop = audio.sound(context.references["spinLoop"]);
  const stopSound = audio.sound(context.references["stopSound"]);
  const numberSetting = (name: string, fallback: number) => {
    const value = context.settings[name];
    return typeof value === "number" ? value : fallback;
  };
  const textSetting = (name: string, fallback: string) => {
    const value = context.settings[name];
    return typeof value === "string" ? value : fallback;
  };
  const strip: Strip = {
    length: cells?.grid.rows ?? 1,
    speed: numberSetting("speed", 28) / 1000,
  };
  const stagger = numberSetting("stagger", 280);
  const configuredBounce = numberSetting("bounce", 0.12);
  const configuredPullDistance = numberSetting("pullDistance", 0.14);
  const pullMs = numberSetting("pullMs", 150);
  const startStagger = numberSetting("startStagger", 80);
  const minSpinMs = numberSetting("minSpinMs", 1200);
  const springMs = numberSetting("springMs", 320);
  const blurSpeed = numberSetting("blurSpeed", 14) / 1000;
  const edgeFade = numberSetting("edgeFade", 0);
  if (edgeFade > 0) for (const part of parts) part.fadeEdges(edgeFade);
  const blurFadeMs = 120;
  const blurOf = (velocity: number) =>
    blurSpeed > 0 ? Math.min(1, Math.max(0, velocity / blurSpeed)) : 0;
  const tensionSymbol = textSetting("tensionSymbol", "");
  const tensionCount = numberSetting("tensionCount", 0);
  const tensionFirstMs = numberSetting("tensionFirstMs", 800);
  const tensionNextMs = numberSetting("tensionNextMs", 1200);
  const tensionDarken = numberSetting("tensionDarken", 0.42);
  const darkenFadeMs = 320;
  const gridField = "shown.grid";
  const listed = (cells?.grid.symbols.size ?? 0) > 0;
  const travel = { ...strip, length: Infinity };
  const padding = cells?.grid.stripPadding;
  const padAbove =
    blurSpeed > 0
      ? (padding?.blurAbove ?? padding?.above ?? 1)
      : (padding?.above ?? 1);
  const padBelow =
    blurSpeed > 0
      ? (padding?.blurBelow ?? padding?.below ?? 0)
      : (padding?.below ?? 0);
  const overhang = Math.max(padAbove - 1, padBelow);

  return createRunning(descriptor, (announce) => {
    let spin: Spin | undefined;
    let snaps = 0;
    let darkenCurrent = 0;
    let darkenFrom = 0;
    let darkenTarget = 0;
    let darkenSince = 0;
    let stopDarkenFrames: (() => void) | undefined;
    const applyDarken = (value: number) => {
      darkenCurrent = value;
      background?.shade?.(1 - value);
    };
    const easeDarkenTo = (target: number) => {
      if (!background?.shade || tensionDarken <= 0) {
        stopDarkenFrames?.();
        stopDarkenFrames = undefined;
        applyDarken(0);
        return;
      }
      if (
        darkenTarget === target &&
        (stopDarkenFrames !== undefined || darkenCurrent === target)
      ) {
        return;
      }
      darkenFrom = darkenCurrent;
      darkenTarget = target;
      darkenSince = clock.now();
      if (darkenFrom === darkenTarget) {
        stopDarkenFrames?.();
        stopDarkenFrames = undefined;
        applyDarken(darkenTarget);
        return;
      }
      stopDarkenFrames ??= clock.eachFrame((now) => {
        const share = Math.min(
          1,
          Math.max(0, (now - darkenSince) / darkenFadeMs),
        );
        const eased = share * share * (3 - 2 * share);
        applyDarken(darkenFrom + (darkenTarget - darkenFrom) * eased);
        if (share >= 1) {
          stopDarkenFrames?.();
          stopDarkenFrames = undefined;
        }
      });
    };
    const resetDarken = () => {
      stopDarkenFrames?.();
      stopDarkenFrames = undefined;
      darkenTarget = 0;
      darkenFrom = 0;
      applyDarken(0);
    };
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

    const countSymbolOnReel = (reel: number, targetSymbol: string): number => {
      if (!targetSymbol) return 0;
      const grid = context.model.read(gridField);
      if (!Array.isArray(grid)) return 0;
      const column = grid[reel] as unknown;
      if (!Array.isArray(column)) return 0;
      let count = 0;
      for (const cell of column) {
        if (cell === targetSymbol) count += 1;
      }
      return count;
    };

    const reanchorRemaining = (
      mine: Spin,
      afterReel: number,
      now: number,
      targetLandTimes: (reel: number) => number,
      decelerate: boolean,
    ) => {
      const landing = mine.landing;
      if (!landing) return;
      for (let j = afterReel + 1; j < parts.length; j += 1) {
        const oldPlan = landing[j];
        if (!oldPlan || oldPlan.landed) continue;
        const elapsed = now - oldPlan.since;
        let curDist: number;
        let curVel = strip.speed;
        if (listed) {
          const state = landingAt(
            {
              fromDistance: oldPlan.fromDistance,
              landsAt: oldPlan.landsAt,
              landsIn: oldPlan.landsIn,
              ...(oldPlan.startVelocity !== undefined && {
                startVelocity: oldPlan.startVelocity,
              }),
              bounce: mine.bounce,
              bounceMs: springMs,
            },
            elapsed,
          );
          curDist = state.distance ?? oldPlan.landsAt;
          curVel = Math.max(0.001, state.velocity);
        } else {
          curDist =
            stopping(
              strip,
              {
                from: oldPlan.from,
                landsIn: oldPlan.landsIn,
                bounce: mine.bounce,
                bounceMs: springMs,
              },
              elapsed,
            ) ?? 0;
        }
        const newLandsIn = Math.max(
          strip.length / strip.speed,
          targetLandTimes(j) - now,
        );
        const endVel = decelerate ? 0.25 * strip.speed : curVel;
        const newLandsAt = listed
          ? Math.max(
              Math.ceil(curDist + strip.length + overhang),
              Math.ceil(curDist + 0.55 * curVel * newLandsIn),
              Math.round(curDist + 0.5 * (curVel + endVel) * newLandsIn),
            )
          : 0;
        landing[j] = {
          since: now,
          from: ((curDist % strip.length) + strip.length) % strip.length,
          fromDistance: curDist,
          landsAt: newLandsAt,
          landsIn: newLandsIn,
          startVelocity: curVel,
          landed: false,
        };
      }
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

    const stepBlur = (
      mine: Spin,
      reel: number,
      now: number,
      targetBlur: number,
    ) => {
      const prev = mine.blur[reel] ?? 0;
      const prevAt = mine.blurAt[reel] ?? now;
      const dt = Math.max(0, now - prevAt);
      const next = Math.min(1, Math.max(targetBlur, prev - dt / blurFadeMs));
      mine.blur[reel] = next;
      mine.blurAt[reel] = now;
      return next;
    };

    const onFrame = (now: number) => {
      const mine = spin;
      if (!mine) return;
      const { since, landing, motion, bounce } = mine;
      if (!landing) {
        const ms = now - since;
        for (const [reel, part] of parts.entries()) {
          const from = spinning(strip, ms, motion, reel);
          const distance = listed ? spinning(travel, ms, motion, reel) : from;
          const blur = stepBlur(
            mine,
            reel,
            now,
            blurOf(spinVelocity(strip.speed, ms, motion, reel)),
          );
          const frame = listed ? { distance, blur } : undefined;
          part.place(from, frame);
        }
        const lastPullMs =
          (motion.pullDistance ?? 0) > 0 && (motion.pullMs ?? 0) > 0
            ? (motion.pullMs ?? 0)
            : 0;
        const allFullMs =
          Math.max(0, parts.length - 1) * (motion.startStagger ?? 0) +
          lastPullMs +
          speedUpMs;
        if (ms < allFullMs) return;
        mine.isFull = true;
        settle(mine.spins);
        if (mine.stops.length > 0) {
          mine.landing = parts.map((_, reel) => {
            const from = spinning(strip, ms, motion, reel);
            const fromDistance = listed
              ? spinning(travel, ms, motion, reel)
              : from;
            const targetLandAt = Math.max(
              now + strip.length / strip.speed + reel * stagger,
              since + minSpinMs + reel * stagger,
            );
            const landsIn = targetLandAt - now;
            const landsAt = listed
              ? Math.max(
                  Math.ceil(fromDistance + strip.length + overhang),
                  Math.round(fromDistance + strip.speed * landsIn),
                )
              : 0;
            const startVelocity = spinVelocity(strip.speed, ms, motion, reel);
            return {
              since: now,
              from,
              fromDistance,
              landsAt,
              landsIn,
              ...(startVelocity < strip.speed - 1e-6 && { startVelocity }),
              landed: false,
            };
          });
        }
        return;
      }

      const waitLandForRest = springMs === 0 && bounce > 0;
      for (const [reel, part] of parts.entries()) {
        if (part.isAtRest()) continue;
        const plan = landing[reel];
        if (!plan) continue;
        const ms = now - plan.since;
        if (listed) {
          const { distance, velocity } = landingAt(
            {
              fromDistance: plan.fromDistance,
              landsAt: plan.landsAt,
              landsIn: plan.landsIn,
              ...(plan.startVelocity !== undefined && {
                startVelocity: plan.startVelocity,
              }),
              bounce,
              bounceMs: springMs,
            },
            ms,
          );
          const targetBlur = ms < plan.landsIn ? blurOf(velocity) : 0;
          const blur = stepBlur(mine, reel, now, targetBlur);
          const landed = ms < plan.landsIn ? {} : ({ landed: true } as const);
          if (distance === undefined) {
            if (blur > 1e-4) {
              part.place(0, {
                distance: plan.landsAt,
                landsAt: plan.landsAt,
                blur,
                ...landed,
              });
            } else {
              mine.blur[reel] = 0;
              part.place(undefined, {
                distance: plan.landsAt,
                landsAt: plan.landsAt,
                settled: true,
                blur: 0,
              });
            }
          } else {
            part.place(0, {
              distance,
              landsAt: plan.landsAt,
              blur,
              ...landed,
            });
          }
        } else {
          const offset = stopping(
            strip,
            {
              from: plan.from,
              landsIn: plan.landsIn,
              bounce,
              bounceMs: springMs,
            },
            ms,
          );
          part.place(offset);
        }

        const reachedLand = waitLandForRest
          ? part.isAtRest()
          : ms >= plan.landsIn;
        if (!plan.landed && reachedLand) {
          plan.landed = true;
          stopSound?.play();
          if (moving[reel]) {
            moving[reel] = false;
            publishMoving();
            if (spin !== mine) return;
          }
          if (tensionSymbol !== "" && tensionCount >= 2) {
            mine.tensionHits += countSymbolOnReel(reel, tensionSymbol);
            const hasRemaining = landing.some((p, i) => i > reel && !p.landed);
            if (
              !mine.tensionActive &&
              !mine.tensionFinished &&
              mine.tensionHits >= tensionCount - 1 &&
              mine.tensionHits < tensionCount &&
              hasRemaining
            ) {
              mine.tensionActive = true;
              let extraCum = 0;
              const extras = new Map<number, number>();
              for (let j = reel + 1, k = 0; j < parts.length; j += 1) {
                if (landing[j]?.landed) continue;
                extraCum += k === 0 ? tensionFirstMs : tensionNextMs;
                extras.set(j, extraCum);
                k += 1;
              }
              reanchorRemaining(
                mine,
                reel,
                now,
                (j) => {
                  const p = landing[j]!;
                  return p.since + p.landsIn + (extras.get(j) ?? 0);
                },
                true,
              );
              if (!stageSystem.reducedMotion && tensionDarken > 0) {
                easeDarkenTo(tensionDarken);
              }
              announce("tensionStarted", {});
              if (spin !== mine) return;
            } else if (
              mine.tensionActive &&
              (mine.tensionHits >= tensionCount || !hasRemaining)
            ) {
              mine.tensionActive = false;
              mine.tensionFinished = true;
              if (hasRemaining) {
                reanchorRemaining(
                  mine,
                  reel,
                  now,
                  (j) =>
                    now +
                    Math.max(strip.length / strip.speed, (j - reel) * stagger),
                  false,
                );
              }
              easeDarkenTo(0);
              announce("tensionEnded", {});
              if (spin !== mine) return;
            }
          }
          announce("reelLanded", { reel, positions: positionsOf(reel) });
          if (spin !== mine) return;
        }

        if (!part.isAtRest()) continue;
        announce("reelStopped", { reel, positions: positionsOf(reel) });
        // Whoever heard it may have ended this spin.
        if (spin !== mine) return;
      }
      if (parts.some((part) => !part.isAtRest())) return;
      if (mine.tensionActive) {
        mine.tensionActive = false;
        mine.tensionFinished = true;
        easeDarkenTo(0);
        announce("tensionEnded", {});
        if (spin !== mine) return;
      }
      if (
        !mine.tensionActive &&
        darkenTarget === 0 &&
        stopDarkenFrames !== undefined &&
        now - darkenSince >= darkenFadeMs
      ) {
        stopDarkenFrames();
        stopDarkenFrames = undefined;
        applyDarken(0);
      }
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
        if (ended?.tensionActive) {
          ended.tensionActive = false;
          ended.tensionFinished = true;
          easeDarkenTo(0);
          announce("tensionEnded", {});
          if (snaps !== before) return false;
        }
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
          const reduced = stageSystem.reducedMotion;
          // The first frame moves them. Until then they are at rest, as is seen.
          const startedAt = clock.now();
          const mine =
            spin ??
            (spin = {
              since: startedAt,
              motion: {
                pullDistance: reduced ? 0 : configuredPullDistance,
                pullMs,
                startStagger,
              },
              bounce: reduced ? 0 : configuredBounce,
              isFull: false,
              spins: [],
              stops: [],
              tensionHits: 0,
              tensionActive: false,
              tensionFinished: false,
              blur: parts.map(() => 0),
              blurAt: parts.map(() => startedAt),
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
        const ended = end();
        resetDarken();
        stopSound?.stop();
        moving.fill(false);
        for (const part of parts) part.place(undefined);
        if (ended?.tensionActive) {
          ended.tensionActive = false;
          ended.tensionFinished = true;
          announce("tensionEnded", {});
        }
      },
    };
  });
});

/** The reels of an area, each placed by how many cells it is below rest. */
function reelsOf(area: StageElement) {
  const { cells, rows, symbols } = area.grid;
  return cells.map((_, column) => {
    const part = area.reel(column);
    let atRest = true;
    let distance = 0;
    const place = (cells: number | undefined, frame?: ReelFrame) => {
      const height = area.grid.opening.height / rows;
      atRest = cells === undefined;
      if (symbols.size === 0) part.move(0, (cells ?? 0) * height);
      else if (atRest) {
        part.roll(0, frame);
        distance = 0;
      } else if (frame) {
        distance = frame.distance;
        part.roll((distance - Math.floor(distance)) * height, frame);
      }
    };
    return {
      fadeEdges: (zone: number) => part.fadeEdges?.(zone),
      isAtRest: () => atRest,
      /** Undefined puts it at rest. */
      place,
      stop: () =>
        place(undefined, { distance: Math.floor(distance), settled: true }),
    };
  });
}
