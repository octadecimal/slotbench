import assert from 'node:assert/strict';
import test from 'node:test';
import { drawingBudget, drawingWork, opWork, OperationInput, Refinement, ShapeDrawing, SubmitRefinement,
  type ShapeOp } from '../../../libs/scenaria/contracts/index.ts';
import { detachedShare, drawingDenoise, fitStroke, hasRoom, lightTone, minRoomMargin, nudgePart, outlineBounds, redraw, roomMargins,
  shapeRoom, simplifyStroke, strokeCurve, widestStretch } from '../../../libs/scenaria/shapes/index.ts';
import { scene } from '../../../libs/scenaria/testing/index.ts';

const room = { x: 0, y: 64, width: 60, height: 108 };
const stroke: ShapeOp = { tool: 'brush', color: '#3a7f2b', size: 6, points: [{ x: 30, y: 80 }, { x: 50, y: 70 }] };

test('a drawing must stay inside its room', () => {
  const drawing = (...ops: unknown[]) => ShapeDrawing.safeParse({ room, ops }).success;
  assert.equal(drawing(stroke), true);
  assert.equal(drawing({ tool: 'erase', size: 3, points: [{ x: 60, y: 172 }] }), true);
  assert.equal(drawing({ tool: 'stretch', box: { x: 10, y: 150, width: 30, height: 14 }, width: 50 }), true);
  // Points and parts outside the room.
  assert.equal(drawing({ ...stroke, points: [{ x: 61, y: 80 }] }), false);
  assert.equal(drawing({ ...stroke, points: [{ x: 30, y: 63 }] }), false);
  assert.equal(drawing({ tool: 'stretch', box: { x: 10, y: 150, width: 30, height: 30 }, width: 40 }), false);
  // A stretch keeps its center, so this one would pass the room's left edge.
  assert.equal(drawing({ tool: 'stretch', box: { x: 2, y: 150, width: 30, height: 14 }, width: 50 }), false);
  // Stretch only widens.
  assert.equal(drawing({ tool: 'stretch', box: { x: 10, y: 150, width: 30, height: 14 }, width: 20 }), false);
  // Sizes, colors and counts are bounded.
  assert.equal(drawing({ ...stroke, size: 31 }), false);
  assert.equal(drawing({ ...stroke, size: 2 }), false);
  assert.equal(drawing({ ...stroke, color: 'red' }), false);
  assert.equal(drawing({ ...stroke, color: '#3A7F2B' }), false);
  assert.equal(drawing({ ...stroke, points: [] }), false);
  assert.equal(drawing({ ...stroke, points: Array.from({ length: 513 }, () => ({ x: 30, y: 80 })) }), false);
  assert.equal(drawing({ ...stroke, points: [{ x: Number.NaN, y: 80 }] }), false);
  assert.equal(drawing(), false);
  assert.equal(drawing(...Array.from({ length: 65 }, () => stroke)), false);
  const long = { ...stroke, points: Array.from({ length: 512 }, () => ({ x: 30, y: 80 })) };
  assert.equal(drawing(...Array.from({ length: 8 }, () => long)), true);
  assert.equal(drawing(...Array.from({ length: 9 }, () => long)), false);
  assert.equal(drawing({ ...stroke, extra: 1 }), false);
});

test('a drawing has a work budget, checked when it is sent and again before it is drawn', () => {
  const room = { x: 0, y: 0, width: 500, height: 500 };
  // One stroke of the largest brush, crossing the room 511 times.
  const zigzag: ShapeOp = { tool: 'brush', color: '#743e28', size: 30,
    points: Array.from({ length: 512 }, (_, i) => i % 2 ? { x: 500, y: 500 } : { x: 0, y: 0 }) };
  assert.ok(opWork(zigzag) > drawingBudget);
  assert.equal(ShapeDrawing.safeParse({ room, ops: [zigzag] }).success, false);
  const picture = () => ({ ...room, rgba: new Uint8Array(500 * 500 * 4), alpha: new Uint8Array(500 * 500) });
  assert.throws(() => redraw(picture(), [zigzag], room), /Drawing is too large/);
  // Many small strokes add up to the same budget.
  const dense: ShapeOp = { ...zigzag, points: zigzag.points.slice(0, 12) };
  assert.ok(opWork(dense) < drawingBudget);
  assert.equal(ShapeDrawing.safeParse({ room, ops: Array.from({ length: 16 }, () => dense) }).success, false);
  // A generous drawing fits: every stroke an artist can make by hand in the room.
  const loops: ShapeOp = { tool: 'brush', color: '#743e28', size: 30,
    points: Array.from({ length: 200 }, (_, i) => ({ x: 250 + 200 * Math.cos(i / 8), y: 250 + 200 * Math.sin(i / 8) })) };
  const stretched: ShapeOp = { tool: 'stretch', box: { x: 100, y: 400, width: 100, height: 80 }, width: 300 };
  assert.equal(opWork(stretched), 300 * 80);
  const drawing = ShapeDrawing.parse({ room, ops: [loops, loops, stretched] });
  assert.ok(drawingWork(drawing.ops) < drawingBudget / 2);
  const drawn = redraw(picture(), drawing.ops, room);
  assert.equal(drawn.alpha[250 * 500 + 450], 255);
  // Two points make one straight run, costed by the box it crosses.
  const line: ShapeOp = { tool: 'erase', size: 30, points: [{ x: 0, y: 0 }, { x: 500, y: 500 }] };
  assert.equal(opWork(line), 38 ** 2 + 538 ** 2);
});

test('the editor keeps only as much of a stroke as the drawing has room for', () => {
  const room = { x: 0, y: 0, width: 500, height: 500 };
  const fits = (ops: ShapeOp[]) => ShapeDrawing.safeParse({ room, ops }).success;
  const zigzag = { tool: 'brush' as const, color: '#743e28', size: 30,
    points: Array.from({ length: 512 }, (_, i) => i % 2 ? { x: 500, y: 500 } : { x: 0, y: 0 }) };
  assert.equal(fits([zigzag]), false);
  // The stroke stops where the budget does, and what is kept can be sent.
  const kept = fitStroke(room, [], zigzag)!;
  assert.ok(kept.points.length > 20 && kept.points.length < 512);
  assert.deepEqual(kept.points, zigzag.points.slice(0, kept.points.length));
  assert.equal(fits([kept]), true);
  assert.equal(fits([{ ...zigzag, points: zigzag.points.slice(0, kept.points.length + 1) }]), false);
  // A stroke that fits is kept whole, and a full drawing takes no more.
  const more = fitStroke(room, [kept], zigzag);
  assert.ok(!more || more.points.length < 3 && fits([kept, more]));
  const small = { ...stroke, points: [{ x: 30, y: 80 }, { x: 50, y: 70 }] };
  assert.deepEqual(fitStroke(room, [], small), small);
  assert.equal(fitStroke(room, Array.from({ length: 64 }, () => small), small), undefined);
});

test('the part to stretch stays inside the room when the keyboard moves or resizes it', () => {
  const part = { x: 40, y: 150, width: 16, height: 12 };
  assert.deepEqual(nudgePart(part, room, 4, 0, false), { ...part, x: 44 });
  assert.deepEqual(nudgePart(part, room, 4, 0, false), nudgePart({ ...part, x: 44 }, room, 4, 0, false));
  assert.deepEqual(nudgePart(part, room, 0, 4, true), { ...part, height: 16 });
  // Growing stops at the room's edge, and shrinking at the smallest part.
  assert.deepEqual(nudgePart({ ...part, width: 20 }, room, 4, 0, true), { ...part, width: 20 });
  assert.deepEqual(nudgePart({ ...part, height: 22 }, room, 0, 4, true), { ...part, height: 22 });
  assert.deepEqual(nudgePart({ ...part, width: 8, height: 6 }, room, -4, -4, true), { ...part, width: 8, height: 6 });
  // A part too near the edge to hold the smallest size keeps to the room.
  const edge = nudgePart({ x: 56, y: 168, width: 4, height: 4 }, room, -4, -4, true);
  assert.ok(edge.x + edge.width <= 60 && edge.y + edge.height <= 172);
});

test('a shape request carries its drawing, and the painted region is the room', () => {
  const target = { kind: 'refine', revisionId: 'v1', elementId: 'left', variantId: 'left-1' };
  const change = { kind: 'shape', prompt: 'Add a large leaf', drawing: { room, ops: [stroke] } };
  assert.equal(Refinement.safeParse({ ...target, change }).success, true);
  assert.equal(SubmitRefinement.safeParse({ requestId: 'r1', payload: { ...target, change } }).success, true);
  assert.equal(SubmitRefinement.safeParse({ requestId: 'r1', payload: { ...target, change }, sourceId: 's', maskId: 'm' }).success, false);
  assert.equal(Refinement.safeParse({ ...target, change: { ...change, drawing: { room, ops: [] } } }).success, false);
  const operation = { kind: 'regenerate', sourceId: 'painting', dimensions: { width: 320, height: 180 },
    region: room, prompt: 'Add a large leaf', drawing: { room, ops: [stroke] } };
  const input = (value: object) => OperationInput.safeParse({ requestId: 'r1', workflow: { id: 'flux-outline', version: 'v1' },
    operation: value }).success;
  assert.equal(input(operation), true);
  assert.equal(input({ ...operation, region: { ...room, width: 59 } }), false);
  assert.equal(input({ ...operation, region: { ...room, x: 300 }, drawing: { room: { ...room, x: 300 }, ops: [stroke] } }), false);
});

test('the room grows to the picture edge, the reels, a neighbor or its reach', () => {
  const saved = scene();
  // The crop is 40 by 80 at (6, 84). It reaches a quarter of its width sideways, a tenth up and a twentieth down.
  assert.deepEqual(shapeRoom(saved, 'left'), {
    room: { x: 0, y: 76, width: 56, height: 92 }, limits: { left: 'picture', right: 'reach', top: 'reach', bottom: 'reach' },
  });
  assert.deepEqual(shapeRoom(saved, 'right'), {
    room: { x: 264, y: 76, width: 56, height: 92 },
    limits: { left: 'reach', right: 'picture', top: 'reach', bottom: 'reach' },
  });
  // The reel opening stops it sooner.
  const near = scene();
  near.grid.opening = { ...near.grid.opening, x: 50, width: 220 };
  assert.deepEqual(shapeRoom(near, 'left'), {
    room: { x: 0, y: 76, width: 50, height: 92 }, limits: { left: 'picture', right: 'reels', top: 'reach', bottom: 'reach' },
  });
  assert.equal(shapeRoom(saved, 'frame'), undefined);
  assert.equal(shapeRoom(saved, 'missing'), undefined);

  // Moving the prop in the scene doesn't change its room.
  const moved = scene();
  moved.layouts.landscape.placements.left!.position = { x: 160, y: 100 };
  assert.deepEqual(shapeRoom(moved, 'left'), shapeRoom(saved, 'left'));

  // A neighbor stops the room where it was built, even after it changed shape.
  const crowded = scene();
  const right = crowded.variants.find(variant => variant.id === 'right-1')!;
  right.crop.region = { x: 50, y: 84, width: 8, height: 80 };
  right.crop.output = { width: 8, height: 80 };
  crowded.variants.push({ ...right, id: 'right-2', crop: { ...right.crop, region: { x: 40, y: 84, width: 20, height: 80 },
    output: { width: 20, height: 80 } } });
  assert.deepEqual(shapeRoom(crowded, 'left')?.limits.right, 'prop');
  assert.equal(shapeRoom(crowded, 'left')?.room.width, 50);

  // A changed prop keeps the room it was given, and never loses its own crop.
  const grown = scene();
  const left = grown.variants.find(variant => variant.id === 'left-1')!;
  grown.variants.push({ ...left, id: 'left-2', crop: { ...left.crop, region: room, output: { width: 60, height: 108 } } });
  grown.hierarchy.elements.find(node => node.id === 'left' && 'variantId' in node && (node.variantId = 'left-2'));
  assert.deepEqual(shapeRoom(grown, 'left')?.room, room);

  // An obstacle above the widened room stops it growing up.
  const low = scene();
  low.grid.opening = { x: 20, y: 30, width: 200, height: 50 };
  assert.deepEqual(shapeRoom(low, 'left')?.room, { x: 0, y: 80, width: 56, height: 88 });
  assert.equal(shapeRoom(low, 'left')?.limits.top, 'reels');
});

function picture(width: number, height: number, solid: [number, number, number, number], color = [120, 90, 60]) {
  const rgba = new Uint8Array(width * height * 4).fill(200);
  const alpha = new Uint8Array(width * height);
  const [left, top, w, h] = solid;
  for (let y = top; y < top + h; y++) for (let x = left; x < left + w; x++) {
    alpha[y * width + x] = 255;
    rgba.set([...color, 255], 4 * (y * width + x));
  }
  return { width, height, rgba, alpha };
}

test('a prop has room when its outline clears the left, right or top edge', () => {
  const tight = picture(40, 60, [10, 10, 20, 50]);
  assert.deepEqual(roomMargins(tight.alpha, tight), { left: 10, right: 10, top: 10, bottom: 0,
    bounds: { x: 10, y: 10, width: 20, height: 50 } });
  assert.equal(hasRoom(tight.alpha, tight), false);
  const side = picture(40, 60, [minRoomMargin, 10, 20, 50]);
  assert.equal(hasRoom(side.alpha, side), true);
  const top = picture(40, 60, [10, minRoomMargin, 20, 44]);
  assert.equal(hasRoom(top.alpha, top), true);
  // Space below the base isn't room: the prop stands on the ground.
  const bottom = picture(40, 60, [10, 0, 20, 30]);
  assert.equal(hasRoom(bottom.alpha, bottom), false);
  assert.equal(hasRoom(new Uint8Array(40 * 60), { width: 40, height: 60 }), false);
  assert.equal(outlineBounds(new Uint8Array(4), { width: 2, height: 2 }), undefined);
});

test('a stroke keeps the points that leave a straight run and curves through them', () => {
  const wobbly = Array.from({ length: 41 }, (_, i) => ({ x: i, y: 50 + (i % 2 ? 1.2 : -1.2) }));
  assert.deepEqual(simplifyStroke(wobbly), [{ x: 0, y: 48.8 }, { x: 40, y: 48.8 }]);
  const bend = [{ x: 0, y: 0 }, { x: 10, y: 0.4 }, { x: 20, y: 0 }, { x: 20, y: 10 }, { x: 20.4, y: 20 }];
  assert.deepEqual(simplifyStroke(bend), [{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20.4, y: 20 }]);
  assert.deepEqual(simplifyStroke([{ x: 1.23, y: 4.56 }]), [{ x: 1.23, y: 4.56 }]);
  const curve = strokeCurve([{ x: 0, y: 0 }, { x: 20, y: 0 }, { x: 20, y: 20 }]);
  assert.deepEqual(curve[0], { x: 0, y: 0 });
  assert.deepEqual(curve.at(-1), { x: 20, y: 20 });
  assert.ok(curve.some(point => point.x === 20 && point.y === 0));
  for (let i = 1; i < curve.length; i++) {
    assert.ok(Math.hypot(curve[i]!.x - curve[i - 1]!.x, curve[i]!.y - curve[i - 1]!.y) < 4);
  }
});

test('stretching widens a part around its center and lights its top edge', () => {
  // A dark block with one light band, so the light tone is known.
  const prop = picture(60, 40, [20, 10, 20, 30], [100, 80, 60]);
  for (let y = 10; y < 16; y++) for (let x = 20; x < 40; x++) prop.rgba.set([240, 220, 180], 4 * (y * 60 + x));
  assert.deepEqual(lightTone(prop), [240, 220, 180]);
  const op: ShapeOp = { tool: 'stretch', box: { x: 120, y: 230, width: 20, height: 10 }, width: 40 };
  redraw(prop, [op], { x: 100, y: 200 });
  const row = (y: number) => Array.from({ length: 60 }, (_, x) => prop.alpha[y * 60 + x]! >= 128 ? '#' : '.').join('');
  assert.equal(row(29), '.'.repeat(20) + '#'.repeat(20) + '.'.repeat(20));
  assert.equal(row(30), '.'.repeat(10) + '#'.repeat(40) + '.'.repeat(10));
  assert.equal(row(39), '.'.repeat(10) + '#'.repeat(40) + '.'.repeat(10));
  // 22% of 10 rows, but never under 3.
  for (const y of [30, 32]) assert.deepEqual([...prop.rgba.subarray(4 * (y * 60 + 12), 4 * (y * 60 + 12) + 3)], [240, 220, 180]);
  assert.deepEqual([...prop.rgba.subarray(4 * (33 * 60 + 12), 4 * (33 * 60 + 12) + 3)], [100, 80, 60]);
  assert.equal(widestStretch({ x: 100, y: 200, width: 60, height: 40 }, op.box), 60);
  assert.equal(widestStretch({ x: 110, y: 200, width: 40, height: 40 }, op.box), 40);
  assert.equal(widestStretch({ x: 119, y: 200, width: 22, height: 40 }, op.box), 22);
});

test('a brush adds to the prop, an eraser removes, and neither passes the room', () => {
  const prop = picture(60, 40, [20, 10, 20, 30]);
  redraw(prop, [{ tool: 'brush', color: '#208040', size: 8, points: [{ x: 140, y: 215 }, { x: 175, y: 215 }] }],
    { x: 100, y: 200 });
  assert.equal(prop.alpha[15 * 60 + 50], 255);
  assert.deepEqual([...prop.rgba.subarray(4 * (15 * 60 + 50), 4 * (15 * 60 + 50) + 3)], [0x20, 0x80, 0x40]);
  assert.equal(prop.alpha[15 * 60 + 59], 255);
  assert.equal(prop.alpha[25 * 60 + 50], 0);
  assert.equal(detachedShare(prop.alpha, prop), 0);
  redraw(prop, [{ tool: 'erase', size: 10, points: [{ x: 145, y: 205 }, { x: 145, y: 225 }] }], { x: 100, y: 200 });
  assert.equal(prop.alpha[15 * 60 + 45], 0);
  assert.ok(detachedShare(prop.alpha, prop) > 0.05);
  // The same picture comes out every time.
  const again = () => redraw(picture(60, 40, [20, 10, 20, 30]), [stroke], { x: 0, y: 64 });
  assert.deepEqual(again(), again());
  assert.throws(() => redraw({ ...prop, alpha: new Uint8Array(3) }, [], { x: 0, y: 0 }), RangeError);
});

test('a brushed drawing paints at the higher tested denoise', () => {
  const stretch = { tool: 'stretch', box: { x: 10, y: 150, width: 30, height: 14 }, width: 50 } as const;
  assert.equal(drawingDenoise({ room, ops: [stretch] }), 0.74);
  assert.equal(drawingDenoise({ room, ops: [stretch, { tool: 'erase', size: 4, points: [{ x: 5, y: 70 }] }] }), 0.74);
  assert.equal(drawingDenoise({ room, ops: [stretch, stroke] }), 0.8);
});

test('specks are ignored and a separate part is not', () => {
  const prop = picture(100, 100, [10, 10, 60, 60]);
  assert.equal(detachedShare(prop.alpha, prop), 0);
  prop.alpha.fill(255, 95 * 100 + 90, 95 * 100 + 94);
  assert.ok(detachedShare(prop.alpha, prop) < 0.005);
  for (let y = 80; y < 90; y++) prop.alpha.fill(255, y * 100 + 80, y * 100 + 90);
  assert.ok(detachedShare(prop.alpha, prop) > 0.005);
  assert.equal(detachedShare(new Uint8Array(4), { width: 2, height: 2 }), 1);
});
