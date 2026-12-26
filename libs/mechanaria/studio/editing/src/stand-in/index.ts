// The studio that every view's tests use. Its document and selection are the real ones.
// Its preview, storage and sounds only record what was asked.
import type { Json } from "mechanaria-engine-core/contract";
import { audio } from "mechanaria-engine-core/systems/frontend/audio";
import type { World } from "mechanaria-engine-core/document";
import { openStudio } from "../open-studio/index.ts";
import type { Mark, Preview, PreviewState } from "../preview/index.ts";
import type { SampleRound } from "../rounds/index.ts";
import type { ElementLink, Target } from "../selection/index.ts";
import type { SoundFiles } from "../sounds/index.ts";
import type { Saved, Storage } from "../storage/index.ts";
import { createStore } from "../store/index.ts";
import type { Studio } from "../studio/index.ts";
import {
  standInGame,
  standInMath,
  standInRound,
  standInScenes,
  standInWorld,
} from "./game.ts";

export * from "./game.ts";
export * from "./groups.ts";

/** The audio system, for a test with an orchestration that plays. */
export const standInAudio = audio.descriptor;

export type PreviewCall =
  | { readonly asked: "show"; readonly game: Parameters<Preview["show"]>[0] }
  | {
      readonly asked: "showRound";
      readonly round: SampleRound;
      readonly step?: number;
    }
  | { readonly asked: "jumpTo"; readonly step: number }
  | { readonly asked: "play" | "pause" }
  | { readonly asked: "mark"; readonly marks: readonly Mark[] };

export interface RecordingPreview extends Preview {
  readonly calls: readonly PreviewCall[];
  /** Changes what it says about itself. */
  set(state: Partial<PreviewState>): void;
  /** Does what a pointer over the picture would do. */
  point(did: "over" | "press", element?: ElementLink): void;
}

export interface RecordingStorage extends Storage {
  /** What was asked to be saved, and with which version. */
  readonly saves: readonly {
    readonly document: Json;
    readonly version: string;
  }[];
  /** What the file holds. A test may change it. */
  file: Json;
  /** The answer to the next saves. Without it they are saved. */
  answer: Saved | undefined;
}

export interface RecordingSounds extends SoundFiles {
  readonly calls: readonly (
    | { readonly asked: "play"; readonly sound: string }
    | { readonly asked: "stop" }
  )[];
}

export interface StandIn {
  readonly studio: Studio;
  readonly preview: RecordingPreview;
  readonly storage: RecordingStorage;
  readonly sounds: RecordingSounds;
}

export interface StandInOptions {
  /** In place of the made-up game. */
  readonly document?: Json;
  /** In place of the made-up libraries. */
  readonly world?: World;
  /** Which targets a view shows. All of them, when left out. */
  readonly canOpen?: (target: Target) => boolean;
}

export async function openStandIn({
  document = standInGame,
  canOpen = () => true,
  world = standInWorld,
}: StandInOptions = {}): Promise<StandIn> {
  const preview = recordingPreview();
  const storage = recordingStorage(document);
  const sounds = recordingSounds();
  const opened = await openStudio({
    storage,
    preview,
    sounds,
    scenes: createStore(standInScenes),
    rounds: [standInRound],
    math: standInMath,
    world,
    canOpen,
  });
  if (!opened.ok) {
    throw new Error(opened.problems.map(({ message }) => message).join("\n"));
  }
  return { studio: opened.value, preview, storage, sounds };
}

function recordingPreview(): RecordingPreview {
  const state = createStore<PreviewState>({
    picture: "current",
    round: standInRound.id,
    lifecycle: "idle",
    playing: false,
    step: 0,
    steps: standInRound.answer.round.events.length,
    values: {},
    onStage: ["main"],
  });
  const calls: PreviewCall[] = [];
  const listeners = new Set<Parameters<Preview["onElement"]>[0]>();
  return {
    read: state.read,
    subscribe: state.subscribe,
    calls,
    set: (next) => {
      state.set({ ...state.read(), ...next });
    },
    point: (did, element) => {
      for (const listener of listeners) listener(did, element);
    },
    show: (game) => {
      calls.push({ asked: "show", game });
    },
    showRound: (round, step) => {
      calls.push({
        asked: "showRound",
        round,
        ...(step !== undefined && { step }),
      });
    },
    jumpTo: (step) => {
      calls.push({ asked: "jumpTo", step });
    },
    play: () => {
      calls.push({ asked: "play" });
    },
    pause: () => {
      calls.push({ asked: "pause" });
    },
    mark: (marks) => {
      calls.push({ asked: "mark", marks });
    },
    onElement: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

function recordingStorage(document: Json): RecordingStorage {
  const saves: { document: Json; version: string }[] = [];
  let version = 1;
  const storage: RecordingStorage = {
    saves,
    file: document,
    answer: undefined,
    open: () =>
      Promise.resolve({ document: storage.file, version: String(version) }),
    save: (next, from) => {
      saves.push({ document: next, version: from });
      if (storage.answer) return Promise.resolve(storage.answer);
      storage.file = next;
      version += 1;
      return Promise.resolve({ saved: true, version: String(version) });
    },
  };
  return storage;
}

function recordingSounds(): RecordingSounds {
  const state = createStore<{ readonly playing?: string }>({});
  const calls: RecordingSounds["calls"][number][] = [];
  return {
    read: state.read,
    subscribe: state.subscribe,
    calls,
    seconds: (sound) =>
      Object.hasOwn(standInGame.sounds, sound) ? 1 : undefined,
    play: (sound) => {
      calls.push({ asked: "play", sound });
      if (state.read().playing !== sound) state.set({ playing: sound });
    },
    stop: () => {
      calls.push({ asked: "stop" });
      if (state.read().playing !== undefined) state.set({});
    },
  };
}
export * from "./orchestrations.ts";
