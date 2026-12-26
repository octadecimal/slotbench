import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { scene, syntheticImages } from '../../../../libs/scenaria/testing/index.ts';
import { homePreview } from '../home-preview.ts';

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
test('return to a waiting build, ignore late events and recover a blocked assembly', async ({ page }) => {
  const demo = await homePreview(0);
  try {
    await page.goto(demo.server.resolvedUrls!.local[0]!);
    await page.getByLabel('Username').fill('studio');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByLabel('Scene prompt').fill('Bright garden');
    await button(page, 'Generate concept').click();
    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    await expect(page.getByText(/Build unavailable/)).toBeVisible();
    const row = demo.examples.get(page.url().split('/').at(-1)!)!;
    const current = row.concepts.current!;
    const job = { ...row.snapshot.jobs[0]!, id: 'assembly', requestId: 'build', state: 'waiting' as const,
      progress: 0.3, result: { kind: 'buildPreview' as const, previews: ['painting-1'] } };
    row.snapshot.jobs.push(job);
    current.job = job;
    const project = row.project;
    const posts: string[] = [];
    page.on('request', r => { if (r.method() === 'POST') posts.push(r.postDataJSON().kind); });
    const projectStatus = page.getByRole('complementary', { name: 'Project tools' }).getByRole('status');
    async function expectWaiting() {
      await expect(page.getByRole('heading', { name: 'Waiting for ComfyUI', exact: true })).toBeVisible();
      await expect(projectStatus.filter({ hasText: /^Waiting for ComfyUI$/ })).toBeVisible();
    }
    await page.reload();
    await expectWaiting();
    await expect(page.getByRole('img', { name: 'Approved concept' })).toBeVisible();
    await button(page, 'Preview asset 1').click();
    await expect(page.getByRole('img', { name: 'Asset preview' })).toBeVisible();
    await expect.poll(() => row.streams.size).toBe(1);
    const prior = [...row.streams][0]!;
    for (const stream of row.streams) {
      const old = { projectId: project.projectId, sequence: row.snapshot.cursor - 1,
        event: { type: 'job', jobId: job.id, state: 'completed', progress: 1 } };
      stream.write('data: ' + JSON.stringify(old) + '\n\n');
      stream.write('data: ' + JSON.stringify({ ...old, sequence: row.snapshot.cursor + 2 }) + '\n\n');
    }
    await expect.poll(() => row.streams.has(prior)).toBe(false);
    await page.route('**/control', async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await button(page, 'Pause').click();
    await button(page, 'Resume').click();
    await expect(page.getByText(/Could not verify/)).toHaveCount(0);
    await expectWaiting();
    await button(page, 'Cancel job').click();
    await expect(projectStatus.filter({ hasText: /^Cancelled$/ })).toBeVisible();
    Object.assign(job, { state: 'interrupted', warning: demo.retryWarning });
    demo.publish(row, job);
    await expect(page.getByText(demo.retryWarning)).toBeVisible();
    expect(posts).toEqual(['pause', 'resume', 'cancel']);
    await button(page, 'Retry anyway').click();
    await expectWaiting();
    Object.assign(job, { state: 'blocked' });
    current.canEdit = true;
    demo.publish(row, job);
    await expect(button(page, 'Edit plan')).toBeEnabled();
    expect(posts).toEqual(['pause', 'resume', 'cancel', 'retry']);
    await button(page, 'Edit plan').click();
    await expect(button(page, 'Build Scene').first()).toBeEnabled();
  } finally { await page.close(); await demo.server.close(); }
});

test('an in-flight build opens the first editable revision without navigating or submitting again', async ({ page }) => {
  const demo = await homePreview(0);
  try {
    await page.goto(demo.server.resolvedUrls!.local[0]!);
    await page.getByLabel('Username').fill('studio');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByLabel('Scene prompt').fill('Bright garden');
    await button(page, 'Generate concept').click();
    await expect(button(page, 'Build Scene').first()).toBeVisible();
    const url = page.url();
    const row = demo.examples.get(url.split('/').at(-1)!)!;
    row.buildEnabled = true;
    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    await expect(page.getByRole('img', { name: 'Approved concept' })).toBeVisible();
    const job = row.concepts.current!.job!;
    const doc = { ...scene(), projectId: row.project.projectId, sceneId: row.project.sceneId };
    const images = syntheticImages();
    await page.route('**/files/*', async route => {
      const id = route.request().url().split('/').at(-1)!;
      const variant = doc.variants.find(v => v.id === id || Object.values(v.effects ?? {}).includes(id));
      if (!variant) return route.continue();
      const body = await sharp(images.get(id)!, { raw: { ...variant.crop.output, channels: 4 } }).png().toBuffer();
      await route.fulfill({ body, contentType: 'image/png' });
    });
    await page.route('**/scene', route => route.fulfill({ json: { scene: doc } }));
    Object.assign(job, { state: 'running', progress: 0.8,
      result: { kind: 'build', revisionId: doc.revisionId, previews: ['plate-1'] } });
    demo.publish(row, job);
    await button(page, 'Left lantern').click();
    await expect(page.getByText('Running')).toBeVisible();
    Object.assign(job, { state: 'completed', progress: 1 });
    demo.publish(row, job);
    await expect(page.getByText('Completed')).toBeVisible();
    await expect(page.getByLabel('Artwork variant')).toHaveValue('left-1');
    expect(page.url()).toBe(url);
    expect(row.snapshot.jobs).toHaveLength(2);
  } finally { await page.close(); await demo.server.close(); }
});
