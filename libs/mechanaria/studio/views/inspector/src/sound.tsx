import { soundUses, type SoundUse } from "mechanaria-studio-editing/sound-uses";
import { own } from "mechanaria-studio-editing/core";
import {
  lengthOf,
  soundKinds,
  useName,
  userKinds,
} from "mechanaria-studio-editing/sound-words";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon, type IconName } from "mechanaria-studio-parts/icon";
import {
  CheckRow,
  Note,
  PropertyRow,
  ReferenceButton,
  SceneDot,
  Section,
} from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { Heading } from "./panel.tsx";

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
  const sound = own(game.sounds, id);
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
    soundKinds[sound.kind],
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
          <CheckRow status="skipped" title="Placeholder" hideMark>
            Copied from a module's template and not replaced yet.
          </CheckRow>
        )}
        {seconds === undefined && (
          <CheckRow status="warning" title="No file" hideMark>
            The game's asset manifest has no file for it, so it cannot be
            played.
          </CheckRow>
        )}
        <PropertyRow label="Volume">
          {Math.round(sound.volume * 100)}%
        </PropertyRow>
      </Section>
      <Section title="Used by">
        {uses.map((use) => (
          // What the use is, so that one that goes leaves the others their focus.
          <Use
            key={JSON.stringify([use.by, use.title, use.part, use.target])}
            studio={studio}
            use={use}
          />
        ))}
        {!uses.length && (
          <CheckRow status="warning" title="Not used" hideMark>
            No module, orchestration or scene plays it.
          </CheckRow>
        )}
      </Section>
    </>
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
          onClick={() => studio.selection.open(use.target)}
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
