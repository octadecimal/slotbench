import { fork } from 'node:child_process';
import { once } from 'node:events';
import { expect, test, type Frame, type Page } from '@playwright/test';
import sharp from 'sharp';
import { z } from 'zod';
import { ApplyCandidate, JobSnapshot, JobView, SubmitRefinement } from '../../../../libs/scenaria/contracts/index.ts';
import { CandidateBody, RefinementBody, SceneBody } from '../response.ts';
import { steppedBasePrompt } from '../live-provider.ts';
import { saveAndReread } from './reread.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
function marksRequest(value: unknown) {
  const request = SubmitRefinement.parse(value);
  const { change } = request.payload;
  if (change.kind !== 'mask') throw new Error('Expected a mask refinement');
  return { ...request, payload: { ...request.payload, change } };
}

async function signIn(page: Page, username: string) {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
}

test('concept progress advances in place and reappears after reload', async ({ page }) => {
  const server = fork('tests/live-preview.ts', ['0', '--plate-first', '--concept-progress'], { execArgv: ['--import', 'tsx'] });
  try {
    const address: unknown = (await Promise.race([once(server, 'message'), once(server, 'exit').then(() => { throw new Error('Preview failed'); })]))[0];
    const url = z.string().parse(address);
    await page.goto(url);
    await signIn(page, 'artist');
    await page.getByLabel('Scene prompt').fill('A paper garden with a blue arch');
    await button(page, 'Generate concept').click();
    await expect(page.getByText('Generating concept', { exact: true })).toBeVisible();
    server.send('concept-step-1');
    const first = page.getByText('Generating concept · Step 3 of 10', { exact: true });
    await expect(first).toBeVisible();
    await page.reload();
    await expect(first).toBeVisible();
    server.send('concept-step-2');
    await expect(page.getByText('Generating concept · Step 7 of 10', { exact: true })).toBeVisible();
    server.send('concept-finish');
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    await expect(page.getByText(/Generating concept · Step/)).toHaveCount(0);
  } finally {
    await page.close();
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
});

test('a confirmed concept builds independent editable layers and reopens with the saved prop visibility', async ({ page }) => {
  const server = fork('tests/live-preview.ts', ['0', '--plate-first'], { execArgv: ['--import', 'tsx'] });
  try {
    const address: unknown = (await Promise.race([once(server, 'message'), once(server, 'exit').then(() => { throw new Error('Preview failed'); })]))[0];
    const url = z.string().parse(address);
    await page.goto(url);
    await signIn(page, 'artist');
    await page.getByLabel('Scene prompt').fill('A ceramic courtyard with copper trim, a clay jar and a bronze lantern');
    await button(page, 'Generate concept').click();
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    const prop = button(page, 'Left subject');
    await expect(prop).toBeVisible({ timeout: 20000 });
    await button(page, 'Compare concept').click();
    await expect(page.getByText('Concept / Scene')).toBeVisible();
    await button(page, 'Done reviewing').click();
    await prop.click();
    const [changed] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/scene/commands')),
      button(page, 'Hide').click(),
    ]);
    expect(changed.ok()).toBe(true);
    await page.reload();
    await prop.click();
    await expect(button(page, 'Show')).toBeVisible();
    await button(page, 'Right subject').click();
    await expect(button(page, 'Hide')).toBeVisible();
  } finally {
    await page.close();
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
});

// The previous document can still refresh the same URL while navigating.
// Match a request started after the main frame commits, then read its own response.
async function reloadAndRead(page: Page, suffix: string) {
  let committed = false;
  function navigated(frame: Frame) {
    if (frame === page.mainFrame()) committed = true;
  }
  page.on('framenavigated', navigated);
  try {
    const [request] = await Promise.all([
      page.waitForRequest(r => committed && r.method() === 'GET' && r.url().endsWith(suffix)),
      page.reload(),
    ]);
    const response = await request.response();
    if (!response) throw new Error('Request failed after reload: ' + suffix);
    expect(response.ok()).toBe(true);
    return response;
  } finally { page.off('framenavigated', navigated); }
}

async function withProject(page: Page, check: (server: ReturnType<typeof fork>, url: string) => Promise<void>,
  args: string[] = []) {
  const server = fork('tests/live-preview.ts', args, { execArgv: ['--import', 'tsx'] });
  try {
    const address: unknown = (await Promise.race([once(server, 'message'), once(server, 'exit').then(() => { throw new Error('Preview failed'); })]))[0];
    const url = z.string().parse(address);
    await page.goto(url);
    await signIn(page, 'artist');
    await page.getByRole('button', { name: /Lantern garden/ }).click();
    await expect(button(page, 'Garden')).toBeVisible();
    await check(server, url);
  } finally {
    if (!page.isClosed()) await page.unrouteAll({ behavior: 'wait' });
    await page.close();
    if (server.connected) {
      const exit = once(server, 'exit');
      server.disconnect();
      await exit;
    }
  }
}

test('narrow concept review and prompt Escape keep their controls and draft reachable', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Left lantern').click();
    const prompt = page.getByLabel('Refinement prompt');
    await prompt.fill('Keep this draft');
    await prompt.press('Escape');
    await expect(prompt).toBeFocused();
    await expect(prompt).toHaveValue('Keep this draft');
    await page.setViewportSize({ width: 1000, height: 720 });
    await page.getByText('Tools', { exact: true }).click();
    await button(page, 'Compare concept').click();
    await expect(button(page, 'Done reviewing')).toBeVisible();
    await page.getByRole('slider', { name: 'Zoom' }).press('Escape');
    await expect(button(page, 'Done reviewing')).toBeHidden();
    await expect(page.getByRole('region', { name: 'Scene canvas' })).toBeFocused();
  });
});

test('failed Chat actions show one alert without opening Inspector', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Left lantern').click();
    await page.setViewportSize({ width: 1000, height: 720 });
    const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
    const prompt = page.getByLabel('Refinement prompt');
    await prompt.fill('Keep this draft');
    await page.route('**/refinements', route => route.fulfill({ status: 409, json: { code: 'conflict' } }), { times: 1 });
    await button(page, 'Generate variant').click();
    const refused = page.getByRole('alert').filter({ hasText: 'Check the latest artwork and active jobs' });
    await expect(refused).toBeVisible();
    await expect(prompt).toHaveValue('Keep this draft');
    await expect(inspector).toBeHidden();

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(refused).toHaveCount(1);
    await button(page, 'Hide Inspector').click();
    await page.route('**/files/painting', route => route.fulfill({ status: 503 }), { times: 1 });
    await button(page, 'Compare Left lantern · Check the left edge.').click();
    const failed = page.getByRole('alert').filter({ hasText: 'Preview unavailable' });
    await expect(failed).toBeVisible();
    await expect(failed).toHaveCount(1);
    await expect(inspector).toBeHidden();
    await expect(button(page, 'Compare Left lantern · Check the left edge.')).toBeFocused();
    await button(page, 'Show Inspector').click();
    await expect(failed).toBeVisible();
    await expect(failed).toHaveCount(1);
  });
});

test('Escape preserves cutout marks during a stroke and after closing a narrow Inspector', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Left lantern').click();
    await button(page, 'Refine cutout').click();
    const overlay = page.getByRole('img', { name: 'Mark source' });
    await overlay.hover();
    await page.mouse.down();
    try {
      await page.keyboard.press('Escape');
      await expect(overlay).toBeVisible();
    } finally { await page.mouse.up(); }
    await expect(overlay.locator('polyline')).toHaveCount(1);
    await page.setViewportSize({ width: 700, height: 720 });
    await expect(page.getByRole('separator', { name: 'Resize Inspector' })).toBeHidden();
    await page.getByRole('slider', { name: 'Zoom' }).press('Escape');
    await expect(button(page, 'Show Inspector')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(overlay.locator('polyline')).toHaveCount(1);
    await button(page, 'Show Inspector').click();
    await expect(button(page, 'Refine marked area')).toBeEnabled();
  });
});

test('History compares archive-only artwork without offering a restore', async ({ page }) => {
  await withProject(page, async () => {
    const canvas = page.locator('.scene-board canvas');
    async function lanternPixel() {
      const { data, info } = await sharp(await canvas.screenshot()).removeAlpha().raw().toBuffer({ resolveWithObject: true });
      const index = (Math.floor(info.height * 142 / 180) * info.width + Math.floor(info.width * 26 / 320)) * 3;
      return [...data.subarray(index, index + 3)];
    }
    await expect.poll(lanternPixel).toEqual([116, 62, 40]);
    await button(page, 'History').click();
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/scene/history/older')),
      page.getByRole('button', { name: /Prompt · older-prompt/ }).click(),
    ]);
    expect(response.status()).toBe(200);
    await expect(page.getByText('Snapshot / Current')).toBeVisible();
    await expect.poll(lanternPixel).toEqual([139, 193, 215]);
    await expect(page.getByText(/cannot be restored/)).toBeVisible();
    await expect(button(page, 'Restore scene')).toBeDisabled();
    await expect(page.getByText('No restorable differences.')).toHaveCount(0);
    await page.getByRole('separator', { name: 'Compare scenes' }).press('Home');
    await expect.poll(lanternPixel).toEqual([116, 62, 40]);
    await button(page, 'Back to history').click();
    await expect(page.getByLabel('Snapshot name')).toBeEnabled();
  }, ['0', '--archive']);
});

test('private files and SSE survive reopening, pending edits and artwork stay with their owner', async ({ page, context }) => {
  await withProject(page, async (server, url) => {
    await reloadAndRead(page, '/files/plate-1');
    await button(page, 'Garden').click();
    await button(page, 'Solo').click();
    await expect(page.locator('canvas')).toHaveAttribute('width', '320');
    await button(page, 'Solo').click();
    await button(page, 'Left lantern').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
    await button(page, 'Inspect Left lantern').click();
    await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
    await button(page, 'Refine cutout').click();
    await expect(button(page, 'Keep')).toBeVisible();
    await button(page, 'Done reviewing').click();
    server.send('automatic');
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-2');
    const tab = await context.newPage();
    await tab.goto(url);
    const writes: string[] = [];
    await page.route('**/scene/commands', route => {
      writes.push(route.request().postData()!);
      return route.abort();
    });
    await button(page, 'Hide').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    const prompts: string[] = [];
    page.on('dialog', async dialog => { prompts.push(dialog.type()); await dialog.dismiss(); });
    await button(page, 'Sign out').click();
    expect(prompts).toEqual(['confirm']);
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    // Hold sign-out before the server can respond. Other tabs must hide the
    // draft immediately, including when the final HTTP response is lost.
    const release = Promise.withResolvers<void>();
    await tab.route('**/session', async route => {
      if (route.request().method() !== 'DELETE') return route.continue();
      await release.promise;
      await route.fetch();
      await route.abort();
    });
    try {
      await button(tab, 'Sign out').click();
      await expect(page.getByText('Connecting to Scenaria…')).toBeVisible({ timeout: 3000 });
      await expect(page.locator('canvas')).toBeHidden();
      await expect(button(page, 'Left lantern')).toBeHidden();
    } finally { release.resolve(); }
    await expect(tab.getByText(/Could not verify sign-out/)).toBeVisible();
    await expect(page.locator('canvas')).toHaveCount(0, { timeout: 10000 });
    await expect(button(page, 'Sign in')).toBeVisible({ timeout: 10000 });
    await signIn(page, 'other');
    await expect(page.getByText('Your first project will appear here.')).toBeVisible();
    await expect(page.getByText(/lantern/i)).toHaveCount(0);
    expect(prompts).toEqual(['confirm']);
    expect(writes).toHaveLength(1);
    await tab.close();
  });
});

test('an unconfirmed sign-out hides an unsaved scene until its owner explicitly continues', async ({ page, context }) => {
  await withProject(page, async (_, url) => {
    const tab = await context.newPage();
    await tab.goto(url);
    const writes: string[] = [];
    await page.route('**/scene/commands', route => {
      writes.push(route.request().postData()!);
      return route.abort();
    });
    await button(page, 'Left lantern').click();
    await button(page, 'Hide').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    page.once('dialog', dialog => dialog.dismiss());
    await button(page, 'Sign out').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    // The second tab loses its connection before the DELETE reaches the API.
    await tab.route('**/session', route => route.request().method() === 'DELETE' ? route.abort() : route.continue());
    await button(tab, 'Sign out').click();
    await expect(tab.getByText(/Could not verify sign-out/)).toBeVisible();
    await tab.close();
    await expect(page.locator('canvas')).toBeHidden();
    await expect(button(page, 'Continue session')).toBeVisible({ timeout: 10000 });
    await expect(button(page, 'Left lantern')).toBeHidden();
    await button(page, 'Continue session').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    await expect(button(page, 'Show')).toBeVisible();
    expect(new Set(writes).size).toBe(1);
  });
});

// Stall the first browser decode, then fire the image deadline on demand.
// Keep the real bitmap so the test can verify disposal even after a retry.
function stallDecode() {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  AbortSignal.timeout = ms => ms === 15000 ? deadline.signal : timeout(ms);
  const decode = window.createImageBitmap.bind(window);
  window.createImageBitmap = new Proxy(decode, {
    apply(target, receiver, args) {
      const decoded: unknown = Reflect.apply(target, receiver, args);
      if (!(decoded instanceof Promise)) throw new Error('Expected an image promise');
      const result = decoded.then((value: unknown) => {
        if (!(value instanceof ImageBitmap)) throw new Error('Expected an image bitmap');
        return value;
      });
      if (!(args[0] instanceof Blob)) return result;
      window.createImageBitmap = decode;
      AbortSignal.timeout = timeout;
      return result.then(bitmap => new Promise<ImageBitmap>(resolve => {
        const state = document.documentElement.dataset;
        window.addEventListener('expire-decode', () => deadline.abort(), { once: true });
        window.addEventListener('release-decode', () => {
          resolve(bitmap);
          setTimeout(() => { state.closed = String(bitmap.width === 0); }, 0);
        }, { once: true });
        state.stalled = 'true';
      }));
    },
  });
}

test('a stalled decode releases the initial scene for retry and closes the late bitmap', async ({ page }) => {
  await withProject(page, async () => {
    await page.addInitScript(stallDecode);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-stalled', 'true');
    await page.evaluate(() => window.dispatchEvent(new Event('expire-decode')));
    await expect(page.getByRole('alert').filter({ hasText: 'Scene unavailable.' })).toBeVisible();
    await button(page, 'Try again').click({ timeout: 4000 });
    await expect(button(page, 'Garden')).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('release-decode')));
    await expect(page.locator('html')).toHaveAttribute('data-closed', 'true');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  });
});

test('a stalled decode on a rebased save retries the same command without losing queued edits', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Right lantern').click();
    const requests: string[] = [];
    const held = Promise.withResolvers<void>();
    await page.route('**/scene/commands', async route => {
      requests.push(route.request().postData()!);
      await held.promise;
      await route.continue();
    });
    await page.evaluate(stallDecode);
    const x = page.getByLabel('X', { exact: true });
    let rebased: Promise<unknown>;
    try {
      await x.fill('275');
      await x.press('Enter');
      await expect.poll(() => requests.length).toBe(1);
      const refresh = page.waitForResponse('**/jobs');
      server.send('automatic');
      await refresh;
      rebased = page.waitForResponse('**/jobs');
    } finally { held.resolve(); }
    await expect(page.locator('html')).toHaveAttribute('data-stalled', 'true');
    await rebased;
    await button(page, 'Hide').click();
    await page.evaluate(() => window.dispatchEvent(new Event('expire-decode')));
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    await button(page, 'Retry').click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    expect(requests).toHaveLength(3);
    expect(requests[1]).toBe(requests[0]);
    await page.evaluate(() => window.dispatchEvent(new Event('release-decode')));
    await expect(page.locator('html')).toHaveAttribute('data-closed', 'true');
    await expect(x).toHaveValue('275');
    await expect(button(page, 'Show')).toBeVisible();
    await button(page, 'Left lantern').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-2');
  });
});

test('a preview arriving behind a local move leaves the selected prop in place', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill('Cool glass');
    const requests: string[] = [];
    await page.route('**/refinements', async route => {
      requests.push(route.request().postData()!);
      if (requests.length > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await button(page, 'Generate variant').click();
    await expect(page.getByText(/Request not confirmed/)).toBeVisible();
    await expect(page.getByLabel('Refinement prompt')).toHaveValue('Cool glass');
    await button(page, 'Generate variant').click();
    await expect(page.getByLabel('Refinement prompt')).toHaveValue('');
    expect(requests).toEqual([requests[0], requests[0]]);
    const held = Promise.withResolvers<void>();
    const pending = page.waitForRequest('**/scene/commands');
    await page.route('**/scene/commands', async route => {
      await held.promise;
      await route.continue();
    });
    const x = page.getByLabel('X', { exact: true });
    try {
      await x.fill('53');
      await x.press('Enter');
      await pending;
      server.send('finish');
      await expect(button(page, 'Compare candidate 1')).toBeVisible({ timeout: 8000 });
      await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
      await expect(x).toHaveValue('53');
      await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
      await page.getByLabel('Refinement prompt').fill('Try copper');
      await expect(button(page, 'Generate variant')).toBeDisabled();
    } finally { held.resolve(); }
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(x).toHaveValue('53');
    await expect(button(page, 'Generate variant')).toBeEnabled();
    await expect(button(page, 'Compare candidate 2')).toHaveCount(0);
    await button(page, 'Right lantern').click();
    await button(page, 'Inspect Left lantern').click();
    await expect(page.getByText('Current / Candidate')).toBeVisible();
    await expect(page.getByRole('separator', { name: 'Compare scenes' })).toHaveAttribute('aria-valuenow', '33');
  });
});

test('a confirmed prompt clears only the submitted draft after a selection change', async ({ page }) => {
  await withProject(page, async () => {
    const prompt = page.getByLabel('Refinement prompt');
    await button(page, 'Left lantern').click();
    for (const newer of ['', 'New left draft', 'Cool glass']) {
      const held = Promise.withResolvers<void>();
      const committed = Promise.withResolvers<void>();
      await page.route('**/refinements', async route => {
        const response = await route.fetch();
        committed.resolve();
        await held.promise;
        await route.fulfill({ response });
      }, { times: 1 });
      try {
        await prompt.fill('Cool glass');
        await button(page, 'Generate variant').click();
        await committed.promise;
        await button(page, 'Right lantern').click();
        if (newer) {
          await button(page, 'Left lantern').click();
          await prompt.clear();
          await prompt.fill(newer, { timeout: 3000 });
          await button(page, 'Right lantern').click();
        }
      } finally { held.resolve(); }
      await expect(button(page, 'Right lantern')).toHaveAttribute('aria-pressed', 'true');
      await prompt.fill('Right draft');
      await expect(button(page, 'Generate variant')).toBeEnabled();
      await button(page, 'Left lantern').click();
      await expect(prompt).toHaveValue(newer);
      if (!newer) await expect(button(page, 'Generate variant')).toBeDisabled();
    }
  });
});

test('a confirmed mask cannot be submitted twice after a privacy interruption', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Left lantern').click();
    await button(page, 'Refine cutout').click();
    await page.getByRole('img', { name: 'Mark source' }).click();
    const held = Promise.withResolvers<void>();
    const committed = Promise.withResolvers<void>();
    const submit = button(page, 'Refine marked area');
    const writes: string[] = [];
    await page.route('**/refinements', async route => {
      writes.push(z.object({ requestId: z.string() }).parse(route.request().postDataJSON()).requestId);
      const response = await route.fetch();
      committed.resolve();
      await held.promise;
      await route.fulfill({ response });
    });
    const receipt = page.waitForResponse('**/refinements');
    try {
      await submit.click();
      await committed.promise;
      await page.evaluate(() => {
        const channel = new BroadcastChannel('scenaria-session');
        channel.postMessage('signing-out');
        channel.close();
      });
      await expect(page.locator('canvas')).toBeHidden();
    } finally { held.resolve(); }
    expect((await receipt).ok()).toBe(true);
    await button(page, 'Continue session').click({ timeout: 10000 });
    await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
    expect(writes).toHaveLength(1);
    await expect(page.getByRole('img', { name: 'Mark source' })).toHaveCount(0);
  });
});

test('mask edits made while saving survive a late receipt', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Left lantern').click();
    await button(page, 'Refine cutout').click();
    const overlay = page.getByRole('img', { name: 'Mark source' });
    await overlay.click();
    const held = Promise.withResolvers<void>();
    const saved = Promise.withResolvers<void>();
    await page.route('**/refinements', async route => {
      const response = await route.fetch();
      saved.resolve();
      await held.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    const submit = button(page, 'Refine marked area');
    try {
      await submit.click();
      await saved.promise;
      await button(page, 'Remove').click();
      await overlay.hover();
      await page.mouse.down();
    } finally { held.resolve(); }
    // The receipt arrives halfway through the next stroke.
    try {
      await expect(submit).toHaveAttribute('aria-busy', 'false');
      await expect(submit).toBeDisabled();
    } finally { await page.mouse.up(); }
    const send = page.waitForResponse('**/refinements');
    await submit.click();
    const result = await send;
    expect(result.ok()).toBe(true);
    expect(marksRequest(result.request().postDataJSON()).payload.change.marks.map((m: { mode: string }) => m.mode))
      .toEqual(['keep', 'remove']);
  });
});

for (const edit of ['undo', 'redraw', 'undo after receipt', 'interrupted stroke'] as const) {
  test('late mask receipt with ' + edit, async ({ page }) => {
    await withProject(page, async () => {
      await button(page, 'Left lantern').click();
      await button(page, 'Refine cutout').click();
      const overlay = page.getByRole('img', { name: 'Mark source' });
      await overlay.click();
      const held = Promise.withResolvers<void>();
      const saved = Promise.withResolvers<void>();
      await page.route('**/refinements', async route => {
        const response = await route.fetch();
        saved.resolve();
        await held.promise;
        await route.fulfill({ response });
      });
      const submit = button(page, 'Refine marked area');
      try {
        await submit.click();
        await saved.promise;
        if (edit === 'interrupted stroke') {
          await overlay.hover();
          await page.mouse.down();
        } else {
          await overlay.click();
          if (edit !== 'undo after receipt') await button(page, 'Undo mark').click();
          if (edit === 'redraw') {
            await button(page, 'Undo mark').click();
            await overlay.click();
          }
        }
      } finally { held.resolve(); }
      if (edit === 'interrupted stroke') {
        try {
          await expect(submit).toHaveAttribute('aria-busy', 'false');
          await overlay.dispatchEvent('lostpointercapture');
        } finally { await page.mouse.up(); }
      }
      if (edit === 'undo after receipt') {
        await expect(submit).toBeEnabled();
        await button(page, 'Undo mark').click();
        await expect(submit).toBeDisabled();
        await overlay.click();
        await expect(submit).toBeEnabled();
        await button(page, 'Undo mark').click();
        await expect(submit).toBeDisabled();
        await button(page, 'Undo mark').click();
        await overlay.click();
        await expect(submit).toBeEnabled();
      } else if (edit === 'redraw') await expect(submit).toBeEnabled();
      else await expect(submit).toHaveCount(0);
    });
  });
}

test('a save conflict cancels only the unfinished mask stroke', async ({ page }) => {
  await withProject(page, async () => {
    const held = Promise.withResolvers<void>();
    await page.route('**/scene/commands', async route => {
      await held.promise;
      await route.fulfill({ status: 409, json: { code: 'locked' } });
    });
    await button(page, 'Left lantern').click();
    const overlay = page.getByRole('img', { name: 'Mark source' });
    try {
      await button(page, 'Lock Right lantern').click();
      await button(page, 'Refine cutout').click();
      await overlay.click();
      await overlay.hover();
      await page.mouse.down();
      await expect(overlay.locator('polyline')).toHaveCount(2);
    } finally { held.resolve(); }
    await expect(overlay).toHaveCount(0);
    await page.mouse.up();
    page.once('dialog', dialog => dialog.accept());
    await button(page, 'Discard pending edits').click();
    await expect(overlay.locator('polyline')).toHaveCount(1);
    await expect(button(page, 'Undo mark')).toBeEnabled();
    await expect(button(page, 'Refine marked area')).toBeEnabled();
  });
});

test('a stream reset pauses generation until the missed scene revision loads', async ({ page }) => {
  await withProject(page, async server => {
    const reset = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    await page.route('**/events?after=*', async route => {
      await reset.promise;
      await route.fulfill({ contentType: 'text/event-stream', body: 'event: reset\ndata: {}\n\n' });
    }, { times: 1 });
    const prompt = page.getByLabel('Refinement prompt');
    const submit = button(page, 'Generate variant');
    try {
      await page.reload();
      await button(page, 'Left lantern').click();
      await prompt.fill('Amber');
      await expect(submit).toBeEnabled();
      await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
      await page.route('**/scene', async route => {
        await release.promise;
        await route.continue();
      }, { times: 1 });
      const saved = once(server, 'message');
      server.send('automatic');
      await saved;
      const read = page.waitForRequest('**/scene');
      reset.resolve();
      await read;
      await expect(submit).toBeDisabled();
    } finally {
      reset.resolve();
      release.resolve();
    }
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-2');
    await expect(prompt).toHaveValue('Amber');
    await expect(submit).toBeEnabled();
  });
});

test('an unconfirmed mask retries the original request after a new revision', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Left lantern').click();
    await button(page, 'Refine cutout').click();
    await page.getByRole('img', { name: 'Mark source' }).click();
    const writes: string[] = [];
    await page.route('**/refinements', async route => {
      writes.push(route.request().postData()!);
      if (writes.length > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    const submit = button(page, 'Refine marked area');
    await submit.click();
    await expect(page.getByText(/Request not confirmed/)).toBeVisible();
    const tab = await page.context().newPage();
    try {
      await tab.goto(page.url());
      await button(tab, 'Lock Right lantern').click();
      await expect(button(page, 'Lock Right lantern')).toHaveAttribute('aria-pressed', 'true');
    } finally { await tab.close(); }
    await submit.click();
    await expect(submit).toHaveCount(0);
    expect(writes).toEqual([writes[0], writes[0]]);
  });
});

for (const state of ['cancelled', 'blocked', 'failed'] as const) {
  test('a lost receipt for a ' + state + ' request keeps the draft until explicit retry', async ({ page }) => {
    await withProject(page, async server => {
      await button(page, 'Left lantern').click();
      const mask = state === 'cancelled';
      const overlay = page.getByRole('img', { name: 'Mark source' });
      const prompt = page.getByLabel('Refinement prompt');
      if (mask) {
        await button(page, 'Refine cutout').click();
        await overlay.click();
      } else await prompt.fill('Amber');
      const ids: string[] = [];
      const receipt = Promise.withResolvers<void>();
      await page.route('**/refinements', async route => {
        ids.push(z.object({ requestId: z.string() }).parse(route.request().postDataJSON()).requestId);
        if (ids.length === 3) {
          const response = await route.fetch();
          await receipt.promise;
          return route.fulfill({ response });
        }
        if (ids.length > 1) return route.continue();
        await route.fetch();
        await route.abort();
      });
      const submit = button(page, mask ? 'Refine marked area' : 'Generate variant');
      await submit.click();
      await expect(page.getByText(/Request not confirmed/)).toBeVisible();
      if (state === 'cancelled') {
        await button(page, 'Cancel job').click();
        await expect(button(page, 'Cancel job')).toHaveCount(0);
      } else {
        const ended = once(server, 'message');
        server.send(state === 'blocked' ? 'block-old' : 'fail-job');
        await ended;
      }
      await submit.click();
      const outcome = state === 'failed' ? 'failed' : 'was ' + state;
      await expect(page.getByText('The previous request ' + outcome + '. Submit again to start a new job.')).toBeVisible();
      expect(ids).toEqual([ids[0], ids[0]]);
      if (mask) await expect(overlay.locator('polyline')).toHaveCount(1);
      else await expect(prompt).toHaveValue('Amber');
      try {
        if (state === 'blocked') await submit.click();
        else {
          // A Chat event can arrive between pointer-down and pointer-up.
          // Keep any redundant scene read in flight through the release.
          await expect(submit).toBeEnabled();
          await submit.hover();
          await page.route('**/scene', async route => {
            await receipt.promise;
            await route.continue();
          });
          await page.mouse.down();
          server.send('summary');
          await expect(page.getByText('Review notes updated.')).toBeVisible();
          await page.mouse.up();
        }
        await expect.poll(() => ids.length).toBe(3);
        if (mask) await expect(overlay.locator('polyline')).toHaveCount(1);
        else await expect(prompt).toHaveValue('Amber');
      } finally { receipt.resolve(); }
      if (mask) await expect(overlay).toHaveCount(0);
      else await expect(prompt).toHaveValue('');
      expect(ids).toHaveLength(3);
      expect(ids[2]).not.toBe(ids[0]);
    });
  });
}

test('a lost upgrade receipt for a cancelled job requires a fresh confirmation', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    const first = page.waitForResponse('**/control');
    await button(page, 'Retry element').click();
    const original = JobView.parse(await (await first).json()).id;
    const blocked = once(server, 'message');
    server.send('block-old');
    await blocked;
    const ids: string[] = [];
    await page.route('**/control', async route => {
      const body = z.object({ requestId: z.string(), upgradeOf: z.string() }).safeParse(route.request().postDataJSON()).data;
      if (body?.upgradeOf !== original) return route.continue();
      ids.push(body.requestId);
      if (ids.length > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    const upgrade = button(page, 'Use latest workflow');
    page.on('dialog', dialog => dialog.accept());
    await upgrade.click();
    await expect(page.getByText(/Request not confirmed/)).toBeVisible();
    await expect(upgrade).toHaveCount(0);
    await button(page, 'Cancel job').click();
    await upgrade.click();
    await expect(page.getByText(/The previous request was cancelled/)).toBeVisible();
    expect(ids).toEqual([ids[0], ids[0]]);
    await upgrade.click();
    await expect(upgrade).toHaveCount(0);
    expect(ids).toHaveLength(3);
    expect(ids[2]).not.toBe(ids[0]);
  });
});

for (const kind of ['mask', 'retry'] as const) {
  test('blocked ' + kind + ' upgrades the saved request beyond the first Chat page', async ({ page }) => {
    await withProject(page, async server => {
      await button(page, 'Left lantern').click();
      const endpoint = kind === 'mask' ? '**/refinements' : '**/control';
      if (kind === 'mask') {
        await button(page, 'Refine cutout').click();
        await page.getByRole('img', { name: 'Mark source' }).click();
      } else await page.getByLabel('Retry method').selectOption('regenerate');
      const first = page.waitForResponse(endpoint);
      await button(page, kind === 'mask' ? 'Refine marked area' : 'Retry element').click();
      const response = await first;
      expect(response.ok()).toBe(true);
      const original = z.looseObject({ requestId: z.string() }).parse(response.request().postDataJSON());
      const blockedId = JobView.parse(await response.json()).id;
      const blocked = once(server, 'message');
      server.send('block-old');
      await blocked;
      await page.reload();
      await expect(button(page, 'Earlier messages')).toBeVisible();
      await expect(button(page, 'Inspect Left lantern')).toHaveCount(0);
      await expect(page.getByText(/saved workflow is unavailable/)).toBeVisible();
      const writes: string[] = [];
      page.on('request', request => {
        if (request.method() === 'POST') writes.push(request.url());
      });
      page.once('dialog', dialog => dialog.dismiss());
      await button(page, 'Use latest workflow').click();
      expect(writes).toEqual([]);
      const upgraded = page.waitForResponse(endpoint);
      page.once('dialog', dialog => dialog.accept());
      await button(page, 'Use latest workflow').click();
      const latest = await upgraded;
      expect(latest.ok()).toBe(true);
      expect(writes).toEqual([response.url()]);
      const body = z.looseObject({ requestId: z.string() }).parse(latest.request().postDataJSON());
      const upgradeId = JobView.parse(await latest.json()).id;
      expect(body.requestId).not.toBe(original.requestId);
      expect(body).toEqual({ ...original, workflow: 'latest', requestId: body.requestId, upgradeOf: blockedId });
      const details = await reloadAndRead(page, '/refinements/' + blockedId);
      expect(await details.json()).toMatchObject({ upgradedBy: upgradeId, canUpgrade: false });
      await expect(button(page, 'Garden')).toBeVisible();
      await expect(page.getByText(/saved workflow is unavailable/)).toHaveCount(0);
      await expect(button(page, 'Use latest workflow')).toHaveCount(0);
      if (kind === 'mask') await page.route('**/refinements/' + blockedId,
        route => route.fulfill({ status: 503 }), { times: 1 });
      await button(page, 'Cancel job').click();
      if (kind === 'mask') {
        await expect(page.getByText(/saved workflow is unavailable/)).toBeVisible();
        await expect(page.getByText(/Could not load the saved workflow/)).toBeVisible();
        await expect(button(page, 'Use latest workflow')).toHaveCount(0);
        await button(page, 'Retry loading workflow').click();
      }
      await expect(button(page, 'Use latest workflow')).toBeEnabled();
      const replacement = page.waitForResponse(endpoint);
      page.once('dialog', dialog => dialog.accept());
      await button(page, 'Use latest workflow').click();
      const next = await replacement;
      expect(next.ok()).toBe(true);
      expect(z.object({ upgradeOf: z.string() }).parse(next.request().postDataJSON()).upgradeOf).toBe(blockedId);
      expect(JobView.parse(await next.json()).id).not.toBe(upgradeId);
      await button(page, 'Cancel job').click();
      await expect(button(page, 'Use latest workflow')).toBeEnabled();
    });
  });
}

test('a blocked workflow upgrade requires explicit choice and uses a new request', async ({ page }) => {
  await withProject(page, async () => {
    const job: JobView = { id: 'blocked-prompt', state: 'blocked', requestId: 'old', attempt: 1, warning: null,
      progress: 0, result: null, pauseRequested: false };
    await page.route('**/jobs', async route => {
      const response = await route.fetch();
      const snapshot = JobSnapshot.parse(await response.json());
      snapshot.jobs.push(job);
      snapshot.chat.entries.push({ sequence: snapshot.cursor, jobId: job.id, requestId: 'old', attempt: 1,
        message: { kind: 'prompt', elementId: 'left', prompt: 'Amber' } });
      await route.fulfill({ json: snapshot });
    });
    const region = { x: 7, y: 84, width: 39, height: 80 };
    await page.route('**/refinements/blocked-prompt', route => route.fulfill({ json: {
      job, warning: 'The saved workflow is unavailable.', canUpgrade: true, blockedReason: 'unknown_workflow',
      retry: null, upgradedBy: null,
      workflow: { id: 'regenerate', version: 'old' }, elementId: 'left', operation: {
        kind: 'regenerate', prompt: 'Amber', sourceId: 'painting', dimensions: { width: 320, height: 180 },
        region,
      },
    } }));
    const submissions: { requestId: string }[] = [];
    await page.route('**/refinements', route => {
      submissions.push(z.looseObject({ requestId: z.string() }).parse(route.request().postDataJSON()));
      return route.fulfill({ json: { ...job, state: 'queued' } });
    });
    await page.reload();
    await expect(page.getByText('The saved workflow is unavailable.')).toBeVisible();
    await expect(button(page, 'Use latest workflow')).toHaveCount(0);
    Object.assign(region, { x: 6, width: 40 });
    await page.reload();
    await expect(page.getByText('The saved workflow is unavailable.')).toBeVisible();
    page.once('dialog', d => d.dismiss());
    await button(page, 'Use latest workflow').click();
    expect(submissions).toEqual([]);
    page.once('dialog', d => d.accept());
    await button(page, 'Use latest workflow').click();
    await expect.poll(() => submissions.length).toBe(1);
    expect(submissions[0]).toMatchObject({ workflow: 'latest', upgradeOf: job.id, payload: {
      kind: 'refine', elementId: 'left', variantId: 'left-1', change: { kind: 'prompt', prompt: 'Amber' },
    } });
    expect(submissions[0]!.requestId).not.toBe('old');
  });
});

test('whole-prop color keeps the same pivot across comparison, Apply and reopening', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    const x = page.getByLabel('Pivot X', { exact: true });
    await x.fill('13');
    await saveAndReread(page, () => x.press('Enter'));
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    const prompt = page.getByLabel('Refinement prompt');
    await prompt.fill('Make this cobalt blue');
    await button(page, 'Generate variant').click();
    await expect(prompt).toHaveValue('');
    server.send('finish');
    const compare = button(page, 'Compare candidate 1');
    await expect(compare).toBeVisible({ timeout: 8000 });
    const response = page.waitForResponse(r => r.url().includes('/candidates/') && r.request().method() === 'GET');
    await compare.click();
    const item = CandidateBody.parse(await (await response).json());
    expect(item).toMatchObject({ pivot: { x: 13 }, artwork: {
      workflow: { id: 'guided-color', version: 'v1' }, variant: { maskId: 'left-cutout' },
    } });
    await button(page, 'Isolated').click();
    await button(page, 'In scene').click();
    await button(page, 'Apply candidate').click();
    const variant = page.getByLabel('Artwork variant');
    await expect(variant).toHaveValue(item.artwork.variant.id);
    await expect(x).toHaveValue('13');
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(variant).toHaveValue(item.artwork.variant.id);
    await expect(x).toHaveValue('13');
    await variant.selectOption('left-1');
    await expect(x).toHaveValue('13');
  });
});

test('a prompted candidate retains its generated base through comparison, Apply and reopening', async ({ page }) => {
  await withProject(page, async (server, url) => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill(steppedBasePrompt);
    await button(page, 'Generate variant').click();
    await expect(page.getByLabel('Refinement prompt')).toHaveValue('');
    server.send('finish');
    const compare = button(page, 'Compare candidate 1');
    await expect(compare).toBeVisible({ timeout: 8000 });
    const variant = page.getByLabel('Artwork variant');
    await expect(variant).toHaveValue('left-1');
    const comparison = page.waitForResponse(r => r.url().includes('/candidates/') && r.request().method() === 'GET');
    await compare.click();
    const { artwork } = CandidateBody.parse(await (await comparison).json());
    expect(artwork.workflow).toEqual({ id: 'flux-variant', version: 'v4' });
    expect(z.object({ restoredSupportPixels: z.number() }).parse(artwork.settings.settings).restoredSupportPixels).toBeGreaterThan(0);

    await button(page, 'Isolated').click();
    await button(page, 'In scene').click();
    await button(page, 'Apply candidate').click();
    await expect(variant).toHaveValue(artwork.variant.id);
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(variant).toHaveValue(artwork.variant.id);
    const project = new URL(page.url()).pathname.split('/').at(-1);
    const file = await page.request.get(new URL(`projects/${project}/files/${artwork.variant.id}`, url).href);
    expect(file.ok()).toBe(true);
    const pixels = await sharp(await file.body()).ensureAlpha().raw().toBuffer();
    expect([...pixels.subarray(4 * (78 * 40 + 20), 4 * (78 * 40 + 20) + 4)]).toEqual([218, 211, 192, 255]);
    expect(pixels[4 * (78 * 40 + 4) + 3]).toBe(0);
    await button(page, 'Refine cutout').click();
    await expect(button(page, 'Keep')).toBeVisible();
  });
});

test('source corrections and prompted candidates follow the selected instance at both zoom levels', async ({ page }) => {
  test.setTimeout(75000);
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    const canvas = page.locator('canvas');
    const original = await canvas.elementHandle();
    await button(page, 'Refine cutout').click();
    const marks = page.getByRole('img', { name: 'Mark source' });
    const zoom = page.getByRole('slider', { name: 'Zoom' });
    for (const [factor, tool] of [[1, 'Keep'], [2, 'Remove']] as const) {
      await zoom.fill(String(factor));
      await button(page, tool).click();
      const box = (await marks.boundingBox())!;
      // Source (26,104) maps to (26,104) at 1x and (26,25) at 2x.
      await marks.click({ position: {
        x: box.width * 26 * factor / 320,
        y: box.height * (factor === 1 ? 104 : 25) * factor / 180,
      } });
    }
    await page.route('**/refinements', route => route.fulfill({ status: 400 }), { times: 1 });
    await button(page, 'Refine marked area').click();
    await expect(page.getByText(/try fewer or shorter strokes/)).toBeVisible();
    await expect(button(page, 'Undo mark')).toBeEnabled();
    const submitted = page.waitForRequest(r => r.url().endsWith('/refinements'));
    await button(page, 'Refine marked area').click();
    const request = marksRequest((await submitted).postDataJSON());
    expect(request).toMatchObject({ sourceId: 'painting', maskId: 'left-cutout',
      payload: { kind: 'refine', variantId: 'left-1', elementId: 'left', change: { kind: 'mask' } } });
    expect(request.payload.change.marks.map((m: { mode: string }) => m.mode)).toEqual(['keep', 'remove']);
    for (const mark of request.payload.change.marks) {
      expect(Math.abs(mark.points[0]!.x - 26)).toBeLessThan(1);
      expect(Math.abs(mark.points[0]!.y - 104)).toBeLessThan(1);
    }
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
    server.send('finish');
    await expect(button(page, 'Compare candidate 1')).toBeVisible({ timeout: 8000 });
    await button(page, 'Compare candidate 1').click();
    const divider = page.getByRole('separator', { name: 'Compare scenes' });
    // The lantern sits near the left edge. Both versions must be visible on entry.
    await expect(divider).toHaveAttribute('aria-valuenow', '16');
    await divider.press('ArrowRight');
    await button(page, 'Isolated').click();
    await zoom.fill('1');
    await expect(canvas).toHaveAttribute('width', '320');
    await button(page, 'In scene').click();
    await zoom.fill('2');
    await expect(canvas).toHaveAttribute('width', '160');
    await expect(divider).toHaveAttribute('aria-valuenow', '21');
    expect(await original.evaluate(c => c.isConnected)).toBe(true);
    await saveAndReread(page, () => button(page, 'Apply candidate').click());
    const variant = page.getByLabel('Artwork variant');
    await expect(variant).toHaveValue(/^(?!left-1$).+/);
    await saveAndReread(page, () => button(page, 'Undo').click());
    await expect(variant).toHaveValue('left-1');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await page.getByLabel('Refinement prompt').fill('Blue glass');
    await button(page, 'Generate variant').click();
    await expect(page.getByLabel('Refinement prompt')).toHaveValue('');
    const x = page.getByLabel('X', { exact: true });
    await x.fill('48');
    await x.press('Enter');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    server.send('finish');
    await expect(button(page, 'Compare candidate 2')).toBeVisible({ timeout: 8000 });
    await expect(x).toHaveValue('48');
    await expect(variant).toHaveValue('left-1');
    await button(page, 'Right lantern').click();
    await page.getByRole('button', { name: /Compare Left lantern · Tight crop/ }).last().click();
    await expect(page.getByText('Current / Candidate')).toBeVisible();
    await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Apply candidate').click();
    await expect(variant).toHaveValue(/^(?!left-1$).+/);
    await expect(x).toHaveValue('48');
    await variant.selectOption('left-1');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(variant).toHaveValue('left-1');
    await expect(variant.locator('option')).toHaveCount(3);
    await expect(x).toHaveValue('48');
    await button(page, 'Right lantern').click();
    await expect(variant).toHaveValue('right-1');
    await expect(variant.locator('option')).toHaveCount(1);
  });
});

test('a lost Apply reply replays exactly once and the retained candidate can be applied after undo', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    const submitted = page.waitForResponse(r => r.url().endsWith('/control'));
    await button(page, 'Retry element').click();
    expect((await submitted).ok()).toBe(true);
    server.send('finish');
    await button(page, 'Compare candidate 1').click();
    const requests: string[] = [];
    await page.route('**/candidates/apply', async route => {
      requests.push(route.request().postData()!);
      if (requests.length > 1) return route.continue();
      await route.fetch();
      await route.abort();
    });
    await button(page, 'Apply candidate').click();
    const variant = page.getByLabel('Artwork variant');
    await expect(variant).toHaveValue(/^(?!left-1$).+/, { timeout: 12000 });
    const chosen = await variant.inputValue();
    const pivot = page.getByLabel('Pivot X');
    // Re-extraction keeps the original's pivot in this unchanged crop.
    // Reset later selects the candidate's independently inferred default.
    expect(Number(await pivot.inputValue())).toBeCloseTo(20);
    expect(requests).toEqual([requests[0], requests[0]]);
    // Wait for the write receipt before acting on the updated revision.
    async function editAndSync(edit: () => Promise<unknown>) {
      const saved = page.waitForResponse('**/scene/commands');
      await Promise.all([saved, edit()]);
      expect((await saved).ok()).toBe(true);
      await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    }
    await editAndSync(() => button(page, 'Undo').click());
    await expect(variant).toHaveValue('left-1');
    async function movePivot(x: number) {
      await pivot.fill(String(x));
      await editAndSync(() => pivot.press('Enter'));
    }
    async function compareAndApply(parent: number, manual?: number) {
      await movePivot(parent);
      const loaded = page.waitForResponse('**/candidates/' + chosen);
      await button(page, 'Compare candidate 1').click();
      const { artwork, pivot: reviewed, currentRevision } = CandidateBody.parse(await (await loaded).json());
      const { output, region } = artwork.variant.crop;
      // The original starts at source x=6. Map its anchor into the candidate crop.
      const expected = manual ?? (6 + parent - region.x) * output.width / region.width;
      expect(reviewed.x).toBeCloseTo(expected);
      await page.getByRole('slider', { name: 'Zoom' }).fill('1');
      await page.getByRole('separator', { name: 'Compare scenes' }).press('Home');
      const canvas = page.locator('canvas');
      const pixels = () => canvas.screenshot({ style: '.scene-box,.ember-comparison-divider{visibility:hidden!important}' });
      const before = await pixels();
      const [applied] = await Promise.all([
        page.waitForResponse('**/candidates/apply', { timeout: 5000 }),
        button(page, 'Apply candidate').click(),
      ]);
      expect(applied.ok()).toBe(true);
      expect(applied.request().postDataJSON()).toMatchObject({ candidateId: chosen, revisionId: currentRevision });
      await expect(variant).toHaveValue(chosen);
      expect(Number(await pivot.inputValue())).toBeCloseTo(expected);
      await expect.poll(async () => (await pixels()).equals(before)).toBe(true);
      return artwork.variant.pivot.x;
    }
    const inferred = await compareAndApply(13);
    expect(inferred).not.toBe(20);
    expect(requests).toHaveLength(3);
    expect(requests[2]).not.toBe(requests[0]);
    // Undo removes the artist's adjustment, so the next comparison remaps.
    await movePivot(11);
    await editAndSync(() => button(page, 'Undo').click());
    await editAndSync(() => variant.selectOption('left-1'));
    await compareAndApply(17);
    // Both an explicit pivot and an explicit reset survive later remapping.
    await movePivot(11);
    await editAndSync(() => variant.selectOption('left-1'));
    await compareAndApply(19, 11);
    await editAndSync(() => button(page, 'Reset pivot').click());
    await editAndSync(() => variant.selectOption('left-1'));
    await compareAndApply(22, inferred);
  });
});

test('a plate warning offers independent regeneration alongside Local fill', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Inspect Garden').click();
    const method = page.getByLabel('Retry method');
    await expect(method).toHaveValue('');
    await method.selectOption({ label: 'Local fill' });
    await expect(method).toHaveValue('reconstruct');
    await method.selectOption({ label: 'Regenerate entire background' });
    const submitted = page.waitForResponse(r => r.url().endsWith('/control'));
    await button(page, 'Retry element').click();
    const response = await submitted;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({ strategy: 'inpaint', elementId: 'plate' });
    const job = JobView.parse(await response.json());
    const details = await page.request.get(response.url().split('/jobs/')[0] + '/refinements/' + job.id);
    expect(RefinementBody.parse(await details.json()).workflow).toEqual({ id: 'flux-empty', version: 'v2' });
  }, ['0', '--plate-warning']);
});

test('a missing rail can regenerate the frame for comparison without replacing it', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Inspect Gilded frame').click();
    const method = page.getByLabel('Retry method');
    await expect(method).toHaveValue('');
    await method.selectOption({ label: 'Regenerate frame' });
    const submitted = page.waitForResponse(r => r.url().endsWith('/control'));
    await button(page, 'Retry element').click();
    const response = await submitted;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON()).toMatchObject({ strategy: 'regenerate', elementId: 'frame' });
    server.send('finish');
    await expect(button(page, 'Compare candidate 1')).toBeVisible({ timeout: 8000 });
    await button(page, 'Compare candidate 1').click();
    await expect(button(page, 'Apply candidate')).toBeEnabled();
    await button(page, 'Done reviewing').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue('frame-1');
  }, ['0', '--missing-rail']);
});

test('a lock applied while retrying survives both declined and confirmed overrides', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Retry method').selectOption('regenerate');
    const submitted = page.waitForResponse(r => r.url().endsWith('/control'));
    await button(page, 'Retry element').click();
    expect((await submitted).ok()).toBe(true);
    expect((await submitted).request().postDataJSON()).toMatchObject({ strategy: 'regenerate', elementId: 'left' });
    await button(page, 'Lock Left lantern').click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    server.send('finish');
    await expect(button(page, 'Compare candidate 1')).toBeVisible({ timeout: 8000 });
    await button(page, 'Compare candidate 1').click();
    page.once('dialog', dialog => dialog.dismiss());
    await button(page, 'Apply candidate').click();
    await expect(page.getByText(/Replacement not applied/)).toBeVisible();
    await expect(button(page, 'Lock Left lantern')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
    const attempts: z.infer<typeof ApplyCandidate>[] = [];
    page.on('request', r => {
      if (r.url().endsWith('/candidates/apply')) attempts.push(ApplyCandidate.parse(r.postDataJSON()));
    });
    await button(page, 'Compare candidate 1').click();
    page.once('dialog', dialog => dialog.accept());
    await button(page, 'Apply candidate').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue(/^(?!left-1$).+/);
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual({ ...attempts[0], confirmation: expect.any(String) });
    await expect(button(page, 'Lock Left lantern')).toHaveAttribute('aria-pressed', 'true');
    const selected = await page.getByLabel('Artwork variant').inputValue();
    page.once('dialog', dialog => dialog.dismiss());
    await button(page, 'Undo').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue(selected);
    page.once('dialog', dialog => dialog.accept());
    await button(page, 'Undo').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(button(page, 'Lock Left lantern')).toHaveAttribute('aria-pressed', 'true');
  });
});

test('a late comparison cannot steal selection or apply over a newer placement', async ({ page }) => {
  await withProject(page, async () => {
    const job: JobView = { id: 'variant', state: 'completed', requestId: 'prompt', attempt: 1, warning: null,
      progress: 1, result: { kind: 'candidate', elementId: 'left', variantId: 'left-2' }, pauseRequested: false };
    await page.route('**/jobs', async route => {
      const response = await route.fetch();
      const snapshot = JobSnapshot.parse(await response.json());
      snapshot.jobs.push(job);
      await route.fulfill({ json: snapshot });
    });
    const release = Promise.withResolvers<void>();
    const requested = Promise.withResolvers<void>();
    let attempts = 0;
    await page.route('**/candidates/left-2', async route => {
      const response = await page.request.get(route.request().url().replace('/candidates/left-2', '/scene'));
      const { scene } = SceneBody.parse(await response.json());
      const variant = { ...scene.variants[0]!, id: 'left-2' };
      if (++attempts === 1) {
        requested.resolve();
        await release.promise;
      }
      await route.fulfill({ json: { jobId: 'variant', elementId: 'left', variantId: 'left-1',
        currentRevision: scene.revisionId, current: 'left-1', superseded: false, pivot: variant.pivot,
        artwork: { variant } } });
    });
    await page.reload();
    await button(page, 'Left lantern').click();
    await button(page, 'Compare candidate 1').click();
    await requested.promise;
    try {
      await button(page, 'Right lantern').click();
    } finally { release.resolve(); }
    await expect(page.getByLabel('Artwork variant')).toHaveValue('right-1');
    await button(page, 'Left lantern').click();
    await button(page, 'Compare candidate 1').click();
    await expect(button(page, 'Apply candidate')).toBeEnabled();
    const tab = await page.context().newPage();
    await tab.goto(page.url());
    await button(tab, 'Left lantern').click();
    const x = tab.getByLabel('X', { exact: true });
    await x.fill('66');
    await x.press('Enter');
    await expect(button(page, 'Compare latest placement')).toBeVisible();
    await expect(button(page, 'Apply candidate')).toHaveCount(0);
    await button(page, 'Compare latest placement').click();
    await expect(button(page, 'Apply candidate')).toBeEnabled();
    await page.route('**/candidates/apply', route => route.fulfill({ status: 404 }));
    await button(page, 'Apply candidate').click();
    await expect(page.getByText(/This result is unavailable/)).toBeVisible();
    await expect(page.getByLabel('X', { exact: true })).toHaveValue('66');
    await tab.close();
  });
});

test('automatic replacement during masking suspends the old marks and keeps review actions available', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    await button(page, 'Hide').click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await button(page, 'Refine cutout').click();
    await expect(page.getByText(/Hidden artwork is visible only during review/)).toBeVisible();
    await page.getByRole('img', { name: 'Mark source' }).click();
    await expect(button(page, 'Undo mark')).toBeEnabled();
    server.send('automatic');
    await expect(page.getByText(/Artwork changed/)).toBeVisible();
    await expect(button(page, 'Show')).toBeVisible();
    await expect(button(page, 'Retry element')).toBeEnabled();
    await expect(button(page, 'Refine cutout')).toBeEnabled();
    await button(page, 'Show').click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    const box = (await page.locator('canvas').boundingBox())!;
    const x = box.x + box.width * 26 / 320;
    const y = box.y + box.height * 116 / 180;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 16, y);
    await page.mouse.up();
    await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('X', { exact: true })).not.toHaveValue('26');
    await expect(page.getByText(/Artwork changed/)).toBeVisible();
    await page.getByLabel('Artwork variant').selectOption('left-1');
    await expect(button(page, 'Undo mark')).toBeEnabled();
  });
});

test('a hierarchy flag uses the latest report and exits History comparison', async ({ page }) => {
  await withProject(page, async () => {
    await page.route('**/jobs', async route => {
      const snapshot = JobSnapshot.parse(await (await route.fetch()).json());
      const prior = snapshot.chat.entries.find(e => e.message.kind === 'issue');
      if (prior?.message.kind !== 'issue') throw new Error('Expected an issue in the fixture');
      snapshot.chat.entries.push({ ...prior, sequence: snapshot.cursor, message: { ...prior.message,
        issueId: 'new', text: 'Inspect the new glow.', region: { x: 275, y: 80, width: 30, height: 26 } } });
      snapshot.jobs.push({ ...snapshot.jobs[0]!, id: 'refine', requestId: 'refine', result: null,
        state: 'waiting', progress: 0 });
      await route.fulfill({ json: snapshot });
    });
    await page.reload();
    await expect(page.getByText('Waiting for ComfyUI')).toBeVisible();
    await expect(button(page, 'Pause')).toBeEnabled();
    await button(page, 'Left lantern').click();
    await button(page, 'Hide').click();
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await button(page, 'History').click();
    await page.getByText('Prompt · Build').click();
    await expect(page.getByText('Snapshot / Current')).toBeVisible();
    const flag = button(page, 'Inspect Left lantern');
    await expect(flag).toHaveAttribute('title', 'Inspect the new glow.');
    const held = Promise.withResolvers<void>();
    await page.route('**/files/painting', async route => {
      await held.promise;
      await route.fulfill({ status: 503 });
    }, { times: 1 });
    try {
      await flag.click();
      await expect(page.getByText('Loading preview…')).toBeVisible();
      await expect(button(page, 'History')).toHaveAttribute('aria-pressed', 'false');
      await expect(button(page, 'History')).toBeDisabled();
    } finally { held.resolve(); }
    await expect(page.getByText(/Preview unavailable/)).toBeVisible();
    await expect(button(page, 'History')).toHaveAttribute('aria-pressed', 'false');
    await flag.click();
    await expect(page.getByText('Concept / Scene')).toBeVisible();
    // The flagged area is at the right edge. Without it, the divider would start in the middle.
    await expect(page.getByRole('separator', { name: 'Compare scenes' })).toHaveAttribute('aria-valuenow', '81');
    await expect(button(page, 'History')).toHaveAttribute('aria-pressed', 'false');
  });
});

test('earlier Chat issues keep their focused comparison and retry controls', async ({ page }) => {
  await withProject(page, async () => {
    await page.route('**/jobs', async route => {
      const snapshot = JobSnapshot.parse(await (await route.fetch()).json());
      const last = snapshot.chat.entries.at(-1)!;
      snapshot.chat = { before: last.sequence, entries: [last] };
      await route.fulfill({ json: snapshot });
    });
    await page.reload();
    await expect(button(page, 'Inspect Left lantern')).toHaveCount(0);
    await button(page, 'Earlier messages').click();
    await button(page, 'Compare Left lantern · Check the left edge.').click();
    await expect(page.getByText('Concept / Scene')).toBeVisible();
    await expect(button(page, 'Retry element')).toBeEnabled();
    await expect(button(page, 'Inspect Left lantern')).toBeVisible();
  });
});

test('clicking aria-disabled Earlier messages twice keeps focus and moves it to Find in Chat when loaded', async ({ page }) => {
  await withProject(page, async () => {
    await page.route('**/jobs', async route => {
      const snapshot = JobSnapshot.parse(await (await route.fetch()).json());
      const last = snapshot.chat.entries.at(-1)!;
      snapshot.chat = { before: last.sequence, entries: [last] };
      await route.fulfill({ json: snapshot });
    });
    let requests = 0;
    const held = Promise.withResolvers<void>();
    await page.route('**/chat?*', async route => {
      requests++;
      await held.promise;
      await route.continue();
    });
    const earlier = button(page, 'Earlier messages');
    try {
      await page.reload();
      await expect(earlier).toBeVisible();
      const box = (await earlier.boundingBox())!;
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(earlier).toHaveAttribute('aria-disabled', 'true');
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await page.keyboard.press('Enter');
      await expect(earlier).toBeFocused();
      expect(requests).toBe(1);
    } finally {
      held.resolve();
    }
    await expect(earlier).toHaveCount(0);
    await expect(page.getByRole('searchbox', { name: 'Find in Chat' })).toBeFocused();
    expect(requests).toBe(1);
  });
});

test('a failed identity check keeps unsaved work hidden until the same session is verified', async ({ page }) => {
  await withProject(page, async () => {
    await page.route('**/jobs', async route => {
      const snapshot = JobSnapshot.parse(await (await route.fetch()).json());
      snapshot.jobs.push({ ...snapshot.jobs[0]!, id: 'uncertain', requestId: 'retry', result: null,
        state: 'interrupted', warning: 'This operation might have run.' });
      await route.fulfill({ json: snapshot });
    });
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(button(page, 'Retry anyway')).toBeEnabled();
    await page.route('**/scene/commands', route => route.abort());
    await button(page, 'Hide').click();
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    await expect(button(page, 'Retry anyway')).toBeDisabled();
    await expect(button(page, 'Dismiss')).toBeEnabled();
    await page.route('**/session', route => route.abort());
    await page.evaluate(() => {
      const channel = new BroadcastChannel('scenaria-session');
      channel.postMessage('changed');
      channel.close();
    });
    await expect(page.getByText('Connecting to Scenaria…')).toBeVisible();
    await expect(page.locator('canvas')).toBeHidden();
    await expect(button(page, 'Left lantern')).toBeHidden();
    await page.unroute('**/session');
    await expect(page.getByText('Offline · unsaved')).toBeVisible();
    await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
  });
});

test('an interrupted preview unlocks after the owner continues the verified session', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    const submitted = page.waitForResponse(r => r.url().endsWith('/control'));
    await button(page, 'Retry element').click();
    expect((await submitted).ok()).toBe(true);
    server.send('finish');
    const preview = button(page, 'Compare candidate 1');
    const held = Promise.withResolvers<void>();
    await page.route('**/candidates/*', async route => {
      await held.promise;
      await route.continue();
    });
    try {
      const started = page.waitForRequest('**/candidates/*');
      await preview.click();
      await started;
      await expect(preview).toBeDisabled();
      await page.evaluate(() => {
        const channel = new BroadcastChannel('scenaria-session');
        channel.postMessage('signing-out');
        channel.close();
      });
      await expect(page.locator('canvas')).toBeHidden();
      await button(page, 'Continue session').click({ timeout: 10000 });
      await expect(preview).toBeEnabled();
      await expect(button(page, 'Refine cutout')).toBeEnabled();
    } finally { held.resolve(); }
    await preview.click();
    await expect(button(page, 'Isolated')).toBeVisible();
  });
});

test('a retry candidate compares its own registered lighting without changing selection', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    const submitted = page.waitForResponse(r => r.url().endsWith('/control'));
    await button(page, 'Retry element').click();
    expect((await submitted).ok()).toBe(true);
    server.send('finish');
    const files: string[] = [];
    page.on('response', response => {
      if (response.ok() && response.url().includes('/files/')) files.push(response.url().split('/').at(-1)!);
    });
    const details = page.waitForResponse(r => r.ok() && r.request().method() === 'GET' && r.url().includes('/candidates/'));
    await button(page, 'Compare candidate 1').click();
    const { artwork: { variant } } = CandidateBody.parse(await (await details).json());
    await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
    expect(files).toEqual(expect.arrayContaining([variant.id, variant.effects!.glow, variant.effects!.shadow]));
    await expect(button(page, 'Apply candidate')).toBeEnabled();
    await button(page, 'Done reviewing').click();
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
    await button(page, 'Right lantern').click();
    await expect(button(page, 'Compare candidate 1')).toHaveCount(0);
  });
});

test('a delayed revision notification for an already saved edit does not reread the scene', async ({ page }) => {
  await page.addInitScript(() => {
    const Source = window.EventSource;
    window.EventSource = class extends Source {
      constructor(url: string | URL, options?: EventSourceInit) {
        super(url, options);
        const held: MessageEvent<string>[] = [];
        this.addEventListener('open', () => { document.documentElement.dataset.projectStreamOpen = 'true'; });
        this.addEventListener('message', (event: MessageEvent<string>) => {
          if (document.documentElement.dataset.holdRevision !== 'true') return;
          if (!held.length) {
            const body: unknown = JSON.parse(event.data);
            const change = body && typeof body === 'object' && 'event' in body ? body.event : undefined;
            if (!change || typeof change !== 'object' || !('type' in change) || change.type !== 'revision') return;
          }
          event.stopImmediatePropagation();
          held.push(event);
          document.documentElement.dataset.heldRevision = 'true';
        });
        window.addEventListener('release-test-revision', () => {
          delete document.documentElement.dataset.holdRevision;
          for (const event of held.splice(0)) this.onmessage?.call(this, event);
        });
      }
    };
  });
  await withProject(page, async () => {
    await expect(page.locator('html')).toHaveAttribute('data-project-stream-open', 'true');
    await page.evaluate(() => { document.documentElement.dataset.holdRevision = 'true'; });
    await button(page, 'Left lantern').click();
    const writes = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/scene/commands'));
    await button(page, 'Hide').click();
    expect((await writes).ok()).toBe(true);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-held-revision', 'true');
    let rereads = 0;
    page.on('request', r => {
      if (r.method() === 'GET' && r.url().endsWith('/scene')) rereads++;
    });
    const jobsNotified = page.waitForResponse(r => r.request().method() === 'GET' && r.url().endsWith('/jobs'));
    await button(page, 'History').click();
    await page.evaluate(() => window.dispatchEvent(new Event('release-test-revision')));
    await page.getByText('Prompt · Build').click();
    await expect(page.getByText('Snapshot / Current')).toBeVisible();
    await jobsNotified;
    expect(rereads).toBe(0);
  });
});

test('a failed History list refresh after a scene change keeps the comparison error until the next click', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'History').click();
    const entry = page.getByRole('button', { name: /Prompt · Build/ });
    await expect(entry).toBeEnabled();
    const reading = Promise.withResolvers<void>();
    const releaseRead = Promise.withResolvers<void>();
    await page.route('**/scene', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      reading.resolve();
      await releaseRead.promise;
      await route.continue();
    }, { times: 1 });
    let listFails = true;
    await page.route('**/scene/history', async route => {
      if (route.request().method() === 'GET' && listFails) {
        listFails = false;
        return route.fulfill({ status: 503 });
      }
      await route.continue();
    });
    try {
      await entry.hover();
      await page.mouse.down();
      server.send('automatic');
      await reading.promise;
      await page.mouse.up();
    } finally { releaseRead.resolve(); }
    const changed = page.getByText('The scene changed. Review again.');
    const loadFailed = page.getByText('Could not load history.');
    await expect(changed).toBeVisible();
    await expect(loadFailed).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await expect(loadFailed).toHaveCount(0);
    await expect(changed).toBeVisible();
    await entry.click();
    await expect(changed).toHaveCount(0);
    await expect(page.getByText('Snapshot / Current')).toBeVisible();
  });
});

test('clicking a History entry as a background scene refresh starts still opens the comparison', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'History').click();
    const entry = page.getByRole('button', { name: /Prompt · Build/ });
    await expect(entry).toBeEnabled();
    const release = Promise.withResolvers<void>();
    const reading = Promise.withResolvers<void>();
    await page.route('**/scene', async route => {
      if (route.request().method() !== 'GET') return route.continue();
      reading.resolve();
      await release.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await entry.hover();
      await page.mouse.down();
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await reading.promise;
      await page.mouse.up();
    } finally { release.resolve(); }
    await expect(page.getByText('Snapshot / Current')).toBeVisible();
  });
});

test('phone Refine cutout exposes compact brush controls when Inspector is collapsed at 360px and 390px', async ({ page }) => {
  await withProject(page, async () => {
    await button(page, 'Left lantern').click();
    await button(page, 'Refine cutout').click();

    for (const width of [390, 360]) {
      const height = width === 390 ? 844 : 640;
      await page.setViewportSize({ width, height });
      const inspToggle = page.locator('[data-pane-toggle="Inspector"]');
      await expect(inspToggle).toBeVisible();
      if ((await inspToggle.getAttribute('aria-expanded')) === 'true') {
        await page.locator('.workspace-inspector .workbench-collapse').click();
      }
      await expect(inspToggle).toHaveAttribute('aria-expanded', 'false');
      const footer = page.locator('footer.workbench-footer');
      await expect(footer).toBeVisible();
      await expect(footer.getByRole('button', { name: 'Keep', exact: true })).toBeVisible();
      await expect(footer.getByRole('button', { name: 'Remove', exact: true })).toBeVisible();
      await expect(footer.getByRole('button', { name: 'Undo mark', exact: true })).toBeVisible();
      await expect(footer.getByRole('button', { name: 'Refine marked area', exact: true })).toBeVisible();
      await expect(footer.getByRole('button', { name: 'Done reviewing', exact: true })).toBeVisible();
      const docOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      expect(docOverflow).toBe(false);

      // Zero-inset padding stays 10px; nonzero bottom safe area keeps all rows above the inset.
      const zeroPad = await footer.evaluate(el => parseFloat(getComputedStyle(el).paddingBottom));
      expect(zeroPad).toBe(10);
      const cdp = await page.context().newCDPSession(page);
      try {
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 34 } });
        const safePad = await footer.evaluate(el => parseFloat(getComputedStyle(el).paddingBottom));
        expect(safePad).toBe(44);
        const buttonBoxes = await footer.locator('button').evaluateAll(els =>
          els.map(el => {
            const r = el.getBoundingClientRect();
            return { text: el.textContent?.trim(), bottom: r.bottom };
          }),
        );
        for (const item of buttonBoxes) {
          expect(item.bottom, `${item.text} at ${width}px above 34px safe area`).toBeLessThanOrEqual(height - 34);
        }
      } finally {
        await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: 0 } });
        await cdp.detach();
      }
    }

    // Paint a mark while collapsed, toggle Remove, and verify marks are preserved across opening AND closing Inspector.
    const footer = page.locator('footer.workbench-footer');
    const inspToggle = page.locator('[data-pane-toggle="Inspector"]');
    await footer.getByRole('button', { name: 'Remove', exact: true }).click();
    const overlay = page.getByRole('img', { name: 'Mark source' });
    const box = (await overlay.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 4 });
    await page.mouse.up();
    await expect(overlay.locator('polyline')).toHaveCount(1);
    await expect(footer.getByRole('button', { name: 'Undo mark', exact: true })).toBeEnabled();
    await expect(footer.getByRole('button', { name: 'Refine marked area', exact: true })).toBeEnabled();

    await inspToggle.click();
    await expect(inspToggle).toHaveAttribute('aria-expanded', 'true');
    const inspector = page.locator('.workspace-inspector');
    await expect(inspector.getByRole('slider', { name: 'Zoom' })).toBeVisible();
    await expect(inspector.getByRole('slider', { name: /Radius/ })).toBeVisible();
    await expect(inspector.getByRole('button', { name: 'Undo mark', exact: true })).toBeEnabled();
    await expect(inspector.getByRole('button', { name: 'Refine marked area', exact: true })).toBeEnabled();
    await expect(overlay.locator('polyline')).toHaveCount(1);

    await inspector.locator('.workbench-collapse').click();
    await expect(inspToggle).toHaveAttribute('aria-expanded', 'false');
    await expect(overlay.locator('polyline')).toHaveCount(1);
    await expect(footer.getByRole('button', { name: 'Undo mark', exact: true })).toBeEnabled();
    await expect(footer.getByRole('button', { name: 'Refine marked area', exact: true })).toBeEnabled();
  });
});

test('cancelling an offline candidate apply ignores a delayed 409 lock override without prompting or reposting', async ({ page }) => {
  await withProject(page, async server => {
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill('Make it warmer');
    await button(page, 'Generate variant').click();
    server.send('finish');
    await button(page, 'Compare candidate 1').waitFor({ state: 'visible' });
    await button(page, 'Compare candidate 1').click();
    await button(page, 'Apply candidate').waitFor({ state: 'visible' });

    let applyPosts = 0;
    let appAborted = false;
    const lockReply = Promise.withResolvers<void>();
    const routeFinished = Promise.withResolvers<void>();
    await page.evaluate(() => {
      const origFetch = window.fetch.bind(window);
      Reflect.set(window, '__applyAborted', 0);
      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof Request ? input.url : String(input);
        if (url.includes('/candidates/apply') && init?.signal) {
          Reflect.set(window, '__applySignal', init.signal);
          return origFetch(input, init).catch((err: unknown) => {
            if (err instanceof Error && err.name === 'AbortError') {
              const count = Number(Reflect.get(window, '__applyAborted') ?? 0);
              Reflect.set(window, '__applyAborted', count + 1);
            }
            throw err;
          });
        }
        return origFetch(input, init);
      };
    });
    await page.route('**/candidates/apply', async route => {
      applyPosts++;
      if (applyPosts === 1) {
        await route.abort('failed');
        return;
      }
      await lockReply.promise;
      try {
        if (appAborted) {
          await route.abort('aborted');
          return;
        }
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ code: 'locked', confirmation: 'override-token' }),
        });
      } finally {
        routeFinished.resolve();
      }
    });

    let confirmCount = 0;
    page.on('dialog', async dialog => {
      confirmCount++;
      await dialog.accept();
    });

    await button(page, 'Apply candidate').click();
    await expect(button(page, 'Cancel apply')).toBeVisible();
    // Trigger retry so the 2nd POST is in flight, force offline while pending, and cancel before timeout.
    await button(page, 'Retry').click();
    await expect.poll(() => applyPosts).toBe(2);
    await page.evaluate(() => window.dispatchEvent(new Event('offline')));
    await expect(button(page, 'Cancel apply')).toBeVisible();
    const cancelledPost = page.waitForEvent('requestfailed', req =>
      req.url().includes('/candidates/apply') && req.method() === 'POST');
    const reread = page.waitForResponse(r =>
      r.url().includes('/scene') && r.request().method() === 'GET' && r.status() === 200);
    await button(page, 'Cancel apply').click();
    await expect.poll(() => page.evaluate(() => {
      const sig: unknown = Reflect.get(window, '__applySignal');
      const count = Number(Reflect.get(window, '__applyAborted') ?? 0);
      return sig instanceof AbortSignal && sig.aborted && count >= 1;
    })).toBe(true);
    appAborted = true;
    await expect(button(page, 'Cancel apply')).toHaveCount(0);
    await reread;
    lockReply.resolve();
    await routeFinished.promise;
    await cancelledPost;
    await expect(page.locator('.workbench-bar .app-status')).toHaveText('Saved');
    expect(confirmCount).toBe(0);
    expect(applyPosts).toBe(2);
  });
});
