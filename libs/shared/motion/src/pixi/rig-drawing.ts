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

/** A Pixi copy of a scene matrix. */
export function pixiMatrix({ a, b, c, d, tx, ty }: Sprite["transform"]) {
  return new Matrix(a, b, c, d, tx, ty);
}

function writeUvs(
  uvs: Float32Array,
  { region, mesh }: Rig["parts"][number],
  packed: Rig["parts"][number]["packed"],
) {
  for (const [i, [x, y]] of mesh.vertices.entries()) {
    const u = (x - region.x) / region.width;
    const v = (y - region.y) / region.height;
    uvs[2 * i] = packed
      ? (packed.region.x + u * packed.region.width) / packed.size.width
      : u;
    uvs[2 * i + 1] = packed
      ? (packed.region.y + v * packed.region.height) / packed.size.height
      : v;
  }
  return uvs;
}

function partEffects(rig: Rig, part: Rig["parts"][number]) {
  const { x, y, width, height } = part.region;
  const output = rig.variant.crop.output;
  return (
    part.effects ??
    (!part.packed &&
    rig.parts.length === 1 &&
    x === 0 &&
    y === 0 &&
    width === output.width &&
    height === output.height
      ? rig.variant.effects
      : undefined)
  );
}

export function rigPictureIds(rig: Rig): Set<string> {
  const ids = new Set<string>();
  for (const part of rig.parts) {
    ids.add(part.pictureId);
    if (part.pictures)
      for (const alt of Object.values(part.pictures)) ids.add(alt.pictureId);
    const effects = partEffects(rig, part);
    if (effects) ids.add(effects.shadow).add(effects.glow);
  }
  return ids;
}

export function checkRigPictures(
  pictures: ReadonlyMap<string, Texture>,
  rig: Rig,
) {
  for (const id of rigPictureIds(rig)) {
    if (!pictures.get(id)) throw new RangeError(`Missing rig picture "${id}"`);
  }
}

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
  checkRigPictures(pictures, rig);
  const parts = rig.parts.map((part) => {
    const effects = partEffects(rig, part);
    const views = layers.map((layer) => {
      const pictureId =
        layer.kind === "artwork" ? part.pictureId : effects?.[layer.kind];
      return pictureId === undefined
        ? undefined
        : { layer, texture: pictures.get(pictureId)! };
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
    const hasAlts = Boolean(part.pictures);
    const positions = new Float32Array(part.mesh.vertices.length * 2);
    for (const [i, [x, y]] of part.mesh.vertices.entries()) {
      positions[2 * i] = x;
      positions[2 * i + 1] = y;
    }
    const uvs = writeUvs(new Float32Array(positions.length), part, part.packed);
    const indices = Uint32Array.from(part.mesh.indices);
    const geometry = new MeshGeometry({ positions, uvs, indices });
    const geos = [geometry];
    if (hasAlts && views.some((v) => v && v.layer.kind !== "artwork")) {
      geos.push(
        new MeshGeometry({ positions, uvs: new Float32Array(uvs), indices }),
      );
    }
    const artMeshes: Mesh[] = [];
    for (const [i, view] of views.entries()) {
      if (!view) continue;
      const { layer, texture } = view;
      const isArt = layer.kind === "artwork";
      const mesh = new Mesh({
        geometry: isArt ? geos.at(-1)! : geometry,
        texture,
      });
      mesh.setFromMatrix(pixiMatrix(layer.transform));
      mesh.tint = layer.tint;
      bands[i]!.addChild(mesh);
      if (isArt && hasAlts) artMeshes.push(mesh);
    }
    return {
      part,
      geos,
      positions,
      artMeshes,
      pic: undefined as string | undefined,
    };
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
        meshes.every(({ part, positions }, i) => {
          const next = moment.parts[i];
          return (
            next?.id === part.id && next.points.length * 2 === positions.length
          );
        });
      if (!root.visible || !moment) return;
      for (const [i, item] of meshes.entries()) {
        const { part, geos, positions, artMeshes } = item;
        const { points, picture } = moment.parts[i]!;
        for (const [j, [x, y]] of points.entries()) {
          positions[2 * j] = x;
          positions[2 * j + 1] = y;
        }
        for (const g of geos) g.getBuffer("aPosition").update();
        if (artMeshes.length && picture !== item.pic) {
          item.pic = picture;
          const alts = part.pictures!;
          const chosen =
            picture && Object.hasOwn(alts, picture) ? alts[picture]! : part;
          for (const mesh of artMeshes)
            mesh.texture = pictures.get(chosen.pictureId)!;
          const art = geos.at(-1)!;
          writeUvs(art.uvs, part, chosen.packed);
          art.getBuffer("aUV").update();
        }
      }
    },
    destroy() {
      if (!root.destroyed) root.destroy({ children: true });
      for (const { geos } of meshes.splice(0))
        for (const g of geos) g.destroy(true);
      for (const filter of filters.splice(0)) filter.destroy();
    },
  };
}
