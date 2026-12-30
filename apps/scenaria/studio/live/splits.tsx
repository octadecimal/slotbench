import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { JobView, type BuiltScene, type JobSnapshot } from '../../../../libs/scenaria/contracts/index.ts';
import { JobHttpError } from '../../../../libs/scenaria/job-client/index.ts';
import { createSceneRenderer, sceneView } from '../../../../libs/scenaria/renderer/index.ts';
import { FinishedSplits, reelLength, shownSplit, showSplit, swapTo } from '../../../../libs/scenaria/scene/index.ts';
import { repairLayerText, shownLayers, splitMethodText, type RepairLayer, type SplitMethod } from '../../../../libs/scenaria/splits/saved.ts';
import { Button, Chip, dialogActionsClassName, dialogClassName, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import { SplitChoice, useSplitChoice, type Splits } from '../concept/SplitChoice.tsx';
import { BuildRefused } from '../concept/plan.ts';
import { denied } from '../home/http.ts';
import type { Inspection } from '../scene/Canvas.tsx';
import type { SceneController } from '../scene/controller.ts';
import type { Turn } from '../scene/spin.ts';
import { useSpin } from '../scene/useSpin.ts';
import { WorkbenchIcon } from '../Workbench.tsx';
import { endedWithoutResult } from './Blocked.tsx';
import type { DocumentSession } from './session.ts';
import '../concept/concept.css';

type Renderer = Awaited<ReturnType<typeof createSceneRenderer>>;
type Load = Splits['load'];

function when(createdAt: string) {
  return new Date(createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

type Shown = readonly { label: string; scene: BuiltScene }[];

/** Two scenes next to each other, with their reels turning together. */
function Boards({ scenes, artwork, spinning, onDraw }: {
  scenes: Shown; artwork: DocumentSession['artwork']; spinning: boolean;
  /** Told what both boards show, or nothing when either couldn't be drawn. */
  onDraw: (scenes: Shown | undefined) => void;
}) {
  const hosts = useRef<(HTMLDivElement | null)[]>([]);
  const [renderers, setRenderers] = useState<Renderer[]>();
  const [error, fail] = useState('');
  const turn = useRef<Turn>({ offset: 0 });
  const paint = useRef<() => void>(undefined);
  useEffect(() => {
    let disposed = false;
    const canvases = hosts.current.flatMap(host => host ? [host.appendChild(document.createElement('canvas'))] : []);
    const made = canvases.map(canvas => createSceneRenderer(canvas));
    Promise.all(made).then(found => { if (!disposed) setRenderers(found); },
      () => { if (!disposed) fail('WebGL is unavailable. Check graphics support and reopen.'); });
    return () => {
      disposed = true;
      paint.current = undefined;
      // Each one that did start gives its canvas back, even if the other didn't.
      for (const one of made) one.then(renderer => renderer.destroy(), () => {});
      for (const canvas of canvases) canvas.remove();
      setRenderers(undefined);
    };
  }, []);
  useLayoutEffect(() => {
    if (!renderers) return;
    paint.current = () => {
      try {
        for (const [i, renderer] of renderers.entries()) {
          renderer.render(sceneView(scenes[i]!.scene, undefined, turn.current.offset), artwork());
        }
        fail('');
        onDraw(scenes);
      } catch {
        fail('Artwork unavailable. Check the loaded scene.');
        onDraw(undefined);
      }
    };
    paint.current();
  }, [renderers, scenes, artwork, onDraw]);
  useEffect(() => () => onDraw(undefined), [onDraw]);
  useSpin({ turn, paint, spinning, length: reelLength(scenes[0]!.scene.grid, scenes[0]!.scene.symbols) });
  return <div className="split-boards">
    {scenes.map(({ label }, i) => <figure key={i} aria-label={label}>
      <figcaption>{label}</figcaption>
      <div ref={host => { hosts.current[i] = host; }} />
    </figure>)}
    {error && <FieldError id="split-boards-error">{error}</FieldError>}
  </div>;
}

function Ask({ load, inUse, localV5, start, cancel }: {
  load: Load; inUse: SplitMethod | undefined; localV5: boolean | undefined; start: (method: SplitMethod) => Promise<string | undefined>; cancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  const splits = { load, again: inUse, localV5 };
  const choice = useSplitChoice(splits);
  const [refused, refuse] = useState('');
  const [busy, wait] = useState(false);
  // A layout effect ends before the dialog is removed, so closing it returns the focus to what opened it.
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog className={dialogClassName({ part: 'sheet', className: 'cr-confirm' })} ref={dialog} aria-labelledby={id} onCancel={cancel}>
    <h2 id={id} className={dialogClassName({ part: 'title' })}>Split the picture again?</h2>
    <p className="split-guide">The scene stays as it is while this runs, and you can keep editing. Then you compare the two and choose.</p>
    <p className="split-guide">Every try is different, with the same way too. It can fix a layer that went wrong, or come out much the same.</p>
    {refused && <FieldError id={id + '-refused'}>{refused}</FieldError>}
    <SplitChoice splits={splits} choice={choice} />
    <div className={dialogActionsClassName()}>
      <Button onClick={cancel}>Cancel</Button>
      {/* It keeps the focus while it can't be used, so a refusal leaves the keyboard in the dialog. */}
      <Button tone="primary" aria-disabled={!choice.ready || busy} onClick={() => {
        const { method } = choice;
        if (!method || !choice.ready || busy) return;
        wait(true);
        refuse('');
        void start(method).then(problem => {
          if (problem === undefined) return;
          refuse(problem);
          choice.check();
          wait(false);
        });
      }}>Split again</Button>
    </div>
  </dialog>;
}

/** Splitting a finished scene's picture again, correcting an edge, and comparing any of the results with the scene. */
export function useSplits({ scene, controller, document, snapshot, entries, ready, load, localV5, open, show, close, applying: leaving, tell, signal, expire, refresh }: {
  scene: BuiltScene; controller: SceneController; document: DocumentSession; snapshot: JobSnapshot;
  entries: JobSnapshot['chat']['entries']; ready: boolean; load: Load | undefined; localV5: boolean | undefined;
  open: boolean; show: () => void; close: () => void; applying: () => void; tell: (problem: string) => void;
  signal: AbortSignal; expire: () => void; refresh: () => Promise<void>;
}) {
  const [asking, ask] = useState(false);
  const [started, follow] = useState<string>();
  const [chosen, choose] = useState<string>();
  const [hidden, hide] = useState<ReadonlySet<string>>(new Set());
  const [spinning, spin] = useState(false);
  const [found, find] = useState<FinishedSplits & { revision: string }>();
  const [pictured, picture] = useState<string>();
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [drawn, draw] = useState<Shown>();
  const [applying, hold] = useState(false);
  const [restoring, bringBack] = useState(false);
  // Read from handlers that an earlier render made.
  const saving = useRef(false);
  const request = useRef<{ method: SplitMethod; requestId: string }>(undefined);
  // The server has it, so it started even if the reply was lost. The next one is a new split.
  useEffect(() => {
    const job = snapshot.jobs.find(({ requestId }) => requestId === request.current?.requestId);
    if (!job) return;
    request.current = undefined;
    follow(job.id);
    ask(false);
  }, [snapshot]);

  const { size } = scene.layouts.landscape;
  const { maskId } = scene.grid;
  const isSplit = !!shownSplit(scene, {});
  const repairs = isSplit ? snapshot.jobs.flatMap(({ result }) => result?.kind === 'repair' ? [result] : [])
    .sort((a, b) => a.repaired.createdAt.localeCompare(b.repaired.createdAt)) : [];
  const saved = isSplit ? snapshot.jobs.flatMap(({ result }) => result && 'split' in result && result.split ? [result.split] : [])
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : [];
  // A scene that uses a corrected edge still belongs to the split it corrects.
  const shown = shownLayers(maskId, saved, repairs);
  const inUse = saved.find(split => split.id === shown?.of);
  const offered = !!load && !!inUse;
  const refined = !!inUse && shown?.shown !== inUse;
  const stripEdge = refined && repairs.some(({ of, layer }) => of === inUse?.id && layer === 'reels');
  /** The corrected edges of one layer that this scene can use, oldest first. */
  const repairsOf = (layer: RepairLayer) => repairs.filter(repair => repair.of === inUse?.id && repair.layer === layer);
  const again = new Set(entries.flatMap(({ jobId, message }) => message.kind === 'action' && message.action.kind === 'splitAgain' ? [jobId] : []));
  if (started) again.add(started);
  const running = snapshot.jobs.some(job => again.has(job.id) && job.state !== 'completed' && !endedWithoutResult(job));
  const comparing = open && isSplit;

  // The scene can change while it is compared, here or in another tab.
  const revision = comparing && !controller.dirty ? scene.revisionId : undefined;
  useEffect(() => {
    if (!revision) return;
    let active = true;
    fail(false);
    document.read('/splits', FinishedSplits).then(result => { if (active) find({ ...result, revision }); }, (error: unknown) => {
      if (!active || signal.aborted) return;
      if (denied(error)) expire();
      else fail(true);
    });
    return () => { active = false; };
  }, [document, revision, saved.length, repairs.length, attempt, signal, expire]);
  const repair = repairs.find(({ repaired }) => repaired.id === chosen);
  const offer = comparing ? [...found?.splits ?? [], ...found?.repairs ?? []].find(split => split.id === chosen) : undefined;
  const offerId = offer?.id;
  useEffect(() => {
    if (!offer) return;
    let active = true;
    Promise.all([...Object.values(offer.layers).map(document.variant), document.image(offer.maskId, size)])
      .then(() => { if (active) picture(offer.id); }, () => { if (active && !signal.aborted) fail(true); });
    return () => { active = false; };
    // A split's pictures never change.
  }, [document, offerId, attempt, signal]);

  const last = found?.last;
  const next = useMemo(() => {
    if (!offer || !last || pictured !== offer.id) return;
    const copy = structuredClone(scene);
    if (showSplit(copy, swapTo(scene, offer, last))) return copy;
  }, [scene, offer, last, pictured]);
  const layerNames: Readonly<Record<RepairLayer, string>> = { ...repairLayerText, reels: 'Runtime reels' };
  const name = (of: NonNullable<typeof repair>) => `${layerNames[of.layer]} candidate ${repairs.filter(other =>
    other.of === of.of && other.layer === of.layer).indexOf(of) + 1}`;
  const label = offer && `${repair ? name(repair) : splitMethodText[offer.method].name} · ${when(offer.createdAt)}`;
  const scenes = useMemo(() => {
    if (!next || !label) return;
    const without = (shown: BuiltScene) => {
      const copy = structuredClone(shown);
      for (const id of hidden) {
        const placement = copy.layouts.landscape.placements[id];
        if (placement) placement.visible = false;
      }
      return copy;
    };
    return [{ label: 'Current scene', scene: without(scene) }, { label, scene: without(next) }];
  }, [scene, next, label, hidden]);

  /** Compares one finished split, or the latest that the scene doesn't show. */
  function compare(id = (saved.findLast(split => split !== inUse) ?? inUse)?.id) {
    if (saving.current) return;
    choose(id);
    hide(new Set());
    spin(false);
    fail(false);
    show();
  }
  async function start(method: SplitMethod) {
    // A lost reply can be asked for again without starting a second split.
    if (request.current?.method !== method) request.current = { method, requestId: crypto.randomUUID() };
    try {
      const job = JobView.parse(await document.send('/splits', request.current));
      request.current = undefined;
      follow(job.id);
      ask(false);
      return;
    } catch (error) {
      if (denied(error)) expire();
      if (error instanceof BuildRefused || (error instanceof JobHttpError && [400, 409].includes(error.status))) request.current = undefined;
      return error instanceof BuildRefused ? `The split didn’t start. ${error.message}`
        : error instanceof JobHttpError && error.status === 409 ? 'The split didn’t start. Another one is still going. Check it in Chat.'
        : 'The split wasn’t confirmed. Try again.';
    } finally {
      if (!signal.aborted) await refresh();
    }
  }
  const current = !!found && found.revision === scene.revisionId;
  // The server refuses it too. The layers of another split don't fit a corrected edge.
  const foreign = !!repair && repair.of !== inUse?.id;
  const pendingApply = useRef<Promise<boolean> | undefined>(undefined);
  function finish(applied: Promise<boolean> | undefined) {
    if (!applied) return;
    leaving();
    pendingApply.current = applied;
    saving.current = true;
    hold(true);
    void applied.then(done => {
      if (pendingApply.current === applied) {
        pendingApply.current = undefined;
        saving.current = false;
        hold(false);
      }
      if (done && !signal.aborted) close();
    });
  }
  /** Shows the split's own layers again. */
  async function restore() {
    const reels = scene.hierarchy.elements.find(e => e.kind === 'reels');
    if (!inUse || !reels || restoring) return;
    bringBack(true);
    try {
      const { splits, last } = await document.read('/splits', FinishedSplits);
      const own = splits.find(({ id }) => id === inUse.id);
      if (!own) throw new Error('The split is missing');
      await Promise.all([...Object.values(own.layers).map(document.variant), document.image(own.maskId, size)]);
      if (!signal.aborted) finish(controller.applyReviewed(scene.revisionId, { target: reels.id, edit: swapTo(scene, own, last) }));
    } catch (error) {
      if (denied(error)) expire();
      else if (!signal.aborted) tell('The original layers couldn’t be loaded. Try again.');
    } finally {
      if (!signal.aborted) bringBack(false);
    }
  }
  function apply() {
    const reels = scene.hierarchy.elements.find(e => e.kind === 'reels');
    if (!offer || !last || !reels || !current || foreign) return;
    finish(controller.applyReviewed(scene.revisionId, { target: reels.id, edit: swapTo(scene, offer, last) }));
  }

  /** Whether a layer, or a group it is in, is hidden where the layer is shown: in the scene, or in the split that adds it. */
  const hiddenInScene = (id: string): boolean => {
    const shown = scene.hierarchy.elements.some(e => e.id === id) ? scene : next;
    if (!shown) return false;
    const group = shown.hierarchy.elements.find(e => 'children' in e && e.children.includes(id));
    return shown.layouts.landscape.placements[id]?.visible === false || (!!group && hiddenInScene(group.id));
  };
  const layers = (['foreground', 'frame', 'reels', 'panel', 'background'] as const).flatMap(kind => {
    const layer = [scene, ...next ? [next] : []].map(({ hierarchy: { elements } }) => elements.find(e => e.kind === kind)).find(e => e !== undefined);
    return layer ? [layer] : [];
  });
  const changes = repair ? [] : offer && (['frame', 'panel'] as const).flatMap(kind => {
    const has = scene.hierarchy.elements.some(e => e.kind === kind), name = kind === 'frame' ? 'Frame' : 'Panel';
    return has === !!offer.layers[kind] ? [] : has ? [`${name} leaves the scene, because this split has none.`] : [`${name} is added.`];
  });
  const inspection: Inspection | undefined = comparing ? {
    label: repair ? 'Compare candidate' : 'Compare splits', view: sceneView(scene), crop: { x: 0, y: 0, ...size },
    overlay: scenes ? <Boards scenes={scenes} artwork={document.artwork} spinning={spinning} onDraw={draw} />
      : <div className="split-boards"><p role="status">{failed ? 'The layers couldn’t be loaded.' : 'Loading layers…'}</p></div>,
  } : undefined;
  const inspector = <>
    {repair ? <>
      <h3>{name(repair)}</h3>
      <p>Applying it changes every layer together, because they are cut from one picture.{repair.layer === 'reels' && ' Look at all four sides of both.'}</p>
      {foreign && <p>This corrects another split. Bring that split back first, then apply this.</p>}
    </> : <fieldset className="split-list" disabled={applying}>
      <legend>Finished splits</legend>
      {saved.map((split, i) => <label key={split.id} className="scene-choice">
        <input type="radio" name="finished-split" checked={split.id === chosen} onChange={() => choose(split.id)} />
        <span>{splitMethodText[split.method].name}<small>{when(split.createdAt)}{!i && ' · First build'}</small></span>
        {split === inUse && <Chip variant="good" className="live">{refined ? 'In scene, refined' : 'In scene'}</Chip>}
      </label>)}
    </fieldset>}
    {failed && <Button onClick={() => { retry(attempt + 1); }}>Try again</Button>}
    {changes?.map(text => <p key={text}>{text}</p>)}
    <fieldset className="split-list">
      <legend>Show in both</legend>
      {layers.map(({ id, name }) => {
        const off = hiddenInScene(id);
        return <label key={id} className="scene-choice">
          <input type="checkbox" checked={!off && !hidden.has(id)} disabled={off} onChange={event => {
            const rest = new Set(hidden);
            if (event.target.checked) rest.delete(id);
            else rest.add(id);
            hide(rest);
          }} />
          <span>{name}{off && <small>Hidden in the scene</small>}</span>
        </label>;
      })}
    </fieldset>
    <p>This only changes what you see here.</p>
  </>;
  const controls = <div className="comparison-controls">
    <Button className={'spin-button' + (spinning ? ' spinning' : '')} aria-label={spinning ? 'Stop both' : 'Spin both'} disabled={!scenes}
      onClick={() => spin(!spinning)}>
      <WorkbenchIcon name={spinning ? 'stop' : 'spin'} small />
      <span className="spin-label"><span>Spin both</span><span>Stop both</span></span></Button>
    <div className="comparison-decision">
      <Button tone="primary" disabled={!ready || !scenes || drawn !== scenes || !current || foreign || offer?.maskId === maskId} onClick={event => {
        event.currentTarget.closest('.workbench')?.querySelector<HTMLElement>('.workbench-scene')?.focus({ preventScroll: true });
        apply();
      }}>Apply</Button>
      <Button data-review-start disabled={applying && !controller.offline} onClick={() => {
        if (applying && controller.offline && controller.hasCandidate) {
          pendingApply.current = undefined;
          saving.current = false;
          hold(false);
          controller.abandonCandidate();
        }
        close();
      }}>Keep current scene</Button>
    </div>
  </div>;
  return {
    inspection, inspector, controls, compare, saving,
    /** Whether the split that made the shown layers is saved, so that an edge can be corrected. */
    known: !!inUse,
    candidates: repairsOf, refined, stripEdge, restoring: restoring || applying, restore: () => { void restore(); },
    toolbar: offered && <>
      <Button disabled={!ready || running} title={running ? 'A split is still going. Follow it in Chat.' : 'Split the approved concept into layers again'}
        onClick={() => ask(true)}>Split again</Button>
      {saved.length > 1 && <Button aria-pressed={comparing} disabled={comparing} onClick={() => compare()}>Compare splits</Button>}
    </>,
    dialog: asking && load && <Ask load={load} inUse={inUse?.method} localV5={localV5} start={start} cancel={() => ask(false)} />,
    note: load && !maskId && <p>This scene’s layers were painted from words, so its picture can’t be split again. A new project can use the new build.</p>,
  };
}
