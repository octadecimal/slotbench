import { defaultFilterVert, Filter, GlProgram, type Container } from "pixi.js";
import type { EffectMoment } from "../effect-moment.js";

type Sheen = Extract<EffectMoment["recipe"], { kind: "sheen" }>;

const glFragment = `
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform highp vec4 uInputSize;
uniform highp vec4 uOutputFrame;
uniform vec4 uColor;
uniform vec4 uSweep;
void main() {
  vec2 uv = vTextureCoord;
  vec4 art = texture(uTexture, uv);
  highp vec2 position = uv / (uOutputFrame.zw * uInputSize.zw);
  float amount = 1. - smoothstep(0., uSweep.w, abs(dot(position - .5, uSweep.xy) - uSweep.z));
  finalColor = vec4(mix(art.rgb, uColor.rgb * art.a, amount * uColor.a), art.a);
}`;

const pool: [Filter, Float32Array, Float32Array][] = [];

export function warmSheenFilter() {
  if (!pool.length) {
    const c = new Float32Array(4);
    const s = new Float32Array(4);
    pool.push([
      new Filter({
        glProgram: GlProgram.from({
          vertex: defaultFilterVert,
          fragment: glFragment,
          preferredVertexPrecision: "highp",
          preferredFragmentPrecision: "highp",
        }),
        resources: {
          outline: {
            uColor: { value: c, type: "vec4<f32>" },
            uSweep: { value: s, type: "vec4<f32>" },
          },
        },
        resolution: "inherit",
        antialias: "inherit",
      }),
      c,
      s,
    ]);
  }
  return pool[0]![0];
}

export function outlineDrawing() {
  warmSheenFilter();
  const entry = pool.pop()!;
  const [filter, color, sweep] = entry;
  let artwork: Container | undefined;
  function hide() {
    if (artwork) {
      artwork.filters =
        artwork.filters?.filter((item) => item !== filter) ?? [];
    }
    artwork = undefined;
  }
  return {
    hide,
    draw(next: Container, recipe: Sheen) {
      color[0] = (recipe.color >> 16) / 255;
      color[1] = ((recipe.color >> 8) & 255) / 255;
      color[2] = (recipe.color & 255) / 255;
      color[3] = recipe.opacity;
      const x = Math.cos(recipe.angle);
      const y = Math.sin(recipe.angle);
      const travel = Math.abs(x) + Math.abs(y) + recipe.width;
      sweep.set([
        x,
        y,
        (recipe.progress - 0.5) * travel,
        (recipe.width * travel) / 2,
      ]);
      artwork = next;
      next.filters = [...(next.filters ?? []), filter];
    },
    destroy() {
      hide();
      pool.push(entry);
    },
  };
}
