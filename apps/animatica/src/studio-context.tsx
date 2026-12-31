import {
  effectsUsingSheet,
  freeSequenceClipId,
  freeSequenceName,
  momentPlan,
  openDocument,
  readSceneArtStyle,
  SEQUENCE_DEFAULT_LENGTH_MS,
  type AnimaticaDocument,
  type CommandResult,
  type DocumentCommand,
  type DocumentState,
  type FramesKind,
  type MomentPlan,
  type MomentPlayRow,
  type PreviewMoment,
  type SceneStore,
  type SequenceUsage,
} from "@slotbench/animatica-document";
import {
  clipSubject,
  type Clip,
  type LiveEffect,
  type MotionDocument,
  type Place,
  type ReelPosition,
  type Sequence,
} from "@slotbench/motion";
import { showToast, dismissToast } from "@slotbench/ui/toast";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  effectiveSavedProgressMs,
  type CandidateFramesPreview,
  type LivePictureController,
  type LivePictureStats,
  type LivePictureStatus,
  type PictureLoadError,
  type SoloTarget,
} from "./live-picture.ts";
import { OpeningScreen, type OpeningErrorKind } from "./opening-screen.tsx";
import { cancelActivePageGesture } from "./views/scene/use-slider-gesture.ts";
import {
  analyzeScene,
  sameSelection,
  selectionKey,
  type LayoutName,
  type SceneAnalysis,
  type SceneItem,
  type SelectionTarget,
} from "./scene-model.ts";
import {
  buildFramesSheet,
  keepPictureMakerVersion,
  loadExamplePosition,
  OFFERED_FRAMES_KINDS,
  readStoredExamplePosition,
  readStoredSceneArtStyle,
  removeExamplePosition,
  saveExamplePosition,
  saveStoredSceneArtStyle,
  sceneStore,
} from "./storage.ts";
import { formatKb, formatMb } from "./views/scene/format-sizes.ts";
import { createSizeCosts } from "./size-costs.ts";
import { getMotionTraceBuildCount } from "./views/scene/movement-trace.ts";

export interface AnimaticaHarness {
  readonly getRenderCount: () => number;
  readonly getLiveStats: () => LivePictureStats | undefined;
  readonly resetLiveStats: () => void;
  readonly seek: (timeMs: number) => void;
  readonly pickPlaceAt: (
    sceneX: number,
    sceneY: number,
    mode: "place" | "example",
  ) => Place | null;
  readonly seekSequence: (timeMs: number) => void;
  readonly getSequenceTimeMs: () => number | null;
  readonly getMovementTimeMs: () => number | null;
  readonly getMotionTraceBuildCount: () => number;
  readonly getDocumentJson: () => string | null;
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

export interface MakeFramesTarget {
  readonly kind: FramesKind;
  readonly forEffectId?: string;
  readonly forEffectName?: string;
}

export type RebuildFramesResult =
  { readonly ok: true } | { readonly ok: false; readonly message: string };

export type KeepCandidateResult =
  | {
      readonly ok: true;
      readonly clipId: string;
      readonly sheetId: string;
    }
  | { readonly ok: false; readonly message: string };

export interface StudioContextValue {
  readonly sceneGeneration: number;
  readonly docState: DocumentState;
  readonly analysis: SceneAnalysis;
  readonly layout: LayoutName;
  readonly setLayout: (layout: LayoutName) => void;
  readonly selection: SelectionTarget | null;
  readonly selectedItem: SceneItem | undefined;
  readonly select: (
    target: SelectionTarget | null,
    options?: { readonly playClipId?: string; readonly focusHeading?: boolean },
  ) => void;
  readonly solo: boolean;
  readonly canSolo: boolean;
  readonly soloTarget: SoloTarget;
  readonly setSolo: (next: boolean) => void;
  readonly activeClipId: string | null;
  readonly openEffectId: string | null;
  readonly openEffect: (clipId: string) => void;
  readonly closeEffect: () => void;
  readonly openMovementId: string | null;
  readonly openMovement: (clipId: string) => void;
  readonly closeMovement: () => void;
  readonly getMovementTimeMs: () => number | null;
  readonly openFramesId: string | null;
  readonly openFrames: (clipId: string) => void;
  readonly closeFrames: () => void;
  readonly consumePendingReturnFocus: () =>
    | { readonly kind: "clip"; readonly clipId: string }
    | { readonly kind: "new" }
    | null;
  readonly getFramesFrameIndex: () => number | null;
  readonly makeFramesTarget: MakeFramesTarget | null;
  readonly openMakeFrames: (
    kind: FramesKind,
    options?: {
      readonly forEffectId?: string;
      readonly forEffectName?: string;
    },
  ) => void;
  readonly closeMakeFrames: () => void;
  readonly hasCandidatePreview: boolean;
  readonly setCandidatePreview: (
    preview: CandidateFramesPreview | null,
  ) => void;
  readonly rebuildFrames: (
    clipId: string,
    params: {
      readonly count: number;
      readonly size: number;
      readonly fps?: number;
    },
  ) => Promise<RebuildFramesResult>;
  readonly keepCandidateVersion: (params: {
    readonly runId: string;
    readonly index: number;
    readonly clipName?: string;
    readonly style?: string;
  }) => Promise<KeepCandidateResult>;
  readonly sceneArtStyle: string | undefined;
  readonly saveSceneArtStyle: (style: string) => void;
  readonly effectsUsingFramesClip: (clipId: string) => readonly LiveEffect[];
  readonly pickingMode: "place" | "example" | null;
  readonly setPickingMode: (mode: "place" | "example" | null) => void;
  readonly examplePositionFor: (clipId: string) => ReelPosition;
  readonly setExamplePositionFor: (
    clipId: string,
    position: ReelPosition,
  ) => void;
  readonly playOrToggleClip: (clipId: string) => void;
  readonly reportActiveClipChange: (clipId: string | null) => void;
  readonly checkCommand: (command: DocumentCommand) => CommandResult;
  readonly runCommand: (command: DocumentCommand) => CommandResult;
  readonly beginGesture: (owner: string) => boolean;
  readonly hasActiveGesture: () => boolean;
  readonly activeGestureOwner: () => string | undefined;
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
  readonly reportSoloTimeSave: (clipId: string, progressMs: number) => void;
  readonly seekSequence: (timeMs: number) => void;
  readonly getSequenceTimeMs: () => number | null;
  readonly getClipTimeMs: () => number;
  readonly recordLiveClipTime: (clipId: string, timeMs: number) => void;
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
  readonly pickPlaceAt: (
    sceneX: number,
    sceneY: number,
    mode: "place" | "example",
  ) => Place | null;
  readonly reportLiveStatus: (status: LivePictureStatus) => void;
  readonly reportParticleCount: (count: number) => void;
  readonly subscribeParticleCount: (
    listener: (count: number) => void,
  ) => () => void;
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

type DesiredPlayback =
  | { readonly kind: "moment"; readonly moment: PreviewMoment }
  | { readonly kind: "sequence"; readonly clipId: string }
  | { readonly kind: "clip"; readonly clipId: string; readonly loop: boolean }
  | { readonly kind: "hidden" }
  | { readonly kind: "idle" };

function canShowClipInLayout(
  analysis: SceneAnalysis,
  clip: Clip,
  clips?: readonly Clip[],
): boolean {
  const subject = clipSubject(clip);
  const key = subject.kind === "scene" ? "scene" : selectionKey(subject);
  const clipStatus = analysis
    .itemByKey(key)
    ?.clips.find((c) => c.clip.id === clip.id);
  if (clipStatus?.playable && analysis.playableClipIds.has(clip.id)) {
    return !clipStatus.stillInLayout;
  }
  // A sequence with a faulty or cyclic block still plays its remaining valid blocks.
  if (clip.kind === "sequence" && clips) {
    return clip.blocks.some((block) => {
      const child = clips.find((c) => c.id === block.clipId);
      return (
        child !== undefined &&
        child.kind !== "sequence" &&
        canShowClipInLayout(analysis, child)
      );
    });
  }
  return false;
}

/** Single decision for what the stage should play right now given moment, open view, list clip, and layout. */
function computeDesiredPlayback(input: {
  readonly activeMoment: PreviewMoment | null;
  readonly openSequenceId: string | null;
  readonly openEffectId: string | null;
  readonly openMovementId: string | null;
  readonly openFramesId: string | null;
  readonly makeFramesTarget: MakeFramesTarget | null;
  readonly activeClipId: string | null;
  readonly docState: DocumentState | null;
  readonly analysis: SceneAnalysis | null;
}): DesiredPlayback {
  if (input.activeMoment !== null) {
    return { kind: "moment", moment: input.activeMoment };
  }
  if (!input.docState || !input.analysis) {
    return { kind: "idle" };
  }
  if (input.makeFramesTarget !== null) {
    return { kind: "idle" };
  }
  const clips = input.docState.motion?.clips;
  if (input.openSequenceId !== null) {
    const seq = clips?.find(
      (c) => c.id === input.openSequenceId && c.kind === "sequence",
    );
    return seq ? { kind: "sequence", clipId: seq.id } : { kind: "idle" };
  }
  if (input.openEffectId !== null) {
    const fx = clips?.find(
      (c) => c.id === input.openEffectId && c.kind === "effect",
    );
    if (!fx) return { kind: "idle" };
    return canShowClipInLayout(input.analysis, fx)
      ? { kind: "clip", clipId: fx.id, loop: true }
      : { kind: "hidden" };
  }
  if (input.openMovementId !== null) {
    const mov = clips?.find(
      (c) => c.id === input.openMovementId && c.kind === "movement",
    );
    if (!mov) return { kind: "idle" };
    return canShowClipInLayout(input.analysis, mov)
      ? { kind: "clip", clipId: mov.id, loop: true }
      : { kind: "hidden" };
  }
  if (input.openFramesId !== null) {
    const fr = clips?.find(
      (c) => c.id === input.openFramesId && c.kind === "frames",
    );
    if (!fr) return { kind: "idle" };
    return canShowClipInLayout(input.analysis, fr)
      ? { kind: "clip", clipId: fr.id, loop: true }
      : { kind: "hidden" };
  }
  if (input.activeClipId !== null) {
    const clip = clips?.find((c) => c.id === input.activeClipId);
    if (clip && canShowClipInLayout(input.analysis, clip)) {
      return { kind: "clip", clipId: clip.id, loop: false };
    }
  }
  return { kind: "idle" };
}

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
  const [openEffectId, setOpenEffectId] = useState<string | null>(null);
  const [openMovementId, setOpenMovementId] = useState<string | null>(null);
  const [openFramesId, setOpenFramesId] = useState<string | null>(null);
  const [makeFramesTarget, setMakeFramesTarget] =
    useState<MakeFramesTarget | null>(null);
  const [hasCandidatePreview, setHasCandidatePreview] = useState(false);
  const [storedArtStyle, setStoredArtStyle] = useState<string | undefined>(
    undefined,
  );
  const [pickingMode, setPickingMode] = useState<"place" | "example" | null>(
    null,
  );
  const [examplePositions, setExamplePositions] = useState<
    Readonly<Record<string, ReelPosition>>
  >({});
  const [liveVersion, setLiveVersion] = useState(0);
  const [openSequenceId, setOpenSequenceId] = useState<string | null>(null);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [renamingNewSequence, setRenamingNewSequence] = useState(false);
  const [clipReturnTarget, setClipReturnTarget] =
    useState<ClipReturnTarget | null>(null);
  const [activeMoment, setActiveMoment] = useState<PreviewMoment | null>(null);
  const [momentDone, setMomentDone] = useState(false);
  const activeMomentRef = useRef<PreviewMoment | null>(null);
  activeMomentRef.current = activeMoment;
  const momentHighlightListenerRef = useRef<
    ((timeMs: number, done: boolean) => void) | null
  >(null);
  const [showMarks, setShowMarks] = useState(true);
  const [playing, setPlaying] = useState(false);
  // Single playback record of where the current clip is and whether playback runs, mounted or not.
  const playbackRecordRef = useRef<{
    clipId: string | null;
    timeMs: number;
    playing: boolean;
  }>({ clipId: null, timeMs: 0, playing: false });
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
  const particleListenersRef = useRef<Set<(count: number) => void>>(new Set());
  const lastParticleCountRef = useRef(0);
  const openEffectIdRef = useRef<string | null>(null);
  openEffectIdRef.current = openEffectId;
  const openMovementIdRef = useRef<string | null>(null);
  openMovementIdRef.current = openMovementId;
  const openFramesIdRef = useRef<string | null>(null);
  openFramesIdRef.current = openFramesId;
  const pendingReturnFocusRef = useRef<
    | { readonly kind: "clip"; readonly clipId: string }
    | { readonly kind: "new" }
    | null
  >(null);
  const consumePendingReturnFocus = useCallback(() => {
    const val = pendingReturnFocusRef.current;
    pendingReturnFocusRef.current = null;
    return val;
  }, []);
  const makeFramesTargetRef = useRef<MakeFramesTarget | null>(null);
  makeFramesTargetRef.current = makeFramesTarget;
  const candidatePreviewRef = useRef<CandidateFramesPreview | null>(null);
  const selectionRef = useRef<SelectionTarget | null>(null);
  selectionRef.current = selection;
  const playingBeforeMomentRef = useRef<boolean | null>(null);
  const examplePositionsRef = useRef<Readonly<Record<string, ReelPosition>>>(
    {},
  );
  examplePositionsRef.current = examplePositions;
  const removedExamplesRef = useRef<Map<string, ReelPosition>>(new Map());
  const exampleLifecycleGenRef = useRef<number>(-1);
  const prevClipIdsRef = useRef<Set<string>>(new Set());
  const savedListScrollRef = useRef<{
    readonly clipId: string;
    readonly windowScrollY: number;
    readonly detailsScrollTop: number;
  } | null>(null);
  const pendingListScrollRestoreRef = useRef<{
    readonly clipId: string;
    readonly windowScrollY: number;
    readonly detailsScrollTop: number;
  } | null>(null);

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

  const syncPlaying = useCallback((next: boolean) => {
    playbackRecordRef.current.playing = next;
    liveRef.current?.setPlaying(next);
    setPlaying(next);
  }, []);

  const setRecordClip = useCallback((clipId: string | null, timeMs = 0) => {
    playbackRecordRef.current.clipId = clipId;
    playbackRecordRef.current.timeMs = Math.max(0, timeMs);
  }, []);

  // Single exit path for every way a moment can end, keeping player and button in sync.
  const endMoment = useCallback((): boolean => {
    const wasActive = activeMomentRef.current !== null;
    const prevPlaying = playingBeforeMomentRef.current;
    playingBeforeMomentRef.current = null;
    activeMomentRef.current = null;
    setActiveMoment(null);
    setMomentDone(false);
    if (!wasActive) {
      return false;
    }
    const nextPlaying = prevPlaying ?? playbackRecordRef.current.playing;
    playbackRecordRef.current.playing = nextPlaying;
    setPlaying(nextPlaying);
    liveRef.current?.setMoment(null, {
      restoreTimeMs: playbackRecordRef.current.timeMs,
      playing: nextPlaying,
    });
    return true;
  }, []);

  const openFromStore = useCallback(async () => {
    const nextGen = generationRef.current + 1;
    generationRef.current = nextGen;
    docRef.current?.dispose();
    endMoment();
    pictureBytesRef.current.clear();
    revokeThumbUrls();
    setThumbUrls(new Map());
    setPhase({ kind: "loading" });
    try {
      const opened = await openDocument(store, {
        autoSave: true,
        sizeCosts: createSizeCosts(),
      });
      if (generationRef.current !== nextGen) {
        opened.dispose();
        return;
      }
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
      setOpenEffectId(null);
      setOpenMovementId(null);
      setOpenFramesId(null);
      setMakeFramesTarget(null);
      candidatePreviewRef.current = null;
      setHasCandidatePreview(false);
      setStoredArtStyle(readStoredSceneArtStyle(state.title));
      setPickingMode(null);
      setOpenSequenceId(null);
      setSelectedBlockId(null);
      setRenamingNewSequence(false);
      setClipReturnTarget(null);
      setRecordClip(null, 0);
      setShowMarks(true);
      setLastSaveError(null);
      setLiveStatus({
        pictureErrors: [],
        canPlay: initialAnalysis.hasAnyPlayableIdle,
        drawError: null,
      });
      syncPlaying(
        initialAnalysis.hasAnyPlayableIdle && !prefersReducedMotion(),
      );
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
  }, [endMoment, revokeThumbUrls, store, syncPlaying]);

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
    const unsubscribe = activeDoc.subscribe(() => {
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
    return () => {
      unsubscribe();
      activeDoc.dispose();
    };
  }, [activeDoc]);

  const docState = phase.kind === "ready" ? phase.state : null;

  // Only what the analysis reads: costs that arrive later must not run it again.
  const analysis = useMemo(
    () => (docState ? analyzeScene(docState, layout) : null),
    [docState?.scene, docState?.motion, docState?.problems, layout],
  );
  analysisRef.current = analysis;
  activeClipIdRef.current = activeClipId;

  const openSequenceIdRef = useRef(openSequenceId);
  openSequenceIdRef.current = openSequenceId;

  // Sync motion document updates to live-picture without recreating the canvas or redrawing on pure layout switches.
  const prevGenerationRef = useRef<number>(-1);
  const prevMotionSigRef = useRef<string>("");
  const currentGeneration = phase.kind === "ready" ? phase.generation : -1;
  useEffect(() => {
    if (!docState || !analysis) return;
    const exampleSig = Object.entries(examplePositions)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${v.column.toString()},${v.row.toString()}`)
      .join(";");
    const motionSig = [
      docState.motionChecksum ?? "",
      JSON.stringify(docState.motion ?? null),
      [...analysis.playableClipIds].sort().join(","),
      [...analysis.playableIdleClipIds].sort().join(","),
      exampleSig,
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
    }
    prevGenerationRef.current = currentGeneration;
    prevMotionSigRef.current = motionSig;
  }, [analysis, currentGeneration, docState, examplePositions]);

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
          const isWebp =
            copy.byteLength >= 12 &&
            copy[0] === 0x52 &&
            copy[1] === 0x49 &&
            copy[2] === 0x46 &&
            copy[3] === 0x46 &&
            copy[8] === 0x57 &&
            copy[9] === 0x45 &&
            copy[10] === 0x42 &&
            copy[11] === 0x50;
          const url = URL.createObjectURL(
            new Blob([copy], { type: isWebp ? "image/webp" : "image/png" }),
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

  // Single lifecycle owner for per-clip example positions: goes and comes with the clip.
  useEffect(() => {
    if (!docState) return;
    const currentIds = new Set(
      (docState.motion?.clips ?? []).map((clip) => clip.id),
    );
    if (exampleLifecycleGenRef.current !== currentGeneration) {
      exampleLifecycleGenRef.current = currentGeneration;
      prevClipIdsRef.current = currentIds;
      removedExamplesRef.current.clear();
      const loaded: Record<string, ReelPosition> = {};
      for (const id of currentIds) {
        const stored = readStoredExamplePosition(
          docState.title,
          id,
          docState.scene.grid,
        );
        if (stored) loaded[id] = stored;
      }
      examplePositionsRef.current = loaded;
      setExamplePositions(loaded);
      return;
    }
    const prevIds = prevClipIdsRef.current;
    const removedIds = new Set<string>();
    const restoredEntries: Array<[string, ReelPosition]> = [];
    for (const id of prevIds) {
      if (!currentIds.has(id)) {
        const pos =
          examplePositionsRef.current[id] ??
          readStoredExamplePosition(docState.title, id, docState.scene.grid);
        if (pos) {
          removedExamplesRef.current.set(id, pos);
        }
        removeExamplePosition(docState.title, id);
        if (id in examplePositionsRef.current) {
          removedIds.add(id);
        }
      }
    }
    for (const id of currentIds) {
      if (!prevIds.has(id)) {
        const restored = removedExamplesRef.current.get(id);
        if (restored) {
          removedExamplesRef.current.delete(id);
          saveExamplePosition(docState.title, id, restored);
          restoredEntries.push([id, restored]);
        }
      }
    }
    prevClipIdsRef.current = currentIds;
    if (removedIds.size > 0 || restoredEntries.length > 0) {
      const nextEntries = Object.entries(examplePositionsRef.current).filter(
        ([k]) => !removedIds.has(k),
      );
      for (const entry of restoredEntries) {
        nextEntries.push(entry);
      }
      const nextMap = Object.fromEntries(nextEntries);
      examplePositionsRef.current = nextMap;
      setExamplePositions(nextMap);
    }
  }, [currentGeneration, docState]);

  // Single effect acting on computeDesiredPlayback across picture load, layout turn, document edit, and moment end.
  useEffect(() => {
    const live = liveRef.current;
    if (!live || !docState || !analysis) return;

    const desired = computeDesiredPlayback({
      activeMoment,
      openSequenceId,
      openEffectId,
      openMovementId,
      openFramesId,
      makeFramesTarget,
      activeClipId,
      docState,
      analysis,
    });
    const rec = playbackRecordRef.current;

    switch (desired.kind) {
      case "moment": {
        if (live.getActiveMoment() !== desired.moment) {
          live.setMoment(desired.moment, {
            restart: false,
            playing: rec.playing,
          });
        }
        return;
      }
      case "sequence": {
        if (
          live.getActiveSoloClipId() !== desired.clipId ||
          live.getSequenceTimeMs() === null
        ) {
          const timeMs = rec.clipId === desired.clipId ? rec.timeMs : 0;
          if (live.mountSequence(desired.clipId, timeMs, rec.playing)) {
            activeClipIdRef.current = desired.clipId;
            setActiveClipId(desired.clipId);
          } else if (live.getActiveSoloClipId() !== null) {
            live.stopClip({ saveTime: true });
            activeClipIdRef.current = null;
            setActiveClipId(null);
          }
        }
        return;
      }
      case "clip": {
        if (live.getActiveSoloClipId() !== desired.clipId) {
          const timeMs = rec.clipId === desired.clipId ? rec.timeMs : 0;
          const started = live.playClip(desired.clipId, {
            loop: desired.loop,
            timeMs,
            playing: rec.playing,
          });
          if (started) {
            activeClipIdRef.current = desired.clipId;
            setActiveClipId(desired.clipId);
          } else if (
            openEffectId === null &&
            openMovementId === null &&
            openFramesId === null &&
            activeClipId === desired.clipId
          ) {
            activeClipIdRef.current = null;
            setActiveClipId(null);
          }
        }
        return;
      }
      case "hidden": {
        if (live.getActiveSoloClipId() !== null) {
          live.stopClip({ saveTime: true });
          activeClipIdRef.current = null;
          setActiveClipId(null);
        }
        return;
      }
      case "idle": {
        if (live.getActiveSoloClipId() !== null) {
          live.stopClip();
        }
        if (activeClipId !== null) {
          activeClipIdRef.current = null;
          setActiveClipId(null);
        }
        return;
      }
    }
  }, [
    activeClipId,
    activeMoment,
    analysis,
    docState,
    layout,
    liveVersion,
    openEffectId,
    openFramesId,
    openMovementId,
    openSequenceId,
    makeFramesTarget,
  ]);

  const setCandidatePreview = useCallback(
    (preview: CandidateFramesPreview | null) => {
      candidatePreviewRef.current = preview;
      setHasCandidatePreview(preview !== null);
      liveRef.current?.setCandidatePreview(preview);
      if (preview !== null) {
        syncPlaying(true);
      }
    },
    [syncPlaying],
  );

  // Single leave path for sequence, live-effect, movement, frames, and make-frames sub-views.
  const leaveOpenViews = useCallback(() => {
    endMoment();
    docRef.current?.cancelGesture();
    setPickingMode(null);
    setOpenEffectId(null);
    setOpenMovementId(null);
    setOpenFramesId(null);
    setMakeFramesTarget(null);
    candidatePreviewRef.current = null;
    setHasCandidatePreview(false);
    liveRef.current?.setCandidatePreview(null);
    setOpenSequenceId(null);
    setSelectedBlockId(null);
    setRenamingNewSequence(false);
    setRecordClip(null, 0);
    activeClipIdRef.current = null;
    liveRef.current?.stopClip();
    setActiveClipId(null);
  }, [endMoment, setRecordClip]);

  const select = useCallback(
    (
      next: SelectionTarget | null,
      options?: {
        readonly playClipId?: string;
        readonly focusHeading?: boolean;
      },
    ) => {
      endMoment();
      const wasInView =
        openSequenceIdRef.current !== null ||
        openEffectIdRef.current !== null ||
        openMovementIdRef.current !== null ||
        openFramesIdRef.current !== null ||
        makeFramesTargetRef.current !== null;
      if (wasInView) {
        leaveOpenViews();
      }
      savedListScrollRef.current = null;
      pendingListScrollRestoreRef.current = null;
      setClipReturnTarget(null);
      const changed = !sameSelection(selectionRef.current, next);
      if (changed) {
        selectionRef.current = next;
        setSelection(next);
      }
      if (options?.playClipId) {
        const clipId = options.playClipId;
        setRecordClip(clipId, 0);
        activeClipIdRef.current = clipId;
        setActiveClipId(clipId);
        syncPlaying(true);
        requestAnimationFrame(() => {
          const buttons = document.querySelectorAll<HTMLButtonElement>(
            ".crow[data-clip-id] .clip",
          );
          for (const btn of buttons) {
            const row = btn.closest<HTMLElement>(".crow[data-clip-id]");
            if (row?.dataset.clipId === clipId) {
              btn.focus();
              return;
            }
          }
          document
            .querySelector<HTMLElement>(".details .panel-head h2")
            ?.focus();
        });
      } else {
        if (changed && !wasInView) {
          setRecordClip(null, 0);
          activeClipIdRef.current = null;
          liveRef.current?.stopClip();
          setActiveClipId(null);
        }
        if (options?.focusHeading) {
          requestAnimationFrame(() => {
            document
              .querySelector<HTMLElement>(".details .panel-head h2")
              ?.focus();
          });
        }
      }
      if (next === null) setSoloState(false);
      if (next !== null) onSelectItem?.();
    },
    [endMoment, leaveOpenViews, onSelectItem, syncPlaying],
  );

  const openSequence = useMemo(() => {
    if (!openSequenceId || !docState?.motion) return undefined;
    const found = docState.motion.clips.find(
      (c) => c.id === openSequenceId && c.kind === "sequence",
    );
    return found?.kind === "sequence" ? found : undefined;
  }, [docState?.motion, openSequenceId]);

  // Undo/Redo fallback: if the open sequence, selected block, or open effect disappears, step one level up.
  useEffect(() => {
    if (openSequenceId !== null) {
      if (!openSequence) {
        leaveOpenViews();
        return;
      }
      if (
        selectedBlockId !== null &&
        !openSequence.blocks.some((b) => b.id === selectedBlockId)
      ) {
        setSelectedBlockId(null);
      }
    }
    if (openEffectId !== null) {
      const stillExists =
        docState?.motion?.clips.some(
          (c) => c.id === openEffectId && c.kind === "effect",
        ) ?? false;
      if (!stillExists) {
        leaveOpenViews();
      }
    }
    if (openMovementId !== null) {
      const stillExists =
        docState?.motion?.clips.some(
          (c) => c.id === openMovementId && c.kind === "movement",
        ) ?? false;
      if (!stillExists) {
        leaveOpenViews();
      }
    }
    if (openFramesId !== null) {
      const stillExists =
        docState?.motion?.clips.some(
          (c) => c.id === openFramesId && c.kind === "frames",
        ) ?? false;
      if (!stillExists) {
        leaveOpenViews();
      }
    }
  }, [
    docState?.motion?.clips,
    leaveOpenViews,
    openEffectId,
    openFramesId,
    openMovementId,
    openSequence,
    openSequenceId,
    selectedBlockId,
  ]);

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

  const rememberListScroll = useCallback((clipId: string) => {
    if (
      openEffectIdRef.current !== null ||
      openMovementIdRef.current !== null ||
      openFramesIdRef.current !== null ||
      makeFramesTargetRef.current !== null ||
      openSequenceIdRef.current !== null ||
      typeof window === "undefined"
    ) {
      return;
    }
    const detailsEl = document.querySelector<HTMLElement>(".details");
    savedListScrollRef.current = {
      clipId,
      windowScrollY: window.scrollY,
      detailsScrollTop: detailsEl?.scrollTop ?? 0,
    };
  }, []);

  const openSequenceView = useCallback(
    (
      clipId: string,
      options?: {
        readonly rename?: boolean;
        readonly blockId?: string | null;
        readonly timeMs?: number;
      },
    ) => {
      endMoment();
      rememberListScroll(clipId);
      docRef.current?.cancelGesture();
      setPickingMode(null);
      setOpenEffectId(null);
      setOpenMovementId(null);
      setOpenFramesId(null);
      setMakeFramesTarget(null);
      candidatePreviewRef.current = null;
      setHasCandidatePreview(false);
      liveRef.current?.setCandidatePreview(null);
      setClipReturnTarget(null);
      setSoloState(false);
      setSelection({ kind: "scene" });
      setOpenSequenceId(clipId);
      setSelectedBlockId(options?.blockId ?? null);
      setRenamingNewSequence(options?.rename ?? false);
      const startTime = options?.timeMs ?? 0;
      setRecordClip(clipId, startTime);
      activeClipIdRef.current = clipId;
      setActiveClipId(clipId);
      const clips = docRef.current?.read().motion?.clips;
      const found = clips?.find(
        (c) => c.id === clipId && c.kind === "sequence",
      );
      const seq = found?.kind === "sequence" ? found : undefined;
      const canPlayNow =
        liveRef.current === null
          ? seq === undefined || seq.blocks.length > 0
          : seq !== undefined &&
            analysisRef.current !== null &&
            canShowClipInLayout(analysisRef.current, seq, clips);
      if (canPlayNow) {
        syncPlaying(true);
      }
      if (typeof window !== "undefined" && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
      onSelectItem?.();
    },
    [endMoment, onSelectItem, rememberListScroll, setRecordClip, syncPlaying],
  );

  const openEffect = useCallback(
    (clipId: string) => {
      endMoment();
      rememberListScroll(clipId);
      docRef.current?.cancelGesture();
      setPickingMode(null);
      setOpenSequenceId(null);
      setOpenMovementId(null);
      setOpenFramesId(null);
      setMakeFramesTarget(null);
      candidatePreviewRef.current = null;
      setHasCandidatePreview(false);
      liveRef.current?.setCandidatePreview(null);
      setSelectedBlockId(null);
      setRenamingNewSequence(false);
      setClipReturnTarget(null);
      setSoloState(false);
      setSelection((prev) =>
        prev?.kind === "scene" ? prev : { kind: "scene" },
      );
      setOpenEffectId(clipId);
      setRecordClip(clipId, 0);
      setActiveClipId(clipId);
      syncPlaying(true);
      if (typeof window !== "undefined" && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
      onSelectItem?.();
    },
    [endMoment, onSelectItem, rememberListScroll, setRecordClip, syncPlaying],
  );

  const closeEffect = useCallback(() => {
    pendingListScrollRestoreRef.current = savedListScrollRef.current;
    leaveOpenViews();
    setSelection({ kind: "scene" });
  }, [leaveOpenViews]);

  const openMovement = useCallback(
    (clipId: string) => {
      const clip = docRef.current
        ?.read()
        .motion?.clips.find((c) => c.id === clipId && c.kind === "movement");
      if (!clip || clip.kind !== "movement") return;
      endMoment();
      rememberListScroll(clipId);
      docRef.current?.cancelGesture();
      setPickingMode(null);
      setOpenEffectId(null);
      setOpenFramesId(null);
      setMakeFramesTarget(null);
      candidatePreviewRef.current = null;
      setHasCandidatePreview(false);
      liveRef.current?.setCandidatePreview(null);
      setOpenSequenceId(null);
      setSelectedBlockId(null);
      setRenamingNewSequence(false);
      setClipReturnTarget(null);
      setSelection((prev) =>
        sameSelection(prev, clip.target) ? prev : clip.target,
      );
      setOpenMovementId(clipId);
      setRecordClip(clipId, 0);
      activeClipIdRef.current = clipId;
      setActiveClipId(clipId);
      syncPlaying(true);
      if (typeof window !== "undefined" && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
      onSelectItem?.();
    },
    [
      docState?.motion?.clips,
      endMoment,
      onSelectItem,
      rememberListScroll,
      setRecordClip,
      syncPlaying,
    ],
  );

  const closeMovement = useCallback(() => {
    pendingListScrollRestoreRef.current = savedListScrollRef.current;
    leaveOpenViews();
  }, [leaveOpenViews]);

  const openFrames = useCallback(
    (clipId: string) => {
      const clip = docRef.current
        ?.read()
        .motion?.clips.find((c) => c.id === clipId && c.kind === "frames");
      if (!clip || clip.kind !== "frames") return;
      endMoment();
      rememberListScroll(clipId);
      docRef.current?.cancelGesture();
      setPickingMode(null);
      setOpenEffectId(null);
      setOpenMovementId(null);
      setOpenSequenceId(null);
      setMakeFramesTarget(null);
      candidatePreviewRef.current = null;
      setHasCandidatePreview(false);
      liveRef.current?.setCandidatePreview(null);
      setSelectedBlockId(null);
      setRenamingNewSequence(false);
      setClipReturnTarget(null);
      setSoloState(false);
      setSelection((prev) =>
        prev?.kind === "scene" ? prev : { kind: "scene" },
      );
      setOpenFramesId(clipId);
      setRecordClip(clipId, 0);
      activeClipIdRef.current = clipId;
      setActiveClipId(clipId);
      syncPlaying(true);
      if (typeof window !== "undefined" && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
      onSelectItem?.();
    },
    [
      docState?.motion?.clips,
      endMoment,
      onSelectItem,
      rememberListScroll,
      setRecordClip,
      syncPlaying,
    ],
  );

  const closeFrames = useCallback(() => {
    const closedId = openFramesIdRef.current;
    pendingReturnFocusRef.current =
      closedId !== null ? { kind: "clip", clipId: closedId } : { kind: "new" };
    pendingListScrollRestoreRef.current = savedListScrollRef.current;
    leaveOpenViews();
    setSelection({ kind: "scene" });
  }, [leaveOpenViews]);

  const openMakeFrames = useCallback(
    (
      kind: FramesKind,
      options?: {
        readonly forEffectId?: string;
        readonly forEffectName?: string;
      },
    ) => {
      if (!OFFERED_FRAMES_KINDS[kind]) return;
      endMoment();
      docRef.current?.cancelGesture();
      setPickingMode(null);
      setOpenEffectId(null);
      setOpenMovementId(null);
      setOpenFramesId(null);
      setOpenSequenceId(null);
      setSelectedBlockId(null);
      setRenamingNewSequence(false);
      setClipReturnTarget(null);
      setSoloState(false);
      setSelection({ kind: "scene" });
      setRecordClip(null, 0);
      activeClipIdRef.current = null;
      liveRef.current?.stopClip();
      setActiveClipId(null);
      setMakeFramesTarget({
        kind,
        ...(options?.forEffectId !== undefined
          ? { forEffectId: options.forEffectId }
          : {}),
        ...(options?.forEffectName !== undefined
          ? { forEffectName: options.forEffectName }
          : {}),
      });
      if (typeof window !== "undefined" && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
      onSelectItem?.();
    },
    [endMoment, onSelectItem, setRecordClip],
  );

  const closeMakeFrames = useCallback(() => {
    const target = makeFramesTargetRef.current;
    pendingReturnFocusRef.current = { kind: "new" };
    leaveOpenViews();
    if (target?.forEffectId) {
      const fx = docRef.current
        ?.read()
        .motion?.clips.find(
          (c) => c.id === target.forEffectId && c.kind === "effect",
        );
      if (fx) {
        pendingReturnFocusRef.current = null;
        openEffect(fx.id);
        return;
      }
    }
    setSelection({ kind: "scene" });
  }, [leaveOpenViews, openEffect]);

  const closeSequenceView = useCallback(() => {
    pendingListScrollRestoreRef.current = savedListScrollRef.current;
    leaveOpenViews();
    setSelection({ kind: "scene" });
  }, [leaveOpenViews]);

  // Restore the scene clip list scroll position and opened row into view after Back from an effect or sequence.
  useLayoutEffect(() => {
    if (
      activeMoment !== null ||
      openEffectId !== null ||
      openMovementId !== null ||
      openFramesId !== null ||
      makeFramesTarget !== null ||
      openSequenceId !== null ||
      selection === null
    ) {
      return;
    }
    const saved = pendingListScrollRestoreRef.current;
    if (!saved) return;
    pendingListScrollRestoreRef.current = null;
    savedListScrollRef.current = null;
    const restore = () => {
      const detailsEl = document.querySelector<HTMLElement>(".details");
      if (detailsEl && saved.detailsScrollTop > 0) {
        detailsEl.scrollTop = saved.detailsScrollTop;
      }
      if (typeof window !== "undefined" && saved.windowScrollY > 0) {
        window.scrollTo({ top: saved.windowScrollY, behavior: "auto" });
      }
      const rows = document.querySelectorAll<HTMLElement>(
        ".crow[data-clip-id]",
      );
      let row: HTMLElement | undefined;
      for (const candidate of rows) {
        if (candidate.dataset.clipId === saved.clipId) {
          row = candidate;
          break;
        }
      }
      if (row) {
        const btn = row.querySelector<HTMLElement>("button.clip");
        if (btn) {
          btn.focus({ preventScroll: true });
        }
        if (typeof window !== "undefined") {
          const rect = row.getBoundingClientRect();
          if (rect.top < 0 || rect.bottom > window.innerHeight) {
            row.scrollIntoView({ block: "center", behavior: "auto" });
          }
        }
      }
    };
    restore();
    const raf = requestAnimationFrame(restore);
    return () => {
      cancelAnimationFrame(raf);
    };
  }, [
    activeMoment,
    makeFramesTarget,
    openEffectId,
    openFramesId,
    openMovementId,
    openSequenceId,
    selection,
  ]);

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
        liveRef.current?.getSequenceTimeMs() ??
        playbackRecordRef.current.timeMs;
      const clampedTime = Math.max(0, Math.min(seq.length, currentTime));
      const nextTarget: SelectionTarget =
        targetClip.kind === "movement" ? targetClip.target : { kind: "scene" };
      endMoment();
      docRef.current?.cancelGesture();
      setPickingMode(null);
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
      if (targetClip.kind === "effect") {
        setOpenMovementId(null);
        setOpenFramesId(null);
        setOpenEffectId(targetClip.id);
      } else if (targetClip.kind === "movement") {
        setOpenEffectId(null);
        setOpenFramesId(null);
        setOpenMovementId(targetClip.id);
      } else if (targetClip.kind === "frames") {
        setOpenEffectId(null);
        setOpenMovementId(null);
        setOpenFramesId(targetClip.id);
      } else {
        setOpenEffectId(null);
        setOpenMovementId(null);
        setOpenFramesId(null);
      }
      setRecordClip(targetClip.id, 0);
      activeClipIdRef.current = targetClip.id;
      setActiveClipId(targetClip.id);
      if (
        targetClip.kind === "effect" ||
        targetClip.kind === "movement" ||
        targetClip.kind === "frames" ||
        liveRef.current === null ||
        (analysisRef.current !== null &&
          canShowClipInLayout(analysisRef.current, targetClip))
      ) {
        syncPlaying(true);
      }
      if (typeof window !== "undefined" && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: "auto" });
      }
      onSelectItem?.();
    },
    [
      docState?.motion?.clips,
      endMoment,
      onSelectItem,
      openSequence,
      syncPlaying,
    ],
  );

  const returnFromClipToSequence = useCallback(() => {
    if (!clipReturnTarget) return;
    const target = clipReturnTarget;
    setPickingMode(null);
    setOpenEffectId(null);
    setOpenMovementId(null);
    setOpenFramesId(null);
    setClipReturnTarget(null);
    openSequenceView(target.sequenceId, {
      blockId: target.blockId,
      timeMs: target.timeMs,
    });
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        const focusTarget =
          document.querySelector<HTMLElement>(".seq-panel .panel-open-clip") ??
          document.querySelector<HTMLElement>(
            '.seq-strip .blk[aria-pressed="true"]',
          );
        focusTarget?.focus({ preventScroll: true });
      });
    }
  }, [clipReturnTarget, openSequenceView]);

  const currentMomentPlan = useMemo(() => {
    if (!activeMoment || !docState || !analysis) return null;
    return momentPlan(
      docState.scene,
      docState.motion,
      analysis.layout,
      activeMoment,
      {
        playableClipIds: analysis.playableClipIds,
        resolveTargetName: (key, rawName) =>
          analysis.itemByKey(key)?.name ?? rawName,
      },
    );
  }, [activeMoment, analysis, docState]);

  const startMoment = useCallback(
    (moment: PreviewMoment) => {
      if (activeMomentRef.current === null) {
        playingBeforeMomentRef.current = playbackRecordRef.current.playing;
      }
      // Synchronously snapshot any open clip/sequence BEFORE enabling playback so no rAF tick drifts it.
      liveRef.current?.setMoment(moment, { restart: true, playing: true });
      activeMomentRef.current = moment;
      setActiveMoment(moment);
      setMomentDone(false);
      syncPlaying(true);
    },
    [syncPlaying],
  );

  const stopMoment = useCallback(() => {
    endMoment();
  }, [endMoment]);

  const createBigWinSequence = useCallback(() => {
    const doc = docRef.current;
    if (!doc) return;
    endMoment();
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
  }, [endMoment, openSequenceView]);

  const openMomentClip = useCallback(
    (row: MomentPlayRow) => {
      endMoment();
      if (row.clip.kind === "sequence") {
        openSequenceView(row.clip.id);
        return;
      }
      if (row.clip.kind === "effect") {
        openEffect(row.clip.id);
        return;
      }
      if (row.clip.kind === "frames") {
        openFrames(row.clip.id);
        return;
      }
      select(row.target, { playClipId: row.clip.id });
    },
    [endMoment, openEffect, openFrames, openSequenceView, select],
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
    if (
      openEffectIdRef.current !== null ||
      openMovementIdRef.current !== null ||
      openFramesIdRef.current !== null ||
      openSequenceIdRef.current !== null ||
      activeClipIdRef.current !== null
    ) {
      endMoment();
    } else {
      setMomentDone(true);
    }
  }, [endMoment]);

  // Capture-phase Escape and window blur cancel any active gesture first, closing nothing else.
  useEffect(() => {
    const onCaptureEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (cancelActivePageGesture(true) || docRef.current?.hasActiveGesture()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        docRef.current?.cancelGesture();
      }
    };
    const onWindowBlur = () => {
      if (cancelActivePageGesture(true) || docRef.current?.hasActiveGesture()) {
        docRef.current?.cancelGesture();
      }
    };
    window.addEventListener("keydown", onCaptureEscape, true);
    window.addEventListener("blur", onWindowBlur);
    return () => {
      window.removeEventListener("keydown", onCaptureEscape, true);
      window.removeEventListener("blur", onWindowBlur);
    };
  }, []);

  // Single Escape close order: picking -> Back to sequence -> open effect -> open sequence -> selection.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (document.querySelector('[role="alertdialog"], [role="dialog"]')) {
        return;
      }
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        ((target instanceof HTMLInputElement && target.type !== "range") ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (pickingMode !== null) {
        setPickingMode(null);
        return;
      }
      if (activeMomentRef.current !== null) {
        endMoment();
        return;
      }
      if (clipReturnTarget !== null) {
        returnFromClipToSequence();
        return;
      }
      if (openEffectId !== null) {
        closeEffect();
        return;
      }
      if (openMovementId !== null) {
        closeMovement();
        return;
      }
      if (openFramesId !== null) {
        closeFrames();
        return;
      }
      if (makeFramesTarget !== null) {
        closeMakeFrames();
        return;
      }
      if (openSequenceId !== null) {
        closeSequenceView();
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
    closeEffect,
    closeFrames,
    consumePendingReturnFocus,
    closeMakeFrames,
    closeMovement,
    closeSequenceView,
    endMoment,
    makeFramesTarget,
    openEffectId,
    openFramesId,
    openMovementId,
    openSequenceId,
    pickingMode,
    returnFromClipToSequence,
    select,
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
      endMoment();
      const clip = docState?.motion?.clips.find((c) => c.id === clipId);
      const isRepeating =
        clip !== undefined &&
        ((clip.kind === "movement" && clip.loop !== undefined) ||
          (clip.kind === "frames" && clip.repeat) ||
          (clip.kind === "effect" && clip.length === null));
      if (activeClipId === clipId && playing && isRepeating) {
        setRecordClip(null, 0);
        activeClipIdRef.current = null;
        liveRef.current?.stopClip();
        setActiveClipId(null);
        return;
      }
      if (activeClipId === clipId && liveRef.current) {
        setRecordClip(clipId, 0);
        const started = liveRef.current.playClip(clipId, {
          timeMs: 0,
          playing: true,
        });
        if (started) {
          syncPlaying(true);
        } else {
          setRecordClip(null, 0);
          activeClipIdRef.current = null;
          setActiveClipId(null);
        }
        return;
      }
      setRecordClip(clipId, 0);
      activeClipIdRef.current = clipId;
      setActiveClipId(clipId);
      if (
        liveRef.current === null ||
        (clip !== undefined &&
          analysis !== null &&
          canShowClipInLayout(analysis, clip, docState?.motion?.clips))
      ) {
        syncPlaying(true);
      }
    },
    [
      activeClipId,
      analysis,
      docState?.motion?.clips,
      endMoment,
      playing,
      setRecordClip,
      syncPlaying,
    ],
  );

  const reportSoloTimeSave = useCallback(
    (clipId: string, progressMs: number) => {
      const rec = playbackRecordRef.current;
      if (rec.clipId === clipId && Number.isFinite(progressMs)) {
        rec.timeMs = Math.max(0, progressMs);
      }
    },
    [],
  );

  const reportActiveClipChange = useCallback(
    (clipId: string | null) => {
      activeClipIdRef.current = clipId;
      setActiveClipId(clipId);
      if (
        clipId === null &&
        openSequenceIdRef.current === null &&
        openEffectIdRef.current === null &&
        openMovementIdRef.current === null &&
        openFramesIdRef.current === null
      ) {
        setRecordClip(null, 0);
        if (
          analysis &&
          !analysis.hasAnyPlayableIdle &&
          !liveCanPlayRef.current
        ) {
          syncPlaying(false);
        }
      }
    },
    [analysis, setRecordClip, syncPlaying],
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
    if (doc.hasActiveGesture()) {
      return { ok: true, changed: false };
    }
    return doc.run(command);
  }, []);

  const beginGesture = useCallback((owner: string): boolean => {
    return docRef.current?.beginGesture(owner) ?? false;
  }, []);

  const hasActiveGesture = useCallback((): boolean => {
    return docRef.current?.hasActiveGesture() ?? false;
  }, []);

  const activeGestureOwner = useCallback((): string | undefined => {
    return docRef.current?.activeGestureOwner();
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
    if (!Number.isFinite(timeMs)) return;
    const seqId = openSequenceIdRef.current;
    const rec = playbackRecordRef.current;
    if (seqId !== null && rec.clipId === seqId) {
      rec.timeMs = Math.max(0, timeMs);
    }
    liveRef.current?.seekSequence(timeMs);
  }, []);

  const getClipTimeMs = useCallback((): number => {
    return playbackRecordRef.current.timeMs;
  }, []);

  const recordLiveClipTime = useCallback((clipId: string, timeMs: number) => {
    const rec = playbackRecordRef.current;
    if (rec.clipId === clipId && Number.isFinite(timeMs)) {
      rec.timeMs = Math.max(0, timeMs);
    }
  }, []);

  const getSequenceTimeMs = useCallback((): number | null => {
    if (
      activeMomentRef.current !== null &&
      openSequenceIdRef.current !== null
    ) {
      const rec = playbackRecordRef.current;
      if (rec.clipId === openSequenceIdRef.current) {
        return rec.timeMs;
      }
    }
    return liveRef.current?.getSequenceTimeMs() ?? null;
  }, []);

  const getMovementTimeMs = useCallback((): number | null => {
    if (
      activeMomentRef.current !== null &&
      openMovementIdRef.current !== null
    ) {
      const rec = playbackRecordRef.current;
      if (rec.clipId === openMovementIdRef.current) {
        const clip = docRef.current
          ?.read()
          .motion?.clips.find(
            (c) => c.id === rec.clipId && c.kind === "movement",
          );
        if (clip && clip.kind === "movement") {
          const fullTime = clip.length + clip.hold;
          return Math.min(fullTime, effectiveSavedProgressMs(clip, rec.timeMs));
        }
      }
    }
    return liveRef.current?.getMovementTimeMs() ?? null;
  }, []);

  const getFramesFrameIndex = useCallback((): number | null => {
    return liveRef.current?.getFramesFrameIndex() ?? null;
  }, []);

  const rebuildFrames = useCallback(
    async (
      clipId: string,
      params: {
        readonly count: number;
        readonly size: number;
      },
    ): Promise<RebuildFramesResult> => {
      const doc = docRef.current;
      if (!doc) return { ok: false, message: "No scene is open." };
      return doc.requestFramesRebuild({
        clipId,
        count: params.count,
        size: params.size,
        makeSheet: buildFramesSheet,
      });
    },
    [],
  );

  const saveSceneArtStyle = useCallback((style: string) => {
    const trimmed = style.trim();
    if (!trimmed) return;
    const title = docRef.current?.read().title;
    if (title) saveStoredSceneArtStyle(title, trimmed);
    setStoredArtStyle(trimmed);
  }, []);

  const keepCandidateVersion = useCallback(
    async (params: {
      readonly runId: string;
      readonly index: number;
      readonly clipName?: string;
      readonly style?: string;
    }): Promise<KeepCandidateResult> => {
      const doc = docRef.current;
      if (!doc) return { ok: false, message: "No scene is open." };
      const beforeState = doc.read();
      const beforeTotal =
        beforeState.sizes.totalBytes === "not-known"
          ? undefined
          : beforeState.sizes.totalBytes;
      let keptClipId: string | undefined;
      let keptSheetId: string | undefined;
      const writeRes = await doc.commitExternalStoreWrite(
        async ({ revision, keepPictures, pageId }) => {
          const kept = await keepPictureMakerVersion({
            runId: params.runId,
            index: params.index,
            revision,
            ...(params.clipName !== undefined
              ? { clipName: params.clipName }
              : {}),
            keepPictures,
            pageId,
          });
          if (!kept.ok) {
            return {
              ok: false,
              why:
                kept.why === "changed-on-disk" || kept.why === "picture-changed"
                  ? kept.why
                  : "refused",
              message: kept.message,
              ...(kept.revision !== undefined
                ? { revision: kept.revision }
                : {}),
            };
          }
          keptClipId = kept.clipId;
          keptSheetId = kept.sheetId;
          return {
            ok: true,
            revision: kept.revision,
            scene: kept.scene,
            motion: kept.motion,
            motionChecksum: kept.motionChecksum,
            pictureFiles: kept.pictureFiles,
            ...(kept.framesRecords !== undefined
              ? { framesRecords: kept.framesRecords }
              : {}),
          };
        },
      );
      if (!writeRes.ok || !keptClipId || !keptSheetId) {
        return {
          ok: false,
          message: writeRes.ok
            ? "Could not keep this version."
            : writeRes.message,
        };
      }
      if (params.style) {
        saveSceneArtStyle(params.style);
      }
      const afterState = doc.read();
      const keptClip = afterState.motion?.clips.find(
        (c) => c.id === keptClipId,
      );
      const afterTotal =
        afterState.sizes.totalBytes === "not-known"
          ? undefined
          : afterState.sizes.totalBytes;
      const sheetBytes = afterState.pictureFiles[keptSheetId]?.bytes;
      const addedBytes =
        beforeTotal !== undefined && afterTotal !== undefined
          ? Math.max(0, afterTotal - beforeTotal)
          : (sheetBytes ?? 0);
      const displayName = keptClip?.name ?? params.clipName ?? "Frames";
      const totalLabel =
        afterTotal !== undefined
          ? `. The game is now ${formatMb(afterTotal)} MB`
          : "";
      showToast({
        message: `${displayName} added ${formatKb(addedBytes)}${totalLabel}`,
        status: "passed",
      });
      const target = makeFramesTargetRef.current;
      candidatePreviewRef.current = null;
      setHasCandidatePreview(false);
      liveRef.current?.setCandidatePreview(null);
      setMakeFramesTarget(null);
      if (target?.forEffectId) {
        openEffect(target.forEffectId);
      } else {
        openFrames(keptClipId);
      }
      return { ok: true, clipId: keptClipId, sheetId: keptSheetId };
    },
    [openEffect, openFrames, saveSceneArtStyle],
  );

  const effectsUsingFramesClip = useCallback(
    (clipId: string): readonly LiveEffect[] => {
      const motion = docRef.current?.read().motion;
      const clip = motion?.clips.find(
        (c) => c.id === clipId && c.kind === "frames",
      );
      if (!clip || clip.kind !== "frames") return [];
      return effectsUsingSheet(motion, clip.sheet);
    },
    [],
  );

  const sceneArtStyle = useMemo(() => {
    if (!docState) return storedArtStyle;
    return readSceneArtStyle(
      docState.scene,
      docState.framesRecords,
      docState.motion,
      storedArtStyle,
    );
  }, [docState, storedArtStyle]);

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
        if (openEffectIdRef.current === clipId) {
          setOpenEffectId(null);
          setPickingMode(null);
        }
        if (openMovementIdRef.current === clipId) {
          setOpenMovementId(null);
        }
        if (openFramesIdRef.current === clipId) {
          setOpenFramesId(null);
        }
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
    syncPlaying(!playbackRecordRef.current.playing);
  }, [momentDone, startMoment, syncPlaying]);

  const registerLivePicture = useCallback(
    (controller: LivePictureController | null) => {
      liveRef.current = controller;
      if (controller !== null) {
        if (candidatePreviewRef.current !== null) {
          controller.setCandidatePreview(candidatePreviewRef.current);
        }
        setLiveVersion((v) => v + 1);
      }
    },
    [],
  );

  const pickPlaceAt = useCallback(
    (sceneX: number, sceneY: number, mode: "place" | "example"): Place | null =>
      liveRef.current?.pickPlaceAt(sceneX, sceneY, mode) ?? null,
    [],
  );

  const reportLiveStatus = useCallback((next: LivePictureStatus) => {
    liveCanPlayRef.current = next.canPlay;
    if (
      !next.canPlay &&
      next.drawError === null &&
      activeClipIdRef.current === null &&
      openSequenceIdRef.current === null &&
      openEffectIdRef.current === null &&
      openMovementIdRef.current === null &&
      openFramesIdRef.current === null &&
      candidatePreviewRef.current === null &&
      analysisRef.current &&
      !analysisRef.current.hasAnyPlayableIdle
    ) {
      playbackRecordRef.current.playing = false;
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

  const reportParticleCount = useCallback((count: number) => {
    lastParticleCountRef.current = count;
    for (const listener of particleListenersRef.current) {
      listener(count);
    }
  }, []);

  const subscribeParticleCount = useCallback(
    (listener: (count: number) => void) => {
      particleListenersRef.current.add(listener);
      listener(lastParticleCountRef.current);
      return () => {
        particleListenersRef.current.delete(listener);
      };
    },
    [],
  );

  const examplePositionFor = useCallback(
    (clipId: string): ReelPosition => {
      const cached =
        examplePositionsRef.current[clipId] ?? examplePositions[clipId];
      if (cached) return cached;
      const st = docRef.current?.read();
      if (!st) return { column: 0, row: 0 };
      return loadExamplePosition(st.title, clipId, st.scene.grid);
    },
    [examplePositions],
  );

  const setExamplePositionFor = useCallback(
    (clipId: string, position: ReelPosition) => {
      const st = docRef.current?.read();
      if (!st) return;
      saveExamplePosition(st.title, clipId, position);
      examplePositionsRef.current = {
        ...examplePositionsRef.current,
        [clipId]: position,
      };
      setExamplePositions((prev) => ({ ...prev, [clipId]: position }));
    },
    [],
  );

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
      pickPlaceAt: (sceneX, sceneY, mode) =>
        liveRef.current?.pickPlaceAt(sceneX, sceneY, mode) ?? null,
      seekSequence,
      getSequenceTimeMs,
      getMovementTimeMs,
      getMotionTraceBuildCount,
      getDocumentJson: () => {
        const doc = docRef.current;
        if (!doc) return null;
        const current = doc.read();
        return JSON.stringify({
          scene: current.scene,
          motion: current.motion,
        });
      },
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
  }, [getMovementTimeMs, getSequenceTimeMs, openFromStore, seekSequence]);

  const value = useMemo<StudioContextValue | null>(() => {
    if (!docState || !analysis) return null;
    const canPlay =
      liveStatus.drawError === null &&
      (liveStatus.canPlay ||
        activeClipId !== null ||
        hasCandidatePreview ||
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
      openEffectId,
      openEffect,
      closeEffect,
      openMovementId,
      openMovement,
      closeMovement,
      getMovementTimeMs,
      openFramesId,
      openFrames,
      closeFrames,
      consumePendingReturnFocus,
      getFramesFrameIndex,
      makeFramesTarget,
      openMakeFrames,
      closeMakeFrames,
      hasCandidatePreview,
      setCandidatePreview,
      rebuildFrames,
      keepCandidateVersion,
      sceneArtStyle,
      saveSceneArtStyle,
      effectsUsingFramesClip,
      pickingMode,
      setPickingMode,
      examplePositionFor,
      setExamplePositionFor,
      playOrToggleClip,
      reportActiveClipChange,
      checkCommand,
      runCommand,
      beginGesture,
      hasActiveGesture,
      activeGestureOwner,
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
      momentDone,
      currentMomentPlan,
      startMoment,
      stopMoment,
      createBigWinSequence,
      openMomentClip,
      registerMomentHighlightListener,
      reportMomentProgress,
      reportMomentDone,
      reportSoloTimeSave,
      seekSequence,
      getSequenceTimeMs,
      getClipTimeMs,
      recordLiveClipTime,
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
      pickPlaceAt,
      reportLiveStatus,
      reportParticleCount,
      subscribeParticleCount,
      closeRailOnSelect: () => {
        onSelectItem?.();
      },
      scrollToDownload,
      downloadSectionRef,
    };
  }, [
    activeClipId,
    activeGestureOwner,
    activeMoment,
    analysis,
    beginGesture,
    canSolo,
    checkCommand,
    cancelGesture,
    clearRenamingNewSequence,
    clipReturnTarget,
    closeEffect,
    closeFrames,
    consumePendingReturnFocus,
    closeMakeFrames,
    closeMovement,
    closeSequenceView,
    createBigWinSequence,
    createNewSequence,
    currentGeneration,
    currentMomentPlan,
    docState,
    effectsUsingFramesClip,
    endGesture,
    examplePositionFor,
    getClipTimeMs,
    getFramesFrameIndex,
    getMovementTimeMs,
    getSequenceTimeMs,
    hasActiveGesture,
    hasCandidatePreview,
    keepCandidateVersion,
    lastSaveError,
    liveStatus,
    loadPicture,
    makeFramesTarget,
    momentDone,
    onSelectItem,
    openBlockOwnClip,
    openEffect,
    openEffectId,
    openFrames,
    openFramesId,
    openMakeFrames,
    openMomentClip,
    openMovement,
    openMovementId,
    openSequence,
    openSequenceId,
    openSequenceView,
    pickPlaceAt,
    pickingMode,
    playOrToggleClip,
    playing,
    rebuildFrames,
    recordLiveClipTime,
    redo,
    registerLivePicture,
    registerMomentHighlightListener,
    removeClipWithToast,
    renamingNewSequence,
    reportActiveClipChange,
    reportLiveStatus,
    reportMomentDone,
    reportMomentProgress,
    reportParticleCount,
    reportSoloTimeSave,
    retrySave,
    returnFromClipToSequence,
    runCommand,
    saveSceneArtStyle,
    sceneArtStyle,
    setCandidatePreview,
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
    setExamplePositionFor,
    setLayout,
    setSolo,
    showMarks,
    solo,
    soloTarget,
    subscribeParticleCount,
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
