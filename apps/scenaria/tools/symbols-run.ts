import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore } from '../../../libs/scenaria/artwork/index.ts';
import {
  GamePlan, JobResult, StepJob, SymbolLook, type Region,
} from '../../../libs/scenaria/contracts/index.ts';
import { submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount, projectMigrations } from '../../../libs/scenaria/projects/index.ts';
import {
  enlargeBoardWorkflow, localConceptWorkflowDefault, symbolSheetWorkflow,
} from '../../../libs/scenaria/provider/index.ts';
import {
  applySymbolFinish, buildSymbolConceptInstructions, buildSymbolSheetPrompt, computeMatchedFinish,
  createSymbolShadow, extractBoardPlaces, measureScene, measureSymbolSet, separateSheetSymbols,
  type SymbolFinishMode,
} from '../../../libs/scenaria/symbols/index.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';

function parseRegion(value: string): Region {
  const parts = value.split(',').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0)) {
    throw new Error('Expected region as x,y,width,height');
  }
  return { x: parts[0]!, y: parts[1]!, width: parts[2]!, height: parts[3]! };
}

export async function runSymbolsCli(argv: string[]) {
  const { values } = parseArgs({
    args: argv,
    options: {
      mode: { type: 'string', default: 'sheet' },
      comfy: { type: 'string', default: 'http://127.0.0.1:8188' },
      'check-only': { type: 'boolean', default: false },
      input: { type: 'string' },
      concept: { type: 'string' },
      out: { type: 'string' },
      finish: { type: 'string', default: 'matched' },
      'board-region': { type: 'string', default: '312,166,528,328' },
      'ref-region': { type: 'string' },
    },
  });

  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(values.comfy)) {
    throw new Error('Expected --comfy http://127.0.0.1:PORT');
  }

  const workDir = join(tmpdir(), `scenaria-symbols-${randomUUID()}`);
  mkdirSync(workDir, { recursive: true });
  const db = openDatabase(join(workDir, 'scenaria.sqlite'));
  db.migrate(projectMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'unused'));
  const { projectId } = db.write(tx => createProject(tx, ownerId, { requestId: 'cli-proj', name: 'Symbols Run' }).project);
  db.migrate(appMigrations);

  const worker = creativeWorker(db, join(workDir, 'art'), { wholeGame: true });
  const ops = worker.provider(values.comfy);

  try {
    if (values['check-only']) {
      const workflows = [localConceptWorkflowDefault, symbolSheetWorkflow, enlargeBoardWorkflow];
      const results = await Promise.all(workflows.map(async wf => ({
        workflow: `${wf.id}/${wf.version}`,
        deps: await ops.dependencies(wf),
      })));
      console.log(JSON.stringify(results, null, 2));
      if (results.some(r => r.deps.status !== 'ready')) process.exitCode = 1;
      return;
    }

    if (!values.input || !values.out) {
      throw new Error('Supply --input FILE.json and --out DIRECTORY (or --check-only)');
    }

    const InputSpec = z.strictObject({
      plan: GamePlan,
      look: SymbolLook,
      boardState: z.enum(['with_symbols', 'empty_reels']).optional(),
      hasFigure: z.boolean().optional(),
    });
    const spec = InputSpec.parse(JSON.parse(readFileSync(resolve(values.input), 'utf8')));
    const { plan, look } = spec;
    const finishMode: SymbolFinishMode = values.finish === 'none' ? 'none' : 'matched';
    const outDir = resolve(values.out);
    mkdirSync(outDir, { recursive: true });

    const store = artworkStore(db, join(workDir, 'art'));
    const opening = parseRegion(values['board-region']);

    let conceptId: string | undefined;
    let conceptRgba: Uint8Array | undefined;
    let conceptDims = { width: 1152, height: 672 };

    if (values.concept) {
      const bytes = readFileSync(resolve(values.concept));
      const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      conceptRgba = new Uint8Array(data);
      conceptDims = { width: info.width, height: info.height };
      conceptId = randomUUID();
      await store.publish(projectId, {
        variant: {
          id: conceptId,
          assetId: conceptId,
          sourceId: conceptId,
          pivot: { x: conceptDims.width / 2, y: conceptDims.height / 2 },
          crop: { source: conceptDims, output: conceptDims, region: { x: 0, y: 0, ...conceptDims } },
        },
        prompt: 'concept',
        provider: 'comfyui',
        model: 'concept',
        workflow: localConceptWorkflowDefault,
        settings: {},
        references: [],
        derivatives: [],
      }, [{ id: conceptId, bytes }]);
    }

    if (values.mode === 'concept') {
      const instructions = buildSymbolConceptInstructions(plan, look);
      const job = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
        kind: 'step',
        step: 'symbol-concept',
        workflow: localConceptWorkflowDefault,
        operation: {
          kind: 'concept',
          prompt: plan.placeAndMood,
          instructions,
          dimensions: { width: 1152, height: 672 },
          references: [],
        },
        count: 3,
        plan,
      }), null, undefined, { wholeGame: true }));
      for (let i = 0; i < 3; i++) {
        await runTurn(db, ops, worker.handler);
      }
      const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, job.id));
      const result = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
      writeFileSync(join(outDir, 'concept-summary.json'), JSON.stringify({ jobId: job.id, instructions, result }, null, 2));
      console.log(`Concept tries saved to ${outDir}`);
      return;
    }

    if (!conceptId || !conceptRgba) {
      throw new Error(`--concept FILE.png is required for mode=${values.mode}`);
    }

    const sceneStats = measureScene(conceptRgba, conceptDims, opening);

    if (values.mode === 'sheet') {
      const symbolById = new Map(plan.symbols.map(s => [s.id, s.name]));
      const ids = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
      const symbolNames = ids.map(id => symbolById.get(id) ?? id);
      const boardState = spec.boardState ?? 'empty_reels';
      const hasFigure = spec.hasFigure ?? Boolean(plan.host);
      const prompt = buildSymbolSheetPrompt({ symbolNames, look, boardState, hasFigure });
      const refRegion = values['ref-region'] ? parseRegion(values['ref-region']) : undefined;

      const job = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
        kind: 'step',
        step: 'symbol-sheet',
        workflow: symbolSheetWorkflow,
        operation: {
          kind: 'symbolSheet',
          sourceId: conceptId,
          dimensions: conceptDims,
          ...(refRegion && { referenceRegion: refRegion }),
          outputDimensions: { width: 1152, height: 672 },
          prompt,
          look,
          symbolNames,
          boardState,
          hasFigure,
        },
        count: 3,
        plan,
      }), null, undefined, { wholeGame: true }));
      for (let i = 0; i < 3; i++) {
        await runTurn(db, ops, worker.handler);
      }
      const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, job.id));
      const result = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
      if (result?.kind === 'tries') {
        for (const entry of result.tries) {
          if (entry.status !== 'ready') continue;
          const file = await store.read(projectId, entry.variantId);
          const { data, info } = await sharp(file.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
          const sep = separateSheetSymbols(new Uint8Array(data), { width: info.width, height: info.height });
          const setStats = measureSymbolSet(sep.pieces);
          const finishPlan = finishMode === 'matched'
            ? computeMatchedFinish(sceneStats, setStats)
            : { settingsVersion: 'v1', mode: 'none' as const };
          const tryDir = join(outDir, `try-${entry.index}`);
          mkdirSync(tryDir, { recursive: true });
          await sharp(file.bytes).toFile(join(tryDir, 'sheet-raw.png'));
          for (const piece of sep.pieces) {
            const finished = applySymbolFinish(piece.rgba, piece.dimensions, finishPlan);
            const shadow = createSymbolShadow(finished, piece.dimensions);
            await sharp(piece.rgba, { raw: { ...piece.dimensions, channels: 4 } }).png().toFile(join(tryDir, `piece-${piece.index}-raw.png`));
            await sharp(finished, { raw: { ...piece.dimensions, channels: 4 } }).png().toFile(join(tryDir, `piece-${piece.index}-finished.png`));
            await sharp(shadow, { raw: { ...piece.dimensions, channels: 4 } }).png().toFile(join(tryDir, `piece-${piece.index}-shadow.png`));
          }
          writeFileSync(join(tryDir, 'finish.json'), JSON.stringify({ finishPlan, warning: sep.warning }, null, 2));
        }
      }
      writeFileSync(join(outDir, 'sheet-summary.json'), JSON.stringify({ jobId: job.id, prompt, result }, null, 2));
      console.log(`Sheet tries saved to ${outDir}`);
      return;
    }

    if (values.mode === 'lift') {
      const outputDimensions = { width: opening.width * 4, height: opening.height * 4 };
      const job = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
        kind: 'step',
        step: 'lift-board',
        workflow: enlargeBoardWorkflow,
        operation: {
          kind: 'enlargeBoard',
          sourceId: conceptId,
          dimensions: conceptDims,
          region: opening,
          outputDimensions,
          grid: plan.grid,
        },
        count: 1,
        plan,
      }), null, undefined, { wholeGame: true }));
      await runTurn(db, ops, worker.handler);
      const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, job.id));
      const result = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
      if (result?.kind === 'tries' && result.tries[0]?.status === 'ready') {
        const file = await store.read(projectId, result.tries[0].variantId);
        const { data, info } = await sharp(file.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const extraction = extractBoardPlaces(new Uint8Array(data), { width: info.width, height: info.height }, plan.grid);
        const usablePieces = extraction.places.filter(p => p.piece).map(p => p.piece!);
        const setStats = measureSymbolSet(usablePieces);
        const finishPlan = finishMode === 'matched'
          ? computeMatchedFinish(sceneStats, setStats)
          : { settingsVersion: 'v1', mode: 'none' as const };
        for (const place of extraction.places) {
          if (!place.piece) continue;
          const finished = applySymbolFinish(place.piece.rgba, place.piece.dimensions, finishPlan);
          await sharp(place.piece.rgba, { raw: { ...place.piece.dimensions, channels: 4 } }).png().toFile(join(outDir, `place-${place.index}-raw.png`));
          await sharp(finished, { raw: { ...place.piece.dimensions, channels: 4 } }).png().toFile(join(outDir, `place-${place.index}-finished.png`));
        }
        writeFileSync(join(outDir, 'lift-finish.json'), JSON.stringify({ finishPlan, usableCount: extraction.usableCount }, null, 2));
      }
      writeFileSync(join(outDir, 'lift-summary.json'), JSON.stringify({ jobId: job.id, result }, null, 2));
      console.log(`Lifted board saved to ${outDir}`);
      return;
    }

    throw new Error(`Unknown --mode ${values.mode}`);
  } finally {
    db.close();
    rmSync(workDir, { recursive: true, force: true });
  }
}

if (import.meta.main) await runSymbolsCli(process.argv.slice(2));
