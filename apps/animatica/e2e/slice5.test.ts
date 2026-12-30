import { once } from "node:events";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { expect, test, type Page } from "@playwright/test";
import { computeSizes } from "@slotbench/animatica-document";
import { MotionDocument, readMotion } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import { z } from "zod";
import { endpoint } from "../server/endpoint.ts";
import { openSceneFolder } from "../server/scene-folder.ts";

declare global {
  interface Window {
    __setMockVVHeight?: (h: number) => void;
    __alertMutations?: number;
    __clipPressedOnClick?: boolean;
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
  test("Download meter matches real files on disk and tracks add, share, remove, and Undo across save and reopen", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    let putCount = 0;
    let lastSaved: {
      motion?: MotionDocument;
      pictures?: readonly string[];
    } = {};
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
      onPut(body) {
        putCount += 1;
        lastSaved = {
          ...(body.motion !== undefined ? { motion: body.motion } : {}),
          ...(body.pictures !== undefined ? { pictures: body.pictures } : {}),
        };
        return undefined;
      },
    });
    const waitForSave = async (prevCount: number) => {
      await expect.poll(() => putCount).toBeGreaterThan(prevCount);
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
    };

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

    await expect(page.locator(".meter b")).toHaveText(formatMb(expectedTotal));
    await expect(page.locator(".meter .meter-muted").first()).toHaveText(
      "of 4.00 MB",
    );
    await expect(page.locator(".details")).toContainText(
      `Game code and player${formatKb(expectedClientWithPlayer)}`,
    );

    // Add a second frames clip sharing coin-spin's sheet -> save -> reopen -> verify disk & UI bytes.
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
      const putsBeforeAdd = putCount;
      await page.evaluate((clip) => {
        window.__animatica?.runCommand({ kind: "add-clip", clip });
      }, sharedClip);
      await waitForSave(putsBeforeAdd);
      expect(lastSaved.motion?.clips.some((c) => c.id === "coin-spin-2")).toBe(
        true,
      );

      // Reopen after adding shared clip -> shared note & non-double-counted bytes persist!
      await page.reload();
      await page.locator(".rail-row", { hasText: "The scene" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin spin 2" }),
      ).toBeVisible();
      await expect(
        page.locator(".crow .clip", { hasText: /^coin spin\b/ }).first(),
      ).not.toContainText(formatKb(sheetSize));
      await expect(page.locator(".details")).toContainText(
        "Some pictures are shared with other clips",
      );

      // Remove coin-spin-2 -> save -> reopen -> coin-spin is sole owner again and shows sheetSize.
      const putsBeforeRem2 = putCount;
      await page.getByRole("button", { name: "More for coin spin 2" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await waitForSave(putsBeforeRem2);
      expect(lastSaved.motion?.clips.some((c) => c.id === "coin-spin-2")).toBe(
        false,
      );
      await page.reload();
      await page.locator(".rail-row", { hasText: "The scene" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin spin" }),
      ).toContainText(formatKb(sheetSize));

      // Remove coin-spin (also in big win) -> save -> verify sheet dropped on disk & on reopen!
      const putsBeforeRem1 = putCount;
      await page.getByRole("button", { name: "More for coin spin" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await page.getByRole("button", { name: "Remove from both" }).click();
      await waitForSave(putsBeforeRem1);
      expect(lastSaved.motion?.clips.some((c) => c.id === "coin-spin")).toBe(
        false,
      );
      expect(lastSaved.pictures?.includes(coinClip.sheet)).toBe(false);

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
      await page.locator(".meter").click();
      await expect(page.locator(".details")).toContainText(
        `Animation${formatKb(expectedAnimWithoutCoin)}`,
      );

      // Undo removing coin-spin -> save -> reopen -> sheet & clip restored on disk and in UI!
      const putsBeforeUndo = putCount;
      await page.getByRole("button", { name: "Undo" }).first().click();
      await waitForSave(putsBeforeUndo);
      expect(lastSaved.motion?.clips.some((c) => c.id === "coin-spin")).toBe(
        true,
      );
      expect(lastSaved.pictures?.includes(coinClip.sheet)).toBe(true);
      await page.reload();
      await expect(page.locator(".details")).toContainText(
        `Animation${formatKb(expectedAnimation)}`,
      );
    }
  });

  test("Clicking meter clears selection, removing the last clip drops the animation player, and Undo restores it", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    const expectedClientWithPlayer =
      clientSize.baseBytes + clientSize.motionPlayerBytes;
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await expect(page.locator(".meter")).toBeVisible();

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
  });

  test("Missing clientSize shows not known yet and missing picture shows not known with at least", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    // Missing clientSize -> "not known yet" and "at least".
    await mountMockStore(page, {
      ...bundle,
      clientSize: undefined,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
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
        // It leaves by itself, but not while it has the focus.
        const toast = page.locator("[data-toast]");
        await toast.getByRole("button", { name: "Undo" }).focus();
        await expect(toast).toContainText(`Removed ${usedClip.name}`);
        await page.keyboard.press("Enter");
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

    // Select Hanging lantern and open its idle clip; prove playback started and stops on Back.
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    const idleBtn = page.locator(".crow .clip", { hasText: "idle" });
    await idleBtn.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => window.__animatica?.getMovementTimeMs() ?? null),
      )
      .not.toBeNull();
    // Leaving via Back stops the clip.
    await page.locator(".panel-back").click();
    await expect(page.locator(".mov-panel")).toBeHidden();
    await expect(idleBtn).toHaveAttribute("aria-pressed", "false");
    expect(
      await page.evaluate(
        () => window.__animatica?.getMovementTimeMs() ?? null,
      ),
    ).toBeNull();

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

  test("Phone bar fits at 390 and 360 wide and portrait height changes on selection", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.waitForSelector(".scene-toolbar .view-switch");

    for (const width of [390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      await page.waitForTimeout(50);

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

      await page.getByRole("button", { name: "Back", exact: true }).click();
    }
  });

  test("Phone rename stays in view when visualViewport shrinks to 420px", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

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
    await page.waitForSelector(".stage-canvas canvas");
    await page.getByRole("button", { name: "Elements" }).click();
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    // Let initial rename layout settle at full 844px height and reset scroll so row is genuinely below 420px.
    await page.waitForTimeout(100);
    await page.evaluate(() => {
      window.scrollTo(0, 0);
    });
    const beforeShrink = await page.locator(".ren").boundingBox();
    expect(beforeShrink).not.toBeNull();
    expect(
      (beforeShrink?.y ?? 0) + (beforeShrink?.height ?? 0),
    ).toBeGreaterThan(420);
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
          const isSequence =
            (await btn
              .locator(".clip-meta-text", { hasText: /^Sequence/ })
              .count()) > 0;
          await page.evaluate(() => window.__animatica?.seek(0));
          if (isSequence) {
            await btn.click();
            const backBtn = page.getByRole("button", {
              name: "Back",
              exact: true,
            });
            await expect(backBtn).toBeVisible();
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
            await backBtn.click();
            continue;
          }
          // Pause in the same browser turn as the click (right after React commits) so 300ms clips stay active even under 4x CPU throttling.
          await btn.evaluate((el) => {
            window.__clipPressedOnClick = false;
            window.addEventListener(
              "click",
              () => {
                window.__clipPressedOnClick =
                  el.getAttribute("aria-pressed") === "true" || !el.isConnected;
                const pauseBtn = document.querySelector<HTMLButtonElement>(
                  'button[aria-label="Pause everything"]',
                );
                if (pauseBtn && !pauseBtn.disabled) {
                  pauseBtn.click();
                }
              },
              { once: true },
            );
          });
          await btn.click();
          const pressedBeforePause = await page.evaluate(() => {
            window.__animatica?.seek(120);
            return window.__clipPressedOnClick ?? false;
          });
          expect(pressedBeforePause).toBe(true);
          const duringImg = await snapCanvas();
          expect(duringImg).not.toBe(restImg);
          playedCount += 1;
          if (
            await page
              .locator(".fx-panel")
              .isVisible()
              .catch(() => false)
          ) {
            await page.locator(".panel-back").click();
          }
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

  test("Group 2a: multi-sequence prompt names each sequence with Remove from all and Undo toast survives auto-save", async ({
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
    await mountMockStore(page, {
      ...bundle,
      motion: motionWithTwoSeqs,
      clientSize,
      title: "Starlight Meadow",
      onPut() {
        putCount += 1;
        return undefined;
      },
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");

    // Multi-sequence remove prompt names each sequence with its count and says "Remove from all".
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
    // The notice leaves by itself, but not while it has the focus.
    const undo = page
      .locator(".ui-toast-host")
      .getByRole("button", { name: "Undo" });
    await undo.focus();
    await expect.poll(() => putCount).toBeGreaterThan(putsBeforeRemove);
    await page.waitForTimeout(350);
    await expect(undo).toBeFocused();
    await expect(page.locator(".ui-toast-host")).toContainText("Removed");

    // The notice's Undo brings the clip back into BOTH sequences in one step.
    await page.keyboard.press("Enter");
    await expect(
      page.locator(".crow .clip .tx b", { hasText: "win" }),
    ).toBeVisible();
  });

  test("Group 2b: rename exposes aria-invalid/describedby and failed saves show Not saved, alert, and working Try again", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    let putCount = 0;
    let failMode: "none" | "refused" | "changed-on-disk" = "none";
    let lastSavedMotion: MotionDocument | undefined;
    await mountMockStore(page, {
      ...bundle,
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
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();

    // Rename validation uses aria-invalid + aria-describedby.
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

    // Failed save (refused): shows "Not saved" in warning color, alert sentence, Try again button;
    // fails again on first Try again, succeeds on second Try again, persists rename on disk.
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

    // Failed save (changed-on-disk): shows "Not saved" and document's conflict message.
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

  test("Point 3: real server writes and reads copied folder on disk across remove, reopen before Undo, and Undo", async ({
    browser,
  }) => {
    const tmpDir = mkdtempSync(join(tmpdir(), "animatica-real-disk-"));
    const copyDir = join(tmpDir, "starlight-meadow");
    cpSync(sampleRoot, copyDir, { recursive: true });

    const distDir = resolve(import.meta.dirname, "../dist");
    const mimeByExt: Readonly<Record<string, string>> = {
      ".html": "text/html; charset=utf-8",
      ".js": "text/javascript; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".svg": "image/svg+xml",
      ".png": "image/png",
      ".json": "application/json; charset=utf-8",
      ".woff2": "font/woff2",
    };

    const store = await openSceneFolder(tmpDir, copyDir, {
      clientSizeFile: clientSizePath,
    });
    const storeMiddleware = endpoint(store, (error) => {
      throw error;
    });
    const server = createServer((req, res) => {
      storeMiddleware(req, res, () => {
        const rawPath = (req.url ?? "/").split("?")[0] ?? "/";
        const rel =
          rawPath === "/" ? "index.html" : rawPath.replace(/^\/+/, "");
        const filePath = resolve(distDir, rel);
        if (!filePath.startsWith(distDir) || !existsSync(filePath)) {
          res.writeHead(404).end("Not found");
          return;
        }
        const contentType =
          mimeByExt[extname(filePath)] ?? "application/octet-stream";
        res.writeHead(200, { "content-type": contentType });
        res.end(readFileSync(filePath));
      });
    });

    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const baseUrl = `http://127.0.0.1:${port.toString()}`;

    const readDiskState = () => {
      const scene = BuiltScene.parse(
        JSON.parse(readFileSync(join(copyDir, "scene/scene.json"), "utf8")),
      );
      const sha = scene.animation?.motion;
      const motion = sha
        ? readMotion(
            JSON.parse(
              readFileSync(
                join(copyDir, `scene/motion-${sha.slice(0, 8)}.json`),
                "utf8",
              ),
            ),
          )
        : undefined;
      return { scene, motion };
    };

    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    try {
      const initialDisk = readDiskState();
      const coinClip = initialDisk.motion?.clips.find(
        (c) => c.kind === "frames" && c.id === "coin-spin",
      );
      expect(coinClip?.kind).toBe("frames");
      if (coinClip?.kind !== "frames") return;
      const coinSheetId = coinClip.sheet;
      expect(initialDisk.scene.animation?.pictures.includes(coinSheetId)).toBe(
        true,
      );

      await page.goto(baseUrl);
      await expect(page.locator(".meter")).toBeVisible();
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      // Remove coin spin through the UI -> wait for auto-save to hit disk.
      await page.locator(".rail-row", { hasText: "The scene" }).click();
      await page.getByRole("button", { name: "More for coin spin" }).click();
      await page.getByRole("menuitem", { name: "Remove" }).click();
      await page.getByRole("button", { name: "Remove from both" }).click();

      await expect
        .poll(() => {
          const d = readDiskState();
          return {
            hasClip: d.motion?.clips.some((c) => c.id === "coin-spin") ?? false,
            hasSheet:
              d.scene.animation?.pictures.includes(coinSheetId) ?? false,
          };
        })
        .toEqual({ hasClip: false, hasSheet: false });
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      // Open a fresh page BEFORE Undo to verify disk state and reduced meter persist on reopen.
      const diskBeforeUndo = readDiskState();
      const motionBeforeUndoBytes = diskBeforeUndo.motion
        ? gzipSync(JSON.stringify(diskBeforeUndo.motion), { level: 9 })
            .byteLength
        : 0;
      const reopenPage = await context.newPage();
      await reopenPage.goto(baseUrl);
      await expect(reopenPage.locator(".meter")).toBeVisible();
      await expect(reopenPage.locator(".details")).toContainText(
        `Animation${formatKb(motionBeforeUndoBytes)}`,
      );
      await reopenPage.locator(".rail-row", { hasText: "The scene" }).click();
      await expect(
        reopenPage.locator(".crow .clip", { hasText: "coin spin" }),
      ).toHaveCount(0);
      await reopenPage.close();

      // Now Undo on page 1 -> wait for auto-save -> verify disk restored clip & picture list!
      await page.getByRole("button", { name: "Undo" }).first().click();
      await expect
        .poll(() => {
          const d = readDiskState();
          return {
            hasClip: d.motion?.clips.some((c) => c.id === "coin-spin") ?? false,
            hasSheet:
              d.scene.animation?.pictures.includes(coinSheetId) ?? false,
          };
        })
        .toEqual({ hasClip: true, hasSheet: true });
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      // Reopen after Undo -> coin spin and sheet bytes are back in UI.
      await page.reload();
      await page.locator(".rail-row", { hasText: "The scene" }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "coin spin" }),
      ).toBeVisible();
    } finally {
      await context.close();
      server.close();
      rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("Point 3: continuous Undo history brings coin spin 2 and the shared-picture note back on the second Undo", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    const coinClip = bundle.motion.clips.find(
      (c) => c.kind === "frames" && c.id === "coin-spin",
    );
    expect(coinClip?.kind).toBe("frames");
    if (coinClip?.kind !== "frames") return;
    const sheetSize = bundle.pictureFiles[coinClip.sheet]?.bytes ?? 0;
    expect(sheetSize).toBeGreaterThan(1000);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await expect(
      page.locator(".crow .clip", { hasText: "coin spin" }),
    ).toContainText(formatKb(sheetSize));

    // Step 1: add coin spin 2 sharing coin-spin's sheet.
    const sharedClip = {
      ...coinClip,
      id: "coin-spin-2",
      name: "coin spin 2",
    };
    await page.evaluate((clip) => {
      window.__animatica?.runCommand({ kind: "add-clip", clip });
    }, sharedClip);
    await expect(
      page.locator(".crow .clip", { hasText: "coin spin 2" }),
    ).toBeVisible();
    await expect(page.locator(".details")).toContainText(
      "Some pictures are shared with other clips",
    );
    await expect(
      page.locator(".crow .clip", { hasText: /^coin spin\b/ }).first(),
    ).not.toContainText(formatKb(sheetSize));

    // Step 2: remove coin spin 2 -> coin spin is sole owner again, shared note disappears.
    await page.getByRole("button", { name: "More for coin spin 2" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(
      page.locator(".crow .clip", { hasText: "coin spin 2" }),
    ).toHaveCount(0);
    await expect(page.locator(".details")).not.toContainText(
      "Some pictures are shared with other clips",
    );
    await expect(
      page.locator(".crow .clip", { hasText: "coin spin" }),
    ).toContainText(formatKb(sheetSize));

    // Step 3: remove coin spin (from both) -> neither coin clip remains.
    await page.getByRole("button", { name: "More for coin spin" }).click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Remove from both" }).click();
    await expect(
      page.locator(".crow .clip", { hasText: "coin spin" }),
    ).toHaveCount(0);

    // Undo 1: restores coin spin as sole owner (full sheet size, no shared note).
    const undoBtn = page.getByRole("button", { name: "Undo" }).first();
    await undoBtn.click();
    await expect(
      page.locator(".crow .clip", { hasText: "coin spin" }),
    ).toContainText(formatKb(sheetSize));
    await expect(page.locator(".details")).not.toContainText(
      "Some pictures are shared with other clips",
    );

    // Undo 2: restores coin spin 2 AND the shared-picture note (no reload in between).
    await undoBtn.click();
    await expect(
      page.locator(".crow .clip", { hasText: "coin spin 2" }),
    ).toBeVisible();
    await expect(page.locator(".details")).toContainText(
      "Some pictures are shared with other clips",
    );
    await expect(
      page.locator(".crow .clip", { hasText: /^coin spin\b/ }).first(),
    ).not.toContainText(formatKb(sheetSize));
  });

  test("Group 3a: Solo and non-idle clip chosen during loading hold once stage loads and differ from idle pose at same held time; Solo of a still element draws zero frames", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    let releaseDelayedPic: () => void = () => {
      // initialized in Promise executor
    };
    const delayedPicGate = new Promise<void>((res) => {
      releaseDelayedPic = res;
    });
    let delayedOnce = false;

    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    // Intercept one picture request once to hold live-picture loading.
    await page.route("**/scene-store/pictures/*", async (route) => {
      if (!delayedOnce) {
        delayedOnce = true;
        await delayedPicGate;
      }
      await route.fallback();
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    // Prove loading is still in progress when we click Solo AND a non-idle clip ("win" on Golden crown).
    await expect(page.locator(".stage canvas")).toHaveCount(0);

    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    await page
      .locator(".details")
      .getByRole("button", { name: "Solo" })
      .click();
    const crownWinBtn = page.locator(".crow .clip", { hasText: "win" });
    await crownWinBtn.click();
    await expect(page.locator(".stage canvas")).toHaveCount(0);

    releaseDelayedPic();
    await page.waitForSelector(".stage canvas");

    // Pause immediately at held time 300ms while win is active, and verify Solo corners + canvas pose.
    const winSnap = await page.evaluate(() => {
      const pauseBtn = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Pause everything"]',
      );
      if (pauseBtn && !pauseBtn.disabled) pauseBtn.click();
      window.__animatica?.seek(300);
      const c = document.querySelector<HTMLCanvasElement>(".stage canvas");
      if (!c || c.width === 0 || c.height === 0) return null;
      const tmp = document.createElement("canvas");
      tmp.width = c.width;
      tmp.height = c.height;
      const ctx = tmp.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(c, 0, 0);
      const { width: w, height: h } = tmp;
      const d = ctx.getImageData(0, 0, w, h).data;
      const alphaAt = (x: number, y: number) => d[(y * w + x) * 4 + 3] ?? 0;
      const m = Math.min(8, Math.floor(Math.min(w, h) / 4));
      return {
        dataUrl: c.toDataURL(),
        cornersTransparent: [
          alphaAt(m, m),
          alphaAt(w - 1 - m, m),
          alphaAt(m, h - 1 - m),
          alphaAt(w - 1 - m, h - 1 - m),
        ].every((a) => a === 0),
      };
    });
    expect(winSnap?.cornersTransparent).toBe(true);

    // Stop win via Escape, re-enter Solo on Golden crown at the EXACT same held time 300ms (idle only), and compare pixels!
    await page.keyboard.press("Escape");
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    await page
      .locator(".details")
      .getByRole("button", { name: "Solo" })
      .click();
    const idleAt300 = await page.evaluate(() => {
      const pauseBtn = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Pause everything"]',
      );
      if (pauseBtn && !pauseBtn.disabled) pauseBtn.click();
      window.__animatica?.seek(300);
      const c = document.querySelector<HTMLCanvasElement>(".stage canvas");
      return c ? c.toDataURL() : "";
    });
    expect(winSnap?.dataUrl).toBeTruthy();
    expect(winSnap?.dataUrl).not.toBe(idleAt300);

    // Solo of a still element emits ZERO draws even when the scene is playing.
    const playBtn = page.getByRole("button", {
      name: /^(Play|Pause) everything$/,
    });
    if ((await playBtn.getAttribute("aria-label")) === "Play everything") {
      await playBtn.click();
    }
    await page.locator(".rail-row", { hasText: "Stone signpost" }).click();
    const stillSoloBtn = page
      .locator(".details")
      .getByRole("button", { name: "Solo" });
    if ((await stillSoloBtn.getAttribute("aria-pressed")) !== "true") {
      await stillSoloBtn.click();
    }
    await expect(page.locator(".studio-frame")).toHaveClass(/solo/);
    await page.waitForTimeout(150);
    const drawsBefore = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.drawCount ?? -1,
    );
    await page.waitForTimeout(350);
    const drawsAfter = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.drawCount ?? -1,
    );
    expect(drawsAfter - drawsBefore).toBe(0);
  });

  test("Group 3b: layout turn keeps clicked clip start time, paused clip is unpressed, Escape stops clip on canvas, and game-placed sequence draws at held time", async ({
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

    await mountMockStore(page, {
      ...bundle,
      motion: motionWithGameSeq,
      clientSize,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage canvas");

    const snapCanvas = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(".stage canvas");
        return c ? c.toDataURL() : "";
      });
    const playBtn = page.getByRole("button", {
      name: /^(Play|Pause) everything$/,
    });

    // 1. Layout turn keeps clicked clip start time: at 720ms into crown's win, Portrait & back matches; ends at 1000ms.
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.seek(2300));
    const idleAt2300 = await snapCanvas();

    await page.evaluate(() => window.__animatica?.seek(2000));
    const winBtn = page.locator(".crow .clip", { hasText: "win" });
    await winBtn.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }

    await page.evaluate(() => window.__animatica?.seek(2720));
    const beforeTurnImg = await snapCanvas();
    await page.getByRole("radio", { name: "Portrait" }).click();
    await page.waitForTimeout(100);
    await page.getByRole("radio", { name: "Landscape" }).click();
    await page.waitForTimeout(100);
    await page.evaluate(() => window.__animatica?.seek(2720));
    const afterTurnImg = await snapCanvas();
    expect(afterTurnImg).toBe(beforeTurnImg);

    // Still active at 300ms (2300ms) and naturally returns to idle at 1005ms (3005ms) before closing.
    await page.evaluate(() => window.__animatica?.seek(2300));
    expect(await snapCanvas()).not.toBe(idleAt2300);
    expect(
      await page.evaluate(() => window.__animatica?.getMovementTimeMs()),
    ).toBeCloseTo(300, 0);
    await page.evaluate(() => window.__animatica?.seek(3005));
    const at3005WhileOpen = await snapCanvas();
    await page.locator(".panel-back").click();
    await expect(winBtn).toHaveAttribute("aria-pressed", "false");
    await page.evaluate(() => window.__animatica?.seek(3005));
    const idleAt3005 = await snapCanvas();
    expect(at3005WhileOpen).toBe(idleAt3005);

    // 2. Escape clears selection AND stops the active clip on the canvas (not just React state!).
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.seek(2000));
    await winBtn.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    if ((await playBtn.getAttribute("aria-label")) === "Pause everything") {
      await playBtn.click();
    }
    await page.evaluate(() => window.__animatica?.seek(2300));
    // Prove win is genuinely playing on canvas before pressing Escape.
    const winAt2300 = await snapCanvas();
    expect(winAt2300).not.toBe(idleAt2300);

    await page.keyboard.press("Escape");
    await expect(page.locator(".mov-panel")).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(page.locator(".details")).toContainText("Nothing is selected");
    await page.evaluate(() => window.__animatica?.seek(2300));
    const afterEscAt2300 = await snapCanvas();
    expect(afterEscAt2300).toBe(idleAt2300);
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    await expect(
      page.locator(".crow .clip", { hasText: "win" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  test("Group 3c: sequence with a game-placed effect draws visible pixels at a held time (without idle confounders)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const pocket = loadBundle(pocketRoot);
    const clientSize = readRealClientSize();
    const sparkle = pocket.motion.clips.find((c) => c.id === "win-sparkle");
    expect(sparkle).toBeDefined();
    if (!sparkle) return;

    // Only the game-placed effect and the sequence playing it (no idle clips that could alter pixels when paused).
    const motionOnlyGameSeq: MotionDocument = {
      ...bundle.motion,
      clips: [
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

    await mountMockStore(page, {
      ...bundle,
      motion: motionOnlyGameSeq,
      clientSize,
      title: "Starlight Meadow",
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage canvas");

    const snapCanvas = () =>
      page.evaluate(() => {
        const c = document.querySelector<HTMLCanvasElement>(".stage canvas");
        return c ? c.toDataURL() : "";
      });

    await page.locator(".rail-row", { hasText: "The scene" }).click();
    await page.evaluate(() => window.__animatica?.seek(300));
    const restAt300 = await snapCanvas();

    await page.evaluate(() => window.__animatica?.seek(0));
    const seqBtn = page.locator(".crow .clip", { hasText: "game burst seq" });
    await seqBtn.click();
    await page.evaluate(() => {
      const p = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Pause everything"]',
      );
      if (p && !p.disabled) p.click();
      window.__animatica?.seek(300);
    });
    const seqAt300 = await snapCanvas();
    expect(seqAt300).not.toBe(restAt300);
  });

  test("Point 1a: Starlight Meadow details panel never overflows across 1440..360 with long names, big sheets, missing pictures, and phone dialog", async ({
    page,
  }) => {
    const sample = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    const longName =
      "SpinVictoryCelebrationWhenThePrizeCounterStopsAtTheJackpot";

    const coinClip = sample.motion.clips.find(
      (c) => c.kind === "frames" && c.id === "coin-spin",
    );
    expect(coinClip?.kind).toBe("frames");
    if (coinClip?.kind !== "frames") return;

    const customPictureFiles = {
      ...sample.pictureFiles,
      [coinClip.sheet]: {
        file: sample.pictureFiles[coinClip.sheet]?.file ?? "images/coin.png",
        bytes: 12_766_000,
      },
    };
    const customMotion: MotionDocument = {
      ...sample.motion,
      clips: [
        ...sample.motion.clips,
        {
          ...coinClip,
          id: "long-named-big-sheet",
          name: longName,
        },
        {
          ...coinClip,
          id: "missing-sheet-clip",
          name: "broken-sheet-clip",
          sheet: "missing_picture_999",
        },
      ],
    };

    const assertNoOverflow = async (
      label: string,
      opts: { readonly expectMore: boolean },
    ) => {
      const check = await page.evaluate(
        ({ expectMore }) => {
          const panel = document.querySelector<HTMLElement>(".details");
          if (!panel) return { ok: false, reason: "missing .details" };
          const panelRect = panel.getBoundingClientRect();
          if (panel.scrollWidth > panel.clientWidth + 0.5) {
            return {
              ok: false,
              reason: `panel scrollWidth ${panel.scrollWidth.toString()} > clientWidth ${panel.clientWidth.toString()}`,
            };
          }
          const body = panel.querySelector<HTMLElement>(".panel-body");
          if (body && body.scrollWidth > body.clientWidth + 0.5) {
            return {
              ok: false,
              reason: `panel-body scrollWidth ${body.scrollWidth.toString()} > clientWidth ${body.clientWidth.toString()}`,
            };
          }
          for (const sec of panel.querySelectorAll<HTMLElement>(".panel-sec")) {
            if (sec.scrollWidth > sec.clientWidth + 0.5) {
              return {
                ok: false,
                reason: `panel-sec scrollWidth ${sec.scrollWidth.toString()} > clientWidth ${sec.clientWidth.toString()}`,
              };
            }
          }
          const doc = document.documentElement;
          if (doc.scrollWidth > doc.clientWidth + 0.5) {
            return {
              ok: false,
              reason: `page scrollWidth ${doc.scrollWidth.toString()} > clientWidth ${doc.clientWidth.toString()}`,
            };
          }
          const rows = [...panel.querySelectorAll<HTMLElement>(".crow")];
          if (expectMore && rows.length === 0) {
            return { ok: false, reason: "expected at least one .crow" };
          }
          for (const row of rows) {
            const btn = row.querySelector<HTMLElement>(".more");
            if (!btn) continue;
            const r = btn.getBoundingClientRect();
            const marginRight = panelRect.right - r.right;
            if (
              r.left < panelRect.left - 0.5 ||
              r.right > panelRect.right + 0.5
            ) {
              return {
                ok: false,
                reason: `more btn "${btn.getAttribute("aria-label") ?? ""}" outside panel (marginRight=${marginRight.toFixed(1)})`,
              };
            }
            if (marginRight < 11.5) {
              return {
                ok: false,
                reason: `more btn "${btn.getAttribute("aria-label") ?? ""}" right gap ${marginRight.toFixed(1)}px < 12px`,
              };
            }
            const kb = row.querySelector<HTMLElement>(".kb");
            if (kb) {
              const kr = kb.getBoundingClientRect();
              if (
                kr.right > r.left + 0.5 ||
                kb.scrollWidth > kb.clientWidth + 0.5
              ) {
                return {
                  ok: false,
                  reason: `kb "${kb.textContent}" overlaps more or clipped`,
                };
              }
            }
            const meta = row.querySelector<HTMLElement>(".clip-meta-text");
            if (meta && meta.scrollWidth > meta.clientWidth + 0.5) {
              return {
                ok: false,
                reason: `meta "${meta.textContent}" overflows (${meta.scrollWidth.toString()} > ${meta.clientWidth.toString()})`,
              };
            }
          }
          for (const kv of panel.querySelectorAll<HTMLElement>(".kv")) {
            const price = kv.querySelector<HTMLElement>(":scope > b");
            if (price) {
              const pr = price.getBoundingClientRect();
              if (
                pr.right > panelRect.right + 0.5 ||
                price.scrollWidth > price.clientWidth + 0.5
              ) {
                return {
                  ok: false,
                  reason: `kv price "${price.textContent}" clipped or outside panel`,
                };
              }
            }
          }
          return { ok: true, reason: "" };
        },
        { expectMore: opts.expectMore },
      );
      expect(check, label).toEqual({ ok: true, reason: "" });
    };

    // 1. Starlight Meadow stress scene (one page across all 6 widths in one loop).
    await mountMockStore(page, {
      ...sample,
      motion: customMotion,
      pictureFiles: customPictureFiles,
      clientSize,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".details");
    const pauseBtn = page.getByRole("button", { name: "Pause everything" });
    if (await pauseBtn.isVisible()) {
      await pauseBtn.click();
    }

    const openItem = async (width: number, name: string) => {
      if (width <= 760) {
        const rail = page.locator(".scene-rail");
        if ((await rail.getAttribute("data-open")) !== "true") {
          await page.getByRole("button", { name: "Elements" }).click();
        }
      }
      await page.locator(".rail-row", { hasText: name }).click();
    };

    for (const width of [1440, 1200, 1024, 800, 390, 360]) {
      await page.setViewportSize({ width, height: 844 });

      // Unselected: "Largest animation parts" contains longName with "..." and visible price.
      if (width <= 760) {
        const back = page.locator(".panel-back");
        if (await back.isVisible()) await back.click();
      } else {
        await page.locator(".meter").click();
      }
      await expect(page.locator(".details")).toContainText(longName);
      await assertNoOverflow(`sample unselected @${width.toString()}`, {
        expectMore: false,
      });

      // Hanging lantern (idle < 50 B): row shows "< 0.1 KB" with aria-label "under 0.1 KB", Adds to the download keeps "under 0.1 KB".
      await openItem(width, "Hanging lantern");
      const lanternKb = page
        .locator(".crow .clip", { hasText: "idle" })
        .locator(".kb");
      await expect(lanternKb).toHaveText("< 0.1 KB");
      await expect(lanternKb).toHaveAttribute("aria-label", "under 0.1 KB");
      await expect(page.locator(".details")).toContainText("under 0.1 KB");
      await assertNoOverflow(`sample Hanging lantern @${width.toString()}`, {
        expectMore: true,
      });

      // Golden crown + phone confirmation dialog at 390 & 360
      await openItem(width, "Golden crown");
      await assertNoOverflow(`sample Golden crown @${width.toString()}`, {
        expectMore: true,
      });
      if (width <= 390) {
        await page.getByRole("button", { name: "More for win" }).click();
        await page.getByRole("menuitem", { name: "Remove" }).click();
        await expect(page.getByRole("alertdialog")).toBeVisible();
        await assertNoOverflow(
          `sample Golden crown dialog @${width.toString()}`,
          { expectMore: true },
        );
        await page.getByRole("button", { name: "Keep" }).click();
        await expect(page.getByRole("alertdialog")).toBeHidden();
      }

      // The scene: coin spin (12,766 KB), longName (with title), missing-sheet-clip ("not known"), duplicate rename to longName.
      await openItem(width, "The scene");
      await expect(
        page.locator(".crow .clip .tx b", { hasText: longName }),
      ).toHaveAttribute("title", longName);
      await assertNoOverflow(`sample The scene @${width.toString()}`, {
        expectMore: true,
      });

      // Trigger duplicate rename to longName on coin spin -> error sentence wraps inside row.
      await page.getByRole("button", { name: "More for coin spin" }).click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      const renInput = page.locator(".ren input");
      await renInput.fill(longName);
      await expect(page.locator(".ren small.bad")).toContainText(longName);
      await assertNoOverflow(
        `sample The scene duplicate rename @${width.toString()}`,
        { expectMore: true },
      );
      await renInput.press("Escape");
      await expect(page.locator(".ren input")).toHaveCount(0);
    }
  });

  test("Point 1b: Pocket Lines details panel never overflows across 1440..360", async ({
    page,
  }) => {
    const pocket = loadBundle(pocketRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...pocket,
      clientSize,
      title: "Pocket Lines",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".details");

    const openItem = async (width: number, name: string) => {
      if (width <= 760) {
        const rail = page.locator(".scene-rail");
        if ((await rail.getAttribute("data-open")) !== "true") {
          await page.getByRole("button", { name: "Elements" }).click();
        }
      }
      await page.locator(".rail-row", { hasText: name }).click();
    };

    for (const width of [1440, 1200, 1024, 800, 390, 360]) {
      await page.setViewportSize({ width, height: 844 });
      for (const stage of ["unselected", "Cherry"] as const) {
        if (stage === "Cherry") await openItem(width, "Cherry");
        const check = await page.evaluate((expectMore) => {
          const panel = document.querySelector<HTMLElement>(".details");
          if (!panel) return { ok: false, reason: "missing .details" };
          const panelRect = panel.getBoundingClientRect();
          if (panel.scrollWidth > panel.clientWidth + 0.5) {
            return { ok: false, reason: "panel overflow" };
          }
          const body = panel.querySelector<HTMLElement>(".panel-body");
          if (body && body.scrollWidth > body.clientWidth + 0.5) {
            return { ok: false, reason: "panel-body overflow" };
          }
          const doc = document.documentElement;
          if (doc.scrollWidth > doc.clientWidth + 0.5) {
            return { ok: false, reason: "page overflow" };
          }
          const moreBtns = [
            ...panel.querySelectorAll<HTMLElement>(".crow .more"),
          ];
          if (expectMore && moreBtns.length === 0) {
            return { ok: false, reason: "no more btns" };
          }
          for (const btn of moreBtns) {
            const r = btn.getBoundingClientRect();
            if (panelRect.right - r.right < 11.5) {
              return { ok: false, reason: "more gap < 12px" };
            }
          }
          return { ok: true, reason: "" };
        }, stage === "Cherry");
        expect(check, `pocket ${stage} @${width.toString()}`).toEqual({
          ok: true,
          reason: "",
        });
      }
      if (width <= 760) {
        await page.locator(".panel-back").click();
      } else {
        await page.locator(".meter").click();
      }
    }
  });

  for (const hasPortrait of [true, false]) {
    test(`Point 2 (${hasPortrait ? "with portrait" : "without portrait"}): bar sweep in 1px steps across 240..1100 (desktop) and 360..760 (phone) for selection and Solo`, async ({
      page,
    }) => {
      const bundle = loadBundle(sampleRoot);
      const clientSize = readRealClientSize();

      const sweepRange = async (opts: {
        readonly minW: number;
        readonly maxW: number;
        readonly isPhone: boolean;
        readonly hasPortrait: boolean;
        readonly hasSelection: boolean;
        readonly isSolo: boolean;
      }) =>
        page.evaluate(
          ({
            minW,
            maxW,
            isPhone,
            hasPortrait: portrait,
            hasSelection,
            isSolo,
          }) => {
            const bar = document.querySelector<HTMLElement>(".scene-toolbar");
            if (!bar) return ["missing .scene-toolbar"];
            const prevWidth = bar.style.width;
            const prevMinWidth = bar.style.minWidth;
            const prevMaxWidth = bar.style.maxWidth;
            const prevBoxSizing = bar.style.boxSizing;
            bar.style.boxSizing = "border-box";

            const isVis = (el: Element | null): el is HTMLElement => {
              if (!(el instanceof HTMLElement)) return false;
              const s = getComputedStyle(el);
              if (s.display === "none" || s.visibility === "hidden")
                return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0;
            };

            const failures: string[] = [];
            try {
              for (let w = minW; w <= maxW; w += 1) {
                bar.style.width = `${w.toString()}px`;
                bar.style.minWidth = `${w.toString()}px`;
                bar.style.maxWidth = `${w.toString()}px`;

                const barRect = bar.getBoundingClientRect();
                if (bar.scrollWidth > bar.clientWidth + 0.5) {
                  failures.push(
                    `w=${w.toString()}: scrollWidth ${bar.scrollWidth.toString()} > clientWidth ${bar.clientWidth.toString()}`,
                  );
                  continue;
                }

                const elementsEl = bar.querySelector(".elements-toggle");
                const viewEl = bar.querySelector(".view-switch");
                const marksEl = bar.querySelector(".marks-toggle");
                const layoutEl = bar.querySelector(".layout-switch");
                const crumbEl = bar.querySelector(".selection-crumb");
                const clearEl = bar.querySelector(".selection-clear");

                if (isVis(elementsEl) !== isPhone) {
                  failures.push(
                    `w=${w.toString()}: elements vis=${String(isVis(elementsEl))} expected ${String(isPhone)}`,
                  );
                  continue;
                }
                const viewBtns = [
                  ...(viewEl?.querySelectorAll("button") ?? []),
                ].filter(isVis);
                if (!isVis(viewEl) || viewBtns.length !== 2) {
                  failures.push(
                    `w=${w.toString()}: .view-switch has ${viewBtns.length.toString()} visible buttons (expected 2)`,
                  );
                  continue;
                }
                if (isVis(marksEl) !== !isSolo) {
                  failures.push(
                    `w=${w.toString()}: marks-toggle vis=${String(isVis(marksEl))} expected ${String(!isSolo)}`,
                  );
                  continue;
                }
                const layoutBtns = [
                  ...(layoutEl?.querySelectorAll("button") ?? []),
                ].filter(isVis);
                if (
                  portrait
                    ? !isVis(layoutEl) || layoutBtns.length !== 2
                    : isVis(layoutEl)
                ) {
                  failures.push(
                    `w=${w.toString()}: .layout-switch has ${layoutBtns.length.toString()} visible buttons (expected ${portrait ? "2" : "0"})`,
                  );
                  continue;
                }

                const crumbVis = isVis(crumbEl);
                const clearVis = isVis(clearEl);
                if (isPhone) {
                  if (crumbVis || clearVis) {
                    failures.push(
                      `w=${w.toString()}: crumb/clear must be hidden on phone`,
                    );
                    continue;
                  }
                } else if (hasSelection) {
                  if (crumbVis !== clearVis) {
                    failures.push(
                      `w=${w.toString()}: crumbVis=${String(crumbVis)} != clearVis=${String(clearVis)}`,
                    );
                    continue;
                  }
                  if (crumbVis && crumbEl instanceof HTMLElement) {
                    const cw = crumbEl.getBoundingClientRect().width;
                    const fullFits =
                      crumbEl.scrollWidth <= crumbEl.clientWidth + 0.5;
                    if (cw < 79.5 && !fullFits) {
                      failures.push(
                        `w=${w.toString()}: crumb width ${cw.toFixed(1)}px < 80px and clipped (${crumbEl.scrollWidth.toString()})`,
                      );
                      continue;
                    }
                  }
                } else if (crumbVis || clearVis) {
                  failures.push(
                    `w=${w.toString()}: crumb/clear visible without selection`,
                  );
                  continue;
                }

                const btns = [...bar.querySelectorAll("button")].filter(isVis);
                for (const b of btns) {
                  const r = b.getBoundingClientRect();
                  const fs = parseFloat(getComputedStyle(b).fontSize);
                  if (fs < 12) {
                    failures.push(
                      `w=${w.toString()}: btn "${b.textContent.trim()}" fs=${fs.toString()} < 12`,
                    );
                    break;
                  }
                  if (r.height > 44) {
                    failures.push(
                      `w=${w.toString()}: btn "${b.textContent.trim()}" height=${r.height.toFixed(1)} > 44`,
                    );
                    break;
                  }
                  if (b.scrollWidth > b.clientWidth + 0.5) {
                    failures.push(
                      `w=${w.toString()}: btn "${b.textContent.trim()}" clipped ${b.scrollWidth.toString()} > ${b.clientWidth.toString()}`,
                    );
                    break;
                  }
                  if (
                    r.left < barRect.left - 0.5 ||
                    r.right > barRect.right + 0.5 ||
                    r.top < barRect.top - 0.5 ||
                    r.bottom > barRect.bottom + 0.5
                  ) {
                    failures.push(
                      `w=${w.toString()}: btn "${b.textContent.trim()}" outside bar`,
                    );
                    break;
                  }
                }
              }
            } finally {
              bar.style.width = prevWidth;
              bar.style.minWidth = prevMinWidth;
              bar.style.maxWidth = prevMaxWidth;
              bar.style.boxSizing = prevBoxSizing;
            }
            return failures;
          },
          opts,
        );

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
      await page.setViewportSize({ width: 1440, height: 844 });
      await page.goto("/");
      await page.waitForSelector(".scene-toolbar .view-switch");

      const d0 = await sweepRange({
        minW: 240,
        maxW: 1100,
        isPhone: false,
        hasPortrait,
        hasSelection: false,
        isSolo: false,
      });
      expect(
        d0.slice(0, 10),
        `desktop portrait=${String(hasPortrait)} sel=false solo=false (${d0.length.toString()} fails)`,
      ).toEqual([]);

      await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
      const d1 = await sweepRange({
        minW: 240,
        maxW: 1100,
        isPhone: false,
        hasPortrait,
        hasSelection: true,
        isSolo: false,
      });
      expect(
        d1.slice(0, 10),
        `desktop portrait=${String(hasPortrait)} sel=true solo=false (${d1.length.toString()} fails)`,
      ).toEqual([]);

      await page
        .locator(".details")
        .getByRole("button", { name: "Solo" })
        .click();
      const d2 = await sweepRange({
        minW: 240,
        maxW: 1100,
        isPhone: false,
        hasPortrait,
        hasSelection: true,
        isSolo: true,
      });
      expect(
        d2.slice(0, 10),
        `desktop portrait=${String(hasPortrait)} sel=true solo=true (${d2.length.toString()} fails)`,
      ).toEqual([]);

      await page
        .locator(".details")
        .getByRole("button", { name: "Solo" })
        .click();
      await page.locator(".meter").click();
      await page.setViewportSize({ width: 760, height: 844 });

      const p0 = await sweepRange({
        minW: 390,
        maxW: 760,
        isPhone: true,
        hasPortrait,
        hasSelection: false,
        isSolo: false,
      });
      expect(
        p0.slice(0, 10),
        `phone(>=390) portrait=${String(hasPortrait)} sel=false solo=false (${p0.length.toString()} fails)`,
      ).toEqual([]);

      await page.setViewportSize({ width: 389, height: 844 });
      const p0s = await sweepRange({
        minW: 360,
        maxW: 389,
        isPhone: true,
        hasPortrait,
        hasSelection: false,
        isSolo: false,
      });
      expect(
        p0s.slice(0, 10),
        `phone(<390) portrait=${String(hasPortrait)} sel=false solo=false (${p0s.length.toString()} fails)`,
      ).toEqual([]);

      await page.setViewportSize({ width: 760, height: 844 });
      await page.getByRole("button", { name: "Elements" }).click();
      await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
      const p1 = await sweepRange({
        minW: 390,
        maxW: 760,
        isPhone: true,
        hasPortrait,
        hasSelection: true,
        isSolo: false,
      });
      expect(
        p1.slice(0, 10),
        `phone(>=390) portrait=${String(hasPortrait)} sel=true solo=false (${p1.length.toString()} fails)`,
      ).toEqual([]);

      await page.setViewportSize({ width: 389, height: 844 });
      const p1s = await sweepRange({
        minW: 360,
        maxW: 389,
        isPhone: true,
        hasPortrait,
        hasSelection: true,
        isSolo: false,
      });
      expect(
        p1s.slice(0, 10),
        `phone(<390) portrait=${String(hasPortrait)} sel=true solo=false (${p1s.length.toString()} fails)`,
      ).toEqual([]);

      await page
        .locator(".details")
        .getByRole("button", { name: "Solo" })
        .click();
      const p2s = await sweepRange({
        minW: 360,
        maxW: 389,
        isPhone: true,
        hasPortrait,
        hasSelection: true,
        isSolo: true,
      });
      expect(
        p2s.slice(0, 10),
        `phone(<390) portrait=${String(hasPortrait)} sel=true solo=true (${p2s.length.toString()} fails)`,
      ).toEqual([]);

      await page.setViewportSize({ width: 760, height: 844 });
      const p2 = await sweepRange({
        minW: 390,
        maxW: 760,
        isPhone: true,
        hasPortrait,
        hasSelection: true,
        isSolo: true,
      });
      expect(
        p2.slice(0, 10),
        `phone(>=390) portrait=${String(hasPortrait)} sel=true solo=true (${p2.length.toString()} fails)`,
      ).toEqual([]);
    });
  }

  test("B.1: bar fits and passes hit-test at 360/390/600/800/1024/1440 reached by resizing (with and without portrait and selection)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();

    const assertToolbarAt = async (
      width: number,
      hasPortrait: boolean,
      hasSelection: boolean,
    ) => {
      const check = await page.evaluate(
        ({ w, portrait, selected }) => {
          const bar = document.querySelector<HTMLElement>(".scene-toolbar");
          const topRect = document
            .querySelector(".top-bar")
            ?.getBoundingClientRect();
          if (!bar || !topRect) return { ok: false, reason: "missing bar" };
          const barRect = bar.getBoundingClientRect();
          if (bar.scrollWidth > bar.clientWidth + 1) {
            return {
              ok: false,
              reason: `scrollWidth ${bar.scrollWidth.toString()} > clientWidth ${bar.clientWidth.toString()}`,
            };
          }
          const isVis = (el: Element | null) => {
            if (!(el instanceof HTMLElement)) return false;
            const s = getComputedStyle(el);
            if (s.display === "none" || s.visibility === "hidden") return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0;
          };
          const visibleBtns = [...bar.querySelectorAll("button")].filter(isVis);
          for (const b of visibleBtns) {
            const r = b.getBoundingClientRect();
            const fs = parseFloat(getComputedStyle(b).fontSize);
            if (fs < 12) {
              return {
                ok: false,
                reason: `button "${b.textContent.trim()}" fontSize ${fs.toString()}px < 12px`,
              };
            }
            if (r.height > 44) {
              return {
                ok: false,
                reason: `button "${b.textContent.trim()}" height ${r.height.toString()}px > 44`,
              };
            }
            if (b.scrollWidth > b.clientWidth + 1) {
              return {
                ok: false,
                reason: `button "${b.textContent.trim()}" clipped`,
              };
            }
            if (
              r.left < barRect.left - 0.5 ||
              r.right > barRect.right + 0.5 ||
              r.top < barRect.top - 0.5 ||
              r.bottom > barRect.bottom + 0.5
            ) {
              return {
                ok: false,
                reason: `button "${b.textContent.trim()}" outside bar bounds`,
              };
            }
            if (r.top < topRect.bottom - 1 && w > 760) {
              return {
                ok: false,
                reason: `button "${b.textContent.trim()}" overlaps top-bar`,
              };
            }
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            const hit = document.elementFromPoint(cx, cy);
            if (!hit || !b.contains(hit)) {
              return {
                ok: false,
                reason: `button "${b.textContent.trim()}" not hit at center`,
              };
            }
          }
          // Required controls check.
          const isPhone = w <= 760;
          const elementsVis = isVis(bar.querySelector(".elements-toggle"));
          const viewEl = bar.querySelector(".view-switch");
          const viewVis = isVis(viewEl);
          const viewBtns = [
            ...(viewEl?.querySelectorAll("button") ?? []),
          ].filter(isVis);
          const marksVis = isVis(bar.querySelector(".marks-toggle"));
          const layoutEl = bar.querySelector(".layout-switch");
          const layoutVis = isVis(layoutEl);
          const layoutBtns = [
            ...(layoutEl?.querySelectorAll("button") ?? []),
          ].filter(isVis);
          const crumbVis = isVis(bar.querySelector(".selection-crumb"));
          const clearVis = isVis(bar.querySelector(".selection-clear"));
          if (elementsVis !== isPhone) {
            return { ok: false, reason: `elementsVis=${String(elementsVis)}` };
          }
          if (!viewVis || viewBtns.length !== 2) {
            return {
              ok: false,
              reason: `w=${w.toString()}: .view-switch has ${viewBtns.length.toString()} visible buttons (expected 2)`,
            };
          }
          if (!marksVis) {
            return { ok: false, reason: "marks missing" };
          }
          if (portrait ? !layoutVis || layoutBtns.length !== 2 : layoutVis) {
            return {
              ok: false,
              reason: `w=${w.toString()}: .layout-switch has ${layoutBtns.length.toString()} visible buttons (expected ${portrait ? "2" : "0"})`,
            };
          }
          if (isPhone && (crumbVis || clearVis)) {
            return {
              ok: false,
              reason: "crumb or clear shown on phone",
            };
          }
          if (w === 390) {
            const bs = getComputedStyle(bar);
            if (bs.paddingLeft !== "10px" || bs.gap !== "8px") {
              return {
                ok: false,
                reason: `phone 390 pad/gap ${bs.paddingLeft}/${bs.gap}`,
              };
            }
            const viewBtnH = Math.round(
              bar.querySelector(".view-switch button")?.getBoundingClientRect()
                .height ?? 0,
            );
            if (viewBtnH !== 38) {
              return { ok: false, reason: `viewBtnH=${viewBtnH.toString()}` };
            }
            if (portrait) {
              const layRect = bar
                .querySelector(".layout-switch button")
                ?.getBoundingClientRect();
              if (
                !layRect ||
                Math.round(layRect.width) < 40 ||
                Math.round(layRect.height) !== 38
              ) {
                return {
                  ok: false,
                  reason: `layout btn ${layRect ? `${Math.round(layRect.width).toString()}x${Math.round(layRect.height).toString()}` : "null"}`,
                };
              }
            } else {
              const marksText = bar
                .querySelector(".marks-toggle .lng")
                ?.getBoundingClientRect().width;
              if (!marksText || marksText <= 0) {
                return {
                  ok: false,
                  reason: "390 nolay should show full What moves label",
                };
              }
            }
          }
          if (w === 360 && !portrait) {
            const shtW = bar
              .querySelector(".view-switch .sht")
              ?.getBoundingClientRect().width;
            if (!shtW || shtW <= 0) {
              return { ok: false, reason: "360 nolay should use short Scene" };
            }
          }
          if (w === 800 && (crumbVis || clearVis)) {
            return {
              ok: false,
              reason: "800px bar (280px) should hide crumb and clear",
            };
          }
          if ((w === 1024 || w === 1440) && selected) {
            const crumbRect = bar
              .querySelector(".selection-crumb")
              ?.getBoundingClientRect();
            const clearRect = bar
              .querySelector(".selection-clear")
              ?.getBoundingClientRect();
            if (!crumbVis || !clearVis || !crumbRect || !clearRect) {
              return {
                ok: false,
                reason: `crumb/clear missing at ${w.toString()}`,
              };
            }
            if (
              Math.round(clearRect.width) !== 36 ||
              Math.round(clearRect.height) !== 36
            ) {
              return {
                ok: false,
                reason: `clear size ${Math.round(clearRect.width).toString()}x${Math.round(clearRect.height).toString()}`,
              };
            }
          }
          return { ok: true, reason: "" };
        },
        { w: width, portrait: hasPortrait, selected: hasSelection },
      );
      expect(
        check,
        `width=${width.toString()} portrait=${String(hasPortrait)} selected=${String(hasSelection)}`,
      ).toEqual({ ok: true, reason: "" });
    };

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
      await page.setViewportSize({ width: 1440, height: 844 });
      await page.goto("/");
      await page.waitForSelector(".scene-toolbar .view-switch");

      // Without selection across all 6 widths by resizing.
      for (const width of [1440, 1024, 800, 600, 390, 360]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForTimeout(40);
        await assertToolbarAt(width, hasPortrait, false);
      }

      // With selection across all 6 widths by resizing.
      await page.setViewportSize({ width: 1440, height: 844 });
      await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
      for (const width of [1440, 1024, 800, 600, 390, 360]) {
        await page.setViewportSize({ width, height: 844 });
        await page.waitForTimeout(40);
        await assertToolbarAt(width, hasPortrait, true);
      }
    }
  });

  test("B.2: bar fits, shows all required controls, and passes hit-test when opened fresh at 360/390/600/800/1024/1440 (with portrait)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
    });

    for (const width of [360, 390, 600, 800, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      await page.waitForSelector(".scene-toolbar .view-switch");
      const check = await page.evaluate((w) => {
        const bar = document.querySelector<HTMLElement>(".scene-toolbar");
        if (!bar) return { ok: false, reason: "missing bar" };
        if (bar.scrollWidth > bar.clientWidth + 1) {
          return { ok: false, reason: "bar overflow" };
        }
        const isVis = (el: Element | null) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          if (s.display === "none" || s.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const isPhone = w <= 760;
        if (isVis(bar.querySelector(".elements-toggle")) !== isPhone) {
          return { ok: false, reason: "elements-toggle visibility mismatch" };
        }
        const viewEl = bar.querySelector(".view-switch");
        const viewBtns = [...(viewEl?.querySelectorAll("button") ?? [])].filter(
          isVis,
        );
        if (!isVis(viewEl) || viewBtns.length !== 2) {
          return {
            ok: false,
            reason: `w=${w.toString()}: .view-switch has ${viewBtns.length.toString()} visible buttons (expected 2)`,
          };
        }
        if (!isVis(bar.querySelector(".marks-toggle"))) {
          return { ok: false, reason: "marks-toggle (What moves) missing" };
        }
        const layoutEl = bar.querySelector(".layout-switch");
        const layoutBtns = [
          ...(layoutEl?.querySelectorAll("button") ?? []),
        ].filter(isVis);
        if (!isVis(layoutEl) || layoutBtns.length !== 2) {
          return {
            ok: false,
            reason: `w=${w.toString()}: .layout-switch has ${layoutBtns.length.toString()} visible buttons (expected 2)`,
          };
        }
        const barRect = bar.getBoundingClientRect();
        for (const b of bar.querySelectorAll("button")) {
          if (!isVis(b)) continue;
          const r = b.getBoundingClientRect();
          if (r.left < barRect.left - 0.5 || r.right > barRect.right + 0.5) {
            return { ok: false, reason: `btn outside bar: ${b.className}` };
          }
          const hit = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          if (!hit || !b.contains(hit)) {
            return { ok: false, reason: `btn not hit: ${b.className}` };
          }
        }
        return { ok: true, reason: "" };
      }, width);
      expect(check, `fresh portrait width=${width.toString()}`).toEqual({
        ok: true,
        reason: "",
      });
    }
  });

  test("B.3: bar fits, shows all required controls, and passes hit-test when opened fresh at 360/390/600/800/1024/1440 (without portrait)", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    const customScene = structuredClone(bundle.scene);
    delete customScene.layouts.portrait;
    await mountMockStore(page, {
      ...bundle,
      scene: customScene,
      clientSize,
      title: "Starlight Meadow",
    });

    for (const width of [360, 390, 600, 800, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/");
      await page.waitForSelector(".scene-toolbar .view-switch");
      const check = await page.evaluate((w) => {
        const bar = document.querySelector<HTMLElement>(".scene-toolbar");
        if (!bar) return { ok: false, reason: "missing bar" };
        if (bar.scrollWidth > bar.clientWidth + 1) {
          return { ok: false, reason: "bar overflow" };
        }
        const isVis = (el: Element | null) => {
          if (!(el instanceof HTMLElement)) return false;
          const s = getComputedStyle(el);
          if (s.display === "none" || s.visibility === "hidden") return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const isPhone = w <= 760;
        if (isVis(bar.querySelector(".elements-toggle")) !== isPhone) {
          return { ok: false, reason: "elements-toggle visibility mismatch" };
        }
        const viewEl = bar.querySelector(".view-switch");
        const viewBtns = [...(viewEl?.querySelectorAll("button") ?? [])].filter(
          isVis,
        );
        if (!isVis(viewEl) || viewBtns.length !== 2) {
          return {
            ok: false,
            reason: `w=${w.toString()}: .view-switch has ${viewBtns.length.toString()} visible buttons (expected 2)`,
          };
        }
        if (!isVis(bar.querySelector(".marks-toggle"))) {
          return { ok: false, reason: "marks-toggle (What moves) missing" };
        }
        if (isVis(bar.querySelector(".layout-switch"))) {
          return { ok: false, reason: "layout-switch should be absent" };
        }
        const barRect = bar.getBoundingClientRect();
        for (const b of bar.querySelectorAll("button")) {
          if (!isVis(b)) continue;
          const r = b.getBoundingClientRect();
          if (r.left < barRect.left - 0.5 || r.right > barRect.right + 0.5) {
            return { ok: false, reason: `btn outside bar: ${b.className}` };
          }
          const hit = document.elementFromPoint(
            r.left + r.width / 2,
            r.top + r.height / 2,
          );
          if (!hit || !b.contains(hit)) {
            return { ok: false, reason: `btn not hit: ${b.className}` };
          }
        }
        return { ok: true, reason: "" };
      }, width);
      expect(check, `fresh nolay width=${width.toString()}`).toEqual({
        ok: true,
        reason: "",
      });
    }
  });

  test("Group 4b: rename stays uncovered when visualViewport shrinks to 420 at 390/360 and at 720x450", async ({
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

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.waitForSelector(".stage-canvas canvas");
    await page.getByRole("button", { name: "Elements" }).click();
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();

    for (const vp of [
      { width: 390, height: 844, vvHeight: 420 },
      { width: 360, height: 844, vvHeight: 420 },
      { width: 720, height: 450, vvHeight: 450 },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate((h) => {
        window.__setMockVVHeight?.(h);
      }, vp.height);
      await page.getByRole("button", { name: "More for win" }).click();
      await page.getByRole("menuitem", { name: "Rename" }).click();
      if (vp.vvHeight < vp.height) {
        // Settle layout and verify input starts below 420px before shrinking visualViewport.
        await page.waitForTimeout(100);
        await page.evaluate(() => {
          window.scrollTo(0, 0);
        });
        const beforeBottom = await page.evaluate(
          () =>
            document.querySelector(".ren input")?.getBoundingClientRect()
              .bottom ?? 0,
        );
        expect(beforeBottom).toBeGreaterThan(vp.vvHeight);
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

      await page.keyboard.press("Escape");
      await expect(page.locator(".ren input")).toHaveCount(0);
    }
  });

  test("Group 4c: dialog Escape, Keep, backdrop click, and clip removal return focus cleanly", async ({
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
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();

    const moreWin = page.getByRole("button", { name: "More for win" });
    const moreIdle = page.getByRole("button", { name: "More for idle" });
    const panelHeading = page.locator(".details h2");

    // Escape in confirm dialog closes ONLY dialog and returns focus to "More for win".
    await moreWin.click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(panelHeading).toHaveText("Golden crown");
    await expect(moreWin).toBeFocused();

    // Keep returns focus to "More for win".
    await moreWin.click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Keep" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(moreWin).toBeFocused();

    // Click outside backdrop returns focus to "More for win".
    await moreWin.click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.locator(".ui-scrim").click({ position: { x: 10, y: 10 } });
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(moreWin).toBeFocused();

    // Confirm remove -> focus moves to remaining clip's "More for idle".
    await moreWin.click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await page.getByRole("button", { name: "Remove from both" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(moreIdle).toBeFocused();

    // Remove last clip ("idle") -> focus moves to panel heading <h2>.
    await moreIdle.click();
    await page.getByRole("menuitem", { name: "Remove" }).click();
    await expect(panelHeading).toHaveText("Golden crown");
    await expect(panelHeading).toBeFocused();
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
    const meterCheck = await page.evaluate(() => {
      const meter = document.querySelector(".meter");
      const muted = meter?.querySelector(".meter-muted");
      const anim = meter?.querySelector(":scope > .meter-muted.w");
      return {
        color: muted ? getComputedStyle(muted).color : null,
        animIsDirectFlexChild: anim !== null,
      };
    });
    expect(meterCheck).toEqual({
      color: "rgb(173, 172, 165)",
      animIsDirectFlexChild: true,
    });

    // Scene clips: coin spin shows sprite-sheet <img> and length; repeating fireflies effect says "loops".
    await page.locator(".rail-row", { hasText: "The scene" }).click();
    const coinRow = page.locator(".crow .clip", { hasText: "coin spin" });
    await expect(coinRow.locator(".pic img")).toBeVisible();
    await expect(coinRow).toContainText("pictures · ");
    const idleFxRow = page.locator(".crow .clip", { hasText: "idle" });
    await expect(idleFxRow).toContainText("loops");

    // Solo chip "Solo · Hanging lantern" with 12px Solo icon, pressed panel Solo button, and 58px single-line clip row even with "under 0.1 KB".
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    const desktopRowMetrics = await page.evaluate(() => {
      const row = document.querySelector(".crow .clip");
      const small = row?.querySelector(".tx small");
      if (!row || !small) return null;
      return {
        rowH: Math.round(row.getBoundingClientRect().height),
        smallH: Math.round(small.getBoundingClientRect().height),
      };
    });
    expect(desktopRowMetrics).toEqual({ rowH: 58, smallH: 16 });

    const panelSolo = page
      .locator(".details")
      .getByRole("button", { name: "Solo" });
    await panelSolo.click();
    await expect(page.locator(".solotag")).toContainText(
      "Solo · Hanging lantern",
    );
    const soloIconSize = await page.evaluate(() => {
      const ic = document.querySelector(".solotag .chip .ic");
      if (!ic) return null;
      const r = ic.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    expect(soloIconSize).toEqual({ w: 12, h: 12 });
    await expect(panelSolo).toHaveAttribute("aria-pressed", "true");
    const soloShadow = await panelSolo.evaluate(
      (el) => getComputedStyle(el).boxShadow,
    );
    expect(soloShadow).not.toBe("none");

    // 2. Phone checks (390x844): header/meter padding & gap, 36px buttons, compact side-by-side confirm dialog with 44px/13px/12px buttons, and Download scroll below sticky stage.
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

    // Clicking Download on phone lands "Game download" directly under the sticky stage/moments bar.
    await page.locator(".meter").click();
    await page.waitForTimeout(150);
    const dlScroll = await page.evaluate(() => {
      const dl = [...document.querySelectorAll(".panel-sec")].find((s) =>
        s.textContent.includes("Game download"),
      );
      const moments = document.querySelector(".moments-bar");
      if (!dl || !moments) return null;
      const stickyBottom = moments.getBoundingClientRect().bottom;
      const dlTop = dl.getBoundingClientRect().top;
      const atBottom =
        window.scrollY + window.innerHeight >=
        document.documentElement.scrollHeight - 2;
      return {
        dlTop: Math.round(dlTop),
        stickyBottom: Math.round(stickyBottom),
        visibleBelowSticky: dlTop >= stickyBottom - 2,
        alignedOrBottom: Math.abs(dlTop - stickyBottom) <= 8 || atBottom,
      };
    });
    expect(dlScroll).toMatchObject({
      visibleBelowSticky: true,
      alignedOrBottom: true,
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

    // Confirm dialog on phone: <= 215px tall, Keep & Remove side-by-side with Keep first, buttons 44px high / 13px / 12px side padding.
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
      const ks = getComputedStyle(keep);
      return {
        height: Math.round(dr.height),
        sameRow: Math.abs(kr.top - rr.top) < 4,
        keepFirst: kr.left < rr.left,
        btnHeight: Math.round(kr.height),
        btnFontSize: ks.fontSize,
        btnPadL: ks.paddingLeft,
        btnPadR: ks.paddingRight,
      };
    });
    expect(dlgCheck).not.toBeNull();
    expect(dlgCheck?.height).toBeLessThanOrEqual(215);
    expect(dlgCheck?.sameRow).toBe(true);
    expect(dlgCheck?.keepFirst).toBe(true);
    expect(dlgCheck?.btnHeight).toBe(44);
    expect(dlgCheck?.btnFontSize).toBe("13px");
    expect(dlgCheck?.btnPadL).toBe("12px");
    expect(dlgCheck?.btnPadR).toBe("12px");
  });

  test("A.1: slow load, click clip hidden in Portrait, turn to Portrait clears pressed state", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    // Make Pip the fox hidden in Portrait so cheer is unplayable in Portrait.
    const customScene = structuredClone(bundle.scene);
    const guardianPlacement =
      customScene.layouts.portrait?.placements["guardian"];
    if (guardianPlacement) {
      guardianPlacement.visible = false;
    }

    let releasePic: () => void = () => {
      // initialized in Promise
    };
    const gate = new Promise<void>((res) => {
      releasePic = res;
    });
    let delayedOnce = false;

    await mountMockStore(page, {
      ...bundle,
      scene: customScene,
      clientSize,
      title: "Starlight Meadow",
    });
    await page.route("**/scene-store/pictures/*", async (route) => {
      if (!delayedOnce) {
        delayedOnce = true;
        await gate;
      }
      await route.fallback();
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    // Stage canvas is NOT ready yet while picture is held back.
    await expect(page.locator(".stage canvas")).toHaveCount(0);

    await page.locator(".rail-row", { hasText: "Pip the fox" }).click();
    const cheerBtn = page.locator(".crow .clip", { hasText: "cheer" });
    await cheerBtn.click();
    // Turn to Portrait while still loading -> Pip is hidden in Portrait.
    await page.getByRole("radio", { name: "Portrait" }).click();
    releasePic();
    await page.waitForSelector(".stage canvas");
    await expect(page.locator(".panel-sub")).toContainText(
      "Not visible in Portrait.",
    );
    await page.locator(".panel-back").click();
    await expect(cheerBtn).toBeEnabled();
    await expect(cheerBtn).toHaveAttribute("aria-pressed", "false");

    // Returning to Landscape keeps cheer unpressed (choice was cleared).
    await page.getByRole("radio", { name: "Landscape" }).click();
    await expect(cheerBtn).toBeEnabled();
    await expect(cheerBtn).toHaveAttribute("aria-pressed", "false");
  });

  test("A.2: clicking a paused clip restarts it from the beginning; only playing repeating clips stop on second click", async ({
    page,
  }) => {
    // Both wins last long enough not to end by themselves on a slow computer.
    const withLongWins = (bundle: ReturnType<typeof loadBundle>) => ({
      ...bundle,
      motion: {
        ...bundle.motion,
        clips: bundle.motion.clips.map((clip) =>
          clip.kind === "movement" && clip.name === "win"
            ? { ...clip, length: 60_000 }
            : clip,
        ),
      },
    });
    const sample = withLongWins(loadBundle(sampleRoot));
    const pocket = withLongWins(loadBundle(pocketRoot));
    const clientSize = readRealClientSize();

    // 1. Starlight Meadow: crown win (non-repeating) & lantern idle (repeating) while paused.
    await mountMockStore(page, {
      ...sample,
      clientSize,
      title: "Starlight Meadow",
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.waitForSelector(".stage canvas");
    const playBtn = page.getByRole("button", {
      name: /^(Play|Pause) everything$/,
    });

    await page.locator(".rail-row", { hasText: "Golden crown" }).click();
    const crownWin = page.locator(".crow .clip", { hasText: "win" });
    await crownWin.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await playBtn.click();
    await page.evaluate(() => window.__animatica?.seek(200));
    const crownAt200 = await page.evaluate(() => {
      const c = document.querySelector<HTMLCanvasElement>(".stage canvas");
      return {
        shot: c ? c.toDataURL() : "",
        time: window.__animatica?.getMovementTimeMs() ?? null,
      };
    });
    expect(crownAt200.time).toBeGreaterThan(0);
    await page.locator(".panel-back").click();
    await expect(crownWin).toHaveAttribute("aria-pressed", "false");
    await page.evaluate(() => window.__animatica?.seek(500));
    // Opening paused crown win restarts at the current clock (local time ~0) and plays!
    await crownWin.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await expect(playBtn).toHaveAttribute("aria-label", "Pause everything");
    const crownRestartedStart = await page.evaluate(
      () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? -1,
    );
    expect(crownRestartedStart).toBeGreaterThanOrEqual(500);

    // Repeating clip (lantern idle): pause -> seek -> Back -> open again -> restarts & plays.
    await page.locator(".rail-row", { hasText: "Hanging lantern" }).click();
    const lanternIdle = page.locator(".crow .clip", { hasText: "idle" });
    await lanternIdle.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await playBtn.click();
    await page.locator(".panel-back").click();
    await expect(lanternIdle).toHaveAttribute("aria-pressed", "false");
    await page.evaluate(() => window.__animatica?.seek(900));
    await lanternIdle.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await expect(playBtn).toHaveAttribute("aria-label", "Pause everything");
    expect(
      await page.evaluate(
        () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? -1,
      ),
    ).toBeGreaterThanOrEqual(900);
    await page.locator(".panel-back").click();
    await expect(lanternIdle).toHaveAttribute("aria-pressed", "false");

    // 2. Pocket Lines: cherry win (non-repeating, no idle in game): pause at 200ms -> reopen restarts and Play stays enabled.
    await mountMockStore(page, {
      ...pocket,
      clientSize,
      title: "Pocket Lines",
    });
    await page.reload();
    await page.waitForSelector(".stage canvas");
    await page.locator(".rail-row", { hasText: "Cherry" }).click();
    const cherryWin = page.locator(".crow .clip", { hasText: "win" });
    await page.evaluate(() => window.__animatica?.seek(0));
    await cherryWin.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await page.evaluate(() => {
      const p = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Pause everything"]',
      );
      if (p && !p.disabled) p.click();
      window.__animatica?.seek(200);
    });
    await page.locator(".panel-back").click();
    await expect(cherryWin).toHaveAttribute("aria-pressed", "false");
    await page.evaluate(() => window.__animatica?.seek(600));
    await cherryWin.click();
    await expect(page.locator(".mov-panel")).toBeVisible();
    await expect(playBtn).toBeEnabled();
    await expect(playBtn).toHaveAttribute("aria-label", "Pause everything");
    expect(
      await page.evaluate(
        () => window.__animatica?.getLiveStats()?.activeSoloStartAt ?? -1,
      ),
    ).toBeGreaterThanOrEqual(600);
  });

  test("A.3: closing clip menu by clicking non-focusable area returns focus to More button; focusable click keeps focus", async ({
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
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();

    const moreWin = page.getByRole("button", { name: "More for win" });
    await moreWin.click();
    await expect(page.getByRole("menu")).toBeVisible();
    // Click non-focusable subtitle text -> menu closes and focus returns to More for win (NOT body).
    await page.locator(".panel-sub").click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(moreWin).toBeFocused();

    // Open menu again, click a focusable button (Solo) -> Solo keeps focus.
    await moreWin.click();
    await expect(page.getByRole("menu")).toBeVisible();
    const soloBtn = page.locator(".details").getByRole("button", {
      name: "Solo",
    });
    await soloBtn.click();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(soloBtn).toBeFocused();
  });

  test("A.4: during Try again, Not saved and error message stay visible, button is disabled, and alert announces only once", async ({
    page,
  }) => {
    const bundle = loadBundle(sampleRoot);
    const clientSize = readRealClientSize();
    let holdRetry = false;
    let releaseRetry: () => void = () => {
      // initialized per retry
    };
    let failSave = true;

    await mountMockStore(page, {
      ...bundle,
      clientSize,
      title: "Starlight Meadow",
      onPut() {
        if (failSave) {
          return {
            ok: false,
            why: "refused",
            message: "Delivery picture is missing on disk.",
          };
        }
        return undefined;
      },
    });
    // Wrap PUT route to hold retry in flight when requested.
    await page.route("**/scene-store", async (route) => {
      if (route.request().method() === "PUT" && holdRetry) {
        await new Promise<void>((res) => {
          releaseRetry = res;
        });
      }
      await route.fallback();
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.locator(".rail-row", { hasText: "Golden crown" }).click();

    // Track mutations to the role="alert" node to verify it is NOT torn down / re-announced during retry.
    await page.evaluate(() => {
      const alertEl = document.querySelector('[role="alert"]');
      window.__alertMutations = 0;
      if (alertEl) {
        new MutationObserver(() => {
          window.__alertMutations = (window.__alertMutations ?? 0) + 1;
        }).observe(alertEl, {
          childList: true,
          characterData: true,
          subtree: true,
        });
      }
    });

    await page.getByRole("button", { name: "More for win" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await page.locator(".ren input").fill("sparkle-win");
    await page.locator(".ren input").press("Enter");

    const notSaved = page.locator(".top-bar .saved.not-saved");
    const alertEl = page.locator('[role="alert"]');
    const tryAgain = page.getByRole("button", { name: "Try again" });
    await expect(notSaved).toHaveText("Not saved");
    await expect(alertEl).toContainText("Delivery picture is missing on disk.");
    await expect(tryAgain).toBeEnabled();

    const mutsAfterFirstFail = await page.evaluate(
      () => window.__alertMutations ?? -1,
    );

    // Hold retry PUT in flight -> Not saved & message MUST stay visible, button disabled, zero extra alert mutations.
    holdRetry = true;
    await tryAgain.click();
    await expect(tryAgain).toBeDisabled();
    await expect(notSaved).toHaveText("Not saved");
    await expect(alertEl).toContainText("Delivery picture is missing on disk.");
    const mutsDuringRetry = await page.evaluate(
      () => window.__alertMutations ?? -1,
    );
    expect(mutsDuringRetry).toBe(mutsAfterFirstFail);

    // Release failing retry -> stays Not saved, Try again re-enables, still no re-announcement.
    holdRetry = false;
    releaseRetry();
    await expect(tryAgain).toBeEnabled();
    await expect(notSaved).toHaveText("Not saved");
    const mutsAfterFailRetry = await page.evaluate(
      () => window.__alertMutations ?? -1,
    );
    expect(mutsAfterFailRetry).toBe(mutsAfterFirstFail);

    // Release succeeding retry -> returns to Saved and clears alert.
    failSave = false;
    await tryAgain.click();
    await expect(page.locator(".top-bar .saved")).toHaveText("Saved");
    await expect(alertEl).toHaveText("");
  });
});
