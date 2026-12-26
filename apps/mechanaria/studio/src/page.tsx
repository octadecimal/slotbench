import { Button } from "@slotbench/ui/button";
import { ErrorState } from "@slotbench/ui/error-state";
import { Skeleton } from "@slotbench/ui/skeleton";
import type { Checked } from "mechanaria-engine-core/contract";
import { marksFor } from "mechanaria-studio-editing/marks";
import type { ElementLink } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useRef, useState } from "react";
import { open } from "./open.ts";
import { Shell } from "./shell.tsx";
import { StepChip } from "./step-chip.tsx";
import type { View } from "./view.ts";
import { views } from "./views.ts";

export function Page({
  extraViews = views,
}: { readonly extraViews?: readonly View[] } = {}) {
  const place = useRef<HTMLDivElement>(null);
  const [opening, setOpening] = useState<Checked<Studio>>();
  useEffect(() => {
    if (!place.current) return;
    const { stop, result } = open(place.current, extraViews);
    let active = true;
    let unsubscribe = () => {};
    void result.then(
      (opened) => {
        if (!active) return;
        if (opened.ok) {
          const { document, preview, rounds } = opened.value;
          const first = rounds[0];
          if (first) preview.showRound(first);
          let { game } = document.read();
          preview.show(game);
          unsubscribe = document.subscribe(() => {
            const next = document.read().game;
            if (game === next) return;
            game = next;
            preview.show(game);
          });
        }
        setOpening(opened);
      },
      (error: unknown) => {
        if (!active) return;
        stop();
        console.error(error);
        setOpening({
          ok: false,
          problems: [
            {
              rule: "schema",
              at: "",
              message: "The studio could not read the game.",
            },
          ],
        });
      },
    );
    return () => {
      active = false;
      unsubscribe();
      stop();
    };
  }, [extraViews]);

  const studio = opening?.ok ? opening.value : undefined;
  return (
    <Shell
      studio={studio}
      views={extraViews}
      tools={studio && <PreviewTools studio={studio} />}
    >
      <div className="studio-preview-fit" data-open={Boolean(studio)}>
        <div
          ref={place}
          className="studio-preview"
          aria-label="Live preview of the game at this step"
        >
          {studio && <PreviewNotice studio={studio} />}
        </div>
      </div>
      {!opening && (
        <Skeleton className="studio-opening" label="Opening the game" />
      )}
      {opening?.ok === false && (
        <div className="studio-opening ui-scroll-thin">
          <ErrorState title="The game could not be opened" />
          <ul>
            {opening.problems.map(({ at, message }, index) => (
              <li key={index}>
                <code>{at || "Game file"}</code> {message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Shell>
  );
}

function PreviewNotice({ studio }: { readonly studio: Studio }) {
  const { failure, picture } = useReadable(studio.preview);
  return (
    failure && (
      <ErrorState
        className="studio-preview-note"
        title={
          picture === "old"
            ? "The change could not be shown"
            : "The preview could not open"
        }
        description={failure}
      />
    )
  );
}

function PreviewTools({ studio }: { readonly studio: Studio }) {
  const { document, selection, preview } = studio;
  const { reading } = useReadable(document);
  const { selected, pick } = useReadable(selection);
  const [links, setLinks] = useState(true);
  const [over, setOver] = useState<ElementLink>();

  useEffect(
    () =>
      preview.onElement((did, element) => {
        if (did === "over") {
          setOver(element);
        } else if (element) {
          selection.open({ kind: "element", ...element });
        }
      }),
    [preview, selection],
  );

  useEffect(() => {
    const marks = links ? marksFor(selected, reading) : [];
    preview.mark(
      pick && over ? [...marks, { element: over, look: "over" }] : marks,
    );
  }, [preview, links, pick, over, reading, selected]);

  return (
    <>
      <StepChip studio={studio} />
      <Button
        size="small"
        variant={links ? "secondary" : "quiet"}
        aria-pressed={links}
        onClick={() => setLinks(!links)}
      >
        <Icon name="link" /> Links
      </Button>
    </>
  );
}
