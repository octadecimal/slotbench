import { Button } from "@slotbench/ui/button";
import { baseWager } from "../../round-contract/composed";
import type { GenerationReport } from "../../runs/report";
import {
  bucketQuota,
  bucketStatus,
  groupRtpContribution,
  percent,
  vesselShade,
} from "./format";
import { KeptSeeds } from "./kept-seeds";
import { ExactOutcomes } from "./pool";

export function BucketInspectorContent({
  group,
  runId,
  snapshot,
  shade = vesselShade(group),
  isIdle = false,
  liveRunning = false,
  filling = liveRunning,
  weightedPayouts,
  dirtyPayout,
  onInspectPayout,
  onViewTarget,
  wager = baseWager,
}: {
  runId?: string | undefined;
  snapshot?: string | undefined;
  group?: GenerationReport["groups"][number] | undefined;
  shade?: string | undefined;
  isIdle?: boolean | undefined;
  liveRunning?: boolean | undefined;
  filling?: boolean | undefined;
  weightedPayouts?: ReadonlySet<string> | undefined;
  dirtyPayout?: string | null | undefined;
  onInspectPayout?: ((groupId: string, payout: bigint) => void) | undefined;
  onViewTarget?:
    ((group: GenerationReport["groups"][number]) => void) | undefined;
  wager?: bigint | null | undefined;
}) {
  if (!group) {
    return (
      <div className="generation-bucket-empty">
        <h3>No bucket selected</h3>
        <p>
          Start a search or select a saved result to inspect payout bucket
          retention, exact payouts, and saturation caps.
        </p>
      </div>
    );
  }
  const rtpContribution =
    wager === null ? null : groupRtpContribution(group, wager);
  const quota = bucketQuota(group);
  const status = bucketStatus(quota, filling);
  const statusSub = isIdle
    ? liveRunning
      ? "Starting discovery"
      : "Waiting for launch"
    : status === "Filling"
      ? `Filling · ${quota.met ? "minimum met" : "below minimum"}`
      : status;
  const denom = Math.max(
    1,
    group.retentionCap ?? Math.max(group.minimum, group.retained),
  );
  const satPct = Math.min(100, Math.round((group.retained / denom) * 100));
  const totalGrids = group.buckets.reduce(
    (sum, item) => sum + item.diversity.grids,
    0,
  );
  const totalPatterns = group.buckets.reduce(
    (sum, item) => sum + item.diversity.patterns,
    0,
  );
  const totalExperiences = group.buckets.reduce(
    (sum, item) => sum + item.diversity.experiences,
    0,
  );
  const gridsPct = Math.min(100, Math.round((totalGrids / denom) * 100));
  const patternsPct =
    totalPatterns > 0 ? Math.min(100, Math.max(12, satPct)) : 0;
  const expPct = Math.min(
    100,
    totalExperiences > 0
      ? Math.max(12, Math.round((totalExperiences / denom) * 100))
      : 0,
  );
  return (
    <div className="generation-bucket-inspector generation-wside">
      <div className="generation-bucket-head">
        <i className="ui-swatch" style={{ background: shade }} />
        <div>
          <h3 className="generation-bucket-title ui-heading">{group.name}</h3>
          <span className="ui-label">{statusSub}</span>
        </div>
      </div>
      <div className="generation-retention">
        <div className="generation-r-row">
          <span>Retained</span>
          <b>
            {group.retained.toLocaleString()}
            {group.retentionCap !== undefined &&
              " / " + group.retentionCap.toLocaleString()}
          </b>
        </div>
        <div className="ui-progress generation-meter">
          <i style={{ width: satPct + "%", background: shade }} />
        </div>
      </div>
      <div className="generation-figures">
        <div className="ui-well">
          <span className="ui-label">Planned chance</span>
          <b className="ui-heading">{percent.format(group.chance)}%</b>
        </div>
        <div className="ui-well">
          <span className="ui-label">Distinct payouts</span>
          <b className="ui-heading">{group.covered.toLocaleString()}</b>
        </div>
      </div>
      {runId && snapshot && (
        <KeptSeeds
          key={runId + ":" + group.id}
          group={group}
          runId={runId}
          snapshot={snapshot}
        />
      )}
      <div className="generation-r-rows">
        <div className="generation-r-row">
          <span>RTP contribution</span>
          <b>
            {rtpContribution === null
              ? "—"
              : `${percent.format(rtpContribution)}%`}
          </b>
        </div>
        {group.minimum > 0 && group.retentionCap !== undefined ? (
          <div className="generation-r-row">
            <span>Quota / Cap</span>
            <b>
              {group.minimum.toLocaleString()} /{" "}
              {group.retentionCap.toLocaleString()}
            </b>
          </div>
        ) : (
          <>
            {group.minimum > 0 && (
              <div className="generation-r-row">
                <span>Seed quota</span>
                <b>{group.minimum.toLocaleString()}</b>
              </div>
            )}
            {group.retentionCap !== undefined && (
              <div className="generation-r-row">
                <span>Retention cap</span>
                <b>{group.retentionCap.toLocaleString()}</b>
              </div>
            )}
          </>
        )}
      </div>
      <div className="generation-div-list" aria-label="Bucket diversity">
        <div className="generation-div-item">
          <div className="generation-div-row">
            <span className="ui-label">Seeds</span>
            <b>{group.retained.toLocaleString()}</b>
          </div>
          <div className="generation-mini" aria-hidden="true">
            <i style={{ width: `${satPct}%`, background: shade }} />
          </div>
        </div>
        <div className="generation-div-item">
          <div className="generation-div-row">
            <span className="ui-label">Grids</span>
            <b>{totalGrids.toLocaleString()}</b>
          </div>
          <div className="generation-mini" aria-hidden="true">
            <i style={{ width: `${gridsPct}%`, background: shade }} />
          </div>
        </div>
        <div className="generation-div-item">
          <div className="generation-div-row">
            <span className="ui-label">Patterns</span>
            <b>{totalPatterns.toLocaleString()}</b>
          </div>
          <div className="generation-mini" aria-hidden="true">
            <i style={{ width: `${patternsPct}%`, background: shade }} />
          </div>
        </div>
        <div className="generation-div-item">
          <div className="generation-div-row">
            <span className="ui-label">Experiences</span>
            <b>{totalExperiences.toLocaleString()}</b>
          </div>
          <div className="generation-mini" aria-hidden="true">
            <i style={{ width: `${expPct}%`, background: shade }} />
          </div>
        </div>
      </div>
      <ExactOutcomes
        key={group.id}
        group={group}
        shade={shade}
        weightedPayouts={weightedPayouts}
        dirtyPayout={dirtyPayout}
        onInspectPayout={onInspectPayout}
      />
      {onViewTarget && (
        <Button
          type="button"
          variant="secondary"
          wrap
          className="studio-preview-full"
          onClick={() => onViewTarget(group)}
        >
          View target →
        </Button>
      )}
    </div>
  );
}
