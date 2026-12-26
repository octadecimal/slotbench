import { IconButton } from "@slotbench/ui/button";
import { Chip } from "@slotbench/ui/chip";
import { soundUses, type SoundUse } from "mechanaria-studio-editing/sound-uses";
import {
  lengthOf,
  soundKinds,
  useName,
  userKinds,
} from "mechanaria-studio-editing/sound-words";
import type { Target } from "mechanaria-studio-editing/selection";
import type { Studio } from "mechanaria-studio-editing/studio";
import { Icon, type IconName } from "mechanaria-studio-parts/icon";
import { Note } from "mechanaria-studio-parts/inspector";
import { useReadable } from "mechanaria-studio-parts/use-readable";
import { useEffect, useRef } from "react";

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
  const selection = useReadable(studio.selection);
  const { selected } = selection;
  const chosen = useRef<HTMLTableCellElement>(null);

  // A sound that was opened from elsewhere may be far down the list. The selection's state
  // is new after each press, also one that opens the same sound again.
  useEffect(() => {
    chosen.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [selection]);

  const uses = soundUses(game, reading);
  const sounds = Object.entries(game.sounds);
  if (!sounds.length) {
    return <Note className="sound-bank-empty">The bank has no sounds.</Note>;
  }
  return (
    <div className="sound-bank-frame">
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
            const isSelected =
              selected.kind === "sound" && selected.sound === id;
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
                {/* As tall as the row, whose own scroll margins a browser ignores. */}
                <td ref={isSelected ? chosen : undefined}>
                  <span className="sound-bank-sound">
                    <button
                      type="button"
                      className="sound-bank-name"
                      title={sound.title}
                      aria-current={isSelected ? "true" : undefined}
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
                  {soundKinds[sound.kind]}
                  {sound.loops && ", loops"}
                </td>
                <td className="sound-bank-length">
                  {seconds !== undefined && lengthOf(seconds)}
                </td>
                <td className="sound-bank-used">
                  <Uses uses={found} />
                </td>
                <td>
                  {seconds === undefined ? (
                    <span
                      className="sound-bank-missing"
                      title="The game's asset manifest has no file for this sound, so it cannot be played."
                    >
                      No file
                      <span className="ui-sr-only">
                        , so it cannot be played
                      </span>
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
    </div>
  );
}

/** One use by its kind and name, as a screen reader and a tooltip need it. */
function spoken(use: SoundUse): string {
  return `${userKinds[use.by]}: ${useName(use)}`;
}

/**
 * The chips of what uses a sound. Where they would not all be readable, the style sheet
 * shows the first, and a count that names the rest.
 */
function Uses({ uses }: { readonly uses: readonly SoundUse[] }) {
  if (!uses.length) {
    return (
      <Chip variant="attention">
        <Icon name="warn" />
        Not used
      </Chip>
    );
  }
  const rest = uses.slice(1).map(spoken).join(", ");
  return (
    <div className="sound-bank-room">
      <ul className="sound-bank-uses" data-uses={Math.min(uses.length, 6)}>
        {uses.map((use, index) => (
          <li key={JSON.stringify([use.by, use.title, use.part, use.target])}>
            <Chip
              className={use.by === "scene" ? "sound-bank-scene" : undefined}
              title={`${useName(use)} · ${users[use.by].about}`}
            >
              <Icon name={users[use.by].icon} />
              <span className="ui-sr-only">{userKinds[use.by]}: </span>
              <span className="sound-bank-use">{useName(use)}</span>
            </Chip>
            {index < uses.length - 1 && <span className="ui-sr-only">, </span>}
          </li>
        ))}
        {uses.length > 1 && (
          <li className="sound-bank-more">
            <Chip title={rest}>
              <span aria-hidden="true">+{uses.length - 1}</span>
              <span className="ui-sr-only">
                and {uses.length - 1} more: {rest}
              </span>
            </Chip>
          </li>
        )}
      </ul>
    </div>
  );
}
