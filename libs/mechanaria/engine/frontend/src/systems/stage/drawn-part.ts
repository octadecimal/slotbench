import type { Json } from "mechanaria-engine-core/contract";
import {
  reelOf,
  reelTravel,
  removed,
  type Box,
  type DrawingNode,
  type Pose,
  type ReelGrid,
  type ReelPart,
  type Shape,
  type StageElement,
  type StagePart,
  type SymbolClipOptions,
  type SymbolClipResult,
  type SymbolClipHost,
  type SymbolNode,
  type TextLook,
  type TextNode,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  Container,
  Graphics,
  Matrix,
  Sprite,
  Text,
  type Texture,
} from "pixi.js";

export interface SymbolImageLook {
  readonly texture: Texture;
  readonly tint: string;
  readonly matrix: Matrix;
}

export interface SymbolLook {
  readonly symbol: SymbolImageLook;
  readonly shadow?: SymbolImageLook;
}

interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

/** The rest box in canvas pixels, starting at its local top left and going clockwise. */
export type CanvasCorners = readonly [
  CanvasPoint,
  CanvasPoint,
  CanvasPoint,
  CanvasPoint,
];

export interface SymbolCellSlot {
  readonly column: number;
  readonly row: number;
  readonly center: { readonly x: number; readonly y: number };
  readonly cell: Container;
  readonly rigParent: Container;
  readonly shown: () => string | undefined;
  readonly restFor: (key: string) => Container;
  readonly clearRest: () => void;
  readonly setLifted: (lifted: boolean) => void;
  readonly syncReelTransform: () => void;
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

export interface DrawnReelOptions {
  readonly sceneId: string;
  readonly column: number;
  readonly symbolHost: () => SymbolClipHost | undefined;
  readonly registerCell: (slot: SymbolCellSlot) => () => void;
  readonly liftCell: (
    column: number,
    row: number,
    cell: Container,
    lifted: boolean,
  ) => void;
}

/** An element or a reel that is drawn by a Pixi container. */
export class DrawnPart implements StagePart {
  readonly container: Container;
  readonly #changed: () => void;
  readonly #symbols: () => ReadonlyMap<string, SymbolLook>;
  readonly #symbolNodes = new Set<() => void>();
  readonly #liftedSync = new Set<() => void>();
  readonly #shadowContainer: Container | undefined;
  readonly #reelOptions: DrawnReelOptions | undefined;
  readonly #sceneId: string;
  readonly #symbolHost: () => SymbolClipHost | undefined;
  #rest: Box;
  #atRest: Pose = { x: 0, y: 0, opacity: 1, visible: true };
  #visibility: "trigger" | "module" | undefined;
  pose: Pose = this.#atRest;
  readonly #attached = new Container();
  readonly #listeners = new Set<() => void>();

  constructor(
    container: Container,
    rest: Box,
    changed: () => void,
    symbols: () => ReadonlyMap<string, SymbolLook>,
    shadowContainer?: Container,
    reelOptions?: DrawnReelOptions,
    sceneId = "",
    symbolHost: () => SymbolClipHost | undefined = () => undefined,
  ) {
    this.container = container;
    this.#changed = changed;
    this.#symbols = symbols;
    this.#shadowContainer = shadowContainer;
    this.#reelOptions = reelOptions;
    this.#sceneId = reelOptions?.sceneId ?? sceneId;
    this.#symbolHost = reelOptions?.symbolHost ?? symbolHost;
    this.#rest = rest;
    container.addChild(this.#attached);
  }

  get rest() {
    return this.#rest;
  }
  get visibleAtRest() {
    return this.#atRest.visible;
  }
  setRest(rest: Box, atRest: Pose) {
    this.#rest = rest;
    this.#atRest = atRest;
    if (!this.#visibility)
      this.pose = { ...this.pose, visible: atRest.visible };
    this.#apply();
  }
  onLayout(listener: () => void) {
    this.#listeners.add(listener);
    return () => void this.#listeners.delete(listener);
  }
  layoutChanged() {
    // A copy, so that a listener that leaves and joins again is not told forever.
    for (const listener of [...this.#listeners]) {
      if (this.#listeners.has(listener)) listener();
    }
  }
  lookChanged() {
    for (const refresh of this.#symbolNodes) refresh();
  }

  move(x: number, y: number) {
    this.pose = { ...this.pose, x, y };
    this.#apply();
  }
  fade(opacity: number) {
    this.pose = { ...this.pose, opacity };
    this.#apply();
  }
  show(visible: boolean, byTrigger = false) {
    this.#visibility = byTrigger ? "trigger" : "module";
    this.pose = { ...this.pose, visible };
    this.#apply();
  }
  resetVisibility() {
    if (this.#visibility !== "trigger") return;
    this.#visibility = undefined;
    this.pose = { ...this.pose, visible: this.visibleAtRest };
    this.#apply();
  }
  #apply() {
    const { x, y, opacity, visible } = this.pose;
    this.container.position.set(this.#atRest.x + x, this.#atRest.y + y);
    this.container.alpha = this.#atRest.opacity * opacity;
    this.container.visible = visible;
    if (this.#shadowContainer) {
      this.#shadowContainer.position.set(
        this.#atRest.x + x,
        this.#atRest.y + y,
      );
      this.#shadowContainer.alpha = this.#atRest.opacity * opacity;
      this.#shadowContainer.visible = visible;
    }
    for (const sync of this.#liftedSync) sync();
    this.#changed();
  }

  attachText({ size, color, align = "center", within }: TextLook): TextNode {
    const side = { left: 0, center: 0.5, right: 1 }[align];
    const text = new Text({
      // Without words there is nothing to draw, also not after the graphics were lost.
      visible: false,
      anchor: { x: side, y: 0.5 },
      // Letters stay sharp on a large window.
      resolution: 2,
      style: {
        fontFamily: "system-ui, sans-serif",
        fontWeight: "bold",
        fontSize: size,
        fill: color,
      },
    });
    const fit = () => {
      const { x, y, width, height } =
        typeof within === "function"
          ? within(this.rest)
          : (within ?? this.rest);
      text.position.set(x + width * side, y + height / 2);
      text.scale.set(1);
      text.scale.set(Math.min(1, width / text.width, height / text.height));
      this.#changed();
    };
    const remove = this.#attach(text);
    const leave = typeof within === "object" ? undefined : this.onLayout(fit);
    return {
      write: (words) => {
        if (text.destroyed) throw removed("text");
        text.text = words;
        text.visible = words !== "";
        fit();
      },
      remove() {
        leave?.();
        remove();
      },
    };
  }

  attachDrawing(): DrawingNode {
    const graphics = new Graphics();
    return {
      draw: (shapes) => {
        if (graphics.destroyed) throw removed("drawing");
        graphics.clear();
        for (const shape of shapes) drawShape(graphics, shape);
        this.#changed();
      },
      remove: this.#attach(graphics),
    };
  }

  attachSymbol(
    center: { readonly x: number; readonly y: number },
    row?: number,
  ): SymbolNode {
    const symbolSprite = new Sprite({ visible: false });
    const shadowSprite = new Sprite({ visible: false });
    const reelOptions = this.#reelOptions;
    const position =
      reelOptions && row !== undefined && Number.isInteger(row) && row >= 0
        ? { column: reelOptions.column, row }
        : undefined;
    let homeSlot: Container | undefined;
    let cellContainer: Container | undefined;
    let rigParent: Container | undefined;
    let slot: Container | undefined;
    if (this.#shadowContainer) {
      this.#shadowContainer.addChild(shadowSprite);
      if (position) {
        homeSlot = new Container();
        cellContainer = new Container();
        rigParent = new Container();
        cellContainer.addChild(symbolSprite, rigParent);
        homeSlot.addChild(cellContainer);
        this.#attached.addChild(homeSlot);
      } else {
        this.#attached.addChild(symbolSprite);
      }
    } else {
      slot = new Container();
      slot.addChild(shadowSprite, symbolSprite);
      this.#attached.addChild(slot);
    }
    let isRemoved = false;
    let shown: string | undefined;
    let isLifted = false;
    const hiddenByRigs = new Set<string>();
    const restHandles = new Map<string, CellRestHandle>();
    const syncSpriteRenderable = () => {
      if (!symbolSprite.destroyed) {
        symbolSprite.renderable = hiddenByRigs.size === 0;
      }
    };
    const syncReelTransform = () => {
      if (!isLifted || !cellContainer || cellContainer.destroyed) return;
      cellContainer.position.set(this.container.x, this.container.y);
      cellContainer.alpha = this.container.alpha;
      cellContainer.visible = this.container.visible;
    };
    const setLifted = (lifted: boolean) => {
      if (
        !position ||
        !reelOptions ||
        !homeSlot ||
        !cellContainer ||
        isRemoved ||
        lifted === isLifted
      ) {
        return;
      }
      isLifted = lifted;
      if (lifted) {
        reelOptions.liftCell(
          position.column,
          position.row,
          cellContainer,
          true,
        );
        this.#liftedSync.add(syncReelTransform);
        syncReelTransform();
      } else {
        this.#liftedSync.delete(syncReelTransform);
        reelOptions.liftCell(
          position.column,
          position.row,
          cellContainer,
          false,
        );
        if (!homeSlot.destroyed && !cellContainer.destroyed) {
          cellContainer.position.set(0, 0);
          cellContainer.alpha = 1;
          cellContainer.visible = true;
          homeSlot.addChild(cellContainer);
        }
      }
      this.#changed();
    };
    let unregisterCell: (() => void) | undefined;
    if (position && reelOptions && cellContainer && rigParent) {
      unregisterCell = reelOptions.registerCell({
        column: position.column,
        row: position.row,
        center,
        cell: cellContainer,
        rigParent,
        shown: () => shown,
        restFor: (key) => {
          let handle = restHandles.get(key);
          if (!handle || handle.destroyed) {
            handle = new CellRestHandle((renderable) => {
              if (renderable) hiddenByRigs.delete(key);
              else hiddenByRigs.add(key);
              syncSpriteRenderable();
            });
            restHandles.set(key, handle);
          }
          return handle;
        },
        clearRest: () => {
          hiddenByRigs.clear();
          syncSpriteRenderable();
          for (const handle of restHandles.values()) {
            if (!handle.destroyed) handle.destroy();
          }
          restHandles.clear();
        },
        setLifted,
        syncReelTransform,
      });
    }
    const place = (sprite: Sprite, look: SymbolImageLook) => {
      sprite.texture = look.texture;
      sprite.tint = look.tint;
      sprite.setFromMatrix(
        new Matrix(
          look.matrix.a,
          look.matrix.b,
          look.matrix.c,
          look.matrix.d,
          center.x + look.matrix.tx,
          center.y + look.matrix.ty,
        ),
      );
      sprite.visible = true;
    };
    const refresh = () => {
      if (shown === undefined) {
        symbolSprite.visible = false;
        shadowSprite.visible = false;
      } else {
        const look = this.#symbols().get(shown)!;
        place(symbolSprite, look.symbol);
        if (look.shadow) place(shadowSprite, look.shadow);
        else shadowSprite.visible = false;
      }
    };
    this.#symbolNodes.add(refresh);
    return {
      show: (id) => {
        if (isRemoved) throw removed("symbol");
        if (id !== undefined && !this.#symbols().has(id)) {
          throw new Error(`The scene has no picture for symbol "${id}".`);
        }
        if (position && shown !== undefined && id !== shown) {
          this.#symbolHost()?.stopSymbolClips(
            this.#sceneId,
            position,
            undefined,
            true,
          );
        }
        shown = id;
        refresh();
        this.#changed();
      },
      playClip: (clip: string, options?: SymbolClipOptions) => {
        if (isRemoved) throw removed("symbol");
        const host = this.#symbolHost();
        if (!position) {
          const problem = "Only symbols in the shown grid can play clips.";
          if (host) {
            return Promise.resolve(
              host.endSymbolClip({
                scene: this.#sceneId,
                clip,
                symbol: shown ?? null,
                position: null,
                reason: "refused",
                problem,
              }),
            );
          }
          return Promise.resolve({
            clip,
            subject: {
              kind: "symbol",
              scene: this.#sceneId,
              symbol: shown ?? null,
            },
            position: null,
            play: 0,
            reason: "refused",
            problem,
          });
        }
        if (!host) {
          return Promise.resolve({
            clip,
            subject: {
              kind: "symbol",
              scene: this.#sceneId,
              symbol: shown ?? null,
            },
            position,
            play: 0,
            reason: "missing",
            problem: "Stage clip runner is not connected.",
          });
        }
        return host.playSymbolClip({
          scene: this.#sceneId,
          symbol: shown ?? null,
          position,
          clip,
          ...(options?.blend !== undefined && { blend: options.blend }),
          ...(options?.strength !== undefined && {
            strength: options.strength,
          }),
          ...(options?.dedupe && { dedupe: true }),
          ...(options?.onStarted && { onStarted: options.onStarted }),
          ...(options?.onMarker && { onMarker: options.onMarker }),
        });
      },
      stopClips: (clip?: string, options?: { readonly cut?: boolean }) => {
        if (isRemoved || !position) return;
        this.#symbolHost()?.stopSymbolClips(
          this.#sceneId,
          position,
          clip,
          options?.cut,
        );
      },
      remove: () => {
        if (isRemoved) return;
        if (position) {
          this.#symbolHost()?.stopSymbolClips(
            this.#sceneId,
            position,
            undefined,
            true,
          );
        }
        setLifted(false);
        isRemoved = true;
        this.#symbolNodes.delete(refresh);
        this.#liftedSync.delete(syncReelTransform);
        unregisterCell?.();
        for (const handle of restHandles.values()) {
          if (!handle.destroyed) handle.destroy();
        }
        restHandles.clear();
        if (slot) slot.destroy({ children: true });
        else if (homeSlot && cellContainer) {
          if (!cellContainer.destroyed)
            cellContainer.destroy({ children: true });
          if (!homeSlot.destroyed) homeSlot.destroy({ children: true });
          if (!shadowSprite.destroyed) shadowSprite.destroy();
        } else {
          if (!symbolSprite.destroyed) symbolSprite.destroy();
          if (!shadowSprite.destroyed) shadowSprite.destroy();
        }
        this.#changed();
      },
    };
  }

  /** Returns how to remove it. */
  #attach(node: Text | Graphics) {
    this.#attached.addChild(node);
    return () => {
      if (node.destroyed) return;
      node.destroy();
      this.#changed();
    };
  }

  /** Whether a point of `root` is on its rest box, while it is shown there. */
  isAt(root: Container, x: number, y: number): boolean {
    if (!this.#isShownIn(root)) return false;
    const point = this.container.toLocal({ x, y }, root);
    return (
      point.x >= this.rest.x &&
      point.x < this.rest.x + this.rest.width &&
      point.y >= this.rest.y &&
      point.y < this.rest.y + this.rest.height
    );
  }

  corners(root: Container): CanvasCorners | undefined {
    if (!this.#isShownIn(root)) return undefined;
    const { x, y, width, height } = this.rest;
    const at = (x: number, y: number) => root.toLocal({ x, y }, this.container);
    return [
      at(x, y),
      at(x + width, y),
      at(x + width, y + height),
      at(x, y + height),
    ];
  }

  #isShownIn(root: Container): boolean {
    let above: Container | null = this.container;
    while (above && above !== root) {
      if (!above.visible) return false;
      above = above.parent;
    }
    return above === root;
  }
}

export class DrawnReel extends DrawnPart implements ReelPart {
  readonly #travel = reelTravel((x, y) => super.move(x, y));
  override move(x: number, y: number) {
    this.#travel.move(x, y);
  }
  readonly roll = this.#travel.roll;
  readonly onRoll = this.#travel.onRoll;
}

export class DrawnElement extends DrawnPart implements StageElement {
  grid: ReelGrid;
  readonly pickable: boolean;
  readonly #sceneId: string;
  readonly #id: string;
  readonly #reels: readonly DrawnReel[];
  readonly #symbolHost: () => SymbolClipHost | undefined;

  constructor(
    sceneId: string,
    id: string,
    container: Container,
    rest: Box,
    changed: () => void,
    grid: ReelGrid,
    reels: readonly DrawnReel[],
    pickable: boolean,
    symbols: () => ReadonlyMap<string, SymbolLook>,
    symbolHost: () => SymbolClipHost | undefined,
  ) {
    super(
      container,
      rest,
      changed,
      symbols,
      undefined,
      undefined,
      sceneId,
      symbolHost,
    );
    this.#sceneId = sceneId;
    this.#id = id;
    this.#symbolHost = symbolHost;
    this.grid = grid;
    this.#reels = reels;
    this.pickable = pickable;
  }
  reel(column: number) {
    return reelOf(this.#id, this.#reels, column);
  }
  endSymbolClip(request: {
    readonly clip: string;
    readonly symbol: string | null;
    readonly position: Json;
    readonly reason: "missing" | "refused";
    readonly problem: string;
  }): SymbolClipResult {
    const host = this.#symbolHost();
    if (host) return host.endSymbolClip({ scene: this.#sceneId, ...request });
    return {
      clip: request.clip,
      subject: {
        kind: "symbol",
        scene: this.#sceneId,
        symbol: request.symbol,
      },
      position: request.position,
      play: 0,
      reason: request.reason,
      problem: request.problem,
    };
  }
  override layoutChanged() {
    super.layoutChanged();
    for (const reel of this.#reels) reel.layoutChanged();
  }
  override lookChanged() {
    super.lookChanged();
    for (const reel of this.#reels) reel.lookChanged();
  }
}

function drawShape(graphics: Graphics, shape: Shape) {
  const { fill, line, lineWidth = 1, opacity = 1 } = shape;
  switch (shape.shape) {
    case "rectangle": {
      const { x, y, width, height, corner = 0 } = shape;
      graphics.roundRect(x, y, width, height, corner);
      break;
    }
    case "ellipse": {
      const { x, y, width, height } = shape;
      graphics.ellipse(x + width / 2, y + height / 2, width / 2, height / 2);
      break;
    }
    case "polygon":
      graphics.poly(shape.points.map(({ x, y }) => ({ x, y })));
  }
  if (fill) graphics.fill({ color: fill, alpha: opacity });
  if (line) graphics.stroke({ color: line, width: lineWidth, alpha: opacity });
}
