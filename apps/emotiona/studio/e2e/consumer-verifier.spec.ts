import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  PoolSampler,
  deriveSeedFromString,
  projectRoundTimeline,
  verifyArchive,
} from "../../../../libs/shared/emotiona-consumer/src/index";
import { linesAuthoringJson } from "../src/model/lines-draft";
import { prismClusters } from "../src/model/starters/prism-clusters";
import { feasibilityPlan } from "../src/runs/feasibility-client";
import { buildAllocationLedger } from "../src/model/lines-allocation";

test.use({ storageState: { cookies: [], origins: [] } });

const DESKTOP_VIEWPORT = { width: 1280, height: 800 } as const;
const PHONE_VIEWPORT = { width: 390, height: 844 } as const;

const V8_FIXTURE_PATH = resolve(
  import.meta.dirname,
  "../../../../libs/emotiona/export/tests/fixtures/run-v8-composed-per-bucket.tar",
);

function releaseOrigin(): string | null {
  const port = process.env.EMOTIONA_E2E_API_PORT;
  return port ? `http://127.0.0.1:${port}` : null;
}

function verifyUrl(): string {
  const origin = releaseOrigin();
  return origin ? `${origin}/verify` : "/verify";
}

async function exportPrismArchive(page: Page, owner: string): Promise<Buffer> {
  await page.goto("/");
  await page.getByLabel("Username").fill(owner);
  await page.getByLabel("Password").fill("test");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();
  const origin = new URL(page.url()).origin;
  const jobs = "/api/generation/jobs";
  const id = randomUUID().replaceAll("-", "");
  const headers = { Origin: origin };
  const admission = await page.request.post(jobs, {
    headers,
    data: {
      version: 1,
      driver: "lines-generation-v1",
      owner,
      id,
      draft: JSON.parse(linesAuthoringJson(prismClusters)) as unknown,
      plan: feasibilityPlan(buildAllocationLedger(prismClusters.targets)),
      settings: {
        seedPrefix: Array<number>(24).fill(0),
        seedBudget: 512,
        evidenceSeeds: 64,
        enumerationLimit: 10_000,
        maxRetained: 512,
        retentionPolicy: "per-bucket",
      },
    },
  });
  expect(admission.status(), await admission.text()).toBe(202);
  const path = `${jobs}/${id}`;
  await expect
    .poll(async () => (await page.request.get(`${path}/result`)).status(), {
      timeout: 30_000,
    })
    .toBe(200);
  const [input, result] = await Promise.all([
    page.request.get(`${path}/input`),
    page.request.get(`${path}/result`),
  ]);
  const packageId = randomUUID().replaceAll("-", "");
  const released = await page.request.post(`${path}/packages`, {
    headers,
    data: {
      owner,
      id: packageId,
      kind: "verified",
      inputDigest: input.headers()["etag"]?.slice(1, -1),
      resultDigest: result.headers()["etag"]?.slice(1, -1),
    },
  });
  expect(released.status(), await released.text()).toBe(201);
  const download = await page.request.get(`${path}/packages/${packageId}`);
  expect(download.ok()).toBe(true);
  return download.body();
}

test("plays Prism Clusters effects and cascade beats in the signed-out verifier", async ({
  browser,
  page,
  isMobile,
  baseURL,
}) => {
  test.setTimeout(75_000);
  const studio = await browser.newContext(baseURL ? { baseURL } : {});
  let bytes: Buffer;
  try {
    bytes = await exportPrismArchive(
      await studio.newPage(),
      isMobile ? "verifier-phone" : "verifier-desktop",
    );
  } finally {
    await studio.close();
  }

  const checked = verifyArchive(bytes);
  if (!checked.ok) throw new Error(checked.error.message);
  const { archive } = checked;
  const timelines = archive.pool.map((_, index) =>
    projectRoundTimeline(archive, index),
  );
  const sampler = new PoolSampler(archive);
  function seedFor(...operations: string[]) {
    for (let index = 0; index < 4096; index += 1) {
      const label = `prism-${index}`;
      const { poolIndex } = sampler.sampleBySeed(
        deriveSeedFromString(label),
        0,
      );
      const timeline = timelines[poolIndex]!;
      const actual = timeline.flatMap(
        (frame) => frame.transformation?.operation ?? [],
      );
      if (operations.every((operation, i) => actual[i] === operation))
        return { label, timeline };
    }
    throw new Error(`No deterministic draw for ${operations.join(", ")}`);
  }
  const mysteryRound = seedFor("mystery");
  const cascadeRound = seedFor("collect", "refill", "cascade");

  await page.setViewportSize(viewportForProject(isMobile));
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(verifyUrl(), { waitUntil: "networkidle" });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() !== "font") requests.push(request.url());
  });
  await page.getByLabel("Choose an Emotiona .tar archive").setInputFiles({
    name: "prism-clusters.tar",
    mimeType: "application/x-tar",
    buffer: bytes,
  });
  await page.getByRole("tab", { name: "Playtest" }).click();
  const speed = page.getByRole("group", { name: "Playback speed" });
  const spin = page.getByRole("button", { name: "Spin · 1×" });
  const cabinet = page.getByLabel("Playtest cabinet grid");
  const beat = page.locator(".verifier-beat");
  await expect(speed.getByRole("button", { name: "1×" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  async function setSeed(value: string, first = false) {
    if (isMobile)
      await page.getByRole("button", { name: "Seed", exact: true }).click();
    if (first)
      await page
        .getByRole("checkbox", { name: "Deterministic seed", exact: true })
        .check();
    await page.getByLabel("Deterministic seed value").fill(value);
    if (isMobile)
      await page.getByRole("button", { name: "Close details" }).click();
  }
  await setSeed(mysteryRound.label, true);
  const clockStart = new Date("2026-12-19T08:00:00Z");
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 10_000));
  await spin.click();
  await expect(beat).toHaveText("Initial Drop");
  await expect(
    cabinet.locator(".verifier-grid-track > .gm-anim-drop").first(),
  ).toBeAttached();
  await expect(
    page
      .locator(
        isMobile
          ? ".verifier-session-summary"
          : '[aria-label="Playtest session metrics"]',
      )
      .getByText("0", { exact: true }),
  ).toBeVisible();
  await page.clock.runFor(425);
  await expect(beat).toHaveText("Effect · Mystery Flip");
  await expect(cabinet.locator(".gm-anim-mystery").first()).toBeAttached();
  await page.keyboard.press("Space");
  await expect(beat).toHaveText("Settled");
  await setSeed(cascadeRound.label);
  await spin.click();
  for (const [duration, label, selector] of [
    [425, "Effect · Coin Collect", ".gm-anim-collect"],
    [520, "Effect · Refill", ".gm-anim-refill-glint"],
    [520, "Chain 1 · 1/3 Highlight", ".is-win"],
    [320, "Chain 1 · 2/3 Clear", ".gm-anim-clear"],
    [185, "Chain 1 · 3/3 Gravity Drop", ".gm-anim-drop"],
  ] as const) {
    await page.clock.runFor(duration);
    await expect(beat).toHaveText(label);
    await expect(cabinet.locator(selector).first()).toBeAttached();
  }
  await page.keyboard.press("Space");
  await expect(beat).toHaveText("Settled");
  await page.getByRole("button", { name: "Inspect in Replay" }).click();
  const cascade = cascadeRound.timeline.findIndex(
    (frame) => frame.transformation?.operation === "cascade",
  );
  const scrubber = page.getByLabel("Event timeline scrubber");
  await scrubber.fill(String(cascade - 1));
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await page.clock.runFor(450);
  await expect(scrubber).toHaveValue(String(cascade));
  await expect(
    page
      .getByLabel("Grid after transformation")
      .locator(".gm-anim-drop")
      .first(),
  ).toBeAttached();
  await page.getByRole("tab", { name: "Playtest" }).click();
  await speed.getByRole("button", { name: "2×" }).click();
  await spin.click();
  await expect(beat).toHaveText("Initial Drop");
  await speed.getByRole("button", { name: "Instant" }).click();
  await expect(beat).toHaveText("Settled");
  await expectNoHorizontalOverflow(page);
  expect(requests).toEqual([]);
});

function viewportForProject(isMobile: boolean) {
  return isMobile ? PHONE_VIEWPORT : DESKTOP_VIEWPORT;
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  expect(
    metrics.scrollWidth,
    `Horizontal overflow detected: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
  ).toBeLessThanOrEqual(metrics.innerWidth + 1);
}

test("serves /verify publicly without authentication on the Rust release server while keeping Studio gated", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(viewportForProject(isMobile));
  const origin = releaseOrigin();
  const targetVerify = verifyUrl();

  const response = await page.goto(targetVerify, { waitUntil: "networkidle" });
  expect(response).not.toBeNull();
  expect(response!.status()).toBe(200);
  await expect(
    page.getByRole("heading", { name: "Verify an Emotiona archive" }),
  ).toBeVisible();
  await expect(
    page.getByText(/Runs in this browser.*nothing is uploaded/i),
  ).toBeVisible();

  // Studio private routes and API stay strictly gated when unauthenticated.
  const privateRoot = origin ? `${origin}/` : "/";
  await page.goto(privateRoot);
  await expect(
    page.getByRole("heading", { name: "Sign in to Emotiona" }),
  ).toBeVisible();
  await expect(page.getByLabel("Username")).toBeVisible();

  const authCheck = await page.request.get(
    origin ? `${origin}/api/auth/me` : "/api/auth/me",
  );
  expect(authCheck.status()).toBe(401);
});

test("runs offline verification, Playtest, Round Replay, and Archive Files with zero network requests", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(viewportForProject(isMobile));
  await page.goto(verifyUrl(), { waitUntil: "networkidle" });
  await expect(
    page.getByRole("heading", { name: "Verify an Emotiona archive" }),
  ).toBeVisible();

  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const observedRequests: Array<{
    readonly url: string;
    readonly resourceType: string;
  }> = [];
  page.on("request", (request) => {
    observedRequests.push({
      url: request.url(),
      resourceType: request.resourceType(),
    });
  });

  await page.context().setOffline(true);

  // Load bundled Composed Features (v8) sample inline with zero network requests.
  await page.getByRole("button", { name: /Composed Features/i }).click();

  await expect(
    page.getByRole("heading", { name: "Every offline check passed" }),
  ).toBeVisible();

  const expectedStages = [
    "container",
    "digests",
    "canonicalJson",
    "identities",
    "distributionMath",
    "supplements",
    "eventLedger",
  ] as const;
  for (const stage of expectedStages) {
    await expect(
      page.locator(`[data-stage="${stage}"][data-status="pass"]`),
    ).toBeVisible();
  }

  const identities = page.getByLabel("Cryptographic identities");
  for (const [name, field] of [
    ["Math", "mathHash"],
    ["Payout plan", "planHash"],
    ["Run hash", "runHash"],
    ["Checkpoint", "checkpointSha256"],
  ] as const)
    await expect(identities.getByText(name, { exact: true })).toHaveAttribute(
      "title",
      field,
    );

  await page.getByRole("tab", { name: "Pool" }).click();
  await expect(
    page.getByRole("heading", { name: "Payout bands" }),
  ).toBeVisible();
  const payout = isMobile
    ? page.locator(".verifier-payouts .verifier-detail-row").last()
    : page.locator(".verifier-payout-select").last();
  await payout.click();
  await page.getByRole("button", { name: "Replay round #2" }).click();
  await expect(page.getByLabel("Event timeline scrubber")).toHaveValue("0");

  // Offline Playtest: run spins and verify metrics + cabinet render.
  await page.getByRole("tab", { name: "Playtest" }).click();
  await page.getByRole("button", { name: "Instant", exact: true }).click();
  const spinButton = page.getByRole("button", { name: "Spin · 1×" });
  await page
    .locator("body")
    .evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press("Space");
  await spinButton.click();
  await spinButton.click();

  if (isMobile)
    await page.getByRole("button", { name: "Open session" }).click();
  const metrics = page.getByLabel("Playtest session metrics");
  await expect(metrics.getByText("3", { exact: true })).toBeVisible();
  const details = isMobile
    ? page.getByRole("dialog", { name: "Session" })
    : page.getByRole("complementary", { name: "Section details" });
  await expect(details).toContainText(/%/u);
  if (isMobile)
    await details.getByRole("button", { name: "Close details" }).click();
  await expect(page.getByLabel("Playtest cabinet grid")).toBeVisible();
  await expect(
    page
      .getByLabel("Playtest cabinet grid")
      .locator(".verifier-grid-cell")
      .first(),
  ).toBeVisible();

  // Jump directly into Round Replay and step forward, back, and seek.
  await page.getByRole("button", { name: "Inspect in Replay" }).click();
  await expect(page.getByRole("tab", { name: "Round replay" })).toHaveAttribute(
    "aria-selected",
    "true",
  );

  const scrubber = page.getByLabel("Event timeline scrubber");
  await expect(scrubber).toBeVisible();
  await expect(scrubber).toHaveValue("0");

  await page.getByRole("button", { name: "Step Forward" }).click();
  await expect(scrubber).toHaveValue("1");

  await page.getByRole("button", { name: "Step Back" }).click();
  await expect(scrubber).toHaveValue("0");

  const maxStep = await scrubber.getAttribute("max");
  expect(Number(maxStep)).toBeGreaterThan(1);
  await scrubber.fill(maxStep!);
  await expect(scrubber).toHaveValue(maxStep!);
  await expect(page.locator("[data-replay-sequence]")).toHaveText(
    "seq #" + maxStep,
  );

  const sample = verifyArchive(readFileSync(V8_FIXTURE_PATH));
  if (!sample.ok) throw new Error(sample.error.message);
  const timelines = sample.archive.pool.map((_, index) =>
    projectRoundTimeline(sample.archive, index),
  );
  const featureRound = timelines.findIndex((frames) =>
    frames.some((frame) => frame.transformation?.operation === "carry-lock"),
  );
  expect(featureRound).toBeGreaterThanOrEqual(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  if (isMobile)
    await page.getByRole("button", { name: "Choose a round" }).click();
  await page
    .getByRole("combobox", { name: /^Round/u })
    .selectOption(String(featureRound));
  if (isMobile)
    await page.getByRole("button", { name: "Close details" }).click();
  for (const operation of ["carry-lock", "lock"]) {
    const index = timelines[featureRound]!.findIndex(
      (frame) => frame.transformation?.operation === operation,
    );
    expect(index).toBeGreaterThan(0);
    await scrubber.fill(String(index - 1));
    await page.getByRole("button", { name: "Step Forward" }).click();
    const held = page
      .getByLabel("Grid after transformation")
      .locator(".gm-anim-lock.gm-layer-barrier")
      .first();
    await expect(held).toBeVisible();
    await expect(held).toContainText("Hold");
    expect(
      await held.evaluate((tile) => ({
        hasKit: tile.closest("[data-symbol-frame]") !== null,
        lock: getComputedStyle(tile).getPropertyValue("--gm-lock-color").trim(),
        expand: getComputedStyle(tile)
          .getPropertyValue("--gm-expand-color")
          .trim(),
      })),
    ).toEqual({ hasKit: false, lock: "#ab97f8", expand: "#ab97f8" });
  }

  // Switch to Archive Files tab and inspect paginated pool.ndjson.
  await page.getByRole("tab", { name: "Files" }).click();
  const filesList = page.getByLabel("Verified archive files");
  await expect(filesList.getByText("manifest.json")).toBeVisible();
  await expect(filesList.getByText("pool.ndjson")).toBeVisible();
  await expect(filesList.getByText("events.ndjson")).toBeVisible();
  await filesList.getByText("pool.ndjson").click();
  await expect(page.getByText(/Records 1–/u)).toBeVisible();
  const fileDetails = isMobile
    ? page.getByRole("dialog", { name: "pool.ndjson" })
    : page.getByRole("complementary", { name: "Section details" });
  await expect(fileDetails.getByText("SHA-256", { exact: true })).toBeVisible();
  await expect(fileDetails.locator("pre")).toHaveCount(isMobile ? 1 : 0);
  if (!isMobile) {
    await expect(page.locator(".verifier-file-contents pre")).toBeVisible();
    const listBox = await filesList.boundingBox();
    const codeBox = await page.locator(".verifier-file-contents").boundingBox();
    expect(codeBox!.y).toBeGreaterThan(listBox!.y + listBox!.height);
  }

  expect(observedRequests).toEqual([]);
});

test("verifies uploaded valid v8 .tar and rejects tampered .tar with structured failure diagnostics", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(viewportForProject(isMobile));
  await page.goto(verifyUrl(), { waitUntil: "networkidle" });

  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  await page.context().setOffline(true);
  const fileInput = page.getByLabel("Choose an Emotiona .tar archive");

  // 1. Upload real Rust-generated v8 golden archive.
  await fileInput.setInputFiles(V8_FIXTURE_PATH);
  await expect(
    page.getByRole("heading", { name: "Every offline check passed" }),
  ).toBeVisible();
  await expect(page.getByRole("tab", { name: "Playtest" })).toBeEnabled();
  await expect(page.getByRole("tab", { name: "Round replay" })).toBeEnabled();

  // 2. Upload an in-memory tampered archive (flip a byte inside manifest.json).
  const validBytes = new Uint8Array(readFileSync(V8_FIXTURE_PATH));
  const tamperedBytes = Buffer.from(validBytes);
  tamperedBytes[512 + 24] = (tamperedBytes[512 + 24]! ^ 0xff) & 0xff;

  await fileInput.setInputFiles({
    name: "tampered.tar",
    mimeType: "application/x-tar",
    buffer: tamperedBytes,
  });

  await expect(
    page.getByRole("heading", { name: "Verification failed" }),
  ).toBeVisible();
  await expect(
    page.locator('[data-stage][data-status="fail"]').first(),
  ).toBeVisible();
  await expect(
    page.locator('.ui-status[data-status="skipped"]').first(),
  ).toBeVisible();
  const failedCheck = page.locator('[data-stage][data-status="fail"]').first();
  const reason = await failedCheck
    .locator(".verifier-check-row-message")
    .innerText();
  for (const [name, heading] of [
    ["Pool", "The pool can't be shown"],
    ["Round replay", "Rounds can't be replayed"],
    ["Playtest", "Playtest can't run"],
    ["Files", "The files can't be shown"],
  ] as const) {
    await page.getByRole("tab", { name, exact: true }).click();
    const panel = page.getByRole("tabpanel", { name, exact: true });
    await expect(panel.getByRole("heading", { name: heading })).toBeVisible();
    await expect(panel.getByText(reason, { exact: true })).toBeVisible();
    await expect(
      panel.locator(
        ".button-primary, .verifier-grid-cabinet, .verifier-detail-row",
      ),
    ).toHaveCount(0);
    await panel.getByRole("button", { name: "See the checks" }).click();
  }
  expect(requests).toEqual([]);
});

test("keeps a late archive image in view and explains an image decode error", async ({
  page,
  isMobile,
}) => {
  await page.setViewportSize(viewportForProject(isMobile));
  await page.goto(verifyUrl(), { waitUntil: "networkidle" });
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const requests: string[] = [];
  page.on("request", (request) => {
    if (!request.url().startsWith("blob:")) requests.push(request.url());
  });
  await page.context().setOffline(true);
  await page
    .getByLabel("Choose an Emotiona .tar archive")
    .setInputFiles(
      resolve(
        import.meta.dirname,
        "../../../../libs/emotiona/export/tests/fixtures/run-v9-visual-kit.tar",
      ),
    );
  await page.getByRole("tab", { name: "Files" }).click();

  const list = page.getByLabel("Verified archive files");
  const row = list.locator('button[title^="assets/"]').last();
  await row.focus();
  await page.keyboard.press("Enter");
  const image = page.locator(".verifier-asset-preview");
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBeGreaterThan(0);
  if (!isMobile) {
    expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(
      0,
    );
    const box = await image.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(DESKTOP_VIEWPORT.height);
  }

  await image.evaluate((node: HTMLImageElement) => {
    const invalid = URL.createObjectURL(
      new Blob(["invalid image"], { type: "image/png" }),
    );
    node.addEventListener("error", () => URL.revokeObjectURL(invalid), {
      once: true,
    });
    node.src = invalid;
  });
  const warning = page.getByRole("alert").filter({ hasText: "No picture" });
  await expect(
    warning.locator('.ui-status[data-status="failed"]'),
  ).toBeVisible();
  await expect(
    warning.getByText("This browser could not display the image."),
  ).toBeVisible();
  await expect(page.getByText("SHA-256", { exact: true })).toBeVisible();
  expect(requests).toEqual([]);
});

test("keeps the verifier within the viewport with 32px desktop controls and at least 44px phone targets", async ({
  page,
  isMobile,
}) => {
  async function expectControlHeight(
    locator: Locator,
    label: string,
    desktopHeight = 32,
  ) {
    const box = await locator.boundingBox();
    expect(box, `Expected bounding box for ${label}`).not.toBeNull();
    const height = expect(box!.height, `${label} height`);
    if (isMobile) height.toBeGreaterThanOrEqual(44);
    else height.toBeGreaterThanOrEqual(desktopHeight);
  }

  await page.setViewportSize(viewportForProject(isMobile));
  await page.goto(verifyUrl(), { waitUntil: "networkidle" });
  await expectNoHorizontalOverflow(page);

  await expectControlHeight(
    page.getByRole("button", { name: "Choose file" }),
    "Choose file button",
  );
  await expectControlHeight(
    page.locator(".verifier-signin-link"),
    "Sign in link",
  );

  const sampleButtons = page.locator(".verifier-sample-card");
  const sampleCount = await sampleButtons.count();
  expect(sampleCount).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < sampleCount; i += 1) {
    const box = await sampleButtons.nth(i).boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(isMobile ? 56 : 52);
  }

  await page.getByRole("button", { name: /Composed Features/i }).click();
  await expect(
    page.getByRole("heading", { name: "Every offline check passed" }),
  ).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await expectControlHeight(
    page.getByRole("button", { name: "Load another" }),
    "Load another button",
  );
  await expectControlHeight(
    page.getByRole("button", { name: "Clear" }),
    "Clear button",
  );

  const sectionTablist = page.getByRole("tablist", {
    name: "Verifier sections",
  });
  const sectionTabs = sectionTablist.getByRole("tab");
  await expect(sectionTabs).toHaveCount(5);
  if (isMobile) {
    for (let i = 0; i < 5; i += 1) {
      await expectControlHeight(sectionTabs.nth(i), `section tab #${i}`);
    }
    await page.getByRole("button", { name: /Event Ledger/i }).click();
    const sheet = page.getByRole("dialog", { name: "Event Ledger" });
    await expect(sheet).toBeVisible();
    await expectControlHeight(
      sheet.getByRole("tab", { name: "Check" }),
      "Phone sheet Check tab",
    );
    await expectControlHeight(
      sheet.getByRole("tab", { name: "Scope" }),
      "Phone sheet Scope tab",
    );
    await expectControlHeight(
      sheet.getByRole("button", { name: "Close details" }),
      "Phone sheet Close details button",
    );
    await sheet.getByRole("button", { name: "Close details" }).click();
    await expect(sheet).toBeHidden();
  } else {
    await expectControlHeight(sectionTablist, "Verifier sections control");
  }

  await page.getByRole("tab", { name: "Playtest" }).click();
  await expectNoHorizontalOverflow(page);
  const spinButton = page.getByRole("button", { name: "Spin · 1×" });
  await expectControlHeight(spinButton, "Spin button");
  for (const speed of ["1×", "2×", "Instant"]) {
    await expectControlHeight(
      page.getByRole("button", { name: speed, exact: true }),
      speed,
      26,
    );
  }
  await spinButton.click();
  await expectNoHorizontalOverflow(page);

  const inspectReplayBtn = page.getByRole("button", {
    name: "Inspect in Replay",
  });
  await expectControlHeight(inspectReplayBtn, "Inspect in Replay button");
  await inspectReplayBtn.click();
  await expectNoHorizontalOverflow(page);

  for (const label of ["Play", "Step Back", "Step Forward", "Restart"]) {
    await expectControlHeight(
      page.getByRole("button", { name: label, exact: true }),
      `Replay control ${label}`,
    );
  }
  if (isMobile) {
    await expectControlHeight(
      page.getByRole("button", { name: "Event", exact: true }),
      "Event details button",
    );
    await page.getByRole("button", { name: "Event", exact: true }).click();
    await expectControlHeight(
      page.getByRole("button", { name: "Raw event" }),
      "Raw event control",
    );
  } else {
    await expect(page.getByRole("tab", { name: "Raw event" })).toBeVisible();
  }
});

test("navigates from signed-in Studio Export Open Offline Verifier handoff link to /verify", async ({
  page,
  isMobile,
}, info) => {
  await page.setViewportSize(viewportForProject(isMobile));
  const account =
    info.project.name === "desktop" ? "verifier-desktop" : "verifier-phone";

  await page.goto("/");
  await page.getByLabel("Username").fill(account);
  await page.getByLabel("Password").fill("test");
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Your games", exact: true }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Start Pocket Lines", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Studio stages" })
    .getByRole("button", { name: "Export", exact: true })
    .click();

  const verifierLink = page.getByRole("link", {
    name: "Open Offline Verifier",
  });
  await expect(verifierLink).toBeVisible();
  await expect(verifierLink).toHaveAttribute("href", "/verify");
  await expect(verifierLink).toHaveAttribute("target", "_blank");

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    verifierLink.click(),
  ]);
  await expect(popup).toHaveURL(/\/verify$/u);
  await expect(
    popup.getByRole("heading", { name: "Verify an Emotiona archive" }),
  ).toBeVisible();
  await popup.close();
});
