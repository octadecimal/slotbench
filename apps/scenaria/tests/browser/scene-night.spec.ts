import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';

async function withNightEditor(page: Page, check: (readScene: () => Promise<BuiltScene>) => Promise<void>) {
  const glIssues: string[] = [];
  const onConsole = (msg: { type: () => string; text: () => string }) => {
    const text = msg.text();
    if (/GPU stall due to ReadPixels/i.test(text)) return;
    if (/pixijs|webgl|shader|useprogram|precision/i.test(text) || msg.type() === 'error') {
      glIssues.push(`${msg.type()}: ${text}`);
    }
  };
  const onPageError = (err: Error) => glIssues.push(`pageerror: ${err.message}`);
  page.on('console', onConsole);
  page.on('pageerror', onPageError);
  const server = fork('tests/whole-game-preview.ts', ['0', '--scene-lighting'], { execArgv: ['--import', 'tsx'] });
  try {
    const url: unknown = (await Promise.race([
      once(server, 'message'),
      once(server, 'exit').then(() => { throw new Error('Lighting preview failed'); }),
    ]))[0];
    await page.goto(z.url().parse(url));
    await page.getByLabel('Username', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name: /^Whole Game Landscape/ }).click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    const projects = z.array(z.object({ projectId: z.string(), name: z.string() })).parse(
      await page.evaluate(async () => (await fetch('/projects')).json() as Promise<unknown>),
    );
    const project = projects.find(({ name }) => name === 'Whole Game')!;
    await check(async () => {
      const response = await page.request.get(new URL('/projects/' + project.projectId + '/scene', page.url()).href);
      return z.object({ scene: BuiltScene }).parse(await response.json()).scene;
    });
    expect(glIssues, 'PixiJS/WebGL console diagnostics').toEqual([]);
  } finally {
    page.off('console', onConsole);
    page.off('pageerror', onPageError);
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
}

async function saveCommand(page: Page, action: () => Promise<unknown>) {
  const pending = page.waitForResponse(
    response => response.url().endsWith('/commands') && response.request().method() === 'POST',
  );
  await action();
  expect((await pending).ok()).toBe(true);
  await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
}

test('Night order, pointer/touch/keyboard commits, soft shadows, undo/redo, and restore', async ({ browser }) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
  try {
    await withNightEditor(page, async readScene => {
      // Add a lamp so Night's lamp/soft-shadow controls are exercised too.
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));

      // Verify Inspector order: Layers -> Night -> Add light -> Lamp.
      const layersY = (await page.locator('.workbench-layers').boundingBox())!.y;
      const nightY = (await page.locator('.la-time').boundingBox())!.y;
      const addLightY = (await page.getByLabel('Add light').boundingBox())!.y;
      const lampY = (await page.locator('.workbench-selected-layer', { hasText: 'Lamp' }).boundingBox())!.y;
      expect(layersY).toBeLessThan(nightY);
      expect(nightY).toBeLessThan(addLightY);
      expect(addLightY).toBeLessThan(lampY);

      // Initial Day state.
      const nightSlider = page.getByRole('slider', { name: 'Day to night' });
      await expect(page.locator('.la-time output').first()).toHaveText('Day');
      await expect(page.getByText('Darkens the scene and lets its lamp do the work. Your pictures stay as they are.')).toBeVisible();

      // 1) Real pointer drag on Day to night slider commits once on release.
      let commandPosts = 0;
      const counter = (req: { url: () => string; method: () => string }) => {
        if (req.url().endsWith('/commands') && req.method() === 'POST') commandPosts++;
      };
      page.on('request', counter);
      const sliderBox = (await nightSlider.boundingBox())!;
      await page.mouse.move(sliderBox.x + sliderBox.width * 0.15, sliderBox.y + sliderBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(sliderBox.x + sliderBox.width * 0.85, sliderBox.y + sliderBox.height / 2, { steps: 10 });
      expect(commandPosts).toBe(0);
      await edit(() => page.mouse.up());
      expect(commandPosts).toBe(1);
      page.off('request', counter);
      const afterPointer = await readScene();
      expect(afterPointer.night).toBeDefined();
      expect(afterPointer.night!.amount).toBeGreaterThan(0.7);
      expect(afterPointer.night!.reels).toBe(0.5);

      // 2) Real touch drag on Keep the reels bright slider via CDP touch events.
      const reelsSlider = page.getByRole('slider', { name: 'Keep the reels bright' });
      const reelsBox = (await reelsSlider.boundingBox())!;
      const cdp = await context.newCDPSession(page);
      const ry = Math.round(reelsBox.y + reelsBox.height / 2);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: Math.round(reelsBox.x + reelsBox.width * 0.5), y: ry }],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: Math.round(reelsBox.x + reelsBox.width * 0.8), y: ry }],
      });
      await edit(() => cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).night!.reels).toBeGreaterThan(0.6);

      // 3) Keyboard ArrowRight on Day to night slider.
      const beforeKey = (await readScene()).night!.amount;
      await nightSlider.focus();
      await edit(() => nightSlider.press('ArrowRight'));
      expect((await readScene()).night!.amount).toBeCloseTo(Math.min(1, beforeKey + 0.01), 2);

      // 4) Finding 4: custom tint + 75% reels preserved when dragging through Day (0) and back to 60% in one gesture.
      const nightColor = page.getByLabel('Color of the night');
      await edit(() => nightColor.fill('#1a2b4c'));
      await edit(() => reelsSlider.fill('75'));
      const sweepBox = (await nightSlider.boundingBox())!;
      await page.mouse.move(sweepBox.x + sweepBox.width * 0.8, sweepBox.y + sweepBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(sweepBox.x + 1, sweepBox.y + sweepBox.height / 2, { steps: 4 });
      await expect(page.locator('.la-time output').first()).toHaveText('Day');
      await page.mouse.move(sweepBox.x + sweepBox.width * 0.6, sweepBox.y + sweepBox.height / 2, { steps: 4 });
      await edit(() => page.mouse.up());
      const afterDaySweep = await readScene();
      expect(afterDaySweep.night?.tint).toBe('#1a2b4c');
      expect(afterDaySweep.night?.reels).toBe(0.75);

      // 5) Escape cancels an active Night drag without committing, and further movement before release does not commit.
      const escBox = (await nightSlider.boundingBox())!;
      await page.mouse.move(escBox.x + escBox.width * 0.6, escBox.y + escBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(escBox.x + escBox.width * 0.2, escBox.y + escBox.height / 2, { steps: 3 });
      await page.keyboard.press('Escape');
      await page.mouse.move(escBox.x + escBox.width * 0.9, escBox.y + escBox.height / 2, { steps: 3 });
      await page.mouse.up();
      expect((await readScene()).night?.amount).toBe(afterDaySweep.night?.amount);

      // 5b) pointercancel on touch drag followed by releasing another pointer does not commit cancelled draft.
      const cancelBox = (await reelsSlider.boundingBox())!;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: Math.round(cancelBox.x + cancelBox.width * 0.75), y: Math.round(cancelBox.y + cancelBox.height / 2) }],
      });
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: Math.round(cancelBox.x + cancelBox.width * 0.3), y: Math.round(cancelBox.y + cancelBox.height / 2) }],
      });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchCancel', touchPoints: [] });
      await page.mouse.up();
      expect((await readScene()).night?.reels).toBe(0.75);

      // 6) Finding 3: unrelated piece move during an active Night drag retains the draft and commits on release.
      const beforeRemoteMove = await readScene();
      const token = z.object({ csrfToken: z.string() }).parse(
        await (await page.request.get(new URL('/session', page.url()).href)).json(),
      ).csrfToken;
      const remoteBox = (await nightSlider.boundingBox())!;
      await page.mouse.move(remoteBox.x + remoteBox.width * 0.6, remoteBox.y + remoteBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(remoteBox.x + remoteBox.width * 0.9, remoteBox.y + remoteBox.height / 2, { steps: 4 });
      const remoteMove = await page.request.post(
        new URL('/projects/' + beforeRemoteMove.projectId + '/scene/commands', page.url()).href,
        {
          headers: { 'x-csrf-token': token },
          data: {
            command: {
              commandId: 'remote-move-during-night',
              expectedRevision: beforeRemoteMove.revisionId,
              target: 'host',
              edit: { type: 'MoveElement', position: { x: 115, y: 125 } },
            },
          },
        },
      );
      expect(remoteMove.ok()).toBe(true);
      await expect.poll(async () => (await readScene()).revisionId).not.toBe(beforeRemoteMove.revisionId);
      await edit(() => page.mouse.up());
      const afterRemoteMove = await readScene();
      expect(afterRemoteMove.layouts.landscape.placements.host!.position).toEqual({ x: 115, y: 125 });
      expect(afterRemoteMove.night!.amount).toBeGreaterThan(0.8);

      // 7) Soft shadows from the lamp: nothing lit before click; one edit + one undo.
      expect((await readScene()).hierarchy.elements.some(e => (e.kind === 'prop' || e.kind === 'frame') && Boolean(e.lit))).toBe(false);
      const softBtn = page.getByRole('button', { name: 'Soft shadows from the lamp' });
      await edit(() => softBtn.click());
      await expect(page.getByText('The pieces cast soft shadows from the lamp. By day they are hard. Add a sun, and it takes over by day.')).toBeVisible();
      await edit(() => page.getByRole('button', { name: 'Undo' }).click());
      await expect(softBtn).toBeVisible();

      // 8) Back to day removes night in one edit, Undo restores, Redo removes.
      await edit(() => page.getByRole('button', { name: 'Back to day' }).click());
      expect((await readScene()).night).toBeUndefined();
      await edit(() => page.getByRole('button', { name: 'Undo' }).click());
      expect((await readScene()).night).toBeDefined();
      await edit(() => page.getByRole('button', { name: 'Redo' }).click());
      expect((await readScene()).night).toBeUndefined();

      // 9) Active Night drag interrupted by remote SetSceneNight edit (observable revision, no fixed sleep).
      await edit(() => nightSlider.fill('50'));
      const beforeRemoteNight = await readScene();
      const bgId = beforeRemoteNight.hierarchy.elements.find(e => e.kind === 'background')!.id;
      const dragInterruptBox = (await nightSlider.boundingBox())!;
      await page.mouse.move(dragInterruptBox.x + dragInterruptBox.width * 0.5, dragInterruptBox.y + dragInterruptBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(dragInterruptBox.x + dragInterruptBox.width * 0.9, dragInterruptBox.y + dragInterruptBox.height / 2, { steps: 3 });
      const remoteNight = await page.request.post(
        new URL('/projects/' + beforeRemoteNight.projectId + '/scene/commands', page.url()).href,
        {
          headers: { 'x-csrf-token': token },
          data: {
            command: {
              commandId: 'remote-night-interrupt',
              expectedRevision: beforeRemoteNight.revisionId,
              target: bgId,
              edit: { type: 'SetSceneNight', night: { amount: 0.25, tint: '#263666', reels: 0.5 } },
            },
          },
        },
      );
      expect(remoteNight.ok()).toBe(true);
      await expect(page.locator('.la-time output').first()).toHaveText('25%');
      await page.mouse.up();
      expect((await readScene()).night?.amount).toBe(0.25);

      // 10) Active Night drag interrupted by remote background artwork lock (observable disabled state, no fixed sleep).
      const beforeLock = await readScene();
      const lockDragBox = (await nightSlider.boundingBox())!;
      await page.mouse.move(lockDragBox.x + lockDragBox.width * 0.25, lockDragBox.y + lockDragBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(lockDragBox.x + lockDragBox.width * 0.75, lockDragBox.y + lockDragBox.height / 2, { steps: 3 });
      const remoteLock = await page.request.post(
        new URL('/projects/' + beforeLock.projectId + '/scene/commands', page.url()).href,
        {
          headers: { 'x-csrf-token': token },
          data: {
            command: {
              commandId: 'remote-bg-artwork-lock',
              expectedRevision: beforeLock.revisionId,
              target: bgId,
              edit: { type: 'SetLock', lock: 'artwork' },
            },
          },
        },
      );
      expect(remoteLock.ok()).toBe(true);
      await expect(nightSlider).toBeDisabled();
      await page.mouse.up();
      expect((await readScene()).night?.amount).toBe(0.25);

      // Unlock background so History restore can run.
      const lockedRev = (await readScene()).revisionId;
      const remoteUnlock = await page.request.post(
        new URL('/projects/' + beforeLock.projectId + '/scene/commands', page.url()).href,
        {
          headers: { 'x-csrf-token': token },
          data: {
            command: {
              commandId: 'remote-bg-unlock',
              expectedRevision: lockedRev,
              target: bgId,
              edit: { type: 'SetLock', lock: null },
            },
          },
        },
      );
      expect(remoteUnlock.ok()).toBe(true);
      await expect(nightSlider).toBeEnabled();

      // 11) Actual History restore separate from Undo/Redo.
      await page.getByRole('button', { name: 'History' }).click();
      await page.getByLabel('Snapshot name').fill('Quarter night');
      await page.getByRole('button', { name: 'Save snapshot' }).click();
      await expect(page.getByRole('button', { name: /Quarter night/ })).toBeVisible();
      await page.getByRole('button', { name: 'History' }).click();
      await edit(() => page.getByRole('button', { name: 'Back to day' }).click());
      expect((await readScene()).night).toBeUndefined();
      await page.getByRole('button', { name: 'History' }).click();
      await page.getByRole('button', { name: /Quarter night/ }).click();
      const restoreBtn = page.getByRole('button', { name: 'Restore scene' });
      await expect(restoreBtn).toBeVisible();
      page.once('dialog', dialog => dialog.accept());
      await restoreBtn.click();
      await expect(page.getByText('Whole scene restored')).toBeVisible();
      await expect(page.getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
      await page.getByRole('button', { name: 'History' }).click();
      expect((await readScene()).night?.amount).toBe(0.25);
    });
  } finally {
    await context.close();
  }
});

test('dragging Night slider and lamp for one minute does not leak WebGL textures or bytes', async ({ page }) => {
  test.setTimeout(100_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.addInitScript(() => {
    let created = 0;
    let deleted = 0;
    let liveBytes = 0;
    let peakBytes = 0;
    const sizes = new WeakMap<WebGLTexture, number>();
    const patch = <T extends object, K extends keyof T>(obj: T, key: K, make: (orig: T[K]) => T[K]) => {
      obj[key] = make(obj[key]);
    };
    for (const gl of [WebGLRenderingContext, WebGL2RenderingContext]) {
      const bound = new WeakMap<WebGLRenderingContext | WebGL2RenderingContext, WebGLTexture | null>();
      patch(gl.prototype, 'createTexture', origCreate => function (this: WebGLRenderingContext | WebGL2RenderingContext) {
        created++;
        return origCreate.call(this);
      });
      patch(gl.prototype, 'bindTexture', origBind => function (
        this: WebGLRenderingContext | WebGL2RenderingContext,
        target: number,
        tex: WebGLTexture | null,
      ) {
        if (target === this.TEXTURE_2D) bound.set(this, tex);
        origBind.call(this, target, tex);
      });
      patch(gl.prototype, 'texImage2D', origTexImage2D => function (
        this: WebGLRenderingContext | WebGL2RenderingContext,
        ...args: unknown[]
      ) {
        if (args[0] === this.TEXTURE_2D && args.length >= 6) {
          const width = args[3];
          const height = args[4];
          const tex = bound.get(this);
          if (tex && typeof width === 'number' && typeof height === 'number') {
            const prev = sizes.get(tex) ?? 0;
            const next = width * height * 4;
            sizes.set(tex, next);
            liveBytes += next - prev;
            if (liveBytes > peakBytes) peakBytes = liveBytes;
          }
        }
        Reflect.apply(origTexImage2D, this, args);
      });
      patch(gl.prototype, 'deleteTexture', origDelete => function (
        this: WebGLRenderingContext | WebGL2RenderingContext,
        tex: WebGLTexture | null,
      ) {
        if (tex) {
          deleted++;
          const prev = sizes.get(tex) ?? 0;
          if (prev) {
            liveBytes -= prev;
            sizes.delete(tex);
          }
        }
        origDelete.call(this, tex);
      });
    }
    Object.defineProperty(window, 'webglMemStats', {
      get: () => ({ created, deleted, live: created - deleted, liveBytes, peakBytes }),
    });
  });

  await withNightEditor(page, async () => {
    await saveCommand(page, () => page.getByLabel('Add light').selectOption('lamp'));
    const nightSlider = page.getByRole('slider', { name: 'Day to night' });
    await saveCommand(page, () => nightSlider.fill('80'));

    const Stats = z.object({
      created: z.number(), deleted: z.number(), live: z.number(), liveBytes: z.number(), peakBytes: z.number(),
    });
    const stats = async () => Stats.parse(await page.evaluate(() => Reflect.get(window, 'webglMemStats') as unknown));
    const beforeSoft = await stats();
    await saveCommand(page, () => page.getByRole('button', { name: 'Soft shadows from the lamp' }).click());
    await expect(page.getByText('The pieces cast soft shadows from the lamp. By day they are hard. Add a sun, and it takes over by day.')).toBeVisible();
    const baseline = await stats();

    const sliderBox = (await nightSlider.boundingBox())!;
    const lampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
    const start = Date.now();
    let cycles = 0;
    while (Date.now() - start < 60_000) {
      // Drag Night slider across values
      await page.mouse.move(sliderBox.x + sliderBox.width * 0.2, sliderBox.y + sliderBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(sliderBox.x + sliderBox.width * 0.9, sliderBox.y + sliderBox.height / 2, { steps: 5 });
      await page.mouse.up();
      // Drag lamp back and forth
      const lampBox = (await lampMark.boundingBox())!;
      const dx = cycles % 2 === 0 ? 30 : -30;
      await page.mouse.move(lampBox.x + lampBox.width / 2, lampBox.y + lampBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(lampBox.x + lampBox.width / 2 + dx, lampBox.y + lampBox.height / 2, { steps: 5 });
      await page.mouse.up();
      cycles++;
    }
    const after = await stats();
    console.log('1-minute drag WebGL stats (soft shadows enabled):', { cycles, beforeSoft, baseline, after });
    expect(cycles).toBeGreaterThanOrEqual(5);
    expect(after.created).toBeGreaterThan(baseline.created);
    expect(after.deleted).toBeGreaterThan(baseline.deleted);
    // Live texture count and live bytes must remain bounded (not grow with cycles).
    expect(after.live - baseline.live).toBeLessThanOrEqual(4);
    expect(after.liveBytes - baseline.liveBytes).toBeLessThanOrEqual(64 * 1024);
  });
});
