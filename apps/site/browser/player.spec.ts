
import path from "node:path";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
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
  test("metadata waits for play: " + behavior, async ({ page, browserName }) => {
    test.skip(browserName === "webkit" && process.platform === "win32", "Windows WebKit cannot play MP4 blob URLs.");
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


test("reveals a late first frame and a decoded zero-time tab without frame callbacks", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Instruments media frames in Chromium.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    if (location.search) {
      Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", { value: undefined });
      document.addEventListener("loadeddata", (event) => {
        if (event.target instanceof HTMLVideoElement) event.target.dataset.decoded = "true";
      }, { capture: true });
      document.addEventListener("seeked", (event) => {
        if (event.target instanceof HTMLVideoElement) event.stopImmediatePropagation();
      }, { capture: true });
      return;
    }
    document.addEventListener("DOMContentLoaded", () => {
      const video = document.querySelector("video");
      if (!video) return;
      const frame = video.requestVideoFrameCallback.bind(video);
      video.requestVideoFrameCallback = (callback) => frame((now, data) => {
        callback(now, { ...data, mediaTime: Math.max(3.3, data.mediaTime) });
      });
    });
  });
  await page.goto(site.url + "/emotiona");
  await page.getByRole("button", { name: "Play" }).click();
  await expect.soft(page.locator("video")).toHaveClass("painted", { timeout: 1800 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  let release = () => {};
  const held = new Promise<void>((ready) => { release = ready; });
  await page.route("**" + CLIP, async (route) => {
    await held;
    await route.continue();
  });
  try {
    await page.goto(site.url + "/emotiona?fallback");
    await page.getByRole("tab").first().click();
    await page.locator("#access").scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise<void>((done) => {
      const screen = document.querySelector(".screen");
      if (!screen) throw new Error("Missing screen");
      const observer = new IntersectionObserver(([entry]) => {
        if (entry?.isIntersecting) return;
        observer.disconnect();
        done();
      });
      observer.observe(screen);
    }));
  } finally {
    release();
  }
  const video = page.locator("video");
  await expect(video).toHaveAttribute("data-decoded", "true");
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(video).not.toHaveClass("painted");
  await video.scrollIntoViewIfNeeded();
  await expect(video).toHaveClass("painted");
});

test("restores autoplay after a tab selection but preserves a visitor pause", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Exercises live motion preferences in Chromium.");
  await page.goto(site.url + "/emotiona");
  const video = page.locator("video");
  await expect(video).toHaveClass("painted");
  await page.getByRole("tab").nth(1).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(video).toHaveJSProperty("paused", true);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(video).toHaveJSProperty("paused", false);
  await page.getByRole("button", { name: "Pause" }).click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
  await expect(video).toHaveJSProperty("paused", true);
});

test("media error releases the clip and retries the selected reduced-motion frame", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Injects a recoverable media error in Chromium.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(site.url + "/emotiona");
  await page.getByRole("tab").nth(1).click();
  const video = page.locator("video");
  await expect(video).toHaveClass("painted");
  await video.evaluate((element) => element.dispatchEvent(new Event("error")));
  await expect(video).not.toHaveAttribute("src");
  await expect(video).not.toHaveClass("painted");
  await page.getByRole("button", { name: "Play" }).click();
  await expect(video).toHaveClass("painted");
  await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement ? element.currentTime : -1))
    .toBeGreaterThanOrEqual(9.75);
});


test("the head enables the carousel before a streamed page finishes", async ({ page }) => {
  const html = await readFile(path.join(import.meta.dirname, "../site/emotiona.html"), "utf8");
  const cut = html.indexOf('<section class="cta" id="access">') + '<section class="cta" id="access">'.length;
  let finish = () => {};
  const server = createServer((request, response) => {
    if (request.url !== "/emotiona") {
      response.writeHead(302, { Location: site.url + request.url }).end();
      return;
    }
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.write(html.slice(0, cut));
    finish = () => { response.end(html.slice(cut)); };
  });
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing stream URL");
    await page.goto("http://127.0.0.1:" + address.port + "/emotiona", { waitUntil: "commit" });
    await page.locator("#access").waitFor({ state: "attached" });
    await expect(page.locator("html")).toHaveClass("js");
    await expect(page.locator(".plain")).toBeHidden();
    expect(await page.evaluate(() => document.readyState)).toBe("loading");
  } finally {
    finish();
    await new Promise<void>((done) => { server.close(() => done()); server.closeAllConnections(); });
  }
});

test("each page has its approved SVG icon and both PNG icons", async ({ page }) => {
  for (const [route, mark] of [
    ["/", "slotbench-mark"], ["/emotiona", "emotiona-mark"], ["/scenaria", "scenaria-icon"],
    ["/animatica", "animatica-mark"], ["/mechanaria", "mechanaria-mark"],
  ]) {
    await page.goto(site.url + route);
    await expect(page.locator('link[rel="icon"][type="image/svg+xml"]')).toHaveAttribute("href", "/assets/" + mark + ".svg");
    await expect(page.locator('link[rel="icon"][type="image/png"]')).toHaveAttribute("href", "/assets/slotbench-mark-32.png");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "/assets/slotbench-mark-180.png");
  }
});

test("a different origin with a product path does not count as returning", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(document, "referrer", { value: "https://example.com/emotiona" });
  });
  await page.goto(site.url);
  await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(page.locator("html")).not.toHaveClass(/returned/);
});

for (const size of [
  { name: "wide", viewport: { width: 1440, height: 900 }, clip: "/clips/emotiona.mp4", poster: "/posters/emotiona.jpg" },
  { name: "phone", viewport: { width: 390, height: 844 }, clip: "/clips/emotiona-phone.mp4", poster: "/posters/emotiona-phone.jpg" },
] as const) {
  test(`home and reduced motion defer clips, then every tab seeks from one full response (${size.name})`, async ({ page, browserName }) => {
    await page.setViewportSize(size.viewport);
    if (browserName === "webkit" && process.platform === "win32") {
      await page.addInitScript(() => document.addEventListener("error", (event) => {
        if (event.target instanceof HTMLVideoElement && event.target.error) {
          event.target.dataset.mediaError = String(event.target.error.code);
        }
      }, { capture: true }));
    }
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
    const response = page.waitForResponse((item) => item.url().endsWith(size.clip));
    await tabs.nth(1).click();
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(".cap strong")).toHaveText("Live payout targets");
    expect((await response).status()).toBe(200);
    if (browserName === "webkit" && process.platform === "win32") {
      await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement &&
        (element.classList.contains("painted") || element.dataset.mediaError === "4"),
      )).toBe(true);
      if (await video.getAttribute("data-media-error") === "4") {
        const limitation = "Windows WebKit rejected the MP4 blob URL with MEDIA_ERR_SRC_NOT_SUPPORTED.";
        test.info().annotations.push({ type: "media", description: limitation });
        console.log(limitation);
        await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
        await expect(page.locator(".screen .poster img")).toHaveJSProperty("currentSrc", site.url + size.poster);
        expect(site.clips.slice(before)).toEqual([size.clip]);
        return;
      }
    }
    await expect(video).toHaveAttribute("src", /^blob:/);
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
    expect(site.clips.slice(before)).toEqual([size.clip]);
  });

  test(`playback starts on the poster frame and stops on scroll, hidden tab and preference change (${size.name})`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Chromium exercises frame paint and visibility instrumentation.");
    await page.setViewportSize(size.viewport);
    await page.addInitScript(() => {
      const requestFrame = window.requestAnimationFrame.bind(window);
      let requests = 0;
      window.requestAnimationFrame = (callback) => {
        requests += 1;
        return requestFrame(callback);
      };
      document.addEventListener("sample-frames", () => {
        const before = requests;
        requestFrame(() => requestFrame(() => {
          document.documentElement.dataset.sampledFrames = String(requests - before);
        }));
      });
      const descriptor = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, "matches");
      if (descriptor?.get) {
        let reads = 0;
        Object.defineProperty(MediaQueryList.prototype, "matches", {
          configurable: true,
          get(this: MediaQueryList) {
            if (this.media.includes("prefers-reduced-motion")) {
              reads += 1;
              document.documentElement.dataset.motionReads = String(reads);
            }
            return Boolean(descriptor.get?.call(this));
          },
        });
      }
      addEventListener("DOMContentLoaded", () => {
        const video = document.querySelector("video");
        video?.addEventListener("playing", () => {
          document.documentElement.dataset.firstTime ??= String(video.currentTime);
        });
      });
    });
    await page.goto(site.url + "/emotiona");
    const video = page.locator("video");
    const sampleFrames = async () => {
      await page.evaluate(() => {
        delete document.documentElement.dataset.sampledFrames;
        document.dispatchEvent(new Event("sample-frames"));
      });
      const root = page.locator("html");
      await expect(root).toHaveAttribute("data-sampled-frames", /^\d+$/);
      return Number(await root.getAttribute("data-sampled-frames"));
    };
    await expect(video).toHaveClass("painted");
    await expect(video).toHaveJSProperty("paused", false);
    expect(await sampleFrames()).toBeGreaterThan(0);
    const start = Number(await page.locator("html").getAttribute("data-first-time"));
    expect(start).toBeGreaterThanOrEqual(3);
    expect(start).toBeLessThan(3.2);

    await page.locator("#access").scrollIntoViewIfNeeded();
    await expect(video).toHaveJSProperty("paused", true);
    expect(await sampleFrames()).toBe(0);
    await video.scrollIntoViewIfNeeded();
    await expect(video).toHaveJSProperty("paused", false);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: true });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(video).toHaveJSProperty("paused", true);
    expect(await sampleFrames()).toBe(0);
    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", { configurable: true, value: false });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(video).toHaveJSProperty("paused", false);
    const resumedAt = await video.evaluate((element) => element instanceof HTMLVideoElement ? element.currentTime : 0);
    await expect.poll(() => video.evaluate((element) => element instanceof HTMLVideoElement ? element.currentTime : 0))
      .toBeGreaterThanOrEqual(resumedAt + 0.3);
    // Chromium can drop the change event when the setting is read on every frame.
    const readsBefore = await page.locator("html").getAttribute("data-motion-reads");
    expect(readsBefore).not.toBeNull();
    expect(await sampleFrames()).toBeGreaterThan(0);
    expect(await page.locator("html").getAttribute("data-motion-reads")).toBe(readsBefore);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(video).toHaveJSProperty("paused", true);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(video).toHaveJSProperty("paused", false);
    await page.getByRole("button", { name: "Pause" }).click();
    await expect(video).toHaveJSProperty("paused", true);
    expect(await sampleFrames()).toBe(0);
    await page.locator("#access").scrollIntoViewIfNeeded();
    await video.scrollIntoViewIfNeeded();
    await expect(video).toHaveJSProperty("paused", true);
  });

  test(`pagehide aborts an in-flight load and ignores stale bytes before restoration (${size.name})`, async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Chromium exercises lifecycle events with an injected stale response.");
    await page.setViewportSize(size.viewport);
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
    await page.route("**" + size.clip, async (route) => {
      if (first) {
        first = false;
        await held;
      }
      await route.continue();
    });
    await page.goto(site.url + "/emotiona");
    await expect(page.locator("html")).toHaveAttribute("data-clip-fetches", "1");
    const old = page.waitForResponse((item) => item.url().endsWith(size.clip));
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
}

test("phone requests only phone assets, wide requests only wide assets, and rotating fetches no second clip", async ({ page, browserName }) => {
  test.skip(browserName === "webkit" && process.platform === "win32", "Windows WebKit cannot play MP4 blob URLs.");
  for (const scenario of [
    {
      name: "phone",
      initial: { width: 390, height: 844 },
      rotated: { width: 844, height: 390 },
      expectedClip: "/clips/emotiona-phone.mp4",
      expectedPoster: "/posters/emotiona-phone.jpg",
      unexpectedClip: "/clips/emotiona.mp4",
      unexpectedPoster: "/posters/emotiona.jpg",
    },
    {
      name: "wide",
      initial: { width: 1440, height: 900 },
      rotated: { width: 390, height: 844 },
      expectedClip: "/clips/emotiona.mp4",
      expectedPoster: "/posters/emotiona.jpg",
      unexpectedClip: "/clips/emotiona-phone.mp4",
      unexpectedPoster: "/posters/emotiona-phone.jpg",
    },
  ] as const) {
    const mediaRequests: string[] = [];
    const onRequest = (request: import("@playwright/test").Request) => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.endsWith(".mp4") || pathname.endsWith(".jpg")) mediaRequests.push(pathname);
    };
    page.on("request", onRequest);
    await page.setViewportSize(scenario.initial);
    await page.goto(site.url + "/emotiona");
    await expect(page.locator("video")).toHaveClass("painted");
    expect(mediaRequests, `${scenario.name} initial requests`).toContain(scenario.expectedPoster);
    expect(mediaRequests, `${scenario.name} initial requests`).toContain(scenario.expectedClip);
    expect(mediaRequests, `${scenario.name} initial requests`).not.toContain(scenario.unexpectedPoster);
    expect(mediaRequests, `${scenario.name} initial requests`).not.toContain(scenario.unexpectedClip);

    const clipRequestsBeforeTurn = mediaRequests.filter((item) => item.endsWith(".mp4")).length;
    expect(clipRequestsBeforeTurn).toBe(1);

    await page.setViewportSize(scenario.rotated);
    await page.getByRole("tab").nth(2).click();
    await expect(page.locator(".cap strong")).toHaveText("Genetic math search");
    await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    const clipRequestsAfterTurn = mediaRequests.filter((item) => item.endsWith(".mp4"));
    expect(clipRequestsAfterTurn).toEqual([scenario.expectedClip]);
    page.off("request", onRequest);
  }
});

test("home page requests teaser poster plus phone card posters at 390 and wide card posters at 1440", async ({ page }) => {
  for (const [width, suffix] of [[390, "-phone.jpg"], [1440, ".jpg"]] as const) {
    const posters: string[] = [];
    const onRequest = (request: import("@playwright/test").Request) => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.startsWith("/posters/")) posters.push(pathname);
    };
    await page.goto("about:blank");
    await page.setViewportSize({ width, height: 900 });
    page.on("request", onRequest);
    await page.goto(site.url + "/");
    await expect(page.locator(".card .pic")).toHaveCount(4);
    await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode())));
    page.off("request", onRequest);
    expect(posters.sort()).toEqual(
      [...["animatica", "emotiona", "mechanaria", "scenaria"].map((id) => `/posters/${id}${suffix}`), "/posters/teaser.jpg"].sort(),
    );
  }
});

test("turning before first load picks the new size; turning after keeps the choice across retry and restore, and poster stays visible", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Chromium exercises media, poster visibility, and lifecycle cases.");

  // 1. Turning before the clip is first needed picks the size at that moment.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  const beforeTurnClips: string[] = [];
  page.on("request", (request) => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.endsWith(".mp4")) beforeTurnClips.push(pathname);
  });
  await page.goto(site.url + "/emotiona");
  expect(beforeTurnClips).toEqual([]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("button", { name: "Play" }).click();
  await expect(page.locator("video")).toHaveClass("painted");
  expect(beforeTurnClips).toEqual(["/clips/emotiona.mp4"]);

  // 2. Boundary widths: 699 gets phone, 700 gets wide.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const [width, expectedClip] of [[699, "/clips/emotiona-phone.mp4"], [700, "/clips/emotiona.mp4"]] as const) {
    const seen: string[] = [];
    const listener = (request: import("@playwright/test").Request) => {
      const pathname = new URL(request.url()).pathname;
      if (pathname.endsWith(".mp4")) seen.push(pathname);
    };
    await page.setViewportSize({ width, height: 900 });
    page.on("request", listener);
    await page.goto(site.url + "/emotiona");
    await expect(page.locator("video")).toHaveClass("painted");
    page.off("request", listener);
    expect(seen, `width ${width}`).toEqual([expectedClip]);
  }

  // 3. After first choice, turning + failed load retry + page restore still ask for the same file,
  //    and the poster remains visibly rendered while loading and after failure.
  let mode: "hold" | "abort" | "allow" = "hold";
  let releaseHold = () => {};
  const held = new Promise<void>((resolve) => { releaseHold = resolve; });
  const clipRequests: string[] = [];
  await page.route("**/clips/*.mp4", async (route) => {
    clipRequests.push(new URL(route.request().url()).pathname);
    if (mode === "hold") {
      await held;
      await route.abort();
    } else if (mode === "abort") {
      await route.abort();
    } else {
      await route.continue();
    }
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(site.url + "/emotiona");

  const poster = page.locator(".screen .poster img");
  const video = page.locator("video");
  await expect(poster).toBeVisible();
  expect(await poster.evaluate((img) => img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(video).toHaveCSS("opacity", "0");
  const screenWhileLoading = await page.locator(".screen").screenshot();
  expect(screenWhileLoading.byteLength).toBeGreaterThan(1000);

  // Let the load fail and verify the poster remains visibly rendered.
  mode = "abort";
  releaseHold();
  await expect(page.getByRole("button", { name: "Play" })).toBeVisible();
  await expect(video).toHaveCSS("opacity", "0");
  await expect(poster).toBeVisible();
  const screenAfterFail = await page.locator(".screen").screenshot();
  expect(screenAfterFail.equals(screenWhileLoading)).toBe(true);

  // Turn to wide after the phone clip was chosen, then retry: still asks for the phone clip.
  await page.setViewportSize({ width: 1440, height: 900 });
  mode = "allow";
  await page.getByRole("button", { name: "Play" }).click();
  await expect(video).toHaveClass("painted");
  await expect(video).toHaveCSS("opacity", "1");

  // Page restore (pagehide -> pageshow) still asks for the phone clip.
  await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true })); });
  await page.evaluate(() => { dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await expect(video).toHaveClass("painted");
  expect(clipRequests).toEqual([
    "/clips/emotiona-phone.mp4",
    "/clips/emotiona-phone.mp4",
    "/clips/emotiona-phone.mp4",
  ]);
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
