import type {
  AssetManifest,
  Assets,
} from "mechanaria-engine-core/systems/frontend/assets";
import {
  createAudio,
  decodeSound,
  type DecodedSound,
} from "mechanaria-engine-frontend/systems/audio";
import type { PageStage } from "mechanaria-engine-frontend/systems/stage";
import { own, type Game } from "mechanaria-studio-editing/core";
import type { SoundFiles } from "mechanaria-studio-editing/sounds";

/** One set of decoded files and two outputs, owned by the preview page. */
export function previewSound(
  page: Document,
  manifest: AssetManifest["sounds"],
  load: () => Promise<Assets>,
) {
  const sounds = new Map<string, DecodedSound>();
  const decoding = new Map<string, Promise<void>>();
  const report = (failure: unknown) => console.error(failure);
  let stopped = false;
  let latest: Game["sounds"] | undefined;
  let active: (() => void) | undefined;
  let output:
    { context: AudioContext; round: GainNode; bank: GainNode } | undefined;

  const visibility = new AbortController();
  const follow = () => {
    const { context } = output ?? {};
    if (!context) return;
    if (page.visibilityState !== "visible") {
      void context.suspend().catch(report);
    } else if (context.state !== "running") {
      void context.resume().catch(report);
    }
  };
  const unlock = () => {
    if (stopped) return;
    try {
      if (!output) {
        if (!page.defaultView?.navigator.userActivation.isActive) return;
        const context = new AudioContext();
        const round = new GainNode(context, { gain: active ? 1 : 0 });
        const bank = new GainNode(context);
        output = { context, round, bank };
        round.connect(context.destination);
        bank.connect(context.destination);
        page.addEventListener("visibilitychange", follow, {
          signal: visibility.signal,
        });
        active?.();
      }
      follow();
    } catch (failure) {
      report(failure);
    }
  };

  const decode = (id: string, files: Assets) => {
    if (stopped) return Promise.resolve();
    let pending = decoding.get(id);
    if (!pending) {
      pending = decodeSound(id, files, report).then((sound) => {
        if (sound && !stopped) sounds.set(id, sound);
      });
      decoding.set(id, pending);
    }
    return pending;
  };

  let state: ReturnType<SoundFiles["read"]> = {};
  const listeners = new Set<() => void>();
  const playing = (id?: string) => {
    if (id === state.playing) return;
    state = id === undefined ? {} : { playing: id };
    for (const listener of listeners) listener();
  };
  let request = 0;
  /** The sound that the bank was last asked for, while it loads or plays. */
  let asked: string | undefined;
  let end: (() => void) | undefined;
  const stopBank = () => {
    request += 1;
    asked = undefined;
    end?.();
    end = undefined;
    playing();
  };
  const playBank = async (id: string) => {
    unlock();
    stopBank();
    if (!output) return;
    asked = id;
    const wanted = request;
    const { context, bank } = output;
    const sound = latest && Object.hasOwn(latest, id) ? latest[id] : undefined;
    try {
      await decode(id, await load());
      // The bank plays a sound's first file.
      const buffer = sounds.get(id)?.[0]?.[0];
      if (!buffer || wanted !== request) return;
      const source = new AudioBufferSourceNode(context, {
        buffer,
        loop: sound?.loops ?? false,
      });
      bank.gain.value = sound?.volume ?? 1;
      const finish = () => {
        source.removeEventListener("ended", finish);
        source.disconnect();
        end = undefined;
        asked = undefined;
        playing();
      };
      source.addEventListener("ended", finish);
      source.connect(bank);
      end = () => {
        source.stop();
        finish();
      };
      source.start();
      playing(id);
    } catch (failure) {
      report(failure);
    }
  };
  const bank: SoundFiles = {
    read: () => state,
    subscribe(listener) {
      if (stopped) return () => {};
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    seconds: (id) =>
      Object.hasOwn(manifest, id) ? manifest[id]?.seconds : undefined,
    play: (id) => void playBank(id),
    stop: stopBank,
  };

  return {
    bank,
    unlock,
    show: (game: Game) => {
      latest = game.sounds;
      // A sound that the game lost has no row left to stop it from. Its file is the
      // manifest's, which stays for as long as this preview.
      if (asked !== undefined && own(latest, asked) === undefined) stopBank();
    },
    build: async (game: Game, stage: PageStage, assets: Assets) => {
      const { sounds: gameSounds, scenes } = game;
      await Promise.all(
        Object.keys(gameSounds).map((id) => decode(id, assets)),
      );
      let scenesOnStage: ((show: boolean) => void) | undefined;
      // A context created midway through a round needs the current scene's audio.
      const startScenes = () => {
        scenesOnStage?.(false);
        scenesOnStage?.(true);
      };
      const audio = await createAudio({
        page,
        assets,
        bank: gameSounds,
        scenes,
        report,
        stage: {
          followScenes(listener) {
            let onStage: readonly string[] = [];
            scenesOnStage = (show) => listener(show ? onStage : []);
            return stage.followScenes((ids) => {
              onStage = ids;
              if (active === startScenes) listener(ids);
            });
          },
        },
        output: {
          sounds,
          node: () => (active === startScenes ? output?.round : undefined),
        },
      });
      return {
        ...audio,
        startRound() {
          audio.cut();
          active = startScenes;
          if (output) output.round.gain.value = 1;
          startScenes();
        },
        finishRound() {
          if (active !== startScenes) return;
          active = undefined;
          audio.cut("sustained");
        },
        cutRound() {
          if (active === startScenes) active = undefined;
          audio.cut();
          scenesOnStage?.(false);
          if (!active && output) output.round.gain.value = 0;
        },
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      visibility.abort();
      stopBank();
      listeners.clear();
      sounds.clear();
      decoding.clear();
      if (!output) return;
      output.round.disconnect();
      output.bank.disconnect();
      void output.context.close().catch(report);
      output = undefined;
    },
  };
}
