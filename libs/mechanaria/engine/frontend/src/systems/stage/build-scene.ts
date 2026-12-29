import type { Matrix } from "@slotbench/scene";
import {
  reelBoxes,
  type SymbolClipHost,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  Container,
  Graphics,
  Matrix as PixiMatrix,
  Rectangle,
  RenderLayer,
  Sprite,
  type Texture,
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

function invertible(m: Matrix) {
  const det = m.a * m.d - m.b * m.c;
  const norm = m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d;
  return Number.isFinite(det) && Math.abs(det) > 1e-12 * norm;
}

interface LocalBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function maskContentBox(texture: Texture): LocalBox {
  const { width, height } = texture;
  const resource: unknown = texture.source.resource;
  if (!(resource instanceof Uint8Array) || resource.length < width * height * 4)
    return { x: 0, y: 0, width, height };
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (resource[row + x * 4]! > 0) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX || maxY < minY) return { x: 0, y: 0, width, height };
  return { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 };
}

function unionBox(a: LocalBox, b: LocalBox): LocalBox {
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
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
            maskMatrix:
              layout.reelClip &&
              relative(node.world, layout.reelClip.transform),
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
  const art = new Map<string, Sprite>();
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
  const hasReelClips = (() => {
    const doc = scene.motion?.document;
    if (!doc) return false;
    if (scene.motion?.clips.some((clip) => clip.subject.kind === "symbol"))
      return true;
    const byId = new Map(doc.clips.map((c) => [c.id, c]));
    const hitsReels = (
      c: (typeof doc.clips)[number] | undefined,
      place?: { readonly kind: string },
    ) => {
      if (!c) return false;
      if (c.kind === "movement") return c.target.kind === "symbol";
      if (
        c.kind === "effect" &&
        (c.recipe.kind === "glow" || c.recipe.kind === "sheen")
      ) {
        const p = place ?? c.place;
        return p.kind === "reel" || p.kind === "game";
      }
      return false;
    };
    return doc.clips.some((clip) =>
      clip.kind === "sequence"
        ? clip.blocks.some((b) => hitsReels(byId.get(b.clipId), b.place))
        : hitsReels(clip),
    );
  })();
  let liftedLayer: Container | undefined;
  let reelGlowLayer: RenderLayer | undefined;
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
    const glowLayer =
      kind === "reels" && hasReelClips ? new RenderLayer() : undefined;
    if (glowLayer) reelGlowLayer = glowLayer;
    const reelLayer = new Container();
    const liftLayer =
      kind === "reels" && hasReelClips ? new Container() : undefined;
    if (liftLayer) liftedLayer = liftLayer;
    const registerCell = hasReelClips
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
    const maskLocalBox =
      mask instanceof Sprite && reelMask ? maskContentBox(reelMask) : undefined;
    let strips: Container | undefined;
    if (mask) {
      strips = new Container({ mask });
      if (mask instanceof Sprite) container.addChild(mask);
      else strips.addChild(mask);
      if (glowLayer) strips.addChild(shadowLayer, glowLayer, reelLayer);
      else strips.addChild(shadowLayer, reelLayer);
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
        maskMatrix,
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
        if (mask instanceof Sprite && matrix) {
          mask.setFromMatrix(matrix);
          if (strips && maskMatrix && maskLocalBox) {
            // Fix the AlphaMask filter surface to the reel mask's actual opening so lights
            // or moving symbols never grow the masked container and trigger a new surface.
            const box = unionBox(
              first.grid.opening,
              boxThrough(maskMatrix, maskLocalBox),
            );
            const x0 = Math.floor(box.x) - 1;
            const y0 = Math.floor(box.y) - 1;
            strips.boundsArea = new Rectangle(
              x0,
              y0,
              Math.ceil(box.x + box.width) - x0 + 1,
              Math.ceil(box.y + box.height) - y0 + 1,
            );
          }
        }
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
  const applyLook = (layout: LayoutName) => {
    for (const [id, sprite] of art) {
      const picture = look[layout].get(id);
      sprite.visible = picture !== undefined;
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
      if (!next || next === look) return;
      look = next;
      lookId = id;
      applyLook(current!);
      for (const part of elements.values()) part.lookChanged();
      changed();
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
    get reelGlowLayer(): RenderLayer | undefined {
      return reelGlowLayer;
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
