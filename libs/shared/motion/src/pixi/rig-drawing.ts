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
  const getTexture = (id: string) => {
    const texture = pictures.get(id);
    if (!texture) throw new RangeError(`Missing rig picture "${id}"`);
    return texture;
  };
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
      const pictureId =
        layer.kind === "artwork" ? part.pictureId : effects?.[layer.kind];
      return pictureId === undefined
        ? undefined
        : { layer, texture: getTexture(pictureId) };
    });
    const alts = new Map<
      string | undefined,
      { texture: Texture; packed: Rig["parts"][number]["packed"] }
    >();
    for (const [name, alt] of Object.entries(part.pictures ?? {})) {
      alts.set(name, {
        texture: getTexture(alt.pictureId),
        packed: alt.packed,
      });
    }
    return { part, views, alts };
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
  const meshes = parts.map(({ part, views, alts }) => {
    const positions = new Float32Array(part.mesh.vertices.length * 2);
    for (const [i, [x, y]] of part.mesh.vertices.entries()) {
      positions[2 * i] = x;
      positions[2 * i + 1] = y;
    }
    const uvs = writeUvs(new Float32Array(positions.length), part, part.packed);
    const indices = Uint32Array.from(part.mesh.indices);
    const geometry = new MeshGeometry({ positions, uvs, indices });
    const geos = [geometry];
    if (alts.size && views.some((v) => v && v.layer.kind !== "artwork")) {
      geos.push(
        new MeshGeometry({ positions, uvs: new Float32Array(uvs), indices }),
      );
    }
    const artMeshes: Mesh[] = [];
    for (const [i, view] of views.entries()) {
      if (!view) continue;
      const { layer, texture } = view;
      const { a, b, c, d, tx, ty } = layer.transform;
      const isArt = layer.kind === "artwork";
      const mesh = new Mesh({
        geometry: isArt ? geos[geos.length - 1]! : geometry,
        texture,
      });
      mesh.setFromMatrix(new Matrix(a, b, c, d, tx, ty));
      mesh.tint = layer.tint;
      bands[i]!.addChild(mesh);
      if (isArt) {
        artMeshes.push(mesh);
        if (alts.size) alts.set(undefined, { texture, packed: part.packed });
      }
    }
    return {
      part,
      geos,
      positions,
      artMeshes,
      alts: alts.has(undefined) ? alts : undefined,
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
        const next = moment.parts[i]!;
        for (const [j, [x, y]] of next.points.entries()) {
          item.positions[2 * j] = x;
          item.positions[2 * j + 1] = y;
        }
        for (const g of item.geos) g.getBuffer("aPosition").update();
        if (item.alts && next.picture !== item.pic) {
          item.pic = next.picture;
          const chosen =
            item.alts.get(next.picture) ?? item.alts.get(undefined)!;
          for (const mesh of item.artMeshes) mesh.texture = chosen.texture;
          const artGeo = item.geos[item.geos.length - 1]!;
          writeUvs(artGeo.uvs, item.part, chosen.packed);
          artGeo.getBuffer("aUV").update();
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
