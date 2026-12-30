import {
  Panel,
  PanelBody,
  PanelHeader,
  panelClassName,
} from "@slotbench/ui/panel";
import { chipClassName, Chip } from "@slotbench/ui/chip";
import { Button } from "@slotbench/ui/button";
import { memo, useMemo, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { baseWager } from "../round-contract/composed";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import { emitTourEvent } from "../stage-kit/signals";
import type { Frame } from "./live-run";
import type { GenerationReport } from "../runs/report";
import { BucketInspectorContent } from "./discovery/bucket-inspector";
import { CommandStrip, PlaybackControls } from "./discovery/command-strip";
import type { CommandStripProps } from "./discovery/command-strip";
import {
  bucketQuota,
  bucketStatus,
  formatTime,
  percent,
  pageSize,
  shortVesselLabel,
  vesselShade,
} from "./discovery/format";
import { Pages } from "./discovery/pool";
import { SeedDecisionMatrix } from "./discovery/seed-matrix";
import { TelemetryBentoCard } from "./discovery/telemetry-card";
import { useDiscoveryPlayback } from "./discovery/use-discovery-playback";

export { BucketInspectorContent, CommandStrip, vesselShade };
export type {
  CommandBarVcr,
  CommandRecoveryAction,
  CommandStripProps,
} from "./discovery/command-strip";
export {
  buildPlaceholderGroups,
  formatRate,
  groupRtpContribution,
} from "./discovery/format";
export { PoolSummary } from "./discovery/pool";
export { Shortfalls } from "./discovery/seed-matrix";
export {
  ShortfallCard,
  ShortfallInspectorContent,
} from "./discovery/shortfall-inspector";
export { playbackSpeeds } from "./discovery/use-discovery-playback";

const particleIndices = [0, 1, 2, 3, 4, 5, 6] as const;

export type DiscoveryInspectorContext = {
  group: GenerationReport["groups"][number] | undefined;
  shade: string;
  isIdle: boolean;
  /** A search or its replay is running, so buckets are still filling. */
  filling: boolean;
  displayReport: GenerationReport | undefined;
};

export const Discovery = memo(function Discovery({
  frames,
  placeholderGroups,
  placeholderMaxRetained = 2048,
  runId,
  autoPlay = false,
  liveRunning = false,
  commandBar,
  onSelectBucket,
  onViewTarget,
  weightedPayouts,
  dirtyPayout,
  onInspectPayout,
  inspectorOverride,
  renderInspector,
  wager = baseWager,
}: {
  frames: readonly Frame[];
  placeholderGroups?: GenerationReport["groups"] | undefined;
  placeholderMaxRetained?: number | undefined;
  runId?: string | undefined;
  autoPlay?: boolean | undefined;
  liveRunning?: boolean;
  commandBar?: Omit<CommandStripProps, "progressPct"> | undefined;
  onSelectBucket?: (() => void) | undefined;
  onViewTarget?:
    ((group: GenerationReport["groups"][number]) => void) | undefined;
  weightedPayouts?: ReadonlySet<string> | undefined;
  dirtyPayout?: string | null | undefined;
  onInspectPayout?: ((groupId: string, payout: bigint) => void) | undefined;
  inspectorOverride?: { title: string; content: ReactNode } | undefined;
  renderInspector?:
    ((context: DiscoveryInspectorContext) => ReactNode) | undefined;
  wager?: bigint | null | undefined;
}) {
  const { openInspector } = useStageInspector();
  const {
    first,
    latest,
    timeline,
    isIdle,
    end,
    speed,
    reduced,
    streakIds,
    activeTimelineDraw,
    time,
    displayReport,
    followingLive,
    activeMotion,
    isTerminalVisual,
    isPausedMidRun,
    canPlayback,
    vcrControls,
    holdUntilRef,
    setPlaying,
    setStreakIds,
    setTimelineDraw,
    setFrameCursor,
  } = useDiscoveryPlayback({ frames, runId, autoPlay, liveRunning });
  const filling = liveRunning || activeMotion;
  const [selection, setSelection] = useState<string>();
  const [page, setPage] = useState(0);
  const [scrubReset, setScrubReset] = useState(0);
  // Keep the inspector mounted when a pinned share creates a new result.
  const [displayedRun, setDisplayedRun] = useState(runId);
  if (displayedRun !== runId) {
    setDisplayedRun(runId);
    setSelection(undefined);
    setPage(0);
  }

  const groups = displayReport?.groups ?? placeholderGroups ?? [];
  const visibleGroups = groups.slice(page * pageSize, (page + 1) * pageSize);
  const group =
    visibleGroups.find(({ id }) => id === selection) ?? visibleGroups[0];
  const groupShade = vesselShade(group);
  const rowStart = Math.max(
    0,
    Math.min(
      visibleGroups.length - 2,
      visibleGroups.findIndex((item) => item === group),
    ),
  );
  function inspectBucket(id: string) {
    setSelection(id);
    onSelectBucket?.();
    openInspector();
    emitTourEvent({ type: "generate:vessel" });
  }

  const quotasMetCount = displayReport
    ? displayReport.groups.filter((item) => {
        const fill =
          item.minimum === 0
            ? item.covered / Math.max(1, item.buckets.length)
            : item.retained / item.minimum;
        return fill >= 1;
      }).length
    : 0;
  const allFilled =
    displayReport !== undefined &&
    displayReport.groups.length > 0 &&
    quotasMetCount === displayReport.groups.length &&
    displayReport.missingKeys === 0 &&
    displayReport.shortfalls.length === 0;

  const vesselCols = Math.max(1, Math.min(visibleGroups.length, 6));
  const isReplaying =
    !isIdle && !liveRunning && (activeMotion || isPausedMidRun);
  const latestReport = latest?.report;
  const searchComplete =
    commandBar?.beaconState === "done" ||
    (!liveRunning &&
      latestReport !== undefined &&
      latestReport.groups.length > 0 &&
      latestReport.missingKeys === 0 &&
      latestReport.shortfalls.length === 0 &&
      latestReport.groups.every((item) =>
        item.minimum === 0
          ? item.covered >= item.buckets.length
          : item.retained >= item.minimum,
      ));
  const visualProgressPct = searchComplete
    ? 100
    : commandBar?.cursor && commandBar.cursor.budget > 0
      ? (commandBar.cursor.searched / commandBar.cursor.budget) * 100
      : isIdle
        ? 0
        : latestReport && latestReport.seedBudget > 0
          ? (latestReport.searched / latestReport.seedBudget) * 100
          : displayReport && displayReport.seedBudget > 0
            ? (displayReport.searched / displayReport.seedBudget) * 100
            : 0;

  const fallbackPhaseLabel = isIdle
    ? "Ready to discover"
    : streakIds.size > 0 && activeMotion
      ? "Bucket milestone!"
      : allFilled
        ? "Quotas filled"
        : displayReport?.saturated
          ? "All buckets saturated"
          : activeMotion
            ? "Discovering outcomes"
            : "Discovery paused";

  const elapsedMs = timeline
    ? ((activeTimelineDraw ?? timeline.searched) /
        Math.max(1, timeline.searched)) *
      (speed.durationMs || 14_500)
    : time;
  const totalDurationMs = timeline ? speed.durationMs || 14_500 : end;

  const milestoneTicks = useMemo(() => {
    if (!timeline || timeline.searched <= 0) return [];
    return timeline.fillMilestones.map((milestone) => {
      const firstId = milestone.groupIds[0];
      const idx = Math.max(
        0,
        timeline.groups.findIndex((g) => g.id === firstId),
      );
      const milestoneGroup = latest?.report.groups[idx];
      const groupName = milestoneGroup?.name ?? `Bucket ${idx + 1}`;
      return {
        draw: milestone.draw,
        pct: Math.max(
          0,
          Math.min(100, (milestone.draw / timeline.searched) * 100),
        ),
        color: vesselShade(milestoneGroup),
        title: `${groupName} reached milestone at draw ${milestone.draw.toLocaleString()}`,
      };
    });
  }, [latest?.report.groups, timeline]);

  const effectiveCommandBar: CommandStripProps = commandBar
    ? {
        ...commandBar,
        progressPct: visualProgressPct,
      }
    : {
        statusText: fallbackPhaseLabel,
        beaconState: isIdle
          ? "idle"
          : activeMotion
            ? "live"
            : allFilled
              ? "done"
              : "warn",
        cursor: displayReport
          ? {
              searched: displayReport.searched,
              budget: displayReport.seedBudget,
            }
          : null,
        progressPct: visualProgressPct,
      };

  const runboxClasses = [
    panelClassName(),
    "generation-runbox",
    reduced ? "generation-reduced" : "",
    isIdle ? "generation-idle-stage" : "",
    followingLive ? "generation-live-streaming" : "",
    isTerminalVisual ? "generation-terminal-stage" : "",
    isPausedMidRun ? "generation-paused-motion generation-stopped" : "",
    !activeMotion && !isPausedMidRun ? "generation-stopped" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <>
      {renderInspector ? (
        renderInspector({
          group,
          shade: groupShade,
          isIdle,
          filling,
          displayReport,
        })
      ) : (
        <StageInspector title={inspectorOverride?.title ?? "Bucket inspector"}>
          {inspectorOverride ? (
            inspectorOverride.content
          ) : (
            <BucketInspectorContent
              runId={runId}
              snapshot={displayReport?.snapshotHash}
              group={group}
              shade={groupShade}
              isIdle={isIdle}
              liveRunning={liveRunning}
              filling={filling}
              weightedPayouts={weightedPayouts}
              dirtyPayout={dirtyPayout}
              onInspectPayout={onInspectPayout}
              onViewTarget={onViewTarget}
              wager={wager}
            />
          )}
        </StageInspector>
      )}

      <div
        className="generation-discovery-stage"
        data-tour="generate-discovery"
      >
        <CommandStrip {...effectiveCommandBar} />

        <section
          id="runbox"
          className={runboxClasses}
          aria-label="Recorded discovery"
        >
          <PanelHeader>
            <div className="generation-panel-title-row">
              <h2 className="ui-heading">Payout buckets</h2>
              {isReplaying && <Chip>Replaying</Chip>}
            </div>
            <span className="studio-preview-sr-only">
              {allFilled
                ? "Quotas filled"
                : displayReport?.saturated
                  ? "All buckets saturated"
                  : ""}
            </span>
            <span className="ui-label generation-wide">
              dashed line = minimum · top = cap
            </span>
            <span className="ui-label generation-compact">
              {(displayReport?.retained ?? 0).toLocaleString()} /{" "}
              {(
                displayReport?.maxRetained ?? placeholderMaxRetained
              ).toLocaleString()}{" "}
              kept
            </span>
          </PanelHeader>

          <PanelBody
            className="generation-buckets"
            data-tour="generate-vessels"
            aria-label="Payout buckets"
            style={{ "--vessel-cols": vesselCols } as CSSProperties}
          >
            {visibleGroups.map((item, index) => {
              const globalIndex = page * pageSize + index;
              const hasCap =
                item.retentionCap !== undefined && item.retentionCap > 0;
              const quotaFill =
                item.minimum === 0
                  ? item.covered / Math.max(1, item.buckets.length)
                  : Math.min(1, item.retained / item.minimum);
              const satFill = hasCap
                ? Math.min(1, item.retained / (item.retentionCap ?? 1))
                : quotaFill;
              const quota = bucketQuota(item);
              const isQuotaMet = !isIdle && quota.met;
              const isSaturated = !isIdle && quota.full;
              const isStreak = !reduced && streakIds.has(item.id);
              const displayFill = hasCap ? satFill : quotaFill;
              const pctNum = Math.min(99, Math.round(displayFill * 100));
              const pctLabel = isSaturated
                ? "100%"
                : displayFill > 0 && pctNum < 1
                  ? "<1%"
                  : `${pctNum}%`;
              const quotaLinePct =
                hasCap && item.minimum > 0
                  ? Math.min(
                      96,
                      Math.max(
                        4,
                        Math.round(
                          (item.minimum / (item.retentionCap ?? 1)) * 100,
                        ),
                      ),
                    )
                  : null;
              const status = isIdle ? "Ready" : bucketStatus(quota, filling);
              const color = vesselShade(item);
              const label = shortVesselLabel(
                item.name,
                globalIndex === groups.length - 1,
              );
              const cap = item.retentionCap ?? item.minimum;
              const showDroplets =
                !reduced && !isIdle && !isSaturated && !isTerminalVisual;

              return (
                <button
                  type="button"
                  key={item.id}
                  title={item.name}
                  aria-pressed={item.id === group?.id}
                  style={{ "--vessel-color": color } as CSSProperties}
                  onClick={() => inspectBucket(item.id)}
                >
                  <span className="generation-v-label" aria-hidden="true">
                    <i className="ui-swatch" style={{ background: color }} />
                    {label}
                    <span className="ui-label">{pctLabel}</span>
                  </span>
                  <span className="studio-preview-sr-only">
                    {item.name} · {pctLabel} · {item.retained} retained ·
                    minimum {item.minimum} · {status}
                  </span>
                  <span
                    className={`generation-vessel${isQuotaMet ? " generation-vessel-done" : ""}${isSaturated ? " generation-vessel-saturated" : ""}${isStreak ? " generation-vessel-streak" : ""}`}
                    aria-hidden="true"
                  >
                    {quotaLinePct !== null && (
                      <span
                        className="generation-quota-line"
                        style={{ bottom: `${quotaLinePct}%` }}
                      />
                    )}
                    {showDroplets &&
                      particleIndices.map((j) => (
                        <em
                          key={j}
                          style={{
                            left: `${9 + ((j * 37) % 82)}%`,
                            top: `${8 + ((j * 19) % 58)}%`,
                            animationDelay: `-${((j * 41 + index * 17) % 155) / 100}s`,
                          }}
                        />
                      ))}
                    <i
                      className="generation-sat-fill"
                      style={{
                        height:
                          displayFill > 0
                            ? `max(2px, ${Math.min(1, displayFill) * 100}%)`
                            : "0",
                      }}
                    />
                  </span>
                  <span
                    className="generation-cap-desktop ui-label"
                    aria-hidden="true"
                  >
                    {item.retained.toLocaleString()}{" "}
                    {cap > 0 && <span>/ {cap.toLocaleString()}</span>}
                  </span>
                  <span
                    aria-hidden="true"
                    className={chipClassName({
                      variant: isSaturated ? "good" : "neutral",
                    })}
                  >
                    {status}
                  </span>
                </button>
              );
            })}
          </PanelBody>

          <Pages
            page={page}
            count={Math.ceil(groups.length / pageSize)}
            onPage={(next) => {
              setSelection(undefined);
              setPage(next);
            }}
          />
        </section>

        <div className={panelClassName({ className: "generation-phone-rows" })}>
          {visibleGroups.slice(rowStart, rowStart + 2).map((item) => (
            <button
              type="button"
              key={item.id}
              onClick={() => inspectBucket(item.id)}
            >
              <i
                className="ui-swatch"
                style={{ background: vesselShade(item) }}
              />
              <span>
                {item.name}
                <small className="ui-label">
                  {!isIdle && bucketStatus(bucketQuota(item), filling) + " · "}
                  minimum {item.minimum.toLocaleString()}
                  {item.retentionCap !== undefined &&
                    " · cap " + item.retentionCap.toLocaleString()}
                </small>
              </span>
              <b>{item.retained.toLocaleString()}</b>
              <span aria-hidden="true">›</span>
            </button>
          ))}
        </div>
        <div className="generation-bento">
          <SeedDecisionMatrix
            isIdle={isIdle}
            displayReport={displayReport}
            timeline={timeline}
            activeTimelineDraw={activeTimelineDraw}
            groups={groups}
            runKey={`${runId ?? "idle"}-${scrubReset}`}
            reduced={reduced}
          />
          <Panel className="generation-pool">
            <PanelHeader>
              <h2 className="ui-heading">Retained pool</h2>
            </PanelHeader>
            <PanelBody>
              <div>
                <span>Retained</span>
                <b>
                  {(displayReport?.retained ?? 0).toLocaleString()} /{" "}
                  {(
                    displayReport?.maxRetained ?? placeholderMaxRetained
                  ).toLocaleString()}
                </b>
              </div>
              <div>
                <span>Bucket minimums</span>
                <b>
                  {quotasMetCount} of {groups.length} met
                </b>
              </div>
              <div>
                <span>Assigned RTP</span>
                <b>
                  {liveRunning || !displayReport
                    ? "pending weights"
                    : percent.format(displayReport.assignedRtp) + "%"}
                </b>
              </div>
              <div>
                <span>Missing payouts</span>
                <b>{displayReport?.missingKeys ?? "—"}</b>
              </div>
            </PanelBody>
          </Panel>
        </div>
        <div className={panelClassName({ className: "generation-playback" })}>
          {vcrControls && <PlaybackControls vcr={vcrControls} />}
          {commandBar?.onEndSearch && (
            <Button
              variant="secondary"
              type="button"
              disabled={commandBar.jobActionsDisabled}
              onClick={commandBar.onEndSearch}
            >
              End search
            </Button>
          )}

          <div className="generation-scrubber-wrap">
            <div className="generation-scrubber-track">
              {milestoneTicks.length > 0 && (
                <div className="generation-milestones" aria-hidden="true">
                  {milestoneTicks.map((tick) => (
                    <i
                      key={`${tick.draw}-${tick.color}`}
                      className="generation-m-tick"
                      style={{ left: `${tick.pct}%`, background: tick.color }}
                      title={tick.title}
                    />
                  ))}
                </div>
              )}
              <input
                type="range"
                className="generation-seek-slider"
                aria-label="Discovery position"
                min={timeline ? 0 : (first?.time ?? 0)}
                max={
                  timeline ? Math.max(1, timeline.searched) : Math.max(0, end)
                }
                step={timeline ? 1 : "any"}
                value={
                  timeline
                    ? Math.floor(activeTimelineDraw ?? timeline.searched)
                    : time
                }
                disabled={isIdle || !canPlayback}
                aria-valuetext={
                  isIdle
                    ? "Idle"
                    : `${formatTime(elapsedMs)}, ${displayReport?.searched ?? 0} seeds searched`
                }
                onChange={(event) => {
                  const value = Number(event.currentTarget.value);
                  setPlaying(false);
                  holdUntilRef.current = 0;
                  setStreakIds(new Set());
                  setScrubReset((count) => count + 1);
                  if (timeline) {
                    setTimelineDraw(value);
                  } else {
                    setFrameCursor(value);
                  }
                }}
              />
            </div>
            <div className="generation-scrubber-meta">
              <span>
                {isIdle ? (
                  liveRunning ? (
                    "Waiting for first live progress batch…"
                  ) : (
                    "Start a search to record discovery"
                  )
                ) : (
                  <>
                    <span data-testid="recorded-cursor">
                      {(displayReport?.searched ?? 0).toLocaleString()} seeds
                      searched
                    </span>
                    {" · "}
                    {formatTime(elapsedMs)} / {formatTime(totalDurationMs)}
                  </>
                )}
              </span>
              <span>Click any vessel to inspect exact payouts</span>
            </div>
          </div>
        </div>
        <TelemetryBentoCard
          isIdle={isIdle}
          displayReport={displayReport}
          latestReport={latest?.report}
          timeline={timeline}
          activeTimelineDraw={activeTimelineDraw}
          frames={frames}
          time={time}
          groups={groups}
          workerRate={commandBar?.roundsPerSecond}
          milestoneTicks={milestoneTicks}
          wager={wager}
        />
      </div>
    </>
  );
});
