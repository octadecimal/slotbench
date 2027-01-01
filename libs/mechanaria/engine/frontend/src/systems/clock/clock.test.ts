import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createClock } from "./index.ts";

const frameTime = 16;
const nextFrame = () => vi.advanceTimersByTime(frameTime);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("requestAnimationFrame", (run: () => void) =>
    setTimeout(run, frameTime),
  );
  vi.stubGlobal("cancelAnimationFrame", clearTimeout);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("runs a wait once, and calls one off", () => {
  const { system, running } = createClock();
  const start = system.now();
  const ran: number[] = [];
  system.after(100, () => ran.push(system.now() - start));
  system.after(50, () => ran.push(-1))();
  vi.advanceTimersByTime(300);
  expect(ran).toEqual([100]);
  expect(running.read("now")).toBe(start + 300);
});

it("gives each listener every frame until it stops", () => {
  const { system } = createClock();
  const ran: string[] = [];
  const stopFirst = system.eachFrame(() => ran.push("first"));
  const stopSecond = system.eachFrame(() => {
    ran.push("second");
    stopFirst();
  });
  nextFrame();
  nextFrame();
  expect(ran).toEqual(["first", "second", "second"]);
  stopSecond();
  nextFrame();
  expect(vi.getTimerCount()).toBe(0);
  system.eachFrame(() => ran.push("later"));
  nextFrame();
  expect(ran.at(-1)).toBe("later");
});

it("asks for one frame at a time when a listener stops and another starts", () => {
  const { system } = createClock();
  const stop = system.eachFrame(() => {});
  stop();
  let frames = 0;
  system.eachFrame(() => frames++);
  nextFrame();
  expect(frames).toBe(1);
});

it("runs nothing after it was stopped", () => {
  const { system, stop } = createClock();
  const ran: string[] = [];
  const start = () => {
    system.after(50, () => ran.push("wait"));
    system.eachFrame(() => ran.push("frame"));
  };
  start();
  stop();
  expect(vi.getTimerCount()).toBe(0);
  start();
  expect(vi.getTimerCount()).toBe(0);
  vi.advanceTimersByTime(300);
  expect(ran).toEqual([]);
  stop();
});

it("can be stopped by a listener, in the middle of a frame", () => {
  const { system, stop } = createClock();
  const ran: string[] = [];
  system.eachFrame(() => {
    ran.push("first");
    stop();
  });
  system.eachFrame(() => ran.push("second"));
  nextFrame();
  nextFrame();
  expect(ran).toEqual(["first"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("waits longer than a timer of the page can", () => {
  const { system } = createClock();
  const month = 30 * 24 * 60 * 60 * 1000;
  const start = system.now();
  const ran: number[] = [];
  system.after(month, () => ran.push(system.now() - start));
  const callOff = system.after(month, () => ran.push(-1));
  vi.advanceTimersByTime(month - 1);
  expect(ran).toEqual([]);
  // It is called off after its first timer ran out.
  callOff();
  vi.advanceTimersByTime(1);
  expect(ran).toEqual([month]);
  expect(vi.getTimerCount()).toBe(0);
  system.after(month, () => ran.push(-2));
  vi.advanceTimersByTime(month - 1);
  expect(vi.getTimerCount()).toBe(1);
});

it("runs afterFrame in the same frame after eachFrame listeners and microtasks", async () => {
  const queue: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    queue.push(run);
    return queue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue[id - 1] = () => {};
  });
  const { system } = createClock();
  const order: string[] = [];
  expect(system.afterFrame?.(() => order.push("outside"))).toBeUndefined();

  system.eachFrame(() => {
    order.push("listener");
    system.afterFrame?.(() => order.push("draw"));
    void (async () => {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
      order.push("after-10-awaits");
      // Still in the same frame while microtasks drain before the second rAF.
      expect(system.afterFrame?.(() => order.push("late"))).toBeDefined();
    })();
  });
  // A callback requested after the clock's two runs in the same frame after drawing.
  requestAnimationFrame(() => order.push("observer"));

  // Run one browser frame: each queued callback in order, draining microtasks after each.
  const frame = queue.splice(0);
  for (const run of frame) {
    run();
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  }
  expect(order).toEqual([
    "listener",
    "after-10-awaits",
    "draw",
    "late",
    "observer",
  ]);
  // Outside the frame again after the second callback ran.
  expect(
    system.afterFrame?.(() => order.push("outside-after")),
  ).toBeUndefined();
});

it("gives afterFrame the exact time sampled for that frame even if time advances during the frame", async () => {
  const queue: (() => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
    queue.push(run);
    return queue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue[id - 1] = () => {};
  });
  const { system } = createClock();
  let frameTime = -1;
  let drawTime: number | undefined;
  system.eachFrame((t) => {
    frameTime = t;
    system.afterFrame?.((at) => {
      drawTime = at;
    });
  });
  system.eachFrame(() => {
    // Another listener advances time before afterFrame runs.
    vi.setSystemTime(Date.now() + 15);
  });
  const frame = queue.splice(0);
  for (const run of frame) {
    run();
    await Promise.resolve();
  }
  expect(drawTime).toBe(frameTime);
});

it("A5: includes microtask work queued after afterFrame when observed, and skips 3rd rAF without observers", async () => {
  const queue: ((t: number) => void)[] = [];
  let fakeNow = 1000;
  vi.stubGlobal("requestAnimationFrame", (run: (t: number) => void) => {
    queue.push(run);
    return queue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue[id - 1] = () => {};
  });
  vi.spyOn(performance, "now").mockImplementation(() => fakeNow);

  const { system, stop } = createClock();
  // Without observers: only 2 rAF callbacks queued.
  const stopListen = system.eachFrame(() => {});
  expect(queue).toHaveLength(2);
  stopListen();
  queue.length = 0;

  // With a frame observer: 3rd rAF callback runs after microtasks of afterFrame.
  const observed: { startMs: number; endMs: number }[] = [];
  const stopObserve = system.observeFrames?.((f) =>
    observed.push({ startMs: f.startMs, endMs: f.endMs }),
  );
  system.eachFrame(() => {
    system.afterFrame?.(() => {
      fakeNow += 2; // drawing took 2 ms
      void Promise.resolve().then(() => {
        fakeNow += 20; // post-draw microtask took 20 ms
      });
    });
  });
  expect(queue).toHaveLength(3);

  const batch = queue.splice(0);
  for (const run of batch) {
    run(fakeNow);
    for (let i = 0; i < 5; i++) await Promise.resolve();
  }
  expect(observed).toHaveLength(1);
  expect(observed[0]!.endMs - observed[0]!.startMs).toBe(22);
  stopObserve?.();
  stop();
});

it("limits frame listeners and afterFrame to maxFrameRate on a 144 Hz screen", () => {
  const screenStep = 1000 / 144;
  let screenTick = 0;
  const queue: ((t: number) => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: (t: number) => void) => {
    queue.push(run);
    return queue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue[id - 1] = () => {};
  });

  const { system, stop } = createClock({ maxFrameRate: 60 });
  const runTicks: number[] = [];
  const afterTicks: number[] = [];
  system.eachFrame(() => {
    runTicks.push(screenTick);
    system.afterFrame?.(() => afterTicks.push(screenTick));
  });

  // Simulate 3 seconds at 144 Hz.
  for (let i = 0; i < 432; i++) {
    screenTick = i;
    const t = i * screenStep;
    const frame = queue.splice(0);
    for (const run of frame) run(t);
  }
  stop();

  expect(afterTicks).toEqual(runTicks);
  for (let sec = 0; sec < 3; sec++) {
    const startTick = Math.round((sec * 1000) / screenStep);
    const endTick = Math.round(((sec + 1) * 1000) / screenStep);
    const count = runTicks.filter((k) => k >= startTick && k < endTick).length;
    expect(count).toBeGreaterThanOrEqual(59);
    expect(count).toBeLessThanOrEqual(60);
  }
  for (let i = 1; i < runTicks.length; i++) {
    expect(runTicks[i]! - runTicks[i - 1]!).toBeLessThanOrEqual(3);
  }
});

it("stops moving when the last listener unsubscribes on a skipped frame", () => {
  const queue: ((t: number) => void)[] = [];
  vi.stubGlobal("requestAnimationFrame", (run: (t: number) => void) => {
    queue.push(run);
    return queue.length;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    queue[id - 1] = () => {};
  });

  const { system, stop } = createClock({ maxFrameRate: 60 });
  const moving: boolean[] = [];
  system.observeMoving?.((m) => moving.push(m));
  const unsub = system.eachFrame(() => {});

  // First frame at t = 0 sets due = 1000 / 60 (~16.67 ms).
  const first = queue.splice(0);
  for (const run of first) run(0);

  // Second frame at t = 8 is skipped; unsubscribe before its after() runs.
  const second = queue.splice(0);
  second[0]?.(8);
  unsub();
  second[1]?.(8);

  expect(moving).toEqual([true, false]);
  stop();
});

it("says when all that still runs is movement that rests", () => {
  const { system } = createClock();
  const heard: boolean[] = [];
  system.observeRestOnly!((only) => heard.push(only));
  const stopLoop = system.eachFrame(() => {}, { atRest: true });
  expect(heard).toEqual([true]);
  const stopOther = system.eachFrame(() => {});
  expect(heard).toEqual([true, false]);
  stopOther();
  expect(heard).toEqual([true, false, true]);
  stopLoop();
  expect(heard).toEqual([true, false, true, false]);
});
