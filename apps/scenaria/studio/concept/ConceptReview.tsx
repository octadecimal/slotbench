import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Brand } from '../BrandMark.tsx';
import { frameOpeningFits, frameRailClearanceMessage } from '../../../../libs/scenaria/contracts/index.ts';
import { Button, Comparison, dialogActionsClassName, dialogClassName, FieldError, TextAreaField } from '../../../../libs/scenaria/ui/index.tsx';
import { isSplitPlan, type SplitMethod } from '../../../../libs/scenaria/splits/saved.ts';
import { Workspace } from '../Workspace.tsx';
import { BuildRefused, setGrid, stillCurrent, validated, type Edit, type Plan } from './plan.ts';
import { PlanInspector } from './PlanInspector.tsx';
import { Regions } from './Regions.tsx';
import { SplitChoice, useSplitChoice, type Splits } from './SplitChoice.tsx';
import { tour } from '../tours/controls.ts';
import '../workspace.css';
import './concept.css';

export const conceptTitle = (index: number) => 'Concept ' + (index + 1);

export type Direction = {
  title: string; image: ReactNode; plan: Plan; conflict?: boolean; serverApprovalId?: string;
};
type Props = {
  directions: [Direction, ...Direction[]];
  project: ReactNode;
  prompt: string;
  /** For an empty Explore request, the live controller must reuse the original prompt. */
  onExplore: (conceptId: string, text: string) => void | Promise<boolean>;
  onChange: (draft: Plan) => void;
  onApprove: (request: Plan, method?: SplitMethod) => void | Promise<void>;
  onNewProject?: ((conceptId: string) => Promise<void>) | undefined;
  exactPreview: (plan: Plan) => ReactNode;
  status?: ReactNode;
  chat?: ReactNode;
  frozen?: boolean;
  newBuild?: boolean;
  canReconfirm?: boolean;
  busy?: boolean;
  splits?: Splits | undefined;
  /** The concepts that the local app made with version 5 of the concept workflow. */
  localV5?: readonly string[] | undefined;
  /** Open the confirmation at once, to choose another way to split. */
  confirming?: boolean;
  /** Whether the confirmation holds the whole page. In a tour's sample it holds only the workspace. */
  modal?: boolean;
};

function Confirmation({ plan, title, newBuild, splits, refused, sent, modal, cancel, approve }: {
  plan: Plan; title: string; newBuild: boolean; splits: Splits | undefined; refused: string | undefined; sent: boolean; modal: boolean;
  cancel: () => void; approve: (method?: SplitMethod) => void;
}) {
  const prefix = useId();
  const [heading, guide, words, overlap] = ['heading', 'guide', 'words', 'overlap'].map(part => `${prefix}-${part}`);
  const dialog = useRef<HTMLDialogElement>(null);
  const split = isSplitPlan(plan);
  const choice = useSplitChoice(split ? splits : undefined);
  const opening = plan.grid.opening;
  const overlappingProps = newBuild ? plan.elements.filter(element => {
    if (element.kind !== 'prop') return false;
    const { x, y, width, height } = element.region;
    return x < opening.x + opening.width && opening.x < x + width
      && y < opening.y + opening.height && opening.y < y + height;
  }).map(element => element.name) : [];
  const showGuide = split || !splits;
  const buildDescription = [...showGuide ? [guide] : [], ...split ? [] : [words], ...overlappingProps.length ? [overlap] : []].join(' ');
  // At once, so a tour that opens it can keep focus in its card.
  useLayoutEffect(() => {
    const element = dialog.current!;
    if (modal) element.showModal();
    else element.show();
    return () => element.close();
  }, [modal]);
  function dismiss() {
    dialog.current?.close();
    cancel();
  }
  return <dialog {...tour('confirmation')} className={dialogClassName({ part: 'sheet', className: 'cr-confirm' })} ref={dialog} aria-labelledby={heading}
    aria-describedby={newBuild ? buildDescription : undefined} onCancel={dismiss}
    onKeyDown={event => {
      // The browser does this only for a modal dialog.
      if (modal || event.key !== 'Escape') return;
      event.stopPropagation();
      dismiss();
    }}>
    <h2 id={heading} className={dialogClassName({ part: 'title' })}>Build scene from {title}?</h2>
    <p>{plan.source.width} × {plan.source.height} px · {plan.grid.columns} × {plan.grid.rows} reels</p>
    <p>{split ? '3 layers' : plan.elements.length + ' elements'} · Revision {plan.planRevision}</p>
    {newBuild && showGuide && <p id={guide} className="cr-note">
      {split && !splits ? 'This plan splits the concept into layers, and this app isn’t set up for that, so it can’t build the plan. '
        + 'Explore variations to get a concept that it can build.'
        : split ? 'The build splits this picture into layers, so the scene keeps the concept’s look.'
        : 'New builds generate the background first, then generate the frame and props as separate layers. '
        + 'The concept sets the visual direction. Final layers may differ.'}
    </p>}
    {newBuild && !split && <p id={words} className="cr-note">
      {splits ? `This plan has separate props from before the app could split a concept, so it can’t be built here. ${sent ? 'Choose Edit plan first, then ' : ''}Explore variations to get a concept that splits.`
        : 'This build paints each layer again from words. Splitting the concept itself works only in the local app for now, '
        + 'because the hosted app isn’t licensed for one of its image models yet.'}
    </p>}
    {refused && <FieldError id={prefix + '-refused'}>{`The build didn’t start. ${refused}`}</FieldError>}
    {split && splits && <SplitChoice splits={splits} choice={choice} />}
    {overlappingProps.length > 0 && <p id={overlap} className="cr-note">
      The reel opening overlaps the artwork region for {overlappingProps.join(', ')}.
      Visible artwork over the reels can stop the build.
    </p>}
    <div className={dialogActionsClassName()}>
      <Button onClick={dismiss}>Cancel</Button>
      <Button {...tour('confirm-build')} tone="primary" disabled={(split && !choice.ready) || (!split && !!splits)}
        onClick={() => approve(split ? choice.method : undefined)}>Confirm build</Button>
    </div>
  </dialog>;
}

export function ConceptReview({ directions, project, prompt, onExplore, onChange, onApprove, onNewProject,
  exactPreview, status, chat, frozen = false, newBuild = false, canReconfirm = false, busy = false, splits, localV5, confirming = false,
  modal = true }: Props) {
  const prefix = useId();
  const [choice, choose] = useState(directions[0].plan.conceptId);
  const current = directions.find(d => d.plan.conceptId === choice) ?? directions[0];
  const { plan, image, title } = current;
  const split = isSplitPlan(plan);
  const other = directions.find(d => d !== current);
  const [compare, setCompare] = useState(false);
  const [divider, setDivider] = useState(50);
  const [exact, setExact] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [editing, setEditing] = useState(false);
  const [selected, select] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState<string>();
  const [confirmation, confirm] = useState(() => confirming ? validated(directions[0].plan, newBuild) : null);
  const [pending, setPending] = useState(false);
  // A reopened direction has a new approval ID even if we missed the intervening
  // frozen snapshot. Only the submitted approval should stay locked.
  const [submitted, setSent] = useState<string>();
  const sent = frozen || submitted === (current.serverApprovalId ?? plan.approvalId);
  const complete = sent && !canReconfirm;
  const locked = useRef(false);
  const opener = useRef<HTMLButtonElement>(null);
  const gridInput = useRef<{ initial: string[]; staged: string[] } | null>(null);
  const valid = validated(plan, newBuild);
  const needsRailClearance = canReconfirm && newBuild && !frameOpeningFits(plan, 1);
  const stale = confirmation && (complete || busy || current.conflict || !stillCurrent(confirmation, valid));
  useEffect(() => {
    if (stale) confirm(null);
  }, [stale]);

  function edit(change: Edit) {
    if (locked.current || confirmation) return;
    const draft = structuredClone(plan);
    change(draft);
    draft.planRevision++;
    onChange(draft);
  }

  function stageGrid(columns: number, rows: number) {
    if (locked.current || confirmation) return;
    // Only consecutive keystrokes on our own staged grid share a symbol seed.
    // A server snapshot replaces the array when the edit retires, even if
    // this field never blurred. Always take the other fields from the live plan.
    const previous = gridInput.current?.staged === plan.grid.symbols ? gridInput.current : null;
    const draft = structuredClone(plan);
    if (previous) draft.grid.symbols = [...previous.initial];
    else draft.planRevision++;
    setGrid(draft, columns, rows);
    gridInput.current = { initial: previous?.initial ?? plan.grid.symbols, staged: draft.grid.symbols };
    onChange(draft);
  }

  function commitGrid() {
    gridInput.current = null;
  }

  async function approve(method?: SplitMethod) {
    if (!confirmation || stale || locked.current) return;
    locked.current = true;
    setPending(true);
    setError(undefined);
    confirm(null);
    try {
      await onApprove(confirmation, method);
      if (!canReconfirm) setSent(confirmation.approvalId);
    } catch (problem) {
      if (problem instanceof BuildRefused) {
        // Ask again with a fresh check, so the artist can choose another way.
        setError(problem.message);
        confirm(confirmation);
      } else setError('Could not submit the plan. Review it and try again.');
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  function dismiss() {
    if (modal) return confirm(null);
    // The button can't take focus until the workspace is back in use.
    flushSync(() => confirm(null));
    opener.current?.focus({ preventScroll: true });
  }

  const build = (primary: boolean) => <Button {...tour('build-scene')} {...(primary && { tone: 'primary' })}
    disabled={!valid || busy || pending || complete || current.conflict} onClick={({ currentTarget }) => {
      opener.current = currentTarget;
      commitGrid();
      setError(undefined);
      confirm(valid);
    }}>
    {pending ? 'Submitting…' : complete ? 'Scene approved' : 'Build Scene'}
  </Button>;
  const active = selected || plan.elements.find(item => item.kind === 'reels')?.id || '';
  async function explore() {
    if (await onExplore(plan.conceptId, text) !== false) setText('');
  }

  async function startNewProject() {
    if (!onNewProject || locked.current || pending || busy) return;
    locked.current = true;
    setPending(true);
    setError(undefined);
    try {
      await onNewProject(plan.conceptId);
    } catch (problem) {
      locked.current = false;
      setPending(false);
      setError(problem instanceof BuildRefused ? problem.message : 'Could not create a new project. Try again.');
    }
  }

  return <main className="ember scenaria concept-review">
    <header className="app-bar">
      <Brand />
      <span className="app-location">{title}</span><span className="app-status">{status}</span>
    </header>
    <Workspace inert={!modal && !!confirmation && !stale}
      project={project}
      hierarchy={<p className="panel-copy">Review the build plan in Inspector. Layers appear after assembly.</p>}
      toolbar={<>
        <h1>Concept review</h1>
        {other && <Button aria-pressed={compare} onClick={() => {
          setCompare(!compare); setEditing(false); setExact(false);
        }}>Compare</Button>}
        <Button {...tour('exact-grid')} aria-pressed={exact} onClick={() => { setExact(!exact); setCompare(false); }}>
          {exact ? 'Original' : 'Exact grid'}
        </Button>
        <div className="cr-row">
          <Button aria-label="Zoom out" disabled={zoom === 50} onClick={() => setZoom(zoom - 50)}>−</Button>
          <Button tone="quiet" aria-label="Fit concept" onClick={() => setZoom(100)}>{zoom}%</Button>
          <Button aria-label="Zoom in" disabled={zoom === 300} onClick={() => setZoom(zoom + 50)}>+</Button>
        </div>
        {splits && onNewProject && <Button disabled={busy || pending} onClick={() => { void startNewProject(); }}>New project from this concept</Button>}
        {build(true)}
      </>}
      chat={<div className="chat-content">
        {chat ?? <p className="chat-prompt">{prompt}</p>}
        <strong>Art director</strong>
        {needsRailClearance ? <FieldError id={prefix + '-rails'}>
          {`${frameRailClearanceMessage} Choose Edit plan to adjust the opening.`}
        </FieldError> : <p>{canReconfirm ? 'Choose Build Scene to confirm the saved plan again when builds are available.'
          : `Review ${split ? 'where the reel grid sits' : 'the opening and subjects'}, or describe a variation. Only Build Scene opens confirmation.`}</p>}
        {build(false)}
        {error && <FieldError id={prefix + '-error'}>{error}</FieldError>}
        <TextAreaField aria-label="Variation request" maxLength={8192} disabled={sent || busy || pending} value={text} onChange={event => setText(event.target.value)}
          rows={3} placeholder="Describe a variation…" />
        <Button disabled={!text.trim() || busy || pending || sent} onClick={() => { void explore(); }}>Send variation</Button>
      </div>}
      canvas={<>
        <div className="cr-viewport">
          <div className="cr-board" style={{ width: zoom + '%' }}>
            <div className="artboard-label">
              <strong>{title}</strong><span>{plan.source.width} × {plan.source.height} px</span>
            </div>
            <div className="artboard-image" style={{ aspectRatio: plan.source.width / plan.source.height }}>
              {compare && other ? <Comparison label="Compare concepts" value={divider} onChange={setDivider}
                before={<>{other.image}<span className="comparison-label start">{other.title}</span></>}
                after={<>{image}<span className="comparison-label end">{title}</span></>} /> : image}
              {exact && valid && exactPreview(valid)}
              {editing && !pending && !sent && <Regions key={plan.conceptId} plan={plan} selected={active} select={select} edit={edit} />}
            </div>
            {editing && !pending && !sent && <p>Drag {split ? 'the grid' : 'a region'} or its corner. Arrow keys adjust one source pixel.</p>}
          </div>
        </div>
        <div className="cr-tray">
          {directions.map(d => <Button key={d.plan.conceptId} wrap aria-pressed={d === current}
            disabled={pending || sent} onClick={() => { choose(d.plan.conceptId); select(''); }}>
            <span aria-hidden="true">{d.image}</span>{d.title}
          </Button>)}
          <Button disabled={busy || pending || sent} onClick={() => { void explore(); }}>Explore variations</Button>
        </div>
      </>}
      inspector={<div inert={pending || sent}><PlanInspector key={plan.conceptId} plan={plan} newBuild={newBuild}
        stageGrid={stageGrid} commitGrid={commitGrid} editing={editing && !pending && !sent}
        toggleEdit={() => { setEditing(!editing); setCompare(false); }}
        invalid={!valid} selected={active} select={select} edit={edit} /></div>}
    />
    {confirmation && !stale && <Confirmation plan={confirmation} title={title} newBuild={newBuild}
      splits={splits && { ...splits, localV5: localV5?.includes(confirmation.conceptId) }} refused={error} sent={sent} modal={modal}
      cancel={dismiss} approve={method => { void approve(method); }} />}
  </main>;
}
