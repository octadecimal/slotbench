import type { ModelReader } from "mechanaria-engine-core/contract";
import { createFrameMeter } from "mechanaria-engine-core/systems/clock";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachSpeedProbe,
  type ProbeDocument,
  type ProbeStage,
  type SpeedProbeApi,
} from "./speed-probe.ts";
import { playMoment, type SpinWindow } from "./speed-runner.ts";

function fakeModel(initial = "idle") {
  let lifecycle = initial;
  const listeners = new Set<() => void>();
  const reader: ModelReader = {
    read(field) {
      if (field === "lifecycle") return lifecycle;
      return null;
    },
    subscribe(_fields, listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    reader,
    setLifecycle: (next: string) => {
      lifecycle = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

function fakeWindowAndPage() {
  const listeners = new Set<() => void>();
  class FakeKeyEvent extends Event {
    readonly key: string;
    readonly code: string;
    constructor(
      type: string,
      init: {
        readonly key: string;
        readonly code: string;
        readonly bubbles: boolean;
      },
    ) {
      super(type, init);
      this.key = init.key;
      this.code = init.code;
    }
  }
  const win: SpinWindow & { __mechanariaSpeedProbe?: SpeedProbeApi } = {
    KeyboardEvent: FakeKeyEvent,
    dispatchEvent: () => {
      for (const fn of [...listeners]) fn();
      return true;
    },
  };
  const page: ProbeDocument = {
    defaultView: win,
    querySelector: () => null,
  };
  return {
    win,
    page,
    onSpin: (fn: () => void) => {
      listeners.add(fn);
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("speed-runner & speed-probe", () => {
  it("A2: waits for post-idle movement (e.g. 700 ms box fade-out) when waitForStillAfter is true", async () => {
    let now = 1000;
    const meter = createFrameMeter(() => now);
    const stopRecord = meter.record();
    const model = fakeModel("idle");
    const env = fakeWindowAndPage();

    let resolved = false;
    env.onSpin(() => {
      model.setLifecycle("playing");
      meter.onMovingChange(true, now);
      for (let i = 0; i < 30; i++) {
        meter.onStageDraw();
        meter.onClockFrame({ startMs: now, endMs: now + 3, moving: true });
        now += 16;
      }
      // Round returns to idle, but box fade-out is STILL moving!
      model.setLifecycle("idle");
    });

    const momentPromise = playMoment({
      win: env.win,
      model: model.reader,
      stage: { meter },
      timeoutMs: 5000,
      waitForStillAfter: true,
    }).then((snap) => {
      resolved = true;
      return snap;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(false);

    // Slow 700 ms fade-out (only drawing every 2nd picture)
    for (let i = 0; i < 42; i++) {
      if (i % 2 === 0) meter.onStageDraw();
      meter.onClockFrame({ startMs: now, endMs: now + 3, moving: true });
      now += 16;
    }
    meter.onMovingChange(false, now);

    const snap = await momentPromise;
    expect(resolved).toBe(true);
    expect(snap.stretches).toHaveLength(1);
    expect(snap.stretches[0]!.frames).toHaveLength(72);
    stopRecord();
  });

  it("A3: playContinuousRound counts at most 1 picture per browser frame even when already moving", async () => {
    let now = 0;
    const meter = createFrameMeter(() => now);
    const model = fakeModel("idle");
    const env = fakeWindowAndPage();
    let stageDraws = 0;
    const stage: ProbeStage = {
      meter,
      draw: () => {
        stageDraws++;
        meter.onStageDraw();
      },
      sharpness: () => 1.5,
      maxFrameRate: undefined,
      setSharpnessLocked: () => {},
    };

    // A clip is ALREADY moving before playContinuousRound begins!
    meter.onMovingChange(true, now);

    const rafQueue: ((t: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    const detach = attachSpeedProbe({
      page: env.page,
      model: model.reader,
      stage,
    });
    const probe = env.win.__mechanariaSpeedProbe!;

    env.onSpin(() => {
      model.setLifecycle("playing");
    });

    const roundPromise = probe.playContinuousRound(5000);
    await Promise.resolve();

    // Drive 60 browser animation frames where the already-moving clock renders every frame.
    for (let i = 0; i < 60; i++) {
      now += 16;
      const batch = rafQueue.splice(0);
      for (const cb of batch) cb(now);
      meter.onStageDraw();
      meter.onClockFrame({ startMs: now, endMs: now + 3, moving: true });
    }
    model.setLifecycle("idle");

    const res = await roundPromise;
    expect(res.drawTimes).toHaveLength(60);
    expect(stageDraws).toBe(0);
    detach();
  });
});
