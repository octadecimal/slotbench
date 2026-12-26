import { expect, test } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { localD1 } from "../scripts/local-database.ts";

const SUCCESS = "Thanks. You’re on the list.";
const INVALID = "Enter a valid email address.";
const RETRY = "That didn’t go through. Please try again.";

function storedEmails(): string[] {
  const output = localD1(["raw"], ["--sql", "SELECT email FROM signups ORDER BY email"]);
  return [...output.matchAll(/[^"\s]+@[^"\s]+/g)].map(([email]) => email);
}

/** Collects everything that should never happen on this page. */
function watch(page: Page, baseURL: string) {
  const problems: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") problems.push(`console: ${message.text()}`);
  });
  page.on("pageerror", (error) => problems.push(`error: ${error.message}`));
  page.on("requestfailed", (request) => problems.push(`failed: ${request.url()}`));
  page.on("response", (response) => {
    if (response.status() >= 400) problems.push(`${response.status()}: ${response.url()}`);
  });
  page.on("request", (request) => {
    if (new URL(request.url()).origin !== baseURL) problems.push(`third party: ${request.url()}`);
  });
  return problems;
}

const centre = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error("not visible");
  return box.y + box.height / 2;
};

for (const [name, formIndex] of [
  ["hero", 0],
  ["closing", 1],
] as const) {
  test(`${name} form: from page load to a stored signup`, async ({ page, baseURL }) => {
    const problems = watch(page, baseURL!);
    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();

    // The three marks stop on the payline.
    await page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));
    const payline = await centre(page.locator(".payline"));
    for (const mark of ["Emotiona", "Slotbench", "Scenaria"]) {
      const image = page.locator(`.cell.win img[alt="${mark}"]`);
      expect(Math.abs((await centre(image)) - payline)).toBeLessThan(2);
      expect(await image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    }
    expect(
      await page.evaluate(() => [...document.fonts].map((f) => `${f.family} ${f.weight} ${f.status}`)),
    ).toEqual(["Outfit 400 loaded", "Outfit 500 loaded", "Outfit 600 loaded"]);

    const form = page.locator("form.signup").nth(formIndex);
    const input = form.getByLabel("Email address");
    const button = form.getByRole("button");
    const message = form.getByRole("status");
    await expect(form.locator('[name="company"]')).toBeHidden();
    await expect(input).toHaveAttribute("maxlength", "254");
    // Exposed while empty, so that screen readers announce later changes to it.
    await expect(message).toHaveCount(1);
    await expect(message).toBeEmpty();

    // An invalid address stays in the browser.
    await input.fill("not-an-address");
    await button.click();
    await expect(message).toHaveText(INVALID);
    await expect(message).toHaveCSS("color", "rgb(255, 138, 43)");
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveAccessibleDescription(INVALID);
    await expect(button).toHaveText("Get early access");
    expect(problems).toEqual([]);

    // A failed request keeps the form and offers another try.
    const email = `${name}@studio.com`;
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/signup", async (route) => {
      await held;
      await route.abort();
    });
    await input.fill(email);
    await button.click();
    await expect(button).toHaveText("Sending…");
    await expect(button).toBeDisabled();
    await expect(message).toBeEmpty();
    await expect(input).not.toHaveAttribute("aria-invalid");
    await expect(input).not.toHaveAttribute("aria-describedby");
    release();
    await expect(message).toHaveText(RETRY);
    await expect(message).toHaveCSS("color", "rgb(255, 138, 43)");
    await expect(button).toBeEnabled();
    await expect(button).toHaveText("Get early access");
    await expect(input).toHaveValue(email);
    await page.unroute("**/api/signup");
    expect(storedEmails()).not.toContain(email);
    problems.length = 0; // The aborted request above is expected.

    // The retry goes through, sent from the keyboard, where focus would show a ring.
    await input.press("Enter");
    await expect(message).toHaveText(SUCCESS);
    await expect(message).toHaveCSS("color", "rgb(104, 229, 202)");
    await expect(input).toBeHidden();
    await expect(button).toBeHidden();
    await expect(message).toBeFocused();
    await expect(message).toHaveCSS("outline-style", "none");
    expect(storedEmails()).toContain(email);
    expect(problems).toEqual([]);
  });
}

test("server answers are shown as the right message", async ({ page }) => {
  await page.goto("/");
  const form = page.locator("form.signup").first();
  const message = form.getByRole("status");

  // Browsers accept this address; the API does not.
  await form.getByLabel("Email address").fill("ada@studio");
  await form.getByRole("button").click();
  await expect(message).toHaveText(INVALID);
  await expect(form.getByLabel("Email address")).toBeFocused();
  await expect(form.getByLabel("Email address")).toHaveAccessibleDescription(INVALID);

  await page.route("**/api/signup", (route) =>
    route.fulfill({ status: 500, json: { ok: false, error: "server_error" } }),
  );
  await form.getByLabel("Email address").fill("ada@studio.com");
  await form.getByRole("button").click();
  await expect(message).toHaveText(RETRY);
});

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  test("the form stores the address and the page confirms it", async ({ page }) => {
    await page.goto("/");
    const form = page.locator("form.signup").first();
    await form.getByLabel("Email address").fill("noscript@studio.com");
    await form.getByRole("button").click();

    await expect(page).toHaveURL(/\/\?joined=1#access$/);
    const closing = page.locator("#access");
    await expect(closing.getByText(SUCCESS)).toBeVisible();
    await expect(closing.getByRole("button")).toBeHidden();
    expect(storedEmails()).toContain("noscript@studio.com");
  });
});

test("reduced motion shows the marks at rest", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  const payline = await centre(page.locator(".payline"));
  const reels = page.locator(".reel");
  await expect(reels.locator(".win img")).toHaveCount(3);
  for (const [index, [winner, waiting]] of ([
    ["Emotiona", null], ["Slotbench", "Mechanaria"], ["Scenaria", "Animatica"],
  ] as const).entries()) {
    const reel = reels.nth(index);
    const winnerY = await centre(reel.locator(`.win img[alt="${winner}"]`));
    expect(Math.abs(winnerY - payline)).toBeLessThan(2);
    if (waiting === null) continue;

    const next = reel.locator(`.cell.next img[alt="${waiting}"]`);
    await expect(next).toHaveCSS("opacity", "0.5");
    expect(await next.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    const tile = (await next.boundingBox())!;
    const reelBox = (await reel.boundingBox())!;
    expect(winnerY - (await centre(next))).toBeCloseTo(tile.height + 12, 0);
    expect(tile.x).toBeCloseTo(reelBox.x, 0);
    expect(tile.y).toBeGreaterThanOrEqual(reelBox.y - 1);
  }
  await expect(page.locator(".window")).toHaveAccessibleName(/Animatica and Mechanaria waiting .*above/);
  await expect(page.getByText(/Motion and the engine are next up/)).toBeVisible();
});

test("the suite shows both upcoming products as in development", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".lede")).toContainText("with Animatica for motion and Mechanaria, the engine that runs the game, on the way");

  const suite = page.locator("#suite");
  await expect(suite.getByRole("heading", { level: 2 })).toHaveText("Three applications. One engine. One game.");
  await expect(suite.getByRole("heading", { level: 3 })).toHaveText(["Emotiona", "Scenaria", "Animatica", "Mechanaria"]);
  await expect(suite.getByRole("link")).toHaveCount(2);

  for (const [name, tag] of [["Animatica", "Motion"], ["Mechanaria", "Engine"]] as const) {
    const card = suite.locator(".studio").filter({ has: page.getByRole("heading", { name, exact: true }) });
    await expect(card.getByText(tag, { exact: true })).toBeVisible();
    await expect(card.getByText("In development", { exact: true })).toBeVisible();
    await expect(card.locator("a, button, [tabindex], [role]")).toHaveCount(0);
    expect(await card.evaluate((element) => element.closest("a"))).toBeNull();
    const mark = card.locator("img");
    await expect(mark).toHaveAttribute("alt", "");
    expect(await mark.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  }
});

test("the workflow gives motion its own step before the engine", async ({ page }) => {
  await page.goto("/");
  const how = page.locator("#how");
  await expect(how.getByRole("heading", { level: 2 })).toHaveText("From an idea to a game people love to play.");
  await expect(how.locator(".sub")).toHaveText(
    "Fine-tuned math, striking visuals, fluid motion and smooth mechanics. Each step hands its work to the next, so nothing gets rebuilt along the way.",
  );
  await expect(how.getByRole("heading", { level: 3 })).toHaveText([
    "Start with an idea", "Shape the math", "Direct the scene", "Bring it to life", "Run the game",
  ]);
  await expect(how.getByText("Animatica gives the artwork motion. In development.")).toBeVisible();
  await expect(how.getByText("Mechanaria plays it for real. In development.")).toBeVisible();
});

test("the cards keep the art below the copy and the workflow adapts to the viewport", async ({ page }) => {
  await page.goto("/");
  const rowSizes = (tops: number[]) => [...new Set(tops)].map((top) => tops.filter((y) => y === top).length);
  for (const width of [390, 599, 600, 639, 640, 768, 960, 999, 1000, 1120, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    const cards = await page.locator(".studio").evaluateAll((cards) =>
      cards.map((card) => {
        const status = card.querySelector(".go");
        const artwork = card.querySelector(".art");
        if (!status || !artwork) throw new Error("Missing card status or artwork");
        return {
          top: card.getBoundingClientRect().top,
          clearance: artwork.getBoundingClientRect().top - status.getBoundingClientRect().bottom,
        };
      }),
    );
    expect(rowSizes(cards.map(({ top }) => top)), `cards at ${width}px`).toEqual(width < 640 ? [1, 1, 1, 1] : [2, 2]);
    for (const card of cards) expect(card.clearance, `art clearance at ${width}px`).toBeGreaterThanOrEqual(0);

    const steps = await page.locator(".flow .step").evaluateAll((steps) =>
      steps.map((step) => step.getBoundingClientRect().top),
    );
    expect(rowSizes(steps), `steps at ${width}px`).toEqual(width < 600 ? [1, 1, 1, 1, 1] : width < 1000 ? [1, 2, 2] : [5]);
  }
});

test("keyboard focus shows a ring and keeps each control's own shape", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce", forcedColors: "active" });
  await page.goto("/");
  const controls = page.locator(".sb a, .sb button, .sb input:not([hidden])");
  const radii = () =>
    controls.evaluateAll((all) => all.map((control) => getComputedStyle(control).borderRadius));
  const atRest = await radii();
  expect(atRest).toHaveLength(13);

  for (const [index, radius] of atRest.entries()) {
    await page.keyboard.press("Tab");
    const control = controls.nth(index);
    await expect(control).toBeFocused();
    // Only plain text links, which have no shape of their own, get a rounded ring.
    await expect(control).toHaveCSS("border-radius", radius === "0px" ? "6px" : radius);
    // Forced colours draw even a transparent outline, so every control has one.
    await expect(control).toHaveCSS("outline-style", "solid");
    await expect(control).toHaveCSS("outline-width", "2px");
  }
});

test("artwork is named once or hidden from assistive technology", async ({ page }) => {
  await page.goto("/");
  const header = page.getByRole("banner");
  await expect(header.getByRole("link", { name: "Slotbench home", exact: true })).toHaveCount(1);
  await expect(header.getByRole("img", { name: "Slotbench", exact: true })).toHaveCount(1);
  await expect(page.locator('svg:not([aria-hidden="true"])')).toHaveCount(1);
});
