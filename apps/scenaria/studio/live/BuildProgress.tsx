import { useState, type ReactNode } from 'react';
import { buildDependencyUnavailable, type ApprovedBreakdown, type JobSnapshot } from '../../../../libs/scenaria/contracts/index.ts';
import { splitStageText, stagePreviews } from '../../../../libs/scenaria/splits/saved.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { Workspace } from '../Workspace.tsx';
import { Painting, type Pictures } from '../home/Artwork.tsx';
import { Frame } from '../home/Frame.tsx';
import type { Concepts } from '../home/http.ts';
import './live.css';

function nextLayer(plan: ApprovedBreakdown, staged: number) {
  // Staged previews are published in worker order: the background, a frame, then the rest as approved.
  const layers = plan.elements.filter(e => 'region' in e);
  const first = layers.filter(e => e.kind === 'background').concat(layers.filter(e => e.kind === 'frame'));
  return first.concat(layers.filter(e => !first.includes(e)))[staged];
}

/** What a project shows from the approval of its plan until its first scene opens. */
export function BuildProgress({ snapshot, current, status, projectInfo, editPlan, chat, pictures, notice }: {
  snapshot: JobSnapshot; current: Concepts['current']; status: ReactNode; projectInfo: (action: ReactNode, includeComparisons?: boolean) => ReactNode;
  editPlan?: ReactNode; chat: ReactNode; pictures: Pictures; notice?: ReactNode;
}) {
  const [preview, inspect] = useState('');
  const plan = current?.frozen.approval;
  const job = current?.job;
  const result = job?.result;
  const layers = result?.kind === 'build' && result.split ? Object.entries(result.split.layers) : [];
  const previews = result?.kind === 'splitStage' ? stagePreviews(result.pictures)
    : (result && 'previews' in result ? result.previews : []).map((id, index) => ({ id,
      name: layers.find(([, layer]) => layer === id)?.[0].replace(/^./, first => first.toUpperCase()) ?? `Preview asset ${index + 1}` }));
  const file = previews.some(({ id }) => id === preview) ? preview : plan?.conceptId;
  const assembled = result?.kind === 'build' || snapshot.jobs.some(job => job.result?.kind === 'build');
  const stopped = !assembled && job && ['blocked', 'failed', 'cancelled'].includes(job.state);
  const summary = stopped ? snapshot.chat.entries.findLast(({ jobId, attempt, message }) =>
    jobId === job.id && attempt === job.attempt && message.kind === 'summary')?.message : undefined;
  const unavailable = summary?.kind === 'summary' && summary.text.startsWith(buildDependencyUnavailable);
  const split = !!current?.frozen.method;
  const layer = !assembled && plan && job?.state === 'blocked' && !unavailable &&
    (result?.kind === 'buildPreview' || (result === null && job.progress > 0))
    ? nextLayer(plan, previews.length) : undefined;
  const heading = (() => {
    if (assembled) return 'Opening scene';
    switch (job?.state) {
      case 'blocked': return 'Build blocked';
      case 'failed': return 'Build failed';
      case 'cancelled': return 'Build cancelled';
      case 'interrupted': return 'Build interrupted';
      case 'paused': return 'Build paused';
      case 'waiting': return 'Waiting for ComfyUI';
      default: return plan ? 'Building scene' : 'Opening scene';
    }
  })();
  return <Frame status={status}>
    <Workspace project={projectInfo(stopped ? null : editPlan, false)} hierarchy={<div className="panel-copy">{plan?.elements.map(e =>
      <p key={e.id}>{e.name}</p>)}</div>} chat={<div className="chat-content">{chat}</div>}
      toolbar={<div className="live-build-status">
        <div role="status">
          <h1>{heading}</h1>
          {unavailable && <p>{buildDependencyUnavailable}</p>}
          {layer && <p>Stopped at {layer.kind[0]!.toUpperCase() + layer.kind.slice(1)} · {layer.name}</p>}
          {result?.kind === 'splitStage' && !stopped && <p>{splitStageText[result.stage]}</p>}
          {split && summary?.kind === 'summary' && <p>{summary.text}</p>}
          {stopped && editPlan && !split && <p>{unavailable
            ? 'Restore the workflow or dependency, then use Edit plan to review and confirm a new build.'
            : 'Use Edit plan to review the plan, then confirm a new build.'}</p>}
        </div>
        {stopped && editPlan}
      </div>}
      canvas={<div className="artboard live-board">
        {file && <Painting key={file} name={file === plan?.conceptId ? 'Approved concept' : 'Asset preview'}
          source={{ ...pictures, id: file }} />}
        {notice}
      </div>}
      inspector={<div className="scene-fields">
        {plan && <Button aria-pressed={file === plan.conceptId} onClick={() => inspect('')}>Approved concept</Button>}
        {previews.map(({ id, name }) => <Button key={id} wrap aria-pressed={file === id} onClick={() => inspect(id)}>{name}</Button>)}
      </div>} />
  </Frame>;
}
