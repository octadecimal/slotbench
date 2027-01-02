import {
  systemDescriptorSchema,
  type Json,
  type ReferenceTarget,
  type SystemContract,
} from "../../../contract/index.ts";

export function roundedRectPerimeter(
  width: number,
  height: number,
  corner = 0,
): number {
  if (width <= 0 || height <= 0) return 0;
  const r = Math.min(Math.max(0, corner), width / 2, height / 2);
  const straightW = Math.max(0, width - 2 * r);
  const straightH = Math.max(0, height - 2 * r);
  return 2 * (straightW + straightH) + 2 * Math.PI * r;
}

/** Maximum core dimension (px) for pre-baked symbol glow textures. */
export const symbolGlowMaxCore = 64;

/** Fractional padding on each side of a pre-baked symbol glow texture. */
export const symbolGlowPadRatio = 0.16;

/** Pixel dimensions of a pre-baked symbol glow texture for a symbol of `width` × `height`. */
export function symbolGlowDimensions(width: number, height: number) {
  const scale = Math.min(1, symbolGlowMaxCore / Math.max(1, width, height));
  const coreWidth = Math.max(1, Math.round(width * scale));
  const coreHeight = Math.max(1, Math.round(height * scale));
  const padX = Math.max(4, Math.round(coreWidth * symbolGlowPadRatio));
  const padY = Math.max(4, Math.round(coreHeight * symbolGlowPadRatio));
  return {
    coreWidth,
    coreHeight,
    padX,
    padY,
    width: coreWidth + padX * 2,
    height: coreHeight + padY * 2,
  };
}

/** A rectangle, in scene pixels. */
export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** How far a part is from how the scene draws it at rest. */
export interface Pose {
  /** Scene pixels to the right of its rest position. */
  readonly x: number;
  /** Scene pixels below its rest position. */
  readonly y: number;
  /** 1 is as at rest, and 0 cannot be seen. */
  readonly opacity: number;
  readonly visible: boolean;
}

/** One winning symbol shown above the reel-opening dark sheet in `symbols` win style. */
export interface SymbolWinCell {
  readonly reel: number;
  readonly row: number;
  /** Brightness multiplier `0..1` for the symbol above the sheet (`1` = full brightness). */
  readonly brightness: number;
  /** Opacity `0..1` for the soft pre-baked glow behind this symbol. */
  readonly glowOpacity: number;
  /** Scale factor around this cell's center (`1` when still or with reduced motion). */
  readonly scale?: number;
  /**
   * How much of the symbol's picture is added to itself as light, `0..1`. None is added
   * to a symbol that a clip draws, or to one that code draws.
   */
  readonly light?: number;
  /** Symbol id captured when leaving across a new spin so it travels with its strip. */
  readonly symbol?: string;
}

/** Reel-opening symbol-win presentation state (dark sheet, promoted winners, and non-winner scale). */
export interface SymbolWinState {
  /** Dark sheet opacity `0..1` over the reel opening, behind winning symbols and the reel frame. */
  readonly sheetOpacity: number;
  /** Scale factor around each non-winning symbol's cell center (`1` when still or with reduced motion). */
  readonly nonWinnerScale: number;
  /**
   * How bright each symbol that is not among the winners stays, `0..1`, by its own color.
   * Without it they keep theirs, and the sheet darkens them.
   */
  readonly othersBrightness?: number;
  /**
   * The color that a symbol goes toward as it loses brightness, as `#rrggbb`. Black
   * without one.
   */
  readonly dimColor?: string;
  /**
   * The size that a winner goes up to. With it, the stage makes each winner only as large
   * as fits beside the others and, where the reels are cut, inside their opening.
   */
  readonly fullScale?: number;
  /** Winning cells standing above the dark sheet. */
  readonly winners: readonly SymbolWinCell[];
  /** When true, winners track reel strip travel during a new spin until the sheet fades out. */
  readonly trackRoll?: boolean;
}

/**
 * An element of a scene, or one reel of its reel area. Every box and every place that
 * is given to it is in its own coordinates, so what is attached moves with it.
 */
export interface StagePart {
  /** What it fills at rest, in the current layout. The size to fit things in. */
  readonly rest: Box;
  /** The rectangle of the whole scene in this part's own coordinates, in the current layout. */
  readonly scene: Box;
  /** Whether the current layout shows it at rest. */
  readonly visibleAtRest: boolean;
  readonly pose: Pose;
  /** Hears a turn after every part of the scene has its new rest. Returns how to leave. */
  onLayout(listener: () => void): () => void;
  /** Moves it at once, to this far from rest. For a motion, call it on each frame. */
  move(x: number, y: number): void;
  fade(opacity: number): void;
  /** Overrides the layout's visibility, through turns and snaps, until a trigger does. */
  show(visible: boolean): void;
  /** Multiplies this element's brightness (`0..1`, `1` = normal) via tint without adding a layer. */
  shade?(brightness: number): void;
  /** Sets or clears symbol-win presentation inside a reel area (dark sheet + promoted winners). */
  setSymbolWin?(state: SymbolWinState | undefined): void;
  /** Prebuilds and uploads symbol glow textures for `symbols` win presentation. */
  prepareSymbolGlows?(): void;
  /** Measures the solid parts of the symbols, so that winners that grow never touch. */
  prepareSymbolSolids?(): void;
  /** Of an element that is a reel area: the reels on which a tall picture stands. */
  openReels?(): readonly number[];
  /** In front of its art and of what was attached before. */
  attachText(look: TextLook): TextNode;
  attachDrawing(slot?: CellSlotRef): DrawingNode;
  attachSymbol(
    center: { readonly x: number; readonly y: number },
    row?: number,
  ): SymbolNode;
}

export interface StageElement extends StagePart {
  /** The reels on which a tall picture stands, from 0. Empty outside a reel area. */
  openReels(): readonly number[];
  /** Where its middle is in the scene, in the current layout. */
  sceneCenter?(pose?: { readonly x: number; readonly y: number }): {
    readonly x: number;
    readonly y: number;
  };
  /** Where the middle of a cell of its reels is in the scene, in the current layout. */
  cellCenter?(
    column: number,
    row: number,
  ): { readonly x: number; readonly y: number };
  /** The reel area in this element's coordinates, in the current layout. */
  readonly grid: ReelGrid;
  /** Distinct reel grids across the scene's layouts (landscape and portrait), for prebuilding box stamps. */
  readonly layoutGrids?: readonly ReelGrid[];
  /**
   * One reel of the reel area, from 0. Only the element that is the reel area has them.
   * It has the same coordinates as that element. The opening of the reel area hides
   * what is outside, and an element's own attachments are in front of all reels.
   */
  reel(column: number): ReelPart;
  /** Nearest descendant element with this name (such as `"plate"` or `"label"`), if any. */
  part?(name: string): StagePart | undefined;
  /**
   * Ends a symbol clip request that cannot start on a cell (out of bounds, empty,
   * unpictured, or moving reel) using the stage's shared play counter and clipEnded event.
   */
  endSymbolClip(request: {
    readonly clip: string;
    readonly symbol: string | null;
    readonly position: Json;
    readonly reason: "missing" | "refused";
    readonly problem: string;
  }): SymbolClipResult;
  /**
   * Stops active symbol clips and standalone reel or game-placed glow/sheen clips
   * across the given reel columns in one atomic snapshot, so plays started from a
   * resulting clipEnded listener are not stopped. Sequences with a block on those
   * columns run on whole until they end or the game stops them.
   */
  stopSymbolClips(options: {
    readonly columns: readonly number[];
    readonly cut?: boolean;
  }): void;
}

/** How far above its symbol the faint copy of a rolling reel lies, in rows. */
export const trailRise = 0.187;

export interface ReelFrame {
  /** Distance from the start of this spin, in cells, without wrapping. */
  readonly distance: number;
  /** The distance at which the result is aligned with the grid. */
  readonly landsAt?: number;
  /**
   * The reel has arrived and only swings about its place, above or below it: its
   * distance no longer tells whether it still runs.
   */
  readonly landed?: true;
  /** The reel finished landing at this distance. */
  readonly settled?: true;
  /** Motion blur strength in `0..1` for this frame (0 = sharp, 1 = full blur). */
  readonly blur?: number;
  /** How opaque the faint copy above each symbol is in this frame. None without it. */
  readonly trail?: number;
  /** A color as `0xrrggbb` that the symbols are multiplied by. None is their own. */
  readonly tint?: number;
}

export interface ReelPart extends StagePart {
  /** A reel's pixel offset and strip position for one frame. Omit the frame at rest. */
  roll(y: number, frame?: ReelFrame): void;
  /**
   * Fades what passes the top and the bottom of the reel, over `zone` parts of a row of
   * the layout that is drawn. 0 cuts nothing. Absent where a stage has no soft edge.
   */
  fadeEdges?(zone: number): void;
  /** Makes the blurred pictures of the symbols, for a reel that blurs. */
  prepareBlur?(): void;
  /** Makes what the faint copies are drawn with, for a reel whose frames have them. */
  prepareTrail?(): void;
  /** A frame, an ordinary pixel move, or a return to rest. */
  onRoll(listener: (frame: ReelFrame | "move" | undefined) => void): () => void;
  /**
   * Makes the tall picture of this reel, hidden. It is the art of `picture`, as wide as
   * the reel or as high as its rows, with `beneath` under it and under the symbols.
   */
  attachTall(picture: StageElement, beneath?: StageElement): TallNode;
  /**
   * How much of what was attached for a row of this reel can be seen, and how far a
   * symbol of it has sunk.
   */
  fadeSlot(row: number, opacity: number, dive?: Dive): void;
  /**
   * Moves what is attached for a row of this reel on its own, by `down` rows below its
   * place: its picture, shadow, clip and drawing. 0 puts it back. It has no faint copy
   * while it is moved. With `entering` it comes from above the opening, and the top
   * edge cuts it by where it is.
   */
  moveSlot(row: number, down: number, entering?: boolean): void;
  /**
   * Says which symbols the reel's rows hold while they fall, from the top, before the
   * grid that is shown says so.
   */
  drop(column: readonly (string | null)[]): void;
  onDrop(listener: (column: readonly (string | null)[]) => void): () => void;
}

/** A symbol that sinks in its cell. Both measures are in parts of the cell's height. */
export interface Dive {
  readonly down: number;
  /** It cannot be seen below this height in its cell. */
  readonly waterline?: {
    readonly height: number;
    /** How far the line has risen into place, from 0 to 1. */
    readonly ramp: number;
  };
}

/** Where the tall picture of a reel is. */
export interface TallState {
  /** How far up it has come: 0 is below the reel's rows, and 1 is in place. */
  readonly rise: number;
  readonly opacity: number;
  /** The opacity of the picture beneath, which does not rise. */
  readonly beneath: number;
  /** The whole rows that the reel has rolled on since it came. */
  readonly rolled: number;
  /**
   * Where the clips are, for those that have one, and for which landing. A picture
   * with a clip does not rise.
   */
  readonly clip?: {
    readonly row: number | undefined;
    /** Milliseconds from its start. Without it, each stands where its loop starts. */
    readonly time?: number;
  };
}

export interface TallNode {
  /** The clips of the picture and of the one beneath for a landing in this row. */
  clips(row?: number): {
    readonly picture?: TallClip;
    readonly beneath?: TallClip;
  };
  /** Undefined hides it. */
  show(state: TallState | undefined): void;
  remove(): void;
}

/** What a symbol is made of, as far as its fall and its knock go. */
export type SymbolMaterial = "light" | "hanging" | "heavy" | "ringing";

export interface ReelGrid {
  readonly opening: Box;
  readonly columns: number;
  readonly rows: number;
  /** The box of each cell: a list for each reel, from the top. */
  readonly cells: readonly (readonly Box[])[];
  /** Which symbol ids the scene has a picture for. */
  readonly symbols: ReadonlySet<string>;
  /** The symbols that name what they are made of. */
  readonly materials?: ReadonlyMap<string, SymbolMaterial>;
  /** The scene's grid at rest: a list for each reel, from the top. */
  readonly rest: readonly (readonly string[])[];
  /** Extra strip rows needed above and below the opening for pictures and shadows (and blur when used). */
  readonly stripPadding?: {
    readonly above: number;
    readonly below: number;
    readonly blurAbove?: number;
    readonly blurBelow?: number;
  };
}

/** Identifies one strip slot on a reel so fallback drawing and text can scale and lift with their cell. */
export interface CellSlotRef {
  readonly row: number;
  readonly center: { readonly x: number; readonly y: number };
}

export interface TextLook {
  /** The height of the letters, in scene pixels. Text that does not fit is smaller. */
  readonly size: number;
  /** As in `#ffcc00`. */
  readonly color: string;
  readonly align?: "left" | "center" | "right";
  /** What it must fit in. A function follows the rest box when it changes. */
  readonly within?: Box | ((rest: Box) => Box);
  /** When true, builds digits and currency affixes once onto an atlas so count-up steps upload nothing. */
  readonly digits?: boolean;
  /** Optional strip slot on a reel so pictureless symbol labels scale and promote with their cell. */
  readonly slot?: CellSlotRef;
}

export interface TextRoom {
  readonly width?: number;
  readonly above?: number;
  readonly below?: number;
}

/** Once it is removed, writing to it throws, and removing it again does nothing. */
export interface TextNode {
  write(text: string): void;
  scale(factor: number): void;
  /** Fades the text without affecting the rest of its element. 1 is full, 0 is hidden. */
  fade?(opacity: number): void;
  /** Largest scale factor that keeps `words` inside its box and optional surrounding room. */
  maxScale(words: string, room?: number | TextRoom): number;
  /** Prebuilds and uploads ready digit/affix textures for a formatted sample string. */
  prepare?(sample: string, locale?: string): void;
  remove(): void;
}

/** Once it is removed, drawing on it throws, and removing it again does nothing. */
export interface DrawingNode {
  /** Replaces what it showed. The first shape is at the back. */
  draw(shapes: readonly Shape[]): void;
  /** Prebuilds and uploads any cached stamp/light/sheen textures for these shapes without drawing them. */
  prepare?(shapes: readonly Shape[]): void;
  remove(): void;
}

export type SymbolClipPayload = {
  readonly clip: string;
  readonly subject: Json;
  readonly position: Json;
  readonly play: number;
};

export type SymbolClipMarkerPayload = SymbolClipPayload & {
  readonly marker: string;
  readonly at: number;
};

export type SymbolClipResult = SymbolClipPayload & {
  readonly reason: "finished" | "stopped" | "sceneOff" | "missing" | "refused";
  readonly problem?: string;
};

/** Parses a reel position given as `[column, row]` or `{ column, row }`. */
export function parseReelPosition(
  value: Json | undefined,
  options?: { readonly allowNegative?: boolean },
):
  | {
      readonly ok: true;
      readonly position?: { readonly column: number; readonly row: number };
    }
  | { readonly ok: false; readonly problem: string } {
  if (value === undefined || value === null) return { ok: true };
  let column: unknown;
  let row: unknown;
  if (Array.isArray(value)) {
    const items: readonly unknown[] = value;
    if (items.length !== 2) {
      return {
        ok: false,
        problem: "The reel position must be { column, row } or [column, row].",
      };
    }
    column = items[0];
    row = items[1];
  } else if (typeof value === "object") {
    ({ column, row } = value as Record<string, unknown>);
  } else {
    return {
      ok: false,
      problem: "The reel position must be { column, row } or [column, row].",
    };
  }
  if (
    typeof column !== "number" ||
    typeof row !== "number" ||
    !Number.isInteger(column) ||
    !Number.isInteger(row) ||
    (!options?.allowNegative && (column < 0 || row < 0))
  ) {
    return {
      ok: false,
      problem:
        "The reel position must have non-negative integer column and row.",
    };
  }
  return { ok: true, position: { column, row } };
}

/** Target for `stage.moveTo`: another element in the same scene, or a cell of its reels. */
export type MoveToTarget =
  | { readonly element: string }
  | { readonly column: number; readonly row: number };

/** Parses a `moveTo` target given as `{ element }` (or `{ scene, element }`) or `{ column, row }`. */
export function parseMoveToTarget(
  value: Json | undefined,
  scene?: string,
  movingElement?: string,
):
  | { readonly ok: true; readonly target: MoveToTarget }
  | { readonly ok: false; readonly problem: string } {
  const bad = "The moveTo target must be { element } or { column, row }.";
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, problem: bad };
  }
  const record = value as Record<string, unknown>;
  if ("element" in record) {
    const { element: el, scene: sc } = record;
    if (
      typeof el !== "string" ||
      !el ||
      (sc !== undefined && (typeof sc !== "string" || !sc))
    ) {
      return { ok: false, problem: bad };
    }
    if (scene !== undefined && sc !== undefined && sc !== scene) {
      return {
        ok: false,
        problem: `The moveTo target "${el}" must be in scene "${scene}".`,
      };
    }
    if (movingElement !== undefined && el === movingElement) {
      return {
        ok: false,
        problem: `Cannot move element "${movingElement}" to itself.`,
      };
    }
    return { ok: true, target: { element: el } };
  }
  const cell = parseReelPosition(value);
  return cell.ok && cell.position
    ? { ok: true, target: cell.position }
    : { ok: false, problem: cell.ok ? bad : cell.problem };
}

export interface SymbolClipOptions {
  readonly blend?: number;
  readonly strength?: number;
  /** When true, avoids restarting if the same clip name is already playing on this cell. */
  readonly dedupe?: boolean;
  readonly onStarted?: (payload: SymbolClipPayload) => void;
  readonly onMarker?: (payload: SymbolClipMarkerPayload) => void;
}

/** Once it is removed, showing a symbol throws, and removing it again does nothing. */
export interface SymbolNode {
  show(id: string | undefined): void;
  /** Plays a clip by name on the symbol shown in this grid cell. */
  playClip(
    clip: string,
    options?: SymbolClipOptions,
  ): Promise<SymbolClipResult>;
  /** Stops active symbol clips and standalone glow/sheen clips on this grid cell (emitting clipEnded with reason "stopped"). Sequences with a block here run on until they end or the game stops them. */
  stopClips(clip?: string, options?: { readonly cut?: boolean }): void;
  remove(): void;
}

export interface ColorStop {
  readonly offset: number;
  readonly color: string;
  readonly opacity?: number;
}

export interface LinearGradient {
  readonly kind: "linear";
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly stops: readonly ColorStop[];
}

export interface RadialGradient {
  readonly kind: "radial";
  readonly x0: number;
  readonly y0: number;
  readonly r0: number;
  readonly x1: number;
  readonly y1: number;
  readonly r1: number;
  readonly stops: readonly ColorStop[];
}

export type Paint = string | LinearGradient | RadialGradient;

export interface ShapeShadow {
  readonly color: string;
  readonly opacity?: number;
  readonly blur: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

export type ShapeOpening =
  | ({ readonly shape: "rectangle"; readonly corner?: number } & Box)
  | {
      readonly shape: "polygon";
      readonly points: readonly { readonly x: number; readonly y: number }[];
    };

export type Shape = {
  /** As in `#ffcc00`, or a gradient. */
  readonly fill?: Paint;
  readonly line?: Paint;
  readonly lineWidth?: number;
  readonly opacity?: number;
  /** When `"add"`, additive shapes draw in front of normal shapes at the same layer. */
  readonly blend?: "normal" | "add";
  readonly lineCap?: "butt" | "round";
  readonly lineJoin?: "miter" | "round";
  readonly dash?: readonly number[];
  readonly dashOffset?: number;
  readonly shadow?: ShapeShadow;
  readonly clip?: Box;
} & (
  | ({
      readonly shape: "rectangle";
      readonly corner?: number;
      readonly openings?: readonly ShapeOpening[];
    } & Box)
  | ({ readonly shape: "ellipse" } & Box)
  | {
      readonly shape: "polygon";
      readonly points: readonly { readonly x: number; readonly y: number }[];
    }
  | ({
      readonly shape: "corners";
      readonly corner: number;
      readonly arm: number;
    } & Box)
  | {
      readonly shape: "stamp";
      readonly key: string;
      readonly bounds: Box;
      readonly shapes: readonly Shape[];
      readonly x: number;
      readonly y: number;
      readonly scaleX?: number;
      readonly scaleY?: number;
      /** Reveals the stamp progressively during arrival (around a perimeter or growing corner arms). */
      readonly reveal?:
        | {
            readonly kind?: "perimeter";
            readonly width: number;
            readonly height: number;
            readonly corner: number;
            readonly inset: number;
            readonly progress: number;
          }
        | {
            readonly kind: "corner";
            readonly corner: "tl" | "tr" | "bl" | "br";
            readonly originX: number;
            readonly originY: number;
            readonly radius: number;
            readonly arm: number;
            readonly fullArm: number;
          };
    }
);

/** What a clip plays on, as plain facts without importing `@slotbench/motion`. */
export type ClipSubject =
  | { readonly kind: "element"; readonly id: string }
  | { readonly kind: "scene" }
  | { readonly kind: "symbol"; readonly id: string };

/** One named marker in a sequence, at milliseconds from its start. */
export interface ClipMarkerFact {
  readonly name: string;
  readonly at: number;
}

/** What the stage core needs to know about a clip in a scene's motion document. */
export interface ClipFact {
  readonly name: string;
  readonly subject: ClipSubject;
  /** Duration in milliseconds, or Infinity when repeating or endless. */
  readonly length: number;
  readonly repeating: boolean;
  /** Where the loop of a repeating movement starts, in milliseconds. */
  readonly loopStart?: number;
  /** Whether the clip requires a reel position from the game. */
  readonly needsPosition?: boolean;
  /** Named markers sorted by `at` (for sequences). */
  readonly markers?: readonly ClipMarkerFact[];
  /** For standalone glow or sheen clips targeting a reel cell or a game-picked cell. */
  readonly reelPlace?:
    | { readonly kind: "game" }
    | { readonly kind: "reel"; readonly column: number; readonly row: number };
}

/** Shared lookup for element clips by element id and name. */
export function matchingElementClips(
  clips: readonly ClipFact[] | undefined,
  elementId: string,
  name: string,
): ClipFact[] {
  return (clips ?? []).filter(
    (clip) =>
      clip.subject.kind === "element" &&
      clip.subject.id === elementId &&
      clip.name === name,
  );
}

/** A clip that an open reel plays on its tall picture, or on the one beneath. */
export interface TallClip {
  readonly name: string;
  /** When the reel counts as open, in ms: where its loop starts, or its end. */
  readonly opensAt: number;
  /** Whether it goes on until it is stopped. */
  readonly loops: boolean;
}

/**
 * The clip for a landing in this row, counted from the top, as `opens-1`. Without a row,
 * or without a clip for it, it is `opens`.
 */
export function tallClip(
  clips: readonly ClipFact[] | undefined,
  elementId: string,
  row?: number,
): TallClip | undefined {
  const only = (name: string) => {
    const found = matchingElementClips(clips, elementId, name);
    return found.length === 1 ? found[0] : undefined;
  };
  const clip =
    (row === undefined ? undefined : only(`opens-${row + 1}`)) ?? only("opens");
  return (
    clip && {
      name: clip.name,
      opensAt: clip.loopStart ?? clip.length,
      loops: clip.repeating,
    }
  );
}

/** Shared lookup for scene clips by name. */
export function matchingSceneClips(
  clips: readonly ClipFact[] | undefined,
  name: string,
): ClipFact[] {
  return (clips ?? []).filter(
    (clip) => clip.subject.kind === "scene" && clip.name === name,
  );
}

/** Shared lookup for symbol clips by symbol id and name. */
export function matchingSymbolClips(
  clips: readonly ClipFact[] | undefined,
  symbolId: string,
  name: string,
): ClipFact[] {
  return (clips ?? []).filter(
    (clip) =>
      clip.subject.kind === "symbol" &&
      clip.subject.id === symbolId &&
      clip.name === name,
  );
}

/** The stage as a module sees it. */
export interface Stage {
  readonly reducedMotion: boolean;
  /** Fires when the engine begins or resumes walking steps after a snap/jump. */
  readonly onWalk?: (listener: () => void) => () => void;
  /**
   * The element that a reference points to, on stage or not. Undefined when the
   * reference is not set, and the module skips that part.
   */
  element(reference: ReferenceTarget): StageElement;
  element(reference: ReferenceTarget | undefined): StageElement | undefined;
}

const scene = { scene: { type: "scene" } } as const;
const look = { type: "text", optional: true } as const;
const element = { element: { type: "element" } } as const;
const position = {
  type: "number",
  about: "Its place in the list of scenes. 0 is the front.",
} as const;
const ms = {
  type: "number",
  optional: true,
  about: "How long it takes. At once when there is none.",
} as const;
const clipName = { clip: { type: "text" } } as const;
const blend = {
  type: "number",
  optional: true,
  about:
    "Milliseconds to blend from what plays now. Defaults to 120; 0 shows it at once.",
} as const;
const strength = {
  type: "number",
  optional: true,
  about: "Multiplier from 0 to 1 for the clip's strength. Defaults to 1.",
} as const;
const reelPosition = {
  type: "data",
  optional: true,
  about:
    "Reel position `{ column, row }` or `[column, row]` when the clip's place is chosen by the game.",
} as const;
const playIdentity = {
  clip: { type: "text" },
  subject: { type: "data" },
  position: { type: "data" },
  play: { type: "number" },
} as const;
const problem = { type: "text", optional: true } as const;

/**
 * A snap returns to rest only what the triggers moved, faded, showed or hid. It gives
 * visibility decided by a trigger back to the layout, ends every running clip, and
 * restarts idle clips. What a module placed or attached stays, and so do the scenes on
 * stage.
 */
export const stage: SystemContract<Stage> = {
  descriptor: systemDescriptorSchema.parse({
    name: "stage",
    about: "The ordered list of scenes on screen, and their elements.",
    triggers: {
      bringOn: {
        about: "Puts a scene on stage, in front unless a position is given.",
        with: { ...scene, position: { ...position, optional: true } },
        finishes: "sceneOn",
      },
      takeOff: { with: scene, finishes: "sceneOff" },
      reorder: {
        about: "Moves a scene in front of others, or behind them.",
        with: { ...scene, position },
        finishes: "reordered",
      },
      setLook: {
        about:
          "Changes the scene's look. Omit the look to restore the normal one.",
        with: { ...scene, look, ms },
        finishes: "lookSet",
      },
      move: {
        about: "Moves an element to a distance from its rest position.",
        with: { ...element, x: { type: "number" }, y: { type: "number" }, ms },
        finishes: "moved",
      },
      moveTo: {
        about: "Moves an element to another element or a reel cell.",
        with: {
          ...element,
          target: {
            type: "data",
            about: "`{ element }` or `{ column, row }`.",
          },
          ms,
          arc: {
            type: "number",
            optional: true,
            about: "Bow height, in parts of the distance.",
          },
        },
        finishes: "moved",
      },
      fade: {
        about: "Fades an element. 1 is as at rest, and 0 cannot be seen.",
        with: { ...element, to: { type: "number" }, ms },
        finishes: "faded",
      },
      show: { with: element, finishes: "elementShown" },
      hide: { with: element, finishes: "elementHidden" },
      playClip: {
        about:
          "Plays a clip on an element, by name. Finishes when the clip ends or is stopped; a snap cuts it short silently without clipEnded.",
        with: { ...element, ...clipName, blend, strength },
        finishes: "clipEnded",
      },
      playSceneClip: {
        about:
          "Plays one of the scene's own clips, with an optional reel position. Finishes when it ends or is stopped; a snap cuts it short silently without clipEnded.",
        with: {
          ...scene,
          ...clipName,
          position: reelPosition,
          blend,
          strength,
        },
        finishes: "clipEnded",
      },
      stopClip: {
        about:
          "Stops a playing clip by its number, or stops matching clips on an element or scene. A snap stops all clips silently without clipStopped.",
        with: {
          play: {
            type: "number",
            optional: true,
            about: "The playing number to stop.",
          },
          element: {
            type: "element",
            optional: true,
            about: "Stop matching clips on this element.",
          },
          scene: {
            type: "scene",
            optional: true,
            about: "Stop matching clips on this scene.",
          },
          clip: {
            type: "text",
            optional: true,
            about: "Only stop playings of this clip name.",
          },
          quiet: {
            type: "boolean",
            optional: true,
            about: "Do not report an error if no matching clip is playing.",
          },
          fadeMs: {
            type: "number",
            optional: true,
            about: "Fade active effects out softly over this duration in ms.",
          },
          position: reelPosition,
        },
        finishes: "clipStopped",
      },
    },
    events: {
      sceneOn: { with: scene },
      sceneOff: { with: scene },
      reordered: { with: scene },
      lookSet: {
        with: { ...scene, look, problem },
      },
      moved: { with: element },
      faded: { with: element },
      elementShown: { with: element },
      elementHidden: { with: element },
      clipStarted: { with: playIdentity },
      clipMarker: {
        with: {
          ...playIdentity,
          marker: { type: "text" },
          at: { type: "number" },
        },
      },
      clipEnded: {
        with: { ...playIdentity, reason: { type: "text" }, problem },
      },
      clipStopped: { with: { ...playIdentity, problem } },
    },
    reads: {
      scenes: {
        about: "The ids of the scenes on stage, front first.",
        gives: "data",
      },
      look: {
        about: "The scene's current look, or null for normal.",
        with: scene,
        gives: "data",
      },
      playing: {
        about:
          "Active clip playings, each with clip, subject, position and play.",
        gives: "data",
      },
      idle: {
        about: "Active idle clips on stage, each with scene, element and clip.",
        gives: "data",
      },
    },
  }),
};
