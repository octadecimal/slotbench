import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import {
  BuiltScene, ChatPage, ConceptApproval, ConceptState, JobView, StartedConcept,
} from '../../../libs/scenaria/contracts/index.ts';
import { conceptGuideSpec, createComfyProvider } from '../../../libs/scenaria/provider/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { SplitMethod, splitWorkflows } from '../../../libs/scenaria/splits/index.ts';
import { checkGridFit } from '../../../libs/scenaria/scene/index.ts';
import { renderBuild } from '../worker/build-art.ts';
import { checkStop, DependencyRecovery, digest, GuideStopped, json, list, readRecord, record, save, withGuideApp } from './scenaria-guide-local.ts';
import { GuideFile, writeGuidePage } from './scenaria-guide-report.ts';

const versions = ['v1', 'v3', 'v4', 'v5'] as const;
const methods = SplitMethod.options;
const size = { width: conceptGuideSpec.width, height: conceptGuideSpec.height };
const seed = z.int().min(0).max(0xffffffff);
const key = z.string().regex(/^[a-z][a-z0-9-]{0,23}$/);
const reason = z.string().trim().min(1);
const Manifest = z.strictObject({
  games: z.array(z.strictObject({ id: key, text: reason.max(8192), seeds: z.tuple([seed, seed, seed]), pond: z.boolean() })).length(4),
  splitSeeds: z.tuple([seed, seed]),
}).refine(({ games, splitSeeds }) => games.filter(g => g.pond).length === 1
  && new Set(games.map(g => g.id)).size === 4 && new Set(games.flatMap(g => g.seeds)).size === 12 && splitSeeds[0] !== splitSeeds[1]);
const Selection = z.strictObject({
  version: z.enum(['v3', 'v4', 'v5']),
  games: z.record(key, z.strictObject({ selected: seed.nullable(), rejected: z.array(z.strictObject({ seed, reason })) })),
  manual: z.record(z.string(), z.union([reason, z.object({ reason, stage: z.enum(['split', 'objects', 'reels', 'frame']) })])).default({}),
});
const model = (version: typeof versions[number]) => ({ id: 'flux-concept', version });

export async function runGuide(raw: string, out: string, endpoint: string,
  selectionInput?: unknown, options: { check?: boolean; extendV5?: boolean; stop?: (count: number) => void;
    recovery?: { requestId: string; attempt: number }; afterTurn?: () => void } = {}) {
  const manifest = Manifest.parse(JSON.parse(raw));
  const selection = selectionInput === undefined ? undefined : Selection.parse(selectionInput);
  if (selection && options.extendV5) throw new Error('Extend the concept comparison before supplying a split selection');
  const games = manifest.games.filter(game => !game.pond);
  const concepts = manifest.games.flatMap(game => game.seeds.flatMap(seed => versions.map(version =>
    ({ id: [game.id, version, seed].join('-'), game: game.id, version, seed, text: game.text }))));
  const baseline = concepts.filter(entry => entry.version !== 'v5');
  if (selection) {
    if (Object.keys(selection.games).length !== games.length) throw new Error('Select for each of the three nonpond games');
    for (const { id, seeds } of games) {
      const pick = selection.games[id];
      if (!pick) throw new Error('Missing planner selection for ' + id);
      const index = pick.selected === null ? seeds.length : seeds.indexOf(pick.selected);
      if (index < 0 || index !== pick.rejected.length || pick.rejected.some((r, n) => r.seed !== seeds[n])) {
        throw new Error('Give a reason for every earlier seed, in order, for ' + id);
      }
    }
    const valid = games.flatMap(g => selection.games[g.id]?.selected == null ? [] : methods.map(m => g.id + '-' + m));
    if (Object.keys(selection.manual).some(name => !valid.includes(name))) throw new Error('Unknown manual retry');
  }
  if (options.check) {
    const provider = createComfyProvider(endpoint, { localConceptLayers: true });
    const required = selection ? methods.flatMap(method => Object.values(splitWorkflows(method)))
      : options.extendV5 ? [model('v5')] : versions.filter(version => version !== 'v5').map(model);
    const checks = await Promise.all([...new Map(required.map(w => [w.id + '/' + w.version, w])).values()]
      .map(async workflow => ({ workflow, ...await provider.dependencies(workflow) })));
    return { checks };
  }

  const identity = join(out, 'manifest.sha256');
  const files = await list(out);
  if (options.extendV5 && (!files.includes('manifest.sha256') || !files.includes('scenaria.sqlite'))) {
    throw new Error('Extend an existing completed comparison with its original manifest and database');
  }
  await mkdir(out, { recursive: true });
  if (files.length && !files.includes('manifest.sha256')) throw new Error('Use an empty directory for a new trial');
  await writeFile(identity, digest(raw), { flag: 'wx' }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error;
  });
  if (await readFile(identity, 'utf8') !== digest(raw)) throw new Error('The manifest changed since this run started');
  const savedBaseline: z.infer<typeof ConceptResult>[] = [];
  if (options.extendV5) {
    for (const entry of baseline) {
      const saved = await readConcept(out, entry);
      if (!saved || saved.missing || saved.job.state !== 'completed' || !saved.picture || !saved.conceptId) {
        throw new Error('Complete all 36 baseline concepts before extending: ' + entry.id);
      }
      savedBaseline.push(saved);
    }
  }
  const pins = new Map(concepts.map(entry => [entry.id, entry.seed]));
  const workflow = new Map(concepts.map(entry => [entry.id, model(entry.version)]));
  const stopped = await withGuideApp(out, endpoint, pins, workflow, async ({ db, store, request, run }) => {
    async function evidence(projectId: string, job: JobView | undefined) {
      const internal = job && db.read(tx => getJob(tx, projectId, job.id));
      const recovered = job && await readRecord(join(out, job.requestId, 'dependency-recovery.json'), DependencyRecovery);
      const entries = job ? ChatPage.parse((await request('/projects/' + projectId + '/chat')).body).entries
        .filter(entry => entry.jobId === job.id) : [];
      const through = recovered?.through ?? 0;
      const messages = entries.flatMap(({ sequence, attempt, message }) =>
        sequence > through && attempt === job?.attempt && 'text' in message ? [message.text] : []);
      const priorBlockMessages = entries.flatMap(({ sequence, message }) => sequence <= through && 'text' in message ? [message.text] : []);
      return { internal, messages, recovered, priorBlockMessages, missing: internal?.blockedReason === 'missing_dependency' };
    }
    let count = 0;
    const results = [...savedBaseline];
    const round = options.extendV5 ? concepts.filter(entry => entry.version === 'v5')
      : selection?.version === 'v5' ? concepts : baseline;
    for (const { text, ...entry } of round) {
      checkStop(out);
      const { id } = entry;
      const folder = join(out, id);
      await mkdir(folder, { recursive: true });
      const prior = await readConcept(out, entry);
      if (prior && !prior.missing) {
        results.push(prior);
        continue;
      }
      if (selection) throw new Error('Finish the concept phase before submitting splits');
      const { project: { projectId }, job: initial } = StartedConcept.parse((await request('/concepts', {
        requestId: id, payload: { kind: 'concept', dimensions: size, prompt: text, references: [] },
      })).body);
      const project = '/projects/' + projectId;
      const job = await run(project, initial);
      const conceptId = ConceptState.parse((await request(project + '/concepts')).body).directions.find(d => d.jobId === job.id)?.plan.conceptId;
      const picture = conceptId ? await save(folder, 'concept.png', (await store.read(projectId, conceptId)).bytes) : undefined;
      if (conceptId) {
        const artwork = db.read(tx => getArtwork(tx, projectId, conceptId));
        if (artwork.settings.seed !== entry.seed || artwork.workflow.version !== entry.version) throw new Error('Concept evidence differs from request');
      }
      const result = { ...entry, projectId, job, conceptId, picture, ...await evidence(projectId, job) };
      await record(join(folder, 'result.json'), result);
      if (result.missing) {
        await writeGuidePage(out);
        throw new Error('A concept dependency is missing at ' + id + ': ' + result.messages?.join(' '));
      }
      results.push(result);
      options.stop?.(++count);
    }

    if (selection) {
      const selectionFile = join(out, 'selection-' + selection.version + '.json');
      const previous = await readRecord(selectionFile, Selection);
      if (previous && games.some(({ id }) => JSON.stringify(previous.games[id]) !== JSON.stringify(selection.games[id]))) {
        throw new Error('The planner selection changed');
      }
      selection.manual = { ...previous?.manual, ...selection.manual };
      await record(selectionFile, selection);
      for (const { id: game } of games) {
        const selected = selection.games[game]?.selected;
        if (selected == null) continue;
        const concept = results.find(r => r.game === game && r.version === selection.version && r.seed === selected);
        if (!concept?.conceptId || concept.job.state !== 'completed') throw new Error('The selected concept did not finish for ' + game);
        for (const method of methods) {
          const name = game + '-' + method;
          for (const [index, seed] of manifest.splitSeeds.entries()) {
            checkStop(out);
            const id = concept.id + '-' + method + '-' + index;
            const folder = join(out, id);
            await mkdir(folder, { recursive: true });
            const manual = index === 0 ? selection.manual[name] : undefined;
            const file = join(folder, 'result.json');
            const existing = await readRecord(file, z.object({ job: JobView.optional(), missing: z.boolean() }));
            if (existing && !existing.missing) {
              if (!index && manual) await record(file, { ...z.record(z.string(), z.unknown()).parse(await json(file)), manual });
              if (!index && existing.job?.state === 'completed' && !manual) break;
              continue;
            }
            pins.set(id, seed);
            const clone = StartedConcept.parse((await request('/projects/' + concept.projectId + '/concepts/project', {
              requestId: id + '-copy', conceptId: concept.conceptId,
            })).body);
            const projectId = clone.project.projectId, project = '/projects/' + projectId;
            const { plan } = ConceptState.parse((await request(project + '/concepts')).body).directions[0]!;
            const { conceptId, planRevision, source, grid } = plan;
            const reply = await request(project + '/concepts/confirm', { requestId: id, conceptId, planRevision, source, method });
            const approval = ConceptApproval.safeParse(reply.body);
            if (!approval.success && ![400, 409].includes(reply.status)) throw new Error(JSON.stringify(reply.body));
            const job = approval.success && approval.data.job ? await run(project, approval.data.job) : undefined;
            const notes = await evidence(projectId, job);
            const split = job?.result?.kind === 'build' && job.result.split;
            let fit;
            const pictures = [];
            if (split) {
              const mask = await store.read(projectId, split.input.reelMask);
              fit = checkGridFit(grid, source, await sharp(mask.bytes).extractChannel(0).raw().toBuffer());
              const scene = BuiltScene.parse(z.object({ scene: z.unknown() }).parse((await request(project + '/scene')).body).scene);
              const { dimensions, rgba } = await renderBuild(store, scene);
              pictures.push(await save(folder, 'reassembled.png', await sharp(rgba, { raw: { ...dimensions, channels: 4 } }).png().toBuffer()));
              pictures.push(await save(folder, 'reel-mask.png', mask.bytes));
              for (const [layer, file] of Object.entries(split.layers)) {
                pictures.push(await save(folder, layer + '.png', (await store.read(projectId, file)).bytes));
                const maskId = scene.variants.find(variant => variant.id === file)?.maskId;
                if (maskId) pictures.push(await save(folder, layer + '-mask.png', (await store.read(projectId, maskId)).bytes));
              }
            }
            const refusal = job ? undefined : reply.body;
            const missing = notes.missing || reply.status === 409 && z.object({ missing: SplitMethod }).safeParse(refusal).success;
            await record(file, { ...concept, id, method, seed, index, splitProject: projectId,
              job, ...notes, refusal, manual, pictures, fit, plan, missing, conceptRequest: concept.id,
              prompt: db.read(tx => getArtwork(tx, projectId, conceptId).prompt) });
            if (missing) {
              await writeGuidePage(out);
              throw new Error('A split dependency is missing at ' + id + ': ' + (notes.messages?.join(' ') || JSON.stringify(refusal)));
            }
            options.stop?.(++count);
            if (!index && job?.state === 'completed' && !manual) break;
          }
        }
      }
    }
    await writeGuidePage(out);
  }, options.recovery, options.afterTurn).catch(error => {
    if (!(error instanceof GuideStopped)) throw error;
    return true;
  });
  if (stopped) await writeGuidePage(out);
  return { stopped: stopped === true };
}

const ConceptResult = z.object({
  id: z.string(), game: key, version: z.enum(versions), seed, projectId: z.uuid(), job: JobView,
  conceptId: z.uuid().optional(), picture: GuideFile.optional(), missing: z.boolean().optional(),
});

async function readConcept(out: string, entry: Pick<z.infer<typeof ConceptResult>, 'id' | 'game' | 'seed' | 'version'>) {
  const folder = join(out, entry.id);
  const prior = await readRecord(join(folder, 'result.json'), ConceptResult);
  if (!prior) return;
  if (prior.id !== entry.id || prior.version !== entry.version || prior.seed !== entry.seed || prior.game !== entry.game) {
    throw new Error('Mismatched concept record for ' + entry.id);
  }
  if (prior.picture && digest(await readFile(join(folder, prior.picture.file))) !== prior.picture.sha256) {
    throw new Error('Concept checksum mismatch for ' + entry.id);
  }
  return prior;
}

if (import.meta.main) {
  const { values: { manifest, out, comfy, selection, 'check-only': check, 'retry-interrupted': retry, 'extend-v5': extendV5 } } = parseArgs({ options: {
    manifest: { type: 'string' }, out: { type: 'string' }, comfy: { type: 'string' }, selection: { type: 'string' },
    'check-only': { type: 'boolean' },
    'retry-interrupted': { type: 'string' },
    'extend-v5': { type: 'boolean' },
  } });
  if (!manifest || (!out && !check) || !comfy || !/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(comfy)) {
    throw new Error('Supply --manifest FILE --comfy http://127.0.0.1:PORT and either --out DIRECTORY or --check-only');
  }
  const confirmed = retry && /^([a-z0-9-]+):(\d+)$/.exec(retry);
  if (retry && (!confirmed || check)) throw new Error('Use --retry-interrupted REQUEST:ATTEMPT after verifying the previous dispatch');
  const { checks, stopped } = await runGuide(await readFile(manifest, 'utf8'), out ? resolve(out) : '', comfy,
    selection ? await json(selection) : undefined, { check: check === true, extendV5: extendV5 === true,
      ...(confirmed && { recovery: { requestId: confirmed[1]!, attempt: Number(confirmed[2]) } }) });
  if (checks) {
    console.log(JSON.stringify(checks, null, 2));
    if (checks.some(item => item.status !== 'ready')) process.exitCode = 1;
  }
  if (stopped) console.log('Stopped between pictures. Remove STOP to continue.');
}
