import { Dot } from "@slotbench/ui/chip";
import type { Studio } from "mechanaria-studio-editing/studio";
import { KeyValueRow, Note, Section } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { countOf, Heading } from "./panel.tsx";

export function MathPanel({ studio }: { readonly studio: Studio }) {
  const { game, reading } = useReadable(studio.document);
  const { identity } = game.math;
  const { math } = reading;
  const modes = math.modes.join(", ");
  return (
    <>
      <Heading
        mark={<Dot className="studio-inspector-math-dot" aria-hidden="true" />}
        title="Math package"
        badge="Emotiona"
        badgeClass="studio-inspector-math-chip"
        subtitle={
          <>
            Math identity <code title={identity}>{identity.slice(0, 7)}…</code>.
            The source of truth for what happens.
          </>
        }
      />
      <Section title="Package" className="studio-inspector-untitled">
        {math.identity === identity ? (
          <>
            <KeyValueRow label="Modes" className="studio-inspector-figure">
              {modes}
            </KeyValueRow>
            <KeyValueRow label="Grid">
              {math.grid.reels} × {math.grid.rows}
            </KeyValueRow>
            <KeyValueRow label="Symbols">
              {countOf(math.symbols.length, "id")}
            </KeyValueRow>
            <KeyValueRow label="Event kinds">{math.events.length}</KeyValueRow>
            <Note className="studio-inspector-after-rows">
              The mode map and its required orchestrations are generated from
              this package.
            </Note>
          </>
        ) : (
          <Note>
            The studio holds the facts of another math package, so it shows no
            figures for this one.
          </Note>
        )}
      </Section>
    </>
  );
}
