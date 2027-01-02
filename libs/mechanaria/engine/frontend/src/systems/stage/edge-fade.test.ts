import {
  Container,
  Mesh,
  MeshGeometry,
  Rectangle,
  Sprite,
  Texture,
} from "pixi.js";
import { describe, expect, it } from "vitest";
import {
  clipReach,
  createEdgeCut,
  edgeLine,
  heightInGroup,
} from "./edge-fade.ts";

/** Stands in for the shader, which needs a screen. */
const plain = (texture: Texture) => ({
  mesh: new Mesh({
    geometry: new MeshGeometry({
      positions: new Float32Array(8),
      uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
      indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    }),
    texture,
  }),
  shade: { set: () => {} },
  follow: () => {},
});

/** A picture 100 high with its top at `y`, cut at a zone 20 deep inside 0 to 300. */
function cut(y: number) {
  const parent = new Container();
  const texture = new Texture({
    source: Texture.WHITE.source,
    frame: new Rectangle(0, 0, 10, 100),
  });
  const sprite = new Sprite({ texture, anchor: 0, tint: 0x336699 });
  sprite.position.set(5, y);
  sprite.alpha = 0.5;
  parent.addChild(sprite);
  const edge = createEdgeCut(sprite, plain);
  edge.cut(0, 300, 20);
  const mesh = parent.children[1] as Mesh;
  return { sprite, texture, mesh, edge };
}

describe("the soft edge of a reel", () => {
  it("leaves a picture clear of both zones to its sprite", () => {
    const { sprite, mesh } = cut(100);
    expect(sprite.visible).toBe(true);
    expect(mesh.visible).toBe(false);
  });

  for (const [name, y] of [
    ["top", -30],
    ["bottom", 230],
  ] as const) {
    it(`draws a picture in the ${name} zone by a mesh that looks like it`, () => {
      const { sprite, texture, mesh } = cut(y);
      expect(sprite.visible).toBe(false);
      expect(mesh.visible).toBe(true);
      expect(mesh.texture).toBe(texture);
      expect([mesh.x, mesh.y, mesh.alpha, mesh.tint]).toEqual([
        5,
        y,
        0.5,
        0x336699,
      ]);
      // Its rectangle of one by one lies over the sprite's.
      expect([mesh.scale.x, mesh.scale.y]).toEqual([10, 100]);
    });
  }

  it("goes where its sprite was put since, as a sprite of a pool is", () => {
    const { sprite, mesh, edge } = cut(-30);
    const other = new Container();
    other.addChild(sprite);
    sprite.visible = true;
    edge.cut(0, 300, 20);
    expect(mesh.parent).toBe(other);
  });

  it("draws nothing of a picture outside the opening", () => {
    const { sprite, mesh } = cut(-120);
    expect(sprite.visible).toBe(false);
    expect(mesh.visible).toBe(false);
  });

  it("leaves a hidden picture hidden, and hides its mesh again", () => {
    const { sprite, mesh, edge } = cut(-30);
    edge.whole();
    expect(mesh.visible).toBe(false);
    sprite.visible = false;
    edge.cut(0, 300, 20);
    expect(mesh.visible).toBe(false);
  });
});

describe("what hangs over an edge at rest", () => {
  it("is not cut while the reel has not moved, and less is kept the further it has", () => {
    // 30 over the bottom at rest, and still 10 above where it will stand there.
    const { sprite, mesh, edge } = cut(100);
    sprite.y = 220;
    sprite.visible = true;
    edge.cut(0, 300, 10, { moved: -10, keep: 1 });
    expect(sprite.visible).toBe(true);
    expect(mesh.visible).toBe(false);
    edge.cut(0, 300, 10, { moved: -10, keep: 0 });
    expect(sprite.visible).toBe(false);
    expect(mesh.visible).toBe(true);
  });

  it("is never taken at the top by an own row that leaves it", () => {
    // 30 over the top at rest, and since moved down: by less than the zone, and more.
    for (const moved of [1, 10, 40]) {
      const { sprite, mesh, edge } = cut(100);
      sprite.y = moved - 30;
      sprite.visible = true;
      edge.cut(0, 300, 50, { moved, keep: 0 });
      expect(sprite.visible).toBe(true);
      expect(mesh.visible).toBe(false);
    }
  });
});

describe("the line of a slot's picture", () => {
  const rows = 3;
  const line = (
    distance: number,
    slot: number,
    landsAt?: number,
    landed?: true,
  ) =>
    edgeLine(
      {
        distance,
        ...(landsAt !== undefined && { landsAt }),
        ...(landed && { landed }),
      },
      slot,
      rows,
      0.4,
    );

  it("is not cut or faded for a reel's own rows while the reel stands", () => {
    for (const slot of [0, 1, 2]) {
      expect(edgeLine(undefined, slot, rows, 0.4)).toEqual({
        own: true,
        whole: false,
        depth: 0,
        moved: 0,
      });
    }
    expect(edgeLine(undefined, -1, rows, 0.4).own).toBe(false);
    expect(edgeLine(undefined, 3, rows, 0.4).own).toBe(false);
  });

  it("deepens as the reel leaves, up to the setting", () => {
    expect(line(0.1, 1).depth).toBeCloseTo(0.1);
    expect(line(2.5, 1).depth).toBe(0.4);
  });

  it("leaves the own rows whole in the pull-back, also the one that moved up a slot", () => {
    // At -0.14 the top symbol is drawn by slot -1.
    expect(line(-0.14, -1)).toMatchObject({ own: true, whole: true });
    expect(line(-0.14, 1)).toMatchObject({ own: true, whole: true });
    const outside = line(-0.14, 2);
    expect(outside).toMatchObject({ own: false, whole: false });
    expect(outside.depth).toBeCloseTo(0.14);
  });

  it("follows the own rows of the start as they move down a slot", () => {
    expect(line(1.2, 1).own).toBe(true);
    expect(line(1.2, 0).own).toBe(false);
    expect(line(1.2, 3).own).toBe(true);
  });

  it("grows shallow again before the landing, for the rows that will stand", () => {
    // Two rows and a bit to go: the symbol in slot -2 lands in row 0.
    const coming = line(7.9, -2, 10);
    expect(coming.depth).toBe(0.4);
    const near = line(9.9, -1, 10);
    expect(near.own).toBe(true);
    expect(near.depth).toBeCloseTo(0.1);
    expect(near.moved).toBeCloseTo(-0.1);
    expect(line(9.9, 2, 10).own).toBe(false);
  });

  it("leaves the landed rows whole whichever way they swing", () => {
    // Below its place the reel draws row 0 in slot 0, above it in slot -1.
    expect(line(10.08, 0, 10, true)).toMatchObject({ own: true, whole: true });
    expect(line(10.08, -1, 10, true)).toMatchObject({ own: false });
    expect(line(9.92, -1, 10, true)).toMatchObject({ own: true, whole: true });
    expect(line(9.92, 2, 10, true)).toMatchObject({ own: false, whole: false });
    // Before it arrived the same distance is still on the way.
    expect(line(9.92, -1, 10).whole).toBe(false);
  });

  it("keeps the zone for what peeks in as deep as the swing", () => {
    expect(line(9.92, 2, 10, true).depth).toBeCloseTo(0.08);
    expect(line(10.08, -1, 10, true).depth).toBeCloseTo(0.08);
  });
});

it("measures a height within the render group, which a filter leaves in place", () => {
  const group = new Container({ isRenderGroup: true });
  group.position.set(0, 500);
  const middle = group.addChild(new Container());
  middle.position.set(0, 20);
  middle.scale.set(2);
  expect(heightInGroup(middle, 10)).toBe(40);
});

describe("the reach of a clip's edges", () => {
  const line = { own: true, whole: false, depth: 0.1, moved: -0.1 };
  const hang = { top: 20, bottom: 40 };

  it("reaches as far as it hung over at rest, less as the zone grows", () => {
    expect(clipReach(line, 0.4, hang, 300)).toEqual({ top: 15, bottom: 30 });
    expect(clipReach({ ...line, depth: 0.4 }, 0.4, hang, 300)).toEqual({
      top: 0,
      bottom: 0,
    });
  });

  it("takes nothing at the top that an own row leaves", () => {
    expect(clipReach({ ...line, moved: 0.1 }, 0.4, hang, 300)).toEqual({
      top: 3000,
      bottom: 30,
    });
  });

  it("reaches nowhere for a picture of another row", () => {
    expect(clipReach({ ...line, own: false }, 0.4, hang, 300)).toEqual({
      top: 0,
      bottom: 0,
    });
  });

  it("leaves an own row whole in the pull-back, the bounce and at rest", () => {
    for (const free of [
      { ...line, whole: true },
      { ...line, depth: 0 },
    ]) {
      expect(clipReach(free, 0.4, hang, 300)).toEqual({
        top: 3000,
        bottom: 3000,
      });
    }
  });
});
