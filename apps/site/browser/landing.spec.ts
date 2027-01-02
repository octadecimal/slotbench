import { expect, test } from "@playwright/test";
import type { Locator } from "@playwright/test";
import { localD1 } from "../scripts/local-database.ts";
import { paths, watch } from "./support.ts";

const SUCCESS = "Thanks. You’re on the list.";
const INVALID = "Enter a valid email address.";
const RETRY = "That didn’t go through. Please try again.";
const AUTHOR_URL = "https://www.octadecimal.com";
const INQUIRIES_URL = "mailto:info@slotbench.com";
const TEASER_URL = "https://www.youtube.com/watch?v=-6zRWLNsdxs";
const TEASER_EMBED = "https://www.youtube-nocookie.com/embed/-6zRWLNsdxs?autoplay=1&playsinline=1&rel=0";

function storedEmails(): string[] {
  const output = localD1(["raw"], ["--sql", "SELECT email FROM signups ORDER BY email"]);
  return [...output.matchAll(/[^"\s]+@[^"\s]+/g)].map(([email]) => email);
}

const centre = async (locator: Locator) => {
  const box = await locator.boundingBox();
  if (!box) throw new Error("not visible");
  return box.y + box.height / 2;
};

for (const width of [320, 390]) {
  test(`home footer fits one navigation row at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    await page.evaluate(() => document.fonts.ready.then(() => undefined));

    const footer = page.locator("footer");
    const navigation = footer.locator(".links");
    const links = navigation.locator("a");
    await expect(links).toHaveCount(5);
    const bounds = await navigation.evaluate((nav) => {
      const navBox = nav.getBoundingClientRect();
      const wrapBox = nav.parentElement!.getBoundingClientRect();
      const linkBoxes = [...nav.querySelectorAll("a")].map((link) => link.getBoundingClientRect());
      return {
        navLeft: navBox.left,
        navRight: navBox.right,
        wrapLeft: wrapBox.left,
        wrapRight: wrapBox.right,
        links: linkBoxes.map(({ left, right, y }) => ({ left, right, y })),
      };
    });
    expect(bounds.links.every(({ y }) => Math.abs(y - bounds.links[0]!.y) < 1)).toBe(true);
    expect(bounds.links[0]!.left).toBeGreaterThanOrEqual(bounds.navLeft);
    expect(bounds.links.at(-1)!.right).toBeLessThanOrEqual(bounds.navRight);
    expect(bounds.navLeft).toBeGreaterThanOrEqual(bounds.wrapLeft);
    expect(bounds.navRight).toBeLessThanOrEqual(bounds.wrapRight);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  });
}

test("home heading, eyebrow, cards and footer links are correct", async ({ page }) => {
  await page.goto("/");
  await expect(page.locator(".hero .eyebrow")).toHaveText("Invite-only early access begins Q1 2027");
  await expect(page.getByRole("heading", { name: "Four applications. One engine. One game." })).toBeVisible();
  await expect(page.locator('.card[data-product="emotiona"] .pill')).toHaveText("Private early access");
  for (const id of ["scenaria", "animatica", "mechanaria"]) {
    await expect(page.locator(`.card[data-product="${id}"] .pill`)).toHaveText("In development");
  }
  const footer = page.locator("footer");
  const author = footer.getByRole("link", { name: "Dylan Heyes" });
  await expect(author).toHaveAttribute("href", AUTHOR_URL);
  await expect(footer.locator(`a[href="${AUTHOR_URL}"]`)).toHaveCount(1);
  await expect(footer).toContainText("Inquiries: info@slotbench.com");
  await expect(footer.getByRole("link", { name: "info@slotbench.com" })).toHaveAttribute("href", INQUIRIES_URL);
  await expect(footer.locator(`a[href="${INQUIRIES_URL}"]`)).toHaveCount(1);
});

for (const [name, formIndex] of [
  ["hero", 0],
  ["closing", 1],
] as const) {
  test(`${name} form: from page load to a stored signup`, async ({ page, baseURL, browserName }) => {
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
    const email = `${name}-${browserName}@studio.com`;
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


for (const path of paths.slice(1)) {
  test(path + " stores a signup and shows the product confirmation", async ({ page, browserName }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await page.locator('.card[href="'+path+'"]').click();
    await expect(page).toHaveURL(new RegExp(path + "$"));
    const form = page.locator("#access form.signup");
    const input = form.getByLabel("Email address");
    await input.fill("invalid");
    await form.getByRole("button").click();
    await expect(form.getByRole("status")).toHaveCSS("color", "rgb(255, 138, 43)");
    await expect(input).toBeFocused();

    const email = path.slice(1) + "-" + browserName + "@studio.com";
    await input.fill(email);
    await input.press("Enter");
    await expect(form.getByRole("status")).toHaveText(SUCCESS);
    await expect(form.getByRole("status")).toBeFocused();
    await expect(input).toBeHidden();
    expect(storedEmails()).toContain(email);
  });
}

test.describe("without JavaScript", () => {
  test.use({ javaScriptEnabled: false });

  for (const path of paths) {
    test(path + " posts to the Worker and shows home confirmation", async ({ page, browserName }) => {
      await page.goto(path);
      if (path === "/") {
        await expect(page.locator("#teaser .play")).toHaveAttribute("href", TEASER_URL);
        await expect(page.locator("#teaser .caption a")).toHaveAttribute("href", TEASER_URL);
      } else {
        await expect(page.locator(".plain")).toBeVisible();
        await expect(page.locator(".tabs")).toBeHidden();
        await expect(page.locator("video")).not.toHaveAttribute("src");
        await expect(page.locator("video")).not.toHaveAttribute("controls");
      }
      const form = page.locator("#access form.signup");
      const email = (path.slice(1) || "home") + "-noscript-" + browserName + "@studio.com";
      await form.getByLabel("Email address").fill(email);
      await form.getByRole("button").click();
      await expect(page).toHaveURL(/\/\?joined=1#access$/);
      const closing = page.locator("#access form.signup");
      await expect(closing.getByRole("status")).toHaveText(SUCCESS);
      await expect(closing.getByRole("button")).toBeHidden();
      expect(storedEmails()).toContain(email);
    });
  }
});

test("old anchors, metadata, product statuses and link targets", async ({ page }) => {
  await page.goto("/#suite");
  await expect(page.locator("#suite")).toBeInViewport();
  await expect(page.locator("#why, #how")).toHaveCount(0);
  await expect(page.locator("#suite .card")).toHaveCount(4);
  await page.goto("/#access");
  await expect(page.locator("#access")).toBeInViewport();

  const titles = [
    "Slotbench: the workbench for next-generation slot games",
    "Emotiona: math for slot games | Slotbench",
    "Scenaria: visuals for slot games | Slotbench",
    "Animatica: motion for slot games | Slotbench",
    "Mechanaria: engine for slot games | Slotbench",
  ];
  const external = ["https://emotiona.app", "https://www.scenaria.app"];
  const descriptions = new Set<string>();
  for (const [index, path] of paths.entries()) {
    await page.goto(path);
    await expect(page).toHaveTitle(titles[index]!);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute("href", "https://slotbench.com" + path);
    await expect(page.locator('meta[property="og:url"]')).toHaveAttribute("content", "https://slotbench.com" + path);
    await expect(page.locator('meta[property="og:title"]')).toHaveAttribute("content", titles[index]!);
    await expect(page.locator('meta[name="twitter:title"]')).toHaveAttribute("content", titles[index]!);
    const description = await page.locator('meta[name="description"]').getAttribute("content");
    expect(description).toBeTruthy();
    descriptions.add(description!);
    await expect(page.locator('meta[property="og:description"]')).toHaveAttribute("content", description!);
    await expect(page.locator('meta[name="robots"]')).toHaveCount(0);
    const links = await page.locator("a").evaluateAll((anchors) => anchors.map((a) => a.getAttribute("href")));
    const allowed = [...paths, ...external, AUTHOR_URL, INQUIRIES_URL, "#suite", "#access", ...(path === "/" ? [TEASER_URL] : [])];
    for (const link of links) {
      expect(allowed).toContain(link);
    }
    const targets = await page.locator("a[href]").evaluateAll((anchors) => anchors.map((anchor) => ({
      href: anchor.getAttribute("href"),
      target: anchor.getAttribute("target"),
      rel: anchor.getAttribute("rel"),
    })));
    for (const link of targets) {
      if (link.href?.startsWith("https://") && !link.href.startsWith("https://slotbench.com/")) {
        expect(link.target, link.href).toBe("_blank");
        expect(link.rel?.split(/\s+/), link.href).toContain("noopener");
      } else {
        expect(link.target, link.href ?? "missing href").toBeNull();
      }
    }
    await expect(page.locator(`footer a[href="${INQUIRIES_URL}"]`)).toHaveCount(1);
    await expect(page.locator("footer")).toContainText("Inquiries: info@slotbench.com");
    await page.locator(".signin summary").click();
    await expect(page.locator(".signin a")).toHaveCount(2);
    await expect(page.locator(".signin .shut small")).toHaveText(["Not open yet", "Not open yet"]);
    await page.keyboard.press("Escape");
    await expect(page.locator(".signin")).not.toHaveAttribute("open");
    if (!index) continue;
    const intro = page.locator(".intro");
    await expect(intro.locator(".pill")).toHaveText(index === 1 ? "Private early access" : "In development");
    await expect(intro.locator(".btn.go")).toHaveText(index === 1 ? "Ask for a place" : "Tell me when it opens");
    if (index < 3) {
      await expect(intro.locator(".quiet")).toHaveAttribute("href", external[index - 1]!);
      await expect(page.locator(`footer a[href="${external[index - 1]!}"]`)).toHaveCount(1);
    } else {
      await expect(intro.getByRole("link")).toHaveText("Tell me when it opens");
      await expect(intro.locator(".quiet")).toHaveCount(0);
    }
  }
  expect(descriptions.size).toBe(paths.length);
});

test("pages fit at four widths and keyboard focus is visible", async ({ page, browserName }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const path of paths) {
    await page.goto(path);
    for (const width of [320, 390, 768, 1440]) {
      await page.setViewportSize({ width, height: 884 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth), path + " at " + width).toBe(width);
    }
    await page.keyboard.press("Tab");
    // WebKit's default tab order skips links and reaches the menu first.
    const first = browserName === "webkit" ? page.locator(".signin summary") : page.getByRole("link", { name: "Slotbench home" });
    await expect(first).toBeFocused();
    await expect(first).toHaveCSS("outline-style", "solid");
    await expect(first).toHaveCSS("outline-width", "2px");
  }
});

test("teaser loads no off-site request until Play, then embeds YouTube at stable size", async ({ page, baseURL }) => {
  const problems = watch(page, baseURL!);
  const embedRequests: string[] = [];
  await page.route("https://www.youtube-nocookie.com/**", (route) => {
    embedRequests.push(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>Stubbed player</title>",
    });
  });

  await page.goto("/");
  await expect(page.locator("#teaser")).toBeVisible();
  const playButton = page.locator("#teaser button.play");
  await expect(playButton).toBeVisible();
  await expect(playButton).toHaveAccessibleName("Play the teaser");
  await expect(page.locator("#teaser iframe")).toHaveCount(0);
  expect(embedRequests).toEqual([]);
  expect(problems).toEqual([]);

  const watchLink = page.locator("#teaser .caption a");
  await expect(watchLink).toHaveAttribute("href", TEASER_URL);
  await expect(watchLink).toHaveAttribute("target", "_blank");

  const heightsBefore = new Map<number, number>();
  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const box = await playButton.boundingBox();
    expect(box, `play button box at ${width}`).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(200);
    expect(box!.height).toBeGreaterThanOrEqual(200);
    heightsBefore.set(width, await page.evaluate(() => document.documentElement.scrollHeight));
  }

  await playButton.click();

  const frame = page.locator("#teaser iframe");
  await expect(frame).toHaveCount(1);
  await expect(frame).toHaveAttribute("src", TEASER_EMBED);
  await expect(frame).toHaveAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  await expect(frame).toHaveAttribute("title", "Slotbench teaser, YouTube player");
  await expect(frame).toBeFocused();
  await expect(watchLink).toBeVisible();
  expect(embedRequests).toEqual([TEASER_EMBED]);
  expect(problems).toEqual([`third party: ${TEASER_EMBED}`]);

  for (const width of [320, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    const box = await frame.boundingBox();
    expect(box, `iframe box at ${width}`).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(200);
    expect(box!.height).toBeGreaterThanOrEqual(200);
    expect(await page.evaluate(() => document.documentElement.scrollHeight), `height at ${width}`).toBe(heightsBefore.get(width));
    expect(await page.evaluate(() => document.documentElement.scrollWidth), `scrollWidth at ${width}`).toBe(width);
  }
});
