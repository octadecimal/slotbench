import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ConfirmPlan, type BuiltScene } from '../../../../libs/scenaria/contracts/index.ts';
import { canChangePicture } from '../../../../libs/scenaria/scene/index.ts';
import { MethodStatuses, SplitMethod, splitStageText } from '../../../../libs/scenaria/splits/saved.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { conceptTitle, ConceptReview, type Direction } from '../concept/ConceptReview.tsx';
import { BuildRefused, stillCurrent, validated, type Plan } from '../concept/plan.ts';
import { artwork, ExactPainting, Painting, type Pictures } from './Artwork.tsx';
import { ConceptWait } from './ConceptWait.tsx';
import { Frame } from './Frame.tsx';
import { Chat, ChatHistory, controlJob, JobStatus } from './Jobs.tsx';
import { Approval, conceptRequest, Created, denied, Draft, read, type Session } from './http.ts';
import { UnsavedConcept } from './Editor.tsx';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { ProjectInfo } from './ProjectInfo.tsx';
import { useProject } from './useProject.ts';
import { Live } from '../live/Live.tsx';

type Edit = { base: number; plan: Plan; submitted?: ReadonlySet<string> };
type Confirmation = { plan: Plan; requestId: string; acknowledged: boolean };
type Props = {
  id: string; session: Session; signal: AbortSignal; expire: () => void; status: ReactNode;
  tours?: ReactNode; account?: ReactNode | { bar: ReactNode; menu: ReactNode };
};

// Keep distinct validated saves only for the current base. A timed-out write
// can still arrive after a successful read of the unchanged revision.
function wasSubmitted(edit: Edit, plan: Plan) {
  return edit.submitted?.has(JSON.stringify(plan)) ?? false;
}

// Edit plan only rotates the approval ID and increments the revision. A local
// correction can follow that transition if we confirmed its exact base here.
function reopenedOwnPlan(plan: Plan, edit: Edit, confirmed: Plan) {
  if (confirmed.approvalId === plan.approvalId || edit.plan.approvalId !== confirmed.approvalId) return false;
  if (edit.base !== confirmed.planRevision && !wasSubmitted(edit, confirmed)) return false;
  return stillCurrent(plan, { ...confirmed, approvalId: plan.approvalId, planRevision: confirmed.planRevision + 1 });
}

export default function Review(props: Props) {
  const { id, session, signal, expire, status } = props;
  const { state, ...project } = useProject(id, session.csrfToken, signal, expire);
  if (!state) return <Frame status={status}><p className="panel-copy" role="status">Connecting to project…</p></Frame>;
  return <ChatHistory key={id} initial={state.snapshot.chat}>
    <ProjectReview {...props} {...project} state={state} />
  </ChatHistory>;
}

type Loaded = ReturnType<typeof useProject>;

function ProjectReview({ session, signal, expire, status, tours, account, state, sceneUpdates, offline, client, refresh, path, liveProgress }:
  Props & Loaded & { state: NonNullable<Loaded['state']> }) {
  const csrf = session.csrfToken;
  const [edits, setEdits] = useState(new Map<string, Edit>());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'edit plan' | 'project'>();
  const pending = useRef(false);
  const variation = useRef<{ key: string; requestId: string }>(undefined);
  const projectCopy = useRef<{ conceptId: string; requestId: string }>(undefined);
  // Set when the artist leaves a stopped build to split the picture another way.
  const [rechoosing, rechoose] = useState<{ last: SplitMethod; conceptId: string }>();
  const [confirmations, setConfirmations] = useState(new Map<string, Confirmation>());
  const unsavedConcept = useContext(UnsavedConcept);
  const conceptDirty = !state.concepts.current && edits.size > 0;
  useLayoutEffect(() => {
    if (!unsavedConcept) return;
    unsavedConcept.current = conceptDirty;
    return () => { unsavedConcept.current = false; };
  }, [conceptDirty, unsavedConcept]);
  useEffect(() => {
    if (!conceptDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [conceptDirty]);

  // A committed save can arrive through the journal even if its HTTP reply was lost.
  useLayoutEffect(() => {
    setEdits(previous => {
      const next = new Map(previous);
      let changed = false;
      for (const { plan } of state.concepts.directions) {
        const edit = previous.get(plan.conceptId);
        if (!edit) continue;
        const attempt = confirmations.get(plan.conceptId);
        const reopened = attempt && reopenedOwnPlan(plan, edit, attempt.plan);
        // We may have missed several reopens. Only a positive acknowledgement
        // makes it safe to retire the exact correction across a content change.
        const superseded = attempt?.acknowledged && plan.approvalId !== attempt.plan.approvalId
          && plan.planRevision > attempt.plan.planRevision;
        const local = validated(edit.plan);
        if (stillCurrent(plan, local) || ((reopened || superseded) && stillCurrent(attempt.plan, local))) {
          next.delete(plan.conceptId);
        } else if (reopened || wasSubmitted(edit, plan)) {
          // The artist kept editing while offline. Preserve the newer correction.
          next.set(plan.conceptId, {
            base: plan.planRevision,
            plan: { ...edit.plan, approvalId: plan.approvalId, planRevision: plan.planRevision + 1 },
          });
        } else if (edit.submitted && plan.planRevision > edit.base) {
          // A different draft won this revision. Retain the local correction
          // for conflict resolution, but no old save can now advance that base.
          next.set(plan.conceptId, { base: edit.base, plan: edit.plan });
        } else continue;
        changed = true;
      }
      return changed ? next : previous;
    });
  }, [state, confirmations]);

  async function run(operation: () => Promise<void>, action: 'edit plan' | 'project' = 'project') {
    if (pending.current || signal.aborted) return false;
    pending.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      await operation();
      return true;
    } catch (error) {
      if (denied(error)) expire();
      else if (error instanceof BuildRefused) throw error;
      else setFailure(action);
      return false;
    } finally {
      if (!signal.aborted) await refresh();
      pending.current = false;
      setBusy(false);
    }
  }

  const { concepts, project, snapshot } = state;
  const { current, directions } = concepts;
  const base = path + '/concepts';
  const prompt = snapshot.chat.entries.find(entry => entry.message.kind === 'prompt')?.message;
  const original = prompt?.kind === 'prompt' ? prompt.prompt : '';
  const chat = <Chat snapshot={snapshot} client={client} expire={expire} />;
  const pictures = useMemo((): Pictures => ({ signal, expire,
    picture: async (id, active) => (await artwork(client.file(id), path, active)).blob() }), [client, path, signal, expire]);

  async function explore(concept: string, text: string) {
    return run(async () => {
      let prompt = text.trim() ? text : original;
      let before = snapshot.chat.before;
      // Explore with no text always reuses the first prompt, even after Chat has paged.
      while (!text.trim() && before) {
        const page = await client.history(before);
        const first = page.entries.find(entry => entry.message.kind === 'prompt')?.message;
        if (first?.kind === 'prompt') prompt = first.prompt;
        before = page.before;
      }
      const key = JSON.stringify([concept, prompt]);
      if (variation.current?.key !== key) variation.current = { key, requestId: crypto.randomUUID() };
      await client.submit(conceptRequest(prompt, variation.current.requestId));
      variation.current = undefined;
    });
  }

  const loadMethods = useCallback(async () => {
    try {
      return await read('/concepts/methods', MethodStatuses, AbortSignal.any([signal, AbortSignal.timeout(8000)]));
    } catch (error) {
      if (denied(error)) expire();
      return { methods: SplitMethod.options.map(method => ({ method, status: 'unknown' as const })),
        ...(!session.localMaterialRouting && { checked: false }) };
    }
  }, [signal, expire]);

  function conflict(plan: Plan) {
    const edit = edits.get(plan.conceptId);
    return !!edit && edit.base !== plan.planRevision && !stillCurrent(plan, validated(edit.plan))
      && !wasSubmitted(edit, plan);
  }
  const error = failure && <p role="alert">Could not verify the change. Check the latest project state before trying again.</p>;
  async function reopenPlan(last?: SplitMethod) {
    if (!current) return;
    rechoose(undefined);
    const { approvalId, conceptId } = current.frozen.approval;
    const done = await run(async () => {
      // Another tab may have approved this direction while we were editing it.
      // Let the refreshed revision expose any conflict with the local correction.
      await read(base + '/edit', Draft, signal, csrf, { approvalId });
    }, 'edit plan');
    if (done && last) rechoose({ last, conceptId });
  }
  const lastMethod = current?.frozen.method;
  const editPlan = current?.canEdit && !session.generationDisabled ? <>
    <Button disabled={busy} onClick={() => { void reopenPlan(); }}>Edit plan</Button>
    {session.splitMethods && lastMethod && ['blocked', 'failed'].includes(current.job?.state ?? '') &&
      <Button tone="primary" disabled={busy} onClick={() => { void reopenPlan(lastMethod); }}>Try another way to split</Button>}
    {failure === 'edit plan' && error}
  </> : null;
  const projectInfo = (action: ReactNode, includeComparisons = true, scene?: BuiltScene) => <ProjectInfo name={project.name} concepts={concepts} action={action}
    notice={<>
      {offline && <p role="status">Reconnecting…</p>}
      {(failure === 'project' || !editPlan) && error}
    </>}>
    {directions.map(({ plan }, index) => !current && conflict(plan) && <div key={plan.conceptId}>
      <p role="alert">Concept {index + 1} plan changed elsewhere. Your local edits are still visible.</p>
      <Button onClick={() => {
        const next = new Map(edits);
        next.delete(plan.conceptId);
        setEdits(next);
      }}>Use saved plan</Button>
    </div>)}
    {snapshot.jobs.filter((job, index) => (includeComparisons || !job.comparisonId)
      && (job.state !== 'completed' || index === snapshot.jobs.length - 1))
      .map(job => <JobStatus key={job.id} job={job} busy={busy || offline || !!session.generationDisabled}
        allowRestart={!job.refinementElementId || (!!scene && canChangePicture(scene, job.refinementElementId))}
        conceptProgress={liveProgress?.find(update => update.jobId === job.id && update.attempt === job.attempt)}
        // The first build says its stage in its own heading.
        stage={job.result?.kind === 'splitStage' && job.id !== current?.job?.id ? splitStageText[job.result.stage] : undefined}
        production={!!current?.job || snapshot.jobs.some(j => j.result?.kind === 'build')}
        control={(job, action) => { void run(() => controlJob(client, job, action)); }} />)}
  </ProjectInfo>;

  async function newProjectFromConcept(conceptId: string, canNavigate?: () => boolean) {
    if (projectCopy.current?.conceptId !== conceptId) {
      projectCopy.current = { conceptId, requestId: crypto.randomUUID() };
    }
    const { requestId } = projectCopy.current;
    try {
      const result = await read(base + '/project', Created, signal, csrf, { requestId, conceptId });
      if (canNavigate && !canNavigate()) {
        throw new BuildRefused('Save or discard your scene changes, then choose New project from this concept again to open it.');
      }
      location.assign('/project/' + result.project.projectId);
    } catch (error) {
      if (denied(error)) expire();
      else if (error instanceof JobHttpError && error.status === 400) throw new BuildRefused(error.reason ?? 'Could not create a new project. Try again.');
      throw error;
    }
  }

  if (current?.job || snapshot.jobs.some(job => job.result?.kind === 'build') ||
    (!directions.length && !snapshot.jobs.length)) {
    return <Live account={session} {...{ project, snapshot, sceneUpdates, current, client, signal, expire,
      status, tours, accountControls: account, projectInfo, editPlan, chat, refresh, offline, pictures }}
      localV5={!!current && concepts.localV5?.includes(current.frozen.approval.conceptId)}
      loadMethods={session.splitMethods && loadMethods}
      onNewProject={session.splitMethods ? newProjectFromConcept : undefined} />;
  }

  const info = projectInfo(editPlan);
  const choices = directions.map(({ plan }, index): Direction => {
    const title = conceptTitle(index);
    const { conceptId } = plan;
    return {
      title, serverApprovalId: plan.approvalId, conflict: !current && conflict(plan),
      image: <Painting key={conceptId} source={{ ...pictures, id: conceptId }} name={title} />,
      plan: current?.frozen.approval.conceptId === conceptId
        ? current.frozen.approval : edits.get(conceptId)?.plan ?? plan,
    };
  });
  const selected = choices.find(choice => choice.plan.conceptId === (current?.frozen.approval ?? rechoosing)?.conceptId) ?? choices[0];
  if (!selected) return <ConceptWait job={snapshot.jobs.at(-1)} {...{ status, info, chat }}
    busy={busy || !!session.generationDisabled} again={() => { void explore('', ''); }} />;

  async function approve(plan: Plan, method?: SplitMethod) {
    const done = await run(async () => {
      const { conceptId, source } = plan;
      const draft = directions.find(item => item.plan.conceptId === conceptId);
      if (!draft || current?.job || (current ? !stillCurrent(plan, current.frozen.approval) : conflict(draft.plan))) {
        throw new Error('Stale plan');
      }
      let saved = current?.frozen.approval ?? draft.plan;
      if (!current && edits.has(conceptId)) {
        const edit = edits.get(conceptId)!;
        if (offline && edit.submitted && !wasSubmitted(edit, plan)) {
          throw new Error('Waiting for the previous save to be verified');
        }
        const submitted = new Set(edit.submitted).add(JSON.stringify(plan));
        setEdits(new Map(edits).set(conceptId, { ...edit, submitted }));
        const updated = await read(base + '/draft', Draft, signal, csrf, {
          ...draft, plan: { ...plan, planRevision: saved.planRevision },
        });
        saved = updated.plan;
        if (!stillCurrent({ ...plan, planRevision: saved.planRevision }, saved)) throw new Error('Changed plan');
        // Keep showing the correction until a snapshot acknowledges it, even
        // when confirmation or the following refresh fails.
      }
      let attempt = confirmations.get(conceptId);
      if (!attempt || !stillCurrent(saved, attempt.plan)) {
        attempt = { plan: saved, requestId: crypto.randomUUID(), acknowledged: false };
        setConfirmations(new Map(confirmations).set(conceptId, attempt));
      }
      try {
        const result = await read(base + '/confirm', Approval, signal, csrf, ConfirmPlan.parse({
          requestId: attempt.requestId, conceptId, planRevision: saved.planRevision, source, method,
        }));
        if (!stillCurrent(saved, result.frozen.approval) || result.frozen.method !== method) throw new Error('Changed approval');
        setConfirmations(new Map(confirmations).set(conceptId, { ...attempt, acknowledged: true }));
      } catch (error) {
        if (error instanceof JobHttpError && error.status === 400 && error.reason?.trim()) {
          throw new BuildRefused(error.reason.trim());
        }
        throw error;
      }
    });
    if (!done) throw new Error('Approval failed');
  }

  return <ConceptReview key={current?.frozen.approval.approvalId ?? (rechoosing ? 'rechoosing' : 'draft')}
    directions={[selected, ...choices.filter(choice => choice !== selected)]}
    project={info} prompt={original} chat={chat} status={status} busy={busy || !!session.generationDisabled} frozen={!!current}
    newBuild={!current || current.job === null} canReconfirm={current?.job === null}
    splits={session.splitMethods && { load: loadMethods, fixed: lastMethod, last: rechoosing?.last }} confirming={!!rechoosing}
    localV5={concepts.localV5}
    onNewProject={session.splitMethods ? newProjectFromConcept : undefined}
    onExplore={explore} onChange={plan => {
      const saved = directions.find(item => item.plan.conceptId === plan.conceptId)!;
      setEdits(previous => {
        const edit = previous.get(plan.conceptId);
        const base = edit?.base ?? saved.plan.planRevision;
        // A focused grid field can still be staging symbols from before a
        // reopen. Both identity fields must come from the tracked edit base.
        const approvalId = edit?.plan.approvalId ?? saved.plan.approvalId;
        return new Map(previous).set(plan.conceptId, {
          ...edit, base, plan: { ...plan, approvalId, planRevision: base + 1 },
        });
      });
    }}
    exactPreview={plan => <ExactPainting key={plan.conceptId} plan={plan} source={{ ...pictures, id: plan.conceptId }} />}
    onApprove={approve} />;
}
