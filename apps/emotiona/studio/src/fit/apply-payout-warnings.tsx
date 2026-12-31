import { resolveActiveTargets } from "../model/active-targets";
import { buildAllocationLedger } from "../model/lines-allocation";
import { linesAuthoringJson, type LinesDraft } from "../model/lines-draft";
import { multiplier } from "../model/live-mix-display";
import { enabledWagerModes } from "../model/wager-modes";
import {
  checkExactPayoutEvidence,
  feasibilityPlan,
} from "../runs/feasibility-client";
import { ConfirmDialog } from "../stage-kit/draft-confirm-dialog";

const previewSeedBudget = 512;

export async function applyPayoutWarnings(
  candidate: LinesDraft,
  cancel?: AbortSignal,
) {
  const modes = [undefined, ...enabledWagerModes(candidate)];
  const limit = AbortSignal.timeout(5000);
  const signal = cancel ? AbortSignal.any([cancel, limit]) : limit;
  const warnings: string[] = [];
  for (const mode of modes) {
    if (signal.aborted) break;
    try {
      const id = mode?.id ?? "base";
      const active = resolveActiveTargets({
        ...candidate,
        activeWagerModeId: id,
      });
      if (active.capWarning !== undefined) continue;
      const ledger = buildAllocationLedger(active.mix, active.wager);
      const floors = new Map<bigint, number>();
      if (ledger.zero.probability.numerator > 0n)
        floors.set(0n, Math.max(1, ledger.zero.minima.distinctSeeds ?? 0));
      for (const range of ledger.ranges) {
        const planned = range.exacts.filter(
          ({ probability }) => probability.numerator > 0n,
        );
        const wholeRangeFloor =
          planned.length === 1 && range.remainder.probability.numerator === 0n
            ? (range.minima.distinctSeeds ?? 0)
            : 0;
        for (const { payout, minima } of planned) {
          floors.set(
            payout,
            Math.max(1, minima.distinctSeeds ?? 0, wholeRangeFloor),
          );
        }
      }
      if (floors.size === 0) continue;
      const evidence = await checkExactPayoutEvidence(
        linesAuthoringJson(candidate, id),
        feasibilityPlan(ledger),
        signal,
      );
      for (const item of evidence) {
        const floor = floors.get(item.amount);
        if (floor === undefined) continue;
        const payout =
          item.amount === 0n ? "No win (0×)" : multiplier(item.amount);
        const label = `${mode?.label ?? "Base"} · ${payout}`;
        if (item.method === "impossible") {
          warnings.push(`${label} is impossible with this game.`);
        } else if (item.method === "stationary") {
          if (
            item.probability.numerator * BigInt(previewSeedBudget) <
            BigInt(floor) * item.probability.denominator
          ) {
            warnings.push(
              `${label} may be too rare to meet its seed floor of ${floor.toLocaleString()} in ${previewSeedBudget} attempts (stationary chance ${item.probability.numerator.toString()}/${item.probability.denominator.toString()}).`,
            );
          }
        } else if (item.hits * previewSeedBudget < floor * item.trials) {
          if (item.method === "sampled" && item.hits === 0) {
            warnings.push(
              `${label} was not observed in ${item.trials.toLocaleString()} sampled rounds. The seed floor is ${floor.toLocaleString()}.`,
            );
          } else {
            const rate =
              item.method === "sampled"
                ? `${item.hits.toLocaleString()} hits in ${item.trials.toLocaleString()} sampled rounds`
                : `${item.hits.toLocaleString()} of ${item.trials.toLocaleString()} possible outcomes`;
            warnings.push(
              `${label} may be too rare to meet its seed floor of ${floor.toLocaleString()} in ${previewSeedBudget} attempts (${rate}).`,
            );
          }
        }
      }
    } catch {
      // Candidate edits remain available when advisory evidence is unavailable.
    }
  }
  return warnings;
}

export function ApplyPayoutWarningDialog({
  warnings,
  applying,
  onConfirm,
  onCancel,
}: {
  warnings: readonly string[];
  applying: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <ConfirmDialog
      open={warnings.length > 0}
      title="Planned payouts at risk"
      description={
        <>
          The proposed game may leave Generate short of seeds for these exact
          payouts.
          <span role="list" className="block list-disc pl-5">
            {warnings.map((warning, index) => (
              <span role="listitem" className="list-item" key={index}>
                {warning}
              </span>
            ))}
          </span>
        </>
      }
      confirmLabel="Apply anyway"
      confirmTone="primary"
      pending={applying}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}
