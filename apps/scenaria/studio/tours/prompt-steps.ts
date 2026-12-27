import { validated } from '../concept/plan.ts';
import type { Step, View } from './player.ts';
import { quayReelArea } from './quay-split.ts';

const prompt = 'A harbor at dusk with paper lanterns and an urn';
const idle = (see: View) => see.jobs().every(({ state }) => ['completed', 'failed', 'cancelled'].includes(state));
const reviewing = (see: View) => see.page() === 'review' && idle(see);
/** Concept review is as it opened, so that the next step finds everything where the tour leaves it. */
const untouched = (see: View) => reviewing(see) && see.plan()?.planRevision === 1 && see.usable('edit-plan') &&
  !see.usable('plan-moved') && !see.pressed('exact-grid') && !see.usable('confirmation');
/** The grid can be built, and lies inside the sample's frame. */
function fitted(see: View) {
  const plan = see.plan();
  if (!reviewing(see) || !plan || !validated(plan, true)) return false;
  const { x, y, width, height } = plan.grid.opening, area = quayReelArea;
  return x >= area.x && y >= area.y && x + width <= area.x + area.width && y + height <= area.y + area.height;
}
/** The new scene's canvas can draw, and its layers can be changed. */
const open = (see: View) => see.page() === 'scene' && see.usable('board') && see.usable('lock-foreground');
/** The scene has its three layers, Foreground is as built, and nothing covers or moves the scene. */
function built(see: View) {
  if (!open(see) || !see.usable('layer-foreground') || see.pressed('history') || see.usable('close-review') ||
    !see.usable('spin') || see.usable('folded')) return false;
  const { hierarchy, layouts } = see.scene();
  const foreground = hierarchy.elements.find(element => element.id === 'foreground');
  return ['plate', 'reels', 'foreground'].every(id => hierarchy.elements.some(element => element.id === id)) &&
    !foreground!.lock && layouts.landscape.placements.foreground!.visible;
}
const hidden = (see: View) => see.page() === 'scene' && !see.scene().layouts.landscape.placements.foreground!.visible;

export const promptSteps: readonly Step[] = [
  { title: 'From words to a scene', side: 'center', before: 0, after: 4500,
    body: 'You’ll describe a scene, check one picture and build it into three layers: background, reels and foreground.' },
  { title: 'Describe your scene', side: 'below', before: 2600, after: 2600, ring: 'scene-prompt',
    ask: 'Describe a scene in Scene prompt.',
    body: 'Name the setting, the mood and a few objects in Scene prompt.',
    note: 'This sample always paints the same harbor, whatever you type.',
    act: [{ type: prompt, into: 'scene-prompt' }], done: see => see.page() === 'home' && !!see.value('scene-prompt').trim() },
  // It waits for concept review in the same step, so that the page opens while the card holds focus.
  { title: 'Generate a concept', side: 'below', before: 2200, after: 3000,
    ring: see => see.usable('generate-concept') ? 'generate-concept' : 'scene', ask: 'Choose Generate concept.',
    body: 'Choose Generate concept. You get one picture to judge before anything is built.',
    note: 'This sample’s concept was prepared, so it arrives quickly. A real one takes longer.',
    act: [{ click: 'generate-concept' }, { until: reviewing }], done: untouched },
  { title: 'Fit the reels', side: 'chat', before: 3000, after: 2400, ring: 'inspector',
    ask: 'Choose Edit, then fit the grid inside the frame.',
    body: 'Exact grid shows where the reels will go. That is only an estimate, so choose Edit and fit the grid inside the frame.',
    act: [{ click: 'exact-grid' }, { rest: 1200 }, { click: 'edit-plan' },
      ...(['x', 'y', 'width', 'height'] as const).map(key => ({ type: String(quayReelArea[key]), into: `grid-${key}` as const }))],
    done: see => fitted(see) && !see.usable('confirmation') },
  { title: 'Build Scene asks first', side: 'right', before: 2200, after: 4200,
    ring: see => see.usable('confirmation') ? 'confirmation' : 'build-scene', ask: 'Choose Build Scene.',
    body: 'Build Scene asks before it starts. The build splits this picture into layers, so the scene keeps the concept’s look. ' +
      'A model makes up what was hidden, such as the scenery behind a lantern, so check there.',
    note: 'Splitting the concept works only in the local app for now. The hosted app paints each layer again from words.',
    act: [{ click: 'build-scene' }, { until: see => see.usable('confirm-build') }],
    done: see => fitted(see) && see.usable('confirmation') },
  // It waits for the scene, never for a stage of the build.
  { title: 'Watch it build', side: 'right', before: 3000, after: 2600,
    ring: see => see.usable('confirmation') ? 'confirmation' : 'scene', ask: 'Choose Confirm build.',
    body: 'Choose Confirm build. The page shows the build as it goes, and the scene opens by itself.',
    note: 'This sample’s layers were prepared from drawn art. Real ones can have rough edges or gaps.',
    act: [{ click: 'confirm-build' }, { until: open }], done: built },
  { title: 'Spin the reels', side: 'chat', before: 1800, after: 2200, ring: see => see.usable('stop') ? 'stop' : 'spin',
    ask: 'Choose Spin, then Stop.',
    body: 'Choose Spin, then Stop. The symbols are stand-ins and move behind the frame. Spinning saves nothing.',
    act: [{ click: 'spin' }, { rest: 3600 }, { click: 'stop' }] },
  { title: 'Three layers to edit', side: 'chat', before: 3200, after: 2600,
    ring: see => see.pressed('layer-foreground') && see.usable('visibility') ? 'visibility' : 'layer-foreground',
    ask: 'Select Foreground, then choose Hide and Show.',
    body: 'Select Foreground, then choose Hide and Show. Everything in front of the frame is one layer. ' +
      'You can move, hide or lock each layer, and Undo takes a change back.',
    act: [{ click: 'layer-foreground' }, { click: 'visibility' }, { until: hidden }, { rest: 1600 }, { click: 'visibility' },
      { until: see => !hidden(see) }],
    done: see => built(see) && see.pressed('layer-foreground') && see.edits() >= 2 },
];
