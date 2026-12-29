import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { isDeepStrictEqual } from 'node:util';
import sharp from 'sharp';
import { z } from 'zod';
import { artworkStore, getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import {
  CONCEPT_MAX_FILE_BYTES, GamePlan, JobResult, StepJob, SymbolLook, type Region,
} from '../../../libs/scenaria/contracts/index.ts';
import { submitJob } from '../../../libs/scenaria/jobs/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import {
  enlargeBoardWorkflow, localConceptWorkflowDefault, symbolSheetWorkflow,
} from '../../../libs/scenaria/provider/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import {
  defaultSymbolSettings, evaluateSymbolSelection, mergeSymbolPicks,
  SYMBOL_SETTINGS_VERSION, type SymbolFinishMode, type VersionedSymbolSettings,
} from '../../../libs/scenaria/symbols/index.ts';
import { listSteps, pickStepTry, requestMoreTries } from '../../../libs/scenaria/tries/steps.ts';
import { migrateApiDatabase, openApiDatabase } from '../api/database.ts';
import { creativeWorker } from '../worker/creative.ts';
import { runTurn } from '../worker/runner.ts';

function parseRegion(value: string): Region {
  const parts = value.split(',').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0)) {
    throw new Error('Expected region as x,y,width,height');
  }
  return { x: parts[0]!, y: parts[1]!, width: parts[2]!, height: parts[3]! };
}

const PieceSetting = z.object({
  index: z.int().nonnegative(),
  rawId: z.string().min(1),
  finishedId: z.string().min(1),
  shadowId: z.string().min(1),
  region: z.object({ x: z.int(), y: z.int(), width: z.int().positive(), height: z.int().positive() }),
  touchesEdge: z.boolean().optional(),
});

const ArtworkSymbolSettings = z.object({
  unmaskedId: z.string().min(1).optional(),
  finishPlan: z.unknown().optional(),
  warning: z.string().optional(),
  pieces: z.array(PieceSetting).optional(),
  places: z.array(z.unknown()).optional(),
  usableCount: z.int().nonnegative().optional(),
});

const AssignmentFile = z.strictObject({
  tryJobId: z.string().min(1),
  tryVariantId: z.string().min(1),
  assignments: z.array(z.strictObject({
    pieceIndex: z.int().nonnegative(),
    symbolId: z.string().min(1).nullable(),
  })),
});

const InputSpec = z.strictObject({
  plan: GamePlan,
  look: SymbolLook,
  boardState: z.enum(['with_symbols', 'empty_reels']).optional(),
  hasFigure: z.boolean().optional(),
});

function readJobMessage(db: Awaited<ReturnType<typeof openApiDatabase>>, projectId: string, jobId: string): string | undefined {
  const row = db.read(tx => tx.get(
    `SELECT entry ->> '$.message.text' AS text FROM project_chat
     WHERE project = ? AND entry ->> '$.jobId' = ? AND entry ->> '$.message.kind' = 'summary'
     ORDER BY rowid DESC LIMIT 1`,
    projectId, jobId,
  ));
  return row?.text ? String(row.text) : undefined;
}

function ensureProject(db: Awaited<ReturnType<typeof openApiDatabase>>) {
  const existing = db.read(tx => tx.get('SELECT id FROM projects LIMIT 1'));
  if (existing) return String(existing.id);
  const owner = db.read(tx => tx.get('SELECT id FROM accounts LIMIT 1'));
  const ownerId = owner ? String(owner.id) : db.write(tx => insertAccount(tx, 'artist', 'unused'));
  return db.write(tx => createProject(tx, ownerId, { requestId: 'cli-proj', name: 'Symbols Run' }).project.projectId);
}

function ensureFreshOutDir(dir: string, mode: string) {
  if (!existsSync(dir)) return;
  const ownedNames = new Set([
    'concept-summary.json',
    'sheet-summary.json',
    'lift-summary.json',
    'lift-finish.json',
    'board-cut.png',
    'board-enlarged.png',
  ]);
  const conflict = readdirSync(dir).find(name => {
    const lower = name.toLowerCase();
    if (mode === 'concept') return lower === 'concept-summary.json' || lower.startsWith('try-');
    if (mode === 'sheet') return lower === 'sheet-summary.json' || lower.startsWith('try-');
    if (mode === 'lift') return ownedNames.has(lower) || lower.startsWith('place-');
    return false;
  });
  if (conflict) {
    throw new Error(`Output directory ${dir} already contains prior run artifact ${conflict}; use a fresh --out directory`);
  }
}

async function runJobTurns(
  db: Awaited<ReturnType<typeof openApiDatabase>>,
  ops: ReturnType<ReturnType<typeof creativeWorker>['provider']>,
  handler: ReturnType<typeof creativeWorker>['handler'],
  projectId: string,
  jobId: string,
  maxTurns: number,
) {
  const stopStates = new Set(['completed', 'failed', 'blocked', 'cancelled', 'interrupted']);
  for (let i = 0; i < maxTurns; i++) {
    const ran = await runTurn(db, ops, handler, { jobId });
    const job = db.read(tx => getJob(tx, projectId, jobId));
    if (!ran || !job || stopStates.has(job.state)) break;
  }
}

async function exportSheetTry(
  store: ReturnType<typeof artworkStore>,
  projectId: string,
  variantId: string,
  tryDir: string,
  settings: z.infer<typeof ArtworkSymbolSettings>,
) {
  mkdirSync(tryDir);
  const cutFile = await store.read(projectId, variantId);
  writeFileSync(join(tryDir, 'sheet-cut.png'), cutFile.bytes, { flag: 'wx' });
  if (settings.unmaskedId) {
    const rawFile = await store.read(projectId, settings.unmaskedId);
    writeFileSync(join(tryDir, 'sheet-unsegmented.png'), rawFile.bytes, { flag: 'wx' });
  }
  for (const piece of settings.pieces ?? []) {
    const raw = await store.read(projectId, piece.rawId);
    const fin = await store.read(projectId, piece.finishedId);
    const shd = await store.read(projectId, piece.shadowId);
    writeFileSync(join(tryDir, `piece-${piece.index}-raw.png`), raw.bytes, { flag: 'wx' });
    writeFileSync(join(tryDir, `piece-${piece.index}-finished.png`), fin.bytes, { flag: 'wx' });
    writeFileSync(join(tryDir, `piece-${piece.index}-shadow.png`), shd.bytes, { flag: 'wx' });
  }
  writeFileSync(join(tryDir, 'finish.json'), JSON.stringify({
    settingsVersion: SYMBOL_SETTINGS_VERSION,
    finishPlan: settings.finishPlan,
    warning: settings.warning,
    pieces: settings.pieces ?? [],
  }, null, 2), { flag: 'wx' });
}

export async function runSymbolsCli(
  argv: string[],
  symbolSettings: VersionedSymbolSettings = defaultSymbolSettings,
) {
  const defaultMode = symbolSettings.defaultSource === 'lifted' ? 'lift' : 'sheet';
  const defaultOpeningArg = `${symbolSettings.defaultBoardOpening.x},${symbolSettings.defaultBoardOpening.y},${symbolSettings.defaultBoardOpening.width},${symbolSettings.defaultBoardOpening.height}`;
  const { values } = parseArgs({
    args: argv,
    options: {
      mode: { type: 'string', default: defaultMode },
      comfy: { type: 'string', default: 'http://127.0.0.1:8188' },
      'check-only': { type: 'boolean', default: false },
      input: { type: 'string' },
      concept: { type: 'string' },
      out: { type: 'string' },
      db: { type: 'string' },
      artwork: { type: 'string' },
      job: { type: 'string' },
      assignments: { type: 'string' },
      finish: { type: 'string' },
      'board-region': { type: 'string', default: defaultOpeningArg },
      'ref-region': { type: 'string' },
    },
  });

  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(values.comfy)) {
    throw new Error('Expected --comfy http://127.0.0.1:PORT');
  }

  const resolvedFinish = values.finish ?? (values.mode === 'lift' ? symbolSettings.defaultFinish : 'matched');
  if (resolvedFinish !== 'matched' && resolvedFinish !== 'none') {
    throw new Error(`Invalid --finish ${resolvedFinish}; expected matched or none`);
  }
  if (values.mode === 'sheet' && resolvedFinish === 'none') {
    throw new Error('--finish none is only supported for lifted boards (--mode lift), not symbol sheets');
  }
  const finishMode: SymbolFinishMode = resolvedFinish;

  if (!values['check-only'] && !values.out) {
    throw new Error('Supply --out DIRECTORY (or --check-only)');
  }

  const outDir = values.out ? resolve(values.out) : resolve('.');
  if (!values['check-only'] && (values.mode === 'concept' || values.mode === 'sheet' || values.mode === 'lift')) {
    ensureFreshOutDir(outDir, values.mode);
  }
  if (values.out) mkdirSync(outDir, { recursive: true });
  const dbPath = values.db ? resolve(values.db) : join(outDir, 'scenaria.sqlite');
  const artDir = values.artwork ? resolve(values.artwork) : join(outDir, 'art');

  const db = await openApiDatabase(dbPath);
  try {
    await migrateApiDatabase(db);
    const projectId = ensureProject(db);
    const worker = creativeWorker(db, artDir, { wholeGame: true });
    const ops = worker.provider(values.comfy);
    const store = artworkStore(db, artDir);
    if (values['check-only']) {
      const workflows = [localConceptWorkflowDefault, symbolSheetWorkflow, enlargeBoardWorkflow];
      const results = await Promise.all(workflows.map(async wf => ({
        workflow: `${wf.id}/${wf.version}`,
        deps: await ops.dependencies(wf),
      })));
      console.log(JSON.stringify(results, null, 2));
      if (results.some(r => r.deps.status !== 'ready')) {
        throw new Error('One or more required workflows are not ready');
      }
      return;
    }

    if (values.mode === 'pick') {
      if (!values.job || !values.assignments || !values.input) {
        throw new Error('--mode pick requires --job FIRST_JOB_ID, --assignments FILE.json, and --input FILE.json');
      }
      const { plan } = InputSpec.parse(JSON.parse(readFileSync(resolve(values.input), 'utf8')));
      const assignmentInput = AssignmentFile.parse(JSON.parse(readFileSync(resolve(values.assignments), 'utf8')));
      const expectedIds = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
      if (expectedIds.length !== 6 || new Set(expectedIds).size !== 6) {
        throw new Error(`Expected 6 distinct symbol IDs, got ${expectedIds.length}`);
      }
      const expectedSet = new Set(expectedIds);

      // Validate step chain and plan match in DB
      const { steps } = db.read(tx => listSteps(tx, projectId, { wholeGame: true }));
      const stepSummary = steps.find(s => s.firstJobId === values.job);
      if (!stepSummary) {
        throw new Error(`Unknown step job ${values.job}`);
      }
      if (stepSummary.plan && !isDeepStrictEqual(stepSummary.plan, plan)) {
        throw new Error('Input plan does not match the recorded plan for this step');
      }
      const terminalStates = new Set(['completed', 'failed', 'blocked', 'cancelled']);
      if (stepSummary.jobs.some(j => !terminalStates.has(j.state))) {
        throw new Error('Step still has an active job; wait for every job to settle before picking');
      }
      const readyVariants = new Map<string, string>();
      for (const j of stepSummary.jobs) {
        for (const t of j.tries) {
          if (t.status === 'ready') readyVariants.set(t.variantId, j.id);
        }
      }
      if (readyVariants.get(assignmentInput.tryVariantId) !== assignmentInput.tryJobId) {
        throw new Error(`Variant ${assignmentInput.tryVariantId} does not belong to ready tries of job ${values.job}`);
      }

      const art = db.read(tx => getArtwork(tx, projectId, assignmentInput.tryVariantId));
      const settings = ArtworkSymbolSettings.parse(art.settings);
      const pieces = settings.pieces ?? [];
      const pieceByIndex = new Map(pieces.map(p => [p.index, p]));

      const pickSymbolNameById = new Map(stepSummary.plan?.symbols.map(s => [s.id, s.name]) ?? []);
      const picksPath = join(outDir, 'picks.json');
      const PickRecord = z.strictObject({
        jobId: z.string().min(1),
        pieceIndex: z.int().nonnegative(),
        variantId: z.string().min(1),
        finishedId: z.string().min(1),
        shadowId: z.string().min(1),
      });
      const existingPicks = existsSync(picksPath)
        ? new Map(Object.entries(z.record(z.string(), PickRecord).parse(JSON.parse(readFileSync(picksPath, 'utf8')))))
        : new Map<string, z.infer<typeof PickRecord>>();

      // Validate existing picks against this step's ready tries and unique (variantId, pieceIndex)
      const usedKeys = new Set<string>();
      for (const [symbolId, pick] of existingPicks) {
        if (!expectedSet.has(symbolId)) {
          throw new Error(`Stale pick for unknown symbol ${symbolId} in picks.json`);
        }
        if (readyVariants.get(pick.variantId) !== pick.jobId) {
          throw new Error(`Stale pick variant ${pick.variantId} (job ${pick.jobId}) does not belong to step ${values.job}`);
        }
        const pickArt = db.read(tx => getArtwork(tx, projectId, pick.variantId));
        const pickPieces = ArtworkSymbolSettings.parse(pickArt.settings).pieces ?? [];
        const matchedPiece = pickPieces.find(p => p.index === pick.pieceIndex);
        if (!matchedPiece || matchedPiece.finishedId !== pick.finishedId || matchedPiece.shadowId !== pick.shadowId) {
          throw new Error(`Stale or invalid piece ${pick.pieceIndex} for variant ${pick.variantId} in picks.json`);
        }
        const key = `${pick.variantId}:${pick.pieceIndex}`;
        if (usedKeys.has(key)) {
          throw new Error(`Duplicate piece ${key} in existing picks.json`);
        }
        usedKeys.add(key);
      }

      // Validate incoming assignments (check piece ownership across the entire request BEFORE fill-only filtering)
      const persistedSymbols = stepSummary.pick?.choice.kind === 'try'
        ? stepSummary.pick.choice.symbols
        : undefined;
      const incoming = new Map<string, z.infer<typeof PickRecord>>();
      const incomingList: { pieceIndex: number; symbolId: string; usable: boolean }[] = [];
      const duplicateSymbols = new Set<string>();
      const requestPieceKeys = new Set<string>();
      const ownerByPieceKey = new Map<string, string>();
      for (const [symbolId, pick] of existingPicks) {
        ownerByPieceKey.set(`${pick.variantId}:${pick.pieceIndex}`, symbolId);
      }
      if (persistedSymbols) {
        for (const [symbolId, pick] of Object.entries(persistedSymbols)) {
          ownerByPieceKey.set(`${pick.variantId}:${pick.pieceIndex}`, symbolId);
        }
      }
      for (const a of assignmentInput.assignments) {
        if (!a.symbolId) continue;
        if (!expectedSet.has(a.symbolId)) {
          throw new Error(`Unknown symbolId ${a.symbolId}; expected one of ${expectedIds.join(', ')}`);
        }
        const piece = pieceByIndex.get(a.pieceIndex);
        if (!piece) {
          throw new Error(`Invalid pieceIndex ${a.pieceIndex} for variant ${assignmentInput.tryVariantId}`);
        }
        const key = `${assignmentInput.tryVariantId}:${a.pieceIndex}`;
        if (requestPieceKeys.has(key)) {
          throw new Error(`Piece ${key} is already assigned to another symbol in this request`);
        }
        requestPieceKeys.add(key);
        const priorOwner = ownerByPieceKey.get(key);
        if (priorOwner !== undefined && priorOwner !== a.symbolId) {
          throw new Error(`Piece ${key} is already assigned to another symbol (${priorOwner})`);
        }
        const priorForSymbol = existingPicks.get(a.symbolId);
        if (priorForSymbol && priorForSymbol.variantId === assignmentInput.tryVariantId
          && priorForSymbol.pieceIndex !== a.pieceIndex) {
          throw new Error(
            `Symbol ${a.symbolId} is already picked as piece ${priorForSymbol.pieceIndex} on variant ${priorForSymbol.variantId}; refusing conflicting piece ${a.pieceIndex}`,
          );
        }
        incomingList.push({ pieceIndex: a.pieceIndex, symbolId: a.symbolId, usable: true });
        if (incoming.has(a.symbolId)) {
          duplicateSymbols.add(a.symbolId);
          continue;
        }
        incoming.set(a.symbolId, {
          jobId: assignmentInput.tryJobId,
          pieceIndex: a.pieceIndex,
          variantId: assignmentInput.tryVariantId,
          finishedId: piece.finishedId,
          shadowId: piece.shadowId,
        });
      }

      if (persistedSymbols) {
        for (const [symbolId, pick] of existingPicks) {
          if (!isDeepStrictEqual(persistedSymbols[symbolId], pick)) {
            throw new Error(`Existing picks.json conflicts with completed step pick for ${symbolId}`);
          }
        }
        const hasMatchingPickForVariant = [...incoming.entries()].some(
          ([symbolId, pick]) => persistedSymbols[symbolId]?.variantId === assignmentInput.tryVariantId
            && isDeepStrictEqual(persistedSymbols[symbolId], pick),
        );
        for (const [symbolId, pick] of incoming) {
          const persisted = persistedSymbols[symbolId];
          if (isDeepStrictEqual(persisted, pick)) continue;
          const isCrossVariantPreserved = persisted !== undefined
            && persisted.variantId !== assignmentInput.tryVariantId
            && hasMatchingPickForVariant;
          if (!isCrossVariantPreserved) {
            throw new Error(`Step already has a conflicting pick for ${symbolId}; refusing to overwrite existing picks`);
          }
        }
        if (duplicateSymbols.size > 0) {
          throw new Error('Step already has a completed pick; duplicate assignments conflict with persisted picks');
        }
        if (existingPicks.size !== Object.keys(persistedSymbols).length) {
          writeFileSync(picksPath, JSON.stringify(persistedSymbols, null, 2));
        }
        writeFileSync(join(outDir, 'pick-status.json'), JSON.stringify({
          complete: true,
          missing: [],
          missingNames: [],
          duplicates: [],
          pickedCount: Object.keys(persistedSymbols).length,
        }, null, 2));
        return;
      }

      if (duplicateSymbols.size > 0) {
        const mergedPreview = new Map(existingPicks);
        const evalAssignments: { pieceIndex: number; symbolId: string; usable: boolean }[] = [];
        let nextIdx = 0;
        for (const [symbolId] of mergedPreview) {
          evalAssignments.push({ pieceIndex: nextIdx++, symbolId, usable: true });
        }
        for (const item of incomingList) {
          if (!mergedPreview.has(item.symbolId)) {
            evalAssignments.push({ pieceIndex: nextIdx++, symbolId: item.symbolId, usable: true });
          }
        }
        const check = evaluateSymbolSelection(
          expectedIds,
          evalAssignments,
          new Set(evalAssignments.map(a => a.pieceIndex)),
        );
        writeFileSync(join(outDir, 'pick-status.json'), JSON.stringify({
          complete: false,
          missing: check.missing,
          missingNames: check.missing.map(id => pickSymbolNameById.get(id) ?? id),
          duplicates: check.duplicates,
          pickedCount: existingPicks.size,
        }, null, 2));
        return;
      }

      const merged = mergeSymbolPicks(existingPicks, incoming);
      const mergedAssignments = [...merged.entries()].map(([symbolId], idx) => ({
        pieceIndex: idx,
        symbolId,
        usable: true,
      }));
      const validMergedIndices = new Set(mergedAssignments.map(a => a.pieceIndex));
      const check = evaluateSymbolSelection(expectedIds, mergedAssignments, validMergedIndices);

      const nextChoice = {
        kind: 'try' as const,
        jobId: assignmentInput.tryJobId,
        variantId: assignmentInput.tryVariantId,
        symbols: Object.fromEntries(merged),
      };

      if (check.canTakeSet) {
        db.write(tx => pickStepTry(tx, projectId, values.job!, {
          requestId: randomUUID(),
          choice: nextChoice,
          replaces: null,
        }, { wholeGame: true }));
      }
      writeFileSync(picksPath, JSON.stringify(Object.fromEntries(merged), null, 2));
      writeFileSync(join(outDir, 'pick-status.json'), JSON.stringify({
        complete: check.canTakeSet,
        missing: check.missing,
        missingNames: check.missing.map(id => pickSymbolNameById.get(id) ?? id),
        duplicates: check.duplicates,
        pickedCount: merged.size,
      }, null, 2));
      return;
    }

    if (values.mode === 'more') {
      if (!values.job) throw new Error('--mode more requires --job FIRST_JOB_ID');
      const moreJob = db.write(tx => requestMoreTries(
        tx,
        projectId,
        values.job!,
        { requestId: randomUUID() },
        { wholeGame: true },
      ));
      const morePayload = StepJob.parse(db.read(tx => getJob(tx, projectId, moreJob.id))!.payload);
      await runJobTurns(db, ops, worker.handler, projectId, moreJob.id, morePayload.count);
      const finalJob = db.read(tx => getJob(tx, projectId, moreJob.id))!;
      const blockedMessage = readJobMessage(db, projectId, moreJob.id);
      const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, moreJob.id));
      const result = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
      if (result?.kind === 'tries') {
        for (const entry of result.tries) {
          if (entry.status !== 'ready') continue;
          const tryDir = join(outDir, `more-${moreJob.id}-try-${entry.index}`);
          if (morePayload.operation.kind === 'concept') {
            const file = await store.read(projectId, entry.variantId);
            mkdirSync(tryDir);
            writeFileSync(join(tryDir, 'concept.png'), file.bytes, { flag: 'wx' });
          } else {
            const art = db.read(tx => getArtwork(tx, projectId, entry.variantId));
            const settings = ArtworkSymbolSettings.parse(art.settings);
            await exportSheetTry(store, projectId, entry.variantId, tryDir, settings);
          }
        }
      }
      const readyCount = result?.kind === 'tries' ? result.tries.filter(t => t.status === 'ready').length : 0;
      writeFileSync(join(outDir, 'more-summary.json'), JSON.stringify({
        jobId: moreJob.id,
        state: finalJob.state,
        blockedReason: finalJob.blockedReason,
        ...(blockedMessage && { blockedMessage }),
        result,
      }, null, 2));
      if (finalJob.state !== 'completed' || readyCount === 0) {
        throw new Error(`More-tries job ${moreJob.id} failed (state=${finalJob.state}, reason=${blockedMessage ?? finalJob.blockedReason ?? 'none'})`);
      }
      return;
    }

    if (!values.input) {
      throw new Error('Supply --input FILE.json');
    }

    const spec = InputSpec.parse(JSON.parse(readFileSync(resolve(values.input), 'utf8')));
    const { plan, look } = spec;
    const expectedIds = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
    if (expectedIds.length !== 6 || new Set(expectedIds).size !== 6) {
      throw new Error(`Expected 6 distinct symbol IDs, got ${expectedIds.length}`);
    }
    const symbolNameById = new Map(plan.symbols.map(s => [s.id, s.name]));
    const expectedSymbolNames = expectedIds.map(id => symbolNameById.get(id)).filter((n): n is string => n !== undefined);
    if (expectedSymbolNames.length !== 6 || new Set(expectedSymbolNames.map(n => n.trim().toLowerCase())).size !== 6) {
      throw new Error('Expected 6 distinct symbol names in plan');
    }
    const opening = parseRegion(values['board-region']);

    if (values.mode === 'concept') {
      const instructions = symbolSettings.conceptInstructions(plan, look);
      const job = db.write(tx => submitJob(tx, projectId, randomUUID(), StepJob.parse({
        kind: 'step',
        step: 'symbol-concept',
        workflow: localConceptWorkflowDefault,
        operation: {
          kind: 'concept',
          prompt: instructions,
          dimensions: { width: 1152, height: 672 },
          references: [],
        },
        count: 3,
        plan,
        look,
        settingsVersion: symbolSettings.version,
      }), null, undefined, { wholeGame: true }));
      await runJobTurns(db, ops, worker.handler, projectId, job.id, 3);
      const finalJob = db.read(tx => getJob(tx, projectId, job.id))!;
      const blockedMessage = readJobMessage(db, projectId, job.id);
      const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, job.id));
      const result = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
      let readyCount = 0;
      if (result?.kind === 'tries') {
        for (const entry of result.tries) {
          if (entry.status !== 'ready') continue;
          readyCount++;
          const file = await store.read(projectId, entry.variantId);
          const tryDir = join(outDir, `try-${entry.index}`);
          mkdirSync(tryDir);
          writeFileSync(join(tryDir, 'concept.png'), file.bytes, { flag: 'wx' });
        }
      }
      writeFileSync(join(outDir, 'concept-summary.json'), JSON.stringify({
        jobId: job.id,
        state: finalJob.state,
        blockedReason: finalJob.blockedReason,
        ...(blockedMessage && { blockedMessage }),
        settingsVersion: symbolSettings.version,
        look,
        instructions,
        result,
      }, null, 2));
      if (finalJob.state !== 'completed' || readyCount === 0) {
        throw new Error(`Concept job ${job.id} failed (state=${finalJob.state}, reason=${blockedMessage ?? finalJob.blockedReason ?? 'none'})`);
      }
      console.log(`Concept tries saved to ${outDir}`);
      return;
    }

    if (!values.concept) {
      throw new Error(`--concept FILE.png is required for mode=${values.mode}`);
    }
    const conceptBytes = readFileSync(resolve(values.concept));
    if (conceptBytes.byteLength > CONCEPT_MAX_FILE_BYTES) {
      throw new Error('Concept image exceeds 8 MiB limit');
    }
    const { info } = await sharp(conceptBytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const conceptDims = { width: info.width, height: info.height };
    if (conceptDims.width > 2048 || conceptDims.height > 2048 || conceptDims.width * conceptDims.height > 1_572_864) {
      throw new Error(`Concept dimensions ${conceptDims.width}x${conceptDims.height} exceed 2048x2048 / 1,572,864 px limit`);
    }
    const conceptId = randomUUID();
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
    }, [{ id: conceptId, bytes: conceptBytes }]);

    if (values.mode === 'sheet') {
      const symbolById = new Map(plan.symbols.map(s => [s.id, s]));
      const ids = plan.conceptSymbols ?? plan.symbols.slice(0, 6).map(s => s.id);
      const symbolNames = ids.map(id => symbolById.get(id)?.name ?? id);
      const symbolShapes = ids.map(id => symbolById.get(id)?.shape ?? null);
      const hasShapes = symbolShapes.some(Boolean);
      const boardState = spec.boardState ?? 'empty_reels';
      const hasFigure = spec.hasFigure ?? Boolean(plan.host);
      const prompt = symbolSettings.sheetPrompt({
        symbolNames,
        ...(hasShapes && { symbolShapes }),
        look,
        boardState,
        hasFigure,
      });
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
          boardOpening: opening,
          outputDimensions: { width: 1152, height: 672 },
          promptVersion: symbolSettings.version,
          prompt,
          look,
          symbolNames,
          ...(hasShapes && { symbolShapes }),
          boardState,
          hasFigure,
        },
        count: 3,
        plan,
      }), null, undefined, { wholeGame: true }));

      await runJobTurns(db, ops, worker.handler, projectId, job.id, 3);
      const finalJob = db.read(tx => getJob(tx, projectId, job.id))!;
      const blockedMessage = readJobMessage(db, projectId, job.id);
      const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, job.id));
      const result = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
      let readyCount = 0;
      if (result?.kind === 'tries') {
        for (const entry of result.tries) {
          if (entry.status !== 'ready') continue;
          readyCount++;
          const art = db.read(tx => getArtwork(tx, projectId, entry.variantId));
          const settings = ArtworkSymbolSettings.parse(art.settings);
          await exportSheetTry(store, projectId, entry.variantId, join(outDir, `try-${entry.index}`), settings);
        }
      }
      writeFileSync(join(outDir, 'sheet-summary.json'), JSON.stringify({
        jobId: job.id,
        state: finalJob.state,
        blockedReason: finalJob.blockedReason,
        ...(blockedMessage && { blockedMessage }),
        prompt,
        result,
      }, null, 2));
      if (finalJob.state !== 'completed' || readyCount === 0) {
        throw new Error(`Sheet job ${job.id} failed (state=${finalJob.state}, reason=${blockedMessage ?? finalJob.blockedReason ?? 'none'})`);
      }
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
          finishMode,
        },
        count: 1,
        plan,
      }), null, undefined, { wholeGame: true }));

      await runJobTurns(db, ops, worker.handler, projectId, job.id, 1);
      const finalJob = db.read(tx => getJob(tx, projectId, job.id))!;
      const blockedMessage = readJobMessage(db, projectId, job.id);
      const row = db.read(tx => tx.get('SELECT result FROM job_results WHERE project = ? AND job = ?', projectId, job.id));
      const result = row ? JobResult.parse(JSON.parse(String(row.result))) : undefined;
      const entry = result?.kind === 'tries' ? result.tries[0] : undefined;

      const entryVariantId = entry?.variantId;
      if (entryVariantId) {
        const art = db.read(tx => getArtwork(tx, projectId, entryVariantId));
        const settings = ArtworkSymbolSettings.parse(art.settings);
        const cutFile = await store.read(projectId, entryVariantId);
        writeFileSync(join(outDir, 'board-cut.png'), cutFile.bytes, { flag: 'wx' });
        if (settings.unmaskedId) {
          const rawFile = await store.read(projectId, settings.unmaskedId);
          writeFileSync(join(outDir, 'board-enlarged.png'), rawFile.bytes, { flag: 'wx' });
        }
        for (const piece of settings.pieces ?? []) {
          const raw = await store.read(projectId, piece.rawId);
          const fin = await store.read(projectId, piece.finishedId);
          const shd = await store.read(projectId, piece.shadowId);
          writeFileSync(join(outDir, `place-${piece.index}-raw.png`), raw.bytes, { flag: 'wx' });
          writeFileSync(join(outDir, `place-${piece.index}-finished.png`), fin.bytes, { flag: 'wx' });
          writeFileSync(join(outDir, `place-${piece.index}-shadow.png`), shd.bytes, { flag: 'wx' });
        }
        writeFileSync(join(outDir, 'lift-finish.json'), JSON.stringify({
          settingsVersion: SYMBOL_SETTINGS_VERSION,
          finishMode,
          finishPlan: settings.finishPlan,
          usableCount: settings.usableCount,
          places: settings.places,
          pieces: settings.pieces ?? [],
        }, null, 2), { flag: 'wx' });
      }

      writeFileSync(join(outDir, 'lift-summary.json'), JSON.stringify({
        jobId: job.id,
        state: finalJob.state,
        blockedReason: finalJob.blockedReason,
        ...(blockedMessage && { blockedMessage }),
        result,
      }, null, 2));
      if (finalJob.state !== 'completed' || entry?.status !== 'ready') {
        throw new Error(`Lift job ${job.id} failed (state=${finalJob.state}, reason=${entry?.status === 'failed' ? entry.reason : (blockedMessage ?? finalJob.blockedReason ?? 'none')})`);
      }
      console.log(`Lifted board saved to ${outDir}`);
      return;
    }

    throw new Error(`Unknown --mode ${values.mode}`);
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  runSymbolsCli(process.argv.slice(2)).catch(err => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
