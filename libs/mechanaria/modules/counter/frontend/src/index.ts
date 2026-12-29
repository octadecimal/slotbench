import { createRunning, defineModule } from "mechanaria-engine-core/contract";
import { atLeastMultiple } from "mechanaria-engine-core/engine";
import { formatMoney } from "mechanaria-engine-core/money";
import { clock } from "mechanaria-engine-core/systems/clock";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import { stage } from "mechanaria-engine-core/systems/frontend/stage";
import descriptor from "./descriptor.json" with { type: "json" };

// As the value of a label looks, because the two stand side by side.
const look = { size: 34, color: "#ffffff" };
/** What a long amount leaves free at each side of its element. */
const margin = 12;
const riseShare = 0.75;
const growMs = 200;
const beatAmplitude = 0.04;
const beatPeriodMs = 280;

interface Count {
  /** Stops it where it is, and never says that it finished. */
  readonly stop: () => void;
  readonly end: () => void;
}

const easeOut = (u: number) => 1 - (1 - u) * (1 - u);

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
  const stageSystem = context.system(stage);
  const root = stageSystem.element(references["root"]);
  const value = stageSystem.element(references["value"]);
  const text = value?.attachText({
    ...look,
    within: (rest) => ({
      ...rest,
      x: rest.x + margin,
      width: rest.width - 2 * margin,
    }),
  });

  let shown = 0n;
  let counting: Count | undefined;
  let roundStrength = stageSystem.reducedMotion ? 0 : configuredStrength;

  const readField = (name: string): unknown => {
    try {
      return model.read(name);
    } catch {
      return undefined;
    }
  };

  let lastLifecycle = readField("lifecycle");
  try {
    model.subscribe(["lifecycle"], () => {
      const next = readField("lifecycle");
      if (
        next !== lastLifecycle &&
        (next === "waiting" ||
          (next === "presenting" && lastLifecycle !== "waiting"))
      ) {
        roundStrength = stageSystem.reducedMotion ? 0 : configuredStrength;
      }
      lastLifecycle = next;
    });
  } catch {
    // Isolated tests may omit engineFields.
  }

  const sizeForRound = (): "small" | "medium" | "big" => {
    const multiple = readField("settled.winMultiple");
    if (atLeastMultiple(multiple, bigLimit)) return "big";
    if (atLeastMultiple(multiple, mediumLimit)) return "medium";
    return "small";
  };

  const durationForRound = (): number => {
    const size = sizeForRound();
    if (size === "big") return bigTime;
    if (size === "medium") return mediumTime;
    return smallTime;
  };

  const targetScaleForRound = (): number => {
    const size = sizeForRound();
    const extra = size === "big" ? 0.24 : size === "medium" ? 0.14 : 0;
    return 1 + extra * roundStrength;
  };

  const formatAmount = (value: bigint) => {
    const session = {
      currency: model.read("session.currency") as string,
      language: model.read("session.language") as string,
    };
    return value === 0n ? "" : formatMoney(String(value), session);
  };

  const show = (next: bigint) => {
    shown = next;
    text?.write(formatAmount(next));
  };
  const showModel = () => show(BigInt(model.read(amount) as string));

  const scaleLimitsFor = (finalValue: bigint) => {
    const availableHeight = root
      ? Math.max(value?.rest.height ?? 0, root.rest.height * 0.65)
      : undefined;
    const maxFactor = text
      ? text.maxScale(formatAmount(finalValue), availableHeight)
      : 1;
    const rawTarget = targetScaleForRound();
    const rawBeat = beatAmplitude * roundStrength;
    const targetScale = Math.min(rawTarget, maxFactor);
    const maxBeat =
      targetScale > 0 ? Math.max(0, maxFactor / targetScale - 1) : 0;
    return { targetScale, beatCap: Math.min(rawBeat, maxBeat) };
  };

  const count = (from: bigint, to: bigint, duration: number) =>
    new Promise<void>((resolve) => {
      const start = timer.now();
      const riseMs = duration * riseShare;
      let { targetScale, beatCap } = scaleLimitsFor(to);
      const leaveLayout = value?.onLayout(() => {
        ({ targetScale, beatCap } = scaleLimitsFor(to));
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
      const stop = () => {
        leaveLayout?.();
        stopFrames();
        stopTick();
        counting = undefined;
      };
      const end = () => {
        stop();
        text?.scale(targetScale);
        resolve();
      };
      const stopFrames = timer.eachFrame((at) => {
        const passed = at - start;
        if (passed >= duration) {
          end();
          show(to);
          return;
        }
        const growShare =
          roundStrength === 0
            ? 1
            : easeOut(
                Math.min(1, passed / Math.min(growMs, Math.max(1, riseMs))),
              );
        const baseScale = 1 + (targetScale - 1) * growShare;

        if (passed >= riseMs) {
          stopTick();
          show(to);
          text?.scale(baseScale);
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

  showModel();
  model.subscribe([amount], () => {
    if (!counting) showModel();
  });
  model.subscribe(["session.currency", "session.language"], () => show(shown));

  return {
    ...createRunning(descriptor, () => ({
      triggers: {
        async countTo({ amount }) {
          counting?.end();
          const to = BigInt(amount as string);
          const duration = durationForRound();
          if (duration > 0 && to > shown) await count(shown, to, duration);
          else {
            show(to);
            if (to > 0n) text?.scale(scaleLimitsFor(to).targetScale);
          }
          return { amount: amount as string };
        },
        reset() {
          counting?.end();
          text?.scale(1);
          show(0n);
        },
      },
      reads: { isCounting: () => counting !== undefined },
      snap() {
        counting?.stop();
        text?.scale(1);
        showModel();
      },
    })),
    replay: {
      remember() {
        return () => {
          counting?.stop();
          text?.scale(1);
          showModel();
        };
      },
      apply(trigger) {
        if (trigger === "countTo") {
          const settled = BigInt(
            (readField("settled.win") as string | undefined) ?? "0",
          );
          text?.scale(
            settled > 0n
              ? scaleLimitsFor(settled).targetScale
              : targetScaleForRound(),
          );
        } else if (trigger === "reset") {
          text?.scale(1);
        }
      },
    },
  };
});
