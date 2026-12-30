import type { YardstickResult } from "mechanaria-engine-core/systems/clock";
import { Container, Sprite, Texture, WebGLRenderer } from "pixi.js";

export type { YardstickResult };

/** Maximum backing points a phone gets in Part 2's yardstick. */
export const PHONE_YARDSTICK_POINTS = 1_750_000;

export interface YardstickOptions {
  readonly canvas: HTMLCanvasElement;
  readonly layers: number;
}

export interface Yardstick {
  readonly measure: (durationMs: number) => Promise<YardstickResult>;
  readonly stop: () => void;
}

/**
 * Engine yardstick for Part 2: uses the same PixiJS WebGLRenderer settings (`antialias: false`,
 * `backgroundAlpha: 0`), always sized to the phone point ceiling (1.75 million points, or the
 * screen's full density when that gives fewer points) regardless of a game's own `maxSharpness`,
 * and draws full-screen real-size RGBA textures `layers` times per frame.
 */
export async function createYardstick({
  canvas,
  layers,
}: YardstickOptions): Promise<Yardstick> {
  const width = Math.max(1, canvas.clientWidth);
  const height = Math.max(1, canvas.clientHeight);
  const dpr = devicePixelRatio;
  const resolution = Math.min(
    dpr,
    Math.sqrt(PHONE_YARDSTICK_POINTS / (width * height)),
  );

  const renderer = new WebGLRenderer();
  await renderer.init({
    canvas,
    backgroundAlpha: 0,
    antialias: false,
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
