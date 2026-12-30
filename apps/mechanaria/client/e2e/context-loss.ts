import { expect, type Page } from "@playwright/test";
import sharp from "sharp";

interface ContextLossProbeState {
  readonly gl: WebGLRenderingContext | WebGL2RenderingContext;
  readonly loseExt: WEBGL_lose_context;
  readonly getUnitStats: () => {
    readonly maxRealUnitsInDraw: number;
    readonly maxRealUnitIndex: number;
  };
  readonly resetUnitStats: () => void;
}

declare global {
  interface Window {
    __mechanariaContextLoss?: ContextLossProbeState;
  }
}

export interface CanvasPictureStats {
  readonly width: number;
  readonly height: number;
  readonly opaqueRatio: number;
  readonly nonBlackRatio: number;
  readonly distinctColorBuckets: number;
}

export interface ContextLossReport {
  readonly before: Buffer;
  readonly after: Buffer;
  readonly width: number;
  readonly height: number;
  readonly different: number;
  readonly largest: number;
  readonly box:
    | {
        readonly minX: number;
        readonly minY: number;
        readonly maxX: number;
        readonly maxY: number;
      }
    | undefined;
  readonly maxRealUnitsInDraw: number;
  readonly maxRealUnitIndex: number;
  readonly beforeStats: CanvasPictureStats;
  readonly afterStats: CanvasPictureStats;
}

export interface ContextLossOptions {
  /** Optional callback run while the WebGL context is lost (for example, turning the viewport). */
  readonly whileLost?: () => Promise<void>;
  /** Number of consecutive loss/restore cycles (default 1). */
  readonly cycles?: number;
  /** Maximum per-channel RGB(A) difference tolerated between before and after (default 2). */
  readonly maxChannelDiff?: number;
  /** Require at least this many real textures bound in one draw call (e.g. 17 proves > 16 units). */
  readonly minRealTexturesInDraw?: number;
  /** Set false when `whileLost` intentionally changes canvas size or layout. */
  readonly comparePixels?: boolean;
  /** Optional check that the picture before loss shows the expected content. */
  readonly checkBefore?: (before: Buffer) => Promise<void> | void;
}

export interface ContextLossMoment {
  readonly name: string;
  readonly reach: (page: Page) => Promise<void>;
  readonly options?: ContextLossOptions;
}

const allowedContextLossConsolePattern =
  /webgl.*context.*lost|context\s+lost|WEBGL_lose_context/i;

/**
 * Watches console errors, uncaught page errors, failed network requests, and HTTP >= 400
 * responses. Ignores only the browser's own WebGL context-lost notice.
 */
export function watchContextLossErrors(page: Page) {
  const problems: string[] = [];
  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() !== "error") return;
    const text = msg.text();
    if (allowedContextLossConsolePattern.test(text)) return;
    problems.push(`console error: ${text}`);
  };
  const onPageError = (error: Error) => {
    problems.push(`pageerror: ${error.message}`);
  };
  const onRequestFailed = (req: {
    url: () => string;
    failure: () => { errorText: string } | null;
  }) => {
    problems.push(
      `requestfailed: ${req.url()} (${req.failure()?.errorText ?? "unknown"})`,
    );
  };
  const onResponse = (res: { status: () => number; url: () => string }) => {
    if (res.status() >= 400) {
      problems.push(`http ${res.status()}: ${res.url()}`);
    }
  };
  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("requestfailed", onRequestFailed);
  page.on("response", onResponse);
  return {
    problems,
    stop() {
      page.off("console", onConsole);
      page.off("pageerror", onPageError);
      page.off("requestfailed", onRequestFailed);
      page.off("response", onResponse);
    },
  };
}

/**
 * Call before `page.goto(...)` so the page holds `WEBGL_lose_context` (which cannot be
 * acquired after a loss) and records how many real textures are bound in one draw call.
 */
export async function installContextLossProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const origDesc = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      "getContext",
    );
    const origGetContext: unknown = origDesc?.value;
    if (typeof origGetContext !== "function") return;

    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      writable: true,
      value(this: HTMLCanvasElement, type: string, attrs?: unknown): unknown {
        const ctx: unknown = Reflect.apply(origGetContext, this, [type, attrs]);
        if (
          (type === "webgl2" || type === "webgl") &&
          this.isConnected &&
          !window.__mechanariaContextLoss &&
          (ctx instanceof WebGLRenderingContext ||
            (typeof WebGL2RenderingContext !== "undefined" &&
              ctx instanceof WebGL2RenderingContext))
        ) {
          const loseExt = ctx.getExtension("WEBGL_lose_context");
          if (!loseExt) return ctx;

          const realTextures = new WeakSet<WebGLTexture>();
          const boundByUnit = new Map<number, WebGLTexture | null>();
          const bufferBytes = new WeakMap<WebGLBuffer, Uint8Array>();
          const boundBuffers = new Map<number, WebGLBuffer | null>();
          let activeUnit = 0;
          let currentFramebuffer: WebGLFramebuffer | null = null;
          let maxRealUnitsInDraw = 0;
          let maxRealUnitIndex = -1;

          this.addEventListener("webglcontextlost", () => {
            boundByUnit.clear();
            boundBuffers.clear();
            activeUnit = 0;
            currentFramebuffer = null;
          });

          const origBindBuffer = ctx.bindBuffer.bind(ctx);
          ctx.bindBuffer = (target: number, buf: WebGLBuffer | null) => {
            boundBuffers.set(target, buf);
            return origBindBuffer(target, buf);
          };

          const copyView = (
            data: ArrayBuffer | ArrayBufferView,
            srcOffset?: number,
            length?: number,
          ): Uint8Array => {
            if (data instanceof ArrayBuffer) {
              return new Uint8Array(data).slice();
            }
            const bpe =
              "BYTES_PER_ELEMENT" in data &&
              typeof data.BYTES_PER_ELEMENT === "number"
                ? data.BYTES_PER_ELEMENT
                : 1;
            const start = data.byteOffset + (srcOffset ?? 0) * bpe;
            const byteLen =
              length !== undefined && length > 0
                ? length * bpe
                : data.byteLength - (srcOffset ?? 0) * bpe;
            return new Uint8Array(data.buffer, start, byteLen).slice();
          };

          const origBufferData = ctx.bufferData.bind(ctx);
          ctx.bufferData = (...args: unknown[]) => {
            const target = args[0];
            const data = args[1];
            const buf =
              typeof target === "number" ? boundBuffers.get(target) : undefined;
            if (buf) {
              if (typeof data === "number") {
                bufferBytes.set(buf, new Uint8Array(data));
              } else if (
                data instanceof ArrayBuffer ||
                ArrayBuffer.isView(data)
              ) {
                const srcOffset =
                  typeof args[3] === "number" ? args[3] : undefined;
                const length =
                  typeof args[4] === "number" ? args[4] : undefined;
                bufferBytes.set(buf, copyView(data, srcOffset, length));
              }
            }
            Reflect.apply(origBufferData, ctx, args);
          };

          const origBufferSubData = ctx.bufferSubData.bind(ctx);
          ctx.bufferSubData = (...args: unknown[]) => {
            const target = args[0];
            const dstOffset = typeof args[1] === "number" ? args[1] : 0;
            const data = args[2];
            const buf =
              typeof target === "number" ? boundBuffers.get(target) : undefined;
            if (
              buf &&
              (data instanceof ArrayBuffer || ArrayBuffer.isView(data))
            ) {
              const srcOffset =
                typeof args[3] === "number" ? args[3] : undefined;
              const length = typeof args[4] === "number" ? args[4] : undefined;
              const chunk = copyView(data, srcOffset, length);
              const existing = bufferBytes.get(buf);
              const needed = dstOffset + chunk.byteLength;
              if (!existing || existing.byteLength < needed) {
                const grown = new Uint8Array(needed);
                if (existing) grown.set(existing);
                grown.set(chunk, dstOffset);
                bufferBytes.set(buf, grown);
              } else {
                existing.set(chunk, dstOffset);
              }
            }
            Reflect.apply(origBufferSubData, ctx, args);
          };

          const origBindFb = ctx.bindFramebuffer.bind(ctx);
          ctx.bindFramebuffer = (
            target: number,
            fb: WebGLFramebuffer | null,
          ) => {
            if (
              target === ctx.FRAMEBUFFER ||
              target === 0x8ca9 /* DRAW_FRAMEBUFFER */
            ) {
              currentFramebuffer = fb;
            }
            return origBindFb(target, fb);
          };

          const origClear = ctx.clear.bind(ctx);
          ctx.clear = (mask: number) => {
            // Each new visible picture starts with a color-buffer clear on the default
            // framebuffer; reset so only the last rendered picture before the screenshot
            // is counted (ignoring mid-frame stencil clears and offscreen framebuffers).
            if (
              currentFramebuffer === null &&
              (mask & ctx.COLOR_BUFFER_BIT) !== 0
            ) {
              maxRealUnitsInDraw = 0;
              maxRealUnitIndex = -1;
            }
            return origClear(mask);
          };

          const origDeleteTex = ctx.deleteTexture.bind(ctx);
          ctx.deleteTexture = (tex: WebGLTexture | null) => {
            if (tex) {
              realTextures.delete(tex);
              for (const [unit, bound] of boundByUnit) {
                if (bound === tex) boundByUnit.set(unit, null);
              }
            }
            return origDeleteTex(tex);
          };

          const origActive = ctx.activeTexture.bind(ctx);
          ctx.activeTexture = (unit: number) => {
            activeUnit = unit - ctx.TEXTURE0;
            return origActive(unit);
          };

          const origBind = ctx.bindTexture.bind(ctx);
          ctx.bindTexture = (target: number, tex: WebGLTexture | null) => {
            if (target === ctx.TEXTURE_2D) {
              boundByUnit.set(activeUnit, tex);
            }
            return origBind(target, tex);
          };

          const markUploaded = (args: unknown[]) => {
            const bound = boundByUnit.get(activeUnit);
            if (!bound) return;
            const last = args[args.length - 1];
            const isNull = last === null || last === undefined;
            if (!isNull) {
              realTextures.add(bound);
            } else {
              const w = Number(args[3]) || 0;
              const h = Number(args[4]) || 0;
              if (w > 1 || h > 1) realTextures.add(bound);
            }
          };

          const origTexImage = ctx.texImage2D.bind(ctx);
          ctx.texImage2D = (...args: unknown[]) => {
            markUploaded(args);
            Reflect.apply(origTexImage, ctx, args);
          };

          const origTexSub = ctx.texSubImage2D.bind(ctx);
          ctx.texSubImage2D = (...args: unknown[]) => {
            markUploaded(args);
            Reflect.apply(origTexSub, ctx, args);
          };

          const recordUnits = (units: Iterable<number>) => {
            let count = 0;
            let highest = -1;
            for (const unit of units) {
              const tex = boundByUnit.get(unit);
              if (tex && realTextures.has(tex)) {
                count += 1;
                if (unit > highest) highest = unit;
              }
            }
            if (count > maxRealUnitsInDraw) maxRealUnitsInDraw = count;
            if (highest > maxRealUnitIndex) maxRealUnitIndex = highest;
          };

          const referencedUnitsInDrawElements = (
            count: number,
            type: number,
            byteOffset: number,
          ): Set<number> | undefined => {
            const program: unknown = ctx.getParameter(ctx.CURRENT_PROGRAM);
            if (!(program instanceof WebGLProgram)) return undefined;
            const loc = ctx.getAttribLocation(program, "aTextureIdAndRound");
            if (loc < 0) return undefined;
            const vb: unknown = ctx.getVertexAttrib(
              loc,
              ctx.VERTEX_ATTRIB_ARRAY_BUFFER_BINDING,
            );
            const ib: unknown = ctx.getParameter(
              ctx.ELEMENT_ARRAY_BUFFER_BINDING,
            );
            if (!(vb instanceof WebGLBuffer) || !(ib instanceof WebGLBuffer)) {
              return undefined;
            }
            const vBytes = bufferBytes.get(vb);
            const iBytes = bufferBytes.get(ib);
            if (!vBytes || !iBytes) return undefined;
            const rawStride: unknown = ctx.getVertexAttrib(
              loc,
              ctx.VERTEX_ATTRIB_ARRAY_STRIDE,
            );
            const stride =
              typeof rawStride === "number" && rawStride > 0 ? rawStride : 4;
            const attrOffset = ctx.getVertexAttribOffset(
              loc,
              ctx.VERTEX_ATTRIB_ARRAY_POINTER,
            );
            const vView = new DataView(
              vBytes.buffer,
              vBytes.byteOffset,
              vBytes.byteLength,
            );
            const iView = new DataView(
              iBytes.buffer,
              iBytes.byteOffset,
              iBytes.byteLength,
            );
            const isU32 = type === ctx.UNSIGNED_INT;
            const idxStep = isU32 ? 4 : 2;
            const units = new Set<number>();
            for (let i = 0; i < count; i++) {
              const iPos = byteOffset + i * idxStep;
              if (iPos + idxStep > iBytes.byteLength) break;
              const vertexIndex = isU32
                ? iView.getUint32(iPos, true)
                : iView.getUint16(iPos, true);
              const tPos = vertexIndex * stride + attrOffset + 2;
              if (tPos + 2 <= vBytes.byteLength) {
                units.add(vView.getUint16(tPos, true));
              }
            }
            return units;
          };

          const origDrawElements = ctx.drawElements.bind(ctx);
          ctx.drawElements = (...args: Parameters<typeof ctx.drawElements>) => {
            if (currentFramebuffer === null) {
              const used = referencedUnitsInDrawElements(
                args[1],
                args[2],
                args[3],
              );
              if (used) {
                recordUnits(used);
              } else {
                // Non-batched shader without aTextureIdAndRound: only count unit 0.
                recordUnits([0]);
              }
            }
            return origDrawElements(...args);
          };

          const origDrawArrays = ctx.drawArrays.bind(ctx);
          ctx.drawArrays = (...args: Parameters<typeof ctx.drawArrays>) => {
            if (currentFramebuffer === null) {
              recordUnits([0]);
            }
            return origDrawArrays(...args);
          };

          window.__mechanariaContextLoss = {
            gl: ctx,
            loseExt,
            getUnitStats: () => ({ maxRealUnitsInDraw, maxRealUnitIndex }),
            resetUnitStats: () => {
              maxRealUnitsInDraw = 0;
              maxRealUnitIndex = -1;
            },
          };
        }
        return ctx;
      },
    });
  });
}

async function analyzePng(png: Buffer): Promise<{
  readonly raw: Buffer;
  readonly stats: CanvasPictureStats;
}> {
  const { data, info } = await sharp(png)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const total = info.width * info.height;
  let opaque = 0;
  let nonBlack = 0;
  const buckets = new Set<number>();
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i]!;
    const g = data[i + 1]!;
    const b = data[i + 2]!;
    const a = data[i + 3]!;
    if (a > 200) opaque += 1;
    if (a > 200 && r + g + b > 24) {
      nonBlack += 1;
      buckets.add(((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5));
    }
  }
  return {
    raw: data,
    stats: {
      width: info.width,
      height: info.height,
      opaqueRatio: total > 0 ? opaque / total : 0,
      nonBlackRatio: total > 0 ? nonBlack / total : 0,
      distinctColorBuckets: buckets.size,
    },
  };
}

function assertVisiblePicture(stats: CanvasPictureStats, label: string) {
  expect(stats.width, `${label} width`).toBeGreaterThan(0);
  expect(stats.height, `${label} height`).toBeGreaterThan(0);
  expect(
    stats.opaqueRatio,
    `${label} canvas must not be empty/transparent`,
  ).toBeGreaterThan(0.5);
  expect(
    stats.nonBlackRatio,
    `${label} canvas must not be black`,
  ).toBeGreaterThan(0.2);
  expect(
    stats.distinctColorBuckets,
    `${label} canvas must show real scene artwork, not a flat fill`,
  ).toBeGreaterThanOrEqual(4);
}

async function loseContextOnce(page: Page): Promise<void> {
  const lost = await page.evaluate(async () => {
    const probe = window.__mechanariaContextLoss;
    const canvas = document.querySelector("canvas");
    if (!probe || !canvas) {
      throw new Error("Context loss probe was not installed on this page.");
    }
    const tick = () =>
      new Promise<void>((resolve) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => resolve();
        ch.port2.postMessage(0);
      });
    const waitLost = new Promise<void>((resolve) => {
      canvas.addEventListener(
        "webglcontextlost",
        () => void tick().then(resolve),
        {
          once: true,
        },
      );
    });
    probe.loseExt.loseContext();
    await waitLost;
    return probe.gl.isContextLost();
  });
  expect(lost, "WebGL context must be lost after loseContext()").toBe(true);
}

async function restoreContextOnce(page: Page): Promise<void> {
  const stillLost = await page.evaluate(async () => {
    const probe = window.__mechanariaContextLoss;
    const canvas = document.querySelector("canvas");
    if (!probe || !canvas) {
      throw new Error("Context loss probe was not installed on this page.");
    }
    const tick = () =>
      new Promise<void>((resolve) => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => resolve();
        ch.port2.postMessage(0);
      });
    const waitRestored = new Promise<void>((resolve) => {
      canvas.addEventListener(
        "webglcontextrestored",
        () => void tick().then(resolve),
        { once: true },
      );
    });
    probe.loseExt.restoreContext();
    await waitRestored;
    await tick();
    return probe.gl.isContextLost();
  });
  expect(stillLost, "WebGL context must be live after restoreContext()").toBe(
    false,
  );
}

/**
 * Loses and restores WebGL graphics at the current (clock-held) moment and asserts that
 * both pictures are real non-empty, non-black frames and match pixel-for-pixel within
 * `maxChannelDiff` (default 2).
 */
export async function loseAndRestoreAtMoment(
  page: Page,
  options: ContextLossOptions = {},
): Promise<ContextLossReport> {
  const cycles = options.cycles ?? 1;
  const maxChannelDiff = options.maxChannelDiff ?? 2;
  const comparePixels = options.comparePixels ?? true;

  const before = await page.locator("canvas").screenshot();
  const parsedBefore = await analyzePng(before);
  assertVisiblePicture(parsedBefore.stats, "before context loss");
  await options.checkBefore?.(before);

  for (let i = 0; i < cycles; i++) {
    await loseContextOnce(page);
    if (i === 0 && options.whileLost) {
      await options.whileLost();
    }
    if (i === cycles - 1) {
      // Reset right before the final restore so unit stats measure only the restored
      // visible frame being compared, never an earlier draw.
      await page.evaluate(() =>
        window.__mechanariaContextLoss?.resetUnitStats(),
      );
    }
    await restoreContextOnce(page);
  }

  const after = await page.locator("canvas").screenshot();
  const parsedAfter = await analyzePng(after);
  assertVisiblePicture(parsedAfter.stats, "after context restore");

  const { maxRealUnitsInDraw, maxRealUnitIndex } = await page.evaluate(
    () =>
      window.__mechanariaContextLoss?.getUnitStats() ?? {
        maxRealUnitsInDraw: 0,
        maxRealUnitIndex: -1,
      },
  );

  let different = 0;
  let largest = 0;
  let minX = parsedAfter.stats.width;
  let minY = parsedAfter.stats.height;
  let maxX = -1;
  let maxY = -1;

  if (comparePixels) {
    expect(
      [parsedAfter.stats.width, parsedAfter.stats.height],
      "restored canvas size must match before loss",
    ).toEqual([parsedBefore.stats.width, parsedBefore.stats.height]);
    const { width, height } = parsedBefore.stats;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        const d = Math.max(
          Math.abs(parsedBefore.raw[o]! - parsedAfter.raw[o]!),
          Math.abs(parsedBefore.raw[o + 1]! - parsedAfter.raw[o + 1]!),
          Math.abs(parsedBefore.raw[o + 2]! - parsedAfter.raw[o + 2]!),
          Math.abs(parsedBefore.raw[o + 3]! - parsedAfter.raw[o + 3]!),
        );
        if (d > largest) largest = d;
        if (d > maxChannelDiff) {
          different += 1;
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
        }
      }
    }
    expect(
      different,
      `restored canvas differed in ${different} pixel(s) (largest channel diff=${largest}, box=${minX}..${maxX} x ${minY}..${maxY})`,
    ).toBe(0);
  }

  if (options.minRealTexturesInDraw !== undefined) {
    expect(
      maxRealUnitsInDraw,
      `restored visible draw call must bind at least ${options.minRealTexturesInDraw} real textures (saw ${maxRealUnitsInDraw}, max unit ${maxRealUnitIndex})`,
    ).toBeGreaterThanOrEqual(options.minRealTexturesInDraw);
    expect(
      maxRealUnitIndex,
      `restored visible draw call must use texture unit >= ${options.minRealTexturesInDraw - 1} (saw ${maxRealUnitIndex})`,
    ).toBeGreaterThanOrEqual(options.minRealTexturesInDraw - 1);
  }

  return {
    before,
    after,
    width: parsedAfter.stats.width,
    height: parsedAfter.stats.height,
    different,
    largest,
    box: different > 0 ? { minX, minY, maxX, maxY } : undefined,
    maxRealUnitsInDraw,
    maxRealUnitIndex,
    beforeStats: parsedBefore.stats,
    afterStats: parsedAfter.stats,
  };
}

/**
 * Reaches one named moment (with the clock held) and verifies the picture comes back
 * unchanged after graphics loss. Later slices add a new moment in one call.
 */
export async function verifyContextLossAt(
  page: Page,
  moment: ContextLossMoment,
): Promise<ContextLossReport> {
  await moment.reach(page);
  try {
    return await loseAndRestoreAtMoment(page, moment.options);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    throw new Error(`[context-loss moment "${moment.name}"] ${msg}`, {
      cause: error,
    });
  }
}
