import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { JobControl, SubmitRefinement, SubmitRepair, type BuiltScene, type ComparisonReceipt,
  type JobSnapshot, type Point, type Region, type ShapeDrawing, type SubmitComparison } from '../../../../libs/scenaria/contracts/index.ts';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { planRefinementRoute, workflowMethodLabel } from '../../../../libs/scenaria/refinements/routing.ts';
import { sceneView } from '../../../../libs/scenaria/renderer/index.ts';
import { canChangePicture } from '../../../../libs/scenaria/scene/index.ts';
import { Button, Chip, SelectField, segmentedClassName, TextAreaField } from '../../../../libs/scenaria/ui/index.tsx';
import { controlJob, GenerationReady, JobStatus, useChatHistory, type IssueEntry } from '../home/Jobs.tsx';
import { denied, type Session } from '../home/http.ts';
import { BuildRefused } from '../concept/plan.ts';
import type { SceneController } from '../scene/controller.ts';
import type { Inspection } from '../scene/Canvas.tsx';
import { pictureProtectionReason } from '../scene/protection.ts';
import { SceneEditor } from '../scene/SceneEditor.tsx';
import { Candidate, inspect, type Mark } from './inspection.tsx';
import { Blocked, endedWithoutResult } from './Blocked.tsx';
import { WorkbenchIcon, WorkbenchSection } from '../Workbench.tsx';
import { useConversationChat } from './ConversationChat.tsx';
import { projectConversation, type ComparisonMethod, type ConversationComparison } from './conversation.ts';
import { Thumbnail, useThumbnails } from './Thumbnail.tsx';
import type { Access, DocumentSession, SceneClient } from './session.ts';
import type { Splits } from '../concept/SplitChoice.tsx';
import { useSplits } from './splits.tsx';
import { edgeKey, markEdge, markFill, repairLayer, shownArea, splitConcept } from './repair.tsx';
import { isEdgeLayer, isFillLayer, repairLayerText, shownLayers, type RepairLayer } from '../../../../libs/scenaria/splits/saved.ts';
import { tour } from '../tours/controls.ts';
import { shapeRoom } from '../../../../libs/scenaria/shapes/index.ts';
import { cutoutIn } from './cutout.ts';
import { drawingRoom, savedDrawing, SideBySide, useShapeStep, type ShapeRequest } from './shape.tsx';
import { useSymbolsFlow } from '../symbols/SymbolsFlow.tsx';

export type LiveSceneProps = Pick<Access, 'project' | 'signal' | 'expire'> & {
  account: Omit<Session, 'csrfToken'>; csrfToken?: string | undefined; client: SceneClient;
  controller: SceneController; document: DocumentSession; snapshot: JobSnapshot;
  status: ReactNode; tours?: ReactNode; accountControls?: ReactNode | { bar: ReactNode; menu: ReactNode };
  info: (scene?: BuiltScene) => ReactNode; conceptId: string | undefined;
  conceptPrompt?: string | undefined;
  offline: boolean; refresh: () => Promise<void>;
  /** Asks which ways to split a picture can run now. Undefined when splitting isn't enabled. */
  loadMethods?: Splits['load'] | undefined;
  /** The local app made this scene's concept with version 5 of the concept workflow. */
  localV5?: boolean | undefined;
  onNewProject?: ((conceptId: string, canNavigate?: () => boolean) => Promise<void>) | undefined;
};
type Props = LiveSceneProps;
type Mask = { kind: 'mask'; id: string; marks: Mark[]; drawing?: boolean; confirmed?: Set<Mark>;
  /** Set for a layer of a split concept, with the enlarged part of the picture from 0 to 1 on each axis. With `fill`, the marks paint a hidden area. */
  edge?: { layer: RepairLayer; at: Point; fill?: true } };
type Member = ComparisonReceipt['members'][number];
type ComparisonTarget = { actionId: string; elementId: string; jobId?: string };
type Redesign = { group: ComparisonReceipt; method: string };
type Mode = { kind: 'concept'; id: string; region?: Region }
  | { kind: 'candidate'; item: Candidate; redesign?: Redesign } | { kind: 'splits' } | Mask;

function methodName(member: Member) {
  return member.workflow.id === 'flux-control' ? 'Structure Control' : 'Kontext';
}

function methodStateLabel(method: ComparisonMethod) {
  if (method.live) return 'In scene';
  if (method.viewed) return 'Viewing';
  const state = method.availability;
  return state.charAt(0).toUpperCase() + state.slice(1);
}

// Marks are immutable and only appended or undone. Each last mark identifies
// one exact prefix of this review, even when a redraw uses the same points.
function submitted(mask: Mask) {
  const last = mask.marks.at(-1);
  return !!last && mask.confirmed?.has(last);
}

function cancelStroke(current: Mode | undefined): Mode | undefined {
  if (current?.kind !== 'mask' || !current.drawing) return current;
  if (submitted(current)) return;
  return { ...current, drawing: false };
}

export function LiveScene({ controller, document, project, snapshot, status, tours, accountControls, info, client, conceptId, conceptPrompt,
  signal, account, csrfToken, expire, offline, refresh, loadMethods, localV5, onNewProject }: Props) {
  useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [selected, setSelected] = useState('');
  const [mode, review] = useState<Mode>();
  const [zoom, scale] = useState(2);
  const [isolated, isolate] = useState(false);
  // A drawn result opens side by side with the original, then in the scene.
  const [sideBySide, setSideBySide] = useState(true);
  // The drawn changes being painted now, by prop. Each is followed to its own result.
  const [painting, follow] = useState<ReadonlyMap<string, { jobId: string; variantId: string }>>(new Map());
  const arrived = useRef(false);
  const pairView = useRef<HTMLDivElement>(null);
  const [tool, choose] = useState<Mark['mode']>('keep');
  const [radius, resize] = useState(4);
  const [prompts, write] = useState(new Map<string, { text: string }>());
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const [pending, setPending] = useState(false);
  const [creatingProject, setCreatingProject] = useState(false);
  const [strategies, setStrategies] = useState(new Map<string, string>());
  const requests = useRef(new Map<string, object>());
  const generation = useRef(0);
  const [advertisement, advertise] = useState<Awaited<ReturnType<Props['client']['comparisonReadiness']>>>();
  const [unconfirmed, remember] = useState<SubmitComparison>();
  const posting = useRef(false);
  const { scene } = controller;
  const element = scene.hierarchy.elements.find(e => e.id === selected);
  const variant = element && 'variantId' in element ? scene.variants.find(v => v.id === element.variantId) : undefined;
  const canRedesign = canChangePicture(scene, selected);
  const protectionReason = pictureProtectionReason(scene, selected);
  // The layers of a split concept agree only with each other, so none is painted again alone.
  const repaintable = element && 'variantId' in element && element.kind !== 'foreground' && element.kind !== 'panel'
    && canRedesign ? element : undefined;
  const draft = prompts.get(selected);
  const prompt = draft?.text ?? '';
  const concept = conceptId ?? scene.variants.find(v => v.assetId === variant?.assetId)?.sourceId
    ?? scene.variants[0]?.sourceId;
  const ready = controller.ready && !offline && !busy;
  const reader = useChatHistory(snapshot, client, expire);
  const { entries } = reader.history;
  // What a split said about its own layers doesn't describe another split's. It still does once an edge is corrected.
  const madeSplits = snapshot.jobs.flatMap(({ id, result }) => result && 'split' in result && result.split ? [{ id, split: result.split }] : []);
  const family = shownLayers(scene.grid.maskId, madeSplits.map(({ split }) => split),
    snapshot.jobs.flatMap(({ result }) => result?.kind === 'repair' ? [result] : []))?.of;
  const elsewhere = new Map(madeSplits.flatMap(({ id, split }) => split.id !== family ? [[id, split.id]] : []));
  const issues = entries.flatMap(({ message, jobId }) => message.kind === 'issue' && !elsewhere.has(jobId)
    ? [{ ...message, jobId }] : []);
  const flags = issues.filter(issue => issue.elementId === selected);
  const candidates = snapshot.jobs.flatMap(job => !job.comparisonId && job.state === 'completed' && job.result?.kind === 'candidate'
    && job.result.elementId === selected ? [{ ...job.result, jobId: job.id }] : []);
  const marks = mode?.kind === 'mask' ? mode.marks : [];
  const release = (elementId: string) => follow(previous => {
    const next = new Map(previous);
    next.delete(elementId);
    return next;
  });
  const shape = useShapeStep({
    scene, files: document.artwork, drawings: document.drawings, load: document.image,
    ready: ready && !account.generationDisabled, paint: paintShape,
    changed: elementId => {
      // A run on the old artwork is no longer followed here. It stays in Chat, and its result stays a candidate.
      release(elementId);
      fail('This prop’s artwork or its room changed, so the drawing was closed. Draw the change again on the latest version.');
    },
    running: elementId => {
      const jobId = painting.get(elementId)?.jobId;
      if (!jobId) return;
      const paintJob = snapshot.jobs.find(job => job.id === jobId);
      return <>
        <div className="comparison-target">
          <h3>Painting {scene.hierarchy.elements.find(node => node.id === elementId)?.name}</h3>
          <Chip>Structure Control</Chip>
        </div>
        <progress max={1} value={paintJob?.progress ?? 0} aria-label="Progress" />
        {paintJob?.state === 'waiting' && <p className="shape-quiet">Waiting for the local generator. Painting starts when it can be reached.</p>}
        {paintJob?.state === 'paused' && <p className="shape-quiet">Paused. Resume it in Chat, or cancel it here.</p>}
        <p className="shape-quiet">The original stays in place until you apply a result.</p>
        <Button disabled={!paintJob || busy} onClick={() => {
          void (async () => {
            if (!paintJob) return;
            wait(true);
            try { await controlJob(client, paintJob, { kind: 'cancel' }); }
            catch (error) {
              if (denied(error)) expire();
              else fail('Job control was not confirmed. Check the current state.');
            } finally {
              if (!signal.aborted) await refresh();
              wait(false);
            }
          })();
        }}>Cancel</Button>
      </>;
    },
  });
  // Room is measured on the prop's outline. Skip it until a request asks for a shape change.
  const roomKey = variant && element?.kind === 'prop' && canRedesign ? scene.revisionId + ':' + variant.id : '';
  const room = useMemo(() => roomKey ? drawingRoom(scene, selected, document.artwork()) : undefined,
    // The revision and variant identify the scene, selection and artwork.
    [roomKey]);
  const saved = variant && element?.kind === 'prop' && canRedesign && !shape.step
    ? savedDrawing(document.drawings, selected, variant.id, room?.room) : undefined;
  const groups = snapshot.comparisons ?? [];
  const selectedGroups = groups.filter(group => group.request.elementId === selected);
  const ownGroup = selectedGroups.at(-1);
  const redesign = mode?.kind === 'candidate' ? mode.redesign : undefined;
  const [savedGroup, chooseGroup] = useState('');
  const [openDetailsId, showDetails] = useState<string>();
  const [detailsTarget, setDetailsTarget] = useState<ComparisonTarget>();
  const [navigation, navigate] = useState<{ side: 'Chat' | 'Inspector'; target: ComparisonTarget }>();
  const displayedGroup = redesign?.group ?? selectedGroups.find(group => group.request.actionId === savedGroup) ?? ownGroup;
  const confirmed = unconfirmed && groups.some(group => group.request.actionId === unconfirmed.actionId);
  const unverified = confirmed ? undefined : unconfirmed;
  const eligible = canRedesign && advertisement?.eligible.some(target => target.revisionId === scene.revisionId
    && target.elementId === selected && target.variantId === variant?.id);
  const material = advertisement?.intent === 'material';
  const pairsSettled = snapshot.jobs.every(job => !job.comparisonId ||
    !selectedGroups.some(group => group.request.actionId === job.comparisonId) ||
    job.state === 'completed' || endedWithoutResult(job));

  useEffect(() => {
    if (offline || account.generationDisabled) return;
    let active = true;
    void client.comparisonReadiness().then(result => {
      if (active && !signal.aborted) advertise(result);
    }, error => {
      if (!active || signal.aborted) return;
      advertise(undefined);
      if (denied(error)) expire();
    });
    return () => { active = false; };
  }, [client, signal, expire, offline, account.generationDisabled, scene.revisionId]);

  useEffect(() => {
    if (confirmed) remember(undefined);
  }, [confirmed]);
  function paint(edit: (list: Mark[]) => Mark[]) {
    review(current => current?.kind === 'mask' ? { ...current, drawing: false, marks: edit(current.marks) } : current);
  }
  const brush = { marks, mode: tool, radius,
    begin: () => review(current => current?.kind === 'mask' ? { ...current, drawing: true } : current),
    cancel: useCallback(() => review(cancelStroke), []),
    commit: (mark: Mark) => paint(list => [...list, mark]),
  };
  const splits = useSplits({ scene, controller, document, snapshot, entries, ready: ready && !account.generationDisabled, signal, expire, refresh,
    load: loadMethods, localV5, open: mode?.kind === 'splits', tell: fail,
    // The scene as it is now, because applying a split can take the selected layer out of it.
    close: () => {
      select(controller.scene.hierarchy.elements.some(e => e.id === selected) ? selected : '');
      returnFocus();
    },
    applying: () => { edgeInvoker.current = undefined; },
    show: () => {
      select(selected);
      review({ kind: 'splits' });
    } });
  const edge = splits.known ? repairLayer(element) : undefined;
  const filling = mode?.kind === 'mask' && mode.edge?.fill && edge === mode.edge.layer ? edge : undefined;
  // The key names the layers, and their pictures never change.
  const fillKey = filling && edgeKey(scene, filling, true);
  const blocked = useMemo(() => filling && shownArea(scene, filling, document.artwork()), [fillKey]);
  const whole = { x: 0, y: 0, ...scene.layouts.landscape.size };
  // A drawn result: its request, and both versions placed in the room it was painted in.
  const drawn = mode?.kind === 'candidate' && !mode.redesign ? mode.item.artwork.settings?.operation : undefined;
  const drawnOriginal = drawn?.drawing && mode?.kind === 'candidate'
    ? scene.variants.find(v => v.id === mode.item.variantId) : undefined;
  const pair = drawn?.drawing && drawnOriginal && mode?.kind === 'candidate' ? {
    drawing: drawn.drawing, prompt: drawn.prompt ?? '',
    original: cutoutIn(drawnOriginal, drawn.drawing.room, document.artwork()),
    result: cutoutIn(mode.item.artwork.variant, drawn.drawing.room, document.artwork()),
  } : undefined;
  const inspection: Inspection | undefined = shape.step ? { label: painting.has(shape.step.elementId) ? 'Painting' : 'Draw change', view: sceneView(scene), crop: whole, overlay: shape.overlay }
    : mode?.kind === 'splits' ? splits.inspection
    : mode?.kind === 'mask' && mode.edge
    ? edge !== mode.edge.layer || mode.id !== edgeKey(scene, edge, mode.edge.fill) ? undefined
      : mode.edge.fill ? markFill(scene, edge, zoom, mode.edge.at, brush, blocked) : markEdge(scene, edge, zoom, mode.edge.at, brush)
    : mode?.kind === 'mask'
    ? variant && mode.id === variant.id ? inspect(scene, selected, zoom, false, { kind: 'mask', variant, brush }) : undefined
    : pair?.original && pair.result && sideBySide ? { label: 'Original / Candidate', view: sceneView(scene), crop: whole,
      overlay: <SideBySide room={pair.drawing.room} original={pair.original} result={pair.result} /> }
    : mode && inspect(scene, selected, zoom, isolated, mode.kind === 'candidate' && mode.redesign
      ? { ...mode, method: mode.redesign.method } : mode);
  const submission = useRef({ draft, offline, pairsSettled, unverified, pending, inspection, account });
  useLayoutEffect(() => {
    submission.current = { draft, offline, pairsSettled, unverified, pending, inspection, account };
  });

  // An automatic replacement can remove the overlay before pointer-up.
  useEffect(() => {
    if (!inspection && mode?.kind === 'mask' && mode.drawing) review(cancelStroke);
  }, [inspection, mode]);
  useEffect(() => () => {
    generation.current++;
    setPending(false);
    review(cancelStroke);
  }, []);
  // A split being applied stays in view until the server answers.
  function select(id: string) {
    if (splits.saving.current) return;
    generation.current++;
    setPending(false);
    // Leaving the drawing step keeps the drawing in this browser.
    if (shape.step) shape.save();
    setSideBySide(true);
    setSelected(id);
    if (id !== selected || mode) {
      setDetailsTarget(undefined);
      showDetails(undefined);
    }
    review(undefined);
    fail('');
    isolate(false);
  }
  async function show(id: string, load: () => Promise<Mode>, magnification = 2, preserve = false) {
    if (splits.saving.current) return;
    if (preserve) {
      generation.current++;
      fail('');
    } else select(id);
    const token = generation.current;
    setPending(true);
    try {
      const next = await load();
      if (!signal.aborted && generation.current === token) {
        review(next);
        if (!preserve) scale(magnification);
      }
    } catch (error) {
      if (denied(error)) expire();
      else if (generation.current === token) fail('Preview unavailable. Check the latest artwork and try again.');
    } finally {
      if (generation.current === token) setPending(false);
    }
  }
  function compare(id: string, region?: Region) {
    if (!concept) return;
    void show(id, async () => {
      await document.image(concept, scene.layouts.landscape.size);
      return { kind: 'concept', id: concept, ...(region && { region }) };
    }, id ? 2 : 1);
  }
  function compareCandidate(id: string, jobId: string, elementId = selected, design?: Redesign) {
    const target = scene.hierarchy.elements.find(e => e.id === elementId);
    if (!target || !('assetId' in target)) return;
    void show(elementId, async () => {
      const item = await document.read('/candidates/' + id, Candidate);
      if (item.elementId !== elementId || item.artwork.variant.id !== id || item.jobId !== jobId ||
        item.artwork.variant.assetId !== target.assetId || (design && item.variantId !== design.group.request.variantId)) {
        throw new Error('Candidate does not match selection');
      }
      await document.variant(item.artwork.variant);
      return { kind: 'candidate', item, ...(design && { redesign: design }) };
    }, design ? 1 : 2, !!design && !!redesign);
  }

  async function submitComparison(text: string, replay?: SubmitComparison) {
    if (posting.current || !ready || signal.aborted || !variant || !text.trim()) return;
    if (!canChangePicture(scene, selected)) {
      fail(pictureProtectionReason(scene, selected) ?? 'This piece can’t be redesigned on its own.');
      return;
    }
    if (replay && (replay.elementId !== selected || replay.variantId !== variant.id)) return;
    const token = generation.current;
    const revisionId = scene.revisionId;
    const localActions = controller.localActions;
    const command = replay ?? { actionId: crypto.randomUUID(), revisionId: scene.revisionId,
      intent: material ? 'material' : 'appearance', elementId: selected, variantId: variant.id, prompt: text } as const;
    posting.current = true;
    wait(true);
    fail('');
    try {
      const check = await client.comparisonReadiness();
      if (signal.aborted) return;
      const settled = await controller.whenReadyAt(revisionId, signal);
      if (signal.aborted) return;
      const context = submission.current;
      const target = controller.scene.hierarchy.elements.find(node => node.id === command.elementId);
      if (!settled || !controller.ready || controller.scene.revisionId !== revisionId || controller.localActions !== localActions ||
        token !== generation.current || context.draft !== draft || context.offline || context.account.generationDisabled ||
        context.pending || context.inspection || (replay ? context.unverified !== replay : !!context.unverified || !context.pairsSettled) ||
        !target || target.kind !== 'prop' || target.variantId !== command.variantId) {
        fail('Check the current scene and prompt, then try the comparison again.');
        return;
      }
      advertise(check);
      if (!check.enabled || check.intent !== command.intent || (!replay &&
        !check.eligible.some(target => target.revisionId === revisionId && target.elementId === selected && target.variantId === variant.id))) {
        fail('Check the current prop and Original before submitting.');
        return;
      }
      remember(command);
      await client.compare(command);
      if (generation.current === token) {
        setDetailsTarget(undefined);
        showDetails(undefined);
        chooseGroup(command.actionId);
      }
      if (command.intent === 'material' && !replay) {
        write(previous => {
          if (previous.get(selected) !== draft) return previous;
          const next = new Map(previous);
          next.delete(selected);
          return next;
        });
      }
    } catch (error) {
      if (denied(error)) expire();
      else if (error instanceof JobHttpError && [400, 404, 409].includes(error.status)) {
        remember(undefined);
        fail('Comparison could not start. Check the current prop and Original, then try again.');
      } else fail('Comparison request unconfirmed. Recheck the same submission to recover its jobs.');
    } finally {
      try {
        if (!signal.aborted) await refresh();
      } finally {
        posting.current = false;
        wait(false);
      }
    }
  }

  // A placement edit can advance the revision while a receipt is missing.
  // Match by intent, then replay the entire original command including its revision.
  // `on` tells the artwork that the intent is about, when the body names it only by revision.
  async function send(path: string, body: object, on?: string) {
    if (account.generationDisabled || !ready || signal.aborted) return;
    const key = JSON.stringify([path, body, on], (field, value: unknown) => field === 'revisionId' ? undefined : value);
    const schema = path === '/refinements' ? SubmitRefinement : path === '/splits/repairs' ? SubmitRepair : JobControl;
    const command = schema.safeParse(requests.current.get(key) ?? { requestId: crypto.randomUUID(), ...body });
    const invalid = 'Check your request. For a large correction, try fewer or shorter strokes.';
    if (!command.success) {
      fail(invalid);
      return;
    }
    requests.current.set(key, command.data);
    wait(true);
    fail('');
    try {
      const job = await document.send(path, command.data);
      requests.current.delete(key);
      if (endedWithoutResult(job)) {
        const outcome = job.state === 'failed' ? 'failed' : 'was ' + job.state;
        fail('The previous request ' + outcome + '. Submit again to start a new job.');
        return;
      }
      return job.id;
    } catch (error) {
      if (denied(error)) expire();
      else if (error instanceof JobHttpError && [400, 409].includes(error.status)) {
        requests.current.delete(key);
        fail(error.status === 400 ? error.reason ?? invalid : 'Check the latest artwork and active jobs before trying again.');
      } else fail('Request not confirmed. Check progress before trying again.');
    } finally {
      if (!signal.aborted) await refresh();
      wait(false);
    }
  }
  async function paintShape({ elementId, variantId, prompt: text, drawing }: ShapeRequest) {
    const live = scene.hierarchy.elements.find(node => node.id === elementId);
    if (!live || !('variantId' in live) || live.variantId !== variantId) {
      shape.tell(elementId, 'The artwork changed. Check the latest version, then draw the change again.');
      return false;
    }
    const jobId = await send('/refinements', { payload: { kind: 'refine', elementId, variantId, revisionId: scene.revisionId,
      change: { kind: 'shape', prompt: text, drawing } } });
    if (!jobId) return false;
    follow(previous => new Map(previous).set(elementId, { jobId, variantId }));
    write(previous => {
      if (previous.get(elementId)?.text !== text) return previous;
      const next = new Map(previous);
      next.delete(elementId);
      return next;
    });
    return true;
  }
  // Open a drawn result as soon as it arrives. A run that ends without one keeps the drawing.
  // Each run answers for its own prop, wherever the artist is by then.
  const paintJobs = [...painting].map(([elementId, { jobId, variantId }]) => {
    const live = scene.hierarchy.elements.find(node => node.id === elementId);
    return { elementId, jobId, job: snapshot.jobs.find(job => job.id === jobId),
      moved: !live || !('variantId' in live) || live.variantId !== variantId };
  });
  const paintStates = paintJobs.map(({ jobId, job, moved }) => jobId + ':' + job?.state + ':' + moved).join();
  useEffect(() => {
    for (const { elementId, jobId, job, moved } of paintJobs) {
      // The prop's artwork changed under the run, here or elsewhere. Its result stays a candidate and opens nothing.
      if (moved) {
        release(elementId);
        continue;
      }
      if (!job) continue;
      if (job.state === 'completed') {
        release(elementId);
        // Only the prop being looked at opens its result. Another keeps it as a candidate.
        if (job.result?.kind === 'candidate' && elementId === selected && !mode) {
          arrived.current = true;
          compareCandidate(job.result.variantId, jobId, elementId);
        }
        // Last, so that leaving the step for the result can't save the finished drawing again.
        shape.finish(elementId);
      } else if (endedWithoutResult(job) || job.state === 'interrupted') {
        release(elementId);
        shape.tell(elementId, job.state === 'blocked' ? 'The result couldn’t be used, and nothing changed. Your drawing is kept.'
          : job.state === 'failed' ? 'Structure Control stopped before it finished. Nothing changed. Your drawing is kept.'
          : job.state === 'interrupted' ? 'Painting was interrupted, and nothing changed. Your drawing is kept. Paint it again, or check the run in Chat.'
          : 'Stopped. Nothing changed. Your drawing is kept.');
      }
    }
    // Only a change of state moves this on.
  }, [paintStates]);
  // A drawn result that just arrived takes keyboard focus to its view controls.
  const drawnOpen = mode?.kind === 'candidate' && !mode.redesign && !!mode.item.artwork.settings?.operation?.drawing;
  useEffect(() => {
    if (!drawnOpen || !arrived.current) return;
    arrived.current = false;
    if (window.document.activeElement === window.document.body) pairView.current?.querySelector('button')?.focus();
  }, [drawnOpen]);
  function draw(elementId: string, text: string, drawing?: ShapeDrawing, run = false) {
    if (!canChangePicture(scene, elementId)) {
      fail(pictureProtectionReason(scene, elementId) ?? 'This piece can’t be redesigned on its own.');
      return;
    }
    // A prop being painted shows that run with its own drawing. No other drawing opens under it.
    const running = painting.get(elementId);
    if (running) {
      const kept = savedDrawing(document.drawings, elementId, running.variantId, shapeRoom(scene, elementId)?.room);
      if (!kept) return;
      [text, drawing, run] = [kept.prompt, kept.drawing, false];
    }
    const route = planRefinementRoute(text, scene.hierarchy.elements.find(node => node.id === elementId)?.name ?? '',
      { maskId: 'm', effects: {}, crop: { region: { width: 1, height: 1 }, output: { width: 1, height: 1 } } }, true, true);
    if (splits.saving.current) return;
    if (elementId !== selected) select(elementId);
    else generation.current++;
    const token = generation.current;
    review(undefined);
    fail('');
    setPending(true);
    shape.open(elementId, text, route.kind === 'shape' ? route.tool : 'brush', drawing, run,
      () => !signal.aborted && generation.current === token).catch(() => {
      if (!signal.aborted && generation.current === token) fail('The drawing can’t open on this artwork. Check the latest version and its room.');
    }).finally(() => {
      if (generation.current === token) setPending(false);
    });
  }
  async function refine(change: { kind: 'prompt'; prompt: string } | { kind: 'mask'; marks: Mark[] }) {
    const correction = mode?.kind === 'mask' ? mode.edge : undefined;
    if (!variant && !correction) return;
    const token = generation.current;
    const payload = correction ? undefined : variant && { kind: 'refine', elementId: selected, variantId: variant.id,
      revisionId: scene.revisionId, change };
    const done = correction && change.kind === 'mask'
      ? await send('/splits/repairs', { revisionId: scene.revisionId, layer: correction.layer, ...correction.fill && { fill: correction.fill }, marks: change.marks },
        edgeKey(scene, correction.layer, correction.fill))
      : await send('/refinements', { payload, ...(change.kind === 'mask' && { sourceId: variant?.sourceId, maskId: variant?.maskId }) });
    if (done) {
      if (change.kind === 'mask') {
        // Clear the exact submitted draft even if a privacy check interrupted
        // its preview. A stroke in progress can still commit a newer draft.
        review(current => {
          if (current?.kind !== 'mask' || change.marks.some((mark, i) => mark !== current.marks[i])) return current;
          if (!current.drawing && current.marks.length === change.marks.length) return;
          return { ...current, confirmed: new Set(current.confirmed).add(change.marks.at(-1)!) };
        });
        if (correction) setLeaving(true);
        return;
      }
      write(previous => {
        // Selection can change while submitting. Clear only the exact draft
        // we sent, even if a new draft happens to have the same words.
        if (previous.get(selected) !== draft) return previous;
        const next = new Map(previous);
        next.delete(selected);
        return next;
      });
      if (generation.current === token) select(selected);
    }
  }
  function candidateIssueResult(elementId: string, jobId: string) {
    const result = snapshot.jobs.find(j => j.id === jobId)?.result;
    const target = scene.hierarchy.elements.find(e => e.id === elementId);
    return result?.kind === 'candidate' && result.elementId === elementId && target
      && 'variantId' in target && target.variantId !== result.variantId ? result : undefined;
  }
  function compareIssue({ elementId, region }: IssueEntry['message'], jobId: string) {
    const candidateResult = candidateIssueResult(elementId, jobId);
    if (candidateResult) {
      if (!canChangePicture(scene, elementId)) {
        fail(pictureProtectionReason(scene, elementId) ?? 'This piece can’t be redesigned on its own.');
        return;
      }
      compareCandidate(candidateResult.variantId, jobId, elementId);
    } else compare(elementId, region);
  }
  function renderIssue({ message, jobId }: IssueEntry) {
    const target = scene.hierarchy.elements.find(e => e.id === message.elementId);
    if (!target || !concept) return null;
    const split = elsewhere.get(jobId);
    const blockedCandidate = !split && !!candidateIssueResult(message.elementId, jobId)
      && !canChangePicture(scene, message.elementId);
    return <>
      <strong className="conversation-issue-title"><WorkbenchIcon name="warning" small />{target.name} · {message.text}</strong>
      {split ? <Button wrap aria-label={'Compare splits · ' + message.text} disabled={!controller.editable} onClick={() => splits.compare(split)}>Compare splits</Button>
        : blockedCandidate ? <p>{pictureProtectionReason(scene, message.elementId)}</p>
        : <Button wrap aria-label={'Compare ' + target.name + ' · ' + message.text}
          disabled={!controller.editable} onClick={() => compareIssue(message, jobId)}>Compare {target.name}</Button>}
    </>;
  }
  const item = mode?.kind === 'candidate' ? mode.item : undefined;
  const method = item?.artwork.workflow && workflowMethodLabel(item.artwork.workflow.id);
  const conversation = projectConversation(snapshot, [reader.history], scene, item && redesign
    ? { actionId: redesign.group.request.actionId, jobId: item.jobId } : undefined);
  const thumbnails = useThumbnails(signal, expire, document);
  const displayedPair = displayedGroup && conversation.comparisons.get(displayedGroup.request.actionId);
  function resolveTarget({ actionId, elementId, jobId }: ComparisonTarget) {
    const pair = conversation.comparisons.get(actionId);
    if (pair?.receipt.request.elementId !== elementId || !scene.hierarchy.elements.some(layer => layer.id === elementId) ||
      (jobId && !pair.methods.some(method => method.member.jobId === jobId && method.job))) return;
    return pair;
  }
  function jump(side: 'Chat' | 'Inspector', pair: ConversationComparison, jobId?: string) {
    const { actionId, elementId } = pair.receipt.request;
    const target = { actionId, elementId, ...(jobId && { jobId }) };
    if (!resolveTarget(target)) {
      fail('This saved comparison or method is no longer available.');
      return;
    }
    fail('');
    if (side === 'Inspector') {
      setDetailsTarget(target);
      if (!redesign && elementId === selected) chooseGroup(actionId);
      showDetails(actionId);
    }
    navigate({ side, target });
  }
  const reviewMethod = redesign && inspection && displayedPair?.methods.find(method => method.viewed);
  const currentPairs = selectedGroups.flatMap(group => conversation.comparisons.get(group.request.actionId) ?? []);
  const liveMethod = currentPairs.flatMap(pair => pair.methods).find(method => method.live);
  const currentArtwork = liveMethod ? methodName(liveMethod.member) : currentPairs.some(pair => pair.original.live)
    ? 'Original' : undefined;
  function warning(method: ComparisonMethod, reviewing = false) {
    if (!method.warnings.length) return null;
    return <div className="conversation-warning">
      {reviewing && <strong><WorkbenchIcon name="warning" small />{methodName(method.member)}</strong>}
      <div id={'comparison-warnings-' + method.member.jobId}>
        {method.warnings.map(({ message }) => <p key={message.issueId}>{message.text}</p>)}
      </div>
    </div>;
  }
  function thumb(id: string | undefined, label: string, size?: { width: number; height: number }) {
    return <Thumbnail key={id ?? label} thumbnails={thumbnails} id={id} label={label}
      size={size ?? scene.variants.find(variant => variant.id === id)?.crop.output} />;
  }
  const outdated = item && (item.currentRevision !== scene.revisionId || item.current !== variant?.id);
  const originalActive = displayedPair?.original.live;
  function readyResult(member: Member) {
    const job = snapshot.jobs.find(job => job.id === member.jobId);
    return job?.state === 'completed' && job.result?.kind === 'candidate' ? job.result : undefined;
  }
  function compareMethod(group: ComparisonReceipt, member: Member) {
    const { actionId, elementId } = group.request;
    if (!canChangePicture(scene, elementId)) {
      fail(pictureProtectionReason(scene, elementId) ?? 'This piece can’t be redesigned on its own.');
      return;
    }
    if (!resolveTarget({ actionId, elementId, jobId: member.jobId })) {
      fail('This saved comparison or method is no longer available.');
      return;
    }
    const result = readyResult(member);
    if (!result || result.elementId !== selected || elementId !== selected || group.request.variantId !== variant?.id) return;
    setDetailsTarget(undefined);
    chooseGroup(actionId);
    compareCandidate(result.variantId, member.jobId, selected, { group, method: methodName(member) });
  }
  function methodRow(pair: ConversationComparison, method: ComparisonMethod, inChat: boolean, open: boolean) {
    const { member, job, candidate, viewed, live } = method;
    const group = pair.receipt;
    const name = methodName(member);
    const label = live ? name + ' · In scene' : 'Compare ' + name;
    function onCompare(event: React.MouseEvent<HTMLButtonElement>) {
      compareInvoker.current = event.currentTarget;
      keyboardPreview.current = event.detail === 0 ? member.jobId : undefined;
      pointerChatPreview.current = inChat && event.detail !== 0;
      compareMethod(group, member);
    }
    const description = method.warnings.length ? 'comparison-warnings-' + member.jobId : undefined;
    const targetAllowed = canChangePicture(scene, group.request.elementId);
    const unavailable = viewed || group.request.elementId !== selected || !pair.original.live || !targetAllowed;
    if (!inChat) return <Button key={member.jobId} tone="quiet" wrap
      className={'conversation-method comparison-choice' + (live ? ' in-scene' : '') + (viewed ? ' viewed' : '') +
        (candidate && !live && !pair.original.live ? ' requires-original' : '')}
      aria-label={candidate ? label : name + ' · ' + methodStateLabel(method)} aria-pressed={viewed}
      aria-describedby={description} disabled={!candidate || unavailable} onClick={onCompare}>
      {thumb(candidate?.variantId, name)}
      <span><strong>{name}</strong>{method.warnings.length > 0 && <small>{method.warnings.length} {method.warnings.length === 1 ? 'warning' : 'warnings'}</small>}</span>
      <Chip variant={live ? 'good' : method.availability === 'blocked' ? 'danger' : description ? 'attention' : undefined}
        className={live ? 'live' : viewed ? 'viewing' : undefined}>{methodStateLabel(method)}</Chip>
    </Button>;
    return <div key={member.jobId} className={'conversation-method' + (live ? ' in-scene' : '') +
      (viewed ? ' viewed' : '')} role="group" aria-label={name}
      data-chat-anchor={open ? 'method:' + member.jobId : undefined}
      tabIndex={open ? -1 : undefined}>
      {open && <div className="conversation-method-art">{thumb(candidate?.variantId, name)}</div>}
      <div className="conversation-method-controls" hidden={!open}>
        <strong>{name}</strong>
        {candidate ? <Chip variant={live ? 'good' : undefined}
          className={['conversation-method-status', viewed ? 'viewing' : live ? 'live' : undefined].filter(Boolean).join(' ')}
          role="status">{methodStateLabel(method)}</Chip> : job
          ? <JobStatus job={job} production allowRestart={targetAllowed} busy={busy || offline || !!account.generationDisabled}
            control={(target, action) => {
              if (!targetAllowed && (action.kind === 'resume' || action.kind === 'retry')) return;
              void (async () => {
                wait(true);
                try { await controlJob(client, target, action); }
                catch (error) {
                  if (denied(error)) expire();
                  else fail('Job control was not confirmed. Check the current state.');
                } finally { wait(false); }
              })();
            }} /> : <p>Unavailable</p>}
        {open && job?.state === 'blocked' && <Blocked document={document} jobId={job.id} jobs={snapshot.jobs}
          {...{ scene, signal, expire, send }} ready={false} />}
        {job?.state === 'failed' && <p>No usable image returned. Check the local worker.</p>}
        {job?.state === 'cancelled' && <p>Stopped without a result.</p>}
        {reviewMethod !== method && warning(method)}
        {candidate && <Button wrap aria-pressed={viewed} aria-describedby={description}
          disabled={unavailable} onClick={onCompare}>{label}</Button>}
      </div>
    </div>;
  }
  const compareInvoker = useRef<HTMLButtonElement | undefined>(undefined);
  const keyboardPreview = useRef<string | undefined>(undefined);
  const pointerChatPreview = useRef(false);
  const reviewControlsNode = useRef<HTMLDivElement>(null);
  const viewedJobId = reviewMethod ? reviewMethod.member.jobId : undefined;
  // What opened the marks or the comparison of a split's layer. The control goes while they are open, so it is known by name.
  const edgeInvoker = useRef<{ control: string; keyboard: boolean } | undefined>(undefined);
  const edgeControl = (control: string, open: () => void) => ({ 'data-edge-control': control,
    onClick(event: React.MouseEvent) {
      edgeInvoker.current = { control, keyboard: event.detail === 0 };
      open();
    } });
  // The control to go back to once the marks or the comparison close. Without one, the scene takes focus. A request may still hold the control back, and it can't take focus until that ends.
  const [returning, setReturning] = useState<string | undefined>(undefined);
  const returnFocus = () => {
    setReturning(edgeInvoker.current?.control ?? 'scene');
    edgeInvoker.current = undefined;
  };
  // Once its marks are sent, a review closes at once, or later when the artist has marked more in the meantime.
  const [leaving, setLeaving] = useState(false);
  useEffect(() => {
    if (!leaving || mode?.kind === 'mask') return;
    setLeaving(false);
    if (edgeInvoker.current) returnFocus();
  }, [leaving, mode]);
  const steady = !pending && controller.editable;
  useEffect(() => {
    if (returning === undefined || !steady) return;
    setReturning(undefined);
    const workbench = window.document.querySelector('.workbench'), heading = workbench?.querySelector<HTMLElement>('.workbench-scene');
    const active = window.document.activeElement;
    // A shortcut or another control may already have moved focus after close.
    if (active !== window.document.body && active !== heading) return;
    const invoker = [...workbench?.querySelectorAll<HTMLButtonElement>('[data-edge-control]') ?? []]
      .find(button => button.dataset.edgeControl === returning && !button.disabled && button.getClientRects().length);
    (invoker ?? heading)?.focus({ preventScroll: true });
  }, [returning, steady]);
  function focusReviewControls() {
    if (edgeInvoker.current?.keyboard && (mode?.kind === 'splits' || (mode?.kind === 'mask' && mode.edge))) {
      edgeInvoker.current.keyboard = false;
      if (window.document.activeElement === window.document.body) {
        window.document.querySelector<HTMLElement>('.workbench [data-review-start]')?.focus({ preventScroll: true });
      }
      return;
    }
    if (!viewedJobId || keyboardPreview.current !== viewedJobId) return;
    keyboardPreview.current = undefined;
    const invoker = compareInvoker.current;
    const active = window.document.activeElement;
    if (active === invoker || active === window.document.body) {
      reviewControlsNode.current?.querySelector<HTMLButtonElement>('[data-keep-original]')?.focus({ preventScroll: true });
    }
  }
  const closeReview = () => {
    if (edgeInvoker.current) {
      select(selected);
      returnFocus();
      return;
    }
    const invoker = compareInvoker.current;
    const workbench = reviewControlsNode.current?.closest('.workbench');
    const pane = invoker?.closest('[aria-label="Chat"], [aria-label="Inspector"]')?.getAttribute('aria-label');
    compareInvoker.current = undefined;
    keyboardPreview.current = undefined;
    select(selected);
    requestAnimationFrame(() => {
      const sceneHeading = workbench?.querySelector<HTMLElement>('.workbench-scene');
      const active = window.document.activeElement;
      // A shortcut or another control may already have moved focus after close.
      if (active !== window.document.body && active !== sceneHeading) return;
      if (invoker?.getClientRects().length && !invoker.disabled) invoker.focus();
      else {
        const rail = pane && workbench?.querySelector<HTMLElement>(`[data-pane-rail="${pane}"]`);
        (rail || sceneHeading)?.focus({ preventScroll: true });
      }
    });
  };
  const reviewControls = redesign && inspection && item && <div className="comparison-controls" ref={reviewControlsNode}>
    <div className="comparison-view-controls">
      <div className={segmentedClassName('comparison-view-switch')} role="group" aria-label="View">
        <button type="button" aria-pressed={isolated} onClick={() => isolate(true)}>Isolated</button>
        <button type="button" aria-pressed={!isolated} onClick={() => isolate(false)}>In scene</button>
      </div>
      <label>Zoom · {zoom}×<input type="range" min="1" max="5" step=".5" value={zoom}
        aria-label="Zoom" onChange={event => scale(Number(event.target.value))} /></label>
    </div>
    {reviewMethod && warning(reviewMethod, true)}
    {!originalActive ? <p>Restore Original and compare again to apply another result.</p>
      : outdated ? <Button disabled={pending} onClick={() => compareCandidate(item.artwork.variant.id, item.jobId, selected, redesign)}>
        Compare latest placement</Button>
      : item.superseded && <p>Another version is selected. This candidate is preserved.</p>}
    <div className="comparison-decision">
      <Button tone="primary" disabled={!ready || pending || !originalActive || !!outdated || item.superseded || item.current === item.artwork.variant.id || !canRedesign}
        aria-describedby={reviewMethod?.warnings.length ? 'comparison-warnings-' + item.jobId : undefined}
        onClick={event => {
          event.currentTarget.closest('.workbench')?.querySelector<HTMLElement>('.workbench-scene')?.focus({ preventScroll: true });
          compareInvoker.current = undefined;
          keyboardPreview.current = undefined;
          controller.applyCandidate(item.currentRevision, document.apply(item, false));
          select(selected);
        }}>Apply {redesign.method}</Button>
      <Button data-keep-original onClick={closeReview}>Keep original</Button>
    </div>
  </div>;
  const targetDetails = detailsTarget && resolveTarget(detailsTarget);
  function methodDetails(pair: ConversationComparison) {
    const { actionId } = pair.receipt.request;
    const open = openDetailsId === actionId;
    return <div data-comparison-details={actionId}>
      <WorkbenchSection label="Method details" open={open} onToggle={() => showDetails(open ? undefined : actionId)}>
        <div className="comparison-method-details">
          {pair.methods.map(method => <section key={method.member.jobId}
            data-method-job={method.member.jobId} tabIndex={-1}
            className={method.viewed ? 'viewed' : undefined}
            aria-label={methodName(method.member)}>
            <strong>{methodName(method.member)}</strong>
            <dl><dt>Workflow</dt><dd>{method.member.workflow.id} · {method.member.workflow.version}</dd>
              <dt>Job</dt><dd>{method.member.jobId}</dd><dt>State</dt><dd>{methodStateLabel(method)}</dd></dl>
          </section>)}
        </div>
      </WorkbenchSection>
    </div>;
  }
  function showInChat(pair: ConversationComparison) {
    const jobId = pair.methods.find(method => method.viewed)?.member.jobId ??
      (targetDetails === pair ? detailsTarget?.jobId : undefined);
    return <Button tone="quiet" size="small" onClick={() => jump('Chat', pair, jobId)}>Show in Chat</Button>;
  }
  const symbolsFlow = useSymbolsFlow({
    projectId: project.projectId,
    csrf: csrfToken ?? '',
    scene,
    conceptId: concept,
    conceptPrompt: conceptPrompt || 'Slot game scene',
    wholeGame: !!account.wholeGame,
    controller,
    document,
    signal,
    onApplied: () => { void refresh(); },
  });

  const showArtwork = displayedPair && (!inspection || redesign);
  const inspector = shape.step ? <div className="scene-fields live-actions">{shape.inspector}</div>
    : mode?.kind === 'splits' ? <div className="scene-fields live-actions">{splits.inspector}</div>
    : <div className="scene-fields live-actions">
    {pending && <p role="status">Loading preview…</p>}
    {!element && !inspection && splits.note}
    {inspection && <>
      <div className="comparison-target"><h3>{element?.name ?? 'Whole scene'}</h3>
        {redesign && element && <Chip>{element.kind}</Chip>}
        {!redesign && method && <Chip>{method}</Chip>}
      </div>
      {inspection.revealed && <p>Hidden artwork is visible only during review.</p>}
      {!redesign && !(pair && sideBySide) && <label>Zoom · {zoom}×<input {...tour('zoom')} type="range" min="1" max="5" step=".5" value={zoom}
        aria-label="Zoom" onChange={e => scale(Number(e.target.value))} /></label>}
      {mode?.kind === 'mask' && <>
        {mode.edge && zoom > 1 && (['x', 'y'] as const).map(axis => <label key={axis}>{axis === 'x' ? 'Move across' : 'Move down'}
          <input type="range" min="0" max="1" step=".01" value={mode.edge!.at[axis]} disabled={mode.drawing}
            onChange={e => {
              const value = Number(e.target.value);
              review(current => current?.kind === 'mask' && current.edge
                ? { ...current, edge: { ...current.edge, at: { ...current.edge.at, [axis]: value } } } : current);
            }} /></label>)}
        {mode.edge?.fill && <p>Paint over what is wrong. The scene shows the shaded part, so it can’t be filled.</p>}
        <div className="scene-row">{(['keep', 'remove'] as const).map(name =>
          <Button key={name} {...tour(name)} data-review-start={mode.edge && tool === name ? '' : undefined} aria-pressed={tool === name} onClick={() => choose(name)}>
            {mode.edge?.fill ? name === 'keep' ? 'Fill' : 'Erase' : name === 'keep' ? 'Keep' : 'Remove'}
          </Button>)}</div>
        <label>Radius · {radius} source px<input {...tour('radius')} type="range" min="1" max="36" value={radius}
          onChange={e => resize(Number(e.target.value))} /></label>
        <div className="scene-row">
          <Button disabled={!marks.length || mode.drawing} onClick={() => paint(list => list.slice(0, -1))}>Undo mark</Button>
          <Button {...tour('refine-marks')} aria-busy={busy} disabled={!ready || !marks.length || mode.drawing || submitted(mode)} tone="primary"
            onClick={() => { void refine({ kind: 'mask', marks }); }}>{mode.edge?.fill ? 'Fill' : 'Refine'} marked area</Button>
        </div>
        {!mode.drawing && submitted(mode) && <p>These marks were submitted. Change them to {mode.edge?.fill ? 'fill' : 'refine'} again.</p>}
      </>}
      {item && !redesign && (pair ? <div className="scene-row" role="group" aria-label="View" ref={pairView}>
        <Button {...tour('side-by-side')} aria-pressed={sideBySide} onClick={() => setSideBySide(true)}>Side by side</Button>
        <Button {...tour('in-scene')} aria-pressed={!sideBySide} onClick={() => { isolate(false); setSideBySide(false); }}>In scene</Button>
      </div> : <div className="scene-row">
        <Button {...tour('isolated')} aria-pressed={isolated} onClick={() => isolate(true)}>Isolated</Button>
        <Button {...tour('in-scene')} aria-pressed={!isolated} onClick={() => isolate(false)}>In scene</Button>
      </div>)}
      {item && !redesign && <>
        {outdated ? <Button disabled={pending} onClick={() => compareCandidate(item.artwork.variant.id, item.jobId, selected)}>
          Compare latest placement</Button>
          : item.superseded ? <p>Another version is selected. This candidate is preserved.</p>
          : <Button {...tour('apply')} tone="primary" disabled={!ready || pending || item.current === item.artwork.variant.id}
            onClick={() => {
            controller.applyCandidate(item.currentRevision, document.apply(item, true));
            select(selected);
          }}>Apply candidate</Button>}
      </>}
      {item && pair && <>
        <p className="shape-warning">The whole prop was painted again. Check the details away from your drawing before you apply.</p>
        {/* Painting from a drawing needs the local generator. */}
        {!account.generationDisabled && account.localMaterialRouting && canRedesign && <>
          <Button disabled={!ready || pending || !!outdated || item.current !== item.variantId || !room || painting.has(selected)}
            onClick={() => draw(selected, pair.prompt, pair.drawing, true)}>Try again</Button>
          <p className="shape-quiet">Paints the same drawing again. Each try comes out a little different.</p>
          <Button disabled={pending || !!outdated || item.current !== item.variantId || !room || painting.has(selected)}
            onClick={() => draw(selected, pair.prompt, pair.drawing)}>Edit the drawing</Button>
        </>}
      </>}
      {!redesign && <Button {...tour('close-review')} onClick={closeReview}>{pair ? 'Discard' : 'Done reviewing'}</Button>}
    </>}
    {targetDetails && (!showArtwork || targetDetails !== displayedPair) &&
      <section className="comparison-artwork" aria-label="Saved comparison details">
        <div className="comparison-heading"><h4>{scene.hierarchy.elements.find(layer =>
          layer.id === targetDetails.receipt.request.elementId)?.name}</h4>{showInChat(targetDetails)}</div>
        <blockquote>{targetDetails.receipt.request.prompt}</blockquote>
        {methodDetails(targetDetails)}
      </section>}
    {showArtwork && <section className="comparison-artwork" aria-label="Saved redesign artwork">
      <div className="comparison-heading">
        <h4>Artwork · comparison #{selectedGroups.indexOf(displayedPair.receipt) + 1}</h4>{showInChat(displayedPair)}
      </div>
      {!inspection && selectedGroups.length > 1 && <label>Saved comparisons
        <SelectField value={displayedPair.receipt.request.actionId} onChange={e => {
          setDetailsTarget(undefined);
          showDetails(undefined);
          chooseGroup(e.target.value);
        }}>
          {selectedGroups.map((group, index) => <option key={group.request.actionId} value={group.request.actionId}>
            {index + 1} · {group.request.prompt.slice(0, 60)}
          </option>)}
        </SelectField>
      </label>}
      <blockquote>{displayedPair.receipt.request.prompt}</blockquote>
      <div className={'comparison-original conversation-method' + (displayedPair.original.live ? ' in-scene' : '')}>
        {thumb(displayedPair.original.variantId, 'Original')}
        <strong>Original</strong>
        <Chip variant={displayedPair.original.live ? 'good' : undefined} className={displayedPair.original.live ? 'live' : undefined}>
          {displayedPair.original.live ? 'In scene' : 'Saved'}
        </Chip>
      </div>
      {!inspection && !originalActive && canRedesign && <Button disabled={!controller.editable} onClick={() =>
        controller.edit({ target: selected, edit: { type: 'SelectVariant', variantId: displayedPair.original.variantId } })
      }>Restore Original</Button>}
      {!inspection && !canRedesign && protectionReason && <p>{protectionReason}</p>}
      {displayedPair.methods.map(method => methodRow(displayedPair, method, false, true))}
      {!inspection && !originalActive && canRedesign && displayedPair.methods.length > 1 &&
        <p>Restore Original and compare again to apply another result. Ready results stay saved.</p>}
      {methodDetails(displayedPair)}
    </section>}
    {mode?.kind === 'mask' && !inspection && <p role="alert">
      {mode.edge ? 'The layers changed. Go back to the ones you marked to resume, or start a new correction.'
        : `Artwork changed. Select ${mode.id} to resume these marks, or start a new correction.`}
    </p>}
    {(!inspection || mode?.kind !== 'mask') && variant && <>
      {flags.map(flag => <div key={flag.issueId} className="live-issue">
        <p>{flag.text}</p>
        {!account.generationDisabled && repaintable &&
          <label>Retry method<SelectField value={strategies.get(flag.issueId) ?? ''}
            onChange={e => setStrategies(new Map(strategies).set(flag.issueId, e.target.value))}>
            <option value="">Saved method</option>
            {repaintable.kind !== 'background' ? <>
              <option value="extract">Extract again</option>
              <option value="regenerate">{repaintable.kind === 'frame' ? 'Regenerate frame' : 'Regenerate'}</option>
            </> : <>
              <option value="reconstruct">Local fill</option><option value="inpaint">Regenerate entire background</option>
            </>}
          </SelectField></label>}
        {repaintable && <Button disabled={!ready || account.generationDisabled} onClick={() => { void send('/jobs/' + flag.jobId + '/control', {
          kind: 'retryElement', issueId: flag.issueId, elementId: selected, strategy: strategies.get(flag.issueId) || undefined,
        }); }}>Retry element</Button>}
      </div>)}
      {!account.generationDisabled && element?.kind === 'prop' && variant.maskId && canRedesign && <Button {...tour('refine')} disabled={pending} onClick={() =>
        { void show(selected, async () => {
          await document.image(variant.sourceId, variant.crop.source);
          return { kind: 'mask', id: variant.id, marks: [] };
        }); }}>Refine cutout</Button>}
      {canRedesign && candidates.map(({ variantId, jobId }, i) => <Button key={jobId} {...!i && tour('candidate')} disabled={pending}
        onClick={() => compareCandidate(variantId, jobId)}>Compare candidate {i + 1}</Button>)}
    </>}
    {(!inspection || mode?.kind !== 'mask') && edge && <>
      {!account.generationDisabled && isEdgeLayer(edge) && <Button disabled={!controller.editable || pending} {...edgeControl('refine', () => {
        const concept = splitConcept(scene);
        if (concept) void show(selected, async () => {
          await document.image(concept, scene.layouts.landscape.size);
          return { kind: 'mask', id: edgeKey(scene, edge), marks: [], edge: { layer: edge, at: { x: .5, y: .5 } } };
        }, 1);
      })}>Refine</Button>}
      {!account.generationDisabled && account.tighterEdge && edge === 'reels' && <Button disabled={!controller.editable || pending}
        onClick={() => {
          void send('/splits/repairs', { revisionId: scene.revisionId, layer: 'reels', tighter: true }, `${edgeKey(scene, 'reels')} tighter`);
        }}>Try a tighter edge</Button>}
      {!account.generationDisabled && loadMethods && isFillLayer(edge) && <Button disabled={!controller.editable || pending} {...edgeControl('fill', () => {
        choose('keep');
        void show(selected, () => Promise.resolve({ kind: 'mask', id: edgeKey(scene, edge, true), marks: [], edge: { layer: edge, at: { x: .5, y: .5 }, fill: true } }), 1);
      })}>Local fill</Button>}
      {splits.candidates(edge).map(({ repaired }, i) => <Button key={repaired.id} disabled={pending || !controller.editable}
        {...edgeControl(repaired.id, () => splits.compare(repaired.id))}>Compare candidate {i + 1}</Button>)}
      {splits.refined && <Button disabled={!ready || splits.restoring} onClick={splits.restore}>Restore Original</Button>}
    </>}
  </div>;
  const chat = useConversationChat({
    conversation, reader, selected, renderIssue,
    select: id => { if (!mode) select(id); },
    available: (pair, jobId) => {
      const { actionId, elementId } = pair.receipt.request;
      if (resolveTarget({ actionId, elementId, ...(jobId && { jobId }) })) return true;
      fail('This saved comparison or method is no longer available.');
      return false;
    },
    targetName: pair => scene.hierarchy.elements.find(layer => layer.id === pair.receipt.request.elementId)?.name ?? 'Saved prop',
    thumbnail: pair => <>{thumb(pair.original.variantId, 'Original')}
      {pair.methods.flatMap(method => method.candidate
        ? [thumb(method.candidate.variantId, methodName(method.member))] : [])}</>,
    card: (pair, open, actionable) => {
      const group = pair.receipt;
      const jobs = pair.methods.flatMap(method => method.job ? [method.job] : []);
      const single = group.request.intent === 'material';
      const bothBlocked = !single && jobs.length === pair.methods.length && jobs.every(job => job.state === 'blocked');
      const needsRecovery = jobs.some(endedWithoutResult);
      const readyCount = pair.methods.filter(method => method.candidate).length;
      const liveMethod = pair.methods.find(method => method.live);
      const viewedMethod = pair.methods.find(method => method.viewed);
      const warningCount = pair.methods.reduce((count, method) => count + method.warnings.length, 0);
      const blocked = pair.methods.filter(method => method.availability === 'blocked').length;
      return <>
        <div className="conversation-chips">
          <Chip variant={liveMethod ? 'good' : undefined} className={liveMethod ? 'live' : undefined}>
            {pair.original.live ? 'Original in scene' : liveMethod
              ? methodName(liveMethod.member) + ' in scene' : 'Original saved'}
          </Chip>
          <Chip>{readyCount} ready</Chip>
          {warningCount > 0 && <Chip variant="attention"><WorkbenchIcon name="warning" small />{warningCount} {warningCount === 1 ? 'warning' : 'warnings'}</Chip>}
          {blocked > 0 && <Chip variant="danger">{blocked} blocked</Chip>}
          {viewedMethod && <Chip className="viewing">Viewing {methodName(viewedMethod.member)}</Chip>}
        </div>
        {bothBlocked && <p className="conversation-card-prompt" role="status">Both methods are blocked. Original and your prompt are saved.</p>}
        <div className="conversation-card-body" hidden={!open && !actionable}>
          <div className={'conversation-method conversation-original' + (pair.original.live ? ' in-scene' : '')} hidden={!open}>
            {open && thumb(pair.original.variantId, 'Original')}
            <strong>Original</strong><Chip variant={pair.original.live ? 'good' : undefined} className={pair.original.live ? 'live' : undefined}>{pair.original.live ? 'In scene' : 'Saved original'}</Chip>
          </div>
          {pair.methods.map(method => methodRow(pair, method, true, open || (actionable && !method.candidate)))}
          {open && !canChangePicture(scene, group.request.elementId) && <p>{pictureProtectionReason(scene, group.request.elementId)}</p>}
          {open && single && needsRecovery && <p>Original and your prompt are saved. Check the issue before trying a new prompt.</p>}
          {open && !single && group === displayedGroup && needsRecovery && advertisement?.intent === 'appearance' && <div>
            <p>Check the selected prop and Original after any local repair. A new comparison runs both methods
              with a fresh seed. This pair stays saved.</p>
            <GenerationReady.Consumer>{canGenerate =>
              <Button disabled={!ready || !canGenerate || !!inspection || pending || !eligible || !!unverified ||
                !pairsSettled || variant?.id !== group.request.variantId} onClick={() => { void submitComparison(group.request.prompt); }}>
                Start a new comparison
              </Button>}
            </GenerationReady.Consumer>
          </div>}
        </div>
        {open && <div className="conversation-card-links">
          <Button tone="quiet" size="small" onClick={() => jump('Inspector', pair, viewedMethod?.member.jobId)}>Method details</Button>
          {scene.hierarchy.elements.some(layer => layer.id === group.request.elementId) &&
            <Button tone="quiet" size="small" wrap onClick={() => {
              if (selected !== group.request.elementId) select(group.request.elementId);
            }}>Select {scene.hierarchy.elements.find(layer => layer.id === group.request.elementId)?.name}</Button>}
        </div>}
      </>;
    },
  });
  return <SceneEditor controller={controller} title={project.name} session={document.session}
    wholeGame={!!account.wholeGame}
    sceneLighting={account.sceneLighting}
    artwork={document.artwork} controls={tours ?? status} account={accountControls} production={{
      selected, currentArtwork, keepChatDuringReview: !!redesign && pointerChatPreview.current, stripEdge: splits.stripEdge,
      preferredChatWidth: symbolsFlow.mode !== 'scene' ? 300 : undefined,
      canvasOverride: symbolsFlow.mode === 'names' ? symbolsFlow.renderNamesPage()
        : symbolsFlow.mode === 'wait' ? symbolsFlow.renderWaitPage()
        : symbolsFlow.mode === 'check' ? symbolsFlow.renderCheckPage()
        : undefined,
      wrapCanvas: symbolsFlow.mode === 'look' ? canvas => symbolsFlow.renderLookTilesAndFooter(canvas) : undefined,
      inspectorOverride: symbolsFlow.mode === 'look' ? symbolsFlow.renderLookInspector() : undefined,
      disableSceneTools: symbolsFlow.mode === 'names' || symbolsFlow.mode === 'wait' || symbolsFlow.mode === 'check',
      inspection: symbolsFlow.mode === 'look'
        ? symbolsFlow.inspection
        : redesign && inspection && element ? {
        ...inspection,
        sides: [originalActive ? 'Original' : 'Original · saved', redesign.method + (reviewMethod?.live ? ' · in scene' : ' · candidate')],
        previewStatus: `Previewing ${redesign.method} on ${element.name} · ${reviewMethod?.live ? 'in scene' : 'not applied'}`,
      } : inspection, inspector: <>
        {account.wholeGame && symbolsFlow.mode === 'scene' && element?.kind === 'reels' && !inspection && symbolsFlow.renderInspectorPanel()}
        {inspector}
      </>, pending, reviewControls: symbolsFlow.mode === 'look' ? <></> : mode?.kind === 'splits' ? splits.controls : reviewControls,
      maskActions: mode?.kind === 'mask' ? <div className="mask-footer-controls">
        <div className="scene-row">
          {(['keep', 'remove'] as const).map(name =>
            <Button key={name} data-review-start={mode.edge && tool === name ? '' : undefined} aria-pressed={tool === name} onClick={() => choose(name)}>
              {mode.edge?.fill ? name === 'keep' ? 'Fill' : 'Erase' : name === 'keep' ? 'Keep' : 'Remove'}
            </Button>)}
          <Button disabled={!marks.length || mode.drawing} onClick={() => paint(list => list.slice(0, -1))}>Undo mark</Button>
        </div>
        <div className="scene-row">
          <Button aria-busy={busy} disabled={!ready || !marks.length || mode.drawing || submitted(mode)} tone="primary"
            onClick={() => { void refine({ kind: 'mask', marks }); }}>{mode.edge?.fill ? 'Fill' : 'Refine'} marked area</Button>
          <Button onClick={closeReview}>Done reviewing</Button>
        </div>
      </div> : undefined,
      onReviewControlsReady: focusReviewControls,
      exitInspection: symbolsFlow.mode === 'look' ? () => symbolsFlow.setMode('scene') : shape.step ? shape.save : closeReview,
      exitLabel: symbolsFlow.mode === 'look' ? 'Back to the scene' : shape.step ? 'Save for later' : redesign ? 'Keep original' : pair ? 'Discard' : 'Done reviewing',
      exitInspectionOnEscape: symbolsFlow.mode !== 'look' && mode?.kind !== 'mask' && !shape.step, actionError: error,
      select: id => {
        // A drag reselects its target even while the mask is suspended.
        if (id !== selected || mode?.kind !== 'mask') select(id);
      },
      toolbar: symbolsFlow.mode === 'scene'
        ? <><Button tone="quiet" disabled={!concept} onClick={() => compare('')}>Compare concept</Button>{splits.toolbar}</>
        : null,
      dialog: splits.dialog,
      flag: id => {
        const issue = issues.findLast(issue => issue.elementId === id);
        const name = scene.hierarchy.elements.find(e => e.id === id)?.name;
        const blockedCandidate = !!issue && !!candidateIssueResult(id, issue.jobId) && !canChangePicture(scene, id);
        return issue && !blockedCandidate && <Button {...tour(`flag-${id}`)} className="live-flag" aria-label={'Inspect ' + name} title={issue.text}
          onClick={() => compareIssue(issue, issue.jobId)}>!</Button>;
      },
      chatHeader: chat.header, chatTop: chat.top, chatRail: chat.rail,
      chatFooter: symbolsFlow.mode !== 'scene' ? undefined
        : chat.latest || (inspection ? redesign || shape.step : !account.generationDisabled) ? canGenerate =>
        <>{chat.latest}{inspection && redesign ? <div className="conversation-composer">
        <p>Reviewing a candidate. Apply it or keep the original to write a new prompt.</p>
      </div> : shape.step ? <div className="conversation-composer">
        <p>{painting.has(shape.step.elementId) ? 'Working on ' + shape.step.name + '.'
          : 'Drawing a change. Finish or close it in the Inspector to write a new prompt.'}</p>
      </div> : !inspection && !account.generationDisabled && <div {...tour('composer')} className="conversation-composer">
      {!account.generationDisabled && element?.kind === 'prop' && variant && canRedesign && !inspection && (() => {
        // Without the local worker only a shape request is named, to say why it falls back.
        const planned = prompt.trim() ? planRefinementRoute(prompt, element.name, variant, !!account.localMaterialRouting, !!room) : undefined;
        const fallback = planned?.kind === 'default' && (planned.reason === 'shape-hosted' || planned.reason === 'shape-room');
        const plannedRoute = account.localMaterialRouting || fallback ? planned : undefined;
        const draws = plannedRoute?.kind === 'shape';
        return <>
        <label>Refine {element.name}<TextAreaField {...tour('prompt')} className="live-prompt" aria-label="Refinement prompt" rows={2}
          placeholder="Describe how the finished prop should look…"
          value={prompt} maxLength={8192} onChange={e => {
            const text = e.target.value;
            write(previous => new Map(previous).set(selected, { text }));
          }} /></label>
        {plannedRoute && <p className="conversation-route" data-refinement-route={plannedRoute.workflow.id} aria-live="polite">
          Will run: <strong>{plannedRoute.method}</strong>
          {plannedRoute.kind === 'color' ? ' (offline whole-prop recolor)'
            : plannedRoute.kind === 'material' ? ' (local material surface redesign)'
            : plannedRoute.kind === 'shape' ? <>, from your drawing<span className="conversation-why">Shape change. You
              draw the new outline first. Then the whole prop is painted again from your drawing.</span></>
            : plannedRoute.reason === 'shape-hosted' ? <span className="conversation-why">A shape change needs Structure
              Control, which isn’t available in the hosted app. The outline may stay the same.</span>
            : plannedRoute.reason === 'shape-room' ? <span className="conversation-why">A shape change needs empty space
              around the prop. {element.name} fills its source picture, so the outline may stay the same.</span>
            : plannedRoute.reason === 'figure' ? ' (figures and garments stay on standard variant)'
            : plannedRoute.reason === 'pattern' ? ' (surface patterns stay on standard variant)'
            : plannedRoute.reason === 'structural' ? ' (structural changes stay on standard variant)'
            : ''}
        </p>}
        {draws ? <Button {...tour('draw')} tone="primary" disabled={!ready || !canGenerate || pending || painting.has(selected)}
          onClick={() => draw(selected, prompt.trim())}>Draw the change</Button>
          : <Button {...tour('generate')} disabled={!ready || !canGenerate || !prompt.trim()}
            onClick={() => { void refine({ kind: 'prompt', prompt }); }}>Generate variant</Button>}
        {saved && account.localMaterialRouting && <Button tone="quiet" disabled={!ready || !canGenerate || pending}
          onClick={() => draw(selected, saved.prompt, saved.drawing)}>
          {painting.has(selected) ? 'Show painting progress' : 'Continue saved drawing'}</Button>}
        {advertisement?.enabled && (eligible || (!material && ownGroup)) && <div className="live-issue">
          {material ? <>
            <strong>Local trial · Material only</strong>
            <p>Generate one candidate for this prop. The original stays in place until you apply the result.
              Figures and structural edits are unsupported.</p>
          </> : <>
            <strong>Local trial · Appearance only</strong>
            <p>Run two jobs on the same prop, one with Structure Control and one with Kontext. {advertisement.limit}</p>
          </>}
          {unverified ? <Button disabled={!ready || !canGenerate || unverified.elementId !== selected
            || unverified.variantId !== variant.id} onClick={() => { void submitComparison(unverified.prompt, unverified); }}>
            Recheck comparison submission</Button>
            : material ? <Button disabled={!ready || !canGenerate || !eligible || !pairsSettled || !prompt.trim()}
              onClick={() => { void submitComparison(prompt); }}>Try Structure Control</Button>
            : !ownGroup && <Button disabled={!ready || !canGenerate || !eligible || !prompt.trim()}
              onClick={() => { void submitComparison(prompt); }}>Compare both</Button>}
        </div>}
      </>;
      })()}
        {!account.generationDisabled && !edge && (!scene.hierarchy.elements.some(e => e.kind === 'prop') && !splits.known
          ? <p>This scene has no props to refine.</p>
          : !canRedesign && protectionReason ? <p>{protectionReason}</p>
          : element?.kind !== 'prop' && <p>{scene.hierarchy.elements.some(e => e.kind === 'prop')
            ? 'Select a prop to refine it.' : `Select the Foreground${scene.hierarchy.elements.some(e => e.kind === 'frame')
            ? ', the Frame' : ''} or Runtime reels to refine its edge.${loadMethods ? ` Local fill paints hidden areas of ${(['background', 'panel', 'frame'] as const)
            .filter(kind => scene.hierarchy.elements.some(e => e.kind === kind)).map(kind => 'the ' + repairLayerText[kind]).join(', ').replace(/, (?=[^,]*$)/, ' and ')}.` : ''}`}</p>)}
      </div>}</> : undefined,
      destination: navigation && { side: navigation.side, reveal: pane => {
        navigate(undefined);
        const pair = resolveTarget(navigation.target);
        if (!pair) {
          fail('This saved comparison or method is no longer available.');
          return;
        }
        const { jobId, actionId } = navigation.target;
        if (navigation.side === 'Chat') {
          chat.revealComparison(pair, jobId);
          return;
        }
        const details = pane.querySelector(`[data-comparison-details="${CSS.escape(actionId)}"]`);
        const destination = jobId
          ? details?.querySelector<HTMLElement>(`[data-method-job="${CSS.escape(jobId)}"]`)
          : details?.querySelector<HTMLButtonElement>('button');
        if (destination) destination.focus();
        else {
          fail('Method details are unavailable in the current Inspector.');
          pane.querySelector<HTMLButtonElement>('.workbench-collapse')?.focus();
        }
      }},
    }} chat={(_, canGenerate) => <>
      <div className="conversation-project"><GenerationReady value={ready && canGenerate}>{info(controller.ready ? scene : undefined)}</GenerationReady>{onNewProject && conceptId && <Button disabled={creatingProject || offline || controller.dirty}
        title={controller.dirty ? 'Save or discard changes before creating a new project.' : undefined} onClick={() => {
        if (creatingProject || offline || controller.dirty) return;
        setCreatingProject(true);
        fail('');
        void onNewProject(conceptId, () => !controller.dirty).catch(err => {
          setCreatingProject(false);
          if (denied(err)) expire();
          else fail(err instanceof BuildRefused ? err.message : 'Could not create a new project. Try again.');
        });
      }}>New project from this concept</Button>}</div>
      {!account.generationDisabled && snapshot.jobs.filter(job => job.state === 'blocked' && !job.comparisonId).map(job =>
        <Blocked key={job.id} document={document} jobId={job.id} jobs={snapshot.jobs}
          {...{ scene, signal, expire, send }} ready={ready && canGenerate}
          redraw={account.localMaterialRouting && !shape.step && !mode ? draw : undefined}
          painting={elementId => painting.has(elementId)} />)}
      <GenerationReady value={ready && canGenerate}>{symbolsFlow.chatCard}{chat.timeline}</GenerationReady>
    </>} />;
}
