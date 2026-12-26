import { buttonClassName, IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { SelectField } from "@slotbench/ui/field";
import {
  allShown,
  modelValues,
  readRound,
  type Orchestrated,
  type RoundSteps,
} from "mechanaria-studio-editing/round";
import type { SampleRound } from "mechanaria-studio-editing/rounds";
import type { Studio } from "mechanaria-studio-editing/studio";
import { eventIcon } from "mechanaria-studio-parts/event-icon";
import { Icon, type IconName } from "mechanaria-studio-parts/icon";
import {
  CheckMark,
  OrchestrationButton,
} from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

type PreviewState = ReturnType<Studio["preview"]["read"]>;

export function RoundView({ studio }: { readonly studio: Studio }) {
  const state = useReadable(studio.preview);
  const [picked, setPicked] = useState<string>();
  // A round that was just picked is not the preview's round until it is built. Once the
  // preview has answered, with that round or without it, the list follows it again.
  if (picked !== undefined && state.picture !== "building") {
    setPicked(undefined);
  }
  const round = studio.rounds.find(({ id }) => id === state.round);
  if (!round) {
    return (
      <p className="round-view round-empty">
        The round shows here with the preview.
      </p>
    );
  }
  return (
    <div className="round-view">
      <Timeline
        studio={studio}
        state={state}
        round={round}
        chosen={picked ?? state.round}
        onPick={(next) => {
          setPicked(next.id);
          studio.preview.showRound(next);
        }}
      />
    </div>
  );
}

/**
 * Where the scrubber is: the preview's step, or the step a drag asked for until the next
 * frame. A drag asks only for the newest one, so no jumps queue up.
 */
function useScrubber(studio: Studio, round: string, step: number) {
  const { preview } = studio;
  const [dragged, setDragged] = useState<number>();
  const wanted = useRef({ to: 0, playing: false });
  const frame = useRef<number>(undefined);
  const forget = () => {
    if (frame.current !== undefined) cancelAnimationFrame(frame.current);
    frame.current = undefined;
    setDragged(undefined);
  };
  useEffect(
    () => () => {
      if (frame.current !== undefined) cancelAnimationFrame(frame.current);
      frame.current = undefined;
      setDragged(undefined);
    },
    [round],
  );
  return {
    position: dragged ?? step,
    drag: (to: number) => {
      wanted.current = { to, playing: preview.read().playing };
      setDragged(to);
      frame.current ??= requestAnimationFrame(() => {
        frame.current = undefined;
        setDragged(undefined);
        const now = preview.read();
        // Not for another round, and not to stop one that started to play since.
        const started = now.playing && !wanted.current.playing;
        if (now.round === round && !started) preview.jumpTo(wanted.current.to);
      });
    },
    jump: (to: number) => {
      forget();
      preview.jumpTo(to);
    },
    forget,
  };
}

/** What a key asks for, on the scrubber and on the marks. */
function stepForKey(
  event: KeyboardEvent,
  at: number,
  stops: readonly number[],
): number | undefined {
  // Those belong to the browser.
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const previous = stops.findLast((stop) => stop < at);
  const next = stops.find((stop) => stop > at);
  const to = {
    ArrowLeft: previous ?? at,
    ArrowDown: previous ?? at,
    PageDown: previous ?? at,
    ArrowRight: next ?? at,
    ArrowUp: next ?? at,
    PageUp: next ?? at,
    Home: 0,
    End: stops.at(-1) ?? at,
  };
  if (!isKeyOf(to, event.key)) return;
  // Also at an end, where there is nowhere to go, the page does not scroll.
  event.preventDefault();
  // A jump to where it is would stop a round that plays.
  return to[event.key] === at ? undefined : to[event.key];
}

function Timeline({
  studio,
  state,
  round,
  chosen,
  onPick,
}: {
  readonly studio: Studio;
  readonly state: PreviewState;
  readonly round: SampleRound;
  readonly chosen: string | undefined;
  readonly onPick: (round: SampleRound) => void;
}) {
  const { reading } = useReadable(studio.document);
  const { step, steps, lifecycle, values, playing } = state;
  const read = useMemo(
    () => readRound(round, reading.graph),
    [round, reading.graph],
  );
  const { position, drag, jump, forget } = useScrubber(studio, round.id, step);
  const marks = useRef<HTMLDivElement>(null);
  // What the status speaks of: a step that a button asked for, or a round that played.
  const [heard, setHeard] = useState<"button" | "played">();
  if (playing && heard !== "played") setHeard("played");
  const previous = read.stops.findLast((stop) => stop < position);
  const next = read.stops.find((stop) => stop > position);
  const columns = {
    gridTemplateColumns: `repeat(${read.events.length + 1}, minmax(0, 1fr))`,
  };
  const rows = modelValues(values, reading.fields, round.session);
  const ended = steps > 0 && step === steps && lifecycle === "idle";
  const over = ended && allShown(rows);
  const errors = reading.errors.length;
  const ask = (to: number) => {
    setHeard("button");
    jump(to);
  };
  const overText = over
    ? "The round is over and every shown value equals its settled value."
    : "The round is over.";

  return (
    <>
      <div className="round-bar">
        <SelectField
          className="round-select"
          aria-label="Recorded round"
          title="Rounds come from the pinned math package"
          value={chosen}
          onChange={({ target }) => {
            const next = studio.rounds.find(({ id }) => id === target.value);
            if (!next) return;
            forget();
            setHeard(undefined);
            onPick(next);
          }}
        >
          {studio.rounds.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </SelectField>
        <IconButton
          type="button"
          variant="secondary"
          className="round-move"
          label="Previous event"
          title="Previous event"
          aria-disabled={previous === undefined || undefined}
          onClick={() => {
            if (previous !== undefined) ask(previous);
          }}
        >
          <Icon name="prev" />
        </IconButton>
        <IconButton
          type="button"
          variant="secondary"
          className="round-move"
          label="Next event"
          title="Next event"
          aria-disabled={next === undefined || undefined}
          onClick={() => {
            if (next !== undefined) ask(next);
          }}
        >
          <Icon name="next" />
        </IconButton>
        <StepInfo studio={studio} read={read} step={step} />
      </div>
      <div className="ui-sr-only" role="status">
        {heard === "button" && valueText(step, read)}
        {heard === "played" && !playing && ended && overText}
      </div>
      <div className="round-timeline">
        <div className="round-bands" style={columns} aria-hidden="true">
          <div className="round-band round-band-start" />
          {read.bands.map(({ mode, from, to }) => (
            <div
              key={from}
              className="round-band"
              style={{ gridColumn: `${from + 2} / ${to + 3}` }}
              title={mode}
            >
              {mode}
            </div>
          ))}
        </div>
        <div
          ref={marks}
          className="round-ticks"
          style={columns}
          role="group"
          aria-label="Events of the round"
          onKeyDown={(event) => {
            const to = stepForKey(event, position, read.stops);
            if (to === undefined) return;
            setHeard(undefined);
            marks.current?.querySelectorAll("button")[to]?.focus();
            jump(to);
          }}
        >
          <Tick
            at={0}
            step={step}
            icon="wave"
            short="start"
            name="Step 0, start"
            title="Step 0: before the first event"
            ask={ask}
          />
          {read.events.map((event, index) => (
            <Tick
              key={index}
              at={index + 1}
              step={step}
              icon={eventIcon(event.kind)}
              short={event.short}
              name={`Step ${index + 1}, ${event.short}: ${event.name}, ${event.mode}`}
              title={`Step ${index + 1}: ${event.name}. ${event.detail}`}
              unanswered={
                event.answers.length === 0 && event.claimedBy.length === 0
              }
              ask={ask}
            />
          ))}
        </div>
        <input
          className="round-scrub"
          type="range"
          min={0}
          max={read.events.length}
          step={1}
          value={position}
          aria-label="Scrub through the recorded round"
          aria-valuetext={valueText(position, read)}
          onChange={({ target }) => {
            setHeard(undefined);
            drag(Number(target.value));
          }}
          onKeyDown={(event) => {
            const to = stepForKey(event, position, read.stops);
            if (to === undefined) return;
            setHeard(undefined);
            jump(to);
          }}
        />
      </div>
      <table className="round-model" aria-label="Game model">
        <thead>
          <tr>
            <th scope="col">Game model</th>
            {rows.map(({ name }) => (
              <th key={name} scope="col">
                {name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th
              scope="row"
              title="What the server knows: fixed when the round arrives"
            >
              Settled
            </th>
            {rows.map(({ name, settled }) => (
              <Value key={name} value={settled} />
            ))}
          </tr>
          <tr>
            <th scope="row" title="What the player has seen so far">
              Shown
            </th>
            {rows.map(({ name, shown, behind }) => (
              <Value key={name} value={shown} behind={behind} />
            ))}
          </tr>
        </tbody>
      </table>
      <div className="round-foot">
        {over ? (
          <>
            <CheckMark status="ok" aria-hidden="true" />
            <span>{overText}</span>
          </>
        ) : (
          <span>
            Scrubbing snaps every module to the model at that step. Amber values
            have not been shown to the player yet.
          </span>
        )}
        {errors > 0 && (
          <Chip variant="danger" className="round-blocked">
            <Icon name="error" />
            Play is blocked by {errors} error{errors === 1 ? "" : "s"}
          </Chip>
        )}
      </div>
    </>
  );
}

function isKeyOf<T extends object>(
  object: T,
  key: PropertyKey,
): key is keyof T {
  return Object.hasOwn(object, key);
}

function valueText(step: number, { events }: RoundSteps): string {
  const event = events[step - 1];
  return event
    ? `Step ${step} of ${events.length}, ${event.mode}, ${event.name}`
    : `Step ${step} of ${events.length}, before the first event`;
}

function Tick({
  at,
  step,
  icon,
  short,
  name,
  title,
  unanswered,
  ask,
}: {
  readonly at: number;
  readonly step: number;
  readonly icon: IconName;
  readonly short: string;
  readonly name: string;
  readonly title: string;
  readonly unanswered?: boolean;
  readonly ask: (step: number) => void;
}) {
  return (
    <button
      type="button"
      className="round-tick"
      // Only the current mark is in the tab order. The arrow keys move from it.
      tabIndex={at === step ? 0 : -1}
      data-past={at < step || undefined}
      data-unanswered={unanswered || undefined}
      aria-current={at === step ? "step" : undefined}
      aria-label={unanswered ? `${name}, no orchestration` : name}
      title={title}
      onClick={() => ask(at)}
    >
      <Icon name={icon} />
      <small>{short}</small>
    </button>
  );
}

function StepInfo({
  studio,
  read,
  step,
}: {
  readonly studio: Studio;
  readonly read: RoundSteps;
  readonly step: number;
}) {
  const event = read.events[step - 1];
  const runs = event?.answers.filter((answer) => answer.runs) ?? [];
  const nothing = event?.answers.filter((answer) => !answer.runs) ?? [];
  return (
    <div className="round-step">
      <b>
        Step {step} of {read.events.length}
      </b>
      {event ? (
        <>
          <Chip className="round-mode">{event.mode}</Chip>
          <code>{event.name}</code>
          <span className="round-detail" title={event.detail}>
            {event.detail}
          </span>
          {event.claimedBy.length > 0 ? (
            <Links studio={studio} word="claimed by" to={event.claimedBy} />
          ) : (
            <>
              {runs.length > 0 && (
                <Links studio={studio} word="runs" to={runs} />
              )}
              {nothing.length > 0 && (
                <Links studio={studio} word="answered by" to={nothing} />
              )}
              {event.answers.length === 0 && (
                <Chip variant="danger">
                  <Icon name="error" />
                  no orchestration
                </Chip>
              )}
            </>
          )}
        </>
      ) : (
        <span className="round-detail">Nothing has been shown yet.</span>
      )}
    </div>
  );
}

function Links({
  studio,
  word,
  to,
}: {
  readonly studio: Studio;
  readonly word: string;
  readonly to: readonly Orchestrated[];
}): ReactNode {
  return (
    <>
      <span className="round-word">{word}</span>
      {to.map(({ at, title }) => {
        const target = { kind: "orchestration", at } as const;
        return studio.selection.canOpen(target) ? (
          <OrchestrationButton
            key={at}
            title={title}
            onClick={() => studio.selection.open(target)}
          >
            {title}
          </OrchestrationButton>
        ) : (
          // The part's look, without a button that would do nothing.
          <span
            key={at}
            className={buttonClassName({
              variant: "secondary",
              size: "small",
              className: "ui-orchestration-button",
            })}
            title={title}
          >
            <Icon name="orch" />
            <span>{title}</span>
          </span>
        );
      })}
    </>
  );
}

function Value({
  value,
  behind = false,
}: {
  readonly value: string | undefined;
  readonly behind?: boolean;
}) {
  if (value === undefined) {
    return (
      <td data-missing="">
        <span aria-hidden="true">—</span>
        <span className="ui-sr-only">missing</span>
      </td>
    );
  }
  return (
    <td
      data-behind={behind || undefined}
      title={behind ? "Behind settled" : ""}
    >
      {value}
      {behind && <span className="ui-sr-only">, behind settled</span>}
    </td>
  );
}
