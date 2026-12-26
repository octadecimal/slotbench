import { Dot } from "@slotbench/ui/chip";
import { own } from "mechanaria-studio-editing/core";
import type { Studio } from "mechanaria-studio-editing/studio";
import { KeyValueRow, Section } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { Heading } from "./panel.tsx";
import { countElements } from "./scene.tsx";

export function ScenesPanel({ studio }: { readonly studio: Studio }) {
  const { game } = useReadable(studio.document);
  const all = useReadable(studio.scenes);
  const linked = Object.keys(game.scenes);
  // The revisions that the game links to, as the rail says them.
  const revisions = new Set(
    Object.values(game.scenes).map(({ revision }) => revision),
  );
  const [revision] = revisions;
  const missing = linked.filter((id) => !own(all, id));
  return (
    <>
      <Heading
        mark={
          <Dot className="studio-inspector-scenes-dot" aria-hidden="true" />
        }
        title="Scenes"
        badge="Scenaria"
        scene
        subtitle={`${revisions.size === 1 ? `Working on rev ${revision}` : `Working on ${revisions.size} revisions`}. The source of truth for how the game looks. A release pins a revision.`}
      />
      <Section title="Linked scenes" className="studio-inspector-untitled">
        <KeyValueRow label="Scenes">{linked.length}</KeyValueRow>
        <KeyValueRow label="Elements" className="studio-inspector-figure">
          {missing.length
            ? `Not known, the studio does not have ${missing.join(", ")}`
            : linked.reduce(
                (sum, id) => sum + countElements(own(all, id)?.elements ?? []),
                0,
              )}
        </KeyValueRow>
      </Section>
    </>
  );
}
