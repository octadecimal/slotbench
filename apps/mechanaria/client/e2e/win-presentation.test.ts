import { expect, test, type Page } from "@playwright/test";
import { colorsAt, compare } from "./pictures.ts";
import { listenToSpeakers, loudness, startedSounds } from "./speakers.ts";

const library = "mechanaria-win-presentation-frontend";
const on = (element: string) => ({ scene: "pocket-table", element });
/** Opens the group alone, on the elements that the demo gives it. */
const open = async (page: Page, settings: Record<string, number> = {}) => {
  const choices = {
    settings,
    references: {
      "highlight.root": on("reel-area"),
      "highlight.cells": on("win-outlines"),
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
  red > 200 && green > 160 && blue < 140;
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
  // A picture can take seconds on a busy machine, and each win has to outlast a few.
  const { latest, next, snap, whole } = await open(page, {
    timeForEachWin: 10_000,
    "counter.countUpTime": 60_000,
  });
  const rest = await picture(page);

  await whole.click();
  await expect(latest).toContainText("win-rules-evaluated");
  await expect.poll(() => goldCells(page)).toBe("0,0 1,0 2,0 3,0");
  await expect.poll(() => startedSounds(page)).toBeGreaterThan(0);
  await expect.poll(() => goldCells(page)).toBe("0,1 1,1 2,1");
  await expect(latest).toContainText("award-applied");
  await expect.poll(() => goldCells(page)).toBe("0,0 0,1 1,0 1,1 2,0 2,1 3,0");
  await expect.poll(() => changed(page, rest)).toBeGreaterThan(50);
  await expect.poll(() => loudness(page)).toBeGreaterThan(0.02);

  await snap.click();
  // The workbench sets no field that the engine does, so the model still has no win,
  // while held marks remain until cleared or round-completed.
  await expect.poll(() => loudness(page)).toBeLessThan(0.001);
  await expect(next).toBeEnabled();
  await expect.poll(() => goldCells(page)).toBe("0,0 0,1 1,0 1,1 2,0 2,1 3,0");
  await next.click();
  await snap.click();
  await next.click();
  await expect(latest).toContainText("the round has ended");
  await expect.poll(() => goldCells(page)).toBe("");
  expect(await changed(page, rest)).toBe(0);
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
