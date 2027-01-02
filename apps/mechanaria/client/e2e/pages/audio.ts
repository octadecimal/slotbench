// The systems of the page, where the scene plays the tick for as long as it is on stage.
import {
  createAudio,
  decodeSound,
  limiterFor,
} from "mechanaria-engine-frontend/systems/audio";
import { startSystems } from "../../src/start-systems.ts";
import { pocketLines } from "./pocket-lines.ts";

type Systems = Awaited<ReturnType<typeof startSystems>>;

declare global {
  interface Window {
    systems: Systems;
    openExternalAudio: () => Promise<{
      context: AudioContext;
      audio: Systems["audio"];
    }>;
    peakThroughLimiter: (tones: number, height: number) => Promise<number>;
    openLimitedAudio: (limited: boolean) => Promise<void>;
    openSeveralFiles: (chances: number[]) => Promise<void>;
    reel: (place: number) => void;
    broken: () => void;
    reported: string[];
    limitedAudio: Systems["audio"];
  }
}

window.systems = await startSystems(document, await pocketLines(document), {
  bank: {
    "count-up-tick": { kind: "music", loops: true, volume: 1 },
    "line-win": { kind: "effect", loops: false, volume: 1 },
  },
  plays: { "pocket-table": { plays: ["count-up-tick"] } },
});
window.openExternalAudio = async () => {
  const { assets, stage, audio: builtIn } = window.systems;
  builtIn.stop();
  const context = new AudioContext();
  await context.suspend();
  const output = new GainNode(context);
  output.connect(context.destination);
  const report = (failure: unknown) => console.error(failure);
  const sound = await decodeSound("line-win", assets.system, report);
  if (!sound) throw new Error("The test sound is missing.");
  const audio = await createAudio({
    page: document,
    assets: assets.system,
    stage,
    bank: { "line-win": { kind: "effect", loops: true, volume: 1 } },
    scenes: {},
    report,
    output: { node: () => output, sounds: new Map([["line-win", sound]]) },
  });
  return { context, audio };
};
/** Numbers of no game. */
const limiter = {
  threshold: -12,
  knee: 4,
  ratio: 20,
  attack: 0.003,
  release: 0.2,
};
/** The highest sample of so many tones at once, each this high, through the limiter. */
window.peakThroughLimiter = async (tones, height) => {
  const rate = 48_000;
  const context = new OfflineAudioContext(1, 2 * rate, rate);
  const end = limiterFor(context, limiter);
  end.connect(context.destination);
  const tone = context.createBuffer(1, rate / 5, rate);
  tone
    .getChannelData(0)
    .set(
      Array.from(
        { length: tone.length },
        (_, at) => height * Math.sin((2 * Math.PI * 440 * at) / rate),
      ),
    );
  for (let one = 0; one < tones; one += 1) {
    const source = new AudioBufferSourceNode(context, { buffer: tone });
    source.connect(end);
    // After a second, as in a page whose limiter has been running for a while.
    source.start(1);
  }
  const out = await context.startRendering();
  return out
    .getChannelData(0)
    .reduce((top, v) => Math.max(top, Math.abs(v)), 0);
};
/** Which kinds of node reach the speakers of a page's audio with a limiter. */
window.openLimitedAudio = async (limited) => {
  const { assets, stage, audio: builtIn } = window.systems;
  builtIn.stop();
  const audio = await createAudio({
    page: document,
    assets: assets.system,
    stage,
    bank: { "line-win": { kind: "effect", loops: true, volume: 1 } },
    scenes: {},
    ...(limited && { limiter }),
    report: (failure) => console.error(failure),
  });
  audio.system.sound({ sound: "line-win" }).play();
  window.limitedAudio = audio;
};
/** Silence of this length, as a sound file. */
const silence = (ms: number) => {
  const rate = 8_000;
  const size = (2 * rate * ms) / 1000;
  const bytes = new Uint8Array(44 + size);
  const view = new DataView(bytes.buffer);
  const write = (at: number, text: string) =>
    bytes.set(new TextEncoder().encode(text), at);
  write(0, "RIFF");
  view.setUint32(4, 36 + size, true);
  write(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, 2 * rate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, size, true);
  return bytes;
};
/** Audio with a stop in two variants of a file for each of three reels, and a damaged sound. */
window.openSeveralFiles = async (chances) => {
  const { stage, audio: builtIn } = window.systems;
  builtIn.stop();
  window.reported = [];
  const files = {
    stop: [
      [silence(110), silence(120), silence(130)],
      [silence(210), silence(220), silence(230)],
    ],
    broken: [[new Uint8Array([1, 2, 3, 4])]],
  };
  const audio = await createAudio({
    page: document,
    assets: {
      image: () => {
        throw new Error("This page shows no picture.");
      },
      sound: (id) => (id === "broken" ? files.broken : files.stop),
    },
    stage,
    bank: {
      stop: { kind: "effect", loops: false, volume: 1 },
      broken: { kind: "effect", loops: false, volume: 1 },
    },
    scenes: {},
    random: () => {
      const next = chances.shift();
      if (next === undefined) throw new Error("No chance was expected.");
      return next;
    },
    report: (failure) => window.reported.push(String(failure)),
  });
  const stop = audio.system.sound({ sound: "stop" });
  window.reel = (place) => stop.play(place);
  window.broken = () => audio.system.sound({ sound: "broken" }).play();
};
// What the press starts must be heard, although the audio only starts with that press.
document.querySelector("button")?.addEventListener("pointerdown", () => {
  window.systems.audio.system.sound({ sound: "line-win" }).play();
});
document.title = "Ready";
