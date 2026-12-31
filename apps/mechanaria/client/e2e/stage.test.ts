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

test("a change in a clock frame is drawn in that same frame before paint", async ({
  page,
}) => {
  // Wait for initial draw to settle.
  await expect
    .poll(() => page.evaluate(() => window.stageDraws))
    .toBeGreaterThan(0);
  const moved = [spin[0] - 170, spin[1]] as const;
  const result = await page.evaluate(
    ([spinPoint, movedPoint]) =>
      new Promise<{
        readonly drawsDelta: number;
        readonly atOld: readonly number[];
        readonly atMoved: readonly number[];
      }>((resolve) => {
        const canvas = document.querySelector("canvas")!;
        const drawsBefore = window.stageDraws;
        const stop = window.clock.eachFrame(() => {
          window.stage.system
            .element({ scene: "first", element: "spin-button" })
            .move(-170, 0);
          stop();
        });
        // Asked for right after the clock's two callbacks: runs in the same frame after drawing.
        requestAnimationFrame(() => {
          const ctx = new OffscreenCanvas(
            canvas.width,
            canvas.height,
          ).getContext("2d")!;
          ctx.drawImage(canvas, 0, 0);
          const scale = canvas.width / canvas.clientWidth;
          const pixel = ([x, y]: readonly [number, number]) => [
            ...ctx
              .getImageData(Math.round(x * scale), Math.round(y * scale), 1, 1)
              .data.slice(0, 3),
          ];
          resolve({
            drawsDelta: window.stageDraws - drawsBefore,
            atOld: pixel(spinPoint),
            atMoved: pixel(movedPoint),
          });
        });
      }),
    [spin, moved] as const,
  );
  expect(result.drawsDelta).toBe(1);
  expect(result.atOld).toEqual(panel);
  expect(result.atMoved).toEqual(orange);
});

test("ten awaits at a clip marker finish and draw once in the same frame before paint", async ({
  page,
}) => {
  const minus = [459, 770] as const;
  const [buttonColor] = await colorsAt(page, [minus]);
  const result = await page.evaluate(
    async ([spinPoint, minusPoint]) => {
      const canvas = document.createElement("canvas");
      canvas.style.cssText =
        "position: fixed; inset: 0; width: 100vw; height: 100vh;";
      document.body.append(canvas);
      let draws = 0;
      const opened = await window.openMarkerStage(canvas, () => {
        draws += 1;
      });
      // Let the initial draw settle before starting the clip.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      let markerFired = false;
      let drawsAtMarker = 0;
      opened.stage.running.listen((event, data) => {
        if (event === "clipMarker" && data["marker"] === "takeoff") {
          markerFired = true;
          drawsAtMarker = draws;
          void (async () => {
            for (let i = 0; i < 10; i += 1) await Promise.resolve();
            await opened.stage.running.call("hide", {
              element: { scene: "first", element: "spin-button" },
            });
            await opened.stage.running.call("show", {
              element: { scene: "first", element: "bet-minus" },
            });
          })();
        }
      });
      try {
        return await new Promise<{
          readonly drawsDelta: number;
          readonly atSpin: readonly number[];
          readonly atMinus: readonly number[];
        }>((resolve) => {
          void opened.stage.running.call("playSceneClip", {
            scene: "first",
            clip: "swap",
          });
          // Queued after the clock's two rAFs on every frame: `after` asks for the next
          // pair before this callback runs, so re-arming stays behind the clock's pair.
          const observe = () => {
            if (!markerFired) {
              requestAnimationFrame(observe);
              return;
            }
            const ctx = new OffscreenCanvas(
              canvas.width,
              canvas.height,
            ).getContext("2d")!;
            ctx.drawImage(canvas, 0, 0);
            const scale = canvas.width / canvas.clientWidth;
            const pixel = ([x, y]: readonly [number, number]) => [
              ...ctx
                .getImageData(
                  Math.round(x * scale),
                  Math.round(y * scale),
                  1,
                  1,
                )
                .data.slice(0, 3),
            ];
            resolve({
              drawsDelta: draws - drawsAtMarker,
              atSpin: pixel(spinPoint),
              atMinus: pixel(minusPoint),
            });
          };
          requestAnimationFrame(observe);
        });
      } finally {
        opened.stop();
        canvas.remove();
      }
    },
    [spin, minus] as const,
  );
  expect(result.drawsDelta).toBe(1);
  expect(result.atSpin).toEqual(panel);
  expect(result.atMinus).toEqual(buttonColor);
});

test("a resize never leaves the canvas empty at the end of the ResizeObserver call", async ({
  page,
}) => {
  // Wrap ResizeObserver BEFORE opening the stage so we inspect canvas pixels and draw
  // counts synchronously at the end of the stage's own observer callback, before any microtask.
  const result = await page.evaluate(async () => {
    const Orig = window.ResizeObserver;
    const observed: {
      readonly width: number;
      readonly height: number;
      readonly drawsDelta: number;
      readonly nonEmptyPixels: number;
    }[] = [];
    let draws = 0;
    const canvas = document.createElement("canvas");
    canvas.style.cssText =
      "position: fixed; left: 0; top: 0; width: 640px; height: 360px;";
    document.body.append(canvas);
    let ready = false;
    window.ResizeObserver = class extends Orig {
      constructor(cb: ResizeObserverCallback) {
        super((entries, obs) => {
          const before = draws;
          cb(entries, obs);
          // Runs synchronously inside the ResizeObserver callback BEFORE any microtask drains.
          if (!ready) return;
          const ctx = new OffscreenCanvas(
            canvas.width,
            canvas.height,
          ).getContext("2d")!;
          ctx.drawImage(canvas, 0, 0);
          const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
          let nonEmptyPixels = 0;
          for (let i = 3; i < data.length; i += 4) {
            if (data[i]! > 0) nonEmptyPixels += 1;
          }
          observed.push({
            width: canvas.clientWidth,
            height: canvas.clientHeight,
            drawsDelta: draws - before,
            nonEmptyPixels,
          });
        });
      }
    };
    let opened: Awaited<ReturnType<typeof window.openMarkerStage>> | undefined;
    try {
      opened = await window.openMarkerStage(canvas, () => {
        draws += 1;
      });
      // Wait for initial layout & ResizeObserver delivery to finish.
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      ready = true;
      // Resize the canvas and wait for ResizeObserver to deliver.
      canvas.style.width = "900px";
      canvas.style.height = "600px";
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      );
      return observed;
    } finally {
      window.ResizeObserver = Orig;
      opened?.stop();
      canvas.remove();
    }
  });
  expect(result.length).toBeGreaterThanOrEqual(1);
  const last = result[result.length - 1]!;
  expect(last.width).toBe(900);
  expect(last.height).toBe(600);
  expect(last.drawsDelta).toBe(1);
  expect(last.nonEmptyPixels).toBeGreaterThan(100_000);
});

test("a resize triggered on a clip marker renders once in the new size with no duplicate draw from ResizeObserver", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const canvas = document.createElement("canvas");
    canvas.style.cssText =
      "position: fixed; left: 0; top: 0; width: 640px; height: 360px;";
    document.body.append(canvas);
    let draws = 0;
    const drawSizes: [number, number][] = [];
    const opened = await window.openMarkerStage(canvas, () => {
      draws += 1;
      drawSizes.push([canvas.width, canvas.height]);
    });
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    let markerFired = false;
    let drawsAtMarker = 0;
    let sizesStart = 0;
    opened.stage.running.listen((event, data) => {
      if (event === "clipMarker" && data["marker"] === "takeoff") {
        markerFired = true;
        drawsAtMarker = draws;
        sizesStart = drawSizes.length;
        // Turn/resize the canvas synchronously inside the marker handler, and stop the
        // clip so no subsequent animation frame draws before ResizeObserver settles.
        canvas.style.width = "360px";
        canvas.style.height = "640px";
        void opened.stage.running.call("stopClip", {
          play: data["play"] as number,
        });
      }
    });
    try {
      void opened.stage.running.call("playSceneClip", {
        scene: "first",
        clip: "swap",
      });
      await new Promise<void>((resolve) => {
        const waitForMarker = () => {
          if (!markerFired) {
            requestAnimationFrame(waitForMarker);
            return;
          }
          // Wait for ResizeObserver to fire after this refresh before checking draw count.
          requestAnimationFrame(() => resolve());
        };
        requestAnimationFrame(waitForMarker);
      });
      return {
        drawsDelta: draws - drawsAtMarker,
        sizes: drawSizes.slice(sizesStart),
        dpr: devicePixelRatio,
      };
    } finally {
      opened.stop();
      canvas.remove();
    }
  });
  // Only ONE render occurred for the refresh containing the marker resize, already at 360x640.
  expect(result.drawsDelta).toBe(1);
  expect(result.sizes).toEqual([
    [Math.round(360 * result.dpr), Math.round(640 * result.dpr)],
  ]);
});

test("reels spin with one drawing per frame and none when idle", async ({
  page,
}) => {
  await page.goto("/e2e/pages/whole-game-spin.html");
  await expect(page).toHaveTitle("Ready");
  const result = await page.evaluate(async () => {
    const { spinProof } = window;
    // Let initial draw settle.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const idleBefore = spinProof.draws();
    for (let i = 0; i < 4; i += 1) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
    }
    const idleDelta = spinProof.draws() - idleBefore;

    spinProof.startSpin();
    // Skip the first frame in case startSpin started mid-frame, then measure 8 consecutive frames.
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => resolve()),
    );
    const perFrame: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      const before = spinProof.draws();
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      perFrame.push(spinProof.draws() - before);
    }
    spinProof.stopSpin();
    return { idleDelta, perFrame };
  });
  expect(result.idleDelta).toBe(0);
  expect(result.perFrame).toEqual([1, 1, 1, 1, 1, 1, 1, 1]);
});

test("motion blur keeps evenly colored symbol brightness across blur 0..1 on light and dark boards and smears smoothly", async ({
  page,
}) => {
  const MAX_COLOR_DRIFT = 4;
  const MAX_SMEAR_LINE_STEP = 14;
  for (const [boardName, bgHex] of [
    ["light", "#f4f4f4"],
    ["dark", "#102030"],
  ] as const) {
    for (const [symName, symHex] of [
      ["white", "#f2efe9"],
      ["yellow", "#eab308"],
      ["dark", "#243447"],
    ] as const) {
      await page.setViewportSize({ width: 1440, height: 810 });
      await page.evaluate(
        async ([bg, sym]) => {
          window.stage.stop();
          document.querySelector("canvas")?.remove();
          const c = document.createElement("canvas");
          c.width = 1440;
          c.height = 810;
          c.style.position = "fixed";
          c.style.left = "0";
          c.style.top = "0";
          c.style.width = "1440px";
          c.style.height = "810px";
          c.style.background = "#000000";
          c.style.zIndex = "9999";
          c.id = "blur-proof-canvas";
          document.body.appendChild(c);
          const api = await window.openBlurProofStage!(c, bg, sym);
          Reflect.set(window, "__blurApi", api);
        },
        [bgHex, symHex] as const,
      );

      if (boardName === "light" && symName === "white") {
        const smear = await page.evaluate(async () => {
          const api = Reflect.get(window, "__blurApi") as {
            measureSmearStep: () => Promise<{
              maxAlphaStep: number;
              centerAlpha: number;
              centerRgb: readonly [number, number, number];
              fullTileTopAlpha: number;
              fullTileBottomAlpha: number;
            }>;
          };
          return await api.measureSmearStep();
        });
        expect(
          smear.maxAlphaStep,
          "smeared square must have no hard line-to-line step",
        ).toBeLessThanOrEqual(MAX_SMEAR_LINE_STEP);
        expect(
          smear.centerAlpha,
          "middle of smeared symbol must stay full opacity",
        ).toBeGreaterThanOrEqual(253);
        expect(
          smear.fullTileTopAlpha,
          "full-cell tile keeps full cover at top edge",
        ).toBe(255);
        expect(
          smear.fullTileBottomAlpha,
          "full-cell tile keeps full cover at bottom edge",
        ).toBe(255);
      }

      const samplePoint = await page.evaluate(() => {
        const api = Reflect.get(window, "__blurApi") as {
          samplePoint: [number, number];
        };
        return api.samplePoint;
      });
      const [base] = await colorsAt(page, [samplePoint]);
      for (let step = 0; step <= 20; step += 1) {
        const blur = Number((step * 0.05).toFixed(2));
        await page.evaluate((b) => {
          const api = Reflect.get(window, "__blurApi") as {
            rollBlur: (v: number) => void;
          };
          api.rollBlur(b);
        }, blur);
        const [mid] = await colorsAt(page, [samplePoint]);
        for (let ch = 0; ch < 3; ch += 1) {
          expect(
            Math.abs(mid![ch]! - base![ch]!),
            `${boardName} board / ${symName} symbol at blur=${blur} channel ${ch}`,
          ).toBeLessThanOrEqual(MAX_COLOR_DRIFT);
        }
      }

      await page.evaluate(() => {
        const api = Reflect.get(window, "__blurApi") as { stop: () => void };
        api.stop();
        document.getElementById("blur-proof-canvas")?.remove();
      });
    }
  }
});
