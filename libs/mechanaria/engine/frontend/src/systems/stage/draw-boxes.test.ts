import { Graphics, Mesh, Sprite } from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { roundedRectPerimeter } from "../../../../core/src/systems/frontend/stage/contract.ts";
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
    // Light mesh spans ~13% of the perimeter and uses premultiplied normal blending.
    expect(meshes[1]!.blendMode).toBe("normal");
    expect(meshes[1]!.geometry.positions.length).toBeLessThan(120);
  });
});
