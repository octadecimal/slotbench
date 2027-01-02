import {
  createRunning,
  defineModule,
  type Data,
} from "mechanaria-engine-core/contract";
import { clock as clockSystem } from "mechanaria-engine-core/systems/clock";
import { audio as audioSystem } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type ReelFrame,
  type StageElement,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };
import {
  arrivesAfter,
  knockAt,
  knockShapes,
  speedAt,
  wayAt,
  type Knock,
  type KnockShape,
  type SpinMotion,
} from "./motion.ts";
import { soundGapMs, startFall, wonCells } from "./falling.ts";

interface ReelPlan {
  /** Where it stops, in whole cells from where it was at rest. */
  landsAt: number;
  landed: boolean;
}

/** One spin, from its start until every reel is at rest. */
interface Spin {
  readonly since: number;
  readonly motion: SpinMotion;
  readonly knock: Knock;
  /** How strong the faint copy becomes in this spin. 0 with less movement. */
  readonly trail: number;
  /** Whether a frame has shown full speed on every reel. */
  isFull: boolean;
  /** The `spin` triggers that wait for full speed. */
  readonly spins: (() => void)[];
  /** The `stop` triggers that wait for the end. It stops when there is one. */
  readonly stops: (() => void)[];
  /** Where each reel stops, once stopping begins. */
  landing?: ReelPlan[];
  /** The player asked for the reels to stop as soon as they can. */
  isHurried: boolean;
  /** When the stop of a reel was last heard. */
  soundedAt?: number;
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
  const rows = cells?.grid.rows ?? 1;
  const speed = numberSetting("speed", 14) / 1000;
  const speedUpMs = numberSetting("speedUpMs", 120);
  const stagger = numberSetting("stagger", 286);
  const startStagger = numberSetting("startStagger", 0);
  const minSpinMs = numberSetting("minSpinMs", 1049);
  const liftCells = numberSetting("pullDistance", 0.065);
  const liftMs = numberSetting("pullMs", 160);
  const knockSize = numberSetting("bounce", 0.051);
  const knockMs = numberSetting("springMs", 170);
  const shapeSetting = textSetting("knock", "light");
  const knockShape: KnockShape =
    knockShapes.find((shape) => shape === shapeSetting) ?? "light";
  const blurSpeed = numberSetting("blurSpeed", 0) / 1000;
  const edgeFade = numberSetting("edgeFade", 0);
  if (edgeFade > 0) for (const part of parts) part.fadeEdges(edgeFade);
  if (blurSpeed > 0) for (const part of parts) part.prepareBlur();
  const blurFadeMs = 120;
  const trail = numberSetting("trail", 0.32);
  if (trail > 0) for (const part of parts) part.prepareTrail();
  const white = 0xffffff;
  const color = /^#[0-9a-f]{6}$/i.exec(textSetting("rollTint", "#ffffff"));
  const rollTint = color ? Number.parseInt(color[0].slice(1), 16) : white;
  /** The time in which the copy and the color come in, from a reel's start. */
  const comeMs = 200;
  /** The color at a share of its strength: white at 0. */
  const mixed = (share: number) =>
    [16, 8, 0].reduce(
      (color, shift) =>
        color |
        (Math.round(255 + (((rollTint >> shift) & 255) - 255) * share) <<
          shift),
      0,
    );
  /**
   * What a rolling reel looks like `ms` after its start and `since` ms after its hard
   * stop, which is below 0 before it. The copy is gone at the stop, and the color goes
   * while the symbols knock.
   */
  const rollingLook = (copy: number, ms: number, since = -1) => {
    const come = Math.min(1, Math.max(0, (ms - Math.max(0, since)) / comeMs));
    const stays = since < 0 ? 1 : knockMs > 0 ? 1 - since / knockMs : 0;
    const share = rollTint === white ? 0 : come * Math.max(0, stays);
    return {
      ...(since < 0 && copy * come > 0 && { trail: copy * come }),
      ...(share > 0 && { tint: mixed(share) }),
    };
  };
  const blurOf = (velocity: number) =>
    blurSpeed > 0 ? Math.min(1, Math.max(0, velocity / blurSpeed)) : 0;
  const tensionSymbol = textSetting("tensionSymbol", "");
  const tensionCount = numberSetting("tensionCount", 0);
  const tensionFirstMs = numberSetting("tensionFirstMs", 800);
  const tensionNextMs = numberSetting("tensionNextMs", 1200);
  const tensionDarken = numberSetting("tensionDarken", 0.42);
  const darkenFadeMs = 320;
  // The shade is gone when the last reel is at rest, which is when a result starts.
  const lightenMs =
    knockMs > 0 ? Math.min(darkenFadeMs, knockMs) : darkenFadeMs;
  const fadeMs = (target: number): number =>
    target === 0 ? lightenMs : darkenFadeMs;
  const gridField = "shown.grid";
  const listed = (cells?.grid.symbols.size ?? 0) > 0;
  const padding = cells?.grid.stripPadding;
  const padAbove =
    blurSpeed > 0
      ? (padding?.blurAbove ?? padding?.above ?? 1)
      : (padding?.above ?? 1);
  const padBelow =
    blurSpeed > 0
      ? (padding?.blurBelow ?? padding?.below ?? 0)
      : (padding?.below ?? 0);
  // How many rows beyond the opening can be seen in it. A soft edge shows a little
  // of the next one.
  const overhang = Math.max(padAbove - 1, padBelow, edgeFade > 0 ? 1 : 0);
  // The gaps and the first stop are whole cells. A later start already sets a later
  // stop, so it is taken from the gap between two stops.
  const firstCells = Math.max(0, Math.round((minSpinMs - speedUpMs) * speed));
  const gapCells = Math.max(0, Math.round((stagger - startStagger) * speed));
  // The way never quite reaches full speed. After three times its time it has 95%.
  const fullMs =
    Math.max(3 * speedUpMs, liftCells > 0 ? liftMs : 0) +
    Math.max(0, parts.length - 1) * startStagger;
  /**
   * Where a reel that repeats its grid is drawn: always downward from rest, where its
   * repeated rows cover the opening, also while it is above its place.
   */
  const onGrid = (distance: number) => ((distance % rows) + rows) % rows;
  /** Reels that repeat their grid can stop only where it starts over. */
  const stopAt = (cells: number) =>
    listed ? cells : Math.ceil(cells / rows) * rows;

  return createRunning(descriptor, (announce) => {
    let spin: Spin | undefined;
    let snaps = 0;
    let falls: ReturnType<typeof startFall> | undefined;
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
          Math.max(0, (now - darkenSince) / fadeMs(darkenTarget)),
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
      Array.from({ length: rows }, (_, row) => [reel, row]);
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

    /** The time since this reel of this spin started. */
    const reelMs = (mine: Spin, reel: number, now: number) =>
      now - mine.since - reel * startStagger;
    /** The first place where a reel can still stop with nothing seen to change. */
    const soonest = (mine: Spin, reel: number, now: number) =>
      stopAt(
        Math.ceil(
          wayAt(mine.motion, reelMs(mine, reel, now)) + rows + overhang,
        ),
      );
    /** Whether a reel that still rolls could stop sooner than it is going to. */
    const canStopSoon = (mine: Spin, now: number) =>
      !mine.isHurried &&
      (mine.landing ?? []).some(
        (plan, reel) => !plan.landed && soonest(mine, reel, now) < plan.landsAt,
      );
    /** Where the reels are to stop when the stop is planned now. */
    const planAt = (mine: Spin, now: number) => {
      const planned = parts.map((_, reel) => firstCells + reel * gapCells);
      // An answer that comes late moves all stops alike, so the gaps stay.
      const late = Math.max(
        0,
        ...planned.map((cells, reel) => soonest(mine, reel, now) - cells),
      );
      return planned.map((cells) => stopAt(cells + late));
    };
    /**
     * How long until the last reel lands, as planned now. Before the stop is planned, as
     * for an answer that comes now. -1 without a spin.
     */
    const landsIn = () => {
      const mine = spin;
      if (!mine) return -1;
      const now = clock.now();
      const plans =
        mine.landing ??
        planAt(mine, now).map((landsAt) => ({ landsAt, landed: false }));
      return Math.max(
        0,
        ...plans.map(({ landsAt, landed }, reel) =>
          landed
            ? 0
            : arrivesAfter(mine.motion, landsAt) - reelMs(mine, reel, now),
        ),
      );
    };
    /** Reels that have not stopped roll on, as long again as anticipation takes. */
    const holdAfter = (mine: Spin, after: number) => {
      let extraMs = 0;
      let first = true;
      for (const [reel, plan] of (mine.landing ?? []).entries()) {
        if (reel <= after || plan.landed) continue;
        extraMs += first ? tensionFirstMs : tensionNextMs;
        first = false;
        plan.landsAt = stopAt(plan.landsAt + Math.round(extraMs * speed));
      }
    };
    /** Anticipation is over: the reels that go on stop one gap after the other. */
    const releaseAfter = (mine: Spin, after: number, now: number) => {
      let last = mine.landing?.[after]?.landsAt ?? 0;
      for (const [reel, plan] of (mine.landing ?? []).entries()) {
        if (reel <= after || plan.landed) continue;
        const sooner = Math.max(last + gapCells, soonest(mine, reel, now));
        plan.landsAt = Math.min(plan.landsAt, stopAt(sooner));
        last = plan.landsAt;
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
      const { landing, motion, knock } = mine;
      if (!landing) {
        for (const [reel, part] of parts.entries()) {
          const ms = reelMs(mine, reel, now);
          const distance = wayAt(motion, ms);
          const blur = stepBlur(mine, reel, now, blurOf(speedAt(motion, ms)));
          part.place(
            listed ? distance : onGrid(distance),
            listed
              ? {
                  distance,
                  ...(blurSpeed > 0 && { blur }),
                  ...rollingLook(mine.trail, ms),
                }
              : undefined,
          );
        }
        if (now - mine.since < fullMs) return;
        mine.isFull = true;
        settle(mine.spins);
        if (spin !== mine || mine.stops.length === 0) return;
        mine.landing = planAt(mine, now).map((landsAt) => ({
          landsAt,
          landed: false,
        }));
        return;
      }

      for (const [reel, part] of parts.entries()) {
        if (part.isAtRest()) continue;
        const plan = landing[reel];
        if (!plan) continue;
        const ms = reelMs(mine, reel, now);
        // Since the hard stop.
        const since = ms - arrivesAfter(motion, plan.landsAt);
        const arrived = since >= 0;
        const distance = arrived
          ? plan.landsAt + knockAt(knock, since)
          : Math.min(plan.landsAt, wayAt(motion, ms));
        // Without a knock a reel is at rest at once, unless its color has yet to go.
        const atRest =
          arrived &&
          (since >= knock.restMs || (knock.size === 0 && rollTint === white));
        const blur = stepBlur(
          mine,
          reel,
          now,
          arrived ? 0 : blurOf(speedAt(motion, ms)),
        );
        const frame = {
          distance,
          landsAt: plan.landsAt,
          ...(blurSpeed > 0 && { blur }),
          ...(arrived && ({ landed: true } as const)),
          ...rollingLook(mine.trail, ms, since),
        };
        if (atRest && blur <= 1e-4) {
          mine.blur[reel] = 0;
          part.place(
            undefined,
            listed
              ? { ...frame, distance: plan.landsAt, settled: true }
              : undefined,
          );
        } else if (listed) part.place(0, frame);
        // A reel that repeats its grid stops where it starts over.
        else part.place(onGrid(distance));

        if (!plan.landed && arrived) {
          plan.landed = true;
          // Reels that were brought in together are heard as one, also a few ms apart.
          const together =
            mine.isHurried &&
            mine.soundedAt !== undefined &&
            now - mine.soundedAt < soundGapMs;
          if (!together) {
            mine.soundedAt = now;
            stopSound?.play(reel);
          }
          if (moving[reel]) {
            moving[reel] = false;
            publishMoving();
            if (spin !== mine) return;
          }
          if (tensionSymbol !== "" && tensionCount >= 2) {
            mine.tensionHits += countSymbolOnReel(reel, tensionSymbol);
            const hasRemaining = landing.some((p, i) => i > reel && !p.landed);
            // Holding the reels back would undo a stop that was asked for.
            if (
              !mine.isHurried &&
              !mine.tensionActive &&
              !mine.tensionFinished &&
              mine.tensionHits >= tensionCount - 1 &&
              mine.tensionHits < tensionCount &&
              hasRemaining
            ) {
              mine.tensionActive = true;
              holdAfter(mine, reel);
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
              releaseAfter(mine, reel, now);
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
        now - darkenSince >= lightenMs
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
                speed,
                speedUpMs,
                liftCells: reduced ? 0 : liftCells,
                liftMs,
              },
              knock: {
                shape: knockShape,
                size: knockMs > 0 ? knockSize * (reduced ? 0.3 : 1) : 0,
                restMs: knockMs,
              },
              trail: reduced ? 0 : trail,
              isFull: false,
              isHurried: false,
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
        stopSoon() {
          const mine = spin;
          const now = clock.now();
          if (!mine || !canStopSoon(mine, now)) return;
          for (const [reel, plan] of (mine.landing ?? []).entries()) {
            if (plan.landed) continue;
            plan.landsAt = Math.min(plan.landsAt, soonest(mine, reel, now));
          }
          mine.isHurried = true;
        },
        stopAtOnce() {
          putAtRest();
        },
        fall(data: Data) {
          falls?.cancel();
          // Reels that repeat their grid have no cells that could move alone.
          if (!cells || !listed) return;
          const removed = wonCells(
            context.model.read("round.events"),
            Number(context.model.read("round.cursor")),
          );
          if (removed.length === 0) return;
          const reduced = stageSystem.reducedMotion;
          return new Promise<void>((resolve) => {
            let over = false;
            const look = {
              clock,
              area: cells,
              sound: stopSound,
              knock: {
                shape: knockShape,
                size: knockMs > 0 ? knockSize : 0,
                restMs: knockMs,
              },
              reducedMotion: reduced,
            };
            const started = startFall(look, data, removed, () => {
              over = true;
              falls = undefined;
              resolve();
            });
            if (!over) falls = started;
          });
        },
      },
      reads: {
        isSpinning: () => parts.some((part) => !part.isAtRest()),
        movingReels: () => [...moving],
        canStopSoon: () => spin !== undefined && canStopSoon(spin, clock.now()),
        landsIn,
      },
      rest() {
        const mine = spin;
        if (!mine || mine.stops.length > 0) return;
        // No result is coming, so no reel is held back for one.
        mine.tensionFinished = true;
        // A stop that nothing waits for: the reels land on the grid there is.
        mine.stops.push(() => {});
      },
      snap() {
        snaps += 1;
        falls?.cancel();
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
    /** Where it has stopped, while it still knocks. */
    let landedAt: number | undefined;
    const place = (cells: number | undefined, frame?: ReelFrame) => {
      const height = area.grid.opening.height / rows;
      atRest = cells === undefined;
      landedAt = !atRest && frame?.landed ? frame.landsAt : undefined;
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
      prepareBlur: () => part.prepareBlur?.(),
      prepareTrail: () => part.prepareTrail?.(),
      // A knock may be above its place, where the whole cell below it is another.
      stop: () =>
        place(undefined, {
          distance: landedAt ?? Math.floor(distance),
          settled: true,
        }),
    };
  });
}
