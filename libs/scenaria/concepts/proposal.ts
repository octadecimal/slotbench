import type { Dimensions } from '../contracts/index.ts';
import { provisionalSymbols } from '../scene/symbols.ts';

/** Estimates in source pixels. The artist can correct every inferred placement before building. */
export function proposal(source: Dimensions, layers: boolean) {
  const { width, height } = source;
  function region(left: number, top: number, right: number, bottom: number) {
    const x = Math.floor(left * width), y = Math.floor(top * height);
    return { x, y, width: Math.ceil(right * width) - x, height: Math.ceil(bottom * height) - y };
  }
  const grid = { opening: region(.21, .2, .79, .8), columns: 5, rows: 3,
    symbols: Array.from({ length: 15 }, (_, i) => provisionalSymbols[i % provisionalSymbols.length]!) };
  const whole = { x: 0, y: 0, ...source };
  // A split finds the objects and the frame itself, so only the grid is an estimate.
  if (layers) return {
    grid, uncertain: ['reels'], roots: ['foreground', 'machine', 'plate'],
    elements: [
      { id: 'foreground', name: 'Foreground', kind: 'foreground', region: whole },
      { id: 'machine', name: 'Reels', kind: 'group', children: ['reels'] },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      { id: 'plate', name: 'Background', kind: 'background', region: whole },
    ],
  };
  return {
    grid, uncertain: ['reels', 'frame', 'left', 'right'],
    roots: ['left', 'right', 'frame', 'reels', 'plate'],
    elements: [
      { id: 'left', name: 'Left subject', kind: 'prop', region: region(0, .4, .2, 1) },
      { id: 'right', name: 'Right subject', kind: 'prop', region: region(.8, .4, 1, 1) },
      { id: 'frame', name: 'Reel frame', kind: 'frame', region: region(.14, .1, .86, .9) },
      { id: 'reels', name: 'Runtime reels', kind: 'reels' },
      { id: 'plate', name: 'Background', kind: 'background', region: whole },
    ],
  };
}
