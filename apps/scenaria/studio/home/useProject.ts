import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { JobSnapshot, type LiveJobProgress } from '../../../../libs/scenaria/contracts/index.ts';
import { jobClient } from '../../../../libs/scenaria/job-client/index.ts';
import { Concepts, denied, Project, read } from './http.ts';

type State = { project: Project; snapshot: JobSnapshot; concepts: Concepts };
export type SceneUpdates = { snapshot: number; revision: { count: number; id: string } | undefined };

export function useProject(id: string, csrf: string, signal: AbortSignal, expire: () => void) {
  const path = '/projects/' + id;
  const client = useMemo(() => jobClient(id, csrf, signal), [id, csrf, signal]);
  const [state, setState] = useState<State>();
  const [progress, setProgress] = useState<{ client: typeof client; jobs: LiveJobProgress['jobs'] }>();
  const [sceneUpdates, invalidateScene] = useState<SceneUpdates>({ snapshot: 0, revision: undefined });
  const [offline, setOffline] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const requestRefresh = useRef<(known?: JobSnapshot) => Promise<void>>(async () => {});
  const refresh = useCallback((known?: JobSnapshot) => requestRefresh.current(known), []);

  useEffect(() => {
    const scope = new AbortController();
    const active = AbortSignal.any([signal, scope.signal]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running: Promise<void> | undefined;
    let queued: Promise<void> | undefined;

    async function load(known?: JobSnapshot) {
      clearTimeout(timer);
      try {
        const deadline = AbortSignal.any([active, AbortSignal.timeout(5000)]);
        const [project, snapshot, concepts] = await Promise.all([
          read(path, Project, deadline),
          known ?? read(path + '/jobs', JobSnapshot, deadline),
          read(path + '/concepts', Concepts, deadline),
        ]);
        if (active.aborted) return;
        const plans = concepts.directions.map(draft => draft.plan);
        if (concepts.current) plans.push(concepts.current.frozen.approval);
        if (project.projectId !== id || snapshot.projectId !== id ||
          plans.some(plan => plan.projectId !== id || plan.sceneId !== project.sceneId)) return expire();
        setOffline(false);
        setState({ project, snapshot, concepts });
      } catch (error) {
        if (active.aborted) return;
        if (denied(error)) return expire();
        setOffline(true);
      timer = setTimeout(() => { void schedule(); }, 1500);
      }
    }

    // Let every read publish. Events during that read share one subsequent fresh
    // snapshot, so a steady stream cannot starve rendering or start parallel reads.
    function schedule(known?: JobSnapshot): Promise<void> {
      if (active.aborted) return Promise.resolve();
      if (!running) {
        running = load(known).finally(() => { running = undefined; });
        return running;
      }
      return queued ??= running.then(() => {
        queued = undefined;
        return schedule();
      });
    }
    requestRefresh.current = schedule;
    jobClient(id, csrf, active).follow({
      snapshot: snapshot => {
        // A reconnect or stream reset may have skipped a revision.
        invalidateScene(previous => ({ ...previous, snapshot: previous.snapshot + 1 }));
        setReconnecting(false);
        void schedule(snapshot);
      },
      reconnecting: () => {
        setProgress(undefined);
        setReconnecting(true);
      },
      progress: ({ jobs }) => setProgress({ client, jobs }),
      event: ({ event }) => {
        if (event.type === 'revision') {
          invalidateScene(previous => ({
            ...previous,
            revision: { count: (previous.revision?.count ?? 0) + 1, id: event.revisionId },
          }));
        }
        void schedule();
      },
      denied: expire,
    });
    return () => {
      scope.abort();
      clearTimeout(timer);
    };
  }, [id, path, csrf, signal, expire, client]);

  const liveProgress = !signal.aborted && progress?.client === client ? progress.jobs : undefined;
  return { state, sceneUpdates, offline: offline || reconnecting, client, refresh, path, liveProgress };
}
