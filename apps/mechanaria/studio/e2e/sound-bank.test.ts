import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

declare global {
  interface Window {
    readonly bankVoices: { loops: boolean; ended: boolean }[];
    readonly buttonNames: (string | null)[];
  }
}

test("the bank plays Pocket Lines' sounds, one at a time", async ({ page }) => {
  await page.addInitScript(() => {
    const voices: Window["bankVoices"] = [];
    Object.assign(window, { bankVoices: voices });
    const start = Reflect.get<AudioBufferSourceNode, "start">(
      AudioBufferSourceNode.prototype,
      "start",
    );
    AudioBufferSourceNode.prototype.start = function (...args) {
      const voice = { loops: this.loop, ended: false };
      voices.push(voice);
      this.addEventListener("ended", () => (voice.ended = true), {
        once: true,
      });
      start.apply(this, args);
    };
  });
  const voices = () => page.evaluate(() => window.bankVoices);
  // The tick is the one sound of the game that loops, so the click is made to loop too.
  await page.route("**/game-file", async (route) => {
    const response = await route.fetch();
    const body = z
      .looseObject({
        document: z.looseObject({
          sounds: z.record(z.string(), z.looseObject({})),
        }),
      })
      .parse(await response.json());
    body.document.sounds["button-click"] = {
      ...body.document.sounds["button-click"],
      loops: true,
    };
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  const dock = page.getByRole("region", { name: "Dock" });
  await dock.getByRole("tab", { name: /^Sound bank/ }).click();
  const table = dock.getByRole("table", { name: "Sounds" });
  const button = (name: string) =>
    table.getByRole("button", { name, exact: true });

  // A sound that loops plays until it is stopped.
  await button("Play Button click").click();
  await expect(button("Stop Button click")).toBeVisible();
  expect(await voices()).toEqual([{ loops: true, ended: false }]);

  // A second one ends the first.
  await button("Play Count-up tick").click();
  await expect(button("Stop Count-up tick")).toBeVisible();
  await expect(button("Play Button click")).toBeVisible();
  await expect
    .poll(async () => (await voices()).map(({ ended }) => ended))
    .toEqual([true, false]);
  await button("Stop Count-up tick").press("Enter");
  await expect(button("Play Count-up tick")).toBeFocused();
  await expect
    .poll(async () => (await voices()).map(({ ended }) => ended))
    .toEqual([true, true]);

  // One that ends by itself turns its button back. It is short, so the page notes each
  // name that the button gets.
  await button("Play Line win").evaluate((play) => {
    const names: (string | null)[] = [];
    Object.assign(window, { buttonNames: names });
    new MutationObserver(() =>
      names.push(play.getAttribute("aria-label")),
    ).observe(play, { attributeFilter: ["aria-label"] });
  });
  await button("Play Line win").click();
  await expect
    .poll(async () => (await voices())[2])
    .toEqual({ loops: false, ended: true });
  await expect
    .poll(() => page.evaluate(() => window.buttonNames))
    .toEqual(["Stop Line win", "Play Line win"]);

  // Its panel says what uses it, and leads there.
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  await table.getByText("Line win", { exact: true }).click();
  await expect(
    inspector.getByRole("heading", { name: "Line win" }),
  ).toBeVisible();
  const used = inspector.getByRole("region", { name: "Used by" });
  await used.getByRole("button").first().press("Enter");
  await expect(
    inspector.getByRole("heading", { name: "Line win" }),
  ).toHaveCount(0);
  await expect(button("Line win")).not.toHaveAttribute("aria-current");

  // The bank stays in front, with its own tab.
  await expect(table).toBeVisible();
});

test("a sound that is shown from elsewhere comes into view whole", async ({
  page,
}) => {
  await page.goto("/");
  // Room for the header and two rows, so that the fourth has to be scrolled to.
  await page.addStyleTag({
    content: ".studio-dock { height: 140px !important }",
  });
  const inspector = page.getByRole("complementary", { name: "Inspector" });
  const dock = page.getByRole("region", { name: "Dock" });
  await page
    .getByRole("treeitem", { name: /^Win presentation/ })
    .press("ArrowRight");
  await page
    .getByRole("complementary", { name: "Game structure" })
    .getByText("Win highlight", { exact: true })
    .click();
  await inspector.getByRole("button", { name: /sound/ }).first().click();
  // Line win has no use left, so the list of problems leads to it.
  await inspector
    .getByRole("combobox", { name: "A win is marked" })
    .selectOption({ label: "Reel stop" });
  await dock.getByRole("tab", { name: /^Sound bank/ }).click();
  await inspector.getByRole("tab", { name: /^Issues/ }).click();

  const panel = dock.getByRole("tabpanel");
  const row = dock.getByRole("row", { name: /^Line win/ });
  const header = dock.getByRole("columnheader", { name: "Sound" });
  for (const from of [0, 10_000]) {
    await panel.evaluate((list, top) => list.scrollTo(0, top), from);
    await inspector.getByRole("tab", { name: /^Issues/ }).click();
    await inspector
      .getByRole("button", { name: "Show in the bank: Line win is not used" })
      .click();
    await expect
      .poll(async () => {
        const [shown, above, around] = await Promise.all(
          [row, header, panel].map((part) => part.boundingBox()),
        );
        if (!shown || !above || !around) return false;
        return (
          shown.y >= above.y + above.height - 1 &&
          shown.y + shown.height <= around.y + around.height + 1
        );
      })
      .toBe(true);
  }
});

for (const [width, chips] of [
  [1440, 3],
  [1180, 1],
] as const) {
  test(`at ${width}px the uses of a sound are readable, and nothing is cut off`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const dock = page.getByRole("region", { name: "Dock" });
    await dock.getByRole("tab", { name: /^Sound bank/ }).click();
    const row = dock.getByRole("row", { name: /^Button click/ });
    await expect(
      row.locator("li:not(.sound-bank-more) .ui-chip:visible", {
        hasText: "bet",
      }),
    ).toHaveCount(chips - 1);
    await expect(row.getByText("+3", { exact: true })).toBeVisible({
      visible: chips === 1,
    });
    expect(
      await dock
        .getByRole("tabpanel")
        .evaluate((list) => list.scrollWidth - list.clientWidth),
    ).toBe(0);
  });
}

// Every sound of Pocket Lines has a file, so the page gets one more that has none.
test("a sound without a file says so, and has no play button", async ({
  page,
}) => {
  await page.route("**/game-file", async (route) => {
    const response = await route.fetch();
    const body = z
      .looseObject({
        document: z.looseObject({
          sounds: z.record(z.string(), z.looseObject({})),
        }),
      })
      .parse(await response.json());
    body.document.sounds["table-music"] = {
      title: "Table music",
      kind: "music",
      loops: true,
      placeholder: true,
    };
    await route.fulfill({ response, json: body });
  });
  await page.goto("/");
  const dock = page.getByRole("region", { name: "Dock" });
  await dock.getByRole("tab", { name: /^Sound bank/ }).click();
  await expect(dock.getByRole("row", { name: /^Table music/ })).toContainText(
    "No file",
  );
  await expect(
    dock.getByRole("button", { name: "Play Table music", exact: true }),
  ).toHaveCount(0);
});

/** Gives Button click a long title and eleven more users, fifteen in all. */
async function crowd(page: Page, title: string) {
  await page.route("**/game-file", async (route) => {
    const response = await route.fetch();
    const body = z
      .looseObject({
        document: z.looseObject({
          sounds: z.record(z.string(), z.looseObject({})),
          frontend: z.looseObject({
            orchestrations: z.record(z.string(), z.unknown()),
          }),
        }),
      })
      .parse(await response.json());
    const { sounds, frontend } = body.document;
    sounds["button-click"] = {
      ...sounds["button-click"],
      title,
      kind: "ambience",
      loops: true,
    };
    for (let index = 0; index < 11; index += 1) {
      frontend.orchestrations[`extra${index}`] = {
        title: `Extra ${index}`,
        on: { round: "round-started" },
        do: [
          {
            block: "call",
            target: "audio",
            trigger: "play",
            with: { sound: { value: "button-click" } },
          },
        ],
      };
    }
    await route.fulfill({ response, json: body });
  });
}

for (const width of [1920, 1180]) {
  test(`at ${width}px many uses and a long name leave room for "+14"`, async ({
    page,
  }) => {
    const title = "Coinshower".repeat(5);
    await crowd(page, title);
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");
    const dock = page.getByRole("region", { name: "Dock" });
    await dock.getByRole("tab", { name: /^Sound bank/ }).click();
    const row = dock.getByRole("row", { name: new RegExp(`^${title}`) });
    await expect(row.getByText("+14", { exact: true })).toBeVisible();
    await expect(
      row.locator("li:not(.sound-bank-more) .ui-chip:visible"),
    ).toHaveCount(1);
    const cut = await dock.getByRole("tabpanel").evaluate((list) => {
      const more = [...list.querySelectorAll(".sound-bank-more .ui-chip")].find(
        (chip) => chip.textContent.startsWith("+14"),
      );
      const room = more?.closest("td");
      const header = list.querySelector("th:nth-child(4)");
      return {
        sideways: list.scrollWidth - list.clientWidth,
        more:
          !more || !room
            ? undefined
            : more.getBoundingClientRect().right >
              room.getBoundingClientRect().right,
        // One line of a header is 32px and its border.
        wrapped: !header || header.getBoundingClientRect().height > 40,
      };
    });
    expect(cut).toEqual({ sideways: 0, more: false, wrapped: false });
  });
}
