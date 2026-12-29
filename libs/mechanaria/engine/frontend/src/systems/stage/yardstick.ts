import { Container, Sprite, Texture, WebGLRenderer } from "pixi.js";
import { computeResolution, type MaxSharpness } from "./sharpness.ts";

export interface YardstickOptions {
  readonly canvas: HTMLCanvasElement;
  readonly layers: number;
  readonly fitScale?: number | undefined;
  readonly maxSharpness?: MaxSharpness | undefined;
}

export interface YardstickResult {
  readonly frames: number;
  readonly elapsedMs: number;
  readonly fps: number;
  readonly width: number;
  readonly height: number;
  readonly renderer: string;
}

export interface Yardstick {
  readonly measure: (durationMs: number) => Promise<YardstickResult>;
  readonly stop: () => void;
}

/**
 * Engine yardstick for Part 2: uses the same PixiJS WebGLRenderer settings (`antialias: true`,
 * `backgroundAlpha: 0`), the same phone point and sharpness limits, and full-screen real-size
 * RGBA textures drawn `layers` times per frame.
 */
export async function createYardstick({
  canvas,
  layers,
  fitScale,
  maxSharpness,
}: YardstickOptions): Promise<Yardstick> {
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const dpr = devicePixelRatio;
  // Match phone point & sharpness limits (coarse pointer read once at creation).
  const coarsePointer =
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  const effectiveFitScale = fitScale ?? Math.min(width / 1600, height / 900);
  const resolution = computeResolution({
    width,
    height,
    dpr,
    fitScale: effectiveFitScale,
    coarsePointer,
    maxSharpness,
    step: 0,
  });

  const renderer = new WebGLRenderer();
  await renderer.init({
    canvas,
    backgroundAlpha: 0,
    antialias: true,
    resolution,
  });
  renderer.resize(width, height, resolution);

  const pw = Math.max(1, Math.round(width * resolution));
  const ph = Math.max(1, Math.round(height * resolution));

  // Build real full-size textures matching the backing pixel dimensions.
  const textures: Texture[] = [];
  const root = new Container();
  for (let i = 0; i < layers; i++) {
    const offscreen = document.createElement("canvas");
    offscreen.width = pw;
    offscreen.height = ph;
    const ctx = offscreen.getContext("2d");
    if (ctx) {
      const grad = ctx.createLinearGradient(0, 0, pw, ph);
      grad.addColorStop(0, `rgba(${40 + i * 30}, ${90 + i * 20}, 180, 0.72)`);
      grad.addColorStop(1, `rgba(180, ${60 + i * 25}, ${40 + i * 30}, 0.72)`);
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, pw, ph);
    }
    const texture = Texture.from(offscreen);
    textures.push(texture);
    const sprite = new Sprite(texture);
    sprite.width = width;
    sprite.height = height;
    root.addChild(sprite);
  }

  let rendererName = "";
  const gl = canvas.getContext("webgl2") ?? canvas.getContext("webgl");
  if (gl) {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    rendererName = ext
      ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL))
      : String(gl.getParameter(gl.RENDERER));
  }

  return {
    async measure(durationMs) {
      // Warm up SwiftShader pipeline and textures before timing begins.
      await new Promise<void>((resolve) => {
        let warm = 0;
        const step = () => {
          renderer.render(root);
          warm++;
          if (warm >= 6) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      let frames = 0;
      const start = performance.now();
      const end = await new Promise<number>((resolve) => {
        const tick = () => {
          renderer.render(root);
          frames++;
          const now = performance.now();
          if (now - start >= durationMs) resolve(now);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const elapsedMs = Math.max(1, end - start);
      return {
        frames,
        elapsedMs,
        fps: (frames * 1000) / elapsedMs,
        width: pw,
        height: ph,
        renderer: rendererName,
      };
    },
    stop() {
      for (const tex of textures) tex.destroy(true);
      root.destroy({ children: true });
      renderer.destroy();
    },
  };
}
