
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import type { Page } from "@playwright/test";
import { serveSite } from "./static-site.ts";

const WIDTHS = [1440, 768, 390];
const LIMIT_PERCENT = 0.5;
const PRODUCTS = ["emotiona", "scenaria", "animatica", "mechanaria"];
const root = join(import.meta.dirname, "..");
const output = join(root, ".preview/landing");
mkdirSync(output, { recursive: true });

async function assetsReady(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([
      ...[...document.images].map((image) => image.decode()),
      ...[...document.querySelectorAll("video")].map((video) => {
        if (!video.poster) return Promise.resolve();
        const poster = new Image();
        poster.src = video.poster;
        return poster.decode();
      }),
    ]);
  });
}

const mockup = await serveSite(join(root, "docs/design/product-pages"), 4421);
try {
  const built = await serveSite(join(root, "site"), 4391);
  try {
    const browser = await chromium.launch({ ignoreDefaultArgs: ["--disable-features=BackForwardCache"] });
    try {
      const context = await browser.newContext({ reducedMotion: "reduce" });
      const page = await context.newPage();
      let failed = false;

      async function capture(url: string, name: string, excludePictures: boolean) {
        await page.goto(url);
        await assetsReady(page);
        const height = await page.evaluate(() => document.documentElement.scrollHeight);
        const boxes = excludePictures
          ? await page.evaluate(() =>
              [...document.querySelectorAll(".card .pic, .player video")].map((element) => {
                const rect = element.getBoundingClientRect();
                return {
                  x: Math.floor(rect.left + scrollX),
                  y: Math.floor(rect.top + scrollY),
                  w: Math.ceil(rect.width),
                  h: Math.ceil(rect.height),
                };
              }),
            )
          : [];
        const image = await page.screenshot({ path: join(output, name + ".png"), fullPage: true });
        return { height, boxes, image: image.toString("base64") };
      }

      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        for (const id of ["", ...PRODUCTS]) {
          const name = (id || "home") + "-" + width;
          const expected = await capture(mockup.url + "/" + (id ? id + ".html" : ""), "mockup-" + name, width === 390);
          const actual = await capture(built.url + "/" + id, "built-" + name, width === 390);
          const boxesMatch =
            expected.boxes.length === actual.boxes.length &&
            expected.boxes.every((box, index) => {
              const other = actual.boxes[index]!;
              return (
                Math.abs(box.x - other.x) <= 1 &&
                Math.abs(box.y - other.y) <= 1 &&
                Math.abs(box.w - other.w) <= 1 &&
                Math.abs(box.h - other.h) <= 1
              );
            });
          if (!boxesMatch) {
            console.error(name + ": picture rectangles differ from mockup", expected.boxes, actual.boxes);
            failed = true;
          }
          const result = await page.evaluate(
            async ([aData, bData, ignoreBoxes]) => {
              const [a, b] = await Promise.all(
                [aData, bData].map(async (data) => {
                  const image = new Image();
                  image.src = `data:image/png;base64,${data}`;
                  await image.decode();
                  return image;
                }),
              );
              const width = Math.max(a!.width, b!.width);
              const height = Math.max(a!.height, b!.height);
              const canvas = document.createElement("canvas");
              canvas.width = width;
              canvas.height = height;
              const context = canvas.getContext("2d", { willReadFrequently: true })!;
              const read = (image: HTMLImageElement) => {
                context.clearRect(0, 0, width, height);
                context.drawImage(image, 0, 0);
                return context.getImageData(0, 0, width, height).data;
              };
              const first = read(a!);
              const second = read(b!);
              const diff = context.createImageData(width, height);
              let differing = 0;
              for (let y = 0; y < height; y += 1) {
                for (let x = 0; x < width; x += 1) {
                  const i = (y * width + x) * 4;
                  const ignored = ignoreBoxes.some(
                    (box) => x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h,
                  );
                  const same = ignored || [0, 1, 2, 3].every((c) => first[i + c] === second[i + c]);
                  if (!same) differing += 1;
                  // Matching pixels are a faint copy of the page; differing ones are red.
                  for (const c of [0, 1, 2]) diff.data[i + c] = same ? 200 + first[i + c]! * 0.2 : c === 0 ? 255 : 0;
                  diff.data[i + 3] = 255;
                }
              }
              context.putImageData(diff, 0, 0);
              return {
                percent: (100 * differing) / (width * height),
                differing,
                image: canvas.toDataURL("image/png").split(",")[1]!,
              };
            },
            [expected.image, actual.image, expected.boxes] as const,
          );

          writeFileSync(join(output, "diff-" + name + ".png"), Buffer.from(result.image, "base64"));
          const matches = result.percent < LIMIT_PERCENT && expected.height === actual.height;
          console.log(name + ": " + result.percent.toFixed(4) + "% differ; heights " + expected.height + "/" + actual.height);
          failed ||= !matches;
        }
      }
      await context.close();

      if (!process.argv.includes("--still-only")) {
        for (const [name, url, suffix] of [["mockup", mockup.url, ".html"], ["built", built.url, ""]] as const) {
          for (const width of [390, 1440]) {
            const moves = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 900 } });
            await moves.route("**/*.mp4", (route) => route.abort());
            await moves.addInitScript(() => {
              // Use the same poster on both sites so each comparison isolates the move.
              HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException("Held for capture", "NotAllowedError"));
              document.addEventListener("DOMContentLoaded", () => document.querySelector("video")?.removeAttribute("src"));
              addEventListener("pagereveal", (event) => {
                if (!event.viewTransition) return;
                void event.viewTransition.ready.then(() => {
                  const animations = document.getAnimations().filter((animation) =>
                    animation.effect instanceof KeyframeEffect && animation.effect.pseudoElement?.startsWith("::view-transition"));
                  const duration = Math.max(...animations.map((animation) => Number(animation.effect?.getComputedTiming().endTime ?? 0)));
                  for (const animation of animations) {
                    animation.pause();
                    animation.currentTime = duration / 2;
                  }
                  document.documentElement.dataset.captureMove = document.documentElement.dataset.vt;
                }, () => {});
              });
            });
            const moving = await moves.newPage();
            const captureMove = async (kind: string) => {
              await moving.waitForFunction((expected) => document.documentElement.dataset.captureMove === expected, kind);
              await moving.screenshot({ path: join(output, name + "-" + kind + "-" + width + ".png") });
              await moving.evaluate(() => {
                delete document.documentElement.dataset.captureMove;
                for (const animation of document.getAnimations()) {
                  if (animation.effect instanceof KeyframeEffect && animation.effect.pseudoElement?.startsWith("::view-transition")) animation.finish();
                }
              });
              await moving.waitForFunction(() => !document.documentElement.dataset.vt);
            };

            await moving.goto(url + "/");
            await assetsReady(moving);
            await moving.locator(".card").first().evaluate((card) => card.scrollIntoView({ block: "center" }));
            await moving.locator(".card").first().click();
            await moving.waitForURL(url + "/emotiona" + suffix);
            await captureMove("open");
            await moving.evaluate(() => { history.back(); });
            await moving.waitForURL(url + "/");
            await captureMove("close");
            await moving.goto(url + "/emotiona" + suffix);
            await assetsReady(moving);
            await moving.locator(".switch a").nth(1).click();
            await moving.waitForURL(url + "/scenaria" + suffix);
            await captureMove("next");
            await moving.locator(".switch a").first().click();
            await moving.waitForURL(url + "/emotiona" + suffix);
            await captureMove("prev");
            await moves.close();
          }
        }
      }

      if (failed) {
        console.error("The build does not match the mockup.");
        process.exitCode = 1;
      }
    } finally {
      await browser.close();
    }
  } finally {
    await built.stop();
  }
} finally {
  await mockup.stop();
}
