import type { MotionDocument, Rig } from "@slotbench/motion";
import {
  playMotion,
  type MotionPlayer,
  type MotionScene,
  type RigLayer,
} from "@slotbench/motion/pixi";
import type { Element, Matrix, Placement } from "@slotbench/scene";
import type { StageMotionHooks } from "mechanaria-engine-core/systems/frontend/stage";
import { Container, type Sprite, type Texture } from "pixi.js";
import { shownPicturesFor } from "../../motion/index.ts";
import type { Scene } from "../../scene/index.ts";
import { multiply } from "../../scene/matrix.ts";
import type { BuiltStageScene } from "./build-scene.ts";

/**
 * Proxies `renderable` across the sprites replaced by a rig (e.g. a prop's artwork,
 * plain shadow and plain glow) without reparenting those sprites in the scene tree.
 */
class RestGroup extends Container {
  readonly #sprites: readonly Sprite[];
  #renderable = true;

  constructor(sprites: readonly Sprite[]) {
    super();
    this.#sprites = sprites;
  }

  override get renderable(): boolean {
    return this.#renderable;
  }

  override set renderable(value: boolean) {
    this.#renderable = value;
    for (const sprite of this.#sprites) {
      if (!sprite.destroyed) sprite.renderable = value;
    }
  }
}

function placementMatrix({
  position,
  rotation,
  scaleX,
  scaleY,
}: Placement): Matrix {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  return {
    a: cos * scaleX,
    b: sin * scaleX,
    c: -sin * scaleY,
    d: cos * scaleY,
    tx: position.x,
    ty: position.y,
  };
}

function variantMatrix(element: Element, rig: Rig): Matrix {
  const pivots = "pivots" in element ? element.pivots : undefined;
  const pivot =
    pivots && Object.hasOwn(pivots, rig.variant.id)
      ? pivots[rig.variant.id]!
      : rig.variant.pivot;
  const { region, output } = rig.variant.crop;
  const sx = region.width / output.width;
  const sy = region.height / output.height;
  return {
    a: sx,
    b: 0,
    c: 0,
    d: sy,
    tx: -pivot.x * sx,
    ty: -pivot.y * sy,
  };
}

function rigHasEffectTextures(
  rig: Rig,
  kind: "shadow" | "glow",
  textures: ReadonlyMap<string, Texture>,
): boolean {
  const output = rig.variant.crop.output;
  let any = false;
  for (const part of rig.parts) {
    const { x, y, width, height } = part.region;
    const effects =
      part.effects ??
      (!part.packed &&
      rig.parts.length === 1 &&
      x === 0 &&
      y === 0 &&
      width === output.width &&
      height === output.height
        ? rig.variant.effects
        : undefined);
    const id = effects?.[kind];
    if (id !== undefined) {
      if (!textures.has(id)) return false;
      any = true;
    }
  }
  return any;
}

function artworkTintFor(
  scene: Scene,
  elementId: string,
  variantId: string,
  layoutName: "landscape" | "portrait",
  lookId: string | undefined,
): string {
  if (lookId === undefined) return "#ffffff";
  const look = scene.document.looks?.find((entry) => entry.id === lookId);
  if (!look) return "#ffffff";
  const fromPortraitLook =
    layoutName === "portrait" &&
    look.portraitPictures &&
    Object.hasOwn(look.portraitPictures, elementId)
      ? look.portraitPictures[elementId]
      : undefined;
  const fromLook =
    look.pictures && Object.hasOwn(look.pictures, elementId)
      ? look.pictures[elementId]
      : undefined;
  if (fromPortraitLook === variantId || fromLook === variantId) {
    return "#ffffff";
  }
  return look.tints && Object.hasOwn(look.tints, elementId)
    ? look.tints[elementId]!
    : "#ffffff";
}

interface ScenePlayer {
  readonly scene: Scene;
  readonly motion: MotionDocument;
  readonly built: BuiltStageScene;
  readonly motionScene: MotionScene;
  readonly player: MotionPlayer;
  readonly playIds: Map<number, number>;
  readonly restGroups: RestGroup[];
}

export interface StageMotion {
  readonly hooks: StageMotionHooks;
  beforeViewChange(sceneId: string): void;
  afterViewChange(sceneId: string): void;
  drawNow(): void;
  destroy(): void;
}

/**
 * Connects Mechanaria's Pixi stage scenes to `@slotbench/motion/pixi`.
 * Only loaded dynamically when at least one scene on the stage carries animations.
 */
export function createStageMotion(
  scenes: Readonly<Record<string, Scene>>,
  builtScenes: ReadonlyMap<string, { readonly built: BuiltStageScene }>,
  textures: ReadonlyMap<string, Texture>,
  changed: () => void,
  clockNow: () => number,
): StageMotion {
  const availableTextures = new Set<string>(textures.keys());
  const players = new Map<string, ScenePlayer>();

  for (const [sceneId, scene] of Object.entries(scenes)) {
    const motion = scene.motion?.document;
    const built = builtScenes.get(sceneId)?.built;
    if (!motion || !built) continue;
    const elementsById = new Map(
      scene.document.hierarchy.elements.map((el) => [el.id, el]),
    );
    const restGroups: RestGroup[] = [];

    const viewOf = () => ({
      layout: built.layoutName,
      ...(built.lookId !== undefined && { look: built.lookId }),
    });
    const shownOf = () =>
      shownPicturesFor(
        scene.document,
        motion,
        built.layoutName,
        built.lookId,
        availableTextures,
      );

    const motionScene: MotionScene = {
      layout: scene.document,
      pictures: textures,
      shownPictures: shownOf(),
      view: viewOf(),
      front: (elementId) => built.frontContainer(elementId),
      artwork: (place) => {
        if (place.kind !== "element") return undefined;
        const el = elementsById.get(place.id);
        if (!el) return undefined;
        if (el.kind === "prop") {
          const artId = el.children.find(
            (childId) => elementsById.get(childId)?.kind === "artwork",
          );
          return artId !== undefined ? built.art.get(artId) : undefined;
        }
        return built.art.get(place.id);
      },
      rig(rig) {
        if (rig.target.kind !== "element") return undefined;
        const el = elementsById.get(rig.target.id);
        if (!el) return undefined;
        if (!rig.parts.every((part) => textures.has(part.pictureId))) {
          return undefined;
        }
        const layoutName = built.layoutName;
        const layoutDoc =
          layoutName === "portrait" && scene.document.layouts.portrait
            ? scene.document.layouts.portrait
            : scene.document.layouts.landscape;
        const vMatrix = variantMatrix(el, rig);
        const artTint = artworkTintFor(
          scene,
          el.id,
          rig.variant.id,
          layoutName,
          built.lookId,
        );

        if (el.kind === "prop") {
          const replacedIds = el.children.toReversed().filter((childId) => {
            const child = elementsById.get(childId);
            if (!child) return false;
            return (
              child.kind === "artwork" ||
              ((child.kind === "shadow" || child.kind === "glow") &&
                !("variantId" in child))
            );
          });
          const sprites = replacedIds
            .map((childId) => built.art.get(childId))
            .filter((sprite): sprite is Sprite => sprite !== undefined);
          if (sprites.length === 0) return undefined;
          const lastReplacedId = replacedIds[replacedIds.length - 1]!;
          const afterChild = built.elements.get(lastReplacedId)?.container;
          const parent = built.rigParent(el.id, afterChild);
          if (!parent) return undefined;
          const layers: RigLayer[] = [];
          for (const childId of replacedIds) {
            const child = elementsById.get(childId);
            const placement = layoutDoc.placements[childId];
            if (!child || !placement?.visible) continue;
            if (child.kind === "shadow" || child.kind === "glow") {
              if (!rigHasEffectTextures(rig, child.kind, textures)) continue;
            }
            if (
              child.kind !== "artwork" &&
              child.kind !== "shadow" &&
              child.kind !== "glow"
            ) {
              continue;
            }
            layers.push({
              kind: child.kind,
              transform: multiply(placementMatrix(placement), vMatrix),
              opacity: placement.opacity,
              tint: child.kind === "artwork" ? artTint : child.tint,
            });
          }
          if (layers.length === 0) return undefined;
          const rest = new RestGroup(sprites);
          restGroups.push(rest);
          return { parent, rest, layers };
        }

        const sprite = built.art.get(el.id);
        if (!sprite) return undefined;
        const parent = built.rigParent(el.id, sprite);
        if (!parent) return undefined;
        const rest = new RestGroup([sprite]);
        restGroups.push(rest);
        return {
          parent,
          rest,
          layers: [
            {
              kind: "artwork",
              transform: vMatrix,
              opacity: 1,
              tint: artTint,
            },
          ],
        };
      },
    };

    const player = playMotion(motionScene, motion);
    players.set(sceneId, {
      scene,
      motion,
      built,
      motionScene,
      player,
      playIds: new Map(),
      restGroups,
    });
  }

  let destroyed = false;

  const hooks: StageMotionHooks = {
    play(sceneId, playId, options) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      const playerId = entry.player.play(options.clip, options.start, {
        ...(options.subject.kind === "element" && { target: options.subject }),
        ...(options.position && { position: options.position }),
        ...(options.blend !== undefined && { blend: options.blend }),
        ...(options.strength !== undefined && { strength: options.strength }),
      });
      if (playerId !== undefined) {
        entry.playIds.set(playId, playerId);
      }
    },
    stop(sceneId, playId, time) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      const playerId = entry.playIds.get(playId);
      if (playerId === undefined) return;
      entry.playIds.delete(playId);
      entry.player.stop(playerId, time);
    },
    end(sceneId, playId) {
      players.get(sceneId)?.playIds.delete(playId);
    },
    step() {
      if (destroyed) return;
      changed();
    },
  };

  return {
    hooks,
    beforeViewChange(sceneId) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      // Release active followers before the scene updates rest transforms/looks, while
      // preserving every active play in `plays`.
      entry.player.update({
        schemaVersion: 1,
        rigs: [],
        clips: entry.motion.clips,
      });
      for (const rest of entry.restGroups.splice(0)) {
        if (!rest.destroyed) rest.destroy();
      }
    },
    afterViewChange(sceneId) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      entry.motionScene.shownPictures = shownPicturesFor(
        entry.scene.document,
        entry.motion,
        entry.built.layoutName,
        entry.built.lookId,
        availableTextures,
      );
      entry.motionScene.view = {
        layout: entry.built.layoutName,
        ...(entry.built.lookId !== undefined && { look: entry.built.lookId }),
      };
      entry.player.update(entry.motion);
      changed();
    },
    drawNow() {
      if (destroyed) return;
      const time = clockNow();
      for (const entry of players.values()) {
        entry.player.draw(time);
        entry.player.forget(time);
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const entry of players.values()) {
        entry.player.destroy();
        entry.playIds.clear();
        for (const rest of entry.restGroups.splice(0)) {
          if (!rest.destroyed) rest.destroy();
        }
      }
      players.clear();
    },
  };
}
