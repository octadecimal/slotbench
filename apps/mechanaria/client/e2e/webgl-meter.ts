import type { Page } from "@playwright/test";

export interface WebGLUploadEvent {
  readonly atMs: number;
  readonly fn: "texImage2D" | "texSubImage2D" | "texStorage2D";
  readonly width: number;
  readonly height: number;
  readonly sourceKind: string;
  readonly bytes: number;
  readonly texId: number;
  readonly drawnText: string;
  readonly texRole: "text" | "other";
}

export interface WebGLShaderEvent {
  readonly atMs: number;
  readonly fn: "compileShader" | "linkProgram";
  readonly durationMs: number;
  readonly label: string;
}

export interface WebGLMeterSnapshot {
  readonly texturesCreated: number;
  readonly texturesDeleted: number;
  readonly liveTextureCount: number;
  readonly liveTextureBytes: number;
  readonly peakTextureBytes: number;
  readonly uploads: readonly WebGLUploadEvent[];
  readonly shadersCompiled: number;
  readonly programsLinked: number;
  readonly shaderEvents: readonly WebGLShaderEvent[];
  readonly canvasesCreated: number;
  readonly highSmoothingCalls: readonly {
    readonly atMs: number;
    readonly stack: string;
  }[];
}

declare global {
  interface Window {
    __mechanariaWebGLMeter?: {
      readonly reset: () => void;
      readonly snapshot: () => WebGLMeterSnapshot;
      readonly startFrames: () => void;
      readonly stopFrames: () => {
        readonly frames: readonly number[];
        readonly longestMs: number;
        readonly worstHalfSecDraws: number;
      };
    };
  }
}

/**
 * Installs a WebGL + Canvas2D instrumentation hook before page scripts execute.
 * Tracks every texture creation/deletion, GPU memory estimate, upload (by source kind & size),
 * shader compile & program link (with duration), canvas allocation, and `imageSmoothingQuality = "high"`.
 */
export async function installWebGLMeter(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const t0 = performance.now();
    const now = () => Math.round((performance.now() - t0) * 100) / 100;

    let nextTexId = 1;
    const texIds = new WeakMap<object, number>();
    const texBytes = new Map<number, number>();
    const texRoles = new Map<number, "text" | "other">();
    const canvasTexts = new WeakMap<object, string[]>();
    const shaderLabels = new WeakMap<object, string>();
    const programShaders = new WeakMap<object, string[]>();

    let texturesCreated = 0;
    let texturesDeleted = 0;
    let liveTextureBytes = 0;
    let peakTextureBytes = 0;
    let shadersCompiled = 0;
    let programsLinked = 0;
    let canvasesCreated = 0;
    const uploads: WebGLUploadEvent[] = [];
    const shaderEvents: WebGLShaderEvent[] = [];
    const highSmoothingCalls: { atMs: number; stack: string }[] = [];

    const updateTexBytes = (texId: number, bytes: number) => {
      const prev = texBytes.get(texId) ?? 0;
      if (bytes > prev) {
        liveTextureBytes += bytes - prev;
        texBytes.set(texId, bytes);
        if (liveTextureBytes > peakTextureBytes) {
          peakTextureBytes = liveTextureBytes;
        }
      }
    };

    const describeSource = (
      src: unknown,
    ): { kind: string; width: number; height: number } => {
      if (src === null || src === undefined) {
        return { kind: "null", width: 0, height: 0 };
      }
      if (typeof ImageBitmap !== "undefined" && src instanceof ImageBitmap) {
        return { kind: "ImageBitmap", width: src.width, height: src.height };
      }
      if (
        typeof HTMLCanvasElement !== "undefined" &&
        src instanceof HTMLCanvasElement
      ) {
        return { kind: "HTMLCanvas", width: src.width, height: src.height };
      }
      if (
        typeof OffscreenCanvas !== "undefined" &&
        src instanceof OffscreenCanvas
      ) {
        return {
          kind: "OffscreenCanvas",
          width: src.width,
          height: src.height,
        };
      }
      if (
        typeof HTMLImageElement !== "undefined" &&
        src instanceof HTMLImageElement
      ) {
        return {
          kind: "HTMLImage",
          width: src.naturalWidth || src.width,
          height: src.naturalHeight || src.height,
        };
      }
      if (ArrayBuffer.isView(src)) {
        return { kind: src.constructor.name, width: 0, height: 0 };
      }
      if (typeof src === "object" && "width" in src && "height" in src) {
        return {
          kind: "ImageSource",
          width: Number((src as { width: unknown }).width) || 0,
          height: Number((src as { height: unknown }).height) || 0,
        };
      }
      return { kind: typeof src, width: 0, height: 0 };
    };

    const extractShaderLabel = (src: string, type: number): string => {
      const kind = type === 0x8b31 ? "VERT" : "FRAG";
      const nameMatch =
        /#define\s+SHADER_NAME\s+([^\r\n]+)/.exec(src) ??
        /\/\/\s*name:\s*([^\r\n]+)/i.exec(src);
      if (nameMatch?.[1]) return `${kind}:${nameMatch[1].trim()}`;
      if (src.includes("uSweep")) return `${kind}:sheen-outline`;
      if (src.includes("uMaskTexture") || src.includes("aMaskCoord"))
        return `${kind}:alpha-mask`;
      if (src.includes("uAlpha") && src.length < 600)
        return `${kind}:alpha-filter`;
      const firstLine = src
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find(
          (l) => l && !l.startsWith("#version") && !l.startsWith("precision"),
        );
      return `${kind}:${(firstLine ?? "shader").slice(0, 48)}`;
    };

    const activeTex = new WeakMap<object, WebGLTexture | null>();

    const wrapProto = (proto: object | undefined) => {
      if (!proto) return;

      const origCreateTex = Reflect.get(proto, "createTexture") as
        ((this: WebGLRenderingContext) => WebGLTexture | null) | undefined;
      if (origCreateTex) {
        Reflect.set(
          proto,
          "createTexture",
          function (this: WebGLRenderingContext) {
            const tex = origCreateTex.call(this);
            if (tex) {
              texturesCreated++;
              texIds.set(tex, nextTexId++);
            }
            return tex;
          },
        );
      }

      const origDeleteTex = Reflect.get(proto, "deleteTexture") as
        | ((this: WebGLRenderingContext, tex: WebGLTexture | null) => void)
        | undefined;
      if (origDeleteTex) {
        Reflect.set(
          proto,
          "deleteTexture",
          function (this: WebGLRenderingContext, tex: WebGLTexture | null) {
            if (tex) {
              texturesDeleted++;
              const id = texIds.get(tex);
              if (id !== undefined) {
                const prev = texBytes.get(id) ?? 0;
                liveTextureBytes = Math.max(0, liveTextureBytes - prev);
                texBytes.delete(id);
              }
            }
            return origDeleteTex.call(this, tex);
          },
        );
      }

      const origBindTex = Reflect.get(proto, "bindTexture") as
        | ((
            this: WebGLRenderingContext,
            target: number,
            tex: WebGLTexture | null,
          ) => void)
        | undefined;
      if (origBindTex) {
        Reflect.set(
          proto,
          "bindTexture",
          function (
            this: WebGLRenderingContext,
            target: number,
            tex: WebGLTexture | null,
          ) {
            activeTex.set(this, tex);
            return origBindTex.call(this, target, tex);
          },
        );
      }

      const wrapUpload = (
        fn: "texImage2D" | "texSubImage2D" | "texStorage2D",
      ) => {
        const orig = Reflect.get(proto, fn) as
          | ((this: WebGLRenderingContext, ...args: unknown[]) => unknown)
          | undefined;
        if (!orig) return;
        Reflect.set(
          proto,
          fn,
          function (this: WebGLRenderingContext, ...args: unknown[]) {
            const bound = activeTex.get(this);
            const texId = bound ? (texIds.get(bound) ?? 0) : 0;
            let width: number;
            let height: number;
            let sourceKind: string;
            let rawSource: unknown;
            if (fn === "texStorage2D") {
              width = Number(args[3]) || 0;
              height = Number(args[4]) || 0;
              sourceKind = "storage";
            } else if (fn === "texImage2D") {
              if (args.length === 6) {
                rawSource = args[5];
                const desc = describeSource(rawSource);
                width = desc.width;
                height = desc.height;
                sourceKind = desc.kind;
              } else {
                rawSource = args[8];
                width = Number(args[3]) || 0;
                height = Number(args[4]) || 0;
                sourceKind = describeSource(rawSource).kind;
              }
            } else {
              // texSubImage2D
              if (args.length === 7) {
                rawSource = args[6];
                const desc = describeSource(rawSource);
                width = desc.width;
                height = desc.height;
                sourceKind = desc.kind;
              } else {
                rawSource = args[8];
                width = Number(args[4]) || 0;
                height = Number(args[5]) || 0;
                sourceKind = describeSource(rawSource).kind;
              }
            }
            const drawnText =
              rawSource &&
              typeof HTMLCanvasElement !== "undefined" &&
              rawSource instanceof HTMLCanvasElement
                ? (canvasTexts.get(rawSource)?.join("") ?? "").trim()
                : "";
            const isTextCanvas =
              sourceKind === "HTMLCanvas" && drawnText.length > 0;
            const isEmptyAlloc =
              sourceKind === "storage" || sourceKind === "null";
            const prevRole = texId > 0 ? texRoles.get(texId) : undefined;
            const texRole: "text" | "other" = isEmptyAlloc
              ? (prevRole ?? "other")
              : prevRole === "other" || !isTextCanvas
                ? "other"
                : "text";
            if (texId > 0 && !isEmptyAlloc) texRoles.set(texId, texRole);
            const bytes = width * height * 4;
            if (fn !== "texSubImage2D" && texId > 0 && bytes > 0) {
              updateTexBytes(texId, bytes);
            }
            uploads.push({
              atMs: now(),
              fn,
              width,
              height,
              sourceKind,
              bytes,
              texId,
              drawnText,
              texRole,
            });
            return Reflect.apply(orig, this, args);
          },
        );
      };
      wrapUpload("texImage2D");
      wrapUpload("texSubImage2D");
      wrapUpload("texStorage2D");

      const origShaderSource = Reflect.get(proto, "shaderSource") as
        | ((
            this: WebGLRenderingContext,
            shader: WebGLShader,
            source: string,
          ) => void)
        | undefined;
      const origCreateShader = Reflect.get(proto, "createShader") as
        | ((this: WebGLRenderingContext, type: number) => WebGLShader | null)
        | undefined;
      const shaderTypes = new WeakMap<object, number>();
      if (origCreateShader) {
        Reflect.set(
          proto,
          "createShader",
          function (this: WebGLRenderingContext, type: number) {
            const s = origCreateShader.call(this, type);
            if (s) shaderTypes.set(s, type);
            return s;
          },
        );
      }
      if (origShaderSource) {
        Reflect.set(
          proto,
          "shaderSource",
          function (
            this: WebGLRenderingContext,
            shader: WebGLShader,
            source: string,
          ) {
            shaderLabels.set(
              shader,
              extractShaderLabel(source, shaderTypes.get(shader) ?? 0),
            );
            return origShaderSource.call(this, shader, source);
          },
        );
      }

      const origCompile = Reflect.get(proto, "compileShader") as
        | ((this: WebGLRenderingContext, shader: WebGLShader) => void)
        | undefined;
      if (origCompile) {
        Reflect.set(
          proto,
          "compileShader",
          function (this: WebGLRenderingContext, shader: WebGLShader) {
            const s0 = performance.now();
            const res = origCompile.call(this, shader);
            const dur = Math.round((performance.now() - s0) * 100) / 100;
            shadersCompiled++;
            shaderEvents.push({
              atMs: now(),
              fn: "compileShader",
              durationMs: dur,
              label: shaderLabels.get(shader) ?? "shader",
            });
            return res;
          },
        );
      }

      const origAttach = Reflect.get(proto, "attachShader") as
        | ((
            this: WebGLRenderingContext,
            program: WebGLProgram,
            shader: WebGLShader,
          ) => void)
        | undefined;
      if (origAttach) {
        Reflect.set(
          proto,
          "attachShader",
          function (
            this: WebGLRenderingContext,
            program: WebGLProgram,
            shader: WebGLShader,
          ) {
            const list = programShaders.get(program) ?? [];
            list.push(shaderLabels.get(shader) ?? "shader");
            programShaders.set(program, list);
            return origAttach.call(this, program, shader);
          },
        );
      }

      const origLink = Reflect.get(proto, "linkProgram") as
        | ((this: WebGLRenderingContext, program: WebGLProgram) => void)
        | undefined;
      if (origLink) {
        Reflect.set(
          proto,
          "linkProgram",
          function (this: WebGLRenderingContext, program: WebGLProgram) {
            const s0 = performance.now();
            const res = origLink.call(this, program);
            const dur = Math.round((performance.now() - s0) * 100) / 100;
            programsLinked++;
            shaderEvents.push({
              atMs: now(),
              fn: "linkProgram",
              durationMs: dur,
              label: (programShaders.get(program) ?? []).join("+") || "program",
            });
            return res;
          },
        );
      }
    };

    wrapProto(
      typeof WebGL2RenderingContext !== "undefined"
        ? WebGL2RenderingContext.prototype
        : undefined,
    );
    wrapProto(
      typeof WebGLRenderingContext !== "undefined"
        ? WebGLRenderingContext.prototype
        : undefined,
    );

    const origCreateElement = document.createElement.bind(document);
    document.createElement = (
      tag: string,
      options?: ElementCreationOptions,
    ) => {
      if (tag.toLowerCase() === "canvas") canvasesCreated++;
      return origCreateElement(tag, options);
    };

    // Track text painted onto 2D canvases so we know every changing-word texture by identity.
    if (typeof CanvasRenderingContext2D !== "undefined") {
      const proto2d = CanvasRenderingContext2D.prototype;
      const origFillText = Reflect.get(proto2d, "fillText") as
        | ((
            this: CanvasRenderingContext2D,
            text: string,
            x: number,
            y: number,
            maxWidth?: number,
          ) => void)
        | undefined;
      if (origFillText) {
        Reflect.set(
          proto2d,
          "fillText",
          function (
            this: CanvasRenderingContext2D,
            text: string,
            x: number,
            y: number,
            maxWidth?: number,
          ) {
            const list = canvasTexts.get(this.canvas) ?? [];
            list.push(String(text));
            canvasTexts.set(this.canvas, list);
            if (maxWidth === undefined) {
              origFillText.call(this, text, x, y);
            } else {
              origFillText.call(this, text, x, y, maxWidth);
            }
          },
        );
      }
      const origClearRect = Reflect.get(proto2d, "clearRect") as
        | ((
            this: CanvasRenderingContext2D,
            x: number,
            y: number,
            w: number,
            h: number,
          ) => void)
        | undefined;
      if (origClearRect) {
        Reflect.set(
          proto2d,
          "clearRect",
          function (
            this: CanvasRenderingContext2D,
            x: number,
            y: number,
            w: number,
            h: number,
          ) {
            canvasTexts.set(this.canvas, []);
            origClearRect.call(this, x, y, w, h);
          },
        );
      }
    }

    // Intercept `imageSmoothingQuality = "high"` on 2D contexts.
    for (const Ctor of [
      typeof CanvasRenderingContext2D !== "undefined"
        ? CanvasRenderingContext2D
        : undefined,
      typeof OffscreenCanvasRenderingContext2D !== "undefined"
        ? OffscreenCanvasRenderingContext2D
        : undefined,
    ]) {
      if (!Ctor) continue;
      const desc = Object.getOwnPropertyDescriptor(
        Ctor.prototype,
        "imageSmoothingQuality",
      );
      if (desc) {
        const getter = Reflect.get(desc, "get") as
          ((this: unknown) => ImageSmoothingQuality) | undefined;
        const setter = Reflect.get(desc, "set") as
          ((this: unknown, value: ImageSmoothingQuality) => void) | undefined;
        if (getter && setter) {
          Object.defineProperty(Ctor.prototype, "imageSmoothingQuality", {
            configurable: true,
            get(this: unknown): ImageSmoothingQuality {
              return Reflect.apply(getter, this, []);
            },
            set(this: unknown, val: ImageSmoothingQuality) {
              if (val === "high") {
                highSmoothingCalls.push({
                  atMs: now(),
                  stack: new Error("imageSmoothingQuality=high").stack ?? "",
                });
              }
              Reflect.apply(setter, this, [val]);
            },
          });
        }
      }
    }

    let frameRaf: number | undefined;
    let frameTimes: number[] = [];
    const tickFrames = () => {
      frameTimes.push(performance.now());
      frameRaf = requestAnimationFrame(tickFrames);
    };

    window.__mechanariaWebGLMeter = {
      reset() {
        texturesCreated = 0;
        texturesDeleted = 0;
        shadersCompiled = 0;
        programsLinked = 0;
        canvasesCreated = 0;
        uploads.length = 0;
        shaderEvents.length = 0;
        highSmoothingCalls.length = 0;
      },
      snapshot() {
        return {
          texturesCreated,
          texturesDeleted,
          liveTextureCount: texBytes.size,
          liveTextureBytes,
          peakTextureBytes,
          uploads: [...uploads],
          shadersCompiled,
          programsLinked,
          shaderEvents: [...shaderEvents],
          canvasesCreated,
          highSmoothingCalls: [...highSmoothingCalls],
        };
      },
      startFrames() {
        if (frameRaf !== undefined) cancelAnimationFrame(frameRaf);
        frameTimes = [];
        frameRaf = requestAnimationFrame(tickFrames);
      },
      stopFrames() {
        if (frameRaf !== undefined) {
          cancelAnimationFrame(frameRaf);
          frameRaf = undefined;
        }
        const frames = [...frameTimes];
        let longestMs = 0;
        for (let i = 1; i < frames.length; i++) {
          const dt = frames[i]! - frames[i - 1]!;
          if (dt > longestMs) longestMs = dt;
        }
        let worstHalfSecDraws = frames.length;
        if (frames.length >= 2) {
          const start = frames[0]!;
          const end = frames.at(-1)!;
          if (end - start >= 500) {
            worstHalfSecDraws = Infinity;
            for (const f of frames) {
              const winEnd = f + 500;
              if (winEnd > end) break;
              let c = 0;
              for (const t of frames) {
                if (t >= f && t < winEnd) c++;
              }
              if (c < worstHalfSecDraws) worstHalfSecDraws = c;
            }
          }
        }
        return {
          frames,
          longestMs: Math.round(longestMs * 100) / 100,
          worstHalfSecDraws:
            worstHalfSecDraws === Infinity ? 0 : worstHalfSecDraws,
        };
      },
    };
  });
}
