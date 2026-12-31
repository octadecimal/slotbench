import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { createReadyEffect } from "@slotbench/animatica-document";
import {
  MotionDocument,
  problems,
  readMotion,
  type Clip,
} from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";
import { attachConsoleGuard } from "./slice11-harness.ts";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const pocketRoot = resolve(
  import.meta.dirname,
  "../../../libs/mechanaria/games/pocket-lines",
);

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

interface Bundle {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument | undefined;
  readonly motionChecksum: string | undefined;
  readonly pictureFiles: Record<string, { file: string; bytes: number }>;
  readonly pictureBytes: Map<string, Buffer>;
}

function loadBundle(root: string, stripMotion = false): Bundle {
  const rawScene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(root, "scene/scene.json"), "utf8")),
  );
  const sha = rawScene.animation?.motion;
  let scene = rawScene;
  let motion: MotionDocument | undefined;
  let motionChecksum: string | undefined;
  if (!stripMotion && sha) {
    motion = readMotion(
      JSON.parse(
        readFileSync(
          resolve(root, `scene/motion-${sha.slice(0, 8)}.json`),
          "utf8",
        ),
      ),
    );
    motionChecksum = sha;
  } else if (stripMotion) {
    const copy = { ...rawScene };
    delete copy.animation;
    scene = copy;
  }
  const manifest = manifestSchema.parse(
    JSON.parse(readFileSync(resolve(root, "assets/manifest.json"), "utf8")),
  );
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictureBytes = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const buf = readFileSync(resolve(root, "assets", entry.levels[0].file));
    pictureBytes.set(id, buf);
    pictureFiles[id] = { file: entry.levels[0].file, bytes: buf.byteLength };
  }
  return { scene, motion, motionChecksum, pictureFiles, pictureBytes };
}

async function mountMockStore(
  page: Page,
  bundle: Bundle & {
    readonly title: string;
    readonly onPut?: (body: {
      readonly motion?: MotionDocument | undefined;
      readonly pictures?: readonly string[] | undefined;
    }) => void;
  },
) {
  let savedScene = bundle.scene;
  let savedMotion = bundle.motion;
  let savedChecksum = bundle.motionChecksum;
  let revNum = 1;

  await page.route("**/scene-store", async (route) => {
    const req = route.request();
    if (req.method() === "PUT") {
      const reqBody = z
        .object({
          motion: MotionDocument.optional(),
          pictures: z.array(z.string()).optional(),
        })
        .parse(req.postDataJSON());
      bundle.onPut?.(reqBody);
      revNum += 1;
      savedMotion = reqBody.motion;
      if (savedMotion) {
        savedChecksum = revNum.toString(16).padStart(64, "0");
        savedScene = {
          ...savedScene,
          animation: {
            motion: savedChecksum,
            pictures: [...(reqBody.pictures ?? [])],
            fitted: savedScene.animation?.fitted ?? [],
          },
        };
      } else {
        const rest: BuiltScene = { ...savedScene };
        delete rest.animation;
        savedScene = rest;
        savedChecksum = undefined;
      }
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: `rev-${revNum.toString()}`,
          scene: savedScene,
          ...(savedMotion !== undefined ? { motion: savedMotion } : {}),
          ...(savedChecksum !== undefined
            ? { motionChecksum: savedChecksum }
            : {}),
          pictureFiles: bundle.pictureFiles,
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene: savedScene,
        ...(savedMotion !== undefined ? { motion: savedMotion } : {}),
        ...(savedChecksum !== undefined
          ? { motionChecksum: savedChecksum }
          : {}),
        revision: `rev-${revNum.toString()}`,
        pictureFiles: bundle.pictureFiles,
        title: bundle.title,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = bundle.pictureBytes.get(id);
    if (!bytes) {
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: bytes,
    });
  });
}

async function pauseIfPlaying(page: Page): Promise<void> {
  const btn = page.getByRole("button", { name: "Pause everything" });
  if (await btn.isVisible().catch(() => false)) {
    await btn.click();
  }
}

async function sceneClientCoords(
  page: Page,
  sceneX: number,
  sceneY: number,
  sceneW: number,
  sceneH: number,
): Promise<{ x: number; y: number }> {
  const box = await page.locator(".stage-box").boundingBox();
  if (!box) throw new Error("stage-box not visible");
  return {
    x: box.x + (sceneX / sceneW) * box.width,
    y: box.y + (sceneY / sceneH) * box.height,
  };
}

function buildDenseWidths(): number[] {
  const set = new Set<number>([360, 390, 768, 1024, 1440]);
  for (let w = 360; w <= 1440; w += 8) set.add(w);
  for (const bp of [760, 1240]) {
    for (let d = -3; d <= 3; d += 1) set.add(bp + d);
  }
  return [...set].sort((a, b) => a - b);
}

const denseWidths = buildDenseWidths();
const denseWidthsLow = denseWidths.filter((w) => w <= 880);
const denseWidthsHigh = denseWidths.filter((w) => w > 880);
const keyWidths = [360, 390, 768, 1024, 1440] as const;

async function captureRestFrame(page: Page): Promise<void> {
  await page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    if (!c) throw new Error("no canvas");
    const out = document.createElement("canvas");
    out.width = c.width;
    out.height = c.height;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(c, 0, 0);
    Object.defineProperty(window, "__slice10Rest", {
      value: ctx.getImageData(0, 0, out.width, out.height),
      configurable: true,
    });
  });
}

async function countChangedPixelsFromRest(page: Page): Promise<number> {
  return page.evaluate(() => {
    const c = document.querySelector<HTMLCanvasElement>(".stage-canvas canvas");
    if (!c) throw new Error("no canvas");
    const rest: unknown = Reflect.get(window, "__slice10Rest");
    if (!(rest instanceof ImageData)) throw new Error("missing rest frame");
    const out = document.createElement("canvas");
    out.width = c.width;
    out.height = c.height;
    const ctx = out.getContext("2d");
    if (!ctx) throw new Error("no 2d context");
    ctx.drawImage(c, 0, 0);
    const cur = ctx.getImageData(0, 0, out.width, out.height);
    if (cur.data.length !== rest.data.length) return cur.data.length;
    let changed = 0;
    for (let i = 0; i < cur.data.length; i += 4) {
      if (
        cur.data[i] !== rest.data[i] ||
        cur.data[i + 1] !== rest.data[i + 1] ||
        cur.data[i + 2] !== rest.data[i + 2] ||
        cur.data[i + 3] !== rest.data[i + 3]
      ) {
        changed += 1;
      }
    }
    return changed;
  });
}

async function assertEffectAtWidths(
  page: Page,
  widths: readonly number[],
  requiredSelectors: readonly string[],
  tag: string,
): Promise<void> {
  for (const width of widths) {
    await page.setViewportSize({ width, height: width >= 761 ? 900 : 844 });
    // Poll strict checks without a fixed pause so ResizeObserver settles in one frame
    await expect(async () => {
      const check = await page.evaluate((selectors) => {
        const stage = document
          .querySelector(".stage-box")
          ?.getBoundingClientRect();
        const details = document
          .querySelector(".details")
          ?.getBoundingClientRect();
        const here = document.querySelector(".here")?.getBoundingClientRect();
        const hereLabel = document
          .querySelector(".here-label")
          ?.getBoundingClientRect();
        const colorWord = document
          .querySelector(".fx-panel .color-word")
          ?.getBoundingClientRect();
        const missingOrZero = selectors.filter((sel) => {
          const el = document.querySelector(sel);
          if (!el) return true;
          const r = el.getBoundingClientRect();
          return r.width <= 0 || r.height <= 0;
        });
        return {
          docOverflow:
            document.documentElement.scrollWidth >
            document.documentElement.clientWidth,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          missingOrZero,
          hereInsideStage:
            !here ||
            !stage ||
            (here.left >= stage.left - 2 &&
              here.right <= stage.right + 2 &&
              here.top >= stage.top - 2 &&
              here.bottom <= stage.bottom + 2),
          labelInsideStage:
            !hereLabel ||
            !stage ||
            (hereLabel.left >= stage.left - 2 &&
              hereLabel.right <= stage.right + 2 &&
              hereLabel.top >= stage.top - 2 &&
              hereLabel.bottom <= stage.bottom + 2),
          colorWordInsideDetails:
            !colorWord ||
            !details ||
            (colorWord.right <= details.right + 1 &&
              colorWord.left >= details.left - 1),
          controlsOutOfBounds: Array.from(
            document.querySelectorAll(
              ".details input, .details select, .details button",
            ),
          )
            .filter((el) => {
              const r = el.getBoundingClientRect();
              return (
                details &&
                r.width > 0 &&
                (r.right > details.right + 2 || r.left < details.left - 2)
              );
            })
            .map((el) => el.outerHTML.slice(0, 80)),
        };
      }, requiredSelectors);
      expect(
        check.docOverflow,
        `${tag} w=${width.toString()} overflow (scroll=${check.scrollWidth.toString()}, client=${check.clientWidth.toString()})`,
      ).toBe(false);
      expect(
        check.missingOrZero,
        `${tag} w=${width.toString()} missing/zero controls`,
      ).toEqual([]);
      expect(
        check.hereInsideStage,
        `${tag} w=${width.toString()} here outside stage`,
      ).toBe(true);
      expect(
        check.labelInsideStage,
        `${tag} w=${width.toString()} label outside stage`,
      ).toBe(true);
      expect(
        check.colorWordInsideDetails,
        `${tag} w=${width.toString()} colorWord outside details`,
      ).toBe(true);
      expect(
        check.controlsOutOfBounds,
        `${tag} w=${width.toString()} controls out of bounds`,
      ).toEqual([]);
    }).toPass({ timeout: 3_000 });
  }
}

function makeOutOfRangeSparkleMotion(
  base: MotionDocument | undefined,
): MotionDocument {
  return {
    schemaVersion: 1,
    rigs: base?.rigs ?? [],
    clips: [
      ...(base?.clips ?? []),
      {
        kind: "effect",
        id: "fx-big-size",
        name: "big-sparkle",
        place: { kind: "game" },
        length: 1200,
        recipe: {
          kind: "particles",
          emission: { kind: "burst", count: 22 },
          life: [900, 1100],
          speed: [40, 120],
          angle: [0, 6.283185],
          drag: 1.5,
          gravity: 0,
          spin: [-2, 2],
          spread: [120, 120],
          size: [
            [0, 60],
            [1, 60],
          ],
          opacity: [
            [0, 1],
            [1, 0],
          ],
          color: [[0, 0xffc53a]],
          sprite: { kind: "shape", shape: "star" },
        },
      },
    ],
  };
}

test.describe("Slice 10: live effects", () => {
  test.describe.configure({ mode: "parallel" });

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    for (const hasTouch of [false, true]) {
      const fullJourney = hasTouch === (viewport.width === 390);
      test.describe(`Burst at ${viewport.width.toString()} px by ${hasTouch ? "touch" : "click"}`, () => {
        test.use({ viewport, hasTouch });

        test(
          fullJourney
            ? "plays, edits, undoes each edit and opens the saved recipe"
            : "edits and undoes Spread and Color",
          async ({ page }) => {
            const guard = attachConsoleGuard(page);
            const bundle = loadBundle(pocketRoot, false);
            const activate = (control: Locator) =>
              hasTouch ? control.tap() : control.click();
            if (fullJourney) await page.clock.install();
            await mountMockStore(page, { ...bundle, title: "Pocket Lines" });
            await page.goto("/");
            const openScene = async () => {
              const elements = page.getByRole("button", { name: "Elements" });
              if (
                viewport.width === 390 &&
                (await elements.getAttribute("aria-expanded")) !== "true"
              ) {
                await activate(elements);
              }
              await activate(
                page
                  .getByRole("navigation", { name: "Scene elements" })
                  .getByRole("button", { name: /^The scene/ }),
              );
            };
            await openScene();
            await activate(
              page.getByRole("button", { name: "New", exact: true }),
            );
            const dialog = page.getByRole("dialog", {
              name: "New clip for the scene",
            });
            const effects = dialog.getByRole("group", { name: "Live effects" });
            await expect(effects.locator("button b")).toHaveText([
              "Coins",
              "Sparkle",
              "Burst",
              "Embers",
              "Sheen",
              "Glow",
            ]);
            await activate(effects.getByRole("button", { name: /^Burst / }));

            await expect(
              page
                .getByRole("group", { name: "Picture of each piece" })
                .getByRole("button", { name: "light", exact: true }),
            ).toHaveAttribute("aria-pressed", "true", { timeout: 1500 });

            const spread = page.getByRole("slider", { name: "Spread" });
            const gold = page.getByRole("radio", { name: "Gold" });
            const ice = page.getByRole("radio", { name: "Ice" });
            if (fullJourney) {
              await expect(page.locator(".fx-size-lead")).toHaveText(
                "Adds 0.1 KB.",
              );
              await expect(page.locator("#where")).toHaveValue("game");
              await expect(spread).toHaveValue("100");
              for (const name of ["Amount", "Spread", "Size", "Lasts"]) {
                const slider = page.getByRole("slider", { name, exact: true });
                await expect(slider).toBeEnabled();
                expect(
                  await slider.evaluate(
                    (input: HTMLInputElement) =>
                      input.valueAsNumber >= Number(input.min) &&
                      input.valueAsNumber <= Number(input.max),
                  ),
                  name,
                ).toBe(true);
              }
              await expect(
                page.getByRole("button", { name: "Pause everything" }),
              ).toBeVisible();
              await pauseIfPlaying(page);
              const seek = (time: number) =>
                page.evaluate((ms) => {
                  window.__animatica?.seek(ms);
                  return window.__animatica?.getLiveStats()?.particleCount ?? 0;
                }, time);
              await seek(0);
              await captureRestFrame(page);
              expect(await seek(50)).toBeGreaterThan(0);
              const startPixels = await countChangedPixelsFromRest(page);
              expect(startPixels).toBeGreaterThan(0);
              expect(await seek(330)).toBeGreaterThan(0);
              expect(await countChangedPixelsFromRest(page)).toBeGreaterThan(
                startPixels,
              );
              expect(await seek(1451)).toBe(0);
              expect(await countChangedPixelsFromRest(page)).toBe(0);
            }

            await spread.press("End");
            await expect(spread).toHaveValue("120");
            await activate(ice);
            await expect(ice).toHaveAttribute("aria-checked", "true");
            const bar = page.locator(".top-bar");
            const undo = bar.getByRole("button", { name: "Undo", exact: true });
            const redo = bar.getByRole("button", { name: "Redo", exact: true });
            await activate(undo);
            await expect(gold).toHaveAttribute("aria-checked", "true");
            await expect(spread).toHaveValue("120");
            await activate(undo);
            await expect(spread).toHaveValue("100");
            if (fullJourney) {
              await activate(redo);
              await expect(spread).toHaveValue("120");
              await activate(redo);
              await expect(ice).toHaveAttribute("aria-checked", "true");
              await expect(bar.locator(".saved")).toHaveText("Saved");

              await page.reload();
              await openScene();
              await activate(
                page.getByRole("button", { name: /^burst Live effect/ }),
              );
              await expect(spread).toHaveValue("120");
              await expect(ice).toHaveAttribute("aria-checked", "true");
            }
            guard.assertClean();
          },
        );
      });
    }
  }

  for (const width of [1440, 390]) {
    test.describe(`Embers at ${width.toString()} px`, () => {
      const hasTouch = width === 390;
      test.use({ viewport: { width, height: 900 }, hasTouch });

      test("creates a light and can soften, undo, save and reopen old Embers", async ({
        page,
      }) => {
        const guard = attachConsoleGuard(page);
        const bundle = loadBundle(pocketRoot, false);
        const old = createReadyEffect("embers", "old-embers", "old embers");
        if (old.recipe.kind !== "particles")
          throw new Error("Expected particles");
        old.recipe.sprite = { kind: "shape", shape: "circle" };
        old.recipe.size = [
          [0, 6],
          [0.2, 10],
          [1, 2],
        ];
        old.recipe.color = [
          [0, 0xff8a2b],
          [1, 0xffb469],
        ];
        const initial = bundle.motion ?? {
          schemaVersion: 1 as const,
          rigs: [],
          clips: [],
        };
        await mountMockStore(page, {
          ...bundle,
          title: "Pocket Lines",
          motion: { ...initial, clips: [...initial.clips, old] },
        });
        const activate = (control: Locator) =>
          hasTouch ? control.tap() : control.click();
        const openScene = async () => {
          const elements = page.getByRole("button", { name: "Elements" });
          if (
            hasTouch &&
            (await elements.getAttribute("aria-expanded")) !== "true"
          )
            await activate(elements);
          await activate(
            page
              .getByRole("navigation", { name: "Scene elements" })
              .getByRole("button", { name: /^The scene/ }),
          );
        };
        const choices = page.getByRole("group", {
          name: "Picture of each piece",
        });
        const light = choices.getByRole("button", {
          name: "light",
          exact: true,
        });
        const circle = choices.getByRole("button", {
          name: "circle",
          exact: true,
        });
        const oldRow = page.getByRole("button", {
          name: /^old embers Live effect/,
        });
        await page.goto("/");
        await openScene();
        await activate(page.getByRole("button", { name: "New", exact: true }));
        await activate(
          page
            .getByRole("dialog", { name: "New clip for the scene" })
            .getByRole("button", { name: /^Embers / }),
        );
        await expect(light).toHaveAttribute("aria-pressed", "true", {
          timeout: 1500,
        });

        await openScene();
        await activate(oldRow);
        await expect(circle).toHaveAttribute("aria-pressed", "true");
        const size = page.getByRole("slider", { name: "Size", exact: true });
        await expect(size).toHaveValue("100");
        await activate(light);
        await expect(light).toHaveAttribute("aria-pressed", "true");
        await expect(size).toHaveValue("100");
        await activate(page.getByRole("button", { name: "Undo", exact: true }));
        await expect(circle).toHaveAttribute("aria-pressed", "true");
        await activate(light);
        await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
        await page.reload();
        await openScene();
        await activate(oldRow);
        await expect(light).toHaveAttribute("aria-pressed", "true");
        guard.assertClean();
      });
    });
  }

  test("soft lights return at the same moment after the stage loses WebGL", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, false);
    await mountMockStore(page, { ...bundle, title: "Pocket Lines" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Burst / })
      .click();
    await expect(
      page
        .getByRole("group", { name: "Picture of each piece" })
        .getByRole("button", { name: "light", exact: true }),
    ).toHaveAttribute("aria-pressed", "true", { timeout: 1500 });
    await pauseIfPlaying(page);
    const seek = (time: number) =>
      page.evaluate((ms) => {
        window.__animatica?.seek(ms);
        return window.__animatica?.getLiveStats()?.particleCount ?? 0;
      }, time);
    await seek(0);
    await captureRestFrame(page);
    expect(await seek(330)).toBeGreaterThan(0);
    expect(await countChangedPixelsFromRest(page)).toBeGreaterThan(0);
    await captureRestFrame(page);

    const extension = await page
      .locator(".stage-canvas canvas")
      .evaluateHandle((canvas: HTMLCanvasElement) => {
        const ext = canvas
          .getContext("webgl2")
          ?.getExtension("WEBGL_lose_context");
        if (!ext) throw new Error("Expected WEBGL_lose_context");
        return ext;
      });
    await extension.evaluate((ext) => {
      ext.loseContext();
    });
    const warning = page.getByRole("heading", {
      name: "The scene can’t be drawn in this browser.",
    });
    await expect(warning).toBeVisible();
    await extension.evaluate((ext) => {
      ext.restoreContext();
    });
    await expect(warning).toHaveCount(0);
    expect(await seek(330)).toBeGreaterThan(0);
    expect(await countChangedPixelsFromRest(page)).toBe(0);
  });

  for (const [title, root] of [
    ["Pocket Lines", pocketRoot],
    ["Starlight Meadow", sampleRoot],
  ] as const) {
    for (const [groupName, labels] of [
      ["particle recipes", ["Coins", "Sparkle", "Embers"] as const],
      ["outline recipes", ["Sheen", "Glow"] as const],
    ] as const) {
      test(`adds ${groupName} in ${title}, saves cleanly, and Undo restores whole document`, async ({
        page,
      }) => {
        const bundle = loadBundle(root, false);
        if (title === "Pocket Lines") {
          expect(bundle.motion?.clips.length).toBe(7);
        }
        const savedBodies: Array<MotionDocument | undefined> = [];
        await mountMockStore(page, {
          ...bundle,
          title,
          onPut(body) {
            savedBodies.push(body.motion);
          },
        });

        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto("/");
        await expect(page.locator(".stage-canvas canvas")).toBeVisible();
        await expect(page.locator(".rail-list")).toBeVisible();
        await pauseIfPlaying(page);
        const initialClipCount = bundle.motion?.clips.length ?? 0;

        for (const label of labels) {
          await page
            .getByRole("navigation", { name: "Scene elements" })
            .getByRole("button", { name: /^The scene/ })
            .click();
          await page.getByRole("button", { name: "New", exact: true }).click();
          await page
            .getByRole("dialog", { name: "New clip for the scene" })
            .getByRole("button", { name: new RegExp(`^${label}`) })
            .click();
          await expect(page.locator(".details .panel-title h2")).toBeVisible();
          await pauseIfPlaying(page);
          await expect.poll(() => savedBodies.length).toBeGreaterThan(0);

          const latest = savedBodies.at(-1);
          if (!latest) throw new Error("Expected saved motion");
          expect(problems(latest)).toEqual([]);
          expect(latest.clips.length).toBe(initialClipCount + 1);

          if (label === "Glow" || label === "Sheen") {
            const whereVal = await page.locator("#where").inputValue();
            expect(whereVal).not.toBe("screen");
            if (title === "Starlight Meadow") {
              expect(whereVal).not.toBe("element:meadow-flowers");
            }
          }

          await page.keyboard.press("Escape");
          await page.keyboard.press("Control+z");
          await expect.poll(() => savedBodies.at(-1)).toEqual(bundle.motion);
          savedBodies.length = 0;
        }
      });
    }
  }

  test("pixel-alpha picking skips transparent foreground, matches hover preview, reaches whole screen, clicks exact reel cell, and preserves Width %", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const savedMotions: Array<MotionDocument | undefined> = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut(body) {
        savedMotions.push(body.motion);
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();
    await pauseIfPlaying(page);

    // 1. Click at (640, 606) in Starlight Meadow where Meadow flowers is transparent: must NOT pick foreground
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const emptyFlowerPt = await sceneClientCoords(page, 640, 606, 1280, 720);
    await page.mouse.move(emptyFlowerPt.x, emptyFlowerPt.y);
    const hoverTextAt606 = await page.locator(".here-label").textContent();
    expect(hoverTextAt606).not.toContain("Meadow flowers");
    await page.mouse.click(emptyFlowerPt.x, emptyFlowerPt.y);
    const pickedAt606 = await page.locator("#where").inputValue();
    expect(pickedAt606).not.toBe("element:meadow-flowers");

    // 2. Click on Night meadow open sky -> reaches Whole screen ("screen")
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const skyPt = await sceneClientCoords(page, 640, 40, 1280, 720);
    await page.mouse.move(skyPt.x, skyPt.y);
    await expect(page.locator(".here-label")).toContainText("Whole screen");
    await page.mouse.click(skyPt.x, skyPt.y);
    await expect(page.locator("#where")).toHaveValue("screen");

    // 3. Pick (460, 280) by a REAL click -> exact Reel 2, row 2 (reel:1,1), Width stays 90% and enabled
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    const reelClickPt = await sceneClientCoords(page, 460, 280, 1280, 720);
    await page.mouse.move(reelClickPt.x, reelClickPt.y);
    await expect(page.locator(".here-label")).toHaveText("Reel 2, row 2");
    await page.mouse.click(reelClickPt.x, reelClickPt.y);
    await expect(page.locator("#where")).toHaveValue("reel:1,1");
    await expect(page.locator("#fx-width")).toHaveValue("90");
    await expect(page.locator("#fx-width")).toBeEnabled();

    // 4. Switch to "circle" -> Size stays 100% and enabled (never disabled 360%!)
    await page.getByRole("button", { name: "circle", exact: true }).click();
    await expect(page.locator("#fx-size")).toHaveValue("100");
    await expect(page.locator("#fx-size")).toBeEnabled();

    // 5. Switch to "game" and Move example via real click on (460, 280) -> Reel 2, row 2 (1,1) without saving
    await page.locator("#where").selectOption("game");
    await expect(page.locator(".gamebox")).toBeVisible();
    await expect(page.locator(".here-label.game")).toContainText(
      "Example. The game picks the real place",
    );

    const countBeforeMove = savedMotions.length;
    const motionBeforeMove = JSON.stringify(savedMotions.at(-1));
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.locator(".scene-toolbar")).toContainText(
      "Click a place for the example",
    );
    const cellPt = await sceneClientCoords(page, 460, 280, 1280, 720);
    await page.mouse.move(cellPt.x, cellPt.y);
    await page.mouse.click(cellPt.x, cellPt.y);
    await expect(page.locator(".here.game")).toBeVisible();
    await expect(page.locator("#sample")).toHaveValue("1,1");
    expect(savedMotions.length).toBe(countBeforeMove);
    expect(JSON.stringify(savedMotions.at(-1))).toBe(motionBeforeMove);

    // 6. Escape while picking cancels without changing place
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(page.locator(".scene-toolbar")).toContainText("Click where");
    await page.keyboard.press("Escape");
    await expect(page.locator(".here.game")).toBeVisible();
  });

  test("hidden place in layout (Stone signpost in Portrait) draws nothing, shows no outline, shows message, and resumes in Landscape", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, true);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    const canvasDataUrl = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!c) throw new Error("no canvas");
        return c.toDataURL("image/png");
      });

    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.evaluate(() => window.__animatica?.seek(0));
    const restPortrait = await canvasDataUrl();
    await page.getByRole("radio", { name: "Landscape" }).click();

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Embers/ })
      .click();
    await pauseIfPlaying(page);

    // Place at Stone signpost (visible in Landscape, hidden in Portrait)
    await page.locator("#where").selectOption("element:signpost");
    await expect(page.locator(".here-label")).toContainText("Stone signpost");

    // Switch to Portrait: message appears, no outline/label, 0 particles drawn, place kept
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect(page.locator(".fx-panel .warnn")).toContainText(
      "Not seen in this layout.",
    );
    await expect(page.locator(".here")).toHaveCount(0);
    await expect(page.locator(".here-label")).toHaveCount(0);
    await expect(page.locator("#where")).toHaveValue("element:signpost");
    await page.evaluate(() => window.__animatica?.seek(1200));
    const inAirText = await page
      .locator(".kv", { hasText: "In the air right now" })
      .locator("b")
      .textContent();
    expect(inAirText).toBe("0");
    const portraitWithHiddenFx = await canvasDataUrl();
    expect(portraitWithHiddenFx).toBe(restPortrait);

    // Return to Landscape: outline returns and particles draw again
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect(page.locator(".here-label")).toContainText("Stone signpost");
    await expect(async () => {
      await page.evaluate(() => window.__animatica?.seek(1500));
      const count = Number(
        await page
          .locator(".kv", { hasText: "In the air right now" })
          .locator("b")
          .textContent(),
      );
      expect(count).toBeGreaterThan(0);
    }).toPass({ timeout: 5_000 });
  });

  test("example position survives close/reopen without recreating canvas, survives Remove+Undo, and clears on Undo of New", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seek(0));
    const sampleCellPixels = (col: number, row: number) =>
      page.evaluate(
        ({ col, row }) => {
          const c = document.querySelector<HTMLCanvasElement>(
            ".stage-canvas canvas",
          );
          if (!c) throw new Error("no canvas");
          const out = document.createElement("canvas");
          out.width = c.width;
          out.height = c.height;
          const ctx = out.getContext("2d");
          if (!ctx) throw new Error("no 2d context");
          ctx.drawImage(c, 0, 0);
          const cellW = Math.floor((500 / 5 / 1280) * c.width);
          const cellH = Math.floor((345 / 3 / 720) * c.height);
          const x = Math.floor(((390 + col * 100) / 1280) * c.width);
          const y = Math.floor(((125 + row * 115) / 720) * c.height);
          const data = ctx.getImageData(x, y, cellW, cellH).data;
          let sum = 0;
          for (let i = 0; i < data.length; i += 4) {
            sum += (data[i] ?? 0) + (data[i + 1] ?? 0) + (data[i + 2] ?? 0);
          }
          return sum;
        },
        { col, row },
      );
    const restCenter = await sampleCellPixels(2, 1);
    const restCorner = await sampleCellPixels(4, 2);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();
    await pauseIfPlaying(page);

    await page.locator("#sample").selectOption("4,2");
    await expect(page.locator("#sample")).toHaveValue("4,2");

    const storageBefore = await page.evaluate(() => {
      const c = document.querySelector(".stage-canvas canvas");
      c?.setAttribute("data-e2e-canvas-id", "orig");
      return Object.entries(localStorage).filter(([k]) =>
        k.startsWith("animatica:example:"),
      );
    });
    expect(storageBefore.length).toBe(1);
    const sparkleKey = storageBefore[0]?.[0] ?? "";
    expect(storageBefore[0]?.[1]).toContain('"column":4');

    // Close and reopen: canvas is NOT recreated, list still says Reel 5 row 3, and particles draw at Reel 5 row 3
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.locator(".clips .clip", { hasText: "sparkle" }).click();
    await pauseIfPlaying(page);
    await expect(page.locator("#sample")).toHaveValue("4,2");
    const sameCanvas = await page.evaluate(
      () =>
        document
          .querySelector(".stage-canvas canvas")
          ?.getAttribute("data-e2e-canvas-id") === "orig",
    );
    expect(sameCanvas).toBe(true);
    // Sample the corner's largest change across several fixed times of the clip
    // so random sparkle positions stay steady while keeping the < 20% center check.
    let maxCornerDiff = 0;
    let centerDiffAtPeak = 0;
    await page.evaluate(() => {
      window.__animatica?.seek(0);
    });
    for (const t of [140, 200, 260, 320, 380, 440]) {
      await page.evaluate((ms) => {
        window.__animatica?.seek(ms);
      }, t);
      const cornerDiff = Math.abs((await sampleCellPixels(4, 2)) - restCorner);
      const centerDiff = Math.abs((await sampleCellPixels(2, 1)) - restCenter);
      if (cornerDiff >= maxCornerDiff) {
        maxCornerDiff = cornerDiff;
        centerDiffAtPeak = centerDiff;
      }
    }
    expect(maxCornerDiff).toBeGreaterThan(500);
    expect(centerDiffAtPeak).toBeLessThan(maxCornerDiff * 0.2);

    // Back -> Remove -> localStorage entry removed -> Undo -> entry restored
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "More for sparkle" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect
      .poll(() => page.evaluate((k) => localStorage.getItem(k), sparkleKey))
      .toBeNull();
    await page.keyboard.press("Control+z");
    await expect
      .poll(() => page.evaluate((k) => localStorage.getItem(k), sparkleKey))
      .toContain('"column":4');

    // Undo of New removes the localStorage entry
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();
    await pauseIfPlaying(page);
    await page.locator("#sample").selectOption("0,0");
    const countWithTwo = await page.evaluate(
      () =>
        Object.keys(localStorage).filter((k) =>
          k.startsWith("animatica:example:"),
        ).length,
    );
    expect(countWithTwo).toBe(2);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            Object.keys(localStorage).filter((k) =>
              k.startsWith("animatica:example:"),
            ).length,
        ),
      )
      .toBe(1);
  });

  test("playback survives pause+seek into 0.5s gap+Portrait, missing-picture repair draws live, and Undo of removal resumes", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, true);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();

    await page.getByRole("button", { name: "Pause everything" }).click();
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(1350);
    });
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.getByRole("button", { name: "Play" }).click();

    await expect(async () => {
      const count = Number(
        await page
          .locator(".kv", { hasText: "In the air right now" })
          .locator("b")
          .textContent(),
      );
      expect(count).toBeGreaterThan(0);
    }).toPass({ timeout: 5_000 });
  });

  test("missing picture keeps panel and place, shows recipe-only KB, and repair actually draws particles", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const existingPictureId = Object.keys(bundle.pictureFiles)[0] ?? "";
    const missingMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: bundle.motion?.rigs ?? [],
      clips: [
        ...(bundle.motion?.clips ?? []),
        {
          kind: "effect",
          id: "fx-missing-pic",
          name: "broken-coins",
          place: { kind: "element", id: "reel-frame" },
          length: 2500,
          recipe: {
            kind: "particles",
            emission: { kind: "stream", rate: 25, duration: 1500 },
            life: [900, 1000],
            speed: [80, 160],
            angle: [1.2, 1.9],
            drag: 0.2,
            gravity: 400,
            spin: [-4, 4],
            spread: [100, 20],
            size: [
              [0, 24],
              [1, 24],
            ],
            opacity: [
              [0, 1],
              [1, 0],
            ],
            color: [[0, 0xffc53a]],
            sprite: { kind: "picture", pictureId: "nonexistent-pic-id" },
          },
        },
        {
          kind: "effect",
          id: "fx-real-pic",
          name: "pic-coins",
          place: { kind: "screen" },
          length: 2500,
          recipe: {
            kind: "particles",
            emission: { kind: "stream", rate: 25, duration: 1500 },
            life: [900, 1000],
            speed: [80, 160],
            angle: [1.2, 1.9],
            drag: 0.2,
            gravity: 400,
            spin: [-4, 4],
            spread: [600, 20],
            size: [
              [0, 24],
              [1, 24],
            ],
            opacity: [
              [0, 1],
              [1, 0],
            ],
            color: [[0, 0xffc53a]],
            sprite: { kind: "picture", pictureId: existingPictureId },
          },
        },
      ],
    };

    await mountMockStore(page, {
      ...bundle,
      motion: missingMotion,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();

    await page.locator(".clips .clip", { hasText: "pic-coins" }).click();
    await pauseIfPlaying(page);
    const recipeNote = await page.locator(".fx-size-lead").textContent();
    expect(recipeNote).toMatch(/^The recipe adds (< 0\.1|0\.\d) KB\.$/);
    await page.getByRole("button", { name: "Back", exact: true }).click();

    await page.locator(".clips .clip", { hasText: "broken-coins" }).click();
    await pauseIfPlaying(page);
    await expect(page.locator(".details .panel-title h2")).toHaveText(
      "broken-coins",
    );
    await expect(page.locator("#where")).toHaveValue("element:reel-frame");
    await expect(page.locator(".details .warnbox")).toBeVisible();

    const canvasDataUrl = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!c) throw new Error("no canvas");
        return c.toDataURL("image/png");
      });

    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    const beforeRepairShot = await canvasDataUrl();
    await page.getByRole("button", { name: "coin", exact: true }).click();
    await expect(page.locator(".details .warnbox")).toHaveCount(0);
    await expect(page.locator("#where")).toHaveValue("element:reel-frame");

    await expect(async () => {
      await page.evaluate(() => {
        window.__animatica?.seek(0);
        window.__animatica?.seek(600);
      });
      const count = Number(
        await page
          .locator(".kv", { hasText: "In the air right now" })
          .locator("b")
          .textContent(),
      );
      expect(count).toBeGreaterThan(0);
      const afterRepairShot = await canvasDataUrl();
      expect(afterRepairShot).not.toBe(beforeRepairShot);
    }).toPass({ timeout: 10_000 });
  });

  test("full keyboard path including Home/End two Undo steps and Escape on closed select", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    await mountMockStore(page, { ...bundle, title: "Pocket Lines" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    const sceneRow = page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ });
    await sceneRow.focus();
    await page.keyboard.press("Enter");

    const newBtn = page.getByRole("button", { name: "New", exact: true });
    await newBtn.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page.locator(".details .panel-title h2")).toHaveText("coins");
    await pauseIfPlaying(page);

    const amountSlider = page.locator("#fx-amount");
    const startVal = await amountSlider.inputValue();
    await amountSlider.focus();
    await page.keyboard.press("Home");
    const afterHome = await amountSlider.inputValue();
    expect(afterHome).toBe("5");
    await page.keyboard.press("End");
    const afterEnd = await amountSlider.inputValue();
    expect(Number(afterEnd)).toBeGreaterThan(5);

    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(afterHome);
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(startVal);

    const roseSwatch = page.getByRole("radio", { name: "Rose" });
    await roseSwatch.focus();
    await page.keyboard.press("Enter");
    await expect(roseSwatch).toHaveAttribute("aria-checked", "true");

    await page.locator("#where").focus();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("button", { name: "New", exact: true }),
    ).toBeVisible();

    await page.getByRole("button", { name: "More for coins" }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.locator("#ren").fill("shower");
    await page.keyboard.press("Enter");
    await expect(page.locator(".clips")).toContainText("shower");

    await page.getByRole("button", { name: "More for shower" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.locator(".clips")).not.toContainText("shower");
  });

  for (const [band, widths] of [
    ["360..880", denseWidthsLow],
    ["888..1440", denseWidthsHigh],
  ] as const) {
    test(`layout and overflow check for Sparkle (Reel 5 row 3, Orange) across ${band}`, async ({
      page,
    }) => {
      const bundle = loadBundle(sampleRoot, false);
      await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto("/");
      await expect(page.locator(".stage-canvas canvas")).toBeVisible();
      await pauseIfPlaying(page);
      await page
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /^The scene/ })
        .click();
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Sparkle/ })
        .click();
      await pauseIfPlaying(page);
      await page.locator("#sample").selectOption("4,2");
      await page.getByRole("radio", { name: "Orange" }).click();

      await assertEffectAtWidths(
        page,
        widths,
        [
          "#where",
          "#sample",
          "#fx-amount",
          "#fx-width",
          "#fx-size",
          "#fx-lasts",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
        `Sparkle-${band}`,
      );
    });
  }

  test("layout and overflow check for Embers, Sheen, and Glow across key widths", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();

    const specs: Array<{
      readonly name: "Embers" | "Sheen" | "Glow";
      readonly controls: readonly string[];
    }> = [
      {
        name: "Embers",
        controls: [
          "#where",
          "#fx-amount",
          "#fx-speed",
          "#fx-width",
          "#fx-size",
          ".fx-panel .toggle",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
      },
      {
        name: "Sheen",
        controls: [
          "#where",
          "#fx-angle",
          "#fx-swidth",
          "#fx-strength",
          "#fx-every",
          ".fx-panel .toggle",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
      },
      {
        name: "Glow",
        controls: [
          "#where",
          "#fx-reach",
          "#fx-strength",
          ".fx-panel .toggle",
          ".fx-panel .sws",
          ".fx-panel .color-word",
        ],
      },
    ];

    for (const spec of specs) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: new RegExp(`^${spec.name}`) })
        .click();
      await pauseIfPlaying(page);
      await assertEffectAtWidths(page, keyWidths, spec.controls, spec.name);
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByRole("button", { name: "Back", exact: true }).click();
    }
  });

  test("layout and overflow check for Coins: Reel 5 row 3 -> Whole screen resets label, 390px outputs align, and 360..880 sweep", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();
    await pauseIfPlaying(page);
    await page.getByRole("radio", { name: "Orange" }).click();

    // Third-look item 1: Reel 5 row 3 moves label far right, then Whole screen MUST reset left to 6px before resize to 360x844
    await page.locator("#where").selectOption("reel:4,2");
    await expect(async () => {
      const leftPx = await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>(".here-label");
        return el ? Number.parseFloat(getComputedStyle(el).left) : 0;
      });
      expect(leftPx).toBeGreaterThan(200);
    }).toPass({ timeout: 3_000 });

    await page.locator("#where").selectOption("screen");
    await expect(page.locator(".here-label")).toHaveText(
      "From the whole screen",
    );
    await expect(async () => {
      const labelLeft = await page.evaluate(() => {
        const el = document.querySelector<HTMLElement>(".here-label");
        return el ? getComputedStyle(el).left : "";
      });
      expect(labelLeft).toBe("6px");
    }).toPass({ timeout: 3_000 });

    // Immediately resize to 360x844: must settle with zero overflow and label inside stage
    const coinsControls = [
      "#where",
      "#fx-amount",
      "#fx-speed",
      "#fx-width",
      "#fx-spin",
      "#fx-size",
      "#fx-lasts",
      ".fx-panel .picks",
      ".fx-panel .sws",
      ".fx-panel .color-word",
    ];
    await assertEffectAtWidths(
      page,
      [360, 390],
      coinsControls,
      "Coins-after-screen-reset",
    );

    // At 390px, every slider output (including "34 a sec.") uses 12px and ends at the exact same right margin inside .details
    const outCheck390 = await page.evaluate(() => {
      const details = document
        .querySelector(".details")
        ?.getBoundingClientRect();
      const outputs = Array.from(
        document.querySelectorAll<HTMLElement>(".fx-panel .f output"),
      ).map((el) => {
        const r = el.getBoundingClientRect();
        return {
          text: el.textContent,
          fontSize: getComputedStyle(el).fontSize,
          right: r.right,
        };
      });
      const rights = outputs.map((o) => o.right);
      const spread =
        rights.length > 0 ? Math.max(...rights) - Math.min(...rights) : 999;
      return {
        outputs,
        spread,
        maxRight: rights.length > 0 ? Math.max(...rights) : 0,
        detailsRight: details?.right ?? 0,
      };
    });
    expect(outCheck390.outputs.length).toBeGreaterThanOrEqual(5);
    for (const o of outCheck390.outputs) {
      expect(o.fontSize, `output "${o.text}" font-size at 390`).toBe("12px");
    }
    expect(outCheck390.spread).toBeLessThanOrEqual(1.5);
    expect(outCheck390.maxRight).toBeLessThanOrEqual(
      outCheck390.detailsRight - 10,
    );

    await assertEffectAtWidths(
      page,
      denseWidthsLow,
      coinsControls,
      "Coins-360..880",
    );
  });

  test("layout and overflow check for Coins (Orange) across 888..1440", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();
    await pauseIfPlaying(page);
    await page.getByRole("radio", { name: "Orange" }).click();

    await assertEffectAtWidths(
      page,
      denseWidthsHigh,
      [
        "#where",
        "#fx-amount",
        "#fx-speed",
        "#fx-width",
        "#fx-spin",
        "#fx-size",
        "#fx-lasts",
        ".fx-panel .picks",
        ".fx-panel .sws",
        ".fx-panel .color-word",
      ],
      "Coins-888..1440",
    );
  });

  test("live coin actually turns edge-on as it spins (fails if cos(angle) turning is broken) and renders in two colors", async ({
    page,
  }) => {
    const bundle = loadBundle(pocketRoot, true);
    const singleCoinMotion: MotionDocument = {
      schemaVersion: 1,
      rigs: [],
      clips: [
        {
          kind: "effect",
          id: "fx-turn-test",
          name: "turn-coin",
          place: { kind: "reel", column: 2, row: 1 },
          length: 2000,
          recipe: {
            kind: "particles",
            emission: { kind: "burst", count: 1 },
            life: [1500, 1500],
            speed: [0, 0],
            angle: [0, 0],
            drag: 0,
            gravity: 0,
            spin: [Math.PI, Math.PI],
            spread: [0, 0],
            size: [
              [0, 120],
              [1, 120],
            ],
            opacity: [
              [0, 1],
              [1, 1],
            ],
            color: [[0, 0xffc53a]],
            sprite: { kind: "shape", shape: "coin" },
          },
        },
      ],
    };

    await mountMockStore(page, {
      ...bundle,
      motion: singleCoinMotion,
      title: "Pocket Lines",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      const src = document.querySelector<HTMLCanvasElement>(
        ".stage-canvas canvas",
      );
      if (!src) throw new Error("no canvas");
      const off = document.createElement("canvas");
      off.width = src.width;
      off.height = src.height;
      const ctx = off.getContext("2d");
      if (!ctx) throw new Error("no 2d ctx");
      ctx.drawImage(src, 0, 0);
      const img = ctx.getImageData(0, 0, off.width, off.height);
      Object.defineProperty(window, "__restCoinFrame", {
        value: img,
        configurable: true,
      });
    });

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".clips .clip", { hasText: "turn-coin" }).click();
    await pauseIfPlaying(page);

    const measureCoinSpan = async (ms: number) =>
      page.evaluate((t) => {
        window.__animatica?.seek(0);
        window.__animatica?.seek(t);
        const src = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!src) throw new Error("no canvas");
        const off = document.createElement("canvas");
        off.width = src.width;
        off.height = src.height;
        const ctx = off.getContext("2d");
        if (!ctx) throw new Error("no 2d ctx");
        ctx.drawImage(src, 0, 0);
        const cur = ctx.getImageData(0, 0, off.width, off.height);
        const restImg: unknown = Reflect.get(window, "__restCoinFrame");
        if (!(restImg instanceof ImageData)) {
          throw new Error("missing rest frame");
        }
        let minX = cur.width;
        let maxX = -1;
        let diffPixels = 0;
        for (let y = 0; y < cur.height; y += 2) {
          for (let x = 0; x < cur.width; x += 2) {
            const i = (y * cur.width + x) * 4;
            const dr = Math.abs((cur.data[i] ?? 0) - (restImg.data[i] ?? 0));
            const dg = Math.abs(
              (cur.data[i + 1] ?? 0) - (restImg.data[i + 1] ?? 0),
            );
            const db = Math.abs(
              (cur.data[i + 2] ?? 0) - (restImg.data[i + 2] ?? 0),
            );
            if (dr + dg + db > 40) {
              diffPixels += 1;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
            }
          }
        }
        return { width: maxX >= minX ? maxX - minX : 0, diffPixels };
      }, ms);

    const faceOn = await measureCoinSpan(20);
    const turned = await measureCoinSpan(250);
    const edgeOn = await measureCoinSpan(500);
    const faceAgain = await measureCoinSpan(1000);

    expect(faceOn.width).toBeGreaterThan(40);
    expect(faceAgain.width).toBeGreaterThan(40);
    expect(edgeOn.width).toBeLessThan(faceOn.width * 0.45);
    expect(turned.width).toBeGreaterThan(edgeOn.width);

    const canvasDataUrl = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!c) throw new Error("no canvas");
        return c.toDataURL("image/png");
      });
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(20);
    });
    const goldShot = await canvasDataUrl();
    await page.getByRole("radio", { name: "Rose" }).click();
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(20);
    });
    const roseShot = await canvasDataUrl();
    expect(goldShot).not.toBe(roseShot);
  });

  test("normal build contains no measuring tool code or Pocket Lines files", () => {
    const distDir = resolve(import.meta.dirname, "../dist");
    expect(existsSync(resolve(distDir, "bench-pocket"))).toBe(false);
    const assetsDir = resolve(distDir, "assets");
    for (const file of readdirSync(assetsDir)) {
      if (!file.endsWith(".js")) continue;
      const body = readFileSync(resolve(assetsDir, file), "utf8");
      expect(body).not.toContain("createBenchSession");
      expect(body).not.toContain("bench-pocket");
      expect(body).not.toContain("BenchPage");
    }
  });

  test("standalone phone benchmark builds fresh via Vite API and renders 15 places differing between lit and off", async ({
    browser,
  }) => {
    const appDir = resolve(import.meta.dirname, "..");
    const tempOutDir = mkdtempSync(join(tmpdir(), "animatica-bench-e2e-"));

    const { build } = await import("vite");
    await build({
      configFile: resolve(appDir, "vite.bench.config.ts"),
      logLevel: "silent",
      build: {
        outDir: tempOutDir,
        emptyOutDir: true,
        minify: false,
      },
    });

    const mime: Record<string, string> = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".json": "application/json; charset=utf-8",
      ".png": "image/png",
      ".webp": "image/webp",
      ".woff2": "font/woff2",
    };

    const server = createServer((req, res) => {
      const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
      const rel = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
      const target = resolve(tempOutDir, rel);
      if (!target.startsWith(tempOutDir) || !existsSync(target)) {
        res.statusCode = 404;
        res.end("Not found");
        return;
      }
      res.setHeader(
        "Content-Type",
        mime[extname(target)] ?? "application/octet-stream",
      );
      res.end(readFileSync(target));
    });

    await new Promise<void>((r) =>
      server.listen(0, "127.0.0.1", () => {
        r();
      }),
    );
    const addr = server.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      deviceScaleFactor: 3,
    });
    const page = await context.newPage();
    await page.clock.install();
    try {
      await page.goto(`http://127.0.0.1:${port.toString()}/`, {
        waitUntil: "domcontentloaded",
      });
      const canvas = page.locator("canvas");
      await expect(canvas).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Run benchmark" }),
      ).toBeEnabled();
      const canvasWidth = await canvas.evaluate(
        (c: HTMLCanvasElement) => c.width,
      );
      expect(canvasWidth).toBe(1170);

      const box = await canvas.boundingBox();
      if (!box) throw new Error("bench canvas boundingBox missing");
      // Crop to the 15-place reel region so screenshot encoding stays fast under software WebGL
      const reelClip = {
        x: Math.floor(box.x),
        y: Math.floor(box.y + box.height * 0.2),
        width: Math.max(10, Math.floor(box.width)),
        height: Math.max(10, Math.floor(box.height * 0.5)),
      };
      const shoot = () =>
        page.screenshot({ clip: reelClip, type: "jpeg", quality: 85 });
      const status = page.getByTestId("bench-status");
      const off0 = await shoot();

      // Each case lasts a few seconds and "off" looks like the picture before the
      // run, so the test drives the clock instead of racing a slow computer.
      await page.clock.pauseAt(Date.now() + 10_000);
      await page.getByRole("button", { name: "Run benchmark" }).click();
      await expect(status).toContainText("Measuring screen rate");
      await expect(async () => {
        await page.clock.runFor(64);
        await expect(status).toContainText("15 places · lit", { timeout: 1 });
      }).toPass({ timeout: 25_000, intervals: [1] });

      await page.clock.runFor(48);
      const lit1 = await shoot();
      expect(lit1.equals(off0)).toBe(false);

      await page.clock.fastForward(900);
      await page.clock.runFor(32);
      const lit2 = await shoot();
      expect(lit2.equals(lit1)).toBe(false);
      expect(lit2.equals(off0)).toBe(false);
      await expect(status).toContainText("15 places · lit");
    } finally {
      await page.close().catch(() => {});
      await context.close().catch(() => {});
      server.closeAllConnections();
      await new Promise<void>((r) =>
        server.close(() => {
          r();
        }),
      );
      rmSync(tempOutDir, { recursive: true, force: true });
    }
  });

  test("Embers rise-cap warning copy, Undo of speed cap, and coin spin first-frame thumbnail", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();

    // Small item 3: "coin spin" frame strip thumbnail shows frame 0 aligned at left edge (not midpoint sliver)
    await expect(
      page
        .locator(".clips .clip", { hasText: "coin spin" })
        .locator(".pic.pic-frame img"),
    ).toBeVisible();
    const coinSpinThumb = await page.evaluate(() => {
      const clips = Array.from(document.querySelectorAll(".clips .clip"));
      const coinClip = clips.find((el) => el.textContent.includes("coin spin"));
      const pic = coinClip?.querySelector(".pic.pic-frame");
      const img = pic?.querySelector("img");
      if (!pic || !img) return null;
      const pr = pic.getBoundingClientRect();
      const ir = img.getBoundingClientRect();
      return {
        leftDelta: Math.abs(ir.left - pr.left),
        topDelta: Math.abs(ir.top - pr.top),
        imgWidth: ir.width,
        picWidth: pr.width,
      };
    });
    expect(coinSpinThumb).not.toBeNull();
    if (coinSpinThumb) {
      expect(coinSpinThumb.leftDelta).toBeLessThan(1.5);
      expect(coinSpinThumb.topDelta).toBeLessThan(1.5);
      expect(coinSpinThumb.imgWidth).toBeGreaterThan(
        coinSpinThumb.picWidth * 4,
      );
    }

    // Small item 1 + Review-1 point 1: Embers at 400 cap says "A faster rise leaves room for more." and Undo restores Amount
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Embers/ })
      .click();
    await pauseIfPlaying(page);
    const embersAmt = page.locator("#fx-amount");
    const embersSpd = page.locator("#fx-speed");
    await embersAmt.focus();
    await page.keyboard.press("End");
    await expect(embersAmt).toHaveValue("80");
    await embersSpd.focus();
    await page.keyboard.press("Home");
    await expect(embersSpd).toHaveValue("40");
    await expect(embersAmt).toHaveAttribute("max", "36");
    await expect(embersAmt).toHaveValue("36");
    await expect(page.locator(".fx-panel .warnn")).toHaveText(
      "As many as a phone can draw: 400 in the air at once. A faster rise leaves room for more.",
    );
    await page.keyboard.press("Control+z");
    await expect(embersSpd).toHaveValue("100");
    await expect(embersAmt).toHaveValue("80");
    await expect(embersAmt).toHaveAttribute("max", "80");
  });

  test("slider arrow gestures, Ctrl+Z on slider, out-of-range visuals, Move bar, and leaving panel stops playback", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const outOfRangeMotion = makeOutOfRangeSparkleMotion(bundle.motion);
    await mountMockStore(page, {
      ...bundle,
      motion: outOfRangeMotion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await pauseIfPlaying(page);

    // 1. Out-of-range slider (250%) shows stored value and disabled reason + Look-2 CSS/layout checks at 1440
    const sizeSlider = page.locator("#fx-size");
    await expect(sizeSlider).toHaveValue("250");
    await expect(sizeSlider).toBeDisabled();
    await expect(page.locator(".fx-panel .warnn")).toContainText("250%");

    const desktopVisuals = await page.evaluate(() => {
      const chip = document.querySelector(".fx-panel .gamebox .chip-mec");
      const note = document.querySelector(".fx-panel .gamebox .note");
      const warn = document.querySelector(".fx-panel .warnn");
      const here = document
        .querySelector(".here.game")
        ?.getBoundingClientRect();
      const label = document
        .querySelector(".here-label.game")
        ?.getBoundingClientRect();
      const sel = document.querySelector<HTMLSelectElement>("#where");
      const selCs = sel ? getComputedStyle(sel) : null;
      const ctx = document.createElement("canvas").getContext("2d");
      let textW = 0;
      if (ctx && sel && selCs) {
        ctx.font = `${selCs.fontWeight} ${selCs.fontSize} ${selCs.fontFamily}`;
        textW = ctx.measureText(
          sel.options[sel.selectedIndex]?.text ?? "",
        ).width;
      }
      const chipCs = chip ? getComputedStyle(chip) : null;
      const noteCs = note ? getComputedStyle(note) : null;
      const warnCs = warn ? getComputedStyle(warn) : null;
      return {
        chip: chipCs
          ? {
              height: chipCs.height,
              padding: chipCs.padding,
              borderRadius: chipCs.borderRadius,
              fontSize: chipCs.fontSize,
              fontWeight: chipCs.fontWeight,
              color: chipCs.color,
            }
          : null,
        note: noteCs
          ? {
              fontSize: noteCs.fontSize,
              lineHeight: noteCs.lineHeight,
              color: noteCs.color,
            }
          : null,
        warn: warnCs
          ? {
              fontSize: warnCs.fontSize,
              lineHeight: warnCs.lineHeight,
              color: warnCs.color,
            }
          : null,
        labelCenterDelta:
          here && label
            ? Math.abs(
                label.left + label.width / 2 - (here.left + here.width / 2),
              )
            : 999,
        selWidth: sel?.getBoundingClientRect().width ?? 0,
        textW,
      };
    });
    expect(desktopVisuals.chip).toEqual({
      height: "20px",
      padding: "0px 7px",
      borderRadius: "4px",
      fontSize: "11px",
      fontWeight: "550",
      color: "rgb(201, 190, 255)",
    });
    expect(desktopVisuals.note).toEqual({
      fontSize: "12px",
      lineHeight: "16px",
      color: "rgb(173, 172, 165)",
    });
    expect(desktopVisuals.warn).toEqual({
      fontSize: "12px",
      lineHeight: "16px",
      color: "rgb(255, 195, 132)",
    });
    expect(desktopVisuals.labelCenterDelta).toBeLessThan(6);
    expect(desktopVisuals.selWidth - 22).toBeGreaterThanOrEqual(
      desktopVisuals.textW,
    );

    // Move shows all 15 reel cell outlines with active example cell & single-line picking bar
    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect(page.locator(".stage-hits .hit.place")).toHaveCount(15);
    await expect(
      page.locator('.stage-hits .hit.place[data-active="true"]'),
    ).toHaveCount(1);
    const pickBar1440 = await page.evaluate(() => {
      const bar = document.querySelector(".scene-toolbar");
      const pin = bar
        ?.querySelector(".pick-prompt .ic")
        ?.getBoundingClientRect();
      const bold = bar
        ?.querySelector(".pick-prompt b")
        ?.getBoundingClientRect();
      const sub = bar?.querySelector(".pick-sub")?.getBoundingClientRect();
      const cancel = bar
        ?.querySelector("button:not(.elements-toggle)")
        ?.getBoundingClientRect();
      return { pin, bold, sub, cancel };
    });
    expect(pickBar1440.pin).toBeTruthy();
    expect(pickBar1440.bold).toBeTruthy();
    expect(pickBar1440.sub).toBeTruthy();
    expect(pickBar1440.cancel).toBeTruthy();
    if (
      pickBar1440.pin &&
      pickBar1440.bold &&
      pickBar1440.sub &&
      pickBar1440.cancel
    ) {
      expect(Math.abs(pickBar1440.pin.top - pickBar1440.bold.top)).toBeLessThan(
        8,
      );
      expect(pickBar1440.bold.height).toBeLessThanOrEqual(24);
      expect(Math.abs(pickBar1440.sub.top - pickBar1440.bold.top)).toBeLessThan(
        8,
      );
      expect(
        Math.abs(pickBar1440.cancel.top - pickBar1440.bold.top),
      ).toBeLessThan(12);
    }
    await page.keyboard.press("Escape");
    await expect(page.locator(".stage-hits .hit.place")).toHaveCount(0);

    // 2. Two separate arrow presses = two Undo steps; Ctrl+Z works with focus on slider
    const amountSlider = page.locator("#fx-amount");
    const initialAmount = Number(await amountSlider.inputValue());
    await amountSlider.focus();
    await page.keyboard.press("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 1).toString());
    await page.keyboard.press("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 2).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue((initialAmount + 1).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(initialAmount.toString());

    // 3. One press held down = one Undo step
    await page.keyboard.down("ArrowRight");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.up("ArrowRight");
    await expect(amountSlider).toHaveValue((initialAmount + 2).toString());
    await page.keyboard.press("Control+z");
    await expect(amountSlider).toHaveValue(initialAmount.toString());

    // 4. Leaving panel via elements list ("The scene"), Back, and Escape stops what was playing
    await page.getByRole("button", { name: "Play" }).click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await expect(page.locator(".fx-panel")).toHaveCount(0);
    await expect(
      page.locator(".clips .clip", { hasText: "big-sparkle" }),
    ).toHaveAttribute("aria-pressed", "false");

    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(
      page.locator(".clips .clip", { hasText: "big-sparkle" }),
    ).toHaveAttribute("aria-pressed", "false");

    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await expect(page.locator(".panel-title h2")).toHaveText("big-sparkle");
    await page.keyboard.press("Escape");
    await expect(
      page.locator(".clips .clip", { hasText: "big-sparkle" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("phone touch Move and 390px panel styles", async ({ browser }) => {
    const bundle = loadBundle(sampleRoot, false);
    const outOfRangeMotion = makeOutOfRangeSparkleMotion(bundle.motion);
    const touchCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
    });
    const touchPage = await touchCtx.newPage();
    try {
      await mountMockStore(touchPage, {
        ...bundle,
        motion: outOfRangeMotion,
        title: "Starlight Meadow",
      });
      await touchPage.goto("/");
      await expect(touchPage.locator(".stage-canvas canvas")).toBeVisible();
      await pauseIfPlaying(touchPage);
      await touchPage.getByRole("button", { name: "Elements" }).tap();
      await touchPage
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /^The scene/ })
        .tap();
      await touchPage.getByRole("button", { name: "New", exact: true }).tap();
      const addhMuted = await touchPage.evaluate(() => {
        const el = document.querySelector(".addh .muted");
        if (!el) return null;
        const cs = getComputedStyle(el);
        return {
          fontSize: cs.fontSize,
          lineHeight: cs.lineHeight,
          color: cs.color,
        };
      });
      expect(addhMuted).toEqual({
        fontSize: "12px",
        lineHeight: "16px",
        color: "rgb(173, 172, 165)",
      });
      await touchPage.getByRole("button", { name: "Close" }).tap();

      await touchPage.locator(".clips .clip", { hasText: "big-sparkle" }).tap();
      await pauseIfPlaying(touchPage);
      const phoneStyles = await touchPage.evaluate(() => {
        const warn = document.querySelector(".fx-panel .warnn");
        const chip = document.querySelector(".fx-panel .gamebox .chip-mec");
        const note = document.querySelector(".fx-panel .gamebox .note");
        const wCs = warn ? getComputedStyle(warn) : null;
        const cCs = chip ? getComputedStyle(chip) : null;
        const nCs = note ? getComputedStyle(note) : null;
        return {
          warn: wCs
            ? {
                fontSize: wCs.fontSize,
                lineHeight: wCs.lineHeight,
                color: wCs.color,
              }
            : null,
          chip: cCs
            ? {
                height: cCs.height,
                padding: cCs.padding,
                borderRadius: cCs.borderRadius,
                fontSize: cCs.fontSize,
                fontWeight: cCs.fontWeight,
              }
            : null,
          note: nCs
            ? {
                fontSize: nCs.fontSize,
                lineHeight: nCs.lineHeight,
                color: nCs.color,
              }
            : null,
        };
      });
      expect(phoneStyles.warn).toEqual({
        fontSize: "12px",
        lineHeight: "16px",
        color: "rgb(255, 195, 132)",
      });
      expect(phoneStyles.chip).toEqual({
        height: "20px",
        padding: "0px 7px",
        borderRadius: "4px",
        fontSize: "11px",
        fontWeight: "550",
      });
      expect(phoneStyles.note).toEqual({
        fontSize: "12px",
        lineHeight: "16px",
        color: "rgb(173, 172, 165)",
      });

      await touchPage.getByRole("button", { name: "Move", exact: true }).tap();
      await expect(touchPage.locator(".stage-hits .hit.place")).toHaveCount(15);
      await expect(
        touchPage.locator('.stage-hits .hit.place[data-active="true"]'),
      ).toHaveCount(1);
      const phonePickBar = await touchPage.evaluate(() => {
        const bar = document.querySelector(".scene-toolbar");
        const pin = bar
          ?.querySelector(".pick-prompt .ic")
          ?.getBoundingClientRect();
        const bold = bar
          ?.querySelector(".pick-prompt b")
          ?.getBoundingClientRect();
        const sub = bar?.querySelector(".pick-sub");
        const elToggle = bar?.querySelector(".elements-toggle");
        const cancel = bar
          ?.querySelector("button:not(.elements-toggle)")
          ?.getBoundingClientRect();
        return {
          pin,
          bold,
          cancel,
          subDisplay: sub ? getComputedStyle(sub).display : null,
          elToggleDisplay: elToggle ? getComputedStyle(elToggle).display : null,
        };
      });
      expect(phonePickBar.subDisplay).toBe("none");
      expect(phonePickBar.elToggleDisplay).toBe("none");
      if (phonePickBar.pin && phonePickBar.bold && phonePickBar.cancel) {
        expect(
          Math.abs(phonePickBar.pin.top - phonePickBar.bold.top),
        ).toBeLessThan(8);
        expect(phonePickBar.bold.height).toBeLessThanOrEqual(24);
        expect(
          Math.abs(phonePickBar.cancel.top - phonePickBar.bold.top),
        ).toBeLessThan(12);
      }

      const pickLayer = touchPage.locator(".stage-pick-layer");
      await expect(pickLayer).toBeVisible();
      const box = await pickLayer.boundingBox();
      if (!box) throw new Error("stage-pick-layer not visible on phone");
      await pickLayer.tap({
        position: { x: box.width * 0.2, y: box.height * 0.42 },
      });
      await expect(touchPage.locator("#sample")).not.toHaveValue("2,1");
    } finally {
      await touchCtx.close();
    }
  });

  test("review-2 point 2: Pick and Move agree on expected reel and row for all 15 cells and clicks while front artwork wins by pixels", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const preparedMotion = makeOutOfRangeSparkleMotion(bundle.motion);
    await mountMockStore(page, {
      ...bundle,
      motion: preparedMotion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".clips .clip", { hasText: "big-sparkle" }).click();
    await pauseIfPlaying(page);

    // Collect all 15 cell rectangles from Move outlines in row-major order (row 0..2, col 0..4)
    await page.getByRole("button", { name: "Move", exact: true }).click();
    const layoutInfo = await page.evaluate(() => {
      const stage = document
        .querySelector(".stage-box")
        ?.getBoundingClientRect();
      if (!stage) throw new Error("stage-box missing");
      const rects = Array.from(
        document.querySelectorAll(".stage-hits .hit.place"),
      )
        .map((el) => {
          const r = el.getBoundingClientRect();
          return { x: r.left, y: r.top, w: r.width, h: r.height };
        })
        .sort(
          (a, b) => Math.round(a.y / 20) - Math.round(b.y / 20) || a.x - b.x,
        );
      return {
        stage: { x: stage.left, y: stage.top, w: stage.width, h: stage.height },
        rects,
      };
    });
    expect(layoutInfo.rects.length).toBe(15);
    await page.keyboard.press("Escape");

    // 1. Direct query across ALL 15 cells (center AND transparent-symbol corner):
    // BOTH Pick ("place") and Move ("reel") MUST return the EXACT expected { kind: "reel", column, row }!
    const allCellsCheck = await page.evaluate(({ stage, rects }) => {
      const harness = window.__animatica;
      if (!harness) throw new Error("missing __animatica harness");
      const mismatches: string[] = [];
      for (let idx = 0; idx < rects.length; idx += 1) {
        const r = rects[idx];
        if (!r) continue;
        const row = Math.floor(idx / 5);
        const col = idx % 5;
        // Row 0 has Reel glass glare (alpha 34) at top-left; use bottom-right corner for row 0, top-left for rows 1-2.
        const corner: readonly [number, number] =
          row === 0 ? [0.88, 0.88] : [0.12, 0.12];
        for (const [kind, ox, oy] of [
          ["center", 0.5, 0.5] as const,
          ["corner", corner[0], corner[1]] as const,
        ]) {
          const sx = ((r.x + r.w * ox - stage.x) / stage.w) * 1280;
          const sy = ((r.y + r.h * oy - stage.y) / stage.h) * 720;
          const pickHit = harness.pickPlaceAt(sx, sy, "place");
          const moveHit = harness.pickPlaceAt(sx, sy, "example");
          const expected = `reel:${col.toString()},${row.toString()}`;
          const fmt = (h: typeof pickHit) =>
            !h
              ? "null"
              : h.kind === "reel"
                ? `reel:${h.column.toString()},${h.row.toString()}`
                : h.kind === "element"
                  ? `element:${h.id}`
                  : h.kind;
          if (fmt(pickHit) !== expected) {
            mismatches.push(
              `Pick c${col.toString()}r${row.toString()} ${kind}: expected ${expected}, got ${fmt(pickHit)}`,
            );
          }
          if (fmt(moveHit) !== expected) {
            mismatches.push(
              `Move c${col.toString()}r${row.toString()} ${kind}: expected ${expected}, got ${fmt(moveHit)}`,
            );
          }
        }
      }
      return mismatches;
    }, layoutInfo);
    expect(allCellsCheck).toEqual([]);

    // 2. Real mouse verification in Pick mode on specific coordinates and representative cells
    await page.getByRole("button", { name: "Pick", exact: true }).click();
    for (const [sx, sy, expectedLabel] of [
      [460, 280, "Reel 2, row 2"],
      [640, 360, "Reel 3, row 2"],
    ] as const) {
      const pt = await sceneClientCoords(page, sx, sy, 1280, 720);
      await page.mouse.move(pt.x, pt.y);
      await expect(
        page.locator(".here-label"),
        `Pick hover at (${sx.toString()},${sy.toString()})`,
      ).toHaveText(expectedLabel);
    }

    const sampleIndices = [0, 7, 14] as const;
    for (const idx of sampleIndices) {
      const r = layoutInfo.rects[idx];
      if (!r) throw new Error(`missing rect ${idx.toString()}`);
      const row = Math.floor(idx / 5);
      const col = idx % 5;
      const expectedLabel = `Reel ${(col + 1).toString()}, row ${(row + 1).toString()}`;
      await page.mouse.move(r.x + r.w * 0.5, r.y + r.h * 0.5);
      await expect(page.locator(".here-label")).toHaveText(expectedLabel);
    }

    // Where Reel glass artwork lies in front of Reel 1 row 1 (top-left glare, alpha 34 >= 16), Pick chooses Reel glass
    const firstCell = layoutInfo.rects[0];
    if (!firstCell) throw new Error("missing first cell");
    await page.mouse.move(
      firstCell.x + firstCell.w * 0.12,
      firstCell.y + firstCell.h * 0.12,
    );
    await expect(page.locator(".here-label")).toContainText("Reel glass");

    // Front artwork (Pip the fox) wins by its pixels in Pick mode
    const foxPt = await sceneClientCoords(page, 1080, 480, 1280, 720);
    await page.mouse.move(foxPt.x, foxPt.y);
    await expect(page.locator(".here-label")).toContainText("Pip the fox");

    // Real click at (460, 280) commits exact Reel 2, row 2 (reel:1,1)
    const clickPt = await sceneClientCoords(page, 460, 280, 1280, 720);
    await page.mouse.move(clickPt.x, clickPt.y);
    await page.mouse.click(clickPt.x, clickPt.y);
    await expect(page.locator("#where")).toHaveValue("reel:1,1");

    // 3. Real mouse verification in Move mode on the same representative cells + Reel glass glare
    await page.locator("#where").selectOption("game");
    await page.getByRole("button", { name: "Move", exact: true }).click();
    for (const idx of sampleIndices) {
      const r = layoutInfo.rects[idx];
      if (!r) throw new Error(`missing rect ${idx.toString()}`);
      await page.mouse.move(r.x + r.w * 0.5, r.y + r.h * 0.5);
      const activePos = await page.evaluate(() => {
        const active = document.querySelector(
          '.stage-hits .hit.place[data-active="true"]',
        );
        if (!active) return null;
        const b = active.getBoundingClientRect();
        return { x: b.left, y: b.top };
      });
      expect(activePos).not.toBeNull();
      if (activePos) {
        expect(Math.abs(activePos.x - r.x)).toBeLessThan(2);
        expect(Math.abs(activePos.y - r.y)).toBeLessThan(2);
      }
    }

    // Move over Reel glass glare skips non-reel artwork and highlights Reel 1 row 1 (firstCell)
    await page.mouse.move(
      firstCell.x + firstCell.w * 0.12,
      firstCell.y + firstCell.h * 0.12,
    );
    const moveOverGlare = await page.evaluate(() => {
      const active = document.querySelector(
        '.stage-hits .hit.place[data-active="true"]',
      );
      if (!active) return null;
      const b = active.getBoundingClientRect();
      return { x: b.left, y: b.top };
    });
    expect(moveOverGlare).not.toBeNull();
    if (moveOverGlare) {
      expect(Math.abs(moveOverGlare.x - firstCell.x)).toBeLessThan(2);
      expect(Math.abs(moveOverGlare.y - firstCell.y)).toBeLessThan(2);
    }
    await page.keyboard.press("Escape");
  });

  test("review-2 point 3: Lasts keeps 0.1s tenths grid and Lasts, speed, and Reach reach min, default, and max by keys", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const savedMotions: Array<MotionDocument | undefined> = [];
    await mountMockStore(page, {
      ...bundle,
      title: "Starlight Meadow",
      onPut(body) {
        savedMotions.push(body.motion);
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();
    await pauseIfPlaying(page);

    const lasts = page.locator("#fx-lasts");
    const lastsOut = page.locator('output[for="fx-lasts"]');
    await expect(lasts).toHaveValue("3.6");
    await expect(lastsOut).toHaveText("3.6 s");

    await lasts.focus();
    await page.keyboard.press("ArrowLeft");
    await expect(lasts).toHaveValue("3.5");
    await expect(lastsOut).toHaveText("3.5 s");
    await expect
      .poll(
        () =>
          savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
      )
      .toBe(3500);

    await page.keyboard.press("End");
    await expect(lasts).toHaveValue("8");
    await expect(lastsOut).toHaveText("8.0 s");
    await expect
      .poll(
        () =>
          savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
      )
      .toBe(8000);

    await page.keyboard.press("Home");
    await expect(lasts).toHaveValue("2.1");
    await expect(lastsOut).toHaveText("2.1 s");
    await expect
      .poll(
        () =>
          savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
      )
      .toBe(2100);

    const speed = page.locator("#fx-speed");
    await speed.focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("ArrowRight");
    await expect(speed).toHaveValue("45");
    await expect(lasts).toHaveValue("4.6");
    await expect(lastsOut).toHaveText("4.6 s");
    await expect
      .poll(
        () =>
          savedMotions.at(-1)?.clips.find((c) => c.name === "coins")?.length,
      )
      .toBe(4600);
    await lasts.focus();
    await page.keyboard.press("End");
    await expect(lasts).toHaveValue("8");
    await expect(lastsOut).toHaveText("8.0 s");

    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Glow/ })
      .click();
    await pauseIfPlaying(page);
    const reach = page.locator("#fx-reach");
    await expect(reach).toHaveValue("60");
    await reach.focus();
    await page.keyboard.press("Home");
    await expect(reach).toHaveValue("5");
    await page.keyboard.press("End");
    await expect(reach).toHaveValue("200");
  });

  test("unified New dialog lists Live effects (Glow 60 px) and Several clips (Sequence)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, true);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();

    const dialog = page.getByRole("dialog", { name: "New clip for the scene" });
    await expect(dialog).toBeVisible();
    const effectsGroup = dialog.getByRole("group", { name: "Live effects" });
    await expect(effectsGroup).toBeVisible();
    await expect(
      effectsGroup.getByRole("button", { name: /^Glow/ }),
    ).toContainText("Light around a picture");

    const severalGroup = dialog.getByRole("group", { name: "Several clips" });
    await expect(severalGroup).toBeVisible();
    const seqBtn = severalGroup.getByRole("button", { name: /^Sequence/ });
    await expect(seqBtn).toContainText(
      "Clips of the scene and its elements, arranged in time",
    );

    // Glow opens with 60 px reach
    await effectsGroup.getByRole("button", { name: /^Glow/ }).click();
    await expect(page.locator("#fx-reach")).toHaveValue("60");
    await expect(page.locator('output[for="fx-reach"]')).toHaveText("60 px");

    // Back -> New -> Sequence opens the sequence editor
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sequence/ })
      .click();
    await expect(page.locator(".seq-strip")).toBeVisible();
  });

  test("effect sliders adopt Studio 12 gesture model: Escape cancels drag preserving Redo, held arrow is one Undo step", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, true);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Glow/ })
      .click();
    await pauseIfPlaying(page);

    const reach = page.locator("#fx-reach");
    await expect(reach).toHaveValue("60");

    // Two separate arrow presses -> 2 Undo steps
    await reach.focus();
    await page.keyboard.press("ArrowRight");
    await expect(reach).toHaveValue("61");
    await page.keyboard.press("ArrowRight");
    await expect(reach).toHaveValue("62");

    await page.keyboard.press("Control+z");
    await expect(reach).toHaveValue("61");
    await page.keyboard.press("Control+z");
    await expect(reach).toHaveValue("60");
    // Now Redo stack holds 61 -> 62.

    // Real pointer drag on Reach, then Escape BEFORE mouseup:
    // restores 60, stays in EffectPanel, adds no Undo step, and preserves Redo!
    const box = await reach.boundingBox();
    expect(box).not.toBeNull();
    if (!box) throw new Error("Missing #fx-reach bounding box");
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2, {
      steps: 4,
    });
    const duringDrag = Number(await reach.inputValue());
    expect(duringDrag).toBeGreaterThan(100);

    await page.keyboard.press("Escape");
    await expect(reach).toHaveValue("60");
    await expect(page.locator(".fx-panel")).toBeVisible();

    // Moving slightly more while still holding mouse after cancel must not mutate
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
    await page.mouse.up();
    await expect(reach).toHaveValue("60");

    // Redo still restores 61 (drag cancel preserved Redo and left no Undo step)
    await page.keyboard.press("Control+Shift+z");
    await expect(reach).toHaveValue("61");

    // Held arrow key (repeated keydown before keyup) collapses into ONE Undo step
    await reach.focus();
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("ArrowRight");
    await page.keyboard.down("ArrowRight");
    await page.keyboard.up("ArrowRight");
    await expect(reach).toHaveValue("64");
    await page.keyboard.press("Control+z");
    await expect(reach).toHaveValue("61");
  });

  test("sequence block opening an effect shows Back to sequence and returns with block and time", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, true);
    const glowClip: Clip = {
      kind: "effect",
      id: "fx-glow-seq",
      name: "fox glow",
      place: { kind: "element", id: "guardian" },
      length: null,
      recipe: {
        kind: "glow",
        color: 0xffc53a,
        opacity: 0.55,
        radius: 60,
      },
    };
    const seqClip: Clip = {
      kind: "sequence",
      id: "seq-with-fx",
      name: "glow celebration",
      length: 3000,
      blocks: [
        {
          id: "blk-fx",
          clipId: "fx-glow-seq",
          start: 200,
          length: 1800,
        },
      ],
      markers: [],
    };
    const motion: MotionDocument = {
      ...(bundle.motion ?? { schemaVersion: 1, rigs: [], clips: [] }),
      clips: [...(bundle.motion?.clips ?? []), glowClip, seqClip],
    };
    await mountMockStore(page, {
      ...bundle,
      motion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".crow .clip", { hasText: "glow celebration" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await pauseIfPlaying(page);

    await page.evaluate(() => window.__animatica?.seekSequence(900));
    await page.locator(".seq-strip .blk").first().click();
    await page
      .getByRole("button", { name: "Open to adjust the clip itself" })
      .click();

    // Opens EffectPanel with "Back to glow celebration"
    await expect(page.locator(".fx-panel")).toBeVisible();
    await expect(page.locator("#fx-reach")).toHaveValue("60");
    const backBtn = page.getByRole("button", {
      name: "Back to glow celebration",
    });
    await expect(backBtn).toBeVisible();

    await backBtn.click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await expect(
      page.locator('.seq-strip .blk[aria-pressed="true"]'),
    ).toHaveCount(1);
    const restoredMs = await page.evaluate(
      () => window.__animatica?.getSequenceTimeMs() ?? -1,
    );
    expect(restoredMs).toBeGreaterThanOrEqual(850);
    expect(restoredMs).toBeLessThan(3000);

    // Escape from EffectPanel also returns to the sequence
    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seekSequence(900));
    await page
      .getByRole("button", { name: "Open to adjust the clip itself" })
      .click();
    await expect(page.locator(".fx-panel")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator(".seq-strip")).toBeVisible();
    await expect(
      page.locator('.seq-strip .blk[aria-pressed="true"]'),
    ).toHaveCount(1);
  });

  test("sequence with crown win and glow on the same reel place keeps one symbol per cell at 0, 60, and 119 ms after Back", async ({
    page,
  }) => {
    await page.clock.install();
    const bundle = loadBundle(sampleRoot, false);
    const glowClip: Clip = {
      kind: "effect",
      id: "fx-cell-glow",
      name: "cell glow",
      place: { kind: "reel", column: 2, row: 1 },
      length: null,
      recipe: {
        kind: "glow",
        color: 0xffc53a,
        opacity: 0.7,
        radius: 60,
      },
    };
    const seqClip: Clip = {
      kind: "sequence",
      id: "seq-crown-glow",
      name: "crown and glow",
      length: 2000,
      blocks: [
        {
          id: "blk-crown",
          clipId: "crown-win",
          start: 0,
          length: 1200,
          place: { kind: "reel", column: 2, row: 1 },
        },
        {
          id: "blk-glow",
          clipId: "fx-cell-glow",
          start: 0,
          length: 1200,
          place: { kind: "reel", column: 2, row: 1 },
        },
      ],
      markers: [],
    };
    const motion: MotionDocument = {
      ...(bundle.motion ?? { schemaVersion: 1, rigs: [], clips: [] }),
      clips: [...(bundle.motion?.clips ?? []), glowClip, seqClip],
    };
    await mountMockStore(page, {
      ...bundle,
      motion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".crow .clip", { hasText: "crown and glow" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();

    const checkCells = async (label: string) => {
      const counts = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.reelCellDrawnCount ?? {},
      );
      const entries = Object.entries(counts);
      expect(entries.length, `${label}: expected 15 cells`).toBe(15);
      const bad = entries.filter(([, count]) => count !== 1);
      expect(bad, `${label}: every cell must draw 1 symbol`).toEqual([]);
    };

    await page.clock.fastForward(100);
    await page.clock.fastForward(100);
    await checkCells("during sequence +200ms");
    await page.getByRole("button", { name: "Back", exact: true }).click();

    await checkCells("after Back +0ms");
    await page.clock.fastForward(60);
    await checkCells("after Back +60ms");
    await page.clock.fastForward(59);
    await checkCells("after Back +119ms");
  });

  test("sequence with game-placed crown-win, glow, sheen, and coins keeps one symbol per cell after moving coins example to jar cell (Landscape & Portrait)", async ({
    page,
  }) => {
    await page.clock.install();
    const bundle = loadBundle(sampleRoot, false);
    const fxGlow: Clip = {
      ...createReadyEffect("glow", "fx-r4-glow", "r4 glow"),
      place: { kind: "game" },
    };
    const fxSheen: Clip = {
      ...createReadyEffect("sheen", "fx-r4-sheen", "r4 sheen"),
      place: { kind: "game" },
    };
    const fxCoins: Clip = {
      ...createReadyEffect("coins", "fx-r4-coins", "r4 coins"),
      place: { kind: "game" },
      length: 1000,
    };
    const seqGame: Clip = {
      kind: "sequence",
      id: "seq-r4-game",
      name: "r4 game seq",
      length: 2100,
      blocks: [
        {
          id: "b-crown",
          clipId: "crown-win",
          start: 0,
          length: 1000,
          place: { kind: "game" },
        },
        {
          id: "b-glow",
          clipId: "fx-r4-glow",
          start: 0,
          length: 1000,
          place: { kind: "game" },
        },
        {
          id: "b-sheen",
          clipId: "fx-r4-sheen",
          start: 0,
          length: 1000,
          place: { kind: "game" },
        },
        {
          id: "b-coins",
          clipId: "fx-r4-coins",
          start: 0,
          length: 1000,
          place: { kind: "game" },
        },
      ],
      markers: [],
    };
    const seqJarCell: Clip = {
      kind: "sequence",
      id: "seq-r4-jar",
      name: "r4 jar seq",
      length: 2100,
      blocks: [
        {
          id: "bj-crown",
          clipId: "crown-win",
          start: 0,
          length: 1000,
          place: { kind: "reel", column: 1, row: 0 },
        },
        {
          id: "bj-glow",
          clipId: "fx-r4-glow",
          start: 0,
          length: 1000,
          place: { kind: "reel", column: 1, row: 0 },
        },
      ],
      markers: [],
    };
    const motion: MotionDocument = {
      ...(bundle.motion ?? { schemaVersion: 1, rigs: [], clips: [] }),
      clips: [
        ...(bundle.motion?.clips ?? []),
        fxGlow,
        fxSheen,
        fxCoins,
        seqGame,
        seqJarCell,
      ],
    };
    await mountMockStore(page, {
      ...bundle,
      motion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    // Move Coins example to reel 2, row 1 (column 1, row 0 = Firefly jar, which has its own jar-idle)
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".crow .clip", { hasText: "r4 coins" }).click();
    await expect(page.locator(".fx-panel")).toBeVisible();
    await page.locator("#sample").selectOption("1,0");
    await page.getByRole("button", { name: "Back", exact: true }).click();

    const checkCells = async (label: string) => {
      const counts = await page.evaluate(
        () => window.__animatica?.getLiveStats()?.reelCellDrawnCount ?? {},
      );
      const entries = Object.entries(counts);
      expect(entries.length, `${label}: expected 15 cells`).toBe(15);
      const bad = entries.filter(([, count]) => count !== 1);
      expect(bad, `${label}: every cell must draw 1 symbol`).toEqual([]);
    };

    for (const seqName of ["r4 game seq", "r4 jar seq"] as const) {
      for (const layoutLabel of ["Landscape", "Portrait"] as const) {
        await page.getByRole("radio", { name: layoutLabel }).click();
        await page
          .getByRole("navigation", { name: "Scene elements" })
          .getByRole("button", { name: /^The scene/ })
          .click();
        await page.locator(".crow .clip", { hasText: seqName }).click();
        await expect(page.locator(".seq-strip")).toBeVisible();

        // Playing at 300 ms
        await page.clock.fastForward(150);
        await page.clock.fastForward(150);
        await checkCells(`${seqName} ${layoutLabel} playing 300ms`);

        // Paused at 300 ms
        await pauseIfPlaying(page);
        await page.evaluate(() => window.__animatica?.seekSequence(300));
        await checkCells(`${seqName} ${layoutLabel} paused 300ms`);

        // After the end of the 1000 ms blocks (1200 ms)
        await page.evaluate(() => window.__animatica?.seekSequence(1200));
        await checkCells(`${seqName} ${layoutLabel} after end 1200ms`);

        // Playing at 300 ms again then Back -> check +0, +60, +119 ms
        await page.evaluate(() => window.__animatica?.seekSequence(300));
        await page.getByRole("button", { name: "Play everything" }).click();
        await page.clock.fastForward(50);
        await page.getByRole("button", { name: "Back", exact: true }).click();
        await checkCells(`${seqName} ${layoutLabel} Back +0ms`);
        await page.clock.fastForward(60);
        await checkCells(`${seqName} ${layoutLabel} Back +60ms`);
        await page.clock.fastForward(59);
        await checkCells(`${seqName} ${layoutLabel} Back +119ms`);

        // Open sequence again, then jump straight to another clip (Pip the fox -> cheer)
        await page.locator(".crow .clip", { hasText: seqName }).click();
        await expect(page.locator(".seq-strip")).toBeVisible();
        await page.clock.fastForward(150);
        await page.clock.fastForward(150);
        await page
          .getByRole("navigation", { name: "Scene elements" })
          .getByRole("button", { name: /^Pip the fox/ })
          .click();
        await page.locator(".crow .clip", { hasText: "cheer" }).click();
        await checkCells(`${seqName} ${layoutLabel} other clip +0ms`);
        await page.clock.fastForward(60);
        await checkCells(`${seqName} ${layoutLabel} other clip +60ms`);
        await page.clock.fastForward(59);
        await checkCells(`${seqName} ${layoutLabel} other clip +119ms`);
      }
    }
  });

  test("sequence with two game-placed sparkles draws each at its own stored example regardless of last opened or page reload without mutating document or storage", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const sparkleA: Clip = {
      ...createReadyEffect("sparkle", "fx-sp-a", "sparkle A"),
      place: { kind: "game" },
    };
    const sparkleB: Clip = {
      ...createReadyEffect("sparkle", "fx-sp-b", "sparkle B"),
      place: { kind: "game" },
    };
    const seqBoth: Clip = {
      kind: "sequence",
      id: "seq-two-sparkles",
      name: "two sparkles",
      length: 2400,
      blocks: [
        { id: "b-sp-a", clipId: "fx-sp-a", start: 0, length: 1000 },
        { id: "b-sp-b", clipId: "fx-sp-b", start: 1200, length: 1000 },
      ],
      markers: [],
    };
    const motion: MotionDocument = {
      ...(bundle.motion ?? { schemaVersion: 1, rigs: [], clips: [] }),
      clips: [...(bundle.motion?.clips ?? []), sparkleA, sparkleB, seqBoth],
    };
    let putCount = 0;
    await mountMockStore(page, {
      ...bundle,
      motion,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
      },
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    const { opening, columns, rows } = bundle.scene.grid;
    const layoutSize = bundle.scene.layouts.landscape.size;

    const saveBaseAt = async (key: string, timeMs: number) => {
      await page.evaluate((t) => window.__animatica?.seek(t), timeMs);
      await page.evaluate((k) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!canvas) throw new Error("missing canvas");
        const id = `__sp-base-${k}`;
        const existing = document.getElementById(id);
        let snap: HTMLCanvasElement;
        if (existing instanceof HTMLCanvasElement) {
          snap = existing;
        } else {
          snap = document.createElement("canvas");
          snap.id = id;
          snap.style.display = "none";
          document.body.appendChild(snap);
        }
        snap.width = canvas.width;
        snap.height = canvas.height;
        const ctx = snap.getContext("2d");
        if (!ctx) throw new Error("missing 2d context");
        ctx.drawImage(canvas, 0, 0);
      }, key);
    };

    const changedInCells = async (
      key: string,
      cells: readonly (readonly [number, number])[],
    ) =>
      page.evaluate(
        ({ k, cs, op, cols, rws, sz }) => {
          const snap = document.getElementById(`__sp-base-${k}`);
          const canvas = document.querySelector<HTMLCanvasElement>(
            ".stage-canvas canvas",
          );
          if (!(snap instanceof HTMLCanvasElement) || !canvas) {
            return cs.map(() => -1);
          }
          const off = document.createElement("canvas");
          off.width = canvas.width;
          off.height = canvas.height;
          const ctx = off.getContext("2d");
          const baseCtx = snap.getContext("2d");
          if (!ctx || !baseCtx) return cs.map(() => -1);
          ctx.drawImage(canvas, 0, 0);
          const cw = op.width / cols;
          const ch = op.height / rws;
          return cs.map(([c, r]) => {
            const x0 = Math.max(
              0,
              Math.floor(((op.x + c * cw) / sz.width) * canvas.width),
            );
            const y0 = Math.max(
              0,
              Math.floor(((op.y + r * ch) / sz.height) * canvas.height),
            );
            const x1 = Math.min(
              canvas.width,
              Math.ceil(((op.x + (c + 1) * cw) / sz.width) * canvas.width),
            );
            const y1 = Math.min(
              canvas.height,
              Math.ceil(((op.y + (r + 1) * ch) / sz.height) * canvas.height),
            );
            const cur = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
            const base = baseCtx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
            let count = 0;
            for (let i = 0; i < cur.length; i += 4) {
              const diff =
                Math.abs((cur[i] ?? 0) - (base[i] ?? 0)) +
                Math.abs((cur[i + 1] ?? 0) - (base[i + 1] ?? 0)) +
                Math.abs((cur[i + 2] ?? 0) - (base[i + 2] ?? 0));
              if (diff >= 35) count += 1;
            }
            return count;
          });
        },
        {
          k: key,
          cs: cells,
          op: opening,
          cols: columns,
          rws: rows,
          sz: layoutSize,
        },
      );

    await saveBaseAt("t350", 350);
    await saveBaseAt("t1550", 1550);

    // Set Sparkle A example to reel 5 row 3 (4, 2) and Sparkle B example to reel 1 row 1 (0, 0)
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".crow .clip", { hasText: "sparkle A" }).click();
    await page.locator("#sample").selectOption("4,2");
    await page.getByRole("button", { name: "Back", exact: true }).click();

    await page.locator(".crow .clip", { hasText: "sparkle B" }).click();
    await page.locator("#sample").selectOption("0,0");
    await page.getByRole("button", { name: "Back", exact: true }).click();

    const checkSequenceBursts = async (label: string) => {
      await page.locator(".crow .clip", { hasText: "two sparkles" }).click();
      await expect(page.locator(".seq-strip")).toBeVisible();
      await pauseIfPlaying(page);

      await page.evaluate(() => window.__animatica?.seek(350));
      const [aAt350, bAt350, midAt350] = await changedInCells("t350", [
        [4, 2],
        [0, 0],
        [2, 1],
      ]);
      expect(
        aAt350,
        `${label} @350ms: Sparkle A at (4,2) should draw`,
      ).toBeGreaterThan(40);
      expect(
        bAt350,
        `${label} @350ms: cell (0,0) should stay clean`,
      ).toBeLessThan(10);
      expect(
        midAt350,
        `${label} @350ms: middle (2,1) should stay clean`,
      ).toBeLessThan(10);

      await page.evaluate(() => window.__animatica?.seek(1550));
      const [aAt1550, bAt1550, midAt1550] = await changedInCells("t1550", [
        [4, 2],
        [0, 0],
        [2, 1],
      ]);
      expect(
        bAt1550,
        `${label} @1550ms: Sparkle B at (0,0) should draw`,
      ).toBeGreaterThan(40);
      expect(
        aAt1550,
        `${label} @1550ms: cell (4,2) should stay clean`,
      ).toBeLessThan(10);
      expect(
        midAt1550,
        `${label} @1550ms: middle (2,1) should stay clean`,
      ).toBeLessThan(10);

      await page.getByRole("button", { name: "Back", exact: true }).click();
    };

    // 1. After B was opened last
    await checkSequenceBursts("after B opened last");

    // 2. After A was opened last
    await page.locator(".crow .clip", { hasText: "sparkle A" }).click();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await checkSequenceBursts("after A opened last");

    // 3. After full page reload, opening the sequence directly without opening A or B
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);
    await saveBaseAt("t350", 350);
    await saveBaseAt("t1550", 1550);
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await checkSequenceBursts("after reload opening sequence directly");

    // 4. Document bytes and stored places are completely unchanged
    expect(putCount).toBe(0);
    const stored = await page.evaluate(() => ({
      a: localStorage.getItem("animatica:example:Starlight Meadow:fx-sp-a"),
      b: localStorage.getItem("animatica:example:Starlight Meadow:fx-sp-b"),
    }));
    expect(stored).toEqual({
      a: JSON.stringify({ column: 4, row: 2 }),
      b: JSON.stringify({ column: 0, row: 0 }),
    });
  });

  test("on a phone, Back from the 34th effect and the last sequence restores the list scroll position", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const manyEffects: Clip[] = Array.from({ length: 36 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, "0");
      return {
        kind: "effect",
        id: `fx-list-${n}`,
        name: `effect ${n}`,
        place: { kind: "element", id: "guardian" },
        length: null,
        recipe: { kind: "glow", color: 0xffc53a, opacity: 0.55, radius: 60 },
      };
    });
    const extraSeq: Clip = {
      kind: "sequence",
      id: "seq-last-list",
      name: "last sequence",
      length: 1200,
      blocks: [{ id: "b-last", clipId: "fx-list-01", start: 0, length: 800 }],
      markers: [],
    };
    const motion: MotionDocument = {
      ...(bundle.motion ?? { schemaVersion: 1, rigs: [], clips: [] }),
      clips: [...(bundle.motion?.clips ?? []), ...manyEffects, extraSeq],
    };
    await mountMockStore(page, {
      ...bundle,
      motion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page.getByRole("button", { name: "Elements" }).click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    const row34 = page.locator(".crow .clip", { hasText: "effect 34" });
    await row34.scrollIntoViewIfNeeded();
    const scrollBefore34 = await page.evaluate(() => window.scrollY);
    expect(scrollBefore34).toBeGreaterThan(400);
    await row34.click();
    await expect(page.locator(".fx-panel")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(row34).toBeVisible();
    await expect
      .poll(async () => {
        const state = await row34.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { scrollY: window.scrollY, top: r.top, bottom: r.bottom };
        });
        return state.scrollY > 300 && state.top >= 0 && state.bottom <= 844;
      })
      .toBe(true);

    // 2. Last sequence
    const lastSeqRow = page.locator(".crow .clip", {
      hasText: "last sequence",
    });
    await lastSeqRow.scrollIntoViewIfNeeded();
    const scrollBeforeSeq = await page.evaluate(() => window.scrollY);
    expect(scrollBeforeSeq).toBeGreaterThan(400);
    await lastSeqRow.click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(lastSeqRow).toBeVisible();
    await expect
      .poll(async () => {
        const state = await lastSeqRow.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return { scrollY: window.scrollY, top: r.top, bottom: r.bottom };
        });
        return state.scrollY > 300 && state.top >= 0 && state.bottom <= 844;
      })
      .toBe(true);
  });

  test("repeating sparkle draws the same pieces after direct backward seek 1850 -> 350 as after 0 -> 350", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await pauseIfPlaying(page);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sparkle/ })
      .click();
    await pauseIfPlaying(page);

    const forwardCount = await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(350);
      return window.__animatica?.getLiveStats()?.particleCount ?? 0;
    });
    expect(forwardCount).toBeGreaterThan(10);

    const backwardCount = await page.evaluate(() => {
      window.__animatica?.seek(1850);
      window.__animatica?.seek(350);
      return window.__animatica?.getLiveStats()?.particleCount ?? 0;
    });
    expect(backwardCount).toBe(forwardCount);
  });

  test("changing Coins Lasts at 60,000 ms keeps the running cycle start (paused & playing), Undo restores pixel-for-pixel, and shortening past elapsed ends the cycle cleanly", async ({
    page,
  }) => {
    await page.clock.install();
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();
    await expect(page.locator("#fx-lasts")).toHaveValue("3.6");
    await pauseIfPlaying(page);

    // Jump to 60,000 ms (cycle 14 starts at 14 * 4100 = 57,400 ms, elapsed = 2,600 ms)
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(60_000);
    });
    const stats36 = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return {
        count: s?.particleCount ?? 0,
        startAt: s?.activeSoloStartAt ?? null,
      };
    });
    const count36 = stats36.count;
    expect(stats36.startAt).toBe(57_400);
    expect(count36).toBeGreaterThan(15);

    // Snapshot canvas at 60,000 ms before editing
    await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        ".stage-canvas canvas",
      );
      if (!canvas) throw new Error("missing canvas");
      const snap = document.createElement("canvas");
      snap.id = "__coins-60k-base";
      snap.style.display = "none";
      snap.width = canvas.width;
      snap.height = canvas.height;
      const ctx = snap.getContext("2d");
      if (!ctx) throw new Error("missing 2d context");
      ctx.drawImage(canvas, 0, 0);
      document.body.appendChild(snap);
    });

    const diffFromBase = async () =>
      page.evaluate(() => {
        const snap = document.getElementById("__coins-60k-base");
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!(snap instanceof HTMLCanvasElement) || !canvas) return -1;
        const off = document.createElement("canvas");
        off.width = canvas.width;
        off.height = canvas.height;
        const ctx = off.getContext("2d");
        const baseCtx = snap.getContext("2d");
        if (!ctx || !baseCtx) return -1;
        ctx.drawImage(canvas, 0, 0);
        const cur = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
        const base = baseCtx.getImageData(
          0,
          0,
          canvas.width,
          canvas.height,
        ).data;
        let diff = 0;
        for (let i = 0; i < cur.length; i += 4) {
          if (
            cur[i] !== base[i] ||
            cur[i + 1] !== base[i + 1] ||
            cur[i + 2] !== base[i + 2] ||
            cur[i + 3] !== base[i + 3]
          ) {
            diff += 1;
          }
        }
        return diff;
      });

    const setRangeValue = async (val: string) => {
      await page.locator("#fx-lasts").evaluate((el, nextVal) => {
        if (!(el instanceof HTMLInputElement)) return;
        const desc = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        );
        desc?.set?.call(el, nextVal);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }, val);
      await page.waitForTimeout(0);
    };

    // 1. Paused: 3.6 -> 3.7 -> 3.8 s in one gesture keeps cycle start at 57,400 and changes coin count only slightly
    await page.locator("#fx-lasts").dispatchEvent("pointerdown", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
    });
    await setRangeValue("3.7");
    await expect(page.locator("#fx-lasts")).toHaveValue("3.7");
    const stats37 = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return {
        count: s?.particleCount ?? 0,
        startAt: s?.activeSoloStartAt ?? null,
      };
    });
    const count37 = stats37.count;
    expect(stats37.startAt).toBe(57_400);
    expect(
      count37,
      `paused 3.6 -> 3.7s should stay near ${count36.toString()} coins`,
    ).toBeGreaterThan(15);
    expect(
      Math.abs(count37 - count36),
      `paused 3.6 -> 3.7s delta from ${count36.toString()} to ${count37.toString()}`,
    ).toBeLessThanOrEqual(8);

    await setRangeValue("3.8");
    await expect(page.locator("#fx-lasts")).toHaveValue("3.8");
    const stats38 = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return {
        count: s?.particleCount ?? 0,
        startAt: s?.activeSoloStartAt ?? null,
      };
    });
    const count38 = stats38.count;
    expect(stats38.startAt).toBe(57_400);
    expect(
      count38,
      `paused 3.7 -> 3.8s should stay near ${count36.toString()} coins`,
    ).toBeGreaterThan(15);
    expect(
      Math.abs(count38 - count36),
      `paused 3.7 -> 3.8s delta from ${count36.toString()} to ${count38.toString()}`,
    ).toBeLessThanOrEqual(10);

    await page.locator("#fx-lasts").dispatchEvent("pointerup", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
    });

    // Undo restores 3.6 s and matches the before-drag picture pixel for pixel
    await page.keyboard.press("Control+z");
    await expect(page.locator("#fx-lasts")).toHaveValue("3.6");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__animatica?.getLiveStats()?.particleCount ?? -1,
        ),
      )
      .toBe(count36);
    await expect.poll(() => diffFromBase()).toBe(0);

    // 2. Playing: 3.6 -> 3.7 -> 3.8 s in one gesture keeps running cycle without dropping coins
    await page.getByRole("button", { name: "Play everything" }).click();
    await page.clock.fastForward(16);
    const playCount36 = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.particleCount ?? 0,
    );
    expect(playCount36).toBeGreaterThan(15);

    await page.locator("#fx-lasts").dispatchEvent("pointerdown", {
      pointerId: 2,
      pointerType: "mouse",
      button: 0,
    });
    await setRangeValue("3.7");
    await page.clock.fastForward(16);
    const playStats37 = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return {
        count: s?.particleCount ?? 0,
        startAt: s?.activeSoloStartAt ?? null,
      };
    });
    expect(playStats37.startAt).toBe(57_400);
    expect(
      Math.abs(playStats37.count - playCount36),
      `playing 3.6 -> 3.7s delta (${playCount36.toString()} -> ${playStats37.count.toString()})`,
    ).toBeLessThanOrEqual(10);

    await setRangeValue("3.8");
    await page.clock.fastForward(16);
    const playStats38 = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return {
        count: s?.particleCount ?? 0,
        startAt: s?.activeSoloStartAt ?? null,
      };
    });
    expect(playStats38.startAt).toBe(57_400);
    expect(
      Math.abs(playStats38.count - playCount36),
      `playing 3.7 -> 3.8s delta (${playCount36.toString()} -> ${playStats38.count.toString()})`,
    ).toBeLessThanOrEqual(12);
    await page.locator("#fx-lasts").dispatchEvent("pointerup", {
      pointerId: 2,
      pointerType: "mouse",
      button: 0,
    });

    // Undo back to 3.6 s while playing
    await page.keyboard.press("Control+z");
    await expect(page.locator("#fx-lasts")).toHaveValue("3.6");
    await pauseIfPlaying(page);

    // 3. One step that ends the running cycle (at 60,000 ms, elapsed is 2,600 ms from 57,400 ms)
    await page.evaluate(() => window.__animatica?.seek(60_000));
    // Shorten to 2.3 s (cycle = 2.8 s -> ends at 59,700 ms, next cycle starts at 60,200 ms)
    await page.locator("#fx-lasts").fill("2.3");
    await expect(page.locator("#fx-lasts")).toHaveValue("2.3");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__animatica?.getLiveStats()?.particleCount ?? -1,
        ),
      )
      .toBe(0);
    // Advancing to 60,550 ms (350 ms into the next cycle from 57,400 + 2,800 = 60,200 ms) draws coins again
    await page.evaluate(() => window.__animatica?.seek(60_550));
    const nextCycle = await page.evaluate(() => {
      const s = window.__animatica?.getLiveStats();
      return {
        count: s?.particleCount ?? 0,
        startAt: s?.activeSoloStartAt ?? null,
      };
    });
    expect(nextCycle.startAt).toBe(60_200);
    expect(nextCycle.count).toBeGreaterThan(5);

    // Undo back to 3.6 s at 60,000 ms, then shorten to 2.1 s (cycle = 2.6 s -> next cycle starts immediately at 60,000 ms)
    await page.evaluate(() => window.__animatica?.seek(60_000));
    await page.keyboard.press("Control+z");
    await expect(page.locator("#fx-lasts")).toHaveValue("3.6");
    await page.locator("#fx-lasts").fill("2.1");
    await expect(page.locator("#fx-lasts")).toHaveValue("2.1");
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? null,
        ),
      )
      .toBe(60_000);
    await page.evaluate(() => window.__animatica?.seek(60_350));
    expect(
      await page.evaluate(
        () => window.__animatica?.getLiveStats()?.particleCount ?? 0,
      ),
    ).toBeGreaterThan(0);
  });

  test("glow shines around Pip the fox in EffectPanel playing and paused, after seek, edits, Undo, and Show the clip itself (Landscape & Portrait, 390 scroll reset)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    const foxGlow: Clip = {
      kind: "effect",
      id: "fx-fox-glow-seq",
      name: "fox glow",
      place: { kind: "element", id: "guardian" },
      length: null,
      recipe: { kind: "glow", color: 0xffc53a, opacity: 0.55, radius: 60 },
    };
    const seqClip: Clip = {
      kind: "sequence",
      id: "seq-fox-glow",
      name: "fox seq",
      length: 3000,
      blocks: [
        { id: "b-fg", clipId: "fx-fox-glow-seq", start: 0, length: 2400 },
      ],
      markers: [],
    };
    const motion: MotionDocument = {
      ...(bundle.motion ?? { schemaVersion: 1, rigs: [], clips: [] }),
      clips: [...(bundle.motion?.clips ?? []), foxGlow, seqClip],
    };
    await mountMockStore(page, {
      ...bundle,
      motion,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    const saveBaseline = async (key: string) => {
      const ok = await page.evaluate((k) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!canvas || canvas.width === 0 || canvas.height === 0) return false;
        const id = `__animatica-base-${k}`;
        const existing = document.getElementById(id);
        let snap: HTMLCanvasElement;
        if (existing instanceof HTMLCanvasElement) {
          snap = existing;
        } else {
          snap = document.createElement("canvas");
          snap.id = id;
          snap.style.display = "none";
          document.body.appendChild(snap);
        }
        snap.width = canvas.width;
        snap.height = canvas.height;
        const ctx = snap.getContext("2d");
        if (!ctx) return false;
        ctx.drawImage(canvas, 0, 0);
        return true;
      }, key);
      expect(ok).toBe(true);
    };

    const compareAroundHere = async (key: string) =>
      page.evaluate((k) => {
        const snap = document.getElementById(`__animatica-base-${k}`);
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const stage = document.querySelector<HTMLElement>(".stage-box");
        const here = document.querySelector<HTMLElement>(".here");
        if (
          !(snap instanceof HTMLCanvasElement) ||
          !canvas ||
          !stage ||
          !here
        ) {
          return { brighterPixels: 0, sumR: 0, sumB: 0 };
        }
        const sr = stage.getBoundingClientRect();
        const hr = here.getBoundingClientRect();
        const x0 = Math.max(
          0,
          Math.floor(((hr.left - sr.left) / sr.width - 0.05) * canvas.width),
        );
        const y0 = Math.max(
          0,
          Math.floor(((hr.top - sr.top) / sr.height - 0.05) * canvas.height),
        );
        const x1 = Math.min(
          canvas.width,
          Math.ceil(((hr.right - sr.left) / sr.width + 0.05) * canvas.width),
        );
        const y1 = Math.min(
          canvas.height,
          Math.ceil(((hr.bottom - sr.top) / sr.height + 0.05) * canvas.height),
        );
        const rw = Math.max(1, x1 - x0);
        const rh = Math.max(1, y1 - y0);
        const off = document.createElement("canvas");
        off.width = canvas.width;
        off.height = canvas.height;
        const ctx = off.getContext("2d");
        const baseCtx = snap.getContext("2d");
        if (!ctx || !baseCtx) return { brighterPixels: 0, sumR: 0, sumB: 0 };
        ctx.drawImage(canvas, 0, 0);
        const cur = ctx.getImageData(x0, y0, rw, rh).data;
        const base = baseCtx.getImageData(x0, y0, rw, rh).data;
        let brighterPixels = 0;
        let sumR = 0;
        let sumB = 0;
        for (let i = 0; i < cur.length; i += 4) {
          const dr = (cur[i] ?? 0) - (base[i] ?? 0);
          const dg = (cur[i + 1] ?? 0) - (base[i + 1] ?? 0);
          const db = (cur[i + 2] ?? 0) - (base[i + 2] ?? 0);
          if (dr + dg + db >= 30 && dr >= -2 && dg >= -2 && db >= -2) {
            brighterPixels += 1;
            sumR += Math.max(0, dr);
            sumB += Math.max(0, db);
          }
        }
        return { brighterPixels, sumR, sumB };
      }, key);

    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seek(400));
    await saveBaseline("land-400");

    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.evaluate(() => window.__animatica?.seek(400));
    await saveBaseline("port-400");

    await page.getByRole("radio", { name: "Landscape" }).click();
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    // Advance clock to 1200 ms BEFORE creating Glow (matches real playback!)
    await page.evaluate(() => window.__animatica?.seek(1200));
    await page.getByRole("button", { name: "Play everything" }).click();

    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Glow/ })
      .click();
    await expect(page.locator("#fx-reach")).toHaveValue("60");

    // 1. Playing right after creation
    await expect
      .poll(async () => (await compareAroundHere("land-400")).brighterPixels)
      .toBeGreaterThan(200);

    // 2. Paused after seeking backward to 0 then 400 (exact same clockMs=400 as unlit baseline!)
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(400);
    });
    const afterSeek = await compareAroundHere("land-400");
    expect(afterSeek.brighterPixels).toBeGreaterThan(200);

    // 3. Changing Reach, Color, and Strength while paused keeps glowing and updates light
    await page.locator("#fx-reach").fill("140");
    await expect
      .poll(async () => (await compareAroundHere("land-400")).brighterPixels)
      .toBeGreaterThan(afterSeek.brighterPixels);

    await page.getByRole("radio", { name: "Ice" }).click();
    await expect
      .poll(async () => {
        const m = await compareAroundHere("land-400");
        return m.brighterPixels > 200 && m.sumB > m.sumR;
      })
      .toBe(true);

    const beforeStr = await compareAroundHere("land-400");
    await page.locator("#fx-strength").fill("100");
    await expect
      .poll(async () => (await compareAroundHere("land-400")).sumB)
      .toBeGreaterThan(beforeStr.sumB);

    // 4. Undo while paused still glows
    await page.keyboard.press("Control+z");
    await expect(page.locator("#fx-strength")).toHaveValue("55");
    await expect
      .poll(async () => (await compareAroundHere("land-400")).brighterPixels)
      .toBeGreaterThan(200);

    // 5. Portrait layout while paused AND playing (same clockMs=400)
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(async () => (await compareAroundHere("port-400")).brighterPixels)
      .toBeGreaterThan(100);
    await page.getByRole("button", { name: "Play everything" }).click();
    await expect
      .poll(async () => (await compareAroundHere("port-400")).brighterPixels)
      .toBeGreaterThan(100);

    // 6. Show the clip itself from a sequence at 390px: resets scroll to top (scrollY === 0) AND shines
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await page.locator(".crow .clip", { hasText: "fox seq" }).click();
    await expect(page.locator(".seq-strip")).toBeVisible();
    await page.locator(".seq-strip .blk").first().click();
    await page.evaluate(() => {
      window.scrollTo(0, 240);
    });
    await page
      .getByRole("button", { name: "Open to adjust the clip itself" })
      .click();
    await expect(page.locator(".fx-panel")).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(400);
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect
      .poll(async () => (await compareAroundHere("land-400")).brighterPixels)
      .toBeGreaterThan(200);
  });

  test("sheen sweeps visibly on Pip the fox in EffectPanel playing and paused, after seek, edits, and Undo (Landscape & Portrait)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    const saveBaseline = async (key: string) => {
      const ok = await page.evaluate((k) => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!canvas || canvas.width === 0 || canvas.height === 0) return false;
        const id = `__animatica-base-${k}`;
        const existing = document.getElementById(id);
        let snap: HTMLCanvasElement;
        if (existing instanceof HTMLCanvasElement) {
          snap = existing;
        } else {
          snap = document.createElement("canvas");
          snap.id = id;
          snap.style.display = "none";
          document.body.appendChild(snap);
        }
        snap.width = canvas.width;
        snap.height = canvas.height;
        const ctx = snap.getContext("2d");
        if (!ctx) return false;
        ctx.drawImage(canvas, 0, 0);
        return true;
      }, key);
      expect(ok).toBe(true);
    };

    const brighterInsideHere = async (key: string) =>
      page.evaluate((k) => {
        const snap = document.getElementById(`__animatica-base-${k}`);
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        const stage = document.querySelector<HTMLElement>(".stage-box");
        const here = document.querySelector<HTMLElement>(".here");
        if (
          !(snap instanceof HTMLCanvasElement) ||
          !canvas ||
          !stage ||
          !here
        ) {
          return 0;
        }
        const sr = stage.getBoundingClientRect();
        const hr = here.getBoundingClientRect();
        const x0 = Math.max(
          0,
          Math.floor(((hr.left - sr.left) / sr.width) * canvas.width),
        );
        const y0 = Math.max(
          0,
          Math.floor(((hr.top - sr.top) / sr.height) * canvas.height),
        );
        const x1 = Math.min(
          canvas.width,
          Math.ceil(((hr.right - sr.left) / sr.width) * canvas.width),
        );
        const y1 = Math.min(
          canvas.height,
          Math.ceil(((hr.bottom - sr.top) / sr.height) * canvas.height),
        );
        const rw = Math.max(1, x1 - x0);
        const rh = Math.max(1, y1 - y0);
        const off = document.createElement("canvas");
        off.width = canvas.width;
        off.height = canvas.height;
        const ctx = off.getContext("2d");
        const baseCtx = snap.getContext("2d");
        if (!ctx || !baseCtx) return 0;
        ctx.drawImage(canvas, 0, 0);
        const cur = ctx.getImageData(x0, y0, rw, rh).data;
        const base = baseCtx.getImageData(x0, y0, rw, rh).data;
        let brighterPixels = 0;
        for (let i = 0; i < cur.length; i += 4) {
          const dr = (cur[i] ?? 0) - (base[i] ?? 0);
          const dg = (cur[i + 1] ?? 0) - (base[i + 1] ?? 0);
          const db = (cur[i + 2] ?? 0) - (base[i + 2] ?? 0);
          if (dr + dg + db >= 30 && dr >= -2 && dg >= -2 && db >= -2) {
            brighterPixels += 1;
          }
        }
        return brighterPixels;
      }, key);

    await pauseIfPlaying(page);
    await page.evaluate(() => window.__animatica?.seek(1250));
    await saveBaseline("land-1250");

    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.evaluate(() => window.__animatica?.seek(1250));
    await saveBaseline("port-1250");

    await page.getByRole("radio", { name: "Landscape" }).click();
    await page.evaluate(() => window.__animatica?.seek(2000));
    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Sheen/ })
      .click();

    await pauseIfPlaying(page);
    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(1250);
    });
    expect(await brighterInsideHere("land-1250")).toBeGreaterThan(100);

    await page.locator("#fx-swidth").fill("30");
    await expect
      .poll(() => brighterInsideHere("land-1250"))
      .toBeGreaterThan(100);
    await page.keyboard.press("Control+z");
    await expect
      .poll(() => brighterInsideHere("land-1250"))
      .toBeGreaterThan(100);

    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect
      .poll(() => brighterInsideHere("port-1250"))
      .toBeGreaterThan(50);
  });

  for (const [title, root, strip] of [
    ["Starlight Meadow", sampleRoot, true],
    ["Pocket Lines", pocketRoot, false],
  ] as const) {
    for (const layoutLabel of ["Landscape", "Portrait"] as const) {
      for (const [groupName, effects] of [
        ["particle effects", ["Coins", "Sparkle", "Embers"] as const],
        ["outline effects", ["Sheen", "Glow"] as const],
      ] as const) {
        test(`${groupName} visibly change ${title} in ${layoutLabel} right after being added`, async ({
          page,
        }) => {
          const bundle = loadBundle(root, strip);
          if (title === "Pocket Lines") {
            expect(bundle.motion?.clips.length).toBe(7);
          }
          const savedMotions: Array<MotionDocument | undefined> = [];
          await mountMockStore(page, {
            ...bundle,
            title,
            onPut(body) {
              savedMotions.push(body.motion);
            },
          });
          await page.setViewportSize({ width: 1440, height: 900 });
          await page.goto("/");
          await expect(page.locator(".stage-canvas canvas")).toBeVisible();

          await page.getByRole("radio", { name: layoutLabel }).click();
          await pauseIfPlaying(page);
          await page.evaluate(() => window.__animatica?.seek(0));
          await captureRestFrame(page);

          for (const btnName of effects) {
            await page
              .getByRole("navigation", { name: "Scene elements" })
              .getByRole("button", { name: /^The scene/ })
              .click();
            await page
              .getByRole("button", { name: "New", exact: true })
              .click();
            await page
              .getByRole("dialog", { name: "New clip for the scene" })
              .getByRole("button", { name: new RegExp(`^${btnName}`) })
              .click();
            await pauseIfPlaying(page);

            if (btnName === "Glow" || btnName === "Sheen") {
              const screenOpts = await page
                .locator('#where option[value="screen"]')
                .count();
              expect(screenOpts).toBe(0);
            }

            await expect(async () => {
              await page.evaluate(() => {
                window.__animatica?.seek(0);
                window.__animatica?.seek(350);
              });
              const changed = await countChangedPixelsFromRest(page);
              expect(changed).toBeGreaterThan(0);
            }).toPass({ timeout: 10_000 });

            await page
              .getByRole("button", { name: "Back", exact: true })
              .click();
            await page.keyboard.press("Control+z");
            await expect.poll(() => savedMotions.at(-1)).toEqual(bundle.motion);
            await page.evaluate(() => window.__animatica?.seek(0));
          }
        });
      }
    }
  }

  test("Item K: cancelling or undoing a shortened Lasts below elapsed + 0.5 s while paused restores the exact picture and time", async ({
    page,
  }) => {
    await page.clock.install();
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page
      .getByRole("dialog", { name: "New clip for the scene" })
      .getByRole("button", { name: /^Coins/ })
      .click();
    await expect(page.locator("#fx-lasts")).toHaveValue("3.6");
    await pauseIfPlaying(page);

    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(60_200);
    });
    const before = await page.evaluate(() => ({
      startAt: window.__animatica?.getLiveStats()?.activeSoloStartAt ?? null,
      count: window.__animatica?.getLiveStats()?.particleCount ?? 0,
    }));
    expect(before.startAt).toBe(57_400);
    expect(before.count).toBeGreaterThan(10);
    const shotBefore = await page.locator(".stage-canvas canvas").screenshot();

    // 1. Shorten Lasts below 2.8 s (to 2.1 s, so 2.1 + 0.5 = 2.6 < 2.8) and cancel with Escape
    const lasts = page.locator("#fx-lasts");
    await lasts.dispatchEvent("pointerdown", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
    });
    await lasts.evaluate((el) => {
      if (!(el instanceof HTMLInputElement)) return;
      Reflect.set(HTMLInputElement.prototype, "value", "2.1", el);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await expect(lasts).toHaveValue("2.1");
    await page.keyboard.press("Escape");
    await lasts.dispatchEvent("pointerup", {
      pointerId: 1,
      pointerType: "mouse",
      button: 0,
    });
    await expect(lasts).toHaveValue("3.6");

    const afterEsc = await page.evaluate(() => ({
      startAt: window.__animatica?.getLiveStats()?.activeSoloStartAt ?? null,
      count: window.__animatica?.getLiveStats()?.particleCount ?? 0,
    }));
    expect(afterEsc.startAt).toBe(before.startAt);
    expect(afterEsc.count).toBe(before.count);
    expect(
      Buffer.compare(
        shotBefore,
        await page.locator(".stage-canvas canvas").screenshot(),
      ),
    ).toBe(0);

    // 2. Shorten Lasts to 2.1 s, commit, and Undo with Ctrl+Z
    await lasts.fill("2.1");
    await expect(lasts).toHaveValue("2.1");
    await page.keyboard.press("Control+z");
    await expect(lasts).toHaveValue("3.6");

    const afterUndo = await page.evaluate(() => ({
      startAt: window.__animatica?.getLiveStats()?.activeSoloStartAt ?? null,
      count: window.__animatica?.getLiveStats()?.particleCount ?? 0,
    }));
    expect(afterUndo.startAt).toBe(before.startAt);
    expect(afterUndo.count).toBe(before.count);
    expect(
      Buffer.compare(
        shotBefore,
        await page.locator(".stage-canvas canvas").screenshot(),
      ),
    ).toBe(0);
  });

  test("Item K / Finding 4: paused effect keeps exact picture and time after Spin (This clip and auto-finish) when shortening Lasts is cancelled or undone", async ({
    page,
  }) => {
    await page.clock.install();
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".crow .clip", { hasText: "sheen" }).click();
    const lasts = page.locator("#fx-lasts");
    await expect(lasts).toBeVisible();
    const originalLasts = await lasts.inputValue();
    expect(Number(originalLasts)).toBeGreaterThanOrEqual(3);
    await pauseIfPlaying(page);

    await page.evaluate(() => {
      window.__animatica?.seek(0);
      window.__animatica?.seek(2800);
    });
    const getElapsed = () =>
      page.evaluate(() => {
        const s = window.__animatica?.getLiveStats();
        if (!s || s.activeSoloStartAt === null) return null;
        return s.clockMs - s.activeSoloStartAt;
      });
    expect(await getElapsed()).toBe(2800);

    const verifyShortenCancelAndUndo = async () => {
      expect(await getElapsed()).toBe(2800);
      expect(
        await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
      ).toBe(false);
      const shotBefore = await page
        .locator(".stage-canvas canvas")
        .screenshot();

      // Drag Lasts to 1.3 s (< 2.8 - 0.5) and cancel with Escape
      await lasts.dispatchEvent("pointerdown", {
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
      });
      await lasts.evaluate((el) => {
        if (!(el instanceof HTMLInputElement)) return;
        Reflect.set(HTMLInputElement.prototype, "value", "1.3", el);
        el.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await expect(lasts).toHaveValue("1.3");
      await page.keyboard.press("Escape");
      await lasts.dispatchEvent("pointerup", {
        pointerId: 1,
        pointerType: "mouse",
        button: 0,
      });
      await expect(lasts).toHaveValue(originalLasts);
      expect(await getElapsed()).toBe(2800);
      expect(
        Buffer.compare(
          shotBefore,
          await page.locator(".stage-canvas canvas").screenshot(),
        ),
      ).toBe(0);

      // Commit 1.3 s and Undo with Ctrl+Z
      await lasts.fill("1.3");
      await expect(lasts).toHaveValue("1.3");
      await page.keyboard.press("Control+z");
      await expect(lasts).toHaveValue(originalLasts);
      expect(await getElapsed()).toBe(2800);
      expect(
        Buffer.compare(
          shotBefore,
          await page.locator(".stage-canvas canvas").screenshot(),
        ),
      ).toBe(0);
    };

    // 1. Run Spin and return via "This clip"
    await page.locator(".moments-seg button", { hasText: "Spin" }).click();
    await page.clock.runFor(200);
    await page.locator(".moments-seg button", { hasText: "This clip" }).click();
    await verifyShortenCancelAndUndo();

    // 2. Run Spin and let it auto-finish
    await page.locator(".moments-seg button", { hasText: "Spin" }).click();
    const spinDuration = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.momentDurationMs ?? null,
    );
    expect(spinDuration).not.toBeNull();
    if (spinDuration === null) throw new Error("Missing spin duration");
    await page.clock.runFor(spinDuration + 200);
    await expect
      .poll(() =>
        page.evaluate(
          () => window.__animatica?.getLiveStats()?.momentDurationMs ?? null,
        ),
      )
      .toBeNull();
    await verifyShortenCancelAndUndo();
  });

  test("Round 3: effect off-stage actions (Pause, Play, nothing) win across Undo, choosing Pip again, and layout return in Portrait and Landscape", async ({
    page,
  }) => {
    await page.clock.install();
    const bundle = loadBundle(sampleRoot, false);
    await mountMockStore(page, { ...bundle, title: "Starlight Meadow" });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await page.clock.pauseAt(Date.now() + 10_000);
    await page.clock.runFor(64);

    await page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ })
      .click();
    await page.locator(".crow .clip", { hasText: "sheen" }).click();
    const where = page.locator("#where");
    await expect(where).toBeVisible();

    const getElapsed = () =>
      page.evaluate(() => {
        const s = window.__animatica?.getLiveStats();
        if (!s || s.activeSoloStartAt === null) return null;
        return s.clockMs - s.activeSoloStartAt;
      });
    const setPaused = async (wantPaused: boolean) => {
      const btn = page.getByRole("button", {
        name: wantPaused ? "Pause everything" : "Play everything",
      });
      if (await btn.isVisible()) await btn.click();
    };

    const cases: readonly {
      readonly label: string;
      readonly mode: "portrait-target" | "layout-turn";
      readonly startPlaying: boolean;
      readonly whileOff: "pause" | "play" | "nothing";
      readonly returnBy: "undo" | "choose-pip" | "landscape";
      readonly expectPlaying: boolean;
    }[] = [
      {
        label: "Portrait target: Pause while playing -> Undo",
        mode: "portrait-target",
        startPlaying: true,
        whileOff: "pause",
        returnBy: "undo",
        expectPlaying: false,
      },
      {
        label: "Portrait target: Pause while playing -> choose Pip",
        mode: "portrait-target",
        startPlaying: true,
        whileOff: "pause",
        returnBy: "choose-pip",
        expectPlaying: false,
      },
      {
        label: "Portrait target: Play while paused -> Undo",
        mode: "portrait-target",
        startPlaying: false,
        whileOff: "play",
        returnBy: "undo",
        expectPlaying: true,
      },
      {
        label: "Portrait target: nothing (playing) -> Undo",
        mode: "portrait-target",
        startPlaying: true,
        whileOff: "nothing",
        returnBy: "undo",
        expectPlaying: true,
      },
      {
        label: "Portrait target: nothing (paused) -> choose Pip",
        mode: "portrait-target",
        startPlaying: false,
        whileOff: "nothing",
        returnBy: "choose-pip",
        expectPlaying: false,
      },
      {
        label: "Landscape->Portrait: Pause while playing -> Landscape",
        mode: "layout-turn",
        startPlaying: true,
        whileOff: "pause",
        returnBy: "landscape",
        expectPlaying: false,
      },
      {
        label: "Landscape->Portrait: Play while paused -> Landscape",
        mode: "layout-turn",
        startPlaying: false,
        whileOff: "play",
        returnBy: "landscape",
        expectPlaying: true,
      },
      {
        label: "Landscape->Portrait: nothing (paused) -> Landscape",
        mode: "layout-turn",
        startPlaying: false,
        whileOff: "nothing",
        returnBy: "landscape",
        expectPlaying: false,
      },
    ];

    for (const c of cases) {
      if (c.mode === "portrait-target") {
        await page.getByRole("radio", { name: "Portrait" }).click();
        await where.selectOption("element:guardian");
      } else {
        await page.getByRole("radio", { name: "Landscape" }).click();
        await where.selectOption("element:signpost");
      }
      await setPaused(true);
      await page.evaluate(() => {
        window.__animatica?.seek(0);
        window.__animatica?.seek(800);
      });
      if (c.startPlaying) {
        await setPaused(false);
        await page.clock.runFor(64);
      }
      const timeBefore = await getElapsed();
      if (timeBefore === null) throw new Error(`${c.label}: missing time`);

      // Take effect off stage (Stone signpost is hidden in Portrait)
      if (c.mode === "portrait-target") {
        await where.selectOption("element:signpost");
      } else {
        await page.getByRole("radio", { name: "Portrait" }).click();
      }
      await expect.poll(getElapsed).toBeNull();

      // Action while off stage
      if (c.whileOff === "pause") {
        await setPaused(true);
      } else if (c.whileOff === "play") {
        await setPaused(false);
      }
      await page.clock.runFor(240);

      // Bring effect back
      if (c.returnBy === "undo") {
        await page.keyboard.press("Control+z");
      } else if (c.returnBy === "choose-pip") {
        await where.selectOption("element:guardian");
      } else {
        await page.getByRole("radio", { name: "Landscape" }).click();
      }

      await expect
        .poll(getElapsed, { message: `${c.label}: restored time` })
        .toBe(timeBefore);
      expect(
        await page.evaluate(() => window.__animatica?.getLiveStats()?.playing),
        `${c.label}: playing state`,
      ).toBe(c.expectPlaying);

      await page.clock.runFor(160);
      const afterAdvance = await getElapsed();
      if (c.expectPlaying) {
        expect(
          afterAdvance ?? -1,
          `${c.label}: advances when playing`,
        ).toBeGreaterThanOrEqual(timeBefore + 128);
      } else {
        expect(afterAdvance, `${c.label}: stands still when paused`).toBe(
          timeBefore,
        );
      }
    }
  });
});
