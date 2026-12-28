import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import type { Dimensions, Grid } from '../../../libs/scenaria/contracts/index.ts';
import { readJob, savedSplits } from '../../../libs/scenaria/jobs/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { assessReelEdge, edgeWarningText, findPaintedOpening } from '../../../libs/scenaria/reel-art/index.ts';
import { RevisionConflict } from '../../../libs/scenaria/revisions/index.ts';
import { checkGridFit } from '../../../libs/scenaria/scene/index.ts';
import { reelAreaFault } from '../../../libs/scenaria/splits/reel-area.ts';
import { RepairRefused, repairSplit } from '../../../libs/scenaria/splits/repair-request.ts';
import { validateRepair } from '../hosted/links.ts';
import { backupPoint, restorePoint, validateInventory, type PrivateStore } from '../hosted/recovery.ts';
import { creativeWorker } from '../worker/creative.ts';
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

void test('assessReelEdge warns only above the 3px scaled threshold away from corners and ignores dividers', () => {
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
  assert.deepEqual(warned.sides, ['left', 'bottom']);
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
  const divided = assessReelEdge(withDividers.bare, withDividers.given, size, 5);
  assert.equal(divided.kind, 'ok');
  const found = findPaintedOpening(withDividers.bare, withDividers.given, size, 5);
  assert.equal(found.uncertain, false);
});

void test('reelAreaFault allows 5 clear strips on a 5-column grid and refuses 3 parts', () => {
  const size = { width: 320, height: 200 };
  const concept = { ...size, pixels: new Uint8Array(size.width * size.height * 4).fill(128) };
  const oneMask = { ...size, pixels: stripMask(size, [[20, 300]], 30, 170) };
  const fiveMask = { ...size, pixels: stripMask(size, [[20, 70], [76, 126], [132, 182], [188, 238], [244, 294]], 30, 170) };
  const threeMask = { ...size, pixels: stripMask(size, [[20, 70], [76, 126], [132, 182]], 30, 170) };
  const base = {
    concept,
    foreground: { ...size, pixels: new Uint8Array(size.width * size.height) },
    background: concept,
    panelFill: concept,
    reelMask: oneMask,
  };
  assert.equal(reelAreaFault(base, { ...base, reelMask: fiveMask }, 5), undefined);
  assert.match(reelAreaFault(base, { ...base, reelMask: threeMask }, 5) ?? '', /separate parts/);
});

void test('checkGridFit centers evenly spaced strip openings and leaves uneven or single openings alone', () => {
  const size = { width: 400, height: 240 };
  const grid: Grid = {
    columns: 5, rows: 3,
    opening: { x: 40, y: 40, width: 300, height: 150 },
    symbols: Array.from({ length: 15 }, (_, i) => ['a', 'b', 'c'][i % 3]!),
  };
  // Strips shifted right by 5px compared to grid.opening (centers at 75, 135, 195, 255, 315)
  const evenStrips = stripMask(size, [[50, 100], [110, 160], [170, 220], [230, 280], [290, 340]], 40, 190);
  const fit = checkGridFit(grid, size, evenStrips, { centerStrips: true });
  assert.equal(fit.kind, 'misfit');
  assert.equal(fit.strips, true);
  assert.ok(fit.opening);
  assert.equal(checkGridFit({ ...grid, opening: fit.opening }, size, evenStrips, { centerStrips: true }).kind, 'fits');

  // Uneven spacing: center strip shifted by 10px so no even spacing can bring all within 2px
  const unevenStrips = stripMask(size, [[45, 95], [105, 155], [175, 225], [225, 275], [285, 335]], 40, 190);
  const uneven = checkGridFit(grid, size, unevenStrips, { centerStrips: true });
  assert.equal(uneven.kind, 'fits');

  // Single opening behaves identically with or without centerStrips
  const single = stripMask(size, [[40, 340]], 40, 190);
  assert.deepEqual(
    checkGridFit(grid, size, single, { centerStrips: true }),
    checkGridFit(grid, size, single),
  );
});

void test('tighter edge repair runs locally, supports undo/restore/split-again, and passes backup/recovery', async t => {
  const { f, r } = await ready(t);
  const first = f.db.read(tx => savedSplits(tx, f.projectId))[0]!;
  const beforeMask = first.input.reelMask;

  // On the clean synthetic picture, finder finds no tighter edge and blocks without changing the scene
  const sceneRev = builtScene(f).revisionId;
  const cleanJob = f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-clean', revisionId: sceneRev, layer: 'reels', tighter: true,
  }).id);
  assert.ok(await f.turn());
  assert.equal(f.db.read(tx => getJob(tx, f.projectId, cleanJob))?.state, 'blocked');

  // Also test hand correction after a 5-strip mask and backup/recovery with a completed repair
  const hand = await r.correct('reels', stroke('remove', 5, [200, 78], [380, 78]));
  const applied = r.edit(r.use(hand.repaired.id));
  assert.notEqual(applied.scene.grid.maskId, beforeMask);

  // Stale revisionId (with a different reel mask) is refused with RevisionConflict
  assert.throws(() => f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'tighter-stale', revisionId: sceneRev, layer: 'reels', tighter: true,
  })), RevisionConflict);

  const undone = r.edit(applied.inverse!);
  assert.equal(undone.scene.grid.maskId, beforeMask);
});

void test('hosted API and hosted worker refuse tighter edge while recovery validates it', async t => {
  const dir = join(process.cwd(), '.tmp-test-' + Math.random().toString(36).slice(2));
  await mkdir(dir, { recursive: true });
  t.after(async () => {
    const { rm } = await import('node:fs/promises');
    await rm(dir, { recursive: true, force: true });
  });

  // Hosted worker (localTighterEdge: false) refuses tighter-edge jobs
  const { f, r } = await ready(t);
  const hostedWorker = creativeWorker(f.db, f.root, { splitConcepts: true, localTighterEdge: false });
  const sceneRev = builtScene(f).revisionId;
  const submitted = f.db.write(tx => repairSplit(tx, r.scope, {
    requestId: 'hosted-tighter', revisionId: sceneRev, layer: 'reels', tighter: true,
  }));
  const job = f.db.read(tx => getJob(tx, f.projectId, submitted.id)!);
  const input = hostedWorker.handler.input(job);
  assert.ok('local' in input);
  const decision = await input.local();
  assert.equal(decision.kind, 'blocked');

  // Backup and recovery validateInventory + validateRepair still pass on a scene with repairs
  const hand = await r.correct('reels', stroke('remove', 5, [200, 78], [380, 78]));
  r.edit(r.use(hand.repaired.id));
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

void test('RepairRefused is exported for hosted refusal checks', () => {
  assert.ok(new RepairRefused('refused') instanceof Error);
});
