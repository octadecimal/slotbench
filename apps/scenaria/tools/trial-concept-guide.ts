// Slice 2c fixed list for trial-run.ts: 36 concepts (v1, v2, v3) and 9 splits with retry,
// manual failures, optional v3 short list, and offline parked-cutting comparison.
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { z } from 'zod';
import { readDirection } from '../worker/directions.ts';
import type { Split } from '../../../libs/scenaria/concept-layers/assembly.ts';
import type { Layers } from '../../../libs/scenaria/concept-layers/index.ts';
import { proposal } from '../../../libs/scenaria/concepts/proposal.ts';
import { type Dimensions, type Grid } from '../../../libs/scenaria/contracts/index.ts';
import { conceptGuidePng } from '../../../libs/scenaria/provider/index.ts';
import { prepareLayer, ReelAreaRefused } from '../../../libs/scenaria/provider/layers.ts';
import {
  conceptGuideKind, conceptGuideSpec, conceptInstructions, lookupConceptLayerStage, prepareConcept, selectLayerWorkflow,
} from '../../../libs/scenaria/provider/workflows.ts';
import { fitGrid } from '../../../libs/scenaria/scene/fit-grid.ts';
import {
  applyStage, assembleLayers, fitConcept, planStages, stagesLeft, startState, withoutReels, type SplitState,
} from '../../../libs/scenaria/splits/stages.ts';
import { Job, readListed, readResult, sha256, Skipped, type JobList, type Outcome, type Shown } from './trial-jobs.ts';
import { JobFailed, layersScreen, type RunJob } from './trial-layers.ts';

const Listed = z.strictObject({ file: z.string(), sha256: z.string().regex(/^[0-9a-fA-F]{64}$/) });
const Method = z.enum(['step-by-step', 'one-pass', 'combined']);
const VersionSpec = z.strictObject({
  name: z.string().regex(/^[a-z0-9-]+$/),
  workflow: z.enum(['v1', 'v2', 'v3', 'v4']).default('v3'),
  instructions: z.string().min(1).optional(),
  guided: z.boolean().optional(),
});

const SplitSelection = z.strictObject({
  seed: z.int().nonnegative().nullable(),
  skippedSeeds: z.array(z.strictObject({
    seed: z.int().nonnegative(),
    reason: z.string().min(1),
  })).default([]),
  skipReason: z.string().min(1).optional(),
});

const Inputs = z.strictObject({
  criteria: Listed,
  seeds: z.array(z.int().nonnegative()).min(1).optional(),
  splitSeed: z.int().nonnegative(),
  splitRetrySeed: z.int().nonnegative(),
  stage: z.enum(['concepts', 'splits', 'all']).default('concepts'),
  versions: z.array(VersionSpec).min(1).default([
    { name: 'v1', workflow: 'v1', guided: false },
    { name: 'v3', workflow: 'v3', guided: true },
    { name: 'v4', workflow: 'v4', guided: true },
  ]),
  splitVersions: z.array(z.string().regex(/^[a-z0-9-]+$/)).min(1).default(['v3']),
  manualFailures: z.array(z.strictObject({
    version: z.string().regex(/^[a-z0-9-]+$/),
    game: z.string(),
    method: Method,
    reason: z.string().min(1),
  })).default([]),
  games: z.array(z.strictObject({
    name: z.string().regex(/^[a-z0-9-]+$/),
    about: z.string().min(1),
    text: z.string().min(1),
    seeds: z.array(z.int().nonnegative()).min(1).optional(),
    split: z.boolean().default(true),
    splitConcept: SplitSelection.optional(),
  })).min(1),
});

type ConceptMade = { pixels: Uint8Array; size: Dimensions };
type MethodName = z.infer<typeof Method>;
type VersionEntry = z.infer<typeof VersionSpec>;

const encodePng = (pixels: Uint8Array, size: Dimensions, channels: 1 | 4 = 4) =>
  sharp(pixels, { raw: { ...size, channels } }).png().toBuffer();

const decodeRgba = async (bytes: Uint8Array) =>
  new Uint8Array(await sharp(bytes).toColourspace('srgb').ensureAlpha().raw().toBuffer());

const conceptSize: Dimensions = { width: conceptGuideSpec.width, height: conceptGuideSpec.height };

function prepareConceptStep(
  version: VersionEntry,
  text: string,
  seed: number,
  guides: Record<'cells' | 'strips', Buffer>,
  prefix: string,
) {
  const workflow = { id: 'flux-concept' as const, version: version.workflow };
  const guided = version.guided ?? version.workflow !== 'v1';
  const prepared = prepareConcept({
    requestId: '00000000-0000-4000-8000-000000000000',
    workflow,
    seed,
    operation: {
      kind: 'concept',
      dimensions: conceptSize,
      prompt: text,
      instructions: version.instructions ?? conceptInstructions(workflow),
      references: [],
    },
  }, prefix);
  return {
    graph: prepared.graph,
    output: prepared.output,
    ...(guided ? { upload: { image: prefix + '.png', bytes: guides[conceptGuideKind(workflow)] } } : {}),
  };
}

async function prepareSplitStage(
  kind: 'splitImage' | 'removeForeground' | 'removeFrame',
  source: Uint8Array,
  size: Dimensions,
  prompt: string,
  seed: number,
  prefix: string,
) {
  const workflow = selectLayerWorkflow(kind);
  const stage = lookupConceptLayerStage(workflow)!;
  const dimensions = stage.size ?? size;
  const image = sharp(source, { raw: { ...size, channels: 4 } });
  if (stage.size) image.removeAlpha().resize({ ...stage.size, fit: 'fill', kernel: 'lanczos3' });
  const bytes = await image.png().toBuffer();
  return {
    graph: stage.graph({ seed, dimensions, prompt }, prefix),
    output: '8',
    upload: { image: prefix + '.png', bytes },
    dimensions,
  };
}

function sameGrid(a: Grid, b: Grid) {
  return a.opening.x === b.opening.x && a.opening.y === b.opening.y
    && a.opening.width === b.opening.width && a.opening.height === b.opening.height;
}

async function runSplitMethod(
  method: MethodName,
  text: string,
  splitSeed: number,
  concept: Uint8Array,
  size: Dimensions,
  run: RunJob,
): Promise<{ layers: Layers; reel: Uint8Array; screen: ReturnType<typeof layersScreen>; notes: string[] }> {
  const { removalWords } = await import('../../../libs/scenaria/concept-layers/assembly.ts');
  let planned = planStages(method, { ...removalWords(readDirection(text)), concept: text });
  let state = startState(concept, size);
  let removals = 0;
  let usedWithoutReels = false;

  for (let next = planned[0]; next; next = planned[0]) {
    const { bare } = state;
    if (next.stage === 'split') {
      const stage = lookupConceptLayerStage(selectLayerWorkflow('splitImage'))!;
      const stageSize = stage.size ?? size;
      const made = await run('split', prefix => prepareSplitStage('splitImage', concept, size, next.prompt!, splitSeed, prefix));
      state = await applyStage(state, next, concept, size, made.pictures.map(pixels => ({ ...stageSize, pixels })));
    } else if (next.stage === 'reels') {
      const source = next.source === 'before' && state.before ? state.before : bare;
      let layerJob: Awaited<ReturnType<typeof prepareLayer>>;
      const made = await run('reels', async prefix => layerJob = await prepareLayer({
        requestId: '00000000-0000-4000-8000-000000000000',
        seed: splitSeed,
        workflow: selectLayerWorkflow('reelArea'),
        operation: { kind: 'reelArea', sourceId: 'concept', dimensions: size },
      }, prefix, () => Promise.resolve({ source }), new AbortController().signal));
      try {
        const { rgba } = (await layerJob!.finish(made.pictures[0]!)).result;
        state = await applyStage(state, next, concept, size, [{ ...size, pixels: rgba }]);
      } catch (error) {
        if (!(error instanceof ReelAreaRefused)) throw error;
        const again = withoutReels(planned, state.before !== undefined);
        if (again) {
          usedWithoutReels = true;
          planned = again;
          continue;
        }
        throw new JobFailed('Reel area refused: ' + error.message);
      }
    } else {
      const stepName = next.stage === 'frame' ? 'frame' : `object-${next.side ?? ++removals}`;
      const source = next.source === 'concept' ? concept : bare;
      const kind = next.stage === 'frame' ? 'removeFrame' : 'removeForeground';
      const made = await run(stepName, prefix => prepareSplitStage(kind, source, size, next.prompt!, splitSeed, prefix));
      state = await applyStage(state, next, concept, size, [{ ...size, pixels: made.pictures[0]! }]);
    }
    planned = stagesLeft(planned, state);
  }

  const { layers } = assembleLayers(state, concept, size);
  const initialGrid = proposal(size, true).grid;
  const fittedGrid = fitGrid(state.reel!, size, initialGrid);
  const notes: string[] = [];
  if (usedWithoutReels) notes.push('Retried reel area on the picture before object removal.');
  if (!sameGrid(initialGrid, fittedGrid)) notes.push('Fit grid was needed to keep all cells visible.');
  return { layers, reel: state.reel!, screen: layersScreen(layers, state.reel!, fittedGrid), notes };
}

export async function conceptGuide(file: string, raw: string): Promise<JobList> {
  const { criteria, seeds: defaultSeeds, splitSeed, splitRetrySeed, stage, versions, splitVersions, manualFailures, games } = Inputs.parse(JSON.parse(raw));
  if (splitRetrySeed === splitSeed) throw new Error('splitRetrySeed must differ from splitSeed.');
  if (new Set(games.map(g => g.name)).size < games.length) throw new Error('Game names must be unique.');
  if (new Set(versions.map(v => v.name)).size < versions.length) throw new Error('Version names must be unique.');
  for (const sv of splitVersions) if (!versions.some(v => v.name === sv)) throw new Error(`splitVersion ${sv} must be one of versions.`);

  const gameSeeds = new Map<string, number[]>();
  for (const game of games) {
    const ownSeeds = game.seeds ?? defaultSeeds;
    if (!ownSeeds?.length) throw new Error(`Game ${game.name} must define seeds.`);
    if (new Set(ownSeeds).size < ownSeeds.length) throw new Error(`Seeds for ${game.name} must be unique.`);
    if (game.splitConcept?.seed !== undefined && game.splitConcept.seed !== null && !ownSeeds.includes(game.splitConcept.seed)) {
      throw new Error(`splitConcept.seed ${game.splitConcept.seed} for ${game.name} must be one of its seeds.`);
    }
    gameSeeds.set(game.name, ownSeeds);
  }

  const guides = {
    cells: await conceptGuidePng(conceptSize, 'cells'),
    strips: await conceptGuidePng(conceptSize, 'strips'),
  };
  const conceptJobs = new Map<string, Job<ConceptMade>>();

  for (const game of games) {
    for (const seed of gameSeeds.get(game.name)!) {
      for (const version of versions) {
        const job = new Job<ConceptMade>({ role: 'concept', version: version.name, game: game.name, seed }, [], async (run): Promise<Outcome<ConceptMade>> => {
          const made = await run('concept', prefix => prepareConceptStep(version, game.text, seed, guides, prefix));
          const pixels = made.pictures[0]!;
          return {
            made: { pixels, size: conceptSize },
            pictures: [{ label: 'Concept', size: conceptSize, pixels }],
            numbers: {},
            notes: [],
          };
        });
        conceptJobs.set(`${game.name}/${version.name}/${seed}`, job);
      }
    }
  }

  const splitJobs: Job[] = [];

  if (stage !== 'concepts') {
    for (const version of splitVersions) {
      for (const game of games) {
        if (!game.split) continue;
        const selection = game.splitConcept;
        if (!selection) {
          throw new Error(`Game ${game.name} requires planner-selected splitConcept before running splits.`);
        }
        const skippedNotes = selection.skippedSeeds.map(({ seed, reason }) => `Passed over seed ${seed}: ${reason}`);
        const chosenConcept = selection.seed !== null
          ? conceptJobs.get(`${game.name}/${version}/${selection.seed}`)!
          : undefined;

        for (const method of ['step-by-step', 'one-pass', 'combined'] as const) {
          const runForConcept = async (
            run: RunJob,
            given: <U>(job: Job<U>) => Promise<U>,
            seedToUse: number,
            extraNotes: string[] = [],
          ): Promise<Outcome<undefined>> => {
            if (!chosenConcept) {
              throw new Skipped([selection.skipReason ?? `No eligible concept seed for ${game.name}.`, ...skippedNotes].join(' '));
            }
            const { pixels: concept, size } = await given(chosenConcept);
            const { layers, reel, screen, notes } = await runSplitMethod(method, game.text, seedToUse, concept, size, run);
            const pictures: Shown[] = [
              { label: 'Concept used', size, pixels: concept },
              { label: 'Background layer', size, pixels: layers.background },
              ...(layers.panel ? [{ label: 'Panel layer', size, pixels: layers.panel }] : []),
              ...(layers.frame ? [{ label: 'Frame layer', size, pixels: layers.frame }] : []),
              { label: 'Foreground layer', size, pixels: layers.foreground },
              { label: 'Reel mask', size, pixels: reel },
              { label: 'Reassembled with reels', size, pixels: screen.draw() },
            ];
            return { made: undefined, pictures, numbers: {}, notes: [...skippedNotes, ...extraNotes, ...notes] };
          };

          const primary = new Job<undefined>(
            { role: method, version, game: game.name, seed: selection.seed ?? 'first' },
            chosenConcept ? [chosenConcept] : [],
            (run, given) => runForConcept(run, given, splitSeed),
          );

          const manual = manualFailures.find(f => f.version === version && f.game === game.name && f.method === method);
          const retry = new Job<undefined>(
            { role: method, version: `${version}-retry`, game: game.name, seed: selection.seed ?? 'first' },
            chosenConcept ? [chosenConcept] : [],
            async (run, given) => {
              if (!chosenConcept) {
                throw new Skipped([selection.skipReason ?? `No eligible concept seed for ${game.name}.`, ...skippedNotes].join(' '));
              }
              const primaryFailed = await given(primary).then(() => false, () => true);
              if (!primaryFailed && !manual) throw new Skipped('First split succeeded.');
              const reasonNote = manual
                ? `Manual failure retry (seed ${splitRetrySeed}): ${manual.reason}`
                : `Automatic retry after first split failed (seed ${splitRetrySeed}).`;
              return runForConcept(run, given, splitRetrySeed, [reasonNote]);
            },
          );
          splitJobs.push(primary, retry);
        }
      }
    }
  }

  const blank = new Uint8Array(64 * 64 * 4).fill(255);
  const probes = await Promise.all([
    Promise.resolve(prepareConceptStep({ name: 'v3', workflow: 'v3', guided: true }, 'x', 1, guides, 'x')).then(job => ({ label: 'concept-guided', graph: job.graph })),
    prepareSplitStage('splitImage', blank, { width: 64, height: 64 }, 'x', 1, 'x').then(job => ({ label: 'splitImage', graph: job.graph })),
    prepareSplitStage('removeForeground', blank, { width: 64, height: 64 }, 'x', 1, 'x').then(job => ({ label: 'removeForeground', graph: job.graph })),
    prepareSplitStage('removeFrame', blank, { width: 64, height: 64 }, 'x', 1, 'x').then(job => ({ label: 'removeFrame', graph: job.graph })),
    prepareLayer({ requestId: '00000000-0000-4000-8000-000000000000', seed: 1, workflow: selectLayerWorkflow('reelArea'),
      operation: { kind: 'reelArea', sourceId: 'probe', dimensions: { width: 64, height: 64 } } }, 'x',
    () => Promise.resolve({ source: blank }), new AbortController().signal).then(job => ({ label: 'reelArea', graph: job.graph })),
  ]);

  const identityInput = sha256(JSON.stringify({
    criteria,
    versions,
    games: games.map(g => ({ name: g.name, text: g.text, seeds: gameSeeds.get(g.name)! })),
  }));

  return {
    name: 'concept-guide',
    title: 'Slice 2c: Guide vs current concepts and splits',
    criteria: (await readListed(file, criteria, 'what counts as usable')).toString('utf8'),
    inputs: identityInput,
    games: games.map(({ name, about }) => ({ name, about })),
    probes,
    jobs: [...conceptJobs.values(), ...splitJobs],
  };
}

// ---------------------------------------------------------------- offline parked-cutting comparison

const ParkedFile = z.object({ label: z.string(), file: z.string(), sha256: z.string() });
export const ParkedComparison = z.object({
  status: z.enum(['done', 'stopped', 'skipped']),
  stoppedAt: z.string().optional(),
  reason: z.string().optional(),
  pictures: z.array(ParkedFile).default([]),
});
export type ParkedComparison = z.infer<typeof ParkedComparison>;

type AssemblyModule = typeof import('../../../libs/scenaria/concept-layers/assembly.ts');
const StepGraph = z.object({ graph: z.record(z.string(), z.object({ inputs: z.record(z.string(), z.unknown()) })).optional() });

async function loadParkedAssembly(parkedPath: string): Promise<AssemblyModule> {
  const target = /\.(?:ts|mts|js|mjs)$/.test(parkedPath)
    ? resolve(parkedPath)
    : resolve(parkedPath, 'libs/scenaria/concept-layers/assembly.ts');
  const mod: unknown = await import(pathToFileURL(target).href);
  return z.custom<AssemblyModule>(value => typeof value === 'object' && value !== null && 'assignLayers' in value).parse(mod);
}

async function readVerified(out: string, file: string, expectedSha: string) {
  const bytes = await readFile(join(out, file));
  if (sha256(bytes) !== expectedSha) throw new Error(`${file} has changed since it was made`);
  return bytes;
}

async function saveAtomically(file: string, data: Uint8Array | string) {
  await writeFile(file + '.part', data);
  await rename(file + '.part', file);
}

/**
 * Replays saved split raw outputs through a separately checked-out parked cutting module
 * without contacting ComfyUI. Stops comparison where any downstream model input changes.
 */
export async function runParkedComparison(list: JobList, out: string, parkedPath: string) {
  const parked = await loadParkedAssembly(parkedPath);
  const results: { jobId: string; comparison: ParkedComparison }[] = [];
  const size = conceptSize;

  const parkedSplitState = (split: Split, concept: Uint8Array, keepCopies = false): SplitState => {
    const bareOf = (layers: typeof split) => parked.withoutForeground({ concept: { ...size, pixels: concept }, ...layers });
    const bare = bareOf(split);
    const foreground = keepCopies ? split.foreground : parked.dropCopies(concept, size, split.foreground, bare);
    if (foreground === split.foreground) return { split, bare };
    const own = { ...split, foreground };
    return { split: own, bare: bareOf(own) };
  };

  for (const job of list.jobs) {
    const { role, version, game } = job.identity;
    if (role === 'concept') continue;
    const res = await readResult(out, job);
    const outFile = join(out, job.id, 'parked-comparison.json');
    if (!res || res.state === 'skipped') continue;

    const conceptVersion = version.replace(/-retry$/, '');
    const conceptJob = list.jobs.find(j => j.identity.role === 'concept' && j.identity.version === conceptVersion && j.identity.game === game && j.identity.seed === res.seed);
    const conceptRes = conceptJob ? await readResult(out, conceptJob) : undefined;
    const conceptFile = conceptRes?.steps[0]?.raw[0];
    if (!conceptFile) {
      const comparison: ParkedComparison = { status: 'skipped', reason: 'Saved concept output missing.', pictures: [] };
      await saveAtomically(outFile, JSON.stringify(comparison, null, 2));
      results.push({ jobId: job.id, comparison });
      continue;
    }

    const concept = await decodeRgba(await readVerified(out, conceptFile.file, conceptFile.sha256));
    const gameMeta = list.games.find(g => g.name === game);
    const text = (await Promise.all(res.steps.map(async s => {
      const rawStep = StepGraph.parse(JSON.parse(await readFile(join(out, job.id, s.step + '.json'), 'utf8')));
      return Object.values(rawStep.graph ?? {}).map(n => typeof n.inputs.text === 'string' ? n.inputs.text : '').join(' ');
    }))).join(' ') || gameMeta?.about || '';

    let planned = planStages(Method.parse(role), { ...parked.removalWords(readDirection(text)), concept: text });
    let state: SplitState = {
      bare: concept,
      gone: new Uint8Array(size.width * size.height),
      split: { foreground: { ...size, pixels: new Uint8Array(size.width * size.height) }, background: { ...size, pixels: concept } },
    };

    const stepMap = new Map(res.steps.map(s => [s.step, s]));
    let removals = 0;
    let stopped: ParkedComparison | undefined;

    for (let next = planned[0]; next; next = planned[0]) {
      const stepName = next.stage === 'split'
        ? 'split'
        : next.stage === 'reels'
          ? 'reels'
          : next.stage === 'frame'
            ? 'frame'
            : `object-${next.side ?? ++removals}`;
      const savedStep = stepMap.get(stepName);
      if (!savedStep || !savedStep.raw.length) {
        stopped = { status: 'stopped', stoppedAt: stepName, reason: `No saved raw output for ${stepName}.`, pictures: [] };
        break;
      }

      // Check whether downstream model input changed compared to what was sent in the original run.
      if (savedStep.input && next.stage !== 'split') {
        const expectedInputBytes = await readVerified(out, savedStep.input.file, savedStep.input.sha256);
        const currentInput = next.stage === 'objects' && next.source === 'concept'
          ? concept
          : next.stage === 'reels' && next.source === 'before' && state.before
            ? state.before
            : state.bare;
        const currentInputRgba = currentInput;
        const expectedInputRgba = await decodeRgba(expectedInputBytes);
        if (Buffer.compare(currentInputRgba, expectedInputRgba) !== 0) {
          stopped = {
            status: 'stopped',
            stoppedAt: stepName,
            reason: `Comparison stopped at ${stepName}: downstream input changed under parked cutting.`,
            pictures: [],
          };
          break;
        }
      }

      const rawPictures = await Promise.all(savedStep.raw.map(async f => decodeRgba(await readVerified(out, f.file, f.sha256))));
      if (next.stage === 'split') {
        const stageSize = { width: 768, height: 448 };
        const { split: assigned } = parked.assignLayers(rawPictures, stageSize, await fitConcept(concept, size, stageSize));
        state = parkedSplitState(assigned, concept);
      } else if (next.stage === 'objects') {
        if (!state.gone) {
          const left = parked.removeLeftover(size, state.split, concept, rawPictures[0]!, next.side!);
          if (left !== state.split) state = { ...parkedSplitState(left, concept, true), before: state.before ?? state.bare };
        } else {
          const nextState = parked.applyRemoval(concept, size, { bare: state.bare, foreground: state.gone }, rawPictures[0]!);
          state = { bare: nextState.bare, gone: nextState.foreground, split: { foreground: nextState.coverage, background: { ...size, pixels: nextState.bare } } };
        }
      } else if (next.stage === 'reels') {
        const reel = rawPictures[0]!.filter((_, i) => i % 4 === 0);
        const clear = state.gone ? state.split : parked.clearOpening(state.split, concept, size, reel, state.before && { before: state.before, after: state.bare });
        state = {
          ...state,
          ...(clear !== state.split && parkedSplitState(clear, concept, true)),
          before: undefined,
          reel,
          split: clear.frame ? { ...clear, carriesPanel: parked.carriesPanel({ ...size, pixels: concept }, clear, reel) } : clear,
        };
      } else if (next.stage === 'frame') {
        state = { ...state, split: { ...state.split, ...parked.frameFromEdit(state.bare, rawPictures[0]!, size, state.reel!) } };
      }

      const filled = next.stage === 'split' ? parked.filledSides(state.split.foreground) : [];
      planned = planned.slice(1).filter(({ stage, side }) => stage === 'frame' ? !state.split.frame : !side || !filled.includes(side));
    }

    if (stopped) {
      await saveAtomically(outFile, JSON.stringify(stopped, null, 2));
      results.push({ jobId: job.id, comparison: stopped });
      continue;
    }

    const input = parked.assemblyInput(concept, size, state.split, state.bare, state.reel!);
    const { splitLayers } = await import('../../../libs/scenaria/concept-layers/index.ts');
    const layers = splitLayers(input);
    const grid = fitGrid(state.reel!, size, proposal(size, true).grid);
    const reassembled = layersScreen(layers, state.reel!, grid).draw();

    const savePic = async (label: string, fileName: string, pixels: Uint8Array, channels: 1 | 4 = 4) => {
      const png = await encodePng(pixels, size, channels);
      const rel = `${job.id}/${fileName}`;
      await mkdir(join(out, job.id), { recursive: true });
      await saveAtomically(join(out, rel), png);
      return { label, file: rel, sha256: sha256(png) };
    };

    const pictures = [
      await savePic('Parked background', 'parked-background.png', layers.background),
      ...(layers.panel ? [await savePic('Parked panel', 'parked-panel.png', layers.panel)] : []),
      ...(layers.frame ? [await savePic('Parked frame', 'parked-frame.png', layers.frame)] : []),
      await savePic('Parked foreground', 'parked-foreground.png', layers.foreground),
      await savePic('Parked reassembled', 'parked-reassembled.png', reassembled),
    ];
    const comparison: ParkedComparison = { status: 'done', pictures };
    await saveAtomically(outFile, JSON.stringify(comparison, null, 2));
    results.push({ jobId: job.id, comparison });
  }
  return results;
}
