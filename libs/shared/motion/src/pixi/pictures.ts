import { Container, Rectangle, Sprite, Texture } from "pixi.js";
import type { EffectMoment } from "../effect-moment.js";
import type { FramesMoment } from "../frames.js";
import type { PlaceBox } from "../place.js";

type Particles = Extract<EffectMoment["recipe"], { kind: "particles" }>;
type Sheet = Pick<FramesMoment, "count" | "columns">;

function sheetFrames(source: Texture, { count, columns }: Sheet) {
  const frames = new Map<number, Texture>();
  const { x, y, width, height } = source.frame;
  const cellWidth = width / columns;
  const cellHeight = height / Math.ceil(count / columns);
  return {
    get(index: number) {
      let texture = frames.get(index);
      if (!texture) {
        texture = new Texture({
          source: source.source,
          frame: new Rectangle(
            x + (index % columns) * cellWidth,
            y + Math.floor(index / columns) * cellHeight,
            cellWidth,
            cellHeight,
          ),
        });
        frames.set(index, texture);
      }
      return texture;
    },
    destroy() {
      for (const texture of frames.values()) texture.destroy();
      frames.clear();
    },
  };
}

export function frameDrawing(source: Texture, sheet: Sheet) {
  const frames = sheetFrames(source, sheet);
  const view = new Sprite();
  view.anchor.set(0.5);
  return {
    view,
    draw(frame: number, { x, y, width, height }: PlaceBox) {
      view.texture = frames.get(frame);
      view.position.set(x + width / 2, y + height / 2);
      view.scale.set(
        Math.min(width / view.texture.width, height / view.texture.height),
      );
    },
    destroy() {
      if (!view.destroyed) view.destroy();
      frames.destroy();
    },
  };
}

function shapeTexture(shape: "circle" | "star" | "coin") {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const context = canvas.getContext("2d")!;
  if (shape === "coin") {
    const face = context.createLinearGradient(0, 2, 0, 126);
    face.addColorStop(0, "#ffffff");
    face.addColorStop(0.55, "#e8e8e8");
    face.addColorStop(1, "#aeaeae");
    context.fillStyle = face;
    context.beginPath();
    context.arc(64, 64, 62, 0, Math.PI * 2);
    context.fill();

    // Rim with slightly darker lower edge
    const rim = context.createLinearGradient(0, 2, 0, 126);
    rim.addColorStop(0, "#d8d8d8");
    rim.addColorStop(1, "#8c8c8c");
    context.strokeStyle = rim;
    context.lineWidth = 8;
    context.beginPath();
    context.arc(64, 64, 56, 0, Math.PI * 2);
    context.stroke();

    // Soft light side
    const sheen = context.createLinearGradient(16, 16, 86, 86);
    sheen.addColorStop(0, "rgba(255,255,255,0.45)");
    sheen.addColorStop(0.6, "rgba(255,255,255,0)");
    context.fillStyle = sheen;
    context.beginPath();
    context.arc(64, 64, 52, 0, Math.PI * 2);
    context.fill();

    // Small raised middle
    context.fillStyle = "#c8c8c8";
    context.beginPath();
    context.arc(65, 66, 22, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#ffffff";
    context.beginPath();
    context.arc(64, 64, 21, 0, Math.PI * 2);
    context.fill();
  } else {
    context.fillStyle = "#fff";
    context.beginPath();
    if (shape === "circle") {
      context.arc(64, 64, 62, 0, Math.PI * 2);
    } else {
      for (let point = 0; point < 10; point++) {
        const angle = (point * Math.PI) / 5 - Math.PI / 2;
        const radius = point % 2 ? 28 : 62;
        context.lineTo(
          64 + Math.cos(angle) * radius,
          64 + Math.sin(angle) * radius,
        );
      }
    }
    context.fill();
  }
  const texture = Texture.from(canvas, true);
  texture.source.autoGenerateMipmaps = true;
  return texture;
}

export function particleDrawing(
  sprite: Particles["sprite"],
  pictures: ReadonlyMap<string, Texture>,
) {
  const texture =
    sprite.kind === "shape"
      ? shapeTexture(sprite.shape)
      : pictures.get(
          sprite.kind === "frames" ? sprite.sheet : sprite.pictureId,
        );
  if (!texture) return;
  const frames =
    sprite.kind === "frames" ? sheetFrames(texture, sprite) : undefined;
  const isCoin = sprite.kind === "shape" && sprite.shape === "coin";
  // Consecutive sprites share their sheet source, so Pixi batches them together.
  const view = new Container();
  const pool: Sprite[] = [];
  return {
    view,
    draw(particles: Particles["particles"], { x, y, width, height }: PlaceBox) {
      view.position.set(x + width / 2, y + height / 2);
      for (const [index, sample] of particles.entries()) {
        const frame = frames?.get(sample.frame) ?? texture;
        let particle = pool[index];
        if (!particle) {
          particle = view.addChild(new Sprite());
          particle.anchor.set(0.5);
          pool.push(particle);
        }
        particle.visible = true;
        particle.texture = frame;
        particle.position.set(sample.x, sample.y);
        const scale = sample.size / Math.max(frame.width, frame.height);
        if (isCoin) {
          particle.rotation = ((sample.id % 11) - 5) * 0.04;
          particle.scale.set(
            scale * Math.max(0.14, Math.abs(Math.cos(sample.angle))),
            scale,
          );
        } else {
          particle.rotation = sample.angle;
          particle.scale.set(scale);
        }
        particle.tint = sample.color;
        particle.alpha = sample.opacity;
      }
      for (let index = particles.length; index < pool.length; index++) {
        pool[index]!.visible = false;
      }
    },
    destroy() {
      if (!view.destroyed) view.destroy({ children: true });
      frames?.destroy();
      if (sprite.kind === "shape") texture.destroy(true);
      pool.length = 0;
    },
  };
}
