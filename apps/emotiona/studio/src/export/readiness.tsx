import { Button, buttonClassName } from "@slotbench/ui/button";
import {
  Panel,
  PanelBody,
  PanelHeader,
  panelClassName,
} from "@slotbench/ui/panel";
import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState, type ReactNode } from "react";
import { multiplier } from "../model/live-mix-display";
import { formatWagerModeBadge } from "../model/wager-modes";
import { maximumReturnLabels } from "../round-contract/maximum-return";
import { payoutRange } from "../runs/report";
import { StrokeIcon } from "../stage-kit/icons";
import { emitTourEvent, useTourHost } from "../stage-kit/signals";
import { StatusIcon, StatusRow, type StatusValue } from "@slotbench/ui/status";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { percentage, type Readiness } from "./client";
import type { ExportVerdict, RunChecks } from "./verdict";
import { useDismissable } from "../stage-kit/dismissal";

const statusLabels: Record<StatusValue, string> = {
  passed: "Passed",
  attention: "Needs attention",
  failed: "Failed",
  skipped: "Not run",
};

type Evidence = {
  label: string;
  result: string;
  status: StatusValue;
  children: ReactNode;
};

function Check({
  label,
  result,
  status,
  children,
  onOpen,
}: Evidence & {
  onOpen: ((opener: HTMLElement) => void) | undefined;
}) {
  return (
    <details
      className="studio-export-readiness-check"
      onToggle={(event) => {
        if (event.currentTarget.open)
          emitTourEvent({ type: "export:check-expand" });
      }}
    >
      <summary
        aria-haspopup={onOpen ? "dialog" : undefined}
        onClick={
          onOpen &&
          ((event) => {
            event.preventDefault();
            onOpen(event.currentTarget);
            emitTourEvent({ type: "export:check-expand" });
          })
        }
      >
        <StatusRow
          status={status}
          statusLabel={statusLabels[status]}
          label={label}
          value={result}
          trailing={
            <span className="studio-export-check-arrow" aria-hidden="true">
              ›
            </span>
          }
        />
      </summary>
      {!onOpen && (
        <div className="ui-well studio-export-check-evidence">{children}</div>
      )}
    </details>
  );
}

const diversityLabels = {
  distinctSeeds: "distinct seeds",
  grids: "grids",
  patterns: "patterns",
  experiences: "experiences",
} as const;
const diversityKeys = [
  "distinctSeeds",
  "grids",
  "patterns",
  "experiences",
] as const;

function exactShare(a: Readiness["assignedRtp"], b: Readiness["assignedRtp"]) {
  return (
    BigInt(a.numerator) * BigInt(b.denominator) ===
    BigInt(b.numerator) * BigInt(a.denominator)
  );
}

export function runChecks({ blocked }: Readiness): RunChecks {
  return blocked.verified === null
    ? "verified"
    : blocked.development === null
      ? "incomplete"
      : "invalid";
}

function VerdictFact({
  tone,
  title,
  detail,
  children,
}: {
  tone: StatusValue;
  title: string;
  detail: string;
  children?: ReactNode;
}) {
  return (
    <div className="studio-export-verdict-fact">
      <StatusIcon status={tone} />
      <p>
        <strong>{title}</strong>
        <span className="ui-label">{detail}</span>
      </p>
      {children}
    </div>
  );
}

export function MismatchFact({
  mismatch,
  onGenerate,
}: {
  mismatch: NonNullable<ExportVerdict["mismatch"]>;
  /** Absent when Go to Generate is already the main action. */
  onGenerate: (() => void) | undefined;
}) {
  return (
    <VerdictFact {...mismatch}>
      {mismatch.generate && onGenerate && (
        <Button type="button" variant="secondary" onClick={onGenerate}>
          Go to Generate
        </Button>
      )}
    </VerdictFact>
  );
}

export function ReadinessChecks({
  review,
  verdict,
  integrity,
  onInspectPackage,
  onReviewMissing,
  onGenerate,
}: {
  review: Readiness;
  verdict: ExportVerdict;
  integrity: "passed" | "skipped";
  onInspectPackage: () => void;
  onReviewMissing: () => void;
  onGenerate: (() => void) | undefined;
}) {
  const phone = usePhoneLayout();
  const tour = useTourHost();
  const [openCheck, setOpenCheck] = useState<string>();
  const checkShown = useDismissable(openCheck !== undefined, () =>
    setOpenCheck(undefined),
  );
  const lastOpener = useRef<HTMLElement | null>(null);
  const { blocked, shortfalls, rounds } = review;
  const checksState = runChecks(review);
  const developmentOnly = checksState === "incomplete";
  const stateSubtitle = `${
    checksState === "verified"
      ? "Mandatory checks passed."
      : developmentOnly
        ? shortfalls.length > 0
          ? "Development only. Distinct seeds fall short."
          : `Development only. ${blocked.verified ?? "Distinct seeds fall short."}`
        : (blocked.development ?? "Verification checks failed.")
  }${verdict.matches ? " Matches your draft." : ""}`;
  const rtp = percentage(review.assignedRtp);
  const hitRate = percentage(review.assignedHitRate);
  const matchingOdds =
    exactShare(review.assignedRtp, review.plannedRtp) &&
    exactShare(review.assignedHitRate, review.plannedHitRate);
  const cap = BigInt(review.cap);
  const maximum = review.maximum === null ? null : BigInt(review.maximum);
  const naturalLimit = review.maximumReturnPolicy?.kind === "natural-limit";
  const capLabel = review.maximumReturnPolicy
    ? maximumReturnLabels[review.maximumReturnPolicy.kind]
    : "Configured cap";
  const roundsCount = rounds.length.toLocaleString();
  const checks: Evidence[] = [
    {
      label: "Exact payout mix",
      result: review.coverageComplete
        ? "100% of planned payouts covered"
        : `${review.missingPayouts.length} uncovered ${review.missingPayouts.length === 1 ? "payout" : "payouts"}`,
      status: review.coverageComplete ? "passed" : "failed",
      children: (
        <>
          <p>
            {percentage(review.retainedMass)} of required probability is
            represented. Every positive payout allocation needs a retained
            round.
          </p>
          {!!review.missingPayouts.length && (
            <p>
              Uncovered payouts:{" "}
              {review.missingPayouts
                .map((payout) => multiplier(BigInt(payout)))
                .join(", ")}
              .
            </p>
          )}
        </>
      ),
    },
    {
      label: "RTP and hit rate",
      result: `${rtp} · ${hitRate}`,
      status: !review.coverageComplete
        ? "skipped"
        : matchingOdds
          ? "passed"
          : "attention",
      children: (
        <>
          <table className="studio-export-check-odds">
            <thead>
              <tr>
                <th scope="col">Evidence</th>
                <th scope="col">Planned</th>
                <th scope="col">Pool</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Weighted RTP</th>
                <td>{percentage(review.plannedRtp)}</td>
                <td>{rtp}</td>
              </tr>
              <tr>
                <th scope="row">Hit rate</th>
                <td>{percentage(review.plannedHitRate)}</td>
                <td>{hitRate}</td>
              </tr>
            </tbody>
          </table>
          {!review.coverageComplete && (
            <p>These weighted results cover only the retained outcomes.</p>
          )}
        </>
      ),
    },
    {
      label: "Mandatory diversity",
      result: shortfalls.length
        ? `${shortfalls.length} ${shortfalls.length === 1 ? "shortfall" : "shortfalls"}`
        : "All minima met",
      status:
        shortfalls.length === 0
          ? "passed"
          : developmentOnly
            ? "attention"
            : "failed",
      children: shortfalls.length ? (
        <ul>
          {shortfalls.map(({ scope, lower, upper, actual, required }) => (
            <li key={`${scope}-${lower}-${upper}`}>
              {payoutRange(BigInt(lower), BigInt(upper))} ({scope}) ·{" "}
              {diversityKeys
                .filter((key) => actual[key] < required[key])
                .map(
                  (key) =>
                    `${actual[key]} of ${required[key]} required ${diversityLabels[key]}`,
                )
                .join(", ")}
            </li>
          ))}
        </ul>
      ) : (
        <p>All required seed, grid, pattern and experience minima are met.</p>
      ),
    },
    {
      label: "Deterministic replay",
      result: `${roundsCount} of ${roundsCount} rounds reproduced`,
      status: rounds.length ? "passed" : "skipped",
      children: (
        <p>
          The server replayed the frozen run and matched the retained result.
        </p>
      ),
    },
    {
      label: "Maximum return",
      result:
        maximum === null
          ? "No retained rounds"
          : `${multiplier(maximum)} retained · ${multiplier(cap)} ${naturalLimit ? "threshold" : "cap"}`,
      status:
        maximum === null
          ? "skipped"
          : naturalLimit || maximum <= cap
            ? "passed"
            : "failed",
      children: (
        <p>
          {capLabel} · {multiplier(cap)}.
          {naturalLimit &&
            " Awards follow the natural rules and may exceed this threshold."}
        </p>
      ),
    },
  ];
  const archiveCheck: Evidence = {
    label: "Package integrity",
    result:
      blocked.development !== null
        ? "Blocked"
        : integrity === "passed"
          ? "Archive reopened"
          : "Checked on download",
    status: integrity,
    children: (
      <p>
        {blocked.development ??
          "The server writes and reopens the archive before releasing it."}
      </p>
    ),
  };
  const selected = [...checks, archiveCheck].find(
    ({ label }) => label === openCheck,
  );
  const checkRow = (check: Evidence) => (
    <Check
      key={check.label}
      {...check}
      onOpen={
        phone && !tour?.active
          ? (opener) => {
              lastOpener.current = opener;
              setOpenCheck(check.label);
            }
          : undefined
      }
    />
  );

  return (
    <>
      <div
        className={panelClassName({ className: "studio-export-verdict-card" })}
        role="region"
        aria-label="Readiness verdict"
        data-tour="export-readiness-card"
      >
        <section className="studio-export-verdict">
          <div className="studio-export-verdict-state">
            <StatusIcon
              status={verdict.mark}
              className="studio-export-verdict-mark"
            />
            <div>
              <h2 className="ui-title">{verdict.heading}</h2>
              <p className="ui-label">{stateSubtitle}</p>
              {review.wagerMode && (
                <p className="ui-label">
                  {formatWagerModeBadge(review.wagerMode)}
                </p>
              )}
            </div>
          </div>
          <dl className="studio-export-readiness-figures">
            <div>
              <dt className="ui-label">Weighted RTP</dt>
              <dd>{rtp}</dd>
            </div>
            <div>
              <dt className="ui-label">Hit rate</dt>
              <dd>{hitRate}</dd>
            </div>
            <div>
              <dt className="ui-label">Rounds</dt>
              <dd>{roundsCount}</dd>
            </div>
          </dl>
        </section>
        <div role="status">
          {verdict.mismatch && (
            <MismatchFact mismatch={verdict.mismatch} onGenerate={onGenerate} />
          )}
          {verdict.save && <VerdictFact {...verdict.save} />}
        </div>
      </div>
      <Panel className="studio-export-readiness-panel">
        <PanelHeader>
          <h2 className="ui-heading">Checks</h2>
          <p className="ui-label">
            Run against this run’s frozen plan. Open a check to see its
            evidence.
          </p>
        </PanelHeader>
        <PanelBody data-tour="export-checks">
          {checks.map(checkRow)}
          {checkRow(archiveCheck)}
        </PanelBody>
      </Panel>
      <div className="studio-export-readiness-links">
        <Button type="button" variant="secondary" onClick={onInspectPackage}>
          Inspect package
          <StrokeIcon size={15}>
            <path d="M4 12h16m-7-7 7 7-7 7" />
          </StrokeIcon>
        </Button>
        {developmentOnly && (
          <Button type="button" onClick={onReviewMissing}>
            Review missing seeds →
          </Button>
        )}
        {blocked.development !== null && (
          <span>Both package types are blocked.</span>
        )}
      </div>
      {selected && checkShown && (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open) setOpenCheck(undefined);
          }}
        >
          <Dialog.Portal>
            <Dialog.Overlay className="studio-preview-sheet-scrim" />
            <Dialog.Content
              className="studio-preview studio-preview-sheet studio-export-evidence-sheet"
              aria-describedby={undefined}
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                lastOpener.current?.focus();
              }}
            >
              <div className="studio-preview-sheet-grab" aria-hidden="true" />
              <Dialog.Title className="ui-heading">
                {selected.label}
              </Dialog.Title>
              <div className="ui-well studio-export-check-evidence">
                {selected.children}
              </div>
              <Dialog.Close
                className={buttonClassName({ variant: "secondary" })}
              >
                Done
              </Dialog.Close>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>
      )}
    </>
  );
}
