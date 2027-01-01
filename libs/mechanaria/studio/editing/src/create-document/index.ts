import {
  mustPass,
  type Json,
  type Problem,
  type ReferenceTarget,
} from "mechanaria-engine-core/contract";
import {
  checkGame,
  type Game,
  type World,
} from "mechanaria-engine-core/document";
import type { MathFacts } from "mechanaria-engine-core/math";
import { apply, changeOf, type Change } from "../apply/index.ts";
import { commandSchema, type Command } from "../commands/index.ts";
import type {
  DocumentState,
  Reading,
  StudioDocument,
} from "../document/index.ts";
import { newProblems } from "../new-problems/index.ts";
import { libraryTarget, read, settingAt } from "../reading/index.ts";
import type { Saved, Storage } from "../storage/index.ts";
import { createStore } from "../store/index.ts";
import type { Studio } from "../studio/index.ts";

export interface DocumentParts {
  readonly storage: Storage;
  readonly scenes: Studio["scenes"];
  readonly math: MathFacts;
  readonly world: World;
  readonly rounds: Studio["rounds"];
  /** The file as it was opened, and what `checkGame` read from it. */
  readonly file: Awaited<ReturnType<Storage["open"]>>;
  readonly game: Game;
}

interface Failure {
  readonly file: "changed-on-disk" | "failed";
  readonly message: string;
}

/** What the document holds now. */
interface Current {
  readonly json: Json;
  /** To tell whether it is what was saved, order included. */
  readonly text: string;
  readonly game: Game;
  readonly reading: Reading;
}

export function createDocument({
  storage,
  scenes,
  math,
  world,
  rounds,
  file,
  game,
}: DocumentParts): StudioDocument {
  const readingOf = (of: Game) =>
    read({ game: of, world, math, rounds, scenes: scenes.read() });
  const currentOf = (json: Json, of: Game): Current => ({
    json,
    text: JSON.stringify(json),
    game: of,
    reading: readingOf(of),
  });

  let current = currentOf(file.document, game);
  let version = file.version;
  let savedText = current.text;
  let failure: Failure | undefined;
  let saving = false;
  let running:
    { readonly reloads: boolean; readonly done: Promise<void> } | undefined;
  let followUp:
    { readonly done: Promise<void>; readonly resolve: () => void } | undefined;
  /** Each step is undone as one. Its changes are in the order they were made. */
  let undone: Change[][] = [];
  let done: Change[][] = [];
  let gesture: string | undefined;

  const stateNow = (): DocumentState => ({
    game: current.game,
    reading: current.reading,
    file: saving
      ? "saving"
      : (failure?.file ?? (current.text === savedText ? "saved" : "unsaved")),
    ...(failure && !saving && { message: failure.message }),
    ...(running?.reloads && { reloading: true as const }),
    canUndo: done.length > 0,
    canRedo: undone.length > 0,
  });
  const state = createStore(stateNow());
  const publish = () => {
    state.set(stateNow());
  };

  scenes.subscribe(() => {
    current = { ...current, reading: readingOf(current.game) };
    publish();
  });

  /**
   * What went wrong with a save or a reload. That the file changed on disk stays known
   * until it is loaded or saved.
   */
  const fail = (message: string, of: "save" | "reload") => {
    failure =
      failure?.file === "changed-on-disk"
        ? {
            file: "changed-on-disk",
            message: `The file changed on disk. ${message}`,
          }
        : { file: "failed", message };
    if (of === "save") forgetFailureOnSavedText();
  };

  const forgetFailureOnSavedText = () => {
    if (failure?.file === "failed" && current.text === savedText) {
      failure = undefined;
    }
  };

  const become = (next: Current) => {
    current = next;
    forgetFailureOnSavedText();
  };

  /** Makes changes that were made before in the other direction. */
  const revert = (step: readonly Change[]): Change[] => {
    let json = current.json;
    const opposites: Change[] = [];
    for (const change of [...step].reverse()) {
      const applied = apply(json, change);
      if (typeof applied === "string") {
        throw new Error(`A change could not be undone at ${change.at.link}.`);
      }
      json = applied.document;
      opposites.push(applied.opposite);
    }
    gesture = undefined;
    become(currentOf(json, mustPass("The document", checkGame(json))));
    return opposites;
  };

  /** The command for what differs from what the game would have without it. */
  const kept = (command: Command): Command => {
    switch (command.command) {
      case "set-setting":
      case "clear-setting": {
        // The link may write the setting by another of its names.
        const row = settingAt(current.reading.top, command.at);
        const at = row?.at ?? command.at;
        return command.command === "set-setting" &&
          command.value !== row?.standard
          ? { ...command, at }
          : { command: "clear-setting", at };
      }
      case "set-reference": {
        const usual = libraryTarget(current.game, world, command.at);
        return usual && isSameTarget(command.target, usual)
          ? { command: "clear-reference", at: command.at }
          : command;
      }
      case "clear-reference":
        return command;
    }
  };

  const run = (command: Command, of?: string): readonly Problem[] => {
    const valid = commandSchema.safeParse(command);
    if (!valid.success) {
      return valid.error.issues.map(({ path, message }) => ({
        rule: "schema",
        at: path.join("/"),
        message,
      }));
    }
    const change = changeOf(kept(command));
    const applied = apply(current.json, change);
    if (applied === "unchanged") return [];
    if (applied === "no-link") {
      return [
        {
          rule: "schema",
          at: command.at.link,
          message: "The game has no link there.",
        },
      ];
    }
    const checked = checkGame(applied.document);
    if (!checked.ok) return checked.problems;
    const next = currentOf(applied.document, checked.value);
    const brought = newProblems(current.reading.errors, next.reading.errors);
    if (brought.length > 0) return brought;

    const step = of !== undefined && of === gesture ? done.at(-1) : undefined;
    if (step) step.push(applied.opposite);
    else done.push([applied.opposite]);
    gesture = of;
    undone = [];
    become(next);
    publish();
    return [];
  };

  /** Runs what changes what is known of the file. */
  const start = (reloads: boolean, work: Promise<() => void>) => {
    const mine = {
      reloads,
      done: work.then((settle) => {
        if (running === mine) running = undefined;
        settle();
        publish();
      }),
    };
    running = mine;
    return mine.done;
  };

  const startSave = (onDone?: () => void): Promise<void> => {
    gesture = undefined;
    saving = true;
    const sent = current;
    const from = version;
    // A storage that throws at once fails like one that answers later.
    const answer = new Promise<Saved>((resolve) => {
      resolve(storage.save(sent.json, from));
    });
    const mine: { readonly reloads: boolean; readonly done: Promise<void> } = {
      reloads: false,
      done: answer
        .then(
          (result) => () => {
            if (result.saved) {
              version = result.version;
              savedText = sent.text;
              failure = undefined;
              return true;
            }
            if (result.why === "changed-on-disk") {
              const { why, message } = result;
              failure = { file: why, message };
            } else {
              fail(result.message, "save");
            }
            return false;
          },
          (error: unknown) => () => {
            fail(said(error), "save");
            return false;
          },
        )
        .then((ok) => {
          const settled = ok();
          const pending = followUp;
          followUp = undefined;
          if (running === mine) running = undefined;
          if (
            settled &&
            pending &&
            !running?.reloads &&
            current.text !== savedText
          ) {
            void startSave(pending.resolve);
          } else {
            saving = false;
            publish();
            pending?.resolve();
          }
          onDone?.();
        }),
    };
    running = mine;
    publish();
    return mine.done;
  };

  const save = (): Promise<void> => {
    if (running) {
      if (running.reloads) return running.done;
      if (!followUp) {
        let resolve = () => {};
        const done = new Promise<void>((r) => {
          resolve = r;
        });
        followUp = { done, resolve };
      }
      return followUp.done;
    }
    return startSave();
  };

  const load = async (): Promise<() => void> => {
    const keep = (message: string) => () => {
      fail(message, "reload");
    };
    let opened: Awaited<ReturnType<Storage["open"]>>;
    try {
      opened = await storage.open();
    } catch (error) {
      return keep(said(error));
    }
    const checked = checkGame(opened.document);
    if (!checked.ok) {
      return keep(checked.problems.map(({ message }) => message).join(" "));
    }
    return () => {
      current = currentOf(opened.document, checked.value);
      version = opened.version;
      savedText = current.text;
      failure = undefined;
      done = [];
      undone = [];
      gesture = undefined;
    };
  };

  return {
    read: state.read,
    subscribe: state.subscribe,
    run,
    undo() {
      const step = done.pop();
      if (!step) return;
      undone.push(revert(step));
      publish();
    },
    redo() {
      const step = undone.pop();
      if (!step) return;
      done.push(revert(step));
      publish();
    },
    save,
    reload() {
      if (running?.reloads) return running.done;
      // A save that runs goes first, so that its answer is not taken for the new file's.
      const before = running?.done ?? Promise.resolve();
      const dropped = followUp;
      followUp = undefined;
      const requested = current.game;
      const finished = start(
        true,
        before
          .then(() => {
            dropped?.resolve();
          })
          .then(load)
          .then((settle) => () => {
            if (current.game !== requested && current.text !== savedText) {
              fail(
                "The document changed while the file was loading. You can load it again.",
                "reload",
              );
            } else {
              settle();
            }
          }),
      );
      publish();
      return finished;
    },
  };
}

/** A pick has no note to give, so without one it is the same target as with one. */
function isSameTarget(asked: ReferenceTarget, usual: ReferenceTarget): boolean {
  const note = asked.note === undefined || asked.note === usual.note;
  const target =
    "sound" in asked
      ? "sound" in usual && asked.sound === usual.sound
      : "element" in usual &&
        asked.scene === usual.scene &&
        asked.element === usual.element;
  return note && target;
}

function said(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
