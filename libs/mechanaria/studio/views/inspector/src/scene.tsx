import { Chip } from "@slotbench/ui/chip";
import { own } from "mechanaria-studio-editing/core";
import type { StudioElement } from "mechanaria-studio-editing/scenes";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon } from "mechanaria-studio-parts/icon";
import {
  KeyValueRow,
  Note,
  ReferenceButton,
  Section,
} from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useCallback, useSyncExternalStore } from "react";
import { countOf, Heading } from "./panel.tsx";

export function countElements(elements: readonly StudioElement[]): number {
  return elements.reduce(
    (sum, element) => sum + 1 + countElements(element.children),
    0,
  );
}

/** Its own reading of the preview, so that only a change of what it says draws it. */
function OnStage({
  studio,
  scene,
}: {
  readonly studio: Studio;
  readonly scene: string;
}) {
  const { preview } = studio;
  const subscribe = useCallback(
    (listener: () => void) => preview.subscribe(listener),
    [preview],
  );
  const read = () => {
    const { round, step, onStage } = preview.read();
    // As the Round tab: nothing is drawn before the preview has its round.
    if (round === undefined) return "";
    const at = onStage.indexOf(scene);
    const place =
      at < 0 ? "No" : `Yes, ${at + 1} of ${onStage.length} from the front`;
    return `${step}:${place}`;
  };
  const [step, place] = useSyncExternalStore(subscribe, read, read).split(":");
  return place === undefined ? (
    <KeyValueRow label="On stage">Not known until the preview runs</KeyValueRow>
  ) : (
    <KeyValueRow label={`On stage at step ${step}`}>{place}</KeyValueRow>
  );
}

export function ScenePanel({
  studio,
  scene,
}: {
  readonly studio: Studio;
  readonly scene: string;
}) {
  const { game } = useReadable(studio.document);
  const scenes = useReadable(studio.scenes);
  const found = own(scenes, scene);
  const plays = own(game.scenes, scene)?.plays ?? [];
  return (
    <>
      <Heading
        icon="scene"
        title={scene}
        badge="Scenaria scene"
        scene
        {...(found && {
          subtitle: `${countOf(countElements(found.elements), "element")}, one tree. Revision ${found.revision}.`,
        })}
      />
      <Section title="Stage">
        <OnStage studio={studio} scene={scene} />
        <Note>
          Orchestrations bring scenes on and off with <code>stage.bringOn</code>{" "}
          and <code>stage.takeOff</code>. Scene order is depth between scenes.
        </Note>
      </Section>
      <Section
        title="Plays while on stage"
        className="studio-inspector-ruled"
        aside={
          <Chip title="Kept in the game document, keyed by this scene, so Scenaria's file stays visual">
            game document
          </Chip>
        }
      >
        {plays.map((sound) => {
          const title = own(game.sounds, sound)?.title ?? sound;
          const target = { kind: "sound", sound } as const;
          return (
            <div className="studio-inspector-sound" key={sound}>
              {studio.selection.canOpen(target) ? (
                <ReferenceButton
                  icon="sound"
                  title={title}
                  onClick={() => studio.selection.open(target)}
                >
                  {title}
                </ReferenceButton>
              ) : (
                <>
                  <Icon name="sound" />
                  <span title={title}>{title}</span>
                </>
              )}
            </div>
          );
        })}
        {!plays.length && (
          <Note>
            Nothing. This scene is silent unless a module or an orchestration
            plays a sound.
          </Note>
        )}
        <Note className="studio-inspector-after-rows">
          These start when the scene comes on stage and stop when it leaves.
          Each sound is still defined once, in the bank.
        </Note>
      </Section>
    </>
  );
}
