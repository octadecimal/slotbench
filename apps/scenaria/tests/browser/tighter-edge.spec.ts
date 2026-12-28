import { randomBytes } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { Session } from '../../studio/home/http.ts';
import { journeyPreview } from '../journey-preview.ts';
import { builtScene, button, layer } from './split-marks.ts';

test.use({ viewport: { width: 1680, height: 1000 }, actionTimeout: 30_000 });
test.setTimeout(150_000);
test.describe.configure({ mode: 'parallel' });

test('local Runtime reels offers Try a tighter edge and phone width keeps it usable', async ({ page }) => {
  const stack = await journeyPreview(0, undefined, { split: {} });
  try {
    await builtScene(page, stack);
    await layer(page, 'Runtime reels').click();
    await expect(button(page, 'Try a tighter edge')).toBeVisible();
    await expect(button(page, 'Refine')).toBeVisible();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(async () => {
      if (await button(page, 'Show Inspector').isVisible()) await button(page, 'Show Inspector').click({ timeout: 1000 });
      await expect(button(page, 'Try a tighter edge')).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 30_000 });
    const box = await button(page, 'Try a tighter edge').boundingBox();
    expect(box).not.toBeNull();
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('hosted API refuses tighter edge and omits the capability', async ({ page }) => {
  const dir = join(process.cwd(), '.tmp-hosted-2f-' + Math.random().toString(36).slice(2));
  await mkdir(dir, { recursive: true });
  const { createApi } = await import('../../dist/node/apps/scenaria/api/http.js');
  const { openDatabase } = await import('../../../../libs/scenaria/persistence/src/index.ts');
  const db = openDatabase(join(dir, 'scenaria.sqlite'));
  const app = await createApi({
    db,
    origin: 'https://www.scenaria.app',
    key: randomBytes(32),
    artworkRoot: join(dir, 'art'),
    buildEnabled: true,
    splitConcepts: true,
  });
  try {
    const server = app.getHttpAdapter().getInstance();
    const session = await server.inject({ method: 'GET', url: '/session' });
    expect(session.statusCode).toBe(200);
    expect(Session.parse(session.json()).tighterEdge).toBeUndefined();

    const post = await server.inject({
      method: 'POST',
      url: '/projects/p1/splits/repairs',
      payload: { requestId: 'req-1', revisionId: 'rev-1', layer: 'reels', tighter: true },
    });
    expect([400, 401, 403]).toContain(post.statusCode);
  } finally {
    await page.close();
    await app.close();
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});
