import { expect, test, type Page } from "@playwright/test";
import type { Picture } from "./pages/preview.ts";

/** What goes wrong in the page. A test that expects something says so. */
let problems: string[];

test.use({ viewport: { width: 800, height: 450 } });

test.beforeEach(async ({ page }) => {
  problems = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    // The test itself reads the pictures back, and the browser calls that slow.
    if (message.text().includes("GPU stall due to ReadPixels")) return;
    if (["error", "warning"].includes(message.type())) {
      problems.push(message.text());
    }
  });
  await page.addInitScript(() => {
    // Every context that is made, to see that it is let go of.
    const made: WebGL2RenderingContext[] = [];
    Reflect.set(window, "contexts", made);
    const real = Reflect.get(HTMLCanvasElement.prototype, "getContext") as (
      ...given: unknown[]
    ) => unknown;
    Reflect.set(
      HTMLCanvasElement.prototype,
      "getContext",
      function (this: HTMLCanvasElement, ...given: unknown[]) {
        const context = Reflect.apply(real, this, given);
        if (
          context instanceof WebGL2RenderingContext &&
          !made.includes(context)
        ) {
          made.push(context);
        }
        return context;
      },
    );
  });
  await page.goto("/e2e/pages/preview.html");
  await expect(page).toHaveTitle("Ready");
});

/** How many graphics contexts were made, and which of them still work. */
const contexts = (page: Page) =>
  page.evaluate(() => {
    const made = Reflect.get(window, "contexts") as WebGL2RenderingContext[];
    const alive = made.filter((context) => !context.isContextLost());
    return {
      made: made.length,
      alive: alive.length,
      shown: alive.filter(({ canvas }) =>
        window.canvases().some((one) => one === canvas),
      ).length,
    };
  });

const openAt = (page: Page, round: string, step: number) =>
  page.evaluate(
    async ([round, step]) => {
      const { preview, game, rounds, until } = window;
      const wanted = rounds[round];
      if (!wanted) throw new Error(`There is no round ${round}.`);
      preview.show(game);
      preview.showRound(wanted, step);
      await until(() => preview.read().picture === "current");
      return preview.read();
    },
    [round, step] as const,
  );

for (const [round, steps] of [
  ["win", 12],
  ["loss", 10],
] as const) {
  test(`the ${round} is shown at each step, forwards and backwards`, async ({
    page,
  }) => {
    const first = await openAt(page, round, 0);
    expect(first).toMatchObject({ round, step: 0, steps, playing: false });
    const seen = await page.evaluate(async (steps) => {
      const { preview, pictureNow } = window;
      const look = async (step: number) => {
        preview.jumpTo(step);
        const picture = await pictureNow();
        return { asked: step, ...preview.read(), picture };
      };
      const all = Array.from({ length: steps + 1 }, (_, step) => step);
      const forwards = [];
      for (const step of all) forwards.push(await look(step));
      const backwards = [];
      for (const step of all.toReversed()) backwards.push(await look(step));
      return { forwards, backwards: backwards.toReversed() };
    }, steps);

    expect(seen.backwards).toEqual(seen.forwards);
    for (const { asked, step, picture } of seen.forwards) {
      expect(step).toBe(round === "win" && asked === 10 ? 11 : asked);
      expect(picture.covered).toBeGreaterThan(0.9);
    }
    const end = seen.forwards.at(-1);
    expect(end).toMatchObject({ lifecycle: "idle", onStage: ["pocket-table"] });
    expect(Object.keys(end?.values ?? {}).sort()).toEqual([
      "balance",
      "bet",
      "win",
    ]);
    for (const { settled, shown } of Object.values(end?.values ?? {})) {
      expect(shown).toBe(settled);
    }
    // What is settled is known from the start, and shown only as the round goes on.
    const { balance, win } = seen.forwards[0]?.values ?? {};
    expect({ balance, win }).toEqual(
      round === "win"
        ? {
            balance: { settled: "100200", shown: "99900" },
            win: { settled: "300", shown: "0" },
          }
        : {
            balance: { settled: "99900", shown: "99900" },
            win: { settled: "0", shown: "0" },
          },
    );
    // The grid is drawn on the way, so the pictures are not all one.
    expect(end?.picture.hash).not.toBe(seen.forwards[0]?.picture.hash);
    expect(problems).toEqual([]);
  });
}

test("a round looks the same whatever was shown before it", async ({
  page,
}) => {
  await openAt(page, "loss", 0);
  const seen = await page.evaluate(async () => {
    const { preview, rounds, until, appeared } = window;
    const { win, loss } = rounds;
    if (!win || !loss) throw new Error("A round is missing.");
    preview.jumpTo(10);
    for (const round of [win, loss]) {
      preview.showRound(round, round === win ? 12 : 0);
      await until(() => preview.read().picture === "current");
    }
    return appeared.map(({ hash }) => hash);
  });
  expect(seen).toHaveLength(3);
  expect(seen[2]).toBe(seen[0]);
  expect(seen[1]).not.toBe(seen[0]);
});

test("a step inside claimed events goes on to the end of them, also in the next build", async ({
  page,
}) => {
  const seen = await page.evaluate(async () => {
    const { preview, game, rounds, until } = window;
    const { win } = rounds;
    if (!win) throw new Error("The round is missing.");
    const { frontend } = game;
    preview.show({
      ...game,
      frontend: {
        ...frontend,
        orchestrations: {
          ...frontend.orchestrations,
          takeAwards: {
            title: "Take the awards with the wins",
            on: {
              round: "win-rules-evaluated",
              claims: ["award-applied"],
            },
            phase: "main",
            nothing: true,
          },
        },
      },
    });
    preview.showRound(win, 9);
    await until(() => preview.read().picture !== "building");
    const { failure } = preview.read();
    if (failure !== undefined) throw new Error(failure);
    const steps = [8, 9, 10, 11, 12].map((step) => {
      preview.jumpTo(step);
      return preview.read().step;
    });
    // Without the claim, step 9 is a step of its own.
    preview.show(game);
    preview.jumpTo(9);
    const during = preview.read().step;
    await until(() => preview.read().picture !== "building");
    return { steps, during, after: preview.read() };
  });
  expect(seen.steps).toEqual([8, 11, 11, 11, 12]);
  expect(seen.during).toBe(11);
  expect(seen.after).toMatchObject({ picture: "current", step: 11 });
});

test("a round plays to its end, and pauses at a step", async ({ page }) => {
  await openAt(page, "win", 0);
  const paused = await page.evaluate(async () => {
    const { preview, until } = window;
    preview.play();
    const { playing } = preview.read();
    await until(() => preview.read().step >= 1);
    preview.pause();
    return { playing, state: preview.read() };
  });
  expect(paused.playing).toBe(true);
  expect(paused.state).toMatchObject({
    playing: false,
    lifecycle: "presenting",
  });
  const end = await page.evaluate(async () => {
    const { preview, until, pictureNow } = window;
    preview.play();
    await until(() => !preview.read().playing);
    const played = preview.read();
    preview.jumpTo(12);
    const jumped = await pictureNow();
    preview.jumpTo(12);
    return { played, jumped: preview.read(), picture: jumped };
  });
  expect(end.played).toMatchObject({ step: 12, lifecycle: "idle" });
  expect(end.jumped).toEqual(end.played);
  expect(problems).toEqual([]);
});

test("ten changes at once cause two builds at most, and the last is on the page", async ({
  page,
}) => {
  await openAt(page, "win", 8);
  const before = await contexts(page);
  const seen = await page.evaluate(async () => {
    const { preview, gameWith, until, appeared, pictureNow } = window;
    const isCurrent = () => preview.read().picture === "current";
    for (let i = 1; i <= 10; i += 1) preview.show(gameWith(`Bet ${i}`));
    await until(isCurrent);
    const all = appeared.length;
    const redrawn: Picture[] = [];
    for (const word of ["Bet 10", "Bet 9"]) {
      preview.show(gameWith(word));
      await until(isCurrent);
      preview.jumpTo(3);
      preview.jumpTo(8);
      redrawn.push(await pictureNow());
    }
    return { all, appeared, redrawn };
  });
  // The first one of the test, and one for the ten.
  expect(seen.all).toBe(2);
  const [first, ten, again, nine] = seen.appeared.map(({ hash }) => hash);
  expect(ten).toBe(again);
  // Each had the step in it at the moment it was shown.
  expect(seen.appeared.slice(2)).toEqual(seen.redrawn);
  expect(new Set([first, ten, nine]).size).toBe(3);
  // Two for the ten, and one each for the two after them.
  expect((await contexts(page)).made - before.made).toBe(4);
  expect(problems).toEqual([]);
});

test("after 40 changes the picture is the same and only one context is left", async ({
  page,
}) => {
  test.slow();
  await openAt(page, "win", 9);
  const before = await page.screenshot();
  const appeared = await page.evaluate(async () => {
    const { preview, game, gameWith, until, appeared } = window;
    for (let i = 1; i <= 40; i += 1) {
      preview.show(i === 40 ? game : gameWith(`Bet ${i}`));
      await until(() => preview.read().picture !== "building");
    }
    return appeared;
  });
  expect(appeared).toHaveLength(41);
  for (const { covered } of appeared) expect(covered).toBeGreaterThan(0.9);
  expect(appeared.at(-1)).toEqual(appeared[0]);
  expect((await page.screenshot()).equals(before)).toBe(true);
  expect(await contexts(page)).toEqual({ made: 41, alive: 1, shown: 1 });
  expect(await page.evaluate(() => window.canvases().length)).toBe(1);
  // The browser warns when it takes a context away because there are too many.
  expect(problems).toEqual([]);
});

test("a change never leaves a frame without a picture", async ({ page }) => {
  await openAt(page, "win", 9);
  const { frames, pictures } = await page.evaluate(async () => {
    const { preview, gameWith, until, watchFrames, appeared } = window;
    const change = async (word: string) => {
      preview.show(gameWith(word));
      await until(() => preview.read().picture !== "building");
      await new Promise((resolve) => requestAnimationFrame(resolve));
    };
    const words = ["Bet 1", "Bet 2", "Bet 3"];
    for (const word of words) await change(word);
    const stop = watchFrames();
    for (const word of words) await change(word);
    return { frames: stop(), pictures: appeared.slice(1) };
  });
  // Watching changes nothing.
  expect(pictures.slice(3)).toEqual(pictures.slice(0, 3));
  expect(frames.filter(({ building }) => building).length).toBeGreaterThan(0);
  expect(frames.filter(({ building }) => !building).length).toBeGreaterThan(0);
  expect(frames.filter(({ pictures }) => pictures !== 1)).toEqual([]);
});

/** Has every drawing on a new canvas go wrong from now on, until `mend` is called. */
const breakDrawing = (page: Page, how: string, reason: string) =>
  page.evaluate(
    ([how, reason]) => {
      const old = window.canvases();
      const all = WebGL2RenderingContext.prototype;
      const real = Reflect.get(all, "drawElements") as () => void;
      Reflect.set(
        all,
        "drawElements",
        function (this: WebGL2RenderingContext, ...given: []) {
          if (!old.some((canvas) => canvas === this.canvas)) {
            if (how === "throws") throw new Error(reason);
            this.getExtension("WEBGL_lose_context")?.loseContext();
          }
          Reflect.apply(real, this, given);
        },
      );
      window.mend = () => void Reflect.set(all, "drawElements", real);
    },
    [how, reason] as const,
  );
/** Shows a game, and gives what there is once it was built or not. */
const change = (page: Page, game: "game" | "bareGame") =>
  page.evaluate(async (game) => {
    const { preview, until } = window;
    preview.show(window[game]);
    await until(() => preview.read().picture !== "building");
    return preview.read();
  }, game);

for (const [how, reason] of [
  ["loses its graphics context", "graphics context"],
  ["throws", "The card is on fire."],
] as const) {
  for (const [what, game] of [
    ["the game itself", "game"],
    ["a game in which nothing draws", "bareGame"],
  ] as const) {
    test(`a drawing of ${what} that ${how} is a failed build, and the next change works`, async ({
      page,
    }) => {
      await openAt(page, "win", 9);
      const before = await page.screenshot();
      await breakDrawing(page, how, reason);
      const state = await change(page, game);
      expect(state).toMatchObject({ picture: "old", round: "win", step: 9 });
      expect(state.failure).toContain(reason);
      expect((await page.screenshot()).equals(before)).toBe(true);
      expect(await contexts(page)).toMatchObject({ alive: 1, shown: 1 });

      await page.evaluate(() => window.mend());
      expect(await change(page, game)).toMatchObject({
        picture: "current",
        step: 9,
      });
      const appeared = await page.evaluate(() => window.appeared);
      expect(appeared).toHaveLength(2);
      expect(appeared[1]?.covered).toBeGreaterThan(0.9);
    });
  }

  test(`a first drawing that ${how} leaves no picture, and the next change works`, async ({
    page,
  }) => {
    await breakDrawing(page, how, reason);
    const state = await page.evaluate(async () => {
      const { preview, game, rounds, until } = window;
      const { win } = rounds;
      if (!win) throw new Error("The round is missing.");
      preview.show(game);
      preview.showRound(win, 9);
      await until(() => preview.read().picture !== "building");
      return preview.read();
    });
    expect(state).toMatchObject({ picture: "none", steps: 0 });
    expect(state.failure).toContain(reason);
    expect(await page.evaluate(() => window.canvases().length)).toBe(0);
    expect((await contexts(page)).alive).toBe(0);

    await page.evaluate(() => window.mend());
    expect(await change(page, "game")).toMatchObject({
      picture: "current",
      step: 9,
    });
  });
}

test("a context that is lost at any moment before the picture appears is a failed build", async ({
  page,
}) => {
  test.slow();
  await openAt(page, "win", 9);
  const seen = await page.evaluate(async () => {
    const { preview, game, until, canvases, pictureShown } = window;
    const all = WebGL2RenderingContext.prototype;
    const real = Reflect.get(all, "drawElements") as () => void;
    const results = [];
    // From the first drawing on, until well after the picture has appeared.
    for (let microtasks = 0; microtasks < 15; microtasks += 1) {
      const old = canvases();
      let isLosing = false;
      const loseAfter = (left: number, context: WebGL2RenderingContext) => {
        if (left > 0) queueMicrotask(() => loseAfter(left - 1, context));
        else context.getExtension("WEBGL_lose_context")?.loseContext();
      };
      Reflect.set(
        all,
        "drawElements",
        function (this: WebGL2RenderingContext, ...given: []) {
          Reflect.apply(real, this, given);
          if (isLosing || old.some((one) => one === this.canvas)) return;
          isLosing = true;
          loseAfter(microtasks, this);
        },
      );
      // The preview tells of the new picture in the step in which it appears.
      let covered: number | undefined;
      const stop = preview.subscribe(() => {
        if (preview.read().picture === "current") {
          covered ??= pictureShown().covered;
        }
      });
      preview.show(game);
      await until(() => preview.read().picture !== "building");
      stop();
      const { picture, failure } = preview.read();
      Reflect.set(all, "drawElements", real);
      preview.show(game);
      await until(() => preview.read().picture !== "building");
      const next = pictureShown().covered;
      results.push({ microtasks, picture, failure, covered, next });
    }
    return results;
  });
  for (const { picture, failure, covered, next } of seen) {
    if (picture === "old") expect(failure).toContain("graphics context");
    else expect(covered).toBeGreaterThan(0.9);
    expect(next).toBeGreaterThan(0.9);
  }
  // The moments are on both sides of the one in which it appears.
  expect(new Set(seen.map(({ picture }) => picture))).toEqual(
    new Set(["old", "current"]),
  );
});

/** The graphics of the next build, which are lost in its first drawing if `isLost`. */
const nextGraphics = (page: Page, isLost: boolean) =>
  page.evaluateHandle((isLost) => {
    const all = WebGL2RenderingContext.prototype;
    const real = Reflect.get(all, "drawElements") as () => void;
    const old = window.canvases();
    const next: { canvas?: HTMLCanvasElement; graphics?: WEBGL_lose_context } =
      {};
    Reflect.set(
      all,
      "drawElements",
      function (this: WebGL2RenderingContext, ...given: []) {
        const { canvas } = this;
        if (
          !next.graphics &&
          canvas instanceof HTMLCanvasElement &&
          !old.includes(canvas)
        ) {
          const graphics = this.getExtension("WEBGL_lose_context");
          if (!graphics) throw new Error("The browser cannot lose graphics.");
          Object.assign(next, { canvas, graphics });
          // Without this, the browser gives back only what a stage still waits for.
          canvas.addEventListener("webglcontextlost", (event) =>
            event.preventDefault(),
          );
          if (isLost) graphics.loseContext();
        }
        Reflect.apply(real, this, given);
      },
    );
    return next;
  }, isLost);
type Graphics = Awaited<ReturnType<typeof nextGraphics>>;

/** Resolves once everyone has heard of it, and tells how often that canvas was drawn on. */
const turn = (next: Graphics, to: "lost" | "restored") =>
  next.evaluate(async ({ canvas, graphics }, to) => {
    if (!canvas || !graphics) throw new Error("Nothing was built.");
    const all = WebGL2RenderingContext.prototype;
    const real = Reflect.get(all, "drawElements") as () => void;
    let drawings = 0;
    Reflect.set(
      all,
      "drawElements",
      function (this: WebGL2RenderingContext, ...given: []) {
        if (this.canvas === canvas) drawings += 1;
        Reflect.apply(real, this, given);
      },
    );
    await new Promise<void>((resolve) => {
      canvas.addEventListener(`webglcontext${to}`, () => setTimeout(resolve), {
        once: true,
      });
      if (to === "lost") graphics.loseContext();
      else graphics.restoreContext();
    });
    Reflect.set(all, "drawElements", real);
    return drawings;
  }, to);

test("a picture whose graphics are lost comes back with them", async ({
  page,
}) => {
  const next = await nextGraphics(page, false);
  const state = await openAt(page, "win", 9);
  const before = await page.screenshot();
  await turn(next, "lost");
  expect((await page.screenshot()).equals(before)).toBe(false);
  expect(await turn(next, "restored")).toBeGreaterThan(0);
  expect((await page.screenshot()).equals(before)).toBe(true);
  expect(await page.evaluate(() => window.preview.read())).toEqual(state);
});

for (const what of ["was replaced", "failed"] as const) {
  test(`graphics that come back to a build that ${what} change nothing`, async ({
    page,
  }) => {
    const first = await nextGraphics(page, false);
    await openAt(page, "win", 9);
    const before = await page.screenshot();
    if (what === "was replaced") await turn(first, "lost");
    const gone = what === "failed" ? await nextGraphics(page, true) : first;
    const state = await change(page, "game");
    expect(state.picture).toBe(what === "failed" ? "old" : "current");

    problems = [];
    expect(await turn(gone, "restored")).toBe(0);
    expect(problems).toEqual([]);
    expect((await page.screenshot()).equals(before)).toBe(true);
    expect(await page.evaluate(() => window.preview.read())).toEqual(state);
    expect(await page.evaluate(() => window.canvases().length)).toBe(1);

    expect(await change(page, "game")).toMatchObject({ picture: "current" });
    expect((await page.screenshot()).equals(before)).toBe(true);
  });
}

test("a game that cannot be built leaves the old picture and gives the reason", async ({
  page,
}) => {
  await openAt(page, "win", 8);
  const before = await page.screenshot();
  const state = await page.evaluate(async () => {
    const { preview, game, until } = window;
    preview.show({ ...game, stage: ["moon"] });
    await until(() => preview.read().picture !== "building");
    return preview.read();
  });
  expect(state).toMatchObject({ picture: "old", round: "win", step: 8 });
  expect(state.failure).toContain('no scene "moon"');
  expect((await page.screenshot()).equals(before)).toBe(true);
  expect(await contexts(page)).toMatchObject({ alive: 1, shown: 1 });

  await page.evaluate(async () => {
    const { preview, game, until } = window;
    preview.show(game);
    await until(() => preview.read().picture === "current");
  });
  expect((await page.screenshot()).equals(before)).toBe(true);
  expect(await contexts(page)).toMatchObject({ alive: 1, shown: 1 });
});

test("a first game that cannot be built leaves no picture and gives the reason", async ({
  page,
}) => {
  const state = await page.evaluate(async () => {
    const { preview, game, rounds, until } = window;
    const { win } = rounds;
    if (!win) throw new Error("The round is missing.");
    const { reelSet, ...children } = game.frontend.children;
    if (!reelSet || !("library" in reelSet)) throw new Error("No reel set.");
    preview.show({
      ...game,
      frontend: {
        ...game.frontend,
        children: { ...children, reelSet: { ...reelSet, version: "9.0.0" } },
      },
    });
    preview.showRound(win);
    await until(() => preview.read().picture !== "building");
    return preview.read();
  });
  expect(state).toMatchObject({ picture: "none", steps: 0 });
  expect(state.failure).toContain("frontend/children/reelSet");
  expect(await page.evaluate(() => window.canvases().length)).toBe(0);
  expect((await contexts(page)).alive).toBe(0);

  expect(await openAt(page, "win", 3)).toMatchObject({ step: 3 });
});

test("an image that does not load is the reason, and the next build tries again", async ({
  page,
}) => {
  await page.route("**/images/table.png", (route) => route.abort());
  const state = await page.evaluate(async () => {
    const { preview, game, rounds, until } = window;
    const { win } = rounds;
    if (!win) throw new Error("The round is missing.");
    preview.show(game);
    preview.showRound(win);
    await until(() => preview.read().picture !== "building");
    return preview.read();
  });
  expect(state).toMatchObject({ picture: "none" });
  expect(state.failure).toContain("images/table.png");
  await page.unroute("**/images/table.png");
  expect(await openAt(page, "win", 0)).toMatchObject({ picture: "current" });
});

test("the files are loaded once, however many builds follow", async ({
  page,
}) => {
  const asked: string[] = [];
  page.on("request", (request) => {
    if (/\/(images|sounds)\//.test(request.url())) asked.push(request.url());
  });
  await openAt(page, "win", 0);
  const once = asked.length;
  expect(once).toBeGreaterThan(0);
  await openAt(page, "loss", 0);
  expect(asked).toHaveLength(once);
});

for (const during of ["a round that plays", "a build that runs"] as const) {
  test(`a preview is stopped during ${during}, and another one takes its place`, async ({
    page,
  }) => {
    await openAt(page, "win", 0);
    const before = await page.screenshot();
    const stopped = await page.evaluate(async (during) => {
      const { preview, gameWith, until, openPreview } = window;
      preview.play();
      await until(() => preview.read().step >= 1);
      if (during === "a build that runs") preview.show(gameWith("Late"));
      preview.stop();
      preview.stop();
      preview.play();
      window.preview = openPreview();
      return preview.read();
    }, during);
    expect(stopped).toMatchObject({ picture: "none", playing: false });
    // The build that ran goes away as soon as it is there.
    await expect
      .poll(() => page.evaluate(() => window.canvases().length))
      .toBe(0);
    expect((await contexts(page)).alive).toBe(0);

    expect(await openAt(page, "win", 0)).toMatchObject({ picture: "current" });
    expect((await page.screenshot()).equals(before)).toBe(true);
    expect(await contexts(page)).toMatchObject({ alive: 1, shown: 1 });
    expect(problems).toEqual([]);
  });
}

test("Space reaches the page and not the game", async ({ page }) => {
  await openAt(page, "win", 12);
  const before = await page.evaluate(() => {
    window.addEventListener("keydown", ({ code, defaultPrevented }) => {
      document.title = `${code} ${defaultPrevented ? "taken" : "free"}`;
    });
    return window.preview.read();
  });
  await page.locator("canvas").click({ position: { x: 665, y: 379 } });
  await page.keyboard.press("Space");
  await expect(page).toHaveTitle("Space free");
  expect(await page.evaluate(() => window.preview.read())).toEqual(before);
});
