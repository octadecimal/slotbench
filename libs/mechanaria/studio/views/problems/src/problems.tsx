import { Button } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { issuesOf, type Issue } from "mechanaria-studio-editing/problems";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { CheckRow, Note } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useLayoutEffect, useRef } from "react";

export function opensIssues(target: Target): boolean {
  return target.kind === "problems";
}

/** The tab's name with the count, which is red while there is an error. */
export function IssuesLabel({ studio }: { readonly studio: Studio }) {
  const issues = issuesOf(useReadable(studio.document));
  const errors = issues.filter(({ severity }) => severity === "error").length;
  return (
    <>
      Issues <Chip {...(errors && { variant: "danger" })}>{issues.length}</Chip>
      {errors > 0 && (
        <span className="ui-sr-only">
          , {errors} {errors === 1 ? "error" : "errors"}
        </span>
      )}
    </>
  );
}

export function Issues({ studio }: { readonly studio: Studio }) {
  const issues = issuesOf(useReadable(studio.document));
  const list = useRef<HTMLDivElement>(null);
  const held = useRef<Element>(null);

  // What has the focus in the list, noted before a change of the game shows.
  useEffect(
    () =>
      studio.document.subscribe(() => {
        const active = document.activeElement;
        held.current = list.current?.contains(active) ? active : null;
      }),
    [studio],
  );
  // A change can take away the row that has the focus. It then stays in the list.
  useLayoutEffect(() => {
    const was = held.current;
    held.current = null;
    if (was && !was.isConnected) list.current?.focus();
  }, [issues]);

  return (
    <div ref={list} tabIndex={-1} className="studio-problems">
      {issues.length === 0 ? (
        <Note>Nothing to fix.</Note>
      ) : (
        <ul>
          {issues.map((issue) => (
            <li key={issue.id}>
              <Row studio={studio} issue={issue} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({
  studio,
  issue: { severity, title, text, places },
}: {
  readonly studio: Studio;
  readonly issue: Issue;
}) {
  const place = places.find(({ target }) => studio.selection.canOpen(target));
  return (
    <CheckRow
      status={severity}
      title={title}
      {...(place && {
        actions: (
          <Button
            size="small"
            variant="secondary"
            type="button"
            aria-label={`${place.show}: ${title}`}
            onClick={() => studio.selection.open(place.target)}
          >
            {place.show}
          </Button>
        ),
      })}
    >
      {text}
    </CheckRow>
  );
}
