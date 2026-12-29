import { expect, test, type Page } from "@playwright/test";
import { colorsAt, compare } from "./pictures.ts";
import {
  listenToSpeakers,
  loudness,
  playingSounds,
  soundsInOrder,
  startedSounds,
} from "./speakers.ts";
import { holdTime } from "./time.ts";

const library = "mechanaria-win-presentation-frontend";
const on = (element: string) => ({ scene: "pocket-table", element });
/** Opens the group alone, on the elements that the demo gives it. */
const open = async (
  page: Page,
  settings: Record<string, number | string> = {},
) => {
  const choices = {
    settings: { "highlight.kind": "plain", ...settings },
    references: {
      "highlight.root": on("reel-area"),
      "highlight.cells": on("win-outlines"),
      "highlight.glow": on("table"),
      "counter.root": on("win-readout"),
    },
  };
  await listenToSpeakers(page);
  await page.goto(
    `/workbench.html?only=${library}&${library}=${JSON.stringify(choices)}`,
  );
  const card = page.getByRole("article", { name: "Win presentation" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("alert")).toHaveCount(0);
  const round = card.getByRole("form", { name: "Send a round" });
  return {
    round,
    latest: page.getByRole("log").locator("div").first(),
    next: round.getByRole("button", { name: "Next event" }),
    whole: round.getByRole("button", { name: "Whole round" }),
    snap: card.getByRole("button", { name: "Snap" }),
  };
};
const picture = (page: Page) => page.locator("canvas").screenshot();
const nothing = { x: 0, y: 0, width: 0, height: 0 };
const changed = async (page: Page, from: Buffer) =>
  (await compare(page, await picture(page), from, nothing)).different;

/** Where the outline of a cell is, at the middle of its left side, on the page. */
const edgeOf = async (page: Page, reel: number, row: number) => {
  const box = await page.locator("canvas").boundingBox();
  if (!box) throw new Error("The stage is not there.");
  const scale = box.width / 1600;
  return [
    Math.round(box.x + (400 + reel * 160 + 8) * scale),
    Math.round(box.y + (130 + (row + 0.5) * 160) * scale),
  ] as const;
};
const isGold = ([red = 0, green = 0, blue = 0]: readonly number[]) =>
  red > 190 && green > 160 && red - blue > 20;
const goldCells = async (page: Page) => {
  const cells = Array.from(
    { length: 15 },
    (_, at) => [Math.floor(at / 3), at % 3] as const,
  );
  const edges = await Promise.all(
    cells.map(([reel, row]) => edgeOf(page, reel, row)),
  );
  const colors = await colorsAt(page, edges);
  return cells
    .filter((_, at) => isGold(colors[at] ?? []))
    .map((cell) => cell.join())
    .join(" ");
};

test("the sample win is marked, counted and heard, and a snap ends it", async ({
  page,
}) => {
  // A picture can take seconds on a busy machine, so time passes only between them.
  await page.clock.install();
  const { latest, next, snap, whole } = await open(page, {
    timeForEachWin: 500,
    "counter.countUpTime": 60_000,
    "counter.mediumTime": 60_000,
    "counter.bigTime": 60_000,
  });
  await holdTime(page);
  const rest = await picture(page);

  await whole.click();
  await page.clock.runFor(100);
  await expect(latest).toContainText("win-rules-evaluated");
  expect(await goldCells(page)).toBe("0,0 1,0 2,0 3,0");
  expect(await startedSounds(page)).toBeGreaterThan(0);
  await page.clock.runFor(500);
  expect(await goldCells(page)).toBe("0,1 1,1 2,1");
  // The speakers play in real time. What the marks started has to end before the count is heard.
  await expect.poll(() => playingSounds(page)).toBe(0);
  await expect.poll(() => loudness(page)).toBeLessThan(0.001);
  expect(await soundsInOrder(page)).not.toContain("count-up-tick");
  await page.clock.runFor(500);
  await expect(latest).toContainText("award-applied");
  expect(await goldCells(page)).toBe("0,0 0,1 1,0 1,1 2,0 2,1 3,0");
  expect(await changed(page, rest)).toBeGreaterThan(50);
  await expect
    .poll(async () => {
      await page.clock.runFor(100);
      return loudness(page);
    })
    .toBeGreaterThan(0.02);
  expect(await soundsInOrder(page)).toContain("count-up-tick");

  await snap.click();
  const heard = await startedSounds(page);
  await page.clock.runFor(500);
  // Snapping in the workbench stops the held marks as well as the count.
  await expect.poll(() => loudness(page)).toBeLessThan(0.001);
  await expect(next).toBeEnabled();
  expect(await goldCells(page)).toBe("");
  expect(await changed(page, rest)).toBe(0);
  expect(await startedSounds(page)).toBe(heard);
  await next.click();
  await expect(latest).toContainText("the round has ended");
  await page.clock.runFor(750);
  expect(await goldCells(page)).toBe("");
});

test("the sample loss shows nothing and makes no sound", async ({ page }) => {
  const { round, latest, whole } = await open(page);
  const rest = await picture(page);
  await round.getByLabel("round").selectOption("loss");
  await whole.click();
  await expect(latest).toContainText("the round has ended");
  expect(await changed(page, rest)).toBe(0);
  expect(await startedSounds(page)).toBe(0);
});

test("the workbench whole round draws default gilded boxes using defaultRoots", async ({
  page,
}) => {
  await page.clock.install();
  await listenToSpeakers(page);
  await page.goto(`/workbench.html?only=${library}`);
  const card = page.getByRole("article", { name: "Win presentation" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("alert")).toHaveCount(0);
  const whole = card
    .getByRole("form", { name: "Send a round" })
    .getByRole("button", { name: "Whole round" });
  const latest = page.getByRole("log").locator("div").first();
  await holdTime(page);
  const box = await page.locator("canvas").boundingBox();
  if (!box) throw new Error("The stage is not there.");
  const reelsClip = {
    x: Math.round(box.x + box.width * 0.25),
    y: Math.round(box.y + box.height * 0.14),
    width: Math.round(box.width * 0.5),
    height: Math.round(box.height * 0.54),
  };
  const restReels = await page.screenshot({ clip: reelsClip });
  await whole.click();
  await page.clock.runFor(1250);
  await expect(latest).toContainText("award-applied");
  const reelShot = await page.screenshot({ clip: reelsClip });
  expect(
    (await compare(page, reelShot, restReels, nothing)).different,
  ).toBeGreaterThan(5000);
});

test("win-highlight card without recorded rounds draws a box when mark is triggered", async ({
  page,
}) => {
  const highlightLib = "mechanaria-win-highlight-frontend";
  const choices = {
    settings: { kind: "gilded" },
    references: {
      root: on("reel-area"),
      cells: on("win-outlines"),
      glow: on("table"),
    },
  };
  await page.route(/\/workbench\.html(?:\?|$)/, async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const stripped = html.replace(
      /(<script[^>]*id="recorded-rounds"[^>]*>)[\s\S]*?(<\/script>)/,
      "$1{}$2",
    );
    expect(stripped).not.toBe(html);
    await route.fulfill({ response, body: stripped });
  });
  await page.clock.install();
  await page.goto(
    `/workbench.html?only=${highlightLib}&${highlightLib}=${JSON.stringify(choices)}`,
  );
  const card = page.getByRole("article", { name: "Win highlight" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("form", { name: "Send a round" })).toHaveCount(0);
  await holdTime(page);
  const before = await picture(page);
  await card.getByLabel("positions").fill("[[0,0],[1,1]]");
  await card.getByRole("button", { name: "mark", exact: true }).click();
  await page.clock.runFor(600);
  expect(await changed(page, before)).toBeGreaterThan(1000);
});
