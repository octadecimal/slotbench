import { randomBytes } from 'node:crypto';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { hash } from '@node-rs/argon2';
import { insertAccount } from '../../../../libs/scenaria/projects/index.ts';
import { Session } from '../../studio/home/http.ts';
import { journeyPreview } from '../journey-preview.ts';
import { boards, builtScene, button, chat, layer, maskOf } from './split-marks.ts';

test.use({ viewport: { width: 1680, height: 1000 }, actionTimeout: 30_000 });
test.setTimeout(150_000);
test.describe.configure({ mode: 'parallel' });

test('successful tighter edge warns, compares, applies, undoes, and stays usable at 390px phone width', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: { area: [0.245, 0.225, 0.755, 0.775] } });
  try {
    await builtScene(page, stack);
    const first = maskOf(stack);

    await layer(page, 'Runtime reels').click();
    await expect(button(page, 'Try a tighter edge')).toBeVisible();
    await button(page, 'Try a tighter edge').click();
    await expect(button(page, 'Compare candidate 1')).toBeVisible({ timeout: 30_000 });

    // 390px phone width shows the Chat warning and the comparison view cleanly
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('separator', { name: 'Resize Inspector' })).toHaveCount(0);
    const chatToggle = page.locator('[data-pane-toggle="Chat"]');
    if ((await chatToggle.getAttribute('aria-expanded')) !== 'true') await chatToggle.click();
    await expect(chat(page)).toContainText('Symbols may cover the frame’s inner edge');
    const inspToggle = page.locator('[data-pane-toggle="Inspector"]');
    if ((await inspToggle.getAttribute('aria-expanded')) !== 'true') await inspToggle.click();
    await expect(inspToggle).toHaveAttribute('aria-expanded', 'true');
    const inspector = page.getByRole('region', { name: 'Inspector' });
    await expect(inspector.getByRole('button', { name: 'Compare candidate 1', exact: true })).toBeVisible();
    const btnBox = await inspector.getByRole('button', { name: 'Try a tighter edge', exact: true }).boundingBox();
    expect(btnBox).not.toBeNull();
    expect(btnBox!.x + btnBox!.width).toBeLessThanOrEqual(390);

    await inspector.getByRole('button', { name: 'Compare candidate 1', exact: true }).click();
    await expect(boards(page)).toHaveCount(2);
    await expect(page.getByText('Look at all four sides of both.')).toBeVisible();
    await button(page, 'Apply').first().click();
    await expect(boards(page)).toHaveCount(0);
    const appliedMask = maskOf(stack);
    expect(appliedMask).not.toBe(first);

    await page.setViewportSize({ width: 1680, height: 1000 });
    await button(page, 'Undo').click();
    await expect.poll(() => maskOf(stack)).toBe(first);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('hosted API refuses tighter edge and retry/resume while preserving cancel/dismiss', async ({ page }) => {
  const dir = join(process.cwd(), '.tmp-hosted-2f-' + Math.random().toString(36).slice(2));
  await mkdir(join(dir, 'dist/harness/assets'), { recursive: true });
  await writeFile(join(dir, 'REVISION'), '0'.repeat(40));
  await writeFile(join(dir, 'dist/harness/index.html'), '<script src="/assets/app.js"></script>');
  await writeFile(join(dir, 'dist/harness/assets/app.js'), '');
  const { createApi } = await import('../../dist/node/apps/scenaria/api/http.js');
  const { openDatabase } = await import('../../../../libs/scenaria/persistence/src/index.ts');
  const { createProject } = await import('../../../../libs/scenaria/projects/index.ts');
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  const hostedOrigin = 'http://127.0.0.1:4199';
  const app = await createApi({
    db,
    origin: hostedOrigin,
    key: randomBytes(32),
    artworkRoot: join(dir, 'art'),
    privateDevRoot: dir,
    privateDevGenerationUser: 'hosteduser',
    splitConcepts: true,
  });
  try {
    const digest = await hash('test-password-12345');
    const ownerId = db.write(tx => insertAccount(tx, 'hosteduser', digest));
    await app.listen(4199, '127.0.0.1');

    const pre = await fetch(`${hostedOrigin}/session`, { headers: { origin: hostedOrigin } });
    const preCookie = pre.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const preSession = Session.parse(await pre.json());
    expect(preSession.tighterEdge).toBeUndefined();

    const signIn = await fetch(`${hostedOrigin}/session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: preCookie, 'x-csrf-token': preSession.csrfToken, origin: hostedOrigin },
      body: JSON.stringify({ username: 'hosteduser', password: 'test-password-12345' }),
    });
    expect(signIn.status).toBe(200);
    const cookie = signIn.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
    const session = Session.parse(await (await fetch(`${hostedOrigin}/session`, { headers: { cookie, origin: hostedOrigin } })).json());
    const authHeaders = { 'content-type': 'application/json', cookie, 'x-csrf-token': session.csrfToken, origin: hostedOrigin };

    // Authenticated + CSRF POST to /splits/repairs reaches the local-only feature guard (400)
    const { project: { projectId }, jobId } = db.write(tx => {
      const { project } = createProject(tx, ownerId, { name: 'Hosted Project', requestId: 'p-req' });
      const id = 'job-tighter-1';
      tx.run('INSERT INTO worker_jobs (job, turn) VALUES (?, 0)',
        JSON.stringify({
          id, projectId: project.projectId, requestId: 'tighter-restored',
          payload: { kind: 'repairSplit', revisionId: 'rev-1', layer: 'reels', tighter: true },
          state: 'interrupted', progress: 0.1, checkpoint: null, attempt: 1, claim: null,
          pauseRequested: false, reservedUntil: 0, retries: 0, stepRetries: 0, probes: 0, readyAt: 0,
        }));
      return { project, jobId: id };
    });

    const post = await fetch(`${hostedOrigin}/projects/${projectId}/splits/repairs`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ requestId: 'req-1', revisionId: 'rev-1', layer: 'reels', tighter: true }),
    });
    expect(post.status).toBe(400);

    // Retry and resume are refused (403) on restored tighter jobs, while cancel and dismiss are preserved
    const retryRes = await fetch(`${hostedOrigin}/projects/${projectId}/jobs/${jobId}/control`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'retry', attempt: 1, acknowledged: true }),
    });
    expect(retryRes.status).toBe(403);

    const resumeRes = await fetch(`${hostedOrigin}/projects/${projectId}/jobs/${jobId}/control`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'resume' }),
    });
    expect(resumeRes.status).toBe(403);

    const cancelJobId = db.write(tx => {
      const id = 'job-tighter-cancel';
      tx.run('INSERT INTO worker_jobs (job, turn) VALUES (?, 0)',
        JSON.stringify({
          id, projectId, requestId: 'tighter-cancel-req',
          payload: { kind: 'repairSplit', revisionId: 'rev-1', layer: 'reels', tighter: true },
          state: 'queued', progress: 0, checkpoint: null, attempt: 1, claim: null,
          pauseRequested: false, reservedUntil: 0, retries: 0, stepRetries: 0, probes: 0, readyAt: 0,
        }));
      return id;
    });
    const cancelRes = await fetch(`${hostedOrigin}/projects/${projectId}/jobs/${cancelJobId}/control`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'cancel' }),
    });
    expect(cancelRes.status).toBe(200);

    const dismissRes = await fetch(`${hostedOrigin}/projects/${projectId}/jobs/${jobId}/control`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ kind: 'dismiss', attempt: 1 }),
    });
    expect(dismissRes.status).toBe(200);
  } finally {
    await page.close();
    await app.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
