import { expect, test } from "@playwright/test";
import type {} from "./pages/stage-motion.ts";

test("a prop with a new picture shows its old fitted picture and moves while three swapped layers show their new pictures and rest", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/stage-motion.html?mode=prop-layers");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const result = await page.evaluate(() => {
    const { stage, advance, pixelAt } = window.motionProof;
    // Start movement clips on the kept prop AND all three swapped layers.
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "hero" },
      clip: "rise",
      blend: 0,
    });
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "bg" },
      clip: "shift",
      blend: 0,
    });
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "frame" },
      clip: "shift",
      blend: 0,
    });
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "fg" },
      clip: "shift",
      blend: 0,
    });
    // Halfway through (600 ms of 1200 ms): hero rises 80 px from y=260 to y=180.
    advance(600);
    return {
      heroAtRest: pixelAt(160, 260),
      heroMoved: pixelAt(160, 180),
      bg: pixelAt(20, 340),
      frameAtRest: pixelAt(360, 180),
      frameShifted: pixelAt(460, 180),
      fgAtRest: pixelAt(520, 180),
      fgShifted: pixelAt(620, 180),
    };
  });

  // Prop shows old fitted red picture (#ff0000) at moved position (160, 180), not yellow (#ffff00).
  expect(result.heroMoved).toEqual([255, 0, 0]);
  expect(result.heroAtRest).toEqual([0, 68, 255]); // new blue background revealed underneath
  // All three swapped layers show their NEW pictures and REST (did not shift right by 50..100 px).
  expect(result.bg).toEqual([0, 68, 255]);
  expect(result.frameAtRest).toEqual([0, 170, 0]);
  expect(result.frameShifted).toEqual([0, 68, 255]);
  expect(result.fgAtRest).toEqual([221, 0, 221]);
  expect(result.fgShifted).toEqual([0, 68, 255]);
});

test("a turn and look switch mid-clip rest when the new picture has no rig and resume without jumping in time", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/stage-motion.html?mode=turn-look");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const at300 = await page.evaluate(() => {
    const { stage, advance, pixelAt } = window.motionProof;
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "hero" },
      clip: "rise",
      blend: 0,
    });
    // At 300/1200 = 0.25, soft(0.25) = 0.15625 -> y = 260 - 25 = 235 (box spans y=195..275).
    advance(300);
    return {
      hero: pixelAt(160, 205),
      below: pixelAt(160, 290),
    };
  });
  expect(at300.hero).toEqual([255, 0, 0]);
  expect(at300.below).toEqual([16, 24, 32]);

  // Turn to portrait (hero-port has no rig): rests at (180, 320) with cyan picture (#00ccff).
  await page.setViewportSize({ width: 360, height: 640 });
  await expect
    .poll(() => page.evaluate(() => window.motionProof.pixelAt(180, 320)))
    .toEqual([0, 204, 255]);

  // Advance 300 ms while resting in portrait (now t=600 ms), then turn back to landscape.
  await page.evaluate(() => window.motionProof.advance(300));
  await page.setViewportSize({ width: 640, height: 360 });
  // At t=600 ms -> y = 260 - 80 = 180 (box spans y=140..220; old rest bottom y=260 is now background).
  await expect
    .poll(() =>
      page.evaluate(() => ({
        moved: window.motionProof.pixelAt(160, 150),
        rest: window.motionProof.pixelAt(160, 260),
      })),
    )
    .toEqual({
      moved: [255, 0, 0],
      rest: [16, 24, 32],
    });

  // Switch to bonus look (hero-bonus has no rig): rests at (160, 260) with orange picture (#ff8800).
  const afterLook = await page.evaluate(async () => {
    const { stage, advance, pixelAt } = window.motionProof;
    await stage.running.call("setLook", { scene: "proof", look: "bonus" });
    const bonusRest = pixelAt(160, 260);
    // Advance 300 ms while in bonus look (now t=900 ms), switch back to normal look.
    advance(300);
    await stage.running.call("setLook", { scene: "proof" });
    // At t=900 ms -> y = 260 - 120 = 140 (box spans y=100..180).
    const resumed = pixelAt(160, 110);
    const oldMid = pixelAt(160, 200);
    // Finish the clip (t=1250 ms) and confirm it returns to rest at (160, 260).
    advance(350);
    const finished = pixelAt(160, 260);
    const playing = stage.running.read("playing");
    return { bonusRest, resumed, oldMid, finished, playing };
  });
  expect(afterLook.bonusRest).toEqual([255, 136, 0]);
  expect(afterLook.resumed).toEqual([255, 0, 0]);
  expect(afterLook.oldMid).toEqual([16, 24, 32]);
  expect(afterLook.finished).toEqual([255, 0, 0]);
  expect(afterLook.playing).toEqual([]);
});

test("hiding, fading, and moving a child artwork updates the live rig mesh in the browser", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/stage-motion.html?mode=prop-layers");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const result = await page.evaluate(async () => {
    const { stage, advance, pixelAt } = window.motionProof;
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "hero" },
      clip: "rise",
      blend: 0,
    });
    // Halfway through rise: hero mesh is red at (160, 180) over blue background.
    advance(600);
    const visiblePixel = pixelAt(160, 180);

    const heroArt = { scene: "proof", element: "hero-art" };
    await stage.running.call("hide", { element: heroArt });
    const hiddenPixel = pixelAt(160, 180);

    await stage.running.call("show", { element: heroArt });
    await stage.running.call("fade", { element: heroArt, to: 0 });
    const fadedPixel = pixelAt(160, 180);

    await stage.running.call("fade", { element: heroArt, to: 1 });
    await stage.running.call("move", { element: heroArt, x: 110, y: 0 });
    const movedOrigin = pixelAt(160, 180);
    const movedDest = pixelAt(270, 180);
    return {
      visiblePixel,
      hiddenPixel,
      fadedPixel,
      movedOrigin,
      movedDest,
    };
  });

  expect(result.visiblePixel).toEqual([255, 0, 0]);
  expect(result.hiddenPixel).toEqual([0, 68, 255]);
  expect(result.fadedPixel).toEqual([0, 68, 255]);
  expect(result.movedOrigin).toEqual([0, 68, 255]);
  expect(result.movedDest).toEqual([255, 0, 0]);
});

test("switching between rigged looks never shows an element twice or not at all on any frame", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.setViewportSize({ width: 640, height: 360 });
  await page.goto("/e2e/pages/stage-motion.html?mode=rigged-look");
  await expect
    .poll(async () => {
      if (errors.length) throw new Error(errors.join("\n"));
      return page.title();
    })
    .toBe("Ready");

  const result = await page.evaluate(async () => {
    const { stage, advance, pixelNow } = window.motionProof;
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "hero" },
      clip: "rise",
      blend: 0,
    });
    void stage.running.call("playClip", {
      element: { scene: "proof", element: "sidekick" },
      clip: "rise",
      blend: 0,
    });
    // Start at t = 600 ms (both boxes are centered at y = 180, well clear of rest bottom y = 290).
    let elapsed = 600;
    advance(elapsed);

    const sameColor = (
      a: readonly [number, number, number],
      b: readonly [number, number, number],
    ) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
    const bg: readonly [number, number, number] = [16, 24, 32];
    const heroRed: readonly [number, number, number] = [255, 0, 0];
    const heroOrange: readonly [number, number, number] = [255, 136, 0];
    const sidekickGreen: readonly [number, number, number] = [0, 170, 0];

    let framesChecked = 0;
    let doubleFrames = 0;
    let missingFrames = 0;
    const afterMicrotaskDraw = async () => {
      await Promise.resolve();
      await Promise.resolve();
    };

    for (let step = 0; step < 20; step += 1) {
      if (step === 6) {
        await stage.running.call("setLook", { scene: "proof", look: "bonus" });
      } else if (step === 13) {
        await stage.running.call("setLook", { scene: "proof" });
      } else if (step > 0) {
        elapsed += 20;
        advance(20);
      }
      // Sample the live canvas directly after the stage's own draw, without forcing an extra draw.
      await afterMicrotaskDraw();
      const expectedHero = step >= 6 && step < 13 ? heroOrange : heroRed;
      const movedY = Math.round(260 - (160 * elapsed) / 1200);
      const heroMoved = pixelNow(160, movedY);
      const heroRest = pixelNow(160, 290);
      const sidekickMoved = pixelNow(260, movedY);
      const sidekickRest = pixelNow(260, 290);

      if (
        !sameColor(heroMoved, expectedHero) ||
        !sameColor(sidekickMoved, sidekickGreen)
      ) {
        missingFrames += 1;
      }
      if (!sameColor(heroRest, bg) || !sameColor(sidekickRest, bg)) {
        doubleFrames += 1;
      }
      framesChecked += 1;
    }
    return { framesChecked, doubleFrames, missingFrames };
  });

  expect(result).toEqual({
    framesChecked: 20,
    doubleFrames: 0,
    missingFrames: 0,
  });
});
