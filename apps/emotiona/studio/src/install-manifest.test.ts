import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("links all Studio pages to the shared manifest, favicon and touch icon", () => {
  for (const page of [
    "index.html",
    "sign-in.html",
    "connect.html",
    "verify.html",
  ]) {
    const html = readFileSync(page, "utf8");
    const document = new DOMParser().parseFromString(html, "text/html");
    expect(
      document.querySelector('link[rel="icon"]')?.getAttribute("href"),
    ).toBe("/src/emotiona.svg");
    expect(
      document
        .querySelector('link[rel="apple-touch-icon"]')
        ?.getAttribute("href"),
    ).toBe("/emotiona-touch-192.png");
    expect(
      document.querySelector('link[rel="manifest"]')?.getAttribute("href"),
    ).toBe("/manifest.webmanifest");
  }
});

it("provides one installable Studio manifest and its PNGs", () => {
  const manifest = JSON.parse(
    readFileSync("public/manifest.webmanifest", "utf8"),
  ) as {
    id: string;
    name: string;
    short_name: string;
    start_url: string;
    scope: string;
    display: string;
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; type: string; purpose?: string }[];
  };
  expect(manifest).toMatchObject({
    id: "/",
    name: "Emotiona Studio",
    short_name: "Emotiona",
    start_url: "/",
    scope: "/",
    display: "standalone",
    theme_color: "#0b0f16",
    background_color: "#0b0f16",
  });
  expect(manifest.icons).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        src: "/emotiona-192.png",
        sizes: "192x192",
        type: "image/png",
      }),
      expect.objectContaining({
        src: "/emotiona-512.png",
        sizes: "512x512",
        type: "image/png",
      }),
      expect.objectContaining({
        src: "/emotiona-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      }),
    ]),
  );
  for (const [file, size] of [
    ["emotiona-192.png", 192],
    ["emotiona-512.png", 512],
    ["emotiona-maskable-512.png", 512],
    ["emotiona-touch-192.png", 192],
  ] as const) {
    const png = readFileSync(`public/${file}`);
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    expect(png.readUInt32BE(16)).toBe(size);
    expect(png.readUInt32BE(20)).toBe(size);
  }
});
