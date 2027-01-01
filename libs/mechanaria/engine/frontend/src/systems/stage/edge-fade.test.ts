import { Container, Rectangle, Sprite, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import { createEdgeCut, edgeOpacity } from "./edge-fade.ts";

/** A picture 100 high with its top at `y`, cut at a zone 20 deep inside 0 to 300. */
function cut(y: number) {
  const parent = new Container();
  const frame = new Rectangle(0, 0, 10, 100);
  const sprite = new Sprite(
    new Texture({ source: Texture.WHITE.source, frame }),
  );
  sprite.y = y;
  parent.addChild(sprite);
  createEdgeCut(sprite, 10).cut(0, 300, 20);
  const parts = parent.children
    .filter((one) => one !== sprite && one.visible)
    .map((one) => ({
      from: one.y,
      to: one.y + (one as Sprite).texture.frame.height,
      alpha: one.alpha,
    }))
    .sort((a, b) => a.from - b.from);
  return { sprite, parts };
}

describe("the soft edge of a reel", () => {
  it("leaves a picture clear of both zones as it is", () => {
    const { sprite, parts } = cut(100);
    expect(sprite.visible).toBe(true);
    expect(parts).toEqual([]);
  });

  for (const [name, y, from, to] of [
    ["top", -30, 0, 70],
    ["bottom", 230, 230, 300],
  ] as const) {
    it(`fades to nothing at the ${name} edge, in strips without a gap`, () => {
      const { sprite, parts } = cut(y);
      expect(sprite.visible).toBe(false);
      expect(parts[0]!.from).toBeCloseTo(from);
      expect(parts.at(-1)!.to).toBeCloseTo(to);
      for (const [i, part] of parts.slice(1).entries()) {
        expect(part.from).toBeCloseTo(parts[i]!.to);
      }
      const atEdge = name === "top" ? parts[0]! : parts.at(-1)!;
      expect(atEdge.alpha).toBeLessThan(0.01);
      expect(Math.max(...parts.map(({ alpha }) => alpha))).toBe(1);
    });
  }

  it("draws nothing of a picture outside the opening", () => {
    const { sprite, parts } = cut(-120);
    expect(sprite.visible).toBe(false);
    expect(parts).toEqual([]);
  });

  it("eases from nothing to whole", () => {
    expect([0, 0.5, 1, 2].map(edgeOpacity)).toEqual([0, 0.5, 1, 1]);
    expect(edgeOpacity(0.1)).toBeLessThan(0.05);
    expect(edgeOpacity(0.9)).toBeGreaterThan(0.95);
  });
});
