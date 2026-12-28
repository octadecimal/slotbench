import { expect, test, type Page } from '@playwright/test';

import { homePreview } from '../home-preview.ts';

const slides = [
  { tab: 'Prompt', title: 'Describe the scene' },
  { tab: 'Concept', title: 'Approve a painted direction' },
  { tab: 'Layers', title: 'Built in layers you can edit' },
  { tab: 'Arrange', title: 'Move a prop, keep the scenery' },
  { tab: 'Refine', title: 'Refine one prop by prompt' },
] as const;
const cycle = 5200;

let demo: Awaited<ReturnType<typeof homePreview>>;
let url: string;
test.beforeAll(async () => {
  demo = await homePreview(0);
  url = demo.server.resolvedUrls!.local[0]!;
});
test.afterAll(async () => { await demo?.server.close(); });

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const carousel = (page: Page) => page.getByRole('region', { name: 'Scenaria feature highlights' });
const tab = (page: Page, index: number) => page.getByRole('tab').nth(index);

async function open(page: Page, width = 1440, height = 900) {
  await page.setViewportSize({ width, height });
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  await expect(carousel(page)).toBeVisible();
}

async function expectSlide(page: Page, index: number) {
  await expect(page.getByRole('tab', { selected: true })).toHaveText(new RegExp(slides[index]!.tab));
  await expect(page.locator('.car-caption')).toContainText(slides[index]!.title);
}

async function box(page: Page, selector: string) {
  return (await page.locator(selector).boundingBox())!;
}

// Freeze time on a slide with its whole cycle ahead and the pointer elsewhere.
async function freeze(page: Page, index = 0) {
  await page.clock.install();
  await open(page);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  await tab(page, index).click();
  await page.mouse.move(5, 5);
  await expect(carousel(page)).toHaveAttribute('data-paused', 'false');
}

test('sign-in page places the form beside the carousel and stacks them on narrow screens', async ({ page }) => {
  await open(page);
  const top = await box(page, '.sign-in-top');
  const brand = await box(page, '.sign-in-top .brand img');
  let panel = await box(page, '.sign-in-panel');
  let feature = await box(page, '.sign-in-carousel');
  expect(top).toMatchObject({ y: 0, width: 1440, height: 48 });
  expect(brand).toMatchObject({ x: 200, width: 22, height: 22 });
  expect(panel).toMatchObject({ x: 200, width: 400 });
  expect(feature.x).toBeCloseTo(656, 0);
  expect(feature.width).toBeCloseTo(584, 0);
  // Both columns share one vertical center.
  expect(panel.y + panel.height / 2).toBeCloseTo(feature.y + feature.height / 2, 0);
  expect((await page.getByLabel('Username').boundingBox())!.height).toBe(44);
  expect((await button(page, 'Sign in').boundingBox())!.height).toBe(44);
  expect(await box(page, '.sign-in-backdrop')).toMatchObject({ y: 680, width: 1440, height: 220 });

  await page.setViewportSize({ width: 900, height: 1200 });
  panel = await box(page, '.sign-in-panel');
  feature = await box(page, '.sign-in-carousel');
  expect(panel).toMatchObject({ x: 158, width: 584 });
  expect(feature).toMatchObject({ x: 158, width: 584 });
  expect(feature.y).toBeCloseTo(panel.y + panel.height + 20, 0);

  await page.setViewportSize({ width: 390, height: 844 });
  panel = await box(page, '.sign-in-panel');
  feature = await box(page, '.sign-in-carousel');
  expect(await box(page, '.sign-in-top')).toMatchObject({ height: 52 });
  expect(panel).toMatchObject({ x: 14, y: 66, width: 362 });
  expect(feature).toMatchObject({ x: 14, width: 362 });
  // The dusk scenery runs along the bottom, with its sun in view below the carousel.
  const backdrop = await box(page, '.sign-in-backdrop');
  const sun = await box(page, '.sign-in-backdrop circle');
  expect(backdrop).toMatchObject({ x: 0, width: 390, height: 160 });
  expect(backdrop.y + backdrop.height).toBeCloseTo(await page.evaluate(() => document.documentElement.scrollHeight), 0);
  expect(sun.x).toBeGreaterThan(0);
  expect(sun.x + sun.width).toBeLessThan(390);
  expect(sun.y + sun.height / 2).toBeGreaterThan(feature.y + feature.height);
  expect((await tab(page, 0).boundingBox())!.height).toBe(44);
});

test('sign-in page names the product and closes with the copyright line', async ({ page }) => {
  await open(page);
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Scenaria', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Scenaria Home' })).toBeVisible();
  await expect(page.getByRole('contentinfo')).toHaveText('© 2026 Dylan Heyes');
  await expect(page.getByText('Open your projects or start a new scene.')).toBeVisible();
});

test('carousel rows keep their text on one line and apart in the shipped typeface', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  expect(await page.evaluate(() => [...document.fonts].some(font =>
    font.family.includes('Inter') && font.status === 'loaded'))).toBe(true);
  for (const width of [390, 768, 961, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const [index, slide] of slides.entries()) {
      await tab(page, index).click();
      const faults = await page.locator('.car-slide.on :is(.scn-field, .scn-layers li, .scn-button, .scn-pill)')
        .evaluateAll(rows => rows.filter(row => row.checkVisibility()).flatMap(row => {
          const box = row.getBoundingClientRect();
          const parts = [...row.childNodes].flatMap(node => {
            if (!node.textContent?.trim()) return [];
            const range = document.createRange();
            range.selectNodeContents(node);
            return [range.getBoundingClientRect()];
          }).sort((a, b) => a.left - b.left);
          const fits = parts.every((part, at) => part.height < 20 && part.left >= box.left && part.right <= box.right
            && part.left - (parts[at - 1]?.right ?? -Infinity) >= 3);
          return fits ? [] : [row.textContent];
        }));
      expect(faults, `${slide.tab} at ${width}px`).toEqual([]);
      // Two layers and three measurements. Phones hide this column.
      if (slide.tab === 'Arrange' && width > 640) await expect(page.locator('.car-slide.on .scn-field')).toHaveCount(5);
    }
  }
});

test('sign-in page never scrolls sideways and stays reachable on small screens', async ({ page }) => {
  await open(page, 320, 568);
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
  for (let index = 0; index < slides.length; index++) {
    await tab(page, index).click();
    await expectSlide(page, index);
    expect(await fits(), slides[index]!.tab).toBe(true);
    const clipped = await page.getByRole('tab').evaluateAll(tabs => tabs.filter(tab => tab.scrollWidth > tab.clientWidth).length);
    expect(clipped).toBe(0);
  }
  await page.getByRole('contentinfo').scrollIntoViewIfNeeded();
  await expect(page.getByRole('contentinfo')).toBeInViewport();
  for (const [width, height] of [[641, 480], [960, 600], [961, 480], [2560, 1080]] as const) {
    await page.setViewportSize({ width, height });
    expect(await fits(), String(width)).toBe(true);
    await button(page, 'Sign in').scrollIntoViewIfNeeded();
    await expect(button(page, 'Sign in')).toBeInViewport({ ratio: 1 });
  }
});

test('carousel keeps its tab strip and scenes in place on every slide', async ({ page }) => {
  await open(page, 320, 1000);
  for (const width of [320, 335, 350, 365, 390, 430, 641, 961]) {
    await page.setViewportSize({ width, height: 1000 });
    const strips = new Set<number>();
    for (let index = 0; index < slides.length; index++) {
      await tab(page, index).click();
      await expectSlide(page, index);
      strips.add((await page.getByRole('tablist').boundingBox())!.y);
      // Scenes keep a margin inside the stage. The prompt scene fills it.
      if (index) expect(await page.locator('.car-slide.on > *').evaluate(scene => {
        // The slide fills the stage and carries its entry transition with it.
        const stage = scene.parentElement!.getBoundingClientRect();
        const boxes = [...scene.children].map(child => child.getBoundingClientRect()).filter(box => box.height);
        return Math.min(...boxes.flatMap(box => [box.top - stage.top, stage.bottom - box.bottom]));
      }), slides[index]!.tab + ' at ' + width).toBeGreaterThanOrEqual(10);
    }
    expect([...strips], 'at ' + width).toHaveLength(1);
  }
});

test('carousel exposes one tab panel and selects by click and Arrow, Home and End keys', async ({ page }) => {
  await open(page);
  await expect(carousel(page)).toHaveAttribute('aria-roledescription', 'carousel');
  await expect(page.getByRole('tablist', { name: 'Feature highlights' })).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(5);
  await expect(page.locator('.car-stage')).toHaveAttribute('aria-hidden', 'true');
  const panel = page.getByRole('tabpanel');
  for (let index = 0; index < slides.length; index++) {
    await tab(page, index).click();
    await expectSlide(page, index);
    await expect(tab(page, index)).toHaveAttribute('aria-controls', (await panel.getAttribute('id'))!);
    await expect(panel).toHaveAttribute('aria-labelledby', (await tab(page, index).getAttribute('id'))!);
    await expect(page.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
    await expect(tab(page, index)).toHaveAttribute('tabindex', '0');
    await expect(page.locator('.car-slide.on')).toHaveAttribute('data-slide', String(index));
  }
  // The visitor chose this slide, so its caption is announced.
  await expect(page.locator('.car-caption')).toHaveAttribute('aria-live', 'polite');
  for (const [key, index] of [['ArrowRight', 0], ['ArrowLeft', 4], ['Home', 0], ['ArrowRight', 1], ['End', 4]] as const) {
    await page.keyboard.press(key);
    await expect(tab(page, index)).toBeFocused();
    await expectSlide(page, index);
  }
});

test('carousel advances every 5.2 seconds, wraps and replays each scene without announcing it', async ({ page }) => {
  await freeze(page, 4);
  await page.clock.runFor(cycle - 1);
  await expectSlide(page, 4);
  const first = await page.locator('.car-slide[data-slide="0"] > *').elementHandle();
  await page.clock.runFor(1);
  await expectSlide(page, 0);
  await expect(page.locator('.car-caption')).toHaveAttribute('aria-live', 'off');
  expect(await first.evaluate(scene => scene.isConnected)).toBe(false);
  await page.clock.runFor(cycle);
  await expectSlide(page, 1);
});

test('carousel keeps the outgoing scene playing through the fade and replays it on return', async ({ page }) => {
  await open(page);
  const layers = page.locator('.car-slide[data-slide="2"]');
  const arrange = page.locator('.car-slide[data-slide="3"]');
  const idle = await arrange.locator(':scope > *').elementHandle();
  await tab(page, 2).click();
  await expect(layers).toHaveCSS('opacity', '1');
  const sway = await layers.locator('.scn-sway').elementHandle();
  const animations = () => sway.evaluate(node => node.getAnimations().map(animation => animation.playState));
  expect(await animations()).toEqual(['running']);

  await tab(page, 3).click();
  expect(await sway.evaluate(node => node.isConnected)).toBe(true);
  expect(await animations()).toEqual(['running']);
  expect(await idle.evaluate(node => node.isConnected)).toBe(false);
  // Once the fade ends, a still copy waits for the slide's next turn.
  await expect.poll(() => sway.evaluate(node => node.isConnected)).toBe(false);
  const waiting = await layers.locator('.scn-sway').elementHandle();
  expect(await waiting.evaluate(node => node.getAnimations().length)).toBe(0);

  await tab(page, 2).click();
  expect(await waiting.evaluate(node => node.isConnected)).toBe(false);
  expect(await layers.locator('.scn-sway').evaluate(node => node.getAnimations().length)).toBe(1);
  await expectSlide(page, 2);
  await expect(layers).toHaveCSS('opacity', '1');

  await tab(page, 3).click();
  await tab(page, 4).click();
  expect(await layers.evaluate(node => getComputedStyle(node).opacity)).toBe('0');
  await expectSlide(page, 4);
});

test('carousel pause stops playback until the visitor plays it again', async ({ page }) => {
  await freeze(page);
  await page.clock.runFor(2000);
  await button(page, 'Pause carousel').click();
  await page.mouse.move(5, 5);
  await expect(carousel(page)).toHaveAttribute('data-stopped', 'true');
  await page.clock.runFor(cycle * 3);
  await expectSlide(page, 0);
  await button(page, 'Play carousel').click();
  // Playing again starts the slide over, even with the pointer on the button.
  await expect(carousel(page)).toHaveAttribute('data-paused', 'false');
  await page.clock.runFor(cycle - 1);
  await expectSlide(page, 0);
  await page.clock.runFor(1);
  await expectSlide(page, 1);
});

test('carousel waits while hovered or keyboard focused and resumes with the time left', async ({ page }) => {
  await freeze(page);
  await page.clock.runFor(3000);
  await page.locator('.car-stage').hover();
  await expect(carousel(page)).toHaveAttribute('data-paused', 'true');
  await expect(carousel(page)).toHaveAttribute('data-stopped', 'false');
  await page.clock.runFor(cycle * 2);
  await expectSlide(page, 0);
  await page.mouse.move(5, 5);
  await expect(carousel(page)).toHaveAttribute('data-paused', 'false');
  await page.clock.runFor(1000);
  await expectSlide(page, 0);

  await button(page, 'Sign in').focus();
  await page.keyboard.press('Tab');
  await expect(button(page, 'Pause carousel')).toBeFocused();
  await expect(carousel(page)).toHaveAttribute('data-paused', 'true');
  await page.clock.runFor(cycle * 2);
  await expectSlide(page, 0);
  await page.keyboard.press('Shift+Tab');
  await expect(carousel(page)).toHaveAttribute('data-paused', 'false');
  await page.clock.runFor(1199);
  await expectSlide(page, 0);
  await page.clock.runFor(1);
  await expectSlide(page, 1);
});

test('carousel stops in a hidden tab and restarts its slide on return', async ({ page }) => {
  await freeze(page);
  await page.clock.runFor(4000);
  const visibility = (hidden: boolean) => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
  await visibility(true);
  await expect(carousel(page)).toHaveAttribute('data-paused', 'true');
  await page.clock.runFor(cycle * 2);
  await expectSlide(page, 0);
  await visibility(false);
  await expect(carousel(page)).toHaveAttribute('data-paused', 'false');
  await page.clock.runFor(cycle - 1);
  await expectSlide(page, 0);
  await page.clock.runFor(1);
  await expectSlide(page, 1);
});

test('carousel honors reduced motion, explains the disabled control and still changes slides', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  await open(page);
  const play = button(page, 'Play carousel');
  await expect(play).toBeDisabled();
  await expect(play).toHaveAccessibleDescription('Playback is disabled because reduced motion is enabled.');
  await page.clock.runFor(cycle * 2);
  await expectSlide(page, 0);
  for (let index = 0; index < slides.length; index++) {
    await tab(page, index).click();
    await expectSlide(page, index);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await expect(page.locator('.car-slide.on')).toHaveCSS('opacity', '1');
  }
  await page.mouse.move(5, 5);
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(button(page, 'Pause carousel')).toBeEnabled();
  await expect(carousel(page)).toHaveAttribute('data-paused', 'false');
  await expect.poll(() => page.evaluate(() => document.getAnimations().length)).toBeGreaterThan(0);
  await page.clock.runFor(cycle - 1);
  await expectSlide(page, 4);
  await page.clock.runFor(1);
  await expectSlide(page, 0);
});

test('reduced motion styles stop the form and generated content without script', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.route('**/SignInCarousel-*', route => route.abort());
  await page.goto(url);
  await expect(page.locator('.sign-in-layout > *')).toHaveCount(1);
  await expect(page.getByLabel('Username')).toHaveCSS('transition-property', 'none');
  await expect(button(page, 'Sign in')).toHaveCSS('transition-property', 'none');

  await page.unrouteAll();
  await page.reload();
  await expect(carousel(page)).toBeVisible();
  // Play the scene in markup alone, as if the script had missed the preference.
  const animated = await page.locator('.car-slide.on').evaluate(slide => {
    slide.classList.add('play');
    const letter = slide.querySelector('.scn-composer i')!;
    return [getComputedStyle(letter).animationName, getComputedStyle(letter, '::after').animationName];
  });
  expect(animated).toEqual(['none', 'none']);
});

test('sign-in works from the phone layout after a rejected password', async ({ page }) => {
  await open(page, 390, 844);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('wrong');
  await page.getByLabel('Password').press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Check your username and password.');
  await expect(page.getByLabel('Password')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByLabel('Password')).toHaveAccessibleDescription('Check your username and password.');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
  await expect(carousel(page)).toHaveCount(0);
});

test('sign-in works without the carousel and signed-in visits never load it', async ({ page }) => {
  let loads = 0;
  await page.route('**/SignInCarousel-*', route => { loads++; return route.abort(); });
  await page.goto(url);
  await expect(button(page, 'Sign in')).toBeVisible();
  await expect.poll(() => loads).toBeGreaterThan(0);
  await expect(page.locator('.sign-in-layout > *')).toHaveCount(1);
  await page.getByLabel('Username').fill('artist');
  await page.getByLabel('Password').fill('test');
  await button(page, 'Sign in').click();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
  loads = 0;
  await page.reload();
  await expect(page.getByLabel('Scene prompt')).toBeVisible();
  expect(loads).toBe(0);
});
