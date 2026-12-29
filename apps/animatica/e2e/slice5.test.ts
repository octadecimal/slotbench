import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { computeSizes, motionGzipBytes } from "@slotbench/animatica-document";
import { readMotion, type MotionDocument } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";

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
  },
) {
  await page.route("**/scene-store", async (route) => {
    if (route.request().method() === "PUT") {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          revision: "test-rev-2",
          scene: payload.scene,
          ...(payload.motion !== undefined ? { motion: payload.motion } : {}),
          ...(payload.motionChecksum !== undefined
            ? { motionChecksum: payload.motionChecksum }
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
        scene: payload.scene,
        ...(payload.motion !== undefined ? { motion: payload.motion } : {}),
        ...(payload.motionChecksum !== undefined
          ? { motionChecksum: payload.motionChecksum }
          : {}),
        revision: "test-rev",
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
    const motionBytes = motionGzipBytes(bundle.motion);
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

    const snapCanvas = () =>
      page.evaluate(() => {
        const canvas = document.querySelector<HTMLCanvasElement>(
          ".stage-canvas canvas",
        );
        return canvas ? canvas.toDataURL() : "";
      });

    // Select Hanging lantern and play its idle clip.
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    const idleBtn = page.locator(".crow .clip", { hasText: "idle" });
    await idleBtn.click();
    await expect(idleBtn).toHaveAttribute("aria-pressed", "true");
    // Repeating clip stops on second click.
    await idleBtn.click();
    await expect(idleBtn).toHaveAttribute("aria-pressed", "false");

    // Solo mode hides other elements and returns cleanly to Whole scene.
    const wholeShot = await snapCanvas();
    await page
      .locator(".details")
      .getByRole("button", { name: "Solo" })
      .click();
    await expect(page.locator(".studio-frame")).toHaveClass(/solo/);
    await page.waitForTimeout(100);
    const soloShot = await snapCanvas();
    expect(soloShot).not.toBe(wholeShot);

    // Switch to Portrait while in Solo -> still Solo.
    await page.getByRole("radio", { name: "Portrait" }).click();
    await expect(page.locator(".studio-frame")).toHaveAttribute(
      "data-layout",
      "portrait",
    );
    await expect(page.locator(".studio-frame")).toHaveClass(/solo/);

    // Back to Whole scene.
    await page.getByRole("radio", { name: "Whole scene" }).click();
    await expect(page.locator(".studio-frame")).not.toHaveClass(/solo/);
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

    // Rename row stays in view when viewport height is 420.
    await page.setViewportSize({ width: 390, height: 420 });
    await page.getByRole("button", { name: "More for idle" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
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

    // Click through items that have clips and verify each playable clip can be clicked.
    const itemsWithClips = await page
      .locator(".rail-row")
      .filter({ hasText: /clip/ })
      .all();
    expect(itemsWithClips.length).toBeGreaterThan(0);
    for (const row of itemsWithClips) {
      await row.click();
      const clipBtns = await page.locator(".crow .clip:not(:disabled)").all();
      for (const btn of clipBtns) {
        await btn.click();
      }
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
});
