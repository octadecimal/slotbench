import type { Sprite } from "@slotbench/scene";
import {
  AlphaFilter,
  Container,
  Matrix,
  Mesh,
  MeshGeometry,
  type Texture,
} from "pixi.js";
import type { MovementMoment } from "../moment.js";
import type { Rig } from "../rig.js";

export type RigLayer = Pick<Sprite, "transform" | "opacity" | "tint"> & {
  kind: "shadow" | "glow" | "artwork";
};

/** Pass visible layers in the scene's back-to-front order, with transforms from
 * output pixels to the parent container. The caller owns the textures.
 * The parent determines depth. Recreate the drawing when visible layers change.
 * A lone unpacked part uses variant effects only when it covers the whole output.
 */
export function createRigDrawing(
  parent: Container,
  pictures: ReadonlyMap<string, Texture>,
  rig: Rig,
  layers: readonly RigLayer[],
) {
  const parts = rig.parts.map((part) => {
    const { x, y, width, height } = part.region;
    const output = rig.variant.crop.output;
    const effects =
      part.effects ??
      (!part.packed &&
      rig.parts.length === 1 &&
      x === 0 &&
      y === 0 &&
      width === output.width &&
      height === output.height
        ? rig.variant.effects
        : undefined);
    const views = layers.map((layer) => {
      const { kind } = layer;
      const pictureId = kind === "artwork" ? part.pictureId : effects?.[kind];
      if (pictureId === undefined) return;
      const texture = pictures.get(pictureId);
      if (!texture) throw new RangeError(`Missing rig picture "${pictureId}"`);
      return { layer, texture };
    });
    return { part, views };
  });
  const root = new Container();
  const filters: AlphaFilter[] = [];
  const bands = layers.map(({ opacity }) => {
    const band = root.addChild(new Container());
    if (parts.length > 1 && opacity > 0 && opacity < 1) {
      const filter = new AlphaFilter({
        alpha: opacity,
        resolution: "inherit",
        antialias: "inherit",
      });
      filters.push(filter);
      band.filters = [filter];
    } else {
      band.alpha = opacity;
    }
    return band;
  });
  const meshes = parts.map(({ part, views }) => {
    const positions = new Float32Array(part.mesh.vertices.length * 2);
    const uvs = new Float32Array(positions.length);
    const { region, packed } = part;
    for (const [i, [x, y]] of part.mesh.vertices.entries()) {
      const u = (x - region.x) / region.width;
      const v = (y - region.y) / region.height;
      positions[2 * i] = x;
      positions[2 * i + 1] = y;
      uvs[2 * i] = packed
        ? (packed.region.x + u * packed.region.width) / packed.size.width
        : u;
      uvs[2 * i + 1] = packed
        ? (packed.region.y + v * packed.region.height) / packed.size.height
        : v;
    }
    const geometry = new MeshGeometry({
      positions,
      uvs,
      indices: Uint32Array.from(part.mesh.indices),
    });
    for (const [i, view] of views.entries()) {
      if (!view) continue;
      const { layer, texture } = view;
      const { a, b, c, d, tx, ty } = layer.transform;
      const mesh = new Mesh({ geometry, texture });
      mesh.setFromMatrix(new Matrix(a, b, c, d, tx, ty));
      mesh.tint = layer.tint;
      bands[i]!.addChild(mesh);
    }
    return { id: part.id, geometry, positions };
  });
  parent.addChild(root);

  return {
    artwork: bands[layers.findIndex(({ kind }) => kind === "artwork")],
    /** An absent or mismatched moment hides the drawing until a valid moment arrives. */
    draw(moment: MovementMoment | undefined) {
      if (root.destroyed) return;
      root.visible =
        moment !== undefined &&
        moment.target.kind === rig.target.kind &&
        moment.target.id === rig.target.id &&
        moment.parts.length === meshes.length &&
        meshes.every(({ id, positions }, i) => {
          const part = moment.parts[i];
          return part?.id === id && part.points.length * 2 === positions.length;
        });
      if (!root.visible || !moment) return;
      for (const [i, { geometry, positions }] of meshes.entries()) {
        for (const [j, [x, y]] of moment.parts[i]!.points.entries()) {
          positions[2 * j] = x;
          positions[2 * j + 1] = y;
        }
        geometry.getBuffer("aPosition").update();
      }
    },
    destroy() {
      if (!root.destroyed) root.destroy({ children: true });
      for (const { geometry } of meshes.splice(0)) geometry.destroy(true);
      for (const filter of filters.splice(0)) filter.destroy();
    },
  };
}
