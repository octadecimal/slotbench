import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Page } from '@playwright/test';
import { z } from 'zod';
import { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { isLamp, isSun } from '@slotbench/scene';
import { applyEdit, LockError } from '../../../../libs/scenaria/scene/index.ts';
import { tieSceneLight } from '../../../../libs/scenaria/scene/lights.ts';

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

      // No-op pointer click on an offscreen ring does not clamp height or dismiss the hint.
      await heightField.fill('200');
      await edit(() => heightField.press('Enter'));
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBe(200);
      await ring.click();
      await expect(page.getByText('Drag it nearer or farther', { exact: true })).toBeVisible();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBe(200);
      await heightField.fill(String(exactHeightBefore));
      await edit(() => heightField.press('Enter'));

      // Live Height above the ground updates during ring drag before commit.
      const preDragBox = (await ring.boundingBox())!;
      await page.mouse.move(preDragBox.x + preDragBox.width / 2, preDragBox.y + preDragBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(preDragBox.x + preDragBox.width / 2, preDragBox.y + preDragBox.height / 2 + 24, { steps: 3 });
      expect(Number(await heightField.inputValue())).toBeGreaterThan(exactHeightBefore);
      await edit(() => page.mouse.up());
      await expect(page.getByText('Drag it nearer or farther', { exact: true })).toHaveCount(0);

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

      // At 390x844 with Inspector open, the full board fits in the viewport and a right-edge lamp & ring are reachable.
      await edit(() => page.getByLabel('Moves with').selectOption(''));
      const rightLampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
      await rightLampMark.focus();
      for (let i = 0; i < 12; i++) await edit(() => rightLampMark.press('Shift+ArrowRight'));
      await page.setViewportSize({ width: 390, height: 844 });
      await page.getByRole('button', { name: 'Show Inspector' }).click();
      const stripBoard = (await page.locator('.scene-board').boundingBox())!;
      expect(stripBoard.height).toBeGreaterThan(100);
      expect(stripBoard.x + stripBoard.width).toBeLessThanOrEqual(390);
      const mobileLampBox = (await rightLampMark.boundingBox())!;
      expect(mobileLampBox.x + mobileLampBox.width / 2).toBeLessThanOrEqual(390);
      const mobileRingBox = (await ring.boundingBox())!;
      expect(mobileRingBox.x + mobileRingBox.width / 2).toBeLessThanOrEqual(390);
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

test('initial 390px ring center touch without extra setup', async ({ browser }) => {
  const mobileCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  try {
    const page = await mobileCtx.newPage();
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      await page.getByRole('button', { name: 'Show Inspector' }).click();
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));
      const before = await readScene();
      const lamp = before.hierarchy.elements.find(isLamp)!;
      const posBefore = before.layouts.landscape.placements[lamp.id]!.position;
      const ring = page.getByRole('button', { name: 'Spot on the ground', exact: true });
      const box = (await ring.boundingBox())!;
      const touch = await mobileCtx.newCDPSession(page);
      const rx = box.x + box.width / 2, ry = box.y + box.height / 2;
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rx, y: ry }] });
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: rx, y: ry + 24 }] });
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      const after = await readScene();
      expect(after.hierarchy.elements.find(isLamp)!.height).toBeGreaterThan(lamp.height);
      expect(after.layouts.landscape.placements[lamp.id]!.position).toEqual(posBefore);

      // Min-height (5.4): central flame touch-drags lamp, ring rim touch-drags height.
      const heightField = page.getByLabel('Height above the ground', { exact: true });
      await heightField.fill('5.4');
      await edit(() => heightField.press('Enter'));
      const minLamp = (await readScene()).hierarchy.elements.find(isLamp)!;
      const minLampPos = (await readScene()).layouts.landscape.placements[minLamp.id]!.position;
      const lampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
      const minLampBox = (await lampMark.boundingBox())!;
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: minLampBox.x + minLampBox.width / 2, y: minLampBox.y + minLampBox.height / 2 }],
      });
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: minLampBox.x + minLampBox.width / 2 - 20, y: minLampBox.y + minLampBox.height / 2 }],
      });
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).layouts.landscape.placements[minLamp.id]!.position.x).toBeLessThan(minLampPos.x);

      const minRingBox = (await ring.boundingBox())!;
      const minHBefore = (await readScene()).hierarchy.elements.find(isLamp)!.height;
      // Touch ring rim (left side, outside central flame).
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: minRingBox.x + 7, y: minRingBox.y + minRingBox.height / 2 }],
      });
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: minRingBox.x + 7, y: minRingBox.y + minRingBox.height / 2 + 24 }],
      });
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeGreaterThan(minHBefore);

      // Lower-edge overlap (flame at world Y ~ 172, clamped ring also at 172): both flame and ring rim remain independent.
      await lampMark.focus();
      for (let i = 0; i < 9; i++) await edit(() => lampMark.press('Shift+ArrowDown'));
      await heightField.fill('20');
      await edit(() => heightField.press('Enter'));
      const edgeLampPos = (await readScene()).layouts.landscape.placements[minLamp.id]!.position;
      const edgeLampBox = (await lampMark.boundingBox())!;
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: edgeLampBox.x + edgeLampBox.width / 2, y: edgeLampBox.y + edgeLampBox.height / 2 }],
      });
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: edgeLampBox.x + edgeLampBox.width / 2 - 20, y: edgeLampBox.y + edgeLampBox.height / 2 }],
      });
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).layouts.landscape.placements[minLamp.id]!.position.x).toBeLessThan(edgeLampPos.x);

      const edgeRingBox = (await ring.boundingBox())!;
      const edgeHBefore = (await readScene()).hierarchy.elements.find(isLamp)!.height;
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: edgeRingBox.x + 7, y: edgeRingBox.y + edgeRingBox.height / 2 }],
      });
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: edgeRingBox.x + 7, y: edgeRingBox.y + edgeRingBox.height / 2 - 30 }],
      });
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeLessThan(edgeHBefore);
    });
  } finally {
    await mobileCtx.close();
  }
});

test('Put it on the ground foot rule, hanging prop drag, locked height, lower-edge ring, and stale refresh', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      const layers = page.locator('.workbench-layers');
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));

      // Lower-edge ring clamping when floorY > layout.size.height.
      const heightField = page.getByLabel('Height above the ground', { exact: true });
      await heightField.fill('200');
      await edit(() => heightField.press('Enter'));
      const boardBox = (await page.locator('.scene-board').boundingBox())!;
      const ring = page.getByRole('button', { name: 'Spot on the ground', exact: true });
      const edgeBox = (await ring.boundingBox())!;
      expect(edgeBox.y + edgeBox.height / 2).toBeLessThanOrEqual(boardBox.y + boardBox.height);
      expect(edgeBox.y + edgeBox.height / 2).toBeGreaterThan(boardBox.y + boardBox.height - 30);

      // Put it on the ground uses standing carrier's foot (Host at y=130 > top=60).
      await edit(() => page.getByLabel('Moves with').selectOption('host'));
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      const yField = page.getByLabel('Y', { exact: true });
      await yField.fill('130');
      await edit(() => yField.press('Enter'));
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await heightField.fill('6');
      await edit(() => heightField.press('Enter'));
      // Move lamp above ground.top=60 by dragging Host? No, set lamp local y=-100 (flame at 130-100=30 < 60).
      await edit(() => page.getByLabel('Moves with').selectOption(''));
      const lampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
      await lampMark.focus();
      for (let i = 0; i < 6; i++) await edit(() => lampMark.press('Shift+ArrowUp'));
      await edit(() => page.getByLabel('Moves with').selectOption('host'));
      await heightField.fill('10');
      await edit(() => heightField.press('Enter'));
      await expect(page.getByRole('button', { name: 'Put it on the ground', exact: true })).toBeVisible();
      await edit(() => page.getByRole('button', { name: 'Put it on the ground', exact: true }).click());
      const afterGround = await readScene();
      const lampAfterGround = afterGround.hierarchy.elements.find(isLamp)!;
      // Flame is ~30, Host foot is at 130 -> height should be ~100 (landing at foot y=130, not quarter ground y=90).
      expect(lampAfterGround.height).toBeGreaterThan(85);

      // Hanging prop drag through the piece itself (Host at y=40) updates Host Y and lamp height atomically.
      await edit(() => page.getByRole('button', { name: 'Untie', exact: true }).click());
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      await yField.fill('40');
      await edit(() => yField.press('Enter'));
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await edit(() => page.getByLabel('Moves with').selectOption('host'));
      const beforePieceDrag = await readScene();
      const hostPosBefore = beforePieceDrag.layouts.landscape.placements.host!.position;
      const heightBeforePieceDrag = beforePieceDrag.hierarchy.elements.find(isLamp)!.height;
      const safe = beforePieceDrag.layouts.landscape.safeArea;
      const hostPt = {
        x: boardBox.x + boardBox.width * (hostPosBefore.x + safe.x) / 320,
        y: boardBox.y + boardBox.height * (hostPosBefore.y + safe.y - 10) / 180,
      };
      await page.mouse.move(hostPt.x, hostPt.y);
      await page.mouse.down();
      await page.mouse.move(hostPt.x, hostPt.y - 20, { steps: 4 });
      await edit(() => page.mouse.up());
      const afterPieceDrag = await readScene();
      expect(afterPieceDrag.layouts.landscape.placements.host!.position.y).toBeLessThan(hostPosBefore.y);
      expect(afterPieceDrag.hierarchy.elements.find(isLamp)!.height).toBeGreaterThan(heightBeforePieceDrag);

      // Locked-height fallback: artwork lock on lamp keeps height unchanged and moves ring along.
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      const beforeLock = await readScene();
      const lockedLamp = beforeLock.hierarchy.elements.find(isLamp)!;
      await edit(() => page.getByLabel('Protection').selectOption('artwork'));
      const lockedHeight = lockedLamp.height;
      const lockedLampBox = (await lampMark.boundingBox())!;
      await page.mouse.move(lockedLampBox.x + lockedLampBox.width / 2, lockedLampBox.y + lockedLampBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(lockedLampBox.x + lockedLampBox.width / 2, lockedLampBox.y + lockedLampBox.height / 2 - 20, { steps: 4 });
      await edit(() => page.mouse.up());
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(lockedHeight, 3);
      await edit(() => page.getByLabel('Protection').selectOption(''));
      const token = z.object({ csrfToken: z.string() }).parse(await (await page.request.get(new URL('/session', page.url()).href)).json()).csrfToken;

      // Stale refresh during hanging-carrier drag (another tab updates reach and height).
      for (const [withFurtherMove, nextReach, nextHeight] of [[false, 99, 75], [true, 111, 65]] as const) {
        const cur = await readScene();
        const curLamp = cur.hierarchy.elements.find(isLamp)!;
        const dragBox = (await lampMark.boundingBox())!;
        await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
        await page.mouse.down();
        await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2 - 16, { steps: 3 });

        const resp = await page.request.post(new URL('/projects/' + cur.projectId + '/scene/commands', page.url()).href, {
          headers: { 'x-csrf-token': token },
          data: {
            command: {
              commandId: 'remote-lamp-' + withFurtherMove,
              expectedRevision: cur.revisionId,
              target: curLamp.id,
              edit: {
                type: 'SetSceneLight',
                lightKind: 'lamp',
                light: {
                  element: { ...curLamp, reach: nextReach, height: nextHeight },
                  parent: 'host',
                  index: 0,
                  landscape: cur.layouts.landscape.placements[curLamp.id]!,
                  ...(cur.layouts.portrait && { portrait: cur.layouts.portrait.placements[curLamp.id]! }),
                },
              },
            },
          },
        });
        expect(resp.ok()).toBe(true);
        await expect(page.getByText('Drag cancelled. Try again.')).toBeVisible();
        if (withFurtherMove) {
          await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2 - 28, { steps: 3 });
        }
        await page.mouse.up();
        const afterStale = await readScene();
        const remoteLamp = afterStale.hierarchy.elements.find(isLamp)!;
        expect(remoteLamp.reach).toBe(nextReach);
        expect(remoteLamp.height).toBe(nextHeight);
      }

      // Stale refresh between press and FIRST movement (hanging and free lamp).
      for (const [mode, nextReach, nextHeight, dy] of [
        ['hanging-sideways', 123, 85, 0],
        ['hanging-up', 125, 80, -10],
        ['free-sideways', 127, 70, 0],
      ] as const) {
        if (mode === 'free-sideways') {
          await edit(() => page.getByRole('button', { name: 'Untie', exact: true }).click());
        }
        const cur = await readScene();
        const curLamp = cur.hierarchy.elements.find(isLamp)!;
        const dragBox = (await lampMark.boundingBox())!;
        await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
        await page.mouse.down();

        const resp = await page.request.post(new URL('/projects/' + cur.projectId + '/scene/commands', page.url()).href, {
          headers: { 'x-csrf-token': token },
          data: {
            command: {
              commandId: 'remote-press-' + mode,
              expectedRevision: cur.revisionId,
              target: curLamp.id,
              edit: {
                type: 'SetSceneLight',
                lightKind: 'lamp',
                light: {
                  element: { ...curLamp, reach: nextReach, height: nextHeight },
                  ...(mode !== 'free-sideways' && { parent: 'host', index: 0 }),
                  landscape: cur.layouts.landscape.placements[curLamp.id]!,
                  ...(cur.layouts.portrait && { portrait: cur.layouts.portrait.placements[curLamp.id]! }),
                },
              },
            },
          },
        });
        expect(resp.ok()).toBe(true);
        // Wait for controller refresh to receive the remote update before first pointer move.
        await expect(page.getByLabel('Reach')).toHaveValue(String(nextReach));
        await page.mouse.move(dragBox.x + dragBox.width / 2 + 20, dragBox.y + dragBox.height / 2 + dy, { steps: 3 });
        await page.mouse.up();
        const afterPressStale = await readScene();
        const finalLamp = afterPressStale.hierarchy.elements.find(isLamp)!;
        expect(finalLamp.reach).toBe(nextReach);
        expect(finalLamp.height).toBe(nextHeight);
      }
    });
  } finally {
    await context.close();
  }
});

test('Escape during ring drag clears draft/state on reselect, and live ground warning tracks flame position in both directions', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, hasTouch: true });
  try {
    const page = await context.newPage();
    const touch = await context.newCDPSession(page);
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      const layers = page.locator('.workbench-layers');
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));
      const heightField = page.getByLabel('Height above the ground', { exact: true });
      await heightField.fill('60');
      await edit(() => heightField.press('Enter'));

      const ring = page.getByRole('button', { name: 'Spot on the ground', exact: true });
      const ringBox = (await ring.boundingBox())!;
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2 + 30, { steps: 3 });
      expect(Number(await heightField.inputValue())).toBeGreaterThan(65);

      // Escape before releasing cancels ring drag and clears draft; reselect keeps saved height 60.
      await page.keyboard.press('Escape');
      await page.mouse.up();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(60, 4);
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(60, 4);
      await expect(heightField).toHaveValue('60');

      // Hover + no-op click on ring must not commit an unintended height.
      const afterEscBox = (await ring.boundingBox())!;
      await page.mouse.move(afterEscBox.x + afterEscBox.width / 2, afterEscBox.y + afterEscBox.height / 2);
      await page.mouse.down();
      await page.mouse.up();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(60, 4);

      // Subsequent touch drag on the ring must work (not ignored).
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: afterEscBox.x + afterEscBox.width / 2, y: afterEscBox.y + afterEscBox.height / 2 }],
      });
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: afterEscBox.x + afterEscBox.width / 2, y: afterEscBox.y + afterEscBox.height / 2 + 30 }],
      });
      await edit(() => touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }));
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeGreaterThan(65);

      // Live ground warning for both directions:
      // 1) Flame above ground (Y ~ 31), Height 60, ground.top = 60 -> drag flame DOWN 40: pool stays lit at ~91.
      const lampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
      await lampMark.focus();
      for (let i = 0; i < 5; i++) await edit(() => lampMark.press('Shift+ArrowUp'));
      await heightField.fill('60');
      await edit(() => heightField.press('Enter'));
      const boardBox = (await page.locator('.scene-board').boundingBox())!;
      const dy40 = boardBox.height * 40 / 180;
      const downBox = (await lampMark.boundingBox())!;
      await page.mouse.move(downBox.x + downBox.width / 2, downBox.y + downBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(downBox.x + downBox.width / 2, downBox.y + downBox.height / 2 + dy40, { steps: 4 });
      await expect(page.getByText('The ring in the picture shows where it lights the ground. Drag it nearer or farther.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Put it on the ground', exact: true })).toBeHidden();
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();

      // 2) Flame below ground (Y ~ 71), Height 10 (floorY ~ 81 > 60), locked artwork -> drag flame UP 40: crosses to dark!
      await lampMark.focus();
      for (let i = 0; i < 4; i++) await edit(() => lampMark.press('Shift+ArrowDown'));
      await heightField.fill('10');
      await edit(() => heightField.press('Enter'));
      await edit(() => page.getByLabel('Protection').selectOption('artwork'));
      const upBox = (await lampMark.boundingBox())!;
      await page.mouse.move(upBox.x + upBox.width / 2, upBox.y + upBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(upBox.x + upBox.width / 2, upBox.y + upBox.height / 2 - dy40, { steps: 4 });
      await expect(page.getByText('The ring is above the ground, so the ground stays dark.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Put it on the ground', exact: true })).toBeVisible();
      await edit(() => page.mouse.up());
      await expect(page.getByRole('button', { name: 'Put it on the ground', exact: true })).toBeVisible();
    });
  } finally {
    await context.close();
  }
});

test('pending numeric edit, stale standing-carrier untie, and offscreen ring drag from displayed edge', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      const layers = page.locator('.workbench-layers');
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));
      const heightField = page.getByLabel('Height above the ground', { exact: true });
      const reachField = page.getByLabel('Reach', { exact: true });
      await heightField.fill('60');
      await edit(() => heightField.press('Enter'));

      // 1) Valid pending Reach edit + ring drag commits Reach and dragged Height; no-op flame click commits pending Reach.
      await reachField.fill('111');
      const ring = page.getByRole('button', { name: 'Spot on the ground', exact: true });
      const ringBox = (await ring.boundingBox())!;
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2 + 30, { steps: 3 });
      expect(Number(await heightField.inputValue())).toBeGreaterThan(65);
      await edit(() => page.mouse.up());
      await reachField.focus();
      const afterReachRing = (await readScene()).hierarchy.elements.find(isLamp)!;
      expect(afterReachRing.reach).toBe(111);
      expect(afterReachRing.height).toBeGreaterThan(65);

      // Valid pending Reach + flame click commits Reach on blur.
      await reachField.fill('115');
      const lampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
      const lampBox = (await lampMark.boundingBox())!;
      await page.mouse.move(lampBox.x + lampBox.width / 2, lampBox.y + lampBox.height / 2);
      await edit(() => page.mouse.down());
      await page.mouse.up();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.reach).toBe(115);

      // Pending Height edit + ring drag: blur commits Height 42, ring drag starts from post-blur 42, and last gesture wins.
      await heightField.fill('42');
      const postBlurRingBox = (await ring.boundingBox())!;
      await page.mouse.move(postBlurRingBox.x + postBlurRingBox.width / 2, postBlurRingBox.y + postBlurRingBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(postBlurRingBox.x + postBlurRingBox.width / 2, postBlurRingBox.y + postBlurRingBox.height / 2 + 30, { steps: 3 });
      const liveDraggedHeight = Number(await heightField.inputValue());
      expect(liveDraggedHeight).toBeGreaterThan(48);
      expect(liveDraggedHeight).toBeLessThan(65);
      await edit(() => page.mouse.up());
      await reachField.focus();
      const afterHeightDrag = (await readScene()).hierarchy.elements.find(isLamp)!.height;
      expect(afterHeightDrag).toBeGreaterThan(48);
      expect(afterHeightDrag).toBeLessThan(65);

      // Pending Height edit + no-op ring click commits Height 55 on blur without ring override.
      await heightField.fill('55');
      const noopRingBox = (await ring.boundingBox())!;
      await page.mouse.move(noopRingBox.x + noopRingBox.width / 2, noopRingBox.y + noopRingBox.height / 2);
      await edit(() => page.mouse.down());
      await page.mouse.up();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeCloseTo(55, 4);

      // 2) In-bounds near-edge floorY (~176 <= 180) drags smoothly from 176 without jumping from 172,
      // while offscreen floorY (height 200) starts from displayed bottom edge (172).
      await heightField.fill('95');
      await edit(() => heightField.press('Enter'));
      const boardBox = (await page.locator('.scene-board').boundingBox())!;
      const nearEdgeBox = (await ring.boundingBox())!;
      const dy10 = boardBox.height * 10 / 180;
      await page.mouse.move(nearEdgeBox.x + nearEdgeBox.width / 2, nearEdgeBox.y + nearEdgeBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(nearEdgeBox.x + nearEdgeBox.width / 2, nearEdgeBox.y + nearEdgeBox.height / 2 - dy10, { steps: 3 });
      await edit(() => page.mouse.up());
      const afterNearEdge = (await readScene()).hierarchy.elements.find(isLamp)!.height;
      expect(afterNearEdge).toBeGreaterThan(82);

      await heightField.fill('200');
      await edit(() => heightField.press('Enter'));
      const edgeRingBox = (await ring.boundingBox())!;
      const dy30 = boardBox.height * 30 / 180;
      await page.mouse.move(edgeRingBox.x + edgeRingBox.width / 2, edgeRingBox.y + edgeRingBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(edgeRingBox.x + edgeRingBox.width / 2, edgeRingBox.y + edgeRingBox.height / 2 - dy30, { steps: 4 });
      await edit(() => page.mouse.up());
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBeLessThan(75);

      // 3) Stale standing-carrier press: untie in another tab before first movement cancels without moving Host.
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      const yField = page.getByLabel('Y', { exact: true });
      await yField.fill('130');
      await edit(() => yField.press('Enter'));
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await edit(() => page.getByLabel('Moves with').selectOption('host'));
      const beforeUntie = await readScene();
      const hostYBefore = beforeUntie.layouts.landscape.placements.host!.position.y;
      const tiedLamp = beforeUntie.hierarchy.elements.find(isLamp)!;
      const tiedBox = (await lampMark.boundingBox())!;
      await page.mouse.move(tiedBox.x + tiedBox.width / 2, tiedBox.y + tiedBox.height / 2);
      await page.mouse.down();

      const untied = tieSceneLight(beforeUntie, tiedLamp.id, undefined);
      expect(untied.ok).toBe(true);
      if (!untied.ok) throw new Error(untied.reason);
      const token = z.object({ csrfToken: z.string() }).parse(await (await page.request.get(new URL('/session', page.url()).href)).json()).csrfToken;
      const untieResp = await page.request.post(new URL('/projects/' + beforeUntie.projectId + '/scene/commands', page.url()).href, {
        headers: { 'x-csrf-token': token },
        data: {
          command: {
            commandId: 'remote-untie-standing',
            expectedRevision: beforeUntie.revisionId,
            target: tiedLamp.id,
            edit: untied.edit,
          },
        },
      });
      expect(untieResp.ok()).toBe(true);
      await expect(page.getByRole('button', { name: 'Untie', exact: true })).toBeHidden();
      await page.mouse.move(tiedBox.x + tiedBox.width / 2 + 20, tiedBox.y + tiedBox.height / 2 + 20, { steps: 3 });
      await page.mouse.up();
      await expect(page.getByText('Drag cancelled. Try again.')).toBeVisible();
      expect((await readScene()).layouts.landscape.placements.host!.position.y).toBe(hostYBefore);
    });
  } finally {
    await context.close();
  }
});

test('delayed save acknowledgement during stationary ring and flame drags preserves live preview without stale resurrection', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));
      const heightField = page.getByLabel('Height above the ground', { exact: true });
      const reachField = page.getByLabel('Reach', { exact: true });
      const lampMark = page.getByRole('button', { name: 'Move lamp', exact: true });
      const ring = page.getByRole('button', { name: 'Spot on the ground', exact: true });

      // Move lamp above ground (Y ~ 31), Height 60 (lit).
      await lampMark.focus();
      for (let i = 0; i < 5; i++) await edit(() => lampMark.press('Shift+ArrowUp'));
      await heightField.fill('60');
      await edit(() => heightField.press('Enter'));

      // 1) Ring drag while delayed Reach=111 save acknowledges (stationary pointer).
      let releaseDelayed!: () => void;
      let holdNextCommand = true;
      await page.route('**/scene/commands', async route => {
        if (holdNextCommand && route.request().method() === 'POST') {
          holdNextCommand = false;
          await new Promise<void>(resolve => { releaseDelayed = resolve; });
        }
        await route.continue();
      });

      const boardBox = (await page.locator('.scene-board').boundingBox())!;
      const dy50 = boardBox.height * 50 / 180;
      const ringBox = (await ring.boundingBox())!;
      await reachField.fill('111');
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(ringBox.x + ringBox.width / 2, ringBox.y + ringBox.height / 2 - dy50, { steps: 4 });
      expect(Number(await heightField.inputValue())).toBeLessThan(20);
      await expect(page.getByText('The ring is above the ground, so the ground stays dark.')).toBeVisible();
      await expect(ring).toHaveClass(/\bdark\b/);
      const draggedRingY = ((await ring.boundingBox())!).y;

      const ackPromise = page.waitForResponse(r => r.url().endsWith('/scene/commands') && r.request().method() === 'POST' && r.ok());
      releaseDelayed();
      await ackPromise;
      await page.waitForTimeout(100);

      // Stationary pointer must keep dragged height, ring position, and dark warning after ack.
      expect(Number(await heightField.inputValue())).toBeLessThan(20);
      await expect(page.getByText('The ring is above the ground, so the ground stays dark.')).toBeVisible();
      await expect(ring).toHaveClass(/\bdark\b/);
      expect(Math.abs(((await ring.boundingBox())!).y - draggedRingY)).toBeLessThan(2);
      await edit(() => page.mouse.up());
      const afterRingAck = (await readScene()).hierarchy.elements.find(isLamp)!;
      expect(afterRingAck.reach).toBe(111);
      expect(afterRingAck.height).toBeLessThan(20);

      // 2) Flame drag while delayed Reach=115 save acknowledges (stationary pointer).
      await heightField.fill('60');
      await edit(() => heightField.press('Enter'));
      holdNextCommand = true;
      await reachField.fill('115');
      const flameBox = (await lampMark.boundingBox())!;
      const dy20 = boardBox.height * 20 / 180;
      await page.mouse.move(flameBox.x + flameBox.width / 2, flameBox.y + flameBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(flameBox.x + flameBox.width / 2, flameBox.y + flameBox.height / 2 - dy20, { steps: 4 });
      expect(Number(await heightField.inputValue())).toBeGreaterThan(70);

      const flameAck = page.waitForResponse(r => r.url().endsWith('/scene/commands') && r.request().method() === 'POST' && r.ok());
      releaseDelayed();
      await flameAck;
      await page.waitForTimeout(100);
      expect(Number(await heightField.inputValue())).toBeGreaterThan(70);
      await edit(() => page.mouse.up());
      const afterFlameAck = (await readScene()).hierarchy.elements.find(isLamp)!;
      expect(afterFlameAck.reach).toBe(115);
      expect(afterFlameAck.height).toBeGreaterThan(70);
      await page.unroute('**/scene/commands');

      // 3) Incompatible remote change cancels ring drag and never resurrects stale draft.
      await heightField.fill('60');
      await edit(() => heightField.press('Enter'));
      const cur = await readScene();
      const curLamp = cur.hierarchy.elements.find(isLamp)!;
      const incompatBox = (await ring.boundingBox())!;
      await page.mouse.move(incompatBox.x + incompatBox.width / 2, incompatBox.y + incompatBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(incompatBox.x + incompatBox.width / 2, incompatBox.y + incompatBox.height / 2 - dy50, { steps: 4 });
      expect(Number(await heightField.inputValue())).toBeLessThan(20);

      const token = z.object({ csrfToken: z.string() }).parse(await (await page.request.get(new URL('/session', page.url()).href)).json()).csrfToken;
      const remoteResp = await page.request.post(new URL('/projects/' + cur.projectId + '/scene/commands', page.url()).href, {
        headers: { 'x-csrf-token': token },
        data: {
          command: {
            commandId: 'remote-incompat-ring',
            expectedRevision: cur.revisionId,
            target: curLamp.id,
            edit: {
              type: 'SetSceneLight',
              lightKind: 'lamp',
              light: {
                element: { ...curLamp, height: 88 },
                landscape: cur.layouts.landscape.placements[curLamp.id]!,
                ...(cur.layouts.portrait && { portrait: cur.layouts.portrait.placements[curLamp.id]! }),
              },
            },
          },
        },
      });
      expect(remoteResp.ok()).toBe(true);
      await expect(heightField).toHaveValue('88');
      await page.mouse.up();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBe(88);
    });
  } finally {
    await context.close();
  }
});

test('direct standing-carrier drag cancels on remote lamp Height edit without stale preview resurrection, while compatible edits keep dragging', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await withEditor(page, true, async readScene => {
      const edit = (action: () => Promise<unknown>) => saveCommand(page, action);
      const layers = page.locator('.workbench-layers');
      await edit(() => page.getByLabel('Add light').selectOption('lamp'));
      const heightField = page.getByLabel('Height above the ground', { exact: true });
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      const yField = page.getByLabel('Y', { exact: true });
      await yField.fill('130');
      await edit(() => yField.press('Enter'));
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await edit(() => page.getByLabel('Moves with').selectOption('host'));
      await heightField.fill('10');
      await edit(() => heightField.press('Enter'));

      // Press directly on Host's artwork (not the flame button), keeping Host selected.
      const before = await readScene();
      const hostPos = before.layouts.landscape.placements.host!.position;
      const safe = before.layouts.landscape.safeArea;
      const boardBox = (await page.locator('.scene-board').boundingBox())!;
      const hostPt = {
        x: boardBox.x + boardBox.width * (hostPos.x + safe.x) / 320,
        y: boardBox.y + boardBox.height * (hostPos.y + safe.y - 10) / 180,
      };
      await page.mouse.move(hostPt.x, hostPt.y);
      await page.mouse.down();
      await page.mouse.move(hostPt.x + 15, hostPt.y, { steps: 3 });

      const token = z.object({ csrfToken: z.string() }).parse(await (await page.request.get(new URL('/session', page.url()).href)).json()).csrfToken;
      const lamp = before.hierarchy.elements.find(isLamp)!;
      const remoteHeight = await page.request.post(new URL('/projects/' + before.projectId + '/scene/commands', page.url()).href, {
        headers: { 'x-csrf-token': token },
        data: {
          command: {
            commandId: 'remote-height-standing-carrier',
            expectedRevision: before.revisionId,
            target: lamp.id,
            edit: {
              type: 'SetSceneLight',
              lightKind: 'lamp',
              light: {
                element: { ...lamp, height: 88 },
                parent: 'host',
                index: 0,
                landscape: before.layouts.landscape.placements[lamp.id]!,
                ...(before.layouts.portrait && { portrait: before.layouts.portrait.placements[lamp.id]! }),
              },
            },
          },
        },
      });
      expect(remoteHeight.ok()).toBe(true);
      await expect(page.getByText('Drag cancelled. Try again.')).toBeVisible();
      await page.mouse.up();
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBe(88);
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await expect(heightField).toHaveValue('88');

      // Press directly on standing Host before first motion + remote Height 45 cancels without moving Host.
      const beforePress = await readScene();
      const pressLamp = beforePress.hierarchy.elements.find(isLamp)!;
      await page.mouse.move(hostPt.x, hostPt.y);
      await page.mouse.down();
      const pressRefresh = page.waitForResponse(
        r => r.url().endsWith('/scene') && r.request().method() === 'GET' && r.ok(),
      );
      const remotePressHeight = await page.request.post(new URL('/projects/' + beforePress.projectId + '/scene/commands', page.url()).href, {
        headers: { 'x-csrf-token': token },
        data: {
          command: {
            commandId: 'remote-height-standing-press',
            expectedRevision: beforePress.revisionId,
            target: pressLamp.id,
            edit: {
              type: 'SetSceneLight',
              lightKind: 'lamp',
              light: {
                element: { ...pressLamp, height: 45 },
                parent: 'host',
                index: 0,
                landscape: beforePress.layouts.landscape.placements[pressLamp.id]!,
                ...(beforePress.layouts.portrait && { portrait: beforePress.layouts.portrait.placements[pressLamp.id]! }),
              },
            },
          },
        },
      });
      expect(remotePressHeight.ok()).toBe(true);
      await pressRefresh;
      await page.mouse.move(hostPt.x + 20, hostPt.y, { steps: 3 });
      await page.mouse.up();
      await expect(page.getByText('Drag cancelled. Try again.')).toBeVisible();
      expect((await readScene()).layouts.landscape.placements.host!.position.x).toBe(hostPos.x);
      expect((await readScene()).hierarchy.elements.find(isLamp)!.height).toBe(45);

      // Compatible save (remote Logo move) while dragging standing Host keeps Host drag active.
      const beforeCompat = await readScene();
      const logoPos = beforeCompat.layouts.landscape.placements.logo!.position;
      await page.mouse.move(hostPt.x, hostPt.y);
      await page.mouse.down();
      await page.mouse.move(hostPt.x + 15, hostPt.y, { steps: 3 });
      const compatRefresh = page.waitForResponse(
        r => r.url().endsWith('/scene') && r.request().method() === 'GET' && r.ok(),
      );
      const compatLogo = await page.request.post(new URL('/projects/' + beforeCompat.projectId + '/scene/commands', page.url()).href, {
        headers: { 'x-csrf-token': token },
        data: {
          command: {
            commandId: 'remote-logo-compat',
            expectedRevision: beforeCompat.revisionId,
            target: 'logo',
            edit: { type: 'MoveElement', layout: 'landscape', position: { x: logoPos.x + 5, y: logoPos.y } },
          },
        },
      });
      expect(compatLogo.ok()).toBe(true);
      await compatRefresh;
      await edit(() => page.mouse.up());
      expect((await readScene()).layouts.landscape.placements.host!.position.x).not.toBe(hostPos.x);

      // Stationary carrier resize with remote Height 77 cancels without stale preview or unintended resize save.
      await layers.getByRole('button', { name: 'Host', exact: true }).click();
      const beforeResize = await readScene();
      const resizeScaleBefore = beforeResize.layouts.landscape.placements.host!.scaleX;
      const resizeLamp = beforeResize.hierarchy.elements.find(isLamp)!;
      const resizeHandle = page.getByRole('button', { name: 'Resize selection', exact: true });
      const resizeBox = (await resizeHandle.boundingBox())!;
      await page.mouse.move(resizeBox.x + resizeBox.width / 2, resizeBox.y + resizeBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(resizeBox.x + resizeBox.width / 2 + 20, resizeBox.y + resizeBox.height / 2 + 20, { steps: 3 });

      const remoteResizeHeight = await page.request.post(new URL('/projects/' + beforeResize.projectId + '/scene/commands', page.url()).href, {
        headers: { 'x-csrf-token': token },
        data: {
          command: {
            commandId: 'remote-height-carrier-resize',
            expectedRevision: beforeResize.revisionId,
            target: resizeLamp.id,
            edit: {
              type: 'SetSceneLight',
              lightKind: 'lamp',
              light: {
                element: { ...resizeLamp, height: 77 },
                parent: 'host',
                index: 0,
                landscape: beforeResize.layouts.landscape.placements[resizeLamp.id]!,
                ...(beforeResize.layouts.portrait && { portrait: beforeResize.layouts.portrait.placements[resizeLamp.id]! }),
              },
            },
          },
        },
      });
      expect(remoteResizeHeight.ok()).toBe(true);
      await expect(page.getByText('Drag cancelled. Try again.')).toBeVisible();
      await page.mouse.up();
      const afterResize = await readScene();
      expect(afterResize.layouts.landscape.placements.host!.scaleX).toBe(resizeScaleBefore);
      expect(afterResize.hierarchy.elements.find(isLamp)!.height).toBe(77);
      await layers.getByRole('button', { name: 'Lamp', exact: true }).click();
      await expect(heightField).toHaveValue('77');

      // Night group: slider from Day to 100%, Keep the reels bright, Color of the night, Soft shadows from the lamp, Back to day, undo/redo.
      const nightSlider = page.getByRole('slider', { name: 'Day to night' });
      await expect(nightSlider).toBeVisible();
      await expect(page.getByText('Darkens the scene and lets its lamp do the work. Your pictures stay as they are.')).toBeVisible();
      await edit(() => nightSlider.fill('80'));
      expect((await readScene()).night).toEqual({ amount: 0.8, tint: '#263666', reels: 0.5 });

      const reelsSlider = page.getByRole('slider', { name: 'Keep the reels bright' });
      await expect(reelsSlider).toHaveValue('50');
      await edit(() => reelsSlider.fill('75'));
      expect((await readScene()).night?.reels).toBe(0.75);

      const nightColor = page.getByLabel('Color of the night');
      await edit(() => nightColor.fill('#1a2b4c'));
      expect((await readScene()).night?.tint).toBe('#1a2b4c');

      const softShadowsBtn = page.getByRole('button', { name: 'Soft shadows from the lamp' });
      await expect(softShadowsBtn).toBeVisible();
      await edit(() => softShadowsBtn.click());
      await expect(page.getByText('The pieces cast soft shadows from the lamp. By day they are hard. Add a sun, and it takes over by day.')).toBeVisible();

      // Undo soft shadows -> button returns.
      await edit(() => page.getByRole('button', { name: 'Undo' }).click());
      await expect(softShadowsBtn).toBeVisible();

      // Back to day removes night in one edit and undo restores it.
      await edit(() => page.getByRole('button', { name: 'Back to day' }).click());
      expect((await readScene()).night).toBeUndefined();
      await edit(() => page.getByRole('button', { name: 'Undo' }).click());
      expect((await readScene()).night).toEqual({ amount: 0.8, tint: '#1a2b4c', reels: 0.75 });
    });
  } finally {
    await context.close();
  }
});
