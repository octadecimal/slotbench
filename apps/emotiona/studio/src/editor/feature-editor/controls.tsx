import { Button } from "@slotbench/ui/button";
import { Segmented as SegmentedRadioGroup } from "@slotbench/ui/segmented";
import { useState } from "react";
import {
  conversionSpins,
  conversionStageMarkers,
  conversionStages,
  conversionStageSpins,
} from "../../round-contract/composed";
import { freeSpinsFields } from "../../round-contract/free-spins";
import { formatAmount } from "../../round-player/frame";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  LinesSymbol,
} from "../../model/lines-draft";
import type { NumericField } from "./presets";

export function OptionPills({
  label,
  value,
  presets,
  suffix = "",
  onSelect,
}: {
  label: string;
  value: number;
  presets: readonly number[];
  suffix?: string;
  onSelect: (next: number) => void;
}) {
  if (presets.length === 0) return null;
  return (
    <div className="studio-feature-field">
      <span className="studio-feature-field-label">{label}</span>
      <SegmentedRadioGroup
        ariaLabel={`${label} presets`}
        value={value}
        options={presets.map((preset) => ({
          value: preset,
          label: `${preset}${suffix}`,
        }))}
        onChange={onSelect}
      />
    </div>
  );
}

export function CustomValuesDisclosure({
  config,
  symbols,
  fields,
  includeSymbol,
  maxThreshold,
  hasNonPreset,
  onSave,
}: {
  config: DraftFreeSpinsConfig;
  symbols: readonly LinesSymbol[];
  fields: readonly NumericField[];
  includeSymbol?: boolean;
  maxThreshold?: number;
  hasNonPreset: boolean;
  onSave: (patch: Partial<DraftFreeSpinsConfig>) => void;
}) {
  const [open, setOpen] = useState(hasNonPreset);
  const effectiveOpen = open || hasNonPreset;

  return (
    <details
      className="studio-feature-custom"
      open={effectiveOpen}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Custom values</summary>
      <form
        key={JSON.stringify([
          config.symbolId,
          ...fields.map((field) => config[field]),
        ])}
        className="studio-feature-custom-form"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          const patch: {
            -readonly [
              K in keyof DraftFreeSpinsConfig
            ]?: DraftFreeSpinsConfig[K];
          } = {};
          if (includeSymbol) {
            const symbol = form.get("symbolId");
            if (typeof symbol === "string") patch.symbolId = symbol;
          }
          for (const key of fields) {
            patch[key] = Number(form.get(key));
          }
          onSave(patch);
        }}
      >
        {includeSymbol && (
          <label>
            Trigger symbol
            <select name="symbolId" defaultValue={config.symbolId}>
              {symbols.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}
        {fields.map((key) => {
          const { label, min, max } = freeSpinsFields[key];
          const fieldMax =
            maxThreshold !== undefined &&
            (key === "entryThreshold" || key === "retriggerThreshold")
              ? Math.min(64, maxThreshold)
              : max;
          return (
            <label key={key}>
              {label}
              <input
                required
                name={key}
                type="number"
                step={1}
                min={min}
                max={fieldMax}
                defaultValue={config[key]}
              />
            </label>
          );
        })}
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
  );
}

export function FeatureActions({
  canEnable,
  onEnableFreeSpins,
  onEnableHoldSpin,
  onEnableGridEffects,
  disable,
}: {
  canEnable: boolean;
  onEnableFreeSpins?: (() => void) | undefined;
  onEnableHoldSpin?: (() => void) | undefined;
  onEnableGridEffects?: (() => void) | undefined;
  disable?: readonly { label: string; onClick: () => void }[];
}) {
  const enable = [
    { label: "Enable Free Spins", onClick: onEnableFreeSpins },
    { label: "Enable Hold & Spin", onClick: onEnableHoldSpin },
    { label: "Enable Grid effects", onClick: onEnableGridEffects },
  ];
  return (
    <div className="studio-feature-actions">
      {enable.map(
        ({ label, onClick }) =>
          onClick && (
            <Button
              key={label}
              type="button"
              variant="secondary"
              disabled={!canEnable}
              onClick={onClick}
            >
              {label}
            </Button>
          ),
      )}
      {disable?.map(({ label, onClick }) => (
        <Button key={label} type="button" variant="danger" onClick={onClick}>
          {label}
        </Button>
      ))}
    </div>
  );
}

export function FeatureDetails({
  config,
  holdSpin,
  open,
  onToggle,
  children,
}: {
  config?: DraftFreeSpinsConfig;
  holdSpin?: DraftHoldSpinConfig;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: React.ReactNode;
}) {
  const stepOn = config?.stepOn ?? "spin";
  return (
    <details
      className="studio-feature-details"
      open={open}
      onToggle={(event) => onToggle(event.currentTarget.open)}
    >
      <summary>Details</summary>
      <p>What a round keeps track of, and when it resets.</p>
      <dl>
        <dt>
          Round total <code>credited total</code>
        </dt>
        <dd>Starts at 0 for each paid round.</dd>
        {config && (
          <>
            <dt>
              Free Spins left <code>spins-remaining</code>
            </dt>
            <dd>
              {config.conversion
                ? `Starts at ${conversionSpins} on entry and adds +${conversionStageSpins} for each new stage.`
                : `Starts at ${config.initialSpins} on entry and adds +${config.retriggerSpins} on retrigger.`}
            </dd>
            <dt>
              Free Spins multiplier{" "}
              <code>next-multiplier / current-multiplier</code>
            </dt>
            <dd>
              {config.conversion
                ? "Stays at 1×."
                : `Starts at ${config.initialMultiplier}× on entry${
                    stepOn === "cascade" && config.resetPerSpin
                      ? " and resets to starting multiplier each free spin."
                      : "."
                  }`}
            </dd>
            {config.conversion && (
              <>
                <dt>
                  Marker progress <code>conversion-progress</code>
                </dt>
                <dd>
                  Starts at 0 on entry, counts up to{" "}
                  {conversionStages * conversionStageMarkers} and clears when
                  Free Spins end.
                </dd>
              </>
            )}
          </>
        )}
        {holdSpin && (
          <>
            <dt>
              Hold &amp; Spin respins left <code>spins-remaining</code>
            </dt>
            <dd>
              Starts at {holdSpin.initialSpins} on entry and resets to{" "}
              {holdSpin.initialSpins} whenever a new coin locks.
            </dd>
            <dt>
              Hold &amp; Spin locked coins <code>lockedValues</code>
            </dt>
            <dd>
              Persists across respins
              {holdSpin.carryTriggerHolds
                ? " (including carried trigger coins)"
                : ""}{" "}
              and credits on feature exit
              {holdSpin.fullGridBonus
                ? ` after the ${formatAmount(BigInt(holdSpin.fullGridBonus))} full-grid bonus.`
                : "."}
            </dd>
          </>
        )}
      </dl>
      {children}
    </details>
  );
}
