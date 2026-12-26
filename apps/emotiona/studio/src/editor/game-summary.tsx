import { Button } from "@slotbench/ui/button";
import { panelClassName } from "@slotbench/ui/panel";
import { resolveActiveTargets } from "../model/active-targets";
import { useStudioValue } from "../model/draft";
import { buildAllocationLedger } from "../model/lines-allocation";
import { activeLines, draftDimensions } from "../model/lines-draft";
import type { LinesDraft } from "../model/lines-draft";
import { gameView } from "../model/lines-game-view";
import { mixHitRate } from "../model/live-mix";
import { multiplier, percent } from "../model/live-mix-display";
import { effectiveModeId, resolveModeDraft } from "../model/mode-overrides";
import { payRowIssues } from "../model/paytable-model";
import type { EditorProps } from "../model/registry";
import { StatusRow } from "@slotbench/ui/status";
import { usePhoneLayout } from "../stage-kit/sticky-chrome";
import { selectGameView } from "./select-game-view";
import "../stage-kit/attention-row.css";
import "./game-summary.css";

const ruleLabels = {
  line: "Lines",
  ways: "Ways",
  scatter: "Scatter",
  count: "Symbol count",
  cluster: "Clusters",
  pattern: "Patterns",
} as const;

/** The grid size and the kind of rules that score it, such as "5×3 Lines". */
function gridLabel(game: LinesDraft) {
  const { reels, rows } = draftDimensions(game);
  const kinds = new Set(
    game.winRules?.rules.map(({ kind }) => kind) ?? (["line"] as const),
  );
  const [kind] = kinds;
  const rules = kinds.size === 1 && kind ? ruleLabels[kind] : "Mixed win rules";
  return `${reels}×${rows} ${rules}`;
}

function symbolCount({ symbols }: LinesDraft) {
  const enabled = symbols.filter((symbol) => symbol.enabled).length;
  return enabled === symbols.length
    ? String(symbols.length)
    : `${enabled} of ${symbols.length} on`;
}

function reelSummary({ source, strips }: LinesDraft) {
  if (source === "independent") return "Independent cells";
  const lengths = strips.map(({ length }) => length);
  return new Set(lengths).size === 1
    ? `${lengths.length} × ${lengths[0]} stops`
    : `${lengths.length} · ${lengths.join(", ")} stops`;
}

export function GameSummary({
  draft,
  stage,
  available,
  openStage,
  panel = false,
}: Pick<
  EditorProps<LinesDraft>,
  "draft" | "stage" | "available" | "openStage"
> & { readonly panel?: boolean }) {
  const { value } = useStudioValue(draft.revision);
  const storedMode = useStudioValue(draft.mode);
  const view = useStudioValue(gameView(draft));
  const pending = useStudioValue(draft.pending);
  const phone = usePhoneLayout();
  const { draft: game } = resolveModeDraft(
    value,
    effectiveModeId(value, storedMode),
  );
  const { mix, wager } = resolveActiveTargets(value);
  const issues = payRowIssues(game).size;
  const paysLines =
    !game.winRules || game.winRules.rules.some(({ kind }) => kind === "line");
  const features = [
    value.freeSpins && "Free Spins",
    value.holdSpin && "Hold & Spin",
    value.gridEffects && "Grid effects",
  ].filter(Boolean);

  const facts: [string, string][] = [
    ["Grid", gridLabel(game)],
    ["Symbols", symbolCount(game)],
    ["Reels", reelSummary(game)],
  ];
  if (paysLines)
    facts.push(["Paylines", `${activeLines(game.lines).length} enabled`]);
  facts.push(
    ["Features", features.join(", ") || "None"],
    ["Max win", multiplier(mix.cap)],
  );
  if (phone) {
    // Phones have no rail footer to carry the targets.
    const ledger = buildAllocationLedger(mix, wager);
    facts.unshift(
      ["Target RTP", percent(ledger.contribution)],
      ["Hit rate", percent(mixHitRate(ledger))],
    );
  }

  return (
    <section
      className={
        panel
          ? panelClassName({ className: "studio-game-summary is-panel" })
          : "studio-game-summary"
      }
      aria-label="Game summary"
    >
      <div>
        {!phone && <div className="ui-eyebrow">Nothing selected</div>}
        <h2 className="ui-heading">Game summary</h2>
      </div>
      <StatusRow
        className="studio-attention-row"
        status={issues ? "attention" : "passed"}
        statusLabel=""
        label={
          issues === 0
            ? "No paytable rows need attention"
            : issues === 1
              ? "1 paytable row needs attention"
              : `${issues} paytable rows need attention`
        }
        trailing={
          issues > 0 && (
            <Button
              type="button"
              variant="secondary"
              disabled={pending}
              onClick={() => {
                if (draft.pending.get()) return;
                selectGameView(draft, "Paytable");
                openStage("game");
              }}
            >
              Open Paytable
            </Button>
          )
        }
      />
      <dl>
        {facts.map(([label, text]) => (
          <div key={label}>
            <dt className="ui-label">{label}</dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      {!phone && (
        <p className="ui-label">
          {stage === "game" && (view === "Overview" || view === "Symbols")
            ? "Select a symbol to edit it here."
            : "Select a symbol, reel or payout to edit it here."}
        </p>
      )}
      {stage === "game" && available.includes("targets") && (
        <p className="studio-summary-next">Next step: Continue to Targets.</p>
      )}
    </section>
  );
}
