import { soundUses, type SoundUse } from "mechanaria-studio-editing/sound-uses";
import {
  lengthOf,
  useName,
  userKinds,
} from "mechanaria-studio-editing/sound-words";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon, type IconName } from "mechanaria-studio-parts/icon";
import {
  CheckMark,
  Note,
  PropertyRow,
  ReferenceButton,
  SceneDot,
  Section,
} from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Heading } from "./panel.tsx";

const kinds = {
  music: "Music",
  ambience: "Ambience",
  effect: "Effect",
} as const;

const icons: Readonly<Record<SoundUse["by"], IconName>> = {
  module: "module",
  orchestration: "orch",
  scene: "scene",
  field: "setv",
};

export function SoundPanel({
  studio,
  id,
}: {
  readonly studio: Studio;
  readonly id: string;
}) {
  const { game, reading } = useReadable(studio.document);
  const used = useRef<HTMLDivElement>(null);
  const held = useRef<Element>(null);
  // What has the focus among the uses, noted before a change of the game shows.
  useEffect(
    () =>
      studio.document.subscribe(() => {
        const active = document.activeElement;
        held.current = used.current?.contains(active) ? active : null;
      }),
    [studio],
  );
  // A change can take away the use that has the focus. The inspector then keeps it.
  useLayoutEffect(() => {
    const was = held.current;
    held.current = null;
    if (was && !was.isConnected) {
      used.current?.closest<HTMLElement>(".studio-inspector-panel")?.focus();
    }
  }, [reading]);
  const sound = Object.hasOwn(game.sounds, id) ? game.sounds[id] : undefined;
  if (!sound) {
    return (
      <>
        <Heading icon="sound" title="This sound is gone" />
        <div className="ui-editor-section">
          <Note>The game no longer has the sound that was selected.</Note>
        </div>
      </>
    );
  }
  const seconds = studio.sounds.seconds(id);
  const uses = soundUses(game, reading).get(id) ?? [];
  const facts = [
    kinds[sound.kind],
    seconds !== undefined && lengthOf(seconds),
    sound.loops && "loops",
  ].filter(Boolean);
  return (
    <>
      <Heading
        icon="sound"
        title={sound.title}
        badge="Sound"
        subtitle={`${facts.join(" · ")}. Defined once, in this game's sound bank.`}
      />
      <Section title="File">
        {sound.placeholder && (
          <Fact status="skipped" title="Placeholder">
            Copied from a module's template and not replaced yet.
          </Fact>
        )}
        {seconds === undefined && (
          <Fact status="warning" title="No file">
            The game's asset manifest has no file for it, so it cannot be
            played.
          </Fact>
        )}
        <PropertyRow label="Volume">
          {Math.round(sound.volume * 100)}%
        </PropertyRow>
      </Section>
      <Section title="Used by">
        <div ref={used}>
          {uses.map((use, index) => (
            <Use key={index} studio={studio} use={use} />
          ))}
          {!uses.length && (
            <Fact status="warning" title="Not used">
              No module, orchestration or scene plays it.
            </Fact>
          )}
        </div>
      </Section>
    </>
  );
}

/** A check's row, whose mark says nothing that its title does not. */
function Fact({
  status,
  title,
  children,
}: {
  readonly status: "skipped" | "warning";
  readonly title: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="ui-check-row">
      <CheckMark status={status} aria-hidden="true" />
      <div>
        <strong>{title}</strong>
        {children}
      </div>
    </div>
  );
}

function Use({
  studio,
  use,
}: {
  readonly studio: Studio;
  readonly use: SoundUse;
}) {
  const name = useName(use);
  const mark =
    use.by === "scene" ? <SceneDot /> : <Icon name={icons[use.by]} />;
  return (
    <div className="studio-inspector-use">
      {studio.selection.canOpen(use.target) ? (
        <ReferenceButton
          icon={icons[use.by]}
          source={use.by === "scene" ? "scene" : undefined}
          title={name}
          aria-description={userKinds[use.by]}
          onClick={(event) => {
            // The button goes with this panel, so the inspector keeps the focus.
            event.currentTarget
              .closest<HTMLElement>(".studio-inspector-panel")
              ?.focus();
            studio.selection.open(use.target);
          }}
        >
          {name}
        </ReferenceButton>
      ) : (
        <>
          {mark}
          <span title={name}>
            <span className="ui-sr-only">{userKinds[use.by]}: </span>
            {name}
          </span>
        </>
      )}
    </div>
  );
}
