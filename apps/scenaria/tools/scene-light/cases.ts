import { isLamp } from '@slotbench/scene';
import type { DrawSceneOptions } from '@slotbench/scene';
import { placement, withDaylight } from './synthetic.ts';

export const lightCases: { name: string; x: number; groundY: number; options?: DrawSceneOptions; off?: boolean; amount?: number; both?: boolean }[] = [
  { name: 'left', x: 59, groundY: 112 },
  { name: 'right', x: 152, groundY: 112 },
  { name: 'front', x: 106, groundY: 161 },
  { name: 'behind', x: 106, groundY: 81 },
  { name: 'near', x: 106.5, groundY: 133 },
  { name: 'far', x: 273, groundY: 95 },
  { name: 'off', x: 120, groundY: 115, off: true },
  { name: 'evening', x: 120, groundY: 115, options: { look: 'evening' } },
  { name: 'upright', x: 75, groundY: 165, options: { layout: 'portrait' } },
  { name: 'sun-right', x: 120, groundY: 115, options: { sun: { direction: 0, rise: 15 } }, amount: 1 },
  { name: 'sun-front', x: 120, groundY: 115, options: { sun: { direction: 90, rise: 45 } }, amount: 1 },
  { name: 'sun-left', x: 120, groundY: 115, options: { sun: { direction: 180, rise: 80 } }, amount: 0.5 },
  { name: 'sun-back', x: 75, groundY: 165, options: { layout: 'portrait', sun: { direction: 270, rise: 45 } }, amount: 1 },
  { name: 'sun-zero', x: 120, groundY: 115, options: { sun: { direction: 45, rise: 45 } }, amount: 0 },
  { name: 'sun-and-lamp', x: 120, groundY: 115, options: { sun: { direction: 45, rise: 45 } }, amount: 1, both: true },
];

export function lightFixturePose(doc: ReturnType<typeof import('./synthetic.ts').syntheticScene>, c: typeof lightCases[number]) {
  const scene = c.amount === undefined ? structuredClone(doc) : withDaylight(doc, c.amount, c.both);
  const layout = c.options?.layout === 'portrait' ? scene.layouts.portrait! : scene.layouts.landscape;
  const carrier = layout.placements['piece-3']!.position;
  const lamp = scene.hierarchy.elements.find(isLamp)!;
  layout.placements.lamp = {
    ...placement(c.x - carrier.x, c.groundY - carrier.y - lamp.height),
    opacity: 0.9, visible: !c.off && (c.amount === undefined || c.both === true),
  };
  return { scene, size: layout.size, options: c.options };
}
