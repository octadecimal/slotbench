import { SelectField } from "@slotbench/ui/field";
import {
  Panel,
  PanelBody,
  PanelHeader,
  panelClassName,
} from "@slotbench/ui/panel";
import { Button, IconButton, buttonClassName } from "@slotbench/ui/button";
import { Chip, Dot } from "@slotbench/ui/chip";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  RoundPlayerController,
  getArchiveWager,
  type PayoutBandId,
  projectRoundTimeline,
  type RoundPlayerState,
  type VariableValue,
  type VerifiedArchive,
} from "@emotiona/consumer";
import {
  formatPosition,
  formatVariableValue,
  formatWagerMultiplier,
} from "./format";
import { PAYOUT_BANDS, payoutBand, payoutBandLabel } from "./payout-bands";
import {
  Fact,
  SectionInspector,
  SectionSheet,
  useSectionChrome,
  useSectionSheet,
} from "./section-chrome";
import {
  ChevronRightIcon,
  PauseIcon,
  PlayIcon,
  PreviousIcon,
  RestartIcon,
  StepBackIcon,
  StepForwardIcon,
  ToolsIcon,
} from "./verifier-icons";
import { GridCabinet } from "./grid-cabinet";
import {
  useVerifierReducedMotion,
  verifierPrefersReducedMotion,
} from "./reduced-motion";
import { frameMotion } from "./round-motion";
import { KitLogo, useVisualKitStage } from "./visual-kit";

export interface RoundReplayProps {
  readonly archive: VerifiedArchive;
  readonly selectedPoolIndex: number;
  readonly onSelectPoolIndex: (poolIndex: number) => void;
}

type PayoutFilter = "all" | "winners" | PayoutBandId;
const FILTERS: readonly PayoutFilter[] = [
  "all",
  "winners",
  ...(Object.keys(PAYOUT_BANDS) as PayoutBandId[]),
];

function payoutFilterLabel(filter: PayoutFilter, wager: bigint): string {
  if (filter === "all") return "All rounds";
  if (filter === "winners") return "Winners (> 0×)";
  return payoutBandLabel(filter, wager);
}

type ReplayTab = "Event" | "Raw event";

const SPEEDS = [0.5, 1, 2, 4] as const;

interface RoundOption {
  readonly poolIndex: number;
  readonly payout: bigint;
  readonly idLabel: string;
}

function matchesFilter(
  payout: bigint,
  filter: PayoutFilter,
  wager: bigint,
): boolean {
  if (filter === "all") return true;
  if (filter === "winners") return payout > 0n;
  return payoutBand(payout, wager) === filter;
}

function ScopeVariableTable({
  title,
  entries,
}: {
  readonly title: string;
  readonly entries: ReadonlyMap<string, VariableValue> | undefined;
}) {
  if (entries === undefined || entries.size === 0) return null;
  return (
    <div>
      <h4 className="ui-eyebrow">{title}</h4>
      <dl className="verifier-insp-facts">
        {[...entries.entries()].map(([key, value]) => (
          <Fact key={key} label={key}>
            {formatVariableValue(value)}
          </Fact>
        ))}
      </dl>
    </div>
  );
}

export function RoundReplay({
  archive,
  selectedPoolIndex,
  onSelectPoolIndex,
}: RoundReplayProps) {
  const chrome = useSectionChrome();
  const phone = chrome?.isPhone ?? false;
  const sheet = useSectionSheet<"event" | "round">();
  const [tab, setTab] = useState<ReplayTab>("Event");
  const wager = getArchiveWager(archive);
  const [filter, setFilter] = useState<PayoutFilter>("all");
  const [speed, setSpeed] = useState<number>(1);
  const controllerRef = useRef<RoundPlayerController | null>(null);
  const reducedMotion = useVerifierReducedMotion();
  const stage = useVisualKitStage();

  const allOptions = useMemo<readonly RoundOption[]>(() => {
    if (archive.kind === "v1-illustrative") {
      return archive.pool.map((row, idx) => ({
        poolIndex: idx,
        payout: row.grossReturn,
        idLabel: row.roundId,
      }));
    }
    return archive.pool.map((row, idx) => ({
      poolIndex: idx,
      payout: row.payout,
      idLabel: `#${row.ordinal}`,
    }));
  }, [archive]);

  const filteredOptions = useMemo(
    () =>
      allOptions.filter((option) =>
        matchesFilter(option.payout, filter, wager),
      ),
    [allOptions, filter, wager],
  );

  const safePoolIndex =
    selectedPoolIndex >= 0 && selectedPoolIndex < allOptions.length
      ? selectedPoolIndex
      : 0;

  const speedRef = useRef(speed);
  speedRef.current = speed;

  const frames = useMemo(
    () => projectRoundTimeline(archive, safePoolIndex),
    [archive, safePoolIndex],
  );

  const [transport, setTransport] = useState<{
    readonly playerState: RoundPlayerState;
    readonly forward: boolean;
  }>(() => {
    const initial = new RoundPlayerController(frames, {
      speed: speedRef.current,
    });
    const state = initial.getState();
    initial.dispose();
    return { playerState: state, forward: false };
  });

  useEffect(() => {
    const controller = new RoundPlayerController(frames, {
      speed: speedRef.current,
    });
    controllerRef.current = controller;
    setTransport({ playerState: controller.getState(), forward: false });
    const unsubscribe = controller.subscribe((next) => {
      const canAnimate = !verifierPrefersReducedMotion();
      setTransport((prev) => ({
        playerState: next,
        forward:
          canAnimate &&
          (next.index === prev.playerState.index
            ? prev.forward
            : next.index === prev.playerState.index + 1),
      }));
    });
    return () => {
      unsubscribe();
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, [frames]);

  function seek(index: number) {
    controllerRef.current?.seek(index);
    setTransport((prev) => ({ ...prev, forward: false }));
  }

  useEffect(() => {
    if (reducedMotion) setTransport((prev) => ({ ...prev, forward: false }));
  }, [reducedMotion]);

  function handleSpeedChange(nextSpeed: number): void {
    setSpeed(nextSpeed);
    controllerRef.current?.setSpeed(nextSpeed);
  }

  function handleFilterChange(nextFilter: PayoutFilter): void {
    setFilter(nextFilter);
    const matching = allOptions.filter((option) =>
      matchesFilter(option.payout, nextFilter, wager),
    );
    const first = matching[0];
    if (
      first !== undefined &&
      !matching.some((option) => option.poolIndex === safePoolIndex)
    ) {
      onSelectPoolIndex(first.poolIndex);
    }
  }

  const currentOption = allOptions[safePoolIndex];
  const visibleOptions = useMemo(() => {
    const limited = filteredOptions.slice(0, 400);
    if (
      currentOption !== undefined &&
      !limited.some((opt) => opt.poolIndex === currentOption.poolIndex)
    ) {
      return [currentOption, ...limited];
    }
    return limited;
  }, [filteredOptions, currentOption]);

  const positionInFiltered = filteredOptions.findIndex(
    (opt) => opt.poolIndex === safePoolIndex,
  );
  const prevRound =
    positionInFiltered > 0
      ? filteredOptions[positionInFiltered - 1]
      : undefined;
  const nextRound =
    positionInFiltered >= 0 && positionInFiltered + 1 < filteredOptions.length
      ? filteredOptions[positionInFiltered + 1]
      : undefined;

  const { playerState, forward } = transport;
  const { frame, index } = playerState;
  const motion = useMemo(() => {
    if (!forward || reducedMotion || frame !== frames[index]) return {};
    const maxDurationMs = Math.max(
      80,
      Math.floor((450 / playerState.speed) * 0.85),
    );
    const beats = frameMotion(frames, index, playerState.speed, maxDurationMs);
    return {
      before: beats.find(
        (beat) =>
          beat.kind === "clear" ||
          (frame.transformation?.reelMoves !== undefined &&
            beat.kind === "highlight") ||
          (beat.kind === "effect" && beat.frame !== frame),
      ),
      after: beats.find((beat) => beat.frame === frame),
    };
  }, [forward, reducedMotion, frames, frame, index, playerState.speed]);
  const previousFrame = playerState.frames[index - 1];
  const mode = frame.modePath.join(" → ");
  const delta =
    (frame.delta >= 0n ? "+" : "") + formatWagerMultiplier(frame.delta);
  const total = formatWagerMultiplier(frame.runningTotal);
  const matching = filteredOptions.length.toLocaleString("en-US") + " matching";
  const filterLabel = payoutFilterLabel(filter, wager);
  const fields = (
    <>
      <label className="verifier-field">
        <span className="ui-label">{phone ? "Payout filter" : "Payout"}</span>
        <SelectField
          className="verifier-filter-select"
          value={filter}
          onChange={(event) =>
            handleFilterChange(event.target.value as PayoutFilter)
          }
        >
          {FILTERS.map((id) => (
            <option key={id} value={id}>
              {payoutFilterLabel(id, wager)}
            </option>
          ))}
        </SelectField>
      </label>
      <label className="verifier-field">
        <span className="ui-label">
          {phone ? "Round · " + matching : "Round"}
        </span>
        <SelectField
          className="verifier-round-select"
          value={safePoolIndex}
          onChange={(event) => onSelectPoolIndex(Number(event.target.value))}
        >
          {visibleOptions.map((option) => (
            <option key={option.poolIndex} value={option.poolIndex}>
              {option.idLabel} · {formatWagerMultiplier(option.payout)}
            </option>
          ))}
        </SelectField>
      </label>
    </>
  );
  function roundButtons(iconOnly: boolean) {
    const className = buttonClassName({ variant: "secondary", icon: iconOnly });
    return (
      <>
        <button
          type="button"
          className={className}
          aria-label="Prev round"
          disabled={!prevRound}
          onClick={() => prevRound && onSelectPoolIndex(prevRound.poolIndex)}
        >
          <PreviousIcon />
          {!iconOnly && "Prev round"}
        </button>
        <button
          type="button"
          className={className}
          aria-label="Next round"
          disabled={!nextRound}
          onClick={() => nextRound && onSelectPoolIndex(nextRound.poolIndex)}
        >
          {!iconOnly && "Next round"}
          <ChevronRightIcon />
        </button>
      </>
    );
  }

  const eventPanel =
    tab === "Raw event" ? (
      <>
        <div>
          <h3 className="ui-heading">Raw event JSON</h3>
          <div className="ui-label">seq #{frame.sequence}</div>
        </div>
        <pre className="verifier-code-block" tabIndex={0}>
          {JSON.stringify(frame.rawEvent, null, 2)}
        </pre>
      </>
    ) : (
      <>
        <div>
          <h3 className="ui-heading">{frame.title}</h3>
          <div className="ui-label">
            {frame.kind} · seq #{frame.sequence}
          </div>
        </div>
        <dl className="verifier-insp-facts">
          <Fact label="Mode">{mode}</Fact>
          <Fact label="Delta">{delta}</Fact>
          <Fact label="Running total">{total}</Fact>
          {frame.collected > 0n && (
            <Fact label="Collected">
              {formatWagerMultiplier(frame.collected)}
            </Fact>
          )}
          {frame.settlement.isCapped && (
            <>
              <Fact label="Reason">
                {frame.settlement.completionReason ?? "limit"}
              </Fact>
              <Fact label="Raw">
                {formatWagerMultiplier(frame.settlement.rawAwardTotal)}
              </Fact>
              <Fact label="Clipped">
                {formatWagerMultiplier(frame.settlement.clippedAmount)}
              </Fact>
            </>
          )}
        </dl>
        {frame.acceptedWinCandidates.length > 0 && (
          <div>
            <h4 className="ui-eyebrow">
              Accepted Win Rules ({frame.acceptedWinCandidates.length})
            </h4>
            <ul className="verifier-event-wins">
              {frame.acceptedWinCandidates.map((win) => (
                <li key={win.id}>
                  <strong>{win.symbolId}</strong> · {win.ruleId}
                  {win.lineId ? ` (${win.lineId})` : ""} ·{" "}
                  {formatWagerMultiplier(win.amount)} · cells{" "}
                  {win.positions.map(formatPosition).join(", ")}
                </li>
              ))}
            </ul>
          </div>
        )}

        {frame.v1Wins.length > 0 && (
          <div>
            <h4 className="ui-eyebrow">
              Accepted Wins ({frame.v1Wins.length})
            </h4>
            <ul className="verifier-event-wins">
              {frame.v1Wins.map((win, idx) => (
                <li key={`${win.lineId}-${idx}`}>
                  <strong>{win.symbolId}</strong> · {win.lineId} ·{" "}
                  {formatWagerMultiplier(win.amount)}
                </li>
              ))}
            </ul>
          </div>
        )}

        <ScopeVariableTable
          title="Round variables"
          entries={frame.variables.round}
        />
        <ScopeVariableTable
          title="Feature variables"
          entries={frame.variables.feature}
        />
        <ScopeVariableTable
          title="Spin variables"
          entries={frame.variables.spin}
        />
      </>
    );

  return (
    <div className="verifier-section-stack verifier-replay">
      <div
        className={panelClassName({ className: "verifier-replay-selector" })}
      >
        {phone ? (
          <div className="verifier-detail-label">
            <strong>
              Round {currentOption?.idLabel}{" "}
              <span className="ui-label">
                {currentOption && formatWagerMultiplier(currentOption.payout)}
              </span>
            </strong>
            <span className="ui-label">
              {matching} · {filterLabel.toLowerCase()}
            </span>
          </div>
        ) : (
          <>
            {fields}
            <span className="ui-label verifier-match-count">{matching}</span>
            <span className="verifier-spacer" />
          </>
        )}
        {roundButtons(phone)}
        {phone && (
          <IconButton
            type="button"
            variant="secondary"
            label="Choose a round"
            onClick={(event) => sheet.open("round", event.currentTarget)}
          >
            <ToolsIcon />
          </IconButton>
        )}
      </div>
      <Panel className="verifier-replay-panel">
        <PanelHeader className="verifier-round-heading">
          <h2 className="ui-heading verifier-trunc">{frame.title}</h2>
          {!phone && <Chip>{frame.kind}</Chip>}
          <span className="verifier-spacer" />
          <span className="ui-label verifier-nowrap" data-replay-sequence>
            seq #{frame.sequence}
          </span>
        </PanelHeader>
        <PanelBody className="verifier-round-body">
          <div className="verifier-cabinet-stage" {...stage}>
            <KitLogo />
            {frame.transformation ? (
              (() => {
                const cascadeRemoved =
                  frame.transformation.operation === "cascade" &&
                  frame.transformation.removedPositions.length > 0
                    ? frame.transformation.removedPositions
                    : undefined;
                const removedKeys = cascadeRemoved
                  ? new Set(cascadeRemoved.map(([col, row]) => `${col},${row}`))
                  : undefined;
                const changedPositions = frame.transformation.positions;
                return (
                  <div className="verifier-transform-compare">
                    <div className="verifier-transform-pane">
                      <div className="verifier-vrow">
                        <strong>Before</strong>
                        <span className="ui-label">
                          {frame.transformation.operation}
                          {cascadeRemoved
                            ? ` · ${cascadeRemoved.length} removed`
                            : ""}
                        </span>
                      </div>
                      <GridCabinet
                        dimensions={frame.dimensions}
                        layout={frame.layout}
                        grid={frame.transformation.before}
                        winningCellKeys={
                          motion.before?.frame.winningCellKeys ?? removedKeys
                        }
                        spinHeld={previousFrame?.spinHeld}
                        featureHeld={previousFrame?.featureHeld}
                        lockedValues={previousFrame?.lockedValues}
                        cellMotions={motion.before?.cells}
                        motionKey={index}
                        compact
                        ariaLabel="Grid before transformation"
                      />
                    </div>
                    <div className="verifier-transform-pane">
                      <div className="verifier-vrow">
                        <strong>After</strong>
                        <span className="ui-label">
                          {" "}
                          {frame.transformation.action} ·{" "}
                          {changedPositions.length} cell
                          {changedPositions.length === 1 ? "" : "s"}
                        </span>
                      </div>
                      <GridCabinet
                        dimensions={frame.dimensions}
                        layout={frame.layout}
                        grid={frame.transformation.after}
                        winningCellKeys={frame.winningCellKeys}
                        spinHeld={frame.spinHeld}
                        featureHeld={frame.featureHeld}
                        lockedValues={frame.lockedValues}
                        changedPositions={changedPositions}
                        cellMotions={motion.after?.cells}
                        motionKey={index}
                        compact
                        ariaLabel="Grid after transformation"
                      />
                    </div>
                  </div>
                );
              })()
            ) : (
              <GridCabinet
                dimensions={frame.dimensions}
                layout={frame.layout}
                grid={frame.grid}
                winningCellKeys={frame.winningCellKeys}
                spinHeld={frame.spinHeld}
                featureHeld={frame.featureHeld}
                lockedValues={frame.lockedValues}
                cellMotions={motion.after?.cells}
                motionKey={index}
                ariaLabel="Replay frame grid"
              />
            )}
          </div>
          <div className="verifier-vrow verifier-event-summary">
            <span className="ui-figure">{delta}</span>
            {frame.settlement.isCapped && (
              <Chip variant="attention">
                <Dot aria-hidden={undefined} />
                Capped
              </Chip>
            )}
            <div className="verifier-detail-label">
              <strong>Running total {total}</strong>
              <span className="ui-label">{mode}</span>
            </div>
            {phone && (
              <Button
                type="button"
                className="verifier-detail-open"
                onClick={(event) => {
                  setTab("Event");
                  sheet.open("event", event.currentTarget);
                }}
              >
                Event <ChevronRightIcon />
              </Button>
            )}
          </div>
          <div
            className="verifier-transport"
            role="region"
            aria-label="Replay transport controls"
          >
            <div className="verifier-transport-buttons">
              <IconButton
                type="button"
                variant="secondary"
                label="Restart"
                title="Restart"
                onClick={() => {
                  controllerRef.current?.pause();
                  seek(0);
                }}
                disabled={playerState.atStart && !playerState.playing}
              >
                <RestartIcon />
              </IconButton>
              <IconButton
                type="button"
                variant="secondary"
                label="Step Back"
                title="Step back"
                onClick={() => controllerRef.current?.stepBackward()}
                disabled={playerState.atStart}
              >
                <StepBackIcon />
              </IconButton>
              <Button
                type="button"
                variant="secondary"
                className="verifier-replay-play"
                onClick={() => {
                  if (playerState.playing) controllerRef.current?.pause();
                  else controllerRef.current?.play();
                }}
                disabled={playerState.totalFrames <= 1}
              >
                {playerState.playing ? (
                  <>
                    <PauseIcon />
                    Pause
                  </>
                ) : (
                  <>
                    <PlayIcon />
                    Play
                  </>
                )}
              </Button>
              <IconButton
                type="button"
                variant="secondary"
                label="Step Forward"
                title="Step forward"
                onClick={() => controllerRef.current?.stepForward()}
                disabled={playerState.atEnd}
              >
                <StepForwardIcon />
              </IconButton>
            </div>
            <div className="verifier-scrubber-row">
              <label
                htmlFor="verifier-event-scrubber"
                className="ui-label verifier-nowrap"
              >
                Event {index + 1} of {playerState.totalFrames}
              </label>
              <input
                id="verifier-event-scrubber"
                className="verifier-scrubber"
                type="range"
                min={0}
                max={Math.max(0, playerState.totalFrames - 1)}
                value={index}
                style={
                  {
                    "--replay-progress":
                      (100 * index) / Math.max(1, playerState.totalFrames - 1) +
                      "%",
                  } as CSSProperties
                }
                onChange={(event) => seek(Number(event.target.value))}
                aria-label="Event timeline scrubber"
              />
            </div>
            <div
              className="ui-segments verifier-replay-speeds"
              role="group"
              aria-label="Playback speed"
            >
              {SPEEDS.map((mult) => (
                <button
                  key={mult}
                  type="button"
                  onClick={() => handleSpeedChange(mult)}
                  aria-pressed={speed === mult}
                >
                  {mult}×
                </button>
              ))}
            </div>
          </div>
        </PanelBody>
      </Panel>
      <SectionInspector
        tabs={["Event", "Raw event"]}
        active={tab}
        onChange={setTab}
      >
        {eventPanel}
      </SectionInspector>
      {phone && sheet.view === "event" && (
        <SectionSheet label="Event details" onClose={sheet.close}>
          <div
            className="ui-segments verifier-file-format"
            role="group"
            aria-label="Event view"
          >
            <button
              type="button"
              aria-pressed={tab === "Event"}
              onClick={() => setTab("Event")}
            >
              Event
            </button>
            <button
              type="button"
              aria-pressed={tab === "Raw event"}
              onClick={() => setTab("Raw event")}
            >
              Raw event
            </button>
          </div>
          {eventPanel}
        </SectionSheet>
      )}
      {phone && sheet.view === "round" && (
        <SectionSheet label="Choose a round" onClose={sheet.close}>
          <h3 className="ui-heading">Choose a round</h3>
          <div className="verifier-round-fields">{fields}</div>
          <div className="verifier-file-paging">{roundButtons(false)}</div>
        </SectionSheet>
      )}
    </div>
  );
}
