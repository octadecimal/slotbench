import assert from 'node:assert/strict';
import { mkdtempDisposableSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { planComparison, renderComparisonHtml, sha256Hex, writeComparisonBundle } from '../tools/trial-concept-guide.ts';

void test('comparison tool plans 24 paired images, 3 separate judgments, 3x3 split evidence, and optional 6 larger-opening samples', async () => {
  const manifest = planComparison({ includeLargeOpening: true });
  assert.equal(manifest.games.length, 4);
  assert.equal(manifest.games.filter(g => g.kind === 'baseline').length, 1);
  assert.equal(manifest.games.filter(g => g.kind === 'new-bright').length, 1);
  assert.equal(manifest.seeds.length, 3);
  assert.equal(manifest.conceptJobs.length, 24);
  assert.equal(manifest.conceptJobs.filter(j => j.version === 'v1').length, 12);
  assert.equal(manifest.conceptJobs.filter(j => j.version === 'v2').length, 12);

  // Separate human judgments for every picture.
  assert.equal(Object.keys(manifest.judgments).length, 24);
  for (const j of Object.values(manifest.judgments)) {
    assert.deepEqual(Object.keys(j).sort(), ['boundedAllFourSides', 'look', 'sidePiecesWholeAndClear']);
  }

  // Split evidence: 3 new games x 3 split methods = 9 split jobs.
  assert.equal(manifest.splitJobs.length, 9);

  // Optional 6 larger-opening pairs (12 images: 6 at 46%x49%, 6 at 55%x58%).
  assert.equal(manifest.largeOpeningJobs.length, 12);

  manifest.checksums['concepts/pond-26126101-v2.png'] = sha256Hex(Buffer.from('sample'));
  const dir = mkdtempDisposableSync(join(tmpdir(), 'scenaria-guide-tool-'));
  try {
    await writeComparisonBundle(dir.path, manifest);
    const html = readFileSync(join(dir.path, 'index.html'), 'utf8');
    assert.match(html, /390px upright phone/);
    assert.match(html, /390px sideways phone/);
    assert.match(html, /Reels bounded \(4 sides\)/);
    assert.match(html, /Both side pieces whole &amp; clear/);
    assert.match(html, /Look \(ornament, mood, board fit\)/);
    const shaFile = readFileSync(join(dir.path, 'SHA256.txt'), 'utf8');
    assert.match(shaFile, /concepts\/pond-26126101-v2\.png/);
    assert.equal(html, renderComparisonHtml(manifest));
  } finally {
    dir.remove();
  }
});
