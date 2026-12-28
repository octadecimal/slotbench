import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { z } from 'zod';
import type { Dimensions } from '../../../libs/scenaria/contracts/index.ts';
import { prepareConcept, type Graph } from '../../../libs/scenaria/provider/workflows.ts';
import { check, Job, readListed, readResult, runJobs, sha256, type JobList, type Outcome } from '../tools/trial-jobs.ts';
import { runCandidate, splitterGraph } from '../tools/trial-layers.ts';
import { writePage } from '../tools/trial-run.ts';
import { difference, setOne, splitEdits } from '../tools/trial-split-edits.ts';
import info from './fixtures/comfy-object-info.json' with { type: 'json' };
import { near, paintSplit, splitScene as scene } from './split-model.ts';
import { trialHost, type Paint, type Painting } from './trial-host.ts';

type Box = typeof scene.inner;
const size = { width: 384, height: 224 }, quiet = { poll: 1, say: () => {} };
const today = ['flux1-dev-fp8.safetensors', 'flux1-dev-kontext_fp8_scaled.safetensors'];
const setOneFiles = [...Object.values(setOne.edit), ...Object.values(setOne.fill)];
const within = (x: number, y: number, [left, top, right, bottom]: Box) => x >= left && x < right && y >= top && y < bottom;
const objectAt = (x: number, y: number) => scene.objects.findIndex(({ box }) => within(x, y, box));
const whole = (x: number, y: number) => scene.objects[objectAt(x, y)]?.color ?? scene.framed(x, y);
const png = (rgba: Uint8Array, of: Dimensions = size) => sharp(rgba, { raw: { ...of, channels: 4 } }).png().toBuffer();
const decode = async (file: string) => new Uint8Array(await sharp(await readFile(file)).ensureAlpha().raw().toBuffer());
const Stored = z.object({ role: z.string(), version: z.string(), game: z.string(), seed: z.number(), uploadedAs: z.string().optional(), raw: z.array(z.object({ file: z.string() })), graph: z.custom<Graph>(value => typeof value === 'object') });
const stored = async (file: string) => Stored.parse(JSON.parse(await readFile(file, 'utf8')));
const keys: Record<string, readonly number[]> = { 'bright green': [0, 255, 0], 'bright magenta': [255, 0, 255], 'bright blue': [0, 80, 255], 'bright yellow': [255, 240, 0] };

const textOf = (graph: Graph) => Object.values(graph).filter(node => node.class_type === 'CLIPTextEncode').map(node => String(node.inputs.text)).join('');
const seedOf = (graph: Graph) => Object.values(graph).flatMap(({ inputs }) => inputs.seed ?? inputs.noise_seed ?? [])[0];
const usesSetOne = (graph: Graph) => setOneFiles.some(file => JSON.stringify(graph).includes(`"${file}"`));

/** Plays models that make no mistakes on the made-up scene. */
const perfect: Paint = (graph, input) => {
  const text = textOf(graph);
  if (JSON.stringify(graph).includes('EmptyQwenImageLayeredLatentImage')) {
    const of = { width: 768, height: 448 }, piece = (at: (x: number, y: number) => readonly number[] | undefined) => paintSplit(of, (x, y) => [...at(x, y) ?? [0, 0, 0], at(x, y) ? 255 : 12]);
    return [paintSplit(of, whole), paintSplit(of, scene.scenery), piece((x, y) => within(x, y, scene.outer) && !within(x, y, scene.inner) ? scene.rail : undefined),
      piece((x, y) => scene.objects[objectAt(x, y)]?.color)].map(rgba => ({ size: of, rgba }));
  }
  if (!input) return [{ size, rgba: paintSplit(size, whole) }];
  const color = /one flat solid (.+?) color/.exec(text)?.[1], side = ['left', 'right'].findIndex(name => text.includes(` on the ${name},`));
  return [repaint(input, (x, y, given) => color ? within(x, y, scene.inner) ? keys[color] : undefined
    : side >= 0 ? objectAt(x, y) === side ? scene.framed(x, y) : undefined
      : text.startsWith('Remove ') ? within(x, y, scene.outer) ? scene.scenery(x, y) : undefined : given[3] ? undefined : scene.scenery(x, y))];
};
const repaint = ({ size: of, rgba }: Painting, at: (x: number, y: number, given: Uint8Array) => readonly number[] | undefined): Painting => ({ size: of,
  rgba: paintSplit(of, (x, y) => {
    const i = (Math.floor(y * of.height) * of.width + Math.floor(x * of.width)) * 4, given = rgba.subarray(i, i + 4);
    return [...at(x, y, given) ?? given.subarray(0, 3)];
  }) });

/** The real host's answer, with these files installed as well. */
function installed(...files: string[]) {
  const nodes = structuredClone(info);
  for (const list of [nodes.UNETLoader.input.required.unet_name, nodes.CLIPLoader.input.required.clip_name, nodes.VAELoader.input.required.vae_name, nodes.ModelPatchLoader.input.required.name] as string[][][]) list[0]!.push(...files);
  return nodes;
}

async function setup(t: TestContext, { paint = perfect, files = setOneFiles, seeds = [101, 202], opening = scene.inner, concept = paintSplit(size, whole) }: {
  paint?: Paint; files?: string[]; seeds?: number[]; opening?: Box; concept?: Uint8Array } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'scenaria-trial-')), host = await trialHost(installed(...files), paint);
  t.after(async () => {
    await host.close();
    await rm(folder, { recursive: true });
  });
  const listed = async (file: string, bytes: Uint8Array | string) => {
    await writeFile(join(folder, file), bytes);
    return { file, sha256: sha256(bytes) };
  };
  const [x, y, right, bottom] = opening, at = { x: Math.round(x * size.width), y: Math.round(y * size.height) };
  const grid = { ...at, width: Math.round(right * size.width) - at.x, height: Math.round(bottom * size.height) - at.y };
  const raw = JSON.stringify({ criteria: await listed('criteria.md', '# Written <before> the first run'), seeds, cases: [{ name: 'large', about: 'Grid 6 by 5',
    text: 'A cartoon hill with a plain wooden frame, a green box on the left and a red box on the right.',
    picture: await listed('large.png', await png(concept)), regions: await listed('large.json', JSON.stringify({ grid })) }] });
  return { host, folder, out: join(folder, 'out'), list: await splitEdits(join(folder, 'inputs.json'), raw), raw };
}
const states = async (list: JobList, out: string) => Object.fromEntries(await Promise.all(list.jobs.map(async job => [job.id, (await readResult(out, job))?.state] as const)));

void test('every job is kept as the model gave it, with what it was asked, and set 1 gets the same inputs as today', async t => {
  const { host, out, list } = await setup(t);
  await runJobs(list, host.origin, out, async (jobs, folder) => {
    if (!existsSync(join(folder, 'index.html'))) assert.equal(host.state.graphs.length, 0, 'The page and its criteria come before the first request');
    await writePage(jobs, folder);
  }, quiet);
  assert.deepEqual(new Set(Object.values(await states(list, out))), new Set(['done']));
  assert.equal(host.state.graphs.length, 20, 'Two removals and three other edits, for two seeds and two sets');
  assert.deepEqual(host.state.graphs.map(usesSetOne), Array.from({ length: 20 }, (_, i) => i >= 10), 'All of today comes first');
  assert.ok(host.state.graphs.every(graph => !/\d+ ?(by|x|×) ?\d+/i.test(textOf(graph))), 'No request names a grid');

  const kept = [...host.state.pictures.values()].map(bytes => sha256(bytes)).sort(), raw: string[] = [], names: unknown[] = [];
  for (const { id, identity } of list.jobs) for (const file of (await readdir(join(out, id))).filter(name => /^(objects?|reels|frame|fill)[-0-9]*\.json$/.test(name))) {
    const record = await stored(join(out, id, file)), [picture] = record.raw;
    assert.deepEqual({ role: record.role, version: record.version, game: record.game, seed: record.seed }, identity);
    assert.equal(seedOf(record.graph), identity.seed);
    assert.equal(usesSetOne(record.graph), identity.version === 'set-1');
    raw.push(sha256(await readFile(join(out, picture!.file))));
    names.push(record.uploadedAs);
  }
  assert.deepEqual(raw.sort(), kept, 'The files are the ones the host sent, byte for byte');
  assert.deepEqual(names.sort(), host.state.graphs.map(graph => graph['9']!.inputs.image).sort(), 'Each record has the name that ComfyUI gave the picture');

  for (const step of ['objects/large/101/object-1', 'reels/large/101/reels', 'frame/large/101/frame', 'fill/large/101/fill']) {
    assert.deepEqual(await readFile(join(out, 'set-1', step + '-input.png')), await readFile(join(out, 'today', step + '-input.png')));
    const [one, other] = await Promise.all(['set-1', 'today'].map(async version => textOf((await stored(join(out, version, step + '.json'))).graph)));
    assert.equal(one, other);
  }
  // The fill gets the emptied background, clear where the frame and both objects hid it.
  const given = await decode(join(out, 'today/fill/large/101/fill-input.png')), at = (x: number, y: number) => given.subarray((Math.floor(y * size.height) * size.width + Math.floor(x * size.width)) * 4).subarray(0, 4);
  assert.deepEqual([[.22, .5], [.5, .5], [.12, .7], [.85, .7], [.05, .1]].map(([x, y]) => at(x!, y!)[3]), [0, 0, 0, 0, 255]);

  for (const version of ['today', 'set-1']) for (const role of ['objects', 'frame', 'fill']) {
    const { numbers, steps } = (await readResult(out, list.jobs.find(({ id }) => id === `${version}/${role}/large/101`)!))!;
    assert.ok(numbers['Pieces put back against the concept, of 255']! < 1, role);
    assert.ok(numbers['Change outside the mask, of 255']! < 1, role);
    assert.deepEqual(steps.map(({ seconds, peak }) => [seconds, peak]), steps.map(() => [2.5, 9 * 2 ** 30]));
  }
  const emptied = await decode(join(out, 'set-1/frame/large/101/kept-0.png'));
  assert.ok(near(emptied.subarray((110 * size.width + 83) * 4), scene.scenery(83.5 / size.width, 110.5 / size.height)), 'The emptied background shows the scenery');
  const page = await readFile(join(out, 'index.html'), 'utf8');
  assert.match(page, /# Written &#60;before&#62; the first run/);
  assert.match(page, /16 of 16 jobs are finished/);
  assert.match(page, /Pieces put back against the concept, of 255<\/dt><dd>not measured/);
  for (const [, file] of page.matchAll(/<img src="([^"]+)"/g)) assert.ok(existsSync(join(out, file!)), file);
});

void test('a failed try is recorded, what needs it is skipped, and a run cut off repeats only what is not done', async t => {
  let broken = true;
  const { host, out, list } = await setup(t, { paint: (graph, input) => {
    if (broken && seedOf(graph) === 101 && textOf(graph).includes(' on the right,') && !usesSetOne(graph)) throw new Error('Allocation on device');
    return perfect(graph, input);
  } });
  host.state.leaveAt = 8;
  await assert.rejects(runJobs(list, host.origin, out, writePage, quiet), /didn't answer \/prompt/);
  let now = await states(list, out);
  assert.deepEqual(['objects', 'reels', 'frame', 'fill'].map(role => now[`today/${role}/large/101`]), ['failed', 'skipped', 'skipped', 'skipped']);
  assert.deepEqual([now['today/fill/large/202'], now['set-1/objects/large/101']], ['done', undefined]);
  const page = await readFile(join(out, 'index.html'), 'utf8');
  assert.ok(page.includes('<img src="today/objects/large/101/object-2-input.png"'), 'The input of a failed request is on the page');
  assert.match(page, /Failed<\/strong>, seed 101: torch.OutOfMemoryError: Allocation on device/);
  assert.match(page, /Skipped<\/strong>, seed 101: Its input is missing, because today\/objects\/large\/101 isn’t done.<\/p><dl><dt>Numbers<\/dt><dd>not measured/);

  // The request that lost its answer was painted, so it is collected and not sent again. So is the left object of the failed try.
  Object.assign(host.state, { leaveAt: Infinity });
  broken = false;
  await runJobs(list, host.origin, out, writePage, quiet);
  assert.equal(host.state.graphs.length, 21, 'Twenty requests and the one that failed');
  now = await states(list, out);
  assert.deepEqual(new Set(Object.values(now)), new Set(['done']));
  assert.match(await readFile(join(out, 'index.html'), 'utf8'), /Failed before: torch.OutOfMemoryError/);
  await runJobs(list, host.origin, out, writePage, quiet);
  assert.equal(host.state.graphs.length, 21);
  const reels = list.jobs.find(({ id }) => id === 'today/reels/large/202')!;
  await writeFile(join(out, reels.id, 'result.json'), JSON.stringify({ ...await readResult(out, reels), state: 'failed' }));
  await writeFile(join(out, (await readResult(out, reels))!.steps[0]!.raw[0]!.file), 'x');
  await assert.rejects(runJobs(list, host.origin, out, writePage, quiet), /has changed since it was made/);
  await assert.rejects(runJobs({ ...list, inputs: 'other' }, host.origin, out, writePage, quiet), /holds another list/);
});

void test('a refused reel area keeps its picture, and says when only its height is refused', async t => {
  const high: Box = [.245, .08, .755, .5], concept = paintSplit(size, (x, y) => within(x, y, high) ? scene.panel : within(x, y, [.2, .02, .8, .56]) ? scene.rail : scene.scenery(x, y));
  const { host, out, list } = await setup(t, { concept, opening: high, seeds: [7], paint: (graph, input) => {
    const color = /one flat solid (.+?) color/.exec(textOf(graph))?.[1];
    // Set 1 paints two separate patches. Nothing else in this picture changes, so the later steps have little to work on.
    return [repaint(input!, (x, y) => color && within(x, y, high) && (!usesSetOne(graph) || x < .6 || x > .62) ? keys[color] : undefined)];
  } });
  await runJobs(list, host.origin, out, writePage, quiet);
  const [ours, theirs] = await Promise.all(['today', 'set-1'].map(async version => (await readResult(out, list.jobs.find(({ id }) => id === version + '/reels/large/7')!))!));
  assert.deepEqual([ours!.state, theirs!.state], ['done', 'done']);
  assert.match(ours!.notes.join(' '), /too far from the middle.*only for how high it lies/);
  assert.match(theirs!.notes.join(' '), /^The app refuses this area. .*split into separate parts\.$/);
  assert.deepEqual(Object.values(theirs!.numbers), [null, null]);
  assert.equal(theirs!.steps[0]!.raw.length, 1);
  const last = await readResult(out, list.jobs.find(({ id }) => id === 'today/fill/large/7')!);
  assert.deepEqual([last!.state, last!.reason], ['skipped', 'Nothing hides the background, because no piece was taken off it.']);
});

void test('a picture that is damaged or of another size fails, stays on the page, and is asked for again', async t => {
  const half = { width: 192, height: 112 }, turned = { width: 224, height: 384 }, plain = (of: Dimensions) => ({ size: of, rgba: paintSplit(of, () => [90, 90, 90]) });
  for (const [bad, reason] of [[plain(half), /192 by 112 pixels instead of 384 by 224/], [plain(turned), /224 by 384 pixels instead/], [Buffer.from('no picture'), /can’t be read/]] as const) {
    let broken = true;
    const { host, out, list } = await setup(t, { seeds: [101], paint: (graph, input) => broken ? [bad] : perfect(graph, input) });
    const one = { ...list, jobs: list.jobs.slice(0, 1) }, [job] = one.jobs;
    // The note of a request is written whole or not at all, and before the request is sent.
    const blocked = join(out, job!.id, 'object-1.pending.part');
    await mkdir(blocked, { recursive: true });
    await assert.rejects(runJobs(one, host.origin, out, writePage, quiet), /EISDIR|EPERM/);
    assert.deepEqual([host.state.graphs.length, existsSync(blocked.replace('.part', ''))], [0, false]);
    await rm(blocked, { recursive: true });
    await runJobs(one, host.origin, out, writePage, quiet);
    const failed = (await readResult(out, job!))!, { file } = failed.steps[0]!.raw[0]!;
    assert.equal(failed.state, 'failed');
    assert.match(failed.reason!, reason);
    broken = false;
    await runJobs(one, host.origin, out, writePage, quiet);
    assert.deepEqual([(await readResult(out, job!))!.state, host.state.graphs.length], ['done', 3]);
    assert.equal(sha256(await readFile(join(out, file))), sha256([...host.state.pictures.values()][0]!), 'The refused picture is still as it came');
    assert.ok((await readFile(join(out, 'index.html'), 'utf8')).includes(`<img src="${file}"`));
  }
});

void test('the page shows the background as the app puts it together, and tells a refused fill from a kept one', async t => {
  const patch: Box = [.42, .42, .58, .58];
  const { host, out, list } = await setup(t, { seeds: [101], paint: (graph, input) => textOf(graph).startsWith('Remove the') && !/ on the (left|right),/.test(textOf(graph))
    // The edit takes the rail off, and of the reels only a patch in the middle. So the app keeps the board with the background.
    ? [repaint(input!, (x, y) => (within(x, y, scene.outer) && !within(x, y, scene.inner)) || within(x, y, patch) ? scene.scenery(x, y) : undefined)]
    // Set 1 fills with what the background already shows. Today's models paint something new.
    : input!.rgba.some((value, i) => i % 4 === 3 && !value) ? [repaint(input!, (x, y, given) => given[3] ? undefined : usesSetOne(graph) ? scene.scenery(x, y) : [90, 40, 120])] : perfect(graph, input) });
  await runJobs(list, host.origin, out, writePage, quiet);
  const result = async (id: string) => (await readResult(out, list.jobs.find(job => job.id === id + '/large/101')!))!, middle = (rgba: Uint8Array) => [...rgba.subarray((112 * size.width + 192) * 4).subarray(0, 3)];
  for (const role of ['objects', 'frame', 'fill']) assert.deepEqual((await result('today/' + role)).pictures.slice(0, 2).map(({ label }) => label), ['Background the app keeps', 'Pieces put back']);
  const { steps: [step], pictures: [background] } = await result('today/frame'), [given, raw, kept] = await Promise.all([step!.input!, step!.raw[0]!, background!].map(({ file }) => decode(join(out, file))));
  assert.ok(near(middle(kept!), middle(given!)) && !near(middle(raw!), middle(given!)), 'The app puts the board back where the edit cleared a patch of it');
  const refused = await result('set-1/fill');
  assert.ok(refused.numbers['Marked area that changed, in percent. The app refuses less than 5']! < 5);
  assert.match(refused.notes[0]!, /^The app refuses this fill/);
  assert.deepEqual(refused.pictures.slice(0, 2).map(({ label }) => label), ['Background the app refuses', 'Pieces on the refused background']);
});

void test('the check only reads, and names just the files that are missing', async t => {
  const { host, folder, out, list, raw } = await setup(t, { files: [] });
  assert.deepEqual(await check(list, host.origin), { found: today, missing: setOneFiles, faults: [] });
  assert.deepEqual(host.state.asked, ['GET /object_info', 'GET /system_stats']);
  await assert.rejects(runJobs(list, host.origin, out, writePage, quiet), /Nothing was queued. Missing: flux-2-klein-4b/);
  assert.equal(host.state.asked.length, 4);
  const wrong: Graph = { 1: { class_type: 'KSampler', inputs: { model: ['2', 0], scheduler: 'none' } }, 2: { class_type: 'SaveImage', inputs: {} }, 3: { class_type: 'Unknown', inputs: {} } };
  const { faults } = await check({ probes: [{ label: 'x', graph: wrong }] }, host.origin);
  for (const fault of ['x: KSampler needs seed', 'x: KSampler takes no such model', 'x: KSampler doesn\'t know scheduler none', 'x: no node Unknown']) assert.ok(faults.includes(fault), fault);
  await writeFile(join(folder, 'large.png'), 'changed');
  await assert.rejects(splitEdits(join(folder, 'inputs.json'), raw), /large.png, needed for the concept of large, doesn't match/);
  await assert.rejects(readListed(folder, { file: 'none', sha256: '' }, 'a test'), /Can't open none, needed for a test/);
});

void test('inputs that name a case or a seed twice are refused', async t => {
  const { folder, raw } = await setup(t);
  for (const twice of [raw.replace('[101,202]', '[101,202,101]'), raw.replace(/"cases":\[(.+)\]/, '"cases":[$1,$1]')]) {
    assert.notEqual(twice, raw);
    await assert.rejects(splitEdits(join(folder, 'inputs.json'), twice), /a case or a seed twice: (101, 202, 101|large, large)$/);
  }
});

void test('an opening outside its concept is refused', async t => {
  await assert.rejects(setup(t, { opening: [.2, .2, 1.01, .8] }), /The opening of large lies outside its concept/);
});

void test('the measured difference is known on made-up pictures', () => {
  const a = Uint8Array.of(10, 10, 10, 255, 0, 0, 0, 255), b = Uint8Array.of(13, 10, 7, 0, 90, 0, 0, 255);
  assert.deepEqual([difference(a, b), difference(a, b, pixel => pixel === 0), difference(a, b, () => false)], [16, 2, null]);
});

void test('a second list with concepts and whole splits runs without set 1, and stays with the seed it fell back to', async t => {
  let broken = true;
  const { host, out } = await setup(t, { files: [], paint: (graph, input) => {
    if (broken && textOf(graph).startsWith('Game 2') && seedOf(graph) === 11) throw new Error('No concept');
    // ComfyUI goes away while the first split of game 2 runs, on its second seed.
    if (broken && textOf(graph).startsWith('A hill') && seedOf(graph) === 12) host.state.leaveAt = 0;
    return perfect(graph, input);
  } });
  const seeds = [11, 12, 13], games = ['game-1', 'game-2', 'game-3', 'pond'], versions = ['version-1', 'version-2'];
  const request = (game: string, version: string, seed: number, prefix: string) => prepareConcept({ requestId: 'trial', seed, workflow: { id: 'flux-concept', version: 'v1' },
    operation: { kind: 'concept', prompt: game.replace('game-', 'Game '), instructions: version, dimensions: size, references: [] } }, prefix);
  // Built again for every run, as the command does.
  const build = (): JobList => {
    const concepts = games.flatMap(game => versions.flatMap(version => seeds.map(seed => new Job({ role: 'concept', version, game, seed }, [], async (ask): Promise<Outcome<Uint8Array>> => {
      const { pictures: [made] } = await ask('concept', prefix => request(game, version, seed, prefix));
      return { made: made!, pictures: [], numbers: {}, notes: [] };
    }))));
    // The app's own three splits, on the first concept that worked.
    const splits = games.slice(0, 3).flatMap(game => (['model', 'mix', 'staged'] as const).map(arm => {
      const tries = concepts.filter(({ identity }) => identity.game === game && identity.version === 'version-2');
      return new Job({ role: 'split-' + arm, version: 'version-2', game, seed: 'first' }, [], async (ask, given, first) => {
        const chosen = await first(tries);
        const { layers } = await runCandidate(arm, ask, 'A hill, a green box on the left and a red box on the right', Number(chosen.identity.seed), await given(chosen), { size });
        return { made: undefined, pictures: [{ label: 'Background', size, pixels: layers!.background }], numbers: {}, notes: [] };
      });
    }));
    return { name: 'synthetic', title: 'Synthetic', criteria: 'None', inputs: 'synthetic', games: games.map(name => ({ name, about: name })), jobs: [...concepts, ...splits],
      probes: [{ label: 'concept', graph: request('x', 'x', 1, 'x').graph }, { label: 'splitter', graph: splitterGraph('x', 1, 'x') }] };
  };
  await assert.rejects(runJobs(build(), host.origin, out, writePage, quiet), /didn't answer/);
  const second = build(), before = await states(second, out);
  assert.equal(second.jobs.length, 33);
  assert.deepEqual([...versions.map(version => before[version + '/concept/game-2/11']), before['version-2/split-model/game-2/first']], ['failed', 'failed', undefined]);
  Object.assign(host.state, { leaveAt: Infinity });
  broken = false;
  await runJobs(second, host.origin, out, writePage, quiet);
  assert.deepEqual(new Set(Object.values(await states(second, out))), new Set(['done']), 'Also the concepts of seed 11, which came too late for the splits');
  assert.ok(host.state.graphs.every(graph => !usesSetOne(graph)));
  assert.equal(host.state.graphs.filter(graph => textOf(graph).startsWith('Game 2') && seedOf(graph) === 11).length, 4, 'Once for each version and run. A split never sends it again');
  for (const { id, identity: { role, game } } of second.jobs.slice(24)) {
    const seed = game === 'game-2' ? 12 : 11, files = (await readdir(join(out, id))).filter(name => name.endsWith('.json') && name !== 'result.json');
    assert.ok(files.length, role);
    for (const record of await Promise.all(files.map(file => stored(join(out, id, file))))) assert.deepEqual([record.seed, seedOf(record.graph)], [seed, seed]);
  }
  const page = await readFile(join(out, 'index.html'), 'utf8'), [, game2] = page.split(/<h2>game-[23]</);
  assert.equal(game2!.split('<h3>split-model')[1]!.match(/Finished<\/strong>, seed 12</g)?.length, 3);
  assert.match(page, /<th>version-1<\/th><th>version-2<\/th>/);
  const sent = host.state.graphs.length;
  await runJobs(build(), host.origin, out, writePage, quiet);
  assert.equal(host.state.graphs.length, sent);
});
