import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { computeSizes } from "@slotbench/animatica-document";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

declare global {
  interface Window {
    __setMockVVHeight?: (h: number) => void;
  }
}

const sampleRoot = resolve(import.meta.dirname, "../sample");
const pocketRoot = resolve(
  import.meta.dirname,
  "../../../libs/mechanaria/games/pocket-lines",
);
const clientSizePath = resolve(
  import.meta.dirname,
  "../../mechanaria/client/client-size.json",
);

const manifestSchema = z.object({
  images: z.record(
    z.string(),
    z.object({ levels: z.tuple([z.object({ file: z.string() })]) }),
  ),
});

const clientSizeSchema = z.object({
  base: z.object({ gzip: z.number().int().nonnegative() }),
  motionPlayer: z.object({ gzip: z.number().int().nonnegative() }),
});

interface Bundle {
  readonly scene: BuiltScene;
  readonly motion: MotionDocument;
  readonly motionChecksum: string;
  readonly pictureFiles: Record<string, { file: string; bytes: number }>;
  readonly pictureBytes: Map<string, Buffer>;
}

function loadBundle(root: string): Bundle {
  const scene = BuiltScene.parse(
    JSON.parse(readFileSync(resolve(root, "scene/scene.json"), "utf8")),
  );
  const sha = scene.animation?.motion ?? "";
  const motion = readMotion(
    JSON.parse(
      readFileSync(
        resolve(root, `scene/motion-${sha.slice(0, 8)}.json`),
        "utf8",
      ),
    ),
  );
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
  return { scene, motion, motionChecksum: sha, pictureFiles, pictureBytes };
}

function readRealClientSize() {
  const parsed = clientSizeSchema.parse(
    JSON.parse(readFileSync(clientSizePath, "utf8")),
  );
  return {
    baseBytes: parsed.base.gzip,
    motionPlayerBytes: parsed.motionPlayer.gzip,
  };
}

async function mountMockStore(
  page: Page,
  payload: {
    readonly scene: BuiltScene;
    readonly motion?: MotionDocument | undefined;
    readonly motionChecksum?: string | undefined;
    readonly pictureFiles: Record<string, { file: string; bytes: number }>;
    readonly pictureBytes: Map<string, Buffer>;
    readonly clientSize?:
      | { readonly baseBytes: number; readonly motionPlayerBytes: number }
      | undefined;
    readonly title: string;
    readonly onPut?: (body: {
      readonly revision: string;
      readonly motion?: MotionDocument;
      readonly pictures?: readonly string[];
      readonly fitted?: readonly unknown[];
    }) =>
      | {
          readonly ok: false;
          readonly why: "refused" | "changed-on-disk";
          readonly message: string;
        }
      | undefined;
  },
) {
  let savedScene: BuiltScene = structuredClone(payload.scene);
  let savedMotion: MotionDocument | undefined =
    payload.motion !== undefined ? structuredClone(payload.motion) : undefined;
  let savedChecksum = payload.motionChecksum;
  let revNum = 1;
  const putBodySchema = z.object({
    revision: z.string(),
    motion: MotionDocument.optional(),
    pictures: z.array(z.string()).optional(),
  });

  await page.route("**/scene-store", async (route) => {
    if (route.request().method() === "PUT") {
      const parsedPut = putBodySchema.parse(route.request().postDataJSON());
      const reqBody = {
        revision: parsedPut.revision,
        ...(parsedPut.motion !== undefined ? { motion: parsedPut.motion } : {}),
        ...(parsedPut.pictures !== undefined
          ? { pictures: parsedPut.pictures }
          : {}),
      };
      const override = payload.onPut?.(reqBody);
      if (override) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(override),
        });
        return;
      }
      revNum += 1;
      savedMotion = reqBody.motion;
      if (savedMotion) {
        savedChecksum = revNum.toString(16).padStart(64, "a");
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
          revision: `test-rev-${revNum.toString()}`,
          scene: savedScene,
          ...(savedMotion !== undefined ? { motion: savedMotion } : {}),
          ...(savedChecksum !== undefined
            ? { motionChecksum: savedChecksum }
            : {}),
          pictureFiles: payload.pictureFiles,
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
        revision: `test-rev-${revNum.toString()}`,
        pictureFiles: payload.pictureFiles,
        ...(payload.clientSize !== undefined
          ? { clientSize: payload.clientSize }
          : {}),
        title: payload.title,
      }),
    });
  });

  await page.route("**/scene-store/pictures/*", async (route) => {
    const id = route.request().url().split("/").at(-1) ?? "";
    const bytes = payload.pictureBytes.get(id);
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

function formatKb(bytes: number): string {
  const k = bytes / 1000;
  if (k < 0.05) {
    return "under 0.1 KB";
  }
  return `${k < 10 ? k.toFixed(1) : Math.round(k).toString()} KB`;
}

function formatMb(bytes: number): string {
  return (bytes / 1_000_000).toFixed(2);
}

test.describe("Slice 5: one element and what everything costs", () => {
  test("Download meter matches real files on disk, tracks last-clip player toggle, and handles missing picture / missing clientSize", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".meter")).toBeVisible();

    // Compute real bytes from disk + compressed motion + client-size.json.
    const artworkIds = new Set<string>();
    for (const v of bundle.scene.variants) {
      artworkIds.add(v.id);
      if (v.maskId) artworkIds.add(v.maskId);
      if (v.effects) {
        artworkIds.add(v.effects.shadow);
        artworkIds.add(v.effects.glow);
      }
    }
    if (bundle.scene.grid.maskId) artworkIds.add(bundle.scene.grid.maskId);

    const seenArtworkFiles = new Set<string>();
    let artworkBytes = 0;
    for (const id of artworkIds) {
      const pf = bundle.pictureFiles[id];
      if (pf && !seenArtworkFiles.has(pf.file)) {
        seenArtworkFiles.add(pf.file);
        artworkBytes += pf.bytes;
      }
    }
    const animOnlyFiles = new Set<string>();
    let animPicBytes = 0;
    for (const id of bundle.scene.animation?.pictures ?? []) {
      const pf = bundle.pictureFiles[id];
      if (pf && !seenArtworkFiles.has(pf.file) && !animOnlyFiles.has(pf.file)) {
        animOnlyFiles.add(pf.file);
        animPicBytes += pf.bytes;
      }
    }
    const independentGzip = (m: MotionDocument | undefined) =>
      m ? gzipSync(JSON.stringify(m), { level: 9 }).byteLength : 0;
    const motionBytes = independentGzip(bundle.motion);
    const expectedAnimation = motionBytes + animPicBytes;
    const expectedClientWithPlayer =
      clientSize.baseBytes + clientSize.motionPlayerBytes;
    const expectedTotal =
      artworkBytes + expectedClientWithPlayer + expectedAnimation;

    await expect(page.locator(".meter")).toContainText(
      `${formatMb(expectedTotal)} of 4.00 MB`,
    );
    await expect(page.locator(".details")).toContainText(
      `Game code and player${formatKb(expectedClientWithPlayer)}`,
    );

    // Add a second frames clip sharing coin-spin's sheet -> shared sheet not double-counted,
    // neither clip row charges the sheet; removing one gives the sheet back to the other;
    // removing both drops the sheet from Animation; Undo of each reverses it.
    const coinClip = bundle.motion.clips.find(
      (c) => c.kind === "frames" && c.id === "coin-spin",
    );
    expect(coinClip).toBeDefined();
    if (coinClip?.kind === "frames") {
      const sheetSize = bundle.pictureFiles[coinClip.sheet]?.bytes ?? 0;
      expect(sheetSize).toBeGreaterThan(1000);
      await page.locator(".rail-row", { hasText: "The scene" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin spin" }),
      ).toContainText(formatKb(sheetSize));

      const sharedClip = {
        ...coinClip,
        id: "coin-spin-2",
        name: "coin spin 2",
      };
      await page.evaluate((clip) => {
        window.__animatica?.runCommand({ kind: "add-clip", clip });
      }, sharedClip);

      // Shared -> coin spin row no longer includes the sheet's bytes, shared note appears.
      await expect(
        page.locator(".crow .clip", { hasText: "coin spin 2" }),
      ).toBeVisible();
      await expect(
        page.locator(".crow .clip", { hasText: /^coin spin\b/ }).first(),
      ).not.toContainText(formatKb(sheetSize));
      await expect(page.locator(".details")).toContainText(
        "Some pictures are shared with other clips",
      );

      // Remove coin-spin-2 -> coin-spin is sole owner again and shows sheetSize.
      await page.getByRole("button", { name: "More for coin spin 2" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin spin" }),
      ).toContainText(formatKb(sheetSize));

      // Remove coin-spin (also in big win) -> Animation drops by sheetSize + coin-spin's gzip motion delta.
      await page.getByRole("button", { name: "More for coin spin" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await page.getByRole("button", { name: "Remove from both" }).click();
      await page.locator(".meter").click();
      const motionWithoutCoin: MotionDocument = {
        ...bundle.motion,
        clips: bundle.motion.clips
          .filter((c) => c.id !== "coin-spin")
          .map((c) =>
            c.kind === "sequence"
              ? {
                  ...c,
                  blocks: c.blocks.filter((b) => b.clipId !== "coin-spin"),
                }
              : c,
          ),
      };
      const expectedAnimWithoutCoin =
        independentGzip(motionWithoutCoin) + (animPicBytes - sheetSize);
      await expect(page.locator(".details")).toContainText(
        `Animation${formatKb(expectedAnimWithoutCoin)}`,
      );

      // Undo removing coin-spin -> sheet comes back in Animation.
      await page.getByRole("button", { name: "Undo" }).first().click();
      await expect(page.locator(".details")).toContainText(
        `Animation${formatKb(expectedAnimation)}`,
      );

      // Undo removing coin-spin-2 -> shared again.
      await page.getByRole("button", { name: "Undo" }).first().click();
      await page.locator(".rail-row", { hasText: "The scene" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin spin 2" }),
      ).toBeVisible();
      await expect(page.locator(".details")).toContainText(
        "Some pictures are shared with other clips",
      );
      // Clean up added clip before removing all clips.
      await page.getByRole("button", { name: "Undo" }).first().click();
    }

    // Click meter when an item is selected -> clears selection & shows breakdown.
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    await expect(page.locator(".details h2")).toHaveText("Hanging lantern");
    await page.locator(".meter").click();
    await expect(page.locator(".details h2")).toHaveText("Starlight Meadow");

    // Remove all clips via __animatica.runCommand -> Game code and player drops motionPlayer.
    const clipIds = bundle.motion.clips.map((c) => c.id);
    await page.evaluate((ids) => {
      for (const id of ids) {
        window.__animatica?.runCommand({ kind: "remove-clip", clipId: id });
      }
    }, clipIds);
    await expect(page.locator(".details")).toContainText(
      `Game code and player${formatKb(clientSize.baseBytes)}`,
    );

    // Undo last removal -> motionPlayer comes back.
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(page.locator(".details")).toContainText(
      `Game code and player${formatKb(expectedClientWithPlayer)}`,
    );

    // Missing clientSize -> "not known yet" and "at least".
    await mountMockStore(page, {
      ...bundle,
      clientSize: undefined,
      title: "Starlight Meadow",
    });
    await page.reload();
    await expect(page.locator(".meter")).toContainText("at least");
    await expect(page.locator(".details")).toContainText("not known yet");

    // Missing picture -> clip, element, and total say "not known" / "at least".
    const missingId = bundle.scene.animation?.pictures[0];
    if (missingId) {
      const brokenFiles = Object.fromEntries(
        Object.entries(bundle.pictureFiles).filter(([k]) => k !== missingId),
      );
      await mountMockStore(page, {
        ...bundle,
        pictureFiles: brokenFiles,
        clientSize,
        title: "Starlight Meadow",
      });
      await page.reload();
      await expect(page.locator(".meter")).toContainText("at least");
      await page.locator(".rail-row", { hasText: "The scene" }).click();
      await expect(page.locator(".details")).toContainText("not known");
    }
  });

  test("Menu, rename, sequence-aware remove, and Undo work with keyboard alone", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // Select Hanging lantern (has "idle" clip).
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    await expect(page.locator(".details h2")).toHaveText("Hanging lantern");

    // Open menu via keyboard on "⋯" button.
    const moreBtn = page.getByRole("button", { name: "More for idle" });
    await moreBtn.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();

    // Navigate menu with ArrowDown / Home / End / Escape -> returns focus to "⋯".
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Remove" })).toBeFocused();
    await page.keyboard.press("Home");
    await expect(page.getByRole("menuitem", { name: "Rename" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(moreBtn).toBeFocused();

    // Re-open menu and activate Rename.
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    const input = page.getByLabel("Name of this clip");
    await expect(input).toBeFocused();

    // Empty name -> refused in place.
    await input.fill("   ");
    await page.keyboard.press("Enter");
    await expect(page.locator(".ren small.bad")).toHaveText(
      "A clip needs a name.",
    );
    await expect(input).toBeVisible();

    // Escape puts old name back.
    await page.keyboard.press("Escape");
    await expect(input).toBeHidden();
    await expect(page.locator(".crow .clip b")).toHaveText("idle");

    // Rename to trimmed valid name.
    await moreBtn.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await input.fill("  gentle-sway  ");
    await page.keyboard.press("Enter");
    await expect(page.locator(".crow .clip b")).toHaveText("gentle-sway");

    // Remove clip used by a sequence on The scene -> asks confirmation.
    const seqClip = bundle.motion.clips.find((c) => c.kind === "sequence");
    if (seqClip?.kind === "sequence" && seqClip.blocks[0]) {
      const usedClipId = seqClip.blocks[0].clipId;
      const usedClip = bundle.motion.clips.find((c) => c.id === usedClipId);
      if (usedClip) {
        const ownerName =
          usedClip.kind === "movement"
            ? (bundle.scene.hierarchy.elements.find(
                (e) => e.id === usedClip.target.id,
              )?.name ??
              bundle.scene.symbols?.find((s) => s.id === usedClip.target.id)
                ?.name ??
              "The scene")
            : "The scene";
        await page.locator(".rail-row", { hasText: ownerName }).click();
        await page
          .getByRole("button", { name: `More for ${usedClip.name}` })
          .click();
        await page.getByRole("menuitem", { name: "Remove" }).click();
        const dialog = page.getByRole("alertdialog");
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(`Remove “${usedClip.name}”?`);
        await dialog.getByRole("button", { name: "Remove from both" }).click();
        await expect(dialog).toBeHidden();
        // Toast appears with Undo button.
        const toast = page.locator("[data-toast]");
        await expect(toast).toContainText(`Removed ${usedClip.name}`);
        await toast.getByRole("button", { name: "Undo" }).click();
        await expect(
          page.locator(".crow .clip b", { hasText: usedClip.name }),
        ).toBeVisible();
      }
    }
  });

  test("Plays one clip on canvas, stops repeating clip on second click, and isolates element in Solo in both layouts", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();

    const inspectCanvas = () =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        if (!canvas || canvas.width === 0 || canvas.height === 0) {
          return {
            dataUrl: "",
            cornerAlphas: [0, 0, 0, 0],
            opaqueFraction: 0,
            centerHasPixels: false,
          };
        }
        const tmp = document.createElement("canvas");
        tmp.width = canvas.width;
        tmp.height = canvas.height;
        const ctx = tmp.getContext("2d");
        if (!ctx) {
          return {
            dataUrl: canvas.toDataURL(),
            cornerAlphas: [0, 0, 0, 0],
            opaqueFraction: 0,
            centerHasPixels: false,
          };
        }
        ctx.drawImage(canvas, 0, 0);
        const w = tmp.width;
        const h = tmp.height;
        const data = ctx.getImageData(0, 0, w, h).data;
        const alphaAt = (x: number, y: number) =>
          data[(y * w + x) * 4 + 3] ?? 0;
        const m = Math.min(8, Math.floor(Math.min(w, h) / 4));
        const cornerAlphas = [
          alphaAt(m, m),
          alphaAt(w - 1 - m, m),
          alphaAt(m, h - 1 - m),
          alphaAt(w - 1 - m, h - 1 - m),
        ];
        let opaque = 0;
        let sampled = 0;
        const step = Math.max(1, Math.floor(Math.min(w, h) / 64));
        for (let y = 0; y < h; y += step) {
          for (let x = 0; x < w; x += step) {
            sampled += 1;
            if (alphaAt(x, y) > 10) opaque += 1;
          }
        }
        let centerHasPixels = false;
        const cx0 = Math.floor(w * 0.35);
        const cx1 = Math.floor(w * 0.65);
        const cy0 = Math.floor(h * 0.25);
        const cy1 = Math.floor(h * 0.75);
        for (let y = cy0; y < cy1 && !centerHasPixels; y += step) {
          for (let x = cx0; x < cx1; x += step) {
            if (alphaAt(x, y) > 10) {
              centerHasPixels = true;
              break;
            }
          }
        }
        return {
          dataUrl: canvas.toDataURL(),
          cornerAlphas,
          opaqueFraction: sampled > 0 ? opaque / sampled : 0,
          centerHasPixels,
        };
      });

    // Select Hanging lantern and play its idle clip.
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    const idleBtn = page.locator(".crow .clip", { hasText: "idle" });
    await idleBtn.click();
    await expect(idleBtn).toHaveAttribute("aria-pressed", "true");
    // Repeating clip stops on second click.
    await idleBtn.click();
    await expect(idleBtn).toHaveAttribute("aria-pressed", "false");

    // Hold clock still at 500ms so Solo comparison cannot pass by background animation alone.
    const playBtn = page.getByRole("button", {
      name: /^(Play|Pause) everything$/,
    });
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.seek(500));
    const wholeShot = await inspectCanvas();
    expect(wholeShot.cornerAlphas.every((a) => a > 200)).toBe(true);
    expect(wholeShot.opaqueFraction).toBeGreaterThan(0.9);

    // Solo mode hides other elements (transparent corners, isolated lantern in center).
    await page
      .locator(".details")
      .getByRole("button", { name: "Solo" })
      .click();
    await expect(page.locator(".studio-frame")).toHaveClass(/solo/);
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__animatica?.seek(500));
    const soloShot = await inspectCanvas();
    expect(soloShot.dataUrl).not.toBe(wholeShot.dataUrl);
    expect(soloShot.cornerAlphas.every((a) => a === 0)).toBe(true);
    expect(soloShot.opaqueFraction).toBeLessThan(0.6);
    expect(soloShot.centerHasPixels).toBe(true);

    // Switch to Portrait while in Solo -> still Solo (transparent corners, lantern drawn).
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect(page.locator(".studio-frame")).toHaveAttribute(
      "data-layout",
      "portrait",
    );
    await expect(page.locator(".studio-frame")).toHaveClass(/solo/);
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__animatica?.seek(500));
    const soloPortraitShot = await inspectCanvas();
    expect(soloPortraitShot.cornerAlphas.every((a) => a === 0)).toBe(true);
    expect(soloPortraitShot.opaqueFraction).toBeLessThan(0.6);
    expect(soloPortraitShot.centerHasPixels).toBe(true);

    await page.getByRole("radio", { name: "Whole scene" }).click();
    await expect(page.locator(".studio-frame")).not.toHaveClass(/solo/);
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__animatica?.seek(500));
    const wholePortraitShot = await inspectCanvas();
    expect(wholePortraitShot.cornerAlphas.every((a) => a > 200)).toBe(true);
    expect(soloPortraitShot.dataUrl).not.toBe(wholePortraitShot.dataUrl);

    // Back to Landscape Whole scene at 500ms -> identical to initial wholeShot.
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__animatica?.seek(500));
    const backShot = await inspectCanvas();
    expect(backShot.dataUrl).toBe(wholeShot.dataUrl);
  });

  test("Phone bar fits at 390 and 360 wide, portrait height changes on selection, and rename stays in view with 420px viewport", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    for (const width of [390, 360]) {
      await mountMockStore(page, {
        ...bundle,
        clientSize,
        title: "Starlight Meadow",
      });
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");

      const overflowInfo = await page.evaluate(() => {
        const sw = document.documentElement.scrollWidth;
        const iw = window.innerWidth;
        const culprits: string[] = [];
        for (const el of document.querySelectorAll("*")) {
          const r = el.getBoundingClientRect();
          if (r.right > iw + 0.5) {
            culprits.push(
              `${el.tagName.toLowerCase()}.${el.className}: right=${r.right.toFixed(1)} > ${iw.toFixed(0)}`,
            );
          }
        }
        return { sw, iw, culprits: culprits.slice(0, 5) };
      });
      expect(
        overflowInfo.culprits,
        `scrollWidth=${overflowInfo.sw.toFixed(0)}`,
      ).toEqual([]);

      // Portrait stage height is 58dvh when unselected, 40dvh when selected.
      const hUnselected = await page
        .locator(".stage")
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(hUnselected).toBeCloseTo(844 * 0.58, -1);

      await page.getByRole("button", { name: "Elements" }).click();
      await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
      const hSelected = await page
        .locator(".stage")
        .evaluate((el) => el.getBoundingClientRect().height);
      expect(hSelected).toBeCloseTo(844 * 0.4, -1);
    }

    // Rename row stays in view when ONLY visualViewport shrinks to 420 while page stays 844 high.
    await page.addInitScript(() => {
      const listeners = new Map<
        string,
        Set<EventListenerOrEventListenerObject>
      >();
      const mockVv = {
        height: window.innerHeight,
        width: window.innerWidth,
        offsetTop: 0,
        offsetLeft: 0,
        pageTop: 0,
        pageLeft: 0,
        scale: 1,
        addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(
          type: string,
          fn: EventListenerOrEventListenerObject,
        ) {
          listeners.get(type)?.delete(fn);
        },
      };
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        get: () => mockVv,
      });
      window.__setMockVVHeight = (h: number) => {
        mockVv.height = h;
        const ev = new Event("resize");
        for (const fn of listeners.get("resize") ?? []) {
          if (typeof fn === "function") fn(ev);
          else fn.handleEvent(ev);
        }
      };
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.getByRole("button", { name: "Elements" }).click();
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.evaluate(() => {
      window.__setMockVVHeight?.(420);
    });
    await page.waitForTimeout(100);
    const renBox = await page.locator(".ren").boundingBox();
    expect(renBox).not.toBeNull();
    if (renBox) {
      expect(renBox.y).toBeGreaterThanOrEqual(0);
      expect(renBox.y + renBox.height).toBeLessThanOrEqual(420);
    }
  });

  test("Pocket Lines clips play on click", async ({ page }) => {
    const bundle = loadBundle(pocketRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Pocket Lines",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".stage-canvas canvas")).toBeVisible();
    await expect(page.locator(".rail-row").first()).toBeVisible();

    const snapCanvas = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        return c ? c.toDataURL() : "";
      });
    const playBtn = page.getByRole("button", {
      name: /^(Play|Pause) everything$/,
    });

    const layouts: readonly ("Landscape" | "Portrait")[] =
      bundle.scene.layouts.portrait !== undefined
        ? ["Landscape", "Portrait"]
        : ["Landscape"];

    for (const layoutLabel of layouts) {
      if (layouts.length > 1) {
        await page.getByRole("radio", { name: layoutLabel }).click();
        await page.waitForTimeout(100);
      }
      if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
        await playBtn.click();
      }
      await page.evaluate(() => window.__animatica?.seek(0));
      const restImg = await snapCanvas();

      // Wait for rows before counting and assert each playable clip actually changes canvas pixels.
      const itemsWithClips = await page
        .locator(".rail-row")
        .filter({ hasText: /clip/ })
        .all();
      expect(itemsWithClips.length).toBeGreaterThan(0);

      let playedCount = 0;
      for (const row of itemsWithClips) {
        await row.click();
        const clipBtns = await page.locator(".crow .clip:not(:disabled)").all();
        for (const btn of clipBtns) {
          await page.evaluate(() => window.__animatica?.seek(0));
          await btn.click();
          await expect(btn).toHaveAttribute("aria-pressed", "true");
          // Pause immediately inside the page so short 300ms clips never finish before seeking.
          await page.evaluate(() => {
            const pauseBtn = document.querySelector<HTMLButtonElement>(
              'button[aria-label="Pause everything"]',
            );
            if (pauseBtn && !pauseBtn.disabled) {
              pauseBtn.click();
            }
            window.__animatica?.seek(120);
          });
          const duringImg = await snapCanvas();
          expect(duringImg).not.toBe(restImg);
          playedCount += 1;
        }
      }
      expect(playedCount).toBeGreaterThan(0);
    }
  });

  test("Over budget shows warning, exact budget does not, and element without clips shows empty message", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    // Calculate current total and bump one artwork picture so total == 4,000,000 (exact budget).
    const firstVarId = bundle.scene.variants[0]?.id;
    expect(firstVarId).toBeDefined();
    if (!firstVarId) return;

    const exactFiles = { ...bundle.pictureFiles };
    const beforeSizes = computeSizes(bundle.scene, bundle.motion, exactFiles, {
      clientSize,
    });
    expect(typeof beforeSizes.totalBytes).toBe("number");
    const deltaToExact = 4_000_000 - Number(beforeSizes.totalBytes);
    exactFiles[firstVarId] = {
      file: exactFiles[firstVarId]?.file ?? "images/bg.png",
      bytes: (exactFiles[firstVarId]?.bytes ?? 0) + deltaToExact,
    };

    await mountMockStore(page, {
      ...bundle,
      pictureFiles: exactFiles,
      clientSize,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // Exact budget: NOT over.
    await expect(page.locator(".meter")).not.toHaveClass(/over/);
    await expect(page.locator(".details")).not.toContainText("over the budget");

    // +1 byte over budget -> over warning appears in meter and panel.
    const overFiles = {
      ...exactFiles,
      [firstVarId]: {
        ...exactFiles[firstVarId],
        bytes: exactFiles[firstVarId].bytes + 10_000,
      },
    };
    await mountMockStore(page, {
      ...bundle,
      pictureFiles: overFiles,
      clientSize,
      title: "Starlight Meadow",
    });
    await page.reload();
    await expect(page.locator(".meter")).toHaveClass(/over/);
    await expect(page.locator(".details")).toContainText("over the budget");

    // Element without clips
    await page.locator(".rail-row", { hasText: "still" }).first().click();
    await expect(page.locator(".details")).toContainText(
      "Nothing here is animated yet.",
    );
  });

  test("Group 2: Undo toast survives auto-save, failed save shows Not saved + Try again + alert, multi-sequence prompt names each sequence and uses Remove from all, rename exposes aria-invalid/describedby", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    // Add a second sequence referencing crown-win twice so crown-win is used once in big win and twice in small win.
    const motionWithTwoSeqs: MotionDocument = {
      ...bundle.motion,
      clips: [
        ...bundle.motion.clips,
        {
          kind: "sequence",
          id: "small-win",
          name: "small win",
          length: 2000,
          blocks: [
            { id: "sw-1", clipId: "crown-win", start: 0, length: 600 },
            { id: "sw-2", clipId: "crown-win", start: 800, length: 600 },
          ],
          markers: [],
        },
      ],
    };

    let putCount = 0;
    let failMode: "none" | "refused" | "changed-on-disk" = "none";
    let lastSavedMotion: MotionDocument | undefined;
    await mountMockStore(page, {
      ...bundle,
      motion: motionWithTwoSeqs,
      clientSize,
      title: "Starlight Meadow",
      onPut(body) {
        putCount += 1;
        if (failMode === "refused") {
          return {
            ok: false,
            why: "refused",
            message: "Delivery picture is missing on disk.",
          };
        }
        if (failMode === "changed-on-disk") {
          return {
            ok: false,
            why: "changed-on-disk",
            message: "The scene folder changed outside Animatica.",
          };
        }
        lastSavedMotion = body.motion;
        return undefined;
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // 1. Multi-sequence remove prompt names each sequence with its count and says "Remove from all".
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg).toContainText(
      "The sequence big win plays it once and small win plays it twice. Removing the clip takes it out of there too. The rest of the sequences stays as it is.",
    );
    await expect(
      dlg.getByRole("button", { name: "Remove from all" }),
    ).toBeVisible();

    // Confirm remove -> auto-save runs (> 400ms) -> Undo toast MUST survive auto-save!
    const putsBeforeRemove = putCount;
    await dlg.getByRole("button", { name: "Remove from all" }).click();
    await expect.poll(() => putCount).toBeGreaterThan(putsBeforeRemove);
    await page.waitForTimeout(350);
    await expect(
      page.getByRole("button", { name: "Undo" }).last(),
    ).toBeVisible();
    await expect(page.locator(".ui-toast-host")).toContainText("Removed");

    // Click toast Undo -> brings clip back into BOTH sequences in one step.
    await page
      .locator(".ui-toast-host")
      .getByRole("button", { name: "Undo" })
      .click();
    await expect(
      page.locator(".crow .clip .tx b", { hasText: "win" }),
    ).toBeVisible();

    // 2. Rename validation uses aria-invalid + aria-describedby.
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    const renInput = page.locator(".ren input");
    await renInput.fill("idle");
    await expect(renInput).toHaveAttribute("aria-invalid", "true");
    const descId = await renInput.getAttribute("aria-describedby");
    expect(descId).toBeTruthy();
    if (descId) {
      await expect(page.locator(`#${descId}`)).toContainText(
        "already has a clip named",
      );
    }
    await renInput.press("Escape");

    // 3. Failed save (refused): shows "Not saved" in warning color, alert sentence, Try again button;
    //    fails again on first Try again, succeeds on second Try again, persists rename on disk.
    failMode = "refused";
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.locator(".ren input").fill("sparkle-win");
    await page.locator(".ren input").press("Enter");

    const notSavedChip = page.locator(".top-bar .saved.not-saved");
    await expect(notSavedChip).toHaveText("Not saved");
    const alertRegion = page.locator('[role="alert"]');
    await expect(alertRegion).toContainText(
      "Delivery picture is missing on disk.",
    );
    await expect(
      page.locator(".crow .clip .tx b", { hasText: "sparkle-win" }),
    ).toBeVisible();

    // First Try again -> still fails.
    const tryAgainBtn = page.getByRole("button", { name: "Try again" });
    await expect(tryAgainBtn).toBeVisible();
    const putsBeforeRetry1 = putCount;
    await tryAgainBtn.click();
    await expect.poll(() => putCount).toBeGreaterThan(putsBeforeRetry1);
    await expect(notSavedChip).toBeVisible();
    await expect(alertRegion).toContainText(
      "Delivery picture is missing on disk.",
    );

    // Second Try again -> succeeds, returns to "Saved", change is persisted.
    failMode = "none";
    await tryAgainBtn.click();
    await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
    expect(lastSavedMotion?.clips.some((c) => c.name === "sparkle-win")).toBe(
      true,
    );

    // 4. Failed save (changed-on-disk): shows "Not saved" and document's conflict message.
    failMode = "changed-on-disk";
    await page.getByRole("button", { name: "More for sparkle-win" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.locator(".ren input").fill("win");
    await page.locator(".ren input").press("Enter");
    await expect(page.locator(".top-bar .saved.not-saved")).toHaveText(
      "Not saved",
    );
    await expect(alertRegion).toContainText(
      "The scene folder changed outside Animatica.",
    );
  });

  test("Group 3: layout turn keeps clicked clip start time, sequence with game-placed effect draws, Solo during loading holds, Solo of still element draws zero frames, Escape stops clip and paused clip is unpressed", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const pocket = loadBundle(pocketRoot);
    const clientSize = readRealClientSize();
    const sparkle = pocket.motion.clips.find((c) => c.id === "win-sparkle");
    expect(sparkle).toBeDefined();
    if (!sparkle) return;

    // Add a game-placed effect and a sequence whose sole block plays it.
    const motionWithGameSeq: MotionDocument = {
      ...bundle.motion,
      clips: [
        ...bundle.motion.clips,
        { ...sparkle, id: "game-burst", name: "game burst" },
        {
          kind: "sequence",
          id: "game-burst-seq",
          name: "game burst seq",
          length: 1000,
          blocks: [
            {
              id: "gb-1",
              clipId: "game-burst",
              start: 0,
              length: 1000,
            },
          ],
          markers: [],
        },
      ],
    };

    let releaseDelayedPic: () => void = () => {
      // initialized in Promise executor
    };
    const delayedPicGate = new Promise<void>((res) => {
      releaseDelayedPic = res;
    });
    let delayedOnce = false;

    await mountMockStore(page, {
      ...bundle,
      motion: motionWithGameSeq,
      clientSize,
      title: "Starlight Meadow",
    });

    // Intercept one picture request once to delay live-picture initialization.
    await page.route("**/scene-store/pictures/*", async (route) => {
      if (!delayedOnce) {
        delayedOnce = true;
        await delayedPicGate;
      }
      await route.fallback();
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // 1. Click Solo during loading -> must hold once canvas finishes loading!
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    await page
      .locator(".details")
      .getByRole("button", { name: "Solo" })
      .click();
    releaseDelayedPic();
    await page.waitForSelector(".stage canvas");
    await page.waitForTimeout(300);

    const snapCanvas = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(".stage canvas");
        return c ? c.toDataURL() : "";
      });

    // Pause and compare Solo-from-load with Whole scene at identical clock time.
    const playBtn = page.getByRole("button", {
      name: /^(Play|Pause) everything$/,
    });
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.seek(500));
    const soloFromLoadImg = await snapCanvas();
    await page.getByRole("radio", { name: "Whole scene" }).click();
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__animatica?.seek(500));
    const wholeSceneImg = await snapCanvas();
    expect(soloFromLoadImg).not.toBe(wholeSceneImg);

    // 2. Solo of a still element emits ZERO draws even when the scene was playing.
    if ((await playBtn.getAttribute("aria-label")) === "Play everything") {
      await playBtn.click();
    }
    await page.locator(".rail-row", { hasText: "Stone signpost" }).click();
    await page
      .locator(".details")
      .getByRole("button", { name: "Solo" })
      .click();
    await page.waitForTimeout(150);
    const drawsBefore = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.drawCount ?? -1,
    );
    await page.waitForTimeout(350);
    const drawsAfter = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.drawCount ?? -1,
    );
    expect(drawsAfter - drawsBefore).toBe(0);
    await page.getByRole("radio", { name: "Whole scene" }).click();
    await page.waitForTimeout(100);

    // 3. Layout turn keeps clicked clip start time: at 720ms into crown's win, Portrait & back matches; ends at 1000ms.
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.seek(2000));
    const winBtn = page.locator(".crow .clip", { hasText: "win" });
    await winBtn.click();
    await expect(winBtn).toHaveAttribute("aria-pressed", "true");
    // Pausing unpresses the row!
    await playBtn.click();
    await expect(winBtn).toHaveAttribute("aria-pressed", "false");

    await page.evaluate(() => window.__animatica?.seek(2720));
    const beforeTurnImg = await snapCanvas();
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.waitForTimeout(100);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__animatica?.seek(2720));
    const afterTurnImg = await snapCanvas();
    expect(afterTurnImg).toBe(beforeTurnImg);

    // Still active before 1000ms and lets go at 1000ms.
    await page.evaluate(() => window.__animatica?.seek(2300));
    await playBtn.click();
    await expect(winBtn).toHaveAttribute("aria-pressed", "true");
    await page.evaluate(() => window.__animatica?.seek(3005));
    await expect(winBtn).toHaveAttribute("aria-pressed", "false");

    // 4. Escape clears selection AND stops the active clip.
    await winBtn.click();
    await expect(winBtn).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await expect(page.locator(".details")).toContainText("Nothing is selected");
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    await expect(
      page.locator(".crow .clip", { hasText: "win" }),
    ).toHaveAttribute("aria-pressed", "false");

    // 5. Sequence with a game-placed effect draws visible pixels (not identical to rest).
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.seek(5000));
    const restBeforeSeq = await snapCanvas();
    const seqBtn = page.locator(".crow .clip", { hasText: "game burst seq" });
    await seqBtn.click();
    await playBtn.click();
    const seqStart = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.clockMs ?? 0,
    );
    await page.evaluate((t) => window.__animatica?.seek(t), seqStart + 300);
    const duringSeq = await snapCanvas();
    expect(duringSeq).not.toBe(restBeforeSeq);
  });

  test("Group 4a: toolbar never wraps or overlaps at 360/390/600/800/1024 with or without portrait", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    // Check toolbar layout at 360, 390, 600, 800, 1024 with and without portrait layout.
    for (const hasPortrait of [true, false]) {
      const customScene = structuredClone(bundle.scene);
      if (!hasPortrait) {
        delete customScene.layouts.portrait;
      }
      await mountMockStore(page, {
        ...bundle,
        scene: customScene,
        clientSize,
        title: "Starlight Meadow",
      });
      await page.setViewportSize({ width: 1024, height: 844 });
      await page.goto("/");
      await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();

      for (const width of [1024, 800, 600, 390, 360]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForTimeout(80);

        const barCheck = await page.evaluate(() => {
          const topRect = document
            .querySelector(".top-bar")
            ?.getBoundingClientRect();
          const bar = document.querySelector(".scene-toolbar");
          if (!bar || !topRect) return { ok: false, reason: "missing bar" };
          const btns = [...bar.querySelectorAll("button")].filter((b) => {
            const r = b.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          });
          const rects = btns.map((b) => ({
            text: b.textContent.trim(),
            rect: b.getBoundingClientRect(),
            scrollW: b.scrollWidth,
            clientW: b.clientWidth,
          }));
          for (const item of rects) {
            if (item.rect.height > 44) {
              return {
                ok: false,
                reason: `button "${item.text}" wrapped/too tall: ${item.rect.height.toString()}px`,
              };
            }
            if (item.scrollW > item.clientW + 1) {
              return {
                ok: false,
                reason: `button "${item.text}" clipped: scrollW=${item.scrollW.toString()} > clientW=${item.clientW.toString()}`,
              };
            }
            if (item.rect.top < topRect.bottom - 1) {
              return {
                ok: false,
                reason: `button "${item.text}" overlaps top-bar`,
              };
            }
          }
          for (let i = 0; i < rects.length; i++) {
            for (let j = i + 1; j < rects.length; j++) {
              const a = rects[i];
              const b = rects[j];
              if (
                a &&
                b &&
                a.rect.left < b.rect.right - 1 &&
                a.rect.right > b.rect.left + 1 &&
                a.rect.top < b.rect.bottom - 1 &&
                a.rect.bottom > b.rect.top + 1
              ) {
                return {
                  ok: false,
                  reason: `buttons "${a.text}" and "${b.text}" overlap`,
                };
              }
            }
          }
          return { ok: true, reason: "" };
        });
        expect(
          barCheck,
          `width=${width.toString()} portrait=${String(hasPortrait)}`,
        ).toEqual({ ok: true, reason: "" });
      }
    }
  });

  test("Group 4b: rename stays uncovered when visualViewport shrinks to 420 and at 720x450, and dialog/remove focus returns cleanly", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    // Virtual keyboard: visualViewport shrinks to 420 while page stays 844 (at 360 & 390), and 720x450 zoom.
    await page.addInitScript(() => {
      const listeners = new Map<
        string,
        Set<EventListenerOrEventListenerObject>
      >();
      const mockVv = {
        height: window.innerHeight,
        width: window.innerWidth,
        offsetTop: 0,
        offsetLeft: 0,
        pageTop: 0,
        pageLeft: 0,
        scale: 1,
        addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(
          type: string,
          fn: EventListenerOrEventListenerObject,
        ) {
          listeners.get(type)?.delete(fn);
        },
      };
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        get: () => mockVv,
      });
      window.__setMockVVHeight = (h: number) => {
        mockVv.height = h;
        const ev = new Event("resize");
        for (const fn of listeners.get("resize") ?? []) {
          if (typeof fn === "function") fn(ev);
          else fn.handleEvent(ev);
        }
      };
    });

    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    for (const vp of [
      { width: 390, height: 844, vvHeight: 420 },
      { width: 360, height: 844, vvHeight: 420 },
      { width: 720, height: 450, vvHeight: 450 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/");
      await page.getByRole("button", { name: "Elements" }).click();
      await page.locator(".rail-row", { hasText: "Golden crown" }).click();
      await page.getByRole("button", { name: "More for win" }).click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      if (vp.vvHeight < vp.height) {
        await page.evaluate((h) => {
          window.__setMockVVHeight?.(h);
        }, vp.vvHeight);
      }
      await page.waitForTimeout(150);

      const visCheck = await page.evaluate((limitH) => {
        const input = document.querySelector<HTMLInputElement>(".ren input");
        if (!input)
          return { visible: false, hitInput: false, top: -1, bottom: -1 };
        const r = input.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const hit = document.elementFromPoint(cx, cy);
        return {
          visible: r.top >= 0 && r.bottom <= limitH,
          hitInput: hit === input,
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
        };
      }, vp.vvHeight);
      expect(
        visCheck,
        `rename visible at ${vp.width.toString()}x${vp.height.toString()} vv=${vp.vvHeight.toString()}`,
      ).toMatchObject({ visible: true, hitInput: true });
    }

    // 3. Focus return on Keep, Escape, click outside, and after removal (next row -> panel heading).
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();

    const activeLabel = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        return {
          tag: el?.tagName ?? "",
          ariaLabel: el?.getAttribute("aria-label") ?? "",
          text: (el?.textContent ?? "").trim(),
        };
      });

    // Escape in confirm dialog closes ONLY dialog and returns focus to "More for win".
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(page.locator(".details h2")).toHaveText("Golden crown");
    expect((await activeLabel()).ariaLabel).toBe("More for win");

    // Keep returns focus to "More for win".
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Keep" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    expect((await activeLabel()).ariaLabel).toBe("More for win");

    // Click outside backdrop returns focus to "More for win".
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page.mouse.click(10, 10);
    await expect(page.getByRole("alertdialog")).toBeHidden();
    expect((await activeLabel()).ariaLabel).toBe("More for win");

    // Confirm remove -> focus moves to remaining clip's "More for idle".
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Remove from both" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    expect((await activeLabel()).ariaLabel).toBe("More for idle");

    // Remove last clip ("idle") -> focus moves to panel heading <h2>.
    await page.getByRole("button", { name: "More for idle" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    const afterLastFocus = await activeLabel();
    expect(afterLastFocus.tag).toBe("H2");
    expect(afterLastFocus.text).toBe("Golden crown");
  });

  test("Group 5: visual parity on phone dialog, 36px phone buttons, 10px/8px phone header & meter, muted meter text, Solo chip/pressed button, frames thumbnail, coin spin length, and repeating effect loops", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    // 1. Desktop checks: muted meter text, Solo chip + pressed panel Solo button, frames thumbnail + length + repeating effect loops.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".meter");
    const meterMutedColor = await page.evaluate(() => {
      const el = document.querySelector(".meter .meter-muted");
      return el ? getComputedStyle(el).color : null;
    });
    expect(meterMutedColor).toBe("rgb(173, 172, 165)");

    // Scene clips: coin spin shows sprite-sheet <img> and length; repeating fireflies effect says "loops".
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    const coinRow = page.locator(".crow .clip", { hasText: "coin spin" });
    await expect(coinRow.locator(".pic img")).toBeVisible();
    await expect(coinRow).toContainText("pictures · ");
    const idleFxRow = page.locator(".crow .clip", { hasText: "idle" });
    await expect(idleFxRow).toContainText("loops");

    // Solo chip "Solo · Hanging lantern" and pressed panel Solo button.
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    const panelSolo = page
      .locator(".details")
      .getByRole("button", { name: "Solo" });
    await panelSolo.click();
    await expect(page.locator(".solotag")).toContainText(
      "Solo · Hanging lantern",
    );
    await expect(panelSolo).toHaveAttribute("aria-pressed", "true");
    const soloShadow = await panelSolo.evaluate(
      (el) => getComputedStyle(el).boxShadow,
    );
    expect(soloShadow).not.toBe("none");

    // 2. Phone checks (390x844): header/meter padding & gap, 36px buttons, compact side-by-side confirm dialog with Keep first.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.waitForSelector(".meter");
    const headerMetrics = await page.evaluate(() => {
      const top = document.querySelector(".top-bar");
      const meter = document.querySelector(".meter");
      if (!top || !meter) return null;
      const ts = getComputedStyle(top);
      const ms = getComputedStyle(meter);
      return {
        topPadL: ts.paddingLeft,
        topPadR: ts.paddingRight,
        topGap: ts.gap,
        meterPadL: ms.paddingLeft,
        meterPadR: ms.paddingRight,
        meterGap: ms.gap,
      };
    });
    expect(headerMetrics).toEqual({
      topPadL: "10px",
      topPadR: "10px",
      topGap: "8px",
      meterPadL: "10px",
      meterPadR: "10px",
      meterGap: "8px",
    });

    await page.getByRole("button", { name: "Elements" }).click();
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    const btnHeights = await page.evaluate(() => {
      const back = document.querySelector(".panel-back");
      const more = document.querySelector(".crow .more");
      const soloBtn = document.querySelector(".panel-solo");
      return {
        back: back ? Math.round(back.getBoundingClientRect().height) : -1,
        more: more ? Math.round(more.getBoundingClientRect().height) : -1,
        solo: soloBtn ? Math.round(soloBtn.getBoundingClientRect().height) : -1,
      };
    });
    expect(btnHeights).toEqual({ back: 36, more: 36, solo: 36 });

    // Confirm dialog on phone: <= 215px tall, Keep & Remove side-by-side with Keep first.
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    const dlg = page.getByRole("alertdialog");
    await expect(dlg).toBeVisible();
    const dlgCheck = await page.evaluate(() => {
      const d = document.querySelector('[role="alertdialog"]');
      const keep = [...(d?.querySelectorAll("button") ?? [])].find(
        (b) => b.textContent.trim() === "Keep",
      );
      const rem = [...(d?.querySelectorAll("button") ?? [])].find((b) =>
        b.textContent.trim().startsWith("Remove"),
      );
      if (!d || !keep || !rem) return null;
      const dr = d.getBoundingClientRect();
      const kr = keep.getBoundingClientRect();
      const rr = rem.getBoundingClientRect();
      return {
        height: Math.round(dr.height),
        sameRow: Math.abs(kr.top - rr.top) < 4,
        keepFirst: kr.left < rr.left,
      };
    });
    expect(dlgCheck).not.toBeNull();
    expect(dlgCheck?.height).toBeLessThanOrEqual(215);
    expect(dlgCheck?.sameRow).toBe(true);
    expect(dlgCheck?.keepFirst).toBe(true);
  });
});
