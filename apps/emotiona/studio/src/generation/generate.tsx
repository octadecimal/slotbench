import { Button } from "@slotbench/ui/button";
import { createPortal } from "react-dom";
import { TabPanel as SegmentedPanel } from "@slotbench/ui/tabs";
import { GenerateHeader } from "./actions";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { baseWager } from "../round-contract/composed";
import { resolveLines } from "../round-contract/resolution";
import { isCategoryAudible, unlockAudio } from "../preferences/sound-engine";
import { useStudioSelector, useStudioValue } from "../model/draft";
import { useRunMatch } from "../runs/draft-notice";
import { useStudioSavedGameId } from "../stage-kit/saved-game-id";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import { linesAuthoringJson } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { orchardFreeSpinsTourSeedPrefix } from "../model/orchard-free-spins";
import type { EditorProps } from "../model/registry";
import { formatWagerMultiple } from "../model/wager-modes";
import { useRunWager } from "./use-run-wager";
import {
  resolveActiveTargets,
  withActiveTargets,
} from "../model/active-targets";
import { feasibilityPlan } from "../runs/feasibility-client";
import { buildAllocationLedger } from "../model/lines-allocation";
import type { LinesAllocationInput } from "../model/lines-allocation";
import { targetSelection } from "../model/live-mix-display";
import {
  registerTourEphemeralJob,
  unregisterTourEphemeralJob,
} from "../runs/ephemeral-jobs";
import { emitTourEvent, useTourHost } from "../stage-kit/signals";
import {
  changeGenerationJob,
  extendGenerationJob,
  GenerationEvidenceError,
  generationMessage,
  GenerationRequestError,
  missingGeneration,
  newGenerationId,
  readGenerationJob,
  reclassifyGenerationJob,
  requireGenerationOwner,
  submitGeneration,
} from "../runs/client";
import type { GenerationJob, GenerationSettings } from "../runs/client";
import {
  BucketInspectorContent,
  buildPlaceholderGroups,
  Discovery,
} from "./discovery";
import type { CommandStripProps, DiscoveryInspectorContext } from "./discovery";
import {
  readLiveGeneration,
  renewGenerationDeadline,
  writeLiveGeneration,
} from "../runs/live-state";
import type { LiveGeneration } from "../runs/live-state";
import {
  canExtendSource,
  describeGenerationFailure,
  inferredReportFailure,
  shortfallCount,
} from "./recovery";
import type { GenerationReport } from "../runs/report";
import { useTrackRun } from "../runs/draft-runs";
import { useGenerationSelection } from "../runs/selection";
import type { SavedGenerationRun } from "../runs/selection";
import {
  PoolImpactContent,
  RetainedWeightInspector,
  useWeightInspectorPlacement,
} from "./weight-inspector";
import type {
  WeightInspectorSnapshot,
  WeightInspectorTarget,
} from "./weight-inspector";
import { LiveJob, summarizeStatus } from "./generate/live-job";
import {
  presets,
  budgetName,
  GenerateInspectorTabs,
  useIsPhoneViewport,
  useIsTabletViewport,
  withRounds,
} from "./generate/presets";
import type {
  Budget,
  Extension,
  PresetName,
  RailMode,
} from "./generate/presets";
import { validBudget } from "./generate/rail";
import type { BudgetDraftState } from "./generate/rail";
import { buildRecoveryModel } from "./generate/recovery-model";
import { RunConsoleContent } from "./generate/run-console";
import { SavedResultsPanel } from "./generate/saved-results-panel";
import { requestedBudget } from "./requested-budget";
import "./generation.css";

export function retainedOutcomesFloor(
  targets: LinesDraft["targets"],
  wager: bigint = baseWager,
): number {
  const ledger = buildAllocationLedger(targets, wager);
  const zeroFloor =
    ledger.zero.probability.numerator > 0n
      ? Math.max(1, ledger.zero.minima.distinctSeeds ?? 0)
      : 0;
  const rangesFloor = ledger.ranges.reduce((total, range) => {
    const exactFloor = range.exacts.reduce(
      (sum, exact) =>
        exact.probability.numerator > 0n
          ? sum + Math.max(1, exact.minima.distinctSeeds ?? 0)
          : sum,
      0,
    );
    return total + Math.max(exactFloor, range.minima.distinctSeeds ?? 0);
  }, 0);
  return zeroFloor + rangesFloor;
}

function GenerateWorkspace({
  draft,
  owner,
  onViewTarget,
  onAnalyze,
  onPlaytest,
}: {
  draft: EditorProps<LinesDraft>["draft"];
  owner: string;
  onViewTarget?:
    | ((group: GenerationReport["groups"][number], payout?: bigint) => void)
    | undefined;
  onAnalyze?: (() => void) | undefined;
  onPlaytest?: (() => void) | undefined;
}) {
  const selection = useGenerationSelection();
  const weights = useWeightInspectorPlacement();
  const tourHost = useTourHost();
  const savedGameId = useStudioSavedGameId();
  const track = useTrackRun();
  const storage = selection?.storage ?? "persistent";
  const {
    active: stageActive,
    openInspector,
    closeInspector,
  } = useStageInspector();
  const isTablet = useIsTabletViewport();
  const isPhone = useIsPhoneViewport();
  const revisionValue = useStudioSelector(draft.revision, ({ value }) => value);
  const activeTarget = useMemo(
    () => (revisionValue ? resolveActiveTargets(revisionValue) : null),
    [revisionValue],
  );
  const targets = activeTarget?.mix;
  const wager = activeTarget?.wager ?? baseWager;
  const savedRunWager = useRunWager(
    selection?.current?.id,
    selection?.current?.inputDigest,
  );
  const displayWager =
    selection?.current && selection.report ? savedRunWager : wager;
  const wagerBadge = activeTarget?.active
    ? `${formatWagerMultiple(activeTarget.wager)} ${activeTarget.active.label}`
    : undefined;
  const roundTargetsRevision = useStudioSelector(draft.revision, ({ id }) =>
    activeTarget?.mix.roundTargets?.length ? id : undefined,
  );
  const retainedFloor = useMemo(
    () => (targets ? retainedOutcomesFloor(targets, wager) : 0),
    [targets, wager],
  );
  const defaultPreset: PresetName = "Standard";
  const [selectedPreset, setSelectedPreset] =
    useState<PresetName>(defaultPreset);
  const [customMode, setCustomMode] = useState(false);
  const [customBudget, setCustomBudget] = useState<Budget>(() => ({
    seedBudget: presets[defaultPreset].seedBudget,
    maxRetained: presets[defaultPreset].maxRetained,
    seconds: presets[defaultPreset].seconds,
  }));
  const [approvedRevision, setApprovedRevision] = useState<number>();
  const budgetDraft: BudgetDraftState = {
    customMode,
    customBudget,
    approvedRevision,
    setCustomMode,
    setCustomBudget,
    setApprovedRevision,
  };
  const activePresetBudget = customMode
    ? customBudget
    : presets[selectedPreset];
  const placeholderGroups = useMemo(
    () =>
      buildPlaceholderGroups(targets, activePresetBudget.maxRetained, wager),
    [targets, activePresetBudget.maxRetained, wager],
  );
  const [live, setLive] = useState(() =>
    storage === "memory"
      ? readLiveGeneration(owner, "memory")
      : readLiveGeneration(owner),
  );
  const [launchedJobId, setLaunchedJobId] = useState<string | null>(null);
  const [railMode, setRailMode] = useState<RailMode>(() =>
    live ? "bucket" : "run",
  );
  const [weightTarget, setWeightTarget] = useState<WeightInspectorTarget>();
  const [weightSnapshot, setWeightSnapshot] =
    useState<WeightInspectorSnapshot | null>(null);
  const [refinedId, setRefinedId] = useState<string>();
  const targetToken = useRef(0);
  const hasEnteredStage = useRef(false);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [savedExtension, setSavedExtension] = useState(false);
  const [savedConfirmDrop, setSavedConfirmDrop] = useState(false);
  const canEditDraft = typeof draft.edit === "function";
  const action = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (action.current) {
        action.current.abort();
        action.current = null;
        setBusy(false);
      }
    },
    [],
  );

  // Auto-open the right rail to Search console on idle desktop mount.
  useEffect(() => {
    if (!stageActive || hasEnteredStage.current) return;
    hasEnteredStage.current = true;
    if (!live && !window.matchMedia("(max-width: 640px)").matches)
      openInspector();
  }, [live, openInspector, stageActive]);

  const handleSelectRailMode = useCallback((mode: RailMode) => {
    setRailMode(mode);
    if (mode === "weights") {
      emitTourEvent({ type: "generate:weights" });
    } else {
      setWeightTarget(undefined);
    }
  }, []);

  // Another part of Studio may open Generate with a budget. It fills in the
  // form and starts nothing.
  const budgetRequest = requestedBudget(draft);
  const requestedRounds = useStudioValue(budgetRequest);
  useEffect(() => {
    if (requestedRounds === null) return;
    budgetRequest.set(null);
    const { preset, budget } = withRounds(activePresetBudget, requestedRounds);
    if (preset) setSelectedPreset(preset);
    else setCustomBudget(budget);
    setCustomMode(!preset);
    handleSelectRailMode("run");
    if (!isPhone) openInspector();
  }, [
    activePresetBudget,
    budgetRequest,
    handleSelectRailMode,
    isPhone,
    openInspector,
    requestedRounds,
  ]);

  const handleOpenWeightPayout = useCallback(
    (groupId: string, payout: bigint) => {
      targetToken.current += 1;
      setWeightTarget({ groupId, payout, token: targetToken.current });
      setRailMode("weights");
      emitTourEvent({ type: "generate:weights" });
      openInspector();
    },
    [openInspector],
  );

  const handleSavedWeights = useCallback(
    (run: SavedGenerationRun, report: GenerationReport) => {
      selection?.select(run, report);
      setRefinedId(run.id);
      if (weightSnapshot?.activePayout) {
        targetToken.current += 1;
        setWeightTarget({
          token: targetToken.current,
          payout: weightSnapshot.activePayout.payout,
        });
      }
    },
    [selection, weightSnapshot],
  );

  function publish(next: LiveGeneration | null) {
    setLive(next);
    if (storage === "memory") writeLiveGeneration(owner, next, "memory");
    else writeLiveGeneration(owner, next);
  }

  async function enqueue(
    id: string,
    budget: Budget,
    send: (signal: AbortSignal) => Promise<GenerationJob>,
    admit: (work: () => Promise<GenerationJob>) => Promise<GenerationJob>,
    onAdmitted?: () => void,
  ) {
    if (action.current) return;
    const request = new AbortController();
    const { signal } = request;
    action.current = request;
    setBusy(true);
    setIssue("");
    try {
      const job = await admit(async () => {
        try {
          return await send(signal);
        } catch (error) {
          if (
            signal.aborted ||
            error instanceof GenerationEvidenceError ||
            (error instanceof GenerationRequestError && error.status < 500)
          )
            throw error;
          try {
            await requireGenerationOwner(owner, signal);
            return await readGenerationJob(id, signal);
          } catch (recovery) {
            if (!missingGeneration(recovery)) throw recovery;
            return await send(signal);
          }
        }
      });
      if (signal.aborted) return;
      onAdmitted?.();
      const next = {
        id,
        seconds: budget.seconds,
        inputDigest: job.inputDigest,
      };
      if (storage === "memory") renewGenerationDeadline(owner, next, "memory");
      else renewGenerationDeadline(owner, next);
      setLaunchedJobId(id);
      setSavedExtension(false);
      setSavedConfirmDrop(false);
      handleSelectRailMode("bucket");
      publish(next);
      if (isPhone) {
        closeInspector();
      }
      emitTourEvent({ type: "generate:started", jobId: id });
    } catch (error) {
      unregisterTourEphemeralJob(id);
      if (!signal.aborted) setIssue(generationMessage(error));
      emitTourEvent({ type: "generate:failed", jobId: id });
    } finally {
      if (!signal.aborted) {
        action.current = null;
        setBusy(false);
      }
    }
  }

  function canSearch(approvedRevision?: number) {
    const { id: revisionId, value: current } = draft.revision.get();
    const resolved = resolveActiveTargets(current);
    if (resolved.mix.roundTargets?.length && revisionId !== approvedRevision) {
      setIssue(
        "Choose payout-only search to proceed with complete-round targets applied.",
      );
      return false;
    }
    return true;
  }

  function start(budget: Budget, approvedRevision?: number) {
    if (!canSearch(approvedRevision)) return;
    const current = draft.revision.get().value;
    const resolved = resolveActiveTargets(current);
    const id = newGenerationId();
    const authoring: unknown = JSON.parse(linesAuthoringJson(current));
    const plan = feasibilityPlan(
      buildAllocationLedger(resolved.mix, resolved.wager),
    );
    const { seedBudget, maxRetained } = budget;
    const ephemeral = Boolean(tourHost?.active);
    const settings: GenerationSettings = {
      seedPrefix: ephemeral
        ? [...orchardFreeSpinsTourSeedPrefix]
        : Array.from(crypto.getRandomValues(new Uint8Array(24))),
      seedBudget,
      maxRetained,
      evidenceSeeds: Math.min(64, seedBudget),
      enumerationLimit: 10_000,
      retentionPolicy: "per-bucket",
    };
    if (ephemeral) {
      registerTourEphemeralJob(id, () =>
        changeGenerationJob(
          id,
          "cancel",
          owner,
          AbortSignal.timeout(5_000),
        ).then(
          () => undefined,
          () => undefined,
        ),
      );
    }
    const gameId = !ephemeral ? savedGameId : undefined;
    void enqueue(
      id,
      budget,
      (signal) =>
        submitGeneration(
          {
            owner,
            id,
            draft: authoring,
            plan,
            settings,
            ...(gameId !== undefined ? { gameId } : {}),
            ...(ephemeral ? { ephemeral: true } : {}),
          },
          signal,
        ),
      (work) => (gameId === undefined && !ephemeral ? track(id, work) : work()),
    );
  }

  function extend(
    source: Extension,
    { seedBudget, maxRetained, seconds }: Budget,
    approvedRevision?: number,
  ) {
    if (!canSearch(approvedRevision)) return;
    const id = newGenerationId();
    const budget = { seedBudget, maxRetained, seconds };
    void enqueue(
      id,
      budget,
      (signal) =>
        extendGenerationJob(
          source.id,
          { owner, id, seedBudget, maxRetained },
          signal,
        ),
      (work) => track(id, work, source.id),
    );
  }

  function reclassify(
    sourceId: string,
    report: GenerationReport,
    nextTargets: LinesAllocationInput,
    editLabel: string,
    approvedRevision?: number,
  ) {
    if (!canSearch(approvedRevision)) return;
    const current = draft.revision.get().value;
    const resolved = resolveActiveTargets(current);
    const id = newGenerationId();
    const plan = feasibilityPlan(
      buildAllocationLedger(nextTargets, resolved.wager),
    );
    const budget: Budget = {
      seedBudget: report.seedBudget,
      maxRetained: report.maxRetained,
      seconds: presets.Standard.seconds,
    };
    void enqueue(
      id,
      budget,
      async (signal) => {
        const { mathHash } = await resolveLines(linesAuthoringJson(current));
        if (signal.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        if (mathHash !== report.snapshotHash) {
          throw new GenerationEvidenceError(
            "Game rules changed since this search. Start a new search to apply updated targets.",
          );
        }
        return reclassifyGenerationJob(
          sourceId,
          { owner, id, mathHash: report.snapshotHash, plan },
          signal,
        );
      },
      (work) => track(id, work, sourceId),
      () => {
        if (typeof draft.edit === "function") {
          draft.edit(editLabel, (value) =>
            withActiveTargets(value, nextTargets),
          );
        }
      },
    );
  }

  const openRunRail = useCallback(() => {
    handleSelectRailMode("run");
    openInspector();
  }, [handleSelectRailMode, openInspector]);

  const savedReport = selection?.report ?? null;
  const savedRunId = selection?.current?.id ?? null;
  useEffect(() => {
    setSavedExtension(false);
    setSavedConfirmDrop(false);
  }, [savedRunId]);
  const canInspectWeights = Boolean(selection?.current && savedReport);
  const savedStatus = savedReport
    ? summarizeStatus(savedReport)
    : { hasGap: false, label: "Ready" };
  const savedFailure = savedReport ? inferredReportFailure(savedReport) : null;
  const savedFailureMessage = describeGenerationFailure(
    savedFailure,
    savedReport,
  );
  const savedSource: Extension | null =
    savedReport && savedStatus.hasGap && selection?.current
      ? {
          id: selection.current.id,
          seedCount: savedReport.seedBudget,
          maxRetained: savedReport.maxRetained,
          failure: savedFailure,
          retentionPolicy: savedReport.retentionPolicy,
        }
      : null;
  const canExtendSaved = Boolean(savedSource && canExtendSource(savedSource));
  const savedRecovery = buildRecoveryModel({
    source: savedSource,
    report: savedStatus.hasGap ? savedReport : null,
    targets,
    wager,
    canEditDraft,
    retainedFloor,
    busy,
    payoutOnly: roundTargetsRevision !== undefined,
    onQuickExtend: (source, budget) => extend(source, budget),
    onOpenExtension: () => {
      setSavedExtension(true);
      openRunRail();
    },
    onReclassify: reclassify,
    onOpenDropConfirm: () => {
      setSavedConfirmDrop(true);
      openRunRail();
    },
    onViewTarget,
  });
  const savedFrames = useMemo(
    () => (savedReport ? [{ time: 0, segment: 0, report: savedReport }] : []),
    [savedReport],
  );
  const savedGapCount =
    savedReport && savedStatus.hasGap ? shortfallCount(savedReport) : 0;
  const savedMatch = useRunMatch(
    revisionValue,
    !live && savedReport ? selection?.frozen : undefined,
  );
  const isWorkspaceIdle = !live && !savedReport;

  const idleCompletionReason =
    savedReport && !savedStatus.hasGap
      ? savedReport.searched < savedReport.seedBudget
        ? "All payout buckets filled early"
        : "All payout buckets filled"
      : undefined;

  const idleCommandBar: Omit<CommandStripProps, "progressPct"> = {
    statusText: savedReport
      ? savedStatus.hasGap
        ? "Budget reached"
        : "Search complete"
      : "Ready to discover",
    completionReason: idleCompletionReason,
    beaconState: savedReport ? (savedStatus.hasGap ? "warn" : "done") : "idle",
    cursor: {
      searched: savedReport?.searched ?? 0,
      budget: savedReport?.seedBudget ?? activePresetBudget.seedBudget,
    },
    jobIdShort: selection?.current
      ? selection.current.id.slice(0, 8)
      : undefined,
    wagerBadge,

    shortfallBadge: savedGapCount > 0 ? savedGapCount : undefined,
    onReviewShortfall: savedGapCount > 0 ? openRunRail : undefined,
    onExtendBudget:
      canExtendSaved && !savedExtension
        ? () => {
            setSavedExtension(true);
            openRunRail();
          }
        : undefined,
    failureMessage: savedStatus.hasGap ? savedFailureMessage : undefined,
    preferTargetRecovery: savedRecovery.preferTargetRecovery,
    recoveryActions: savedStatus.hasGap
      ? savedRecovery.commandActions
      : undefined,
    onStartDefault:
      !savedReport && roundTargetsRevision === undefined
        ? () => {
            if (isCategoryAudible("generation")) unlockAudio();
            start(activePresetBudget);
          }
        : undefined,
    onSearchAgain:
      savedReport && roundTargetsRevision === undefined
        ? () => {
            if (isCategoryAudible("generation")) unlockAudio();
            start(activePresetBudget);
          }
        : undefined,
    startDisabled:
      busy ||
      retainedFloor > activePresetBudget.maxRetained ||
      !validBudget(activePresetBudget),
    onAnalyze:
      savedReport && !savedStatus.hasGap && onAnalyze ? onAnalyze : undefined,
    onOpenBudget: openRunRail,
  };

  const idleRailTitle =
    railMode === "bucket"
      ? "Bucket inspector"
      : railMode === "weights"
        ? "Pattern weights"
        : savedReport
          ? "Run & budget"
          : "Search console";

  const tabsId = useId();

  function renderIdleRail({
    group,
    shade,
    isIdle,
    filling,
    displayReport,
  }: DiscoveryInspectorContext) {
    if (!stageActive) return null;
    return (
      <StageInspector title={idleRailTitle}>
        <div className="generation-rail-console">
          <GenerateInspectorTabs
            tabsId={tabsId}
            railMode={railMode}
            hasGap={savedGapCount > 0}
            onSelectMode={handleSelectRailMode}
          />
          <SegmentedPanel
            tabsId={tabsId}
            name="bucket"
            active={railMode === "bucket"}
          >
            <BucketInspectorContent
              runId={selection?.current?.id}
              snapshot={displayReport?.snapshotHash}
              group={group}
              shade={shade}
              isIdle={isIdle}
              filling={filling}
              weightedPayouts={weightSnapshot?.weightedPayouts}
              dirtyPayout={weightSnapshot?.dirtyPayout}
              onInspectPayout={
                canInspectWeights ? handleOpenWeightPayout : undefined
              }
              onViewTarget={onViewTarget}
              wager={displayWager}
            />
          </SegmentedPanel>
          <SegmentedPanel
            tabsId={tabsId}
            name="run"
            active={railMode === "run"}
          >
            <RunConsoleContent
              slotStart={
                railMode === "run" &&
                Boolean(idleCommandBar.onStartDefault && !isPhone)
              }
              isIdle={!savedReport}
              activeReport={savedReport}
              hasGap={savedStatus.hasGap}
              failureMessage={
                savedStatus.hasGap ? savedFailureMessage : undefined
              }
              recovery={savedRecovery.railRecovery}
              confirmDropOpen={savedConfirmDrop}
              onConfirmDropChange={setSavedConfirmDrop}
              extensionSource={
                canExtendSaved && savedExtension && savedSource
                  ? savedSource
                  : undefined
              }
              onCloseExtension={
                savedExtension ? () => setSavedExtension(false) : undefined
              }
              busy={busy}
              selectedPreset={selectedPreset}
              onSelectPreset={setSelectedPreset}
              budgetDraft={budgetDraft}
              start={start}
              extend={extend}
              roundTargetsRevision={roundTargetsRevision}
              retainedFloor={retainedFloor}
              showSavedResults={false}
              refinedId={refinedId}
              onAnalyze={savedReport && onAnalyze ? onAnalyze : undefined}
              onPlaytest={savedReport && onPlaytest ? onPlaytest : undefined}
            />
          </SegmentedPanel>
          <SegmentedPanel
            tabsId={tabsId}
            name="weights"
            active={railMode === "weights"}
          >
            {canInspectWeights && selection?.current ? (
              isTablet ? (
                <PoolImpactContent
                  snapshot={weightSnapshot}
                  report={savedReport}
                  hasGap={savedStatus.hasGap}
                  onReviewShortfall={() => handleSelectRailMode("run")}
                  onCloseWeights={() => handleSelectRailMode("bucket")}
                />
              ) : (
                <div className="generation-rail-weights">
                  {refinedId && selection.current.id === refinedId && (
                    <p role="status" className="generation-rail-note">
                      Saved a new result. Verify it before export.
                    </p>
                  )}
                  <details className="generation-rail-details">
                    <summary>Pool impact</summary>
                    <div className="generation-rail-details-body">
                      <PoolImpactContent
                        snapshot={weightSnapshot}
                        report={savedReport}
                        hasGap={savedStatus.hasGap}
                        onReviewShortfall={() => handleSelectRailMode("run")}
                        onCloseWeights={() => handleSelectRailMode("bucket")}
                      />
                    </div>
                  </details>
                  <div ref={weights.mount} />
                </div>
              )
            ) : (
              <div className="generation-bucket-empty">
                <h3>No saved result selected</h3>
                <p>
                  Start a search or select a saved result in Run to adjust
                  pattern weights while keeping exact payout math locked.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => handleSelectRailMode("run")}
                >
                  Open Search console
                </Button>
              </div>
            )}
          </SegmentedPanel>
        </div>
      </StageInspector>
    );
  }

  return (
    <div
      className={`generation-workspace${isWorkspaceIdle ? " generation-is-idle" : ""}`}
    >
      {roundTargetsRevision !== undefined && (
        <p role="status" className="generation-inline-notice">
          Searches and saved results cover payout targets only. Check
          complete-round targets in Targets.
        </p>
      )}
      {issue && (
        <p role="alert" className="generation-inline-alert">
          {issue}
        </p>
      )}
      {live ? (
        <LiveJob
          draft={draft}
          draftValue={revisionValue}
          isPhone={isPhone}
          key={live.id}
          live={live}
          owner={owner}
          autoPlay={launchedJobId === live.id}
          placeholderGroups={placeholderGroups}
          selectedPreset={selectedPreset}
          onSelectPreset={setSelectedPreset}
          budgetDraft={budgetDraft}
          start={start}
          extend={extend}
          reclassify={reclassify}
          targets={targets}
          wager={wager}
          wagerBadge={wagerBadge}
          canEditDraft={canEditDraft}
          busy={busy}
          roundTargetsRevision={roundTargetsRevision}
          retainedFloor={retainedFloor}
          railMode={railMode}
          onSelectRailMode={handleSelectRailMode}
          weightTarget={weightTarget}
          weightSnapshot={weightSnapshot}
          onOpenWeightPayout={handleOpenWeightPayout}
          onInspectChange={setWeightSnapshot}
          onSavedWeights={handleSavedWeights}
          refinedId={refinedId}
          isTablet={isTablet}
          onViewTarget={onViewTarget}
          onAnalyze={onAnalyze}
          onPlaytest={onPlaytest}
          forget={() => publish(null)}
        />
      ) : (
        <>
          <GenerateHeader
            draft={draft}
            active={stageActive}
            command={idleCommandBar}
            reviewPayoutOnly={
              !savedReport && roundTargetsRevision !== undefined
            }
            phone={isPhone}
            stale={savedMatch === "changed" || savedMatch === "unconfirmed"}
            payoutOnly={roundTargetsRevision !== undefined}
            preset={
              savedReport
                ? budgetName(savedReport.seedBudget, savedReport.maxRetained)
                : customMode
                  ? "Custom"
                  : selectedPreset
            }
          />
          <Discovery
            frames={savedFrames}
            placeholderGroups={placeholderGroups}
            placeholderMaxRetained={activePresetBudget.maxRetained}
            runId={selection?.current?.id}
            commandBar={idleCommandBar}
            onSelectBucket={() => handleSelectRailMode("bucket")}
            onViewTarget={onViewTarget}
            weightedPayouts={weightSnapshot?.weightedPayouts}
            dirtyPayout={weightSnapshot?.dirtyPayout}
            onInspectPayout={
              canInspectWeights ? handleOpenWeightPayout : undefined
            }
            renderInspector={renderIdleRail}
            wager={displayWager}
          />
          <SavedResultsPanel
            refinedId={refinedId}
            shown={
              selection?.current
                ? { id: selection.current.id, match: savedMatch }
                : undefined
            }
          />
          {isTablet && canInspectWeights && selection?.current && (
            <section
              className="studio-preview-card generation-card generation-tablet-weights"
              aria-label="Pattern weights"
              hidden={railMode !== "weights"}
              inert={railMode !== "weights"}
            >
              <div ref={weights.mount} />
            </section>
          )}
          {canInspectWeights &&
            selection?.current &&
            createPortal(
              <RetainedWeightInspector
                active={railMode === "weights"}
                run={selection.current}
                owner={selection.owner}
                initialTarget={weightTarget}
                onInspectChange={setWeightSnapshot}
                onSaved={handleSavedWeights}
              />,
              weights.target,
            )}
        </>
      )}
    </div>
  );
}

export function Generate({
  draft,
  stage,
  available,
  openStage,
  openPlaytest,
}: EditorProps<LinesDraft>) {
  const selection = useGenerationSelection();
  const onViewTarget = available.includes("targets")
    ? (group: GenerationReport["groups"][number], payout?: bigint) => {
        const targets = resolveActiveTargets(draft.revision.get().value).mix;
        const firstPayout = payout ?? group.buckets[0]?.payout;
        if (group.id === "0" || firstPayout === 0n) {
          draft.select(targetSelection({ range: -1 }));
        } else if (firstPayout !== undefined) {
          const index = targets.ranges.findIndex(
            (range, index) =>
              range.lower <= firstPayout &&
              (firstPayout < range.upper ||
                (index === targets.ranges.length - 1 &&
                  firstPayout === range.upper)),
          );
          if (index >= 0) {
            const exact =
              payout !== undefined &&
              targets.ranges[index]?.exacts.some(
                (exact) => exact.payout === payout,
              );
            draft.select(
              targetSelection(
                exact ? { range: index, payout } : { range: index },
              ),
            );
          }
        }
        openStage("targets");
      }
    : undefined;
  return selection ? (
    <>
      <GenerateWorkspace
        key={selection.owner}
        draft={draft}
        owner={selection.owner}
        onViewTarget={onViewTarget}
        onAnalyze={
          available.includes("analyze") ? () => openStage("analyze") : undefined
        }
        onPlaytest={
          openPlaytest
            ? () => openPlaytest({ fromStage: "generate" })
            : undefined
        }
      />
    </>
  ) : (
    <section
      className="studio-preview-card generation-card"
      aria-label={`Stage ${stage}`}
    >
      <h2>Generation</h2>
      <p>Sign in to run searches for this draft.</p>
    </section>
  );
}
