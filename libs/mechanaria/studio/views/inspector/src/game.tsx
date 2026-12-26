import { Button } from "@slotbench/ui/button";
import { Dot } from "@slotbench/ui/chip";
import { checksOf, list, nodesIn } from "mechanaria-studio-editing/problems";
import type { Studio } from "mechanaria-studio-editing/studio";
import {
  CheckRow,
  KeyValueRow,
  Section,
  Subheading,
} from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { countOf, Heading } from "./panel.tsx";

/** What shows when nothing is selected: the game, its links and its checks. */
export function GamePanel({ studio }: { readonly studio: Studio }) {
  const { game, reading } = useReadable(studio.document);
  const nodes = [...nodesIn(reading.top).values()];
  const modules = nodes.filter(({ kind }) => kind === "module").length;
  const groups = nodes.filter(({ kind }) => kind === "group").length;
  const orchestrations = nodes.reduce(
    (sum, node) => sum + node.orchestrations.length,
    0,
  );
  const revisions = [
    ...new Set(Object.values(game.scenes).map(({ revision }) => revision)),
  ];
  const checks = checksOf(game, reading);
  const { unset, lost } = checks.references;
  const issues = { kind: "problems" } as const;
  return (
    <>
      <Heading
        icon="group"
        title={game.title}
        subtitle="Nothing is selected, so this is the game. Select a module, a scene element or a sound to edit it."
      />
      <Section title="Game document">
        <KeyValueRow label="Modules">
          {modules}
          {groups > 0 && ` in ${countOf(groups, "group")}`}
        </KeyValueRow>
        <KeyValueRow label="Orchestrations">{orchestrations}</KeyValueRow>
        <KeyValueRow label="Sound bank">
          {countOf(Object.keys(game.sounds).length, "sound")}
        </KeyValueRow>
        <Subheading>Links</Subheading>
        <KeyValueRow
          label={
            <>
              <Dot className="studio-inspector-math" />
              Math
            </>
          }
        >
          <code title={game.math.identity}>
            {game.math.identity.slice(0, 7)}
          </code>
          , pinned
        </KeyValueRow>
        <KeyValueRow
          label={
            <>
              <Dot className="studio-inspector-scenaria" />
              Scenes
            </>
          }
        >
          Scenaria{" "}
          {revisions.length === 1
            ? `rev ${revisions[0] ?? ""}`
            : countOf(revisions.length, "revision")}
        </KeyValueRow>
      </Section>
      <Section title="Checks">
        {checks.events ? (
          <CheckRow
            status={checks.events.answered < checks.events.of ? "error" : "ok"}
            title="Events answered"
            {...(checks.events.answered < checks.events.of &&
              studio.selection.canOpen(issues) && {
                actions: (
                  <Button
                    size="small"
                    variant="secondary"
                    type="button"
                    onClick={() => studio.selection.open(issues)}
                  >
                    Show the error
                  </Button>
                ),
              })}
          >
            {checks.events.answered} of {checks.events.of} recorded events have
            an orchestration.
          </CheckRow>
        ) : (
          <CheckRow status="skipped" title="Events answered">
            Not checked while a library is missing.
          </CheckRow>
        )}
        <CheckRow
          status={lost ? "error" : unset ? "warning" : "ok"}
          title="References"
        >
          {lost + unset
            ? `${[
                unset && `${unset} not set`,
                lost &&
                  `${lost} ${lost === 1 ? "points" : "point"} at something that is gone`,
              ]
                .filter(Boolean)
                .join(", ")}.`
            : "Every reference points at a scene element."}
        </CheckRow>
        <CheckRow
          status={checks.unused.length ? "warning" : "ok"}
          title="Sounds"
        >
          {checks.unused.length
            ? `${list(checks.unused)} ${checks.unused.length === 1 ? "is" : "are"} not used.`
            : "Every sound is used."}
        </CheckRow>
        <CheckRow status={checks.drawn.length ? "warning" : "ok"} title="Look">
          {checks.drawn.length
            ? `${list(checks.drawn)} ${checks.drawn.length === 1 ? "draws" : "draw"} in code. The rest comes from Scenaria.`
            : "Everything on screen comes from Scenaria."}
        </CheckRow>
      </Section>
    </>
  );
}
