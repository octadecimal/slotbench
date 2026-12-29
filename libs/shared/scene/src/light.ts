import { type Matrix, type SceneNode, type Sprite } from "./drawing.js";
import type { Dimensions, Point } from "./geometry.js";
import type { isLamp, isSun, Layout, Look, Placement } from "./scene.js";

type Lamp = Extract<Parameters<typeof isLamp>[0], { reach: number }>;
type Sun = Extract<Parameters<typeof isSun>[0], { sun: object }>;
type LitPiece = {
  sprite: Sprite;
  foot: Point;
  elementId: string;
  amount: number;
};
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
  blend?: Sprite["blend"],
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

export function sceneSun(
  sun: Sun,
  node: SceneNode,
  layout: Layout,
  look: Look | undefined,
  parent: SceneNode,
  placement: Placement,
  angles: Sun["sun"] = sun.sun,
) {
  const { direction, rise } = angles;
  if (!Number.isFinite(direction) || direction < 0 || direction >= 360) {
    throw new RangeError("Sun direction must be at least 0 and less than 360");
  }
  if (!Number.isFinite(rise) || rise < 15 || rise > 80) {
    throw new RangeError("Sun rise must be between 15 and 80");
  }
  const strength = parent.opacity * (look?.sun?.strength ?? placement.opacity);
  if (!node.visible || !strength) return undefined;
  const { top, depth } = layout.ground ?? {
    top: layout.size.height / 3,
    depth: 0.3,
  };
  const radians = Math.PI / 180;
  return {
    top,
    depth,
    strength,
    directionX: Math.cos(direction * radians),
    directionZ: Math.sin(direction * radians),
    length: Math.min(2.6, 1 / Math.tan(rise * radians)),
  };
}

function sunTint(share: number, weight = 1) {
  return (
    "#" +
    [0.48, 0.61, 0.77]
      .map((channel) =>
        Math.round(255 * (1 - share * (1 - channel)) ** weight)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

export function drawLight(
  lamp: ReturnType<typeof sceneLight>,
  pieces: LitPiece[],
  sun?: ReturnType<typeof sceneSun>,
) {
  const ground: Sprite[] = [];
  let halo: Sprite | undefined;
  if (lamp) {
    const { id, x, y, floorY, depth, top, height, reach, strength, tint } =
      lamp;
    const poolEdge = Math.min(reach * depth, floorY - top);
    if (poolEdge > 0) {
      ground.push(
        spot(
          id,
          x,
          floorY,
          reach * 2,
          poolEdge * 2,
          strength * 0.36 * fade(poolEdge / (0.5 * reach * depth)),
          tint,
          "screen",
        ),
      );
    }
    const diameter = Math.min((reach * 2) / 3, height * 4);
    halo = spot(id, x, y, diameter, diameter, strength * 0.8, tint, "screen");
  }
  const light = sun ?? lamp;
  if (!light) return { ground, halo };
  const { top, depth, strength } = light;
  for (const { sprite, foot, elementId, amount } of pieces) {
    if (!amount) continue;
    const { size, transform: m, opacity, imageId } = sprite;
    const frame = sprite.kind === "frame";
    const dx = lamp && !sun ? foot.x - lamp.x : 0;
    const dz = lamp && !sun ? (foot.y - lamp.floorY) / depth : 0;
    const distance = Math.hypot(dx, dz);
    const power =
      lamp && !sun ? strength / (1 + (distance / lamp.reach) ** 2) : strength;
    const h = size.height * Math.hypot(m.c, m.d);
    const w = size.width * Math.hypot(m.a, m.b);
    const distanceToHorizon = foot.y - top;

    if (distanceToHorizon > 0) {
      const patchHeight = Math.min(w * depth * 0.16, distanceToHorizon * 2);
      const patch =
        amount * opacity * 0.78 * fade(distanceToHorizon / (w * depth * 0.08));
      if (!frame)
        ground.push(
          spot(
            elementId,
            foot.x,
            foot.y,
            w * 0.55,
            patchHeight,
            sun ? 1 : patch,
            sun ? sunTint(patch * strength) : black,
            sun ? "multiply" : undefined,
          ),
        );

      const near = lamp && !sun ? fade(distance / lamp.height) : 1;
      const directionX = sun?.directionX ?? (distance ? dx / distance : 0);
      const directionZ = sun?.directionZ ?? (distance ? dz / distance : 0);
      const length =
        h *
        (sun?.length ?? Math.min(2.6, 0.45 + distance / lamp!.height / 6)) *
        near;
      const alpha =
        amount *
        (sun ? opacity * power : Math.min(0.92, opacity * power * near));
      const softness = sun || frame ? 3 : 3 * clamp(distance / lamp!.reach);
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
        const border = frame
          ? 4 * framePadding(size)
          : softnessRadius(size, 3) + mipBorder;
        const back = Math.max(
          0,
          ...[-border, size.width + border].flatMap((u) =>
            [-border, size.height + border].map(
              (v) => flat * (m.b * u + m.d * v + m.ty - foot.y),
            ),
          ),
        );
        const shorten = back > distanceToHorizon ? distanceToHorizon / back : 1;
        const horizonFade = fade((shorten * Math.abs(flat)) / 0.12);
        const shadowAlpha = sun
          ? alpha * horizonFade
          : (1 - (1 - alpha) ** weight) * horizonFade;
        if (!shadowAlpha) continue;
        const across = skew * shorten;
        const down = flat * shorten;
        const q: Matrix = {
          a: m.a - across * m.b,
          b: -down * m.b,
          c: m.c - across * m.d,
          d: -down * m.d,
          tx: m.tx - across * (m.ty - foot.y),
          ty: foot.y - down * (m.ty - foot.y),
        };
        for (const [step, mix] of [
          [low, 1 - fraction],
          [low + 1, fraction],
        ] as const) {
          if (!mix) continue;
          const pad = frame
            ? framePadding(size)
            : softnessRadius(size, step) + mipBorder;
          const picture = frame ? framePictureSize(size) : size;
          const scaleX = size.width / picture.width;
          const scaleY = size.height / picture.height;
          ground.push({
            kind: "lightEffect",
            elementId,
            imageId: frame
              ? `:light:frame:${size.width}:${size.height}:${imageId}`
              : lightPictureId(imageId, step, pad),
            size: {
              width: picture.width + 2 * pad,
              height: picture.height + 2 * pad,
            },
            transform: {
              a: q.a * scaleX,
              b: q.b * scaleX,
              c: q.c * scaleY,
              d: q.d * scaleY,
              tx: q.tx - (q.a * scaleX + q.c * scaleY) * pad,
              ty: q.ty - (q.b * scaleX + q.d * scaleY) * pad,
            },
            tint: sun ? sunTint(shadowAlpha, weight) : black,
            opacity: sun ? 1 : 1 - (1 - shadowAlpha) ** mix,
            ...(sun && { blend: "multiply" as const }),
          });
        }
      }
    }
  }
  return { ground, halo };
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

function framePictureSize(size: Dimensions) {
  return {
    width: Math.ceil(size.width / 4),
    height: Math.ceil(size.height / 4),
  };
}

function framePadding(size: Dimensions) {
  const quarter = framePictureSize(size);
  return (
    mipBorder +
    Math.max(1, Math.round(0.14 * Math.min(quarter.width, quarter.height)))
  );
}

function framePicture(pixels: Uint8Array, size: Dimensions) {
  const { width, height } = size;
  const outside = new Uint8Array(width * height);
  const pending: number[] = [];
  const visit = (i: number) => {
    if (outside[i] || pixels[i * 4 + 3]) return;
    outside[i] = 1;
    pending.push(i);
  };
  for (let x = 0; x < width; x++) {
    visit(x);
    visit((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  while (pending.length) {
    const i = pending.pop()!;
    const x = i % width;
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i < (height - 1) * width) visit(i + width);
  }
  const quarter = framePictureSize(size);
  const reduced = new Uint8Array(quarter.width * quarter.height * 4);
  for (let y = 0; y < quarter.height; y++) {
    for (let x = 0; x < quarter.width; x++) {
      let sum = 0;
      let count = 0;
      for (let v = y * 4; v < Math.min(height, (y + 1) * 4); v++) {
        for (let u = x * 4; u < Math.min(width, (x + 1) * 4); u++) {
          const i = v * width + u;
          sum += pixels[i * 4 + 3] || (outside[i] ? 0 : 255);
          count++;
        }
      }
      reduced[(y * quarter.width + x) * 4 + 3] = Math.round(sum / count);
    }
  }
  return shadowPicture(reduced, quarter, framePadding(size) - mipBorder);
}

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
const frameId = /^:light:frame:(\d+):(\d+):(.+)$/;

/** Generates and caches transient pictures by their original artwork buffer. */
export function lightEffectPixels(
  sprite: Sprite,
  images: ReadonlyMap<string, Uint8Array>,
) {
  if (sprite.imageId === spotId) return softSpot;
  const frame = frameId.exec(sprite.imageId);
  const match = /^:light:([0-3]):(\d+):(.+)$/.exec(sprite.imageId);
  const id = frame?.[3] ?? match?.[3];
  if (!id) return undefined;
  const pixels = images.get(id);
  if (!pixels) return undefined;
  let cache = pictures.get(pixels);
  if (!cache) {
    cache = new Map();
    pictures.set(pixels, cache);
  }
  const key = sprite.imageId;
  let rgba = cache.get(key);
  if (!rgba) {
    if (frame) {
      const size = { width: Number(frame[1]), height: Number(frame[2]) };
      if (pixels.length !== size.width * size.height * 4) return undefined;
      rgba = framePicture(pixels, size);
      cache.set(key, rgba);
      return rgba;
    }
    const { width, height } = sprite.size;
    const border = Number(match![2]);
    const size = { width: width - 2 * border, height: height - 2 * border };
    if (pixels.length !== size.width * size.height * 4) return undefined;
    rgba = shadowPicture(pixels, size, border - mipBorder);
    cache.set(key, rgba);
  }
  return rgba;
}

/** Describes all four shadow textures so the renderer can upload them before motion. */
export function shadowPictureSprites(sprite: Sprite): Sprite[] {
  return [0, 1, 2, 3].map((step) => {
    const pad = softnessRadius(sprite.size, step) + mipBorder;
    const size = {
      width: sprite.size.width + 2 * pad,
      height: sprite.size.height + 2 * pad,
    };
    return {
      ...sprite,
      kind: "lightEffect",
      imageId: lightPictureId(sprite.imageId, step, pad),
      size,
    };
  });
}

export function lightEffectSource(sprite: Sprite) {
  return (
    frameId.exec(sprite.imageId)?.[3] ??
    /^:light:[0-3]:[0-9]+:(.+)$/.exec(sprite.imageId)?.[1]
  );
}
