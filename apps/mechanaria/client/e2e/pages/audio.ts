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
    openLimitedAudio: () => Promise<void>;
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
window.openLimitedAudio = async () => {
  const { assets, stage, audio: builtIn } = window.systems;
  builtIn.stop();
  const audio = await createAudio({
    page: document,
    assets: assets.system,
    stage,
    bank: { "line-win": { kind: "effect", loops: true, volume: 1 } },
    scenes: {},
    limiter,
    report: (failure) => console.error(failure),
  });
  audio.system.sound({ sound: "line-win" }).play();
  window.limitedAudio = audio;
};
// What the press starts must be heard, although the audio only starts with that press.
document.querySelector("button")?.addEventListener("pointerdown", () => {
  window.systems.audio.system.sound({ sound: "line-win" }).play();
});
document.title = "Ready";
