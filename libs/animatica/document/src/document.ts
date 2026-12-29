import {
  MotionDocument,
  problems as motionProblems,
  type CheckedMotion,
  type Clip,
  type MotionProblem,
} from "@slotbench/motion";
import { BuiltScene, VariantRef } from "@slotbench/scene";
import {
  applyCommand,
  type CommandResult,
  type DocumentCommand,
} from "./commands.js";
import { sha256Hex } from "./hash.js";
import {
  addedClipDifference,
  computeSizes,
  DEFAULT_BUDGET_BYTES,
  type ClipDifference,
  type DocumentSizes,
} from "./sizes.js";
import {
  currentTargetPictureId,
  isAnimaticaPictureId,
  type AddPicturesResult,
  type NewPicture,
  type OpenedScene,
  type PictureFile,
  type ReplacePictureResult,
  type ReplaceTarget,
  type SceneStore,
  type StoreRefusalReason,
} from "./store.js";

export type SaveState =
  | { readonly status: "saved" }
  | { readonly status: "saving" }
  | {
      readonly status: "not-saved";
      readonly why: "unsaved" | StoreRefusalReason | "error";
      readonly message: string;
    };

export interface DocumentState {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly revision: string;
  readonly title: string;
  readonly saveState: SaveState;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly sizes: DocumentSizes;
  readonly problems: readonly MotionProblem[];
}

export interface OpenDocumentOptions {
  readonly autoSave?: boolean;
  readonly budgetBytes?: number;
}

export interface AnimaticaDocument {
  read(): DocumentState;
  subscribe(listener: () => void): () => void;
  run(
    command: DocumentCommand,
    options?: { readonly gesture?: string },
  ): CommandResult;
  endGesture(): void;
  undo(): boolean;
  redo(): boolean;
  save(): Promise<SaveState>;
  addPictures(pictures: readonly NewPicture[]): Promise<AddPicturesResult>;
  replacePicture(request: {
    readonly target: ReplaceTarget;
    readonly png: Uint8Array;
  }): Promise<ReplacePictureResult>;
  clipDifference(
    clip: Clip,
    extraPictureFiles?: Readonly<Record<string, PictureFile>>,
  ): ClipDifference;
  reload(): Promise<SaveState>;
  keepPictures(): readonly string[];
}

interface Snapshot {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly pictureFiles: Readonly<Record<string, PictureFile>>;
}

interface PendingPictureTransition {
  readonly target: ReplaceTarget;
  readonly expectedPictureId: string;
  readonly restore: {
    readonly variant: VariantRef;
    readonly png: Uint8Array;
  };
  readonly targetPictureId: string;
}

interface PictureHistoryInfo {
  readonly target: ReplaceTarget;
  readonly beforeVariant: VariantRef;
  readonly beforePng: Uint8Array;
  readonly afterVariant: VariantRef;
  readonly afterPng: Uint8Array;
}

interface HistoryEntry {
  readonly before: Snapshot;
  readonly after: Snapshot;
  readonly gesture?: string;
  readonly picture?: PictureHistoryInfo;
}

function cloneScene(scene: BuiltScene): BuiltScene {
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
  };
}

function syncSceneWithMotion(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
): {
  readonly scene: BuiltScene;
  readonly motionChecksum: string | undefined;
} {
  if (!motion) {
    const rest: BuiltScene = { ...scene };
    delete rest.animation;
    return { scene: rest, motionChecksum: undefined };
  }
  const checksum = sha256Hex(JSON.stringify(MotionDocument.parse(motion)));
  const nextScene: BuiltScene = {
    ...scene,
    animation: {
      motion: checksum,
      pictures: [...(scene.animation?.pictures ?? [])],
      fitted: [...(scene.animation?.fitted ?? [])],
    },
  };
  return { scene: nextScene, motionChecksum: checksum };
}

function snapshotSignature(snapshot: Snapshot): string {
  return JSON.stringify([
    snapshot.scene,
    snapshot.motion ?? null,
    snapshot.motionChecksum ?? null,
  ]);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function buildProblems(
  scene: BuiltScene,
  motion: MotionDocument | undefined,
  checksum: string | undefined,
): readonly MotionProblem[] {
  const checked: CheckedMotion | undefined =
    motion !== undefined && checksum !== undefined
      ? { document: motion, checksum }
      : undefined;
  return motionProblems(scene, checked);
}

function copyBytes(bytes: Uint8Array): Uint8Array {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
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

  let current: Snapshot = {
    scene: cloneScene(initial.scene),
    motion: cloneMotion(initial.motion),
    motionChecksum: initial.motionChecksum,
    pictureFiles: { ...initial.pictureFiles },
  };
  let revision = initial.revision;
  const clientBytes = initial.clientBytes;
  const title = initial.title ?? initial.scene.sceneId;
  let savedSignature = snapshotSignature(current);
  let saveFailure:
    | {
        readonly why: StoreRefusalReason | "error";
        readonly message: string;
      }
    | undefined;
  let saving = false;
  let saveLoop: Promise<SaveState> | undefined;
  let saveRequested = false;

  let undoStack: HistoryEntry[] = [];
  let redoStack: HistoryEntry[] = [];
  let activeGesture: string | undefined;
  let pendingPictures: PendingPictureTransition[] = [];

  const listeners = new Set<() => void>();

  const computeSaveState = (): SaveState => {
    if (saving) return { status: "saving" };
    if (saveFailure !== undefined) {
      return {
        status: "not-saved",
        why: saveFailure.why,
        message: saveFailure.message,
      };
    }
    if (
      pendingPictures.length > 0 ||
      snapshotSignature(current) !== savedSignature
    ) {
      return {
        status: "not-saved",
        why: "unsaved",
        message: "Unsaved changes.",
      };
    }
    return { status: "saved" };
  };

  const buildState = (): DocumentState => {
    const snap = current;
    const rev = revision;
    const saveState = computeSaveState();
    const canUndo = undoStack.length > 0;
    const canRedo = redoStack.length > 0;
    let cachedSizes: DocumentSizes | undefined;
    let cachedProblems: readonly MotionProblem[] | undefined;
    return {
      scene: snap.scene,
      motion: snap.motion,
      motionChecksum: snap.motionChecksum,
      revision: rev,
      title,
      saveState,
      canUndo,
      canRedo,
      get sizes(): DocumentSizes {
        cachedSizes ??= computeSizes(
          snap.scene,
          snap.motion,
          snap.pictureFiles,
          {
            ...(clientBytes !== undefined ? { clientBytes } : {}),
            budgetBytes,
          },
        );
        return cachedSizes;
      },
      get problems(): readonly MotionProblem[] {
        cachedProblems ??= buildProblems(
          snap.scene,
          snap.motion,
          snap.motionChecksum,
        );
        return cachedProblems;
      },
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
    for (const entry of undoStack) {
      scanSnapshot(entry.before);
      scanSnapshot(entry.after);
      if (entry.picture) {
        if (isAnimaticaPictureId(entry.picture.beforeVariant.id)) {
          ids.add(entry.picture.beforeVariant.id);
        }
        if (isAnimaticaPictureId(entry.picture.afterVariant.id)) {
          ids.add(entry.picture.afterVariant.id);
        }
      }
    }
    for (const entry of redoStack) {
      scanSnapshot(entry.before);
      scanSnapshot(entry.after);
      if (entry.picture) {
        if (isAnimaticaPictureId(entry.picture.beforeVariant.id)) {
          ids.add(entry.picture.beforeVariant.id);
        }
        if (isAnimaticaPictureId(entry.picture.afterVariant.id)) {
          ids.add(entry.picture.afterVariant.id);
        }
      }
    }
    return [...ids].sort();
  };

  const enqueuePictureTransition = (transition: PendingPictureTransition) => {
    const last = pendingPictures.at(-1);
    if (
      last &&
      last.target.kind === transition.target.kind &&
      last.target.id === transition.target.id &&
      last.targetPictureId === transition.expectedPictureId &&
      last.expectedPictureId === transition.targetPictureId
    ) {
      // Exact inverse of an unsaved pending transition cancels it out.
      pendingPictures = pendingPictures.slice(0, -1);
      return;
    }
    pendingPictures = [...pendingPictures, transition];
  };

  const runSavePass = async (): Promise<boolean> => {
    const keepPictures = collectKeepPictures();

    // 1. Flush any pending picture undo/redo transitions first, in order.
    while (pendingPictures.length > 0) {
      const nextPic = pendingPictures[0];
      if (!nextPic) break;
      const result = await store.replacePicture({
        revision,
        target: nextPic.target,
        expectedPictureId: nextPic.expectedPictureId,
        restore: {
          variant: nextPic.restore.variant,
          png: nextPic.restore.png,
        },
        keepPictures,
      });
      if (!result.ok) {
        saveFailure = { why: result.why, message: result.message };
        return false;
      }
      revision = result.revision;
      pendingPictures = pendingPictures.slice(1);
      current = {
        ...current,
        pictureFiles: { ...result.pictureFiles },
      };
    }

    // 2. Save current motion/animation state if anything differs from savedSignature.
    const sent = current;
    const sentSignature = snapshotSignature(sent);
    const result = await store.saveAnimations({
      revision,
      motion: sent.motion,
      pictures: sent.scene.animation?.pictures ?? [],
      fitted: sent.scene.animation?.fitted ?? [],
      keepPictures,
    });
    if (!result.ok) {
      saveFailure = { why: result.why, message: result.message };
      return false;
    }
    revision = result.revision;
    savedSignature = sentSignature;
    saveFailure = undefined;
    // Update pictureFiles with latest delivery sizes from store without clobbering newer edits.
    current = {
      ...current,
      pictureFiles: { ...result.pictureFiles },
    };
    return true;
  };

  const save = (): Promise<SaveState> => {
    saveRequested = true;
    if (saveLoop) return saveLoop;

    const runLoop = async (): Promise<SaveState> => {
      saving = true;
      publish();
      try {
        while (saveRequested) {
          saveRequested = false;
          const ok = await runSavePass();
          if (!ok) break;
          // If local edits arrived while the save was running, send them in the next pass.
          if (
            pendingPictures.length > 0 ||
            snapshotSignature(current) !== savedSignature
          ) {
            saveRequested = true;
          }
        }
      } catch (error) {
        saveFailure = { why: "error", message: errorMessage(error) };
      } finally {
        saving = false;
        saveLoop = undefined;
        publish();
      }
      return cachedState.saveState;
    };

    saveLoop = runLoop();
    return saveLoop;
  };

  const triggerAutoSave = () => {
    if (autoSave) {
      void save();
    }
  };

  const run = (
    command: DocumentCommand,
    runOptions?: { readonly gesture?: string },
  ): CommandResult => {
    const hadNoAnimation =
      current.scene.animation === undefined ||
      (current.scene.animation.pictures.length === 0 &&
        current.scene.animation.fitted.length === 0);
    const outcome = applyCommand(current.motion, command, {
      collapseEmptyToUndefined: hadNoAnimation,
    });
    if (!outcome.ok) return outcome;
    if (!outcome.changed) return { ok: true, changed: false };

    const synced = syncSceneWithMotion(current.scene, outcome.motion);
    const nextSnapshot: Snapshot = {
      scene: synced.scene,
      motion: outcome.motion,
      motionChecksum: synced.motionChecksum,
      pictureFiles: current.pictureFiles,
    };

    const gesture = runOptions?.gesture;
    const top = undoStack.at(-1);
    if (
      gesture !== undefined &&
      gesture === activeGesture &&
      top !== undefined &&
      top.picture === undefined
    ) {
      undoStack = [
        ...undoStack.slice(0, -1),
        { before: top.before, after: nextSnapshot, gesture },
      ];
    } else {
      undoStack = [
        ...undoStack,
        {
          before: current,
          after: nextSnapshot,
          ...(gesture !== undefined ? { gesture } : {}),
        },
      ];
    }
    activeGesture = gesture;
    redoStack = [];
    current = nextSnapshot;
    if (saveFailure?.why !== "changed-on-disk") {
      saveFailure = undefined;
    }
    publish();
    triggerAutoSave();
    return { ok: true, changed: true };
  };

  const undo = (): boolean => {
    const entry = undoStack.at(-1);
    if (!entry) return false;
    activeGesture = undefined;
    undoStack = undoStack.slice(0, -1);
    redoStack = [...redoStack, entry];
    current = cloneSnapshot(entry.before);
    if (entry.picture) {
      enqueuePictureTransition({
        target: entry.picture.target,
        expectedPictureId: entry.picture.afterVariant.id,
        restore: {
          variant: entry.picture.beforeVariant,
          png: entry.picture.beforePng,
        },
        targetPictureId: entry.picture.beforeVariant.id,
      });
    }
    if (
      saveFailure?.why !== "changed-on-disk" &&
      snapshotSignature(current) === savedSignature &&
      pendingPictures.length === 0
    ) {
      saveFailure = undefined;
    } else if (saveFailure?.why !== "changed-on-disk") {
      saveFailure = undefined;
    }
    publish();
    triggerAutoSave();
    return true;
  };

  const redo = (): boolean => {
    const entry = redoStack.at(-1);
    if (!entry) return false;
    activeGesture = undefined;
    redoStack = redoStack.slice(0, -1);
    undoStack = [...undoStack, entry];
    current = cloneSnapshot(entry.after);
    if (entry.picture) {
      enqueuePictureTransition({
        target: entry.picture.target,
        expectedPictureId: entry.picture.beforeVariant.id,
        restore: {
          variant: entry.picture.afterVariant,
          png: entry.picture.afterPng,
        },
        targetPictureId: entry.picture.afterVariant.id,
      });
    }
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
    if (saveLoop) await saveLoop;
    if (
      pendingPictures.length > 0 ||
      snapshotSignature(current) !== savedSignature
    ) {
      const flushed = await save();
      if (flushed.status === "not-saved") {
        return {
          ok: false,
          why:
            flushed.why === "changed-on-disk" ||
            flushed.why === "picture-changed"
              ? flushed.why
              : "refused",
          message: flushed.message,
        };
      }
    }
    saving = true;
    publish();
    try {
      const result = await store.addPictures({
        revision,
        pictures,
        motion: current.motion,
        fitted: current.scene.animation?.fitted ?? [],
        keepPictures: collectKeepPictures(),
      });
      if (!result.ok) {
        saveFailure = { why: result.why, message: result.message };
        return result;
      }
      const before = current;
      const next: Snapshot = {
        scene: cloneScene(result.scene),
        motion: cloneMotion(result.motion),
        motionChecksum: result.motionChecksum,
        pictureFiles: { ...result.pictureFiles },
      };
      revision = result.revision;
      current = next;
      savedSignature = snapshotSignature(next);
      saveFailure = undefined;
      activeGesture = undefined;
      undoStack = [...undoStack, { before, after: next }];
      redoStack = [];
      return result;
    } catch (error) {
      const message = errorMessage(error);
      saveFailure = { why: "error", message };
      return { ok: false, why: "refused", message };
    } finally {
      saving = false;
      publish();
    }
  };

  const replacePicture = async (request: {
    readonly target: ReplaceTarget;
    readonly png: Uint8Array;
  }): Promise<ReplacePictureResult> => {
    if (saveLoop) await saveLoop;
    if (
      pendingPictures.length > 0 ||
      snapshotSignature(current) !== savedSignature
    ) {
      const flushed = await save();
      if (flushed.status === "not-saved") {
        return {
          ok: false,
          why:
            flushed.why === "changed-on-disk" ||
            flushed.why === "picture-changed"
              ? flushed.why
              : "refused",
          message: flushed.message,
        };
      }
    }
    const expectedPictureId = currentTargetPictureId(
      current.scene,
      request.target,
    );
    if (expectedPictureId === undefined) {
      return {
        ok: false,
        why: "refused",
        message: `Target "${request.target.id}" has no picture to replace.`,
      };
    }
    const beforeVariant = current.scene.variants.find(
      (v) => v.id === expectedPictureId,
    );
    if (!beforeVariant) {
      return {
        ok: false,
        why: "refused",
        message: `Variant "${expectedPictureId}" is missing from the scene.`,
      };
    }

    saving = true;
    publish();
    try {
      const beforePng = copyBytes(await store.readPicture(expectedPictureId));
      const newPng = copyBytes(request.png);
      const result = await store.replacePicture({
        revision,
        target: request.target,
        expectedPictureId,
        png: newPng,
        keepPictures: [
          ...new Set([...collectKeepPictures(), expectedPictureId]),
        ],
      });
      if (!result.ok) {
        saveFailure = { why: result.why, message: result.message };
        return result;
      }
      const before = current;
      const next: Snapshot = {
        scene: cloneScene(result.scene),
        motion: current.motion,
        motionChecksum: current.motionChecksum,
        pictureFiles: { ...result.pictureFiles },
      };
      revision = result.revision;
      current = next;
      savedSignature = snapshotSignature(next);
      saveFailure = undefined;
      activeGesture = undefined;
      undoStack = [
        ...undoStack,
        {
          before,
          after: next,
          picture: {
            target: request.target,
            beforeVariant: cloneVariant(beforeVariant),
            beforePng,
            afterVariant: cloneVariant(result.variant),
            afterPng: newPng,
          },
        },
      ];
      redoStack = [];
      return result;
    } catch (error) {
      const message = errorMessage(error);
      saveFailure = { why: "error", message };
      return { ok: false, why: "refused", message };
    } finally {
      saving = false;
      publish();
    }
  };

  const reload = async (): Promise<SaveState> => {
    if (saveLoop) await saveLoop;
    saving = true;
    publish();
    try {
      const reopened = await store.open();
      current = {
        scene: cloneScene(reopened.scene),
        motion: cloneMotion(reopened.motion),
        motionChecksum: reopened.motionChecksum,
        pictureFiles: { ...reopened.pictureFiles },
      };
      revision = reopened.revision;
      savedSignature = snapshotSignature(current);
      saveFailure = undefined;
      undoStack = [];
      redoStack = [];
      pendingPictures = [];
      activeGesture = undefined;
    } catch (error) {
      saveFailure = { why: "error", message: errorMessage(error) };
    } finally {
      saving = false;
      publish();
    }
    return cachedState.saveState;
  };

  return {
    read: () => cachedState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    run,
    endGesture() {
      activeGesture = undefined;
    },
    undo,
    redo,
    save,
    addPictures,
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
    reload,
    keepPictures: collectKeepPictures,
  };
}
