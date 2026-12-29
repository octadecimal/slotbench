import type { Matrix } from "@slotbench/scene";
import {
  reelBoxes,
  type SymbolClipHost,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  Container,
  Graphics,
  Matrix as PixiMatrix,
  Sprite,
  Texture,
} from "pixi.js";
import {
  restBoxes,
  type Scene,
  type SceneLayout,
  type SceneElement,
  type SceneSymbolImage,
} from "../../scene/index.ts";
import { boxThrough, identity, relative } from "../../scene/matrix.ts";
import {
  DrawnElement,
  DrawnReel,
  type SymbolCellSlot,
  type SymbolLook,
} from "./drawn-part.ts";

const pixiMatrix = ({ a, b, c, d, tx, ty }: Matrix) =>
  new PixiMatrix(a, b, c, d, tx, ty);

const sameMatrix = (a: PixiMatrix, b: PixiMatrix) =>
  a.a === b.a &&
  a.b === b.b &&
  a.c === b.c &&
  a.d === b.d &&
  a.tx === b.tx &&
  a.ty === b.ty;

const smoothstep = (u: number) => u * u * (3 - 2 * u);

function lerpHexTint(from: string, to: string, t: number): number {
  const a = Number.parseInt(from.slice(1), 16);
  const b = Number.parseInt(to.slice(1), 16);
  const r = Math.round(
    ((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * t,
  );
  const g = Math.round(
    ((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * t,
  );
  const bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * t);
  return (r << 16) | (g << 8) | bl;
}

/** First two thirds fade the new picture in; last third fades the old one out below it. */
const lookFadeSplit = 2 / 3;

function invertible(m: Matrix) {
  const det = m.a * m.d - m.b * m.c;
  const norm = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  return Number.isFinite(det) && Math.abs(det) > 1e-12 * norm;
}

type LayoutName = "landscape" | "portrait";

export type BuiltStageScene = ReturnType<typeof buildScene>;

/** Measures both layouts before making the parts that they share. */
export function buildScene(
  scene: Scene,
  textures: ReadonlyMap<string, Texture>,
  changed: () => void,
  reelMask?: Texture,
  isPortrait = false,
  sceneId = scene.id,
  symbolHost: () => SymbolClipHost | undefined = () => undefined,
) {
  const paint = (layout: SceneLayout, id: string) => {
    const picture = layout.elementSprites.get(id);
    if (!picture) return undefined;
    const texture = textures.get(picture.imageId);
    if (!texture) throw new Error(`"${picture.imageId}" was not decoded.`);
    const node = layout.nodes.get(id)!;
    return {
      texture,
      tint: picture.tint,
      matrix: pixiMatrix(relative(node.world, picture.transform)),
    };
  };
  function measure(layout: SceneLayout) {
    const boxes = restBoxes(layout);
    const full = {
      x: 0,
      y: 0,
      width: layout.size.width,
      height: layout.size.height,
    };
    const places = new Map(
      [...boxes].map(([id, box]) => {
        const node = layout.nodes.get(id);
        if (!node) throw new Error(`"${id}" was not drawn.`);
        return [
          id,
          {
            ...box,
            scene: boxThrough(relative(node.world, identity), full),
            node,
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
  function prepareLook(wide: SceneLayout, tall?: SceneLayout) {
    const pictures = (layout: SceneLayout) =>
      new Map(
        [...layout.elementSprites.keys()].map((id) => [id, paint(layout, id)!]),
      );
    const image = ({ id, tint, transform }: SceneSymbolImage) => {
      const texture = textures.get(id);
      if (!texture) throw new Error(`"${id}" was not decoded.`);
      return { texture, tint, matrix: pixiMatrix(transform) };
    };
    return {
      landscape: pictures(wide),
      portrait: pictures(tall ?? wide),
      symbols: new Map<string, SymbolLook>(
        [...wide.symbols].map(([id, { symbol, shadow }]) => [
          id,
          {
            symbol: image(symbol),
            ...(shadow && { shadow: image(shadow) }),
          },
        ]),
      ),
    };
  }
  const normal = prepareLook(scene, scene.portrait);
  const looks = new Map(
    [...(scene.looks ?? [])].map(([id, { landscape, portrait }]) => [
      id,
      prepareLook(landscape, portrait),
    ]),
  );
  let look = normal;
  type PreparedLook = typeof normal;
  interface LookTransition {
    readonly base: PreparedLook;
    readonly top: PreparedLook;
    readonly startU: number;
    readonly endU: number;
    u: number;
  }
  let lookTransition: LookTransition | undefined;
  const art = new Map<string, Sprite>();
  const blendArt = new Map<string, Sprite>();
  const symbolLooks = () => look.symbols;
  const elements = new Map<string, DrawnElement>();
  const symbolSlots = new Map<string, SymbolCellSlot>();
  const symbolSlotListeners = new Set<
    (
      next: SymbolCellSlot | undefined,
      previous: SymbolCellSlot | undefined,
      column: number,
      row: number,
    ) => void
  >();
  const hasSymbolClips =
    scene.motion?.clips.some((clip) => clip.subject.kind === "symbol") ?? false;
  let liftedLayer: Container | undefined;
  const slotKey = (column: number, row: number) => `${column}:${row}`;
  const updates = {
    landscape: [] as (() => void)[],
    portrait: [] as (() => void)[],
  };

  const cellHeight = scene.grid.opening.height / scene.grid.rows;
  let above = 1;
  let below = 0;
  for (const layout of [
    scene,
    ...[...(scene.looks?.values() ?? [])].map(({ landscape }) => landscape),
  ]) {
    for (const { symbol, shadow } of layout.symbols.values()) {
      for (const image of shadow ? [symbol, shadow] : [symbol]) {
        const box = boxThrough(image.transform, {
          x: 0,
          y: 0,
          width: image.width,
          height: image.height,
        });
        above = Math.max(
          above,
          Math.ceil((box.y + box.height) / cellHeight + 0.5),
        );
        below = Math.max(below, Math.ceil(-box.y / cellHeight - 0.5));
      }
    }
  }

  function build(
    element: SceneElement,
    portraitElement: SceneElement | undefined,
    parent: string | undefined,
  ): Container {
    const { id, kind, children } = element;
    const first = landscape.place(id);
    const reelGrid =
      kind === "reels" && first.grid.symbols.size > 0
        ? { ...first.grid, stripPadding: { above, below } }
        : first.grid;
    const container = new Container();
    for (const child of children
      .map((child, i) => build(child, portraitElement?.children[i], id))
      .toReversed()) {
      container.addChild(child);
    }

    if (normal.landscape.has(id) || normal.portrait.has(id)) {
      const sprite = new Sprite();
      art.set(id, sprite);
      container.addChild(sprite);
    }

    const shadowLayer = new Container();
    const reelLayer = new Container();
    const liftLayer =
      kind === "reels" && hasSymbolClips ? new Container() : undefined;
    if (liftLayer) liftedLayer = liftLayer;
    const registerCell = hasSymbolClips
      ? (slot: SymbolCellSlot) => {
          const key = slotKey(slot.column, slot.row);
          const previous = symbolSlots.get(key);
          symbolSlots.set(key, slot);
          if (previous !== slot) {
            for (const listener of symbolSlotListeners) {
              listener(slot, previous, slot.column, slot.row);
            }
          }
          return () => {
            if (symbolSlots.get(key) === slot) {
              symbolSlots.delete(key);
              for (const listener of symbolSlotListeners) {
                listener(undefined, slot, slot.column, slot.row);
              }
              symbolHost()?.stopSymbolClips(
                sceneId,
                { column: slot.column, row: slot.row },
                undefined,
                true,
              );
            }
          };
        }
      : undefined;
    const reels =
      kind === "reels"
        ? reelBoxes(first.grid).map((rest, column) => {
            const shadows = new Container();
            const cells = new Container();
            shadowLayer.addChild(shadows);
            reelLayer.addChild(cells);
            return new DrawnReel(cells, rest, changed, symbolLooks, shadows, {
              sceneId,
              column,
              symbolHost,
              ...(registerCell && { registerCell }),
            });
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

    const findPart = (name: string) => {
      let level: readonly SceneElement[] = children;
      while (level.length > 0) {
        const matches = level.filter((child) => child.name === name);
        if (matches.length === 1) return elements.get(matches[0]!.id);
        if (matches.length > 1) return undefined;
        level = level.flatMap((child) => child.children);
      }
      return undefined;
    };

    const part = new DrawnElement(
      sceneId,
      id,
      container,
      first.own,
      changed,
      reelGrid,
      reels,
      kind !== "overlay",
      symbolLooks,
      symbolHost,
      findPart,
    );
    if (liftLayer) container.addChild(liftLayer);
    elements.set(id, part);

    const prepare = (measured: typeof landscape, current: SceneElement) => {
      const {
        own,
        scene: sceneBox,
        grid,
        node,
        mask: matrix,
      } = measured.place(id);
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
      const reelRest = { x: 0, y: 0, opacity: 1, visible: true };
      return () => {
        container.scale.set(scaleX, scaleY);
        container.rotation = rotation;
        if (mask instanceof Sprite && matrix) mask.setFromMatrix(matrix);
        // The reels and their mask keep their own landscape coordinates.
        part.grid = kind === "reels" ? reelGrid : grid;
        part.setRest(kind === "reels" ? first.own : own, rest, sceneBox);
        for (const reel of reels) reel.setRest(reel.rest, reelRest, sceneBox);
      };
    };
    updates.landscape.push(prepare(landscape, element));
    if (portrait && portraitElement)
      updates.portrait.push(prepare(portrait, portraitElement));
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
  const fronts = new Map<string, Container>();
  let screenFront: Container | undefined;
  const rigParents = new Map<string, Container>();
  const currentSceneLayout = () =>
    current === "portrait" && portrait ? portrait.layout : scene;
  const syncFront = (id: string, front: Container) => {
    const node = currentSceneLayout().nodes.get(id);
    if (!node || !invertible(node.world)) {
      front.visible = false;
      return;
    }
    front.visible = true;
    front.setFromMatrix(pixiMatrix(node.world).invert());
  };
  const detachBlend = (id: string) => {
    const overlay = blendArt.get(id);
    if (!overlay) return;
    overlay.removeFromParent();
    overlay.texture = Texture.EMPTY;
  };
  const clearTransition = () => {
    if (!lookTransition) return false;
    lookTransition = undefined;
    for (const id of blendArt.keys()) detachBlend(id);
    return true;
  };
  const applyTransition = (layout: LayoutName) => {
    const active = lookTransition;
    if (!active) return;
    const u = Math.min(1, Math.max(0, active.u));
    const topAlpha = u >= lookFadeSplit ? 1 : smoothstep(u / lookFadeSplit);
    const baseAlpha =
      u <= lookFadeSplit
        ? 1
        : 1 - smoothstep((u - lookFadeSplit) / (1 - lookFadeSplit));
    const tintShare = smoothstep(u);

    for (const [id, sprite] of art) {
      const basePic = active.base[layout].get(id);
      const topPic = active.top[layout].get(id);
      if (!basePic && !topPic) {
        sprite.visible = false;
        sprite.alpha = 1;
        detachBlend(id);
        continue;
      }
      if (basePic && !topPic) {
        sprite.texture = basePic.texture;
        sprite.tint = basePic.tint;
        sprite.setFromMatrix(basePic.matrix);
        sprite.alpha = 1 - tintShare;
        sprite.visible = sprite.alpha > 0;
        detachBlend(id);
        continue;
      }
      if (!basePic && topPic) {
        sprite.texture = topPic.texture;
        sprite.tint = topPic.tint;
        sprite.setFromMatrix(topPic.matrix);
        sprite.alpha = tintShare;
        sprite.visible = sprite.alpha > 0;
        detachBlend(id);
        continue;
      }
      if (
        basePic!.texture === topPic!.texture &&
        sameMatrix(basePic!.matrix, topPic!.matrix)
      ) {
        sprite.texture = basePic!.texture;
        sprite.setFromMatrix(basePic!.matrix);
        sprite.alpha = 1;
        sprite.visible = true;
        sprite.tint =
          basePic!.tint === topPic!.tint
            ? basePic!.tint
            : lerpHexTint(basePic!.tint, topPic!.tint, tintShare);
        detachBlend(id);
        continue;
      }
      sprite.texture = basePic!.texture;
      sprite.tint = basePic!.tint;
      sprite.setFromMatrix(basePic!.matrix);
      sprite.alpha = baseAlpha;
      sprite.visible = baseAlpha > 0;
      if (topAlpha <= 0) {
        detachBlend(id);
        continue;
      }
      let overlay = blendArt.get(id);
      if (!overlay) {
        overlay = new Sprite();
        blendArt.set(id, overlay);
      }
      const parent = sprite.parent;
      if (parent) {
        const at = parent.getChildIndex(sprite) + 1;
        if (overlay.parent !== parent) {
          parent.addChildAt(overlay, at);
        } else if (parent.getChildIndex(overlay) !== at) {
          parent.setChildIndex(overlay, at);
        }
      }
      overlay.texture = topPic!.texture;
      overlay.tint = topPic!.tint;
      overlay.setFromMatrix(topPic!.matrix);
      overlay.alpha = topAlpha;
      overlay.visible = true;
      overlay.renderable = sprite.renderable;
    }
  };
  const applyLook = (layout: LayoutName) => {
    if (lookTransition) {
      applyTransition(layout);
      return;
    }
    for (const [id, sprite] of art) {
      const picture = look[layout].get(id);
      sprite.visible = picture !== undefined;
      sprite.alpha = 1;
      if (!picture) continue;
      sprite.texture = picture.texture;
      sprite.tint = picture.tint;
      sprite.setFromMatrix(picture.matrix);
    }
  };
  let current: LayoutName | undefined;
  let lookId: string | undefined;
  /** Gives every part its new rest, and returns whether anything changed. */
  const turn = (tall: boolean) => {
    const next = tall && portrait ? "portrait" : "landscape";
    if (current === next) return false;
    current = next;
    for (const apply of updates[next]) apply();
    applyLook(next);
    for (const [id, front] of fronts) syncFront(id, front);
    return true;
  };
  turn(isPortrait);
  return {
    container,
    elements,
    art,
    turn,
    setLook(id: string | undefined) {
      const next = id === undefined ? normal : looks.get(id);
      if (!next) return;
      const wasTransitioning = clearTransition();
      if (next === look && !wasTransitioning) return;
      look = next;
      lookId = id;
      applyLook(current!);
      for (const part of elements.values()) part.lookChanged();
      changed();
    },
    startLook(id: string | undefined) {
      const target = id === undefined ? normal : looks.get(id);
      if (!target) return;
      if (lookTransition) {
        if (target === lookTransition.base) {
          lookTransition = {
            base: lookTransition.base,
            top: lookTransition.top,
            startU: lookTransition.u,
            endU: 0,
            u: lookTransition.u,
          };
        } else if (target === lookTransition.top) {
          lookTransition = {
            base: lookTransition.base,
            top: lookTransition.top,
            startU: lookTransition.u,
            endU: 1,
            u: lookTransition.u,
          };
        } else {
          const from =
            lookTransition.u >= 0.5 ? lookTransition.top : lookTransition.base;
          clearTransition();
          lookTransition = {
            base: from,
            top: target,
            startU: 0,
            endU: 1,
            u: 0,
          };
        }
      } else {
        if (target === look) return;
        lookTransition = {
          base: look,
          top: target,
          startU: 0,
          endU: 1,
          u: 0,
        };
      }
      look = target;
      lookId = id;
      applyTransition(current!);
      for (const part of elements.values()) part.lookChanged();
      changed();
    },
    stepLook(progress: number) {
      if (!lookTransition) return;
      if (progress >= 1) {
        clearTransition();
        applyLook(current!);
        changed();
        return;
      }
      lookTransition.u =
        lookTransition.startU +
        (lookTransition.endU - lookTransition.startU) * progress;
      applyTransition(current!);
      changed();
    },
    activeBlendIds(): string[] {
      const ids: string[] = [];
      for (const [id, sprite] of blendArt) {
        if (sprite.parent !== null) ids.push(id);
      }
      return ids;
    },
    dispose() {
      clearTransition();
      for (const sprite of blendArt.values()) {
        if (!sprite.destroyed) sprite.destroy();
      }
      blendArt.clear();
    },
    /** Restores an artwork sprite's local transform to its current look/layout rest matrix. */
    resetArtTransform(id: string) {
      const sprite = art.get(id);
      const picture = look[current!].get(id);
      if (sprite && picture) sprite.setFromMatrix(picture.matrix);
    },
    /** Tells who listens. Call it after a turn, once the scene also has its new size. */
    layoutChanged() {
      for (const part of elements.values()) part.layoutChanged();
    },
    get layout() {
      return currentSceneLayout();
    },
    get layoutName(): LayoutName {
      return current!;
    },
    get lookId(): string | undefined {
      return lookId;
    },
    symbolSlot(column: number, row: number): SymbolCellSlot | undefined {
      return symbolSlots.get(slotKey(column, row));
    },
    onSymbolSlotChange(
      listener: (
        next: SymbolCellSlot | undefined,
        previous: SymbolCellSlot | undefined,
        column: number,
        row: number,
      ) => void,
    ): () => void {
      symbolSlotListeners.add(listener);
      return () => {
        symbolSlotListeners.delete(listener);
      };
    },
    symbolLook(id: string): SymbolLook | undefined {
      return look.symbols.get(id);
    },
    get liftedLayer(): Container | undefined {
      return liftedLayer;
    },
    /** Lazily creates the effect slot directly in front of an element, or the screen. */
    frontContainer(elementId?: string): Container | undefined {
      if (elementId === undefined) {
        if (!screenFront) {
          screenFront = new Container();
          container.addChild(screenFront);
        }
        return screenFront;
      }
      const part = elements.get(elementId);
      if (!part) return undefined;
      let front = fronts.get(elementId);
      if (!front) {
        const node = currentSceneLayout().nodes.get(elementId);
        if (!node || !invertible(node.world)) return undefined;
        front = new Container();
        part.container.addChild(front);
        fronts.set(elementId, front);
        syncFront(elementId, front);
      }
      return front.visible ? front : undefined;
    },
    /** Lazily creates the rig parent directly behind attached nodes for an element. */
    rigParent(
      elementId: string,
      afterChild?: Container,
    ): Container | undefined {
      const part = elements.get(elementId);
      if (!part) return undefined;
      let parent = rigParents.get(elementId);
      if (!parent) {
        parent = new Container();
        const at = afterChild
          ? part.container.children.indexOf(afterChild)
          : -1;
        // Insert right after the element's own art / replaced children, behind `#attached`.
        const index =
          at >= 0 ? at + 1 : Math.max(0, part.container.children.length - 1);
        part.container.addChildAt(parent, index);
        rigParents.set(elementId, parent);
      }
      return parent;
    },
  };
}
