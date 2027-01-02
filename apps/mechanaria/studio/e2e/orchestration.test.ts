import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

/** Every orchestration that Pocket Lines' rail lists, by the group that has it. */
const listed = {
  "Reel set": [
    "Spin the reels",
    "Stop on the grid",
    "Show the transformed grid",
    "Tell symbols which reels move",
  ],
  "Win presentation": [
    "Mark the wins",
    "Count the award up",
    "Start the amount again",
    "Show each win by itself",
    "Clear the last marks",
    "Clear the last marks before the grid falls",
    "Clear the marks when the round ends",
    "Clear everything",
  ],
  HUD: [
    "Spin with the button",
    "Spin with Space",
    "Ask for a round, or skip the one that is shown",
    "Lower the bet",
    "Raise the bet",
    "Take a bet that the session allows",
    "Take a bet that was chosen on the page",
    "Take this bet",
  ],
};

test("every orchestration in the rail opens as blocks", async ({ page }) => {
  await page.goto("/");
  const modules = page.getByRole("tree", { name: "Module graph" });
  const dock = page.getByRole("region", { name: "Dock" });
  for (const [group, titles] of Object.entries(listed)) {
    const node = modules.getByRole("treeitem", {
      name: new RegExp(`^${group}`),
    });
    await node.press("ArrowRight");
    const rows = node.locator('[data-node-id^="orchestration:"]');
    await expect(rows).toHaveText(titles);
    for (const [index, title] of titles.entries()) {
      const item = rows.nth(index);
      await item.click();
      await expect(
        dock.getByRole("heading", { name: title, exact: true }),
      ).toBeVisible();
      await expect(dock.getByRole("list").first()).toBeVisible();
      await expect(item).toBeFocused();
    }
  }
});

test("a block is selected by keyboard and a run block opens what it names", async ({
  page,
}) => {
  await page.goto("/");
  const modules = page.getByRole("tree", { name: "Module graph" });
  const dock = page.getByRole("region", { name: "Dock" });
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const hud = modules.getByRole("treeitem", { name: /^HUD/ });
  await hud.press("ArrowRight");
  await hud
    .locator('[data-node-id^="orchestration:"]')
    .getByText("Spin with the button")
    .click();
  await expect(
    inspector.getByRole("heading", { name: "Spin with the button" }),
  ).toBeVisible();
  const run = dock.getByRole("button", {
    name: "run Ask for a round, or skip the one that is shown",
  });
  await run.focus();
  await page.keyboard.press("Enter");
  await expect(run).toHaveAttribute("aria-current", "true");
  await expect(run).toBeFocused();
  await expect(
    inspector.getByRole("heading", { name: "Run an orchestration" }),
  ).toBeVisible();
  await expect(run).toHaveCSS("border-color", "rgb(165, 148, 255)");
  await expect(run).toHaveCSS("height", "30px");
  await dock
    .getByRole("button", {
      name: "Open Ask for a round, or skip the one that is shown",
    })
    .click();
  await expect(
    dock.getByRole("heading", {
      name: "Ask for a round, or skip the one that is shown",
    }),
  ).toBeFocused();
});

test("the round opens what runs on a step, and the focus follows it", async ({
  page,
}) => {
  await page.goto("/");
  const dock = page.getByRole("region", { name: "Dock" });
  await dock
    .getByRole("button", { name: /wins evaluated/ })
    .first()
    .click();
  const runs = dock.getByRole("button", { name: "Mark the wins" });
  await runs.focus();
  await page.keyboard.press("Enter");
  await expect(
    dock.getByRole("tab", { name: "Orchestration" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(dock.getByRole("tab", { name: "Orchestration" })).toBeFocused();
  await expect(
    dock.getByRole("heading", { name: "Mark the wins" }),
  ).toBeVisible();
  await expect(dock.getByText("on wins evaluated")).toHaveCount(2);
});

/** Opens it, and checks that the dock shows it and the inspector describes it. */
async function opens(
  page: Page,
  name: Locator,
  title: string,
  by: "pointer" | "keyboard",
) {
  // Something else first, so that both tabs have to come to the front again.
  await page
    .getByRole("region", { name: "Dock" })
    .getByRole("tab", { name: "Round" })
    .click();
  if (by === "pointer") await name.click();
  else await name.press("Enter");
  const dock = page.getByRole("region", { name: "Dock" });
  await expect(
    dock.getByRole("tab", { name: "Orchestration" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(
    dock.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Inspector" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(
    page
      .getByRole("tabpanel", { name: "Inspector" })
      .getByRole("heading", { name: title, exact: true }),
  ).toBeVisible();
}

test("the rail and the board open an orchestration", async ({ page }) => {
  await page.goto("/");
  const modules = page.getByRole("tree", { name: "Module graph" });
  const reelSet = modules.getByRole("treeitem", { name: /^Reel set/ });
  await reelSet.press("ArrowRight");
  const rows = reelSet.locator('[data-node-id^="orchestration:"]');
  await opens(page, rows.nth(0), "Spin the reels", "pointer");
  await opens(page, rows.nth(1), "Stop on the grid", "keyboard");

  await page.getByRole("tab", { name: "Board", exact: true }).click();
  const board = page.getByRole("tabpanel", { name: "Board" });
  await board.getByRole("button", { name: "Open Win presentation" }).click();
  const group = page.getByRole("tabpanel", { name: /^Board/ });
  for (const [title, by] of [
    ["Mark the wins", "pointer"],
    ["Count the award up", "keyboard"],
  ] as const) {
    const name = group.getByRole("button", { name: title, exact: true });
    await opens(page, name.first(), title, by);
  }
});

// Two of the game's own answer an event with nothing. Neither the rail nor the mode map
// names them, so the round is what names them.
test("the game's own orchestrations open from the round", async ({ page }) => {
  await page.goto("/");
  const dock = page.getByRole("region", { name: "Dock" });
  for (const [step, title, by] of [
    [/stop drawn/, "Stops drawn", "keyboard"],
    [/round completed/, "Round completed", "pointer"],
  ] as const) {
    await dock.getByRole("tab", { name: "Round" }).click();
    await dock.getByRole("button", { name: step }).first().click();
    const name = dock.getByRole("button", { name: title, exact: true });
    if (by === "pointer") await name.click();
    else await name.press("Enter");
    await expect(
      dock.getByRole("tab", { name: "Orchestration" }),
    ).toBeFocused();
    await expect(
      dock.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("tabpanel", { name: "Inspector" })
        .getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
  }
});

// The game's own third one starts outside the round, so the mode map is what names it.
test("the mode map opens what starts outside the round", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Mode map" }).click();
  const name = page
    .getByRole("tabpanel", { name: "Mode map" })
    .getByRole("button", { name: "Go on with the bet of the last round" });
  await opens(page, name, "Go on with the bet of the last round", "pointer");
  await opens(page, name, "Go on with the bet of the last round", "keyboard");
});

test("the mode map opens what answers an event", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("tab", { name: "Mode map" }).click();
  const name = page
    .getByRole("tabpanel", { name: "Mode map" })
    .getByRole("button", { name: "Mark the wins" })
    .first();
  await opens(page, name, "Mark the wins", "pointer");
  await opens(page, name, "Mark the wins", "keyboard");
});

test("the round player opens an orchestration", async ({ page }) => {
  await page.goto("/");
  const dock = page.getByRole("region", { name: "Dock" });
  for (const by of ["pointer", "keyboard"] as const) {
    await dock.getByRole("tab", { name: "Round" }).click();
    await dock
      .getByRole("button", { name: /wins evaluated/ })
      .first()
      .click();
    const name = dock.getByRole("button", { name: "Mark the wins" });
    if (by === "pointer") await name.click();
    else await name.press("Enter");
    await expect(
      dock.getByRole("tab", { name: "Orchestration" }),
    ).toBeFocused();
    await expect(
      dock.getByRole("heading", { name: "Mark the wins" }),
    ).toBeVisible();
    await expect(
      page
        .getByRole("tabpanel", { name: "Inspector" })
        .getByRole("heading", { name: "Mark the wins" }),
    ).toBeVisible();
  }
});

test("a problem in a block leads to it, in the game and in a group", async ({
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
    const lost = { block: "call", target: "nowhere", trigger: "stop" };
    frontend.orchestrations["drawn"] = {
      title: "Stops drawn",
      on: { round: "drawn" },
      do: [lost],
    };
    frontend.children.reelSet["orchestrations"] = {
      spin: {
        title: "Spin nothing",
        on: { round: "spin-started" },
        do: [lost],
      },
    };
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const issues = inspector.getByRole("tab", { name: /^Issues/ });
  const dock = page.getByRole("region", { name: "Dock" });
  for (const [title, by] of [
    ["Stops drawn", "pointer"],
    ["Spin nothing", "keyboard"],
  ] as const) {
    await issues.click();
    const show = inspector.getByRole("button", {
      name: `Show the action: ${title} · names something it cannot reach`,
    });
    if (by === "pointer") await show.click();
    else await show.press("Enter");
    await expect(
      dock.getByRole("tab", { name: "Orchestration" }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      dock.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(dock.locator('[aria-current="true"]')).toHaveAccessibleName(
      "call nowhere.stop(), no such target",
    );
    // The focus goes along to the tab that now shows the place.
    await expect(
      inspector.getByRole("tab", { name: "Inspector" }),
    ).toBeFocused();
    await expect(
      inspector.getByRole("heading", { name: "Call a trigger" }),
    ).toBeVisible();
  }
});

test("a call to a system leads to its panel", async ({ page }) => {
  await page.goto("/");
  const hud = page
    .getByRole("tree", { name: "Module graph" })
    .getByRole("treeitem", { name: /^HUD/ });
  await hud.press("ArrowRight");
  await hud
    .locator('[data-node-id^="orchestration:"]')
    .getByText("Ask for a round")
    .click();
  await page
    .getByRole("region", { name: "Dock" })
    .getByRole("button", { name: /^call network\./ })
    .click();
  const panel = page.getByRole("tabpanel", { name: "Inspector" });
  await panel
    .getByRole("group", { name: "Target" })
    .getByRole("button", { name: "network" })
    .press("Enter");
  await expect(
    panel.getByRole("heading", { name: "network", exact: true }),
  ).toBeVisible();
  await expect(panel.getByText("What it offers")).toBeVisible();
});
