
import path from "node:path";
import { expect, test } from "@playwright/test";
import { serveSite } from "../scripts/static-site.ts";

let site: Awaited<ReturnType<typeof serveSite>>;
const CLIP = "/clips/emotiona.mp4";

test.beforeAll(async () => {
  site = await serveSite(path.join(import.meta.dirname, "../site"));
});

test.afterAll(async () => {
  await site.stop();
});

for (const behavior of ["autoplay", "refused", "pending"] as const) {
  test("metadata waits for play: " + behavior, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript((first) => {
      document.addEventListener("DOMContentLoaded", () => {
        const video = document.querySelector("video");
        if (!video) throw new Error("Missing media element");
        const nativeReadyState = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "readyState")?.get?.bind(video);
        if (!nativeReadyState) throw new Error("Missing media readyState");
        const play = video.play.bind(video);
        let allowed = false;
        let calls = 0;
        const button = document.querySelector(".pause");
        const events = new Set<string>();
        Object.defineProperty(video, "readyState", {
          get: (): unknown => allowed ? nativeReadyState() : 0,
        });
        for (const kind of ["loadedmetadata", "loadeddata"]) {
          video.addEventListener(kind, (event) => {
            if (allowed) return;
            events.add(kind);
            event.stopImmediatePropagation();
          }, { capture: true });
        }
        video.play = () => {
          calls += 1;
          video.dataset.playCalls = String(calls);
          if (calls === 1) {
            if (first === "refused") return Promise.reject(new DOMException("Blocked", "NotAllowedError"));
            if (first === "pending") return new Promise<void>((_, reject) => {
              document.addEventListener("reject-first-play", () => {
                reject(new DOMException("Late refusal", "NotAllowedError"));
              }, { once: true });
            });
          }
          video.dataset.playInPress = String(window.event?.type === "click" && window.event.target === button);
          video.dataset.readyAtPlay = String(video.readyState);
          video.dataset.posterAtPlay = String(!video.classList.contains("painted"));
          allowed = true;
          queueMicrotask(() => {
            for (const kind of events) video.dispatchEvent(new Event(kind));
            events.clear();
          });
          return play();
        };
      });
    }, behavior);

    await page.goto(site.url + "/emotiona");
    const video = page.locator("video");
    await expect(video).toHaveAttribute("data-play-calls", "1");
    if (behavior !== "autoplay") {
      if (behavior === "pending") await page.getByRole("button", { name: "Pause" }).click();
      const start = page.getByRole("button", { name: "Play" });
      await expect(start).toBeVisible();
      await expect(video).toHaveJSProperty("paused", true);
      await expect(video).not.toHaveClass("painted");
      await start.click();
      await expect(video).toHaveAttribute("data-play-calls", "2");
      await expect(video).toHaveAttribute("data-play-in-press", "true");
    }
    await expect(video).toHaveAttribute("data-ready-at-play", "0");
    await expect(video).toHaveAttribute("data-poster-at-play", "true");
    await expect(video).toHaveClass("painted");
    if (behavior === "pending") await page.evaluate(() => document.dispatchEvent(new Event("reject-first-play")));
    await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
    await expect(video).toHaveJSProperty("paused", false);
    await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement ? element.currentTime : -1))
      .toBeGreaterThanOrEqual(3);

    await page.getByRole("tab").nth(2).click();
    await expect(page.locator(".cap strong")).toHaveText("Genetic math search");
    await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement ? element.currentTime : -1))
      .toBeGreaterThanOrEqual(10.4);
  });
}

test("home and reduced motion defer clips, then every tab seeks from one full response", async ({ page, browserName }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const before = site.clips.length;
  await page.goto(site.url);
  expect(site.clips.slice(before)).toEqual([]);
  await page.locator(".card").first().click();
  await expect(page).toHaveURL(site.url + "/emotiona");
  const video = page.locator("video");
  await expect(video).not.toHaveAttribute("src");
  expect(site.clips.slice(before)).toEqual([]);

  const tabs = page.getByRole("tab");
  const response = page.waitForResponse((item) => item.url().endsWith(CLIP));
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".cap strong")).toHaveText("Live payout targets");
  expect((await response).status()).toBe(200);
  await expect(video).toHaveAttribute("src", /^blob:/);
  if (browserName === "webkit" && process.platform === "win32") {
    await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement &&
      (element.classList.contains("painted") || element.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED),
    )).toBe(true);
    if (await video.evaluate((element) => element instanceof HTMLVideoElement &&
      element.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED)) {
      const limitation = "Windows WebKit rejected the MP4 blob URL with MEDIA_ERR_SRC_NOT_SUPPORTED.";
      test.info().annotations.push({ type: "media", description: limitation });
      console.log(limitation);
      await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
      await expect(page.locator(".screen")).toHaveCSS("--poster", /\/posters\/emotiona\.jpg/);
      expect(site.clips.slice(before)).toEqual([CLIP]);
      return;
    }
  }
  await expect(video).toHaveClass("painted");

  for (let index = 0; index < await tabs.count(); index += 1) {
    await tabs.nth(index).click();
    await expect(tabs.nth(index)).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement && !element.seeking ? element.currentTime : -1))
      .toBeCloseTo(index * 5.2 + 4.6, 1);
    await expect(video).toHaveJSProperty("paused", true);
  }
  await tabs.last().press("ArrowRight");
  await expect(tabs.first()).toBeFocused();
  await expect(tabs.first()).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(video).toHaveJSProperty("paused", false);
  expect(site.clips.slice(before)).toEqual([CLIP]);
});

test("playback starts on the poster frame and stops on scroll, hidden tab and preference change", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium exercises frame paint and visibility instrumentation.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    const requestFrame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => {
      if (callback.name === "loop") {
        document.documentElement.dataset.playerFrames = String(Number(document.documentElement.dataset.playerFrames ?? 0) + 1);
      }
      return requestFrame(callback);
    };
    addEventListener("DOMContentLoaded", () => {
      const video = document.querySelector("video");
      video?.addEventListener("playing", () => {
        document.documentElement.dataset.firstTime ??= String(video.currentTime);
      });
    });
  });
  await page.goto(site.url + "/emotiona");
  const video = page.locator("video");
  await expect(video).toHaveClass("painted");
  await expect(video).toHaveJSProperty("paused", false);
  const start = Number(await page.locator("html").getAttribute("data-first-time"));
  expect(start).toBeGreaterThanOrEqual(3);
  expect(start).toBeLessThan(3.2);

  await page.locator("#access").scrollIntoViewIfNeeded();
  await expect(video).toHaveJSProperty("paused", true);
  await video.scrollIntoViewIfNeeded();
  await expect(video).toHaveJSProperty("paused", false);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(video).toHaveJSProperty("paused", true);
  const frameCounts = await page.evaluate(async () => {
    const before = document.documentElement.dataset.playerFrames;
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    return [before, document.documentElement.dataset.playerFrames];
  });
  expect(frameCounts[1]).toBe(frameCounts[0]);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(video).toHaveJSProperty("paused", false);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(video).toHaveJSProperty("paused", true);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(video).toHaveJSProperty("paused", false);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.locator("#access").scrollIntoViewIfNeeded();
  await video.scrollIntoViewIfNeeded();
  await expect(video).toHaveJSProperty("paused", true);
});

test("selections made during loading survive, fetch retries and play retries reuse the clip", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium exercises the injected failure cases.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const video = document.querySelector("video");
      if (!video) return;
      const play = video.play.bind(video);
      video.play = () => {
        video.play = play;
        return Promise.reject(new DOMException("Blocked for test", "NotAllowedError"));
      };
    });
  });

  const before = site.clips.length;
  let release = () => {};
  const delayed = new Promise<void>((ready) => { release = ready; });
  let tries = 0;
  await page.route("**" + CLIP, async (route) => {
    tries += 1;
    if (tries === 1) await route.abort();
    else {
      await delayed;
      await route.continue();
    }
  });
  await page.goto(site.url + "/emotiona");
  const video = page.locator("video");
  const play = page.getByRole("button", { name: "Play" });
  await play.click();
  await expect(play).toBeVisible();
  await expect(video).not.toHaveAttribute("src");

  await play.click();
  await page.getByRole("tab").nth(3).click();
  await expect(page.locator(".cap strong")).toHaveText("Rust seed pool search");
  await expect(video).not.toHaveAttribute("src");
  release();
  await expect(video).toHaveClass("painted");
  await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement ? element.currentTime : -1))
    .toBeCloseTo(3 * 5.2 + 4.6, 1);

  await play.click();
  await expect(play).toBeVisible(); // The first actual play call was refused.
  await expect(video).toHaveJSProperty("paused", true);
  await play.click();
  await expect(video).toHaveJSProperty("paused", false);
  expect(site.clips.slice(before)).toEqual([CLIP]);
});

test("pagehide aborts an in-flight load and ignores stale bytes before restoration", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium exercises lifecycle events with an injected stale response.");
  await page.addInitScript(() => {
    const fetchClip = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      if (typeof input !== "string" || !input.endsWith(".mp4")) return fetchClip(input, init);
      const root = document.documentElement;
      const count = Number(root.dataset.clipFetches ?? 0) + 1;
      root.dataset.clipFetches = String(count);
      init?.signal?.addEventListener("abort", () => { root.dataset.clipAborted = "true"; });
      // Deliberately ignore cancellation to exercise a late response.
      return fetchClip(input);
    };
  });
  let release = () => {};
  const held = new Promise<void>((ready) => { release = ready; });
  let first = true;
  await page.route("**" + CLIP, async (route) => {
    if (first) {
      first = false;
      await held;
    }
    await route.continue();
  });
  await page.goto(site.url + "/emotiona");
  await expect(page.locator("html")).toHaveAttribute("data-clip-fetches", "1");
  const old = page.waitForResponse((item) => item.url().endsWith(CLIP));
  await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  await expect(page.locator("html")).toHaveAttribute("data-clip-aborted", "true");
  release();
  await (await old).finished();
  await expect(page.locator("video")).not.toHaveAttribute("src");

  await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await expect(page.locator("html")).toHaveAttribute("data-clip-fetches", "2");
  await expect(page.locator("video")).toHaveJSProperty("paused", false);
  const url = await page.locator("video").getAttribute("src");
  await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  await expect(page.locator("video")).not.toHaveAttribute("src");
  expect(await page.evaluate(async (blob) => {
    if (!blob) throw new Error("Missing object URL");
    try {
      await fetch(blob);
      return false;
    } catch {
      return true;
    }
  }, url)).toBe(true);
});

test("probe WebKit plain video with a full-file response", async ({ page, browserName }) => {
  test.skip(browserName !== "webkit", "WebKit range behavior is checked locally.");
  const partial = await page.request.get(site.url + CLIP, { headers: { Range: "bytes=0-1" } });
  expect(partial.status()).toBe(200);
  expect(partial.headers()["content-range"]).toBeUndefined();
  expect((await partial.body()).byteLength).toBeGreaterThan(2);
  await page.goto(site.url);
  const outcome = await page.evaluate(async (source) => {
    const video = document.createElement("video");
    if (!video.canPlayType('video/mp4; codecs="avc1.64001F"')) return "H.264 unavailable";
    video.muted = true;
    document.body.append(video);
    video.src = source;
    try {
      await video.play();
      return "played";
    } catch {
      return "rejected";
    } finally {
      video.remove();
    }
  }, CLIP);
  console.log("WebKit plain video against the no-range server: " + outcome);
  test.info().annotations.push({ type: "plain video", description: outcome });
});
