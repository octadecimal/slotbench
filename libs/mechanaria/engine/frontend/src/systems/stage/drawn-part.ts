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
  type ShapeOpening,
  type StageElement,
  type StagePart,
  type SymbolNode,
  type TextLook,
  type TextNode,
  type TextRoom,
} from "mechanaria-engine-core/systems/frontend/stage";
import { BoxLayer } from "./draw-boxes.ts";
import {
  CanvasTextMetrics,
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

/** An element or a reel that is drawn by a Pixi container. */
export class DrawnPart implements StagePart {
  readonly container: Container;
  readonly #changed: () => void;
  readonly #symbols: () => ReadonlyMap<string, SymbolLook>;
  readonly #symbolNodes = new Set<() => void>();
  readonly #shadowContainer: Container | undefined;
  #rest: Box;
  #scene: Box;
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
    scene: Box = rest,
  ) {
    this.container = container;
    this.#changed = changed;
    this.#symbols = symbols;
    this.#shadowContainer = shadowContainer;
    this.#rest = rest;
    this.#scene = scene;
    container.addChild(this.#attached);
  }

  get rest() {
    return this.#rest;
  }
  get scene() {
    return this.#scene;
  }
  get visibleAtRest() {
    return this.#atRest.visible;
  }
  setRest(rest: Box, atRest: Pose, scene: Box = rest) {
    this.#rest = rest;
    this.#scene = scene;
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
    let factor = 1;
    const fit = () => {
      const { x, y, width, height } =
        typeof within === "function"
          ? within(this.rest)
          : (within ?? this.rest);
      text.position.set(x + width * side, y + height / 2);
      text.scale.set(1);
      text.scale.set(
        Math.min(1, width / text.width, height / text.height) * factor,
      );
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
      scale: (next) => {
        if (text.destroyed) throw removed("text");
        factor = next;
        fit();
      },
      maxScale: (words, room?: number | TextRoom) => {
        if (text.destroyed) throw removed("text");
        const { width, height } =
          typeof within === "function"
            ? within(this.rest)
            : (within ?? this.rest);
        const measured = CanvasTextMetrics.measureText(words, text.style);
        const w = Math.max(1, measured.width);
        const h = Math.max(1, measured.height);
        const fitScale = Math.min(1, width / w, height / h);
        const glyph = measureGlyphs(words, text.style, measured);
        const baselineOffset = measured.fontProperties.ascent - h / 2;
        const inkAbove = Math.max(1, glyph.ascent - baselineOffset);
        const inkBelow = Math.max(1, baselineOffset + glyph.descent);
        const inkW = Math.max(w, glyph.width);
        const maxW =
          typeof room === "object" && room.width !== undefined
            ? Math.min(width, room.width)
            : width;
        const limits = [maxW / inkW];
        if (typeof room === "number") {
          limits.push(room / (inkAbove + inkBelow));
        } else if (room) {
          if (room.above !== undefined) limits.push(room.above / inkAbove);
          if (room.below !== undefined) limits.push(room.below / inkBelow);
          if (room.above === undefined && room.below === undefined) {
            limits.push(height / h);
          }
        } else {
          limits.push(height / h);
        }
        const allowed = Math.min(...limits);
        return fitScale > 0 ? Math.max(1, allowed / fitScale) : 1;
      },
      remove() {
        leave?.();
        remove();
      },
    };
  }

  attachDrawing(): DrawingNode {
    const layer = new BoxLayer(drawShape);
    this.#attached.addChild(layer.container);
    let destroyed = false;
    return {
      draw: (shapes) => {
        if (destroyed) throw removed("drawing");
        layer.draw(shapes);
        this.#changed();
      },
      remove: () => {
        if (destroyed) return;
        destroyed = true;
        layer.destroy();
        this.#changed();
      },
    };
  }

  attachSymbol(center: { readonly x: number; readonly y: number }): SymbolNode {
    const symbolSprite = new Sprite({ visible: false });
    const shadowSprite = new Sprite({ visible: false });
    let slot: Container | undefined;
    if (this.#shadowContainer) {
      this.#shadowContainer.addChild(shadowSprite);
      this.#attached.addChild(symbolSprite);
    } else {
      slot = new Container();
      slot.addChild(shadowSprite, symbolSprite);
      this.#attached.addChild(slot);
    }
    let isRemoved = false;
    let shown: string | undefined;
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
        shown = id;
        refresh();
        this.#changed();
      },
      remove: () => {
        if (isRemoved) return;
        isRemoved = true;
        this.#symbolNodes.delete(refresh);
        if (slot) slot.destroy({ children: true });
        else {
          symbolSprite.destroy();
          shadowSprite.destroy();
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
  readonly #id: string;
  readonly #reels: readonly DrawnReel[];
  readonly #part: ((name: string) => StagePart | undefined) | undefined;

  constructor(
    id: string,
    container: Container,
    rest: Box,
    changed: () => void,
    grid: ReelGrid,
    reels: readonly DrawnReel[],
    pickable: boolean,
    symbols: () => ReadonlyMap<string, SymbolLook>,
    part?: (name: string) => StagePart | undefined,
  ) {
    super(container, rest, changed, symbols);
    this.#id = id;
    this.grid = grid;
    this.#reels = reels;
    this.pickable = pickable;
    this.#part = part;
  }
  reel(column: number) {
    return reelOf(this.#id, this.#reels, column);
  }
  part(name: string) {
    return this.#part?.(name);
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
      break;
    case "corners":
    case "stamp":
      return;
  }
  if (typeof fill === "string") graphics.fill({ color: fill, alpha: opacity });
  if (typeof line === "string")
    graphics.stroke({ color: line, width: lineWidth, alpha: opacity });
  if (shape.shape === "rectangle" && shape.openings && shape.openings.length) {
    drawOpenings(
      graphics,
      shape.openings,
      typeof fill === "string" ? fill : undefined,
      opacity,
    );
  }
}

let measureContext:
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D
  | null
  | undefined;

function getMeasureContext() {
  if (measureContext !== undefined) return measureContext;
  if (typeof OffscreenCanvas !== "undefined") {
    measureContext = new OffscreenCanvas(1, 1).getContext("2d");
  } else if (typeof document !== "undefined") {
    measureContext = document.createElement("canvas").getContext("2d");
  } else {
    measureContext = null;
  }
  return measureContext;
}

function measureGlyphs(
  words: string,
  style: Text["style"],
  measured: CanvasTextMetrics,
) {
  const ctx = getMeasureContext();
  if (ctx) {
    const family = Array.isArray(style.fontFamily)
      ? style.fontFamily.join(", ")
      : style.fontFamily;
    ctx.font = `${style.fontWeight} ${style.fontSize}px ${family}`;
    const metrics = ctx.measureText(words);
    const hasVertical =
      Number.isFinite(metrics.actualBoundingBoxAscent) &&
      Number.isFinite(metrics.actualBoundingBoxDescent) &&
      metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent > 0;
    const hasHorizontal =
      Number.isFinite(metrics.actualBoundingBoxLeft) &&
      Number.isFinite(metrics.actualBoundingBoxRight);
    return {
      ascent: hasVertical
        ? metrics.actualBoundingBoxAscent
        : measured.fontProperties.ascent,
      descent: hasVertical
        ? metrics.actualBoundingBoxDescent
        : measured.fontProperties.descent,
      width: hasHorizontal
        ? metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight
        : measured.width,
    };
  }
  return {
    ascent: measured.fontProperties.ascent,
    descent: measured.fontProperties.descent,
    width: measured.width,
  };
}

function traceOpening(graphics: Graphics, opening: ShapeOpening) {
  if (opening.shape === "rectangle") {
    graphics.roundRect(
      opening.x,
      opening.y,
      opening.width,
      opening.height,
      opening.corner ?? 0,
    );
  } else {
    graphics.poly(opening.points.map(({ x, y }) => ({ x, y })));
  }
}

function openingArea(opening: ShapeOpening): number {
  if (opening.shape === "rectangle") return opening.width * opening.height;
  return signedArea(opening.points);
}

function openingSample(opening: ShapeOpening): { x: number; y: number } {
  if (opening.shape === "rectangle") {
    return {
      x: opening.x + opening.width / 2,
      y: opening.y + opening.height / 2,
    };
  }
  return opening.points[0] ?? { x: 0, y: 0 };
}

function pointInOpening(
  pt: { x: number; y: number },
  opening: ShapeOpening,
): boolean {
  if (opening.shape === "rectangle") {
    return (
      pt.x >= opening.x &&
      pt.x <= opening.x + opening.width &&
      pt.y >= opening.y &&
      pt.y <= opening.y + opening.height
    );
  }
  let inside = false;
  const pts = opening.points;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i]!;
    const b = pts[j]!;
    if (
      a.y > pt.y !== b.y > pt.y &&
      pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Draws openings and inner islands independent of input order: every cut belonging to
 * one fill runs before any new fill is started for an inner island.
 */
function drawOpenings(
  graphics: Graphics,
  openings: readonly ShapeOpening[],
  fill: string | undefined,
  opacity: number,
) {
  const nodes = openings.map((opening, index) => {
    const area = openingArea(opening);
    return {
      index,
      opening,
      isIsland: area < 0,
      absArea: Math.abs(area),
      sample: openingSample(opening),
      parent: -1,
    };
  });

  // Assign each node to its smallest enclosing node of opposite polarity (or -1 for the sheet).
  for (const node of nodes) {
    let bestParent = -1;
    let bestArea = Infinity;
    for (const candidate of nodes) {
      if (candidate.index === node.index) continue;
      if (candidate.isIsland === node.isIsland) continue;
      if (candidate.absArea <= node.absArea) continue;
      if (
        candidate.absArea < bestArea &&
        pointInOpening(node.sample, candidate.opening)
      ) {
        bestArea = candidate.absArea;
        bestParent = candidate.index;
      }
    }
    node.parent = bestParent;
  }

  // Cut all openings belonging to `parentIndex` from the current fill in one `cut()` call
  // (calling `cut()` twice on a Pixi fill leaks into the preceding fill instruction), then fill child islands.
  const drawCutsFor = (parentIndex: number) => {
    const cuts = nodes.filter((n) => n.parent === parentIndex && !n.isIsland);
    if (cuts.length > 0) {
      for (const cut of cuts) traceOpening(graphics, cut.opening);
      graphics.cut();
    }
    if (!fill) return;
    for (const cut of cuts) {
      const islands = nodes.filter((n) => n.parent === cut.index && n.isIsland);
      for (const island of islands) {
        traceOpening(graphics, island.opening);
        graphics.fill({ color: fill, alpha: opacity });
        drawCutsFor(island.index);
      }
    }
  };

  drawCutsFor(-1);
}

function signedArea(points: readonly { x: number; y: number }[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}
