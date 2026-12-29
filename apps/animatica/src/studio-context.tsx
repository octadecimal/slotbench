import {
  freeSequenceClipId,
  freeSequenceName,
  momentPlan,
  openDocument,
  SEQUENCE_DEFAULT_LENGTH_MS,
  type AnimaticaDocument,
  type CommandResult,
  type DocumentCommand,
  type DocumentState,
  type MomentPlan,
  type MomentPlayRow,
  type PreviewMoment,
  type SceneStore,
  type SequenceUsage,
} from "@slotbench/animatica-document";
import type { MotionDocument, Sequence } from "@slotbench/motion";
import { showToast, dismissToast } from "@slotbench/ui/toast";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type {
  LivePictureController,
  LivePictureStats,
  LivePictureStatus,
  PictureLoadError,
  SoloTarget,
} from "./live-picture.ts";
import { OpeningScreen, type OpeningErrorKind } from "./opening-screen.tsx";
import {
  analyzeScene,
  sameSelection,
  selectionKey,
  type LayoutName,
  type SceneAnalysis,
  type SceneItem,
  type SelectionTarget,
} from "./scene-model.ts";
import { sceneStore } from "./storage.ts";

export interface AnimaticaHarness {
  readonly getRenderCount: () => number;
  readonly getLiveStats: () => LivePictureStats | undefined;
  readonly resetLiveStats: () => void;
  readonly seek: (timeMs: number) => void;
  readonly seekSequence: (timeMs: number) => void;
  readonly getSequenceTimeMs: () => number | null;
  readonly runCommand: (command: DocumentCommand) => boolean;
  readonly reopenCount: () => number;
  readonly reopen: () => Promise<void>;
}

declare global {
  interface Window {
    __animatica?: AnimaticaHarness;
  }
}

export interface ClipReturnTarget {
  readonly sequenceId: string;
  readonly sequenceName: string;
  readonly blockId: string;
  readonly timeMs: number;
  readonly returnSelection: SelectionTarget;
}

export interface StudioContextValue {
  readonly sceneGeneration: number;
  readonly docState: DocumentState;
  readonly analysis: SceneAnalysis;
  readonly layout: LayoutName;
  readonly setLayout: (layout: LayoutName) => void;
  readonly selection: SelectionTarget | null;
  readonly selectedItem: SceneItem | undefined;
  readonly select: (target: SelectionTarget | null) => void;
  readonly solo: boolean;
  readonly canSolo: boolean;
  readonly soloTarget: SoloTarget;
  readonly setSolo: (next: boolean) => void;
  readonly activeClipId: string | null;
  readonly playOrToggleClip: (clipId: string) => void;
  readonly reportActiveClipChange: (clipId: string | null) => void;
  readonly checkCommand: (command: DocumentCommand) => CommandResult;
  readonly runCommand: (command: DocumentCommand) => CommandResult;
  readonly beginGesture: (owner: string) => boolean;
  readonly hasActiveGesture: () => boolean;
  readonly runGestureCommand: (
    command: DocumentCommand,
    gesture: string,
  ) => CommandResult;
  readonly endGesture: (owner?: string) => void;
  readonly cancelGesture: (owner?: string) => void;
  readonly openSequenceId: string | null;
  readonly openSequence: Sequence | undefined;
  readonly selectedBlockId: string | null;
  readonly renamingNewSequence: boolean;
  readonly clearRenamingNewSequence: () => void;
  readonly openSequenceView: (
    clipId: string,
    options?: {
      readonly rename?: boolean;
      readonly blockId?: string | null;
      readonly timeMs?: number;
    },
  ) => void;
  readonly closeSequenceView: () => void;
  readonly selectBlock: (blockId: string | null) => void;
  readonly createNewSequence: () => void;
  readonly openBlockOwnClip: (block: Sequence["blocks"][number]) => void;
  readonly clipReturnTarget: ClipReturnTarget | null;
  readonly returnFromClipToSequence: () => void;
  readonly activeMoment: PreviewMoment | null;
  readonly momentSeq: number;
  readonly momentDone: boolean;
  readonly currentMomentPlan: MomentPlan | null;
  readonly startMoment: (moment: PreviewMoment) => void;
  readonly stopMoment: () => void;
  readonly createBigWinSequence: () => void;
  readonly openMomentClip: (row: MomentPlayRow) => void;
  readonly registerMomentHighlightListener: (
    listener: ((timeMs: number, done: boolean) => void) | null,
  ) => void;
  readonly reportMomentProgress: (timeMs: number, done: boolean) => void;
  readonly reportMomentDone: () => void;
  readonly seekSequence: (timeMs: number) => void;
  readonly getSequenceTimeMs: () => number | null;
  readonly sequenceTimeMsRef: React.RefObject<number>;
  readonly retrySave: () => Promise<void>;
  readonly lastSaveError: string | null;
  readonly isSaving: boolean;
  readonly removeClipWithToast: (
    clipId: string,
    clipName: string,
  ) => CommandResult;
  readonly sequencesUsingClip: (clipId: string) => readonly SequenceUsage[];
  readonly undo: () => boolean;
  readonly redo: () => boolean;
  readonly showMarks: boolean;
  readonly toggleMarks: () => void;
  readonly playing: boolean;
  readonly canPlay: boolean;
  readonly drawError: string | null;
  readonly pictureErrors: readonly PictureLoadError[];
  readonly togglePlaying: () => void;
  readonly thumbnailUrl: (pictureId: string) => string | undefined;
  readonly loadPicture: (pictureId: string) => Promise<Uint8Array>;
  readonly registerLivePicture: (
    controller: LivePictureController | null,
  ) => void;
  readonly reportLiveStatus: (status: LivePictureStatus) => void;
  readonly closeRailOnSelect: () => void;
  readonly scrollToDownload: () => void;
  readonly downloadSectionRef: React.RefObject<HTMLElement | null>;
}

const StudioContext = createContext<StudioContextValue | null>(null);

export function useStudio(): StudioContextValue | null {
  return useContext(StudioContext);
}

function classifyOpenError(error: unknown): OpeningErrorKind {
  if (error instanceof TypeError) return "no-scene";
  if (
    error instanceof Error &&
    error.message === "The studio's server did not answer."
  ) {
    return "no-scene";
  }
  return "unreadable";
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

function isPhoneViewport(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 760px)").matches
  );
}

function freeBigWinSequenceName(motion: MotionDocument | undefined): string {
  const used = new Set(
    (motion?.clips ?? [])
      .filter((clip) => clip.kind !== "movement")
      .map((clip) => clip.name.trim().toLowerCase()),
  );
  if (!used.has("big win")) return "big win";
  let n = 2;
  while (used.has(`big win ${n.toString()}`)) {
    n += 1;
  }
  return `big win ${n.toString()}`;
}

type OpenPhase =
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly error: OpeningErrorKind }
  | {
      readonly kind: "ready";
      readonly document: AnimaticaDocument;
      readonly state: DocumentState;
      readonly generation: number;
    };

export function StudioProvider({
  store = sceneStore,
  onSelectItem,
  children,
}: {
  readonly store?: SceneStore;
  readonly onSelectItem?: () => void;
  readonly children: ReactNode;
}) {
  const [phase, setPhase] = useState<OpenPhase>({ kind: "loading" });
  const [layout, setLayoutState] = useState<LayoutName>("landscape");
  const [selection, setSelection] = useState<SelectionTarget | null>(null);
  const [solo, setSoloState] = useState(false);
  const [activeClipId, setActiveClipId] = useState<string | null>(null);
  const [openSequenceId, setOpenSequenceId] = useState<string | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [renamingNewSequence, setRenamingNewSequence] = useState(false);
  const [clipReturnTarget, setClipReturnTarget] =
    useState<ClipReturnTarget | null>(null);
  const [activeMoment, setActiveMoment] = useState<PreviewMoment | null>(null);
  const [momentSeq, setMomentSeq] = useState(0);
  const [momentDone, setMomentDone] = useState(false);
  const activeMomentRef = useRef<PreviewMoment | null>(null);
  activeMomentRef.current = activeMoment;
  const momentHighlightListenerRef = useRef<
    ((timeMs: number, done: boolean) => void) | null
  >(null);
  const [showMarks, setShowMarks] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [liveStatus, setLiveStatus] = useState<LivePictureStatus>({
    pictureErrors: [],
    canPlay: false,
    drawError: null,
  });
  const [lastSaveError, setLastSaveError] = useState<string | null>(null);
  const [thumbUrls, setThumbUrls] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );

  const renderCountRef = useRef(0);
  renderCountRef.current += 1;

  const liveRef = useRef<LivePictureController | null>(null);
  const liveCanPlayRef = useRef(false);
  const activeClipIdRef = useRef<string | null>(null);
  const analysisRef = useRef<SceneAnalysis | null>(null);
  const docRef = useRef<AnimaticaDocument | null>(null);
  const generationRef = useRef(0);
  const pictureBytesRef = useRef<Map<string, Promise<Uint8Array>>>(new Map());
  const activeThumbUrlsRef = useRef<string[]>([]);
  const removalToastIdRef = useRef<number | null>(null);
  const suppressToastDismissRef = useRef(false);
  const downloadSectionRef = useRef<HTMLElement | null>(null);
  const sequenceTimeMsRef = useRef(0);

  const revokeThumbUrls = useCallback(() => {
    for (const url of activeThumbUrlsRef.current.splice(0)) {
      URL.revokeObjectURL(url);
    }
  }, []);

  const loadPicture = useCallback(
    (pictureId: string): Promise<Uint8Array> => {
      const existing = pictureBytesRef.current.get(pictureId);
      if (existing) return existing;
      const pending = store.readPicture(pictureId).catch((err: unknown) => {
        pictureBytesRef.current.delete(pictureId);
        throw err;
      });
      pictureBytesRef.current.set(pictureId, pending);
      return pending;
    },
    [store],
  );

  const openFromStore = useCallback(async () => {
    const nextGen = generationRef.current + 1;
    generationRef.current = nextGen;
    pictureBytesRef.current.clear();
    revokeThumbUrls();
    setThumbUrls(new Map());
    setPhase({ kind: "loading" });
    try {
      const opened = await openDocument(store, { autoSave: true });
      if (generationRef.current !== nextGen) return;
      docRef.current = opened;
      const state = opened.read();
      const initialLayout: LayoutName =
        isPhoneViewport() && state.scene.layouts.portrait !== undefined
          ? "portrait"
          : "landscape";
      const initialAnalysis = analyzeScene(state, initialLayout);
      setLayoutState(initialLayout);
      setSelection(null);
      setSoloState(false);
      setActiveClipId(null);
      setOpenSequenceId(null);
      setSelectedBlockId(null);
      setRenamingNewSequence(false);
      setClipReturnTarget(null);
      setActiveMoment(null);
      setMomentDone(false);
      sequenceTimeMsRef.current = 0;
      setShowMarks(true);
      setLastSaveError(null);
      setLiveStatus({
        pictureErrors: [],
        canPlay: initialAnalysis.hasAnyPlayableIdle,
        drawError: null,
      });
      setPlaying(initialAnalysis.hasAnyPlayableIdle && !prefersReducedMotion());
      setPhase({
        kind: "ready",
        document: opened,
        state,
        generation: nextGen,
      });
    } catch (error) {
      if (generationRef.current !== nextGen) return;
      docRef.current = null;
      setPhase({ kind: "error", error: classifyOpenError(error) });
    }
  }, [revokeThumbUrls, store]);

  useEffect(() => {
    void openFromStore();
    return () => {
      generationRef.current += 1;
      revokeThumbUrls();
    };
  }, [openFromStore, revokeThumbUrls]);

  // Subscribe to document edits so changes flow to React and to live-picture via update().
  const activeDoc = phase.kind === "ready" ? phase.document : null;
  const lastContentSigRef = useRef<string>("");
  useEffect(() => {
    if (!activeDoc) return;
    const contentSigOf = (s: DocumentState) =>
      JSON.stringify([
        s.scene.animation?.pictures ?? [],
        s.scene.variants.map((v) => v.id),
        s.motion ?? null,
      ]);
    lastContentSigRef.current = contentSigOf(activeDoc.read());
    return activeDoc.subscribe(() => {
      const nextState = activeDoc.read();
      const nextSig = contentSigOf(nextState);
      const contentChanged = nextSig !== lastContentSigRef.current;
      lastContentSigRef.current = nextSig;
      if (
        contentChanged &&
        !suppressToastDismissRef.current &&
        removalToastIdRef.current !== null
      ) {
        dismissToast(removalToastIdRef.current);
        removalToastIdRef.current = null;
      }
      if (
        nextState.saveState.status === "not-saved" &&
        nextState.saveState.why !== "unsaved"
      ) {
        setLastSaveError(nextState.saveState.message);
      } else if (nextState.saveState.status === "saved") {
        setLastSaveError(null);
      }
      setPhase((prev) =>
        prev.kind === "ready" && prev.document === activeDoc
          ? { ...prev, state: nextState }
          : prev,
      );
    });
  }, [activeDoc]);

  const docState = phase.kind === "ready" ? phase.state : null;

  const analysis = useMemo(
    () => (docState ? analyzeScene(docState, layout) : null),
    [docState, layout],
  );
  analysisRef.current = analysis;
  activeClipIdRef.current = activeClipId;

  const openSequenceIdRef = useRef(openSequenceId);
  openSequenceIdRef.current = openSequenceId;
  const playingRef = useRef(playing);
  playingRef.current = playing;

  // Sync motion document updates to live-picture without recreating the canvas or redrawing on pure layout switches.
  const prevGenerationRef = useRef<number>(-1);
  const prevMotionSigRef = useRef<string>("");
  const currentGeneration = phase.kind === "ready" ? phase.generation : -1;
  useEffect(() => {
    if (!docState || !analysis) return;
    const motionSig = [
      docState.motionChecksum ?? "",
      JSON.stringify(docState.motion ?? null),
      [...analysis.playableClipIds].sort().join(","),
      [...analysis.playableIdleClipIds].sort().join(","),
    ].join("|");
    if (
      prevGenerationRef.current === currentGeneration &&
      prevMotionSigRef.current !== motionSig &&
      liveRef.current
    ) {
      liveRef.current.update(
        docState.motion,
        analysis.playableClipIds,
        analysis.playableIdleClipIds,
      );
      const seqId = openSequenceIdRef.current;
      if (seqId !== null && liveRef.current.getSequenceTimeMs() === null) {
        if (
          liveRef.current.mountSequence(
            seqId,
            sequenceTimeMsRef.current,
            playingRef.current,
          )
        ) {
          setActiveClipId(seqId);
        }
      }
    }
    prevGenerationRef.current = currentGeneration;
    prevMotionSigRef.current = motionSig;
  }, [analysis, currentGeneration, docState]);

  // Load thumbnail blob URLs for items in the rail and frames clip sheets.
  const thumbIdsKey = useMemo(() => {
    if (!analysis) return "";
    const ids = new Set<string>();
    for (const item of analysis.items) {
      if (item.thumbnailId) ids.add(item.thumbnailId);
    }
    for (const clip of docState?.motion?.clips ?? []) {
      if (clip.kind === "frames") ids.add(clip.sheet);
    }
    return [...ids].sort().join(",");
  }, [analysis, docState?.motion?.clips]);

  useEffect(() => {
    if (!thumbIdsKey) return;
    const ids = thumbIdsKey.split(",");
    let cancelled = false;
    void Promise.all(
      ids.map(async (id): Promise<[string, string] | undefined> => {
        try {
          const bytes = await loadPicture(id);
          if (cancelled) return undefined;
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          const url = URL.createObjectURL(
            new Blob([copy], { type: "image/png" }),
          );
          return [id, url];
        } catch {
          return undefined;
        }
      }),
    ).then((entries) => {
      if (cancelled) {
        for (const entry of entries) {
          if (entry) URL.revokeObjectURL(entry[1]);
        }
        return;
      }
      revokeThumbUrls();
      const map = new Map<string, string>();
      for (const entry of entries) {
        if (!entry) continue;
        map.set(entry[0], entry[1]);
        activeThumbUrlsRef.current.push(entry[1]);
      }
      setThumbUrls(map);
    });
    return () => {
      cancelled = true;
    };
  }, [loadPicture, revokeThumbUrls, thumbIdsKey]);

  const leaveSequenceView = useCallback(() => {
    docRef.current?.cancelGesture();
    setOpenSequenceId(null);
    setSelectedBlockId(null);
    setRenamingNewSequence(false);
    sequenceTimeMsRef.current = 0;
    activeClipIdRef.current = null;
    liveRef.current?.stopClip();
    setActiveClipId(null);
  }, []);

  const select = useCallback(
    (next: SelectionTarget | null) => {
      setActiveMoment(null);
      setMomentDone(false);
      const wasInSequence = openSequenceIdRef.current !== null;
      if (wasInSequence) {
        leaveSequenceView();
      }
      setClipReturnTarget(null);
      setSelection((prev) => {
        if (sameSelection(prev, next)) return prev;
        if (!wasInSequence) {
          activeClipIdRef.current = null;
          liveRef.current?.stopClip();
          setActiveClipId(null);
        }
        return next;
      });
      if (next === null) setSoloState(false);
      if (next !== null) onSelectItem?.();
    },
    [leaveSequenceView, onSelectItem],
  );

  const openSequence = useMemo(() => {
    if (!openSequenceId || !docState?.motion) return undefined;
    const found = docState.motion.clips.find(
      (c) => c.id === openSequenceId && c.kind === "sequence",
    );
    return found?.kind === "sequence" ? found : undefined;
  }, [docState?.motion, openSequenceId]);

  // Undo/Redo fallback: if the open sequence or selected block disappears, step one level up.
  useEffect(() => {
    if (openSequenceId === null) return;
    if (!openSequence) {
      leaveSequenceView();
      return;
    }
    if (
      selectedBlockId !== null &&
      !openSequence.blocks.some((b) => b.id === selectedBlockId)
    ) {
      setSelectedBlockId(null);
    }
  }, [leaveSequenceView, openSequence, openSequenceId, selectedBlockId]);

  // Clear "Back to <sequence>" if Undo removes that sequence.
  useEffect(() => {
    if (!clipReturnTarget) return;
    const stillExists =
      docState?.motion?.clips.some(
        (c) => c.id === clipReturnTarget.sequenceId && c.kind === "sequence",
      ) ?? false;
    if (!stillExists) {
      setClipReturnTarget(null);
    }
  }, [clipReturnTarget, docState?.motion?.clips]);

  const openSequenceView = useCallback(
    (
      clipId: string,
      options?: {
        readonly rename?: boolean;
        readonly blockId?: string | null;
        readonly timeMs?: number;
      },
    ) => {
      docRef.current?.cancelGesture();
      setClipReturnTarget(null);
      setSoloState(false);
      setSelection({ kind: "scene" });
      setOpenSequenceId(clipId);
      setSelectedBlockId(options?.blockId ?? null);
      setRenamingNewSequence(options?.rename ?? false);
      const startTime = options?.timeMs ?? 0;
      sequenceTimeMsRef.current = startTime;
      setActiveClipId(clipId);
      if (liveRef.current) {
        const started = liveRef.current.mountSequence(clipId, startTime, true);
        if (started) {
          setPlaying(true);
        }
      }
      onSelectItem?.();
    },
    [onSelectItem],
  );

  const closeSequenceView = useCallback(() => {
    leaveSequenceView();
    setSelection({ kind: "scene" });
  }, [leaveSequenceView]);

  const clearRenamingNewSequence = useCallback(() => {
    setRenamingNewSequence(false);
  }, []);

  const selectBlock = useCallback((blockId: string | null) => {
    setSelectedBlockId(blockId);
  }, []);

  const createNewSequence = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    const currentMotion = doc.read().motion;
    const clipId = freeSequenceClipId(currentMotion);
    const name = freeSequenceName(currentMotion);
    const res = doc.run({
      kind: "create-sequence",
      clipId,
      name,
      length: SEQUENCE_DEFAULT_LENGTH_MS,
    });
    if (res.ok) {
      openSequenceView(clipId, { rename: true, blockId: null, timeMs: 0 });
    }
  }, [openSequenceView]);

  const openBlockOwnClip = useCallback(
    (block: Sequence["blocks"][number]) => {
      const seq = openSequence;
      if (!seq) return;
      const targetClip = docState?.motion?.clips.find(
        (c) => c.id === block.clipId,
      );
      if (!targetClip) return;
      const currentTime =
        liveRef.current?.getSequenceTimeMs() ?? sequenceTimeMsRef.current;
      const clampedTime = Math.max(0, Math.min(seq.length, currentTime));
      const nextTarget: SelectionTarget =
        targetClip.kind === "movement" ? targetClip.target : { kind: "scene" };
      docRef.current?.cancelGesture();
      setOpenSequenceId(null);
      setSelectedBlockId(null);
      setRenamingNewSequence(false);
      setClipReturnTarget({
        sequenceId: seq.id,
        sequenceName: seq.name,
        blockId: block.id,
        timeMs: clampedTime,
        returnSelection: nextTarget,
      });
      setSelection(nextTarget);
      if (liveRef.current) {
        const started = liveRef.current.playClip(targetClip.id);
        setActiveClipId(started ? targetClip.id : null);
        if (started) setPlaying(true);
      } else {
        setActiveClipId(targetClip.id);
        setPlaying(true);
      }
      onSelectItem?.();
    },
    [docState?.motion?.clips, onSelectItem, openSequence],
  );

  const returnFromClipToSequence = useCallback(() => {
    if (!clipReturnTarget) return;
    const target = clipReturnTarget;
    setClipReturnTarget(null);
    openSequenceView(target.sequenceId, {
      blockId: target.blockId,
      timeMs: target.timeMs,
    });
  }, [clipReturnTarget, openSequenceView]);

  const currentMomentPlan = useMemo(() => {
    if (!activeMoment || !docState || !analysis) return null;
    return momentPlan(
      docState.scene,
      docState.motion,
      analysis.layout,
      activeMoment,
      { playableClipIds: analysis.playableClipIds },
    );
  }, [activeMoment, analysis, docState]);

  const startMoment = useCallback((moment: PreviewMoment) => {
    setActiveMoment(moment);
    setMomentSeq((s) => s + 1);
    setMomentDone(false);
    setPlaying(true);
    liveRef.current?.setPlaying(true);
  }, []);

  const stopMoment = useCallback(() => {
    setActiveMoment(null);
    setMomentDone(false);
  }, []);

  const createBigWinSequence = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    setActiveMoment(null);
    setMomentDone(false);
    const currentMotion = doc.read().motion;
    const clipId = freeSequenceClipId(currentMotion);
    const name = freeBigWinSequenceName(currentMotion);
    const res = doc.run({
      kind: "create-sequence",
      clipId,
      name,
      length: SEQUENCE_DEFAULT_LENGTH_MS,
    });
    if (res.ok) {
      openSequenceView(clipId, { rename: true, blockId: null, timeMs: 0 });
    }
  }, [openSequenceView]);

  const openMomentClip = useCallback(
    (row: MomentPlayRow) => {
      setActiveMoment(null);
      setMomentDone(false);
      liveRef.current?.setMoment(null);
      if (row.clip.kind === "sequence") {
        openSequenceView(row.clip.id);
        return;
      }
      select(row.target);
      activeClipIdRef.current = row.clip.id;
      setActiveClipId(row.clip.id);
      setPlaying(true);
      if (liveRef.current) {
        const started = liveRef.current.playClip(row.clip.id);
        if (!started) {
          activeClipIdRef.current = null;
          setActiveClipId(null);
        }
      }
    },
    [openSequenceView, select],
  );

  const registerMomentHighlightListener = useCallback(
    (listener: ((timeMs: number, done: boolean) => void) | null) => {
      momentHighlightListenerRef.current = listener;
    },
    [],
  );

  const reportMomentProgress = useCallback((timeMs: number, done: boolean) => {
    momentHighlightListenerRef.current?.(timeMs, done);
  }, []);

  const reportMomentDone = useCallback(() => {
    if (openSequenceIdRef.current !== null || activeClipIdRef.current !== null) {
      setActiveMoment(null);
      setMomentDone(false);
    } else {
      setMomentDone(true);
    }
  }, []);

  // Capture-phase Escape and window blur cancel any active gesture first, closing nothing else.
  useEffect(() => {
    const onCaptureEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (docRef.current?.hasActiveGesture()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        docRef.current.cancelGesture();
      }
    };
    const onWindowBlur = () => {
      if (docRef.current?.hasActiveGesture()) {
        docRef.current.cancelGesture();
      }
    };
    window.addEventListener("keydown", onCaptureEscape, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onCaptureEscape, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);

  // Escape clears selection globally (outside inputs and open dialogs) via the single select(null) path.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="alertdialog"], [role="dialog"]')) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (clipReturnTarget !== null) {
        returnFromClipToSequence();
        return;
      }
      if (openSequenceId !== null) {
        closeSequenceView();
        return;
      }
      if (activeMomentRef.current !== null && selection === null) {
        stopMoment();
        return;
      }
      select(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    clipReturnTarget,
    closeSequenceView,
    openSequenceId,
    returnFromClipToSequence,
    select,
    selection,
    stopMoment,
  ]);

  const setLayout = useCallback((next: LayoutName) => {
    docRef.current?.cancelGesture();
    setLayoutState(next);
  }, []);

  const selectedItem = useMemo(
    () =>
      selection && analysis
        ? analysis.itemByKey(selectionKey(selection))
        : undefined,
    [analysis, selection],
  );

  const canSolo = Boolean(
    selectedItem &&
    selectedItem.target.kind !== "scene" &&
    selectedItem.inLayout,
  );

  const soloTarget: SoloTarget =
    solo &&
    selectedItem &&
    selectedItem.target.kind !== "scene" &&
    selectedItem.inLayout
      ? selectedItem.target
      : null;

  useEffect(() => {
    if (solo && !canSolo) {
      setSoloState(false);
    }
  }, [solo, canSolo]);

  useEffect(() => {
    liveRef.current?.setSoloTarget(soloTarget);
  }, [soloTarget]);

  const setSolo = useCallback(
    (next: boolean) => {
      if (next && !canSolo) return;
      setSoloState(next);
    },
    [canSolo],
  );

  const playOrToggleClip = useCallback(
    (clipId: string) => {
      const clip = docState?.motion?.clips.find((c) => c.id === clipId);
      const isRepeating =
        clip !== undefined &&
        ((clip.kind === "movement" && clip.loop !== undefined) ||
          (clip.kind === "frames" && clip.repeat) ||
          (clip.kind === "effect" && clip.length === null));
      if (activeClipId === clipId && playing && isRepeating) {
        activeClipIdRef.current = null;
        liveRef.current?.stopClip();
        setActiveClipId(null);
        return;
      }
      if (!liveRef.current) {
        activeClipIdRef.current = clipId;
        setActiveClipId(clipId);
        setPlaying(true);
        return;
      }
      const started = liveRef.current.playClip(clipId);
      if (started) {
        activeClipIdRef.current = clipId;
        setActiveClipId(clipId);
        setPlaying(true);
      } else if (activeClipId === clipId) {
        activeClipIdRef.current = null;
        setActiveClipId(null);
      }
    },
    [activeClipId, docState?.motion?.clips, playing],
  );

  const reportActiveClipChange = useCallback(
    (clipId: string | null) => {
      activeClipIdRef.current = clipId;
      setActiveClipId(clipId);
      if (
        clipId === null &&
        analysis &&
        !analysis.hasAnyPlayableIdle &&
        !liveCanPlayRef.current
      ) {
        setPlaying(false);
      }
    },
    [analysis],
  );

  const checkCommand = useCallback(
    (command: DocumentCommand): CommandResult => {
      const doc = docRef.current;
      if (!doc) return { ok: false, message: "No scene is open." };
      return doc.checkCommand(command);
    },
    [],
  );

  const runCommand = useCallback((command: DocumentCommand): CommandResult => {
    const doc = docRef.current;
    if (!doc) return { ok: false, message: "No scene is open." };
    return doc.run(command);
  }, []);

  const beginGesture = useCallback((owner: string): boolean => {
    return docRef.current?.beginGesture(owner) ?? false;
  }, []);

  const hasActiveGesture = useCallback((): boolean => {
    return docRef.current?.hasActiveGesture() ?? false;
  }, []);

  const runGestureCommand = useCallback(
    (command: DocumentCommand, gesture: string): CommandResult => {
      const doc = docRef.current;
      if (!doc) return { ok: false, message: "No scene is open." };
      return doc.run(command, { gesture });
    },
    [],
  );

  const endGesture = useCallback((owner?: string) => {
    docRef.current?.endGesture(owner);
  }, []);

  const cancelGesture = useCallback((owner?: string) => {
    docRef.current?.cancelGesture(owner);
  }, []);

  const seekSequence = useCallback((timeMs: number) => {
    sequenceTimeMsRef.current = timeMs;
    liveRef.current?.seekSequence(timeMs);
  }, []);

  const getSequenceTimeMs = useCallback((): number | null => {
    return liveRef.current?.getSequenceTimeMs() ?? null;
  }, []);

  const retrySave = useCallback(async (): Promise<void> => {
    const doc = docRef.current;
    if (!doc) return;
    await doc.save();
  }, []);

  const undo = useCallback((): boolean => {
    const doc = docRef.current;
    if (!doc) return false;
    return doc.undo();
  }, []);

  const redo = useCallback((): boolean => {
    const doc = docRef.current;
    if (!doc) return false;
    return doc.redo();
  }, []);

  const removeClipWithToast = useCallback(
    (clipId: string, clipName: string): CommandResult => {
      const doc = docRef.current;
      if (!doc) return { ok: false, message: "No scene is open." };
      suppressToastDismissRef.current = true;
      let result: CommandResult;
      try {
        result = doc.run({ kind: "remove-clip", clipId });
      } finally {
        suppressToastDismissRef.current = false;
      }
      if (result.ok && result.changed) {
        const toastId = showToast({
          message: `Removed ${clipName}`,
          status: "passed",
          action: {
            label: "Undo",
            onClick: () => {
              if (removalToastIdRef.current === toastId) {
                removalToastIdRef.current = null;
                doc.undo();
              }
            },
          },
        });
        removalToastIdRef.current = toastId;
      }
      return result;
    },
    [],
  );

  const sequencesUsingClip = useCallback(
    (clipId: string): readonly SequenceUsage[] => {
      const doc = docRef.current;
      return doc ? doc.sequencesUsingClip(clipId) : [];
    },
    [],
  );

  const scrollToDownload = useCallback(() => {
    select(null);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const el = downloadSectionRef.current;
        if (!el) return;
        const measureStickyBottom = () => {
          let bottom = 0;
          for (const node of [
            document.querySelector(".scene-toolbar"),
            document.querySelector(".stage"),
            document.querySelector(".moments-bar"),
          ]) {
            if (
              node instanceof HTMLElement &&
              getComputedStyle(node).position === "sticky"
            ) {
              bottom = Math.max(bottom, node.getBoundingClientRect().bottom);
            }
          }
          return bottom;
        };
        const alignToSticky = () => {
          const stickyBottom = measureStickyBottom();
          if (stickyBottom <= 0) return false;
          const delta = el.getBoundingClientRect().top - stickyBottom;
          if (Math.abs(delta) > 1) {
            window.scrollBy({ top: delta, behavior: "auto" });
          }
          return true;
        };
        if (alignToSticky()) {
          // A second pass accounts for the non-sticky top bar scrolling out of view.
          alignToSticky();
        } else {
          el.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      });
    });
  }, [select]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const isTextControl =
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        (target instanceof HTMLElement && target.isContentEditable) ||
        (target instanceof HTMLInputElement &&
          target.type !== "range" &&
          target.type !== "checkbox" &&
          target.type !== "radio" &&
          target.type !== "button");
      if (isTextControl) {
        return;
      }
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const key = event.key.toLowerCase();
        if (key === "z" && !event.shiftKey) {
          if (undo()) event.preventDefault();
        } else if ((key === "z" && event.shiftKey) || key === "y") {
          if (redo()) event.preventDefault();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [redo, undo]);

  const toggleMarks = useCallback(() => {
    setShowMarks((prev) => !prev);
  }, []);

  const togglePlaying = useCallback(() => {
    if (
      activeMomentRef.current &&
      activeMomentRef.current !== "idle" &&
      momentDone
    ) {
      startMoment(activeMomentRef.current);
      return;
    }
    setPlaying((prev) => {
      const next = !prev;
      liveRef.current?.setPlaying(next);
      return next;
    });
  }, [momentDone, startMoment]);

  const registerLivePicture = useCallback(
    (controller: LivePictureController | null) => {
      liveRef.current = controller;
    },
    [],
  );

  const reportLiveStatus = useCallback((next: LivePictureStatus) => {
    liveCanPlayRef.current = next.canPlay;
    if (
      !next.canPlay &&
      next.drawError === null &&
      activeClipIdRef.current === null &&
      analysisRef.current &&
      !analysisRef.current.hasAnyPlayableIdle
    ) {
      setPlaying(false);
    }
    setLiveStatus((prev) => {
      if (
        prev.canPlay === next.canPlay &&
        prev.drawError === next.drawError &&
        prev.pictureErrors.length === next.pictureErrors.length &&
        prev.pictureErrors.every(
          (err, i) => err.pictureId === next.pictureErrors[i]?.pictureId,
        )
      ) {
        return prev;
      }
      return next;
    });
  }, []);

  const thumbnailUrl = useCallback(
    (pictureId: string) => thumbUrls.get(pictureId),
    [thumbUrls],
  );

  // Expose read-only + controlled test harness for E2E verification without mutating product behavior.
  useEffect(() => {
    if (typeof window === "undefined") return;
    window.__animatica = {
      getRenderCount: () => renderCountRef.current,
      getLiveStats: () => liveRef.current?.getStats(),
      resetLiveStats: () => {
        liveRef.current?.resetStats();
      },
      seek: (timeMs) => {
        liveRef.current?.seek(timeMs);
      },
      seekSequence: (timeMs) => {
        sequenceTimeMsRef.current = timeMs;
        liveRef.current?.seekSequence(timeMs);
      },
      getSequenceTimeMs: () => liveRef.current?.getSequenceTimeMs() ?? null,
      runCommand: (command) => {
        const doc = docRef.current;
        if (!doc) return false;
        const result = doc.run(command);
        return result.ok && result.changed;
      },
      reopenCount: () => generationRef.current,
      reopen: () => openFromStore(),
    };
    return () => {
      delete window.__animatica;
    };
  }, [openFromStore]);

  const value = useMemo<StudioContextValue | null>(() => {
    if (!docState || !analysis) return null;
    const canPlay =
      liveStatus.drawError === null &&
      (liveStatus.canPlay ||
        activeClipId !== null ||
        (activeMoment !== null && activeMoment !== "idle"));
    return {
      sceneGeneration: currentGeneration,
      docState,
      analysis,
      layout: analysis.layout,
      setLayout,
      selection,
      selectedItem,
      select,
      solo,
      canSolo,
      soloTarget,
      setSolo,
      activeClipId,
      playOrToggleClip,
      reportActiveClipChange,
      checkCommand,
      runCommand,
      beginGesture,
      hasActiveGesture,
      runGestureCommand,
      endGesture,
      cancelGesture,
      openSequenceId,
      openSequence,
      selectedBlockId,
      renamingNewSequence,
      clearRenamingNewSequence,
      openSequenceView,
      closeSequenceView,
      selectBlock,
      createNewSequence,
      openBlockOwnClip,
      clipReturnTarget,
      returnFromClipToSequence,
      activeMoment,
      momentSeq,
      momentDone,
      currentMomentPlan,
      startMoment,
      stopMoment,
      createBigWinSequence,
      openMomentClip,
      registerMomentHighlightListener,
      reportMomentProgress,
      reportMomentDone,
      seekSequence,
      getSequenceTimeMs,
      sequenceTimeMsRef,
      retrySave,
      lastSaveError,
      isSaving: docState.saveState.status === "saving",
      removeClipWithToast,
      sequencesUsingClip,
      undo,
      redo,
      showMarks,
      toggleMarks,
      playing,
      canPlay,
      drawError: liveStatus.drawError,
      pictureErrors: liveStatus.pictureErrors,
      togglePlaying,
      thumbnailUrl,
      loadPicture,
      registerLivePicture,
      reportLiveStatus,
      closeRailOnSelect: () => {
        onSelectItem?.();
      },
      scrollToDownload,
      downloadSectionRef,
    };
  }, [
    activeClipId,
    activeMoment,
    momentSeq,
    analysis,
    beginGesture,
    canSolo,
    checkCommand,
    clipReturnTarget,
    clearRenamingNewSequence,
    closeSequenceView,
    createBigWinSequence,
    createNewSequence,
    currentGeneration,
    currentMomentPlan,
    docState,
    endGesture,
    cancelGesture,
    getSequenceTimeMs,
    hasActiveGesture,
    lastSaveError,
    liveStatus,
    loadPicture,
    momentDone,
    onSelectItem,
    openBlockOwnClip,
    openMomentClip,
    openSequence,
    openSequenceId,
    openSequenceView,
    playOrToggleClip,
    playing,
    redo,
    registerLivePicture,
    registerMomentHighlightListener,
    removeClipWithToast,
    renamingNewSequence,
    reportActiveClipChange,
    reportLiveStatus,
    reportMomentDone,
    reportMomentProgress,
    retrySave,
    returnFromClipToSequence,
    runCommand,
    startMoment,
    stopMoment,
    runGestureCommand,
    scrollToDownload,
    seekSequence,
    select,
    selectBlock,
    selectedBlockId,
    selectedItem,
    selection,
    sequencesUsingClip,
    setLayout,
    setSolo,
    showMarks,
    solo,
    soloTarget,
    thumbnailUrl,
    toggleMarks,
    togglePlaying,
    undo,
  ]);

  if (phase.kind === "error") {
    return (
      <OpeningScreen
        kind={phase.error}
        onRetry={() => {
          void openFromStore();
        }}
      />
    );
  }

  return (
    <StudioContext.Provider value={value}>{children}</StudioContext.Provider>
  );
}
