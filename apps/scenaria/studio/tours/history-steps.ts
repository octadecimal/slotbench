import type { BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { restorable, restoreScene, sameJson } from '../../../../libs/scenaria/revisions/changes.ts';
import { LockError, SceneConflict } from '../../../../libs/scenaria/scene/index.ts';
import type { Step, View } from './player.ts';
import { harborScene } from './saffron-quay.ts';

/** Where the sample's urn has been moved to, and how much lower its right lantern hangs, since the snapshot. */
export const arrangedUrn = { position: { x: 1120, y: 750 }, scaleX: 1.35, scaleY: 1.35 };
export const loweredLantern = 90;
// A word of the old prompt that nothing else in Chat has.
const word = 'bronze';

// The scene that the Opening layout snapshot holds.
const opening = harborScene();
type Standing = 'restorable' | 'restored' | 'refused';
// Every frame asks, and a scene never changes once made.
const standings = new WeakMap<BuiltScene, Standing>();
/** What a restore of the snapshot would do now, by the rules that the restore itself follows. */
function standing(see: View) {
  const scene = see.scene();
  let found = standings.get(scene);
  if (!found) standings.set(scene, found = tryRestore(scene));
  return found;
}
function tryRestore(scene: BuiltScene): Standing {
  const changes = restorable(scene, opening, sameJson);
  if (changes && !changes.length) return 'restored';
  let revision = 0;
  try {
    restoreScene(scene, opening, sameJson, 'trial', () => 'trial-' + ++revision);
    return 'restorable';
  } catch (error) {
    if (error instanceof LockError || error instanceof SceneConflict) return 'refused';
    throw error;
  }
}
// The last step says that this lock stays.
const signLocked = (see: View) => !!see.scene().hierarchy.elements.find(element => element.id === 'sign')!.lock;
// A restore leaves nothing to undo, which moving things back by hand doesn't.
const restored = (see: View) => standing(see) === 'restored' && signLocked(see) && !see.edits();
/** The urn still has its stone, the snapshot can still be restored, and no job is still going. */
function ready(see: View) {
  const prop = see.scene().hierarchy.elements.find(element => element.id === 'urn');
  return prop?.kind === 'prop' && prop.variantId === 'urn-1' && signLocked(see) && standing(see) === 'restorable' &&
    see.jobs().every(({ state }) => ['completed', 'failed', 'cancelled'].includes(state));
}
// Choosing the urn's layer doesn't close its own cutout marks, which hide its saved results.
const found = (see: View) => ready(see) && see.usable('found') && see.usable('layer-urn') && !see.usable('marks');
// Nothing is open over the urn yet.
const selected = (see: View) => ready(see) && see.pressed('layer-urn') && !see.pressed('history') &&
  see.usable('candidate') && !see.usable('close-review');
const reviewing = (see: View) => ready(see) && see.pressed('layer-urn') && see.usable('apply') && see.usable('close-review');
const listed = (see: View) => ready(see) && see.usable('snapshot-opening');
const comparing = (see: View) => ready(see) && see.usable('review-opening') && see.usable('restore');

export const historySteps: readonly Step[] = [
  { title: 'Pick up where you left off', side: 'center', before: 0, after: 4500,
    body: 'You’ll find an old prompt, look at its result again, and put the scene back the way it was.' },
  // One step, because the results close as soon as focus leaves Find in Chat, for the card too.
  { title: 'Find the prompt in Chat', side: 'right', before: 2400, after: 3000,
    ring: see => see.usable('found') ? 'found' : see.usable('hit') ? 'hit' : 'find',
    ask: `Type ${word} in Find in Chat, then choose the match.`,
    body: 'Type a word you remember in Find in Chat and choose the match. It opens in the conversation, with what happened around it.',
    act: [{ type: word, into: 'find' }, { until: see => see.usable('hit') }, { rest: 2200 }, { click: 'hit' },
      { until: see => see.usable('found') }], done: found },
  { title: 'Select its prop', side: 'chat', before: 1800, after: 2200, ring: 'layer-urn', ask: 'Select Stone urn in Layers.',
    body: 'This prompt was about Stone urn. Select it, and its saved results are listed in the Inspector.',
    act: [{ click: 'layer-urn' }, { until: see => see.usable('candidate') }], done: selected },
  { title: 'Compare the saved result', side: 'chat', before: 2000, after: 2200,
    ring: see => see.usable('apply') || !see.usable('candidate') ? 'scene' : 'candidate', ask: 'Choose Compare candidate 1.',
    body: 'Compare candidate 1 opens the saved result beside the urn in your scene. Nothing is generated again.',
    act: [{ click: 'candidate' }, { until: reviewing }, { rest: 500 }, { drag: 'divider', by: [0.2, -0.2, 0] }], done: reviewing },
  { title: 'Open History', side: 'chat', before: 2200, after: 2400,
    ring: see => see.usable('close-review') ? 'close-review' : 'history', ask: 'Choose Done reviewing, then History.',
    body: 'Done reviewing keeps the result for later. History lists your snapshots, edits and restores.',
    act: [{ click: 'close-review' }, { click: 'history' }, { until: see => see.usable('snapshot-opening') }], done: listed },
  { title: 'Compare a snapshot', side: 'chat', before: 2200, after: 3000,
    ring: see => see.usable('restore') ? 'scene' : see.usable('snapshot-opening') ? 'snapshot-opening' : 'history',
    ask: 'Choose Opening layout in History.',
    body: 'Choose Opening layout. The snapshot is on the left and your scene on the right, with each change listed.',
    act: [{ click: 'snapshot-opening' }, { until: comparing }, { rest: 500 }, { drag: 'divider', by: [0.25, -0.25, 0] }],
    done: comparing },
  { title: 'Restore the scene', side: 'chat', before: 3600, after: 3000, ring: see => see.usable('restore') ? 'restore' : 'scene',
    ask: 'Choose Restore scene, and confirm.',
    body: 'Restore scene puts the whole scene back. The editor asks you first, and restoring clears Undo and Redo.',
    note: 'Your locks stay. Title sign was locked after this snapshot, and it stays locked.',
    act: [{ click: 'restore' }, { until: restored }], done: restored },
];
