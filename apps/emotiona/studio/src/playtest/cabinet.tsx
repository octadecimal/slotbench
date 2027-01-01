import { Chip } from "@slotbench/ui/chip";
import { menuKeyClassName, menuClassName, MenuItem } from "@slotbench/ui/menu";
import { Button, buttonClassName } from "@slotbench/ui/button";
import * as Popover from "@radix-ui/react-popover";
import { memo, useEffect, useMemo, useRef, type ReactNode } from "react";
import type { CSSProperties } from "react";
import {
  cellKey,
  cellMotionClasses,
  cellStyleVars,
  type CellMotion,
} from "../grid-motion";
import { isActive } from "../round-contract/topology";
import type { Layout } from "../round-contract/topology";
import type { LinesSymbol } from "../model/lines-draft";
import { GameLogo, SymbolGlyph } from "../stage-kit/symbol-glyph";
import type { VisualThemeKit } from "../model/theme-kit";
import { useDisplayFormatters } from "../preferences/format";
import {
  type DraftAnteBetMode,
  type DraftBuyBonusMode,
} from "../model/wager-modes";
import {
  wagerMicros,
  type AmountTone,
  type CabinetGrid,
  type CabinetPayline,
  type OutcomeChip,
} from "./choreography";
import { cabinetGeometry, type MotionBeatKind } from "./motion";
import { DraftPopover } from "../stage-kit/dismissal";

export type PlaytestSpeed = 1 | 2 | 0;
export type CabinetMode = "base" | "feature" | "cascade" | "hold-spin";

export interface CabinetFrameState {
  readonly mode: CabinetMode;
  readonly grid: CabinetGrid;
  readonly gridKey: number;
  readonly layout?: Layout | undefined;
  readonly winCells: ReadonlySet<string>;
  readonly winLines: readonly CabinetPayline[];
  readonly heldCells: ReadonlySet<string>;
  readonly featureHeldCells: ReadonlySet<string>;
  readonly lockedValues: ReadonlyMap<string, bigint>;
  readonly changedCells: ReadonlySet<string>;
  readonly nearMissCols: readonly number[];
  readonly cellMotions?: ReadonlyMap<string, CellMotion> | undefined;
  readonly motionBeat?: MotionBeatKind | undefined;
  readonly motionLabel?: string | undefined;
  readonly isTrigger: boolean;
  readonly hudBadge: string;
  readonly hudBadgeTone: "mint" | "feature" | "cascade" | "hold-spin";
  readonly hudText: string;
  readonly hudMetaLabel: string;
  readonly hudMetaValue: string;
  readonly showSkipFeature: boolean;
  readonly amountText: string;
  readonly amountTone: AmountTone;
  readonly outcomeSub: string;
  readonly chips: readonly OutcomeChip[];
  readonly canInspectLatest: boolean;
}

export interface AutoSpinStopRules {
  readonly stopOnFeature: boolean;
  readonly stopOnBig: boolean;
  readonly stopOnZero: boolean;
}

export interface CabinetWagerDeckProps {
  readonly anteMode?: DraftAnteBetMode | undefined;
  readonly anteActive: boolean;
  readonly buyModes: readonly DraftBuyBonusMode[];
  readonly spinCostText: string;
  readonly lockedLabel?: string | undefined;
  readonly controlsDisabled: boolean;
  readonly disabledReason?: string | undefined;
  readonly onToggleAnte?: (() => void) | undefined;
  readonly onBuyBonus?: ((mode: DraftBuyBonusMode) => void) | undefined;
}

export interface LiveMathCabinetProps {
  readonly frame: CabinetFrameState;
  readonly phone?: boolean;
  readonly spinNumber?: number;
  readonly seedTag?: string;
  readonly playback?: ReactNode;
  readonly newSeed?: ReactNode;
  readonly symbols: readonly LinesSymbol[];
  readonly layout?: Layout | undefined;
  readonly themeKit?: VisualThemeKit | undefined;
  readonly spinDisabled: boolean;
  readonly autoDisabled: boolean;
  readonly spinning: boolean;
  readonly autoRemaining: number;
  readonly stopRules: AutoSpinStopRules;
  readonly wagerDeck?: CabinetWagerDeckProps | undefined;
  readonly onSpin: () => void;
  readonly onSkipFeature: () => void;
  readonly onStartAuto: (count: number) => void;
  readonly onStopAuto: () => void;
  readonly onToggleStopRule: (key: keyof AutoSpinStopRules) => void;
  readonly onInspectLatest?: (() => void) | undefined;
}

const autoPresets = [10, 25, 50] as const;

function buildPaylinePath(line: CabinetPayline): string {
  return line.points
    .map(([col, row], idx) => {
      const x = 50 + col * 100;
      const y = 50 + row * 100;
      return `${idx === 0 ? "M" : "L"}${x} ${y}`;
    })
    .join(" ");
}

const ReelCell = memo(function ReelCell({
  position,
  symbolId,
  symbol,
  inactive,
  winning,
  trigger,
  dimmed,
  featureHeld,
  spinHeld,
  lockedCoinText,
  changed,
  motion,
}: {
  readonly position: string;
  readonly symbolId: string | null;
  readonly symbol: LinesSymbol | undefined;
  readonly inactive: boolean;
  readonly winning: boolean;
  readonly trigger: boolean;
  readonly dimmed: boolean;
  readonly featureHeld: boolean;
  readonly spinHeld: boolean;
  readonly lockedCoinText: string | undefined;
  readonly changed: boolean;
  readonly motion: CellMotion | undefined;
}) {
  const held = spinHeld || featureHeld;
  const barrier = inactive || held || motion?.kind === "barrier";
  const kind = motion?.kind ?? (barrier ? "barrier" : "stay");
  if (inactive) {
    return (
      <div
        className="pt-cell is-inactive gm-layer-barrier"
        data-cell={position}
        data-pos={position}
        data-inactive="true"
        data-motion-kind={kind}
        aria-hidden="true"
      />
    );
  }

  const classes = ["pt-cell", "ui-tile"];
  if (barrier) classes.push("gm-layer-barrier");
  else if (kind === "clear" || kind === "collect")
    classes.push("gm-layer-clear");
  else classes.push(winning ? "gm-layer-win" : "gm-layer-tile");
  if (winning) classes.push("ui-tile-win", trigger ? "is-trigger" : "is-win");
  if (lockedCoinText !== undefined) classes.push("is-locked-coin");
  else if (featureHeld) classes.push("is-feature-held");
  else if (spinHeld && !winning) classes.push("is-held");
  else if (dimmed) classes.push("ui-tile-dim");
  if (motion && kind !== "barrier") classes.push(...cellMotionClasses(motion));

  return (
    <div
      className={classes.join(" ")}
      style={motion ? cellStyleVars(motion) : undefined}
      data-cell={position}
      data-pos={position}
      data-motion-kind={kind}
      data-symbol={symbolId ?? ""}
      data-empty={symbolId === null ? "true" : undefined}
      data-held={held ? "true" : undefined}
      data-hold-scope={featureHeld ? "feature" : spinHeld ? "spin" : undefined}
      data-locked-value={lockedCoinText}
      data-changed={changed ? "true" : undefined}
    >
      {lockedCoinText !== undefined ? (
        <span className="pt-cell-tag locked-coin">{lockedCoinText}</span>
      ) : featureHeld ? (
        <span className="pt-cell-tag feature-held">STICKY</span>
      ) : spinHeld ? (
        <span className="pt-cell-tag held">HELD</span>
      ) : null}
      {symbol ? (
        <SymbolGlyph symbol={symbol} />
      ) : (
        <span className="pt-cell-empty" aria-hidden="true">
          ·
        </span>
      )}
      <span className="pt-cell-label ui-sr-only">
        {symbol?.name ?? symbolId ?? "Empty"}
      </span>
    </div>
  );
});

const ReelGridStage = memo(function ReelGridStage({
  grid,
  gridKey,
  layout,
  symbolById,
  winCells,
  winLines,
  heldCells,
  featureHeldCells,
  lockedValues,
  changedCells,
  nearMissCols,
  cellMotions,
  motionBeat = "idle",
  isTrigger,
}: {
  readonly grid: CabinetGrid;
  readonly gridKey: number;
  readonly layout?: Layout | undefined;
  readonly symbolById: ReadonlyMap<string, LinesSymbol>;
  readonly winCells: ReadonlySet<string>;
  readonly winLines: readonly CabinetPayline[];
  readonly heldCells: ReadonlySet<string>;
  readonly featureHeldCells: ReadonlySet<string>;
  readonly lockedValues: ReadonlyMap<string, bigint>;
  readonly changedCells: ReadonlySet<string>;
  readonly nearMissCols: readonly number[];
  readonly cellMotions?: CabinetFrameState["cellMotions"];
  readonly motionBeat?: MotionBeatKind | undefined;
  readonly isTrigger: boolean;
}) {
  const { formatPayout } = useDisplayFormatters();
  const hasWin = winCells.size > 0;
  const nearMissSet = useMemo(() => new Set(nearMissCols), [nearMissCols]);
  const {
    reels,
    rows,
    dense,
    layout: applicableLayout,
  } = cabinetGeometry(grid, layout);

  return (
    <div
      className="pt-reel-stage"
      data-dense={dense ? "true" : undefined}
      style={
        {
          "--pt-reels": reels,
          "--pt-rows": rows,
        } as CSSProperties
      }
    >
      <div
        className="pt-reel-grid"
        role="img"
        aria-label={`${reels} by ${rows} reel grid`}
        aria-description={grid
          .map(
            (column, index) =>
              `Reel ${index + 1}: ${column.map((id) => (id === null ? "Empty" : (symbolById.get(id)?.name ?? id))).join(", ")}`,
          )
          .join(". ")}
        data-dense={dense ? "true" : undefined}
        data-dropping={
          motionBeat === "initial" || motionBeat === "drop" ? "true" : "false"
        }
        data-motion-beat={motionBeat}
      >
        {Array.from({ length: reels }, (_, col) => {
          const column = grid[col];
          const isNearMiss = nearMissSet.has(col);
          return (
            <div
              key={col}
              className={`pt-reel-col${isNearMiss ? " is-near-miss" : ""}`}
              data-near-miss={isNearMiss ? "true" : undefined}
            >
              <div className="pt-reel-track">
                {Array.from({ length: rows }, (_, row) => {
                  const position = cellKey(col, row);
                  const symbolId = column?.[row] ?? null;
                  const isWin = winCells.has(position);
                  const lockedCoin = lockedValues.get(position);
                  const isFeatureHeld =
                    featureHeldCells.has(position) || lockedCoin !== undefined;
                  const isHeld = heldCells.has(position) || isFeatureHeld;
                  const isSpinHeld = isHeld && !isFeatureHeld;
                  const isChanged = changedCells.has(position);
                  const hasCellState =
                    symbolId !== null ||
                    isWin ||
                    lockedCoin !== undefined ||
                    isHeld ||
                    isChanged;
                  const inactive =
                    !hasCellState &&
                    applicableLayout !== undefined &&
                    !isActive(applicableLayout, [col, row]);
                  const symbol =
                    symbolId !== null ? symbolById.get(symbolId) : undefined;
                  const lockedCoinText =
                    lockedCoin !== undefined
                      ? formatPayout(lockedCoin)
                      : undefined;

                  const motion = cellMotions?.get(position);
                  const animated = motion && motion.durationMs > 0;

                  return (
                    <ReelCell
                      key={animated ? `${position}-${gridKey}` : position}
                      position={position}
                      symbolId={symbolId}
                      symbol={symbol}
                      inactive={inactive}
                      winning={isWin}
                      trigger={isWin && isTrigger}
                      dimmed={hasWin && !isWin && !isHeld}
                      featureHeld={isFeatureHeld}
                      spinHeld={isSpinHeld}
                      lockedCoinText={lockedCoinText}
                      changed={isChanged}
                      motion={motion?.kind === "stay" ? undefined : motion}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
      <svg
        className="pt-payline-svg"
        viewBox={`0 0 ${reels * 100} ${rows * 100}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        {winLines.map((line, index) => (
          <path
            key={`${gridKey}-${line.id}-${index}`}
            d={buildPaylinePath(line)}
            pathLength={1}
            className="pt-payline-path"
          />
        ))}
      </svg>
    </div>
  );
});

export const LiveMathCabinet = memo(function LiveMathCabinet({
  frame,
  phone = false,
  spinNumber = 0,
  seedTag,
  playback,
  newSeed,
  symbols,
  layout,
  themeKit,
  spinDisabled,
  autoDisabled,
  spinning,
  autoRemaining,
  stopRules,
  wagerDeck,
  onSpin,
  onSkipFeature,
  onStartAuto,
  onStopAuto,
  onToggleStopRule,
  onInspectLatest,
}: LiveMathCabinetProps) {
  const { formatPayout } = useDisplayFormatters();
  const cabinetRef = useRef<HTMLDivElement>(null);
  // Runs on every entry, since the shell's Activity replays effects.
  useEffect(() => {
    if (
      document.activeElement?.closest(
        'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [data-tour-card]',
      )
    )
      return;
    cabinetRef.current?.focus({ preventScroll: true });
  }, []);
  const symbolById = useMemo(
    () => new Map(symbols.map((symbol) => [symbol.id, symbol])),
    [symbols],
  );

  const cabinetClass =
    frame.mode === "hold-spin"
      ? "pt-cabinet mode-hold-spin"
      : frame.mode === "feature"
        ? "pt-cabinet mode-feature"
        : frame.mode === "cascade"
          ? "pt-cabinet mode-cascade"
          : "pt-cabinet";

  const cost = wagerDeck?.spinCostText ?? formatPayout(wagerMicros);
  const rules = (
    <div className="pt-stop-rules">
      <span>Stop auto-spin on</span>
      {(
        [
          ["stopOnFeature", "Feature"],
          ["stopOnBig", "Win of 5× or more"],
          ["stopOnZero", "Zero balance"],
        ] as const
      ).map(([key, label]) => (
        <label key={key}>
          <input
            type="checkbox"
            aria-label={`Stop on ${label}`}
            checked={stopRules[key]}
            onChange={() => onToggleStopRule(key)}
          />
          {label}
        </label>
      ))}
    </div>
  );
  const Preset = phone ? MenuItem : "button";
  const presets = autoPresets.map((count) => (
    <Preset
      type="button"
      key={count}
      className={phone ? undefined : "pt-auto-btn"}
      data-tour={`playtest-auto-${count}`}
      aria-label={`Auto ${count}`}
      disabled={autoDisabled}
      onClick={() => onStartAuto(count)}
    >
      {phone || count === 10 ? "Auto " : ""}
      {count}
    </Preset>
  ));
  const auto = (
    <div className="pt-auto-group">
      {autoRemaining > 0 ? (
        <Button type="button" variant="secondary" onClick={onStopAuto}>
          Stop ({autoRemaining})
        </Button>
      ) : phone ? (
        <DraftPopover>
          <Popover.Trigger
            className={buttonClassName({ variant: "secondary" })}
            data-tour="playtest-auto-menu"
          >
            Auto
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path
                d="m6 9 6 6 6-6"
                stroke="currentColor"
                fill="none"
                strokeWidth="2"
              />
            </svg>
          </Popover.Trigger>
          <Popover.Content
            className={menuClassName("pt-popover")}
            side="top"
            align="start"
            sideOffset={8}
            aria-label="Auto-spin"
          >
            {presets}
          </Popover.Content>
        </DraftPopover>
      ) : (
        <div className="ui-segments">{presets}</div>
      )}
    </div>
  );
  return (
    <>
      <div
        ref={cabinetRef}
        role="group"
        aria-label="Playtest reels"
        tabIndex={-1}
        className={cabinetClass}
        data-cabinet-mode={frame.mode}
        data-tour="playtest-cabinet"
      >
        {themeKit?.logoAssetId && (
          <GameLogo
            assetId={themeKit.logoAssetId}
            className="pt-cabinet-logo"
          />
        )}
        <div className="pt-cabinet-hud">
          <h2 className="ui-heading">
            {spinNumber ? `Spin ${spinNumber}` : "Reels"}
          </h2>
          <Chip
            className={`pt-beat-pill pt-hud-badge ${frame.hudBadgeTone}`}
            data-beat={frame.motionBeat ?? "idle"}
          >
            {frame.motionLabel ?? frame.hudBadge}
          </Chip>
          {frame.showSkipFeature ? (
            <Button
              type="button"
              className="pt-hud-skip"
              onClick={onSkipFeature}
            >
              Skip feature
            </Button>
          ) : phone ? (
            <code>{seedTag}</code>
          ) : (
            <span className="ui-label">Wager {cost} per round</span>
          )}
        </div>

        <ReelGridStage
          grid={frame.grid}
          gridKey={frame.gridKey}
          layout={frame.layout ?? layout}
          symbolById={symbolById}
          winCells={frame.winCells}
          winLines={frame.winLines}
          heldCells={frame.heldCells}
          featureHeldCells={frame.featureHeldCells}
          lockedValues={frame.lockedValues}
          changedCells={frame.changedCells}
          nearMissCols={frame.nearMissCols}
          cellMotions={frame.cellMotions}
          motionBeat={frame.motionBeat}
          isTrigger={frame.isTrigger}
        />

        <div className="pt-outcome-strip" aria-live="polite">
          <span
            className="pt-outcome-amount ui-figure"
            data-tone={frame.amountTone}
          >
            {frame.amountText}
          </span>
          <div className="pt-result">
            {frame.motionLabel && (
              <span className="ui-sr-only">{frame.hudBadge}</span>
            )}
            <span className={spinning ? "pt-hud-text" : "ui-sr-only"}>
              {frame.hudText}
            </span>
            <span className="pt-outcome-sub" title={frame.outcomeSub}>
              {frame.outcomeSub}
            </span>
            <div className="pt-outcome-chips">
              {frame.chips.map((chip, index) => (
                <span
                  key={index}
                  className={
                    phone && chip.compactHidden
                      ? "ui-sr-only"
                      : `pt-win-chip ${chip.tone}`
                  }
                >
                  {chip.text}
                </span>
              ))}
            </div>
            <span className="pt-hud-meta ui-sr-only">
              {frame.hudMetaLabel} {frame.hudMetaValue}
            </span>
          </div>
          {onInspectLatest && (frame.canInspectLatest || !frame.motionBeat) && (
            <Button
              type="button"
              className="pt-inspect-link"
              disabled={!frame.canInspectLatest}
              onClick={onInspectLatest}
              aria-label="Inspect events"
            >
              {!phone && "Inspect events"}
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                stroke="currentColor"
                fill="none"
                strokeWidth="2"
              >
                <path d={phone ? "m9 6 6 6-6 6" : "M5 12h14M13 6l6 6-6 6"} />
              </svg>
            </Button>
          )}
        </div>

        {wagerDeck &&
          (wagerDeck.anteMode ||
            wagerDeck.buyModes.length > 0 ||
            wagerDeck.lockedLabel) && (
            <div
              className="pt-wager-deck"
              role="group"
              aria-label="Alternate wager controls"
              data-testid="playtest-wager-deck"
            >
              {wagerDeck.lockedLabel && (
                <span
                  className="pt-wager-locked-badge"
                  title={wagerDeck.disabledReason}
                >
                  {wagerDeck.lockedLabel}
                </span>
              )}
              {wagerDeck.anteMode && (
                <button
                  type="button"
                  className={`pt-wager-ante-btn${wagerDeck.anteActive ? " is-active" : ""}`}
                  data-testid="playtest-ante-toggle"
                  aria-pressed={wagerDeck.anteActive}
                  disabled={wagerDeck.controlsDisabled}
                  title={
                    wagerDeck.controlsDisabled
                      ? wagerDeck.disabledReason
                      : `Toggle ${wagerDeck.anteMode.label} (${formatPayout(BigInt(wagerDeck.anteMode.cost))} per spin)`
                  }
                  onClick={wagerDeck.onToggleAnte}
                >
                  Ante · {formatPayout(BigInt(wagerDeck.anteMode.cost))}
                </button>
              )}
              {wagerDeck.buyModes.map((mode) => (
                <button
                  key={mode.id}
                  type="button"
                  className={`pt-wager-buy-btn${mode.featureModeId === "hold-spin" ? " is-hold-spin" : ""}`}
                  data-testid={`playtest-buy-${mode.id}`}
                  disabled={wagerDeck.controlsDisabled || spinning}
                  title={
                    wagerDeck.controlsDisabled
                      ? wagerDeck.disabledReason
                      : `Fire one direct ${mode.label} round (${formatPayout(BigInt(mode.cost))})`
                  }
                  onClick={() => wagerDeck.onBuyBonus?.(mode)}
                >
                  {mode.label} · {formatPayout(BigInt(mode.cost))}
                </button>
              ))}
            </div>
          )}

        <div
          className={
            phone ? "studio-shell-dock pt-controls-bar" : "pt-controls-bar"
          }
        >
          {phone && auto}
          <Button
            type="button"
            variant="primary"
            className="pt-spin-primary"
            data-tour="playtest-spin"
            disabled={spinDisabled}
            aria-keyshortcuts="Space"
            onClick={onSpin}
          >
            {spinning ? "Snap" : "Spin"} · {cost}
            {!phone && (
              <span className={menuKeyClassName("pt-kbd")} aria-hidden="true">
                Space
              </span>
            )}
          </Button>
          {!phone && (
            <>
              {auto}
              {playback}
            </>
          )}
        </div>
        {!phone && rules}
      </div>
      {phone && (
        <div className="pt-tools">
          {playback}
          <DraftPopover>
            <Popover.Trigger
              className={buttonClassName({ variant: "secondary", icon: true })}
              title="Stop rules and seed"
            >
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M4 7h16M4 12h16M4 17h10" />
              </svg>
            </Popover.Trigger>
            <Popover.Content
              side="top"
              align="end"
              sideOffset={8}
              className={menuClassName("pt-popover")}
              aria-label="Stop rules and seed"
            >
              {rules}
              <Popover.Close asChild>{newSeed}</Popover.Close>
            </Popover.Content>
          </DraftPopover>
        </div>
      )}
    </>
  );
});
