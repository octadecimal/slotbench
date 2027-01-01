import { useState } from "react";
import {
  conversionSpins,
  conversionStageMarkers,
  conversionStages,
  conversionStageSpins,
  conversionTriggerMarkers,
} from "../../round-contract/composed";
import type {
  DraftFreeSpinsConfig,
  LinesDraft,
  LinesSymbol,
} from "../../model/lines-draft";
import type { Edit, FeaturePart } from "./presets";

const sourceLabels = ["First", "Second", "Third", "Fourth"] as const;
const heading: Partial<Record<FeaturePart, string>> = {
  entry: "Entry trigger",
  credit: "Win multiplier",
  retrigger: "Stages",
  exit: "Round end",
};
/** Marker, four sources and destination, which must all differ. */
const chosenCount = conversionStages + 2;

/** Why this game cannot use a conversion, in words for the author. */
function blocker(value: LinesDraft, config: DraftFreeSpinsConfig) {
  if (
    value.holdSpin ||
    value.gridEffects ||
    value.modeOverrides?.[config.modeId]?.gridEffects ||
    value.wagerModes?.some(({ enabled }) => enabled)
  )
    return "Convert symbol types needs Free Spins on its own: no Hold & Spin, Grid Effects, Ante Bet or Buy Bonus.";
  if (value.symbols.filter(({ enabled }) => enabled).length < chosenCount)
    return "Convert symbol types needs six enabled symbols: a marker, four sources and a destination.";
  return undefined;
}

/** The marker stays; the highest paying other symbol is the destination. */
function withConversion(
  value: LinesDraft,
  config: DraftFreeSpinsConfig,
): DraftFreeSpinsConfig {
  const enabled = value.symbols.filter(({ enabled }) => enabled);
  const marker =
    enabled.find(({ id }) => id === config.symbolId)?.id ?? enabled[0]!.id;
  const best = (symbol: string) =>
    Math.max(
      0,
      ...value.awards
        .filter(({ symbolId }) => symbolId === symbol)
        .map(({ multiplier }) => Number(multiplier)),
    );
  const ranked = enabled
    .map(({ id }) => id)
    .filter((id) => id !== marker)
    .sort((a, b) => best(b) - best(a));
  return {
    ...config,
    symbolId: marker,
    conversion: {
      sources: ranked.slice(1, 1 + conversionStages).reverse(),
      destination: ranked[0]!,
    },
  };
}

export function ConversionToggle({
  value,
  config,
  edit,
}: {
  value: LinesDraft;
  config: DraftFreeSpinsConfig;
  edit: Edit;
}) {
  const reason = config.conversion ? undefined : blocker(value, config);
  return (
    <>
      <label className="studio-feature-switchline">
        <input
          type="checkbox"
          checked={config.conversion !== undefined}
          disabled={reason !== undefined}
          onChange={(event) => {
            const on = event.currentTarget.checked;
            edit(
              on ? "Convert symbol types" : "Stop converting symbol types",
              (current) => {
                if (on)
                  return {
                    ...current,
                    freeSpins: withConversion(current, config),
                  };
                const freeSpins = { ...config };
                delete freeSpins.conversion;
                return { ...current, freeSpins };
              },
            );
          }}
        />
        Convert symbol types
      </label>
      {reason && <p className="studio-feature-notice">{reason}</p>}
    </>
  );
}

export function ConversionInspector({
  value,
  config,
  symbols,
  selected,
  edit,
}: {
  value: LinesDraft;
  config: DraftFreeSpinsConfig;
  symbols: readonly LinesSymbol[];
  selected: FeaturePart;
  edit: Edit;
}) {
  const { conversion } = config;
  // A repeat cannot be saved, so it waits here until the six differ again.
  const [pending, setPending] = useState<{
    readonly over: string;
    readonly values: readonly string[];
  }>();
  if (!conversion) return null;
  const saved = [
    config.symbolId,
    ...conversion.sources,
    conversion.destination,
  ];
  const over = saved.join(" ");
  const chosen = pending?.over === over ? pending.values : saved;
  // Each field changes alone: arrowing through a list must not move others.
  function choose(slot: number, symbol: string) {
    const next = [...chosen];
    next[slot] = symbol;
    if (new Set(next).size !== next.length) {
      setPending({ over, values: next });
      return;
    }
    setPending(undefined);
    edit("Edit symbol conversion", (current) => ({
      ...current,
      freeSpins: {
        ...config,
        symbolId: next[0]!,
        conversion: {
          sources: next.slice(1, 1 + conversionStages),
          destination: next[1 + conversionStages]!,
        },
      },
    }));
  }
  const labels = [
    "Marker",
    ...sourceLabels.map((order) => `${order} symbol`),
    "Destination",
  ];
  return (
    <>
      <h2>{heading[selected]}</h2>
      <ConversionToggle value={value} config={config} edit={edit} />
      <div className="studio-reel-shift-fields">
        {labels.map((label, slot) => (
          <label key={label}>
            {label}
            <select
              className="studio-reel-shift-control"
              value={chosen[slot]}
              onChange={(event) => choose(slot, event.currentTarget.value)}
            >
              {symbols.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {new Set(chosen).size !== chosen.length && (
        <p className="studio-feature-warning" role="status">
          Choose six different symbols.
        </p>
      )}
      <div className="studio-preview-line">
        <div className="studio-feature-row">
          <span>Trigger</span>
          <b>{conversionTriggerMarkers}+ markers on the paid grid</b>
        </div>
        <div className="studio-feature-row">
          <span>Starting spins</span>
          <b>{conversionSpins}</b>
        </div>
        <div className="studio-feature-row">
          <span>Each stage</span>
          <b>
            {conversionStageMarkers} markers · +{conversionStageSpins} spins
          </b>
        </div>
        <div className="studio-feature-row">
          <span>Most spins</span>
          <b>{conversionSpins + conversionStages * conversionStageSpins}</b>
        </div>
        <div className="studio-feature-row">
          <span>Multiplier</span>
          <b>1×</b>
        </div>
        <p>
          Each stage turns the next source into the destination on that spin and
          every spin after it. Only the converted grid pays.
        </p>
      </div>
    </>
  );
}
