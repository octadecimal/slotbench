// How far a reel has moved down from rest, as functions of time. Distances are in cells
// and times in milliseconds. Reels without a list repeat their grid above the opening,
// so their distance can start over each time they move by a full grid.

/** How long a reel takes to come to full speed after any pull-back. */
export const speedUpMs = 250;
const defaultBounceMs = 180;

export interface Strip {
  /** How many cells a reel has. */
  readonly length: number;
  /** Cells in a millisecond, at full speed. */
  readonly speed: number;
}

export interface SpinMotion {
  /** How far upward a reel pulls back before running, in cells. */
  readonly pullDistance?: number;
  /** Duration of the pull-back in milliseconds. */
  readonly pullMs?: number;
  /** Delay in milliseconds between consecutive reels starting. */
  readonly startStagger?: number;
}

/** Signed distance in cells from rest, `ms` after the spin began for `reel`. */
export function spinDistance(
  speed: number,
  ms: number,
  motion?: SpinMotion,
  reel = 0,
): number {
  const t = ms - reel * (motion?.startStagger ?? 0);
  if (t <= 0) return 0;
  const pullMs = motion?.pullMs ?? 0;
  const pullDistance = pullMs > 0 ? (motion?.pullDistance ?? 0) : 0;
  if (pullMs > 0 && t < pullMs) {
    return -pullDistance * 0.5 * (1 - Math.cos((Math.PI * t) / pullMs));
  }
  const runMs = t - pullMs;
  const runDistance =
    runMs < speedUpMs
      ? (speed * runMs * runMs) / (2 * speedUpMs)
      : speed * (runMs - speedUpMs / 2);
  return -pullDistance + runDistance;
}

/** Instantaneous speed in cells/ms, `ms` after the spin began for `reel`. */
export function spinVelocity(
  speed: number,
  ms: number,
  motion?: SpinMotion,
  reel = 0,
): number {
  const t = ms - reel * (motion?.startStagger ?? 0);
  if (t <= 0) return 0;
  const pullMs = motion?.pullMs ?? 0;
  const pullDistance = pullMs > 0 ? (motion?.pullDistance ?? 0) : 0;
  if (pullMs > 0 && t < pullMs) {
    return (
      -(pullDistance * Math.PI * Math.sin((Math.PI * t) / pullMs)) /
      (2 * pullMs)
    );
  }
  const runMs = t - pullMs;
  return runMs < speedUpMs ? (speed * runMs) / speedUpMs : speed;
}

/** Where a reel is, this long after it started from rest. */
export function spinning(
  { length, speed }: Strip,
  ms: number,
  motion?: SpinMotion,
  reel = 0,
): number {
  const distance = spinDistance(speed, ms, motion, reel);
  if (!Number.isFinite(length) || distance < 0) return distance;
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
    bounceMs = defaultBounceMs,
  }: {
    readonly from: number;
    /** At least the time that a whole length takes. */
    readonly landsIn: number;
    readonly bounce: number;
    readonly bounceMs?: number;
  },
  ms: number,
): number | undefined {
  if (ms < landsIn) {
    const lengths = Math.max(1, Math.round((from + speed * landsIn) / length));
    const distance = lengths * length - from;
    return (from + (distance * ms) / landsIn) % length;
  }
  if (bounce === 0) return undefined;
  const effectiveBounceMs = bounceMs > 0 ? bounceMs : defaultBounceMs;
  const share = (ms - landsIn) / effectiveBounceMs;
  if (share >= 1) return undefined;
  return bounce * Math.sin(Math.PI * share);
}

/**
 * Signed distance and instantaneous speed (cells/ms) during a landing segment
 * from `fromDistance` to `landsAt` over `landsIn` ms, followed by a spring of
 * `bounce` cells over `bounceMs` ms. Returns `undefined` for distance once at rest.
 */
export function landingAt(
  {
    fromDistance,
    landsAt,
    landsIn,
    startVelocity,
    bounce,
    bounceMs = defaultBounceMs,
  }: {
    readonly fromDistance: number;
    readonly landsAt: number;
    readonly landsIn: number;
    /** When provided, eases smoothly from this velocity (cells/ms) to land slower. */
    readonly startVelocity?: number;
    readonly bounce: number;
    readonly bounceMs?: number;
  },
  ms: number,
): { readonly distance: number | undefined; readonly velocity: number } {
  if (ms < landsIn) {
    const u = Math.max(0, ms) / landsIn;
    const delta = landsAt - fromDistance;
    if (startVelocity !== undefined) {
      const v0Dt = startVelocity * landsIn;
      const distance = fromDistance + v0Dt * u + (delta - v0Dt) * u * u;
      const velocity = (v0Dt + 2 * (delta - v0Dt) * u) / landsIn;
      return { distance, velocity };
    }
    return {
      distance: fromDistance + delta * u,
      velocity: delta / landsIn,
    };
  }
  if (bounce === 0) {
    return { distance: undefined, velocity: 0 };
  }
  const effectiveBounceMs = bounceMs > 0 ? bounceMs : defaultBounceMs;
  const share = (ms - landsIn) / effectiveBounceMs;
  if (share >= 1) return { distance: undefined, velocity: 0 };
  return {
    distance: landsAt + bounce * Math.sin(Math.PI * share),
    velocity:
      (bounce * Math.PI * Math.cos(Math.PI * share)) / effectiveBounceMs,
  };
}
