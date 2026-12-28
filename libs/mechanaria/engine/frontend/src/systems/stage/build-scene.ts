import type { Matrix } from "@slotbench/scene";
import { reelBoxes } from "mechanaria-engine-core/systems/frontend/stage";
import {
  Container,
  Graphics,
  Matrix as PixiMatrix,
  Sprite,
  type Texture,
} from "pixi.js";
import {
  restBoxes,
  type Scene,
  type SceneLayout,
  type SceneElement,
} from "../../scene/index.ts";
import { identity, relative } from "../../scene/matrix.ts";
import { DrawnElement, DrawnPart, type SymbolLook } from "./drawn-part.ts";

const pixiMatrix = ({ a, b, c, d, tx, ty }: Matrix) =>
  new PixiMatrix(a, b, c, d, tx, ty);

/** Measures both layouts before making the parts that they share. */
export function buildScene(
  scene: Scene,
  textures: ReadonlyMap<string, Texture>,
  changed: () => void,
  reelMask?: Texture,
  upright = false,
) {
  function measure(layout: SceneLayout) {
    const boxes = restBoxes(layout);
    const places = new Map(
      [...boxes].map(([id, box]) => {
        const node = layout.nodes.get(id);
        if (!node) throw new Error(`"${id}" was not drawn.`);
        const picture = layout.elementSprites.get(id);
        const texture = picture && textures.get(picture.imageId);
        if (picture && !texture) {
          throw new Error(`"${picture.imageId}" was not decoded.`);
        }
        return [
          id,
          {
            ...box,
            node,
            picture: picture &&
              texture && {
                texture,
                tint: picture.tint,
                matrix: pixiMatrix(relative(node.world, picture.transform)),
              },
            mask:
              layout.reelClip &&
              pixiMatrix(relative(node.world, layout.reelClip.transform)),
          },
        ] as const;
      }),
    );
    return {
      layout,
      place(id: string) {
        const place = places.get(id);
        if (!place) throw new Error(`"${id}" was not measured.`);
        return place;
      },
    };
  }

  const landscape = measure(scene);
  const portrait = scene.portrait && measure(scene.portrait);
  const symbolLooks = new Map<string, SymbolLook>();
  for (const [id, { symbol, shadow }] of scene.symbols) {
    const symbolTexture = textures.get(symbol.id);
    if (!symbolTexture) throw new Error(`"${symbol.id}" was not decoded.`);
    const shadowTexture = shadow && textures.get(shadow.id);
    if (shadow && !shadowTexture) {
      throw new Error(`"${shadow.id}" was not decoded.`);
    }
    symbolLooks.set(id, {
      symbol: {
        texture: symbolTexture,
        tint: symbol.tint,
        matrix: pixiMatrix(symbol.transform),
      },
      ...(shadow &&
        shadowTexture && {
          shadow: {
            texture: shadowTexture,
            tint: shadow.tint,
            matrix: pixiMatrix(shadow.transform),
          },
        }),
    });
  }
  const elements = new Map<string, DrawnElement>();
  const updates = {
    landscape: [] as (() => void)[],
    portrait: [] as (() => void)[],
  };

  function build(
    element: SceneElement,
    uprightElement: SceneElement | undefined,
    parent: string | undefined,
  ): Container {
    const { id, kind, children } = element;
    const first = landscape.place(id);
    const container = new Container();
    for (const child of children
      .map((child, i) => build(child, uprightElement?.children[i], id))
      .toReversed()) {
      container.addChild(child);
    }

    const sprite = first.picture && new Sprite();
    if (sprite) container.addChild(sprite);

    const shadowLayer = new Container();
    const reelLayer = new Container();
    const reels =
      kind === "reels"
        ? reelBoxes(first.grid).map((rest) => {
            const shadows = new Container();
            const cells = new Container();
            shadowLayer.addChild(shadows);
            reelLayer.addChild(cells);
            return new DrawnPart(cells, rest, changed, symbolLooks, shadows);
          })
        : [];
    const mask =
      reels.length === 0
        ? undefined
        : reelMask && first.mask
          ? new Sprite({ texture: reelMask })
          : new Graphics()
              .rect(
                first.grid.opening.x,
                first.grid.opening.y,
                first.grid.opening.width,
                first.grid.opening.height,
              )
              .fill("#ffffff");
    if (mask) {
      const strips = new Container({ mask });
      if (mask instanceof Sprite) container.addChild(mask);
      else strips.addChild(mask);
      strips.addChild(shadowLayer, reelLayer);
      container.addChild(strips);
    }

    const part = new DrawnElement(
      id,
      container,
      first.own,
      changed,
      first.grid,
      reels,
      kind !== "overlay",
      symbolLooks,
    );
    elements.set(id, part);

    const prepare = (measured: typeof landscape, current: SceneElement) => {
      const { own, grid, node, picture, mask: matrix } = measured.place(id);
      const above =
        parent === undefined ? undefined : measured.place(parent).node;
      const local = relative(above?.world ?? identity, node.world);
      const scaleX = Math.hypot(local.a, local.b);
      const scaleY = (local.a * local.d - local.b * local.c) / scaleX;
      const rotation = Math.atan2(local.b, local.a);
      const parentOpacity = above?.opacity ?? 1;
      const rest = {
        x: local.tx,
        y: local.ty,
        opacity:
          parentOpacity > 0
            ? node.opacity / parentOpacity
            : current.placement.opacity,
        visible: current.placement.visible,
      };
      return () => {
        container.scale.set(scaleX, scaleY);
        container.rotation = rotation;
        if (sprite && picture) {
          sprite.texture = picture.texture;
          sprite.tint = picture.tint;
          sprite.setFromMatrix(picture.matrix);
        }
        if (mask instanceof Sprite && matrix) mask.setFromMatrix(matrix);
        // The reels and their mask keep their own landscape coordinates.
        part.grid = kind === "reels" ? first.grid : grid;
        part.setRest(kind === "reels" ? first.own : own, rest);
      };
    };
    updates.landscape.push(prepare(landscape, element));
    if (portrait && uprightElement)
      updates.portrait.push(prepare(portrait, uprightElement));
    return container;
  }

  const container = new Container();
  container.addChild(
    ...scene.elements
      .map((element, i) =>
        build(element, scene.portrait?.elements[i], undefined),
      )
      .toReversed(),
  );
  let current: "landscape" | "portrait" | undefined;
  /** Gives every part its new rest, and returns whether anything changed. */
  const turn = (tall: boolean) => {
    const next = tall && portrait ? "portrait" : "landscape";
    if (current === next) return false;
    current = next;
    for (const apply of updates[next]) apply();
    return true;
  };
  turn(upright);
  return {
    container,
    elements,
    turn,
    /** Tells who listens. Call it after a turn, once the scene also has its new size. */
    layoutChanged() {
      for (const part of elements.values()) part.layoutChanged();
    },
    get layout() {
      return current === "portrait" && portrait ? portrait.layout : scene;
    },
  };
}
