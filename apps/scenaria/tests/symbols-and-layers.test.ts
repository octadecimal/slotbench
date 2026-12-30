import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { DamagedFile } from '../../../libs/scenaria/artwork/index.ts';
import { BuiltScene } from '../../../libs/scenaria/contracts/index.ts';
import { appMigrations } from '../../../libs/scenaria/migrations/index.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { createProject, insertAccount } from '../../../libs/scenaria/projects/index.ts';
import { ProviderError, selectConceptWorkflow } from '../../../libs/scenaria/provider/index.ts';
import { claimNext, controlJob, enqueue } from '../../../libs/scenaria/queue/index.ts';
import {
  applySymbolFinish, computeMatchedFinish, evaluateSymbolSelection, extractBoardPlaces,
  measureScene, measureSymbolSet, mergeSymbolPicks, separateSheetSymbols,
} from '../../../libs/scenaria/symbols/index.ts';
import { approval } from '../../../libs/scenaria/testing/scenes.ts';
import { basePicture, cutoutIn, defaultPart } from '../studio/live/cutout.ts';
import { pictureProtectionReason } from '../studio/scene/protection.ts';
import { assessLayer, inspectFrame } from '../worker/build-art.ts';
import { layerProvider } from '../worker/layer-provider.ts';

function paintRect(rgba: Uint8Array, width: number, x0: number, y0: number, w: number, h: number, color: [number, number, number, number]) {
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      rgba.set(color, (y * width + x) * 4);
    }
  }
}

void test('separateSheetSymbols orders 6 symbols, preserves interior holes, flags edges, and warns on wrong counts', () => {
  const dims = { width: 120, height: 80 };
  const rgba = new Uint8Array(dims.width * dims.height * 4);
  // Stagger vertical positions within each row (right highest, left lowest) so scanline discovery order != left-to-right order.
  paintRect(rgba, dims.width, 0, 10, 20, 20, [200, 40, 40, 255]); // touches left edge
  paintRect(rgba, dims.width, 40, 6, 20, 20, [40, 200, 40, 255]);
  paintRect(rgba, dims.width, 46, 12, 8, 8, [0, 0, 0, 0]); // interior transparent hole
  paintRect(rgba, dims.width, 84, 2, 20, 20, [40, 40, 200, 255]);
  // Bottom row: right higher than left + tiny 2x2 noise speck that must be filtered out.
  paintRect(rgba, dims.width, 10, 52, 20, 20, [220, 180, 30, 255]);
  paintRect(rgba, dims.width, 45, 48, 20, 20, [180, 30, 220, 255]);
  paintRect(rgba, dims.width, 84, 44, 20, 20, [30, 200, 200, 255]);
  paintRect(rgba, dims.width, 115, 75, 2, 2, [255, 255, 255, 255]);

  const six = separateSheetSymbols(rgba, dims, { minPixels: 16 });
  assert.equal(six.countStatus, 'ok');
  assert.equal(six.warning, undefined);
  assert.equal(six.pieces.length, 6);
  assert.equal(six.pieces[0]!.touchesEdge, true);
  assert.equal(six.pieces[1]!.touchesEdge, false);
  assert.deepEqual(six.pieces.map(p => p.region.x), [0, 40, 84, 10, 45, 84]);
  // Interior hole in piece 1 stays transparent.
  const ring = six.pieces[1]!;
  const centerIdx = (10 * ring.dimensions.width + 10) * 4 + 3;
  assert.equal(ring.rgba[centerIdx], 0);

  // Fewer than 6 and more than 6 emit distinct countStatus and warnings.
  const fewer = separateSheetSymbols(rgba.slice().fill(0, 0, 120 * 40 * 4), dims, { minPixels: 16 });
  assert.equal(fewer.countStatus, 'fewer_than_six');
  assert.match(fewer.warning ?? '', /Found 3 pieces/);
  const extra = rgba.slice();
  paintRect(extra, dims.width, 108, 46, 10, 10, [100, 100, 100, 255]);
  const more = separateSheetSymbols(extra, dims, { minPixels: 16 });
  assert.equal(more.countStatus, 'more_than_six');
  assert.match(more.warning ?? '', /Found 7 pieces/);
});

void test('extractBoardPlaces classifies usable, empty, tile, intra-cell multipart, and cross-cell bridges', () => {
  const dims = { width: 120, height: 80 };
  const grid = { columns: 3, rows: 2 }; // 6 cells of 40x40
  const rgba = new Uint8Array(dims.width * dims.height * 4);
  // Cell 0 (0,0): usable single symbol
  paintRect(rgba, dims.width, 10, 10, 20, 20, [200, 50, 50, 255]);
  // Cell 1 (1,0): tile (>90% coverage)
  paintRect(rgba, dims.width, 41, 1, 38, 38, [50, 200, 50, 255]);
  // Cell 2 (2,0): empty
  // Cell 3 (0,1): intra-cell multipart (two disconnected pieces >= 32 px)
  paintRect(rgba, dims.width, 4, 46, 12, 12, [50, 50, 200, 255]);
  paintRect(rgba, dims.width, 22, 60, 12, 12, [50, 50, 200, 255]);
  // Cells 4 & 5 (1,1 & 2,1): single component crossing the x=80 cell boundary -> both multipart
  paintRect(rgba, dims.width, 66, 52, 28, 16, [220, 160, 40, 255]);

  const mixed = extractBoardPlaces(rgba, dims, grid);
  assert.deepEqual(mixed.places.map(p => p.status), ['usable', 'tile', 'empty', 'multipart', 'multipart', 'multipart']);
  assert.equal(mixed.usableCount, 1);
  assert.equal(mixed.canLift, false);
  assert.match(mixed.reason ?? '', /fewer than 6/);

  // 6 clean cells allow lifting.
  const clean = new Uint8Array(dims.width * dims.height * 4);
  for (let r = 0; r < 2; r++) {
    for (let c = 0; c < 3; c++) paintRect(clean, dims.width, c * 40 + 10, r * 40 + 10, 20, 20, [150, 100, 60, 255]);
  }
  const ok = extractBoardPlaces(clean, dims, grid);
  assert.equal(ok.usableCount, 6);
  assert.equal(ok.canLift, true);
  assert.throws(() => extractBoardPlaces(new Uint8Array(8), dims, grid), RangeError);
});

void test('matched finish excludes reel opening, clamps factors with limitsReached, applies side light, and preserves transparent pixels', () => {
  const dims = { width: 40, height: 20 };
  const sceneRgba = new Uint8Array(dims.width * dims.height * 4);
  // Left half mid-warm (120,100,60), right half dark (40,30,20); large white opening must be excluded (mean outside = 80).
  paintRect(sceneRgba, dims.width, 0, 0, 20, 20, [120, 100, 60, 255]);
  paintRect(sceneRgba, dims.width, 20, 0, 20, 20, [40, 30, 20, 255]);
  paintRect(sceneRgba, dims.width, 8, 2, 24, 16, [255, 255, 255, 255]);
  const measured = measureScene(sceneRgba, dims, { x: 8, y: 2, width: 24, height: 16 });
  assert.equal(measured.side, 'left');
  assert.ok(measured.sideBy >= 70);
  assert.ok(measured.bright < 90, 'reel opening white pixels were excluded');

  // Extreme dim/flat symbol set hits upper clamps and records limitsReached.
  const symDims = { width: 10, height: 4 };
  const symRgba = new Uint8Array(symDims.width * symDims.height * 4);
  paintRect(symRgba, symDims.width, 0, 0, 10, 3, [20, 19, 18, 255]);
  paintRect(symRgba, symDims.width, 0, 3, 10, 1, [77, 88, 99, 0]); // transparent row with sentinel RGB
  const setStats = measureSymbolSet([{ rgba: symRgba, dimensions: symDims }]);
  const plan = computeMatchedFinish(measured, setStats);
  assert.ok(plan.limitsReached.includes('gain.max'));
  assert.ok(plan.limitsReached.includes('saturation.max'));
  assert.equal(plan.factors.gain, 1.15);
  assert.equal(plan.factors.saturation, 1.08);
  assert.ok(plan.factors.sideAmount > 0);

  const finished = applySymbolFinish(symRgba, symDims, plan);
  // Left pixel brighter than right pixel due to left side light.
  assert.ok(finished[0]! > finished[(9) * 4]!);
  // Transparent pixels remain byte-for-byte identical.
  const row3 = 3 * symDims.width * 4;
  assert.deepEqual(finished.subarray(row3, row3 + 4), Uint8Array.of(77, 88, 99, 0));
  // mode: 'none' returns an unmodified copy.
  const none = applySymbolFinish(symRgba, symDims, { mode: 'none' });
  assert.deepEqual(none, symRgba);
  assert.notEqual(none, symRgba);
});

void test('evaluateSymbolSelection accepts complete 6-piece sets, rejects reused pieces and wrong counts, and mergeSymbolPicks preserves existing choices', () => {
  const expected = ['s1', 's2', 's3', 's4', 's5', 's6'];
  const complete = evaluateSymbolSelection(expected, expected.map((symbolId, pieceIndex) => ({ pieceIndex, symbolId, usable: true })));
  assert.equal(complete.canTakeSet, true);
  assert.deepEqual(complete.missing, []);
  assert.deepEqual(complete.duplicates, []);

  // Even when every listed symbol has a usable piece, a non-6 expected list is rejected.
  assert.equal(evaluateSymbolSelection(['s1', 's2'], [
    { pieceIndex: 0, symbolId: 's1', usable: true },
    { pieceIndex: 1, symbolId: 's2', usable: true },
  ]).canTakeSet, false);

  const reused = evaluateSymbolSelection(expected, [
    { pieceIndex: 0, symbolId: 's1', usable: true },
    { pieceIndex: 0, symbolId: 's2', usable: true },
    { pieceIndex: 1, symbolId: 's2', usable: true },
    { pieceIndex: 2, symbolId: 's3', usable: true },
    { pieceIndex: 3, symbolId: 's4', usable: true },
    { pieceIndex: 4, symbolId: 's5', usable: true },
    { pieceIndex: 5, symbolId: 's6', usable: true },
  ]);
  assert.equal(reused.canTakeSet, false);

  const dupAndMissing = evaluateSymbolSelection(expected, [
    { pieceIndex: 0, symbolId: 's1', usable: true },
    { pieceIndex: 1, symbolId: 's1', usable: true },
    { pieceIndex: 2, symbolId: 's2', usable: false },
    { pieceIndex: 99, symbolId: 's3', usable: true },
  ], new Set([0, 1, 2, 3, 4, 5]));
  assert.equal(dupAndMissing.canTakeSet, false);
  assert.deepEqual(dupAndMissing.duplicates, ['s1']);
  assert.deepEqual(dupAndMissing.missing, ['s2', 's3', 's4', 's5', 's6']);

  const merged = mergeSymbolPicks(new Map([['s1', 'kept']]), new Map([['s1', 'new'], ['s2', 'added']]));
  assert.deepEqual([...merged.entries()], [['s1', 'kept'], ['s2', 'added']]);
});

void test('pictureProtectionReason explains overlays, masked splits, portrait, looks, child/cast effects, and joins multiple reasons', () => {
  const raw = readFileSync(fileURLToPath(import.meta.resolve('@slotbench/scene/fixtures/whole-game.json')), 'utf8');
  const base = BuiltScene.parse(JSON.parse(raw));
  const host = base.hierarchy.elements.find(e => e.id === 'host' && e.kind === 'prop');
  const prop = base.hierarchy.elements.find(e => e.kind === 'prop' && e.id !== 'host' && 'variantId' in e);
  assert.ok(host && host.kind === 'prop' && prop && prop.kind === 'prop');

  // Elements without variantId return undefined; editable prop returns undefined.
  assert.equal(pictureProtectionReason(base, 'reels'), undefined);
  const clean = structuredClone(base);
  delete clean.layouts.portrait;
  clean.looks = [];
  clean.hierarchy.elements = clean.hierarchy.elements.filter(e => e.kind !== 'shadow' && e.kind !== 'glow');
  for (const el of clean.hierarchy.elements) {
    if (el.kind === 'prop') el.children = [];
  }
  assert.equal(pictureProtectionReason(clean, prop.id), undefined);
  assert.equal(pictureProtectionReason(clean, host.id), undefined);

  // Overlay/shadow/glow get the effect protection.
  const withOverlay = structuredClone(clean);
  withOverlay.hierarchy.elements.push({ id: 'ov', name: 'Over', kind: 'overlay', assetId: prop.assetId, variantId: prop.variantId });
  assert.match(pictureProtectionReason(withOverlay, 'ov') ?? '', /Overlays, shadows, and glows/);

  // Masked reel scene protects non-props like background.
  const masked = structuredClone(clean);
  masked.grid.maskId = 'mask-1';
  const bg = masked.hierarchy.elements.find(e => e.kind === 'background')!;
  assert.match(pictureProtectionReason(masked, bg.id) ?? '', /masked reel scene/);

  // Each prop-protection reason works independently: portrait, look, child shadow (host), cast shadow.
  const withPortrait = structuredClone(clean);
  withPortrait.layouts.portrait = { ...base.layouts.portrait!, pictures: { [prop.id]: prop.variantId } };
  assert.match(pictureProtectionReason(withPortrait, prop.id) ?? '', /portrait layout/);

  const withLook = structuredClone(clean);
  withLook.looks = [{ id: 'bonus', name: 'Bonus', pictures: { [prop.id]: prop.variantId } }];
  assert.match(pictureProtectionReason(withLook, prop.id) ?? '', /in a look/);

  // Host with only its own child shadow from the fixture (no portrait/look).
  const withChildEffect = structuredClone(base);
  delete withChildEffect.layouts.portrait;
  withChildEffect.looks = [];
  assert.match(pictureProtectionReason(withChildEffect, host.id) ?? '', /shadow or glow/);

  const withCastEffect = structuredClone(clean);
  withCastEffect.hierarchy.elements.push({ id: 'cast-sh', name: 'Cast', kind: 'shadow', tint: '#000000', assetId: prop.assetId, variantId: prop.variantId, castBy: prop.id });
  assert.match(pictureProtectionReason(withCastEffect, prop.id) ?? '', /shadow or glow/);

  // Multiple reasons are combined into one explanation.
  const combined = structuredClone(withCastEffect);
  combined.layouts.portrait = { ...base.layouts.portrait!, pictures: { [prop.id]: prop.variantId } };
  combined.looks = [{ id: 'bonus', name: 'Bonus', pictures: { [prop.id]: prop.variantId } }];
  const combinedReason = pictureProtectionReason(combined, prop.id) ?? '';
  assert.match(combinedReason, /portrait layout/);
  assert.match(combinedReason, /in a look/);
  assert.match(combinedReason, /shadow or glow/);
});

void test('cutoutIn, basePicture, and defaultPart map scaled cutouts, clip to room, overlay source RGB, and compute base band', () => {
  const variant = {
    id: 'v1', assetId: 'prop', sourceId: 'src', pivot: { x: 2, y: 2 },
    crop: { source: { width: 20, height: 20 }, region: { x: 4, y: 4, width: 8, height: 8 }, output: { width: 4, height: 4 } },
  };
  const cut = new Uint8Array(4 * 4 * 4);
  // Distinct 2x2 quadrants so incorrect coordinate scaling or constant sampling fails.
  paintRect(cut, 4, 0, 0, 2, 2, [10, 20, 30, 200]);
  paintRect(cut, 4, 2, 0, 2, 2, [40, 50, 60, 210]);
  paintRect(cut, 4, 0, 2, 2, 2, [70, 80, 90, 220]);
  paintRect(cut, 4, 2, 2, 2, 2, [100, 110, 120, 230]);
  const src = new Uint8Array(20 * 20 * 4);
  paintRect(src, 20, 0, 0, 20, 20, [90, 80, 70, 255]);
  // Room partially intersects region (4..12, 4..12) on (6..12, 6..12), clipping top-left 2px of the cutout.
  const room = { x: 6, y: 6, width: 10, height: 10 };

  // Wrong buffer size returns undefined.
  assert.equal(cutoutIn(variant, room, new Map([['v1', new Uint8Array(4)]])), undefined);

  const placed = cutoutIn(variant, room, new Map([['v1', cut]]));
  assert.ok(placed);
  // Source (6,6) -> room (0,0) maps to cutout (1,1) in top-left quadrant; source (10,10) -> room (4,4) maps to bottom-right quadrant; room (8,8) is outside region.
  const brIdx = 4 * room.width + 4;
  const trIdx = 0 * room.width + 4;
  const blIdx = 4 * room.width + 0;
  const outIdx = 8 * room.width + 8;
  assert.deepEqual(placed.rgba.subarray(0, 4), Uint8Array.of(10, 20, 30, 255));
  assert.equal(placed.alpha[0], 200);
  assert.deepEqual(placed.rgba.subarray(trIdx * 4, trIdx * 4 + 4), Uint8Array.of(40, 50, 60, 255));
  assert.equal(placed.alpha[trIdx], 210);
  assert.deepEqual(placed.rgba.subarray(blIdx * 4, blIdx * 4 + 4), Uint8Array.of(70, 80, 90, 255));
  assert.equal(placed.alpha[blIdx], 220);
  assert.deepEqual(placed.rgba.subarray(brIdx * 4, brIdx * 4 + 4), Uint8Array.of(100, 110, 120, 255));
  assert.equal(placed.alpha[brIdx], 230);
  assert.equal(placed.alpha[outIdx], 0);

  // basePicture replaces RGB with full source while keeping cutout alpha.
  const basePic = basePicture(variant, room, new Map([['v1', cut], ['src', src]]));
  assert.ok(basePic);
  assert.deepEqual(basePic.rgba.subarray(brIdx * 4, brIdx * 4 + 4), Uint8Array.of(90, 80, 70, 255));
  assert.equal(basePic.alpha[brIdx], 230);

  // defaultPart returns bottom band (>= 4px tall) of the visible clipped cutout and undefined for transparent alpha.
  const part = defaultPart(basePic, room);
  assert.deepEqual(part, { x: 6, y: 8, width: 9, height: 4 });
  assert.equal(defaultPart({ ...basePic, alpha: new Uint8Array(room.width * room.height) }, room), undefined);
});

void test('layerProvider enforces active claim before and after resolve, rejects concepts, and maps damaged files', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'scenaria-lp-'));
  const db = openDatabase(join(dir, 'lp.sqlite'));
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.migrate(appMigrations);
  const ownerId = db.write(tx => insertAccount(tx, 'artist', 'hash'));
  const { projectId } = db.write(tx => createProject(tx, ownerId, { name: 'LP', requestId: 'p1' }).project);
  const job = db.write(tx => enqueue(tx, projectId, 'j1', { kind: 'concept', prompt: 'x', dimensions: { width: 16, height: 16 }, references: [] }));

  let resolveCalls = 0;
  let captured = false;
  const capture = () => { captured = true; return Promise.resolve(); };
  const op = { kind: 'extract' as const, sourceId: 's1', dimensions: { width: 16, height: 16 }, region: { x: 0, y: 0, width: 16, height: 16 } };
  const workflow = { id: 'biref-cut', version: 'v4' };
  const conceptWorkflow = selectConceptWorkflow();
  const ac = new AbortController();

  // 1. Rejects valid concept operation permanently ('failed') before reaching the image host ('unavailable').
  const p0 = layerProvider(db, 'http://127.0.0.1:1', () => { resolveCalls++; return Promise.reject(new Error('nope')); }, false, false, capture);
  await assert.rejects(p0.run({ requestId: 'none', workflow: conceptWorkflow, operation: { kind: 'concept', prompt: 'harbor', dimensions: { width: 1024, height: 576 }, references: [] } }, ac.signal),
    (e: unknown) => e instanceof ProviderError && e.kind === 'failed');
  assert.equal(resolveCalls, 0);
  assert.equal(captured, false);

  // 2. Inactive claim is refused before calling resolve or capture.
  await assert.rejects(p0.run({ requestId: 'stale-claim', workflow, operation: op }, ac.signal),
    (e: unknown) => e instanceof ProviderError && e.kind === 'failed');
  assert.equal(resolveCalls, 0);
  assert.equal(captured, false);

  // 3. Active claim cancelled mid-resolve fails before contacting the image host; DamagedFile maps to ProviderError('failed').
  const claim = db.write(tx => claimNext(tx, Date.now())!);
  const pCancel = layerProvider(db, 'http://127.0.0.1:1', () => {
    resolveCalls++;
    db.write(tx => controlJob(tx, projectId, job.id, { kind: 'cancel' }));
    return Promise.resolve({ source: new Uint8Array(16 * 16 * 4).fill(255) });
  }, false, false, capture);
  await assert.rejects(pCancel.run({ requestId: claim.claim, workflow, operation: op }, ac.signal),
    (e: unknown) => e instanceof ProviderError && e.kind === 'failed');
  assert.equal(resolveCalls, 1);
  assert.equal(captured, false);

  const job2 = db.write(tx => enqueue(tx, projectId, 'j2', { kind: 'concept', prompt: 'y', dimensions: { width: 16, height: 16 }, references: [] }));
  const claim2 = db.write(tx => claimNext(tx, Date.now())!);
  assert.equal(claim2.id, job2.id);
  const pDamaged = layerProvider(db, 'http://127.0.0.1:1', () => Promise.reject(new DamagedFile('corrupt')));
  await assert.rejects(pDamaged.run({ requestId: claim2.claim, workflow, operation: op }, ac.signal),
    (e: unknown) => e instanceof ProviderError && e.kind === 'failed');
});

void test('assessLayer and inspectFrame reject bad alpha/overlap and report tight clearance or restored rails', () => {
  const bgSubject = approval.elements.find(e => e.kind === 'background')!;
  const propSubject = approval.elements.find(e => e.kind === 'prop' && e.id === 'left')!;
  assert.ok('region' in bgSubject && 'region' in propSubject);
  const baseResult = {
    requestId: 'r1', workflow: { id: 'flux-plate', version: 'v1' }, provider: 'test', model: 'test',
    dimensions: approval.source, rgba: new Uint8Array(approval.source.width * approval.source.height * 4).fill(255),
    layer: { operation: { kind: 'inpaint' as const, sourceId: 'c1', dimensions: approval.source, regions: [], prompt: 'bg' }, original: new Uint8Array([1]), processing: 'plate-v4' },
  };
  assert.ok(assessLayer(approval, bgSubject, baseResult));
  // Transparent pixel in background is rejected.
  const holeBg = { ...baseResult, rgba: baseResult.rgba.slice() };
  holeBg.rgba[3] = 0;
  assert.equal(assessLayer(approval, bgSubject, holeBg), undefined);

  // Prop whose opaque pixels overlap the reel opening is rejected; clear prop with tight clearance emits issue.
  const region = { x: 40, y: 40, width: 30, height: 30 }; // overlaps approval.grid.opening ([60,260) x [30,150))
  const rgba = new Uint8Array(30 * 30 * 4);
  const alpha = new Uint8Array(30 * 30);
  rgba.set([100, 100, 100, 255], (10 * 30 + 20) * 4); // x=60, y=50 inside opening!
  alpha[10 * 30 + 20] = 255;
  const propRes = {
    requestId: 'r2', workflow: { id: 'biref-cut', version: 'v4' }, provider: 'test', model: 'test',
    dimensions: { width: 30, height: 30 }, rgba,
    layer: {
      operation: { kind: 'extract' as const, sourceId: 'c1', dimensions: approval.source, region },
      original: new Uint8Array([1]), processing: 'cutout-v4', lighting: 'retained', lightingClearance: 'tight' as const,
      variant: { crop: { source: approval.source, region, output: { width: 30, height: 30 } }, unmasked: rgba, alpha, effects: { shadow: rgba, glow: rgba } },
    },
  };
  assert.equal(assessLayer(approval, { ...propSubject, region }, propRes), undefined);

  // Move opaque pixel outside opening (x=42, y=42) -> accepted with tight clearance warning.
  const okRgba = new Uint8Array(30 * 30 * 4), okAlpha = new Uint8Array(30 * 30);
  okRgba.set([100, 100, 100, 255], (2 * 30 + 2) * 4);
  okAlpha[2 * 30 + 2] = 255;
  const okProp = assessLayer(approval, { ...propSubject, region }, {
    ...propRes, rgba: okRgba, layer: { ...propRes.layer, variant: { ...propRes.layer.variant, unmasked: okRgba, alpha: okAlpha } },
  });
  assert.ok(okProp && okProp.issues.some(i => /clip the glow or shadow/i.test(i.text)));

  // inspectFrame warns when rails were automatically restored.
  const fRegion = { x: 40, y: 12, width: 240, height: 156 };
  const fRgba = new Uint8Array(fRegion.width * fRegion.height * 4).fill(255);
  const op = approval.grid.opening;
  paintRect(fRgba, fRegion.width, op.x - fRegion.x, op.y - fRegion.y, op.width, op.height, [0, 0, 0, 0]);
  const advice = inspectFrame({
    crop: { source: approval.source, region: fRegion, output: { width: fRegion.width, height: fRegion.height } },
    grid: approval.grid,
    frame: {
      dimensions: { width: fRegion.width, height: fRegion.height }, rgba: fRgba,
      workflow: { id: 'biref-cut', version: 'v6' },
      layer: { operation: { kind: 'extract', sourceId: 'c1', dimensions: approval.source, region: fRegion }, original: new Uint8Array([1]), processing: 'cutout-v6', settings: { restoredRailPixels: 12 } },
    },
  });
  assert.ok(advice && advice.warnings.some(w => /restored automatically/i.test(w.text)));
});
