import { expect, test, type Page } from "@playwright/test";
import { motionChecksum, type MotionDocument } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import sharp from "sharp";

async function makePng(
  width: number,
  height: number,
  rect?: {
    x: number;
    y: number;
    w: number;
    h: number;
    r: number;
    g: number;
    b: number;
    a: number;
  },
): Promise<Buffer> {
  const data = Buffer.alloc(width * height * 4, 0);
  if (rect) {
    for (let y = rect.y; y < rect.y + rect.h; y += 1) {
      for (let x = rect.x; x < rect.x + rect.w; x += 1) {
        const i = (y * width + x) * 4;
        data[i] = rect.r;
        data[i + 1] = rect.g;
        data[i + 2] = rect.b;
        data[i + 3] = rect.a;
      }
    }
  }
  return sharp(data, { raw: { width, height, channels: 4 } })
    .png()
    .toBuffer();
}

async function mountScene(
  page: Page,
  scene: BuiltScene,
  motion: MotionDocument,
  motionSha: string,
  pictures: Map<string, Buffer>,
) {
  const pictureFiles: Record<string, { file: string; bytes: number }> = {};
  for (const [id, buf] of pictures) {
    pictureFiles[id] = { file: `${id}.png`, bytes: buf.byteLength };
  }
  await page.route("**/scene-store", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        scene,
        motion,
        motionChecksum: motionSha,
        revision: "glow-rev",
        pictureFiles,
        title: "Glow Check",
      }),
    });
  });
  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = pictures.get(id);
    if (!bytes) {
      await route.fulfill({ status: 404, body: "Not found" });
      return;
    }
    await route.fulfill({ status: 200, contentType: "image/png", body: bytes });
  });
}

async function readPixels(page: Page, width: number, height: number) {
  await page.addStyleTag({
    content: `
      .studio-frame { display: block !important; }
      .top-bar, .scene-rail, .scene-toolbar, .moments-bar, .details, .stage-hits { display: none !important; }
      .stage { position: fixed !important; inset: 0 !important; padding: 0 !important; background: transparent !important; }
      .stage-wrap { inset: 0 !important; place-items: start !important; }
      .stage-box { width: ${width.toString()}px !important; height: ${height.toString()}px !important; }
      .stage-canvas { border-radius: 0 !important; box-shadow: none !important; }
    `,
  });
  await page.waitForTimeout(150);
  const dataUrl = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      ".stage-canvas canvas",
    );
    return canvas ? canvas.toDataURL("image/png") : "";
  });
  expect(dataUrl.startsWith("data:image/png;base64,")).toBe(true);
  const buf = Buffer.from(
    dataUrl.slice("data:image/png;base64,".length),
    "base64",
  );
  const { data, info } = await sharp(buf)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return (x: number, y: number): [number, number, number] => {
    const px = Math.round((x * info.width) / width);
    const py = Math.round((y * info.height) / height);
    const i = (py * info.width + px) * 4;
    return [data[i] ?? 0, data[i + 1] ?? 0, data[i + 2] ?? 0];
  };
}

const place = (x: number, y: number) => ({
  position: { x, y },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
});

const variant = (id: string, width: number, height: number, more = {}) => ({
  id,
  assetId: id,
  sourceId: `${id}-src`,
  crop: {
    source: { width, height },
    region: { x: 0, y: 0, width, height },
    output: { width, height },
  },
  pivot: { x: width / 2, y: height / 2 },
  ...more,
});

test("A.2 & A.6: Animatica glows around a prop's artwork (not its shadow) and keeps reel glow behind all neighboring symbols", async ({
  page,
}) => {
  const W = 400;
  const H = 240;
  const motion: MotionDocument = {
    schemaVersion: 1,
    rigs: [],
    clips: [
      {
        kind: "effect",
        id: "lantern-glow",
        name: "lantern-glow",
        length: 1000,
        place: { kind: "element", id: "lantern" },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.9, radius: 20 },
      },
      {
        kind: "effect",
        id: "reel-glow",
        name: "reel-glow",
        length: 1000,
        place: { kind: "reel", column: 1, row: 0 },
        recipe: { kind: "glow", color: 0xffb52e, opacity: 0.9, radius: 40 },
      },
      {
        kind: "sequence",
        id: "idle-seq",
        name: "idle",
        length: 1000,
        blocks: [
          { id: "b1", clipId: "lantern-glow", start: 0, length: 1000 },
          { id: "b2", clipId: "reel-glow", start: 0, length: 1000 },
        ],
        markers: [],
      },
    ],
  };
  const sha = await motionChecksum(motion);

  // Prop `lantern` sits at (200, 180) with size 160x60:
  // - Its shadow picture has opaque pixels ONLY on the LEFT (x = 10..40 -> scene x = 130..160).
  // - Its artwork picture has opaque pixels ONLY on the RIGHT (x = 120..150 -> scene x = 240..270).
  const scene = BuiltScene.parse({
    projectId: "glow-check",
    sceneId: "glow-check",
    state: "built",
    schemaVersion: 1,
    revisionId: "1",
    hierarchy: {
      roots: ["lantern", "reels", "bg"],
      elements: [
        {
          id: "lantern",
          name: "Lantern",
          kind: "prop",
          assetId: "lantern-v",
          variantId: "lantern-v",
          children: ["lantern-art", "lantern-glow", "lantern-shadow"],
        },
        { id: "lantern-art", name: "artwork", kind: "artwork" },
        { id: "lantern-glow", name: "glow", kind: "glow", tint: "#ffffff" },
        {
          id: "lantern-shadow",
          name: "shadow",
          kind: "shadow",
          tint: "#000000",
        },
        { id: "reels", name: "Reels", kind: "reels" },
        {
          id: "bg",
          name: "BG",
          kind: "background",
          assetId: "bg-v",
          variantId: "bg-v",
        },
      ],
    },
    layouts: {
      landscape: {
        size: { width: W, height: H },
        safeArea: { x: 0, y: 0, width: W, height: H },
        placements: {
          lantern: place(200, 185),
          "lantern-art": place(0, 0),
          "lantern-glow": place(0, 0),
          "lantern-shadow": place(0, 0),
          reels: place(0, 0),
          bg: place(0, 0),
        },
      },
    },
    grid: {
      opening: { x: 50, y: 20, width: 300, height: 100 },
      columns: 3,
      rows: 1,
      symbols: ["sym", "sym", "sym"],
      symbolScale: 0.8,
    },
    symbols: [
      {
        id: "sym",
        name: "Sym",
        assetId: "sym-v",
        variantId: "sym-v",
      },
    ],
    variants: [
      variant("bg-v", W, H, { pivot: { x: 0, y: 0 } }),
      variant("sym-v", 100, 100),
      variant("lantern-v", 160, 60, {
        effects: { shadow: "lantern-shadow-v", glow: "lantern-glow-v" },
      }),
    ],
    animation: { motion: sha, pictures: [], fitted: [] },
  });

  const pictures = new Map<string, Buffer>([
    [
      "bg-v",
      await makePng(W, H, {
        x: 0,
        y: 0,
        w: W,
        h: H,
        r: 16,
        g: 32,
        b: 64,
        a: 255,
      }),
    ],
    [
      "sym-v",
      await makePng(100, 100, {
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        r: 255,
        g: 32,
        b: 32,
        a: 255,
      }),
    ],
    [
      "lantern-v",
      await makePng(160, 60, {
        x: 120,
        y: 15,
        w: 30,
        h: 30,
        r: 200,
        g: 20,
        b: 20,
        a: 255,
      }),
    ],
    [
      "lantern-shadow-v",
      await makePng(160, 60, {
        x: 10,
        y: 15,
        w: 30,
        h: 30,
        r: 255,
        g: 255,
        b: 255,
        a: 255,
      }),
    ],
    ["lantern-glow-v", await makePng(160, 60)],
  ]);

  await mountScene(page, scene, motion, sha, pictures);
  await page.setViewportSize({ width: 800, height: 600 });
  await page.goto("/");
  await page.waitForSelector(".stage-canvas canvas");
  await page.waitForTimeout(200);

  const px = await readPixels(page, W, H);
  // Outside artwork right edge (200 - 80 + 150 = 270 -> sample at x=276, y=185) MUST glow!
  // Outside shadow left edge (200 - 80 + 10 = 130 -> sample at x=124, y=185) MUST NOT glow!
  const aroundArtwork = px(276, 185);
  const aroundShadow = px(124, 185);
  expect(aroundArtwork[0]).toBeGreaterThan(50);
  expect(aroundShadow).toEqual([16, 32, 64]);

  // Col 0 is [60..140], Col 1 is [160..240], gap is [140..160].
  const gapPx = px(152, 70);
  const leftNeighborPx = px(138, 70);
  expect(gapPx[0]).toBeGreaterThan(50);
  expect(leftNeighborPx).toEqual([255, 32, 32]);
});
