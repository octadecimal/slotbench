import { BrandMark } from '../BrandMark.tsx';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { frameOpeningFits, frameRailClearanceMessage } from '../../../../libs/scenaria/contracts/index.ts';
import { Button, Comparison, FieldError } from '../../../../libs/scenaria/ui/index.tsx';
import { Workspace } from '../Workspace.tsx';
import { setGrid, stillCurrent, validated, type Edit, type Plan } from './plan.ts';
import { PlanInspector } from './PlanInspector.tsx';
import { Regions } from './Regions.tsx';
import '../workspace.css';
import './concept.css';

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
  onApprove: (request: Plan) => void | Promise<void>;
  exactPreview: (plan: Plan) => ReactNode;
  status?: ReactNode;
  chat?: ReactNode;
  frozen?: boolean;
  newBuild?: boolean;
  canReconfirm?: boolean;
  busy?: boolean;
};

function Confirmation({ plan, title, newBuild, cancel, approve }: {
  plan: Plan; title: string; newBuild: boolean; cancel: () => void; approve: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opening = plan.grid.opening;
  const overlappingProps = newBuild ? plan.elements.filter(element => {
    if (element.kind !== 'prop') return false;
    const { x, y, width, height } = element.region;
    return x < opening.x + opening.width && opening.x < x + width
      && y < opening.y + opening.height && opening.y < y + height;
  }).map(element => element.name) : [];
  const buildDescription = overlappingProps.length ? 'cr-build-guide cr-prop-overlap' : 'cr-build-guide';
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  function dismiss() {
    dialog.current?.close();
    cancel();
  }
  return <dialog className="cr-confirm" ref={dialog} aria-labelledby="cr-approve"
    aria-describedby={newBuild ? buildDescription : undefined} onCancel={dismiss}>
    <h2 id="cr-approve">Build scene from {title}?</h2>
    <p>{plan.source.width} × {plan.source.height} px · {plan.grid.columns} × {plan.grid.rows} reels</p>
    <p>{plan.elements.length} elements · Revision {plan.planRevision}</p>
    {newBuild && <p id="cr-build-guide">
      New builds generate the background first, then generate the frame and props as separate layers.
      The concept sets the visual direction. Final layers may differ.
    </p>}
    {overlappingProps.length > 0 && <p id="cr-prop-overlap">
      The reel opening overlaps the artwork region for {overlappingProps.join(', ')}.
      Visible artwork over the reels can stop the build.
    </p>}
    <div className="cr-row">
      <Button onClick={dismiss}>Cancel</Button>
      <Button tone="primary" onClick={approve}>Confirm build</Button>
    </div>
  </dialog>;
}

export function ConceptReview({ directions, project, prompt, onExplore, onChange, onApprove,
  exactPreview, status, chat, frozen = false, newBuild = false, canReconfirm = false, busy = false }: Props) {
  const [choice, choose] = useState(directions[0].plan.conceptId);
  const current = directions.find(d => d.plan.conceptId === choice) ?? directions[0];
  const { plan, image, title } = current;
  const other = directions.find(d => d !== current);
  const [compare, setCompare] = useState(false);
  const [split, setSplit] = useState(50);
  const [exact, setExact] = useState(false);
  const [zoom, setZoom] = useState(100);
  const [editing, setEditing] = useState(false);
  const [selected, select] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState(false);
  const [confirmation, confirm] = useState<Plan | null>(null);
  const [pending, setPending] = useState(false);
  // A reopened direction has a new approval ID even if we missed the intervening
  // frozen snapshot. Only the submitted approval should stay locked.
  const [submitted, setSent] = useState<string>();
  const sent = frozen || submitted === (current.serverApprovalId ?? plan.approvalId);
  const complete = sent && !canReconfirm;
  const locked = useRef(false);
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

  async function approve() {
    if (!confirmation || stale || locked.current) return;
    locked.current = true;
    setPending(true);
    setError(false);
    confirm(null);
    try {
      await onApprove(confirmation);
      if (!canReconfirm) setSent(confirmation.approvalId);
    } catch {
      setError(true);
    } finally {
      locked.current = false;
      setPending(false);
    }
  }

  const build = (primary: boolean) => <Button {...(primary && { tone: 'primary' })}
    disabled={!valid || busy || pending || complete || current.conflict} onClick={() => { commitGrid(); confirm(valid); }}>
    {pending ? 'Submitting…' : complete ? 'Scene approved' : 'Build Scene'}
  </Button>;
  const active = selected || plan.elements.find(item => item.kind === 'reels')?.id || '';
  async function explore() {
    if (await onExplore(plan.conceptId, text) !== false) setText('');
  }

  return <main className="ember scenaria concept-review">
    <header className="app-bar">
      <a className="brand" href="/" aria-label="Scenaria Home"><BrandMark />Scenaria</a>
      <span className="app-location">{title}</span><span className="app-status">{status}</span>
    </header>
    <Workspace
      project={project}
      hierarchy={<p className="panel-copy">Review the build plan in Inspector. Layers appear after assembly.</p>}
      toolbar={<>
        <h1>Concept review</h1>
        {other && <Button aria-pressed={compare} onClick={() => {
          setCompare(!compare); setEditing(false); setExact(false);
        }}>Compare</Button>}
        <Button aria-pressed={exact} onClick={() => { setExact(!exact); setCompare(false); }}>
          {exact ? 'Original' : 'Exact grid'}
        </Button>
        <div className="cr-row">
          <Button aria-label="Zoom out" disabled={zoom === 50} onClick={() => setZoom(zoom - 50)}>−</Button>
          <Button tone="quiet" aria-label="Fit concept" onClick={() => setZoom(100)}>{zoom}%</Button>
          <Button aria-label="Zoom in" disabled={zoom === 300} onClick={() => setZoom(zoom + 50)}>+</Button>
        </div>
        {build(true)}
      </>}
      chat={<div className="chat-content">
        {chat ?? <p className="chat-prompt">{prompt}</p>}
        <strong>Art director</strong>
        {needsRailClearance ? <FieldError id="cr-reconfirm-rails">
          {`${frameRailClearanceMessage} Choose Edit plan to adjust the opening.`}
        </FieldError> : <p>{canReconfirm ? 'Choose Build Scene to confirm the saved plan again when builds are available.'
          : 'Review the opening and subjects, or describe a variation. Only Build Scene opens confirmation.'}</p>}
        {build(false)}
        {error && <FieldError id="cr-submit-error">Could not submit the plan. Review it and try again.</FieldError>}
        <textarea aria-label="Variation request" maxLength={8192} disabled={sent || busy || pending} value={text} onChange={event => setText(event.target.value)}
          rows={3} placeholder="Describe a variation…" />
        <Button disabled={!text.trim() || busy || pending || sent} onClick={explore}>Send variation</Button>
      </div>}
      canvas={<>
        <div className="cr-viewport">
          <div className="cr-board" style={{ width: zoom + '%' }}>
            <div className="artboard-label">
              <strong>{title}</strong><span>{plan.source.width} × {plan.source.height} px</span>
            </div>
            <div className="artboard-image" style={{ aspectRatio: plan.source.width / plan.source.height }}>
              {compare && other ? <Comparison label="Compare concepts" value={split} onChange={setSplit}
                before={<>{other.image}<span className="comparison-label start">{other.title}</span></>}
                after={<>{image}<span className="comparison-label end">{title}</span></>} /> : image}
              {exact && valid && exactPreview(valid)}
              {editing && !pending && !sent && <Regions key={plan.conceptId} plan={plan} selected={active} select={select} edit={edit} />}
            </div>
            {editing && !pending && !sent && <p>Drag a region or its corner. Arrow keys adjust one source pixel.</p>}
          </div>
        </div>
        <div className="cr-tray">
          {directions.map(d => <Button key={d.plan.conceptId} aria-pressed={d === current}
            disabled={pending || sent} onClick={() => { choose(d.plan.conceptId); select(''); }}>
            <span aria-hidden="true">{d.image}</span>{d.title}
          </Button>)}
          <Button disabled={busy || pending || sent} onClick={explore}>Explore variations</Button>
        </div>
      </>}
      inspector={<div inert={pending || sent}><PlanInspector key={plan.conceptId} plan={plan} newBuild={newBuild}
        stageGrid={stageGrid} commitGrid={commitGrid} editing={editing && !pending && !sent}
        toggleEdit={() => { setEditing(!editing); setCompare(false); }}
        invalid={!valid} selected={active} select={select} edit={edit} /></div>}
    />
    {confirmation && !stale && <Confirmation plan={confirmation} title={title} newBuild={newBuild}
      cancel={() => confirm(null)} approve={approve} />}
  </main>;
}
