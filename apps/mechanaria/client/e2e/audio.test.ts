import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/audio.ts";
import { listenToSpeakers, loudness, startedSounds } from "./speakers.ts";

const open = async (page: Page) => {
  await listenToSpeakers(page);
  await page.goto("/e2e/pages/audio.html");
  await expect(page).toHaveTitle("Ready");
};
const press = (page: Page) => page.getByRole("button").click();
const isPlaying = (page: Page, sound: string) =>
  page.evaluate(
    (sound) => window.systems.audio.running.read("isPlaying", { sound }),
    sound,
  );
const play = (page: Page, sound: string) =>
  page.evaluate(
    (sound) => window.systems.audio.running.call("play", { sound }),
    sound,
  );
const heard = 0.05;

test("client shutdown disconnects active voices before their ended event", async ({
  page,
}) => {
  await open(page);
  await press(page);
  await expect.poll(() => loudness(page)).toBeGreaterThan(heard);
  const disconnected = await page.evaluate(() => {
    const disconnect = Reflect.get<AudioBufferSourceNode, "disconnect">(
      AudioBufferSourceNode.prototype,
      "disconnect",
    );
    let calls = 0;
    AudioBufferSourceNode.prototype.disconnect = function (...args: unknown[]) {
      calls += 1;
      Reflect.apply(disconnect, this, args);
    };
    try {
      window.systems.audio.stop();
      return calls;
    } finally {
      AudioBufferSourceNode.prototype.disconnect = disconnect;
    }
  });
  expect(disconnected).toBeGreaterThan(0);
});

test("nothing sounds before the first press, and then the scene and what the press starts do", async ({
  page,
}) => {
  // The page asks for a sound by itself, as soon as it is ready. Nothing here may run a
  // script in it before that, as the browser takes that for a press of the user.
  await listenToSpeakers(page);
  await page.addInitScript(() => {
    const ask = () => {
      if (document.title !== "Ready") {
        setTimeout(ask, 10);
        return;
      }
      void window.systems.audio.running
        .call("play", { sound: "line-win" })
        .then((answer) => console.log("answered", JSON.stringify(answer)));
    };
    ask();
  });
  const answered = page.waitForEvent("console", (message) =>
    message.text().startsWith("answered "),
  );
  await page.goto("/e2e/pages/audio.html");
  // It is over at once, and is not kept for later.
  expect((await answered).text()).toBe('answered {"sound":"line-win"}');
  expect(await isPlaying(page, "count-up-tick")).toBe(false);
  expect(await page.evaluate(() => window.speakers.length)).toBe(0);

  await press(page);
  await expect.poll(() => loudness(page)).toBeGreaterThan(heard);
  expect(await isPlaying(page, "count-up-tick")).toBe(true);
  expect(await startedSounds(page)).toBe(2);
  // The effect comes to its end by itself, and the loop does not.
  await expect.poll(() => isPlaying(page, "line-win")).toBe(false);
  expect(await isPlaying(page, "count-up-tick")).toBe(true);
});

test("a key is a press too", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Space");
  await expect.poll(() => loudness(page)).toBeGreaterThan(heard);
});

test("the same effect sounds twice at once, and a snap leaves the scene's sound", async ({
  page,
}) => {
  await open(page);
  await press(page);
  await expect.poll(() => isPlaying(page, "line-win")).toBe(false);
  const before = await startedSounds(page);
  const playing = await page.evaluate(() => {
    const { running } = window.systems.audio;
    void running.call("play", { sound: "line-win" });
    void running.call("play", { sound: "line-win" });
    const during = running.read("isPlaying", { sound: "line-win" });
    running.snap();
    return [during, running.read("isPlaying", { sound: "line-win" })];
  });
  expect(playing).toEqual([true, false]);
  expect(await startedSounds(page)).toBe(before + 2);
  expect(await isPlaying(page, "count-up-tick")).toBe(true);
});

test("the sound of a scene goes when the scene does", async ({ page }) => {
  await open(page);
  await press(page);
  await expect.poll(() => loudness(page)).toBeGreaterThan(heard);
  await page.evaluate(() =>
    window.systems.stage.running.call("takeOff", { scene: "pocket-table" }),
  );
  expect(await isPlaying(page, "count-up-tick")).toBe(false);
  await expect.poll(() => loudness(page)).toBeLessThan(0.001);
});

test("a page that is hidden is silent, and goes on when it is shown", async ({
  page,
}) => {
  await open(page);
  await press(page);
  await expect.poll(() => isPlaying(page, "line-win")).toBe(false);
  const show = (state: string) =>
    page.evaluate((state) => {
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => state,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    }, state);
  const states = () =>
    page.evaluate(() => window.speakers.map(({ context }) => context.state));
  await show("hidden");
  await expect.poll(states).toEqual(["suspended"]);
  const before = await startedSounds(page);
  await play(page, "line-win");
  await show("visible");
  await expect.poll(states).toEqual(["running"]);
  await expect.poll(() => loudness(page)).toBeGreaterThan(heard);
  // The effect that came in the meantime is not made up for.
  expect(await startedSounds(page)).toBe(before);
});

for (const when of ["after", "before"] as const) {
  test(`stopping ${when} the first press lets go of everything`, async ({
    page,
  }) => {
    await open(page);
    if (when === "after") {
      await press(page);
      await expect.poll(() => loudness(page)).toBeGreaterThan(heard);
    }
    await page.evaluate(() => {
      window.systems.audio.stop();
      window.systems.audio.stop();
    });
    const before = await startedSounds(page);
    await press(page);
    await play(page, "line-win");
    expect(await startedSounds(page)).toBe(before);
    await expect
      .poll(() =>
        page.evaluate(() =>
          window.speakers.map(({ context }) => context.state),
        ),
      )
      .toEqual(when === "after" ? ["closed"] : []);
  });
}

for (const [what, answer] of [
  ["is missing", { status: 404 }],
  ["cannot be read", { body: "This is no sound." }],
] as const) {
  test(`a sound whose file ${what} is reported, and the rest goes on`, async ({
    page,
  }) => {
    const reports: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") reports.push(message.text());
    });
    await page.route("**/sounds/line-win.wav", (route) =>
      route.fulfill(answer),
    );
    await open(page);
    expect(reports.join("\n")).toContain(
      'The sound "line-win" cannot be played.',
    );
    await press(page);
    await expect.poll(() => loudness(page)).toBeGreaterThan(heard);
    expect(await play(page, "line-win")).toEqual({ sound: "line-win" });
  });
}
