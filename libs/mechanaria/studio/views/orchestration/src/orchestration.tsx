import { Button } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { readOrchestrations } from "mechanaria-studio-editing/orchestrations";
import type {
  BlockView,
  Orchestrations,
  OrchestrationView,
} from "mechanaria-studio-editing/orchestrations";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import {
  BlockList,
  BlockRow,
  BlockStart,
} from "mechanaria-studio-parts/blocks";
import { Icon } from "mechanaria-studio-parts/icon";
import { Note } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useRef, useState } from "react";

export function opensOrchestration(target: Target): boolean {
  return target.kind === "orchestration" || target.kind === "block";
}

/** The orchestration that a target names, or that holds the block it names. */
function orchestrationAt(
  all: Orchestrations,
  target: Target,
): string | undefined {
  if (target.kind === "orchestration") return target.at;
  return target.kind === "block"
    ? all.blocks.get(target.at)?.orchestration.at
    : undefined;
}

export function Orchestration({ studio }: { readonly studio: Studio }) {
  const state = useReadable(studio.document);
  const { selected, opened } = useReadable(studio.selection);
  const [last, setLast] = useState<string>();
  // Nothing is worked out until something is opened here.
  const all =
    opensOrchestration(selected) || last !== undefined
      ? readOrchestrations(state, studio.rounds[0]?.session)
      : undefined;
  // It stays when something else is selected.
  const asked = all && orchestrationAt(all, selected);
  if (asked !== undefined && asked !== last) setLast(asked);
  const at = asked ?? last;
  const gone = selected.kind === "block" && !all?.blocks.has(selected.at);
  const shown = at === undefined || gone ? undefined : all?.byAt.get(at);

  const heading = useRef<HTMLHeadingElement>(null);
  const seen = useRef(opened);
  useEffect(() => {
    if (opened === seen.current) return;
    seen.current = opened;
    if (!opened || !opensOrchestration(opened)) return;
    // The button that opened it can be gone or hidden now.
    const focused = document.activeElement;
    if (!focused || focused === document.body || focused.closest("[hidden]")) {
      heading.current?.focus();
    }
  }, [opened]);

  if (!shown) {
    return (
      <Note className="ui-studio-orchestration-empty" role="status">
        {gone
          ? "That action is no longer in the game."
          : at === undefined
            ? "Open an orchestration to see its blocks."
            : "That orchestration is no longer in the game."}
      </Note>
    );
  }
  return (
    <div className="ui-studio-orchestration">
      <Bar orchestration={shown} heading={heading} />
      <div
        key={shown.at}
        className="ui-studio-orchestration-view ui-scroll-thin"
      >
        {shown.start ? (
          <BlockStart outside={!shown.start.round}>
            on {shown.start.on}
          </BlockStart>
        ) : (
          <BlockStart outside>when another orchestration runs it</BlockStart>
        )}
        {shown.blocks.length ? (
          <BlockList>
            <Rows studio={studio} blocks={shown.blocks} selected={selected} />
          </BlockList>
        ) : (
          <Note className="ui-studio-orchestration-nothing">
            No actions. The event is answered and nothing happens.
          </Note>
        )}
      </div>
    </div>
  );
}

function Bar({
  orchestration,
  heading,
}: {
  readonly orchestration: OrchestrationView;
  readonly heading: React.RefObject<HTMLHeadingElement | null>;
}) {
  const { title, start, phase, claims, mode, group, overridden, nothing } =
    orchestration;
  return (
    <div className="ui-studio-orchestration-bar">
      <h2 ref={heading} tabIndex={-1} title={title}>
        {title}
      </h2>
      {start && (
        <Chip
          className={start.round ? "ui-studio-orchestration-round" : undefined}
          title={`on ${start.on}`}
        >
          on {start.on}
        </Chip>
      )}
      {mode !== undefined && <Chip>{mode}</Chip>}
      {group !== undefined && (
        <Chip title={`inside ${group}`}>
          <Icon name="lock" />
          inside {group}
        </Chip>
      )}
      {phase && <Chip>{phase} phase</Chip>}
      {claims.length > 0 && (
        <Chip
          title={`Presents the ${claims.join(" and ")} that follows directly`}
        >
          claims {claims.join(", ")}
        </Chip>
      )}
      {overridden && (
        <Chip
          variant="attention"
          title="This game replaces the library's version"
        >
          overridden
        </Chip>
      )}
      {nothing && <Chip>answers with nothing</Chip>}
    </div>
  );
}

function Rows({
  studio,
  blocks,
  selected,
}: {
  readonly studio: Studio;
  readonly blocks: readonly BlockView[];
  readonly selected: Target;
}) {
  return blocks.map(({ at, words, then, branches, detail }) => {
    const run =
      detail.kind === "run" && detail.at !== undefined
        ? ({ kind: "orchestration", at: detail.at } as const)
        : undefined;
    return (
      <BlockRow
        key={at}
        kind={detail.kind}
        words={words}
        {...(then !== undefined && { then })}
        selected={selected.kind === "block" && selected.at === at}
        onSelect={() => studio.selection.select({ kind: "block", at })}
        {...(run &&
          studio.selection.canOpen(run) && {
            action: (
              <Button
                type="button"
                size="small"
                variant="secondary"
                aria-label={`Open ${detail.kind === "run" ? detail.title : ""}`}
                onClick={() => studio.selection.open(run)}
              >
                Open
              </Button>
            ),
          })}
      >
        {branches.length > 0 &&
          branches.map((branch, index) => (
            <BlockList
              key={index}
              {...(branch.label !== undefined && { label: branch.label })}
            >
              <Rows
                studio={studio}
                blocks={branch.blocks}
                selected={selected}
              />
            </BlockList>
          ))}
      </BlockRow>
    );
  });
}
