import { dotClassName } from "@slotbench/ui/chip";
import { Button } from "@slotbench/ui/button";
import { useId } from "react";
import type { StudioDraft } from "../model/draft";
import type { LinesDraft } from "../model/lines-draft";
import type { FeasibilityReport } from "../runs/feasibility-client";
import { ChevronDownIcon } from "../stage-kit/icons";
import {
  statusClassName,
  StatusIcon,
  type StatusValue,
} from "@slotbench/ui/status";
import {
  runFeasibilityCheck,
  setFeasibilityDetails,
  useFeasibility,
} from "./feasibility-state";

function Row({
  status,
  name,
  value,
  notes = [],
}: {
  status: StatusValue;
  name: string;
  value: string;
  notes?: readonly string[];
}) {
  return (
    <div className="studio-feasibility-row">
      <StatusIcon status={status} />
      <div>
        <b>{name}</b>
        <span>{value}</span>
      </div>
      {notes.length > 0 && (
        <ul>
          {notes.map((note, index) => (
            <li key={index}>{note}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Details({
  report,
  independent,
  payoutOnly,
}: {
  report: FeasibilityReport;
  independent: boolean;
  payoutOnly: boolean;
}) {
  const enumerated =
    report.method === "enumerated" || report.method === "round-counter";
  const isRoundCounter = report.method === "round-counter";
  const conflicts = report.blockers.filter((entry) => !entry.needsEvidence);
  const gaps = report.coverage.map((gap) => gap.text);
  const exhausted = report.coverage.some((gap) => gap.status === "exhausted");
  const rcSummary = report.roundCounter
    ? (() => {
        const { stationaryRtp, stationaryHitRate, period, totalCombinations } =
          report.roundCounter;
        const rtpPct = (
          (Number(stationaryRtp.numerator) /
            Number(stationaryRtp.denominator)) *
          100
        ).toFixed(2);
        const hitPct = (
          (Number(stationaryHitRate.numerator) /
            Number(stationaryHitRate.denominator)) *
          100
        ).toFixed(2);
        return `Exact stationary RTP ${rtpPct}% · Hit rate ${hitPct}% · Period ${period} · ${totalCombinations.toLocaleString()} stops (feasibility only; payout reweighting and independent-spin variance disabled).`;
      })()
    : null;
  return (
    <>
      <Row
        status={enumerated ? "passed" : "skipped"}
        name="Payout support"
        value={
          isRoundCounter
            ? (rcSummary ??
              "Checked exact stationary Markov support across all counter states.")
            : !enumerated
              ? "Used payout bounds. Some returns still need discovery."
              : independent
                ? "Checked weighted cell combinations."
                : "Checked all reel-stop combinations."
        }
      />
      {conflicts.length ? (
        <Row
          status="failed"
          name="Allocation"
          value={`${conflicts.length} ${conflicts.length === 1 ? "conflict" : "conflicts"}`}
          notes={conflicts.map((entry) => entry.text)}
        />
      ) : report.frozen ? (
        <Row
          status="passed"
          name="Allocation"
          value={
            payoutOnly
              ? "Exact payout allocation ready for payout-only discovery."
              : "Exact allocation ready for discovery."
          }
        />
      ) : (
        <Row
          status="skipped"
          name="Allocation"
          value="Some ranges have no proven payouts yet."
          notes={report.blockers.map((entry) => entry.text)}
        />
      )}
      {report.blockers.length ? (
        <Row
          status="skipped"
          name="Seed coverage"
          value="Not checked. The allocation has to pass first."
        />
      ) : gaps.length ? (
        <Row
          status={exhausted ? "attention" : "skipped"}
          name="Seed coverage"
          value={
            exhausted
              ? "A search ended before it found these seeds."
              : "Not searched yet. Generate looks for these seeds, and Export waits for them."
          }
          notes={gaps}
        />
      ) : (
        <Row
          status="passed"
          name="Seed coverage"
          value="No seeds are missing."
        />
      )}
      {!conflicts.length && (
        <p className="ui-label studio-feasibility-caveat">
          A feasible plan can still run out of seeds or fail verification.
        </p>
      )}
    </>
  );
}

export function LinesFeasibility({
  draft,
}: {
  draft: StudioDraft<LinesDraft>;
}) {
  const heading = useId();
  const more = useId();
  const status = useFeasibility(draft);
  const { payoutOnly, open, icon } = status;
  const checking = status.state === "checking";
  const report = "report" in status ? status.report : undefined;
  return (
    <section
      aria-labelledby={heading}
      className="studio-preview-card studio-mix-feasibility"
    >
      <div className="studio-feasibility-head">
        <h2 className="ui-heading" id={heading}>
          {payoutOnly ? "Payout feasibility" : "Feasibility"}
        </h2>
        <div className="studio-feasibility-say">
          {icon === "checking" ? (
            <span className={statusClassName()} data-status="checking">
              <span className={dotClassName(true)} />
            </span>
          ) : (
            <StatusIcon status={icon} />
          )}
          <span role="status">{status.sentence}</span>
        </div>
        {report && (
          <Button
            type="button"
            className="studio-feasibility-toggle"
            aria-expanded={open}
            aria-controls={more}
            onClick={() => setFeasibilityDetails(draft, !open)}
          >
            Details <ChevronDownIcon />
          </Button>
        )}
        <Button
          type="button"
          variant="secondary"
          className="studio-feasibility-check"
          aria-disabled={checking}
          onClick={() => runFeasibilityCheck(draft)}
        >
          {payoutOnly ? "Check payout feasibility" : "Check feasibility"}
        </Button>
      </div>
      {payoutOnly && (
        <p className="ui-label studio-feasibility-scope">
          This check covers payout support and coverage. Check applied
          composition and patterns under Feature contributions → Round check.
        </p>
      )}
      {report && (
        <div id={more} className="studio-feasibility-more" hidden={!open}>
          <Details
            report={report}
            independent={status.independent}
            payoutOnly={payoutOnly}
          />
        </div>
      )}
    </section>
  );
}
