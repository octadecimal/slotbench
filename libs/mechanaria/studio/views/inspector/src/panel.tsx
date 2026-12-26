import { Chip } from "@slotbench/ui/chip";
import type { Face, Game } from "mechanaria-studio-editing/core";
import { Icon, type IconName } from "mechanaria-studio-parts/icon";
import { FaceRow, Note } from "mechanaria-studio-parts/inspector";
import type { ReactNode } from "react";

export function Heading({
  title,
  subtitle,
  icon,
  badge,
  scene,
  mark,
  monospace,
  badgeClass,
}: {
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly icon?: IconName;
  readonly badge?: ReactNode;
  readonly scene?: boolean;
  /** Stands where the icon would. */
  readonly mark?: ReactNode;
  readonly monospace?: boolean;
  readonly badgeClass?: string;
}) {
  return (
    <header className="studio-inspector-heading" data-scene={scene}>
      <div>
        {icon ? <Icon name={icon} /> : mark}
        <h2 data-monospace={monospace}>{title}</h2>
        {badge && (
          <Chip className={scene ? "studio-inspector-scene" : badgeClass}>
            {badge}
          </Chip>
        )}
      </div>
      {subtitle && <p>{subtitle}</p>}
    </header>
  );
}

export function countOf(count: number, word: string): string {
  const ending = word.endsWith("ch") ? "es" : "s";
  return `${count} ${word}${count === 1 ? "" : ending}`;
}

/** The revisions that the linked scenes are at. Nothing where no scene is linked. */
export function revisionsOf(scenes: Game["scenes"]): string | undefined {
  const revisions = [
    ...new Set(Object.values(scenes).map(({ revision }) => revision)),
  ];
  if (revisions.length === 0) return undefined;
  return revisions.length === 1
    ? `rev ${revisions[0] ?? ""}`
    : countOf(revisions.length, "revision");
}

export function FaceRows({
  face,
  nothing = "Nothing to call. It only reads the model.",
}: {
  readonly face: Pick<Face, "triggers" | "events" | "reads" | "children">;
  /** What to say when it offers nothing. */
  readonly nothing?: string;
}) {
  const triggers = Object.entries(face.triggers);
  const events = Object.entries(face.events);
  const reads = Object.entries(face.reads);
  const children = Object.keys(face.children);
  const args = (parameters: Record<string, unknown>) =>
    `(${Object.keys(parameters).join(", ")})`;
  return (
    <>
      {triggers.map(([name, trigger]) => (
        <FaceRow
          key={`trigger ${name}`}
          kind="trigger"
          name={name + args(trigger.with)}
        >
          finishes with {trigger.finishes}
        </FaceRow>
      ))}
      {events.map(([name, event]) => (
        <FaceRow
          key={`event ${name}`}
          kind="event"
          name={name + (Object.keys(event.with).length ? args(event.with) : "")}
        >
          event
        </FaceRow>
      ))}
      {reads.map(([name, read]) => (
        <FaceRow key={`read ${name}`} kind="read" name={name + args(read.with)}>
          read
        </FaceRow>
      ))}
      {children.map((name) => (
        <FaceRow key={`module ${name}`} kind="module" name={name}>
          whole module
        </FaceRow>
      ))}
      {!triggers.length &&
        !events.length &&
        !reads.length &&
        !children.length && <Note>{nothing}</Note>}
    </>
  );
}
