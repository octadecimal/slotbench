import { verifyArchive } from "@emotiona/consumer";
import { Button } from "@slotbench/ui/button";
import { panelClassName } from "@slotbench/ui/panel";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sendStudioRequest } from "../auth/service-transport";
import { resolveActiveTargets } from "../model/active-targets";
import { buildAllocationLedger } from "../model/lines-allocation";
import { linesAuthoringJson, type LinesDraft } from "../model/lines-draft";
import { resolveLines } from "../round-contract/resolution";
import {
  blockerText,
  decodeRoundCounterAnalysis,
  feasibilityPlan,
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

async function fetchTargetsBlockers(
  draftJson: string,
  plan: ReturnType<typeof feasibilityPlan>,
  signal: AbortSignal,
): Promise<readonly string[]> {
  const response = await sendStudioRequest(
    "/api/studio/lines-feasibility",
    JSON.stringify({
      draft: JSON.parse(draftJson) as unknown,
      plan,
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
        : "Could not verify Targets feasibility before export.";
    return [msg];
  }
  const data: unknown = await response.json();
  if (
    !data ||
    typeof data !== "object" ||
    !("assessment" in data) ||
    !data.assessment ||
    typeof data.assessment !== "object" ||
    !("blockers" in data.assessment) ||
    !Array.isArray(data.assessment.blockers)
  ) {
    return ["Targets feasibility response was invalid."];
  }
  return data.assessment.blockers.map((b) => {
    try {
      return blockerText(b);
    } catch {
      return "Targets feasibility check has an unresolved blocker.";
    }
  });
}

interface ApprovedRoundCounterRun {
  readonly runId: string;
  readonly mathHash: string;
  readonly planKey: string;
  readonly resultDigest: string;
  readonly packageHash: string;
  readonly capMicros: bigint;
  readonly minDistinctSeedsPerGroup: number;
  readonly poolCount: number;
}

async function createRoundCounterRun(
  params: {
    readonly draftJson: string;
    readonly capMicros: bigint;
    readonly minDistinctSeedsPerGroup: number;
    readonly plan: ReturnType<typeof feasibilityPlan>;
    readonly planKey: string;
    readonly expectedMathHash: string;
    readonly approvedRtp: {
      readonly numerator: bigint;
      readonly denominator: bigint;
    };
    readonly approvedHitRate: {
      readonly numerator: bigint;
      readonly denominator: bigint;
    };
    readonly maxSearchPerState?: number;
    readonly searchId: string;
  },
  signal: AbortSignal,
): Promise<ApprovedRoundCounterRun> {
  const response = await sendStudioRequest(
    "/api/studio/round-counter/runs",
    JSON.stringify({
      draft: JSON.parse(params.draftJson) as unknown,
      searchId: params.searchId,
      cap: params.capMicros.toString(),
      minDistinctSeedsPerGroup: params.minDistinctSeedsPerGroup,
      plan: params.plan,
      expectedMathHash: params.expectedMathHash,
      approvedRtp: {
        numerator: params.approvedRtp.numerator.toString(),
        denominator: params.approvedRtp.denominator.toString(),
      },
      approvedHitRate: {
        numerator: params.approvedHitRate.numerator.toString(),
        denominator: params.approvedHitRate.denominator.toString(),
      },
      rtpTolerancePpm: 0,
      hitTolerancePpm: 0,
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
        : "Could not generate and verify v10 round-counter pool.";
    throw new Error(msg);
  }
  const body: unknown = await response.json();
  if (
    !body ||
    typeof body !== "object" ||
    !("runId" in body) ||
    typeof body.runId !== "string" ||
    !("mathHash" in body) ||
    typeof body.mathHash !== "string" ||
    !("resultDigest" in body) ||
    typeof body.resultDigest !== "string" ||
    !("packageHash" in body) ||
    typeof body.packageHash !== "string" ||
    !("poolCount" in body) ||
    typeof body.poolCount !== "number"
  ) {
    throw new Error("Server returned an invalid approved round-counter run.");
  }
  if (
    body.mathHash !== params.expectedMathHash ||
    body.resultDigest === body.mathHash
  ) {
    throw new Error("Approved round-counter run digest is invalid or unbound.");
  }
  return {
    runId: body.runId,
    mathHash: body.mathHash,
    planKey: params.planKey,
    resultDigest: body.resultDigest,
    packageHash: body.packageHash,
    capMicros: params.capMicros,
    minDistinctSeedsPerGroup: params.minDistinctSeedsPerGroup,
    poolCount: body.poolCount,
  };
}

/**
 * What the server says a cancel did. "unconfirmed" covers a server that has no
 * record of the search, as well as one that did not answer.
 */
type CancelOutcome = "stopped" | "saved" | "unconfirmed";

interface Search {
  readonly id: string;
  readonly controller: AbortController;
  /** Set once this search has asked the server to cancel it. */
  cancel?: Promise<CancelOutcome>;
}

const unconfirmedCancel =
  "Studio could not confirm the cancellation. A run may still be saved.";

const supersededNotes: Readonly<Record<CancelOutcome, string>> = {
  stopped:
    "Generation cancelled because the inputs changed. Nothing was changed.",
  saved: "The inputs changed after the run was saved. It is not used here.",
  unconfirmed: unconfirmedCancel,
};

function newSearchId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Closing the search's request is not enough: a proxy can keep its own
 * connection to the server open. This names the search to the server instead.
 */
async function cancelSearch(searchId: string): Promise<CancelOutcome> {
  try {
    const response = await sendStudioRequest(
      "/api/studio/round-counter/runs/cancel",
      JSON.stringify({ searchId }),
      AbortSignal.timeout(10_000),
      true,
    );
    const body: unknown = response.ok ? await response.json() : null;
    if (
      body &&
      typeof body === "object" &&
      "outcome" in body &&
      (body.outcome === "stopped" || body.outcome === "saved")
    ) {
      return body.outcome;
    }
    return "unconfirmed";
  } catch {
    // The person is told that the cancellation is unconfirmed.
    return "unconfirmed";
  }
}

async function downloadRoundCounterPackage(
  params: {
    readonly approvedRun: ApprovedRoundCounterRun;
    readonly plan: ReturnType<typeof feasibilityPlan>;
  },
  signal: AbortSignal,
): Promise<{
  readonly bytes: Uint8Array;
  readonly packageHash: string | null;
}> {
  const response = await sendStudioRequest(
    "/api/studio/round-counter/package",
    JSON.stringify({
      runId: params.approvedRun.runId,
      expectedMathHash: params.approvedRun.mathHash,
      expectedResultDigest: params.approvedRun.resultDigest,
      expectedPackageHash: params.approvedRun.packageHash,
      cap: params.approvedRun.capMicros.toString(),
      minDistinctSeedsPerGroup: params.approvedRun.minDistinctSeedsPerGroup,
      plan: params.plan,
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
        : "Could not download approved v10 state-conditioned package.";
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
  const [resolvedHash, setResolvedHash] = useState<string | null>(null);
  const [targetsBlockers, setTargetsBlockers] = useState<
    readonly string[] | null
  >(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [minSeeds, setMinSeeds] = useState(2);
  const [generatingRun, setGeneratingRun] = useState(false);
  const [approvedRun, setApprovedRun] =
    useState<ApprovedRoundCounterRun | null>(null);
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

  const targetsPlanState = useMemo(() => {
    if (!showPackageDownload || !draft.gridEffects?.roundCounter) {
      return { plan: null, error: null as string | null };
    }
    try {
      const resolvedTargets = resolveActiveTargets(draft);
      const ledger = buildAllocationLedger(
        resolvedTargets.mix,
        resolvedTargets.wager,
      );
      if (ledger.unresolved.numerator > 0n) {
        return {
          plan: null,
          error:
            "Export blocked: Targets allocation is incomplete. Assign 100% probability in Targets matching the exact stationary distribution.",
        };
      }
      return { plan: feasibilityPlan(ledger), error: null as string | null };
    } catch (err: unknown) {
      return {
        plan: null,
        error:
          err instanceof Error
            ? `Export blocked: ${err.message}`
            : "Export blocked: Targets allocation is invalid.",
      };
    }
  }, [draft, showPackageDownload]);

  const targetsPlanKey = useMemo(
    () =>
      targetsPlanState.plan ? JSON.stringify(targetsPlanState.plan) : null,
    [targetsPlanState.plan],
  );

  const [cancelling, setCancelling] = useState(false);
  // The unfinished search for the current inputs. Replies to any other search
  // are ignored.
  const search = useRef<Search | null>(null);
  // Counts the actions that own the status line, so a late reply cannot.
  const statusOwner = useRef(0);

  const endSearch = useCallback(() => {
    search.current = null;
    setGeneratingRun(false);
    setCancelling(false);
  }, []);

  useEffect(
    () => () => {
      const current = search.current;
      if (!current) return;
      endSearch();
      current.controller.abort();
      const owner = ++statusOwner.current;
      setDownloadError(null);
      setDownloadStatus("Cancelling generation…");
      void (current.cancel ?? cancelSearch(current.id)).then((outcome) => {
        if (statusOwner.current === owner)
          setDownloadStatus(supersededNotes[outcome]);
      });
    },
    [authoringJson, targetsPlanKey, minSeeds, endSearch],
  );

  // A reload or navigation away unmounts nothing.
  useEffect(() => {
    const leave = () => {
      if (search.current) void cancelSearch(search.current.id);
    };
    window.addEventListener("pagehide", leave);
    return () => window.removeEventListener("pagehide", leave);
  }, []);

  useEffect(() => {
    if (!authoringJson || !draft.gridEffects?.roundCounter) {
      setReport(null);
      setResolvedHash(null);
      setTargetsBlockers(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setTargetsBlockers(null);
    const planForCheck =
      showPackageDownload && targetsPlanState.plan
        ? targetsPlanState.plan
        : null;
    Promise.all([
      fetchRoundCounterAnalysis(authoringJson, controller.signal),
      resolveLines(authoringJson),
      planForCheck
        ? fetchTargetsBlockers(authoringJson, planForCheck, controller.signal)
        : Promise.resolve(null),
    ])
      .then(([res, resolved, blockers]) => {
        if (!controller.signal.aborted) {
          setReport(res);
          setResolvedHash(resolved.mathHash);
          setTargetsBlockers(blockers);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setReport(null);
          setResolvedHash(null);
          setTargetsBlockers(null);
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
  }, [
    authoringJson,
    draft.gridEffects?.roundCounter,
    showPackageDownload,
    targetsPlanKey,
    targetsPlanState.plan,
  ]);

  if (!draft.gridEffects?.roundCounter) return null;

  const configuredCap = draft.targets.cap;
  const capIsWholeWager =
    configuredCap > 0n && configuredCap % 1_000_000n === 0n;
  const capCoversMax =
    report !== null && configuredCap >= report.maxCombinedAward;
  const capBlocker =
    report === null
      ? null
      : !capIsWholeWager
        ? `Export blocked: Targets cap (${(Number(configuredCap) / 1_000_000).toFixed(2)}×) must be a positive whole wager multiple.`
        : !capCoversMax
          ? `Export blocked: Targets cap (${(Number(configuredCap) / 1_000_000).toFixed(0)}×) is below the largest combined award (${(Number(report.maxCombinedAward) / 1_000_000).toFixed(2)}×). Raise the cap in Targets before exporting.`
          : null;
  const targetsBlocker =
    capBlocker !== null
      ? null
      : targetsPlanState.error !== null
        ? targetsPlanState.error
        : targetsBlockers !== null && targetsBlockers.length > 0
          ? `Export blocked by Targets: ${targetsBlockers[0]}`
          : null;
  const exportBlocker = capBlocker ?? targetsBlocker;
  const activeApprovedRun =
    approvedRun &&
    resolvedHash !== null &&
    targetsPlanKey !== null &&
    approvedRun.mathHash === resolvedHash &&
    approvedRun.planKey === targetsPlanKey &&
    approvedRun.capMicros === configuredCap &&
    approvedRun.minDistinctSeedsPerGroup === minSeeds
      ? approvedRun
      : null;
  const generateReady =
    !generatingRun &&
    !downloading &&
    !loading &&
    exportBlocker === null &&
    resolvedHash !== null &&
    targetsPlanState.plan !== null &&
    targetsPlanKey !== null &&
    targetsBlockers !== null &&
    targetsBlockers.length === 0;
  const downloadReady = generateReady && activeApprovedRun !== null;

  async function handleGenerateV10Run() {
    if (
      !authoringJson ||
      !report ||
      !resolvedHash ||
      !targetsPlanState.plan ||
      !targetsPlanKey ||
      exportBlocker !== null
    ) {
      return;
    }
    setGeneratingRun(true);
    statusOwner.current += 1;
    setDownloadError(null);
    setDownloadStatus(null);
    const current: Search = {
      id: newSearchId(),
      controller: new AbortController(),
    };
    search.current = current;
    try {
      const created = await createRoundCounterRun(
        {
          searchId: current.id,
          draftJson: authoringJson,
          capMicros: configuredCap,
          minDistinctSeedsPerGroup: minSeeds,
          plan: targetsPlanState.plan,
          planKey: targetsPlanKey,
          expectedMathHash: resolvedHash,
          approvedRtp: report.stationaryRtp,
          approvedHitRate: report.stationaryHitRate,
        },
        current.controller.signal,
      );
      if (search.current !== current) return;
      endSearch();
      setApprovedRun(created);
      const late = current.cancel ? "Too late to cancel. " : "";
      setDownloadStatus(
        `${late}Approved run ${created.runId} verified (${created.poolCount} retained rounds, digest ${created.resultDigest.slice(0, 12)}…). Ready to download.`,
      );
    } catch (err: unknown) {
      const outcome = await current.cancel;
      if (search.current !== current) return;
      endSearch();
      setDownloadStatus(null);
      setDownloadError(
        outcome === "saved"
          ? "The run was saved, but Studio did not receive it. Generate again."
          : err instanceof Error
            ? err.message
            : "v10 pool generation and verification blocked.",
      );
    }
  }

  async function handleCancel() {
    const current = search.current;
    if (!current || current.cancel) return;
    setCancelling(true);
    setDownloadStatus("Cancelling generation…");
    current.cancel = cancelSearch(current.id);
    const outcome = await current.cancel;
    if (search.current !== current) return;
    if (outcome === "saved") {
      // Its reply is on the way, and brings the run.
      setDownloadStatus("Too late to cancel: the run was already saved.");
      return;
    }
    endSearch();
    current.controller.abort();
    setDownloadStatus(
      outcome === "stopped"
        ? "Generation cancelled. Nothing was changed."
        : unconfirmedCancel,
    );
  }

  async function handleDownloadV10() {
    if (
      !report ||
      !resolvedHash ||
      !targetsPlanState.plan ||
      !activeApprovedRun ||
      exportBlocker !== null
    ) {
      return;
    }
    setDownloading(true);
    statusOwner.current += 1;
    setDownloadError(null);
    setDownloadStatus(null);
    const controller = new AbortController();
    try {
      const { bytes, packageHash } = await downloadRoundCounterPackage(
        {
          approvedRun: activeApprovedRun,
          plan: targetsPlanState.plan,
        },
        controller.signal,
      );
      // Verify the exact returned bytes offline with the consumer reader before release.
      const checked = verifyArchive(bytes);
      if (!checked.ok || checked.archive.kind !== "round-counter-package") {
        throw new Error(
          checked.ok
            ? "Returned archive is not a v10 round-counter package."
            : `Offline consumer verification blocked download: ${checked.error.message}`,
        );
      }
      const st = checked.archive.stateTable;
      if (
        checked.archive.origin.runId !== activeApprovedRun.runId ||
        checked.archive.origin.resultDigest !==
          activeApprovedRun.resultDigest ||
        checked.archive.origin.resultDigest === checked.archive.mathHash ||
        checked.archive.packageHash !== activeApprovedRun.packageHash ||
        (packageHash !== null &&
          packageHash !== activeApprovedRun.packageHash) ||
        checked.archive.pool.length !== activeApprovedRun.poolCount ||
        checked.archive.mathHash !== resolvedHash ||
        st.cap !== configuredCap ||
        st.minDistinctSeedsPerGroup !== minSeeds ||
        st.stationaryRtp.numerator !== report.stationaryRtp.numerator ||
        st.stationaryRtp.denominator !== report.stationaryRtp.denominator ||
        st.stationaryHitRate.numerator !== report.stationaryHitRate.numerator ||
        st.stationaryHitRate.denominator !==
          report.stationaryHitRate.denominator
      ) {
        throw new Error(
          "Returned package disagrees with the approved run identity, pool digest, draft revision, cap, coverage, or stationary metrics.",
        );
      }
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
        `Verified and downloaded approved run ${activeApprovedRun.runId} (${checked.archive.packageHash.slice(0, 12)}…).`,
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
                Export requires feasible Targets, a whole-wager cap covering{" "}
                {(Number(report.maxCombinedAward) / 1_000_000).toFixed(0)}×, and
                at least the configured distinct-seed minimum for every positive
                (entry, exit, payout) group.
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
                    variant="secondary"
                    disabled={!generateReady}
                    onClick={() => void handleGenerateV10Run()}
                  >
                    {generatingRun
                      ? "Generating & verifying v10 pool…"
                      : "Generate & verify v10 pool"}
                  </Button>
                  {generatingRun && (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={cancelling}
                      onClick={() => void handleCancel()}
                    >
                      Cancel generation
                    </Button>
                  )}
                  <Button
                    type="button"
                    disabled={!downloadReady}
                    onClick={() => void handleDownloadV10()}
                  >
                    {downloading
                      ? "Verifying & downloading v10 package…"
                      : "Download v10 state-conditioned package (.tar)"}
                  </Button>
                </div>
              </div>
              {exportBlocker && <p role="alert">{exportBlocker}</p>}
              {downloadStatus && <p role="status">{downloadStatus}</p>}
              {downloadError && <p role="alert">{downloadError}</p>}
            </div>
          )}
        </>
      )}
    </section>
  );
}
