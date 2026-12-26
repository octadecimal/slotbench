import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { z } from 'zod';
import { CandidateBody, CandidateJob, SceneBody, SessionToken } from '../response.ts';
import { renderBuild } from '../../worker/build.ts';
import { ComparisonReadiness, ComparisonReceipt, JobSnapshot, JobView } from '../../../../libs/scenaria/contracts/index.ts';
import type { BuiltScene, Point, VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { getArtwork } from '../../../../libs/scenaria/artwork/index.ts';
import { appendChat } from '../../../../libs/scenaria/jobs/index.ts';
import { projectJobs } from '../../../../libs/scenaria/queue/index.ts';
import type { candidate } from '../../../../libs/scenaria/refinements/index.ts';
import { openScene } from '../../../../libs/scenaria/revisions/index.ts';
import type { Edit } from '../../../../libs/scenaria/scene/index.ts';
import { composite } from '../../../../libs/scenaria/scene/composite.ts';
import { drawScene, transformPoint } from '../../../../libs/scenaria/scene/drawing.ts';
import { redesignPreview } from '../redesign-preview.ts';
import { freePort } from '../scenaria-test-port.ts';
import {
  baselineSeed, changedShapeSeed, colorPrompt, missedRequestSeed, redesignPrompt, redesignProvider,
  shiftedContactSeed, stripe,
} from '../redesign-provider.ts';
import { scoreDesign } from '../redesign-scoring.ts';
import { submitOfflineColor } from './offline-color.ts';
import { saveAndReread } from './reread.ts';
import { saveScene } from './stored-scene.ts';

type Stack = Awaited<ReturnType<typeof redesignPreview>>;
type Candidate = ReturnType<typeof candidate>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const scene = (stack: Stack) => {
  const document = stack.db.read(tx => openScene(tx, stack.scope).scene);
  if (document.state !== 'built') throw new Error('Expected a built fixture scene');
  return document;
};
const saved = (page: Page) => expect(page.locator('.workbench-bar').getByText('Saved', { exact: true })).toBeVisible();

async function openProject(page: Page, stack: { origin: string }) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByRole('button', { name: /Redesign baseline/ }).click();
  await button(page, 'Left lantern').click();
}

async function generate(page: Page, number: number, prompt = redesignPrompt,
  afterSubmit?: () => Promise<void>): Promise<Candidate> {
  await page.getByLabel('Refinement prompt').fill(prompt);
  await button(page, 'Generate variant').click();
  await afterSubmit?.();
  return openCandidate(page, number);
}

async function openCandidate(page: Page, number: number): Promise<Candidate> {
  const compare = button(page, 'Compare candidate ' + number);
  await expect(compare).toBeVisible();
  const response = page.waitForResponse(r => r.url().includes('/candidates/') && r.request().method() === 'GET');
  await compare.click();
  return CandidateBody.parse(await (await response).json());
}

async function pixels(stack: Stack, id: string) {
  const { bytes } = await stack.store.read(stack.scope.projectId, id);
  return sharp(bytes).ensureAlpha().raw().toBuffer();
}

async function score(stack: Stack, item: Candidate, reference: VariantRef, subject: 'prop' | 'figure' = 'prop') {
  const { variant, settings } = item.artwork;
  expect(variant.crop).toEqual(reference.crop);
  async function mask(ref: VariantRef) {
    const { bytes } = await stack.store.read(stack.scope.projectId, ref.maskId!);
    const image = sharp(bytes);
    const alpha = await image.extractChannel((await image.metadata()).hasAlpha ? 'alpha' : 0).raw().toBuffer();
    return { ...ref.crop.output, alpha };
  }
  const original = await stack.store.read(stack.scope.projectId, z.string().parse(settings.originalId));
  return scoreDesign(await mask(reference), await mask(variant), Buffer.from(original.bytes), subject);
}

function requestedStripes(rgb: Uint8Array, width: number) {
  return [13, 20, 27].every(x => {
    const pixel = 4 * (35 * width + x);
    return rgb[pixel + 3]! >= 128 && stripe(x).every((value, channel) =>
      Math.abs(rgb[pixel + channel]! - value) <= 5);
  });
}

function propSprites(document: BuiltScene) {
  const { sprites } = drawScene(document);
  return sprites.filter(sprite => ['left-art', 'left-shadow', 'left-glow'].includes(sprite.elementId));
}

function worldContact(document: BuiltScene, point: Point) {
  const art = propSprites(document).find(sprite => sprite.kind === 'artwork')!;
  return transformPoint(art.transform, point);
}

async function assertPose(stack: Stack, document: BuiltScene, item: Candidate, base: Point, anchor: Point, floor: Point) {
  expect(item.artwork.variant.pivot).toEqual(base);
  expect(worldContact(document, item.pivot)).toEqual(anchor);
  expect(worldContact(document, base)).toEqual(floor);
  const { variant } = item.artwork;
  const sprites = propSprites(document);
  for (const kind of ['shadow', 'glow'] as const) {
    const effect = sprites.find(sprite => sprite.kind === kind)!;
    expect(effect.imageId).toEqual(variant.effects![kind]);
    expect(transformPoint(effect.transform, base)).toEqual(floor);
    const rgba = await pixels(stack, effect.imageId);
    const alphaAt = (x: number, y: number) => rgba[4 * (y * variant.crop.output.width + x) + 3]!;
    if (kind === 'shadow') {
      expect(alphaAt(base.x, base.y)).toBeGreaterThan(0);
      expect(alphaAt(base.x, 35)).toBe(0);
    } else {
      expect(alphaAt(base.x - 11, 35)).toBeGreaterThan(0);
      expect(alphaAt(base.x, 35)).toBe(0);
    }
  }
}

async function footprint(stack: Stack, document: BuiltScene) {
  const sprites = propSprites(document);
  const images = await Promise.all(sprites.map(async s => [s.imageId, await pixels(stack, s.imageId)] as const));
  return composite(document.layouts.landscape.size, sprites, new Map(images));
}

async function canvasPixels(page: Page, expected: Uint8Array) {
  const style = await page.addStyleTag({ content: `
    .scene-box { visibility:hidden }
    .scene-board canvas { position:fixed !important; left:0; top:0;
      z-index:1000; width:auto !important; height:auto !important }
  ` });
  try {
    let rgba = Buffer.alloc(0);
    await expect.poll(async () => {
      const screenshot = await page.locator('.scene-board canvas').screenshot({ scale: 'css' });
      rgba = Buffer.from(await sharp(screenshot).ensureAlpha().raw().toBuffer());
      if (rgba.length !== expected.length) return Infinity;
      return rgba.reduce((error, value, i) => Math.max(error, Math.abs(value - expected[i]!)), 0);
    }).toBeLessThanOrEqual(3);
    return rgba;
  } finally {
    await style.evaluate(node => node.parentNode?.removeChild(node));
  }
}

function assertIsolation(a: Uint8Array, b: Uint8Array, oldFootprint: Uint8Array, newFootprint: Uint8Array) {
  let changed = 0, outside = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (!a.subarray(i, i + 4).some((value, c) => value !== b[i + c])) continue;
    changed++;
    if (!oldFootprint[i + 3] && !newFootprint[i + 3]) outside++;
  }
  expect(changed).toBeGreaterThan(0);
  expect(outside).toBe(0);
}

for (const [family, graph] of [['flux-variant', 'VAEEncode'], ['flux-control', 'ControlNetApplyAdvanced'],
  ['flux-kontext', 'ReferenceLatent']] as const) {
  test(family + ' sends the planned design even for a direct color prompt', async ({ page }) => {
    const stack = await redesignPreview(0, [baselineSeed], family);
    try {
      await openProject(page, stack);
      const before = scene(stack);
      const prior = before.variants.find(v => v.id === 'left-1')!;
      stack.fake.rejectedDesigns = 1;
      const item = await generate(page, 1, colorPrompt);
      expect(item.artwork.workflow.id).toBe(family);
      expect(item.artwork.settings.seed).toBeUndefined();
      const stored = stack.db.read(tx => getArtwork(tx, stack.scope.projectId, item.artwork.variant.id));
      expect(stored.settings).toMatchObject({ seed: baselineSeed, designVariantId: prior.id,
        operation: { prompt: colorPrompt, region: prior.crop.region, sourceId: prior.sourceId },
        settings: { referenceMaskId: prior.maskId } });
      expect(stack.fake.seeds).toEqual([baselineSeed, baselineSeed]);
      expect(stack.fake.methods).toEqual([graph, graph]);
      expect(scene(stack)).toEqual(before);
    } finally {
      await page.close();
      await stack.close();
    }
  });
}

test('v4 retries the same seed and publishes a scored redesign for Compare, Apply and reopen', async ({ page }) => {
  const planned = [baselineSeed, missedRequestSeed, changedShapeSeed, shiftedContactSeed];
  const stack = await redesignPreview(0, planned);
  try {
    await openProject(page, stack);
    const before = scene(stack);
    const oldImage = await renderBuild(stack.store, before);
    const oldCanvas = await canvasPixels(page, oldImage.rgba);
    const prior = before.variants.find(v => v.id === 'left-1')!;
    stack.fake.rejectedDesigns = 1;
    stack.fake.offline = true;
    const item = await generate(page, 1, redesignPrompt, async () => {
      await expect.poll(() => stack.db.read(tx => projectJobs(tx, stack.scope.projectId))
        .some(job => job.state === 'waiting')).toBe(true);
      const [reserved] = stack.manifest.values();
      expect(reserved?.inputs.length).toBeGreaterThan(0);
      expect(reserved?.inputs.every(input => input.seed === baselineSeed)).toBe(true);
      expect(reserved?.runs).toEqual([]);
      stack.fake.offline = false;
    });
    expect(item.artwork.workflow).toEqual({ id: 'flux-variant', version: 'v4' });
    expect(item.artwork.settings.seed).toBe(baselineSeed);
    expect(item.artwork.settings.operation).toMatchObject({ prompt: redesignPrompt, region: prior.crop.region });
    expect(item.artwork.settings.settings).toMatchObject({ referenceMaskId: prior.maskId });
    const run = stack.manifest.get(item.jobId);
    expect(run?.inputs.length).toBeGreaterThan(2);
    expect(run?.inputs.every(input => input.seed === baselineSeed)).toBe(true);
    expect(run?.runs.map(input => input.seed)).toEqual([baselineSeed, baselineSeed]);
    expect(stack.fake.seeds).toEqual([baselineSeed, baselineSeed]);
    const result = await score(stack, item, prior);
    expect(result.preRecovery.bottomDelta).toBe(-3);
    expect(result.finished.geometryPass).toBeTruthy();
    expect(result.finished.bottomDelta).toBe(0);
    expect(result.priorMask.rawIoU).toBe(1);
    const evidence = z.object({ restoredSupportPixels: z.number() }).parse(item.artwork.settings.settings);
    expect(evidence.restoredSupportPixels).toBeGreaterThan(0);
    expect(result.finished.rawIoU).toBeGreaterThan(result.preRecovery.rawIoU);
    expect(requestedStripes(result.unmasked, prior.crop.output.width)).toBeTruthy();
    expect(requestedStripes(await pixels(stack, item.artwork.variant.id), prior.crop.output.width)).toBeTruthy();
    const variant = page.getByLabel('Artwork variant');
    expect(scene(stack)).toEqual(before);
    await button(page, 'Isolated').click();
    await expect(button(page, 'Isolated')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'In scene').click();
    await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
    await saveAndReread(page, () => button(page, 'Apply candidate').click());
    await expect(variant).toHaveValue(item.artwork.variant.id);
    await saved(page);
    const after = scene(stack);
    expect(after.layouts).toEqual(before.layouts);
    const anchor = before.layouts.landscape.placements.left!.position;
    await assertPose(stack, after, item, { x: 20, y: 73 }, anchor, anchor);
    const [newImage, oldFootprint, newFootprint] = await Promise.all([
      renderBuild(stack.store, after), footprint(stack, before), footprint(stack, after),
    ]);
    assertIsolation(oldImage.rgba, newImage.rgba, oldFootprint, newFootprint);
    assertIsolation(oldCanvas, await canvasPixels(page, newImage.rgba), oldFootprint, newFootprint);
    await saveAndReread(page, () => variant.selectOption(prior.id));
    await saved(page);
    expect((await renderBuild(stack.store, scene(stack))).rgba).toEqual(oldImage.rgba);

    const missed = await generate(page, 2);
    expect(missed.artwork.settings.seed).toBe(missedRequestSeed);
    const missedScore = await score(stack, missed, prior);
    expect(missedScore.finished.geometryPass).toBe(true);
    expect(requestedStripes(missedScore.unmasked, prior.crop.output.width)).toBe(false);
    await button(page, 'Done reviewing').click();
    const changed = await generate(page, 3);
    expect(changed.artwork.settings.seed).toBe(changedShapeSeed);
    const changedScore = await score(stack, changed, prior);
    expect(changedScore.finished.shapePass).toBe(false);
    expect(changedScore.finished.contactPass).toBe(true);
    const changedFigureScore = await score(stack, changed, prior, 'figure');
    expect(changedFigureScore.finished.normalizedIoU).toBeLessThan(.855);
    expect(requestedStripes(changedScore.unmasked, prior.crop.output.width)).toBe(true);
    await button(page, 'Done reviewing').click();

    const shifted = await generate(page, 4);
    expect(shifted.artwork.settings.seed).toBe(shiftedContactSeed);
    const shiftedScore = await score(stack, shifted, prior);
    expect(shiftedScore.finished.shapePass).toBe(true);
    expect(shiftedScore.finished.bottomDelta).toBe(3);
    expect(shiftedScore.finished.contactPass).toBe(false);
    expect(shiftedScore.finished.geometryPass).toBe(false);
    expect(requestedStripes(shiftedScore.unmasked, prior.crop.output.width)).toBe(true);
    await saveScene(() => scene(stack), () => button(page, 'Apply candidate').click());
    await expect(variant).toHaveValue(shifted.artwork.variant.id);
    await saved(page);
    const shiftedScene = scene(stack);
    expect(shiftedScene.layouts).toEqual(before.layouts);
    expect(shifted.pivot).toEqual({ x: 20, y: 76 });
    await assertPose(stack, shiftedScene, shifted, { x: 20, y: 76 }, anchor, anchor);
    const art = propSprites(shiftedScene).find(sprite => sprite.kind === 'artwork')!;
    const { size } = shiftedScene.layouts.landscape;
    const renderedArt = composite(size, [art], new Map([[art.imageId, await pixels(stack, art.imageId)]]));
    const last = renderedArt.findLastIndex((alpha, i) => i % 4 === 3 && alpha >= 128);
    expect(Math.floor(last / (4 * size.width)) + 1).toBe(anchor.y);
    const shiftedImage = await renderBuild(stack.store, shiftedScene);
    assertIsolation(oldCanvas, await canvasPixels(page, shiftedImage.rgba), oldFootprint, await footprint(stack, shiftedScene));
    await saveScene(() => scene(stack), () => variant.selectOption(prior.id));
    await saved(page);

    stack.fake.offline = true;
    const traffic = stack.fake.requests;
    await submitOfflineColor(page, colorPrompt);
    const color = await openCandidate(page, 5);
    expect(color.artwork).toMatchObject({ provider: 'local', workflow: { id: 'guided-color', version: 'v1' } });
    expect(color.artwork.variant.maskId).toBe(prior.maskId);
    expect(color.artwork.variant.effects).toEqual(prior.effects);
    const originalPixels = await pixels(stack, prior.id);
    const colorPixels = await pixels(stack, color.artwork.variant.id);
    expect(colorPixels.filter((_, i) => i % 4 === 3)).toEqual(originalPixels.filter((_, i) => i % 4 === 3));
    const sample = 4 * (35 * prior.crop.output.width + 20);
    expect([...originalPixels.subarray(sample, sample + 4)]).toEqual([116, 62, 40, 255]);
    expect([...colorPixels.subarray(sample, sample + 4)]).toEqual([0, 71, 171, 255]);
    expect(stack.fake.requests).toBe(traffic);
    expect([...stack.manifest.values()].map(entry => entry.seed)).toEqual(planned);
    expect(stack.fake.seeds).toEqual([baselineSeed, ...planned]);
    await button(page, 'Done reviewing').click();
    await saveScene(() => scene(stack), () => variant.selectOption(item.artwork.variant.id));
    await saved(page);
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(variant).toHaveValue(item.artwork.variant.id);
    expect((await renderBuild(stack.store, scene(stack))).rgba).toEqual(newImage.rgba);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('correction offsets and deliberate pivots resolve to the expected rendered contact', async ({ page }) => {
  const stack = await redesignPreview(0, [missedRequestSeed, missedRequestSeed]);
  try {
    await openProject(page, stack);
    const origin = stack.origin + '/projects/' + stack.scope.projectId;
    const session = await page.request.get(stack.origin + '/session');
    const headers = { origin: stack.origin, 'x-csrf-token': SessionToken.parse(await session.json()).csrfToken };
    const get = async <T>(path: string, schema: z.ZodType<T>) => {
      const result = await page.request.get(origin + path);
      expect(result.ok()).toBe(true);
      return schema.parse(await result.json());
    };
    const post = async <T>(path: string, data: object, schema: z.ZodType<T>) => {
      const result = await page.request.post(origin + path, { headers, data });
      expect(result.status()).toBe(201);
      return schema.parse(await result.json());
    };
    const selection = (variantId: string) => ({ revisionId: scene(stack).revisionId, elementId: 'left', variantId });
    const command = (edit: Edit) => post('/scene/commands', { command: {
      commandId: randomUUID(), expectedRevision: scene(stack).revisionId, target: 'left', edit,
    } }, SceneBody);
    const apply = (item: Candidate) => post('/candidates/apply', {
      ...selection(item.current), requestId: randomUUID(), candidateId: item.artwork.variant.id,
    }, SceneBody);
    async function submit(variantId: string, change: object, files = {}): Promise<Candidate> {
      const job = await post('/refinements', { ...files, requestId: randomUUID(),
        payload: { kind: 'refine', ...selection(variantId), change },
      }, JobView);
      await expect.poll(async () => (await get('/jobs/' + job.id, JobView)).state).toBe('completed');
      const { result } = await get('/jobs/' + job.id, CandidateJob);
      return get('/candidates/' + result.variantId, CandidateBody);
    }

    await command({ type: 'MoveElement', position: { x: 45, y: 130 } });
    await command({ type: 'ResizeElement', scaleX: 1.25, scaleY: 1.5 });
    const original = scene(stack);
    const anchor = { x: 45, y: 130 };
    const correction = await submit('left-1', { kind: 'mask', marks: [157.5, 158.5].map(y => ({
      mode: 'keep', radius: .51, points: [{ x: 16.5, y }, { x: 35.5, y }],
    })) }, { sourceId: 'painting', maskId: 'left-cutout' });
    expect(correction.artwork.variant.pivot).toEqual({ x: 20, y: 75 });
    expect(correction.pivot).toEqual({ x: 20, y: 73 });
    await apply(correction);
    const floor = { x: 45, y: 133 };
    expect(worldContact(scene(stack), { x: 20, y: 75 })).toEqual(floor);
    const correctionId = correction.artwork.variant.id;
    const change = { kind: 'prompt', prompt: redesignPrompt };
    const automatic = await submit(correctionId, change);
    expect(automatic.pivot).toEqual({ x: 20, y: 73 });
    await apply(automatic);
    const autoScene = scene(stack);
    await assertPose(stack, autoScene, automatic, { x: 20, y: 75 }, anchor, floor);
    expect(autoScene.layouts).toEqual(original.layouts);

    const id = automatic.artwork.variant.id;
    const deliberate = { x: 16, y: 71 };
    await command({ type: 'SetPivot', variantId: id, pivot: deliberate });
    const adjusted = await get('/candidates/' + id, CandidateBody);
    expect(adjusted.pivot).toEqual(deliberate);
    const overridden = scene(stack);
    expect(overridden.layouts).toEqual(autoScene.layouts);
    // Position fields alone would pass even though the visible contact moved.
    expect(worldContact(overridden, { x: 20, y: 75 })).not.toEqual(floor);
    await assertPose(stack, overridden, adjusted, { x: 20, y: 75 }, anchor, { x: 50, y: 136 });
    await command({ type: 'SelectVariant', variantId: correctionId });
    expect((await get('/candidates/' + id, CandidateBody)).pivot).toEqual(deliberate);
    await apply(await get('/candidates/' + id, CandidateBody));
    await assertPose(stack, scene(stack), adjusted, { x: 20, y: 75 }, anchor, { x: 50, y: 136 });

    await command({ type: 'SelectVariant', variantId: 'left-1' });
    const originalPivot = { x: 14, y: 68 };
    await command({ type: 'SetPivot', variantId: 'left-1', pivot: originalPivot });
    const fresh = await submit('left-1', change);
    expect(fresh.pivot).toEqual({ x: 20, y: 75 });
    await apply(fresh);
    await assertPose(stack, scene(stack), fresh, { x: 20, y: 75 }, anchor, anchor);
    await command({ type: 'SelectVariant', variantId: 'left-1' });
    expect(worldContact(scene(stack), originalPivot)).toEqual(anchor);
    expect(scene(stack).layouts).toEqual(original.layouts);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('paired API survives a lost response and reconnect without submitting again', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison');
  try {
    await openProject(page, stack);
    const path = stack.origin + '/projects/' + stack.scope.projectId;
    const csrf = SessionToken.parse(await (await page.request.get(stack.origin + '/session')).json()).csrfToken;
    const ready = ComparisonReadiness.parse(await (await page.request.get(path + '/comparisons')).json());
    const action = { ...ready.eligible.find(e => e.elementId === 'left'), actionId: randomUUID(),
      intent: 'appearance', prompt: colorPrompt };
    const submit = () => page.request.post(path + '/comparisons', {
      data: action, headers: { origin: stack.origin, 'x-csrf-token': csrf },
    });
    const jobs = async () => JobSnapshot.parse(await (await page.request.get(path + '/jobs')).json());
    // Discard the first response. Reopen from the same authenticated snapshot.
    expect((await submit()).status()).toBe(201);
    await page.reload();
    const receipt = ComparisonReceipt.parse(await (await submit()).json());
    expect(receipt.request).toEqual(action);
    await expect.poll(async () => (await jobs()).jobs.filter(job => job.comparisonId === action.actionId)
      .map(job => job.state)).toEqual(['completed', 'completed']);
    const restored = await jobs();
    expect(restored.comparisons).toEqual([receipt]);
    expect(restored.jobs.filter(job => job.comparisonId).map(job => job.id)).toEqual(receipt.members.map(m => m.jobId));
    expect(stack.fake.seeds).toHaveLength(2);
    expect(stack.fake.seeds[0]).toEqual(stack.fake.seeds[1]);
    expect(stack.fake.methods).toEqual(['ControlNetApplyAdvanced', 'ReferenceLatent']);
    expect(scene(stack).revisionId).toEqual(action.revisionId);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('comparison preflight never posts a draft replaced while readiness is pending', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison');
  try {
    await openProject(page, stack);
    const draft = page.getByLabel('Refinement prompt');
    const compare = button(page, 'Compare both');
    await draft.fill(colorPrompt);
    await expect(compare).toBeEnabled();
    const reading = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    let posts = 0;
    await page.route('**/comparisons', async route => {
      if (route.request().method() === 'POST') {
        posts++;
        return route.abort();
      }
      reading.resolve();
      await release.promise;
      await route.continue();
    });
    try {
      await compare.click();
      await reading.promise;
      await draft.fill('Keep the original glass and warm the metal');
    } finally { release.resolve(); }
    await expect(page.getByRole('alert')).toContainText('Check the current scene and prompt');
    await expect(compare).toBeEnabled();
    await expect(draft).toHaveValue('Keep the original glass and warm the metal');
    expect(posts).toBe(0);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('compare both in the editor, preserve the split and reopen with three saved choices', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison');
  try {
    await openProject(page, stack);
    const original = scene(stack);
    let posts = 0;
    await page.route('**/comparisons', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      posts++;
      await route.fetch();
      await route.abort();
    });
    await page.getByLabel('Refinement prompt').fill(redesignPrompt);
    await button(page, 'Compare both').click();
    const group = page.getByRole('region', { name: 'Local comparison 1' });
    const compare = (method: string) => group.getByRole('button', { name: 'Compare ' + method, exact: true });
    const exactPrompt = page.locator('.chat-prompt').filter({ hasText: redesignPrompt });
    await expect(compare('Structure Control')).toBeEnabled({ timeout: 20_000 });
    await expect(exactPrompt).toHaveCount(1);
    expect(posts).toBe(1);
    await page.unroute('**/comparisons');
    expect(scene(stack).revisionId).toBe(original.revisionId);
    await compare('Structure Control').click();
    await expect(page.getByText('Previewing Structure Control on Left lantern · not applied', { exact: true })).toBeVisible();
    const divider = page.getByRole('separator', { name: 'Compare scenes' });
    await divider.press('Home');
    await divider.press('ArrowRight');
    const split = await divider.getAttribute('aria-valuenow');
    await page.getByRole('slider', { name: 'Zoom' }).press('End');
    await button(page, 'Isolated').click();
    await compare('Kontext').click();
    await expect(page.getByText('Previewing Kontext on Left lantern · not applied', { exact: true })).toBeVisible();
    await expect(divider).toHaveAttribute('aria-valuenow', split!);
    await expect(page.getByRole('slider', { name: 'Zoom' })).toHaveValue('5');
    await expect(button(page, 'Isolated')).toHaveAttribute('aria-pressed', 'true');
    await button(page, 'Keep original').click();
    await expect(compare('Kontext')).toBeFocused();
    expect(scene(stack).revisionId).toBe(original.revisionId);

    await compare('Kontext').press('Enter');
    await expect(button(page, 'Keep original')).toBeFocused();
    const sceneCanvas = page.getByRole('region', { name: 'Scene canvas' });
    const pendingApply = Promise.withResolvers<void>();
    await page.route('**/candidates/apply', async route => {
      await pendingApply.promise;
      await route.continue();
    }, { times: 1 });
    try {
      await button(page, 'Apply Kontext').press('Enter');
      await expect(sceneCanvas).toBeFocused();
      expect(scene(stack).revisionId).toBe(original.revisionId);
    } finally {
      pendingApply.resolve();
    }
    await expect.poll(() => scene(stack).revisionId).not.toBe(original.revisionId);
    await expect(sceneCanvas).toBeFocused();
    await page.reload();
    await button(page, 'Left lantern').click();
    const savedChoices = page.getByRole('region', { name: 'Saved redesign artwork' });
    await expect(savedChoices.getByText('Original', { exact: true })).toBeVisible();
    await expect(savedChoices.getByRole('button', { name: 'Kontext · In scene' })).toBeVisible();
    await expect(compare('Structure Control')).toBeDisabled();
    // Wait for the optimistic save receipt before pressing Enter on Apply.
    const restored = page.waitForResponse(response =>
      response.url().endsWith('/scene/commands') && response.request().method() === 'POST' && response.ok());
    await button(page, 'Restore Original').click();
    await restored;
    expect(scene(stack).hierarchy.elements.some(e => e.id === 'left' && e.kind === 'prop' && e.variantId === 'left-1')).toBe(true);
    await expect(compare('Structure Control')).toBeEnabled();
    await compare('Structure Control').click();
    const applyStructure = button(page, 'Apply Structure Control');
    await expect(applyStructure).toBeEnabled();
    const applied = page.waitForResponse(r => r.url().endsWith('/candidates/apply') && r.request().method() === 'POST');
    await applyStructure.press('Enter');
    expect((await applied).status()).toBe(201);
    await expect(group.getByText('Structure Control · In scene')).toBeVisible();
    await button(page, 'Undo').click();
    await expect(compare('Structure Control')).toBeEnabled();
    await expect(button(page, 'Start a new comparison')).toHaveCount(0);
    expect(stack.fake.seeds).toHaveLength(2);
    expect(stack.fake.seeds[0]).toEqual(stack.fake.seeds[1]);
  } finally {
    await page.close();
    await stack.close();
  }
});

for (const width of [1000, 700]) {
  test(`keyboard review follows the controls from Chat to Inspector at ${width}px`, async ({ page }) => {
    const stack = await redesignPreview(0, undefined, 'comparison', 'flux-kontext');
    try {
      await openProject(page, stack);
      await page.getByLabel('Refinement prompt').fill(redesignPrompt);
      await button(page, 'Compare both').click();
      const compare = page.getByRole('region', { name: 'Local comparison 1', exact: true })
        .getByRole('button', { name: 'Compare Kontext', exact: true });
      await expect(compare).toBeEnabled();
      await page.setViewportSize({ width, height: 840 });
      await expect(button(page, 'Hide Chat')).toBeVisible();
      await compare.press('Enter');
      const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
      await expect(inspector.getByRole('button', { name: 'Keep original' })).toBeFocused();
      await inspector.getByRole('button', { name: 'Compare Structure Control', exact: true }).press('Enter');
      await expect(inspector.getByRole('button', { name: 'Apply Structure Control', exact: true })).toBeVisible();
      await expect(inspector.getByRole('button', { name: 'Keep original' })).toBeFocused();
      await expect(button(page, 'Keep original')).toHaveCount(1);
    } finally {
      await page.close();
      await stack.close();
    }
  });
}

test('a saved redesign warning stays with its own method during review and after reopen', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison', 'flux-kontext');
  try {
    await openProject(page, stack);
    await page.getByLabel('Refinement prompt').fill(redesignPrompt);
    await button(page, 'Compare both').click();
    const group = page.getByRole('region', { name: 'Local comparison 1' });
    const compare = group.getByRole('button', { name: 'Compare Kontext', exact: true });
    const warning = 'Tight crop. Inspect the shadow and glow at the edges.';
    const contextCard = compare.locator('..');
    const controlCard = group.getByRole('button', { name: 'Compare Structure Control', exact: true }).locator('..');
    await expect(compare).toBeEnabled();
    await expect(contextCard.getByText(warning)).toBeVisible();
    await expect(controlCard.getByText(warning)).toHaveCount(0);
    await expect(page.getByText(warning, { exact: true })).toHaveCount(1);
    await expect(group.getByRole('button', { name: /Retry/ })).toHaveCount(0);
    await compare.click();
    await expect(button(page, 'Apply Kontext')).toHaveAccessibleDescription(warning);
    const inspector = page.getByRole('region', { name: 'Inspector', exact: true });
    await expect(inspector.locator('footer').getByRole('button', { name: 'Apply Kontext' })).toBeVisible();
    const zoom = page.getByRole('slider', { name: 'Zoom' });
    const split = page.getByRole('separator', { name: 'Compare scenes' });
    await zoom.press('End');
    await split.press('Home');
    await button(page, 'Isolated').click();
    const details = inspector.getByRole('button', { name: 'Method details', exact: true });
    await details.click();
    await expect(inspector.getByText('flux-kontext · v1', { exact: true })).toBeVisible();
    await details.click();
    for (const width of [1524, 1000, 700]) {
      await page.setViewportSize({ width, height: 840 });
      if (await inspector.isVisible()) await button(page, 'Hide Inspector').click();
      const footer = page.locator('footer[aria-label="Scene review controls"]');
      await expect(footer.getByRole('button', { name: 'Apply Kontext' })).toBeVisible();
      await expect(zoom).toHaveValue('5');
      await expect(split).toHaveAttribute('aria-valuenow', '0');
      await expect(button(page, 'Isolated')).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByText(warning, { exact: true })).toBeVisible();
      await expect(button(page, 'Apply Kontext')).toHaveAccessibleDescription(warning);
      if (width === 700) {
        if (await button(page, 'Show Chat').isVisible()) await button(page, 'Show Chat').click();
        await expect(button(page, 'Hide Chat')).toBeVisible();
        await button(page, 'Apply Kontext').click({ trial: true });
        await zoom.press('Escape');
        await expect(button(page, 'Show Chat')).toBeVisible();
      }
      await button(page, 'Show Inspector').click();
      if (width === 700) {
        await zoom.press('Escape');
        await expect(inspector).toBeHidden();
        await expect(button(page, 'Keep original')).toBeVisible();
      }
    }
    await page.setViewportSize({ width: 1524, height: 840 });
    await page.getByRole('slider', { name: 'Zoom' }).press('Escape');
    await expect(button(page, 'Keep original')).toBeHidden();
    await expect(button(page, 'Left lantern')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByText(warning, { exact: true })).toHaveCount(1);
    await compare.click();
    await expect(button(page, 'Apply Kontext')).toHaveAccessibleDescription(warning);
    const path = stack.origin + '/projects/' + stack.scope.projectId;
    const snapshot = JobSnapshot.parse(await (await page.request.get(path + '/jobs')).json());
    const controlJob = snapshot.comparisons![0]!.members[0].jobId;
    stack.db.write(tx => {
      for (let i = 0; i < 50; i++) appendChat(tx, stack.scope.projectId, controlJob, {
        kind: 'summary', text: 'Later Chat entry ' + (i + 1),
      });
    });
    const paged = JobSnapshot.parse(await (await page.request.get(path + '/jobs')).json());
    expect(paged.chat.entries.every(entry => entry.message.kind !== 'comparisonIssue')).toBe(true);
    await page.reload();
    await page.getByRole('searchbox', { name: 'Find in Chat' }).fill(redesignPrompt);
    await expect(page.getByRole('region', { name: 'Find results' })
      .getByRole('button', { name: /Left lantern/ })).toBeVisible();

    await button(page, 'Left lantern').click();
    await expect(contextCard.getByText(warning)).toBeVisible();
    await expect(controlCard.getByText(warning)).toHaveCount(0);
    await expect(page.getByText(warning, { exact: true })).toHaveCount(1);
    await expect(group.getByText(redesignPrompt, { exact: true })).toHaveCount(1);
    await button(page, 'Earlier messages').click();
    await expect(page.getByText(warning, { exact: true })).toHaveCount(1);
    await expect(group.getByText(redesignPrompt, { exact: true })).toHaveCount(1);
    await expect(contextCard.getByText(warning)).toBeVisible();
    await expect(controlCard.getByText(warning)).toHaveCount(0);
    await expect(group.getByRole('button', { name: /Retry/ })).toHaveCount(0);
    await compare.click();
    await expect(button(page, 'Apply Kontext')).toHaveAccessibleDescription(warning);
  } finally {
    await page.close();
    await stack.close();
  }
});

test('Desktop launcher uses independent opt-ins and recovers the workspace on restart', async ({ page }) => {
  const workspace = await mkdtemp(join(tmpdir(), 'scenaria-trial-launch-'));
  const fake = await redesignProvider(true);
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  let stop: (() => Promise<void>) | undefined;
  async function launch(...flags: string[]) {
    // The directory itself is owned by the test. The launcher claims a new child.
    const child = spawn(process.execPath, ['--import', 'tsx', 'tools/trial-redesign.mjs',
      '--port', String(port), '--workspace', join(workspace, 'trial'), '--comfy', fake.origin, ...flags],
    { stdio: ['pipe', 'pipe', 'pipe'] });
    const exit = once(child, 'exit');
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', text => { diagnostics += text; });
    child.stdout.resume();
    stop = async () => {
      if (child.exitCode === null) child.stdin.end('q\n');
      const code: unknown = (await exit)[0];
      expect(code, diagnostics).toBe(0);
    };
    await expect.poll(async () => {
      if (child.exitCode !== null) throw new Error(diagnostics || 'Trial exited before startup');
      return (await fetch(origin + '/session').catch(() => undefined))?.status;
    }, { timeout: 12_000 }).toBe(200);
  }
  try {
    await launch('--worker-trial');
    await openProject(page, { origin });
    await expect(button(page, 'Generate variant')).toBeVisible();
    const projectUrl = page.url();
    const path = projectUrl.replace(/\/project\//, '/projects/');
    const readiness = async () => ComparisonReadiness.parse(await (await page.request.get(path + '/comparisons')).json());
    expect((await readiness()).enabled).toBe(false);
    await stop?.();

    await launch('--api-trial');
    await page.reload();
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill(redesignPrompt);
    await button(page, 'Compare both').click();
    await expect(page.getByText('Both methods are blocked. Original and your prompt are saved.')).toBeVisible();
    expect(fake.requests).toBe(0);
    await stop?.();

    await launch('--api-trial', '--worker-trial');
    await page.reload();
    await button(page, 'Left lantern').click();
    expect(page.url()).toBe(projectUrl);
    const history = page.getByRole('region', { name: 'Local comparison 1' });
    await expect(history.getByText(redesignPrompt, { exact: true })).toBeVisible();
    await history.getByRole('button', { name: 'Start a new comparison' }).click();
    const comparison = page.getByRole('region', { name: 'Local comparison 2' });
    await expect(comparison.getByRole('button', { name: 'Compare Kontext' })).toBeEnabled({ timeout: 20_000 });
    await expect(history.getByText('Both methods are blocked. Original and your prompt are saved.')).toBeVisible();
    await stop?.();

    await launch('--api-trial', '--worker-trial');
    await page.reload();
    await button(page, 'Left lantern').click();
    await expect(comparison.getByRole('button', { name: 'Compare Structure Control' })).toBeEnabled();
    await expect(comparison.getByRole('button', { name: 'Compare Kontext' })).toBeEnabled();
    expect(fake.seeds).toHaveLength(2);
  } finally {
    await page.close();
    try { await stop?.(); } finally {
      await fake.close();
      await rm(workspace, { force: true, recursive: true });
    }
  }
});

test('Desktop launcher defaults to Scenaria directories without touching old ones and reopens old or copied workspaces', async ({ page }) => {
  test.setTimeout(90_000);
  const localAppData = await mkdtemp(join(tmpdir(), 'scenaria-trial-appdata-'));
  const oldRedesignDir = join(localAppData, 'Scenerra-RedesignTrial');
  const newRedesignDir = join(localAppData, 'Scenaria-RedesignTrial');
  const oldMaterialDir = join(localAppData, 'Scenerra-MaterialTrial');
  const newMaterialDir = join(localAppData, 'Scenaria-MaterialTrial');
  await mkdir(oldRedesignDir);
  await writeFile(join(oldRedesignDir, 'sentinel.txt'), 'keep-old');
  await mkdir(oldMaterialDir);
  await writeFile(join(oldMaterialDir, 'sentinel.txt'), 'keep-old-material');
  const fake = await redesignProvider(true);
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  let stop: (() => Promise<void>) | undefined;
  async function launch(...flags: string[]) {
    const child = spawn(process.execPath, ['--import', 'tsx', 'tools/trial-redesign.mjs',
      '--port', String(port), '--comfy', fake.origin, ...flags],
    { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, LOCALAPPDATA: localAppData } });
    const exit = once(child, 'exit');
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', text => { diagnostics += text; });
    child.stdout.resume();
    stop = async () => {
      if (child.exitCode === null) child.stdin.end('q\n');
      const code: unknown = (await exit)[0];
      expect(code, diagnostics).toBe(0);
    };
    await expect.poll(async () => {
      if (child.exitCode !== null) throw new Error(diagnostics || 'Trial exited before startup');
      return (await fetch(origin + '/session').catch(() => undefined))?.status;
    }, { timeout: 12_000 }).toBe(200);
  }
  try {
    // Default redesign start creates only Scenaria-RedesignTrial and leaves Scenerra-RedesignTrial untouched.
    await launch();
    expect(await readdir(oldRedesignDir)).toEqual(['sentinel.txt']);
    expect(await readFile(join(oldRedesignDir, 'sentinel.txt'), 'utf8')).toBe('keep-old');
    expect(await readdir(newRedesignDir)).toContain('redesign-trial.key');
    expect((await readdir(localAppData)).sort()).toEqual(['Scenaria-RedesignTrial', 'Scenerra-MaterialTrial', 'Scenerra-RedesignTrial']);
    await stop?.();

    // Default empty start creates only Scenaria-MaterialTrial and leaves Scenerra-MaterialTrial untouched.
    await launch('--empty-start');
    expect(await readdir(oldMaterialDir)).toEqual(['sentinel.txt']);
    expect(await readFile(join(oldMaterialDir, 'sentinel.txt'), 'utf8')).toBe('keep-old-material');
    expect(await readdir(newMaterialDir)).toContain('material-trial.key');
    expect((await readdir(localAppData)).sort()).toEqual(['Scenaria-MaterialTrial', 'Scenaria-RedesignTrial', 'Scenerra-MaterialTrial', 'Scenerra-RedesignTrial']);
    await stop?.();

    // Seed and reopen a synthetic trial from an old-named directory through --workspace.
    await rm(oldRedesignDir, { recursive: true });
    await launch('--workspace', oldRedesignDir);
    await openProject(page, { origin });
    await expect(button(page, 'Generate variant')).toBeVisible();
    const projectUrl = page.url();
    await stop?.();

    await launch('--workspace', oldRedesignDir);
    await page.goto(projectUrl);
    await button(page, 'Left lantern').click();
    await expect(button(page, 'Generate variant')).toBeVisible();
    await stop?.();

    // Copy the old directory to a new private one with the new name, verify files, and reopen the copy.
    const copiedDir = join(localAppData, 'Scenaria-RedesignTrial-copy');
    await cp(oldRedesignDir, copiedDir, { recursive: true });
    expect(await readdir(copiedDir)).toEqual(await readdir(oldRedesignDir));
    await launch('--workspace', copiedDir);
    await page.goto(projectUrl);
    await button(page, 'Left lantern').click();
    await expect(button(page, 'Generate variant')).toBeVisible();
    await stop?.();
  } finally {
    await page.close();
    try { await stop?.(); } finally {
      await fake.close();
      await rm(localAppData, { force: true, recursive: true });
    }
  }
});

test('Kontext can arrive first, and a late preview leaves a new selection alone', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison');
  const probe = Promise.withResolvers<void>();
  const preview = Promise.withResolvers<void>();
  try {
    stack.fake.gates.set('/object_info/ControlNetApplyAdvanced', probe.promise);
    await openProject(page, stack);
    await page.getByLabel('Refinement prompt').fill(redesignPrompt);
    await button(page, 'Compare both').click();
    const group = page.getByRole('region', { name: 'Local comparison 1' });
    const control = group.getByRole('group', { name: 'Structure Control', exact: true });
    await control.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(control.getByRole('button', { name: 'Resume', exact: true })).toBeVisible();
    probe.resolve();
    const kontext = group.getByRole('button', { name: 'Compare Kontext', exact: true });
    await expect(kontext).toBeEnabled();
    expect(stack.fake.methods).toEqual(['ReferenceLatent']);
    await control.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(group.getByRole('button', { name: 'Compare Structure Control' })).toBeEnabled();
    expect(stack.fake.methods).toEqual(['ReferenceLatent', 'ControlNetApplyAdvanced']);

    const requested = Promise.withResolvers<void>();
    await page.route('**/candidates/*', async route => {
      const response = await route.fetch();
      requested.resolve();
      await preview.promise;
      await route.fulfill({ response });
    });
    await kontext.click();
    await requested.promise;
    const revision = scene(stack).revisionId;
    await button(page, 'Right lantern').click();
    const returned = page.waitForResponse(response => response.url().includes('/candidates/'));
    preview.resolve();
    await returned;
    await expect(button(page, 'Right lantern')).toBeVisible();
    await expect(button(page, 'Apply Kontext')).toHaveCount(0);
    await expect(page.getByRole('separator', { name: 'Compare scenes' })).toHaveCount(0);
    expect(scene(stack).revisionId).toBe(revision);
  } finally {
    probe.resolve();
    preview.resolve();
    await page.close();
    await stack.close();
  }
});

test('a blocked or cancelled method leaves the other method available', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison');
  const gate = Promise.withResolvers<void>();
  try {
    stack.fake.unavailable.add('/models/controlnet');
    await openProject(page, stack);
    await page.getByLabel('Refinement prompt').fill(redesignPrompt);
    await button(page, 'Compare both').click();
    const first = page.getByRole('region', { name: 'Local comparison 1' });
    await expect(first.getByText('A required workflow dependency is missing.')).toBeVisible();
    await expect(first.getByRole('button', { name: 'Compare Kontext' })).toBeEnabled();
    await expect(first.getByRole('button', { name: 'Use latest workflow' })).toHaveCount(0);

    stack.fake.unavailable.clear();
    stack.fake.gates.set('/object_info/ControlNetApplyAdvanced', gate.promise);
    await first.getByRole('button', { name: 'Start a new comparison' }).click();
    const second = page.getByRole('region', { name: 'Local comparison 2' });
    const control = second.getByRole('group', { name: 'Structure Control', exact: true });
    await control.getByRole('button', { name: 'Cancel job', exact: true }).click();
    gate.resolve();
    await expect(second.getByText('Stopped without a result.')).toBeVisible();
    await expect(second.getByRole('button', { name: 'Compare Kontext' })).toBeEnabled();
    await expect(first.getByRole('button', { name: 'Compare Kontext' })).toBeEnabled();
    expect(stack.fake.methods).toEqual(['ReferenceLatent', 'ReferenceLatent']);
    const path = stack.origin + '/projects/' + stack.scope.projectId;
    const history = JobSnapshot.parse(await (await page.request.get(path + '/jobs')).json());
    const [previous, fresh] = history.comparisons!;
    expect(fresh?.request.prompt).toBe(previous?.request.prompt);
    expect(fresh?.request.actionId).not.toBe(previous?.request.actionId);
    expect(fresh?.members.map(member => member.jobId)).not.toEqual(previous?.members.map(member => member.jobId));
  } finally {
    gate.resolve();
    await page.close();
    await stack.close();
  }
});

test('a reviewed redesign must be refreshed after competing edits and respects artwork locks', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison');
  try {
    await openProject(page, stack);
    await page.getByLabel('Refinement prompt').fill(redesignPrompt);
    await button(page, 'Compare both').click();
    const group = page.getByRole('region', { name: 'Local comparison 1' });
    const compare = group.getByRole('button', { name: 'Compare Structure Control' });
    await expect(compare).toBeEnabled();
    await compare.click();
    await expect(button(page, 'Apply Structure Control')).toBeEnabled();
    const path = stack.origin + '/projects/' + stack.scope.projectId;
    const csrf = SessionToken.parse(await (await page.request.get(stack.origin + '/session')).json()).csrfToken;
    async function otherTabEdit(edit: Edit) {
      const response = await page.request.post(path + '/scene/commands', {
        headers: { origin: stack.origin, 'x-csrf-token': csrf },
        data: { command: { commandId: randomUUID(), expectedRevision: scene(stack).revisionId, target: 'left', edit } },
      });
      expect(response.status()).toBe(201);
    }
    await otherTabEdit({ type: 'MoveElement', position: { x: 45, y: 130 } });
    await expect(button(page, 'Apply Structure Control')).toBeDisabled();
    await button(page, 'Compare latest placement').click();
    await expect(button(page, 'Apply Structure Control')).toBeEnabled();
    await otherTabEdit({ type: 'SetLock', lock: 'artwork' });
    await button(page, 'Compare latest placement').click();
    await button(page, 'Apply Structure Control').click();
    await expect(page.getByText('Replacement not applied. Check locks and compare the latest artwork.')).toBeVisible();
    const left = scene(stack).hierarchy.elements.find(e => e.id === 'left');
    expect(left).toMatchObject({ variantId: 'left-1', lock: 'artwork' });
    expect(scene(stack).layouts.landscape.placements.left?.position).toEqual({ x: 45, y: 130 });
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a failed method and an interrupted method retain the prompt and independent recovery controls', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'comparison');
  try {
    stack.fake.submissionErrors.set('ControlNetApplyAdvanced', 400);
    stack.fake.submissionErrors.set('ReferenceLatent', 503);
    await openProject(page, stack);
    await page.getByLabel('Refinement prompt').fill(redesignPrompt);
    await button(page, 'Compare both').click();
    const group = page.getByRole('region', { name: 'Local comparison 1' });
    await expect(group.getByText('No usable image returned. Check the local worker.')).toBeVisible();
    const retry = group.getByRole('button', { name: 'Retry anyway' });
    await expect(retry).toBeEnabled();
    await expect(group.getByRole('alert')).toContainText(/may still be running|may run twice|previous/i);
    await expect(group.getByText(redesignPrompt, { exact: true })).toBeVisible();
    stack.fake.submissionErrors.delete('ReferenceLatent');
    await retry.click();
    await expect(group.getByRole('button', { name: 'Compare Kontext' })).toBeEnabled();
    await expect(group.getByRole('button', { name: 'Compare Structure Control' })).toHaveCount(0);
    await expect(group.getByRole('button', { name: 'Start a new comparison' })).toBeEnabled();
  } finally {
    await page.close();
    await stack.close();
  }
});
