import { Button } from "@slotbench/ui/button";
import {
  TabPanel as SegmentedPanel,
  Tabs as SegmentedTabs,
} from "@slotbench/ui/tabs";
import { pluralizeSymbol } from "../model/symbol-label";
import { useId, useEffect, useMemo, useRef, useState } from "react";
import { classicWinRules } from "../round-contract/win-rules";
import { formatAmount } from "../round-player/frame";
import { useStudioValue } from "../model/draft";
import type { StudioDraft } from "../model/draft";
import {
  buildSampleFeatureFrames,
  FeatureSampleReplay,
  FeatureTest,
} from "./feature-test";
import {
  draftActiveCellCount,
  draftDimensions,
} from "../model/grid-dimensions";
import { enableGridEffects, GridEffectsEditor } from "./grid-effects-editor";
import { StageInspector, useStageInspector } from "../stage-kit/inspector-slot";
import {
  defaultHoldSpinGridEffects,
  holdSpinModeId,
  withoutFreeSpins,
  withoutHoldSpin,
} from "../model/lines-draft";
import type {
  DraftFreeSpinsConfig,
  DraftHoldSpinConfig,
  LinesDraft,
} from "../model/lines-draft";
import { gameView } from "../model/lines-game-view";
import type { GameView } from "../model/lines-game-view";
import { linesMode, setModeGridEffects } from "../model/mode-overrides";
import { emitTourEvent } from "../stage-kit/signals";
import { WAGER_MODES_UI_ENABLED } from "../model/wager-modes";
import "./features.css";
import { views, orderedSiblingKinds } from "./feature-editor/presets";
import type { FeatureView, FeaturePart } from "./feature-editor/presets";
import { FeatureActions, FeatureDetails } from "./feature-editor/controls";
import {
  FeatureFlow,
  HoldSpinFlow,
  SiblingFeaturesFlow,
  HoldSpinRulesList,
  FeatureRulesList,
} from "./feature-editor/flows";
import {
  FeaturePartInspector,
  FeatureTestInspector,
} from "./feature-editor/part-inspector";
import { HoldSpinPartInspector } from "./feature-editor/hold-spin-inspector";
import { PerModeGridEffectsCard } from "./feature-editor/mode-grid-effects";
import { WagerModesPanel } from "./feature-editor/wager-modes";
import { MathIdentity } from "./feature-editor/summary";
export { WagerModesPanel } from "./feature-editor/wager-modes";
export type { WagerModesPanelProps } from "./feature-editor/wager-modes";

export function FeatureEditor({ draft }: { draft: StudioDraft<LinesDraft> }) {
  const { id, value } = useStudioValue(draft.revision);
  const { openInspector } = useStageInspector();
  const [view, setView] = useState<FeatureView>("Flow");
  const [selected, setSelected] = useState<FeaturePart>("entry");
  const [paidTriggers, setPaidTriggers] = useState(3);
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState("");
  const [detailsOpen, setDetailsOpen] = useState(false);
  const lastNonZeroIncrementRef = useRef(1);
  const lastHsIncrementRef = useRef(1);

  const config = value.freeSpins;
  const holdSpin = value.holdSpin;
  if (config && config.multiplierIncrement > 0) {
    lastNonZeroIncrementRef.current = config.multiplierIncrement;
  }
  if (holdSpin && holdSpin.multiplierIncrement > 0) {
    lastHsIncrementRef.current = holdSpin.multiplierIncrement;
  }

  const effectiveSelected: FeaturePart =
    !config && holdSpin
      ? selected.startsWith("hs-") || selected === "base"
        ? selected
        : "hs-entry"
      : config && !holdSpin
        ? selected.startsWith("hs-")
          ? "entry"
          : selected
        : selected;

  const symbols = value.symbols.filter(({ enabled }) => enabled);
  const triggerSymbol = config
    ? (symbols.find(({ id }) => id === config.symbolId) ??
      value.symbols.find(({ id }) => id === config.symbolId) ??
      symbols[0])
    : undefined;
  const hsTriggerSymbol = holdSpin
    ? (symbols.find(({ id }) => id === holdSpin.symbolId) ??
      value.symbols.find(({ id }) => id === holdSpin.symbolId) ??
      symbols[0])
    : undefined;
  const baseSymbol =
    symbols.find(
      ({ id }) =>
        id === "diamond" &&
        id !== triggerSymbol?.id &&
        id !== hsTriggerSymbol?.id,
    ) ??
    symbols.find(
      ({ id }) => id !== triggerSymbol?.id && id !== hsTriggerSymbol?.id,
    ) ??
    triggerSymbol ??
    hsTriggerSymbol;

  const sampleFrames = useMemo(
    () => (config ? buildSampleFeatureFrames(value, config, paidTriggers) : []),
    [value, config, paidTriggers],
  );
  const lastSampleStep = Math.max(0, sampleFrames.length - 1);
  const clampedStep = Math.min(step, lastSampleStep);
  const activeFrame = sampleFrames[clampedStep];

  useEffect(() => {
    if (view !== "Test" || !playing || lastSampleStep === 0) return;
    const timer = window.setInterval(() => {
      setStep((current) => {
        const next = current + 1;
        if (next >= lastSampleStep) {
          setPlaying(false);
          return lastSampleStep;
        }
        return next;
      });
    }, 1300);
    return () => window.clearInterval(timer);
  }, [view, playing, lastSampleStep]);

  function edit(label: string, change: (current: LinesDraft) => unknown) {
    setError("");
    setPlaying(false);
    setStep(0);
    try {
      draft.edit(label, change);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not update feature rules.",
      );
    }
  }

  function patchConfig(label: string, patch: Partial<DraftFreeSpinsConfig>) {
    if (!config) return;
    edit(label, (current) => ({
      ...current,
      freeSpins: { ...config, ...patch },
    }));
  }

  function patchHoldSpin(label: string, patch: Partial<DraftHoldSpinConfig>) {
    if (!holdSpin) return;
    edit(label, (current) => ({
      ...current,
      holdSpin: { ...holdSpin, ...patch },
    }));
  }

  function enableFreeSpins() {
    const symbol = symbols.find(({ id }) => id === "star") ?? symbols[0];
    if (!symbol) return;
    const maxCells = draftActiveCellCount(value);
    const threshold = Math.min(3, Math.max(1, maxCells));
    setView("Flow");
    setSelected("entry");
    setPaidTriggers(threshold);
    setStep(0);
    edit("Enable Free Spins", (current) => ({
      ...current,
      ...(!current.winRules && {
        winRules: classicWinRules,
        autoFreeSpinsWinRules: true,
      }),
      freeSpins: {
        modeId: "free-spins",
        ...(current.holdSpin !== undefined && { priority: 100 }),
        symbolId: symbol.id,
        entryThreshold: threshold,
        retriggerThreshold: threshold,
        initialSpins: 2,
        retriggerSpins: 3,
        initialMultiplier: 1,
        multiplierIncrement: 1,
      },
    }));
  }

  function enableHoldSpin() {
    const preferred =
      symbols.find(
        ({ id }) => id === "bell" && id !== value.freeSpins?.symbolId,
      ) ??
      symbols.find(({ id }) => id !== value.freeSpins?.symbolId) ??
      symbols[0];
    if (!preferred) return;
    const maxCells = draftActiveCellCount(value);
    const threshold = Math.min(3, Math.max(1, maxCells));
    setView("Flow");
    setSelected("hs-entry");
    setStep(0);
    edit("Enable Hold & Spin", (current) => {
      const existingHsGe = current.modeOverrides?.[holdSpinModeId]?.gridEffects;
      const withGe = existingHsGe
        ? current
        : setModeGridEffects(
            current,
            holdSpinModeId,
            defaultHoldSpinGridEffects(preferred.id),
          );
      return {
        ...withGe,
        ...(!withGe.winRules && {
          winRules: classicWinRules,
          autoHoldSpinWinRules: true,
        }),
        ...(withGe.freeSpins &&
          withGe.freeSpins.priority === undefined && {
            freeSpins: { ...withGe.freeSpins, priority: 100 },
          }),
        holdSpin: {
          modeId: holdSpinModeId,
          priority: 50,
          symbolId: preferred.id,
          entryThreshold: threshold,
          initialSpins: 3,
          carryTriggerHolds: true,
          initialMultiplier: 1,
          multiplierIncrement: 0,
        },
      };
    });
  }

  function selectPart(part: FeaturePart) {
    setError("");
    setSelected(part);
    openInspector();
  }

  const featureTabsId = useId();

  function switchView(next: FeatureView) {
    setError("");
    setPlaying(false);
    if (next === "Test") {
      setStep(0);
      emitTourEvent({ type: "features:test-open" });
    }
    setView(next);
  }

  function openGameSubView(next: GameView, modeId?: string) {
    setPlaying(false);
    if (modeId) {
      draft.setMode(modeId);
    }
    gameView(draft).set(next);
  }

  const details = (
    <FeatureDetails
      {...(config !== undefined && { config })}
      {...(holdSpin !== undefined && { holdSpin })}
      open={detailsOpen}
      onToggle={setDetailsOpen}
    >
      <MathIdentity key={id} value={value} />
    </FeatureDetails>
  );

  if (!config && !holdSpin && value.gridEffects) {
    return (
      <div className="studio-features-stack">
        <section
          className="studio-preview-card studio-features"
          data-tour="features-workspace"
        >
          <GridEffectsEditor
            value={value}
            config={value.gridEffects}
            edit={edit}
            revisionId={id}
            onEnableFreeSpins={enableFreeSpins}
            onEnableHoldSpin={enableHoldSpin}
            onOpenGameView={(next) => openGameSubView(next, linesMode.id)}
          />
          {error && <p role="alert">{error}</p>}
          {details}
        </section>
        {WAGER_MODES_UI_ENABLED && (
          <WagerModesPanel
            value={value}
            edit={edit}
            onEditAnteReels={(anteId) => openGameSubView("Reels", anteId)}
          />
        )}
      </div>
    );
  }

  if (!config && !holdSpin) {
    const symbol = symbols.find(({ id }) => id === "star") ?? symbols[0];
    return (
      <div className="studio-features-stack">
        <StageInspector title="Inspector">
          <div className="studio-feature-inspector">
            <h2>Features</h2>
            <p>
              Enable Free Spins, Hold &amp; Spin, Grid effects, or compose them
              together with explicit trigger priorities and interactive round
              replays here.
            </p>
          </div>
        </StageInspector>
        <section
          className="studio-preview-card studio-features"
          data-tour="features-workspace"
        >
          <div className="studio-feature-head">
            <h2>Features</h2>
          </div>
          <p className="studio-preview-muted">
            Add Free Spins, Hold &amp; Spin, or Grid effects — or compose all
            three together with any Win Rules layout.
          </p>
          <FeatureActions
            canEnable={Boolean(symbol)}
            onEnableFreeSpins={enableFreeSpins}
            onEnableHoldSpin={enableHoldSpin}
            onEnableGridEffects={() =>
              edit("Enable Grid Effects", enableGridEffects)
            }
          />
          {error && <p role="alert">{error}</p>}
          {details}
        </section>
        {WAGER_MODES_UI_ENABLED && (
          <WagerModesPanel
            value={value}
            edit={edit}
            onEditAnteReels={(anteId) => openGameSubView("Reels", anteId)}
          />
        )}
      </div>
    );
  }

  const cardHeading =
    config && holdSpin
      ? "Features · Free Spins & Hold & Spin"
      : config
        ? "Free Spins"
        : "Hold & Spin";

  const showHoldSpinInspector =
    holdSpin !== undefined && (!config || effectiveSelected.startsWith("hs-"));

  return (
    <div className="studio-features-stack">
      <StageInspector title="Inspector">
        {view === "Test" && config ? (
          <FeatureTestInspector
            value={value}
            config={config}
            triggerSymbol={triggerSymbol}
            paidTriggers={paidTriggers}
            frame={activeFrame}
            onSelectPaidTriggers={(count) => {
              setPlaying(false);
              setPaidTriggers(count);
              setStep(0);
            }}
            onRestart={() => {
              setPlaying(false);
              setStep(0);
            }}
            onEditTrigger={() => {
              setSelected("entry");
              switchView("Flow");
            }}
          />
        ) : view === "Test" && holdSpin ? (
          <div
            className="studio-feature-inspector"
            data-tour="features-inspector"
          >
            <h2>Hold &amp; Spin test</h2>
            <p>
              Run seeded rounds or forced scenarios to verify carry-lock,
              resetting respin counters, full-grid bonuses, and deferred locked
              coin settlement.
            </p>
            <div className="studio-preview-line">
              <div className="studio-feature-row">
                <span>Trigger</span>
                <b>
                  {holdSpin.entryThreshold}+{" "}
                  {pluralizeSymbol(
                    hsTriggerSymbol?.name ?? holdSpin.symbolId,
                    holdSpin.entryThreshold,
                  )}
                </b>
              </div>
              <div className="studio-feature-row">
                <span>Reset counter</span>
                <b>{holdSpin.initialSpins} respins</b>
              </div>
              <div className="studio-feature-row">
                <span>Full-grid bonus</span>
                <b>
                  {holdSpin.fullGridBonus
                    ? formatAmount(BigInt(holdSpin.fullGridBonus))
                    : "Off"}
                </b>
              </div>
            </div>
            <Button
              type="button"
              wrap
              className="studio-preview-full"
              onClick={() => {
                setSelected("hs-entry");
                switchView("Flow");
              }}
            >
              Edit Hold &amp; Spin
            </Button>
          </div>
        ) : showHoldSpinInspector ? (
          <HoldSpinPartInspector
            value={value}
            holdSpin={holdSpin}
            symbols={symbols}
            triggerSymbol={hsTriggerSymbol}
            selected={
              effectiveSelected === "hs-entry" ||
              effectiveSelected === "hs-feature" ||
              effectiveSelected === "hs-credit" ||
              effectiveSelected === "hs-exit" ||
              effectiveSelected === "base"
                ? effectiveSelected
                : "hs-entry"
            }
            lastNonZeroIncrement={lastHsIncrementRef.current}
            onSelectPart={(part) => {
              setError("");
              setSelected(part);
            }}
            onPatchHoldSpin={patchHoldSpin}
            onOpenGameView={openGameSubView}
            edit={edit}
          />
        ) : config ? (
          <FeaturePartInspector
            value={value}
            config={config}
            symbols={symbols}
            triggerSymbol={triggerSymbol}
            selected={effectiveSelected}
            lastNonZeroIncrement={lastNonZeroIncrementRef.current}
            onSelectPart={(part) => {
              setError("");
              setSelected(part);
            }}
            onPatchConfig={patchConfig}
            onOpenGameView={openGameSubView}
            edit={edit}
          />
        ) : null}
      </StageInspector>

      <section
        className="studio-preview-card studio-features"
        data-tour="features-workspace"
      >
        <div className="studio-feature-head">
          <h2>{cardHeading}</h2>
          <SegmentedTabs
            tabsId={featureTabsId}
            ariaLabel="Feature views"
            value={view}
            options={views.map((name) => ({
              value: name,
              label: name,
              attributes: { "data-tour": `features-${name.toLowerCase()}-tab` },
            }))}
            onChange={switchView}
          />
        </div>

        <SegmentedPanel
          tabsId={featureTabsId}
          name="Flow"
          active={view === "Flow"}
        >
          {view === "Flow" &&
            (config && holdSpin ? (
              <SiblingFeaturesFlow
                value={value}
                freeSpins={config}
                holdSpin={holdSpin}
                baseSymbol={baseSymbol}
                fsTriggerSymbol={triggerSymbol}
                hsTriggerSymbol={hsTriggerSymbol}
                selected={effectiveSelected}
                onSelect={selectPart}
              />
            ) : config ? (
              <FeatureFlow
                value={value}
                config={config}
                baseSymbol={baseSymbol}
                triggerSymbol={triggerSymbol}
                selected={effectiveSelected}
                onSelect={selectPart}
              />
            ) : holdSpin ? (
              <HoldSpinFlow
                value={value}
                holdSpin={holdSpin}
                baseSymbol={baseSymbol}
                triggerSymbol={hsTriggerSymbol}
                selected={effectiveSelected}
                onSelect={selectPart}
              />
            ) : null)}
        </SegmentedPanel>
        <SegmentedPanel
          tabsId={featureTabsId}
          name="Rules"
          active={view === "Rules"}
        >
          {view === "Rules" &&
            (config && holdSpin ? (
              <>
                {orderedSiblingKinds(config, holdSpin).map((kind, idx) =>
                  kind === "free-spins" ? (
                    <FeatureRulesList
                      key="free-spins"
                      value={value}
                      config={config}
                      symbolName={triggerSymbol?.name ?? config.symbolId}
                      selected={effectiveSelected}
                      onSelect={selectPart}
                      heading={`#${idx + 1} Free Spins · Priority ${config.priority ?? 0}`}
                    />
                  ) : (
                    <HoldSpinRulesList
                      key="hold-spin"
                      holdSpin={holdSpin}
                      symbolName={hsTriggerSymbol?.name ?? holdSpin.symbolId}
                      selected={effectiveSelected}
                      onSelect={selectPart}
                      heading={`#${idx + 1} Hold & Spin · Priority ${holdSpin.priority}`}
                    />
                  ),
                )}
              </>
            ) : config ? (
              <FeatureRulesList
                value={value}
                config={config}
                symbolName={triggerSymbol?.name ?? config.symbolId}
                selected={effectiveSelected}
                onSelect={selectPart}
              />
            ) : holdSpin ? (
              <HoldSpinRulesList
                holdSpin={holdSpin}
                symbolName={hsTriggerSymbol?.name ?? holdSpin.symbolId}
                selected={effectiveSelected}
                onSelect={selectPart}
              />
            ) : null)}
        </SegmentedPanel>
        <SegmentedPanel
          tabsId={featureTabsId}
          name="Test"
          active={view === "Test"}
        >
          {view === "Test" && (
            <div data-tour="features-test-panel">
              {config && triggerSymbol && (
                <FeatureSampleReplay
                  config={config}
                  triggerSymbol={triggerSymbol}
                  dimensions={draftDimensions(value)}
                  {...(value.winRules?.layout !== undefined && {
                    layout: value.winRules.layout,
                  })}
                  frames={sampleFrames}
                  step={clampedStep}
                  playing={playing}
                  onStep={(next) => {
                    setPlaying(false);
                    setStep(Math.max(0, Math.min(next, lastSampleStep)));
                    emitTourEvent({ type: "features:test-step" });
                  }}
                  onTogglePlay={() => {
                    if (playing) {
                      setPlaying(false);
                      return;
                    }
                    if (clampedStep >= lastSampleStep) setStep(0);
                    setPlaying(true);
                    emitTourEvent({ type: "features:test-step" });
                  }}
                />
              )}
              <FeatureTest key={`test-${id}`} value={value} />
            </div>
          )}
        </SegmentedPanel>

        {view !== "Test" && (
          <Button
            type="button"
            variant="secondary"
            className="studio-feature-test-cta"
            onClick={() => switchView("Test")}
          >
            Test round →
          </Button>
        )}

        {error && <p role="alert">{error}</p>}
        <FeatureActions
          canEnable={symbols.length > 0}
          onEnableFreeSpins={config ? undefined : enableFreeSpins}
          onEnableHoldSpin={holdSpin ? undefined : enableHoldSpin}
          disable={[
            ...(config
              ? [
                  {
                    label: "Disable Free Spins",
                    onClick: () => edit("Disable Free Spins", withoutFreeSpins),
                  },
                ]
              : []),
            ...(holdSpin
              ? [
                  {
                    label: "Disable Hold & Spin",
                    onClick: () => edit("Disable Hold & Spin", withoutHoldSpin),
                  },
                ]
              : []),
          ]}
        />
        {details}
      </section>

      {view !== "Test" && (
        <PerModeGridEffectsCard
          value={value}
          freeSpins={config}
          holdSpin={holdSpin}
          symbols={symbols}
          edit={edit}
        />
      )}

      {view !== "Test" && WAGER_MODES_UI_ENABLED && (
        <WagerModesPanel
          value={value}
          edit={edit}
          onEditAnteReels={(anteId) => openGameSubView("Reels", anteId)}
        />
      )}
    </div>
  );
}
