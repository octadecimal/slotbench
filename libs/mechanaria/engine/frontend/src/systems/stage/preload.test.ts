import { afterEach, describe, expect, it, vi } from "vitest";
import { BuiltScene } from "@slotbench/scene";
import { Container, Sprite, type Texture } from "pixi.js";
import { readScene } from "../../scene/index.ts";
import { buildScene } from "./build-scene.ts";
import { runPreloadStep, runSyncPreloadStep } from "./preload.ts";
import { loadTextures } from "./textures.ts";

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

  it("emits no second warning when a timed-out preload step later rejects", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      let rejectLate!: (reason: Error) => void;
      const pending = runPreloadStep(
        "late-failing preload",
        () =>
          new Promise<string>((_, reject) => {
            rejectLate = reject;
          }),
        { timeoutMs: 150, warn },
      );
      await vi.advanceTimersByTimeAsync(150);
      await expect(pending).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);

      rejectLate(new Error("late network failure"));
      await Promise.resolve();
      await Promise.resolve();
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("motion preload late arrival handling", () => {
  it("skips creating motion when its chunk arrives after timeout or stop()", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      let resolveLate!: (mod: { readonly tag: string }) => void;
      let stopped = false;
      const create = vi.fn();
      const pending = runPreloadStep(
        "Animation disabled",
        async (signal) => {
          const mod = await new Promise<{ readonly tag: string }>((resolve) => {
            resolveLate = resolve;
          });
          return signal.cancelled || stopped ? undefined : mod;
        },
        { timeoutMs: 100, warn },
      );
      await vi.advanceTimersByTimeAsync(100);
      const result = await pending;
      if (result && !stopped) create(result);
      expect(result).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);

      resolveLate({ tag: "late" });
      await Promise.resolve();
      await Promise.resolve();
      expect(create).not.toHaveBeenCalled();

      let resolveAfterStop!: (mod: { readonly tag: string }) => void;
      const pending2 = runPreloadStep(
        "Animation disabled",
        async (signal) => {
          const mod = await new Promise<{ readonly tag: string }>((resolve) => {
            resolveAfterStop = resolve;
          });
          return signal.cancelled || stopped ? undefined : mod;
        },
        { timeoutMs: 5_000, warn },
      );
      stopped = true;
      resolveAfterStop({ tag: "after-stop" });
      const result2 = await pending2;
      if (result2 && !stopped) create(result2);
      expect(result2).toBeUndefined();
      expect(create).not.toHaveBeenCalled();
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

describe("decodeExtra late bitmap cleanup and shared deadline", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("closes all 5 opened bitmaps (3 required + 2 late extra) on timeout or close()", async () => {
    let opened = 0;
    let closed = 0;
    vi.stubGlobal("createImageBitmap", () => {
      opened += 1;
      return Promise.resolve({
        width: 100,
        height: 100,
        close() {
          closed += 1;
        },
      });
    });

    const place = {
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      visible: true,
      opacity: 1,
    };
    const variant = (id: string) => ({
      id,
      assetId: id,
      sourceId: id,
      crop: {
        source: { width: 100, height: 100 },
        region: { x: 0, y: 0, width: 100, height: 100 },
        output: { width: 100, height: 100 },
      },
      pivot: { x: 0, y: 0 },
    });
    const doc = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["reels", "prop1", "bg"],
        elements: [
          {
            id: "bg",
            name: "bg",
            kind: "background",
            assetId: "bg",
            variantId: "bg",
          },
          {
            id: "prop1",
            name: "prop1",
            kind: "prop",
            assetId: "p1",
            variantId: "p1",
            children: ["p1-art"],
          },
          { id: "p1-art", name: "artwork", kind: "artwork" },
          { id: "reels", name: "cells", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size: { width: 100, height: 100 },
          safeArea: { x: 0, y: 0, width: 100, height: 100 },
          placements: {
            bg: place,
            prop1: place,
            "p1-art": place,
            reels: place,
          },
        },
      },
      grid: {
        opening: { x: 0, y: 0, width: 100, height: 100 },
        columns: 1,
        rows: 1,
        symbols: ["s1"],
      },
      symbols: [
        { id: "s1", name: "s1", assetId: "s1", variantId: "s1", scale: 1 },
      ],
      variants: [variant("bg"), variant("p1"), variant("s1")],
    });
    const scene = readScene(doc);
    const bytesById = new Map<string, Uint8Array<ArrayBuffer>>([
      ["bg", new Uint8Array([1])],
      ["p1", new Uint8Array([2])],
      ["s1", new Uint8Array([3])],
      ["extra-1", new Uint8Array([4])],
      ["extra-2", new Uint8Array([5])],
    ]);
    const loaded = await loadTextures([scene], {
      image: (id) => bytesById.get(id)!,
      sound: () => new Uint8Array(),
    });
    expect(opened).toBe(3);

    let releaseSecond!: (bytes: Uint8Array<ArrayBuffer>) => void;
    let secondStarted!: () => void;
    const waitSecondStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    let cancelled = false;
    const extraPromise = loaded.decodeExtra(
      ["extra-1", "extra-2"],
      (id) =>
        id === "extra-1"
          ? Promise.resolve(bytesById.get(id)!)
          : new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
              releaseSecond = resolve;
              secondStarted();
            }),
      () => cancelled,
    );
    await waitSecondStarted;
    // Simulate timeout while extra-2 is still fetching (extra-1 already decoded -> 4 opened).
    cancelled = true;
    releaseSecond(bytesById.get("extra-2")!);
    await extraPromise;
    expect(loaded.textures.has("extra-1")).toBe(false);
    expect(loaded.textures.has("extra-2")).toBe(false);
    expect(opened).toBe(4);
    expect(closed).toBe(1);

    // Now test close() arriving while extra-2 is mid-decode (opens 5th bitmap, closes all 5).
    let releaseDecode!: () => void;
    const waitFifth = new Promise<void>((resolve) => {
      const origCreate = globalThis.createImageBitmap;
      vi.stubGlobal(
        "createImageBitmap",
        async (...args: Parameters<typeof origCreate>) => {
          const bmp = await origCreate(...args);
          resolve();
          await new Promise<void>((r) => {
            releaseDecode = r;
          });
          return bmp;
        },
      );
    });
    const secondRun = loaded.decodeExtra(
      ["extra-2"],
      (id) => Promise.resolve(bytesById.get(id)!),
      () => false,
    );
    await waitFifth;
    loaded.close();
    releaseDecode();
    await secondRun;
    expect(opened).toBe(5);
    expect(closed).toBe(5);
  });

  it("closes the first finished bitmap when the second fetch hangs forever and close() runs, and closes all bitmaps across concurrent decodeExtra calls for the same id", async () => {
    let opened = 0;
    let closed = 0;
    vi.stubGlobal("createImageBitmap", () => {
      opened += 1;
      return Promise.resolve({
        width: 100,
        height: 100,
        close() {
          closed += 1;
        },
      });
    });

    const place = {
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      visible: true,
      opacity: 1,
    };
    const variant = (id: string) => ({
      id,
      assetId: id,
      sourceId: id,
      crop: {
        source: { width: 100, height: 100 },
        region: { x: 0, y: 0, width: 100, height: 100 },
        output: { width: 100, height: 100 },
      },
      pivot: { x: 0, y: 0 },
    });
    const doc = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["reels", "bg"],
        elements: [
          {
            id: "bg",
            name: "bg",
            kind: "background",
            assetId: "bg",
            variantId: "bg",
          },
          { id: "reels", name: "cells", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size: { width: 100, height: 100 },
          safeArea: { x: 0, y: 0, width: 100, height: 100 },
          placements: { bg: place, reels: place },
        },
      },
      grid: {
        opening: { x: 0, y: 0, width: 100, height: 100 },
        columns: 1,
        rows: 1,
        symbols: ["s1"],
      },
      symbols: [
        { id: "s1", name: "s1", assetId: "s1", variantId: "s1", scale: 1 },
      ],
      variants: [variant("bg"), variant("s1")],
    });
    const scene = readScene(doc);

    // Case 1: first extra finishes decoding, second fetch hangs forever; close() must close all opened bitmaps.
    const loaded1 = await loadTextures([scene], {
      image: (id) => new Uint8Array([id === "bg" ? 1 : 2]),
      sound: () => new Uint8Array(),
    });
    let secondRequested!: () => void;
    const waitSecond = new Promise<void>((resolve) => {
      secondRequested = resolve;
    });
    void loaded1.decodeExtra(
      ["extra-1", "extra-hang"],
      (id) => {
        if (id === "extra-1") return Promise.resolve(new Uint8Array([3]));
        secondRequested();
        return new Promise<Uint8Array<ArrayBuffer>>(() => {});
      },
      () => false,
    );
    await waitSecond;
    loaded1.close();
    expect(
      closed,
      `hanging second fetch leaked bitmap: opened=${opened}, closed=${closed}`,
    ).toBe(opened);

    // Case 2: two concurrent decodeExtra calls for the exact same picture id.
    opened = 0;
    closed = 0;
    const loaded2 = await loadTextures([scene], {
      image: (id) => new Uint8Array([id === "bg" ? 1 : 2]),
      sound: () => new Uint8Array(),
    });
    const sharedBytes = new Uint8Array([9]);
    let releaseA!: (b: Uint8Array<ArrayBuffer>) => void;
    let releaseB!: (b: Uint8Array<ArrayBuffer>) => void;
    const pA = loaded2.decodeExtra(
      ["dup-extra"],
      () =>
        new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
          releaseA = resolve;
        }),
    );
    const pB = loaded2.decodeExtra(
      ["dup-extra"],
      () =>
        new Promise<Uint8Array<ArrayBuffer>>((resolve) => {
          releaseB = resolve;
        }),
    );
    releaseA(sharedBytes);
    releaseB(sharedBytes);
    await Promise.all([pA, pB]);
    loaded2.close();
    expect(
      closed,
      `concurrent decodeExtra leaked bitmap: opened=${opened}, closed=${closed}`,
    ).toBe(opened);
  });

  it("shares one deadline across parallel optional steps instead of multiplying per scene", async () => {
    vi.useFakeTimers();
    try {
      const warn = vi.fn();
      const budgetMs = 200;
      const deadline = Date.now() + budgetMs;
      const remaining = () => Math.max(0, deadline - Date.now());
      const start = Date.now();
      const all = Promise.all([
        runPreloadStep("scene-1", () => new Promise<void>(() => {}), {
          timeoutMs: remaining(),
          warn,
        }),
        runPreloadStep("scene-2", () => new Promise<void>(() => {}), {
          timeoutMs: remaining(),
          warn,
        }),
        runPreloadStep("motion", () => new Promise<void>(() => {}), {
          timeoutMs: remaining(),
          warn,
        }),
      ]);
      await vi.advanceTimersByTimeAsync(budgetMs);
      await all;
      expect(Date.now() - start).toBe(budgetMs);
      expect(warn).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("builds symbol glows lazily via prepareSymbolGlows, warns once on getImageData failure while keeping sheet and symbols working, and registers textures for restore", async () => {
    let getImageDataCalls = 0;
    let shouldThrow = true;
    vi.stubGlobal("createImageBitmap", () =>
      Promise.resolve({
        width: 100,
        height: 100,
        close() {},
      }),
    );
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        readonly width: number;
        readonly height: number;
        constructor(width: number, height: number) {
          this.width = width;
          this.height = height;
        }
        getContext() {
          return {
            clearRect() {},
            drawImage() {},
            getImageData: (_x: number, _y: number, w: number, h: number) => {
              getImageDataCalls += 1;
              if (shouldThrow) throw new Error("getImageData blocked");
              const data = new Uint8ClampedArray(w * h * 4);
              for (let i = 0; i < data.length; i += 4) {
                data[i] = 255;
                data[i + 1] = 200;
                data[i + 2] = 80;
                data[i + 3] = 255;
              }
              return { data };
            },
          };
        }
      },
    );

    const place = {
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      visible: true,
      opacity: 1,
    };
    const variant = (id: string) => ({
      id,
      assetId: id,
      sourceId: id,
      crop: {
        source: { width: 100, height: 100 },
        region: { x: 0, y: 0, width: 100, height: 100 },
        output: { width: 100, height: 100 },
      },
      pivot: { x: 0, y: 0 },
    });
    const doc = BuiltScene.parse({
      projectId: "p",
      sceneId: "s",
      state: "built",
      schemaVersion: 1,
      revisionId: "1",
      hierarchy: {
        roots: ["reels", "bg"],
        elements: [
          {
            id: "bg",
            name: "bg",
            kind: "background",
            assetId: "bg",
            variantId: "bg",
          },
          { id: "reels", name: "cells", kind: "reels" },
        ],
      },
      layouts: {
        landscape: {
          size: { width: 100, height: 100 },
          safeArea: { x: 0, y: 0, width: 100, height: 100 },
          placements: { bg: place, reels: place },
        },
      },
      grid: {
        opening: { x: 0, y: 0, width: 100, height: 100 },
        columns: 1,
        rows: 1,
        symbols: ["s1"],
      },
      symbols: [
        { id: "s1", name: "s1", assetId: "s1", variantId: "s1", scale: 1 },
      ],
      variants: [variant("bg"), variant("s1")],
    });
    const scene = readScene(doc);
    // > 4096 bytes so isEmptyBitmap skips scanning and only buildSymbolGlow would call getImageData.
    const bigBytes = new Uint8Array(5000);
    bigBytes[0] = 1;
    const loaded = await loadTextures([scene], {
      image: () => bigBytes,
      sound: () => new Uint8Array(),
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // 1. loadTextures (and boxes games) never invoke getImageData or build glows.
      expect(getImageDataCalls).toBe(0);

      const registeredProviders: (() => readonly Texture[])[] = [];
      const uploadedBatches: (readonly Texture[])[] = [];
      const gpuHooks = {
        registerTextures: (fn: () => readonly Texture[]) => {
          registeredProviders.push(fn);
          return () => {
            const idx = registeredProviders.indexOf(fn);
            if (idx >= 0) registeredProviders.splice(idx, 1);
          };
        },
        uploadTextures: (batch: readonly Texture[]) => {
          uploadedBatches.push(batch);
        },
      };

      // 2. When getImageData throws, prepareSymbolGlows warns once, does not throw,
      // and symbols win still shows sheet + promoted symbol without glow.
      const failingBuilt = buildScene(
        scene,
        loaded.textures,
        () => {},
        undefined,
        false,
        "s",
        () => undefined,
        gpuHooks,
        loaded.emptyImages,
        loaded.prepareSymbolGlows,
      );
      const failingReels = failingBuilt.elements.get("reels")!;
      const sym = failingReels.reel(0).attachSymbol({ x: 50, y: 50 }, 0);
      sym.show("s1");
      failingReels.prepareSymbolGlows();
      failingReels.prepareSymbolGlows();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain("Symbol glow preload");
      expect(failingBuilt.symbolLook("s1")?.glow).toBeUndefined();
      expect(registeredProviders).toHaveLength(0);
      expect(uploadedBatches).toHaveLength(0);

      failingReels.setSymbolWin({
        sheetOpacity: 0.56,
        nonWinnerScale: 0.95,
        winners: [{ reel: 0, row: 0, brightness: 1, glowOpacity: 0.9 }],
      });
      const strips = failingReels.container.children.find(
        (c): c is Container => c instanceof Container && c.mask != null,
      )!;
      const sheet = strips.children.at(-2)!;
      const winnerLayer = strips.children.at(-1) as Container;
      const glowGroup = winnerLayer.children[0] as Container;
      const symGroup = winnerLayer.children[1] as Container;
      expect(sheet.visible).toBe(true);
      expect(winnerLayer.visible).toBe(true);
      expect(glowGroup.children.filter((c) => c.visible)).toHaveLength(0);
      expect(
        symGroup.children.filter(
          (c): c is Sprite => c instanceof Sprite && c.visible,
        ),
      ).toHaveLength(1);
      failingBuilt.dispose();

      // 3. When getImageData succeeds, prepareSymbolGlows builds glow textures,
      // uploads them immediately, registers them for context restore, and close() destroys them.
      shouldThrow = false;
      const okBuilt = buildScene(
        scene,
        loaded.textures,
        () => {},
        undefined,
        false,
        "s",
        () => undefined,
        gpuHooks,
        loaded.emptyImages,
        loaded.prepareSymbolGlows,
      );
      const okReels = okBuilt.elements.get("reels")!;
      expect(okBuilt.symbolLook("s1")?.glow).toBeUndefined();
      okReels.prepareSymbolGlows();
      const glowTex = okBuilt.symbolLook("s1")?.glow?.texture;
      expect(glowTex).toBeDefined();
      expect(uploadedBatches).toHaveLength(1);
      expect(uploadedBatches[0]).toContain(glowTex);
      expect(registeredProviders).toHaveLength(1);
      expect(registeredProviders[0]!()).toContain(glowTex);

      okBuilt.dispose();
      expect(registeredProviders).toHaveLength(0);
      loaded.close();
      expect(glowTex!.destroyed).toBe(true);
    } finally {
      warnSpy.mockRestore();
      loaded.close();
    }
  });
});

describe("loadTextures decodeExtra", () => {
  it("keeps both names when two concurrent decodeExtra calls share the same bytes", async () => {
    const sharedBytes = new Uint8Array([1, 2, 3]);
    const otherBytes = new Uint8Array([4, 5, 6]);
    let releaseC!: () => void;
    const waitC = new Promise<void>((resolve) => {
      releaseC = resolve;
    });
    vi.stubGlobal("createImageBitmap", () =>
      Promise.resolve({
        width: 2,
        height: 2,
        close() {},
      }),
    );
    try {
      const assets = {
        scene: () => Promise.resolve(new Uint8Array()),
        image: () => new Uint8Array(),
        extraImage: async (id: string) => {
          if (id === "c") await waitC;
          return id === "c" ? otherBytes : sharedBytes;
        },
        sound: () => new Uint8Array(),
        motion: () => Promise.resolve(new Uint8Array()),
      };
      const loaded = await loadTextures([], assets);
      try {
        const p1 = loaded.decodeExtra(["a", "c"], async (id) => {
          if (id === "c") {
            await waitC;
            return otherBytes;
          }
          return sharedBytes;
        });
        const p2 = loaded.decodeExtra(["b"], () =>
          Promise.resolve(sharedBytes),
        );
        await p2;
        releaseC();
        await p1;
        expect(loaded.textures.get("a")).toBeDefined();
        expect(loaded.textures.get("b")).toBeDefined();
        expect(loaded.textures.get("c")).toBeDefined();
      } finally {
        loaded.close();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
