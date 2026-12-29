import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { BuiltScene, JobSnapshot } from '../../../../libs/scenaria/contracts/index.ts';
import { ErrorState } from '../../../../libs/scenaria/ui/index.tsx';
import type { Pictures } from '../home/Artwork.tsx';
import { OpenScene } from '../home/Editor.tsx';
import { denied, type Concepts } from '../home/http.ts';
import type { SceneUpdates } from '../home/useProject.ts';
import { SceneController } from '../scene/controller.ts';
import { BuildProgress } from './BuildProgress.tsx';
import { LiveScene, type LiveSceneProps } from './LiveScene.tsx';
import { openProject, type Access } from './session.ts';
import './live.css';

type Props = Access & {
  offline: boolean; refresh: () => Promise<void>; sceneUpdates: SceneUpdates;
  snapshot: JobSnapshot; current: Concepts['current']; status: ReactNode;
  tours?: ReactNode; accountControls?: ReactNode | { bar: ReactNode; menu: ReactNode }; chat: ReactNode;
  projectInfo: (action: ReactNode, includeComparisons?: boolean, scene?: BuiltScene) => ReactNode; editPlan: ReactNode;
  loadMethods: LiveSceneProps['loadMethods'];
  onNewProject?: LiveSceneProps['onNewProject'];
  localV5: LiveSceneProps['localV5'];
  pictures: Pictures;
};

export function Live(props: Props) {
  const { project, account, client, signal, expire, snapshot, current, status, projectInfo, editPlan, chat, pictures } = props;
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

  if (controller) return <LiveScene {...props} csrfToken={props.account.csrfToken} controller={controller} document={document}
    info={scene => projectInfo(editPlan, false, scene)} conceptId={current?.frozen.approval.conceptId} />;

  return <BuildProgress {...{ snapshot, current, status, projectInfo, editPlan, chat, pictures }}
    notice={error && <ErrorState title="Scene unavailable." onRetry={() => retry(attempt + 1)} retryLabel="Try again" />} />;
}
