import sharp from "sharp";
import {
  clipCoverage,
  drawScene,
  type BuiltScene,
  type Point,
  type Region,
} from "@slotbench/scene";
import type { Box, PicturesLayout, Size } from "./pictures.ts";

export const png = { compressionLevel: 9, adaptiveFiltering: false } as const;
export type Raster = Size & { data: Buffer };

export async function raster(path: string): Promise<Raster> {
  const {
    data,
    info: { width, height },
  } = await sharp(path)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width, height };
}

export function alpha(image: Raster, box: Box, x: number, y: number) {
  const u = Math.floor(((x - box.x) * image.width) / box.width);
  const v = Math.floor(((y - box.y) * image.height) / box.height);
  if (u < 0 || u >= image.width || v < 0 || v >= image.height) return 0;
  return image.data[4 * (v * image.width + u) + 3]!;
}

export const layouts = ["landscape", "portrait"] as const;
export type LayoutName = (typeof layouts)[number];

export function safeArea(layout: PicturesLayout): Region {
  const area = layout.safeArea ?? { ...layout.size, x: 0, y: 0 };
  const x = Math.ceil(area.x);
  const y = Math.ceil(area.y);
  return {
    x,
    y,
    width: Math.floor(area.x + area.width) - x,
    height: Math.floor(area.y + area.height) - y,
  };
}

export const roundCells = (box: Box): Region => ({
  x: Math.round(box.x),
  y: Math.round(box.y),
  width: Math.round(box.width),
  height: Math.round(box.height),
});
const center = (box: Box): Point => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2,
});

export function reelTransform(
  grid: Region,
  layout: PicturesLayout,
  scale: number,
) {
  const from = center(grid);
  const to = center(layout.reels.cells);
  return { x: to.x - scale * from.x, y: to.y - scale * from.y, scale };
}
export type ReelTransform = ReturnType<typeof reelTransform>;

function field(size: Size, test: (x: number, y: number) => boolean) {
  const data = new Uint8Array(size.width * size.height);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++)
      data[y * size.width + x] = Number(test(x + 0.5, y + 0.5));
  }
  return data;
}

function components(size: Size, data: Uint8Array) {
  const remaining = data.slice();
  const boxes: (Box & { pixels: number })[] = [];
  const { width, height } = size;
  for (let i = 0; i < remaining.length; i++) {
    if (!remaining[i]) continue;
    const pending = [i];
    remaining[i] = 0;
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    for (let j = 0; j < pending.length; j++) {
      const p = pending[j]!;
      const x = p % width;
      const y = Math.floor(p / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      for (const n of [
        x > 0 ? p - 1 : -1,
        x + 1 < width ? p + 1 : -1,
        p - width,
        p + width,
      ]) {
        if (!remaining[n]) continue;
        remaining[n] = 0;
        pending.push(n);
      }
    }
    boxes.push({
      x: left,
      y: top,
      width: right - left + 1,
      height: bottom - top + 1,
      pixels: pending.length,
    });
  }
  return boxes;
}

const within = (box: Box, x: number, y: number) =>
  x >= box.x && y >= box.y && x < box.x + box.width && y < box.y + box.height;

const isOpen = (alpha: number) => alpha < 128;

/**
 * The board tells a hole from the clear pixels outside the rim. A board may end up to 2px
 * inside the hole, so a pixel within 3px of the hole counts as well.
 */
export function changedFrameHole(
  normal: Raster,
  alternate: Raster,
  frame: Box,
  board: Box,
) {
  const { width, height } = normal;
  const open = ({ data }: Raster, x: number, y: number) =>
    isOpen(data[4 * (y * width + x) + 3]!);
  const onBoard = (x: number, y: number) =>
    within(
      board,
      frame.x + ((x + 0.5) * frame.width) / width,
      frame.y + ((y + 0.5) * frame.height) / height,
    );
  const inHole = (x: number, y: number) =>
    x >= 0 &&
    y >= 0 &&
    x < width &&
    y < height &&
    onBoard(x, y) &&
    open(normal, x, y);
  const reach = Math.ceil((3 * width) / frame.width);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (
        open(normal, x, y) !== open(alternate, x, y) &&
        (onBoard(x, y) || near(inHole, x, y, reach))
      )
        return { x, y };
    }
  }
}

function near(
  test: (x: number, y: number) => boolean,
  x: number,
  y: number,
  radius: number,
) {
  for (let dy = -radius; dy <= radius; dy++) {
    for (let dx = -radius; dx <= radius; dx++) {
      if (test(x + dx, y + dy)) return true;
    }
  }
  return false;
}

type Read = (path: string) => Promise<Raster>;

export async function measureLayout(
  name: LayoutName,
  layout: PicturesLayout,
  grid: Region,
  transform: ReelTransform,
  read: Read,
  warn: (message: string) => void,
) {
  const { size, reels } = layout;
  const area = safeArea(layout);
  const image = await read(reels.opening);
  const frame = await read(reels.frame.picture);
  const frameAlpha = (x: number, y: number) => alpha(frame, reels.frame, x, y);
  const opening = (x: number, y: number) =>
    alpha(image, { ...size, x: 0, y: 0 }, x, y) >= 128;
  const strips = components(size, field(size, opening)).sort(
    (a, b) => a.x - b.x,
  );
  const fail = (place: string, message: string): never => {
    throw new Error(name + "/" + place + ": " + message);
  };
  if (strips.length === 0) fail("reels/opening", "found 0 strips, expected 5.");
  const left = strips[0]?.x ?? 0;
  const right = Math.max(...strips.map((strip) => strip.x + strip.width));
  const top = Math.min(...strips.map((strip) => strip.y));
  const bottom = Math.max(...strips.map((strip) => strip.y + strip.height));
  const bounds = { x: left, y: top, width: right - left, height: bottom - top };
  const spill = Math.max(
    area.x - left,
    right - area.x - area.width,
    area.y - top,
    bottom - area.y - area.height,
  );
  if (spill > 0)
    fail(
      "reels/opening",
      `opening exceeds the safe area by ${spill}px (limit 0px) at ${left},${top}.`,
    );
  // Only holes within the board count. Outside the frame, transparent pixels show the background.
  const boardInterior = (x: number, y: number) =>
    within(reels.board, x, y) &&
    within(reels.frame, x, y) &&
    isOpen(frameAlpha(x, y));
  const difference = field(size, (x, y) => {
    const inList = opening(x, y);
    const inFrame = boardInterior(x, y);
    if (inList === inFrame) return false;
    return inList ? !near(boardInterior, x, y, 2) : !near(opening, x, y, 2);
  });
  const largest = components(size, difference).sort(
    (a, b) => b.pixels - a.pixels,
  )[0];
  if (largest)
    fail(
      "reels/frame",
      `hole differs from the opening beyond 2px at ${largest.x},${largest.y} (${largest.width} × ${largest.height}, ${largest.pixels} pixels).`,
    );
  if (strips.length !== 5)
    fail("reels/opening", `found ${strips.length} strips, expected 5.`);
  for (const [index, strip] of strips.entries()) {
    const expected =
      transform.x +
      (grid.x + ((index + 0.5) * grid.width) / 5) * transform.scale;
    const difference = Math.abs(center(strip).x - expected);
    if (difference > 2)
      fail(
        "reels/cells",
        `column ${index + 1} at ${expected}px is ${difference}px from its strip center (limit 2px).`,
      );
  }
  const front = [
    { part: layout.logo, place: "logo" },
    { part: layout.winPose, place: "winPose" },
    { part: layout.winPose?.shadow, place: "winPose/shadow" },
  ];
  for (const piece of layout.pieces) {
    if (piece.stands === "in front") {
      front.push({ part: piece, place: "pieces/" + piece.id });
      if (piece.secondPicture)
        front.push({
          part: { ...piece, picture: piece.secondPicture },
          place: `pieces/${piece.id}/secondPicture (${piece.secondPicture})`,
        });
      front.push({
        part: piece.shadow,
        place: "pieces/" + piece.id + "/shadow",
      });
    } else {
      const art = await read(piece.picture);
      if (
        !field(
          size,
          (x, y) => alpha(art, piece, x, y) >= 128 && frameAlpha(x, y) < 255,
        ).includes(1)
      )
        warn(`${name}/pieces/${piece.id}: the frame fully covers the piece.`);
    }
  }
  for (const { part, place } of front) {
    if (!part) continue;
    const art = await read(part.picture);
    const seen = field(
      size,
      (x, y) => alpha(art, part, x, y) >= 128 && opening(x, y),
    );
    const first = seen.indexOf(1);
    if (first >= 0)
      fail(
        place,
        `covers the opening at ${first % size.width},${Math.floor(first / size.width)} (${seen.reduce((a, b) => a + b)} pixels, limit 0).`,
      );
  }
  // An enclosed cutout elsewhere in the frame can intentionally show the background.
  for (const hole of components(
    size,
    field(size, (x, y) => frameAlpha(x, y) < 128),
  )) {
    if (
      hole.x === 0 ||
      hole.y === 0 ||
      hole.x + hole.width === size.width ||
      hole.y + hole.height === size.height ||
      (hole.x < right &&
        hole.x + hole.width > left &&
        hole.y < bottom &&
        hole.y + hole.height > top)
    )
      continue;
    warn(
      `${name}/reels/frame: background shows through a hole at ${hole.x},${hole.y} (${hole.width} × ${hole.height}).`,
    );
  }
  return { opening, frameAlpha, strips, bounds, area };
}

type Measured = Record<LayoutName, Awaited<ReturnType<typeof measureLayout>>>;

export function makeMask(
  size: Size,
  measured: Measured,
  transforms: Record<LayoutName, ReelTransform>,
) {
  const { landscape, portrait } = measured;
  const { landscape: land, portrait: port } = transforms;
  const transform = {
    ...port,
    x: port.x - land.x * port.scale,
    y: port.y - land.y * port.scale,
  };
  const { bounds: l } = landscape;
  const { bounds: p } = portrait;
  for (const [place, difference, limit] of [
    ["left", Math.abs(p.x - (transform.x + l.x * transform.scale)), 2],
    [
      "right",
      Math.abs(
        p.x + p.width - (transform.x + (l.x + l.width) * transform.scale),
      ),
      2,
    ],
    [
      "top",
      Math.abs(p.y - (transform.y + l.y * transform.scale)),
      p.height / 60,
    ],
    [
      "bottom",
      Math.abs(
        p.y + p.height - (transform.y + (l.y + l.height) * transform.scale),
      ),
      p.height / 60,
    ],
  ] as const) {
    if (difference > limit)
      throw new Error(
        `portrait/reels/opening: ${place} differs by ${difference}px (limit ${limit}px).`,
      );
  }
  const union = (x: number, y: number) =>
    layouts.some((name) => {
      const t = transforms[name];
      return measured[name].opening(t.x + x * t.scale, t.y + y * t.scale);
    });
  const projected = layouts.map((name) => {
    const t = transforms[name];
    const b = measured[name].bounds;
    return {
      left: (b.x - t.x) / t.scale,
      right: (b.x + b.width - t.x) / t.scale,
      top: (b.y - t.y) / t.scale,
      bottom: (b.y + b.height - t.y) / t.scale,
    };
  });
  const left = Math.min(...projected.map((b) => b.left)) - 4;
  const right = Math.max(...projected.map((b) => b.right)) + 4;
  const top = Math.min(...projected.map((b) => b.top)) - 4;
  const bottom = Math.max(...projected.map((b) => b.bottom)) + 4;
  const mask = field(
    size,
    (x, y) =>
      x >= left &&
      x <= right &&
      y >= top &&
      y <= bottom &&
      near(union, x, y, 3),
  );
  const covered = (x: number, y: number) => {
    const u = Math.floor(x);
    const v = Math.floor(y);
    return (
      u >= 0 &&
      v >= 0 &&
      u < size.width &&
      v < size.height &&
      mask[v * size.width + u] === 1
    );
  };
  for (const name of layouts) {
    const layer = measured[name];
    const t = transforms[name];
    for (
      let v = Math.floor(t.y + top * t.scale);
      v < t.y + bottom * t.scale;
      v++
    ) {
      for (
        let u = Math.floor(t.x + left * t.scale);
        u < t.x + right * t.scale;
        u++
      ) {
        const px = u + 0.5;
        const py = v + 0.5;
        if (
          covered((px - t.x) / t.scale, (py - t.y) / t.scale) &&
          !layer.opening(px, py) &&
          layer.frameAlpha(px, py) < 255 &&
          !near(layer.opening, px, py, 2)
        ) {
          throw new Error(
            `${name}/reels/mask: uncovered mask at ${u},${v} (at least 1 pixel, limit 0 outside the 2px edge).`,
          );
        }
      }
    }
  }
  return sharp(Buffer.from(mask.map((value) => value * 255)), {
    raw: { ...size, channels: 1 },
  })
    .png(png)
    .toBuffer();
}

export async function checkRest(
  scene: BuiltScene,
  measured: Measured,
  mask: Buffer,
  readSymbol: (id: string) => Promise<Raster>,
) {
  const rgba = await sharp(mask).ensureAlpha().raw().toBuffer();
  const images = new Map([[scene.grid.maskId!, rgba]]);
  for (const layout of layouts) {
    const layer = measured[layout];
    for (const symbol of scene.symbols ?? []) {
      const otherVariants = new Set(
        scene.symbols
          ?.filter(({ id }) => id !== symbol.id)
          .flatMap(({ variantId, shadow }) => [variantId, shadow?.variantId]),
      );
      const { sprites } = drawScene(
        {
          ...scene,
          grid: {
            ...scene.grid,
            symbols: scene.grid.symbols.map(() => symbol.id),
          },
          symbols: [symbol],
          variants: scene.variants.filter(({ id }) => !otherVariants.has(id)),
        },
        0,
        { layout },
      );
      const art = await readSymbol(symbol.id);
      sprites.sort(
        (a, b) => Number(Boolean(a.extra)) - Number(Boolean(b.extra)),
      );
      for (const sprite of sprites) {
        if (!sprite.stored || sprite.kind !== "reels" || !sprite.clip) continue;
        const id = scene.symbols?.find(
          (symbol) => symbol.variantId === sprite.imageId,
        )?.id;
        if (id !== symbol.id) continue;
        const { a, d, tx: x, ty: y } = sprite.transform;
        const box = {
          x,
          y,
          width: sprite.size.width * a,
          height: sprite.size.height * d,
        };
        const coverage = clipCoverage(sprite.clip, images);
        const extra = sprite.extra;
        let lost = 0;
        let first: Point | undefined;
        for (let v = Math.ceil(y - 0.5); v + 0.5 < y + box.height; v++) {
          for (let u = Math.ceil(x - 0.5); u + 0.5 < x + box.width; u++) {
            const point = { x: u + 0.5, y: v + 0.5 };
            const shown =
              layer.opening(point.x, point.y) &&
              layer.frameAlpha(point.x, point.y) < 128 &&
              coverage(point) > 0;
            const problem = extra
              ? shown && alpha(art, box, point.x, point.y) > 0
              : !shown;
            if (!problem) continue;
            first ??= { x: u, y: v };
            lost++;
          }
        }
        if (first)
          throw new Error(
            `${layout}/reels/symbols: ${id} ${extra ? "shows from a further row" : "is cut at rest"} at ${first.x},${first.y} (${lost} pixels, limit 0).`,
          );
      }
    }
  }
}
