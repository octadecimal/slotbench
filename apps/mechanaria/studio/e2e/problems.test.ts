import { expect, test } from "@playwright/test";
import { z } from "zod";

test("Pocket Lines lists its warnings, and a cleared root until undo", async ({
  page,
}) => {
  await page.goto("/");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const rail = page.getByRole("complementary", { name: "Game structure" });
  const own = inspector.getByRole("tab", { name: "Inspector" });
  const issues = inspector.getByRole("tab", { name: /^Issues/ });
  const list = inspector.getByRole("tabpanel", { name: /^Issues/ });

  // Nothing is selected, so the inspector shows the game.
  await expect(
    inspector.getByRole("heading", { name: "Pocket Lines" }),
  ).toBeVisible();
  await expect(inspector.getByText("Every sound is used.")).toBeVisible();

  await expect(issues).toHaveAccessibleName("Issues 3");
  await issues.click();
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByRole("img", { name: "error" })).toHaveCount(0);
  await expect(list.getByRole("listitem")).toContainText([
    "Symbols draws in code",
    "Win highlight draws in code",
    "Counter, Balance, Bet and Win draw in code",
  ]);

  // By keyboard, to the module. The focus goes along to the tab that shows it.
  await list
    .getByRole("button", { name: "Show the module: Symbols draws in code" })
    .press("Enter");
  await expect(own).toHaveAttribute("aria-selected", "true");
  await expect(own).toBeFocused();
  await expect(
    inspector.getByRole("heading", { name: "Symbols" }),
  ).toBeVisible();

  // So does a press on what is selected already, which keeps the focus.
  await issues.click();
  const symbols = rail.getByRole("treeitem", { name: /^Symbols/ });
  await rail.getByText("Symbols", { exact: true }).click();
  await expect(own).toHaveAttribute("aria-selected", "true");
  await expect(symbols).toBeFocused();

  // Opening the list from the top bar keeps what is selected.
  await page.getByRole("button", { name: "No errors" }).click();
  await expect(issues).toHaveAttribute("aria-selected", "true");
  await own.click();
  await expect(
    inspector.getByRole("heading", { name: "Symbols" }),
  ).toBeVisible();

  // Choosing in the rail shows the inspector again, over the list.
  await issues.click();
  await rail.getByText("Pocket Lines", { exact: true }).click();
  await expect(own).toHaveAttribute("aria-selected", "true");

  await rail.getByRole("treeitem", { name: /^Reel set/ }).press("ArrowRight");
  await rail.getByRole("treeitem", { name: /^Reels/ }).click();
  await inspector
    .getByRole("button", { name: /^Clear/ })
    .first()
    .click();
  await expect(issues).toHaveAccessibleName("Issues 4");
  await issues.click();
  await expect(list).toContainText("Reels · root is not set");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(issues).toHaveAccessibleName("Issues 3");
  await expect(list.getByRole("listitem")).toHaveCount(3);
});

/** A sound's name with nowhere to break. */
const long = "Coinshower".repeat(9);

test("a long name wraps, and the error count is told apart from its button", async ({
  page,
}) => {
  await page.route("**/game-file", async (route) => {
    if (route.request().method() !== "GET") return route.abort();
    const response = await route.fetch();
    const body = z
      .looseObject({
        document: z.looseObject({
          sounds: z.record(z.string(), z.unknown()),
        }),
      })
      .parse(await response.json());
    body.document.sounds["shower"] = { title: long, kind: "effect" };
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const panel = inspector.getByRole("tabpanel");
  await expect(panel.getByText(long)).toBeVisible();
  const over = await panel.evaluate(
    (element) => element.scrollWidth - element.clientWidth,
  );
  expect(over).toBe(0);

  const button = page.getByRole("button", { name: "No errors" });
  await expect(button).toBeVisible();
  await expect(
    page.getByRole("status").filter({ hasText: "No errors" }),
  ).toHaveCount(1);
  await expect(page.getByRole("status").getByRole("button")).toHaveCount(0);
});
