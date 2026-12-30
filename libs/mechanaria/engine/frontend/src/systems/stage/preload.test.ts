import { describe, expect, it, vi } from "vitest";
import { runPreloadStep, runSyncPreloadStep } from "./preload.ts";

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
