import {
  defaultFilterVert,
  Filter,
  GlProgram,
  GpuProgram,
  type Container,
} from "pixi.js";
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
  return texture(uTexture, clamp(point, uInputClamp.xy, uInputClamp.zw)).a
    * float(all(equal(point, clamp(point, uInputClamp.xy, uInputClamp.zw))));
}
void main() {
  vec2 uv = vTextureCoord;
  vec4 art = texture(uTexture, uv);
  float amount;
  if (uSweep.w > 0.) {
    vec2 position = uv / (uOutputFrame.zw * uInputSize.zw);
    amount = 1. - smoothstep(0., uSweep.w, abs(dot(position - .5, uSweep.xy) - uSweep.z));
  } else {
    vec2 step = uInputSize.zw * uSweep.z;
    amount = 1. - min(min(alphaAt(uv + vec2(step.x, 0.)), alphaAt(uv - vec2(step.x, 0.))),
      min(alphaAt(uv + vec2(0., step.y)), alphaAt(uv - vec2(0., step.y))));
  }
  finalColor = vec4(mix(art.rgb, uColor.rgb * art.a, amount * uColor.a), art.a);
}`;

const wgsl = `
struct FilterUniforms {
  inputSize: vec4f,
  inputPixel: vec4f,
  inputClamp: vec4f,
  outputFrame: vec4f,
  globalFrame: vec4f,
  outputTexture: vec4f,
}
struct OutlineUniforms { uColor: vec4f, uSweep: vec4f }
@group(0) @binding(0) var<uniform> globals: FilterUniforms;
@group(0) @binding(1) var uTexture: texture_2d<f32>;
@group(0) @binding(2) var uSampler: sampler;
@group(1) @binding(0) var<uniform> outline: OutlineUniforms;
struct Varying {
  @builtin(position) point: vec4f,
  @location(0) uv: vec2f,
  @location(1) position: vec2f,
}
@vertex fn vertex(@location(0) pos: vec2f) -> Varying {
  let p = pos * globals.outputFrame.zw + globals.outputFrame.xy;
  let output = globals.outputTexture;
  return Varying(
    vec4f(p * vec2f(2., 2. * output.z) / output.xy - vec2f(1., output.z), 0., 1.),
    pos * globals.outputFrame.zw * globals.inputSize.zw, pos);
}
fn alphaAt(point: vec2f) -> f32 {
  let bounded = clamp(point, globals.inputClamp.xy, globals.inputClamp.zw);
  return textureSampleLevel(uTexture, uSampler, bounded, 0.).a
    * select(0., 1., all(point == bounded));
}
@fragment fn fragment(input: Varying) -> @location(0) vec4f {
  let uv = input.uv;
  let art = textureSample(uTexture, uSampler, uv);
  let sweep = outline.uSweep;
  let color = outline.uColor;
  var amount: f32;
  if (sweep.w > 0.) {
    amount = 1. - smoothstep(0., sweep.w, abs(dot(input.position - vec2f(.5), sweep.xy) - sweep.z));
  } else {
    let distance = globals.inputSize.zw * sweep.z;
    let x = vec2f(distance.x, 0.);
    let y = vec2f(0., distance.y);
    amount = 1. - min(min(alphaAt(uv + x), alphaAt(uv - x)),
      min(alphaAt(uv + y), alphaAt(uv - y)));
  }
  return vec4f(mix(art.rgb, color.rgb * art.a, amount * color.a), art.a);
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
    gpuProgram: GpuProgram.from({
      vertex: { source: wgsl, entryPoint: "vertex" },
      fragment: { source: wgsl, entryPoint: "fragment" },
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
    if (artwork && !artwork.destroyed) {
      artwork.filters =
        artwork.filters?.filter((item) => item !== filter) ?? [];
    }
    artwork = undefined;
  }
  return {
    hide,
    draw(next: Container, recipe: Outline) {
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
        sweep.set([0, 0, recipe.radius, 0]);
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
