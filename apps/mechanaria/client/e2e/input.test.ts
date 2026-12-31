import { expect, test, type Page } from "@playwright/test";
import type {} from "./pages/input.ts";

// In the middle of each element, in a window of the scene's size.
const spin = [1330, 758] as const;
const more = [791, 770] as const;
const nowhere = [800, 300] as const;

test.beforeEach(async ({ page }) => {
  await page.goto("/e2e/pages/input.html");
  await expect(page).toHaveTitle("Ready");
});

/** What the buttons heard since the last time. */
const heard = (page: Page) => page.evaluate(() => window.heard.splice(0));
const pressed = ["spin down", "spin up", "spin pressed"];
const givenUp = ["spin down", "spin up"];

test("a press starts and ends on one element", async ({ page }) => {
  const { mouse } = page;
  await mouse.click(...spin);
  expect(await heard(page)).toEqual(pressed);
  await mouse.click(...nowhere);
  await mouse.click(...spin, { button: "right" });
  expect(await heard(page)).toEqual([]);

  await mouse.move(...spin);
  await mouse.down();
  await mouse.move(...more);
  await mouse.up();
  expect(await heard(page)).toEqual(givenUp);
  // It has slid off, so it is over, also when it comes back.
  await mouse.move(...spin);
  await mouse.down();
  await mouse.move(...nowhere);
  await mouse.move(...spin);
  await mouse.up();
  expect(await heard(page)).toEqual(givenUp);
  await mouse.move(...nowhere);
  await mouse.down();
  await mouse.move(...spin);
  await mouse.up();
  expect(await heard(page)).toEqual([]);
});

test("a press goes to the button in front, also when that one is off", async ({
  page,
}) => {
  await page.evaluate(() => window.moveButton("less", 332, 0));
  await page.mouse.click(...more);
  expect(await heard(page)).toEqual(["less down", "less up", "less pressed"]);
  await page.evaluate(() => window.setButton("less", false));
  await page.mouse.click(...more);
  expect(await heard(page)).toEqual([]);
});

test("a press is over when its own mouse button is let go", async ({
  page,
}) => {
  const { mouse } = page;
  const both = async (letGoAt: readonly [number, number]) => {
    await mouse.move(...spin);
    await mouse.down();
    await mouse.down({ button: "right" });
    expect(await heard(page)).toEqual(["spin down"]);
    await mouse.move(...letGoAt);
    await mouse.up();
  };
  await both(spin);
  expect(await heard(page)).toEqual(["spin up", "spin pressed"]);
  await mouse.up({ button: "right" });
  expect(await heard(page)).toEqual([]);
  await both(nowhere);
  await mouse.move(...spin);
  await mouse.up({ button: "right" });
  expect(await heard(page)).toEqual(["spin up"]);
});

test("a button that is off hears nothing, and going off ends its press", async ({
  page,
}) => {
  await page.mouse.move(...spin);
  await page.mouse.down();
  await page.evaluate(() => {
    window.setButton("spin", false);
    window.setButton("spin", true);
  });
  await page.mouse.up();
  expect(await heard(page)).toEqual(givenUp);
  await page.evaluate(() => window.setButton("spin", false));
  await page.mouse.click(...spin);
  await page.getByRole("button", { name: "spin" }).press("Enter");
  expect(await heard(page)).toEqual([]);
});

test.describe("with fingers", () => {
  test.use({ hasTouch: true });

  test("a tap is a press, and a second finger is not", async ({ page }) => {
    await page.touchscreen.tap(...spin);
    expect(await heard(page)).toEqual(pressed);

    const touches = await page.context().newCDPSession(page);
    const send = (
      type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
      ...points: (readonly [number, number])[]
    ) =>
      touches.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    await send("touchStart", spin);
    await send("touchStart", spin, more);
    await send("touchEnd", spin);
    await send("touchEnd");
    expect(await heard(page)).toEqual(pressed);
    // The first finger is on no button.
    await send("touchStart", nowhere);
    await send("touchStart", nowhere, spin);
    await send("touchEnd", nowhere);
    await send("touchEnd");
    expect(await heard(page)).toEqual([]);
    // The browser takes the finger, as for a gesture of its own.
    await send("touchStart", spin);
    await send("touchCancel");
    // The browser may say that it is done before the page has heard of it.
    await page.waitForFunction(() => window.heard.includes("spin up"));
    expect(await heard(page)).toEqual(givenUp);
  });
});

test("Space means spin once while it is held, and does nothing else", async ({
  page,
}) => {
  const { keyboard } = page;
  await page.evaluate(() => {
    document.body.classList.remove("game");
    document.body.style.height = "5000px";
    document
      .querySelector("body > button")
      ?.addEventListener("click", () => window.heard.push("menu"));
  });
  await keyboard.down("Space");
  await keyboard.down("Space");
  await keyboard.down("Space");
  await keyboard.up("Space");
  expect(await heard(page)).toEqual(["spinPressed"]);
  await keyboard.press("Space");
  expect(await heard(page)).toEqual(["spinPressed"]);
  // A smooth scroll would take a moment.
  await page.waitForTimeout(200);
  expect(await page.evaluate(() => scrollY)).toBe(0);
  // A focused page button keeps its own Space and Enter; blurring returns Space to spin.
  const menu = page.getByRole("button", { name: "Menu" });
  await menu.click();
  await keyboard.press("Space");
  await keyboard.press("Enter");
  expect(await heard(page)).toEqual(["menu", "menu", "menu"]);
  await menu.evaluate((el: HTMLElement) => el.blur());
  await keyboard.press("Space");
  expect(await heard(page)).toEqual(["spinPressed"]);
  // With another key it is no spin, and still presses nothing.
  for (const other of ["Shift", "Control", "Alt", "Meta"]) {
    await keyboard.press(`${other}+Space`);
  }
  expect(await heard(page)).toEqual([]);
});

test("Space is a space where a person writes", async ({ page }) => {
  const chat = page.getByRole("textbox", { name: "Chat" });
  await chat.focus();
  await page.keyboard.type("a b");
  await expect(chat).toHaveValue("a b");
  expect(await heard(page)).toEqual([]);
});

test("the page has a button for each element, for the keyboard and screen readers", async ({
  page,
}) => {
  const { keyboard } = page;
  await keyboard.press("Tab");
  const button = page.getByRole("button", { name: "spin" });
  await expect(button).toBeFocused();
  const { width = 0 } = (await button.boundingBox()) ?? {};
  expect(width).toBeGreaterThan(30);
  await keyboard.press("Space");
  expect(await heard(page)).toEqual(["spin pressed"]);
  await keyboard.down("Enter");
  await keyboard.down("Enter");
  await keyboard.up("Enter");
  await keyboard.down("Space");
  await keyboard.down("Space");
  await keyboard.up("Space");
  expect(await heard(page)).toEqual(["spin pressed", "spin pressed"]);

  await page.evaluate(() => window.setButton("spin", false));
  await expect(button).toBeFocused();
  await expect(button).toBeDisabled();
  await keyboard.press("Space");
  expect(await heard(page)).toEqual([]);
  await keyboard.press("Tab");
  await keyboard.press("Enter");
  expect(await heard(page)).toEqual(["more pressed"]);
  expect((await button.boundingBox())?.width).toBeLessThan(2);
});

test("what a key on a page button means is decided when it goes down", async ({
  page,
}) => {
  const { keyboard } = page;
  const button = page.getByRole("button", { name: "spin" });
  await button.focus();
  for (const key of ["Space", "Enter"]) {
    await keyboard.down(key);
    expect(await heard(page)).toEqual(["spin pressed"]);
    await keyboard.up(key);
    expect(await heard(page)).toEqual([]);
    // It went down too early.
    await page.evaluate(() => window.setButton("spin", false));
    await keyboard.down(key);
    await page.evaluate(() => window.setButton("spin", true));
    await keyboard.down(key);
    await keyboard.up(key);
    expect(await heard(page)).toEqual([]);
    for (const other of ["Shift", "Control", "Alt", "Meta"]) {
      await keyboard.press(`${other}+${key}`);
    }
    expect(await heard(page)).toEqual([]);
  }
  // A screen reader sends only a click.
  await button.evaluate((one: HTMLElement) => one.click());
  expect(await heard(page)).toEqual(["spin pressed"]);
});

test("a page that loses the focus drops what is held", async ({ page }) => {
  await page.mouse.move(...spin);
  await page.mouse.down();
  await page.keyboard.down("Space");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.mouse.up();
  expect(await heard(page)).toEqual(["spin down", "spinPressed", "spin up"]);
  // It is still down, and repeats when the page has the focus again.
  await page.keyboard.down("Space");
  expect(await heard(page)).toEqual([]);
  await page.keyboard.up("Space");
  await page.keyboard.press("Space");
  expect(await heard(page)).toEqual(["spinPressed"]);
});

test("an input that was stopped hears nothing", async ({ page }) => {
  await page.evaluate(() => {
    window.stopInput();
    window.stopInput();
  });
  await page.mouse.click(...spin);
  await page.keyboard.press("Space");
  expect(await heard(page)).toEqual([]);
  await expect(page.getByRole("button")).toHaveText(["Menu"]);
});
