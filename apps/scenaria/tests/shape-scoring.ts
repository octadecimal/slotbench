import type { Dimensions, Point } from '../../../libs/scenaria/contracts/index.ts';

/** Limits from generation-fidelity slice 3, fixed before the first render. */
export const shapeLimits = {
  pedestalGain: 1.4, leafLength: .5, leafArea: .08, handleSpan: 1.3, contact: 2,
  // Specks up to 0.5% of the prop don't count as a second object.
  detached: .005,
  // A see-through hole is at least 0.3% of the prop, so a matte pinhole can't pass.
  hole: .003,
};

type Span = { left: number; right: number };
type Bounds = Span & { top: number; bottom: number };
type Coverage = Dimensions & { alpha: Uint8Array };

function width({ left, right }: Span) {
  if (!(right > left)) throw new RangeError('Expected a marked width');
  return right - left;
}

type PedestalMarks = { statue: Span; pedestal: Span };

/** `steps` and `smeared` are judged by eye on the finished painting. */
export function scorePedestal(original: PedestalMarks, marked: PedestalMarks & { steps: number; smeared: boolean }) {
  const ratio = (marks: PedestalMarks) => width(marks.pedestal) / width(marks.statue);
  const gain = ratio(marked) / ratio(original);
  return { originalRatio: ratio(original), ratio: ratio(marked), gain, steps: marked.steps, smeared: marked.smeared,
    pass: gain >= shapeLimits.pedestalGain && marked.steps === 2 && !marked.smeared };
}

function area(outline: readonly Point[]) {
  if (outline.length < 3) throw new RangeError('Expected an outline');
  return Math.abs(outline.reduce((sum, { x, y }, i) => {
    const next = outline[(i + 1) % outline.length]!;
    return sum + x * next.y - next.x * y;
  }, 0)) / 2;
}

/** Marks without a leaf fail, as the missing request they are. */
export function scoreLeaf(marks: { fruit: readonly Point[]; stem: Span;
  leaf?: { outline: readonly Point[]; base: Point; tip: Point } | undefined }) {
  const { fruit, stem, leaf } = marks;
  const xs = fruit.map(point => point.x);
  const across = width({ left: Math.min(...xs), right: Math.max(...xs) }), fruitArea = area(fruit);
  if (!fruitArea) throw new RangeError('Expected a fruit with an area');
  if (!leaf) return { right: false, length: 0, area: 0, pass: false };
  const length = Math.hypot(leaf.tip.x - leaf.base.x, leaf.tip.y - leaf.base.y) / across;
  const share = area(leaf.outline) / fruitArea;
  const right = leaf.tip.x > stem.right;
  return { right, length, area: share,
    pass: right && length >= shapeLimits.leafLength && share >= shapeLimits.leafArea };
}

// Flood one region at a time. Covered pixels join diagonally and clear pixels
// don't, so a closed handle always separates its hole from the outside.
export function regions({ alpha, width: columns, height }: Coverage, covered: boolean) {
  if (alpha.length !== columns * height) throw new RangeError('Mask dimensions differ from coverage');
  const open = alpha.map(value => Number(value >= 128 === covered));
  const found: (Bounds & { area: number; edge: boolean })[] = [];
  for (let start = 0; start < open.length; start++) {
    if (!open[start]) continue;
    const queue = [start];
    open[start] = 0;
    const region = { left: columns, right: 0, top: height, bottom: 0, area: 0, edge: false };
    for (const i of queue) {
      const x = i % columns, y = Math.floor(i / columns);
      region.left = Math.min(region.left, x);
      region.right = Math.max(region.right, x + 1);
      region.top = Math.min(region.top, y);
      region.bottom = Math.max(region.bottom, y + 1);
      region.edge ||= !x || !y || x === columns - 1 || y === height - 1;
      for (let row = Math.max(0, y - 1); row <= Math.min(height - 1, y + 1); row++) {
        for (let col = Math.max(0, x - 1); col <= Math.min(columns - 1, x + 1); col++) {
          const next = row * columns + col;
          if (!open[next] || (!covered && row !== y && col !== x)) continue;
          open[next] = 0;
          queue.push(next);
        }
      }
    }
    region.area = queue.length;
    found.push(region);
  }
  return found;
}

/** `holes` are marked by eye. The cutout must also be transparent there. */
export function scoreHandles(marks: { body: Span; total: Span; holes: { left?: Bounds | undefined; right?: Bounds | undefined } },
  coverage: Coverage) {
  const span = width(marks.total) / width(marks.body);
  const prop = regions(coverage, true).reduce((sum, region) => sum + region.area, 0);
  const clear = regions(coverage, false).filter(region => !region.edge && region.area >= prop * shapeLimits.hole);
  const holes = (mark?: Bounds) => clear.filter(region => {
    if (!mark) return false;
    const x = (region.left + region.right) / 2, y = (region.top + region.bottom) / 2;
    return x >= mark.left && x <= mark.right && y >= mark.top && y <= mark.bottom;
  });
  const left = holes(marks.holes.left), right = holes(marks.holes.right);
  // One hole can't serve both handles.
  const separate = left.some(hole => right.some(other => other !== hole));
  return { span, left: !!left.length, right: !!right.length, pass: separate && span >= shapeLimits.handleSpan };
}

export function scoreObject(coverage: Coverage) {
  const parts = regions(coverage, true);
  const total = parts.reduce((sum, part) => sum + part.area, 0);
  const largest = Math.max(0, ...parts.map(part => part.area));
  const detached = total ? 1 - largest / total : 1;
  const clearOfEdge = !!total && !parts.some(part => part.edge);
  return { detached, clearOfEdge, pass: clearOfEdge && detached <= shapeLimits.detached };
}

/** Vertical distance in scene pixels, after placement. Positive means too low. */
export function scoreContact(markedBase: number, pivotY: number, scale: number) {
  if (!(scale > 0)) throw new RangeError('Expected a positive scale');
  const delta = (markedBase - pivotY) * scale;
  return { delta, pass: Math.abs(delta) <= shapeLimits.contact };
}

/** Count changed scene pixels where neither version's prop, shadow or glow was drawn. */
export function changedOutside(before: Uint8Array, after: Uint8Array, footprint: Uint8Array) {
  if (before.length !== after.length || before.length !== footprint.length * 4) throw new RangeError('Expected one scene size');
  return footprint.reduce((count, drawn, i) => count + Number(!drawn
    && [0, 1, 2, 3].some(c => before[i * 4 + c] !== after[i * 4 + c])), 0);
}
