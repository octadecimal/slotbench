import { setTimeout as wait } from "node:timers/promises";
import {
  expect,
  type Page,
  type Request,
  type Response,
} from "@playwright/test";

/**
 * From now on, time passes on the page only when the test says so. The page needs
 * `page.clock.install()` before it is opened. The minute leaves a slow machine room to
 * get here.
 */
export const holdTime = async (page: Page) =>
  page.clock.pauseAt(
    await page.evaluate(() => Math.ceil((Date.now() + 60_000) / 50) * 50),
  );

/**
 * Holds the page clock after loading and optionally steps down frame rate with
 * `drawLess` so tests that do not measure free-running breathing avoid continuous
 * SwiftShader redraws between steps.
 */
export async function settleClock(
  page: Page,
  options?: { readonly drawLess?: boolean },
) {
  await holdTime(page);
  if (options?.drawLess) await drawLess(page);
}

const isSpin = (request: Request) =>
  /\/api\/(check\/)?spin$/.test(new URL(request.url()).pathname);

const json = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};
const textOf = (body: unknown, name: string) => {
  if (typeof body !== "object" || body === null) return undefined;
  const value: unknown = Reflect.get(body, name);
  return typeof value === "string" ? value : undefined;
};

/** The proxy of the page's server says so when it lost the game server. */
const isProxyError = (response: Response) =>
  [502, 504].includes(response.status()) &&
  !response.headers()["content-type"]?.includes("application/json");

/** What is wrong with an answer that should hold a round. Nothing if it does. */
async function faultOf(response: Response) {
  // The browser may have dropped a body, or a reload taken it. That says nothing.
  const text = await response.text().catch(() => undefined);
  if (text === undefined && response.ok()) return undefined;
  const body = json(text ?? "");
  const outcome = textOf(body, "outcome");
  if (response.ok() && ["settled", "refused", "voided"].includes(outcome ?? ""))
    return undefined;
  const code = textOf(body, "error") ?? outcome ?? "no code that can be read";
  return `status ${response.status()} and ${code}`;
}

/**
 * Starts a round and waits until the page has taken the server's answer. Held time that
 * passes before that isn't part of the round, and a slow machine can take a while.
 *
 * A spin that breaks off on the way is asked for again, but only as time passes, so held
 * time passes then. Any other answer without a round fails here, though the page may get
 * over it.
 */
export async function startRound(
  page: Page,
  press = () => page.keyboard.press("Space"),
) {
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const spin = button("Spin");
  /** The spins that began in this call. */
  const own = new Set<Request>();
  const judging: Promise<void>[] = [];
  let did = "was never sent";
  let isBrokenOff = false;
  let isOver = false;
  let fault: Error | undefined;
  let fail: (error: Error) => void = () => {};
  const failed = new Promise<never>((_, reject) => {
    fail = (error) => {
      fault ??= error;
      reject(error);
    };
  });

  const stop = new AbortController();
  /** Lets held time pass until the page has asked again. A running clock is left alone. */
  const passTime = async () => {
    let last: number | undefined;
    while (!isOver) {
      // One look, which waits for no button that the page has taken away.
      const { now, isOff } = await spin.evaluateAll((buttons) => ({
        now: Date.now(),
        isOff: buttons.some(
          (one) => one.getAttribute("aria-disabled") === "true",
        ),
      }));
      // A held clock shows the same time at two looks.
      if (!isOff || !isBrokenOff) last = undefined;
      else if (now !== last) last = now;
      // Either may have changed during the look.
      else if (isStillWaiting()) {
        // The page's first pause before it asks again.
        await page.clock.runFor(250);
        last = undefined;
      }
      await wait(100, undefined, { signal: stop.signal }).catch(
        (error: unknown) => {
          if (!stop.signal.aborted) throw error;
        },
      );
    }
  };
  const isStillWaiting = () => isBrokenOff && !isOver;
  let passing: Promise<void> | undefined;
  const brokeOff = (why: string) => {
    did = `broke off: ${why}`;
    isBrokenOff = true;
    // So that the log of a run says what happened.
    console.warn(`The spin ${did}. The page has to ask again.`);
    passing ??= passTime().catch(fail);
  };

  const asked = (request: Request) => {
    if (!isSpin(request)) return;
    own.add(request);
    did = "has had no answer yet";
    isBrokenOff = false;
  };
  const lost = (request: Request) => {
    if (own.has(request))
      brokeOff(request.failure()?.errorText ?? "the request failed");
  };
  const answered = (response: Response) => {
    if (!own.has(response.request())) return;
    if (isProxyError(response))
      return brokeOff(`the proxy answered ${response.status()}`);
    judging.push(
      faultOf(response).then((wrong) => {
        if (isOver) return;
        did = `was answered with ${wrong ?? "a round"}`;
        if (wrong) fail(new Error(`The spin ${did}, not with a round.`));
      }),
    );
  };

  const isAnswered = async () => {
    await press();
    try {
      // The bet is out of reach until the round is over, and Spin until the answer is there.
      await expect(button("Raise the bet")).toBeDisabled();
      await expect(button("Lower the bet")).toBeDisabled();
      await expect(spin).toBeEnabled();
    } catch (error) {
      throw new Error(`The spin ${did}.\n${String(error)}`, { cause: error });
    }
  };

  page.on("request", asked);
  page.on("requestfailed", lost);
  page.on("response", answered);
  try {
    await Promise.race([isAnswered(), failed]);
    await Promise.all(judging);
    if (fault) throw fault;
  } finally {
    isOver = true;
    stop.abort();
    page.off("request", asked);
    page.off("requestfailed", lost);
    page.off("response", answered);
    await passing;
  }
}

/**
 * From now on, the page draws twenty times a second instead of sixty, also after a reload.
 * The processor draws every picture of a spin where there is no graphics card, and a long
 * test needs only a few of them. Movements end on a picture, so they take longer after this:
 * a test measures its times before. The page needs a held clock.
 */
export async function drawLess(page: Page) {
  const slower = () => {
    const cancel = window.cancelAnimationFrame.bind(window);
    const waiting = new Set<number>();
    window.requestAnimationFrame = (draw) => {
      const wait = 50 - (Math.floor(Date.now()) % 50) || 50;
      const id = window.setTimeout(() => {
        waiting.delete(id);
        draw(performance.now());
      }, wait);
      waiting.add(id);
      return id;
    };
    // A picture asked for before this has the page's own number.
    window.cancelAnimationFrame = (id) => {
      if (waiting.delete(id)) window.clearTimeout(id);
      else cancel(id);
    };
  };
  await page.addInitScript(slower);
  await page.evaluate(slower);
}
