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
import { momentAt, readMotion, type Movement } from "@slotbench/motion";
import { createRigDrawing, playMotion } from "@slotbench/motion/pixi";
import { buildRig, renderRigRest } from "../src/build.js";
import { openPanel, openRig, picture, picturesFor } from "../demo/drawing.js";
import {
  fixture,
  packedTorso,
  panel,
  sceneLayers,
  size,
} from "../demo/fixture.js";
import * as glow from "./glow-probe.js";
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
  sharedShapePictures,
  particleShapePixels,
  edgeParticlesInLayouts,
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

type EdgeSegment = { a: [number, number]; b: [number, number] };

function excludedEdgeSegments(
  rig: ReturnType<typeof buildRig>["rig"],
  partPoints: readonly (readonly [number, number][])[],
): EdgeSegment[] {
  const edgeSegments: EdgeSegment[] = [];
  rig.parts.forEach((part, pi) => {
    const pts = partPoints[pi]!;
    const ix = part.mesh.indices;
    const counts = new Map<
      string,
      { a: number; b: number; count: number; hasPos: boolean; hasNeg: boolean }
    >();
    for (let k = 0; k < ix.length; k += 3) {
      const i0 = ix[k]!;
      const i1 = ix[k + 1]!;
      const i2 = ix[k + 2]!;
      const p0 = pts[i0]!;
      const p1 = pts[i1]!;
      const p2 = pts[i2]!;
      const area =
        (p1[0] - p0[0]) * (p2[1] - p0[1]) - (p1[1] - p0[1]) * (p2[0] - p0[0]);
      if (Math.abs(area) < 1e-9) continue;
      for (const [u, v] of [
        [i0, i1],
        [i1, i2],
        [i2, i0],
      ] as const) {
        const key = `${Math.min(u, v)}-${Math.max(u, v)}`;
        const entry = counts.get(key) ?? {
          a: u,
          b: v,
          count: 0,
          hasPos: false,
          hasNeg: false,
        };
        entry.count++;
        if (area > 0) entry.hasPos = true;
        else entry.hasNeg = true;
        counts.set(key, entry);
      }
    }
    for (const { a, b, count, hasPos, hasNeg } of counts.values()) {
      if (count === 1 || (hasPos && hasNeg)) {
        edgeSegments.push({ a: pts[a]!, b: pts[b]! });
      }
    }
  });
  return edgeSegments;
}

function isExcludedByMask(
  edgeSegments: readonly EdgeSegment[],
  x: number,
  y: number,
): boolean {
  const px = x + 0.5;
  const py = y + 0.5;
  for (const { a, b } of edgeSegments) {
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 0
        ? Math.max(
            0,
            Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / lenSq),
          )
        : 0;
    if (Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy) <= 1 / 16) {
      return true;
    }
  }
  return false;
}

export async function compareStanceRest(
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

  const moment = momentAt(
    { schemaVersion: 1, rigs: [rig], clips: [] },
    idle,
    0,
  )!;
  const edgeSegments = excludedEdgeSegments(
    rig,
    moment.parts.map((p) => p.points),
  );

  const { width, height, data: restData } = restPixels;
  let maxInterior = 0;
  let sumAll = 0;
  let visiblePixels = 0;
  let excludedPixels = 0;
  let maxAt:
    { x: number; y: number; pixi: number[]; rest: number[] } | undefined;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const isVisible = restData[i + 3]! > 0 || pixiData[i + 3]! > 0;
      if (isVisible) visiblePixels++;
      const nearEdge = isVisible && isExcludedByMask(edgeSegments, x, y);
      if (nearEdge) excludedPixels++;
      const pA = pixiData[i + 3]! / 255;
      const rA = restData[i + 3]! / 255;
      for (let c = 0; c < 4; c++) {
        const pVal = c < 3 ? pixiData[i + c]! * pA : pixiData[i + 3]!;
        const rVal = c < 3 ? restData[i + c]! * rA : restData[i + 3]!;
        const diff = Math.abs(pVal - rVal);
        sumAll += diff;
        if (!nearEdge && diff > maxInterior) {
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
    excludedPixels,
    maxAt,
    pixiData: Array.from(pixiData),
    restData: Array.from(restData),
    edgeSegments,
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
      excludedPixels: res.excludedPixels,
      maxAt: res.maxAt,
      comparedAt: (x: number, y: number) => {
        const i = (y * elemSize.width + x) * 4;
        const visible = res.restData[i + 3]! > 0 || res.pixiData[i + 3]! > 0;
        return visible && !isExcludedByMask(res.edgeSegments, x, y);
      },
    };
  };

  const frog60Res = await runChar(
    "frog-soft2",
    0.6,
    { width: 140, height: 160 },
    { x: -7, y: 4 },
  );
  const raccoon60Res = await runChar(
    "raccoon-soft2",
    0.6,
    { width: 140, height: 160 },
    { x: -7, y: 4 },
  );
  const frogLargeRes = await runChar(
    "frog-soft2",
    1.15,
    { width: 280, height: 320 },
    { x: -7, y: 12 },
  );
  const strip = ({
    maxInterior,
    meanAll,
    visiblePixels,
    excludedPixels,
    maxAt,
  }: typeof frog60Res) => ({
    maxInterior,
    meanAll,
    visiblePixels,
    excludedPixels,
    maxAt,
  });
  return {
    frog60: strip(frog60Res),
    raccoon60: strip(raccoon60Res),
    frogLarge: strip(frogLargeRes),
    raccoon60Pixel65_63Compared: raccoon60Res.comparedAt(65, 63),
  };
}

export function comparisonMaskCheck() {
  const size = { width: 12, height: 12 };
  const makeRig = (indices: number[]): ReturnType<typeof buildRig>["rig"] => ({
    target: { kind: "element", id: "mask-test" },
    variant: {
      id: "m-v",
      assetId: "m-a",
      sourceId: "m-s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 6, y: 6 },
    },
    bones: [
      { id: "body", name: "Body", joint: { x: 2, y: 6 } },
      { id: "arm", name: "Arm", parentId: "body", joint: { x: 6, y: 6 } },
    ],
    stance: { size, offset: { x: 0, y: 0 }, scale: 1, turns: { arm: 0.5 } },
    parts: [
      {
        id: "arm",
        pictureId: "atlas",
        region: { x: 0, y: 0, ...size },
        packed: { size, region: { x: 0, y: 0, ...size } },
        softJoint: "arm",
        mesh: {
          vertices: [
            [0, 0, [["body", 1]]],
            [
              5.5,
              0,
              [
                ["body", 0.5],
                ["arm", 0.5],
              ],
            ],
            [
              5.5,
              10,
              [
                ["body", 0.5],
                ["arm", 0.5],
              ],
            ],
            [10, 5, [["arm", 1]]],
          ],
          indices,
        },
      },
    ],
  });
  // Shared edge (5.5, 0)-(5.5, 10) passes through pixel (5, 5)'s center (5.5, 5.5).
  const sameWindingRig = makeRig([0, 1, 2, 1, 3, 2]);
  const samePts: [number, number][] = [
    [0, 0],
    [5.5, 0],
    [5.5, 10],
    [10, 5],
  ];
  const sameSegs = excludedEdgeSegments(sameWindingRig, [samePts]);
  // Opposite winding: second triangle folds back to x = 1 (negative signed area).
  const oppositePts: [number, number][] = [
    [0, 0],
    [5.5, 0],
    [5.5, 10],
    [1, 5],
  ];
  const oppositeSegs = excludedEdgeSegments(sameWindingRig, [oppositePts]);
  return {
    sameWindingSharedEdgeCompared: !isExcludedByMask(sameSegs, 5, 5),
    oppositeWindingSharedEdgeExcluded: isExcludedByMask(oppositeSegs, 5, 5),
  };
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

export async function foldedTwoColorHandBuiltAtlas() {
  // Hand-built 128x128 atlas containing a 51x51 two-color part whose blue half
  // folds over its red half at stance rest (does not exercise buildRig packing).
  const w = 51;
  const h = 51;
  const picData = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (x < 25) picData.set([220, 40, 40, 255], i);
      else picData.set([40, 40, 220, 255], i);
    }
  }
  const elemSize = { width: 40, height: 40 };
  const rig: Parameters<typeof renderRigRest>[0] = {
    target: { kind: "element", id: "fold" },
    variant: {
      id: "fold-v",
      assetId: "fold-a",
      sourceId: "fold-s",
      crop: {
        source: elemSize,
        region: { x: 0, y: 0, ...elemSize },
        output: elemSize,
      },
      pivot: { x: 20, y: 20 },
    },
    bones: [
      { id: "root", name: "Root", joint: { x: 25, y: 25 } },
      { id: "fold", name: "Fold", parentId: "root", joint: { x: 25, y: 25 } },
    ],
    stance: {
      size: { width: w, height: h },
      offset: { x: 0, y: 0 },
      scale: 0.6,
      turns: { fold: Math.PI },
    },
    parts: [
      {
        id: "folded",
        pictureId: "atlas",
        region: { x: 0, y: 0, width: w, height: h },
        packed: {
          size: { width: 128, height: 128 },
          region: { x: 16, y: 16, width: w, height: h },
        },
        mesh: {
          vertices: [
            [2, 2, [["root", 1]]],
            [24, 2, [["root", 1]]],
            [24, 48, [["root", 1]]],
            [2, 48, [["root", 1]]],
            [26, 2, [["fold", 1]]],
            [48, 2, [["fold", 1]]],
            [48, 48, [["fold", 1]]],
            [26, 48, [["fold", 1]]],
          ],
          // First quad (red, root) stays; second quad (blue, fold) rotates 180° onto it.
          indices: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
        },
      },
    ],
  };
  const atlasData = new Uint8Array(128 * 128 * 4);
  for (let y = 0; y < h; y++) {
    atlasData.set(
      picData.subarray(y * w * 4, (y + 1) * w * 4),
      ((16 + y) * 128 + 16) * 4,
    );
  }
  const res = await compareStanceRest(rig, {
    width: 128,
    height: 128,
    data: atlasData,
  });
  return {
    maxInterior: res.maxInterior,
    meanAll: res.meanAll,
    excludedPixels: res.excludedPixels,
    visiblePixels: res.visiblePixels,
    maxAt: res.maxAt,
  };
}

export async function partPicturesPackedAndSeparate() {
  const size = { width: 64, height: 64 };
  const region = { x: 8, y: 8, width: 32, height: 32 };
  const fill = (
    w: number,
    h: number,
    rgba: (x: number, y: number) => [number, number, number, number],
  ) => {
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        data.set(rgba(x, y), (y * w + x) * 4);
      }
    }
    return { width: w, height: h, data };
  };
  const picToTex = (pic: {
    width: number;
    height: number;
    data: Uint8Array | Uint8ClampedArray;
  }) => {
    const c = canvas(pic.width, pic.height);
    c.getContext("2d")!.putImageData(
      new ImageData(new Uint8ClampedArray(pic.data), pic.width, pic.height),
      0,
      0,
    );
    return new Texture({ source: new CanvasSource({ resource: c }) });
  };

  // Own picture: solid green square. Alternate picture: solid orange-red square (wider inside region).
  const ownPic = fill(32, 32, (x, y) =>
    x >= 4 && x < 28 && y >= 4 && y < 28 ? [40, 200, 80, 255] : [0, 0, 0, 0],
  );
  const altPic = fill(32, 32, (x, y) =>
    x >= 1 && x < 31 && y >= 1 && y < 31 ? [230, 80, 40, 255] : [0, 0, 0, 0],
  );
  // Plain shadow & glow: solid white matching ownPic's inner square.
  const shadowPic = fill(32, 32, (x, y) =>
    x >= 4 && x < 28 && y >= 4 && y < 28 ? [255, 255, 255, 255] : [0, 0, 0, 0],
  );
  const glowPic = fill(32, 32, (x, y) =>
    x >= 6 && x < 26 && y >= 6 && y < 26 ? [255, 255, 255, 255] : [0, 0, 0, 0],
  );
  const layers = [
    {
      kind: "shadow" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 14, ty: 14 },
      opacity: 0.7,
      tint: "#202060",
    },
    {
      kind: "glow" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: -6, ty: 14 },
      opacity: 0.8,
      tint: "#e0e040",
    },
    {
      kind: "artwork" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      opacity: 1,
      tint: "#ffffff",
    },
  ];
  const blinkClip: Movement = {
    kind: "movement",
    id: "blink",
    name: "blink",
    target: { kind: "element", id: "hero" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [],
    pictures: [
      {
        partId: "head",
        keys: [
          { at: 0.2, picture: "closed" },
          { at: 0.4, picture: null },
        ],
      },
    ],
  };

  async function runMode(mode: "packed" | "separate") {
    const app = new Application();
    await app.init({
      width: size.width,
      height: size.height,
      preference: "webgl",
      resolution: 1,
      autoStart: false,
      antialias: false,
      preserveDrawingBuffer: true,
      backgroundAlpha: 0,
    });
    const whole = fill(64, 64, (x, y) =>
      x >= 12 && x < 36 && y >= 12 && y < 36
        ? [40, 200, 80, 255]
        : [0, 0, 0, 0],
    );
    const variant = {
      id: "hero-v",
      assetId: "hero-a",
      sourceId: "hero-s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 24, y: 24 },
      effects: { shadow: "sep-shadow", glow: "sep-glow" },
    };
    let rig: ReturnType<typeof buildRig>["rig"];
    let textures: Map<string, Texture>;
    if (mode === "packed") {
      const built = buildRig({
        target: { kind: "element", id: "hero" },
        variant,
        picture: whole,
        bones: [
          {
            id: "head",
            name: "Head",
            joint: { x: 24, y: 24 },
            tip: { x: 24, y: 12 },
          },
        ],
        cuts: {
          pictureId: "atlas",
          effects: { shadow: "atlas-shadow", glow: "atlas-glow" },
          parts: [
            {
              id: "head",
              region,
              picture: ownPic,
              effects: { shadow: shadowPic, glow: glowPic },
              pictures: { closed: altPic },
              boneIds: ["head"],
            },
          ],
        },
      });
      rig = built.rig;
      textures = new Map([
        ["atlas", picToTex(built.packed!.picture)],
        ["atlas-shadow", picToTex(built.packed!.effects!.shadow)],
        ["atlas-glow", picToTex(built.packed!.effects!.glow)],
      ]);
    } else {
      const built = buildRig({
        target: { kind: "element", id: "hero" },
        variant,
        picture: whole,
        effects: {
          shadow: fill(64, 64, (x, y) =>
            x >= 12 && x < 36 && y >= 12 && y < 36
              ? [255, 255, 255, 255]
              : [0, 0, 0, 0],
          ),
          glow: fill(64, 64, (x, y) =>
            x >= 14 && x < 34 && y >= 14 && y < 34
              ? [255, 255, 255, 255]
              : [0, 0, 0, 0],
          ),
        },
        pictures: {
          closed: {
            pictureId: "sep-closed",
            picture: fill(64, 64, (x, y) =>
              x >= 9 && x < 39 && y >= 9 && y < 39
                ? [230, 80, 40, 255]
                : [0, 0, 0, 0],
            ),
          },
        },
        bones: [
          {
            id: "head",
            name: "Head",
            joint: { x: 24, y: 24 },
            tip: { x: 24, y: 12 },
          },
        ],
      });
      rig = {
        ...built.rig,
        parts: [{ ...built.rig.parts[0]!, id: "head" }],
      };
      textures = new Map([
        ["hero-v", picToTex(whole)],
        [
          "sep-closed",
          picToTex(
            fill(64, 64, (x, y) =>
              x >= 9 && x < 39 && y >= 9 && y < 39
                ? [230, 80, 40, 255]
                : [0, 0, 0, 0],
            ),
          ),
        ],
        [
          "sep-shadow",
          picToTex(
            fill(64, 64, (x, y) =>
              x >= 12 && x < 36 && y >= 12 && y < 36
                ? [255, 255, 255, 255]
                : [0, 0, 0, 0],
            ),
          ),
        ],
        [
          "sep-glow",
          picToTex(
            fill(64, 64, (x, y) =>
              x >= 14 && x < 34 && y >= 14 && y < 34
                ? [255, 255, 255, 255]
                : [0, 0, 0, 0],
            ),
          ),
        ],
      ]);
    }
    const motion = readMotion({
      schemaVersion: 1,
      rigs: [rig],
      clips: [blinkClip],
    });
    const drawing = createRigDrawing(app.stage, textures, rig, layers);
    const read = () => {
      app.render();
      const c = canvas(size.width, size.height);
      const ctx = c.getContext("2d")!;
      ctx.drawImage(app.canvas, 0, 0);
      return ctx.getImageData(0, 0, size.width, size.height).data;
    };
    const pixelAt = (buf: Uint8ClampedArray, x: number, y: number) => {
      const i = (y * size.width + x) * 4;
      return [buf[i]!, buf[i + 1]!, buf[i + 2]!, buf[i + 3]!];
    };
    const maxDiff = (a: Uint8ClampedArray, b: Uint8ClampedArray) => {
      let max = 0;
      for (let i = 0; i < a.length; i++)
        max = Math.max(max, Math.abs(a[i]! - b[i]!));
      return max;
    };

    drawing.draw(momentAt(motion, blinkClip, 100));
    const before = read();
    // Hide artwork band to verify shadow and glow alone.
    drawing.artwork!.visible = false;
    const effectsBefore = read();
    drawing.artwork!.visible = true;

    drawing.draw(momentAt(motion, blinkClip, 250));
    const during = read();
    drawing.artwork!.visible = false;
    const effectsDuring = read();
    drawing.artwork!.visible = true;

    drawing.draw(momentAt(motion, blinkClip, 500));
    const after = read();

    const result = {
      centerBefore: pixelAt(before, 24, 24),
      centerDuring: pixelAt(during, 24, 24),
      outerDuring: pixelAt(during, 10, 10),
      outerBefore: pixelAt(before, 10, 10),
      afterMatchesBefore: maxDiff(before, after),
      effectsDiff: maxDiff(effectsBefore, effectsDuring),
      shadowVisible: pixelAt(effectsBefore, 45, 45)[3]! > 100,
      glowVisible: pixelAt(effectsBefore, 10, 45)[3]! > 100,
    };
    drawing.destroy();
    for (const tex of textures.values()) tex.destroy(true);
    app.destroy();
    return result;
  }

  return {
    packed: await runMode("packed"),
    separate: await runMode("separate"),
  };
}

export function partPicturesMissingUpfront() {
  const size = { width: 32, height: 32 };
  const rect = { x: 0, y: 0, ...size };
  const makeRig = (packed: boolean) => ({
    target: { kind: "element" as const, id: "hero" },
    variant: {
      id: "hero-v",
      assetId: "hero-a",
      sourceId: "hero-s",
      crop: { source: size, region: rect, output: size },
      pivot: { x: 16, y: 16 },
    },
    bones: [{ id: "root", name: "Root", joint: { x: 16, y: 16 } }],
    parts: [
      {
        id: "head",
        pictureId: packed ? "atlas-main" : "head-open",
        region: rect,
        ...(packed && { packed: { size, region: rect } }),
        pictures: {
          closed: {
            pictureId: packed ? "atlas-late" : "head-closed-late",
            ...(packed && { packed: { size, region: rect } }),
          },
        },
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]] as [number, number, [string, number][]],
            [32, 0, [["root", 1]]] as [number, number, [string, number][]],
            [0, 32, [["root", 1]]] as [number, number, [string, number][]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  });
  const layers = [
    {
      kind: "artwork" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      opacity: 1,
      tint: "#ffffff",
    },
  ];
  const throwsMissing = (fn: () => void, idPattern: RegExp) => {
    try {
      fn();
      return false;
    } catch (error) {
      return (
        error instanceof RangeError &&
        /Missing rig picture/.test(error.message) &&
        idPattern.test(error.message)
      );
    }
  };
  const parent = new Container();
  const separateThrows = throwsMissing(
    () =>
      createRigDrawing(
        parent,
        new Map([["head-open", Texture.WHITE]]),
        makeRig(false),
        layers,
      ),
    /head-closed-late/,
  );
  const packedThrows = throwsMissing(
    () =>
      createRigDrawing(
        parent,
        new Map([["atlas-main", Texture.WHITE]]),
        makeRig(true),
        layers,
      ),
    /atlas-late/,
  );
  const layout = {
    projectId: "p",
    sceneId: "s",
    state: "built" as const,
    schemaVersion: 1 as const,
    revisionId: "1",
    hierarchy: { roots: [], elements: [] },
    layouts: {
      landscape: { size, safeArea: rect, placements: {} },
    },
    grid: { opening: rect, columns: 1, rows: 1, symbols: ["a"] },
    variants: [],
  };
  const motion = readMotion({
    schemaVersion: 1,
    rigs: [makeRig(false)],
    clips: [],
  });
  const playerThrows = throwsMissing(
    () =>
      playMotion(
        {
          layout,
          pictures: new Map([["head-open", Texture.WHITE]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent, rest: new Container(), layers }),
        },
        motion,
      ),
    /head-closed-late/,
  );

  // Symbol missing its alternate picture must throw at startup naming the picture ID.
  const symRig = {
    ...makeRig(false),
    target: { kind: "symbol" as const, id: "a" },
  };
  const symbolThrows = throwsMissing(
    () =>
      playMotion(
        {
          layout,
          pictures: new Map([["head-open", Texture.WHITE]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent, rest: new Container(), layers }),
        },
        readMotion({ schemaVersion: 1, rigs: [symRig], clips: [] }),
      ),
    /head-closed-late/,
  );

  // Two elements where the second misses an alternate: 3 retries leave stage untouched.
  const firstRig = {
    ...makeRig(false),
    target: { kind: "element" as const, id: "first" },
    parts: [
      {
        ...makeRig(false).parts[0]!,
        pictureId: "first-open",
        pictures: { closed: { pictureId: "first-closed" } },
      },
    ],
  };
  const secondRig = {
    ...makeRig(false),
    target: { kind: "element" as const, id: "second" },
  };
  const parent1 = new Container();
  const rest1 = new Container();
  const parent2 = new Container();
  const rest2 = new Container();
  const twoPics = new Map([
    ["first-open", Texture.WHITE],
    ["first-closed", Texture.WHITE],
    ["head-open", Texture.WHITE],
  ]);
  const twoMotion = readMotion({
    schemaVersion: 1,
    rigs: [firstRig, secondRig],
    clips: [],
  });
  let twoRetriesAllThrew = true;
  for (let i = 0; i < 3; i++) {
    if (
      !throwsMissing(
        () =>
          playMotion(
            {
              layout,
              pictures: twoPics,
              front: () => undefined,
              artwork: () => undefined,
              rig: (r) =>
                r.target.id === "first"
                  ? { parent: parent1, rest: rest1, layers }
                  : { parent: parent2, rest: rest2, layers },
            },
            twoMotion,
          ),
        /head-closed-late/,
      )
    ) {
      twoRetriesAllThrew = false;
    }
  }
  const atomicCleanup =
    parent1.children.length === 0 &&
    rest1.renderable &&
    parent2.children.length === 0 &&
    rest2.renderable;

  // Symbol missing shadow (variant.effects), symbol missing glow (part.effects),
  // and unchosen Portrait variant missing a named picture all fail upfront without attaching anything.
  const makeRigWith = (
    rigTarget: { kind: "element" | "symbol"; id: string },
    varId: string,
    opts?: {
      effects?: { shadow: string; glow: string };
      partEffects?: { shadow: string; glow: string };
      pictures?: Record<string, { pictureId: string }>;
    },
  ) => ({
    target: rigTarget,
    variant: {
      id: varId,
      assetId: `${rigTarget.id}-a`,
      sourceId: `${varId}-s`,
      crop: { source: size, region: rect, output: size },
      pivot: { x: 16, y: 16 },
      ...(opts?.effects && { effects: opts.effects }),
    },
    bones: [{ id: "root", name: "Root", joint: { x: 16, y: 16 } }],
    parts: [
      {
        id: "part",
        pictureId: varId,
        region: rect,
        ...(opts?.partEffects && { effects: opts.partEffects }),
        ...(opts?.pictures && { pictures: opts.pictures }),
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]] as [number, number, [string, number][]],
            [32, 0, [["root", 1]]] as [number, number, [string, number][]],
            [0, 32, [["root", 1]]] as [number, number, [string, number][]],
          ],
          indices: [0, 1, 2],
        },
      },
    ],
  });
  const checkParent = new Container();
  const checkRest = new Container();
  const symShadowThrows = throwsMissing(
    () =>
      playMotion(
        {
          layout,
          pictures: new Map([
            ["hero-land", Texture.WHITE],
            ["sym-v", Texture.WHITE],
            ["sym-glow", Texture.WHITE],
          ]),
          shownPictures: new Map([["element:hero", "hero-land"]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent: checkParent, rest: checkRest, layers }),
        },
        readMotion({
          schemaVersion: 1,
          rigs: [
            makeRigWith({ kind: "element", id: "hero" }, "hero-land"),
            makeRigWith({ kind: "symbol", id: "a" }, "sym-v", {
              effects: { shadow: "sym-shadow-missing", glow: "sym-glow" },
            }),
          ],
          clips: [],
        }),
      ),
    /sym-shadow-missing/,
  );
  const symGlowThrows = throwsMissing(
    () =>
      playMotion(
        {
          layout,
          pictures: new Map([
            ["hero-land", Texture.WHITE],
            ["sym-v", Texture.WHITE],
            ["sym-shadow", Texture.WHITE],
          ]),
          shownPictures: new Map([["element:hero", "hero-land"]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent: checkParent, rest: checkRest, layers }),
        },
        readMotion({
          schemaVersion: 1,
          rigs: [
            makeRigWith({ kind: "element", id: "hero" }, "hero-land"),
            makeRigWith({ kind: "symbol", id: "a" }, "sym-v", {
              partEffects: { shadow: "sym-shadow", glow: "sym-glow-missing" },
            }),
          ],
          clips: [],
        }),
      ),
    /sym-glow-missing/,
  );
  const portraitAltThrows = throwsMissing(
    () =>
      playMotion(
        {
          layout,
          pictures: new Map([
            ["hero-land", Texture.WHITE],
            ["hero-land-closed", Texture.WHITE],
            ["hero-port", Texture.WHITE],
          ]),
          shownPictures: new Map([["element:hero", "hero-land"]]),
          front: () => undefined,
          artwork: () => undefined,
          rig: () => ({ parent: checkParent, rest: checkRest, layers }),
        },
        readMotion({
          schemaVersion: 1,
          rigs: [
            makeRigWith({ kind: "element", id: "hero" }, "hero-land", {
              pictures: { closed: { pictureId: "hero-land-closed" } },
            }),
            makeRigWith({ kind: "element", id: "hero" }, "hero-port", {
              pictures: { closed: { pictureId: "hero-port-closed-missing" } },
            }),
          ],
          clips: [],
        }),
      ),
    /hero-port-closed-missing/,
  );
  const checkUntouched =
    checkParent.children.length === 0 && checkRest.renderable;
  parent.destroy({ children: true });
  parent1.destroy({ children: true });
  parent2.destroy({ children: true });
  checkParent.destroy({ children: true });
  return {
    separateThrows,
    packedThrows,
    playerThrows,
    symbolThrows,
    twoRetriesAllThrew,
    atomicCleanup,
    symShadowThrows,
    symGlowThrows,
    portraitAltThrows,
    checkUntouched,
  };
}

export async function partPicturesFrogBlinkAndRelease() {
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
  const base = "/src/fixtures/frog-soft2/";
  const spec = ProbeFixtureSpec.parse(
    await (await fetch(base + "rig.json")).json(),
  );
  const original = await loadPic(base, "original.png");
  const headClosed = await loadPic(base, "head-closed.png");
  const parts = await Promise.all(
    spec.parts.map(async (p) => ({
      id: p.id,
      region: p.region,
      picture: await loadPic(base, p.file),
      boneIds: p.bones,
      ...(spec.bones.find((b) => b.id === p.bones[0])?.parentId && {
        softJoint: true,
      }),
      ...(p.id === "head" && { pictures: { closed: headClosed } }),
    })),
  );
  const { rig, packed } = buildRig({
    target: { kind: "element", id: "frog" },
    variant: {
      id: "frog-v",
      assetId: "frog-a",
      sourceId: "frog-s",
      crop: {
        source: spec.size,
        region: { x: 0, y: 0, ...spec.size },
        output: spec.size,
      },
      pivot: { x: 128, y: 248 },
    },
    picture: original,
    bones: spec.bones,
    stance: {
      size: spec.size,
      offset: { x: 0, y: 0 },
      scale: 1,
      turns: { "left-arm": rad(-65), "right-arm": rad(65) },
    },
    cuts: { pictureId: "atlas", parts },
  });
  const clip: Movement = {
    kind: "movement",
    id: "blink-turn",
    name: "blink-turn",
    target: { kind: "element", id: "frog" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId: "head",
        keys: [
          { at: 0, pose: [0, 0, rad(-12), 1, 1] },
          { at: 0.5, pose: [0, 0, rad(12), 1, 1] },
          { at: 1, pose: [0, 0, rad(-12), 1, 1] },
        ],
      },
    ],
    pictures: [
      {
        partId: "head",
        keys: [
          { at: 0.2, picture: "closed" },
          { at: 0.35, picture: null },
        ],
      },
    ],
  };
  const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
  const app = new Application();
  await app.init({
    width: spec.size.width,
    height: spec.size.height,
    preference: "webgl",
    resolution: 1,
    autoStart: false,
    antialias: false,
    preserveDrawingBuffer: true,
    backgroundAlpha: 0,
  });
  const atlasCanvas = canvas(packed!.picture.width, packed!.picture.height);
  atlasCanvas
    .getContext("2d")!
    .putImageData(
      new ImageData(
        new Uint8ClampedArray(packed!.picture.data),
        packed!.picture.width,
        packed!.picture.height,
      ),
      0,
      0,
    );
  const tex = new Texture({
    source: new CanvasSource({ resource: atlasCanvas }),
  });
  const layers = [
    {
      kind: "artwork" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      opacity: 1,
      tint: "#ffffff",
    },
  ];
  const read = () => {
    app.render();
    const c = canvas(spec.size.width, spec.size.height);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(app.canvas, 0, 0);
    return ctx.getImageData(0, 0, spec.size.width, spec.size.height).data;
  };
  const drawing = createRigDrawing(
    app.stage,
    new Map([["atlas", tex]]),
    rig,
    layers,
  );
  // Compare t = 250 with closed eyes vs the same head turn without the picture switch.
  const openClip: Movement = { ...clip, id: "open-turn", name: "open-turn" };
  delete openClip.pictures;
  drawing.draw(momentAt(motion, openClip, 250));
  const openAt250 = read();
  drawing.draw(momentAt(motion, clip, 250));
  const closedAt250 = read();
  drawing.draw(momentAt(motion, clip, 500));
  const afterBlink = read();
  drawing.draw(momentAt(motion, openClip, 500));
  const openAt500 = read();

  let eyeChangedPixels = 0;
  for (let i = 0; i < openAt250.length; i += 4) {
    if (
      Math.abs(openAt250[i]! - closedAt250[i]!) +
        Math.abs(openAt250[i + 1]! - closedAt250[i + 1]!) +
        Math.abs(openAt250[i + 2]! - closedAt250[i + 2]!) >
      45
    ) {
      eyeChangedPixels++;
    }
  }
  let maxAfterDiff = 0;
  for (let i = 0; i < afterBlink.length; i++) {
    maxAfterDiff = Math.max(
      maxAfterDiff,
      Math.abs(afterBlink[i]! - openAt500[i]!),
    );
  }
  drawing.destroy();

  // Verify 40 create/draw(switch)/destroy cycles with shadow + artwork release all GPU buffers & VAOs.
  const gl = app.canvas.getContext("webgl2")!;
  const buffers = new Set<WebGLBuffer>();
  const arrays = new Set<WebGLVertexArrayObject>();
  const createBuffer = gl.createBuffer.bind(gl);
  const deleteBuffer = gl.deleteBuffer.bind(gl);
  const createArray = gl.createVertexArray.bind(gl);
  const deleteArray = gl.deleteVertexArray.bind(gl);
  gl.createBuffer = () => {
    const b = createBuffer();
    if (b) buffers.add(b);
    return b;
  };
  gl.deleteBuffer = (b) => {
    if (b) buffers.delete(b);
    deleteBuffer(b);
  };
  gl.createVertexArray = () => {
    const a = createArray();
    if (a) arrays.add(a);
    return a;
  };
  gl.deleteVertexArray = (a) => {
    if (a) arrays.delete(a);
    deleteArray(a);
  };
  const shadowLayers = [
    {
      kind: "shadow" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 4, ty: 4 },
      opacity: 0.5,
      tint: "#000000",
    },
    ...layers,
  ];
  const rigWithEffect = {
    ...rig,
    parts: rig.parts.map((p) => ({
      ...p,
      effects: { shadow: "atlas", glow: "atlas" },
    })),
  };
  const mOpen = momentAt(motion, clip, 100);
  const mClosed = momentAt(motion, clip, 250);
  const cycle = () => {
    const d = createRigDrawing(
      app.stage,
      new Map([["atlas", tex]]),
      rigWithEffect,
      shadowLayers,
    );
    d.draw(mOpen);
    app.render();
    d.draw(mClosed);
    app.render();
    d.destroy();
  };
  cycle();
  const warmBuffers = buffers.size;
  const warmArrays = arrays.size;
  for (let i = 0; i < 40; i++) cycle();

  const leakedBuffers = buffers.size - warmBuffers;
  const leakedArrays = arrays.size - warmArrays;
  tex.destroy(true);
  app.destroy();
  return { eyeChangedPixels, maxAfterDiff, leakedBuffers, leakedArrays };
}

export async function partPicturesEmptyAndSimultaneous() {
  const size = { width: 80, height: 60 };
  const fill = (
    w: number,
    h: number,
    rgba: (x: number, y: number) => [number, number, number, number],
  ) => {
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        data.set(rgba(x, y), (y * w + x) * 4);
      }
    }
    return { width: w, height: h, data };
  };
  const bodyRegion = { x: 8, y: 8, width: 28, height: 44 };
  const armRegion = { x: 24, y: 20, width: 48, height: 20 };
  const edgeRegion = { x: 24, y: 18, width: 14, height: 24 };
  const emptyEdge = fill(edgeRegion.width, edgeRegion.height, () => [
    0, 0, 0, 0,
  ]);
  const visibleEdge = fill(edgeRegion.width, edgeRegion.height, (x, y) =>
    x >= 2 && x < 12 && y >= 4 && y < 20 ? [230, 30, 60, 255] : [0, 0, 0, 0],
  );
  const bodyPic = fill(bodyRegion.width, bodyRegion.height, () => [
    50, 90, 170, 255,
  ]);
  const armBack = fill(armRegion.width, armRegion.height, () => [
    40, 160, 150, 255,
  ]);
  const armPalm = fill(armRegion.width, armRegion.height, () => [
    235, 170, 40, 255,
  ]);
  const whole = fill(size.width, size.height, (x, y) =>
    x >= 8 && x < 72 && y >= 8 && y < 52 ? [50, 90, 170, 255] : [0, 0, 0, 0],
  );
  const { rig, packed } = buildRig({
    target: { kind: "element", id: "turtle" },
    variant: {
      id: "turtle-v",
      assetId: "turtle-a",
      sourceId: "turtle-s",
      crop: { source: size, region: { x: 0, y: 0, ...size }, output: size },
      pivot: { x: 22, y: 50 },
    },
    picture: whole,
    bones: [
      {
        id: "body",
        name: "Body",
        joint: { x: 22, y: 48 },
        tip: { x: 22, y: 12 },
      },
      {
        id: "arm",
        name: "Arm",
        parentId: "body",
        joint: { x: 30, y: 30 },
        tip: { x: 68, y: 30 },
      },
    ],
    cuts: {
      pictureId: "atlas",
      parts: [
        { id: "body", region: bodyRegion, picture: bodyPic, boneIds: ["body"] },
        {
          id: "arm",
          region: armRegion,
          picture: armBack,
          pictures: { palm: armPalm },
          boneIds: ["arm"],
        },
        {
          id: "vest-edge",
          region: edgeRegion,
          picture: emptyEdge,
          pictures: { palm: visibleEdge },
          boneIds: ["body"],
        },
      ],
    },
  });
  const clip: Movement = {
    kind: "movement",
    id: "twist",
    name: "twist",
    target: { kind: "element", id: "turtle" },
    length: 1000,
    strength: 1,
    hold: 0,
    easing: "even",
    bones: [
      {
        boneId: "arm",
        keys: [
          { at: 0, pose: [0, 0, (15 * Math.PI) / 180, 1, 1] },
          { at: 0.35, pose: [0, 0, 0, 1, 0.6] },
          { at: 0.5, pose: [0, 0, (-15 * Math.PI) / 180, 1, 1] },
          { at: 0.75, pose: [0, 0, 0, 1, 0.6] },
          { at: 1, pose: [0, 0, (15 * Math.PI) / 180, 1, 1] },
        ],
      },
    ],
    pictures: [
      {
        partId: "arm",
        keys: [
          { at: 0.35, picture: "palm" },
          { at: 0.75, picture: null },
        ],
      },
      {
        partId: "vest-edge",
        keys: [
          { at: 0.35, picture: "palm" },
          { at: 0.75, picture: null },
        ],
      },
    ],
  };
  const motion = readMotion({ schemaVersion: 1, rigs: [rig], clips: [clip] });
  const app = new Application();
  await app.init({
    width: size.width,
    height: size.height,
    preference: "webgl",
    resolution: 1,
    autoStart: false,
    antialias: false,
    preserveDrawingBuffer: true,
    backgroundAlpha: 0,
  });
  const atlasCanvas = canvas(packed!.picture.width, packed!.picture.height);
  atlasCanvas
    .getContext("2d")!
    .putImageData(
      new ImageData(
        new Uint8ClampedArray(packed!.picture.data),
        packed!.picture.width,
        packed!.picture.height,
      ),
      0,
      0,
    );
  const tex = new Texture({
    source: new CanvasSource({ resource: atlasCanvas }),
  });
  const drawing = createRigDrawing(app.stage, new Map([["atlas", tex]]), rig, [
    {
      kind: "artwork",
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      opacity: 1,
      tint: "#ffffff",
    },
  ]);
  const read = () => {
    app.render();
    const c = canvas(size.width, size.height);
    const ctx = c.getContext("2d")!;
    ctx.drawImage(app.canvas, 0, 0);
    return ctx.getImageData(0, 0, size.width, size.height).data;
  };
  drawing.draw(momentAt(motion, clip, 0));
  const baseline = read();
  const sampleAt = (t: number) => {
    drawing.draw(momentAt(motion, clip, t));
    const data = read();
    const px = (x: number, y: number) => {
      const i = (y * size.width + x) * 4;
      return [data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!];
    };
    let maxBodyDiff = 0;
    let checkedBodyPixels = 0;
    let redEdge = 0;
    let goldPalm = 0;
    let tealBack = 0;
    for (let y = 0; y < size.height; y++) {
      for (let x = 0; x < size.width; x++) {
        const i = (y * size.width + x) * 4;
        if (x < 21) {
          if (baseline[i + 3]! > 128) checkedBodyPixels++;
          for (let c = 0; c < 4; c++) {
            maxBodyDiff = Math.max(
              maxBodyDiff,
              Math.abs(data[i + c]! - baseline[i + c]!),
            );
          }
        }
        if (data[i + 3]! > 128) {
          const r = data[i]!;
          const g = data[i + 1]!;
          const b = data[i + 2]!;
          if (r > 200 && g < 60 && b < 90) redEdge++;
          if (r > 200 && g > 140 && b < 80) goldPalm++;
          if (r < 70 && g > 130 && b > 120) tealBack++;
        }
      }
    }
    return {
      t,
      shoulder: px(30, 30),
      maxBodyDiff,
      checkedBodyPixels,
      redEdge,
      goldPalm,
      tealBack,
    };
  };
  const samples = [0, 200, 349, 350, 420, 500, 620, 749, 750, 900].map(
    sampleAt,
  );
  drawing.destroy();
  tex.destroy(true);
  app.destroy();
  return samples;
}

export async function partPicturesPackedNoBleed() {
  const size = { width: 16, height: 16 };
  const rect = { x: 0, y: 0, ...size };
  const redData = new Uint8Array(16 * 16 * 4);
  for (let i = 0; i < 16 * 16; i++) redData.set([220, 30, 30, 255], i * 4);
  const red = { width: 16, height: 16, data: redData };
  const empty = { width: 16, height: 16, data: new Uint8Array(16 * 16 * 4) };
  const { rig, packed } = buildRig({
    target: { kind: "element", id: "bleed-check" },
    variant: {
      id: "red-v",
      assetId: "red-a",
      sourceId: "red-s",
      crop: { source: size, region: rect, output: size },
      pivot: { x: 8, y: 8 },
    },
    picture: red,
    bones: [
      { id: "part", name: "Part", joint: { x: 8, y: 8 }, tip: { x: 15, y: 8 } },
    ],
    cuts: {
      pictureId: "atlas",
      parts: [
        {
          id: "part",
          region: rect,
          picture: red,
          pictures: { empty },
          boneIds: ["part"],
        },
      ],
    },
  });
  const app = new Application();
  await app.init({
    width: 16,
    height: 16,
    preference: "webgl",
    resolution: 1,
    autoStart: false,
    antialias: false,
    preserveDrawingBuffer: true,
    backgroundAlpha: 0,
  });
  const atlasCanvas = canvas(packed!.picture.width, packed!.picture.height);
  atlasCanvas
    .getContext("2d")!
    .putImageData(
      new ImageData(
        new Uint8ClampedArray(packed!.picture.data),
        packed!.picture.width,
        packed!.picture.height,
      ),
      0,
      0,
    );
  const results: {
    scaleY: number;
    mipmaps: boolean;
    maxAlpha: number;
    drawnPixels: number;
  }[] = [];
  for (const mipmaps of [true, false]) {
    const tex = new Texture({
      source: new CanvasSource({
        resource: atlasCanvas,
        resolution: 1,
        autoGenerateMipmaps: mipmaps,
      }),
    });
    const drawing = createRigDrawing(
      app.stage,
      new Map([["atlas", tex]]),
      rig,
      [
        {
          kind: "artwork",
          transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
          opacity: 1,
          tint: "#ffffff",
        },
      ],
    );
    for (const scaleY of [1 / 3, 0.25]) {
      const clip: Movement = {
        kind: "movement",
        id: "narrow",
        name: "narrow",
        target: rig.target,
        length: 100,
        strength: 1,
        hold: 0,
        easing: "even",
        bones: [
          { boneId: "part", keys: [{ at: 0, pose: [0, 0, 0, 1, scaleY] }] },
        ],
        pictures: [{ partId: "part", keys: [{ at: 0, picture: "empty" }] }],
      };
      const motion = readMotion({
        schemaVersion: 1,
        rigs: [rig],
        clips: [clip],
      });
      drawing.draw(momentAt(motion, clip, 0));
      app.render();
      const read = canvas(16, 16);
      const ctx = read.getContext("2d")!;
      ctx.drawImage(app.canvas, 0, 0);
      const data = ctx.getImageData(0, 0, 16, 16).data;
      let maxAlpha = 0;
      let drawnPixels = 0;
      for (let i = 3; i < data.length; i += 4) {
        if (data[i]! > 0) drawnPixels++;
        if (data[i]! > maxAlpha) maxAlpha = data[i]!;
      }
      results.push({ scaleY, mipmaps, maxAlpha, drawnPixels });
    }
    drawing.destroy();
    tex.destroy(true);
  }
  app.destroy();
  return results;
}

export async function partPicturesSubjectOrder() {
  const size = { width: 16, height: 16 };
  const rect = { x: 0, y: 0, ...size };
  const solidTex = (rgb: [number, number, number]) => {
    const c = canvas(16, 16);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    ctx.fillRect(0, 0, 16, 16);
    return new Texture({ source: new CanvasSource({ resource: c }) });
  };
  const texA1 = solidTex([220, 30, 30]); // red
  const texB1 = solidTex([30, 80, 230]); // blue
  const texA2 = solidTex([30, 200, 70]); // green
  const makeRig = (elId: string, varId: string) => ({
    target: { kind: "element" as const, id: elId },
    variant: {
      id: varId,
      assetId: `${elId}-a`,
      sourceId: `${varId}-s`,
      crop: { source: size, region: rect, output: size },
      pivot: { x: 8, y: 8 },
    },
    bones: [{ id: "root", name: "Root", joint: { x: 8, y: 8 } }],
    parts: [
      {
        id: "part",
        pictureId: varId,
        region: rect,
        mesh: {
          vertices: [
            [0, 0, [["root", 1]]] as [number, number, [string, number][]],
            [16, 0, [["root", 1]]] as [number, number, [string, number][]],
            [16, 16, [["root", 1]]] as [number, number, [string, number][]],
            [0, 16, [["root", 1]]] as [number, number, [string, number][]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  });
  const doc = readMotion({
    schemaVersion: 1,
    // Exact order: A1, B, A2. With A2 chosen, A2 must draw first (behind) and B on top (blue).
    rigs: [makeRig("a", "A1"), makeRig("b", "B1"), makeRig("a", "A2")],
    clips: [],
  });
  const app = new Application();
  await app.init({
    width: 16,
    height: 16,
    preference: "webgl",
    resolution: 1,
    autoStart: false,
    antialias: false,
    preserveDrawingBuffer: true,
    backgroundAlpha: 0,
  });
  const layers = [
    {
      kind: "artwork" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      opacity: 1,
      tint: "#ffffff",
    },
  ];
  const player = playMotion(
    {
      layout: {
        projectId: "p",
        sceneId: "s",
        state: "built",
        schemaVersion: 1,
        revisionId: "1",
        hierarchy: { roots: [], elements: [] },
        layouts: { landscape: { size, safeArea: rect, placements: {} } },
        grid: { opening: rect, columns: 1, rows: 1, symbols: ["a"] },
        variants: [],
      },
      pictures: new Map([
        ["A1", texA1],
        ["B1", texB1],
        ["A2", texA2],
      ]),
      shownPictures: new Map([
        ["element:a", "A2"],
        ["element:b", "B1"],
      ]),
      front: () => undefined,
      artwork: () => undefined,
      rig: () => ({ parent: app.stage, rest: new Container(), layers }),
    },
    doc,
  );
  player.draw(0);
  app.render();
  const read = canvas(16, 16);
  const ctx = read.getContext("2d")!;
  ctx.drawImage(app.canvas, 0, 0);
  const data = ctx.getImageData(8, 8, 1, 1).data;
  const center = [data[0]!, data[1]!, data[2]!, data[3]!];
  player.destroy();
  texA1.destroy(true);
  texB1.destroy(true);
  texA2.destroy(true);
  app.destroy();
  return { center };
}

export async function partPicturesUpdateDepthOrder() {
  const size = { width: 24, height: 24 };
  const rect = { x: 0, y: 0, ...size };
  const solidTex = (rgb: [number, number, number]) => {
    const c = canvas(24, 24);
    const ctx = c.getContext("2d")!;
    ctx.fillStyle = `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
    ctx.fillRect(0, 0, 24, 24);
    return new Texture({ source: new CanvasSource({ resource: c }) });
  };
  const texA1 = solidTex([220, 30, 30]); // red
  const texA1Closed1 = solidTex([200, 50, 200]); // magenta
  const texA1Closed2 = solidTex([255, 80, 180]); // pink
  const texA2 = solidTex([30, 200, 220]); // cyan
  const texB1Green = solidTex([30, 200, 70]); // green
  const texB1Yellow = solidTex([240, 220, 30]); // yellow
  const texC1 = solidTex([30, 80, 230]); // blue

  const makeRig = (
    elId: string,
    varId: string,
    x0: number,
    x1: number,
    closedId?: string,
  ) => ({
    target: { kind: "element" as const, id: elId },
    variant: {
      id: varId,
      assetId: `${elId}-a`,
      sourceId: `${varId}-s`,
      crop: { source: size, region: rect, output: size },
      pivot: { x: 12, y: 12 },
    },
    bones: [{ id: "root", name: "Root", joint: { x: 12, y: 12 } }],
    parts: [
      {
        id: "part",
        pictureId: varId,
        region: rect,
        ...(closedId ? { pictures: { closed: { pictureId: closedId } } } : {}),
        mesh: {
          vertices: [
            [x0, 0, [["root", 1]]] as [number, number, [string, number][]],
            [x1, 0, [["root", 1]]] as [number, number, [string, number][]],
            [x1, 24, [["root", 1]]] as [number, number, [string, number][]],
            [x0, 24, [["root", 1]]] as [number, number, [string, number][]],
          ],
          indices: [0, 1, 2, 0, 2, 3],
        },
      },
    ],
  });

  // A covers x=0..16, B covers x=6..20, C covers x=12..24.
  // Pixel (2, 12) is A only; (8, 12) is A ∩ B (B on top); (14, 12) is A ∩ B ∩ C (C on top).
  const doc = readMotion({
    schemaVersion: 1,
    rigs: [
      makeRig("a", "A1", 0, 16, "A1-closed"),
      makeRig("b", "B1", 6, 20),
      makeRig("c", "C1", 12, 24),
      makeRig("a", "A2", 0, 16),
    ],
    clips: [],
  });

  const app = new Application();
  await app.init({
    width: 24,
    height: 24,
    preference: "webgl",
    resolution: 1,
    autoStart: false,
    antialias: false,
    preserveDrawingBuffer: true,
    backgroundAlpha: 0,
  });
  const layers = [
    {
      kind: "artwork" as const,
      transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
      opacity: 1,
      tint: "#ffffff",
    },
  ];
  const pictures = new Map([
    ["A1", texA1],
    ["A1-closed", texA1Closed1],
    ["A2", texA2],
    ["B1", texB1Green],
    ["C1", texC1],
  ]);
  const rests = new Map([
    ["a", new Container()],
    ["b", new Container()],
    ["c", new Container()],
  ]);
  const motionScene = {
    layout: {
      projectId: "p",
      sceneId: "s",
      state: "built" as const,
      schemaVersion: 1 as const,
      revisionId: "1",
      hierarchy: { roots: [], elements: [] },
      layouts: { landscape: { size, safeArea: rect, placements: {} } },
      grid: { opening: rect, columns: 1, rows: 1, symbols: ["a"] },
      variants: [],
    },
    pictures,
    shownPictures: new Map([
      ["element:a", "A1"],
      ["element:b", "B1"],
      ["element:c", "C1"],
    ]),
    front: () => undefined,
    artwork: () => undefined,
    rig: (r: { target: { id: string } }) => ({
      parent: app.stage,
      rest: rests.get(r.target.id)!,
      layers,
    }),
  };

  const samplePixels = () => {
    player.draw(0);
    app.render();
    const read = canvas(24, 24);
    const ctx = read.getContext("2d")!;
    ctx.drawImage(app.canvas, 0, 0);
    const px = (x: number, y: number) => {
      const d = ctx.getImageData(x, y, 1, 1).data;
      return [d[0]!, d[1]!, d[2]!, d[3]!];
    };
    return { aOnly: px(2, 12), ab: px(8, 12), abc: px(14, 12) };
  };

  const player = playMotion(motionScene, doc);
  const initial = samplePixels();

  // 1) Replaced named-picture texture on A: B stays over A, C stays over B.
  pictures.set("A1-closed", texA1Closed2);
  player.update(doc);
  const afterReplaceA = samplePixels();

  // 2) Look change switches A from A1 (red) to A2 (cyan): A2 is behind B (green) and C (blue).
  motionScene.shownPictures = new Map([
    ["element:a", "A2"],
    ["element:b", "B1"],
    ["element:c", "C1"],
  ]);
  player.update(doc);
  const afterLookA = samplePixels();

  // 3) Replaced texture on middle figure B (green -> yellow): B stays over A2, C (blue) stays over B!
  pictures.set("B1", texB1Yellow);
  player.update(doc);
  const afterMiddleB = samplePixels();

  player.destroy();
  for (const t of [
    texA1,
    texA1Closed1,
    texA1Closed2,
    texA2,
    texB1Green,
    texB1Yellow,
    texC1,
  ]) {
    t.destroy(true);
  }
  app.destroy();
  return { initial, afterReplaceA, afterLookA, afterMiddleB };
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
  comparisonMaskCheck,
  packedNeighborLeakage,
  foldedTwoColorHandBuiltAtlas,
  stanceShadowAndGlow,
  sharedShapePictures,
  particleShapePixels,
  edgeParticlesInLayouts,
  partPicturesPackedAndSeparate,
  partPicturesMissingUpfront,
  partPicturesFrogBlinkAndRelease,
  partPicturesEmptyAndSimultaneous,
  partPicturesPackedNoBleed,
  partPicturesSubjectOrder,
  partPicturesUpdateDepthOrder,
  glow,
};
declare global {
  interface Window {
    motionProbe: typeof motionProbe;
  }
}
window.motionProbe = motionProbe;
