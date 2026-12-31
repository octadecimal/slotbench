import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import pocketLines from "mechanaria-pocket-lines/game.json" with { type: "json" };

// Tests that write to the same disposable server copy run in order.
test.describe.configure({ mode: "default" });

test.beforeEach(async ({ request, baseURL }) => {
  if (!baseURL) throw new Error("The browser test server has no address.");
  const opened = await request.get("/game-file");
  await expect(opened).toBeOK();
  const { version } = (await opened.json()) as { version: string };
  const saved = await request.put("/game-file", {
    headers: { origin: new URL(baseURL).origin },
    data: { document: pocketLines, version },
  });
  await expect(saved).toBeOK();
});

// What only a browser shows: that it names the page as the origin of a save.
test("a page of the studio saves the game's file, and sees another page's change", async ({
  context,
}) => {
  const [first, second] = [await context.newPage(), await context.newPage()];
  for (const page of [first, second]) {
    await page.goto("/e2e/pages/storage.html");
    await expect(page.getByRole("status")).toHaveText("opened");
  }

  const save = { name: "Save" };
  await first.getByRole("button", save).click();
  await expect(first.getByRole("status")).toHaveText("saved: Tried!");
  await first.getByRole("button", save).click();
  await expect(first.getByRole("status")).toHaveText("saved: Tried!!");

  await second.getByRole("button", save).click();
  await expect(second.getByRole("status")).toHaveText(
    "changed-on-disk: Tried!!",
  );
});

const shell = "/e2e/pages/shell.html";
const stagger = (page: Page) =>
  page.getByRole("textbox", { name: "Reel stagger" });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page, text: string) =>
  page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) });

async function setStagger(page: Page, value: string) {
  await stagger(page).fill(value);
  await button(page, "Apply stagger").click();
  await expect(stagger(page)).toHaveValue(value);
}

test("undo, redo and save work from the top bar and keyboard", async ({
  page,
}) => {
  await page.goto(shell);
  await expect(status(page, "Saved")).toBeVisible();
  await expect(stagger(page)).toHaveValue("280");
  await expect(button(page, "Undo")).toBeDisabled();
  await expect(button(page, "Redo")).toBeDisabled();
  await expect(button(page, "Save")).toBeDisabled();

  await setStagger(page, "160");
  await expect(status(page, "Unsaved changes")).toBeVisible();
  await button(page, "Undo").click();
  await expect(button(page, "Undo")).toBeFocused();
  await expect(stagger(page)).toHaveValue("280");
  await button(page, "Redo").click();
  await expect(stagger(page)).toHaveValue("160");

  const field = stagger(page);
  await field.focus();
  await field.press("End");
  await field.pressSequentially("0");
  await field.press("Control+z");
  await expect(field).toHaveValue("160");
  await expect(status(page, "Unsaved changes")).toBeVisible();
  await field.press("Control+z");
  await expect(field).toHaveValue("280");
  await field.press("End");
  await field.pressSequentially("0");
  await field.press("Control+Shift+z");
  await expect(field).toHaveValue("2800");
  await expect(button(page, "Redo")).toBeEnabled();
  await field.press("Control+z");
  await field.press("Control+Shift+z");
  await expect(field).toHaveValue("160");
  await field.press("Meta+z");
  await expect(field).toHaveValue("280");
  await page.keyboard.press("Meta+Shift+z");
  await expect(field).toHaveValue("160");

  const leave = page.waitForEvent("dialog");
  await page.close({ runBeforeUnload: true });
  const dialog = await leave;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await expect(status(page, "Unsaved changes")).toBeVisible();

  await field.focus();
  await field.press("End");
  await field.pressSequentially("0");
  await field.press("Home");
  await field.press("ArrowRight");
  await field.press("Meta+s");
  await expect(status(page, "Saved")).toBeVisible();
  await expect(field).toHaveValue("1600");
  await expect(field).toBeFocused();
  expect(
    await field.evaluate(
      (node) => node instanceof HTMLInputElement && node.selectionStart,
    ),
  ).toBe(1);
  expect(
    await page.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
  ).toBe(true);
  await page.reload();
  await expect(field).toHaveValue("1600");
  await expect(button(page, "Undo")).toBeDisabled();
});

test("a rejected field draft stays visible while the rest is saved", async ({
  page,
}) => {
  await page.goto(shell);
  await setStagger(page, "170");
  const field = stagger(page);
  await field.fill("invalid");
  await field.press("Control+s");
  await expect(field).toBeFocused();
  await expect(page.getByText("Enter a number.")).toBeVisible();
  await expect(field).toHaveValue("invalid");
  await expect(status(page, "Saved")).toBeVisible();
  await page.reload();
  await expect(field).toHaveValue("170");
});

test("Ctrl+S during a save saves edits made before and after it", async ({
  page,
}) => {
  await page.goto(shell);
  await setStagger(page, "170");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route("**/game-file", async (route) => {
    if (route.request().method() === "PUT") {
      writes++;
      if (writes === 1) await held;
    }
    await route.continue();
  });
  try {
    await button(page, "Save").click();
    await expect(status(page, "Unsaved changes")).toBeVisible();
    await expect(button(page, "Save")).toHaveAttribute("aria-busy", "true");
    await expect(button(page, "Save")).toBeFocused();
    await expect(button(page, "Save")).toBeEnabled();
    await setStagger(page, "180");
    await page.keyboard.press("Control+s");
    await setStagger(page, "190");
  } finally {
    release();
  }
  await expect(status(page, "Saved")).toBeVisible();
  await expect(button(page, "Save")).toBeDisabled();
  expect(writes).toBe(2);
  await page.reload();
  await expect(stagger(page)).toHaveValue("190");
});

test("clicking Save during a save saves edits made during it", async ({
  page,
}) => {
  await page.goto(shell);
  await setStagger(page, "170");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await page.route("**/game-file", async (route) => {
    if (route.request().method() === "PUT") {
      writes++;
      if (writes === 1) await held;
    }
    await route.continue();
  });
  try {
    await button(page, "Save").click();
    await expect(button(page, "Save")).toHaveAttribute("aria-busy", "true");
    await expect(button(page, "Save")).toBeFocused();
    await expect(button(page, "Save")).toBeEnabled();
    await setStagger(page, "180");
    await button(page, "Save").click();
    await expect(button(page, "Save")).toHaveAttribute("aria-busy", "true");
    await expect(button(page, "Save")).toBeFocused();
  } finally {
    release();
  }
  await expect(status(page, "Saved")).toBeVisible();
  await expect(button(page, "Save")).toBeDisabled();
  expect(writes).toBe(2);
  await page.reload();
  await expect(stagger(page)).toHaveValue("180");
});

test("a failed first save sends no follow-up request", async ({ page }) => {
  await page.goto(shell);
  await setStagger(page, "170");
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  const refuse = "The document was refused.";
  await page.route("**/game-file", async (route) => {
    if (route.request().method() === "PUT") {
      writes++;
      await held;
      await route.fulfill({
        json: { saved: false, why: "refused", message: refuse },
      });
      return;
    }
    await route.continue();
  });
  try {
    await button(page, "Save").click();
    await expect(button(page, "Save")).toHaveAttribute("aria-busy", "true");
    await setStagger(page, "180");
    await page.keyboard.press("Control+s");
  } finally {
    release();
  }
  await expect(page.getByRole("alert")).toHaveText(refuse);
  await expect(status(page, "Unsaved changes")).toBeVisible();
  await expect(button(page, "Save")).toBeEnabled();
  await expect(stagger(page)).toHaveValue("180");
  expect(writes).toBe(1);
});

test("a refused save and a disk conflict keep edits until the file loads", async ({
  page,
  context,
}) => {
  await page.goto(shell);
  const savedStagger = await stagger(page).inputValue();
  await setStagger(page, "190");
  const refuse = "The document was refused.";
  await page.route(
    "**/game-file",
    (route) =>
      route.fulfill({
        json: { saved: false, why: "refused", message: refuse },
      }),
    { times: 1 },
  );
  await button(page, "Save").click();
  await expect(page.getByRole("alert")).toHaveText(refuse);
  await expect(
    page.getByText(
      "Your changes are still here. Loading the file again discards them.",
    ),
  ).toBeVisible();
  await expect(button(page, "Save")).toBeEnabled();
  await expect(stagger(page)).toHaveValue("190");

  const other = await context.newPage();
  await other.goto("/e2e/pages/storage.html");
  await expect(other.getByRole("status")).toHaveText("opened");
  await button(other, "Save").click();
  await expect(other.getByRole("status")).toHaveText("saved: Tried!");
  const before = await (await other.request.get("/game-file")).text();
  await other.close();

  await page.keyboard.press("Control+s");
  await expect(page.getByRole("alert")).toContainText(/changed/i);
  await expect(stagger(page)).toHaveValue("190");
  expect(await (await page.request.get("/game-file")).text()).toBe(before);

  await page.route(
    "**/game-file",
    (route) =>
      route.fulfill({
        json: {
          saved: false,
          why: "refused",
          message: "The file could not be read.",
        },
      }),
    { times: 1 },
  );
  const load = button(page, "Load again");
  await load.click();
  await expect(page.getByRole("alert")).toContainText(
    "The file could not be read.",
  );
  await expect(stagger(page)).toHaveValue("190");
  await expect(load).toBeFocused();
  await load.press("Enter");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Tried!" })).toBeVisible();
  await expect(stagger(page)).toHaveValue(savedStagger);
  await expect(status(page, "Saved")).toBeVisible();
  await expect(button(page, "Save")).toBeFocused();
  await expect(button(page, "Undo")).toBeDisabled();
  await expect(button(page, "Redo")).toBeDisabled();
});

test("the long title and warning fit, including while a reload is pending", async ({
  page,
}) => {
  const title = "An exceptionally long game title ".repeat(20).trim();
  await page.route("**/game-file", (route) =>
    route.fulfill({
      json: { document: { ...pocketLines, title }, version: "fixture" },
    }),
  );
  await page.goto(shell);
  const heading = page.getByRole("heading", { name: title, exact: true });
  await expect(heading).toBeVisible();
  await page.unroute("**/game-file");
  await setStagger(page, "190");
  await page.route(
    "**/game-file",
    (route) =>
      route.fulfill({
        json: { saved: false, why: "refused", message: "warning".repeat(200) },
      }),
    { times: 1 },
  );
  await button(page, "Save").click();
  const load = button(page, "Load again");
  for (const width of [1180, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(heading).toHaveAttribute("title", title);
    expect(
      await heading.evaluate((node) => ({
        overflow: getComputedStyle(node).textOverflow,
        clipped: node.scrollWidth > node.clientWidth,
      })),
    ).toEqual({ overflow: "ellipsis", clipped: true });
    await expect(load).toBeInViewport({ ratio: 1 });
    await expect(button(page, "Play round")).toBeInViewport({ ratio: 1 });
  }
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    "**/game-file",
    async (route) => {
      await held;
      await route.continue();
    },
    { times: 1 },
  );
  try {
    await load.click();
    await expect(page.getByRole("alert")).toContainText(
      "Save is available when loading finishes.",
    );
    await button(page, "Undo").click();
    await expect(button(page, "Loading")).toBeDisabled();
    await expect(button(page, "Save")).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: pocketLines.title }),
  ).toBeVisible();
  await expect(status(page, "Saved")).toBeVisible();
  await expect(stagger(page)).toHaveValue("280");
  await expect(button(page, "Save")).toBeDisabled();
  await expect(button(page, "Redo")).toBeDisabled();
  expect(
    await page.evaluate(() =>
      window.dispatchEvent(new Event("beforeunload", { cancelable: true })),
    ),
  ).toBe(true);
});
