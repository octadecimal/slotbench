import { expect, test } from "@playwright/test";

for (const { width, height, rail, details } of [
  { width: 1440, height: 900, rail: 244, details: 348 },
  { width: 1024, height: 768, rail: 200, details: 320 },
]) {
  test(`the frame follows the desktop grid at ${width.toString()}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto("/");
    await expect(page.locator("html")).toHaveAttribute(
      "data-theme",
      "animatica",
    );
    await expect(
      page.getByRole("heading", { name: "Honey Hollow" }),
    ).toBeVisible();
    await expect(page.getByRole("banner")).toHaveCSS("height", "48px");
    await expect(page.getByRole("banner")).toHaveCSS(
      "background-color",
      "rgb(21, 21, 20)",
    );
    await expect(
      page.getByRole("navigation", { name: "Scene elements" }),
    ).toHaveCSS("width", `${rail.toString()}px`);
    await expect(page.getByRole("complementary")).toHaveCSS(
      "width",
      `${details.toString()}px`,
    );
    await expect(page.getByRole("toolbar", { name: "Scene view" })).toHaveCSS(
      "height",
      "40px",
    );
    await expect(
      page.getByText(
        "Front to back, as in Scenaria. The artwork belongs to it.",
      ),
    ).toBeVisible();
    const stage = page.getByRole("main");
    await expect(stage).toHaveCSS(
      "width",
      `${(width - rail - details).toString()}px`,
    );
    await expect(stage).toHaveCSS("padding", "14px 16px");
    await expect(stage).toHaveCSS("background-size", "18px 18px");
    await expect(page.getByRole("region", { name: "Game moments" })).toHaveCSS(
      "height",
      "52px",
    );
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Redo" })).toBeDisabled();
    const download = page.getByRole("button", {
      name: "Game download, 3.11 of 4.00 megabytes. Show what it is made of",
    });
    await page.keyboard.press("Tab");
    await expect(download).toBeFocused();
    if (width === 1440) {
      await expect(page.getByText("rev 18")).toBeVisible();
    } else {
      await expect(page.getByText("rev 18")).toBeHidden();
    }
  });
}

test("the phone frame stacks and the keyboard opens and closes Elements", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await expect(page.getByRole("banner")).toHaveCSS("height", "52px");
  const toolbar = page.getByRole("toolbar", { name: "Scene view" });
  const stage = page.getByRole("main");
  const moments = page.getByRole("region", { name: "Game moments" });
  await expect(toolbar).toHaveCSS("height", "48px");
  await expect(toolbar).toHaveCSS("position", "sticky");
  await expect(stage).toHaveCSS("height", "223.375px");
  await expect(stage).toHaveCSS("top", "48px");
  await expect(moments).toHaveCSS("top", "271.375px");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    390,
  );

  await expect(page.getByRole("button", { name: "Undo" })).toHaveCSS(
    "width",
    "32px",
  );
  await expect(page.getByRole("button", { name: "Redo" })).toHaveCSS(
    "width",
    "32px",
  );

  const download = page.getByRole("button", {
    name: "Game download, 3.11 of 4.00 megabytes. Show what it is made of",
  });
  const elements = page.getByRole("button", { name: "Elements" });
  const rail = page.locator("#scene-elements");
  await expect(rail).toBeHidden();
  await page.keyboard.press("Tab");
  await expect(download).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(elements).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(elements).toHaveAttribute("aria-expanded", "true");
  await expect(
    rail.getByRole("heading", { name: "Scene", exact: true }),
  ).toBeVisible();
  const railBottom = await rail.evaluate(
    (item) => item.getBoundingClientRect().bottom,
  );
  expect(
    await toolbar.evaluate((item) => item.getBoundingClientRect().top),
  ).toBe(railBottom);
  await page.keyboard.press("Space");
  await expect(elements).toHaveAttribute("aria-expanded", "false");
  await expect(rail).toBeHidden();
});

test("breakpoints, fonts, titles, touch-action, rail scroll, time strip, header overflow, and moments scroll", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");

  // Fonts and hover titles + touch-action.
  const fonts = await page.evaluate(() => {
    const styles = getComputedStyle(document.documentElement);
    return {
      mono: styles.getPropertyValue("--font-mono"),
      sans: styles.getPropertyValue("--font-sans"),
    };
  });
  expect(fonts.mono).toContain("Cascadia Mono");
  expect(fonts.sans).toContain("Segoe UI Variable Text");

  await expect(page.locator(".scene-chip")).toHaveAttribute(
    "title",
    "The artwork comes from this Scenaria scene",
  );
  await expect(page.getByRole("button", { name: "Undo" })).toHaveAttribute(
    "title",
    "Undo (Ctrl+Z)",
  );
  await expect(page.getByRole("button", { name: "Redo" })).toHaveAttribute(
    "title",
    "Redo (Ctrl+Shift+Z)",
  );
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCSS(
    "touch-action",
    "manipulation",
  );

  // Breakpoints: 760 (phone), 761 (narrow desktop), 1240 (narrow desktop), 1241 (wide desktop).
  for (const [width, height, sceneChipVisible, railWidth] of [
    [760, 844, false, null],
    [761, 768, false, "200px"],
    [1240, 768, false, "200px"],
    [1241, 900, true, "244px"],
  ] as const) {
    await page.setViewportSize({ width, height });
    if (sceneChipVisible) {
      await expect(page.locator(".scene-chip")).toBeVisible();
    } else {
      await expect(page.locator(".scene-chip")).toBeHidden();
    }
    if (railWidth) {
      await expect(
        page.getByRole("navigation", { name: "Scene elements" }),
      ).toHaveCSS("width", railWidth);
    } else {
      await expect(page.locator("#scene-elements")).toBeHidden();
    }
  }

  // When "Honey Hollow" fits at 1440px, names are not focusable and show no tip.
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator(".game-name")).not.toHaveAttribute("tabindex", "0");
  await expect(page.locator(".scene-chip b")).not.toHaveAttribute(
    "tabindex",
    "0",
  );
  await page.locator(".game-name").hover();
  await expect(page.locator(".name-tip")).toHaveCount(0);

  // Header controls stay inside the viewport for both "Honey Hollow" and a 60-char name.
  const longName = "A".repeat(60);
  for (const name of ["Honey Hollow", longName]) {
    await page.evaluate((nextName) => {
      const h1 = document.querySelector(".game-name");
      const sceneName = document.querySelector(".scene-chip b");
      if (h1) h1.textContent = nextName;
      if (sceneName) sceneName.textContent = nextName;
    }, name);

    for (const [width, height] of [
      [390, 844],
      [761, 768],
      [1024, 768],
      [1240, 768],
      [1241, 900],
      [1440, 900],
    ] as const) {
      await page.setViewportSize({ width, height });
      const bounds = await page.evaluate(() => {
        const vw = window.innerWidth;
        const ids = [
          ".download-meter",
          '[aria-label="Undo"]',
          '[aria-label="Redo"]',
        ];
        return ids.map((sel) => {
          const el = document.querySelector(sel);
          if (!el) return { sel, ok: false, right: -1, vw };
          const r = el.getBoundingClientRect();
          return { sel, ok: r.left >= 0 && r.right <= vw, right: r.right, vw };
        });
      });
      for (const b of bounds) {
        expect(
          b.ok,
          `${name.length.toString()}ch @ ${width.toString()}px: ${b.sel} right=${b.right.toString()} vw=${b.vw.toString()}`,
        ).toBe(true);
      }
    }
  }

  // When the 60-char name is cut at 761px, it is reachable by Tab, shows full tip on focus and hover, and stays inside on resize.
  await page.setViewportSize({ width: 761, height: 768 });
  const gameName = page.locator(".game-name");
  await expect(gameName).toHaveAttribute("tabindex", "0");
  await page.keyboard.press("Tab");
  await expect(gameName).toBeFocused();
  await expect(gameName).not.toHaveAttribute("aria-describedby", /.*/);
  const tip = page.locator(".name-tip");
  await expect(tip).toBeVisible();
  await expect(tip).toHaveAttribute("aria-hidden", "true");
  await expect(tip).toHaveText(longName);
  const tipBox761 = await tip.boundingBox();
  expect(tipBox761).not.toBeNull();
  expect(tipBox761?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((tipBox761?.x ?? 0) + (tipBox761?.width ?? 0)).toBeLessThanOrEqual(
    761,
  );

  // Moving the pointer away while focused keeps the tip open.
  await gameName.hover();
  await page.mouse.move(0, 0);
  await expect(gameName).toBeFocused();
  await expect(tip).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(tip).toBeVisible();
  const tipBox390 = await tip.boundingBox();
  expect(tipBox390).not.toBeNull();
  expect(tipBox390?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((tipBox390?.x ?? 0) + (tipBox390?.width ?? 0)).toBeLessThanOrEqual(
    390,
  );

  await page.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
  await gameName.hover();
  await expect(tip).toBeVisible();
  await expect(tip).toHaveText(longName);

  // A 120-char scene name at 1241px wraps inside .name-tip with white-space: normal.
  await page.mouse.move(0, 0);
  await page.setViewportSize({ width: 1241, height: 900 });
  const veryLongName = "Scene ".repeat(20);
  await page.evaluate((nextName) => {
    const sceneName = document.querySelector(".scene-chip b");
    if (sceneName) sceneName.textContent = nextName;
  }, veryLongName);
  const sceneName = page.locator(".scene-chip b");
  await expect(sceneName).toHaveAttribute("tabindex", "0");
  await sceneName.focus();
  await expect(tip).toBeVisible();
  await expect(tip).toHaveCSS("white-space", "normal");
  const tipBox1241 = await tip.boundingBox();
  expect(tipBox1241).not.toBeNull();
  expect(tipBox1241?.x ?? -1).toBeGreaterThanOrEqual(0);
  expect((tipBox1241?.x ?? 0) + (tipBox1241?.width ?? 0)).toBeLessThanOrEqual(
    1241,
  );
  expect(tipBox1241?.height ?? 0).toBeGreaterThan(20);

  // Rail scroll: heading stays fixed while .rail-list scrolls and a second view below keeps its height.
  await page.setViewportSize({ width: 1024, height: 768 });
  const headingBefore = await page
    .locator(".rail-heading")
    .evaluate((el) => el.getBoundingClientRect().top);
  const railMetrics = await page.evaluate(() => {
    const body = document.querySelector(".rail-body");
    const ul = document.createElement("ul");
    ul.className = "rail-list";
    for (let i = 0; i < 40; i++) {
      const li = document.createElement("li");
      li.style.height = "32px";
      li.textContent = `Row ${i.toString()}`;
      ul.appendChild(li);
    }
    const second = document.createElement("div");
    second.dataset.secondView = "true";
    second.style.height = "36px";
    second.style.flex = "none";
    second.textContent = "Second view";
    body?.appendChild(ul);
    body?.appendChild(second);
    ul.scrollTop = 300;
    return {
      headingAfter: document
        .querySelector(".rail-heading")
        ?.getBoundingClientRect().top,
      scrollTop: ul.scrollTop,
      secondHeight: second.getBoundingClientRect().height,
    };
  });
  expect(railMetrics.scrollTop).toBeGreaterThan(0);
  expect(railMetrics.headingAfter).toBe(headingBefore);
  expect(railMetrics.secondHeight).toBe(36);

  // .time-strip:empty hides when empty, shows when populated, hides when cleared.
  const strip = page.locator(".time-strip");
  await expect(strip).toBeHidden();
  await page.evaluate(() => {
    const el = document.querySelector(".time-strip");
    if (el) el.innerHTML = "<div style='height:40px'>Time</div>";
  });
  await expect(strip).toBeVisible();
  await page.evaluate(() => {
    const el = document.querySelector(".time-strip");
    if (el) el.innerHTML = "";
  });
  await expect(strip).toBeHidden();

  // Moments bar scrolls sideways at 1024px with 551px controls without overlapping Details.
  const momentsMetrics = await page.evaluate(() => {
    const moments = document.querySelector(".moments-bar");
    const details = document.querySelector(".details");
    if (!moments || !details) return null;
    const controls = document.createElement("div");
    controls.style.cssText =
      "display:flex;justify-content:flex-end;width:551px;height:32px;flex:none;";
    const last = document.createElement("span");
    last.textContent = "Big win";
    last.style.cssText = "width:60px;flex:none;";
    controls.appendChild(last);
    moments.appendChild(controls);
    moments.scrollLeft = 200;
    const mr = moments.getBoundingClientRect();
    const dr = details.getBoundingClientRect();
    const lr = last.getBoundingClientRect();
    return {
      height: mr.height,
      scrollLeft: moments.scrollLeft,
      scrollWidth: moments.scrollWidth,
      clientWidth: moments.clientWidth,
      lastRight: lr.right,
      momentsRight: mr.right,
      detailsLeft: dr.left,
    };
  });
  expect(momentsMetrics).not.toBeNull();
  expect(momentsMetrics?.height).toBe(52);
  expect(momentsMetrics?.scrollLeft).toBeGreaterThan(0);
  expect(momentsMetrics?.scrollWidth).toBeGreaterThan(
    momentsMetrics?.clientWidth ?? 0,
  );
  expect(momentsMetrics?.lastRight).toBeLessThanOrEqual(
    momentsMetrics?.momentsRight ?? 0,
  );
  expect(momentsMetrics?.momentsRight).toBeLessThanOrEqual(
    momentsMetrics?.detailsLeft ?? 0,
  );
});
