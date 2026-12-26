/** Where the reels are, in cells down from rest. Turning has a target once they are stopping. */
export type Turn = { offset: number; stop?: { at: number; distance: number } };

// Cells each second.
const speed = 11;
// Milliseconds. A page that is held up for longer feels stuck.
const slow = 50;
const longest = 1000;
/**
 * How long to leave the page alone after a frame that took this many milliseconds, so that Stop always
 * answers: as long as a slow frame took, but at most a second. A frame seems to take as long as the tab
 * was hidden or the computer slept, and the reels must not wait that long again.
 */
export const restAfter = (took: number) => took > slow ? Math.min(took, longest) : 0;
/** Reduced motion holds the reels here instead of moving them. */
export const heldOffset = 0.5;

/** One step of a spin. The reels keep turning, then slow down to rest after the artist stops them. */
export function turnReels(turn: Turn, seconds: number, spinning: boolean, length: number): Turn {
  if (spinning) return { offset: (turn.offset + speed * seconds) % length };
  if (!turn.offset) return { offset: 0 };
  // The reels are a loop, so its end is the scene at rest. Leave at least two cells to slow down.
  const at = turn.stop?.at ?? (length - turn.offset < 2 ? 2 * length : length);
  const distance = turn.stop?.distance ?? at - turn.offset;
  const left = at - turn.offset;
  const offset = turn.offset + Math.max(0.2, speed * Math.sqrt(left / distance)) * seconds;
  return offset >= at ? { offset: 0 } : { offset, stop: { at, distance } };
}
