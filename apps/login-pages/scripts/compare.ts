import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";
import { products } from "../products.ts";
import { servePreview } from "./preview.ts";

const approved = process.argv[2];
if (!approved)
  throw new Error(
    "Pass the directory containing the approved sign-in HTML files.",
  );
const hashes = {
  animatica: "0fc67a97259d61a34a8428a4b73c918bb757a78bc3919cdf70040dee0e682156",
  mechanaria:
    "fe769e436a38dac98aacb052419d37ef4bbe4ea2c8237e0a48c6af9d27aa20ed",
};
const files = products.map((product) =>
  resolve(approved, `${product}-sign-in.html`),
);
for (const [index, product] of products.entries()) {
  const file = files[index]!;
  if (
    createHash("sha256")
      .update(await readFile(file))
      .digest("hex") !== hashes[product]
  ) {
    throw new Error(`Checksum mismatch for ${file}`);
  }
}

const output = resolve(import.meta.dirname, "../.preview/compare");
await mkdir(output, { recursive: true });
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const expected = await context.newPage();
  const actual = await context.newPage();
  const canvasPage = await context.newPage();
  for (const [index, product] of products.entries()) {
    const server = servePreview(product, 0);
    try {
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected a TCP server.");
      const url = new URL(pathToFileURL(files[index]!).href);
      url.searchParams.set("bare", "1");
      for (const width of [1440, 390, 320]) {
        for (const page of [expected, actual])
          await page.setViewportSize({ width, height: 900 });
        await actual.goto(`http://127.0.0.1:${address.port}/`);
        const tabs = actual.getByRole("tab");
        const count = await tabs.count();
        for (let slide = 1; slide <= count; slide++) {
          url.hash = `slide-${slide}`;
          await expected.goto(url.href);
          await expected.locator("#car-tab-" + (slide - 1)).waitFor();
          await tabs.nth(slide - 1).dispatchEvent("click");
          for (const page of [expected, actual]) {
            await page.evaluate(async () => {
              await document.fonts.ready;
              await Promise.all(
                [...document.images].map((image) => image.decode()),
              );
            });
          }
          const options = { fullPage: true, animations: "disabled" } as const;
          const images = await Promise.all([
            expected.screenshot(options),
            actual.screenshot(options),
          ]);
          const result = await canvasPage.evaluate(
            async (images) => {
              const decoded = await Promise.all(
                images.map(async (image) => {
                  const element = new Image();
                  element.src = "data:image/png;base64," + image;
                  await element.decode();
                  return element;
                }),
              );
              const [a, b] = [decoded[0]!, decoded[1]!];
              const width = Math.max(a.width, b.width);
              const height = Math.max(a.height, b.height);
              const canvas = document.createElement("canvas");
              canvas.width = width * 3;
              canvas.height = height;
              const context = canvas.getContext("2d", {
                willReadFrequently: true,
              })!;
              context.drawImage(a, 0, 0);
              context.drawImage(b, width, 0);
              const first = context.getImageData(0, 0, width, height).data;
              const second = context.getImageData(width, 0, width, height).data;
              const diff = context.createImageData(width, height);
              let pixels = 0;
              for (let i = 0; i < first.length; i += 4) {
                const same = [0, 1, 2, 3].every(
                  (channel) => first[i + channel] === second[i + channel],
                );
                if (!same) pixels++;
                for (const channel of [0, 1, 2])
                  diff.data[i + channel] = same
                    ? 210 + first[i + channel]! * 0.17
                    : channel === 0
                      ? 255
                      : 0;
                diff.data[i + 3] = 255;
              }
              context.putImageData(diff, 2 * width, 0);
              return {
                pixels,
                percent: (100 * pixels) / (width * height),
                png: canvas.toDataURL().split(",")[1]!,
              };
            },
            images.map((image) => image.toString("base64")),
          );
          const name = `${product}-${width}-slide-${slide}`;
          console.log(
            `${name}: ${result.pixels} pixels (${result.percent.toFixed(4)}%)`,
          );
          await writeFile(
            resolve(output, name + ".png"),
            Buffer.from(result.png, "base64"),
          );
        }
      }
    } finally {
      server.close();
    }
  }
} finally {
  await browser.close();
}
