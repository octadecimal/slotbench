import {
  transformPoint,
  type Matrix,
  type SceneNode,
  type Sprite,
} from "./drawing.js";
import type { Dimensions, Point } from "./geometry.js";
import type { Element, Layout, Look, Placement } from "./scene.js";

type Lamp = Extract<Element, { kind: "light" }>;
type LitPiece = { sprite: Sprite; foot: Point; elementId: string };
const spotSize = { width: 64, height: 64 };
const spotId = ":light:spot";
const black = "#000000";

function spot(
  elementId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  opacity: number,
  tint: string,
  blend?: "screen",
): Sprite {
  return {
    kind: "lightEffect",
    elementId,
    opacity,
    tint,
    imageId: spotId,
    size: spotSize,
    transform: {
      a: width / spotSize.width,
      b: 0,
      c: 0,
      d: height / spotSize.height,
      tx: x - width / 2,
      ty: y - height / 2,
    },
    ...(blend && { blend }),
  };
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const fade = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};

export function sceneLight(
  lamp: Lamp,
  node: SceneNode,
  layout: Layout,
  look: Look | undefined,
  parent: SceneNode,
  placement: Placement,
) {
  const strength =
    parent.opacity * (look?.light?.strength ?? placement.opacity);
  if (!node.visible || !strength) return undefined;
  const m = node.world;
  const scale = Math.hypot(m.a, m.b) / 2 + Math.hypot(m.c, m.d) / 2;
  const tint = look?.light?.tint ?? lamp.tint;
  const { top, depth } = layout.ground ?? {
    top: layout.size.height / 3,
    depth: 0.3,
  };
  const height = lamp.height * scale;
  const reach = lamp.reach * scale;
  const floorY = Math.max(top, m.ty + height);
  return {
    id: lamp.id,
    x: m.tx,
    y: m.ty,
    floorY,
    depth,
    top,
    height,
    reach,
    strength,
    tint,
  };
}

function softnessRadius(size: Dimensions, step: number) {
  // The 13 px soft edge of a 160 px caster scales with its outline.
  return Math.max(
    1,
    Math.round(
      Math.min(size.width, size.height) * (13 / 160) * ((step + 1) / 4),
    ),
  );
}

export function drawLight(
  light: NonNullable<ReturnType<typeof sceneLight>>,
  pieces: LitPiece[],
) {
  const { id, x, y, floorY, depth, top, height, reach, strength, tint } = light;
  const ground: Sprite[] = [];
  const poolEdge = Math.min(reach * depth, floorY - top);
  if (poolEdge > 0) {
    ground.push(
      spot(
        id,
        x,
        floorY,
        reach * 2,
        poolEdge * 2,
        strength * 0.36 * fade(poolEdge / (reach * depth)),
        tint,
        "screen",
      ),
    );
  }
  for (const { sprite, foot, elementId } of pieces) {
    const { size, transform: m, opacity, imageId } = sprite;
    const dx = foot.x - x;
    const dz = (foot.y - floorY) / depth;
    const distance = Math.hypot(dx, dz);
    const power = strength / (1 + (distance / reach) ** 2);
    const h = size.height * Math.hypot(m.c, m.d);
    const w = size.width * Math.hypot(m.a, m.b);
    const distanceToHorizon = foot.y - top;

    if (distanceToHorizon > 0) {
      const patchHeight = Math.min(w * depth * 0.16, distanceToHorizon * 2);
      ground.push(
        spot(
          elementId,
          foot.x,
          foot.y,
          w * 0.55,
          patchHeight,
          opacity * 0.78 * fade(distanceToHorizon / (w * depth * 0.08)),
          black,
        ),
      );

      const near = fade(distance / height);
      const directionX = distance ? dx / distance : 0;
      const directionZ = distance ? dz / distance : 0;
      const length = h * Math.min(2.6, 0.45 + distance / height / 6) * near;
      const alpha = Math.min(0.92, opacity * power * near);
      const softness = 3 * clamp(distance / reach);
      const low = Math.floor(softness);
      const fraction = softness - low;
      const forward = fade((directionZ + 0.22) / 0.44);

      // Project the world-space silhouette around its contact, then shorten it at the horizon.
      for (const [sign, weight] of [
        [-1, 1 - forward],
        [1, forward],
      ] as const) {
        if (!weight || !alpha) continue;
        const skew = (directionX * length) / h;
        const flat =
          sign * Math.max(0.12, (Math.abs(directionZ) * length * depth) / h);
        const q: Matrix = {
          a: m.a - skew * m.b,
          b: -flat * m.b,
          c: m.c - skew * m.d,
          d: -flat * m.d,
          tx: m.tx - skew * (m.ty - foot.y),
          ty: foot.y - flat * (m.ty - foot.y),
        };
        const border = softnessRadius(size, 3) + mipBorder;
        const back = Math.max(
          0,
          ...[-border, size.width + border].flatMap((u) =>
            [-border, size.height + border].map(
              (v) => foot.y - transformPoint(q, { x: u, y: v }).y,
            ),
          ),
        );
        const shorten = back > distanceToHorizon ? distanceToHorizon / back : 1;
        const shadowAlpha =
          (1 - (1 - alpha) ** weight) * fade((shorten * Math.abs(flat)) / 0.12);
        if (!shadowAlpha) continue;
        q.b *= shorten;
        q.d *= shorten;
        q.ty = foot.y + (q.ty - foot.y) * shorten;
        for (const [step, mix] of [
          [low, 1 - fraction],
          [low + 1, fraction],
        ] as const) {
          if (!mix) continue;
          const pad = softnessRadius(size, step) + mipBorder;
          ground.push({
            kind: "lightEffect",
            elementId,
            imageId: lightPictureId(imageId, step, pad),
            size: {
              width: size.width + 2 * pad,
              height: size.height + 2 * pad,
            },
            transform: {
              ...q,
              tx: q.tx - (q.a + q.c) * pad,
              ty: q.ty - (q.b + q.d) * pad,
            },
            tint: black,
            opacity: 1 - (1 - shadowAlpha) ** mix,
          });
        }
      }
    }
  }
  const diameter = Math.min(reach, height * 4);
  return {
    ground,
    halo: spot(id, x, y, diameter, diameter, strength * 0.8, tint, "screen"),
  };
}

function lightPictureId(id: string, step: number, pad: number) {
  return `:light:${step}:${pad}:${id}`;
}

function whitePicture(alpha: Uint8Array): Uint8Array {
  const rgba = new Uint8Array(alpha.length * 4).fill(255);
  for (let i = 0; i < alpha.length; i++) rgba[i * 4 + 3] = alpha[i]!;
  return rgba;
}

const softSpot = whitePicture(
  Uint8Array.from({ length: spotSize.width * spotSize.height }, (_, i) =>
    Math.round(
      255 *
        (1 -
          fade(
            Math.hypot(
              ((i % spotSize.width) + 0.5) / 32 - 1,
              (Math.floor(i / spotSize.width) + 0.5) / 32 - 1,
            ),
          )),
    ),
  ),
);

// The blank guard keeps the mip sampler from leaving color on the edge of a thin shadow.
const mipBorder = 10;

function shadowPicture(
  pixels: Uint8Array,
  { width, height }: Dimensions,
  radius: number,
) {
  const border = radius + mipBorder;
  const stride = width + border * 2;
  const rows = height + border * 2;
  const horizontal = new Float32Array(stride * rows);
  const alpha = new Uint8Array(stride * rows);
  const diameter = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width + 2 * radius; x++) {
      if (x < width) sum += pixels[(y * width + x) * 4 + 3]!;
      if (x >= diameter) sum -= pixels[(y * width + x - diameter) * 4 + 3]!;
      horizontal[(y + border) * stride + x + mipBorder] = sum / diameter;
    }
  }
  for (let x = 0; x < width + 2 * radius; x++) {
    let sum = 0;
    for (let y = 0; y < height + 2 * radius; y++) {
      if (y < height) sum += horizontal[(y + border) * stride + x + mipBorder]!;
      if (y >= diameter)
        sum -= horizontal[(y + border - diameter) * stride + x + mipBorder]!;
      alpha[(y + mipBorder) * stride + x + mipBorder] = Math.round(
        sum / diameter,
      );
    }
  }
  return whitePicture(alpha);
}

const pictures = new WeakMap<Uint8Array, Map<string, Uint8Array>>();

/** Generates and caches transient pictures by their original artwork buffer. */
export function lightEffectPixels(
  sprite: Sprite,
  images: ReadonlyMap<string, Uint8Array>,
) {
  if (sprite.imageId === spotId) return softSpot;
  const match = /^:light:([0-3]):(\d+):(.+)$/.exec(sprite.imageId);
  if (!match) return undefined;
  const [, number, padding, id] = match;
  const step = Number(number);
  const pixels = images.get(id!);
  if (!pixels) return undefined;
  let cache = pictures.get(pixels);
  if (!cache) {
    cache = new Map();
    pictures.set(pixels, cache);
  }
  const key = `${step}:${sprite.size.width}:${sprite.size.height}`;
  let rgba = cache.get(key);
  if (!rgba) {
    const { width, height } = sprite.size;
    const border = Number(padding);
    const size = { width: width - 2 * border, height: height - 2 * border };
    if (pixels.length !== size.width * size.height * 4) return undefined;
    rgba = shadowPicture(pixels, size, border - mipBorder);
    cache.set(key, rgba);
  }
  return rgba;
}

/** Prepares all four pictures of one artwork before moving the light. */
export function prepareLightPictures(
  sprite: Sprite,
  images: ReadonlyMap<string, Uint8Array>,
) {
  for (let step = 0; step < 4; step++) {
    const pad = softnessRadius(sprite.size, step) + mipBorder;
    const size = {
      width: sprite.size.width + 2 * pad,
      height: sprite.size.height + 2 * pad,
    };
    lightEffectPixels(
      { ...sprite, imageId: lightPictureId(sprite.imageId, step, pad), size },
      images,
    );
  }
}

export function lightEffectSource(sprite: Sprite) {
  return /^:light:[0-3]:[0-9]+:(.+)$/.exec(sprite.imageId)?.[1];
}
