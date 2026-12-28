import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test, type TestContext } from 'node:test';
import { conceptGuideSpec, conceptInstructions, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { check, readResult, runJobs, sha256, type JobList } from '../tools/trial-jobs.ts';
import { conceptGuide, runParkedComparison } from '../tools/trial-concept-guide.ts';
import { writePage } from '../tools/trial-run.ts';
import info from './fixtures/comfy-object-info.json' with { type: 'json' };
import { paintSplit, splitScene as scene } from './split-model.ts';
import { trialHost, type Paint, type Painting } from './trial-host.ts';

const conceptSize = { width: conceptGuideSpec.width, height: conceptGuideSpec.height };
const quiet = { poll: 1, say: () => {} };
const controlNet = 'flux1-dev-controlnet-union-pro-2.0.safetensors';
const keys: Record<string, readonly number[]> = { 'bright green': [0, 255, 0], 'bright magenta': [255, 0, 255], 'bright blue': [0, 80, 255], 'bright yellow': [255, 240, 0] };

type Box = typeof scene.inner;
const within = (x: number, y: number, [left, top, right, bottom]: Box) => x >= left && x < right && y >= top && y < bottom;
const objectAt = (x: number, y: number) => scene.objects.findIndex(({ box }) => within(x, y, box));
const whole = (x: number, y: number) => scene.objects[objectAt(x, y)]?.color ?? scene.framed(x, y);

const textOf = (graph: Graph) => Object.values(graph).filter(node => node.class_type === 'CLIPTextEncode').map(node => String(node.inputs.text)).join('');
const seedOf = (graph: Graph) => Object.values(graph).flatMap(({ inputs }) => inputs.seed ?? inputs.noise_seed ?? [])[0];
const isControlNet = (graph: Graph) => Object.values(graph).some(node => node.class_type === 'ControlNetLoader');

const repaint = ({ size: of, rgba }: Painting, at: (x: number, y: number, given: Uint8Array) => readonly number[] | undefined): Painting => ({
  size: of,
  rgba: paintSplit(of, (x, y) => {
    const i = (Math.floor(y * of.height) * of.width + Math.floor(x * of.width)) * 4;
    const given = rgba.subarray(i, i + 4);
    return [...at(x, y, given) ?? given.subarray(0, 3)];
  }),
});

const perfect: Paint = (graph, input) => {
  const text = textOf(graph);
  if (JSON.stringify(graph).includes('EmptyQwenImageLayeredLatentImage')) {
    const of = { width: 768, height: 448 };
    const piece = (at: (x: number, y: number) => readonly number[] | undefined) => paintSplit(of, (x, y) => [...at(x, y) ?? [0, 0, 0], at(x, y) ? 255 : 12]);
    return [
      paintSplit(of, whole),
      paintSplit(of, scene.scenery),
      piece((x, y) => within(x, y, scene.outer) && !within(x, y, scene.inner) ? scene.rail : undefined),
      piece((x, y) => scene.objects[objectAt(x, y)]?.color),
    ].map(rgba => ({ size: of, rgba }));
  }
  if (!input || isControlNet(graph)) return [{ size: conceptSize, rgba: paintSplit(conceptSize, whole) }];
  const color = /one flat solid (.+?) color/.exec(text)?.[1];
  const side = ['left', 'right'].findIndex(name => text.includes(` on the ${name},`));
  return [repaint(input, (x, y, given) => color ? within(x, y, scene.inner) ? keys[color] : undefined
    : side >= 0 ? objectAt(x, y) === side ? scene.framed(x, y) : undefined
      : text.startsWith('Remove ') ? within(x, y, scene.outer) ? scene.scenery(x, y) : undefined
        : given[3] ? undefined : scene.scenery(x, y))];
};

function installed(withControlNet = true) {
  const nodes = {
    ...structuredClone(info),
    ControlNetLoader: { input: { required: { control_net_name: [withControlNet ? [controlNet] : []] } }, output: ['CONTROL_NET'] },
    Canny: { input: { required: { image: ['IMAGE'], low_threshold: ['FLOAT'], high_threshold: ['FLOAT'] } }, output: ['IMAGE'] },
    ControlNetApplyAdvanced: { input: { required: { positive: ['CONDITIONING'], negative: ['CONDITIONING'], control_net: ['CONTROL_NET'], image: ['IMAGE'], vae: ['VAE'], strength: ['FLOAT'], start_percent: ['FLOAT'], end_percent: ['FLOAT'] } }, output: ['CONDITIONING', 'CONDITIONING'] },
  };
  return nodes;
}

const defaultGames = [
  { name: 'pond', about: 'Garden pond', text: 'A quiet garden pond at dusk with one stone lantern on each side', split: false },
  { name: 'meadow', about: 'Bright meadow', text: 'Sunlit saffron meadow with open level ground on both sides, bright gouache style in lemon yellow, coral and sky blue, a small red fox on the left and a blue ceramic urn on the right.', split: true, splitConcept: { seed: 4101, skippedSeeds: [] } },
  { name: 'desert', about: 'Moonlit desert', text: 'Moonlit desert clearing with open level sand on both sides, cut-paper style in indigo, copper and violet, a polished bronze vase on the left and a turquoise painted drum on the right.', split: true, splitConcept: { seed: 4101, skippedSeeds: [] } },
  { name: 'snow', about: 'Snowy pine', text: 'Snowy pine clearing with open level ground on both sides, woodcut style in forest green, ivory and ember red, a carved wooden bear statue on the left and a red metal milk can on the right.', split: true, splitConcept: { seed: 4101, skippedSeeds: [] } },
];

type TestGame = {
  name: string;
  about: string;
  text: string;
  seeds?: number[];
  split?: boolean;
  splitConcept?: { seed: number | null; skippedSeeds?: { seed: number; reason: string }[]; skipReason?: string };
};

async function setup(t: TestContext, {
  paint = perfect,
  withControlNet = true,
  seeds = [4101, 4202, 4303],
  splitSeed = 1279063581,
  splitRetrySeed = 3194652807,
  stage = 'all',
  games = defaultGames,
  versions,
  splitVersions,
  manualFailures,
}: {
  paint?: Paint;
  withControlNet?: boolean;
  seeds?: number[];
  splitSeed?: number;
  splitRetrySeed?: number;
  stage?: 'concepts' | 'splits' | 'all';
  games?: TestGame[];
  versions?: { name: string; workflow: 'v1' | 'v2' | 'v3' | 'v4'; instructions?: string; guided?: boolean }[];
  splitVersions?: string[];
  manualFailures?: { version: string; game: string; method: 'step-by-step' | 'one-pass' | 'combined'; reason: string }[];
} = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'scenaria-2c-'));
  const host = await trialHost(installed(withControlNet), paint);
  t.after(async () => {
    await host.close();
    await rm(folder, { recursive: true, force: true });
  });
  const criteriaBytes = '# Slice 2c Criteria\nWritten before the first run.\n';
  await writeFile(join(folder, 'criteria.md'), criteriaBytes);
  const raw = JSON.stringify({
    criteria: { file: 'criteria.md', sha256: sha256(criteriaBytes) },
    seeds,
    splitSeed,
    splitRetrySeed,
    stage,
    ...(versions ? { versions } : {}),
    ...(splitVersions ? { splitVersions } : {}),
    ...(manualFailures ? { manualFailures } : {}),
    games,
  });
  const inputsFile = join(folder, 'inputs.json');
  await writeFile(inputsFile, raw);
  const list = await conceptGuide(inputsFile, raw);
  return { host, folder, out: join(folder, 'out'), inputsFile, raw, list };
}

const states = async (list: JobList, out: string) => Object.fromEntries(await Promise.all(list.jobs.map(async job => [job.id, (await readResult(out, job))?.state] as const)));

void test('check-only reads host without starting jobs and names missing ControlNet', async t => {
  const { host: missingHost, list } = await setup(t, { withControlNet: false, seeds: [4101], games: defaultGames.slice(0, 2) });
  const missingResult = await check(list, missingHost.origin);
  assert.equal(missingHost.state.graphs.length, 0);
  assert.ok(missingResult.missing.includes(controlNet));

  const { host: readyHost, list: readyList } = await setup(t, { withControlNet: true, seeds: [4101], games: defaultGames.slice(0, 2) });
  const readyResult = await check(readyList, readyHost.origin);
  assert.equal(readyHost.state.graphs.length, 0);
  assert.deepEqual(readyResult.missing, []);
  assert.deepEqual(readyResult.faults, []);
});

void test('36 concepts (v1, v3, v4) + 9 v3 splits run with exact words, 5-strip guide uploads, checksums, and side-by-side page with no verdict', async t => {
  const { host, out, list } = await setup(t);
  // 4 games * 3 versions * 3 seeds = 36 concepts; 3 split games * 3 methods * 2 (primary + retry) = 18 split jobs => 54 jobs.
  assert.equal(list.jobs.filter(j => j.identity.role === 'concept').length, 36);
  assert.equal(list.jobs.filter(j => j.identity.version === 'v3' && j.identity.role !== 'concept').length, 9);

  await runJobs(list, host.origin, out, writePage, quiet);
  const now = await states(list, out);
  for (const job of list.jobs) {
    if (job.identity.version.endsWith('-retry')) {
      assert.equal(now[job.id], 'skipped', `${job.id} should be skipped when first split succeeded`);
    } else {
      assert.equal(now[job.id], 'done', `${job.id} should be done`);
    }
  }

  // Verify v1, v3, v4 instructions and guide upload behavior.
  const conceptPrompts = host.state.graphs.filter(g => textOf(g).includes('A quiet garden pond at dusk with one stone lantern on each side'));
  assert.equal(conceptPrompts.length, 9);
  assert.equal(conceptPrompts.filter(g => textOf(g).includes(conceptInstructions({ id: 'flux-concept', version: 'v1' }))).length, 3);
  assert.equal(conceptPrompts.filter(g => textOf(g).includes(conceptInstructions({ id: 'flux-concept', version: 'v3' }))).length, 3);
  assert.equal(conceptPrompts.filter(g => textOf(g).includes(conceptInstructions({ id: 'flux-concept', version: 'v4' }))).length, 3);
  assert.equal(conceptPrompts.filter(isControlNet).length, 6);

  const page = await readFile(join(out, 'index.html'), 'utf8');
  assert.match(page, /This page shows results and gives no verdict/);
  assert.match(page, /36 of 36 concepts/);
  for (const [, file] of page.matchAll(/<img src="([^"]+)"/g)) assert.ok(existsSync(join(out, file!)), file);
});

void test('concepts-only stage runs 36 concepts without auto-running splits, and planner-selected stage runs splits on chosen seeds or skips with explanation', async t => {
  const { host, out, list: conceptsOnly } = await setup(t, {
    stage: 'concepts',
    games: defaultGames.map(g => ({ name: g.name, about: g.about, text: g.text, split: g.split })),
  });
  assert.equal(conceptsOnly.jobs.length, 36);
  await runJobs(conceptsOnly, host.origin, out, writePage, quiet);
  assert.equal(host.state.graphs.length, 36, 'Concepts-only stage must not run any splits');

  // Now planner selects seed 4202 for meadow (passing over 4101), and skips desert with no eligible seed.
  const splitRaw = JSON.stringify({
    criteria: { file: 'criteria.md', sha256: sha256(await readFile(join(out, '../criteria.md'), 'utf8')) },
    seeds: [4101, 4202, 4303],
    splitSeed: 1279063581,
    splitRetrySeed: 3194652807,
    stage: 'splits',
    games: [
      { ...defaultGames[0]!, splitConcept: undefined },
      { ...defaultGames[1]!, splitConcept: { seed: 4202, skippedSeeds: [{ seed: 4101, reason: 'Missing right side piece' }] } },
      { ...defaultGames[2]!, splitConcept: { seed: null, skippedSeeds: [{ seed: 4101, reason: 'Open bottom' }], skipReason: 'No desert seed had bounded reels and both side pieces whole.' } },
      { ...defaultGames[3]!, splitConcept: { seed: 4101, skippedSeeds: [] } },
    ],
  });
  const splitList = await conceptGuide(join(out, '../inputs.json'), splitRaw);
  await runJobs(splitList, host.origin, out, writePage, quiet);
  const now = await states(splitList, out);
  assert.equal(now['v3/step-by-step/meadow/4202'], 'done');
  assert.equal(now['v3/step-by-step/desert/first'], 'skipped');
  const meadowRes = await readResult(out, splitList.jobs.find(j => j.id === 'v3/step-by-step/meadow/4202')!);
  assert.ok(meadowRes?.notes.some(n => /Passed over seed 4101: Missing right side piece/.test(n)));
  const desertRes = await readResult(out, splitList.jobs.find(j => j.id === 'v3/step-by-step/desert/first')!);
  assert.match(desertRes?.reason ?? '', /No desert seed had bounded reels/);
});

void test('failed split and manual failure retry once on same planner-selected concept with fresh split seed', async t => {
  const { host, out, list } = await setup(t, {
    seeds: [4101, 4202],
    splitSeed: 1279063581,
    splitRetrySeed: 3194652807,
    games: [
      { ...defaultGames[1]!, splitConcept: { seed: 4202, skippedSeeds: [{ seed: 4101, reason: 'Missing side piece' }] } },
      { ...defaultGames[2]!, splitConcept: { seed: 4101, skippedSeeds: [] } },
    ],
    manualFailures: [{ version: 'v3', game: 'desert', method: 'one-pass', reason: 'Missing side piece' }],
    paint: (graph, input) => {
      // Fail step-by-step on splitSeed 1279063581 for meadow -> must retry once on 4202 concept with splitRetrySeed 3194652807.
      if (input && seedOf(graph) === 1279063581 && !JSON.stringify(graph).includes('EmptyQwenImageLayeredLatentImage') && textOf(graph).includes('fox')) {
        throw new Error('Synthetic split failure');
      }
      return perfect(graph, input);
    },
  });

  await runJobs(list, host.origin, out, writePage, quiet);
  const now = await states(list, out);
  assert.equal(now['v3/step-by-step/meadow/4202'], 'failed');
  assert.equal(now['v3-retry/step-by-step/meadow/4202'], 'done');
  assert.equal(now['v3/one-pass/desert/4101'], 'done');
  assert.equal(now['v3-retry/one-pass/desert/4101'], 'done');
  assert.equal(now['v3-retry/one-pass/meadow/4202'], 'skipped');

  const retryResult = await readResult(out, list.jobs.find(j => j.id === 'v3-retry/step-by-step/meadow/4202')!);
  assert.equal(retryResult?.seed, 4202);
  assert.ok(retryResult?.notes.some(n => /Passed over seed 4101: Missing side piece/.test(n)));
});

void test('resume repeats only unfinished work and detects checksum tampering', async t => {
  const { host, out, list } = await setup(t, { seeds: [4101], games: [defaultGames[1]!] });
  host.state.leaveAt = 5;
  await assert.rejects(runJobs(list, host.origin, out, writePage, quiet), /didn't answer \/prompt/);
  const graphsBeforeResume = host.state.graphs.length;
  host.state.leaveAt = Infinity;
  await runJobs(list, host.origin, out, writePage, quiet);
  const graphsAfterResume = host.state.graphs.length;
  assert.ok(graphsAfterResume > graphsBeforeResume);
  await runJobs(list, host.origin, out, writePage, quiet);
  assert.equal(host.state.graphs.length, graphsAfterResume, 'Second run does not re-queue finished jobs');

  // Tamper with a saved raw file and verify checksum mismatch is caught.
  const onePass = list.jobs.find(j => j.id === 'v3/one-pass/meadow/4101')!;
  const res = await readResult(out, onePass);
  const rawFile = res!.steps[0]!.raw[0]!.file;
  await writeFile(join(out, rawFile), 'tampered');
  await writeFile(join(out, onePass.id, 'result.json'), JSON.stringify({ ...res, state: 'failed' }));
  await assert.rejects(runJobs(list, host.origin, out, writePage, quiet), /has changed since it was made/);
});

void test('offline comparison runs parked cutting code from git archive without ComfyUI and stops where downstream input changes', async t => {
  const { host, folder, out, list } = await setup(t, { seeds: [4101], games: [defaultGames[1]!] });
  await runJobs(list, host.origin, out, writePage, quiet);
  await host.close();

  // Export parked cutting commit e89c25659caee6a130c2890e376a1bda9c8ef8ad via git archive outside Git.
  const parkedDir = join(folder, 'parked-cutting');
  await mkdir(parkedDir, { recursive: true });
  const repoRoot = resolve(import.meta.dirname, '../../..');
  execFileSync('tar', ['-xf', '-', '-C', parkedDir], {
    input: execFileSync('git', ['archive', '--format=tar', 'e89c25659caee6a130c2890e376a1bda9c8ef8ad', 'libs/scenaria/package.json', 'libs/scenaria/concept-layers', 'libs/scenaria/contracts', 'libs/scenaria/scene', 'libs/scenaria/splits'], { cwd: repoRoot }),
  });
  await symlink(join(repoRoot, 'libs/scenaria/node_modules'), join(parkedDir, 'libs/scenaria/node_modules'), 'junction');

  const comparisons = await runParkedComparison(list, out, parkedDir);
  await writePage(list, out);
  assert.ok(comparisons.length >= 3);
  const page = await readFile(join(out, 'index.html'), 'utf8');
  assert.match(page, /Parked cutting/);

  // Prove comparison stops where downstream input changes under parked cutting.
  const alteredDir = join(folder, 'altered-cutting');
  await mkdir(alteredDir, { recursive: true });
  execFileSync('tar', ['-xf', '-', '-C', alteredDir], {
    input: execFileSync('git', ['archive', '--format=tar', 'e89c25659caee6a130c2890e376a1bda9c8ef8ad', 'libs/scenaria/package.json', 'libs/scenaria/concept-layers', 'libs/scenaria/contracts', 'libs/scenaria/scene', 'libs/scenaria/splits'], { cwd: repoRoot }),
  });
  await symlink(join(repoRoot, 'libs/scenaria/node_modules'), join(alteredDir, 'libs/scenaria/node_modules'), 'junction');
  const assemblyFile = join(alteredDir, 'libs/scenaria/concept-layers/assembly.ts');
  const assemblySrc = await readFile(assemblyFile, 'utf8');
  await writeFile(assemblyFile, assemblySrc.replace(
    'export function withoutForeground(',
    'export function withoutForeground(input: Parameters<typeof withoutForegroundInner>[0]) { const out = withoutForegroundInner(input); out[0] = (out[0]! + 1) % 256; return out; }\nfunction withoutForegroundInner(',
  ));
  const stoppedComparisons = await runParkedComparison(list, out, alteredDir);
  const stopped = stoppedComparisons.find(c => c.comparison.status === 'stopped');
  assert.ok(stopped, 'Comparison must stop when downstream input changes');
  assert.match(stopped.comparison.reason ?? '', /downstream input changed/);
});

void test('optional v4 short list runs splits on v4 concepts with same seeds', async t => {
  const { host, out, list } = await setup(t, {
    seeds: [4101],
    games: [defaultGames[1]!],
    splitVersions: ['v4'],
  });
  await runJobs(list, host.origin, out, writePage, quiet);
  const now = await states(list, out);
  assert.equal(now['v4/step-by-step/meadow/4101'], 'done');
  assert.equal(now['v4/one-pass/meadow/4101'], 'done');
  assert.equal(now['v4/combined/meadow/4101'], 'done');
});
