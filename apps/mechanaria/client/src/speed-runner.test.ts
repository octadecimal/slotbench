import type { ModelReader } from "mechanaria-engine-core/contract";
import { createFrameMeter } from "mechanaria-engine-core/systems/clock";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachSpeedProbe,
  type ProbeDocument,
  type ProbeStage,
  type SpeedProbeApi,
} from "./speed-probe.ts";
import {
  measureScreenRate,
  playGameHref,
  playMoment,
  waitForStill,
  type SpinWindow,
} from "./speed-runner.ts";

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

    const roundPromise = probe.playContinuousRound(5000, {
      movingAtRest: true,
    });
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

  it("Fault 1: playContinuousRound never double-counts frame 60 when a clip callback runs before pump and stops on frame 60", async () => {
    let now = 1000;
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

    const rafQueue: ((t: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
      rafQueue.push(cb);
      return rafQueue.length;
    });

    // Clip is ALREADY registered before playContinuousRound schedules `pump`.
    meter.onMovingChange(true, now);

    const detach = attachSpeedProbe({
      page: env.page,
      model: model.reader,
      stage,
    });
    const probe = env.win.__mechanariaSpeedProbe!;

    env.onSpin(() => {
      model.setLifecycle("playing");
    });

    const roundPromise = probe.playContinuousRound(5000, {
      movingAtRest: true,
    });
    await Promise.resolve();

    // Drive 60 browser animation frames where the clip's clock runs BEFORE `pump`
    // in every frame, and on frame 60 the clip stops (moving -> false) before `pump` runs!
    for (let i = 1; i <= 60; i++) {
      now += 16;
      const frameTime = now;
      // 1. Clock runs first in this animation frame:
      meter.onStageDraw();
      meter.onClockFrame({
        startMs: frameTime,
        endMs: frameTime + 2,
        moving: true,
      });
      if (i === 60) {
        meter.onMovingChange(false, frameTime + 2);
      }
      // 2. Then `pump` runs in the SAME animation frame with the same browser timestamp:
      const batch = rafQueue.splice(0);
      for (const cb of batch) cb(frameTime);
    }
    model.setLifecycle("idle");

    const res = await roundPromise;
    expect(res.drawTimes).toHaveLength(60);
    expect(stageDraws).toBe(0);
    detach();
  });

  it("Fault 1b: playContinuousRound never double-counts when pump draws first and a clock frame also completes on the same rafTime", async () => {
    let now = 1000;
    const meter = createFrameMeter(() => now);
    const model = fakeModel("idle");
    const env = fakeWindowAndPage();
    const stage: ProbeStage = {
      meter,
      draw: () => {
        meter.onStageDraw();
      },
      sharpness: () => 1.5,
      maxFrameRate: undefined,
      setSharpnessLocked: () => {},
    };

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

    // Frame 1: pump runs while not moving (draws + records), then a clip starts and
    // finishes a drawn frame with the SAME browser rafTime.
    now += 16;
    const frameTime = now;
    for (const cb of rafQueue.splice(0)) cb(frameTime);
    meter.onMovingChange(true, frameTime);
    meter.onStageDraw();
    meter.onClockFrame({
      startMs: frameTime,
      endMs: frameTime + 2,
      moving: true,
      rafTime: frameTime,
    });
    meter.onMovingChange(false, frameTime + 2);
    model.setLifecycle("idle");

    const res = await roundPromise;
    expect(res.drawTimes).toHaveLength(1);
    detach();
  });

  it("Fault 2a: playContinuousRound keeps measuring through post-idle fade-out until movement stops", async () => {
    let now = 1000;
    const meter = createFrameMeter(() => now);
    const model = fakeModel("idle");
    const env = fakeWindowAndPage();
    const stage: ProbeStage = {
      meter,
      draw: () => {
        meter.onStageDraw();
      },
      sharpness: () => 1.5,
      maxFrameRate: undefined,
      setSharpnessLocked: () => {},
    };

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

    let resolved = false;
    env.onSpin(() => {
      model.setLifecycle("playing");
      meter.onMovingChange(true, now);
    });

    const roundPromise = probe.playContinuousRound(5000).then((r) => {
      resolved = true;
      return r;
    });
    await Promise.resolve();

    // 20 frames during active round, then round returns to idle while fade continues.
    for (let i = 0; i < 20; i++) {
      now += 16;
      meter.onStageDraw();
      meter.onClockFrame({ startMs: now, endMs: now + 2, moving: true });
      for (const cb of rafQueue.splice(0)) cb(now);
    }
    model.setLifecycle("idle");
    await Promise.resolve();
    await Promise.resolve();
    expect(resolved).toBe(false);

    // 10 more frames during post-idle fade-out before movement finally stops.
    for (let i = 0; i < 10; i++) {
      now += 16;
      meter.onStageDraw();
      meter.onClockFrame({ startMs: now, endMs: now + 2, moving: true });
      for (const cb of rafQueue.splice(0)) cb(now);
    }
    meter.onMovingChange(false, now);

    const res = await roundPromise;
    expect(resolved).toBe(true);
    expect(res.drawTimes).toHaveLength(30);
    detach();
  });

  it("waits only for what does not rest, and still reports other movement", async () => {
    const meter = createFrameMeter(() => 1000);
    meter.onMovingChange(true, 1000);
    const still = waitForStill({ meter }, 1000);
    // An open reel's loop is all that goes on.
    meter.onRestOnlyChange(true, 1000);
    await expect(still).resolves.toBeUndefined();
    meter.onRestOnlyChange(false, 1000);
    await expect(waitForStill({ meter }, 20)).rejects.toThrow(/still moving/);
  });

  it("Fault 2b: waitForStill rejects with no-judgement error when still moving after timeout", async () => {
    const now = 1000;
    const meter = createFrameMeter(() => now);
    meter.onMovingChange(true, now);
    await expect(waitForStill({ meter }, 20)).rejects.toThrow(
      /no judgement: still moving after/i,
    );
  });

  it("Fault 6: measureScreenRate measures between frames (exact 60 Hz, immune to 1 odd frame)", async () => {
    const queue: ((t: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
      queue.push(cb);
      return queue.length;
    });
    const origPerfNow = performance.now.bind(performance);
    let fakeNow = 5000;
    vi.spyOn(performance, "now").mockImplementation(() => fakeNow);

    try {
      // Simulate calling measureScreenRate 2 ms before the first vsync at exact 60.00 Hz.
      const p1 = measureScreenRate(1000);
      fakeNow += 2;
      for (let i = 0; i < 65 && queue.length > 0; i++) {
        const batch = queue.splice(0);
        for (const cb of batch) cb(fakeNow);
        fakeNow += 1000 / 60;
      }
      const exact60 = await p1;
      expect(exact60).toBeGreaterThan(59.9);
      expect(exact60).toBeLessThan(60.1);

      // Now include one odd 80 ms hiccup frame among 60 Hz frames; rate must stay 60.00 Hz.
      const p2 = measureScreenRate(1000);
      fakeNow += 1;
      for (let i = 0; i < 65 && queue.length > 0; i++) {
        const batch = queue.splice(0);
        for (const cb of batch) cb(fakeNow);
        fakeNow += i === 10 ? 80 : 1000 / 60;
      }
      const withGlitch = await p2;
      expect(withGlitch).toBeGreaterThan(59.9);
      expect(withGlitch).toBeLessThan(60.1);
    } finally {
      vi.spyOn(performance, "now").mockImplementation(origPerfNow);
    }
  });

  it("Round 4 Point 2a: measureScreenRate restarts after a 2 s hidden pause right after frame 1 and reports 60 Hz", async () => {
    const queue: ((t: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
      queue.push(cb);
      return queue.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {});

    const visListeners = new Set<() => void>();
    let hidden = false;
    vi.stubGlobal("document", {
      get hidden() {
        return hidden;
      },
      addEventListener(type: string, fn: () => void) {
        if (type === "visibilitychange") visListeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === "visibilitychange") visListeners.delete(fn);
      },
    });

    let fakeNow = 1000;
    const ratePromise = measureScreenRate(1000);

    // Frame 1 runs normally.
    for (const cb of queue.splice(0)) cb(fakeNow);

    // Immediately hidden for 2 full seconds.
    hidden = true;
    for (const fn of [...visListeners]) fn();
    fakeNow += 2000;

    // Visible again, followed by perfect 60 Hz frames.
    hidden = false;
    for (const fn of [...visListeners]) fn();
    for (let i = 0; i < 70 && queue.length > 0; i++) {
      for (const cb of queue.splice(0)) cb(fakeNow);
      fakeNow += 1000 / 60;
    }

    const rate = await ratePromise;
    expect(rate).toBeGreaterThan(59.9);
    expect(rate).toBeLessThan(60.1);
  });

  it("Round 4 Point 2b: measureScreenRate rejects with no-judgement if 20 visible intervals never arrive", async () => {
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    vi.stubGlobal("document", {
      hidden: true,
      addEventListener: () => {},
      removeEventListener: () => {},
    });

    await expect(
      measureScreenRate(100, { minIntervals: 20, maxWaitMs: 40 }),
    ).rejects.toThrow(/no judgement/i);
  });

  it("Round 4 Point 1: playGameHref removes only `check` and keeps other query params and hash", () => {
    expect(playGameHref("http://127.0.0.1:5173/?check")).toBe(
      "http://127.0.0.1:5173/",
    );
    expect(playGameHref("http://127.0.0.1:5173/?fps=1&check&lang=en#top")).toBe(
      "http://127.0.0.1:5173/?fps=1&lang=en#top",
    );
  });
});
