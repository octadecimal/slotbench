import {
  conversionSpins,
  conversionStageSpins,
  conversionTriggerMarkers,
} from "../../round-contract/composed";
import { formatAmount } from "../../round-player/frame";
import { pluralizeSymbol } from "../../model/symbol-label";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  LinesDraft,
  LinesSymbol,
} from "../../model/lines-draft";
import {
  featureIndependentWeights,
  resolveModeDraft,
} from "../../model/mode-overrides";
import { SymbolGlyph } from "../../stage-kit/symbol-glyph";
import {
  flowConnectorPath,
  partLabels,
  ruleSequence,
  holdSpinRuleSequence,
  orderedSiblingKinds,
  summarizeGridEffects,
  holdSpinRuleDescription,
  ruleDescription,
} from "./presets";
import type { FeaturePart } from "./presets";

export function FeatureFlow({
  value,
  config,
  baseSymbol,
  triggerSymbol,
  selected,
  onSelect,
}: {
  value: LinesDraft;
  config: DraftFreeSpinsConfig;
  baseSymbol: LinesSymbol | undefined;
  triggerSymbol: LinesSymbol | undefined;
  selected: FeaturePart;
  onSelect: (part: FeaturePart) => void;
}) {
  const triggerName = triggerSymbol?.name ?? config.symbolId;
  const { conversion } = config;
  const entryThreshold = conversion
    ? conversionTriggerMarkers
    : config.entryThreshold;
  const initialSpins = conversion ? conversionSpins : config.initialSpins;
  const triggerPlural = pluralizeSymbol(triggerName, entryThreshold);
  const initialSpinWord = initialSpins === 1 ? "spin" : "spins";
  const destinationName = value.symbols.find(
    ({ id }) => id === conversion?.destination,
  )?.name;
  const stepOn = config.stepOn ?? "spin";
  const boostLabel = conversion
    ? `Converts to ${destinationName ?? conversion.destination}`
    : config.multiplierIncrement > 0
      ? stepOn === "cascade"
        ? `${config.initialMultiplier}× · +${config.multiplierIncrement}×/cascade`
        : config.initialMultiplier > 1
          ? `${config.initialMultiplier}× · +${config.multiplierIncrement}×/spin`
          : `Spin \u00a0 +${config.multiplierIncrement}× next spin`
      : config.initialMultiplier > 1
        ? `Fixed ${config.initialMultiplier}×`
        : "Multiplier off";
  const fsResolved = resolveModeDraft(value, config.modeId);
  const baseSubtitle = value.gridEffects
    ? summarizeGridEffects(value.gridEffects)
    : "One paid spin";
  const featureSubtitle = fsResolved.draft.gridEffects
    ? summarizeGridEffects(fsResolved.draft.gridEffects)
    : featureIndependentWeights(value, config.modeId)
      ? "Feature cell weights"
      : value.modeOverrides?.[config.modeId]?.reels
        ? "Feature reel strips"
        : "Shared reels & paytable";

  return (
    <>
      <div
        className="studio-feature-flow"
        role="group"
        aria-label="Feature flow"
        data-tour="features-flow"
      >
        <svg
          viewBox="0 0 400 383"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d={flowConnectorPath}
            fill="none"
            stroke="var(--color-line-strong)"
            strokeWidth="2"
          />
          <path
            d={flowConnectorPath}
            fill="none"
            stroke="var(--color-bucket-1)"
            className="studio-feature-tracepath"
            strokeWidth="1.6"
          />
          <path
            d="M195 147l5 6 5-6M195 322l5 6 5-6"
            stroke="var(--color-bucket-1)"
            strokeWidth="2"
            fill="none"
          />
        </svg>
        <button
          type="button"
          data-node="base"
          className="studio-feature-node is-base"
          aria-pressed={selected === "base"}
          onClick={() => onSelect("base")}
        >
          {baseSymbol && (
            <span className="studio-feature-badge">
              <SymbolGlyph symbol={baseSymbol} />
            </span>
          )}
          <span>
            <b>Base game</b>
            <small>{baseSubtitle}</small>
          </span>
        </button>
        <button
          type="button"
          data-node="entry"
          className="studio-feature-token is-trigger"
          aria-pressed={selected === "entry"}
          onClick={() => onSelect("entry")}
        >
          <span className="studio-preview-sr-only">Entry trigger: </span>
          <span aria-hidden="true">★ &nbsp; </span>
          {entryThreshold}+ {triggerPlural} &nbsp; → &nbsp; {initialSpins}{" "}
          {initialSpinWord}
        </button>
        <button
          type="button"
          data-node="feature"
          className="studio-feature-node is-free"
          aria-pressed={selected === "feature"}
          onClick={() => onSelect("feature")}
        >
          {triggerSymbol && (
            <span className="studio-feature-badge">
              <SymbolGlyph symbol={triggerSymbol} />
            </span>
          )}
          <span>
            <b>Free Spins</b>
            <small>{featureSubtitle}</small>
          </span>
        </button>
        <button
          type="button"
          data-node="credit"
          className="studio-feature-token is-boost"
          aria-pressed={selected === "credit"}
          onClick={() => onSelect("credit")}
        >
          <span className="studio-preview-sr-only">Win multiplier: </span>
          {boostLabel}
        </button>
        <button
          type="button"
          data-node="retrigger"
          className="studio-feature-token is-repeat"
          aria-pressed={selected === "retrigger"}
          onClick={() => onSelect("retrigger")}
        >
          <span aria-hidden="true">↻ &nbsp; </span>
          {conversion
            ? `+${conversionStageSpins} spins each stage`
            : `Retrigger +${config.retriggerSpins}`}
        </button>
        <span className="studio-feature-exit">No spins left</span>
        <button
          type="button"
          data-node="exit"
          className="studio-feature-node is-end"
          aria-pressed={selected === "exit"}
          onClick={() => onSelect("exit")}
        >
          Round ends
        </button>
      </div>
      <p className="studio-feature-hint">
        Select a node or condition to edit it. Below {entryThreshold}{" "}
        {triggerPlural}, the base game ends the round.
      </p>
    </>
  );
}

export function HoldSpinFlow({
  value,
  holdSpin,
  baseSymbol,
  triggerSymbol,
  selected,
  onSelect,
}: {
  value: LinesDraft;
  holdSpin: DraftHoldSpinConfig;
  baseSymbol: LinesSymbol | undefined;
  triggerSymbol: LinesSymbol | undefined;
  selected: FeaturePart;
  onSelect: (part: FeaturePart) => void;
}) {
  const triggerName = triggerSymbol?.name ?? holdSpin.symbolId;
  const triggerPlural = pluralizeSymbol(triggerName, holdSpin.entryThreshold);
  const spinWord = holdSpin.initialSpins === 1 ? "respin" : "respins";
  const hsResolved = resolveModeDraft(value, holdSpin.modeId);
  const baseSubtitle = value.gridEffects
    ? summarizeGridEffects(value.gridEffects)
    : "One paid spin";
  const featureSubtitle = holdSpin.carryTriggerHolds
    ? `Carry holds · ${summarizeGridEffects(hsResolved.draft.gridEffects)}`
    : summarizeGridEffects(hsResolved.draft.gridEffects);
  const bonusLabel = holdSpin.fullGridBonus
    ? `Full grid +${formatAmount(BigInt(holdSpin.fullGridBonus))}`
    : holdSpin.multiplierIncrement > 0
      ? `${holdSpin.initialMultiplier}× · +${holdSpin.multiplierIncrement}×/${holdSpin.stepOn ?? "spin"}`
      : holdSpin.initialMultiplier > 1
        ? `Fixed ${holdSpin.initialMultiplier}×`
        : "Bonus & mult";

  return (
    <>
      <div
        className="studio-feature-flow"
        role="group"
        aria-label="Feature flow"
        data-tour="features-flow"
      >
        <svg
          viewBox="0 0 400 383"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <path
            d={flowConnectorPath}
            fill="none"
            stroke="var(--color-line-strong)"
            strokeWidth="2"
          />
          <path
            d={flowConnectorPath}
            fill="none"
            stroke="var(--color-warning)"
            className="studio-feature-tracepath"
            strokeWidth="1.6"
          />
          <path
            d="M195 147l5 6 5-6M195 322l5 6 5-6"
            stroke="var(--color-warning)"
            strokeWidth="2"
            fill="none"
          />
        </svg>
        <button
          type="button"
          data-node="base"
          className="studio-feature-node is-base"
          aria-pressed={selected === "base"}
          onClick={() => onSelect("base")}
        >
          {baseSymbol && (
            <span className="studio-feature-badge">
              <SymbolGlyph symbol={baseSymbol} />
            </span>
          )}
          <span>
            <b>Base game</b>
            <small>{baseSubtitle}</small>
          </span>
        </button>
        <button
          type="button"
          data-node="hs-entry"
          className="studio-feature-token is-trigger"
          aria-pressed={selected === "hs-entry"}
          onClick={() => onSelect("hs-entry")}
        >
          <span className="studio-preview-sr-only">
            Hold &amp; Spin entry:{" "}
          </span>
          <span aria-hidden="true">🔒 &nbsp; </span>
          {holdSpin.entryThreshold}+ {triggerPlural} &nbsp; → &nbsp;{" "}
          {holdSpin.initialSpins} {spinWord}
        </button>
        <button
          type="button"
          data-node="hs-feature"
          className="studio-feature-node is-hold-spin"
          aria-pressed={selected === "hs-feature"}
          onClick={() => onSelect("hs-feature")}
        >
          {triggerSymbol && (
            <span className="studio-feature-badge">
              <SymbolGlyph symbol={triggerSymbol} />
            </span>
          )}
          <span>
            <b>Hold &amp; Spin</b>
            <small>{featureSubtitle}</small>
          </span>
        </button>
        <button
          type="button"
          data-node="hs-credit"
          className="studio-feature-token is-boost"
          aria-pressed={selected === "hs-credit"}
          onClick={() => onSelect("hs-credit")}
        >
          <span className="studio-preview-sr-only">
            Bonus &amp; multiplier:{" "}
          </span>
          {bonusLabel}
        </button>
        <button
          type="button"
          data-node="hs-reset"
          className="studio-feature-token is-repeat"
          aria-pressed={selected === "hs-feature"}
          onClick={() => onSelect("hs-feature")}
        >
          <span aria-hidden="true">↻ &nbsp; </span>Lock resets to{" "}
          {holdSpin.initialSpins}
        </button>
        <span className="studio-feature-exit">0 respins or grid full</span>
        <button
          type="button"
          data-node="hs-exit"
          className="studio-feature-node is-end"
          aria-pressed={selected === "hs-exit"}
          onClick={() => onSelect("hs-exit")}
        >
          Settle locked coins
        </button>
      </div>
      <p className="studio-feature-hint">
        Select a node to configure Hold &amp; Spin. Locked coins persist across
        respins and settle on exit.
      </p>
    </>
  );
}

export function SiblingFeaturesFlow({
  value,
  freeSpins,
  holdSpin,
  baseSymbol,
  fsTriggerSymbol,
  hsTriggerSymbol,
  selected,
  onSelect,
}: {
  value: LinesDraft;
  freeSpins: DraftFreeSpinsConfig;
  holdSpin: DraftHoldSpinConfig;
  baseSymbol: LinesSymbol | undefined;
  fsTriggerSymbol: LinesSymbol | undefined;
  hsTriggerSymbol: LinesSymbol | undefined;
  selected: FeaturePart;
  onSelect: (part: FeaturePart) => void;
}) {
  const order = orderedSiblingKinds(freeSpins, holdSpin);
  const firstLabel = order[0] === "free-spins" ? "Free Spins" : "Hold & Spin";
  const secondLabel = order[1] === "free-spins" ? "Free Spins" : "Hold & Spin";
  const baseSubtitle = value.gridEffects
    ? summarizeGridEffects(value.gridEffects)
    : "One paid spin";
  const fsTriggerName = fsTriggerSymbol?.name ?? freeSpins.symbolId;
  const hsTriggerName = hsTriggerSymbol?.name ?? holdSpin.symbolId;
  const fsResolved = resolveModeDraft(value, freeSpins.modeId);
  const hsResolved = resolveModeDraft(value, holdSpin.modeId);

  return (
    <>
      <div
        className="studio-sibling-flow"
        role="group"
        aria-label="Feature flow"
        data-tour="features-flow"
      >
        <div className="studio-sibling-anchor">
          <button
            type="button"
            data-node="base"
            className="studio-feature-node is-base"
            aria-pressed={selected === "base"}
            onClick={() => onSelect("base")}
          >
            {baseSymbol && (
              <span className="studio-feature-badge">
                <SymbolGlyph symbol={baseSymbol} />
              </span>
            )}
            <span>
              <b>Base game</b>
              <small>{baseSubtitle}</small>
            </span>
          </button>
        </div>

        <div className="studio-sibling-branches">
          {order.map((kind, idx) => {
            const rank = idx + 1;
            if (kind === "free-spins") {
              const priority = freeSpins.priority ?? 0;
              const triggerPlural = pluralizeSymbol(
                fsTriggerName,
                freeSpins.entryThreshold,
              );
              const spinWord = freeSpins.initialSpins === 1 ? "spin" : "spins";
              const boost =
                freeSpins.multiplierIncrement > 0
                  ? `${freeSpins.initialMultiplier}× · +${freeSpins.multiplierIncrement}×/${freeSpins.stepOn ?? "spin"}`
                  : freeSpins.initialMultiplier > 1
                    ? `Fixed ${freeSpins.initialMultiplier}×`
                    : "Multiplier 1×";
              return (
                <div
                  key="free-spins"
                  className="studio-sibling-branch is-free"
                  data-sibling="free-spins"
                  data-rank={rank}
                >
                  <div className="studio-sibling-branch-head">
                    <span className="studio-sibling-rank">#{rank}</span>
                    <span>Priority {priority}</span>
                  </div>
                  <button
                    type="button"
                    data-node="entry"
                    className="studio-feature-token"
                    aria-pressed={selected === "entry"}
                    onClick={() => onSelect("entry")}
                  >
                    ★ {freeSpins.entryThreshold}+ {triggerPlural} →{" "}
                    {freeSpins.initialSpins} {spinWord}
                  </button>
                  <button
                    type="button"
                    data-node="feature"
                    className="studio-feature-node is-free"
                    aria-pressed={selected === "feature"}
                    onClick={() => onSelect("feature")}
                  >
                    {fsTriggerSymbol && (
                      <span className="studio-feature-badge">
                        <SymbolGlyph symbol={fsTriggerSymbol} />
                      </span>
                    )}
                    <span>
                      <b>Free Spins</b>
                      <small>
                        {fsResolved.draft.gridEffects
                          ? summarizeGridEffects(fsResolved.draft.gridEffects)
                          : "Additive spins"}
                      </small>
                    </span>
                  </button>
                  <div className="studio-sibling-tokens">
                    <button
                      type="button"
                      data-node="credit"
                      className="studio-feature-token is-boost"
                      aria-pressed={selected === "credit"}
                      onClick={() => onSelect("credit")}
                    >
                      {boost}
                    </button>
                    <button
                      type="button"
                      data-node="retrigger"
                      className="studio-feature-token is-repeat"
                      aria-pressed={selected === "retrigger"}
                      onClick={() => onSelect("retrigger")}
                    >
                      ↻ Retrigger +{freeSpins.retriggerSpins}
                    </button>
                  </div>
                </div>
              );
            }

            const triggerPlural = pluralizeSymbol(
              hsTriggerName,
              holdSpin.entryThreshold,
            );
            const spinWord = holdSpin.initialSpins === 1 ? "respin" : "respins";
            const bonusText = holdSpin.fullGridBonus
              ? `Full grid +${formatAmount(BigInt(holdSpin.fullGridBonus))}`
              : holdSpin.multiplierIncrement > 0
                ? `${holdSpin.initialMultiplier}× · +${holdSpin.multiplierIncrement}×/${holdSpin.stepOn ?? "spin"}`
                : holdSpin.initialMultiplier > 1
                  ? `Fixed ${holdSpin.initialMultiplier}×`
                  : "Bonus & mult";
            return (
              <div
                key="hold-spin"
                className="studio-sibling-branch is-hold-spin"
                data-sibling="hold-spin"
                data-rank={rank}
              >
                <div className="studio-sibling-branch-head">
                  <span className="studio-sibling-rank">#{rank}</span>
                  <span>Priority {holdSpin.priority}</span>
                </div>
                <button
                  type="button"
                  data-node="hs-entry"
                  className="studio-feature-token"
                  aria-pressed={selected === "hs-entry"}
                  onClick={() => onSelect("hs-entry")}
                >
                  🔒 {holdSpin.entryThreshold}+ {triggerPlural} →{" "}
                  {holdSpin.initialSpins} {spinWord}
                </button>
                <button
                  type="button"
                  data-node="hs-feature"
                  className="studio-feature-node is-hold-spin"
                  aria-pressed={selected === "hs-feature"}
                  onClick={() => onSelect("hs-feature")}
                >
                  {hsTriggerSymbol && (
                    <span className="studio-feature-badge">
                      <SymbolGlyph symbol={hsTriggerSymbol} />
                    </span>
                  )}
                  <span>
                    <b>Hold &amp; Spin</b>
                    <small>
                      {holdSpin.carryTriggerHolds
                        ? `Carry · ${summarizeGridEffects(hsResolved.draft.gridEffects)}`
                        : summarizeGridEffects(hsResolved.draft.gridEffects)}
                    </small>
                  </span>
                </button>
                <div className="studio-sibling-tokens">
                  <button
                    type="button"
                    data-node="hs-credit"
                    className="studio-feature-token is-boost"
                    aria-pressed={selected === "hs-credit"}
                    onClick={() => onSelect("hs-credit")}
                  >
                    {bonusText}
                  </button>
                  <button
                    type="button"
                    data-node="hs-exit"
                    className="studio-feature-token is-repeat"
                    aria-pressed={selected === "hs-exit"}
                    onClick={() => onSelect("hs-exit")}
                  >
                    ↻ Lock resets to {holdSpin.initialSpins} · Settle
                  </button>
                </div>
              </div>
            );
          })}
        </div>

        <div className="studio-sibling-anchor">
          <button
            type="button"
            data-node="exit"
            className="studio-feature-node is-end"
            aria-pressed={selected === "exit" || selected === "hs-exit"}
            onClick={() => onSelect("exit")}
          >
            Round ends
          </button>
        </div>
      </div>
      <p className="studio-feature-hint">
        Simultaneous sibling triggers run in priority order: #{1} {firstLabel}{" "}
        runs first from the frozen base grid, followed by #{2} {secondLabel}.
      </p>
    </>
  );
}

export function HoldSpinRulesList({
  holdSpin,
  symbolName,
  selected,
  onSelect,
  heading = "Hold & Spin · execution order",
}: {
  holdSpin: DraftHoldSpinConfig;
  symbolName: string;
  selected: FeaturePart;
  onSelect: (part: FeaturePart) => void;
  heading?: string;
}) {
  return (
    <div className="studio-feature-rules-view studio-feature-rules-group">
      <p className="studio-feature-rules-intro">{heading}</p>
      <ol
        className="studio-feature-rules"
        aria-label="Ordered Hold & Spin rules"
      >
        {holdSpinRuleSequence.map((part, index) => (
          <li key={part}>
            <button
              type="button"
              className="studio-feature-rulecard"
              data-rule={part}
              aria-pressed={selected === part}
              onClick={() => onSelect(part)}
            >
              <span className="studio-feature-idx" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span>
                <b>{partLabels[part]}</b>
                <small>
                  {holdSpinRuleDescription(part, holdSpin, symbolName)}
                </small>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}

export function FeatureRulesList({
  value,
  config,
  symbolName,
  selected,
  onSelect,
  heading = "Free Spins · execution order",
}: {
  value: LinesDraft;
  config: DraftFreeSpinsConfig;
  symbolName: string;
  selected: FeaturePart;
  onSelect: (part: FeaturePart) => void;
  heading?: string;
}) {
  const labels = config.conversion
    ? { ...partLabels, retrigger: "Stages" }
    : partLabels;
  return (
    <div className="studio-feature-rules-view studio-feature-rules-group">
      <p className="studio-feature-rules-intro">{heading}</p>
      <ol className="studio-feature-rules" aria-label="Ordered feature rules">
        {ruleSequence.map((part, index) => (
          <li key={part}>
            <button
              type="button"
              className="studio-feature-rulecard"
              data-rule={part}
              aria-pressed={selected === part}
              onClick={() => onSelect(part)}
            >
              <span className="studio-feature-idx" aria-hidden="true">
                {String(index + 1).padStart(2, "0")}
              </span>
              <span>
                <b>{labels[part]}</b>
                <small>
                  {ruleDescription(
                    part,
                    config,
                    symbolName,
                    featureIndependentWeights(value, config.modeId) !==
                      undefined,
                  )}
                </small>
              </span>
            </button>
          </li>
        ))}
      </ol>
    </div>
  );
}
