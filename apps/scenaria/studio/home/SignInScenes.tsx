import { memo, type CSSProperties, type ReactNode } from 'react';

// One synthetic dusk garden runs through every slide, from prompt to variant.
// The artboard is 320 by 180 and the scenery runs past its right edge for close
// crops. Props stand on their own origin, so moving or
// scaling one keeps its feet on the ground.
const board = '0 0 320 180';
const farRidge = 'M0 112C32 92 66 86 100 98C140 112 190 104 224 95C262 85 292 90 320 82S368 74 384 78';
const middleRidge = 'M0 138C40 118 82 120 122 133C170 148 220 140 258 125C286 114 306 116 320 121S364 136 384 130';
const nearRidge = 'M0 160C50 146 110 150 160 156C220 163 276 152 320 147S368 144 384 146';
const ground = 'V180H0Z';

// Staggered items read their position from this property.
const step = (index: number): CSSProperties & Record<'--i', number> => ({ '--i': index });
const range = (length: number) => Array.from({ length }, (_, index) => index);

const symbols: Record<string, ReactNode> = {
  sun: <><circle r="7.4" fill="url(#art-sun)" /><circle r="4.6" fill="none" stroke="#c2601f" strokeWidth=".9" /></>,
  moon: <path d="M3.4-7.2A7.6 7.6 0 1 0 6.6 4.2A6.4 6.4 0 0 1 3.4-7.2Z" fill="#f3e2cf" />,
  leaf: <><path d="M-6.4 6.2C-7.4-2.6-1.6-7.6 7-7.4C7.6 1.4 2.4 7.2-6.4 6.2Z" fill="#c96a34" />
    <path d="M-6 6L4-4.4" stroke="#ffc48a" strokeWidth=".9" /></>,
  gem: <><path d="M-7.4-2L-3.8-7H3.8L7.4-2L0 7.6Z" fill="#ff8a2b" />
    <path d="M-7.4-2H7.4M-3-2L0 7.6L3-2L0-7Z" fill="none" stroke="#ffd9b0" strokeWidth=".7" /></>,
};
const reelRows = [
  ['leaf', 'moon', 'gem', 'leaf', 'sun'],
  ['moon', 'sun', 'leaf', 'gem', 'moon'],
  ['gem', 'leaf', 'sun', 'moon', 'leaf'],
];

// Shared artwork. Scenes draw these with <use>, so each layer exists once.
export const SceneArt = memo(function SceneArt() {
  return <svg className="scn-art" width="0" height="0" focusable="false">
    <defs>
      <linearGradient id="art-sky" x2="0" y2="1">
        <stop stopColor="#33212a" /><stop offset=".34" stopColor="#6b2f27" />
        <stop offset=".58" stopColor="#c9602a" /><stop offset=".8" stopColor="#ffb469" />
      </linearGradient>
      <radialGradient id="art-halo"><stop stopColor="#ffe2b5" stopOpacity=".85" />
        <stop offset=".4" stopColor="#ffac5c" stopOpacity=".34" /><stop offset="1" stopColor="#ff9a40" stopOpacity="0" /></radialGradient>
      <linearGradient id="art-sun" x2="0" y2="1"><stop stopColor="#fff4e6" /><stop offset="1" stopColor="#ffc98a" /></linearGradient>
      <linearGradient id="art-far" x2="0" y2="1"><stop stopColor="#97431d" /><stop offset=".5" stopColor="#c46a34" /></linearGradient>
      <linearGradient id="art-middle" x2="0" y2="1"><stop stopColor="#5b2814" /><stop offset=".6" stopColor="#7d3b1c" /></linearGradient>
      <linearGradient id="art-near" x2="0" y2="1"><stop stopColor="#331a11" /><stop offset="1" stopColor="#1d110c" /></linearGradient>
      <linearGradient id="art-gilt" x2="0" y2="1"><stop stopColor="#ffd9a0" /><stop offset=".3" stopColor="#d98a3e" />
        <stop offset="1" stopColor="#7c3d18" /></linearGradient>
      <linearGradient id="art-post"><stop stopColor="#6e3415" /><stop offset=".45" stopColor="#d88d45" /><stop offset="1" stopColor="#6b3114" /></linearGradient>
      <linearGradient id="art-stone"><stop stopColor="#5b4238" /><stop offset=".42" stopColor="#b39482" /><stop offset="1" stopColor="#4a332b" /></linearGradient>
      <linearGradient id="art-flame" x2="0" y2="1"><stop stopColor="#fff1d2" /><stop offset="1" stopColor="#ff9a3a" /></linearGradient>
      <radialGradient id="art-glow"><stop stopColor="#ffc577" stopOpacity=".75" />
        <stop offset=".45" stopColor="#ff9a40" stopOpacity=".24" /><stop offset="1" stopColor="#ff8a2b" stopOpacity="0" /></radialGradient>
      <radialGradient id="art-shadow"><stop stopColor="#0b0604" stopOpacity=".8" /><stop offset="1" stopColor="#0b0604" stopOpacity="0" /></radialGradient>

      <g id="art-background">
        <path fill="url(#art-sky)" d="M0 0H384V180H0Z" />
        <g fill="#ffe9d2"><circle cx="24" cy="18" r=".9" /><circle cx="62" cy="34" r=".6" /><circle cx="104" cy="14" r=".8" />
          <circle cx="146" cy="10" r=".6" /><circle cx="186" cy="20" r=".9" /><circle cx="226" cy="12" r=".6" /><circle cx="296" cy="22" r=".8" /></g>
        <circle cx="282" cy="82" r="62" fill="url(#art-halo)" /><circle cx="282" cy="80" r="19" fill="url(#art-sun)" />
        <g fill="#ffc890" opacity=".5"><rect x="238" y="66" width="46" height="2.4" rx="1.2" /><rect x="262" y="72" width="44" height="1.8" rx=".9" />
          <rect x="16" y="58" width="52" height="2" rx="1" /><rect x="44" y="64" width="34" height="1.6" rx=".8" /></g>
        <path d="M236 44q4-4 6 0q3-4 6 0M252 36q3-3 5 0q2-3 5 0" fill="none" stroke="#2c1812" strokeWidth="1" strokeLinecap="round" />
        <path fill="url(#art-far)" d={farRidge + ground} />
        {/* The far pagoda hides behind the left lantern until it moves. */}
        <g fill="#421d10">
          <path d="M39 66h2l1 8h-4zM29 82Q36 79 38 73h4Q44 79 51 82L49 84H31ZM27 97Q34 94 36 89h8Q46 94 53 97L51 99H29ZM25 112Q32 109 34 104h12Q48 109 55 112L53 114H27Z" />
          <path d="M34 84h12v7H34zM32 99h16v7H32zM30 114h20v12H30z" />
        </g>
        <path d="M38 86h4v3h-4zM37 101h6v3.4h-6zM37 117h6v7h-6z" fill="#ffcf8a" />
        <path fill="url(#art-middle)" d={middleRidge + ground} />
        <path fill="url(#art-near)" d={nearRidge + ground} />
        <path d={nearRidge} fill="none" stroke="#d5743a" strokeOpacity=".55" />
      </g>

      <g id="art-reels">
        <path fill="#1a0f0b" d="M101 54H219V143H101Z" />
        {reelRows.map((row, y) => row.map((name, x) => <g key={x + '-' + y}>
          <rect x={104 + x * 22.6} y={57 + y * 28.4} width="21" height="26.8" rx="2.4" fill={y === 1 ? '#3a2318' : '#2b1a13'} />
          <g transform={`translate(${114.5 + x * 22.6} ${70.4 + y * 28.4})`}>{symbols[name]}</g>
        </g>))}
      </g>

      <g id="art-frame">
        <path fill="url(#art-post)" d="M90 46h12v104H90zM218 46h12v104h-12z" />
        <path fill="url(#art-gilt)" d="M86 142H234V151H86Z" />
        <path fill="url(#art-gilt)" d="M76 39C104 36 130 27 160 23C190 27 216 36 244 39C240 43 238 46 237 50H83C82 46 80 43 76 39Z" />
        <path d="M84 44.4C110 41 134 33 160 29C186 33 210 41 236 44.4" fill="none" stroke="#fff0d6" strokeOpacity=".6" strokeWidth=".9" />
        <path d="M102 54H218V142H102Z" fill="none" stroke="#ffe0b3" strokeWidth="1.1" />
        <g fill="#ffe6c4"><path d="M96 62l3 5-3 5-3-5zM96 92l3 5-3 5-3-5zM96 122l3 5-3 5-3-5zM224 62l3 5-3 5-3-5zM224 92l3 5-3 5-3-5zM224 122l3 5-3 5-3-5z" /></g>
        <path d="M150 27L160 14L170 27L160 38Z" fill="#7c3412" stroke="#ffe0b3" /><circle cx="160" cy="26" r="4.4" fill="url(#art-sun)" />
      </g>

      <g id="art-light">
        <ellipse rx="24" ry="5" fill="url(#art-shadow)" /><circle cy="-50" r="46" fill="url(#art-glow)" />
      </g>
      <g id="art-lantern">
        <path fill="url(#art-stone)" d="M-15 0L-12-6H12L15 0ZM-10-6V-10H10V-6ZM-5-10L-4-33H4L5-10ZM-13-33L-17-39H17L13-33Z" />
        <path fill="url(#art-flame)" d="M-12-58H12V-39H-12Z" />
        <path d="M-12-58V-39M-4-58V-39M4-58V-39M12-58V-39M-12-49H12" fill="none" stroke="#5a3f34" strokeWidth="1.7" />
        <path fill="url(#art-stone)" d="M-24-55C-15-59-9-66-6-73H6C9-66 15-59 24-55L21-52H-21ZM-3.6-73C-5-79-2-81 0-87C2-81 5-79 3.6-73Z" />
        <path d="M-22-55.4C-14-59-8-66-5.4-72.4" fill="none" stroke="#e8cbb6" strokeOpacity=".7" />
      </g>
      <g id="art-ornate">
        <path fill="url(#art-gilt)" d="M-17 0L-13-6H13L17 0ZM-11-6V-10H11V-6ZM-5-10L-3.6-20L-7-22L-3.6-24L-4-33H4L3.6-24L7-22L3.6-20L5-10ZM-13-33L-18-39H18L13-33Z" />
        <path fill="url(#art-flame)" d="M-13-60H13V-39H-13Z" />
        <g fill="none" stroke="#7c3412" strokeWidth="1.3"><path d="M-13-60V-39M13-60V-39M-13-49.5L-6.5-60L0-49.5L6.5-60L13-49.5L6.5-39L0-49.5L-6.5-39Z" />
          <circle cy="-49.5" r="4.6" fill="#fff1d2" /></g>
        <path fill="url(#art-gilt)" d="M-29-61C-26-57-20-57-14-61C-9-65-7-69-6-74H6C7-69 9-65 14-61C20-57 26-57 29-61C28-55 24-53 19-53H-19C-24-53-28-55-29-61Z" />
        <path fill="url(#art-gilt)" d="M-18-81C-15-78-11-79-7-82C-4-85-3-88-2.4-91H2.4C3-88 4-85 7-82C11-79 15-78 18-81C17-75 13-73 9-73H-9C-13-73-17-75-18-81ZM0-106C4-100 4-97 2.4-91H-2.4C-4-97-4-100 0-106Z" />
        <g fill="#ff8a2b" stroke="#ffe0b3" strokeWidth=".6"><path d="M-25-55v6l-2 3 2 5 2-5-2-3zM25-55v6l-2 3 2 5 2-5-2-3zM0-70l2.6 4-2.6 4-2.6-4z" /></g>
        <path d="M-27-59.6C-20-55-10-60-6.4-71M27-59.6C20-55 10-60 6.4-71" fill="none" stroke="#fff0d6" strokeOpacity=".7" strokeWidth=".9" />
      </g>
    </defs>
  </svg>;
});

function Lantern({ x, y = 158, art = 'lantern' }: { x: number; y?: number; art?: string }) {
  return <g transform={`translate(${x} ${y})`}>
    <use href="#art-light" className="scn-flicker" /><use href={'#art-' + art} />
  </g>;
}

function Composition() {
  return <><use href="#art-background" /><use href="#art-reels" /><use href="#art-frame" />
    <Lantern x={40} /><Lantern x={280} /></>;
}

// Slow embers drift over finished artwork.
function Embers() {
  return <g className="scn-embers" fill="#ffd9a3">{range(7).map(index =>
    <circle key={index} cx={[22, 66, 96, 170, 236, 262, 304][index]} cy={150 - (index % 3) * 12} r={index % 2 ? .9 : 1.4} style={step(index)} />)}</g>;
}

const Check = () => <svg className="scn-check" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" pathLength="1" /></svg>;
const Cursor = () => <path className="scn-pointer" d="M0 0V15.4L4.1 11.7L6.8 17.6L9.6 16.3L7 10.6H12.4Z" />;

const promptWords = 'A dusk garden with a carved gate frame and a stone lantern on each side'.split(' ')
  .reduce<{ word: string; start: number }[]>((words, word) => {
    const last = words.at(-1);
    return [...words, { word, start: last ? last.start + last.word.length + 1 : 0 }];
  }, []);

export const PromptScene = memo(function PromptScene() {
  return <div className="scn-prompt">
    <svg className="scn-sketch" viewBox="0 0 550 236" preserveAspectRatio="xMidYMin slice">
      <g className="scn-tint"><circle cx="472" cy="60" r="110" fill="url(#art-halo)" /><path fill="url(#art-far)" opacity=".5"
        d="M0 112C70 80 150 78 220 100C290 122 360 108 430 92C480 82 520 84 550 78V236H0Z" /><path fill="url(#art-near)"
        d="M0 140C80 112 170 120 270 138C370 154 470 134 550 124V236H0Z" /></g>
      <g className="scn-lines">
        <circle cx="472" cy="60" r="24" pathLength="1" style={step(2)} />
        <path d="M0 112C70 80 150 78 220 100C290 122 360 108 430 92C480 82 520 84 550 78" pathLength="1" style={step(7)} />
        <path d="M0 140C80 112 170 120 270 138C370 154 470 134 550 124" pathLength="1" style={step(9)} />
        <path d="M196 34C224 31 250 23 275 18C300 23 326 31 354 34L347 44H203Z" pathLength="1" style={step(21)} />
        <path d="M208 44V150H342V44M220 50H330V142H220Z" pathLength="1" style={step(26)} />
        <path d="M242 50V142M264 50V142M286 50V142M308 50V142M220 81H330M220 111H330" pathLength="1" style={step(33)} />
        <path d="M118 146h34l-5-7h-24zM131 139l2-26h4l2 26M121 113h28l3-6h-34zM122 107V88h26v19M112 90c10-5 16-12 18-20h10c2 8 8 15 18 20zM135 70v-12" pathLength="1" style={step(48)} />
        <path d="M398 146h34l-5-7h-24zM411 139l2-26h4l2 26M401 113h28l3-6h-34zM402 107V88h26v19M392 90c10-5 16-12 18-20h10c2 8 8 15 18 20zM415 70v-12" pathLength="1" style={step(58)} />
      </g>
    </svg>
    <div className="scn-composer">
      <p>{promptWords.map(({ word, start }) => <span key={start}><b>{[...word].map((letter, index) =>
        <i key={index} style={step(start + index)}>{letter}</i>)}</b>{' '}</span>)}<u /></p>
      <div className="scn-row"><span className="scn-label">Landscape · One direction</span>
        <span className="scn-button scn-generate">Generate concept</span></div>
    </div>
  </div>;
});

export const ConceptScene = memo(function ConceptScene() {
  return <div className="scn-split scn-review">
    <div className="scn-board">
      <svg viewBox={board}>
        <defs><mask id="art-strokes" maskUnits="userSpaceOnUse" x="0" y="0" width="320" height="180">
          <g fill="none" stroke="#fff" strokeWidth="44" strokeLinejoin="round" className="scn-strokes">
            {[.45, 1].map(opacity => <path key={opacity} strokeOpacity={opacity} pathLength="1"
              d="M-30 16L350 2L-30 50L350 36L-30 86L350 72L-30 122L350 108L-30 158L350 144L-30 192L350 178" />)}
          </g>
        </mask></defs>
        <g className="scn-lines">
          <circle cx="282" cy="80" r="19" /><path d={farRidge} /><path d={middleRidge} /><path d={nearRidge} />
          <path d="M76 39C104 36 130 27 160 23C190 27 216 36 244 39L237 50H83ZM90 50V150H230V50M102 54H218V142H102Z" />
        </g>
        <g mask="url(#art-strokes)"><Composition /></g>
        <Embers />
      </svg>
      <span className="scn-pill scn-approved"><Check />Scene approved</span>
    </div>
    <div className="scn-side">
      <div className="scn-thumb scn-picked"><svg viewBox={board}><Composition /></svg><span>Concept 1</span></div>
      <div className="scn-thumb scn-other"><svg viewBox={board}><Composition /></svg><span>Concept 2</span></div>
      <span className="scn-button scn-build">Build Scene<svg viewBox="0 0 13 18"><Cursor /></svg></span>
    </div>
  </div>;
});

const layers = [
  { name: 'Background', mark: 'background', art: <use href="#art-background" /> },
  { name: 'Reels', mark: 'reels', art: <use href="#art-reels" /> },
  { name: 'Frame', mark: 'frame', art: <use href="#art-frame" /> },
  { name: 'Right lantern', mark: 'prop', art: <Lantern x={280} /> },
  { name: 'Left lantern', mark: 'prop', art: <Lantern x={40} /> },
] as const;

export const LayersScene = memo(function LayersScene() {
  return <div className="scn-split scn-layers">
    <div className="scn-stage"><div className="scn-sway"><div className="scn-stack">
      {layers.map(({ name, art }, index) => <svg key={name} viewBox={board} style={step(index)}>{art}</svg>)}
    </div></div></div>
    {/* The editor lists the frontmost layer first. */}
    <ol>{layers.map(({ name, mark }, index) => <li key={name} style={step(index)}>
      <i className={'layer-mark ' + mark} />{name}</li>).reverse()}</ol>
  </div>;
});

export const ArrangeScene = memo(function ArrangeScene() {
  return <div className="scn-split scn-arrange">
    <div className="scn-board"><svg viewBox={board}>
      <use href="#art-background" /><circle className="scn-reveal" cx="40" cy="96" r="30" />
      <use href="#art-reels" /><use href="#art-frame" />
      <g className="scn-hide"><Lantern x={280} /></g>
      <g transform="translate(280 158)" className="scn-ghost"><rect x="-27" y="-91" width="54" height="95" rx="1" /></g>
      <g className="scn-move"><g className="scn-size">
        <use href="#art-light" className="scn-flicker" /><use href="#art-lantern" />
        <g className="scn-select"><rect x="-27" y="-91" width="54" height="95" />
          {[[-27, -91], [27, -91], [-27, 4], [27, 4]].map(([x, y]) =>
            <rect key={x + '-' + y} className="scn-handle" x={x! - 2.6} y={y! - 2.6} width="5.2" height="5.2" />)}</g>
      </g></g>
      <g className="scn-cursor"><Cursor /></g>
    </svg></div>
    <div className="scn-side scn-inspector">
      <strong>Layers</strong>
      <span className="scn-field scn-first">Left lantern</span>
      <span className="scn-field scn-second">Right lantern<em>Hidden</em></span>
      <strong>Transform</strong>
      {/* Left lantern before and after its edit, then the right lantern. */}
      {([['X', 144, 302, 1008], ['Y', 569, 569, 569], ['Scale', 1, 1.15, 1]] as const).map(([label, before, after, next]) =>
        <span key={label} className={'scn-field scn-' + label.toLowerCase()}>{label}<b><s>{before}</s><s>{after}</s><em>{next}</em></b></span>)}
    </div>
  </div>;
});

export const RefineScene = memo(function RefineScene() {
  const close = '222 44 116 116';
  const scenery = <><use href="#art-background" /><use href="#art-frame" /></>;
  return <div className="scn-split scn-refine">
    <div className="scn-board scn-close">
      <svg viewBox={close}>{scenery}<Lantern x={280} /></svg>
      <svg viewBox={close} className="scn-after">{scenery}<Lantern x={280} art="ornate" /></svg>
      <svg viewBox={close} className="scn-corners"><path d="M246 62V53H255M305 53H314V62M314 153V162H305M255 162H246V153" /></svg>
      <i className="scn-divider" />
    </div>
    <div className="scn-chat">
      <p className="scn-bubble">Make this lantern more ornate</p>
      <span className="scn-work"><i><b /></i></span>
      <div className="scn-variants">
        <div className="scn-variant"><svg viewBox="199 46 162 116" preserveAspectRatio="xMidYMid slice"><use href="#art-background" /><Lantern x={280} /></svg>
          <span><strong>Original</strong>Saved</span></div>
        <div className="scn-variant scn-new"><svg viewBox="199 46 162 116" preserveAspectRatio="xMidYMid slice"><use href="#art-background" /><Lantern x={280} art="ornate" /></svg>
          <span><strong>Ornate</strong>In scene</span></div>
      </div>
    </div>
  </div>;
});
