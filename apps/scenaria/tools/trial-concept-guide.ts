// Compare flux-concept/v1 and flux-concept/v2 (with drawn grid guide) across 4 games x 3 seeds (24 paired images),
// optional 6 larger-opening (55%x58% vs 46%x49%) phone-width samples, and 3-way split evidence for the 3 new games.
// Trial/comparison tool only: never imported by the app, never runs in CI against a live GPU.
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { createComfyProvider } from '../../../libs/scenaria/provider/index.ts';
import { conceptGuideSpec, conceptGuideSvg, conceptInstructions, type ConceptGuideSpec } from '../../../libs/scenaria/provider/workflows.ts';
import { SplitMethod } from '../../../libs/scenaria/splits/index.ts';

export const ConceptGame = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  kind: z.enum(['baseline', 'new', 'new-bright']),
  prompt: z.string().min(1),
});
export type ConceptGame = z.infer<typeof ConceptGame>;

/** Four games: the pond baseline + three new made-up games (one bright). */
export const comparisonGames: readonly ConceptGame[] = [
  {
    id: 'pond',
    title: 'Garden Pond',
    kind: 'baseline',
    prompt: 'A quiet Japanese garden pond at dusk with a dark carved wooden frame and two glowing stone lanterns.',
  },
  {
    id: 'sunlit-reef',
    title: 'Sunlit Coral Reef',
    kind: 'new-bright',
    prompt: 'A bright sunlit tropical coral reef in vivid painted style with a pearl-inlaid frame, a cheerful sea turtle on the left and a treasure chest on the right.',
  },
  {
    id: 'clockwork-vault',
    title: 'Clockwork Observatory',
    kind: 'new',
    prompt: 'A twilight brass astronomical observatory with a riveted brass frame, a standing brass telescope on the left and an ornate astrolabe pedestal on the right.',
  },
  {
    id: 'ember-sanctum',
    title: 'Ember Sanctum',
    kind: 'new',
    prompt: 'A moody volcanic temple chamber with a basalt-and-gold frame, a glowing brazier on the left and a carved obsidian totem on the right.',
  },
];

export const comparisonSeeds = [26126101, 26126102, 26126103] as const;

export const startingGuide = conceptGuideSpec;
export const largerGuide: ConceptGuideSpec = Object.freeze({
  width: 1152,
  height: 672,
  frame: Object.freeze({ x: 243, y: 125, width: 666, height: 422 }),
  opening: Object.freeze({ x: 259, y: 141, width: 634, height: 390 }),
  columns: 5,
  rows: 3,
});

export type ConceptComparisonJob = {
  id: string;
  gameId: string;
  seed: number;
  version: 'v1' | 'v2';
  file: string;
  prompt: string;
  instructions: string;
};

export type LargeOpeningJob = {
  id: string;
  gameId: string;
  seed: number;
  opening: '46x49' | '55x58';
  file: string;
  prompt: string;
  instructions: string;
  guide: ConceptGuideSpec;
};

export type SplitEvidenceJob = {
  id: string;
  gameId: string;
  conceptFile: string;
  method: SplitMethod;
  outDir: string;
};

export type HumanJudgment = {
  boundedAllFourSides: 'yes' | 'no' | null;
  sidePiecesWholeAndClear: 'yes' | 'no' | null;
  look: 'good' | 'acceptable' | 'worse' | null;
  notes?: string;
};

export type ComparisonManifest = {
  dimensions: { width: number; height: number };
  games: readonly ConceptGame[];
  seeds: readonly number[];
  conceptJobs: ConceptComparisonJob[];
  largeOpeningJobs: LargeOpeningJob[];
  splitJobs: SplitEvidenceJob[];
  judgments: Record<string, HumanJudgment>;
  checksums: Record<string, string>;
};

export function planComparison({ includeLargeOpening = false } = {}): ComparisonManifest {
  const conceptJobs: ConceptComparisonJob[] = [];
  for (const game of comparisonGames) {
    for (const seed of comparisonSeeds) {
      for (const version of ['v1', 'v2'] as const) {
        const id = `${game.id}-${seed}-${version}`;
        conceptJobs.push({
          id,
          gameId: game.id,
          seed,
          version,
          file: `concepts/${id}.png`,
          prompt: game.prompt,
          instructions: conceptInstructions({ id: 'flux-concept', version }),
        });
      }
    }
  }

  const largeOpeningJobs: LargeOpeningJob[] = [];
  if (includeLargeOpening) {
    // 2 games x 3 seeds = 6 pairs (46%x49% starting vs 55%x58% larger opening).
    for (const game of comparisonGames.slice(0, 2)) {
      for (const seed of comparisonSeeds) {
        for (const [opening, guide] of [['46x49', startingGuide], ['55x58', largerGuide]] as const) {
          const id = `${game.id}-${seed}-${opening}`;
          largeOpeningJobs.push({
            id,
            gameId: game.id,
            seed,
            opening,
            file: `large-opening/${id}.png`,
            prompt: game.prompt,
            instructions: conceptInstructions({ id: 'flux-concept', version: 'v2' }),
            guide,
          });
        }
      }
    }
  }

  const splitJobs: SplitEvidenceJob[] = [];
  for (const game of comparisonGames.filter(g => g.kind !== 'baseline')) {
    const seed = comparisonSeeds[0];
    for (const method of SplitMethod.options) {
      splitJobs.push({
        id: `${game.id}-${seed}-${method}`,
        gameId: game.id,
        conceptFile: `concepts/${game.id}-${seed}-v2.png`,
        method,
        outDir: `splits/${game.id}/${method}`,
      });
    }
  }

  const judgments = Object.fromEntries(conceptJobs.map((job): [string, HumanJudgment] => [
    job.id,
    { boundedAllFourSides: null, sidePiecesWholeAndClear: null, look: null },
  ]));

  return {
    dimensions: { width: startingGuide.width, height: startingGuide.height },
    games: comparisonGames,
    seeds: [...comparisonSeeds],
    conceptJobs,
    largeOpeningJobs,
    splitJobs,
    judgments,
    checksums: {},
  };
}

export function sha256Hex(bytes: Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

export function renderComparisonHtml(manifest: ComparisonManifest) {
  const pairs = manifest.games.flatMap(game => manifest.seeds.map(seed => ({
    game,
    seed,
    v1: manifest.conceptJobs.find(j => j.gameId === game.id && j.seed === seed && j.version === 'v1')!,
    v2: manifest.conceptJobs.find(j => j.gameId === game.id && j.seed === seed && j.version === 'v2')!,
  })));

  const largePairs = manifest.largeOpeningJobs.length
    ? manifest.games.flatMap(game => manifest.seeds.map(seed => {
        const start = manifest.largeOpeningJobs.find(j => j.gameId === game.id && j.seed === seed && j.opening === '46x49');
        const large = manifest.largeOpeningJobs.find(j => j.gameId === game.id && j.seed === seed && j.opening === '55x58');
        return start && large ? { game, seed, start, large } : null;
      }).filter((x): x is NonNullable<typeof x> => x !== null))
    : [];

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>Scenaria Slice 2a — Concept Guide Comparison</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; background: #14161a; color: #eceef2; }
  h1, h2, h3 { margin: 0 0 12px; }
  .note { color: #a7b0be; margin-bottom: 20px; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 28px; padding: 16px; border: 1px solid #2c313c; border-radius: 8px; background: #1b1e24; }
  .card img { width: 100%; height: auto; display: block; border-radius: 4px; background: #0c0d10; }
  .judgments { display: grid; gap: 6px; margin-top: 10px; font-size: 13px; }
  .judgments label { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
  .phone-row { display: flex; flex-wrap: wrap; gap: 20px; margin-top: 12px; }
  .phone-upright { width: 390px; border: 2px solid #495060; border-radius: 16px; padding: 10px; background: #0d0f13; }
  .phone-sideways { width: 672px; height: 390px; border: 2px solid #495060; border-radius: 16px; padding: 10px; background: #0d0f13; display: flex; align-items: center; }
  .phone-upright img, .phone-sideways img { width: 100%; height: auto; max-height: 100%; object-fit: contain; }
  .splits { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 24px; }
  .split-card { padding: 12px; border: 1px solid #2c313c; border-radius: 6px; background: #1b1e24; }
  button { padding: 8px 14px; border-radius: 6px; border: 1px solid #495060; background: #262b34; color: #eceef2; cursor: pointer; }
</style>
</head>
<body>
  <h1>Slice 2a: Concept Grid Guide Comparison (24 Paired Images)</h1>
  <p class="note">Separate human judgments per picture: (1) reels bounded on all four sides, (2) both side pieces whole and clear, (3) look (ornament, mood, board fit). Gate: v2 bounds reels in &ge; 11/12 and more than v1, side pieces whole at least as often, look not worse in any game.</p>
  <button type="button" id="export-btn">Export Judgments JSON</button>
  <pre id="export-out" hidden></pre>

  <h2>Paired Concepts (v1 vs v2)</h2>
  ${pairs.map(({ game, seed, v1, v2 }) => `
  <section class="pair" data-game="${escapeHtml(game.id)}" data-seed="${seed}">
    <div class="card">
      <h3>${escapeHtml(game.title)} · Seed ${seed} · v1 (words only)</h3>
      <img src="${escapeHtml(v1.file)}" alt="${escapeHtml(v1.id)}" />
      <div class="judgments" data-job="${escapeHtml(v1.id)}">
        <label>Reels bounded (4 sides) <select data-field="boundedAllFourSides"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Both side pieces whole &amp; clear <select data-field="sidePiecesWholeAndClear"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Look (ornament, mood, board fit) <select data-field="look"><option value="">--</option><option value="good">Good</option><option value="acceptable">Acceptable</option><option value="worse">Worse</option></select></label>
      </div>
    </div>
    <div class="card">
      <h3>${escapeHtml(game.title)} · Seed ${seed} · v2 (drawn guide)</h3>
      <img src="${escapeHtml(v2.file)}" alt="${escapeHtml(v2.id)}" />
      <div class="judgments" data-job="${escapeHtml(v2.id)}">
        <label>Reels bounded (4 sides) <select data-field="boundedAllFourSides"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Both side pieces whole &amp; clear <select data-field="sidePiecesWholeAndClear"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Look (ornament, mood, board fit) <select data-field="look"><option value="">--</option><option value="good">Good</option><option value="acceptable">Acceptable</option><option value="worse">Worse</option></select></label>
      </div>
    </div>
  </section>`).join('')}

  <h2>Split Evidence (3 New Games &times; 3 Methods)</h2>
  <div class="splits">
    ${manifest.splitJobs.map(s => `
    <div class="split-card">
      <strong>${escapeHtml(s.gameId)} · ${escapeHtml(s.method)}</strong>
      <p class="note">Source: ${escapeHtml(s.conceptFile)}<br/>Output: ${escapeHtml(s.outDir)}</p>
    </div>`).join('')}
  </div>

  ${largePairs.length ? `
  <h2>Optional Larger-Opening Samples (46%&times;49% vs 55%&times;58%, outside merge gate)</h2>
  ${largePairs.map(({ game, seed, start, large }) => `
  <section class="pair">
    <div class="card">
      <h3>${escapeHtml(game.title)} · Seed ${seed} · 46%&times;49% (starting)</h3>
      <div class="phone-row">
        <div class="phone-upright"><strong>390px upright phone</strong><img src="${escapeHtml(start.file)}" alt="${escapeHtml(start.id)} upright" /></div>
        <div class="phone-sideways"><strong>390px sideways phone</strong><img src="${escapeHtml(start.file)}" alt="${escapeHtml(start.id)} sideways" /></div>
      </div>
    </div>
    <div class="card">
      <h3>${escapeHtml(game.title)} · Seed ${seed} · 55%&times;58% (larger opening)</h3>
      <div class="phone-row">
        <div class="phone-upright"><strong>390px upright phone</strong><img src="${escapeHtml(large.file)}" alt="${escapeHtml(large.id)} upright" /></div>
        <div class="phone-sideways"><strong>390px sideways phone</strong><img src="${escapeHtml(large.file)}" alt="${escapeHtml(large.id)} sideways" /></div>
      </div>
    </div>
  </section>`).join('')}` : ''}

  <script>
    const key = 'scenaria-slice-2a-judgments';
    const saved = JSON.parse(localStorage.getItem(key) || '{}');
    document.querySelectorAll('.judgments').forEach(box => {
      const id = box.dataset.job;
      box.querySelectorAll('select').forEach(sel => {
        const field = sel.dataset.field;
        if (saved[id]?.[field]) sel.value = saved[id][field];
        sel.addEventListener('change', () => {
          saved[id] = saved[id] || {};
          saved[id][field] = sel.value || null;
          localStorage.setItem(key, JSON.stringify(saved));
        });
      });
    });
    document.getElementById('export-btn').addEventListener('click', () => {
      const out = document.getElementById('export-out');
      out.hidden = false;
      out.textContent = JSON.stringify(saved, null, 2);
    });
  </script>
</body>
</html>`;
}

export async function writeComparisonBundle(outDir: string, manifest: ComparisonManifest) {
  await mkdir(outDir, { recursive: true });
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
  await writeFile(join(outDir, 'index.html'), renderComparisonHtml(manifest));
  const lines = Object.entries(manifest.checksums)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([file, hash]) => `${hash}  ${file}`);
  await writeFile(join(outDir, 'SHA256.txt'), lines.join('\n') + (lines.length ? '\n' : ''));
}

if (import.meta.url === new URL(process.argv[1]!, 'file:').href) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: 'out/concept-guide-comparison' },
      origin: { type: 'string' },
      'large-opening': { type: 'boolean', default: false },
      'plan-only': { type: 'boolean', default: false },
    },
  });
  const manifest = planComparison({ includeLargeOpening: values['large-opening'] });
  if (values['plan-only'] || !values.origin) {
    await writeComparisonBundle(values.out, manifest);
    console.log(`Prepared comparison plan (${manifest.conceptJobs.length} concept jobs, ${manifest.largeOpeningJobs.length} large-opening jobs, ${manifest.splitJobs.length} split jobs) in ${values.out}`);
  } else {
    const provider = createComfyProvider(values.origin);
    await mkdir(join(values.out, 'concepts'), { recursive: true });
    for (const job of manifest.conceptJobs) {
      const { png } = await provider.runWithProvenance({
        requestId: job.id,
        workflow: { id: 'flux-concept', version: job.version },
        seed: job.seed,
        operation: {
          kind: 'concept',
          dimensions: manifest.dimensions,
          prompt: job.prompt,
          instructions: job.instructions,
          references: [],
        },
      }, new AbortController().signal);
      if (png) {
        await writeFile(join(values.out, job.file), png);
        manifest.checksums[job.file] = sha256Hex(png);
      }
    }
    if (manifest.largeOpeningJobs.length) {
      await mkdir(join(values.out, 'large-opening'), { recursive: true });
      const guideSvg = conceptGuideSvg(largerGuide);
      const guidePng = await sharp(Buffer.from(guideSvg)).png().toBuffer();
      await writeFile(join(values.out, 'large-opening', 'guide-55x58.png'), guidePng);
      manifest.checksums['large-opening/guide-55x58.png'] = sha256Hex(guidePng);
    }
    await writeComparisonBundle(values.out, manifest);
  }
}
