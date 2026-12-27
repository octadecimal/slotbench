// Today's Build Scene, from an approved concept to the first editable scene.
// docs/journey-verification.md names the behaviors these journeys prove.
import { expect, test, type Page } from '@playwright/test';
import sharp from 'sharp';
import { JobSnapshot, type ImageOperations } from '../../../../libs/scenaria/contracts/index.ts';
import { journeyPreview } from '../journey-preview.ts';
import { themes } from '../journey-provider.ts';
import { redesignPreview } from '../redesign-preview.ts';

type Stack = Awaited<ReturnType<typeof journeyPreview>>;
const shapePrompt = 'Make the base much wider with two steps';
type Change = (result: Awaited<ReturnType<ImageOperations['run']>>) => void | Promise<void>;
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const region = (page: Page, name: string) => page.getByRole('spinbutton', { name, exact: true });

test.use({ viewport: { width: 1680, height: 1000 } });

async function concept(page: Page, stack: Stack) {
  await page.goto(stack.origin);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await page.getByLabel('Scene prompt').fill(themes[0].prompt);
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
}

async function confirmBuild(page: Page) {
  await button(page, 'Build Scene').first().click();
  await button(page, 'Confirm build').click();
}

// Changes what the synthetic provider returns for the frame.
function changeFrame(stack: Stack, change: Change) {
  const provider = stack.fixture!.provider;
  const run = provider.run;
  provider.run = async (input, signal, report) => {
    const result = await run(input, signal, report);
    const { operation } = input;
    if (operation.kind === 'regenerate' && operation.region.width > operation.dimensions.width / 2) await change(result);
    return result;
  };
  return () => { provider.run = run; };
}

test('concept review proposes fixed layers and offers these corrections before a build', async ({ page }) => {
  const stack = await journeyPreview();
  try {
    await concept(page, stack);
    const inspector = page.getByRole('region', { name: 'Inspector' });
    await expect(page.getByText('Check the proposed opening and subject positions before building.')).toBeVisible();
    await expect(page.getByText(
      'Review the opening and subjects, or describe a variation. Only Build Scene opens confirmation.')).toBeVisible();
    await expect(inspector).toContainText('Your prompt sets the theme. Descriptive names guide the background, '
      + 'frame and props. The regions and reel opening set the layout.');
    await expect(inspector).toContainText('5 elements');
    await expect(inspector).toContainText('5 × 3 reels · Revision 1');
    await expect(inspector.locator('.layer-list > li')).toHaveText([
      'Left subjectprop', 'Right subjectprop', 'Reel frameframe', 'Runtime reelsreels', 'Backgroundbackground',
    ]);
    await expect(button(page, 'Spin')).toHaveCount(0);
    await expect(button(page, 'Compare')).toHaveCount(0);

    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('heading')).toHaveText('Build scene from Concept 1?');
    await expect(dialog.locator('p')).toHaveText([
      '1152 × 672 px · 5 × 3 reels',
      '5 elements · Revision 1',
      'New builds generate the background first, then generate the frame and props as separate layers. '
        + 'The concept sets the visual direction. Final layers may differ.',
      'This build paints each layer again from words. Splitting the concept itself works only in the local app for now, '
        + 'because the hosted app isn’t licensed for one of its image models yet.',
    ]);
    await button(page, 'Cancel').click();

    const fit = button(page, 'Fit concept');
    await button(page, 'Zoom in').click();
    await expect(fit).toHaveText('150%');
    await fit.click();
    await expect(fit).toHaveText('100%');
    await button(page, 'Zoom out').click();
    await expect(fit).toHaveText('50%');
    await expect(button(page, 'Zoom out')).toBeDisabled();
    await fit.click();

    await button(page, 'Edit').click();
    await expect(page.getByText('Drag a region or its corner. Arrow keys adjust one source pixel.')).toBeVisible();
    // Regions are proposed at fixed shares of the 1152 × 672 px picture.
    for (const [role, example, values] of [
      ['Left subject prop', 'prop with a name like “Red enamel kettle”', ['0', '268', '231', '404']],
      ['Right subject prop', 'prop with a name like “Red enamel kettle”', ['921', '268', '231', '404']],
      ['Reel frame frame', 'frame with a name like “Carved oak frame”', ['161', '67', '830', '538']],
      ['Runtime reels reels', '', ['241', '134', '670', '404']],
      ['Background background', 'background with a name like “Harbor at dusk”', ['0', '0', '1152', '672']],
    ] as const) {
      await button(page, role).click();
      const name = page.getByLabel('Element name');
      await expect(name).toHaveAccessibleDescription(example ? 'Keep the default or guide the ' + example + '.' : '');
      for (const [i, label] of ['X', 'Y', 'Width', 'Height'].entries()) {
        await expect(region(page, label)).toHaveValue(values[i]!);
      }
    }
    // The proposed set is fixed: artists move, resize, rename, reorder and group it.
    await expect(inspector.getByRole('button', { name: /add|delete|remove/i })).toHaveCount(0);

    const rows = inspector.locator('.layer-list > li');
    await button(page, 'Right subject prop').click();
    await button(page, 'Move up').click();
    await expect(rows.first()).toHaveText('Right subjectprop');
    await button(page, 'Move down').click();
    await expect(rows.first()).toHaveText('Left subjectprop');

    await page.getByLabel('Group Left subject').check();
    await page.getByLabel('Group Reel frame').check();
    await expect(button(page, 'Group selected')).toBeDisabled();
    await expect(page.getByText('Choose adjacent elements at the same level to preserve layer order.')).toBeVisible();
    await page.getByLabel('Group Reel frame').uncheck();
    await page.getByLabel('Group Right subject').check();
    await button(page, 'Group selected').click();
    await expect(inspector).toContainText('6 elements');
    await expect(button(page, 'Group 1 group')).toBeVisible();
    await button(page, 'Ungroup').click();
    await expect(inspector).toContainText('5 elements');
    await button(page, 'Done').click();

    await button(page, 'Explore variations').click();
    await expect(button(page, 'Concept 2')).toBeVisible({ timeout: 20_000 });
    await expect(button(page, 'Compare')).toBeVisible();
  } finally {
    await page.close();
    await stack.close();
  }
});

test('a build shows saved layers, then a scene with these layers, flags and repairs', async ({ page }) => {
  test.setTimeout(120_000);
  const stack = await journeyPreview();
  const held = Promise.withResolvers<void>();
  // Hold the frame so the first preview stays on screen, then leave a gap in its top rail.
  changeFrame(stack, async result => {
    await held.promise;
    const { width } = result.dimensions;
    for (let y = 0; y < 90; y++) {
      for (let x = 200; x < 500; x++) {
        const pixel = y * width + x;
        result.layer!.variant!.alpha[pixel] = result.rgba[pixel * 4 + 3] = 0;
      }
    }
  });
  try {
    await concept(page, stack);
    await confirmBuild(page);
    await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
    await expect(page.getByText('Scene approved')).toBeVisible();
    await expect(page.getByText('Build approved')).toBeVisible();
    await expect(button(page, 'Cancel job')).toBeVisible();
    await expect(button(page, 'Pause')).toBeVisible();
    await expect(button(page, 'Approved concept')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.panel-copy > p')).toHaveText([
      'Left subject', 'Right subject', 'Reel frame', 'Runtime reels', 'Background',
    ]);
    await button(page, 'Preview asset 1').click();
    await expect(page.getByRole('img', { name: 'Asset preview' })).toBeVisible();
    held.resolve();

    const chat = page.getByRole('region', { name: 'Chat' });
    const summary = 'Scene ready for editing. Inspect the new background. Compare the assembly with the approved '
      + 'concept. Inspect flagged areas on Right subject, Reel frame before refining or retrying.';
    const rail = 'The top frame rail may have a gap along the approved opening. Inspect this edge or retry the frame.';
    const clipped = 'The crop may clip the glow or shadow.';
    await expect(chat).toContainText(summary, { timeout: 40_000 });
    for (const text of [themes[0].prompt, 'Build approved', 'Reel frame · ' + rail, 'Right subject · ' + clipped]) {
      await expect(chat).toContainText(text);
    }
    await expect(button(page, 'Compare Reel frame · ' + rail)).toBeVisible();
    await expect(button(page, 'Inspect Reel frame')).toHaveAttribute('title', rail);
    await expect(button(page, 'Inspect Right subject')).toHaveAttribute('title', clipped);
    // The app builds a scene once. Nothing offers to plan or build it again.
    await expect(button(page, 'Edit plan')).toHaveCount(0);
    await expect(button(page, 'Build Scene')).toHaveCount(0);
    await expect(button(page, 'Spin')).toBeEnabled();

    const layers = page.locator('.workbench-layers');
    const rows = layers.locator('.scene-layer > button:first-child');
    expect(await rows.evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual([
      'Left subject', 'Artwork', 'Glow', 'Shadow', 'Right subject', 'Artwork', 'Glow', 'Shadow',
      'Reel frame', 'Runtime reels', 'Background',
    ]);
    const inspector = page.getByRole('region', { name: 'Inspector' });
    const select = (name: string, nth = 0) => layers.getByRole('button', { name, exact: true }).nth(nth).click();
    const methods = () => page.getByLabel('Retry method').locator('option').allTextContents();
    const none = async (...names: string[]) => {
      for (const name of names) await expect(button(page, name)).toHaveCount(0);
    };
    const offers = async (variant: boolean, effect: boolean) => {
      for (const name of ['Hide', 'Raise', 'Lower']) await expect(button(page, name)).toBeVisible();
      await expect(page.getByLabel('Protection').locator('option')).toHaveText([
        'Unlocked', 'Lock layout', 'Lock artwork', 'Lock all',
      ]);
      for (const name of ['X', 'Y', 'Scale X', 'Scale Y']) await expect(region(page, name)).toBeVisible();
      await expect(page.getByLabel('Artwork variant')).toHaveCount(variant ? 1 : 0);
      await expect(button(page, 'Reset pivot')).toHaveCount(variant ? 1 : 0);
      await expect(inspector.getByLabel('Color')).toHaveCount(effect ? 1 : 0);
      await expect(inspector.getByLabel('Opacity')).toHaveCount(effect ? 1 : 0);
    };

    // An unflagged background has no repair, although Chat asks the artist to inspect it.
    await select('Background');
    await offers(true, false);
    await expect(chat.locator('..')).toContainText('Select a prop to refine it.');
    await none('Retry element', 'Refine cutout', 'Generate variant');

    await select('Runtime reels');
    await offers(false, false);
    await none('Retry element', 'Refine cutout', 'Generate variant');

    await select('Reel frame');
    await offers(true, false);
    await expect(inspector).toContainText(rail);
    expect(await methods()).toEqual(['Saved method', 'Extract again', 'Regenerate frame']);
    await none('Refine cutout', 'Generate variant');

    await select('Left subject');
    await offers(true, false);
    await none('Retry element');
    await expect(button(page, 'Generate variant')).toBeVisible();
    await expect(page.getByLabel('Refinement prompt'))
      .toHaveAttribute('placeholder', 'Describe how the finished prop should look…');
    // This journey runs as the hosted app does, where a shape request can't be drawn.
    await page.getByLabel('Refinement prompt').fill(shapePrompt);
    await expect(page.locator('.conversation-route')).toHaveText('Will run: Standard variant'
      + 'A shape change needs Structure Control, which isn’t available in the hosted app. The outline may stay the same.');
    await expect(button(page, 'Generate variant')).toBeEnabled();
    await none('Draw the change');
    await page.getByLabel('Refinement prompt').fill('');
    await button(page, 'Refine cutout').click();
    for (const name of ['Keep', 'Remove', 'Undo mark', 'Refine marked area', 'Done reviewing']) {
      await expect(button(page, name)).toBeVisible();
    }
    await expect(inspector).toContainText('Radius · 4 source px');
    await button(page, 'Done reviewing').click();

    for (const [name, effect] of [['Artwork', false], ['Glow', true], ['Shadow', true]] as const) {
      await select(name);
      await offers(false, effect);
      await none('Retry element', 'Refine cutout', 'Generate variant');
    }

    await select('Right subject');
    await expect(inspector).toContainText(clipped);
    expect(await methods()).toEqual(['Saved method', 'Extract again', 'Regenerate']);
    const original = await page.getByLabel('Artwork variant').inputValue();
    await page.getByLabel('Retry method').selectOption({ label: 'Extract again' });
    await button(page, 'Retry element').click();
    await expect(chat).toContainText('Element retry requested');
    await button(page, 'Compare candidate 1').click();
    await expect(page.getByLabel('Artwork variant')).toHaveCount(0);
    await button(page, 'Apply candidate').click();
    await expect(page.getByLabel('Artwork variant')).not.toHaveValue(original);
    await expect(page.getByText('Saved', { exact: true })).toBeVisible();
    await expect(chat).toContainText('Candidate selected');
    // Flags stay after a repair. The new result brings its own.
    await expect(button(page, 'Inspect Right subject'))
      .toHaveAttribute('title', 'Tight crop. Inspect the shadow and glow at the edges.');
    await expect(inspector).toContainText(clipped);
    await expect(button(page, 'Retry element')).toHaveCount(2);

    // The synthetic provider returns no usable frame here. Only the job status says so.
    // The page updates the job's status and Chat separately, so the server's
    // final snapshot says which messages to wait for before comparing them.
    const projectId = new URL(page.url()).pathname.split('/').at(-1)!;
    const entries = async (state: string) => {
      const response = await page.request.get(`${stack.origin}/projects/${projectId}/jobs`);
      const { jobs, chat: saved } = JobSnapshot.parse(await response.json());
      expect(jobs.at(-1)!.state).toBe(state);
      expect(saved.before).toBeNull();
      const shown = chat.locator('.conversation-entry');
      await expect.poll(() => shown.evaluateAll(nodes => nodes.map(node => node.getAttribute('data-chat-anchor'))))
        .toEqual(saved.entries.map(({ sequence }) => 'entry:' + sequence));
      return shown.allTextContents();
    };
    const before = await entries('completed');
    const calls = stack.fixture!.calls.length;
    await select('Reel frame');
    await page.getByLabel('Retry method').selectOption({ label: 'Regenerate frame' });
    await button(page, 'Retry element').click();
    await expect(page.getByRole('status').filter({ hasText: /^Failed$/ })).toBeVisible({ timeout: 20_000 });
    await expect(button(page, 'Compare candidate 1')).toHaveCount(0);
    // It paints the frame from words again, as the build did, and tries three times.
    expect(stack.fixture!.calls.slice(calls).map(call => call.workflow)).toEqual(Array(3).fill('flux-artwork/v2'));
    await expect(page.locator('.live-issue').filter({ hasText: 'flux-artwork' })).toHaveCount(0);
    expect(await entries('failed')).toEqual([...before, expect.stringContaining('Element retry requested')]);
    await expect(button(page, 'Retry element')).toBeEnabled();

    // A returned frame that covers part of the opening fails the worker's checks at once.
    const run = stack.fixture!.provider.run;
    stack.fixture!.provider.run = async (input, signal) => {
      const result = await run(input, signal);
      const { variant } = result.layer!;
      const pixel = Math.floor(result.dimensions.height / 2) * result.dimensions.width + result.dimensions.width / 2;
      variant!.alpha[pixel] = result.rgba[pixel * 4 + 3] = 255;
      return result;
    };
    await page.getByLabel('Retry method').selectOption({ label: 'Extract again' });
    await button(page, 'Retry element').click();
    const stopped = page.locator('.live-issue').filter({ hasText: 'biref-cut v4' });
    await expect(stopped).toHaveText('Reel frame · biref-cut v4The result failed the artwork or opening checks.', { timeout: 20_000 });
    await expect(page.getByRole('status').filter({ hasText: /^Blocked$/ })).toBeVisible();
    await expect(button(page, 'Compare candidate 1')).toHaveCount(0);
    const retried = [...before, ...Array.from({ length: 2 }, () => expect.stringContaining('Element retry requested'))];
    expect(await entries('blocked')).toEqual(retried);
    await expect(button(page, 'Retry element')).toBeEnabled();

    await page.reload();
    await expect(chat).toContainText(summary);
    await expect(rows).toHaveCount(11);
    await expect(button(page, 'Inspect Reel frame')).toBeVisible();
    expect(await entries('blocked')).toEqual(retried);
  } finally {
    held.resolve();
    await page.close();
    await stack.close();
  }
});

test('three rejected frames stop the build, and Edit plan starts another', async ({ page }) => {
  test.setTimeout(120_000);
  const stack = await journeyPreview();
  // A frame with no clear pixel has no opening to measure.
  const restore = changeFrame(stack, result => {
    result.layer!.variant!.alpha.fill(255);
    for (let i = 3; i < result.rgba.length; i += 4) result.rgba[i] = 255;
  });
  try {
    await concept(page, stack);
    await confirmBuild(page);
    await expect(page.getByRole('heading', { name: 'Build blocked' })).toBeVisible({ timeout: 40_000 });
    await expect(page.getByText('Stopped at Frame · Reel frame')).toBeVisible();
    await expect(page.getByText('Use Edit plan to review the plan, then confirm a new build.')).toBeVisible();
    await expect(page.getByRole('region', { name: 'Chat' })).toContainText(
      'Build stopped. Inspect the region and opening, then confirm a corrected plan. Completed previews are saved.');
    await expect(button(page, 'Preview asset 1')).toBeVisible();
    await expect(button(page, 'Preview asset 2')).toHaveCount(0);
    // One background, then the frame and its two retries.
    expect(stack.fixture!.calls.filter(call => call.operation !== 'concept')).toHaveLength(4);

    restore();
    await button(page, 'Edit plan').click();
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
    await confirmBuild(page);
    await expect(page.getByRole('region', { name: 'Chat' }))
      .toContainText('Scene ready for editing.', { timeout: 40_000 });
    // Without a flag, the frame offers no repair.
    await expect(button(page, 'Inspect Reel frame')).toHaveCount(0);
    await button(page, 'Reel frame').click();
    await expect(page.getByLabel('Artwork variant')).toBeVisible();
    for (const name of ['Retry element', 'Refine cutout', 'Generate variant']) {
      await expect(button(page, name)).toHaveCount(0);
    }
  } finally {
    await page.close();
    await stack.close();
  }
});

test('an artist can pause, resume, cancel, retry or dismiss a build, and Chat records each request', async ({ page }) => {
  test.setTimeout(120_000);
  const stack = await journeyPreview();
  const { provider } = stack.fixture!;
  const run = provider.run;
  const chat = page.getByRole('region', { name: 'Chat' });
  const heading = (name: string) => expect(page.getByRole('heading', { name, exact: true })).toBeVisible({ timeout: 20_000 });
  let gate = Promise.withResolvers<void>();
  const attempts: Pick<Parameters<ImageOperations['run']>[0], 'workflow' | 'operation'>[] = [];
  const lost: ImageOperations['run'] = async ({ workflow, operation }) => {
    attempts.push({ workflow, operation });
    if (attempts.length > 1) await gate.promise;
    throw new Error('Connection lost');
  };
  try {
    await concept(page, stack);
    // The connection drops while a layer is being painted.
    provider.run = lost;
    await confirmBuild(page);
    const warning = page.getByRole('alert')
      .filter({ hasText: 'Previous work may still be running. Retrying can run the operation again.' });
    await heading('Build interrupted');
    await expect(warning).toBeVisible();
    await expect(chat.locator('p')).toHaveText([themes[0].prompt, 'Build approved']);
    expect(attempts).toHaveLength(1);
    await button(page, 'Retry anyway').click();
    await expect(chat).toContainText('Retry requested');
    // The same layer goes to the provider again, and the connection drops again.
    await expect.poll(() => attempts.length, { timeout: 20_000 }).toBe(2);
    expect(attempts[1]).toEqual(attempts[0]);
    await heading('Building scene');
    gate.resolve();
    await heading('Build interrupted');
    const divider = page.getByRole('separator', { name: 'Resize left panel' });
    await divider.focus();
    await page.keyboard.press('Home');
    await expect(divider).toHaveAttribute('aria-valuenow', '220');
    const dismiss = button(page, 'Dismiss');
    expect(await dismiss.evaluate(node => node.scrollWidth <= node.clientWidth + 2)).toBe(true);
    const chatRect = (await chat.boundingBox())!;
    const dismissRect = (await dismiss.boundingBox())!;
    expect(dismissRect.x + dismissRect.width).toBeLessThanOrEqual(chatRect.x + chatRect.width + 1);
    await dismiss.click();
    await expect(chat).toContainText('Interruption dismissed');
    await heading('Build cancelled');
    await expect(warning).toHaveCount(0);
    expect(attempts).toHaveLength(2);
    gate = Promise.withResolvers<void>();

    await button(page, 'Edit plan').first().click();
    provider.run = async (input, signal) => {
      await gate.promise;
      return run(input, signal);
    };
    await confirmBuild(page);
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
    await button(page, 'Pause').click();
    await expect(button(page, 'Pausing…')).toBeDisabled();
    await expect(chat).toContainText('Pause requested');
    // The layer being painted is finished and saved before the pause.
    gate.resolve();
    await heading('Build paused');
    await expect(button(page, 'Preview asset 1')).toBeVisible();
    gate = Promise.withResolvers<void>();
    await button(page, 'Resume').click();
    await expect(chat).toContainText('Resume requested');
    await heading('Building scene');
    await button(page, 'Cancel job').click();
    await expect(chat).toContainText('Cancellation requested');
    await heading('Build cancelled');
    await expect(button(page, 'Preview asset 1')).toBeVisible();
    await expect(chat.locator('p')).toHaveText([themes[0].prompt, 'Build approved', 'Retry requested', 'Interruption dismissed',
      'Build approved', 'Pause requested', 'Resume requested', 'Cancellation requested']);
    await expect(button(page, 'Edit plan').first()).toBeEnabled();
  } finally {
    gate.resolve();
    await page.close();
    await stack.close();
  }
});

test('a shape request on a prop without room keeps the standard variant and says why', async ({ page }) => {
  const stack = await redesignPreview(0, undefined, 'default-routing');
  try {
    // The lantern's artwork fills its whole crop, so nothing can be drawn around it.
    await page.route('**/files/left-1', async route => {
      const response = await route.fetch();
      const body = await sharp(await response.body()).flatten({ background: '#744028' }).ensureAlpha().png().toBuffer();
      await route.fulfill({ response, body });
    });
    await page.goto(stack.origin);
    await page.getByLabel('Username').fill('artist');
    await page.getByLabel('Password').fill('test');
    await button(page, 'Sign in').click();
    await page.getByRole('button', { name: /Redesign baseline/ }).click();
    await button(page, 'Left lantern').click();
    await page.getByLabel('Refinement prompt').fill(shapePrompt);
    await expect(page.locator('.conversation-route')).toHaveText('Will run: Standard variant'
      + 'A shape change needs empty space around the prop. Left lantern fills its source picture, so the outline may stay the same.');
    await expect(button(page, 'Generate variant')).toBeEnabled();
    await expect(button(page, 'Draw the change')).toHaveCount(0);
  } finally {
    await page.close();
    await stack.close();
  }
});
