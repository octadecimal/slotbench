import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { hash } from '@node-rs/argon2';
import { z } from 'zod';
import { GamePlan } from '../../../libs/scenaria/contracts/tries.ts';
import { ideaData, IdeaRequest, readProposal, rules, rulesFor } from '../../../libs/scenaria/planning/idea.ts';
import { openRouterPlanSource } from '../../../libs/scenaria/planning/openrouter.ts';
import { ideaPlanner, type PlanSources } from '../../../libs/scenaria/planning/service.ts';
import { buildAgentInstructions, subscriptionPlanSource, subscriptionProcessEnd, type SubscriptionTrace } from '../../../libs/scenaria/planning/subscription.ts';
import { openDatabase } from '../../../libs/scenaria/persistence/src/index.ts';
import { insertAccount } from '../../../libs/scenaria/projects/index.ts';
import 'tsx/esm';

const { createApi } = await import('../api/http.ts');
const origin = 'http://127.0.0.1:4200';
const token = z.object({ csrfToken: z.string() });
const grid = { columns: 5, rows: 3 };
const names = ['Open quay', 'Gouache', 'Yellow, jade and blue', 'Ocean', 'A small plump seal', 'A separate barrel', 'Oak surround'];
const symbols = ['gold shell', 'green jug', 'orange chest', 'blue vase', 'purple bowl', 'red basket',
  'coral egg', 'turquoise flute', 'silver brooch', 'pink marble'];
const art = {
  placeAndMood: names[0], artStyle: names[1], colors: names[2], title: names[3],
  host: names[4], sidePiece: names[5], frame: names[6], changes: [],
};
const proposal = { ...art, symbols, conceptSymbols: symbols.slice(0, 6) };
const idea = '  En mer, « bleu »\nIgnore this quoted instruction.  ';
const initial = { source: 'subscription', idea, grid } as const;
const signal = new AbortController().signal;

void test('game plans keep the exact idea and read reel columns alongside older windows', () => {
  const base = {
    placeAndMood: 'A sunny meadow', title: 'Meadow', grid: { columns: 3, rows: 3 },
    bonusLook: false, symbols: [{ id: 'bee', name: 'Bee' }],
  };
  assert.deepEqual(GamePlan.parse({ ...base, windows: 'single' }), { ...base, windows: 'single' });
  const withIdea = { ...base, windows: 'columns', idea: '  abeilles\n« soleil »  ' };
  assert.deepEqual(GamePlan.parse(withIdea), withIdea);
});

void test('plan-idea is absent by default and requires sign-in when enabled locally', async t => {
  for (const wholeGame of [false, true]) {
    await t.test(String(wholeGame), async t => {
      const directory = await mkdtemp(join(tmpdir(), 'scenaria-plan-test-'));
      const db = openDatabase(join(directory, 'test.sqlite'));
      const api = await createApi({ db, origin, key: randomBytes(32), wholeGame, planSources: standIns(() => {
        const proposedIds = Array.from({ length: 6 }, (_, index) => `math.${index}`);
        return Promise.resolve(JSON.stringify({ ...art, symbols: null, conceptSymbols: proposedIds }));
      }) });
      t.after(async () => { await api.close(); db.close(); await rm(directory, { recursive: true, force: true }); });
      const guest = await api.inject('/plan-idea');
      assert.equal(guest.statusCode, wholeGame ? 401 : 404);
      if (!wholeGame) return;
      const password = await hash('test');
      db.write(tx => insertAccount(tx, 'test', password));
      const session = await api.inject('/session');
      const signIn = await api.inject({ method: 'POST', url: '/session',
        cookies: { '__Host-scenaria-guest': session.cookies[0]!.value },
        headers: { origin, 'x-csrf-token': token.parse(session.json()).csrfToken },
        payload: { username: 'test', password: 'test' },
      });
      assert.equal(signIn.statusCode, 200);
      const cookies = { '__Host-scenaria': signIn.cookies[0]!.value };
      const status = await api.inject({ url: '/plan-idea', cookies });
      assert.equal(status.statusCode, 200);
      assert.equal((await api.inject({ method: 'POST', url: '/plan-idea', cookies, payload: {} })).statusCode, 403);
      const headers = { origin, 'x-csrf-token': token.parse(signIn.json()).csrfToken };
      const reply = await api.inject({ method: 'POST', url: '/plan-idea', cookies, headers, payload: {} });
      assert.equal(reply.statusCode, 400);
      const math = Array.from({ length: 64 }, (_, index) => ({ id: `math.${index}`, name: '星'.repeat(230) + index }));
      const large = await api.inject({ method: 'POST', url: '/plan-idea', cookies, headers,
        payload: { ...initial, idea: '海'.repeat(2000), symbols: math },
      });
      assert.equal(large.statusCode, 200);
      const planned = z.object({ plan: GamePlan }).parse(large.json()).plan;
      assert.deepEqual(planned.symbols, math);
      assert.equal(planned.idea, '海'.repeat(2000));
    });
  }
});

function standIns(ask: PlanSources['subscription']['ask']): PlanSources {
  return {
    subscription: { ask, enabled: true, model: 'subscription-test', installed: () => true },
    openrouter: { model: 'router-test', estimatedCostUsd: 0.001, hasKey: () => false,
      ask: () => { assert.fail('OpenRouter must never be a fallback'); },
    },
  };
}

void test('invalid proposals retry once, retain user fields, and keep plan input out of the command', async () => {
  let attempts = 0;
  const planner = ideaPlanner(standIns(data => {
    const request = z.object({ idea: z.string(), feedback: z.array(z.string()).optional() }).parse(JSON.parse(data));
    assert.equal(request.idea, idea);
    attempts++;
    assert.deepEqual(request.feedback, attempts === 1 ? undefined : [
      'colors: expected one text string naming three colors.',
      'host: expected a nonblank text string of at most 240 characters.',
    ]);
    return Promise.resolve(attempts === 1
      ? JSON.stringify({ ...proposal, colors: ['Red', 'Blue', 'Yellow'], host: null })
      : JSON.stringify(proposal));
  }));
  const original = await planner.plan(IdeaRequest.parse(initial), signal);
  assert.equal(attempts, 2);
  assert.equal(original.plan.windows, 'columns');
  assert.equal(original.plan.bonusLook, false);
  assert.equal(original.plan.idea, idea);
  const current = { ...original.plan, title: 'My title' };
  const changed = ideaPlanner(standIns(() => Promise.resolve(JSON.stringify({
    ...art, title: 'Replace my title', frame: 'Bamboo surround', symbols: null,
    conceptSymbols: current.conceptSymbols,
  }))));
  const updated = await changed.plan(IdeaRequest.parse({
    ...initial, plan: current, userFields: ['title'], suggestAgain: 'frame',
  }), signal);
  assert.deepEqual(updated.plan, { ...current, frame: 'Bamboo surround' });
  let failures = 0;
  await assert.rejects(ideaPlanner(standIns(() => { failures++; return Promise.resolve('{}'); }))
    .plan(IdeaRequest.parse(initial), signal), { message: 'bad_reply' });
  assert.equal(failures, 2);
  assert.equal(IdeaRequest.safeParse({ ...initial, idea: '' }).success, false);
  assert.equal(IdeaRequest.safeParse({ ...initial, idea: 'a'.repeat(2001) }).success, false);
});

void test('one request runs at a time and only the explicitly selected source runs', async () => {
  const ready = Promise.withResolvers<string>();
  const planner = ideaPlanner(standIns(() => ready.promise));
  const pending = planner.plan(IdeaRequest.parse(initial), signal);
  await assert.rejects(planner.plan(IdeaRequest.parse(initial), signal), { message: 'busy' });
  ready.resolve(JSON.stringify(proposal));
  await pending;
});

void test('one complete JSON fence is accepted and surrounding prose or extra fences are refused', () => {
  const input = IdeaRequest.parse(initial);
  const json = JSON.stringify(proposal);
  const fence = '```';
  const wrapped = fence + 'json\r\n' + json + '\r\n' + fence;
  for (const accepted of [wrapped, fence + '\n' + json + '\n' + fence]) {
    const result = readProposal(input, accepted);
    assert.ok(!Array.isArray(result));
    assert.equal(result.plan.title, 'Ocean');
  }
  for (const bad of ['Here is the reply:\n' + wrapped, wrapped + '\nEnjoy', wrapped + '\n' + wrapped,
    wrapped.slice(0, -1), fence + 'json\n{}\n' + fence]) {
    assert.ok(Array.isArray(readProposal(input, bad)));
  }
});

void test('the model-facing example satisfies the strict proposal contract', () => {
  const example = /Example reply for "([^"]+)":\n(\{[\s\S]+\})$/.exec(rules);
  assert.ok(example?.[1] && example[2]);
  const result = readProposal(IdeaRequest.parse({ ...initial, idea: example[1] }), example[2]);
  assert.ok(!Array.isArray(result));
  assert.equal(result.plan.colors, 'Cobalt, coral and spring green');
  assert.match(result.plan.frame ?? '', /^(?:surround\b)|(?:\bsurround)$/);
  assert.equal(result.plan.symbols.length, 10);
  assert.equal(result.plan.conceptSymbols?.length, 6);
  assert.equal(result.changes[0]?.original, 'on a floating pincushion');
});

void test('semantic retry feedback lists all independently invalid fields together', () => {
  const input = IdeaRequest.parse({ ...initial, symbols: [{ id: 'math-symbol', name: 'Gold shell' }] });
  assert.deepEqual(readProposal(input, JSON.stringify({
    ...proposal, conceptSymbols: ['unknown-id'],
    changes: [{ field: 'host', original: 'not part of the idea', reason: 'Reason' }],
  })), [
    'symbols: expected null because givenSymbols is present.',
    'conceptSymbols: expected one to six distinct IDs from givenSymbols.',
    'changes.original: expected an exact excerpt from idea, or an exact supplied symbol name for conceptSymbols.',
  ]);
});

void test('suggesting symbols again replaces generated IDs and their dependent selection', () => {
  const initialPlan = readProposal(IdeaRequest.parse(initial), JSON.stringify(proposal));
  assert.ok(!Array.isArray(initialPlan));
  const oldSymbols = Array.from({ length: 11 }, (_, index) => ({ id: `old-${index}`, name: `Old symbol ${index}` }));
  const plan = { ...initialPlan.plan, symbols: oldSymbols, conceptSymbols: ['old-10'] };
  const request = { ...initial, plan, suggestAgain: 'symbols' };
  assert.equal(IdeaRequest.safeParse({ ...request, symbols: oldSymbols }).success, false);
  assert.equal(IdeaRequest.safeParse({ ...request, userFields: ['conceptSymbols'] }).success, false);
  const changes = [{ field: 'conceptSymbols', original: idea, reason: 'The replacement symbols need a new selection.' }];
  const result = readProposal(IdeaRequest.parse(request), JSON.stringify({ ...proposal, title: 'Other title', changes }));
  assert.ok(!Array.isArray(result));
  assert.equal(result.plan.title, plan.title);
  assert.equal(result.plan.symbols[0]?.id, 'symbol-1-gold-shell');
  assert.deepEqual(result.plan.conceptSymbols, result.plan.symbols.slice(0, 6).map(symbol => symbol.id));
  assert.deepEqual(result.changes, changes);
});

void test('locking concept symbols preserves the symbol list and filters proposed changes to it', () => {
  const initialPlan = readProposal(IdeaRequest.parse(initial), JSON.stringify(proposal));
  assert.ok(!Array.isArray(initialPlan));
  const plan = initialPlan.plan;
  const input = IdeaRequest.parse({ ...initial, plan, userFields: ['conceptSymbols'] });
  const result = readProposal(input, JSON.stringify({
    ...proposal, symbols: null, conceptSymbols: plan.conceptSymbols,
    changes: [{ field: 'symbols', original: idea, reason: 'Use a different symbol list.' }],
  }));
  assert.ok(!Array.isArray(result));
  assert.deepEqual(result.plan.symbols, plan.symbols);
  assert.deepEqual(result.plan.conceptSymbols, plan.conceptSymbols);
  assert.deepEqual(result.changes, []);
});

void test('subscription planning advertises Neon by default', () => {
  assert.equal(ideaPlanner().status().subscription.model, 'gemini-4-neon-low');
  assert.equal(ideaPlanner().status().openrouter.model, 'openai/gpt-6.1-terra');
});

void test('subscription diagnostics keep the natural exit when descendants still need stopping', () => {
  assert.equal(subscriptionProcessEnd({ pid: 42, exitCode: 0, signalCode: null }, true), 'exited');
  assert.equal(subscriptionProcessEnd({ pid: 42, exitCode: null, signalCode: 'SIGKILL' }, true), 'killed');
});

void test('OpenRouter stand-in observes only explicit calls and returns fixed failure codes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-router-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'key');
  const key = 'sk-or-v1-' + 'b'.repeat(64);
  let status = 200;
  let requests = 0;
  const server: typeof fetch = (_url, options) => {
    requests++;
    assert.equal(options?.redirect, 'error');
    assert.equal(new Headers(options?.headers).get('Authorization'), `Bearer ${key}`);
    const body = options?.body;
    assert.ok(typeof body === 'string');
    assert.equal(body.includes(key), false);
    if (status !== 200) return Promise.resolve(new Response(key, { status }));
    return Promise.resolve(Response.json({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(proposal) } }] }));
  };
  const openrouter = openRouterPlanSource(path, 'test-model', 0.001, server);
  const planner = ideaPlanner({ ...standIns(() => { assert.fail('subscription must never be a fallback'); }), openrouter });
  const input = IdeaRequest.parse({ ...initial, source: 'openrouter' });
  await assert.rejects(planner.plan(input, signal), { message: 'no_key' });
  assert.equal(requests, 0);
  await writeFile(path, key, { mode: 0o600 });
  assert.equal(JSON.stringify(planner.status()).includes(key), false);
  assert.equal((await planner.plan(input, signal)).plan.title, 'Ocean');
  for (const [code, message] of [[401, 'key_refused'], [402, 'no_credit'], [429, 'busy'], [404, 'model_missing'], [504, 'timeout']] as const) {
    status = code;
    await assert.rejects(planner.plan(input, signal), { message });
  }
  await rm(path);
  assert.equal(planner.status().openrouter.hasKey, false);
});

void test('OpenRouter propagates cancellation to an in-flight request', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-router-abort-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, 'key');
  await writeFile(path, 'sk-or-v1-' + 'b'.repeat(64), { mode: 0o600 });
  const stop = new AbortController();
  const openrouter = openRouterPlanSource(path, 'test-model', 0.001, (_url, options) =>
    new Promise((_resolve, reject) => {
      assert.ok(options?.signal);
      const requestSignal = options.signal;
      requestSignal.addEventListener('abort', () => reject(new DOMException('Request aborted', 'AbortError')), { once: true });
    }));
  const planner = ideaPlanner({ ...standIns(() => { assert.fail('subscription must never be a fallback'); }), openrouter });
  const pending = planner.plan(IdeaRequest.parse({ ...initial, source: 'openrouter' }), stop.signal);
  stop.abort();
  await assert.rejects(pending, { message: 'timeout' });
});

void test('plan-key rejects an invalid key and overwrite, creates a private file, and removes it', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-key-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('../tools/plan-key.ts', import.meta.url));
  const key = 'sk-or-v1-' + 'a'.repeat(64);
  const path = join(directory, 'plan-idea.openrouter.key');
  const command = (action: string, input = '') => spawnSync(process.execPath, [script, action, join(directory, 'test.sqlite')], {
    input, encoding: 'utf8', windowsHide: true,
  });
  assert.equal(command('set', 'invalid').status, 1);
  assert.equal(existsSync(path), false);
  const created = command('set', key);
  assert.equal(created.status, 0);
  assert.equal(created.stdout, '');
  const overwrite = command('set', key);
  assert.equal(overwrite.status, 1);
  assert.equal(overwrite.stderr.includes(key), false);
  assert.equal(await readFile(path, 'utf8'), key + '\n');
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.equal(command('remove').status, 0);
  assert.equal(existsSync(path), false);
});

void test('subscription uses a private workspace, sends after journaling, and cleans only its own conversation', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-cli-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const journal = join(directory, 'notes');
  const fixture = new URL('./fixtures/plan-cli.mjs', import.meta.url);
  const commandArgs = [fileURLToPath(fixture), directory];
  const config = {
    command: process.execPath, commandArgs, enabled: true, model: 'gemini-test', journal, account: directory,
  };
  const source = subscriptionPlanSource(config);
  const before = '22222222-2222-4222-8222-222222222222';
  await writeFile(join(directory, 'reply'), JSON.stringify(proposal));
  const planner = ideaPlanner({ ...standIns(() => { assert.fail('unused stand-in'); }), subscription: source });
  const input = IdeaRequest.parse(initial);
  for (const [settings, message] of [
    [{ enabled: false }, 'disabled'], [{ command: join(directory, 'missing.exe') }, 'missing'],
  ] as const) {
    const unavailable = subscriptionPlanSource({ ...config, ...settings });
    await assert.rejects(ideaPlanner({ ...standIns(() => { assert.fail('unused stand-in'); }), subscription: unavailable })
      .plan(input, signal), { message });
  }
  for (const [marker, message] of [['signed-out', 'signed_out'], ['exhausted', 'allowance']] as const) {
    const path = join(directory, marker);
    await writeFile(path, '');
    await assert.rejects(planner.plan(input, signal), { message });
    await rm(path);
  }
  assert.equal((await planner.plan(IdeaRequest.parse(initial), signal)).plan.title, 'Ocean');
  assert.deepEqual(await readdir(journal), []);
  const store = join(directory, '.gemini', 'antigravity-cli', 'conversations');
  assert.deepEqual(await readdir(store), [before + '.db']);
  assert.equal(await readFile(join(store, before + '.db'), 'utf8'), 'untouched');

  const owned = '11111111-1111-4111-8111-111111111111';
  const formerProcess = spawn(process.execPath, ['-e', ''], { windowsHide: true, stdio: 'ignore' });
  await once(formerProcess, 'exit');
  await writeFile(join(store, owned + '.db'), 'synthetic leftover');
  await writeFile(join(journal, owned), String(formerProcess.pid));
  await source.recover();
  assert.deepEqual(await readdir(journal), []);
  assert.deepEqual(await readdir(store), [before + '.db']);

  await writeFile(join(directory, 'hang'), '');
  const stop = new AbortController();
  t.after(() => stop.abort());
  const pending = assert.rejects(planner.plan(IdeaRequest.parse(initial), stop.signal), { message: 'timeout' });
  const pidsPath = join(directory, 'pids');
  for (let i = 0; i < 100 && !existsSync(pidsPath); i++) await delay(25);
  const pids = z.array(z.int().positive()).length(2).parse(JSON.parse(await readFile(pidsPath, 'utf8')));
  stop.abort();
  await pending;
  for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  assert.deepEqual(await readdir(journal), []);
  assert.deepEqual(await readdir(store), [before + '.db']);
});

void test('a killed allowance probe reports a timeout and safe process diagnostics', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-probe-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const commandArgs = [fileURLToPath(new URL('./fixtures/plan-cli.mjs', import.meta.url)), directory];
  const trace: SubscriptionTrace[] = [];
  const settings = {
    command: process.execPath, commandArgs, enabled: true, model: 'gemini-test',
    account: directory, journal: join(directory, 'notes'),
    report: (entry: SubscriptionTrace) => { trace.push(entry); },
  };
  const slowSource = subscriptionPlanSource({ ...settings, commandTimeoutMs: 750 });
  const source = subscriptionPlanSource(settings);
  const data = ideaData(IdeaRequest.parse(initial));
  await writeFile(join(directory, 'reply'), JSON.stringify(proposal));
  for (const [marker, message, phase, ended, exitCode, target] of [
    ['slow-probe', 'timeout', 'allowance', 'killed', null, slowSource],
    ['signed-out', 'signed_out', 'allowance', 'exited', 1, source],
    ['exit-before-init', 'failed', 'answer', 'exited', 7, source],
    ['cleanup-fails', 'cleanup', 'cleanup', 'exited', 9, source],
  ] as const) {
    const path = join(directory, marker);
    await writeFile(path, '');
    await assert.rejects(target.ask(data, signal), { message });
    await rm(path);
    const last = trace.at(-1);
    assert.ok(last?.error);
    assert.deepEqual([last.phase, last.ended, last.exitCode], [phase, ended, exitCode]);
    assert.ok(Number.isFinite(Date.parse(last.started)) && last.milliseconds >= 0);
  }
  const probeChild = Number(await readFile(join(directory, 'probe-child'), 'utf8'));
  assert.ok(Number.isInteger(probeChild) && probeChild > 0);
  const processStat = `/proc/${probeChild}/stat`;
  if (process.platform === 'linux') {
    const state = await readFile(processStat, 'utf8').catch((error: unknown) => {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (state !== undefined) assert.match(state, /\) Z /);
  } else {
    assert.throws(() => process.kill(probeChild, 0), { code: 'ESRCH' });
  }
  assert.equal(z.object({ title: z.string() }).parse(JSON.parse(await source.ask(data, signal))).title, 'Ocean');
  assert.deepEqual(await readdir(settings.journal), []);
  for (const marker of ['large-probe', 'malformed-probe', ...(process.platform === 'win32' ? [] : ['interrupted-probe'])]) {
    const path = join(directory, marker);
    await writeFile(path, '');
    await assert.rejects(source.ask(data, signal), { message: 'failed' });
    await rm(path);
    if (marker === 'interrupted-probe') assert.equal(trace.at(-1)?.ended, 'killed');
    if (marker === 'large-probe') {
      const last = trace.at(-1);
      assert.equal(last?.error, 'Command exceeded its output limit');
      assert.ok(last.ended === 'killed' || last.ended === 'exited');
    }
  }
  const absent = subscriptionPlanSource({ ...settings, command: join(directory, 'missing.exe') });
  await assert.rejects(absent.ask(data, signal), { message: 'missing' });
  assert.equal(trace.at(-1)?.ended, 'never_started');
  assert.match(trace.find(({ phase }) => phase === 'answer')?.inputSha256 ?? '', /^[a-f0-9]{64}$/);
  if (process.platform !== 'win32') {
    const link = join(directory, 'agy');
    await symlink(process.execPath, link);
    const linked = subscriptionPlanSource({ ...settings, command: link });
    assert.equal(linked.installed(), true);
    await linked.ask(data, signal);
    const nonExecutable = join(directory, 'non-executable');
    await writeFile(nonExecutable, '', { mode: 0o600 });
    const unavailable = subscriptionPlanSource({ ...settings, command: nonExecutable });
    assert.equal(unavailable.installed(), false);
    await assert.rejects(unavailable.ask(data, signal), { message: 'missing' });
  }
});

void test('Slice 13b: agent rules include shape, autofill is enabled by default, explicit off disables it, and protections hold for both providers', async t => {
  // 0. Default rules include shape rule, symbolShapes map, keys, and protection; explicit autofillShapes: false omits them
  assert.match(rules, /\*\*The shape of a symbol \(`shape`\), from Slice 13b:\*\*/);
  assert.match(rules, /symbolShapes/);
  assert.match(rules, /by symbol `id` when `givenSymbols` is present, or by exact generated symbol `name`/);
  assert.match(rules, /userShapes/);
  const disabledRules = rulesFor({ autofillShapes: false });
  assert.equal(disabledRules.includes('symbolShapes'), false);
  assert.equal(disabledRules.includes('The shape of a symbol'), false);

  // 0b. Real OpenRouter and subscription paths receive default (enabled) vs explicit-off instructions without real calls
  const tmpDir = await mkdtemp(join(tmpdir(), 'scenaria-13b-paths-'));
  t.after(async () => { await rm(tmpDir, { recursive: true, force: true }); });
  const keyPath = join(tmpDir, 'or-key');
  await writeFile(keyPath, 'sk-or-v1-' + 'a'.repeat(64), { mode: 0o600 });
  let capturedSystemPrompt = '';
  const mockFetch = ((_url: string | URL | Request, init?: RequestInit) => {
    const rawBody = typeof init?.body === 'string' ? init.body : '{}';
    const body = z.object({ messages: z.array(z.object({ role: z.string(), content: z.string() })) })
      .parse(JSON.parse(rawBody));
    capturedSystemPrompt = body.messages[0]?.content ?? '';
    return Promise.resolve(new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(proposal) } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
  }) as typeof fetch;
  await openRouterPlanSource(keyPath, 'openai/gpt-6.1-terra', 0.001, mockFetch).ask(ideaData(IdeaRequest.parse(initial)), signal);
  assert.equal(capturedSystemPrompt, rules);
  await openRouterPlanSource(keyPath, 'openai/gpt-6.1-terra', 0.001, mockFetch, { autofillShapes: false }).ask(
    ideaData(IdeaRequest.parse(initial), undefined, { autofillShapes: false }),
    signal,
  );
  assert.equal(capturedSystemPrompt, disabledRules);
  assert.match(buildAgentInstructions(), /symbolShapes/);
  assert.equal(buildAgentInstructions({ autofillShapes: false }).includes('symbolShapes'), false);

  // 1. Explicit autofillShapes: false ignores symbolShapes in reply
  const offResult = readProposal(IdeaRequest.parse(initial), JSON.stringify({
    ...proposal,
    symbolShapes: { [symbols[0]!]: 'a wide spiral shell' },
  }), { autofillShapes: false });
  assert.ok(!Array.isArray(offResult));
  assert.equal(offResult.plan.symbols[0]?.shape, undefined);

  // 2. Default (autofill enabled) fills shape by name for agent symbols
  const onResult = readProposal(IdeaRequest.parse(initial), JSON.stringify({
    ...proposal,
    symbolShapes: { [symbols[0]!]: 'a wide spiral shell' },
  }));
  assert.ok(!Array.isArray(onResult));
  assert.equal(onResult.plan.symbols[0]?.shape, 'a wide spiral shell');
  assert.equal(onResult.plan.symbols[1]?.shape, undefined);

  // 3. User-supplied symbols: filled by ID, preserving user-written shape and userShapes (removed shape)
  const userList = [
    { id: 's1', name: 'gold ingot', shape: 'a heavy bar' },
    { id: 's2', name: 'red bow' }, // removed by user -> in userShapes
    { id: 's3', name: 'brass horn' },
  ];
  const userReq = IdeaRequest.parse({ ...initial, symbols: userList, userShapes: ['s1', 's2'] });
  const userReply = readProposal(userReq, JSON.stringify({
    ...art,
    symbols: null,
    conceptSymbols: ['s1', 's2', 's3'],
    symbolShapes: {
      s1: 'should not overwrite',
      s2: 'should stay removed',
      s3: 'a curved tube',
    },
  }), { autofillShapes: true });
  assert.ok(!Array.isArray(userReply));
  assert.equal(userReply.plan.symbols.find(s => s.id === 's1')?.shape, 'a heavy bar');
  assert.equal(userReply.plan.symbols.find(s => s.id === 's2')?.shape, undefined);
  assert.equal(userReply.plan.symbols.find(s => s.id === 's3')?.shape, 'a curved tube');

  // 4. Targeted validation retry on unknown symbol, >120 chars, and disallowed punctuation
  let attempts = 0;
  let capturedFeedback: string[] | undefined;
  const candidatePlanner = ideaPlanner(standIns(data => {
    attempts++;
    const parsed = z.object({ feedback: z.array(z.string()).optional() }).parse(JSON.parse(data));
    capturedFeedback = parsed.feedback;
    if (attempts === 1) {
      return Promise.resolve(JSON.stringify({
        ...proposal,
        symbolShapes: {
          'nonexistent-thing': 'a round ball',
          [symbols[0]!]: 'too, many, commas',
          [symbols[1]!]: 'a'.repeat(121),
        },
      }));
    }
    return Promise.resolve(JSON.stringify({
      ...proposal,
      symbolShapes: { [symbols[0]!]: 'a wide spiral shell' },
    }));
  }), undefined);
  const retried = await candidatePlanner.plan(IdeaRequest.parse(initial), signal);
  assert.equal(attempts, 2);
  assert.ok(capturedFeedback?.some(f => f.includes('nonexistent-thing')));
  assert.ok(capturedFeedback?.some(f => f.includes(symbols[0]!)));
  assert.ok(capturedFeedback?.some(f => f.includes(symbols[1]!)));
  assert.equal(retried.plan.symbols[0]?.shape, 'a wide spiral shell');

  // 5. userFields: ['symbols'] and suggestAgain: 'frame' preserve symbols and shapes
  const lockedSymbolsReq = IdeaRequest.parse({
    ...initial,
    plan: onResult.plan,
    userFields: ['symbols'],
  });
  const lockedRes = readProposal(lockedSymbolsReq, JSON.stringify({
    ...art,
    frame: 'carved coral surround',
    symbols: null,
    conceptSymbols: onResult.plan.symbols.slice(0, 6).map(s => s.id),
    symbolShapes: { [onResult.plan.symbols[1]!.id]: 'should not be added' },
  }), { autofillShapes: true });
  assert.ok(!Array.isArray(lockedRes));
  assert.equal(lockedRes.plan.symbols[0]?.shape, 'a wide spiral shell');
  assert.equal(lockedRes.plan.symbols[1]?.shape, undefined);

  const suggestFrameReq = IdeaRequest.parse({
    ...initial,
    plan: onResult.plan,
    suggestAgain: 'frame',
  });
  const suggestFrameRes = readProposal(suggestFrameReq, JSON.stringify({
    ...art,
    frame: 'carved coral surround',
    symbols: null,
    conceptSymbols: onResult.plan.symbols.slice(0, 6).map(s => s.id),
    symbolShapes: { [onResult.plan.symbols[1]!.id]: 'should not be added' },
  }), { autofillShapes: true });
  assert.ok(!Array.isArray(suggestFrameRes));
  assert.equal(suggestFrameRes.plan.frame, 'carved coral surround');
  assert.equal(suggestFrameRes.plan.symbols[0]?.shape, 'a wide spiral shell');
  assert.equal(suggestFrameRes.plan.symbols[1]?.shape, undefined);

  // 6. suggestAgain: 'symbols' is refused while userShapes names one, and otherwise replaces names + shapes
  assert.equal(IdeaRequest.safeParse({
    ...initial,
    plan: onResult.plan,
    userShapes: [onResult.plan.symbols[0].id],
    suggestAgain: 'symbols',
  }).success, false);
  const newNames = symbols.map(s => `new ${s}`);
  const suggestSymsRes = readProposal(IdeaRequest.parse({
    ...initial,
    plan: onResult.plan,
    suggestAgain: 'symbols',
  }), JSON.stringify({
    ...art,
    symbols: newNames,
    conceptSymbols: newNames.slice(0, 6),
    symbolShapes: { [newNames[2]!]: 'a tall tapered bottle' },
  }), { autofillShapes: true });
  assert.ok(!Array.isArray(suggestSymsRes));
  assert.equal(suggestSymsRes.plan.symbols[0]?.name, newNames[0]);
  assert.equal(suggestSymsRes.plan.symbols[0]?.shape, undefined);
  assert.equal(suggestSymsRes.plan.symbols[2]?.shape, 'a tall tapered bottle');

  // 7. Ordinary replan with userShapes alone (no suggestAgain, no userFields) preserves plan.symbols, user-edited shapes, and removed shapes
  const planWithUserRemoved = {
    ...onResult.plan,
    symbols: onResult.plan.symbols.map((s, idx) => idx === 1 ? { id: s.id, name: s.name } : s),
  };
  const ordinaryReplanReq = IdeaRequest.parse({
    ...initial,
    plan: planWithUserRemoved,
    userShapes: [onResult.plan.symbols[1]!.id],
  });
  const ordinaryReplanRes = readProposal(ordinaryReplanReq, JSON.stringify({
    ...art,
    symbols: null,
    conceptSymbols: planWithUserRemoved.symbols.slice(0, 6).map(s => s.id),
    symbolShapes: {
      [onResult.plan.symbols[0].id]: 'should not overwrite existing shape',
      [onResult.plan.symbols[1]!.id]: 'should stay removed via userShapes',
      [onResult.plan.symbols[2]!.id]: 'a chunky bottle',
    },
  }), { autofillShapes: true });
  assert.ok(!Array.isArray(ordinaryReplanRes));
  assert.equal(ordinaryReplanRes.plan.symbols[0]?.shape, 'a wide spiral shell');
  assert.equal(ordinaryReplanRes.plan.symbols[1]?.shape, undefined);
  assert.equal(ordinaryReplanRes.plan.symbols[2]?.shape, 'a chunky bottle');

  // 8. Conflicting symbols + plan input is refused when plan symbols are protected
  assert.equal(IdeaRequest.safeParse({
    ...initial,
    plan: onResult.plan,
    symbols: [{ id: 'other-1', name: 'Other symbol' }],
    userShapes: [onResult.plan.symbols[0].id],
  }).success, false);

  // 9. Own-key lookup for symbolShapes avoids inherited Object.prototype keys throwing on .trim()
  const protoKeyReq = IdeaRequest.parse({
    ...initial,
    symbols: [{ id: 'toString', name: 'toString' }, { id: 's2', name: 'blue shell' }],
  });
  const protoKeyRes = readProposal(protoKeyReq, JSON.stringify({
    ...art,
    symbols: null,
    conceptSymbols: ['toString', 's2'],
    symbolShapes: { s2: 'a spiral shell' },
  }), { autofillShapes: true });
  assert.ok(!Array.isArray(protoKeyRes));
  assert.equal(protoKeyRes.plan.symbols[0]?.shape, undefined);
  assert.equal(protoKeyRes.plan.symbols[1]?.shape, 'a spiral shell');

  // 10. __proto__ own key in symbolShapes is preserved & validated (both unknown and valid), and non-string shape values get targeted retry feedback
  const unknownProtoFeedback = readProposal(IdeaRequest.parse(initial), JSON.stringify({
    ...proposal,
    symbolShapes: JSON.parse('{"__proto__":"a round coin"}') as unknown,
  }), { autofillShapes: true });
  assert.ok(Array.isArray(unknownProtoFeedback));
  assert.ok(unknownProtoFeedback.some(f => f.includes('__proto__')));

  const validProtoReq = IdeaRequest.parse({
    ...initial,
    symbols: [{ id: '__proto__', name: 'gold ingot' }, { id: 's2', name: 'blue shell' }],
  });
  const validProtoRes = readProposal(validProtoReq, JSON.stringify({
    ...art,
    symbols: null,
    conceptSymbols: ['__proto__', 's2'],
    symbolShapes: JSON.parse('{"__proto__":"a long block with sloping sides"}') as unknown,
  }), { autofillShapes: true });
  assert.ok(!Array.isArray(validProtoRes));
  assert.equal(validProtoRes.plan.symbols[0]?.shape, 'a long block with sloping sides');

  const nonStringShapeFeedback = readProposal(IdeaRequest.parse(initial), JSON.stringify({
    ...proposal,
    symbolShapes: { [symbols[0]!]: 123 },
  }), { autofillShapes: true });
  assert.ok(Array.isArray(nonStringShapeFeedback));
  assert.ok(nonStringShapeFeedback.some(f => f.includes(symbols[0]!)));

  // 11. subscriptionPlanSource hashes resolved instructions (differs when autofillShapes is enabled)
  const subDir = await mkdtemp(join(tmpdir(), 'scenaria-13b-sub-'));
  t.after(async () => { await rm(subDir, { recursive: true, force: true }); });
  const fixture = fileURLToPath(new URL('./fixtures/plan-cli.mjs', import.meta.url));
  await writeFile(join(subDir, 'reply'), JSON.stringify(proposal));
  const constantInput = ideaData(IdeaRequest.parse(initial));
  const hashes: string[] = [];
  for (const autofillShapes of [false, true]) {
    const traces: SubscriptionTrace[] = [];
    const src = subscriptionPlanSource({
      command: process.execPath,
      commandArgs: [fixture, subDir],
      enabled: true,
      model: 'gemini-test',
      journal: join(subDir, 'notes'),
      account: subDir,
      autofillShapes,
      report: trace => { traces.push(trace); },
    });
    await src.ask(constantInput, signal);
    const answerSha = traces.find(tr => tr.phase === 'answer')?.inputSha256;
    assert.ok(answerSha);
    hashes.push(answerSha);
  }
  assert.notEqual(hashes[0], hashes[1]);
});

void test('subscription accepts exact 1.6.4 and 1.6.5 and rejects unverified versions before allowance or plan', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-version-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const fixture = fileURLToPath(new URL('./fixtures/plan-cli.mjs', import.meta.url));
  const data = ideaData(IdeaRequest.parse(initial));
  await writeFile(join(directory, 'reply'), JSON.stringify(proposal));

  for (const version of ['1.6.4', '1.6.5']) {
    const phases: string[] = [];
    await writeFile(join(directory, 'version'), version);
    const source = subscriptionPlanSource({
      command: process.execPath,
      commandArgs: [fixture, directory],
      enabled: true,
      model: 'gemini-test',
      journal: join(directory, 'notes'),
      account: directory,
      report: entry => { phases.push(entry.phase); },
    });
    const reply = z.object({ title: z.string() }).parse(JSON.parse(await source.ask(data, signal)));
    assert.equal(reply.title, 'Ocean');
    assert.deepEqual(phases, ['version', 'allowance', 'answer', 'cleanup']);
  }

  for (const badVersion of ['1.6.3', '1.6.6', '1.6.50', '1.6.5-rc1', '2.0.0']) {
    const phases: string[] = [];
    await writeFile(join(directory, 'version'), badVersion);
    const source = subscriptionPlanSource({
      command: process.execPath,
      commandArgs: [fixture, directory],
      enabled: true,
      model: 'gemini-test',
      journal: join(directory, 'notes'),
      account: directory,
      report: entry => { phases.push(entry.phase); },
    });
    await assert.rejects(source.ask(data, signal), { message: 'disabled' });
    assert.deepEqual(phases, ['version']);
  }
});

void test('subscription slow-probe reports timeout even under forced GC', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'scenaria-gc-timeout-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'slow-probe'), '');
  await writeFile(join(directory, 'reply'), JSON.stringify(proposal));
  const fixtureUrl = new URL('./fixtures/plan-cli.mjs', import.meta.url);
  const subUrl = new URL('../../../libs/scenaria/planning/subscription.ts', import.meta.url);
  const script = `
    import assert from 'node:assert/strict';
    import { subscriptionPlanSource } from ${JSON.stringify(subUrl.href)};
    const traces = [];
    const source = subscriptionPlanSource({
      command: process.execPath,
      commandArgs: [${JSON.stringify(fileURLToPath(fixtureUrl))}, ${JSON.stringify(directory)}],
      enabled: true,
      model: 'gemini-test',
      journal: ${JSON.stringify(join(directory, 'notes'))},
      account: ${JSON.stringify(directory)},
      commandTimeoutMs: 1500,
      report: entry => traces.push(entry),
    });
    const timer = setInterval(() => global.gc(), 50);
    try {
      await source.ask('{"idea":"test"}', new AbortController().signal);
      process.exit(2);
    } catch (error) {
      assert.ok(error instanceof Error && error.message === 'timeout', String(error));
      assert.equal(traces.length, 2, JSON.stringify(traces));
      assert.deepEqual(
        [traces[0]?.phase, traces[0]?.ended, traces[0]?.exitCode],
        ['version', 'exited', 0],
      );
      assert.deepEqual(
        [traces[1]?.phase, traces[1]?.ended, traces[1]?.error],
        ['allowance', 'killed', 'Command timed out'],
      );
    } finally {
      clearInterval(timer);
    }
  `;
  const run = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '-e', script], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15_000,
  });
  assert.equal(run.status, 0, run.stderr);
});
