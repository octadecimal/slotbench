import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import sharp from 'sharp';
import { assets, icons, masters, renderIcon } from '../tools/generate-icons.mjs';

test('the published SVG matches the approved small master', async () => {
  assert.deepEqual(await readFile(new URL('scenaria-icon.svg', assets)), await readFile(new URL('dusk-small.svg', masters)));
});

for (const icon of icons) {
  test(`${icon.name} is a ${icon.size}px PNG generated from ${icon.master}`, async () => {
    const published = sharp(await readFile(new URL(icon.name, assets)));
    const { width, height, format } = await published.metadata();
    assert.deepEqual({ width, height, format }, { width: icon.size, height: icon.size, format: 'png' });
    const actual = await published.ensureAlpha().raw().toBuffer();
    const expected = await renderIcon(icon).ensureAlpha().raw().toBuffer();
    // Anti-aliasing can vary slightly across libvips builds.
    const maxChannelDelta = 3;
    assert.ok(actual.every((channel, i) => Math.abs(channel - expected[i]) <= maxChannelDelta),
      `Regenerate ${icon.name} with node tools/generate-icons.mjs`);
    if (icon.master === 'dusk-bleed.svg') {
      assert.equal((await published.stats()).isOpaque, true);
    }
  });
}
