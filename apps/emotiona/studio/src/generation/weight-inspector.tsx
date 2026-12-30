import { Button } from "@slotbench/ui/button";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { multiplier } from "../model/live-mix-display";
import { extractSnapshotWagerMode, wagerModeCost } from "../model/wager-modes";
import {
  generationMessage,
  generationRecord,
  invalidGeneration,
  readGenerationInput,
  readGenerationResult,
  refineGenerationWeights,
  requireGenerationOwner,
  saveGenerationDiversity,
} from "../runs/client";
import { bucketColor } from "../model/bucket-color";
import { DiversityPanel } from "./diversity-panel";
import { readDiversityFits, verifyFittedMix } from "../runs/diversity";
import type { FitPreferences } from "../runs/diversity";
import { useTrackRun } from "../runs/draft-runs";
import { generationRunHash, jobReport } from "../runs/report";
import type { GenerationReport } from "../runs/report";
import { verifyGenerationArtifacts } from "../runs/selection";
import type { SavedGenerationRun } from "../runs/selection";
import {
  conditionalMix,
  exactPercent,
  fullShare,
  readWeightPins,
  verifyPatternMix,
  weightPatterns,
} from "../runs/weights";
import type { Pins } from "../runs/weights";

const pageSize = 12;

const shareFormat = new Intl.NumberFormat(undefined, {
  maximumFractionDigits: 4,
});

export interface WeightInspectorSnapshot {
  readonly view: "list" | "detail";
  readonly weightedPayouts: ReadonlySet<string>;
  readonly dirtyPayout: string | null;
  readonly activePayout?:
    | {
        readonly payout: bigint;
        readonly wager: bigint;
        readonly numerator: bigint;
        readonly denominator: bigint;
        readonly distinctSeeds: number;
        readonly seedMinimum: number;
        readonly patternCount: number;
        readonly pinnedCount: number;
        readonly hasFit: boolean;
        readonly dirty: boolean;
        readonly mixError: string | null;
      }
    | undefined;
}

export interface WeightInspectorTarget {
  readonly groupId?: string | undefined;
  readonly payout: bigint;
  readonly token: number;
}

function readDetails(
  report: GenerationReport,
  rawInput: unknown,
  rawResult: unknown,
) {
  const result = generationRecord(rawResult);
  const pins = readWeightPins(result.weightPins);
  const fits = readDiversityFits(result.diversityFits);
  const input = generationRecord(rawInput);
  if (
    JSON.stringify(pins) !== JSON.stringify(readWeightPins(input.weightPins)) ||
    JSON.stringify(fits) !==
      JSON.stringify(readDiversityFits(input.diversityFits))
  )
    invalidGeneration();
  const { buckets } = generationRecord(result.pool);
  if (!Array.isArray(buckets)) invalidGeneration();
  const known = new Map<unknown, unknown>(
    (buckets as unknown[]).map((value) => [
      generationRecord(value).payout,
      value,
    ]),
  );
  if (Object.keys(fits ?? {}).some((payout) => !known.has(payout)))
    invalidGeneration();
  const wagerMode = extractSnapshotWagerMode(rawInput);
  const wager = wagerMode ? wagerModeCost(wagerMode) : 1_000_000n;
  return report.groups.map((group) => ({
    ...group,
    buckets: group.buckets.map((bucket) => {
      const raw = generationRecord(known.get(bucket.payout.toString()));
      const { numerator, denominator } = generationRecord(raw.probability);
      if (
        typeof numerator !== "string" ||
        !/^\d{1,5000}$/u.test(numerator) ||
        typeof denominator !== "string" ||
        !/^[1-9]\d{0,4999}$/u.test(denominator) ||
        !Array.isArray(raw.outcomes)
      )
        invalidGeneration();
      const outcomes: unknown[] = raw.outcomes;
      const savedPins = pins?.[bucket.payout.toString()];
      const fit = fits?.[bucket.payout.toString()];
      const fitted = fit
        ? verifyFittedMix(raw, outcomes, savedPins ?? {}, fit)
        : undefined;
      if (!fit && raw.seedShares !== undefined) invalidGeneration();
      return {
        ...bucket,
        wager,
        numerator: BigInt(numerator),
        denominator: BigInt(denominator),
        seedMinimum:
          report.shortfalls.find(
            (gap) => gap.scope === "exact" && gap.lower === bucket.payout,
          )?.required.distinctSeeds ?? 0,
        patterns:
          fitted?.patterns ??
          (savedPins
            ? verifyPatternMix(raw, outcomes, savedPins)
            : weightPatterns(outcomes)),
        fittedPoints: fitted?.points,
        preferences: fit?.preferences,
        pins: savedPins ?? {},
      };
    }),
  }));
}

type Groups = ReturnType<typeof readDetails>;
type Payout = Groups[number]["buckets"][number];

export function PoolImpactContent({
  snapshot,
  report,
  hasGap,
  onReviewShortfall,
  onCloseWeights,
}: {
  snapshot: WeightInspectorSnapshot | null;
  report: GenerationReport | null;
  hasGap: boolean;
  onReviewShortfall: () => void;
  onCloseWeights: () => void;
}) {
  const active = snapshot?.activePayout;
  const mixStatus = active
    ? active.dirty
      ? "Unsaved mix"
      : active.pinnedCount > 0 || active.hasFit
        ? "Weighted"
        : "Automatic"
    : null;
  return (
    <div className="generation-pool-impact generation-wside">
      {active ? (
        <>
          <h3 className="generation-bucket-title">
            {multiplier(active.payout)} payout
          </h3>
          <div className="generation-inspect-section">
            <div className="generation-inspect-row">
              <span>{multiplier(active.payout)} chance</span>
              <b>{exactPercent(active.numerator, active.denominator)}</b>
            </div>
            <div className="generation-inspect-row">
              <span>RTP contribution</span>
              <b>
                {exactPercent(
                  active.numerator * active.payout,
                  active.denominator * active.wager,
                )}
              </b>
            </div>
            <div className="generation-inspect-row">
              <span>Retained seeds</span>
              <b>{active.distinctSeeds.toLocaleString()}</b>
            </div>
            {active.seedMinimum > 0 && (
              <div className="generation-inspect-row">
                <span>Seed quota</span>
                <b>{active.seedMinimum.toLocaleString()}</b>
              </div>
            )}
            <div className="generation-inspect-row">
              <span>Patterns</span>
              <b>{active.patternCount.toLocaleString()}</b>
            </div>
            {mixStatus && (
              <div className="generation-inspect-row">
                <span>Mix status</span>
                <b
                  className={
                    active.dirty
                      ? "generation-gold"
                      : mixStatus === "Weighted"
                        ? "generation-green"
                        : undefined
                  }
                >
                  {mixStatus}
                </b>
              </div>
            )}
          </div>
          <p className="generation-inspect-sub">
            Weights change which patterns appear when{" "}
            {multiplier(active.payout)} is drawn. Its total chance and RTP
            contribution stay fixed.
          </p>
        </>
      ) : (
        <>
          <h3 className="generation-bucket-title">Pattern weights</h3>
          {report && (
            <div className="generation-inspect-section">
              <div className="generation-inspect-row">
                <span>Retained seeds</span>
                <b>{report.retained.toLocaleString()}</b>
              </div>
              <div className="generation-inspect-row">
                <span>Assigned RTP</span>
                <b>{shareFormat.format(report.assignedRtp)}%</b>
              </div>
              <div className="generation-inspect-row">
                <span>Weighted payouts</span>
                <b>{(snapshot?.weightedPayouts.size ?? 0).toLocaleString()}</b>
              </div>
            </div>
          )}
          <p className="generation-inspect-sub">
            Select a payout card to adjust pattern weights while keeping exact
            payout mass locked.
          </p>
        </>
      )}

      <div className="generation-scope">
        <h4>Export readiness</h4>
        <p className="generation-inspect-sub">
          {hasGap
            ? "Development only. A mandatory quota is incomplete."
            : "All required counts met. Replay and mathematical checks still pending."}
        </p>
        <Button
          type="button"
          wrap
          className="studio-preview-full"
          onClick={onReviewShortfall}
        >
          Review search
        </Button>
        <Button
          type="button"
          variant="secondary"
          wrap
          className="studio-preview-full"
          onClick={onCloseWeights}
        >
          Back to bucket inspector
        </Button>
      </div>
    </div>
  );
}

// Move the editor between its rail and tablet slot without dropping a draft.
export function useWeightInspectorPlacement() {
  const [target] = useState(() => document.createElement("div"));
  const mount = useCallback(
    (parent: HTMLDivElement | null) => {
      if (parent && target.parentElement !== parent) parent.append(target);
    },
    [target],
  );
  return { target, mount };
}

type RetainedWeightInspectorProps = Parameters<typeof WeightInspector>[0] & {
  active: boolean;
};

export function RetainedWeightInspector(props: RetainedWeightInspectorProps) {
  const { owner, run } = props;
  return (
    <VisitedWeightInspector
      key={JSON.stringify([owner, run.id, run.inputDigest, run.resultDigest])}
      {...props}
    />
  );
}

function VisitedWeightInspector({
  active,
  ...props
}: RetainedWeightInspectorProps) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  return active || visited ? <WeightInspector {...props} /> : null;
}

export function WeightInspector({
  run,
  owner,
  onSaved,
  initialTarget,
  onInspectChange,
}: {
  run: SavedGenerationRun;
  owner: string;
  onSaved: (run: SavedGenerationRun, report: GenerationReport) => void;
  initialTarget?: WeightInspectorTarget | undefined;
  onInspectChange?:
    ((snapshot: WeightInspectorSnapshot | null) => void) | undefined;
}) {
  const [loaded, setLoaded] = useState<
    { id: string; groups: Groups } | { id: string; error: string }
  >();
  const [groupId, setGroupId] = useState<string>();
  const [page, setPage] = useState(0);
  const [payout, setPayout] = useState<bigint>();
  const [showDetails, setShowDetails] = useState(false);
  const [detailStatus, setDetailStatus] = useState<{
    payoutKey: string;
    dirty: boolean;
    pinnedCount: number;
    mixError: string | null;
  } | null>(null);
  const appliedToken = useRef<number>(-1);
  const restoreFocus = useRef(false);
  const payoutButton = useRef<HTMLButtonElement>(null);

  const { id: runId, inputDigest, resultDigest } = run;
  useEffect(() => {
    const controller = new AbortController();
    void verifyGenerationArtifacts(
      { id: runId, inputDigest, resultDigest },
      owner,
      controller.signal,
    )
      .then(({ report, input, result }) => {
        const groups = readDetails(report, input.data, result.data);
        if (!controller.signal.aborted) setLoaded({ id: runId, groups });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted)
          setLoaded({ id: runId, error: generationMessage(error) });
      });
    return () => controller.abort();
  }, [runId, inputDigest, resultDigest, owner]);

  useEffect(() => {
    if (
      !initialTarget ||
      initialTarget.token === appliedToken.current ||
      loaded?.id !== run.id ||
      "error" in loaded
    ) {
      return;
    }
    const targetGroup =
      loaded.groups.find((item) =>
        item.buckets.some((bucket) => bucket.payout === initialTarget.payout),
      ) ??
      (initialTarget.groupId
        ? loaded.groups.find((item) => item.id === initialTarget.groupId)
        : undefined);
    if (!targetGroup) return;
    const bucketIndex = targetGroup.buckets.findIndex(
      (bucket) => bucket.payout === initialTarget.payout,
    );
    if (bucketIndex < 0) return;
    appliedToken.current = initialTarget.token;
    setGroupId(targetGroup.id);
    setPage(Math.floor(bucketIndex / pageSize));
    setPayout(initialTarget.payout);
    setShowDetails(true);
  }, [initialTarget, loaded, run.id]);

  useEffect(() => {
    if (!showDetails && restoreFocus.current) {
      payoutButton.current?.focus();
      restoreFocus.current = false;
    }
  }, [showDetails]);

  const loadedGroups =
    loaded?.id === run.id && !("error" in loaded) ? loaded.groups : null;

  const weightedPayouts = useMemo(() => {
    const set = new Set<string>();
    if (!loadedGroups) return set;
    for (const grp of loadedGroups) {
      for (const item of grp.buckets) {
        if (
          Object.keys(item.pins).length > 0 ||
          item.preferences !== undefined
        ) {
          set.add(item.payout.toString());
        }
      }
    }
    return set;
  }, [loadedGroups]);

  const group =
    loadedGroups?.find(({ id }) => id === groupId) ?? loadedGroups?.[0];
  const selected = group?.buckets.find((item) => item.payout === payout);

  useEffect(() => {
    if (!onInspectChange) return;
    if (!loadedGroups) {
      onInspectChange({
        view: "list",
        weightedPayouts,
        dirtyPayout: null,
      });
      return;
    }
    if (selected && showDetails) {
      const payoutKey = selected.payout.toString();
      const status =
        detailStatus?.payoutKey === payoutKey ? detailStatus : null;
      const dirty = status?.dirty ?? false;
      onInspectChange({
        view: "detail",
        weightedPayouts,
        dirtyPayout: dirty ? payoutKey : null,
        activePayout: {
          payout: selected.payout,
          wager: selected.wager,
          numerator: selected.numerator,
          denominator: selected.denominator,
          distinctSeeds: selected.diversity.distinctSeeds,
          seedMinimum: selected.seedMinimum,
          patternCount: selected.patterns.length,
          pinnedCount: status?.pinnedCount ?? Object.keys(selected.pins).length,
          hasFit: selected.preferences !== undefined,
          dirty,
          mixError: status?.mixError ?? null,
        },
      });
    } else {
      onInspectChange({
        view: "list",
        weightedPayouts,
        dirtyPayout: null,
      });
    }
  }, [
    detailStatus,
    loadedGroups,
    onInspectChange,
    selected,
    showDetails,
    weightedPayouts,
  ]);

  useEffect(
    () => () => {
      onInspectChange?.(null);
    },
    [onInspectChange],
  );

  if (loaded?.id !== run.id) return <p role="status">Loading exact payouts…</p>;
  if ("error" in loaded) return <p role="alert">{loaded.error}</p>;
  if (!group) return <p>No positive payouts were allocated.</p>;
  const groupShade = bucketColor(group.rangeSlot);

  return (
    <section
      className="generation-inspector generation-wside"
      data-tour="generate-weight-inspector"
      aria-label="Payout weight inspector"
    >
      {selected && showDetails ? (
        <PayoutWeights
          key={`${run.id}/${selected.payout}`}
          bucket={selected}
          group={group}
          run={run}
          owner={owner}
          onSaved={onSaved}
          onSelectPayout={(nextPayout) => {
            const nextIndex = group.buckets.findIndex(
              (item) => item.payout === nextPayout,
            );
            if (nextIndex >= 0) {
              setPage(Math.floor(nextIndex / pageSize));
            }
            setPayout(nextPayout);
            setDetailStatus(null);
          }}
          onStatusChange={setDetailStatus}
          back={() => {
            restoreFocus.current = true;
            setDetailStatus(null);
            setShowDetails(false);
          }}
        />
      ) : (
        <>
          <h3>Exact payouts</h3>
          {loaded.groups.length > 1 && (
            <label className="generation-wrange">
              <span>Payout range</span>
              <select
                value={group.id}
                onChange={(event) => {
                  setGroupId(event.currentTarget.value);
                  setPage(0);
                  setPayout(undefined);
                }}
              >
                {loaded.groups.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ul className="generation-wpayout-list">
            {group.buckets
              .slice(page * pageSize, (page + 1) * pageSize)
              .map((bucket) => {
                const payoutKey = bucket.payout.toString();
                const denominator =
                  bucket.seedMinimum > 0
                    ? bucket.seedMinimum
                    : bucket.retentionCap !== undefined &&
                        bucket.retentionCap > 0
                      ? bucket.retentionCap
                      : Math.max(1, group.retained);
                const fillPct = Math.min(
                  100,
                  Math.max(
                    0,
                    (bucket.diversity.distinctSeeds / denominator) * 100,
                  ),
                );
                const isWeighted = weightedPayouts.has(payoutKey);
                return (
                  <li key={payoutKey}>
                    <button
                      type="button"
                      className="generation-wpayout"
                      ref={bucket.payout === payout ? payoutButton : undefined}
                      aria-label={`${multiplier(bucket.payout)} payout`}
                      aria-current={
                        bucket.payout === payout ? "true" : undefined
                      }
                      onClick={() => {
                        setPayout(bucket.payout);
                        setShowDetails(true);
                      }}
                    >
                      <span className="generation-wtop">
                        <b>{multiplier(bucket.payout)}</b>
                        <span className="generation-wcount">
                          {bucket.diversity.distinctSeeds.toLocaleString()}
                          {bucket.seedMinimum > 0
                            ? ` / ${bucket.seedMinimum.toLocaleString()}`
                            : " seeds"}{" "}
                          · {exactPercent(bucket.numerator, bucket.denominator)}
                        </span>
                        <span
                          className="generation-wchevron"
                          aria-hidden="true"
                        >
                          ›
                        </span>
                      </span>
                      <span
                        className="generation-mini generation-wpayout-bar"
                        aria-hidden="true"
                      >
                        <i
                          style={{
                            width: `${fillPct}%`,
                            background: groupShade,
                          }}
                        />
                      </span>
                      {isWeighted && (
                        <small className="generation-green">Weighted</small>
                      )}
                    </button>
                  </li>
                );
              })}
          </ul>
          <small className="generation-whint">
            Select a payout to edit its pattern weights.
          </small>
          <Pagination
            page={page}
            count={group.buckets.length}
            select={setPage}
          />
        </>
      )}
    </section>
  );
}

function Pagination({
  page,
  count,
  select,
}: {
  page: number;
  count: number;
  select: (page: number) => void;
}) {
  const pages = Math.ceil(count / pageSize);
  return (
    pages > 1 && (
      <div className="studio-preview-actions generation-actions">
        <Button
          type="button"
          variant="secondary"
          wrap
          onClick={() => select(page - 1)}
          disabled={page === 0}
        >
          Previous
        </Button>
        <span>
          {page + 1} / {pages}
        </span>
        <Button
          type="button"
          variant="secondary"
          wrap
          onClick={() => select(page + 1)}
          disabled={page + 1 >= pages}
        >
          Next
        </Button>
      </div>
    )
  );
}

function PayoutWeights({
  bucket,
  group,
  run,
  owner,
  onSaved,
  onSelectPayout,
  onStatusChange,
  back,
}: {
  bucket: Payout;
  group: Groups[number];
  run: SavedGenerationRun;
  owner: string;
  onSaved: (run: SavedGenerationRun, report: GenerationReport) => void;
  onSelectPayout: (payout: bigint) => void;
  onStatusChange: (status: {
    payoutKey: string;
    dirty: boolean;
    pinnedCount: number;
    mixError: string | null;
  }) => void;
  back: () => void;
}) {
  const track = useTrackRun();
  const [draft, setDraft] = useState<Pins>(bucket.pins);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const [compare, setCompare] = useState(false);
  const request = useRef<AbortController>(null);
  useEffect(() => () => request.current?.abort(), []);
  const mix = conditionalMix(bucket.patterns, draft);
  const dirty =
    Object.keys(draft).length !== Object.keys(bucket.pins).length ||
    Object.entries(draft).some(([id, points]) => bucket.pins[id] !== points);
  const pinnedCount = Object.keys(draft).length;
  const payoutKey = bucket.payout.toString();

  useEffect(() => {
    onStatusChange({
      payoutKey,
      dirty,
      pinnedCount,
      mixError: mix.error,
    });
  }, [dirty, mix.error, onStatusChange, payoutKey, pinnedCount]);

  function change(id: string, points?: number) {
    setDraft((previous) => {
      const next = { ...previous };
      if (points === undefined) delete next[id];
      else next[id] = points;
      return next;
    });
    setIssue("");
  }

  function balancePatterns() {
    const count = bucket.patterns.length;
    if (count <= 1 || count > fullShare) return;
    const base = Math.floor(fullShare / count);
    const extra = fullShare - base * count;
    const next: Record<string, number> = {};
    bucket.patterns.forEach((pattern, index) => {
      next[pattern.id] = base + (index < extra ? 1 : 0);
    });
    setDraft(next);
    setIssue("");
  }

  const source = {
    owner,
    inputDigest: run.inputDigest,
    resultDigest: run.resultDigest,
    payout: bucket.payout.toString(),
  };

  async function save(preferences?: FitPreferences | null) {
    if (
      request.current ||
      mix.error ||
      (preferences === undefined ? !dirty : dirty)
    )
      return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setBusy(true);
    setIssue("");
    try {
      const job =
        preferences === undefined
          ? await refineGenerationWeights(
              run.id,
              { ...source, pins: draft },
              signal,
              track,
            )
          : await saveGenerationDiversity(
              run.id,
              source,
              preferences,
              signal,
              track,
            );
      const { id } = job;
      const [input, result] = await Promise.all([
        readGenerationInput(id, signal),
        readGenerationResult(id, signal),
      ]);
      const report = jobReport(
        result.data,
        job,
        generationRunHash(input.data, job),
      );
      readDetails(report, input.data, result.data);
      if (!job.expiresAt || report.sourceJob !== run.id) invalidGeneration();
      await requireGenerationOwner(owner, signal);
      if (!signal.aborted)
        onSaved(
          { id, inputDigest: input.digest, resultDigest: result.digest },
          report,
        );
    } catch (error) {
      if (!signal.aborted) setIssue(generationMessage(error));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  const patternShares = bucket.patterns.map((pattern, index) => {
    const pinned = draft[pattern.id];
    const automatic =
      mix.automatic > 0
        ? (Math.max(0, mix.remainder) * pattern.seeds) / mix.automatic
        : 0;
    const points =
      pinned ??
      (!dirty ? bucket.fittedPoints?.[pattern.id] : undefined) ??
      automatic;
    // Start the pattern key at its payout colour and keep it stable across pages.
    const swatch = bucketColor(group.rangeSlot + index);
    return { pattern, pinned, points, swatch };
  });

  const allocatedPoints = patternShares.reduce(
    (sum, item) => sum + item.points,
    0,
  );
  const pinnedTotal = Object.values(draft).reduce((sum, v) => sum + v, 0);
  const { distinctSeeds, grids, patterns, experiences } = bucket.diversity;

  return (
    <div className="generation-weights">
      <button
        type="button"
        className="generation-wback"
        disabled={busy}
        onClick={back}
      >
        ‹ All payouts
      </button>

      <div className="generation-wpick">
        <h3>{multiplier(bucket.payout)} payout</h3>
        {group.buckets.length > 0 && (
          <select
            aria-label="Choose exact payout"
            value={bucket.payout.toString()}
            disabled={busy}
            onChange={(event) =>
              onSelectPayout(BigInt(event.currentTarget.value))
            }
          >
            {group.buckets.map((item) => (
              <option
                key={item.payout.toString()}
                value={item.payout.toString()}
              >
                {multiplier(item.payout)}
              </option>
            ))}
          </select>
        )}
      </div>

      <div className="generation-wfixed">
        <div className="generation-inspect-row">
          <span>Round chance</span>
          <b>{exactPercent(bucket.numerator, bucket.denominator)}</b>
        </div>
        <div className="generation-inspect-row">
          <span>RTP contribution</span>
          <b>
            {exactPercent(
              bucket.numerator * bucket.payout,
              bucket.denominator * bucket.wager,
            )}
          </b>
        </div>
        <div className="generation-inspect-row">
          <span>Retained variety</span>
          <b>
            {distinctSeeds.toLocaleString()} seeds · {grids.toLocaleString()}{" "}
            grids · {patterns.toLocaleString()} patterns ·{" "}
            {experiences.toLocaleString()} experiences
          </b>
        </div>
      </div>

      {Object.keys(bucket.pins).length > 0 && (
        <p className="generation-wnote">
          New searches and search extensions start with automatic weights.
        </p>
      )}
      {bucket.preferences && (
        <p className="generation-wnote">
          Natural fit saved. Saving pattern edits reruns the fit with those
          pins.
        </p>
      )}
      {bucket.seedMinimum > distinctSeeds && (
        <p className="generation-wnote generation-gold">
          {distinctSeeds} / {bucket.seedMinimum} required seeds · Diversity
          shortfall
        </p>
      )}

      {bucket.patterns.length === 0 ? (
        <p>No retained seeds for this payout.</p>
      ) : (
        <>
          <h4>Pattern weights</h4>
          <div className="generation-wband" aria-hidden="true">
            {patternShares.map(({ pattern, points, swatch }) => (
              <i
                key={pattern.id}
                style={{
                  width: `${Math.max(0, Math.min(100, points / 100))}%`,
                  background: swatch,
                }}
              />
            ))}
          </div>

          <ul className="generation-wsliders">
            {patternShares
              .slice(page * pageSize, (page + 1) * pageSize)
              .map(({ pattern, pinned, points, swatch }, index) => {
                const globalIndex = page * pageSize + index;
                const label = `Pattern ${globalIndex + 1}`;
                const otherPinned = pinnedTotal - (pinned ?? 0);
                const hasOtherUnpinned = bucket.patterns.some(
                  (item) =>
                    item.id !== pattern.id && draft[item.id] === undefined,
                );
                const safeDragMax = hasOtherUnpinned
                  ? Math.max(100, fullShare - otherPinned - 100)
                  : fullShare;
                const sliderMax = Math.max(
                  safeDragMax,
                  Math.min(fullShare, Math.round(points)),
                );
                const sliderValue = Math.max(
                  1,
                  Math.min(sliderMax, Math.round(points)),
                );
                const formatted = shareFormat.format(points / 100);
                return (
                  <li key={pattern.id} className="generation-wslider">
                    <div className="generation-wslider-head">
                      <span className="generation-wslider-name">
                        <i
                          className="generation-dot"
                          style={{ background: swatch }}
                          aria-hidden="true"
                        />
                        <span>{label}</span>
                      </span>
                      <b>{formatted}%</b>
                    </div>
                    <input
                      type="range"
                      aria-label={`${label} share slider`}
                      min={1}
                      max={sliderMax}
                      step={100}
                      value={sliderValue}
                      disabled={busy}
                      style={{ accentColor: swatch }}
                      onChange={(event) => {
                        const nextPoints = Math.max(
                          1,
                          Math.min(
                            fullShare,
                            Math.round(event.currentTarget.valueAsNumber),
                          ),
                        );
                        change(pattern.id, nextPoints);
                      }}
                    />
                    <div className="generation-wslider-controls">
                      <label className="generation-switchline">
                        <input
                          type="checkbox"
                          checked={pinned !== undefined}
                          disabled={busy}
                          onChange={(event) =>
                            change(
                              pattern.id,
                              event.currentTarget.checked
                                ? Math.max(1, Math.round(points))
                                : undefined,
                            )
                          }
                        />
                        Pin {label.toLowerCase()}
                      </label>
                      {pinned !== undefined && (
                        <label className="generation-wslider-exact">
                          <span className="studio-preview-sr-only">
                            {label} share (%)
                          </span>
                          <input
                            type="number"
                            aria-label={`${label} share (%)`}
                            min="0.01"
                            max="100"
                            step="0.01"
                            value={pinned / 100}
                            disabled={busy}
                            onChange={(event) => {
                              const value = event.currentTarget.valueAsNumber;
                              change(
                                pattern.id,
                                Number.isFinite(value)
                                  ? Math.round(value * 100)
                                  : 0,
                              );
                            }}
                          />
                          <span aria-hidden="true">%</span>
                        </label>
                      )}
                    </div>
                    <small className="generation-wslider-meta">
                      {pattern.seeds.toLocaleString()} seeds ·{" "}
                      {pattern.grids.toLocaleString()} grids ·{" "}
                      {pattern.experiences.toLocaleString()} experiences ·
                      Example seed {pattern.example}
                    </small>
                  </li>
                );
              })}
          </ul>

          <Pagination
            page={page}
            count={bucket.patterns.length}
            select={setPage}
          />
          {mix.error && <p role="alert">{mix.error}</p>}

          <div className="generation-wbuttons">
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={
                busy ||
                bucket.patterns.length <= 1 ||
                bucket.patterns.length > fullShare
              }
              onClick={balancePatterns}
            >
              Balance
            </Button>
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={busy || !Object.keys(draft).length}
              onClick={() => {
                setDraft({});
                setIssue("");
              }}
            >
              Reset to automatic
            </Button>
          </div>

          <Button
            type="button"
            variant="secondary"
            className="studio-preview-full"
            disabled={busy || !dirty || !!mix.error}
            onClick={() => void save()}
          >
            {busy ? "Saving…" : "Save as new result"}
          </Button>
          <small className="generation-wmsg">
            {dirty
              ? "Unsaved mix"
              : Object.keys(bucket.pins).length > 0 || bucket.preferences
                ? "Weighted mix"
                : "Current mix"}{" "}
            · {shareFormat.format(allocatedPoints / 100)}% allocated
          </small>

          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            aria-expanded={compare && !dirty}
            disabled={busy || dirty}
            onClick={() => setCompare((open) => !open)}
          >
            {compare && !dirty
              ? "Hide natural comparison"
              : "Compare with natural rounds"}
          </Button>

          {compare && !dirty && (
            <DiversityPanel
              runId={run.id}
              source={source}
              saved={bucket.preferences}
              busy={busy}
              onSave={(preferences) => void save(preferences)}
            />
          )}
          {issue && <p role="alert">{issue}</p>}
        </>
      )}
    </div>
  );
}
