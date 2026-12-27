import assert from 'node:assert/strict';
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { type TestContext } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { layerSeed, subjects } from '../worker/build-art.ts';
import { buildHandler, buildResolver, renderBuild } from '../worker/build.ts';
import { conceptHandler } from '../worker/concepts.ts';
import { runTurn } from '../worker/runner.ts';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import { applyRemoval, assignLayers, frameFromEdit, framePhrase, matchColors, removalWords, surrounds } from '../../../libs/scenaria/concept-layers/assembly.ts';
import { readDirection } from '../worker/directions.ts';
import { splitLayers, type Picture } from '../../../libs/scenaria/concept-layers/index.ts';
import { ConceptState, FrozenApproval, OperationResult, StartedConcept, type ImageOperations } from '../../../libs/scenaria/contracts/index.ts';
import { submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { renderSize } from '../../../libs/scenaria/provider/design.ts';
import { prepareLayer } from '../../../libs/scenaria/provider/layers.ts';
import { chooseKeyColor, findReelArea } from '../../../libs/scenaria/provider/reel-area.ts';
import { getJob, runningClaim } from '../../../libs/scenaria/queue/index.ts';
import { openScene } from '../../../libs/scenaria/revisions/index.ts';
import { composite, gridSprites, type Sprite } from '../../../libs/scenaria/scene/index.ts';
import { fitGrid } from '../../../libs/scenaria/scene/fit-grid.ts';
import { appPlan, assembleSplit, buildToday, cardTurn, conceptInstructions, conceptSize, findReels,
  framelessInstructions, JobFailed, runCandidate, savedJobs, splitter, Unfinished, views, type RunJob } from '../tools/trial-layers.ts';
import { conceptInstructions as versionedInstructions } from '../../../libs/scenaria/provider/workflows.ts';
import { conceptFixture } from './concept-fixture.ts';
import { score, tally, type Marks, type Outcome } from './layer-scoring.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';

type Size = { width: number; height: number };
type Rgb = readonly [number, number, number];
// Half the concept's size, so the tests stay quick.
const size: Size = { width: 576, height: 336 };
const { width, height } = size;
const text = 'Moonlit harbor at night, hand-painted gouache style. A weathered driftwood frame bound with rope. '
  + 'On the left, a brass diving bell. On the right, a coil of rope.';

// ---------------------------------------------------------------- a scene made from known layers

const within = (x: number, y: number, [left, top, right, bottom]: readonly number[]) => x >= left! && x < right! && y >= top! && y < bottom!;
const outer = [115, 50, 460, 280], inner = [140, 75, 435, 255];
const objects = [[45, 165, 135, 320], [440, 170, 530, 320]];
const inObject = (x: number, y: number) => objects.findIndex(box => within(x, y, box));
const inRails = (x: number, y: number) => within(x, y, outer) && !within(x, y, inner);

const scenery = (x: number, y: number): Rgb => [40 + Math.floor(x / 6), 70 + Math.floor(y / 4), 150];
const rail: Rgb = [196, 150, 60], panel: Rgb = [66, 44, 40], colors: Rgb[] = [[40, 170, 90], [190, 60, 60]];

function paint(at: (x: number, y: number) => readonly number[], to: Size = size) {
  const pixels = new Uint8Array(to.width * to.height * 4).fill(255);
  for (let y = 0; y < to.height; y++) for (let x = 0; x < to.width; x++) pixels.set(at(x, y), (y * to.width + x) * 4);
  return pixels;
}
const framed = (x: number, y: number) => inRails(x, y) ? rail : within(x, y, inner) ? panel : scenery(x, y);
const concept = paint((x, y) => colors[inObject(x, y)] ?? framed(x, y));
const bare = paint(framed), open = paint(scenery);
const keyed = (picture: Uint8Array) => {
  const hues = { 'bright green': [0, 255, 0], 'bright magenta': [255, 0, 255], 'bright blue': [0, 80, 255], 'bright yellow': [255, 240, 0] };
  const color = hues[chooseKeyColor(picture).name];
  return paint((x, y) => within(x, y, inner) ? color : [...picture.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)]);
};
const equal = (a: Uint8Array, b: Uint8Array) => assert.ok(Buffer.from(a.buffer, a.byteOffset, a.length).equals(Buffer.from(b.buffer, b.byteOffset, b.length)));
const at = (rgba: Uint8Array, x: number, y: number) => [...rgba.subarray((y * width + x) * 4, (y * width + x) * 4 + 3)];
const near = (a: readonly number[], b: readonly number[], by = 2) => a.every((value, i) => Math.abs(value - b[i]!) <= by);

/** Plays a model that makes no mistake. The layer-splitting one returns the frame as a layer only when asked to. */
function perfect(options: { splitsFrame?: boolean; frameless?: boolean } = {}) {
  const asked: { name: string; graph: Record<string, { inputs: Record<string, unknown> }>; upload?: Uint8Array | undefined }[] = [];
  const run: RunJob = async (name, prepare) => {
    const job = await prepare('same-prefix');
    asked.push({ name, graph: job.graph, upload: job.upload && new Uint8Array(await sharp(job.upload.bytes).ensureAlpha().raw().toBuffer()) });
    const one = (rgba: Uint8Array) => ({ pictures: [rgba], seconds: 1 });
    if (name === 'staged-object-0') return one(paint((x, y) => inObject(x, y) === 1 ? colors[1]! : framed(x, y)));
    if (name === 'staged-object-1') return one(bare);
    if (name.endsWith('-reels')) return one(options.frameless ? asked.at(-1)!.upload! : keyed(asked.at(-1)!.upload!));
    if (name.endsWith('-frame')) return one(open);
    const from = (x: number) => (x + .5) * .75;
    const layer = (inside: (x: number, y: number) => readonly number[] | undefined) => paint((x, y) => {
      const color = inside(from(x), from(y));
      return color ? [...color, 255] : [0, 0, 0, 12];
    }, splitter.size);
    return { seconds: 1, pictures: [paint((x, y) => at(concept, Math.floor(from(x)), Math.floor(from(y))), splitter.size),
      paint((x, y) => (options.splitsFrame ? scenery : framed)(from(x), from(y)), splitter.size),
      layer((x, y) => options.splitsFrame && inRails(x, y) ? rail : undefined), layer((x, y) => colors[inObject(x, y)])] };
  };
  return { run, asked };
}

function folder(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-trial-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ---------------------------------------------------------------- held to the app

void test('the plan and the concept wording are the app\'s own', async t => {
  const f = await conceptFixture();
  t.after(() => f.close());
  const started = StartedConcept.parse((await f.request('/concepts', { requestId: 'new', payload: { kind: 'concept', prompt: 'A harbor', dimensions: conceptSize, references: [] } })).json());
  let sent: string | undefined;
  const provider: ImageOperations = {
    available() { return Promise.resolve(true); },
    async run({ requestId, workflow, operation }) {
      assert.equal(operation.kind, 'concept');
      const { dimensions, prompt, references, instructions } = operation;
      sent = instructions;
      const rgba = new Uint8Array(conceptSize.width * conceptSize.height * 4).fill(255);
      const ids = { requestId, workflow, dimensions, provider: 'fixture', model: 'test' };
      return { ...ids, rgba, png: await sharp(rgba, { raw: { ...dimensions, channels: 4 } }).png().toBuffer(),
        provenance: { ...ids, prompt, references, instructions, seed: 42, settings: {} } };
    },
  };
  await runTurn(f.worker, provider, conceptHandler(f.worker, f.artworkRoot));
  assert.equal(sent, versionedInstructions({ id: 'flux-concept', version: 'v2' }));
  assert.equal(conceptInstructions, versionedInstructions({ id: 'flux-concept', version: 'v1' }));
  assert.equal(framelessInstructions, 'Landscape game painting, straight-on view. Put one distinct foreground object at each lower side. No text.');
  const { directions } = ConceptState.parse((await f.request('/projects/' + started.project.projectId + '/concepts')).json());
  const { grid, elements, roots, source } = directions[0]!.plan;
  const ours = appPlan(conceptSize);
  assert.deepEqual({ grid, elements, roots, source }, { grid: ours.grid, elements: ours.elements, roots: ours.roots, source: ours.source });
});

void test('the reel area is the app\'s edit, mask and refusal', async () => {
  const { run, asked } = perfect();
  const { mask } = await findReels(run, 'model-reels', bare, size, 9601);
  const theirs = await prepareLayer({ requestId: 'app', seed: 9601, workflow: { id: 'flux-reel-area', version: 'v1' },
    operation: { kind: 'reelArea', sourceId: 'concept', dimensions: size } }, 'same-prefix', () => promiseOf(() => ({ source: bare })), new AbortController().signal);
  assert.deepEqual(asked[0]!.graph, theirs.graph);
  equal(asked[0]!.upload!, bare);
  const { mask: expected } = findReelArea(bare, keyed(bare), size, chooseKeyColor(bare));
  equal(mask!, expected!);
  const refused = await findReels(perfect({ frameless: true }).run, 'model-reels', open, size, 9601);
  assert.equal(refused.mask, undefined);
  assert.match(refused.refused, /no clear reel area/);
});

void test('a candidate\'s screen is the shared split drawn by the app', () => {
  const gray = (test: (x: number, y: number) => boolean): Picture => ({ ...size,
    pixels: Uint8Array.from({ length: width * height }, (_, i) => test(i % width, Math.floor(i / width)) ? 255 : 0) });
  const picture = (pixels: Uint8Array): Picture => ({ ...size, pixels });
  const reel = gray((x, y) => within(x, y, inner));
  const split = { foreground: gray((x, y) => inObject(x, y) >= 0), background: picture(open),
    frame: { coverage: gray((x, y) => within(x, y, outer)), fill: picture(bare) }, carriesPanel: true };
  const { layers, screen } = assembleSplit(concept, size, split, bare, reel.pixels);
  const theirs = splitLayers({ concept: picture(concept), foreground: split.foreground, background: split.background, frame: split.frame,
    panel: reel, panelFill: picture(bare), reelMask: reel });
  assert.deepEqual(layers.measures, theirs.measures);
  assert.equal(layers.measures.atRest.faults, 0);
  for (const name of ['background', 'panel', 'frame', 'foreground'] as const) equal(layers[name]!, theirs[name]!);

  assert.deepEqual(screen.grid.opening, { x: 140, y: 75, width: 295, height: 180 });
  const mask = new Uint8Array(width * height * 4).fill(255);
  reel.pixels.forEach((value, i) => mask.fill(value, i * 4, i * 4 + 3));
  const still = { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 };
  const flat = (imageId: 'background' | 'panel' | 'frame' | 'foreground', tx = 0): Sprite =>
    ({ elementId: imageId, kind: 'artwork', imageId, size: size, opacity: 1, tint: '#ffffff', transform: { ...still, tx } });
  const images = new Map([['reel-mask', mask], ...(['background', 'panel', 'frame', 'foreground'] as const).map(name => [name, theirs[name]!] as const)]);
  const reels = (offset: number, tx = 0) => gridSprites({ ...appPlan(size).grid, opening: screen.grid.opening, maskId: 'reel-mask' }, size, 'reels', offset, { ...still, tx });
  equal(screen.draw({ offset: .5 }), composite(size, [flat('background'), flat('panel'), ...reels(.5), flat('frame'), flat('foreground')], images));
  equal(screen.draw({ hide: ['foreground'] }), composite(size, [flat('background'), flat('panel'), ...reels(0), flat('frame')], images));
  equal(screen.draw({ hide: ['foreground', 'reels'] }), theirs.background);
  equal(screen.draw({ foreground: 12, reels: 6 }), composite(size, [flat('background'), flat('panel', 6), ...reels(0, 6), flat('frame', 6), flat('foreground', 12)], images));
  assert.equal(Object.keys(views(screen)).length, 7);
});

// ---------------------------------------------------------------- the candidates

void test('wording comes from the concept\'s text, or is fixed', () => {
  const { objects: edits, frame } = removalWords(readDirection(text));
  assert.equal(edits.length, 2);
  assert.match(edits[0]!, /^Remove the brass diving bell on the left, with anything loose lying beside it\. Show what is behind it\. Keep everything else/);
  assert.match(edits[1]!, /^Remove the coil of rope on the right,/);
  assert.match(frame, /^Remove the weathered driftwood frame bound with rope in the middle of the picture/);
  assert.equal(framePhrase(readDirection('A quiet harbor at night.').finish), 'the large frame');
  const plain = removalWords(readDirection('A quiet harbor at night.'));
  assert.equal(plain.objects.length, 1);
  assert.match(plain.objects[0]!, /^Remove everything that stands in front of the frame/);
});

void test('staged removal recovers known layers', async () => {
  const { run, asked } = perfect();
  const { screen, layers, refused } = await runCandidate('staged', run, text, 7, concept, { size });
  assert.equal(refused, undefined);
  assert.deepEqual(asked.map(job => job.name), ['staged-object-0', 'staged-object-1', 'staged-reels', 'staged-frame']);
  // Every edit starts from the picture the one before it left.
  equal(asked[0]!.upload!, concept);
  assert.ok(near(at(asked[1]!.upload!, 75, 250), scenery(75, 250)) && near(at(asked[1]!.upload!, 500, 250), colors[1]!));
  assert.ok(asked.every(job => Object.values(job.graph).some(({ inputs }) => inputs.seed === 7 || inputs.noise_seed === 7)));
  checkScreen(screen!, layers!, true);
});

void test('the model alone and the mix differ only where the model left the frame in the background', async () => {
  const split = perfect({ splitsFrame: true });
  const model = await runCandidate('model', split.run, text, 7, concept, { size }), mix = await runCandidate('mix', split.run, text, 7, concept, { size });
  assert.equal(model.rule, 'hole');
  assert.deepEqual(split.asked.map(job => job.name), ['model-split', 'model-reels', 'model-split', 'model-reels']);
  equal(model.screen!.draw(), mix.screen!.draw());
  checkScreen(model.screen!, model.layers!, true);

  const kept = perfect();
  const alone = await runCandidate('model', kept.run, text, 7, concept, { size }), mixed = await runCandidate('mix', kept.run, text, 7, concept, { size });
  assert.equal(alone.rule, 'none');
  assert.deepEqual(kept.asked.map(job => job.name), ['model-split', 'model-reels', 'model-split', 'model-reels', 'mix-frame']);
  checkScreen(alone.screen!, alone.layers!, false);
  checkScreen(mixed.screen!, mixed.layers!, true);
});

function checkScreen(screen: NonNullable<Awaited<ReturnType<typeof runCandidate>>['screen']>, layers: ReturnType<typeof splitLayers>, separated: boolean) {
  assert.equal(screen.frameSeparated, separated);
  assert.equal(layers.measures.atRest.faults, 0);
  assert.ok(layers.measures.atRest.over10 < .02, String(layers.measures.atRest.over10));
  const rest = screen.draw(), hidden = screen.draw({ hide: ['foreground'] });
  for (const [x, y] of [[10, 10], [75, 250], [130, 60], [500, 250], [125, 200]] as const) {
    assert.ok(near(at(rest, x, y), at(concept, x, y)), `at rest ${x},${y}`);
    assert.ok(near(at(hidden, x, y), framed(x, y), 6), `behind ${x},${y}: ${at(hidden, x, y).join(',')}`);
  }
  const open = screen.draw({ hide: ['foreground', 'reels'] });
  assert.ok(near(at(open, 130, 60), separated ? scenery(130, 60) : rail, 6));
}

void test('a refusal ends a candidate, with no more edits', async () => {
  const { run, asked } = perfect({ frameless: true });
  const { refused, screen } = await runCandidate('staged', run, text, 7, concept, { size });
  assert.match(refused!, /no clear reel area/);
  assert.equal(screen, undefined);
  assert.equal(asked.at(-1)!.name, 'staged-reels');
});

void test('one edit takes only what it changed, and a change away from the reels is no frame', () => {
  const none = { bare: concept, foreground: new Uint8Array(width * height) };
  // The edit also shifts the whole picture's color a little.
  const drifted = paint((x, y) => (inObject(x, y) === 1 ? colors[1]! : framed(x, y)).map(value => value + 4));
  const state = applyRemoval(concept, size, none, drifted);
  assert.equal(state.foreground[250 * width + 75], 1);
  assert.equal(state.foreground[250 * width + 500], 0);
  assert.deepEqual(at(state.bare, 500, 250), [...colors[1]!]);
  assert.deepEqual(at(state.bare, 300, 20), [...scenery(300, 20)]);
  const reel = Uint8Array.from({ length: width * height }, (_, i) => within(i % width, Math.floor(i / width), inner) ? 255 : 0);
  assert.deepEqual(frameFromEdit(bare, bare, size, reel), {});
  assert.deepEqual(frameFromEdit(concept, bare, size, reel), {});
  assert.equal(frameFromEdit(bare, open, size, reel).carriesPanel, true);
});

void test('a fill loses its shade at the edge of a hidden area, and a glow beside it isn\'t spread', () => {
  const hidden = Uint8Array.from({ length: width * height }, (_, i) => within(i % width, Math.floor(i / width), [200, 100, 300, 200]) ? 1 : 0);
  const shaded = paint((x, y) => scenery(x, y).map(value => value - 7));
  const matched = matchColors(shaded, open, hidden, size);
  for (const [x, y] of [[195, 150], [203, 150], [250, 103]] as const) assert.ok(near(at(matched, x, y), scenery(x, y)), `${x},${y}: ${at(matched, x, y).join(',')}`);
  const lit = paint((x, y) => within(x, y, [300, 100, 330, 200]) ? [255, 255, 40] : scenery(x, y));
  assert.ok(near(at(matchColors(open, lit, hidden, size), 296, 150), scenery(296, 150)));
});

void test('a frame shorter than its opening still surrounds it, and one side alone doesn\'t', () => {
  const mask = (test: (x: number, y: number) => boolean, value: number) => Uint8Array.from({ length: width * height }, (_, i) => test(i % width, Math.floor(i / width)) ? value : 0);
  const reel = mask((x, y) => within(x, y, inner), 255);
  assert.ok(surrounds(mask((x, y) => within(x, y, [60, 20, 500, 180]) && !within(x, y, [100, 50, 470, 180]), 1), reel, size));
  assert.ok(!surrounds(mask((x, y) => within(x, y, [60, 20, 100, 280]), 1), reel, size));
});

void test('the layer rule takes a hole, then a plain panel, then a frame open below', () => {
  const size = { width: 384, height: 224 };
  const plate = paint(() => [90, 120, 150], size);
  const layer = (inside: (x: number, y: number) => readonly number[] | false) => paint((x, y) => {
    const color = inside(x, y);
    return color ? [...color, 255] : [0, 0, 0, 0];
  }, size);
  const big = [80, 40, 300, 190], hole = [100, 60, 280, 170];
  const ring = layer((x, y) => within(x, y, big) && !within(x, y, hole) && rail);
  const arch = layer((x, y) => within(x, y, big) && !within(x, y, [100, 60, 280, 190]) && rail);
  const board = layer((x, y) => within(x, y, big) && (within(x, y, hole) ? panel : (x + y) % 8 < 4 ? rail : [90, 60, 20]));
  const object = layer((x, y) => within(x, y, [20, 120, 90, 210]) && colors[0]!);
  const found = (...front: Uint8Array[]) => {
    const { frame, found: rule } = assignLayers([plate, plate, ...front], size);
    return [frame, rule];
  };
  assert.deepEqual(found(object, ring), [3, 'hole']);
  assert.deepEqual(found(board, object), [2, 'panel']);
  assert.deepEqual(found(board, ring), [3, 'hole']);
  assert.deepEqual(found(arch, object), [2, 'open bottom']);
  assert.deepEqual(found(object, layer(() => false)), [undefined, undefined]);
  // Where the frame lies over an object's layer, the frame is what shows.
  const { split } = assignLayers([plate, plate, object, ring], size);
  assert.deepEqual([split.foreground.pixels[150 * 384 + 40], split.foreground.pixels[150 * 384 + 85]], [255, 0]);
});

void test('the grid fills the mask, whatever its corners do', () => {
  const size = { width: 200, height: 120 }, { grid } = appPlan(conceptSize);
  const round = Uint8Array.from({ length: 200 * 120 }, (_, i) => {
    const x = i % 200, y = Math.floor(i / 200);
    const dx = Math.max(40 - x, x - 159, 0), dy = Math.max(30 - y, y - 89, 0);
    return Math.hypot(dx, dy) < 10 ? 255 : 0;
  });
  const { opening } = fitGrid(round, size, grid);
  assert.ok(opening.x >= 31 && opening.x <= 40 && opening.width >= 120 && opening.width <= 138, JSON.stringify(opening));
  assert.ok(opening.y >= 21 && opening.y <= 30 && opening.height >= 60 && opening.height <= 78, JSON.stringify(opening));
});

// ---------------------------------------------------------------- the baseline

void test('the baseline keeps the app\'s order, seeds and retry limit', async () => {
  const plain = new Uint8Array(conceptSize.width * conceptSize.height * 4).fill(255);
  const jobs: { name: string; seed: unknown }[] = [];
  const run: RunJob = async (name, prepare) => {
    const { graph } = await prepare('same-prefix');
    jobs.push({ name, seed: Object.values(graph).map(({ inputs }) => inputs.seed ?? inputs.noise_seed).find(seed => seed !== undefined) });
    if (name.startsWith('plate')) return { pictures: [plain], seconds: 40 };
    // No silhouette, so no cutout.
    return { pictures: [new Uint8Array(768 * 768 * 4)], seconds: 30 };
  };
  const { attempts, stopped, screen } = await buildToday(run, text, 7101, plain);
  assert.equal(screen, undefined);
  assert.match(stopped, /^The build stopped at the frame: /);
  assert.deepEqual(jobs.map(job => job.name), ['plate-0', 'frame-0', 'frame-1', 'frame-2']);
  assert.deepEqual(subjects(appPlan(conceptSize)).map(({ id }) => id), ['plate', 'frame', 'left', 'right']);
  const seed = (id: string, stepRetries: number) => layerSeed({ id: '7101', stepRetries }, id);
  assert.deepEqual(jobs.map(job => job.seed), [seed('plate', 0), seed('frame', 0), seed('frame', 1), seed('frame', 2)]);
  assert.deepEqual(attempts.map(({ layer, rejected }) => [layer, !!rejected]), [['plate', false], ['frame', true], ['frame', true], ['frame', true]]);
  // A lost connection is nobody's result.
  await assert.rejects(buildToday(() => { return promiseOf(() => { throw new Unfinished('gone'); }); }, text, 7101, plain), Unfinished);
});

void test('a finished baseline asks for and draws what the app\'s build does', async t => {
  // Words that name no objects, so the app has to tell the first prop from the second.
  const words = 'Moonlit harbor at night, hand-painted gouache style. A weathered driftwood frame bound with rope.';
  const plain = paint((x, y) => [90 + x % 7, 120 + y % 5, 160], conceptSize);
  const playing = (kind: string, size: Size, half: { x: number; y: number }) => {
    // A frame or prop that covers the middle of its painting, with a hole where the reels go.
    const picture = new Uint8Array(size.width * size.height * 4);
    for (let y = 0; y < size.height; y++) for (let x = 0; x < size.width; x++) {
      const across = Math.abs((x + .5) / size.width - .5), down = Math.abs((y + .5) / size.height - .5);
      const covered = kind === 'frame' ? Math.max(across, down) < .48 && (across > half.x || down > half.y) : across < .25 && down < .4;
      picture.set([kind === 'frame' ? 190 : 60, 100 + x % 9, 70 + y % 11, covered ? 255 : 0], (y * size.width + x) * 4);
    }
    return picture;
  };
  const plan = appPlan(conceptSize), { opening } = plan.grid;
  const answers = () => {
    const tries = new Map<string, number>();
    return (id: string) => {
      const step = tries.get(id) ?? 0;
      tries.set(id, step + 1);
      if (id === 'plate') return paint((x, y) => [30 + x % 40, 60 + y % 30, 90], conceptSize);
      const { kind, region } = subjects(plan).find(subject => subject.id === id)!, size = renderSize(region, 768);
      // The frame and the left prop come out empty once, so both sides retry.
      return step === 0 && id !== 'right' ? new Uint8Array(size.width * size.height * 4)
        : playing(kind, size, { x: opening.width / region.width / 2, y: opening.height / region.height / 2 });
    };
  };

  // The app: its build handler and artwork store, with only the pictures played.
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-trial-')), root = join(dir, 'art'), db = openDatabase(join(dir, 'db.sqlite'));
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.migrate(appMigrations);
  const store = artworkStore(db, root);
  const ownerId = db.write(tx => insertAccount(tx, 'ada', 'fixture'));
  const { project: { projectId, sceneId } } = db.write(tx => createProject(tx, ownerId, { requestId: 'new', name: 'Harbor' }));
  const payload = FrozenApproval.parse({ kind: 'build', approval: { ...plan, projectId, sceneId }, references: [] });
  const stage = await store.stagePublication(projectId, {
    variant: { id: plan.conceptId, sourceId: plan.conceptId, assetId: 'concept', pivot: { x: 0, y: 0 },
      crop: { source: conceptSize, region: { x: 0, y: 0, ...conceptSize }, output: conceptSize } },
    workflow: { id: 'flux-concept', version: 'v1' }, prompt: words, model: 'fixture', provider: 'fixture', settings: {}, derivatives: [], references: [],
  }, [{ id: plan.conceptId, bytes: await sharp(plain, { raw: { ...conceptSize, channels: 4 } }).png().toBuffer() }]);
  const { id: jobId } = db.write(tx => {
    stage(tx);
    return submitJob(tx, projectId, 'build', payload, { artDirection: words, previews: [], issues: [],
      workflows: { inpaint: { id: 'flux-scenery', version: 'v1' }, regenerate: { id: 'flux-artwork', version: 'v2' } } });
  });
  const guard = () => payload, resolver = buildResolver(db, root, guard);
  type Asked = { id: string; graph: unknown; uploads: boolean };
  const theirs: Asked[] = [], answer = answers();
  const provider: ImageOperations = {
    available() { return Promise.resolve(true); },
    async run(input, signal) {
      const layer = await prepareLayer(input, 'same-prefix', (operation, abort) => resolver(db.read(tx => runningClaim(tx, input.requestId))!, operation, abort), signal);
      const { operation } = input;
      const id = operation.kind === 'inpaint' ? 'plate' : subjects(plan).find(({ region }) => 'region' in operation && isDeepStrictEqual(region, operation.region))!.id;
      theirs.push({ id, graph: layer.graph, uploads: !!layer.upload });
      const decoded = answer(id);
      const original = await sharp(decoded, { raw: { ...layer.size, channels: 4 } }).png().toBuffer();
      const { result, provenance: { operation: asked, processing, seed, settings, ...rest }, variant } = await layer.finish(decoded);
      return OperationResult.parse({ ...result, layer: { operation: asked, processing, original, variant, seed, settings,
        ...('crop' in rest && { opening: rest.opening, lighting: rest.lighting, lightingClearance: rest.lightingClearance }) } });
    },
  };
  const handler = buildHandler(db, root, guard), state = () => db.read(tx => getJob(tx, projectId, jobId))!.state;
  for (let turn = 0; turn < 12 && state() !== 'completed'; turn++) await runTurn(db, provider, handler);
  assert.equal(state(), 'completed');
  const { scene } = db.read(tx => openScene(tx, { ownerId, projectId }));
  assert.ok(scene.state === 'built');

  // The trial: the job's own id stands in for the seed, because the app derives each layer's seed from it.
  const ours: Asked[] = [], reply = answers();
  const { attempts, screen, stopped } = await buildToday(async (name, prepare) => {
    const { graph, upload } = await prepare('same-prefix'), id = name.replace(/-\d$/, '');
    ours.push({ id, graph, uploads: !!upload });
    return { pictures: [reply(id)], seconds: 1 };
  }, words, jobId, plain);
  assert.equal(stopped, undefined);
  assert.deepEqual(attempts.map(({ layer, rejected }) => [layer, !!rejected]),
    [['plate', false], ['frame', true], ['frame', false], ['left', true], ['left', false], ['right', false]]);
  assert.deepEqual(ours, theirs);
  for (const offset of [0, .5]) equal(screen.draw({ offset }), (await renderBuild(store, scene, offset)).rgba);

  // The views the marks use: hiding the foreground leaves the props out, and drift moves them by themselves.
  const { x, y, width, height } = subjects(plan)[2]!.region, edge = Math.floor(x + width * .25), row = Math.floor(y + height / 2);
  const color = (rgba: Uint8Array, column: number) => [...rgba.subarray((row * conceptSize.width + column) * 4, (row * conceptSize.width + column) * 4 + 3)];
  const rest = screen.draw(), hidden = screen.draw({ hide: ['foreground'] }), drifted = screen.draw({ foreground: -12 });
  assert.ok(!near(color(rest, edge + 6), color(rest, edge - 6), 20));
  assert.deepEqual(color(drifted, edge - 6), color(rest, edge + 6));
  assert.deepEqual(color(hidden, edge + 6), color(screen.layers.background, edge + 6));
});

// ---------------------------------------------------------------- runs

void test('a finished or failed job is never run again', async t => {
  const dir = folder(t);
  const rgba = new Uint8Array(4 * 4 * 4).fill(200);
  const png = await sharp(rgba, { raw: { width: 4, height: 4, channels: 4 } }).png().toBuffer();
  let asked = 0, reply: () => Promise<{ pngs: Buffer[]; seconds: number }> = () => promiseOf(() => ({ pngs: [png, png], seconds: 12 }));
  const lines: string[] = [];
  const run = savedJobs(dir, async () => { asked++; return reply(); }, line => { return promiseOf(() => { lines.push(line); }); });
  const job = () => ({ graph: {}, output: '8' });
  const first = await run('good', job), second = await run('good', job);
  assert.deepEqual([first.pictures.length, first.seconds, asked], [2, 12, 1]);
  assert.deepEqual(second, first);
  equal(first.pictures[0]!, rgba);
  reply = () => { return promiseOf(() => { throw new Error('ComfyUI could not finish x'); }); };
  await assert.rejects(run('bad', job), JobFailed);
  await assert.rejects(run('bad', job), JobFailed);
  assert.equal(asked, 2);
  reply = () => { return promiseOf(() => { throw new TypeError('fetch failed'); }); };
  await assert.rejects(run('lost', job), Unfinished);
  assert.ok(!existsSync(join(dir, 'lost.json')));
  reply = () => promiseOf(() => ({ pngs: [png], seconds: 3 }));
  assert.equal((await run('lost', job)).seconds, 3);
  assert.deepEqual(lines.map(line => line.split(' ')[0]), ['good', 'bad', 'lost']);
  await assert.rejects(savedJobs(dir)('never', job), /Missing never/);
});

void test('the card\'s turn waits for its owner and is never taken from them', async t => {
  const turn = join(folder(t), 'turn');
  const ours = cardTurn(turn, 'layers');
  await ours.hold();
  assert.match(await readFile(join(turn, 'owner.txt'), 'utf8'), /^layers\nstarted /);
  await ours.hold();
  await ours.release();
  assert.ok(!existsSync(turn));
  await mkdir(turn);
  await writeFile(join(turn, 'owner.txt'), 'someone else\n');
  await ours.release();
  assert.ok(existsSync(turn));
});

void test('the app never imports the trial runner', () => {
  const root = resolve(import.meta.dirname, '..');
  const files = globSync(['{api,hosted,studio,worker}/**/*.{ts,tsx}', '../../libs/scenaria/**/*.{ts,tsx}'], { cwd: root })
    .filter(file => !file.split(/[\\/]/).includes('node_modules'));
  assert.ok(files.length > 20 && files.some(file => file.endsWith('directions.ts')));
  assert.deepEqual(files.filter(file => /trial-layers/.test(readFileSync(join(root, file), 'utf8'))), []);
});

// ---------------------------------------------------------------- scoring

const clean: Marks = { reels: false, frameBehind: false, foregroundHidden: false, reelsHidden: false, layers: false, drift: false, note: '' };
const fine = { passes: true, fits: true };
const outcome = (over: Partial<Outcome>): Outcome => ({ arm: 'staged', frameless: false, marks: [clean, clean],
  screen: { frameSeparated: true, reels: { rest: fine, spin: fine }, unexplained: 0 }, ...over });
const faults = (over: Partial<Outcome>) => score(outcome(over)).filter(({ faulty }) => faulty).map(({ row, split }) => split ? row + '?' : row);

void test('one marker\'s fault counts, and so does a measured one', () => {
  assert.deepEqual(faults({}), []);
  assert.deepEqual(faults({ marks: [clean, { ...clean, drift: true }] }), ['drift?']);
  assert.deepEqual(faults({ marks: [{ ...clean, layers: true }, { ...clean, layers: true }] }), ['layers']);
  assert.deepEqual(faults({ screen: { frameSeparated: true, reels: { rest: fine, spin: { passes: false, fits: true } }, unexplained: 0 } }), ['reels']);
  assert.deepEqual(faults({ screen: { frameSeparated: true, reels: { rest: fine, spin: fine }, unexplained: 2 } }), ['atRest']);
  assert.throws(() => faults({ marks: [clean] }), /two markers/);
  assert.throws(() => faults({ marks: [clean, { ...clean, layers: null }] }), /left out layers/);
});

void test('a frame kept in the background is counted but is no fault', () => {
  const kept = outcome({ screen: { frameSeparated: false, reels: { rest: fine, spin: fine }, unexplained: 0 },
    marks: [{ ...clean, reelsHidden: null }, { ...clean, reelsHidden: null }] });
  assert.equal(score(kept).find(({ row }) => row === 'reelsHidden')!.faulty, undefined);
  const counts = tally([kept, outcome({})]).get('staged')!;
  assert.deepEqual([counts.frameKept, counts.clean, counts.rows.reelsHidden.of], [1, 2, 1]);
});

void test('a refusal is right only for the concept without a frame, and nothing is dropped', () => {
  const none = { screen: undefined, marks: [] };
  const runs = [outcome({ ...none, refused: 'no frame', frameless: true }), outcome({ ...none, refused: 'no frame' }), outcome({ frameless: true }),
    outcome({ ...none, failed: 'stopped' }), outcome({ ...none, arm: 'today', failed: 'stopped' })];
  assert.deepEqual(runs.map(run => score(run).filter(({ faulty }) => faulty).map(({ row }) => row)), [[], ['conceptCheck'], ['conceptCheck'], ['built'], ['built']]);
  const counts = tally(runs);
  assert.deepEqual([counts.get('staged')!.runs, counts.get('staged')!.screens, counts.get('today')!.runs], [4, 1, 1]);
  assert.deepEqual(counts.get('staged')!.rows.conceptCheck, { faults: 2, of: 3, split: 0 });
  assert.deepEqual(counts.get('today')!.rows.conceptCheck, { faults: 0, of: 0, split: 0 });
  assert.throws(() => score(outcome({ ...none, arm: 'today', refused: 'no frame' })), /no concept check/);
  assert.throws(() => score(outcome({ ...none })), /Expected a screen/);
});
