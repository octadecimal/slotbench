import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { buildDependencyUnavailable, type ApprovedBreakdown, type JobSnapshot } from '../../../../libs/scenaria/contracts/index.ts';
import { splitStageText, stagePreviews } from '../../../../libs/scenaria/splits/saved.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { Workspace } from '../Workspace.tsx';
import { Painting } from '../home/Artwork.tsx';
import { Frame, OpenScene } from '../home/Editor.tsx';
import { denied, type Concepts } from '../home/http.ts';
import type { SceneUpdates } from '../home/useProject.ts';
import { SceneController } from '../scene/controller.ts';
import { LiveScene } from './LiveScene.tsx';
import { openProject, type Access } from './session.ts';
import './live.css';

type Props = Access & {
  offline: boolean; refresh: () => Promise<void>; sceneUpdates: SceneUpdates;
  snapshot: JobSnapshot; current: Concepts['current']; status: ReactNode; chat: ReactNode;
  projectInfo: (action: ReactNode, includeComparisons?: boolean) => ReactNode; editPlan: ReactNode;
};

function nextLayer(plan: ApprovedBreakdown, staged: number) {
  // Staged previews are published in worker order: the background, a frame, then the rest as approved.
  const layers = plan.elements.filter(e => 'region' in e);
  const first = layers.filter(e => e.kind === 'background').concat(layers.filter(e => e.kind === 'frame'));
  return first.concat(layers.filter(e => !first.includes(e)))[staged];
}

export function Live(props: Props) {
  const { project, account, client, signal, expire, snapshot, current, status, projectInfo, editPlan, chat } = props;
  const { projectId, sceneId } = project;
  const document = useMemo(() => openProject({ project: { projectId, sceneId, name: project.name },
    account, client, signal, expire }), [projectId, sceneId, project.name, account, client, signal, expire]);
  const [controller, setController] = useState<SceneController>();
  const opened = useContext(OpenScene);
  useLayoutEffect(() => {
    if (!opened || !controller) return;
    opened.current = controller;
    return () => { opened.current = null; };
  }, [controller, opened]);
  const [error, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [preview, inspect] = useState('');
  const opening = useRef<Promise<Awaited<ReturnType<typeof document.initial>>>>(undefined);
  const lastSnapshot = useRef(0);
  const lastRevision = useRef(0);
  // Build progress can reveal the first editable scene. Once open, only
  // revisions and reconnects should pause generation for a scene read.
  const update = controller ? props.sceneUpdates : snapshot;
  useEffect(() => {
    if (controller) {
      const { snapshot: snapshots, revisions } = props.sceneUpdates;
      if (snapshots !== lastSnapshot.current) {
        lastSnapshot.current = snapshots;
        lastRevision.current = revisions.length;
        if (navigator.onLine) document.invalidate();
      } else if (revisions.length > lastRevision.current) {
        const arrived = revisions.slice(lastRevision.current);
        lastRevision.current = revisions.length;
        if (navigator.onLine) arrived.forEach(id => document.invalidate(id));
      }
      return;
    }
    let active = true;
    // Keep one initial read in flight across progress bursts. A stale unbuilt
    // response still needs one fresh read if the first revision arrived meanwhile.
    const shared = !!opening.current;
    const read = opening.current ??= document.initial().finally(() => { opening.current = undefined; });
    void read.then(scene => {
      if (!active || signal.aborted) return;
      fail(false);
      if (scene) setController(new SceneController(scene, document.session, question => window.confirm(question)));
      else if (shared) retry(n => n + 1);
    }, error => {
      if (signal.aborted || !active) return;
      if (denied(error)) expire();
      else fail(true);
    });
    return () => { active = false; };
  }, [document, controller, update, signal, expire, attempt]);

  if (controller) return <LiveScene {...props} controller={controller} document={document}
    info={projectInfo(editPlan, false)} conceptId={current?.frozen.approval.conceptId} />;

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
    <Workspace project={projectInfo(stopped ? null : editPlan)} hierarchy={<div className="panel-copy">{plan?.elements.map(e =>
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
          source={{ url: client.file(file), projectPath: document.path, signal, expire }} />}
        {error && <p role="alert">Scene unavailable. <Button onClick={() => retry(attempt + 1)}>Try again</Button></p>}
      </div>}
      inspector={<div className="scene-fields">
        {plan && <Button aria-pressed={file === plan.conceptId} onClick={() => inspect('')}>Approved concept</Button>}
        {previews.map(({ id, name }) => <Button key={id} aria-pressed={file === id} onClick={() => inspect(id)}>{name}</Button>)}
      </div>} />
  </Frame>;
}
