import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { tours, watchOnly } from '../studio/tours/list.ts';
import { createPlayer, playingTime, type Hands, type Step } from '../studio/tours/player.ts';
import { arrangeSteps } from '../studio/tours/arrange-steps.ts';
import { cutoutSteps } from '../studio/tours/cutout-steps.ts';
import { historySteps } from '../studio/tours/history-steps.ts';
import { drawSteps } from '../studio/tours/draw-steps.ts';
import { promptSteps } from '../studio/tours/prompt-steps.ts';
import { redesignSteps } from '../studio/tours/redesign-steps.ts';
import { promiseOf } from '../../../libs/scenaria/testing/async.ts';

const card = { body: '', side: 'left', before: 1000, after: 1000 } as const;
// One step for each kind of action, on a page that remembers what was done to it.
const steps: readonly Step[] = [
  { ...card, title: 'Look' },
  { ...card, title: 'Click', act: [{ click: 'layer-urn' }], done: see => see.pressed('layer-urn') },
  { ...card, title: 'Type', act: [{ type: 'Bronze', into: 'prompt' }], done: see => !!see.value('prompt') },
  { ...card, title: 'Drag', act: [{ drag: 'divider', by: [0.5, 0] }], done: see => see.usable('apply') },
  { ...card, title: 'Wait', act: [{ click: 'generate' }, { until: see => see.usable('candidate') }, { rest: 2000 }], done: see => see.usable('candidate') },
  { ...card, title: 'Last', act: [{ click: 'undo' }], done: () => true },
];

function open(t: TestContext, { reduced = false, list = steps, series = false }: { reduced?: boolean; list?: readonly Step[]; series?: boolean } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(console, 'error', () => {});
  const page = { builds: 0, held: false, missing: '', log: [] as string[], text: '', clicked: new Set<string>(), drag: undefined as number | undefined, dragged: false, result: true, cursor: '', onward: 0, slid: [] as number[], drawn: [] as [number, number][], settled: 0 };
  const reset = () => Object.assign(page, { text: '', clicked: new Set(), drag: undefined, dragged: false, log: [], cursor: '' });
  const see: Pick<Hands, 'usable' | 'pressed' | 'value'> = {
    usable: control => control !== page.missing && (control === 'candidate' ? page.result && page.clicked.has('generate')
      : control === 'apply' ? page.dragged : true),
    pressed: control => page.clicked.has(control),
    value: () => page.text,
  };
  const player = createPlayer({ steps: list, reduced: () => reduced, held: () => page.held,
    onward: series ? () => { page.onward++; } : undefined,
    restage() { return promiseOf(() => { reset(); page.builds++; }); },
    hands: { ...see, page: () => 'scene', plan: () => undefined, scene: () => { throw new Error('No scene here'); }, marks: () => 0, edits: () => 0, jobs: () => [], ready: () => true, reveal() {},
      point(control, start) { page.cursor = 'on ' + control + (start ? ' at ' + start.x + ',' + start.y : ''); },
      aim(element) { page.cursor = 'on ' + element; },
      pick(element) { page.cursor = 'picked'; page.log.push('pick ' + element); },
      press() { page.cursor = 'pressing'; },
      click(control) { page.cursor = 'clicked'; page.clicked.add(control); page.log.push('click ' + control); },
      write(_, text) { page.text = text; },
      level: () => page.slid.at(-1) ?? 0.2,
      slide(_, part) { page.slid.push(part); },
      settle() { page.settled++; },
      grab() { page.drag = 0; },
      drag({ x, y }) { page.drag = x; page.drawn.push([x, y]); },
      drop() { page.drag = undefined; page.dragged = true; page.log.push('drop'); },
      release() { if (page.drag !== undefined) page.log.push('cancel'); page.drag = undefined; } } });
  t.after(player.stop);
  void player.replay();
  // Fire each timer in turn, and let everything that waits on it run.
  async function run(ms: number) {
    for (let time = 0; time <= ms; time += 20) {
      for (let turn = 0; turn < 12; turn++) await Promise.resolve();
      t.mock.timers.tick(20);
    }
    for (let turn = 0; turn < 12; turn++) await Promise.resolve();
  }
  const at = () => { const { step, status, busy } = player.state(); return [step, busy ?? status]; };
  async function reach(step: number, status = 'playing') {
    for (let time = 0; time < 60000 && at().join() !== [step, status].join(); time += 100) await run(80);
    assert.deepEqual(at(), [step, status]);
  }
  // Play up to a step, then partway into its action.
  async function into(step: number, ready: () => boolean) {
    await reach(step);
    for (let time = 0; time < 30000 && !ready(); time += 20) await run(0);
    assert.ok(ready());
  }
  return { page, player, run, reach, into, at };
}

void test('a tour plays every step once and ends', async t => {
  const { page, reach, player } = open(t);
  await reach(5, 'end');
  assert.deepEqual(page.log, ['click layer-urn', 'drop', 'click generate', 'click undo']);
  assert.deepEqual([page.text, page.builds], ['Bronze', 1]);
  player.explore();
  assert.equal(player.state().status, 'exploring');
});

void test('pausing stops time in the middle of an action, and a hidden window does too', async t => {
  const { page, player, run, into, reach } = open(t);
  await into(2, () => page.text === 'Bro');
  void player.toggle();
  await run(20000);
  assert.equal(page.text, 'Bro');
  void player.toggle();
  await into(3, () => !!page.drag);
  page.held = true;
  const { drag } = page;
  await run(20000);
  assert.deepEqual([page.drag, player.state().status], [drag, 'playing']);
  page.held = false;
  await reach(5, 'end');
  assert.equal(page.builds, 1);
});

for (const [name, step, ready] of [
  ['reading', 0, page => !page.cursor],
  ['moving to a button', 1, page => page.cursor === 'on layer-urn'],
  ['pressing a button', 1, page => page.cursor === 'pressing'],
  ['moving to a field', 2, page => page.cursor === 'on prompt' && !page.text],
  ['typing', 2, page => page.text === 'Br'],
  ['moving to a divider', 3, page => page.cursor === 'on divider' && page.drag === undefined],
  ['dragging', 3, page => (page.drag ?? 0) > 0.1 && page.drag! < 0.4],
  ['waiting', 4, page => page.clicked.has('generate')],
  ['resting', 4, page => page.clicked.has('generate')],
] as [string, number, (page: ReturnType<typeof open>['page']) => boolean][]) {
  void test('taking over while ' + name + ' stops the tour at once', async t => {
    const { page, player, run, into, reach } = open(t);
    page.result = name !== 'waiting';
    await into(step, () => ready(page));
    // Past the click itself, and into the wait or the rest that follows it.
    if (step === 4) await run(600);
    assert.equal(player.state().done, false);
    player.takeOver();
    assert.equal(player.state().status, 'yours');
    assert.equal(page.log.at(-1) === 'cancel', name === 'dragging');
    const before = structuredClone(page);
    await run(20000);
    assert.deepEqual(structuredClone(page), before);
    // The tour plays the step again on a new sample.
    page.result = true;
    void player.toggle();
    assert.deepEqual([player.state().busy, page.builds], ['rebuilding', 2]);
    await reach(5, 'end');
  });
}

void test('Next goes straight on from a finished step, whoever finished it', async t => {
  const { page, player, into, reach } = open(t);
  await into(1, () => player.state().done);
  void player.next();
  assert.deepEqual([player.state().step, player.state().busy], [2, undefined]);
  player.takeOver();
  page.text = 'Something else';
  player.look();
  assert.equal(player.state().done, true);
  void player.next();
  assert.deepEqual([player.state().step, player.state().status, page.text, page.builds], [3, 'playing', 'Something else', 1]);
  await reach(5, 'end');
});

void test('Next performs an untouched step in place, and rebuilds after a half-done or changed one', async t => {
  const { page, player, into, reach } = open(t);
  await reach(1);
  void player.next();
  assert.deepEqual(player.state().busy, 'performing');
  await reach(2);
  assert.deepEqual([page.log, page.builds], [['click layer-urn'], 1]);
  await into(2, () => page.text === 'Br');
  void player.next();
  assert.equal(player.state().busy, 'rebuilding');
  await reach(3);
  assert.deepEqual([page.text, page.builds], ['Bronze', 2]);
  player.takeOver();
  void player.next();
  await reach(4);
  assert.deepEqual([page.log, page.builds], [['click layer-urn', 'drop'], 3]);
  // Someone who undoes a finished step has not finished it.
  player.takeOver();
  page.clicked.add('generate');
  player.look();
  assert.equal(player.state().done, true);
  page.clicked.delete('generate');
  player.look();
  assert.equal(player.state().done, false);
});

for (let step = 1; step < steps.length; step++) {
  void test('Back from step ' + (step + 1) + ' replays the earlier ones on a new sample', async t => {
    const { page, player, reach } = open(t);
    await reach(step);
    void player.back();
    assert.deepEqual([player.state().step, player.state().busy], [step - 1, 'rebuilding']);
    await reach(step - 1);
    assert.equal(page.builds, 2);
    assert.equal(page.text, step - 1 > 2 ? 'Bronze' : '');
    assert.deepEqual(page.log, [[], [], ['click layer-urn'], ['click layer-urn'], ['click layer-urn', 'drop']][step - 1]);
    await reach(5, 'end');
  });
}

void test('quick repeated presses move one step at a time and never overlap', async t => {
  const { page, player, reach } = open(t);
  void player.next();
  void player.back();
  await reach(0);
  await reach(1);
  for (let press = 0; press < 5; press++) void player.next();
  assert.equal(player.state().busy, 'performing');
  await reach(2);
  assert.deepEqual([page.log, page.builds], [['click layer-urn'], 1]);
  for (let press = 0; press < 5; press++) void player.back();
  assert.deepEqual([player.state().step, player.state().busy], [1, 'rebuilding']);
  await reach(1);
  void player.back();
  await reach(0);
  void player.back();
  assert.equal(player.state().busy, undefined);
  await reach(5, 'end');
  void player.next();
  assert.deepEqual([player.state().status, page.builds], ['end', 3]);
  assert.deepEqual(page.log, ['click layer-urn', 'drop', 'click generate', 'click undo']);
});

void test('a step that can’t finish in 10 seconds stops the tour, and time spent paused doesn’t count', async t => {
  const { page, player, run, reach, into, at } = open(t);
  page.missing = 'layer-urn';
  await reach(1);
  await run(6000);
  void player.toggle();
  await run(30000);
  void player.toggle();
  await run(4000);
  assert.deepEqual(at(), [1, 'playing']);
  await run(3000);
  assert.deepEqual(at(), [1, 'failed']);
  player.takeOver();
  void player.next();
  assert.equal(player.state().status, 'failed');
  page.missing = '';
  void player.replay();
  // A result that never arrives fails the same way, and lets go of everything.
  page.result = false;
  await into(4, () => page.clicked.has('generate'));
  await run(12000);
  assert.deepEqual(at(), [4, 'failed']);
});

void test('starting over where the tour can’t show waits, and stays paused once it can', async t => {
  const { page, player, run, reach } = open(t);
  await reach(5, 'end');
  page.held = true;
  void player.replay();
  await run(5000);
  assert.equal(player.state().status, 'paused');
  page.held = false;
  await run(5000);
  assert.deepEqual([player.state().step, player.state().status, player.state().busy], [0, 'paused', undefined]);
  void player.toggle();
  await reach(5, 'end');
});

void test('leaving midway ends a drag and leaves nothing running', async t => {
  const { page, player, run, into } = open(t);
  await into(3, () => (page.drag ?? 0) > 0.1);
  player.stop();
  assert.equal(page.log.at(-1), 'cancel');
  const before = structuredClone(page);
  await run(30000);
  assert.deepEqual(structuredClone(page), before);
});

void test('with reduced motion the tour waits, and Next performs each step without a new sample', async t => {
  const { page, player, run, reach } = open(t, { reduced: true });
  for (let step = 0; step < steps.length; step++) {
    await reach(step, 'paused');
    await run(5000);
    assert.equal(player.state().step, step);
    void player.next();
  }
  await reach(5, 'end');
  assert.deepEqual(page.log, ['click layer-urn', 'drop', 'click generate', 'click undo']);
  assert.equal(page.builds, 1);
});

void test('a pick aims at a scene element, presses and then picks it there', async t => {
  const { page, run, reach } = open(t, { list: [{ ...card, title: 'Pick', act: [{ pick: 'urn' }] }] });
  await run(1700);
  assert.deepEqual([page.cursor, page.log], ['on urn', []]);
  await reach(0, 'end');
  assert.deepEqual(page.log, ['pick urn']);
});

void test('a slider moves on from where it is, stops for a person, and moves at once when the tour hurries', async t => {
  const { page, player, run, into, reach } = open(t, { list: [{ ...card, title: 'Slide', act: [{ slide: 'width', to: 0.6 }] }, { ...card, title: 'Last' }] });
  await into(0, () => (page.slid.at(-1) ?? 0) > 0.4);
  assert.ok(page.slid[0]! > 0.2 && page.slid[0]! < 0.25);
  assert.deepEqual(page.slid, [...page.slid].sort());
  player.takeOver();
  const { length } = page.slid;
  await run(5000);
  assert.equal(page.slid.length, length);
  page.slid = [];
  void player.next();
  await reach(1);
  assert.deepEqual(page.slid, [0.6]);
  // Its actions are over, so focus is free again before anyone can move on.
  assert.ok(page.settled > 0);
});

void test('a slider that is already there stays, and takes no time', async t => {
  const { page, run, at } = open(t, { list: [{ ...card, title: 'Slide', act: [{ slide: 'width', to: 0.2 }, { click: 'paint' }] }] });
  await run(500 + 1000 + 780 + 260 + 100);
  assert.deepEqual([page.slid, page.log, at()], [[], ['click paint'], [0, 'playing']]);
});

const stroke: readonly Step[] = [{ ...card, title: 'Mark', act: [{ mark: 'marks', along: [{ x: 10, y: 5 }, { x: 30, y: 25 }, { x: 30, y: 65 }] }] },
  { ...card, title: 'Last' }];
void test('a stroke starts at its first point, goes through each of the others and ends', async t => {
  const { page, into, reach } = open(t, { list: stroke });
  await into(0, () => page.cursor === 'on marks at 10,5');
  assert.equal(page.drawn.length, 0);
  await reach(1);
  assert.deepEqual([page.drawn[0]!.map(Math.round), page.drawn.at(-1), page.log], [[10, 5], [30, 65], ['drop']]);
  assert.ok(page.drawn.some(([x, y]) => x === 30 && y === 25));
  assert.ok(page.drawn.every(([x, y]) => y > 25 ? x === 30 : Math.abs(y - x + 5) < 1e-9));
  assert.ok(playingTime(stroke) - playingTime(stroke.map(step => ({ ...step, act: [] }))) === 780 + 300 + 2 * 880);
});

void test('taking over in the middle of a stroke cancels it, and Next draws it at once', async t => {
  const { page, player, run, into, reach } = open(t, { list: stroke });
  await into(0, () => page.drawn.length > 10);
  player.takeOver();
  assert.deepEqual(page.log, ['cancel']);
  const { length } = page.drawn;
  await run(5000);
  assert.equal(page.drawn.length, length);
  page.drawn = [];
  void player.next();
  await reach(1);
  assert.deepEqual([page.drawn, page.log], [[[30, 25], [30, 65]], ['drop']]);
});

void test('the drawing tour says when an account can’t do the same', () => {
  const draw = tours.find(({ id }) => id === 'draw')!;
  const local = { localMaterialRouting: true } as const;
  assert.equal(watchOnly(draw, {}), 'This runs only in the local app.');
  assert.equal(watchOnly(draw, { generationDisabled: true }), 'This runs only in the local app.');
  assert.equal(watchOnly(draw, local), undefined);
  assert.match(watchOnly(draw, { ...local, generationDisabled: true })!, /^Generation is off/);
  for (const { id, ...listing } of tours) if (id !== 'draw') assert.equal(watchOnly({ id, ...listing }, {}), undefined);
});

const short: readonly Step[] = [{ ...card, title: 'Only' }];

void test('an end card that another tour follows stays about four seconds', async t => {
  const { page, player, run, reach } = open(t, { list: short, series: true });
  await reach(0, 'end');
  assert.equal(player.state().onward, 'counting');
  await run(3000);
  assert.equal(page.onward, 0);
  await run(1500);
  assert.equal(page.onward, 1);
  await run(10000);
  assert.equal(page.onward, 1);
});

for (const [name, hold] of [
  ['pausing', (player: ReturnType<typeof createPlayer>) => player.pause()],
  ['the Pause button', (player: ReturnType<typeof createPlayer>) => player.toggle()],
  ['taking over', (player: ReturnType<typeof createPlayer>) => player.takeOver()],
] as const) {
  void test(name + ' holds the next tour back until Play, which waits out the rest', async t => {
    const { page, player, run, reach } = open(t, { list: short, series: true });
    await reach(0, 'end');
    await run(3000);
    void hold(player);
    assert.deepEqual([player.state().status, player.state().onward], ['end', 'paused']);
    await run(20000);
    assert.equal(page.onward, 0);
    void player.toggle();
    assert.equal(player.state().onward, 'counting');
    await run(2000);
    assert.equal(page.onward, 1);
  });
}

void test('a hidden or narrow window holds the next tour back', async t => {
  const { page, run, reach } = open(t, { list: short, series: true });
  await reach(0, 'end');
  page.held = true;
  await run(20000);
  assert.equal(page.onward, 0);
  page.held = false;
  await run(4500);
  assert.equal(page.onward, 1);
});

for (const [name, leave] of [
  ['trying the sample', (player: ReturnType<typeof createPlayer>) => player.explore()],
  ['Replay', (player: ReturnType<typeof createPlayer>) => { void player.replay(); }],
  ['leaving', (player: ReturnType<typeof createPlayer>) => player.stop()],
] as const) {
  void test(name + ' calls off the next tour', async t => {
    const { page, player, run, reach } = open(t, { list: [{ ...card, title: 'Only', before: 20_000 }], series: true });
    await reach(0, 'playing');
    void player.next();
    await reach(0, 'end');
    leave(player);
    await run(10000);
    assert.equal(page.onward, 0);
  });
}

void test('with reduced motion the next tour waits to be asked for', async t => {
  const { page, player, run, reach } = open(t, { list: short, series: true, reduced: true });
  await reach(0, 'paused');
  void player.next();
  await reach(0, 'end');
  assert.equal(player.state().onward, 'paused');
  await run(20000);
  assert.equal(page.onward, 0);
});

void test('a tour on its own has no time running at its end', async t => {
  const { player, reach } = open(t, { list: short });
  await reach(0, 'end');
  assert.equal(player.state().onward, undefined);
});

void test('the arrange tour starts from where the sample’s urn is', async () => {
  const { harborScene } = await import('../studio/tours/saffron-quay.ts');
  const scene = harborScene();
  const see = { page: () => 'scene' as const, plan: () => undefined, scene: () => scene, edits: () => 0, jobs: () => [], marks: () => 0, usable: () => true, pressed: (control: string) => control === 'layer-urn', value: () => '' };
  assert.equal(arrangeSteps[1]!.done!(see), true);
});

void test('each tour takes 30 to 75 seconds, as the menu says', () => {
  const lists = { redesign: redesignSteps, arrange: arrangeSteps, draw: drawSteps, cutout: cutoutSteps, history: historySteps, prompt: promptSteps };
  for (const { id, time } of tours) {
    const seconds = playingTime(lists[id]) / 1000;
    assert.ok(seconds >= 30 && seconds <= 75, id + ' takes ' + seconds + ' seconds');
    assert.equal(time, 'About ' + Math.max(1, Math.round(seconds / 60)) + ' min');
  }
});

void test('no step of Prompt to scene asks for a scene before there is one', () => {
  for (const page of ['home', 'wait', 'review', 'build'] as const) {
    const see = { page: () => page, plan: () => undefined, scene: () => assert.fail('No scene here'), edits: () => 0, jobs: () => [],
      marks: () => 0, usable: () => true, pressed: () => true, value: () => 'A harbor' };
    assert.deepEqual(promptSteps.flatMap(({ done }, step) => done?.(see) ? [step] : []), page === 'home' ? [1] : page === 'review' ? [2] : []);
  }
});

void test('Prompt to scene needs generation and isn’t only for the local app', () => {
  const listing = tours.find(({ id }) => id === 'prompt')!;
  assert.equal(watchOnly(listing, {}), undefined);
  assert.match(watchOnly(listing, { generationDisabled: true })!, /^Generation is off/);
  assert.equal(tours.at(-1), listing);
});

void test('the arrange tour counts a change to either scale as a resize', async () => {
  const { harborScene } = await import('../studio/tours/saffron-quay.ts');
  for (const axis of ['scaleX', 'scaleY'] as const) {
    const scene = harborScene();
    const urn = scene.layouts.landscape.placements.urn!;
    urn.position = { x: 1197, y: 750 };
    urn[axis] = 1.3;
    const see = { page: () => 'scene' as const, plan: () => undefined, scene: () => scene, edits: () => 2, jobs: () => [], marks: () => 0, usable: () => true, pressed: (control: string) => control === 'layer-urn', value: () => '' };
    assert.equal(arrangeSteps[3]!.done!(see), true, axis);
  }
});
