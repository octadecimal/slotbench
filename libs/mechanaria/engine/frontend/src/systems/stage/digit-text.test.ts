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
      onTextureBuilt: (textures) => builtCounts.push(textures.length),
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
      onTextureBuilt: (textures) => builtCounts.push(textures.length),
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
});
