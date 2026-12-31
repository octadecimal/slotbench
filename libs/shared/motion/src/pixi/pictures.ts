import { Container, Rectangle, Sprite, Texture } from "pixi.js";
import type { EffectMoment } from "../effect-moment.js";
import type { FramesMoment } from "../frames.js";
import { fitFrameBox } from "../frames-sample.js";
import type { PlaceBox } from "../place.js";

type Particles = Extract<EffectMoment["recipe"], { kind: "particles" }>;
type Sheet = Pick<FramesMoment, "count" | "columns">;

const cachedSheets = new WeakMap<Texture, Record<string, readonly Texture[]>>();

export function sheetFrames(source: Texture, { count, columns }: Sheet) {
  let bySpec = cachedSheets.get(source);
  if (!bySpec) cachedSheets.set(source, (bySpec = {}));
  const key = `${count}:${columns}`;
  let list = bySpec[key];
  if (!list || list[0]?.destroyed) {
    const { x, y, width, height } = source.frame;
    const w = width / columns;
    const h = height / Math.ceil(count / columns);
    list = bySpec[key] = Array.from(
      { length: count },
      (_, i) =>
        new Texture({
          source: source.source,
          frame: new Rectangle(
            x + (i % columns) * w,
            y + Math.floor(i / columns) * h,
            w,
            h,
          ),
        }),
    );
  }
  return list;
}

export function frameDrawing(source: Texture, sheet: Sheet) {
  const frames = sheetFrames(source, sheet);
  const view = new Sprite();
  view.anchor.set(0.5);
  return {
    view,
    draw(frame: number, place: PlaceBox) {
      const tex = (view.texture = frames[frame] ?? frames[0] ?? source);
      const b = fitFrameBox(place, tex.width, tex.height);
      view.position.set(b.x + b.width / 2, b.y + b.height / 2);
      view.scale.set(b.width / tex.width);
    },
    destroy() {
      if (!view.destroyed) view.destroy();
    },
  };
}

// Shared for the life of the page: four small shape textures, reused across players with zero per-round work.
const shapeTextures: Partial<
  Record<"circle" | "star" | "coin" | "light", Texture>
> = {};

export function shapeTexture(shape: "circle" | "star" | "coin" | "light") {
  const cached = shapeTextures[shape];
  if (cached && !cached.destroyed) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d")!;
  context.fillStyle = "#fff";
  context.beginPath();
  if (shape === "star") {
    for (let point = 0; point < 10; point++) {
      const angle = (point * Math.PI) / 5 - Math.PI / 2;
      const radius = point % 2 ? 28 : 62;
      context.lineTo(
        64 + Math.cos(angle) * radius,
        64 + Math.sin(angle) * radius,
      );
    }
    context.fill();
  } else {
    if (shape === "light") {
      const g = context.createRadialGradient(64, 64, 0, 64, 64, 64);
      g.addColorStop(0.1, "#fff");
      g.addColorStop(0.3, "#fff9");
      g.addColorStop(0.6, "#fff2");
      g.addColorStop(1, "#fff0");
      context.fillStyle = g;
    }
    if (shape === "coin") {
      const g = context.createRadialGradient(44, 42, 8, 64, 64, 64);
      g.addColorStop(0, "#fff");
      g.addColorStop(0.6, "#eee");
      g.addColorStop(1, "#bbb");
      context.fillStyle = g;
    }
    const tau = Math.PI * 2;
    context.arc(64, 64, 62, 0, tau);
    context.fill();
    if (shape === "coin") {
      context.strokeStyle = "#bbb";
      context.lineWidth = 7;
      context.beginPath();
      context.arc(64, 64, 56, 0, tau);
      context.stroke();
      context.fillStyle = "#eee";
      context.lineWidth = 3;
      context.beginPath();
      context.arc(64, 64, 21, 0, tau);
      context.fill();
      context.stroke();
    }
  }
  const texture = Texture.from(canvas, true);
  texture.source.autoGenerateMipmaps = true;
  shapeTextures[shape] = texture;
  return texture;
}

export function particlePicture(
  sprite: Particles["sprite"],
  pictures: ReadonlyMap<string, Texture>,
) {
  const texture =
    sprite.kind === "shape"
      ? typeof document < "u"
        ? shapeTexture(sprite.shape)
        : undefined
      : pictures.get(
          sprite.kind === "frames" ? sprite.sheet : sprite.pictureId,
        );
  const frames =
    texture && sprite.kind === "frames"
      ? sheetFrames(texture, sprite)
      : undefined;
  return { texture, frames };
}

export function particleDrawing(
  sprite: Particles["sprite"],
  pictures: ReadonlyMap<string, Texture>,
) {
  const { texture, frames } = particlePicture(sprite, pictures);
  if (!texture) return;
  const isCoin = sprite.kind === "shape" && sprite.shape === "coin";
  // Consecutive sprites share their sheet source, so Pixi batches them together.
  const view = new Container();
  if (sprite.kind === "shape" && sprite.shape === "light")
    view.blendMode = "add";
  const pool: Sprite[] = [];
  return {
    view,
    draw(
      particles: Particles["particles"],
      { x, y, width, height }: PlaceBox,
      edge?: "top" | "bottom",
    ) {
      view.position.set(x + width / 2, y + height / 2);
      const edgeY = edge ? (edge === "top" ? -height : height) / 2 : 0;
      for (let index = 0; index < particles.length; index++) {
        const sample = particles[index]!;
        const frame = frames?.[sample.frame] ?? texture;
        let particle = pool[index];
        if (!particle) {
          particle = view.addChild(new Sprite());
          particle.anchor.set(0.5);
          pool.push(particle);
        }
        particle.visible = true;
        particle.texture = frame;
        particle.position.set(
          sample.x + (sample.edge ?? 0) * width,
          sample.y + edgeY,
        );
        const scale = sample.size / Math.max(frame.width, frame.height);
        particle.rotation = isCoin
          ? ((sample.id % 11) - 5) * 0.04
          : sample.angle;
        particle.scale.set(
          isCoin
            ? scale * Math.max(0.14, Math.abs(Math.cos(sample.angle)))
            : scale,
          scale,
        );
        particle.tint = sample.color;
        particle.alpha = sample.opacity;
      }
      for (let index = particles.length; index < pool.length; index++) {
        pool[index]!.visible = false;
      }
    },
    destroy() {
      if (!view.destroyed) view.destroy({ children: true });
      pool.length = 0;
    },
  };
}
