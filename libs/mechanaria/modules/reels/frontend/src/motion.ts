// How far a reel has moved down from rest, and how it knocks once it has stopped.
// Distances are in cells and times in milliseconds.

/** How a reel starts and runs. */
export interface SpinMotion {
  /** Cells in a millisecond, at full speed. */
  readonly speed: number;
  /** The time constant of coming to full speed. After three of it, 95% is reached. */
  readonly speedUpMs: number;
  /** How far the strip lifts while it starts, in cells. */
  readonly liftCells: number;
  /** How long the lift takes. 0 for none. */
  readonly liftMs: number;
}

/**
 * Cells rolled, `ms` after the reel started, if nothing stopped it. Slightly negative at
 * first, where the strip lifts before it drops.
 */
export function wayAt(
  { speed, speedUpMs, liftCells, liftMs }: SpinMotion,
  ms: number,
): number {
  if (ms <= 0) return 0;
  const behind =
    speedUpMs > 0 ? speedUpMs * (1 - Math.exp(-ms / speedUpMs)) : 0;
  const lift = ms < liftMs ? liftCells * Math.sin((Math.PI * ms) / liftMs) : 0;
  return speed * (ms - behind) - lift;
}

/** Cells in a millisecond, `ms` after the reel started, without the lift. */
export function speedAt({ speed, speedUpMs }: SpinMotion, ms: number): number {
  if (ms <= 0) return 0;
  return speedUpMs > 0 ? speed * (1 - Math.exp(-ms / speedUpMs)) : speed;
}

/**
 * When a reel that stops after `cells` is there, in ms after it started, as `wayAt` has
 * it after the lift. The way never quite reaches full speed, so it has no closed form.
 */
export function arrivesAfter(
  { speed, speedUpMs }: SpinMotion,
  cells: number,
): number {
  const atFullSpeed = cells / speed;
  // Newton's steps, from the time behind a reel that had all of its speed at once. The
  // way curves upward, so each step comes closer from above.
  let ms = atFullSpeed + speedUpMs;
  for (let step = 0; speedUpMs > 0 && step < 40; step += 1) {
    const left = Math.exp(-ms / speedUpMs);
    const over = ms - speedUpMs * (1 - left) - atFullSpeed;
    if (over <= 1e-9 || left >= 1) break;
    ms -= over / (1 - left);
  }
  return ms;
}

export const knockShapes = [
  "spring",
  "light",
  "hanging",
  "heavy",
  "ringing",
] as const;
export type KnockShape = (typeof knockShapes)[number];

export interface Knock {
  readonly shape: KnockShape;
  /** How far the symbols go below their place at most, in cells. */
  readonly size: number;
  /** When they are at rest. */
  readonly restMs: number;
}

/** When the humps of the short shapes are highest. */
const peakMs = { light: 42, hanging: 55, heavy: 62 } as const;

const ring = (ms: number) => Math.exp(-ms / 150) * Math.sin(ms / 40);
/** The first and highest place of `ring`, which the size is measured by. */
const ringPeak = ring(40 * Math.atan(150 / 40));

/** How far each material goes below its place, in cells. */
const materialSizes = {
  light: 0.051,
  hanging: 0.058,
  heavy: 0.084,
  // A ring of this strength, which dies as it swings, so it reaches less far.
  ringing: 0.047 * ringPeak,
} as const;

/**
 * The knock of a symbol that names what it is made of: its own shape and size, and the
 * game's time until rest. `share` is what is left of it, as with less movement.
 */
export const materialKnock = (
  material: keyof typeof materialSizes,
  restMs: number,
  share = 1,
): Knock => ({
  shape: material,
  size: restMs > 0 ? materialSizes[material] * share : 0,
  restMs,
});

/** This long before rest, a short shape begins to be eased to nothing. */
const easeForMs = 70;

/** How far below its place a symbol is, `ms` after its reel stopped. */
export function knockAt({ shape, size, restMs }: Knock, ms: number): number {
  if (ms <= 0 || ms >= restMs || size === 0) return 0;
  if (shape === "spring") return size * Math.sin((Math.PI * ms) / restMs);
  const curve =
    shape === "ringing"
      ? ring(ms) / ringPeak
      : (ms / peakMs[shape]) * Math.exp(1 - ms / peakMs[shape]);
  // A knock of less than twice that is eased through its second half.
  const from = restMs - Math.min(easeForMs, restMs / 2);
  const share = Math.max(0, (ms - from) / (restMs - from));
  // Fading the curve, and not drawing a new one to rest, keeps it without a kink and on
  // its own side of the place.
  return size * curve * (1 - share * share * (3 - 2 * share));
}
