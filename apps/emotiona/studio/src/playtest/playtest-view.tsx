import { Button, buttonClassName } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { readNaturalEvidence } from "../runs/natural-evidence";
import {
  GenerationRequestError,
  formatRoundFailureMessage,
  readGenerationInput,
} from "../runs/client";
import type { GenerationReport } from "../runs/report";
import {
  useGenerationSelection,
  type SavedGenerationRun,
} from "../runs/selection";
import { scaledMotionMs } from "../grid-motion";
import { useDisplayFormatters } from "../preferences/format";
import { useReducedMotion } from "../preferences/motion";
import { toggleStageSoundCategory, usePreference } from "../preferences/store";
import {
  baseWager,
  wagerModeCost,
  type WagerMode,
} from "../round-contract/composed";
import { resolveLines } from "../round-contract/resolution";
import { useStudioValue } from "../model/draft";
import { linesAuthoringJson, type LinesDraft } from "../model/lines-draft";
import { linesMode } from "../model/mode-overrides";
import type { PlaytestWorkspaceProps } from "../model/registry";
import { inkOn, themeKitStage } from "../model/theme-kit";
import type { VisualThemeKit } from "../model/theme-kit";
import { useStudioSavedGameId } from "../stage-kit/saved-game-id";
import "../stage-kit/theme-kit.css";
import {
  activeWagerMode,
  enabledWagerModes,
  extractSnapshotWagerMode,
  formatWagerModeName,
  type DraftAnteBetMode,
  type DraftBuyBonusMode,
} from "../model/wager-modes";
import {
  playAudioEnabledChime,
  playFeatureEntryChime,
  playFeatureStepChime,
  playWinChime,
  unlockPlaytestAudio,
} from "./audio";
import {
  LiveMathCabinet,
  type AutoSpinStopRules,
  type CabinetFrameState,
  type CabinetWagerDeckProps,
  type PlaytestSpeed,
} from "./cabinet";
import {
  buildPlaytestChoreography,
  initialPreviewGrid,
  payoutTone,
  wagerMicros,
  type PayoutFormatter,
  type PlaytestChoreography,
} from "./choreography";
import {
  PlaytestRequestError,
  fetchJobPlaytest,
  fetchNaturalPlaytest,
  fetchRoundCounterSpin,
  fetchRoundCounterState,
  freshPlaytestSeed,
  maxPlaytestStepsForDraft,
  roundWagerMicros,
  roundWagerMode,
  type PlaytestRound,
  type PlaytestRoundCounterInfo,
  type PlaytestSource,
} from "./client";
import type { MaximumReturnPolicy } from "../round-contract/maximum-return";

interface PendingRoundCounterSpin {
  readonly roundId: string;
  readonly revisionKey: string;
  readonly mathHash: string;
  readonly stakeMicros: string;
  readonly expectedEntryCounter: number;
  readonly sessionSeed: string;
  readonly spinIndex: number;
  readonly stepLimit: number;
  readonly cap: string;
  readonly policy?: MaximumReturnPolicy | undefined;
  readonly initialBalanceMicros: string;
}

const NON_COMMITTED_SPIN_ERROR_CODES = new Set([
  "invalid_run_spec",
  "invalid_spec",
  "invalid_round_counter",
  "invalid_round_rules",
  "invalid_rules",
  "invalid_round_state",
  "round_ledger_limit",
  "round_evaluation_failed",
  "stale_revision_state",
  "stale_counter_state",
  "round_id_conflict",
  "non_exact_stake_payout",
]);

const unsavedDraftCopyIds = new WeakMap<object, string>();

function unsavedCopyIdFor(draftObj: object): string {
  let id = unsavedDraftCopyIds.get(draftObj);
  if (!id) {
    id = crypto.randomUUID();
    unsavedDraftCopyIds.set(draftObj, id);
  }
  return id;
}

function sanitizeScopeToken(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_.-]/gu, "_").slice(0, 64);
  return cleaned.length > 0 ? cleaned : "default";
}

function buildCounterRevisionKey(
  savedGameId: string | undefined,
  draftObj: object,
  mathHash: string,
): string {
  if (savedGameId !== undefined && savedGameId.length > 0) {
    return `saved:${sanitizeScopeToken(savedGameId)}:${mathHash}`;
  }
  return `unsaved:${sanitizeScopeToken(unsavedCopyIdFor(draftObj))}:${mathHash}`;
}

function pendingRoundStorageKey(
  owner: string,
  revisionKey: string,
  stakeMicros: bigint,
): string {
  return `emotiona:rc-pending:${sanitizeScopeToken(owner || "anon")}:${revisionKey}:${stakeMicros.toString()}`;
}

function readPendingRound(
  owner: string,
  revisionKey: string,
  stakeMicros: bigint,
): PendingRoundCounterSpin | null {
  try {
    const raw = window.localStorage.getItem(
      pendingRoundStorageKey(owner, revisionKey, stakeMicros),
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PendingRoundCounterSpin>;
    if (
      typeof parsed.roundId === "string" &&
      parsed.revisionKey === revisionKey &&
      typeof parsed.mathHash === "string" &&
      parsed.stakeMicros === stakeMicros.toString() &&
      typeof parsed.expectedEntryCounter === "number" &&
      typeof parsed.sessionSeed === "string" &&
      typeof parsed.spinIndex === "number" &&
      typeof parsed.stepLimit === "number" &&
      typeof parsed.cap === "string" &&
      typeof parsed.initialBalanceMicros === "string"
    ) {
      return parsed as PendingRoundCounterSpin;
    }
    return null;
  } catch {
    return null;
  }
}

function writePendingRound(
  owner: string,
  pending: PendingRoundCounterSpin,
): void {
  try {
    window.localStorage.setItem(
      pendingRoundStorageKey(
        owner,
        pending.revisionKey,
        BigInt(pending.stakeMicros),
      ),
      JSON.stringify(pending),
    );
  } catch {
    // Storage unavailable; ref still preserves in-memory pending roundId.
  }
}

function clearPendingRound(
  owner: string,
  revisionKey: string,
  stakeMicros: bigint,
): void {
  try {
    window.localStorage.removeItem(
      pendingRoundStorageKey(owner, revisionKey, stakeMicros),
    );
  } catch {
    // Ignore storage removal errors.
  }
}
import { initialDrop, stepMotion } from "./motion";
import {
  decodeNaturalPlaytestReference,
  type NaturalPlaytestReference,
} from "./session";
import {
  resolvePlaytestSource,
  sourceHudLabel,
  type PlaytestSourceResolution,
} from "./source-model";
import { PlaytestTelemetryRail, type PlaytestRailTab } from "./telemetry";
import "../grid-motion/grid-motion.css";
import "./playtest.css";

const autoBatchSize = 10;
const lockedRunTooltip =
  "Retained pool runs are bound to their recorded wager mode. Switch to Natural to toggle Ante Bet or Buy Bonus.";

export interface PlaytestSessionSnapshot {
  readonly source: PlaytestSource;
  readonly sourceResolution: PlaytestSourceResolution;
  readonly sessionSeed: string;
  readonly startBankrollMicros: bigint;
  readonly balanceMicros: bigint;
  readonly history: readonly PlaytestRound[];
  readonly selectedRun: SavedGenerationRun | null;
  readonly runReport: GenerationReport | null;
  readonly draft: LinesDraft;
  readonly spinning: boolean;
  readonly onChangeStartBankroll: (units: number) => void;
  readonly onResetSession: () => void;
}

export interface PlaytestViewProps extends PlaytestWorkspaceProps<LinesDraft> {
  readonly renderRightRail?: (snapshot: PlaytestSessionSnapshot) => ReactNode;
}

/**
 * A cabinet frame described in terms of a payout formatter, so its amounts
 * re-render when display preferences change without replaying the spin.
 */
type FrameBuilder = (fmt: PayoutFormatter) => CabinetFrameState;

interface FrameSource {
  readonly build: FrameBuilder;
}

/** Builds each round's choreography once per payout formatter. */
function choreographyCache(
  round: PlaytestRound,
  draft: LinesDraft,
): (fmt: PayoutFormatter) => PlaytestChoreography {
  const cache = new Map<PayoutFormatter, PlaytestChoreography>();
  return (fmt) => {
    const cached = cache.get(fmt);
    if (cached) return cached;
    const built = buildPlaytestChoreography(round, draft, fmt);
    cache.clear();
    cache.set(fmt, built);
    return built;
  };
}

function makeIdleFrame(
  draft: LinesDraft,
  source: PlaytestSource,
  gridKey: number,
  subtitle = "Click Spin or press Space",
): FrameSource {
  return { build: (fmt) => idleFrame(draft, source, gridKey, subtitle, fmt) };
}

function idleFrame(
  draft: LinesDraft,
  source: PlaytestSource,
  gridKey: number,
  subtitle: string,
  fmt: PayoutFormatter,
): CabinetFrameState {
  return {
    mode: "base",
    grid: initialPreviewGrid(draft),
    gridKey,
    winCells: new Set(),
    winLines: [],
    heldCells: new Set(),
    featureHeldCells: new Set(),
    lockedValues: new Map(),
    changedCells: new Set(),
    nearMissCols: [],
    motionLabel: "Ready",
    isTrigger: false,
    hudBadge: sourceHudLabel(source),
    hudBadgeTone: "mint",
    hudText: `Ready · ${fmt(wagerMicros)} wager per paid round`,
    hudMetaLabel: "Cap",
    hudMetaValue: fmt(draft.targets.cap),
    showSkipFeature: false,
    amountText: fmt(0n),
    amountTone: "none",
    outcomeSub: subtitle,
    chips: [{ text: "Exploratory · outside pool evidence", tone: "muted" }],
    canInspectLatest: false,
  };
}

/** The theme kit, plus text colors that stay readable on its palette. */
function playtestStage(themeKit: VisualThemeKit | undefined) {
  if (!themeKit) return {};
  const { palette } = themeKit;
  const stage = themeKitStage(themeKit);
  return {
    ...stage,
    style: {
      ...stage.style,
      "--pt-cabinet-ink": inkOn(palette.cabinetBg),
      "--pt-cell-ink": inkOn(palette.cellBg),
      "--pt-accent-ink": inkOn(palette.accentColor),
      "--pt-win-ink": inkOn(palette.winGlowColor),
      "--pt-feature-ink": inkOn(palette.featureAccentColor),
    } as CSSProperties,
  };
}

export function PlaytestView({
  shortcutsSuspended = false,
  draft,
  returnStage,
  shell,
  launchOptions,
  openStage,
  renderRightRail,
}: PlaytestViewProps) {
  const revision = useStudioValue(draft.revision);
  const draftValue = revision.value;
  const { themeKit } = draftValue;
  const stage = useMemo(() => playtestStage(themeKit), [themeKit]);
  const selection = useGenerationSelection();
  const selectedRun = selection?.current ?? null;
  const runReport = selection?.report ?? null;
  const owner = selection?.owner ?? "";

  const authoringJson = useMemo(
    () => linesAuthoringJson(draftValue),
    [draftValue],
  );
  const [resolvedDraftMath, setResolvedDraftMath] = useState<{
    readonly authoringJson: string;
    readonly mathHash: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    void resolveLines(authoringJson)
      .then(({ mathHash }) => {
        if (active) setResolvedDraftMath({ authoringJson, mathHash });
      })
      .catch(() => {
        if (active) setResolvedDraftMath(null);
      });
    return () => {
      active = false;
    };
  }, [authoringJson]);

  const draftMathHash =
    resolvedDraftMath?.authoringJson === authoringJson
      ? resolvedDraftMath.mathHash
      : null;

  const sourceResolution = useMemo(
    () =>
      resolvePlaytestSource({
        fromStage: launchOptions?.fromStage ?? returnStage,
        requestedSource: launchOptions?.source,
        draftMathHash,
        selectedRun,
        runReport,
      }),
    [draftMathHash, launchOptions, returnStage, runReport, selectedRun],
  );

  const [sourceChoice, setSourceChoice] = useState<PlaytestSource | null>(null);
  const [previousLaunch, setPreviousLaunch] = useState(launchOptions);
  if (launchOptions !== previousLaunch) {
    setPreviousLaunch(launchOptions);
    if (launchOptions?.source) setSourceChoice(null);
  }
  const activeSource: PlaytestSource = useMemo(() => {
    const candidate = sourceChoice ?? sourceResolution.defaultSource;
    if (candidate === "final" && !sourceResolution.finalAvailable) {
      return "natural-draft";
    }
    if (candidate === "natural" && !sourceResolution.showFrozenNatural) {
      return "natural-draft";
    }
    return candidate;
  }, [
    sourceChoice,
    sourceResolution.defaultSource,
    sourceResolution.finalAvailable,
    sourceResolution.showFrozenNatural,
  ]);

  const [sessionSeed, setSessionSeed] = useState<string>(() =>
    freshPlaytestSeed(),
  );
  const [speed, setSpeed] = useState<PlaytestSpeed>(1);
  const audioEnabled = usePreference(
    (p) => p.sound.enabled && p.sound.volume > 0 && p.sound.categories.playtest,
  );
  const reducedMotion = useReducedMotion();
  const [startBankrollMicros, setStartBankrollMicros] =
    useState<bigint>(100_000_000n);
  const [balanceMicros, setBalanceMicros] = useState<bigint>(100_000_000n);
  const [history, setHistory] = useState<readonly PlaytestRound[]>([]);
  const [spinning, setSpinning] = useState(false);
  const [autoRemaining, setAutoRemaining] = useState(0);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [stopRules, setStopRules] = useState<AutoSpinStopRules>({
    stopOnFeature: true,
    stopOnBig: false,
    stopOnZero: false,
  });
  const [railTab, setRailTab] = useState<PlaytestRailTab>("session");
  const [inspectedIndex, setInspectedIndex] = useState<number | null>(null);
  const [anteEnabled, setAnteEnabled] = useState<boolean>(
    () => activeWagerMode(draftValue)?.kind === "ante-bet",
  );
  const savedGameId = useStudioSavedGameId();
  const hasRoundCounter = draftValue.gridEffects?.roundCounter !== undefined;
  const counterRevisionKey = useMemo(
    () =>
      hasRoundCounter && draftMathHash
        ? buildCounterRevisionKey(savedGameId, draft, draftMathHash)
        : null,
    [hasRoundCounter, savedGameId, draft, draftMathHash],
  );
  const [counterStakeMicros, setCounterStakeMicros] =
    useState<bigint>(1_000_000n);
  const [persistedCounter, setPersistedCounter] = useState<number>(0);
  const [lastCounterInfo, setLastCounterInfo] =
    useState<PlaytestRoundCounterInfo | null>(null);
  const [counterHydrating, setCounterHydrating] = useState<boolean>(
    () => draftValue.gridEffects?.roundCounter !== undefined,
  );
  const [counterHydrationError, setCounterHydrationError] = useState<
    string | null
  >(null);
  const [counterHydrationTick, setCounterHydrationTick] = useState<number>(0);
  const persistedCounterRef = useRef<number>(0);
  const counterStakeMicrosRef = useRef<bigint>(1_000_000n);
  const counterRevisionKeyRef = useRef<string | null>(null);
  const counterHydratingRef = useRef<boolean>(counterHydrating);
  const counterHydrationErrorRef = useRef<string | null>(null);
  const counterHydrationSeqRef = useRef<number>(0);
  const pendingCounterSpinRef = useRef<PendingRoundCounterSpin | null>(null);
  persistedCounterRef.current = persistedCounter;
  counterStakeMicrosRef.current = counterStakeMicros;
  counterRevisionKeyRef.current = counterRevisionKey;
  counterHydratingRef.current = counterHydrating;
  counterHydrationErrorRef.current = counterHydrationError;

  useEffect(() => {
    if (!hasRoundCounter) {
      setCounterHydrating(false);
      setCounterHydrationError(null);
      return;
    }
    if (!counterRevisionKey || !draftMathHash) {
      setCounterHydrating(true);
      setCounterHydrationError(null);
      return;
    }
    const seq = ++counterHydrationSeqRef.current;
    const controller = new AbortController();
    setCounterHydrating(true);
    setCounterHydrationError(null);
    setLastCounterInfo(null);

    const activeOwner = owner;
    const activeRevisionKey = counterRevisionKey;
    const activeMathHash = draftMathHash;
    const activeStake = counterStakeMicros;

    const pending =
      pendingCounterSpinRef.current?.revisionKey === activeRevisionKey &&
      pendingCounterSpinRef.current.stakeMicros === activeStake.toString()
        ? pendingCounterSpinRef.current
        : readPendingRound(activeOwner, activeRevisionKey, activeStake);
    pendingCounterSpinRef.current = pending;

    const reconcileFromState = async () => {
      const res = await fetchRoundCounterState(
        {
          revisionKey: activeRevisionKey,
          stakeMicros: activeStake,
          initialBalanceMicros: startBankrollMicros,
        },
        controller.signal,
      );
      if (controller.signal.aborted || seq !== counterHydrationSeqRef.current) {
        return;
      }
      persistedCounterRef.current = res.counter;
      setPersistedCounter(res.counter);
      balanceMicrosRef.current = res.balanceMicros;
      setBalanceMicros(res.balanceMicros);
      setCounterHydrationError(null);
    };

    const hydrate = async () => {
      try {
        if (pending && pending.mathHash === activeMathHash) {
          try {
            const replayed = await fetchRoundCounterSpin(
              {
                roundId: pending.roundId,
                draft: authoringJsonRef.current,
                mathHash: activeMathHash,
                revisionKey: activeRevisionKey,
                stakeMicros: activeStake,
                expectedEntryCounter: pending.expectedEntryCounter,
                sessionSeed: pending.sessionSeed,
                spinIndex: pending.spinIndex,
                rules: {
                  stepLimit: pending.stepLimit,
                  cap: BigInt(pending.cap),
                },
                ...(pending.policy !== undefined
                  ? { policy: pending.policy }
                  : {}),
                initialBalanceMicros: BigInt(pending.initialBalanceMicros),
              },
              controller.signal,
            );
            if (
              controller.signal.aborted ||
              seq !== counterHydrationSeqRef.current
            ) {
              return;
            }
            clearPendingRound(activeOwner, activeRevisionKey, activeStake);
            pendingCounterSpinRef.current = null;
            persistedCounterRef.current = replayed.exitCounter;
            setPersistedCounter(replayed.exitCounter);
            balanceMicrosRef.current = replayed.balanceMicros;
            setBalanceMicros(replayed.balanceMicros);
            setLastCounterInfo({
              entry: replayed.entryCounter,
              visible: replayed.visibleMarkers,
              exit: replayed.exitCounter,
              converted: replayed.converted,
              replayed: replayed.replayed,
              stakeMicros: replayed.stakeMicros,
            });
            // Always reconcile live counter & shared wallet balance from server state after
            // replaying an older settlement, since another stake may have moved the shared wallet.
            await reconcileFromState();
            return;
          } catch (err: unknown) {
            if (
              controller.signal.aborted ||
              seq !== counterHydrationSeqRef.current
            ) {
              return;
            }
            if (
              err instanceof PlaytestRequestError &&
              err.code !== undefined &&
              NON_COMMITTED_SPIN_ERROR_CODES.has(err.code)
            ) {
              clearPendingRound(activeOwner, activeRevisionKey, activeStake);
              pendingCounterSpinRef.current = null;
              await reconcileFromState();
              return;
            }
            throw err;
          }
        }
        await reconcileFromState();
      } catch (err: unknown) {
        if (
          controller.signal.aborted ||
          seq !== counterHydrationSeqRef.current
        ) {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : "Could not sync persisted paid-round counter state.";
        setCounterHydrationError(message);
      } finally {
        if (
          !controller.signal.aborted &&
          seq === counterHydrationSeqRef.current
        ) {
          setCounterHydrating(false);
        }
      }
    };

    void hydrate();
    return () => controller.abort();
  }, [
    hasRoundCounter,
    counterRevisionKey,
    draftMathHash,
    counterStakeMicros,
    owner,
    startBankrollMicros,
    counterHydrationTick,
  ]);
  const [runWagerCache, setRunWagerCache] = useState<{
    readonly key: string;
    readonly mode: WagerMode | undefined;
    readonly known: boolean;
  } | null>(null);
  const [naturalRefCache, setNaturalRefCache] = useState<{
    readonly key: string;
    readonly value: NaturalPlaytestReference | null;
  } | null>(null);

  const wagerModes = useMemo(() => enabledWagerModes(draftValue), [draftValue]);
  const anteMode = useMemo(
    () =>
      wagerModes.find(
        (mode): mode is DraftAnteBetMode => mode.kind === "ante-bet",
      ),
    [wagerModes],
  );
  const buyModes = useMemo(
    () =>
      wagerModes.filter(
        (mode): mode is DraftBuyBonusMode => mode.kind === "buy-bonus",
      ),
    [wagerModes],
  );
  const effectiveAnteActive =
    activeSource === "natural-draft" && anteMode !== undefined && anteEnabled;

  const runWagerKey = selectedRun
    ? `${selectedRun.id}|${selectedRun.inputDigest}`
    : null;

  useEffect(() => {
    if (!runWagerKey || !selectedRun) return;
    if (runWagerCache?.key === runWagerKey) return;
    const controller = new AbortController();
    void readGenerationInput(selectedRun.id, controller.signal)
      .then((artifact) => {
        if (controller.signal.aborted) return;
        if (
          artifact.digest !== selectedRun.inputDigest ||
          typeof artifact.data !== "object" ||
          artifact.data === null ||
          Array.isArray(artifact.data) ||
          !("snapshot" in artifact.data)
        ) {
          setRunWagerCache({ key: runWagerKey, mode: undefined, known: false });
          return;
        }
        try {
          const mode = extractSnapshotWagerMode(artifact.data);
          setRunWagerCache({ key: runWagerKey, mode, known: true });
        } catch {
          setRunWagerCache({ key: runWagerKey, mode: undefined, known: false });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setRunWagerCache({ key: runWagerKey, mode: undefined, known: false });
        }
      });
    return () => controller.abort();
  }, [runWagerCache?.key, runWagerKey, selectedRun]);

  const runWagerKnown =
    runWagerKey !== null &&
    runWagerCache?.key === runWagerKey &&
    runWagerCache.known;
  const lockedRunWagerMode: WagerMode | undefined = runWagerKnown
    ? runWagerCache.mode
    : activeSource !== "natural-draft" && history.length > 0
      ? roundWagerMode(history[history.length - 1]!)
      : undefined;
  const lockedRunWagerMicros = lockedRunWagerMode
    ? wagerModeCost(lockedRunWagerMode)
    : baseWager;

  const activeDraftModeId =
    effectiveAnteActive && anteMode ? anteMode.id : linesMode.id;
  const activeDraftWagerMicros =
    effectiveAnteActive && anteMode ? BigInt(anteMode.cost) : baseWager;
  const naturalDraftMatchesRun =
    runWagerKnown &&
    (lockedRunWagerMode?.id ?? linesMode.id) === activeDraftModeId &&
    lockedRunWagerMicros === activeDraftWagerMicros;

  const naturalRefWagerMicros =
    activeSource === "natural-draft"
      ? activeDraftWagerMicros
      : lockedRunWagerMicros;
  const naturalRefWagerReady =
    activeSource === "natural-draft" ? naturalDraftMatchesRun : runWagerKnown;
  const naturalRunKey =
    naturalRefWagerReady &&
    selectedRun &&
    runReport &&
    owner &&
    (activeSource === "natural" ||
      (activeSource === "natural-draft" && !sourceResolution.diverged))
      ? `${selectedRun.id}|${selectedRun.inputDigest}|${selectedRun.resultDigest}|${runReport.snapshotHash}|${naturalRefWagerMicros.toString()}`
      : null;

  useEffect(() => {
    if (!naturalRunKey || !selectedRun || !runReport) return;
    if (naturalRefCache?.key === naturalRunKey) return;
    const controller = new AbortController();
    void readNaturalEvidence(selectedRun.id, controller.signal)
      .then((raw) => {
        if (controller.signal.aborted) return;
        const decoded = decodeNaturalPlaytestReference(
          raw,
          {
            inputDigest: selectedRun.inputDigest,
            resultDigest: selectedRun.resultDigest,
            snapshotHash: runReport.snapshotHash,
          },
          naturalRefWagerMicros,
        );
        setNaturalRefCache({ key: naturalRunKey, value: decoded });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setNaturalRefCache({ key: naturalRunKey, value: null });
        }
      });
    return () => controller.abort();
  }, [
    naturalRefCache?.key,
    naturalRefWagerMicros,
    naturalRunKey,
    runReport,
    selectedRun,
  ]);

  const naturalReference =
    naturalRunKey !== null && naturalRefCache?.key === naturalRunKey
      ? naturalRefCache.value
      : null;

  const gridKeyRef = useRef(1);
  const { formatPayout } = useDisplayFormatters();
  const [frameSource, setFrameSource] = useState<FrameSource>(() =>
    makeIdleFrame(draftValue, activeSource, gridKeyRef.current),
  );
  const frame = useMemo(
    () => frameSource.build(formatPayout),
    [formatPayout, frameSource],
  );
  const showFrame = useCallback((build: FrameBuilder) => {
    setFrameSource({ build });
  }, []);
  const patchFrame = useCallback(
    (
      patch: (
        frame: CabinetFrameState,
        fmt: PayoutFormatter,
      ) => CabinetFrameState,
    ) => {
      setFrameSource((previous) => ({
        build: (fmt) => patch(previous.build(fmt), fmt),
      }));
    },
    [],
  );

  // Refs for race-free async spin & auto-spin execution
  const sessionEpochRef = useRef(0);
  const anteToggleGenRef = useRef(0);
  const requestAbortRef = useRef<AbortController | null>(null);
  const activeTimerRef = useRef<number | null>(null);
  const activeWaitResolveRef = useRef<(() => void) | null>(null);
  const motionAudioRef = useRef<AbortController | null>(null);
  const autoTimerRef = useRef<number | null>(null);
  const spinningRef = useRef(false);
  const skipRequestedRef = useRef(false);
  const autoRemainingRef = useRef(0);
  const queueRef = useRef<PlaytestRound[]>([]);
  const nextFetchIndexRef = useRef(0);
  const committedCountRef = useRef(0);
  const balanceMicrosRef = useRef(balanceMicros);
  const speedRef = useRef(speed);
  const audioEnabledRef = useRef(audioEnabled);
  const reducedMotionRef = useRef(reducedMotion);
  const formatPayoutRef = useRef(formatPayout);
  const stopRulesRef = useRef(stopRules);
  const activeSourceRef = useRef(activeSource);
  const sessionSeedRef = useRef(sessionSeed);
  const draftValueRef = useRef(draftValue);
  const authoringJsonRef = useRef(authoringJson);
  const draftMathHashRef = useRef(draftMathHash);
  const selectedRunRef = useRef(selectedRun);
  const runReportRef = useRef(runReport);
  const ownerRef = useRef(owner);
  const anteEnabledRef = useRef(effectiveAnteActive);
  const anteModeRef = useRef(anteMode);

  balanceMicrosRef.current = balanceMicros;
  speedRef.current = speed;
  audioEnabledRef.current = audioEnabled;
  reducedMotionRef.current = reducedMotion;
  formatPayoutRef.current = formatPayout;
  stopRulesRef.current = stopRules;
  activeSourceRef.current = activeSource;
  sessionSeedRef.current = sessionSeed;
  draftValueRef.current = draftValue;
  authoringJsonRef.current = authoringJson;
  draftMathHashRef.current = draftMathHash;
  selectedRunRef.current = selectedRun;
  runReportRef.current = runReport;
  ownerRef.current = owner;
  anteEnabledRef.current = effectiveAnteActive;
  anteModeRef.current = anteMode;

  const clearTimers = useCallback(() => {
    if (activeTimerRef.current !== null) {
      window.clearTimeout(activeTimerRef.current);
      activeTimerRef.current = null;
    }
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    const resolve = activeWaitResolveRef.current;
    activeWaitResolveRef.current = null;
    resolve?.();
  }, []);

  const snapPlayback = useCallback(() => {
    skipRequestedRef.current = true;
    motionAudioRef.current?.abort();
    clearTimers();
  }, [clearTimers]);

  useEffect(() => {
    if (reducedMotion && spinningRef.current) snapPlayback();
  }, [reducedMotion, snapPlayback]);

  const changeSpeed = useCallback(
    (next: PlaytestSpeed) => {
      speedRef.current = next;
      setSpeed(next);
      if (next === 0 && spinningRef.current) snapPlayback();
    },
    [snapPlayback],
  );

  const cancelAllPendingWork = useCallback(() => {
    sessionEpochRef.current += 1;
    requestAbortRef.current?.abort();
    requestAbortRef.current = null;
    motionAudioRef.current?.abort();
    motionAudioRef.current = null;
    clearTimers();
    spinningRef.current = false;
    skipRequestedRef.current = false;
    autoRemainingRef.current = 0;
    queueRef.current = [];
    setSpinning(false);
    setAutoRemaining(0);
  }, [clearTimers]);

  // This also runs when Studio hides Playtest, which keeps the session. The
  // next spin then continues from the last settled one.
  useEffect(() => {
    return () => {
      const interrupted = spinningRef.current;
      cancelAllPendingWork();
      nextFetchIndexRef.current = committedCountRef.current;
      if (!interrupted) return;
      gridKeyRef.current += 1;
      setFrameSource(
        makeIdleFrame(
          draftValueRef.current,
          activeSourceRef.current,
          gridKeyRef.current,
          "Spin interrupted · Click Spin or Auto",
        ),
      );
    };
  }, [cancelAllPendingWork]);

  const resetSession = useCallback(
    (options?: {
      readonly freshSeed?: boolean;
      readonly nextStartBankrollMicros?: bigint;
      readonly nextSource?: PlaytestSource;
      readonly subtitle?: string;
    }) => {
      cancelAllPendingWork();
      const targetStart =
        options?.nextStartBankrollMicros ?? startBankrollMicros;
      const targetSource = options?.nextSource ?? activeSourceRef.current;
      if (options?.freshSeed) {
        const nextSeed = freshPlaytestSeed();
        sessionSeedRef.current = nextSeed;
        setSessionSeed(nextSeed);
      }
      if (options?.nextStartBankrollMicros !== undefined) {
        setStartBankrollMicros(targetStart);
      }
      nextFetchIndexRef.current = 0;
      committedCountRef.current = 0;
      if (draftValueRef.current.gridEffects?.roundCounter === undefined) {
        balanceMicrosRef.current = targetStart;
        setBalanceMicros(targetStart);
      } else {
        setCounterHydrationTick((tick) => tick + 1);
      }
      setHistory([]);
      setRailTab("session");
      setInspectedIndex(null);
      setErrorMessage(null);
      gridKeyRef.current += 1;
      setFrameSource(
        makeIdleFrame(
          draftValueRef.current,
          targetSource,
          gridKeyRef.current,
          options?.subtitle ?? "Fresh session · Click Spin or Auto",
        ),
      );
    },
    [cancelAllPendingWork, startBankrollMicros],
  );

  // Reset cleanly whenever source, selected run digests, or live draft mathHash changes
  const sessionScopeKey = `${activeSource}|${selectedRun?.id ?? ""}|${selectedRun?.inputDigest ?? ""}|${selectedRun?.resultDigest ?? ""}|${activeSource === "natural-draft" ? (draftMathHash ?? "") : ""}`;
  const previousScopeKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const prev = previousScopeKeyRef.current;
    previousScopeKeyRef.current = sessionScopeKey;
    if (prev === null || prev === sessionScopeKey) return;
    // Ignore the initial null -> hash hydration (even if the user clicked Spin immediately).
    const prevParts = prev.split("|");
    const nextParts = sessionScopeKey.split("|");
    const onlyHashHydrated =
      prevParts[0] === nextParts[0] &&
      prevParts[1] === nextParts[1] &&
      prevParts[2] === nextParts[2] &&
      prevParts[3] === nextParts[3] &&
      prevParts[4] === "";
    if (onlyHashHydrated) return;
    resetSession({
      nextSource: activeSource,
      subtitle: "Fresh session · Click Spin or Auto",
    });
  }, [activeSource, resetSession, sessionScopeKey]);

  const delayMs = useCallback((ms: number): number => {
    if (
      speedRef.current === 0 ||
      skipRequestedRef.current ||
      reducedMotionRef.current
    ) {
      return 0;
    }
    return Math.round(ms / speedRef.current);
  }, []);

  const waitDelay = useCallback((ms: number): Promise<void> => {
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => {
      activeWaitResolveRef.current = resolve;
      activeTimerRef.current = window.setTimeout(() => {
        activeTimerRef.current = null;
        activeWaitResolveRef.current = null;
        resolve();
      }, ms);
    });
  }, []);

  const stopAuto = useCallback((reason?: string) => {
    autoRemainingRef.current = 0;
    setAutoRemaining(0);
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    // Drop unused prefetched spins and align nextFetchIndex to committed + active spin.
    queueRef.current = [];
    nextFetchIndexRef.current =
      committedCountRef.current + (spinningRef.current ? 1 : 0);
    if (!spinningRef.current && requestAbortRef.current) {
      requestAbortRef.current.abort();
      requestAbortRef.current = null;
    }
    if (reason) {
      patchFrame((previous) => ({ ...previous, outcomeSub: reason }));
    }
  }, []);

  const fetchNextRound = useCallback(
    async (
      epoch: number,
      overrideWagerModeId?: string,
    ): Promise<PlaytestRound | null> => {
      if (overrideWagerModeId === undefined) {
        const buffered = queueRef.current.shift();
        if (buffered) return buffered;
      }

      const source = activeSourceRef.current;
      const startIndex = nextFetchIndexRef.current;
      const desiredCount =
        overrideWagerModeId === undefined && autoRemainingRef.current > 0
          ? Math.min(autoBatchSize, autoRemainingRef.current)
          : 1;

      const controller = new AbortController();
      requestAbortRef.current = controller;
      const anteGen = anteToggleGenRef.current;

      let rounds: readonly PlaytestRound[];
      if (source === "natural-draft") {
        const currentDraft = draftValueRef.current;
        const selectedWagerModeId =
          overrideWagerModeId ??
          (anteEnabledRef.current && anteModeRef.current
            ? anteModeRef.current.id
            : linesMode.id);
        const targetAuthoringJson = linesAuthoringJson(
          currentDraft,
          selectedWagerModeId,
        );
        let mathHash =
          targetAuthoringJson === authoringJsonRef.current
            ? draftMathHashRef.current
            : null;
        if (!mathHash) {
          const resolved = await resolveLines(targetAuthoringJson);
          if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
            return null;
          }
          mathHash = resolved.mathHash;
          if (targetAuthoringJson === authoringJsonRef.current) {
            draftMathHashRef.current = mathHash;
            setResolvedDraftMath({
              authoringJson: targetAuthoringJson,
              mathHash,
            });
          }
        }
        const parsedDraftObj = JSON.parse(targetAuthoringJson) as Readonly<
          Record<string, unknown>
        >;
        const modeCap =
          selectedWagerModeId !== linesMode.id
            ? (currentDraft.wagerTargets?.[selectedWagerModeId]?.cap ??
              currentDraft.targets.cap)
            : currentDraft.targets.cap;
        if (currentDraft.gridEffects?.roundCounter !== undefined) {
          if (counterHydratingRef.current) {
            throw new Error(
              "Waiting for persisted paid-round counter state to sync.",
            );
          }
          if (counterHydrationErrorRef.current !== null) {
            throw new Error(counterHydrationErrorRef.current);
          }
          const stake = counterStakeMicrosRef.current;
          const revisionKey =
            counterRevisionKeyRef.current ??
            buildCounterRevisionKey(savedGameId, draft, mathHash);
          const activeOwner = ownerRef.current;
          const existingPending =
            pendingCounterSpinRef.current?.revisionKey === revisionKey &&
            pendingCounterSpinRef.current.stakeMicros === stake.toString() &&
            pendingCounterSpinRef.current.mathHash === mathHash
              ? pendingCounterSpinRef.current
              : readPendingRound(activeOwner, revisionKey, stake);
          const spinIntent: PendingRoundCounterSpin =
            existingPending && existingPending.mathHash === mathHash
              ? existingPending
              : {
                  roundId: `pt-${crypto.randomUUID()}`,
                  revisionKey,
                  mathHash,
                  stakeMicros: stake.toString(),
                  expectedEntryCounter: persistedCounterRef.current,
                  sessionSeed: sessionSeedRef.current,
                  spinIndex: startIndex,
                  stepLimit: maxPlaytestStepsForDraft(parsedDraftObj),
                  cap: modeCap.toString(),
                  ...(currentDraft.maximumReturnPolicy !== undefined
                    ? { policy: currentDraft.maximumReturnPolicy }
                    : {}),
                  initialBalanceMicros: startBankrollMicros.toString(),
                };
          pendingCounterSpinRef.current = spinIntent;
          writePendingRound(activeOwner, spinIntent);

          let spinResult;
          try {
            spinResult = await fetchRoundCounterSpin(
              {
                roundId: spinIntent.roundId,
                draft: targetAuthoringJson,
                mathHash,
                revisionKey: spinIntent.revisionKey,
                stakeMicros: stake,
                expectedEntryCounter: spinIntent.expectedEntryCounter,
                sessionSeed: spinIntent.sessionSeed,
                spinIndex: spinIntent.spinIndex,
                rules: {
                  stepLimit: spinIntent.stepLimit,
                  cap: BigInt(spinIntent.cap),
                },
                ...(spinIntent.policy !== undefined
                  ? { policy: spinIntent.policy }
                  : {}),
                initialBalanceMicros: BigInt(spinIntent.initialBalanceMicros),
              },
              controller.signal,
            );
          } catch (err: unknown) {
            if (
              err instanceof PlaytestRequestError &&
              err.code !== undefined &&
              NON_COMMITTED_SPIN_ERROR_CODES.has(err.code)
            ) {
              clearPendingRound(activeOwner, revisionKey, stake);
              pendingCounterSpinRef.current = null;
              if (err.code === "stale_counter_state") {
                setCounterHydrationTick((tick) => tick + 1);
              }
            }
            throw err;
          }

          clearPendingRound(activeOwner, revisionKey, stake);
          pendingCounterSpinRef.current = null;

          if (
            epoch === sessionEpochRef.current &&
            !controller.signal.aborted &&
            counterRevisionKeyRef.current === revisionKey &&
            counterStakeMicrosRef.current === stake
          ) {
            persistedCounterRef.current = spinResult.exitCounter;
            setPersistedCounter(spinResult.exitCounter);
            setLastCounterInfo({
              entry: spinResult.entryCounter,
              visible: spinResult.visibleMarkers,
              exit: spinResult.exitCounter,
              converted: spinResult.converted,
              replayed: spinResult.replayed,
              stakeMicros: spinResult.stakeMicros,
            });
          }
          rounds = [spinResult.round];
        } else {
          const batch = await fetchNaturalPlaytest(
            {
              draft: targetAuthoringJson,
              mathHash,
              sessionSeed: sessionSeedRef.current,
              startIndex,
              count: desiredCount,
              rules: {
                stepLimit: maxPlaytestStepsForDraft(parsedDraftObj),
                cap: modeCap,
              },
              ...(currentDraft.maximumReturnPolicy !== undefined
                ? { policy: currentDraft.maximumReturnPolicy }
                : {}),
            },
            controller.signal,
          );
          rounds = batch.rounds;
        }
      } else {
        const run = selectedRunRef.current;
        const report = runReportRef.current;
        if (!run || !report) {
          throw new Error("Select a retained generation run to playtest.");
        }
        const batch = await fetchJobPlaytest(
          {
            jobId: run.id,
            owner: ownerRef.current,
            inputDigest: run.inputDigest,
            resultDigest: run.resultDigest,
            source,
            sessionSeed: sessionSeedRef.current,
            startIndex,
            count: desiredCount,
            expectedMathHash: report.snapshotHash,
          },
          controller.signal,
        );
        rounds = batch.rounds;
      }

      if (requestAbortRef.current === controller) {
        requestAbortRef.current = null;
      }
      if (epoch !== sessionEpochRef.current || controller.signal.aborted) {
        return null;
      }

      const [first, ...rest] = rounds;
      if (
        rest.length > 0 &&
        overrideWagerModeId === undefined &&
        anteGen === anteToggleGenRef.current
      ) {
        nextFetchIndexRef.current = startIndex + rounds.length;
        queueRef.current.push(...rest);
      } else {
        nextFetchIndexRef.current = startIndex + (first ? 1 : 0);
      }
      return first ?? null;
    },
    [],
  );

  const executeSpinRef = useRef<
    (overrideWagerModeId?: string) => Promise<void>
  >(() => Promise.resolve());

  const executeSpin = useCallback(
    async (overrideWagerModeId?: string) => {
      const source = activeSourceRef.current;
      if (source === "final" && !sourceResolution.finalAvailable) return;

      if (audioEnabledRef.current) {
        unlockPlaytestAudio();
      }

      if (spinningRef.current) {
        if (overrideWagerModeId !== undefined) return;
        snapPlayback();
        return;
      }

      const epoch = sessionEpochRef.current;
      spinningRef.current = true;
      skipRequestedRef.current = false;
      setSpinning(true);
      setErrorMessage(null);

      const spinNumber = committedCountRef.current + 1;
      patchFrame((previous) => ({
        ...previous,
        hudText:
          overrideWagerModeId !== undefined
            ? `Buying bonus #${spinNumber}…`
            : `Spinning #${spinNumber}…`,
        showSkipFeature: false,
      }));

      let round: PlaytestRound | null;
      try {
        round = await fetchNextRound(epoch, overrideWagerModeId);
      } catch (error) {
        if (epoch !== sessionEpochRef.current) return;
        spinningRef.current = false;
        setSpinning(false);
        stopAuto();
        if (error instanceof DOMException && error.name === "AbortError") {
          return;
        }
        const message =
          error instanceof GenerationRequestError
            ? formatRoundFailureMessage(error.message, error.roundFailure)
            : error instanceof Error
              ? error.message
              : "Could not complete playtest spin.";
        setErrorMessage(message);
        patchFrame((previous) => ({
          ...previous,
          hudText: "Spin interrupted",
          outcomeSub: message,
        }));
        return;
      }

      if (!round || epoch !== sessionEpochRef.current) return;

      const currentDraft = draftValueRef.current;
      const choreographyFor = choreographyCache(round, currentDraft);
      const choreography = choreographyFor(formatPayoutRef.current);
      const roundCost = roundWagerMicros(round);
      const bigWinThreshold = roundCost * 2n;
      const canAnimate = () =>
        epoch === sessionEpochRef.current &&
        speedRef.current > 0 &&
        !skipRequestedRef.current &&
        !reducedMotionRef.current;
      motionAudioRef.current?.abort();
      const motionAudio = new AbortController();
      motionAudioRef.current = motionAudio;
      const layout =
        round.playback.layout ??
        (source === "natural-draft" ||
        round.snapshotId === draftMathHashRef.current
          ? currentDraft.winRules?.layout
          : undefined);
      const baseCells = {
        heldCells: choreography.baseHeldCells,
        featureHeldCells: choreography.baseFeatureHeldCells,
        lockedValues: choreography.baseLockedValues,
      };

      if (canAnimate() && !choreography.isDirectBuyBonus) {
        const drop = initialDrop(
          choreography.baseGrid,
          layout,
          baseCells,
          speedRef.current,
        );
        const gridKey = ++gridKeyRef.current;
        patchFrame((previous, fmt) => ({
          ...previous,
          ...baseCells,
          ...drop.frame,
          mode: "base",
          grid: choreography.baseGrid,
          gridKey,
          layout,
          winCells: new Set(),
          winLines: [],
          changedCells: new Set(),
          nearMissCols: choreography.nearMissCols,
          isTrigger: false,
          hudBadge: sourceHudLabel(source),
          hudBadgeTone: "mint",
          hudText: `Spinning #${round.index + 1}…`,
          showSkipFeature: false,
          amountText: fmt(0n),
          amountTone: "none",
          outcomeSub: "Dropping initial grid…",
          chips: [],
          canInspectLatest: false,
        }));
        if (audioEnabledRef.current) drop.cue?.(motionAudio.signal);
        await waitDelay(drop.waitMs);
        if (epoch !== sessionEpochRef.current) return;
      }

      if (choreography.steps.length > 0 && canAnimate()) {
        for (const [stepIndex, step] of choreography.steps.entries()) {
          if (!canAnimate()) break;
          const entryBanner = step.featureEntryBanner;
          if (entryBanner) {
            if (audioEnabledRef.current && round.payout > roundCost)
              playFeatureEntryChime();
            const gridKey = gridKeyRef.current;
            showFrame((fmt) => {
              const banner =
                choreographyFor(fmt).steps[stepIndex]?.featureEntryBanner ??
                entryBanner;
              return {
                mode: banner.tone,
                grid: banner.grid,
                gridKey,
                layout,
                winCells: banner.winCells,
                winLines: banner.winLines,
                heldCells: new Set(),
                featureHeldCells: new Set(),
                lockedValues: new Map(),
                changedCells: new Set(),
                nearMissCols: [],
                isTrigger: banner.isTrigger,
                hudBadge: banner.badge,
                hudBadgeTone: banner.tone,
                hudText: banner.title,
                hudMetaLabel: "Running",
                hudMetaValue: round.payout > 0n ? `+${fmt(0n)}` : fmt(0n),
                showSkipFeature: true,
                amountText: banner.amountText,
                amountTone: "feature",
                outcomeSub: banner.title,
                chips: [{ text: banner.chip, tone: banner.tone }],
                canInspectLatest: false,
              };
            });
            await waitDelay(scaledMotionMs(520, 1, speedRef.current));
            if (!canAnimate()) break;
          }

          const stepMode = step.inFeature
            ? step.featureKind === "reset"
              ? "hold-spin"
              : "feature"
            : "cascade";
          const next = choreography.steps[stepIndex + 1];
          const nextOperation = next?.featureEntryBanner
            ? undefined
            : next?.motion?.operation;
          const previous = choreography.steps[stepIndex - 1] ?? baseCells;
          const speed = speedRef.current;
          const beats = stepMotion(
            step,
            previous,
            layout,
            speed,
            nextOperation,
          );
          for (const beat of beats) {
            if (!canAnimate()) break;
            const gridKey = ++gridKeyRef.current;
            showFrame((fmt) => {
              const view = choreographyFor(fmt).steps[stepIndex] ?? step;
              const cascade = view.motion?.cascade;
              const beforeLanding = cascade && beat.frame.motionBeat !== "drop";
              const shiftInMotion =
                view.motion?.reelShift && beat.frame.motionBeat !== "settle"
                  ? view.motion.reelShift
                  : undefined;
              // The board's paid lines show before its collection is counted.
              const leaving =
                beat.frame.motionBeat === "highlight"
                  ? view.motion?.symbolLeave
                  : undefined;
              const pending = shiftInMotion ?? leaving;
              const amountText = pending
                ? fmt(pending.runningTotal, { signed: true })
                : cascade
                  ? fmt(cascade.runningTotal, { signed: true })
                  : view.amountText;
              return {
                mode: stepMode,
                grid: view.grid,
                gridKey,
                layout,
                winCells: view.winCells,
                winLines: view.winLines,
                heldCells: view.heldCells,
                featureHeldCells: view.featureHeldCells,
                lockedValues: view.lockedValues,
                changedCells: view.changedCells,
                nearMissCols: [],
                isTrigger: false,
                hudBadge: view.hudBadge,
                hudBadgeTone: stepMode,
                hudText:
                  !cascade || beat.frame.motionBeat === "drop"
                    ? view.hudText
                    : beat.frame.motionBeat === "clear"
                      ? `Cascade ${cascade.chainIndex} · Clearing winning cells`
                      : `Cascade ${cascade.chainIndex} · Highlighting winning cells`,
                hudMetaLabel: view.hudMetaLabel,
                hudMetaValue:
                  pending || (cascade && view.hudMetaLabel !== "Locked")
                    ? amountText
                    : view.hudMetaValue,
                showSkipFeature: true,
                amountText,
                amountTone: pending
                  ? payoutTone(pending.runningTotal, bigWinThreshold)
                  : cascade && cascade.runningTotal > 0n
                    ? cascade.chainIndex >= 3
                      ? "big"
                      : "hit"
                    : view.amountTone,
                outcomeSub:
                  beforeLanding && cascade.wins.totalAward > 0n
                    ? `Cascade win ${fmt(cascade.wins.totalAward, { signed: true })}`
                    : view.outcomeSub,
                chips: pending
                  ? (leaving?.wins.chips ?? [])
                  : cascade
                    ? [
                        ...cascade.wins.chips,
                        ...(beforeLanding
                          ? []
                          : view.chips.filter((chip) => chip.tone !== "win")),
                      ]
                    : view.chips,
                canInspectLatest: false,
                ...beat.frame,
              };
            });
            if (audioEnabledRef.current) {
              if (beat.cue) beat.cue(motionAudio.signal);
              else if (step.isWin && round.payout > roundCost)
                playFeatureStepChime();
            }
            await waitDelay(beat.waitMs);
          }
        }
      } else if (
        audioEnabledRef.current &&
        round.payout > roundCost &&
        !skipRequestedRef.current
      ) {
        if (choreography.hasAnyFeature) {
          playFeatureEntryChime();
        } else {
          playWinChime(round.payout >= bigWinThreshold);
        }
      }

      if (epoch !== sessionEpochRef.current) return;

      // Phase 3: Commit round & render settled frame
      const nextBalance =
        round.serverBalanceMicros !== undefined
          ? round.serverBalanceMicros
          : balanceMicrosRef.current - roundCost + round.payout;
      balanceMicrosRef.current = nextBalance;
      committedCountRef.current += 1;
      setBalanceMicros(nextBalance);
      // Reopening from a different stage should keep this session’s source.
      setSourceChoice(activeSourceRef.current);
      setHistory((previous) => [...previous, round]);

      const settledAmountTone = choreography.hasAnyFeature
        ? "feature"
        : payoutTone(round.payout, bigWinThreshold);

      // Check Auto-Spin stop conditions before finalizing subtitle
      let autoStopReason: string | undefined;
      let shouldContinueAuto = false;
      if (autoRemainingRef.current > 0) {
        const rules = stopRulesRef.current;
        const stopFeat = rules.stopOnFeature && round.featureEntries > 0;
        const stopBig = rules.stopOnBig && round.payout >= roundCost * 5n;
        const stopZero = rules.stopOnZero && nextBalance <= 0n;
        const remaining = autoRemainingRef.current - 1;
        autoRemainingRef.current = remaining;
        if (stopFeat || stopBig || stopZero || remaining <= 0) {
          autoStopReason = stopFeat
            ? "Auto-Spin paused on Feature entry"
            : stopBig
              ? "Auto-Spin paused on ≥ 5× win"
              : stopZero
                ? "Auto-Spin paused at 0× balance"
                : undefined;
          autoRemainingRef.current = 0;
          setAutoRemaining(0);
          queueRef.current = [];
          nextFetchIndexRef.current = committedCountRef.current;
        } else {
          setAutoRemaining(remaining);
          shouldContinueAuto = true;
        }
      }

      const settledGridKey = gridKeyRef.current;
      showFrame((fmt) => {
        const view = choreographyFor(fmt);
        return {
          mode: "base",
          grid: view.settledGrid,
          gridKey: settledGridKey,
          layout,
          winCells: choreography.settledWinCells,
          winLines: choreography.settledWinLines,
          heldCells: choreography.settledHeldCells,
          featureHeldCells: choreography.settledFeatureHeldCells,
          lockedValues: choreography.settledLockedValues,
          changedCells: choreography.settledChangedCells,
          nearMissCols: [],
          motionLabel: "Settled",
          isTrigger: choreography.settledIsTrigger,
          hudBadge: sourceHudLabel(source),
          hudBadgeTone: "mint",
          hudText: `Spin #${round.index + 1} settled · Cost ${fmt(roundCost)}`,
          hudMetaLabel: "Seed",
          hudMetaValue: round.seedTag,
          showSkipFeature: false,
          amountText: round.payout > 0n ? `+${fmt(round.payout)}` : fmt(0n),
          amountTone: settledAmountTone,
          outcomeSub: autoStopReason ?? view.settledSub,
          chips: view.settledChips,
          canInspectLatest: true,
        };
      });

      spinningRef.current = false;
      setSpinning(false);

      if (shouldContinueAuto) {
        const gap = delayMs(round.payout > 0n ? 320 : 120);
        autoTimerRef.current = window.setTimeout(() => {
          autoTimerRef.current = null;
          if (
            epoch === sessionEpochRef.current &&
            autoRemainingRef.current > 0
          ) {
            void executeSpinRef.current();
          }
        }, gap);
      }
    },
    [
      delayMs,
      fetchNextRound,
      snapPlayback,
      sourceResolution.finalAvailable,
      stopAuto,
      waitDelay,
    ],
  );

  executeSpinRef.current = executeSpin;

  // Spacebar shortcut for Spin (and mid-spin snap)
  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (
        shortcutsSuspended ||
        event.code !== "Space" ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        event.isComposing
      ) {
        return;
      }
      if (event.defaultPrevented) return;
      const active = document.activeElement;
      if (
        active?.closest(
          // playtest.css hides Spin's key hint for this same list.
          'button, input, select, textarea, summary, a[href], [role="button"], [role="tab"]',
        ) ||
        (active instanceof HTMLElement && active.isContentEditable)
      )
        return;
      // Portaled overlays can briefly leave focus on the body.
      for (const overlay of document.querySelectorAll(
        'dialog[open], [role="alertdialog"], [role="dialog"], [role="menu"]',
      )) {
        if (
          !overlay.closest('[hidden], [inert], [data-state="closed"]') &&
          overlay.checkVisibility?.({ visibilityProperty: true }) !== false
        )
          return;
      }
      event.preventDefault();
      if (event.repeat) return;
      void executeSpinRef.current();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [shortcutsSuspended]);

  const handleSelectSource = useCallback(
    (next: PlaytestSource) => {
      if (next === activeSourceRef.current) return;
      if (next === "final" && !sourceResolution.finalAvailable) return;
      if (next === "natural" && !sourceResolution.showFrozenNatural) return;
      setSourceChoice(next);
    },
    [sourceResolution.finalAvailable, sourceResolution.showFrozenNatural],
  );

  const handleStartAuto = useCallback(
    (count: number) => {
      if (
        activeSourceRef.current === "final" &&
        !sourceResolution.finalAvailable
      ) {
        return;
      }
      if (audioEnabledRef.current) {
        unlockPlaytestAudio();
      }
      autoRemainingRef.current = count;
      setAutoRemaining(count);
      if (!spinningRef.current) {
        void executeSpinRef.current();
      }
    },
    [sourceResolution.finalAvailable],
  );

  const handleToggleStopRule = useCallback((key: keyof AutoSpinStopRules) => {
    setStopRules((previous) => ({ ...previous, [key]: !previous[key] }));
  }, []);

  const handleToggleAudio = useCallback(() => {
    const next = toggleStageSoundCategory("playtest");
    if (next) {
      unlockPlaytestAudio();
      playAudioEnabledChime();
    }
  }, []);

  const handleChangeStartBankroll = useCallback(
    (units: number) => {
      const nextMicros = BigInt(units) * wagerMicros;
      resetSession({ nextStartBankrollMicros: nextMicros });
    },
    [resetSession],
  );

  const handleInspectSpin = useCallback(
    (index: number) => {
      setInspectedIndex(index);
      setRailTab("inspect");
      shell?.openInspector();
    },
    [shell],
  );

  const handleToggleAnte = useCallback(() => {
    if (activeSourceRef.current !== "natural-draft" || !anteModeRef.current) {
      return;
    }
    const next = !anteEnabledRef.current;
    anteEnabledRef.current = next;
    anteToggleGenRef.current += 1;
    setAnteEnabled(next);
    queueRef.current = [];
    nextFetchIndexRef.current =
      committedCountRef.current + (spinningRef.current ? 1 : 0);
    if (!spinningRef.current) {
      const anteMode = anteModeRef.current;
      patchFrame((previous, fmt) => ({
        ...previous,
        hudText: `Ready · ${
          next
            ? `${fmt(BigInt(anteMode.cost))} ${anteMode.label}`
            : `${fmt(wagerMicros)} wager`
        } per paid round`,
      }));
    }
  }, []);

  const handleBuyBonus = useCallback(
    (mode: DraftBuyBonusMode) => {
      if (activeSourceRef.current !== "natural-draft" || spinningRef.current) {
        return;
      }
      if (autoRemainingRef.current > 0) {
        stopAuto();
      }
      queueRef.current = [];
      nextFetchIndexRef.current = committedCountRef.current;
      void executeSpinRef.current(mode.id);
    },
    [stopAuto],
  );

  const handleInspectLatest = () => {
    const latest = committedCountRef.current - 1;
    if (latest >= 0) handleInspectSpin(latest);
  };

  const spinDisabled =
    (activeSource === "final" && !sourceResolution.finalAvailable) ||
    (activeSource === "natural" && !sourceResolution.showFrozenNatural);

  const sessionDraft = useMemo(() => {
    if (activeSource === "natural-draft") {
      const modeId =
        effectiveAnteActive && anteMode ? anteMode.id : linesMode.id;
      return draftValue.activeWagerModeId === modeId
        ? draftValue
        : { ...draftValue, activeWagerModeId: modeId };
    }
    const modeId = lockedRunWagerMode ? lockedRunWagerMode.id : linesMode.id;
    return draftValue.activeWagerModeId === modeId
      ? draftValue
      : { ...draftValue, activeWagerModeId: modeId };
  }, [
    activeSource,
    anteMode,
    draftValue,
    effectiveAnteActive,
    lockedRunWagerMode,
  ]);

  const sessionSnapshot: PlaytestSessionSnapshot = useMemo(
    () => ({
      source: activeSource,
      sourceResolution,
      sessionSeed,
      startBankrollMicros,
      balanceMicros,
      history,
      selectedRun,
      runReport,
      draft: sessionDraft,
      spinning,
      onChangeStartBankroll: handleChangeStartBankroll,
      onResetSession: () => resetSession(),
    }),
    [
      activeSource,
      balanceMicros,
      sessionDraft,
      handleChangeStartBankroll,
      history,
      resetSession,
      runReport,
      selectedRun,
      sessionSeed,
      sourceResolution,
      spinning,
      startBankrollMicros,
    ],
  );

  const draftMatchesRun =
    draftMathHash !== null &&
    runReport !== null &&
    draftMathHash === runReport.snapshotHash;
  const cabinetLayout =
    activeSource === "natural-draft" || draftMatchesRun
      ? draftValue.winRules?.layout
      : undefined;

  const isRunLocked = activeSource !== "natural-draft";
  const spinCostMicros = isRunLocked
    ? lockedRunWagerMicros
    : effectiveAnteActive && anteMode
      ? BigInt(anteMode.cost)
      : wagerMicros;
  const lockedLabel =
    isRunLocked &&
    (lockedRunWagerMode !== undefined ||
      anteMode !== undefined ||
      buyModes.length > 0)
      ? lockedRunWagerMode
        ? `Run locked · ${formatPayout(BigInt(lockedRunWagerMode.cost))} ${formatWagerModeName(lockedRunWagerMode)}`
        : `Run locked · Base ${formatPayout(wagerMicros)}`
      : undefined;
  const wagerDeck: CabinetWagerDeckProps | undefined = useMemo(() => {
    if (!anteMode && buyModes.length === 0 && !lockedLabel) return undefined;
    return {
      anteMode,
      anteActive: effectiveAnteActive,
      buyModes,
      spinCostText: formatPayout(spinCostMicros),
      lockedLabel,
      controlsDisabled: isRunLocked,
      disabledReason: isRunLocked ? lockedRunTooltip : undefined,
      onToggleAnte: handleToggleAnte,
      onBuyBonus: handleBuyBonus,
    };
  }, [
    anteMode,
    buyModes,
    effectiveAnteActive,
    formatPayout,
    handleBuyBonus,
    handleToggleAnte,
    isRunLocked,
    lockedLabel,
    spinCostMicros,
  ]);

  const phone = shell?.phone ?? false;
  const seedTag = sessionSeed.slice(0, 8);
  const newSeed = (
    <Button
      type="button"
      variant="secondary"
      title="Generate a fresh deterministic session seed"
      onClick={() => resetSession({ freshSeed: true })}
    >
      New seed
    </Button>
  );
  const playback = (
    <>
      <div
        className="ui-segments pt-speed"
        role="group"
        aria-label="Playback speed"
      >
        {(
          [
            [1, "1×"],
            [2, "2×"],
            [0, "Turbo"],
          ] as const
        ).map(([value, label]) => (
          <button
            type="button"
            key={label}
            aria-pressed={speed === value}
            onClick={() => changeSpeed(value)}
          >
            {label}
          </button>
        ))}
      </div>
      <button
        type="button"
        className={buttonClassName({
          variant: "secondary",
          icon: true,
          className: "pt-audio-btn",
        })}
        aria-pressed={audioEnabled}
        title={audioEnabled ? "Sound on" : "Sound off"}
        onClick={handleToggleAudio}
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 24 24"
          stroke="currentColor"
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 10v4h3l5 4V6l-5 4z" />
          <path
            d={
              audioEnabled
                ? "M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"
                : "M16 10l5 5m0-5-5 5"
            }
          />
        </svg>
      </button>
    </>
  );
  const [showFinalReason, setShowFinalReason] = useState(false);
  const finalReason = sourceResolution.finalAvailable
    ? undefined
    : sourceResolution.missingPercentText
      ? `Final Pool requires 100% coverage (${sourceResolution.missingPercentText} missing)`
      : "Generate a pool to unlock Final pool";

  return (
    <div
      {...stage}
      className="studio-playtest"
      role="region"
      aria-label="Emotiona Studio Interactive Playtest"
    >
      <div
        className="pt-cmd-strip"
        role="region"
        aria-label="Playtest controls"
      >
        <div className="pt-heading">
          <h1 className="ui-title">Playtest</h1>
          {!phone && <Chip>Exploratory</Chip>}
          {!phone && (
            <div className="ui-label">
              Seed <code title={sessionSeed}>{seedTag}</code> · never alters
              generation evidence or pool weights
            </div>
          )}
        </div>
        <div className="pt-sources">
          <div
            className="ui-segments"
            role="group"
            aria-label="Sampling source"
          >
            <button
              type="button"
              aria-pressed={activeSource === "natural-draft"}
              onClick={() => handleSelectSource("natural-draft")}
            >
              {phone ? "Natural" : "Natural draft"}
            </button>
            {sourceResolution.showFrozenNatural && (
              <button
                type="button"
                aria-pressed={activeSource === "natural"}
                onClick={() => handleSelectSource("natural")}
              >
                {phone ? "Frozen" : "Frozen Run · Natural"}
              </button>
            )}
            <button
              type="button"
              aria-pressed={activeSource === "final"}
              aria-disabled={!sourceResolution.finalAvailable}
              aria-description={finalReason}
              onFocus={() => setShowFinalReason(true)}
              onBlur={() => setShowFinalReason(false)}
              onPointerEnter={(event) => {
                if (event.pointerType === "mouse") setShowFinalReason(true);
              }}
              onPointerLeave={(event) => {
                if (
                  event.pointerType === "mouse" &&
                  !event.currentTarget.matches(":focus")
                )
                  setShowFinalReason(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape") setShowFinalReason(false);
              }}
              onClick={(event) => {
                if (finalReason) {
                  event.currentTarget.focus();
                  setShowFinalReason(true);
                } else handleSelectSource("final");
              }}
            >
              Final pool
            </button>
          </div>
          {showFinalReason && finalReason && (
            <span role="tooltip" className="pt-source-reason">
              {finalReason}
            </span>
          )}
        </div>
        {!phone && newSeed}
      </div>
      {sourceResolution.notice && (
        <div className="pt-notice" role="status">
          <span>
            <strong>{sourceResolution.notice.headline}</strong>{" "}
            {sourceResolution.notice.body}
          </span>
          <button
            type="button"
            className="pt-mini-icon-btn"
            onClick={() => openStage(sourceResolution.notice!.actionStage)}
          >
            {sourceResolution.notice.actionLabel}
          </button>
        </div>
      )}

      {hasRoundCounter && (
        <div
          className="pt-notice"
          role="status"
          aria-label="Paid-round counter status"
        >
          <span>
            <strong>
              Counter {persistedCounter}/
              {draftValue.gridEffects?.roundCounter?.threshold ?? 7}
            </strong>
            {counterHydrating && " · Syncing persisted counter…"}
            {!counterHydrating && lastCounterInfo && (
              <>
                {" · "}
                Entry {lastCounterInfo.entry} + {lastCounterInfo.visible}{" "}
                markers → Exit {lastCounterInfo.exit}
                {lastCounterInfo.converted
                  ? " · Mystery converted markers to wilds (reset to 0)"
                  : ""}
                {lastCounterInfo.replayed ? " · Reconciled retry" : ""}
              </>
            )}
          </span>
          {counterHydrationError && (
            <button
              type="button"
              className="pt-mini-icon-btn"
              onClick={() => setCounterHydrationTick((tick) => tick + 1)}
            >
              Retry sync
            </button>
          )}
          <label
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "0.4rem",
            }}
          >
            Stake
            <select
              aria-label="Paid-round counter stake"
              disabled={spinning || counterHydrating}
              value={counterStakeMicros.toString()}
              onChange={(event) => {
                const nextStake = BigInt(event.currentTarget.value);
                setCounterStakeMicros(nextStake);
                setLastCounterInfo(null);
              }}
            >
              <option value="1000000">1×</option>
              <option value="2000000">2×</option>
              <option value="5000000">5×</option>
            </select>
          </label>
        </div>
      )}

      {counterHydrationError && (
        <div className="pt-error-banner" role="alert">
          <span>{counterHydrationError}</span>
        </div>
      )}

      {errorMessage && (
        <div className="pt-error-banner" role="alert">
          <span>{errorMessage}</span>
          <button
            type="button"
            className="pt-mini-icon-btn"
            onClick={() => setErrorMessage(null)}
          >
            Dismiss
          </button>
        </div>
      )}

      <LiveMathCabinet
        frame={frame}
        phone={phone}
        spinNumber={history.length + (spinning ? 1 : 0)}
        seedTag={seedTag}
        newSeed={newSeed}
        playback={playback}
        symbols={draftValue.symbols}
        layout={cabinetLayout}
        themeKit={themeKit}
        spinDisabled={spinDisabled}
        autoDisabled={spinDisabled}
        spinning={spinning}
        autoRemaining={autoRemaining}
        stopRules={stopRules}
        wagerDeck={wagerDeck}
        onSpin={() => void executeSpin()}
        onSkipFeature={snapPlayback}
        onStartAuto={handleStartAuto}
        onStopAuto={() => stopAuto("Auto-Spin stopped")}
        onToggleStopRule={handleToggleStopRule}
        onInspectLatest={renderRightRail ? undefined : handleInspectLatest}
      />

      {renderRightRail ? (
        renderRightRail(sessionSnapshot)
      ) : (
        <PlaytestTelemetryRail
          shell={shell}
          snapshot={sessionSnapshot}
          naturalReference={naturalReference}
          activeTab={railTab}
          inspectedIndex={inspectedIndex}
          onSelectTab={setRailTab}
          onInspectSpin={handleInspectSpin}
        />
      )}
    </div>
  );
}
