import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { computeSizes } from "@slotbench/animatica-document";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";
import { formatClipRowKb } from "../src/views/scene/format-sizes.ts";
import { attachConsoleGuard } from "./slice11-harness.ts";

const sampleRoot = resolve(import.meta.dirname, "../sample");
const readJson = (path: string): unknown =>
  JSON.parse(readFileSync(resolve(sampleRoot, path), "utf8"));

function loadSample() {
  const scene = BuiltScene.parse(readJson("scene/scene.json"));
  const sha = scene.animation?.motion ?? "";
  const motion = readMotion(readJson(`scene/motion-${sha.slice(0, 8)}.json`));
  const manifest = z
    .object({
      images: z.record(
        z.string(),
        z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
      ),
    })
    .parse(readJson("assets/manifest.json"));
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  const pictures = new Map<string, Buffer>();
  for (const [id, entry] of Object.entries(manifest.images)) {
    const file = entry.levels[0].file;
    const bytes = readFileSync(resolve(sampleRoot, "assets", file));
    pictures.set(id, bytes);
    pictureFiles[id] = { file, bytes: bytes.byteLength };
  }
  return { scene, motion, sha, pictureFiles, pictures };
}

/** Serves the sample scene with another motion document. Saves are accepted and forgotten. */
async function open(
  page: Page,
  change: (motion: MotionDocument) => MotionDocument = (motion) => motion,
) {
  const sample = loadSample();
  const motion = MotionDocument.parse(change(sample.motion));
  let revision = 1;
  let saved = motion;
  await page.route("**/scene-store", async (route) => {
    const stored = {
      scene: sample.scene,
      motion,
      motionChecksum: sample.sha,
      revision: revision.toString(),
      pictureFiles: sample.pictureFiles,
      clientSize: { baseBytes: 200_000, motionPlayerBytes: 20_000 },
    };
    if (route.request().method() !== "PUT") {
      await route.fulfill({ json: { ...stored, title: "Starlight Meadow" } });
      return;
    }
    revision += 1;
    const sent = z
      .object({ motion: MotionDocument })
      .parse(route.request().postDataJSON());
    saved = sent.motion;
    await route.fulfill({
      json: {
        ...stored,
        ok: true,
        revision: revision.toString(),
        motion: sent.motion,
      },
    });
  });
  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = decodeURIComponent(route.request().url().split("/").pop() ?? "");
    await route.fulfill({
      contentType: "image/png",
      body: sample.pictures.get(id) ?? Buffer.alloc(0),
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Pause everything" }).click();
  return {
    ...sample,
    savedMotion: () => saved,
    clipsOpened: motion.clips.length,
  };
}

async function openSceneClip(page: Page, name: string) {
  const elements = page.getByRole("button", { name: /^Elements/ });
  if (await elements.isVisible()) await elements.click();
  await page
    .getByRole("navigation", { name: "Scene elements" })
    .getByRole("button", { name: /^The scene/ })
    .click();
  await page.locator(".crow .clip", { hasText: name }).click();
}

/** Where a slider shows `value`, in page coordinates. */
async function pointAt(slider: Locator, value: number) {
  await slider.scrollIntoViewIfNeeded();
  const range = await slider.evaluate((el) =>
    el instanceof HTMLInputElement
      ? { min: Number(el.min), max: Number(el.max) }
      : undefined,
  );
  const box = await slider.boundingBox();
  if (!range || !box) throw new Error("Expected a slider on screen");
  const share = (value - range.min) / (range.max - range.min);
  return {
    x: box.x + 9 + share * (box.width - 18),
    y: box.y + box.height / 2,
  };
}

/**
 * Sets a slider on the first of two things, then presses that same value on the
 * second. The second one's slider is the same page element.
 */
async function pressTheOldValue(
  page: Page,
  options: {
    readonly slider: Locator;
    readonly choose: (which: 0 | 1) => Promise<void>;
    readonly press: (point: { x: number; y: number }) => Promise<void>;
    readonly first: number;
  },
) {
  const { slider, choose, press, first } = options;
  await choose(0);
  await press(await pointAt(slider, first));
  const left = await slider.inputValue();
  await choose(1);
  const before = await slider.inputValue();
  expect(before).not.toBe(left);
  await press(await pointAt(slider, Number(left)));
  // Within a few steps: the thumb's own width decides the exact one.
  const step = Number(await slider.getAttribute("step"));
  await expect
    .poll(async () =>
      Math.abs(Number(await slider.inputValue()) - Number(left)),
    )
    .toBeLessThanOrEqual(step * 3);
}

for (const size of [
  { width: 1440, height: 900, touch: false },
  { width: 390, height: 844, touch: true },
]) {
  test.describe(`a slider shared between blocks at ${size.width.toString()}`, () => {
    test.use({
      viewport: { width: size.width, height: size.height },
      hasTouch: size.touch,
      isMobile: size.touch,
    });

    for (const { label, id, first } of [
      { label: "Starts", id: "#s-b-at", first: 700 },
      { label: "Lasts", id: "#s-b-len", first: 700 },
    ]) {
      test(`${label} takes a press where the other block's time stood`, async ({
        page,
      }) => {
        await open(page);
        await openSceneClip(page, "big win");
        await pressTheOldValue(page, {
          slider: page.locator(id),
          choose: (which) =>
            page
              .locator(".blk")
              .nth(which * 2)
              .click(),
          press: ({ x, y }) =>
            size.touch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y),
          first,
        });
      });
    }
  });
}

// A regression guard only: Back unmounts the panel, so this passes without the
// shared-element repair too.
test("an effect's slider takes a press where another effect's value stood", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, (motion) => ({
    ...motion,
    clips: [
      ...motion.clips,
      ...motion.clips
        .filter((c) => c.id === "scene-fireflies")
        .map((c) => ({ ...c, id: "scene-snow", name: "snow" })),
    ],
  }));
  await openSceneClip(page, "idle");
  await pressTheOldValue(page, {
    slider: page.getByRole("slider", { name: "Amount" }),
    choose: async (which) => {
      if (which === 1) {
        await page
          .locator(".details")
          .getByRole("button", { name: "Back" })
          .click();
        await page.locator(".crow .clip", { hasText: "snow" }).click();
      }
    },
    press: ({ x, y }) => page.mouse.click(x, y),
    first: 20,
  });
});

test("part costs are worked out off the page's main thread", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const console = attachConsoleGuard(page);
  // Enough clips that their costs take far longer than anything else a change does.
  const many = 40;
  const shown = await open(page, (motion) => ({
    ...motion,
    clips: [
      ...motion.clips,
      ...Array.from({ length: many }, (_, copy) => ({
        kind: "sequence" as const,
        id: `extra-${copy.toString()}`,
        name: `extra ${copy.toString()}`,
        length: 4000,
        blocks: [],
        markers: Array.from({ length: 30 }, (__, at) => ({
          name: `m${(copy * 7919 + at * 104729).toString(36)}`,
          at: at * 100,
        })),
      })),
    ],
  }));
  await openSceneClip(page, "big win");
  const size = page.locator(".seq-adds, .details").first();
  await expect(size).not.toContainText("not known");

  // A new sequence has no cost until the worker answers.
  await page.locator(".details").getByRole("button", { name: "Back" }).click();
  await page.getByRole("button", { name: "New", exact: true }).click();
  const measured = await page.evaluate(async () => {
    const tasks: number[] = [];
    const observer = new PerformanceObserver((list) => {
      tasks.push(...list.getEntries().map((entry) => entry.duration));
    });
    observer.observe({ type: "longtask" });
    const dialog = document.querySelector('[role="dialog"]');
    const sequence = [...(dialog?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent.startsWith("Sequence"),
    );
    const start = performance.now();
    sequence?.click();
    const waiting = () =>
      document.querySelector(".details")?.textContent.includes("not known") ??
      true;
    do {
      await new Promise((done) => setTimeout(done, 20));
    } while (waiting());
    const took = performance.now() - start;
    observer.disconnect();
    return { took, longest: Math.max(0, ...tasks) };
  });

  // In one task on the page, the longest task would be the whole wait.
  expect(measured.longest).toBeLessThan(measured.took / 2);
  expect(page.workers().map((w) => w.url())).toEqual([
    expect.stringContaining("size-costs-worker"),
  ]);

  // The number that arrives is the one the calculation gives.
  await page.locator(".details").getByRole("button", { name: "Back" }).click();
  // The added sequence is part of the document that the cost belongs to.
  await expect
    .poll(() => shown.savedMotion().clips.length)
    .toBe(shown.clipsOpened + 1);
  const bigWin = computeSizes(
    shown.scene,
    shown.savedMotion(),
    shown.pictureFiles,
  ).clips.find((c) => c.clipId === "big-win");
  if (typeof bigWin?.bytes !== "number") throw new Error("Expected a cost");
  await expect(page.locator(".crow", { hasText: "big win" })).toContainText(
    formatClipRowKb(bigWin.bytes).text,
  );
  console.assertClean();
});
