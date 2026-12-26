import { Button, buttonClassName } from "@slotbench/ui/button";
import { Segmented as SegmentedRadioGroup } from "@slotbench/ui/segmented";
import type { StepOn, TriggerTiming } from "../../round-contract/composed";
import { canGridRemoveTriggerSymbol } from "../../round-contract/grid-effects";
import { awardUnits } from "../../round-contract/resolution-exact";
import { formatAmount } from "../../round-player/frame";
import { pluralizeSymbol } from "../../model/symbol-label";
import { draftActiveCellCount } from "../../model/grid-dimensions";
import { defaultHoldSpinGridEffects } from "../../model/lines-draft";
import type {
  DraftHoldSpinConfig,
  LinesDraft,
  LinesSymbol,
} from "../../model/lines-draft";
import type { GameView } from "../../model/lines-game-view";
import {
  linesMode,
  resolveModeDraft,
  setModeGridEffects,
} from "../../model/mode-overrides";
import {
  multiplierIncrementPresets,
  initialMultiplierPresets,
  holdSpinThresholdPresets,
  holdSpinSpinsPresets,
  fullGridBonusPresets,
  partLabels,
  timingOptions,
  stepOnOptions,
  summarizeGridEffects,
} from "./presets";
import type { FeaturePart, Edit } from "./presets";
import { OptionPills } from "./controls";
import { FeatureDistribution } from "./summary";

export function HoldSpinPartInspector({
  value,
  holdSpin,
  symbols,
  triggerSymbol,
  selected,
  lastNonZeroIncrement,
  onSelectPart,
  onPatchHoldSpin,
  onOpenGameView,
  edit,
}: {
  value: LinesDraft;
  holdSpin: DraftHoldSpinConfig;
  symbols: readonly LinesSymbol[];
  triggerSymbol: LinesSymbol | undefined;
  selected: "hs-entry" | "hs-feature" | "hs-credit" | "hs-exit" | "base";
  lastNonZeroIncrement: number;
  onSelectPart: (part: FeaturePart) => void;
  onPatchHoldSpin: (label: string, patch: Partial<DraftHoldSpinConfig>) => void;
  onOpenGameView: (next: GameView, modeId?: string) => void;
  edit: Edit;
}) {
  const triggerName = triggerSymbol?.name ?? holdSpin.symbolId;
  const triggerPlural = pluralizeSymbol(triggerName, 2);
  const activeCount = draftActiveCellCount(value);
  const timing: TriggerTiming = holdSpin.timing ?? "initial";
  const stepOn: StepOn = holdSpin.stepOn ?? "spin";
  const hsResolved = resolveModeDraft(value, holdSpin.modeId);
  const hsGridEffects = hsResolved.draft.gridEffects;
  const baseSettledConflict =
    value.gridEffects !== undefined &&
    canGridRemoveTriggerSymbol(
      value.gridEffects,
      holdSpin.symbolId,
      value.winRules?.layout,
    );
  const overriddenSections = (
    [
      ["reels", "Reels"],
      ["paytable", "Paytable"],
      ["lines", "Paylines"],
      ["winRules", "Win Rules"],
      ["gridEffects", "Grid effects"],
    ] as const
  )
    .filter(([key]) => hsResolved.overridden[key])
    .map(([, label]) => label);
  const customBonusWager = holdSpin.fullGridBonus
    ? formatAmount(BigInt(holdSpin.fullGridBonus)).replace(/×$/u, "")
    : "";

  return (
    <div className="studio-feature-inspector" data-tour="features-inspector">
      <h2>{partLabels[selected]}</h2>

      {selected === "hs-entry" && (
        <>
          <p>After evaluating the paid grid</p>
          <div className="studio-feature-field">
            <label>
              Trigger &amp; lock symbol
              <select
                value={holdSpin.symbolId}
                onChange={(event) => {
                  const nextSymbolId = event.currentTarget.value;
                  if (nextSymbolId === holdSpin.symbolId) return;
                  edit("Edit Hold & Spin trigger symbol", (current) => {
                    if (!current.holdSpin) return current;
                    const oldId = current.holdSpin.symbolId;
                    const hsGe =
                      current.modeOverrides?.[current.holdSpin.modeId]
                        ?.gridEffects;
                    const updatedGe = hsGe
                      ? {
                          ...hsGe,
                          actions: hsGe.actions.map((action) =>
                            action.kind === "lock" &&
                            action.select.kind === "symbol" &&
                            action.select.id === oldId
                              ? {
                                  ...action,
                                  select: {
                                    kind: "symbol" as const,
                                    id: nextSymbolId,
                                  },
                                }
                              : action,
                          ),
                        }
                      : defaultHoldSpinGridEffects(nextSymbolId);
                    const withGe = setModeGridEffects(
                      current,
                      current.holdSpin.modeId,
                      updatedGe,
                    );
                    return {
                      ...withGe,
                      holdSpin: {
                        ...current.holdSpin,
                        symbolId: nextSymbolId,
                      },
                    };
                  });
                }}
              >
                {symbols.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <OptionPills
            label={`Minimum ${triggerPlural}`}
            value={holdSpin.entryThreshold}
            presets={holdSpinThresholdPresets.filter((n) => n <= activeCount)}
            onSelect={(entryThreshold) =>
              onPatchHoldSpin("Edit Hold & Spin entry threshold", {
                entryThreshold,
              })
            }
          />
          <OptionPills
            label="Starting respins"
            value={holdSpin.initialSpins}
            presets={holdSpinSpinsPresets}
            onSelect={(initialSpins) =>
              onPatchHoldSpin("Edit Hold & Spin starting respins", {
                initialSpins,
              })
            }
          />
          <div className="studio-feature-field">
            <span className="studio-feature-field-label">Trigger timing</span>
            <SegmentedRadioGroup
              ariaLabel="Hold & Spin trigger timing presets"
              value={timing}
              options={timingOptions.map((option) => ({
                ...option,
                disabled:
                  (option.value === "accumulated" &&
                    holdSpin.carryTriggerHolds) ||
                  (option.value === "settled" &&
                    baseSettledConflict &&
                    timing !== "settled"),
              }))}
              onChange={(next) =>
                onPatchHoldSpin("Edit Hold & Spin trigger timing", {
                  timing: next,
                })
              }
            />
            {holdSpin.carryTriggerHolds && (
              <p className="studio-feature-notice">
                Accumulated timing requires disabling Carry trigger holds.
              </p>
            )}
            {baseSettledConflict && (
              <p className="studio-feature-warning" role="status">
                Settled timing conflicts with a Base collect or remove action on{" "}
                {triggerName}. Use Initial timing.
              </p>
            )}
          </div>
          <div className="studio-feature-field">
            <label>
              Trigger priority (higher runs first)
              <input
                type="number"
                min={0}
                max={65_535}
                step={1}
                value={holdSpin.priority}
                onChange={(event) => {
                  const next = Number(event.currentTarget.value);
                  if (Number.isInteger(next) && next >= 0 && next <= 65_535) {
                    onPatchHoldSpin("Edit Hold & Spin priority", {
                      priority: next,
                    });
                  }
                }}
              />
            </label>
          </div>
          <details className="studio-feature-custom">
            <summary>Custom values</summary>
            <form
              key={JSON.stringify([
                holdSpin.entryThreshold,
                holdSpin.initialSpins,
              ])}
              className="studio-feature-custom-form"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                onPatchHoldSpin("Edit Hold & Spin entry", {
                  entryThreshold: Number(form.get("entryThreshold")),
                  initialSpins: Number(form.get("initialSpins")),
                });
              }}
            >
              <label>
                Entry threshold
                <input
                  required
                  name="entryThreshold"
                  type="number"
                  step={1}
                  min={1}
                  max={activeCount}
                  defaultValue={holdSpin.entryThreshold}
                />
              </label>
              <label>
                Starting respins
                <input
                  required
                  name="initialSpins"
                  type="number"
                  step={1}
                  min={1}
                  max={100}
                  defaultValue={holdSpin.initialSpins}
                />
              </label>
              <Button
                type="submit"
                variant="secondary"
                wrap
                className="studio-preview-full"
              >
                Apply custom values
              </Button>
            </form>
          </details>
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            onClick={() => onSelectPart("hs-feature")}
          >
            Edit Hold &amp; Spin mode →
          </Button>
        </>
      )}

      {selected === "hs-feature" && (
        <>
          <p>
            {overriddenSections.length > 0
              ? `Overridden: ${overriddenSections.join(", ")}`
              : "Inherits from Base game"}
          </p>
          <div className="studio-feature-links">
            {(
              [
                ["Edit Reels", "Reels"],
                ["Edit Paytable", "Paytable"],
                ["Edit Win Rules", "Win Rules"],
              ] as const
            ).map(([label, target]) => (
              <Button
                key={target}
                type="button"
                variant="secondary"
                wrap
                className="studio-preview-full"
                onClick={() => onOpenGameView(target, holdSpin.modeId)}
              >
                {label} ↗
              </Button>
            ))}
          </div>
          <label className="studio-feature-switchline">
            <input
              type="checkbox"
              checked={holdSpin.carryTriggerHolds}
              disabled={timing === "accumulated" && !holdSpin.carryTriggerHolds}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                onPatchHoldSpin("Toggle carry trigger holds", {
                  carryTriggerHolds: checked,
                  ...(checked && timing === "accumulated"
                    ? { timing: "initial" }
                    : {}),
                });
              }}
            />
            Carry trigger coins on entry
          </label>
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>Reset counter</span>
              <b>{holdSpin.initialSpins} respins</b>
            </div>
            <div className="studio-feature-row">
              <span>Grid effects</span>
              <b>{summarizeGridEffects(hsGridEffects)}</b>
            </div>
          </div>
          <div className="studio-preview-line">
            <FeatureDistribution
              value={value}
              modeId={holdSpin.modeId}
              modeName="Hold & Spin"
              edit={edit}
            />
          </div>
          <Button
            type="button"
            wrap
            className="studio-preview-full"
            onClick={() => onSelectPart("hs-credit")}
          >
            Edit bonus &amp; multiplier
          </Button>
        </>
      )}

      {selected === "hs-credit" && (
        <>
          <div className="studio-feature-field">
            <span className="studio-feature-field-label">Full-grid bonus</span>
            <div
              className="studio-feature-options"
              role="group"
              aria-label="Full-grid bonus presets"
            >
              {fullGridBonusPresets.map((preset) => {
                const active = holdSpin.fullGridBonus === preset;
                return (
                  <button
                    key={preset ?? "off"}
                    type="button"
                    className={
                      active ? buttonClassName({ wrap: true }) : undefined
                    }
                    aria-pressed={active}
                    onClick={() => {
                      edit("Edit full-grid bonus", (current) => {
                        if (!current.holdSpin) return current;
                        const next = { ...current.holdSpin };
                        if (preset === undefined) {
                          delete (next as { fullGridBonus?: string })
                            .fullGridBonus;
                        } else {
                          next.fullGridBonus = preset;
                        }
                        return { ...current, holdSpin: next };
                      });
                    }}
                  >
                    {preset === undefined
                      ? "Off"
                      : formatAmount(BigInt(preset))}
                  </button>
                );
              })}
            </div>
            <form
              key={customBonusWager}
              className="studio-feature-custom-form"
              onSubmit={(event) => {
                event.preventDefault();
                const form = new FormData(event.currentTarget);
                const field = form.get("bonusWager");
                const raw = typeof field === "string" ? field.trim() : "";
                edit("Edit full-grid bonus", (current) => {
                  if (!current.holdSpin) return current;
                  const next = { ...current.holdSpin };
                  if (!raw || raw === "0") {
                    delete (next as { fullGridBonus?: string }).fullGridBonus;
                  } else {
                    next.fullGridBonus = awardUnits([raw], "exact");
                  }
                  return { ...current, holdSpin: next };
                });
              }}
            >
              <label>
                Custom full-grid bonus (× wager, blank for off)
                <input
                  name="bonusWager"
                  type="text"
                  inputMode="decimal"
                  placeholder="e.g. 100"
                  defaultValue={customBonusWager}
                />
              </label>
              <Button
                type="submit"
                variant="secondary"
                wrap
                className="studio-preview-full"
              >
                Apply full-grid bonus
              </Button>
            </form>
          </div>

          <div className="studio-feature-field">
            <span className="studio-feature-field-label">
              Step multiplier on
            </span>
            <div
              className="studio-feature-options"
              role="group"
              aria-label="Hold & Spin step multiplier on"
            >
              {stepOnOptions.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={
                    stepOn === option.value
                      ? buttonClassName({ wrap: true })
                      : undefined
                  }
                  aria-pressed={stepOn === option.value}
                  onClick={() =>
                    onPatchHoldSpin("Edit Hold & Spin multiplier trigger", {
                      stepOn: option.value,
                      ...(option.value === "spin" && { resetPerSpin: false }),
                    })
                  }
                >
                  {option.label}
                </button>
              ))}
            </div>
          </div>
          <label className="studio-feature-switchline">
            <input
              type="checkbox"
              checked={holdSpin.multiplierIncrement > 0}
              onChange={(event) =>
                onPatchHoldSpin("Toggle Hold & Spin multiplier progression", {
                  multiplierIncrement: event.currentTarget.checked
                    ? Math.max(1, lastNonZeroIncrement)
                    : 0,
                })
              }
            />
            {stepOn === "cascade"
              ? "Increase after each cascade"
              : "Increase after each respin"}
          </label>
          {stepOn === "cascade" && (
            <label className="studio-feature-switchline">
              <input
                type="checkbox"
                checked={Boolean(holdSpin.resetPerSpin)}
                onChange={(event) =>
                  onPatchHoldSpin("Toggle Hold & Spin multiplier reset", {
                    resetPerSpin: event.currentTarget.checked,
                  })
                }
              />
              Reset multiplier each respin
            </label>
          )}
          <label className="studio-feature-switchline">
            <input
              type="checkbox"
              checked={Boolean(holdSpin.multiplyCoins)}
              onChange={(event) =>
                onPatchHoldSpin("Toggle Hold & Spin coin multiplier", {
                  multiplyCoins: event.currentTarget.checked,
                })
              }
            />
            Multiply locked coins &amp; full-grid bonus
          </label>
          <OptionPills
            label="Starting multiplier"
            value={holdSpin.initialMultiplier}
            presets={initialMultiplierPresets}
            suffix="×"
            onSelect={(initialMultiplier) =>
              onPatchHoldSpin("Edit Hold & Spin starting multiplier", {
                initialMultiplier,
              })
            }
          />
          {holdSpin.multiplierIncrement > 0 && (
            <OptionPills
              label="Increase by"
              value={holdSpin.multiplierIncrement}
              presets={multiplierIncrementPresets}
              suffix="×"
              onSelect={(multiplierIncrement) =>
                onPatchHoldSpin("Edit Hold & Spin multiplier increment", {
                  multiplierIncrement,
                })
              }
            />
          )}
        </>
      )}

      {selected === "hs-exit" && (
        <>
          <p>
            Ends when respins reach 0 or every active cell holds a locked coin.
          </p>
          <code>spinsRemaining == 0 || allActiveCellsLocked</code>
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>1. Final spin wins</span>
              <b>× current-multiplier</b>
            </div>
            <div className="studio-feature-row">
              <span>2. Full-grid bonus</span>
              <b>
                {holdSpin.fullGridBonus
                  ? formatAmount(BigInt(holdSpin.fullGridBonus))
                  : "Off"}
              </b>
            </div>
            <div className="studio-feature-row">
              <span>3. Deferred coins</span>
              <b>(col, row) order{holdSpin.multiplyCoins ? " × mult" : ""}</b>
            </div>
            <p>
              Locked coin values stay deferred until exit settlement and clear
              on ExitFeature.
            </p>
          </div>
        </>
      )}

      {selected === "base" && (
        <>
          <p>
            One paid spin starts the round. Evaluate all active win rules before
            checking feature triggers.
          </p>
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            onClick={() => onOpenGameView("Win Rules", linesMode.id)}
          >
            View Win Rules
          </Button>
          <Button
            type="button"
            wrap
            className="studio-preview-full"
            onClick={() => onSelectPart("hs-entry")}
          >
            Edit Hold &amp; Spin entry
          </Button>
        </>
      )}
    </div>
  );
}
