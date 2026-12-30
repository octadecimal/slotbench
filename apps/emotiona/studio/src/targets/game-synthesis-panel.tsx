import { Button } from "@slotbench/ui/button";
import { useId, useMemo, useState } from "react";
import { useStudioValue } from "../model/draft";
import { resolveActiveTargets } from "../model/active-targets";
import type { StudioDraft } from "../model/draft";
import { fitSession } from "../fit/fit-session";
import {
  ApplyPayoutWarningDialog,
  applyPayoutWarnings,
} from "../fit/apply-payout-warnings";
import type { LinesDraft } from "../model/lines-draft";
import type { PlaytestLaunchOptions, Stage } from "../model/registry";
import { synthesizeMatchingGame } from "./game-synthesizer";
import type { SynthesisProposal } from "./game-synthesizer";
import { prepareTargetOptimization } from "./tools-state";

function formatPercent(value: number | null): string {
  return value === null ? "—" : `${(value * 100).toFixed(2)}%`;
}

function formatSigma(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(2)}×`;
}

export function GameSynthesisPanel({
  draft,
  pending,
  available,
  openStage,
  openPlaytest,
  startWithProposal = false,
}: {
  draft: StudioDraft<LinesDraft>;
  pending: boolean;
  available: readonly Stage[];
  openStage: (stage: Stage) => void;
  openPlaytest?: ((options?: PlaytestLaunchOptions) => void) | undefined;
  startWithProposal?: boolean;
}) {
  const revision = useStudioValue(draft.revision);
  const hasAlternateWager =
    resolveActiveTargets(revision.value).active !== undefined;
  const history = useStudioValue(draft.history);
  const headingId = useId();

  const session = useMemo(() => fitSession(draft), [draft]);
  const fitState = useStudioValue(session.state);
  const geneticState = useStudioValue(session.geneticState);
  const fitApplying = useStudioValue(session.applying);
  const optimizeBusy =
    fitApplying ||
    fitState.kind === "running" ||
    geneticState.kind === "running";

  const [prevRevision, setPrevRevision] = useState(revision);
  const [activeProposal, setActiveProposal] =
    useState<SynthesisProposal | null>(() =>
      startWithProposal ? synthesizeMatchingGame(revision.value) : null,
    );
  const [appliedRevision, setAppliedRevision] = useState<
    typeof revision | null
  >(null);
  const [checkingPayouts, setCheckingPayouts] = useState(false);
  const [payoutWarnings, setPayoutWarnings] = useState<readonly string[]>([]);

  if (prevRevision !== revision) {
    setPrevRevision(revision);
    setActiveProposal(null);
    setPayoutWarnings([]);
    if (appliedRevision !== revision) {
      setAppliedRevision(null);
    }
  }

  const showAppliedBanner =
    appliedRevision !== null && appliedRevision === revision;
  const canUndo = history.position > 0;
  const canOptimize = available.includes("optimize");

  function handleSynthesize() {
    if (pending || checkingPayouts) return;
    const proposal = synthesizeMatchingGame(revision.value);
    setAppliedRevision(null);
    setActiveProposal(proposal);
  }

  function commitProposal(candidate: LinesDraft) {
    draft.edit("Synthesize matching game", () => candidate);
    setActiveProposal(null);
    setPayoutWarnings([]);
    setAppliedRevision(draft.revision.get());
  }

  async function handleApply() {
    if (pending || checkingPayouts || !activeProposal?.changed) return;
    const { candidate } = activeProposal;
    setCheckingPayouts(true);
    try {
      const warnings = await applyPayoutWarnings(candidate);
      if (draft.revision.get() !== revision || draft.pending.get()) return;
      if (warnings.length) setPayoutWarnings(warnings);
      else commitProposal(candidate);
    } finally {
      setCheckingPayouts(false);
    }
  }

  function handleDismiss() {
    setPayoutWarnings([]);
    setActiveProposal(null);
  }

  function handleOptimizeToTarget() {
    if (pending || !canOptimize) return;
    prepareTargetOptimization(draft);
    openStage("optimize");
  }

  function handlePlaytestGame() {
    if (pending || !openPlaytest) return;
    openPlaytest({ fromStage: "targets", source: "natural-draft" });
  }

  const paytableCount = activeProposal?.paytableDiffs.length ?? 0;
  const reelCount = activeProposal?.reelDiffs.length ?? 0;

  return (
    <section
      className="studio-preview-card studio-synth-card"
      aria-labelledby={headingId}
    >
      <ApplyPayoutWarningDialog
        warnings={payoutWarnings}
        applying={checkingPayouts}
        onConfirm={() => {
          if (
            activeProposal &&
            draft.revision.get() === revision &&
            !draft.pending.get()
          )
            commitProposal(activeProposal.candidate);
        }}
        onCancel={() => setPayoutWarnings([])}
      />
      <div className="studio-synth-head">
        <div>
          <h2 id={headingId}>Math-first game synthesis</h2>
          <p className="studio-synth-subtitle">
            {hasAlternateWager
              ? "Preview a calibrated paytable and reel configuration for the Base (1×) game before applying."
              : "Preview a calibrated paytable and reel configuration for this target mix before applying."}
          </p>
        </div>
        <div className="studio-preview-actions studio-synth-actions">
          {(!startWithProposal || (!activeProposal && !showAppliedBanner)) && (
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={pending || checkingPayouts}
              onClick={handleSynthesize}
            >
              Synthesize matching game
            </Button>
          )}
          {canOptimize && (
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={pending || checkingPayouts}
              onClick={handleOptimizeToTarget}
            >
              Optimize to target
            </Button>
          )}
          {openPlaytest && (
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={pending || checkingPayouts}
              onClick={handlePlaytestGame}
            >
              Playtest game
            </Button>
          )}
        </div>
      </div>

      {pending && (
        <p className="studio-synth-hint">
          Resolve or restore pending inspector edits before synthesizing or
          switching stages.
        </p>
      )}

      {optimizeBusy && canOptimize && (
        <p className="studio-synth-hint">
          An Optimize job is already active. Optimize to target opens the active
          run without overwriting its settings.
        </p>
      )}

      {showAppliedBanner && (
        <div className="studio-mix-feedback studio-synth-applied" role="status">
          <span>Synthesized game applied in one undoable step.</span>
          {canUndo && (
            <Button
              type="button"
              variant="secondary"
              wrap
              aria-label="Undo synthesized game"
              disabled={pending}
              onClick={() => {
                setAppliedRevision(null);
                draft.undo();
              }}
            >
              <span aria-hidden="true">↶ </span>Undo
            </Button>
          )}
        </div>
      )}

      {activeProposal && (
        <div className="studio-synth-preview" aria-label="Synthesis preview">
          <div className="studio-synth-preview-head">
            <h3>Synthesis preview</h3>
            <span className="studio-synth-estimate-tag">
              {activeProposal.estimateKind === "base-lines-estimate"
                ? "Base-lines estimate"
                : activeProposal.afterMetrics.evaluationMode === "exact"
                  ? `Exact base-lines (${activeProposal.afterMetrics.sampleCount.toLocaleString()} states)`
                  : `Base-lines (${activeProposal.afterMetrics.sampleCount.toLocaleString()} spins)`}
            </span>
          </div>

          {hasAlternateWager && (
            <p className="studio-synth-disclosure">
              Calibrates against the Base (1×) game and its base target mix;
              active Buy Bonus or Ante Bet targets are not synthesized.
            </p>
          )}
          {activeProposal.estimateKind === "base-lines-estimate" && (
            <p className="studio-synth-disclosure">
              Base-lines estimate only: single-spin base-line math does not
              model multi-spin features or non-classic rules. Use Optimize to
              target for full composed evaluation.
            </p>
          )}

          <div className="studio-synth-table-wrap">
            <table
              className="studio-synth-table"
              aria-label="Synthesis metrics comparison"
            >
              <thead>
                <tr>
                  <th scope="col">Metric</th>
                  <th scope="col">Before</th>
                  <th scope="col">After</th>
                  <th scope="col">Target</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th scope="row">Natural RTP</th>
                  <td>{formatPercent(activeProposal.beforeMetrics.rtp)}</td>
                  <td>{formatPercent(activeProposal.afterMetrics.rtp)}</td>
                  <td>{formatPercent(activeProposal.targetMetrics.rtp)}</td>
                </tr>
                <tr>
                  <th scope="row">Hit rate</th>
                  <td>{formatPercent(activeProposal.beforeMetrics.hitRate)}</td>
                  <td>{formatPercent(activeProposal.afterMetrics.hitRate)}</td>
                  <td>{formatPercent(activeProposal.targetMetrics.hitRate)}</td>
                </tr>
                <tr>
                  <th scope="row">Volatility σ</th>
                  <td>{formatSigma(activeProposal.beforeMetrics.sigma)}</td>
                  <td>{formatSigma(activeProposal.afterMetrics.sigma)}</td>
                  <td>{formatSigma(activeProposal.targetMetrics.sigma)}</td>
                </tr>
              </tbody>
            </table>
          </div>

          {activeProposal.warnings.length > 0 && (
            <div className="studio-mix-feedback bad studio-synth-warnings">
              <ul>
                {activeProposal.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            </div>
          )}

          {activeProposal.preservedConstraints.length > 0 && (
            <div className="studio-synth-constraints">
              <span className="studio-synth-section-label">
                Preserved constraints
              </span>
              <ul>
                {activeProposal.preservedConstraints.map((constraint) => (
                  <li key={constraint}>{constraint}</li>
                ))}
              </ul>
            </div>
          )}

          <details className="studio-synth-details">
            <summary>
              Parameter changes ({paytableCount} paytable · {reelCount}{" "}
              {activeProposal.reelDiffs[0]?.kind === "independent"
                ? "weights"
                : "reels"}
              )
            </summary>
            {!activeProposal.changed ? (
              <p className="studio-synth-empty">
                No parameter changes proposed for the current constraints.
              </p>
            ) : (
              <div className="studio-synth-diffs">
                {activeProposal.paytableDiffs.length > 0 && (
                  <div>
                    <span className="studio-synth-section-label">Paytable</span>
                    <ul>
                      {activeProposal.paytableDiffs.map((diff) => (
                        <li key={`${diff.symbolId}:${diff.count}`}>
                          <span>
                            {diff.symbolName} ×{diff.count}
                          </span>
                          <strong>
                            {diff.before}× → {diff.after}×
                          </strong>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {activeProposal.reelDiffs.length > 0 && (
                  <div>
                    <span className="studio-synth-section-label">
                      {activeProposal.reelDiffs[0]?.kind === "independent"
                        ? "Cell weights"
                        : "Reel strips"}
                    </span>
                    <ul>
                      {activeProposal.reelDiffs.map((diff) =>
                        diff.kind === "independent" ? (
                          <li key={diff.symbolId}>
                            <span>{diff.symbolName}</span>
                            <strong>
                              {diff.before} → {diff.after}
                            </strong>
                          </li>
                        ) : (
                          <li key={diff.reel}>
                            <span>
                              Reel {diff.reel + 1} ({diff.changedStops}/
                              {diff.length} stops)
                            </span>
                            <strong>
                              {diff.symbolCounts.length > 0
                                ? diff.symbolCounts
                                    .map(
                                      (sc) =>
                                        `${sc.symbolName} ${sc.before}→${sc.after}`,
                                    )
                                    .join(", ")
                                : "Order updated"}
                            </strong>
                          </li>
                        ),
                      )}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </details>

          <div className="studio-preview-actions studio-synth-preview-actions">
            <Button
              type="button"
              variant="primary"
              wrap
              disabled={pending || checkingPayouts || !activeProposal.changed}
              onClick={() => void handleApply()}
            >
              {checkingPayouts ? "Checking payouts…" : "Apply synthesized game"}
            </Button>
            <Button
              type="button"
              variant="secondary"
              wrap
              disabled={checkingPayouts}
              onClick={handleDismiss}
            >
              Dismiss preview
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
