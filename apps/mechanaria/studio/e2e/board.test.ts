import { expect, test, type Page } from "@playwright/test";

/** How far each line's ends are from the middle of the sides of its two boxes. */
function ends(page: Page): Promise<number[]> {
  return page.locator("svg.ui-group-face-lines path").evaluateAll((paths) =>
    paths.flatMap((path) => {
      if (!(path instanceof SVGPathElement)) return [];
      const matrix = path.getScreenCTM();
      const frame = path.closest("svg")?.parentElement;
      if (!matrix || !frame) return [];
      const offBy = (port: string | undefined, at: number, side: number) => {
        const box = frame
          .querySelector(`[data-port="${port ?? ""}"]`)
          ?.getBoundingClientRect();
        if (!box) return Infinity;
        const point = path.getPointAtLength(at).matrixTransform(matrix);
        return Math.hypot(
          point.x - (box.left + box.width * side),
          point.y - (box.top + box.height / 2),
        );
      };
      return [
        offBy(path.dataset["from"], 0, 1),
        offBy(path.dataset["to"], path.getTotalLength(), 0),
      ];
    }),
  );
}

/** Waits until the browser has drawn, and so has told of every size that changed. */
function painted(page: Page): Promise<void> {
  return page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => requestAnimationFrame(() => done()));
      }),
  );
}

/** All lines are there and each ends at its boxes, both as of one moment. */
async function expectAttached(page: Page, lines: number) {
  await expect
    .poll(async () => {
      const off = await ends(page);
      return { ends: off.length, loose: off.filter((by) => !(by < 1)).length };
    })
    .toEqual({ ends: lines * 2, loose: 0 });
}

test("the board opens each group of Pocket Lines and keeps its lines attached", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/");
  await page.getByRole("tab", { name: "Board", exact: true }).click();
  const board = page.getByRole("tabpanel", { name: "Board" });
  await expect(
    board.getByRole("heading", { name: "Pocket Lines" }),
  ).toBeVisible();

  const back = async () => {
    await board
      .getByRole("navigation", { name: "Path" })
      .getByRole("button", { name: "Pocket Lines" })
      .click();
  };

  // Open on a group's row in the rail brings both of its panels to the front, and
  // leaves the focus on the row.
  const modules = page.getByRole("tree", { name: "Module graph" });
  const inspector = page.getByRole("tabpanel", { name: "Inspector" });
  for (const group of ["Reel set", "Win presentation", "HUD"]) {
    await page.getByRole("tab", { name: "Preview" }).click();
    const open = modules
      .getByRole("treeitem", { name: new RegExp(`^${group}`) })
      .getByRole("button", { name: "Open" });
    // By pointer, and the last by keyboard.
    if (group === "HUD") await open.press("Enter");
    else await open.click();
    await expect(
      page.getByRole("tab", { name: `Board · ${group}` }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("tab", { name: "Inspector" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(page.getByRole("heading", { name: group })).toHaveCount(2);
    await expect(inspector.getByRole("heading", { name: group })).toBeVisible();
    await expect(open).toBeFocused();
  }
  await back();

  await board.getByRole("button", { name: "Open HUD" }).click();
  await expect(page.getByRole("tab", { name: "Board · HUD" })).toBeVisible();
  await expect(board.getByRole("heading", { name: "HUD" })).toBeFocused();
  await expect(inspector.getByRole("heading", { name: "HUD" })).toBeVisible();
  await back();

  await board.getByRole("button", { name: "Open Win presentation" }).click();
  await expect(
    page.getByRole("tab", { name: "Board · Win presentation" }),
  ).toBeVisible();
  // Its own trigger to the orchestration and on to its event, and the whole highlight and counter.
  await expectAttached(page, 4);
  // The whole header of a card selects it, and its line lies on the others.
  const card = board.getByRole("article", { name: "Counter" });
  const head = await card.locator(".ui-group-face-card-head").boundingBox();
  if (!head) throw new Error("The card has no header.");
  await page.mouse.click(head.x + head.width - 30, head.y + head.height / 2);
  await expect(card).toHaveAttribute("data-selected", "true");
  await expect
    .poll(() =>
      board
        .locator("svg.ui-group-face-lines g")
        .evaluateAll((lines) =>
          lines.map((line) => line.hasAttribute("data-selected")),
        ),
    )
    .toEqual([false, false, false, true]);
  await back();

  await board.getByRole("button", { name: "Open Reel set" }).click();
  await expect(
    page.getByRole("tab", { name: "Board · Reel set" }),
  ).toBeVisible();
  // Three triggers, their three completion events, reelLanded, reelStopped,
  // tensionStarted, tensionEnded, and three symbol clip events.
  await expectAttached(page, 13);

  const panel = page.getByRole("tabpanel", { name: "Board · Reel set" });
  await panel.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect
    .poll(() => panel.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expectAttached(page, 13);
  await page.getByRole("button", { name: "Hide the dock" }).click();
  await expectAttached(page, 13);
  await page.getByRole("button", { name: "Show the dock" }).click();
  await page.setViewportSize({ width: 1180, height: 700 });
  await panel.evaluate((element) => {
    element.scrollTo(element.scrollWidth, element.scrollHeight);
  });
  await expect
    .poll(() => panel.evaluate((element) => element.scrollLeft))
    .toBeGreaterThan(0);
  await expectAttached(page, 13);

  // Another tab and back: the lines are measured again.
  await page.getByRole("tab", { name: "Preview" }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("tab", { name: "Board · Reel set" }).click();
  await expectAttached(page, 13);

  // A card grows while another column sets the frame's height.
  await panel
    .locator(".ui-group-face-edge[data-side=out]")
    .evaluate((column) => {
      column.setAttribute("style", "min-height: 1600px");
    });
  await painted(page);
  await expectAttached(page, 13);
  await panel
    .locator(".ui-group-face-card-body")
    .first()
    .evaluate((body) => {
      body.setAttribute("style", "padding-top: 80px");
    });
  await expectAttached(page, 13);

  // By keyboard alone.
  const home = panel.getByRole("button", { name: "Pocket Lines" });
  await home.focus();
  await page.keyboard.press("Enter");
  await expect(
    board.getByRole("heading", { name: "Pocket Lines" }),
  ).toBeFocused();
  await expect(
    page.getByRole("tab", { name: "Board", exact: true }),
  ).toBeVisible();
  await expect(
    board.getByText(/^Open a group to see inside it\./),
  ).toBeVisible();
  await board.getByRole("button", { name: "Open HUD" }).click();
  await expect(page.getByRole("tab", { name: "Board · HUD" })).toBeVisible();
  // The sizes of the study.
  await expect(board.getByText("None").first()).toHaveCSS("font-size", "12px");
  await expect(board.getByText("None").first()).toHaveCSS(
    "line-height",
    "16px",
  );
  await expect(
    board.getByText("sealed", { exact: true }).locator("svg"),
  ).toHaveCSS("width", "12px");
  expect(errors).toEqual([]);
});
