import { Button } from "@slotbench/ui/button";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { Brand } from "../brand";
import { browserStorage } from "../chat/panel/browser-storage";
import { GameOpenerContext } from "../chat/panel/open-game";
import type { GameOpener } from "../chat/panel/open-game";
import type { HomeChatSession } from "../chat/panel/session";
import { createChatSurface, useChatSources } from "../chat/panel/surface";
import { clearMemoryGenerationState } from "../runs/live-state";
import type { RunDraftIdentity } from "../runs/draft-identity";
import { createDraftRuns, DraftRunsProvider } from "../runs/draft-runs";
import type { DraftRuns, LinkRuns } from "../runs/draft-runs";
import { GenerationSelectionProvider } from "../runs/selection";
import { useSyncMotionAttribute } from "../preferences";
import type { TourController } from "../tour/controller";
import { cancelAllTourEphemeralJobs } from "../runs/ephemeral-jobs";
import { ConfirmDialog } from "../stage-kit/draft-confirm-dialog";
import { ConnectionStrip } from "../stage-kit/connection-strip";
import { ErrorState } from "@slotbench/ui/error-state";
import { TourHostContext } from "../stage-kit/signals";
import type { TourHostContextValue, TourLaunchId } from "../stage-kit/signals";
import { showToast, ToastHost } from "@slotbench/ui/toast";
import {
  sectionChangeIsAutomatic,
  selectAutomatically,
} from "../model/automatic-section";
import { createStudioDraft, useStudioValue } from "../model/draft";
import type { StudioDraft, StudioSelection } from "../model/draft";
import { ReturnIcon, StrokeIcon } from "../stage-kit/icons";
import {
  availableStages,
  isOnDemand,
  landingStage,
  readStage,
} from "../model/registry";
import type {
  OnDemand,
  Stage,
  StudioRegistry,
  StudioSource,
} from "../model/registry";
import { StudioSavedGameIdProvider } from "../stage-kit/saved-game-id";
import type { SavedDraft } from "../games/revision-client";
import type { GameCounts } from "../games/client";
import { PreviewViewer } from "../stage-kit/viewer";
import { onDemand, preloadWhenIdle } from "./on-demand";
import type { AccountGameContext } from "./account-top-bar";
import {
  HomeHeading,
  HomePrompt,
  HomeTourCard,
  HomeTemplates,
  useHomePhone,
} from "./home";
import { NewGameDialog } from "./new-game";
import {
  createStudioHistory,
  readEntry,
  readSection,
  sectionParam,
} from "./route";
import type { StudioEntry, StudioRoute } from "./route";
import { StudioShell } from "./shell";
import { ChatSlot } from "./shell/ask-studio";
import { useStudioShortcuts } from "./shell/use-shortcuts";
import { pendingTourBlockedMessage } from "./shell/actions";
import type { ShellAccountActions, StudioShellHandle } from "./shell";

const tourController = onDemand(
  async () => (await import("../tour/controller")).TourController,
);

function onDemandStages<Draft>(
  registry: StudioRegistry<Draft>,
): readonly OnDemand<unknown>[] {
  const stages: OnDemand<unknown>[] = [];
  for (const stage of availableStages(registry)) {
    const view = registry.editors[stage]?.View;
    if (view && isOnDemand(view)) stages.push(view);
  }
  if (registry.playtest && isOnDemand(registry.playtest))
    stages.push(registry.playtest);
  return stages;
}

/**
 * What an open draft's stages share. A tour has no list of runs to link and
 * opens no other game.
 */
function DraftProviders({
  runs,
  opener,
  ...selection
}: ComponentProps<typeof GenerationSelectionProvider> & {
  runs: DraftRuns;
  opener: GameOpener;
}) {
  return (
    <DraftRunsProvider value={runs}>
      <GameOpenerContext value={opener}>
        <GenerationSelectionProvider {...selection} />
      </GameOpenerContext>
    </DraftRunsProvider>
  );
}

interface OpenDraft<Draft> {
  id: string;
  source: StudioSource;
  draft: StudioDraft<Draft>;
  requested: Stage;
  /** Runs this draft made without a game, for its first save to link. */
  runs: DraftRuns;
  saved?: SavedDraft<Draft>;
  initialChat?: HomeChatSession;
}

/** A tour the member started, and where to return them when it ends. */
interface TourRequest {
  readonly launchId: TourLaunchId;
  readonly scrollY: number;
  readonly focus: HTMLElement | null;
}

interface ActiveTour<Draft> {
  readonly id: string;
  readonly Controller: typeof TourController;
  readonly launchId: TourLaunchId | null;
  readonly opened: OpenDraft<Draft>;
  readonly priorSurface: "chooser" | "draft";
  readonly priorScrollY: number;
  readonly priorFocus: HTMLElement | null;
}

export interface ArchivedDraftInfo {
  readonly gameId: string;
  readonly title: string;
  readonly archivedAt: number;
  readonly hasStudioDraft: boolean;
}

/**
 * The member chose a game to open. Runs before the game is requested, with the
 * button they used. The signal aborts once they choose something else.
 */
export type BeginOpening = (trigger: HTMLElement) => AbortSignal;

export interface PreviewPersistence<Draft> {
  load: (id: string, signal: AbortSignal) => Promise<SavedDraft<Draft>>;
  accessDenied: (error: unknown) => boolean;
  archived?: (error: unknown) => ArchivedDraftInfo | null;
  noDraft?: (error: unknown) => boolean;
  runDraftIdentity?: (draft: Draft) => Promise<RunDraftIdentity | null>;
  linkRuns?: LinkRuns;
  Chooser: ComponentType<{
    onOpening: BeginOpening;
    /** Returns to the draft open behind Home if it is this saved game. */
    returnToOpen?: (
      gameId: string,
      title: string,
      turn: AbortSignal,
    ) => boolean;
    /** Opens a loaded game, or asks first if that would drop edits. */
    open: (saved: SavedDraft<Draft>, turn: AbortSignal) => void;
    archivedDeepLink?: ArchivedDraftInfo | null;
    onClearArchivedDeepLink?: () => void;
    onCounts?: (counts: GameCounts) => void;
    startBlock?: ReactNode;
  }>;
  History: ComponentType<PreviewHistoryProps<Draft>>;
}

export interface PreviewHistoryProps<Draft> {
  draft: StudioDraft<Draft>;
  saved: SavedDraft<Draft> | undefined;
  name: string;
  /** `keepTitle` leaves the open game's name, which a save never changes. */
  attach: (saved: SavedDraft<Draft>, options?: { keepTitle: boolean }) => void;
  /** Renames the open game, if it is this one. Its saved draft stays. */
  retitle: (gameId: string, title: string) => void;
  onOpening: BeginOpening;
  open: (saved: SavedDraft<Draft>, turn: AbortSignal) => void;
  close: () => void;
}

const noRuns = createDraftRuns();
const unlinkedAlert =
  "Saved, but some results are not attached to this game yet. Studio will keep trying.";

function openDraft<Draft>(
  registry: StudioRegistry<Draft>,
  source: StudioSource,
  requested: Stage,
  unsaved = false,
): OpenDraft<Draft> {
  const initial = registry.decode(source.input());
  const modes = registry.modes(initial);
  return {
    id: crypto.randomUUID(),
    source,
    draft: createStudioDraft(initial, registry.decode, modes[0]?.id ?? "", {
      unsaved,
    }),
    requested,
    runs: createDraftRuns(),
  };
}

const preference = (key: string) => browserStorage(key, undefined, true);
const remember = (key: string, value: string | null) =>
  browserStorage(key, value, true);
const savedPosition = browserStorage;

function focusedElement(): HTMLElement | null {
  return document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null;
}

/** Where focus returns. A menu closes, so use the button that opened it. */
function lastingTrigger(trigger: HTMLElement): HTMLElement | null {
  const menu = trigger.closest('[role="dialog"][id]');
  return menu
    ? document.querySelector<HTMLElement>(`[aria-controls="${menu.id}"]`)
    : trigger;
}

/** Shows an address's section, or the stage's first one, in a new draft. */
function showSection<Draft>(
  { editors }: StudioRegistry<Draft>,
  draft: StudioDraft<Draft>,
  stage: Stage,
  param: string | null,
) {
  const sections = editors[stage]?.sections;
  const id = sections && readSection(sections.items, param);
  if (id && id !== sections.read(draft).get())
    selectAutomatically(sections, draft, id);
}

export function StudioHost<Draft>({
  registry,
  viewer,
  entryPath = "/",
  directPath,
  chooserAccount,
  shellAccount,
  releaseVersion,
  renderReleaseUpdate,
  persistence,
  covered = false,
  renderCovered,
}: {
  registry: StudioRegistry<Draft>;
  viewer: string;
  entryPath?: string;
  directPath?: string;
  chooserAccount?: (
    requestSignOut: (trigger: HTMLElement) => void,
  ) => ReactNode;
  shellAccount?: ShellAccountActions;
  releaseVersion?: ReactNode;
  renderReleaseUpdate?: (safe: boolean) => ReactNode;
  persistence?: PreviewPersistence<Draft>;
  /** Another page hides this one. */
  covered?: boolean;
  renderCovered?: (
    game?: AccountGameContext,
    requestWelcome?: () => void,
    requestSignOut?: (trigger?: HTMLElement | null) => void,
  ) => ReactNode;
}) {
  useSyncMotionAttribute();
  const key = `emotiona:studio-preview:${viewer}`;
  // Studio moves to its own path, but entries at the path it opened on, or at
  // the one an account page returns to, are still its own.
  const [ownPaths] = useState(() => ["/", entryPath, directPath]);
  const sourceKey = `${key}:source`;
  const nameKey = `${key}:name`;
  const conversationKey = `${key}:conversation`;
  useEffect(() => {
    void import("../chat/panel/conversation-storage").then(
      ({ pruneConversations }) => pruneConversations(viewer),
    );
  }, [viewer]);
  const available = availableStages(registry);
  const canEnter = available.length > 0 && registry.sources.length > 0;
  const stageKey = (source: StudioSource) => `${key}:stage:${source.id}`;
  /** The session's last start, under the name it was given. */
  function recentSource(): StudioSource | undefined {
    const id = preference(sourceKey);
    const source = [...registry.sources, registry.blankSource].find(
      (candidate) => candidate?.id === id,
    );
    const name = preference(nameKey);
    return source && name ? { ...source, name } : source;
  }
  const [opened, setOpened] = useState<OpenDraft<Draft> | null>(() => {
    const entry = readEntry();
    if (
      !canEnter ||
      entry.pathname !== entryPath ||
      !entry.opensDraft ||
      (persistence && entry.savedId !== null)
    )
      return null;
    const source = recentSource();
    if (!source) return null;
    const requested = landingStage(
      available,
      source.kind,
      entry.stage,
      readStage(preference(stageKey(source))),
    );
    if (!requested) return null;
    try {
      const next = openDraft(registry, source, requested);
      showSection(registry, next.draft, requested, entry.section);
      const id = preference(conversationKey);
      return id ? { ...next, id } : next;
    } catch {
      // A retired or invalid starter cannot resume.
      return null;
    }
  });
  const [surface, setSurface] = useState<"chooser" | "draft" | "tour">(
    opened ? "draft" : "chooser",
  );
  const homeActive = surface === "chooser" && !covered;
  const homeSources = useChatSources(homeActive && shellAccount !== undefined);
  const [homeChat] = useState(() => createChatSurface(true));
  useStudioShortcuts(homeSources !== null, { ask: () => homeChat.show(false) });
  const homePhone = useHomePhone();
  useLayoutEffect(() => {
    if (!homeActive) return;
    return () => {
      homeChat.dispose();
      homeChat.account = undefined;
      homeChat.place = undefined;
      homeChat.caret = undefined;
      homeChat.text.set("");
      homeChat.open.set(false);
      homeChat.expanded.set(false);
    };
  }, [homeActive, homeChat]);
  const [activeTour, setActiveTour] = useState<ActiveTour<Draft> | null>(null);
  const [tourRequest, setTourRequest] = useState<TourRequest | null>(null);
  const tourRequestRef = useRef<TourRequest | null>(null);
  const [sheetDock, setSheetDock] = useState<HTMLElement | null>(null);
  const [stickyHeight, setStickyHeight] = useState(0);
  const [pinToolbar, setPinToolbar] = useState(false);
  const sandboxRootRef = useRef<HTMLDivElement>(null);
  const tourShellRef = useRef<StudioShellHandle>(null);
  const draftShellRef = useRef<StudioShellHandle>(null);
  const pendingRestoreRef = useRef<{
    readonly scrollY: number;
    readonly focus: HTMLElement | null;
  } | null>(null);
  const [confirmExit, setConfirmExit] = useState(false);
  // The button that opened the New game chooser, while it is open.
  const [newGame, setNewGame] = useState<HTMLButtonElement | null>(null);
  const exitTrigger = useRef<HTMLButtonElement | null>(null);
  // Another game is ready to open, but the open draft has edits to lose.
  const [replacing, setReplacing] = useState<{
    readonly open: () => void;
  } | null>(null);
  const replaceTrigger = useRef<HTMLElement | null>(null);
  const replaceCanceled = useRef(false);
  // The control that opened the next draft goes with this one.
  const focusOpened = useRef(false);
  const [sourceError, setSourceError] = useState("");
  const [archivedLink, setArchivedLink] = useState<ArchivedDraftInfo | null>(
    null,
  );
  const [loadingSaved, setLoadingSaved] = useState(false);
  // The member's latest choice of where to go. Each one ends the one before, so
  // a game that loads later, or a question about edits, is dropped with it.
  const turn = useRef(new AbortController());
  // Counts Back and Forward between Home entries.
  const [homeMoves, setHomeMoves] = useState(0);
  const choiceHeading = useRef<HTMLHeadingElement>(null);
  const [route] = useState(createStudioHistory);
  const [gameCounts, setGameCounts] = useState<GameCounts | null>(null);
  const gameTotal = useRef(0);
  const stage = opened
    ? landingStage(available, opened.source.kind, opened.requested)
    : undefined;
  const draftId = opened?.id;
  const draftOpen = opened !== null;
  const lastStageKey = opened && stageKey(opened.source);
  const savedId = opened?.saved?.id;
  const savedVersion = opened?.saved?.version;
  const draftRuns = opened?.runs ?? noRuns;
  const linkingStuck = useStudioValue(draftRuns.stuck);
  const linkRuns = persistence?.linkRuns;
  useEffect(() => {
    if (savedId && linkRuns) return draftRuns.claim(viewer, savedId, linkRuns);
  }, [draftRuns, linkRuns, savedId, viewer]);
  useEffect(() => {
    if (savedVersion !== undefined) draftRuns.resume();
  }, [draftRuns, savedVersion]);

  // The ref changes at once, so a load that ends before React renders again
  // can't start a tour that was just canceled.
  const requestTour = useCallback((request: TourRequest | null) => {
    tourRequestRef.current = request;
    setTourRequest(request);
  }, []);
  const focusHome = useCallback(() => choiceHeading.current?.focus(), []);
  const cancelTourRequest = useCallback(() => requestTour(null), [requestTour]);

  const nextTurn = useCallback(() => {
    route.release();
    draftShellRef.current?.closeSignOut();
    turn.current.abort();
    turn.current = new AbortController();
    setLoadingSaved(false);
    requestTour(null);
    setConfirmExit(false);
    setReplacing(null);
    return turn.current;
  }, [requestTour, route]);

  // What is on screen now, for callbacks that finish after a later render.
  const view = useRef({ surface, opened });
  useLayoutEffect(() => {
    view.current = { surface, opened };
  }, [surface, opened]);

  // The stage last asked for, which can be ahead of the one React shows.
  const stageNow = useRef(stage);
  // An entry to write once the action that asked for it is over.
  const queued = useRef<"pushState" | "replaceState" | null>(null);
  // The entry the browser refused. The next one written catches up.
  const refused = useRef("");

  const writeRoute = useCallback(
    (
      next?: StudioRoute,
      method?: "pushState" | "replaceState",
      pathname?: string,
    ) => {
      queued.current = null;
      const written = route.write(next, method, pathname);
      refused.current = written ? "" : JSON.stringify(next);
    },
    [route],
  );

  const routeOf = useCallback(
    ({ id, draft, saved }: OpenDraft<Draft>, stage: Stage): StudioRoute => {
      const sections = registry.editors[stage]?.sections;
      return {
        stage,
        section:
          sections && sectionParam(sections.items, sections.read(draft).get()),
        draftId: id,
        savedId: saved?.id,
      };
    },
    [registry],
  );

  const writeQueued = useCallback(() => {
    const { surface, opened } = view.current;
    const stage = stageNow.current;
    const method = queued.current;
    if (method === "pushState") route.release();
    if (!method || route.held()) return;
    queued.current = null;
    if (surface !== "draft" || !opened || !stage) return;
    const next = routeOf(opened, stage);
    const entry = readEntry();
    writeRoute(
      next,
      entry.stage === next.stage && entry.section === (next.section ?? null)
        ? "replaceState"
        : method,
    );
  }, [route, routeOf, writeRoute]);

  /**
   * Shows the open draft's stage and section in the address. One action can
   * change both, in either order, so it is written once the action is over.
   */
  const queueRoute = useCallback(
    (method: "pushState" | "replaceState") => {
      if (queued.current !== "pushState") queued.current = method;
      queueMicrotask(writeQueued);
    },
    [writeQueued],
  );

  // A tour has its own draft, so its sections never reach the address.
  const watchedDraft = opened?.draft;
  useLayoutEffect(() => {
    if (!watchedDraft) return;
    const stops = Object.values(registry.editors).map((editor) =>
      editor.sections
        ?.read(watchedDraft)
        .subscribe(() =>
          queueRoute(sectionChangeIsAutomatic() ? "replaceState" : "pushState"),
        ),
    );
    return () => {
      for (const stop of stops) stop?.();
    };
  }, [queueRoute, registry, watchedDraft]);

  useEffect(() => {
    route.onEnd(() => {
      writeQueued();
      // Home waited to load the game its address names.
      const { surface, opened } = view.current;
      if (surface === "chooser" && !opened && readEntry().savedId !== null)
        setHomeMoves((moves) => moves + 1);
    });
    return () => {
      route.release();
      queued.current = null;
    };
  }, [route, writeQueued]);

  /**
   * Starts a turn on this screen. It wins over a game the address still names,
   * which has not opened if Home has nothing behind it.
   */
  const choose = useCallback(() => {
    const { surface, opened } = view.current;
    if (surface === "chooser" && !opened && readEntry().named) writeRoute();
    return nextTurn().signal;
  }, [nextTurn, writeRoute]);

  // The last game can leave from Home's list, so hand focus to the heading once
  // the confirmation that removed it has closed.
  const onCounts = useCallback((counts: GameCounts) => {
    const total = counts.active + counts.archived;
    if (gameTotal.current > 0 && total === 0)
      window.setTimeout(() => {
        if (view.current.surface === "chooser") choiceHeading.current?.focus();
      });
    gameTotal.current = total;
    setGameCounts((previous) =>
      previous?.active === counts.active &&
      previous.archived === counts.archived
        ? previous
        : counts,
    );
  }, []);

  /** Asks first if the open draft has edits that `open` would drop. */
  function replaceDraft(open: () => void) {
    const draft = view.current.opened?.draft;
    draft?.finishEdit();
    if (draft && (draft.dirty.get() || draft.pending.get()))
      setReplacing({ open });
    else open();
  }

  /** Opens a loaded game, at the stage and section an address names, if any. */
  function openSaved(saved: SavedDraft<Draft>, address?: StudioEntry) {
    const source: StudioSource = {
      id: saved.id,
      name: saved.title,
      label: saved.title,
      kind: "custom",
      input: () => saved.value,
    };
    const requested = landingStage(
      available,
      source.kind,
      address?.stage,
      readStage(savedPosition(stageKey(source))),
    );
    if (!requested) return;
    const next = { ...openDraft(registry, source, requested), saved };
    if (address) showSection(registry, next.draft, requested, address.section);
    const stored = savedPosition(`${key}:selection:${saved.id}`);
    if (stored) {
      const [kind, id] = stored.split("\n");
      if (kind && id) next.draft.select({ kind, id });
    }
    replaceDraft(() => {
      writeRoute(
        routeOf(next, requested),
        address ? "replaceState" : "pushState",
      );
      setOpened(next);
      setSourceError("");
      setArchivedLink(null);
      setSurface("draft");
    });
  }

  /** Opens a loaded game, unless the member has since chosen something else. */
  function openLoaded(saved: SavedDraft<Draft>, chosen: AbortSignal) {
    if (!chosen.aborted) openSaved(saved);
  }

  /** Shows the draft left open behind Home again. Nothing loads. */
  function returnToDraft(title?: string) {
    if (!opened || !stage) return;
    choose();
    writeRoute(routeOf(opened, stage), "pushState");
    setSourceError("");
    // Home may have renamed the game while its draft was open.
    if (opened.saved && title && title !== opened.saved.title)
      setOpened({
        ...opened,
        saved: { ...opened.saved, title },
        source: { ...opened.source, name: title, label: title },
      });
    setSurface("draft");
  }

  function onOpening(trigger: HTMLElement) {
    replaceTrigger.current = lastingTrigger(trigger);
    return choose();
  }

  const restoreSaved = useEffectEvent(openSaved);
  useEffect(() => {
    const { pathname, savedId: id } = readEntry();
    if (
      !persistence ||
      surface !== "chooser" ||
      draftOpen ||
      !ownPaths.includes(pathname) ||
      !id ||
      route.held()
    )
      return;
    const load = nextTurn();
    setLoadingSaved(true);
    void persistence.load(id, load.signal).then(
      (saved) => {
        if (load.signal.aborted) return;
        setLoadingSaved(false);
        const entry = readEntry();
        if (entry.savedId === id) restoreSaved(saved, entry);
      },
      (error: unknown) => {
        if (load.signal.aborted) return;
        setLoadingSaved(false);
        const archived = persistence.archived?.(error) ?? null;
        if (archived) {
          setArchivedLink(archived);
          setSourceError("");
          return;
        }
        // Retrying such a link can't succeed, so drop it from the URL.
        const denied = persistence.accessDenied(error);
        if (denied || persistence.noDraft?.(error)) {
          writeRoute();
          setArchivedLink(null);
          setSourceError(
            !denied && error instanceof Error
              ? error.message
              : "This Lines draft is unavailable for the current account.",
          );
          return;
        }
        setArchivedLink(null);
        setSourceError(
          error instanceof Error
            ? error.message
            : "This Lines draft could not be opened.",
        );
      },
    );
    return () => {
      load.abort();
      setLoadingSaved(false);
    };
  }, [
    persistence,
    ownPaths,
    surface,
    draftOpen,
    homeMoves,
    nextTurn,
    route,
    writeRoute,
  ]);

  useEffect(() => {
    if (!savedId || !opened) return;
    const selection = opened.draft.selection;
    function store(value: StudioSelection | null) {
      savedPosition(
        `${key}:selection:${savedId}`,
        value ? `${value.kind}\n${value.id}` : null,
      );
    }
    store(selection.get());
    return selection.subscribe(() => store(selection.get()));
  }, [opened, key, savedId]);

  useLayoutEffect(() => {
    const restore = pendingRestoreRef.current;
    if (restore && surface !== "tour") {
      pendingRestoreRef.current = null;
      window.scrollTo(0, restore.scrollY);
      // A tour started on an account page has lost its button by now.
      const stored = restore.focus;
      const target =
        stored?.isConnected && stored !== document.body
          ? stored
          : surface === "chooser"
            ? choiceHeading.current
            : document.querySelector<HTMLElement>(
                '.studio-shell-top [data-tour="help-trigger"], .studio-shell-ptop button[aria-label="More"]',
              );
      target?.focus({ preventScroll: true });
      return;
    }
    if (surface === "draft" && window.scrollY > 0) window.scrollTo(0, 0);
    if (surface === "chooser") choiceHeading.current?.focus();
  }, [surface]);

  useLayoutEffect(() => {
    stageNow.current = stage;
    if (surface !== "draft" || !stage || !opened || !lastStageKey) return;
    remember(lastStageKey, stage);
    if (opened.saved) savedPosition(lastStageKey, stage);
    const next = routeOf(opened, stage);
    if (route.held()) queueRoute("replaceState");
    else if (!queued.current && refused.current !== JSON.stringify(next))
      writeRoute(next);
  }, [
    surface,
    stage,
    opened,
    lastStageKey,
    queueRoute,
    route,
    routeOf,
    writeRoute,
  ]);

  const endTour = useCallback(() => {
    void cancelAllTourEphemeralJobs();
    clearMemoryGenerationState(viewer);
    setSheetDock(null);
    setPinToolbar(false);
    setActiveTour((current) => {
      if (!current) return null;
      pendingRestoreRef.current = {
        scrollY: current.priorScrollY,
        focus: current.priorFocus,
      };
      setSurface(current.priorSurface);
      return null;
    });
  }, [viewer]);

  const keepTourSandbox = useCallback(() => {
    setSheetDock(null);
    setPinToolbar(false);
    setActiveTour((current) =>
      current ? { ...current, launchId: null } : null,
    );
  }, []);

  const returnToWelcomeFromTour = useCallback(() => {
    void cancelAllTourEphemeralJobs();
    clearMemoryGenerationState(viewer);
    setSheetDock(null);
    setPinToolbar(false);
    setActiveTour((current) => {
      if (!current) return null;
      if (current.priorSurface === "draft" && opened) {
        if (opened.draft.dirty.get() || opened.draft.pending.get()) {
          pendingRestoreRef.current = {
            scrollY: current.priorScrollY,
            focus: current.priorFocus,
          };
          setSurface("draft");
          setConfirmExit(true);
          return null;
        }
        writeRoute();
        setConfirmExit(false);
        setSourceError("");
        setOpened(null);
        setSurface("chooser");
        return null;
      }
      pendingRestoreRef.current = {
        scrollY: current.priorScrollY,
        focus: current.priorFocus,
      };
      setSurface(current.priorSurface);
      return null;
    });
  }, [opened, viewer, writeRoute]);

  function tourBlocked() {
    if (surface !== "draft" || !opened?.draft.pending.get()) return false;
    setSourceError(pendingTourBlockedMessage(opened.draft.pendingEdit.get()));
    return true;
  }

  // The live tour opens on Export, where its first step shows Playtest.
  function tourLandingStage(source: StudioSource, launchId: TourLaunchId) {
    return landingStage(
      available,
      source.kind,
      launchId === "quick" ? "export" : "game",
    );
  }

  function openTour(
    { launchId, scrollY, focus }: TourRequest,
    Controller: typeof TourController,
  ) {
    const tourSource = registry.tourSource;
    if (!tourSource || tourBlocked()) return;
    const requested = tourLandingStage(tourSource, launchId);
    if (!requested) return;
    try {
      clearMemoryGenerationState(viewer);
      const sandboxDraft = openDraft(registry, tourSource, requested);
      setSourceError("");
      setSheetDock(null);
      setPinToolbar(false);
      setActiveTour({
        id: crypto.randomUUID(),
        Controller,
        launchId,
        opened: sandboxDraft,
        priorSurface: surface === "draft" ? "draft" : "chooser",
        priorScrollY: scrollY,
        // A control that is gone when the tour ends gives way to Studio's own.
        priorFocus: focus,
      });
      setSurface("tour");
    } catch {
      setSourceError("The tour sandbox could not be initialized.");
    }
  }

  const startTour = useCallback(
    (launchId: TourLaunchId, launcher?: HTMLElement | null) => {
      const tourSource = registry.tourSource;
      if (!tourSource || available.length === 0 || tourBlocked()) return;
      const requested = tourLandingStage(tourSource, launchId);
      if (!requested) return;
      if (surface === "tour" && activeTour) {
        if (launchId === "full" || launchId === "quick") {
          void cancelAllTourEphemeralJobs();
          clearMemoryGenerationState(viewer);
          setSheetDock(null);
          setPinToolbar(false);
          const fresh = openDraft(registry, tourSource, requested);
          setActiveTour({
            ...activeTour,
            id: crypto.randomUUID(),
            launchId,
            opened: fresh,
          });
          return;
        }
        setActiveTour({ ...activeTour, launchId });
        return;
      }
      // The game Home's address names still loads once the tour ends.
      nextTurn();
      // Back ends the tour on this entry, so it has to be told from the others.
      route.mark();
      const request = {
        launchId,
        scrollY: window.scrollY,
        focus: launcher ?? focusedElement(),
      };
      setSourceError("");
      const Controller = tourController.loaded();
      if (Controller && onDemandStages(registry).every((view) => view.loaded()))
        openTour(request, Controller);
      else requestTour(request);
    },
    [
      activeTour,
      available,
      nextTurn,
      opened,
      registry,
      requestTour,
      surface,
      viewer,
    ],
  );

  const finishTourRequest = useEffectEvent(
    (request: TourRequest, Controller: typeof TourController | null) => {
      if (tourRequestRef.current !== request) return;
      requestTour(null);
      if (Controller) openTour(request, Controller);
      else
        setSourceError(
          surface === "draft"
            ? "The tour couldn't load. Save your game, then try again or reload."
            : "The tour couldn't load. Try again, or reload the page.",
        );
    },
  );
  // Everything the tour shows loads before it replaces the current screen.
  useEffect(() => {
    if (!tourRequest) return;
    let stopped = false;
    void Promise.all([
      tourController.load(),
      ...onDemandStages(registry).map((view) => view.load()),
    ]).then(
      ([Controller]) => {
        if (!stopped) finishTourRequest(tourRequest, Controller);
      },
      () => {
        if (!stopped) finishTourRequest(tourRequest, null);
      },
    );
    return () => {
      stopped = true;
    };
  }, [registry, tourRequest]);

  useEffect(() => {
    if (covered) requestTour(null);
  }, [covered, requestTour]);

  useEffect(() => {
    if (draftOpen) return preloadWhenIdle(onDemandStages(registry));
  }, [draftOpen, registry]);

  useLayoutEffect(() => {
    if (!focusOpened.current) return;
    focusOpened.current = false;
    draftShellRef.current?.focusHeading();
  }, [draftId]);

  const onPopState = useEffectEvent(() => {
    if (route.arrived()) return;
    if (surface === "tour") {
      route.stay();
      endTour();
      return;
    }
    if (draftShellRef.current?.holdsPendingSheet()) {
      route.stay();
      return;
    }
    const entry = readEntry();
    // A reload gives the draft a new ID, so its older entries match by game.
    if (
      opened &&
      (entry.draftId === opened.id
        ? entry.stage
        : savedId && entry.savedId === savedId)
    ) {
      const { draft } = opened;
      const requested = landingStage(
        available,
        opened.source.kind,
        entry.stage,
        opened.requested,
      );
      const sections = requested && registry.editors[requested]?.sections;
      const section = sections && readSection(sections.items, entry.section);
      let moved = section !== sections?.read(draft).get();
      if (moved && draft.pending.get()) {
        if (surface === "draft") {
          route.stay();
          const edit = draft.pendingEdit.get();
          showToast({
            status: "attention",
            message: `Apply or discard the unapplied ${edit ? `${edit.name} edit` : "edit"} first.`,
          });
          return;
        }
        // Home can't show the edit, so open its section and not the entry's.
        moved = false;
      }
      nextTurn();
      setNewGame(null);
      draft.finishEdit();
      route.adopt();
      if (moved || requested !== stage) draftShellRef.current?.showEntry();
      if (moved && sections && section)
        selectAutomatically(sections, draft, section);
      if (requested) {
        stageNow.current = requested;
        writeRoute(routeOf(opened, requested));
        setOpened({ ...opened, requested });
      }
      setSurface("draft");
      return;
    }
    nextTurn();
    setNewGame(null);
    opened?.draft.finishEdit();
    route.adopt();
    setArchivedLink(null);
    setHomeMoves((moves) => moves + 1);
    if (surface === "chooser" && !covered) choiceHeading.current?.focus();
    const ownPath = ownPaths.includes(entry.pathname);
    if (!opened && persistence && entry.savedId && ownPath) {
      // Home loads the game this entry names.
      setSourceError("");
      return;
    }
    if (surface === "draft") setSourceError("");
    if (entry.draftId || (ownPath && entry.named)) writeRoute();
    setSurface("chooser");
  });

  useEffect(() => {
    if (!canEnter && !draftId) return;
    const onPop = () => onPopState();
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [canEnter, draftId]);

  function start(
    source: StudioSource,
    trigger: HTMLElement,
    {
      reopen = false,
      unsaved = false,
      opened: onOpened,
      initialChat,
    }: {
      reopen?: boolean;
      /** Nothing else holds this game, so leaving it asks first. */
      unsaved?: boolean;
      opened?: (() => void) | undefined;
      initialChat?: HomeChatSession | undefined;
    } = {},
  ) {
    const requested = landingStage(
      available,
      source.kind,
      undefined,
      reopen ? readStage(preference(stageKey(source))) : undefined,
    );
    if (!requested) return;
    choose();
    try {
      const fresh = openDraft(registry, source, requested, unsaved);
      const rememberedId = reopen ? preference(conversationKey) : null;
      const next = {
        ...fresh,
        id: rememberedId ?? fresh.id,
        ...(initialChat && { initialChat }),
      };
      replaceTrigger.current = trigger;
      replaceDraft(() => {
        onOpened?.();
        focusOpened.current = view.current.surface === "draft";
        remember(sourceKey, source.id);
        remember(nameKey, source.name);
        remember(conversationKey, next.id);
        writeRoute(routeOf(next, requested), "pushState", directPath);
        setSourceError("");
        setArchivedLink(null);
        setOpened(next);
        setSurface("draft");
      });
    } catch {
      setSourceError("This starting draft could not be validated.");
    }
  }

  /** The chat opens a starter, or a game it described, which only it holds. */
  const gameOpener: GameOpener = {
    starters: registry.sources,
    ...(opened && {
      conversation: { owner: viewer, draft: opened.id, game: savedId },
    }),
    ...(opened?.initialChat && { initialChat: opened.initialChat }),
    open: (source, trigger, onOpened, initialChat) =>
      start(source, trigger, {
        unsaved: !registry.sources.includes(source),
        opened: onOpened,
        initialChat,
      }),
  };

  function exit() {
    choose();
    writeRoute();
    setSurface("chooser");
    setSourceError("");
    setOpened(null);
  }

  function requestExit(trigger?: HTMLButtonElement) {
    choose();
    opened?.draft.finishEdit();
    if (opened && (opened.draft.dirty.get() || opened.draft.pending.get())) {
      exitTrigger.current = trigger ?? null;
      setConfirmExit(true);
    } else exit();
  }

  /** Signs out from Home. The shell hidden behind it asks if it has edits. */
  function requestSignOut(trigger?: HTMLElement | null) {
    choose();
    if (draftShellRef.current) draftShellRef.current.requestSignOut(trigger);
    else shellAccount?.onSignOut();
  }

  const unsavedBehind = opened && !opened.saved ? opened.source : undefined;
  const recent =
    surface === "chooser" ? (unsavedBehind ?? recentSource()) : undefined;
  const quickStart = registry.tourSource
    ? registry.sources.find((source) => source.kind === "quick")
    : undefined;
  const startingSources = registry.sources.filter(
    (source) => source !== quickStart,
  );
  const newGameChoices = registry.blankSource
    ? [...startingSources, registry.blankSource]
    : startingSources;
  const newGameSource =
    startingSources.find((source) => source.kind === "template") ??
    startingSources[0];
  const showDraft = surface === "draft";
  const showTour = surface === "tour" && activeTour !== null;
  // Home and a tour started there hide the draft, so an account page over them
  // says nothing about it.
  const draftIsContext =
    showDraft || (showTour && activeTour.priorSurface === "draft");
  const requestWelcomeFromAccount = showTour
    ? returnToWelcomeFromTour
    : showDraft
      ? requestExit
      : undefined;
  const tourStage = activeTour
    ? landingStage(
        available,
        activeTour.opened.source.kind,
        activeTour.opened.requested,
      )
    : undefined;
  const liveTourLoading = tourRequest?.launchId === "quick";
  const emptyLibrary =
    gameCounts !== null && gameCounts.active + gameCounts.archived === 0;
  // Home stays mounted under a tour started from it. Each new list reads its
  // counts again, so nothing from the last visit is shown or compared.
  const chooserShown =
    surface === "chooser" || activeTour?.priorSurface === "chooser";
  if (!chooserShown && gameCounts !== null) setGameCounts(null);
  useLayoutEffect(() => {
    if (!chooserShown) gameTotal.current = 0;
  }, [chooserShown]);
  const SavedChooser = persistence?.Chooser;
  const SavedHistory = persistence?.History;
  const previewRefreshSafe = surface === "chooser" && !opened && !loadingSaved;
  const tourHostValue = useMemo<TourHostContextValue | null>(
    () =>
      registry.tourSource
        ? {
            active: showTour,
            loading: tourRequest !== null,
            launchId: activeTour?.launchId ?? null,
            startTour,
            endTour,
            setSheetDock,
            stickyHeight,
            setStickyHeight,
            pinToolbar,
            setPinToolbar,
          }
        : null,
    [
      activeTour?.launchId,
      endTour,
      pinToolbar,
      registry.tourSource,
      showTour,
      startTour,
      stickyHeight,
      tourRequest,
    ],
  );

  const discardTitle = savedId
    ? "Discard unsaved changes?"
    : "Discard session-only changes?";
  const openedDraft = opened?.draft;
  const runDraftIdentity = persistence?.runDraftIdentity;
  const resolveCurrentDraft = useMemo(() => {
    if (!openedDraft || !runDraftIdentity) return undefined;
    return async (signal: AbortSignal): Promise<RunDraftIdentity | null> => {
      const identity = await runDraftIdentity(openedDraft.revision.get().value);
      return signal.aborted ? null : identity;
    };
  }, [openedDraft, runDraftIdentity]);

  const startBlock = (
    <div className="studio-home-start">
      {startingSources.length > 1 && (
        <HomeTemplates
          sources={startingSources}
          onStart={start}
          persistent={Boolean(persistence)}
        />
      )}
      {registry.tourSource && (
        <HomeTourCard
          busy={liveTourLoading}
          onTour={(launcher) => startTour("quick", launcher)}
          quickStart={quickStart}
          onStart={start}
        />
      )}
    </div>
  );
  const activeGames = gameCounts?.active ?? 0;
  const title = (
    <h1 key="title" ref={choiceHeading} tabIndex={-1}>
      Your games
    </h1>
  );
  const subtitle = (
    <p key="subtitle" className={emptyLibrary ? "studio-home-lead" : undefined}>
      {emptyLibrary
        ? "No saved games yet. Start from a template, or watch the live tour."
        : activeGames
          ? `${activeGames} ${activeGames === 1 ? "game" : "games"} · pick up where you left off, or start from a template.`
          : "Pick up where you left off, or start from a template."}
    </p>
  );
  const reopen = recent && (
    <Button
      key="reopen"
      variant="secondary"
      className="studio-home-reopen"
      type="button"
      onClick={(event) =>
        unsavedBehind
          ? returnToDraft()
          : start(recent, event.currentTarget, { reopen: true })
      }
    >
      <ReturnIcon /> Reopen draft
    </Button>
  );
  const newButton = newGameSource && (
    <Button
      key="new"
      variant="primary"
      className="studio-home-new"
      type="button"
      onClick={(event) => {
        if (newGameChoices.length === 1) {
          start(newGameSource, event.currentTarget);
          return;
        }
        choose();
        setNewGame(event.currentTarget);
      }}
    >
      <StrokeIcon size={16}>
        <path d="M12 5v14m-7-7h14" />
      </StrokeIcon>
      {newGameChoices.length > 1 ? "New game" : newGameSource.label}
    </Button>
  );
  return (
    <TourHostContext.Provider value={tourHostValue}>
      {renderReleaseUpdate?.(previewRefreshSafe)}
      {covered &&
        surface === "chooser" &&
        renderCovered?.(undefined, undefined, requestSignOut)}
      {tourRequest && (
        <p className="studio-preview-sr-only" role="status">
          Loading the tour…
        </p>
      )}
      {opened && (
        <div hidden={!showDraft} inert={!showDraft}>
          <DraftProviders
            key={viewer}
            opener={gameOpener}
            runs={draftRuns}
            owner={viewer}
            draftScopeKey={opened.id}
            savedGameId={savedId}
            resolveCurrentDraft={resolveCurrentDraft}
          >
            <PreviewViewer.Provider value={viewer}>
              <StudioSavedGameIdProvider gameId={savedId}>
                <StudioShell
                  ref={draftShellRef}
                  key={opened.id}
                  available={available}
                  draft={opened.draft}
                  registry={registry}
                  source={opened.source}
                  stage={stage}
                  visible={showDraft && !covered}
                  focusCover={focusHome}
                  {...(renderCovered &&
                    draftIsContext && {
                      renderCovered: (game) =>
                        renderCovered(game, requestWelcomeFromAccount),
                    })}
                  onOpenPlaytest={cancelTourRequest}
                  onStage={(requested) => {
                    if (requested === stage) return;
                    stageNow.current = requested;
                    queueRoute("pushState");
                    setOpened({ ...opened, requested });
                  }}
                  savedHistory={
                    SavedHistory &&
                    showDraft && (
                      <SavedHistory
                        draft={opened.draft}
                        name={opened.source.name}
                        saved={opened.saved}
                        attach={(saved, options) => {
                          setOpened((current) => {
                            if (current?.id !== opened.id) return current;
                            // Read here: a rename may not have rendered yet.
                            const title =
                              options?.keepTitle &&
                              current.saved?.id === saved.id
                                ? current.saved.title
                                : saved.title;
                            return {
                              ...current,
                              saved: { ...saved, title },
                              source: {
                                ...current.source,
                                id: saved.id,
                                name: title,
                                label: title,
                              },
                            };
                          });
                        }}
                        retitle={(gameId, title) => {
                          setOpened((current) =>
                            current?.saved?.id === gameId
                              ? {
                                  ...current,
                                  saved: { ...current.saved, title },
                                  source: {
                                    ...current.source,
                                    name: title,
                                    label: title,
                                  },
                                }
                              : current,
                          );
                        }}
                        onOpening={onOpening}
                        open={openLoaded}
                        close={() => {
                          // Another draft may have opened while this one was
                          // archived or deleted.
                          const now = view.current;
                          if (now.opened?.id !== opened.id) return;
                          setOpened(null);
                          setReplacing(null);
                          if (now.surface === "chooser") return;
                          writeRoute();
                          if (now.surface === "draft") {
                            nextTurn();
                            setSurface("chooser");
                            return;
                          }
                          // The tour goes on, and ends on Home.
                          setActiveTour((tour) =>
                            tour?.priorSurface === "draft"
                              ? {
                                  ...tour,
                                  priorSurface: "chooser",
                                  priorScrollY: 0,
                                  priorFocus: null,
                                }
                              : tour,
                          );
                        }}
                      />
                    )
                  }
                  onExit={requestExit}
                  exitLabel="Studio home"
                  {...(shellAccount !== undefined && {
                    account: shellAccount,
                  })}
                  {...(releaseVersion !== undefined && { releaseVersion })}
                  saved={savedId !== undefined}
                  alert={sourceError || (linkingStuck ? unlinkedAlert : "")}
                  onDismissAlert={() => {
                    if (sourceError) setSourceError("");
                    else draftRuns.dismiss();
                  }}
                />
              </StudioSavedGameIdProvider>
            </PreviewViewer.Provider>
          </DraftProviders>
          <ConfirmDialog
            open={showDraft && confirmExit}
            title={discardTitle}
            description="Returning to Studio home clears unsaved changes in this tab."
            confirmLabel="Discard and return"
            confirmTone="danger"
            onCancel={() => setConfirmExit(false)}
            onConfirm={exit}
            onCloseAutoFocus={(event) => {
              const trigger = exitTrigger.current;
              exitTrigger.current = null;
              if (
                trigger?.isConnected &&
                !trigger.closest("[hidden], [inert]")
              ) {
                event.preventDefault();
                trigger.focus();
                return;
              }
              const candidates = document.querySelectorAll<HTMLElement>(
                '.studio-shell-gsw, .studio-shell-ptop button[aria-label="More"]',
              );
              const target =
                Array.from(candidates).find(
                  (el) =>
                    el.isConnected &&
                    !el.closest("[hidden]") &&
                    !el.closest("[data-tour-sandbox]"),
                ) ?? candidates[0];
              if (target) {
                event.preventDefault();
                target.focus();
              }
            }}
          />
        </div>
      )}

      {/* Home hides the draft, so ask from outside it. */}
      <ConfirmDialog
        open={replacing !== null && !covered}
        title={discardTitle}
        description="Opening another game clears unsaved changes in this tab."
        confirmLabel="Discard and open"
        confirmTone="danger"
        onCancel={() => {
          replaceCanceled.current = true;
          setReplacing(null);
        }}
        onConfirm={() => {
          setReplacing(null);
          replacing?.open();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const trigger = replaceCanceled.current && replaceTrigger.current;
          replaceCanceled.current = false;
          if (
            trigger &&
            trigger.isConnected &&
            trigger !== document.body &&
            !trigger.matches(":disabled") &&
            !trigger.closest("[hidden], [inert]")
          )
            trigger.focus();
          else if (view.current.surface === "chooser")
            choiceHeading.current?.focus();
          // The dialog held focus while the draft it opened first took it.
          else draftShellRef.current?.focusHeading();
        }}
      />

      {showTour && activeTour && (
        <div ref={sandboxRootRef} data-tour-sandbox="true">
          <GenerationSelectionProvider
            key={`tour:${activeTour.id}`}
            owner={viewer}
            storage="memory"
          >
            <PreviewViewer.Provider value={viewer}>
              <StudioShell
                key={activeTour.id}
                ref={tourShellRef}
                sandbox
                available={available}
                draft={activeTour.opened.draft}
                protectedDraft={opened?.draft}
                protectedSaved={Boolean(opened?.saved)}
                registry={registry}
                source={activeTour.opened.source}
                stage={tourStage}
                visible={!covered}
                {...(!draftIsContext &&
                  renderCovered && {
                    renderCovered: (game) =>
                      renderCovered(game, returnToWelcomeFromTour),
                  })}
                onStage={(requested) => {
                  setActiveTour((current) =>
                    current
                      ? {
                          ...current,
                          opened: { ...current.opened, requested },
                        }
                      : current,
                  );
                }}
                onExit={endTour}
                onGoToWelcome={returnToWelcomeFromTour}
                exitLabel={
                  activeTour.launchId === null ? "Exit sandbox" : "End tour"
                }
                {...(shellAccount !== undefined && { account: shellAccount })}
                {...(releaseVersion !== undefined && { releaseVersion })}
              />
              {activeTour.launchId !== null && (
                <activeTour.Controller
                  launchId={activeTour.launchId}
                  covered={covered}
                  draft={activeTour.opened.draft}
                  canonicalDraft={() =>
                    registry.decode(activeTour.opened.source.input())
                  }
                  stage={tourStage}
                  setStage={(requested) => {
                    setActiveTour((current) =>
                      current
                        ? {
                            ...current,
                            opened: { ...current.opened, requested },
                          }
                        : current,
                    );
                  }}
                  sandboxRootRef={sandboxRootRef}
                  sheetDock={sheetDock}
                  stickyHeight={stickyHeight}
                  setPinToolbar={setPinToolbar}
                  onLaunchChange={(nextLaunchId) => startTour(nextLaunchId)}
                  onEnd={endTour}
                  hasPersonalGame={
                    activeTour.priorSurface === "draft" && opened !== null
                  }
                  openPlaytest={(options) =>
                    tourShellRef.current?.openPlaytest(options)
                  }
                  onPlaytestSandbox={() => {
                    keepTourSandbox();
                    // The last steps edit the draft, so ask for the verified pool.
                    tourShellRef.current?.openPlaytest({
                      fromStage: tourStage ?? "game",
                      source: "final",
                    });
                  }}
                  onKeepSandbox={keepTourSandbox}
                  onReturnToWelcome={returnToWelcomeFromTour}
                />
              )}
            </PreviewViewer.Provider>
          </GenerationSelectionProvider>
        </div>
      )}

      {/* Keep the loaded list and its height so returning never waits for a
          second saved-games request or scrolls again after user input. */}
      {chooserShown && (
        <div
          className="studio-welcome-shell"
          hidden={showTour}
          inert={showTour}
        >
          <header className="studio-header studio-welcome-header">
            <div className="studio-home-container header-content">
              <Brand />
              {(releaseVersion || chooserAccount) && (
                <nav className="account-nav" aria-label="Account">
                  {releaseVersion}
                  {chooserAccount?.(requestSignOut)}
                </nav>
              )}
            </div>
          </header>
          {!covered && !showTour && (
            <ConnectionStrip hostClassName="studio-container" />
          )}
          <main className="studio-preview studio-home studio-home-container">
            <HomeHeading
              title={title}
              subtitle={subtitle}
              reopen={reopen}
              prompt={
                homeSources && <HomePrompt key="prompt" surface={homeChat} />
              }
              newButton={newButton}
            />
            {sourceError && <ErrorState title={sourceError} />}
            {SavedChooser ? (
              <SavedChooser
                onOpening={onOpening}
                returnToOpen={(gameId, title, chosen) => {
                  if (
                    chosen.aborted ||
                    view.current.opened?.saved?.id !== gameId
                  )
                    return false;
                  returnToDraft(title);
                  return true;
                }}
                open={openLoaded}
                onCounts={onCounts}
                startBlock={startBlock}
                archivedDeepLink={archivedLink}
                onClearArchivedDeepLink={() => {
                  setArchivedLink(null);
                  // The member may have opened another game by now.
                  const { surface, opened } = view.current;
                  if (surface === "chooser" && !opened) writeRoute();
                }}
              />
            ) : (
              startBlock
            )}
            <footer className="studio-preview-start-footer">
              <div className="studio-welcome-footer-meta">
                <p className="studio-welcome-copyright">
                  © 2027{" "}
                  <a
                    href="https://www.octadecimal.com"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Dylan Heyes
                  </a>
                  <span aria-hidden="true"> · </span>
                  <a
                    href="https://github.com/octadecimal/slotbench/blob/main/LICENSE"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Noncommercial License
                  </a>
                </p>
                <a className="studio-home-verify" href="/verify">
                  Verify an archive offline
                </a>
              </div>
              <a
                className="studio-upshot-badge"
                href="https://www.upshot-plugin.com"
                target="_blank"
                rel="noopener noreferrer"
                title="Built with Upshot — www.upshot-plugin.com"
              >
                <span className="studio-upshot-badge-left">
                  <svg
                    className="studio-upshot-badge-mark"
                    viewBox="0 0 512 512"
                    aria-hidden="true"
                  >
                    <rect
                      width="512"
                      height="512"
                      rx="112"
                      fill="var(--color-install-background)"
                    />
                    <rect
                      x="6"
                      y="6"
                      width="500"
                      height="500"
                      rx="106"
                      fill="none"
                      stroke="var(--color-install-frame)"
                      strokeWidth="14"
                    />
                    <path
                      d="M168 214V298a88 88 0 0 0 176 0V172"
                      fill="none"
                      stroke="var(--color-install-mark)"
                      strokeWidth="40"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                    <circle
                      cx="344"
                      cy="158"
                      r="56"
                      fill="var(--color-install-background)"
                    />
                    <circle
                      cx="344"
                      cy="158"
                      r="42"
                      fill="var(--color-install-sun)"
                    />
                  </svg>
                  <span className="studio-upshot-badge-stack">
                    <span className="studio-upshot-badge-eyebrow">
                      Built with
                    </span>
                    <span className="studio-upshot-badge-name">Upshot</span>
                  </span>
                </span>
                <span className="studio-upshot-badge-right">
                  <span>upshot-plugin.com</span>
                  <span
                    className="studio-upshot-badge-arrow"
                    aria-hidden="true"
                  >
                    ↗
                  </span>
                </span>
              </a>
            </footer>
          </main>
          {homeSources && (
            <div className="studio-preview studio-home-chat">
              <GameOpenerContext value={gameOpener}>
                <ChatSlot
                  surface={homeChat}
                  draft={null}
                  phone={homePhone}
                  sources={homeSources}
                />
              </GameOpenerContext>
            </div>
          )}
          {!showTour && <ToastHost />}
          {newGame && newGameSource && surface === "chooser" && !covered && (
            <NewGameDialog
              sources={newGameChoices}
              initial={newGameSource}
              opener={newGame}
              onCancel={() => setNewGame(null)}
              onCreate={(source, name) => {
                setNewGame(null);
                start({ ...source, name }, newGame);
              }}
            />
          )}
        </div>
      )}
    </TourHostContext.Provider>
  );
}
