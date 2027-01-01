import type { RunningSystem } from "mechanaria-engine-core/contract";
import type { Assets } from "mechanaria-engine-core/systems/frontend/assets";
import {
  runAudio,
  type Audio,
  type AudioParts,
  type SceneSounds,
  type SoundBank,
} from "mechanaria-engine-core/systems/frontend/audio";

export interface AudioOptions {
  readonly page: Document;
  /** Holds the file of every sound in the bank. One that is missing stays silent. */
  readonly assets: Assets;
  readonly bank: SoundBank;
  readonly scenes: SceneSounds;
  readonly stage: AudioParts["stage"];
  /** Hears of a sound that cannot be played. The game goes on without it. */
  readonly report: (failure: unknown) => void;
  /** A caller-owned output. Returning no node drops this sound. */
  readonly output?: {
    readonly node: () => AudioNode | undefined;
    readonly sounds: ReadonlyMap<string, AudioBuffer>;
  };
}

/** How loud each kind of sound is, from 0 to 1. */
export type AudioLevels = Readonly<Record<SoundBank[string]["kind"], number>>;

export interface PageAudio extends RunningSystem<Audio> {
  /** Turns each kind of sound up or down, also what plays now. All are 1 at first. */
  readonly level: (levels: AudioLevels) => void;
  /** Cuts voices immediately, including those fading out. */
  readonly cut: (which?: "sustained") => void;
  /** Ends every sound, and lets go of the page and the speakers, for good. */
  readonly stop: () => void;
}

/**
 * What a browser may take as the first press. A touch counts only when it ends, and
 * a mouse when it begins.
 */
const presses = ["pointerdown", "pointerup", "keydown"] as const;

/**
 * The audio of a page. It is silent until the player's first press, as browsers want it,
 * and while the page is hidden. When it rejects, it has taken nothing.
 */
export async function createAudio({
  page,
  assets,
  bank,
  scenes,
  stage,
  report,
  output,
}: AudioOptions): Promise<PageAudio> {
  // Before the first press, so that a sound which is damaged is known at the start.
  const sounds =
    output?.sounds ?? (await decodeAll(Object.keys(bank), assets, report));
  let context: AudioContext | undefined;
  const voices = new Map<() => void, boolean>();
  let levels: AudioLevels = { effect: 1, ambience: 1, music: 1 };
  /** One node for each kind of sound, once there are speakers. */
  const mixes = new Map<keyof AudioLevels, GainNode>();
  const mixOf = (kind: keyof AudioLevels) => {
    if (!context) return undefined;
    let mix = mixes.get(kind);
    if (!mix) {
      mix = new GainNode(context, { gain: levels[kind] });
      mix.connect(context.destination);
      mixes.set(kind, mix);
    }
    return mix;
  };
  const level: PageAudio["level"] = (next) => {
    levels = next;
    for (const [kind, mix] of mixes) mix.gain.value = next[kind];
  };
  const { allow, stop, contract, system, running } = runAudio({
    bank,
    scenes,
    stage,
    play(id, how, ended) {
      const sound = sounds.get(id);
      const kind = bank[id]?.kind;
      const node = output ? output.node() : kind && mixOf(kind);
      if (!node || !sound) return undefined;
      const voice = playIn(node, sound, how, () => {
        voices.delete(voice.cut);
        ended();
      });
      voices.set(voice.cut, how.loops || bank[id]?.kind === "music");
      return voice;
    },
  });
  const cut: PageAudio["cut"] = (which) => {
    for (const [end, sustained] of [...voices]) {
      if (which === undefined || sustained) end();
    }
  };

  if (output) {
    allow(true);
    return {
      contract,
      system,
      running,
      cut,
      level,
      stop() {
        cut();
        stop();
      },
    };
  }

  const listening = new AbortController();
  const waiting = new AbortController();
  const press = () => {
    if (!navigator.userActivation.isActive) return;
    waiting.abort();
    try {
      context = new AudioContext();
      follow();
    } catch (failure) {
      report(failure);
    }
  };
  /** Holds everything where it is while the page is hidden. */
  const follow = () => {
    if (!context) return;
    const isShown = page.visibilityState === "visible";
    (isShown ? context.resume() : context.suspend()).catch(report);
    allow(isShown);
  };
  for (const kind of presses) {
    // First of all, so that what this very press starts can be heard.
    page.addEventListener(kind, press, {
      capture: true,
      signal: waiting.signal,
    });
  }
  page.addEventListener("visibilitychange", follow, {
    signal: listening.signal,
  });

  return {
    contract,
    system,
    running,
    cut,
    level,
    stop() {
      waiting.abort();
      listening.abort();
      cut();
      stop();
      context?.close().catch(report);
      context = undefined;
    },
  };
}

async function decodeAll(
  ids: readonly string[],
  assets: Assets,
  report: (failure: unknown) => void,
) {
  const sounds = new Map<string, AudioBuffer>();
  await Promise.all(
    ids.map(async (id) => {
      const sound = await decodeSound(id, assets, report);
      if (sound) sounds.set(id, sound);
    }),
  );
  return sounds;
}

/** Decodes a sound without a user press or consuming the asset's bytes. */
export async function decodeSound(
  id: string,
  assets: Assets,
  report: AudioOptions["report"],
): Promise<AudioBuffer | undefined> {
  try {
    const bytes = assets.sound(id).slice();
    return await new OfflineAudioContext(1, 1, 44_100).decodeAudioData(
      bytes.buffer,
    );
  } catch (cause) {
    report(new Error(`The sound "${id}" cannot be played.`, { cause }));
    return undefined;
  }
}

const playIn = (
  output: AudioNode,
  sound: AudioBuffer,
  { loops, volume }: Parameters<AudioParts["play"]>[1],
  ended: () => void,
) => {
  const { context } = output;
  const source = new AudioBufferSourceNode(context, {
    buffer: sound,
    loop: loops,
  });
  const loudness = new GainNode(context, { gain: volume });
  source.connect(loudness).connect(output);
  const finish = () => {
    source.removeEventListener("ended", finish);
    source.disconnect();
    loudness.disconnect();
    ended();
  };
  source.addEventListener("ended", finish);
  source.start();
  return {
    cut: () => {
      source.stop();
      finish();
    },
    stop(ms: number) {
      const { currentTime: now, state } = context;
      // A page that is hidden would finish the fade when it is shown again.
      const end = now + (state === "running" ? ms / 1000 : 0);
      loudness.gain.setValueAtTime(volume, now);
      loudness.gain.linearRampToValueAtTime(0, end);
      source.stop(end);
    },
  };
};
