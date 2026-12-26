import { Chip, Dot } from "@slotbench/ui/chip";
import {
  currentEvent,
  readModeMap,
  type MapAnswer,
  type MapMode,
  type MapRow,
  type MapStart,
  type ModeMapView as ModeMapData,
} from "mechanaria-studio-editing/mode-map";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import {
  CheckMark,
  OrchestrationButton,
} from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useId } from "react";

const states = {
  loading: ["Loading", "Not designed yet."],
  idle: ["Idle", "Waiting for the player."],
  waiting: ["Waiting for the round", "The backend picks and settles a round."],
  presenting: [
    "Presenting",
    "The engine walks the recorded round, event by event.",
  ],
} as const;

/** The tab's title, with a mark while an event has no answer. */
export function ModeMapLabel({ studio }: { readonly studio: Studio }) {
  const { missing } = useModeMap(studio);
  return (
    <span className="mode-map-label">
      <span>
        Mode map
        {missing && (
          <span className="ui-sr-only"> (an event has no orchestration)</span>
        )}
      </span>
      {missing && <CheckMark status="error" aria-hidden="true" />}
    </span>
  );
}

export function ModeMapView({ studio }: { readonly studio: Studio }) {
  const map = useModeMap(studio);
  const { game } = useReadable(studio.document);
  const preview = useReadable(studio.preview);
  const current = currentEvent(studio.rounds, preview);
  // With no picture after a failed build, the game is in no state at all.
  const failed = preview.picture === "none" && preview.failure !== undefined;
  const state = failed ? undefined : preview.lifecycle;
  const modesId = useId();
  return (
    <div className="mode-map">
      <div className="mode-map-head">
        <Chip>
          <Icon name="lock" />
          Generated
        </Chip>
        <p>
          Drawn from the engine lifecycle and from{" "}
          <span className="mode-map-math" title={game.math.identity}>
            math {game.math.identity.slice(0, 7)}
          </span>
          . Nobody draws this map. You decide what each event does.
        </p>
      </div>
      <ol className="mode-map-life" aria-label="Lifecycle">
        {map.states.map((one) => {
          const [title, about] = states[one];
          return (
            <li
              key={one}
              className="mode-map-state"
              aria-current={state === one ? "true" : undefined}
            >
              <h2>{title}</h2>
              <p>{about}</p>
              {one === "idle" && map.idle.length > 0 && (
                <ul>
                  {map.idle.map((start) => (
                    <Start key={start.at} studio={studio} start={start} />
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>
      <div className="mode-map-back">
        <span>
          <span className="ui-sr-only">From Presenting back to Idle: </span>
          round complete, shown equals settled
        </span>
      </div>
      <section className="mode-map-modes" aria-labelledby={modesId}>
        <div className="mode-map-modes-head">
          <h2 className="ui-eyebrow" id={modesId}>
            Modes in the math package
          </h2>
          <Chip className="mode-map-emotiona">
            <Dot />
            Emotiona
          </Chip>
          <p>
            {map.modes.length === 1
              ? "Each mode lists the events the package records there."
              : "Each mode lists every event that the package records."}
          </p>
        </div>
        <div className="mode-map-grid">
          {map.modes.map((mode) => (
            <Mode
              key={mode.mode}
              studio={studio}
              mode={mode}
              only={map.modes.length === 1}
              current={current?.mode === mode.mode ? current.kind : undefined}
            />
          ))}
        </div>
      </section>
      {map.anytime.length > 0 && (
        <section className="mode-map-anytime">
          <h2>At any time</h2>
          <ul>
            {map.anytime.map((start) => (
              <Start
                key={start.at}
                studio={studio}
                start={start}
                note="starts from outside the round"
              />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function useModeMap(studio: Studio): ModeMapData {
  return readModeMap(useReadable(studio.document));
}

function Mode({
  studio,
  mode: { mode, name, rows },
  only,
  current,
}: {
  readonly studio: Studio;
  readonly mode: MapMode;
  readonly only: boolean;
  /** The kind of the current event, when it is of this mode. */
  readonly current: string | undefined;
}) {
  const id = useId();
  return (
    <section
      className="mode-map-mode"
      aria-labelledby={id}
      aria-current={current === undefined ? undefined : "true"}
    >
      <div className="mode-map-mode-head">
        <Dot className="mode-map-emotiona-dot" />
        <h3 id={id}>{name}</h3>
        <small>{mode}</small>
      </div>
      <ul>
        {rows.map((row) => (
          <Row
            key={row.kind}
            studio={studio}
            row={row}
            where={only ? ` in ${name}` : ""}
            current={current === row.kind}
          />
        ))}
      </ul>
    </section>
  );
}

function Row({
  studio,
  row: { name, answered, by, claimedBy, sharedWith },
  where,
  current,
}: {
  readonly studio: Studio;
  readonly row: MapRow;
  readonly where: string;
  readonly current: boolean;
}) {
  const missing = answered === "missing";
  const shared =
    sharedWith === undefined
      ? undefined
      : `The same orchestration${by.length > 1 ? "s answer" : " answers"} this event in ${sharedWith}`;
  return (
    <li
      className="mode-map-row"
      data-answered={answered}
      aria-current={current ? "true" : undefined}
    >
      {missing && <CheckMark status="error" aria-hidden="true" />}
      <span className="mode-map-event">{name}</span>
      <span className="mode-map-arrow" aria-hidden="true">
        →
      </span>
      <div className="mode-map-answers">
        {missing && <b>No orchestration</b>}
        {answered === "nothing" && (
          <span className="mode-map-nothing" title="Answered with nothing">
            Answered with nothing
          </span>
        )}
        {by.map((answer) => (
          <div className="mode-map-answer" key={answer.at}>
            {by.length > 1 && (
              <span className="mode-map-phase">{answer.phase}</span>
            )}
            <Orchestrated studio={studio} {...answer} />
          </div>
        ))}
        {claimedBy.map((answer) => (
          <Claim key={answer.at} studio={studio} answer={answer} />
        ))}
      </div>
      {shared !== undefined && (
        <Chip variant="outline" className="mode-map-shared" title={shared}>
          shared<span className="ui-sr-only">. {shared}</span>
        </Chip>
      )}
      {missing && (
        <p>
          The package records this event{where}. The game cannot run until
          something answers it.
        </p>
      )}
    </li>
  );
}

function Claim({
  studio,
  answer,
}: {
  readonly studio: Studio;
  readonly answer: MapAnswer;
}) {
  return (
    <div className="mode-map-answer">
      <span className="mode-map-phase">claimed by</span>
      <Orchestrated studio={studio} {...answer} />
    </div>
  );
}

function Start({
  studio,
  start: { source, title, at },
  note,
}: {
  readonly studio: Studio;
  readonly start: MapStart;
  readonly note?: string;
}) {
  return (
    <li className="mode-map-row">
      <span className="mode-map-source" title={source}>
        {source}
      </span>
      <span className="mode-map-arrow" aria-hidden="true">
        →
      </span>
      <Orchestrated studio={studio} at={at} title={title} />
      {note !== undefined && <span className="mode-map-note">{note}</span>}
    </li>
  );
}

/** An orchestration: a button where a view can open it, and plain text until then. */
function Orchestrated({
  studio,
  at,
  title,
}: {
  readonly studio: Studio;
  readonly at: string;
  readonly title: string;
}) {
  const { opened } = useReadable(studio.selection);
  const target = { kind: "orchestration", at } as const;
  if (!studio.selection.canOpen(target)) {
    return (
      <span className="mode-map-text" title={title}>
        <Icon name="orch" />
        <span>{title}</span>
      </span>
    );
  }
  return (
    <OrchestrationButton
      className="mode-map-link"
      title={title}
      aria-current={
        opened?.kind === "orchestration" && opened.at === at
          ? "true"
          : undefined
      }
      onClick={() => studio.selection.open(target)}
    >
      {title}
    </OrchestrationButton>
  );
}
