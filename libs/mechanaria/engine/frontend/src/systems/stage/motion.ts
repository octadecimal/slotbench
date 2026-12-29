import type { MotionDocument, Rig } from "@slotbench/motion";
import {
  playMotion,
  type MotionPlayer,
  type MotionScene,
  type RigLayer,
} from "@slotbench/motion/pixi";
import type { Element, Matrix, Placement } from "@slotbench/scene";
import type {
  ClipFact,
  StageClipDeps,
  StageClipRunner,
  StageMotionHooks,
} from "mechanaria-engine-core/systems/frontend/stage";
import { createStageClips } from "mechanaria-engine-core/systems/frontend/stage/clips";
import { Container, Mesh, type Sprite, type Texture } from "pixi.js";
import { shownPicturesFor } from "../../motion/index.ts";
import type { Scene } from "../../scene/index.ts";
import { multiply } from "../../scene/matrix.ts";
import type { BuiltStageScene } from "./build-scene.ts";
import type { SymbolCellSlot } from "./drawn-part.ts";

class CellRestHandle extends Container {
  readonly #onRenderable: (value: boolean) => void;
  #renderable = true;

  constructor(onRenderable: (value: boolean) => void) {
    super();
    this.#onRenderable = onRenderable;
  }

  override get renderable(): boolean {
    return this.#renderable;
  }

  override set renderable(value: boolean) {
    this.#renderable = value;
    this.#onRenderable(value);
  }
}

interface SymbolCellRestState {
  readonly slot: SymbolCellSlot;
  readonly hiddenByRigs: Set<string>;
  readonly handles: Map<string, CellRestHandle>;
}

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

function hasRigPartTextures(
  rig: Rig,
  textures: ReadonlyMap<string, Texture>,
): boolean {
  return rig.parts.every(
    (part) =>
      textures.has(part.pictureId) &&
      Object.values(part.pictures ?? {}).every((alt) =>
        textures.has(alt.pictureId),
      ),
  );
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

interface BoundLayer {
  readonly childId: string;
  readonly kind: "artwork" | "shadow" | "glow";
  readonly restOpacity: number;
}

interface BoundRig {
  readonly elementId: string;
  readonly variantId: string;
  readonly parent: Container;
  readonly rest: RestGroup;
  readonly layers: readonly BoundLayer[];
  readonly rigLayers: readonly RigLayer[];
  readonly followers: readonly string[];
}

interface SymbolPlayMeta {
  readonly playerId: number;
  readonly clip: string;
  readonly subject: { readonly kind: "symbol"; readonly id: string };
  readonly position: { readonly column: number; readonly row: number };
}

interface ScenePlayer {
  readonly scene: Scene;
  readonly motion: MotionDocument;
  readonly built: BuiltStageScene;
  readonly motionScene: MotionScene;
  readonly player: MotionPlayer;
  readonly playIds: Map<number, number>;
  readonly symbolPlays: Map<number, SymbolPlayMeta>;
  readonly symbolEaseIds: Map<string, number>;
  readonly boundSymbolParents: Map<string, Container>;
  readonly symbolRest: Map<string, SymbolCellRestState>;
  readonly liftedOrder: WeakMap<Container, readonly [number, number]>;
  readonly liftedCleanup: Map<string, () => void>;
  readonly restGroups: RestGroup[];
  readonly boundRigs: Map<string, BoundRig>;
  readonly suppressed: Set<string>;
}

export interface StageMotion {
  readonly hooks: StageMotionHooks;
  createClips(
    idle?: ReadonlyMap<string, Readonly<Record<string, string | null>>>,
    reducedMotion?: () => boolean,
  ): (deps: StageClipDeps) => StageClipRunner;
  setSymbolLifted(
    sceneId: string,
    position: { readonly column: number; readonly row: number },
    lifted: boolean,
  ): void;
  beforeViewChange(sceneId: string): void;
  afterViewChange(sceneId: string): void;
  changeLook(
    sceneId: string,
    nextLook: string | undefined,
    applyLook: () => void,
  ): void;
  drawNow(time?: number): void;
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
  changed: (at?: number) => void,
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
    const propOf = new Map<string, string>();
    for (const el of scene.document.hierarchy.elements) {
      if (el.kind === "prop") {
        for (const childId of el.children) propOf.set(childId, el.id);
      }
    }
    const followersOf = (elementId: string): string[] => {
      const ids: string[] = [];
      for (const el of scene.document.hierarchy.elements) {
        if (
          (el.kind !== "shadow" && el.kind !== "glow") ||
          !("variantId" in el)
        ) {
          continue;
        }
        const casterId =
          "castBy" in el && el.castBy !== undefined
            ? el.castBy
            : propOf.get(el.id);
        if (casterId === elementId) ids.push(el.id);
      }
      return ids;
    };
    const restGroups: RestGroup[] = [];
    const boundRigs = new Map<string, BoundRig>();
    const suppressed = new Set<string>();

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

    const boundSymbolParents = new Map<string, Container>();
    const symbolRest = new Map<string, SymbolCellRestState>();
    const restForSlot = (slot: SymbolCellSlot, rigKey: string): Container => {
      const cellKey = `${slot.column}:${slot.row}`;
      let state = symbolRest.get(cellKey);
      if (!state || state.slot !== slot) {
        if (state) {
          for (const h of state.handles.values()) {
            if (!h.destroyed) h.destroy();
          }
        }
        state = { slot, hiddenByRigs: new Set(), handles: new Map() };
        symbolRest.set(cellKey, state);
      }
      let handle = state.handles.get(rigKey);
      if (!handle || handle.destroyed) {
        const current = state;
        handle = new CellRestHandle((renderable) => {
          if (renderable) current.hiddenByRigs.delete(rigKey);
          else current.hiddenByRigs.add(rigKey);
          if (!current.slot.sprite.destroyed) {
            current.slot.sprite.renderable = current.hiddenByRigs.size === 0;
          }
        });
        state.handles.set(rigKey, handle);
      }
      return handle;
    };

    const motionScene: MotionScene = {
      layout: scene.document,
      pictures: textures,
      shownPictures: shownOf(),
      view: viewOf(),
      front: (elementId) => built.frontContainer(elementId),
      artwork: (place) => {
        if (place.kind === "reel") {
          return built.symbolSlot(place.column, place.row)?.cell;
        }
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
      rig(rig, position) {
        if (rig.target.kind === "symbol") {
          if (!position) return undefined;
          const slot = built.symbolSlot(position.column, position.row);
          if (!slot || slot.shown() !== rig.target.id) return undefined;
          const look = built.symbolLook(rig.target.id);
          if (!look) return undefined;
          if (!hasRigPartTextures(rig, textures)) {
            return undefined;
          }
          boundSymbolParents.set(
            `${position.column}:${position.row}`,
            slot.rigParent,
          );
          const m = look.symbol.matrix;
          const layers: readonly RigLayer[] = [
            {
              kind: "artwork",
              transform: {
                a: m.a,
                b: m.b,
                c: m.c,
                d: m.d,
                tx: slot.center.x + m.tx,
                ty: slot.center.y + m.ty,
              },
              opacity: 1,
              tint: look.symbol.tint,
            },
          ];
          return {
            parent: slot.rigParent,
            rest: restForSlot(slot, rig.target.id),
            layers,
          };
        }
        if (rig.target.kind !== "element") return undefined;
        const el = elementsById.get(rig.target.id);
        if (!el) return undefined;
        const existing = boundRigs.get(el.id);
        if (existing && existing.variantId === rig.variant.id) {
          return {
            parent: existing.parent,
            rest: existing.rest,
            layers: existing.rigLayers,
          };
        }
        if (!hasRigPartTextures(rig, textures)) {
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
          const boundLayers: BoundLayer[] = [];
          for (const childId of replacedIds) {
            const child = elementsById.get(childId);
            const placement = layoutDoc.placements[childId];
            if (!child || !placement) continue;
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
            boundLayers.push({
              childId,
              kind: child.kind,
              restOpacity: placement.opacity,
            });
          }
          if (layers.length === 0) return undefined;
          const rest = new RestGroup(sprites);
          restGroups.push(rest);
          boundRigs.set(el.id, {
            elementId: el.id,
            variantId: rig.variant.id,
            parent,
            rest,
            layers: boundLayers,
            rigLayers: layers,
            followers: followersOf(el.id),
          });
          return { parent, rest, layers };
        }

        const sprite = built.art.get(el.id);
        if (!sprite) return undefined;
        const parent = built.rigParent(el.id, sprite);
        if (!parent) return undefined;
        const rest = new RestGroup([sprite]);
        restGroups.push(rest);
        const rigLayers: readonly RigLayer[] = [
          {
            kind: "artwork",
            transform: vMatrix,
            opacity: 1,
            tint: artTint,
          },
        ];
        boundRigs.set(el.id, {
          elementId: el.id,
          variantId: rig.variant.id,
          parent,
          rest,
          layers: [{ childId: el.id, kind: "artwork", restOpacity: 1 }],
          rigLayers,
          followers: followersOf(el.id),
        });
        return {
          parent,
          rest,
          layers: rigLayers,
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
      symbolPlays: new Map(),
      symbolEaseIds: new Map(),
      boundSymbolParents,
      symbolRest,
      liftedOrder: new WeakMap(),
      liftedCleanup: new Map(),
      restGroups,
      boundRigs,
      suppressed,
    });
  }

  let destroyed = false;

  const clearSymbolRest = (entry: ScenePlayer) => {
    for (const state of entry.symbolRest.values()) {
      state.hiddenByRigs.clear();
      if (!state.slot.sprite.destroyed) state.slot.sprite.renderable = true;
      for (const h of state.handles.values()) {
        if (!h.destroyed) h.destroy();
      }
      state.handles.clear();
    }
    entry.symbolRest.clear();
    entry.boundSymbolParents.clear();
  };

  const setSymbolLifted = (
    sceneId: string,
    position: { readonly column: number; readonly row: number },
    lifted: boolean,
  ) => {
    if (destroyed) return;
    const entry = players.get(sceneId);
    if (!entry) return;
    const liftLayer = entry.built.liftedLayer;
    const slot = entry.built.symbolSlot(position.column, position.row);
    const key = `${position.column}:${position.row}`;
    if (!lifted) {
      const cleanup = entry.liftedCleanup.get(key);
      if (cleanup) {
        entry.liftedCleanup.delete(key);
        cleanup();
      }
      if (
        slot &&
        liftLayer &&
        !liftLayer.destroyed &&
        !slot.cell.destroyed &&
        slot.cell.parent === liftLayer
      ) {
        liftLayer.removeChild(slot.cell);
        if (!slot.homeSlot.destroyed) {
          slot.cell.position.set(0, 0);
          slot.cell.alpha = 1;
          slot.cell.visible = true;
          slot.homeSlot.addChild(slot.cell);
        }
        changed();
      }
      return;
    }
    if (!slot || !liftLayer || liftLayer.destroyed || slot.cell.destroyed) {
      return;
    }
    if (entry.liftedCleanup.has(key)) return;
    const index = liftLayer.children.findIndex((child) => {
      const other = entry.liftedOrder.get(child);
      return (
        other !== undefined &&
        (position.column < other[0] ||
          (position.column === other[0] && position.row < other[1]))
      );
    });
    entry.liftedOrder.set(slot.cell, [position.column, position.row]);
    liftLayer.addChildAt(
      slot.cell,
      index < 0 ? liftLayer.children.length : index,
    );
    const syncReelPose = () => {
      if (slot.cell.destroyed || slot.reelContainer.destroyed) return;
      slot.cell.position.set(slot.reelContainer.x, slot.reelContainer.y);
      slot.cell.alpha = slot.reelContainer.alpha;
      slot.cell.visible = slot.reelContainer.visible;
    };
    const unsub = slot.onReelPose(syncReelPose);
    entry.liftedCleanup.set(key, unsub);
    syncReelPose();
    changed();
  };

  const syncBoundBands = (entry: ScenePlayer) => {
    for (const binding of entry.boundRigs.values()) {
      if (entry.suppressed.has(binding.elementId)) {
        binding.parent.visible = false;
        binding.rest.renderable = true;
        for (const followerId of binding.followers) {
          entry.built.resetArtTransform(followerId);
        }
        continue;
      }
      binding.parent.visible = true;
      const root = binding.parent.children[0];
      if (!root) continue;
      for (const [index, layer] of binding.layers.entries()) {
        if (layer.childId === binding.elementId) continue;
        const band = root.children[index];
        const part = entry.built.elements.get(layer.childId);
        if (!band || !part) continue;
        band.visible = part.pose.visible;
        band.position.set(part.pose.x, part.pose.y);
        const alpha = layer.restOpacity * part.pose.opacity;
        const filter = band.filters?.[0];
        if (filter && "alpha" in filter) {
          (filter as { alpha: number }).alpha = alpha;
        } else {
          band.alpha = alpha;
        }
      }
    }
  };

  const updateArtworkTint = (entry: ScenePlayer, binding: BoundRig) => {
    const root = binding.parent.children[0];
    if (!root) return;
    const tint = artworkTintFor(
      entry.scene,
      binding.elementId,
      binding.variantId,
      entry.built.layoutName,
      entry.built.lookId,
    );
    for (const [index, layer] of binding.layers.entries()) {
      if (layer.kind !== "artwork") continue;
      const band = root.children[index];
      if (!band) continue;
      for (const child of band.children) {
        if (child instanceof Mesh) child.tint = tint;
      }
    }
  };

  const beforeViewChange = (sceneId: string) => {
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
    clearSymbolRest(entry);
    entry.boundRigs.clear();
    entry.suppressed.clear();
    for (const rest of entry.restGroups.splice(0)) {
      if (!rest.destroyed) rest.destroy();
    }
  };

  const afterViewChange = (sceneId: string) => {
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
    syncBoundBands(entry);
    changed();
  };

  const SYMBOL_EASE_OUT_MS = 120;
  const cellEaseKey = (pos: {
    readonly column: number;
    readonly row: number;
  }) => `${pos.column}:${pos.row}`;

  // Workaround until @slotbench/motion eases lone stopped plays to rest when no idle clip runs.
  const easeOutSymbol = (
    entry: ScenePlayer,
    meta: SymbolPlayMeta,
    time: number,
  ) => {
    const key = cellEaseKey(meta.position);
    const prevEase = entry.symbolEaseIds.get(key);
    if (prevEase !== undefined) {
      entry.symbolEaseIds.delete(key);
      entry.player.stop(prevEase);
    }
    const easeId = entry.player.play(meta.clip, time, {
      target: meta.subject,
      position: meta.position,
      blend: SYMBOL_EASE_OUT_MS,
      strength: 0,
    });
    if (easeId !== undefined) {
      entry.player.stop(easeId, time + SYMBOL_EASE_OUT_MS);
      entry.symbolEaseIds.set(key, easeId);
    }
    entry.player.stop(meta.playerId, time);
  };

  const hooks: StageMotionHooks = {
    play(sceneId, playId, options) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      if (options.subject.kind === "symbol" && options.position) {
        const key = cellEaseKey(options.position);
        const easing = entry.symbolEaseIds.get(key);
        if (easing !== undefined) {
          entry.symbolEaseIds.delete(key);
          entry.player.stop(easing, options.start);
        }
        const slot = entry.built.symbolSlot(
          options.position.column,
          options.position.row,
        );
        const prevParent = entry.boundSymbolParents.get(key);
        if (
          slot &&
          prevParent &&
          (prevParent !== slot.rigParent || prevParent.destroyed)
        ) {
          entry.player.update(entry.motion);
          clearSymbolRest(entry);
        }
      }
      const playerId = entry.player.play(options.clip, options.start, {
        ...((options.subject.kind === "element" ||
          options.subject.kind === "symbol") && { target: options.subject }),
        ...(options.position && { position: options.position }),
        ...(options.blend !== undefined && { blend: options.blend }),
        ...(options.strength !== undefined && { strength: options.strength }),
      });
      if (playerId !== undefined) {
        entry.playIds.set(playId, playerId);
        if (options.subject.kind === "symbol" && options.position) {
          entry.symbolPlays.set(playId, {
            playerId,
            clip: options.clip,
            subject: options.subject,
            position: options.position,
          });
        }
      }
    },
    stop(sceneId, playId, time) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      const playerId = entry.playIds.get(playId);
      if (playerId === undefined) return;
      const symbolMeta = entry.symbolPlays.get(playId);
      entry.playIds.delete(playId);
      entry.symbolPlays.delete(playId);
      if (symbolMeta && time !== undefined) {
        easeOutSymbol(entry, symbolMeta, time);
        return;
      }
      entry.player.stop(playerId, time);
    },
    cutSymbolEase(sceneId, target) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      if ("columns" in target) {
        const colSet = new Set(target.columns);
        for (const [key, easeId] of [...entry.symbolEaseIds]) {
          const col = Number(key.slice(0, key.indexOf(":")));
          if (colSet.has(col)) {
            entry.symbolEaseIds.delete(key);
            entry.player.stop(easeId);
          }
        }
        return;
      }
      const key = cellEaseKey(target);
      const easeId = entry.symbolEaseIds.get(key);
      if (easeId === undefined) return;
      entry.symbolEaseIds.delete(key);
      entry.player.stop(easeId);
    },
    end(sceneId, playId) {
      const entry = players.get(sceneId);
      entry?.playIds.delete(playId);
      entry?.symbolPlays.delete(playId);
    },
    clear(sceneId) {
      if (destroyed) return;
      if (sceneId !== undefined) {
        const entry = players.get(sceneId);
        if (!entry) return;
        entry.playIds.clear();
        entry.symbolPlays.clear();
        entry.symbolEaseIds.clear();
        entry.player.clear();
        return;
      }
      for (const entry of players.values()) {
        entry.playIds.clear();
        entry.symbolPlays.clear();
        entry.symbolEaseIds.clear();
        entry.player.clear();
      }
    },
    step(now) {
      if (destroyed) return;
      changed(now);
    },
  };

  const clips = new Map<string, readonly ClipFact[]>();
  const grids = new Map<
    string,
    { readonly columns: number; readonly rows: number }
  >();
  for (const [id, scene] of Object.entries(scenes)) {
    if (scene.motion?.clips.length) clips.set(id, scene.motion.clips);
    grids.set(id, {
      columns: scene.grid.columns,
      rows: scene.grid.rows,
    });
  }

  return {
    hooks,
    createClips(idle, reducedMotion) {
      return (deps) =>
        createStageClips(
          {
            clips,
            ...(idle && { idle }),
            grids,
            motion: hooks,
            ...(reducedMotion && { reducedMotion }),
          },
          deps,
        );
    },
    setSymbolLifted,
    beforeViewChange,
    afterViewChange,
    changeLook(sceneId, nextLook, applyLook) {
      if (destroyed) {
        applyLook();
        return;
      }
      const entry = players.get(sceneId);
      if (!entry) {
        applyLook();
        return;
      }
      const nextShown = shownPicturesFor(
        entry.scene.document,
        entry.motion,
        entry.built.layoutName,
        nextLook,
        availableTextures,
      );
      const replacing = new Set<string>();
      let needsRebind = false;
      for (const rig of entry.motion.rigs) {
        if (rig.target.kind !== "element") continue;
        const wanted = nextShown.get(`element:${rig.target.id}`);
        if (wanted !== rig.variant.id) continue;
        if (entry.boundRigs.get(rig.target.id)?.variantId !== rig.variant.id) {
          needsRebind = true;
          replacing.add(rig.target.id);
        }
      }
      if (needsRebind) {
        // Release only the rigs whose variant changes before applyLook updates rest
        // transforms, keeping every unchanged element's mesh, play, and place.
        const keptShown = new Map<string, string>();
        for (const [elementId, binding] of entry.boundRigs) {
          const wanted = nextShown.get(`element:${elementId}`);
          if (wanted === binding.variantId) {
            keptShown.set(`element:${elementId}`, binding.variantId);
          } else {
            replacing.add(elementId);
          }
        }
        entry.motionScene.shownPictures = keptShown;
        entry.player.update(entry.motion);
        clearSymbolRest(entry);
        for (const elementId of replacing) {
          const old = entry.boundRigs.get(elementId);
          if (old) {
            const idx = entry.restGroups.indexOf(old.rest);
            if (idx >= 0) entry.restGroups.splice(idx, 1);
            if (!old.rest.destroyed) old.rest.destroy();
            entry.boundRigs.delete(elementId);
          }
          entry.suppressed.delete(elementId);
        }
        applyLook();
        entry.motionScene.shownPictures = nextShown;
        entry.motionScene.view = {
          layout: entry.built.layoutName,
          ...(entry.built.lookId !== undefined && { look: entry.built.lookId }),
        };
        entry.player.update(entry.motion);
        for (const binding of entry.boundRigs.values()) {
          updateArtworkTint(entry, binding);
        }
        syncBoundBands(entry);
        changed();
        return;
      }
      // Reuse existing rig meshes without destroying or creating any Pixi nodes,
      // while still restoring and recollecting follower rest transforms across applyLook.
      const boundShown = new Map<string, string>();
      for (const [elementId, binding] of entry.boundRigs) {
        boundShown.set(`element:${elementId}`, binding.variantId);
      }
      entry.motionScene.shownPictures = boundShown;
      entry.player.update(entry.motion);
      clearSymbolRest(entry);
      applyLook();
      entry.player.update(entry.motion);
      entry.motionScene.shownPictures = nextShown;
      entry.motionScene.view = {
        layout: entry.built.layoutName,
        ...(entry.built.lookId !== undefined && { look: entry.built.lookId }),
      };
      for (const binding of entry.boundRigs.values()) {
        const wanted = nextShown.get(`element:${binding.elementId}`);
        if (wanted === binding.variantId) {
          entry.suppressed.delete(binding.elementId);
          updateArtworkTint(entry, binding);
        } else {
          entry.suppressed.add(binding.elementId);
        }
      }
      syncBoundBands(entry);
      changed();
    },
    drawNow(time) {
      if (destroyed) return;
      const at = time ?? clockNow();
      for (const entry of players.values()) {
        entry.player.draw(at);
        entry.player.forget(at);
        syncBoundBands(entry);
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const entry of players.values()) {
        for (const cleanup of entry.liftedCleanup.values()) cleanup();
        entry.liftedCleanup.clear();
        entry.player.destroy();
        clearSymbolRest(entry);
        entry.playIds.clear();
        entry.symbolPlays.clear();
        entry.symbolEaseIds.clear();
        entry.boundRigs.clear();
        entry.suppressed.clear();
        for (const rest of entry.restGroups.splice(0)) {
          if (!rest.destroyed) rest.destroy();
        }
      }
      players.clear();
    },
  };
}
