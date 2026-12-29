// How far a reel has moved down from rest, as functions of time. Distances are in cells
// and times in milliseconds. Reels without a list repeat their grid above the opening,
// so their distance can start over each time they move by a full grid.

/** How long a reel takes to come to full speed. */
export const speedUpMs = 250;
const bounceMs = 180;

export interface Strip {
  /** How many cells a reel has. */
  readonly length: number;
  /** Cells in a millisecond, at full speed. */
  readonly speed: number;
}

/** Where a reel is, this long after it started from rest. */
export function spinning({ length, speed }: Strip, ms: number): number {
  const distance =
    ms < speedUpMs
      ? (speed * ms * ms) / (2 * speedUpMs)
      : speed * (ms - speedUpMs / 2);
  return distance % length;
}

/**
 * Where a reel is, this long after it began to stop at `from`. It lands after `landsIn`,
 * and changes its speed by up to a half so that it is in place just then. After that it
 * goes below rest by the bounce, and comes back. Undefined once it is at rest.
 */
export function stopping(
  { length, speed }: Strip,
  {
    from,
    landsIn,
    bounce,
  }: {
    readonly from: number;
    /** At least the time that a whole length takes. */
    readonly landsIn: number;
    readonly bounce: number;
  },
  ms: number,
): number | undefined {
  if (ms < landsIn) {
    const lengths = Math.max(1, Math.round((from + speed * landsIn) / length));
    const distance = lengths * length - from;
    return (from + (distance * ms) / landsIn) % length;
  }
  const share = (ms - landsIn) / bounceMs;
  if (bounce === 0 || share >= 1) return undefined;
  return bounce * Math.sin(Math.PI * share);
}
