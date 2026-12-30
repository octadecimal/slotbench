import { Status } from "@slotbench/ui/status";
import { Button } from "@slotbench/ui/button";
import {
  Panel,
  PanelBody,
  PanelFooter,
  PanelHeader,
  panelClassName,
} from "@slotbench/ui/panel";
import { SelectField } from "@slotbench/ui/field";
import { InspectorTabs } from "../stage-kit/inspector-tabs";
import { TabPanel as SegmentedPanel } from "@slotbench/ui/tabs";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAnalyzeViewActions } from "../model/analyze-actions";
import { bucketColor } from "../model/bucket-color";
import type { StudioDraft } from "../model/draft";
import type { StageAction, StageActions } from "../model/registry";
import { ChevronDownIcon } from "../stage-kit/icons";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { Skeleton } from "@slotbench/ui/skeleton";
import { useStageInspector } from "../stage-kit/inspector-slot";
import { generationMessage } from "../runs/client";
import { formatRunLabel, formatRunLabels } from "../runs/run-label";
import {
  useGenerationSelection,
  type SavedGenerationRun,
} from "../runs/selection";
import type { AllocationFraction } from "../round-contract/allocation-fraction";
import { decimalText, multiplier, percent } from "../model/live-mix-display";
import { analyzeSecondaryAction } from "./sample-actions";
import { compatibility, comparisonIdentity } from "./comparison";
import type { Analysis } from "./evidence";
import { NaturalReason, naturalReason } from "./natural-reason";
import { readAnalysisRun } from "./read-run";
import { approximate, ranges, rangesForWager, wager } from "./report";

const rangeTitles = [
  "No win",
  "Partial return",
  "1× to <5×",
  "5× to <20×",
  "20× to <100×",
  "100× and up",
] as const;

const axisNumber = new Intl.NumberFormat(undefined, {
  maximumSignificantDigits: 4,
});

type SignedDelta = {
  readonly text: string;
  readonly sign: "pos" | "neg" | "zero";
};

function signedDifference(
  a: AllocationFraction,
  b: AllocationFraction,
): SignedDelta {
  const numerator = b.numerator * a.denominator - a.numerator * b.denominator;
  const unsigned = numerator < 0n ? -numerator : numerator;
  const change = decimalText(
    {
      numerator: unsigned,
      denominator: a.denominator * b.denominator,
    },
    100n,
    6,
  );
  const sign = numerator > 0n ? "pos" : numerator < 0n ? "neg" : "zero";
  return {
    text: `${numerator < 0n ? "−" : "+"}${change} pp`,
    sign,
  };
}

type Verified = Awaited<ReturnType<typeof readComparison>>;

export type CompareRunsInspectorState = {
  readonly baseline: Verified;
  readonly compared: Verified;
};

async function readComparison(
  owner: string,
  run: SavedGenerationRun,
  signal: AbortSignal,
) {
  const { analysis, input } = await readAnalysisRun(run, owner, signal, true);
  return { run, analysis, identity: comparisonIdentity(input.data) };
}

function RunDetails({
  label,
  evidence,
}: {
  label: string;
  evidence: Verified;
}) {
  const { run, identity, analysis } = evidence;
  return (
    <section
      className="comparison-provenance"
      aria-label={`${label} provenance`}
    >
      <dl>
        <dt>Run ID</dt>
        <dd>
          <code>{run.id}</code>
        </dd>
        <dt>Math snapshot</dt>
        <dd>
          <code>{identity.math}</code>
        </dd>
        <dt>Allocation plan</dt>
        <dd>
          <code>{identity.plan}</code>
        </dd>
        <dt>Named revision</dt>
        <dd>{identity.revision ?? "Draft snapshot"}</dd>
        <dt>Execution</dt>
        <dd>
          {identity.execution ? (
            <>
              {identity.execution.base.mode} ·{" "}
              {identity.execution.base.reelModel} · evaluator{" "}
              {identity.execution.base.evaluator} · stream{" "}
              {identity.execution.base.stream}
              {identity.execution.winRules !== null &&
                ` · Win Rules ${identity.execution.winRules}`}
              {identity.execution.freeSpins &&
                ` · Free Spins ${identity.execution.freeSpins.version} · ${identity.execution.freeSpins.math.reelModel} · feature evaluator ${identity.execution.freeSpins.math.evaluator} · feature stream ${identity.execution.freeSpins.math.stream}`}
            </>
          ) : (
            "Unknown"
          )}
        </dd>
        <dt>Maximum return policy</dt>
        <dd>{identity.limitPolicy ?? "Unknown"}</dd>
        <dt>Payout cap</dt>
        <dd>{multiplier(analysis.cap)} the paid-round wager</dd>
        <dt>Search evidence</dt>
        <dd>
          {analysis.searched}/{identity.budget} seeds searched ·{" "}
          {analysis.retained} retained
        </dd>
        <dt>Natural method</dt>
        <dd>
          {analysis.natural.method === "enumerated"
            ? `Exact enumeration · ${analysis.natural.combinations.toLocaleString()} possibilities`
            : ["Unknown.", naturalReason(analysis.natural)]
                .filter(Boolean)
                .join(" ")}
        </dd>
      </dl>
    </section>
  );
}

export function CompareRunsInspector({
  state,
  onOpenSweep,
}: {
  state: CompareRunsInspectorState | null;
  onOpenSweep: () => void;
}) {
  const tabsId = useId();
  const [view, setView] = useState<"differences" | "provenance">("differences");
  const tab = state ? view : "differences";
  const [other, setOther] = useState(false);
  const tabs = (
    <InspectorTabs
      ariaLabel="Comparison inspector"
      tabsId={tabsId}
      value={tab}
      onChange={setView}
      options={[
        { value: "differences", label: "Differences" },
        { value: "provenance", label: "Provenance", disabled: !state },
      ]}
    />
  );
  if (!state) {
    return (
      <div className="analysis-inspector-body">
        {tabs}
        <SegmentedPanel tabsId={tabsId} name="differences" active={true}>
          {" "}
          <h2>No comparison yet</h2>
          <p>
            Select another saved generation run and compare it against your
            baseline to inspect configuration and RTP changes.
          </p>
          <Button type="button" variant="secondary" onClick={onOpenSweep}>
            Open Parameter sweep
          </Button>
        </SegmentedPanel>
        <SegmentedPanel tabsId={tabsId} name="provenance" active={false}>
          {null}
        </SegmentedPanel>{" "}
      </div>
    );
  }
  const { baseline, compared } = state;
  const match = compatibility(
    baseline.identity,
    compared.identity,
    baseline.analysis,
    compared.analysis,
  );
  return (
    <div className="analysis-inspector-body">
      {tabs}
      <SegmentedPanel
        tabsId={tabsId}
        name="differences"
        active={tab === "differences"}
      >
        <>
          <h2>What differs</h2>
          <p>
            Run {baseline.run.id.slice(0, 8)} → Run{" "}
            {compared.run.id.slice(0, 8)}
          </p>
          <div className="analysis-kv-list">
            <div className="analysis-kv-row">
              <span>Math snapshot</span>
              <strong>{match.sameMath ? "Same" : "Changed"}</strong>
            </div>
            <div className="analysis-kv-row">
              <span>Allocation plan</span>
              <strong>{match.samePlan ? "Same" : "Changed"}</strong>
            </div>
            <div className="analysis-kv-row">
              <span>Search inputs</span>
              <strong>{match.sameSearch ? "Same" : "Changed"}</strong>
            </div>
            <div className="analysis-kv-row">
              <span>Payout cap</span>
              <strong>
                {multiplier(baseline.analysis.cap)} →{" "}
                {multiplier(compared.analysis.cap)}
              </strong>
            </div>
            <div className="analysis-kv-row">
              <span>Limit policy</span>
              <strong>
                {baseline.identity.limitPolicy === compared.identity.limitPolicy
                  ? (baseline.identity.limitPolicy ?? "Unknown")
                  : "Changed"}
              </strong>
            </div>
          </div>
          <p className="analysis-hint">
            Several settings can differ between saved runs. Use Parameter Sweep
            to isolate one award change at a time.
          </p>
          <Button
            type="button"
            wrap
            className="studio-preview-full"
            onClick={onOpenSweep}
          >
            Sweep an award
          </Button>
          <p className="ui-label">
            Natural figures use complete-round enumeration when available.
            Planned and final figures use exact allocation weights. Missing pool
            mass and different plans limit comparison.
          </p>
          <Button
            type="button"
            variant="secondary"
            className="sample-phone"
            onClick={() => setView("provenance")}
          >
            Provenance of both runs
          </Button>
        </>
      </SegmentedPanel>
      <SegmentedPanel
        tabsId={tabsId}
        name="provenance"
        active={tab === "provenance"}
      >
        <>
          <div className="ui-segments" role="group" aria-label="Run provenance">
            <button
              type="button"
              aria-pressed={!other}
              onClick={() => setOther(false)}
            >
              Baseline
            </button>
            <button
              type="button"
              aria-pressed={other}
              onClick={() => setOther(true)}
            >
              Other run
            </button>
          </div>
          <RunDetails
            label={other ? "Other run" : "Baseline"}
            evidence={other ? compared : baseline}
          />
        </>
      </SegmentedPanel>
    </div>
  );
}

function ComparisonStatus({
  match,
  onInspect,
}: {
  match: ReturnType<typeof compatibility> | null;
  onInspect: () => void;
}) {
  const compatible = match?.issues.length === 0;
  const differences = match
    ? [
        match.sameMath ? "" : "math",
        match.samePlan ? "" : "plan",
        match.sameSearch ? "" : "search inputs",
      ].filter(Boolean)
    : [];
  const changes = differences.length
    ? new Intl.ListFormat(undefined, { type: "conjunction" }).format(
        differences,
      ) + " changed"
    : "Same math, plan and search inputs";

  return (
    <div
      className={
        match
          ? panelClassName({ className: "comparison-status" })
          : "comparison-status-empty"
      }
    >
      <div role="status">
        {match && (
          <>
            <div className="comparison-status-line">
              <Status status={compatible ? "passed" : "attention"} />
              <div className="comparison-status-copy">
                {compatible ? (
                  <>
                    <span className="sample-desktop">
                      Payout units, execution versions and limit policy align.
                    </span>
                    <strong className="sample-phone">
                      These runs can be compared
                    </strong>
                  </>
                ) : (
                  <strong>
                    Incompatible comparison. Differences are withheld.
                  </strong>
                )}
                <small className="ui-label">
                  {changes.charAt(0).toUpperCase() + changes.slice(1)}
                </small>
              </div>
            </div>
            {!compatible && (
              <ul className="comparison-issues">
                {match.issues.map((issue) => (
                  <li key={issue}>{issue}</li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      {match && (
        <button
          type="button"
          className="comparison-inspect"
          onClick={onInspect}
          aria-label="What differs"
          title="What differs"
        >
          <ChevronDownIcon className="comparison-inspect-arrow" />
        </button>
      )}
    </div>
  );
}

/** Names the run without natural odds, or both, and why. */
function MissingNatural({
  baseline,
  other,
}: {
  baseline: Analysis["natural"];
  other: Analysis["natural"];
}) {
  const left = naturalReason(baseline);
  const right = naturalReason(other);
  if (!left && !right) return null;
  const both = "Natural odds are unknown for both runs.";
  return (
    <PanelFooter>
      {!left ? (
        <NaturalReason
          natural={other}
          lead="Other run: natural odds are unknown."
        />
      ) : !right ? (
        <NaturalReason
          natural={baseline}
          lead="Baseline: natural odds are unknown."
        />
      ) : left === right ? (
        <NaturalReason natural={baseline} lead={both} />
      ) : (
        <>
          <p>
            <b>{both}</b>
          </p>
          <NaturalReason natural={baseline} lead="Baseline:" />
          <NaturalReason natural={other} lead="Other run:" />
        </>
      )}
    </PanelFooter>
  );
}

function Comparison({
  baseline,
  compared,
  match,
}: {
  baseline: Verified;
  compared: Verified;
  match: ReturnType<typeof compatibility>;
}) {
  const { analysis: a } = baseline;
  const { analysis: b } = compared;
  const exactA = a.natural.method === "enumerated" ? a.natural.summary : null;
  const exactB = b.natural.method === "enumerated" ? b.natural.summary : null;
  const compatible = match.issues.length === 0;
  const naturalRows =
    exactA || exactB
      ? [
          {
            name: "Natural RTP",
            left: exactA?.rtp,
            right: exactB?.rtp,
            delta: match.exactNatural,
          },
          {
            name: "Natural hit rate",
            left: exactA?.hit,
            right: exactB?.hit,
            delta: match.exactNatural,
          },
        ]
      : [];
  const metrics = [
    ...naturalRows,
    {
      name: "Planned RTP",
      left: a.planned.rtp,
      right: b.planned.rtp,
      delta: true,
    },
    {
      name: "Final assigned RTP",
      left: a.final.rtp,
      right: b.final.rtp,
      delta: match.completeFinal,
    },
    {
      name: "Final represented probability",
      left: a.final.coverage,
      right: b.final.coverage,
      delta: match.samePlan && match.sameSearch,
    },
  ];

  const wagerLabels =
    a.final.wager === wager
      ? rangeTitles
      : rangesForWager(a.final.wager).map((item) => item.label);
  const rangeBars = ranges
    .map(({ label }, index) => {
      const leftFrac = a.final.ranges[index]?.rtp ?? {
        numerator: 0n,
        denominator: 1n,
      };
      const rightFrac = b.final.ranges[index]?.rtp ?? {
        numerator: 0n,
        denominator: 1n,
      };
      const leftVal = approximate(leftFrac) * 100;
      const rightVal = approximate(rightFrac) * 100;
      return {
        index,
        label: wagerLabels[index] ?? label,
        leftFrac,
        rightFrac,
        leftVal,
        rightVal,
        diff: signedDifference(leftFrac, rightFrac),
      };
    })
    .filter(({ leftVal, rightVal }) => leftVal > 0 || rightVal > 0);
  const maxRangeBar = Math.max(
    0.0001,
    ...rangeBars.flatMap(({ leftVal, rightVal }) => [leftVal, rightVal]),
  );
  const chartMax = maxRangeBar * 1.08;
  const roughTick = chartMax / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughTick));
  const tickStep = Math.ceil(roughTick / magnitude) * magnitude;

  return (
    <>
      {compatible && rangeBars.length > 0 && (
        <Panel className="sample-chart">
          <PanelHeader>
            <h3 className="ui-heading">Where return changed</h3>
            <span className="ui-label">RTP points</span>
          </PanelHeader>
          <PanelBody>
            <div className="comparison-bars">
              <div className="comparison-axis" aria-hidden="true">
                {Array.from(
                  { length: Math.floor(chartMax / tickStep) + 1 },
                  (_, index) => index * tickStep,
                ).map((tick) => (
                  <div
                    key={tick}
                    style={{ bottom: `${(tick / chartMax) * 100}%` }}
                  >
                    <span>{axisNumber.format(tick)}</span>
                  </div>
                ))}
              </div>
              {rangeBars.map(
                ({
                  index,
                  label,
                  leftFrac,
                  rightFrac,
                  leftVal,
                  rightVal,
                  diff,
                }) => (
                  <div key={label} className="comparison-range">
                    <div
                      className="comparison-range-bars"
                      role="img"
                      aria-label={`${label}. Baseline ${percent(leftFrac)}, other run ${percent(rightFrac)}, change ${diff.text}`}
                    >
                      <i
                        style={{
                          height: `${(leftVal / chartMax) * 100}%`,
                          background: bucketColor(index),
                        }}
                      />
                      <i
                        style={{
                          height: `${(rightVal / chartMax) * 100}%`,
                          background: bucketColor(index),
                        }}
                      />
                    </div>
                    <strong>{label}</strong>
                    <small>
                      {diff.sign === "zero" ? "No change" : diff.text}
                    </small>
                  </div>
                ),
              )}
            </div>
            <div className="sample-legend">
              <span data-key="faded-swatch">
                Baseline {baseline.run.id.slice(0, 8)}
              </span>
              <span data-key="swatch">Other {compared.run.id.slice(0, 8)}</span>
            </div>
          </PanelBody>
        </Panel>
      )}
      <div
        className={panelClassName({ className: "sample-rows comparison-rows" })}
      >
        <table aria-label="Compared metrics">
          <thead>
            <tr>
              <th scope="col">Metric</th>
              <th scope="col">Baseline</th>
              <th scope="col">Other run</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            {metrics.map(({ name, left, right, delta }) => {
              const signed =
                compatible && delta && left && right
                  ? signedDifference(left, right)
                  : null;
              return (
                <tr key={name}>
                  <th scope="row">
                    {name}
                    <small className="sample-phone">
                      Baseline {percent(left ?? null)}
                    </small>
                  </th>
                  <td>{percent(left ?? null)}</td>
                  <td>
                    <strong>{percent(right ?? null)}</strong>
                    <small className="sample-phone">
                      {signed?.text ?? "—"}
                    </small>
                  </td>
                  <td>
                    {signed ? (
                      <span className={`experiment-delta-${signed.sign}`}>
                        {signed.text}
                      </span>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <MissingNatural baseline={a.natural} other={b.natural} />
      </div>
    </>
  );
}

export function CompareRuns({
  baseline,
  draft,
  review,
  onOpenGenerate,
  onInspectorStateChange,
  onInspectDifferences,
}: {
  baseline: SavedGenerationRun | null;
  draft?: StudioDraft<unknown> | undefined;
  review?: StageAction | undefined;
  onOpenGenerate?: (() => void) | undefined;
  onInspectorStateChange?: (state: CompareRunsInspectorState | null) => void;
  onInspectDifferences?: () => void;
}) {
  const phone = usePhoneLayout();
  const [changing, setChanging] = useState(false);
  const selection = useGenerationSelection();
  const { openInspector } = useStageInspector();
  const [otherId, setOtherId] = useState("");
  const [result, setResult] = useState<CompareRunsInspectorState | null>(null);
  const [busy, setBusy] = useState(false);
  const [issue, setIssue] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      const controller = request.current;
      if (!controller) return;
      request.current = null;
      controller.abort();
      setBusy(false);
    },
    [],
  );

  const choices =
    selection?.saved.filter(({ id }) => id !== baseline?.id) ?? [];
  const other = choices.find(({ id }) => id === otherId);
  const owner = selection?.owner;
  const match = result
    ? compatibility(
        result.baseline.identity,
        result.compared.identity,
        result.baseline.analysis,
        result.compared.analysis,
      )
    : null;
  const compare = useCallback(async () => {
    if (!owner || !baseline || !other || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setIssue("");
    setBusy(true);
    setResult(null);
    onInspectorStateChange?.(null);
    const { signal } = controller;
    try {
      const [left, right] = await Promise.all([
        readComparison(owner, baseline, signal),
        readComparison(owner, other, signal),
      ]);
      if (!signal.aborted) {
        const next = { baseline: left, compared: right };
        setResult(next);
        setChanging(false);
        onInspectorStateChange?.(next);
      }
    } catch (error) {
      if (!signal.aborted) setIssue(generationMessage(error));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }, [baseline, onInspectorStateChange, other, owner]);

  // What Compare is waiting for, shown beside it until it has both runs.
  const waiting =
    !draft || result || busy || (baseline && other)
      ? undefined
      : !baseline
        ? selection?.saved.length
          ? "Needs a baseline"
          : "Needs two saved results"
        : choices.length
          ? "Choose a saved result first"
          : "Needs a second saved result";
  const waitingId = useId();
  const describedBy = waiting ? waitingId : undefined;
  const actions = useMemo<StageActions>(
    () => ({
      primary:
        result && review
          ? review
          : {
              label: busy ? "Verifying runs…" : "Compare",
              disabled: busy || !baseline || !other,
              onClick: () => void compare(),
              ...(describedBy && { describedBy }),
            },
      ...(review && !result ? analyzeSecondaryAction(review, "review") : {}),
      running: busy,
    }),
    [baseline, busy, compare, describedBy, other, result, review],
  );
  useAnalyzeViewActions(draft, "Compare Runs", actions);
  const none = !baseline && !selection?.saved.length;
  const heading = none
    ? "No saved results yet"
    : !baseline
      ? "Choose a baseline first"
      : !choices.length
        ? "Nothing to compare yet"
        : "Choose a result to compare";
  const message = none
    ? "Run two searches in Generate, then come back to compare them."
    : !baseline
      ? "Select a saved result in Generate. It becomes the baseline here."
      : !choices.length
        ? "Run another search in Generate, then come back to compare the two."
        : "Studio verifies both runs, checks that their payouts can be compared, then shows where return moved and which settings differ.";

  return (
    <section
      className="experiment-stack compare-view"
      aria-label="Compare Runs"
    >
      {phone && result && !changing ? (
        <div
          className={panelClassName({
            className: "sample-setup comparison-setup comparison-summary",
          })}
        >
          <div className="sample-setup-summary">
            <span className="ui-label">Compared with</span>
            <strong>{result.compared.run.id.slice(0, 8)}</strong>
          </div>
          <Button
            type="button"
            variant="secondary"
            onClick={() => setChanging(true)}
          >
            Change
          </Button>
        </div>
      ) : (
        <form
          className={panelClassName({
            className: "sample-setup comparison-setup",
          })}
          onSubmit={(event) => {
            event.preventDefault();
            void compare();
          }}
        >
          <span className="ui-label">Compare</span>
          <strong>
            {baseline
              ? formatRunLabel(baseline, { disambiguate: false })
              : "No baseline"}
          </strong>
          <label htmlFor="analyze-other-run" className="ui-label">
            with
          </label>
          <SelectField
            id="analyze-other-run"
            aria-label="Other run"
            aria-describedby={describedBy}
            value={otherId}
            disabled={!baseline || !choices.length || busy}
            onChange={(event) => {
              setOtherId(event.currentTarget.value);
              setIssue("");
              setResult(null);
              onInspectorStateChange?.(null);
            }}
          >
            <option value="">Choose a saved result</option>
            {(() => {
              const choiceLabels = formatRunLabels(choices);
              return choices.map(({ id }) => (
                <option key={id} value={id}>
                  {choiceLabels.get(id) ?? id.slice(0, 8)}
                </option>
              ));
            })()}
          </SelectField>
          {result || !draft ? (
            <Button type="submit" variant="secondary" disabled={!other || busy}>
              {result ? "Compare again" : "Compare"}
            </Button>
          ) : (
            <span id={describedBy} className="ui-label">
              {waiting ??
                `${choices.length} other saved ${choices.length === 1 ? "result" : "results"}`}
            </span>
          )}
        </form>
      )}
      <ComparisonStatus
        match={match}
        onInspect={() => {
          onInspectDifferences?.();
          openInspector();
        }}
      />
      {busy && (
        <div
          className={panelClassName({ className: "sample-loading" })}
          role="status"
        >
          Verifying both runs…
          <Skeleton showIcon={false} rows={3} />
        </div>
      )}
      {issue && (
        <p
          className={panelClassName({ className: "sample-empty" })}
          role="alert"
        >
          {issue}
        </p>
      )}
      {!busy && !result && !issue && (
        <div className={panelClassName({ className: "sample-empty" })}>
          <h3 className="ui-heading">{heading}</h3>
          <p>{message}</p>
          {(!baseline || !choices.length) && onOpenGenerate && (
            <Button type="button" variant="primary" onClick={onOpenGenerate}>
              Open Generate
            </Button>
          )}
        </div>
      )}
      {result && match && (
        <Comparison
          baseline={result.baseline}
          compared={result.compared}
          match={match}
        />
      )}
    </section>
  );
}
