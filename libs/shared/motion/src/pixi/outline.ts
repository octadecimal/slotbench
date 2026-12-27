import { defaultFilterVert, Filter, GlProgram, type Container } from "pixi.js";
import type { EffectMoment } from "../effect-moment.js";

type Outline = Exclude<EffectMoment["recipe"], { kind: "particles" }>;

const glFragment = `
in vec2 vTextureCoord;
out vec4 finalColor;
uniform sampler2D uTexture;
uniform vec4 uInputSize;
uniform vec4 uInputClamp;
uniform vec4 uOutputFrame;
uniform vec4 uColor;
uniform vec4 uSweep;
float alphaAt(vec2 point) {
  vec2 clamped = clamp(point, uInputClamp.xy, uInputClamp.zw);
  return texture(uTexture, clamped).a * float(all(equal(point, clamped)));
}
void main() {
  vec2 uv = vTextureCoord;
  vec4 art = texture(uTexture, uv);
  float amount;
  if (uSweep.w > 0.) {
    vec2 position = uv / (uOutputFrame.zw * uInputSize.zw);
    amount = 1. - smoothstep(0., uSweep.w, abs(dot(position - .5, uSweep.xy) - uSweep.z));
  } else {
    vec2 step = uInputSize.zw * uSweep.xy * uSweep.z;
    float neighbor = min(min(alphaAt(uv + vec2(step.x, 0.)), alphaAt(uv - vec2(step.x, 0.))),
      min(alphaAt(uv + vec2(0., step.y)), alphaAt(uv - vec2(0., step.y))));
    amount = max(0., 1. - neighbor / max(art.a, 0.0001));
  }
  finalColor = vec4(mix(art.rgb, uColor.rgb * art.a, amount * uColor.a), art.a);
}`;

export function outlineDrawing() {
  const color = new Float32Array(4);
  const sweep = new Float32Array(4);
  const filter = new Filter({
    glProgram: GlProgram.from({
      vertex: defaultFilterVert,
      fragment: glFragment,
      preferredVertexPrecision: "mediump",
    }),
    resources: {
      outline: {
        uColor: { value: color, type: "vec4<f32>" },
        uSweep: { value: sweep, type: "vec4<f32>" },
      },
    },
    resolution: "inherit",
    antialias: "inherit",
  });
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
    draw(next: Container, recipe: Outline, scaleFrom: Container) {
      color[0] = (recipe.color >> 16) / 255;
      color[1] = ((recipe.color >> 8) & 255) / 255;
      color[2] = (recipe.color & 255) / 255;
      color[3] = recipe.opacity;
      if (recipe.kind === "sheen") {
        const x = Math.cos(recipe.angle);
        const y = Math.sin(recipe.angle);
        const travel = Math.abs(x) + Math.abs(y) + recipe.width;
        sweep.set([
          x,
          y,
          (recipe.progress - 0.5) * travel,
          (recipe.width * travel) / 2,
        ]);
      } else {
        const { a, b, c, d } = scaleFrom.getGlobalTransform();
        sweep.set([Math.hypot(a, b), Math.hypot(c, d), recipe.radius, 0]);
      }
      artwork = next;
      next.filters = [...(next.filters ?? []), filter];
    },
    destroy() {
      hide();
      filter.destroy();
    },
  };
}
