import type { Matrix as SceneMatrix } from "@slotbench/scene";
import type { Json } from "mechanaria-engine-core/contract";
import {
  reelOf,
  placeReelSlot,
  reelTravel,
  removed,
  type Box,
  type CellSlotRef,
  type Dive,
  type DrawingNode,
  type Pose,
  type ReelFrame,
  type ReelGrid,
  type ReelPart,
  type Shape,
  type ShapeOpening,
  type StageElement,
  type StagePart,
  type SymbolClipOptions,
  type SymbolClipResult,
  type SymbolClipHost,
  type SymbolNode,
  type SymbolWinState,
  type TallClip,
  type TallNode,
  type TallState,
  type TextLook,
  type TextNode,
  type TextRoom,
  trailRise,
} from "mechanaria-engine-core/systems/frontend/stage";
import {
  boxThrough,
  identity,
  multiply,
  relative,
} from "../../scene/matrix.ts";
import type { Solid } from "../../scene/solid.ts";
import { BoxLayer } from "./draw-boxes.ts";
import { createDigitText } from "./digit-text.ts";
import { createSubmerged, type Submerged } from "./submerge.ts";
import {
  clipReach,
  createEdgeCut,
  createEdgeShade,
  edgeLine,
  heightInGroup,
  rewarmFaded,
  type EdgeCut,
  type EdgeLine,
  type EdgeShade,
  type AtRest,
  type Hang,
} from "./edge-fade.ts";
import { runSyncPreloadStep } from "./preload.ts";
import {
  CanvasTextMetrics,
  Container,
  Graphics,
  Matrix,
  Sprite,
  RenderLayer,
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
  readonly glow?: SymbolImageLook;
  readonly blur?: SymbolImageLook;
  /** Its solid part, measured where winners grow. */
  readonly solid?: Solid;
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
  readonly sprite: Sprite;
  readonly homeSlot: Container;
  readonly rigParent: Container;
  readonly reelContainer: Container;
  readonly shown: () => string | undefined;
  readonly onReelPose: (listener: () => void) => () => void;
}

/** A tint at a share of its brightness. */
export function scaleHexTint(tint: string | number, factor: number): number {
  const f = Math.min(1, Math.max(0, factor));
  const value =
    typeof tint === "number" ? tint : Number.parseInt(tint.slice(1), 16);
  const r = Math.round(((value >> 16) & 255) * f);
  const g = Math.round(((value >> 8) & 255) * f);
  const b = Math.round((value & 255) * f);
  return (r << 16) | (g << 8) | b;
}

/** A tint that has gone toward `color` as far as its brightness is short of 1. */
export function dimTint(
  tint: string | number,
  brightness: number,
  color?: string,
): number {
  if (color === undefined) return scaleHexTint(tint, brightness);
  const kept = Math.min(1, Math.max(0, brightness));
  const own = scaleHexTint(tint, 1);
  const toward = scaleHexTint(color, 1);
  const channel = (shift: number) => {
    const from = (own >> shift) & 255;
    const to = (toward >> shift) & 255;
    return Math.round(from * kept + to * (1 - kept)) << shift;
  };
  return channel(16) | channel(8) | channel(0);
}

/** The clips that an element plays on an open reel. */
export interface TallClips {
  /** The clip for a landing in this row. */
  find(row?: number): TallClip | undefined;
  /** Makes what draws them into `into`, hidden. */
  attach(into: Container): TallDrawing;
}

/** How a clip that was drawn lies in its element, and its tint. */
export interface TallDrawn {
  readonly matrix: Matrix;
  readonly tint: string;
}

export interface TallDrawing {
  /**
   * Draws this clip at this time, and returns how it lies in its element. Undefined
   * when nothing is drawn.
   */
  draw(name: string, time: number): TallDrawn | undefined;
  destroy(): void;
}

/** Whether an open reel shows the same in both, so that nothing needs drawing. */
function isSameTall(a: TallState | undefined, b: TallState | undefined) {
  if (!a || !b) return a === b;
  return (
    a.rise === b.rise &&
    a.opacity === b.opacity &&
    a.beneath === b.beneath &&
    a.rolled === b.rolled &&
    a.clip?.row === b.clip?.row &&
    a.clip?.time === b.clip?.time &&
    !a.clip === !b.clip
  );
}

/** How soft the edge of a waterline is, in parts of a cell. */
const waterlineSoft = 0.24;

/** A tall picture drawn above the dark sheet of a win. */
export interface LiftedTall {
  /** Without it the picture stays in its reel, and only its brightness changes. */
  readonly layer?: RenderLayer;
  readonly brightness: number;
  /** What it goes toward as it loses brightness. Black without one. */
  readonly color?: string | undefined;
}

/** An element's art in its own coordinates, in the current layout and look. */
export type ElementArt = () =>
  | {
      readonly texture: Texture;
      readonly tint: string | number;
      readonly matrix: Matrix;
    }
  | undefined;

export interface DrawnReelOptions {
  readonly sceneId: string;
  readonly column: number;
  readonly rows: number;
  readonly symbolHost: () => SymbolClipHost | undefined;
  readonly registerCell?: (slot: SymbolCellSlot) => () => void;
  /** Hears which element stands on an open reel. */
  readonly onTall?: (picture: DrawnElement) => void;
  /** A reel's edges are soft from now on: the opening has to let its own rows past. */
  readonly onEdges?: () => void;
  /** Builds the blurred pictures of the scene's symbols, once. */
  readonly onBlur?: () => void;
  /** Draws a mesh unseen, once, and destroys it. */
  readonly warm?: ((node: Container) => void) | undefined;
}

function fallbackSymbolResult(
  scene: string,
  clip: string,
  symbol: string | null,
  position: Json,
  reason: "missing" | "refused",
  problem: string,
): SymbolClipResult {
  return {
    clip,
    subject: { kind: "symbol", scene, symbol },
    position,
    play: 0,
    reason,
    problem,
  };
}

export interface DrawnPartGpuHooks {
  tallClips?(sceneId: string, elementId: string): TallClips | undefined;
  readonly registerTextures?: (
    getTextures: () => readonly Texture[],
  ) => () => void;
  readonly registerRestore?: (onRestore: () => void) => () => void;
  readonly uploadTextures?: (
    textures: readonly Texture[],
    checkGlError?: boolean,
  ) => boolean | void;
  readonly maxTextureSize?: () => number;
  readonly registerText?: (read: () => string) => () => void;
  /** Draws `node` unseen, once, and destroys it: for its shader and geometry. */
  readonly warm?: (node: Container) => void;
}

/** Reused to place a picture, which happens in every frame of a roll. */
const placing = new Matrix();

/** A clip whose meshes are faded: the slot of its symbol, or the tall picture's. */
interface Rig {
  readonly slot: number | "tall";
  shade?: EdgeShade;
  /** Measured when its reel starts, until it stands again. */
  hang?: Hang | undefined;
}

/** How what lies in `element` by `matrix` fits into a reel that fills `reel`. */
function fitIntoReel(
  reel: Box,
  element: Box,
  { a, b, c, d, tx, ty }: Matrix,
  down: number,
) {
  const { x, y, width, height } = element;
  const scale = Math.min(reel.width / width, reel.height / height);
  return new Matrix(
    a * scale,
    b * scale,
    c * scale,
    d * scale,
    reel.x + reel.width / 2 + (tx - x - width / 2) * scale,
    reel.y + reel.height / 2 + (ty - y - height / 2) * scale + down,
  );
}

const white = 0xffffff;

/** The highest point of a picture, in the coordinates of what holds it. */
function highest(sprite: Sprite) {
  sprite.updateLocalTransform();
  const { b, d, ty } = sprite.localTransform;
  const { minX, minY, maxX, maxY } = sprite.bounds;
  return Math.min(b * minX, b * maxX) + Math.min(d * minY, d * maxY) + ty;
}

/** One color multiplied by another, channel by channel. */
const multiplied = (color: number, by: number) =>
  by === white
    ? color
    : [16, 8, 0].reduce(
        (product, shift) =>
          product |
          (Math.round(
            (((color >> shift) & 255) * ((by >> shift) & 255)) / 255,
          ) <<
            shift),
        0,
      );

/** An element or a reel that is drawn by a Pixi container. */
export class DrawnPart implements StagePart {
  readonly container: Container;
  readonly #changed: () => void;
  readonly #symbols: () => ReadonlyMap<string, SymbolLook>;
  readonly #symbolNodes = new Set<() => void>();
  readonly #shownByRow = new Map<number, () => string | undefined>();
  readonly #rowOpacity = new Map<number, number>();
  readonly #rowRefresh = new Map<number, Set<() => void>>();
  readonly #fallbackSlots = new Map<number, Container>();
  #symbolScale = 1;
  /** How bright the symbols of this part are, and the rows that have their own. */
  #brightness = 1;
  #dimColor: string | undefined;
  #rowBrightness: ReadonlyMap<number, number> = new Map();
  #hiddenRows = new Set<number>();
  readonly #liftedSync = new Set<() => void>();
  readonly #shadowContainer: Container | undefined;
  readonly #reelOptions: DrawnReelOptions | undefined;
  readonly #sceneId: string;
  readonly #symbolHost: () => SymbolClipHost | undefined;
  readonly #gpuHooks: DrawnPartGpuHooks | undefined;
  readonly #onShade: ((brightness: number) => void) | undefined;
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
    reelOptions?: DrawnReelOptions,
    sceneId = "",
    symbolHost: () => SymbolClipHost | undefined = () => undefined,
    scene: Box = rest,
    gpuHooks?: DrawnPartGpuHooks,
    onShade?: (brightness: number) => void,
  ) {
    this.container = container;
    this.#changed = changed;
    this.#symbols = symbols;
    this.#shadowContainer = shadowContainer;
    this.#reelOptions = reelOptions;
    this.#sceneId = reelOptions?.sceneId ?? sceneId;
    this.#symbolHost = reelOptions?.symbolHost ?? symbolHost;
    this.#gpuHooks = gpuHooks;
    this.#onShade = onShade;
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
  #blur = 0;
  protected setBlur(blur: number) {
    const clamped = Math.min(1, Math.max(0, blur));
    if (clamped === this.#blur) return;
    this.#blur = clamped;
    for (const refresh of this.#symbolNodes) refresh();
    this.#changed();
  }
  /** How opaque the faint copy above each rolling symbol is, and their color. */
  #trail = 0;
  #rollTint = white;
  /** Draws the faint copies under every symbol of this part. */
  #copies: RenderLayer | undefined;
  /** Makes what the faint copies are drawn through, first among what is attached. */
  protected prepareCopies() {
    if (this.#copies || !this.#shadowContainer) return;
    this.#copies = new RenderLayer();
    this.#attached.addChildAt(this.#copies, 0);
  }
  protected get rollTint() {
    return this.#rollTint;
  }
  protected setRollLook(trail: number, tint: number) {
    const recolored = tint !== this.#rollTint;
    // A copy is placed in every frame, as a clip may take its symbol's picture.
    if (!recolored && trail === 0 && this.#trail === 0) return;
    this.#trail = trail;
    this.#rollTint = tint;
    // The tall pictures are among them, and take the color too.
    for (const refresh of this.#symbolNodes) refresh();
    this.#changed();
  }
  readonly #rowDive = new Map<number, Dive>();
  readonly #prepareSinking = new Set<() => void>();
  #sinks = false;
  /** Makes what a waterline needs while the game loads, not in a round. */
  protected prepareSinking() {
    this.#sinks = true;
    for (const prepare of this.#prepareSinking) prepare();
  }
  /** Draws a mesh unseen, where the stage can, for what it uploads. */
  protected warm: ((node: Container) => void) | undefined;
  /** How deep the soft edges of a reel may become, in rows. 0 cuts nothing. */
  #zone = 0;
  /** The last frame of a roll. The edges follow how far the reel is from rest. */
  #frame: ReelFrame | undefined;
  readonly #line: EdgeLine = { own: true, whole: false, depth: 0, moved: 0 };
  readonly #atRestOfCut: AtRest = { moved: 0, keep: 0 };
  readonly #edged = new Set<() => void>();
  /** The clips of this part, whose meshes take the same shader, and their slot. */
  readonly #rigs = new Map<Container, Rig>();
  /** Runs `listener` when the edges are set, and now if they already are. */
  protected whenEdged(listener: () => void) {
    this.#edged.add(listener);
    listener();
    return () => void this.#edged.delete(listener);
  }
  /** Fades what passes the top and the bottom of this part, over `zone` rows. */
  protected setEdges(zone: number, rows: number) {
    this.#zone = zone;
    this.#cutEdges(rows);
  }
  protected get softEdged() {
    return this.#zone > 0;
  }
  /**
   * How deep the zone is for the reel's tall picture, which is its own: none is cut in
   * the pull-back.
   */
  protected tallDepth(rows: number): number | undefined {
    const frame = this.#frame;
    // The picture is of the reel's own rows, however few they are.
    const whole =
      frame !== undefined &&
      !frame.settled &&
      (frame.landed === true || frame.distance < 0);
    const line = edgeLine(frame, 0, rows, this.#zone, this.#line);
    return whole ? undefined : (line.depth * this.rest.height) / rows;
  }
  protected cutPicture(edge: EdgeCut, slot: number, rows: number) {
    if (this.#zone === 0) return;
    const line = edgeLine(this.#frame, slot, rows, this.#zone, this.#line);
    if (line.whole) return;
    const height = this.rest.height / rows;
    this.#atRestOfCut.moved = line.moved * height;
    this.#atRestOfCut.keep = 1 - line.depth / this.#zone;
    edge.cut(
      this.rest.y,
      this.rest.y + this.rest.height,
      line.depth * height,
      line.own ? this.#atRestOfCut : undefined,
    );
  }
  /** Takes the frame of a roll, before anything is placed for it. */
  protected takeFrame(frame: ReelFrame | undefined) {
    this.#frame = frame;
  }
  /** Places the pictures again, and cuts them, after the part moved. */
  protected cutEdges(rows: number) {
    if (this.#zone > 0) this.#cutEdges(rows);
  }
  #cutEdges(rows: number) {
    for (const refresh of this.#edged) refresh();
    this.cutRigs(rows);
    this.#changed();
  }
  /** Gives the clips' meshes the shader, and sets where they are cut. */
  protected cutRigs(rows: number) {
    for (const [node, rig] of this.#rigs) this.#cutRig(node, rig, rows);
  }
  #cutRig(node: Container, rig: Rig, rows: number) {
    const parent = this.container.parent;
    if (!parent || this.#zone === 0) return;
    const shade = (rig.shade ??= createEdgeShade());
    const { y, height } = this.rest;
    if (rig.slot === "tall") {
      // A tall picture fills its reel: nothing of it hangs over at rest.
      const depth = this.tallDepth(rows);
      const far = depth === undefined ? height * 10 : 0;
      shade.set(parent, y - far, y + height + far, depth ?? 0);
    } else {
      const line = edgeLine(
        this.#frame,
        rig.slot,
        rows,
        this.#zone,
        this.#line,
      );
      const row = height / rows;
      if (!this.#frame || this.#frame.settled) rig.hang = undefined;
      else rig.hang ??= this.#hangOf(node);
      const far = clipReach(
        line,
        this.#zone,
        rig.hang ?? { top: 0, bottom: 0 },
        height,
      );
      shade.set(parent, y - far.top, y + height + far.bottom, line.depth * row);
    }
    // A symbol's clip is drawn first in a round, where nothing is warmed: that would
    // make a texture.
    shade.apply(node, rig.slot === "tall" ? this.warm : undefined);
  }
  /**
   * What of a clip hangs over the reel at rest, in the units of the reel's parent, or
   * nothing while the clip has nothing to measure. A roll moves the whole part by its
   * pose, which at a pull-back is most of a row.
   */
  #hangOf(node: Container): Hang | undefined {
    const parent = this.container.parent!;
    const { minY, maxY } = node.getLocalBounds();
    if (maxY <= minY) return undefined;
    const shift = heightInGroup(parent, 0);
    const scale = heightInGroup(parent, 1) - shift;
    const inParent = (y: number) => (heightInGroup(node, y) - shift) / scale;
    const top = this.rest.y + this.pose.y;
    return {
      top: Math.max(0, top - inParent(minY)),
      bottom: Math.max(0, inParent(maxY) - (top + this.rest.height)),
    };
  }
  /** Uploads the clips' geometry again, after lost graphics. */
  rewarmEdges(rows: number) {
    const { warm } = this;
    if (!warm || !this.softEdged) return;
    // A clip that a win made is given the shader first.
    this.cutRigs(rows);
    for (const node of this.#rigs.keys()) rewarmFaded(node, warm);
  }
  /** Draws a clip of this part with its meshes faded at the edges. */
  protected fadeRig(node: Container, slot: Rig["slot"]) {
    this.#rigs.set(node, { slot });
  }
  fadeSlot(row: number, opacity: number, dive?: Dive) {
    const before = this.#rowDive.get(row);
    if (
      (this.#rowOpacity.get(row) ?? 1) === opacity &&
      before?.down === dive?.down &&
      before?.waterline?.ramp === dive?.waterline?.ramp &&
      before?.waterline?.height === dive?.waterline?.height
    ) {
      return;
    }
    this.#rowOpacity.set(row, opacity);
    if (dive) this.#rowDive.set(row, dive);
    else this.#rowDive.delete(row);
    const drawn = this.#fallbackSlots.get(row);
    if (drawn && !drawn.destroyed) drawn.alpha = opacity;
    for (const refresh of this.#rowRefresh.get(row) ?? []) refresh();
    for (const listener of this.#fades) listener(row);
    this.#changed();
  }
  readonly #fades = new Set<(row: number) => void>();
  /** Told of each row whose opacity `fadeSlot` has changed. */
  onFade(listener: (row: number) => void) {
    this.#fades.add(listener);
    return () => void this.#fades.delete(listener);
  }
  readonly #rowMove = new Map<number, { down: number; entering: boolean }>();
  moveSlot(row: number, down: number, entering = false) {
    const move = this.#rowMove.get(row);
    const into = down !== 0 && entering;
    if ((move?.down ?? 0) === down && (move?.entering ?? false) === into)
      return;
    // One record for each row, made at its first move.
    if (move) {
      move.down = down;
      move.entering = into;
    } else this.#rowMove.set(row, { down, entering: into });
    const drawn = this.#fallbackSlots.get(row);
    if (drawn && !drawn.destroyed) {
      drawn.position.y =
        drawn.pivot.y +
        (down * this.rest.height) / (this.#reelOptions?.rows ?? 1);
    }
    for (const refresh of this.#rowRefresh.get(row) ?? []) refresh();
    this.#changed();
  }
  readonly #drops = new Set<(column: readonly (string | null)[]) => void>();
  drop(column: readonly (string | null)[]) {
    for (const listener of this.#drops) listener(column);
  }
  onDrop(listener: (column: readonly (string | null)[]) => void) {
    this.#drops.add(listener);
    return () => void this.#drops.delete(listener);
  }
  /** How much of what is attached for a row can be seen, as `fadeSlot` left it. */
  slotOpacity(row: number) {
    return this.#rowOpacity.get(row) ?? 1;
  }
  shownAt(row: number): string | undefined {
    return this.#shownByRow.get(row)?.();
  }
  fallbackSlotAt(row: number): Container | undefined {
    return this.#fallbackSlots.get(row);
  }
  #brightnessOf(row: number | undefined): number {
    return (
      (row === undefined ? undefined : this.#rowBrightness.get(row)) ??
      this.#brightness
    );
  }
  setSymbolPresentation(
    scale: number,
    hiddenRows: ReadonlySet<number>,
    promotedFallbacks?: ReadonlyMap<
      number,
      { readonly scale: number; readonly tint: number }
    >,
    brightness = 1,
    rowBrightness: ReadonlyMap<number, number> = new Map(),
    dimColor?: string,
  ) {
    const relit =
      brightness !== this.#brightness ||
      dimColor !== this.#dimColor ||
      rowBrightness.size !== this.#rowBrightness.size ||
      [...rowBrightness].some(
        ([row, own]) => this.#rowBrightness.get(row) !== own,
      );
    this.#brightness = brightness;
    this.#dimColor = dimColor;
    this.#rowBrightness = rowBrightness;
    let fallbacksChanged = false;
    for (const [row, container] of this.#fallbackSlots) {
      if (container.destroyed) continue;
      const promoted = promotedFallbacks?.get(row);
      const nextScale = promoted ? promoted.scale : scale;
      const nextTint = promoted
        ? promoted.tint
        : dimTint(0xffffff, this.#brightnessOf(row), this.#dimColor);
      if (
        container.scale.x !== nextScale ||
        container.scale.y !== nextScale ||
        container.tint !== nextTint
      ) {
        container.scale.set(nextScale);
        container.tint = nextTint;
        fallbacksChanged = true;
      }
    }
    let same =
      this.#symbolScale === scale && this.#hiddenRows.size === hiddenRows.size;
    if (same) {
      for (const r of hiddenRows) {
        if (!this.#hiddenRows.has(r)) {
          same = false;
          break;
        }
      }
    }
    if (same && !fallbacksChanged && !relit) return;
    if (!same || relit) {
      this.#symbolScale = scale;
      this.#hiddenRows = new Set(hiddenRows);
      this.lookChanged();
    }
    this.#changed();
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
  shade(brightness: number) {
    this.#onShade?.(Math.min(1, Math.max(0, brightness)));
  }
  resetVisibility() {
    if (this.#visibility !== "trigger") return;
    this.#visibility = undefined;
    this.pose = { ...this.pose, visible: this.visibleAtRest };
    this.#apply();
  }
  #apply() {
    if (this.container.destroyed) return;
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

  #fallbackSlot(slot: CellSlotRef): Container {
    let container = this.#fallbackSlots.get(slot.row);
    if (!container || container.destroyed) {
      container = new Container();
      container.position.set(slot.center.x, slot.center.y);
      container.pivot.set(slot.center.x, slot.center.y);
      container.scale.set(this.#symbolScale);
      container.tint = dimTint(
        0xffffff,
        this.#brightnessOf(slot.row),
        this.#dimColor,
      );
      container.alpha = this.#rowOpacity.get(slot.row) ?? 1;
      this.#attached.addChild(container);
      this.#fallbackSlots.set(slot.row, container);
    }
    return container;
  }

  attachText({
    size,
    color,
    align = "center",
    within,
    digits,
    slot,
  }: TextLook): TextNode {
    const side = { left: 0, center: 0.5, right: 1 }[align];
    const parent = slot ? this.#fallbackSlot(slot) : this.#attached;
    if (digits && typeof document !== "undefined") {
      const uploadDigits = this.#gpuHooks?.uploadTextures;
      const digitLayer = createDigitText({
        size,
        color,
        side,
        ...(this.#gpuHooks?.maxTextureSize && {
          maxTextureSize: this.#gpuHooks.maxTextureSize,
        }),
        ...(uploadDigits && {
          onTextureBuilt: (textures) => uploadDigits(textures, true),
        }),
      });
      const unregisterText = this.#gpuHooks?.registerText?.(() =>
        digitLayer.container.visible ? digitLayer.container.label : "",
      );
      parent.addChild(digitLayer.container);
      let destroyed = false;
      let explicitlyRemoved = false;
      let factor = 1;
      const fit = () => {
        const { x, y, width, height } =
          typeof within === "function"
            ? within(this.rest)
            : (within ?? this.rest);
        const { width: tw, height: th } = digitLayer.size();
        digitLayer.container.position.set(x + width * side, y + height / 2);
        digitLayer.container.scale.set(
          Math.min(1, width / tw, height / th) * factor,
        );
        this.#changed();
      };
      const unregisterRestore = this.#gpuHooks?.registerRestore?.(() => {
        if (destroyed) return;
        const hadAtlas = digitLayer.textures().length > 0;
        digitLayer.restore();
        const hasAtlas = digitLayer.textures().length > 0;
        if (hadAtlas !== hasAtlas && digitLayer.container.visible) {
          fit();
        }
      });
      const leave = typeof within === "object" ? undefined : this.onLayout(fit);
      const cleanup = () => {
        if (destroyed) return;
        destroyed = true;
        leave?.();
        unregisterRestore?.();
        unregisterText?.();
        digitLayer.destroy();
      };
      digitLayer.container.once("destroyed", cleanup);
      return {
        write: (words) => {
          if (explicitlyRemoved) throw removed("text");
          if (destroyed) return;
          digitLayer.write(words);
          fit();
        },
        scale: (next) => {
          if (explicitlyRemoved) throw removed("text");
          if (destroyed) return;
          factor = next;
          fit();
        },
        fade: (opacity) => {
          if (explicitlyRemoved) throw removed("text");
          if (destroyed) return;
          digitLayer.container.alpha = opacity;
          this.#changed();
        },
        prepare: (sample, locale) => {
          if (explicitlyRemoved) throw removed("text");
          if (destroyed) return;
          runSyncPreloadStep("Digit atlas preload", () =>
            digitLayer.prepare(sample, locale),
          );
        },
        maxScale: (words, room?: number | TextRoom) => {
          if (explicitlyRemoved) throw removed("text");
          if (destroyed) return 1;
          const { width, height } =
            typeof within === "function"
              ? within(this.rest)
              : (within ?? this.rest);
          const measured = CanvasTextMetrics.measureText(
            words,
            digitLayer.style,
          );
          const w = Math.max(1, measured.width);
          const h = Math.max(1, measured.height);
          const fitScale = Math.min(1, width / w, height / h);
          const glyph = measureGlyphs(words, digitLayer.style, measured);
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
          return fitScale > 0 ? Math.max(0.5, allowed / fitScale) : 1;
        },
        remove: () => {
          explicitlyRemoved = true;
          if (destroyed) return;
          cleanup();
          this.#changed();
        },
      };
    }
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
    const remove = this.#attach(text, parent);
    const unregisterText = this.#gpuHooks?.registerText?.(() =>
      !text.destroyed && text.visible ? text.text : "",
    );
    let explicitlyRemoved = false;
    const leave = typeof within === "object" ? undefined : this.onLayout(fit);
    text.once("destroyed", () => {
      leave?.();
      unregisterText?.();
    });
    return {
      write: (words) => {
        if (explicitlyRemoved) throw removed("text");
        if (text.destroyed) return;
        text.text = words;
        text.visible = words !== "";
        fit();
      },
      scale: (next) => {
        if (explicitlyRemoved) throw removed("text");
        if (text.destroyed) return;
        factor = next;
        fit();
      },
      fade: (opacity) => {
        if (explicitlyRemoved) throw removed("text");
        if (text.destroyed) return;
        text.alpha = opacity;
        this.#changed();
      },
      maxScale: (words, room?: number | TextRoom) => {
        if (explicitlyRemoved) throw removed("text");
        if (text.destroyed) return 1;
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
        return fitScale > 0 ? Math.max(0.5, allowed / fitScale) : 1;
      },
      remove() {
        explicitlyRemoved = true;
        leave?.();
        unregisterText?.();
        remove();
      },
    };
  }

  attachDrawing(slot?: CellSlotRef): DrawingNode {
    const layer = new BoxLayer(drawShape, this.#gpuHooks?.maxTextureSize);
    const unregister = this.#gpuHooks?.registerTextures?.(() =>
      layer.textures(),
    );
    const parent = slot ? this.#fallbackSlot(slot) : this.#attached;
    parent.addChild(layer.container);
    let destroyed = false;
    const cleanup = () => {
      if (destroyed) return;
      destroyed = true;
      unregister?.();
      layer.destroy();
    };
    layer.container.once("destroyed", cleanup);
    return {
      draw: (shapes) => {
        if (destroyed) throw removed("drawing");
        layer.draw(shapes);
        this.#changed();
      },
      prepare: (shapes) => {
        if (destroyed) throw removed("drawing");
        runSyncPreloadStep("Win box preload", () => {
          const prepared = layer.prepare(shapes);
          if (prepared.length > 0) this.#gpuHooks?.uploadTextures?.(prepared);
        });
      },
      remove: () => {
        if (destroyed) return;
        cleanup();
        this.#changed();
      },
    };
  }

  attachSymbol(
    at: { readonly x: number; readonly y: number },
    row?: number,
  ): SymbolNode {
    const symbolSprite = new Sprite({ visible: false });
    const shadowSprite = new Sprite({ visible: false });
    const blurSprite = this.#shadowContainer
      ? new Sprite({ visible: false })
      : undefined;
    const reelOptions = this.#reelOptions;
    const attachedRest = this.rest;
    let lastRest = attachedRest;
    const center = { ...at };
    const inShownGrid =
      reelOptions !== undefined &&
      row !== undefined &&
      Number.isInteger(row) &&
      row >= 0 &&
      row < reelOptions.rows;
    const position = inShownGrid
      ? { column: reelOptions.column, row }
      : undefined;
    let homeSlot: Container | undefined;
    let cellContainer: Container | undefined;
    let rigParent: Container | undefined;
    let slot: Container | undefined;
    if (this.#shadowContainer) {
      this.#shadowContainer.addChild(shadowSprite);
      // Only allocate per-cell lift/rig wrappers when the scene actually has symbol clips.
      if (position && reelOptions?.registerCell) {
        homeSlot = new Container();
        cellContainer = new Container();
        rigParent = new Container();
        cellContainer.addChild(symbolSprite, rigParent, blurSprite!);
        homeSlot.addChild(cellContainer);
        this.#attached.addChild(homeSlot);
      } else {
        this.#attached.addChild(symbolSprite, blurSprite!);
      }
    } else {
      slot = new Container();
      slot.addChild(shadowSprite, symbolSprite);
      this.#attached.addChild(slot);
    }
    if (rigParent && row !== undefined) this.fadeRig(rigParent, row);
    let isRemoved = false;
    let shown: string | undefined;
    let unregisterCell: (() => void) | undefined;
    if (
      position &&
      reelOptions?.registerCell &&
      homeSlot &&
      cellContainer &&
      rigParent
    ) {
      unregisterCell = reelOptions.registerCell({
        column: position.column,
        row: position.row,
        center,
        cell: cellContainer,
        sprite: symbolSprite,
        homeSlot,
        rigParent,
        reelContainer: this.container,
        shown: () => shown,
        onReelPose: (listener) => {
          this.#liftedSync.add(listener);
          return () => void this.#liftedSync.delete(listener);
        },
      });
    }
    const place = (
      sprite: Sprite,
      look: SymbolImageLook,
      brightness: number,
    ) => {
      const s = this.#symbolScale;
      sprite.texture = look.texture;
      sprite.tint =
        brightness < 1
          ? dimTint(look.tint, brightness, this.#dimColor)
          : look.tint;
      sprite.setFromMatrix(
        placing.set(
          look.matrix.a * s,
          look.matrix.b * s,
          look.matrix.c * s,
          look.matrix.d * s,
          center.x + look.matrix.tx * s,
          center.y + look.matrix.ty * s,
        ),
      );
      sprite.visible = true;
    };
    const sprites = [symbolSprite, shadowSprite];
    let wasOut = false;
    /** Whether the blurred picture's place shows the faint copy. */
    let isCopy = false;
    /** The parts of the pictures for a soft edge. */
    let edges: { sprite: Sprite; cut: EdgeCut }[] | undefined;
    const fade = () => {
      for (const one of edges ?? []) one.cut.whole();
      if (this.#zone === 0 || row === undefined || !reelOptions) return;
      if (this.#rowDive.has(row)) return;
      const move = this.#rowMove.get(row);
      // A symbol that moves on its own keeps what hangs over at rest. One that comes
      // from above is cut at the top, by a zone no deeper than its way.
      if (move && move.down !== 0 && !(move.entering && move.down < 0)) return;
      edges ??= sprites
        .concat(blurSprite ?? [])
        .map((sprite) => ({ sprite, cut: createEdgeCut(sprite) }));
      const line = edgeLine(
        this.#frame,
        row,
        reelOptions.rows,
        this.#zone,
        this.#line,
      );
      const reel = this.container.parent;
      if (!reel) return;
      // The opening in the reels' coordinates, which a lifted cell shares.
      const top = heightInGroup(reel, this.rest.y);
      const tall = heightInGroup(reel, this.rest.y + this.rest.height) - top;
      const height = tall / reelOptions.rows;
      for (const { sprite, cut } of edges) {
        if (move?.entering && move.down < 0) {
          const shift = heightInGroup(sprite.parent!, 0);
          const scale = heightInGroup(sprite.parent!, 1) - shift;
          // What hangs over the opening at rest comes in with the end of the way, so
          // that it is not given back in one picture.
          const lifted = (move.down * this.rest.height) / reelOptions.rows;
          const resting = heightInGroup(
            sprite.parent!,
            highest(sprite) - lifted,
          );
          const over = Math.max(0, top - resting);
          const way = Math.min(1, -move.down / this.#zone);
          cut.cut(
            (top - over * (1 - way) - shift) / scale,
            (top + 2 * tall - shift) / scale,
            (way * this.#zone * height) / scale,
          );
          continue;
        }
        // The copy is no more visible than its symbol, part for part. It is not there
        // at rest, so nothing of it hangs over an edge, also where the symbol is left
        // whole. It sits higher, so its lower edge is that much higher too.
        const copy = isCopy && sprite === blurSprite;
        if (line.whole && !copy) continue;
        const shift = heightInGroup(sprite.parent!, 0);
        const scale = heightInGroup(sprite.parent!, 1) - shift;
        this.#atRestOfCut.moved = (line.moved * height) / scale;
        this.#atRestOfCut.keep = 1 - line.depth / this.#zone;
        cut.cut(
          (top - shift) / scale,
          (top + tall - (copy ? trailRise * height : 0) - shift) / scale,
          (line.depth * height) / scale,
          line.own && !copy ? this.#atRestOfCut : undefined,
        );
      }
    };
    /** The parts of both pictures for a waterline. */
    let submerged: Submerged[] | undefined;
    const prepare = () => {
      submerged ??= sprites.map(createSubmerged);
    };
    const sink = () => {
      for (const one of submerged ?? []) one.whole();
      const dive = position && this.#rowDive.get(position.row);
      if (!dive) return;
      // The cell of this symbol, whose centre it was attached at.
      const height = this.rest.height / reelOptions!.rows;
      for (const sprite of sprites) sprite.y += dive.down * height;
      const line = dive.waterline;
      if (!line || !submerged) return;
      const soft = waterlineSoft * height;
      const at = center.y + height / 2 - line.height * height;
      for (const [i, sprite] of sprites.entries()) {
        if (sprite.visible) submerged[i]!.cut(at, soft, line.ramp);
      }
    };
    /** Moves what this slot shows as far as its row is moved on its own. */
    const shift = () => {
      if (row === undefined || !reelOptions) return;
      const down = this.#rowMove.get(row)?.down ?? 0;
      const y = (down * this.rest.height) / reelOptions.rows;
      // A clip is drawn inside this, wherever the cell has been lifted to.
      if (rigParent) rigParent.position.y = y;
      if (down === 0) return;
      symbolSprite.y += y;
      shadowSprite.y += y;
      const drawn = this.#fallbackSlots.get(row);
      if (drawn && !drawn.destroyed) drawn.position.y = center.y + y;
    };
    const refresh = () => {
      if (row !== undefined && reelOptions && lastRest !== this.rest) {
        Object.assign(
          center,
          placeReelSlot(at, row, reelOptions.rows, attachedRest, this.rest),
        );
        const fallback = this.#fallbackSlots.get(row);
        fallback?.position.set(center.x, center.y);
        fallback?.pivot.set(center.x, center.y);
        lastRest = this.rest;
      }
      const blur = this.#blur;
      // Each picture is darkened in one place: by the cell that holds it, which also holds
      // a clip's, or else by its own color.
      const lit = this.#brightnessOf(row);
      const own = cellContainer ? 1 : lit;
      if (cellContainer) {
        cellContainer.tint = multiplied(
          dimTint(0xffffff, lit, this.#dimColor),
          this.#rollTint,
        );
      }
      const seen = row === undefined ? 1 : (this.#rowOpacity.get(row) ?? 1);
      // A clip fades with its cell too.
      if (rigParent) rigParent.alpha = seen;
      isCopy = false;
      if (shown === undefined || seen === 0) {
        symbolSprite.visible = false;
        if (blurSprite) blurSprite.visible = false;
        shadowSprite.visible = false;
      } else {
        const look = this.#symbols().get(shown)!;
        const hasBlur =
          blur > 0 && blurSprite !== undefined && look.blur !== undefined;
        const sharpAlpha = hasBlur
          ? blur <= 0.5
            ? 1
            : Math.min(1, Math.max(0, 2 - 2 * blur))
          : 1;
        const blurAlpha = hasBlur ? Math.min(1, 2 * blur) : 0;
        if (look.shadow) {
          place(shadowSprite, look.shadow, lit);
          shadowSprite.alpha = seen;
        } else {
          shadowSprite.visible = false;
        }
        if (sharpAlpha > 0) {
          place(symbolSprite, look.symbol, own);
          if (!cellContainer) {
            symbolSprite.tint = multiplied(symbolSprite.tint, this.#rollTint);
          }
          symbolSprite.alpha = sharpAlpha * seen;
          // This runs in every frame of a roll with a soft edge or a faint copy, and a
          // clip may have hidden the picture: it is shown only when its row comes back.
          const out = row !== undefined && this.#hiddenRows.has(row);
          if (out || out !== wasOut) symbolSprite.renderable = !out;
          wasOut = out;
        } else {
          symbolSprite.visible = false;
        }
        if (blurSprite) {
          // The faint copy is the symbol's own picture, in the blurred one's place.
          const copied =
            this.#trail > 0 &&
            reelOptions !== undefined &&
            (this.#rowMove.get(row ?? 0)?.down ?? 0) === 0 &&
            row !== undefined &&
            !this.#rowDive.has(row) &&
            symbolSprite.visible &&
            symbolSprite.renderable &&
            (cellContainer?.scale.x ?? 1) === 1;
          isCopy = copied;
          if (copied) {
            place(blurSprite, look.symbol, own);
            if (!cellContainer) blurSprite.tint = symbolSprite.tint;
            blurSprite.y -= (trailRise * this.rest.height) / reelOptions.rows;
            blurSprite.alpha = this.#trail * seen;
            blurSprite.renderable = true;
          } else if (hasBlur && blurAlpha > 0 && look.blur) {
            place(blurSprite, look.blur, own);
            blurSprite.alpha = blurAlpha * seen;
            if (!cellContainer) {
              blurSprite.tint = multiplied(blurSprite.tint, this.#rollTint);
            }
            blurSprite.renderable =
              row === undefined || !this.#hiddenRows.has(row);
          } else {
            blurSprite.visible = false;
          }
        }
      }
      sink();
      shift();
      fade();
      if (this.#trail > 0 && blurSprite) under(blurSprite);
    };
    /** Keeps the copy, and what draws it at a soft edge, under every symbol. */
    const under = (copy: Sprite) => {
      const mesh = edges?.find(({ sprite }) => sprite === copy)?.cut.mesh;
      for (const node of [copy, mesh]) {
        // Leaving a parent takes a node out of the layer, so it is asked each time.
        if (node?.parent && node.parentRenderLayer !== this.#copies) {
          this.#copies?.attach(node);
        }
      }
    };
    const readShown = () => shown;
    if (
      row !== undefined &&
      Number.isInteger(row) &&
      row >= 0 &&
      (reelOptions === undefined || row < reelOptions.rows)
    ) {
      this.#shownByRow.set(row, readShown);
    }
    this.#symbolNodes.add(refresh);
    // Now too, where the edge was set first: what cuts is made while the game loads.
    if (reelOptions) this.#edged.add(refresh);
    if (reelOptions && this.#zone > 0) refresh();
    if (position) {
      this.#prepareSinking.add(prepare);
      // Only a reel with a tall picture has symbols that leave this way.
      if (this.#sinks) prepare();
    }
    if (row !== undefined) {
      const inRow = this.#rowRefresh.get(row) ?? new Set();
      this.#rowRefresh.set(row, inRow.add(refresh));
    }
    const cleanupSymbol = () => {
      if (isRemoved) return;
      isRemoved = true;
      this.#symbolNodes.delete(refresh);
      this.#edged.delete(refresh);
      if (rigParent) this.#rigs.delete(rigParent);
      for (const one of edges ?? []) one.cut.destroy();
      this.#prepareSinking.delete(prepare);
      for (const one of submerged ?? []) one.destroy();
      if (row !== undefined) this.#rowRefresh.get(row)?.delete(refresh);
      if (row !== undefined && this.#shownByRow.get(row) === readShown) {
        this.#shownByRow.delete(row);
      }
      unregisterCell?.();
    };
    symbolSprite.once("destroyed", cleanupSymbol);
    return {
      show: (id) => {
        if (isRemoved) throw removed("symbol");
        if (id !== undefined && !this.#symbols().has(id)) {
          throw new Error(`The scene has no picture for symbol "${id}".`);
        }
        if (position && shown !== undefined && id !== shown) {
          this.#symbolHost()?.cutSymbolEase?.(this.#sceneId, position);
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
          return Promise.resolve(
            host
              ? host.endSymbolClip({
                  scene: this.#sceneId,
                  clip,
                  symbol: shown ?? null,
                  position: null,
                  reason: "refused",
                  problem,
                })
              : fallbackSymbolResult(
                  this.#sceneId,
                  clip,
                  shown ?? null,
                  null,
                  "refused",
                  problem,
                ),
          );
        }
        if (!host) {
          return Promise.resolve(
            fallbackSymbolResult(
              this.#sceneId,
              clip,
              shown ?? null,
              position,
              "missing",
              "Stage clip runner is not connected.",
            ),
          );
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
        cleanupSymbol();
        if (slot) slot.destroy({ children: true });
        else if (homeSlot && cellContainer) {
          if (!cellContainer.destroyed)
            cellContainer.destroy({ children: true });
          if (!homeSlot.destroyed) homeSlot.destroy({ children: true });
          if (!shadowSprite.destroyed) shadowSprite.destroy();
        } else {
          if (!symbolSprite.destroyed) symbolSprite.destroy();
          if (blurSprite && !blurSprite.destroyed) blurSprite.destroy();
          if (!shadowSprite.destroyed) shadowSprite.destroy();
        }
        this.#changed();
      },
    };
  }

  /** Puts `node` in front of everything of this part, or behind it. */
  protected addOutside(node: Container, where: "front" | "behind") {
    if (where === "front") this.container.addChild(node);
    else this.container.addChildAt(node, 0);
  }
  /** Draws again when a look or a layout changes. Returns how to stop. */
  protected redrawn(refresh: () => void) {
    this.#symbolNodes.add(refresh);
    const leave = this.onLayout(refresh);
    return () => {
      this.#symbolNodes.delete(refresh);
      leave();
    };
  }
  protected markChanged() {
    this.#changed();
  }

  /** Returns how to remove it. */
  #attach(node: Text | Graphics, parent: Container = this.#attached) {
    parent.addChild(node);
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
  get fadesEdges() {
    return this.softEdged;
  }
  /**
   * Cuts a picture that another layer draws for `slot` of this reel, as a winner's. Its
   * parent has the scene's coordinates.
   */
  cutAtEdges(edge: EdgeCut, slot: number) {
    this.cutPicture(edge, slot, this.#rows);
  }
  readonly #travel = reelTravel(
    (x, y) => super.move(x, y),
    () => this.rest.height,
  );
  override setRest(rest: Box, atRest: Pose, scene?: Box) {
    const height = this.rest.height;
    super.setRest(rest, atRest, scene);
    if (rest.height !== height) this.#travel.relayout();
    this.cutEdges(this.#rows);
  }
  override move(x: number, y: number) {
    this.setBlur(0);
    this.setRollLook(0, white);
    this.#travel.move(x, y);
  }
  prepareBlur() {
    this.#reelOptions?.onBlur?.();
  }
  prepareTrail() {
    this.prepareCopies();
  }
  roll(y: number, frame?: ReelFrame) {
    this.takeFrame(frame);
    this.#travel.roll(y, frame);
    const rolling = frame && !frame.settled ? frame : undefined;
    this.setBlur(rolling?.blur ?? 0);
    this.setRollLook(rolling?.trail ?? 0, rolling?.tint ?? white);
    this.cutEdges(this.#rows);
  }
  fadeEdges(zone: number) {
    if (zone > 0) this.#reelOptions?.onEdges?.();
    this.setEdges(zone, this.#rows);
  }
  readonly onRoll = this.#travel.onRoll;

  readonly #rows: number;
  readonly #reelOptions: DrawnReelOptions | undefined;
  #tall:
    | { isOpen: () => boolean; lift: (to: LiftedTall | undefined) => void }
    | undefined;
  constructor(...args: ConstructorParameters<typeof DrawnPart>) {
    super(...args);
    this.#rows = args[5]?.rows ?? 1;
    this.#reelOptions = args[5];
    this.warm = args[5]?.warm;
  }
  get isOpen() {
    return this.#tall?.isOpen() ?? false;
  }
  #standing:
    (() => { texture: Texture; matrix: Matrix } | undefined) | undefined;
  /** The tall picture as it stands on this reel, in the reel's coordinates. */
  standingPicture() {
    return this.#standing?.();
  }
  /** Draws the tall picture above what `layer` is above, or back in its reel. */
  liftTall(to: LiftedTall | undefined) {
    this.#tall?.lift(to);
  }
  attachTall(picture: StageElement, beneath?: StageElement): TallNode {
    const made = (element: StageElement) => {
      if (!(element instanceof DrawnElement)) {
        throw new Error("It is not an element of this stage.");
      }
      const sprite = new Sprite({ visible: false });
      const clips = element.tallClips();
      if (!clips) return { element, sprite, nodes: [sprite] };
      const holder = new Container({ visible: false });
      // The tall picture stands over the reel's own rows.
      this.fadeRig(holder, "tall");
      const played = { clips, holder, drawing: clips.attach(holder) };
      return { element, sprite, nodes: [sprite, holder], played };
    };
    this.prepareSinking();
    const edges = new Map<Sprite, EdgeCut>();
    /** Cuts a tall picture that reaches into a soft edge, as it moves with its reel. */
    const fade = (sprite: Sprite) => {
      edges.get(sprite)?.whole();
      const edge = edges.get(sprite);
      if (!edge) return;
      const depth = this.tallDepth(this.#rows);
      if (depth === undefined) return;
      const top = this.rest.y - this.pose.y;
      edge.cut(top, top + this.rest.height, depth);
    };
    const front = made(picture);
    const back = beneath && made(beneath);
    for (const node of front.nodes) this.addOutside(node, "front");
    for (const node of back?.nodes ?? []) this.addOutside(node, "behind");
    const prepareEdges = () => {
      if (!this.softEdged) return;
      for (const { sprite } of back ? [front, back] : [front]) {
        if (edges.has(sprite)) continue;
        const cut = createEdgeCut(sprite);
        edges.set(sprite, cut);
        if (sprite === front.sprite) above?.attach(cut.mesh);
      }
    };
    let state: TallState | undefined;
    let lifted: LiftedTall | undefined;
    let above: RenderLayer | undefined;
    const rise = () => {
      const layer = state ? lifted?.layer : undefined;
      if (above === layer) return;
      // The picture's mesh at a soft edge goes with it.
      const cut = edges.get(front.sprite);
      const nodes = cut ? [...front.nodes, cut.mesh] : front.nodes;
      above?.detach(...nodes);
      layer?.attach(...nodes);
      above = layer;
    };
    /** Fits what lies in the element by `matrix` into the reel. */
    const fit = (
      node: Container,
      element: DrawnElement,
      matrix: Matrix,
      down: number,
    ) => {
      node.setFromMatrix(fitIntoReel(this.rest, element.rest, matrix, down));
    };
    this.#standing = () => {
      const art = front.element.art?.();
      return (
        art && {
          texture: art.texture,
          matrix: fitIntoReel(this.rest, front.element.rest, art.matrix, 0),
        }
      );
    };
    this.#reelOptions?.onTall?.(front.element);
    const tinted = (node: Container, tint: string | number) =>
      multiplied(
        lifted && front.nodes.some((one) => one === node)
          ? dimTint(tint, lifted.brightness, lifted.color)
          : scaleHexTint(tint, 1),
        this.rollTint,
      );
    /** `rise` moves only a picture without a clip. */
    const place = (
      { element, sprite, played }: ReturnType<typeof made>,
      rolled: number,
      below: number,
      opacity: number,
      clipOpacity: number,
    ) => {
      const clip = state?.clip && played?.clips.find(state.clip.row);
      if (played) {
        const { holder, drawing } = played;
        const drawn =
          clip && clipOpacity > 0
            ? drawing.draw(clip.name, state!.clip!.time ?? clip.opensAt)
            : undefined;
        holder.visible = drawn !== undefined;
        if (drawn) {
          fit(holder, element, drawn.matrix, rolled);
          holder.tint = tinted(holder, drawn.tint);
          holder.alpha = clipOpacity;
        }
      }
      const art = !clip && opacity > 0 ? element.art?.() : undefined;
      sprite.visible = art !== undefined;
      if (!art) return;
      sprite.texture = art.texture;
      sprite.tint = tinted(sprite, art.tint);
      sprite.alpha = opacity;
      fit(sprite, element, art.matrix, rolled + below);
      fade(sprite);
    };
    const draw = () => {
      rise();
      if (!state) {
        for (const node of [...front.nodes, ...(back?.nodes ?? [])]) {
          node.visible = false;
        }
        for (const edge of edges.values()) edge.whole();
        return;
      }
      const rolled = (state.rolled * this.rest.height) / this.#rows;
      const below = (1 - state.rise) * this.rest.height;
      place(front, rolled, below, state.opacity, state.opacity);
      if (back) place(back, rolled, 0, state.beneath, state.opacity);
    };
    const leave = this.redrawn(draw);
    // A roll moves the reel without drawing its picture again, and the zone changes
    // with it. The meshes are made here, not when a reel first opens, in a round.
    const unedge = this.whenEdged(() => {
      prepareEdges();
      draw();
      this.cutRigs(this.#rows);
    });
    this.#tall = {
      isOpen: () => state !== undefined,
      lift: (to) => {
        // A win asks with every picture, mostly for what is already so.
        const same =
          to?.layer === lifted?.layer &&
          to?.brightness === lifted?.brightness &&
          to?.color === lifted?.color;
        lifted = to;
        if (!same) draw();
      },
    };
    let isRemoved = false;
    // The drawings hold buffers that destroying their nodes does not free.
    const release = () => {
      if (isRemoved) return;
      isRemoved = true;
      state = undefined;
      leave();
      for (const one of [front, back]) one?.played?.drawing.destroy();
      unedge();
      for (const edge of edges.values()) edge.destroy();
    };
    front.sprite.once("destroyed", release);
    return {
      clips: (row) => {
        const found = front.played?.clips.find(row);
        const under = back?.played?.clips.find(row);
        return {
          ...(found && { picture: found }),
          ...(under && { beneath: under }),
        };
      },
      show: (next) => {
        if (isRemoved) throw removed("tall picture");
        if (isSameTall(state, next)) return;
        state = next;
        draw();
        this.markChanged();
      },
      remove: () => {
        if (isRemoved) return;
        state = undefined;
        rise();
        release();
        for (const node of [...front.nodes, ...(back?.nodes ?? [])]) {
          node.destroy();
        }
        this.markChanged();
      },
    };
  }
}

export class DrawnElement extends DrawnPart implements StageElement {
  grid: ReelGrid;
  readonly layoutGrids: readonly ReelGrid[];
  readonly pickable: boolean;
  readonly #sceneId: string;
  readonly #id: string;
  readonly #reels: readonly DrawnReel[];
  readonly #symbolHost: () => SymbolClipHost | undefined;
  readonly #part: ((name: string) => StagePart | undefined) | undefined;
  readonly #setSymbolWin:
    ((state: SymbolWinState | undefined) => void) | undefined;
  readonly #prepareSymbolGlows: (() => void) | undefined;
  readonly #prepareSymbolSolids: (() => void) | undefined;
  readonly #onLookChanged: (() => void) | undefined;
  #localMatrix: SceneMatrix = identity;
  #parentElement: DrawnElement | undefined;
  /** Set by the scene that builds it. */
  art: ElementArt | undefined;
  /** What this element plays on an open reel. */
  tallClips: () => TallClips | undefined = () => undefined;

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
    part?: (name: string) => StagePart | undefined,
    layoutGrids: readonly ReelGrid[] = [grid],
    gpuHooks?: DrawnPartGpuHooks,
    symbolWinHooks?: {
      readonly setSymbolWin: (state: SymbolWinState | undefined) => void;
      readonly prepareSymbolGlows?: () => void;
      readonly prepareSymbolSolids?: () => void;
      readonly onLookChanged: () => void;
    },
    onShade?: (brightness: number) => void,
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
      rest,
      gpuHooks,
      onShade,
    );
    this.#sceneId = sceneId;
    this.#id = id;
    this.#symbolHost = symbolHost;
    this.grid = grid;
    this.layoutGrids = layoutGrids;
    this.#reels = reels;
    this.pickable = pickable;
    this.#part = part;
    this.#setSymbolWin = symbolWinHooks?.setSymbolWin;
    this.#prepareSymbolGlows = symbolWinHooks?.prepareSymbolGlows;
    this.#prepareSymbolSolids = symbolWinHooks?.prepareSymbolSolids;
    this.#onLookChanged = symbolWinHooks?.onLookChanged;
    this.tallClips = () => gpuHooks?.tallClips?.(sceneId, id);
  }
  reel(column: number) {
    return reelOf(this.#id, this.#reels, column);
  }
  openReels() {
    return this.#reels.flatMap((reel, column) => (reel.isOpen ? [column] : []));
  }
  part(name: string) {
    return this.#part?.(name);
  }
  setSymbolWin(state: SymbolWinState | undefined) {
    this.#setSymbolWin?.(state);
  }
  prepareSymbolGlows() {
    this.#prepareSymbolGlows?.();
  }
  prepareSymbolSolids() {
    this.#prepareSymbolSolids?.();
  }
  /** Its own pictures in each layout and look. */
  artTextures: (() => readonly Texture[]) | undefined;
  endSymbolClip(request: {
    readonly clip: string;
    readonly symbol: string | null;
    readonly position: Json;
    readonly reason: "missing" | "refused";
    readonly problem: string;
  }): SymbolClipResult {
    const host = this.#symbolHost();
    if (host) return host.endSymbolClip({ scene: this.#sceneId, ...request });
    return fallbackSymbolResult(
      this.#sceneId,
      request.clip,
      request.symbol,
      request.position,
      request.reason,
      request.problem,
    );
  }
  stopSymbolClips(options: {
    readonly columns: readonly number[];
    readonly cut?: boolean;
  }) {
    this.#symbolHost()?.stopSymbolClips(
      this.#sceneId,
      { columns: options.columns },
      undefined,
      options.cut,
    );
  }
  override layoutChanged() {
    super.layoutChanged();
    for (const reel of this.#reels) reel.layoutChanged();
  }
  override lookChanged() {
    super.lookChanged();
    for (const reel of this.#reels) reel.lookChanged();
    this.#onLookChanged?.();
  }
  setTransform(local: SceneMatrix, parentElement?: DrawnElement) {
    this.#localMatrix = local;
    this.#parentElement = parentElement;
  }
  get parent(): DrawnElement | undefined {
    return this.#parentElement;
  }
  currentWorld(
    pose: { readonly x: number; readonly y: number } = this.pose,
  ): SceneMatrix {
    const local = {
      ...this.#localMatrix,
      tx: this.#localMatrix.tx + pose.x,
      ty: this.#localMatrix.ty + pose.y,
    };
    const parent = this.#parentElement?.currentWorld();
    return parent ? multiply(parent, local) : local;
  }
  #centerOf(box: Box, world: SceneMatrix) {
    const b = boxThrough(world, box);
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  }
  sceneCenter(pose: { readonly x: number; readonly y: number } = this.pose) {
    return this.#centerOf(this.rest, this.currentWorld(pose));
  }
  cellCenter(column: number, row: number) {
    const cell = this.grid.cells[column]?.[row];
    if (!cell) {
      throw new Error(
        `Reel cell (${column}, ${row}) is outside the reels of "${this.#sceneId}".`,
      );
    }
    return this.#centerOf(cell, this.currentWorld());
  }
  poseForSceneCenter(target: { readonly x: number; readonly y: number }) {
    const rest = this.sceneCenter({ x: 0, y: 0 });
    const dx = target.x - rest.x;
    const dy = target.y - rest.y;
    const parent = this.#parentElement?.currentWorld();
    if (!parent) return { x: dx, y: dy };
    const rel = relative(parent, {
      ...identity,
      tx: parent.tx + dx,
      ty: parent.ty + dy,
    });
    return Number.isFinite(rel.tx) && Number.isFinite(rel.ty)
      ? { x: rel.tx, y: rel.ty }
      : { x: dx, y: dy };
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
