// The shader's own parts, with stand-ins for what needs a screen to compile.
import {
  Container,
  Mesh,
  MeshGeometry,
  Shader,
  Sprite,
  Texture,
  TextureSource,
} from "pixi.js";
import type * as Pixi from "pixi.js";
import { describe, expect, it, vi } from "vitest";
import { createEdgeCut, createEdgeShade, rewarmFaded } from "./edge-fade.ts";

vi.mock("pixi.js", async (original) => {
  const actual = await original<typeof Pixi>();
  class Shader {
    resources: Record<string, unknown>;
    constructor({ resources }: { resources: Record<string, unknown> }) {
      this.resources = resources;
    }
    destroy() {}
  }
  return { ...actual, Shader, compileHighShaderGlProgram: () => ({}) };
});

const picture = () =>
  new Texture({ source: new TextureSource({ width: 100, height: 100 }) });

const isMesh = (node: Container): node is Mesh<MeshGeometry, Shader> =>
  node instanceof Mesh;

const meshesOf = (parent: Container) => parent.children.filter(isMesh);

/** A sprite of 100 by 100 in a group of its own, with what cuts it. */
function cut() {
  const parent = new Container();
  const sprite = new Sprite(picture());
  parent.addChild(sprite);
  const edge = createEdgeCut(sprite);
  const [mesh] = meshesOf(parent);
  return { parent, sprite, edge, mesh: mesh! };
}

describe("what is made for the graphics card", () => {
  it("keeps the geometry of pictures and of clips there", () => {
    const { mesh } = cut();
    const part = new Mesh({
      geometry: new MeshGeometry({}),
      texture: picture(),
    });
    createEdgeShade().apply(new Container({ children: [part] }));
    for (const { geometry } of [mesh, part]) {
      expect(geometry.autoGarbageCollect).toBe(false);
      for (const buffer of [...geometry.buffers, geometry.indexBuffer]) {
        expect(buffer.autoGarbageCollect).toBe(false);
      }
    }
  });

  it("has a clip's mesh drawn anew in any frame, once, after its shader", () => {
    const part = new Mesh({
      geometry: new MeshGeometry({}),
      texture: picture(),
    });
    const group = new Container({ isRenderGroup: true, children: [part] });
    // As after a frame that drew it.
    const drawn = group.renderGroup;
    if (!drawn) throw new Error("No render group.");
    drawn.structureDidChange = false;
    const unload = vi.spyOn(part, "unload");
    const shade = createEdgeShade();
    shade.apply(group);
    expect(unload).toHaveBeenCalledTimes(1);
    expect(drawn.structureDidChange).toBe(true);
    expect(part.renderable).toBe(true);
    shade.apply(group);
    expect(unload).toHaveBeenCalledTimes(1);
  });

  it("asks nothing of a picture's mesh while it is drawn or hidden", () => {
    const { mesh } = cut();
    expect(mesh.onRender).toBeNull();
  });

  it("warms a clip's mesh once, and again only when asked to", () => {
    const warm = vi.fn();
    const { geometry } = cut().mesh;
    const part = new Mesh({ geometry, texture: picture() });
    const holder = new Container({ children: [part] });
    const shade = createEdgeShade();
    shade.apply(holder, warm);
    shade.apply(holder, warm);
    expect(warm).toHaveBeenCalledTimes(1);
    rewarmFaded(holder, warm);
    expect(warm).toHaveBeenCalledTimes(2);
  });
});

describe("the mesh of a picture", () => {
  it("shows the picture's new texture, and hides as a clip hides the picture", () => {
    const { sprite, edge, mesh } = cut();
    sprite.texture = picture();
    sprite.renderable = false;
    sprite.y = -50;
    edge.cut(0, 300, 20);
    expect(mesh.visible).toBe(true);
    expect(mesh.renderable).toBe(false);
    expect(mesh.shader!.resources["uTexture"]).toBe(sprite.texture.source);
  });

  it("is cut by the highest and lowest corner of a mirrored or rotated picture", () => {
    for (const turn of [
      (sprite: Sprite) => sprite.scale.set(1, -1),
      (sprite: Sprite) => (sprite.rotation = Math.PI / 2),
    ]) {
      const { sprite, edge, mesh } = cut();
      turn(sprite);
      // Either way the picture now lies from 80 above the top.
      sprite.position.set(100, sprite.rotation ? -80 : 20);
      sprite.visible = true;
      edge.cut(0, 300, 20);
      expect(sprite.visible).toBe(false);
      expect(mesh.visible).toBe(true);
    }
  });

  it("lies directly behind its picture, also after that was elsewhere", () => {
    const { parent, sprite, edge, mesh } = cut();
    const other = new Container();
    other.addChild(sprite);
    sprite.y = -50;
    sprite.visible = true;
    edge.cut(0, 300, 20);
    expect(meshesOf(other)).toEqual([mesh]);
    parent.addChild(new Sprite(), sprite);
    sprite.visible = true;
    edge.cut(0, 300, 20);
    expect(parent.getChildIndex(mesh)).toBe(parent.getChildIndex(sprite) + 1);
    // And when only the picture went to the end, its mesh still in the group.
    parent.addChild(sprite);
    sprite.visible = true;
    edge.cut(0, 300, 20);
    expect(parent.getChildIndex(mesh)).toBe(parent.getChildIndex(sprite) + 1);
  });
});
