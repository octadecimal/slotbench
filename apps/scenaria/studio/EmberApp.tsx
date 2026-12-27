import { BrandMark } from './BrandMark.tsx';
import { useEffect, useRef, useState } from 'react';
import { SceneDocument, type Element } from '../../../libs/scenaria/contracts/index.ts';
import { approval, scene, syntheticImages } from '../../../libs/scenaria/testing/index.ts';
import { Button, Comparison, FieldError, panelClassName, TextAreaField } from '../../../libs/scenaria/ui/index.tsx';
import { Workspace } from './Workspace.tsx';
import './workspace.css';

const fixture = SceneDocument.parse(scene());
if (fixture.state !== 'built') throw new Error('Expected the built scene fixture');
const { hierarchy, grid, variants } = fixture;
const elements = new Map(hierarchy.elements.map(element => [element.id, element]));
const { width, height } = approval.source;
const projectName = 'Moonlit Garden';

let pixels: ReturnType<typeof syntheticImages> | undefined;
function Artwork({ background = false, decorative = false }: { background?: boolean; decorative?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const label = background ? 'Garden background' : 'Moonlit Garden composition';
  useEffect(() => {
    pixels ??= syntheticImages();
    const image = pixels.get(background ? 'plate-1' : approval.conceptId);
    if (!image) throw new Error(`Missing fixture image for ${label}`);
    canvas.current?.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(image), width, height), 0, 0);
  }, [background, label]);
  return <canvas ref={canvas} width={width} height={height}
    role={decorative ? undefined : 'img'} aria-hidden={decorative || undefined} aria-label={decorative ? undefined : label} />;
}

function Hierarchy({ ids, selected, onSelect }: {
  ids: string[];
  selected: string;
  onSelect: (element: Element) => void;
}) {
  return <ul className="layer-list">{ids.map(id => {
    const element = elements.get(id);
    if (!element) return null;
    return <li key={id}>
      <Button tone="quiet" aria-pressed={selected === id} onClick={() => onSelect(element)}>
        <span className={`layer-mark ${element.kind}`} aria-hidden="true" />
        {element.name}
      </Button>
      {'children' in element && <Hierarchy ids={element.children} selected={selected} onSelect={onSelect} />}
    </li>;
  })}</ul>;
}

export function EmberApp() {
  const [view, setView] = useState<'home' | 'scene' | 'concept'>('home');
  const [prompt, setPrompt] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [selected, select] = useState<Element | null>(null);
  const [comparing, setComparing] = useState(false);
  const [split, setSplit] = useState(50);
  const promptInput = useRef<HTMLTextAreaElement>(null);
  const homeTitle = useRef<HTMLHeadingElement>(null);
  const returnHome = useRef(false);
  useEffect(() => {
    if (view === 'home' && returnHome.current) {
      returnHome.current = false;
      homeTitle.current?.focus();
    }
  }, [view]);

  const concept = view === 'concept';
  const title = concept ? 'Concept preview' : projectName;
  return <main className="ember scenaria">
    <header className="app-bar">
      <a className="brand" href="/" aria-label="Scenaria Home" onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        returnHome.current = view !== 'home';
        setView('home');
      }}><BrandMark />Scenaria</a>
      {view !== 'home' && <span className="app-location">{title}</span>}
      <span className="app-status">Synthetic preview</span>
    </header>
    {view === 'home' ? <div className="workspace-home">
      <section>
        <h1 tabIndex={-1} ref={homeTitle}>What scene should we build?</h1>
        <p className="home-description">Describe the setting, mood and elements of your scene.</p>
        <form className={panelClassName({ className: 'prompt-card' })} onSubmit={event => {
          event.preventDefault();
          if (!prompt.trim()) {
            setInvalid(true);
            promptInput.current?.focus();
            return;
          }
          setPrompt(prompt.trim());
          setView('concept');
        }}>
          <label htmlFor="scene-prompt">Scene prompt</label>
          <TextAreaField ref={promptInput} id="scene-prompt" value={prompt} rows={4}
            placeholder="A moonlit garden with a gilded frame and lanterns on each side…"
            aria-invalid={invalid || undefined} aria-describedby={invalid ? 'scene-prompt-error' : undefined}
            onChange={event => {
              setPrompt(event.target.value);
              if (invalid && event.target.value.trim()) setInvalid(false);
            }} />
          {invalid && <FieldError id="scene-prompt-error">Describe your scene to continue.</FieldError>}
          <div className="prompt-actions">
            <p>Open a sample concept with your prompt.</p>
            <Button tone="primary" type="submit">Preview concept <span aria-hidden="true">↗</span></Button>
          </div>
        </form>
      </section>
      <section>
        <h2>Recent projects</h2>
        <Button className="project-row" wrap aria-label={`Open ${projectName}`} onClick={() => setView('scene')}>
          <span className="project-thumb"><Artwork decorative /></span>
          <span className="project-details"><strong>{projectName}</strong><span>Landscape · 1 scene</span></span>
          <span aria-hidden="true">→</span>
        </Button>
      </section>
    </div> : <Workspace
      project={<div className="project-info"><strong>{title}</strong><p>Landscape</p></div>}
      hierarchy={concept
        ? <p className="panel-copy">Scene elements appear after assembly.</p>
        : <Hierarchy ids={hierarchy.roots} selected={selected?.id ?? ''} onSelect={select} />}
      chat={<div className="chat-content">
        {concept && <p className="chat-prompt">{prompt}</p>}
        <p>{concept ? 'This example uses the Moonlit Garden artwork.' : 'No messages yet.'}</p>
      </div>}
      toolbar={<>
        <h1>{title}</h1>
        <Button aria-pressed={comparing} onClick={() => setComparing(!comparing)}>Compare artwork</Button>
      </>}
      canvas={<div className="artboard">
        <div className="artboard-label"><strong>Landscape</strong><span>{width} × {height}</span></div>
        <div className="artboard-image">
          {comparing ? <Comparison label="Artwork comparison" value={split} onChange={setSplit}
            before={<><Artwork background /><span className="comparison-label start">Background</span></>}
            after={<><Artwork /><span className="comparison-label end">Composition</span></>} />
            : <Artwork />}
        </div>
      </div>}
      inspector={<div className="inspector-content">
        <h3>{!concept && selected ? selected.name : 'Landscape'}</h3>
        {!concept && selected ? <dl>
          <div><dt>Element</dt><dd>{selected.kind}</dd></div>
          {'variantId' in selected && <div><dt>Variant</dt><dd>{selected.variantId}</dd></div>}
        </dl> : <dl>
          <div><dt>Canvas</dt><dd>{width} × {height} px</dd></div>
          <div><dt>Reels</dt><dd>{grid.columns} × {grid.rows}</dd></div>
          {!concept && <div><dt>Artwork variants</dt><dd>{variants.length}</dd></div>}
        </dl>}
      </div>}
    />}
  </main>;
}
