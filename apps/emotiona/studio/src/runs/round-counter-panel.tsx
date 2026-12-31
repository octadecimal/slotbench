import { Button } from "@slotbench/ui/button";
import { panelClassName } from "@slotbench/ui/panel";
import { useEffect, useState } from "react";
import { sendStudioRequest } from "../auth/service-transport";
import { linesAuthoringJson, type LinesDraft } from "../model/lines-draft";
import {
  decodeRoundCounterAnalysis,
  type RoundCounterAnalysisReport,
} from "./feasibility-client";

async function fetchRoundCounterAnalysis(
  draftJson: string,
  signal: AbortSignal,
): Promise<RoundCounterAnalysisReport> {
  const response = await sendStudioRequest(
    "/api/studio/round-counter/analysis",
    JSON.stringify({ draft: JSON.parse(draftJson) as unknown }),
    signal,
  );
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    const msg =
      data &&
      typeof data === "object" &&
      "error" in data &&
      data.error &&
      typeof data.error === "object" &&
      "message" in data.error &&
      typeof data.error.message === "string"
        ? data.error.message
        : "Could not compute exact stationary analysis for the paid-round counter.";
    throw new Error(msg);
  }
  return decodeRoundCounterAnalysis(await response.json());
}

async function downloadRoundCounterPackage(
  params: {
    readonly draftJson: string;
    readonly capMicros: bigint;
    readonly minDistinctSeedsPerGroup: number;
    readonly maxSearchPerState?: number;
  },
  signal: AbortSignal,
): Promise<{
  readonly bytes: Uint8Array;
  readonly packageHash: string | null;
}> {
  const response = await sendStudioRequest(
    "/api/studio/round-counter/package",
    JSON.stringify({
      draft: JSON.parse(params.draftJson) as unknown,
      cap: params.capMicros.toString(),
      minDistinctSeedsPerGroup: params.minDistinctSeedsPerGroup,
      ...(params.maxSearchPerState !== undefined && {
        maxSearchPerState: params.maxSearchPerState,
      }),
    }),
    signal,
  );
  if (!response.ok) {
    const data: unknown = await response.json().catch(() => null);
    const msg =
      data &&
      typeof data === "object" &&
      "error" in data &&
      data.error &&
      typeof data.error === "object" &&
      "message" in data.error &&
      typeof data.error.message === "string"
        ? data.error.message
        : "Could not build v10 state-conditioned package.";
    throw new Error(msg);
  }
  const buf = await response.arrayBuffer();
  return {
    bytes: new Uint8Array(buf),
    packageHash: response.headers.get("x-emotiona-package-hash"),
  };
}

function sharePercent(share: {
  readonly numerator: bigint;
  readonly denominator: bigint;
}): string {
  if (share.denominator === 0n) return "—";
  const pct = (Number(share.numerator) / Number(share.denominator)) * 100;
  return `${pct.toFixed(2)}%`;
}

function shareExact(share: {
  readonly numerator: bigint;
  readonly denominator: bigint;
}): string {
  return `${share.numerator.toString()}/${share.denominator.toString()}`;
}

function shareMultiple(share: {
  readonly numerator: bigint;
  readonly denominator: bigint;
}): string {
  if (share.denominator === 0n) return "—";
  return `${(Number(share.numerator) / Number(share.denominator)).toFixed(4)}×`;
}

export function RoundCounterAnalysisPanel({
  draft,
  showPackageDownload = false,
}: {
  readonly draft: LinesDraft;
  readonly showPackageDownload?: boolean;
}) {
  const [report, setReport] = useState<RoundCounterAnalysisReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [minSeeds, setMinSeeds] = useState(2);
  const [downloading, setDownloading] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const authoringJson = (() => {
    try {
      return linesAuthoringJson(draft);
    } catch {
      return null;
    }
  })();

  useEffect(() => {
    if (!authoringJson || !draft.gridEffects?.roundCounter) {
      setReport(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    fetchRoundCounterAnalysis(authoringJson, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) setReport(res);
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setReport(null);
          setError(
            err instanceof Error
              ? err.message
              : "Could not compute exact stationary analysis.",
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [authoringJson, draft.gridEffects?.roundCounter]);

  if (!draft.gridEffects?.roundCounter) return null;

  const minCapUnits = report
    ? Math.max(1, Math.ceil(Number(report.maxCombinedAward) / 1_000_000))
    : 12;
  const effectiveCapMicros =
    draft.targets.cap >= (report?.maxCombinedAward ?? 0n) &&
    draft.targets.cap % 1_000_000n === 0n
      ? draft.targets.cap
      : BigInt(minCapUnits) * 1_000_000n;

  async function handleDownloadV10() {
    if (!authoringJson) return;
    setDownloading(true);
    setDownloadError(null);
    setDownloadStatus(null);
    const controller = new AbortController();
    try {
      const { bytes, packageHash } = await downloadRoundCounterPackage(
        {
          draftJson: authoringJson,
          capMicros: effectiveCapMicros,
          minDistinctSeedsPerGroup: minSeeds,
        },
        controller.signal,
      );
      const blob = new Blob([new Uint8Array(bytes)], {
        type: "application/x-tar",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "emotiona-round-counter-v10.tar";
      link.click();
      URL.revokeObjectURL(url);
      setDownloadStatus(
        packageHash
          ? `Verified and downloaded v10 package (${packageHash.slice(0, 12)}…).`
          : "Verified and downloaded v10 package.",
      );
    } catch (err: unknown) {
      setDownloadError(
        err instanceof Error ? err.message : "v10 package export blocked.",
      );
    } finally {
      setDownloading(false);
    }
  }

  return (
    <section
      className={panelClassName({ className: "studio-preview-card" })}
      aria-label="Paid-round counter exact stationary analysis"
    >
      <h2>Paid-round counter · Exact stationary Markov analysis</h2>
      <p className="ui-label">
        Exact rational stationary distribution on the recurrent class reachable
        from 0 (including periodic chains). Independent-spin variance, SD, and
        volatility estimates are disabled because spins are state-conditioned.
      </p>
      {loading && <p role="status">Computing exact stationary weights…</p>}
      {error && <p role="alert">{error}</p>}
      {report && (
        <>
          <div className="studio-feature-row">
            <span>Exact stationary RTP</span>
            <b>
              {sharePercent(report.stationaryRtp)} (
              {shareExact(report.stationaryRtp)})
            </b>
          </div>
          <div className="studio-feature-row">
            <span>Exact stationary hit rate</span>
            <b>
              {sharePercent(report.stationaryHitRate)} (
              {shareExact(report.stationaryHitRate)})
            </b>
          </div>
          <div className="studio-feature-row">
            <span>Chain period · Reachable states · Stops</span>
            <b>
              Period {report.period} · States [
              {report.reachableStates.join(", ")}] ·{" "}
              {report.totalCombinations.toLocaleString()} stops
            </b>
          </div>
          <div className="studio-feature-row">
            <span>Largest combined award</span>
            <b>{(Number(report.maxCombinedAward) / 1_000_000).toFixed(2)}×</b>
          </div>

          <div style={{ overflowX: "auto", marginTop: "0.75rem" }}>
            <table className="ui-table" aria-label="Stationary state weights">
              <thead>
                <tr>
                  <th>Entry</th>
                  <th>Stationary weight π</th>
                  <th>Mean return</th>
                  <th>Hit rate</th>
                </tr>
              </thead>
              <tbody>
                {report.stationaryWeights.map((weight, state) => (
                  <tr key={state}>
                    <td>{state}</td>
                    <td>
                      {sharePercent(weight)} ({shareExact(weight)})
                    </td>
                    <td>{shareMultiple(report.stateMeanReturns[state]!)}</td>
                    <td>{sharePercent(report.stateHitRates[state]!)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {showPackageDownload && (
            <div style={{ marginTop: "1rem" }}>
              <h3>v10 state-conditioned package</h3>
              <p className="ui-label">
                Export is blocked unless every positive (entry, exit, payout)
                group has at least the configured distinct-seed minimum and a
                whole-wager cap covering{" "}
                {(Number(report.maxCombinedAward) / 1_000_000).toFixed(0)}×.
              </p>
              <div className="studio-feature-fields">
                <label>
                  Min distinct seeds per positive group
                  <input
                    type="number"
                    min={1}
                    max={64}
                    step={1}
                    value={minSeeds}
                    onChange={(event) =>
                      setMinSeeds(
                        Math.max(
                          1,
                          Math.min(
                            64,
                            Math.trunc(Number(event.currentTarget.value) || 1),
                          ),
                        ),
                      )
                    }
                  />
                </label>
                <div className="studio-preview-actions">
                  <Button
                    type="button"
                    disabled={downloading}
                    onClick={() => void handleDownloadV10()}
                  >
                    {downloading
                      ? "Building & verifying v10 package…"
                      : "Download v10 state-conditioned package (.tar)"}
                  </Button>
                </div>
              </div>
              {downloadStatus && <p role="status">{downloadStatus}</p>}
              {downloadError && <p role="alert">{downloadError}</p>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
