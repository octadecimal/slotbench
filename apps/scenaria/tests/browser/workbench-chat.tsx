import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import '../../studio/workspace.css';
import '../../studio/home/home.css';
import '../../studio/live/live.css';
import { LiveScene } from '../../studio/live/LiveScene.tsx';
import { openProject } from '../../studio/live/session.ts';
import { SceneController } from '../../studio/scene/controller.ts';
import { revisions } from '../../studio/scene/revisions.ts';
import { ComparisonReceipt } from '../../../../libs/scenaria/contracts/index.ts';
import { jobClient } from '../../../../libs/scenaria/job-client/index.ts';
import { workbenchPage, workbenchStory } from '../workbench-fixture.ts';
import { saffronPictures } from '../../studio/tours/pictures.ts';
import { promiseOf } from '../../../../libs/scenaria/testing/async.ts';

const story = workbenchStory();
const project = { projectId: story.scene.projectId, sceneId: story.scene.sceneId, name: 'Saffron Quay' };
const account = { account: { id: 'demo', username: 'Demo' }, csrfToken: 'synthetic' };
const variants = [...story.scene.variants, ...Array.from(story.candidates.values(), item => item.artwork.variant)];
// Raster layers from the approved offline study, rendered by the real scene editor.
const baseFiles = new Map(await saffronPictures());
for (const variant of variants) {
  const { width, height } = variant.crop.output;
  for (const effect of Object.values(variant.effects ?? {})) {
    baseFiles.set(effect, new Uint8Array(width * height * 4));
  }
}
let failEarlier = false;
let pendingEarlier: Promise<void> | undefined;
let releaseEarlier: (() => void) | undefined;
const rows = [...story.rows];
const stop = new AbortController();
const client = {
  ...jobClient(project.projectId, account.csrfToken, stop.signal),
  history: async (before: number) => {
    await pendingEarlier;
    if (failEarlier) {
      failEarlier = false;
      throw new Error('Synthetic history interruption');
    }
    return workbenchPage(rows, before);
  },
  comparisonReadiness: () => promiseOf(() => ({ enabled: false, eligible: [], limit: '' })),
};
const expire = () => stop.abort();
const fixture = openProject({ account, project, client, signal: stop.signal, expire });
const session = { ...fixture.session, api: {
  ...fixture.session.api,
  open: () => promiseOf(() => story.scene),
  // The atlas already holds all variants in both the current and archived scenes.
  compare: revisions(path => fetch(fixture.path + '/scene' + path, { signal: stop.signal })).compare,
} };
const controller = new SceneController(story.scene, session, () => false);
const documentSession = { ...fixture, session, artwork: () => baseFiles,
  image: (id: string) => {
    return promiseOf(() => {
      if (!baseFiles.has(id)) throw new Error('Synthetic artwork is missing: ' + id);
    });
  },
  variant: ({ id }: typeof variants[number]) => {
    return promiseOf(() => {
      if (!baseFiles.has(id)) throw new Error('Synthetic candidate artwork is missing: ' + id);
    });
  },
};
const refresh = async () => {};
function Demo() {
  const standalone = location.pathname === '/';
  const [snapshot, update] = useState<typeof story.snapshot>(() => {
    const state = new URLSearchParams(location.search).get('job');
    if (state === 'missing-layer') return { ...story.snapshot, comparisons: story.snapshot.comparisons!.map((pair, index) =>
      index === 0 ? ComparisonReceipt.parse({ ...pair, request: { ...pair.request, elementId: 'missing-layer' } }) : pair) };
    if (state !== 'interrupted' && state !== 'paused' && state !== 'running' && state !== 'failed' && state !== 'cancelled') return story.snapshot;
    return { ...story.snapshot, jobs: story.snapshot.jobs.map(job => job.id === story.snapshot.comparisons?.[3]?.members[0].jobId
      ? { ...job, state: state, result: null, warning: 'Synthetic interruption' } : job) };
  });
  return <LiveScene {...{ account, project, client, controller, expire, snapshot, refresh }}
    document={documentSession} signal={stop.signal} offline={false} conceptId="harbor-concept"
    info={() => null} status={standalone ? null : <div data-fixture-controls style={{
      display: 'flex', flexWrap: 'wrap', gap: 4, maxWidth: '30vw', maxHeight: 36, overflow: 'auto',
    }}>
      <Button onClick={expire}>End demo session</Button>
      <Button onClick={() => {
        const delay = Promise.withResolvers<void>();
        pendingEarlier = delay.promise;
        releaseEarlier = delay.resolve;
      }}>Hold history</Button>
      <Button onClick={() => { releaseEarlier?.(); pendingEarlier = undefined; }}>Release history</Button>
      <Button onClick={() => {
        const previous = snapshot.comparisons![0]!;
        const actionId = 'incoming-comparison';
        const job = { ...snapshot.jobs[0]!, id: actionId + '-job', requestId: actionId, comparisonId: actionId, state: 'queued' as const, result: null };
        const request = { ...previous.request, intent: 'material', actionId, prompt: 'Incoming comparison prompt' };
        const receipt = ComparisonReceipt.parse({ request, members: [{ ...previous.members[0], jobId: job.id, requestId: actionId }] });
        const sequence = rows.at(-1)!.sequence;
        rows.push({ sequence: sequence + 1, jobId: 'ordinary', requestId: 'ordinary', attempt: 1,
          message: { kind: 'prompt', prompt: 'Separate ordinary prompt' } });
        rows.push({ sequence: sequence + 2, jobId: job.id, requestId: actionId, attempt: 1, comparisonId: actionId,
          message: { kind: 'prompt', prompt: request.prompt } });
        update({ ...snapshot, jobs: [...snapshot.jobs, job], comparisons: [...snapshot.comparisons!, receipt],
          chat: workbenchPage(rows), cursor: sequence + 2 });
      }}>Append a comparison</Button>
      <Button onClick={() => {
        const firstSequence = rows.at(-1)!.sequence + 1;
        const jobs = ['First', 'Second'].map((name, index) => {
          const id = 'refinement-' + name.toLowerCase();
          rows.push({ sequence: firstSequence + index, jobId: id, requestId: id, attempt: 1,
            message: { kind: 'prompt', prompt: name + ' ordinary refinement' } });
          return { ...story.snapshot.jobs[0]!, id, requestId: id, state: 'queued' as const, result: null };
        });
        update({ ...snapshot, jobs: [...snapshot.jobs, ...jobs], chat: workbenchPage(rows), cursor: firstSequence + 1 });
      }}>Queue two refinements</Button>
      <Button onClick={() => {
        update({ ...snapshot, jobs: snapshot.jobs.map(job => {
          if (job.id === 'refinement-first') return { ...job, state: 'failed' };
          if (job.id === 'refinement-second') return { ...job, state: 'completed',
            result: { kind: 'candidate', elementId: 'urn', variantId: 'urn-shadow-variant' } };
          return job;
        }) });
      }}>Finish two refinements</Button>
      <Button onClick={() => {
        const source = rows.find(row => row.message.kind === 'issue')!;
        const sequence = rows.at(-1)!.sequence + 1;
        rows.push({ ...source, sequence, message: {
          kind: 'issue', issueId: 'incoming-background-issue', elementId: 'right',
          text: 'Background worker found a second soft edge on the right lantern tassel.',
        } });
        update({ ...snapshot, chat: workbenchPage(rows), cursor: sequence });
      }}>Append background issue</Button>
      <Button onClick={() => { failEarlier = true; }}>Interrupt history</Button>
      <Button onClick={() => {
        const last = rows.at(-1)!;
        const source = rows.find(row => !row.comparisonId)!;
        for (let i = 1; i <= 55; i++) rows.push({
          sequence: last.sequence + i, jobId: source.jobId, requestId: source.requestId, attempt: source.attempt,
          message: { kind: 'summary', text: 'Reconnected update ' + i },
        });
        update({ ...snapshot, chat: workbenchPage(rows), cursor: rows.at(-1)!.sequence });
      }}>Reconnect with 55 updates</Button>
    </div>} />;
}
createRoot(document.body.appendChild(document.createElement('div'))).render(<Demo />);
