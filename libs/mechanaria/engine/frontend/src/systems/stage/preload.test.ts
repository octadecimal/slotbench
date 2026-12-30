import { describe, expect, it, vi } from "vitest";
import {
  preloadOptionalResource,
  runPreloadStep,
  runSyncPreloadStep,
} from "./preload.ts";

describe("runPreloadStep", () => {
  it("returns the resolved value when a preload step succeeds", async () => {
    const warn = vi.fn();
    const sync = await runPreloadStep("sync step", () => 42, { warn });
    const asyncVal = await runPreloadStep(
      "async step",
      () => Promise.resolve("ok"),
      { warn },
    );
    expect(sync).toBe(42);
    expect(asyncVal).toBe("ok");
    expect(warn).not.toHaveBeenCalled();
  });

  it("warns and returns undefined when a preload step throws or rejects", async () => {
    const warn = vi.fn();
    const sync = await runPreloadStep(
      "broken sync preload",
      () => {
        throw new Error("boom");
      },
      { warn },
    );
    const rejected = await runPreloadStep(
      "broken async preload",
      () => Promise.reject(new Error("network down")),
      { warn },
    );
    expect(sync).toBeUndefined();
    expect(rejected).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls[0]?.[0]).toContain("broken sync preload");
    expect(warn.mock.calls[0]?.[0]).toContain("boom");
    expect(warn.mock.calls[1]?.[0]).toContain("broken async preload");
    expect(warn.mock.calls[1]?.[0]).toContain("network down");
  });

  it("warns and resolves after timeout when a preload step never answers", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      const pending = runPreloadStep(
        "hanging preload",
        () => new Promise<string>(() => {}),
        { timeoutMs: 250, warn },
      );
      await vi.advanceTimersByTimeAsync(250);
      await expect(pending).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).toContain("hanging preload");
      expect(warn.mock.calls[0]?.[0]).toContain("timed out");
    } finally {
      vi.useRealTimers();
    }
  });
  it("cancels and cleans up a late-arriving async result after timeout", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      const onLate = vi.fn();
      let resolveLate!: (value: string) => void;
      let sawCancelled = false;
      const pending = runPreloadStep(
        "slow preload",
        async (signal) => {
          const val = await new Promise<string>((resolve) => {
            resolveLate = resolve;
          });
          sawCancelled = signal.cancelled;
          return val;
        },
        { timeoutMs: 200, warn, onLate },
      );
      await vi.advanceTimersByTimeAsync(200);
      await expect(pending).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);

      resolveLate("late-resource");
      await Promise.resolve();
      await Promise.resolve();
      expect(sawCancelled).toBe(true);
      expect(onLate).toHaveBeenCalledWith("late-resource");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("preloadOptionalResource", () => {
  it("skips creating motion when its chunk arrives after timeout", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      let resolveChunk!: (mod: { readonly tag: string }) => void;
      const create = vi.fn(() => ({ destroy: vi.fn() }));
      const pending = preloadOptionalResource({
        label: "Animation disabled",
        load: () =>
          new Promise<{ readonly tag: string }>((resolve) => {
            resolveChunk = resolve;
          }),
        create,
        isStopped: () => false,
        timeoutMs: 100,
        warn,
      });
      await vi.advanceTimersByTimeAsync(100);
      await expect(pending).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);

      resolveChunk({ tag: "late" });
      await Promise.resolve();
      await Promise.resolve();
      expect(create).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips creating motion when its chunk arrives after stop()", async () => {
    let stopped = false;
    let resolveChunk!: (mod: { readonly tag: string }) => void;
    const destroy = vi.fn();
    const create = vi.fn(() => ({ destroy }));
    const pending = preloadOptionalResource({
      label: "Animation disabled",
      load: () =>
        new Promise<{ readonly tag: string }>((resolve) => {
          resolveChunk = resolve;
        }),
      create,
      isStopped: () => stopped,
      timeoutMs: 5_000,
    });
    stopped = true;
    resolveChunk({ tag: "after-stop" });
    await expect(pending).resolves.toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(destroy).not.toHaveBeenCalled();
  });

  it("destroys a resource if stop() happens while create() is running", async () => {
    let stopped = false;
    const destroy = vi.fn();
    const result = await preloadOptionalResource({
      label: "Animation disabled",
      load: () => Promise.resolve({ tag: "ok" }),
      create: () => {
        stopped = true;
        return { destroy };
      },
      isStopped: () => stopped,
      timeoutMs: 5_000,
    });
    expect(result).toBeUndefined();
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});

describe("runSyncPreloadStep", () => {
  it("returns value on success and warns without throwing on failure", () => {
    const warn = vi.fn();
    expect(runSyncPreloadStep("good", () => "ready", warn)).toBe("ready");
    expect(
      runSyncPreloadStep(
        "shader warmup",
        () => {
          throw new Error("context error");
        },
        warn,
      ),
    ).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain("shader warmup");
    expect(warn.mock.calls[0]?.[0]).toContain("context error");
  });
});
