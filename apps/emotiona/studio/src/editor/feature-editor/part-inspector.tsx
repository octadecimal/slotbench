import { Button, buttonClassName } from "@slotbench/ui/button";
import { Segmented as SegmentedRadioGroup } from "@slotbench/ui/segmented";
import { useMemo } from "react";
import {
  conversionSpins,
  conversionStages,
  conversionTriggerMarkers,
} from "../../round-contract/composed";
import type { StepOn, TriggerTiming } from "../../round-contract/composed";
import { canGridRemoveTriggerSymbol } from "../../round-contract/grid-effects";
import { pluralizeSymbol } from "../../model/symbol-label";
import { formatSampleMultiplier } from "../feature-test";
import type { SampleFeatureFrame } from "../feature-test";
import { draftActiveCellCount } from "../../model/grid-dimensions";
import type {
  DraftFreeSpinsConfig,
  LinesDraft,
  LinesSymbol,
} from "../../model/lines-draft";
import type { GameView } from "../../model/lines-game-view";
import { linesMode, resolveModeDraft } from "../../model/mode-overrides";
import { SymbolGlyph } from "../../stage-kit/symbol-glyph";
import {
  entryThresholdPresets,
  initialSpinsPresets,
  retriggerThresholdPresets,
  retriggerSpinsPresets,
  multiplierIncrementPresets,
  initialMultiplierPresets,
  partLabels,
  timingOptions,
  stepOnOptions,
  summarizeGridEffects,
} from "./presets";
import type { FeaturePart, Edit } from "./presets";
import { OptionPills, CustomValuesDisclosure } from "./controls";
import { ConversionInspector, ConversionToggle } from "./conversion";
import { FeatureDistribution } from "./summary";

export function FeaturePartInspector({
  value,
  config,
  symbols,
  triggerSymbol,
  selected,
  lastNonZeroIncrement,
  onSelectPart,
  onPatchConfig,
  onOpenGameView,
  edit,
}: {
  value: LinesDraft;
  config: DraftFreeSpinsConfig;
  symbols: readonly LinesSymbol[];
  triggerSymbol: LinesSymbol | undefined;
  selected: FeaturePart;
  lastNonZeroIncrement: number;
  onSelectPart: (part: FeaturePart) => void;
  onPatchConfig: (label: string, patch: Partial<DraftFreeSpinsConfig>) => void;
  onOpenGameView: (next: GameView, modeId?: string) => void;
  edit: Edit;
}) {
  const triggerName = triggerSymbol?.name ?? config.symbolId;
  const triggerPlural = pluralizeSymbol(triggerName, 2);
  const retriggerPlural = pluralizeSymbol(
    triggerName,
    config.retriggerThreshold,
  );
  const activeCount = draftActiveCellCount(value);
  const timing: TriggerTiming = config.timing ?? "initial";
  const stepOn: StepOn = config.stepOn ?? "spin";
  const fsResolved = resolveModeDraft(value, config.modeId);
  const fsGridEffects = fsResolved.draft.gridEffects;
  const baseSettledConflict =
    value.gridEffects !== undefined &&
    canGridRemoveTriggerSymbol(
      value.gridEffects,
      config.symbolId,
      value.winRules?.layout,
    );
  const featureSettledConflict =
    fsGridEffects !== undefined &&
    canGridRemoveTriggerSymbol(
      fsGridEffects,
      config.symbolId,
      value.winRules?.layout,
    );
  const settledConflict = baseSettledConflict || featureSettledConflict;
  const hasFeatureCollect = Boolean(
    fsGridEffects?.actions.some((action) => action.kind === "collect"),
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
    .filter(([key]) => fsResolved.overridden[key])
    .map(([, label]) => label);

  if (config.conversion && selected !== "feature" && selected !== "base") {
    return (
      <div className="studio-feature-inspector" data-tour="features-inspector">
        <ConversionInspector
          value={value}
          config={config}
          symbols={symbols}
          selected={selected}
          edit={edit}
        />
      </div>
    );
  }

  return (
    <div className="studio-feature-inspector" data-tour="features-inspector">
      <h2>{partLabels[selected]}</h2>
      {selected === "entry" && (
        <>
          <ConversionToggle value={value} config={config} edit={edit} />
          <p>After evaluating the paid grid</p>
          <div className="studio-feature-inline">
            {triggerSymbol && <SymbolGlyph symbol={triggerSymbol} />}
            <b>{triggerName}</b>
            <small>Anywhere</small>
          </div>
          <OptionPills
            label={`Minimum ${triggerPlural}`}
            value={config.entryThreshold}
            presets={entryThresholdPresets.filter((n) => n <= activeCount)}
            onSelect={(entryThreshold) =>
              onPatchConfig("Edit entry threshold", { entryThreshold })
            }
          />
          <OptionPills
            label="Free spins awarded"
            value={config.initialSpins}
            presets={initialSpinsPresets}
            onSelect={(initialSpins) =>
              onPatchConfig("Edit starting spins", { initialSpins })
            }
          />
          <div className="studio-feature-field">
            <span className="studio-feature-field-label">Trigger timing</span>
            <SegmentedRadioGroup
              ariaLabel="Trigger timing presets"
              value={timing}
              options={timingOptions.map((option) => ({
                ...option,
                disabled:
                  option.value === "settled" &&
                  settledConflict &&
                  timing !== "settled",
              }))}
              onChange={(next) =>
                onPatchConfig("Edit trigger timing", { timing: next })
              }
            />
            {settledConflict && (
              <p className="studio-feature-warning" role="status">
                Settled timing conflicts with a{" "}
                {baseSettledConflict && featureSettledConflict
                  ? "Base and Free Spins"
                  : baseSettledConflict
                    ? "Base"
                    : "Free Spins"}{" "}
                collect or remove action on {triggerName}. Use Initial or
                Accumulated timing.
              </p>
            )}
          </div>
          {value.holdSpin && (
            <div className="studio-feature-field">
              <label>
                Trigger priority (higher runs first)
                <input
                  type="number"
                  min={0}
                  max={65_535}
                  step={1}
                  value={config.priority ?? 0}
                  onChange={(event) => {
                    const next = Number(event.currentTarget.value);
                    if (Number.isInteger(next) && next >= 0 && next <= 65_535) {
                      onPatchConfig("Edit Free Spins priority", {
                        priority: next,
                      });
                    }
                  }}
                />
              </label>
            </div>
          )}
          <CustomValuesDisclosure
            config={config}
            symbols={symbols}
            fields={["entryThreshold", "initialSpins"]}
            includeSymbol
            maxThreshold={activeCount}
            hasNonPreset={
              !(entryThresholdPresets as readonly number[]).includes(
                config.entryThreshold,
              ) ||
              !(initialSpinsPresets as readonly number[]).includes(
                config.initialSpins,
              )
            }
            onSave={(patch) => onPatchConfig("Edit Free Spins entry", patch)}
          />
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>Destination</span>
              <b>Free Spins</b>
            </div>
            <p>
              Scatter awards still pay. Retriggers use the same trigger symbol.
            </p>
          </div>
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            onClick={() => onSelectPart("retrigger")}
          >
            Edit retrigger →
          </Button>
        </>
      )}

      {selected === "feature" && (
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
                onClick={() => onOpenGameView(target, config.modeId)}
              >
                {label} ↗
              </Button>
            ))}
          </div>
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>Starting spins</span>
              <b>{config.conversion ? conversionSpins : config.initialSpins}</b>
            </div>
            <div className="studio-feature-row">
              <span>Multiplier</span>
              <b>{config.conversion ? 1 : config.initialMultiplier}×</b>
            </div>
            <div className="studio-feature-row">
              <span>Grid effects</span>
              <b>{summarizeGridEffects(fsGridEffects)}</b>
            </div>
          </div>
          <div className="studio-preview-line">
            <FeatureDistribution value={value} edit={edit} />
          </div>
          <Button
            type="button"
            wrap
            className="studio-preview-full"
            onClick={() => onSelectPart(config.conversion ? "entry" : "credit")}
          >
            {config.conversion ? "Edit conversion" : "Edit multiplier"}
          </Button>
        </>
      )}

      {selected === "retrigger" && (
        <>
          <p>
            When {config.retriggerThreshold}+ {retriggerPlural} land during free
            spins
          </p>
          <OptionPills
            label="Retrigger threshold"
            value={config.retriggerThreshold}
            presets={retriggerThresholdPresets.filter((n) => n <= activeCount)}
            onSelect={(retriggerThreshold) =>
              onPatchConfig("Edit retrigger threshold", { retriggerThreshold })
            }
          />
          <OptionPills
            label="Extra spins"
            value={config.retriggerSpins}
            presets={retriggerSpinsPresets}
            onSelect={(retriggerSpins) =>
              onPatchConfig("Edit extra spins", { retriggerSpins })
            }
          />
          <CustomValuesDisclosure
            config={config}
            symbols={symbols}
            fields={["retriggerThreshold", "retriggerSpins"]}
            maxThreshold={activeCount}
            hasNonPreset={
              !(retriggerThresholdPresets as readonly number[]).includes(
                config.retriggerThreshold,
              ) ||
              !(retriggerSpinsPresets as readonly number[]).includes(
                config.retriggerSpins,
              )
            }
            onSave={(patch) =>
              onPatchConfig("Edit Free Spins retrigger", patch)
            }
          />
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>Trigger</span>
              <b>
                {config.retriggerThreshold}+ {retriggerPlural}
              </b>
            </div>
            <div className="studio-feature-row">
              <span>Added spins</span>
              <b>+{config.retriggerSpins}</b>
            </div>
            <p>Check for extra spins before testing for round end.</p>
          </div>
          <Button
            type="button"
            variant="secondary"
            wrap
            className="studio-preview-full"
            onClick={() => onSelectPart("entry")}
          >
            Edit threshold
          </Button>
        </>
      )}

      {selected === "credit" && (
        <>
          <div className="studio-feature-field">
            <span className="studio-feature-field-label">
              Step multiplier on
            </span>
            <div
              className="studio-feature-options"
              role="group"
              aria-label="Step multiplier on"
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
                    onPatchConfig("Edit multiplier trigger", {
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
              checked={config.multiplierIncrement > 0}
              onChange={(event) =>
                onPatchConfig("Toggle multiplier progression", {
                  multiplierIncrement: event.currentTarget.checked
                    ? Math.max(1, lastNonZeroIncrement)
                    : 0,
                })
              }
            />
            {stepOn === "cascade"
              ? "Increase after each cascade"
              : "Increase after each spin"}
          </label>
          {stepOn === "cascade" && (
            <label className="studio-feature-switchline">
              <input
                type="checkbox"
                checked={Boolean(config.resetPerSpin)}
                onChange={(event) =>
                  onPatchConfig("Toggle multiplier reset per spin", {
                    resetPerSpin: event.currentTarget.checked,
                  })
                }
              />
              Reset multiplier each free spin
            </label>
          )}
          <label className="studio-feature-switchline">
            <input
              type="checkbox"
              checked={Boolean(config.multiplyCoins)}
              onChange={(event) =>
                onPatchConfig("Toggle coin collection multiplier", {
                  multiplyCoins: event.currentTarget.checked,
                })
              }
            />
            Multiply collected coins
          </label>
          {!hasFeatureCollect && config.multiplyCoins && (
            <p className="studio-feature-notice">
              Applies whenever a Collect action credits coins inside Free Spins.
            </p>
          )}
          {config.multiplierIncrement > 0 ? (
            <>
              <OptionPills
                label="Increase by"
                value={config.multiplierIncrement}
                presets={multiplierIncrementPresets}
                suffix="×"
                onSelect={(multiplierIncrement) =>
                  onPatchConfig("Edit multiplier increment", {
                    multiplierIncrement,
                  })
                }
              />
              <OptionPills
                label="Starting multiplier"
                value={config.initialMultiplier}
                presets={initialMultiplierPresets}
                suffix="×"
                onSelect={(initialMultiplier) =>
                  onPatchConfig("Edit starting multiplier", {
                    initialMultiplier,
                  })
                }
              />
              <details open>
                <summary>Expression</summary>
                <code>
                  {stepOn === "cascade"
                    ? `currentMultiplier += ${config.multiplierIncrement} (on cascade)${config.resetPerSpin ? " · resets each spin" : ""}`
                    : `nextMultiplier = current + ${config.multiplierIncrement}`}
                </code>
              </details>
              <p>
                {stepOn === "cascade"
                  ? `Starts at ${config.initialMultiplier}×${config.resetPerSpin ? " each free spin" : " on entry"} and escalates on each cascade.`
                  : `Applied to the next free spin. Starts at ${config.initialMultiplier}× on entry.`}
              </p>
            </>
          ) : (
            <>
              <OptionPills
                label="Starting multiplier"
                value={config.initialMultiplier}
                presets={initialMultiplierPresets}
                suffix="×"
                onSelect={(initialMultiplier) =>
                  onPatchConfig("Edit starting multiplier", {
                    initialMultiplier,
                  })
                }
              />
              <p>Multiplier stays at {config.initialMultiplier}×.</p>
            </>
          )}
          <CustomValuesDisclosure
            config={config}
            symbols={symbols}
            fields={["multiplierIncrement", "initialMultiplier"]}
            hasNonPreset={
              (config.multiplierIncrement > 0 &&
                !(multiplierIncrementPresets as readonly number[]).includes(
                  config.multiplierIncrement,
                )) ||
              !(initialMultiplierPresets as readonly number[]).includes(
                config.initialMultiplier,
              )
            }
            onSave={(patch) =>
              onPatchConfig("Edit Free Spins multiplier", patch)
            }
          />
        </>
      )}

      {selected === "exit" && (
        <>
          <p>Check once all actions on the grid have resolved.</p>
          <code>spinsRemaining == 0</code>
          <div className="studio-preview-line">
            <div className="studio-feature-row">
              <span>Starting spins</span>
              <b>{config.initialSpins}</b>
            </div>
            <div className="studio-feature-row">
              <span>Retrigger adds</span>
              <b>+{config.retriggerSpins}</b>
            </div>
            <p>Sum the paid spin and every free spin award.</p>
          </div>
        </>
      )}

      {selected === "base" && (
        <>
          <p>
            One paid spin starts the round. Evaluate all active win rules before
            checking the feature trigger.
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
            onClick={() => onSelectPart("entry")}
          >
            Edit trigger
          </Button>
        </>
      )}
    </div>
  );
}

export function FeatureTestInspector({
  value,
  config,
  triggerSymbol,
  paidTriggers,
  frame,
  onSelectPaidTriggers,
  onRestart,
  onEditTrigger,
}: {
  value: LinesDraft;
  config: DraftFreeSpinsConfig;
  triggerSymbol: LinesSymbol | undefined;
  paidTriggers: number;
  frame: SampleFeatureFrame | undefined;
  onSelectPaidTriggers: (count: number) => void;
  onRestart: () => void;
  onEditTrigger: () => void;
}) {
  const triggerName = triggerSymbol?.name ?? config.symbolId;
  const triggerPlural = pluralizeSymbol(triggerName, 2);
  const entryThreshold = config.conversion
    ? conversionTriggerMarkers
    : config.entryThreshold;
  const triggerEntryPlural = pluralizeSymbol(triggerName, entryThreshold);
  const maxTriggers = draftActiveCellCount(value);
  const triggerCounts = useMemo(() => {
    const base = [2, 3, 4, 5].filter((n) => n <= maxTriggers);
    if (
      entryThreshold >= 1 &&
      entryThreshold <= maxTriggers &&
      !base.includes(entryThreshold)
    ) {
      return [...base, entryThreshold].sort((a, b) => a - b);
    }
    return base.length > 0 ? base : [Math.max(1, maxTriggers)];
  }, [entryThreshold, maxTriggers]);

  return (
    <div className="studio-feature-inspector" data-tour="features-inspector">
      <h2>Test scenario</h2>
      <OptionPills
        label={`${triggerPlural} on paid spin`}
        value={paidTriggers}
        presets={triggerCounts}
        onSelect={onSelectPaidTriggers}
      />
      <div className="studio-preview-line">
        <div className="studio-feature-row">
          <span>Trigger</span>
          <b>
            {entryThreshold}+ {triggerEntryPlural}
          </b>
        </div>
        <div className="studio-feature-row">
          <span>{config.conversion ? "Stages" : "Retriggers"}</span>
          <b>
            {config.conversion
              ? `${frame?.conversion?.stage ?? 0} of ${conversionStages}`
              : (frame?.retriggers ?? 0)}
          </b>
        </div>
      </div>
      <div className="studio-preview-line">
        <h3>Before multiplier</h3>
        <p>
          {value.winRules?.between === "highest"
            ? "Highest award only"
            : value.winRules?.between === "priority"
              ? "Priority order"
              : "All awards added"}
        </p>
        {frame?.breakdown.map((entry) => (
          <div className="studio-feature-row" key={entry.label}>
            <span>{entry.label}</span>
            <b>{formatSampleMultiplier(entry.amount)}</b>
          </div>
        ))}
      </div>
      <Button
        type="button"
        variant="secondary"
        wrap
        className="studio-preview-full"
        onClick={onRestart}
      >
        Restart round
      </Button>
      <Button
        type="button"
        wrap
        className="studio-preview-full"
        onClick={onEditTrigger}
      >
        Edit trigger
      </Button>
    </div>
  );
}
