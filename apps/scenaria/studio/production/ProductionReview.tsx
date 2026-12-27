import { BrandMark } from '../BrandMark.tsx';
import { useEffect, useRef, useState } from 'react';
import { Button, Field, FieldError, TextAreaField } from '../../../../libs/scenaria/ui/index.tsx';
import { Workspace } from '../Workspace.tsx';
import { ReviewCanvas, type Brush } from './ReviewCanvas.tsx';
import { assets, exampleMarks, garden, generate, names, originals,
  type Artwork, type Request, type Target } from './garden.ts';
import '../workspace.css';
import './production.css';

const stages = ['Separating the background', 'Extracting lanterns', 'Checking the first composition', 'Review ready'];
const targets: Target[] = ['left', 'right'];
type Candidate = { request: Request; art: Artwork };

function Thumbnail({ image, label, target }: { image: HTMLCanvasElement; label: string; target?: Target }) {
  return <canvas width={target ? 60 : image.width} height={target ? 100 : image.height} role="img" aria-label={label}
    ref={canvas => {
      if (!canvas) return;
      const ctx = canvas.getContext('2d')!;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (target) ctx.drawImage(image, target === 'left' ? 4 : -264, -74);
      else ctx.drawImage(image, 0, 0);
    }} />;
}

function BrushControls({ brush, update, apply, target }: {
  brush: Brush; update: (brush: Brush) => void; apply: () => void; target: Target;
}) {
  const { mode, marks, diameter, preview } = brush;
  const empty = !marks.length;
  const replace = (next: Brush['marks']) => update({ ...brush, marks: next, preview: 'marks' });
  return <>
    <h3>Refine cutout</h3>
    <p>Keep missing edges in green. Remove unwanted pixels in pink. The dimmed painting shows the full source.</p>
    <div className="production-row">
      <Button className="keep" aria-pressed={mode === 'keep'} onClick={() => update({ ...brush, mode: 'keep', preview: 'marks' })}>Keep</Button>
      <Button className="remove" aria-pressed={mode === 'remove'} onClick={() => update({ ...brush, mode: 'remove', preview: 'marks' })}>Remove</Button>
    </div>
    <label>Brush size · {diameter} px
      <input type="range" min="4" max="80" value={diameter}
        onChange={e => update({ ...brush, diameter: e.target.valueAsNumber })} />
    </label>
    <div className="production-row">
      <Button disabled={empty} onClick={() => replace(marks.slice(0, -1))}>Undo</Button>
      <Button disabled={empty} onClick={() => replace([])}>Clear</Button>
      <span>{marks.length} {marks.length === 1 ? 'mark' : 'marks'}</span>
    </div>
    <Button tone="quiet" onClick={() => replace([...marks, ...exampleMarks(target)])}>Try sample marks</Button>
    <Button onClick={() => update({ ...brush, preview: preview === 'marks' ? 'scene' : 'marks' })}>
      {preview === 'marks' ? 'Preview cutout' : 'Edit marks'}
    </Button>
    <div className="production-row">
      <Button aria-pressed={preview === 'isolated'} onClick={() => update({ ...brush, preview: 'isolated' })}>Isolated</Button>
      <Button aria-pressed={preview === 'scene'} onClick={() => update({ ...brush, preview: 'scene' })}>In scene</Button>
    </div>
    <Button tone="primary" disabled={empty} onClick={apply}>Apply cutout</Button>
  </>;
}

export function ProductionReview({ onRequest = generate, onApply }: {
  onRequest?: typeof generate;
  onApply?: (target: Target, art: Artwork) => void;
}) {
  const [scene, setScene] = useState(garden);
  const [stage, setStage] = useState(3);
  const [selected, select] = useState<Target>('left');
  const [target, setTarget] = useState<Target | null>('left');
  const [active, setActive] = useState(originals);
  const [variants, setVariants] = useState({ left: [originals.left], right: [originals.right] });
  const [brush, setBrush] = useState<Brush | null>(null);
  const [prompt, setPrompt] = useState('');
  const [pending, setPending] = useState<Request | null>(null);
  const inFlight = useRef<Request | null>(null);
  const [comparison, compare] = useState<Candidate | 'concept' | null>(null);
  const [error, setError] = useState('');
  const [split, setSplit] = useState(50);
  const [detail, setDetail] = useState(false);
  const [zoom, setZoom] = useState(1);
  const candidate = comparison && comparison !== 'concept' ? comparison : null;
  const focus = candidate?.request.target ?? selected;
  const assembled = stage >= 2;
  const busy = !!(brush || pending || comparison);
  const placement = scene.layouts.landscape.placements[selected]!;
  const issue = active.left.issue;

  function cancel() {
    inFlight.current = null;
    setPending(null);
    setBrush(null);
    compare(null);
    setDetail(false);
    setZoom(1);
    setError('');
  }

  function choose(id: Target, art: Artwork) {
    onApply?.(id, art);
    setActive(prev => ({ ...prev, [id]: art }));
    cancel();
  }

  function accept({ request, art }: Candidate) {
    const id = request.target;
    setVariants(prev => ({ ...prev, [id]: [...prev[id], art] }));
    choose(id, art);
    if (request.kind === 'prompt') setPrompt('');
  }

  async function submit(request: Request) {
    if (inFlight.current) return;
    inFlight.current = request;
    setError('');
    setPending(request);
    try {
      const art = await onRequest(request, variants[request.target].length);
      if (inFlight.current !== request) return;
      if (request.kind === 'refine') accept({ request, art });
      else {
        compare({ request, art });
        setDetail(true);
        setZoom(1);
      }
    } catch {
      if (inFlight.current === request) {
        if (request.kind === 'prompt') setTarget(request.target);
        setError('Could not prepare ' + names[request.target] + '. Try again.');
      }
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setPending(null);
      }
    }
  }

  function pick(id: Target) {
    setError('');
    select(id);
    setTarget(id);
  }

  function adjust(field: 'x' | 'y' | 'size', value: number) {
    if (!Number.isFinite(value)) return;
    const next = structuredClone(scene);
    const prop = next.layouts.landscape.placements[selected]!;
    if (field === 'size') prop.scaleX = prop.scaleY = value / 100;
    else prop.position[field] = value;
    setScene(next);
  }

  const request = pending ?? candidate?.request;
  const summary = !assembled ? 'The approved concept stays here while the layers are prepared.'
    : stage === 2 ? 'The first composition is editable. Checking the cutouts now.'
    : issue ?? 'Both lanterns are editable. The gilded frame fits all 15 symbols.';

  // Entering a tool can unmount the focused button and return focus to body.
  useEffect(() => {
    if (!busy) return;
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') cancel();
      if (brush && !pending && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        setBrush({ ...brush, marks: brush.marks.slice(0, -1), preview: 'marks' });
      }
    }
    document.addEventListener('keydown', handleKey);
    return () => document.removeEventListener('keydown', handleKey);
  }, [busy, brush, pending]);

  return <main className="ember scenaria production">
    <header className="app-bar">
      <a className="brand" href="/"><BrandMark />Scenaria</a>
      <span className="app-location">Moonlit Garden</span>
      <span className="app-status">Synthetic preview · Changes last until reload</span>
      {stage < 3 ? <Button tone="primary" onClick={() => setStage(stage + 1)}>Next stage</Button>
        : <Button disabled={busy} onClick={() => { setStage(0); setDetail(false); }}>Replay build</Button>}
    </header>
    <Workspace
      toolbar={<>
        <h1>{brush ? 'Refine cutout' : comparison ? 'Compare' : 'Production review'}</h1>
        {assembled && <>
          <Button aria-pressed={!detail} onClick={() => setDetail(false)}>Scene</Button>
          <Button aria-pressed={detail} onClick={() => setDetail(true)}>Detail</Button>
          {detail && <label>Zoom <input aria-label="Zoom" type="range" min="0.5" max="2.5" step="0.1"
            value={zoom} onChange={e => setZoom(e.target.valueAsNumber)} /> {Math.round(zoom * 100)}%</label>}
          {!busy && <Button onClick={() => { setError(''); compare('concept'); }}>Compare concept</Button>}
          {busy && <Button onClick={cancel}>Cancel</Button>}
        </>}
      </>}
      project={<div className="project-info"><strong>Moonlit Garden</strong><p>Landscape · 5 × 3 reels</p></div>}
      hierarchy={<ul className="layer-list">
        {targets.map(id => <li key={id}>
          <Button tone="quiet" disabled={!assembled || !!brush || !!comparison} aria-label={names[id]}
            aria-pressed={selected === id} onClick={() => pick(id)}>
            <span className="layer-mark prop" />{names[id]}
            {stage === 3 && active[id].issue && <span className="production-warning">Needs review</span>}
          </Button>
        </li>)}
        {['Gilded frame', 'Runtime reels', 'Garden'].map(name => <li className="production-layer" key={name}>
          <span className="layer-mark" />{name}</li>)}
      </ul>}
      chat={<div className="chat-content">
        <strong>Art direction</strong>
        {request?.kind === 'prompt' && <p className="chat-prompt">{request.prompt}</p>}
        <p role="status">{pending ? 'Preparing ' + names[pending.target] + '…' : summary}</p>
        {error && <FieldError id="production-error">{error}</FieldError>}
        {stage === 3 && issue && !busy && <Button onClick={() => {
          pick('left'); setDetail(true); compare('concept');
        }}>Compare clipped roof</Button>}
        {assembled && !busy && <form className="production-form" onSubmit={e => {
          e.preventDefault();
          if (target && prompt.trim()) void submit({ kind: 'prompt', prompt, target, base: active[target] });
        }}>
          {target ? <Button aria-label={'Remove ' + names[target] + ' target'} onClick={() => setTarget(null)}>
            {names[target]} ×</Button> : <span>Select a lantern to target it.</span>}
          <TextAreaField aria-label="Variant prompt" value={prompt} placeholder="Describe a change…" rows={3}
            onChange={e => setPrompt(e.target.value)} />
          <p>This demo generates blue glass.</p>
          <Button tone="primary" type="submit" disabled={!target || !prompt.trim()}>Generate variant</Button>
        </form>}
      </div>}
      canvas={<ReviewCanvas scene={scene} active={active} focus={focus} assembled={assembled} detail={detail}
        zoom={zoom} brush={brush} split={split} onSplit={setSplit}
        comparison={candidate?.art ?? (comparison === 'concept' ? 'concept' : null)}
        onMark={pending ? null : mark => setBrush(prev => prev && { ...prev, marks: [...prev.marks, mark] })} />}
      inspector={<div className="inspector-content production-tools">
        {stage < 3 && <>
          <strong>{stages[stage]}</strong>
          <progress aria-label="Build progress" max="3" value={stage} />
          {stage <= 1 && <Thumbnail image={assets.get('plate-1')!} label="Garden preview" />}
          {stage >= 1 && <Thumbnail image={assets.get('frame-1')!} label="Gilded frame preview" />}
        </>}
        {assembled && <>
          <div className="production-hero">
            <Thumbnail image={(candidate?.art ?? active[focus]).cutout} label={names[focus] + ' preview'} target={focus} />
            <div><h3>{comparison ? 'Compare ' : ''}{names[focus]}</h3>
              <p>{candidate ? 'Candidate · ' + candidate.art.name : active[focus].name}</p></div>
          </div>
          {brush ? <fieldset disabled={!!pending} aria-label="Refine cutout">
            <BrushControls brush={brush} update={setBrush} target={focus}
              apply={() => void submit({ kind: 'refine', target: focus, base: active[focus], marks: brush.marks })} />
          </fieldset>
            : comparison ? <>
              <p>Current on the left · {candidate ? 'Candidate' : 'Approved concept'} on the right</p>
              <p>Drag the divider or use the arrow keys. Switch to Scene to check the whole composition.</p>
              {candidate && <Button tone="primary" onClick={() => accept(candidate)}>Apply variant</Button>}
            </> : <>
              {active[selected].issue && stage === 3 && <p className="production-warning">{active[selected].issue}</p>}
              <div className="production-row">
                <Button tone="primary" disabled={busy} onClick={() => {
                  setError('');
                  setBrush({ mode: 'keep', diameter: 24, marks: [], preview: 'marks' });
                  setDetail(true);
                  setZoom(1);
                }}>Refine cutout</Button>
                {active[selected].issue && <Button disabled={busy} onClick={() =>
                  void submit({ kind: 'retry', target: selected, base: active[selected] })}>Retry</Button>}
              </div>
              <h3>Placement</h3>
              <div className="production-row">
                {(['x', 'y'] as const).map(axis => <label key={axis}>Position {axis.toUpperCase()}
                  <Field type="number" min="0" max={axis === 'x' ? 320 : 180} value={placement.position[axis]}
                    onChange={e => { if (e.target.validity.valid) adjust(axis, e.target.valueAsNumber); }} />
                </label>)}
              </div>
              <label>Size · {Math.round(placement.scaleX * 100)}%
                <input type="range" min="50" max="160" value={placement.scaleX * 100}
                  onChange={e => adjust('size', e.target.valueAsNumber)} />
              </label>
              <h3>Variants</h3>
              {variants[selected].map(art => <Button key={art.id} disabled={busy}
                aria-pressed={active[selected] === art} onClick={() => choose(selected, art)}>{art.name}</Button>)}
            </>}
        </>}
      </div>}
    />
  </main>;
}
