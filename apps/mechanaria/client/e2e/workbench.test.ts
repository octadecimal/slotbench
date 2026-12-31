import { expect, test, type Locator, type Page } from "@playwright/test";
import { compare } from "./pictures.ts";

const nothing = { x: 0, y: 0, width: 0, height: 0 };
const ready = async (page: Page, address: string) => {
  await page.goto(address);
  await expect(page.getByRole("article", { name: "clock" })).toBeVisible();
};
const picture = (page: Page) => page.locator("canvas").screenshot();

test("a person moves and hides an element, and a snap returns it to rest", async ({
  page,
}) => {
  await ready(page, "/workbench.html");
  const rest = await picture(page);
  const changed = async () =>
    (await compare(page, await picture(page), rest, nothing)).different;
  expect(await changed()).toBe(0);

  const stage = page.getByRole("article", { name: "stage" });
  const log = page.getByRole("log");
  const move = stage.getByRole("form", { name: "move", exact: true });
  await move.getByLabel("element").selectOption("spin-button");
  await move.getByLabel("x").fill("-200");
  await move.getByLabel("y").fill("-100");
  await move.getByRole("button").click();
  await expect(log).toContainText(
    'stage moved {"element":{"scene":"pocket-table","element":"spin-button"}}',
  );
  expect(await changed()).toBeGreaterThan(1000);

  const hide = stage.getByRole("form", { name: "hide" });
  await hide.getByLabel("element").selectOption("reel-frame");
  await hide.getByRole("button").click();
  await expect(log).toContainText("stage elementHidden");
  await stage.getByRole("button", { name: "Snap" }).click();
  await expect(log).toContainText("stage snapped");
  expect(await changed()).toBe(0);
});

test("every trigger of every system has a button, and a mistake is logged", async ({
  page,
}) => {
  // No library has this name, so only the systems are left.
  await ready(page, "/workbench.html?only=systems");
  const stage = page.getByRole("article", { name: "stage" });
  await expect(stage.getByRole("button")).toHaveText([
    "bringOn",
    "takeOff",
    "reorder",
    "setLook",
    "move",
    "moveTo",
    "fade",
    "show",
    "hide",
    "playClip",
    "playSceneClip",
    "stopClip",
    "Snap",
  ]);
  await expect(page.getByRole("article")).toHaveCount(6);
  await stage.getByRole("button", { name: "bringOn" }).click();
  await expect(page.getByRole("log")).toContainText(
    'bringOn failed: The scene "pocket-table" is already on stage.',
  );
});

test("a person uses moveTo in the workbench with a cell, an element, and a refused target", async ({
  page,
}) => {
  await ready(page, "/workbench.html?only=systems");
  const rest = await picture(page);
  const diffFrom = async (from: Buffer) =>
    (await compare(page, await picture(page), from, nothing)).different;
  expect(await diffFrom(rest)).toBe(0);

  const stage = page.getByRole("article", { name: "stage" });
  const log = page.getByRole("log");
  const moveTo = stage.getByRole("form", { name: "moveTo", exact: true });

  // Move spin-button to reel cell (0, 0).
  await moveTo.getByLabel("element").selectOption("spin-button");
  await moveTo.getByLabel("target").fill('{"column":0,"row":0}');
  await moveTo.getByRole("button").click();
  await expect(log.locator("div").first()).toContainText(
    'stage moved {"element":{"scene":"pocket-table","element":"spin-button"}}',
  );
  const atCell = await picture(page);
  expect(await diffFrom(rest)).toBeGreaterThan(1000);

  // Move spin-button to another element (win-readout).
  await moveTo.getByLabel("target").fill('{"element":"win-readout"}');
  await moveTo.getByRole("button").click();
  await expect(log.locator("div").first()).toContainText(
    'stage moved {"element":{"scene":"pocket-table","element":"spin-button"}}',
  );
  expect(await diffFrom(rest)).toBeGreaterThan(1000);
  expect(await diffFrom(atCell)).toBeGreaterThan(1000);

  // Snap returns the moved element to rest.
  await stage.getByRole("button", { name: "Snap" }).click();
  await expect(log.locator("div").first()).toContainText("stage snapped");
  expect(await diffFrom(rest)).toBe(0);

  // Wrong targets are refused in plain words.
  await moveTo.getByLabel("target").fill('{"element":"no-such-piece"}');
  await moveTo.getByRole("button").click();
  await expect(log.locator("div").first()).toContainText(
    'moveTo failed: The scene "pocket-table" has no element "no-such-piece".',
  );

  await moveTo.getByLabel("target").fill('{"column":99,"row":0}');
  await moveTo.getByRole("button").click();
  await expect(log.locator("div").first()).toContainText(
    'moveTo failed: Reel cell (99, 0) is outside the reels of "pocket-table".',
  );
});

const libraries = "/e2e/pages/workbench.html";
const cardOf = (page: Page, name: string) =>
  page.getByRole("article", { name, exact: true });
/** Loads the page again, with this value in a library's form. */
const startAgain = async (card: Locator, name: string, value: string) => {
  const form = card.getByRole("form", { name: "Start again" });
  const field = form.getByLabel(name, { exact: true });
  if (await field.evaluate((one) => one.tagName === "SELECT")) {
    await field.selectOption(value);
  } else await field.fill(value);
  await Promise.all([
    card.page().waitForEvent("load"),
    form.getByRole("button").click(),
  ]);
};
/** A difference in a color that anyone sees, of 255. */
const clearly = 100;

test("the list of libraries starts none of them", async ({ page }) => {
  await ready(page, `${libraries}?only=systems`);
  const systems = await page.getByRole("article").count();
  const empty = await picture(page);
  await ready(page, libraries);
  await expect(page.getByRole("article")).toHaveCount(systems + 6);
  // Those that cannot run too, because nothing has tried.
  for (const name of ["Readout", "Deaf", "Inner", "Both", "Lost"]) {
    const card = cardOf(page, name);
    await expect(card).toContainText("Only for this test.");
    await expect(card.getByRole("link")).toHaveText("Run it");
    await expect(card.locator("form, button, details, p")).toHaveCount(1);
  }
  const { different } = await compare(
    page,
    await picture(page),
    empty,
    nothing,
  );
  expect(different).toBe(0);
});

test("a registered library shows up and runs, from its descriptor alone", async ({
  page,
}) => {
  await ready(page, libraries);
  const readout = cardOf(page, "Readout");
  await readout.getByRole("link", { name: "Run it" }).click();
  await expect(page.getByRole("article")).toHaveCount(6);
  const changed = async (from: Buffer) =>
    (await compare(page, await picture(page), from, nothing)).largest;
  const rest = await picture(page);
  await readout.getByLabel("color").fill("#ff0000");
  await readout.getByLabel("wide").check();
  await readout.getByRole("button", { name: "tint" }).click();
  await expect(page.getByRole("log")).toContainText(
    'Readout tinted {"color":"#ff0000"}',
  );
  expect(await changed(rest)).toBeGreaterThan(clearly);
  await readout.getByRole("button", { name: "Snap" }).click();
  expect(await changed(rest)).toBe(0);

  await readout.getByText("Model").click();
  const field = readout.getByRole("form", { name: "Set shown.win" });
  await expect(field.getByRole("textbox")).toHaveValue("0");
  await field.getByRole("textbox").fill("1250");
  await field.getByRole("button").click();
  expect(await changed(rest)).toBeGreaterThan(clearly);
  await field.getByRole("textbox").fill("1250 coins");
  await field.getByRole("button").click();
  await expect(page.getByRole("log")).toContainText(
    'The field "shown.win" takes only the type money.',
  );
});

test("a library that cannot run says why", async ({ page }) => {
  for (const [name, why] of [
    ["Deaf", "smell"],
    ["Lost", "mechanaria-gone-frontend"],
  ] as const) {
    await ready(page, libraries);
    await cardOf(page, name).getByRole("link", { name: "Run it" }).click();
    await expect(cardOf(page, name).getByRole("alert")).toContainText(why);
  }
});

test("a person starts a library again on another element, with other settings", async ({
  page,
}) => {
  await ready(page, `${libraries}?only=mechanaria-readout-frontend`);
  const readout = cardOf(page, "Readout");
  const form = readout.getByRole("form", { name: "Start again" });
  const chosen = form.getByLabel("root").locator("option:checked");
  await expect(chosen).toHaveText("balance-readout");
  await startAgain(readout, "root", "win-readout");
  await expect(chosen).toHaveText("win-readout");

  const rest = await picture(page);
  await readout.getByLabel("color").fill("#ff0000");
  await readout.getByLabel("wide").check();
  await readout.getByRole("button", { name: "tint" }).click();
  await expect(page.getByRole("log")).toContainText("Readout tinted");
  const tinted = await picture(page);
  // Only the plate of the win is red. It is 890 to 1130 across, in a scene of 1600.
  const { width = 0 } = (await page.locator("canvas").boundingBox()) ?? {};
  const scale = width / 1600;
  const plate = {
    x: 880 * scale,
    y: 720 * scale,
    width: 260 * scale,
    height: 110 * scale,
  };
  const all = await compare(page, tinted, rest, nothing);
  expect(all.largest).toBeGreaterThan(clearly);
  expect((await compare(page, tinted, rest, plate)).largest).toBe(0);

  await startAgain(readout, "look", "#000000");
  await expect(chosen).toHaveText("win-readout");
  await expect(form.getByLabel("look")).toHaveValue("#000000");
  expect(
    (await compare(page, await picture(page), rest, nothing)).largest,
  ).toBeGreaterThan(clearly);
});

test("choices that the address has wrong are refused, and can be changed", async ({
  page,
}) => {
  const alone = `${libraries}?only=mechanaria-readout-frontend`;
  const wrong = {
    references: { root: { scene: "pocket-table", element: "x" } },
  };
  await ready(
    page,
    `${alone}&mechanaria-readout-frontend=${JSON.stringify(wrong)}`,
  );
  const readout = cardOf(page, "Readout");
  const works = async () => {
    await expect(readout.getByRole("button", { name: "tint" })).toBeVisible();
    await expect(readout.getByRole("alert")).toHaveCount(0);
  };
  await expect(readout.getByRole("alert")).toContainText('no element "x"');
  await startAgain(readout, "root", "win-readout");
  await works();
  await ready(page, `${alone}&mechanaria-readout-frontend=oops`);
  await expect(readout.getByRole("alert")).toContainText("JSON");
  await startAgain(readout, "root", "win-readout");
  await works();
});

test("a group runs with its own triggers, on an element for each module", async ({
  page,
}) => {
  await ready(page, libraries);
  await cardOf(page, "Both").getByRole("link", { name: "Run it" }).click();
  await expect(page.getByRole("article")).toHaveCount(6);
  const both = cardOf(page, "Both");
  const form = both.getByRole("form", { name: "Start again" });
  const rootOf = (name: string) =>
    form.getByLabel(name, { exact: true }).locator("option:checked");
  await expect(rootOf("left.root")).toHaveText("balance-readout");
  await expect(rootOf("right.deep.root")).toHaveText("bet-readout");

  const log = page.getByRole("log");
  const rest = await picture(page);
  await both.getByRole("button", { name: "flash" }).click();
  await expect(log).toContainText("Both flashed");
  await expect(log).toContainText('Both tinted {"color":"#ff0000"}');
  const changed = async () =>
    (await compare(page, await picture(page), rest, nothing)).largest;
  expect(await changed()).toBeGreaterThan(clearly);
  await both.getByRole("button", { name: "Snap" }).click();
  expect(await changed()).toBe(0);

  await both.getByRole("link", { name: "every library" }).click();
  await expect(cardOf(page, "Readout")).toBeVisible();
});

test("a person sends a recorded round to a group, event by event or whole", async ({
  page,
}) => {
  await ready(page, `${libraries}?only=mechanaria-both-frontend`);
  const both = cardOf(page, "Both");
  const log = page.getByRole("log");
  const round = both.getByRole("form", { name: "Send a round" });
  const next = round.getByRole("button", { name: "Next event" });
  const whole = round.getByRole("button", { name: "Whole round" });
  const counted = both.getByLabel("counted.win", { exact: true });
  await both.getByText("Model").click();

  await next.click();
  await expect(log.locator("div").first()).toHaveText(
    "Both event 1 of 12: round-started",
  );
  await whole.click();
  await expect(log).toContainText("Both the round has ended");
  await expect(log).toContainText(
    "event 8 of 12: grid-revealed, which claims 1 more",
  );
  await expect(log).not.toContainText("event 9 of 12");
  await expect(log.getByText("event 1 of 12")).toHaveCount(1);
  // Two awards of two bets and of one, in minor units.
  await expect(counted).toHaveValue("300");

  await round.getByLabel("bet").fill("250");
  await whole.click();
  await expect(counted).toHaveValue("750");
  await round.getByLabel("round").selectOption("loss");
  await whole.click();
  await expect(counted).toHaveValue("0");
});

test("a snap in the middle of a round cuts one event short, and the next can follow", async ({
  page,
}) => {
  await ready(page, `${libraries}?only=mechanaria-both-frontend`);
  const both = cardOf(page, "Both");
  await startAgain(both, "time", "60000");
  const log = page.getByRole("log");
  const latest = log.locator("div").first();
  const next = both.getByRole("button", { name: "Next event" });
  const snap = both.getByRole("button", { name: "Snap" });
  await both.getByText("Model").click();

  await both.getByRole("button", { name: "Whole round" }).click();
  await expect(latest).toHaveText("Both event 10 of 12: award-applied");
  await expect(next).toBeDisabled();
  await snap.click();
  await expect(log).toContainText("Both cut short: award-applied");
  await expect(next).toBeEnabled();
  await expect(both.getByLabel("counted.win", { exact: true })).toHaveValue(
    "200",
  );
  await next.click();
  await expect(latest).toHaveText("Both event 11 of 12: award-applied");
  await snap.click();
  await expect(next).toBeEnabled();
  await next.click();
  await expect(latest).toHaveText("Both the round has ended");
});

test("the workbench fits a phone, with any text", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  for (const address of [
    "/workbench.html",
    "/workbench.html?only=mechanaria-reel-set-frontend",
    libraries,
    `${libraries}?only=mechanaria-wordy-frontend`,
  ]) {
    await ready(page, address);
    for (const model of await page.getByText("Model").all()) {
      await model.click();
    }
    expect([address, await overflow()]).toEqual([address, 0]);
  }
  await page.getByRole("article", { name: "clock" }).scrollIntoViewIfNeeded();
  await expect(page.locator("canvas")).toBeInViewport();
});
