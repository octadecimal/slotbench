import { Field } from "@slotbench/ui/field";
import { readOrchestrations } from "mechanaria-studio-editing/orchestrations";
import type {
  BlockDetail,
  TargetView,
} from "mechanaria-studio-editing/orchestrations";
import type { Studio } from "mechanaria-studio-editing/studio";
import { blockIcons } from "mechanaria-studio-parts/blocks";
import { Icon } from "mechanaria-studio-parts/icon";
import {
  Note,
  OrchestrationButton,
  PropertyRow,
  ReferenceButton,
} from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useId } from "react";
import { Gone, Sheet } from "./orchestration.tsx";
import { countOf, Heading } from "./panel.tsx";

const names: Readonly<Record<BlockDetail["kind"], string>> = {
  call: "Call a trigger",
  "wait-for-event": "Wait for an event",
  "wait-for-time": "Wait for a time",
  set: "Set a model value",
  run: "Run an orchestration",
  sequence: "In order",
  together: "Together",
  "first-of": "First of",
  if: "If",
  "for-each": "For each",
};

export function BlockPanel({
  studio,
  at,
}: {
  readonly studio: Studio;
  readonly at: string;
}) {
  const state = useReadable(studio.document);
  const found = readOrchestrations(state, studio.rounds[0]?.session).blocks.get(
    at,
  );
  if (!found) return <Gone what="action" />;
  const { detail } = found.block;
  return (
    <>
      <Heading
        icon={blockIcons[detail.kind]}
        title={names[detail.kind]}
        badge="Action"
        subtitle={`In “${found.orchestration.title}”.`}
      />
      <Sheet>
        <Detail studio={studio} detail={detail} />
      </Sheet>
    </>
  );
}

/** A name that the data gives, such as a field or an event. */
function Name({
  label,
  children,
}: {
  readonly label: string;
  readonly children: string;
}) {
  return (
    <PropertyRow label={label} role="group" aria-label={label}>
      <span
        className="ui-reference-button studio-inspector-unset"
        title={children}
      >
        <span>
          <code>{children}</code>
        </span>
      </span>
    </PropertyRow>
  );
}

/** A value that can only be read, in the look of the field that would edit it. */
function Value({
  label,
  unit,
  full,
  code = false,
  children,
}: {
  readonly label: string;
  readonly unit?: string;
  /** What the value says in full, when that is more. */
  readonly full?: string;
  /** It is written as the data has it, and not in words. */
  readonly code?: boolean;
  readonly children: string;
}) {
  const id = useId();
  return (
    <PropertyRow label={label} htmlFor={id} {...(unit && { unit })}>
      <Field
        id={id}
        {...(code && { className: "studio-inspector-code" })}
        value={children}
        title={full ?? children}
        readOnly
      />
    </PropertyRow>
  );
}

function Target({
  studio,
  target,
}: {
  readonly studio: Studio;
  readonly target: TargetView;
}) {
  const system = { kind: "system", name: target.name } as const;
  if (target.kind === "system" && studio.selection.canOpen(system)) {
    return (
      <PropertyRow label="Target" role="group" aria-label="Target">
        <ReferenceButton
          icon="system"
          title={`System · ${target.name}`}
          onClick={() => studio.selection.open(system)}
        >
          <code>{target.name}</code>
        </ReferenceButton>
      </PropertyRow>
    );
  }
  const missing = target.kind === "missing";
  const about =
    target.kind === "system" ? "System" : missing ? "Not found" : target.title;
  return (
    <PropertyRow label="Target" role="group" aria-label="Target">
      <span
        className="ui-reference-button studio-inspector-unset"
        data-missing={missing || undefined}
        title={`${about} · ${target.name}`}
      >
        <Icon name={target.kind === "missing" ? "warn" : target.kind} />
        <span>
          <code>{target.name}</code>
        </span>
      </span>
    </PropertyRow>
  );
}

function Detail({
  studio,
  detail,
}: {
  readonly studio: Studio;
  readonly detail: BlockDetail;
}) {
  switch (detail.kind) {
    case "call":
      return (
        <>
          <Target studio={studio} target={detail.target} />
          <Value label="Trigger">{detail.signature}</Value>
          <Value label="With" full={detail.named} code>
            {detail.args}
          </Value>
          {!detail.missing && (
            <Value label="Then">
              {detail.wait ? `Wait for ${detail.finishes}` : "Continue"}
            </Value>
          )}
          {detail.into !== undefined && (
            <Name label="Keep in">{detail.into}</Name>
          )}
          <Note className="studio-inspector-block-note">
            {detail.missing === "target" ? (
              <>
                There is no <code>{detail.target.name}</code> here to call.
              </>
            ) : detail.missing === "trigger" ? (
              <>
                <code>{detail.target.name}</code> has no trigger of that name.
              </>
            ) : (
              <>
                The trigger says <code>{detail.finishes}</code> means it
                finished, so this step can wait for it or carry on.
              </>
            )}
          </Note>
        </>
      );
    case "wait-for-event":
      return (
        <>
          <Name label="Event">{detail.event}</Name>
          {detail.into !== undefined && (
            <Name label="Keep in">{detail.into}</Name>
          )}
        </>
      );
    case "wait-for-time":
      return (
        <Value label="Time" unit="ms">
          {String(detail.ms)}
        </Value>
      );
    case "set":
      return (
        <>
          <Name label="Value">{detail.field}</Name>
          <Value label="To" code>
            {detail.to}
          </Value>
          <Note className="studio-inspector-block-note">
            Only actions and the engine write to the model. Modules read it.
          </Note>
        </>
      );
    case "run": {
      const target =
        detail.at === undefined
          ? undefined
          : ({ kind: "orchestration", at: detail.at } as const);
      return (
        <>
          <PropertyRow label="Runs" role="group" aria-label="Runs">
            {target && studio.selection.canOpen(target) ? (
              <OrchestrationButton
                className="studio-inspector-run"
                title={detail.title}
                onClick={() => studio.selection.open(target)}
              >
                {detail.title}
              </OrchestrationButton>
            ) : (
              <code title={detail.title}>{detail.title}</code>
            )}
          </PropertyRow>
          {!target && (
            <Note className="studio-inspector-block-note">
              There is no orchestration of that name here to run.
            </Note>
          )}
        </>
      );
    }
    case "if":
      return (
        <>
          <Value label="Condition" code>
            {detail.condition}
          </Value>
          <Note className="studio-inspector-block-note">
            A condition reads the model and what started the orchestration,
            nothing else.
          </Note>
        </>
      );
    case "for-each":
      return (
        <>
          <Name label="Each">{detail.item}</Name>
          <Name label="In">{detail.list}</Name>
        </>
      );
    case "sequence":
      return (
        <Note>
          Runs its {countOf(detail.count, "action")} one after another.
        </Note>
      );
    case "together":
      return (
        <Note>
          Runs {countOf(detail.count, "branch")} at once and goes on when all
          have finished.
        </Note>
      );
    case "first-of":
      return (
        <Note>
          Runs {countOf(detail.count, "branch")} at once. The first to finish
          wins; the others are cancelled and their modules snap to the model.
        </Note>
      );
  }
}
