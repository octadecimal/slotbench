import { Button } from "@slotbench/ui/button";
import { createPortal } from "react-dom";
import { TabPanel as SegmentedPanel } from "@slotbench/ui/tabs";
import { GenerateHeader } from "../actions";
import type { StudioDraft } from "../../model/draft";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import {
  StageInspector,
  useStageInspector,
} from "../../stage-kit/inspector-slot";
import type { LinesDraft } from "../../model/lines-draft";
import type { LinesAllocationInput } from "../../model/lines-allocation";
import { unregisterTourEphemeralJob } from "../../runs/ephemeral-jobs";
import { emitTourEvent } from "../../stage-kit/signals";
import type { GenerationJob } from "../../runs/client";
import {
  BucketInspectorContent,
  CommandStrip,
  Discovery,
  vesselShade,
} from "../discovery";
import type {
  CommandStripProps,
  DiscoveryInspectorContext,
} from "../discovery";
import { isWorking, useLiveGeneration } from "../live-run";
import type { LiveGeneration } from "../../runs/live-state";
import {
  canExtendSource,
  describeGenerationFailure,
  shortfallCount,
} from "../recovery";
import type { GenerationReport } from "../../runs/report";
import { useGenerationSelection } from "../../runs/selection";
import type { SavedGenerationRun } from "../../runs/selection";
import { useRunWager } from "../use-run-wager";
import {
  PoolImpactContent,
  RetainedWeightInspector,
  useWeightInspectorPlacement,
} from "../weight-inspector";
import type {
  WeightInspectorSnapshot,
  WeightInspectorTarget,
} from "../weight-inspector";
import { budgetName, presets, GenerateInspectorTabs } from "./presets";
import type { Budget, Extension, PresetName, RailMode } from "./presets";
import { validBudget } from "./rail";
import type { BudgetDraftState } from "./rail";
import { isCategoryAudible, unlockAudio } from "../../preferences/sound-engine";
import { useRunMatch } from "../../runs/draft-notice";
import { buildRecoveryModel } from "./recovery-model";
import { RunConsoleContent } from "./run-console";
import { SavedResultsPanel } from "./saved-results-panel";

const stateLabels: Record<GenerationJob["state"], string> = {
  queued: "Queued",
  running: "Discovering outcomes",
  paused: "Job paused",
  cancelled: "Search ended",
  failed: "Budget reached",
  succeeded: "Search complete",
};

export function summarizeStatus(
  report: GenerationReport,
  job?: GenerationJob | null,
) {
  const hasGap =
    report.missingKeys > 0 ||
    report.shortfalls.length > 0 ||
    Boolean(job?.state === "failed" && job.failure !== null);
  const label =
    job && isWorking(job)
      ? "Discovering outcomes"
      : job?.state === "paused"
        ? "Job paused"
        : report.saturated && hasGap
          ? "All buckets saturated"
          : hasGap
            ? "Budget reached"
            : "Quotas filled";

  return { hasGap, label };
}

export function LiveJob({
  draft,
  draftValue,
  isPhone,
  live,
  owner,
  autoPlay,
  placeholderGroups,
  selectedPreset,
  onSelectPreset,
  budgetDraft,
  forget,
  start,
  extend,
  reclassify,
  targets,
  wager,
  wagerBadge,
  canEditDraft,
  busy,
  roundTargetsRevision,
  retainedFloor,
  railMode,
  onSelectRailMode,
  weightTarget,
  weightSnapshot,
  onOpenWeightPayout,
  onInspectChange,
  onSavedWeights,
  refinedId,
  isTablet,
  onViewTarget,
  onAnalyze,
  onPlaytest,
}: {
  draft: StudioDraft<LinesDraft>;
  draftValue: LinesDraft | null | undefined;
  isPhone: boolean;
  live: LiveGeneration;
  owner: string;
  autoPlay: boolean;
  placeholderGroups: GenerationReport["groups"];
  selectedPreset: PresetName;
  onSelectPreset: (preset: PresetName) => void;
  budgetDraft: BudgetDraftState;
  forget: () => void;
  start: (budget: Budget, approvedRevision?: number) => void;
  extend: (
    source: Extension,
    budget: Budget,
    approvedRevision?: number,
  ) => void;
  reclassify: (
    sourceId: string,
    report: GenerationReport,
    nextTargets: LinesAllocationInput,
    editLabel: string,
  ) => void;
  targets: LinesDraft["targets"] | undefined;
  wager: bigint;
  wagerBadge?: string | undefined;
  canEditDraft: boolean;
  busy: boolean;
  roundTargetsRevision?: number | undefined;
  retainedFloor: number;
  railMode: RailMode;
  onSelectRailMode: (mode: RailMode) => void;
  weightTarget: WeightInspectorTarget | undefined;
  weightSnapshot: WeightInspectorSnapshot | null;
  onOpenWeightPayout: (groupId: string, payout: bigint) => void;
  onInspectChange: (snapshot: WeightInspectorSnapshot | null) => void;
  onSavedWeights: (run: SavedGenerationRun, report: GenerationReport) => void;
  refinedId?: string | undefined;
  isTablet: boolean;
  onViewTarget?:
    | ((group: GenerationReport["groups"][number], payout?: bigint) => void)
    | undefined;
  onAnalyze?: (() => void) | undefined;
  onPlaytest?: (() => void) | undefined;
}) {
  const selection = useGenerationSelection();
  const weights = useWeightInspectorPlacement();
  const { active: stageActive, openInspector } = useStageInspector();
  const run = useLiveGeneration(live, owner, (ref) => {
    selection?.remember(ref);
    unregisterTourEphemeralJob(ref.id);
    emitTourEvent({ type: "generate:completed", runId: ref.id });
  });
  // The shell resolves locked sections from the selection at render time.
  // Navigate only after it has seen the run chosen by the Analyze action.
  const analyzeAfterSelection = useRef<string | null>(null);
  useEffect(() => {
    const requested = analyzeAfterSelection.current;
    if (!requested) return;
    analyzeAfterSelection.current = null;
    if (stageActive && selection?.current?.id === requested) onAnalyze?.();
  }, [stageActive, selection?.current?.id, onAnalyze]);

  const [extension, setExtension] = useState(false);
  const [confirmDrop, setConfirmDrop] = useState(false);
  const { job, frames, saved } = run;
  const last = frames.at(-1);
  const before = frames.at(-2);
  const observedRate =
    last &&
    before &&
    last.segment === before.segment &&
    last.segment === run.segment
      ? Math.round(
          ((last.report.searched - before.report.searched) * 1000) /
            (last.time - before.time),
        )
      : null;
  const workerRate = job?.roundsPerSecond ?? observedRate;
  const terminal =
    job &&
    job.expiresAt !== null &&
    run.settled &&
    run.connection === "connected";
  useEffect(() => {
    if (terminal) {
      unregisterTourEphemeralJob(live.id);
    }
  }, [live.id, terminal]);
  const canReconnect =
    run.connection === "wrong-owner" ||
    run.connection === "stopped" ||
    run.connection === "unavailable";
  const endedWithoutResult = Boolean((terminal || canReconnect) && !saved);
  // The ref outlives <Activity> hiding, which would otherwise replay the event.
  const failureReported = useRef(false);
  useEffect(() => {
    if (endedWithoutResult && !failureReported.current) {
      emitTourEvent({ type: "generate:failed", jobId: live.id });
    }
    failureReported.current = endedWithoutResult;
  }, [endedWithoutResult, live.id]);
  const liveSource: Extension | null =
    terminal && job && last
      ? {
          id: job.id,
          seedCount: job.seedCount,
          maxRetained: last.report.maxRetained,
          failure: job.failure,
          retentionPolicy: last.report.retentionPolicy,
        }
      : null;
  const canExtend = Boolean(liveSource && canExtendSource(liveSource));
  const failureMessage = describeGenerationFailure(
    job?.failure,
    last?.report ?? null,
    { adviseOnUnfoundPayouts: Boolean(terminal) },
  );
  const working = Boolean(job && isWorking(job));
  const showDiscovery =
    run.ownerVerified &&
    (frames.length > 0 || working || job?.state === "paused");
  const nextBudget = budgetDraft.customMode
    ? budgetDraft.customBudget
    : presets[selectedPreset];
  const liveMaxRetained = nextBudget.maxRetained;
  // The finished search on screen, even before Studio selects it.
  const shownId = terminal ? live.id : selection?.current?.id;
  const match = useRunMatch(
    draftValue,
    terminal ? run.frozen : selection?.frozen,
  );
  // History rows change in place when the search changes state.
  const jobState = job?.state;
  const refreshHistory = selection?.refreshHistory;
  const inMemory = selection?.storage === "memory";
  const savedId = saved?.id;
  useEffect(() => {
    if (jobState && !inMemory) refreshHistory?.();
  }, [jobState, savedId, inMemory, refreshHistory]);
  const activeReport = (run.ownerVerified ? last?.report : undefined) ?? null;
  const fallbackGroup = activeReport?.groups[0] ?? placeholderGroups[0];
  const canInspectWeights = Boolean(selection?.current && selection.report);
  const inspectLivePayout =
    canInspectWeights && selection?.current?.id === live.id
      ? onOpenWeightPayout
      : undefined;
  const statusInfo = activeReport
    ? summarizeStatus(activeReport, job)
    : { hasGap: false, label: job ? stateLabels[job.state] : "Connecting" };

  const statusBase = canReconnect
    ? "Updates stopped"
    : !job
      ? "Connecting to job"
      : stateLabels[job.state];
  const statusText = [
    statusBase,
    run.connection === "reconnecting" ? "Reconnecting" : null,
    run.pressure ? "Waiting for a worker slot to read progress" : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const beaconState: CommandStripProps["beaconState"] = canReconnect
    ? "warn"
    : working
      ? "live"
      : job?.state === "failed" || statusInfo.hasGap
        ? "warn"
        : job?.state === "succeeded"
          ? "done"
          : "idle";

  const gapCount =
    !working && activeReport && statusInfo.hasGap
      ? shortfallCount(activeReport)
      : 0;

  const openRunRail = useCallback(
    (withExtension = false) => {
      if (withExtension) setExtension(true);
      onSelectRailMode("run");
      openInspector();
    },
    [onSelectRailMode, openInspector],
  );

  const openDropConfirm = useCallback(() => {
    setConfirmDrop(true);
    onSelectRailMode("run");
    openInspector();
  }, [onSelectRailMode, openInspector]);

  const recovery = buildRecoveryModel({
    source:
      run.ownerVerified && !working && statusInfo.hasGap ? liveSource : null,
    report:
      run.ownerVerified && !working && statusInfo.hasGap
        ? (last?.report ?? null)
        : null,
    targets,
    wager,
    canEditDraft,
    retainedFloor,
    busy: busy || run.busy,
    payoutOnly: roundTargetsRevision !== undefined,
    onQuickExtend: (source, budget) => extend(source, budget),
    onOpenExtension: () => openRunRail(true),
    onReclassify: reclassify,
    onOpenDropConfirm: openDropConfirm,
    onViewTarget,
  });

  const liveCompletionReason =
    job?.state === "succeeded" && activeReport && !statusInfo.hasGap
      ? job.cursor < job.seedCount
        ? "All payout buckets filled early"
        : "All payout buckets filled"
      : undefined;

  const commandBar: Omit<CommandStripProps, "progressPct"> = {
    statusText,
    completionReason: liveCompletionReason,
    elapsedMs: last?.time,
    beaconState,
    cursor:
      job && run.ownerVerified
        ? { searched: job.cursor, budget: job.seedCount }
        : null,
    jobIdShort: job && run.ownerVerified ? job.id.slice(0, 8) : undefined,
    wagerBadge,
    roundsPerSecond: job && run.ownerVerified ? workerRate : undefined,

    shortfallBadge: gapCount > 0 ? gapCount : undefined,
    onReviewShortfall: gapCount > 0 ? () => openRunRail(false) : undefined,
    onPauseJob:
      job && run.ownerVerified && isWorking(job)
        ? () => void run.control("pause")
        : undefined,
    onResumeJob:
      job && run.ownerVerified && job.state === "paused"
        ? () => void run.control("resume")
        : undefined,
    onEndSearch:
      job && run.ownerVerified && job.expiresAt === null
        ? () => void run.control("cancel")
        : undefined,
    jobActionsDisabled: run.busy || canReconnect,
    onExtendBudget:
      canExtend && !extension ? () => openRunRail(true) : undefined,
    onAnalyze:
      terminal &&
      !statusInfo.hasGap &&
      saved &&
      activeReport &&
      selection &&
      onAnalyze
        ? () => {
            if (selection.current?.id === saved.id) {
              onAnalyze();
              return;
            }
            analyzeAfterSelection.current = saved.id;
            selection.select(saved, activeReport);
          }
        : undefined,
    onSearchAgain:
      terminal && roundTargetsRevision === undefined
        ? () => {
            if (isCategoryAudible("generation")) unlockAudio();
            start(nextBudget);
          }
        : undefined,
    startDisabled:
      busy ||
      run.busy ||
      retainedFloor > nextBudget.maxRetained ||
      !validBudget(nextBudget),
    onOpenBudget: () => openRunRail(false),
    failureMessage: job && run.ownerVerified ? failureMessage : undefined,
    preferTargetRecovery: recovery.preferTargetRecovery,
    recoveryActions:
      job && run.ownerVerified ? recovery.commandActions : undefined,
    issue: run.issue || undefined,
    canReconnect,
    onReconnect: canReconnect ? run.reconnect : undefined,
    canForget: run.connection === "unavailable",
    onForget: run.connection === "unavailable" ? forget : undefined,
  };

  const progressPct =
    job && job.seedCount > 0 ? (job.cursor / job.seedCount) * 100 : 0;

  const extensionSource: Extension | undefined =
    canExtend && extension && liveSource ? liveSource : undefined;

  const railTitle =
    railMode === "bucket"
      ? "Bucket inspector"
      : railMode === "weights"
        ? "Pattern weights"
        : "Run & budget";

  const liveRunWager = useRunWager(live.id, live.inputDigest);
  const displayWager = activeReport ? liveRunWager : wager;

  const tabsId = useId();

  function renderRail({
    group,
    shade,
    isIdle,
    filling,
    displayReport,
  }: DiscoveryInspectorContext) {
    if (!stageActive) return null;
    return (
      <StageInspector title={railTitle}>
        <div className="generation-rail-console">
          <GenerateInspectorTabs
            tabsId={tabsId}
            railMode={railMode}
            hasGap={gapCount > 0}
            onSelectMode={onSelectRailMode}
          />
          <SegmentedPanel
            tabsId={tabsId}
            name="bucket"
            active={railMode === "bucket"}
          >
            <BucketInspectorContent
              runId={live.id}
              snapshot={displayReport?.snapshotHash}
              group={group}
              shade={shade}
              isIdle={isIdle}
              liveRunning={working}
              filling={filling}
              weightedPayouts={weightSnapshot?.weightedPayouts}
              dirtyPayout={weightSnapshot?.dirtyPayout}
              onInspectPayout={inspectLivePayout}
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
              isIdle={false}
              activeReport={activeReport}
              hasGap={statusInfo.hasGap}
              failureMessage={failureMessage}
              recovery={recovery.railRecovery}
              confirmDropOpen={confirmDrop}
              onConfirmDropChange={setConfirmDrop}
              extensionSource={extensionSource}
              onCloseExtension={
                extensionSource ? () => setExtension(false) : undefined
              }
              busy={busy || (!terminal && !canReconnect)}
              selectedPreset={selectedPreset}
              onSelectPreset={onSelectPreset}
              budgetDraft={budgetDraft}
              start={start}
              extend={extend}
              roundTargetsRevision={roundTargetsRevision}
              retainedFloor={retainedFloor}
              showSavedResults={false}
              onSelected={(selected) => {
                if (terminal && selected.id !== live.id) forget();
              }}
              refinedId={refinedId}
              onAnalyze={commandBar.onAnalyze}
              onPlaytest={saved && onPlaytest ? onPlaytest : undefined}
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
                  report={selection.report ?? activeReport}
                  hasGap={statusInfo.hasGap}
                  onReviewShortfall={() => onSelectRailMode("run")}
                  onCloseWeights={() => onSelectRailMode("bucket")}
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
                        report={selection.report ?? activeReport}
                        hasGap={statusInfo.hasGap}
                        onReviewShortfall={() => onSelectRailMode("run")}
                        onCloseWeights={() => onSelectRailMode("bucket")}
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
                  Select a completed result in Run to adjust pattern weights
                  while keeping exact payout math locked.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => onSelectRailMode("run")}
                >
                  Open Run console
                </Button>
              </div>
            )}
          </SegmentedPanel>
        </div>
      </StageInspector>
    );
  }

  return (
    <>
      <GenerateHeader
        draft={draft}
        command={commandBar}
        active={stageActive}
        phone={isPhone}
        stale={
          Boolean(terminal) && (match === "changed" || match === "unconfirmed")
        }
        payoutOnly={roundTargetsRevision !== undefined}
        preset={
          job && run.ownerVerified
            ? budgetName(job.seedCount, activeReport?.maxRetained)
            : selectedPreset
        }
      />
      {showDiscovery ? (
        <Discovery
          frames={frames}
          placeholderGroups={placeholderGroups}
          placeholderMaxRetained={liveMaxRetained}
          runId={live.id}
          autoPlay={autoPlay}
          liveRunning={working}
          commandBar={commandBar}
          onSelectBucket={() => onSelectRailMode("bucket")}
          onViewTarget={onViewTarget}
          weightedPayouts={weightSnapshot?.weightedPayouts}
          dirtyPayout={weightSnapshot?.dirtyPayout}
          onInspectPayout={inspectLivePayout}
          renderInspector={renderRail}
          wager={displayWager}
        />
      ) : (
        <>
          {renderRail({
            group: fallbackGroup,
            shade: vesselShade(fallbackGroup),
            isIdle: !activeReport,
            filling: working,
            displayReport: activeReport ?? undefined,
          })}
          <CommandStrip {...commandBar} progressPct={progressPct} />
        </>
      )}
      {run.ownerVerified && (
        <SavedResultsPanel
          refinedId={refinedId}
          shown={shownId ? { id: shownId, match } : undefined}
          onSelected={(selected) => {
            if (terminal && selected.id !== live.id) forget();
          }}
        />
      )}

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
            onInspectChange={onInspectChange}
            onSaved={(run, report) => {
              onSavedWeights(run, report);
              if (terminal) forget();
            }}
          />,
          weights.target,
        )}
    </>
  );
}
