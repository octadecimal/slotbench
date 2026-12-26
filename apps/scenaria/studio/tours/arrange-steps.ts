import type { Step, View } from './player.ts';

// Where the sample's urn starts.
const start = { x: 1405, y: 750 };
const pose = (see: View) => see.scene().layouts.landscape.placements.urn!;
const moved = (see: View) => pose(see).position.x !== start.x || pose(see).position.y !== start.y;
const resized = (see: View) => pose(see).scaleX !== 1 || pose(see).scaleY !== 1;
function locked(see: View) {
  return !!see.scene().hierarchy.elements.find(element => element.id === 'urn')!.lock;
}
/** The urn is selected, nothing covers Layers or the Inspector, and no job is still going. */
const selected = (see: View) => see.pressed('layer-urn') && !see.pressed('history') && see.usable('selection') &&
  see.jobs().every(({ state }) => ['completed', 'failed', 'cancelled'].includes(state));
const placed = (see: View) => selected(see) && see.edits() === 1 && moved(see) && !resized(see) && !locked(see) && see.usable('resize');
const sized = (see: View) => selected(see) && see.edits() === 2 && moved(see) && resized(see) && !locked(see) && see.usable('lock-urn');
const arranged = (see: View) => selected(see) && see.edits() === 3 && moved(see) && resized(see) && locked(see) && see.usable('undo');
const edits = (count: number) => ({ until: (see: View) => see.edits() === count });

export const arrangeSteps: readonly Step[] = [
  { title: 'Put a prop where you want it', side: 'center', before: 0, after: 4500,
    body: 'You’ll move this stone urn, make it larger and lock it there, as in the second picture.' },
  { title: 'Select it on the canvas', side: 'chat', before: 1800, after: 2200, ring: 'scene', ask: 'Click Stone urn on the canvas.',
    body: 'Click a prop in the scene, or pick it in Layers. A box shows what’s selected.',
    act: [{ pick: 'urn' }, { until: see => see.usable('selection') }],
    done: see => selected(see) && !see.edits() && !moved(see) && !resized(see) && !locked(see) },
  { title: 'Drag it into place', side: 'chat', before: 1800, after: 2400, ring: 'scene', ask: 'Drag the urn somewhere else.',
    body: 'Drag the selected prop to move it. Each change saves by itself.',
    note: 'For an exact spot, type X and Y under Placement in the Inspector.',
    act: [{ drag: 'selection', by: [-0.13] }, edits(1)], done: placed },
  { title: 'Resize it with its handle', side: 'chat', before: 2200, after: 2400, ring: 'scene', ask: 'Drag the handle at the box’s corner.',
    body: 'Drag the handle at the corner of the box. The prop keeps its proportions.',
    note: 'For exact values, type Scale X and Scale Y under Placement. With the handle focused, Up and Down resize too.',
    act: [{ drag: 'resize', by: [0.04] }, edits(2)], done: sized },
  { title: 'Lock Stone urn', side: 'chat', before: 2600, after: 2600, ring: 'lock-urn', ask: 'Choose Lock beside Stone urn in Layers.',
    body: 'Lock keeps a prop as you left it. Any adjustment to a locked prop asks you first, and the lock stays on.',
    act: [{ click: 'lock-urn' }, edits(3)], done: arranged },
  { title: 'Undo and redo', side: 'chat', before: 2200, after: 2600, ring: 'undo', ask: 'Choose Undo, then Redo.',
    body: 'Undo takes back one change at a time, here the lock and then the resize. Redo puts them back.',
    act: [{ click: 'undo' }, edits(2), { rest: 1200 }, { click: 'undo' }, edits(1), { rest: 1800 },
      { click: 'redo' }, edits(2), { rest: 600 }, { click: 'redo' }, edits(3)], done: arranged },
];
