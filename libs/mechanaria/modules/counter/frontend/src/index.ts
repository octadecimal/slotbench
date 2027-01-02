import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { atLeastMultiple } from "mechanaria-engine-core/engine";
import { formatMoney } from "mechanaria-engine-core/money";
import { clock } from "mechanaria-engine-core/systems/clock";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import {
  stage,
  type Box,
  type StagePart,
  type TextRoom,
} from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };

// As the value of a label looks, because the two stand side by side.
const look = { size: 34, color: "#ffffff" };
/** What a long amount leaves free at each side of its element. */
const margin = 12;
const riseShare = 0.75;
const growMs = 200;
const beatAmplitude = 0.04;
const beatPeriodMs = 280;
const leaveFadeMs = 300;

interface Count {
  /** Stops it where it is, and never says that it finished. */
  readonly stop: () => void;
  readonly end: () => void;
}

const easeOut = (u: number) => 1 - (1 - u) * (1 - u);
const smooth = (u: number) => u * u * (3 - 2 * u);

export const counter = defineModule(descriptor, (context, descriptor) => {
  const { model, references, settings } = context;
  const amount = settings["amount"] as string;
  const smallTime = settings["countUpTime"] as number;
  const mediumTime = settings["mediumTime"] as number;
  const bigTime = settings["bigTime"] as number;
  const mediumLimit = settings["mediumLimit"] as number;
  const bigLimit = settings["bigLimit"] as number;
  const configuredStrength = settings["strength"] as number;

  const timer = context.system(clock);
  const tick = context.system(audio).sound(references["tick"]);
  const winSound = context.system(audio).sound(references["winSound"]);
  const bigWinSound = context.system(audio).sound(references["bigWinSound"]);
  const stageSystem = context.system(stage);
  const root = stageSystem.element(references["root"]);
  const value = stageSystem.element(references["value"]);
  const text = value?.attachText({
    ...look,
    digits: true,
    within: (rest) => ({
      ...rest,
      x: rest.x + margin,
      width: rest.width - 2 * margin,
    }),
  });

  let shown = 0n;
  let counting: Count | undefined;
  let countSeq = 0;
  let fadeOnSoftReset = false;
  let fading: (() => void) | undefined;
  let fadingAmount: bigint | undefined;
  let replayed:
    { readonly amount: bigint; readonly strength: number } | undefined;
  let activeAmount: bigint | undefined;
  let activeStrength = 0;
  let scaledLayout: (() => void) | undefined;

  model.read("settled.celebrates");

  const celebrates = () => model.read("settled.celebrates") === true;

  const strengthForRound = () =>
    stageSystem.reducedMotion ? 0 : configuredStrength;

  const sizeForRound = (): "small" | "medium" | "big" => {
    if (!celebrates()) return "small";
    const multiple = model.read("settled.winMultiple");
    if (atLeastMultiple(multiple, bigLimit)) return "big";
    if (atLeastMultiple(multiple, mediumLimit)) return "medium";
    return "small";
  };

  const durationForRound = (): number => {
    if (!celebrates()) return 0;
    const size = sizeForRound();
    if (size === "big") return bigTime;
    if (size === "medium") return mediumTime;
    return smallTime;
  };

  const targetScaleForRound = (strength: number): number => {
    const size = sizeForRound();
    const extra = size === "big" ? 0.24 : size === "medium" ? 0.14 : 0;
    return 1 + extra * strength;
  };

  const formatAmount = (value: bigint) => {
    const session = {
      currency: model.read("session.currency") as string,
      language: model.read("session.language") as string,
    };
    return value === 0n ? "" : formatMoney(String(value), session);
  };

  /** Whether this round has had the sound of its win, which it has once at most. */
  let sounded = false;
  /**
   * Whether the amount to see is one of this round. The amount of the round before can
   * still stand when this one is already known to celebrate.
   */
  let ofThisRound = false;
  /** Only with an amount to see, and never for a round that pays its bet or less. */
  const soundWin = () => {
    if (sounded || !ofThisRound || !celebrates()) return;
    sounded = true;
    const big = sizeForRound() === "big";
    ((big ? bigWinSound : undefined) ?? winSound)?.play();
  };

  /** Nothing of the round before is heard, and the next one has its sound to come. */
  const forgetSounds = () => {
    sounded = false;
    ofThisRound = false;
    winSound?.stop();
    bigWinSound?.stop();
  };

  const write = (next: bigint) => {
    shown = next;
    text?.fade?.(1);
    text?.write(formatAmount(next));
  };
  const show = (next: bigint) => {
    write(next);
    ofThisRound = next > 0n;
    soundWin();
  };
  const showModel = () => show(BigInt(model.read(amount) as string));

  const stopFade = (clear = true) => {
    if (!fading) return;
    fading();
    fading = undefined;
    fadingAmount = undefined;
    text?.fade?.(1);
    if (clear) {
      keepScaled(0n);
      text?.write("");
    }
  };

  const startFade = (from: bigint) => {
    stopFade(false);
    fadingAmount = from;
    shown = 0n;
    ofThisRound = false;
    fadeOnSoftReset = false;
    const start = timer.now();
    text?.write(formatAmount(from));
    text?.fade?.(1);
    fading = timer.eachFrame((at) => {
      const share = Math.min(1, Math.max(0, (at - start) / leaveFadeMs));
      if (share >= 1) {
        stopFade(true);
        return;
      }
      text?.fade?.(1 - smooth(share));
    });
  };

  /** Transforms a box from `part`'s local coordinates into `value`'s local coordinates. */
  const intoValue = (part: StagePart, box: Box): Box => {
    if (
      !value ||
      part.scene.width <= 0 ||
      part.scene.height <= 0 ||
      value.scene.width <= 0 ||
      value.scene.height <= 0
    ) {
      return box;
    }
    const sx = value.scene.width / part.scene.width;
    const sy = value.scene.height / part.scene.height;
    return {
      x: value.scene.x + (box.x - part.scene.x) * sx,
      y: value.scene.y + (box.y - part.scene.y) * sy,
      width: box.width * sx,
      height: box.height * sy,
    };
  };

  const roomFor = (): TextRoom | undefined => {
    if (!root || !value) return undefined;
    const plate = root.part?.("plate");
    const label = root.part?.("label");
    // In a made game, `plate` holds both label and value; in Pocket Lines, `value` itself
    // is the plate and `label` stands above it; in stand-in tests, `root` may be the panel.
    const panel = plate
      ? intoValue(plate, plate.rest)
      : label
        ? value.rest
        : intoValue(root, root.rest);
    const inset = plate || label ? 2 : 0;
    const cx = value.rest.x + value.rest.width / 2;
    const cy = value.rest.y + value.rest.height / 2;
    const roomLeft = cx - (panel.x + inset);
    const roomRight = panel.x + panel.width - inset - cx;
    const width = Math.max(1, 2 * Math.min(roomLeft, roomRight));
    let topLimit = panel.y + inset;
    if (label) {
      const labelBox = intoValue(label, label.rest);
      const labelCenter = labelBox.y + labelBox.height / 2;
      if (labelCenter < cy) {
        topLimit = Math.max(topLimit, labelBox.y + labelBox.height * 0.85);
      }
    }
    const above = Math.max(1, cy - topLimit);
    const below = Math.max(1, panel.y + panel.height - inset - cy);
    return { width, above, below };
  };

  const scaleLimitsFor = (finalValue: bigint, strength: number) => {
    const maxFactor = text
      ? text.maxScale(formatAmount(finalValue), roomFor())
      : 1;
    const rawTarget = targetScaleForRound(strength);
    const rawBeat = beatAmplitude * strength;
    const targetScale = Math.min(rawTarget, maxFactor);
    const maxBeat =
      targetScale > 0 ? Math.max(0, maxFactor / targetScale - 1) : 0;
    return { targetScale, beatCap: Math.min(rawBeat, maxBeat) };
  };

  const keepScaled = (to: bigint, strength = strengthForRound()) => {
    scaledLayout?.();
    scaledLayout = undefined;
    activeAmount = to > 0n ? to : undefined;
    activeStrength = strength;
    if (activeAmount === undefined) {
      text?.scale(1);
      return;
    }
    const refit = () => {
      if (activeAmount !== undefined && !counting) {
        text?.scale(scaleLimitsFor(activeAmount, activeStrength).targetScale);
      }
    };
    refit();
    scaledLayout = value?.onLayout(refit);
  };

  const count = (from: bigint, to: bigint, duration: number) =>
    new Promise<void>((resolve) => {
      const start = timer.now();
      const riseMs = duration * riseShare;
      const strength = strengthForRound();
      let { targetScale, beatCap } = scaleLimitsFor(to, strength);
      const leaveLayout = value?.onLayout(() => {
        ({ targetScale, beatCap } = scaleLimitsFor(to, strength));
        text?.scale(targetScale);
      });
      const R = BigInt(Math.max(1, Math.round(riseMs * 1000)));
      const R3 = R * R * R;
      let ticking = true;

      const stopTick = () => {
        if (!ticking) return;
        ticking = false;
        tick?.stop();
      };
      let cancelWait: (() => void) | undefined;
      const stop = () => {
        leaveLayout?.();
        cancelWait?.();
        cancelWait = undefined;
        stopTick();
        counting = undefined;
      };
      const end = () => {
        stop();
        text?.scale(targetScale);
        resolve();
      };
      cancelWait = timer.eachFrame((at) => {
        const passed = at - start;
        if (passed >= duration) {
          end();
          show(to);
          return;
        }
        const growShare =
          strength === 0
            ? 1
            : easeOut(
                Math.min(1, passed / Math.min(growMs, Math.max(1, riseMs))),
              );
        const baseScale = 1 + (targetScale - 1) * growShare;

        if (passed >= riseMs) {
          stopTick();
          show(to);
          text?.scale(baseScale);
          // Once both the rise and the grow ease have finished, nothing moves until duration ends.
          if (growShare >= 1) {
            cancelWait?.();
            cancelWait = timer.after(Math.max(0, duration - passed), () => {
              end();
              show(to);
            });
          }
          return;
        }

        // Whole numbers only with cubic ease-out, so no amount is ever rounded up.
        const P = BigInt(Math.max(0, Math.floor(passed * 1000)));
        const rem = R - P;
        const factor = R3 - rem * rem * rem;
        show(from + ((to - from) * factor) / R3);

        const beatFade = Math.min(1, (riseMs - passed) / Math.min(100, riseMs));
        const beat =
          1 +
          beatCap *
            beatFade *
            Math.max(0, Math.sin((passed / beatPeriodMs) * Math.PI * 2));
        text?.scale(baseScale * beat);
      });
      counting = { stop, end };
      tick?.play();
    });

  const prepareDigits = () => {
    const currency = model.read("session.currency") as string;
    const language = model.read("session.language") as string;
    if (currency === "" || language === "") return;
    text?.prepare?.(
      formatMoney("123456789000", { currency, language }),
      language,
    );
  };

  prepareDigits();
  showModel();
  // Another round can come without the wait for an answer. This subscription is the
  // first, so that it is told before anything of that round can sound.
  model.subscribe(["round.events"], forgetSounds);
  model.subscribe([amount], () => {
    if (counting) return;
    const next = BigInt(model.read(amount) as string);
    if (next === 0n && shown > 0n && fadeOnSoftReset) {
      startFade(shown);
      return;
    }
    if (next === 0n && fading) return;
    if (next === shown && !fading) return;
    stopFade(false);
    fadeOnSoftReset = false;
    show(next);
  });
  // Falling symbols can put the win above the bet while the amount stands still.
  model.subscribe(["settled.celebrates"], soundWin);
  model.subscribe(["lifecycle"], () => {
    // Nothing of a win is heard in the round that follows it.
    if (model.read("lifecycle") === "waiting") {
      forgetSounds();
    }
    if (fading && model.read("lifecycle") === "idle") {
      stopFade(true);
    }
  });
  model.subscribe(["session.currency", "session.language"], () => {
    prepareDigits();
    if (fading && fadingAmount !== undefined) {
      text?.write(formatAmount(fadingAmount));
    } else {
      // The same amount in other words, which is no new amount of the round.
      write(shown);
    }
  });

  return {
    ...createRunning(descriptor, () => ({
      triggers: {
        async countTo({ amount }) {
          replayed = undefined;
          stopFade(false);
          fadeOnSoftReset = false;
          const seq = ++countSeq;
          counting?.end();
          const to = BigInt(amount as string);
          const duration = durationForRound();
          const strength = strengthForRound();
          if (duration > 0 && to > shown) await count(shown, to, duration);
          else show(to);
          if (seq === countSeq) {
            keepScaled(to, strength);
            if (to > 0n) fadeOnSoftReset = true;
          }
          return { amount: amount as string };
        },
        reset(data) {
          const soft = data?.["soft"] === true;
          replayed = undefined;
          if (soft && !counting) {
            if (fading) return;
            if (shown > 0n && fadeOnSoftReset) {
              startFade(shown);
              return;
            }
          }
          countSeq += 1;
          stopFade(false);
          fadeOnSoftReset = false;
          counting?.end();
          keepScaled(0n);
          show(0n);
        },
      },
      reads: {
        isCounting: () => counting !== undefined,
        shownAmount: () => String(fadingAmount ?? shown),
        isLeaving: () => fading !== undefined,
      },
      snap() {
        countSeq += 1;
        stopFade(false);
        fadeOnSoftReset = false;
        counting?.stop();
        if (replayed !== undefined) {
          const { amount: to, strength } = replayed;
          replayed = undefined;
          keepScaled(to, strength);
        } else {
          keepScaled(0n);
        }
        showModel();
        // A skip inside a celebrated win lets its sound play out. A jump to before one
        // ends the sound, which may then be heard again.
        if (shown === 0n || !celebrates()) {
          sounded = false;
          winSound?.stop();
          bigWinSound?.stop();
        }
      },
    })),
    replay: {
      remember() {
        return () => {
          countSeq += 1;
          stopFade(false);
          fadeOnSoftReset = false;
          replayed = undefined;
          counting?.stop();
          keepScaled(0n);
          showModel();
        };
      },
      apply(trigger, data) {
        countSeq += 1;
        stopFade(false);
        fadeOnSoftReset = false;
        if (trigger === "countTo") {
          const to = BigInt((data["amount"] as string | undefined) ?? "0");
          const strength = strengthForRound();
          replayed = { amount: to, strength };
          keepScaled(to, strength);
        } else if (trigger === "reset") {
          replayed = { amount: 0n, strength: 0 };
          keepScaled(0n);
        }
      },
    },
  };
});
