import { Graphics, Mesh, Sprite } from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { roundedRectPerimeter } from "mechanaria-engine-core/systems/frontend/stage";
import { BoxLayer } from "./draw-boxes.ts";

describe("BoxLayer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("destroys cached stamp textures when its container is destroyed on game removal", () => {
    const fills: string[] = [];
    const roundRects: unknown[][] = [];
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: (...args: unknown[]) => roundRects.push(args),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: (rule?: string) => fills.push(rule ?? "nonzero"),
      stroke: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const layer = new BoxLayer(() => {});
    layer.draw([
      {
        shape: "stamp",
        key: "test-stamp",
        bounds: { x: 0, y: 0, width: 100, height: 100 },
        x: 10,
        y: 10,
        shapes: [
          {
            shape: "rectangle",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
            fill: {
              kind: "linear",
              x0: 0,
              y0: 0,
              x1: 100,
              y1: 100,
              stops: [
                { offset: 0, color: "#000000" },
                { offset: 1, color: "#ffffff" },
              ],
            },
            openings: [
              { shape: "rectangle", x: 20, y: 20, width: 30, height: 30 },
            ],
            shadow: {
              color: "#000000",
              opacity: 0.55,
              blur: 7,
              offsetY: 3,
            },
          },
        ],
      },
    ]);

    // Point 12: gradient rectangle with openings traces the opening, fills evenodd, and sets shadow.
    expect(roundRects).toHaveLength(2);
    expect(fills).toEqual(["evenodd"]);
    expect(ctx.shadowBlur).toBe(14);
    expect(ctx.shadowOffsetY).toBe(6);
    expect(ctx.shadowColor).toBe("rgba(0,0,0,0.55)");

    // Point 11: destroying the stage container destroys the cached stamp texture too.
    const sprite = layer.container.children.find(
      (c): c is Sprite => c instanceof Sprite,
    );
    expect(sprite).toBeDefined();
    const source = sprite!.texture.source;
    expect(source.destroyed).toBe(false);

    layer.container.destroy({ children: true });
    expect(source.destroyed).toBe(true);
  });

  it("never leaves a mask renderable as its own shape when clipped stamps reorder or change count", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      createLinearGradient: () => ({ addColorStop: vi.fn() }),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const layer = new BoxLayer(() => {});
    const plainStamp = (id: string, x: number) => ({
      shape: "stamp" as const,
      key: `box-${id}`,
      bounds: { x: 0, y: 0, width: 90, height: 90 },
      x,
      y: 10,
      shapes: [],
    });
    const sheenStamp = (id: string, x: number) => ({
      shape: "stamp" as const,
      key: `sheen-${id}`,
      bounds: { x: 0, y: 0, width: 90, height: 90 },
      x,
      y: 10,
      clip: { x, y: 10, width: 90, height: 90, corner: 8 },
      shapes: [],
    });

    const assertNoRenderableMasks = () => {
      const sprites = layer.container.children.filter(
        (c): c is Sprite => c instanceof Sprite,
      );
      const activeMasks = new Set(
        sprites.map((s) => s.mask).filter((m): m is Graphics => Boolean(m)),
      );
      for (const m of activeMasks) {
        expect(m.visible).toBe(true);
        // A mask being used by a sprite must never be included as its own white shape.
        expect(m.includeInBuild).toBe(false);
      }
      // Every non-active Graphics mask child must be hidden (not drawn on its own).
      const graphicsChildren = layer.container.children.filter(
        (c): c is Graphics => c instanceof Graphics,
      );
      for (const g of graphicsChildren.slice(1)) {
        if (!activeMasks.has(g) && g !== layer.container.mask) {
          expect(g.visible && g.includeInBuild).toBe(false);
        }
      }
    };

    // Frame 1: 2 sheens interleaved with unclipped stamps.
    layer.draw([
      plainStamp("a", 0),
      sheenStamp("s1", 100),
      plainStamp("b", 200),
      sheenStamp("s2", 300),
    ]);
    assertNoRenderableMasks();

    // Frame 2: sheens move to later sprite indices (reordering masks across sprites).
    layer.draw([
      plainStamp("a", 0),
      plainStamp("b", 200),
      sheenStamp("s1", 100),
      sheenStamp("s2", 300),
    ]);
    assertNoRenderableMasks();

    // Frame 3: 1 sheen only, at index 1.
    layer.draw([
      plainStamp("a", 0),
      sheenStamp("s1", 100),
      plainStamp("b", 200),
    ]);
    assertNoRenderableMasks();

    // Frame 4: 0 sheens.
    layer.draw([plainStamp("a", 0), plainStamp("b", 200)]);
    assertNoRenderableMasks();
  });

  it("traces running-light and reveal meshes along the rounded rectangle perimeter", () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      scale: vi.fn(),
      translate: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      fillStyle: "",
      strokeStyle: "",
      lineWidth: 1,
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
    };
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ctx,
      }),
    });

    const w = 100;
    const h = 100;
    const corner = 10;
    const per = roundedRectPerimeter(w, h, corner);
    expect(per).toBeCloseTo(2 * (80 + 80) + 2 * Math.PI * 10, 5);

    const layer = new BoxLayer(() => {});
    layer.draw([
      {
        shape: "stamp",
        key: "rev:100x100:#ffd34d",
        bounds: { x: -61, y: -61, width: 122, height: 122 },
        x: 50,
        y: 50,
        shapes: [
          {
            shape: "rectangle",
            x: -50,
            y: -50,
            width: w,
            height: h,
            corner,
            line: "#ffd34d",
            lineWidth: 6,
          },
        ],
        reveal: { width: w, height: h, corner, inset: 7, progress: 0.5 },
      },
      {
        shape: "rectangle",
        x: 0,
        y: 0,
        width: w,
        height: h,
        corner,
        line: "#ffffff",
        lineWidth: 3.2,
        dash: [per * 0.13, per * 0.87],
        dashOffset: -per * 0.25,
        opacity: 0.95,
        blend: "add",
        shadow: { color: "#ffd34d", opacity: 0.95, blur: 12 },
      },
    ]);

    const meshes = layer.container.children.filter(
      (c): c is Mesh => c instanceof Mesh,
    );
    expect(meshes).toHaveLength(2);
    // Reveal mesh at 50% stops at bottom-right (around y = +50) while start is at top-left (y = -50).
    const revPos = meshes[0]!.geometry.positions;
    expect(Math.min(...revPos)).toBeLessThan(-40);
    expect(Math.max(...revPos)).toBeGreaterThan(40);
    // Light mesh spans ~13% of the perimeter plus end halo padding (3 vertices across: inner, center, outer).
    expect(meshes[1]!.blendMode).toBe("normal");
    expect(meshes[1]!.geometry.positions.length).toBeLessThan(300);
  });

  it("redraws simple sheet when polygon opening moves without changing point count (A1)", () => {
    const drawn: unknown[] = [];
    const layer = new BoxLayer((_g, shape) => drawn.push(shape));
    const rectWithPoly = (dx: number) => ({
      shape: "rectangle" as const,
      x: 0,
      y: 0,
      width: 400,
      height: 300,
      fill: "#000000",
      opacity: 0.46,
      openings: [
        {
          shape: "polygon" as const,
          points: [
            { x: 10 + dx, y: 10 },
            { x: 110 + dx, y: 10 },
            { x: 110 + dx, y: 110 },
            { x: 10 + dx, y: 110 },
          ],
        },
      ],
    });
    const first = rectWithPoly(0);
    layer.draw([first]);
    expect(drawn).toHaveLength(1);
    // Same object reference skips redraw.
    layer.draw([first]);
    expect(drawn).toHaveLength(1);
    // Moved 4-point polygon opening must redraw.
    layer.draw([rectWithPoly(50)]);
    expect(drawn).toHaveLength(2);
  });

  it("paints running-light texture independent of first-frame opacity and avoids self-intersecting corners (A2)", () => {
    const w = 88;
    const h = 89;
    const corner = 12.32;
    const per = roundedRectPerimeter(w, h, corner);
    const makeLight = (opacity: number, shadowOpacity: number) => ({
      shape: "rectangle" as const,
      x: 0,
      y: 0,
      width: w,
      height: h,
      corner,
      line: "#ffffff",
      lineWidth: 3.2,
      dash: [per * 0.13, per * 0.87],
      dashOffset: -per * 0.18,
      opacity,
      blend: "add" as const,
      shadow: { color: "#ffe9b0", opacity: shadowOpacity, blur: 12 },
    });

    const collectMeshes = (root: BoxLayer["container"]): Mesh[] =>
      root.children.filter((c): c is Mesh => c instanceof Mesh);

    const layerPlayed = new BoxLayer(() => {});
    // First seen at tiny fade-in opacity, then at full strength.
    layerPlayed.draw([makeLight(0.01, 0.01)]);
    layerPlayed.draw([makeLight(0.95, 1.0)]);

    const layerDirect = new BoxLayer(() => {});
    layerDirect.draw([makeLight(0.95, 1.0)]);

    const meshPlayed = collectMeshes(layerPlayed.container)[0]!;
    const meshDirect = collectMeshes(layerDirect.container)[0]!;
    const resPlayed = meshPlayed.texture.source.resource as Uint8Array;
    const resDirect = meshDirect.texture.source.resource as Uint8Array;
    expect(Array.from(resPlayed)).toEqual(Array.from(resDirect));

    // Around the corner (halfStrip 18.4 > corner 12.32), no triangle may fold over with negative signed area.
    const pos = meshDirect.geometry.positions;
    const idx = meshDirect.geometry.indexBuffer.data as Uint32Array;
    let negCount = 0;
    let posCount = 0;
    for (let t = 0; t < idx.length; t += 3) {
      const i0 = idx[t]! * 2;
      const i1 = idx[t + 1]! * 2;
      const i2 = idx[t + 2]! * 2;
      const area =
        (pos[i1]! - pos[i0]!) * (pos[i2 + 1]! - pos[i0 + 1]!) -
        (pos[i1 + 1]! - pos[i0 + 1]!) * (pos[i2]! - pos[i0]!);
      if (area < -1e-4) negCount++;
      else if (area > 1e-4) posCount++;
    }
    expect(posCount).toBeGreaterThan(0);
    expect(negCount).toBe(0);
  });

  it("clips sheen mesh strictly inside rounded corners (B2)", () => {
    const layer = new BoxLayer(() => {});
    const x = 10;
    const y = 20;
    const w = 100;
    const h = 100;
    const r = 20;
    layer.draw([
      {
        shape: "rectangle",
        x,
        y,
        width: w,
        height: h,
        corner: r,
        fill: {
          kind: "linear",
          x0: x - 20,
          y0: y,
          x1: x + 60,
          y1: y + 20,
          stops: [
            { offset: 0, color: "#ffffff", opacity: 0 },
            { offset: 0.5, color: "#ffffff", opacity: 0.34 },
            { offset: 1, color: "#ffffff", opacity: 0 },
          ],
        },
        opacity: 1,
        blend: "add",
      },
    ]);

    const meshes = layer.container.children.filter(
      (c): c is Mesh => c instanceof Mesh,
    );
    expect(meshes).toHaveLength(1);
    const pos = meshes[0]!.geometry.positions;
    const cx = x + r;
    const cy = y + r;
    for (let i = 0; i < pos.length; i += 2) {
      const px = pos[i]!;
      const py = pos[i + 1]!;
      if (px < cx && py < cy) {
        expect(Math.hypot(px - cx, py - cy)).toBeLessThanOrEqual(r + 0.05);
      }
    }
  });

  it("destroys mesh geometries and buffers on resize replacement and layer destroy (B5)", () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          translate: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          globalAlpha: 1,
          globalCompositeOperation: "source-over",
          shadowColor: "",
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
        }),
      }),
    });

    const layer = new BoxLayer(() => {});
    const w = 100;
    const h = 100;
    const r = 10;
    const per = roundedRectPerimeter(w, h, r);
    const light = (ratio: number) => ({
      shape: "rectangle" as const,
      x: 0,
      y: 0,
      width: w,
      height: h,
      corner: r,
      line: "#ffffff",
      lineWidth: 3.2,
      dash: [per * ratio, per * (1 - ratio)],
      dashOffset: 0,
      opacity: 0.95,
      blend: "add" as const,
      shadow: { color: "#ffd34d", opacity: 1, blur: 12 },
    });
    const collectMeshes = () =>
      layer.container.children.filter((c): c is Mesh => c instanceof Mesh);

    layer.draw([
      {
        shape: "stamp",
        key: "rev:100x100:#ffd34d",
        bounds: { x: -61, y: -61, width: 122, height: 122 },
        x: 50,
        y: 50,
        shapes: [],
        reveal: { width: w, height: h, corner: r, inset: 7, progress: 0.5 },
      },
      light(0.13),
      {
        shape: "rectangle",
        x: 0,
        y: 0,
        width: w,
        height: h,
        corner: r,
        fill: {
          kind: "linear",
          x0: 0,
          y0: 0,
          x1: 50,
          y1: 20,
          stops: [
            { offset: 0, color: "#ffffff", opacity: 0 },
            { offset: 0.5, color: "#ffffff", opacity: 0.34 },
            { offset: 1, color: "#ffffff", opacity: 0 },
          ],
        },
        opacity: 1,
        blend: "add",
      },
    ]);
    const initialMeshes = collectMeshes();
    expect(initialMeshes).toHaveLength(3);
    const oldLightGeo = initialMeshes[1]!.geometry;
    const oldLightBuffers = [...oldLightGeo.buffers, oldLightGeo.indexBuffer];

    // Changing dash ratio replaces light geometry without leaking an extra Mesh child.
    layer.draw([light(0.25)]);
    const afterResizeMeshes = collectMeshes();
    expect(afterResizeMeshes).toHaveLength(3);
    expect(oldLightBuffers.every((b) => b.destroyed)).toBe(true);

    const finalGeos = afterResizeMeshes.map((m) => m.geometry);
    const finalBuffers = finalGeos.flatMap((g) => [
      ...g.buffers,
      g.indexBuffer,
    ]);
    layer.destroy();
    expect(finalBuffers.every((b) => b.destroyed)).toBe(true);
  });

  it("draws additive shapes in front of normal shapes even after adding more normal shapes (B6)", () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          translate: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          globalAlpha: 1,
          globalCompositeOperation: "source-over",
          shadowColor: "",
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
        }),
      }),
    });

    const layer = new BoxLayer(() => {});
    const stamp = (x: number) => ({
      shape: "stamp" as const,
      key: "box:100x100:#ffd34d",
      bounds: { x: -50, y: -50, width: 100, height: 100 },
      x,
      y: 50,
      shapes: [],
    });
    const per = roundedRectPerimeter(100, 100, 10);
    const light = (x: number) => ({
      shape: "rectangle" as const,
      x: x - 50,
      y: 0,
      width: 100,
      height: 100,
      corner: 10,
      line: "#ffffff",
      lineWidth: 3.2,
      dash: [per * 0.13, per * 0.87],
      dashOffset: 0,
      opacity: 0.95,
      blend: "add" as const,
      shadow: { color: "#ffd34d", opacity: 1, blur: 12 },
    });

    layer.draw([stamp(50), light(50)]);
    layer.draw([stamp(50), light(50), stamp(150), light(150)]);

    const order: string[] = [];
    const walk = (node: {
      children?: readonly unknown[];
      visible?: boolean;
    }) => {
      if (node.visible === false) return;
      if (node instanceof Sprite) order.push("sprite");
      else if (node instanceof Mesh) order.push("mesh");
      for (const c of node.children ?? []) {
        walk(c as { children?: readonly unknown[]; visible?: boolean });
      }
    };
    walk(layer.container);
    // All normal sprites must draw before any additive running-light mesh.
    expect(order).toEqual(["sprite", "sprite", "mesh", "mesh"]);
  });

  it("crops scaled glow stamps to an axis-aligned opening via sub-frame sprite without a stencil mask (A3)", () => {
    vi.stubGlobal("document", {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          save: vi.fn(),
          restore: vi.fn(),
          scale: vi.fn(),
          translate: vi.fn(),
          beginPath: vi.fn(),
          roundRect: vi.fn(),
          moveTo: vi.fn(),
          lineTo: vi.fn(),
          closePath: vi.fn(),
          fill: vi.fn(),
          stroke: vi.fn(),
          getImageData: (_x: number, _y: number, w: number, h: number) => ({
            data: new Uint8ClampedArray(w * h * 4),
          }),
          fillStyle: "",
          strokeStyle: "",
          lineWidth: 1,
          globalAlpha: 1,
          globalCompositeOperation: "source-over",
          shadowColor: "",
          shadowBlur: 0,
          shadowOffsetX: 0,
          shadowOffsetY: 0,
        }),
      }),
    });

    const layer = new BoxLayer(() => {});
    const opening = { x: 20, y: 10, width: 200, height: 150 };
    // Stamp centered near top edge of opening with scaleX=scaleY=1.2 overflows top by 30px before clipping.
    layer.draw([
      {
        shape: "stamp",
        key: "glow:100x100:#ffd34d:0.42",
        bounds: { x: -50, y: -50, width: 100, height: 100 },
        x: 60,
        y: 40,
        scaleX: 1.2,
        scaleY: 1.2,
        opacity: 0.8,
        clip: opening,
        shapes: [],
      },
    ]);

    expect(layer.container.mask ?? null).toBeNull();
    const sprites = layer.container.children.filter(
      (c): c is Sprite => c instanceof Sprite,
    );
    expect(sprites).toHaveLength(1);
    const sprite = sprites[0]!;
    expect(sprite.visible).toBe(true);
    // Unclipped box is [0, -20]..[120, 100]; clipped to [20, 10]..[220, 160] => [20, 10]..[120, 100].
    expect(sprite.position.x).toBeCloseTo(20, 3);
    expect(sprite.position.y).toBeCloseTo(10, 3);
    expect(sprite.width).toBeCloseTo(100, 2);
    expect(sprite.height).toBeCloseTo(90, 2);

    const source = sprite.texture.source;
    layer.destroy();
    expect(source.destroyed).toBe(true);
  });
});
