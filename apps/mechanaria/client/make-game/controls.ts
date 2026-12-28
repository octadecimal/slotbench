import type { BuiltScene, Placement } from "@slotbench/scene";
import type { Box, PicturesLayout } from "./pictures.ts";
import type { LayoutName } from "./reel-pictures.ts";

export function placeControls(
  name: LayoutName,
  safe: Box,
  opening: Box,
  pieces: PicturesLayout["pieces"],
  original: BuiltScene,
) {
  const portrait = name === "portrait";
  const view = portrait
    ? { width: 390, height: 664 }
    : { width: 640, height: 360 };
  const fit = Math.min(view.width / safe.width, view.height / safe.height);
  const gap = 6 / fit;
  const base = original.layouts.landscape.placements;
  const dimensions = (id: string) =>
    original.variants.find((v) => v.id === id)!.crop.output;
  const spin = dimensions("spin-1").width;
  const arrow = dimensions("arrow-1").width;
  const plate = dimensions("plate-1");
  const spinScale = (portrait ? 72 : 56) / (fit * spin);
  const arrowScale = 44 / (fit * arrow);
  // The label module writes its smaller word at 24 scene pixels.
  const labelScale = 12 / (fit * 24);
  const plateWidth = plate.width * labelScale * (portrait ? 0.7 : 1);
  const row = [
    ["balance-readout", plateWidth, labelScale],
    ["bet-minus", arrow * arrowScale, arrowScale],
    ["bet-readout", plateWidth, labelScale],
    ["bet-plus", arrow * arrowScale, arrowScale],
    ["win-readout", plateWidth, labelScale],
  ] as const;
  const readoutHeight = (plate.height / 2 + 12 + 46 + 12) * labelScale;
  const spinSize = spin * spinScale;
  const entries = portrait
    ? row
    : [...row, ["spin-button", spinSize, spinScale] as const];
  const rowWidth = entries.reduce(
    (sum, [, width]) => sum + width,
    gap * (entries.length - 1),
  );
  const rowHeight = Math.max(readoutHeight, 44 / fit, portrait ? 0 : spinSize);
  const yBottom = safe.y + safe.height;
  const rowTop = portrait
    ? opening.y + opening.height + gap
    : yBottom - rowHeight;
  const result: Record<string, Placement> = {
    hud: { ...base["hud"]!, position: { x: 0, y: 0 } },
  };

  const put = (id: string, x: number, y: number, scale: number) => {
    result[id] = {
      ...base[id]!,
      position: { x: x - safe.x, y: y - safe.y },
      scaleX: portrait && id.endsWith("readout") ? scale * 0.7 : scale,
      scaleY: scale,
    };
  };
  const fail = (id: string, missing: number) => {
    throw new Error(
      `${name}/controls/${id}: needs ${(missing * fit).toFixed(2)} more CSS px (limit 0px outside the safe area or over the opening).`,
    );
  };
  if (rowWidth > safe.width) fail("readouts", rowWidth - safe.width);
  if (rowTop < safe.y)
    fail(
      !portrait && rowHeight === spinSize ? "spin-button" : "readouts",
      safe.y - rowTop,
    );
  if (!portrait && rowTop < opening.y + opening.height && yBottom > opening.y)
    fail(
      rowHeight === spinSize ? "spin-button" : "readouts",
      opening.y + opening.height - rowTop,
    );
  const rowBottom = rowTop + rowHeight;
  if (portrait && rowBottom + gap > yBottom - spinSize)
    fail("spin-button", rowBottom + gap - (yBottom - spinSize));
  function freeCenter(top: number, bottom: number, needed: number) {
    const start = safe.x;
    const end = safe.x + safe.width;
    const intrusions = pieces
      .flatMap((piece) => [piece, ...(piece.shadow ? [piece.shadow] : [])])
      .filter(
        (piece) =>
          piece.y < bottom &&
          piece.y + piece.height > top &&
          piece.x < end &&
          piece.x + piece.width > start,
      )
      .sort((a, b) => a.x - b.x);
    let left = start;
    let bestLeft = start;
    let bestWidth = 0;
    for (const piece of [...intrusions, { x: end, width: 0 }]) {
      if (piece.x - left > bestWidth) {
        bestLeft = left;
        bestWidth = piece.x - left;
      }
      left = Math.max(left, piece.x + piece.width);
    }
    return bestWidth >= needed
      ? bestLeft + bestWidth / 2
      : start + safe.width / 2;
  }
  let x =
    (portrait
      ? safe.x + safe.width / 2
      : freeCenter(rowTop, rowBottom, rowWidth)) -
    rowWidth / 2;
  for (const [id, width, scale] of entries) {
    const y =
      rowTop +
      rowHeight / 2 +
      (id.endsWith("readout")
        ? ((46 + 12 - 12 - plate.height / 2) * scale) / 2
        : 0);
    put(id, x + width / 2, y, scale);
    x += width + gap;
  }
  if (portrait) {
    if (spinSize > safe.width) fail("spin-button", spinSize - safe.width);
    put(
      "spin-button",
      freeCenter(yBottom - spinSize, yBottom, spinSize),
      yBottom - spinSize / 2,
      spinScale,
    );
  }
  return result;
}
