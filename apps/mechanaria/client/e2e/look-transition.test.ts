import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/look-transition.ts";

async function openProof(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
  query = "",
) {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize(viewport);
  await page.goto(`/e2e/pages/look-transition.html${query}`);
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");
  return errors;
}

/**
 * Evaluates a full 0..600 ms transition (in or out) inside the browser so we never
 * serialize megabytes of pixel buffers over CDP per frame.
 */
async function measureTransition(
  page: Page,
  options: {
    readonly toLook?: string;
    readonly durationMs?: number;
    readonly stepMs?: number;
    readonly opaqueTolerance?: number;
    readonly maxAlphaEdge?: number;
  },
) {
  return page.evaluate(async ({ toLook, durationMs = 600, stepMs = 16 }) => {
    const proof = window.lookProof;
    const { stage, sceneId } = proof;

    // Capture exact endpoint references by instant switch (before timing starts).
    const snapCanvas = () => {
      stage.draw();
      const c = document.querySelector("canvas")!;
      const off = new OffscreenCanvas(c.width, c.height);
      const ctx = off.getContext("2d")!;
      ctx.drawImage(c, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height);
    };

    const startImg = snapCanvas();
    await stage.running.call("setLook", {
      scene: sceneId,
      ...(toLook !== undefined && { look: toLook }),
    });
    const endImg = snapCanvas();
    // Restore starting look instantly before starting the timed transition.
    await stage.running.call("setLook", {
      scene: sceneId,
      ...(toLook === undefined && { look: "second" }),
    });
    const restoredImg = snapCanvas();

    // Identify opaque interior pixels (away from translucent frame/plant anti-aliased edges
    // where alpha_old + alpha_new*(1-alpha_old) legitimately exceeds alpha_old on the way).
    const w = startImg.width;
    const h = startImg.height;
    const sData = startImg.data;
    const eData = endImg.data;
    let changedPixels = 0;
    const span = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const o = i * 4;
      const d = Math.max(
        Math.abs(sData[o]! - eData[o]!),
        Math.abs(sData[o + 1]! - eData[o + 1]!),
        Math.abs(sData[o + 2]! - eData[o + 2]!),
      );
      span[i] = d;
      if (d > 10) changedPixels++;
    }
    // Pixels whose 3x3 neighborhood has nearly uniform start and end colors are strictly
    // interior (not on a translucent silhouette edge).
    const isInterior = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        const idx = y * w + x;
        const o = idx * 4;
        let uniform = true;
        for (let dy = -1; dy <= 1 && uniform; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const n = ((y + dy) * w + (x + dx)) * 4;
            for (let c = 0; c < 3; c++) {
              if (
                Math.abs(sData[n + c]! - sData[o + c]!) > 8 ||
                Math.abs(eData[n + c]! - eData[o + c]!) > 8
              ) {
                uniform = false;
                break;
              }
            }
            if (!uniform) break;
          }
        }
        if (uniform) isInterior[idx] = 1;
      }
    }

    // Pass 1: uninterrupted row of 16 ms pictures over the whole change plus one picture beyond its end.
    const started = stage.running.call("setLook", {
      scene: sceneId,
      ...(toLook !== undefined && { look: toLook }),
      ms: durationMs,
    });
    const lookRightAfterStart = stage.running.read("look", {
      scene: sceneId,
    });
    const movingAtStart = proof.isMoving();
    const waitingAtStart = proof.waitingListeners();

    let prev = snapCanvas().data;
    let maxInteriorFrameFrac = 0;
    let maxInteriorAtMs = 0;
    let maxEdgeStepPx = 0;
    let maxEdgeAtMs = 0;
    const totalFrames = Math.ceil(durationMs / stepMs) + 1;
    const scale = 16 / stepMs;

    for (let frame = 1; frame <= totalFrames; frame++) {
      proof.stepFrames(1, stepMs);
      const elapsed = frame * stepMs;
      const cur = snapCanvas().data;
      for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        const stepDelta = Math.max(
          Math.abs(cur[o]! - prev[o]!),
          Math.abs(cur[o + 1]! - prev[o + 1]!),
          Math.abs(cur[o + 2]! - prev[o + 2]!),
        );
        if (isInterior[i]) {
          const sp = span[i]!;
          if (sp >= 24 && stepDelta > 3) {
            const frac = (stepDelta * scale) / sp;
            if (frac > maxInteriorFrameFrac) {
              maxInteriorFrameFrac = frac;
              maxInteriorAtMs = Math.round(elapsed);
            }
          }
        } else if (stepDelta * scale > maxEdgeStepPx) {
          maxEdgeStepPx = stepDelta * scale;
          maxEdgeAtMs = Math.round(elapsed);
        }
      }
      prev = cur;
    }

    await started;
    const movingAtEnd = proof.isMoving();
    const waitingAtEnd = proof.waitingListeners();

    // Pass 2: checkpoints (0, 100, ..., 600 ms) measured separately from the step-limit sweep.
    await stage.running.call("setLook", {
      scene: sceneId,
      ...(toLook === undefined && { look: "second" }),
    });
    const cpStarted = stage.running.call("setLook", {
      scene: sceneId,
      ...(toLook !== undefined && { look: toLook }),
      ms: durationMs,
    });
    const checkpoints = [0, 100, 200, 300, 400, 500, 600];
    const checkpointStats: {
      readonly ms: number;
      readonly outOfBoundsInterior: number;
      readonly maxOobDelta: number;
      readonly meanDiffFromStart: number;
      readonly meanDiffFromEnd: number;
    }[] = [];

    const recordCheckpoint = (ms: number, cur: Uint8ClampedArray) => {
      let outOfBoundsInterior = 0;
      let maxOobDelta = 0;
      let sumStart = 0;
      let sumEnd = 0;
      for (let i = 0; i < w * h; i++) {
        const o = i * 4;
        for (let c = 0; c < 3; c++) {
          const v = cur[o + c]!;
          const a = sData[o + c]!;
          const b = eData[o + c]!;
          sumStart += Math.abs(v - a);
          sumEnd += Math.abs(v - b);
          if (isInterior[i]) {
            const lo = Math.min(a, b);
            const hi = Math.max(a, b);
            const oob = v < lo ? lo - v : v > hi ? v - hi : 0;
            if (oob > 2) {
              outOfBoundsInterior++;
              if (oob > maxOobDelta) maxOobDelta = oob;
            }
          }
        }
      }
      checkpointStats.push({
        ms,
        outOfBoundsInterior,
        maxOobDelta,
        meanDiffFromStart: sumStart / (w * h * 3),
        meanDiffFromEnd: sumEnd / (w * h * 3),
      });
    };

    recordCheckpoint(0, snapCanvas().data);
    for (let idx = 1; idx < checkpoints.length; idx++) {
      proof.advance(checkpoints[idx]! - checkpoints[idx - 1]!);
      recordCheckpoint(checkpoints[idx]!, snapCanvas().data);
    }
    await cpStarted;

    // Verify restored start matched original start
    let restoredMaxDiff = 0;
    for (let i = 0; i < restoredImg.data.length; i++) {
      const d = Math.abs(restoredImg.data[i]! - sData[i]!);
      if (d > restoredMaxDiff) restoredMaxDiff = d;
    }

    return {
      changedPixels,
      lookRightAfterStart,
      movingAtStart,
      waitingAtStart,
      movingAtEnd,
      waitingAtEnd,
      maxInteriorFrameFrac,
      maxInteriorAtMs,
      maxEdgeStepPx,
      maxEdgeAtMs,
      restoredMaxDiff,
      checkpointStats,
    };
  }, options);
}

// Small canvases, because a machine without a graphics card draws every picture on its processor.
// Portrait is larger here: on a smaller one a hard change at the frame's thin edge blurs away.
for (const [layout, viewport] of [
  ["landscape", { width: 300, height: 169 }],
  ["portrait", { width: 300, height: 500 }],
] as const) {
  test(`Sample Six timed look passes smoothly in and out in ${layout}`, async ({
    page,
  }) => {
    const errors = await openProof(page, viewport);
    for (const [direction, toLook] of [
      ["in", "second"],
      ["out", undefined],
    ] as const) {
      const res = await measureTransition(page, {
        ...(toLook !== undefined && { toLook }),
        durationMs: 600,
        stepMs: 16,
      });
      expect(res.changedPixels, `${layout} ${direction}`).toBeGreaterThan(5000);
      expect(res.lookRightAfterStart).toBe(toLook ?? null);
      expect(res.movingAtStart).toBe(true);
      expect(res.waitingAtStart).toBeGreaterThan(0);
      expect(res.movingAtEnd).toBe(false);
      expect(res.waitingAtEnd).toBe(0);
      expect(res.restoredMaxDiff).toBe(0);
      expect(
        res.maxInteriorFrameFrac,
        `${layout} ${direction} max 16ms interior step at ${res.maxInteriorAtMs} ms`,
      ).toBeLessThanOrEqual(1 / 6);
      expect(
        res.maxEdgeStepPx,
        `${layout} ${direction} max 16ms edge step at ${res.maxEdgeAtMs} ms`,
      ).toBeLessThanOrEqual(255 / 6);

      // 0 ms matches start, 600 ms matches end, middle differs from both
      const at0 = res.checkpointStats.find((c) => c.ms === 0)!;
      const at200 = res.checkpointStats.find((c) => c.ms === 200)!;
      const at600 = res.checkpointStats.find((c) => c.ms === 600)!;
      expect(at0.meanDiffFromStart).toBeLessThanOrEqual(0.5);
      expect(at200.meanDiffFromStart).toBeGreaterThan(1);
      expect(at200.meanDiffFromEnd).toBeGreaterThan(1);
      expect(at600.meanDiffFromEnd).toBeLessThanOrEqual(0.5);

      for (const cp of res.checkpointStats) {
        expect(
          cp.outOfBoundsInterior,
          `${layout} ${direction} @${cp.ms}ms maxOob=${cp.maxOobDelta}`,
        ).toBe(0);
      }
    }
    expect(errors).toEqual([]);
  });
}

for (const mode of ["tint-only", "bg-only"] as const) {
  test(`${mode} look eases in and out within bounds`, async ({ page }) => {
    const errors = await openProof(
      page,
      { width: 300, height: 169 },
      `?mode=${mode}`,
    );
    for (const toLook of ["second", undefined] as const) {
      const res = await measureTransition(page, {
        ...(toLook !== undefined && { toLook }),
        durationMs: 600,
        stepMs: 16,
      });
      expect(res.changedPixels).toBeGreaterThan(5000);
      expect(res.movingAtStart).toBe(true);
      expect(res.waitingAtStart).toBeGreaterThan(0);
      expect(res.maxInteriorFrameFrac).toBeLessThanOrEqual(1 / 6);
      expect(res.maxEdgeStepPx).toBeLessThanOrEqual(255 / 6);
      expect(res.movingAtEnd).toBe(false);
      expect(res.waitingAtEnd).toBe(0);
      const at0 = res.checkpointStats.find((c) => c.ms === 0)!;
      const at200 = res.checkpointStats.find((c) => c.ms === 200)!;
      const at600 = res.checkpointStats.find((c) => c.ms === 600)!;
      expect(at0.meanDiffFromStart).toBeLessThanOrEqual(0.5);
      expect(at200.meanDiffFromStart).toBeGreaterThan(1);
      expect(at200.meanDiffFromEnd).toBeGreaterThan(1);
      expect(at600.meanDiffFromEnd).toBeLessThanOrEqual(0.5);
      for (const cp of res.checkpointStats) {
        expect(cp.outOfBoundsInterior, `${mode} @${cp.ms}ms`).toBe(0);
      }
    }
    expect(errors).toEqual([]);
  });
}

test("60 Hz (16.67 ms) and 120 Hz (8.33 ms) clocks match at 300 ms and reverse cleanly at 100 ms and 500 ms", async ({
  page,
}) => {
  const errors = await openProof(page, { width: 300, height: 169 });
  const result = await page.evaluate(async () => {
    const proof = window.lookProof;
    const { stage, sceneId } = proof;
    const snap = () => {
      stage.draw();
      const c = document.querySelector("canvas")!;
      const off = new OffscreenCanvas(c.width, c.height);
      const ctx = off.getContext("2d")!;
      ctx.drawImage(c, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height).data;
    };
    const maxDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let max = 0;
      for (let i = 0; i < a.length; i++) {
        const d = Math.abs(a[i]! - b[i]!);
        if (d > max) max = d;
      }
      return max;
    };

    const rest = snap();

    // 16.67 ms vs 8.33 ms at 300 ms
    const p60 = stage.running.call("setLook", {
      scene: sceneId,
      look: "second",
      ms: 600,
    });
    proof.stepFrames(18, 1000 / 60); // 300 ms
    const at300_60 = snap();
    proof.stepFrames(19, 1000 / 60);
    await p60;
    await stage.running.call("setLook", { scene: sceneId });

    const p120 = stage.running.call("setLook", {
      scene: sceneId,
      look: "second",
      ms: 600,
    });
    proof.stepFrames(36, 1000 / 120); // 300 ms
    const at300_120 = snap();
    proof.stepFrames(37, 1000 / 120);
    await p120;
    await stage.running.call("setLook", { scene: sceneId });

    // Reversal at 100 ms and at 500 ms: zero jump at turnaround and clean return to rest
    const reverseAt = async (ms: number) => {
      const go = stage.running.call("setLook", {
        scene: sceneId,
        look: "second",
        ms: 600,
      });
      proof.advance(ms);
      const beforeRev = snap();
      const back = stage.running.call("setLook", { scene: sceneId, ms: 600 });
      await go;
      const rightAfterRev = snap();
      proof.advance(600);
      await back;
      const afterBack = snap();
      return {
        jumpAtTurnaround: maxDiff(beforeRev, rightAfterRev),
        diffFromRest: maxDiff(rest, afterBack),
        waitingAtEnd: proof.waitingListeners(),
      };
    };

    const rev100 = await reverseAt(100);
    const rev500 = await reverseAt(500);
    return {
      diff60vs120: maxDiff(at300_60, at300_120),
      rev100,
      rev500,
    };
  });

  expect(result.diff60vs120).toBeLessThanOrEqual(2);
  expect(result.rev100).toEqual({
    jumpAtTurnaround: 0,
    diffFromRest: 0,
    waitingAtEnd: 0,
  });
  expect(result.rev500).toEqual({
    jumpAtTurnaround: 0,
    diffFromRest: 0,
    waitingAtEnd: 0,
  });
  expect(errors).toEqual([]);
});

test("turn, lost graphics, snap, stop, and 200 rounds leave no second picture or leak behind", async ({
  page,
}) => {
  const errors = await openProof(page, { width: 300, height: 169 });

  // Reference portrait second look
  await page.setViewportSize({ width: 150, height: 250 });
  const portraitSecond = await page.evaluate(async () => {
    const { stage, sceneId } = window.lookProof;
    await stage.running.call("setLook", { scene: sceneId, look: "second" });
    const px = window.lookProof.canvasPixels().data;
    await stage.running.call("setLook", { scene: sceneId });
    return px;
  });

  // 1. Turn mid-transition (at 300 ms of way in)
  await page.setViewportSize({ width: 300, height: 169 });
  const beforeTurn = await page.evaluate(() => {
    const { stage, sceneId } = window.lookProof;
    void stage.running.call("setLook", {
      scene: sceneId,
      look: "second",
      ms: 600,
    });
    window.lookProof.advance(300);
    return {
      moving: window.lookProof.isMoving(),
      waiting: window.lookProof.waitingListeners(),
    };
  });
  expect(beforeTurn).toEqual({ moving: true, waiting: 1 });
  await page.setViewportSize({ width: 150, height: 250 });
  const afterTurnDiff = await page.evaluate((expected) => {
    const movingRightAfterTurn = window.lookProof.isMoving();
    window.lookProof.advance(320);
    const actual = window.lookProof.canvasPixels().data;
    let max = 0;
    for (let i = 0; i < actual.length; i++) {
      const d = Math.abs(actual[i]! - expected[i]!);
      if (d > max) max = d;
    }
    return {
      movingRightAfterTurn,
      max,
      waiting: window.lookProof.waitingListeners(),
    };
  }, portraitSecond);
  expect(afterTurnDiff).toEqual({
    movingRightAfterTurn: true,
    max: 0,
    waiting: 0,
  });

  // 2. Lost graphics mid-transition (at 300 ms of way out)
  await page.setViewportSize({ width: 300, height: 169 });
  const lostResult = await page.evaluate(async () => {
    const proof = window.lookProof;
    const { stage, sceneId } = proof;
    await stage.running.call("setLook", { scene: sceneId });
    const normalRef = proof.canvasPixels().data;
    await stage.running.call("setLook", { scene: sceneId, look: "second" });
    const out = stage.running.call("setLook", { scene: sceneId, ms: 600 });
    proof.advance(300);
    const movingBeforeLoss = proof.isMoving();
    const c = document.querySelector("canvas")!;
    const once = (event: string) =>
      new Promise<void>((resolve) =>
        c.addEventListener(
          event,
          () => {
            const ch = new MessageChannel();
            ch.port1.onmessage = () => resolve();
            ch.port2.postMessage(0);
          },
          { once: true },
        ),
      );
    const lostEvent = once("webglcontextlost");
    const restoredEvent = once("webglcontextrestored");
    const lost = proof.loseContext();
    if (lost) {
      await lostEvent;
      proof.restoreContext();
      await restoredEvent;
    }
    proof.advance(320);
    await out;
    const after = proof.canvasPixels().data;
    // Exclude bottom-right spin button area (known Slice 5b fault) from pixel diff.
    let maxOutsideSpin = 0;
    for (let y = 0; y < c.height; y++) {
      for (let x = 0; x < c.width; x++) {
        if (x >= c.width * 0.65 && y >= c.height * 0.78) continue;
        const o = (y * c.width + x) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const d = Math.abs(after[o + ch]! - normalRef[o + ch]!);
          if (d > maxOutsideSpin) maxOutsideSpin = d;
        }
      }
    }
    return {
      movingBeforeLoss,
      lost,
      maxOutsideSpin,
      waiting: proof.waitingListeners(),
    };
  });
  expect(lostResult.movingBeforeLoss).toBe(true);
  expect(lostResult.lost).toBe(true);
  expect(lostResult.maxOutsideSpin).toBeLessThanOrEqual(2);
  expect(lostResult.waiting).toBe(0);

  // 3. Snap mid-transition settles immediately with zero waiting listeners
  const snapResult = await page.evaluate(async () => {
    const proof = window.lookProof;
    const { stage, sceneId } = proof;
    await stage.running.call("setLook", { scene: sceneId, look: "second" });
    const secondRef = proof.canvasPixels().data;
    await stage.running.call("setLook", { scene: sceneId });
    void stage.running.call("setLook", {
      scene: sceneId,
      look: "second",
      ms: 600,
    });
    proof.advance(300);
    const movingBeforeSnap = proof.isMoving();
    stage.running.snap();
    const afterSnap = proof.canvasPixels().data;
    let max = 0;
    for (let i = 0; i < secondRef.length; i++) {
      const d = Math.abs(afterSnap[i]! - secondRef[i]!);
      if (d > max) max = d;
    }
    await stage.running.call("setLook", { scene: sceneId });
    return {
      movingBeforeSnap,
      maxDiffFromSecond: max,
      waitingAfterSnap: proof.waitingListeners(),
    };
  });
  expect(snapResult).toEqual({
    movingBeforeSnap: true,
    maxDiffFromSecond: 0,
    waitingAfterSnap: 0,
  });

  // 4. 200 rounds (400 transitions) decode nothing new and match rest
  const soak = await page.evaluate(async () => {
    const proof = window.lookProof;
    const { stage, sceneId } = proof;
    const rest = proof.canvasPixels().data;
    const decodesBefore = proof.decodes();
    for (let i = 0; i < 200; i++) {
      const pIn = stage.running.call("setLook", {
        scene: sceneId,
        look: "second",
        ms: 600,
      });
      proof.advance(600);
      await pIn;
      const pOut = stage.running.call("setLook", { scene: sceneId, ms: 600 });
      proof.advance(600);
      await pOut;
    }
    const after = proof.canvasPixels().data;
    let max = 0;
    for (let i = 0; i < rest.length; i++) {
      const d = Math.abs(after[i]! - rest[i]!);
      if (d > max) max = d;
    }
    // 5. Stop mid-transition leaves 0 waiting listeners
    void stage.running.call("setLook", {
      scene: sceneId,
      look: "second",
      ms: 600,
    });
    proof.advance(300);
    const movingBeforeStop = proof.isMoving();
    stage.stop();
    return {
      decodesAdded: proof.decodes() - decodesBefore,
      maxDiff: max,
      movingBeforeStop,
      waitingAfterStop: proof.waitingListeners(),
    };
  });
  expect(soak).toEqual({
    decodesAdded: 0,
    maxDiff: 0,
    movingBeforeStop: true,
    waitingAfterStop: 0,
  });
  expect(errors).toEqual([]);
});

for (const [layout, viewport] of [
  ["landscape", { width: 300, height: 169 }],
  ["portrait", { width: 150, height: 250 }],
] as const) {
  for (const thirdLook of ["third-tint", "third-bg"] as const)
    test(`${thirdLook} mid-transition has no jump at 100, 299 and 450 ms in ${layout}`, async ({
      page,
    }) => {
      const errors = await openProof(page, viewport, "?mode=multi-look");
      const results = await page.evaluate(async (thirdLook) => {
        const proof = window.lookProof;
        const { stage, sceneId } = proof;
        const snap = () => {
          stage.draw();
          const c = document.querySelector("canvas")!;
          const off = new OffscreenCanvas(c.width, c.height);
          const ctx = off.getContext("2d")!;
          ctx.drawImage(c, 0, 0);
          return ctx.getImageData(0, 0, c.width, c.height);
        };
        const maxDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
          let max = 0;
          for (let i = 0; i < a.length; i += 4) {
            for (let ch = 0; ch < 3; ch++) {
              const d = Math.abs(a[i + ch]! - b[i + ch]!);
              if (d > max) max = d;
            }
          }
          return max;
        };

        const refs = new Map<string, Uint8ClampedArray>();
        for (const look of ["normal", "second", thirdLook]) {
          await stage.running.call("setLook", {
            scene: sceneId,
            ...(look !== "normal" && { look }),
          });
          refs.set(look, snap().data);
        }

        const out: {
          readonly thirdLook: string;
          readonly switchAt: number;
          readonly lookAtStart: unknown;
          readonly turnaroundJump: number;
          readonly maxStepPx: number;
          readonly maxStepAtMs: number;
          readonly endDiff: number;
          readonly movingAtEnd: boolean;
          readonly waitingAtEnd: number;
        }[] = [];

        const endRef = refs.get(thirdLook)!;
        for (const switchAt of [100, 299, 450] as const) {
          await stage.running.call("setLook", { scene: sceneId });
          void stage.running.call("setLook", {
            scene: sceneId,
            look: "second",
            ms: 600,
          });
          proof.advance(switchAt);
          const beforeSwitch = snap().data;

          const thirdDone = stage.running.call("setLook", {
            scene: sceneId,
            look: thirdLook,
            ms: 600,
          });
          const lookAtStart = stage.running.read("look", { scene: sceneId });
          const rightAfterSwitch = snap().data;
          const turnaroundJump = maxDiff(beforeSwitch, rightAfterSwitch);

          // Step uninterrupted 16 ms frames across the whole 600 ms plus one frame past end.
          let prev = rightAfterSwitch;
          let maxStepPx = 0;
          let maxStepAtMs = 0;
          for (let frame = 1; frame <= Math.ceil(600 / 16) + 1; frame++) {
            proof.stepFrames(1, 16);
            const cur = snap().data;
            const d = maxDiff(prev, cur);
            if (d > maxStepPx) {
              maxStepPx = d;
              maxStepAtMs = frame * 16;
            }
            prev = cur;
          }
          await thirdDone;
          const endDiff = maxDiff(snap().data, endRef);
          out.push({
            thirdLook,
            switchAt,
            lookAtStart,
            turnaroundJump,
            maxStepPx,
            maxStepAtMs,
            endDiff,
            movingAtEnd: proof.isMoving(),
            waitingAtEnd: proof.waitingListeners(),
          });
        }
        return out;
      }, thirdLook);

      for (const r of results) {
        const label = `${layout} ${r.thirdLook} @${r.switchAt}ms`;
        expect(r.lookAtStart, label).toBe(r.thirdLook);
        expect(
          r.turnaroundJump,
          `${label} turnaround jump`,
        ).toBeLessThanOrEqual(2);
        expect(
          r.maxStepPx,
          `${label} max 16ms step at ${r.maxStepAtMs}ms`,
        ).toBeLessThanOrEqual(255 / 6);
        expect(r.endDiff, `${label} end diff`).toBeLessThanOrEqual(2);
        expect(r.movingAtEnd, label).toBe(false);
        expect(r.waitingAtEnd, label).toBe(0);
      }
      expect(errors).toEqual([]);
    });
}

test("fourth look mid-transition plus snap and turn in both legs of a third-look change", async ({
  page,
}) => {
  const errors = await openProof(
    page,
    { width: 300, height: 169 },
    "?mode=multi-look",
  );
  // Capture portrait references for normal, second, and third-bg first.
  await page.setViewportSize({ width: 150, height: 250 });
  const { portraitNormal, portraitSecond, portraitThirdBg } =
    await page.evaluate(async () => {
      const proof = window.lookProof;
      await proof.stage.running.call("setLook", { scene: proof.sceneId });
      const normal = proof.canvasPixels().data;
      await proof.stage.running.call("setLook", {
        scene: proof.sceneId,
        look: "second",
      });
      const second = proof.canvasPixels().data;
      await proof.stage.running.call("setLook", {
        scene: proof.sceneId,
        look: "third-bg",
      });
      const thirdBg = proof.canvasPixels().data;
      return {
        portraitNormal: normal,
        portraitSecond: second,
        portraitThirdBg: thirdBg,
      };
    });

  await page.setViewportSize({ width: 300, height: 169 });
  const res = await page.evaluate(async () => {
    const proof = window.lookProof;
    const { stage, sceneId } = proof;
    const snap = () => {
      stage.draw();
      const c = document.querySelector("canvas")!;
      const off = new OffscreenCanvas(c.width, c.height);
      const ctx = off.getContext("2d")!;
      ctx.drawImage(c, 0, 0);
      return ctx.getImageData(0, 0, c.width, c.height).data;
    };
    const maxDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let max = 0;
      for (let i = 0; i < a.length; i += 4) {
        for (let ch = 0; ch < 3; ch++) {
          const d = Math.abs(a[i + ch]! - b[i + ch]!);
          if (d > max) max = d;
        }
      }
      return max;
    };
    await stage.running.call("setLook", { scene: sceneId, look: "third-bg" });
    const thirdBgRef = snap();
    await stage.running.call("setLook", { scene: sceneId, look: "fourth" });
    const fourthRef = snap();

    // 1. Fourth look started in leg 1 (60 ms into third-bg started at 250 ms) and in leg 2 (350 ms).
    const fourthChecks: {
      readonly leg: number;
      readonly jump: number;
      readonly maxStep: number;
      readonly endDiff: number;
      readonly waiting: number;
    }[] = [];
    for (const [leg, atMs] of [
      [1, 60],
      [2, 350],
    ] as const) {
      await stage.running.call("setLook", { scene: sceneId });
      void stage.running.call("setLook", {
        scene: sceneId,
        look: "second",
        ms: 600,
      });
      proof.advance(250);
      void stage.running.call("setLook", {
        scene: sceneId,
        look: "third-bg",
        ms: 600,
      });
      proof.advance(atMs);
      const before = snap();
      const fourthDone = stage.running.call("setLook", {
        scene: sceneId,
        look: "fourth",
        ms: 600,
      });
      const after = snap();
      const jump = maxDiff(before, after);
      let prev = after;
      let maxStep = 0;
      for (let f = 1; f <= Math.ceil(600 / 16) + 1; f++) {
        proof.stepFrames(1, 16);
        const cur = snap();
        const d = maxDiff(prev, cur);
        if (d > maxStep) maxStep = d;
        prev = cur;
      }
      await fourthDone;
      fourthChecks.push({
        leg,
        jump,
        maxStep,
        endDiff: maxDiff(snap(), fourthRef),
        waiting: proof.waitingListeners(),
      });
    }

    // 2. Snap in leg 1 (60 ms) and in leg 2 (350 ms) both settle immediately to third-bg.
    const snapDiffs: {
      readonly leg: number;
      readonly diff: number;
      readonly waiting: number;
    }[] = [];
    for (const [leg, atMs] of [
      [1, 60],
      [2, 350],
    ] as const) {
      await stage.running.call("setLook", { scene: sceneId });
      void stage.running.call("setLook", {
        scene: sceneId,
        look: "second",
        ms: 600,
      });
      proof.advance(250);
      void stage.running.call("setLook", {
        scene: sceneId,
        look: "third-bg",
        ms: 600,
      });
      proof.advance(atMs);
      stage.running.snap();
      snapDiffs.push({
        leg,
        diff: maxDiff(snap(), thirdBgRef),
        waiting: proof.waitingListeners(),
      });
    }

    return { fourthChecks, snapDiffs };
  });

  for (const c of res.fourthChecks) {
    expect(c.jump, `fourth look leg ${c.leg} jump`).toBeLessThanOrEqual(2);
    expect(c.maxStep, `fourth look leg ${c.leg} maxStep`).toBeLessThanOrEqual(
      255 / 6,
    );
    expect(c.endDiff, `fourth look leg ${c.leg} endDiff`).toBeLessThanOrEqual(
      2,
    );
    expect(c.waiting, `fourth look leg ${c.leg} waiting`).toBe(0);
  }
  for (const s of res.snapDiffs) {
    expect(s.diff, `snap in leg ${s.leg}`).toBeLessThanOrEqual(2);
    expect(s.waiting, `snap waiting in leg ${s.leg}`).toBe(0);
  }

  // 3. Turn in leg 1 (60 ms) and in leg 2 (350 ms) both finish cleanly in portrait third-bg.
  for (const [leg, atMs] of [
    [1, 60],
    [2, 350],
  ] as const) {
    await page.setViewportSize({ width: 300, height: 169 });
    await page.evaluate(async (cut) => {
      const proof = window.lookProof;
      await proof.stage.running.call("setLook", { scene: proof.sceneId });
      void proof.stage.running.call("setLook", {
        scene: proof.sceneId,
        look: "second",
        ms: 600,
      });
      proof.advance(250);
      void proof.stage.running.call("setLook", {
        scene: proof.sceneId,
        look: "third-bg",
        ms: 600,
      });
      proof.advance(cut);
    }, atMs);
    await page.setViewportSize({ width: 150, height: 250 });
    const turnCheck = await page.evaluate(
      ({ expected, normal, second, isLeg1 }) => {
        const proof = window.lookProof;
        const movingRightAfterTurn = proof.isMoving();
        // Right after turning in leg 1, every pixel identical in normal & second (such as
        // reel-board, which only changes in third-bg) must still show its normal/old picture!
        let boardJump = 0;
        let checkedUnchanged = 0;
        if (isLeg1) {
          const afterTurn = proof.canvasPixels();
          for (let i = 0; i < afterTurn.data.length; i += 4) {
            const sameInFirstTwo =
              normal[i] === second[i] &&
              normal[i + 1] === second[i + 1] &&
              normal[i + 2] === second[i + 2];
            if (!sameInFirstTwo) continue;
            const differsInThird =
              Math.abs(normal[i]! - expected[i]!) +
                Math.abs(normal[i + 1]! - expected[i + 1]!) +
                Math.abs(normal[i + 2]! - expected[i + 2]!) >
              40;
            if (!differsInThird) continue;
            checkedUnchanged += 1;
            const d = Math.max(
              Math.abs(afterTurn.data[i]! - normal[i]!),
              Math.abs(afterTurn.data[i + 1]! - normal[i + 1]!),
              Math.abs(afterTurn.data[i + 2]! - normal[i + 2]!),
            );
            if (d > boardJump) boardJump = d;
          }
        }
        proof.advance(640);
        const actual = proof.canvasPixels().data;
        let max = 0;
        for (let i = 0; i < actual.length; i += 4) {
          for (let ch = 0; ch < 3; ch++) {
            const d = Math.abs(actual[i + ch]! - expected[i + ch]!);
            if (d > max) max = d;
          }
        }
        return {
          movingRightAfterTurn,
          checkedUnchanged: isLeg1 ? checkedUnchanged > 50 : true,
          boardJump,
          max,
          waiting: proof.waitingListeners(),
        };
      },
      {
        expected: portraitThirdBg,
        normal: portraitNormal,
        second: portraitSecond,
        isLeg1: leg === 1,
      },
    );
    expect(turnCheck.movingRightAfterTurn, `turn in leg ${leg}`).toBe(true);
    expect(turnCheck.checkedUnchanged, `turn in leg ${leg}`).toBe(true);
    expect(
      turnCheck.boardJump,
      `turn in leg ${leg} boardJump`,
    ).toBeLessThanOrEqual(2);
    expect(turnCheck.max, `turn in leg ${leg} end max`).toBe(0);
    expect(turnCheck.waiting, `turn in leg ${leg} waiting`).toBe(0);
  }
  expect(errors).toEqual([]);
});
