import { Application, Texture } from "pixi.js";
import { momentAt } from "@slotbench/motion";
import { createRigDrawing } from "@slotbench/motion/pixi";
import {
  atlas,
  effects,
  fixture,
  packedEffects,
  packedTorso,
  packedWing,
  panel,
  sceneLayers,
  size,
  torso,
  variant,
  wing,
} from "./fixture.js";

export function picture(
  cut: boolean,
  color: boolean,
  scale: number,
  effect?: "shadow" | "glow",
) {
  const canvas = document.createElement("canvas");
  const dimensions = cut ? atlas : size;
  canvas.width = dimensions.width * scale;
  canvas.height = dimensions.height * scale;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(scale, scale);
  const body = (x: number) => {
    ctx.fillStyle = color ? "#9b73df" : "#ffffff";
    ctx.beginPath();
    ctx.ellipse(x + 23, 24, 16, 17, 0, 0, Math.PI * 2);
    ctx.fill();
    if (color) {
      ctx.fillStyle = "#eee8fd";
      ctx.fillRect(x + 15, 18, 8, 4);
    }
  };
  const sail = (x: number) => {
    ctx.fillStyle = color ? "#f5976a" : "#ffffff";
    ctx.beginPath();
    ctx.moveTo(x + 1, 19);
    ctx.lineTo(x + 28, 8);
    ctx.lineTo(x + 23, 26);
    ctx.lineTo(x + 5, 32);
    ctx.closePath();
    ctx.fill();
    if (color) {
      ctx.strokeStyle = "#77314f";
      ctx.beginPath();
      ctx.moveTo(x + 8, 25);
      ctx.lineTo(x + 23, 14);
      ctx.stroke();
    }
  };
  if (cut) {
    body(packedTorso.x);
    sail(packedWing.x);
  } else {
    if (effect) ctx.filter = effect === "shadow" ? "blur(1px)" : "blur(1.5px)";
    sail(wing.x);
    body(torso.x);
    if (effect === "glow") {
      ctx.filter = "none";
      ctx.globalCompositeOperation = "destination-out";
      sail(wing.x);
      body(torso.x);
    }
  }
  return canvas;
}

export function picturesFor(
  cut: boolean,
  scale = cut ? 0.5 : 1,
  distinctEffects = false,
) {
  const masks = cut ? packedEffects : effects;
  return new Map([
    [cut ? "packed" : variant.id, Texture.from(picture(cut, true, scale))],
    [
      masks.shadow,
      Texture.from(
        picture(cut, false, scale, distinctEffects ? "shadow" : undefined),
      ),
    ],
    [
      masks.glow,
      Texture.from(
        picture(cut, false, scale, distinctEffects ? "glow" : undefined),
      ),
    ],
  ]);
}

export async function openPanel(resolution = 1) {
  const app = new Application();
  await app.init({
    ...panel,
    preference: "webgl",
    resolution,
    autoStart: false,
    antialias: false,
    preserveDrawingBuffer: true,
    backgroundColor: "#292535",
  });
  return app;
}

export async function openRig(cut: boolean) {
  const app = await openPanel();
  const { rig, clip, motion } = fixture(cut);
  const drawing = createRigDrawing(
    app.stage,
    picturesFor(cut),
    rig,
    sceneLayers(),
  );
  return {
    canvas: app.canvas,
    draw(time: number) {
      const moment = momentAt(motion, clip, time);
      drawing.draw(moment);
      app.render();
      return moment;
    },
  };
}
