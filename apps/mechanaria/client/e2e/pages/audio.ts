// The systems of the page, where the scene plays the tick for as long as it is on stage.
import {
  createAudio,
  decodeSound,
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
// What the press starts must be heard, although the audio only starts with that press.
document.querySelector("button")?.addEventListener("pointerdown", () => {
  window.systems.audio.system.sound({ sound: "line-win" }).play();
});
document.title = "Ready";
