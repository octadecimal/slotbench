import { useEffect, type RefObject } from 'react';
import { heldOffset, restAfter, turnReels, type Turn } from './spin.ts';

/** Turns the reels of every scene that `paint` draws, until they are at rest again. `still` shows them at rest at once. */
export function useSpin({ turn, paint, spinning, still = false, length }: {
  turn: RefObject<Turn>; paint: RefObject<(() => void) | undefined>; spinning: boolean; still?: boolean; length: number;
}) {
  useEffect(() => {
    if (still || (!spinning && !turn.current.offset)) return;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    let last: number | undefined;
    // When the frame being drawn began, until the next callback shows how long it held up the page.
    let drawing: number | undefined;
    let ready = 0;
    let frame = requestAnimationFrame(function step() {
      const now = performance.now();
      if (drawing !== undefined) ready = now + restAfter(now - drawing);
      drawing = undefined;
      if (now < ready) {
        frame = requestAnimationFrame(step);
        return;
      }
      // A hidden tab stops the frames. Don't jump ahead when they start again. Reels that are
      // stopping follow the clock, so that slow frames can't keep them turning.
      const passed = (now - (last ?? now)) / 1000;
      const seconds = spinning ? Math.min(0.05, passed) : passed;
      last = now;
      const next = reduced.matches ? { offset: spinning ? heldOffset : 0 }
        : turnReels(turn.current, seconds, spinning, length);
      const moved = next.offset !== turn.current.offset;
      turn.current = next;
      if (moved) {
        drawing = now;
        paint.current?.();
      }
      if (spinning || next.offset) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [turn, paint, spinning, still, length]);
}
