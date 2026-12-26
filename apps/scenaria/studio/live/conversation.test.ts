import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ComparisonReceipt, JobSnapshot } from '../../../../libs/scenaria/contracts/index.ts';
import { projectConversation } from './conversation.ts';
import { scene } from '../../../../libs/scenaria/testing/index.ts';
import { moodier, oxblood, tightCrop, workbenchPage, workbenchStory } from '../../tests/workbench-fixture.ts';

type ChatEntry = JobSnapshot['chat']['entries'][number];

const opening = (sequence: number, jobId: string): ChatEntry => ({
  sequence, jobId, requestId: jobId, attempt: 1, comparisonId: 'pair',
  message: { kind: 'prompt', prompt: 'Same request', elementId: 'left' },
});
const receipt: ComparisonReceipt = {
  request: { actionId: 'pair', elementId: 'left', variantId: 'left-1', revisionId: 'revision', intent: 'appearance',
    prompt: 'Same request' },
  members: [
    { jobId: 'control', requestId: 'control', workflow: { id: 'flux-control', version: 'v1' } },
    { jobId: 'kontext', requestId: 'kontext', workflow: { id: 'flux-kontext', version: 'v1' } },
  ],
};

test('one receipt key survives paging across adjacent openings', () => {
  const jobs: JobSnapshot['jobs'] = receipt.members.map(({ jobId, requestId }) => ({
    id: jobId, requestId, comparisonId: 'pair', state: 'queued', progress: 0, warning: null,
    pauseRequested: false, attempt: 1, result: null,
  }));
  const later: ChatEntry[] = Array.from({ length: 49 }, (_, i) => ({
    sequence: 10 + i * 2, jobId: 'other', requestId: 'other', attempt: 1,
    message: i === 0 ? { kind: 'prompt', prompt: 'Same request' } : { kind: 'summary', text: 'Update' },
  }));
  const history = [opening(2, 'control'), opening(3, 'kontext'), ...later];
  const chat = workbenchPage(history);
  assert.equal(chat.before, 3);
  const snapshot: JobSnapshot = { projectId: 'project', jobs, comparisons: [receipt], chat, cursor: 107 };
  const latest = projectConversation(snapshot, [chat], scene());
  const paged = projectConversation(snapshot, [chat, workbenchPage(history, chat.before!)], scene());
  const hidden = projectConversation(snapshot, [{ entries: later, before: 10 }], scene());
  assert.equal(latest.entries.length, 50);
  assert.equal(paged.entries.length, 50);
  assert.equal(paged.entries[1]?.key, 'entry:10');
  assert.equal(latest.entries[0]?.sequence, 3);
  assert.equal(paged.entries[2]?.phase, undefined);
  assert.equal(paged.entries[0]?.sequence, 2);
  assert.equal(paged.entries[0]?.key, 'comparison:pair');
  assert.equal(latest.entries[0]?.key, paged.entries[0]?.key);
  assert.equal(hidden.earlierComparisons.label, 'Earlier comparisons');
  assert.equal(hidden.earlierComparisons.comparisons[0]?.key, paged.entries[0]?.key);
  assert.deepEqual(paged.comparisons.get('pair')?.methods.map(method => method.member.jobId), ['control', 'kontext']);
  assert.equal(chat.before, 3);
  assert.equal(chat.entries[0]?.jobId, 'kontext');
});

test('projects the 66-entry Workbench story under strict cursor paging', () => {
  const fixture = workbenchStory();
  const { snapshot, scene: document } = fixture;
  const latest = snapshot.chat;
  assert.equal(fixture.rows.length, 70);
  assert.equal(latest.entries.length, 50);
  assert.equal(latest.before, 21);
  const earlier = fixture.history(latest.before!);
  assert.equal(earlier.entries.length, 20);
  assert.equal(earlier.entries.at(-1)?.sequence, 20);
  assert.equal(earlier.before, null);
  assert.deepEqual(fixture.history(1), { entries: [], before: null });
  const projected = projectConversation(snapshot, [latest, earlier, latest], document);
  const initial = projectConversation(snapshot, [latest], document);
  assert.equal(projected.entries.length, 66);
  assert.equal(initial.entries.some(e => e.kind === 'entry' && e.entry.message.kind === 'prompt'
    && e.entry.message.prompt === moodier), false);
  assert.equal(projected.entries.some(e => e.kind === 'entry' && e.entry.message.kind === 'prompt'
    && e.entry.message.prompt === moodier && e.phase === 'concept'), true);
  assert.deepEqual(projected.entries.filter(e => e.kind === 'comparison').map(e => [
    e.key, e.comparison.receipt.request.elementId, e.comparison.receipt.request.prompt,
  ]), [
    ['comparison:comparison-1', 'left', oxblood],
    ['comparison:comparison-2', 'urn', 'Give the urn a weathered bronze finish with patches of green patina.'],
    ['comparison:comparison-3', 'right', 'Paint the right lantern in indigo paper with a jade tassel.'],
    ['comparison:comparison-4', 'sign', 'Turn the title sign into red lacquered wood with brass lettering.'],
  ]);
  assert.equal(initial.comparisons.get('comparison-1')?.receipt.request.prompt, oxblood);
  const groups = [...projected.comparisons.values()];
  assert.deepEqual(groups.map(group => group.original.live), [true, false, true, true]);
  assert.deepEqual(groups.map(group => group.methods.map(method => method.availability)),
    [['ready', 'ready'], ['ready'], ['ready', 'blocked'], ['ready', 'ready']]);
  assert.deepEqual(groups.flatMap(group => group.methods.flatMap(method =>
    method.warnings.map(warning => [method.member.workflow.id, warning.message.text]))),
  [['flux-kontext', tightCrop]]);
  assert.deepEqual(groups.flatMap(group => group.methods.filter(method => method.live).map(method => method.member.jobId)),
    ['comparison-2-flux-control']);
  assert.deepEqual(projected.entries.flatMap(e =>
    e.kind === 'entry' && e.entry.message.kind === 'issue' ? [e.entry.message.text] : []),
  ['Soft edge on the tassel', 'Lettering clipped at the right edge']);
  assert.deepEqual(projected.entries.map(e => e.phase), [
    ...Array(6).fill('concept'), ...Array(13).fill('build'), ...Array(47).fill('redesign'),
  ]);
  assert.equal(fixture.candidates.size, 7);
  assert.equal(fixture.candidates.get('comparison-2-flux-control-result')?.current, 'comparison-2-flux-control-result');
});

test('candidate responses match the editor guard and the saved urn binding', () => {
  const fixture = workbenchStory();
  const { snapshot, scene: document, candidates } = fixture;
  for (const receipt of snapshot.comparisons!) {
    const { elementId, variantId: original } = receipt.request;
    const target = document.hierarchy.elements.find(e => e.id === elementId);
    assert.ok(target && 'variantId' in target);
    for (const { jobId } of receipt.members) {
      const job = snapshot.jobs.find(j => j.id === jobId);
      if (job?.result?.kind !== 'candidate') continue;
      const resultId = job.result.variantId;
      const item = candidates.get(resultId);
      assert.equal(item?.variantId, original, 'Compare must receive the receipt Original as its base');
      assert.equal(item.artwork.variant.id, resultId);
      assert.equal(item.artwork.variant.assetId, target.assetId);
      assert.equal(item.elementId, elementId);
      assert.equal(item.jobId, jobId);
      assert.equal(item.current, target.variantId);
      assert.equal(item.currentRevision, document.revisionId);
      assert.equal(item.superseded, false);
    }
  }
  const soften = candidates.get('urn-shadow-variant');
  assert.equal(soften?.variantId, 'urn-1');
  assert.equal(soften.artwork.variant.id, 'urn-shadow-variant');
  assert.equal(soften.current, 'comparison-2-flux-control-result');
  assert.equal(soften.superseded, true);
});

test('joins warning and activity by job and derives view and live independently across snapshots', () => {
  const { snapshot, scene: document } = workbenchStory();
  const group = snapshot.comparisons![0]!;
  const [control, kontext] = group.members;
  const reviewed = { actionId: group.request.actionId, jobId: kontext!.jobId };
  const warnings = snapshot.comparisonIssues!;
  const withoutWarning = { ...snapshot.chat, entries: snapshot.chat.entries.filter(e => e.message.kind !== 'comparisonIssue') };
  const incomplete = { ...snapshot, jobs: snapshot.jobs.map(job =>
    job.id === control.jobId ? { ...job, state: 'running' as const, result: null } : job).reverse() };
  const earlier = projectConversation(incomplete, [withoutWarning], document, reviewed).comparisons.get(reviewed.actionId)!;
  assert.deepEqual(earlier.methods.map(m => [m.availability, m.viewed, m.live, m.warnings.length]),
    [['running', false, false, 0], ['ready', true, false, 1]]);
  assert.equal(earlier.methods[1]?.warnings[0]?.message.issueId, warnings[0]?.message.issueId);
  assert.deepEqual(earlier.methods[1]?.activity.map(e => e.jobId), [reviewed.jobId]);
  assert.equal(earlier.original.live, true);

  const switched = projectConversation(snapshot, [snapshot.chat], document, { ...reviewed, jobId: control.jobId });
  assert.deepEqual(switched.comparisons.get(reviewed.actionId)?.methods.map(m => [m.viewed, m.live, m.saved]),
    [[true, false, true], [false, false, true]]);

  const variantChanged = structuredClone(document);
  const urn = variantChanged.hierarchy.elements.find(e => e.kind === 'prop' && e.id === 'urn');
  assert.ok(urn?.kind === 'prop');
  urn.variantId = 'urn-shadow-variant';
  const updated = projectConversation(snapshot, [snapshot.chat], variantChanged).comparisons.get('comparison-2')!;
  assert.equal(updated.original.live, false);
  assert.deepEqual(updated.methods.map(m => [m.viewed, m.live, m.saved]), [[false, false, true]]);
});
