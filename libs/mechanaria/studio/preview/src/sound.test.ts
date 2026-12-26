// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { jsonSchema } from "mechanaria-engine-core/contract";
import { gameSchema } from "mechanaria-engine-core/document";
import { createStandInAssets } from "mechanaria-engine-core/systems/frontend/assets";
import type { Game } from "mechanaria-studio-editing/core";
import { standInGame } from "mechanaria-studio-editing/stand-in";
import { previewSound } from "./sound.ts";

/** What the browser was asked to play, and to stop again. */
const voices: Source[] = [];

class Node {
  readonly gain = { value: 1 };
  connect() {}
  disconnect() {}
}
class Source extends EventTarget {
  stopped = false;
  connect() {}
  disconnect() {}
  start() {
    voices.push(this);
  }
  stop() {
    this.stopped = true;
  }
}

beforeEach(() => {
  voices.length = 0;
  // A press is going on.
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { isActive: true },
  });
  vi.stubGlobal(
    "AudioContext",
    class {
      readonly destination = {};
      readonly state = "running";
      close() {
        return Promise.resolve();
      }
    },
  );
  vi.stubGlobal("GainNode", Node);
  vi.stubGlobal("AudioBufferSourceNode", Source);
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      decodeAudioData() {
        return Promise.resolve({});
      }
    },
  );
});
afterEach(() => void vi.unstubAllGlobals());

const game = gameSchema.parse(
  jsonSchema.parse({
    ...standInGame,
    sounds: { ping: { title: "Ping", kind: "effect", loops: true } },
  }),
);

function setUp() {
  let ready = () => {};
  const loading = new Promise<void>((resolve) => (ready = resolve));
  const { system } = createStandInAssets({
    sounds: { ping: new Uint8Array(1) },
  });
  const sound = previewSound(
    document,
    { ping: { levels: [{ file: "ping.wav" }], seconds: 1 } },
    () => loading.then(() => system),
  );
  sound.show(game);
  return { ...sound, ready };
}

const without: Game = { ...game, sounds: {} };

it("ends the bank's sound when the game no longer has it", async () => {
  const { bank, show, ready } = setUp();
  ready();
  bank.play("ping");
  await vi.waitFor(() => expect(bank.read()).toEqual({ playing: "ping" }));
  show({ ...game });
  expect(bank.read()).toEqual({ playing: "ping" });
  show(without);
  expect(bank.read()).toEqual({});
  expect(voices.map(({ stopped }) => stopped)).toEqual([true]);
});

it("does not start a sound that the game lost while it loaded", async () => {
  const { bank, show, ready } = setUp();
  bank.play("ping");
  show(without);
  ready();
  // Everything that the load leads to has run by the next task.
  await new Promise((resolve) => setTimeout(resolve));
  expect(bank.read()).toEqual({});
  expect(voices).toHaveLength(0);
});
