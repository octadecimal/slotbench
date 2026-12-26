import { useEffect, useRef, useState } from 'react';
import { approval, syntheticImages } from '../../../../libs/scenaria/testing/index.ts';
import { composite, gridSprites } from '../../../../libs/scenaria/scene/index.ts';
import { ConceptReview, type Direction } from './ConceptReview.tsx';
import { bounds } from './Regions.tsx';
import type { Plan } from './plan.ts';

const bytes = syntheticImages().get(approval.conceptId)!;

function Painting({ title, hue }: { title: string; hue: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { width, height } = approval.source;
  useEffect(() => {
    canvas.current?.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(bytes), width, height), 0, 0);
  }, [width, height]);
  return <canvas role="img" aria-label={title} ref={canvas} width={width} height={height}
    style={{ filter: 'hue-rotate(' + hue + 'deg)' }} />;
}

function direction(conceptId: string, title: string, hue: number): Direction {
  return {
    title, image: <Painting title={title} hue={hue} />,
    plan: { ...approval, conceptId, approvalId: 'draft-' + conceptId },
  };
}

function GridPreview({ plan: { source, grid } }: { plan: Plan }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { opening } = grid;
  useEffect(() => {
    const { width, height } = opening;
    const size = { width, height };
    const sprites = gridSprites({ ...grid, opening: { x: 0, y: 0, ...size } }, size, 'reels');
    const rgba = composite(size, sprites, new Map());
    canvas.current?.getContext('2d')?.putImageData(new ImageData(new Uint8ClampedArray(rgba), width), 0, 0);
  }, [grid, opening]);
  return <div role="group" aria-label="Exact grid" className="cr-grid"
    style={bounds(opening, source)}>
    <canvas ref={canvas} width={opening.width} height={opening.height} />
  </div>;
}

export function Preview() {
  const [directions, setDirections] = useState<[Direction, ...Direction[]]>([direction('painting', 'Moonlit Garden', 0)]);
  const [requests, setRequests] = useState<Plan[]>([]);
  const [variation, setVariation] = useState('');
  return <ConceptReview directions={directions} exactPreview={plan => <GridPreview plan={plan} />}
    prompt="A moonlit garden with a gilded frame and two lanterns."
    project={<div className="project-info"><strong>Moonlit Garden</strong><p>Landscape · Concept</p>
      {variation && <p>Variation request · {variation}</p>}
      {requests.length > 0 && <details><summary>{requests.length} request confirmed</summary>
        <pre aria-label="Confirmed request">{JSON.stringify(requests[0], null, 2)}</pre>
      </details>}
    </div>}
    status="Synthetic preview · No generation"
    onExplore={(_, text) => {
      setVariation(text);
      if (directions.length === 1) {
        setDirections([directions[0], direction('dawn', 'First light', 75), direction('dusk', 'Blue hour', -65)]);
      } else {
        const n = directions.length + 1;
        setDirections([...directions, direction('study-' + n, 'Study ' + n, n * 47)]);
      }
    }}
    onChange={plan => {
      const next: [Direction, ...Direction[]] = [...directions];
      const index = next.findIndex(d => d.plan.conceptId === plan.conceptId);
      next[index] = { ...next[index]!, plan };
      setDirections(next);
    }}
    onApprove={plan => setRequests(previous => [...previous, plan])}
  />;
}
