import { useRef } from 'react';
import type { Dimensions, Region } from '../../../../libs/scenaria/contracts/index.ts';
import { Button } from '../../../../libs/scenaria/ui/index.tsx';
import { isSplitPlan } from '../../../../libs/scenaria/splits/saved.ts';
import { adjust, regionOf, setRegion, type Edit, type Plan } from './plan.ts';

export function bounds(rect: Region, size: Dimensions) {
  return {
    left: rect.x / size.width * 100 + '%', top: rect.y / size.height * 100 + '%',
    width: rect.width / size.width * 100 + '%', height: rect.height / size.height * 100 + '%',
  };
}

type Drag = { pointer: number; x: number; y: number; start: Region; sx: number; sy: number };

export function Regions({ plan, selected, select, edit }: {
  plan: Plan; selected: string; select: (id: string) => void; edit: (change: Edit) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const { source } = plan;
  const regions = plan.elements.flatMap(item => {
    const rect = regionOf(plan, item);
    return rect && Object.values(rect).every(Number.isFinite) ? [{
      id: item.id, name: item.kind !== 'reels' ? item.name : isSplitPlan(plan) ? 'Grid' : 'Opening', rect,
    }] : [];
  });
  // Keep smaller regions reachable without moving the node holding pointer capture.
  const stack = regions.toSorted((a, b) => b.rect.width * b.rect.height - a.rect.width * a.rect.height);
  const rank = new Map(stack.map(({ id }, i) => [id, i]));

  return <div className="cr-regions" ref={frame}>
    {regions.map(({ id, name, rect }) =>
      <div key={id} className="cr-region" data-active={selected === id}
        style={{ ...bounds(rect, source), zIndex: rank.get(id) }}>
        {[false, true].map(resize => {
          const action = resize ? 'Resize' : 'Move';
          function change(start: Region, x: number, y: number) {
            edit(setRegion(id, adjust(start, source, resize, x, y)));
          }
          return <Button key={action} className={resize ? 'cr-resize' : 'cr-move'}
            aria-label={action + ' ' + name} onFocus={() => select(id)}
            onPointerDown={event => {
              if (event.button !== 0 || drag.current) return;
              event.currentTarget.focus({ preventScroll: true });
              event.currentTarget.setPointerCapture(event.pointerId);
              const box = frame.current!.getBoundingClientRect();
              drag.current = { pointer: event.pointerId, start: rect, x: event.clientX, y: event.clientY,
                sx: source.width / box.width, sy: source.height / box.height };
            }}
            onPointerMove={event => {
              const d = drag.current;
              if (d?.pointer === event.pointerId) {
                // Always measure from the same source rectangle. Rounding each event loses subpixel moves.
                change(d.start, (event.clientX - d.x) * d.sx, (event.clientY - d.y) * d.sy);
              }
            }}
            onLostPointerCapture={event => {
              if (event.pointerId === drag.current?.pointer) drag.current = null;
            }}
            onKeyDown={event => {
              const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft');
              const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp');
              if (!dx && !dy) return;
              event.preventDefault();
              change(rect, dx, dy);
            }}>
            {!resize && <span>{name}</span>}
          </Button>;
        })}
      </div>)}
  </div>;
}
