import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import {
  Container,
  Sprite,
  Texture,
  TextureSource,
  type Matrix,
} from "pixi.js";
import { describe, expect, it } from "vitest";
import { readScene } from "../../scene/index.ts";
import { buildScene } from "./build-scene.ts";

function table(source: unknown = wholeGame) {
  const scene = readScene(source);
  const textures = new Map<string, Texture>();
  const layouts = [
    scene,
    scene.portrait!,
    ...[...scene.looks!.values()].flatMap(({ landscape, portrait }) => [
      landscape,
      portrait!,
    ]),
  ];
  for (const layout of layouts) {
    for (const { imageId } of layout.elementSprites.values()) {
      textures.set(
        imageId,
        textures.get(imageId) ?? new Texture({ label: imageId }),
      );
    }
    for (const { symbol, shadow } of layout.symbols.values()) {
      for (const id of [symbol.id, ...(shadow ? [shadow.id] : [])]) {
        // A symbol's picture has a size, so that part of it can be drawn.
        const source = new TextureSource({ width: 100, height: 100 });
        textures.set(
          id,
          textures.get(id) ?? new Texture({ label: id, source }),
        );
      }
    }
  }
  const built = buildScene(scene, textures, () => {});
  const area = built.elements.get("reels")!;
  const reel = area.reel(1);
  const sprites = (node: Container): Sprite[] => [
    ...(node instanceof Sprite ? [node] : []),
    ...node.children.flatMap(sprites),
  ];
  return { built, area, reel, sprites };
}

/** Where a fit of the picture's rest box into the reel puts its art. */
function fitted(
  reel: { x: number; y: number; width: number; height: number },
  rest: { x: number; y: number; width: number; height: number },
  art: { readonly localTransform: Matrix },
  down = 0,
) {
  const scale = Math.min(reel.width / rest.width, reel.height / rest.height);
  const { a, b, c, d, tx, ty } = art.localTransform;
  return [
    a * scale,
    b * scale,
    c * scale,
    d * scale,
    reel.x + reel.width / 2 + (tx - rest.x - rest.width / 2) * scale,
    reel.y + reel.height / 2 + (ty - rest.y - rest.height / 2) * scale + down,
  ].map((value) => Math.round(value * 1000) / 1000);
}

const matrix = (sprite: Sprite) => {
  sprite.updateLocalTransform();
  const { a, b, c, d, tx, ty } = sprite.localTransform;
  return [a, b, c, d, tx, ty].map((value) => Math.round(value * 1000) / 1000);
};

const standing = { rise: 1, opacity: 1, beneath: 1, rolled: 0 };

describe("the tall picture of a reel", () => {
  const made = (source?: unknown) => {
    const it = table(source);
    const picture = it.built.elements.get("host")!;
    const under = it.built.elements.get("spin")!;
    const before = new Set(it.sprites(it.reel.container));
    const node = it.reel.attachTall(picture, under);
    const added = it
      .sprites(it.reel.container)
      .filter((sprite) => !before.has(sprite));
    /** The art of an element, as it lies in that element. */
    const art = (element: string) => {
      const { container } = it.built.elements.get(element)!;
      const sprite = it.sprites(
        it.built.elements.get(`${element}-art`)!.container,
      )[0]!;
      sprite.updateLocalTransform();
      let localTransform = sprite.localTransform.clone();
      for (let node = sprite.parent!; node !== container; node = node.parent!) {
        node.updateLocalTransform();
        localTransform = node.localTransform.clone().append(localTransform);
      }
      return { texture: sprite.texture, localTransform };
    };
    return { ...it, picture, under, node, added, art };
  };

  it("lies over the reel's symbols, and the picture beneath under them", () => {
    const { reel, added, node } = made();
    expect(added).toHaveLength(2);
    const symbol = reel.attachSymbol({ x: 0, y: 0 }, 0);
    symbol.show("sym.dot");
    const inOrder = reel.container.children;
    expect(inOrder.indexOf(added[0]!)).toBe(0);
    expect(inOrder.indexOf(added[1]!)).toBe(inOrder.length - 1);
    expect(added.map(({ visible }) => visible)).toEqual([false, false]);
    node.show(standing);
    expect(added.map(({ visible }) => visible)).toEqual([true, true]);
  });

  it("fits the reel and keeps its proportions, in both layouts", () => {
    const { built, reel, added, node, picture, under, art } = made();
    node.show(standing);
    const [beneath, tall] = added;
    for (const portrait of [false, true]) {
      built.turn(portrait);
      built.layoutChanged();
      expect(tall!.texture).toBe(art("host").texture);
      expect(matrix(tall!)).toEqual(
        fitted(reel.rest, picture.rest, art("host")),
      );
      expect(matrix(beneath!)).toEqual(
        fitted(reel.rest, under.rest, art("spin")),
      );
    }
  });

  it("rises from below its rows, and rolls on by rows, while the other stays", () => {
    const { area, reel, added, node, picture, under, art } = made();
    const [beneath, tall] = added;
    node.show({ ...standing, rise: 0.25, opacity: 0.5, beneath: 0.75 });
    expect(matrix(tall!)).toEqual(
      fitted(reel.rest, picture.rest, art("host"), reel.rest.height * 0.75),
    );
    expect(matrix(beneath!)).toEqual(
      fitted(reel.rest, under.rest, art("spin")),
    );
    expect([tall!.alpha, beneath!.alpha]).toEqual([0.5, 0.75]);
    const cell = reel.rest.height / area.grid.rows;
    node.show({ ...standing, rolled: 1 });
    expect(matrix(tall!)).toEqual(
      fitted(reel.rest, picture.rest, art("host"), cell),
    );
    expect(matrix(beneath!)).toEqual(
      fitted(reel.rest, under.rest, art("spin"), cell),
    );
  });

  it("uses the taller portrait picture and preserves its opening progress on rotation", () => {
    const source = structuredClone(wholeGame);
    const host = source.variants.find(({ id }) => id === "host-1")!;
    const size = { width: 50, height: 135 };
    const { built, reel, added, node, picture, art } = made({
      ...source,
      grid: { ...source.grid, maskId: undefined },
      variants: [
        ...source.variants,
        {
          ...host,
          id: "host-portrait",
          sourceId: "host-portrait-source",
          crop: {
            source: size,
            region: { x: 0, y: 0, ...size },
            output: size,
          },
        },
      ],
      layouts: {
        ...source.layouts,
        portrait: {
          ...source.layouts.portrait,
          rowScale: 1.25,
          pictures: {
            ...source.layouts.portrait.pictures,
            host: "host-portrait",
          },
        },
      },
    });
    const tall = added[1]!;
    node.show({ ...standing, rise: 0.4, opacity: 0.75 });
    const landscapeTexture = tall.texture;
    built.turn(true);
    built.layoutChanged();
    expect(reel.rest.height).toBeCloseTo(135);
    expect(tall.texture).toBe(art("host").texture);
    expect(tall.texture).not.toBe(landscapeTexture);
    expect(tall.alpha).toBe(0.75);
    expect(matrix(tall)).toEqual(
      fitted(reel.rest, picture.rest, art("host"), reel.rest.height * 0.6),
    );
    built.dispose();
  });

  it("dims a reel that did not win as a whole, at its size, and not what lies beneath", () => {
    const { area, added, node } = made();
    const [beneath, tall] = added;
    node.show(standing);
    const full = [beneath!.tint, tall!.tint];
    const size = matrix(tall!);
    const win = (reel: number) =>
      area.setSymbolWin({
        sheetOpacity: 0,
        nonWinnerScale: 0.95,
        othersBrightness: 0.5,
        winners: [{ reel, row: 0, brightness: 1, glowOpacity: 0 }],
      });
    win(0);
    expect(tall!.tint).toBeLessThan(full[1]!);
    expect(beneath!.tint).toBe(full[0]);
    expect(matrix(tall!)).toEqual(size);
    // The same reel as a winner stays as bright as it is.
    win(1);
    expect(tall!.tint).toBe(full[1]);
    expect(matrix(tall!)).toEqual(size);
    win(0);
    area.setSymbolWin(undefined);
    expect(tall!.tint).toBe(full[1]);
  });

  it("tells which reels it stands on", () => {
    const { area, node } = made();
    expect(area.openReels()).toEqual([]);
    node.show(standing);
    expect(area.openReels()).toEqual([1]);
    node.show(undefined);
    expect(area.openReels()).toEqual([]);
  });

  it("fades the symbol of one row, and leaves the others", () => {
    const { reel, sprites } = table();
    const shown = [0, 1].map((row) => {
      const before = new Set(sprites(reel.container));
      reel.attachSymbol({ x: 0, y: row * 10 }, row).show("sym.dot");
      return sprites(reel.container).filter(
        (sprite) => !before.has(sprite) && sprite.visible,
      );
    });
    reel.fadeSlot(0, 0.25);
    expect(shown[0]!.map(({ alpha }) => alpha)).toEqual(
      shown[0]!.map(() => 0.25),
    );
    expect(shown[1]!.map(({ alpha }) => alpha)).toEqual(shown[1]!.map(() => 1));
    reel.fadeSlot(0, 0);
    expect(shown[0]!.some(({ visible }) => visible)).toBe(false);
    reel.fadeSlot(0, 1);
    expect(
      shown[0]!.every(({ visible, alpha }) => visible && alpha === 1),
    ).toBe(true);
  });
});

describe("a win through an open reel, in the style that lights the winners", () => {
  const winner = (row: number, brightness: number) => ({
    reel: 1,
    row,
    brightness,
    glowOpacity: 0.5,
  });
  const won = () => {
    const it = table();
    const symbols = [0, 1, 2].map((row) =>
      it.reel.attachSymbol({ x: 0, y: row * 10 }, row),
    );
    for (const symbol of symbols) symbol.show("sym.dot");
    const before = new Set(it.sprites(it.reel.container));
    const node = it.reel.attachTall(
      it.built.elements.get("host")!,
      it.built.elements.get("spin"),
    );
    // The parts for a waterline have no picture of their own.
    const [beneath, tall] = it
      .sprites(it.reel.container)
      .filter((sprite) => !before.has(sprite) && sprite.texture.label);
    node.show(standing);
    /** Sprites that a win drew again, above the dark sheet. */
    const copies = () =>
      it
        .sprites(it.built.container)
        .filter(
          (sprite) =>
            sprite.visible &&
            sprite.texture.label === "sym-dot-1" &&
            sprite.parent !== null &&
            !it.sprites(it.reel.container).includes(sprite),
        );
    const win = (winners: ReturnType<typeof winner>[]) =>
      it.area.setSymbolWin({
        sheetOpacity: 0.5,
        nonWinnerScale: 0.95,
        winners,
      });
    return { ...it, node, tall: tall!, beneath: beneath!, copies, win };
  };

  it("lifts the whole picture over the sheet, as bright as its brightest winner", () => {
    const { tall, beneath, win, copies, area } = won();
    const plain = tall.tint;
    win([winner(0, 0.6), winner(2, 0.8)]);
    expect(tall.parentRenderLayer).toBeTruthy();
    expect(tall.tint).toBe(0xcccccc);
    expect(beneath.parentRenderLayer).toBeNull();
    expect(beneath.tint).toBe(plain);
    expect(copies()).toEqual([]);
    area.setSymbolWin(undefined);
    expect(tall.parentRenderLayer).toBeNull();
    expect(tall.tint).toBe(plain);
  });

  it("leaves it under the sheet when none of its cells wins", () => {
    const { tall, win } = won();
    const plain = tall.tint;
    win([{ ...winner(0, 1), reel: 0 }]);
    expect(tall.parentRenderLayer).toBeNull();
    expect(tall.tint).toBe(plain);
  });

  it("keeps it lifted while it is painted again, and lets go when it leaves", () => {
    const { tall, win, node } = won();
    win([winner(0, 0.6)]);
    node.show({ ...standing, rolled: 1 });
    expect(tall.parentRenderLayer).toBeTruthy();
    expect(tall.tint).toBe(0x999999);
    node.show(undefined);
    win([winner(0, 0.6)]);
    expect(tall.parentRenderLayer).toBeNull();
  });
});

describe("a symbol that sinks behind a waterline", () => {
  const shown = () => {
    const it = table();
    // Only a reel with a tall picture has symbols that sink.
    it.reel.attachTall(it.built.elements.get("host")!);
    const before = new Set(it.sprites(it.reel.container));
    it.reel.attachSymbol({ x: 0, y: 100 }, 1).show("sym.dot");
    const added = () =>
      it
        .sprites(it.reel.container)
        .filter((sprite) => !before.has(sprite) && sprite.visible);
    return { ...it, added };
  };
  const cell = (it: ReturnType<typeof shown>) =>
    it.reel.rest.height / it.area.grid.rows;

  it("moves down by parts of a cell, and comes back", () => {
    const it = shown();
    const y = () => matrix(it.added()[0]!)[5]!;
    const rest = y();
    it.reel.fadeSlot(1, 0.5, { down: 0.5 });
    expect(y()).toBeCloseTo(rest + cell(it) / 2, 2);
    it.reel.fadeSlot(1, 1);
    expect(y()).toBeCloseTo(rest, 2);
  });

  it("is drawn down to the line, and softer just above it", () => {
    const it = shown();
    const whole = it.added().length;
    // Half a cell above the bottom of its cell is its centre.
    it.reel.fadeSlot(1, 1, {
      down: 0,
      waterline: { height: 0.5, ramp: 1 },
    });
    const parts = it.added();
    expect(parts.length).toBeGreaterThan(whole);
    for (const part of parts) {
      const bottom = part.getBounds().maxY;
      expect(bottom).toBeLessThanOrEqual(
        it.reel.container.toGlobal({ x: 0, y: 100 }).y + 0.001,
      );
    }
    const alphas = parts.map(({ alpha }) => alpha);
    expect(Math.min(...alphas)).toBeLessThan(0.2);
    expect(Math.max(...alphas)).toBe(1);
    it.reel.fadeSlot(1, 1);
    expect(it.added()).toHaveLength(whole);
  });

  it("follows a line that stands higher, though nothing else changed", () => {
    const it = shown();
    const behind = (height: number) => {
      it.reel.fadeSlot(1, 0.9, { down: 0, waterline: { height, ramp: 1 } });
      return Math.max(...it.added().map((part) => part.getBounds().maxY));
    };
    const low = behind(0.2);
    expect(behind(0.5)).toBeLessThan(low);
  });

  it("makes no source of its own for the parts it draws behind the line", () => {
    const it = shown();
    const strips = it
      .sprites(it.reel.container)
      .filter((sprite) => !sprite.visible && sprite.texture.dynamic);
    expect(strips.length).toBeGreaterThan(0);
    for (const { texture } of strips) {
      expect(texture.source).toBe(Texture.EMPTY.source);
    }
  });

  it("is whole while the line has not risen", () => {
    const it = shown();
    const [symbol] = it.added();
    const texture = symbol!.texture;
    it.reel.fadeSlot(1, 0.9, {
      down: 0,
      waterline: { height: 0.2, ramp: 0 },
    });
    expect(it.added()).toHaveLength(1);
    expect(symbol!.texture).toBe(texture);
  });
});
