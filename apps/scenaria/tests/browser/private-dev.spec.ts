import { randomBytes } from 'node:crypto';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hash } from '@node-rs/argon2';
import { z } from 'zod';
import { expect, test, type Page } from '@playwright/test';
import { openDatabase } from '../../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../../libs/scenaria/projects/index.ts';
import { initialize } from '../../../../libs/scenaria/revisions/index.ts';
import { freePort } from '../scenaria-test-port.ts';
import { seedArtwork } from '../revision-fixture.ts';

async function privateDevFixture(privateDevGenerationUser?: string) {
  const { createApi } = await import('../../dist/node/apps/scenaria/api/http.js');
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const root = await mkdtemp(join(tmpdir(), 'scenaria-dev-browser-'));
  const db = openDatabase(join(root, 'test.sqlite'));
  let app: Awaited<ReturnType<typeof createApi>> | undefined;
  try {
    await cp('dist/harness', join(root, 'dist/harness'), { recursive: true });
    await writeFile(join(root, 'REVISION'), 'a'.repeat(40));
    app = await createApi({ db, origin, key: randomBytes(32), privateDevRoot: root, privateDevGenerationUser,
      artworkRoot: join(root, 'art') });
    const digest = await hash('test');
    const ownerId = db.write(tx => insertAccount(tx, 'artist', digest));
    await app.listen(port, '127.0.0.1');
    return { root, origin, db, ownerId, async close() {
      await app?.close();
      db.close();
      await rm(root, { recursive: true, force: true });
    } };
  } catch (error) {
    await app?.close();
    db.close();
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

// Closing only the page can leave a spare browser connection open, and the
// server waits for it. Closing the context drops every connection.
const release = (page: Page) => page.context().close();

test('packaged private dev shows generation disabled and saves existing scenes on one origin', async ({ page }) => {
  const fixture = await privateDevFixture();
  try {
    const { root, origin, db, ownerId } = fixture;
    const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
      requestId: 'test', name: 'Saved garden',
    }).project);
    const { plan, command } = await seedArtwork(db, root, projectId, sceneId);
    db.write(tx => initialize(tx, { ownerId, projectId }, plan, command, 'Build'));
    await page.goto(origin);
    await expect(page.getByText(/generation is disabled/i)).toBeVisible();
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Sign in').click();
    await expect(page.getByText(/generation is disabled/i)).toBeVisible();
    await expect(page.getByLabel('Scene prompt')).toHaveCount(0);
    await page.getByRole('button', { name: /Saved garden/ }).click();
    await button('Left lantern').click();
    await expect(page.locator('canvas')).toHaveAttribute('width', String(plan.source.width));
    await expect(page.locator('canvas')).toBeVisible();
    await expect(page.getByText(/generation is disabled/i)).toBeVisible();
    await expect(page.getByLabel('Refinement prompt')).toHaveCount(0);
    const [saved] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith('/scene/commands')),
      button('Hide').click(),
    ]);
    expect(saved.ok()).toBe(true);
    await page.reload();
    await button('Left lantern').click();
    await expect(button('Show')).toBeVisible();
  } finally {
    await release(page);
    await fixture.close();
  }
});

test('packaged private dev serves Scenaria icons under its content security policy', async ({ page }) => {
  const fixture = await privateDevFixture();
  try {
    const document = await page.goto(fixture.origin);
    const csp = document?.headers()['content-security-policy'];
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("img-src 'self'");

    // The loading screen shows a smaller mark until sign-in replaces it.
    await expect(page.getByRole('heading', { name: 'Sign in to Scenaria' })).toBeVisible();
    const brandMark = page.locator('.brand img');
    await expect(brandMark).toHaveAttribute('aria-hidden', 'true');
    await expect(brandMark).toHaveJSProperty('width', 22);
    await expect(brandMark).toHaveJSProperty('height', 22);
    await brandMark.evaluate((image: HTMLImageElement) => image.decode());

    const manifest = await page.locator('link[rel="manifest"]').evaluate(async (link: HTMLLinkElement) => {
      const response = await fetch(link.href);
      const data: unknown = await response.json();
      return {
        type: response.headers.get('content-type'),
        url: response.url,
        data,
      };
    });
    const data = z.object({
      name: z.string(), short_name: z.string(), start_url: z.string(), display: z.string(),
      icons: z.array(z.object({ src: z.string() })),
    }).parse(manifest.data);
    expect(manifest.type).toContain('application/manifest+json');
    expect(data).toMatchObject({
      name: 'Scenaria', short_name: 'Scenaria', start_url: '/', display: 'standalone',
    });
    const iconLinks = await page.locator('link[rel="icon"], link[rel="apple-touch-icon"]')
      .evaluateAll(links => links.map(link => { if (!(link instanceof HTMLLinkElement)) throw new Error('Expected a link'); return link.href; }));
    expect(iconLinks).toHaveLength(3);
    expect(data.icons).toHaveLength(3);
    const iconUrls = [...iconLinks, ...data.icons.map(icon => new URL(icon.src, manifest.url).href)];
    for (const url of iconUrls) {
      expect(new URL(url).origin).toBe(fixture.origin);
      const response = await page.request.get(url);
      expect(response.ok()).toBe(true);
      expect(response.headers()['content-type']).toBe(url.endsWith('.svg') ? 'image/svg+xml' : 'image/png');
      await page.evaluate(async src => {
        const image = new Image();
        image.src = src;
        await image.decode();
      }, url);
    }
  } finally {
    await release(page);
    await fixture.close();
  }
});

test('packaged private dev plays the sign-in carousel under its content security policy', async ({ page }) => {
  const fixture = await privateDevFixture();
  try {
    await page.addInitScript(() => {
      const blocked: string[] = [];
      window.scenariaTestBlocked = blocked;
      document.addEventListener('securitypolicyviolation', event => {
        // Zod probes for eval in the shared contracts and handles the refusal.
        if (event.blockedURI === 'eval' && !event.sourceFile.includes('SignIn')) return;
        blocked.push([event.violatedDirective, event.blockedURI, event.sourceFile].join(' '));
      });
    });
    const errors: string[] = [];
    const fonts: Array<{ url: string; status: number; type: string | undefined; cache: string | undefined }> = [];
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(error.message));
    page.on('response', response => {
      if (new URL(response.url()).pathname.endsWith('.woff2')) {
        fonts.push({
          url: response.url(),
          status: response.status(),
          type: response.headers()['content-type'],
          cache: response.headers()['cache-control'],
        });
      }
    });
    // The page can ask for its first font after the load event, and fonts.ready
    // resolves at once while none is loading. Listen for it before navigating.
    const [, response] = await Promise.all([
      page.waitForResponse(font => new URL(font.url()).pathname.endsWith('.woff2')),
      page.goto(fixture.origin),
    ]);
    // The page needs no inline styles, whether or not the policy allows them.
    expect(await response!.text()).not.toMatch(/<style|\sstyle=/);
    await page.evaluate(() => document.fonts.ready);
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts) {
      expect(font.status, font.url).toBe(200);
      expect(font.type, font.url).toMatch(/^font\/woff2/);
      expect(font.cache, font.url).toBe('public, max-age=31536000, immutable');
    }
    expect(await page.evaluate(() => [...document.fonts].some(font =>
      font.family.includes('Inter Variable') && font.status === 'loaded'))).toBe(true);
    const tabs = page.getByRole('tab');
    await expect(tabs).toHaveCount(5);
    for (const tab of await tabs.all()) {
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      await expect.poll(() => page.locator('.car-slide.on').evaluate(slide =>
        slide.getAnimations({ subtree: true }).filter(animation => animation.playState === 'running').length)).toBeGreaterThan(0);
    }
    // Staggered scenes depend on custom properties that React sets at runtime.
    await tabs.first().click();
    const delays = await page.locator('.scn-composer i').evaluateAll(letters =>
      new Set(letters.map(letter => getComputedStyle(letter).animationDelay)).size);
    expect(delays).toBeGreaterThan(50);
    expect(await page.evaluate(() => window.scenariaTestBlocked)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await release(page);
    await fixture.close();
  }
});

test('packaged private dev plays a tour under its content security policy, even with generation off', async ({ page }) => {
  const fixture = await privateDevFixture();
  try {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const blocked: string[] = [];
      window.scenariaTestBlocked = blocked;
      document.addEventListener('securitypolicyviolation', event =>
        blocked.push([event.violatedDirective, event.blockedURI, event.sourceFile].join(' ')));
    });
    await page.goto(fixture.origin);
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Sign in').click();
    const errors: string[] = [];
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('pageerror', error => errors.push(error.message));
    await button('Tours').click();
    // Zod has already probed for eval, so from here even that is a violation.
    await page.evaluate(() => { window.scenariaTestBlocked.length = 0; });
    const limit = 'Generation is off for your account, so you can only watch this for now.';
    await expect(page.getByRole('button', { name: /^Redesign a prop/ })).toContainText(limit);
    await page.getByRole('button', { name: /^Redesign a prop/ }).click();
    const card = page.getByRole('dialog', { name: 'Redesign a prop tour' });
    await expect(card).toContainText(limit);
    for (let step = 1; step <= 8; step++) {
      await expect(card).toContainText(step + ' of 8');
      await button(step === 8 ? 'Finish' : 'Next').click();
    }
    await expect(button('Try it in this sample')).toBeVisible();
    await expect(page.getByLabel('Artwork variant')).toHaveValue('sample-job-1-result');
    expect(await page.evaluate(() => window.scenariaTestBlocked)).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await release(page);
    await fixture.close();
  }
});

test('packaged private dev renders saved scenes for the configured artist and keeps a submitted concept across reloads', async ({ page }) => {
  const fixture = await privateDevFixture('artist');
  try {
    const { root, origin, db, ownerId } = fixture;
    const { projectId, sceneId } = db.write(tx => createProject(tx, ownerId, {
      requestId: 'test', name: 'Saved garden',
    }).project);
    const { plan, command } = await seedArtwork(db, root, projectId, sceneId);
    db.write(tx => initialize(tx, { ownerId, projectId }, plan, command, 'Build'));
    await page.goto(origin);
    await expect(page.getByRole('heading', { name: 'Sign in to Scenaria' })).toBeVisible();
    await expect(page.getByText(/generation is disabled/i)).toHaveCount(0);
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const [projectPage] = await Promise.all([
      page.waitForResponse(r => r.url() === origin + '/project/' + projectId),
      page.getByRole('button', { name: /Saved garden/ }).click(),
    ]);
    const csp = projectPage.headers()['content-security-policy'];
    expect(csp).toContain("script-src 'self'");
    expect(csp).not.toContain("'unsafe-eval'");
    const canvas = page.locator('.scene-board canvas');
    await expect(canvas).toHaveAttribute('width', String(plan.source.width));
    await expect(canvas).toBeVisible();
    await page.getByRole('link', { name: 'Scenaria Home' }).click();
    await page.getByLabel('Scene prompt').fill('A garden under moonlight');
    const [submitted] = await Promise.all([
      page.waitForResponse(r => r.request().method() === 'POST' && r.url() === origin + '/concepts'),
      page.getByRole('button', { name: 'Generate concept', exact: true }).click(),
    ]);
    expect(submitted.status()).toBe(201);
    await expect(page).toHaveURL(/\/project\/[a-f0-9-]+$/);
    await expect(page.getByRole('status').filter({ hasText: 'Pending' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('status').filter({ hasText: 'Pending' })).toBeVisible();
    await expect(page.getByText(/generation is disabled/i)).toHaveCount(0);
  } finally {
    await release(page);
    await fixture.close();
  }
});
