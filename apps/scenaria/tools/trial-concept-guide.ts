// Compare flux-concept/v1 and flux-concept/v2 (with drawn grid guide) across 4 games x 3 seeds (24 paired images),
// optional 6 larger-opening (55%x58% vs 46%x49%) phone-width samples, and 3-way split evidence for the 3 new games.
// Trial/comparison tool only: never imported by the app, never runs in CI against a live GPU.
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { readDirection } from '../worker/directions.ts';
import { removalWords } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { type Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import { OperationInput, type Dimensions, type Region } from '../../../libs/scenaria/contracts/index.ts';
import { createComfyProvider, ProviderError, ReelAreaRefused, selectLayerWorkflow } from '../../../libs/scenaria/provider/index.ts';
import { conceptGuideSpec, conceptInstructions, type ConceptGuideSpec } from '../../../libs/scenaria/provider/workflows.ts';
import { composite, gridSprites, provisionalSymbols, type Sprite } from '../../../libs/scenaria/scene/index.ts';
import { fitGrid } from '../../../libs/scenaria/scene/fit-grid.ts';
import { SplitMethod } from '../../../libs/scenaria/splits/index.ts';
import { applyStage, assembleLayers, planStages, stagesLeft, startState, withoutReels } from '../../../libs/scenaria/splits/stages.ts';

export const ConceptGame = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: z.string().min(1),
  kind: z.enum(['baseline', 'new', 'new-bright']),
  prompt: z.string().min(1),
});
export type ConceptGame = z.infer<typeof ConceptGame>;

/** Four games: one baseline pond (overridden by --pond-prompt-file for actual runs) + three new made-up outdoor/place games (one bright, no buildings/machines). */
export const comparisonGames: readonly ConceptGame[] = [
  {
    id: 'pond',
    title: 'Garden Pond',
    kind: 'baseline',
    prompt: 'A quiet lotus pond at twilight with a carved slate frame and two brass lanterns.',
  },
  {
    id: 'sunlit-reef',
    title: 'Sunlit Coral Reef',
    kind: 'new-bright',
    prompt: 'A bright sunlit tropical coral reef in vivid painted style with a pearl-inlaid frame, a cheerful sea turtle on the left and a treasure chest on the right.',
  },
  {
    id: 'moonlit-canyon',
    title: 'Moonlit Canyon Oasis',
    kind: 'new',
    prompt: 'A twilight desert canyon oasis with a weathered timber-and-brass frame, a glowing campfire lantern on the left and a carved sandstone totem on the right.',
  },
  {
    id: 'frost-fjord',
    title: 'Frost Fjord Shore',
    kind: 'new',
    prompt: 'A snowy northern fjord shore under green aurora light with a carved oak-and-iron frame, a glowing brazier on the left and a rune stone on the right.',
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
  reusedFrom?: string;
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

export type SplitStageRaw = {
  requestId: string;
  seed: number;
  stage: 'split' | 'objects' | 'reels' | 'frame';
  kind: string;
  side?: 'left' | 'right';
  refused?: boolean;
  files: string[];
};

export type SplitOutcome = {
  status: 'completed' | 'refused' | 'failed';
  reason?: string;
  flags?: string[];
  files: {
    assembled?: string;
    background?: string;
    foreground?: string;
    frame?: string;
    reelMask?: string;
  };
  measures?: {
    over10: number;
    faults: number;
    frameInReelArea: number;
    foregroundInReelShare: number;
    fittedOpening: Region;
    guideDistance: { left: number; top: number; right: number; bottom: number };
  };
};

export type HumanJudgment = {
  boundedAllFourSides: 'yes' | 'no' | null;
  sidePiecesWholeAndClear: 'yes' | 'no' | null;
  look: 'good' | 'acceptable' | 'worse' | null;
  notes?: string;
};

export type ComparisonManifest = {
  runId: string;
  dimensions: { width: number; height: number };
  games: readonly ConceptGame[];
  seeds: readonly number[];
  conceptJobs: ConceptComparisonJob[];
  largeOpeningJobs: LargeOpeningJob[];
  splitJobs: SplitEvidenceJob[];
  splitRaw: Record<string, SplitStageRaw[]>;
  splitOutcomes: Record<string, SplitOutcome>;
  judgments: Record<string, HumanJudgment>;
  gameVerdicts: Record<string, 'better' | 'same' | 'worse' | null>;
  checksums: Record<string, string>;
};

export function largeOpeningJobsFor(games: readonly ConceptGame[]): LargeOpeningJob[] {
  const jobs: LargeOpeningJob[] = [];
  // 2 games x 3 seeds = 6 pairs: reuse starting 46%x49% v2 concept and pair with new 55%x58% image.
  for (const game of games.slice(0, 2)) {
    for (const seed of comparisonSeeds) {
      const baseId = `${game.id}-${seed}-v2`;
      jobs.push({
        id: `${game.id}-${seed}-46x49`,
        gameId: game.id,
        seed,
        opening: '46x49',
        file: `concepts/${baseId}.png`,
        reusedFrom: baseId,
        prompt: game.prompt,
        instructions: conceptInstructions({ id: 'flux-concept', version: 'v2' }),
        guide: startingGuide,
      });
      jobs.push({
        id: `${game.id}-${seed}-55x58`,
        gameId: game.id,
        seed,
        opening: '55x58',
        file: `large-opening/${game.id}-${seed}-55x58.png`,
        prompt: game.prompt,
        instructions: conceptInstructions({ id: 'flux-concept', version: 'v2' }),
        guide: largerGuide,
      });
    }
  }
  return jobs;
}

export function planComparison({ includeLargeOpening = false, pondPrompt }: { includeLargeOpening?: boolean; pondPrompt?: string } = {}): ComparisonManifest {
  const games = comparisonGames.map(g => g.id === 'pond' && pondPrompt ? { ...g, prompt: pondPrompt } : g);
  const conceptJobs: ConceptComparisonJob[] = [];
  for (const game of games) {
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

  const largeOpeningJobs = includeLargeOpening ? largeOpeningJobsFor(games) : [];

  const splitJobs: SplitEvidenceJob[] = [];
  for (const game of games.filter(g => g.kind !== 'baseline')) {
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

  const judgments = Object.fromEntries([
    ...conceptJobs.map(job => [job.id, { boundedAllFourSides: null, sidePiecesWholeAndClear: null, look: null }] as const),
    ...largeOpeningJobs.filter(j => j.opening === '55x58').map(job => [job.id, { boundedAllFourSides: null, sidePiecesWholeAndClear: null, look: null }] as const),
  ]);
  const gameVerdicts = Object.fromEntries(games.map(g => [g.id, null]));

  return {
    runId: randomUUID(),
    dimensions: { width: startingGuide.width, height: startingGuide.height },
    games,
    seeds: [...comparisonSeeds],
    conceptJobs,
    largeOpeningJobs,
    splitJobs,
    splitRaw: {},
    splitOutcomes: {},
    judgments,
    gameVerdicts,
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
  .note { color: #a7b0be; margin-bottom: 16px; }
  .gate-bar { padding: 12px 16px; border: 1px solid #353c4a; border-radius: 8px; background: #1c2028; margin-bottom: 20px; display: flex; flex-wrap: wrap; gap: 16px; align-items: center; }
  .pair { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-bottom: 24px; padding: 16px; border: 1px solid #2c313c; border-radius: 8px; background: #1b1e24; }
  .card img { width: 100%; height: auto; display: block; border-radius: 4px; background: #0c0d10; }
  .judgments { display: grid; gap: 6px; margin-top: 10px; font-size: 13px; }
  .judgments label, .game-verdict { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
  .game-verdict { padding: 10px 14px; border: 1px solid #2c313c; border-radius: 6px; background: #1b1e24; margin-bottom: 12px; max-width: 480px; }
  .phone-row { display: flex; flex-wrap: wrap; gap: 20px; margin-top: 12px; }
  .phone-upright { width: 390px; border: 2px solid #495060; border-radius: 16px; padding: 10px; background: #0d0f13; }
  .phone-sideways { width: 672px; height: 390px; border: 2px solid #495060; border-radius: 16px; padding: 10px; background: #0d0f13; display: flex; align-items: center; }
  .phone-upright img, .phone-sideways img { width: 100%; height: auto; max-height: 100%; object-fit: contain; }
  .splits { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 24px; }
  .split-card { padding: 12px; border: 1px solid #2c313c; border-radius: 6px; background: #1b1e24; }
  .split-card img { width: 100%; height: auto; display: block; margin-top: 8px; border-radius: 4px; }
  button { padding: 8px 14px; border-radius: 6px; border: 1px solid #495060; background: #262b34; color: #eceef2; cursor: pointer; }
</style>
</head>
<body>
  <h1>Slice 2a: Concept Grid Guide Comparison (24 Paired Images)</h1>
  <p class="note">Run ID: ${escapeHtml(manifest.runId)}. Gate: v2 bounds reels in &ge; 11/12 and more than v1, side pieces whole at least as often, look not worse in any game.</p>
  <div class="gate-bar" id="gate-summary">
    <span><strong>v2 bounded:</strong> <span id="g-v2-bound">0/12</span> (v1: <span id="g-v1-bound">0/12</span>)</span>
    <span><strong>v2 sides whole:</strong> <span id="g-v2-side">0/12</span> (v1: <span id="g-v1-side">0/12</span>)</span>
    <span><strong>Look verdict:</strong> <span id="g-look">pending</span></span>
    <button type="button" id="export-btn">Show Judgments JSON</button>
    <button type="button" id="download-btn">Download judgments.json</button>
  </div>
  <pre id="export-out" hidden></pre>

  <h2>Per-Game Look Verdict (v2 vs v1)</h2>
  ${manifest.games.map(g => `
  <label class="game-verdict">${escapeHtml(g.title)}
    <select data-game-verdict="${escapeHtml(g.id)}"><option value="">--</option><option value="better">v2 Better</option><option value="same">Same</option><option value="worse">v2 Worse</option></select>
  </label>`).join('')}

  <h2>Paired Concepts (v1 vs v2)</h2>
  ${pairs.map(({ game, seed, v1, v2 }) => `
  <section class="pair" data-game="${escapeHtml(game.id)}" data-seed="${seed}">
    <div class="card">
      <h3>${escapeHtml(game.title)} &middot; Seed ${seed} &middot; v1 (words only)</h3>
      <img src="${escapeHtml(v1.file)}" alt="${escapeHtml(v1.id)}" />
      <div class="judgments" data-job="${escapeHtml(v1.id)}" data-version="v1">
        <label>Reels bounded (4 sides) <select data-field="boundedAllFourSides"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Both side pieces whole &amp; clear <select data-field="sidePiecesWholeAndClear"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Look (ornament, mood, board fit) <select data-field="look"><option value="">--</option><option value="good">Good</option><option value="acceptable">Acceptable</option><option value="worse">Worse</option></select></label>
      </div>
    </div>
    <div class="card">
      <h3>${escapeHtml(game.title)} &middot; Seed ${seed} &middot; v2 (drawn guide)</h3>
      <img src="${escapeHtml(v2.file)}" alt="${escapeHtml(v2.id)}" />
      <div class="judgments" data-job="${escapeHtml(v2.id)}" data-version="v2">
        <label>Reels bounded (4 sides) <select data-field="boundedAllFourSides"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Both side pieces whole &amp; clear <select data-field="sidePiecesWholeAndClear"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
        <label>Look (ornament, mood, board fit) <select data-field="look"><option value="">--</option><option value="good">Good</option><option value="acceptable">Acceptable</option><option value="worse">Worse</option></select></label>
      </div>
    </div>
  </section>`).join('')}

  <h2>Split Evidence (3 New Games &times; 3 Methods)</h2>
  <div class="splits">
    ${manifest.splitJobs.map(s => {
      const outcome = manifest.splitOutcomes[s.id];
      return `
    <div class="split-card">
      <strong>${escapeHtml(s.gameId)} &middot; ${escapeHtml(s.method)}</strong>
      <p class="note">${outcome ? `Status: ${escapeHtml(outcome.status)}${outcome.reason ? ` (${escapeHtml(outcome.reason)})` : ''}${outcome.flags?.length ? `<br/><strong>Attention:</strong> ${escapeHtml(outcome.flags.join('; '))}` : ''}${outcome.measures ? `<br/>fgInReel: ${(outcome.measures.foregroundInReelShare * 100).toFixed(1)}% &middot; over10: ${(outcome.measures.over10 * 100).toFixed(2)}% &middot; faults: ${outcome.measures.faults} &middot; frameInReel: ${outcome.measures.frameInReelArea}<br/>guideDelta(l,t,r,b): ${outcome.measures.guideDistance.left},${outcome.measures.guideDistance.top},${outcome.measures.guideDistance.right},${outcome.measures.guideDistance.bottom}` : ''}` : 'Not run yet'}</p>
      ${outcome?.files.assembled ? `<img src="${escapeHtml(outcome.files.assembled)}" alt="${escapeHtml(s.id)} assembled" />` : ''}
      ${outcome?.files.foreground ? `<img src="${escapeHtml(outcome.files.foreground)}" alt="${escapeHtml(s.id)} foreground" />` : ''}
      ${outcome?.files.reelMask ? `<img src="${escapeHtml(outcome.files.reelMask)}" alt="${escapeHtml(s.id)} reel mask" />` : ''}
    </div>`;
    }).join('')}
  </div>

  ${largePairs.length ? `
  <h2>Optional Larger-Opening Samples (46%&times;49% vs 55%&times;58%, outside merge gate)</h2>
  ${largePairs.map(({ game, seed, start, large }) => `
  <section class="pair">
    <div class="card">
      <h3>${escapeHtml(game.title)} &middot; Seed ${seed} &middot; 46%&times;49% (reused v2)</h3>
      <div class="phone-row">
        <div class="phone-upright"><strong>390px upright phone</strong><img src="${escapeHtml(start.file)}" alt="${escapeHtml(start.id)} upright" /></div>
        <div class="phone-sideways"><strong>390px sideways phone</strong><img src="${escapeHtml(start.file)}" alt="${escapeHtml(start.id)} sideways" /></div>
      </div>
    </div>
    <div class="card">
      <h3>${escapeHtml(game.title)} &middot; Seed ${seed} &middot; 55%&times;58% (larger opening)</h3>
      <div class="phone-row">
        <div class="phone-upright"><strong>390px upright phone</strong><img src="${escapeHtml(large.file)}" alt="${escapeHtml(large.id)} upright" /></div>
        <div class="phone-sideways"><strong>390px sideways phone</strong><img src="${escapeHtml(large.file)}" alt="${escapeHtml(large.id)} sideways" /></div>
      </div>
      <div class="judgments" data-job="${escapeHtml(large.id)}" data-version="large">
        <label>Both side pieces whole &amp; clear <select data-field="sidePiecesWholeAndClear"><option value="">--</option><option value="yes">Yes</option><option value="no">No</option></select></label>
      </div>
    </div>
  </section>`).join('')}` : ''}

  <script>
    const key = 'scenaria-slice-2a-judgments-' + ${JSON.stringify(manifest.runId)};
    const saved = JSON.parse(localStorage.getItem(key) || JSON.stringify({ judgments: ${JSON.stringify(manifest.judgments)}, gameVerdicts: ${JSON.stringify(manifest.gameVerdicts)} }));
    function refresh() {
      let v1b = 0, v2b = 0, v1s = 0, v2s = 0;
      document.querySelectorAll('.judgments[data-version="v1"], .judgments[data-version="v2"]').forEach(box => {
        const j = saved.judgments[box.dataset.job] || {};
        if (box.dataset.version === 'v1') { if (j.boundedAllFourSides === 'yes') v1b++; if (j.sidePiecesWholeAndClear === 'yes') v1s++; }
        if (box.dataset.version === 'v2') { if (j.boundedAllFourSides === 'yes') v2b++; if (j.sidePiecesWholeAndClear === 'yes') v2s++; }
      });
      document.getElementById('g-v2-bound').textContent = v2b + '/12';
      document.getElementById('g-v1-bound').textContent = v1b + '/12';
      document.getElementById('g-v2-side').textContent = v2s + '/12';
      document.getElementById('g-v1-side').textContent = v1s + '/12';
      const verdicts = Object.values(saved.gameVerdicts || {});
      document.getElementById('g-look').textContent = verdicts.includes('worse') ? 'FAIL (worse)' : verdicts.every(Boolean) ? 'PASS' : 'pending';
    }
    document.querySelectorAll('.judgments').forEach(box => {
      const id = box.dataset.job;
      box.querySelectorAll('select').forEach(sel => {
        const field = sel.dataset.field;
        if (saved.judgments[id]?.[field]) sel.value = saved.judgments[id][field];
        sel.addEventListener('change', () => {
          saved.judgments[id] = saved.judgments[id] || {};
          saved.judgments[id][field] = sel.value || null;
          localStorage.setItem(key, JSON.stringify(saved));
          refresh();
        });
      });
    });
    document.querySelectorAll('[data-game-verdict]').forEach(sel => {
      const gid = sel.dataset.gameVerdict;
      if (saved.gameVerdicts?.[gid]) sel.value = saved.gameVerdicts[gid];
      sel.addEventListener('change', () => {
        saved.gameVerdicts[gid] = sel.value || null;
        localStorage.setItem(key, JSON.stringify(saved));
        refresh();
      });
    });
    refresh();
    document.getElementById('export-btn').addEventListener('click', () => {
      const out = document.getElementById('export-out');
      out.hidden = false;
      out.textContent = JSON.stringify(saved, null, 2);
    });
    document.getElementById('download-btn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(saved, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'judgments.json';
      a.click();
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

async function savePng(outDir: string, relPath: string, bytes: Uint8Array, manifest: ComparisonManifest) {
  const full = join(outDir, relPath);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, bytes);
  manifest.checksums[relPath] = sha256Hex(bytes);
}

async function rgbaToPng(rgba: Uint8Array, { width, height }: Dimensions) {
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function drawSplitPreview(
  layers: ReturnType<typeof assembleLayers>['layers'],
  reelMask: Uint8Array,
  size: Dimensions,
  opening: Region,
) {
  const symbols = Array.from({ length: 15 }, (_, i) => provisionalSymbols[i % provisionalSymbols.length]!);
  const grid = { opening, columns: 5, rows: 3, symbols, maskId: 'reel-mask' };
  const maskRgba = new Uint8Array(size.width * size.height * 4);
  for (let i = 0; i < reelMask.length; i++) {
    const v = reelMask[i]!;
    maskRgba[i * 4] = v; maskRgba[i * 4 + 1] = v; maskRgba[i * 4 + 2] = v; maskRgba[i * 4 + 3] = 255;
  }
  const images = new Map<string, Uint8Array>([
    ['background', layers.background],
    ['foreground', layers.foreground],
    ['reel-mask', maskRgba],
    ...(layers.panel ? [['panel', layers.panel] as const] : []),
    ...(layers.frame ? [['frame', layers.frame] as const] : []),
  ]);
  const identity = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } as const;
  const layer = (kind: 'background' | 'panel' | 'frame' | 'foreground'): Sprite => ({
    elementId: kind, kind, imageId: kind, size, transform: identity, opacity: 1, tint: '#ffffff',
  });
  const reels = gridSprites(grid, size, 'reels');
  const order: Sprite[] = [
    layer('background'),
    ...(layers.panel ? [layer('panel')] : []),
    ...reels,
    ...(layers.frame ? [layer('frame')] : []),
    layer('foreground'),
  ];
  const out = composite(size, order, images);
  return rgbaToPng(out, size);
}

async function finishSplitAssembly(
  outDir: string,
  job: SplitEvidenceJob,
  state: ReturnType<typeof startState>,
  concept: Uint8Array,
  size: Dimensions,
  manifest: ComparisonManifest,
) {
  const { layers } = assembleLayers(state, concept, size);
  const symbols = Array.from({ length: 15 }, (_, i) => provisionalSymbols[i % provisionalSymbols.length]!);
  const fitted = fitGrid(state.reel!, size, { opening: startingGuide.opening, columns: 5, rows: 3, symbols });
  let reelPixels = 0, fgInReel = 0;
  for (let i = 0; i < state.reel!.length; i++) {
    if (state.reel![i]! >= 128) {
      reelPixels++;
      if (layers.foreground[i * 4 + 3]! >= 128) fgInReel++;
    }
  }
  const files: SplitOutcome['files'] = {};
  const saveLayer = async (name: keyof SplitOutcome['files'], rel: string, png: Uint8Array) => {
    await savePng(outDir, rel, png, manifest);
    files[name] = rel;
  };
  await saveLayer('assembled', `${job.outDir}/assembled.png`, await drawSplitPreview(layers, state.reel!, size, fitted.opening));
  await saveLayer('background', `${job.outDir}/background.png`, await rgbaToPng(layers.background, size));
  await saveLayer('foreground', `${job.outDir}/foreground.png`, await rgbaToPng(layers.foreground, size));
  await saveLayer('reelMask', `${job.outDir}/reel-mask.png`, await rgbaToPng(state.reel!.reduce((rgba, v, i) => {
    rgba[i * 4] = v; rgba[i * 4 + 1] = v; rgba[i * 4 + 2] = v; rgba[i * 4 + 3] = 255; return rgba;
  }, new Uint8Array(size.width * size.height * 4)), size));
  if (layers.frame) {
    await saveLayer('frame', `${job.outDir}/frame.png`, await rgbaToPng(layers.frame, size));
  }
  const foregroundInReelShare = reelPixels ? fgInReel / reelPixels : 0;
  const flags: string[] = [];
  if (job.method === 'one-pass') {
    flags.push('One pass cannot separate overlapping foreground objects from reels');
  }
  if (job.method === 'combined' && (!state.taken || !state.reel!.some((v, i) => v >= 128 && state.taken![i]! > 0))) {
    flags.push('combined object removal cleared 0 px inside opening');
  }
  if (foregroundInReelShare > 0.01) flags.push(`foreground covers ${(foregroundInReelShare * 100).toFixed(1)}% of reel area`);
  if (layers.measures.frameInReelArea > 0) flags.push(`frame overlaps reel area (${layers.measures.frameInReelArea} px)`);
  if (layers.measures.atRest.over10 > 0.02) flags.push(`at-rest diff >10 on ${(layers.measures.atRest.over10 * 100).toFixed(1)}% of outside pixels`);
  if (layers.measures.atRest.faults > 0) flags.push(`${layers.measures.atRest.faults} unexplainable at-rest pixel faults`);
  manifest.splitOutcomes[job.id] = {
    status: 'completed',
    ...(flags.length && { flags }),
    files,
    measures: {
      over10: layers.measures.atRest.over10,
      faults: layers.measures.atRest.faults,
      frameInReelArea: layers.measures.frameInReelArea,
      foregroundInReelShare,
      fittedOpening: fitted.opening,
      guideDistance: {
        left: fitted.opening.x - startingGuide.opening.x,
        top: fitted.opening.y - startingGuide.opening.y,
        right: (fitted.opening.x + fitted.opening.width) - (startingGuide.opening.x + startingGuide.opening.width),
        bottom: (fitted.opening.y + fitted.opening.height) - (startingGuide.opening.y + startingGuide.opening.height),
      },
    },
  };
}

async function runSplitJob(
  outDir: string,
  job: SplitEvidenceJob,
  origin: string,
  manifest: ComparisonManifest,
) {
  const conceptBytes = await readFile(join(outDir, job.conceptFile));
  const { data, info } = await sharp(conceptBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const size = { width: info.width, height: info.height };
  const concept = new Uint8Array(data.buffer, data.byteOffset, data.length);
  const store = new Map<string, Uint8Array>([['concept', concept]]);
  const provider = createComfyProvider(origin, {
    localConceptLayers: true,
    resolve: op => {
      const pixels = store.get(op.sourceId);
      if (!pixels) throw new ProviderError('failed', 'Missing split source ' + op.sourceId);
      return Promise.resolve({ source: pixels });
    },
  });

  const game = manifest.games.find(g => g.id === job.gameId)!;
  const words = { ...removalWords(readDirection(game.prompt)), concept: game.prompt };
  let planned = planStages(job.method, words);
  let state = startState(concept, size);
  let stepIndex = 0;
  const rawStages: SplitStageRaw[] = [];

  while (planned.length) {
    const next = planned[0]!;
    const seed = comparisonSeeds[0] + stepIndex;
    const requestId = `${job.id}-${stepIndex}`;
    try {
      const sourceId = `step-${stepIndex}`;
      store.set(sourceId, next.source === 'concept' ? concept : next.source === 'before' ? (state.before ?? state.bare) : state.bare);
      const workflow = selectLayerWorkflow(next.kind);
      const input = OperationInput.parse({
        requestId,
        workflow,
        seed,
        operation: {
          kind: next.kind,
          sourceId,
          dimensions: size,
          ...(next.prompt !== undefined && { prompt: next.prompt }),
        },
      });
      const result = await provider.run(input, new AbortController().signal);
      const pics: Picture[] = [
        { ...result.dimensions, pixels: result.rgba },
        ...(result.layer?.additionalPictures ?? []).map(p => ({ ...result.dimensions, pixels: p.rgba })),
      ];
      const rawFiles: string[] = [];
      for (const [idx, pic] of pics.entries()) {
        const rel = `${job.outDir}/raw/stage-${stepIndex}-${next.stage}-${idx}.png`;
        await savePng(outDir, rel, await rgbaToPng(pic.pixels, { width: pic.width, height: pic.height }), manifest);
        rawFiles.push(rel);
      }
      if (next.kind === 'reelArea' && result.layer?.original) {
        const origRel = `${job.outDir}/raw/stage-${stepIndex}-${next.stage}-original.png`;
        await savePng(outDir, origRel, result.layer.original, manifest);
        rawFiles.push(origRel);
      }
      rawStages.push({
        requestId, seed, stage: next.stage, kind: next.kind, ...(next.side && { side: next.side }), files: rawFiles,
      });
      state = await applyStage(state, next, concept, size, pics);
      planned = stagesLeft(planned, state);
      stepIndex++;
    } catch (error) {
      if (error instanceof ReelAreaRefused) {
        const refusedRel = `${job.outDir}/raw/stage-${stepIndex}-${next.stage}-refused.png`;
        await savePng(outDir, refusedRel, await rgbaToPng(error.painted, size), manifest);
        rawStages.push({
          requestId, seed, stage: next.stage, kind: next.kind, ...(next.side && { side: next.side }), refused: true, files: [refusedRel],
        });
        const again = withoutReels(planned, state.before !== undefined);
        if (again) {
          planned = again;
          stepIndex++;
          continue;
        }
        manifest.splitRaw[job.id] = rawStages;
        manifest.splitOutcomes[job.id] = { status: 'refused', reason: error.message, files: {} };
        return;
      }
      throw error;
    }
  }

  manifest.splitRaw[job.id] = rawStages;
  await finishSplitAssembly(outDir, job, state, concept, size, manifest);
}

async function reassembleSplitJob(outDir: string, job: SplitEvidenceJob, manifest: ComparisonManifest) {
  const rawStages = manifest.splitRaw[job.id];
  if (!rawStages?.length) {
    if (manifest.splitOutcomes[job.id]?.status === 'refused') return;
    throw new Error(`No saved raw stages for ${job.id}`);
  }
  const conceptBytes = await readFile(join(outDir, job.conceptFile));
  const { data, info } = await sharp(conceptBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const size = { width: info.width, height: info.height };
  const concept = new Uint8Array(data.buffer, data.byteOffset, data.length);
  let state = startState(concept, size);
  for (let idx = 0; idx < rawStages.length; idx++) {
    const stage = rawStages[idx]!;
    if (stage.refused) {
      if (idx === rawStages.length - 1) {
        manifest.splitOutcomes[job.id] = {
          status: 'refused',
          reason: manifest.splitOutcomes[job.id]?.reason ?? 'Reel area refused',
          files: {},
        };
        return;
      }
      continue;
    }
    const pics: Picture[] = [];
    for (const rel of stage.files.filter(f => !f.endsWith('-original.png'))) {
      const raw = await sharp(await readFile(join(outDir, rel))).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      pics.push({ width: raw.info.width, height: raw.info.height, pixels: new Uint8Array(raw.data.buffer, raw.data.byteOffset, raw.data.length) });
    }
    state = await applyStage(state, { stage: stage.stage, ...(stage.side && { side: stage.side }) }, concept, size, pics);
  }
  await finishSplitAssembly(outDir, job, state, concept, size, manifest);
}

function validateSplitResumeEvidence(manifest: ComparisonManifest) {
  const jobById = new Map(manifest.splitJobs.map(j => [j.id, j]));
  for (const [jobId, stages] of Object.entries(manifest.splitRaw)) {
    const job = jobById.get(jobId);
    if (!job) throw new Error(`Unexpected splitRaw job on resume: ${jobId}`);
    for (const stage of stages) {
      if (!stage.requestId.startsWith(`${job.id}-`)) {
        throw new Error(`Swapped raw-stage requestId for ${jobId}: ${stage.requestId}`);
      }
      if (!stage.files.length) throw new Error(`Missing raw-stage files for ${jobId}`);
      for (const rel of stage.files) {
        if (!rel.startsWith(`${job.outDir}/raw/`) || !manifest.checksums[rel]) {
          throw new Error(`Invalid or unverified raw-stage file for ${jobId}: ${rel}`);
        }
      }
    }
  }
  for (const [jobId, outcome] of Object.entries(manifest.splitOutcomes)) {
    const job = jobById.get(jobId);
    if (!job) throw new Error(`Unexpected splitOutcomes job on resume: ${jobId}`);
    for (const rel of Object.values(outcome.files)) {
      if (rel && (!rel.startsWith(`${job.outDir}/`) || !manifest.checksums[rel])) {
        throw new Error(`Invalid or unverified split outcome file for ${jobId}: ${rel}`);
      }
    }
  }
}

async function verifyExistingChecksums(outDir: string, manifest: ComparisonManifest, rawOnly = false) {
  for (const [relPath, expected] of Object.entries(manifest.checksums)) {
    if (rawOnly && relPath.startsWith('splits/') && !relPath.includes('/raw/')) continue;
    const full = join(outDir, relPath);
    if (!existsSync(full)) throw new Error(`Missing recorded comparison file: ${relPath}`);
    const actual = sha256Hex(await readFile(full));
    if (actual !== expected) throw new Error(`Checksum mismatch for ${relPath}: expected ${expected}, got ${actual}`);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string', default: join(tmpdir(), 'scenaria-concept-guide-comparison') },
      origin: { type: 'string' },
      'large-opening': { type: 'boolean', default: false },
      'pond-prompt-file': { type: 'string' },
      synthetic: { type: 'boolean', default: false },
      reassemble: { type: 'boolean', default: false },
    },
  });
  let pondPrompt: string | undefined;
  if (values['pond-prompt-file'] !== undefined) {
    pondPrompt = (await readFile(values['pond-prompt-file'], 'utf8')).trim();
    if (!pondPrompt) throw new Error('Pond prompt file is empty: ' + values['pond-prompt-file']);
  }
  if (!values.reassemble && !values.origin) {
    throw new Error('Set --origin <http://127.0.0.1:8188> for the image host (or --reassemble for offline reassembly).');
  }
  const manifestPath = join(values.out, 'manifest.json');
  let manifest: ComparisonManifest;
  if (existsSync(manifestPath)) {
    const raw: unknown = JSON.parse(await readFile(manifestPath, 'utf8'));
    manifest = z.custom<ComparisonManifest>(v => typeof v === 'object' && v !== null && 'runId' in v && 'conceptJobs' in v).parse(raw);
    await verifyExistingChecksums(values.out, manifest, values.reassemble);
    validateSplitResumeEvidence(manifest);
    const requested = planComparison({
      includeLargeOpening: values['large-opening'] || manifest.largeOpeningJobs.length > 0,
      ...(pondPrompt ? { pondPrompt } : {}),
    });
    if (!isDeepStrictEqual(manifest.dimensions, requested.dimensions)
      || !isDeepStrictEqual(manifest.games, requested.games)
      || !isDeepStrictEqual(manifest.seeds, requested.seeds)
      || !isDeepStrictEqual(manifest.conceptJobs, requested.conceptJobs)
      || !isDeepStrictEqual(manifest.splitJobs, requested.splitJobs)
      || (manifest.largeOpeningJobs.length > 0 && !isDeepStrictEqual(manifest.largeOpeningJobs, requested.largeOpeningJobs))) {
      throw new Error('Saved comparison plan differs from the requested options; use a new --out directory.');
    }
    if (values['large-opening'] && manifest.largeOpeningJobs.length === 0) {
      manifest.largeOpeningJobs = requested.largeOpeningJobs;
      for (const job of manifest.largeOpeningJobs) {
        if (job.opening === '55x58' && !manifest.judgments[job.id]) {
          manifest.judgments[job.id] = { boundedAllFourSides: null, sidePiecesWholeAndClear: null, look: null };
        }
      }
    }
    await writeComparisonBundle(values.out, manifest);
  } else {
    if (values.reassemble) throw new Error('Cannot --reassemble without an existing manifest.json in ' + values.out);
    if (pondPrompt === undefined && !values.synthetic) {
      throw new Error('Provide --pond-prompt-file <path> with the private baseline prompt (or pass --synthetic for stand-in tests).');
    }
    manifest = planComparison({ includeLargeOpening: values['large-opening'], ...(pondPrompt ? { pondPrompt } : {}) });
    await writeComparisonBundle(values.out, manifest);
  }

  if (values.reassemble) {
    for (const job of manifest.splitJobs) {
      if (manifest.splitRaw[job.id]?.length) {
        await reassembleSplitJob(values.out, job, manifest);
        await writeComparisonBundle(values.out, manifest);
      }
    }
  } else {
    const provider = createComfyProvider(values.origin!);
    for (const job of manifest.conceptJobs) {
      if (manifest.checksums[job.file]) continue;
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
      if (!png) throw new Error(`Missing PNG output for ${job.id}`);
      await savePng(values.out, job.file, png, manifest);
      await writeComparisonBundle(values.out, manifest);
    }

    for (const job of manifest.largeOpeningJobs) {
      if (job.reusedFrom) {
        if (!manifest.checksums[job.file]) throw new Error(`Missing starting v2 image to reuse: ${job.file}`);
        continue;
      }
      if (manifest.checksums[job.file]) continue;
      const { png } = await provider.runWithProvenance({
        requestId: job.id,
        workflow: { id: 'flux-concept', version: 'v2' },
        seed: job.seed,
        operation: {
          kind: 'concept',
          dimensions: manifest.dimensions,
          prompt: job.prompt,
          instructions: job.instructions,
          references: [],
        },
      }, new AbortController().signal, undefined, job.guide);
      if (!png) throw new Error(`Missing PNG output for ${job.id}`);
      await savePng(values.out, job.file, png, manifest);
      await writeComparisonBundle(values.out, manifest);
    }

    for (const job of manifest.splitJobs) {
      if (manifest.splitOutcomes[job.id]) continue;
      try {
        await runSplitJob(values.out, job, values.origin!, manifest);
      } catch (error) {
        manifest.splitOutcomes[job.id] = {
          status: 'failed',
          reason: error instanceof Error ? error.message : String(error),
          files: {},
        };
      }
      await writeComparisonBundle(values.out, manifest);
    }
  }
}
