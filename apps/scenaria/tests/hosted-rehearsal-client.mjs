import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { access, readFile, writeFile } from 'node:fs/promises';
import { chromium, expect, request } from '@playwright/test';
import sharp from 'sharp';

const [phase, metadata] = process.argv.slice(2);
const origin = 'https://127.0.0.1:3443';
const options = { baseURL: origin, ignoreHTTPSErrors: true };
const { projectId, revisionId } = JSON.parse(await readFile(metadata, 'utf8'));
// What the packaged worker produced, to read again from the restored state.
const produced = metadata + '.worker';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

async function session(client, username) {
  const guest = await client.get('/session');
  expect(guest.ok()).toBe(true);
  const response = await client.post('/session', {
    headers: { origin, 'x-csrf-token': (await guest.json()).csrfToken },
    data: { username, password: 'test' },
  });
  expect(response.ok()).toBe(true);
  return { origin, 'x-csrf-token': (await response.json()).csrfToken };
}

if (phase === 'worker') {
  const client = await request.newContext(options);
  try {
    const headers = await session(client, 'artist');
    const response = await client.post('/concepts', { headers, data: {
      requestId: 'provider-rehearsal',
      payload: { kind: 'concept', prompt: 'A garden at sunset',
        dimensions: { width: 320, height: 192 }, references: [] },
    } });
    expect(response.ok()).toBe(true);
    const { project, job } = await response.json();
    await expect.poll(async () => {
      const result = await client.get('/projects/' + project.projectId + '/jobs/' + job.id);
      expect(result.ok()).toBe(true);
      return (await result.json()).state;
    }, { timeout: 45_000 }).toBe('completed');
    const concepts = await (await client.get('/projects/' + project.projectId + '/concepts')).json();
    const path = '/projects/' + project.projectId + '/files/' + concepts.directions[0].plan.conceptId;
    const painting = await client.get(path);
    expect(painting.status(), 'Worker result status').toBe(200);
    await writeFile(produced, JSON.stringify({ path, sha256: sha256(await painting.body()) }), { flag: 'wx' });
  } finally {
    await client.dispose();
  }
} else if (phase === 'browser') {
  const executablePath = chromium.executablePath();
  await access(executablePath, constants.X_OK);
  const browser = await chromium.launch({
    executablePath, timeout: 30_000, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ ...options, viewport: { width: 1440, height: 1000 } });
    page.setDefaultTimeout(15_000);
    const button = name => page.getByRole('button', { name, exact: true });
    const canvas = page.locator('.scene-board canvas');
    const editor = page.locator('.scene-editor');
    const status = editor.locator('.app-status');
    async function checkEditorConnection(stage) {
      await expect(status).toBeVisible();
      const online = await page.evaluate(() => navigator.onLine);
      const editorStatus = await status.textContent();
      console.log('Editor connection', JSON.stringify({ stage, online, editorStatus }));
      // The isolated browser can report no connection while its loopback API
      // remains reachable. Retry through the editor only in that case.
      if (!online && editorStatus === 'Offline') {
        const session = await page.request.get('/session');
        expect(session.status(), stage + ' HTTPS session status').toBe(200);
        expect((await session.json()).account?.username, stage + ' signed-in account').toBe('artist');
        await editor.getByRole('button', { name: 'Retry', exact: true }).click();
      }
      await expect(status).toHaveText('Saved', { timeout: 15_000 });
    }
    async function lanternPixel() {
      const { data, info } = await sharp(await canvas.screenshot()).removeAlpha().raw().toBuffer({
        resolveWithObject: true,
      });
      const index = (Math.floor(info.height * 142 / 180) * info.width + Math.floor(info.width * 26 / 320)) * 3;
      return [...data.subarray(index, index + 3)];
    }
    await page.goto('/');
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await button('Sign in').click();
    await page.getByRole('button', { name: /Recovery Garden/ }).click();
    const result = JSON.parse(await readFile(produced, 'utf8'));
    const restored = await page.request.get(result.path);
    expect(restored.status(), 'Restored worker result status').toBe(200);
    expect(sha256(await restored.body()), 'Restored worker result bytes').toBe(result.sha256);
    await expect.poll(lanternPixel, { timeout: 15_000 }).toEqual([116, 62, 40]);
    await checkEditorConnection('open restored scene');

    const project = '/projects/' + projectId;
    const historyPath = project + '/scene/history';
    const history = await page.request.get(historyPath);
    expect(history.status(), 'Owner history status').toBe(200);
    const entries = (await history.json()).map(({ revisionId, promptId }) => ({ revisionId, promptId }));
    expect(entries, 'Restored history revision IDs').toContainEqual({ revisionId, promptId: 'older-prompt' });
    const comparison = await page.request.get(historyPath + '/' + revisionId);
    expect(comparison.status(), 'Owner comparison status for ' + revisionId).toBe(200);
    const { current, target, changes } = await comparison.json();
    expect(target.revisionId).toBe(revisionId);
    expect(target.variants.map(({ id }) => id)).toContain('archived');
    expect(current.variants.map(({ id }) => id)).not.toContain('archived');
    expect(changes).toBeNull();

    const historyButton = button('History');
    const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
    const historyPanel = inspector.locator('section').filter({
      has: page.getByRole('heading', { name: 'History', exact: true }),
    });
    const pageErrors = [];
    const historyReads = [];
    const recordPageError = error => pageErrors.push(error.name);
    function recordHistoryRead(response) {
      if (response.request().method() !== 'GET' || new URL(response.url()).pathname !== historyPath) return;
      const read = { status: response.status(), revisionIds: [] };
      historyReads.push(read);
      if (response.ok()) {
        void response.json().then(payload => {
          read.revisionIds = payload.map(({ revisionId }) => revisionId);
        }).catch(() => { read.unreadable = true; });
      }
    }
    page.on('pageerror', recordPageError);
    page.on('response', recordHistoryRead);
    try {
      await historyButton.click();
      await expect(historyButton).toHaveAttribute('aria-pressed', 'true');
      await expect(historyPanel).toBeVisible();
      await expect.poll(() => historyReads, { timeout: 15_000, message: 'Browser history response' })
        .toContainEqual({ status: 200, revisionIds: expect.arrayContaining([revisionId]) });
      await historyPanel.getByRole('button').filter({ hasText: 'older-prompt' }).click();
    } catch (error) {
      console.error('History selection diagnostics', JSON.stringify({
        toolbarPressed: await historyButton.evaluateAll(buttons => buttons.map(node => node.getAttribute('aria-pressed'))),
        historyPanelVisible: await historyPanel.isVisible(),
        promptLabels: await historyPanel.locator('button').evaluateAll(buttons => buttons
          .map(node => node.firstChild?.textContent?.trim()).filter(text => text?.startsWith('Prompt · '))),
        online: await page.evaluate(() => navigator.onLine),
        editorStatus: await status.allTextContents(),
        historyReads,
        pageErrors,
      }));
      throw error;
    } finally {
      page.off('response', recordHistoryRead);
      page.off('pageerror', recordPageError);
    }
    await expect(page.getByText('Snapshot / Current', { exact: true })).toBeVisible();
    await expect(page.getByText('View only', { exact: true })).toBeVisible();
    await expect(button('Restore scene')).toBeDisabled();
    await expect.poll(lanternPixel, { timeout: 15_000 }).toEqual([139, 193, 215]);
    await button('History').click();
    await button('Left lantern').click();
    const save = page.waitForResponse(res => res.url().endsWith('/scene/commands') && res.request().method() === 'POST');
    await button('Hide').click();
    assert.ok((await save).ok());
    await page.reload();
    await expect(canvas).toBeVisible();
    await checkEditorConnection('reload saved scene');
    await button('Left lantern').click();
    await expect(button('Show')).toBeVisible();

    const other = await browser.newContext(options);
    await session(other.request, 'other');
    for (const path of ['', '/scene', '/scene/history/' + revisionId, '/files/left-1', '/files/archived']) {
      expect((await other.request.get(project + path)).status(), project + path).toBe(404);
    }
  } finally {
    await browser.close();
  }
} else {
  throw new Error('Expected worker or browser');
}
