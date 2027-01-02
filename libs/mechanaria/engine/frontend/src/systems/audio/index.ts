import type { RunningSystem } from "mechanaria-engine-core/contract";
import type { Game } from "mechanaria-engine-core/document";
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
  /**
   * Holds loud sounds down, after the volume of each kind and last before the speakers.
   * It is the browser's compressor: below the threshold it scales every quiet sound by
   * the same constant factor and compresses nothing.
   */
  readonly limiter?: Game["limiter"];
  /** Chance for the variants and their variation, from 0 up to 1. A test sets it. */
  readonly random?: () => number;
  /** Hears of a sound that cannot be played. The game goes on without it. */
  readonly report: (failure: unknown) => void;
  /** A caller-owned output. Returning no node drops this sound. */
  readonly output?: {
    readonly node: () => AudioNode | undefined;
    readonly sounds: ReadonlyMap<string, DecodedSound>;
  };
}

/** A sound's decoded files, variant by variant. */
export type DecodedSound = readonly (readonly AudioBuffer[])[];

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
  limiter,
  random,
  report,
  output,
}: AudioOptions): Promise<PageAudio> {
  // Before the first press, so that a sound which is damaged is known at the start.
  const sounds =
    output?.sounds ?? (await decodeAll(Object.keys(bank), assets, report));
  let context: AudioContext | undefined;
  /** Opens the speakers, if this is a moment at which the browser lets them be opened. */
  let unlock: (() => void) | undefined;
  const voices = new Map<() => void, boolean>();
  let levels: AudioLevels = { effect: 1, ambience: 1, music: 1 };
  /** One node for each kind of sound, once there are speakers. */
  const mixes = new Map<keyof AudioLevels, GainNode>();
  /** Where every kind goes: the limiter, or the speakers. */
  let end: AudioNode | undefined;
  const endOf = (speakers: AudioContext) => {
    if (end) return end;
    if (!limiter) return (end = speakers.destination);
    end = limiterFor(speakers, limiter);
    end.connect(speakers.destination);
    return end;
  };
  const mixOf = (kind: keyof AudioLevels) => {
    if (!context) return undefined;
    let mix = mixes.get(kind);
    if (!mix) {
      mix = new GainNode(context, { gain: levels[kind] });
      mix.connect(endOf(context));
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
    ...(random && { random }),
    variants: (id) => sounds.get(id)?.length ?? 1,
    // Whoever hears a press before the audio does may ask for its sound at once.
    wanted: () => unlock?.(),
    play(id, take, ended) {
      const places = sounds.get(id)?.[take.variant];
      // A variant with one file is that file at every place.
      const sound = places?.[places.length === 1 ? 0 : take.place];
      if (places && !sound) {
        throw new Error(`"${id}" has no file for place ${take.place}.`);
      }
      const kind = bank[id]?.kind;
      const node = output ? output.node() : kind && mixOf(kind);
      if (!node || !sound) return undefined;
      const voice = playIn(node, sound, take, () => {
        voices.delete(voice.cut);
        ended();
      });
      voices.set(voice.cut, take.loops || bank[id]?.kind === "music");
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
    if (context || !navigator.userActivation.isActive) return;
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
  unlock = press;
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
      unlock = undefined;
      cut();
      stop();
      context?.close().catch(report);
      context = undefined;
    },
  };
}

/** The limiter of a game, as the browser's compressor. */
export const limiterFor = (
  context: BaseAudioContext,
  settings: NonNullable<Game["limiter"]>,
) => new DynamicsCompressorNode(context, settings);

async function decodeAll(
  ids: readonly string[],
  assets: Assets,
  report: (failure: unknown) => void,
) {
  const sounds = new Map<string, DecodedSound>();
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
): Promise<DecodedSound | undefined> {
  try {
    const decode = (bytes: Uint8Array<ArrayBuffer>) =>
      new OfflineAudioContext(1, 1, 44_100).decodeAudioData(
        bytes.slice().buffer,
      );
    return await Promise.all(
      assets.sound(id).map((places) => Promise.all(places.map(decode))),
    );
  } catch (cause) {
    report(new Error(`The sound "${id}" cannot be played.`, { cause }));
    return undefined;
  }
}

const playIn = (
  output: AudioNode,
  sound: AudioBuffer,
  { loops, volume, rate }: Parameters<AudioParts["play"]>[1],
  ended: () => void,
) => {
  const { context } = output;
  const source = new AudioBufferSourceNode(context, {
    buffer: sound,
    loop: loops,
    playbackRate: rate,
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
