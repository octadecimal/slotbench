import {
  openDocument,
  type AnimaticaDocument,
  type DocumentCommand,
  type DocumentState,
  type SceneStore,
} from "@slotbench/animatica-document";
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
  readonly runCommand: (command: DocumentCommand) => boolean;
  readonly reopenCount: () => number;
  readonly reopen: () => Promise<void>;
}

declare global {
  interface Window {
    __animatica?: AnimaticaHarness;
  }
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
  const [showMarks, setShowMarks] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [liveStatus, setLiveStatus] = useState<LivePictureStatus>({
    pictureErrors: [],
    canPlay: false,
    drawError: null,
  });
  const [thumbUrls, setThumbUrls] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );

  const renderCountRef = useRef(0);
  renderCountRef.current += 1;

  const liveRef = useRef<LivePictureController | null>(null);
  const docRef = useRef<AnimaticaDocument | null>(null);
  const generationRef = useRef(0);
  const pictureBytesRef = useRef<Map<string, Promise<Uint8Array>>>(new Map());
  const activeThumbUrlsRef = useRef<string[]>([]);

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
      const opened = await openDocument(store);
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
      setShowMarks(true);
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
  useEffect(() => {
    if (!activeDoc) return;
    return activeDoc.subscribe(() => {
      const nextState = activeDoc.read();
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
    }
    prevGenerationRef.current = currentGeneration;
    prevMotionSigRef.current = motionSig;
  }, [analysis, currentGeneration, docState]);

  // Load thumbnail blob URLs for items in the rail.
  const thumbIdsKey = useMemo(() => {
    if (!analysis) return "";
    const ids = new Set<string>();
    for (const item of analysis.items) {
      if (item.thumbnailId) ids.add(item.thumbnailId);
    }
    return [...ids].sort().join(",");
  }, [analysis]);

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

  // Escape clears selection globally (outside inputs).
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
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
      setSelection((prev) => (prev === null ? prev : null));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const setLayout = useCallback((next: LayoutName) => {
    setLayoutState(next);
  }, []);

  const select = useCallback(
    (next: SelectionTarget | null) => {
      setSelection((prev) => (sameSelection(prev, next) ? prev : next));
      if (next !== null) onSelectItem?.();
    },
    [onSelectItem],
  );

  const toggleMarks = useCallback(() => {
    setShowMarks((prev) => !prev);
  }, []);

  const togglePlaying = useCallback(() => {
    setPlaying((prev) => {
      const next = !prev;
      liveRef.current?.setPlaying(next);
      return next;
    });
  }, []);

  const registerLivePicture = useCallback(
    (controller: LivePictureController | null) => {
      liveRef.current = controller;
    },
    [],
  );

  const reportLiveStatus = useCallback((next: LivePictureStatus) => {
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

  const selectedItem = useMemo(
    () =>
      selection && analysis
        ? analysis.itemByKey(selectionKey(selection))
        : undefined,
    [analysis, selection],
  );

  const value = useMemo<StudioContextValue | null>(() => {
    if (!docState || !analysis) return null;
    const canPlay =
      analysis.hasAnyPlayableIdle &&
      liveStatus.drawError === null &&
      liveStatus.canPlay;
    return {
      sceneGeneration: currentGeneration,
      docState,
      analysis,
      layout: analysis.layout,
      setLayout,
      selection,
      selectedItem,
      select,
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
    };
  }, [
    analysis,
    currentGeneration,
    docState,
    liveStatus,
    loadPicture,
    onSelectItem,
    playing,
    registerLivePicture,
    reportLiveStatus,
    select,
    selectedItem,
    selection,
    setLayout,
    showMarks,
    thumbnailUrl,
    toggleMarks,
    togglePlaying,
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
