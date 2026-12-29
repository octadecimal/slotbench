// Marks on a split scene and what they make, for the tests of edges and of fills.
import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import type { SubmitRepair } from '../../../libs/scenaria/contracts/index.ts';
import { readJob } from '../../../libs/scenaria/jobs/index.ts';
import { splitAgain } from '../../../libs/scenaria/concepts/index.ts';
import { getJob } from '../../../libs/scenaria/queue/index.ts';
import { editScene, finishedSplits } from '../../../libs/scenaria/revisions/index.ts';
import type { Change } from '../../../libs/scenaria/revisions/changes.ts';
import { swapTo } from '../../../libs/scenaria/scene/index.ts';
import { readPicture } from '../../../libs/scenaria/splits/index.ts';
import type { SavedSplit } from '../../../libs/scenaria/splits/saved.ts';
import { repairSplit } from '../../../libs/scenaria/splits/repair-request.ts';
import { renderBuild } from '../worker/build.ts';
import { builtScene, splitSetup, splitSize as size, type SplitSetup } from './split-setup.ts';

export type Marks = NonNullable<SubmitRepair['marks']>;
export const stroke = (mode: Marks[number]['mode'], radius: number, ...points: [number, number][]): Marks[number] =>
  ({ mode, radius, points: points.map(([x, y]) => ({ x, y })) });

function repairs(f: SplitSetup) {
  const scope = { ownerId: f.ownerId, projectId: f.projectId };
  let count = 0;
  const ask = (layer: SubmitRepair['layer'], marks: Marks, requestId = 'repair-' + ++count, { revisionId } = builtScene(f)) =>
    f.db.write(tx => repairSplit(tx, scope, { requestId, revisionId, layer, marks })).id;
  const askFill = (layer: SubmitRepair['layer'], marks: Marks, requestId = 'fill-' + ++count, { revisionId } = builtScene(f)) =>
    f.db.write(tx => repairSplit(tx, scope, { requestId, revisionId, layer, fill: true, marks })).id;
  const finish = async (id: string) => {
    const read = () => f.db.read(tx => getJob(tx, f.projectId, id))!;
    // A fill also waits for the image model.
    for (let i = 0; i < 6 && read().state === 'queued'; i++) assert.ok(await f.turn());
    return f.db.read(tx => ({ job: getJob(tx, f.projectId, id)!, result: readJob(tx, f.projectId, id).result }));
  };
  const list = () => f.db.read(tx => finishedSplits(tx, scope));
  const edit = (change: Change, expectedRevision = builtScene(f).revisionId) => f.db.write(tx => editScene(tx, scope,
    { ...change, commandId: 'edit-' + ++count, expectedRevision }, { actor: 'artist' }));
  const use = (id: string): Change => {
    const { splits, repairs, last } = list();
    return { target: 'reels', edit: swapTo(builtScene(f), [...splits, ...repairs].find(offer => offer.id === id)!, last) };
  };
  /** Asks for a correction and waits for its candidate. */
  const correct = async (layer: SubmitRepair['layer'], ...marks: Marks) => {
    const { job, result } = await finish(ask(layer, marks));
    assert.equal(job.state, 'completed', f.said());
    assert.ok(result?.kind === 'repair');
    return result;
  };
  /** Asks for a fill and waits for its candidate. */
  const fill = async (layer: SubmitRepair['layer'], ...marks: Marks) => {
    const { job, result } = await finish(askFill(layer, marks));
    assert.equal(job.state, 'completed', f.said());
    assert.ok(result?.kind === 'repair');
    return result;
  };
  const again = async (method: 'combined' | 'one-pass') => {
    const id = f.db.write(tx => splitAgain(tx, f.project, { requestId: 'again-' + ++count, method }, true)).id;
    const state = () => f.db.read(tx => getJob(tx, f.projectId, id))!.state;
    for (let i = 0; i < 24 && state() !== 'completed'; i++) assert.ok(await f.turn(), state());
    return list().splits.at(-1)!;
  };
  return { scope, ask, askFill, finish, correct, fill, again, list, edit, use };
}
type Name = keyof SavedSplit['layers'];

/** The pixels of a split's layers and mask at one place of the picture. */
export async function look(f: SplitSetup, split: SavedSplit) {
  const read = async (id: string | undefined) => id ? (await readPicture(f.store, f.projectId, id)).pixels : undefined;
  const pixels = { background: await read(split.layers.background), panel: await read(split.layers.panel),
    frame: await read(split.layers.frame), foreground: await read(split.layers.foreground) };
  const mask = (await read(split.input.reelMask))!, concept = (await read(split.conceptId))!;
  return { mask, at: (name: Name | 'concept', x: number, y: number) =>
    [...(name === 'concept' ? concept : pixels[name]!).subarray((y * size.width + x) * 4).subarray(0, 4)] };
}

export async function drawn(f: SplitSetup) {
  return (await renderBuild(f.store, builtScene(f))).rgba;
}
export const near = (a: Uint8Array | Buffer, b: Uint8Array | Buffer, levels = 1) => a.every((value, i) => Math.abs(value - b[i]!) <= levels);
/** One built scene. The synthetic picture has an object from x 46 to 135 and y 165 to 319 in front of a rail that starts at x 115. */
export async function ready(t: TestContext, options: Parameters<typeof splitSetup>[1] = {}) {
  const f = await splitSetup(t, options);
  await f.until(() => f.job().state === 'completed');
  return { f, r: repairs(f) };
}
