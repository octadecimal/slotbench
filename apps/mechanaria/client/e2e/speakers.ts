import type { Page } from "@playwright/test";
import manifest from "mechanaria-pocket-lines/assets/manifest.json" with { type: "json" };

declare global {
  interface Window {
    /** Hears what each audio context sends to the speakers. */
    speakers: AnalyserNode[];
    /** How long each sound is that has started, in milliseconds, in their order. */
    startedSounds: number[];
    /** How many of them have played to their end, or were stopped. */
    endedSounds: number;
  }
}

/** Listens at the speakers. Call it before the page is opened. */
export async function listenToSpeakers(page: Page) {
  await page.addInitScript(() => {
    window.speakers = [];
    window.startedSounds = [];
    window.endedSounds = 0;
    const heard = new WeakMap<BaseAudioContext, AnalyserNode>();
    const connect = Reflect.get(AudioNode.prototype, "connect") as (
      ...to: unknown[]
    ) => unknown;
    Reflect.set(
      AudioNode.prototype,
      "connect",
      function (this: AudioNode, ...to: unknown[]) {
        if (to[0] instanceof AudioDestinationNode) {
          let analyser = heard.get(this.context);
          if (!analyser) {
            // Longer than a tick and the time to the next one.
            analyser = new AnalyserNode(this.context, { fftSize: 8192 });
            heard.set(this.context, analyser);
            window.speakers.push(analyser);
          }
          Reflect.apply(connect, this, [analyser]);
        }
        return Reflect.apply(connect, this, to);
      },
    );
    const start = Reflect.get(AudioBufferSourceNode.prototype, "start") as (
      ...given: unknown[]
    ) => void;
    Reflect.set(
      AudioBufferSourceNode.prototype,
      "start",
      function (this: AudioBufferSourceNode, ...given: unknown[]) {
        const { duration = 0 } = this.buffer ?? {};
        window.startedSounds.push(Math.round(duration * 1000));
        this.addEventListener("ended", () => window.endedSounds++);
        Reflect.apply(start, this, given);
      },
    );
  });
}

/** The loudest that the speakers had in the last fifth of a second, where 1 is full. */
export const loudness = (page: Page) =>
  page.evaluate(() =>
    Math.max(
      0,
      ...window.speakers.flatMap((speaker) => {
        // One that does not run would repeat the last that it had.
        if (speaker.context.state !== "running") return [];
        const wave = new Float32Array(speaker.fftSize);
        speaker.getFloatTimeDomainData(wave);
        return [...wave].map(Math.abs);
      }),
    ),
  );

export const startedSounds = (page: Page) =>
  page.evaluate(() => window.startedSounds.length);

/** How many sounds have started and not ended. One counts from its start, heard or not yet. */
export const playingSounds = (page: Page) =>
  page.evaluate(() => window.startedSounds.length - window.endedSounds);

/** The sounds that have started, by their ids. Pass the played game's manifest sounds when not Pocket Lines. */
export async function soundsInOrder(
  page: Page,
  sounds: Readonly<
    Record<string, { readonly seconds: number }>
  > = manifest.sounds,
) {
  const ids = new Map(
    Object.entries(sounds).map(([id, { seconds }]) => [
      Math.round(seconds * 1000),
      id,
    ]),
  );
  const lengths = await page.evaluate(() => window.startedSounds);
  return lengths.map((length) => ids.get(length) ?? `${length} ms`);
}
