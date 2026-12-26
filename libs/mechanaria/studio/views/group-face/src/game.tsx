import { Chip } from "@slotbench/ui/chip";
import { gameBoard } from "mechanaria-studio-editing/group-face";
import type { BoardReference } from "mechanaria-studio-editing/group-face";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import { CheckMark, Note } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useId } from "react";
import type { Ref } from "react";
import { NodeName, OpenGroup, Separator } from "./parts.tsx";

function Reference({ reference }: { readonly reference: BoardReference }) {
  const { label, byName, moved, target } = reference;
  return (
    <li className="ui-group-face-reference" data-moved={moved || undefined}>
      <Icon name="link" />
      <span>
        {label}
        {moved && <span aria-hidden="true"> ↷</span>}
      </span>
      {moved && <span className="ui-sr-only">, set by hand</span>}
      {byName > 0 && (
        <>
          <Separator />
          <span className="ui-group-face-muted">+{byName} by name</span>
        </>
      )}
      <span className="ui-sr-only"> points at </span>
      <span className="ui-group-face-space" />
      {target ? (
        <span title={target.join(" › ")}>{target.join(" › ")}</span>
      ) : (
        <Chip variant="attention">not set</Chip>
      )}
    </li>
  );
}

export function GameForm({
  studio,
  heading,
  go,
}: {
  readonly studio: Studio;
  readonly heading: Ref<HTMLHeadingElement>;
  readonly go: (target: Target) => void;
}) {
  const { reading } = useReadable(studio.document);
  const scenes = useReadable(studio.scenes);
  const { selected } = useReadable(studio.selection);
  const { cards, orchestrations } = gameBoard(reading, scenes);
  const modules = useId();
  const map: Target = { kind: "mode-map" };
  const answers = (
    <>
      <Icon name="orch" />
      <b>Orchestrations</b>
      <Separator />
      <span className="ui-group-face-kind">
        {orchestrations.count} on the mode map
      </span>
    </>
  );
  return (
    <>
      <div className="ui-group-face-bar">
        <span className="ui-group-face-crumbs">
          <Icon name="group" />
          <h2 ref={heading} tabIndex={-1}>
            {reading.top.title}
          </h2>
        </span>
        <Chip>top group</Chip>
        <span className="ui-group-face-space" />
        <Note>
          Open a group to see inside it. References run to the Scenes panel.
        </Note>
      </div>
      <div className="ui-group-face-game">
        <h3 className="ui-group-face-column">
          <span id={modules}>Modules</span>
          <Separator />
          <Chip>game document</Chip>
        </h3>
        <ul aria-labelledby={modules}>
          {cards.map(({ node, type, references }) => (
            <li key={node.path}>
              <article
                className="ui-group-face-card"
                aria-label={node.title}
                data-selected={
                  (selected.kind === "module" && selected.path === node.path) ||
                  undefined
                }
              >
                <div className="ui-group-face-card-head">
                  <Icon name={node.kind === "module" ? "module" : "group"} />
                  <NodeName studio={studio} node={node} />
                  <Separator />
                  <span className="ui-group-face-kind">
                    {node.kind === "module"
                      ? type
                      : node.library
                        ? "sealed group"
                        : "group"}
                  </span>
                  <span className="ui-group-face-space" />
                  {node.kind === "group" && <OpenGroup node={node} go={go} />}
                </div>
                {references.length > 0 && (
                  <ul
                    className="ui-group-face-references"
                    aria-label={`References of ${node.title}`}
                  >
                    {references.map((reference, index) => (
                      <Reference key={index} reference={reference} />
                    ))}
                  </ul>
                )}
              </article>
            </li>
          ))}
        </ul>
        <div className="ui-group-face-card ui-group-face-orchestration">
          {studio.selection.canOpen(map) ? (
            <button
              type="button"
              className="ui-group-face-card-head ui-group-face-map"
              onClick={() => studio.selection.open(map)}
            >
              {answers}
              <Problem shown={orchestrations.problem} />
            </button>
          ) : (
            <div className="ui-group-face-card-head">
              {answers}
              <Problem shown={orchestrations.problem} />
            </div>
          )}
        </div>
      </div>
    </>
  );
}

function Problem({ shown }: { readonly shown: boolean }) {
  return (
    shown && (
      <>
        <Separator />
        <CheckMark
          status="error"
          aria-label="Has problems"
          className="ui-group-face-problem"
        />
      </>
    )
  );
}
