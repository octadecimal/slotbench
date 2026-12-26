import { Chip } from "@slotbench/ui/chip";
import type { ModuleNode } from "mechanaria-studio-editing/document";
import type {
  Behind,
  BoardChild,
  BoardOrchestration,
  GroupBoard,
} from "mechanaria-studio-editing/group-face";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import type { IconName } from "mechanaria-studio-parts/icon";
import { Banner, Note } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { Fragment, useId, useState } from "react";
import type { ReactNode, Ref } from "react";
import { Lines } from "./lines.tsx";
import type { Line } from "./lines.tsx";
import { NodeName, OpenGroup, Separator } from "./parts.tsx";

/** Where a line ends inside the group. */
function inside(behind: Behind, side: "in" | "out"): string {
  if (behind.kind === "answer") {
    return `answer-${side}:${behind.orchestration}`;
  }
  return `${behind.kind}:${behind.child}:${behind.name}`;
}

function linesOf(board: GroupBoard, chosen: string | undefined): Line[] {
  const selected = (child: string) =>
    board.children.find(({ name }) => name === child)?.node.path === chosen;
  const marked = (behind: Behind) =>
    behind.kind !== "answer" && selected(behind.child);
  return [
    ...board.triggers.flatMap(({ name, behind }) =>
      behind.map((end) => ({
        from: `in:${name}`,
        to: inside(end, "in"),
        selected: marked(end),
      })),
    ),
    ...board.whole.map(({ name, child }) => ({
      from: `whole:${name}`,
      to: `child:${child}`,
      selected: selected(child),
    })),
    ...board.events.flatMap(({ name, behind }) =>
      behind.map((end) => ({
        from: inside(end, "out"),
        to: `out:${name}`,
        selected: marked(end),
      })),
    ),
  ];
}

export function GroupForm({
  studio,
  board,
  trail,
  heading,
  go,
}: {
  readonly studio: Studio;
  readonly board: GroupBoard;
  readonly trail: readonly ModuleNode[];
  readonly heading: Ref<HTMLHeadingElement>;
  readonly go: (target: Target) => void;
}) {
  const { selected } = useReadable(studio.selection);
  const [frame, setFrame] = useState<HTMLDivElement | null>(null);
  const { node, children, orchestrations } = board;
  const sealed = node.inside || node.library !== undefined;
  const titleOf = (child: string) =>
    children.find(({ name }) => name === child)?.node.title ?? child;
  const answerOf = (name: string) =>
    orchestrations.find((one) => one.name === name)?.title ?? name;
  const triggerBehind = (behind: Behind) =>
    behind.kind === "answer"
      ? `Answered by ${answerOf(behind.orchestration)}.`
      : `Goes to ${behind.name} of ${titleOf(behind.child)}.`;
  const eventBehind = (behind: Behind) =>
    behind.kind === "answer"
      ? `Announced after ${answerOf(behind.orchestration)}.`
      : `Comes from ${behind.name} of ${titleOf(behind.child)}.`;
  const counted = (count: number, one: string) =>
    count > 0 ? [`${count} ${one}${count === 1 ? "" : "s"}`] : [];
  const contents = [
    ...counted(
      children.filter((child) => child.node.kind === "module").length,
      "module",
    ),
    ...counted(
      children.filter((child) => child.node.kind === "group").length,
      "group",
    ),
    ...counted(orchestrations.length, "orchestration"),
  ].join(", ");

  return (
    <>
      <div className="ui-group-face-bar">
        <nav className="ui-group-face-crumbs" aria-label="Path">
          {trail.slice(0, -1).map((step, index) => (
            <span key={step.path} className="ui-group-face-step">
              <button
                type="button"
                onClick={() =>
                  go(
                    index === 0
                      ? { kind: "game" }
                      : { kind: "module", path: step.path },
                  )
                }
              >
                {step.title}
              </button>
              <span aria-hidden="true">›</span>
            </span>
          ))}
          <Icon name="group" />
          <h2 ref={heading} tabIndex={-1}>
            {node.title}
          </h2>
        </nav>
        {sealed && (
          <Chip>
            <Icon name="lock" />
            sealed
          </Chip>
        )}
        {node.library && <Chip>library v{node.library.version}, pinned</Chip>}
      </div>
      <Banner>
        {sealed
          ? "Linked to the library. Nothing inside is reachable from outside unless it is exposed on an edge. The inside is read-only here; this game keeps only its overrides."
          : "Part of the game document. Nothing inside is reachable from outside unless it is exposed on an edge. The inside is read-only here."}
      </Banner>
      <div ref={setFrame} className="ui-group-face-frame">
        <Lines
          frame={frame}
          lines={linesOf(
            board,
            selected.kind === "module" ? selected.path : undefined,
          )}
        />
        <div className="ui-group-face-edge" data-side="in">
          <Ports
            title="Triggers in"
            icon="bolt"
            empty={!board.triggers.length && !board.whole.length}
          >
            {board.triggers.map(({ name, text, finishes, behind }) => (
              <li
                key={name}
                className="ui-group-face-port"
                data-port={`in:${name}`}
              >
                <code title={text}>{text}</code>
                <Separator />
                <small>ends: {finishes}</small>
                <span className="ui-sr-only">
                  {`. ${behind.map(triggerBehind).join(" ") || "Nothing is behind it."}`}
                </span>
              </li>
            ))}
            {board.whole.map(({ name, child }) => (
              <li
                key={name}
                className="ui-group-face-port"
                data-port={`whole:${name}`}
              >
                <Icon name="module" />
                <code title={name}>{name}</code>
                <Separator />
                <small>whole module</small>
                <span className="ui-sr-only">{`. This is ${titleOf(child)} inside.`}</span>
              </li>
            ))}
          </Ports>
          <Ports title="Settings out" empty={!board.settings.length}>
            {board.settings.map(({ name, title, from }) => (
              <li key={name} className="ui-group-face-port">
                <span title={title}>{title}</span>
                <Separator />
                <small>{from}</small>
              </li>
            ))}
          </Ports>
        </div>
        <div className="ui-group-face-inside">
          <h3 className="ui-group-face-column">
            Inside <span>{contents}</span>
          </h3>
          <ul aria-label="Inside">
            {children.map((child) => (
              <li key={child.name}>
                <Child studio={studio} child={child} go={go} />
              </li>
            ))}
            {orchestrations.map((orchestration) => (
              <li key={orchestration.name}>
                <Answer studio={studio} orchestration={orchestration} />
              </li>
            ))}
          </ul>
        </div>
        <div className="ui-group-face-edge" data-side="out">
          <Ports title="Events out" icon="wave" empty={!board.events.length}>
            {board.events.map(({ name, behind }) => (
              <li
                key={name}
                className="ui-group-face-port"
                data-port={`out:${name}`}
              >
                <code title={name}>{name}</code>
                <span className="ui-sr-only">
                  {`. ${behind.map(eventBehind).join(" ") || "Nothing is behind it."}`}
                </span>
              </li>
            ))}
          </Ports>
        </div>
      </div>
    </>
  );
}

function Ports({
  title,
  icon,
  empty,
  children,
}: {
  readonly title: string;
  readonly icon?: IconName;
  readonly empty: boolean;
  readonly children: ReactNode;
}) {
  const heading = useId();
  return (
    <>
      <h3 id={heading} className="ui-group-face-column">
        {icon && <Icon name={icon} />}
        {title}
      </h3>
      {empty ? (
        <Note>None</Note>
      ) : (
        <ul aria-labelledby={heading}>{children}</ul>
      )}
    </>
  );
}

function Child({
  studio,
  child,
  go,
}: {
  readonly studio: Studio;
  readonly child: BoardChild;
  readonly go: (target: Target) => void;
}) {
  const { selected } = useReadable(studio.selection);
  const { name, node, whole, triggers, events } = child;
  const exposed = (outside: readonly string[]) =>
    outside.length > 0 && (
      <span className="ui-sr-only">{`, outside the group as ${outside.join(" and ")}`}</span>
    );
  return (
    <article
      className="ui-group-face-card"
      aria-label={node.title}
      data-selected={
        (selected.kind === "module" && selected.path === node.path) || undefined
      }
    >
      <div className="ui-group-face-card-head" data-port={`child:${name}`}>
        <Icon name={node.kind === "module" ? "module" : "group"} />
        <NodeName studio={studio} node={node} />
        {node.library && (
          <>
            <Separator />
            <span className="ui-group-face-kind">v{node.library.version}</span>
          </>
        )}
        <span className="ui-group-face-space" />
        {whole.length > 0 && (
          <>
            <Separator />
            <span className="ui-group-face-kind">
              whole
              <span className="ui-sr-only">{` module is outside the group as ${whole.join(" and ")}`}</span>
            </span>
          </>
        )}
        {node.kind === "group" && <OpenGroup node={node} go={go} />}
      </div>
      {triggers.length + events.length > 0 && (
        <div className="ui-group-face-card-body">
          {triggers.length > 0 ? (
            <ul aria-label={`Triggers of ${node.title}`}>
              {triggers.map((trigger) => (
                <li
                  key={trigger.name}
                  className="ui-group-face-row"
                  data-port={`trigger:${name}:${trigger.name}`}
                >
                  <Icon name="bolt" />
                  <code title={trigger.text}>{trigger.text}</code>
                  {exposed(trigger.outside)}
                </li>
              ))}
            </ul>
          ) : (
            <div />
          )}
          {events.length > 0 ? (
            <ul aria-label={`Events of ${node.title}`}>
              {events.map((event) => (
                <li
                  key={event.name}
                  className="ui-group-face-row"
                  data-side="out"
                  data-port={`event:${name}:${event.name}`}
                >
                  <code title={event.name}>{event.name}</code>
                  <Icon name="wave" />
                  {exposed(event.outside)}
                </li>
              ))}
            </ul>
          ) : (
            <div />
          )}
        </div>
      )}
    </article>
  );
}

function Answer({
  studio,
  orchestration,
}: {
  readonly studio: Studio;
  readonly orchestration: BoardOrchestration;
}) {
  const { name, at, title, overridden, on, announces, calls, runs } =
    orchestration;
  const target: Target = { kind: "orchestration", at };
  return (
    <article
      className="ui-group-face-card ui-group-face-orchestration"
      aria-label={title}
    >
      <div className="ui-group-face-card-head">
        <Icon name="orch" />
        {studio.selection.canOpen(target) ? (
          <button
            type="button"
            className="ui-group-face-name"
            title={title}
            onClick={() => studio.selection.open(target)}
          >
            {title}
          </button>
        ) : (
          <span className="ui-group-face-name" title={title}>
            {title}
          </span>
        )}
        {overridden && (
          <>
            <Separator />
            <Chip
              variant="attention"
              title="This game replaces the library's version"
            >
              overridden
            </Chip>
          </>
        )}
      </div>
      {(on !== undefined || announces !== undefined) && (
        <div className="ui-group-face-answers">
          <span className="ui-group-face-row" data-port={`answer-in:${name}`}>
            {on !== undefined && (
              <>
                <span className="ui-group-face-muted">on </span>
                <code title={on}>{on}</code>
              </>
            )}
          </span>
          <span
            className="ui-group-face-row"
            data-side="out"
            data-port={`answer-out:${name}`}
          >
            {announces !== undefined && (
              <>
                {on !== undefined && <Separator />}
                <span className="ui-group-face-muted">announces </span>
                <code title={announces}>{announces}</code>
              </>
            )}
          </span>
        </div>
      )}
      <Chips label="calls" names={calls} />
      <Chips label="runs" names={runs} />
    </article>
  );
}

function Chips({
  label,
  names,
}: {
  readonly label: string;
  readonly names: readonly string[];
}) {
  return (
    names.length > 0 && (
      <div className="ui-group-face-calls">
        <span className="ui-group-face-muted">{label} </span>
        {names.map((one, index) => (
          <Fragment key={one}>
            {index > 0 && <Separator />}
            <Chip>{one}</Chip>
          </Fragment>
        ))}
      </div>
    )
  );
}
