import { Text } from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDigitText, parseAmountTokens } from "./digit-text.ts";

describe("parseAmountTokens", () => {
  it("splits prefix, digits, separators, and suffix across currency formats", () => {
    expect(parseAmountTokens("$1,234.56")).toEqual({
      prefix: "$",
      numeric: ["1", ",", "2", "3", "4", ".", "5", "6"],
      suffixSpace: "",
      suffixBody: "",
      rtl: false,
    });
    expect(parseAmountTokens("1.234,56\u00a0€")).toEqual({
      prefix: "",
      numeric: ["1", ".", "2", "3", "4", ",", "5", "6"],
      suffixSpace: "\u00a0",
      suffixBody: "€",
      rtl: false,
    });
    expect(parseAmountTokens("KWD\u00a01,234.567")).toEqual({
      prefix: "KWD\u00a0",
      numeric: ["1", ",", "2", "3", "4", ".", "5", "6", "7"],
      suffixSpace: "",
      suffixBody: "",
      rtl: false,
    });
    expect(parseAmountTokens("\u200f1,234.56\u00a0د.إ.\u200f")).toEqual({
      prefix: "\u200f",
      numeric: ["1", ",", "2", "3", "4", ".", "5", "6"],
      suffixSpace: "\u00a0",
      suffixBody: "د.إ.\u200f",
      rtl: true,
    });
  });
});

describe("createDigitText", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds one atlas on prepare and uploads nothing during count-up writes", () => {
    const builtCounts: number[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "",
      scale: vi.fn(),
      save: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      restore: vi.fn(),
      fillText: vi.fn(),
      clearRect: vi.fn(),
      measureText: (text: string) => ({
        width: text.length * 16,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: text.length * 16,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 6,
        fontBoundingBoxAscent: 28,
        fontBoundingBoxDescent: 8,
      }),
      getImageData: () => ({ data: new Uint8ClampedArray(18 * 48 * 4) }),
    };
    vi.stubGlobal("CanvasRenderingContext2D", { prototype: {} });
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const layer = createDigitText({
      size: 34,
      color: "#ffffff",
      side: 0.5,
      onTextureBuilt: (textures) => {
        builtCounts.push(textures.length);
      },
    });

    layer.prepare("$1,234,567,890.00");
    expect(builtCounts).toEqual([1]);
    expect(layer.textures()).toHaveLength(1);
    const atlas = layer.textures()[0];

    for (let step = 1; step <= 100; step++) {
      layer.write(`$${(step * 13.37).toFixed(2)}`);
    }
    layer.write("$1,234.56");
    layer.write("");

    // No second atlas was ever created or uploaded during count-up.
    expect(builtCounts).toEqual([1]);
    expect(layer.textures()).toEqual([atlas]);

    layer.destroy();
    expect(layer.textures()).toEqual([]);
  });

  it("loads digits from Intl.NumberFormat for bn-BD/BDT so no Bengali digit is dropped", () => {
    const builtCounts: number[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "",
      scale: vi.fn(),
      save: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      restore: vi.fn(),
      fillText: vi.fn(),
      clearRect: vi.fn(),
      measureText: (text: string) => ({
        width: [...text].length * 16,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: [...text].length * 16,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 6,
        fontBoundingBoxAscent: 28,
        fontBoundingBoxDescent: 8,
      }),
      getImageData: () => ({ data: new Uint8ClampedArray(18 * 48 * 4) }),
    };
    vi.stubGlobal("CanvasRenderingContext2D", { prototype: {} });
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const fmt = new Intl.NumberFormat("bn-BD", {
      style: "currency",
      currency: "BDT",
    });
    const sample = fmt.format(1234567890);
    const words = fmt.format(1234567);

    const layer = createDigitText({
      size: 34,
      color: "#ffffff",
      side: 0.5,
      onTextureBuilt: (textures) => {
        builtCounts.push(textures.length);
      },
    });

    layer.prepare(sample, "bn-BD");
    layer.write(words);
    // Every character of "১২,৩৪,৫৬৭.০০৳" (13 chars -> 208 px wide) must be drawn, never dropped.
    expect(layer.size().width).toBeGreaterThanOrEqual([...words].length * 14);
    expect(builtCounts).toEqual([1]);
    layer.destroy();
  });

  it("falls back to ordinary Pixi Text for RTL scripts and after a failed preparation", () => {
    let failGetContext = true;
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "",
      scale: vi.fn(),
      save: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      restore: vi.fn(),
      fillText: vi.fn(),
      clearRect: vi.fn(),
      measureText: (text: string) => ({
        width: [...text].length * 16,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: [...text].length * 16,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 6,
        fontBoundingBoxAscent: 28,
        fontBoundingBoxDescent: 8,
      }),
      getImageData: () => ({ data: new Uint8ClampedArray(18 * 48 * 4) }),
    };
    vi.stubGlobal("CanvasRenderingContext2D", { prototype: {} });
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => {
          if (failGetContext) throw new Error("injected canvas failure");
          return ctx;
        },
      }),
    });

    const layer = createDigitText({ size: 34, color: "#ffffff", side: 0.5 });
    expect(() => layer.prepare("$1,234,567,890.00", "en-US")).toThrow(
      "injected canvas failure",
    );

    // Even while atlas build is broken, writing an amount must fall back to ordinary Text (not blank).
    layer.write("$12.34");
    expect(layer.container.visible).toBe(true);
    expect(layer.size().width).toBeGreaterThanOrEqual(6 * 14);

    // Once canvas works again, preparing the same tokens must NOT think they were already built.
    failGetContext = false;
    layer.prepare("$1,234,567,890.00", "en-US");
    expect(layer.textures()).toHaveLength(1);
    layer.write("$56.78");
    expect(layer.size().width).toBeGreaterThanOrEqual(6 * 14);

    // RTL strings (fa-IR/IRR, he/ILS) use ordinary Text fallback rather than reordered sprites.
    const fa = new Intl.NumberFormat("fa-IR", {
      style: "currency",
      currency: "IRR",
    }).format(1234567);
    layer.write(fa);
    expect(layer.container.visible).toBe(true);
    expect(layer.size().width).toBeGreaterThanOrEqual(80);
    layer.destroy();
  });

  it("replaces the atlas across 60 currencies without exceeding texture limits, then renders USD cleanly", () => {
    const builtWidths: number[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "",
      scale: vi.fn(),
      save: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      restore: vi.fn(),
      fillText: vi.fn(),
      clearRect: vi.fn(),
      measureText: (text: string) => ({
        width: [...text].length * 18,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: [...text].length * 18,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 6,
        fontBoundingBoxAscent: 28,
        fontBoundingBoxDescent: 8,
      }),
      getImageData: () => ({ data: new Uint8ClampedArray(18 * 48 * 4) }),
    };
    vi.stubGlobal("CanvasRenderingContext2D", { prototype: {} });
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const seenTextures: { destroyed: boolean; pixelWidth: number }[] = [];
    const layer = createDigitText({
      size: 34,
      color: "#ffffff",
      side: 0.5,
      maxTextureSize: 4096,
      onTextureBuilt: (textures) => {
        for (const t of textures) {
          const w = t.source.pixelWidth;
          builtWidths.push(w);
          seenTextures.push({
            get destroyed() {
              return t.destroyed;
            },
            pixelWidth: w,
          });
        }
      },
    });

    for (let i = 0; i < 60; i++) {
      const a = String.fromCharCode(65 + Math.floor(i / 26));
      const b = String.fromCharCode(65 + (i % 26));
      const c = String.fromCharCode(65 + ((i * 7 + 3) % 26));
      const code = `${a}${b}${c}`;
      layer.prepare(`${code}\u00a01,234,567,890.00`, "en-US");
    }
    // Every built atlas must stay compact (single currency), never accumulating past 4096 px.
    expect(
      Math.max(...builtWidths),
      `max atlas pixel width across 60 currencies was ${Math.max(...builtWidths)}`,
    ).toBeLessThanOrEqual(4096);
    // Older atlases must be destroyed when replaced.
    expect(seenTextures.slice(0, -1).every((t) => t.destroyed)).toBe(true);

    // Switching back to USD must still render a visible, full-width amount.
    layer.prepare("$1,234,567,890.00", "en-US");
    layer.write("$123.45");
    expect(layer.container.visible).toBe(true);
    expect(layer.textures()).toHaveLength(1);
    expect(layer.textures()[0]!.source.pixelWidth).toBeLessThanOrEqual(4096);
    expect(layer.size().width).toBeGreaterThanOrEqual(7 * 14);
    layer.destroy();
  });

  it("falls back to ordinary Pixi Text when atlas exceeds renderer maxTextureSize or upload fails, and survives mid-count currency swaps", () => {
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "",
      scale: vi.fn(),
      save: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      restore: vi.fn(),
      fillText: vi.fn(),
      clearRect: vi.fn(),
      measureText: (text: string) => ({
        width: [...text].length * 18,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: [...text].length * 18,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 6,
        fontBoundingBoxAscent: 28,
        fontBoundingBoxDescent: 8,
      }),
      getImageData: () => ({ data: new Uint8ClampedArray(18 * 48 * 4) }),
    };
    vi.stubGlobal("CanvasRenderingContext2D", { prototype: {} });
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    // 1. Renderer with small maxTextureSize (128 px) -> must not keep an oversized atlas, falls back to visible ordinary Text.
    const smallLimit = createDigitText({
      size: 34,
      color: "#ffffff",
      side: 0.5,
      maxTextureSize: 128,
    });
    smallLimit.prepare("$1,234,567,890.00", "en-US");
    expect(smallLimit.textures()).toHaveLength(0);
    smallLimit.write("$123.45");
    expect(smallLimit.container.visible).toBe(true);
    const smallFallback = smallLimit.container.children.find(
      (c): c is Text => c instanceof Text,
    );
    expect(smallFallback?.visible).toBe(true);
    expect(smallFallback?.text).toBe("$123.45");
    expect(smallLimit.size().width).toBeGreaterThanOrEqual(7 * 14);
    smallLimit.destroy();

    // 2. Upload failure -> atlas is discarded and amount still draws via visible ordinary Text.
    const uploadFail = createDigitText({
      size: 34,
      color: "#ffffff",
      side: 0.5,
      onTextureBuilt: () => false,
    });
    uploadFail.prepare("$1,234,567,890.00", "en-US");
    expect(uploadFail.textures()).toHaveLength(0);
    uploadFail.write("$45.67");
    expect(uploadFail.container.visible).toBe(true);
    const failFallback = uploadFail.container.children.find(
      (c): c is Text => c instanceof Text,
    );
    expect(failFallback?.visible).toBe(true);
    expect(failFallback?.text).toBe("$45.67");
    expect(uploadFail.size().width).toBeGreaterThanOrEqual(6 * 14);
    uploadFail.destroy();

    // 3. Currency switch back and forth in the middle of a count keeps every step visible and clean.
    const midCount = createDigitText({
      size: 34,
      color: "#ffffff",
      side: 0.5,
      maxTextureSize: 4096,
    });
    midCount.prepare("$1,234,567,890.00", "en-US");
    midCount.write("$10.00");
    midCount.prepare("1.234.567.890,00\u00a0€", "de-DE");
    midCount.write("15,50\u00a0€");
    expect(midCount.container.visible).toBe(true);
    expect(midCount.size().width).toBeGreaterThanOrEqual(6 * 14);
    midCount.prepare("$1,234,567,890.00", "en-US");
    midCount.write("$25.00");
    expect(midCount.container.visible).toBe(true);
    expect(midCount.textures()).toHaveLength(1);
    expect(midCount.size().width).toBeGreaterThanOrEqual(6 * 14);
    midCount.destroy();
  });

  it("rebuilds a ready atlas on restore() when initial upload failed during lost graphics, without rebuilding twice", () => {
    const ctx = {
      font: "",
      fillStyle: "",
      textBaseline: "",
      scale: vi.fn(),
      save: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      restore: vi.fn(),
      fillText: vi.fn(),
      clearRect: vi.fn(),
      measureText: (text: string) => ({
        width: [...text].length * 16,
        actualBoundingBoxLeft: 0,
        actualBoundingBoxRight: [...text].length * 16,
        actualBoundingBoxAscent: 24,
        actualBoundingBoxDescent: 6,
        fontBoundingBoxAscent: 28,
        fontBoundingBoxDescent: 8,
      }),
      getImageData: () => ({ data: new Uint8ClampedArray(18 * 48 * 4) }),
    };
    vi.stubGlobal("CanvasRenderingContext2D", { prototype: {} });
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    let contextLost = true;
    let limit = 128;
    let uploadAttempts = 0;
    const layer = createDigitText({
      size: 34,
      color: "#ffffff",
      side: 0.5,
      maxTextureSize: () => limit,
      onTextureBuilt: () => {
        uploadAttempts += 1;
        return !contextLost;
      },
    });

    // Prepare while limit is small or context is lost -> atlas discarded, fallback renders amount.
    limit = 4096;
    layer.prepare("$1,234,567,890.00", "en-US");
    expect(uploadAttempts).toBe(1);
    expect(layer.textures()).toHaveLength(0);
    layer.write("$88.50");
    const fallback = layer.container.children.find(
      (c): c is Text => c instanceof Text,
    );
    expect(fallback?.visible).toBe(true);

    // Context restores -> restore() builds and uploads the atlas once and switches off fallback.
    contextLost = false;
    layer.restore();
    expect(uploadAttempts).toBe(2);
    expect(layer.textures()).toHaveLength(1);
    const atlas = layer.textures()[0];
    expect(fallback?.visible).toBe(false);
    expect(layer.container.visible).toBe(true);

    // Restoring again while the atlas already exists re-uploads that same atlas once without rebuilding it.
    layer.restore();
    expect(uploadAttempts).toBe(3);
    expect(layer.textures()).toEqual([atlas]);
    expect(fallback?.visible).toBe(false);

    // If re-uploading the existing atlas silently fails on context restore, fall back immediately to visible Text.
    contextLost = true;
    layer.restore();
    expect(uploadAttempts).toBe(4);
    expect(layer.textures()).toHaveLength(0);
    expect(fallback?.visible).toBe(true);
    expect(fallback?.text).toBe("$88.50");
    expect(layer.container.visible).toBe(true);

    // Clearing via prepare("") forgets remembered args so restore() stays empty.
    contextLost = false;
    layer.prepare("");
    expect(layer.textures()).toHaveLength(0);
    layer.restore();
    expect(uploadAttempts).toBe(4);
    expect(layer.textures()).toHaveLength(0);
    layer.destroy();
  });
});
