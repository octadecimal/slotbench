import { expect, test, type Page } from '@playwright/test';

import { z } from 'zod';
import { ConfirmPlan } from '../../../../libs/scenaria/contracts/index.ts';
import { homePreview } from '../home-preview.ts';

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
let beforeSignOut: (() => Promise<void>) | undefined;
test.beforeAll(async () => {
  demo = await homePreview(0, () => beforeSignOut?.());
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function signIn(page: Page, username = 'artist', password = 'test') {
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Password').fill(password);
  await button(page, 'Sign in').click();
}

test('sign-in feedback gives a neutral wait after a rate limit without replaying credentials', async ({ page }) => {
  await page.clock.install();
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  let posts = 0;
  await page.route('**/session', route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    return route.fulfill({ status: 429, body: 'private error details' });
  });
  await signIn(page);
  await expect(page.getByRole('alert')).toHaveText('Too many sign-in attempts. Wait one minute before trying again.');
  await expect(button(page, 'Sign in')).toBeDisabled();
  await page.clock.fastForward(61000);
  await expect(button(page, 'Sign in')).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(posts).toBe(1);
});

test('sign-in feedback recovers a stale guest token without reloading or replaying the password', async ({ page, context }) => {
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  await context.clearCookies({ name: 'preview15-guest' });
  let posts = 0;
  let navigations = 0;
  page.on('request', request => { if (request.method() === 'POST') posts++; });
  page.on('framenavigated', () => navigations++);
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText(/cookies/);
  await button(page, 'Check session').click();
  await expect(button(page, 'Sign in')).toBeEnabled();
  await expect(page.getByLabel('Username')).toHaveValue('artist');
  expect(posts).toBe(1);
  expect(navigations).toBe(0);
  await signIn(page);
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
});

test('sign-in feedback stays visible if the browser drops the signed-in cookie', async ({ page }) => {
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  let projects = 0;
  await page.route('**/projects', route => { projects++; return route.continue(); });
  await page.route('**/session', route => route.request().method() === 'POST'
    ? route.fulfill({ json: { account: { id: 'artist', username: 'artist' }, csrfToken: 'unstored' } })
    : route.continue());
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText(/accepted your sign-in/i);
  await expect(page.getByRole('alert')).toContainText(/cookies/);
  await expect(page.getByLabel('Scene prompt')).toHaveCount(0);
  expect(projects).toBe(0);
});

for (const action of ['Sign in', 'Check session']) {
  test('sign-in feedback clears and reannounces identical errors on ' + action, async ({ page }) => {
    await page.goto(url);
    await expect(button(page, 'Sign in')).toBeVisible();
    const release = Promise.withResolvers<void>();
    let requests = 0;
    await page.route('**/session', async route => {
      if (++requests > 1) await release.promise;
      await route.fulfill({ status: action === 'Sign in' ? 401 : 403 });
    });
    await signIn(page);
    const alert = page.getByRole('alert');
    const message = await alert.innerText();
    try {
      await button(page, action).click();
      await expect(alert).toHaveCount(0, { timeout: 1500 });
    } finally {
      release.resolve();
    }
    await expect(alert).toHaveText(message);
    expect(requests).toBe(2);
  });
}

test('sign-in feedback points to the usual address after 403 with an unchanged guest', async ({ page }) => {
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  await page.route('**/session', route => route.fulfill({ status: 403 }), { times: 1 });
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText(/address/);
  await button(page, 'Check session').click();
  await expect(button(page, 'Sign in')).toBeEnabled();
  await expect(page.getByRole('alert')).toContainText(/usual Scenaria address/);
});

test('sign-in feedback retries a rate-limited confirmation with a read only', async ({ page }) => {
  await page.clock.install();
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  let posts = 0;
  let reads = 0;
  await page.route('**/session', route => {
    if (route.request().method() === 'POST') posts++;
    else if (++reads === 1) return route.fulfill({ status: 429 });
    return route.continue();
  });
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText(/session/i);
  await page.clock.fastForward(61000);
  await expect(button(page, 'Check session')).toBeEnabled();
  await expect(page.getByLabel('Scene prompt')).toHaveCount(0);
  await button(page, 'Check session').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
  expect(posts).toBe(1);
});

test('sign-in feedback does not open a different session during confirmation', async ({ page }) => {
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  let projects = 0;
  await page.route('**/projects', route => { projects++; return route.continue(); });
  await page.route('**/session', route => route.request().method() === 'GET'
    ? route.fulfill({ json: { account: { id: 'other', username: 'other' }, csrfToken: 'changed' } })
    : route.continue());
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText(/session changed/);
  await expect(page.getByLabel('Scene prompt')).toHaveCount(0);
  expect(projects).toBe(0);
});

test('sign-in feedback keeps a blocked guest on read-only checks across focus changes', async ({ page }) => {
  let posts = 0;
  let reads = 0;
  await page.route('**/session', route => {
    if (route.request().method() === 'POST') {
      posts++;
      return route.fulfill({ status: 403 });
    }
    // Without a guest cookie each read returns an unrelated guest token.
    return route.fulfill({ json: { account: null, csrfToken: 'guest-' + ++reads } });
  });
  await page.goto(url);
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText(/cookies/);
  await page.getByLabel('Password').press('Enter');
  await expect.poll(() => reads).toBeGreaterThanOrEqual(3);
  await expect(button(page, 'Check session')).toBeEnabled();
  const check = page.waitForResponse('**/session');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await check;
  await expect(page.getByLabel('Username')).toHaveValue('artist');
  await expect(page.getByRole('alert')).toContainText(/cookies/);
  expect(posts).toBe(1);
});

test('sign-in feedback bounds the first session read and offers reconnect', async ({ page }) => {
  const held = Promise.withResolvers<void>();
  await page.route('**/session', async route => {
    await held.promise;
    await route.abort();
  }, { times: 1 });
  try {
    await page.goto(url);
    await expect(page.getByRole('alert')).toContainText(/connection/, { timeout: 8500 });
    await button(page, 'Reconnect').click();
    await expect(button(page, 'Sign in')).toBeVisible();
  } finally {
    held.resolve();
  }
});

test('sign-in feedback rechecks a lost reply without a second password submission', async ({ page }) => {
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  let posts = 0;
  await page.route('**/session', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    const response = await route.fetch();
    expect(response.status()).toBe(200);
    await route.abort();
  });
  await signIn(page);
  await expect(page.getByRole('alert')).toContainText(/connection/);
  await button(page, 'Check session').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
  expect(posts).toBe(1);
});

test('sign-in feedback distinguishes a timeout and lets the guest check before retrying', async ({ page }) => {
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  const held = Promise.withResolvers<void>();
  let posts = 0;
  await page.route('**/session', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    posts++;
    await held.promise;
    await route.abort();
  });
  try {
    await signIn(page);
    await expect(page.getByRole('alert')).toContainText(/timed out/, { timeout: 8500 });
    await button(page, 'Check session').click();
    await expect(button(page, 'Sign in')).toBeEnabled();
    expect(posts).toBe(1);
  } finally {
    held.resolve();
  }
});

test('private Home signs in with the guest token and rotates it before creating a project', async ({ page }) => {
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  await signIn(page, 'artist', 'wrong');
  await expect(page.getByRole('alert')).toContainText('password');
  await signIn(page);
  await page.getByLabel('Scene prompt').fill('Garden in the mist');
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
});

async function create(page: Page, user: string, prompt = 'Paint the sky for ' + user) {
  await page.goto(url);
  await signIn(page, user);
  await page.getByLabel('Scene prompt').fill(prompt);
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
  const project = demo.examples.get(page.url().split('/').at(-1)!)!;
  await expect.poll(() => project.streams.size).toBe(1);
  return project;
}

test('sign-in feedback preserves a deep project link through focus and timer checks', async ({ page, context }) => {
  await create(page, 'deep-link');
  const project = page.url();
  await context.clearCookies();
  await page.clock.install();
  await page.goto(project);
  await expect(button(page, 'Sign in')).toBeVisible();
  // Cross the guest poll boundary during confirmation without advancing
  // beyond the five-second request deadline.
  await page.clock.fastForward(28000);
  const held = Promise.withResolvers<void>();
  const confirming = Promise.withResolvers<void>();
  let reads = 0;
  await page.route('**/session', async route => {
    if (route.request().method() !== 'GET' || ++reads !== 1) return route.continue();
    const response = await route.fetch();
    confirming.resolve();
    await held.promise;
    await route.fulfill({ response });
  });
  try {
    await signIn(page, 'deep-link');
    await confirming.promise;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.clock.fastForward(2500);
    await expect(page.getByRole('heading', { name: 'Concept review' })).toHaveCount(0);
  } finally {
    held.resolve();
  }
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
  await expect(page).toHaveURL(project);
  expect(reads).toBe(1);
});

test('lost create response reuses its ID, reload and reconnect replay only reads', async ({ page }) => {
  const commands: string[] = [];
  await page.route('**/concepts', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    commands.push(z.object({ requestId: z.string() }).parse(route.request().postDataJSON()).requestId);
    if (commands.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  const submissions: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') submissions.push(new URL(request.url()).pathname);
  });
  await page.goto(url);
  await signIn(page, 'replay');
  await page.getByLabel('Scene prompt').fill('Blue skies');
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('alert')).toContainText('same prompt');
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
  expect(commands).toHaveLength(2);
  expect(commands[0]).toBeTruthy();
  expect(commands[0]).toBe(commands[1]);
  const row = demo.examples.get(page.url().split('/').at(-1)!)!;
  await page.reload();
  await expect(page.getByRole('region', { name: 'Chat' })).toContainText('Blue skies');
  await expect.poll(() => row.streams.size).toBe(1);
  for (const stream of row.streams) stream.destroy();
  const job = row.snapshot.jobs[0]!;
  row.snapshot.chat.entries.push({ sequence: ++row.snapshot.cursor, jobId: job.id, requestId: job.requestId,
    attempt: 1, message: { kind: 'director', text: 'Back online' } });
  await expect(page.getByText('Back online')).toBeVisible();
  await page.getByRole('link', { name: 'Scenaria Home' }).click();
  await page.getByRole('button', { name: /Blue skies/ }).click();
  await expect(page.getByText('Back online')).toBeVisible();
  expect(submissions).toEqual(['/session', '/concepts', '/concepts']);
});

test('an edited prompt gets a new request ID after an error', async ({ page }) => {
  const commands: string[] = [];
  await page.route('**/concepts', route => {
    if (route.request().method() !== 'POST') return route.continue();
    commands.push(z.object({ requestId: z.string() }).parse(route.request().postDataJSON()).requestId);
    return route.abort();
  });
  await page.goto(url);
  await signIn(page, 'edited');
  for (const prompt of ['Blue skies', 'Blue skies at night']) {
    await page.getByLabel('Scene prompt').fill(prompt);
    for (let tries = 0; tries < 2; tries++) {
      await button(page, 'Generate concept').click();
      await expect(page.getByRole('alert')).toContainText('same prompt');
      await expect(button(page, 'Generate concept')).toBeEnabled();
    }
  }
  const [first, again, edited, last] = commands;
  expect(again).toBe(first);
  expect(edited).not.toBe(first);
  expect(last).toBe(edited);
});

test('a project’s own confirmation is modal', async ({ page }) => {
  await create(page, 'modal');
  await button(page, 'Build Scene').first().click();
  expect(await page.getByRole('dialog').evaluate(node => node.matches(':modal'))).toBe(true);
  await expect(page.locator('.workspace')).not.toHaveAttribute('inert');
});

for (const [theme, width, background, prop] of [
  ['harbor', 1280, 'Arctic harbor with a wooden deck', 'Red enamel kettle'],
  ['desert', 375, 'Sandstone plaza at sunset', 'Turquoise ceramic vase'],
] as const) {
  test(`new build guidance follows the editable ${theme} plan at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 812 });
    const row = await create(page, theme);
    const original = row.concepts.directions[0]!.plan;
    const inspector = page.getByRole('region', { name: 'Inspector' });
    await expect(inspector).toContainText(/prompt.*names.*layout/i);
    const name = inspector.getByRole('textbox', { name: 'Element name' });
    for (const [label, value] of [
      ['Garden background', background], ['Left lantern prop', prop], ['Gilded frame frame', 'Gold filigree frame'],
    ] as const) {
      await button(page, label).click();
      await expect(name).toHaveAccessibleDescription(/default.*guide/i);
      await name.fill(value);
    }
    await button(page, 'Runtime reels reels').click();
    await expect(name).toHaveAccessibleDescription('');
    await button(page, 'Done').click();
    await button(page, 'Build Scene').first().click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveAccessibleDescription(/background first.*frame.*props.*visual direction.*may differ/i);
    await expect(dialog).toBeInViewport({ ratio: 0.99 });
    await expect(button(page, 'Confirm build')).toBeInViewport({ ratio: 0.99 });
    await button(page, 'Confirm build').click();
    await expect(button(page, 'Edit plan')).toBeVisible();
    const approved = row.concepts.current!.frozen.approval;
    const names = new Map([['plate', background], ['left', prop], ['frame', 'Gold filigree frame']]);
    expect(approved.elements).toEqual(original.elements.map(item => ({ ...item, name: names.get(item.id) ?? item.name })));
    expect(approved.grid).toEqual(original.grid);
    await button(page, 'Build Scene').first().click();
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAccessibleDescription(/background first.*frame.*props/i);
  });
}

test('alternatives retain the prompt, exact pixels follow the opening and approval freezes the saved revision', async ({ page }) => {
  const row = await create(page, 'painter');
  row.buildEnabled = true;
  const operations: string[] = [];
  page.on('request', req => {
    if (req.method() === 'POST') operations.push(req.url().split('/').at(-1)!);
  });
  await button(page, 'Explore variations').click();
  await button(page, 'Concept 2').click();
  expect(row.snapshot.chat.entries[1]?.message).toEqual({ kind: 'prompt', prompt: 'Paint the sky for painter' });
  await button(page, 'Exact grid').click();
  const canvas = page.getByRole('group', { name: 'Exact grid' }).locator('canvas');
  await expect(canvas).toHaveAttribute('width', '320');
  const before = await canvas.screenshot();
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  await button(page, 'Done').click();
  await expect.poll(async () => (await canvas.screenshot()).equals(before)).toBe(false);
  await button(page, 'Original').click();
  await expect(canvas).toHaveCount(0);
  await button(page, 'Exact grid').click();
  await expect(canvas).toBeVisible();
  await button(page, 'Build Scene').first().click();
  await button(page, 'Cancel').click();
  expect(row.concepts.current).toBeNull();
  await button(page, 'Build Scene').first().click();
  await button(page, 'Confirm build').evaluate(node => {
    if (!(node instanceof HTMLButtonElement)) throw new Error('Expected a button');
    node.click();
    if (!(node instanceof HTMLButtonElement)) throw new Error('Expected a button');
    node.click();
  });
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
  await expect(button(page, 'Build Scene')).toHaveCount(0);
  expect(operations).toEqual(['jobs', 'draft', 'confirm']);
  const plan = row.concepts.current!.frozen.approval;
  expect(plan.conceptId).toBe('painting-1');
  expect(plan.grid.opening.x).toBe(62);
  expect(plan.planRevision).toBe(2);
  expect(row.concepts.directions[0]!.plan.grid.opening.x).toBe(60);
  const approved = page.waitForResponse(response => response.url().endsWith('/files/painting-1'));
  await page.reload();
  expect((await approved).ok()).toBe(true);
  await expect(page.getByRole('img', { name: 'Approved concept' })).toBeVisible();
  await expect(button(page, 'Build Scene')).toHaveCount(0);
});

test('job warnings, explicit retry, dismissal and cancellation reconcile conflicts without resubmission', async ({ page }) => {
  const row = await create(page, 'director');
  const job = row.snapshot.jobs[0]!;
  const controls: unknown[] = [];
  await page.route('**/control', async route => {
    controls.push(route.request().postDataJSON());
    await route.fetch();
    await route.fulfill({ status: 409, json: {} });
  });
  for (const state of ['queued', 'waiting', 'failed', 'interrupted'] as const) {
    job.state = state;
    job.warning = state === 'interrupted' ? demo.retryWarning : null;
    demo.publish(row, job);
    await expect(page.getByRole('status').filter({ hasText: state === 'queued' ? 'Pending' : new RegExp(state, 'i') })).toBeVisible();
  }
  await expect(page.getByText(demo.retryWarning)).toBeVisible();
  expect(controls).toEqual([]);
  await button(page, 'Retry anyway').click();
  await expect(page.getByText('Waiting', { exact: true })).toBeVisible();
  await button(page, 'Cancel job').click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  job.state = 'interrupted';
  job.warning = demo.retryWarning;
  demo.publish(row, job);
  await button(page, 'Dismiss').click();
  await expect(page.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(controls).toEqual([{ kind: 'retry', attempt: 1, acknowledged: true }, { kind: 'cancel' },
    { kind: 'dismiss', attempt: 2 }]);
});

test('sign-out in a second tab clears private Chat, artwork and streams, even after Back', async ({ page, context }) => {
  const row = await create(page, 'alice');
  const cookies = await context.cookies();
  expect(cookies.filter(cookie => cookie.name.startsWith('preview15-') && cookie.httpOnly)).toHaveLength(2);
  const tab = await context.newPage();
  await tab.goto(url);
  await expect(tab.getByText('Paint the sky for alice')).toBeVisible();
  await button(tab, 'Sign out').click();
  await expect(button(page, 'Sign in')).toBeVisible();
  await expect.poll(() => row.streams.size).toBe(0);
  await signIn(tab, 'bob');
  await expect(page.getByText('Your first project will appear here.')).toBeVisible();
  await expect(page.getByText(/for alice/)).toHaveCount(0);
  await page.goBack();
  await expect(page.getByText('Your first project will appear here.')).toBeVisible();
  const brandImage = '.brand img[src="/assets/scenaria-icon.svg"]';
  await expect(page.locator(`img:not(${brandImage}), canvas`)).toHaveCount(0);
  await expect(page.locator(brandImage)).toHaveCount(1);
  await tab.close();
});

test('expired session on reconnect removes private project and allows fresh sign-in', async ({ page, context }) => {
  const row = await create(page, 'expires');
  await context.clearCookies({ name: 'preview15-session' });
  for (const stream of row.streams) stream.destroy();
  await expect(button(page, 'Sign in')).toBeVisible();
  await expect(page.getByText(/for expires/)).toHaveCount(0);
  await signIn(page, 'different');
  await expect(page.getByText('Your first project will appear here.')).toBeVisible();
});

test('a concurrent draft update dismisses confirmation and preserves local corrections', async ({ page }) => {
  const row = await create(page, 'colliding');
  await button(page, 'Explore variations').click();
  await expect(button(page, 'Concept 2')).toBeVisible();
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  await button(page, 'Build Scene').first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  const { plan } = row.concepts.directions[0]!;
  plan.grid = { ...plan.grid, opening: { ...plan.grid.opening, x: 64 } };
  plan.planRevision++;
  const message = { projectId: row.project.projectId, sequence: ++row.snapshot.cursor,
    event: { type: 'concept', conceptId: plan.conceptId, planRevision: plan.planRevision } };
  for (const stream of row.streams) stream.write('data: ' + JSON.stringify(message) + '\n\n');
  await expect(page.getByText(/plan changed elsewhere/)).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(x).toHaveValue('62');
  await expect(button(page, 'Build Scene').first()).toBeDisabled();
  await button(page, 'Concept 2').click();
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
  await expect(page.getByRole('alert')).toContainText('Concept 1');
  await button(page, 'Concept 1').click();
  await button(page, 'Use saved plan').click();
  await expect(x).toHaveValue('64');
  expect(row.concepts.current).toBeNull();
});

test('lost variation reply keeps the text and retries the same request only on explicit send', async ({ page }) => {
  const row = await create(page, 'variations');
  const requests: string[] = [];
  await page.route('**/jobs', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    requests.push(z.object({ requestId: z.string() }).parse(route.request().postDataJSON()).requestId);
    if (requests.length > 1) return route.continue();
    await route.fetch();
    await route.abort();
  });
  const text = page.getByLabel('Variation request');
  await text.fill('  Bright blue sky  ');
  await button(page, 'Send variation').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(text).toHaveValue('  Bright blue sky  ');
  await button(page, 'Send variation').click();
  await expect(text).toHaveValue('');
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(row.snapshot.jobs).toHaveLength(2);
});

test('unfinished grid input survives a background job event', async ({ page }) => {
  const row = await create(page, 'grid');
  await button(page, 'Edit').click();
  const columns = page.getByRole('spinbutton', { name: 'Columns' });
  await columns.fill('6');
  const job = row.snapshot.jobs[0]!;
  job.state = 'waiting';
  demo.publish(row, job);
  await expect(page.getByText('Waiting', { exact: true })).toBeVisible();
  await expect(columns).toBeFocused();
  await expect(columns).toHaveValue('6');
  await columns.press('Tab');
  await button(page, 'Build Scene').first().click();
  await expect(page.getByRole('dialog')).toContainText('6 × 3');
});

test('new builds require room for the frame rails before opening confirmation', async ({ page }) => {
  await create(page, 'rails');
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('52');
  await x.press('Tab');
  await expect(page.getByText(/leave room for frame rails on all four sides/i)).toBeVisible();
  for (const build of await button(page, 'Build Scene').all()) await expect(build).toBeDisabled();
  await x.fill('53');
  await x.press('Tab');
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
});

test('an unsubmitted legacy approval with a flush opening explains how to correct the saved plan', async ({ page }) => {
  const row = await create(page, 'legacy-rails');
  const { plan } = row.concepts.directions[0]!;
  plan.grid.opening.x = 52;
  row.concepts.current = { frozen: { kind: 'build', approval: plan, references: [] }, job: null, canEdit: true };
  await page.reload();
  await expect(page.getByRole('alert').filter({ hasText: /choose edit plan to adjust the opening/i })).toBeVisible();
  await expect(button(page, 'Edit plan')).toBeEnabled();
  await expect(button(page, 'Build Scene').first()).toBeDisabled();

  await page.getByRole('link', { name: 'Scenaria Home' }).click();
  await page.getByLabel('Scene prompt').fill('A fresh courtyard scene');
  await button(page, 'Generate concept').click();
  await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
});

async function confirmBuild(page: Page) {
  await button(page, 'Build Scene').first().click();
  await button(page, 'Confirm build').click();
}

for (const { previews, progress, layer } of [
  { previews: ['asset-1'], progress: 0.2, layer: /Frame.*Gilded frame/i },
  { previews: ['asset-1', 'asset-2', 'asset-0'], progress: 0.6, layer: /Prop.*Right lantern/i },
]) {
  test(`preassembly shows the blocked stage after ${previews.length} saved previews, including after reload`, async ({ page }) => {
    const row = await create(page, 'blocked', 'Paint the garden. '.repeat(400));
    row.buildEnabled = true;
    await confirmBuild(page);
    await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
    const job = row.concepts.current!.job!;
    job.result = { kind: 'buildPreview', previews };
    job.progress = progress;
    job.state = 'running';
    demo.publish(row, job);
    await button(page, 'Preview asset 1').click();
    await expect(page.getByRole('img', { name: 'Asset preview' })).toBeVisible();

    job.state = 'blocked';
    row.snapshot.chat.entries.push({
      sequence: ++row.snapshot.cursor, jobId: job.id, requestId: job.requestId, attempt: job.attempt,
      message: { kind: 'summary', text: 'Build stopped. Inspect the region and opening, then confirm a corrected plan. Completed previews are saved.' },
    });
    demo.publish(row, job);

    const expectBlocked = async () => {
      await expect(page.getByRole('heading', { name: 'Build blocked' })).toBeInViewport();
      await expect(page.getByText(layer)).toBeInViewport();
      await expect(page.getByText(/Use Edit plan.*confirm/i)).toBeInViewport();
      await expect(button(page, 'Edit plan')).toBeInViewport();
    };
    await expectBlocked();
    await expect(page.getByRole('img', { name: 'Asset preview' })).toBeVisible();
    await page.reload();
    await expectBlocked();
    await expect(page.getByRole('img', { name: 'Approved concept' })).toBeVisible();
    await button(page, 'Preview asset ' + previews.length).click();
    await expect(page.getByRole('img', { name: 'Asset preview' })).toBeVisible();
    await button(page, 'Edit plan').click();
    await expect(page.getByRole('heading', { name: 'Concept review' })).toBeVisible();
  });
}

test('preassembly distinguishes a paused build from an unavailable workflow dependency', async ({ page }) => {
  const row = await create(page, 'dependency');
  row.buildEnabled = true;
  await confirmBuild(page);
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
  const job = row.concepts.current!.job!;
  job.state = 'waiting';
  demo.publish(row, job);
  await expect(page.getByRole('heading', { name: 'Waiting for ComfyUI' })).toBeInViewport();
  job.state = 'paused';
  demo.publish(row, job);
  await expect(page.getByRole('heading', { name: 'Build paused' })).toBeInViewport();
  await expect(button(page, 'Resume')).toBeVisible();
  await expect(button(page, 'Edit plan')).toHaveCount(0);
  job.state = 'blocked';
  row.snapshot.chat.entries.push({
    sequence: ++row.snapshot.cursor, jobId: job.id, requestId: job.requestId, attempt: job.attempt,
    message: { kind: 'summary', text: 'The saved workflow or a required dependency is unavailable. Build stopped. Completed previews are saved.' },
  });
  demo.publish(row, job);
  const expectUnavailable = async () => {
    await expect(page.getByRole('heading', { name: 'Build blocked' })).toBeInViewport();
    await expect(page.getByText('The saved workflow or a required dependency is unavailable.', { exact: true })).toBeInViewport();
    await expect(button(page, 'Edit plan')).toBeInViewport();
    await expect(page.getByText(/Restore the workflow or dependency.*Edit plan.*confirm/i)).toBeInViewport();
    await expect(page.getByText(/Stopped at/i)).toHaveCount(0);
  };
  await expectUnavailable();
  await page.reload();
  await expectUnavailable();
});

test('preassembly keeps an Edit plan error beside the action with Project tools collapsed', async ({ page }) => {
  const row = await create(page, 'edit-error');
  row.buildEnabled = true;
  await confirmBuild(page);
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
  const job = row.concepts.current!.job!;
  job.state = 'interrupted';
  demo.publish(row, job);
  await expect(page.getByRole('heading', { name: 'Build interrupted' })).toBeInViewport();
  await expect(button(page, 'Edit plan')).toHaveCount(0);
  job.state = 'cancelled';
  demo.publish(row, job);
  await expect(page.getByRole('heading', { name: 'Build cancelled' })).toBeInViewport();
  await page.getByRole('button', { name: /hide left panel/i }).click();
  await page.route('**/concepts/edit', route => route.fulfill({ status: 500 }));
  await button(page, 'Edit plan').click();
  const error = page.getByRole('alert', { includeHidden: true }).filter({ hasText: /Could not verify the change/ });
  await expect(error).toHaveCount(1);
  await expect(error).toBeInViewport();
});

test('preassembly opens the saved scene when a build with an assembled result is paused or cancelled', async ({ page }) => {
  const row = await create(page, 'assembled');
  row.buildEnabled = true;
  await confirmBuild(page);
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
  const job = row.concepts.current!.job!;
  job.state = 'paused';
  job.result = { kind: 'build', revisionId: 'saved-revision', previews: ['asset-1'] };
  demo.publish(row, job);
  await expect(page.getByRole('heading', { name: 'Opening scene' })).toBeInViewport();
  job.state = 'cancelled';
  demo.publish(row, job);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Opening scene' })).toBeInViewport();
  await expect(page.getByText(/Use Edit plan.*confirm/i)).toHaveCount(0);
});

test('lost draft response recognizes the exact saved correction and allows explicit confirmation', async ({ page }) => {
  const row = await create(page, 'draft');
  let writes = 0;
  await page.route('**/concepts/draft', async route => {
    writes++;
    await route.fetch();
    await route.abort();
  });
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('62');
  await confirmBuild(page);
  await expect(page.getByText(/Could not submit/)).toBeVisible();
  expect(row.concepts.current).toBeNull();
  await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
  await confirmBuild(page);
  await expect.poll(() => row.concepts.current?.frozen.approval.grid.opening.x).toBe(62);
  expect(writes).toBe(1);
});

test('paged Chat keeps seen messages and bridges disjoint snapshots after a burst', async ({ page }) => {
  const row = await create(page, 'history');
  const { snapshot } = row;
  const job = snapshot.jobs[0]!;
  function append(until: number) {
    while (snapshot.chat.entries.length < until) {
      snapshot.chat.entries.push({ jobId: job.id, requestId: job.requestId, attempt: 1, sequence: ++snapshot.cursor,
        message: { kind: 'director', text: 'Update ' + (snapshot.chat.entries.length + 1) } });
    }
  }
  append(60);
  await page.reload();
  const chat = page.getByRole('region', { name: 'Chat' });
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
  await page.route('**/chat?before=*', route => route.abort(), { times: 1 });
  await chat.getByRole('button', { name: 'Earlier messages' }).click();
  await expect(chat.getByRole('alert')).toContainText('Could not load earlier messages');
  await chat.getByRole('button', { name: 'Earlier messages' }).click();
  await expect(chat.getByRole('alert')).toHaveCount(0);
  await expect(page.getByText('Update 2', { exact: true })).toBeVisible();
  for (const count of [63, 178]) {
    if (count === 178) await page.route('**/chat?before=*', route => route.abort(), { times: 1 });
    append(count);
    demo.publish(row, job);
    if (count === 178) await button(page, 'Retry Chat').click();
    await expect(page.getByText('Update ' + count, { exact: true })).toBeVisible();
    await expect(page.getByText(/^Update \d+$/)).toHaveText(
      Array.from({ length: count - 1 }, (_, index) => 'Update ' + (index + 2)));
  }
});

test('late logout broadcast leaves a newer account and its unsent prompt intact', async ({ page, context }) => {
  await page.goto(url);
  await signIn(page, 'outgoing');
  await expect(page.getByText(/Your first project/)).toBeVisible();
  const revoked = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  await page.route('**/session', async route => {
    if (route.request().method() !== 'DELETE') return route.continue();
    const response = await route.fetch();
    revoked.resolve();
    await release.promise;
    await route.fulfill({ response });
  });
  await button(page, 'Sign out').click();
  await revoked.promise;
  const tab = await context.newPage();
  await tab.goto(url);
  await signIn(tab, 'incoming');
  await expect(tab.getByText(/Your first project/)).toBeVisible();
  const prompt = tab.getByLabel('Scene prompt');
  await prompt.fill('Do not reset this draft');
  const checked = tab.waitForResponse('**/session');
  release.resolve();
  await checked;
  await expect(page.getByText(/Your first project/)).toBeVisible();
  await expect(prompt).toHaveValue('Do not reset this draft');
  await tab.close();
});

test('missing artwork leaves the project open unless an access recheck fails', async ({ page }) => {
  const row = await create(page, 'missing');
  await page.route('**/files/*', route => route.fulfill({ status: 404 }));
  await page.reload();
  await expect(page.getByText('Artwork unavailable').first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'Chat' })).toContainText('Paint the sky for missing');
  await button(page, 'Exact grid').click();
  await expect(page.getByText(/Grid unavailable/)).toBeVisible();
  await button(page, 'Original').click();
  await page.route('**/projects/' + row.project.projectId, route => route.fulfill({ status: 404 }));
  await button(page, 'Exact grid').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
  await expect.poll(() => row.streams.size).toBe(0);
});

test('slow reads publish during a burst and coalesce outstanding invalidations', async ({ page }) => {
  const row = await create(page, 'burst');
  const first = Promise.withResolvers<void>();
  const rest = Promise.withResolvers<void>();
  let reads = 0;
  await page.route('**/concepts', async route => {
    await (++reads === 1 ? first.promise : rest.promise);
    await route.continue();
  });
  const job = row.snapshot.jobs[0]!;
  const read = page.waitForResponse('**/jobs');
  job.state = 'waiting';
  demo.publish(row, job);
  await read;
  await expect.poll(() => reads).toBe(1);
  job.state = 'running';
  for (let i = 0; i < 8; i++) demo.publish(row, job);
  first.resolve();
  try {
    await expect(page.getByText('Waiting', { exact: true })).toBeVisible();
  } finally {
    rest.resolve();
  }
  await expect(page.getByText('Running', { exact: true })).toBeVisible();
  expect(reads).toBe(2);
});

test('only explicit reconfirmation starts an available build from the frozen plan', async ({ page }) => {
  const row = await create(page, 'frozen');
  const commands: unknown[] = [];
  page.on('request', request => {
    if (request.url().endsWith('/confirm')) {
      const { conceptId, source, planRevision } = ConfirmPlan.parse(request.postDataJSON());
      commands.push({ conceptId, source, planRevision });
    }
  });
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Build unavailable · Approval saved. No job started.', { exact: true })).toBeVisible();
  await confirmBuild(page);
  await expect(page.getByText(/Build unavailable/)).toBeVisible();
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
  expect(row.concepts.current?.job).toBeNull();
  row.buildEnabled = true;
  await page.reload();
  await button(page, 'Build Scene').first().click();
  await expect(page.getByRole('dialog')).toContainText(/background first/i);
  await button(page, 'Cancel').click();
  expect(commands).toHaveLength(2);
  expect(row.snapshot.jobs).toHaveLength(1);
  await confirmBuild(page);
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
  await expect(button(page, 'Build Scene')).toHaveCount(0);
  expect(row.snapshot.jobs).toHaveLength(2);
  expect(commands).toEqual(Array(3).fill({ conceptId: 'painting-0', source: { width: 320, height: 180 }, planRevision: 2 }));
  expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(62);
});

test('session recovery hides private Home immediately and retries failed sign-out verification', async ({ page, context }) => {
  await create(page, 'secret');
  await page.getByRole('link', { name: 'Scenaria Home' }).click();
  const privateName = page.getByText('Paint the sky for secret');
  await expect(privateName).toBeVisible();
  const tab = await context.newPage();
  await tab.goto(url);
  await expect(tab.getByText('Paint the sky for secret')).toBeVisible();
  const release = Promise.withResolvers<void>();
  let checks = 0;
  await page.route('**/session', async route => {
    if (++checks === 1) return route.abort();
    await release.promise;
    await route.continue();
  });
  await button(tab, 'Sign out').click();
  await expect.poll(() => checks).toBeGreaterThan(0);
  try {
    await expect(privateName).toBeHidden({ timeout: 1000 });
    await expect(page.getByLabel('Scene prompt')).toBeHidden();
    await expect.poll(() => checks).toBeGreaterThan(1);
    await expect(privateName).toBeHidden();
  } finally {
    release.resolve();
  }
  await expect(button(page, 'Sign in')).toBeVisible();
  await expect(privateName).toHaveCount(0);
  await tab.close();
});

test('session recovery only restores the same account draft after verification', async ({ page, context }) => {
  await page.goto(url);
  await signIn(page, 'same');
  await expect(page.getByText(/Your first project/)).toBeVisible();
  const prompt = page.getByLabel('Scene prompt');
  await prompt.fill('A private unsent draft');
  const tab = await context.newPage();
  await tab.goto(url);
  await expect(tab.getByText(/Your first project/)).toBeVisible();
  const release = Promise.withResolvers<void>();
  let checks = 0;
  await page.route('**/session', async route => {
    if (++checks === 1) return route.abort();
    await release.promise;
    await route.continue();
  });
  await tab.evaluate(() => {
    const channel = new BroadcastChannel('scenaria-session');
    channel.postMessage('changed');
    channel.close();
  });
  try {
    await expect(prompt).toBeHidden({ timeout: 1200 });
    await expect.poll(() => checks).toBeGreaterThan(1);
    await expect(prompt).toBeHidden();
  } finally {
    release.resolve();
  }
  await expect(prompt).toBeVisible();
  await expect(prompt).toHaveValue('A private unsent draft');
  await tab.close();
});

test('session recovery times out a stalled read and publishes queued updates', async ({ page }) => {
  const row = await create(page, 'timeout');
  const held = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  await page.route('**/concepts', async route => {
    started.resolve();
    await held.promise;
    await route.abort();
  }, { times: 1 });
  const job = row.snapshot.jobs[0]!;
  job.state = 'waiting';
  demo.publish(row, job);
  await started.promise;
  job.state = 'running';
  demo.publish(row, job);
  try {
    await expect(page.getByText('Running', { exact: true })).toBeVisible({ timeout: 8500 });
  } finally {
    held.resolve();
  }
});

test('session recovery rebases a newer correction over a matching save after a lost reply', async ({ page }) => {
  const row = await create(page, 'edited');
  let disconnected = false;
  await page.route('**/concepts', route => disconnected ? route.abort() : route.continue());
  const writes: number[] = [];
  await page.route('**/concepts/draft', async route => {
    writes.push(z.object({ plan: z.object({ planRevision: z.number() }) }).parse(route.request().postDataJSON()).plan.planRevision);
    if (writes.length !== 1) return route.continue();
    await route.fetch();
    disconnected = true;
    await route.abort();
  });
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await x.fill('63');
  disconnected = false;
  demo.publish(row, row.snapshot.jobs[0]!);
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  await expect(x).toHaveValue('63');
  await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(writes).toEqual([1, 2]);
  expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(63);
});

test('session recovery keeps other unsaved directions when reopening an unsubmitted approval', async ({ page }) => {
  const row = await create(page, 'directions');
  await button(page, 'Explore variations').click();
  await button(page, 'Concept 2').click();
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('64');
  await button(page, 'Concept 1').click();
  await confirmBuild(page);
  await button(page, 'Edit plan').click();
  await button(page, 'Concept 2').click();
  await button(page, 'Edit').click();
  await expect(x).toHaveValue('64');
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(64);
});

test('session recovery protects recoverable alternate-direction edits across approval until saved', async ({ page }) => {
  await create(page, 'directions-dirty');
  await button(page, 'Explore variations').click();
  await button(page, 'Concept 2').click();
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('64');
  await button(page, 'Concept 1').click();
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();

  const dirtyUnload = await page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(dirtyUnload).toBe(true);

  let prompted = false;
  page.once('dialog', async dialog => {
    prompted = true;
    await dialog.dismiss();
  });
  await button(page, 'Sign out').click();
  expect(prompted).toBe(true);

  await button(page, 'Edit plan').click();
  await button(page, 'Concept 2').click();
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();

  const cleanUnload = await page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  expect(cleanUnload).toBe(false);
});

test('session recovery protects alternate-direction edits across running, failed, blocked, cancelled builds until assembled or saved', async ({ page }) => {
  const row = await create(page, 'build-dirty');
  row.buildEnabled = true;
  await button(page, 'Explore variations').click();
  await button(page, 'Concept 2').click();
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('64');
  await button(page, 'Concept 1').click();
  await confirmBuild(page);
  await expect.poll(() => row.concepts.current?.job?.state).toBe('queued');
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();

  const isUnloadProtected = () => page.evaluate(() => {
    const ev = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(ev);
    return ev.defaultPrevented;
  });

  // Running/queued build still protects Concept 2.
  expect(await isUnloadProtected()).toBe(true);

  // Failed, blocked, and cancelled builds still allow Edit plan and protect Concept 2.
  const headings = {
    failed: 'Build failed',
    blocked: 'Build blocked',
    cancelled: 'Build cancelled',
  } as const;
  for (const state of ['failed', 'blocked', 'cancelled'] as const) {
    const job = row.concepts.current!.job!;
    job.state = state;
    demo.publish(row, job);
    await expect(page.getByRole('heading', { name: headings[state] })).toBeVisible();
    await expect(button(page, 'Edit plan')).toBeVisible();
    expect(await isUnloadProtected(), `unload protected when build ${state}`).toBe(true);
  }

  // Dismissing sign-out preserves the recoverable edit; Edit plan recovers it, and confirming clears dirty state.
  let prompted = false;
  page.once('dialog', async dialog => {
    prompted = true;
    await dialog.dismiss();
  });
  await button(page, 'Sign out').click();
  expect(prompted).toBe(true);

  await button(page, 'Edit plan').click();
  await button(page, 'Concept 2').click();
  await button(page, 'Edit').click();
  await expect(page.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('64');
  await confirmBuild(page);
  await expect.poll(() => row.concepts.current?.job?.state).toBe('queued');
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
  await expect.poll(isUnloadProtected).toBe(false);
  await button(page, 'Sign out').click();
  await button(page, 'Sign in').waitFor({ state: 'visible' });

  // Once a build assembles the scene, Concept Review recovery is impossible and protection clears.
  const row2 = await create(page, 'build-assembled');
  row2.buildEnabled = true;
  await button(page, 'Explore variations').click();
  await button(page, 'Concept 2').click();
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('64');
  await button(page, 'Concept 1').click();
  await confirmBuild(page);
  await expect.poll(() => row2.concepts.current?.job?.state).toBe('queued');
  await expect(page.getByRole('heading', { name: 'Building scene' })).toBeVisible();
  expect(await isUnloadProtected()).toBe(true);
  const job2 = row2.concepts.current!.job!;
  job2.state = 'completed';
  job2.result = { kind: 'build', revisionId: 'saved-revision', previews: [] };
  demo.publish(row2, job2);
  await expect(button(page, 'Edit plan')).toHaveCount(0);
  await expect.poll(isUnloadProtected).toBe(false);
});

test('session recovery keeps an unfinished grid value on a same-direction conflict', async ({ page }) => {
  const row = await create(page, 'typing');
  await button(page, 'Edit').click();
  const columns = page.getByRole('spinbutton', { name: 'Columns' });
  await columns.fill('7');
  const plan = row.concepts.directions[0]!.plan;
  plan.grid = { ...plan.grid, opening: { ...plan.grid.opening, x: 64 } };
  plan.planRevision++;
  demo.publish(row, row.snapshot.jobs[0]!);
  await expect(page.getByText(/plan changed elsewhere/)).toBeVisible();
  await expect(columns).toHaveValue('7');
  await columns.fill('8');
  await expect(page.getByText(/plan changed elsewhere/)).toBeVisible();
  await expect(page.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('60');
  await expect(button(page, 'Build Scene').first()).toBeDisabled();
  await button(page, 'Use saved plan').click();
  await expect(columns).toHaveValue('5');
  await expect(page.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('64');
});

test('session recovery retains loaded Chat through approval and Edit plan', async ({ page }) => {
  const { snapshot } = await create(page, 'remount');
  const job = snapshot.jobs[0]!;
  for (let i = 0; i < 55; i++) snapshot.chat.entries.push({
    jobId: job.id, requestId: job.requestId, attempt: 1, sequence: ++snapshot.cursor,
    message: { kind: 'director', text: 'Message ' + i },
  });
  await page.reload();
  await button(page, 'Earlier messages').click();
  const first = page.getByText('Message 0', { exact: true });
  await expect(first).toBeVisible();
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();
  await expect(first).toBeVisible();
  await button(page, 'Edit plan').click();
  await expect(button(page, 'Edit')).toBeEnabled();
  await expect(first).toBeVisible();
  await expect(button(page, 'Earlier messages')).toHaveCount(0);
});

test('Chat renders issue actions for earlier entries and keeps the plain text fallback', async ({ page }) => {
  const { build } = await import('vite');
  const bundle = await build({
    logLevel: 'error',
    build: { write: false, rolldownOptions: { input: 'tests/browser/chat-issues.tsx' } },
  });
  if (!('output' in bundle)) throw new Error('Expected one browser bundle');
  const script = bundle.output.filter(file => file.type === 'chunk').map(file => file.code).join('\n');
  await page.addScriptTag({ type: 'module', content: script });
  await expect(page.locator('p')).toHaveText('Other report');
  await button(page, 'Earlier messages').click();
  const action = button(page, 'Inspect the frame');
  await expect(action).toBeVisible();
  await button(page, 'Switch view').click();
  await expect(page.locator('p')).toHaveText('Other report');
  await action.click();
  await expect(page.locator('output')).toHaveText('build/2/1/opening/frame');
  await expect(button(page, 'Earlier messages')).toHaveCount(0);
});

test('Edit plan reopens a failed build with a new approval before submitting a replacement', async ({ page }) => {
  const row = await create(page, 'replacement');
  row.buildEnabled = true;
  await confirmBuild(page);
  await expect.poll(() => row.concepts.current?.job?.state).toBe('queued');
  const previous = row.concepts.current!;
  previous.job!.state = 'failed';
  demo.publish(row, previous.job!);
  await expect(page.getByRole('heading', { name: 'Build failed' })).toBeVisible();
  await button(page, 'Edit plan').click();
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('62');
  await confirmBuild(page);
  await expect.poll(() => row.concepts.current?.job?.state).toBe('queued');
  const replacement = row.concepts.current!;
  expect(replacement.frozen.approval.approvalId).not.toBe(previous.frozen.approval.approvalId);
  expect(replacement.frozen.approval.planRevision).toBe(previous.frozen.approval.planRevision + 2);
  expect(replacement.frozen.approval.grid.opening.x).toBe(62);
  expect(row.snapshot.jobs).toHaveLength(3);
});

test('retry recovery keeps the newer edit after a second offline confirmation', async ({ page }) => {
  const row = await create(page, 'offline-again');
  let offline = false;
  let confirms = 0;
  const revisions: number[] = [];
  page.on('request', r => { if (r.url().endsWith('/confirm')) confirms++; });
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  await page.route('**/concepts/draft', async route => {
    revisions.push(z.object({ plan: z.object({ planRevision: z.number() }) }).parse(route.request().postDataJSON()).plan.planRevision);
    if (offline) return route.abort();
    if (z.object({ plan: z.object({ planRevision: z.number() }) }).parse(route.request().postDataJSON()).plan.planRevision !== 1) return route.continue();
    await route.fetch();
    offline = true;
    await route.abort();
  });
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await x.fill('63');
  await confirmBuild(page);
  await expect(page.getByText(/Could not submit/)).toBeVisible();
  offline = false;
  demo.publish(row, row.snapshot.jobs[0]!);
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  await expect(x).toHaveValue('63');
  await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
  expect(confirms).toBe(0);
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(63);
  expect(confirms).toBe(1);
  expect(revisions).toEqual([1, 2]);
});

test('retry recovery retains a saved correction when confirmation and refresh both fail', async ({ page }) => {
  const row = await create(page, 'accepted-draft');
  let offline = false;
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  await page.route('**/confirm', route => {
    offline = true;
    return route.abort();
  }, { times: 1 });
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await expect(x).toHaveValue('62');
  await page.getByRole('spinbutton', { name: 'Y', exact: true }).fill('32');
  offline = false;
  demo.publish(row, row.snapshot.jobs[0]!);
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(row.concepts.current!.frozen.approval.grid.opening).toMatchObject({ x: 62, y: 32 });
});

test('retry recovery replays one unchanged draft and confirmation ID without a second job', async ({ page }) => {
  const row = await create(page, 'identical');
  row.buildEnabled = true;
  let offline = false;
  const requests: string[] = [];
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  await page.route('**/confirm', route => {
    requests.push(z.object({ requestId: z.string() }).parse(route.request().postDataJSON()).requestId);
    offline = requests.length === 1;
    return offline ? route.abort() : route.continue();
  });
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await confirmBuild(page);
  await expect.poll(() => row.concepts.current?.job?.state).toBe('queued');
  expect(requests).toEqual([requests[0], requests[0]]);
  expect(row.snapshot.jobs).toHaveLength(2);
  expect(row.concepts.current!.frozen.approval.planRevision).toBe(2);
});

test('retry recovery finds a committed build after its reply is lost without confirming again', async ({ page }) => {
  const row = await create(page, 'lost-approval');
  row.buildEnabled = true;
  let offline = false;
  let confirms = 0;
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  await page.route('**/confirm', async route => {
    confirms++;
    await route.fetch();
    offline = true;
    await route.abort();
  });
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await confirmBuild(page);
  await expect(page.getByText(/Could not submit/)).toBeVisible();
  offline = false;
  demo.publish(row, row.concepts.current!.job!);
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  expect(confirms).toBe(1);
  expect(row.snapshot.jobs).toHaveLength(2);
  expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(62);
});

test('retry recovery reconnects after a stalled subscription snapshot', async ({ page }) => {
  const row = await create(page, 'rejoin');
  const held = Promise.withResolvers<void>();
  await page.route('**/jobs', async route => {
    await held.promise;
    await route.abort();
  }, { times: 1 });
  const reconnect = page.waitForRequest('**/jobs');
  for (const stream of row.streams) stream.destroy();
  await reconnect;
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  const job = row.snapshot.jobs[0]!;
  job.state = 'waiting';
  demo.publish(row, job);
  try {
    await expect(page.getByText('Waiting', { exact: true })).toBeVisible({ timeout: 9500 });
    await expect(page.getByText('Reconnecting…')).toHaveCount(0);
    await expect.poll(() => row.streams.size).toBe(1);
    job.state = 'running';
    demo.publish(row, job);
    await expect(page.getByText('Running', { exact: true })).toBeVisible();
  } finally {
    held.resolve();
  }
});

test('retry recovery unsticks a stalled Chat page and catches up to newer messages', async ({ page }) => {
  const row = await create(page, 'paused-chat');
  const { snapshot } = row;
  const job = snapshot.jobs[0]!;
  const held = Promise.withResolvers<void>();
  await page.route('**/chat?before=*', async route => {
    await held.promise;
    await route.abort();
  }, { times: 1 });
  function append(text: string) {
    snapshot.chat.entries.push({ jobId: job.id, requestId: job.requestId, attempt: 1,
      sequence: ++snapshot.cursor, message: { kind: 'director', text } });
  }
  for (let index = 0; index < 60; index++) append('Catch up ' + index);
  const pending = page.waitForRequest('**/chat?before=*');
  demo.publish(row, job);
  await pending;
  append('Latest message');
  demo.publish(row, job);
  try {
    await expect(button(page, 'Retry Chat')).toBeVisible({ timeout: 8000 });
    await button(page, 'Retry Chat').click();
    await expect(page.getByText('Latest message')).toBeVisible();
    await expect(page.getByText(/^Catch up /)).toHaveCount(60);
  } finally {
    held.resolve();
  }
});

test('retry recovery keeps the local edit when a different tab approved the direction', async ({ page, context }) => {
  const row = await create(page, 'coedit');
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  const tab = await context.newPage();
  await tab.goto(page.url());
  await confirmBuild(tab);
  await expect(button(tab, 'Edit plan')).toBeVisible();
  demo.publish(row, row.snapshot.jobs[0]!);
  await button(page, 'Edit plan').click();
  await button(page, 'Edit').click();
  await expect(x).toHaveValue('62');
  await expect(page.getByText(/plan changed elsewhere/)).toBeVisible();
  await expect(button(page, 'Build Scene').first()).toBeDisabled();
  await button(page, 'Use saved plan').click();
  await expect(x).toHaveValue('60');
  await tab.close();
});

test('retry recovery hides other tabs after a revoked session loses its DELETE reply', async ({ page, context }) => {
  await create(page, 'revoked');
  await page.getByRole('link', { name: 'Scenaria Home' }).click();
  const project = page.getByText('Paint the sky for revoked');
  await expect(project).toBeVisible();
  const tab = await context.newPage();
  await tab.goto(url);
  await expect(button(tab, 'Sign out')).toBeVisible();
  await tab.route('**/session', async route => {
    if (route.request().method() !== 'DELETE') return route.continue();
    const response = await route.fetch();
    expect(response.status()).toBe(204);
    await route.abort();
  });
  await button(tab, 'Sign out').click();
  await expect(tab.getByText(/Could not verify sign-out/)).toBeVisible();
  await expect(project).toBeHidden({ timeout: 1500 });
  await expect(button(page, 'Sign in')).toBeVisible(writeTimeout);
  await tab.close();
});

const writeTimeout = { timeout: 8500 };

// Keep the browser waiting even after the server commits. Release only after
// checking recovery, so connection failures cannot stand in for timeouts.
async function holdReply(page: Page, path: string, method = 'POST') {
  const held = Promise.withResolvers<void>();
  const committed = Promise.withResolvers<void>();
  let count = 0;
  await page.route(path, async route => {
    if (route.request().method() !== method) return route.continue();
    count++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    committed.resolve();
    await held.promise;
    await route.fulfill({ response });
  });
  return { release: held.resolve, committed: committed.promise, count: () => count };
}

test('held sign-out reply clears private Home in another tab and offers reconnect', async ({ page, context }) => {
  await create(page, 'held-logout');
  await page.getByRole('link', { name: 'Scenaria Home' }).click();
  const project = page.getByText('Paint the sky for held-logout');
  await expect(project).toBeVisible();
  const tab = await context.newPage();
  await tab.goto(url);
  await expect(button(tab, 'Sign out')).toBeVisible();
  const reply = await holdReply(tab, '**/session', 'DELETE');
  try {
    await button(tab, 'Sign out').click();
    await reply.committed;
    await expect(project).toBeHidden({ timeout: 1500 });
    await expect(button(tab, 'Reconnect')).toBeEnabled(writeTimeout);
    await expect(button(page, 'Sign in')).toBeVisible();
    expect(reply.count()).toBe(1);
  } finally {
    reply.release();
    await tab.close();
  }
});

test('held draft reply keeps the saved correction and waits for explicit confirmation', async ({ page }) => {
  const row = await create(page, 'held-save');
  const reply = await holdReply(page, '**/concepts/draft');
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  try {
    await button(page, 'Edit').click();
    await x.fill('62');
    await confirmBuild(page);
    await reply.committed;
    await expect(button(page, 'Build Scene').first()).toBeEnabled(writeTimeout);
    await expect(x).toHaveValue('62');
    expect(row.concepts.current).toBeNull();
    await confirmBuild(page);
    await expect(button(page, 'Edit plan')).toBeVisible();
    expect(row.concepts.current!.frozen.approval.planRevision).toBe(2);
    expect(reply.count()).toBe(1);
  } finally {
    reply.release();
  }
});

test('held confirmation and cancellation replies release controls without replay', async ({ page }) => {
  const row = await create(page, 'held-build');
  row.buildEnabled = true;
  const approval = await holdReply(page, '**/confirm');
  const control = await holdReply(page, '**/control');
  try {
    await confirmBuild(page);
    await approval.committed;
    demo.publish(row, row.concepts.current!.job!);
    const cancel = button(page, 'Cancel job');
    await expect(cancel).toBeVisible();
    await expect(cancel).toBeEnabled(writeTimeout);
    await cancel.click();
    await control.committed;
    await expect(button(page, 'Edit plan')).toBeEnabled(writeTimeout);
    expect(row.concepts.current!.job!.state).toBe('cancelled');
    expect(row.snapshot.jobs).toHaveLength(2);
    expect(approval.count()).toBe(1);
    expect(control.count()).toBe(1);
  } finally {
    approval.release();
    control.release();
  }
});

test('reopened own approval preserves the newer offline correction without a false conflict', async ({ page }) => {
  const row = await create(page, 'own-approval');
  let offline = false;
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  await page.route('**/confirm', async route => {
    await route.fetch();
    offline = true;
    await route.abort();
  }, { times: 1 });
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await x.fill('63');
  offline = false;
  demo.publish(row, row.snapshot.jobs[0]!);
  await button(page, 'Edit plan').click();
  await button(page, 'Edit').click();
  await expect(x).toHaveValue('63');
  await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(63);
  expect(row.concepts.current!.frozen.approval.planRevision).toBe(4);
});

test('reopened approval in another tab unlocks a submitted direction after a failed refresh', async ({ page, context }) => {
  const row = await create(page, 'missed-reopen');
  await button(page, 'Explore variations').click();
  await button(page, 'Concept 2').click();
  let offline = true;
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await expect(button(page, 'Scene approved').first()).toBeDisabled();
  const tab = await context.newPage();
  await tab.goto(page.url());
  await button(tab, 'Edit plan').click();
  await expect(button(tab, 'Build Scene').first()).toBeEnabled();
  offline = false;
  demo.publish(row, row.snapshot.jobs[0]!);
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  await expect(button(page, 'Build Scene').first()).toBeEnabled();
  await button(page, 'Concept 2').click();
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('64');
  await expect(x).toHaveValue('64');
  await tab.close();
});

test('unanswered draft before commit leaves the correction editable without submitting again', async ({ page }) => {
  const row = await create(page, 'pending-draft');
  const held = Promise.withResolvers<void>();
  let writes = 0;
  await page.route('**/concepts/draft', async route => {
    writes++;
    await held.promise;
    await route.abort();
  });
  try {
    await button(page, 'Edit').click();
    const x = page.getByRole('spinbutton', { name: 'X', exact: true });
    await x.fill('62');
    await confirmBuild(page);
    await expect(page.getByText(/Could not submit/)).toBeVisible(writeTimeout);
    await expect(x).toHaveValue('62');
    await x.fill('63');
    await expect(x).toHaveValue('63');
    expect(writes).toBe(1);
    expect(row.concepts.current).toBeNull();
    expect(row.concepts.directions[0]!.plan.planRevision).toBe(1);
  } finally {
    held.resolve();
  }
});

test('unanswered variation and Edit plan replies recover without automatic resubmission', async ({ page }) => {
  const row = await create(page, 'held-variation');
  const variation = await holdReply(page, '**/jobs');
  const edit = await holdReply(page, '**/concepts/edit');
  try {
    const text = page.getByLabel('Variation request');
    await text.fill('Snow at dusk');
    await button(page, 'Send variation').click();
    await variation.committed;
    await expect(button(page, 'Concept 2')).toBeVisible();
    await expect(button(page, 'Send variation')).toBeEnabled(writeTimeout);
    await expect(text).toHaveValue('Snow at dusk');
    expect(row.snapshot.jobs).toHaveLength(2);
    expect(variation.count()).toBe(1);
    await confirmBuild(page);
    await button(page, 'Edit plan').click();
    await edit.committed;
    await expect(button(page, 'Edit plan')).toHaveCount(0, writeTimeout);
    await expect(button(page, 'Build Scene').first()).toBeEnabled();
    expect(edit.count()).toBe(1);
  } finally {
    variation.release();
    edit.release();
  }
});

for (const acknowledged of [true, false]) {
  const outcome = acknowledged ? 'unlocks a confirmed correction' : 'protects an unsaved change';
  test('direction identity ' + outcome + ' after two missed reopens', async ({ page, context }) => {
    const row = await create(page, acknowledged ? 'missed-correction' : 'missed-conflict');
    let offline = true;
    await page.route('**/concepts', route => offline ? route.abort() : route.continue());
    if (!acknowledged) await page.route('**/confirm', async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await button(page, 'Edit').click();
    const x = page.getByRole('spinbutton', { name: 'X', exact: true });
    await x.fill('62');
    await confirmBuild(page);
    if (acknowledged) await expect(button(page, 'Scene approved').first()).toBeDisabled();
    else {
      await expect(page.getByText(/Could not submit/)).toBeVisible();
      await x.fill('63');
    }
    const tab = await context.newPage();
    await tab.goto(page.url());
    await button(tab, 'Edit plan').click();
    await button(tab, 'Edit').click();
    await tab.getByRole('spinbutton', { name: 'X', exact: true }).fill('66');
    await confirmBuild(tab);
    await button(tab, 'Edit plan').click();
    await expect(button(tab, 'Build Scene').first()).toBeEnabled();
    expect(row.concepts.directions[0]!.plan.planRevision).toBe(5);
    offline = false;
    demo.publish(row, row.snapshot.jobs[0]!);
    await expect(page.getByText('Reconnecting…')).toHaveCount(0);
    if (!acknowledged) {
      await expect(page.getByText(/plan changed elsewhere/)).toBeVisible();
      await expect(x).toHaveValue('63');
      await expect(button(page, 'Build Scene').first()).toBeDisabled();
      await button(page, 'Use saved plan').click();
    }
    await expect(button(page, 'Build Scene').first()).toBeEnabled();
    await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
    await expect(button(page, 'Explore variations')).toBeEnabled();
    await expect(x).toHaveValue('66');
    await x.fill('65');
    await expect(x).toHaveValue('65');
    await tab.close();
  });
}

test('direction identity keeps a newer correction when another direction fails to confirm', async ({ page }) => {
  const row = await create(page, 'two-approvals');
  await button(page, 'Explore variations').click();
  await expect(button(page, 'Concept 2')).toBeVisible();
  let offline = false;
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  const attempts: string[] = [];
  await page.route('**/confirm', async route => {
    attempts.push(z.object({ conceptId: z.string() }).parse(route.request().postDataJSON()).conceptId);
    if (attempts.length === 1) {
      await route.fetch();
      offline = true;
      return route.abort();
    }
    return route.continue();
  });
  await button(page, 'Edit').click();
  const x = page.getByRole('spinbutton', { name: 'X', exact: true });
  await x.fill('62');
  await confirmBuild(page);
  await expect(page.getByText('Reconnecting…')).toBeVisible();
  await x.fill('63');
  await button(page, 'Concept 2').click();
  await confirmBuild(page);
  await expect(page.getByText(/Could not submit/)).toBeVisible();
  expect(attempts).toEqual(['painting-0', 'painting-1']);
  offline = false;
  demo.publish(row, row.snapshot.jobs[0]!);
  await button(page, 'Edit plan').click();
  await button(page, 'Edit').click();
  await expect(x).toHaveValue('63');
  await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
  await confirmBuild(page);
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(63);
  expect(attempts).toEqual(['painting-0', 'painting-1', 'painting-0']);
});

test('direction identity reuses the same confirmation ID after alternating directions', async ({ page }) => {
  await create(page, 'alternate-retry');
  await button(page, 'Explore variations').click();
  await expect(button(page, 'Concept 2')).toBeVisible();
  const requests: string[] = [];
  await page.route('**/confirm', route => {
    requests.push(z.object({ requestId: z.string() }).parse(route.request().postDataJSON()).requestId);
    return requests.length < 3 ? route.abort() : route.continue();
  });
  for (const direction of [1, 2, 1]) {
    await button(page, 'Concept ' + direction).click();
    await confirmBuild(page);
    await expect(button(page, 'Build Scene').first()).toBeEnabled();
  }
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(requests).toHaveLength(3);
  expect(requests[1]).not.toBe(requests[0]);
  expect(requests[2]).toBe(requests[0]);
});

test('direction identity recognizes an earlier timed-out save delivered during its replacement', async ({ page }) => {
  const row = await create(page, 'late-arrival');
  const held = Promise.withResolvers<void>();
  const writes: string[] = [];
  await page.route('**/concepts/draft', async route => {
    writes.push(route.request().postData()!);
    if (writes.length === 1) {
      await held.promise;
      return route.abort();
    }
    if (writes.length === 2) {
      // Deliver the earlier body upstream only after its client timed out and
      // the next save reached the proxy. Both were based on revision 1.
      const first = await route.fetch({ postData: writes[0]! });
      expect(first.ok()).toBe(true);
      const second = await route.fetch();
      expect(second.status()).toBe(409);
      return route.fulfill({ response: second });
    }
    return route.continue();
  });
  try {
    await button(page, 'Edit').click();
    const x = page.getByRole('spinbutton', { name: 'X', exact: true });
    await x.fill('62');
    await confirmBuild(page);
    await expect(page.getByText(/Could not submit/)).toBeVisible(writeTimeout);
    expect(row.concepts.directions[0]!.plan.planRevision).toBe(1);
    await x.fill('63');
    await confirmBuild(page);
    await expect(page.getByText(/Could not submit/)).toBeVisible();
    expect(row.concepts.directions[0]!.plan.grid.opening.x).toBe(62);
    await expect(x).toHaveValue('63');
    await expect(page.getByText(/plan changed elsewhere/)).toHaveCount(0);
    expect(row.concepts.current).toBeNull();
    await confirmBuild(page);
    await expect(button(page, 'Edit plan')).toBeVisible();
    expect(row.concepts.current!.frozen.approval.grid.opening.x).toBe(63);
    expect(writes.map(body => z.object({ plan: z.object({ planRevision: z.number() }) }).parse(JSON.parse(body)).plan.planRevision)).toEqual([1, 1, 2]);
  } finally {
    held.resolve();
  }
});

test('direction identity clears private Home if the signing-out tab closes during DELETE', async ({ page, context }) => {
  await create(page, 'closing');
  await page.getByRole('link', { name: 'Scenaria Home' }).click();
  const project = page.getByText('Paint the sky for closing');
  await expect(project).toBeVisible();
  const tab = await context.newPage();
  await tab.goto(url);
  await expect(button(tab, 'Sign out')).toBeVisible();
  const reply = await holdReply(tab, '**/session', 'DELETE');
  try {
    await button(tab, 'Sign out').click();
    await reply.committed;
    await tab.close({ runBeforeUnload: true });
    await expect(project).toBeHidden({ timeout: 1800 });
    await expect(button(page, 'Sign in')).toBeVisible(writeTimeout);
  } finally {
    reply.release();
  }
});

for (const close of [true, false]) {
  test('uncertain sign-out stays private through a late revocation after ' + (close ? 'close' : 'timeout'),
    async ({ page, context }) => {
      await page.goto(url);
      await signIn(page, close ? 'close-first' : 'timeout-first');
      await expect(page.getByText(/Your first project/)).toBeVisible();
      const prompt = page.getByLabel('Scene prompt');
      await prompt.fill('Private unsent prompt');
      const tab = await context.newPage();
      await tab.goto(url);
      await expect(button(tab, 'Sign out')).toBeVisible();
      const started = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      beforeSignOut = () => {
        started.resolve();
        return release.promise;
      };
      let reloads = 0;
      page.on('request', request => { if (request.url() === url + '/projects') reloads++; });
      try {
        await button(tab, 'Sign out').click();
        await started.promise;
        await expect(prompt).toBeHidden({ timeout: 1500 });
        const check = page.waitForResponse('**/session', writeTimeout);
        if (close) await tab.close({ runBeforeUnload: true });
        else await expect(button(tab, 'Reconnect')).toBeEnabled(writeTimeout);
        // The server still sees a valid session when the first check arrives.
        expect(z.object({ account: z.unknown() }).parse(await (await check).json()).account).toBeTruthy();
        release.resolve();
        await expect(button(page, 'Sign in')).toBeVisible();
        expect(reloads).toBe(0);
      } finally {
        release.resolve();
        beforeSignOut = undefined;
        if (!tab.isClosed()) await tab.close();
      }
    });
}

test('uncertain sign-out permits a verified return to the same unsent draft', async ({ page, context }) => {
  await page.goto(url);
  await signIn(page, 'still-valid');
  await expect(page.getByText(/Your first project/)).toBeVisible();
  const prompt = page.getByLabel('Scene prompt');
  await prompt.fill('Keep this draft');
  const tab = await context.newPage();
  await tab.goto(url);
  await expect(button(tab, 'Sign out')).toBeVisible();
  await tab.route('**/session', route => route.abort());
  await button(tab, 'Sign out').click();
  await expect(button(tab, 'Reconnect')).toBeEnabled();
  await expect(button(page, 'Continue session')).toBeEnabled(writeTimeout);
  await expect(prompt).toBeHidden();
  await button(page, 'Continue session').click();
  await expect(prompt).toBeVisible();
  await expect(prompt).toHaveValue('Keep this draft');
  await tab.close();
});

async function reopenWithFocusedGrid(page: Page, tab: Page, user: string, restoreColumns: boolean) {
  const row = await create(page, user);
  let offline = true;
  await page.route('**/concepts', route => offline ? route.abort() : route.continue());
  await page.route('**/confirm', async route => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await button(page, 'Edit').click();
  await page.getByRole('spinbutton', { name: 'X', exact: true }).fill('62');
  await confirmBuild(page);
  await expect(page.getByText(/Could not submit/)).toBeVisible();
  await tab.goto(page.url());
  const columns = page.getByRole('spinbutton', { name: 'Columns' });
  await columns.fill('6');
  if (restoreColumns) await columns.fill('5');
  await button(tab, 'Edit plan').click();
  await expect(button(tab, 'Build Scene').first()).toBeEnabled();
  const reopened = row.concepts.directions[0]!.plan;
  offline = false;
  demo.publish(row, row.snapshot.jobs[0]!);
  await expect(page.getByText('Reconnecting…')).toHaveCount(0);
  await expect(columns).toBeFocused();
  return { row, columns, reopened };
}

test('focused grid uses the reopened approval ID after a lost confirmation', async ({ page, context }) => {
  const tab = await context.newPage();
  const { row, columns, reopened } = await reopenWithFocusedGrid(page, tab, 'focused-grid', false);
  await columns.fill('7');
  const save = page.waitForResponse('**/draft');
  await confirmBuild(page);
  expect((await save).status()).toBe(200);
  await expect(button(page, 'Edit plan')).toBeVisible();
  expect(row.concepts.current!.frozen.approval).toMatchObject({
    approvalId: reopened.approvalId, planRevision: reopened.planRevision + 1, grid: { columns: 7, opening: { x: 62 } },
  });
  await tab.close();
});

for (const reopen of [false, true]) {
  const update = reopen ? 'second reopen' : 'draft save';
  test('focused grid follows the latest opening and symbols after a ' + update, async ({ page, context }) => {
    const tab = await context.newPage();
    const { row, columns } = await reopenWithFocusedGrid(page, tab, 'grid-' + Number(reopen), true);
    // The first edit matched the confirmed plan and retired without a blur.
    // Change the opening and shorten the symbol sequence in the other tab.
    await button(tab, 'Edit').click();
    await tab.getByRole('spinbutton', { name: 'Width', exact: true }).fill('160');
    await tab.getByRole('spinbutton', { name: 'X', exact: true }).fill('90');
    await tab.getByRole('spinbutton', { name: 'Columns' }).fill('4');
    if (!reopen) await tab.route('**/confirm', route => route.abort());
    await confirmBuild(tab);
    if (reopen) {
      await button(tab, 'Edit plan').click();
      await expect(button(tab, 'Build Scene').first()).toBeEnabled();
    } else await expect(tab.getByText(/Could not submit/)).toBeVisible();
    const latest = row.concepts.directions[0]!.plan;
    expect(latest.grid.symbols).toHaveLength(12);
    demo.publish(row, row.snapshot.jobs[0]!);
    await expect(columns).toHaveValue('4');
    await expect(columns).toBeFocused();
    await expect(page.getByRole('spinbutton', { name: 'X', exact: true })).toHaveValue('90');
    await columns.fill('7');
    await confirmBuild(page);
    await expect(button(page, 'Edit plan')).toBeVisible();
    const { symbols } = latest.grid;
    expect(row.concepts.current!.frozen.approval).toEqual({
      ...latest, planRevision: latest.planRevision + 1,
      grid: { ...latest.grid, columns: 7, symbols: [...symbols, ...symbols.slice(0, 9)] },
    });
    await tab.close();
  });
}

test('phone home keeps caption beside Generate concept on at most two lines with nothing cut off', async ({ page }) => {
  await page.goto(url);
  await signIn(page);
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
  for (const width of [390, 360, 320]) {
    await page.setViewportSize({ width, height: 844 });
    const generate = button(page, 'Generate concept');
    const caption = page.locator('.prompt-actions > span');
    const btnBox = (await generate.boundingBox())!;
    const capBox = (await caption.boundingBox())!;
    await expect(generate).toBeInViewport({ ratio: 1 });
    expect(btnBox.height, `button at ${width}px`).toBeLessThanOrEqual(45);
    expect(await generate.evaluate(node => getComputedStyle(node).opacity)).toBe('1');
    expect(capBox.height, `caption height at ${width}px`).toBeLessThanOrEqual(44);
    // As drawn, beside the button on two lines. At 320px that doesn't fit, so it takes a line of its own.
    if (width >= 360) {
      expect(capBox.x + capBox.width, `caption beside button at ${width}px`).toBeLessThanOrEqual(btnBox.x);
      expect(capBox.y, `caption row at ${width}px`).toBeLessThan(btnBox.y + btnBox.height);
    } else expect(capBox.y + capBox.height, `caption above button at ${width}px`).toBeLessThanOrEqual(btnBox.y);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow, `no overflow at ${width}px`).toBeLessThanOrEqual(0);
  }
});

test('home shows 3 skeleton rows without icons while loading, empty state, and wraps 64+ char names from 1440 to 320px', async ({ page }) => {
  const list = Promise.withResolvers<void>();
  await page.route('**/projects', async route => {
    await list.promise;
    await route.fulfill({ json: [] });
  });
  await page.goto(url);
  await signIn(page, 'm'.repeat(64), 'test');
  await expect(page.getByRole('status')).toHaveText('Connecting to Scenaria…');
  await expect(page.locator('.ui-skeleton-row')).toHaveCount(3);
  await expect(page.locator('.ui-skeleton-icon')).toHaveCount(0);
  list.resolve();
  await expect(page.locator('.ui-empty[data-align="start"]')).toBeVisible();
  await expect(page.getByText('Your first project will appear here.')).toBeVisible();

  await page.unroute('**/projects');
  await page.route('**/projects', route => route.fulfill({
    json: [
      { projectId: 'p1', sceneId: 's1', name: 'A'.repeat(68) },
      { projectId: 'p2', sceneId: 's2', name: 'Moonlit harbor lantern festival with gilded frames and glowing lanterns' },
    ],
  }));
  await page.reload();
  await expect(page.locator('.project-row')).toHaveCount(2);

  for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 1024 }, { width: 390, height: 844 }, { width: 360, height: 844 }, { width: 320, height: 640 }, { width: 640, height: 360 }]) {
    await page.setViewportSize(viewport);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    expect(overflow, `no horizontal overflow at ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(0);
    const signOut = button(page, 'Sign out');
    await expect(signOut).toBeInViewport({ ratio: 1 });
    expect(await signOut.evaluate(node => {
      const box = node.getBoundingClientRect();
      return node.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
    }), `Sign out uncovered at ${viewport.width}x${viewport.height}`).toBe(true);
    if (viewport.width === 390 || viewport.width === 360) {
      const bar = (await page.locator('.app-bar').boundingBox())!;
      expect(bar.height, `bar on one row at ${viewport.width}px`).toBeLessThanOrEqual(49);
      expect((await button(page, 'Tours').boundingBox())!.width, `Tours >= 44px at ${viewport.width}px`).toBeGreaterThanOrEqual(44);
    }
    if (viewport.width <= 390) {
      await page.keyboard.press('Tab');
      await signOut.focus();
      await expect(signOut).toHaveCSS('outline-offset', '-2px');
    }
  }
});
