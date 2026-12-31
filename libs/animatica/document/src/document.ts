import {
  MotionDocument,
  clipSubject,
  motionChecksum as computeMotionChecksum,
  problems as motionProblems,
  rigPictureKey,
  scenePictures,
  targetKey,
  type CheckedMotion,
  type Clip,
  type MotionProblem,
} from "@slotbench/motion";
import { BuiltScene, VariantRef } from "@slotbench/scene";
import {
  applyCommand,
  pruneAnimationPictures,
  sequencesUsingClip,
  shouldCollapseEmptyMotion,
  type CommandResult,
  type DocumentCommand,
  type SequenceUsage,
} from "./commands.js";
import {
  framesTimingForCount,
  type FramesSheetRecord,
} from "./frames-rules.js";
import {
  addedClipDifference,
  computeSizes,
  computeSizeTotals,
  DEFAULT_BUDGET_BYTES,
  mergeSizes,
  type ClipDifference,
  type DocumentSizes,
  type SizeCosts,
  type SizeCostsCalculator,
  type SizeTotals,
} from "./sizes.js";
import {
  currentTargetPictureId,
  isAnimaticaPictureId,
  makeKeepPageId,
  replaceTargetVariant,
  type AddPicturesResult,
  type FittedEntry,
  type NewFramesRecord,
  type NewPicture,
  type OpenedScene,
  type PictureFile,
  type ReplacePictureResult,
  type ReplaceTarget,
  type SceneStore,
  type StoreRefusalReason,
  type StoreRefused,
} from "./store.js";

export type SaveState =
  | { readonly status: "saved" }
  | { readonly status: "saving" }
  | {
      readonly status: "not-saved";
      readonly why: "unsaved" | StoreRefusalReason | "error";
      readonly message: string;
    };

export type StoreProblem = {
  readonly code: "missing-picture" | "unreadable-motion";
  readonly source: "store";
  readonly path: (string | number)[];
  readonly message: string;
};

export type DocumentProblem = MotionProblem | StoreProblem;

export interface PendingFramesRebuild {
  readonly clipId: string;
  readonly sheetId: string;
  readonly targetCount: number;
  readonly targetSize: number;
}

export type BuiltFramesSheetForApply =
  | {
      readonly ok: true;
      readonly sheetId: string;
      readonly png: Uint8Array;
      readonly count: number;
      readonly columns: number;
      readonly effectiveSize: number;
      readonly framesRecord: NewFramesRecord;
    }
  | { readonly ok: false; readonly message: string };

export interface DocumentState {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  /** Last committed motion document (equals `motion` when idle, or the pre-gesture snapshot during an active gesture). */
  readonly committedMotion: MotionDocument | undefined;
  /** Motion document from before the latest finished undo step, if any. */
  readonly previousMotion: MotionDocument | undefined;
  readonly undoDepth: number;
  /** Real SHA-256 hex when known (saved/opened), `"not-known"` for unsaved drafts, or undefined when there is no motion. */
  readonly motionChecksum: string | undefined;
  readonly revision: string;
  readonly title: string;
  readonly saveState: SaveState;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly sizes: DocumentSizes;
  readonly problems: readonly DocumentProblem[];
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
  readonly framesRecords: Readonly<Record<string, FramesSheetRecord>>;
  readonly pendingRebuilds: readonly PendingFramesRebuild[];
}

export interface OpenDocumentOptions {
  readonly autoSave?: boolean;
  readonly budgetBytes?: number;
  /**
   * Works out each part's cost elsewhere. `sizes` then holds the last known
   * costs until the answer arrives. Without it, `sizes` works them out itself.
   */
  readonly sizeCosts?: SizeCostsCalculator;
}

export interface ExternalStoreWriteResult {
  readonly ok: true;
  readonly revision: string;
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
  readonly framesRecords?: Readonly<Record<string, FramesSheetRecord>>;
}

export interface AnimaticaDocument {
  read(): DocumentState;
  subscribe(listener: () => void): () => void;
  checkCommand(command: DocumentCommand): CommandResult;
  run(
    command: DocumentCommand,
    options?: { readonly gesture?: string },
  ): CommandResult;
  beginGesture(owner: string): boolean;
  hasActiveGesture(): boolean;
  activeGestureOwner(): string | undefined;
  endGesture(owner?: string): void;
  cancelGesture(owner?: string): void;
  undo(): boolean;
  redo(): boolean;
  save(): Promise<SaveState>;
  addPictures(pictures: readonly NewPicture[]): Promise<AddPicturesResult>;
  requestFramesRebuild(params: {
    readonly clipId: string;
    readonly count: number;
    readonly size: number;
    readonly makeSheet: (input: {
      readonly sheetId: string;
      readonly count: number;
      readonly size: number;
    }) => Promise<BuiltFramesSheetForApply>;
  }): Promise<
    { readonly ok: true } | { readonly ok: false; readonly message: string }
  >;
  commitExternalStoreWrite(
    work: (ctx: {
      readonly revision: string;
      readonly scene: BuiltScene;
      readonly motion: MotionDocument | undefined;
      readonly keepPictures: readonly string[];
      readonly pageId: string;
    }) => Promise<ExternalStoreWriteResult | StoreRefused>,
  ): Promise<ExternalStoreWriteResult | StoreRefused>;
  replacePicture(request: {
    readonly target: ReplaceTarget;
    readonly png: Uint8Array;
  }): Promise<ReplacePictureResult>;
  clipDifference(
    clip: Clip,
    extraPictureFiles?: Readonly<Record<string, PictureFile>>,
  ): ClipDifference;
  sequencesUsingClip(clipId: string): readonly SequenceUsage[];
  reload(): Promise<SaveState>;
  dispose(): void;
  keepPictures(): readonly string[];
}

interface InternalPendingRebuild {
  readonly id: number;
  readonly stepSeq: number;
  readonly clipId: string;
  readonly sheetId: string;
  readonly baseCount: number;
  readonly baseSize: number;
  readonly targetCount: number;
  readonly targetSize: number;
  readonly savedRedoStack: readonly HistoryEntry[];
}

interface Snapshot {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
  readonly framesRecords: Readonly<Record<string, FramesSheetRecord>>;
}

interface HistoryEntry {
  readonly stepSeq: number;
  readonly before: Snapshot;
  readonly after: Snapshot;
}

interface ActiveGesture {
  readonly owner: string;
  readonly savedCurrent: Snapshot;
  savedSizes?: Measured | undefined;
}

/** One snapshot's sizes: complete, or only the totals when a calculator does the costs. */
type Measured =
  | { readonly sizes: DocumentSizes }
  | {
      readonly totals: SizeTotals;
      merged?: {
        readonly costs: SizeCosts | undefined;
        readonly settled: boolean;
        readonly sizes: DocumentSizes;
      };
    };

interface KnownPicture {
  readonly variant: VariantRef;
  readonly png: Uint8Array;
}

const UNKNOWN_CHECKSUM = "not-known" as const;

function cloneScene(scene: BuiltScene): BuiltScene {
  if (scene.animation?.motion === UNKNOWN_CHECKSUM) {
    const { animation, ...rest } = scene;
    const base = BuiltScene.parse(JSON.parse(JSON.stringify(rest)));
    return {
      ...base,
      animation: {
        motion: UNKNOWN_CHECKSUM,
        pictures: [...animation.pictures],
        fitted: animation.fitted.map((entry) => ({
          ...entry,
          target: { ...entry.target },
        })),
      },
    };
  }
  return BuiltScene.parse(JSON.parse(JSON.stringify(scene)));
}

function cloneMotion(
  motion: MotionDocument | undefined,
): MotionDocument | undefined {
  if (motion === undefined) return undefined;
  return MotionDocument.parse(JSON.parse(JSON.stringify(motion)));
}

function cloneVariant(variant: VariantRef): VariantRef {
  return VariantRef.parse(JSON.parse(JSON.stringify(variant)));
}

function cloneSnapshot(snapshot: Snapshot): Snapshot {
  return {
    scene: cloneScene(snapshot.scene),
    motion: cloneMotion(snapshot.motion),
    motionChecksum: snapshot.motionChecksum,
    pictureFiles: { ...snapshot.pictureFiles },
    framesRecords: { ...snapshot.framesRecords },
  };
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

/** Builds a fitted entry matching the layout/look where the scene displays `variantId`. */
function fittedEntryForRig(
  scene: BuiltScene,
  target: FittedEntry["target"],
  variantId: string,
): FittedEntry {
  const sceneForLookup: BuiltScene = { ...scene };
  delete sceneForLookup.animation;
  const key = targetKey(target);
  const layouts: readonly ("landscape" | "portrait")[] = scene.layouts.portrait
    ? ["landscape", "portrait"]
    : ["landscape"];
  const looks: readonly (string | undefined)[] = [
    undefined,
    ...(scene.looks?.map((l) => l.id) ?? []),
  ];
  for (const look of looks) {
    for (const layout of layouts) {
      const shown = scenePictures(sceneForLookup, layout, look).get(key);
      if (shown === variantId) {
        return {
          target,
          ...(look !== undefined ? { look } : {}),
          ...(layout === "portrait" ? { layout: "portrait" as const } : {}),
          variant: variantId,
        };
      }
    }
  }
  return { target, variant: variantId };
}

/** Keeps `scene.animation.fitted` aligned with `motion.rigs` in the same edit step. */
function syncFittedWithRigs(
  scene: BuiltScene,
  motion: MotionDocument,
): FittedEntry[] {
  const rigKeys = new Set(
    motion.rigs.map((rig) => rigPictureKey(rig.target, rig.variant.id)),
  );
  const kept: FittedEntry[] = [];
  const covered = new Set<string>();
  for (const entry of scene.animation?.fitted ?? []) {
    const key = rigPictureKey(entry.target, entry.variant);
    if (rigKeys.has(key)) {
      kept.push(entry);
      covered.add(key);
    }
  }
  for (const rig of motion.rigs) {
    const key = rigPictureKey(rig.target, rig.variant.id);
    if (!covered.has(key)) {
      kept.push(fittedEntryForRig(scene, rig.target, rig.variant.id));
      covered.add(key);
    }
  }
  return kept;
}

function syncSceneWithMotion(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  options?: {
    readonly syncFitted?: boolean;
    readonly checksum?: string;
    readonly previousMotion?: MotionDocument | undefined;
  },
): {
  readonly scene: BuiltScene;
  readonly motionChecksum: string | undefined;
} {
  if (!motion) {
    const rest: BuiltScene = { ...scene };
    delete rest.animation;
    return { scene: rest, motionChecksum: undefined };
  }
  const checksum = options?.checksum ?? UNKNOWN_CHECKSUM;
  const fitted = options?.syncFitted
    ? syncFittedWithRigs(scene, motion)
    : [...(scene.animation?.fitted ?? [])];
  const pictures = pruneAnimationPictures(
    scene,
    options?.previousMotion,
    motion,
  );
  const nextScene: BuiltScene = {
    ...scene,
    animation: {
      motion: checksum,
      pictures,
      fitted,
    },
  };
  return { scene: nextScene, motionChecksum: checksum };
}

/** Semantic signature of the document (compares contents, ignoring unknown/known checksum differences). */
const signatureCache = new WeakMap<
  BuiltScene,
  { readonly motion: MotionDocument | undefined; readonly signature: string }
>();

function semanticSignature(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
): string {
  const hit = signatureCache.get(scene);
  if (hit !== undefined && hit.motion === motion) {
    return hit.signature;
  }
  const normalizedScene = scene.animation
    ? {
        ...scene,
        animation: {
          ...scene.animation,
          motion: "",
        },
      }
    : scene;
  const signature = JSON.stringify([normalizedScene, motion ?? null]);
  signatureCache.set(scene, { motion, signature });
  return signature;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function findDifferingPictureTarget(
  diskScene: BuiltScene,
  desiredScene: BuiltScene,
):
  | {
      readonly target: ReplaceTarget;
      readonly diskPictureId: string;
      readonly desiredPictureId: string;
    }
  | undefined {
  for (const el of desiredScene.hierarchy.elements) {
    if (el.kind !== "prop") continue;
    const diskId = currentTargetPictureId(diskScene, {
      kind: "element",
      id: el.id,
    });
    if (diskId !== undefined && diskId !== el.variantId) {
      return {
        target: { kind: "element", id: el.id },
        diskPictureId: diskId,
        desiredPictureId: el.variantId,
      };
    }
  }
  for (const sym of desiredScene.symbols ?? []) {
    const diskId = currentTargetPictureId(diskScene, {
      kind: "symbol",
      id: sym.id,
    });
    if (diskId !== undefined && diskId !== sym.variantId) {
      return {
        target: { kind: "symbol", id: sym.id },
        diskPictureId: diskId,
        desiredPictureId: sym.variantId,
      };
    }
  }
  return undefined;
}

/** Everything the costs depend on. The motion checksum is left out: saving changes only that. */
function costsSignature(snap: Snapshot): string {
  const { animation } = snap.scene;
  return JSON.stringify([
    animation
      ? { ...snap.scene, animation: { ...animation, motion: "" } }
      : snap.scene,
    snap.motion ?? null,
    snap.pictureFiles,
  ]);
}

function buildProblems(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  checksum: string | undefined,
  sizes: DocumentSizes,
  motionError: string | undefined,
): readonly DocumentProblem[] {
  // `@slotbench/motion#problems` invokes `scenePictures` -> `drawScene` -> `BuiltScene.parse`,
  // which requires a 64-hex string in `scene.animation.motion`. For an unsaved draft whose
  // checksum is `"not-known"`, adapt transiently for schema validation without storing any
  // synthetic checksum on the document or scene.
  const isDraftUnknown =
    checksum === UNKNOWN_CHECKSUM &&
    scene.animation?.motion === UNKNOWN_CHECKSUM;
  const validationToken = "0".repeat(64);
  const sceneForProblems: BuiltScene =
    isDraftUnknown && scene.animation !== undefined
      ? {
          ...scene,
          animation: {
            ...scene.animation,
            motion: validationToken,
          },
        }
      : scene;
  const checked: CheckedMotion | undefined =
    motion !== undefined && checksum !== undefined
      ? {
          document: motion,
          checksum: isDraftUnknown ? validationToken : checksum,
        }
      : undefined;
  const issues: DocumentProblem[] = [
    ...motionProblems(sceneForProblems, checked),
  ];
  if (motionError !== undefined) {
    issues.push({
      code: "unreadable-motion",
      source: "store",
      path: ["animation", "motion"],
      message: motionError,
    });
  }
  for (const id of sizes.missingPictures) {
    issues.push({
      code: "missing-picture",
      source: "store",
      path: ["animation", "pictures", id],
      message: `Picture "${id}" is missing from disk.`,
    });
  }
  return issues;
}

export async function openDocument(
  store: SceneStore,
  options?: OpenDocumentOptions,
): Promise<AnimaticaDocument> {
  const opened = await store.open();
  return createDocumentFromOpened(store, opened, options);
}

function createDocumentFromOpened(
  store: SceneStore,
  initial: OpenedScene,
  options?: OpenDocumentOptions,
): AnimaticaDocument {
  const autoSave = options?.autoSave ?? false;
  const budgetBytes = options?.budgetBytes ?? DEFAULT_BUDGET_BYTES;
  const pageId = makeKeepPageId();

  let current: Snapshot = {
    scene: cloneScene(initial.scene),
    motion: cloneMotion(initial.motion),
    motionChecksum: initial.motionChecksum,
    pictureFiles: { ...initial.pictureFiles },
    framesRecords: { ...(initial.framesRecords ?? {}) },
  };

  // Authoritative last-known disk state; "saved" is true ONLY when current matches disk.
  let diskScene = cloneScene(initial.scene);
  let diskMotion = cloneMotion(initial.motion);
  let diskRevision = initial.revision;
  let diskMotionError = initial.motionError;

  let clientSize = initial.clientSize;
  const title = initial.title ?? initial.scene.sceneId;

  let saveFailure:
    | {
        readonly why: StoreRefusalReason | "error";
        readonly message: string;
      }
    | undefined;
  let disposed = false;
  let nextStepSeq = 0;
  const allocateStepSeq = (): number => ++nextStepSeq;
  let nextPendingRebuildId = 0;
  let pendingRebuilds: readonly InternalPendingRebuild[] = [];
  let gestureEndWaiters: (() => void)[] = [];

  const notifyGestureEnded = (): void => {
    if (gestureEndWaiters.length === 0) return;
    const waiters = gestureEndWaiters;
    gestureEndWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const waitForNoActiveGesture = async (): Promise<void> => {
    while (activeGesture !== undefined && !disposed) {
      await new Promise<void>((resolve) => {
        gestureEndWaiters.push(resolve);
      });
    }
  };

  const prunePendingRebuildsForCurrent = (): void => {
    if (pendingRebuilds.length === 0) return;
    const liveSheets = new Set(
      (current.motion?.clips ?? [])
        .filter((c) => c.kind === "frames")
        .map((c) => c.sheet),
    );
    const next = pendingRebuilds.filter((p) => liveSheets.has(p.sheetId));
    if (next.length !== pendingRebuilds.length) {
      pendingRebuilds = next;
    }
  };
  let inFlightCount = 0;
  let storeQueue: Promise<void> = Promise.resolve();
  let saveLoop: Promise<SaveState> | undefined;
  let saveRequested = false;
  let writeSyncedOnSave = false;

  let undoStack: HistoryEntry[] = [];
  let redoStack: HistoryEntry[] = [];
  let activeGesture: ActiveGesture | undefined;
  let currentSizesCache:
    | {
        readonly snap: Snapshot;
        readonly mError: string | undefined;
        readonly sizes: Measured;
      }
    | undefined;
  const problemsBySnapshot = new WeakMap<
    Snapshot,
    {
      readonly mError: string | undefined;
      readonly problems: readonly DocumentProblem[];
    }
  >();
  const calculator = options?.sizeCosts;
  let wantedFrom: Snapshot | undefined;
  let wantedSignature: string | undefined;
  let lastCosts:
    { readonly signature: string; readonly costs: SizeCosts } | undefined;
  const knownPictures = new Map<string, KnownPicture>();
  const knownChecksums = new Map<string, string>();

  const recordKnownChecksum = (
    motion: MotionDocument | undefined,
    checksum: string | undefined,
  ) => {
    if (motion !== undefined && checksum !== undefined) {
      knownChecksums.set(JSON.stringify(motion), checksum);
    }
  };
  recordKnownChecksum(initial.motion, initial.motionChecksum);

  const checksumForMotion = (
    motion: MotionDocument | undefined,
  ): string | undefined => {
    if (motion === undefined) return undefined;
    return knownChecksums.get(JSON.stringify(motion)) ?? UNKNOWN_CHECKSUM;
  };

  /** Restores real known checksum when replaying a draft snapshot from undo/redo history. */
  const hydrateSnapshotChecksum = (snap: Snapshot): Snapshot => {
    if (snap.motion === undefined || snap.motionChecksum !== UNKNOWN_CHECKSUM) {
      return snap;
    }
    const known = knownChecksums.get(JSON.stringify(snap.motion));
    if (known === undefined) return snap;
    return {
      ...snap,
      motionChecksum: known,
      scene:
        snap.scene.animation !== undefined
          ? {
              ...snap.scene,
              animation: {
                ...snap.scene.animation,
                motion: known,
              },
            }
          : snap.scene,
    };
  };

  const listeners = new Set<() => void>();

  const committedSnapshot = (): Snapshot =>
    activeGesture !== undefined ? activeGesture.savedCurrent : current;

  /**
   * Cancels any active gesture back to the committed state before applying an
   * awaited store result and recording its single history step.
   */
  const applyStoreResult = (
    buildNext: (committed: Snapshot) => Snapshot,
  ): void => {
    if (activeGesture !== undefined) {
      const saved = activeGesture;
      activeGesture = undefined;
      current = hydrateSnapshotChecksum(cloneSnapshot(saved.savedCurrent));
    }
    const beforeApply = current;
    const nextSnapshot = buildNext(beforeApply);
    current = nextSnapshot;
    undoStack = [
      ...undoStack,
      { stepSeq: allocateStepSeq(), before: beforeApply, after: nextSnapshot },
    ];
    redoStack = [];
  };

  const isSyncedWithDisk = (): boolean => {
    const committed = committedSnapshot();
    return (
      semanticSignature(committed.scene, committed.motion) ===
      semanticSignature(diskScene, diskMotion)
    );
  };

  const computeSaveState = (): SaveState => {
    if (inFlightCount > 0 || pendingRebuilds.length > 0) {
      return { status: "saving" };
    }
    if (saveFailure !== undefined) {
      return {
        status: "not-saved",
        why: saveFailure.why,
        message: saveFailure.message,
      };
    }
    if (!isSyncedWithDisk()) {
      return {
        status: "not-saved",
        why: "unsaved",
        message: "Unsaved changes.",
      };
    }
    return { status: "saved" };
  };

  /** Asks for new costs when the committed document is not the one asked about last. */
  const requestCosts = (): void => {
    if (!calculator || disposed) return;
    const snap = committedSnapshot();
    if (
      wantedFrom?.scene === snap.scene &&
      wantedFrom.motion === snap.motion &&
      wantedFrom.pictureFiles === snap.pictureFiles
    ) {
      return;
    }
    wantedFrom = snap;
    const signature = costsSignature(snap);
    if (signature === wantedSignature) return;
    wantedSignature = signature;
    if (lastCosts?.signature === signature) return;
    const { scene, motion, pictureFiles } = snap;
    void calculator.calculate({ scene, motion, pictureFiles }).then((costs) => {
      if (disposed || !costs || signature !== wantedSignature) return;
      lastCosts = { signature, costs };
      publish();
    });
  };

  const buildState = (): DocumentState => {
    requestCosts();
    const held = lastCosts;
    const settled = held?.signature === wantedSignature;
    const snap = current;
    const rev = diskRevision;
    const saveState = computeSaveState();
    const canUndo = undoStack.length > 0 || pendingRebuilds.length > 0;
    const canRedo = redoStack.length > 0;
    const mError = diskMotionError;
    const gesture = activeGesture;
    let cachedSizes: DocumentSizes | undefined;
    const measure = ({ scene, motion, pictureFiles }: Snapshot): Measured => {
      const sizeOptions = {
        ...(clientSize !== undefined ? { clientSize } : {}),
        ...(mError !== undefined ? { motionError: mError } : {}),
        budgetBytes,
      };
      return calculator
        ? {
            totals: computeSizeTotals(scene, motion, pictureFiles, sizeOptions),
          }
        : { sizes: computeSizes(scene, motion, pictureFiles, sizeOptions) };
    };
    // The same object until the costs change.
    const merged = (of: Snapshot, measured: Measured): DocumentSizes => {
      if ("sizes" in measured) return measured.sizes;
      const costs = held?.costs;
      if (
        measured.merged === undefined ||
        measured.merged.costs !== costs ||
        measured.merged.settled !== settled
      ) {
        const sizes = mergeSizes(measured.totals, of.motion, costs, settled);
        measured.merged = { costs, settled, sizes };
      }
      return measured.merged.sizes;
    };
    const computeStateSizes = (): DocumentSizes => {
      if (gesture !== undefined) {
        gesture.savedSizes ??= measure(gesture.savedCurrent);
        return merged(gesture.savedCurrent, gesture.savedSizes);
      }
      if (
        currentSizesCache === undefined ||
        currentSizesCache.snap !== snap ||
        currentSizesCache.mError !== mError
      ) {
        currentSizesCache = { snap, mError, sizes: measure(snap) };
      }
      return merged(snap, currentSizesCache.sizes);
    };
    const getSizes = () => (cachedSizes ??= computeStateSizes());
    // Kept by snapshot, so costs that arrive later leave the problem list itself unchanged.
    const getProblems = (): readonly DocumentProblem[] => {
      let cached = problemsBySnapshot.get(snap);
      if (cached === undefined || cached.mError !== mError) {
        const problems = buildProblems(
          snap.scene,
          snap.motion,
          snap.motionChecksum,
          getSizes(),
          mError,
        );
        cached = { mError, problems };
        problemsBySnapshot.set(snap, cached);
      }
      return cached.problems;
    };
    return {
      scene: snap.scene,
      motion: snap.motion,
      committedMotion: committedSnapshot().motion,
      previousMotion: undoStack.at(-1)?.before.motion,
      undoDepth: undoStack.length,
      motionChecksum: snap.motionChecksum,
      revision: rev,
      title,
      saveState,
      canUndo,
      canRedo,
      get sizes(): DocumentSizes {
        return getSizes();
      },
      get problems(): readonly DocumentProblem[] {
        return getProblems();
      },
      pictureFiles: snap.pictureFiles,
      framesRecords: snap.framesRecords,
      pendingRebuilds: pendingRebuilds.map((p) => ({
        clipId: p.clipId,
        sheetId: p.sheetId,
        targetCount: p.targetCount,
        targetSize: p.targetSize,
      })),
    };
  };

  let cachedState = buildState();

  const publish = () => {
    cachedState = buildState();
    for (const listener of listeners) listener();
  };

  const collectKeepPictures = (): string[] => {
    const ids = new Set<string>();
    const scanSnapshot = (snap: Snapshot) => {
      for (const id of snap.scene.animation?.pictures ?? []) {
        if (isAnimaticaPictureId(id)) ids.add(id);
      }
      for (const v of snap.scene.variants) {
        if (isAnimaticaPictureId(v.id)) ids.add(v.id);
      }
    };
    const scanHistory = (entries: readonly HistoryEntry[]) => {
      for (const entry of entries) {
        scanSnapshot(entry.before);
        scanSnapshot(entry.after);
      }
    };
    scanSnapshot(committedSnapshot());
    scanSnapshot(current);
    scanHistory(undoStack);
    scanHistory(redoStack);
    for (const pending of pendingRebuilds) {
      scanHistory(pending.savedRedoStack);
    }
    return [...ids].sort();
  };

  /** Serializes every network/store write so undo, redo, save and picture ops never overlap. */
  const enqueueStore = <T>(work: () => Promise<T>): Promise<T> => {
    const result = storeQueue.then(work, work);
    storeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  /** Reconciles disk state toward the committed snapshot one atomic store write at a time. */
  const reconcileDiskToCurrent = async (
    writeSynced = true,
  ): Promise<boolean> => {
    for (;;) {
      const target = committedSnapshot();
      const keepPictures = collectKeepPictures();
      const diff = findDifferingPictureTarget(diskScene, target.scene);
      if (diff !== undefined) {
        const known = knownPictures.get(diff.desiredPictureId);
        const variant =
          known?.variant ??
          target.scene.variants.find((v) => v.id === diff.desiredPictureId);
        if (!variant) {
          saveFailure = {
            why: "refused",
            message: `Variant "${diff.desiredPictureId}" is missing from history.`,
          };
          return false;
        }
        const res = await store.replacePicture({
          revision: diskRevision,
          target: diff.target,
          expectedPictureId: diff.diskPictureId,
          restore: {
            variant: cloneVariant(variant),
            ...(known !== undefined ? { png: copyBytes(known.png) } : {}),
          },
          keepPictures,
          pageId,
        });
        if (!res.ok) {
          if (res.why === "refused" && res.revision !== undefined) {
            diskRevision = res.revision;
          }
          saveFailure = { why: res.why, message: res.message };
          return false;
        }
        diskRevision = res.revision;
        diskScene = cloneScene(res.scene);
        current = {
          ...current,
          pictureFiles: { ...res.pictureFiles },
          ...(res.framesRecords !== undefined
            ? { framesRecords: { ...res.framesRecords } }
            : {}),
        };
        if (activeGesture !== undefined) {
          activeGesture = {
            ...activeGesture,
            savedSizes: undefined,
            savedCurrent: {
              ...activeGesture.savedCurrent,
              pictureFiles: { ...res.pictureFiles },
              ...(res.framesRecords !== undefined
                ? { framesRecords: { ...res.framesRecords } }
                : {}),
            },
          };
        }
        continue;
      }

      if (
        (activeGesture !== undefined || !(writeSynced || writeSyncedOnSave)) &&
        isSyncedWithDisk()
      ) {
        return true;
      }

      const snapshotBeforeSave = target;
      saveRequested = false;
      writeSyncedOnSave = false;
      const targetMotion = cloneMotion(target.motion);
      const targetPictures = [...(target.scene.animation?.pictures ?? [])];
      const targetFitted = [...(target.scene.animation?.fitted ?? [])];
      const realChecksum =
        targetMotion !== undefined
          ? await computeMotionChecksum(targetMotion)
          : undefined;
      recordKnownChecksum(targetMotion, realChecksum);

      const res = await store.saveAnimations({
        revision: diskRevision,
        motion: targetMotion,
        pictures: targetPictures,
        fitted: targetFitted,
        keepPictures,
        pageId,
      });
      if (!res.ok) {
        if (res.why === "refused" && res.revision !== undefined) {
          diskRevision = res.revision;
        }
        saveFailure = { why: res.why, message: res.message };
        return false;
      }
      diskRevision = res.revision;
      diskScene = cloneScene(res.scene);
      diskMotion = cloneMotion(res.motion);
      recordKnownChecksum(res.motion, res.motionChecksum);
      diskMotionError = undefined;
      saveFailure = undefined;

      const syncSnapshotMetadata = (snap: Snapshot): Snapshot => {
        const unchanged = snap === snapshotBeforeSave;
        const stillMatchesSentMotion =
          JSON.stringify(snap.motion ?? null) ===
          JSON.stringify(targetMotion ?? null);
        const targetsMatchDisk =
          findDifferingPictureTarget(diskScene, snap.scene) === undefined;
        let syncedScene = snap.scene;
        if (targetsMatchDisk) {
          syncedScene = {
            ...syncedScene,
            variants: cloneScene(diskScene).variants,
          };
        }
        if (unchanged) {
          if (diskScene.animation !== undefined) {
            syncedScene = {
              ...syncedScene,
              animation: cloneScene(diskScene).animation,
            };
          } else {
            const withoutAnimation: BuiltScene = { ...syncedScene };
            delete withoutAnimation.animation;
            syncedScene = withoutAnimation;
          }
        } else if (
          stillMatchesSentMotion &&
          realChecksum !== undefined &&
          syncedScene.animation !== undefined
        ) {
          syncedScene = {
            ...syncedScene,
            animation: {
              ...syncedScene.animation,
              motion: realChecksum,
            },
          };
        }
        return {
          ...snap,
          scene: syncedScene,
          motionChecksum: stillMatchesSentMotion
            ? (res.motionChecksum ?? realChecksum)
            : snap.motionChecksum,
          pictureFiles: { ...res.pictureFiles },
          framesRecords:
            res.framesRecords !== undefined
              ? { ...res.framesRecords }
              : snap.framesRecords,
        };
      };

      const committedAfterSave = committedSnapshot();
      const unchangedDuringAwait = committedAfterSave === snapshotBeforeSave;
      current = syncSnapshotMetadata(current);
      if (activeGesture !== undefined) {
        activeGesture = {
          ...activeGesture,
          savedSizes: undefined,
          savedCurrent: syncSnapshotMetadata(activeGesture.savedCurrent),
        };
      }

      if (unchangedDuringAwait || isSyncedWithDisk()) {
        return true;
      }
      // Committed snapshot changed while saveAnimations was in flight -> loop and save again.
    }
  };

  const requestSave = (writeSynced: boolean): Promise<SaveState> => {
    saveRequested = true;
    writeSyncedOnSave ||= writeSynced;
    if (saveLoop) return saveLoop;

    const runLoop = async (): Promise<SaveState> => {
      inFlightCount += 1;
      publish();
      try {
        await enqueueStore(async () => {
          while (saveRequested) {
            saveRequested = false;
            const writeSynced = writeSyncedOnSave;
            writeSyncedOnSave = false;
            const ok = await reconcileDiskToCurrent(writeSynced);
            if (!ok) {
              // The failed save answered this request; a later change asks anew.
              writeSyncedOnSave = false;
              break;
            }
            if (!isSyncedWithDisk()) {
              saveRequested = true;
            }
          }
        });
      } catch (error) {
        saveFailure = { why: "error", message: errorMessage(error) };
      } finally {
        inFlightCount -= 1;
        saveLoop = undefined;
        publish();
      }
      return cachedState.saveState;
    };

    saveLoop = runLoop();
    return saveLoop;
  };

  const save = (): Promise<SaveState> => requestSave(true);

  const triggerAutoSave = () => {
    if (autoSave) {
      void requestSave(false);
    }
  };

  const subjectNameForCommand = (
    command: DocumentCommand,
  ): string | undefined => {
    if (command.kind !== "rename-clip") return undefined;
    const targetClip = current.motion?.clips.find(
      (c) => c.id === command.clipId,
    );
    if (!targetClip) return undefined;
    const subject = clipSubject(targetClip);
    if (subject.kind === "scene") return "The scene";
    if (subject.kind === "element") {
      return (
        current.scene.hierarchy.elements.find((e) => e.id === subject.id)
          ?.name ?? subject.id
      );
    }
    return (
      current.scene.symbols?.find((s) => s.id === subject.id)?.name ??
      subject.id
    );
  };

  const checkCommand = (command: DocumentCommand): CommandResult => {
    const subjectName = subjectNameForCommand(command);
    const outcome = applyCommand(current.motion, command, {
      collapseEmptyToUndefined: false,
      pictureFiles: current.pictureFiles,
      grid: current.scene.grid,
      committedMotion: committedSnapshot().motion,
      ...(subjectName !== undefined ? { subjectName } : {}),
    });
    if (!outcome.ok) return outcome;
    return { ok: true, changed: outcome.changed };
  };

  const beginGesture = (owner: string): boolean => {
    if (activeGesture !== undefined) {
      return activeGesture.owner === owner;
    }
    activeGesture = {
      owner,
      savedCurrent: cloneSnapshot(current),
      savedSizes:
        currentSizesCache !== undefined &&
        currentSizesCache.snap === current &&
        currentSizesCache.mError === diskMotionError
          ? currentSizesCache.sizes
          : undefined,
    };
    return true;
  };

  const cancelGesture = (owner?: string): void => {
    if (activeGesture === undefined) return;
    if (owner !== undefined && activeGesture.owner !== owner) return;
    const saved = activeGesture;
    activeGesture = undefined;
    current = hydrateSnapshotChecksum(cloneSnapshot(saved.savedCurrent));
    if (saved.savedSizes !== undefined) {
      currentSizesCache = {
        snap: current,
        mError: diskMotionError,
        sizes: saved.savedSizes,
      };
    }
    if (isSyncedWithDisk() && saveFailure?.why !== "changed-on-disk") {
      saveFailure = undefined;
    }
    publish();
    if (!isSyncedWithDisk() && saveFailure === undefined) {
      triggerAutoSave();
    }
    notifyGestureEnded();
  };

  const endGesture = (owner?: string): void => {
    if (activeGesture === undefined) return;
    if (owner !== undefined && activeGesture.owner !== owner) return;
    const saved = activeGesture;
    if (
      semanticSignature(current.scene, current.motion) ===
      semanticSignature(saved.savedCurrent.scene, saved.savedCurrent.motion)
    ) {
      cancelGesture(owner);
      return;
    }
    activeGesture = undefined;
    undoStack = [
      ...undoStack,
      {
        stepSeq: allocateStepSeq(),
        before: saved.savedCurrent,
        after: current,
      },
    ];
    redoStack = [];
    if (saveFailure?.why !== "changed-on-disk") {
      saveFailure = undefined;
    }
    publish();
    triggerAutoSave();
    notifyGestureEnded();
  };

  const run = (
    command: DocumentCommand,
    runOptions?: { readonly gesture?: string },
  ): CommandResult => {
    const gestureOwner = runOptions?.gesture;
    let startedImplicitly = false;
    if (gestureOwner !== undefined) {
      if (activeGesture !== undefined && activeGesture.owner !== gestureOwner) {
        return { ok: true, changed: false };
      }
      if (activeGesture === undefined) {
        beginGesture(gestureOwner);
        startedImplicitly = true;
      }
    } else if (activeGesture !== undefined) {
      cancelGesture();
    }

    const modifiesRigs =
      command.kind === "set-rig" ||
      command.kind === "remove-rig" ||
      (command.kind === "add-clip" && command.rig !== undefined);
    const subjectName = subjectNameForCommand(command);
    const outcome = applyCommand(current.motion, command, {
      collapseEmptyToUndefined: false,
      pictureFiles: current.pictureFiles,
      grid: current.scene.grid,
      committedMotion: committedSnapshot().motion,
      ...(subjectName !== undefined ? { subjectName } : {}),
    });
    if (!outcome.ok || !outcome.changed) {
      if (startedImplicitly) {
        activeGesture = undefined;
      }
      return outcome.ok ? { ok: true, changed: false } : outcome;
    }

    const nextMotion = shouldCollapseEmptyMotion(
      current.scene,
      current.motion,
      outcome.motion,
      modifiesRigs,
    )
      ? undefined
      : outcome.motion;

    const synced = syncSceneWithMotion(current.scene, nextMotion, {
      syncFitted: modifiesRigs,
      previousMotion: current.motion,
      ...(nextMotion !== undefined
        ? {
            checksum:
              gestureOwner !== undefined
                ? UNKNOWN_CHECKSUM
                : (checksumForMotion(nextMotion) ?? UNKNOWN_CHECKSUM),
          }
        : {}),
    });
    const nextSnapshot: Snapshot = {
      scene: synced.scene,
      motion: nextMotion,
      motionChecksum: synced.motionChecksum,
      pictureFiles: current.pictureFiles,
      framesRecords: current.framesRecords,
    };

    if (gestureOwner !== undefined) {
      current = nextSnapshot;
      if (saveFailure?.why !== "changed-on-disk") {
        saveFailure = undefined;
      }
      publish();
      return { ok: true, changed: true };
    }

    undoStack = [
      ...undoStack,
      { stepSeq: allocateStepSeq(), before: current, after: nextSnapshot },
    ];
    redoStack = [];
    current = nextSnapshot;
    prunePendingRebuildsForCurrent();
    if (saveFailure?.why !== "changed-on-disk") {
      saveFailure = undefined;
    }
    publish();
    triggerAutoSave();
    return { ok: true, changed: true };
  };

  const undo = (): boolean => {
    if (activeGesture !== undefined) {
      cancelGesture();
    }
    const newestPending = pendingRebuilds.reduce<
      InternalPendingRebuild | undefined
    >(
      (best, item) =>
        best === undefined || item.stepSeq > best.stepSeq ? item : best,
      undefined,
    );
    const lastHistory = undoStack.at(-1);
    if (
      newestPending !== undefined &&
      (lastHistory === undefined || newestPending.stepSeq > lastHistory.stepSeq)
    ) {
      pendingRebuilds = pendingRebuilds.filter(
        (p) => p.id !== newestPending.id,
      );
      publish();
      return true;
    }
    if (!lastHistory) return false;
    undoStack = undoStack.slice(0, -1);
    redoStack = [...redoStack, lastHistory];
    current = hydrateSnapshotChecksum(cloneSnapshot(lastHistory.before));
    prunePendingRebuildsForCurrent();
    if (saveFailure?.why !== "changed-on-disk") {
      saveFailure = undefined;
    }
    publish();
    triggerAutoSave();
    return true;
  };

  const redo = (): boolean => {
    if (activeGesture !== undefined) {
      cancelGesture();
    }
    const entry = redoStack.at(-1);
    if (!entry) return false;
    redoStack = redoStack.slice(0, -1);
    undoStack = [...undoStack, entry];
    current = hydrateSnapshotChecksum(cloneSnapshot(entry.after));
    prunePendingRebuildsForCurrent();
    if (saveFailure?.why !== "changed-on-disk") {
      saveFailure = undefined;
    }
    publish();
    triggerAutoSave();
    return true;
  };

  const addPictures = async (
    pictures: readonly NewPicture[],
  ): Promise<AddPicturesResult> => {
    if (activeGesture !== undefined) {
      cancelGesture();
    }
    inFlightCount += 1;
    publish();
    try {
      return await enqueueStore(async () => {
        if (!isSyncedWithDisk()) {
          const ok = await reconcileDiskToCurrent();
          if (!ok) {
            return {
              ok: false,
              why:
                saveFailure?.why === "changed-on-disk" ||
                saveFailure?.why === "picture-changed"
                  ? saveFailure.why
                  : "refused",
              message: saveFailure?.message ?? "Save failed.",
            };
          }
        }

        const result = await store.addPictures({
          revision: diskRevision,
          pictures,
          motion: diskMotion,
          fitted: diskScene.animation?.fitted ?? [],
          keepPictures: collectKeepPictures(),
          pageId,
        });
        if (!result.ok) {
          if (result.why === "refused" && result.revision !== undefined) {
            diskRevision = result.revision;
          }
          saveFailure = { why: result.why, message: result.message };
          return result;
        }

        diskRevision = result.revision;
        diskScene = cloneScene(result.scene);
        diskMotion = cloneMotion(result.motion);
        recordKnownChecksum(result.motion, result.motionChecksum);
        diskMotionError = undefined;
        saveFailure = undefined;

        // Cancel any active gesture first, then rebase newly added pictures onto committed state.
        const addedIds = result.added.map((a) => a.id);
        applyStoreResult((committed) => {
          const liveMotion: MotionDocument = committed.motion ?? {
            schemaVersion: 1,
            rigs: [],
            clips: [],
          };
          const prunedPictures = pruneAnimationPictures(
            committed.scene,
            committed.motion,
            liveMotion,
          );
          const mergedPictures = [...new Set([...prunedPictures, ...addedIds])];
          const liveChecksum =
            checksumForMotion(liveMotion) ?? UNKNOWN_CHECKSUM;
          const nextScene: BuiltScene = {
            ...committed.scene,
            animation: {
              motion: liveChecksum,
              pictures: mergedPictures,
              fitted: [...(committed.scene.animation?.fitted ?? [])],
            },
          };
          return {
            scene: nextScene,
            motion: cloneMotion(liveMotion),
            motionChecksum: liveChecksum,
            pictureFiles: { ...committed.pictureFiles, ...result.pictureFiles },
            framesRecords:
              result.framesRecords !== undefined
                ? { ...committed.framesRecords, ...result.framesRecords }
                : committed.framesRecords,
          };
        });

        // If edits occurred while addPictures was in flight, flush them so disk matches memory!
        if (!isSyncedWithDisk()) {
          await reconcileDiskToCurrent();
        }
        return result;
      });
    } catch (error) {
      const message = errorMessage(error);
      saveFailure = { why: "error", message };
      return { ok: false, why: "refused", message };
    } finally {
      inFlightCount -= 1;
      publish();
    }
  };

  const requestFramesRebuild = async (params: {
    readonly clipId: string;
    readonly count: number;
    readonly size: number;
    readonly makeSheet: (input: {
      readonly sheetId: string;
      readonly count: number;
      readonly size: number;
    }) => Promise<BuiltFramesSheetForApply>;
  }): Promise<
    { readonly ok: true } | { readonly ok: false; readonly message: string }
  > => {
    if (disposed) return { ok: true };
    const committed = committedSnapshot();
    const clip = committed.motion?.clips.find(
      (c) => c.id === params.clipId && c.kind === "frames",
    );
    if (!clip || clip.kind !== "frames") {
      return { ok: false, message: "That frames clip was not found." };
    }
    const record = committed.framesRecords[clip.sheet];
    if (!record) {
      return {
        ok: false,
        message:
          "This clip's original pictures are missing, so only Speed can be changed.",
      };
    }

    const existing = pendingRebuilds.find((p) => p.sheetId === clip.sheet);
    const baseCount = existing ? existing.baseCount : clip.count;
    const baseSize = existing ? existing.baseSize : record.size;
    const savedRedoStack = existing ? existing.savedRedoStack : redoStack;

    const applySheetToSnapshot = (
      snap: Snapshot,
      sourceSheetId: string,
      builtSheet: Extract<BuiltFramesSheetForApply, { readonly ok: true }>,
      resultPictureFiles: Readonly<Record<string, PictureFile>>,
      resultFramesRecords:
        Readonly<Record<string, FramesSheetRecord>> | undefined,
      fallbackChecksum: string | undefined,
    ): Snapshot => {
      const curClip = snap.motion?.clips.find(
        (c) => c.kind === "frames" && c.sheet === sourceSheetId,
      );
      let nextMotion: MotionDocument | undefined = snap.motion;
      if (curClip && curClip.kind === "frames") {
        const curTiming = framesTimingForCount(curClip, builtSheet.count);
        const applied = applyCommand(
          snap.motion,
          {
            kind: "update-frames-clip",
            clipId: curClip.id,
            sheet: builtSheet.sheetId,
            count: builtSheet.count,
            columns: builtSheet.columns,
            fps: curTiming.fps,
            length: curTiming.length,
          },
          {
            pictureFiles: {
              ...snap.pictureFiles,
              ...resultPictureFiles,
            },
          },
        );
        if (applied.ok) {
          nextMotion = applied.motion;
        }
      }
      const prunedPictures = pruneAnimationPictures(
        snap.scene,
        snap.motion,
        nextMotion,
      );
      const mergedPictures = [
        ...new Set([...prunedPictures, builtSheet.sheetId]),
      ];
      const nextChecksum =
        checksumForMotion(nextMotion) ?? fallbackChecksum ?? UNKNOWN_CHECKSUM;
      const nextScene: BuiltScene = {
        ...snap.scene,
        animation: {
          motion: nextChecksum,
          pictures: mergedPictures,
          fitted: [...(snap.scene.animation?.fitted ?? [])],
        },
      };
      return {
        scene: nextScene,
        motion: cloneMotion(nextMotion),
        motionChecksum: nextChecksum,
        pictureFiles: {
          ...snap.pictureFiles,
          ...resultPictureFiles,
        },
        framesRecords:
          resultFramesRecords !== undefined
            ? { ...snap.framesRecords, ...resultFramesRecords }
            : snap.framesRecords,
      };
    };

    // Back to the starting value: nothing to do, no step.
    if (params.count === baseCount && params.size === baseSize) {
      if (existing) {
        pendingRebuilds = pendingRebuilds.filter((p) => p.id !== existing.id);
        if (
          pendingRebuilds.length === 0 &&
          (undoStack.at(-1)?.stepSeq ?? 0) < existing.stepSeq
        ) {
          redoStack = [...savedRedoStack];
        }
        publish();
      }
      return { ok: true };
    }

    const entry: InternalPendingRebuild = {
      id: ++nextPendingRebuildId,
      stepSeq: allocateStepSeq(),
      clipId: params.clipId,
      sheetId: clip.sheet,
      baseCount,
      baseSize,
      targetCount: params.count,
      targetSize: params.size,
      savedRedoStack,
    };
    // Pending count/size belongs to the sheet, so a newer request on the same sheet
    // replaces the earlier one whichever clip or panel it came from.
    pendingRebuilds = [
      ...pendingRebuilds.filter((p) => p.sheetId !== clip.sheet),
      entry,
    ];
    redoStack = [];
    publish();

    const isStillWanted = (): boolean =>
      !disposed &&
      pendingRebuilds.some((p) => p.id === entry.id) &&
      committedSnapshot().motion?.clips.some(
        (c) => c.kind === "frames" && c.sheet === entry.sheetId,
      ) === true;

    let built: BuiltFramesSheetForApply;
    try {
      built = await params.makeSheet({
        sheetId: entry.sheetId,
        count: entry.targetCount,
        size: entry.targetSize,
      });
    } catch (error) {
      if (pendingRebuilds.some((p) => p.id === entry.id)) {
        pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);
        publish();
      }
      return { ok: false, message: errorMessage(error) };
    }

    if (!isStillWanted()) {
      return { ok: true };
    }
    if (!built.ok) {
      pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);
      publish();
      return { ok: false, message: built.message };
    }

    // Rule 3: wait while any gesture is active, never ending or cancelling it.
    await waitForNoActiveGesture();
    if (!isStillWanted()) {
      return { ok: true };
    }

    inFlightCount += 1;
    publish();
    try {
      return await enqueueStore(async () => {
        if (!isStillWanted()) {
          return { ok: true } as const;
        }
        await waitForNoActiveGesture();
        if (!isStillWanted()) {
          return { ok: true } as const;
        }
        if (!isSyncedWithDisk()) {
          const ok = await reconcileDiskToCurrent();
          if (!ok) {
            pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);
            return {
              ok: false,
              message: saveFailure?.message ?? "Save failed.",
            } as const;
          }
        }
        if (!isStillWanted()) {
          return { ok: true } as const;
        }
        const liveSnap = committedSnapshot();
        const liveClip = liveSnap.motion?.clips.find(
          (c) => c.kind === "frames" && c.sheet === entry.sheetId,
        );
        if (!liveClip || liveClip.kind !== "frames") {
          pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);
          return { ok: true } as const;
        }
        const timing = framesTimingForCount(liveClip, built.count);
        const cmdRes = applyCommand(
          diskMotion,
          {
            kind: "update-frames-clip",
            clipId: liveClip.id,
            sheet: built.sheetId,
            count: built.count,
            columns: built.columns,
            fps: timing.fps,
            length: timing.length,
          },
          {
            pictureFiles: {
              ...liveSnap.pictureFiles,
              [built.sheetId]: { file: "", bytes: 0 },
            },
          },
        );
        if (!cmdRes.ok) {
          pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);
          return { ok: false, message: cmdRes.message } as const;
        }

        const result = await store.addPictures({
          revision: diskRevision,
          pictures: [
            {
              subject: { kind: "scene" },
              png: built.png,
              deliveryFormat: "webp",
              framesRecord: built.framesRecord,
            },
          ],
          motion: cmdRes.motion,
          fitted: diskScene.animation?.fitted ?? [],
          keepPictures: collectKeepPictures(),
          pageId,
        });
        if (!result.ok) {
          if (result.why === "refused" && result.revision !== undefined) {
            diskRevision = result.revision;
          }
          saveFailure = { why: result.why, message: result.message };
          pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);
          return { ok: false, message: result.message } as const;
        }

        diskRevision = result.revision;
        diskScene = cloneScene(result.scene);
        diskMotion = cloneMotion(result.motion);
        recordKnownChecksum(result.motion, result.motionChecksum);
        diskMotionError = undefined;
        saveFailure = undefined;

        // If a gesture started while addPictures was in flight, wait for it to finish cleanly.
        await waitForNoActiveGesture();

        if (!isStillWanted()) {
          if (!isSyncedWithDisk()) {
            await reconcileDiskToCurrent();
          }
          return { ok: true } as const;
        }

        pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);

        // Rule 3: insert at entry.stepSeq and rebase any newer steps so issue order holds.
        const insertIdx = undoStack.findIndex((h) => h.stepSeq > entry.stepSeq);
        if (insertIdx === -1) {
          const beforeApply = current;
          const afterApply = applySheetToSnapshot(
            beforeApply,
            entry.sheetId,
            built,
            result.pictureFiles,
            result.framesRecords,
            result.motionChecksum,
          );
          current = afterApply;
          undoStack = [
            ...undoStack,
            { stepSeq: entry.stepSeq, before: beforeApply, after: afterApply },
          ];
        } else {
          const newerEntries = undoStack.slice(insertIdx);
          const baseSnap = newerEntries[0]?.before ?? current;
          const sheetAfterBase = applySheetToSnapshot(
            baseSnap,
            entry.sheetId,
            built,
            result.pictureFiles,
            result.framesRecords,
            result.motionChecksum,
          );
          const rebasedTail = newerEntries.map((h) => ({
            stepSeq: h.stepSeq,
            before: applySheetToSnapshot(
              h.before,
              entry.sheetId,
              built,
              result.pictureFiles,
              result.framesRecords,
              result.motionChecksum,
            ),
            after: applySheetToSnapshot(
              h.after,
              entry.sheetId,
              built,
              result.pictureFiles,
              result.framesRecords,
              result.motionChecksum,
            ),
          }));
          undoStack = [
            ...undoStack.slice(0, insertIdx),
            { stepSeq: entry.stepSeq, before: baseSnap, after: sheetAfterBase },
            ...rebasedTail,
          ];
          current =
            rebasedTail.at(-1)?.after ??
            applySheetToSnapshot(
              current,
              entry.sheetId,
              built,
              result.pictureFiles,
              result.framesRecords,
              result.motionChecksum,
            );
        }

        if (redoStack.length > 0) {
          redoStack = redoStack.map((h) => ({
            stepSeq: h.stepSeq,
            before: applySheetToSnapshot(
              h.before,
              entry.sheetId,
              built,
              result.pictureFiles,
              result.framesRecords,
              result.motionChecksum,
            ),
            after: applySheetToSnapshot(
              h.after,
              entry.sheetId,
              built,
              result.pictureFiles,
              result.framesRecords,
              result.motionChecksum,
            ),
          }));
        }

        if (!isSyncedWithDisk()) {
          await reconcileDiskToCurrent();
        }
        return { ok: true } as const;
      });
    } catch (error) {
      const message = errorMessage(error);
      saveFailure = { why: "error", message };
      pendingRebuilds = pendingRebuilds.filter((p) => p.id !== entry.id);
      return { ok: false, message };
    } finally {
      inFlightCount -= 1;
      publish();
    }
  };

  const commitExternalStoreWrite = async (
    work: (ctx: {
      readonly revision: string;
      readonly scene: BuiltScene;
      readonly motion: MotionDocument | undefined;
      readonly keepPictures: readonly string[];
      readonly pageId: string;
    }) => Promise<ExternalStoreWriteResult | StoreRefused>,
  ): Promise<ExternalStoreWriteResult | StoreRefused> => {
    if (activeGesture !== undefined) {
      cancelGesture();
    }
    inFlightCount += 1;
    publish();
    try {
      return await enqueueStore(async () => {
        if (!isSyncedWithDisk()) {
          const ok = await reconcileDiskToCurrent();
          if (!ok) {
            return {
              ok: false,
              why:
                saveFailure?.why === "changed-on-disk" ||
                saveFailure?.why === "picture-changed"
                  ? saveFailure.why
                  : "refused",
              message: saveFailure?.message ?? "Save failed.",
            };
          }
        }
        const result = await work({
          revision: diskRevision,
          scene: cloneScene(diskScene),
          motion: cloneMotion(diskMotion),
          keepPictures: collectKeepPictures(),
          pageId,
        });
        if (!result.ok) {
          if (result.why === "refused" && result.revision !== undefined) {
            diskRevision = result.revision;
          }
          saveFailure = { why: result.why, message: result.message };
          return result;
        }
        diskRevision = result.revision;
        diskScene = cloneScene(result.scene);
        diskMotion = cloneMotion(result.motion);
        recordKnownChecksum(result.motion, result.motionChecksum);
        diskMotionError = undefined;
        saveFailure = undefined;

        applyStoreResult((committed) => ({
          scene: cloneScene(result.scene),
          motion: cloneMotion(result.motion),
          motionChecksum: result.motionChecksum,
          pictureFiles: { ...result.pictureFiles },
          framesRecords:
            result.framesRecords !== undefined
              ? { ...result.framesRecords }
              : committed.framesRecords,
        }));

        if (!isSyncedWithDisk()) {
          await reconcileDiskToCurrent();
        }
        return result;
      });
    } catch (error) {
      const message = errorMessage(error);
      saveFailure = { why: "error", message };
      return { ok: false, why: "refused", message };
    } finally {
      inFlightCount -= 1;
      publish();
    }
  };

  const replacePicture = async (request: {
    readonly target: ReplaceTarget;
    readonly png: Uint8Array;
  }): Promise<ReplacePictureResult> => {
    if (activeGesture !== undefined) {
      cancelGesture();
    }
    inFlightCount += 1;
    publish();
    try {
      return await enqueueStore(async () => {
        if (!isSyncedWithDisk()) {
          const ok = await reconcileDiskToCurrent();
          if (!ok) {
            return {
              ok: false,
              why:
                saveFailure?.why === "changed-on-disk" ||
                saveFailure?.why === "picture-changed"
                  ? saveFailure.why
                  : "refused",
              message: saveFailure?.message ?? "Save failed.",
            };
          }
        }

        const expectedPictureId = currentTargetPictureId(
          diskScene,
          request.target,
        );
        if (expectedPictureId === undefined) {
          return {
            ok: false,
            why: "refused",
            message: `Target "${request.target.id}" has no picture to replace.`,
          };
        }
        const beforeVariant = diskScene.variants.find(
          (v) => v.id === expectedPictureId,
        );
        if (!beforeVariant) {
          return {
            ok: false,
            why: "refused",
            message: `Variant "${expectedPictureId}" is missing from the scene.`,
          };
        }

        let beforePng: Uint8Array | undefined;
        let readError: unknown;
        const cached = knownPictures.get(expectedPictureId);
        if (cached !== undefined) {
          beforePng = cached.png;
        } else {
          try {
            beforePng = copyBytes(await store.readPicture(expectedPictureId));
          } catch (error) {
            readError = error;
          }
        }
        const newPng = copyBytes(request.png);

        const result = await store.replacePicture({
          revision: diskRevision,
          target: request.target,
          expectedPictureId,
          png: newPng,
          keepPictures: [
            ...new Set([...collectKeepPictures(), expectedPictureId]),
          ],
          pageId,
        });
        if (!result.ok) {
          if (result.why === "refused" && result.revision !== undefined) {
            diskRevision = result.revision;
          }
          saveFailure = { why: result.why, message: result.message };
          return result;
        }

        if (beforePng === undefined) {
          throw readError instanceof Error
            ? readError
            : new Error(`Could not read picture "${expectedPictureId}".`);
        }
        knownPictures.set(expectedPictureId, {
          variant: cloneVariant(beforeVariant),
          png: beforePng,
        });

        knownPictures.set(result.pictureId, {
          variant: cloneVariant(result.variant),
          png: newPng,
        });

        diskRevision = result.revision;
        diskScene = cloneScene(result.scene);
        saveFailure = undefined;

        // Cancel any active gesture first, then rebase ONLY this target's picture swap onto committed state.
        applyStoreResult((committed) => {
          let rebasedScene = replaceTargetVariant(
            committed.scene,
            request.target,
            result.variant,
          );
          if (
            findDifferingPictureTarget(diskScene, rebasedScene) === undefined
          ) {
            rebasedScene = {
              ...rebasedScene,
              variants: cloneScene(diskScene).variants,
            };
          }
          return {
            scene: rebasedScene,
            motion: committed.motion,
            motionChecksum: committed.motionChecksum,
            pictureFiles: { ...committed.pictureFiles, ...result.pictureFiles },
            framesRecords:
              result.framesRecords !== undefined
                ? { ...result.framesRecords }
                : committed.framesRecords,
          };
        });

        // If edits occurred while replacePicture was in flight, flush them so disk matches memory!
        if (!isSyncedWithDisk()) {
          await reconcileDiskToCurrent();
        }
        return result;
      });
    } catch (error) {
      const message = errorMessage(error);
      saveFailure = { why: "error", message };
      return { ok: false, why: "refused", message };
    } finally {
      inFlightCount -= 1;
      publish();
    }
  };

  const reload = async (): Promise<SaveState> => {
    if (activeGesture !== undefined) {
      cancelGesture();
    }
    inFlightCount += 1;
    publish();
    try {
      await enqueueStore(async () => {
        const reopened = await store.open();
        current = {
          scene: cloneScene(reopened.scene),
          motion: cloneMotion(reopened.motion),
          motionChecksum: reopened.motionChecksum,
          pictureFiles: { ...reopened.pictureFiles },
          framesRecords: { ...(reopened.framesRecords ?? {}) },
        };
        diskScene = cloneScene(reopened.scene);
        diskMotion = cloneMotion(reopened.motion);
        diskRevision = reopened.revision;
        diskMotionError = reopened.motionError;
        clientSize = reopened.clientSize;
        recordKnownChecksum(reopened.motion, reopened.motionChecksum);
        saveFailure = undefined;
        undoStack = [];
        redoStack = [];
        pendingRebuilds = [];
        activeGesture = undefined;
        currentSizesCache = undefined;
        notifyGestureEnded();
      });
    } catch (error) {
      saveFailure = { why: "error", message: errorMessage(error) };
    } finally {
      inFlightCount -= 1;
      publish();
    }
    return cachedState.saveState;
  };

  const dispose = (): void => {
    disposed = true;
    calculator?.close();
    pendingRebuilds = [];
    notifyGestureEnded();
  };

  return {
    read: () => cachedState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    checkCommand,
    run,
    beginGesture,
    hasActiveGesture() {
      return activeGesture !== undefined;
    },
    activeGestureOwner() {
      return activeGesture?.owner;
    },
    endGesture,
    cancelGesture,
    undo,
    redo,
    save,
    addPictures,
    requestFramesRebuild,
    commitExternalStoreWrite,
    replacePicture,
    clipDifference(clip, extraPictureFiles) {
      return addedClipDifference(
        current.scene,
        current.motion,
        current.pictureFiles,
        clip,
        extraPictureFiles,
      );
    },
    sequencesUsingClip(clipId) {
      return sequencesUsingClip(current.motion, clipId);
    },
    reload,
    dispose,
    keepPictures: collectKeepPictures,
  };
}
