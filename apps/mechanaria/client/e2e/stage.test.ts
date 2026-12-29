import { expect, test } from "@playwright/test";
import { mergedOpenings } from "mechanaria-win-highlight-frontend";
import type {} from "./pages/stage.ts";
import { colorsAt, compare } from "./pictures.ts";

const spin = [1330, 798] as const;
const orange = [226, 100, 63];
/** What is behind the spin button. */
const panel = [14, 36, 37];

test.beforeEach(async ({ page }) => {
  await page.goto("/e2e/pages/stage.html");
  await expect(page).toHaveTitle("Ready");
});

test("scenes are drawn in stage order, either way round", async ({ page }) => {
  const call = (trigger: string, data: object) =>
    page.evaluate(
      ([trigger, data]) => window.stage.running.call(trigger, { ...data }),
      [trigger, data] as const,
    );
  expect(await colorsAt(page, [spin])).toEqual([orange]);
  await call("hide", { element: { scene: "first", element: "spin-button" } });
  // The first scene is in front and covers the button of the second.
  expect(await colorsAt(page, [spin])).toEqual([panel]);
  await call("reorder", { scene: "first", position: 1 });
  expect(await colorsAt(page, [spin])).toEqual([orange]);
  await call("takeOff", { scene: "second" });
  expect(await colorsAt(page, [spin])).toEqual([panel]);
  await call("bringOn", { scene: "second" });
  expect(await colorsAt(page, [spin])).toEqual([orange]);
});

test("moving and fading start from rest, and a snap undoes only what triggers did", async ({
  page,
}) => {
  const minus = [459, 770] as const;
  const [button] = await colorsAt(page, [minus]);
  await page.evaluate(async () => {
    const { system, running } = window.stage;
    // As a module places something.
    system.element({ scene: "first", element: "bet-minus" }).move(0, -200);
    const element = { scene: "first", element: "spin-button" };
    await running.call("move", { element, x: -170, y: 0 });
    await running.call("fade", { element, to: 0.5 });
  });
  const moved = [spin[0] - 170, spin[1]] as const;
  const placed = [minus[0], minus[1] - 200] as const;
  const [before, after] = await colorsAt(page, [spin, moved]);
  expect(before).toEqual(panel);
  // About half of the button's orange. Its glow and its art fade each by itself, as in
  // Scenaria, so some of the glow shows through.
  expect(after?.[0]).toBeGreaterThan(110);
  expect(after?.[0]).toBeLessThan(170);
  await page.evaluate(() => window.stage.running.snap());
  expect(await colorsAt(page, [spin, moved, minus, placed])).toEqual([
    orange,
    panel,
    panel,
    button,
  ]);
});

test("the picture comes back when the browser gives the graphics back", async ({
  page,
}) => {
  const picture = () => page.locator("canvas").screenshot();
  await page.evaluate(() => {
    const element = { scene: "first", element: "spin-button" };
    window.stage.system
      .element(element)
      .attachText({ size: 40, color: "#ffffff" })
      .write("Spin");
  });
  const before = await picture();
  // A context that is lost no longer gives the extension.
  const graphics = await page.evaluateHandle(() => {
    const gl = document.querySelector("canvas")?.getContext("webgl2");
    const extension = gl?.getExtension("WEBGL_lose_context");
    if (!extension) throw new Error("The browser cannot lose its graphics.");
    return extension;
  });
  /** Resolves once the stage, which listened first, has heard of it too. */
  const make = (event: string, act: "loseContext" | "restoreContext") =>
    graphics.evaluate(
      (extension, [event, act]) =>
        new Promise<void>((resolve) => {
          document
            .querySelector("canvas")
            ?.addEventListener(event, () => setTimeout(resolve), {
              once: true,
            });
          extension[act]();
        }),
      [event, act] as const,
    );
  const nothing = { x: 0, y: 0, width: 0, height: 0 };
  const changed = async () =>
    (await compare(page, await picture(), before, nothing)).largest;
  await make("webglcontextlost", "loseContext");
  expect(await changed()).toBeGreaterThan(100);
  const beforeRestore = await page.evaluate(() => window.stageDraws);
  await expect(page.evaluate(() => window.stage.draw())).rejects.toThrow(
    "graphics context",
  );
  expect(await page.evaluate(() => window.stageDraws)).toBe(beforeRestore);
  await make("webglcontextrestored", "restoreContext");
  expect(await changed()).toBe(0);
  expect(await page.evaluate(() => window.stageDraws)).toBeGreaterThan(
    beforeRestore,
  );
});

test("text and drawings go in front of an element, and move with it", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { system } = window.stage;
    const value = system.element({ scene: "first", element: "win-value" });
    const { x, y, width, height } = value.rest;
    const drawing = value.attachDrawing();
    drawing.draw([
      { shape: "rectangle", x, y, width, height, fill: "#ff0000" },
      {
        shape: "ellipse",
        x: x + width / 2 - 10,
        y: y + height / 2 - 10,
        width: 20,
        height: 20,
        fill: "#0000ff",
      },
    ]);
    value.move(0, -200);
  });
  expect(
    await colorsAt(page, [
      [1010, 570],
      [900, 570],
      [900, 770],
    ]),
  ).toEqual([[0, 0, 255], [255, 0, 0], panel]);

  await page.evaluate(() => {
    const { system } = window.stage;
    const value = system.element({ scene: "first", element: "balance-value" });
    const text = value.attachText({ size: 40, color: "#ffffff" });
    // Far too long for the plate, so it is drawn smaller.
    text.write("█".repeat(40));
  });
  // The plate goes from 140 to 380, and the text fills it from side to side.
  const across = Array.from({ length: 320 }, (_, x) => [x + 100, 770] as const);
  const colors = await colorsAt(page, across);
  const letters = across
    .filter((_, index) => (colors[index]?.[0] ?? 0) > 200)
    .map(([x]) => x);
  expect(Math.min(...letters)).toBeGreaterThanOrEqual(140);
  expect(Math.min(...letters)).toBeLessThan(150);
  expect(Math.max(...letters)).toBeGreaterThan(370);
  expect(Math.max(...letters)).toBeLessThan(380);
});

test("a reel moves behind the frame, inside the opening only", async ({
  page,
}) => {
  await page.evaluate(() => {
    const { system } = window.stage;
    const cells = system.element({ scene: "first", element: "reel-cells" });
    const [first] = cells.grid.cells;
    const top = first?.[0];
    if (!top) throw new Error("There is no first cell.");
    cells
      .reel(0)
      .attachDrawing()
      .draw([{ shape: "rectangle", ...top, fill: "#00ff00" }]);
    cells.reel(0).move(0, 440);
    // In front of all reels, at the same cell.
    cells
      .attachDrawing()
      .draw([{ shape: "rectangle", ...top, line: "#ff00ff", lineWidth: 8 }]);
  });
  // The first cell is 160 high, from 130. The opening ends at 610, and the inner edge
  // of the frame at 618.
  const [rest, inside, frame, below, outline] = await colorsAt(page, [
    [480, 210],
    [480, 600],
    [480, 614],
    [480, 655],
    [480, 132],
  ]);
  expect(inside).toEqual([0, 255, 0]);
  expect(rest).toEqual([20, 27, 43]);
  expect(frame).toEqual([109, 74, 28]);
  expect(below).not.toEqual([0, 255, 0]);
  expect(outline).toEqual([255, 0, 255]);
});

test("a reel mask shows reels outside the opening and hides them inside opaque cutouts", async ({
  page,
}) => {
  await page.evaluate(async () => {
    const { system, running } = window.stage;
    await running.call("bringOn", { scene: "masked" });
    const cells = system.element({ scene: "masked", element: "reel-cells" });
    const { x } = cells.grid.opening;
    // Covers above the opening (mask band y=90..130), through the cutout (y=200..280), and below.
    cells
      .reel(0)
      .attachDrawing()
      .draw([
        {
          shape: "rectangle",
          x,
          y: cells.grid.opening.y - 70,
          width: 160,
          height: 600,
          fill: "#00ff00",
        },
      ]);
  });
  const green = [0, 255, 0];
  const [aboveShown, aboveClipped, insideShown, insideHidden, belowClipped] =
    await colorsAt(page, [
      [480, 110],
      [480, 75],
      [420, 240],
      [480, 240],
      [480, 635],
    ]);
  expect(aboveShown).toEqual(green);
  expect(aboveClipped).not.toEqual(green);
  expect(insideShown).toEqual(green);
  expect(insideHidden).not.toEqual(green);
  expect(belowClipped).not.toEqual(green);

  // Moving a masked reel area that started outside the scene bounds (x = -500, putting
  // reel 0's left 100 pixels at x < 0) back into view must keep the whole mask intact.
  await page.evaluate(async () => {
    const { system, running } = window.stage;
    await running.call("bringOn", { scene: "shiftedMasked" });
    system
      .element({ scene: "shiftedMasked", element: "reel-area" })
      .move(500, 0);
    const cells = system.element({
      scene: "shiftedMasked",
      element: "reel-cells",
    });
    const { x } = cells.grid.opening;
    cells
      .reel(0)
      .attachDrawing()
      .draw([
        {
          shape: "rectangle",
          x,
          y: cells.grid.opening.y - 70,
          width: 160,
          height: 600,
          fill: "#00ff00",
        },
      ]);
  });
  const [
    shiftedAboveShown,
    shiftedAboveClipped,
    shiftedInsideShown,
    shiftedInsideHidden,
    shiftedBelowClipped,
  ] = await colorsAt(page, [
    [420, 110],
    [420, 75],
    [420, 240],
    [480, 240],
    [480, 635],
  ]);
  expect(shiftedAboveShown).toEqual(green);
  expect(shiftedAboveClipped).not.toEqual(green);
  expect(shiftedInsideShown).toEqual(green);
  expect(shiftedInsideHidden).not.toEqual(green);
  expect(shiftedBelowClipped).not.toEqual(green);
});

test("the stage finds what is under the pointer, at any window size", async ({
  page,
}) => {
  const at = (x: number, y: number, element: string, scene = "first") =>
    page.evaluate(
      ([clientX, clientY, scene, element]) =>
        window.stage.frontAt([{ scene, element }], { clientX, clientY }) !==
        undefined,
      [x, y, scene, element] as const,
    );
  expect(await at(1330, 758, "spin-button")).toBe(true);
  expect(await at(1240, 758, "spin-button")).toBe(false);
  expect(await at(760, 770, "bet-minus")).toBe(false);
  expect(await at(459, 770, "bet-minus")).toBe(true);
  await page.setViewportSize({ width: 800, height: 600 });
  // Half the size, and 75 lower.
  await expect.poll(() => at(665, 454, "spin-button")).toBe(true);
  expect(await at(1330, 758, "spin-button")).toBe(false);
  await page.evaluate(() =>
    window.stage.system.element({ scene: "first", element: "hud" }).show(false),
  );
  expect(await at(665, 454, "spin-button")).toBe(false);
  await page.evaluate(() =>
    window.stage.running.call("takeOff", { scene: "second" }),
  );
  expect(await at(665, 454, "spin-button", "second")).toBe(false);
});

test("the stage finds the element in front, across scenes and within one", async ({
  page,
}) => {
  const front = (...elements: readonly (readonly [string, string])[]) =>
    page.evaluate(
      (elements) =>
        window.stage.frontAt(
          elements.map(([scene, element]) => ({ scene, element })),
          { clientX: 1330, clientY: 758 },
        ),
      elements,
    );
  const call = (trigger: string, scene: string, position?: number) =>
    page.evaluate(
      ([trigger, data]) => window.stage.running.call(trigger, data),
      [
        trigger,
        { scene, ...(position !== undefined && { position }) },
      ] as const,
    );
  const spins = [
    ["second", "spin-button"],
    ["first", "spin-button"],
  ] as const;
  expect(await front(...spins)).toEqual({
    scene: "first",
    element: "spin-button",
  });
  await call("reorder", "first", 1);
  expect(await front(...spins)).toMatchObject({ scene: "second" });
  await call("takeOff", "second");
  expect(await front(...spins)).toMatchObject({ scene: "first" });
  expect(await front(["first", "bet-minus"])).toBeUndefined();

  // A group draws nothing itself, so what is in it is in front of it.
  expect(
    await front(["first", "table"], ["first", "hud"], ["first", "spin-button"]),
  ).toMatchObject({ element: "spin-button" });
  expect(await front(["first", "table"], ["first", "hud"])).toMatchObject({
    element: "hud",
  });
});

test("reels and the grid follow a reel area that is moved and scaled", async ({
  page,
}) => {
  await page.evaluate(async () => {
    const { system, running } = window.stage;
    await running.call("bringOn", { scene: "moved" });
    const cells = system.element({ scene: "moved", element: "reel-cells" });
    const reel = cells.reel(0);
    reel
      .attachDrawing()
      .draw([{ shape: "rectangle", ...reel.rest, fill: "#00ff00" }]);
    const button = system.element({ scene: "moved", element: "spin-button" });
    const last = button.grid.cells[4]?.[2];
    if (!last) throw new Error("There is no last cell.");
    button
      .attachDrawing()
      .draw([{ shape: "rectangle", ...last, fill: "#0000ff" }]);
  });
  // The opening is 400 by 240 now. Scenaria draws its corner at 290, 107.5: the safe
  // area starts at 80, 45, the group is 50, 20 from there, and half of 320, 85 is left.
  const green = [0, 255, 0];
  const colors = await colorsAt(page, [
    [292, 110],
    [300, 345],
    [286, 200],
    [374, 200],
    [330, 351],
    [613, 270],
    [687, 345],
    [606, 300],
    [650, 264],
  ]);
  expect(colors.slice(0, 2)).toEqual([green, green]);
  for (const color of colors.slice(2, 5)) expect(color).not.toEqual(green);
  const blue = [0, 0, 255];
  expect(colors.slice(5, 7)).toEqual([blue, blue]);
  for (const color of colors.slice(7)) expect(color).not.toEqual(blue);
});

test("corners follow a nested, turned, moved element while it is shown", async ({
  page,
}) => {
  const seen = await page.evaluate(async () => {
    const { stage } = window;
    const element = { scene: "turned", element: "reel-cells" };
    const parent = stage.system.element({
      scene: "turned",
      element: "reel-area",
    });
    const corners = () =>
      stage
        .corners(element)
        ?.map(({ x, y }) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
    const off = corners();
    await stage.running.call("bringOn", { scene: "turned" });
    stage.system.element(element).move(20, 10);
    const shown = corners();
    parent.show(false);
    const hidden = corners();
    parent.show(true);
    return { off, shown, hidden, restored: corners() };
  });
  // The opening starts at (320, 85) relative to the safe area. Halve it,
  // move it (20, 10), turn it a quarter turn, and add the parent's origin (530, 65).
  const expected = [
    [477.5, 245],
    [477.5, 645],
    [237.5, 645],
    [237.5, 245],
  ];
  expect(seen.shown).toEqual(expected);
  expect(seen.restored).toEqual(expected);
  expect(seen.off).toBeUndefined();
  expect(seen.hidden).toBeUndefined();
});

test("a node that was removed is gone, and refuses to be written to", async ({
  page,
}) => {
  const problems = await page.evaluate(() => {
    const element = window.stage.system.element({
      scene: "first",
      element: "spin-button",
    });
    const text = element.attachText({ size: 20, color: "#ffffff" });
    const drawing = element.attachDrawing();
    drawing.draw([
      { shape: "rectangle", x: -90, y: -90, width: 180, height: 180 },
    ]);
    text.remove();
    drawing.remove();
    const problemOf = (run: () => void) => {
      try {
        run();
        return "none";
      } catch (error) {
        return String(error);
      }
    };
    return [
      () => text.write("Spin"),
      () => drawing.draw([]),
      () => text.remove(),
      () => drawing.remove(),
    ].map(problemOf);
  });
  expect(problems).toEqual([
    "Error: The text was removed.",
    "Error: The drawing was removed.",
    "none",
    "none",
  ]);
  expect(await colorsAt(page, [spin])).toEqual([orange]);
});

test("openings with holes and neighboring openings render exact brightness in WebGL", async ({
  page,
}) => {
  // Build a 7x3 grid of 100x100 cells starting at (100, 100) in stage coordinates.
  const cols = 7;
  const rows = 3;
  const grid = Array.from({ length: cols }, (_, c) =>
    Array.from({ length: rows }, (_, r) => ({
      x: 100 + c * 100,
      y: 100 + r * 100,
      width: 100,
      height: 100,
    })),
  );
  const ring = (colStart: number): [number, number][] => [
    [colStart, 0],
    [colStart + 1, 0],
    [colStart + 2, 0],
    [colStart, 1],
    [colStart + 2, 1],
    [colStart, 2],
    [colStart + 1, 2],
    [colStart + 2, 2],
  ];
  const cases: { name: string; winners: [number, number][] }[] = [
    { name: "ring alone", winners: ring(0) },
    { name: "ring + [4,1]", winners: [...ring(0), [4, 1]] },
    { name: "two rings side by side", winners: [...ring(0), ...ring(4)] },
  ];
  const opacities = [0.15, 0.3, 0.46];
  const points: [number, number][] = [];
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      points.push([150 + c * 100, 150 + r * 100]);
    }
  }

  for (const { name, winners } of cases) {
    const winnerSet = new Set(winners.map(([c, r]) => `${c},${r}`));
    const openings = mergedOpenings(grid, winners, 10);
    for (const opacity of opacities) {
      await page.evaluate(
        ([openings, opacity]) => {
          const el = window.stage.system.element({
            scene: "first",
            element: "reel-frame",
          });
          const ox = el.scene.x;
          const oy = el.scene.y;
          const shifted = openings.map((o) =>
            o.shape === "rectangle"
              ? { ...o, x: o.x + ox, y: o.y + oy }
              : {
                  ...o,
                  points: o.points.map((p) => ({ x: p.x + ox, y: p.y + oy })),
                },
          );
          const drawing = el.attachDrawing();
          drawing.draw([
            {
              shape: "rectangle",
              x: ox,
              y: oy,
              width: 1600,
              height: 900,
              fill: "#c8c8c8",
              opacity: 1,
            },
            {
              shape: "rectangle",
              x: ox,
              y: oy,
              width: 1600,
              height: 900,
              fill: "#000000",
              opacity,
              openings: shifted,
            },
          ]);
        },
        [openings, opacity] as const,
      );
      const colors = await colorsAt(page, points);
      const expectedDark = Math.round(200 * (1 - opacity));
      let idx = 0;
      for (let c = 0; c < cols; c++) {
        for (let r = 0; r < rows; r++) {
          const [red] = colors[idx++]!;
          const expected = winnerSet.has(`${c},${r}`) ? 200 : expectedDark;
          expect(
            Math.abs(red! - expected),
            `${name} @ opacity ${opacity} cell [${c},${r}] got ${red} expected ${expected}`,
          ).toBeLessThanOrEqual(3);
        }
      }
    }
  }
});
