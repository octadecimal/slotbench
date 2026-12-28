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
interface Obstacle extends Box {
  id: string;
  shadow?: Box | undefined;
  across?: (top: number, bottom: number) => Band | undefined;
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
  const portrait = name === "portrait";
  const view = portrait
    ? { width: 390, height: 664 }
    : { width: 640, height: 360 };
  const fit = Math.min(
    Math.max(view.width / size.width, view.height / size.height),
    view.width / safe.width,
    view.height / safe.height,
  );
  const clearance = 6 / fit;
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

  const blocked: Obstacle[] = pieces
    .flatMap(({ id, shadow, ...piece }) =>
      shadow
        ? [
            { ...piece, id },
            { ...shadow, id },
          ]
        : [{ ...piece, id }],
    )
    .filter(({ width, height }) => width > 0 && height > 0);
  const center = safe.x + safe.width / 2;
  const right = safe.x + safe.width;
  const bands = (y: number, height: number, obstacles = blocked) => {
    const top = y - clearance;
    const bottom = y + height + clearance;
    return obstacles
      .flatMap((piece) => {
        if (piece.y >= bottom || piece.y + piece.height <= top) return [];
        const span = piece.across ? piece.across(top, bottom) : piece;
        return span ? [{ ...span, id: piece.id }] : [];
      })
      .sort((a, b) => a.x - b.x);
  };
  function freeBand(
    top: number,
    height: number,
    needed: number,
    obstacles = blocked,
  ) {
    let left = safe.x;
    let best: { center: number; width: number } | undefined;
    for (const piece of [
      ...bands(top, height, obstacles),
      { x: right + clearance, width: 0 },
    ]) {
      const end = Math.min(right, piece.x - clearance);
      if (end - left + 1e-8 >= needed && end - left > (best?.width ?? 0)) {
        best = { center: (left + end) / 2, width: end - left };
      }
      if (end === right) break;
      left = Math.max(left, piece.x + piece.width + clearance);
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
  let x = rowCenter - rowWidth / 2;
  for (const [id, minimum, scale] of entries) {
    const width =
      id === "bet-readout"
        ? widths[1] / fit
        : id === "win-readout"
          ? widths[2] / fit
          : minimum;
    put(id, x + width / 2, rowTop + rowHeight / 2, scale);
    x += width + gap;
  }
  if (portrait) {
    if (spin > safe.width) fail("spin-button", spin - safe.width);
    const top = yBottom - spin;
    const uprightCenter = freeBand(top, spin, spin)?.center;
    if (uprightCenter === undefined) warnCoverage(top, spin, center, spin);
    put(
      "spin-button",
      uprightCenter ?? center,
      yBottom - spin / 2,
      spin / width("spin-1"),
    );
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
  return { placements: result, widths };
}
