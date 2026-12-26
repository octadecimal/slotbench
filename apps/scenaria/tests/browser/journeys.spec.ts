import { rm } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { renderBuild } from '../../worker/build.ts';
import { getArtwork } from '../../../../libs/scenaria/artwork/index.ts';
import { BuiltScene, FrozenApproval, type VariantRef } from '../../../../libs/scenaria/contracts/index.ts';
import { snapshot } from '../../../../libs/scenaria/jobs/index.ts';
import { selectLayerWorkflow } from '../../../../libs/scenaria/provider/index.ts';
import { projectJobs } from '../../../../libs/scenaria/queue/index.ts';
import { openScene } from '../../../../libs/scenaria/revisions/index.ts';
import { drawScene, gridCells } from '../../../../libs/scenaria/scene/drawing.ts';
import { symbolImage } from '../../../../libs/scenaria/scene/symbols.ts';
import { journeyPreview } from '../journey-preview.ts';
import { ornamentRedesignPrompt, themes } from '../journey-provider.ts';
import { submitOfflineColor } from './offline-color.ts';

type Stack = Awaited<ReturnType<typeof journeyPreview>>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const saved = (page: Page) => expect(page.getByText('Saved', { exact: true })).toBeVisible();
const getScene = (stack: Stack, projectId: string) => stack.db.read(tx =>
  BuiltScene.parse(openScene(tx, { projectId, ownerId: stack.owner }).scene));

test.use({ viewport: { width: 1680, height: 1000 }, deviceScaleFactor: 1 });

async function signIn(page: Page, stack: Stack) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
}

async function approve(page: Page, prompt: string) {
  await page.getByLabel('Scene prompt').fill(prompt);
  await button(page, 'Generate concept').click();
  await button(page, 'Exact grid').click();
  await expect(page.getByRole('group', { name: 'Exact grid' }).locator('canvas')).toHaveAttribute('width', '1152');
  await button(page, 'Original').click();
  await button(page, 'Edit').click();
  await page.getByRole('button', { name: 'Left subject prop' }).click();
  await page.getByLabel('Element name').fill('Left ornament');
  await page.getByRole('button', { name: 'Runtime reels reels' }).click();
  // Four scene pixels per source texel avoid nearest-neighbor ties in the comparison.
  for (const [label, value] of [['X', '256'], ['Y', '144'], ['Width', '640'], ['Height', '384']] as const) {
    await page.getByRole('spinbutton', { name: label, exact: true }).fill(value);
  }
  await button(page, 'Done').click();
  await button(page, 'Build Scene').first().click();
  await button(page, 'Confirm build').click();
  return new URL(page.url()).pathname.split('/').at(-1)!;
}

async function built(page: Page) {
  await expect(button(page, 'Left ornament')).toBeVisible({ timeout: 35_000 });
  await expect(page.getByText(/Scene ready for editing/)).toBeVisible({ timeout: 35_000 });
  await saved(page);
}

async function edit(page: Page, label: string, value: string) {
  const field = page.getByLabel(label, { exact: true });
  await field.fill(value);
  await field.press('Enter');
}

async function canvasPixels(page: Page) {
  // Read at one device pixel per scene pixel, excluding the DOM transform handle.
  const style = await page.addStyleTag({ content: `
    .scene-box { visibility:hidden }
    .scene-board canvas { position:fixed !important; left:0; top:0;
      z-index:1000; width:auto !important; height:auto !important }
  ` });
  try {
    const captured = await page.locator('.scene-board canvas').screenshot();
    const { data, info } = await sharp(captured).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1152, 672]);
    return data;
  } finally {
    await style.evaluate(node => node.parentNode?.removeChild(node));
  }
}

function maxError(a: Uint8Array, b: Uint8Array) {
  expect(a.length).toBe(b.length);
  let error = 0;
  for (let i = 0; i < a.length; i++) error = Math.max(error, Math.abs(a[i]! - b[i]!));
  return error;
}

function sample(rgba: Uint8Array, x: number, y: number) {
  const start = 4 * (Math.floor(y) * 1152 + Math.floor(x));
  return Array.from(rgba.subarray(start, start + 4));
}

async function comparePixels(page: Page, stack: Stack, scene: BuiltScene) {
  const worker = (await renderBuild(stack.store, scene)).rgba;
  let browser = Buffer.alloc(0);
  await expect.poll(async () => {
    browser = Buffer.from(await canvasPixels(page));
    return maxError(worker, browser);
  }, { timeout: 12_000 }).toBeLessThanOrEqual(3);
  return browser;
}

async function maskAt(stack: Stack, project: string, variant: VariantRef, x: number, y: number) {
  const mask = await stack.store.read(project, variant.maskId!);
  const { region, output } = variant.crop;
  const col = Math.floor((x - region.x) * output.width / region.width);
  const row = Math.floor((y - region.y) * output.height / region.height);
  expect(col).toBeGreaterThanOrEqual(0);
  expect(col).toBeLessThan(mask.width);
  expect(row).toBeGreaterThanOrEqual(0);
  expect(row).toBeLessThan(mask.height);
  const pixels = await sharp(mask.bytes).greyscale().raw().toBuffer();
  return pixels[row * mask.width + col];
}

async function withoutLeft(stack: Stack, scene: BuiltScene) {
  const hidden = structuredClone(scene);
  hidden.layouts.landscape.placements.left!.visible = false;
  return (await renderBuild(stack.store, hidden)).rgba;
}

test('confirmation warns about named prop crops crossing the reel opening and stays enabled', async ({ page, context }) => {
  const stack = await journeyPreview();
  try {
    await signIn(page, stack);
    await page.getByLabel('Scene prompt').fill(themes[0].prompt);
    await button(page, 'Generate concept').click();
    await button(page, 'Edit').click();
    const region = (label: string) => page.getByRole('spinbutton', { name: label, exact: true });
    await button(page, 'Runtime reels reels').click();
    for (const [label, value] of [['X', '256'], ['Y', '144'], ['Width', '640'], ['Height', '384']] as const) {
      await region(label).fill(value);
    }
    await button(page, 'Left subject prop').click();
    await page.getByLabel('Element name').fill('Copper lantern');
    await region('Width').fill('200');
    await region('X').fill('57');
    await button(page, 'Right subject prop').click();
    await page.getByLabel('Element name').fill('Ceramic jar');
    await region('Width').fill('200');
    await region('X').fill('896');

    const build = button(page, 'Build Scene').first();
    const dialog = page.getByRole('dialog');
    const confirm = button(page, 'Confirm build');
    const warning = dialog.getByText(/can stop the build/i);
    await build.click();
    await expect(warning).toContainText('Copper lantern');
    await expect(warning).not.toContainText('Ceramic jar');
    await expect(dialog).toHaveAccessibleDescription(/Copper lantern.*can stop the build/is);
    await expect(confirm).toBeEnabled();
    await button(page, 'Cancel').click();

    await region('X').fill('895');
    await build.click();
    await expect(warning).toContainText('Copper lantern');
    await expect(warning).toContainText('Ceramic jar');
    await expect(confirm).toBeEnabled();
    await button(page, 'Cancel').click();

    await region('X').fill('897');
    await button(page, 'Copper lantern prop').click();
    await region('Height').fill('100');
    await region('Y').fill('528');
    await build.click();
    await expect(warning).toHaveCount(0);
    await expect(confirm).toBeEnabled();
  } finally {
    await context.close();
    await stack.close();
  }
});

test('all four descriptive artwork names survive approval and guide independent generation', async ({ page, context }) => {
  test.setTimeout(65_000);
  const stack = await journeyPreview();
  const names = [
    { id: 'left', role: 'Left subject prop', name: 'Tall copper lantern with amber glass and a dark iron handle' },
    { id: 'right', role: 'Right subject prop', name: 'Low blue ceramic jar with a brass rim and a round base' },
    { id: 'frame', role: 'Reel frame frame', name: 'Dark carved oak frame with four brass-edged rails and leaf ornament' },
    { id: 'plate', role: 'Background background',
      name: 'Empty tidal courtyard with weathered stone paving, a clear foreground, and distant waves in warm sunset light' },
  ];
  try {
    await signIn(page, stack);
    await page.getByLabel('Scene prompt').fill(themes[0].prompt);
    await button(page, 'Generate concept').click();
    await button(page, 'Edit').click();
    for (const { role, name } of names) {
      await button(page, role).click();
      const input = page.getByLabel('Element name');
      await expect(input).toBeEditable();
      await input.fill(name);
    }
    await button(page, 'Done').click();
    for (const { name } of names) {
      await expect(page.getByRole('button', { name: new RegExp('^' + name) })).toBeVisible();
    }
    await button(page, 'Build Scene').first().click();
    await button(page, 'Confirm build').click();
    await expect(page.getByText(/Scene ready for editing/)).toBeVisible({ timeout: 35_000 });
    const project = new URL(page.url()).pathname.split('/').at(-1)!;
    const build = stack.db.read(tx => projectJobs(tx, project)).at(-1)!;
    const { approval } = FrozenApproval.parse(build.payload);
    const scene = getScene(stack, project);
    for (const { id, name } of names) {
      expect(approval.elements.find(element => element.id === id)?.name).toBe(name);
      const variant = scene.variants.find(item => item.assetId === id)!;
      expect(stack.db.read(tx => getArtwork(tx, project, variant.id)).prompt).toContain(name);
    }
    await page.reload();
    for (const { name } of names) await expect(button(page, name)).toBeVisible();
  } finally {
    await context.close();
    await stack.close();
  }
});

test('two independent concepts become editable scenes with isolated, preserved refinements', async ({ page, context }) => {
  test.setTimeout(150_000);
  const stack = await journeyPreview();
  const projects: { id: string; name: string; scene: BuiltScene }[] = [];
  try {
    await signIn(page, stack);
    for (const theme of themes) {
      const id = await approve(page, theme.prompt);
      await built(page);
      const initial = getScene(stack, id);
      const nodes = initial.hierarchy.elements;
      expect(initial.hierarchy.roots.map(key => nodes.find(node => node.id === key)?.kind))
        .toEqual(['prop', 'prop', 'frame', 'reels', 'background']);
      const variants = stack.db.read(tx => initial.variants.map(variant => getArtwork(tx, id, variant.id)));
      expect(variants.map(artwork => artwork.workflow.id))
        .toEqual(['flux-scenery', 'flux-artwork', 'flux-artwork', 'flux-artwork']);
      expect(new Set(variants.slice(1).map(artwork => artwork.workflow.version)).size).toBe(1);
      const frame = initial.variants.find(variant => variant.assetId === 'frame')!;
      const frameMask = await stack.store.read(id, frame.maskId!);
      const alpha = await sharp(frameMask.bytes).greyscale().raw().toBuffer();
      const opening = initial.grid.opening;
      const openingX = opening.x - frame.crop.region.x;
      const openingY = opening.y - frame.crop.region.y;
      for (let row = openingY; row < openingY + opening.height; row++) {
        const start = row * frameMask.width + openingX;
        expect(alpha.subarray(start, start + opening.width).every(value => value === 0)).toBe(true);
      }
      await button(page, 'Background').click();
      await button(page, 'Solo').click();
      await expect.poll(async () => sample(await canvasPixels(page), 105, 410)).toEqual([...theme.plate, 255]);
      const plate = await canvasPixels(page);
      expect(plate.equals(Buffer.alloc(plate.length, Buffer.from([...theme.plate, 255])))).toBe(true);
      await button(page, 'Solo').click();
      const full = await comparePixels(page, stack, initial);
      const cells = gridCells(initial.grid);
      const reels = drawScene(initial).sprites.filter(sprite => sprite.kind === 'reels');
      expect(cells).toHaveLength(15);
      expect(reels).toHaveLength(15);
      for (const [i, cell] of cells.entries()) {
        expect(reels[i]!.transform).toMatchObject({ tx: cell.x, ty: cell.y });
        const symbol = symbolImage(cell.symbol);
        const opaque = symbol.rgba.findIndex((value, offset) => offset % 4 === 3 && value === 255);
        expect(opaque).toBeGreaterThan(0);
        const texel = (opaque - 3) / 4;
        const x = cell.x + (texel % symbol.width + .5) * cell.width / symbol.width;
        const y = cell.y + (Math.floor(texel / symbol.width) + .5) * cell.height / symbol.height;
        expect(sample(full, x, y)).toEqual(Array.from(symbol.rgba.subarray(opaque - 3, opaque + 1)));
      }

      await button(page, 'Right subject').click();
      await button(page, 'Hide').click();
      await saved(page);
      await button(page, 'Left ornament').click();
      const variant = page.getByLabel('Artwork variant');
      const original = await variant.inputValue();
      await edit(page, 'X', '260');
      await edit(page, 'Scale X', '2');
      await saved(page);
      const moved = getScene(stack, id);
      expect(moved.layouts.landscape.placements.left).toMatchObject({ position: { x: 260 }, scaleX: 2 });
      const movedPixels = await comparePixels(page, stack, moved);
      expect(sample(movedPixels, 105, 410)).toEqual(sample(plate, 105, 410));
      expect(sample(movedPixels, 1020, 410)).toEqual(sample(plate, 1020, 410));
      expect(sample(full, 105, 410)).not.toEqual(sample(plate, 105, 410));
      expect(sample(full, 1020, 410)).not.toEqual(sample(plate, 1020, 410));
      const left = nodes.find(node => node.kind === 'prop' && node.id === 'left');
      expect(left?.kind).toBe('prop');
      const children = left && 'children' in left ? left.children : [];
      const effects = (scene: BuiltScene) => drawScene(scene).sprites.filter(s =>
        children.includes(s.elementId) && (s.kind === 'shadow' || s.kind === 'glow'));
      expect(effects(moved).map(s => s.kind).sort()).toEqual(['glow', 'shadow']);
      for (const [i, effect] of effects(moved).entries()) {
        expect(effect.imageId).toBe(effects(initial)[i]!.imageId);
        expect(effect.transform.tx).not.toBe(effects(initial)[i]!.transform.tx);
        expect(effect.transform.a).toBeCloseTo(effects(initial)[i]!.transform.a * 2);
      }

      await button(page, 'Refine cutout').click();
      const marks = page.getByRole('img', { name: 'Mark source' });
      await marks.waitFor();
      const strokes = [{ tool: 'Keep', x: 62, y: 420, before: 0, after: 255 },
        { tool: 'Remove', x: 120, y: 445, before: 255, after: 0 }] as const;
      // SVG supplies the current source-to-screen transform, including crop,
      // displacement and zoom. Use real pointer clicks in the original source.
      for (const { tool, x, y } of strokes) {
        await button(page, tool).click();
        const screen = await marks.locator('g').evaluate((group, point) => {
          const matrix = (group as unknown as SVGGElement).getScreenCTM()!;
          const screen = new DOMPoint(point.x, point.y).matrixTransform(matrix);
          return { x: screen.x, y: screen.y };
        }, { x: x + .5, y: y + .5 });
        await page.mouse.click(screen.x, screen.y);
      }
      await button(page, 'Refine marked area').click();
      await button(page, 'Compare candidate 1').click();
      await button(page, 'Isolated').click();
      await expect(button(page, 'Isolated')).toHaveAttribute('aria-pressed', 'true');
      await button(page, 'In scene').click();
      await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
      await button(page, 'Apply candidate').click();
      await expect(variant).not.toHaveValue(original);
      await saved(page);
      const corrected = await variant.inputValue();
      const beforeVariant = getScene(stack, id);
      const beforePixels = await comparePixels(page, stack, beforeVariant);
      const initialProp = beforeVariant.variants.find(v => v.id === original)!;
      const correctedProp = beforeVariant.variants.find(v => v.id === corrected)!;
      for (const { x, y, before, after } of strokes) {
        expect(await maskAt(stack, id, initialProp, x, y)).toBe(before);
        expect(await maskAt(stack, id, correctedProp, x, y)).toBe(after);
      }

      const refinementPrompt = page.getByLabel('Refinement prompt');
      await expect(refinementPrompt).toHaveAttribute('placeholder', 'Describe how the finished prop should look…');
      await refinementPrompt.fill(ornamentRedesignPrompt);
      await button(page, 'Generate variant').click();
      await button(page, 'Compare candidate 2').click();
      await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
      await button(page, 'Apply candidate').click();
      await expect(variant).not.toHaveValue(corrected);
      await saved(page);
      const afterVariant = getScene(stack, id);
      const replacement = await variant.inputValue();
      expect(replacement).not.toBe(original);
      expect(afterVariant.layouts.landscape.placements.left).toEqual(beforeVariant.layouts.landscape.placements.left);
      const afterPixels = await comparePixels(page, stack, afterVariant);
      const [oldBase, newBase, { rgba: previous }, { rgba: next }] = await Promise.all([
        withoutLeft(stack, beforeVariant), withoutLeft(stack, afterVariant),
        renderBuild(stack.store, beforeVariant), renderBuild(stack.store, afterVariant),
      ]);
      expect(newBase).toEqual(oldBase);
      let differences = 0, cobalt = 0, changesOutsideGroup = 0;
      let cobaltLeft = Infinity, cobaltRight = -Infinity, cobaltBottom = -Infinity;
      const { size, placements, safeArea } = afterVariant.layouts.landscape;
      for (let i = 0; i < next.length; i += 4) {
        const a = beforePixels.subarray(i, i + 4), b = afterPixels.subarray(i, i + 4);
        if (a.equals(b)) continue;
        differences++;
        if (b[0] === 43 && b[1] === 145 && b[2] === 247) cobalt++;
        // Include visibly blue edge pixels blended with the background.
        if (b[2]! - b[0]! >= 80 && b[2]! - b[1]! >= 40) {
          const x = i / 4 % size.width, y = Math.floor(i / 4 / size.width);
          cobaltLeft = Math.min(cobaltLeft, x);
          cobaltRight = Math.max(cobaltRight, x + 1);
          cobaltBottom = Math.max(cobaltBottom, y + 1);
        }
        const oldCovered = oldBase.subarray(i, i + 4).some((value, c) => value !== previous[i + c]);
        const newCovered = newBase.subarray(i, i + 4).some((value, c) => value !== next[i + c]);
        if (!oldCovered && !newCovered) changesOutsideGroup++;
      }
      expect(differences).toBeGreaterThan(1000);
      expect(cobalt).toBeGreaterThan(1000);
      // The rectangular test subject should sit centered on its placement.
      // Allow the partially covered resampling fringe around its solid color.
      const { x, y } = placements.left!.position;
      expect(Math.abs((cobaltLeft + cobaltRight) / 2 - (safeArea.x + x))).toBeLessThanOrEqual(3);
      expect(Math.abs(cobaltBottom - (safeArea.y + y))).toBeLessThanOrEqual(3);
      expect(changesOutsideGroup).toBe(0);
      await variant.selectOption(original);
      await saved(page);
      expect((await comparePixels(page, stack, getScene(stack, id))).equals(movedPixels)).toBe(true);
      await variant.selectOption(replacement);
      await saved(page);
      const persisted = getScene(stack, id);
      const jobLog = stack.db.read(tx => snapshot(tx, id));
      expect(jobLog.chat.entries.map(e => e.message.kind)).toEqual(expect.arrayContaining(['prompt', 'issue', 'summary']));
      expect(stack.db.read(tx => getArtwork(tx, id, replacement)).workflow).toEqual(selectLayerWorkflow('regenerate'));
      const name = await page.locator('.app-location').textContent();
      expect(name).toBeTruthy();
      projects.push({ id, name: name!, scene: persisted });
      await page.getByRole('link', { name: 'Scenaria Home' }).click();
    }

    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(stack.origin);
    for (const project of projects) {
      await reopened.getByRole('button', { name: new RegExp(project.name) }).click();
      await built(reopened);
      expect(getScene(stack, project.id)).toEqual(project.scene);
      await comparePixels(reopened, stack, project.scene);
      await expect(reopened.getByRole('region', { name: 'Chat' })).toContainText(ornamentRedesignPrompt);
      await reopened.getByRole('button', { name: /^Inspect / }).first().waitFor();
      await button(reopened, 'Right subject').click();
      await expect(button(reopened, 'Show')).toBeVisible();
      await button(reopened, 'Show').click();
      await saved(reopened);
      project.scene = getScene(stack, project.id);
      expect(project.scene.layouts.landscape.placements.right!.visible).toBe(true);
      for (const other of projects.filter(p => p.id !== project.id)) {
        expect(getScene(stack, other.id)).toEqual(other.scene);
      }
      await reopened.getByRole('link', { name: 'Scenaria Home' }).click();
    }
    expect(new Set(projects.flatMap(p => p.scene.variants.map(v => v.id))).size)
      .toBe(projects.reduce((total, p) => total + p.scene.variants.length, 0));
  } finally {
    await context.close();
    await stack.close();
  }
});

test('provider outage, API restart during work, and browser disconnection preserve independent recovery paths',
  async ({ page, context }) => {
    test.setTimeout(90_000);
    const stack = await journeyPreview();
    const provider = stack.fixture!;
    const redesigns = () => provider.calls.filter(call => call.workflow.startsWith('flux-variant/'));
    const writes: string[] = [];
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    page.on('request', req => {
      if (req.method() === 'POST') writes.push(new URL(req.url()).pathname);
    });
    const release = provider.holdNextPlate();
    try {
      await signIn(page, stack);
      const id = await approve(page, themes[0].prompt);
      const state = () => stack.db.read(tx => projectJobs(tx, id));
      const buildPath = '/projects/' + id + '/concepts/confirm';
      await expect.poll(() => provider.calls.filter(op => op.operation === 'inpaint')).toHaveLength(1);
      const build = state().find(job => job.state === 'running');
      expect(build).toBeDefined();
      const beforeRestart = navigations;
      await stack.stopApi();
      release();
      await expect.poll(() => state().find(job => job.id === build!.id)?.state, { timeout: 35_000 }).toBe('completed');
      await stack.startApi();
      await built(page);
      expect(navigations).toBe(beforeRestart);
      expect(state().map(job => job.attempt)).toEqual([1, 1]);
      expect(writes.filter(path => path === buildPath)).toHaveLength(1);
      expect(provider.calls.filter(op => op.operation === 'inpaint')).toHaveLength(1);

      provider.setOnline(false);
      await page.getByRole('link', { name: 'Scenaria Home' }).click();
      await page.getByRole('button', { name: /Copper lanterns/ }).click();
      await built(page);
      await button(page, 'Left ornament').click();
      const initial = getScene(stack, id);
      const left = initial.variants.find(item => item.assetId === 'left')!;
      // Keep the unscaled artwork on whole scene pixels for CPU/Pixi parity.
      const colorX = 240 + left.pivot.x % 1;
      await edit(page, 'X', String(colorX));
      await saved(page);
      const beforeColor = getScene(stack, id);
      expect(beforeColor.layouts.landscape.placements.left!.position.x).toBe(colorX);
      const variant = page.getByLabel('Artwork variant');
      const originalId = await variant.inputValue();
      const original = beforeColor.variants.find(v => v.id === originalId)!;

      // A whole-prop color instruction finishes while the image provider is
      // offline. The explicit redesign below must still wait for that provider.
      const colorPrompt = 'Make this cobalt blue';
      await submitOfflineColor(page, colorPrompt);
      await button(page, 'Compare candidate 1').click();
      await expect(page.getByRole('separator', { name: 'Compare scenes' })).toBeVisible();
      await button(page, 'Apply candidate').click();
      await expect(variant).not.toHaveValue(originalId);
      await saved(page);
      const recoloredId = await variant.inputValue();
      const afterColor = getScene(stack, id);
      const artwork = stack.db.read(tx => getArtwork(tx, id, recoloredId));
      expect(artwork).toMatchObject({
        workflow: { id: 'guided-color', version: 'v1' }, provider: 'local', prompt: colorPrompt,
        variant: { maskId: original.maskId, effects: original.effects, pivot: original.pivot, crop: original.crop },
      });
      expect(afterColor.layouts.landscape.placements.left).toEqual(beforeColor.layouts.landscape.placements.left);
      const [beforeScenery, afterScenery] = await Promise.all([
        withoutLeft(stack, beforeColor), withoutLeft(stack, afterColor),
      ]);
      expect(maxError(beforeScenery, afterScenery)).toBe(0);
      expect(sample(await comparePixels(page, stack, afterColor), colorX, 410)).toEqual([0, 71, 171, 255]);
      expect(redesigns()).toHaveLength(0);

      await page.getByLabel('Refinement prompt').fill(ornamentRedesignPrompt);
      await button(page, 'Generate variant').click();
      await expect.poll(() => state().at(-1)?.state).toBe('waiting');
      expect(redesigns()).toHaveLength(0);
      const waiting = state().at(-1)!;
      const beforeOffline = navigations;
      await context.setOffline(true);
      await edit(page, 'X', '248');
      await expect(page.getByText('Offline · unsaved')).toBeVisible();
      expect(getScene(stack, id).layouts.landscape.placements.left!.position.x).toBe(colorX);
      provider.setOnline(true);
      await expect.poll(() => state().at(-1)?.state, { timeout: 35_000 }).toBe('completed');
      await expect(button(page, 'Compare candidate 2')).toHaveCount(0);
      await context.setOffline(false);
      await expect(button(page, 'Compare candidate 2')).toBeVisible({ timeout: 20_000 });
      await saved(page);
      expect(navigations).toBe(beforeOffline);
      expect(getScene(stack, id).layouts.landscape.placements.left!.position.x).toBe(248);
      expect(state().at(-1)).toMatchObject({ id: waiting.id, state: 'completed', attempt: 1 });
      expect(redesigns()).toHaveLength(1);

      const attempts: { request: string; status: number }[] = [];
      let firstRevision: string | undefined;
      // The first save reaches SQLite but its response cannot reach the tab.
      await page.route('**/scene/commands', async route => {
        const response = await route.fetch();
        attempts.push({ request: route.request().postData()!, status: response.status() });
        if (attempts.length === 1) {
          if (response.ok()) firstRevision = getScene(stack, id).revisionId;
          return route.abort();
        }
        await route.fulfill({ response });
      });
      await edit(page, 'X', '252');
      // A revision event or the reconnect timer can retry before a manual
      // Retry button stays visible. Observe the replay itself.
      await expect.poll(() => attempts.length, { timeout: 15_000 }).toBe(2);
      expect(getScene(stack, id).layouts.landscape.placements.left!.position.x).toBe(252);
      await saved(page);
      expect(attempts).toEqual([attempts[0], attempts[0]]);
      expect(firstRevision).toBeTruthy();
      expect(getScene(stack, id).revisionId).toBe(firstRevision);
      await page.reload();
      await built(page);
      await button(page, 'Left ornament').click();
      await expect(page.getByLabel('X', { exact: true })).toHaveValue('252');
    } finally {
      release();
      await context.close();
      await stack.close();
    }
  });

test('only the Desktop preview turns on the material redesign route', async ({ page }) => {
  // Nothing listens on the discard port, so no provider work can start.
  for (const [comfyOrigin, routed] of [['http://127.0.0.1:9', true], [undefined, undefined]] as const) {
    const stack = await journeyPreview(0, comfyOrigin);
    try {
      const session = page.waitForResponse(response =>
        new URL(response.url()).pathname === '/session' && response.request().method() === 'POST');
      await signIn(page, stack);
      expect((await (await session).json()).localMaterialRouting).toBe(routed);
    } finally {
      await stack.close();
      // A Desktop preview keeps its evidence. This one has none.
      await rm(stack.path, { recursive: true, force: true });
    }
  }
});
