import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/preview.ts";

test.use({ viewport: { width: 800, height: 450 } });

declare global {
  interface Window {
    readonly previewOutputs: AnalyserNode[];
    readonly previewVoices: AudioBufferSourceNode[];
    readonly previewEnds: WeakMap<AudioBufferSourceNode, number>;
    readonly previewGains: GainNode[];
  }
}

/** A tone of 60 ms, as the file of the test's own loop. */
function tone() {
  const rate = 8_000;
  const count = (rate * 60) / 1_000;
  const file = Buffer.alloc(44 + 2 * count);
  file.write("RIFF", 0);
  file.writeUInt32LE(file.length - 8, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(rate, 24);
  file.writeUInt32LE(2 * rate, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(2 * count, 40);
  for (let sample = 0; sample < count; sample += 1) {
    const value = Math.sin((2 * Math.PI * 200 * sample) / rate);
    file.writeInt16LE(Math.round(value * 8_000), 44 + 2 * sample);
  }
  return file;
}

// The client has a similar probe, but Nx disallows importing from another app.
async function listen(page: Page) {
  await page.route("**/sounds/test-loop.wav", (route) =>
    route.fulfill({ body: tone(), contentType: "audio/wav" }),
  );
  await page.addInitScript(() => {
    const outputs: AnalyserNode[] = [];
    const voices: AudioBufferSourceNode[] = [];
    const previewEnds = new WeakMap<AudioBufferSourceNode, number>();
    const previewGains: GainNode[] = [];
    Object.assign(window, {
      previewOutputs: outputs,
      previewVoices: voices,
      previewEnds,
      previewGains,
    });
    const connect = Reflect.get(AudioNode.prototype, "connect") as (
      ...args: unknown[]
    ) => unknown;
    Reflect.set(
      AudioNode.prototype,
      "connect",
      function (this: AudioNode, ...args: unknown[]) {
        if (args[0] instanceof AudioDestinationNode) {
          if (this instanceof GainNode) previewGains.push(this);
          const analyser = new AnalyserNode(this.context, { fftSize: 8192 });
          Reflect.apply(connect, this, [analyser]);
          outputs.push(analyser);
        }
        return Reflect.apply(connect, this, args);
      },
    );
    const start = Reflect.get<AudioBufferSourceNode, "start">(
      AudioBufferSourceNode.prototype,
      "start",
    );
    AudioBufferSourceNode.prototype.start = function (...args) {
      voices.push(this);
      const started = this.context.currentTime;
      this.addEventListener(
        "ended",
        () => previewEnds.set(this, this.context.currentTime - started),
        { once: true },
      );
      start.apply(this, args);
    };
  });
}

const loudness = (page: Page, bus = 0) =>
  page.evaluate((bus) => {
    const output = window.previewOutputs[bus];
    if (!output || output.context.state !== "running") return 0;
    const wave = new Float32Array(output.fftSize);
    output.getFloatTimeDomainData(wave);
    return Math.max(...wave.map(Math.abs));
  }, bus);

async function open(page: Page, music = false) {
  await listen(page);
  await page.goto("/e2e/pages/preview.html?loop");
  await expect(page).toHaveTitle("Ready");
  await page.evaluate(async (music) => {
    const { preview, game, rounds, until } = window;
    const win = rounds["win"];
    if (!win) throw new Error("The win round is missing.");
    preview.show(
      music
        ? {
            ...game,
            scenes: {
              ...game.scenes,
              "pocket-table": {
                ...game.scenes["pocket-table"],
                plays: ["count-up-tick"],
                revision: "1",
              },
            },
            sounds: {
              ...game.sounds,
              "count-up-tick": {
                title: "Test scene music",
                kind: "music",
                loops: true,
                volume: 0.5,
                placeholder: true,
              },
            },
          }
        : game,
    );
    preview.showRound(win);
    await until(() => preview.read().picture !== "building");
    if (preview.read().picture !== "current")
      throw new Error(preview.read().failure);
  }, music);
}

const change = (page: Page, count: number) =>
  page.evaluate(async (count) => {
    const { preview, gameWith, until } = window;
    for (let i = 0; i < count; i += 1) {
      preview.show(gameWith(`Bet ${i}`));
      await until(() => preview.read().picture !== "building");
      if (preview.read().picture !== "current")
        throw new Error(preview.read().failure);
    }
  }, count);

test("ten changes keep the round audible with the audio already started", async ({
  page,
}) => {
  await open(page);
  expect(await page.evaluate(() => window.previewOutputs.length)).toBe(0);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.evaluate(() => window.preview.play());
  await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
  await page.evaluate(() => window.preview.pause());
  await expect.poll(() => loudness(page)).toBeLessThan(0.001);
  await change(page, 10);
  expect(await loudness(page)).toBeLessThan(0.001);
  await page.evaluate(async () => {
    const context = window.previewOutputs[0]?.context;
    if (!(context instanceof AudioContext))
      throw new Error("No preview context.");
    await context.suspend();
    const nativeState = Object.getOwnPropertyDescriptor(
      BaseAudioContext.prototype,
      "state",
    )?.get?.bind(context);
    if (!nativeState) throw new Error("No native audio context state.");
    Object.defineProperty(context, "state", {
      get: () => {
        const state: unknown = nativeState();
        return state === "suspended" ? "interrupted" : state;
      },
    });
  });
  const inactive = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const resume = () => {
          if (navigator.userActivation.isActive) {
            setTimeout(resume, 50);
            return;
          }
          window.preview.jumpTo(0);
          window.preview.play();
          resolve(!navigator.userActivation.isActive);
        };
        setTimeout(resume);
      }),
  );
  expect(inactive).toBe(true);
  await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
  expect(
    await page.evaluate(
      () => new Set(window.previewOutputs.map(({ context }) => context)).size,
    ),
  ).toBe(1);
});

test("pause cuts the spin loop and music, while scrubbing and tuning queue no voices", async ({
  page,
}) => {
  await open(page, true);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  const voices = await page.evaluate(async () => {
    const { preview, previewVoices, until } = window;
    preview.play();
    await until(() => preview.read().step >= 2);
    if (
      !previewVoices.some(
        (voice) => voice.loop && voice.buffer?.duration.toFixed(2) === "0.08",
      )
    )
      throw new Error("Scene music did not start.");
    if (
      !previewVoices.some(
        (voice) => voice.loop && voice.buffer?.duration.toFixed(2) === "0.06",
      )
    )
      throw new Error("The test loop did not start.");
    const before = previewVoices.filter((voice) => voice.loop);
    const ended = before.map(
      (voice) =>
        new Promise<void>((resolve) =>
          voice.addEventListener("ended", () => resolve(), { once: true }),
        ),
    );
    preview.pause();
    await Promise.all(ended);
    return before.length;
  });
  expect(voices).toBe(2);
  await expect.poll(() => loudness(page)).toBeLessThan(0.001);
  const counts = await page.evaluate(() => {
    const { preview, previewVoices } = window;
    const before = previewVoices.length;
    for (const step of [9, 4, 11, 0]) preview.jumpTo(step);
    return { before, after: previewVoices.length };
  });
  expect(counts.before).toBe(counts.after);
  await change(page, 2);
  expect(await loudness(page)).toBeLessThan(0.001);
  expect(await page.evaluate(() => window.previewVoices.length)).toBe(
    counts.before,
  );
  await page.evaluate(() => window.preview.play());
  await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
  expect(
    await page.evaluate(
      (before) =>
        window.previewVoices
          .slice(before)
          .filter(
            (voice) =>
              voice.loop && voice.buffer?.duration.toFixed(2) === "0.06",
          ).length,
      counts.before,
    ),
  ).toBe(1);
});

test("the bank plays by itself and stops without silencing a round", async ({
  page,
}) => {
  await open(page, true);
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.evaluate(() => window.preview.sounds.play("count-up-tick"));
  await expect.poll(() => loudness(page, 1)).toBeGreaterThan(0.01);
  expect(await loudness(page)).toBe(0);
  expect(await page.evaluate(() => window.previewVoices[0]?.loop)).toBe(true);
  expect(await page.evaluate(() => window.previewGains[1]?.gain.value)).toBe(
    0.5,
  );
  await page.evaluate(() => window.preview.sounds.stop());
  await expect.poll(() => loudness(page, 1)).toBeLessThan(0.001);
  await page.evaluate(() => {
    const { preview } = window;
    preview.play();
    preview.sounds.play("count-up-tick");
  });
  await expect.poll(() => loudness(page, 1)).toBeGreaterThan(0.01);
  const soundState = await page.evaluate(() => {
    const { preview } = window;
    preview.sounds.stop();
    return { bank: preview.sounds.read(), round: preview.read().playing };
  });
  expect(soundState).toEqual({ bank: {}, round: true });
  await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
  await expect.poll(() => loudness(page, 1)).toBeLessThan(0.001);
  await page.evaluate(() => window.preview.stop());
  await expect
    .poll(() =>
      page.evaluate(() =>
        window.previewOutputs.map(({ context }) => context.state),
      ),
    )
    .toEqual(["closed", "closed"]);
});

test("manifest lengths are available before there is a game or round", async ({
  page,
}) => {
  await page.goto("/e2e/pages/preview.html?loop");
  await expect(page).toHaveTitle("Ready");
  expect(
    await page.evaluate(() => [
      window.preview.sounds.seconds("line-win"),
      window.preview.sounds.seconds("no-such-sound"),
    ]),
  ).toEqual([0.4, undefined]);
});

test("hiding and showing the page suspends and resumes its sound", async ({
  page,
}) => {
  await open(page, true);
  await page.evaluate(() => window.preview.sounds.play("count-up-tick"));
  await expect.poll(() => loudness(page, 1)).toBeGreaterThan(0.01);
  const show = (visibility: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        value,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, visibility);
  const contextState = () =>
    page.evaluate(() => window.previewOutputs[0]?.context.state);
  await show("hidden");
  await expect.poll(contextState).toBe("suspended");
  expect(await loudness(page, 1)).toBe(0);
  await show("visible");
  await expect.poll(contextState).toBe("running");
  await expect.poll(() => loudness(page, 1)).toBeGreaterThan(0.01);
});

test("a late bank gesture turns on the already playing round", async ({
  page,
}) => {
  await open(page);
  const unactivated = await page.evaluate(
    () =>
      new Promise<boolean>((resolve) => {
        const play = () => {
          if (navigator.userActivation.isActive) {
            setTimeout(play, 50);
            return;
          }
          window.preview.play();
          resolve(!navigator.userActivation.isActive);
        };
        setTimeout(play);
      }),
  );
  expect(unactivated).toBe(true);
  await expect
    .poll(() => page.evaluate(() => window.preview.read().playing))
    .toBe(true);
  expect(await page.evaluate(() => window.previewOutputs.length)).toBe(0);
  await page.evaluate(() => window.preview.sounds.play("line-win"));
  await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
});

test("the losing round lets its final reel stop ring out", async ({ page }) => {
  await open(page);
  const lifetime = await page.evaluate(async () => {
    const { preview, rounds, until, previewVoices, previewEnds } = window;
    const loss = rounds["loss"];
    if (!loss) throw new Error("The loss round is missing.");
    preview.showRound(loss);
    await until(() => preview.read().picture === "current");
    preview.play();
    await until(() => !preview.read().playing);
    const stops = previewVoices.filter(
      (voice) => voice.buffer?.duration.toFixed(2) === "0.15",
    );
    const last = stops.at(-1);
    if (stops.length !== 5 || !last)
      throw new Error("Expected five reel stops.");
    if (!previewEnds.has(last))
      await new Promise<void>((resolve) =>
        last.addEventListener("ended", () => resolve(), { once: true }),
      );
    return previewEnds.get(last);
  });
  expect(lifetime).toBeGreaterThan(0.12);
});

test("a missing sound is reported only once across builds", async ({
  page,
}) => {
  const reports: string[] = [];
  page.on("console", (message) => {
    if (
      message.type() === "error" &&
      message.text().includes('The sound "line-win"')
    )
      reports.push(message.text());
  });
  await page.route("**/sounds/line-win.wav", (route) =>
    route.fulfill({ status: 404 }),
  );
  await open(page);
  await change(page, 3);
  expect(reports).toHaveLength(1);
});
