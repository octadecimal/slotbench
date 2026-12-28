import { expect, test, type Page } from "@playwright/test";
import { engineFields } from "mechanaria-engine-core/engine";
import type {} from "./pages/round-turn.ts";
import { compare } from "./pictures.ts";
import { givePocketLinesPortrait } from "./portrait.test-support.ts";
import { createServer } from "./server.ts";
import { listenToSpeakers, soundsInOrder } from "./speakers.ts";
import { holdTime } from "./time.ts";

const wide = { width: 400, height: 225 };
const tall = { width: 400, height: 450 };
const canvas = (page: Page) => page.locator("canvas");
const picture = (page: Page, path?: string) =>
  canvas(page).screenshot(path ? { path } : {});

async function open(page: Page, size = wide) {
  await page.setViewportSize(size);
  await givePocketLinesPortrait(page);
  await listenToSpeakers(page);
  await page.route(
    (url) => url.pathname === "/src/index.ts",
    (route) =>
      route.fulfill({
        contentType: "text/javascript",
        body: 'import "/e2e/pages/round-turn.ts";',
      }),
  );
  await page.goto("/");
  await expect.poll(() => read(page, "lifecycle")).toBe("idle");
}

const read = (page: Page, field: string) =>
  page.evaluate((field) => window.turnGame?.model.read(field), field);

test("turning at each part of a recorded win leaves the round, model, journal and sounds alone", async ({
  context,
}, info) => {
  const server = createServer();
  const spin = async (turns: boolean) => {
    await server.start({ rounds: "loss,win" });
    const page = await context.newPage();
    try {
      await page.clock.install();
      await open(page);
      await holdTime(page);
      // Leave symbols from a completed round on the reels before capturing the next spin.
      await page.mouse.click(332.5, 189.5);
      await expect.poll(() => read(page, "lifecycle")).toBe("presenting");
      await page.clock.runFor(20_000);
      await expect.poll(() => read(page, "lifecycle")).toBe("idle");
      expect(server.opened()).toBe(1);
      await page.evaluate(() => {
        window.roundCalls.length = 0;
        window.startedSounds.length = 0;
      });
      let requests = 0;
      let gotAnswer = () => {};
      const fetched = new Promise<void>((resolve) => (gotAnswer = resolve));
      let releaseAnswer = () => {};
      const release = new Promise<void>((resolve) => (releaseAnswer = resolve));
      await page.route("**/api/spin", async (route) => {
        requests++;
        const response = await route.fetch();
        gotAnswer();
        await release;
        await route.fulfill({ response });
      });
      const fromButton = () => page.evaluate(() => window.fromButton());
      const atRest = await fromButton();
      const turn = async (size: typeof wide) => {
        if (turns) {
          await page.setViewportSize(size);
          // The spin button is at 1250 in one layout and at 230 in the other.
          await expect
            .poll(async () => (await fromButton()) - atRest)
            .toBe(size === tall ? 1020 : 0);
        }
        await picture(page);
      };
      await turn(tall); // At rest.
      await turn(wide);
      await page.mouse.click(332.5, 189.5);
      await expect.poll(() => requests).toBe(1);
      await fetched;
      expect(await read(page, "lifecycle")).toBe("waiting");
      await turn(tall); // The server has recorded the round but the page has no answer.
      await turn(wide);
      releaseAnswer();
      await expect.poll(() => read(page, "lifecycle")).toBe("presenting");
      await page.clock.runFor(80);
      const numberOf = async (sound: string) =>
        (await soundsInOrder(page)).filter((id) => id === sound).length;
      expect(await numberOf("reel-spin")).toBe(1);
      expect(await numberOf("reel-stop")).toBe(0);
      for (let frame = 0; frame < 18; frame++) {
        if (frame === 6) {
          if (turns) await picture(page, info.outputPath("before-turn.png"));
          await turn(tall); // Spinning, with no reel landed.
          if (turns) await picture(page, info.outputPath("after-turn.png"));
        }
        if (frame === 12) await turn(wide);
        if (turns)
          await picture(
            page,
            info.outputPath(`frame-${String(frame).padStart(2, "0")}.png`),
          );
        await page.clock.runFor(16);
      }

      async function advanceUntil(sound: string) {
        for (let i = 0; i < 500; i++) {
          if (await numberOf(sound)) return;
          await page.clock.runFor(16);
        }
        throw new Error(`The round never played ${sound}.`);
      }
      await advanceUntil("reel-stop");
      expect(await numberOf("reel-stop")).toBe(1);
      await turn(tall); // Between the first and second landing.
      await advanceUntil("count-up-tick");
      await page.clock.runFor(160);
      await turn(wide); // The count is in progress.
      expect(await numberOf("count-up-tick")).toBe(1);
      await page.clock.runFor(20_000);
      await expect.poll(() => read(page, "lifecycle")).toBe("idle");

      const model = await page.evaluate(
        (fields) => {
          const { model } = window.turnGame;
          return Object.fromEntries(
            fields.map((field) => [field, model.read(field)]),
          );
        },
        [...Object.keys(engineFields), "chosen.bet", "shown.grid"],
      );
      const calls = await page.evaluate(() => window.roundCalls);
      expect(
        calls
          .filter(({ trigger }) => trigger === "countTo")
          .map(({ data }) => data.amount),
      ).toEqual(["200", "300"]);
      expect(calls.filter(({ trigger }) => trigger === "spin")).toHaveLength(1);
      expect(calls.filter(({ trigger }) => trigger === "stop")).toHaveLength(1);
      expect(await numberOf("reel-stop")).toBe(5);
      expect(model["shown.win"]).toBe("300");
      expect(server.opened()).toBe(2);
      expect(requests).toBe(1);
      return {
        model,
        calls,
        journal: server.replay(),
        sounds: await soundsInOrder(page),
      };
    } finally {
      await page.close();
      await server.kill();
    }
  };
  try {
    const baseline = await spin(false);
    server.forget();
    expect(await spin(true)).toEqual(baseline);
  } finally {
    await server.end();
  }
});

test("the game at rest matches each opening, and a held press checks its release position", async ({
  page,
  context,
}) => {
  const server = createServer();
  const other = await context.newPage();
  try {
    await server.start();
    await open(page);
    const landscape = await picture(page);
    await open(other, tall);
    const portrait = await picture(other);
    for (const upright of [true, false, true]) {
      const size = upright ? tall : wide;
      await page.setViewportSize(size);
      expect(
        await compare(
          page,
          await picture(page),
          upright ? portrait : landscape,
          { x: 0, y: 0, width: 0, height: 0 },
        ),
      ).toEqual({
        sizes: [size.width, size.height, size.width, size.height],
        compared: size.width * size.height,
        different: 0,
        largest: 0,
      });
    }

    expect(await read(page, "chosen.bet")).toBe("100");
    await page.mouse.move(287.5, 192.5);
    await page.mouse.down();
    await page.setViewportSize(wide);
    await picture(page);
    await page.mouse.up();
    expect(await read(page, "chosen.bet")).toBe("100");
    await page.mouse.click(197.75, 192.5);
    await expect.poll(() => read(page, "chosen.bet")).toBe("200");
    await page.setViewportSize(tall);
    await picture(page);
    await page.mouse.click(197.75, 192.5);
    expect(await read(page, "chosen.bet")).toBe("200");
    await page.mouse.click(287.5, 192.5);
    await expect.poll(() => read(page, "chosen.bet")).toBe("500");
    await page.mouse.move(287.5, 192.5);
    await page.mouse.down();
    await page.setViewportSize(wide);
    await picture(page);
    await page.mouse.move(197.75, 192.5);
    await page.mouse.up();
    await expect.poll(() => read(page, "chosen.bet")).toBe("1000");
    expect(await read(page, "lifecycle")).toBe("idle");
  } finally {
    await other.close();
    await server.end();
  }
});
