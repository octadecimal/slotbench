import {
  clipSubject,
  type Clip,
  type MotionDocument,
  type Rig,
  type RigTarget,
} from "@slotbench/motion";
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
import {
  AlphaFilter,
  Container,
  Matrix as PixiMatrix,
  Mesh,
  Sprite,
  type Filter,
  Texture,
} from "pixi.js";
import { shownPicturesFor } from "../../motion/index.ts";
import type { Scene } from "../../scene/index.ts";
import { multiply } from "../../scene/matrix.ts";
import { createTallClips } from "./tall-clips.ts";
import { lookFadeAlphas, type BuiltStageScene } from "./build-scene.ts";
import type { SymbolCellSlot, TallClips } from "./drawn-part.ts";

declare global {
  interface ImportMeta {
    readonly env: { readonly DEV: boolean };
  }
}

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

const pixiMatrix = ({ a, b, c, d, tx, ty }: Matrix) =>
  new PixiMatrix(a, b, c, d, tx, ty);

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
  readonly rig: Rig;
  readonly parent: Container;
  readonly rest: RestGroup;
  readonly layers: readonly BoundLayer[];
  readonly rigLayers: readonly RigLayer[];
  readonly followers: readonly string[];
  bands: readonly Container[];
}

interface RigLookBlendPair {
  readonly baseMesh: Mesh;
  readonly siblingMesh: Mesh;
  readonly baseIsTop: boolean;
  readonly restTexture: Texture | undefined;
}

function copyMeshTransform(dst: Mesh, src: Mesh): void {
  dst.position.copyFrom(src.position);
  dst.scale.copyFrom(src.scale);
  dst.rotation = src.rotation;
  dst.skew.copyFrom(src.skew);
  dst.pivot.copyFrom(src.pivot);
}

const hasPackedPicture = (part: Rig["parts"][number]) =>
  part.packed !== undefined ||
  Object.values(part.pictures ?? {}).some((alt) => alt.packed !== undefined);

const sameRegion = (
  a: Rig["parts"][number]["region"],
  b: Rig["parts"][number]["region"],
) => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

interface RigLookTransition {
  readonly baseLook: string | undefined;
  readonly topLook: string | undefined;
  readonly startU: number;
  readonly endU: number;
  u: number;
  readonly pairs: RigLookBlendPair[];
}

interface ScenePlayer {
  readonly scene: Scene;
  readonly motion: MotionDocument;
  readonly clipsById: ReadonlyMap<string, Clip>;
  readonly warnedMissingPosition: Set<string>;
  readonly built: BuiltStageScene;
  readonly motionScene: MotionScene;
  readonly player: MotionPlayer;
  readonly playIds: Map<number, number>;
  readonly playMeta?: Map<
    number,
    { readonly clip: string; readonly start: number; readonly idle: boolean }
  >;
  readonly frontContainers: Set<Container>;
  readonly fadingPlays: Map<
    number,
    { readonly start: number; readonly duration: number }
  >;
  lookTransition: RigLookTransition | undefined;
  readonly symbolTargets: readonly RigTarget[];
  readonly symbolRest: Map<string, SymbolCellRestState>;
  readonly liftedOrder: WeakMap<Container, readonly [number, number]>;
  readonly liftedCleanup: Map<string, () => void>;
  readonly restGroups: RestGroup[];
  readonly boundRigs: Map<string, BoundRig>;
  readonly suppressed: Set<string>;
  /** Elements whose clips an open reel plays itself, which the player leaves alone. */
  readonly onReels: Set<string>;
  readonly unsubSlotChange: () => void;
}

function missingGamePosition(
  clip: Clip,
  clipsById: ReadonlyMap<string, Clip>,
): { readonly blockId?: string } | undefined {
  if (clip.kind === "effect" || clip.kind === "frames") {
    return clip.place.kind === "game" ? {} : undefined;
  }
  if (clip.kind !== "sequence") return undefined;
  for (const block of clip.blocks) {
    if (block.start >= clip.length) continue;
    const child = clipsById.get(block.clipId);
    if (!child || child.kind === "sequence") continue;
    const place =
      child.kind === "movement"
        ? child.target.kind === "symbol"
          ? block.place
          : undefined
        : (block.place ?? child.place);
    if (place?.kind === "game") return { blockId: block.id };
  }
  return undefined;
}

export interface StageMotionState {
  readonly pictures: Readonly<Record<string, string>>;
  readonly rigTopY: Readonly<Record<string, number>>;
  readonly particles: number;
  readonly clips: readonly {
    readonly clip: string;
    readonly elapsed: number;
  }[];
}

export interface StageMotion {
  readonly hooks: StageMotionHooks;
  createClips(
    idle?: ReadonlyMap<string, Readonly<Record<string, string | null>>>,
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
    soft?: boolean,
  ): void;
  stepLook(sceneId: string, progress: number): void;
  readonly inspect?: (sceneId: string) => StageMotionState | undefined;
  drawNow(time?: number): void;
  /** The clips that open reels play on this element, if it has any. */
  tall(sceneId: string, elementId: string): TallClips | undefined;
  prepareGlows(): readonly Texture[];
  prepare(): {
    readonly textures: readonly Texture[];
    readonly filters: readonly Filter[];
  };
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
  let alphaWarmFilter: AlphaFilter | undefined;
  let warmedMotionPaths = false;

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
    // Pieces moved by any clip of this scene and their followers switch looks at once
    // rather than easing softly, so the motion player always records their target rest place.
    const instantLookIds = new Set<string>();
    const addSubtree = (id: string) => {
      if (instantLookIds.has(id)) return;
      instantLookIds.add(id);
      const el = elementsById.get(id);
      if (el && "children" in el) {
        for (const childId of el.children) addSubtree(childId);
      }
      for (const followerId of followersOf(id)) addSubtree(followerId);
    };
    for (const clip of motion.clips) {
      if (clip.kind === "movement" && clip.target.kind === "element") {
        addSubtree(clip.target.id);
      }
    }
    for (const rig of motion.rigs) {
      if (rig.target.kind === "element") addSubtree(rig.target.id);
    }
    built.setInstantLookIds(instantLookIds);
    const restGroups: RestGroup[] = [];
    const boundRigs = new Map<string, BoundRig>();
    const suppressed = new Set<string>();
    const onReels = new Set<string>();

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

    const frontContainers = new Set<Container>();
    const motionScene: MotionScene = {
      layout: scene.document,
      pictures: textures,
      shownPictures: shownOf(),
      view: viewOf(),
      front: (elementId) => {
        const container = built.frontContainer(elementId);
        if (container) frontContainers.add(container);
        return container;
      },
      glowLayer: (place) =>
        place.kind === "reel" ? built.reelGlowLayer : undefined,
      artwork: (place) => {
        if (place.kind === "reel") {
          return built.symbolSlot(place.column, place.row)?.sprite;
        }
        if (place.kind !== "element") return undefined;
        const el = elementsById.get(place.id);
        if (!el) return undefined;
        if (el.kind === "prop") {
          const artId = el.children.find(
            (childId) => elementsById.get(childId)?.kind === "artwork",
          );
          const sp = artId !== undefined ? built.art.get(artId) : undefined;
          return sp && sp.texture !== Texture.EMPTY ? sp : undefined;
        }
        const sp = built.art.get(place.id);
        return sp && sp.texture !== Texture.EMPTY ? sp : undefined;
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
        if (!el || onReels.has(el.id)) return undefined;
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
            rig,
            parent,
            rest,
            layers: boundLayers,
            rigLayers: layers,
            followers: followersOf(el.id),
            bands: [],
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
          rig,
          parent,
          rest,
          layers: [{ childId: el.id, kind: "artwork", restOpacity: 1 }],
          rigLayers,
          followers: followersOf(el.id),
          bands: [],
        });
        return {
          parent,
          rest,
          layers: rigLayers,
        };
      },
    };

    const player = playMotion(motionScene, motion);
    for (const binding of boundRigs.values()) {
      const root = binding.parent.children[0];
      binding.bands = root ? [...root.children] : [];
    }
    const seenSymbols = new Set<string>();
    const symbolTargets: RigTarget[] = [];
    for (const rig of motion.rigs) {
      if (rig.target.kind === "symbol" && !seenSymbols.has(rig.target.id)) {
        seenSymbols.add(rig.target.id);
        symbolTargets.push(rig.target);
      }
    }
    const clipsById = new Map<string, Clip>();
    for (const clip of motion.clips) clipsById.set(clip.id, clip);
    const entry: ScenePlayer = {
      scene,
      motion,
      clipsById,
      warnedMissingPosition: new Set(),
      built,
      motionScene,
      player,
      playIds: new Map(),
      ...(import.meta.env.DEV ? { playMeta: new Map() } : {}),
      frontContainers,
      fadingPlays: new Map(),
      lookTransition: undefined,
      symbolTargets,
      symbolRest,
      liftedOrder: new WeakMap(),
      liftedCleanup: new Map(),
      restGroups,
      boundRigs,
      suppressed,
      onReels,
      unsubSlotChange: () => {},
    };
    const unsubSlotChange = built.onSymbolSlotChange(
      (next, prev, column, row) => {
        if (destroyed) return;
        const key = `${column}:${row}`;
        const state = entry.symbolRest.get(key);
        if (state && state.slot !== next) {
          state.hiddenByRigs.clear();
          if (!state.slot.sprite.destroyed) state.slot.sprite.renderable = true;
          for (const h of state.handles.values()) {
            if (!h.destroyed) h.destroy();
          }
          state.handles.clear();
          entry.symbolRest.delete(key);
        }
        const wasLifted = entry.liftedCleanup.has(key);
        if (wasLifted) {
          unliftSlot(entry, key, prev);
          if (next) liftSlot(entry, key, next);
        }
        if (!next) {
          const now = clockNow();
          for (let i = 0; i < entry.symbolTargets.length; i += 1) {
            entry.player.cut(
              entry.symbolTargets[i]!,
              now,
              { column, row },
              i === entry.symbolTargets.length - 1,
            );
          }
        }
        changed();
      },
    );
    players.set(sceneId, { ...entry, unsubSlotChange });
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
  };

  function unliftSlot(
    entry: ScenePlayer,
    key: string,
    slot: SymbolCellSlot | undefined,
  ) {
    const cleanup = entry.liftedCleanup.get(key);
    if (cleanup) {
      entry.liftedCleanup.delete(key);
      cleanup();
    }
    const liftLayer = entry.built.liftedLayer;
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
  }

  function liftSlot(entry: ScenePlayer, key: string, slot: SymbolCellSlot) {
    const liftLayer = entry.built.liftedLayer;
    if (!liftLayer || liftLayer.destroyed || slot.cell.destroyed) return;
    if (entry.liftedCleanup.has(key)) return;
    const index = liftLayer.children.findIndex((child) => {
      const other = entry.liftedOrder.get(child);
      return (
        other !== undefined &&
        (slot.column < other[0] ||
          (slot.column === other[0] && slot.row < other[1]))
      );
    });
    entry.liftedOrder.set(slot.cell, [slot.column, slot.row]);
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
  }

  const setSymbolLifted = (
    sceneId: string,
    position: { readonly column: number; readonly row: number },
    lifted: boolean,
  ) => {
    if (destroyed) return;
    const entry = players.get(sceneId);
    if (!entry) return;
    const slot = entry.built.symbolSlot(position.column, position.row);
    const key = `${position.column}:${position.row}`;
    if (!lifted) {
      unliftSlot(entry, key, slot);
      return;
    }
    if (!slot) return;
    liftSlot(entry, key, slot);
  };

  const captureBoundBands = (entry: ScenePlayer) => {
    for (const binding of entry.boundRigs.values()) {
      if (binding.bands.length > 0) continue;
      const root = binding.parent.children[0];
      binding.bands = root ? [...root.children] : [];
    }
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
      for (const [index, layer] of binding.layers.entries()) {
        if (layer.childId === binding.elementId) continue;
        const band = binding.bands[index];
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
    const tint = artworkTintFor(
      entry.scene,
      binding.elementId,
      binding.variantId,
      entry.built.layoutName,
      entry.built.lookId,
    );
    for (const [index, layer] of binding.layers.entries()) {
      if (layer.kind !== "artwork") continue;
      const band = binding.bands[index];
      if (!band) continue;
      for (const child of band.children) {
        if (child instanceof Mesh) child.tint = tint;
      }
    }
  };

  const detachLookBlendMeshes = (entry: ScenePlayer) => {
    const tr = entry.lookTransition;
    if (!tr) return;
    for (const pair of tr.pairs.splice(0)) {
      if (!pair.siblingMesh.destroyed) {
        pair.siblingMesh.removeFromParent();
        pair.siblingMesh.destroy();
      }
      if (!pair.baseMesh.destroyed) {
        pair.baseMesh.alpha = 1;
        pair.baseMesh.renderable = true;
      }
    }
  };

  const clearLookTransition = (entry: ScenePlayer) => {
    detachLookBlendMeshes(entry);
    entry.lookTransition = undefined;
  };

  const syncLookTransition = (entry: ScenePlayer) => {
    const tr = entry.lookTransition;
    if (!tr) return;
    const [baseAlpha, topAlpha] = lookFadeAlphas(tr.u);
    for (const pair of tr.pairs) {
      if (pair.baseMesh.destroyed || pair.siblingMesh.destroyed) continue;
      copyMeshTransform(pair.siblingMesh, pair.baseMesh);
      if (
        pair.restTexture !== undefined &&
        pair.baseMesh.texture !== pair.restTexture
      ) {
        pair.baseMesh.alpha = 1;
        pair.baseMesh.renderable = true;
        pair.siblingMesh.alpha = 0;
        pair.siblingMesh.renderable = false;
        continue;
      }
      if (pair.baseIsTop) {
        pair.siblingMesh.alpha = baseAlpha;
        pair.siblingMesh.renderable = baseAlpha > 0;
        pair.baseMesh.alpha = topAlpha;
        pair.baseMesh.renderable = topAlpha > 0;
      } else {
        pair.baseMesh.alpha = baseAlpha;
        pair.baseMesh.renderable = baseAlpha > 0;
        pair.siblingMesh.alpha = topAlpha;
        pair.siblingMesh.renderable = topAlpha > 0;
      }
    }
  };

  const attachLookBlendMeshes = (entry: ScenePlayer) => {
    const tr = entry.lookTransition;
    if (!tr) return;
    detachLookBlendMeshes(entry);
    const baseShown = shownPicturesFor(
      entry.scene.document,
      entry.motion,
      entry.built.layoutName,
      tr.baseLook,
      availableTextures,
    );
    const topShown = shownPicturesFor(
      entry.scene.document,
      entry.motion,
      entry.built.layoutName,
      tr.topLook,
      availableTextures,
    );
    const baseIsTop = entry.built.lookId === tr.topLook;
    for (const binding of entry.boundRigs.values()) {
      if (binding.rig.parts.length !== 1) continue;
      const part = binding.rig.parts[0]!;
      if (hasPackedPicture(part)) continue;
      const baseVar = baseShown.get(`element:${binding.elementId}`);
      const topVar = topShown.get(`element:${binding.elementId}`);
      if (!baseVar || !topVar || baseVar === topVar) continue;
      const otherVar = baseIsTop ? baseVar : topVar;
      const otherLook = baseIsTop ? tr.baseLook : tr.topLook;
      const otherRig = entry.motion.rigs.find(
        (rig) =>
          rig.target.kind === "element" &&
          rig.target.id === binding.elementId &&
          rig.variant.id === otherVar,
      );
      if (otherRig) {
        if (otherRig.parts.length !== 1) continue;
        const otherPart = otherRig.parts[0]!;
        if (
          hasPackedPicture(otherPart) ||
          !sameRegion(part.region, otherPart.region)
        ) {
          continue;
        }
      } else {
        const out = binding.rig.variant.crop.output;
        if (
          !sameRegion(part.region, {
            x: 0,
            y: 0,
            width: out.width,
            height: out.height,
          })
        ) {
          continue;
        }
      }
      const otherPicId = otherRig?.parts[0]?.pictureId ?? otherVar;
      const otherTex = textures.get(otherPicId);
      if (!otherTex || otherTex === Texture.EMPTY) continue;
      const restTexture = textures.get(part.pictureId);
      const otherTint = artworkTintFor(
        entry.scene,
        binding.elementId,
        otherVar,
        entry.built.layoutName,
        otherLook,
      );
      for (const [index, layer] of binding.layers.entries()) {
        if (layer.kind !== "artwork") continue;
        const band = binding.bands[index];
        const baseMesh = band?.children.find(
          (child): child is Mesh => child instanceof Mesh,
        );
        if (!band || !baseMesh) continue;
        const siblingMesh = new Mesh({
          geometry: baseMesh.geometry,
          texture: otherTex,
        });
        siblingMesh.tint = otherTint;
        copyMeshTransform(siblingMesh, baseMesh);
        const baseIdx = band.getChildIndex(baseMesh);
        band.addChildAt(siblingMesh, baseIsTop ? baseIdx : baseIdx + 1);
        tr.pairs.push({ baseMesh, siblingMesh, baseIsTop, restTexture });
      }
    }
    syncLookTransition(entry);
  };

  const beforeViewChange = (sceneId: string) => {
    if (destroyed) return;
    const entry = players.get(sceneId);
    if (!entry) return;
    detachLookBlendMeshes(entry);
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
    captureBoundBands(entry);
    attachLookBlendMeshes(entry);
    syncBoundBands(entry);
    changed();
  };

  const hooks: StageMotionHooks = {
    play(sceneId, playId, options) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      const playerId = entry.player.play(options.clip, options.start, {
        ...((options.subject.kind === "element" ||
          options.subject.kind === "symbol") && { target: options.subject }),
        ...(options.position && { position: options.position }),
        ...(options.blend !== undefined && { blend: options.blend }),
        ...(options.strength !== undefined && { strength: options.strength }),
      });
      if (playerId !== undefined) {
        if (options.subject.kind === "scene") {
          for (const [fadingId] of entry.fadingPlays) {
            entry.player.stop(fadingId, undefined, false);
          }
          entry.fadingPlays.clear();
          for (const c of entry.frontContainers) {
            if (!c.destroyed) c.alpha = 1;
          }
        }
        entry.playIds.set(playId, playerId);
        if (import.meta.env.DEV) {
          entry.playMeta?.set(playId, {
            clip: options.clip,
            start: options.start,
            idle: Boolean(options.idle),
          });
        }
      }
    },
    missingPosition(sceneId, clipName, subject) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      const matches = entry.motion.clips.filter((clip) => {
        if (clip.name !== clipName) return false;
        const clipSub = clipSubject(clip);
        return clipSub.kind === "scene"
          ? subject.kind === "scene"
          : clipSub.kind === subject.kind &&
              "id" in subject &&
              clipSub.id === subject.id;
      });
      if (matches.length !== 1) return;
      const clip = matches[0]!;
      const missing = missingGamePosition(clip, entry.clipsById);
      if (!missing || entry.warnedMissingPosition.has(clip.id)) return;
      entry.warnedMissingPosition.add(clip.id);
      console.warn(
        missing.blockId !== undefined
          ? `Scene "${sceneId}" clip "${clip.name}" (block "${missing.blockId}") needs a position from the game and got none, so the whole sequence isn't shown.`
          : `Scene "${sceneId}" clip "${clip.name}" needs a position from the game and got none, so the clip isn't shown.`,
      );
    },
    stop(sceneId, playId, time, redraw, fadeMs) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry) return;
      const playerId = entry.playIds.get(playId);
      if (playerId === undefined) return;
      entry.playIds.delete(playId);
      if (import.meta.env.DEV) entry.playMeta?.delete(playId);
      if (fadeMs !== undefined && fadeMs > 0 && time !== undefined) {
        entry.fadingPlays.set(playerId, { start: time, duration: fadeMs });
        return time + fadeMs;
      }
      entry.fadingPlays.delete(playerId);
      return entry.player.stop(playerId, time, redraw);
    },
    cutSymbolEase(sceneId, target, time) {
      if (destroyed) return undefined;
      const entry = players.get(sceneId);
      if (!entry || entry.symbolTargets.length === 0) return undefined;
      const positions: { readonly column: number; readonly row: number }[] = [];
      if ("columns" in target) {
        for (const column of target.columns) {
          for (let row = 0; row < entry.scene.grid.rows; row += 1) {
            positions.push({ column, row });
          }
        }
      } else {
        positions.push(target);
      }
      if (positions.length === 0) return undefined;
      let remaining: number | undefined;
      const total = positions.length * entry.symbolTargets.length;
      let count = 0;
      for (const pos of positions) {
        for (const symTarget of entry.symbolTargets) {
          count += 1;
          remaining = entry.player.cut(symTarget, time, pos, count === total);
        }
      }
      return { remaining };
    },
    end(sceneId, playId) {
      const entry = players.get(sceneId);
      entry?.playIds.delete(playId);
      if (import.meta.env.DEV) entry?.playMeta?.delete(playId);
    },
    clear(sceneId) {
      if (destroyed) return;
      if (sceneId !== undefined) {
        const entry = players.get(sceneId);
        if (!entry) return;
        entry.playIds.clear();
        if (import.meta.env.DEV) entry.playMeta?.clear();
        entry.fadingPlays.clear();
        clearLookTransition(entry);
        for (const c of entry.frontContainers) {
          if (!c.destroyed) c.alpha = 1;
        }
        entry.player.clear();
        return;
      }
      for (const entry of players.values()) {
        entry.playIds.clear();
        if (import.meta.env.DEV) entry.playMeta?.clear();
        entry.fadingPlays.clear();
        clearLookTransition(entry);
        for (const c of entry.frontContainers) {
          if (!c.destroyed) c.alpha = 1;
        }
        entry.player.clear();
      }
    },
    step(now) {
      if (destroyed) return;
      for (const entry of players.values()) {
        for (const [playerId, fade] of entry.fadingPlays) {
          const progress = Math.max(
            0,
            Math.min(1, (now - fade.start) / fade.duration),
          );
          const remaining = 1 - progress;
          if (remaining <= 0) {
            entry.fadingPlays.delete(playerId);
            entry.player.stop(playerId, undefined, false);
            if (entry.fadingPlays.size === 0) {
              for (const c of entry.frontContainers) {
                if (!c.destroyed) c.alpha = 1;
              }
            }
          } else {
            for (const c of entry.frontContainers) {
              if (!c.destroyed) c.alpha = remaining;
            }
          }
        }
      }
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

  const tall = (sceneId: string, elementId: string): TallClips | undefined => {
    const entry = players.get(sceneId);
    const element = entry?.scene.document.hierarchy.elements.find(
      ({ id }) => id === elementId,
    );
    if (destroyed || !entry || !element) return undefined;
    const { scene, motion, built } = entry;
    let shown: { readonly key: string; readonly variant?: string } | undefined;
    const clips = createTallClips({
      motion,
      facts: scene.motion?.clips ?? [],
      elementId,
      textures,
      view() {
        const key = `${built.layoutName} ${built.lookId ?? ""}`;
        if (shown?.key !== key) {
          const variant = shownPicturesFor(
            scene.document,
            motion,
            built.layoutName,
            built.lookId,
            availableTextures,
          ).get(`element:${elementId}`);
          shown = { key, ...(variant !== undefined && { variant }) };
        }
        return {
          variant: shown.variant,
          tintOf: (variant) =>
            artworkTintFor(
              scene,
              elementId,
              variant,
              built.layoutName,
              built.lookId,
            ),
        };
      },
      matrixOf: (rig) => pixiMatrix(variantMatrix(element, rig)),
    });
    if (clips && !entry.onReels.has(elementId)) {
      // The player lets go of what it has bound, and does not bind it again.
      beforeViewChange(sceneId);
      entry.onReels.add(elementId);
      afterViewChange(sceneId);
    }
    return clips;
  };

  return {
    hooks,
    tall,
    createClips(idle) {
      return (deps) =>
        createStageClips(
          {
            clips,
            ...(idle && { idle }),
            grids,
            motion: hooks,
          },
          deps,
        );
    },
    setSymbolLifted,
    beforeViewChange,
    afterViewChange,
    changeLook(sceneId, nextLook, applyLook, soft = false) {
      if (destroyed) {
        applyLook();
        return;
      }
      const entry = players.get(sceneId);
      if (!entry) {
        applyLook();
        return;
      }
      const prevLook = entry.built.lookId;
      const prevTransition = entry.lookTransition;
      clearLookTransition(entry);
      let nextTransition: RigLookTransition | undefined;
      if (soft) {
        if (prevTransition && nextLook === prevTransition.baseLook) {
          nextTransition = {
            baseLook: prevTransition.baseLook,
            topLook: prevTransition.topLook,
            startU: prevTransition.u,
            endU: 0,
            u: prevTransition.u,
            pairs: [],
          };
        } else if (prevTransition && nextLook === prevTransition.topLook) {
          nextTransition = {
            baseLook: prevTransition.baseLook,
            topLook: prevTransition.topLook,
            startU: prevTransition.u,
            endU: 1,
            u: prevTransition.u,
            pairs: [],
          };
        } else if (nextLook !== prevLook) {
          nextTransition = {
            baseLook: prevLook,
            topLook: nextLook,
            startU: 0,
            endU: 1,
            u: 0,
            pairs: [],
          };
        }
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
        if (rig.target.kind !== "element" || entry.onReels.has(rig.target.id)) {
          continue;
        }
        const wanted = nextShown.get(`element:${rig.target.id}`);
        if (wanted !== rig.variant.id) continue;
        const prev = entry.boundRigs.get(rig.target.id);
        if (prev?.variantId !== rig.variant.id) {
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
        captureBoundBands(entry);
        for (const binding of entry.boundRigs.values()) {
          updateArtworkTint(entry, binding);
        }
        if (nextTransition) {
          entry.lookTransition = nextTransition;
          attachLookBlendMeshes(entry);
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
      if (nextTransition) {
        entry.lookTransition = nextTransition;
        attachLookBlendMeshes(entry);
      }
      syncBoundBands(entry);
      changed();
    },
    stepLook(sceneId, progress) {
      if (destroyed) return;
      const entry = players.get(sceneId);
      if (!entry || !entry.lookTransition) return;
      if (progress >= 1) {
        clearLookTransition(entry);
      } else {
        const p = Math.max(0, Math.min(1, progress));
        const tr = entry.lookTransition;
        tr.u = tr.startU + (tr.endU - tr.startU) * p;
        syncLookTransition(entry);
      }
      changed();
    },
    ...(import.meta.env.DEV
      ? {
          inspect(sceneId: string) {
            if (destroyed) return undefined;
            const entry = players.get(sceneId);
            if (!entry) return undefined;
            const pictures: Record<string, string> = {};
            const rigTopY: Record<string, number> = {};
            const siblingMeshes = new Set<Container>(
              entry.lookTransition?.pairs.map((pair) => pair.siblingMesh) ?? [],
            );
            for (const [elementId, binding] of entry.boundRigs) {
              for (const [index, layer] of binding.layers.entries()) {
                if (layer.kind !== "artwork") continue;
                const band = binding.bands[index];
                const mesh = band?.children.find(
                  (child): child is Mesh =>
                    !siblingMeshes.has(child) && child instanceof Mesh,
                );
                if (!mesh) continue;
                let picId = mesh.texture.label ?? "";
                for (const [id, tex] of textures) {
                  if (tex === mesh.texture) {
                    picId = id;
                    break;
                  }
                }
                pictures[elementId] = picId;
                const pos = mesh.geometry.positions;
                if (pos && pos.length >= 2) {
                  let minY = Infinity;
                  for (let i = 1; i < pos.length; i += 2) {
                    const y = pos[i]!;
                    if (y < minY) minY = y;
                  }
                  if (Number.isFinite(minY)) rigTopY[elementId] = minY;
                }
                break;
              }
            }
            let particles = 0;
            const countSprites = (node: Container, alphaAcc: number) => {
              if (node.destroyed || !node.visible) return;
              const a = alphaAcc * node.alpha;
              if (a <= 0.001) return;
              if (node instanceof Sprite) {
                particles += 1;
                return;
              }
              for (const child of node.children) countSprites(child, a);
            };
            for (const container of entry.frontContainers) {
              countSprites(container, 1);
            }
            const now = clockNow();
            const clips = [...(entry.playMeta?.values() ?? [])]
              .filter((m) => !m.idle)
              .map((m) => ({
                clip: m.clip,
                elapsed: Math.max(0, now - m.start),
              }));
            return { pictures, rigTopY, particles, clips };
          },
        }
      : {}),
    drawNow(time) {
      if (destroyed) return;
      const at = time ?? clockNow();
      for (const entry of players.values()) {
        entry.player.draw(at);
        entry.player.forget(at);
        syncBoundBands(entry);
        syncLookTransition(entry);
      }
    },
    prepareGlows() {
      return [...players.values()].flatMap((entry) =>
        entry.player.prepareGlows(),
      );
    },
    prepare() {
      const textures = new Set<Texture>();
      const filters: Filter[] = [];
      if (!alphaWarmFilter && typeof document !== "undefined") {
        alphaWarmFilter = new AlphaFilter({ alpha: 0.75 });
      }
      if (alphaWarmFilter) filters.push(alphaWarmFilter);
      for (const entry of players.values()) {
        for (const tex of entry.player.prepareGlows(filters)) {
          textures.add(tex);
        }
      }
      if (!warmedMotionPaths) {
        // Dry-run symbol rigs, particles, sequences, and frames on a detached container so
        // the first real win does not pay first-use motion JIT or drawing setup costs, and
        // never play anything on the real on-screen player.
        for (const entry of players.values()) {
          if (entry.motion.clips.length === 0) continue;
          const scratchRoot = new Container();
          const scratchRest = new Container();
          scratchRoot.addChild(scratchRest);
          const scratchScene: MotionScene = {
            layout: entry.scene.document,
            pictures: entry.motionScene.pictures,
            shownPictures: entry.motionScene.shownPictures,
            view: entry.motionScene.view,
            front: () => scratchRoot,
            artwork: () => undefined,
            rig: (rig) =>
              hasRigPartTextures(rig, entry.motionScene.pictures)
                ? {
                    parent: scratchRoot,
                    rest: scratchRest,
                    layers: [
                      {
                        kind: "artwork",
                        transform: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 },
                        opacity: 1,
                        tint: "#ffffff",
                      },
                    ],
                  }
                : undefined,
          };
          const scratchPlayer = playMotion(scratchScene, entry.motion);
          try {
            let played = 0;
            for (const clip of entry.motion.clips) {
              const subject = clipSubject(clip);
              const target = subject.kind === "scene" ? undefined : subject;
              const position =
                subject.kind === "symbol"
                  ? {
                      column: played % Math.max(1, entry.scene.grid.columns),
                      row: 0,
                    }
                  : clip.kind === "effect" || clip.kind === "frames"
                    ? { column: 0, row: 0 }
                    : undefined;
              const id = scratchPlayer.play(clip.name, 0, {
                ...(target && { target }),
                ...(position && { position }),
              });
              if (id !== undefined) played += 1;
            }
            if (played > 0) {
              for (let step = 0; step < 24; step += 1) {
                scratchPlayer.draw(step * 35);
              }
              scratchPlayer.forget(1000);
              scratchPlayer.clear();
            }
          } finally {
            scratchPlayer.destroy();
            scratchRoot.destroy({ children: true });
          }
        }
        warmedMotionPaths = true;
      }
      return { textures: [...textures], filters };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      alphaWarmFilter?.destroy();
      alphaWarmFilter = undefined;
      for (const entry of players.values()) {
        entry.unsubSlotChange();
        for (const cleanup of entry.liftedCleanup.values()) cleanup();
        entry.liftedCleanup.clear();
        entry.player.destroy();
        clearLookTransition(entry);
        clearSymbolRest(entry);
        entry.playIds.clear();
        if (import.meta.env.DEV) entry.playMeta?.clear();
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
