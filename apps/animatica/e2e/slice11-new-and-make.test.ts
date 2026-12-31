import { expect, test } from "@playwright/test";
import { z } from "zod";
import {
  attachConsoleGuard,
  openScenePanel,
  startSlice11Studio,
} from "./slice11-harness.ts";

const pmStartRespSchema = z.looseObject({
  ok: z.boolean(),
  run: z.looseObject({ runId: z.string() }).optional(),
});

test.describe("Slice 11: New menu and Make Frames flows", () => {
  test("Small pictures entries appear only on The scene; unconfigured picture maker shows away state and keeps clips playable", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      withPictureMaker: false,
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      await page.getByRole("button", { name: "New", exact: true }).click();
      const dialog = page.getByRole("dialog", {
        name: "New clip for the scene",
      });
      await expect(dialog).toBeVisible();
      const smallGroup = dialog.getByRole("group", { name: "Small pictures" });
      await expect(smallGroup).toBeVisible();
      await expect(
        smallGroup.getByRole("button", { name: /^Something that turns/ }),
      ).toBeVisible();
      await expect(
        smallGroup.getByRole("button", { name: /^Burst or splash/ }),
      ).toHaveCount(0);
      await expect(smallGroup).toContainText(
        "These cost the most to download.",
      );

      await smallGroup
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await expect(page.locator(".details")).toContainText(
        "The picture maker doesn’t answer.",
      );
      await expect(
        page.getByRole("button", { name: "Make 4 versions" }),
      ).toBeDisabled();
      await expect(
        page.getByRole("button", { name: "Check again" }),
      ).toBeVisible();

      // Existing clips still open and play when picture maker is away.
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await page.locator(".crow .clip", { hasText: "coin spin" }).click();
      await expect(page.locator(".frames-strip")).toBeVisible();

      // Elements and symbols do not have the "New" small-pictures dialog.
      await page
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /Pip the fox/ })
        .click();
      await expect(
        page.getByRole("button", { name: "New", exact: true }),
      ).toHaveCount(0);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("first-time scene style gate blocks submit until filled and remembers style after reload", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 5 },
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();

      // First time: asks how this scene is drawn; button disabled until filled.
      const styleField = page.locator("#g-style");
      await expect(styleField).toBeVisible();
      const makeBtn = page.getByRole("button", { name: "Make 4 versions" });
      await expect(makeBtn).toBeDisabled();

      // Fill subject without style -> still disabled, 0 submissions sent!
      await page.locator("#g-text").fill("A gold coin with a honeycomb on it");
      await expect(makeBtn).toBeDisabled();
      expect(studio.fakeMaker?.getStats().totalPromptPosts).toBe(0);

      // Tap style example -> fills textarea, editable, enables submit.
      await page
        .getByRole("button", { name: "Cartoon, dark outlines" })
        .click();
      await expect(styleField).toHaveValue(
        "Cartoon with dark outlines, bright even light, strong contrast.",
      );
      await expect(makeBtn).toBeEnabled();

      // Hold the queue with a gate (never a timer) so Stop is guaranteed while busy!
      studio.fakeMaker?.setQueueDepth(1);
      await makeBtn.click();
      await expect(
        page.getByRole("button", { name: "Stop", exact: true }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await expect(page.locator(".warnbox")).toContainText("Stopped.");
      studio.fakeMaker?.setQueueDepth(0);

      await page.reload();
      await openScenePanel(page);
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await expect(page.locator(".stl")).toContainText("Drawn like this scene");
      await expect(page.locator(".stl")).toContainText(
        "Cartoon with dark outlines",
      );
      await page
        .locator(".stl")
        .getByRole("button", { name: "Change" })
        .click();
      await expect(page.locator("#g-style")).toBeVisible();

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("audition and keep reuses the same canvas without jump and is one Undo step", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 5 },
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);

      const canvasHandle = await page
        .locator(".stage-canvas canvas")
        .elementHandle();

      // Gate after version 2 submits so we generate 2 versions cleanly without waiting on 4.
      studio.fakeMaker?.onGenerationSubmit((n) => {
        if (n === 2) studio.fakeMaker?.setQueueDepth(1);
      });

      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await page.locator("#g-name").fill("star turn");
      await page.locator("#g-text").fill("A golden star");
      await page.getByRole("button", { name: "Flat shapes" }).click();
      await page.getByRole("button", { name: "Make 4 versions" }).click();

      const cards = page.locator("button.cand");
      await expect(cards).toHaveCount(2, { timeout: 15_000 });
      await page.getByRole("button", { name: "Stop", exact: true }).click();
      await expect(page.locator(".warnbox")).toContainText("Stopped.");
      await expect(cards.first()).toContainText("8 pictures · adds ");
      await expect(cards.first()).toContainText("KB");

      // Pick and audition version 2 -> same canvas instance, zero new canvas!
      await cards.nth(1).click();
      await expect(cards.nth(1)).toHaveAttribute("aria-pressed", "true");
      const sameCanvas = await page
        .locator(".stage-canvas canvas")
        .evaluate((el, prev) => el === prev, canvasHandle);
      expect(sameCanvas).toBe(true);

      // Keep version 2 -> opens Frames panel with strip, same canvas, 1 Undo step!
      await page.getByRole("button", { name: "Use this version" }).click();
      await expect(page.locator(".details .panel-title h2")).toHaveText(
        "star turn",
      );
      await expect(page.locator(".frames-strip .frs > div")).toHaveCount(8);
      const sameCanvasAfterKeep = await page
        .locator(".stage-canvas canvas")
        .evaluate((el, prev) => el === prev, canvasHandle);
      expect(sameCanvasAfterKeep).toBe(true);

      await page.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(
        page.locator(".crow .clip", { hasText: "star turn" }),
      ).toHaveCount(0);
      await expect(page.locator(".top-bar .saved")).toHaveText("Saved");

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("turn failed version 3 retry submits once per click", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 0, failMode: "edge-version-3" },
    });
    const guard = attachConsoleGuard(page);
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await page
        .getByRole("navigation", { name: "Scene elements" })
        .getByRole("button", { name: /^The scene/ })
        .press("Enter");

      await page
        .getByRole("button", { name: "New", exact: true })
        .press("Enter");
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .press("Enter");
      await page.locator("#g-text").fill("A gold coin with a honeycomb on it");
      await page.getByRole("button", { name: "Soft painting" }).press("Enter");
      await page
        .getByRole("button", { name: "Make 4 versions" })
        .press("Enter");

      await expect(page.locator("button.cand")).toHaveCount(3);
      await expect(page.locator(".cand.fail")).toHaveCount(1);
      await expect(page.locator(".cand.fail")).toContainText("Didn’t work");
      await expect(page.locator(".cand.fail")).toContainText(
        "It was cut off at the edge.",
      );
      expect(studio.fakeMaker?.getStats().generationSubmissions.length).toBe(4);

      studio.fakeMaker?.setFailMode("none");
      await page
        .locator(".cand.fail")
        .getByRole("button", { name: "Try again" })
        .click();
      await expect(page.locator("button.cand")).toHaveCount(4);
      expect(studio.fakeMaker?.getStats().generationSubmissions.length).toBe(5);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  test("second tab sees busy immediately while another tab's run is held on a gate", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 5, queueDepth: 1 },
    });
    const guard = attachConsoleGuard(page);
    try {
      // Start another tab's run directly on the server (held in waiting-queue by queueDepth=1).
      const started = await page.request.post(
        `${studio.url}/picture-maker/start`,
        {
          headers: { origin: studio.url },
          data: {
            kind: "turn",
            clipName: "Coin turn",
            subject: "A gold coin with a honeycomb on it",
            style: "Soft painting",
          },
        },
      );
      expect(started.status()).toBe(200);
      const startBody = pmStartRespSchema.parse(
        JSON.parse(await started.text()),
      );
      const otherRunId = startBody.run?.runId ?? "";
      expect(otherRunId.length).toBeGreaterThan(0);

      // Second tab opens Make Frames while the other tab's run is held -> sees busy immediately!
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page.getByRole("button", { name: "New", exact: true }).click();
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .click();
      await expect(page.locator(".make-frames-panel")).toContainText(
        "Waiting for its turn",
      );
      await expect(page.locator(".make-frames-panel")).toContainText(
        "The picture maker is making something else",
      );

      await page.request.post(`${studio.url}/picture-maker/stop`, {
        headers: { origin: studio.url },
        data: { runId: otherRunId },
      });
      studio.fakeMaker?.setQueueDepth(0);

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });

  for (const [title, kind, finish] of [
    [
      "starts the pending turn after an older burst finishes on the server",
      "burst",
      "ready",
    ],
    [
      "preserves another tab's finished turn when a new turn is waiting",
      "turn",
      "ready",
    ],
    [
      "starts the pending turn after another tab discards its run",
      "turn",
      "discard",
    ],
  ] as const) {
    test(title, async ({ page }) => {
      const studio = await startSlice11Studio({
        game: "sample",
        fakeMakerOptions: { delayMs: 0, queueDepth: 1 },
      });
      try {
        await page.setViewportSize({ width: 1440, height: 900 });
        const startUrl = `${studio.url}/picture-maker/start`;
        let browserStarts = 0;
        page.on("request", (request) => {
          if (request.url() === startUrl && request.method() === "POST")
            browserStarts += 1;
        });
        let olderRunId = "";
        await page.route(
          startUrl,
          async (route) => {
            const older = await page.request.post(startUrl, {
              headers: { origin: studio.url },
              data: {
                kind,
                clipName: "Older pictures",
                subject: kind === "burst" ? "A splash of honey" : "A green gem",
                style: "Soft painting",
              },
            });
            expect(older.ok()).toBe(true);
            olderRunId =
              pmStartRespSchema.parse(await older.json()).run?.runId ?? "";
            expect(olderRunId).not.toBe("");
            await route.continue();
          },
          { times: 1 },
        );
        await page.goto(studio.url);
        await page
          .getByRole("navigation", { name: "Scene elements" })
          .getByRole("button", { name: /^The scene/ })
          .press("Enter");
        await page
          .getByRole("button", { name: "New", exact: true })
          .press("Enter");
        await page
          .getByRole("button", { name: /^Something that turns/ })
          .press("Enter");
        const subject = page.locator("#g-text");
        await subject.fill("A silver coin with a bee");
        await page
          .getByRole("button", { name: "Soft painting" })
          .press("Enter");
        const busy = page.waitForResponse(
          (res) => res.url() === startUrl && res.status() === 409,
        );
        await page
          .getByRole("button", { name: "Make 4 versions" })
          .press("Enter");
        await busy;
        await expect(
          page.getByRole("button", { name: "Waiting…" }),
        ).toBeDisabled();

        if (kind === "turn" && finish === "ready") {
          const make = page.getByRole("button", {
            name: "Make 4 versions",
            exact: true,
          });
          studio.fakeMaker?.setQueueDepth(0);
          await expect
            .poll(async () => browserStarts > 1 || (await make.isVisible()))
            .toBe(true);
          expect(
            browserStarts,
            "the waiting tab must not replace another tab’s finished turn",
          ).toBe(1);
          await expect(make).toBeEnabled();
          await expect(subject).toHaveValue("A silver coin with a bee");
          await expect(
            page.getByRole("button", { name: "Making…" }),
          ).toHaveCount(0);
          const state = z
            .looseObject({
              run: z.looseObject({
                runId: z.string(),
                status: z.string(),
                versions: z.array(z.looseObject({ status: z.string() })),
              }),
            })
            .parse(
              await (
                await page.request.get(`${studio.url}/picture-maker/state`)
              ).json(),
            );
          expect(state.run).toMatchObject({
            runId: olderRunId,
            status: "ready",
            versions: Array.from({ length: 4 }, () => ({ status: "ready" })),
          });
          expect(
            studio.fakeMaker?.getStats().generationSubmissions,
          ).toHaveLength(4);
          return;
        }

        const subsequentStart = page.waitForResponse(
          (res) => res.url() === startUrl && res.status() === 200,
        );
        if (finish === "discard") {
          const discarded = await page.request.post(
            `${studio.url}/picture-maker/discard`,
            {
              headers: { origin: studio.url },
              data: { runId: olderRunId },
            },
          );
          expect(discarded.ok()).toBe(true);
        }
        studio.fakeMaker?.setQueueDepth(0);
        const turn = pmStartRespSchema.parse(
          await (await subsequentStart).json(),
        );
        expect(turn.ok).toBe(true);
        await expect(subject).toHaveValue("A silver coin with a bee");
        await expect(page.locator("button.cand")).toHaveCount(4);
        expect(
          studio.fakeMaker
            ?.getStats()
            .generationSubmissions.filter((entry) => entry.jobKind === "turn"),
        ).toHaveLength(4);
      } finally {
        await studio.close();
      }
    });
  }

  for (const edited of [false, true]) {
    test(`a ${edited ? "typed" : "pristine"} form handles another tab's finished turn`, async ({
      page,
    }) => {
      const studio = await startSlice11Studio({
        game: "sample",
        fakeMakerOptions: { delayMs: 0, queueDepth: 1 },
      });
      const guard = attachConsoleGuard(page);
      try {
        const otherSubject = "A green gem";
        const started = await page.request.post(
          `${studio.url}/picture-maker/start`,
          {
            headers: { origin: studio.url },
            data: {
              kind: "turn",
              clipName: "Older pictures",
              subject: otherSubject,
              style: "Soft painting",
            },
          },
        );
        expect(started.ok()).toBe(true);
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.goto(studio.url);
        await openScenePanel(page);
        await page
          .getByRole("button", { name: "New", exact: true })
          .press("Enter");
        await page
          .getByRole("button", { name: /^Something that turns/ })
          .press("Enter");
        const waiting = page.getByRole("button", { name: "Waiting…" });
        await expect(waiting).toBeDisabled();
        const subject = page.locator("#g-text");
        const draft = "A silver coin with a bee";
        if (edited) await subject.fill(draft);
        studio.fakeMaker?.setQueueDepth(0);
        await expect(waiting).toHaveCount(0);
        expect(await subject.inputValue()).toBe(edited ? draft : otherSubject);
        await expect(page.locator("button.cand")).toHaveCount(edited ? 0 : 4);
        guard.assertClean();
      } finally {
        await studio.close();
      }
    });
  }

  test("Check again stays available when a replacement run is discarded while the picture maker is away", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 0 },
    });
    try {
      const startUrl = `${studio.url}/picture-maker/start`;
      const headers = { origin: studio.url };
      const data = {
        kind: "turn",
        clipName: "Coin turn",
        subject: "A gold coin",
        style: "Soft painting",
      };
      expect((await page.request.post(startUrl, { headers, data })).ok()).toBe(
        true,
      );
      await expect
        .poll(async () => {
          const response = await page.request.get(
            `${studio.url}/picture-maker/state`,
          );
          return z
            .looseObject({ run: z.looseObject({ status: z.string() }) })
            .parse(await response.json()).run.status;
        })
        .toBe("ready");
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await openScenePanel(page);
      await page
        .getByRole("button", { name: "New", exact: true })
        .press("Enter");
      await page
        .getByRole("button", { name: /^Something that turns/ })
        .press("Enter");
      await expect(page.locator("button.cand")).toHaveCount(4);
      let replacementId = "";
      await page.route(
        startUrl,
        async (route) => {
          studio.fakeMaker?.setQueueDepth(1);
          const replacement = await page.request.post(startUrl, {
            headers,
            data: { ...data, subject: "A green gem" },
          });
          expect(replacement.ok()).toBe(true);
          replacementId =
            pmStartRespSchema.parse(await replacement.json()).run?.runId ?? "";
          expect(replacementId).not.toBe("");
          await route.continue();
        },
        { times: 1 },
      );
      const busy = page.waitForResponse(
        (res) => res.url() === startUrl && res.status() === 409,
      );
      await page.getByRole("button", { name: "Make 4 more" }).press("Enter");
      await busy;
      await expect(
        page.getByRole("button", { name: "Waiting…" }),
      ).toBeDisabled();
      studio.fakeMaker?.setRawQueueBody("{}");
      const discarded = await page.request.post(
        `${studio.url}/picture-maker/discard`,
        {
          headers,
          data: { runId: replacementId },
        },
      );
      expect(discarded.ok()).toBe(true);
      const checkAgain = page.getByRole("button", { name: "Check again" });
      const restart = page.getByText(
        "The connection to the picture maker broke off.",
      );
      await expect(checkAgain.or(restart)).toBeVisible();
      expect(
        await restart.count(),
        "discarding a different run is not a restart",
      ).toBe(0);
      await expect(checkAgain).toBeEnabled();
      expect(
        await page.evaluate(() =>
          Object.keys(window.sessionStorage).filter((key) =>
            key.startsWith("animatica:pm-run:"),
          ),
        ),
      ).toEqual([]);
      studio.fakeMaker?.setRawQueueBody(null);
      studio.fakeMaker?.setQueueDepth(0);
      await checkAgain.press("Enter");
      await expect(
        page.getByRole("button", { name: "Make 4 versions" }),
      ).toBeEnabled();
    } finally {
      await studio.close();
    }
  });

  test("leaving and returning keeps the same gated run alive; server restart stops without resubmitting", async ({
    page,
  }) => {
    const studio = await startSlice11Studio({
      game: "sample",
      fakeMakerOptions: { delayMs: 0 },
    });
    const guard = attachConsoleGuard(page);
    const scene = page
      .getByRole("navigation", { name: "Scene elements" })
      .getByRole("button", { name: /^The scene/ });
    try {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(studio.url);
      await scene.press("Enter");

      studio.fakeMaker?.onGenerationSubmit((n) => {
        if (n === 1) studio.fakeMaker?.setQueueDepth(1);
      });

      await page
        .getByRole("button", { name: "New", exact: true })
        .press("Enter");
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .press("Enter");
      await page.locator("#g-text").fill("A gold coin with a honeycomb on it");
      await page.getByRole("button", { name: "Soft painting" }).press("Enter");
      await page
        .getByRole("button", { name: "Make 4 versions" })
        .press("Enter");
      await expect(page.locator("button.cand")).toHaveCount(1, {
        timeout: 15_000,
      });

      // Leave panel and come back -> same run is still alive!
      await page
        .getByRole("button", { name: "Back", exact: true })
        .press("Enter");
      await page
        .getByRole("button", { name: "New", exact: true })
        .press("Enter");
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .press("Enter");
      await expect(page.locator(".cands")).toBeVisible();

      // Step back so no active poll races the restart, restart server -> stopped without resubmitting!
      await page
        .getByRole("button", { name: "Back", exact: true })
        .press("Enter");
      const subsBeforeRestart =
        studio.fakeMaker?.getStats().generationSubmissions.length ?? 0;
      studio.fakeMaker?.setQueueDepth(0);
      await studio.restartServer();
      await page.reload();
      await scene.press("Enter");
      await page
        .getByRole("button", { name: "New", exact: true })
        .press("Enter");
      await page
        .getByRole("dialog", { name: "New clip for the scene" })
        .getByRole("button", { name: /^Something that turns/ })
        .press("Enter");
      await expect(page.locator(".make-frames-panel")).toContainText(
        "The connection to the picture maker broke off.",
      );
      expect(studio.fakeMaker?.getStats().generationSubmissions.length).toBe(
        subsBeforeRestart,
      );

      guard.assertClean();
    } finally {
      await studio.close();
    }
  });
});
