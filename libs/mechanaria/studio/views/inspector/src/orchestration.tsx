import { readOrchestrations } from "mechanaria-studio-editing/orchestrations";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Note } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import type { ReactNode } from "react";
import { countOf, Heading } from "./panel.tsx";

export function OrchestrationPanel({
  studio,
  at,
}: {
  readonly studio: Studio;
  readonly at: string;
}) {
  const state = useReadable(studio.document);
  const orchestration = readOrchestrations(
    state,
    studio.rounds[0]?.session,
  ).byAt.get(at);
  if (!orchestration) {
    return <Gone what="orchestration" />;
  }
  const { title, start, mode, group, count } = orchestration;
  const where = [
    mode !== undefined ? ` in ${mode}` : "",
    group !== undefined ? `, inside ${group}` : "",
  ].join("");
  return (
    <>
      <Heading
        icon="orch"
        title={title}
        badge="Orchestration"
        subtitle={
          <>
            {start ? (
              <>
                Runs on <code>{start.on}</code>
                {where}.
              </>
            ) : (
              <>Runs when another orchestration runs it{where}.</>
            )}{" "}
            {countOf(count, "action")}.
          </>
        }
      />
      <Sheet>
        <Note>
          {count
            ? "Select an action in the dock to see it here."
            : "No actions. The event is answered and nothing happens."}
        </Note>
      </Sheet>
    </>
  );
}

/** A panel's part that needs no heading of its own. */
export function Sheet({ children }: { readonly children: ReactNode }) {
  return <div className="ui-editor-section">{children}</div>;
}

export function Gone({ what }: { readonly what: "orchestration" | "action" }) {
  return (
    <>
      <Heading icon="orch" title={`This ${what} is gone`} />
      <Sheet>
        <Note>The game no longer has the {what} that was selected.</Note>
      </Sheet>
    </>
  );
}
