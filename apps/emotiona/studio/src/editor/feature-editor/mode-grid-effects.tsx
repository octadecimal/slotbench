import { segmentedClassName } from "@slotbench/ui/segmented";
import { Button, buttonClassName } from "@slotbench/ui/button";
import { useState } from "react";
import { draftDimensions } from "../../model/grid-dimensions";
import {
  defaultFeatureGridEffects,
  enableGridEffects,
  GridEffectsConfigForm,
  hasAlternateWager,
} from "../grid-effects-editor";
import {
  defaultHoldSpinGridEffects,
  holdSpinModeId,
  withoutGridEffects,
} from "../../model/lines-draft";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  LinesDraft,
  LinesSymbol,
} from "../../model/lines-draft";
import {
  linesMode,
  resolveModeDraft,
  setModeGridEffects,
} from "../../model/mode-overrides";
import { summarizeGridEffects } from "./presets";
import type { Edit } from "./presets";

export function PerModeGridEffectsCard({
  value,
  freeSpins,
  holdSpin,
  symbols,
  edit,
}: {
  value: LinesDraft;
  freeSpins: DraftFreeSpinsConfig | undefined;
  holdSpin: DraftHoldSpinConfig | undefined;
  symbols: readonly LinesSymbol[];
  edit: Edit;
}) {
  const [requestedMode, setRequestedMode] = useState<
    "base" | "free-spins" | "hold-spin"
  >(holdSpin && !freeSpins ? "hold-spin" : "base");
  const targetMode: "base" | "free-spins" | "hold-spin" =
    requestedMode === "free-spins" && !freeSpins
      ? "base"
      : requestedMode === "hold-spin" && !holdSpin
        ? "base"
        : requestedMode;
  const fsModeId = freeSpins?.modeId ?? "free-spins";
  const fsOverride = freeSpins
    ? value.modeOverrides?.[fsModeId]?.gridEffects
    : undefined;
  const fsState: "inherit" | "disabled" | "override" =
    fsOverride === undefined
      ? "inherit"
      : fsOverride === null
        ? "disabled"
        : "override";
  const hsModeId = holdSpin?.modeId ?? holdSpinModeId;
  const hsOverride = holdSpin
    ? value.modeOverrides?.[hsModeId]?.gridEffects
    : undefined;

  const dimensions = draftDimensions(value);
  return (
    <section
      className="studio-preview-card studio-features studio-grid-mode-card"
      aria-label="Per-mode Grid effects"
    >
      <div className="studio-feature-head">
        <h3>Grid effects</h3>
        <div
          className={segmentedClassName()}
          role="group"
          aria-label="Grid effects mode"
        >
          <button
            type="button"
            aria-pressed={targetMode === "base"}
            onClick={() => setRequestedMode("base")}
          >
            Base game
          </button>
          {freeSpins && (
            <button
              type="button"
              aria-pressed={targetMode === "free-spins"}
              onClick={() => setRequestedMode("free-spins")}
            >
              Free Spins
            </button>
          )}
          {holdSpin && (
            <button
              type="button"
              aria-pressed={targetMode === "hold-spin"}
              onClick={() => setRequestedMode("hold-spin")}
            >
              Hold &amp; Spin
            </button>
          )}
        </div>
      </div>

      {targetMode === "base" ? (
        value.gridEffects ? (
          <div className="studio-grid-mode-body">
            <GridEffectsConfigForm
              config={value.gridEffects}
              symbols={symbols}
              dimensions={dimensions}
              allowFeatureScope={false}
              allowCascadeMultipliers
              allowCollectMarker={
                !freeSpins && !holdSpin && !hasAlternateWager(value)
              }
              onSave={(label, next) =>
                edit(label, (current) =>
                  setModeGridEffects(current, linesMode.id, next),
                )
              }
            />
            <div className="studio-preview-actions studio-preview-line">
              <Button
                type="button"
                variant="danger"
                onClick={() =>
                  edit("Disable Base Grid Effects", withoutGridEffects)
                }
              >
                Disable Base Grid effects
              </Button>
            </div>
          </div>
        ) : (
          <div className="studio-grid-mode-empty">
            <p className="studio-feature-notice">
              Off on Base game. Add cascades, respins, mystery reveals, or coin
              collection alongside your features.
            </p>
            <div className="studio-preview-actions">
              <Button
                type="button"
                variant="secondary"
                disabled={symbols.length === 0}
                onClick={() =>
                  edit("Enable Base Grid Effects", enableGridEffects)
                }
              >
                Enable Grid effects
              </Button>
            </div>
          </div>
        )
      ) : targetMode === "free-spins" && freeSpins ? (
        <div className="studio-grid-mode-body">
          <div
            className="studio-feature-options studio-grid-mode-policy"
            role="group"
            aria-label="Free Spins Grid effects policy"
          >
            <button
              type="button"
              className={
                fsState === "inherit"
                  ? buttonClassName({ wrap: true })
                  : undefined
              }
              aria-pressed={fsState === "inherit"}
              onClick={() =>
                edit("Inherit Free Spins Grid Effects", (current) =>
                  setModeGridEffects(current, fsModeId, undefined),
                )
              }
            >
              Inherit from Base
            </button>
            <button
              type="button"
              className={
                fsState === "disabled"
                  ? buttonClassName({ wrap: true })
                  : undefined
              }
              aria-pressed={fsState === "disabled"}
              onClick={() =>
                edit("Disable Free Spins Grid Effects", (current) =>
                  setModeGridEffects(current, fsModeId, null),
                )
              }
            >
              Disable in Free Spins
            </button>
            <button
              type="button"
              className={
                fsState === "override"
                  ? buttonClassName({ wrap: true })
                  : undefined
              }
              aria-pressed={fsState === "override"}
              onClick={() => {
                if (fsState === "override") return;
                edit("Override Free Spins Grid Effects", (current) =>
                  setModeGridEffects(
                    current,
                    fsModeId,
                    current.gridEffects
                      ? structuredClone(current.gridEffects)
                      : defaultFeatureGridEffects(current),
                  ),
                );
              }}
            >
              Override in Free Spins
            </button>
          </div>
          {fsState === "inherit" && (
            <p className="studio-feature-notice">
              Inherits Base game Grid effects:{" "}
              <strong>
                {summarizeGridEffects(
                  resolveModeDraft(value, fsModeId).draft.gridEffects,
                )}
              </strong>
              .
            </p>
          )}
          {fsState === "disabled" && (
            <p className="studio-feature-notice">
              Grid effects are explicitly disabled during Free Spins, even if
              active in Base game.
            </p>
          )}
          {fsState === "override" && fsOverride && (
            <GridEffectsConfigForm
              config={fsOverride}
              symbols={symbols}
              dimensions={dimensions}
              allowFeatureScope
              onSave={(label, next) =>
                edit(`Free Spins: ${label}`, (current) =>
                  setModeGridEffects(current, fsModeId, next),
                )
              }
            />
          )}
        </div>
      ) : holdSpin ? (
        <div className="studio-grid-mode-body">
          <p className="studio-feature-notice">
            Hold &amp; Spin requires an explicit Grid effects configuration with
            exactly one Lock weighted coins action targeting its trigger symbol.
          </p>
          {hsOverride ? (
            <GridEffectsConfigForm
              config={hsOverride}
              symbols={symbols}
              dimensions={dimensions}
              allowFeatureScope
              allowLock
              requiredLockSymbolId={holdSpin.symbolId}
              onRestoreDefaultLock={() =>
                edit("Restore Hold & Spin Lock action", (current) =>
                  setModeGridEffects(
                    current,
                    hsModeId,
                    defaultHoldSpinGridEffects(holdSpin.symbolId),
                  ),
                )
              }
              onSave={(label, next) =>
                edit(`Hold & Spin: ${label}`, (current) =>
                  setModeGridEffects(current, hsModeId, next),
                )
              }
            />
          ) : (
            <div className="studio-preview-actions">
              <Button
                type="button"
                variant="secondary"
                onClick={() =>
                  edit("Restore Hold & Spin Lock action", (current) =>
                    setModeGridEffects(
                      current,
                      hsModeId,
                      defaultHoldSpinGridEffects(holdSpin.symbolId),
                    ),
                  )
                }
              >
                Restore default Lock action
              </Button>
            </div>
          )}
        </div>
      ) : null}
    </section>
  );
}
