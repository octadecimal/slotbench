import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempDisposable } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { renderBuild } from '../../worker/build.ts';
import { artworkStore, getArtwork } from '../../../../libs/scenaria/artwork/index.ts';
import { SceneBody } from '../response.ts';
import { BuiltScene, JobSnapshot } from '../../../../libs/scenaria/contracts/index.ts';
import { openDatabase } from '../../../../libs/scenaria/persistence/src/index.ts';
import { designPrompt } from '../../../../libs/scenaria/provider/design.ts';
import { frozen } from '../../../../libs/scenaria/refinements/index.ts';
import { freePort } from '../scenaria-test-port.ts';
import { themes } from '../journey-provider.ts';
import { materialWire } from '../material-wire.ts';

test.use({ viewport: { width: 1680, height: 1000 } });

test('empty Desktop trial builds independent artwork and keeps one material result through restart', async ({ page }) => {
  test.setTimeout(120_000);
  await using root = await mkdtempDisposable(join(tmpdir(), 'scenaria-material-'));
  await using fake = await materialWire();
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const workspace = join(root.path, 'new');
  function start(directory: string, empty = true) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'tools/trial-redesign.mjs', '--port', String(port),
      '--workspace', directory, '--comfy', fake.origin, '--api-trial', '--worker-trial', ...(empty ? ['--empty-start'] : [])],
    { windowsHide: true });
    const exit = once(child, 'close');
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', text => { diagnostics += text; });
    child.stdout.resume();
    return {
      async ready() {
        await expect.poll(async () => {
          if (child.exitCode !== null) throw new Error(diagnostics);
          return (await fetch(origin + '/session').catch(() => undefined))?.status;
        }, { timeout: 15_000 }).toBe(200);
      },
      async stop(reject = false) {
        if (child.exitCode === null) child.stdin.end('q\n');
        expect((await exit)[0], diagnostics).toBe(reject ? 1 : 0);
        if (reject) expect(diagnostics).toContain('Use a new workspace');
      },
    };
  }
  await start(root.path).stop(true);
  let app = start(workspace);
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(async () => { await page.close(); await app.stop(); });
  await app.ready();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const saved = () => expect(page.locator('.workbench-bar').getByText('Saved', { exact: true })).toBeVisible();
  const select = () => button('Left urn').click();
  await page.addInitScript(() => {
    // Delay the restore notification and preserve the stream order behind it.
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
    const request = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const response = await request(input, init);
      const address = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
      if (!address.endsWith('/comparisons') || document.documentElement.dataset.watchPreflight !== 'true') return response;
      const json = response.json.bind(response);
      response.json = async () => {
        const result: unknown = await json();
        // Let the application's readiness continuation run before releasing its scene read.
        setTimeout(() => { document.documentElement.dataset.preflightRead = 'true'; }, 0);
        return result;
      };
      return response;
    };
  });
  await page.goto(origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button('Sign in').click();
  await page.getByLabel('Scene prompt').fill(themes[0].prompt);
  expect(await (await page.request.get(origin + '/projects')).json()).toEqual([]);
  await button('Generate concept').click();
  await button('Exact grid').click();
  await expect(page.getByRole('group', { name: 'Exact grid' }).locator('canvas')).toHaveAttribute('width', '1152');
  await button('Original').click();
  await button('Edit').click();
  await button('Left subject prop').click();
  await page.getByLabel('Element name').fill('Left urn');
  await button('Done').click();
  await button('Build Scene').first().click();
  await button('Confirm build').click();
  await expect(page.getByText(/Scene ready for editing/)).toBeVisible({ timeout: 35_000 });
  await select();
  await saved();
  const path = page.url().replace('/project/', '/projects/');
  const scene = async () => SceneBody.parse(await (await page.request.get(path + '/scene')).json()).scene;
  const jobs = async () => JobSnapshot.parse(await (await page.request.get(path + '/jobs')).json());
  using database = { db: openDatabase(join(workspace, 'trial.sqlite')), [Symbol.dispose]() { this.db.close(); } };
  const { db } = database;
  const store = artworkStore(db, join(workspace, 'art'));
  const initial = await scene();
  const original = initial.variants.find(v => v.assetId === 'left')!;
  const { projectId } = initial;
  expect(fake.sampled).toEqual(['concept', 'plate', 'studio-frame', 'studio-prop', 'studio-prop']);
  const records = initial.variants.map(v => db.read(tx => getArtwork(tx, projectId, v.id)));
  expect(records.map(a => a.workflow.id)).toEqual(['flux-scenery', 'flux-artwork', 'flux-artwork', 'flux-artwork']);
  expect(new Set(records.map(a => a.variant.sourceId)).size).toBe(4);
  expect(original.maskId && original.effects?.shadow && original.effects?.glow).toBeTruthy();
  const sample = async (current: BuiltScene, x: number) => {
    const { rgba } = await renderBuild(store, current);
    const index = 4 * (410 * 1152 + x);
    return Array.from(rgba.subarray(index, index + 3));
  };
  expect(await sample(initial, 105)).toEqual(themes[0].prop);
  const x = page.getByLabel('X', { exact: true });
  await x.fill('260');
  await x.press('Enter');
  await saved();
  expect(await sample(await scene(), 105)).toEqual(themes[0].plate);
  await button('Hide').click();
  await saved();
  const hidden = await scene();
  expect(hidden.layouts.landscape.placements.left?.visible).toBe(false);
  expect(await sample(hidden, 260)).toEqual(themes[0].plate);
  for (let i = 0; i < 2; i++) {
    const receipt = page.waitForResponse(response => response.url().endsWith('/scene/commands') && response.ok());
    await button('Undo').click();
    await receipt;
    await saved();
  }
  const before = await scene();
  expect(before.layouts).toEqual(initial.layouts);
  const prompt = 'Give this urn a green patinated bronze finish';
  const submit = async (text: string) => {
    await page.getByLabel('Refinement prompt').fill(text);
    await button('Try Structure Control').click();
  };
  await expect(button('Compare both')).toHaveCount(0);
  let posts = 0;
  await page.route('**/comparisons', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    await route.fetch();
    await route.abort();
  });
  await submit(prompt);
  const card = (index: number) => page.getByRole('region', { name: 'Local comparison ' + index })
    .getByRole('button', { name: 'Compare Structure Control' });
  await expect(card(1)).toBeEnabled({ timeout: 25_000 });
  await page.unroute('**/comparisons');
  expect(posts).toBe(1);
  const snapshot = await jobs();
  expect(snapshot.jobs).toHaveLength(3);
  const [group] = snapshot.comparisons!;
  expect(group!.members).toHaveLength(1);
  const { jobId } = group!.members[0];
  const spec = db.read(tx => frozen(tx, projectId, jobId));
  expect(spec).toMatchObject({ revisionId: before.revisionId, parent: original, designInput: original,
    workflow: { id: 'flux-control', version: 'v1' }, operation: { prompt, sourceId: original.sourceId },
    designRun: { processing: 'design-control-v1', model: 'flux1-dev-fp8.safetensors' } });
  expect(fake.graphs).toHaveLength(1);
  expect(fake.graphs[0]).toMatchObject({
    2: { inputs: { text: designPrompt(prompt) } }, 3: { inputs: { guidance: 4 } },
    6: { inputs: { seed: spec.designRun!.seed, steps: 20, denoise: 1, positive: ['15', 0] } },
    10: { class_type: 'BiRefNetRMBG' }, 14: { inputs: { low_threshold: 0.1, high_threshold: 0.3 } },
    15: { inputs: { strength: 0.7, start_percent: 0, end_percent: 0.8 } },
  });
  expect(await scene()).toEqual(before);
  await card(1).click();
  await expect(page.getByRole('region', { name: 'Inspector' }).locator('footer')
    .getByRole('button', { name: 'Apply Structure Control' })).toBeVisible();
  await button('Hide Inspector').click();
  await expect(page.locator('footer[aria-label="Scene review controls"]')
    .getByRole('slider', { name: 'Zoom' })).toBeVisible();
  await button('Isolated').click();
  await expect(button('Isolated')).toHaveAttribute('aria-pressed', 'true');
  await button('In scene').click();
  await button('Keep original').click();
  expect(await scene()).toEqual(before);

  async function restart() {
    await app.stop();
    await start(workspace, false).stop(true);
    app = start(workspace);
    await app.ready();
    await page.reload();
    await select();
  }
  await restart();
  await card(1).click();
  await button('Apply Structure Control').click();
  await saved();
  const applied = await scene();
  expect(applied.layouts).toEqual(before.layouts);
  expect(await sample(applied, 105)).toEqual([28, 154, 128]);
  const candidate = applied.variants.find(v => v.assetId === 'left' && v.id !== original.id)!;
  expect(candidate.effects?.glow).toBeTruthy();
  expect(candidate.effects?.shadow).toBeTruthy();
  expect(candidate.effects).not.toEqual(original.effects);
  await button('Undo').click();
  await saved();
  await expect(card(1)).toBeEnabled();
  await card(1).click();
  await button('Apply Structure Control').click();
  await saved();
  const persisted = await scene();
  await restart();
  expect(await scene()).toEqual(persisted);
  await expect(page.getByLabel('Artwork variant')).toHaveValue(candidate.id);
  await expect(page.locator('html')).toHaveAttribute('data-project-stream-open', 'true');
  await page.evaluate(() => { document.documentElement.dataset.holdRevision = 'true'; });
  await button('Restore Original').click();
  await saved();
  await expect(page.getByLabel('Artwork variant')).toHaveValue(original.id);
  await expect(page.locator('html')).toHaveAttribute('data-held-revision', 'true');
  await page.getByLabel('Refinement prompt').fill('Use polished copper');
  await expect(button('Try Structure Control')).toBeEnabled();
  const reading = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let secondPosts = 0;
  // Start the same-revision read during preflight and keep it pending until readiness is consumed.
  await page.route('**/scene', async route => {
    reading.resolve();
    await release.promise;
    await route.continue();
  }, { times: 1 });
  await page.route('**/comparisons', async route => {
    if (route.request().method() === 'POST') {
      secondPosts++;
      return route.continue();
    }
    const response = await route.fetch();
    await page.evaluate(() => window.dispatchEvent(new Event('release-test-revision')));
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await reading.promise;
    const payload: unknown = await response.json();
    await route.fulfill({ status: response.status(), json: payload });
  });
  try {
    await page.evaluate(() => { document.documentElement.dataset.watchPreflight = 'true'; });
    await button('Try Structure Control').click();
    await expect(page.locator('html')).toHaveAttribute('data-preflight-read', 'true');
    expect(secondPosts).toBe(0);
  } finally { release.resolve(); }
  await expect(card(2)).toBeEnabled({ timeout: 25_000 });
  expect(secondPosts).toBe(1);
  await page.unroute('**/comparisons');
  await expect(card(1)).toBeEnabled();
  expect((await jobs()).comparisons?.[0]).toEqual(group);
  expect(fake.graphs).toHaveLength(2);
  expect(fake.graphs[1]?.['2']?.inputs.text).toBe(designPrompt('Use polished copper'));
  await card(1).click();
  await button('Apply Structure Control').click();
  await saved();
  await expect(page.getByLabel('Artwork variant')).toHaveValue(candidate.id);
});
