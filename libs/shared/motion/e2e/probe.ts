import { Container, Matrix, Mesh, MeshGeometry, Sprite } from "pixi.js";
import { momentAt } from "@slotbench/motion";
import { createRigDrawing } from "@slotbench/motion/pixi";
import { openPanel, openRig, picturesFor } from "../demo/drawing.js";
import { fixture, panel, sceneLayers } from "../demo/fixture.js";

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

export async function restDifference() {
  const layers = sceneLayers();
  const { motion, rig, clip } = fixture(false);
  const app = await openPanel();
  const textures = picturesFor(false);
  const context = canvas(panel.width, panel.height).getContext("2d")!;
  const pixels = () => {
    app.render();
    context.drawImage(app.canvas, 0, 0);
    return context.getImageData(0, 0, panel.width, panel.height).data;
  };
  for (const layer of layers) {
    const sprite = new Sprite(textures.get(layer.imageId));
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

export async function releaseResources() {
  const app = await openPanel();
  const { rig, clip } = fixture(true);
  for (const { mesh } of rig.parts) {
    // Above Pixi's batching threshold, so each part owns real GPU buffers.
    mesh.vertices.push(...Array.from({ length: 100 }, () => mesh.vertices[0]!));
  }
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
  render().destroy();
  const gl = app.canvas.getContext("webgl2")!;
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

const motionProbe = {
  sheet,
  restDifference,
  atlasCoordinates,
  releaseResources,
};
declare global {
  interface Window {
    motionProbe: typeof motionProbe;
  }
}
window.motionProbe = motionProbe;
