import type { Step, View } from './player.ts';

const bronze = 'Give the urn a weathered bronze finish';
const wider = 'Give the urn a wider base';
const reviewing = (see: View) => see.usable('apply');
function applied(see: View) {
  const urn = see.scene().hierarchy.elements.find(element => element.id === 'urn');
  // Undo must take back the new look, and nothing else.
  return urn?.kind === 'prop' && urn.variantId !== 'urn-1' && see.edits() === 1 && see.usable('undo');
}
/** The urn is selected and open in an unedited scene, and no job is still going. */
const ready = (see: View) => see.pressed('layer-urn') && !see.pressed('history') && !see.edits() &&
  see.jobs().every(({ state }) => ['completed', 'failed', 'cancelled'].includes(state));
// Before the tour generates a candidate, the urn must have none.
const promptable = (see: View) => ready(see) && see.usable('prompt') && !see.usable('candidate');
const described = (see: View) => promptable(see) && !!see.value('prompt').trim();

export const redesignSteps: readonly Step[] = [
  { title: 'Give one prop a new look', side: 'center', before: 0, after: 4500,
    body: 'You’ll turn this stone urn into bronze. The rest of the scene stays exactly as it is.',
    note: 'This works on scenes with separate props. Scenes split from a concept don’t have them.' },
  { title: 'Select the prop', side: 'canvas', before: 1800, after: 2200, ring: 'layer-urn', ask: 'Select Stone urn.',
    body: 'Pick it in Layers or click it on the canvas. Only the prop you select will change.',
    act: [{ click: 'layer-urn' }], done: promptable },
  { title: 'Say how it should look', side: 'right', before: 1800, after: 2200, ring: 'composer', ask: 'Describe a new finish for the urn.',
    body: 'Describe the finished prop. One clear change at a time works best.',
    act: [{ type: bronze, into: 'prompt' }], done: described },
  { title: 'Your words choose the method', side: 'right', before: 3200, after: 2600, ring: 'composer',
    ask: `Try “${wider}” and watch the method change.`,
    body: 'A new material repaints the surface and keeps the shape. If you ask for a wider base, you draw the new outline first.',
    note: 'Structure Control runs only in the local app. The hosted app makes a standard variant.',
    act: [{ type: wider, into: 'prompt' }, { rest: 3400 }, { type: bronze, into: 'prompt' }], done: described },
  { title: 'Generate a variant', side: 'right', before: 2200, after: 1800, ring: 'composer', ask: 'Choose Generate variant.',
    body: 'Your scene doesn’t change while this runs. The result arrives as a candidate for you to review.',
    note: 'This tour uses a saved result, so it finishes quickly. A real one takes longer.',
    // After trying other words, the prompt can hold any of them.
    act: [{ type: bronze, into: 'prompt' }, { click: 'generate' }, { until: see => see.usable('candidate') }],
    done: see => ready(see) && see.usable('candidate') },
  { title: 'Compare before you choose', side: 'canvas', before: 1800, after: 1800, ring: see => reviewing(see) ? 'scene' : 'candidate',
    ask: 'Choose Compare candidate 1, then drag the divider.',
    body: 'Drag the divider to see the original and the candidate. Isolated shows the prop alone, which makes edges easier to check.',
    act: [{ click: 'candidate' }, { until: reviewing }, { rest: 600 }, { drag: 'divider', by: [0.25, -0.25, 0] },
      { click: 'isolated' }, { rest: 2200 }, { click: 'in-scene' }], done: see => ready(see) && reviewing(see) },
  { title: 'Apply it or keep the original', side: 'left', before: 3200, after: 2400, ring: see => reviewing(see) ? 'apply' : 'layer-urn',
    ask: 'Choose Apply candidate.',
    body: 'Apply candidate puts it in the scene. Done reviewing keeps the original in place and saves the candidate for later.',
    act: [{ click: 'apply' }, { until: applied }], done: applied },
  { title: 'You can always go back', side: 'below', before: 2200, after: 2600, ring: 'undo', ask: 'Choose Undo, then Redo.',
    body: 'Undo brings back the stone urn, and Redo returns the bronze one. Both versions stay saved with the project.',
    act: [{ click: 'undo' }, { until: see => !applied(see) }, { rest: 1800 }, { click: 'redo' }, { until: applied }], done: applied },
];
