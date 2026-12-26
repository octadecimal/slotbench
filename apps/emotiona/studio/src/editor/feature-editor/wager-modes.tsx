import { Button, buttonClassName } from "@slotbench/ui/button";
import { Toggle } from "@slotbench/ui/toggle";
import { useEffect, useState } from "react";
import { draftActiveCellCount } from "../../model/grid-dimensions";
import type { LinesDraft } from "../../model/lines-draft";
import {
  anteBetCostPresets,
  boostAnteTriggerReels,
  buyBonusCostPresets,
  cleanupOrphanedWagerModes,
  defaultAnteBetMode,
  defaultBuyBonusMode,
  formatWagerMultiple,
  maxPossibleRtpRatio,
  parseWagerMultipleToMicros,
} from "../../model/wager-modes";
import type {
  DraftAnteBetMode,
  DraftBuyBonusMode,
  DraftWagerMode,
} from "../../model/wager-modes";
import type { Edit } from "./presets";

function upsertWagerMode(draft: LinesDraft, mode: DraftWagerMode): LinesDraft {
  const existing = draft.wagerModes ?? [];
  const index = existing.findIndex((item) => item.id === mode.id);
  const nextModes =
    index >= 0
      ? existing.map((item, idx) => (idx === index ? mode : item))
      : [...existing, mode];
  return cleanupOrphanedWagerModes({
    ...draft,
    wagerModes: nextModes,
  });
}

function WagerCostControl({
  idPrefix,
  label,
  cost,
  presets,
  onSelectCost,
}: {
  readonly idPrefix: string;
  readonly label: string;
  readonly cost: string;
  readonly presets: readonly string[];
  readonly onSelectCost: (nextCostMicros: string) => void;
}) {
  const formattedCurrent = formatWagerMultiple(cost).replace(/×$/u, "");
  const [customInput, setCustomInput] = useState(formattedCurrent);
  const [inputError, setInputError] = useState("");

  useEffect(() => {
    setCustomInput(formatWagerMultiple(cost).replace(/×$/u, ""));
    setInputError("");
  }, [cost]);

  return (
    <div className="studio-wager-cost">
      <div
        className="studio-feature-options studio-wager-presets"
        role="group"
        aria-label={`${label} cost presets`}
      >
        {presets.map((preset) => (
          <button
            key={preset}
            type="button"
            className={
              cost === preset ? buttonClassName({ wrap: true }) : undefined
            }
            aria-pressed={cost === preset}
            onClick={() => onSelectCost(preset)}
          >
            {formatWagerMultiple(preset)}
          </button>
        ))}
      </div>
      <form
        className="studio-wager-custom-form"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = parseWagerMultipleToMicros(customInput);
          if (!parsed) {
            setInputError("Enter a multiplier between 1× and 10,000×.");
            return;
          }
          setInputError("");
          onSelectCost(parsed);
        }}
      >
        <label htmlFor={`${idPrefix}-custom-cost`}>
          Custom cost (× base)
          <input
            id={`${idPrefix}-custom-cost`}
            type="text"
            inputMode="decimal"
            value={customInput}
            onChange={(event) => {
              setCustomInput(event.currentTarget.value);
              setInputError("");
            }}
            aria-label={`${label} custom cost`}
          />
        </label>
        <Button type="submit" variant="secondary" wrap>
          Apply cost
        </Button>
      </form>
      {inputError && (
        <p className="studio-feature-warning" role="alert">
          {inputError}
        </p>
      )}
    </div>
  );
}

export interface WagerModesPanelProps {
  readonly value: LinesDraft;
  readonly edit: Edit;
  readonly onEditAnteReels?: (anteModeId: string) => void;
}

export function WagerModesPanel({
  value,
  edit,
  onEditAnteReels,
}: WagerModesPanelProps) {
  const activeCellsCount = draftActiveCellCount(value);
  const anteMode = value.wagerModes?.find(
    (mode): mode is DraftAnteBetMode => mode.kind === "ante-bet",
  );
  const anteEnabled = Boolean(anteMode?.enabled);

  const enabledFeatures: readonly {
    readonly modeId: string;
    readonly name: string;
    readonly defaultThreshold: number;
    readonly entrySummary: string;
  }[] = [
    ...(value.freeSpins
      ? [
          {
            modeId: value.freeSpins.modeId,
            name: "Free Spins",
            defaultThreshold: value.freeSpins.entryThreshold,
            entrySummary: `Direct Free Spins · ${value.freeSpins.initialSpins} ${value.freeSpins.initialSpins === 1 ? "spin" : "spins"}`,
          },
        ]
      : []),
    ...(value.holdSpin
      ? [
          {
            modeId: value.holdSpin.modeId,
            name: "Hold & Spin",
            defaultThreshold: value.holdSpin.entryThreshold,
            entrySummary: value.holdSpin.carryTriggerHolds
              ? `Direct Hold & Spin · carries ${value.holdSpin.entryThreshold} seeded ${value.holdSpin.entryThreshold === 1 ? "coin" : "coins"}`
              : `Direct Hold & Spin · ${value.holdSpin.initialSpins} resetting ${value.holdSpin.initialSpins === 1 ? "respin" : "respins"}`,
          },
        ]
      : []),
  ];

  const isNaturalLimit = value.maximumReturnPolicy?.kind === "natural-limit";

  return (
    <section
      className="studio-preview-card studio-features studio-wager-panel"
      aria-label="Wager modes"
      data-tour="features-wager-modes"
    >
      <div className="studio-feature-head">
        <h2>Wager modes</h2>
        <span className="studio-preview-muted">Ante Bet &amp; Buy Bonus</span>
      </div>

      {/* Ante Bet Section */}
      <div className="studio-wager-section">
        <div className="studio-wager-section-head">
          <div>
            <h3>Ante Bet</h3>
            <p className="studio-preview-muted">
              Optional higher-cost paid spin with boosted trigger odds or lower
              entry thresholds.
            </p>
          </div>
          <Toggle
            aria-label="Ante Bet"
            checked={anteEnabled}
            onClick={() => {
              const checked = !anteEnabled;
              edit(
                checked ? "Enable Ante Bet" : "Disable Ante Bet",
                (current) => {
                  const existing = current.wagerModes?.find(
                    (mode): mode is DraftAnteBetMode =>
                      mode.kind === "ante-bet",
                  );
                  if (checked) {
                    return upsertWagerMode(
                      current,
                      existing
                        ? { ...existing, enabled: true }
                        : defaultAnteBetMode(),
                    );
                  }
                  if (!existing) return current;
                  return upsertWagerMode(current, {
                    ...existing,
                    enabled: false,
                  });
                },
              );
            }}
          />
        </div>

        {anteEnabled && anteMode && (
          <div className="studio-wager-body">
            <WagerCostControl
              idPrefix={`ante-${anteMode.id}`}
              label="Ante Bet"
              cost={anteMode.cost}
              presets={anteBetCostPresets}
              onSelectCost={(nextCost) =>
                edit(
                  `Set Ante Bet cost to ${formatWagerMultiple(nextCost)}`,
                  (current) => {
                    const existing =
                      current.wagerModes?.find(
                        (mode): mode is DraftAnteBetMode =>
                          mode.id === anteMode.id && mode.kind === "ante-bet",
                      ) ?? defaultAnteBetMode();
                    return upsertWagerMode(current, {
                      ...existing,
                      enabled: true,
                      cost: nextCost,
                    });
                  },
                )
              }
            />

            {enabledFeatures.length > 0 && (
              <div className="studio-wager-overrides">
                <span className="studio-feature-field-label">
                  Entry threshold overrides (1–{activeCellsCount})
                </span>
                <div className="studio-wager-override-grid">
                  {enabledFeatures.map((feat) => {
                    const overrideVal =
                      anteMode.triggerOverrides?.[feat.modeId];
                    const effectiveVal = overrideVal ?? feat.defaultThreshold;
                    return (
                      <label
                        key={feat.modeId}
                        className="studio-wager-override-field"
                      >
                        <span>
                          {feat.name} entry
                          <small>
                            {overrideVal !== undefined
                              ? ` (base ${feat.defaultThreshold})`
                              : " (inherited)"}
                          </small>
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={activeCellsCount}
                          step={1}
                          aria-label={`${feat.name} Ante Bet entry threshold`}
                          value={effectiveVal}
                          onChange={(event) => {
                            const nextVal = Number(event.currentTarget.value);
                            if (
                              !Number.isInteger(nextVal) ||
                              nextVal < 1 ||
                              nextVal > activeCellsCount
                            ) {
                              return;
                            }
                            edit(
                              `Set Ante Bet ${feat.name} entry threshold`,
                              (current) => {
                                const existing =
                                  current.wagerModes?.find(
                                    (mode): mode is DraftAnteBetMode =>
                                      mode.id === anteMode.id &&
                                      mode.kind === "ante-bet",
                                  ) ?? defaultAnteBetMode();
                                const nextMap: Record<string, number> = {
                                  ...(existing.triggerOverrides ?? {}),
                                };
                                if (nextVal === feat.defaultThreshold) {
                                  delete nextMap[feat.modeId];
                                } else {
                                  nextMap[feat.modeId] = nextVal;
                                }
                                const nextAnte: DraftAnteBetMode =
                                  Object.keys(nextMap).length > 0
                                    ? {
                                        ...existing,
                                        triggerOverrides: nextMap,
                                      }
                                    : {
                                        id: existing.id,
                                        kind: "ante-bet",
                                        label: existing.label,
                                        enabled: existing.enabled,
                                        cost: existing.cost,
                                      };
                                return upsertWagerMode(current, nextAnte);
                              },
                            );
                          }}
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="studio-preview-actions studio-wager-actions">
              <Button
                type="button"
                wrap
                disabled={enabledFeatures.length === 0}
                onClick={() =>
                  edit("Boost Ante Bet trigger symbol", (current) =>
                    boostAnteTriggerReels(current, anteMode.id),
                  )
                }
              >
                Boost trigger symbol
              </Button>
              {onEditAnteReels && (
                <Button
                  type="button"
                  variant="secondary"
                  wrap
                  onClick={() => onEditAnteReels(anteMode.id)}
                >
                  Edit Ante Reels ↗
                </Button>
              )}
            </div>
            {enabledFeatures.length === 0 && (
              <p className="studio-preview-muted">
                Enable Free Spins or Hold &amp; Spin to boost trigger symbols on
                Ante Bet reels.
              </p>
            )}
          </div>
        )}
      </div>

      {/* Buy Bonus Section */}
      <div className="studio-wager-section studio-preview-line">
        <div className="studio-wager-section-head">
          <div>
            <h3>Buy Bonus</h3>
            <p className="studio-preview-muted">
              Direct entry into an enabled feature without a base spin.
            </p>
          </div>
        </div>

        {enabledFeatures.length === 0 ? (
          <p className="studio-preview-muted studio-wager-empty">
            Enable Free Spins or Hold &amp; Spin above to configure Buy Bonus
            modes.
          </p>
        ) : (
          <div className="studio-wager-buy-list">
            {enabledFeatures.map((feat) => {
              const buyMode = value.wagerModes?.find(
                (mode): mode is DraftBuyBonusMode =>
                  mode.kind === "buy-bonus" &&
                  mode.featureModeId === feat.modeId,
              );
              const buyEnabled = Boolean(buyMode?.enabled);
              const buyCap =
                (buyMode && value.wagerTargets?.[buyMode.id]?.cap) ??
                value.targets.cap;
              const ratio = buyMode
                ? maxPossibleRtpRatio(buyCap, BigInt(buyMode.cost))
                : 0;
              const capLimitsRtp = !isNaturalLimit && buyEnabled && ratio < 1.0;

              return (
                <div
                  key={feat.modeId}
                  className="studio-wager-buy-card"
                  data-buy-feature={feat.modeId}
                >
                  <div className="studio-wager-section-head">
                    <div>
                      <strong>Buy {feat.name}</strong>
                      <p className="studio-preview-muted">
                        {feat.entrySummary}
                      </p>
                    </div>
                    <Toggle
                      aria-label={`Buy ${feat.name}`}
                      checked={buyEnabled}
                      onClick={() => {
                        const checked = !buyEnabled;
                        edit(
                          checked
                            ? `Enable Buy ${feat.name}`
                            : `Disable Buy ${feat.name}`,
                          (current) => {
                            const existing = current.wagerModes?.find(
                              (mode): mode is DraftBuyBonusMode =>
                                mode.kind === "buy-bonus" &&
                                mode.featureModeId === feat.modeId,
                            );
                            if (checked) {
                              return upsertWagerMode(
                                current,
                                existing
                                  ? { ...existing, enabled: true }
                                  : defaultBuyBonusMode(feat.modeId),
                              );
                            }
                            if (!existing) return current;
                            return upsertWagerMode(current, {
                              ...existing,
                              enabled: false,
                            });
                          },
                        );
                      }}
                    />
                  </div>

                  {buyEnabled && buyMode && (
                    <div className="studio-wager-body">
                      <WagerCostControl
                        idPrefix={`buy-${feat.modeId}`}
                        label={`Buy ${feat.name}`}
                        cost={buyMode.cost}
                        presets={buyBonusCostPresets}
                        onSelectCost={(nextCost) =>
                          edit(
                            `Set Buy ${feat.name} cost to ${formatWagerMultiple(nextCost)}`,
                            (current) => {
                              const existing =
                                current.wagerModes?.find(
                                  (mode): mode is DraftBuyBonusMode =>
                                    mode.id === buyMode.id &&
                                    mode.kind === "buy-bonus",
                                ) ?? defaultBuyBonusMode(feat.modeId);
                              return upsertWagerMode(current, {
                                ...existing,
                                enabled: true,
                                cost: nextCost,
                              });
                            },
                          )
                        }
                      />

                      <div
                        className={
                          capLimitsRtp
                            ? "studio-feature-warning studio-wager-cap-indicator"
                            : "studio-wager-cap-indicator"
                        }
                        data-warning={capLimitsRtp ? "true" : undefined}
                        role="status"
                      >
                        {isNaturalLimit ? (
                          <span>
                            Max RTP: uncapped (Natural limit policy) · cost{" "}
                            {formatWagerMultiple(buyMode.cost)}
                          </span>
                        ) : (
                          <span>
                            Max RTP: {(ratio * 100).toFixed(1)}% (cap{" "}
                            {formatWagerMultiple(buyCap)} / cost{" "}
                            {formatWagerMultiple(buyMode.cost)})
                            {capLimitsRtp
                              ? " — cap is below Buy Bonus cost; raise target cap or lower cost."
                              : ""}
                          </span>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
