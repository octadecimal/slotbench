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
  type SceneLayout,
  type SceneElement,
} from "../../scene/index.ts";
import { identity, relative } from "../../scene/matrix.ts";
import { DrawnElement, DrawnPart } from "./drawn-part.ts";

export interface BuiltScene {
  readonly container: Container;
  /** Front first. What is in a group is in front of the group, which draws nothing. */
  readonly elements: ReadonlyMap<string, DrawnElement>;
}

/** Makes a display object for each element, in the hierarchy's depth order and the rest pose from `drawScene`. */
export function buildScene(
  scene: SceneLayout,
  textures: ReadonlyMap<string, Texture>,
  changed: () => void,
  reelMask?: Texture,
): BuiltScene {
  const boxes = restBoxes(scene);
  const elements = new Map<string, DrawnElement>();

  const build = (
    element: SceneElement,
    parentWorld: Matrix,
    parentOpacity: number,
  ): Container => {
    const { id, kind, children, placement } = element;
    const box = boxes.get(id);
    if (!box) throw new Error(`"${id}" was not measured.`);
    const node = scene.nodes.get(id);
    if (!node) throw new Error(`"${id}" was not drawn.`);
    const { own, grid } = box;

    const local = relative(parentWorld, node.world);
    const scaleX = Math.hypot(local.a, local.b);
    const rotation = Math.atan2(local.b, local.a);
    const scaleY = (local.a * local.d - local.b * local.c) / scaleX;
    const opacity =
      parentOpacity > 0 ? node.opacity / parentOpacity : placement.opacity;

    const container = new Container({
      rotation,
      scale: { x: scaleX, y: scaleY },
    });
    // The first child of a Pixi container is at the back.
    for (const child of children
      .map((entry) => build(entry, node.world, node.opacity))
      .toReversed()) {
      container.addChild(child);
    }

    const drawnSprite = scene.elementSprites.get(id);
    if (drawnSprite) {
      const texture = textures.get(drawnSprite.imageId);
      if (!texture) {
        throw new Error(`"${drawnSprite.imageId}" was not decoded.`);
      }
      const spriteLocal = relative(node.world, drawnSprite.transform);
      const pixiSprite = new Sprite({ texture, tint: drawnSprite.tint });
      pixiSprite.setFromMatrix(
        new PixiMatrix(
          spriteLocal.a,
          spriteLocal.b,
          spriteLocal.c,
          spriteLocal.d,
          spriteLocal.tx,
          spriteLocal.ty,
        ),
      );
      container.addChild(pixiSprite);
    }

    const reels =
      kind === "reels"
        ? reelBoxes(grid).map(
            (rest) =>
              new DrawnPart(new Container(), rest, {
                x: 0,
                y: 0,
                opacity: 1,
                visible: true,
                changed,
              }),
          )
        : [];
    if (reels.length > 0) {
      if (reelMask && scene.reelClip) {
        const localMask = relative(node.world, scene.reelClip.transform);
        const mask = new Sprite({ texture: reelMask });
        mask.setFromMatrix(
          new PixiMatrix(
            localMask.a,
            localMask.b,
            localMask.c,
            localMask.d,
            localMask.tx,
            localMask.ty,
          ),
        );
        const strips = new Container({ mask });
        strips.addChild(...reels.map(({ container }) => container));
        container.addChild(mask, strips);
      } else {
        const { x, y, width, height } = grid.opening;
        const mask = new Graphics().rect(x, y, width, height).fill("#ffffff");
        const strips = new Container({ mask });
        strips.addChild(mask, ...reels.map(({ container }) => container));
        container.addChild(strips);
      }
    }
    elements.set(
      id,
      new DrawnElement(
        id,
        container,
        own,
        {
          x: local.tx,
          y: local.ty,
          opacity,
          visible: placement.visible,
          changed,
        },
        grid,
        reels,
        kind !== "overlay",
      ),
    );
    return container;
  };

  const container = new Container();
  container.addChild(
    ...scene.elements.map((root) => build(root, identity, 1)).toReversed(),
  );
  return { container, elements };
}
