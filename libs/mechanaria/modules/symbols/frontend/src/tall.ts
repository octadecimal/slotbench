// The tall picture of an open reel: when it comes, how it rises, how the symbols that
// stood there leave, and how it goes with the next spin.
import type { Data, Json } from "mechanaria-engine-core/contract";
import type { Clock } from "mechanaria-engine-core/systems/clock";
import type {
  Dive,
  ReelFrame,
  ReelPart,
  StageElement,
  TallClip,
  TallNode,
  TallState,
} from "mechanaria-engine-core/systems/frontend/stage";

/** How long a symbol takes to fade, while the picture's upper edge crosses its place. */
const leaveMs = 120;
/** How long the picture takes to come with less movement. */
const stillMs = 120;
/** How the symbols of a reel leave under a clip, which a game chooses. */
export interface Leave {
  /** When they begin to leave, in ms from the clip's start. */
  readonly from: number;
  /** When the one in the lowest row is gone. */
  readonly by: number;
  /** How much later one is gone in each row above it. */
  readonly row: number;
  /** How far each sinks as it fades, in parts of a cell. */
  readonly sink: number;
  /** The height in its cell below which it cannot be seen, or 0 for none. */
  readonly waterline: number;
}

const clamp = (share: number) => Math.min(1, Math.max(0, share));
const ease = (share: number) => share * share * (3 - 2 * share);
/** The share of the time after which `ease` has gone this share of the way. */
const reachedAt = (way: number) => 0.5 - Math.sin(Math.asin(1 - 2 * way) / 3);

/** The symbols of a reel, from the top. A cell may have none. */
export type Reel = readonly (string | null)[];

/** A reel that is opening or open. */
interface Opening {
  readonly before: Reel;
  readonly after: Reel;
  /** The row that the symbol landed in, when it was one. */
  readonly row: number | undefined;
  /** When its picture starts to rise. */
  readonly start: number;
  readonly ms: number;
  readonly still: boolean;
  /** What the picture and the one beneath play, those that have a clip. */
  readonly clips: ReturnType<TallNode["clips"]>;
  /** Whether the reel has moved since, and how many whole rows. */
  travelled: boolean;
  /** When it first moved. */
  left?: number;
  rolled: number;
  /** Whether the roll of its reel has painted it since the last picture. */
  byRoll: boolean;
}

interface Column {
  readonly part: ReelPart;
  readonly node: TallNode;
}

export interface TallReels {
  /** Opens these reels. Resolves when the last picture stands. */
  open(reels: readonly TallReel[], ms: number, still: boolean): Promise<void>;
  isOpen(column: number): boolean;
  /** How the symbol that stood in this row is seen, or undefined as usual. */
  old(
    column: number,
    row: number,
  ): { readonly opacity: number; readonly dive?: Dive } | undefined;
  /** How much can be seen of what lies beyond the rows that a moving reel starts from. */
  beyondOpacity(column: number): number | undefined;
  /** What the reel of this column did last. */
  rolled(column: number, frame: ReelFrame | "move" | undefined): void;
  /** A grid is shown on the reels, of which those in `moving` are not at rest. */
  shown(grid: readonly Reel[], moving: readonly boolean[]): void;
  /** What a jump replays: kept until `snap`. */
  remember(): () => void;
  /** These reels open, after `at` events of the round. */
  replay(reels: readonly TallReel[], at: number): void;
  /** The replay passed a new grid, the event at `at`, which closes what was open. */
  spun(at: number): void;
  snap(): void;
}

export interface TallReel {
  readonly column: number;
  readonly before: Reel;
  readonly after: Reel;
  /** The row that the symbol landed in, when it was one. */
  readonly row?: number;
  /** How long after `open` its picture starts to rise. */
  readonly delay?: number;
}

/** A wave that opens the reels one after another. */
export interface Wave {
  /** The element of the scene that it starts from. */
  readonly from: StageElement;
  /** The time it needs to the farthest of the reels that open. */
  readonly ms: number;
  /** How many times shorter a way up or down looks than one to the side. */
  readonly flat: number;
  /** How long before the wave is there an opening begins. */
  readonly early: number;
}

/**
 * When each reel starts to open. The wave reaches a reel at the middle of the cell in
 * which `symbol` landed, the nearest if there are several. It slows as it goes: after a
 * part p of its time it has gone p to the power of 0.78 of its way.
 */
export function waveDelays(
  wave: Wave,
  area: StageElement,
  symbol: string,
  reels: readonly TallReel[],
): TallReel[] {
  const from = wave.from.sceneCenter?.();
  if (!from) return [...reels];
  const ways = reels.map(({ column, before }) => {
    const rows = Array.from({ length: area.grid.rows }, (_, row) => row);
    const landed = rows.filter((row) => before[row] === symbol);
    return Math.min(
      ...(landed.length ? landed : rows).map((row) => {
        const cell = area.cellCenter!(column, row);
        return Math.hypot(cell.x - from.x, (cell.y - from.y) * wave.flat);
      }),
    );
  });
  const farthest = Math.max(...ways);
  return reels.map((reel, index) => {
    const part = farthest > 0 ? (ways[index]! / farthest) ** (1 / 0.78) : 1;
    return { ...reel, delay: Math.max(0, wave.ms * part - wave.early) };
  });
}

/** The reels of an opening: those that the grid after it fills with `symbol`. */
export function tallReels(
  symbol: string,
  before: Json,
  after: readonly Reel[],
): TallReel[] {
  const landed = Array.isArray(before) ? (before as readonly Json[]) : [];
  return after.flatMap((reel, column) => {
    if (reel.length === 0 || !reel.every((id) => id === symbol)) return [];
    const before = (landed[column] ?? []) as Reel;
    const rows = before.flatMap((id, row) => (id === symbol ? [row] : []));
    const one = { column, before, after: reel };
    return [rows.length === 1 ? { ...one, row: rows[0]! } : one];
  });
}

export function createTallReels({
  area,
  picture,
  beneath,
  clock,
  refade,
  reducedMotion,
  leave,
}: {
  readonly area: StageElement;
  readonly picture: StageElement;
  readonly beneath: StageElement | undefined;
  readonly clock: Clock;
  readonly reducedMotion: () => boolean;
  readonly leave: Leave;
  /** Shows the symbols of a reel as `old` says. */
  readonly refade: (column: number) => void;
}): TallReels {
  const { rows, columns } = area.grid;
  // Made while the game loads, one for every reel, so that a round makes nothing new.
  const reels: readonly Column[] = Array.from(
    { length: columns },
    (_, column) => {
      const part = area.reel(column);
      return { part, node: part.attachTall(picture, beneath) };
    },
  );
  const open = new Map<number, Opening>();
  let waiting: (() => void)[] = [];
  let frames: { atRest: boolean; stop: () => void } | undefined;
  /** The reels that stay open, and after how many events each opened. */
  let replayed: Map<number, TallReel & { readonly at: number }> | undefined;

  const opened = (
    { column, before, after, row }: TallReel,
    start: number,
    ms: number,
    still: boolean,
  ): Opening => ({
    before,
    after,
    row,
    start,
    ms,
    still,
    clips: reels[column]!.node.clips(row),
    travelled: false,
    byRoll: false,
    rolled: 0,
  });
  /** A reel that is open already, whose clips are where their loops start. */
  const standing = (reel: TallReel): Opening => {
    const one = opened(reel, -Infinity, 0, reducedMotion());
    const { picture, beneath: under } = one.clips;
    // With less movement it does not fade in either.
    if (one.still || (!picture && !under)) return one;
    return {
      ...one,
      start: clock.now() - opensAfter({ ...one, still: false }),
    };
  };

  /** When the reel counts as open, from its start. */
  const opensAfter = ({ ms, still, clips }: Opening) => {
    if (still) return stillMs;
    // What has no clip takes the time of the opening.
    const of = (clip: TallClip | undefined) => clip?.opensAt ?? ms;
    return Math.max(
      of(clips.picture),
      beneath === undefined ? 0 : of(clips.beneath),
    );
  };
  /** When the picture stands. The last old symbol is gone by then. */
  const endOf = (one: Opening) => one.start + opensAfter(one);
  /** Whether it still needs every frame: it opens, or a clip goes round. */
  const moves = (one: Opening, now: number) =>
    now < endOf(one) ||
    (!one.still && !!(one.clips.picture?.loops || one.clips.beneath?.loops));

  /** A clip has no upper edge that reaches them, so the game says how they leave. */
  const underClip = (one: Opening, row: number, since: number) => {
    // A clip for one row draws what landed there from its first picture.
    const drawn = one.clips.picture?.name !== "opens" && row === one.row;
    // None is gone before it begins to leave, whatever the game says.
    const gone = Math.max(leave.from, leave.by + (rows - 1 - row) * leave.row);
    if ((drawn && since >= 0) || clock.now() >= endOf(one) || since >= gone) {
      return { opacity: 0 };
    }
    const share = clamp((since - leave.from) / (gone - leave.from));
    if (share === 0 || (leave.sink === 0 && leave.waterline === 0)) {
      return { opacity: 1 - share };
    }
    const dive: Dive = {
      down: leave.sink * share,
      // The line rises into its place, so that nothing is cut off at once.
      ...(leave.waterline > 0 && {
        waterline: { height: leave.waterline, ramp: Math.min(1, share * 4) },
      }),
    };
    return { opacity: 1 - share, dive };
  };
  /** The picture climbs, and each symbol goes as its upper edge reaches it. */
  const underEdge = ({ ms }: Opening, row: number, since: number) => {
    // It is gone only when the edge has passed the top of its place, so that the
    // place never stands empty.
    const gone = ms * reachedAt((rows - row) / rows);
    if (since >= gone) return 0;
    const from = Math.max(
      ms * reachedAt((rows - 1 - row) / rows),
      gone - leaveMs,
    );
    return 1 - clamp((since - from) / (gone - from));
  };

  const stateOf = (one: Opening, now: number): TallState | undefined => {
    const { start, ms, still, rolled, clips, row } = one;
    if (now < start) return undefined;
    // With less movement a clip stands where its loop starts.
    const clip = (clips.picture || clips.beneath) && {
      clip: { row, ...(!still && { time: now - start }) },
    };
    if (still) {
      const share = clamp((now - start) / stillMs);
      return { rise: 1, opacity: share, beneath: share, rolled, ...clip };
    }
    const rise = now >= endOf(one) ? 1 : ease(clamp((now - start) / ms));
    return { rise, opacity: 1, beneath: rise, rolled, ...clip };
  };

  const paint = (column: number) => {
    const one = open.get(column);
    reels[column]?.node.show(one && stateOf(one, clock.now()));
    refade(column);
  };

  const still = () => {
    frames?.stop();
    frames = undefined;
  };
  /** Asks for every frame, at rest once all that still moves are loops. */
  const listen = (atRest: boolean) => {
    if (frames?.atRest === atRest) return;
    const old = frames;
    frames = { atRest, stop: clock.eachFrame(frame, { atRest }) };
    old?.stop();
  };

  const settle = () => {
    const now = clock.now();
    const all = [...open.values()];
    const opening = all.some((one) => now < endOf(one));
    if (all.some((one) => moves(one, now))) listen(!opening);
    else still();
    if (opening) return;
    for (const done of waiting.splice(0)) done();
  };

  const close = (column: number) => {
    if (!open.delete(column)) return;
    paint(column);
    settle();
  };

  const frame = () => {
    // A reel that rolls was painted where it rolled, once for this picture.
    for (const [column, one] of open) {
      if (one.byRoll) one.byRoll = false;
      else paint(column);
    }
    settle();
  };

  return {
    open(opening, ms, still) {
      const start = clock.now();
      for (const { delay = 0, ...reel } of opening) {
        // With less movement there is no wave, and all come at once.
        const from = still ? start : start + delay;
        open.set(reel.column, opened(reel, from, ms, still));
        paint(reel.column);
      }
      const done = new Promise<void>((resolve) => void waiting.push(resolve));
      settle();
      return done;
    },
    isOpen: (column) => open.has(column),
    old(column, row) {
      const one = open.get(column);
      if (!one) return undefined;
      const { start, still, clips } = one;
      const since = clock.now() - start;
      if (still) return { opacity: 1 - clamp(since / stillMs) };
      return clips.picture
        ? underClip(one, row, since)
        : { opacity: underEdge(one, row, since) };
    },
    beyondOpacity(column) {
      const one = open.get(column);
      if (!one) return undefined;
      // It was out of sight, so it comes back softly.
      return one.left === undefined
        ? 0
        : clamp((clock.now() - one.left) / leaveMs);
    },
    rolled(column, seen) {
      const one = open.get(column);
      if (!one) return;
      if (seen === "move") {
        // Only reels without symbol pictures move like this, and their picture cannot
        // travel with the strip that wraps around.
        if (reels[column]!.part.pose.y !== 0) close(column);
        return;
      }
      if (!seen || seen.settled) {
        if (one.travelled) close(column);
        return;
      }
      one.travelled = true;
      one.left ??= clock.now();
      one.rolled = Math.floor(seen.distance);
      if (one.rolled > rows) return close(column);
      one.byRoll = true;
      paint(column);
    },
    shown(grid, moving) {
      for (const [column, one] of open) {
        if (moving[column] || one.travelled) continue;
        const now = grid[column] ?? [];
        const same = (reel: Reel) =>
          reel.length === now.length &&
          reel.every((id, row) => id === now[row]);
        if (!same(one.after) && !same(one.before)) close(column);
      }
    },
    remember() {
      const before = [...open].map(([column, { before, after, row }]) => ({
        column,
        before,
        after,
        ...(row !== undefined && { row }),
        // Before every event of the round that is replayed.
        at: -1,
      }));
      return () => {
        replayed = new Map(before.map((reel) => [reel.column, reel]));
      };
    },
    replay(opening, at) {
      replayed ??= new Map();
      for (const one of opening) replayed.set(one.column, { ...one, at });
    },
    spun(at) {
      for (const [column, reel] of replayed ?? []) {
        if (reel.at < at) replayed?.delete(column);
      }
    },
    snap() {
      still();
      waiting = [];
      open.clear();
      for (const [column, reel] of replayed ?? []) {
        open.set(column, standing(reel));
      }
      replayed = undefined;
      for (let column = 0; column < reels.length; column += 1) paint(column);
      // A loop goes on from there.
      settle();
    },
  };
}

/** What `open` is called with. */
export function openData(data: Data) {
  return {
    before: data["before"] ?? [],
    after: data["after"] ?? [],
    ms: typeof data["ms"] === "number" ? data["ms"] : 500,
  };
}
