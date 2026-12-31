import { expect, test, type Page } from "@playwright/test";
import { compare } from "./pictures.ts";

const nothing = { x: 0, y: 0, width: 0, height: 0 };
/** A difference in a color that anyone sees, of 255. */
const clearly = 100;
const picture = (page: Page) => page.locator("canvas").screenshot();

// Every frame of the motion is drawn, so a small picture keeps the test quick.
test.use({ viewport: { width: 800, height: 600 } });

test("the reels spin, stop on the sample win, and a snap in the middle shows the same", async ({
  page,
}) => {
  const failed: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") failed.push(message.text());
  });
  await page.goto("/workbench.html?only=mechanaria-reel-set-frontend");
  const card = page.getByRole("article", { name: "Reel set", exact: true });
  const log = page.getByRole("log");
  const changed = async (from: Buffer) =>
    (await compare(page, await picture(page), from, nothing)).largest;
  await expect(card).toBeVisible();
  await expect(card.getByRole("alert")).toHaveCount(0);
  // Its sounds are set, and only the optional background reference is unset.
  await expect(card.locator(".warning")).toHaveCount(1);
  await expect(card.locator(".warning")).toContainText("reels.background");
  expect(failed).toEqual([]);
  const empty = await picture(page);

  await card.getByRole("button", { name: "Whole round" }).click();
  await expect(log).toContainText("Reel set the round has ended");
  for (const reel of [0, 1, 2, 3, 4]) {
    await expect(log).toContainText(
      `Reel set reelStopped {"reel":${reel},"positions":[[${reel},0],[${reel},1],[${reel},2]]}`,
    );
  }
  const win = await picture(page);
  expect(await changed(empty)).toBeGreaterThan(clearly);

  // A spin alone goes on until it is stopped.
  await card.getByRole("button", { name: "spin", exact: true }).click();
  await expect(log.getByText("Reel set spinning")).toHaveCount(2);
  await expect.poll(() => changed(win)).toBeGreaterThan(clearly);
  await card.getByRole("button", { name: "Snap" }).click();
  expect(await changed(win)).toBe(0);

  await card.getByRole("button", { name: "spin", exact: true }).click();
  await expect(log.getByText("Reel set spinning")).toHaveCount(3);
  await card.getByRole("button", { name: "stop", exact: true }).click();
  await expect(log.getByText("Reel set stopped")).toHaveCount(2);
  expect(await changed(win)).toBe(0);
});
