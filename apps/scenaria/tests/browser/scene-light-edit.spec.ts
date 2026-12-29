import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { isLamp, isSun } from '@slotbench/scene';
import { applyEdit, LockError } from '../../../../libs/scenaria/scene/index.ts';

async function withEditor(page: Page, enabled: boolean, check: (readScene: () => Promise<BuiltScene>) => Promise<void>) {
  const server = fork('tests/whole-game-preview.ts', ['0', ...(enabled ? ['--scene-lighting'] : [])], { execArgv: ['--import', 'tsx'] });
  try {
    const url: unknown = (await Promise.race([
      once(server, 'message'), once(server, 'exit').then(() => { throw new Error('Lighting preview failed'); }),
    ]))[0];
    await page.goto(z.url().parse(url));
    await page.getByLabel('Username', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).fill('test');
    await page.getByLabel('Password', { exact: true }).press('Enter');
    await page.getByRole('button', { name: /^Whole Game Landscape/ }).click();
    await expect(page.locator('.scene-board canvas')).toBeVisible();
    const projects = z.array(z.object({ projectId: z.string(), name: z.string() })).parse(
      await page.evaluate(async () => (await fetch('/projects')).json() as Promise<unknown>));
    const project = projects.find(({ name }) => name === 'Whole Game')!;
    await check(async () => {
      const response = await page.request.get(new URL('/projects/' + project.projectId + '/scene', page.url()).href);
      return z.object({ scene: BuiltScene }).parse(await response.json()).scene;
    });
  } finally {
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

test('lighting is hidden in the default editor', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await withEditor(page, false, async () => {
    await expect(page.getByLabel('Add light')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Move lamp' })).toHaveCount(0);
  });
});

test('lamp, sun, ground and measured frame choice save through the editor', async ({ page }) => {
  await page.setViewportSize({ width: 1500, height: 900 });
  await withEditor(page, true, async readScene => {
    const baseline = await readScene();
    const token = z.object({ csrfToken: z.string() }).parse(await (await page.request.get(new URL('/session', page.url()).href)).json()).csrfToken;
    const post = (data: object) => page.request.post(new URL('/projects/' + baseline.projectId + '/scene/commands', page.url()).href, {
      headers: { 'x-csrf-token': token }, data,
    });
    const locked = await post({ command: { commandId: 'lock-frame-for-measurement', expectedRevision: baseline.revisionId,
      target: 'frame', edit: { type: 'SetLock', lock: 'artwork' } } });
    expect(locked.ok()).toBe(true);
    const lockedScene = await readScene();
    const choice = { commandId: 'measure-locked-frame', expectedRevision: lockedScene.revisionId,
      target: 'frame', edit: { type: 'SetLightShadows', pieces: [{ id: 'frame', amount: 1 }] } } as const;
    const attempted = { ...choice, edit: { ...choice.edit, pieces: [...choice.edit.pieces] } };
    const confirmation = (() => {
      try {
        applyEdit(lockedScene, attempted, { actor: 'artist', revisionId: 'test-locked-preview' });
      } catch (error) {
        if (!(error instanceof LockError)) throw error;
        return error.confirmation;
      }
      throw new Error('Expected the frame artwork lock to require confirmation');
    })();
    expect(confirmation).toBeTruthy();
    const measured = await post({ command: attempted, confirmation });
    expect(measured.status()).toBe(201);
    const response = await post({ command: {
        commandId: 'unknown-shadow-base', expectedRevision: 'missing-rev', target: 'logo',
        edit: { type: 'SetLightShadows', pieces: [{ id: 'logo', amount: 1 }] },
      } });
    expect(response.status()).toBe(409);
    const unlocked = await post({ command: { commandId: 'unlock-frame-after-measurement', expectedRevision: (await readScene()).revisionId,
      target: 'frame', edit: { type: 'SetLock', lock: null } } });
    expect(unlocked.ok()).toBe(true);
    const reset = await post({ command: { commandId: 'reset-frame-after-measurement', expectedRevision: (await readScene()).revisionId,
      target: 'frame', edit: { type: 'SetLightShadows', pieces: [{ id: 'frame', amount: null }] } } });
    expect(reset.ok()).toBe(true);
    await page.reload();
    const layers = page.locator('.workbench-layers');
    const add = page.getByLabel('Add light');
    const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
    await edit(() => add.selectOption('lamp'));
    const marker = page.getByRole('button', { name: 'Move lamp', exact: true });
    await expect(marker).toBeVisible();
    const lamp = (await readScene()).hierarchy.elements.find(isLamp)!;
    const initial = (await readScene()).layouts.landscape.placements[lamp.id]!.position;
    const box = (await marker.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 30, box.y + box.height / 2 + 25, { steps: 5 });
    expect((await readScene()).layouts.landscape.placements[lamp.id]!.position).toEqual(initial);
    await edit(() => page.mouse.up());
    expect((await readScene()).layouts.landscape.placements[lamp.id]!.position).not.toEqual(initial);
    await edit(() => page.getByRole('button', { name: 'Undo', exact: true }).click());
    expect((await readScene()).layouts.landscape.placements[lamp.id]!.position).toEqual(initial);
    await edit(() => page.getByRole('button', { name: 'Use the light on every piece' }).click());
    const bulk = await readScene();
    expect(bulk.hierarchy.elements.filter(e => e.kind === 'prop').every(e => e.kind === 'prop' && e.lit?.amount === 1)).toBe(true);
    expect(bulk.hierarchy.elements.find(e => e.kind === 'frame')).not.toHaveProperty('lit');
    await layers.getByRole('button', { name: 'Frame', exact: true }).click();
    await edit(() => page.getByRole('combobox', { name: 'Shadow', exact: true }).selectOption('light'));
    const frame = (await readScene()).hierarchy.elements.find(e => e.kind === 'frame');
    expect(frame?.kind === 'frame' && Object.keys(frame.lit?.feet ?? {}).sort()).toEqual(['frame-1', 'frame-bonus', 'frame-portrait']);
    expect(frame?.kind === 'frame' && frame.lit?.feet[frame.variantId]?.y).toBeGreaterThan(0);
    await edit(() => page.getByRole('button', { name: 'Undo', exact: true }).click());
    expect((await readScene()).hierarchy.elements.find(e => e.kind === 'frame')).not.toHaveProperty('lit');
    await edit(() => add.selectOption('sun'));
    const dial = page.getByRole('slider', { name: 'Direction' });
    await expect(dial).toHaveAttribute('aria-valuenow', '45');
    const rise = page.getByRole('spinbutton', { name: 'How high' });
    await rise.fill('50');
    await dial.scrollIntoViewIfNeeded();
    const sunBox = (await dial.boundingBox())!;
    const x = sunBox.x + sunBox.width / 2, y = sunBox.y + sunBox.height / 2;
    await page.mouse.move(x + 14, y);
    await page.mouse.down();
    for (const [dx, dy] of [[0, 14], [-14, 0], [0, -14], [14, 0], [0, 14]] as const) {
      await page.mouse.move(x + dx, y + dy, { steps: 5 });
    }
    expect((await readScene()).hierarchy.elements.find(isSun)?.sun.direction).toBe(45);
    await edit(() => page.mouse.up());
    expect((await readScene()).hierarchy.elements.find(isSun)?.sun.direction).toBe(90);
    await edit(() => rise.press('Enter'));
    expect((await readScene()).hierarchy.elements.find(isSun)?.sun.rise).toBe(50);
    await edit(() => dial.press('End'));
    await edit(() => dial.press('ArrowRight'));
    expect((await readScene()).hierarchy.elements.find(isSun)?.sun.direction).toBe(0);
    await layers.getByRole('button', { name: 'Background', exact: true }).click();
    const ground = page.getByRole('slider', { name: 'Ground line' });
    await expect(ground).toBeVisible();
    const line = (await ground.boundingBox())!;
    await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2);
    await page.mouse.down();
    await page.mouse.move(line.x + line.width / 2, line.y + line.height / 2 + 20, { steps: 5 });
    expect((await readScene()).layouts.landscape.ground).toBeUndefined();
    await edit(() => page.mouse.up());
    const after = await readScene();
    expect(after.layouts.landscape.ground?.top).toBeGreaterThan(baseline.layouts.landscape.size.height / 3);
    expect(after.layouts.portrait?.ground).toEqual(baseline.layouts.portrait?.ground);
    expect(after.looks).toEqual(baseline.looks);
  });
});

test('turning the sun and moving the lamp by touch on a phone each commit once', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await context.newPage();
    await withEditor(page, true, async readScene => {
      await page.getByRole('button', { name: 'Show Inspector' }).click();
      await saveCommand(page, () => page.getByLabel('Add light').selectOption('sun'));
      const dial = page.getByRole('slider', { name: 'Direction' });
      await expect(dial).toHaveAttribute('aria-valuenow', '45');
      expect((await readScene()).hierarchy.elements.find(isSun)?.sun.direction).toBe(45);
      await dial.scrollIntoViewIfNeeded();
      const box = (await dial.boundingBox())!;
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      const touch = await context.newCDPSession(page);
      let writes = 0;
      page.on('request', request => {
        if (request.url().endsWith('/commands') && request.method() === 'POST') writes++;
      });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: x + 12, y }] });
      for (const [dx, dy] of [[0, 12], [-12, 0], [0, -12], [12, 0], [0, 12]] as const) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx, y: y + dy }] });
      }
      expect(writes).toBe(0);
      expect((await readScene()).hierarchy.elements.find(isSun)?.sun.direction).toBe(45);
      await saveCommand(page, () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).hierarchy.elements.find(isSun)?.sun.direction).toBe(90);
      expect(writes).toBe(1);
      await saveCommand(page, () => page.getByLabel('Add light').selectOption('lamp'));
      expect((await readScene()).hierarchy.elements.some(isLamp)).toBe(true);
      await page.getByRole('button', { name: 'Hide Inspector' }).click();
      const marker = page.getByRole('button', { name: 'Move lamp', exact: true });
      await expect(marker).toBeVisible();
      const lampBox = (await marker.boundingBox())!;
      const before = await readScene();
      const lamp = before.hierarchy.elements.find(isLamp)!;
      const position = before.layouts.landscape.placements[lamp.id]!.position;
      const start = { x: lampBox.x + lampBox.width / 2, y: lampBox.y + lampBox.height / 2 };
      const initialWrites = writes;
      expect(initialWrites).toBe(2);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      for (const delta of [12, 20, 32]) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove', touchPoints: [{ x: start.x + delta, y: start.y - delta }],
        });
      }
      expect(writes).toBe(initialWrites);
      expect((await readScene()).layouts.landscape.placements[lamp.id]!.position).toEqual(position);
      await saveCommand(page, () => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).layouts.landscape.placements[lamp.id]!.position).not.toEqual(position);
      expect(writes).toBe(initialWrites + 1);
    });
  } finally {
    await context.close();
  }
});

test('tying and untying a lamp to a piece moves both together via mouse, touch and keyboard', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      const layers = page.locator('.workbench-layers');
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));
      const lamp = (await readScene()).hierarchy.elements.find(isLamp)!;
      const movesWith = page.getByLabel('Moves with');
      await expect(movesWith).toBeVisible();

      // Mark Host as lit, tie to Spin button first, and verify lamp still warns about another lit prop.
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      await edit(() => page.getByRole('combobox', { name: 'Shadow', exact: true }).selectOption('light'));
      await expect(page.getByRole('button', { name: 'Tie the lamp to it' })).toBeVisible();
      await expect(page.getByText('Its shadow then comes from the picture.')).toBeVisible();
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await edit(() => movesWith.selectOption('spin'));
      await expect(page.getByText('A piece that carries the lamp takes its shadow from the picture.')).toBeVisible();

      // Switch directly to lit Host -> clears lit, undo brings lit back, redo re-ties.
      await edit(() => movesWith.selectOption('host'));
      const tiedHost = (await readScene()).hierarchy.elements.find(e => e.id === 'host');
      expect(tiedHost?.kind === 'prop' && tiedHost.children.includes(lamp.id)).toBe(true);
      expect(tiedHost).not.toHaveProperty('lit');

      await edit(() => page.getByRole('button', { name: 'Undo', exact: true }).click());
      const undoneHost = (await readScene()).hierarchy.elements.find(e => e.id === 'host');
      expect(undoneHost?.kind === 'prop' && undoneHost.lit?.amount).toBe(1);

      await edit(() => page.getByRole('button', { name: 'Redo', exact: true }).click());
      expect((await readScene()).hierarchy.elements.find(e => e.id === 'host' && 'children' in e && e.children.includes(lamp.id))).toBeTruthy();

      // Mouse drag of tied lamp moves Host (not lamp's local position).
      const marker = page.getByRole('button', { name: 'Move lamp', exact: true });
      await expect(marker).toBeVisible();
      const beforeDrag = await readScene();
      const hostPosBefore = beforeDrag.layouts.landscape.placements.host!.position;
      const lampPosBefore = beforeDrag.layouts.landscape.placements[lamp.id]!.position;
      const box = (await marker.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 24, box.y + box.height / 2 + 16, { steps: 5 });
      await edit(() => page.mouse.up());
      const afterMouse = await readScene();
      expect(afterMouse.layouts.landscape.placements.host!.position).not.toEqual(hostPosBefore);
      expect(afterMouse.layouts.landscape.placements[lamp.id]!.position).toEqual(lampPosBefore);

      // Touch drag of tied lamp moves Host and commits once on touchEnd.
      const touch = await context.newCDPSession(page);
      const touchBox = (await marker.boundingBox())!;
      const start = { x: touchBox.x + touchBox.width / 2, y: touchBox.y + touchBox.height / 2 };
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [start] });
      for (const delta of [10, 18, 26]) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: start.x + delta, y: start.y - delta }] });
      }
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      const afterTouch = await readScene();
      expect(afterTouch.layouts.landscape.placements.host!.position).not.toEqual(afterMouse.layouts.landscape.placements.host!.position);
      expect(afterTouch.layouts.landscape.placements[lamp.id]!.position).toEqual(lampPosBefore);

      // Keyboard arrow key on tied lamp moves Host, then Undo and Redo after movement.
      await edit(() => marker.press('ArrowRight'));
      const afterKey = await readScene();
      expect(afterKey.layouts.landscape.placements.host!.position.x).toBeGreaterThan(afterTouch.layouts.landscape.placements.host!.position.x);
      await edit(() => page.getByRole('button', { name: 'Undo', exact: true }).click());
      expect((await readScene()).layouts.landscape.placements.host!.position).toEqual(afterTouch.layouts.landscape.placements.host!.position);
      await edit(() => page.getByRole('button', { name: 'Redo', exact: true }).click());
      expect((await readScene()).layouts.landscape.placements.host!.position).toEqual(afterKey.layouts.landscape.placements.host!.position);

      // Dragging the prop (Host) itself moves the lamp mark with it.
      const markerBeforePropDrag = (await marker.boundingBox())!;
      const boardBox = (await page.locator('.scene-board').boundingBox())!;
      const hostPt = { x: boardBox.x + boardBox.width * (240 + 40) / 320, y: boardBox.y + boardBox.height * (90 + 40) / 180 };
      await page.mouse.move(hostPt.x, hostPt.y);
      await page.mouse.down();
      await page.mouse.move(hostPt.x - 16, hostPt.y - 12, { steps: 5 });
      await edit(() => page.mouse.up());
      const markerAfterPropDrag = (await marker.boundingBox())!;
      expect(markerAfterPropDrag.x).toBeLessThan(markerBeforePropDrag.x);
      expect(markerAfterPropDrag.y).toBeLessThan(markerBeforePropDrag.y);

      // Untie from lamp inspector returns lamp to roots.
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await edit(() => page.getByRole('button', { name: 'Untie', exact: true }).click());
      expect((await readScene()).hierarchy.roots.includes(lamp.id)).toBe(true);

      // Tied lamp drag on a locked piece or locked lamp names the element and lock.
      await edit(() => movesWith.selectOption('host'));
      await edit(() => layers.getByRole('button', { name: 'Lock Host', exact: true }).click());
      const lockDialogs: string[] = [];
      page.once('dialog', dialog => { lockDialogs.push(dialog.message()); void dialog.dismiss(); });
      const lockedBox = (await marker.boundingBox())!;
      await page.mouse.move(lockedBox.x + lockedBox.width / 2, lockedBox.y + lockedBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(lockedBox.x + lockedBox.width / 2 + 16, lockedBox.y + lockedBox.height / 2, { steps: 4 });
      await page.mouse.up();
      expect(lockDialogs.length).toBe(1);
      expect(lockDialogs[0]).toContain('Host (all lock)');
      await edit(() => layers.getByRole('button', { name: 'Lock Host', exact: true }).click());
      await edit(() => page.getByRole('button', { name: 'Untie', exact: true }).click());

      // Sun has no Moves with.
      await edit(() => page.getByLabel('Add light').selectOption('sun'));
      await expect(page.getByLabel('Moves with')).toHaveCount(0);
    });
  } finally {
    await context.close();
  }
});

test('ground ring, 1-decimal fields, hanging vs standing carrier drag, and 390px picture strip', async ({ browser }) => {
  const context = await browser.newContext({ hasTouch: true, viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      const layers = page.locator('.workbench-layers');
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));
      const added = await readScene();
      const lamp = added.hierarchy.elements.find(isLamp)!;
      // Standalone lamp starts at 45% height with ring on ground.
      expect(added.layouts.landscape.placements[lamp.id]!.position.y)
        .toBeCloseTo(added.layouts.landscape.size.height * 0.45 - added.layouts.landscape.safeArea.y, 3);
      const ring = page.getByRole('button', { name: 'Spot on the ground', exact: true });
      await expect(ring).toBeVisible();
      await expect(page.getByText('Drag it nearer or farther', { exact: true })).toBeVisible();

      // Reach and Height show at most 1 decimal and never commit on focus/blur alone.
      const reachField = page.getByLabel('Reach', { exact: true });
      const heightField = page.getByLabel('Height above the ground', { exact: true });
      expect((await reachField.inputValue()).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(1);
      expect((await heightField.inputValue()).split('.')[1]?.length ?? 0).toBeLessThanOrEqual(1);
      const exactHeightBefore = lamp.height;
      await heightField.focus();
      await heightField.blur();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBe(exactHeightBefore);

      // Move the lamp up into the sky (above ground.top = 60), then drag the ring up above ground.top.
      const lampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
      await lampMark.focus();
      for (let i = 0; i < 5; i++) await edit(() => lampMark.press('Shift+ArrowUp'));
      const ringBox = (await ring.boundingBox())!;
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y - 200, { steps: 5 });
      await edit(() => page.mouse.up());
      await expect(page.getByText('Drag it nearer or farther', { exact: true })).toHaveCount(0);
      await expect(ring).toHaveClass(/dark/);
      await expect(page.getByText('The ring is above the ground, so the ground stays dark.')).toBeVisible();
      // Clamped at 3% of layout height (180 * 0.03 = 5.4).
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(180 * 0.03, 3);

      await edit(() => page.getByRole('button', { name: 'Put it on the ground', exact: true }).click());
      await expect(ring).not.toHaveClass(/dark/);
      await expect(page.getByText('The ring in the picture shows where it lights the ground. Drag it nearer or farther.')).toBeVisible();

      // Ring keyboard ArrowDown / ArrowUp and undo.
      const beforeKeyH = (await readScene()).hierarchy.elements.find(isLamp)!.height;
      await ring.focus();
      await edit(() => ring.press('Shift+ArrowDown'));
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(beforeKeyH + 10, 3);
      await edit(() => page.getByRole('button', { name: 'Undo', exact: true }).click());
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(beforeKeyH, 3);

      // Standing tied piece (Host at y=90 > top=60) drags ring along without changing height.
      await edit(() => page.getByLabel('Moves with').selectOption('host'));
      const standingLamp = (await readScene()).hierarchy.elements.find(isLamp)!;
      const standingBox = (await page.getByRole('button', { name: 'Move lamp', exact: true }).boundingBox())!;
      await page.mouse.move(standingBox.x + standingBox.width / 2, standingBox.y + standingBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(standingBox.x + standingBox.width / 2, standingBox.y + standingBox.height / 2 - 20, { steps: 4 });
      await edit(() => page.mouse.up());
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(standingLamp.height, 3);

      // Hanging tied piece (Host moved above ground.top=60) keeps floorY lit in one atomic edit + one undo.
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      const yField = page.getByLabel('Y', { exact: true });
      await yField.fill('40');
      await edit(() => yField.press('Enter'));
      const hangingBefore = await readScene();
      const hangingHeightBefore = hangingBefore.hierarchy.elements.find(isLamp)!.height;
      const hangingHostYBefore = hangingBefore.layouts.landscape.placements.host!.position.y;
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      const hangingBox = (await page.getByRole('button', { name: 'Move lamp', exact: true }).boundingBox())!;
      await page.mouse.move(hangingBox.x + hangingBox.width / 2, hangingBox.y + hangingBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(hangingBox.x + hangingBox.width / 2, hangingBox.y + hangingBox.height / 2 - 24, { steps: 4 });
      await edit(() => page.mouse.up());
      const hangingAfter = await readScene();
      expect(hangingAfter.layouts.landscape.placements.host!.position.y).toBeLessThan(hangingHostYBefore);
      expect(hangingAfter.hierarchy.elements.find(isLamp)!.height).toBeGreaterThan(hangingHeightBefore);
      await edit(() => page.getByRole('button', { name: 'Undo', exact: true }).click());
      const hangingUndone = await readScene();
      expect(hangingUndone.layouts.landscape.placements.host!.position.y).toBeCloseTo(hangingHostYBefore, 3);
      expect(hangingUndone.hierarchy.elements.find(isLamp)!.height).toBeCloseTo(hangingHeightBefore, 3);

      // At 390x844 with Inspector open, the picture strip stays visible and touch-drags the ground ring.
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: 'Show Inspector' }).click();
      const stripBoard = (await page.locator('.scene-board').boundingBox())!;
      expect(stripBoard.height).toBeGreaterThan(100);
      const mobileRingBox = (await ring.boundingBox())!;
      expect(mobileRingBox.y + mobileRingBox.height).toBeLessThan(stripBoard.y + stripBoard.height + 20);
      const touch = await context.newCDPSession(page);
      const hBeforeTouch = (await readScene()).hierarchy.elements.find(isLamp)!.height;
      const rx = mobileRingBox.x + mobileRingBox.width / 2, ry = mobileRingBox.y + mobileRingBox.height / 2;
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rx, y: ry }] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: rx, y: ry + 20 }] });
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeGreaterThan(hBeforeTouch);
    });
  } finally {
    await context.close();
  }
});
