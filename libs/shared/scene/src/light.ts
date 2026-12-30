import { z } from "zod";
import { type Matrix, type SceneNode, type Sprite } from "./drawing.js";
import type { Dimensions, Point, Region } from "./geometry.js";
import type {
  isLamp,
  isSun,
  Layout,
  Look,
  Placement,
  SceneNight,
} from "./scene.js";

type Lamp = Extract<Parameters<typeof isLamp>[0], { reach: number }>;
type Sun = Extract<Parameters<typeof isSun>[0], { sun: object }>;
type LitPiece = {
  sprite: Sprite;
  foot: Point;
  elementId: string;
  amount: number;
};
const spotSize = { width: 64, height: 64 };
const spotId = ":light:spot";
const black = "#000000";

function spot(
  elementId: string,
  x: number,
  y: number,
  width: number,
  height: number,
  opacity: number,
  tint: string,
  blend?: Sprite["blend"],
): Sprite {
  return {
    kind: "lightEffect",
    elementId,
    opacity,
    tint,
    imageId: spotId,
    size: spotSize,
    transform: {
      a: width / spotSize.width,
      b: 0,
      c: 0,
      d: height / spotSize.height,
      tx: x - width / 2,
      ty: y - height / 2,
    },
    ...(blend && { blend }),
  };
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const fade = (value: number) => {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
};

export function sceneLight(
  lamp: Lamp,
  node: SceneNode,
  layout: Layout,
  look: Look | undefined,
  parent: SceneNode,
  placement: Placement,
) {
  const strength =
    parent.opacity * (look?.light?.strength ?? placement.opacity);
  if (!node.visible || !strength) return undefined;
  const m = node.world;
  const scale = Math.hypot(m.a, m.b) / 2 + Math.hypot(m.c, m.d) / 2;
  const tint = look?.light?.tint ?? lamp.tint;
  const { top, depth } = layout.ground ?? {
    top: layout.size.height / 3,
    depth: 0.3,
  };
  const height = lamp.height * scale;
  const reach = lamp.reach * scale;
  const floorY = Math.max(top, m.ty + height);
  return {
    id: lamp.id,
    x: m.tx,
    y: m.ty,
    floorY,
    depth,
    top,
    height,
    reach,
    strength,
    tint,
  };
}

function softnessRadius(size: Dimensions, step: number) {
  // The 13 px soft edge of a 160 px caster scales with its outline.
  return Math.max(
    1,
    Math.round(
      Math.min(size.width, size.height) * (13 / 160) * ((step + 1) / 4),
    ),
  );
}

export function sceneSun(
  sun: Sun,
  node: SceneNode,
  layout: Layout,
  look: Look | undefined,
  parent: SceneNode,
  placement: Placement,
  angles: Sun["sun"] = sun.sun,
) {
  const { direction, rise } = angles;
  if (!Number.isFinite(direction) || direction < 0 || direction >= 360) {
    throw new RangeError("Sun direction must be at least 0 and less than 360");
  }
  if (!Number.isFinite(rise) || rise < 15 || rise > 80) {
    throw new RangeError("Sun rise must be between 15 and 80");
  }
  const strength = parent.opacity * (look?.sun?.strength ?? placement.opacity);
  if (!node.visible || !strength) return undefined;
  const { top, depth } = layout.ground ?? {
    top: layout.size.height / 3,
    depth: 0.3,
  };
  const radians = Math.PI / 180;
  return {
    top,
    depth,
    strength,
    directionX: Math.cos(direction * radians),
    directionZ: Math.sin(direction * radians),
    length: Math.min(2.6, 1 / Math.tan(rise * radians)),
  };
}

function rgbChannels(hex: string): [number, number, number] {
  return [
    Number.parseInt(hex.slice(1, 3), 16) / 255,
    Number.parseInt(hex.slice(3, 5), 16) / 255,
    Number.parseInt(hex.slice(5, 7), 16) / 255,
  ];
}

function toHex(channels: readonly [number, number, number]) {
  return (
    "#" +
    channels
      .map((c) =>
        Math.round(clamp(c) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}

function sunTint(share: number, weight = 1) {
  return toHex([
    (1 - share * (1 - 0.48)) ** weight,
    (1 - share * (1 - 0.61)) ** weight,
    (1 - share * (1 - 0.77)) ** weight,
  ]);
}

const NightLampSpecSchema = z.object({
  x: z.number(),
  y: z.number(),
  floorY: z.number(),
  depth: z.number(),
  top: z.number(),
  reach: z.number(),
  strength: z.number(),
  tint: z.string(),
  poolFade: z.number(),
});

const NightSheetSpecSchema = z.object({
  layer: z.enum(["front", "back", "shadowFloor"]),
  columns: z.number(),
  rows: z.number(),
  width: z.number(),
  height: z.number(),
  originX: z.number().optional(),
  originY: z.number().optional(),
  layoutWidth: z.number().optional(),
  layoutHeight: z.number().optional(),
  amount: z.number(),
  tint: z.string(),
  reels: z.number(),
  lamp: NightLampSpecSchema.optional(),
  reelsBox: z
    .object({
      transform: z.object({
        a: z.number(),
        b: z.number(),
        c: z.number(),
        d: z.number(),
        tx: z.number(),
        ty: z.number(),
      }),
      opening: z.object({
        x: z.number(),
        y: z.number(),
        width: z.number(),
        height: z.number(),
      }),
    })
    .optional(),
});

type NightLampSpec = z.infer<typeof NightLampSpecSchema>;
type NightSheetSpec = z.infer<typeof NightSheetSpecSchema>;

function nightLightAt(
  x: number,
  y: number,
  b: readonly [number, number, number],
  layoutHeight: number,
  lamp?: NightLampSpec,
) {
  if (!lamp) return { bg: b, piece: b };
  const [wr, wg, wb] = rgbChannels(lamp.tint);
  const w0 = 0.1 + 0.9 * wr;
  const w1 = 0.1 + 0.9 * wg;
  const w2 = 0.1 + 0.9 * wb;
  const dist = Math.hypot(x - lamp.x, y - lamp.y);
  const pieceShare = 1 - fade(dist / (1.3 * lamp.reach));
  const glowShare = 0.55 * (1 - fade(dist / (0.22 * lamp.reach)));
  let groundShare = 0;
  if (y > lamp.top && lamp.poolFade > 0) {
    const r =
      y >= lamp.floorY
        ? lamp.reach * lamp.depth
        : Math.min(lamp.reach * lamp.depth, lamp.floorY - lamp.top);
    const d = Math.hypot((x - lamp.x) / lamp.reach, (y - lamp.floorY) / r);
    groundShare =
      fade((y - lamp.top) / (0.1 * layoutHeight)) *
      (1 - fade(d / 1.3)) *
      lamp.poolFade;
  }
  const bgShare = Math.max(groundShare, glowShare);
  const pieceMaxShare = Math.max(pieceShare, groundShare, glowShare);
  return {
    bg: [
      Math.min(1, b[0] + (1 - b[0]) * bgShare * lamp.strength * w0),
      Math.min(1, b[1] + (1 - b[1]) * bgShare * lamp.strength * w1),
      Math.min(1, b[2] + (1 - b[2]) * bgShare * lamp.strength * w2),
    ] as const,
    piece: [
      Math.min(1, b[0] + (1 - b[0]) * pieceMaxShare * lamp.strength * w0),
      Math.min(1, b[1] + (1 - b[1]) * pieceMaxShare * lamp.strength * w1),
      Math.min(1, b[2] + (1 - b[2]) * pieceMaxShare * lamp.strength * w2),
    ] as const,
  };
}

const nightSheetIdPrefix = ":light:night:";
const nightSheetCache = new Map<string, Uint8Array>();

function renderNightSheet(spec: NightSheetSpec): Uint8Array {
  const {
    layer,
    columns,
    rows,
    width,
    height,
    originX = 0,
    originY = 0,
    layoutWidth = width,
    layoutHeight = height,
    amount,
    tint,
    reels,
    lamp,
    reelsBox,
  } = spec;
  const nightRgb = rgbChannels(tint);
  const b0 = 1 - amount * (1 - nightRgb[0]);
  const b1 = 1 - amount * (1 - nightRgb[1]);
  const b2 = 1 - amount * (1 - nightRgb[2]);
  const floor0 = amount * b0;
  const floor1 = amount * b1;
  const floor2 = amount * b2;

  let lampX = 0;
  let lampY = 0;
  let lampFloorY = 0;
  let lampTop = 0;
  let poolFade = 0;
  let invReach = 0;
  let invPieceReach = 0;
  let invGlowReach = 0;
  let invTopBand = 0;
  let rBelow = 0;
  let sw0 = 0;
  let sw1 = 0;
  let sw2 = 0;
  if (lamp) {
    lampX = lamp.x;
    lampY = lamp.y;
    lampFloorY = lamp.floorY;
    lampTop = lamp.top;
    poolFade = lamp.poolFade;
    invReach = 1 / lamp.reach;
    invPieceReach = 1 / (1.3 * lamp.reach);
    invGlowReach = 1 / (0.22 * lamp.reach);
    invTopBand = 1 / (0.1 * layoutHeight);
    rBelow = lamp.reach * lamp.depth;
    const [wr, wg, wb] = rgbChannels(lamp.tint);
    sw0 = lamp.strength * (0.1 + 0.9 * wr);
    sw1 = lamp.strength * (0.1 + 0.9 * wg);
    sw2 = lamp.strength * (0.1 + 0.9 * wb);
  }
  const rAbove = lamp ? Math.min(rBelow, lampFloorY - lampTop) : 0;

  let invReels:
    | {
        det: number;
        m: Matrix;
        opening: Region;
        sx: number;
        sy: number;
        scale672: number;
        gCols: number;
        gRows: number;
        dxCol: number;
        dyRow: number;
      }
    | undefined;
  if (layer === "front" && reels > 0 && reelsBox) {
    const m = reelsBox.transform;
    const det = m.a * m.d - m.b * m.c;
    if (det && Number.isFinite(det)) {
      const gCols = Math.max(1, Math.round(layoutWidth / 8));
      const gRows = Math.max(1, Math.round(layoutHeight / 8));
      invReels = {
        det,
        m,
        opening: reelsBox.opening,
        sx: Math.hypot(m.a, m.b),
        sy: Math.hypot(m.c, m.d),
        scale672: 672 / Math.min(layoutWidth, layoutHeight),
        gCols,
        gRows,
        dxCol: layoutWidth / gCols,
        dyRow: layoutHeight / gRows,
      };
    }
  }
  const reelBoostAt = (px: number, py: number) => {
    if (!invReels) return 0;
    const { det, m, opening, sx, sy, scale672 } = invReels;
    const dx = px - m.tx;
    const dy = py - m.ty;
    const u = (m.d * dx - m.c * dy) / det;
    const v = (m.a * dy - m.b * dx) / det;
    if (
      u >= opening.x &&
      u <= opening.x + opening.width &&
      v >= opening.y &&
      v <= opening.y + opening.height
    ) {
      const dist = Math.min(
        (u - opening.x) * sx,
        (opening.x + opening.width - u) * sx,
        (v - opening.y) * sy,
        (opening.y + opening.height - v) * sy,
      );
      return reels * fade((dist * scale672 + 6) / 16);
    }
    return 0;
  };
  const rgba = new Uint8Array(columns * rows * 4);
  for (let j = 0; j < rows; j++) {
    const y = originY + ((j + 0.5) / rows) * height;
    for (let i = 0; i < columns; i++) {
      const x = originX + ((i + 0.5) / columns) * width;
      let bg0 = b0;
      let bg1 = b1;
      let bg2 = b2;
      let pc0 = b0;
      let pc1 = b1;
      let pc2 = b2;
      if (lamp) {
        const dist = Math.hypot(x - lampX, y - lampY);
        const pieceShare = 1 - fade(dist * invPieceReach);
        const glowShare = 0.55 * (1 - fade(dist * invGlowReach));
        let groundShare = 0;
        if (y > lampTop && poolFade > 0) {
          const r = y >= lampFloorY ? rBelow : rAbove;
          const d = Math.hypot((x - lampX) * invReach, (y - lampFloorY) / r);
          groundShare =
            fade((y - lampTop) * invTopBand) * (1 - fade(d / 1.3)) * poolFade;
        }
        const bgShare = groundShare > glowShare ? groundShare : glowShare;
        const pieceMaxShare = pieceShare > bgShare ? pieceShare : bgShare;
        bg0 = Math.min(1, b0 + (1 - b0) * bgShare * sw0);
        bg1 = Math.min(1, b1 + (1 - b1) * bgShare * sw1);
        bg2 = Math.min(1, b2 + (1 - b2) * bgShare * sw2);
        pc0 = Math.min(1, b0 + (1 - b0) * pieceMaxShare * sw0);
        pc1 = Math.min(1, b1 + (1 - b1) * pieceMaxShare * sw1);
        pc2 = Math.min(1, b2 + (1 - b2) * pieceMaxShare * sw2);
      }
      let r: number;
      let g: number;
      let bl: number;
      if (layer === "shadowFloor") {
        r = bg0 > 0 ? Math.min(1, floor0 / bg0) : 1;
        g = bg1 > 0 ? Math.min(1, floor1 / bg1) : 1;
        bl = bg2 > 0 ? Math.min(1, floor2 / bg2) : 1;
      } else if (layer === "back") {
        r = pc0 > 0 ? Math.min(1, bg0 / pc0) : 1;
        g = pc1 > 0 ? Math.min(1, bg1 / pc1) : 1;
        bl = pc2 > 0 ? Math.min(1, bg2 / pc2) : 1;
      } else {
        r = pc0;
        g = pc1;
        bl = pc2;
        if (invReels) {
          const { gCols, gRows, dxCol, dyRow } = invReels;
          // Keep reel boost sampling fixed on the world-space eighth-scale grid
          // so moving lamp patches never shift reel edges.
          const fx = x / dxCol - 0.5;
          const fy = y / dyRow - 0.5;
          const i0 = Math.max(0, Math.min(gCols - 1, Math.floor(fx)));
          const i1 = Math.max(0, Math.min(gCols - 1, i0 + 1));
          const j0 = Math.max(0, Math.min(gRows - 1, Math.floor(fy)));
          const j1 = Math.max(0, Math.min(gRows - 1, j0 + 1));
          const tx = clamp(fx - i0);
          const ty = clamp(fy - j0);
          const xA = (i0 + 0.5) * dxCol;
          const xB = (i1 + 0.5) * dxCol;
          const yA = (j0 + 0.5) * dyRow;
          const yB = (j1 + 0.5) * dyRow;
          const b00 = reelBoostAt(xA, yA);
          const b10 = reelBoostAt(xB, yA);
          const b01 = reelBoostAt(xA, yB);
          const b11 = reelBoostAt(xB, yB);
          const boost =
            (b00 * (1 - tx) + b10 * tx) * (1 - ty) +
            (b01 * (1 - tx) + b11 * tx) * ty;
          r = r + (1 - r) * boost;
          g = g + (1 - g) * boost;
          bl = bl + (1 - bl) * boost;
        }
      }
      const idx = (j * columns + i) * 4;
      rgba[idx] = Math.round(clamp(r) * 255);
      rgba[idx + 1] = Math.round(clamp(g) * 255);
      rgba[idx + 2] = Math.round(clamp(bl) * 255);
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

function nightSheetSprite(
  spec: NightSheetSpec,
  holes?: Region[],
  bounds?: Region,
): Sprite {
  const {
    columns,
    rows,
    width,
    height,
    originX = 0,
    originY = 0,
    layer,
  } = spec;
  return {
    kind: "lightEffect",
    elementId: ":light:night",
    imageId: nightSheetIdPrefix + JSON.stringify(spec),
    size: { width: columns, height: rows },
    transform: {
      a: width / columns,
      b: 0,
      c: 0,
      d: height / rows,
      tx: originX,
      ty: originY,
    },
    opacity: 1,
    tint: "#ffffff",
    blend: layer === "shadowFloor" ? "lighten" : "multiply",
    ...(holes?.length && { holes }),
    ...(bounds && { bounds }),
  };
}

export function drawLight(
  lamp: ReturnType<typeof sceneLight>,
  pieces: LitPiece[],
  sun?: ReturnType<typeof sceneSun>,
  night?: {
    night: SceneNight;
    size: Dimensions;
    hasBackground: boolean;
    reelsBox?: { transform: Matrix; opening: Region } | undefined;
  },
) {
  const ground: Sprite[] = [];
  const nightShadows: Sprite[] = [];
  let nightShadowFloor: Sprite[] = [];
  let halo: Sprite | undefined;
  const nightBack: Sprite[] = [];
  const nightFront: Sprite[] = [];
  const nightAmount = night?.night.amount ?? 0;
  let nightLamp: NightLampSpec | undefined;
  let nightBase: [number, number, number] | undefined;

  if (lamp) {
    const { id, x, y, floorY, depth, top, height, reach, strength, tint } =
      lamp;
    const poolEdge = Math.min(reach * depth, floorY - top);
    const poolFade = poolEdge > 0 ? fade(poolEdge / (0.5 * reach * depth)) : 0;
    nightLamp = { x, y, floorY, depth, top, reach, strength, tint, poolFade };
    const poolOpacity = strength * 0.36 * poolFade * (1 - nightAmount);
    if (poolEdge > 0 && poolOpacity > 0) {
      ground.push(
        spot(
          id,
          x,
          floorY,
          reach * 2,
          poolEdge * 2,
          poolOpacity,
          tint,
          "screen",
        ),
      );
    }
    const diameter = Math.min(
      ((reach * 2) / 3) * (1 - 0.6 * nightAmount),
      height * 4,
    );
    const haloOpacity = strength * (0.8 - 0.25 * nightAmount);
    if (diameter > 0 && haloOpacity > 0) {
      halo = spot(id, x, y, diameter, diameter, haloOpacity, tint, "screen");
    }
  }
  const buildNightTiled = (
    layer: "back" | "front" | "shadowFloor",
    amount: number,
    tint: string,
    rValue: number,
    includeReels: boolean,
    includeOuter = true,
  ): Sprite[] => {
    if (!night) return [];
    const globalCols = Math.max(1, Math.round(night.size.width / 8));
    const globalRows = Math.max(1, Math.round(night.size.height / 8));
    const dxCol = night.size.width / globalCols;
    const dyRow = night.size.height / globalRows;
    const pixelExact = !!nightLamp && 0.03 * nightLamp.reach < 1;
    const subdiv = (() => {
      if (!nightLamp || 0.03 * nightLamp.reach >= dxCol) return 1;
      if (pixelExact) return 8;
      const raw = Math.min(
        7,
        Math.max(3, Math.ceil(dxCol / Math.max(1, 0.03 * nightLamp.reach))),
      );
      return raw % 2 === 0 ? Math.min(7, raw + 1) : raw;
    })();
    if (!nightLamp || (!pixelExact && subdiv <= 1)) {
      return [
        nightSheetSprite({
          layer,
          columns: globalCols,
          rows: globalRows,
          width: night.size.width,
          height: night.size.height,
          amount,
          tint,
          reels: rValue,
          ...(nightLamp && { lamp: nightLamp }),
          ...(includeReels && night.reelsBox && { reelsBox: night.reelsBox }),
        }),
      ];
    }
    const rLocal = Math.ceil(1.3 * nightLamp.reach) + 8;
    const rGroundV =
      nightLamp.poolFade > 0
        ? Math.ceil(1.3 * nightLamp.reach * nightLamp.depth) + 8
        : 0;
    const col0 = Math.max(0, Math.floor((nightLamp.x - rLocal) / dxCol));
    const col1 = Math.min(
      globalCols,
      Math.ceil((nightLamp.x + rLocal) / dxCol),
    );
    const x0 = pixelExact
      ? Math.max(0, Math.floor(nightLamp.x - rLocal))
      : col0 * dxCol;
    const x1 = pixelExact
      ? Math.min(night.size.width, Math.ceil(nightLamp.x + rLocal))
      : col1 * dxCol;
    const lw = x1 - x0;
    if (lw <= 0) {
      return includeOuter
        ? [
            nightSheetSprite({
              layer,
              columns: globalCols,
              rows: globalRows,
              width: night.size.width,
              height: night.size.height,
              amount,
              tint,
              reels: rValue,
              lamp: nightLamp,
              ...(includeReels &&
                night.reelsBox && { reelsBox: night.reelsBox }),
            }),
          ]
        : [];
    }

    const yBands = ((): Array<{
      r0: number;
      r1: number;
      y0: number;
      y1: number;
    }> => {
      if (pixelExact) {
        const ly0 = Math.max(0, Math.floor(nightLamp.y - rLocal));
        const ly1 = Math.min(
          night.size.height,
          Math.ceil(nightLamp.y + rLocal),
        );
        const bands: Array<{ r0: number; r1: number; y0: number; y1: number }> =
          [];
        if (ly1 > ly0) bands.push({ r0: ly0, r1: ly1, y0: ly0, y1: ly1 });
        if (rGroundV > 0) {
          const py0 = Math.max(0, Math.floor(nightLamp.floorY - rGroundV));
          const py1 = Math.min(
            night.size.height,
            Math.ceil(nightLamp.floorY + rGroundV),
          );
          if (py1 > py0) {
            const prev = bands[0];
            if (prev && Math.max(prev.y0, py0) <= Math.min(prev.y1, py1)) {
              prev.y0 = Math.min(prev.y0, py0);
              prev.y1 = Math.max(prev.y1, py1);
              prev.r0 = prev.y0;
              prev.r1 = prev.y1;
            } else {
              bands.push({ r0: py0, r1: py1, y0: py0, y1: py1 });
            }
          }
        }
        return bands;
      }
      const lampRow0 = Math.floor((nightLamp.y - rLocal) / dyRow);
      const lampRow1 = Math.ceil((nightLamp.y + rLocal) / dyRow);
      const poolRow0 =
        rGroundV > 0
          ? Math.floor((nightLamp.floorY - rGroundV) / dyRow)
          : lampRow0;
      const poolRow1 =
        rGroundV > 0
          ? Math.ceil((nightLamp.floorY + rGroundV) / dyRow)
          : lampRow1;
      const row0 = Math.max(0, Math.min(lampRow0, poolRow0));
      const row1 = Math.min(globalRows, Math.max(lampRow1, poolRow1));
      const y0 = row0 * dyRow;
      const y1 = row1 * dyRow;
      return y1 > y0 ? [{ r0: row0, r1: row1, y0, y1 }] : [];
    })();

    if (yBands.length === 0) {
      return includeOuter
        ? [
            nightSheetSprite({
              layer,
              columns: globalCols,
              rows: globalRows,
              width: night.size.width,
              height: night.size.height,
              amount,
              tint,
              reels: rValue,
              lamp: nightLamp,
              ...(includeReels &&
                night.reelsBox && { reelsBox: night.reelsBox }),
            }),
          ]
        : [];
    }

    const fineDx = pixelExact ? 1 : dxCol / subdiv;
    const fineDy = pixelExact ? 1 : dyRow / subdiv;
    const padL = x0 > 0 ? 1 : 0;
    const padR = x1 < night.size.width ? 1 : 0;
    const fineCols = (pixelExact ? lw : (col1 - col0) * subdiv) + padL + padR;
    const holes: Region[] = [];
    const fineSprites: Sprite[] = [];
    for (const band of yBands) {
      const lh = band.y1 - band.y0;
      const padT = band.y0 > 0 ? 1 : 0;
      const padB = band.y1 < night.size.height ? 1 : 0;
      const fineRows =
        (pixelExact ? lh : (band.r1 - band.r0) * subdiv) + padT + padB;
      const bounds: Region = { x: x0, y: band.y0, width: lw, height: lh };
      holes.push(bounds);
      fineSprites.push(
        nightSheetSprite(
          {
            layer,
            columns: fineCols,
            rows: fineRows,
            width: lw + (padL + padR) * fineDx,
            height: lh + (padT + padB) * fineDy,
            originX: x0 - padL * fineDx,
            originY: band.y0 - padT * fineDy,
            layoutWidth: night.size.width,
            layoutHeight: night.size.height,
            amount,
            tint,
            reels: rValue,
            lamp: nightLamp,
            ...(includeReels && night.reelsBox && { reelsBox: night.reelsBox }),
          },
          undefined,
          bounds,
        ),
      );
    }
    return includeOuter
      ? [
          nightSheetSprite(
            {
              layer,
              columns: globalCols,
              rows: globalRows,
              width: night.size.width,
              height: night.size.height,
              amount,
              tint,
              reels: rValue,
              lamp: nightLamp,
              ...(includeReels &&
                night.reelsBox && { reelsBox: night.reelsBox }),
            },
            holes,
          ),
          ...fineSprites,
        ]
      : fineSprites;
  };

  if (night) {
    const { amount, tint, reels } = night.night;
    const nightRgb = rgbChannels(tint);
    nightBase = [
      1 - amount * (1 - nightRgb[0]),
      1 - amount * (1 - nightRgb[1]),
      1 - amount * (1 - nightRgb[2]),
    ];
    if (night.hasBackground && nightLamp) {
      nightBack.push(...buildNightTiled("back", amount, tint, 0, false, false));
    }
    nightFront.push(...buildNightTiled("front", amount, tint, reels, true));
  }

  const sunStrength = sun ? sun.strength * (1 - nightAmount) : 0;
  const lampShadowScale = night ? (sun ? nightAmount ** 0.7 : 1) : sun ? 0 : 1;

  const casters: Array<{ kind: "sun" | "lamp" }> = [];
  if (sun && sunStrength > 0) casters.push({ kind: "sun" });
  if (lamp && lampShadowScale > 0) casters.push({ kind: "lamp" });

  for (const caster of casters) {
    const isSunCaster = caster.kind === "sun";
    const top = isSunCaster ? sun!.top : lamp!.top;
    const depth = isSunCaster ? sun!.depth : lamp!.depth;
    const strength = isSunCaster ? sunStrength : lamp!.strength;

    for (const { sprite, foot, elementId, amount } of pieces) {
      if (!amount) continue;
      const { size, transform: m, opacity, imageId } = sprite;
      const frame = sprite.kind === "frame";
      const dx = !isSunCaster ? foot.x - lamp!.x : 0;
      const dz = !isSunCaster ? (foot.y - lamp!.floorY) / depth : 0;
      const distance = Math.hypot(dx, dz);
      const power = !isSunCaster
        ? strength / (1 + (distance / lamp!.reach) ** 2)
        : strength;
      const h = size.height * Math.hypot(m.c, m.d);
      const w = size.width * Math.hypot(m.a, m.b);
      const distanceToHorizon = foot.y - top;

      if (distanceToHorizon > 0) {
        const patchHeight = Math.min(w * depth * 0.16, distanceToHorizon * 2);
        const patch =
          amount *
          opacity *
          0.78 *
          fade(distanceToHorizon / (w * depth * 0.08)) *
          (isSunCaster ? 1 : lampShadowScale);
        if (!frame && patch > 0)
          ground.push(
            spot(
              elementId,
              foot.x,
              foot.y,
              w * 0.55,
              patchHeight,
              isSunCaster ? 1 : patch,
              isSunCaster ? sunTint(patch * strength) : black,
              isSunCaster ? "multiply" : undefined,
            ),
          );

        const near = !isSunCaster ? fade(distance / lamp!.height) : 1;
        const directionX = isSunCaster
          ? sun!.directionX
          : distance
            ? dx / distance
            : 0;
        const directionZ = isSunCaster
          ? sun!.directionZ
          : distance
            ? dz / distance
            : 0;
        const length =
          h *
          (isSunCaster
            ? sun!.length
            : Math.min(2.6, 0.45 + distance / lamp!.height / 6)) *
          near;
        const alpha =
          amount *
          (isSunCaster
            ? opacity * power
            : Math.min(0.92, opacity * power * near));
        const softness =
          isSunCaster || frame ? 3 : 3 * clamp(distance / lamp!.reach);
        const low = Math.floor(softness);
        const fraction = softness - low;
        const forward = fade((directionZ + 0.22) / 0.44);

        const nightLampT =
          !isSunCaster && night && nightBase
            ? (() => {
                const bgFoot = nightLightAt(
                  foot.x,
                  foot.y,
                  nightBase,
                  night.size.height,
                  nightLamp,
                ).bg;
                return [
                  bgFoot[0] > 0
                    ? Math.min(1, (nightAmount * nightBase[0]) / bgFoot[0])
                    : 1,
                  bgFoot[1] > 0
                    ? Math.min(1, (nightAmount * nightBase[1]) / bgFoot[1])
                    : 1,
                  bgFoot[2] > 0
                    ? Math.min(1, (nightAmount * nightBase[2]) / bgFoot[2])
                    : 1,
                ] as const;
              })()
            : undefined;

        // Project the world-space silhouette around its contact, then shorten it at the horizon.
        for (const [sign, weight] of [
          [-1, 1 - forward],
          [1, forward],
        ] as const) {
          if (!weight || !alpha) continue;
          const skew = (directionX * length) / h;
          const flat =
            sign * Math.max(0.12, (Math.abs(directionZ) * length * depth) / h);
          const border = frame
            ? 4 * framePadding(size)
            : softnessRadius(size, 3) + mipBorder;
          const back = Math.max(
            0,
            ...[-border, size.width + border].flatMap((u) =>
              [-border, size.height + border].map(
                (v) => flat * (m.b * u + m.d * v + m.ty - foot.y),
              ),
            ),
          );
          const shorten =
            back > distanceToHorizon ? distanceToHorizon / back : 1;
          const horizonFade = fade((shorten * Math.abs(flat)) / 0.12);
          const shadowAlpha = isSunCaster
            ? alpha * horizonFade
            : nightLampT
              ? alpha * horizonFade * lampShadowScale
              : (1 - (1 - alpha) ** weight) * horizonFade * lampShadowScale;
          if (!shadowAlpha) continue;
          const across = skew * shorten;
          const down = flat * shorten;
          const q: Matrix = {
            a: m.a - across * m.b,
            b: -down * m.b,
            c: m.c - across * m.d,
            d: -down * m.d,
            tx: m.tx - across * (m.ty - foot.y),
            ty: foot.y - down * (m.ty - foot.y),
          };
          for (const [step, mix] of [
            [low, 1 - fraction],
            [low + 1, fraction],
          ] as const) {
            if (!mix) continue;
            const pad = frame
              ? framePadding(size)
              : softnessRadius(size, step) + mipBorder;
            const picture = frame ? framePictureSize(size) : size;
            const scaleX = size.width / picture.width;
            const scaleY = size.height / picture.height;
            const shadowTint = isSunCaster
              ? sunTint(shadowAlpha, weight)
              : nightLampT
                ? toHex([
                    (1 - shadowAlpha * (1 - nightLampT[0])) ** (weight * mix),
                    (1 - shadowAlpha * (1 - nightLampT[1])) ** (weight * mix),
                    (1 - shadowAlpha * (1 - nightLampT[2])) ** (weight * mix),
                  ])
                : black;
            const targetList = nightLampT ? nightShadows : ground;
            targetList.push({
              kind: "lightEffect",
              elementId,
              imageId: frame
                ? `:light:frame:${size.width}:${size.height}:${imageId}`
                : lightPictureId(imageId, step, pad),
              size: {
                width: picture.width + 2 * pad,
                height: picture.height + 2 * pad,
              },
              transform: {
                a: q.a * scaleX,
                b: q.b * scaleX,
                c: q.c * scaleY,
                d: q.d * scaleY,
                tx: q.tx - (q.a * scaleX + q.c * scaleY) * pad,
                ty: q.ty - (q.b * scaleX + q.d * scaleY) * pad,
              },
              tint: shadowTint,
              opacity:
                isSunCaster || nightLampT ? 1 : 1 - (1 - shadowAlpha) ** mix,
              ...((isSunCaster || nightLampT) && {
                blend: "multiply" as const,
              }),
              ...(nightLampT && { nightShadow: true as const }),
            });
          }
        }
      }
    }
  }
  if (night && nightLamp && nightShadows.length) {
    nightShadowFloor = buildNightTiled(
      "shadowFloor",
      night.night.amount,
      night.night.tint,
      0,
      false,
    );
  }
  return {
    ground,
    nightShadows,
    nightShadowFloor,
    halo,
    nightBack,
    nightFront,
  };
}

function lightPictureId(id: string, step: number, pad: number) {
  return `:light:${step}:${pad}:${id}`;
}

function whitePicture(alpha: Uint8Array): Uint8Array {
  const rgba = new Uint8Array(alpha.length * 4).fill(255);
  for (let i = 0; i < alpha.length; i++) rgba[i * 4 + 3] = alpha[i]!;
  return rgba;
}

const softSpot = whitePicture(
  Uint8Array.from({ length: spotSize.width * spotSize.height }, (_, i) =>
    Math.round(
      255 *
        (1 -
          fade(
            Math.hypot(
              ((i % spotSize.width) + 0.5) / 32 - 1,
              (Math.floor(i / spotSize.width) + 0.5) / 32 - 1,
            ),
          )),
    ),
  ),
);

// The blank guard keeps the mip sampler from leaving color on the edge of a thin shadow.
const mipBorder = 10;

function framePictureSize(size: Dimensions) {
  return {
    width: Math.ceil(size.width / 4),
    height: Math.ceil(size.height / 4),
  };
}

function framePadding(size: Dimensions) {
  const quarter = framePictureSize(size);
  return (
    mipBorder +
    Math.max(1, Math.round(0.14 * Math.min(quarter.width, quarter.height)))
  );
}

function framePicture(pixels: Uint8Array, size: Dimensions) {
  const { width, height } = size;
  const outside = new Uint8Array(width * height);
  const pending: number[] = [];
  const visit = (i: number) => {
    if (outside[i] || pixels[i * 4 + 3]) return;
    outside[i] = 1;
    pending.push(i);
  };
  for (let x = 0; x < width; x++) {
    visit(x);
    visit((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    visit(y * width);
    visit(y * width + width - 1);
  }
  while (pending.length) {
    const i = pending.pop()!;
    const x = i % width;
    if (x > 0) visit(i - 1);
    if (x < width - 1) visit(i + 1);
    if (i >= width) visit(i - width);
    if (i < (height - 1) * width) visit(i + width);
  }
  const quarter = framePictureSize(size);
  const reduced = new Uint8Array(quarter.width * quarter.height * 4);
  for (let y = 0; y < quarter.height; y++) {
    for (let x = 0; x < quarter.width; x++) {
      let sum = 0;
      let count = 0;
      for (let v = y * 4; v < Math.min(height, (y + 1) * 4); v++) {
        for (let u = x * 4; u < Math.min(width, (x + 1) * 4); u++) {
          const i = v * width + u;
          sum += pixels[i * 4 + 3] || (outside[i] ? 0 : 255);
          count++;
        }
      }
      reduced[(y * quarter.width + x) * 4 + 3] = Math.round(sum / count);
    }
  }
  return shadowPicture(reduced, quarter, framePadding(size) - mipBorder);
}

function shadowPicture(
  pixels: Uint8Array,
  { width, height }: Dimensions,
  radius: number,
) {
  const border = radius + mipBorder;
  const stride = width + border * 2;
  const rows = height + border * 2;
  const horizontal = new Float32Array(stride * rows);
  const alpha = new Uint8Array(stride * rows);
  const diameter = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width + 2 * radius; x++) {
      if (x < width) sum += pixels[(y * width + x) * 4 + 3]!;
      if (x >= diameter) sum -= pixels[(y * width + x - diameter) * 4 + 3]!;
      horizontal[(y + border) * stride + x + mipBorder] = sum / diameter;
    }
  }
  for (let x = 0; x < width + 2 * radius; x++) {
    let sum = 0;
    for (let y = 0; y < height + 2 * radius; y++) {
      if (y < height) sum += horizontal[(y + border) * stride + x + mipBorder]!;
      if (y >= diameter)
        sum -= horizontal[(y + border - diameter) * stride + x + mipBorder]!;
      alpha[(y + mipBorder) * stride + x + mipBorder] = Math.round(
        sum / diameter,
      );
    }
  }
  return whitePicture(alpha);
}

const pictures = new WeakMap<Uint8Array, Map<string, Uint8Array>>();
const frameId = /^:light:frame:(\d+):(\d+):(.+)$/;

/** Generates and caches transient pictures by their original artwork buffer. */
export function lightEffectPixels(
  sprite: Sprite,
  images: ReadonlyMap<string, Uint8Array>,
) {
  if (sprite.imageId === spotId) return softSpot;
  if (sprite.imageId.startsWith(nightSheetIdPrefix)) {
    let rgba = nightSheetCache.get(sprite.imageId);
    if (rgba) {
      nightSheetCache.delete(sprite.imageId);
      nightSheetCache.set(sprite.imageId, rgba);
      return rgba;
    }
    const spec = NightSheetSpecSchema.parse(
      JSON.parse(sprite.imageId.slice(nightSheetIdPrefix.length)),
    );
    rgba = renderNightSheet(spec);
    if (nightSheetCache.size >= 16) {
      const oldest = nightSheetCache.keys().next().value;
      if (oldest !== undefined) nightSheetCache.delete(oldest);
    }
    nightSheetCache.set(sprite.imageId, rgba);
    return rgba;
  }
  const frame = frameId.exec(sprite.imageId);
  const match = /^:light:([0-3]):(\d+):(.+)$/.exec(sprite.imageId);
  const id = frame?.[3] ?? match?.[3];
  if (!id) return undefined;
  const pixels = images.get(id);
  if (!pixels) return undefined;
  let cache = pictures.get(pixels);
  if (!cache) {
    cache = new Map();
    pictures.set(pixels, cache);
  }
  const key = sprite.imageId;
  let rgba = cache.get(key);
  if (!rgba) {
    if (frame) {
      const size = { width: Number(frame[1]), height: Number(frame[2]) };
      if (pixels.length !== size.width * size.height * 4) return undefined;
      rgba = framePicture(pixels, size);
      cache.set(key, rgba);
      return rgba;
    }
    const { width, height } = sprite.size;
    const border = Number(match![2]);
    const size = { width: width - 2 * border, height: height - 2 * border };
    if (pixels.length !== size.width * size.height * 4) return undefined;
    rgba = shadowPicture(pixels, size, border - mipBorder);
    cache.set(key, rgba);
  }
  return rgba;
}

/** Describes all four shadow textures so the renderer can upload them before motion. */
export function shadowPictureSprites(sprite: Sprite): Sprite[] {
  return [0, 1, 2, 3].map((step) => {
    const pad = softnessRadius(sprite.size, step) + mipBorder;
    const size = {
      width: sprite.size.width + 2 * pad,
      height: sprite.size.height + 2 * pad,
    };
    return {
      ...sprite,
      kind: "lightEffect",
      imageId: lightPictureId(sprite.imageId, step, pad),
      size,
    };
  });
}

export function lightEffectSource(sprite: Sprite) {
  return (
    frameId.exec(sprite.imageId)?.[3] ??
    /^:light:[0-3]:[0-9]+:(.+)$/.exec(sprite.imageId)?.[1]
  );
}
