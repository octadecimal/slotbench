import assert from 'node:assert/strict';
import test from 'node:test';
import type { Marks, Method, PropFault, ScoredProp } from './prop-scoring.ts';
import { edgeRun, largestSquare, paleHalo, passes, propLimits, qualify, scoreProp } from './prop-scoring.ts';

const size = { width: 120, height: 100 };
type Box = { left: number; top: number; right: number; bottom: number };
// The prop stands on row 90, clear of every edge of its crop.
const body: Box = { left: 30, top: 20, right: 90, bottom: 90 };

function fill(pixels: Uint8Array, { left, top, right, bottom }: Box, value: number) {
  for (let y = top; y < bottom; y++) pixels.fill(value, y * size.width + left, y * size.width + right);
  return pixels;
}
const mask = (...boxes: Box[]) => boxes.reduce<Uint8Array>((pixels, box) => fill(pixels, box, 255), new Uint8Array(size.width * size.height));
const clean = (): Marks => ({ leftover: mask(), otherObject: false, lacks: [], gains: [] });

function prop(change: Partial<ScoredProp> = {}): ScoredProp {
  return { method: 'kontext', size, alpha: mask(body), marks: [clean(), clean()], contact: 90, ground: 90, cutOff: false, ...change };
}
const rows = (faults: PropFault[]) => faults.map(({ row, fails }) => fails ? row : row + ' (reported)');

test('a clean prop on its ground line has no faults', () => {
  assert.deepEqual(scoreProp(prop()), []);
  assert.deepEqual(scoreProp(prop({ method: 'today' })), []);
});

test('the limits are the plan\'s', () => {
  assert.deepEqual({ ...propLimits }, { visible: 128, square: 8, edgeRun: 8, contact: 0.05, halo: 40, core: 3, reach: 4 });
  assert.ok(Object.isFrozen(propLimits));
});

test('a rejected prop skips the other rows', () => {
  const marks = [{ ...clean(), leftover: mask(body), otherObject: true }, clean()];
  assert.deepEqual(scoreProp(prop({ rejected: 'Generated prop has no usable single silhouette', alpha: mask({ ...body, top: 0 }), marks })),
    [{ row: 'rejected', fails: true, measure: 1 }]);
});

test('the largest square is measured across rows and columns', () => {
  assert.equal(largestSquare(mask(), size), 0);
  assert.equal(largestSquare(mask({ left: 5, top: 5, right: 25, bottom: 12 }), size), 7);
  assert.equal(largestSquare(mask({ left: 5, top: 5, right: 12, bottom: 40 }), size), 7);
  // An L of two 7 px arms holds no 8 px square, and one more row at the corner does.
  const arms = [{ left: 5, top: 5, right: 30, bottom: 12 }, { left: 5, top: 5, right: 12, bottom: 30 }];
  assert.equal(largestSquare(mask(...arms), size), 7);
  assert.equal(largestSquare(mask(...arms, { left: 5, top: 5, right: 13, bottom: 13 }), size), 8);
  assert.equal(largestSquare(mask({ left: 112, top: 92, right: 120, bottom: 100 }), size), 8);
  assert.throws(() => largestSquare(new Uint8Array(4), size), RangeError);
});

test('leftover fails when an 8 by 8 square fits inside it', () => {
  const patch = (side: number): Box => ({ left: 40, top: 60, right: 40 + side, bottom: 60 + side });
  const marked = (...boxes: Box[]) => [{ ...clean(), leftover: mask(...boxes) }, { ...clean(), leftover: mask(...boxes) }];
  assert.deepEqual(scoreProp(prop({ marks: marked(patch(8)) })), [{ row: 'leftover', fails: true, measure: 8, markers: [0, 1] }]);
  assert.deepEqual(scoreProp(prop({ marks: marked(patch(7)) })), []);
  // A long strip 7 px deep is under the limit however long it is.
  assert.deepEqual(scoreProp(prop({ marks: marked({ left: 30, top: 83, right: 90, bottom: 90 }) })), []);
  assert.deepEqual(rows(scoreProp(prop({ method: 'today', marks: marked(patch(8)) }))), ['leftover']);
});

test('only pixels at least half opaque count as leftover', () => {
  const beside: Box = { left: 90, top: 60, right: 104, bottom: 74 };
  const marks = [{ ...clean(), leftover: mask(beside) }, { ...clean(), leftover: mask(beside) }];
  // Marked but clear, then faint, then half opaque.
  assert.deepEqual(scoreProp(prop({ marks })), []);
  assert.deepEqual(scoreProp(prop({ marks, alpha: fill(mask(body), beside, 127) })), []);
  assert.deepEqual(rows(scoreProp(prop({ marks, alpha: fill(mask(body), beside, 128) }))), ['leftover']);
  // A mark that reaches past the leftover counts only where the cutout is opaque.
  const loose = [{ ...clean(), leftover: mask({ left: 84, top: 60, right: 110, bottom: 80 }) }, clean()];
  assert.deepEqual(scoreProp(prop({ marks: loose })), []);
});

test('a fault that only one marker sees still fails', () => {
  const patch = mask({ left: 40, top: 60, right: 52, bottom: 72 });
  assert.deepEqual(scoreProp(prop({ marks: [clean(), { ...clean(), leftover: patch }] })),
    [{ row: 'leftover', fails: true, measure: 12, markers: [1] }]);
  assert.deepEqual(scoreProp(prop({ marks: [{ ...clean(), lacks: ['handle'] }, clean()] })),
    [{ row: 'design', fails: true, measure: 1, markers: [0] }]);
});

test('touching an edge of the crop for more than 8 px in a row fails', () => {
  const touching = (box: Box) => scoreProp(prop({ alpha: mask(body, box) }));
  assert.deepEqual(touching({ left: 40, top: 0, right: 49, bottom: 20 }), [{ row: 'edge', fails: true, measure: 9 }]);
  assert.deepEqual(touching({ left: 40, top: 0, right: 48, bottom: 20 }), []);
  assert.deepEqual(rows(touching({ left: 0, top: 40, right: 30, bottom: 49 })), ['edge']);
  assert.deepEqual(rows(touching({ left: 90, top: 40, right: 120, bottom: 49 })), ['edge']);
  assert.deepEqual(rows(scoreProp(prop({ method: 'today', alpha: mask({ ...body, bottom: 100 }), contact: 90 }))), ['edge']);
  // Two short contacts are not one long one, and a faint pixel breaks a run.
  assert.equal(edgeRun(mask({ left: 10, top: 0, right: 18, bottom: 3 }, { left: 19, top: 0, right: 27, bottom: 3 }), size), 8);
  assert.equal(edgeRun(fill(mask({ left: 10, top: 0, right: 27, bottom: 3 }), { left: 18, top: 0, right: 19, bottom: 1 }, 127), size), 8);
  // A corner counts along each edge separately.
  assert.equal(edgeRun(mask({ left: 0, top: 0, right: 6, bottom: 6 }), size), 6);
});

test('a contact point over 5% of the crop\'s height off the ground line fails Kontext', () => {
  // 5% of 100 rows is 5.
  assert.deepEqual(scoreProp(prop({ contact: 85 })), []);
  assert.deepEqual(scoreProp(prop({ contact: 95 })), []);
  assert.deepEqual(scoreProp(prop({ contact: 84 })), [{ row: 'contact', fails: true, measure: 0.06 }]);
  assert.deepEqual(rows(scoreProp(prop({ contact: 96 }))), ['contact']);
  // A prop the crop cuts off may come back smaller.
  assert.deepEqual(scoreProp(prop({ contact: 60, cutOff: true })), []);
});

test('today\'s method is not failed by the rows that need the concept', () => {
  const marks = [{ ...clean(), otherObject: true }, { ...clean(), gains: ['a second flame'] }];
  const faults = scoreProp(prop({ method: 'today', contact: 70, marks }));
  assert.deepEqual(rows(faults), ['design (reported)', 'contact (reported)']);
  assert.ok(passes(faults));
  const same = scoreProp(prop({ contact: 70, marks }));
  assert.deepEqual(rows(same), ['design', 'contact']);
  assert.ok(!passes(same));
});

test('a prop whose masks differ in size is refused', () => {
  assert.throws(() => scoreProp(prop({ alpha: new Uint8Array(10) })), RangeError);
  assert.throws(() => scoreProp(prop({ marks: [clean(), { ...clean(), leftover: new Uint8Array(10) }] })), RangeError);
});

/** A dark prop on a dark scene, with an optional rim of another level along its outline. */
function scene(rim?: number, depth = 2, inner = 60, outer = 30) {
  const alpha = mask(body), rgba = new Uint8Array(alpha.length * 4);
  for (let i = 0; i < alpha.length; i++) {
    const x = i % size.width, y = Math.floor(i / size.width);
    const edge = Math.min(x - body.left, body.right - 1 - x, y - body.top, body.bottom - 1 - y);
    rgba.fill(alpha[i] ? rim !== undefined && edge < depth ? rim : inner : outer, i * 4, i * 4 + 3);
    rgba[i * 4 + 3] = 255;
  }
  return paleHalo(rgba, alpha, size);
}

test('the pale halo is the share of the outline lighter than both sides', () => {
  // The outline of a 60 by 70 box is 256 pixels.
  assert.deepEqual(scene(), { share: 0, measured: 256 });
  assert.deepEqual(scene(100), { share: 1, measured: 256 });
  // 39 levels over the prop is under the limit. So is a rim lighter than the scene alone.
  assert.equal(scene(99).share, 0);
  assert.equal(scene(100, 2, 61).share, 0);
  assert.equal(scene(100, 2, 60, 61).share, 0);
  // A light prop on a dark scene has no halo, however bright its edge.
  assert.equal(scene(220, 2, 200).share, 0);
  // A rim so deep that it is the prop's own color is no halo.
  assert.equal(scene(100, 12).share, 0);
});

test('the pale halo skips outline with nothing to compare on one side', () => {
  // A stem 4 px wide has no pixel 3 px inside its outline.
  const stem = mask({ left: 58, top: 10, right: 62, bottom: 90 }), rgba = new Uint8Array(stem.length * 4).fill(255);
  assert.deepEqual(paleHalo(rgba, stem, size), { share: 0, measured: 0 });
  assert.throws(() => paleHalo(new Uint8Array(8), stem, size), RangeError);
});

function results(fail: (method: Method, concept: number, index: number) => PropFault[] | undefined) {
  return (['today', 'kontext'] as const).flatMap(method => [0, 1, 2, 3].flatMap(concept => [0, 1, 2, 3].map(index =>
    ({ concept: 'concept-' + concept, method, faults: fail(method, concept, index) ?? [] }))));
}
const fault = (row: PropFault['row'], fails = true): PropFault[] => [{ row, fails, measure: 1 }];

test('Kontext qualifies with 12 of 16 passes and at least two in each concept', () => {
  assert.deepEqual(qualify(results(() => undefined)), {
    passed: 16, complete: true, qualifies: true, sharedFailures: { today: 0, kontext: 0 },
    perConcept: { 'concept-0': 4, 'concept-1': 4, 'concept-2': 4, 'concept-3': 4 },
  });
  // Four failures by eye, one in each concept: 12 pass.
  const twelve = qualify(results((method, _, index) => method === 'kontext' && index === 0 ? fault('design') : undefined));
  assert.deepEqual([twelve.passed, twelve.qualifies], [12, true]);
  const eleven = qualify(results((method, concept, index) =>
    method === 'kontext' && (index === 0 || (concept === 0 && index === 1)) ? fault('contact') : undefined));
  assert.deepEqual([eleven.passed, eleven.qualifies], [11, false]);
  // Three styles can't hide a fourth that fails: 13 pass, but one concept has a single pass.
  const hidden = qualify(results((method, concept, index) => method === 'kontext' && concept === 2 && index > 0 ? fault('design') : undefined));
  assert.deepEqual([hidden.passed, hidden.perConcept['concept-2'], hidden.qualifies], [13, 1, false]);
});

test('Kontext may fail the shared rows at most twice more than today', () => {
  const shared = (kontext: number, today: number) => qualify(results((method, concept, index) =>
    concept * 4 + index < (method === 'kontext' ? kontext : today) ? fault(method === 'kontext' ? 'leftover' : 'edge') : undefined));
  assert.deepEqual(shared(2, 0).sharedFailures, { today: 0, kontext: 2 });
  assert.equal(shared(2, 0).qualifies, true);
  // Three more than today fails, although 13 of 16 pass and no concept has under two.
  const three = qualify(results((method, concept, index) =>
    method === 'kontext' && index === 0 && concept < 3 ? fault('rejected') : undefined));
  assert.deepEqual([three.passed, three.sharedFailures.kontext, three.qualifies], [13, 3, false]);
  const matched = qualify(results((method, concept, index) =>
    index === 0 && concept < (method === 'kontext' ? 3 : 1) ? fault('rejected') : undefined));
  assert.deepEqual([matched.sharedFailures, matched.qualifies], [{ today: 1, kontext: 3 }, true]);
  // Rows that are only reported for today's method are not shared failures.
  assert.equal(qualify(results(method => method === 'today' ? fault('design', false) : undefined)).sharedFailures.today, 0);
});

test('an incomplete set of results cannot qualify', () => {
  const all = results(() => undefined);
  assert.equal(qualify(all.slice(1)).qualifies, false);
  assert.equal(qualify(all.filter(result => result.concept !== 'concept-3')).qualifies, false);
  assert.equal(qualify(all.map(result => result.concept === 'concept-3' ? { ...result, concept: 'concept-2' } : result)).qualifies, false);
  // Sixteen of each method and eight in each concept, but split six and two between the methods.
  const swap = (concept: string, method: Method, to: string) => {
    let moved = 0;
    return (result: (typeof all)[number]) => result.concept === concept && result.method === method && moved++ < 2 ? { ...result, concept: to } : result;
  };
  const uneven = all.map(swap('concept-0', 'kontext', 'concept-1')).map(swap('concept-1', 'today', 'concept-0'));
  assert.equal(uneven.filter(result => result.method === 'kontext').length, 16);
  assert.equal(uneven.filter(result => result.concept === 'concept-0').length, 8);
  assert.equal(qualify(uneven).complete, false);
  assert.equal(qualify(uneven).qualifies, false);
});
