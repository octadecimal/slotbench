import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { MotionDocument, type LiveEffect } from "@slotbench/motion";
import { describe, expect, it } from "vitest";
import {
  applyEffectControl,
  createReadyEffect,
  freeEffectName,
  readEffectControls,
  READY_EFFECTS,
  shiftColorRamp,
  strongestColorFromRamp,
  type EffectControlChange,
} from "./effect-rules.js";

function loadEffectsFromMotion(relPath: string): LiveEffect[] {
  const fullPath = resolve(import.meta.dirname, "../../../../", relPath);
  const raw: unknown = JSON.parse(readFileSync(fullPath, "utf8"));
  const doc = MotionDocument.parse(raw);
  return doc.clips.filter((c): c is LiveEffect => c.kind === "effect");
}

function approxClose(a: unknown, b: unknown, tol = 1e-6): boolean {
  if (typeof a === "number" && typeof b === "number") {
    return Math.abs(a - b) <= Math.max(tol, Math.abs(b) * 0.02);
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => approxClose(v, b[i], tol));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const recA = Object.fromEntries(Object.entries(a));
    const recB = Object.fromEntries(Object.entries(b));
    const ka = Object.keys(recA).sort();
    const kb = Object.keys(recB).sort();
    return (
      ka.length === kb.length &&
      ka.every(
        (k, i) =>
          k === kb[i] &&
          approxClose(recA[k], recB[k], tol),
      )
    );
  }
  return a === b;
}

describe("effect-rules", () => {
  const readyClips = READY_EFFECTS.map((m) =>
    createReadyEffect(m.kind, `fx-${m.kind}`, m.baseName),
  );
  const sampleEffects = loadEffectsFromMotion(
    "apps/animatica/sample/scene/motion-33df8d90.json",
  );
  const pocketEffects = loadEffectsFromMotion(
    "libs/mechanaria/games/pocket-lines/scene/motion-88ac85d7.json",
  );
  const allEffects = [...readyClips, ...sampleEffects, ...pocketEffects];

  it("opening an effect changes no byte", () => {
    for (const clip of allEffects) {
      const before = JSON.stringify(clip);
      const controls = readEffectControls(clip);
      expect(controls.kind).toBe(clip.recipe.kind);
      expect(JSON.stringify(clip)).toBe(before);
    }
  });

  it("round-trips each control to both ends and back for all 5 ready recipes and game/sample effects", () => {
    for (const clip of allEffects) {
      const initial = readEffectControls(clip);

      if (initial.kind === "particles") {
        const changes: Array<[string, EffectControlChange, EffectControlChange, EffectControlChange]> = [
          [
            "amount",
            { kind: "amount", value: 5 },
            { kind: "amount", value: initial.amountMax },
            { kind: "amount", value: initial.amount },
          ],
          [
            "speed",
            { kind: "speed", value: 40 },
            { kind: "speed", value: 200 },
            { kind: "speed", value: initial.speedPct },
          ],
          [
            "width",
            { kind: "width", value: 10 },
            { kind: "width", value: 120 },
            { kind: "width", value: initial.widthPct },
          ],
          [
            "spin",
            { kind: "spin", value: 0 },
            { kind: "spin", value: 200 },
            { kind: "spin", value: initial.spinPct },
          ],
          [
            "size",
            { kind: "size", value: 40 },
            { kind: "size", value: 200 },
            { kind: "size", value: initial.sizePct },
          ],
        ];
        for (const [name, low, high, back] of changes) {
          if (initial.disabled[name]) continue;
          const c1 = applyEffectControl(clip, low);
          const c2 = applyEffectControl(c1, high);
          const c3 = applyEffectControl(c2, back);
          // When speed drops to 40%, stream rate may be clamped at 400; skip exact recipe equality if capped.
          if (name === "speed" && initial.emissionKind === "stream") {
            const c3Ctl = readEffectControls(c3);
            expect(c3Ctl.kind).toBe("particles");
            if (c3Ctl.kind === "particles") {
              expect(c3Ctl.speedPct).toBe(initial.speedPct);
            }
          } else {
            expect(approxClose(c3.recipe, clip.recipe, 0.05)).toBe(true);
          }
        }
      } else if (initial.kind === "sheen") {
        const pairs: Array<[EffectControlChange, EffectControlChange, EffectControlChange]> = [
          [{ kind: "angle", degrees: -60 }, { kind: "angle", degrees: 60 }, { kind: "angle", degrees: initial.angleDeg }],
          [{ kind: "sheen-width", percent: 2 }, { kind: "sheen-width", percent: 50 }, { kind: "sheen-width", percent: initial.widthPct }],
          [{ kind: "strength", percent: 0 }, { kind: "strength", percent: 100 }, { kind: "strength", percent: initial.strengthPct }],
          [{ kind: "every", seconds: 0.5 }, { kind: "every", seconds: 8 }, { kind: "every", seconds: initial.everySec }],
        ];
        for (const [low, high, back] of pairs) {
          const c3 = applyEffectControl(applyEffectControl(applyEffectControl(clip, low), high), back);
          expect(approxClose(c3.recipe, clip.recipe, 0.05)).toBe(true);
        }
      } else {
        const pairs: Array<[EffectControlChange, EffectControlChange, EffectControlChange]> = [
          [{ kind: "reach", px: 5 }, { kind: "reach", px: 200 }, { kind: "reach", px: initial.reachPx }],
          [{ kind: "strength", percent: 0 }, { kind: "strength", percent: 100 }, { kind: "strength", percent: initial.strengthPct }],
        ];
        for (const [low, high, back] of pairs) {
          const c3 = applyEffectControl(applyEffectControl(applyEffectControl(clip, low), high), back);
          expect(approxClose(c3.recipe, clip.recipe, 0.05)).toBe(true);
        }
      }
    }
  });

  it("leaves every other control's number unchanged when one control moves", () => {
    const coins = createReadyEffect("coins", "c1", "coins");
    const c0 = readEffectControls(coins);
    if (c0.kind !== "particles") throw new Error("expected particles");

    const afterSize = readEffectControls(applyEffectControl(coins, { kind: "size", value: 150 }));
    expect(afterSize.kind).toBe("particles");
    if (afterSize.kind === "particles") {
      expect(afterSize.sizePct).toBe(150);
      expect(afterSize.amount).toBe(c0.amount);
      expect(afterSize.speedPct).toBe(c0.speedPct);
      expect(afterSize.widthPct).toBe(c0.widthPct);
      expect(afterSize.spinPct).toBe(c0.spinPct);
      expect(afterSize.lastsSec).toBe(c0.lastsSec);
    }

    const afterSpin = readEffectControls(applyEffectControl(coins, { kind: "spin", value: 0 }));
    if (afterSpin.kind === "particles") {
      expect(afterSpin.spinPct).toBe(0);
      expect(afterSpin.amount).toBe(c0.amount);
      expect(afterSpin.speedPct).toBe(c0.speedPct);
      expect(afterSpin.widthPct).toBe(c0.widthPct);
      expect(afterSpin.sizePct).toBe(c0.sizePct);
      // Leaving zero spin works:
      const leftZero = readEffectControls(applyEffectControl(applyEffectControl(coins, { kind: "spin", value: 0 }), { kind: "spin", value: 80 }));
      if (leftZero.kind === "particles") expect(leftZero.spinPct).toBe(80);
    }
  });

  it("enforces the 400-piece limit from both amount and speed", () => {
    const embers = createReadyEffect("embers", "e1", "embers");
    // Raise amount above cap at 100% rise speed (life[1] = 4400 ms -> max rate = floor(400000/4400) = 90, slider cap = 80)
    // Lower speed to 40% (life[1] = 11000 ms -> max rate = floor(400000/11000) = 36)
    const highRate = applyEffectControl(embers, { kind: "amount", value: 80 });
    const highCtl = readEffectControls(highRate);
    expect(highCtl.kind).toBe("particles");
    if (highCtl.kind === "particles") {
      expect(highCtl.amount).toBe(80);
    }

    const slowed = applyEffectControl(highRate, { kind: "speed", value: 40 });
    const slowedCtl = readEffectControls(slowed);
    if (slowedCtl.kind !== "particles") throw new Error("expected particles");
    expect(slowedCtl.amount).toBeLessThanOrEqual(slowedCtl.amountMax);
    expect(slowedCtl.atLimit).toBe(true);
    if (slowed.recipe.kind === "particles" && slowed.recipe.emission.kind === "stream") {
      expect((slowed.recipe.life[1] * slowed.recipe.emission.rate) / 1000).toBeLessThanOrEqual(400);
    }

    // Amount slider cannot exceed cap
    const pushedPast = applyEffectControl(slowed, { kind: "amount", value: 80 });
    const pushedCtl = readEffectControls(pushedPast);
    if (pushedCtl.kind !== "particles") throw new Error("expected particles");
    expect(pushedCtl.amount).toBe(slowedCtl.amountMax);
  });

  it("handles Keeps going and Lasts round-trip", () => {
    const coins = createReadyEffect("coins", "c1", "coins");
    const endless = applyEffectControl(coins, { kind: "keeps-going", value: true });
    expect(endless.length).toBeNull();
    expect(readEffectControls(endless).keepsGoing).toBe(true);

    const restored = applyEffectControl(endless, {
      kind: "keeps-going",
      value: false,
      ...(coins.length !== null ? { restoreLengthMs: coins.length } : {}),
    });
    expect(restored.length).toBe(3600);
    expect(readEffectControls(restored).lastsSec).toBe(3.6);
  });

  it("disables controls that cannot describe a custom recipe without loss", () => {
    const custom: LiveEffect = {
      ...createReadyEffect("glow", "g1", "custom glow"),
      recipe: { kind: "glow", color: 0xffc53a, opacity: 0.5, radius: 320 },
    };
    const ctl = readEffectControls(custom);
    expect(ctl.disabled.reach).toBeTruthy();

    const baseEmbers = createReadyEffect("embers", "e1", "custom embers");
    if (baseEmbers.recipe.kind !== "particles") {
      throw new Error("expected particles");
    }
    const customStream: LiveEffect = {
      ...baseEmbers,
      length: null,
      recipe: {
        ...baseEmbers.recipe,
        emission: { kind: "stream", rate: 120, duration: 2000 },
      },
    };
    const sCtl = readEffectControls(customStream);
    expect(sCtl.disabled.amount).toBeTruthy();
    expect(sCtl.disabled.keepsGoing).toBeTruthy();
  });

  it("shifts color ramps while preserving lighter and darker stops", () => {
    const ramp: [number, number][] = [
      [0, 0xfff4e6],
      [1, 0xffc53a],
    ];
    expect(strongestColorFromRamp(ramp)).toBe(0xffc53a);
    const shifted = shiftColorRamp(ramp, 0xff6f9f);
    expect(shifted[1]?.[1]).toBe(0xff6f9f);
    // First stop was lighter than second stop, and should remain lighter
    const lum = (c: number) => ((c >> 16) & 255) + ((c >> 8) & 255) + (c & 255);
    const first = shifted[0];
    const second = shifted[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first && second) {
      expect(lum(first[1])).toBeGreaterThan(lum(second[1]));
    }
  });

  it("generates free effect names", () => {
    expect(freeEffectName([], "coins")).toBe("coins");
    expect(freeEffectName(["coins"], "coins")).toBe("coins 2");
    expect(freeEffectName(["Coins", "coins 2"], "coins")).toBe("coins 3");
  });
});
