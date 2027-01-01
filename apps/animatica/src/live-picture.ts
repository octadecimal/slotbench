import {
  clipPictureIds,
  momentCellState,
  momentIdleAllowed,
  momentPlan,
  motionPictureIds,
  sceneArtworkPictureIds,
  type MomentPlan,
  type PreviewMoment,
} from "@slotbench/animatica-document";
import {
  clipEnd,
  clipSubject,
  fitFrameBox,
  resolvePlace,
  scenePictures,
  type Clip,
  type MotionDocument,
  type Place,
  type ReelPosition,
  type Rig,
  type RigTarget,
  type Sequence,
} from "@slotbench/motion";
import {
  playMotion,
  rigPictureIds,
  type MotionPlayer,
  type MotionScene,
  type RigLayer,
} from "@slotbench/motion/pixi";
import {
  coveragePicture,
  drawScene,
  gridForLayout,
  lightEffectPixels,
  lightEffectSource,
  symbolImage,
  transformPoint,
  type BuiltScene,
  type Clip as SceneClip,
  type Sprite as SceneSprite,
} from "@slotbench/scene";
import {
  Application,
  BufferImageSource,
  Container,
  Graphics,
  ImageSource,
  Matrix,
  Mesh,
  MeshGeometry,
  Rectangle,
  RenderLayer,
  Sprite,
  Texture,
} from "pixi.js";
import {
  applyColumnSpin,
  buildColumnSpinGeometry,
  drawWinFrames,
  resetColumnSpin,
  type ColumnSpinGeometry,
} from "./moment-playback.ts";
import {
  clipCertainlyStill,
  playableDirectSequenceBlocks,
  sceneForDrawing,
  type LayoutName,
} from "./scene-model.ts";

export type SoloTarget =
  | { readonly kind: "element"; readonly id: string }
  | { readonly kind: "symbol"; readonly id: string }
  | null;

export interface CandidateFramesPreview {
  readonly url: string;
  readonly count: number;
  readonly columns: number;
  readonly fps: number;
  readonly repeat: boolean;
  readonly size: number;
}

export interface PictureLoadError {
  readonly pictureId: string;
  readonly label: string;
}

export interface LivePictureStatus {
  readonly pictureErrors: readonly PictureLoadError[];
  readonly canPlay: boolean;
  readonly drawError: string | null;
}

export interface LivePictureOptions {
  readonly container: HTMLElement;
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly playableClipIds: ReadonlySet<string>;
  readonly playableIdleClipIds: ReadonlySet<string>;
  readonly pictureLabels: ReadonlyMap<string, string>;
  readonly layout: LayoutName;
  readonly look?: string | undefined;
  readonly playing: boolean;
  readonly examplePositionFor?: (clipId: string) => ReelPosition;
  readonly loadPicture: (pictureId: string) => Promise<Uint8Array>;
  readonly onStatus?: (status: LivePictureStatus) => void;
  readonly onActiveClipChange?: (clipId: string | null) => void;
  readonly onSoloTimeSave?: (clipId: string, progressMs: number) => void;
  readonly onMomentProgress?: (timeMs: number, done: boolean) => void;
  readonly onMomentDone?: () => void;
  readonly onParticleCount?: (count: number) => void;
  readonly preserveDrawingBuffer?: boolean;
}

export interface LivePictureStats {
  readonly drawCount: number;
  readonly clockMs: number;
  readonly playing: boolean;
  readonly rafScheduled: boolean;
  readonly activeInstances: number;
  readonly particleCount: number;
  readonly activeSoloStartAt: number | null;
  readonly momentDurationMs: number | null;
  readonly particleCountSamples: readonly number[];
  readonly frameIntervalsMs: readonly number[];
  readonly drawDurationsMs: readonly number[];
  readonly frontChildren: number;
  readonly heldTextureCount: number;
  readonly heldBitmapCount: number;
  readonly elementMeshX: Readonly<
    Record<string, { readonly atRest: boolean; readonly x: number | null }>
  >;
  readonly reelCellDrawnCount: Readonly<Record<string, number>>;
}

let activeLivePictureInstances = 0;

/**
 * Counts moving symbol rig drawings inside a reel cell container.
 * Moving symbol rigs are plain Containers from createRigDrawing; skip Sprites such as cell glow lights.
 */
export function countVisibleRigDrawings(
  parent: Container,
  rest: Container,
): number {
  let count = 0;
  for (const child of parent.children) {
    if (
      child !== rest &&
      !(child instanceof Sprite) &&
      !child.destroyed &&
      child.visible &&
      child.renderable
    ) {
      count += 1;
    }
  }
  return count;
}

export interface LivePictureController {
  setPlaying(playing: boolean): void;
  setLayout(layout: LayoutName): void;
  setSoloTarget(target: SoloTarget): void;
  setMoment(
    moment: PreviewMoment | null,
    options?: {
      readonly restart?: boolean;
      readonly restoreTimeMs?: number;
      readonly playing?: boolean;
    },
  ): void;
  getActiveMoment(): PreviewMoment | null;
  playClip(
    clipId: string,
    options?: {
      readonly loop?: boolean;
      readonly timeMs?: number;
      readonly playing?: boolean;
    },
  ): boolean;
  mountSequence(clipId: string, timeMs: number, shouldPlay: boolean): boolean;
  stopClip(options?: { readonly saveTime?: boolean }): void;
  getActiveSoloClipId(): string | null;
  pickPlaceAt(
    sceneX: number,
    sceneY: number,
    mode: "place" | "example",
  ): Place | null;
  update(
    motion: MotionDocument | undefined,
    playableClipIds: ReadonlySet<string>,
    playableIdleClipIds: ReadonlySet<string>,
  ): void;
  seek(timeMs: number): void;
  seekSequence(timeMs: number): void;
  getSequenceTimeMs(): number | null;
  getMovementTimeMs(): number | null;
  getFramesFrameIndex(): number | null;
  setCandidatePreview(preview: CandidateFramesPreview | null): void;
  resize(): void;
  getStats(): LivePictureStats;
  resetStats(): void;
  getCanvas(): HTMLCanvasElement;
  destroy(): void;
}

interface ElementSlot {
  readonly parent: Container;
  readonly rest: Container;
  readonly front: Container;
  readonly layers: RigLayer[];
}

interface IdleScheduleEntry {
  readonly clip: Clip;
  readonly duration: number;
  readonly target?: {
    readonly kind: "element" | "symbol";
    readonly id: string;
  };
  readonly position?: ReelPosition;
  nextStartMs: number;
  activeId: number | undefined;
}

interface ActiveSoloClip {
  clip: Clip;
  readonly targetKey: string;
  originAt: number;
  startAt: number;
  endAt: number;
  readonly loop: boolean;
  readonly activeIds: number[];
  cycleEnded?: boolean;
}

interface AlphaMap {
  readonly width: number;
  readonly height: number;
  readonly alpha: Uint8Array;
}

interface PickSpriteEntry {
  readonly kind: "element" | "reel";
  readonly place: Place;
  readonly imageId: string;
  readonly stored: boolean;
  readonly opacity: number;
  readonly size: { readonly width: number; readonly height: number };
  readonly transform: SceneSprite["transform"];
  readonly cellBox?: Box | undefined;
  readonly clip?: SceneClip | undefined;
}

const SOLO_LOOP_PAUSE_MS = 500;
const PICK_ALPHA_THRESHOLD = 16;

const PICKABLE_ELEMENT_KINDS = new Set([
  "background",
  "foreground",
  "frame",
  "panel",
  "overlay",
  "prop",
]);

function inverseTransformPoint(
  transform: SceneSprite["transform"],
  x: number,
  y: number,
): { readonly u: number; readonly v: number } | undefined {
  const { a, b, c, d, tx, ty } = transform;
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-9) return undefined;
  const dx = x - tx;
  const dy = y - ty;
  return {
    u: (d * dx - c * dy) / det,
    v: (-b * dx + a * dy) / det,
  };
}

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

function computeSpriteBox(
  size: { readonly width: number; readonly height: number },
  transform: {
    readonly a: number;
    readonly b: number;
    readonly c: number;
    readonly d: number;
    readonly tx: number;
    readonly ty: number;
  },
): Box {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const u of [0, size.width]) {
    for (const v of [0, size.height]) {
      const pt = transformPoint(transform, { x: u, y: v });
      if (pt.x < minX) minX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y > maxY) maxY = pt.y;
    }
  }
  return {
    x: minX,
    y: minY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

function unionBox(a: Box | undefined, b: Box): Box {
  if (!a) return b;
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.width, b.x + b.width);
  const y1 = Math.max(a.y + a.height, b.y + b.height);
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const IDENTITY_MATRIX = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } as const;

function toPixiMatrix(m: {
  readonly a: number;
  readonly b: number;
  readonly c: number;
  readonly d: number;
  readonly tx: number;
  readonly ty: number;
}): Matrix {
  return new Matrix(m.a, m.b, m.c, m.d, m.tx, m.ty);
}

function activeLayoutSize(scene: BuiltScene, layout: LayoutName) {
  return layout === "portrait" && scene.layouts.portrait
    ? scene.layouts.portrait.size
    : scene.layouts.landscape.size;
}

function collectRequiredPictureIds(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
): Set<string> {
  const ids = sceneArtworkPictureIds(scene);
  for (const id of motionPictureIds(motion)) ids.add(id);
  return ids;
}

function detectPictureMime(bytes: Uint8Array): "image/webp" | "image/png" {
  if (
    bytes.byteLength >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return "image/png";
}

async function decodeBitmapTexture(
  bytes: Uint8Array,
  smooth: boolean,
  expectedSize?: { readonly width: number; readonly height: number },
): Promise<{ readonly texture: Texture; readonly bitmap: ImageBitmap }> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const bitmap = await createImageBitmap(
    new Blob([copy], { type: detectPictureMime(bytes) }),
    {
      premultiplyAlpha: "premultiply",
      colorSpaceConversion: "none",
    },
  );
  if (
    expectedSize &&
    (bitmap.width !== expectedSize.width ||
      bitmap.height !== expectedSize.height)
  ) {
    const actualW = bitmap.width;
    const actualH = bitmap.height;
    bitmap.close();
    throw new Error(
      `Picture size mismatch (${actualW.toString()}x${actualH.toString()}, expected ${expectedSize.width.toString()}x${expectedSize.height.toString()}).`,
    );
  }
  const texture = new Texture({
    source: new ImageSource({
      resource: bitmap,
      alphaMode: "premultiplied-alpha",
      autoGenerateMipmaps: smooth,
      scaleMode: smooth ? "linear" : "nearest",
    }),
  });
  return { texture, bitmap };
}

async function decodeRawRgba(bytes: Uint8Array): Promise<{
  readonly width: number;
  readonly height: number;
  readonly rgba: Uint8Array;
}> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const bitmap = await createImageBitmap(
    new Blob([copy], { type: detectPictureMime(bytes) }),
    {
      premultiplyAlpha: "none",
      colorSpaceConversion: "none",
    },
  );
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("2D canvas context is unavailable.");
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return {
      width: bitmap.width,
      height: bitmap.height,
      rgba: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    };
  } finally {
    bitmap.close();
  }
}

async function buildMaskTexture(
  clip: SceneClip,
  bytes: Uint8Array,
): Promise<Texture> {
  const { width, height, rgba } = await decodeRawRgba(bytes);
  if (width !== clip.size.width || height !== clip.size.height) {
    throw new Error(
      `Reel mask "${clip.imageId ?? ""}" size mismatch (${width.toString()}x${height.toString()}).`,
    );
  }
  const coverage = coveragePicture(
    { ...clip, transform: IDENTITY_MATRIX },
    clip.size,
    new Map([[clip.imageId ?? "", rgba]]),
  );
  return new Texture({
    source: new BufferImageSource({
      width: clip.size.width,
      height: clip.size.height,
      resource: coverage,
      format: "rgba8unorm",
      scaleMode: "nearest",
    }),
  });
}

/**
 * Builds a preview-only copy of a motion document where every "game" place
 * is resolved to a fixed reel cell:
 * - Leaf effects and frames with place.kind === "game" get their clip's own
 *   stored example position (or the middle of the reels).
 * - Sequence blocks that explicitly choose place.kind === "game" get the
 *   middle of the reels.
 * - Sequence blocks that inherit "game" from their clip (block.place === undefined)
 *   get that clip's own stored example position (or the middle of the reels).
 * - Sequence blocks targeting a symbol movement clip without a fixed reel place
 *   get the middle of the reels.
 * The original document and stored examples are never mutated.
 */
export function resolvePreviewMotion(
  motion: MotionDocument,
  middle: ReelPosition,
  examplePositionFor?: (clipId: string) => ReelPosition,
): MotionDocument {
  const exampleOf = (clipId: string): ReelPosition => {
    const pos = examplePositionFor?.(clipId) ?? middle;
    return { column: pos.column, row: pos.row };
  };
  const rawById = new Map<string, Clip>();
  for (const clip of motion.clips) {
    rawById.set(clip.id, clip);
  }
  const clips: Clip[] = motion.clips.map((clip) => {
    if (clip.kind === "effect" || clip.kind === "frames") {
      if (clip.place.kind === "game") {
        return {
          ...clip,
          place: { kind: "reel", ...exampleOf(clip.id) },
        };
      }
      return clip;
    }
    if (clip.kind === "sequence") {
      const blocks = clip.blocks.map((block) => {
        const child = rawById.get(block.clipId);
        if (!child || child.kind === "sequence") return block;
        if (block.place !== undefined) {
          if (block.place.kind === "game") {
            return {
              ...block,
              place: {
                kind: "reel" as const,
                column: middle.column,
                row: middle.row,
              },
            };
          }
          return block;
        }
        if (
          (child.kind === "effect" || child.kind === "frames") &&
          child.place.kind === "game"
        ) {
          return {
            ...block,
            place: { kind: "reel" as const, ...exampleOf(child.id) },
          };
        }
        if (clipSubject(child).kind === "symbol") {
          return {
            ...block,
            place: {
              kind: "reel" as const,
              column: middle.column,
              row: middle.row,
            },
          };
        }
        return block;
      });
      return { ...clip, blocks };
    }
    return clip;
  });
  return {
    schemaVersion: motion.schemaVersion,
    rigs: motion.rigs,
    clips,
  };
}

export function loopStartFor(
  originAt: number,
  duration: number,
  nowMs: number,
): { readonly originAt: number; readonly startAt: number } {
  const anchor = nowMs < originAt ? 0 : originAt;
  if (!Number.isFinite(duration)) {
    return { originAt: anchor, startAt: anchor };
  }
  const cycle = duration + SOLO_LOOP_PAUSE_MS;
  return {
    originAt: anchor,
    startAt: anchor + Math.floor((nowMs - anchor) / cycle) * cycle,
  };
}

/** Full repeat round (ms) of a solo clip, including the 0.5 s pause where applicable. */
export function soloRoundMs(clip: Clip): number {
  if (clip.kind === "sequence") {
    return clip.length + SOLO_LOOP_PAUSE_MS;
  }
  if (clip.kind === "movement") {
    const full = clip.length + clip.hold;
    if (clip.loop && clip.loop.start < Math.min(clip.loop.end, full)) {
      return Math.min(clip.loop.end, full);
    }
    return full + SOLO_LOOP_PAUSE_MS;
  }
  const end = clipEnd(clip);
  return Number.isFinite(end) ? end + SOLO_LOOP_PAUSE_MS : Infinity;
}

/** Single progress calculation (ms) for pausing/freezing/timing any open sequence, effect, or movement clip. */
export function soloProgressMs(
  solo: {
    readonly clip: Clip;
    readonly loop: boolean;
    readonly originAt: number;
    readonly startAt: number;
  },
  clockMs: number,
): number {
  if (solo.clip.kind === "sequence") {
    return Math.max(0, clockMs - solo.startAt) % soloRoundMs(solo.clip);
  }
  if (solo.clip.kind === "movement") {
    const mov = solo.clip;
    const fullTime = mov.length + mov.hold;
    if (mov.loop && mov.loop.start < Math.min(mov.loop.end, fullTime)) {
      const elapsed = Math.max(0, clockMs - solo.startAt);
      const end = Math.min(mov.loop.end, fullTime);
      if (elapsed < end) return elapsed;
      return mov.loop.start + ((elapsed - end) % (end - mov.loop.start));
    }
    if (solo.loop && Number.isFinite(fullTime)) {
      const timing = loopStartFor(solo.originAt, fullTime, clockMs);
      return Math.max(0, clockMs - timing.startAt);
    }
    return Math.min(fullTime, Math.max(0, clockMs - solo.startAt));
  }
  const dur = clipEnd(solo.clip);
  if (solo.loop && Number.isFinite(dur)) {
    const timing = loopStartFor(solo.originAt, dur, clockMs);
    return Math.max(0, clockMs - timing.startAt);
  }
  return Math.max(0, clockMs - solo.startAt);
}

/** Evaluates whether a saved progressMs still fits the clip as it is now; otherwise starts at 0. */
export function effectiveSavedProgressMs(
  clip: Clip,
  savedProgressMs: number,
): number {
  return savedProgressMs < soloRoundMs(clip) ? savedProgressMs : 0;
}

/** Restores startAt, originAt, endAt, and cycleEnded from a single saved progressMs for any clip kind. */
export function restoreSoloTiming(
  solo: {
    readonly clip: Clip;
    originAt: number;
    startAt: number;
    endAt: number;
    cycleEnded?: boolean;
  },
  progressMs: number,
  clockMs: number,
): void {
  const startAt = clockMs - progressMs;
  solo.startAt = startAt;
  solo.originAt = startAt;
  if (solo.clip.kind === "sequence") {
    solo.endAt = Infinity;
    solo.cycleEnded = progressMs >= solo.clip.length;
  } else {
    const dur = clipEnd(solo.clip);
    solo.endAt = Number.isFinite(dur) ? startAt + dur : Infinity;
    solo.cycleEnded = Number.isFinite(dur) && progressMs >= dur;
  }
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

/**
 * Creates a live PixiJS scene canvas driven by `@slotbench/motion/pixi` and `@slotbench/scene`.
 * Single `requestAnimationFrame` clock, zero Pixi ticker, full cleanup on destroy.
 */
export async function createLivePicture(
  options: LivePictureOptions,
): Promise<LivePictureController> {
  const {
    container,
    scene,
    loadPicture,
    pictureLabels,
    onStatus,
    onActiveClipChange,
    onSoloTimeSave,
    onMomentProgress,
    onMomentDone,
    onParticleCount,
  } = options;
  let currentLayout: LayoutName =
    options.layout === "portrait" && scene.layouts.portrait
      ? "portrait"
      : "landscape";
  const currentLook = options.look;
  let currentMotion = options.motion;
  let previewMotion: MotionDocument | undefined;
  let currentPlayableClipIds = new Set(options.playableClipIds);
  let currentPlayableIdleIds = new Set(options.playableIdleClipIds);
  const examplePositionFor = options.examplePositionFor;
  let playing = options.playing;
  let soloTarget: SoloTarget = null;
  let activeSoloClip: ActiveSoloClip | undefined;
  let unloadedLoadsInFlight = 0;
  let pendingPlayClip:
    | {
        readonly clipId: string;
        readonly playOptions?: {
          readonly loop?: boolean;
          readonly timeMs?: number;
          readonly playing?: boolean;
        };
      }
    | undefined;
  let pausedSoloAnchor:
    | {
        readonly clipId: string;
        readonly clockMs: number;
        readonly progressMs: number;
      }
    | undefined;
  let activeMomentState:
    | {
        readonly moment: PreviewMoment;
        plan: MomentPlan;
        startClockMs: number;
        activeIds: number[];
        activeTargets: {
          readonly target: RigTarget;
          readonly position?: ReelPosition;
        }[];
        suppressedTargetKeys: Set<string>;
        done: boolean;
      }
    | undefined;
  let openEaseUntil: number | undefined;
  const openEaseTargets: {
    readonly target: RigTarget;
    readonly position?: ReelPosition;
  }[] = [];
  const easingOccupiedCells = new Set<string>();
  let forgottenAt: number | undefined;
  let currentElementSlots = new Map<string, ElementSlot>();
  let currentFronts: readonly Container[] = [];
  let destroyed = false;
  const isDestroyed = (): boolean => destroyed;
  let contextLost = false;
  let lastReportedParticles = -1;
  let lastDrawnParticles = 0;

  const expectedVariantSize = new Map(
    scene.variants.map((v) => [v.id, v.crop.output] as const),
  );
  const pictureErrors = new Map<string, PictureLoadError>();
  const recordPictureError = (pictureId: string) => {
    if (pictureErrors.has(pictureId)) return;
    const label =
      pictureId === scene.grid.maskId
        ? "Reel mask"
        : (pictureLabels.get(pictureId) ?? pictureId);
    pictureErrors.set(pictureId, { pictureId, label });
  };

  // Determine smoothness from `drawScene`.
  const drawableScene = sceneForDrawing(scene);
  const initialDrawn = drawScene(drawableScene, 0, {
    layout: currentLayout,
    ...(currentLook !== undefined ? { look: currentLook } : {}),
  });
  const smooth = initialDrawn.smooth;

  // Track owned GPU/bitmap resources so destroy() releases every single one.
  const textures = new Map<string, Texture>();
  const bitmaps: ImageBitmap[] = [];
  const bitmapByImageId = new Map<string, ImageBitmap>();
  const alphaCache = new Map<string, AlphaMap>();
  const maskAlphaCache = new Map<string, AlphaMap>();
  const rawBytesCache = new Map<string, Uint8Array>();
  const rawRgbaCache = new Map<string, Uint8Array>();
  const maskTextures = new Map<string, Texture>();
  const generatedTextures = new Map<string, Texture>();
  let pickCanvas: HTMLCanvasElement | undefined;

  const extractAlphaFromRgba = (
    width: number,
    height: number,
    rgba: Uint8Array,
  ): AlphaMap => {
    const alpha = new Uint8Array(width * height);
    for (let i = 0; i < alpha.length; i += 1) {
      alpha[i] = rgba[i * 4 + 3] ?? 0;
    }
    return { width, height, alpha };
  };

  const alphaForImage = (
    imageId: string,
    stored: boolean,
  ): AlphaMap | undefined => {
    const key = stored ? imageId : `:provisional:${imageId}`;
    const cached = alphaCache.get(key);
    if (cached) return cached;
    if (!stored) {
      try {
        const { width, height, rgba } = symbolImage(imageId);
        const map = extractAlphaFromRgba(width, height, rgba);
        alphaCache.set(key, map);
        return map;
      } catch {
        return undefined;
      }
    }
    const bmp = bitmapByImageId.get(imageId);
    if (!bmp) return undefined;
    try {
      if (!pickCanvas) pickCanvas = document.createElement("canvas");
      pickCanvas.width = bmp.width;
      pickCanvas.height = bmp.height;
      const ctx = pickCanvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) return undefined;
      ctx.clearRect(0, 0, bmp.width, bmp.height);
      ctx.drawImage(bmp, 0, 0);
      const { data } = ctx.getImageData(0, 0, bmp.width, bmp.height);
      const alpha = new Uint8Array(bmp.width * bmp.height);
      for (let i = 0; i < alpha.length; i += 1) {
        alpha[i] = data[i * 4 + 3] ?? 0;
      }
      const map: AlphaMap = { width: bmp.width, height: bmp.height, alpha };
      alphaCache.set(key, map);
      return map;
    } catch {
      return undefined;
    }
  };

  const releaseAllTextures = () => {
    for (const tex of textures.values()) tex.destroy(true);
    textures.clear();
    for (const tex of maskTextures.values()) tex.destroy(true);
    maskTextures.clear();
    for (const tex of generatedTextures.values()) tex.destroy(true);
    generatedTextures.clear();
    for (const bmp of bitmaps.splice(0)) bmp.close();
    bitmapByImageId.clear();
    alphaCache.clear();
    maskAlphaCache.clear();
    rawBytesCache.clear();
    rawRgbaCache.clear();
    pickCanvas = undefined;
  };

  const pruneUnusedTextures = (motion: MotionDocument | undefined) => {
    const needed = collectRequiredPictureIds(scene, motion);
    for (const id of [...textures.keys()]) {
      if (needed.has(id)) continue;
      const tex = textures.get(id);
      textures.delete(id);
      if (tex && !tex.destroyed) tex.destroy(true);
      const bmp = bitmapByImageId.get(id);
      if (bmp) {
        bitmapByImageId.delete(id);
        bmp.close();
        const idx = bitmaps.indexOf(bmp);
        if (idx !== -1) bitmaps.splice(idx, 1);
      }
      alphaCache.delete(id);
      rawBytesCache.delete(id);
      rawRgbaCache.delete(id);
    }
  };

  // Load every referenced picture once; one bad picture costs only itself and is recorded.
  const ensurePicturesLoaded = async (motion: MotionDocument | undefined) => {
    const ids = collectRequiredPictureIds(scene, motion);
    const missing = [...ids].filter(
      (id) => !textures.has(id) && !pictureErrors.has(id),
    );
    await Promise.all(
      missing.map(async (id) => {
        try {
          const bytes = await loadPicture(id);
          if (destroyed) return;
          if (id === scene.grid.maskId) {
            rawBytesCache.set(id, bytes);
            // The reel mask is decoded and size-checked by buildMaskTexture below.
            return;
          }
          const { texture, bitmap } = await decodeBitmapTexture(
            bytes,
            smooth,
            expectedVariantSize.get(id),
          );
          if (
            isDestroyed() ||
            !collectRequiredPictureIds(scene, currentMotion).has(id)
          ) {
            texture.destroy(true);
            bitmap.close();
            return;
          }
          const prevTex = textures.get(id);
          if (prevTex && prevTex !== texture && !prevTex.destroyed) {
            prevTex.destroy(true);
          }
          const prevBmp = bitmapByImageId.get(id);
          if (prevBmp && prevBmp !== bitmap) {
            prevBmp.close();
            const idx = bitmaps.indexOf(prevBmp);
            if (idx !== -1) bitmaps.splice(idx, 1);
          }
          rawBytesCache.set(id, bytes);
          textures.set(id, texture);
          bitmapByImageId.set(id, bitmap);
          bitmaps.push(bitmap);
        } catch {
          if (!destroyed) recordPictureError(id);
        }
      }),
    );

    if (
      scene.grid.maskId &&
      !maskTextures.has(scene.grid.maskId) &&
      !pictureErrors.has(scene.grid.maskId)
    ) {
      const maskId = scene.grid.maskId;
      const maskBytes = rawBytesCache.get(maskId);
      if (!maskBytes) {
        recordPictureError(maskId);
      } else {
        try {
          const clip: SceneClip = {
            transform: IDENTITY_MATRIX,
            size: scene.layouts.landscape.size,
            imageId: maskId,
          };
          const maskTex = await buildMaskTexture(clip, maskBytes);
          maskTextures.set(maskId, maskTex);
          const decodedMask = await decodeRawRgba(maskBytes);
          const cov = coveragePicture(
            { ...clip, transform: IDENTITY_MATRIX },
            clip.size,
            new Map([[maskId, decodedMask.rgba]]),
          );
          maskAlphaCache.set(
            maskId,
            extractAlphaFromRgba(clip.size.width, clip.size.height, cov),
          );
        } catch {
          recordPictureError(maskId);
        }
      }
    }
  };

  const ensureLightSourcesDecoded = async (sprites: readonly SceneSprite[]) => {
    for (const sprite of sprites) {
      if (sprite.kind !== "lightEffect") continue;
      const srcId = lightEffectSource(sprite);
      if (srcId && !rawRgbaCache.has(srcId) && !pictureErrors.has(srcId)) {
        const bytes = rawBytesCache.get(srcId);
        if (bytes) {
          try {
            const decoded = await decodeRawRgba(bytes);
            rawRgbaCache.set(srcId, decoded.rgba);
          } catch {
            recordPictureError(srcId);
          }
        }
      }
      if (!generatedTextures.has(sprite.imageId)) {
        try {
          const pixels = lightEffectPixels(sprite, rawRgbaCache);
          if (pixels) {
            const tex = new Texture({
              source: new BufferImageSource({
                width: sprite.size.width,
                height: sprite.size.height,
                resource: pixels,
                format: "rgba8unorm",
                scaleMode: smooth ? "linear" : "nearest",
              }),
            });
            generatedTextures.set(sprite.imageId, tex);
          }
        } catch {
          if (srcId) recordPictureError(srcId);
        }
      }
    }
  };

  const provisionalTexture = (symbolId: string): Texture | undefined => {
    const key = `:provisional:${symbolId}`;
    const cached = generatedTextures.get(key);
    if (cached) return cached;
    try {
      const { width, height, rgba } = symbolImage(symbolId);
      const tex = new Texture({
        source: new BufferImageSource({
          width,
          height,
          resource: rgba,
          format: "rgba8unorm",
          alphaMode: "no-premultiply-alpha",
          scaleMode: smooth ? "linear" : "nearest",
        }),
      });
      generatedTextures.set(key, tex);
      return tex;
    } catch {
      return undefined;
    }
  };

  await ensurePicturesLoaded(currentMotion);

  const sceneSize0 = activeLayoutSize(scene, currentLayout);
  const initialRect = container.getBoundingClientRect();
  const initWidth = Math.max(
    1,
    Math.round(initialRect.width) || sceneSize0.width,
  );
  const initHeight = Math.max(
    1,
    Math.round(initialRect.height) || sceneSize0.height,
  );
  const currentDpr = () => Math.min(window.devicePixelRatio || 1, 2);

  const app = new Application();
  try {
    await app.init({
      width: initWidth,
      height: initHeight,
      resolution: currentDpr(),
      autoDensity: true,
      autoStart: false,
      preference: "webgl",
      antialias: smooth,
      backgroundAlpha: 0,
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? true,
    });
    if (app.renderer.name !== "webgl") {
      app.destroy(true, { children: true, texture: false });
      throw new Error("WebGL is unavailable in this browser.");
    }
  } catch (error) {
    releaseAllTextures();
    throw error;
  }
  activeLivePictureInstances += 1;

  // Stop Pixi's internal ticker completely so only our single rAF clock draws.
  app.ticker.stop();

  const canvas = app.canvas;
  canvas.style.display = "block";
  canvas.style.width = "100%";
  canvas.style.height = "100%";
  canvas.setAttribute("aria-hidden", "true");
  container.replaceChildren(canvas);

  // Scene graph & player state.
  let sceneRoot: Container | undefined;
  let player: MotionPlayer | undefined;
  let drawnElementIds = new Set<string>();
  let wrapperByElementId = new Map<string, Container>();
  let lightEffectSprites: Container[] = [];
  let reelsBandInfo:
    | {
        readonly bandGroup: Container;
        readonly maskedBand: Container;
        readonly maskObject: Sprite | Graphics | null;
        readonly winFrames: Graphics;
        readonly columns: readonly ColumnSpinGeometry[];
        readonly otherChildren: Container[];
        readonly cellSlots: {
          readonly key: string;
          readonly symbol: string;
          readonly container: Container;
          readonly box: Box;
          readonly normalSprite: Sprite;
          readonly rest: Container;
          readonly transform: Matrix;
          readonly size: { readonly width: number; readonly height: number };
          readonly standInSprites: Map<string, Sprite>;
        }[];
      }
    | undefined;
  let symbolRestTextures = new Map<
    string,
    {
      readonly texture: Texture;
      readonly size: { readonly width: number; readonly height: number };
    }
  >();
  let elementBounds = new Map<string, Box>();
  let symbolPrimaryBounds = new Map<string, Box>();
  let screenFrontRef: Container | undefined;
  let frontByElementRef = new Map<string, Container>();
  let candidatePreviewSpec: CandidateFramesPreview | null = null;
  let candidatePreviewGen = 0;
  let candidateStartAtMs = 0;
  let candidatePreviewAssets:
    | {
        readonly spec: CandidateFramesPreview;
        readonly source: ImageSource;
        readonly bitmap: ImageBitmap;
        readonly textures: readonly Texture[];
        readonly sprite: Sprite;
      }
    | undefined;
  let idleSchedule: IdleScheduleEntry[] = [];
  let drawnCells: readonly { column: number; row: number; symbol: string }[] =
    [];
  let pickEntries: PickSpriteEntry[] = [];
  let clockMs = 0;
  let lastFrameAt: number | undefined;
  let rafId: number | undefined;
  let drawCount = 0;
  const frameIntervalsMs: number[] = [];
  const drawDurationsMs: number[] = [];
  const particleCountSamples: number[] = [];
  let lastMeasuredFrameAt: number | undefined;

  const propOwnerOfChild = new Map<string, string>();
  const parentGroupOf = new Map<string, string>();
  const elementsById = new Map(scene.hierarchy.elements.map((e) => [e.id, e]));
  for (const el of scene.hierarchy.elements) {
    if (el.kind === "prop") {
      for (const childId of el.children) {
        propOwnerOfChild.set(childId, el.id);
      }
    } else if (el.kind === "group") {
      for (const childId of el.children) {
        parentGroupOf.set(childId, el.id);
      }
    }
  }
  const backToFrontOrder = new Map<string, number>();
  let nextOrder = 0;
  const assignBackToFront = (ids: readonly string[]) => {
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      const id = ids[i];
      if (!id) continue;
      const el = elementsById.get(id);
      if (el?.kind === "group") assignBackToFront(el.children);
      backToFrontOrder.set(id, nextOrder);
      nextOrder += 1;
    }
  };
  assignBackToFront(scene.hierarchy.roots);

  function makePixiSprite(sprite: SceneSprite, texture: Texture): Sprite {
    const display = new Sprite(texture);
    display.setFromMatrix(toPixiMatrix(sprite.transform));
    display.alpha = sprite.opacity;
    display.tint = sprite.tint;
    if (sprite.blend) display.blendMode = sprite.blend;
    return display;
  }

  let currentReelCellSlots = new Map<
    string,
    { parent: Container; rest: Container; layers: RigLayer[] }
  >();

  function buildSceneGraph(layout: LayoutName): MotionScene {
    if (sceneRoot) {
      app.stage.removeChild(sceneRoot);
      sceneRoot.destroy({ children: true, texture: false });
    }
    sceneRoot = new Container();
    app.stage.addChild(sceneRoot);

    const drawn = drawScene(drawableScene, 0, {
      layout,
      ...(currentLook !== undefined ? { look: currentLook } : {}),
    });
    drawnCells = drawn.cells.map((c) => ({
      column: c.column,
      row: c.row,
      symbol: c.symbol,
    }));

    drawnElementIds = new Set<string>();
    for (const [id, node] of drawn.nodes) {
      if (node.visible) drawnElementIds.add(id);
    }
    wrapperByElementId = new Map<string, Container>();
    lightEffectSprites = [];
    reelsBandInfo = undefined;
    elementBounds = new Map<string, Box>();
    symbolPrimaryBounds = new Map<string, Box>();
    const pickBackToFront: PickSpriteEntry[] = [];
    const layoutSize = activeLayoutSize(scene, layout);
    const grid = gridForLayout(scene, layout);
    const drawnWrappers: { order: number; container: Container }[] = [];
    const recordDrawn = (elId: string, container: Container) => {
      drawnElementIds.add(elId);
      wrapperByElementId.set(elId, container);
      drawnWrappers.push({
        order: backToFrontOrder.get(elId) ?? Infinity,
        container,
      });
    };
    const elementSlots = new Map<string, ElementSlot>();
    const artworkByKey = new Map<string, Sprite>();
    let reelGlowLayer: RenderLayer | undefined;
    const frontByElement = new Map<string, Container>();
    const registerFront = (elId: string, front: Container) => {
      frontByElement.set(elId, front);
      let parentId = parentGroupOf.get(elId);
      while (parentId !== undefined) {
        frontByElement.set(parentId, front);
        parentId = parentGroupOf.get(parentId);
      }
    };
    const reelCellSlots = new Map<
      string,
      { parent: Container; rest: Container; layers: RigLayer[] }
    >();
    currentReelCellSlots = reelCellSlots;
    const screenFront = new Container();
    screenFrontRef = screenFront;
    frontByElementRef = frontByElement;

    const sprites = drawn.sprites;
    let index = 0;
    while (index < sprites.length) {
      const sprite = sprites[index];
      if (!sprite) break;

      // Group all consecutive reel shadow + symbol sprites under one masked reels band.
      if (sprite.kind === "symbolShadow" || sprite.kind === "reels") {
        const reelsElId = sprite.elementId;
        const bandGroup = new Container();
        const maskedBand = new Container();
        const clip = sprite.clip;
        let maskObject: Sprite | Graphics | null = null;
        if (clip) {
          if (clip.imageId) {
            const maskTex = maskTextures.get(clip.imageId);
            if (maskTex) {
              const maskSprite = new Sprite(maskTex);
              maskSprite.setFromMatrix(toPixiMatrix(clip.transform));
              bandGroup.addChild(maskSprite);
              maskedBand.mask = maskSprite;
              maskObject = maskSprite;
            } else {
              // Reel mask could not be read: fall back to clipping to the opening rectangle.
              const { x, y, width, height } = grid.opening;
              const maskGfx = new Graphics()
                .rect(x, y, width, height)
                .fill(0xffffff);
              maskGfx.setFromMatrix(toPixiMatrix(clip.transform));
              bandGroup.addChild(maskGfx);
              maskedBand.mask = maskGfx;
              maskObject = maskGfx;
            }
          } else if (grid !== scene.grid) {
            // Rasterize the fractional opening at scene pixel centers, as the worker does.
            const key = `reel-opening:${JSON.stringify([clip, layoutSize])}`;
            let texture = generatedTextures.get(key);
            if (!texture) {
              texture = new Texture({
                source: new BufferImageSource({
                  ...layoutSize,
                  resource: coveragePicture(clip, layoutSize, new Map()),
                  format: "rgba8unorm",
                  scaleMode: "nearest",
                }),
              });
              generatedTextures.set(key, texture);
            }
            maskObject = bandGroup.addChild(new Sprite(texture));
            maskedBand.mask = maskObject;
          } else {
            const maskGfx = new Graphics()
              .rect(0, 0, clip.size.width, clip.size.height)
              .fill(0xffffff);
            maskGfx.setFromMatrix(toPixiMatrix(clip.transform));
            bandGroup.addChild(maskGfx);
            maskedBand.mask = maskGfx;
            maskObject = maskGfx;
          }
        }
        bandGroup.addChild(maskedBand);
        const shadowBand = new Container();
        const glowLayer = new RenderLayer();
        reelGlowLayer = glowLayer;
        const symbolBand = new Container();
        const winFrames = new Graphics();
        winFrames.visible = false;
        maskedBand.addChild(shadowBand, glowLayer, symbolBand, winFrames);
        const frontSlot = new Container();
        bandGroup.addChild(frontSlot);
        registerFront(reelsElId, frontSlot);
        sceneRoot.addChild(bandGroup);
        recordDrawn(reelsElId, bandGroup);
        const bandOtherChildren: Container[] = [];
        const bandCellSlots: {
          readonly key: string;
          readonly symbol: string;
          readonly container: Container;
          readonly box: Box;
          readonly normalSprite: Sprite;
          readonly rest: Container;
          readonly transform: Matrix;
          readonly size: { readonly width: number; readonly height: number };
          readonly standInSprites: Map<string, Sprite>;
        }[] = [];
        symbolRestTextures = new Map();
        reelsBandInfo = {
          bandGroup,
          maskedBand,
          maskObject,
          winFrames,
          columns: [],
          otherChildren: bandOtherChildren,
          cellSlots: bandCellSlots,
        };

        const cellCenters = drawn.cells.map((cell) => {
          const center = transformPoint(cell.transform, {
            x: cell.size.width / 2,
            y: cell.size.height / 2,
          });
          return { cell, cx: center.x, cy: center.y };
        });

        const shadowContainers = new Map<number, Container>();
        const shadowWrapContainers = new Map<number, Container>();
        const getShadowColumn = (
          colIdx: number,
        ): { readonly col: Container; readonly wrap: Container } => {
          let col = shadowContainers.get(colIdx);
          let wrap = shadowWrapContainers.get(colIdx);
          if (!col || !wrap) {
            col = new Container();
            wrap = new Container();
            wrap.visible = false;
            shadowBand.addChild(col, wrap);
            shadowContainers.set(colIdx, col);
            shadowWrapContainers.set(colIdx, wrap);
          }
          return { col, wrap };
        };

        while (index < sprites.length) {
          const item = sprites[index];
          if (
            !item ||
            (item.kind !== "symbolShadow" && item.kind !== "reels") ||
            item.elementId !== reelsElId
          ) {
            break;
          }
          index += 1;
          const tex =
            item.kind === "reels" && !item.stored
              ? provisionalTexture(item.imageId)
              : textures.get(item.imageId);
          if (!tex) continue;
          const display = makePixiSprite(item, tex);
          if (item.kind === "reels" && !item.extra) {
            // Identify the cell by its (column, row) geometry, never by counting earlier drawn sprites.
            const center = transformPoint(item.transform, {
              x: item.size.width / 2,
              y: item.size.height / 2,
            });
            let matchedCell = cellCenters[0]?.cell;
            let bestDist = Infinity;
            for (const candidate of cellCenters) {
              const dist = Math.hypot(
                center.x - candidate.cx,
                center.y - candidate.cy,
              );
              if (dist < bestDist) {
                bestDist = dist;
                matchedCell = candidate.cell;
              }
            }
            const cellSlot = new Container();
            const cellRest = new Container();
            cellRest.addChild(display);
            cellSlot.addChild(cellRest);
            symbolBand.addChild(cellSlot);
            if (matchedCell) {
              const key = `${matchedCell.column.toString()},${matchedCell.row.toString()}`;
              const cellBox = computeSpriteBox(
                matchedCell.size,
                matchedCell.transform,
              );
              reelCellSlots.set(key, {
                parent: cellSlot,
                rest: cellRest,
                layers: [
                  {
                    kind: "artwork",
                    transform: item.transform,
                    opacity: item.opacity,
                    tint: item.tint,
                  },
                ],
              });
              bandCellSlots.push({
                key,
                symbol: matchedCell.symbol,
                container: cellSlot,
                box: cellBox,
                normalSprite: display,
                rest: cellRest,
                transform: toPixiMatrix(item.transform),
                size: item.size,
                standInSprites: new Map(),
              });
              if (!symbolRestTextures.has(matchedCell.symbol)) {
                symbolRestTextures.set(matchedCell.symbol, {
                  texture: tex,
                  size: item.size,
                });
              }
              if (!symbolPrimaryBounds.has(matchedCell.symbol)) {
                symbolPrimaryBounds.set(matchedCell.symbol, cellBox);
              }
              artworkByKey.set(`reel:${key}`, display);
              pickBackToFront.push({
                kind: "reel",
                place: {
                  kind: "reel",
                  column: matchedCell.column,
                  row: matchedCell.row,
                },
                imageId: item.imageId,
                stored: Boolean(item.stored),
                opacity: item.opacity,
                size: item.size,
                transform: item.transform,
                cellBox,
                clip: item.clip,
              });
            }
          } else if (item.kind === "symbolShadow") {
            const center = transformPoint(item.transform, {
              x: item.size.width / 2,
              y: item.size.height / 2,
            });
            let matchedCol = cellCenters[0]?.cell.column;
            let bestDist = Infinity;
            for (const candidate of cellCenters) {
              const dist = Math.hypot(
                center.x - candidate.cx,
                center.y - candidate.cy,
              );
              if (dist < bestDist) {
                bestDist = dist;
                matchedCol = candidate.cell.column;
              }
            }
            if (matchedCol !== undefined) {
              const { col, wrap } = getShadowColumn(matchedCol);
              col.addChild(display);
              const copy = makePixiSprite(item, tex);
              wrap.addChild(copy);
            } else {
              shadowBand.addChild(display);
            }
            bandOtherChildren.push(display);
          } else {
            symbolBand.addChild(display);
            bandOtherChildren.push(display);
          }
        }
        const wrapContainers = new Map<number, Container>();
        for (const slot of bandCellSlots) {
          const colIdx = Number(slot.key.split(",")[0]);
          if (!Number.isFinite(colIdx)) continue;
          let wrapCol = wrapContainers.get(colIdx);
          if (!wrapCol) {
            wrapCol = new Container();
            wrapCol.visible = false;
            symbolBand.addChild(wrapCol);
            wrapContainers.set(colIdx, wrapCol);
          }
          const copy = new Sprite(slot.normalSprite.texture);
          copy.setFromMatrix(slot.transform);
          wrapCol.addChild(copy);
        }
        maskedBand.addChild(winFrames);
        reelsBandInfo = {
          bandGroup,
          maskedBand,
          maskObject,
          winFrames,
          columns: buildColumnSpinGeometry(
            bandCellSlots,
            wrapContainers,
            shadowContainers,
            shadowWrapContainers,
          ),
          otherChildren: bandOtherChildren,
          cellSlots: bandCellSlots,
        };
        continue;
      }

      if (sprite.kind === "lightEffect") {
        index += 1;
        const tex = generatedTextures.get(sprite.imageId);
        if (tex) {
          const disp = makePixiSprite(sprite, tex);
          sceneRoot.addChild(disp);
          lightEffectSprites.push(disp);
        }
        continue;
      }

      // Check whether this sprite is a plain child of a prop (artwork, plain shadow, plain glow).
      const propId = propOwnerOfChild.get(sprite.elementId);
      const rawEl = elementsById.get(sprite.elementId);
      const isOwnPictureEffect =
        rawEl !== undefined &&
        (rawEl.kind === "shadow" || rawEl.kind === "glow") &&
        "variantId" in rawEl;

      if (propId !== undefined && !isOwnPictureEffect) {
        let slot = elementSlots.get(propId);
        if (!slot) {
          const wrapper = new Container();
          const parent = new Container();
          const rest = new Container();
          const front = new Container();
          parent.addChild(rest);
          wrapper.addChild(parent, front);
          sceneRoot.addChild(wrapper);
          recordDrawn(propId, wrapper);
          slot = { parent, rest, front, layers: [] };
          elementSlots.set(propId, slot);
          registerFront(propId, front);
        }
        frontByElement.set(sprite.elementId, slot.front);
        const tex = textures.get(sprite.imageId);
        if (tex) {
          const display = makePixiSprite(sprite, tex);
          slot.rest.addChild(display);
          if (sprite.kind === "artwork") {
            artworkByKey.set(`element:${propId}`, display);
          }
        }
        if (
          sprite.kind === "artwork" ||
          sprite.kind === "shadow" ||
          sprite.kind === "glow"
        ) {
          slot.layers.push({
            kind: sprite.kind,
            transform: sprite.transform,
            opacity: sprite.opacity,
            tint: sprite.tint,
          });
          if (sprite.kind === "artwork") {
            elementBounds.set(
              propId,
              unionBox(
                elementBounds.get(propId),
                computeSpriteBox(sprite.size, sprite.transform),
              ),
            );
            pickBackToFront.push({
              kind: "element",
              place: { kind: "element", id: propId },
              imageId: sprite.imageId,
              stored: true,
              opacity: sprite.opacity,
              size: sprite.size,
              transform: sprite.transform,
              clip: sprite.clip,
            });
          }
        }
        index += 1;
        continue;
      }

      // Standalone element (background, foreground, frame, panel, overlay, or own-picture shadow/glow).
      const elId = sprite.elementId;
      const wrapper = new Container();
      const parent = new Container();
      const rest = new Container();
      const front = new Container();
      const tex = textures.get(sprite.imageId);
      if (tex) {
        const display = makePixiSprite(sprite, tex);
        rest.addChild(display);
        artworkByKey.set(`element:${elId}`, display);
      }
      parent.addChild(rest);
      wrapper.addChild(parent, front);
      sceneRoot.addChild(wrapper);
      recordDrawn(elId, wrapper);
      elementSlots.set(elId, {
        parent,
        rest,
        front,
        layers: [
          {
            kind: "artwork",
            transform: sprite.transform,
            opacity: sprite.opacity,
            tint: sprite.tint,
          },
        ],
      });
      const spriteBounds = computeSpriteBox(sprite.size, sprite.transform);
      elementBounds.set(elId, unionBox(elementBounds.get(elId), spriteBounds));
      if (rawEl && PICKABLE_ELEMENT_KINDS.has(rawEl.kind)) {
        const coversWholeScene =
          rawEl.kind === "background" &&
          spriteBounds.x <= 1 &&
          spriteBounds.y <= 1 &&
          spriteBounds.x + spriteBounds.width >= layoutSize.width - 1 &&
          spriteBounds.y + spriteBounds.height >= layoutSize.height - 1;
        pickBackToFront.push({
          kind: "element",
          place: coversWholeScene
            ? { kind: "screen" }
            : { kind: "element", id: elId },
          imageId: sprite.imageId,
          stored: true,
          opacity: sprite.opacity,
          size: sprite.size,
          transform: sprite.transform,
          clip: sprite.clip,
        });
      }
      registerFront(elId, front);
      index += 1;
    }

    // Keep each group's scene-order front slot even when all of its children are hidden.
    // Insert in ascending backToFrontOrder so nested/sibling empty groups keep their order among themselves.
    const emptyGroups = scene.hierarchy.elements
      .filter((el) => el.kind === "group" && !frontByElement.has(el.id))
      .sort(
        (a, b) =>
          (backToFrontOrder.get(a.id) ?? Infinity) -
          (backToFrontOrder.get(b.id) ?? Infinity),
      );
    for (const el of emptyGroups) {
      const groupOrder = backToFrontOrder.get(el.id) ?? Infinity;
      const groupFront = new Container();
      const before = drawnWrappers.find((w) => w.order > groupOrder);
      if (before) {
        sceneRoot.addChildAt(
          groupFront,
          sceneRoot.getChildIndex(before.container),
        );
      } else {
        sceneRoot.addChild(groupFront);
      }
      frontByElement.set(el.id, groupFront);
    }

    pickEntries = pickBackToFront.reverse();
    sceneRoot.addChild(screenFront);
    currentElementSlots = elementSlots;
    currentFronts = [...new Set([screenFront, ...frontByElement.values()])];
    applySoloVisibility();
    applyScale();

    return {
      layout: drawableScene,
      pictures: textures,
      shownPictures: scenePictures(drawableScene, layout, currentLook),
      view: {
        layout,
        ...(currentLook !== undefined ? { look: currentLook } : {}),
      },
      front(elementId) {
        if (elementId === undefined) return screenFront;
        return frontByElement.get(elementId) ?? screenFront;
      },
      glowLayer(place) {
        return place.kind === "reel" ? reelGlowLayer : undefined;
      },
      artwork(place) {
        if (place.kind === "element") {
          return artworkByKey.get(`element:${place.id}`);
        }
        if (place.kind === "reel") {
          return artworkByKey.get(
            `reel:${place.column.toString()},${place.row.toString()}`,
          );
        }
        return undefined;
      },
      rig(rig: Rig, position?: ReelPosition) {
        if (rig.target.kind === "element") {
          const slot = elementSlots.get(rig.target.id);
          if (!slot || slot.layers.length === 0) return undefined;
          return { parent: slot.parent, rest: slot.rest, layers: slot.layers };
        }
        if (position) {
          return reelCellSlots.get(
            `${position.column.toString()},${position.row.toString()}`,
          );
        }
        return undefined;
      },
    };
  }

  function applySoloVisibility() {
    if (!sceneRoot) return;
    if (!soloTarget) {
      for (const wrapper of wrapperByElementId.values()) {
        wrapper.visible = true;
      }
      for (const disp of lightEffectSprites) {
        disp.visible = true;
      }
      if (reelsBandInfo) {
        reelsBandInfo.maskedBand.mask = reelsBandInfo.maskObject;
        for (const child of reelsBandInfo.otherChildren) {
          child.visible = true;
        }
        for (const cell of reelsBandInfo.cellSlots) {
          cell.container.visible = true;
        }
      }
      if (screenFrontRef) screenFrontRef.visible = true;
      return;
    }

    for (const disp of lightEffectSprites) {
      disp.visible = false;
    }
    if (screenFrontRef) screenFrontRef.visible = false;

    if (soloTarget.kind === "element") {
      for (const [id, wrapper] of wrapperByElementId) {
        wrapper.visible = id === soloTarget.id;
      }
      if (reelsBandInfo) {
        reelsBandInfo.maskedBand.mask = reelsBandInfo.maskObject;
        for (const child of reelsBandInfo.otherChildren) {
          child.visible = true;
        }
        for (const cell of reelsBandInfo.cellSlots) {
          cell.container.visible = true;
        }
      }
      return;
    }

    // soloTarget.kind === "symbol"
    for (const wrapper of wrapperByElementId.values()) {
      wrapper.visible = wrapper === reelsBandInfo?.bandGroup;
    }
    if (reelsBandInfo) {
      reelsBandInfo.maskedBand.mask = null;
      for (const child of reelsBandInfo.otherChildren) {
        child.visible = false;
      }
      let shownPrimary = false;
      for (const cell of reelsBandInfo.cellSlots) {
        const match = cell.symbol === soloTarget.id && !shownPrimary;
        cell.container.visible = match;
        if (match) shownPrimary = true;
      }
    }
  }

  function applyScale() {
    if (!sceneRoot) return;
    const size = activeLayoutSize(scene, currentLayout);
    const cssW = app.renderer.screen.width;
    const cssH = app.renderer.screen.height;
    if (soloTarget) {
      const targetBox =
        soloTarget.kind === "element"
          ? elementBounds.get(soloTarget.id)
          : symbolPrimaryBounds.get(soloTarget.id);
      if (targetBox) {
        const pad = 0.88;
        const scale = Math.min(
          (cssW * pad) / targetBox.width,
          (cssH * pad) / targetBox.height,
        );
        const cx = targetBox.x + targetBox.width / 2;
        const cy = targetBox.y + targetBox.height / 2;
        sceneRoot.scale.set(scale, scale);
        sceneRoot.position.set(cssW / 2 - cx * scale, cssH / 2 - cy * scale);
        return;
      }
    }
    sceneRoot.position.set(0, 0);
    sceneRoot.scale.set(cssW / size.width, cssH / size.height);
  }

  function isClipCertainlyStill(
    motion: MotionDocument,
    clip: Clip,
    placeOverride?: Place,
  ): boolean {
    return clipCertainlyStill(
      drawableScene,
      currentLayout,
      currentLook,
      drawnElementIds,
      drawnCells,
      motion,
      clip,
      placeOverride,
    );
  }

  function buildIdleSchedule(
    motion: MotionDocument | undefined,
    playableIdleIds: ReadonlySet<string>,
  ): IdleScheduleEntry[] {
    if (!motion) return [];
    const entries: IdleScheduleEntry[] = [];
    for (const clip of motion.clips) {
      if (!playableIdleIds.has(clip.id)) continue;
      const duration = clipEnd(clip);
      if (duration <= 0) continue;
      if (isClipCertainlyStill(motion, clip)) continue;
      const subject = clipSubject(clip);
      if (subject.kind === "element") {
        entries.push({
          clip,
          duration,
          target: subject,
          nextStartMs: 0,
          activeId: undefined,
        });
      } else if (subject.kind === "symbol") {
        for (const cell of drawnCells) {
          if (cell.symbol !== subject.id) continue;
          entries.push({
            clip,
            duration,
            target: subject,
            position: { column: cell.column, row: cell.row },
            nextStartMs: 0,
            activeId: undefined,
          });
        }
      } else {
        entries.push({
          clip,
          duration,
          nextStartMs: 0,
          activeId: undefined,
        });
      }
    }
    return entries;
  }

  function startIdleEntry(entry: IdleScheduleEntry, startAt: number) {
    if (!player) return;
    const playOptions = {
      ...(entry.target ? { target: entry.target } : {}),
      ...(entry.position ? { position: entry.position } : {}),
    };
    entry.activeId = player.play(entry.clip.name, startAt, playOptions);
    entry.nextStartMs = startAt + entry.duration;
  }

  function idleEntryTargetKey(entry: IdleScheduleEntry): string {
    return entry.target ? `${entry.target.kind}:${entry.target.id}` : "scene";
  }

  function sequenceOccupiedCellsAt(
    solo: ActiveSoloClip | undefined,
    timeMs: number,
  ): Set<string> {
    const occupied = new Set<string>();
    if (!solo || solo.clip.kind !== "sequence" || !previewMotion) {
      return occupied;
    }
    const seq = solo.clip;
    const seqElapsed = timeMs - solo.startAt;
    if (seqElapsed < 0 || seqElapsed >= seq.length) {
      return occupied;
    }
    for (const { block, clip: targetClip } of playableSequenceBlocks(
      previewMotion,
      seq,
    )) {
      const bEnd = Math.min(block.start + block.length, seq.length);
      if (seqElapsed < block.start || seqElapsed >= bEnd) continue;
      const subject = clipSubject(targetClip);
      if (subject.kind === "symbol" && block.place?.kind === "reel") {
        occupied.add(
          `${block.place.column.toString()},${block.place.row.toString()}`,
        );
      }
    }
    return occupied;
  }

  function countVisibleRigsAtCell(key: string): number {
    const slot = currentReelCellSlots.get(key);
    return slot ? countVisibleRigDrawings(slot.parent, slot.rest) : 0;
  }

  function syncIdlesAt(timeMs: number) {
    if (!player) return;
    const momentActive = activeMomentState !== undefined;
    const occupiedCells = momentActive
      ? new Set<string>()
      : sequenceOccupiedCellsAt(activeSoloClip, timeMs);
    const cellSymbolByKey = new Map<string, string>();
    for (const cell of drawnCells) {
      cellSymbolByKey.set(
        `${cell.column.toString()},${cell.row.toString()}`,
        cell.symbol,
      );
    }
    const momentElapsedMs = activeMomentState
      ? Math.max(0, timeMs - activeMomentState.startClockMs)
      : 0;
    if (activeMomentState && !activeMomentState.done) {
      for (const cell of drawnCells) {
        const state = momentCellState(
          activeMomentState.plan,
          momentElapsedMs,
          { column: cell.column, row: cell.row, symbolId: cell.symbol },
          false,
        );
        if (state.mode.kind !== "idle") {
          occupiedCells.add(`${cell.column.toString()},${cell.row.toString()}`);
        }
      }
    }
    if (easingOccupiedCells.size > 0) {
      for (const key of occupiedCells) {
        if (!easingOccupiedCells.has(key)) continue;
        easingOccupiedCells.delete(key);
        for (const item of openEaseTargets) {
          if (
            item.target.kind === "symbol" &&
            item.position !== undefined &&
            `${item.position.column.toString()},${item.position.row.toString()}` ===
              key
          ) {
            player.cut(item.target, timeMs, item.position, false);
          }
        }
      }
      for (const key of easingOccupiedCells) {
        occupiedCells.add(key);
      }
    }
    if (occupiedCells.size > 0) {
      for (const cell of drawnCells) {
        if (
          occupiedCells.has(`${cell.column.toString()},${cell.row.toString()}`)
        ) {
          player.cut(
            { kind: "symbol", id: cell.symbol },
            timeMs,
            { column: cell.column, row: cell.row },
            false,
          );
        }
      }
    }
    let forgot = false;
    for (const entry of idleSchedule) {
      const cellKey =
        entry.position !== undefined
          ? `${entry.position.column.toString()},${entry.position.row.toString()}`
          : undefined;
      const cellOccupied = cellKey !== undefined && occupiedCells.has(cellKey);
      let momentDisallowed = false;
      if (activeMomentState && !activeMomentState.done) {
        const subject =
          entry.target?.kind === "symbol" && entry.position !== undefined
            ? ({
                kind: "symbol",
                id: entry.target.id,
                position: entry.position,
              } as const)
            : entry.target?.kind === "element"
              ? ({ kind: "element", id: entry.target.id } as const)
              : ({ kind: "scene" } as const);
        momentDisallowed = !momentIdleAllowed(
          activeMomentState.plan,
          momentElapsedMs,
          subject,
          entry.clip.id,
          cellKey !== undefined ? cellSymbolByKey.get(cellKey) : undefined,
          false,
        );
      }
      const soloBlockingTarget =
        !momentActive &&
        activeSoloClip !== undefined &&
        activeSoloClip.targetKey === idleEntryTargetKey(entry) &&
        (activeSoloClip.clip.kind !== "movement" ||
          !Number.isFinite(activeSoloClip.endAt) ||
          timeMs < activeSoloClip.endAt);
      if (soloBlockingTarget || momentDisallowed || cellOccupied) {
        if (entry.activeId !== undefined) {
          player.stop(entry.activeId);
          entry.activeId = undefined;
        }
        if ((cellOccupied || momentDisallowed) && entry.target !== undefined) {
          player.cut(entry.target, timeMs, entry.position, false);
        }
        continue;
      }
      if (entry.activeId === undefined) {
        const startAt = Number.isFinite(entry.duration)
          ? Math.floor(timeMs / entry.duration) * entry.duration
          : 0;
        startIdleEntry(entry, startAt);
      } else if (
        Number.isFinite(entry.duration) &&
        timeMs >= entry.nextStartMs
      ) {
        if (!forgot) {
          forgetAt(timeMs);
          forgot = true;
        }
        const startAt = Math.floor(timeMs / entry.duration) * entry.duration;
        startIdleEntry(entry, startAt);
      }
    }
  }

  function safeRigTargetSet(motion: MotionDocument): {
    readonly safeRigs: Rig[];
    readonly safeRigTargets: Set<string>;
  } {
    const safeRigs = motion.rigs.filter((rig) => {
      for (const picId of rigPictureIds(rig)) {
        if (!textures.has(picId)) return false;
      }
      return true;
    });
    const safeRigTargets = new Set(
      safeRigs.map((rig) => `${rig.target.kind}:${rig.target.id}`),
    );
    return { safeRigs, safeRigTargets };
  }

  function isPlayableLeafForPlayer(
    clip: Exclude<Clip, Sequence>,
    playableClipIds: ReadonlySet<string>,
    safeRigTargets: ReadonlySet<string>,
  ): boolean {
    if (!playableClipIds.has(clip.id)) return false;
    const subject = clipSubject(clip);
    if (subject.kind !== "scene") {
      return safeRigTargets.has(`${subject.kind}:${subject.id}`);
    }
    for (const picId of clipPictureIds(clip)) {
      if (!textures.has(picId)) return false;
    }
    return true;
  }

  /**
   * Single source of truth for a sequence's playable direct blocks across
   * player input, stillness check, occupied symbol cells, and game-position check.
   */
  function playableSequenceBlocks(
    motion: MotionDocument,
    seq: Sequence,
    playableClipIds: ReadonlySet<string> = currentPlayableClipIds,
    safeRigTargets?: ReadonlySet<string>,
  ) {
    const rigTargets =
      safeRigTargets ?? safeRigTargetSet(motion).safeRigTargets;
    return playableDirectSequenceBlocks(motion, seq, (child) =>
      isPlayableLeafForPlayer(child, playableClipIds, rigTargets),
    );
  }

  const MOMENT_SEQUENCE_ID = "__moment__";

  function buildPreviewMotion(
    motion: MotionDocument,
    playableClipIds: ReadonlySet<string>,
  ): MotionDocument {
    // Only pass rigs whose referenced textures are loaded so one broken rig never throws in createRigDrawing.
    const { safeRigs, safeRigTargets } = safeRigTargetSet(motion);
    const leafClips = motion.clips.filter(
      (clip): clip is Exclude<Clip, Sequence> =>
        clip.kind !== "sequence" &&
        isPlayableLeafForPlayer(clip, playableClipIds, safeRigTargets),
    );
    const leafById = new Map(leafClips.map((c) => [c.id, c]));
    const safeSequences: Clip[] = [];
    for (const clip of motion.clips) {
      if (clip.kind !== "sequence") continue;
      const validBlocks = playableSequenceBlocks(
        motion,
        clip,
        playableClipIds,
        safeRigTargets,
      ).map((entry) => entry.block);
      if (validBlocks.length === 0) continue;
      safeSequences.push({ ...clip, blocks: validBlocks });
    }
    const extraMomentClips: Clip[] = [];
    if (
      activeMomentState &&
      !activeMomentState.done &&
      activeMomentState.moment !== "idle"
    ) {
      const usedClipNames = new Set(
        motion.clips.map((c) => c.name.trim().toLowerCase()),
      );
      const usedClipIds = new Set(motion.clips.map((c) => c.id));
      const freeInternal = (base: string): { id: string; name: string } => {
        let candidate = base;
        let suffix = 1;
        while (
          usedClipNames.has(candidate.toLowerCase()) ||
          usedClipIds.has(candidate)
        ) {
          candidate = `${base}_${String(suffix)}`;
          suffix += 1;
        }
        usedClipNames.add(candidate.toLowerCase());
        usedClipIds.add(candidate);
        return { id: candidate, name: candidate };
      };
      const momentBlocks: Sequence["blocks"][number][] = [];
      for (const [idx, entry] of activeMomentState.plan.plays.entries()) {
        const orig = leafById.get(entry.clip.id);
        if (!orig) continue;
        const resolvedPlace: Place | undefined =
          entry.place !== undefined
            ? {
                kind: "reel",
                column: entry.place.column,
                row: entry.place.row,
              }
            : entry.target.kind === "element"
              ? { kind: "element", id: entry.target.id }
              : orig.kind === "effect" || orig.kind === "frames"
                ? orig.place.kind === "game"
                  ? { kind: "reel", ...middleOfReels() }
                  : orig.place
                : undefined;
        if (orig.kind === "effect" || orig.kind === "frames") {
          const synth = freeInternal(`__moment_fx_${String(idx)}__`);
          extraMomentClips.push({
            ...orig,
            id: synth.id,
            name: synth.name,
            place: resolvedPlace ?? orig.place,
          });
          momentBlocks.push({
            id: `__moment_block_${String(idx)}`,
            clipId: synth.id,
            start: entry.startMs,
            length: entry.lengthMs,
            ...(resolvedPlace !== undefined ? { place: resolvedPlace } : {}),
          });
        } else {
          momentBlocks.push({
            id: `__moment_block_${String(idx)}`,
            clipId: orig.id,
            start: entry.startMs,
            length: entry.lengthMs,
            ...(resolvedPlace !== undefined ? { place: resolvedPlace } : {}),
          });
        }
      }
      if (momentBlocks.length > 0) {
        const seqName = freeInternal(MOMENT_SEQUENCE_ID).name;
        safeSequences.push({
          kind: "sequence",
          id: MOMENT_SEQUENCE_ID,
          name: seqName,
          length: activeMomentState.plan.durationMs ?? 0,
          markers: [],
          blocks: momentBlocks,
        });
      }
    }
    return resolvePreviewMotion(
      {
        schemaVersion: motion.schemaVersion,
        rigs: safeRigs,
        clips: [...leafClips, ...extraMomentClips, ...safeSequences],
      },
      middleOfReels(),
      examplePositionFor,
    );
  }

  function middleOfReels(): ReelPosition {
    return {
      column: Math.floor(scene.grid.columns / 2),
      row: Math.floor(scene.grid.rows / 2),
    };
  }

  function clipEaseTargets(
    clip: Clip,
  ): { readonly target: RigTarget; readonly position?: ReelPosition }[] {
    const subject = clipSubject(clip);
    if (subject.kind === "element") return [{ target: subject }];
    if (subject.kind === "symbol") {
      const result: {
        readonly target: RigTarget;
        readonly position: ReelPosition;
      }[] = [];
      for (const cell of drawnCells) {
        if (cell.symbol !== subject.id) continue;
        result.push({
          target: subject,
          position: { column: cell.column, row: cell.row },
        });
      }
      return result;
    }
    if (clip.kind !== "sequence" || !previewMotion) return [];
    const result: {
      readonly target: RigTarget;
      readonly position?: ReelPosition;
    }[] = [];
    for (const { block, clip: child } of playableSequenceBlocks(
      previewMotion,
      clip,
    )) {
      const childSubject = clipSubject(child);
      if (childSubject.kind === "element") {
        result.push({ target: childSubject });
      } else if (
        childSubject.kind === "symbol" &&
        block.place?.kind === "reel"
      ) {
        result.push({
          target: childSubject,
          position: { column: block.place.column, row: block.place.row },
        });
      }
    }
    return result;
  }

  function clearOpenEaseState() {
    openEaseTargets.length = 0;
    openEaseUntil = undefined;
    easingOccupiedCells.clear();
  }

  function recordEase(until: number | undefined, clip: Clip) {
    if (until === undefined) return;
    if (openEaseUntil === undefined || until > openEaseUntil) {
      openEaseUntil = until;
    }
    for (const target of clipEaseTargets(clip)) {
      openEaseTargets.push(target);
    }
  }

  function forgetAt(timeMs: number) {
    if (!player) return;
    player.forget(timeMs);
    forgottenAt = Math.max(forgottenAt ?? -Infinity, timeMs);
  }

  /**
   * Settles all history and easings on any non-forward-time change (backward seek,
   * Undo/Redo, update, or clip removal): clears the player and restarts only the
   * currently active clip and idles at their own start times.
   */
  function settlePlayer() {
    clearOpenEaseState();
    forgottenAt = undefined;
    if (!player) return;
    player.clear();
    for (const entry of idleSchedule) entry.activeId = undefined;
    if (activeMomentState === undefined && activeSoloClip) {
      const prev = activeSoloClip;
      activeSoloClip = undefined;
      if (!Number.isFinite(prev.endAt) || prev.loop || clockMs < prev.endAt) {
        const dur =
          prev.clip.kind === "sequence" ? Infinity : clipEnd(prev.clip);
        const loopTiming = prev.loop
          ? loopStartFor(prev.originAt, dur, clockMs)
          : { originAt: prev.originAt, startAt: prev.startAt };
        const restartAt = loopTiming.startAt;
        const restartEndAt = Number.isFinite(dur) ? restartAt + dur : Infinity;
        const cycleEnded =
          prev.clip.kind === "sequence"
            ? clockMs - restartAt >= prev.clip.length
            : Number.isFinite(restartEndAt) && clockMs >= restartEndAt;
        const activeIds = playSoloIds(
          prev.clip,
          restartAt,
          prefersReducedMotion(),
        );
        if (activeIds.length > 0) {
          if (
            cycleEnded &&
            (prev.clip.kind === "movement" || prev.clip.kind === "sequence")
          ) {
            for (const id of activeIds) {
              player.stop(id);
            }
            activeIds.length = 0;
          }
          activeSoloClip = {
            ...prev,
            originAt: loopTiming.originAt,
            startAt: restartAt,
            endAt: restartEndAt,
            activeIds,
            cycleEnded,
          };
        } else {
          emitStatus();
          onActiveClipChange?.(null);
        }
      } else {
        emitStatus();
        onActiveClipChange?.(null);
      }
    }
    if (
      activeMomentState &&
      !activeMomentState.done &&
      activeMomentState.moment !== "idle"
    ) {
      const scheduled = scheduleMomentOnPlayer(
        activeMomentState.plan,
        activeMomentState.startClockMs,
      );
      activeMomentState.activeIds = scheduled.activeIds;
      activeMomentState.activeTargets = scheduled.activeTargets;
      activeMomentState.suppressedTargetKeys = scheduled.suppressedTargetKeys;
    }
    syncIdlesAt(clockMs);
  }

  function settleOpenEase(incomingClip?: Clip, shouldEase?: boolean) {
    if (!player || openEaseTargets.length === 0) {
      if (!shouldEase) clearOpenEaseState();
      return;
    }
    if (!shouldEase || !incomingClip) {
      const lastIndex = openEaseTargets.length - 1;
      for (const [i, item] of openEaseTargets.entries()) {
        player.cut(item.target, clockMs, item.position, i === lastIndex);
      }
      clearOpenEaseState();
      return;
    }
    const incomingSymbolByCell = new Map<string, string>();
    for (const item of clipEaseTargets(incomingClip)) {
      if (item.target.kind === "symbol" && item.position !== undefined) {
        incomingSymbolByCell.set(
          `${item.position.column.toString()},${item.position.row.toString()}`,
          item.target.id,
        );
      }
    }
    if (incomingSymbolByCell.size === 0) return;
    const toCut: typeof openEaseTargets = [];
    const remaining: typeof openEaseTargets = [];
    for (const item of openEaseTargets) {
      if (item.target.kind === "symbol" && item.position !== undefined) {
        const cellKey = `${item.position.column.toString()},${item.position.row.toString()}`;
        const incomingSym = incomingSymbolByCell.get(cellKey);
        if (incomingSym !== undefined && incomingSym !== item.target.id) {
          toCut.push(item);
          easingOccupiedCells.delete(cellKey);
          continue;
        }
      }
      remaining.push(item);
    }
    const lastIndex = toCut.length - 1;
    for (const [i, item] of toCut.entries()) {
      player.cut(item.target, clockMs, item.position, i === lastIndex);
    }
    openEaseTargets.length = 0;
    openEaseTargets.push(...remaining);
    if (openEaseTargets.length === 0) {
      openEaseUntil = undefined;
    }
  }

  function resetMomentVisuals() {
    if (!reelsBandInfo) return;
    resetColumnSpin(reelsBandInfo.columns);
    reelsBandInfo.winFrames.visible = false;
    for (const slot of reelsBandInfo.cellSlots) {
      slot.container.alpha = 1;
      slot.normalSprite.visible = true;
      for (const standIn of slot.standInSprites.values()) {
        standIn.visible = false;
      }
    }
  }

  function prepareWinFramesForPlan(plan: MomentPlan) {
    if (!reelsBandInfo) return;
    const winKeys = new Set(
      plan.winningPlaces.map(
        (p) => `${p.column.toString()},${p.row.toString()}`,
      ),
    );
    const winningBoxes = reelsBandInfo.cellSlots
      .filter((s) => winKeys.has(s.key))
      .map((s) => s.box);
    const sceneWidth =
      currentLayout === "portrait" && scene.layouts.portrait
        ? scene.layouts.portrait.size.width
        : scene.layouts.landscape.size.width;
    drawWinFrames(reelsBandInfo.winFrames, winningBoxes, sceneWidth);
  }

  function applyMomentVisuals(elapsedMs: number) {
    if (!activeMomentState || activeMomentState.done || !reelsBandInfo) {
      resetMomentVisuals();
      return;
    }
    if (soloTarget !== null) {
      resetMomentVisuals();
      return;
    }
    const { moment, plan } = activeMomentState;
    if (moment === "spin") {
      reelsBandInfo.winFrames.visible = false;
      for (const slot of reelsBandInfo.cellSlots) {
        slot.container.alpha = 1;
        slot.normalSprite.visible = true;
        for (const standIn of slot.standInSprites.values()) {
          standIn.visible = false;
        }
      }
      if (!prefersReducedMotion()) {
        applyColumnSpin(reelsBandInfo.columns, elapsedMs, plan.reelStopMs);
      } else {
        resetColumnSpin(reelsBandInfo.columns);
      }
      return;
    }

    resetColumnSpin(reelsBandInfo.columns);
    let anyFramed = false;
    for (const slot of reelsBandInfo.cellSlots) {
      const [colStr, rowStr] = slot.key.split(",");
      const column = Number(colStr);
      const row = Number(rowStr);
      const cellState = momentCellState(
        plan,
        elapsedMs,
        { column, row, symbolId: slot.symbol },
        activeMomentState.done,
      );
      if (cellState.framed) anyFramed = true;
      slot.container.alpha = cellState.dimmed ? 0.38 : 1;
      const desiredSym = cellState.symbolId;
      const desiredTexInfo = symbolRestTextures.get(desiredSym);
      if (desiredSym !== slot.symbol && desiredTexInfo) {
        let standIn = slot.standInSprites.get(desiredSym);
        if (!standIn) {
          standIn = new Sprite(desiredTexInfo.texture);
          standIn.setFromMatrix(slot.transform);
          if (
            desiredTexInfo.size.width > 0 &&
            desiredTexInfo.size.height > 0 &&
            (desiredTexInfo.size.width !== slot.size.width ||
              desiredTexInfo.size.height !== slot.size.height)
          ) {
            standIn.scale.x *= slot.size.width / desiredTexInfo.size.width;
            standIn.scale.y *= slot.size.height / desiredTexInfo.size.height;
          }
          slot.rest.addChild(standIn);
          slot.standInSprites.set(desiredSym, standIn);
        }
        slot.normalSprite.visible = false;
        for (const [id, sprite] of slot.standInSprites) {
          sprite.visible = id === desiredSym;
        }
      } else {
        slot.normalSprite.visible = true;
        for (const standIn of slot.standInSprites.values()) {
          standIn.visible = false;
        }
      }
    }
    reelsBandInfo.winFrames.visible = anyFramed;
  }

  function stopMomentPlaysOnPlayer() {
    if (!activeMomentState) return;
    if (player) {
      for (const id of activeMomentState.activeIds) {
        player.stop(id);
      }
      for (const item of activeMomentState.activeTargets) {
        player.cut(item.target, clockMs, item.position, false);
      }
      forgetAt(clockMs);
    }
    activeMomentState.activeIds = [];
    activeMomentState.activeTargets = [];
  }

  function scheduleMomentOnPlayer(
    plan: MomentPlan,
    startClockMs: number,
  ): {
    activeIds: number[];
    activeTargets: {
      readonly target: RigTarget;
      readonly position?: ReelPosition;
    }[];
    suppressedTargetKeys: Set<string>;
  } {
    const activeIds: number[] = [];
    const activeTargets: {
      readonly target: RigTarget;
      readonly position?: ReelPosition;
    }[] = [];
    const suppressedTargetKeys = new Set<string>();
    if (!player || !currentMotion) {
      return { activeIds, activeTargets, suppressedTargetKeys };
    }
    const reduced = prefersReducedMotion();
    const blendOpt = reduced ? { blend: 0 } : {};

    const resolvedMoment = previewMotion?.clips.find(
      (c): c is Sequence =>
        c.kind === "sequence" && c.id === MOMENT_SEQUENCE_ID,
    );
    if (previewMotion && resolvedMoment) {
      const clipById = new Map(previewMotion.clips.map((c) => [c.id, c]));
      for (const block of resolvedMoment.blocks) {
        const clip = clipById.get(block.clipId);
        if (!clip || clip.kind === "sequence") continue;
        const playStart = startClockMs + block.start;
        const lengthMs = block.length;
        const playEnd = playStart + lengthMs;
        if (clockMs >= playEnd) continue;
        const pos =
          block.place?.kind === "reel"
            ? { column: block.place.column, row: block.place.row }
            : undefined;
        if (clip.kind === "movement") {
          const target = clip.target;
          const id = player.play(clip.name, playStart, {
            target,
            ...(pos !== undefined ? { position: pos } : {}),
            ...blendOpt,
          });
          if (id !== undefined) {
            activeIds.push(id);
            activeTargets.push({
              target,
              ...(pos !== undefined ? { position: pos } : {}),
            });
            if (lengthMs < clipEnd(clip)) {
              player.stop(id, playEnd, false);
            }
          }
        } else {
          const id = player.play(clip.name, playStart, {
            ...blendOpt,
          });
          if (id !== undefined) {
            activeIds.push(id);
            if (lengthMs < clipEnd(clip)) {
              player.stop(id, playEnd, false);
            }
          }
        }
      }
      return { activeIds, activeTargets, suppressedTargetKeys };
    }

    for (const entry of plan.plays) {
      if (entry.target.kind === "scene") {
        suppressedTargetKeys.add("scene");
      } else if (entry.target.kind === "element") {
        suppressedTargetKeys.add(`element:${entry.target.id}`);
      }
      const playStart = startClockMs + entry.startMs;
      const playEnd = playStart + entry.lengthMs;
      if (clockMs >= playEnd) continue;

      if (entry.clip.kind === "movement") {
        const target = entry.clip.target;
        const pos = entry.place;
        const id = player.play(entry.clip.name, playStart, {
          target,
          ...(pos !== undefined ? { position: pos } : {}),
          ...blendOpt,
        });
        if (id !== undefined) {
          activeIds.push(id);
          activeTargets.push({
            target,
            ...(pos !== undefined ? { position: pos } : {}),
          });
          if (entry.lengthMs < clipEnd(entry.clip)) {
            player.stop(id, playEnd, false);
          }
        }
      } else {
        const id = player.play(entry.clip.name, playStart, {
          ...(entry.place !== undefined ? { position: entry.place } : {}),
          ...blendOpt,
        });
        if (id !== undefined) {
          activeIds.push(id);
          if (entry.lengthMs < clipEnd(entry.clip)) {
            player.stop(id, playEnd, false);
          }
        }
      }
    }
    return { activeIds, activeTargets, suppressedTargetKeys };
  }

  function destroyCandidatePreviewAssets() {
    if (!candidatePreviewAssets) return;
    const assets = candidatePreviewAssets;
    candidatePreviewAssets = undefined;
    if (assets.sprite.parent) {
      assets.sprite.parent.removeChild(assets.sprite);
    }
    assets.sprite.destroy();
    for (const tex of assets.textures) {
      tex.destroy(false);
    }
    assets.source.destroy();
    assets.bitmap.close();
  }

  function updateCandidatePreviewDisplay() {
    if (!candidatePreviewAssets) return;
    const { spec, textures: frameTextures, sprite } = candidatePreviewAssets;
    if (
      activeMomentState !== undefined ||
      soloTarget !== null ||
      !screenFrontRef
    ) {
      sprite.visible = false;
      return;
    }
    if (sprite.parent !== screenFrontRef) {
      screenFrontRef.addChild(sprite);
    }
    // Finding 11: fit candidate into the exact same middle reel cell box via resolvePlace + fitFrameBox
    // as @slotbench/motion's frameDrawing uses after "Use this version" (zero size change on keep).
    const layoutSize = activeLayoutSize(scene, currentLayout);
    const defaultPlace: Place = {
      kind: "reel",
      column: Math.floor(scene.grid.columns / 2),
      row: Math.floor(scene.grid.rows / 2),
    };
    const resolved = resolvePlace(
      scene,
      defaultPlace,
      undefined,
      currentLayout,
      currentLook,
    );
    const targetBox =
      resolved.kind === "placed"
        ? resolved.box
        : { x: 0, y: 0, width: layoutSize.width, height: layoutSize.height };
    const fitToBox = (tex: Texture) => {
      sprite.texture = tex;
      const b = fitFrameBox(targetBox, tex.width, tex.height);
      sprite.position.set(b.x + b.width / 2, b.y + b.height / 2);
      sprite.scale.set(b.width / Math.max(1, tex.width));
    };
    const elapsedMs = Math.max(0, clockMs - candidateStartAtMs);
    const durationMs = (spec.count / Math.max(1, spec.fps)) * 1000;
    if (spec.repeat) {
      const idx =
        Math.floor((elapsedMs / 1000) * spec.fps) % Math.max(1, spec.count);
      const tex = frameTextures[idx] ?? frameTextures[0];
      if (tex) fitToBox(tex);
      sprite.visible = true;
    } else {
      const roundMs = durationMs + SOLO_LOOP_PAUSE_MS;
      const pos = elapsedMs % Math.max(1, roundMs);
      if (pos >= durationMs) {
        sprite.visible = false;
      } else {
        const idx = Math.min(
          spec.count - 1,
          Math.floor((pos / 1000) * spec.fps),
        );
        const tex = frameTextures[idx] ?? frameTextures[0];
        if (tex) fitToBox(tex);
        sprite.visible = true;
      }
    }
  }

  function hasActiveIdle(): boolean {
    if (destroyed || contextLost) return false;
    if (activeMomentState && !activeMomentState.done) return true;
    if (activeSoloClip !== undefined) return true;
    if (candidatePreviewSpec !== null) return true;
    if (openEaseUntil !== undefined) return true;
    if (soloTarget !== null) {
      const soloKey = `${soloTarget.kind}:${soloTarget.id}`;
      return idleSchedule.some(
        (entry) =>
          entry.activeId !== undefined && idleEntryTargetKey(entry) === soloKey,
      );
    }
    return idleSchedule.some((entry) => entry.activeId !== undefined);
  }

  function stopSoloWithCells(
    prev: ActiveSoloClip,
    at: number,
    shouldEase: boolean,
    nextCells?: ReadonlySet<string>,
    syncIdles = true,
  ) {
    if (!player) return;
    if (!shouldEase) {
      for (const id of prev.activeIds) {
        player.stop(id);
      }
      return;
    }
    const outgoingCells = sequenceOccupiedCellsAt(prev, at);
    const heldCells: string[] = [];
    for (const key of outgoingCells) {
      if (nextCells?.has(key)) continue;
      heldCells.push(key);
      easingOccupiedCells.add(key);
    }
    if (nextCells && nextCells.size > 0 && prev.clip.kind === "sequence") {
      for (const item of clipEaseTargets(prev.clip)) {
        if (
          item.target.kind === "symbol" &&
          item.position !== undefined &&
          nextCells.has(
            `${item.position.column.toString()},${item.position.row.toString()}`,
          )
        ) {
          player.cut(item.target, at, item.position, false);
        }
      }
    }
    if (syncIdles) {
      syncIdlesAt(at);
    }
    for (const id of prev.activeIds) {
      recordEase(player.stop(id, at, false), prev.clip);
    }
    if (heldCells.length > 0) {
      // Ask the player itself which outgoing cells are really still drawn after the stop.
      player.draw(at);
      let released = false;
      for (const key of heldCells) {
        if (countVisibleRigsAtCell(key) === 0) {
          easingOccupiedCells.delete(key);
          released = true;
        }
      }
      if (released && syncIdles) {
        syncIdlesAt(at);
      }
    }
  }

  function clearActiveSoloClip(notify: boolean, timed = false) {
    if (!activeSoloClip) return;
    const prev = activeSoloClip;
    activeSoloClip = undefined;
    if (player) {
      const shouldEase =
        timed && playing && !contextLost && !prefersReducedMotion();
      stopSoloWithCells(prev, clockMs, shouldEase);
    }
    if (notify) {
      emitStatus();
      onActiveClipChange?.(null);
    }
  }

  function playSoloIds(clip: Clip, startAt: number, blendZero: boolean) {
    if (!player || !previewMotion) return [];
    const activeIds: number[] = [];
    const subject = clipSubject(clip);
    const blendOpt = blendZero ? { blend: 0 } : {};
    if (subject.kind === "element") {
      const id = player.play(clip.name, startAt, {
        target: subject,
        ...blendOpt,
      });
      if (id !== undefined) activeIds.push(id);
    } else if (subject.kind === "symbol") {
      for (const cell of drawnCells) {
        if (cell.symbol !== subject.id) continue;
        const id = player.play(clip.name, startAt, {
          target: subject,
          position: { column: cell.column, row: cell.row },
          ...blendOpt,
        });
        if (id !== undefined) activeIds.push(id);
      }
    } else {
      const id = player.play(clip.name, startAt, blendOpt);
      if (id !== undefined) activeIds.push(id);
    }
    return activeIds;
  }

  function isInsideClip(
    clip: SceneClip,
    sceneX: number,
    sceneY: number,
  ): boolean {
    const local = inverseTransformPoint(clip.transform, sceneX, sceneY);
    if (!local) return false;
    if (
      local.u < 0 ||
      local.v < 0 ||
      local.u >= clip.size.width ||
      local.v >= clip.size.height
    ) {
      return false;
    }
    if (clip.imageId) {
      const mask = maskAlphaCache.get(clip.imageId);
      if (mask) {
        const mx = Math.min(
          mask.width - 1,
          Math.max(0, Math.floor((local.u / clip.size.width) * mask.width)),
        );
        const my = Math.min(
          mask.height - 1,
          Math.max(0, Math.floor((local.v / clip.size.height) * mask.height)),
        );
        if ((mask.alpha[my * mask.width + mx] ?? 0) < PICK_ALPHA_THRESHOLD) {
          return false;
        }
      }
    }
    return true;
  }

  function pickPlaceAt(
    sceneX: number,
    sceneY: number,
    mode: "place" | "example",
  ): Place | null {
    const layoutSize = activeLayoutSize(scene, currentLayout);
    if (
      sceneX < 0 ||
      sceneY < 0 ||
      sceneX > layoutSize.width ||
      sceneY > layoutSize.height
    ) {
      return null;
    }
    for (const entry of pickEntries) {
      if (mode === "example" && entry.kind !== "reel") continue;
      if (entry.clip && !isInsideClip(entry.clip, sceneX, sceneY)) continue;
      if (entry.kind === "reel") {
        const b = entry.cellBox;
        if (
          b &&
          sceneX >= b.x &&
          sceneX <= b.x + b.width &&
          sceneY >= b.y &&
          sceneY <= b.y + b.height
        ) {
          return entry.place;
        }
        continue;
      }
      const local = inverseTransformPoint(entry.transform, sceneX, sceneY);
      if (!local) continue;
      if (
        local.u < 0 ||
        local.v < 0 ||
        local.u >= entry.size.width ||
        local.v >= entry.size.height
      ) {
        continue;
      }
      const alphaMap = alphaForImage(entry.imageId, entry.stored);
      if (!alphaMap) continue;
      const px = Math.min(
        alphaMap.width - 1,
        Math.max(0, Math.floor((local.u / entry.size.width) * alphaMap.width)),
      );
      const py = Math.min(
        alphaMap.height - 1,
        Math.max(
          0,
          Math.floor((local.v / entry.size.height) * alphaMap.height),
        ),
      );
      const a = alphaMap.alpha[py * alphaMap.width + px] ?? 0;
      if (a * entry.opacity >= PICK_ALPHA_THRESHOLD) {
        return entry.place;
      }
    }
    return mode === "example" ? null : { kind: "screen" };
  }

  function startSoloClipOnPlayer(
    clip: Clip,
    startAt: number = clockMs,
    loop = false,
    originAt: number = startAt,
  ): boolean {
    if (!player || !previewMotion) return false;
    const isSequence = clip.kind === "sequence";
    let clipForStillnessCheck: Clip = clip;
    if (isSequence) {
      const validBlocks = playableSequenceBlocks(previewMotion, clip).map(
        (entry) => entry.block,
      );
      if (validBlocks.length === 0) {
        return false;
      }
      clipForStillnessCheck = { ...clip, blocks: validBlocks };
    } else if (!currentPlayableClipIds.has(clip.id)) {
      return false;
    }
    if (isClipCertainlyStill(previewMotion, clipForStillnessCheck)) {
      return false;
    }
    const duration = isSequence ? Infinity : clipEnd(clip);
    if (duration <= 0) return false;
    const loopTiming = loop
      ? loopStartFor(originAt, duration, clockMs)
      : { originAt, startAt };
    const effectiveOriginAt = loopTiming.originAt;
    const effectiveStartAt = loopTiming.startAt;
    const endAt = Number.isFinite(duration)
      ? effectiveStartAt + duration
      : Infinity;
    if (!loop && Number.isFinite(endAt) && clockMs >= endAt) return false;

    const reduced = prefersReducedMotion();
    const shouldEase = !reduced && playing && !contextLost;
    settleOpenEase(clip, shouldEase);

    const prevSolo = activeSoloClip;
    activeSoloClip = undefined;
    const subject = clipSubject(clip);
    const tKey =
      clip.kind === "sequence"
        ? "sequence"
        : subject.kind === "scene"
          ? "scene"
          : `${subject.kind}:${subject.id}`;

    const activeIds = playSoloIds(clip, effectiveStartAt, reduced);
    if (activeIds.length === 0) {
      activeSoloClip = prevSolo;
      return false;
    }

    // Stop idles on this target (timed when easing is enabled so the new clip blends from idle).
    for (const entry of idleSchedule) {
      if (idleEntryTargetKey(entry) === tKey && entry.activeId !== undefined) {
        if (shouldEase) player.stop(entry.activeId, startAt);
        else player.stop(entry.activeId);
        entry.activeId = undefined;
      }
    }

    activeSoloClip = {
      clip,
      targetKey: tKey,
      originAt: effectiveOriginAt,
      startAt: effectiveStartAt,
      endAt,
      loop,
      activeIds,
    };

    if (prevSolo) {
      const nextCells = new Set<string>();
      if (subject.kind === "symbol") {
        for (const cell of drawnCells) {
          if (cell.symbol === subject.id) {
            nextCells.add(`${cell.column.toString()},${cell.row.toString()}`);
          }
        }
      } else if (clip.kind === "sequence") {
        for (const key of sequenceOccupiedCellsAt(activeSoloClip, startAt)) {
          nextCells.add(key);
        }
      }
      stopSoloWithCells(
        prevSolo,
        startAt,
        shouldEase,
        nextCells,
        prevSolo.targetKey !== tKey || prevSolo.clip.kind === "sequence",
      );
    }
    forgetAt(startAt);

    emitStatus();
    onActiveClipChange?.(clip.id);
    return true;
  }

  function emitStatus() {
    if (destroyed) return;
    onStatus?.({
      pictureErrors: [...pictureErrors.values()],
      canPlay: hasActiveIdle(),
      drawError: contextLost
        ? "The scene can’t be drawn in this browser."
        : null,
    });
  }

  function supportsPausedSoloAnchor(clip: Clip): boolean {
    return (
      clip.kind === "movement" ||
      clip.kind === "effect" ||
      clip.kind === "frames"
    );
  }

  function setPausedAnchorFromSaved(
    clip: Clip,
    wasPlaying: boolean,
    progressMs: number,
  ) {
    pausedSoloAnchor =
      !wasPlaying && supportsPausedSoloAnchor(clip)
        ? { clipId: clip.id, clockMs, progressMs }
        : undefined;
  }

  function notifySoloTime(solo: ActiveSoloClip) {
    const progressMs =
      !playing &&
      supportsPausedSoloAnchor(solo.clip) &&
      pausedSoloAnchor !== undefined &&
      pausedSoloAnchor.clipId === solo.clip.id &&
      pausedSoloAnchor.clockMs === clockMs
        ? pausedSoloAnchor.progressMs
        : soloProgressMs(solo, clockMs);
    onSoloTimeSave?.(solo.clip.id, progressMs);
  }

  function mountPlayer(motionScene: MotionScene) {
    if (player) {
      player.destroy();
      player = undefined;
    }
    idleSchedule = [];
    clearOpenEaseState();
    forgottenAt = undefined;
    const prevSolo = activeSoloClip;
    activeSoloClip = undefined;
    previewMotion = undefined;
    // Always recompute the active moment plan and win frames first (even with 0 clips).
    if (activeMomentState && !activeMomentState.done) {
      const nextPlan = momentPlan(
        scene,
        currentMotion,
        currentLayout,
        activeMomentState.moment,
        { playableClipIds: currentPlayableClipIds },
      );
      activeMomentState.plan = nextPlan;
      prepareWinFramesForPlan(nextPlan);
    }
    if (currentMotion && currentPlayableClipIds.size > 0) {
      const nextPreview = buildPreviewMotion(
        currentMotion,
        currentPlayableClipIds,
      );
      if (nextPreview.clips.length > 0) {
        previewMotion = nextPreview;
        player = playMotion(motionScene, nextPreview);
        idleSchedule = buildIdleSchedule(nextPreview, currentPlayableIdleIds);
        if (prevSolo !== undefined) {
          const prevClip = nextPreview.clips.find(
            (c) => c.id === prevSolo.clip.id,
          );
          if (activeMomentState !== undefined) {
            // Preserve the open solo clip metadata without playing it while a moment runs.
            if (prevClip) {
              activeSoloClip = { ...prevSolo, clip: prevClip, activeIds: [] };
            } else {
              emitStatus();
              onActiveClipChange?.(null);
            }
          } else if (
            !prevClip ||
            !startSoloClipOnPlayer(
              prevClip,
              prevSolo.startAt,
              prevSolo.loop,
              prevSolo.originAt,
            )
          ) {
            notifySoloTime(prevSolo);
            emitStatus();
            onActiveClipChange?.(null);
          } else if (prevSolo.cycleEnded) {
            settlePlayer();
          }
        }
        if (
          activeMomentState &&
          !activeMomentState.done &&
          activeMomentState.moment !== "idle"
        ) {
          const scheduled = scheduleMomentOnPlayer(
            activeMomentState.plan,
            activeMomentState.startClockMs,
          );
          activeMomentState.activeIds = scheduled.activeIds;
          activeMomentState.activeTargets = scheduled.activeTargets;
          activeMomentState.suppressedTargetKeys =
            scheduled.suppressedTargetKeys;
        }
        syncIdlesAt(clockMs);
      } else if (prevSolo !== undefined) {
        if (activeMomentState === undefined) {
          notifySoloTime(prevSolo);
        }
        emitStatus();
        onActiveClipChange?.(null);
      }
    } else if (prevSolo !== undefined) {
      if (activeMomentState === undefined) {
        notifySoloTime(prevSolo);
      }
      emitStatus();
      onActiveClipChange?.(null);
    }
  }

  function countParticlesInFront(front: Container | undefined): number {
    if (!front) return 0;
    let total = 0;
    for (const child of front.children) {
      if (!child.visible) continue;
      for (const sprite of child.children) {
        if (sprite.visible) total += 1;
      }
    }
    return total;
  }

  function countDrawnParticles(): number {
    if (!activeSoloClip) return 0;
    if (activeSoloClip.clip.kind === "effect") {
      if (activeSoloClip.clip.recipe.kind !== "particles") return 0;
      const place = activeSoloClip.clip.place;
      let front: Container | undefined;
      if (place.kind === "screen") {
        front = screenFrontRef;
      } else if (place.kind === "element") {
        front = frontByElementRef.get(place.id);
      } else {
        const reelsId = scene.hierarchy.elements.find(
          (e) => e.kind === "reels",
        )?.id;
        front = reelsId ? frontByElementRef.get(reelsId) : screenFrontRef;
      }
      return countParticlesInFront(front);
    }
    if (activeSoloClip.clip.kind === "sequence") {
      let total = countParticlesInFront(screenFrontRef);
      for (const front of frontByElementRef.values()) {
        total += countParticlesInFront(front);
      }
      return total;
    }
    return 0;
  }

  let drawScheduled = false;

  function renderNow(recordDuration = false) {
    drawScheduled = false;
    if (destroyed || contextLost) return;
    const t0 = recordDuration ? performance.now() : 0;
    if (activeMomentState !== undefined) {
      if (activeMomentState.moment === "idle") {
        applyMomentVisuals(0);
        onMomentProgress?.(clockMs, false);
      } else if (!activeMomentState.done) {
        const elapsedMs = Math.max(0, clockMs - activeMomentState.startClockMs);
        const durationMs = activeMomentState.plan.durationMs;
        if (durationMs !== undefined && elapsedMs >= durationMs) {
          activeMomentState.done = true;
          stopMomentPlaysOnPlayer();
          resetMomentVisuals();
          syncIdlesAt(clockMs);
          onMomentProgress?.(durationMs, true);
          onMomentDone?.();
        } else {
          syncIdlesAt(clockMs);
          onMomentProgress?.(elapsedMs, false);
          applyMomentVisuals(elapsedMs);
        }
      }
    } else if (activeSoloClip?.clip.kind === "sequence" && player) {
      const period = soloRoundMs(activeSoloClip.clip);
      const elapsed = clockMs - activeSoloClip.startAt;
      if (elapsed >= period) {
        const cycles = Math.floor(elapsed / period);
        const nextStart = activeSoloClip.startAt + cycles * period;
        activeSoloClip.activeIds.length = 0;
        forgetAt(clockMs);
        const activeIds = playSoloIds(activeSoloClip.clip, nextStart, true);
        activeSoloClip.activeIds.push(...activeIds);
        activeSoloClip.startAt = nextStart;
        activeSoloClip.cycleEnded = false;
      }
      if (
        clockMs - activeSoloClip.startAt >= activeSoloClip.clip.length &&
        !activeSoloClip.cycleEnded
      ) {
        activeSoloClip.cycleEnded = true;
        for (const item of clipEaseTargets(activeSoloClip.clip)) {
          player.cut(item.target, clockMs, item.position, false);
        }
        forgetAt(clockMs);
      }
    } else if (activeSoloClip) {
      if (activeSoloClip.loop) {
        const dur = clipEnd(activeSoloClip.clip);
        const timing = loopStartFor(activeSoloClip.originAt, dur, clockMs);
        if (timing.startAt !== activeSoloClip.startAt) {
          startSoloClipOnPlayer(
            activeSoloClip.clip,
            timing.startAt,
            true,
            timing.originAt,
          );
        } else if (
          activeSoloClip.clip.kind === "movement" &&
          Number.isFinite(activeSoloClip.endAt) &&
          clockMs >= activeSoloClip.endAt
        ) {
          if (!activeSoloClip.cycleEnded) {
            activeSoloClip.cycleEnded = true;
            const cutTargets = clipEaseTargets(activeSoloClip.clip);
            if (player) {
              for (const id of activeSoloClip.activeIds) {
                player.stop(id);
              }
              for (const item of cutTargets) {
                player.cut(item.target, clockMs, item.position, false);
              }
            }
            if (openEaseTargets.length > 0 && cutTargets.length > 0) {
              const cutKeys = new Set(
                cutTargets.map(
                  (item) => `${item.target.kind}:${item.target.id}`,
                ),
              );
              const remaining = openEaseTargets.filter(
                (item) => !cutKeys.has(`${item.target.kind}:${item.target.id}`),
              );
              openEaseTargets.length = 0;
              openEaseTargets.push(...remaining);
              if (openEaseTargets.length === 0) {
                openEaseUntil = undefined;
              }
            }
            activeSoloClip.activeIds.length = 0;
            forgetAt(clockMs);
          } else if (
            recordDuration &&
            openEaseUntil === undefined &&
            easingOccupiedCells.size === 0 &&
            !idleSchedule.some((e) => e.activeId !== undefined)
          ) {
            return;
          }
        }
      } else if (
        Number.isFinite(activeSoloClip.endAt) &&
        clockMs >= activeSoloClip.endAt
      ) {
        activeSoloClip = undefined;
        // Forget the ended clip before restarting idles so a natural end cuts back to idle and drops ended plays.
        forgetAt(clockMs);
        emitStatus();
        onActiveClipChange?.(null);
      }
    }
    if (player) {
      syncIdlesAt(clockMs);
      player.draw(clockMs);
      if (easingOccupiedCells.size > 0) {
        let released = false;
        for (const key of [...easingOccupiedCells]) {
          if (countVisibleRigsAtCell(key) === 0) {
            easingOccupiedCells.delete(key);
            released = true;
          }
        }
        if (released) {
          syncIdlesAt(clockMs);
          player.draw(clockMs);
        }
      }
      for (const [key, slot] of currentReelCellSlots) {
        slot.rest.renderable = countVisibleRigsAtCell(key) === 0;
      }
    }
    const drawnParticles = countDrawnParticles();
    lastDrawnParticles = drawnParticles;
    if (onParticleCount && drawnParticles !== lastReportedParticles) {
      lastReportedParticles = drawnParticles;
      onParticleCount(drawnParticles);
    }
    updateCandidatePreviewDisplay();
    app.render();
    drawCount += 1;
    if (recordDuration) {
      drawDurationsMs.push(performance.now() - t0);
      if (drawDurationsMs.length > 600) drawDurationsMs.shift();
      particleCountSamples.push(drawnParticles);
      if (particleCountSamples.length > 600) particleCountSamples.shift();
    }
    if (openEaseUntil !== undefined && clockMs >= openEaseUntil) {
      clearOpenEaseState();
      forgetAt(clockMs);
      emitStatus();
    }
    if (!shouldRun()) {
      stopLoop();
    }
  }

  /** Coalesces layout, resize, DPR, and update changes into one draw before paint. */
  function requestDraw() {
    if (destroyed || contextLost || drawScheduled) return;
    drawScheduled = true;
    queueMicrotask(() => {
      if (!drawScheduled) return;
      renderNow(false);
    });
  }

  function stopLoop() {
    if (rafId !== undefined) {
      cancelAnimationFrame(rafId);
      rafId = undefined;
    }
    lastFrameAt = undefined;
    lastMeasuredFrameAt = undefined;
  }

  function shouldRun(): boolean {
    return (
      !destroyed &&
      !contextLost &&
      playing &&
      !document.hidden &&
      hasActiveIdle()
    );
  }

  function scheduleNext() {
    if (!shouldRun() || rafId !== undefined) return;
    rafId = requestAnimationFrame(tick);
  }

  function tick(now: number) {
    rafId = undefined;
    if (!shouldRun()) {
      lastFrameAt = undefined;
      return;
    }
    if (lastMeasuredFrameAt !== undefined) {
      frameIntervalsMs.push(now - lastMeasuredFrameAt);
      if (frameIntervalsMs.length > 600) frameIntervalsMs.shift();
    }
    lastMeasuredFrameAt = now;

    if (lastFrameAt !== undefined) {
      const dt = Math.min(100, Math.max(0, now - lastFrameAt));
      clockMs += dt;
    }
    lastFrameAt = now;
    if (app.renderer.resolution !== currentDpr()) {
      watchDpr();
      syncRendererSize();
    }
    renderNow(true);
    scheduleNext();
  }

  function syncRendererSize(): boolean {
    if (destroyed) return false;
    const rect = container.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = currentDpr();
    if (
      app.renderer.screen.width !== w ||
      app.renderer.screen.height !== h ||
      app.renderer.resolution !== dpr
    ) {
      app.renderer.resize(w, h, dpr);
      applyScale();
      return true;
    }
    return false;
  }

  function resizeToContainer() {
    if (syncRendererSize()) {
      requestDraw();
    }
  }

  await ensureLightSourcesDecoded(initialDrawn.sprites);
  if (scene.layouts.portrait) {
    const otherLayout: LayoutName =
      currentLayout === "portrait" ? "landscape" : "portrait";
    const otherDrawn = drawScene(drawableScene, 0, {
      layout: otherLayout,
      ...(currentLook !== undefined ? { look: currentLook } : {}),
    });
    await ensureLightSourcesDecoded(otherDrawn.sprites);
  }

  const initialMotionScene = buildSceneGraph(currentLayout);
  mountPlayer(initialMotionScene);
  renderNow(false);
  emitStatus();
  scheduleNext();

  let dprMediaQuery: MediaQueryList | undefined;
  const onDprChange = () => {
    watchDpr();
    resizeToContainer();
  };
  const watchDpr = () => {
    dprMediaQuery?.removeEventListener("change", onDprChange);
    dprMediaQuery = undefined;
    if (destroyed || typeof window.matchMedia !== "function") return;
    const dpr = window.devicePixelRatio || 1;
    dprMediaQuery = window.matchMedia(`(resolution: ${dpr.toString()}dppx)`);
    dprMediaQuery.addEventListener("change", onDprChange, { once: true });
  };
  watchDpr();

  const resizeObserver = new ResizeObserver(() => {
    watchDpr();
    resizeToContainer();
  });
  try {
    resizeObserver.observe(container, { box: "device-pixel-content-box" });
  } catch {
    resizeObserver.observe(container);
  }

  const onVisibilityChange = () => {
    if (document.hidden) {
      stopLoop();
    } else {
      scheduleNext();
    }
  };
  document.addEventListener("visibilitychange", onVisibilityChange);

  const onContextLost = (event: Event) => {
    event.preventDefault();
    if (destroyed) return;
    contextLost = true;
    drawScheduled = false;
    stopLoop();
    emitStatus();
  };
  const onContextRestored = () => {
    if (destroyed) return;
    contextLost = false;
    emitStatus();
    requestDraw();
    if (shouldRun()) scheduleNext();
  };
  canvas.addEventListener("webglcontextlost", onContextLost);
  canvas.addEventListener("webglcontextrestored", onContextRestored);

  return {
    setPlaying(nextPlaying) {
      if (destroyed || playing === nextPlaying) return;
      playing = nextPlaying;
      if (playing) {
        pausedSoloAnchor = undefined;
        scheduleNext();
      } else {
        if (
          activeMomentState === undefined &&
          activeSoloClip &&
          supportsPausedSoloAnchor(activeSoloClip.clip)
        ) {
          pausedSoloAnchor = {
            clipId: activeSoloClip.clip.id,
            clockMs,
            progressMs: soloProgressMs(activeSoloClip, clockMs),
          };
        }
        stopLoop();
      }
    },

    setLayout(nextLayout) {
      if (destroyed) return;
      const resolved: LayoutName =
        nextLayout === "portrait" && scene.layouts.portrait
          ? "portrait"
          : "landscape";
      if (resolved === currentLayout) return;
      currentLayout = resolved;
      const nextMotionScene = buildSceneGraph(currentLayout);
      mountPlayer(nextMotionScene);
      syncRendererSize();
      renderNow(false);
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    setSoloTarget(nextSolo) {
      if (destroyed) return;
      const same =
        soloTarget === nextSolo ||
        (soloTarget !== null &&
          nextSolo !== null &&
          soloTarget.kind === nextSolo.kind &&
          soloTarget.id === nextSolo.id);
      if (same) return;
      soloTarget = nextSolo;
      applySoloVisibility();
      applyScale();
      if (activeMomentState && !activeMomentState.done) {
        const elapsedMs = Math.max(0, clockMs - activeMomentState.startClockMs);
        applyMomentVisuals(elapsedMs);
      }
      requestDraw();
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    setMoment(moment, momentOptions) {
      if (destroyed) return;
      if (moment === null) {
        if (activeMomentState) {
          stopMomentPlaysOnPlayer();
          activeMomentState = undefined;
          resetMomentVisuals();
          const nextPlaying = momentOptions?.playing ?? playing;
          if (activeSoloClip) {
            const rawTimeMs =
              momentOptions?.restoreTimeMs !== undefined &&
              Number.isFinite(momentOptions.restoreTimeMs)
                ? Math.max(0, momentOptions.restoreTimeMs)
                : 0;
            const effective = effectiveSavedProgressMs(
              activeSoloClip.clip,
              rawTimeMs,
            );
            restoreSoloTiming(activeSoloClip, effective, clockMs);
            playing = nextPlaying;
            setPausedAnchorFromSaved(
              activeSoloClip.clip,
              nextPlaying,
              rawTimeMs,
            );
          } else {
            playing = nextPlaying;
          }
          if (player && currentMotion && currentPlayableClipIds.size > 0) {
            const nextPreview = buildPreviewMotion(
              currentMotion,
              currentPlayableClipIds,
            );
            previewMotion = nextPreview;
            player.update(nextPreview);
            if (activeSoloClip) {
              settlePlayer();
            } else {
              syncIdlesAt(clockMs);
            }
          }
          renderNow(false);
          emitStatus();
          if (shouldRun()) scheduleNext();
          else stopLoop();
        }
        return;
      }
      const restart = momentOptions?.restart ?? false;
      if (
        !restart &&
        activeMomentState &&
        activeMomentState.moment === moment &&
        !activeMomentState.done
      ) {
        return;
      }
      const hadActiveNonIdle =
        activeMomentState !== undefined && activeMomentState.moment !== "idle";
      if (activeMomentState) {
        stopMomentPlaysOnPlayer();
        activeMomentState = undefined;
        resetMomentVisuals();
      } else if (activeSoloClip) {
        notifySoloTime(activeSoloClip);
        pausedSoloAnchor = undefined;
        if (player) {
          for (const id of activeSoloClip.activeIds) {
            player.stop(id);
          }
          activeSoloClip.activeIds.length = 0;
          forgetAt(clockMs);
        }
      }
      const plan = momentPlan(scene, currentMotion, currentLayout, moment, {
        playableClipIds: currentPlayableClipIds,
      });
      prepareWinFramesForPlan(plan);
      const startClockMs = clockMs;
      activeMomentState = {
        moment,
        plan,
        startClockMs,
        activeIds: [],
        activeTargets: [],
        suppressedTargetKeys: new Set<string>(),
        done: false,
      };
      if (
        player &&
        currentMotion &&
        currentPlayableClipIds.size > 0 &&
        (moment !== "idle" || hadActiveNonIdle)
      ) {
        const nextPreview = buildPreviewMotion(
          currentMotion,
          currentPlayableClipIds,
        );
        previewMotion = nextPreview;
        player.update(nextPreview);
      }
      if (moment !== "idle") {
        const scheduled = scheduleMomentOnPlayer(plan, startClockMs);
        activeMomentState.activeIds = scheduled.activeIds;
        activeMomentState.activeTargets = scheduled.activeTargets;
        activeMomentState.suppressedTargetKeys = scheduled.suppressedTargetKeys;
      }
      if (player) {
        syncIdlesAt(clockMs);
      }
      applyMomentVisuals(0);
      onMomentProgress?.(moment === "idle" ? clockMs : 0, false);
      playing = momentOptions?.playing ?? true;
      requestDraw();
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    getActiveMoment() {
      return activeMomentState?.moment ?? null;
    },

    playClip(clipId, playOptions) {
      if (destroyed) return false;
      const clip = previewMotion?.clips.find((c) => c.id === clipId);
      if (!player || !previewMotion || !clip) {
        if (unloadedLoadsInFlight > 0) {
          pendingPlayClip = {
            clipId,
            ...(playOptions !== undefined ? { playOptions } : {}),
          };
          return true;
        }
        return false;
      }
      pendingPlayClip = undefined;
      const loop = playOptions?.loop ?? false;
      const rawTimeMs =
        playOptions?.timeMs !== undefined && Number.isFinite(playOptions.timeMs)
          ? Math.max(0, playOptions.timeMs)
          : 0;
      const effective = effectiveSavedProgressMs(clip, rawTimeMs);
      const startAt = clockMs - effective;
      if (!startSoloClipOnPlayer(clip, startAt, loop, startAt)) {
        return false;
      }
      const nextPlaying = playOptions?.playing ?? true;
      if (activeSoloClip) {
        restoreSoloTiming(activeSoloClip, effective, clockMs);
      }
      playing = nextPlaying;
      setPausedAnchorFromSaved(clip, nextPlaying, rawTimeMs);
      if (rawTimeMs > 0 || !nextPlaying) {
        settlePlayer();
        renderNow(false);
      } else {
        requestDraw();
      }
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
      return true;
    },

    mountSequence(clipId, timeMs, shouldPlay) {
      if (destroyed || !player || !previewMotion) return false;
      const clip = previewMotion.clips.find(
        (c) => c.id === clipId && c.kind === "sequence",
      );
      if (!clip || clip.kind !== "sequence") return false;
      const rawTimeMs = Number.isFinite(timeMs) ? Math.max(0, timeMs) : 0;
      const effective = effectiveSavedProgressMs(clip, rawTimeMs);
      const startAt = clockMs - effective;
      if (!startSoloClipOnPlayer(clip, startAt)) return false;
      pausedSoloAnchor = undefined;
      if (activeSoloClip) {
        restoreSoloTiming(activeSoloClip, effective, clockMs);
      }
      playing = shouldPlay;
      if (effective >= clip.length) {
        settlePlayer();
      }
      renderNow(false);
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
      return true;
    },

    stopClip(stopOptions) {
      if (destroyed) return;
      pendingPlayClip = undefined;
      if (
        stopOptions?.saveTime &&
        activeSoloClip &&
        activeMomentState === undefined
      ) {
        notifySoloTime(activeSoloClip);
      }
      pausedSoloAnchor = undefined;
      if (!activeSoloClip) return;
      clearActiveSoloClip(true, true);
      syncIdlesAt(clockMs);
      requestDraw();
      emitStatus();
      if (shouldRun()) scheduleNext();
      else stopLoop();
    },

    getActiveSoloClipId() {
      return activeSoloClip?.clip.id ?? null;
    },

    pickPlaceAt,

    update(nextMotion, nextPlayableClipIds, nextPlayableIdleIds) {
      if (destroyed) return;
      currentMotion = nextMotion;
      currentPlayableClipIds = new Set(nextPlayableClipIds);
      currentPlayableIdleIds = new Set(nextPlayableIdleIds);
      const applyUpdate = () => {
        if (destroyed) return;
        let soloRemoved = false;
        let nextMomentPlan: MomentPlan | undefined;
        if (activeMomentState && !activeMomentState.done) {
          const momentElapsedMs = Math.max(
            0,
            clockMs - activeMomentState.startClockMs,
          );
          stopMomentPlaysOnPlayer();
          nextMomentPlan = momentPlan(
            scene,
            currentMotion,
            currentLayout,
            activeMomentState.moment,
            { playableClipIds: currentPlayableClipIds },
          );
          activeMomentState.plan = nextMomentPlan;
          activeMomentState.startClockMs = clockMs - momentElapsedMs;
          prepareWinFramesForPlan(nextMomentPlan);
        }
        if (player && currentMotion && currentPlayableClipIds.size > 0) {
          const nextPreview = buildPreviewMotion(
            currentMotion,
            currentPlayableClipIds,
          );
          previewMotion = nextPreview;
          player.update(nextPreview);
          if (activeSoloClip) {
            const updated = nextPreview.clips.find(
              (c) => c.id === activeSoloClip?.clip.id,
            );
            if (!updated || isClipCertainlyStill(nextPreview, updated)) {
              const stillInDoc = currentMotion.clips.some(
                (c) => c.id === activeSoloClip?.clip.id,
              );
              if (stillInDoc && activeMomentState === undefined) {
                notifySoloTime(activeSoloClip);
              }
              activeSoloClip = undefined;
              pausedSoloAnchor = undefined;
              soloRemoved = true;
            } else {
              const oldClip = activeSoloClip.clip;
              const oldDur =
                oldClip.kind === "sequence" ? Infinity : clipEnd(oldClip);
              const isSequence = updated.kind === "sequence";
              const dur = isSequence ? Infinity : clipEnd(updated);
              const activePausedAnchor =
                activeMomentState === undefined &&
                !playing &&
                supportsPausedSoloAnchor(updated) &&
                pausedSoloAnchor !== undefined &&
                pausedSoloAnchor.clipId === updated.id &&
                pausedSoloAnchor.clockMs === clockMs
                  ? pausedSoloAnchor
                  : undefined;
              if (
                activeMomentState === undefined &&
                activeSoloClip.loop &&
                oldClip.kind === updated.kind &&
                (updated.kind === "movement" || updated.kind === "effect")
              ) {
                const timingChanged =
                  oldClip.kind === "movement" && updated.kind === "movement"
                    ? oldClip.length !== updated.length ||
                      oldClip.hold !== updated.hold ||
                      oldClip.loop?.start !== updated.loop?.start ||
                      oldClip.loop?.end !== updated.loop?.end
                    : dur !== oldDur;
                if (timingChanged) {
                  const baseProgress = activePausedAnchor
                    ? activePausedAnchor.progressMs
                    : soloProgressMs(activeSoloClip, clockMs);
                  activeSoloClip.clip = updated;
                  restoreSoloTiming(
                    activeSoloClip,
                    effectiveSavedProgressMs(updated, baseProgress),
                    clockMs,
                  );
                } else {
                  activeSoloClip.clip = updated;
                  activeSoloClip.endAt = Number.isFinite(dur)
                    ? activeSoloClip.startAt + dur
                    : Infinity;
                }
              } else {
                if (
                  activeMomentState === undefined &&
                  activeSoloClip.loop &&
                  dur !== oldDur
                ) {
                  activeSoloClip.originAt = loopStartFor(
                    activeSoloClip.originAt,
                    oldDur,
                    clockMs,
                  ).startAt;
                }
                activeSoloClip.clip = updated;
                activeSoloClip.endAt = Number.isFinite(dur)
                  ? activeSoloClip.startAt + dur
                  : Infinity;
              }
            }
          }
          idleSchedule = buildIdleSchedule(nextPreview, currentPlayableIdleIds);
          settlePlayer();
        } else if (currentMotion && currentPlayableClipIds.size > 0) {
          const nextMotionScene = buildSceneGraph(currentLayout);
          mountPlayer(nextMotionScene);
        } else {
          if (activeSoloClip && activeMomentState === undefined) {
            const stillInDoc =
              currentMotion?.clips.some(
                (c) => c.id === activeSoloClip?.clip.id,
              ) ?? false;
            if (stillInDoc) {
              notifySoloTime(activeSoloClip);
            }
          }
          clearActiveSoloClip(true, false);
          clearOpenEaseState();
          previewMotion = undefined;
          if (player) {
            player.destroy();
            player = undefined;
            idleSchedule = [];
            forgottenAt = undefined;
          }
        }
        if (soloRemoved) {
          onActiveClipChange?.(null);
        }
        if (pendingPlayClip && player && previewMotion) {
          const pending = pendingPlayClip;
          const pendingClip = previewMotion.clips.find(
            (c) => c.id === pending.clipId,
          );
          if (pendingClip) {
            pendingPlayClip = undefined;
            const loop = pending.playOptions?.loop ?? false;
            const rawTimeMs =
              pending.playOptions?.timeMs !== undefined &&
              Number.isFinite(pending.playOptions.timeMs)
                ? Math.max(0, pending.playOptions.timeMs)
                : 0;
            const effective = effectiveSavedProgressMs(pendingClip, rawTimeMs);
            const startAt = clockMs - effective;
            if (startSoloClipOnPlayer(pendingClip, startAt, loop, startAt)) {
              const nextPlaying = pending.playOptions?.playing ?? true;
              if (activeSoloClip) {
                restoreSoloTiming(activeSoloClip, effective, clockMs);
              }
              playing = nextPlaying;
              setPausedAnchorFromSaved(pendingClip, nextPlaying, rawTimeMs);
            }
          }
        }
        pruneUnusedTextures(currentMotion);
        requestDraw();
        emitStatus();
        if (shouldRun()) scheduleNext();
        else stopLoop();
      };

      // If newly playable clips reference pictures not decoded yet (e.g. after repair or new sheet), load them.
      if (nextMotion) {
        const needed = collectRequiredPictureIds(scene, nextMotion);
        let hasUnloaded = false;
        for (const id of needed) {
          if (!textures.has(id) && id !== scene.grid.maskId) {
            pictureErrors.delete(id);
            hasUnloaded = true;
          }
        }
        if (hasUnloaded) {
          unloadedLoadsInFlight += 1;
          void ensurePicturesLoaded(nextMotion).finally(() => {
            unloadedLoadsInFlight = Math.max(0, unloadedLoadsInFlight - 1);
            applyUpdate();
          });
          return;
        }
      }
      applyUpdate();
    },

    seek(timeMs) {
      if (destroyed || !Number.isFinite(timeMs) || timeMs < 0) return;
      const prevClockMs = clockMs;
      clockMs = timeMs;
      const isSequence = activeSoloClip?.clip.kind === "sequence";
      if (activeMomentState === undefined && isSequence && activeSoloClip) {
        activeSoloClip.startAt = 0;
      }
      if (activeMomentState) {
        activeMomentState.startClockMs = 0;
        activeMomentState.done = false;
      }
      const hadOpenEase =
        openEaseUntil !== undefined || easingOccupiedCells.size > 0;
      const needsSettle =
        isSequence ||
        activeMomentState !== undefined ||
        hadOpenEase ||
        timeMs < prevClockMs ||
        (forgottenAt !== undefined && timeMs < forgottenAt);
      if (player) {
        if (needsSettle) {
          settlePlayer();
        } else if (currentMotion && currentPlayableIdleIds.size > 0) {
          for (const entry of idleSchedule) {
            if (entry.activeId !== undefined) {
              player.stop(entry.activeId);
              entry.activeId = undefined;
            }
          }
          syncIdlesAt(clockMs);
        }
      }
      if (
        activeMomentState === undefined &&
        !playing &&
        activeSoloClip &&
        supportsPausedSoloAnchor(activeSoloClip.clip)
      ) {
        pausedSoloAnchor = {
          clipId: activeSoloClip.clip.id,
          clockMs,
          progressMs: soloProgressMs(activeSoloClip, clockMs),
        };
      } else {
        pausedSoloAnchor = undefined;
      }
      renderNow(false);
      if (hadOpenEase) emitStatus();
    },

    seekSequence(timeMs) {
      if (
        destroyed ||
        !player ||
        !activeSoloClip ||
        activeSoloClip.clip.kind !== "sequence" ||
        !Number.isFinite(timeMs)
      ) {
        return;
      }
      const clamped = Math.max(0, Math.min(activeSoloClip.clip.length, timeMs));
      activeSoloClip.startAt = clockMs - clamped;
      settlePlayer();
      renderNow(false);
    },

    getSequenceTimeMs() {
      if (
        activeMomentState !== undefined ||
        !activeSoloClip ||
        activeSoloClip.clip.kind !== "sequence"
      ) {
        return null;
      }
      const period = soloRoundMs(activeSoloClip.clip);
      const elapsed = Math.max(0, clockMs - activeSoloClip.startAt);
      return elapsed % period;
    },

    getMovementTimeMs() {
      if (
        activeMomentState !== undefined ||
        !activeSoloClip ||
        activeSoloClip.clip.kind !== "movement"
      ) {
        return null;
      }
      const fullTime = activeSoloClip.clip.length + activeSoloClip.clip.hold;
      return Math.min(fullTime, soloProgressMs(activeSoloClip, clockMs));
    },

    getFramesFrameIndex() {
      if (
        activeMomentState !== undefined ||
        !activeSoloClip ||
        activeSoloClip.clip.kind !== "frames"
      ) {
        return null;
      }
      const clip = activeSoloClip.clip;
      const elapsedMs = soloProgressMs(activeSoloClip, clockMs);
      if (!clip.repeat) {
        const end = clipEnd(clip);
        if (elapsedMs >= end) return null;
        return Math.min(
          clip.count - 1,
          Math.floor((elapsedMs / 1000) * clip.fps),
        );
      }
      return (
        Math.floor((elapsedMs / 1000) * clip.fps) % Math.max(1, clip.count)
      );
    },

    setCandidatePreview(preview) {
      if (destroyed) return;
      const same =
        preview !== null &&
        candidatePreviewSpec !== null &&
        preview.url === candidatePreviewSpec.url &&
        preview.count === candidatePreviewSpec.count &&
        preview.columns === candidatePreviewSpec.columns &&
        preview.fps === candidatePreviewSpec.fps &&
        preview.repeat === candidatePreviewSpec.repeat &&
        preview.size === candidatePreviewSpec.size;
      if (same) return;
      candidatePreviewGen += 1;
      const myGen = candidatePreviewGen;
      candidatePreviewSpec = preview;
      destroyCandidatePreviewAssets();
      if (preview === null) {
        requestDraw();
        emitStatus();
        if (!shouldRun()) stopLoop();
        return;
      }
      candidateStartAtMs = clockMs;
      void fetch(preview.url, { cache: "no-store" })
        .then(async (res) => {
          if (!res.ok) throw new Error("Failed to load candidate preview.");
          return new Uint8Array(await res.arrayBuffer());
        })
        .then(async (bytes) => {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const bitmap = await createImageBitmap(
            new Blob([copy], { type: detectPictureMime(bytes) }),
            {
              premultiplyAlpha: "premultiply",
              colorSpaceConversion: "none",
            },
          );
          if (destroyed || myGen !== candidatePreviewGen) {
            bitmap.close();
            return;
          }
          const cols = Math.max(1, preview.columns);
          const rows = Math.max(1, Math.ceil(preview.count / cols));
          const cellW = Math.max(1, Math.floor(bitmap.width / cols));
          const cellH = Math.max(1, Math.floor(bitmap.height / rows));
          const source = new ImageSource({
            resource: bitmap,
            alphaMode: "premultiplied-alpha",
            autoGenerateMipmaps: smooth,
            scaleMode: smooth ? "linear" : "nearest",
          });
          const frameTextures: Texture[] = [];
          for (let i = 0; i < preview.count; i += 1) {
            const col = i % cols;
            const row = Math.floor(i / cols);
            frameTextures.push(
              new Texture({
                source,
                frame: new Rectangle(col * cellW, row * cellH, cellW, cellH),
              }),
            );
          }
          const firstTex = frameTextures[0];
          if (!firstTex) {
            source.destroy();
            bitmap.close();
            return;
          }
          const sprite = new Sprite(firstTex);
          sprite.anchor.set(0.5, 0.5);
          candidatePreviewAssets = {
            spec: preview,
            source,
            bitmap,
            textures: frameTextures,
            sprite,
          };
          candidateStartAtMs = clockMs;
          updateCandidatePreviewDisplay();
          requestDraw();
          emitStatus();
          if (shouldRun()) scheduleNext();
        })
        .catch(() => {
          // Ignore stale or failed candidate preview fetches.
        });
    },

    resize: resizeToContainer,

    getStats() {
      const findMeshX = (node: Container): number | null => {
        if (!node.visible) return null;
        if (node instanceof Mesh && node.geometry instanceof MeshGeometry) {
          return node.geometry.positions[0] ?? null;
        }
        for (const child of node.children) {
          const found = findMeshX(child);
          if (found !== null) return found;
        }
        return null;
      };
      const elementMeshX: Record<
        string,
        { readonly atRest: boolean; readonly x: number | null }
      > = {};
      for (const [id, slot] of currentElementSlots) {
        const atRest = slot.rest.renderable;
        elementMeshX[id] = {
          atRest,
          x: atRest ? null : findMeshX(slot.parent),
        };
      }
      let frontChildren = 0;
      for (const front of currentFronts) {
        if (!front.destroyed) frontChildren += front.children.length;
      }
      const reelCellDrawnCount: Record<string, number> = {};
      for (const [key, slot] of currentReelCellSlots) {
        const restDrawn =
          !slot.rest.destroyed &&
          slot.rest.visible &&
          slot.rest.renderable &&
          slot.rest.children.some(
            (child) => !child.destroyed && child.visible && child.renderable,
          )
            ? 1
            : 0;
        reelCellDrawnCount[key] = restDrawn + countVisibleRigsAtCell(key);
      }
      return {
        drawCount,
        clockMs,
        playing,
        rafScheduled: rafId !== undefined,
        activeInstances: activeLivePictureInstances,
        particleCount: lastDrawnParticles,
        activeSoloStartAt: activeSoloClip?.startAt ?? null,
        momentDurationMs: activeMomentState?.plan.durationMs ?? null,
        particleCountSamples: [...particleCountSamples],
        frameIntervalsMs: [...frameIntervalsMs],
        drawDurationsMs: [...drawDurationsMs],
        frontChildren,
        heldTextureCount: textures.size,
        heldBitmapCount: bitmapByImageId.size,
        elementMeshX,
        reelCellDrawnCount,
      };
    },

    resetStats() {
      frameIntervalsMs.length = 0;
      drawDurationsMs.length = 0;
      particleCountSamples.length = 0;
    },

    getCanvas() {
      return canvas;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      drawScheduled = false;
      clearOpenEaseState();
      forgottenAt = undefined;
      activeLivePictureInstances = Math.max(0, activeLivePictureInstances - 1);
      stopLoop();
      resizeObserver.disconnect();
      dprMediaQuery?.removeEventListener("change", onDprChange);
      dprMediaQuery = undefined;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      canvas.removeEventListener("webglcontextlost", onContextLost);
      canvas.removeEventListener("webglcontextrestored", onContextRestored);
      if (player) {
        player.destroy();
        player = undefined;
      }
      destroyCandidatePreviewAssets();
      idleSchedule = [];
      if (sceneRoot) {
        sceneRoot.destroy({ children: true, texture: false });
        sceneRoot = undefined;
      }
      app.destroy(true, { children: true, texture: false });
      releaseAllTextures();
      if (canvas.parentElement === container) {
        container.removeChild(canvas);
      }
    },
  };
}
