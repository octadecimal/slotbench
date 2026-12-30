import { useId, useMemo, useState } from "react";
import { useDisplayFormatters } from "../../preferences/format";
import { baseWager } from "../../round-contract/composed";
import type { GenerationReport } from "../../runs/report";
import { sampleDiscoveryCurve } from "../discovery-timeline";
import type {
  DiscoveryCurveMetric,
  DiscoveryCurvePoint,
  SeedTimeline,
} from "../discovery-timeline";
import type { Frame } from "../live-run";
import { formatRate, groupRtpContribution, vesselShade } from "./format";

export function TelemetryBentoCard({
  isIdle,
  displayReport,
  latestReport,
  timeline,
  activeTimelineDraw,
  frames,
  time,
  groups,
  workerRate,
  milestoneTicks,
  wager = baseWager,
}: {
  isIdle: boolean;
  displayReport: GenerationReport | undefined;
  latestReport: GenerationReport | undefined;
  timeline: SeedTimeline | null;
  activeTimelineDraw: number | null;
  frames: readonly Frame[];
  time: number;
  groups: GenerationReport["groups"];
  workerRate: number | null | undefined;
  milestoneTicks: readonly { draw: number; color: string }[];
  wager?: bigint | null | undefined;
}) {
  const [metric, setMetric] = useState<DiscoveryCurveMetric>("retained");
  const washId = useId();
  const { formatPayout, formatPercentPoints } = useDisplayFormatters();
  const kpiPercent = (pct: number) =>
    formatPercentPoints(pct, { standardDigits: 1, standardScientific: false });

  const targetRtp = useMemo(
    () =>
      wager === null
        ? null
        : groups.reduce(
            (sum, group) => sum + groupRtpContribution(group, wager),
            0,
          ),
    [groups, wager],
  );
  const hitRate = useMemo(
    () =>
      groups.reduce(
        (sum, group) =>
          sum +
          group.buckets
            .filter((bucket) => bucket.payout > 0n)
            .reduce((bSum, bucket) => bSum + bucket.probability, 0),
        0,
      ),
    [groups],
  );
  const minFloor = useMemo(
    () =>
      groups.reduce(
        (sum, group) =>
          sum +
          Math.max(
            group.minimum,
            group.buckets.reduce(
              (bSum, bucket) => bSum + (bucket.probability > 0 ? 1 : 0),
              0,
            ),
          ),
        0,
      ),
    [groups],
  );
  const maxTargetLabel = useMemo(() => {
    let best: bigint | null = null;
    for (const group of groups) {
      for (const bucket of group.buckets) {
        if (best === null || bucket.payout > best) best = bucket.payout;
      }
    }
    return best === null ? "—" : formatPayout(best);
  }, [formatPayout, groups]);

  const keepRate =
    !isIdle && displayReport && displayReport.searched > 0
      ? (displayReport.retained / displayReport.searched) * 100
      : 0;
  const totalGrids = useMemo(() => {
    if (isIdle || !displayReport) return 0;
    return displayReport.groups.reduce(
      (sum, group) =>
        sum +
        group.buckets.reduce(
          (bSum, bucket) => bSum + bucket.diversity.grids,
          0,
        ),
      0,
    );
  }, [displayReport, isIdle]);
  const bestHitLabel = useMemo(() => {
    if (isIdle || !displayReport) return "—";
    let best: bigint | null = null;
    for (const group of displayReport.groups) {
      for (const bucket of group.buckets) {
        if (
          bucket.diversity.distinctSeeds > 0 &&
          (best === null || bucket.payout > best)
        ) {
          best = bucket.payout;
        }
      }
    }
    return best === null ? "—" : formatPayout(best);
  }, [displayReport, formatPayout, isIdle]);

  const currentDraw = !isIdle
    ? timeline
      ? Math.floor(activeTimelineDraw ?? timeline.searched)
      : (displayReport?.searched ?? 0)
    : 0;

  const curvePoints = useMemo<readonly DiscoveryCurvePoint[]>(() => {
    if (isIdle || !displayReport) return [];
    if (timeline && latestReport) {
      return sampleDiscoveryCurve(
        latestReport,
        timeline,
        activeTimelineDraw ?? timeline.searched,
        28,
      );
    }
    const visible = frames.filter((frame) => frame.time <= time);
    const source = visible.length > 0 ? visible : frames.slice(0, 1);
    return source.map(({ report }) => ({
      draw: report.searched,
      retained: report.retained,
      missingKeys: report.missingKeys,
      keepRate:
        report.searched > 0 ? (report.retained / report.searched) * 100 : 0,
    }));
  }, [
    activeTimelineDraw,
    displayReport,
    frames,
    isIdle,
    latestReport,
    time,
    timeline,
  ]);

  const totalBucketCount = Math.max(
    1,
    groups.reduce((sum, group) => sum + group.buckets.length, 0),
  );
  const maxDraw = Math.max(1, currentDraw, curvePoints.at(-1)?.draw ?? 1);
  const maxRetainedScale = Math.max(
    1,
    displayReport?.maxRetained ?? 0,
    ...curvePoints.map((point) => point.retained),
  );
  const maxMissingScale = Math.max(
    1,
    totalBucketCount,
    ...curvePoints.map((point) => point.missingKeys),
  );
  const maxKeepScale = Math.max(
    65,
    ...curvePoints.map((point) => point.keepRate),
  );

  const svgPoints = curvePoints.map((point, index) => {
    const ratioX =
      curvePoints.length <= 1 ? 1 : index / (curvePoints.length - 1);
    const normalized =
      metric === "retained"
        ? point.retained / maxRetainedScale
        : metric === "missingKeys"
          ? point.missingKeys / maxMissingScale
          : Math.min(1, point.keepRate / maxKeepScale);
    return {
      x: 4 + ratioX * 352,
      y: 80 - Math.max(0, Math.min(1, normalized)) * 72,
    };
  });
  const firstSvg = svgPoints[0] ?? { x: 4, y: 80 };
  const lastSvg = svgPoints.at(-1) ?? firstSvg;
  const linePath =
    svgPoints.length <= 1
      ? `M4 ${lastSvg.y.toFixed(1)} L${lastSvg.x.toFixed(1)} ${lastSvg.y.toFixed(1)}`
      : svgPoints
          .map(
            (point, index) =>
              `${index === 0 ? "M" : "L"}${point.x.toFixed(1)} ${point.y.toFixed(1)}`,
          )
          .join(" ");
  const areaPath = `${linePath} L${lastSvg.x.toFixed(1)} 82 L4 82 Z`;
  const stroke =
    metric === "missingKeys"
      ? "var(--color-bucket-4)"
      : "var(--color-bucket-1)";

  const visibleHairlines = useMemo(() => {
    if (isIdle || currentDraw <= 0) return [];
    return milestoneTicks
      .filter((tick) => tick.draw <= currentDraw)
      .map((tick) => ({
        x: 4 + Math.min(1, tick.draw / maxDraw) * 352,
        color: tick.color,
        draw: tick.draw,
      }));
  }, [currentDraw, isIdle, maxDraw, milestoneTicks]);

  return (
    <section
      className="studio-preview-card generation-card generation-bento-card"
      aria-label="Telemetry and discovery curve"
    >
      <div className="generation-kpi-strip">
        <div className="generation-kpi is-mint">
          <span className="ui-label">{isIdle ? "Target RTP" : "Speed"}</span>
          <strong>
            {isIdle
              ? targetRtp === null
                ? "—"
                : kpiPercent(targetRtp)
              : workerRate && workerRate > 0
                ? formatRate(workerRate)
                : "—"}
          </strong>
        </div>
        <div className="generation-kpi">
          <span className="ui-label">{isIdle ? "Hit rate" : "Keep rate"}</span>
          <strong>{isIdle ? kpiPercent(hitRate) : kpiPercent(keepRate)}</strong>
        </div>
        <div className="generation-kpi">
          <span className="ui-label">{isIdle ? "Min floor" : "Grids"}</span>
          <strong>
            {isIdle ? minFloor.toLocaleString() : totalGrids.toLocaleString()}
          </strong>
        </div>
        <div className="generation-kpi">
          <span className="ui-label">{isIdle ? "Max target" : "Best hit"}</span>
          <strong>{isIdle ? maxTargetLabel : bestHitLabel}</strong>
        </div>
      </div>

      {isIdle ? (
        <div className="generation-preflight-block">
          <div className="generation-b-head">
            <h3>Planned payout mix</h3>
            <small>Frozen target allocation</small>
          </div>
          <div className="generation-preflight-bar">
            <div className="generation-split-labels">
              <span>Round probability</span>
              <b>100.0%</b>
            </div>
            <div
              className="generation-split-bar generation-split-bar-tall"
              aria-hidden="true"
            >
              {groups.map((item) => (
                <i
                  key={item.id}
                  style={{
                    flex: Math.max(1.5, item.chance),
                    background: vesselShade(item),
                  }}
                />
              ))}
            </div>
          </div>
          <div className="generation-preflight-bar">
            <div className="generation-split-labels">
              <span>RTP contribution</span>
              <b className="generation-green">
                {targetRtp === null ? "—" : kpiPercent(targetRtp)}
              </b>
            </div>
            <div
              className="generation-split-bar generation-split-bar-tall"
              aria-hidden="true"
            >
              {groups
                .map((item) => ({
                  id: item.id,
                  rtp: groupRtpContribution(item, wager ?? baseWager),
                  color: vesselShade(item),
                }))
                .filter((item) => item.rtp > 0)
                .map((item) => (
                  <i
                    key={item.id}
                    style={{ flex: item.rtp, background: item.color }}
                  />
                ))}
            </div>
          </div>
          <div className="generation-split-labels generation-preflight-foot">
            <span>
              {groups.length} payout{" "}
              {groups.length === 1 ? "bucket" : "buckets"} · per-bucket
              retention caps
            </span>
          </div>
        </div>
      ) : (
        <div className="generation-curve-block">
          <div className="generation-b-head generation-curve-head">
            <h3>Discovery curve</h3>
            <div
              className="generation-chart-pills"
              role="group"
              aria-label="Chart metric"
            >
              <button
                type="button"
                className={metric === "retained" ? "is-on" : undefined}
                aria-pressed={metric === "retained"}
                onClick={() => setMetric("retained")}
              >
                Retained
              </button>
              <button
                type="button"
                className={metric === "missingKeys" ? "is-on" : undefined}
                aria-pressed={metric === "missingKeys"}
                onClick={() => setMetric("missingKeys")}
              >
                Missing
              </button>
              <button
                type="button"
                className={metric === "keepRate" ? "is-on" : undefined}
                aria-pressed={metric === "keepRate"}
                onClick={() => setMetric("keepRate")}
              >
                Keep %
              </button>
            </div>
          </div>
          <svg
            className="generation-curve-svg"
            viewBox="0 0 360 86"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={washId} x2="0" y2="1">
                <stop offset="0%" stopColor={stroke} stopOpacity="0.34" />
                <stop offset="100%" stopColor={stroke} stopOpacity="0" />
              </linearGradient>
            </defs>
            <path
              d="M4 8H356M4 44H356M4 80H356"
              stroke="var(--color-line-strong)"
              strokeDasharray="3 5"
              fill="none"
            />
            {visibleHairlines.map((line) => (
              <line
                key={`${line.draw}-${line.color}`}
                x1={line.x.toFixed(1)}
                y1="6"
                x2={line.x.toFixed(1)}
                y2="80"
                stroke={line.color}
                strokeOpacity="0.4"
                strokeDasharray="2 3"
              />
            ))}
            <path d={areaPath} fill={`url(#${washId})`} />
            <path d={linePath} fill="none" stroke={stroke} strokeWidth="2.2" />
            <circle
              cx={lastSvg.x.toFixed(1)}
              cy={lastSvg.y.toFixed(1)}
              r="3.6"
              fill="var(--color-foreground)"
              stroke={stroke}
              strokeWidth="1.5"
            />
          </svg>
          <div className="generation-curve-axis">
            <span>0</span>
            <span>{Math.round(currentDraw / 2).toLocaleString()} draws</span>
            <span>{Math.round(currentDraw).toLocaleString()} draws</span>
          </div>
        </div>
      )}
    </section>
  );
}
