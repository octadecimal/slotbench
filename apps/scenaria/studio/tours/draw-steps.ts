import type { Step, View } from './player.ts';

export const wider = 'Give the urn a wider base';
/** How far along its range the tour moves Width. */
export const widened = 0.75;
/** The urn is selected in an unedited scene, and no job is still going. */
const ready = (see: View) => see.pressed('layer-urn') && !see.pressed('history') && !see.edits() &&
  see.jobs().every(({ state }) => ['completed', 'failed', 'cancelled'].includes(state));
// Whatever is drawn there, the drawing step is open and can still change.
const drawing = (see: View) => ready(see) && see.usable('stretch');
// Stretch keeps the box it has, so that box must have room to grow.
const widenable = (see: View) => drawing(see) && see.usable('width');
const reviewing = (see: View) => ready(see) && see.usable('side-by-side') && see.usable('apply');
function applied(see: View) {
  const urn = see.scene().hierarchy.elements.find(element => element.id === 'urn');
  return urn?.kind === 'prop' && urn.variantId !== 'urn-1' && see.edits() === 1 && see.usable('undo');
}

export const drawSteps: readonly Step[] = [
  { title: 'Change a prop’s shape', side: 'center', before: 0, after: 4500,
    body: 'You’ll give this stone urn a wider base. You draw the new outline, and the prop is painted again from it.',
    note: 'This works on scenes with separate props. Scenes split from a concept don’t have them.' },
  { title: 'Ask for the new shape', side: 'chat', before: 1600, after: 2400, ring: see => see.usable('prompt') ? 'composer' : 'layer-urn',
    ask: `Select Stone urn, then type “${wider}”.`,
    body: 'Select the prop and say what should change. A wider base or an added part changes the outline, so you draw it first.',
    act: [{ click: 'layer-urn' }, { type: wider, into: 'prompt' }, { until: see => see.usable('draw') }],
    done: see => ready(see) && see.usable('draw') },
  { title: 'See the room around it', side: 'chat', before: 1400, after: 4200, ring: see => see.usable('prompt') ? 'composer' : 'scene',
    ask: 'Choose Draw the change.',
    body: 'Draw the change opens the urn on its own. The dashed line is its room: the new outline can reach that far and no further.',
    act: [{ click: 'draw' }, { until: see => see.usable('stretch') }], done: widenable },
  { title: 'Choose the part to stretch', side: 'chat', before: 2600, after: 2400, ring: see => see.usable('part') ? 'part' : 'scene', ask: 'Choose Stretch, then drag a box over the base.',
    body: 'Stretch widens one part. The box starts on the base. Drag a new box over another part, or move it with the arrow keys.',
    act: [{ click: 'stretch' }], done: widenable },
  { title: 'Set its width', side: 'chat', before: 1800, after: 3400, ring: see => see.usable('width') && !see.usable('paint') ? 'width' : 'scene', ask: 'Move the Width slider.',
    body: 'Width stretches the part evenly to both sides, as far as the room allows.',
    note: 'To add a part, such as a handle, choose Brush and paint it as a flat shape.',
    act: [{ slide: 'width', to: widened }, { until: see => see.usable('paint') }], done: see => drawing(see) && see.usable('paint') },
  { title: 'Paint from drawing', side: 'chat', before: 3000, after: 1600, ring: see => see.usable('paint') ? 'paint' : 'scene', ask: 'Choose Paint from drawing.',
    body: 'Paint from drawing paints the whole prop again, so small details can shift. Your original is kept.',
    note: 'In this sample the result is your drawing. The real one is painted again from it.',
    act: [{ click: 'paint' }, { until: reviewing }], done: reviewing },
  { title: 'Compare the two', side: 'chat', before: 2600, after: 2400, ring: 'scene', ask: 'Choose In scene, then Side by side.',
    body: 'Side by side shows the original and the result. In scene shows the result where it will stand.',
    act: [{ click: 'in-scene' }, { until: see => see.usable('divider') }], done: reviewing },
  { title: 'Apply it or go back', side: 'chat', before: 2600, after: 3000, ring: see => reviewing(see) ? 'apply' : 'scene', ask: 'Choose Apply candidate.',
    body: 'Apply candidate puts it in the scene. Discard keeps the original, and Edit the drawing lets you change what you drew.',
    act: [{ click: 'apply' }, { until: applied }], done: applied },
];
