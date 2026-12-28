import wholeGame from "@slotbench/scene/fixtures/whole-game.json" with { type: "json" };
import { createStandInClock } from "mechanaria-engine-core/systems/clock";
import {
  elementFinder,
  runStage,
} from "mechanaria-engine-core/systems/frontend/stage";
import { Container, Graphics, Sprite, Texture } from "pixi.js";
import { describe, expect, it } from "vitest";
import { readScene } from "../../scene/index.ts";
import { buildScene } from "./build-scene.ts";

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

describe("buildScene", () => {
  it("turns the same parts during a move and fade, with layout visibility after a snap", async () => {
    const source = structuredClone(wholeGame);
    source.layouts.portrait.placements.spin.visible = false;
    const scene = readScene(source);
    const textures = makeTextures([
      ...new Set(
        [scene, scene.portrait!].flatMap(({ elementSprites }) =>
          [...elementSprites.values()].map(({ imageId }) => imageId),
        ),
      ),
    ]);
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
    const turn = (upright: boolean) => {
      table.turn(upright);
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
    const table = buildScene(
      scene,
      makeTextures(
        [scene, scene.portrait!].flatMap(({ elementSprites }) =>
          [...elementSprites.values()].map(({ imageId }) => imageId),
        ),
      ),
      () => {},
    );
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
      const textures = makeTextures([
        "bg-land-1",
        "bg-port-1",
        "frame-1",
        "frame-shadow-1",
        "overlay-1",
        "logo-1",
        "host-1",
        "host-shadow-land-1",
        "host-shadow-port-1",
        "spin-1",
        "spin-shadow-1",
        "spin-glow-1",
      ]);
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
});
