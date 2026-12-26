import { IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { soundUses, type SoundUse } from "mechanaria-studio-editing/sound-uses";
import {
  lengthOf,
  useName,
  userKinds,
} from "mechanaria-studio-editing/sound-words";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon, type IconName } from "mechanaria-studio-parts/icon";
import { Note } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useRef } from "react";

const kinds = {
  music: "Music",
  ambience: "Ambience",
  effect: "Effect",
} as const;

const users: Readonly<
  Record<SoundUse["by"], { readonly icon: IconName; readonly about: string }>
> = {
  module: { icon: "module", about: "A module references it" },
  orchestration: { icon: "orch", about: "An orchestration names it" },
  scene: { icon: "scene", about: "A scene plays it while on stage" },
  field: { icon: "setv", about: "A model field starts with it" },
};

export function opensSoundBank(target: Target): boolean {
  return target.kind === "sound";
}

/** The tab's name with how many sounds there are. */
export function SoundBankLabel({ studio }: { readonly studio: Studio }) {
  const count = Object.keys(useReadable(studio.document).game.sounds).length;
  return (
    <>
      Sound bank
      <span className="ui-sr-only">
        , {count} {count === 1 ? "sound" : "sounds"}
      </span>
      <Chip aria-hidden="true">{count}</Chip>
    </>
  );
}

export function SoundBank({ studio }: { readonly studio: Studio }) {
  const { game, reading } = useReadable(studio.document);
  const { playing } = useReadable(studio.sounds);
  const { selected } = useReadable(studio.selection);
  const chosen = useRef<HTMLButtonElement>(null);

  // A sound that was opened from elsewhere may be far down the list. Each selection is a
  // new object, so choosing the same one again brings it back.
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selected]);

  const uses = soundUses(game, reading);
  const sounds = Object.entries(game.sounds);
  if (!sounds.length) {
    return <Note className="sound-bank-empty">The bank has no sounds.</Note>;
  }
  return (
    <table className="sound-bank" aria-label="Sounds">
      <thead>
        <tr>
          <th scope="col">Sound</th>
          <th scope="col">Kind</th>
          <th scope="col">Length</th>
          <th scope="col">Used by</th>
          <th scope="col">Listen</th>
        </tr>
      </thead>
      <tbody>
        {sounds.map(([id, sound]) => {
          const isSelected = selected.kind === "sound" && selected.sound === id;
          const seconds = studio.sounds.seconds(id);
          const isPlaying = playing === id;
          const action = `${isPlaying ? "Stop" : "Play"} ${sound.title}`;
          const found = uses.get(id) ?? [];
          return (
            <tr
              key={id}
              data-selected={isSelected}
              onClick={() =>
                studio.selection.select({ kind: "sound", sound: id })
              }
            >
              <td>
                <span className="sound-bank-sound">
                  <button
                    type="button"
                    className="sound-bank-name"
                    title={sound.title}
                    aria-current={isSelected ? "true" : undefined}
                    ref={isSelected ? chosen : undefined}
                  >
                    <Icon name="sound" />
                    <span>{sound.title}</span>
                  </button>
                  {sound.placeholder && (
                    <Chip variant="outline">placeholder</Chip>
                  )}
                </span>
              </td>
              <td>
                {kinds[sound.kind]}
                {sound.loops && ", loops"}
              </td>
              <td className="sound-bank-length">
                {seconds !== undefined && lengthOf(seconds)}
              </td>
              <td className="sound-bank-used">
                {found.length ? (
                  <ul className="sound-bank-uses">
                    {found.map((use, index) => (
                      <li key={index}>
                        <Chip
                          className={
                            use.by === "scene" ? "sound-bank-scene" : undefined
                          }
                          title={`${useName(use)} · ${users[use.by].about}`}
                        >
                          <Icon name={users[use.by].icon} />
                          <span className="ui-sr-only">
                            {userKinds[use.by]}:{" "}
                          </span>
                          <span className="sound-bank-use">{useName(use)}</span>
                        </Chip>
                        {index < found.length - 1 && (
                          <span className="ui-sr-only">, </span>
                        )}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <Chip variant="attention">
                    <Icon name="warn" />
                    Not used
                  </Chip>
                )}
              </td>
              <td>
                {seconds === undefined ? (
                  <span
                    className="sound-bank-missing"
                    title="The game's asset manifest has no file for this sound, so it cannot be played."
                  >
                    No file
                    <span className="ui-sr-only">, so it cannot be played</span>
                  </span>
                ) : (
                  <span className="sound-bank-listen">
                    <IconButton
                      type="button"
                      size="small"
                      label={action}
                      title={action}
                      onClick={(event) => {
                        // Listening does not select the row. It has to start here, inside
                        // the press, or a phone refuses it.
                        event.stopPropagation();
                        if (isPlaying) studio.sounds.stop();
                        else studio.sounds.play(id);
                      }}
                    >
                      <Icon name={isPlaying ? "stop" : "play"} />
                    </IconButton>
                    <span className="sound-bank-wave" aria-hidden="true" />
                  </span>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
