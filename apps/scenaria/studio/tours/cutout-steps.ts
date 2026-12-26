import type { Step, View } from './player.ts';

/** How much lower the sample's right lantern hangs than it does in the concept. */
export const hung = 90;
// Where each mark goes, in the concept's own pixels: down and up the strip beside the tassel, and over its missing corner.
export const strip = [{ x: 1381, y: 488 }, { x: 1377, y: 544 }, { x: 1364, y: 544 }, { x: 1367, y: 488 }];
export const corner = [{ x: 1409, y: 518 }, { x: 1411, y: 541 }];
/** A brush of 10 source pixels, on a slider from 1 to 36. */
const brush = 9 / 35;
/** The scene at 2×, on a slider from 1 to 5. The lantern and its tassel both fit. */
const twice = 1 / 4;

const repaired = (see: View) => see.jobs().some(({ state, result }) =>
  state === 'completed' && result?.kind === 'candidate' && result.elementId === 'right');
/** The right lantern is selected in an unedited scene, and no job is still going. */
const ready = (see: View) => see.pressed('layer-right') && !see.pressed('history') && !see.edits() &&
  see.jobs().every(({ state }) => ['completed', 'failed', 'cancelled'].includes(state));
// Before the tour asks for a repair, there must be none.
const flagged = (see: View) => ready(see) && !repaired(see) && see.usable('refine');
const comparing = (see: View) => flagged(see) && see.usable('divider');
const marking = (see: View) => ready(see) && !repaired(see) && see.usable('marks');
const reviewing = (see: View) => see.usable('apply');
function applied(see: View) {
  const lantern = see.scene().hierarchy.elements.find(element => element.id === 'right');
  return lantern?.kind === 'prop' && lantern.variantId !== 'right-1' && see.edits() === 1 && see.usable('undo');
}

export const cutoutSteps: readonly Step[] = [
  { title: 'Repair a badly cut edge', side: 'center', before: 0, after: 4500,
    body: 'This lantern’s tassel was cut out badly. You’ll mark what’s wrong, and only its edge is cut again.',
    note: 'This works on scenes with separate props. Scenes split from a concept don’t have them.' },
  { title: 'Open the flag in Layers', side: 'chat', before: 1800, after: 1400, ring: see => comparing(see) || !see.usable('flag-right') ? 'scene' : 'flag-right',
    ask: 'Choose ! beside Right lantern in Layers.',
    body: 'A ! in Layers marks something to check. Choose it to inspect Right lantern against the concept.',
    act: [{ click: 'flag-right' }, { until: comparing }], done: comparing },
  { title: 'See what went wrong', side: 'chat', before: 1600, after: 1600, ring: 'scene', ask: 'Drag the divider across the tassel.',
    body: 'The concept is on the left and your scene on the right. A strip of the hills came with the tassel, and one corner is missing.',
    note: 'This lantern hangs lower than in the concept, so the strip stands out.',
    act: [{ drag: 'divider', by: [0.15, -0.2] }], done: flagged },
  { title: 'Open Refine cutout', side: 'chat', before: 1400, after: 1800, ring: see => see.usable('refine') ? 'refine' : 'scene', ask: 'Choose Refine cutout.',
    body: 'Refine cutout shows the source picture over your scene, so you can see what to keep. It works on any prop, flagged or not.',
    act: [{ click: 'refine' }, { until: marking }], done: marking },
  { title: 'Remove what doesn’t belong', side: 'chat', before: 1400, after: 1200, ring: see => see.pressed('remove') || !see.usable('remove') ? 'scene' : 'remove',
    ask: 'Choose Remove, then draw over the strip beside the tassel.',
    body: 'Choose Remove and draw over the background that came with the prop. Radius sets the size of the brush.',
    act: [{ slide: 'zoom', to: twice }, { click: 'remove' }, { slide: 'radius', to: brush }, { mark: 'marks', along: strip },
      { until: see => see.marks('remove') > 0 }],
    done: see => marking(see) && see.usable('refine-marks') && see.marks('remove') > 0 },
  { title: 'Keep what was cut off', side: 'chat', before: 1400, after: 1200, ring: see => see.pressed('keep') || !see.usable('keep') ? 'scene' : 'keep',
    ask: 'Choose Keep, then draw over the tassel’s missing corner.',
    body: 'Choose Keep and draw over the part that’s missing. Undo mark takes back the last one.',
    act: [{ slide: 'zoom', to: twice }, { click: 'keep' }, { mark: 'marks', along: corner }, { until: see => see.marks('keep') > 0 }],
    done: see => marking(see) && see.usable('refine-marks') && see.marks('remove') > 0 && see.marks('keep') > 0 },
  { title: 'Refine marked area', side: 'chat', before: 1600, after: 1400,
    ring: see => see.usable('refine-marks') ? 'refine-marks' : see.usable('candidate') ? 'candidate' : 'scene', ask: 'Choose Refine marked area.',
    body: 'Refine marked area cuts the edge again from your marks. The result arrives as a candidate, and your scene doesn’t change.',
    note: 'This tour uses a saved result, so any marks give the same clean edge. A real one takes longer.',
    act: [{ click: 'refine-marks' }, { until: see => see.usable('candidate') }],
    done: see => ready(see) && repaired(see) && see.usable('candidate') },
  { title: 'Compare the two edges', side: 'chat', before: 1800, after: 1000, ring: see => reviewing(see) || !see.usable('candidate') ? 'scene' : 'candidate',
    ask: 'Choose Compare candidate 1, then drag the divider.',
    body: 'Compare candidate 1 shows the lantern before and after. Isolated shows it alone, and In scene brings the rest back.',
    act: [{ click: 'candidate' }, { until: reviewing }, { rest: 400 }, { drag: 'divider', by: [0.2, -0.2, 0] },
      { click: 'isolated' }, { rest: 1600 }, { click: 'in-scene' }], done: see => ready(see) && reviewing(see) },
  { title: 'Apply the repair', side: 'chat', before: 2000, after: 2600, ring: see => reviewing(see) ? 'apply' : 'scene', ask: 'Choose Apply candidate.',
    body: 'Apply candidate puts it in the scene. Done reviewing keeps the old edge and saves the candidate for later.',
    note: 'The ! stays in Layers, because it records what was found when the scene was built.',
    act: [{ click: 'apply' }, { until: applied }], done: applied },
];
