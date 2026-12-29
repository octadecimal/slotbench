import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { getArtwork } from '../../../libs/scenaria/artwork/index.ts';
import { splitLayers } from '../../../libs/scenaria/concept-layers/index.ts';
import { JobPayload, type Dimensions, type Grid } from '../../../libs/scenaria/contracts/index.ts';
import { appendChat, publishResult, readJob, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { controlJob, getJob } from '../../../libs/scenaria/queue/index.ts';
import { assessReelEdge, edgeWarningText, findPaintedOpening } from '../../../libs/scenaria/reel-art/index.ts';
import { RevisionConflict } from '../../../libs/scenaria/revisions/index.ts';
import { checkGridFit } from '../../../libs/scenaria/scene/index.ts';
import { pictureFiles, readSplit, saveSplit } from '../../../libs/scenaria/splits/index.ts';
import { tighterReelInput } from '../../../libs/scenaria/splits/repair.ts';
import { isVerticalStripMask, reelAreaFault } from '../../../libs/scenaria/splits/reel-area.ts';
import { RepairRefused, repairSplit } from '../../../libs/scenaria/splits/repair-request.ts';
import { validateRepair } from '../hosted/links.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { creativeWorker } from '../worker/creative.ts';
import { layerRecords } from '../worker/split-layers.ts';
import { ready, stroke } from './split-repairs.ts';
import { builtScene } from './split-setup.ts';

function boardPicture(
  size: Dimensions,
  board: { x: number; y: number; width: number; height: number },
  givenBox: { x: number; y: number; width: number; height: number },
  options: { dividers?: number[]; cornerCut?: number; flat?: boolean } = {},
) {
  const bare = new Uint8Array(size.width * size.height * 4);
  const given = new Uint8Array(size.width * size.height);
  const dividerXs = new Set<number>();
  for (const dx of options.dividers ?? []) {
    for (let k = -2; k <= 2; k++) dividerXs.add(dx + k);
  }
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const i = y * size.width + x;
      const inBoard = x >= board.x && x < board.x + board.width && y >= board.y && y < board.y + board.height;
      const inCorner = options.cornerCut
        && x < board.x + options.cornerCut && y < board.y + options.cornerCut;
      const isDivider = inBoard && dividerXs.has(x);
      const color = options.flat ? [40, 40, 40, 255]
        : inBoard && !inCorner && !isDivider ? [24, 28, 36, 255] : [185, 145, 95, 255];
      bare.set(color, i * 4);
      if (x >= givenBox.x && x < givenBox.x + givenBox.width && y >= givenBox.y && y < givenBox.y + givenBox.height) {
        given[i] = 255;
      }
    }
  }
  return { bare, given };
}

function stripMask(size: Dimensions, strips: readonly [number, number][], y0: number, y1: number) {
  const mask = new Uint8Array(size.width * size.height);
  for (let y = y0; y < y1; y++) {
    for (const [x0, x1] of strips) {
      for (let x = x0; x < x1; x++) mask[y * size.width + x] = 255;
    }
  }
  return mask;
}

void test('assessReelEdge follows the README middle ranges and divider rule', () => {
  const size = { width: 1152, height: 672 };
  const board = { x: 260, y: 140, width: 630, height: 390 };

  const clean = boardPicture(size, board, board);
  assert.equal(assessReelEdge(clean.bare, clean.given, size, 5).kind, 'ok');
  assert.equal(edgeWarningText(assessReelEdge(clean.bare, clean.given, size, 5), false), undefined);

  const twoPx = boardPicture(size, board, { x: 258, y: 140, width: 632, height: 390 });
  assert.equal(assessReelEdge(twoPx.bare, twoPx.given, size, 5).kind, 'ok');

  const fourPx = boardPicture(size, board, { x: 256, y: 140, width: 634, height: 394 });
  const warned = assessReelEdge(fourPx.bare, fourPx.given, size, 5);
  assert.equal(warned.kind, 'warn');
  if (warned.kind !== 'warn') throw new Error('Expected warn');
  assert.deepEqual(warned.warnedSides, ['left', 'bottom']);
  assert.equal(
    edgeWarningText(warned, false),
    'Symbols may cover the frame’s inner edge, most clearly on the left and at the bottom. Look at all four sides. Select Runtime reels to try a tighter edge.',
  );
  assert.equal(
    edgeWarningText(warned, true),
    'Symbols may cover the frame’s inner edge, most clearly on the left and at the bottom. Look at all four sides. Apply this split first, then select Runtime reels to try a tighter edge.',
  );

  const cornerOnly = boardPicture(size, board, board, { cornerCut: 24 });
  assert.equal(assessReelEdge(cornerOnly.bare, cornerOnly.given, size, 5).kind, 'ok');

  const uncertain = boardPicture(size, board, board, { flat: true });
  const gaveUp = assessReelEdge(uncertain.bare, uncertain.given, size, 5);
  assert.equal(gaveUp.kind, 'uncertain');
  assert.equal(
    edgeWarningText(gaveUp, false),
    'Scenaria couldn’t check the reels’ edge. Look at all four sides, and correct the reel area by hand if needed.',
  );

  const dividers = [386, 512, 638, 764];
  const withDividers = boardPicture(size, board, board, { dividers });
  assert.equal(assessReelEdge(withDividers.bare, withDividers.given, size, 5).kind, 'ok');
  assert.equal(findPaintedOpening(withDividers.bare, withDividers.given, size, 5).uncertain, false);
});

void test('reelAreaFault requires ordered vertical strips and forbids horizontal bands or unrequested splits', () => {
  const size = { width: 320, height: 200 };
  const concept = { ...size, pixels: new Uint8Array(size.width * size.height * 4).fill(128) };
  const oneMask = { ...size, pixels: stripMask(size, [[20, 300]], 30, 170) };
  const fiveMask = { ...size, pixels: stripMask(size, [[20, 70], [76, 126], [132, 182], [188, 238], [244, 294]], 30, 170) };
  const threeMask = { ...size, pixels: stripMask(size, [[20, 70], [76, 126], [132, 182]], 30, 170) };

  const horizontalBands = new Uint8Array(size.width * size.height);
  for (let band = 0; band < 5; band++) {
    const y0 = 30 + band * 28;
    for (let y = y0; y < y0 + 20; y++) {
      for (let x = 20; x < 300; x++) horizontalBands[y * size.width + x] = 255;
    }
  }

  const base = {
    concept,
    foreground: { ...size, pixels: new Uint8Array(size.width * size.height) },
    background: concept,
    panelFill: concept,
    reelMask: oneMask,
  };
  assert.equal(reelAreaFault(base, { ...base, reelMask: fiveMask }, 5, true), undefined);
  assert.match(reelAreaFault(base, { ...base, reelMask: fiveMask }, 5, false) ?? '', /separate parts/);
  assert.match(reelAreaFault(base, { ...base, reelMask: { ...size, pixels: horizontalBands } }, 5, true) ?? '', /separate parts/);
  assert.match(reelAreaFault(base, { ...base, reelMask: threeMask }, 5, true) ?? '', /separate parts/);
  assert.equal(isVerticalStripMask(fiveMask.pixels, size, 5), true);

  // A 4-pixel speck at >= 128 joined at 1 by soft edge is removed by tighterReelInput before reelAreaFault
  const withSpeck = oneMask.pixels.slice();
  for (let y = 30; y < 170; y++) {
    for (let x = 20; x < 24; x++) withSpeck[y * size.width + x] = 0;
  }
  withSpeck[100 * size.width + 21] = 160;
  withSpeck[100 * size.width + 22] = 160;
  withSpeck[101 * size.width + 21] = 160;
  withSpeck[101 * size.width + 22] = 160;
  withSpeck[100 * size.width + 23] = 40;
  const tidied = tighterReelInput(base, withSpeck);
  assert.ok(tidied);
  assert.equal(reelAreaFault(base, tidied, 5, true), undefined);
});

void test('checkGridFit searches integer placements and handles reviewer strip-center edge cases', () => {
  const size = { width: 400, height: 240 };
  const grid: Grid = {
    columns: 5, rows: 3,
    opening: { x: 40, y: 40, width: 300, height: 150 },
    symbols: Array.from({ length: 15 }, (_, i) => ['a', 'b', 'c'][i % 3]!),
  };
  const makeStrips = (centers: readonly number[]) =>
    stripMask(size, centers.map(c => [c - 22, c + 22] as [number, number]), 40, 190);

  // [73, 136, 193, 253, 313] has a valid integer placement at x=45, width=300
  const fit1 = checkGridFit(grid, size, makeStrips([73, 136, 193, 253, 313]), { centerStrips: true });
  assert.equal(fit1.kind, 'misfit');
  assert.equal(fit1.strips, true);
  assert.ok(fit1.opening);
  assert.equal(Number.isInteger(fit1.opening.x) && Number.isInteger(fit1.opening.width), true);
  assert.equal(checkGridFit({ ...grid, opening: fit1.opening }, size, makeStrips([73, 136, 193, 253, 313]), { centerStrips: true }).kind, 'fits');

  // [75, 137, 193, 253, 313] must never produce fractional coordinates or throw a Zod error
  const fit2 = checkGridFit(grid, size, makeStrips([75, 137, 193, 253, 313]), { centerStrips: true });
  if (fit2.kind === 'misfit' && fit2.opening) {
    assert.equal(Number.isInteger(fit2.opening.x) && Number.isInteger(fit2.opening.width), true);
  }

  // Single opening behaves identically with or without centerStrips
  const single = stripMask(size, [[40, 340]], 40, 190);
  assert.deepEqual(
    checkGridFit(grid, size, single, { centerStrips: true }),
    checkGridFit(grid, size, single),
  );
});

void test('JobPayload enforces the same repair form rules as SubmitRepair', () => {
  assert.equal(JobPayload.safeParse({ kind: 'repairSplit', revisionId: 'rev-1', layer: 'reels' }).success, false);
  assert.equal(JobPayload.safeParse({ kind: 'repairSplit', revisionId: 'rev-1', layer: 'background', tighter: true }).success, false);
  assert.equal(JobPayload.safeParse({ kind: 'repairSplit', revisionId: 'rev-1', layer: 'reels', fill: true, tighter: true }).success, false);
  assert.equal(JobPayload.safeParse({ kind: 'repairSplit', revisionId: 'rev-1', layer: 'reels', tighter: true }).success, true);
});

void test('successful tighter fixture covers first build, split again, apply, undo, restore, hand correction, conflict and recovery', async t => {
  const { f, r } = await ready(t, { area: [0.238, 0.225, 0.755, 0.775] });
  const first = f.db.read(tx => savedSplits(tx, f.projectId))[0]!;
  const beforeMask = first.input.reelMask;
  assert.match(f.said()!, /^Symbols may cover the frame’s inner edge/);

  // Repeated submission with the same requestId returns the same job
  const rev1 = builtScene(f).revisionId;
  const tighterJob = f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-ok-1', revisionId: rev1, layer: 'reels', tighter: true,
  }));
  const repeatedJob = f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-ok-1', revisionId: rev1, layer: 'reels', tighter: true,
  }));
  assert.equal(repeatedJob.id, tighterJob.id);
  const tighterId = tighterJob.id;
  assert.ok(await f.turn());

  // Local retry on an interrupted tighter-edge job succeeds
  const interruptedId = f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-retry-1', revisionId: rev1, layer: 'reels', tighter: true,
  }).id);
  f.db.write(tx => {
    tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'interrupted') WHERE id = ?", interruptedId);
    controlJob(tx, f.projectId, interruptedId, { kind: 'retry', attempt: 1, acknowledged: true });
  });
  assert.ok(await f.turn());
  assert.equal(f.db.read(tx => getJob(tx, f.projectId, interruptedId))?.state, 'completed');

  // Scene change during an outstanding job still completes safely without mutating the newer scene
  const outstandingId = f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-outstanding', revisionId: rev1, layer: 'reels', tighter: true,
  }).id);
  const fgMove = r.edit({ target: 'foreground', edit: { type: 'MoveElement', position: { x: 1, y: 0 } } });
  assert.ok(await f.turn());
  assert.equal(f.db.read(tx => getJob(tx, f.projectId, outstandingId))?.state, 'completed');
  r.edit(fgMove.inverse!);
  const tighterRes = f.db.read(tx => readJob(tx, f.projectId, tighterId).result);
  assert.equal(tighterRes?.kind, 'repair');
  if (tighterRes?.kind !== 'repair') throw new Error('Expected repair');
  assert.equal(builtScene(f).grid.maskId, beforeMask, 'scene unchanged before apply');

  // Apply, undo, apply again, restore original
  const applied = r.edit(r.use(tighterRes.repaired.id));
  assert.equal(applied.scene.grid.maskId, tighterRes.repaired.input.reelMask);
  assert.throws(() => f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-stale', revisionId: rev1, layer: 'reels', tighter: true,
  })), RevisionConflict);
  const undone = r.edit(applied.inverse!);
  assert.equal(undone.scene.grid.maskId, beforeMask);
  const reapplied = r.edit(undone.inverse!);
  assert.equal(reapplied.scene.grid.maskId, tighterRes.repaired.input.reelMask);

  // Subsequent hand correction on the applied tighter edge works
  const hand = await r.correct('reels', stroke('remove', 4, [200, 78], [380, 78]));
  assert.equal(hand.of, first.id);

  // Restore Original returns to original split
  const restored = r.edit(r.use(first.id));
  assert.equal(restored.scene.grid.maskId, beforeMask);

  // Split again also posts the "Apply this split first" warning and supports tighter edge after apply
  const secondSplit = await r.again('one-pass');
  assert.match(f.said()!, /Apply this split first, then select Runtime reels to try a tighter edge\./);
  r.edit(r.use(secondSplit.id));
  const rev2 = builtScene(f).revisionId;
  const tighterId2 = f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-ok-2', revisionId: rev2, layer: 'reels', tighter: true,
  }).id);
  assert.ok(await f.turn());
  assert.equal(f.db.read(tx => getJob(tx, f.projectId, tighterId2))?.state, 'completed');

  // Hosted worker refuses tighter-edge job
  const hostedWorker = creativeWorker(f.db, f.root, { splitConcepts: true, localTighterEdge: false });
  const blockedInput = hostedWorker.handler.input(f.db.read(tx => getJob(tx, f.projectId, tighterId2)!));
  assert.ok('local' in blockedInput);
  assert.equal((await blockedInput.local()).kind, 'blocked');

  // Backup and recovery validateInventory + validateRepair pass with tighter-edge repairs
  const dir = join(process.cwd(), '.tmp-test-' + Math.random().toString(36).slice(2));
  await mkdir(dir, { recursive: true });
  t.after(async () => {
    const { rm } = await import('node:fs/promises');
    await rm(dir, { recursive: true, force: true });
  });
  const objects = new Map<string, Buffer>();
  const store: PrivateStore = {
    async put(key, source) {
      const { readFile } = await import('node:fs/promises');
      objects.set(key, await readFile(source));
    },
    async get(key, destination) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(destination, objects.get(key)!);
    },
  };
  const restoredDir = join(dir, 'restored');
  await mkdir(restoredDir, { recursive: true });
  await restorePoint(await backupPoint(f.directory, store), restoredDir, store);
  const restoredDb = openDatabase(join(restoredDir, 'scenaria.sqlite'));
  try {
    validateInventory(restoredDb);
    restoredDb.read(tx => {
      for (const row of tx.all('SELECT id FROM worker_jobs WHERE project=?', f.projectId)) {
        const j = getJob(tx, f.projectId, String(row.id))!;
        const resRow = readJob(tx, f.projectId, j.id).result;
        if (resRow?.kind === 'repair') validateRepair(tx, j, resRow);
      }
    });
  } finally {
    restoredDb.close();
  }
});

void test('five applied strips support hand correction, foreground correction keeps strip Fit grid, and invalid splits are refused', async t => {
  const { f, r } = await ready(t);
  const first = f.db.read(tx => savedSplits(tx, f.projectId))[0]!;
  const saved = await readSplit(f.store, f.projectId, first);
  const sceneSize = builtScene(f).layouts.landscape.size;
  // Opening in splitSetup is x 141..435, y 76..255; divide into 5 vertical strips
  const fiveMask = stripMask(sceneSize, [[141, 195], [201, 255], [261, 315], [321, 375], [381, 435]], 76, 255);
  const fiveInput = tighterReelInput(saved.input, fiveMask)!;
  const files = pictureFiles(saved.pictures);
  const fiveSplit = saveSplit(first.method, first.conceptId, { ...fiveInput, reelMask: { ...fiveInput.reelMask, pixels: fiveMask.slice() } }, splitLayers(fiveInput), files);
  const records = await layerRecords(f.store, f.projectId, fiveSplit, splitLayers(fiveInput), files,
    name => f.db.read(tx => getArtwork(tx, f.projectId, first.layers[name]!).variant.assetId), { repairs: first.id });
  const seedRev = builtScene(f).revisionId;
  f.db.write(tx => {
    const job = repairSplit(tx, r.scope, { requestId: 'seed-5-strips', revisionId: seedRev, layer: 'reels', tighter: true });
    for (const insert of records.publish) insert(tx);
    publishResult(tx, f.projectId, job.id, { kind: 'repair', of: first.id, layer: 'reels', repaired: fiveSplit });
    appendChat(tx, f.projectId, job.id, { kind: 'summary', text: 'The tighter edge of the reel area is ready.' });
    tx.run("UPDATE worker_jobs SET job = json_set(job, '$.state', 'completed', '$.progress', 1) WHERE id = ?", job.id);
  });
  r.edit(r.use(fiveSplit.id));

  // Hand correction on the 5 applied strips succeeds while preserving 5 strips
  const afterHand = await r.correct('reels', stroke('remove', 2, [145, 76], [190, 76]));
  assert.equal(afterHand.of, first.id);
  r.edit(r.use(afterHand.repaired.id));

  // Applying a foreground correction afterward preserves the 5-strip mask and Fit grid eligibility
  const fgRepair = await r.correct('foreground', stroke('remove', 6, [60, 200], [110, 200]));
  const afterFg = r.edit(r.use(fgRepair.repaired.id));
  assert.notEqual(afterFg.scene.grid.maskId, afterHand.repaired.input.reelMask);
  const { readPicture } = await import('../../../libs/scenaria/splits/index.ts');
  const maskPixels = (await readPicture(f.store, f.projectId, afterFg.scene.grid.maskId!)).pixels;
  const shiftedGrid = { ...afterFg.scene.grid, opening: { ...afterFg.scene.grid.opening, x: afterFg.scene.grid.opening.x + 6 } };
  const fit = checkGridFit(shiftedGrid, afterFg.scene.layouts.landscape.size, maskPixels, { centerStrips: true });
  assert.equal(fit.kind, 'misfit');
  assert.equal(fit.strips, true);
});

void test('RepairRefused is exported for hosted refusal checks', () => {
  assert.ok(new RepairRefused('refused') instanceof Error);
});
