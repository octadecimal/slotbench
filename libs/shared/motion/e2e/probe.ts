import {
  Application,
  CanvasSource,
  Container,
  Matrix,
  Mesh,
  MeshGeometry,
  Sprite,
  Texture,
} from "pixi.js";
import { z } from "zod";
import { momentAt } from "@slotbench/motion";
import { createRigDrawing } from "@slotbench/motion/pixi";
import { buildRig, renderRigRest } from "../src/build.js";
import { openPanel, openRig, picture, picturesFor } from "../demo/drawing.js";
import {
  fixture,
  packedTorso,
  panel,
  sceneLayers,
  size,
} from "../demo/fixture.js";
import {
  outlineCheck,
  groupedSheet,
  layoutAndRigChoice,
  wholePieceShadow,
  emptySceneAndMissingSymbol,
  effectPlacesInView,
  rotatedZeroScaleGroups,
  updateSubjectBones,
  particleCalls,
  productExamples,
  symbolCells,
  releasePlayer,
  updateAndForget,
  translucentGlow,
  winFrames,
  stanceShadowAndGlow,
} from "./player-probe.js";

function canvas(width: number, height: number) {
  const result = document.createElement("canvas");
  result.width = width;
  result.height = height;
  return result;
}

export async function sheet(cut: boolean, times: readonly number[]) {
  const subject = await openRig(cut);
  const image = canvas(panel.width * 4, panel.height * 2);
  const context = image.getContext("2d")!;
  const moments = times.map((time, i) => {
    const moment = subject.draw(time);
    context.drawImage(
      subject.canvas,
      (i % 4) * panel.width,
      Math.floor(i / 4) * panel.height,
    );
    return moment;
  });
  image.id = "frames";
  document.body.replaceChildren(image);
  return moments;
}

export async function restDifference(
  cut: boolean,
  outline = false,
  resolution = 1,
) {
  const layers = sceneLayers(cut);
  const { motion, rig, clip } = fixture(cut, outline);
  const app = await openPanel(resolution);
  const textures = picturesFor(cut, 1, outline);
  const { width, height } = app.canvas;
  const context = canvas(width, height).getContext("2d")!;
  const pixels = () => {
    app.render();
    context.drawImage(app.canvas, 0, 0);
    return context.getImageData(0, 0, width, height).data;
  };
  for (const layer of layers) {
    let texture = textures.get(layer.imageId);
    if (cut) {
      const flat = canvas(size.width * resolution, size.height * resolution);
      const art = picture(true, layer.kind === "artwork", resolution);
      const first = rig.parts[0]!;
      const id =
        layer.kind === "artwork" ? first.pictureId : first.effects![layer.kind];
      if (layer.kind === "artwork" && resolution === 2) {
        const detail = art.getContext("2d")!;
        // Alternate device-pixel columns inside the opaque torso.
        detail.fillStyle = "#21170a";
        for (let x = 16; x < 28; x++)
          detail.fillRect(packedTorso.x + x, 22, 0.5, 8);
      }
      textures.set(
        id,
        new Texture({
          source: new CanvasSource({ resource: art, resolution }),
        }),
      );
      const ctx = flat.getContext("2d")!;
      ctx.scale(resolution, resolution);
      for (const { region, packed } of rig.parts) {
        const source = packed!.region;
        ctx.drawImage(
          art,
          source.x * resolution,
          source.y * resolution,
          source.width * resolution,
          source.height * resolution,
          region.x,
          region.y,
          region.width,
          region.height,
        );
      }
      texture = new Texture({
        source: new CanvasSource({ resource: flat, resolution }),
      });
    }
    const sprite = new Sprite(texture);
    const { a, b, c, d, tx, ty } = layer.transform;
    sprite.setFromMatrix(new Matrix(a, b, c, d, tx, ty));
    sprite.tint = layer.tint;
    sprite.alpha = layer.opacity;
    app.stage.addChild(sprite);
  }
  const expected = pixels();
  app.stage.removeChildren().forEach((sprite) => sprite.destroy());
  const drawing = createRigDrawing(app.stage, textures, rig, layers);
  drawing.draw(momentAt(motion, clip, 0));
  let max = 0;
  pixels().forEach((value, i) => {
    max = Math.max(max, Math.abs(value - expected[i]!));
  });
  drawing.destroy();
  app.destroy();
  return max;
}

export function drawingStates() {
  const parent = new Container();
  const { rig, motion, clip } = fixture(false);
  const textures = picturesFor(false);
  const layers = sceneLayers();
  const empty = createRigDrawing(parent, textures, rig, []);
  const emptyChildren = parent.children[0]!.children.length;
  empty.destroy();
  const drawing = createRigDrawing(parent, textures, rig, layers);
  const root = parent.children[0]!;
  const variantEffects = root.children.map((band) => band.children.length);
  const moment = momentAt(motion, clip, 0)!;
  drawing.draw({ ...moment, target: { ...moment.target, id: "other" } });
  const wrongTarget = root.visible;
  drawing.draw({ ...moment, parts: [{ id: moment.parts[0]!.id, points: [] }] });
  const wrongPoints = root.visible;
  drawing.draw(moment);
  const valid = root.visible;
  parent.destroy({ children: true });
  drawing.destroy();
  const withoutEffects = new Container();
  rig.variant = { ...rig.variant };
  const variantFallback = rig.variant.effects!;
  delete rig.variant.effects;
  const plain = createRigDrawing(withoutEffects, textures, rig, layers);
  const noEffects = withoutEffects.children[0]!.children.map(
    (band) => band.children.length,
  );
  plain.destroy();
  rig.variant.effects = variantFallback;
  rig.parts[0]!.region.width -= 1;
  const partial = createRigDrawing(withoutEffects, textures, rig, layers);
  const partialEffects = withoutEffects.children[0]!.children.map(
    (band) => band.children.length,
  );
  partial.destroy();
  rig.parts[0]!.effects = rig.variant.effects!;
  const explicit = createRigDrawing(withoutEffects, textures, rig, layers);
  const explicitEffects = withoutEffects.children[0]!.children.map(
    (band) => band.children.length,
  );
  explicit.destroy();
  withoutEffects.destroy();
  return {
    emptyChildren,
    wrongTarget,
    wrongPoints,
    valid,
    variantEffects,
    noEffects,
    partialEffects,
    explicitEffects,
  };
}

export function atlasCoordinates(scale: number) {
  const textures = picturesFor(true, scale);
  const { rig } = fixture(true);
  const parent = new Container();
  const drawing = createRigDrawing(parent, textures, rig, sceneLayers());
  const coordinates = parent.children[0]!.children.flatMap((band) =>
    band.children.flatMap((mesh) =>
      mesh instanceof Mesh && mesh.geometry instanceof MeshGeometry
        ? Array.from(mesh.geometry.uvs)
        : [],
    ),
  );
  const width = textures.get("packed")!.width;
  drawing.destroy();
  parent.destroy();
  return { coordinates, width };
}

export async function releaseResources(resolution: number) {
  const app = await openPanel(resolution);
  const { rig, clip } = fixture(true);
  // Get one batched part and one with dedicated GPU buffers.
  const { mesh } = rig.parts[0]!;
  mesh.vertices.push(...Array.from({ length: 100 }, () => mesh.vertices[0]!));
  const moment = momentAt(
    { schemaVersion: 1, rigs: [rig], clips: [clip] },
    clip,
    400,
  );
  const textures = picturesFor(true);
  const layers = sceneLayers();
  const render = () => {
    const drawing = createRigDrawing(app.stage, textures, rig, layers);
    drawing.draw(moment);
    app.render();
    return drawing;
  };
  const gl = app.canvas.getContext("webgl2")!;
  let texturesCreated = 0;
  let framebuffersCreated = 0;
  const createTexture = gl.createTexture.bind(gl);
  const createFramebuffer = gl.createFramebuffer.bind(gl);
  gl.createTexture = () => {
    texturesCreated++;
    return createTexture();
  };
  gl.createFramebuffer = () => {
    framebuffersCreated++;
    return createFramebuffer();
  };
  render().destroy();
  const warmTextures = texturesCreated;
  const warmFramebuffers = framebuffersCreated;
  const buffers = new Set<WebGLBuffer>();
  const arrays = new Set<WebGLVertexArrayObject>();
  const createBuffer = gl.createBuffer.bind(gl);
  const deleteBuffer = gl.deleteBuffer.bind(gl);
  const createVertexArray = gl.createVertexArray.bind(gl);
  const deleteVertexArray = gl.deleteVertexArray.bind(gl);
  gl.createBuffer = () => {
    const buffer = createBuffer();
    if (buffer) buffers.add(buffer);
    return buffer;
  };
  gl.deleteBuffer = (buffer) => {
    if (buffer) buffers.delete(buffer);
    deleteBuffer(buffer);
  };
  gl.createVertexArray = () => {
    const array = createVertexArray();
    if (array) arrays.add(array);
    return array;
  };
  gl.deleteVertexArray = (array) => {
    if (array) arrays.delete(array);
    deleteVertexArray(array);
  };
  let peakBuffers = 0;
  let peakArrays = 0;
  for (let i = 0; i < 40; i++) {
    const drawing = render();
    peakBuffers = Math.max(peakBuffers, buffers.size);
    peakArrays = Math.max(peakArrays, arrays.size);
    drawing.destroy();
    drawing.destroy();
  }
  const result = {
    warmTextures,
    warmFramebuffers,
    newTextures: texturesCreated - warmTextures,
    newFramebuffers: framebuffersCreated - warmFramebuffers,
    peakBuffers,
    peakArrays,
    buffers: buffers.size,
    arrays: arrays.size,
    children: app.stage.children.length,
    texturesIntact: Array.from(textures.values()).every(
      (texture) => !texture.destroyed && !texture.source.destroyed,
    ),
  };
  app.destroy();
  return result;
}

const ProbeFixtureSpec = z.object({
  size: z.object({ width: z.number(), height: z.number() }),
  parts: z.array(
    z.object({
      id: z.string(),
      file: z.string(),
      bones: z.array(z.string()),
      region: z.object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      }),
    }),
  ),
  bones: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      parentId: z.string().optional(),
      joint: z.object({ x: z.number(), y: z.number() }),
      tip: z.object({ x: z.number(), y: z.number() }),
    }),
  ),
});

async function compareStanceRest(
  rig: ReturnType<typeof buildRig>["rig"],
  atlasPic: NonNullable<ReturnType<typeof buildRig>["packed"]>["picture"],
) {
  const elemSize = rig.variant.crop.output;
  const restPixels = renderRigRest(rig, new Map([["atlas", atlasPic]]));

  const app = new Application();
  await app.init({
    width: elemSize.width,
    height: elemSize.height,
    preference: "webgl",
    resolution: 1,
    autoStart: false,
    antialias: false,
    preserveDrawingBuffer: true,
    backgroundAlpha: 0,
  });
  const atlasCanvas = canvas(atlasPic.width, atlasPic.height);
  atlasCanvas
    .getContext("2d")!
    .putImageData(
      new ImageData(
        new Uint8ClampedArray(atlasPic.data),
        atlasPic.width,
        atlasPic.height,
      ),
      0,
      0,
    );
  const tex = new Texture({
    source: new CanvasSource({
      resource: atlasCanvas,
      resolution: 1,
      autoGenerateMipmaps: true,
    }),
  });
  const drawing = createRigDrawing(app.stage, new Map([["atlas", tex]]), rig, [
    {
      kind: "artwork",
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      opacity: 1,
      tint: "#ffffff",
    },
  ]);
  const idle = {
    kind: "movement" as const,
    id: "idle",
    name: "idle",
    target: rig.target,
    length: 1000,
    strength: 0,
    hold: 0,
    easing: "even" as const,
    bones: [],
  };
  drawing.draw(momentAt({ schemaVersion: 1, rigs: [rig], clips: [] }, idle, 0));
  app.render();
  const readCanvas = canvas(elemSize.width, elemSize.height);
  const readCtx = readCanvas.getContext("2d")!;
  readCtx.drawImage(app.canvas, 0, 0);
  const pixiData = readCtx.getImageData(
    0,
    0,
    elemSize.width,
    elemSize.height,
  ).data;

  const partRenders = rig.parts.map(
    (part) =>
      renderRigRest({ ...rig, parts: [part] }, new Map([["atlas", atlasPic]]))
        .data,
  );
  const { width, height, data: restData } = restPixels;
  let maxInterior = 0;
  let sumAll = 0;
  let visiblePixels = 0;
  let qualifiedPixels = 0;
  let maxAt:
    { x: number; y: number; pixi: number[]; rest: number[] } | undefined;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      if (restData[i + 3]! > 0) visiblePixels++;
      let interior = x > 0 && x + 1 < width && y > 0 && y + 1 < height;
      for (const pData of partRenders) {
        if (!interior) break;
        let allInside = true;
        let allOutside = true;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const a = pData[((y + dy) * width + (x + dx)) * 4 + 3]!;
            if (a < 128) allInside = false;
            if (a >= 128) allOutside = false;
          }
        }
        if (!allInside && !allOutside) interior = false;
      }
      if (interior && restData[i + 3]! > 0) qualifiedPixels++;
      const pA = pixiData[i + 3]! / 255;
      const rA = restData[i + 3]! / 255;
      for (let c = 0; c < 4; c++) {
        const pVal = c < 3 ? pixiData[i + c]! * pA : pixiData[i + 3]!;
        const rVal = c < 3 ? restData[i + c]! * rA : restData[i + 3]!;
        const diff = Math.abs(pVal - rVal);
        sumAll += diff;
        if (interior && diff > maxInterior) {
          maxInterior = diff;
          maxAt = {
            x,
            y,
            pixi: Array.from(pixiData.subarray(i, i + 4)),
            rest: Array.from(restData.subarray(i, i + 4)),
          };
        }
      }
    }
  }
  const meanAll = sumAll / (width * height * 4);
  drawing.destroy();
  tex.destroy(true);
  app.destroy();
  return {
    maxInterior,
    meanAll,
    visiblePixels,
    qualifiedPixels,
    maxAt,
    pixiData: Array.from(pixiData),
    restData: Array.from(restData),
  };
}

export async function restDrawingAgreement() {
  const rad = (d: number) => (d * Math.PI) / 180;
  const loadPic = async (base: string, file: string) => {
    const img = new Image();
    img.src = base + file;
    await img.decode();
    const c = canvas(img.width, img.height);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(img, 0, 0);
    return {
      width: img.width,
      height: img.height,
      data: ctx.getImageData(0, 0, img.width, img.height).data,
    };
  };
  const runChar = async (
    name: "frog-soft2" | "raccoon-soft2",
    scale: number,
    elemSize: { width: number; height: number },
    offset: { x: number; y: number },
  ) => {
    const base = `/src/fixtures/${name}/`;
    const spec = ProbeFixtureSpec.parse(
      await (await fetch(base + "rig.json")).json(),
    );
    const original = await loadPic(base, "original.png");
    const parts = await Promise.all(
      spec.parts.map(async (p) => ({
        id: p.id,
        region: p.region,
        picture: await loadPic(base, p.file),
        boneIds: p.bones,
        ...(spec.bones.find((b) => b.id === p.bones[0])?.parentId && {
          softJoint: true,
        }),
      })),
    );
    const { rig, packed } = buildRig({
      target: { kind: "element", id: name },
      variant: {
        id: `${name}-v`,
        assetId: `${name}-a`,
        sourceId: `${name}-s`,
        crop: {
          source: elemSize,
          region: { x: 0, y: 0, ...elemSize },
          output: elemSize,
        },
        pivot: { x: elemSize.width / 2, y: elemSize.height - 10 },
      },
      picture: original,
      bones: spec.bones,
      stance: {
        size: spec.size,
        offset,
        scale,
        turns: { "left-arm": rad(-65), "right-arm": rad(65) },
      },
      cuts: { pictureId: "atlas", parts },
    });
    const res = await compareStanceRest(rig, packed!.picture);
    return {
      maxInterior: res.maxInterior,
      meanAll: res.meanAll,
      visiblePixels: res.visiblePixels,
      qualifiedPixels: res.qualifiedPixels,
      maxAt: res.maxAt,
    };
  };

  const frog60 = await runChar(
    "frog-soft2",
    0.6,
    { width: 140, height: 160 },
    { x: -7, y: 4 },
  );
  const raccoon60 = await runChar(
    "raccoon-soft2",
    0.6,
    { width: 140, height: 160 },
    { x: -7, y: 4 },
  );
  const frogLarge = await runChar(
    "frog-soft2",
    1.15,
    { width: 280, height: 320 },
    { x: -7, y: 12 },
  );
  return { frog60, raccoon60, frogLarge };
}

export async function packedNeighborLeakage() {
  const solid = (r: number, g: number, b: number) => {
    const data = new Uint8Array(128 * 128 * 4);
    for (let i = 0; i < 128 * 128; i++) {
      data.set([r, g, b, 255], i * 4);
    }
    return { width: 128, height: 128, data };
  };
  const cutSize = { width: 320, height: 128 };
  const results = [];
  for (const scale of [0.25, 0.2]) {
    const elemSize = {
      width: Math.round(320 * scale),
      height: Math.round(128 * scale),
    };
    const { rig, packed } = buildRig({
      target: { kind: "element", id: "blocks" },
      variant: {
        id: "blocks-v",
        assetId: "blocks-a",
        sourceId: "blocks-s",
        crop: {
          source: elemSize,
          region: { x: 0, y: 0, ...elemSize },
          output: elemSize,
        },
        pivot: { x: 0, y: 0 },
      },
      picture: {
        width: cutSize.width,
        height: cutSize.height,
        data: new Uint8Array(cutSize.width * cutSize.height * 4).fill(255),
      },
      bones: [
        {
          id: "root",
          name: "Root",
          joint: { x: 0, y: 0 },
          tip: { x: 100, y: 0 },
        },
      ],
      stance: { size: cutSize, offset: { x: 0, y: 0 }, scale, turns: {} },
      cuts: {
        pictureId: "atlas",
        parts: [
          {
            id: "red",
            region: { x: 0, y: 0, width: 128, height: 128 },
            picture: solid(255, 0, 0),
            boneIds: ["root"],
          },
          {
            id: "blue",
            region: { x: 192, y: 0, width: 128, height: 128 },
            picture: solid(0, 0, 255),
            boneIds: ["root"],
          },
        ],
      },
    });
    const res = await compareStanceRest(rig, packed!.picture);
    const lastRow = elemSize.height - 1;
    const redWidth = Math.floor(128 * scale);
    let maxBluePixi = 0;
    let maxBlueRest = 0;
    for (let x = 0; x < redWidth; x++) {
      const i = (lastRow * elemSize.width + x) * 4;
      maxBluePixi = Math.max(maxBluePixi, res.pixiData[i + 2]!);
      maxBlueRest = Math.max(maxBlueRest, res.restData[i + 2]!);
    }
    results.push({ scale, maxBluePixi, maxBlueRest });
  }
  return results;
}

const motionProbe = {
  sheet,
  restDifference,
  atlasCoordinates,
  releaseResources,
  drawingStates,
  winFrames,
  particleCalls,
  productExamples,
  symbolCells,
  updateAndForget,
  releasePlayer,
  outlineCheck,
  groupedSheet,
  layoutAndRigChoice,
  wholePieceShadow,
  emptySceneAndMissingSymbol,
  effectPlacesInView,
  rotatedZeroScaleGroups,
  updateSubjectBones,
  translucentGlow,
  restDrawingAgreement,
  packedNeighborLeakage,
  stanceShadowAndGlow,
};
declare global {
  interface Window {
    motionProbe: typeof motionProbe;
  }
}
window.motionProbe = motionProbe;
