import { BuiltScene } from "@slotbench/scene";
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import { formatMoney } from "mechanaria-engine-core/money";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import { mergedOpenings } from "mechanaria-win-highlight-frontend";
import {
  loadSceneMotion,
  motionChecksum,
  type MotionDocument,
} from "mechanaria-engine-frontend/motion";
import { readScene } from "mechanaria-engine-frontend/scene";
import {
  createStage,
  type PageStage,
} from "mechanaria-engine-frontend/systems/stage";

interface DigitCompareRow {
  readonly label: string;
  readonly refBox: readonly [number, number, number, number];
  readonly digBox: readonly [number, number, number, number];
  readonly diffPx: number;
  readonly inkCount: number;
  readonly digInkCount: number;
}

interface DigitFallbackReport {
  readonly rows: readonly DigitCompareRow[];
  readonly staleErrorUsedAtlas: boolean;
  readonly countUpGetErrorCalls: number;
}

interface PlainCornerCheck {
  readonly fullCount: number;
  readonly partialCount: number;
  readonly cornerPixels: readonly number[];
}

interface OpeningCornerCheck {
  readonly minRed: number;
  readonly sheetRed: number;
  readonly partialCount: number;
}

interface MergedOpeningCaseReport {
  readonly name: string;
  readonly dpr: number;
  readonly sheetRed: number;
  readonly openingRed: number;
  readonly minRed: number;
  readonly maxRed: number;
  readonly tooDarkCount: number;
  readonly tooBrightCount: number;
  readonly brightGapCount: number;
  readonly partialCount: number;
}

declare global {
  interface Window {
    pictureBudgetProof: {
      readonly stage: PageStage;
      readonly playAllClips: () => Promise<void>;
      readonly compareDigits: () => readonly DigitCompareRow[];
      readonly compareDigitsFallbacks: () => DigitFallbackReport;
      readonly countUpDigits: (steps: number) => void;
      readonly checkPlainBoxCorners: () => PlainCornerCheck;
      readonly checkOpeningCorners: () => OpeningCornerCheck;
      readonly checkMergedOpenings: () => readonly MergedOpeningCaseReport[];
      readonly sampleHeroPixel: () => readonly [number, number, number, number];
    };
    __decodeExtraGate?: {
      readonly onHit: (id: string) => Promise<void>;
    };
  }
}

async function solidPng(
  width: number,
  height: number,
  color: string,
): Promise<Uint8Array<ArrayBuffer>> {
  const c = document.createElement("canvas");
  c.width = width;
  c.height = height;
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, height);
  const blob = await new Promise<Blob>((resolve, reject) => {
    c.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
      "image/png",
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function sheetPng(
  cols: number,
  rows: number,
  cell: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const c = document.createElement("canvas");
  c.width = cols * cell;
  c.height = rows * cell;
  const ctx = c.getContext("2d")!;
  const colors = ["#ffdd55", "#ffaa22", "#ffe888", "#ffbb33"];
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      ctx.fillStyle = colors[(r * cols + col) % colors.length]!;
      ctx.beginPath();
      ctx.arc(
        col * cell + cell / 2,
        r * cell + cell / 2,
        cell * 0.36,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    c.toBlob(
      (b) => (b ? resolve(b) : reject(new Error("toBlob failed"))),
      "image/png",
    );
  });
  return new Uint8Array(await blob.arrayBuffer());
}

async function makeTestSceneDoc(withMotion: boolean) {
  const bg = { width: 400, height: 240 };
  const prop = { width: 120, height: 120 };
  const sha = withMotion ? await motionChecksum(allClipsMotion) : undefined;
  return BuiltScene.parse({
    projectId: "picture-budget-proof",
    sceneId: "proof",
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    ...(sha !== undefined && {
      animation: {
        motion: sha,
        pictures: ["fx-sheet", "coin-sheet"],
        fitted: [],
      },
    }),
    hierarchy: {
      roots: ["bg", "reels", "hero", "readout"].reverse(),
      elements: [
        { id: "reels", name: "cells", kind: "reels" },
        {
          id: "bg",
          name: "bg",
          kind: "background",
          assetId: "bg",
          variantId: "bg",
        },
        {
          id: "hero",
          name: "hero",
          kind: "prop",
          assetId: "hero",
          variantId: "hero",
          children: ["hero-art"],
        },
        { id: "hero-art", name: "artwork", kind: "artwork" },
        {
          id: "readout",
          name: "readout",
          kind: "prop",
          assetId: "readout",
          variantId: "readout",
          children: ["readout-art"],
        },
        { id: "readout-art", name: "artwork", kind: "artwork" },
      ],
    },
    layouts: {
      landscape: {
        size: bg,
        safeArea: { x: 0, y: 0, ...bg },
        placements: {
          reels: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            visible: true,
            opacity: 1,
            rotation: 0,
          },
          bg: {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            visible: true,
            opacity: 1,
            rotation: 0,
          },
          hero: {
            position: { x: 40, y: 60 },
            scaleX: 1,
            scaleY: 1,
            visible: true,
            opacity: 1,
            rotation: 0,
          },
          "hero-art": {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            visible: true,
            opacity: 1,
            rotation: 0,
          },
          readout: {
            position: { x: 40, y: 60 },
            scaleX: 1,
            scaleY: 1,
            visible: true,
            opacity: 1,
            rotation: 0,
          },
          "readout-art": {
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            visible: true,
            opacity: 1,
            rotation: 0,
          },
        },
      },
    },
    grid: {
      opening: { x: 20, y: 20, width: 100, height: 100 },
      columns: 1,
      rows: 1,
      symbols: ["hero"],
    },
    symbols: [
      {
        id: "hero",
        name: "hero",
        assetId: "hero",
        variantId: "hero",
        scale: 1,
      },
    ],
    variants: [
      {
        id: "bg",
        assetId: "bg",
        sourceId: "bg",
        crop: { source: bg, region: { x: 0, y: 0, ...bg }, output: bg },
        pivot: { x: 0, y: 0 },
      },
      {
        id: "hero",
        assetId: "hero",
        sourceId: "hero",
        crop: { source: prop, region: { x: 0, y: 0, ...prop }, output: prop },
        pivot: { x: 0, y: 0 },
      },
      {
        id: "readout",
        assetId: "readout",
        sourceId: "readout",
        crop: {
          source: { width: 320, height: 120 },
          region: { x: 0, y: 0, width: 320, height: 120 },
          output: { width: 320, height: 120 },
        },
        pivot: { x: 0, y: 0 },
      },
    ],
  });
}

const allClipsMotion: MotionDocument = {
  schemaVersion: 1,
  rigs: [],
  clips: [
    {
      id: "sheet-clip",
      name: "sheet-clip",
      kind: "frames",
      length: 300,
      place: { kind: "element", id: "hero" },
      sheet: "fx-sheet",
      columns: 2,
      count: 4,
      fps: 12,
      repeat: false,
    },
    {
      id: "coins-clip",
      name: "coins-clip",
      kind: "effect",
      length: 300,
      place: { kind: "element", id: "hero" },
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 8 },
        life: [200, 300],
        speed: [40, 80],
        angle: [-2, -1],
        drag: 0,
        gravity: 120,
        spin: [-1, 1],
        size: [
          [0, 18],
          [1, 10],
        ],
        opacity: [
          [0, 1],
          [1, 0],
        ],
        color: [
          [0, 0xffdd55],
          [1, 0xffffff],
        ],
        sprite: {
          kind: "frames",
          sheet: "coin-sheet",
          columns: 2,
          count: 4,
          fps: 12,
        },
      },
    },
    {
      id: "stars-clip",
      name: "stars-clip",
      kind: "effect",
      length: 300,
      place: { kind: "element", id: "hero" },
      recipe: {
        kind: "particles",
        emission: { kind: "burst", count: 6 },
        life: [200, 300],
        speed: [30, 60],
        angle: [-2, -1],
        drag: 0,
        gravity: 80,
        spin: [-1, 1],
        size: [
          [0, 14],
          [1, 8],
        ],
        opacity: [
          [0, 1],
          [1, 0],
        ],
        color: [
          [0, 0xffffff],
          [1, 0xffd700],
        ],
        sprite: { kind: "shape", shape: "star" },
      },
    },
    {
      id: "outline-clip",
      name: "outline-clip",
      kind: "effect",
      length: 300,
      place: { kind: "element", id: "hero" },
      recipe: {
        kind: "glow",
        color: 0xffd700,
        opacity: 0.9,
        radius: 12,
      },
    },
    {
      id: "sheen-clip",
      name: "sheen-clip",
      kind: "effect",
      length: 300,
      place: { kind: "element", id: "hero" },
      recipe: {
        kind: "sheen",
        color: 0xffffff,
        width: 0.3,
        angle: 0.4,
        opacity: 0.7,
        period: 300,
      },
    },
  ],
};

async function main() {
  const mode = new URLSearchParams(location.search).get("mode") ?? "clips";
  const canvas = document.querySelector("canvas")!;
  const bgBytes = await solidPng(400, 240, "#101820");
  const heroBytes = await solidPng(120, 120, "#3366aa");
  const readoutBytes = await solidPng(320, 120, "#101820");
  const fxSheetBytes = await sheetPng(2, 2, 32);
  const coinSheetBytes = await sheetPng(2, 2, 24);
  const imageMap = new Map<string, Uint8Array<ArrayBuffer>>([
    ["bg", bgBytes],
    ["hero", heroBytes],
    ["readout", readoutBytes],
    ["fx-sheet", fxSheetBytes],
    ["coin-sheet", coinSheetBytes],
  ]);

  const assets: Assets = {
    image: (id) => {
      const bytes = imageMap.get(id);
      if (!bytes) throw new Error(`Missing test image "${id}".`);
      return bytes;
    },
    sound: () => {
      throw new Error("No sounds in picture-budget proof.");
    },
  };

  const doc = await makeTestSceneDoc(mode === "clips");
  const baseScene = readScene(doc);
  const scene =
    mode === "clips"
      ? await loadSceneMotion(baseScene, allClipsMotion)
      : baseScene;

  if (mode === "upload-fail") {
    // Inject a single texImage2D failure on the 120x120 hero image during preload upload.
    let failedOnce = false;
    const wrap = (proto: WebGLRenderingContext | WebGL2RenderingContext) => {
      const orig: unknown = Object.getOwnPropertyDescriptor(
        proto,
        "texImage2D",
      )?.value;
      if (typeof orig !== "function") return;
      Object.defineProperty(proto, "texImage2D", {
        configurable: true,
        writable: true,
        value(this: WebGLRenderingContext, ...args: unknown[]): unknown {
          const src = args[args.length - 1] as
            { width?: number; height?: number } | undefined;
          if (!failedOnce && src && src.width === 120 && src.height === 120) {
            failedOnce = true;
            throw new Error("injected single texImage2D preload failure");
          }
          return Reflect.apply(orig, this, args);
        },
      });
    };
    wrap(WebGLRenderingContext.prototype);
    if (typeof WebGL2RenderingContext !== "undefined") {
      wrap(WebGL2RenderingContext.prototype);
    }
  }

  const clock = createStandInClock();
  const stage = await createStage({
    canvas,
    clock: clock.system,
    assets,
    scenes: { proof: scene },
    onStage: ["proof"],
    // Allow density-3 browser tests to actually draw at 3 instead of clamping to 2.5.
    maxSharpness: { phone: 3, desktop: 3 },
    loadImage: async (id: string) => {
      if (window.__decodeExtraGate) {
        await window.__decodeExtraGate.onHit(id);
      }
      return assets.image(id);
    },
  });
  const glNow = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
  if (!glNow?.isContextLost()) {
    stage.draw();
  }

  const el = stage.system.element({ scene: "proof", element: "readout" });
  const sampleDigitNode = el.attachText({
    size: 34,
    color: "#ffffff",
    digits: true,
  });
  sampleDigitNode.prepare?.(
    formatMoney("123456789000", { currency: "USD", language: "en" }),
    "en",
  );
  sampleDigitNode.write("");
  if (!glNow?.isContextLost()) {
    stage.draw();
  }

  const captureBox = () => {
    stage.draw();
    const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
    if (!gl) throw new Error("No WebGL context.");
    const w = canvas.width;
    const h = canvas.height;
    const data = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
    // Background is #101820 (16, 24, 32); text is #ffffff. Measure bright pixels above background.
    let minX = w;
    let maxX = -1;
    let minY = h;
    let maxY = -1;
    let inkCount = 0;
    const lum = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      // Flip WebGL y
      const srcY = h - 1 - y;
      for (let x = 0; x < w; x++) {
        const o = (srcY * w + x) * 4;
        const v = Math.max(
          0,
          Math.max(data[o]! - 16, data[o + 1]! - 24, data[o + 2]! - 32),
        );
        lum[y * w + x] = v;
        if (v > 40) {
          inkCount++;
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    return { w, h, minX, maxX, minY, maxY, inkCount, lum };
  };

  window.pictureBudgetProof = {
    stage,
    async playAllClips() {
      const clips = [
        "sheet-clip",
        "coins-clip",
        "stars-clip",
        "outline-clip",
        "sheen-clip",
      ];
      for (const clip of clips) {
        const done = stage.running.call("playSceneClip", {
          scene: "proof",
          clip,
        });
        for (let i = 0; i < 6; i++) {
          clock.advance(60);
          stage.draw();
        }
        await done;
      }
    },
    compareDigits() {
      const cases: readonly {
        readonly lang: string;
        readonly cur: string;
        readonly words?: string;
        readonly amount: string;
        readonly maxW: number;
      }[] = [
        { lang: "en", cur: "USD", amount: "123456", maxW: 300 },
        { lang: "en", cur: "USD", amount: "123456789000", maxW: 160 },
        { lang: "en", cur: "EUR", amount: "800", maxW: 300 },
        { lang: "de", cur: "EUR", amount: "123456", maxW: 300 },
        { lang: "de", cur: "USD", amount: "123456", maxW: 300 },
        { lang: "en", cur: "JPY", amount: "1234567", maxW: 300 },
        { lang: "en", cur: "KWD", amount: "1234567", maxW: 300 },
        { lang: "ar", cur: "AED", amount: "3000000", maxW: 300 },
        { lang: "bn-BD", cur: "BDT", amount: "123456700", maxW: 300 },
        { lang: "fa-IR", cur: "IRR", amount: "123456700", maxW: 300 },
        { lang: "he", cur: "ILS", amount: "123456", maxW: 300 },
        { lang: "hi-IN", cur: "INR", amount: "12345678", maxW: 300 },
        { lang: "ar-EG", cur: "EGP", amount: "123456", maxW: 300 },
        { lang: "de-CH", cur: "CHF", amount: "123456", maxW: 300 },
        { lang: "fr-FR", cur: "EUR", amount: "123456", maxW: 300 },
        { lang: "pl-PL", cur: "PLN", amount: "123456", maxW: 300 },
        {
          lang: "en-US",
          cur: "USD",
          amount: "123456",
          words: new Intl.NumberFormat("en-US", {
            style: "currency",
            currency: "USD",
          }).format(-1234.56),
          maxW: 300,
        },
        {
          lang: "en-US",
          cur: "USD",
          amount: "12345678901234",
          maxW: 300,
        },
      ];
      const rows: DigitCompareRow[] = [];
      for (const c of cases) {
        const words =
          c.words ??
          formatMoney(c.amount, {
            currency: c.cur,
            language: c.lang,
          });
        const sample = formatMoney("123456789000", {
          currency: c.cur,
          language: c.lang,
        });
        const within = {
          x: (320 - c.maxW) / 2,
          y: 10,
          width: c.maxW,
          height: 100,
        };

        const ref = el.attachText({ size: 34, color: "#ffffff", within });
        ref.write(words);
        const refCap = captureBox();
        ref.remove();

        const dig = el.attachText({
          size: 34,
          color: "#ffffff",
          within,
          digits: true,
        });
        dig.prepare?.(sample, c.lang);
        dig.write(words);
        const digCap = captureBox();
        dig.remove();

        let diffPx = 0;
        for (let i = 0; i < refCap.lum.length; i++) {
          if (Math.abs(refCap.lum[i]! - digCap.lum[i]!) > 36) diffPx++;
        }
        rows.push({
          label: `${c.lang}/${c.cur} ${words}`,
          refBox: [refCap.minX, refCap.minY, refCap.maxX, refCap.maxY],
          digBox: [digCap.minX, digCap.minY, digCap.maxX, digCap.maxY],
          diffPx,
          inkCount: refCap.inkCount,
          digInkCount: digCap.inkCount,
        });
      }
      return rows;
    },
    compareDigitsFallbacks() {
      sampleDigitNode.write("");
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (!gl) throw new Error("No WebGL context.");
      const within = { x: 10, y: 10, width: 300, height: 100 };
      const compareRow = (
        label: string,
        words: string,
        digCap: ReturnType<typeof captureBox>,
      ): DigitCompareRow => {
        const ref = el.attachText({ size: 34, color: "#ffffff", within });
        ref.write(words);
        const refCap = captureBox();
        ref.remove();
        let diffPx = 0;
        for (let i = 0; i < refCap.lum.length; i++) {
          if (Math.abs(refCap.lum[i]! - digCap.lum[i]!) > 36) diffPx++;
        }
        return {
          label,
          refBox: [refCap.minX, refCap.minY, refCap.maxX, refCap.maxY],
          digBox: [digCap.minX, digCap.minY, digCap.maxX, digCap.maxY],
          diffPx,
          inkCount: refCap.inkCount,
          digInkCount: digCap.inkCount,
        };
      };

      const rows: DigitCompareRow[] = [];

      // 1. Stale WebGL error before digit upload must be cleared so a clean upload still uses the atlas.
      gl.enable(0x1234); // sets REAL GL_INVALID_ENUM before upload
      const staleNode = el.attachText({
        size: 34,
        color: "#ffffff",
        within,
        digits: true,
      });
      staleNode.prepare?.("$1,234,567,890.00", "en-US");
      // Verify the atlas is used (count-up writes zero HTMLCanvas uploads via either
      // texImage2D or texSubImage2D, which Pixi Text uses for pooled Po2 textures).
      let staleCanvasUploads = 0;
      const origTexImageForStale = gl.texImage2D.bind(gl);
      const origTexSubImageForStale = gl.texSubImage2D.bind(gl);
      gl.texImage2D = function (...args: unknown[]) {
        if (args.some((a) => a instanceof HTMLCanvasElement)) {
          staleCanvasUploads++;
        }
        Reflect.apply(origTexImageForStale, gl, args);
      };
      gl.texSubImage2D = function (...args: unknown[]) {
        if (args.some((a) => a instanceof HTMLCanvasElement)) {
          staleCanvasUploads++;
        }
        Reflect.apply(origTexSubImageForStale, gl, args);
      };
      let cap1: ReturnType<typeof captureBox>;
      try {
        staleNode.write("$1,234.56");
        cap1 = captureBox();
        staleNode.write("$1,235.56");
        stage.draw();
      } finally {
        gl.texImage2D = origTexImageForStale;
        gl.texSubImage2D = origTexSubImageForStale;
        staleNode.remove();
      }
      rows.push(compareRow("stale-error-cleared $1,234.56", "$1,234.56", cap1));
      const staleErrorUsedAtlas = staleCanvasUploads === 0;

      // 2. Silent WebGL upload error (INVALID_VALUE without throwing) must fall back to ordinary Pixi Text with real ink.
      const origTexImage = gl.texImage2D.bind(gl);
      let failedOnce = false;
      gl.texImage2D = function (...args: unknown[]) {
        if (!failedOnce && args.some((a) => a instanceof HTMLCanvasElement)) {
          failedOnce = true;
          // Produce a genuine WebGL INVALID_VALUE without throwing and without uploading the atlas.
          origTexImage(
            gl.TEXTURE_2D,
            -1,
            gl.RGBA,
            1,
            1,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            null,
          );
          return;
        }
        Reflect.apply(origTexImage, gl, args);
      };
      const silentFailNode = el.attachText({
        size: 34,
        color: "#ffffff",
        within,
        digits: true,
      });
      try {
        silentFailNode.prepare?.("$1,234,567,890.00", "en-US");
      } finally {
        gl.texImage2D = origTexImage;
      }
      silentFailNode.write("$1,234.56");
      const silentCap = captureBox();
      silentFailNode.remove();
      rows.push(
        compareRow("silent-webgl-error $1,234.56", "$1,234.56", silentCap),
      );

      // 3. Renderer with small MAX_TEXTURE_SIZE (128 px) must fall back to ordinary Pixi Text with real ink.
      const origGetParam = gl.getParameter.bind(gl);
      gl.getParameter = function (pname: number): unknown {
        if (pname === gl.MAX_TEXTURE_SIZE) return 128;
        return origGetParam(pname);
      } as typeof gl.getParameter;
      const smallLimitNode = el.attachText({
        size: 34,
        color: "#ffffff",
        within,
        digits: true,
      });
      try {
        smallLimitNode.prepare?.("$1,234,567,890.00", "en-US");
      } finally {
        gl.getParameter = origGetParam;
      }
      smallLimitNode.write("$123.45");
      const smallCap = captureBox();
      smallLimitNode.remove();
      rows.push(
        compareRow("small-max-texture-size $123.45", "$123.45", smallCap),
      );

      // 4. 60 currencies in a row then USD + mid-count swap to EUR and back to USD, verified by drawn ink.
      const multiNode = el.attachText({
        size: 34,
        color: "#ffffff",
        within,
        digits: true,
      });
      for (let i = 0; i < 60; i++) {
        const a = String.fromCharCode(65 + Math.floor(i / 26));
        const b = String.fromCharCode(65 + (i % 26));
        const c = String.fromCharCode(65 + ((i * 7 + 3) % 26));
        multiNode.prepare?.(`${a}${b}${c}\u00a01,234,567,890.00`, "en-US");
      }
      multiNode.prepare?.("$1,234,567,890.00", "en-US");
      multiNode.write("$123.45");
      const cap60 = captureBox();
      multiNode.prepare?.("1.234.567.890,00\u00a0€", "de-DE");
      multiNode.write("15,50\u00a0€");
      const capDe = captureBox();
      multiNode.prepare?.("$1,234,567,890.00", "en-US");
      multiNode.write("$25.00");
      const capUsd = captureBox();
      multiNode.remove();
      rows.push(compareRow("after-60-currencies $123.45", "$123.45", cap60));
      rows.push(compareRow("mid-count-swap-de 15,50 €", "15,50\u00a0€", capDe));
      rows.push(compareRow("mid-count-swap-usd $25.00", "$25.00", capUsd));

      // 5. gl.getError() must NEVER be called during count-up frames in a round.
      let countUpGetErrorCalls = 0;
      const origGetError = gl.getError.bind(gl);
      gl.getError = function () {
        countUpGetErrorCalls++;
        return origGetError();
      };
      try {
        for (let i = 1; i <= 25; i++) {
          sampleDigitNode.write(
            formatMoney(String(i * 1337), { currency: "USD", language: "en" }),
          );
          stage.draw();
        }
      } finally {
        gl.getError = origGetError;
      }

      return { rows, staleErrorUsedAtlas, countUpGetErrorCalls };
    },
    countUpDigits(steps: number) {
      for (let i = 1; i <= steps; i++) {
        sampleDigitNode.write(
          formatMoney(String(i * 1337), { currency: "USD", language: "en" }),
        );
        stage.draw();
      }
    },
    checkPlainBoxCorners() {
      const drawing = el.attachDrawing();
      const lw = 5;
      const shape = {
        shape: "rectangle" as const,
        x: 20,
        y: 10,
        width: 100,
        height: 100,
        corner: 2 * lw,
        line: "#ffd34d",
        lineWidth: lw,
        opacity: 1,
      };
      drawing.prepare?.([shape]);
      drawing.draw([shape]);
      stage.draw();
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (!gl) throw new Error("No WebGL context.");
      const w = canvas.width;
      const h = canvas.height;
      const data = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
      drawing.remove();
      stage.draw();

      // Element "readout" is placed at (40, 60); top-left corner of the box is around (60, 70).
      // Background is #101820 (R=16), stroke is #ffd34d (R=255). Intermediate reds (35..235)
      // exist along the curved corner only when the box is anti-aliased.
      const cornerPixels: number[] = [];
      let fullCount = 0;
      let partialCount = 0;
      for (let y = 66; y < 86; y++) {
        const srcY = h - 1 - y;
        for (let x = 56; x < 76; x++) {
          const r = data[(srcY * w + x) * 4]!;
          cornerPixels.push(r);
          if (r >= 240) fullCount++;
          else if (r >= 35 && r <= 235) partialCount++;
        }
      }
      return { fullCount, partialCount, cornerPixels };
    },
    checkOpeningCorners() {
      const drawing = el.attachDrawing();
      // Draw a bright white backing inside readout (40,60..360,180) and a 46% dark sheet
      // with a rounded opening on top. Sheet pixels should be round(255 * 0.54) = 138;
      // overlapping sheet + fringe would double-darken corner pixels to ~92.
      const backing = {
        shape: "rectangle" as const,
        x: 0,
        y: 0,
        width: 240,
        height: 120,
        fill: "#ffffff",
        opacity: 1,
      };
      const sheet = {
        shape: "rectangle" as const,
        x: 0,
        y: 0,
        width: 240,
        height: 120,
        fill: "#000000",
        opacity: 0.46,
        openings: [
          {
            shape: "rectangle" as const,
            x: 30,
            y: 15,
            width: 120,
            height: 90,
            corner: 16,
          },
        ],
      };
      drawing.prepare?.([backing, sheet]);
      drawing.draw([backing, sheet]);
      stage.draw();
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (!gl) throw new Error("No WebGL context.");
      const w = canvas.width;
      const h = canvas.height;
      const dpr = w / 400;
      const data = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
      drawing.remove();
      stage.draw();

      const at = (cx: number, cy: number) => {
        const px = Math.round(cx * dpr);
        const py = h - 1 - Math.round(cy * dpr);
        return data[(py * w + px) * 4]!;
      };
      const sheetRed = at(50, 70);
      // Scan the top-left rounded corner of the opening (readout is at 40,60; opening starts at 70,75).
      let minRed = 255;
      let partialCount = 0;
      const x0 = Math.floor(66 * dpr);
      const x1 = Math.ceil(92 * dpr);
      const y0 = Math.floor(71 * dpr);
      const y1 = Math.ceil(97 * dpr);
      for (let py = y0; py < y1; py++) {
        const srcY = h - 1 - py;
        for (let px = x0; px < x1; px++) {
          const r = data[(srcY * w + px) * 4]!;
          if (r < minRed) minRed = r;
          if (r > sheetRed + 8 && r < 248) partialCount++;
        }
      }
      return { minRed, sheetRed, partialCount };
    },
    checkMergedOpenings() {
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (!gl) throw new Error("No WebGL context.");
      const w = canvas.width;
      const h = canvas.height;
      const dpr = w / 400;
      // 3x2 grid of 56x46 cells placed inside readout (40,60..360,180)
      const grid = Array.from({ length: 3 }, (_, reel) =>
        Array.from({ length: 2 }, (_, row) => ({
          x: 24 + reel * 56,
          y: 14 + row * 46,
          width: 56,
          height: 46,
        })),
      );
      const cases: readonly {
        readonly name: string;
        readonly cells: readonly (readonly [number, number])[];
      }[] = [
        { name: "single", cells: [[0, 0]] },
        {
          name: "two-row",
          cells: [
            [0, 0],
            [1, 0],
          ],
        },
        {
          name: "three-row",
          cells: [
            [0, 0],
            [1, 0],
            [2, 0],
          ],
        },
        {
          name: "l-three",
          cells: [
            [0, 0],
            [1, 0],
            [1, 1],
          ],
        },
      ];
      const backing = {
        shape: "rectangle" as const,
        x: 0,
        y: 0,
        width: 240,
        height: 120,
        fill: "#e0e0e0",
        opacity: 1,
      };
      const reports: MergedOpeningCaseReport[] = [];
      for (const c of cases) {
        const drawing = el.attachDrawing();
        const openings = mergedOpenings(grid, c.cells, 10);
        const sheet = {
          shape: "rectangle" as const,
          x: 0,
          y: 0,
          width: 240,
          height: 120,
          fill: "#000000",
          opacity: 0.46,
          openings,
        };
        drawing.prepare?.([backing, sheet]);
        drawing.draw([backing, sheet]);
        stage.draw();
        const data = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, data);
        drawing.remove();
        stage.draw();

        const redAtPx = (px: number, py: number) =>
          data[((h - 1 - py) * w + px) * 4]!;
        const atCss = (cx: number, cy: number) =>
          redAtPx(Math.round(cx * dpr), Math.round(cy * dpr));
        // Readout is at (40, 60); (46, 66) is pure sheet, center of cell (0,0) at (92, 97) is pure opening.
        const sheetRed = atCss(46, 66);
        const openingRed = atCss(40 + 24 + 28, 60 + 14 + 23);

        // Scan the whole backing interior (inset 2 px from backing borders).
        const x0 = Math.ceil(42 * dpr);
        const x1 = Math.floor(278 * dpr);
        const y0 = Math.ceil(62 * dpr);
        const y1 = Math.floor(178 * dpr);
        let minRed = 255;
        let maxRed = 0;
        let tooDarkCount = 0;
        let tooBrightCount = 0;
        let brightGapCount = 0;
        let partialCount = 0;
        for (let py = y0; py < y1; py++) {
          for (let px = x0; px < x1; px++) {
            const r = redAtPx(px, py);
            if (r < minRed) minRed = r;
            if (r > maxRed) maxRed = r;
            if (r < sheetRed - 3) tooDarkCount++;
            if (r > openingRed + 3) tooBrightCount++;
            if (r > sheetRed + 6 && r < openingRed - 6) partialCount++;
            // Detect a bright gap between the dark sheet and the fringe: a bright pixel
            // sandwiched between a sheet-dark neighbor and a fringe/sheet neighbor along any axis.
            if (
              r >= openingRed - 6 &&
              px > x0 &&
              px + 1 < x1 &&
              py > y0 &&
              py + 1 < y1
            ) {
              const dirs: readonly (readonly [number, number])[] = [
                [1, 0],
                [0, 1],
              ];
              let gap = false;
              for (const [dx, dy] of dirs) {
                const a = redAtPx(px - dx, py - dy);
                const b = redAtPx(px + dx, py + dy);
                if (
                  (a <= sheetRed + 6 && b < openingRed - 6) ||
                  (b <= sheetRed + 6 && a < openingRed - 6)
                ) {
                  gap = true;
                  break;
                }
              }
              if (gap) brightGapCount++;
            }
          }
        }
        reports.push({
          name: c.name,
          dpr,
          sheetRed,
          openingRed,
          minRed,
          maxRed,
          tooDarkCount,
          tooBrightCount,
          brightGapCount,
          partialCount,
        });
      }
      return reports;
    },
    sampleHeroPixel() {
      el.show(false);
      stage.draw();
      const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
      if (!gl) throw new Error("No WebGL context.");
      const h = canvas.height;
      const px = new Uint8Array(4);
      // Hero (120x120, #3366aa) is placed at (40, 60) -> center (100, 120) in CSS y-down.
      gl.readPixels(100, h - 1 - 120, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      el.show(true);
      return [px[0]!, px[1]!, px[2]!, px[3]!] as const;
    },
  };

  document.title = "Ready";
}

void main();
