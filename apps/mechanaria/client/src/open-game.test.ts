import { afterEach, describe, expect, it, vi } from "vitest";
import type { PageGame } from "./game-files.ts";

const stopFps = vi.fn();
const startFpsOverlay = vi.fn(() => stopFps);
const stopCheck = vi.fn();
const startCheckOverlay = vi.fn(() => stopCheck);
const stopProbe = vi.fn();
const attachSpeedProbe = vi.fn(() => stopProbe);
const { showFailure, startSystems } = vi.hoisted(() => ({
  showFailure: vi.fn(),
  startSystems: vi.fn(() =>
    Promise.resolve({
      stage: { running: {}, corners: vi.fn(), stop: stageStop },
      assets: {},
      audio: { stop: audioStop },
      clock: { system: {}, stop: clockStop },
      input: {
        running: { listen: vi.fn() },
        setUserInputBlocked: vi.fn(),
        triggerSpin: vi.fn(),
        stop: inputStop,
      },
    }),
  ),
}));

const engineStop = vi.fn();
const networkStop = vi.fn();
const inputStop = vi.fn();
const audioStop = vi.fn();
const stageStop = vi.fn();
const clockStop = vi.fn();

vi.mock("./fps-overlay.ts", () => ({ startFpsOverlay }));
vi.mock("./check-overlay.ts", () => ({ startCheckOverlay }));
vi.mock("./speed-probe.ts", () => ({ attachSpeedProbe }));
vi.mock("./check-frontend.ts", () => ({
  checkFrontendErrors: () => [],
  frontendWorld: {},
}));
vi.mock("./game-parts.ts", () => ({ scenesOf: () => ({}) }));
vi.mock("./status-line.ts", () => ({ showStatus: vi.fn() }));
vi.mock("./start-systems.ts", () => ({
  showFailure,
  startSystems,
}));
vi.mock("mechanaria-engine-frontend/systems/network", () => ({
  createNetwork: vi.fn(() => ({
    running: {},
    start: vi.fn(),
    stop: networkStop,
  })),
}));
vi.mock("mechanaria-engine-core/graph", () => ({
  buildGraph: vi.fn(() => ({
    ok: true,
    value: { model: { reader: { read: () => "" } } },
  })),
}));
vi.mock("mechanaria-engine-core/walk", () => ({
  createEngine: vi.fn(() => ({
    skip: vi.fn(),
    stop: engineStop,
  })),
}));

import { openGame } from "./open-game.ts";

function makePage(search: string): Document {
  const statusLine = { textContent: "" };
  const canvas = { setAttribute: vi.fn() };
  const meta = { content: "a".repeat(64) };
  return {
    title: "",
    baseURI: "http://localhost/",
    defaultView: { location: { search } },
    documentElement: { lang: "en" },
    querySelector(selector: string) {
      if (selector === '[role="status"]') return statusLine;
      if (selector === 'meta[name="mechanaria-game"]') return meta;
      if (selector === "canvas") return canvas;
      return null;
    },
  } as Document;
}

const fakeGame: PageGame = {
  game: {
    title: "Test",
    math: { identity: "test" },
    sounds: {},
    stage: {},
    scenes: {},
    text: {},
  } as PageGame["game"],
  facts: {
    identity: "test",
    symbols: [],
    grid: { reels: 5, rows: 3 },
    modes: [],
    events: [],
  },
  assetsAt: "",
  scene: {} as PageGame["scene"],
  manifest: { images: {}, sounds: {} },
};

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

afterEach(() => {
  vi.clearAllMocks();
});

describe("openGame", () => {
  it("does not start ?fps, ?check or ?speed-probe if stop() runs before their imports settle", async () => {
    const doc = makePage("?fps&check&speed-probe");
    const game = await openGame(doc, fakeGame);
    expect(game).toBeDefined();
    game!.stop();
    await flush();

    expect(startFpsOverlay).not.toHaveBeenCalled();
    expect(startCheckOverlay).not.toHaveBeenCalled();
    expect(attachSpeedProbe).not.toHaveBeenCalled();
  });

  it("stops loaded optional parts once even when stop() is called twice", async () => {
    const doc = makePage("?fps&check&speed-probe");
    const game = await openGame(doc, fakeGame);
    expect(game).toBeDefined();
    await flush();

    expect(startFpsOverlay).toHaveBeenCalledTimes(1);
    expect(startCheckOverlay).toHaveBeenCalledTimes(1);
    expect(attachSpeedProbe).toHaveBeenCalledTimes(1);

    game!.stop();
    game!.stop();

    expect(stopFps).toHaveBeenCalledTimes(1);
    expect(stopCheck).toHaveBeenCalledTimes(1);
    expect(stopProbe).toHaveBeenCalledTimes(1);
    expect(engineStop).toHaveBeenCalledTimes(1);
    expect(networkStop).toHaveBeenCalledTimes(1);
    expect(inputStop).toHaveBeenCalledTimes(1);
    expect(audioStop).toHaveBeenCalledTimes(1);
    expect(stageStop).toHaveBeenCalledTimes(1);
    expect(clockStop).toHaveBeenCalledTimes(1);
  });

  it("still stops every system if an overlay cleanup throws, and keeps the error visible", async () => {
    stopFps.mockImplementationOnce(() => {
      throw new Error("overlay failed");
    });
    const doc = makePage("?fps&check&speed-probe");
    const game = await openGame(doc, fakeGame);
    expect(game).toBeDefined();
    await flush();

    expect(() => game!.stop()).toThrow("overlay failed");
    expect(stopCheck).toHaveBeenCalledTimes(1);
    expect(stopProbe).toHaveBeenCalledTimes(1);
    expect(engineStop).toHaveBeenCalledTimes(1);
    expect(networkStop).toHaveBeenCalledTimes(1);
    expect(inputStop).toHaveBeenCalledTimes(1);
    expect(audioStop).toHaveBeenCalledTimes(1);
    expect(stageStop).toHaveBeenCalledTimes(1);
    expect(clockStop).toHaveBeenCalledTimes(1);
  });

  it("shows the failure and resolves to undefined without rethrowing when startup fails", async () => {
    const doc = makePage("");
    const error = new Error("missing game file");
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const opened = await openGame(doc, Promise.reject(error));
      expect(opened).toBeUndefined();
      expect(showFailure).toHaveBeenCalledWith(doc, error);
      expect(startSystems).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
