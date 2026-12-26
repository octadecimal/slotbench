import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import { Section } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { FaceRows, Heading } from "./panel.tsx";

export function SystemPanel({
  studio,
  name,
}: {
  readonly studio: Studio;
  readonly name: string;
}) {
  const { reading } = useReadable(studio.document);
  const system = reading.systems.find((system) => system.name === name);
  if (!system) return <Heading title={name} />;
  return (
    <>
      <Heading
        icon="system"
        title={system.name}
        monospace
        badge={
          <>
            <Icon name="lock" />
            System
          </>
        }
        subtitle={`${system.about} Provided by the engine, one of each, always there. An orchestration calls it the same way it calls a module.`}
      />
      <Section title="What it offers">
        <FaceRows
          face={{ ...system, children: {} }}
          nothing="Nothing to call."
        />
      </Section>
    </>
  );
}
