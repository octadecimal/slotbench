import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import {
  elementFinder,
  runStage,
} from "mechanaria-engine-core/systems/frontend/stage";
import { Container, Graphics, RenderLayer, Sprite, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import { readScene } from "../../scene/index.ts";
import { createClock } from "../clock/index.ts";
import { buildScene } from "./build-scene.ts";
import { scaleHexTint } from "./drawn-part.ts";

const place = (x: number, y: number, more: object = {}) => ({
  position: { x, y },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
  ...more,
});

const variant = (id: string, width: number, height: number, more = {}) => ({
  id,
  assetId: id,
  sourceId: `${id}-source`,
  crop: {
    source: { width, height },
    region: { x: 0, y: 0, width, height },
    output: { width, height },
  },
  pivot: { x: 0, y: 0 },
  ...more,
});

function sampleDocument(maskId?: string) {
  return {
    projectId: "game",
    sceneId: "table",
    state: "built",
    schemaVersion: 1,
    revisionId: "r1",
    hierarchy: {
      roots: ["hud", "frame", "reels", "back"],
      elements: [
        { id: "hud", name: "hud", kind: "group", children: ["button"] },
        {
          id: "button",
          name: "button",
          kind: "prop",
          assetId: "button",
          variantId: "button-1",
          children: ["button-art", "button-glow", "button-shadow"],
        },
        { id: "button-art", name: "artwork", kind: "artwork" },
        { id: "button-glow", name: "glow", kind: "glow", tint: "#ff0000" },
        {
          id: "button-shadow",
          name: "shadow",
          kind: "shadow",
          tint: "#000000",
        },
        {
          id: "frame",
          name: "frame",
          kind: "frame",
          assetId: "frame",
          variantId: "frame-1",
        },
        { id: "reels", name: "cells", kind: "reels" },
        {
          id: "back",
          name: "back",
          kind: "background",
          assetId: "back",
          variantId: "back-1",
        },
      ],
    },
    layouts: {
      landscape: {
        size: { width: 400, height: 200 },
        safeArea: { x: 20, y: 10, width: 360, height: 180 },
        placements: {
          hud: place(10, 20),
          button: place(5, 5),
          "button-art": place(0, 0),
          "button-glow": place(0, 0),
          "button-shadow": place(0, 2, { visible: false }),
          frame: place(0, 0),
          reels: place(0, 0),
          back: place(-20, -10),
        },
      },
    },
    grid: {
      opening: { x: 50, y: 20, width: 90, height: 60 },
      columns: 3,
      rows: 2,
      symbols: ["sun", "moon", "star", "sun", "moon", "star"],
      ...(maskId !== undefined && { maskId }),
    },
    variants: [
      {
        ...variant("button-1", 40, 40, {
          assetId: "button",
          effects: { glow: "button-g", shadow: "button-s" },
        }),
      },
      variant("frame-1", 360, 180, { assetId: "frame" }),
      variant("back-1", 400, 200, { assetId: "back" }),
    ],
  };
}

function makeTextures(ids: readonly string[]) {
  return new Map(ids.map((id) => [id, new Texture({ label: id })]));
}

function sceneTextures(scene: ReturnType<typeof readScene>) {
  const layouts = [
    scene,
    scene.portrait,
    ...[...(scene.looks?.values() ?? [])].flatMap(({ landscape, portrait }) => [
      landscape,
      portrait,
    ]),
  ];
  return makeTextures([
    ...new Set([
      ...layouts.flatMap((layout) =>
        layout
          ? [
              ...[...layout.elementSprites.values()].map(
                ({ imageId }) => imageId,
              ),
              ...[...layout.symbols.values()].flatMap(({ symbol, shadow }) => [
                symbol.id,
                ...(shadow ? [shadow.id] : []),
              ]),
            ]
          : [],
      ),
    ]),
  ]);
}

describe("buildScene", () => {
  it.each(["landscape", "portrait"] as const)(
    "places the scaled scene's resting symbol as the shared drawing does in %s",
    (name) => {
      const source = structuredClone(wholeGame);
      const grid = { ...source.grid, maskId: undefined };
      const scene = readScene({
        ...source,
        grid,
        layouts: {
          ...source.layouts,
          portrait: { ...source.layouts.portrait, rowScale: 1.25 },
        },
      });
      const layout = name === "portrait" ? scene.portrait! : scene;
      const textures = sceneTextures(scene);
      const table = buildScene(
        scene,
        textures,
        () => {},
        undefined,
        name === "portrait",
        scene.id,
        undefined,
        undefined,
        undefined,
        undefined,
        (specs) =>
          new Map(
            [...specs].map(({ imageId, width, height, smearRadius }) => {
              const id = `${imageId}:${width}x${height}:${smearRadius}`;
              return [
                id,
                {
                  texture: new Texture({ label: id }),
                  offsetX: -width / 2,
                  offsetY: -height / 2,
                  width,
                  height,
                },
              ];
            }),
          ),
      );
      const area = table.elements.get("reels")!;
      const row = grid.rows - 1;
      const cell = area.grid.cells[0]![row]!;
      const expected = layout.reelSprites.filter(
        (sprite) => sprite.kind === "reels",
      )[row * grid.columns]!;
      const sharedCell = layout.cells[row * grid.columns]!;
      expect(cell.height).toBeCloseTo(sharedCell.size.height);
      const reel = area.reel(0);
      expect(reel.rest.height).toBeCloseTo(sharedCell.size.height * grid.rows);
      const id = grid.symbols[row * grid.columns]!;
      reel
        .attachSymbol(
          { x: cell.x + cell.width / 2, y: cell.y + cell.height / 2 },
          row,
        )
        .show(id);
      const descendants = (node: Container): Container[] => [
        node,
        ...node.children.flatMap(descendants),
      ];
      const sprite = descendants(table.container).find(
        (node) =>
          node instanceof Sprite &&
          node.visible &&
          node.texture === textures.get(expected.imageId),
      )!;
      const topLeft = sprite.toGlobal({ x: 0, y: 0 });
      const bottomRight = sprite.toGlobal({
        x: expected.size.width,
        y: expected.size.height,
      });
      expect(topLeft.x).toBeCloseTo(expected.transform.tx);
      expect(topLeft.y).toBeCloseTo(expected.transform.ty);
      expect(bottomRight.x).toBeCloseTo(
        expected.transform.tx +
          expected.transform.a * expected.size.width +
          expected.transform.c * expected.size.height,
      );
      expect(bottomRight.y).toBeCloseTo(
        expected.transform.ty +
          expected.transform.b * expected.size.width +
          expected.transform.d * expected.size.height,
      );
      const other = name === "landscape" ? scene.portrait! : scene;
      const otherSprite = other.reelSprites.filter(
        (item) => item.kind === "reels",
      )[row * grid.columns]!;
      const rowHeight = cell.height;
      reel.prepareBlur?.();
      const firstBlur = table.symbolLook(id)!.blur!.texture;
      reel.roll(rowHeight * 0.625, { distance: 3.625, blur: 0.7 });
      table.turn(name === "landscape");
      const otherHeight = area.grid.cells[0]![row]!.height;
      expect(reel.pose.y).toBeCloseTo(otherHeight * 0.625);
      const turnedBlur = table.symbolLook(id)!.blur!.texture;
      expect(turnedBlur).not.toBe(firstBlur);
      expect(
        descendants(reel.container).some(
          (node) =>
            node instanceof Sprite &&
            node.visible &&
            node.texture === turnedBlur,
        ),
      ).toBe(true);
      reel.roll(0, { distance: 3, settled: true });
      const turned = sprite.toGlobal({ x: 0, y: 0 });
      expect(turned.x).toBeCloseTo(otherSprite.transform.tx);
      expect(turned.y).toBeCloseTo(otherSprite.transform.ty);
      table.dispose();
    },
  );

  it("reuses the reel's Pixi nodes and prepared textures across strip frames", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const table = buildScene(scene, textures, () => {}, new Texture());
    const reel = table.elements.get("reels")!.reel(0);
    const symbol = reel.attachSymbol({ x: 110, y: 72 });
    const descendants = (node: Container): Container[] => [
      node,
      ...node.children.flatMap(descendants),
    ];
    const before = descendants(table.container);
    const ids = [...scene.symbols.keys()];
    const slots = before.filter(
      (node): node is Sprite => node instanceof Sprite && !node.visible,
    );
    const prepared = new Set(textures.values());
    const seen = new Set<Texture>();
    reel.onRoll((frame) =>
      symbol.show(
        frame === undefined || frame === "move"
          ? undefined
          : ids[Math.floor(frame.distance) % ids.length],
      ),
    );
    for (let frame = 0; frame < 24; frame++) {
      reel.roll((frame % 2) * 40, { distance: frame / 2 });
      const nodes = descendants(table.container);
      expect(nodes.map(({ uid }) => uid)).toEqual(before.map(({ uid }) => uid));
      for (const node of slots)
        if (node.visible) {
          expect(prepared.has(node.texture)).toBe(true);
          seen.add(node.texture);
        }
    }
    expect(seen).toContain(textures.get("sym-dot-1"));
    expect(seen.size).toBeGreaterThan(2);
  });

  it("reuses every node and texture over repeated look changes and a turn", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const table = buildScene(scene, textures, () => {}, new Texture());
    const host = table.elements.get("host")!;
    const reel = table.elements.get("reels")!.reel(0);
    const symbol = reel.attachSymbol({ x: 110, y: 72 });
    symbol.show("sym.dot");
    host.move(13, -5);
    reel.move(0, 30);
    const nodes = (parent: Container): Container[] => [
      parent,
      ...parent.children.flatMap(nodes),
    ];
    const all = nodes(table.container);
    const shown = all.filter((node) => node instanceof Sprite);
    const dot = shown.find((sprite) => sprite.texture.label === "sym-dot-1");
    expect(dot).toBeDefined();
    table.setLook("bonus");
    expect(dot?.texture).toBe(textures.get("sym-dot-bonus-1"));
    const first = shown.map((sprite) => sprite.texture);
    for (let i = 0; i < 49; i++) {
      table.setLook(undefined);
      table.setLook("bonus");
    }
    expect(nodes(table.container).map(({ uid }) => uid)).toEqual(
      all.map(({ uid }) => uid),
    );
    expect(
      shown.every((sprite, index) => sprite.texture === first[index]),
    ).toBe(true);
    table.turn(true);
    table.layoutChanged();
    expect(
      shown.some(
        (sprite) => sprite.texture === textures.get("host-shadow-port-bonus-1"),
      ),
    ).toBe(true);
    expect(host.pose).toMatchObject({ x: 13, y: -5 });
    expect(reel.pose.y).toBe(30);
    symbol.remove();
    table.setLook(undefined);
    expect(dot?.destroyed).toBe(true);
  });
  it("turns the same parts during a move and fade, with layout visibility after a snap", async () => {
    const source = structuredClone(wholeGame);
    source.layouts.portrait.placements.spin.visible = false;
    const scene = readScene(source);
    const textures = sceneTextures(scene);
    const mask = new Texture({ label: "reel-mask" });
    const table = buildScene(scene, textures, () => {}, mask);
    const clock = createStandInClock();
    const stage = runStage({
      element: elementFinder(new Map([[scene.id, table.elements]])),
      clock: clock.system,
      scenes: [scene.id],
      onStage: [scene.id],
      arrange() {},
    });
    const reference = { scene: scene.id, element: "spin" };
    const part = stage.system.element(reference);
    const reel = table.elements.get("reels")!.reel(0);
    const reelRest = reel.rest;
    const seen: boolean[] = [];
    const leave = reel.onLayout(() => seen.push(part.visibleAtRest));
    const turn = (portrait: boolean) => {
      table.turn(portrait);
      table.layoutChanged();
    };
    const picture = (id: string) =>
      table.elements
        .get(id)
        ?.container.children.find((child) => child instanceof Sprite);
    const background = picture("bg");
    const reelMask = picture("reels");
    expect(reelMask?.texture).toBe(mask);
    expect(background?.texture.label).toBe("bg-land-1");
    expect(part.pose.visible).toBe(true);
    turn(true);
    expect(part.pose.visible).toBe(false);
    expect(part.visibleAtRest).toBe(false);
    expect(picture("bg")).toBe(background);
    expect(background?.texture.label).toBe("bg-port-1");
    expect(picture("reels")).toBe(reelMask);
    expect(table.elements.get("reels")!.reel(0)).toBe(reel);
    expect(reel.rest).toBe(reelRest);
    expect(seen).toEqual([false]);
    leave();

    await stage.running.call("hide", { element: reference });
    turn(false);
    expect(part.pose.visible).toBe(false);
    await stage.running.call("show", { element: reference });
    const heard: string[] = [];
    stage.running.listen((event) => heard.push(event));
    const moved = stage.running.call("move", {
      element: reference,
      x: 20,
      y: -10,
      ms: 160,
    });
    const faded = stage.running.call("fade", {
      element: reference,
      to: 0.5,
      ms: 160,
    });
    clock.advance(80);
    turn(true);
    expect(part.pose).toEqual({ x: 10, y: -5, opacity: 0.75, visible: true });
    expect(heard).toEqual([]);
    clock.advance(80);
    await Promise.all([moved, faded]);
    expect(part.pose).toEqual({ x: 20, y: -10, opacity: 0.5, visible: true });
    expect(heard).toEqual(["moved", "faded"]);
    stage.running.snap();
    expect(part.pose.visible).toBe(false);
    turn(false);
    expect(part.pose.visible).toBe(true);
    part.show(false);
    stage.running.snap();
    turn(true);
    turn(false);
    expect(part.pose.visible).toBe(false);
    await stage.running.call("show", { element: reference });
    part.show(false);
    stage.running.snap();
    expect(part.pose.visible).toBe(false);
  });

  it("tells every part of a turn after all have their new rest and grid, until it leaves", () => {
    const scene = readScene(wholeGame);
    const table = buildScene(scene, sceneTextures(scene), () => {});
    const parts = [...table.elements];
    const now = () =>
      JSON.stringify(parts.map(([, { rest, grid }]) => [rest, grid]));
    const before = now();
    const heard: string[] = [];
    for (const [, part] of parts) {
      let leave = () => {};
      const listener = () => {
        heard.push(now());
        // It joins again at once, and still hears one turn once.
        leave();
        leave = part.onLayout(listener);
      };
      leave = part.onLayout(listener);
      const text = part.attachText({ size: 10, color: "#ffffff" });
      text.remove();
    }
    const opening = () => {
      const { x, y, width, height } = table.elements.get("logo")!.grid.opening;
      return [x, y, width, height].map((one) => Number(one.toFixed(6)));
    };
    // The opening at 64, 34, seen from the logo at 139, 14 of the safe area at 20, 10.
    expect(opening()).toEqual([-95, 10, 150, 108]);
    expect(table.turn(true)).toBe(true);
    expect(heard).toEqual([]);
    table.layoutChanged();
    expect(heard).toEqual(parts.map(() => now()));
    expect(now()).not.toBe(before);
    // The reels go to -27.1, 54 at 0.9 of their size, and the logo to 80, 24. So 44, 24
    // on the reels is at 12.5, 75.6.
    expect(opening()).toEqual([-67.5, 51.6, 135, 97.2]);
    expect(table.turn(true)).toBe(false);
  });

  it.each(["landscape", "portrait"] as const)(
    "draws the %s overlay and separate effects in tree order, with unexpanded rest boxes",
    (layout) => {
      const base = readScene(wholeGame);
      const hostShadow =
        layout === "landscape" ? "host-shadow-land-1" : "host-shadow-port-1";
      const textures = sceneTextures(base);
      const { elements } = buildScene(
        base,
        textures,
        () => {},
        undefined,
        layout === "portrait",
      );
      const element = (id: string) => {
        const found = elements.get(id);
        if (!found) throw new Error(`No element "${id}".`);
        return found;
      };
      const childrenOf = (id: string) =>
        [...elements]
          .filter(
            ([, child]) => child.container.parent === element(id).container,
          )
          .map(([id]) => id);
      expect(childrenOf("logo")).toEqual(["logo-art"]);
      expect(childrenOf("host")).toEqual(["host-art", "host-shadow"]);
      expect(element("host").rest).toEqual({
        x: -22,
        y: -68,
        width: 44,
        height: 72,
      });
      expect(element("spin").rest).toEqual(element("spin-art").rest);
      const frame = element("frame").rest;
      expect(frame.x).toBeCloseTo(-83);
      expect(frame.y).toBeCloseTo(-62);
      expect(frame.width).toBeCloseTo(166);
      expect(frame.height).toBeCloseTo(124);
      const picture = (id: string) =>
        element(id).container.children.find((child) => child instanceof Sprite)
          ?.texture.label;
      expect(picture("host-shadow")).toBe(hostShadow);
      expect(picture("frame-shadow")).toBe("frame-shadow-1");
      expect(picture("overlay")).toBe("overlay-1");
      const group = element("reels-group").container;
      expect(group.children.slice(0, 4)).toEqual(
        ["frame-shadow", "reels", "overlay", "frame"].map(
          (id) => element(id).container,
        ),
      );
      // The frame names its shadow through castBy, but the shadow moves with the group.
      element("frame").move(50, 30);
      expect(element("frame-shadow").container.position.x).toBeCloseTo(123);
      expect(element("frame-shadow").container.position.y).toBeCloseTo(82);
    },
  );

  it("draws visible images and reels in the exact painter order of scene.sprites", () => {
    const scene = readScene(sampleDocument());
    const textures = makeTextures([
      "back-1",
      "frame-1",
      "button-1",
      "button-g",
      "button-s",
    ]);
    const built = buildScene(scene, textures, () => {});
    const elementByContainer = new Map(
      [...built.elements].map(([id, drawn]) => [drawn.container, id]),
    );

    const drawnOrder: string[] = [];
    const walk = (node: Container, owner?: string) => {
      if (!node.visible) return;
      const id = elementByContainer.get(node) ?? owner;
      if (node instanceof Sprite) {
        drawnOrder.push(`${id}:${node.texture.label}`);
        return;
      }
      if (id === "reels" && node === built.elements.get("reels")?.container) {
        drawnOrder.push("reels");
        return;
      }
      for (const child of node.children) {
        if (child instanceof Container) walk(child, id);
      }
    };
    walk(built.container);

    // Collapse consecutive reel cell sprites from `drawScene` into the single reels layer.
    const expectedOrder: string[] = [];
    for (const sprite of scene.sprites) {
      if (sprite.kind === "reels") {
        if (expectedOrder.at(-1) !== "reels") expectedOrder.push("reels");
      } else {
        expectedOrder.push(`${sprite.elementId}:${sprite.imageId}`);
      }
    }

    expect(drawnOrder).toEqual(expectedOrder);
    expect(drawnOrder).toEqual([
      "back:back-1",
      "reels",
      "frame:frame-1",
      "button-glow:button-g",
      "button-art:button-1",
    ]);
  });

  it("uses a Sprite mask when a reel coverage texture is given and a Graphics rectangle otherwise", () => {
    const textures = makeTextures([
      "back-1",
      "frame-1",
      "button-1",
      "button-g",
      "button-s",
    ]);
    const unmasked = buildScene(
      readScene(sampleDocument()),
      textures,
      () => {},
    );
    const unmaskedReels = unmasked.elements.get("reels")?.container;
    const unmaskedStrips = unmaskedReels?.children.find(
      (child) => child instanceof Container && child.mask != null,
    );
    expect(unmaskedStrips?.mask).toBeInstanceOf(Graphics);

    const maskTexture = new Texture({ label: "reel-mask" });
    const shiftedDoc = sampleDocument("reel-mask");
    shiftedDoc.layouts.landscape.placements.reels.position = { x: -160, y: 0 };
    const maskedScene = readScene(shiftedDoc);
    const masked = buildScene(maskedScene, textures, () => {}, maskTexture);
    const maskedReels = masked.elements.get("reels")?.container;
    const maskedStrips = maskedReels?.children.find(
      (child) => child instanceof Container && child.mask != null,
    );
    expect(maskedStrips?.mask).toBeInstanceOf(Sprite);
    if (maskedStrips?.mask instanceof Sprite) {
      expect(maskedStrips.mask.texture).toBe(maskTexture);
      // Placed with the clip's transform relative to the reels node (-safeArea), not
      // clamped to scene bounds, so shifting the reels preserves the whole mask.
      expect(maskedStrips.mask.position.x).toBe(-20);
      expect(maskedStrips.mask.position.y).toBe(-10);
    }
  });

  it("shares one texture across cells, keeps all reel shadows behind all reel symbols, and handles non-reel and removed symbols", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const built = buildScene(scene, textures, () => {});
    const reels = built.elements.get("reels")!;
    const [firstId] = [...reels.grid.symbols];
    expect(firstId).toBeDefined();

    const nodes = Array.from({ length: 5 }, (_, i) => {
      const col = i % reels.grid.columns;
      const cell = reels.grid.cells[col]![0]!;
      const node = reels.reel(col).attachSymbol({
        x: cell.x + cell.width / 2,
        y: cell.y + cell.height / 2,
      });
      node.show(firstId);
      return node;
    });

    const strips = reels.container.children.find(
      (child) => child instanceof Container && child.mask != null,
    ) as Container;
    expect(strips.children).toHaveLength(3);
    const [, shadowLayer, reelLayer] = strips.children as [
      Graphics,
      Container,
      Container,
    ];
    // Move, fade, and hide on reel 0 move/fade/hide both its shadow container and its symbol container.
    reels.reel(0).move(12, 34);
    reels.reel(0).fade(0.4);
    reels.reel(0).show(false);
    expect(shadowLayer.children[0]!.position.x).toBe(12);
    expect(reelLayer.children[0]!.position.x).toBe(12);
    expect(shadowLayer.children[0]!.position.y).toBe(34);
    expect(reelLayer.children[0]!.position.y).toBe(34);
    expect(shadowLayer.children[0]!.alpha).toBeCloseTo(0.4);
    expect(reelLayer.children[0]!.alpha).toBeCloseTo(0.4);
    expect(shadowLayer.children[0]!.visible).toBe(false);
    expect(reelLayer.children[0]!.visible).toBe(false);

    // Every shown symbol uses the exact same Texture instance.
    const symbolSprites = reelLayer.children.flatMap((col) =>
      col.children.flatMap((attached) =>
        attached.children.filter(
          (c): c is Sprite => c instanceof Sprite && c.visible,
        ),
      ),
    );
    expect(symbolSprites).toHaveLength(5);
    expect(new Set(symbolSprites.map((s) => s.texture)).size).toBe(1);

    // Clear one cell, refuse unlisted id, and refuse removed node.
    const node1Sprite = reelLayer.children[1]!.children[0]!.children[0]!;
    const node1Shadow = shadowLayer.children[1]!.children[0]!;
    nodes[1]!.show(undefined);
    expect(node1Sprite.visible).toBe(false);
    expect(node1Shadow.visible).toBe(false);
    expect(() => nodes[1]!.show("not-a-symbol")).toThrow("not-a-symbol");
    nodes[1]!.remove();
    expect(node1Sprite.destroyed).toBe(true);
    expect(node1Shadow.destroyed).toBe(true);
    expect(() => nodes[1]!.show(firstId)).toThrow("The symbol was removed.");

    // On a non-reel element, the shadow lies directly behind its symbol.
    const logo = built.elements.get("logo")!;
    const logoSym = logo.attachSymbol({ x: 0, y: 0 });
    logoSym.show(firstId);
    const attached = logo.container.children.at(-1) as Container;
    const slot = attached.children.at(-1) as Container;
    expect(slot.children).toHaveLength(2);
    expect(slot.children[0]).toBeInstanceOf(Sprite);
    expect(slot.children[1]).toBeInstanceOf(Sprite);
    expect((slot.children[0] as Sprite).texture).not.toBe(
      (slot.children[1] as Sprite).texture,
    );
    expect((slot.children[1] as Sprite).texture).toBe(
      symbolSprites[0]!.texture,
    );
  });

  it("gives every element and reel the scene rectangle and updates it on turn", () => {
    const base = sampleDocument();
    const doc = {
      ...base,
      layouts: {
        ...base.layouts,
        portrait: {
          ...base.layouts.landscape,
          size: { width: 200, height: 400 },
          safeArea: { x: 10, y: 20, width: 180, height: 360 },
        },
      },
    };
    const scene = readScene(doc);
    const textures = makeTextures([
      "back-1",
      "frame-1",
      "button-1",
      "button-g",
      "button-s",
    ]);
    const built = buildScene(scene, textures, () => {});
    expect(built.elements.get("button")?.scene).toEqual({
      x: -35,
      y: -35,
      width: 400,
      height: 200,
    });
    expect(built.elements.get("reels")?.reel(0).scene).toEqual({
      x: -20,
      y: -10,
      width: 400,
      height: 200,
    });

    built.turn(true);
    expect(built.elements.get("button")?.scene).toEqual({
      x: -25,
      y: -45,
      width: 200,
      height: 400,
    });
    expect(built.elements.get("reels")?.reel(0).scene).toEqual({
      x: -10,
      y: -20,
      width: 200,
      height: 400,
    });
  });

  it("does not apply parent position or opacity twice to nested reels", () => {
    const base = sampleDocument();
    const doc = {
      ...base,
      hierarchy: {
        roots: ["area", "hud", "frame", "back"],
        elements: [
          { id: "area", name: "area", kind: "group", children: ["reels"] },
          ...base.hierarchy.elements,
        ],
      },
      layouts: {
        landscape: {
          ...base.layouts.landscape,
          placements: {
            ...base.layouts.landscape.placements,
            area: place(20, 0, { opacity: 0.5 }),
            reels: place(-160, 0, { opacity: 1 }),
          },
        },
      },
    };
    const scene = readScene(doc);
    const textures = makeTextures([
      "back-1",
      "frame-1",
      "button-1",
      "button-g",
      "button-s",
    ]);
    const built = buildScene(scene, textures, () => {});
    const area = built.elements.get("area")!;
    const reels = built.elements.get("reels")!;
    expect(area.container.position.x).toBeCloseTo(40);
    expect(reels.container.position.x).toBeCloseTo(-160);
    expect(area.container.alpha).toBeCloseTo(0.5);
    expect(reels.container.alpha).toBeCloseTo(1);

    // The reel containers inside `reels` must sit at local (0, 0) with alpha 1,
    // so world x is area + reels (-140 relative to safeArea) and world alpha is 0.5.
    const strips = reels.container.children.find(
      (child) => child instanceof Container && child.mask != null,
    ) as Container;
    const [, shadowLayer, reelLayer] = strips.children as [
      Graphics,
      Container,
      Container,
    ];
    expect(reelLayer.children[0]!.position.x).toBeCloseTo(0);
    expect(reelLayer.children[0]!.position.y).toBeCloseTo(0);
    expect(reelLayer.children[0]!.alpha).toBeCloseTo(1);
    expect(shadowLayer.children[0]!.position.x).toBeCloseTo(0);
    expect(shadowLayer.children[0]!.alpha).toBeCloseTo(1);
  });

  it("fades only differing pictures right above their own piece, eases tints without a second sprite, reverses without a jump, and leaves no node behind after 200 rounds", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const table = buildScene(scene, textures, () => {}, new Texture());
    const nodes = (parent: Container): Container[] => [
      parent,
      ...parent.children.flatMap(nodes),
    ];
    const baselineUids = nodes(table.container).map(({ uid }) => uid);

    // Start timed look change to bonus.
    table.startLook("bonus");
    expect(table.lookId).toBe("bonus");
    // At t=0 (u=0), no overlay is attached yet.
    expect(table.activeBlendIds()).toEqual([]);

    // Step to u = 0.5 (inside first two thirds): base stays alpha=1, overlay rises,
    // and each overlay sits immediately above its own art sprite inside its element container.
    table.stepLook(0.5);
    const activeMid = table.activeBlendIds();
    expect(activeMid.length).toBeGreaterThan(0);
    for (const id of activeMid) {
      const baseSprite = table.art.get(id)!;
      const parent = baseSprite.parent!;
      const baseIdx = parent.getChildIndex(baseSprite);
      const overlay = parent.children[baseIdx + 1] as Sprite;
      expect(overlay).toBeInstanceOf(Sprite);
      expect(baseSprite.alpha).toBe(1);
      expect(overlay.alpha).toBeGreaterThan(0);
      expect(overlay.alpha).toBeLessThan(1);
    }

    // Step to u = 5/6 (last third): overlay is whole (alpha=1) and old base fades out below it.
    table.stepLook(5 / 6);
    const at500 = activeMid.map((id) => {
      const baseSprite = table.art.get(id)!;
      const parent = baseSprite.parent!;
      const overlay = parent.children[
        parent.getChildIndex(baseSprite) + 1
      ] as Sprite;
      return { id, baseAlpha: baseSprite.alpha, overlayAlpha: overlay.alpha };
    });
    for (const entry of at500) {
      expect(entry.overlayAlpha).toBe(1);
      expect(entry.baseAlpha).toBeGreaterThan(0);
      expect(entry.baseAlpha).toBeLessThan(1);
    }

    // Reverse at 5/6: alphas at share=0 must match bit-for-bit (zero jump).
    table.startLook(undefined);
    expect(table.lookId).toBeUndefined();
    for (const prev of at500) {
      const baseSprite = table.art.get(prev.id)!;
      const parent = baseSprite.parent!;
      const overlay = parent.children[
        parent.getChildIndex(baseSprite) + 1
      ] as Sprite;
      expect(baseSprite.alpha).toBe(prev.baseAlpha);
      expect(overlay.alpha).toBe(prev.overlayAlpha);
    }

    // Turn mid-transition: continues cleanly in portrait and finishes with zero overlays.
    table.turn(true);
    table.layoutChanged();
    expect(table.activeBlendIds().length).toBeGreaterThan(0);
    table.stepLook(1);
    expect(table.activeBlendIds()).toEqual([]);
    expect(nodes(table.container).map(({ uid }) => uid)).toEqual(baselineUids);

    // 200 full transitions in and out leave zero extra nodes and reuse pooled overlays.
    for (let i = 0; i < 200; i++) {
      table.startLook("bonus");
      table.stepLook(0.5);
      table.stepLook(1);
      table.startLook(undefined);
      table.stepLook(0.5);
      table.stepLook(1);
    }
    expect(table.activeBlendIds()).toEqual([]);
    expect(nodes(table.container).map(({ uid }) => uid)).toEqual(baselineUids);

    // Tint-only look never attaches a second sprite and interpolates tint smoothly.
    const tintedDoc = structuredClone(sampleDocument());
    const withTint = {
      ...tintedDoc,
      looks: [
        {
          id: "dusk",
          name: "Dusk",
          tints: { back: "#406080" },
        },
      ],
    };
    const tintScene = readScene(withTint);
    const tintBuilt = buildScene(
      tintScene,
      makeTextures(["back-1", "frame-1", "button-1", "button-g", "button-s"]),
      () => {},
    );
    const tintBaseline = nodes(tintBuilt.container).map(({ uid }) => uid);
    tintBuilt.startLook("dusk");
    tintBuilt.stepLook(0.5);
    expect(tintBuilt.activeBlendIds()).toEqual([]);
    expect(nodes(tintBuilt.container).map(({ uid }) => uid)).toEqual(
      tintBaseline,
    );
    const midTint = tintBuilt.art.get("back")!.tint;
    expect(midTint).not.toBe(0xffffff);
    expect(midTint).not.toBe(0x406080);
    tintBuilt.stepLook(1);
    expect(tintBuilt.art.get("back")!.tint).toBe(0x406080);

    table.dispose();
    tintBuilt.dispose();
  });

  it("eases a third and fourth look via the nearer end without jumping and only steps differing elements", () => {
    const doc = structuredClone(sampleDocument());
    const withLooks = {
      ...doc,
      looks: [
        { id: "second", name: "Second", tints: { back: "#406080" } },
        { id: "third", name: "Third", tints: { back: "#c05030" } },
        { id: "fourth", name: "Fourth", tints: { back: "#30a060" } },
      ],
    };
    const scene = readScene(withLooks);
    const built = buildScene(
      scene,
      makeTextures(["back-1", "frame-1", "button-1", "button-g", "button-s"]),
      () => {},
    );
    const back = built.art.get("back")!;
    const frame = built.art.get("frame")!;

    // 1. Start normal -> second, advance to u = 0.25 (< 0.5, nearer end is normal, r = 0.25, split = 0.2).
    built.startLook("second");
    built.stepLook(0.25);
    const tintBeforeThird = back.tint;
    // Start third look: lookId updates at once, tint MUST NOT jump at t = 0.
    built.startLook("third");
    expect(built.lookId).toBe("third");
    expect(back.tint).toBe(tintBeforeThird);

    // At progress = 0.1 (halfway through leg 1 of split 0.2): tint moves back toward normal (#ffffff).
    built.stepLook(0.1);
    const tintLeg1 = back.tint;
    expect(tintLeg1).not.toBe(tintBeforeThird);
    expect(tintLeg1).toBeGreaterThan(tintBeforeThird);

    // At progress = 0.2 (exact split): leg 1 reaches normal (#ffffff), leg 2 begins toward third (#c05030).
    built.stepLook(0.2);
    expect(back.tint).toBe(0xffffff);

    // Track that untouched `frame` is NOT rewritten during stepLook.
    let frameTintWrites = 0;
    let proto: object | null = frame;
    let origFrameDesc: PropertyDescriptor | undefined;
    while (proto && !origFrameDesc) {
      origFrameDesc = Object.getOwnPropertyDescriptor(proto, "tint");
      proto = Object.getPrototypeOf(proto) as object | null;
    }
    expect(typeof origFrameDesc?.get).toBe("function");
    expect(typeof origFrameDesc?.set).toBe("function");
    Object.defineProperty(frame, "tint", {
      configurable: true,
      get: () => origFrameDesc!.get!.call(frame) as number,
      set: (v: number) => {
        frameTintWrites += 1;
        origFrameDesc!.set!.call(frame, v);
      },
    });
    built.stepLook(0.6); // halfway through leg 2
    expect(back.tint).not.toBe(0xffffff);
    expect(back.tint).not.toBe(0xc05030);
    expect(frameTintWrites).toBe(0);

    // 2. Start a fourth look mid-leg-2: zero jump at turnaround, settles in fourth (#30a060).
    const tintBeforeFourth = back.tint;
    built.startLook("fourth");
    expect(built.lookId).toBe("fourth");
    expect(back.tint).toBe(tintBeforeFourth);
    built.stepLook(1);
    expect(back.tint).toBe(0x30a060);
    expect(built.activeBlendIds()).toEqual([]);

    // 3. u >= 0.5 (e.g. 0.75, nearer end is second, r = 0.25, split = 0.2): goes forward to second first.
    built.setLook(undefined);
    built.startLook("second");
    built.stepLook(0.75);
    const tintAt75 = back.tint;
    built.startLook("third");
    expect(built.lookId).toBe("third");
    expect(back.tint).toBe(tintAt75);
    built.stepLook(0.2);
    expect(back.tint).toBe(0x406080);
    built.stepLook(1);
    expect(back.tint).toBe(0xc05030);
    expect(built.activeBlendIds()).toEqual([]);
    built.dispose();
  });

  it("keeps unchanged pieces on their old look when turning during leg 1 of a third-look transition", () => {
    const doc = structuredClone(sampleDocument());
    const withLooksAndPortrait = {
      ...doc,
      layouts: {
        ...doc.layouts,
        portrait: {
          size: { width: 200, height: 400 },
          safeArea: { x: 10, y: 20, width: 180, height: 360 },
          placements: doc.layouts.landscape.placements,
          pictures: {
            back: "back-p",
            frame: "frame-p",
          },
        },
      },
      variants: [
        ...doc.variants,
        variant("back-p", 200, 400, { assetId: "back" }),
        variant("frame-p", 180, 360, { assetId: "frame" }),
        variant("frame-third", 360, 180, { assetId: "frame" }),
        variant("frame-third-p", 180, 360, { assetId: "frame" }),
      ],
      looks: [
        // `second` changes only `back`, leaving `frame` identical to normal.
        { id: "second", name: "Second", tints: { back: "#406080" } },
        // `third-bg` changes `frame` as well (a piece identical in normal and second).
        {
          id: "third-bg",
          name: "Third",
          tints: { back: "#c05030" },
          pictures: { frame: "frame-third" },
          portraitPictures: { frame: "frame-third-p" },
        },
      ],
    };
    const scene = readScene(withLooksAndPortrait);
    const textures = makeTextures([
      "back-1",
      "back-p",
      "frame-1",
      "frame-p",
      "frame-third",
      "frame-third-p",
      "button-1",
      "button-g",
      "button-s",
    ]);
    const built = buildScene(scene, textures, () => {});
    const frame = built.art.get("frame")!;

    // Start normal -> second, advance to u = 0.25, then request third-bg (still in leg 1).
    built.startLook("second");
    built.stepLook(0.25);
    built.startLook("third-bg");
    built.stepLook(0.1);
    // Turn to portrait during leg 1: `frame` is identical in normal & second, so it must
    // still show `frame-p` (normal/second portrait), NOT `frame-third-p`!
    expect(built.turn(true)).toBe(true);
    expect(frame.texture).toBe(textures.get("frame-p"));

    // Finishing the transition moves `frame` to `frame-third-p`.
    built.stepLook(1);
    expect(frame.texture).toBe(textures.get("frame-third-p"));
    built.dispose();
  });

  it("clears sprite texture to Texture.EMPTY when switching to an empty look in every order", () => {
    const doc = sampleDocument();
    const withEmptyLook = {
      ...doc,
      variants: [
        ...doc.variants,
        variant("frame-empty", 360, 180, { assetId: "frame" }),
      ],
      looks: [
        {
          id: "empty-frame",
          name: "Empty Frame",
          pictures: { frame: "frame-empty" },
        },
      ],
    };
    const scene = readScene(withEmptyLook);
    const textures = makeTextures([
      "back-1",
      "frame-1",
      "frame-empty",
      "button-1",
      "button-g",
      "button-s",
    ]);
    const emptyImages = new Set<string>(["frame-empty"]);
    const built = buildScene(
      scene,
      textures,
      () => {},
      undefined,
      false,
      "",
      () => undefined,
      undefined,
      emptyImages,
    );
    const frame = built.art.get("frame")!;

    // Normal look starts with non-empty texture.
    expect(frame.visible).toBe(true);
    expect(frame.texture).toBe(textures.get("frame-1"));

    // Instant switch to empty look must clear the texture so glows/outlines never inherit frame-1.
    built.setLook("empty-frame");
    expect(frame.visible).toBe(false);
    expect(frame.texture).toBe(Texture.EMPTY);

    // Switch back to normal, then timed transition to empty look.
    built.setLook(undefined);
    expect(frame.visible).toBe(true);
    expect(frame.texture).toBe(textures.get("frame-1"));

    built.startLook("empty-frame");
    built.stepLook(0.5);
    expect(frame.visible).toBe(true);
    expect(frame.texture).toBe(textures.get("frame-1"));
    built.stepLook(1);
    expect(frame.visible).toBe(false);
    expect(frame.texture).toBe(Texture.EMPTY);

    // Timed transition starting FROM empty look -> normal: at u=0 texture is EMPTY, at u=1 frame-1.
    built.startLook(undefined);
    built.stepLook(0);
    expect(frame.visible).toBe(false);
    expect(frame.texture).toBe(Texture.EMPTY);
    built.stepLook(1);
    expect(frame.visible).toBe(true);
    expect(frame.texture).toBe(textures.get("frame-1"));

    built.dispose();
  });

  it("darkens each symbol that is not among the winners by its color, without a sheet", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const table = buildScene(scene, textures, () => {}, new Texture());
    const reelsEl = table.elements.get("reels")!;
    const [first, second] = [...scene.symbols.keys()];
    const reel = reelsEl.reel(0);
    const sprites = [0, 1].map((row) => {
      const box = reelsEl.grid.cells[0]![row]!;
      const before = reel.container.children[0]!.children.length;
      reel
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          row,
        )
        .show(row === 0 ? first! : second!);
      return reel.container.children[0]!.children[before] as Sprite;
    });
    const untouched = sprites.map((sprite) => sprite.tint);

    reelsEl.setSymbolWin({
      sheetOpacity: 0,
      nonWinnerScale: 0.95,
      othersBrightness: 0.5,
      winners: [{ reel: 0, row: 0, brightness: 1, glowOpacity: 0.9 }],
    });
    const strips = reelsEl.container.children.find(
      (child): child is Container =>
        child instanceof Container && child.mask != null,
    )!;
    const sheet = strips.children.find((child) => child instanceof Graphics);
    expect(sheet?.visible ?? false).toBe(false);
    expect(sprites[1]!.tint).toBe(scaleHexTint(untouched[1]!, 0.5));
    // The winner stands on its strip no longer, and its copy is not darkened.
    expect(sprites[0]!.renderable).toBe(false);
    const copies = (strips.children.at(-1)!.children[1] as Container).children;
    expect(copies[0]!.tint).toBe(untouched[0]);

    // A winner whose cell fades goes with it, with no new word from the win display.
    const drawn = () =>
      (strips.children.at(-1) as Container).children.flatMap((group) =>
        group.children.filter((child) => child.visible && child.renderable),
      );
    const full = drawn().map((child) => child.alpha);
    reelsEl.reel(0).fadeSlot(0, 0.25);
    expect(drawn().map((child) => child.alpha)).toEqual(
      full.map((alpha) => alpha * 0.25),
    );
    reelsEl.reel(0).fadeSlot(0, 0);
    reelsEl.reel(0).fadeSlot(0, 1);
    expect(drawn().map((child) => child.alpha)).toEqual(full);

    reelsEl.setSymbolWin(undefined);
    expect(sprites.map((sprite) => sprite.tint)).toEqual(untouched);
  });

  it.each([
    ["grows a winner that has room", 10, 1.1],
    ["keeps winners at their size whose solid parts would touch", 2000, 1],
  ])("%s", (_name, side, expected) => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const pixels = {
      data: new Uint8ClampedArray(side * side * 4).fill(255),
      width: side,
      height: side,
    };
    const table = buildScene(
      scene,
      textures,
      () => {},
      new Texture(),
      false,
      scene.id,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => pixels,
    );
    const reelsEl = table.elements.get("reels")!;
    const first = [...scene.symbols.keys()][0]!;
    for (const column of [0, 1]) {
      const box = reelsEl.grid.cells[column]![0]!;
      reelsEl
        .reel(column)
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          0,
        )
        .show(first);
    }
    reelsEl.prepareSymbolSolids();
    const copies = () => {
      const strips = reelsEl.container.children.find(
        (child): child is Container =>
          child instanceof Container && child.mask != null,
      )!;
      return (strips.children.at(-1)!.children[1] as Container)
        .children as Sprite[];
    };
    const show = (scale: number) =>
      reelsEl.setSymbolWin({
        sheetOpacity: 0,
        nonWinnerScale: 1,
        othersBrightness: 0.5,
        fullScale: 1.1,
        winners: [0, 1].map((reel) => ({
          reel,
          row: 0,
          brightness: 1,
          glowOpacity: 0,
          scale,
        })),
      });
    show(1);
    const resting = copies()[0]!.scale.x;
    show(1.1);
    expect(copies()[0]!.scale.x / resting).toBeCloseTo(expected, 5);
  });

  it("fits a winner's growth to the rows of the layout that is drawn, also after a rotation", () => {
    const source = structuredClone(wholeGame);
    const scene = readScene({
      ...source,
      grid: { ...source.grid, maskId: undefined },
      layouts: {
        ...source.layouts,
        portrait: { ...source.layouts.portrait, rowScale: 1.25 },
      },
    });
    // The sample's dot is 48 pixels square, and here solid all over.
    const pixels = {
      data: new Uint8ClampedArray(48 * 48 * 4).fill(255),
      width: 48,
      height: 48,
    };
    const table = buildScene(
      scene,
      sceneTextures(scene),
      () => {},
      undefined,
      false,
      scene.id,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => pixels,
    );
    const reelsEl = table.elements.get("reels")!;
    for (const row of [0, 1]) {
      const box = reelsEl.grid.cells[0]![row]!;
      reelsEl
        .reel(0)
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          row,
        )
        .show("sym.dot");
    }
    reelsEl.prepareSymbolSolids();
    const drawnAt = (scale: number) => {
      reelsEl.setSymbolWin({
        sheetOpacity: 0,
        nonWinnerScale: 1,
        othersBrightness: 0.5,
        fullScale: 1.5,
        winners: [0, 1].map((row) => ({
          reel: 0,
          row,
          brightness: 1,
          glowOpacity: 0,
          scale,
        })),
      });
      const strips = reelsEl.container.children.find(
        (child): child is Container => child instanceof Container,
      )!;
      return (strips.children.at(-1)!.children[1] as Container).children[0]!
        .scale.x;
    };
    const growth = () => {
      const resting = drawnAt(1);
      return drawnAt(1.5) / resting;
    };
    // Two winners above one another stay 1 scene pixel apart: (row - gap) / height of the dot.
    const landscape = (36 - 1) / 30.6;
    // Portrait places the reels at 0.9, and the pixel is a scene pixel.
    const portrait = (45 - 1 / 0.9) / 38.25;

    expect(growth()).toBeCloseTo(landscape, 3);
    table.turn(true);
    expect(growth()).toBeCloseTo(portrait, 3);
    table.turn(false);
    expect(growth()).toBeCloseTo(landscape, 3);
  });

  it("reads every picture while loading and none after, also for an open reel in a win", () => {
    const scene = readScene(wholeGame);
    const bytes = new Uint8ClampedArray(400).fill(255);
    let reads = 0;
    const pixels = {
      get data() {
        reads++;
        return bytes;
      },
      width: 10,
      height: 10,
    };
    const table = buildScene(
      scene,
      sceneTextures(scene),
      () => {},
      undefined,
      false,
      scene.id,
      () => undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => pixels,
    );
    const reelsEl = table.elements.get("reels")!;
    const box = reelsEl.grid.cells[0]![0]!;
    reelsEl
      .reel(0)
      .attachSymbol({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 0)
      .show("sym.dot");
    reelsEl.prepareSymbolSolids();
    // The module that opens reels registers its picture after the win's prepared.
    const tall = reelsEl
      .reel(1)
      .attachTall(table.elements.get("host")!, table.elements.get("spin"));
    const loaded = reads;
    expect(loaded).toBeGreaterThan(0);

    tall.show({ rise: 1, opacity: 1, beneath: 1, rolled: 0 });
    const win = () =>
      reelsEl.setSymbolWin({
        sheetOpacity: 0,
        nonWinnerScale: 1,
        othersBrightness: 0.5,
        fullScale: 1.5,
        winners: [0, 1].map((reel) => ({
          reel,
          row: 0,
          brightness: 1,
          glowOpacity: 0,
          scale: 1.5,
        })),
      });
    win();
    table.turn(true);
    win();

    expect(reads).toBe(loaded);
  });

  it("draws a win again for the layout it is rotated to, beside an open reel with another picture there", () => {
    const source = structuredClone(wholeGame);
    // Rows and reel placement are the same in both layouts, so only the picture differs.
    for (const id of ["reels-group", "reels"] as const) {
      source.layouts.portrait.placements[id] = structuredClone(
        source.layouts.landscape.placements[id],
      );
    }
    source.variants.push({
      id: "host-port-1",
      assetId: "host",
      sourceId: "host-port-1",
      crop: {
        source: { width: 30, height: 72 },
        region: { x: 0, y: 0, width: 30, height: 72 },
        output: { width: 30, height: 72 },
      },
      pivot: { x: 15, y: 68 },
    });
    Object.assign(source.layouts.portrait.pictures, { host: "host-port-1" });
    const scene = readScene(source);
    const textures = sceneTextures(scene);
    const dot = textures.get(scene.symbols.get("sym.dot")!.symbol.id);
    const solid = (width: number) => ({
      data: new Uint8ClampedArray(width * 48 * 4).fill(255),
      width,
      height: 48,
    });
    // The dot reaches far to the right, to within a few pixels of the reel beside it.
    const pixels = { dot: solid(64), other: solid(48) };

    /** A table with a winner beside an open reel, and how large it's drawn. */
    const won = (portrait: boolean) => {
      const table = buildScene(
        scene,
        textures,
        () => {},
        undefined,
        false,
        scene.id,
        () => undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        (texture) => (texture === dot ? pixels.dot : pixels.other),
      );
      table.turn(portrait);
      const reelsEl = table.elements.get("reels")!;
      const box = reelsEl.grid.cells[1]![1]!;
      reelsEl
        .reel(1)
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          1,
        )
        .show("sym.dot");
      reelsEl.prepareSymbolSolids();
      reelsEl
        .reel(2)
        .attachTall(table.elements.get("host")!)
        .show({ rise: 1, opacity: 1, beneath: 0, rolled: 0 });
      reelsEl.setSymbolWin({
        sheetOpacity: 0,
        nonWinnerScale: 1,
        othersBrightness: 0.5,
        fullScale: 1.5,
        winners: [1, 2].map((reel) => ({
          reel,
          row: 1,
          brightness: 1,
          glowOpacity: 0,
          scale: 1.5,
        })),
      });
      const strips = reelsEl.container.children.find(
        (child): child is Container => child instanceof Container,
      )!;
      return {
        table,
        width: () =>
          (strips.children.at(-1)!.children[1] as Container).children[0]!.scale
            .x,
      };
    };

    const landscape = won(false).width();
    const portrait = won(true).width();
    expect(portrait).not.toBeCloseTo(landscape, 3);

    for (const startsPortrait of [false, true]) {
      const { table, width } = won(startsPortrait);
      table.turn(!startsPortrait);
      expect(width()).toBeCloseTo(startsPortrait ? landscape : portrait, 6);
    }
  });

  it.each([
    ["each hidden", ["frame", "overlay"]],
    ["in a hidden group", ["edges", "overlay"]],
  ])(
    "draws a winner past the opening only where nothing frames it, and only while its reel stands, with frame and overlay %s",
    (_name, hidden) => {
      // The frame in a group of its own. An overlay has to stay beside the reels.
      const source = structuredClone(wholeGame);
      const group = source.hierarchy.elements.find(
        ({ id }) => id === "reels-group",
      )!;
      group.children = ["overlay", "reels", "frame-shadow"];
      const { roots } = source.hierarchy;
      roots.splice(roots.indexOf("reels-group"), 0, "edges");
      source.hierarchy.elements.push({
        id: "edges",
        name: "Edges",
        kind: "group",
        children: ["frame"],
      });
      for (const { placements } of Object.values(source.layouts)) {
        Object.assign(placements, { edges: placements["reels-group"] });
      }
      const scene = readScene(source);
      const pixels = {
        data: new Uint8ClampedArray(400).fill(255),
        width: 10,
        height: 10,
      };
      const table = buildScene(
        scene,
        sceneTextures(scene),
        () => {},
        undefined,
        false,
        scene.id,
        () => undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        () => pixels,
      );
      const reelsEl = table.elements.get("reels")!;
      const box = reelsEl.grid.cells[0]![0]!;
      reelsEl
        .reel(0)
        .attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          0,
        )
        .show([...scene.symbols.keys()][0]);
      reelsEl.prepareSymbolSolids();
      const strips = reelsEl.container.children.find(
        (child): child is Container =>
          child instanceof Container && child.mask != null,
      )!;
      /** How many winners are drawn inside the cut of the reels, and outside it. */
      const drawn = () => {
        const shown = (group: unknown) =>
          group instanceof Container
            ? group.children.filter(
                (child) => child instanceof Sprite && child.visible,
              ).length
            : 0;
        const layers = reelsEl.container.children.filter(
          (child) => child instanceof Container && child.visible,
        );
        const inside = strips.children.at(-1) as Container;
        const outside = layers[layers.indexOf(strips) + 1] as
          Container | undefined;
        return {
          inside: inside.visible ? shown(inside.children[1]) : 0,
          outside:
            outside instanceof Container ? shown(outside.children[1]) : 0,
        };
      };
      const show = (trackRoll: boolean) =>
        reelsEl.setSymbolWin({
          sheetOpacity: 0,
          nonWinnerScale: 1,
          othersBrightness: 0.5,
          fullScale: 1.1,
          winners: [
            { reel: 0, row: 0, brightness: 1, glowOpacity: 0, scale: 1.1 },
          ],
          trackRoll,
        });

      show(false);
      expect(drawn()).toEqual({ inside: 1, outside: 0 });

      for (const id of hidden) table.elements.get(id)!.show(false);
      show(false);
      expect(drawn()).toEqual({ inside: 0, outside: 1 });

      show(true);
      reelsEl.reel(0).roll(5, { distance: 0.1 });
      expect(drawn()).toEqual({ inside: 1, outside: 0 });
    },
  );

  it("hides the moving strip slot carrying each promoted winner across whole-cell steps, early stops, skips, jumps, turns, and look changes", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const table = buildScene(scene, textures, () => {}, new Texture());
    const reelsEl = table.elements.get("reels")!;
    const { cells, opening, rows, stripPadding } = reelsEl.grid;
    const cellH = opening.height / rows;
    const above = Math.max(rows, stripPadding?.above ?? 1);
    const below = Math.max(1, stripPadding?.below ?? 0);
    const symbolIds = [...scene.symbols.keys()];
    expect(symbolIds.length).toBeGreaterThanOrEqual(4);
    const fillerId = symbolIds[0]!;
    const win0Id = symbolIds[1]!;
    const win1Id = symbolIds[2]!;
    const win2Id = symbolIds[3]!;

    // Mirror symbols/frontend strip attachment and slot shifting by Math.floor(distance).
    const initialByCol = cells.map((_, col) =>
      Array.from({ length: rows }, (_, r) =>
        col === 0 && r === 0
          ? win0Id
          : col === 1 && r === 1
            ? win1Id
            : col === 2 && r === rows - 1
              ? win2Id
              : fillerId,
      ),
    );
    const settledByCol = cells.map(() =>
      Array.from({ length: rows }, () => fillerId),
    );

    const slotSpritesByCol = cells.map((own, col) => {
      const part = reelsEl.reel(col);
      const top = own[0]!;
      const slotDefs = Array.from({ length: above + rows + below }, (_, i) => {
        const gridRow = i - above;
        const box = own[gridRow] ?? { ...top, y: top.y + gridRow * cellH };
        const beforeCount = part.container.children[0]!.children.length;
        const node = part.attachSymbol(
          { x: box.x + box.width / 2, y: box.y + box.height / 2 },
          gridRow >= 0 ? gridRow : undefined,
        );
        const added = part.container.children[0]!.children[beforeCount]!;
        const sprite =
          added instanceof Sprite
            ? added
            : (added.children[0]!.children[0] as Sprite);
        return { gridRow, box, node, sprite };
      });
      const showAtRest = (grid: readonly string[]) => {
        for (const s of slotDefs) {
          s.node.show(
            s.gridRow >= 0 && s.gridRow < rows ? grid[s.gridRow] : undefined,
          );
        }
      };
      showAtRest(initialByCol[col]!);
      part.onRoll((frame) => {
        if (!frame || frame === "move" || frame.settled) {
          showAtRest(settledByCol[col]!);
          return;
        }
        const whole = Math.floor(frame.distance);
        for (const s of slotDefs) {
          const srcRow = s.gridRow - whole;
          if (srcRow >= 0 && srcRow < rows) {
            s.node.show(initialByCol[col]![srcRow]);
          } else {
            s.node.show(fillerId);
          }
        }
      });
      return slotDefs;
    });

    const strips = reelsEl.container.children.find(
      (child): child is Container =>
        child instanceof Container && child.mask != null,
    )!;
    const findPromotedSprites = () => {
      const winnerLayer = strips.children.at(-1);
      if (!(winnerLayer instanceof Container) || !winnerLayer.visible)
        return [];
      const symGroup = winnerLayer.children[1];
      if (!(symGroup instanceof Container)) return [];
      return symGroup.children.filter(
        (c): c is Sprite => c instanceof Sprite && c.visible && c.renderable,
      );
    };

    const countRenderableAt = (col: number, tex: Texture) => {
      const stripMatches = slotSpritesByCol[col]!.filter(
        ({ sprite }) =>
          sprite.visible && sprite.renderable && sprite.texture === tex,
      );
      const promoted = findPromotedSprites().filter((sp) => sp.texture === tex);
      return {
        strip: stripMatches.length,
        promoted: promoted.length,
        promotedSprites: promoted,
      };
    };

    const winners = [
      { reel: 0, row: 0, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      { reel: 1, row: 1, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      { reel: 2, row: rows - 1, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
    ];
    const win0Tex = table.symbolLook(win0Id)!.symbol.texture;
    const win1Tex = table.symbolLook(win1Id)!.symbol.texture;
    const win2Tex = table.symbolLook(win2Id)!.symbol.texture;

    // Rest win: strip slots hidden, promoted winners shown once each.
    reelsEl.setSymbolWin({ sheetOpacity: 0.56, nonWinnerScale: 0.95, winners });
    expect(countRenderableAt(0, win0Tex)).toMatchObject({
      strip: 0,
      promoted: 1,
    });
    expect(countRenderableAt(1, win1Tex)).toMatchObject({
      strip: 0,
      promoted: 1,
    });
    expect(countRenderableAt(2, win2Tex)).toMatchObject({
      strip: 0,
      promoted: 1,
    });

    /** Where each drawn part of one group of the winners' layer lies. */
    const places = (group: number) =>
      (strips.children.at(-1) as Container).children[group]!.children.filter(
        (child) => child.visible && child.renderable,
      ).map((child) => [
        Math.round(child.position.x * 100) / 100,
        Math.round(child.position.y * 100) / 100,
      ]);

    // Early-spin fade begins (trackRoll: true). Roll through sub-cell and whole-cell distances.
    reelsEl.setSymbolWin({
      sheetOpacity: 0.4,
      nonWinnerScale: 0.97,
      winners: winners.map((winner) => ({ ...winner, light: 0.22 })),
      trackRoll: true,
    });

    for (const distance of [0.25, 0.85, 1.2, 1.8]) {
      const whole = Math.floor(distance);
      const fracY = (distance % 1) * cellH;
      for (let col = 0; col < cells.length; col++) {
        reelsEl.reel(col).roll(fracY, { distance });
      }
      // Reel 0, row 0 stays inside the opening at all these distances: exactly 1 copy (promoted only).
      const r0 = countRenderableAt(0, win0Tex);
      expect(
        r0.strip,
        `distance=${distance}: strip slot ${0 + whole} carrying winner (0,0) must stay hidden`,
      ).toBe(0);
      expect(
        r0.promoted,
        `distance=${distance}: promoted winner (0,0) must be drawn once`,
      ).toBe(1);
      // Verify previous slot (row 0) is unhidden once whole >= 1.
      if (whole >= 1) {
        const oldSlot0 = slotSpritesByCol[0]!.find((s) => s.gridRow === 0)!;
        expect(oldSlot0.sprite.renderable).toBe(true);
      }
      // Verify promoted winner Y tracks reel's own pose.y + whole * cellH.
      const expectedY0 =
        cells[0]![0]!.y +
        cells[0]![0]!.height / 2 +
        whole * cellH +
        reelsEl.reel(0).pose.y +
        table.symbolLook(win0Id)!.symbol.matrix.ty * 1.025;
      expect(r0.promotedSprites[0]!.position.y).toBeCloseTo(expectedY0, 3);

      // The added light travels with its symbol, in the same cut.
      expect(places(2), `distance=${distance}: light on its symbol`).toEqual(
        places(1),
      );

      // Reel 2 bottom row moves into the below-opening slot at whole === 1: must NEVER show twice.
      const r2 = countRenderableAt(2, win2Tex);
      expect(
        r2.strip + r2.promoted,
        `distance=${distance}: winner (2,${rows - 1}) must never draw twice`,
      ).toBeLessThanOrEqual(1);
    }

    // Turn to portrait and change look mid-fade: still no duplicate and nothing wrongly hidden.
    expect(table.turn(true)).toBe(true);
    table.setLook("bonus");
    const bonusWin0Tex = table.symbolLook(win0Id)!.symbol.texture;
    expect(countRenderableAt(0, bonusWin0Tex)).toMatchObject({
      strip: 0,
      promoted: 1,
    });
    expect(table.turn(false)).toBe(true);
    table.setLook(undefined);

    // Reel 0 stops early (< 300 ms) while reel 1 is still rolling:
    // reel 0's old promoted winner must vanish and ALL of reel 0's new strip slots must be visible.
    reelsEl.reel(0).roll(0, { distance: 6, landsAt: 6, settled: true });
    expect(countRenderableAt(0, win0Tex)).toMatchObject({
      strip: 0,
      promoted: 0,
    });
    for (const s of slotSpritesByCol[0]!) {
      if (s.gridRow >= 0 && s.gridRow < rows) {
        expect(s.sprite.renderable).toBe(true);
      }
    }
    expect(places(2)).toEqual(places(1));

    // Reel 1 (still at distance 1.8) keeps its single promoted winner.
    const r1StillRolling = countRenderableAt(1, win1Tex);
    expect(r1StillRolling.strip).toBe(0);
    expect(r1StillRolling.promoted).toBeLessThanOrEqual(1);

    // Jump (undefined frame) on reel 1 leaves nothing hidden and removes its promoted winner.
    reelsEl.reel(1).roll(0, undefined);
    expect(countRenderableAt(1, win1Tex)).toMatchObject({
      strip: 0,
      promoted: 0,
    });
    for (const s of slotSpritesByCol[1]!) {
      if (s.gridRow >= 0 && s.gridRow < rows) {
        expect(s.sprite.renderable).toBe(true);
      }
    }

    // Sheet ends: every strip slot on every reel is unhidden and promoted layer is gone.
    reelsEl.setSymbolWin(undefined);
    expect(findPromotedSprites()).toHaveLength(0);
    for (let col = 0; col < cells.length; col++) {
      for (const s of slotSpritesByCol[col]!) {
        expect(s.sprite.renderable).toBe(true);
      }
    }

    table.dispose();
  });

  it("promotes pictureless winners above the dark sheet without duplicating drawings across mixed wins, rolls, early stops, jumps, turns, looks, and clears", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const table = buildScene(scene, textures, () => {}, new Texture());
    const reelsEl = table.elements.get("reels")!;
    const { cells, opening, rows, stripPadding } = reelsEl.grid;
    const cellH = opening.height / rows;
    const above = Math.max(rows, stripPadding?.above ?? 1);
    const below = Math.max(1, stripPadding?.below ?? 0);
    const symbolIds = [...scene.symbols.keys()];
    const picturedWinId = symbolIds[0]!;
    const fillerId = symbolIds[1]!;

    // Mirror symbols/frontend: attach drawing + symbol + text per strip slot.
    const slotsByCol = cells.map((own, col) => {
      const part = reelsEl.reel(col);
      const top = own[0]!;
      return Array.from({ length: above + rows + below }, (_, i) => {
        const gridRow = i - above;
        const box = own[gridRow] ?? { ...top, y: top.y + gridRow * cellH };
        const center = {
          x: box.x + box.width / 2,
          y: box.y + box.height / 2,
        };
        const slot = { row: gridRow, center };
        const drawing = part.attachDrawing(slot);
        const picture = part.attachSymbol(
          center,
          gridRow >= 0 ? gridRow : undefined,
        );
        const word = part.attachText({
          size: box.height / 5,
          color: "#111827",
          within: box,
          slot,
        });
        const slotContainer = part.fallbackSlotAt(gridRow)!;
        if (col === 0 && gridRow === 0) {
          // Pictureless winner at (0, 0). Both drawing and text attach into slotContainer.
          picture.show(undefined);
          drawing.draw([
            { shape: "rectangle", corner: 6, ...box, fill: "#ffb067" },
          ]);
        } else if (col === 1 && gridRow === 1) {
          // Pictured winner at (1, 1).
          picture.show(picturedWinId);
        } else if (gridRow >= 0 && gridRow < rows) {
          picture.show(fillerId);
        }
        return { gridRow, slotContainer, drawing, picture, word };
      });
    });

    const strips = reelsEl.container.children.find(
      (child): child is Container =>
        child instanceof Container && child.mask != null,
    )!;
    const getWinLayers = () => {
      const winnerLayer = strips.children.at(-1);
      if (
        !(winnerLayer instanceof Container) ||
        !winnerLayer.visible ||
        !(winnerLayer.children[3] instanceof RenderLayer)
      ) {
        return undefined;
      }
      const glowGroup = winnerLayer.children[0] as Container;
      const symGroup = winnerLayer.children[1] as Container;
      const fallbackLayer = winnerLayer.children[3];
      return { winnerLayer, glowGroup, symGroup, fallbackLayer };
    };

    // 1. Pictureless-only win: no glow, no symbol sprite, fallback slot promoted above sheet with scale & tint.
    reelsEl.setSymbolWin({
      sheetOpacity: 0.56,
      nonWinnerScale: 0.95,
      winners: [
        { reel: 0, row: 0, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      ],
    });
    const layersOnly = getWinLayers()!;
    expect(layersOnly).toBeDefined();
    expect(layersOnly.fallbackLayer).toBeInstanceOf(RenderLayer);
    const slot00 = slotsByCol[0]!.find((s) => s.gridRow === 0)!.slotContainer;
    const slot01 = slotsByCol[0]!.find((s) => s.gridRow === 1)!.slotContainer;
    expect(slot00.children).toHaveLength(2);
    expect(layersOnly.fallbackLayer.renderLayerChildren).toEqual([slot00]);
    expect(slot00.parentRenderLayer).toBe(layersOnly.fallbackLayer);
    expect(slot00.scale.x).toBeCloseTo(1.025, 5);
    expect(slot00.scale.y).toBeCloseTo(1.025, 5);
    expect(slot00.tint).toBe(0xffffff);
    // Loser slot stays detached under the sheet and scaled to nonWinnerScale.
    expect(slot01.parentRenderLayer).toBeNull();
    expect(slot01.scale.x).toBeCloseTo(0.95, 5);
    // Zero glow and zero symbol sprites drawn for a pictureless-only win.
    expect(layersOnly.glowGroup.children.filter((c) => c.visible)).toHaveLength(
      0,
    );
    expect(layersOnly.symGroup.children.filter((c) => c.visible)).toHaveLength(
      0,
    );

    // 2. Mixed win (pictureless at (0,0) + pictured at (1,1)) with dimmed brightness on pictureless winner.
    reelsEl.setSymbolWin({
      sheetOpacity: 0.56,
      nonWinnerScale: 0.95,
      winners: [
        { reel: 0, row: 0, brightness: 0.8, glowOpacity: 0.9, scale: 1.025 },
        { reel: 1, row: 1, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      ],
    });
    const layersMixed = getWinLayers()!;
    expect(layersMixed.fallbackLayer.renderLayerChildren).toEqual([slot00]);
    expect(slot00.tint).toBe(0xcccccc);
    expect(layersMixed.symGroup.children.filter((c) => c.visible)).toHaveLength(
      1,
    );

    // 3. Early-spin roll tracks whole-cell shifts cleanly (0 -> 0.25 -> 1.2).
    reelsEl.setSymbolWin({
      sheetOpacity: 0.4,
      nonWinnerScale: 0.97,
      winners: [
        { reel: 0, row: 0, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
        { reel: 1, row: 1, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      ],
      trackRoll: true,
    });
    reelsEl.reel(0).roll(0.25 * cellH, { distance: 0.25 });
    expect(layersMixed.fallbackLayer.renderLayerChildren).toEqual([slot00]);
    reelsEl.reel(0).roll(0.2 * cellH, { distance: 1.2 });
    expect(layersMixed.fallbackLayer.renderLayerChildren).toEqual([slot01]);
    expect(slot00.parentRenderLayer).toBeNull();
    expect(slot00.scale.x).toBeCloseTo(0.97, 5);
    expect(slot01.parentRenderLayer).toBe(layersMixed.fallbackLayer);
    expect(slot01.scale.x).toBeCloseTo(1.025, 5);

    // 4. Turn and look change keep the pictureless winner promoted cleanly.
    expect(table.turn(true)).toBe(true);
    table.setLook("bonus");
    expect(layersMixed.fallbackLayer.renderLayerChildren).toEqual([slot01]);
    expect(table.turn(false)).toBe(true);
    table.setLook(undefined);

    // 5. Early reel stop detaches reel 0's pictureless winner at once while reel 1 keeps its pictured winner.
    reelsEl.reel(0).roll(0, { distance: 6, landsAt: 6, settled: true });
    expect(layersMixed.fallbackLayer.renderLayerChildren).toEqual([]);
    expect(slot01.parentRenderLayer).toBeNull();
    expect(slot01.scale.x).toBeCloseTo(0.97, 5);
    expect(layersMixed.symGroup.children.filter((c) => c.visible)).toHaveLength(
      1,
    );

    // 6. Jump (undefined frame) and sheet clear restore every fallback slot to rest.
    reelsEl.setSymbolWin({
      sheetOpacity: 0.56,
      nonWinnerScale: 0.95,
      winners: [
        { reel: 0, row: 0, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      ],
    });
    reelsEl.setSymbolWin({
      sheetOpacity: 0.56,
      nonWinnerScale: 0.95,
      winners: [
        { reel: 0, row: 0, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      ],
      trackRoll: true,
    });
    expect(getWinLayers()!.fallbackLayer.renderLayerChildren).toEqual([slot00]);
    reelsEl.reel(0).roll(0, undefined);
    expect(slot00.parentRenderLayer).toBeNull();

    reelsEl.setSymbolWin({
      sheetOpacity: 0.56,
      nonWinnerScale: 0.95,
      winners: [
        { reel: 0, row: 0, brightness: 0.8, glowOpacity: 0.9, scale: 1.025 },
      ],
    });
    reelsEl.setSymbolWin(undefined);
    expect(getWinLayers()).toBeUndefined();
    expect(slot00.parentRenderLayer).toBeNull();
    expect(slot00.scale.x).toBe(1);
    expect(slot00.scale.y).toBe(1);
    expect(slot00.tint).toBe(0xffffff);

    // 7. Dispose while active cleanly detaches before destroying layers.
    reelsEl.setSymbolWin({
      sheetOpacity: 0.56,
      nonWinnerScale: 0.95,
      winners: [
        { reel: 0, row: 0, brightness: 1, glowOpacity: 0.9, scale: 1.025 },
      ],
    });
    expect(slot00.parentRenderLayer).not.toBeNull();
    table.dispose();
    expect(slot00.parentRenderLayer).toBeNull();
  });

  it("gives a blurred picture the color of the roll, until the color ends", () => {
    const scene = readScene(wholeGame);
    const blur = new Texture();
    const table = buildScene(
      scene,
      sceneTextures(scene),
      () => {},
      new Texture(),
      false,
      "table",
      () => undefined,
      { registerRestore: () => () => {}, uploadTextures: () => true },
      undefined,
      undefined,
      (specs) =>
        new Map(
          [...specs].map((s) => [
            `${s.imageId}:${s.width}x${s.height}:${s.smearRadius}`,
            { texture: blur, offsetX: 0, offsetY: 0, width: 8, height: 8 },
          ]),
        ),
    );
    const reel = table.elements.get("reels")!.reel(0);
    reel.prepareBlur?.();
    const attached = reel.container.children.at(-1)!;
    reel.attachSymbol({ x: 150, y: 150 }, 1).show([...scene.symbols.keys()][0]);
    const [symbol, smeared] = attached.children.slice(-2) as [Sprite, Sprite];
    const own = smeared.tint;

    reel.roll(10, { distance: 0.1, blur: 0.75, tint: 0x808080 });
    expect(smeared.visible).toBe(true);
    expect(smeared.texture).toBe(blur);
    expect(smeared.tint).not.toBe(own);
    expect(smeared.tint).toBe(symbol.tint);
    reel.roll(12, { distance: 0.12, blur: 0.75 });
    expect(smeared.tint).toBe(own);

    table.dispose();
  });

  it("cross-fades sharp and pre-baked smeared symbol sprites by blur and clears on rest", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const blurTex = new Texture();
    const symbolId = [...scene.symbols.keys()][0]!;
    const restoreCallbacks: (() => void)[] = [];
    const uploaded: Texture[][] = [];
    let built = 0;
    const table = buildScene(
      scene,
      textures,
      () => {},
      new Texture(),
      false,
      "table",
      () => undefined,
      {
        registerRestore: (cb) => {
          restoreCallbacks.push(cb);
          return () => {};
        },
        uploadTextures: (list) => {
          uploaded.push([...list]);
          return true;
        },
      },
      undefined,
      undefined,
      (specs) => {
        built += 1;
        const out = new Map<
          string,
          {
            readonly texture: Texture;
            readonly offsetX: number;
            readonly offsetY: number;
            readonly width: number;
            readonly height: number;
          }
        >();
        for (const s of specs) {
          out.set(`${s.imageId}:${s.width}x${s.height}:${s.smearRadius}`, {
            texture: blurTex,
            offsetX: -32,
            offsetY: -48,
            width: 64,
            height: 96,
          });
        }
        return out;
      },
    );
    const reelsEl = table.elements.get("reels")!;
    const reel0 = reelsEl.reel(0);
    // No blurred picture is made before a reel asks for them, and they are made once.
    expect(built).toBe(0);
    expect(uploaded).toEqual([]);
    reel0.prepareBlur?.();
    reelsEl.reel(1).prepareBlur?.();
    expect(built).toBe(1);
    const attached = reel0.container.children.at(-1)!;
    const beforeAttach = attached.children.length;
    const node = reel0.attachSymbol({ x: 150, y: 150 }, 0);
    node.show(symbolId);

    const sharpSprite = attached.children[beforeAttach] as Sprite;
    const blurSprite = attached.children[beforeAttach + 1] as Sprite;

    expect(sharpSprite.visible).toBe(true);
    expect(sharpSprite.alpha).toBe(1);
    expect(blurSprite.visible).toBe(false);

    // First half of blur: sharp stays full while smeared fades in over it.
    reel0.roll(10, { distance: 0.1, blur: 0.4 });
    expect(sharpSprite.visible).toBe(true);
    expect(sharpSprite.alpha).toBe(1);
    expect(blurSprite.visible).toBe(true);
    expect(blurSprite.alpha).toBeCloseTo(0.8, 5);

    // Second half of blur: smeared stays full while sharp fades out underneath.
    reel0.roll(15, { distance: 0.15, blur: 0.75 });
    expect(sharpSprite.visible).toBe(true);
    expect(sharpSprite.alpha).toBeCloseTo(0.5, 5);
    expect(blurSprite.visible).toBe(true);
    expect(blurSprite.alpha).toBe(1);

    // Full blur: only smeared sprite is visible.
    reel0.roll(20, { distance: 0.2, blur: 1 });
    expect(sharpSprite.visible).toBe(false);
    expect(blurSprite.visible).toBe(true);
    expect(blurSprite.alpha).toBe(1);

    // Rest clears blur.
    reel0.roll(0, { distance: 3, landsAt: 3, settled: true, blur: 0 });
    expect(sharpSprite.visible).toBe(true);
    expect(sharpSprite.alpha).toBe(1);
    expect(blurSprite.visible).toBe(false);

    // Restore hook re-uploads blur texture.
    expect(restoreCallbacks.length).toBeGreaterThan(0);
    const beforeRestore = uploaded.length;
    for (const cb of restoreCallbacks) cb();
    expect(uploaded.length).toBeGreaterThan(beforeRestore);

    table.dispose();
  });

  it("draws a faint copy above a rolling symbol, under every symbol, in its color", () => {
    const scene = readScene(wholeGame);
    const table = buildScene(
      scene,
      sceneTextures(scene),
      () => {},
      new Texture(),
      false,
      "table",
      () => undefined,
    );
    const symbolId = [...scene.symbols.keys()][0]!;
    const element = table.elements.get("reels")!;
    const reel = element.reel(0);
    const attached = reel.container.children.at(-1)!;
    const before = attached.children.length;
    reel.prepareTrail?.();
    reel.prepareTrail?.();
    // One layer, made once, first among what is attached.
    expect(attached.children.length).toBe(before + 1);
    const layer = attached.children[0] as RenderLayer;
    reel.attachSymbol({ x: 150, y: 150 }, 1).show(symbolId);
    const [symbol, copy] = attached.children.slice(-2) as [Sprite, Sprite];
    const row = reel.rest.height / element.grid.rows;
    const own = symbol.tint;
    expect(copy.visible).toBe(false);

    reel.roll(10, { distance: 0.1, trail: 0.2, tint: 0x808080 });
    expect(copy.visible).toBe(true);
    expect(copy.texture).toBe(symbol.texture);
    expect(copy.alpha).toBeCloseTo(0.2, 5);
    expect(copy.x).toBeCloseTo(symbol.x, 5);
    expect(copy.y).toBeCloseTo(symbol.y - 0.187 * row, 5);
    expect([copy.scale.x, copy.rotation]).toEqual([
      symbol.scale.x,
      symbol.rotation,
    ]);
    expect(symbol.alpha).toBe(1);
    expect(symbol.tint).not.toBe(own);
    expect(copy.tint).toBe(symbol.tint);
    expect(copy.parentRenderLayer).toBe(layer);

    // A clip that takes the picture's place leaves no copy of it.
    symbol.renderable = false;
    reel.roll(11, { distance: 0.11, trail: 0.2 });
    expect(copy.visible).toBe(false);
    expect(symbol.tint).toBe(own);
    symbol.renderable = true;
    reel.roll(12, { distance: 0.12, trail: 0.2 });
    expect(copy.visible).toBe(true);

    // At the stop the copy goes, and the color stays while the frames say so.
    reel.roll(13, { distance: 3, landsAt: 3, landed: true, tint: 0x808080 });
    expect(copy.visible).toBe(false);
    expect(symbol.tint).not.toBe(own);

    reel.roll(14, { distance: 0.2, trail: 0.2, tint: 0x808080 });
    reel.roll(0, { distance: 3, landsAt: 3, settled: true });
    expect(copy.visible).toBe(false);
    expect(symbol.tint).toBe(own);

    // A pixel move, as of a fall, ends both too.
    reel.roll(15, { distance: 0.3, trail: 0.2, tint: 0x808080 });
    reel.move(0, 4);
    expect(copy.visible).toBe(false);
    expect(symbol.tint).toBe(own);

    table.dispose();
  });

  it("hides top-row and bottom-row promoted winners during pull-back and forward roll so each is drawn once", () => {
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    const symbolId = [...scene.symbols.keys()][0]!;
    const table = buildScene(
      scene,
      textures,
      () => {},
      new Texture(),
      false,
      "table",
    );
    const reelsEl = table.elements.get("reels")!;
    const reel0 = reelsEl.reel(0);
    const attached = reel0.container.children.at(-1)!;
    const cellH = reelsEl.grid.opening.height / Math.max(1, reelsEl.grid.rows);
    const spritesByRow = new Map<number, Sprite>();
    for (const row of [-1, 0, 1, 2, 3]) {
      const idx = attached.children.length;
      const node = reel0.attachSymbol({ x: 150, y: 150 + row * cellH }, row);
      node.show(symbolId);
      spritesByRow.set(row, attached.children[idx] as Sprite);
    }

    // Promote both top row (0) and bottom row (2) winners while tracking roll.
    reelsEl.setSymbolWin({
      sheetOpacity: 0.4,
      nonWinnerScale: 0.96,
      winners: [
        { reel: 0, row: 0, brightness: 1, glowOpacity: 0.8, scale: 1.03 },
        { reel: 0, row: 2, brightness: 1, glowOpacity: 0.8, scale: 1.03 },
      ],
      trackRoll: true,
    });

    // At rest (whole = 0): rows 0 and 2 are hidden on the reel strip, others stay renderable.
    expect(spritesByRow.get(-1)!.renderable).toBe(true);
    expect(spritesByRow.get(0)!.renderable).toBe(false);
    expect(spritesByRow.get(1)!.renderable).toBe(true);
    expect(spritesByRow.get(2)!.renderable).toBe(false);
    expect(spritesByRow.get(3)!.renderable).toBe(true);

    // Pull-back (distance = -0.14 -> whole = -1): row 0 slides into slot -1 and row 2 into slot 1.
    reel0.roll(0.86 * cellH, { distance: -0.14 });
    expect(spritesByRow.get(-1)!.renderable).toBe(false);
    expect(spritesByRow.get(0)!.renderable).toBe(true);
    expect(spritesByRow.get(1)!.renderable).toBe(false);
    expect(spritesByRow.get(2)!.renderable).toBe(true);
    expect(spritesByRow.get(3)!.renderable).toBe(true);

    // Forward roll past 1 cell (distance = 1.1 -> whole = 1): row 0 slides into slot 1 and row 2 into slot 3.
    reel0.roll(0.1 * cellH, { distance: 1.1 });
    expect(spritesByRow.get(-1)!.renderable).toBe(true);
    expect(spritesByRow.get(0)!.renderable).toBe(true);
    expect(spritesByRow.get(1)!.renderable).toBe(false);
    expect(spritesByRow.get(2)!.renderable).toBe(true);
    expect(spritesByRow.get(3)!.renderable).toBe(false);

    table.dispose();
  });

  it("F10: built.dispose() destroys the scene container, BoxLayer, DigitTextLayer, and unregisters gpuHooks across 20 cycles", () => {
    const textureProviders = new Set<() => unknown>();
    const restoreCallbacks = new Set<() => void>();
    const textProviders = new Set<() => string>();
    const gpuHooks = {
      registerTextures: (fn: () => readonly Texture[]) => {
        textureProviders.add(fn);
        return () => {
          textureProviders.delete(fn);
        };
      },
      registerRestore: (fn: () => void) => {
        restoreCallbacks.add(fn);
        return () => {
          restoreCallbacks.delete(fn);
        };
      },
      registerText: (fn: () => string) => {
        textProviders.add(fn);
        return () => {
          textProviders.delete(fn);
        };
      },
    };
    const scene = readScene(wholeGame);
    const textures = sceneTextures(scene);
    for (let i = 0; i < 20; i++) {
      const built = buildScene(
        scene,
        textures,
        () => {},
        undefined,
        undefined,
        undefined,
        undefined,
        gpuHooks,
      );
      const reelEl = built.elements.get("reels")!;
      const drawing = reelEl.attachDrawing();
      drawing.draw([
        {
          shape: "rectangle",
          x: 0,
          y: 0,
          width: 40,
          height: 40,
          fill: "#ffffff",
        },
      ]);
      const digits = reelEl.attachText({
        size: 24,
        color: "#ffffff",
        digits: true,
      });
      void digits;
      expect(built.container.destroyed).toBe(false);
      expect(textureProviders.size).toBeGreaterThan(0);
      expect(textProviders.size).toBeGreaterThan(0);

      built.dispose();
      expect(built.container.destroyed).toBe(true);
      expect(textureProviders.size).toBe(0);
      expect(restoreCallbacks.size).toBe(0);
      expect(textProviders.size).toBe(0);
    }
  });

  it("moves an element middle-to-middle to a reel cell or moved element across layout rotations", async () => {
    const base = sampleDocument();
    const doc = {
      ...base,
      layouts: {
        ...base.layouts,
        landscape: {
          ...base.layouts.landscape,
          placements: {
            ...base.layouts.landscape.placements,
            hud: place(10, 20, { scaleX: 0.5, scaleY: 0.5 }),
            button: place(5, 5, { rotation: Math.PI / 4 }),
            frame: place(40, 20),
            reels: place(0, 0),
          },
        },
        portrait: {
          size: { width: 200, height: 400 },
          safeArea: { x: 10, y: 20, width: 180, height: 360 },
          placements: {
            ...base.layouts.landscape.placements,
            hud: place(30, 260, { scaleX: 0.75, scaleY: 0.75 }),
            button: place(15, 10, { rotation: -Math.PI / 6 }),
            frame: place(20, 120),
            reels: place(10, 140),
          },
        },
      },
    };
    const scene = readScene(doc);
    expect(scene.portrait).toBeDefined();
    const textures = sceneTextures(scene);
    const built = buildScene(scene, textures, () => {});
    const clock = createStandInClock();
    const { running } = runStage({
      element: elementFinder(new Map([["table", built.elements]])),
      clock: clock.system,
      scenes: ["table"],
      onStage: ["table"],
      arrange() {},
      findReels: () => built.elements.get("reels"),
    });

    const btn = built.elements.get("button")!;
    const reels = built.elements.get("reels")!;
    const frame = built.elements.get("frame")!;

    // Travel to reel cell (1, 0) in landscape.
    const landscapeCell = reels.cellCenter(1, 0);
    const travel = running.call("moveTo", {
      element: { scene: "table", element: "button" },
      target: { column: 1, row: 0 },
      ms: 96,
    });
    clock.advance(96);
    await travel;
    expect(btn.sceneCenter().x).toBeCloseTo(landscapeCell.x, 3);
    expect(btn.sceneCenter().y).toBeCloseTo(landscapeCell.y, 3);

    // Rotate to portrait: layout coordinates genuinely differ and button follows portrait cell (1, 0).
    expect(built.turn(true)).toBe(true);
    built.layoutChanged();
    const portraitCell = reels.cellCenter(1, 0);
    expect(
      Math.hypot(
        portraitCell.x - landscapeCell.x,
        portraitCell.y - landscapeCell.y,
      ),
    ).toBeGreaterThan(50);
    expect(btn.sceneCenter().x).toBeCloseTo(portraitCell.x, 3);
    expect(btn.sceneCenter().y).toBeCloseTo(portraitCell.y, 3);

    // Move frame itself in portrait, then move button to frame's current middle.
    await running.call("move", {
      element: { scene: "table", element: "frame" },
      x: 40,
      y: -25,
    });
    await running.call("moveTo", {
      element: { scene: "table", element: "button" },
      target: { element: "frame" },
    });
    const portraitFrame = frame.sceneCenter();
    expect(btn.sceneCenter().x).toBeCloseTo(portraitFrame.x, 3);
    expect(btn.sceneCenter().y).toBeCloseTo(portraitFrame.y, 3);

    // Rotate back to landscape: button follows frame's moved position in landscape.
    expect(built.turn(false)).toBe(true);
    built.layoutChanged();
    const landscapeFrame = frame.sceneCenter();
    expect(
      Math.hypot(
        landscapeFrame.x - portraitFrame.x,
        landscapeFrame.y - portraitFrame.y,
      ),
    ).toBeGreaterThan(50);
    expect(btn.sceneCenter().x).toBeCloseTo(landscapeFrame.x, 3);
    expect(btn.sceneCenter().y).toBeCloseTo(landscapeFrame.y, 3);
  });

  it("tracks moving targets and moving target parents identically in either call order on both clocks", async () => {
    const runOrder = async (
      order: "child-first" | "parent-first",
      useFrontendClock: boolean,
    ) => {
      const scene = readScene(sampleDocument());
      const textures = sceneTextures(scene);
      const built = buildScene(scene, textures, () => {});
      let nowMs = 0;
      const rafQueue: ((t: number) => void)[] = [];
      const origRaf = globalThis.requestAnimationFrame;
      const origCancel = globalThis.cancelAnimationFrame;
      const origPerf = globalThis.performance;
      let pageClock: ReturnType<typeof createClock> | undefined;
      const standInClock = createStandInClock(0);
      let clock = standInClock.system;

      if (useFrontendClock) {
        globalThis.requestAnimationFrame = (cb) => {
          rafQueue.push(cb);
          return rafQueue.length;
        };
        globalThis.cancelAnimationFrame = (id) => {
          rafQueue[id - 1] = () => {};
        };
        Object.defineProperty(globalThis, "performance", {
          configurable: true,
          value: { timeOrigin: 0, now: () => nowMs },
        });
        pageClock = createClock();
        clock = pageClock.system;
      }

      try {
        const { running, dispose } = runStage({
          element: elementFinder(new Map([["table", built.elements]])),
          clock,
          scenes: ["table"],
          onStage: ["table"],
          arrange() {},
          findReels: () => built.elements.get("reels"),
        });

        const frame = built.elements.get("frame")!;
        const button = built.elements.get("button")!;
        const hud = built.elements.get("hud")!;
        const frameRef = { scene: "table", element: "frame" };
        const hudRef = { scene: "table", element: "hud" };

        let workStop: (() => void) | undefined;
        let p1: Promise<unknown>;
        let p2: Promise<unknown>;

        if (order === "child-first") {
          p1 = running.call("moveTo", {
            element: frameRef,
            target: { element: "button" },
            ms: 160,
          });
          if (useFrontendClock) {
            // Simulate 0.25 ms of frame work before the target's parent moves in the same picture.
            workStop = clock.eachFrame(() => {
              nowMs += 0.25;
            });
          }
          p2 = running.call("moveTo", {
            element: hudRef,
            target: { element: "back" },
            ms: 160,
          });
        } else {
          if (useFrontendClock) {
            workStop = clock.eachFrame(() => {
              nowMs += 0.25;
            });
          }
          p2 = running.call("moveTo", {
            element: hudRef,
            target: { element: "back" },
            ms: 160,
          });
          p1 = running.call("moveTo", {
            element: frameRef,
            target: { element: "button" },
            ms: 160,
          });
        }

        const stepFrame = () => {
          if (useFrontendClock) {
            nowMs = Math.floor(nowMs / 16 + 1) * 16;
            const batch = rafQueue.splice(0);
            for (const cb of batch) cb(nowMs);
          } else {
            standInClock.advance(16);
          }
        };

        for (let i = 0; i < 10; i++) stepFrame();
        workStop?.();
        await Promise.all([p1, p2]);

        const endFrame = frame.sceneCenter();
        const endButton = button.sceneCenter();
        const endHud = hud.sceneCenter();
        const endBack = built.elements.get("back")!.sceneCenter();
        expect(endHud.x).toBeCloseTo(endBack.x, 3);
        expect(endHud.y).toBeCloseTo(endBack.y, 3);
        expect(endFrame.x).toBeCloseTo(endButton.x, 3);
        expect(endFrame.y).toBeCloseTo(endButton.y, 3);
        dispose?.();
        built.dispose();
        return endFrame;
      } finally {
        pageClock?.stop();
        if (useFrontendClock) {
          globalThis.requestAnimationFrame = origRaf;
          globalThis.cancelAnimationFrame = origCancel;
          Object.defineProperty(globalThis, "performance", {
            configurable: true,
            value: origPerf,
          });
        }
      }
    };

    const standInChildFirst = await runOrder("child-first", false);
    const standInParentFirst = await runOrder("parent-first", false);
    expect(standInChildFirst.x).toBeCloseTo(standInParentFirst.x, 3);
    expect(standInChildFirst.y).toBeCloseTo(standInParentFirst.y, 3);

    const frontendChildFirst = await runOrder("child-first", true);
    const frontendParentFirst = await runOrder("parent-first", true);
    expect(frontendChildFirst.x).toBeCloseTo(frontendParentFirst.x, 3);
    expect(frontendChildFirst.y).toBeCloseTo(frontendParentFirst.y, 3);
    expect(frontendChildFirst.x).toBeCloseTo(standInChildFirst.x, 3);
    expect(frontendChildFirst.y).toBeCloseTo(standInChildFirst.y, 3);

    // Frontend clock with 0.25 ms of frame work before an external eachFrame moves the target:
    // moveTo still lands on the target's final 160 ms position (0 px off, not 16 px off).
    const scene = readScene(sampleDocument());
    const built = buildScene(scene, sceneTextures(scene), () => {});
    let nowMs = 0;
    const rafQueue: ((t: number) => void)[] = [];
    const origRaf = globalThis.requestAnimationFrame;
    const origCancel = globalThis.cancelAnimationFrame;
    const origPerf = globalThis.performance;
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    globalThis.cancelAnimationFrame = (id) => {
      rafQueue[id - 1] = () => {};
    };
    Object.defineProperty(globalThis, "performance", {
      configurable: true,
      value: { timeOrigin: 0, now: () => nowMs },
    });
    const pageClock = createClock();
    try {
      const { running, dispose } = runStage({
        element: elementFinder(new Map([["table", built.elements]])),
        clock: pageClock.system,
        scenes: ["table"],
        onStage: ["table"],
        arrange() {},
        findReels: () => built.elements.get("reels"),
      });
      const frame = built.elements.get("frame")!;
      const button = built.elements.get("button")!;
      const hud = built.elements.get("hud")!;
      const travel = running.call("moveTo", {
        element: { scene: "table", element: "frame" },
        target: { element: "button" },
        ms: 160,
      });
      const stopExt = pageClock.system.eachFrame((t) => {
        nowMs += 0.25;
        hud.move(t, 0);
      });
      for (let i = 0; i < 10; i++) {
        nowMs = Math.floor(nowMs / 16 + 1) * 16;
        for (const cb of rafQueue.splice(0)) cb(nowMs);
      }
      stopExt();
      await travel;
      expect(hud.pose.x).toBeCloseTo(160, 3);
      expect(frame.sceneCenter().x).toBeCloseTo(button.sceneCenter().x, 3);
      expect(frame.sceneCenter().y).toBeCloseTo(button.sceneCenter().y, 3);
      dispose?.();
      built.dispose();
    } finally {
      pageClock.stop();
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCancel;
      Object.defineProperty(globalThis, "performance", {
        configurable: true,
        value: origPerf,
      });
    }
  });

  it("keeps sharp stripPadding separate from blur reach so non-blur spins match main", () => {
    const doc = sampleDocument();
    const compact = {
      ...doc,
      variants: [
        ...doc.variants,
        {
          ...variant("sym-sun", 24, 24, { assetId: "sun" }),
          pivot: { x: 12, y: 12 },
        },
      ],
      symbols: [
        {
          id: "sun",
          name: "sun",
          assetId: "sun",
          variantId: "sym-sun",
          scale: 0.8,
        },
      ],
    };
    const scene = readScene(compact);
    const textures = sceneTextures(scene);
    const table = buildScene(scene, textures, () => {});
    const padding = table.elements.get("reels")!.grid.stripPadding!;
    // Without smearRadius, cell-sized symbols (like Pocket Lines) need above=1, below=0;
    // blur adds its vertical smear reach only in blurAbove/blurBelow.
    expect(padding).toEqual({
      above: 1,
      below: 0,
      blurAbove: 2,
      blurBelow: 1,
    });
    table.dispose();
  });

  it("keeps the extra sharp strip row required only by the shorter portrait cells", () => {
    const doc = sampleDocument();
    const scene = readScene({
      ...doc,
      layouts: {
        ...doc.layouts,
        portrait: {
          ...doc.layouts.landscape,
          size: { width: 400, height: 500 },
          rowScale: 0.8,
        },
      },
      grid: { ...doc.grid, symbols: Array.from({ length: 6 }, () => "sun") },
      symbols: [
        { id: "sun", name: "Sun", assetId: "sun", variantId: "sym-sun" },
      ],
      variants: [
        ...doc.variants,
        variant("sym-sun", 30, 20, { assetId: "sun", pivot: { x: 15, y: 6 } }),
      ],
    });
    const table = buildScene(scene, sceneTextures(scene), () => {});
    const area = table.elements.get("reels")!;
    expect(area.grid.stripPadding?.above).toBe(2);
    table.turn(true);
    expect(area.grid.stripPadding?.above).toBe(2);
    table.dispose();
  });

  it("does not jump when an arrived element starts a new moveTo after its former target's parent moved, including across a rotation", async () => {
    const base = sampleDocument();
    const doc = {
      ...base,
      layouts: {
        ...base.layouts,
        landscape: {
          ...base.layouts.landscape,
          placements: {
            ...base.layouts.landscape.placements,
            // Place button center at (200, 100), matching frame and back in landscape.
            hud: place(155, 65),
            button: place(5, 5),
          },
        },
        portrait: {
          size: { width: 200, height: 400 },
          safeArea: { x: 10, y: 20, width: 180, height: 360 },
          placements: {
            ...base.layouts.landscape.placements,
            hud: place(10, 260),
            button: place(5, 5),
            frame: place(0, 100),
            back: place(-10, 40),
          },
        },
      },
    };
    const scene = readScene(doc);
    const built = buildScene(scene, sceneTextures(scene), () => {});
    const clock = createStandInClock();
    const { running, dispose } = runStage({
      element: elementFinder(new Map([["table", built.elements]])),
      clock: clock.system,
      scenes: ["table"],
      onStage: ["table"],
      arrange() {},
      findReels: () => built.elements.get("reels"),
    });

    const frame = built.elements.get("frame")!;
    const button = built.elements.get("button")!;
    const back = built.elements.get("back")!;
    const frameRef = { scene: "table", element: "frame" };
    const hudRef = { scene: "table", element: "hud" };

    // Frame starts at (200, 100), arrives at button (200, 100).
    expect(frame.sceneCenter().x).toBeCloseTo(200, 3);
    expect(frame.sceneCenter().y).toBeCloseTo(100, 3);
    await running.call("moveTo", {
      element: frameRef,
      target: { element: "button" },
    });
    expect(frame.sceneCenter().x).toBeCloseTo(200, 3);
    expect(frame.sceneCenter().y).toBeCloseTo(100, 3);

    // Move button's parent (hud) by +160 px; frame stays at (200, 100).
    await running.call("move", { element: hudRef, x: 160, y: 0 });
    expect(button.sceneCenter().x).toBeCloseTo(360, 3);
    expect(frame.sceneCenter().x).toBeCloseTo(200, 3);

    // Frame sets off toward back (200, 100) in 160 ms: first picture must stay at (200, 100),
    // not jump to (355.52, 100).
    const stay = running.call("moveTo", {
      element: frameRef,
      target: { element: "back" },
      ms: 160,
    });
    clock.advance(16);
    expect(frame.sceneCenter().x).toBeCloseTo(200, 3);
    expect(frame.sceneCenter().y).toBeCloseTo(100, 3);
    clock.advance(144);
    await stay;

    // Now test rotating mid-flight when frame left a former target whose parent moved on:
    // Move hud so button is at (260, 100), bring frame there (pose.x = 60), then move hud on to +220 (button at 420).
    await running.call("move", { element: hudRef, x: 60, y: 0 });
    await running.call("moveTo", {
      element: frameRef,
      target: { element: "button" },
    });
    expect(frame.pose.x).toBeCloseTo(60, 3);
    await running.call("move", { element: hudRef, x: 220, y: 0 });

    const travel = running.call("moveTo", {
      element: frameRef,
      target: { element: "back" },
      ms: 160,
    });
    clock.advance(80);
    // Rotate to portrait halfway through (u = 0.5): start stays offset (60, 0) from portrait frame rest.
    expect(built.turn(true)).toBe(true);
    built.layoutChanged();
    const portraitRest = frame.sceneCenter({ x: 0, y: 0 });
    const portraitStart = { x: portraitRest.x + 60, y: portraitRest.y };
    const portraitBack = back.sceneCenter();
    expect(frame.sceneCenter().x).toBeCloseTo(
      (portraitStart.x + portraitBack.x) / 2,
      3,
    );
    expect(frame.sceneCenter().y).toBeCloseTo(
      (portraitStart.y + portraitBack.y) / 2,
      3,
    );

    clock.advance(80);
    await travel;
    expect(frame.sceneCenter().x).toBeCloseTo(portraitBack.x, 3);
    expect(frame.sceneCenter().y).toBeCloseTo(portraitBack.y, 3);

    dispose?.();
    built.dispose();
  });
});
