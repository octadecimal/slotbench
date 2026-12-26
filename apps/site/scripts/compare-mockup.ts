// Compares the production build with the approved mockup, pixel by pixel.
// Local check only: `nx run site:compare`. Images go to .preview/landing/build/.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { createBuilder, preview } from "vite";

const WIDTHS = [1280, 768, 390];
const LIMIT_PERCENT = 0.5;
const root = path.join(import.meta.dirname, "..");
const output = path.join(root, ".preview/landing/build");
const mockup = pathToFileURL(path.join(root, "docs/design/landing-mockup.html")).href;

mkdirSync(output, { recursive: true });
await (await createBuilder({ root, logLevel: "error" })).buildApp();
const server = await preview({ root, logLevel: "error", preview: { port: 4391, strictPort: true } });
const browser = await chromium.launch();
let failed = false;

try {
  const context = await browser.newContext({ reducedMotion: "reduce" });

  const capture = async (url: string, width: number, name: string) => {
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url, { waitUntil: "networkidle" });
    const details = await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((image) => image.decode()));
      // The headline's text, split where the browser wraps it.
      const lines: string[] = [];
      let top = Number.NaN;
      const walker = document.createTreeWalker(document.querySelector("h1")!, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        for (let i = 0; i < node.textContent!.length; i += 1) {
          const range = document.createRange();
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const rect = range.getClientRects()[0];
          if (rect && rect.top !== top) {
            lines.push("");
            top = rect.top;
          }
          lines[lines.length - 1] = lines.at(-1)! + node.textContent![i];
        }
      }
      return {
        height: document.documentElement.scrollHeight,
        fonts: [...document.fonts].filter((font) => font.status === "loaded").length,
        headline: lines.map((line) => line.trim()).join(" / "),
      };
    });
    const file = path.join(output, `${name}-${width}.png`);
    await page.screenshot({ path: file, fullPage: true });
    await page.close();
    return { ...details, image: readFileSync(file).toString("base64") };
  };

  for (const width of WIDTHS) {
    const expected = await capture(mockup, width, "mockup");
    const actual = await capture("http://localhost:4391/", width, "built");

    const page = await context.newPage();
    const result = await page.evaluate(
      async (images) => {
        const [a, b] = await Promise.all(
          images.map(async (data) => {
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
        for (let i = 0; i < first.length; i += 4) {
          const same = [0, 1, 2, 3].every((c) => first[i + c] === second[i + c]);
          if (!same) differing += 1;
          // Matching pixels are a faint copy of the page; differing ones are red.
          for (const c of [0, 1, 2]) diff.data[i + c] = same ? 200 + first[i + c]! * 0.2 : c === 0 ? 255 : 0;
          diff.data[i + 3] = 255;
        }
        context.putImageData(diff, 0, 0);
        return {
          percent: (100 * differing) / (width * height),
          differing,
          image: canvas.toDataURL("image/png").split(",")[1]!,
        };
      },
      [expected.image, actual.image],
    );
    await page.close();
    writeFileSync(path.join(output, `diff-${width}.png`), Buffer.from(result.image, "base64"));

    const matches =
      result.percent < LIMIT_PERCENT &&
      expected.height === actual.height &&
      expected.headline === actual.headline;
    failed ||= !matches;
    console.log(
      [
        `${width}px: ${result.percent.toFixed(4)}% differ (${result.differing} pixels)`,
        `  height: mockup ${expected.height}, built ${actual.height}`,
        `  fonts loaded: mockup ${expected.fonts}, built ${actual.fonts}`,
        `  headline: mockup "${expected.headline}"`,
        `            built  "${actual.headline}"`,
      ].join("\n"),
    );
  }
} finally {
  await browser.close();
  await server.close();
}

if (failed) {
  console.error("The build does not match the mockup.");
  process.exitCode = 1;
}
