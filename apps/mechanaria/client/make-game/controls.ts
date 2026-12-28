import type { BuiltScene, Placement } from "@slotbench/scene";
import type { Box, Size } from "./pictures.ts";
import type { LayoutName } from "./reel-pictures.ts";

export const readouts = ["balance", "bet", "win"] as const;
export const readoutHeight = { landscape: 40, portrait: 38 } as const;
export const readoutWidths = {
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
  const rowWidth = entries.reduce(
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
  if (rowWidth > safe.width) fail("readouts", rowWidth - safe.width);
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
  const bands = (y: number, height: number) => {
    const top = y - clearance;
    const bottom = y + height + clearance;
    return blocked
      .flatMap((piece) => {
        if (piece.y >= bottom || piece.y + piece.height <= top) return [];
        const span = piece.across ? piece.across(top, bottom) : piece;
        return span ? [{ ...span, id: piece.id }] : [];
      })
      .sort((a, b) => a.x - b.x);
  };
  function freeCenter(top: number, height: number, needed: number) {
    let left = safe.x;
    let best: number | undefined;
    let bestWidth = 0;
    for (const piece of bands(top, height)) {
      if (piece.x - clearance >= right) break;
      const end = piece.x - clearance;
      if (end - left >= needed && end - left > bestWidth) {
        bestWidth = end - left;
        best = (left + end) / 2;
      }
      left = Math.max(left, piece.x + piece.width + clearance);
    }
    return right - left >= needed && right - left > bestWidth
      ? (left + right) / 2
      : best;
  }
  const preferred = portrait ? Math.min(first + clearance, last) : last;
  const candidates = portrait
    ? [
        preferred,
        first,
        ...blocked.map((piece) => piece.y + piece.height + clearance),
      ].filter((top) => top >= first && top <= last)
    : [preferred];
  const rowSpot = candidates
    .map((y) => ({ y, center: freeCenter(y, rowHeight, rowWidth) }))
    .find(({ center }) => center !== undefined);
  const rowTop = rowSpot?.y ?? preferred;
  const rowCenter = rowSpot?.center ?? center;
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
  for (const [id, width, scale] of entries) {
    put(id, x + width / 2, rowTop + rowHeight / 2, scale);
    x += width + gap;
  }
  if (portrait) {
    if (spin > safe.width) fail("spin-button", spin - safe.width);
    const top = yBottom - spin;
    const uprightCenter = freeCenter(top, spin, spin);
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
  for (const id of readouts) {
    for (const [part, y] of [
      ["plate", 0],
      ["label", -18],
      ["value", 18],
    ] as const) {
      result[id + "-" + part] = {
        ...base[id + "-label"]!,
        position: { x: 0, y },
      };
    }
  }
  return result;
}
