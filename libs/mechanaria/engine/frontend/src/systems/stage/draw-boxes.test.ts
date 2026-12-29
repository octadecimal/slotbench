import { Sprite } from "pixi.js";
import { afterEach, describe, expect, it, vi } from "vitest";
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
          },
        ],
      },
    ]);

    // Point 12: gradient rectangle with openings traces the opening and fills evenodd.
    expect(roundRects).toHaveLength(2);
    expect(fills).toEqual(["evenodd"]);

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
});
