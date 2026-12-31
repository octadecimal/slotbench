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

  await expect(issues).toHaveAccessibleName("Issues 5");
  await issues.click();
  await expect(list.getByRole("listitem")).toHaveCount(5);
  await expect(list.getByRole("img", { name: "error" })).toHaveCount(0);
  // Three name what stands on an open reel, which Pocket Lines never has.
  await expect(list.getByRole("listitem")).toContainText([
    "Win highlight draws in code",
    "Counter, Balance, Bet and Win draw in code",
  ]);

  // By keyboard, to the module. The focus goes along to the tab that shows it.
  await list
    .getByRole("button", {
      name: "Show the module: Win highlight draws in code",
    })
    .press("Enter");
  await expect(own).toHaveAttribute("aria-selected", "true");
  await expect(own).toBeFocused();
  await expect(
    inspector.getByRole("heading", { name: "Win highlight" }),
  ).toBeVisible();

  // So does a press on what is selected already, which keeps the focus.
  await issues.click();
  const highlight = rail.getByRole("treeitem", { name: /^Win highlight/ });
  await rail.getByText("Win highlight", { exact: true }).click();
  await expect(own).toHaveAttribute("aria-selected", "true");
  await expect(highlight).toBeFocused();

  // Opening the list from the top bar keeps what is selected.
  await page.getByRole("button", { name: "No errors" }).click();
  await expect(issues).toHaveAttribute("aria-selected", "true");
  await own.click();
  await expect(
    inspector.getByRole("heading", { name: "Win highlight" }),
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
  await expect(issues).toHaveAccessibleName("Issues 6");
  await issues.click();
  await expect(list).toContainText("Reels · root is not set");

  await page.getByRole("button", { name: "Undo" }).click();
  await expect(issues).toHaveAccessibleName("Issues 5");
  await expect(list.getByRole("listitem")).toHaveCount(5);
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

test("a missing answer leads to the mode map, and a broken orchestration to the dock", async ({
  page,
}) => {
  await page.route("**/game-file", async (route) => {
    if (route.request().method() !== "GET") return route.abort();
    const response = await route.fetch();
    const body = z
      .looseObject({
        document: z.looseObject({
          frontend: z.looseObject({
            orchestrations: z.record(z.string(), z.unknown()),
            children: z.looseObject({ reelSet: z.looseObject({}) }),
          }),
        }),
      })
      .parse(await response.json());
    const { frontend } = body.document;
    delete frontend.orchestrations["drawn"];
    // It replaces an orchestration that the library does not have.
    frontend.children.reelSet["orchestrations"] = {
      broken: { title: "Broken", do: [{ block: "wait-for-time", ms: 1 }] },
    };
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const issues = inspector.getByRole("tab", { name: /^Issues/ });
  const list = inspector.getByRole("tabpanel", { name: /^Issues/ });
  const centre = page.getByRole("region", { name: "Centre" });

  await issues.click();
  await list
    .getByRole("button", {
      name: "Show on the mode map: Stop drawn has no orchestration",
    })
    .click();
  await expect(centre.getByRole("tab", { name: /^Mode map/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  // The mode map calls the event by the same name.
  await expect(centre.getByText("stop drawn").first()).toBeVisible();

  await list
    .getByRole("button", {
      name: "Show the orchestration: Broken · changes what the library does not have",
    })
    .click();
  const dock = page.getByRole("region", { name: "Dock" });
  await expect(
    dock.getByRole("tab", { name: "Orchestration" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(dock.getByRole("heading", { name: "Broken" })).toBeVisible();
  await expect(inspector.getByRole("tab", { name: "Inspector" })).toBeFocused();
});
