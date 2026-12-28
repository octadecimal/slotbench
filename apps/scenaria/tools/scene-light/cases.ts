import type { DrawSceneOptions } from '@slotbench/scene';
import { placement } from './synthetic.ts';

export const lightCases: { name: string; x: number; groundY: number; options?: DrawSceneOptions; off?: boolean }[] = [
  { name: 'left', x: 59, groundY: 112 },
  { name: 'right', x: 152, groundY: 112 },
  { name: 'front', x: 106, groundY: 161 },
  { name: 'behind', x: 106, groundY: 81 },
  { name: 'near', x: 106.5, groundY: 133 },
  { name: 'far', x: 273, groundY: 95 },
  { name: 'off', x: 120, groundY: 115, off: true },
  { name: 'evening', x: 120, groundY: 115, options: { look: 'evening' } },
  { name: 'upright', x: 75, groundY: 165, options: { layout: 'portrait' } },
];

export function lightFixturePose(doc: ReturnType<typeof import('./synthetic.ts').syntheticScene>, c: typeof lightCases[number]) {
  const scene = structuredClone(doc);
  const layout = c.options?.layout === 'portrait' ? scene.layouts.portrait! : scene.layouts.landscape;
  const carrier = layout.placements['piece-3']!.position;
  const lamp = scene.hierarchy.elements.find(e => e.kind === 'light')!;
  layout.placements.lamp = { ...placement(c.x - carrier.x, c.groundY - carrier.y - lamp.height), opacity: 0.9, visible: !c.off };
  return { scene, size: layout.size, options: c.options };
}
