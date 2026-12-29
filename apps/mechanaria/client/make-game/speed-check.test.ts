import type {
  MeterSnapshot,
  MovementStretch,
} from "mechanaria-engine-core/systems/clock";
import type { CheckPlan } from "mechanaria-engine-core/wire";
import { describe, expect, it } from "vitest";
import { runPart1Screen, runPart2GamePass } from "./speed-check.ts";
import { exitCodeForResult } from "./speed-metrics.ts";

function smoothStretch(
  startMs: number,
  durationMs: number,
  fps = 60,
): MovementStretch {
  const step = 1000 / fps;
  const count = Math.floor(durationMs / step);
  return {
    startMs,
    endMs: startMs + durationMs,
    frames: Array.from({ length: count }, (_, i) => ({
      startMs: startMs + i * step,
      endMs: startMs + i * step + 3,
      workMs: 3,
      drawn: true,
    })),
  };
}

const plan: CheckPlan = {
  moments: [
    { name: "spin", round: "loss" },
    { name: "big-win", round: "big-win" },
    { name: "next-spin", round: "loss" },
  ],
  omitted: [],
};

const cleanRest: MeterSnapshot = {
  stretches: [],
  restDraws: 0,
  totalDraws: 0,
  hiddenDuring: false,
};

describe("speed-check command runner (Faults 2, 3, 4, 7)", () => {
  it("Fault 3: passes hiddenDuring from all 3 hidden attempts into analysis -> no-judgement + exit code 1", async () => {
    let calls = 0;
    const res = await runPart1Screen({
      plan: { moments: [{ name: "spin", round: "loss" }], omitted: [] },
      rafFps: 60,
      probe: {
        maxFrameRate: () => Promise.resolve(undefined),
        sharpness: () => Promise.resolve(1.5),
        measureRest: () => Promise.resolve(cleanRest),
        resetMeter: () => Promise.resolve(),
        playRound: () => {
          calls++;
          return Promise.resolve({
            stretches: [smoothStretch(0, 2000, 60)],
            restDraws: 0,
            totalDraws: 120,
            hiddenDuring: true,
          });
        },
      },
    });
    expect(calls).toBe(3);
    expect(res.kind).toBe("report");
    if (res.kind === "report") {
      expect(res.report.status).toBe("no-judgement");
      expect(res.report.exhaustedRetries).toBe(true);
      expect(
        exitCodeForResult(res.report.status, res.report.exhaustedRetries),
      ).toBe(1);
    }
  });

  it("Fault 3: retries hidden rest up to 3 times and reports no-judgement + exit code 1", async () => {
    let restCalls = 0;
    const res = await runPart1Screen({
      plan: { moments: [{ name: "spin", round: "loss" }], omitted: [] },
      rafFps: 60,
      probe: {
        maxFrameRate: () => Promise.resolve(undefined),
        sharpness: () => Promise.resolve(1.5),
        measureRest: () => {
          restCalls++;
          return Promise.resolve({
            stretches: [],
            restDraws: 0,
            totalDraws: 0,
            hiddenDuring: true,
          });
        },
        resetMeter: () => Promise.resolve(),
        playRound: () =>
          Promise.resolve({
            stretches: [smoothStretch(0, 2000, 60)],
            restDraws: 0,
            totalDraws: 120,
            hiddenDuring: false,
          }),
      },
    });
    expect(restCalls).toBe(3);
    expect(res.kind).toBe("report");
    if (res.kind === "report") {
      expect(res.report.status).toBe("no-judgement");
      expect(res.report.exhaustedRetries).toBe(true);
      expect(
        exitCodeForResult(res.report.status, res.report.exhaustedRetries),
      ).toBe(1);
    }
  });

  it("Fault 2: turns still-moving timeout into no-judgement instead of passing", async () => {
    const res = await runPart1Screen({
      plan: { moments: [{ name: "big-win", round: "big-win" }], omitted: [] },
      rafFps: 60,
      probe: {
        maxFrameRate: () => Promise.resolve(undefined),
        sharpness: () => Promise.resolve(1.5),
        measureRest: () => Promise.resolve(cleanRest),
        resetMeter: () => Promise.resolve(),
        playRound: () =>
          Promise.reject(new Error("no judgement: still moving after 5 s")),
      },
    });
    expect(res.kind).toBe("still-moving");
  });

  it("Fault 7: command uses the game's maxFrameRate (< 60) rather than fixing target at 60", async () => {
    const requestedRounds: string[] = [];
    const res = await runPart1Screen({
      plan,
      rafFps: 60,
      probe: {
        maxFrameRate: () => Promise.resolve(45),
        sharpness: () => Promise.resolve(1.5),
        measureRest: () => Promise.resolve(cleanRest),
        resetMeter: () => Promise.resolve(),
        playRound: (_ms, options) => {
          requestedRounds.push(options.roundName);
          return Promise.resolve({
            stretches: [smoothStretch(0, 2000, 45)],
            restDraws: 0,
            totalDraws: 90,
            hiddenDuring: false,
          });
        },
      },
    });
    expect(requestedRounds).toEqual(["loss", "big-win", "loss"]);
    expect(res.kind).toBe("report");
    if (res.kind === "report") {
      expect(res.targetFps).toBe(45);
      expect(res.report.status).toBe("pass");
    }
  });

  it("Fault 7: Part 2 locks sharpness before measuring rest and rounds, and passes round names", async () => {
    const events: string[] = [];
    const res = await runPart2GamePass({
      plan,
      probe: {
        setSharpnessLocked: (locked) => {
          events.push(`lock:${String(locked)}`);
          return Promise.resolve();
        },
        canvasInfo: () => Promise.resolve({ renderer: "SwiftShader" }),
        snapshotMeter: () => Promise.resolve(cleanRest),
        measureContinuousRest: () => {
          events.push("rest");
          return Promise.resolve({
            frames: 40,
            elapsedMs: 2000,
            fps: 20,
            width: 899,
            height: 1946,
          });
        },
        playContinuousRound: (_ms, options) => {
          events.push(
            `continuous:${options.roundName}:still=${String(options.waitForStillAfter)}`,
          );
          return Promise.resolve({
            drawTimes: Array.from({ length: 30 }, (_, i) => i * 50),
            startMs: 0,
            endMs: 1500,
            width: 899,
            height: 1946,
          });
        },
        playRound: (_ms, options) => {
          events.push(`round:${options.roundName}`);
          return Promise.resolve(cleanRest);
        },
      },
    });
    expect(events[0]).toBe("lock:true");
    expect(events).toEqual([
      "lock:true",
      "rest",
      "round:loss",
      "continuous:big-win:still=true",
      "round:loss",
    ]);
    expect(res.restCanvasLabel).toBe("899x1946");
    expect(res.peakCanvasLabel).toBe("899x1946");
  });
});
