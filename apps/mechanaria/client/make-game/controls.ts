import type { BuiltScene, Placement } from "@slotbench/scene";
import type { Box, Size } from "./pictures.ts";
import type { LayoutName } from "./reel-pictures.ts";

export const readouts = ["balance", "bet", "win"] as const;
export const readoutHeight = { landscape: 40, portrait: 38 } as const;
const readoutWidths = {
  landscape: [98, 47, 47],
  portrait: [116, 60, 60],
} as const;

type Band = Pick<Box, "x" | "width">;
export interface Obstacle extends Box {
  id: string;
  shadow?: Box | undefined;
  across?: (top: number, bottom: number) => Band | undefined;
}

function viewFit(name: LayoutName, safe: Box, size: Size) {
  const portrait = name === "portrait";
  const view = portrait
    ? { width: 390, height: 664 }
    : { width: 640, height: 360 };
  const fit = Math.min(
    Math.max(view.width / size.width, view.height / size.height),
    view.width / safe.width,
    view.height / safe.height,
  );
  return { portrait, fit, clearance: 6 / fit };
}

function expandObstacles(pieces: readonly Obstacle[]): Obstacle[] {
  return pieces
    .flatMap(({ id, shadow, ...piece }) =>
      shadow
        ? [
            { ...piece, id },
            { ...shadow, id },
          ]
        : [{ ...piece, id }],
    )
    .filter(({ width, height }) => width > 0 && height > 0);
}

function bandsIn(
  y: number,
  height: number,
  clearance: number,
  obstacles: readonly Obstacle[],
) {
  const top = y - clearance;
  const bottom = y + height + clearance;
  return obstacles
    .flatMap((piece) => {
      if (piece.y >= bottom - 1e-9 || piece.y + piece.height <= top + 1e-9)
        return [];
      const span = piece.across ? piece.across(top, bottom) : piece;
      return span ? [{ ...span, id: piece.id }] : [];
    })
    .sort((a, b) => a.x - b.x);
}

function freeIntervals(
  safe: Box,
  top: number,
  height: number,
  needed: number,
  clearance: number,
  obstacles: readonly Obstacle[],
) {
  const right = safe.x + safe.width;
  const intervals: { start: number; end: number }[] = [];
  let left = safe.x;
  for (const piece of [
    ...bandsIn(top, height, clearance, obstacles),
    { x: right + clearance, width: 0 },
  ]) {
    const end = Math.min(right, piece.x - clearance);
    if (end - left + 1e-8 >= needed) intervals.push({ start: left, end });
    if (end === right) break;
    left = Math.max(left, piece.x + piece.width + clearance);
  }
  return intervals;
}

export function placeControls(
  name: LayoutName,
  safe: Box,
  opening: Box,
  pieces: readonly Obstacle[],
  original: BuiltScene,
  warn: (message: string) => void = console.warn,
  size: Size = safe,
  amounts?: { bet: string; win: string },
  frame: readonly Obstacle[] = [],
) {
  const { portrait, fit, clearance } = viewFit(name, safe, size);
  const gap = (portrait ? 6 : 2) / fit;
  const base = original.layouts.landscape.placements;
  const width = (id: string) =>
    original.variants.find((v) => v.id === id)!.crop.output.width;
  const spin = (portrait ? 72 : 44) / fit;
  const arrowTarget = portrait ? 48 : 44;
  const arrow = arrowTarget / fit;
  const box = (index: 0 | 1 | 2) => readoutWidths[name][index] / fit;
  const row = [
    ["balance-readout", box(0), 0.5 / fit],
    ["bet-minus", arrow, arrow / width("arrow-1")],
    ["bet-readout", box(1), 0.5 / fit],
    ["bet-plus", arrow, arrow / width("arrow-1")],
    ["win-readout", box(2), 0.5 / fit],
  ] as const;
  const entries = portrait
    ? row
    : [...row, ["spin-button", spin, spin / width("spin-1")] as const];
  const minimumWidth = entries.reduce(
    (sum, [, width]) => sum + width,
    gap * (entries.length - 1),
  );
  const rowHeight = (portrait ? readoutHeight.portrait : 44) / fit;
  const yBottom = safe.y + safe.height;
  const first = opening.y + opening.height;
  const last = yBottom - rowHeight - (portrait ? clearance + spin : 0);
  const result: Record<string, Placement> = {
    hud: { ...base["hud"]!, position: { x: 0, y: 0 } },
  };
  const put = (id: string, x: number, y: number, scale: number) => {
    result[id] = {
      ...base[id]!,
      position: { x: x - safe.x, y: y - safe.y },
      scaleX: scale,
      scaleY: scale,
    };
  };
  const fail = (id: string, missing: number) => {
    throw new Error(
      `${name}/controls/${id}: needs ${(missing * fit).toFixed(2)} more CSS px (limit 0px outside the safe area or over the opening).`,
    );
  };
  if (minimumWidth > safe.width) fail("readouts", minimumWidth - safe.width);
  if (last < first) fail("spin-button", first - last);

  const blocked = expandObstacles(pieces);
  const center = safe.x + safe.width / 2;
  const bands = (y: number, height: number, obstacles = blocked) =>
    bandsIn(y, height, clearance, obstacles);
  function freeBand(
    top: number,
    height: number,
    needed: number,
    obstacles = blocked,
  ) {
    let best: { center: number; width: number } | undefined;
    for (const { start, end } of freeIntervals(
      safe,
      top,
      height,
      needed,
      clearance,
      obstacles,
    )) {
      if (end - start > (best?.width ?? 0)) {
        best = { center: (start + end) / 2, width: end - start };
      }
    }
    return best;
  }
  const preferred = portrait ? Math.min(first + clearance, last) : last;
  // At 17 CSS px, allow 10px for each digit and the euro sign, 5px for punctuation, and 4px of room.
  const needed = (amount: string) =>
    4 +
    [...amount].reduce(
      (sum, glyph) => sum + (glyph === "." || glyph === "," ? 5 : 10),
      0,
    );
  const missing = (amount: string | undefined, index: 1 | 2) =>
    amount === undefined
      ? 0
      : Math.max(0, needed(amount) - readoutWidths[name][index]);
  const betNeeds = missing(amounts?.bet, 1);
  const winNeeds = missing(amounts?.win, 2);
  const fullWidth = minimumWidth + (betNeeds + winNeeds) / fit;
  const findRow = (
    obstacles: Obstacle[],
    underFrame = false,
    width = minimumWidth,
  ) => {
    const candidates = underFrame
      ? Array.from(
          { length: Math.floor((last - preferred) * fit) + 1 },
          (_, step) => preferred + step / fit,
        ).concat(last)
      : portrait
        ? [
            preferred,
            first,
            ...obstacles.map((piece) => piece.y + piece.height + clearance),
          ].filter((top) => top >= first && top <= last)
        : [preferred];
    for (const y of candidates) {
      const band = freeBand(y, rowHeight, width, obstacles);
      if (band) return { y, ...band };
    }
  };
  const belowFrame = (width: number) =>
    portrait && frame.length
      ? findRow([...blocked, ...frame], true, width)
      : undefined;
  // A lower place with room for the whole amounts comes before a higher one that shrinks them.
  const rowSpot =
    belowFrame(fullWidth) ?? belowFrame(minimumWidth) ?? findRow(blocked);
  const rowTop = rowSpot?.y ?? preferred;
  const rowCenter = rowSpot?.center ?? center;
  const widths: [number, number, number] = [...readoutWidths[name]];
  if (amounts) {
    const spare = Math.max(
      0,
      Math.floor(((rowSpot?.width ?? 0) - minimumWidth) * fit + 1e-8),
    );
    const betExtra = Math.min(
      betNeeds,
      Math.max(Math.ceil(spare / 2), spare - winNeeds),
    );
    const winExtra = Math.min(winNeeds, spare - betExtra);
    widths[1] += betExtra;
    widths[2] += winExtra;
    const small = [
      ...(betExtra < betNeeds ? [`bet ${amounts.bet}`] : []),
      ...(winExtra < winNeeds ? [`win ${amounts.win}`] : []),
    ];
    if (small.length)
      warn(
        `${name}/controls: too little room for ${small.join(" and ")} at full size.`,
      );
  }
  const rowWidth =
    minimumWidth +
    (widths[1] + widths[2] - readoutWidths[name][1] - readoutWidths[name][2]) /
      fit;
  const warnCoverage = (
    top: number,
    height: number,
    middle: number,
    span: number,
  ) => {
    for (const id of new Set(
      bands(top, height)
        .filter(
          (piece) =>
            middle - span / 2 < piece.x + piece.width + clearance &&
            middle + span / 2 > piece.x - clearance,
        )
        .map(({ id }) => id),
    ))
      warn(`${name}/controls: too little room beside piece "${id}".`);
  };
  if (!rowSpot) warnCoverage(rowTop, rowHeight, rowCenter, rowWidth);
  const boxes: Obstacle[] = [];
  let x = rowCenter - rowWidth / 2;
  for (const [id, minimum, scale] of entries) {
    const width =
      id === "bet-readout"
        ? widths[1] / fit
        : id === "win-readout"
          ? widths[2] / fit
          : minimum;
    const cx = x + width / 2;
    const cy = rowTop + rowHeight / 2;
    const boxHeight = id.endsWith("-readout")
      ? readoutHeight[name] / fit
      : width;
    boxes.push({
      id,
      x: cx - width / 2,
      y: cy - boxHeight / 2,
      width,
      height: boxHeight,
    });
    put(id, cx, cy, scale);
    x += width + gap;
  }
  if (portrait) {
    if (spin > safe.width) fail("spin-button", spin - safe.width);
    const top = yBottom - spin;
    const uprightCenter = freeBand(top, spin, spin)?.center;
    if (uprightCenter === undefined) warnCoverage(top, spin, center, spin);
    const cx = uprightCenter ?? center;
    const cy = yBottom - spin / 2;
    boxes.push({
      id: "spin-button",
      x: cx - spin / 2,
      y: cy - spin / 2,
      width: spin,
      height: spin,
    });
    put("spin-button", cx, cy, spin / width("spin-1"));
  }
  // The face sits inside the word row and the hit box stays 44px wide at 360px.
  if (portrait) {
    for (const id of ["bet-minus-face", "bet-plus-face"]) {
      result[id] = {
        ...base[id]!,
        scaleX: 36 / arrowTarget,
        scaleY: 36 / arrowTarget,
      };
    }
  }
  return { placements: result, widths, boxes };
}

export function placeSpecialWin(
  name: LayoutName,
  safe: Box,
  opening: Box,
  obstacles: readonly Obstacle[],
  plate: { width: number; height: number; visible: Box },
  warn: (message: string) => void = console.warn,
  size: Size = safe,
  controls: readonly Box[] = [],
  logo: readonly Box[] = [],
): {
  placement: Placement;
  side: "above" | "below" | "over";
  scale: number;
  cssHeight: number;
} {
  const { fit, clearance } = viewFit(name, safe, size);
  const blocked = expandObstacles(obstacles);
  const hasSlanted = blocked.some((o) => o.across !== undefined);
  const maxScale = Math.min(
    (0.84 * opening.width) / plate.width,
    (0.5 * opening.height) / plate.height,
  );
  const vis = plate.visible;
  const reelsCenter = opening.x + opening.width / 2;

  const tryFit = (yMin: number, yMax: number, scale: number) => {
    if (scale <= 0) return undefined;
    const visW = vis.width * scale;
    const visH = vis.height * scale;
    if (yMax - yMin < visH - 1e-8) return undefined;
    const leftOffset = (vis.x - plate.width / 2) * scale;
    const topOffset = (vis.y - plate.height / 2) * scale;
    const maxTop = yMax - visH;
    const candidates = new Set<number>([yMin, maxTop]);
    if (hasSlanted) {
      for (let y = yMin; y < maxTop; y += 1 / fit) candidates.add(y);
    }
    for (const o of blocked) {
      const below = o.y + o.height + clearance;
      if (below >= yMin && below <= maxTop) candidates.add(below);
      const above = o.y - clearance - visH;
      if (above >= yMin && above <= maxTop) candidates.add(above);
    }
    const centeredLeft = reelsCenter + leftOffset;
    const valid: { visTop: number; visLeft: number; dist: number }[] = [];
    for (const visTop of candidates) {
      const intervals = freeIntervals(
        safe,
        visTop,
        visH,
        visW,
        clearance,
        blocked,
      );
      if (!intervals.length) continue;
      let bestLeft = 0;
      let bestDist = Infinity;
      for (const { start, end } of intervals) {
        if (centeredLeft >= start - 1e-8 && centeredLeft + visW <= end + 1e-8) {
          bestLeft = centeredLeft;
          bestDist = 0;
          break;
        }
        const clamped = Math.min(Math.max(centeredLeft, start), end - visW);
        const dist = Math.abs(clamped - centeredLeft);
        if (dist < bestDist) {
          bestDist = dist;
          bestLeft = clamped;
        }
      }
      valid.push({ visTop, visLeft: bestLeft, dist: bestDist });
    }
    if (!valid.length) return undefined;
    const minDist = Math.min(...valid.map((v) => v.dist));
    const best = valid
      .filter((v) => v.dist <= minDist + 1e-6)
      .sort((a, b) => a.visTop - b.visTop);
    const midTop = (best[0]!.visTop + best.at(-1)!.visTop) / 2;
    const chosen = best.reduce((a, b) =>
      Math.abs(b.visTop - midTop) < Math.abs(a.visTop - midTop) ? b : a,
    );
    return {
      scale,
      cx: chosen.visLeft - leftOffset,
      cy: chosen.visTop - topOffset,
    };
  };

  const bestIn = (yMin: number, yMax: number) => {
    const full = tryFit(yMin, yMax, maxScale);
    if (full) return full;
    if (yMax - yMin <= 0) return undefined;
    let lo = 0;
    let hi = maxScale;
    let best: { scale: number; cx: number; cy: number } | undefined;
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      const attempt = tryFit(yMin, yMax, mid);
      if (attempt) {
        best = attempt;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return best;
  };

  const logoAbove = logo
    .filter((o) => o.y + o.height <= opening.y + 1e-6)
    .reduce((max, o) => Math.max(max, o.y + o.height + clearance), safe.y);
  const above = bestIn(logoAbove, opening.y - clearance);
  const belowMax = controls.length
    ? Math.min(...controls.map((c) => c.y)) - clearance
    : safe.y + safe.height;
  const below = bestIn(opening.y + opening.height + clearance, belowMax);

  if (!above && !below) {
    warn(`${name}/special-win: covers symbols because no place is free.`);
    const cssHeight = vis.height * maxScale * fit;
    return {
      side: "over",
      scale: maxScale,
      cssHeight,
      placement: {
        position: {
          x: reelsCenter - safe.x,
          y: opening.y + opening.height / 2 - safe.y,
        },
        scaleX: maxScale,
        scaleY: maxScale,
        visible: false,
        opacity: 1,
        rotation: 0,
      },
    };
  }

  const side: "above" | "below" =
    above && (!below || above.scale + 1e-6 >= below.scale) ? "above" : "below";
  const winner = (side === "above" ? above : below)!;
  const cssHeight = vis.height * winner.scale * fit;
  if (cssHeight < 28 - 1e-6) {
    warn(
      `${name}/special-win: only ${cssHeight.toFixed(1)} CSS px tall (minimum 28 CSS px).`,
    );
  }
  return {
    side,
    scale: winner.scale,
    cssHeight,
    placement: {
      position: { x: winner.cx - safe.x, y: winner.cy - safe.y },
      scaleX: winner.scale,
      scaleY: winner.scale,
      visible: false,
      opacity: 1,
      rotation: 0,
    },
  };
}
