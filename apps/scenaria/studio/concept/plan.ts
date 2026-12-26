import { ApprovedBreakdown, frameOpeningFits, type Dimensions, type Region } from '../../../../libs/scenaria/contracts/index.ts';
import { isSplitPlan } from '../../../../libs/scenaria/splits/saved.ts';
import { provisionalSymbols } from '../../../../libs/scenaria/scene/symbols.ts';

export type Plan = ApprovedBreakdown;
export type Item = Plan['elements'][number];
export type Edit = (draft: Plan) => void;

/** Why the server didn't start a build, in words for the artist. */
export class BuildRefused extends Error {}

export function validated(plan: Plan, requireRails = false) {
  const result = ApprovedBreakdown.safeParse(plan);
  if (!result.success || !frameOpeningFits(plan, requireRails ? 1 : 0)) return null;
  const { columns, rows, opening } = plan.grid;
  return columns <= opening.width && rows <= opening.height
    && plan.grid.symbols.every(id => provisionalSymbols.includes(id)) ? result.data : null;
}

// Both arguments are parsed snapshots. Compare all reviewed inputs, including
// corrections that may have arrived before the revision number advanced.
export function stillCurrent(reviewed: Plan, latest: Plan | null) {
  return latest !== null && JSON.stringify(reviewed) === JSON.stringify(latest);
}

export function setGrid(plan: Plan, columns: number, rows: number) {
  const { grid } = plan;
  grid.columns = columns;
  grid.rows = rows;
  const count = columns * rows;
  // Leave invalid fields editable without allocating from unchecked numeric input.
  if (columns > 0 && rows > 0 && Number.isSafeInteger(columns) && Number.isSafeInteger(rows)
    && count <= 4096 && grid.symbols.length) {
    const current = grid.symbols;
    grid.symbols = Array.from({ length: count }, (_, i) => current[i % current.length]!);
  }
}

export function siblings(plan: Plan, id: string) {
  for (const item of plan.elements) {
    if (item.kind === 'group' && item.children.includes(id)) return item.children;
  }
  return plan.roots;
}

export function canGroup(plan: Plan, selected: string[]) {
  if (selected.length < 2) return false;
  const list = siblings(plan, selected[0]!);
  const first = list.findIndex(id => selected.includes(id));
  const range = list.slice(first, first + selected.length);
  return first >= 0 && range.length === selected.length && range.every(id => selected.includes(id));
}

export function group(plan: Plan, selected: string[]) {
  if (!canGroup(plan, selected)) throw new Error('Choose adjacent siblings to group.');
  const list = siblings(plan, selected[0]!);
  const children = list.filter(id => selected.includes(id));
  let n = 1;
  while (plan.elements.some(item => item.id === 'group-' + n)) n++;
  const id = 'group-' + n;
  plan.elements.push({ id, name: 'Group ' + n, kind: 'group', children });
  list.splice(list.indexOf(children[0]!), children.length, id);
  return id;
}

export function ungroup(plan: Plan, item: Extract<Item, { kind: 'group' }>) {
  const list = siblings(plan, item.id);
  list.splice(list.indexOf(item.id), 1, ...item.children);
  plan.elements = plan.elements.filter(node => node.id !== item.id);
}

/** What the artist can place. A split finds every layer itself, so there only the grid has a place. */
export function regionOf(plan: Plan, item: Item) {
  if (item.kind === 'reels') return plan.grid.opening;
  if (isSplitPlan(plan)) return null;
  return 'region' in item ? item.region : null;
}

export function setRegion(id: string, next: Region): Edit {
  return plan => {
    const item = plan.elements.find(node => node.id === id);
    if (item?.kind === 'reels') plan.grid.opening = next;
    else if (item && 'region' in item) item.region = next;
  };
}

export function adjust(start: Region, source: Dimensions, resize: boolean, dx: number, dy: number): Region {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, Math.round(value)));
  return resize ? {
    ...start,
    width: clamp(start.width + dx, 1, source.width - start.x),
    height: clamp(start.height + dy, 1, source.height - start.y),
  } : {
    ...start,
    x: clamp(start.x + dx, 0, source.width - start.width),
    y: clamp(start.y + dy, 0, source.height - start.height),
  };
}
