import {
  roundedRectPerimeter,
  type Box,
  type ColorStop,
  type LinearGradient,
  type Shape,
} from "mechanaria-engine-core/systems/frontend/stage";

export type BoxKind = "gilded" | "corners" | "plain";

export const boxRules = {
  columnStaggerMs: 110,
  arrivalMs: 560,
  stillFadeMs: 350,
  leaveMs: 700,
  refWidth: 96,
  refHeight: 97,
  inset: 8,
  cellMarginShare: 0.015,
  outerPad: 4.5,
  cornerRadiusMax: 14,
  cornerRadiusPerWidth: 0.14,
  startScaleExtra: -0.07,
  leaveScaleExtra: 0,
  strengthBase: 0.35,
  strengthGain: 0.65,
  pulseDivisorMs: 140,
  gilded: {
    drawOnFactor: 1.15,
    mainWidth: 6,
    innerInset: 3.6,
    innerWidth: 1.6,
    outerOutset: 3.1,
    outerWidth: 1,
    outerColor: "#2d1804",
    outerAlpha: 0.6,
    shadowBlur: 4,
    shadowOffsetY: 1.5,
    shadowAlpha: 0.55,
    runningLight: {
      minStrength: 0.15,
      lengthOfOutline: 0.13,
      lapMs: 1250,
      columnOffsetLaps: 0.11,
      alpha: 0.95,
      width: 3.2,
      shadowGlow: 1.1,
      shadowBlur: 12,
      fadeInMs: 160,
    },
  },
  corners: {
    armPerShortSide: 0.27,
    mainWidth: 7,
    innerWidth: 1.4,
    innerColor: "#fffcec",
    innerAlpha: 0.8,
    shadowBlur: 3.5,
    shadowOffsetY: 1.5,
    shadowAlpha: 0.55,
    rivet: {
      radius: 4.2,
      insetPerCorner: 0.3,
      insetAdd: 1,
      lightOffset: 1.2,
    },
    sheen: {
      minStrength: 0.15,
      everyMs: 1500,
      durationMs: 620,
      columnPhaseMs: 140,
      clipInset: 1,
      alpha: 0.34,
      bandWidthPerBox: 0.5,
      travelStart: -0.6,
      travelEnd: 1.6,
      slopePerBoxHeight: 0.28,
    },
  },
  glowBehind: {
    radiusPerMaxSide: 0.66,
    alpha: 0.36,
    pulseBase: 0.75,
    pulseGain: 0.25,
  },
} as const;

export interface BoxRenderInput {
  readonly kind: BoxKind;
  readonly color: string;
  readonly cell: Box;
  readonly reel: number;
  readonly now: number;
  readonly startedAt: number;
  readonly winStart: number;
  readonly strength: number;
  readonly sizeFactor: number;
  readonly out: number;
  readonly lineDim: number;
}

export function arrivalProgress(
  now: number,
  startedAt: number,
  strength: number,
): number {
  if (strength === 0) {
    if (startedAt === -Infinity) return 1;
    if (now < startedAt) return 0;
    const u = Math.min(1, (now - startedAt) / boxRules.stillFadeMs);
    return u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
  }
  if (now < startedAt) return 0;
  const u = Math.min(1, (now - startedAt) / boxRules.arrivalMs);
  return 1 - Math.pow(1 - u, 3);
}

export function pulseAt(
  now: number,
  winStart: number,
  strength: number,
): number {
  if (strength === 0) return 0;
  return 0.5 + 0.5 * Math.sin((now - winStart) / boxRules.pulseDivisorMs);
}

function parseHex(hex: string): readonly [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  if (clean.length === 6) {
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return [255, 233, 176];
}

function gcol(base: readonly [number, number, number], mult: number): string {
  const ch = (v: number) =>
    Math.min(255, Math.max(0, Math.round(v * mult)))
      .toString(16)
      .padStart(2, "0");
  return `#${ch(base[0])}${ch(base[1])}${ch(base[2])}`;
}

function bevelGradient(
  x: number,
  y: number,
  w: number,
  h: number,
  base: readonly [number, number, number],
  inverted = false,
): LinearGradient {
  const stops: ColorStop[] = inverted
    ? [
        { offset: 0, color: gcol(base, 0.42) },
        { offset: 0.45, color: gcol(base, 0.7) },
        { offset: 1, color: "#fff6d6" },
      ]
    : [
        { offset: 0, color: "#fffae4" },
        { offset: 0.45, color: gcol(base, 1) },
        { offset: 1, color: gcol(base, 0.4) },
      ];
  return { kind: "linear", x0: x, y0: y, x1: x + w, y1: y + h, stops };
}

export function boxMetrics(cell: Box) {
  const scale = Math.min(
    cell.width / boxRules.refWidth,
    cell.height / boxRules.refHeight,
  );
  const pad = boxRules.outerPad * scale;
  const maxHalfW =
    Math.floor(cell.width * (0.5 - boxRules.cellMarginShare) * 2) / 2;
  const maxHalfH =
    Math.floor(cell.height * (0.5 - boxRules.cellMarginShare) * 2) / 2;
  const w0 = Math.max(
    1,
    Math.min(cell.width - boxRules.inset * scale, 2 * (maxHalfW - pad)),
  );
  const h0 = Math.max(
    1,
    Math.min(cell.height - boxRules.inset * scale, 2 * (maxHalfH - pad)),
  );
  const r0 = Math.min(
    boxRules.cornerRadiusMax * scale,
    boxRules.cornerRadiusPerWidth * w0,
  );
  return {
    scale,
    pad,
    w0,
    h0,
    r0,
    cx: cell.x + cell.width / 2,
    cy: cell.y + cell.height / 2,
  };
}

function boxState(input: BoxRenderInput) {
  const a = arrivalProgress(input.now, input.startedAt, input.strength);
  if (a <= 0) return undefined;
  const s =
    input.strength === 0
      ? 1
      : (1 + boxRules.startScaleExtra * (1 - a)) *
        (1 + boxRules.leaveScaleExtra * (1 - input.out));
  const k0 =
    (boxRules.strengthBase + boxRules.strengthGain * input.strength) *
    input.sizeFactor *
    input.out;
  const al = a * k0 * input.lineDim;
  if (al <= 0.001) return undefined;
  const on =
    input.strength === 0 ? 1 : Math.min(1, boxRules.gilded.drawOnFactor * a);
  return { a, s, k0, al, on };
}

const stampDefsCache = new Map<string, readonly Shape[]>();

function cachedDefs(key: string, build: () => Shape[]): readonly Shape[] {
  let defs = stampDefsCache.get(key);
  if (!defs) {
    if (stampDefsCache.size >= 32) stampDefsCache.clear();
    defs = build();
    stampDefsCache.set(key, defs);
  }
  return defs;
}

export function glowShape(
  input: BoxRenderInput,
  opening: Box,
): Shape | undefined {
  if (input.kind === "plain") return undefined;
  const state = boxState(input);
  if (!state) return undefined;
  const { w0, h0, cx, cy } = boxMetrics(input.cell);
  const pulse = pulseAt(input.now, input.winStart, input.strength);
  const g =
    boxRules.glowBehind.alpha *
    (boxRules.glowBehind.pulseBase + boxRules.glowBehind.pulseGain * pulse) *
    state.k0 *
    state.a *
    input.lineDim;
  if (g <= 0.001) return undefined;
  const R = boxRules.glowBehind.radiusPerMaxSide * Math.max(w0, h0);
  const base = parseHex(input.color);
  const pad = 2;
  return {
    shape: "stamp",
    key: `glow:${w0.toFixed(2)}x${h0.toFixed(2)}:${input.color}`,
    bounds: {
      x: -R - pad,
      y: -R - pad,
      width: 2 * (R + pad),
      height: 2 * (R + pad),
    },
    x: cx,
    y: cy,
    scaleX: state.s,
    scaleY: state.s,
    opacity: g,
    blend: "add",
    clip: opening,
    shapes: cachedDefs(
      `glow:${w0.toFixed(2)}x${h0.toFixed(2)}:${input.color}`,
      () => [
        {
          shape: "ellipse",
          x: -R,
          y: -R,
          width: 2 * R,
          height: 2 * R,
          fill: {
            kind: "radial",
            x0: 0,
            y0: 0,
            r0: 0,
            x1: 0,
            y1: 0,
            r1: R,
            stops: [
              { offset: 0, color: gcol(base, 1), opacity: 1 },
              { offset: 0.55, color: gcol(base, 0.9), opacity: 0.45 },
              { offset: 1, color: gcol(base, 0.8), opacity: 0 },
            ],
          },
        },
      ],
    ),
  };
}

export function boxShapes(input: BoxRenderInput): Shape[] {
  if (input.kind === "plain") {
    const lineWidth = Math.min(input.cell.width, input.cell.height) * 0.05;
    const opacity = input.out * input.lineDim;
    if (opacity <= 0) return [];
    return [
      {
        shape: "rectangle",
        x: input.cell.x + lineWidth,
        y: input.cell.y + lineWidth,
        width: input.cell.width - 2 * lineWidth,
        height: input.cell.height - 2 * lineWidth,
        corner: 2 * lineWidth,
        line: "#ffd34d",
        lineWidth,
        opacity,
      },
    ];
  }

  const state = boxState(input);
  if (!state) return [];
  const { scale, pad, w0, h0, r0, cx, cy } = boxMetrics(input.cell);
  const base = parseHex(input.color);
  const shapes: Shape[] = [];

  if (input.kind === "gilded") {
    const cfg = boxRules.gilded;
    const frameDefs = cachedDefs(
      `gilded:${w0.toFixed(2)}x${h0.toFixed(2)}:${input.color}`,
      () => gildedFrameShapes(-w0 / 2, -h0 / 2, w0, h0, r0, scale, base),
    );
    shapes.push({
      shape: "stamp",
      key: `gilded:${w0.toFixed(2)}x${h0.toFixed(2)}:${input.color}`,
      bounds: {
        x: -w0 / 2 - pad,
        y: -h0 / 2 - pad,
        width: w0 + 2 * pad,
        height: h0 + 2 * pad,
      },
      x: cx,
      y: cy,
      scaleX: state.s,
      scaleY: state.s,
      opacity: state.al,
      shapes: frameDefs,
      ...(state.on < 1
        ? {
            reveal: {
              width: w0,
              height: h0,
              corner: r0,
              inset: (cfg.shadowBlur + cfg.shadowOffsetY + 2) * scale,
              progress: state.on,
            },
          }
        : {}),
    });

    if (state.on >= 1 && input.strength > cfg.runningLight.minStrength) {
      const bw = w0 * state.s;
      const bh = h0 * state.s;
      const br = r0 * state.s;
      const bx = cx - bw / 2;
      const by = cy - bh / 2;
      const scaledPad = pad * state.s;
      const per = roundedRectPerimeter(bw, bh, br);
      const lapShare =
        ((input.now - input.winStart) / cfg.runningLight.lapMs +
          cfg.runningLight.columnOffsetLaps * input.reel) %
        1;
      let lightIn = 1;
      if (input.startedAt !== -Infinity) {
        const closeOffset =
          boxRules.arrivalMs * (1 - Math.cbrt(1 - 1 / cfg.drawOnFactor));
        const t = Math.min(
          1,
          Math.max(
            0,
            (input.now - (input.startedAt + closeOffset)) /
              cfg.runningLight.fadeInMs,
          ),
        );
        lightIn = t * t * (3 - 2 * t);
      }
      if (lightIn > 0.001) {
        shapes.push({
          shape: "rectangle",
          x: bx,
          y: by,
          width: bw,
          height: bh,
          corner: br,
          line: "#ffffff",
          lineWidth: cfg.runningLight.width * scale * state.s,
          lineCap: "round",
          dash: [
            cfg.runningLight.lengthOfOutline * per,
            (1 - cfg.runningLight.lengthOfOutline) * per,
          ],
          dashOffset: -per * lapShare,
          opacity: cfg.runningLight.alpha * state.al * lightIn,
          blend: "add",
          shadow: {
            color: gcol(base, cfg.runningLight.shadowGlow),
            opacity: state.al * lightIn,
            blur: cfg.runningLight.shadowBlur * scale * state.s,
          },
          clip: {
            x: bx - scaledPad,
            y: by - scaledPad,
            width: bw + 2 * scaledPad,
            height: bh + 2 * scaledPad,
          },
        });
      }
    }
    return shapes;
  }

  // corners
  const cfg = boxRules.corners;
  const fullArm = Math.max(
    r0 + 1 * scale,
    cfg.armPerShortSide * Math.min(w0, h0),
  );
  const arm =
    state.on >= 1
      ? fullArm
      : Math.max(
          r0 + 1 * scale,
          cfg.armPerShortSide * Math.min(w0, h0) * state.on,
        );
  const cornerExtent = Math.min(
    w0 + 2 * pad,
    h0 + 2 * pad,
    Math.ceil(pad + fullArm + (cfg.mainWidth * 0.5 + cfg.shadowBlur) * scale),
  );
  const cornerDefs = cachedDefs(
    `corners:${w0.toFixed(2)}x${h0.toFixed(2)}:${input.color}`,
    () =>
      cornersFrameShapes(-w0 / 2, -h0 / 2, w0, h0, r0, fullArm, scale, base),
  );
  for (const region of [
    {
      tag: "tl",
      ox: -w0 / 2,
      oy: -h0 / 2,
      bounds: {
        x: -w0 / 2 - pad,
        y: -h0 / 2 - pad,
        width: cornerExtent,
        height: cornerExtent,
      },
    },
    {
      tag: "tr",
      ox: w0 / 2,
      oy: -h0 / 2,
      bounds: {
        x: w0 / 2 + pad - cornerExtent,
        y: -h0 / 2 - pad,
        width: cornerExtent,
        height: cornerExtent,
      },
    },
    {
      tag: "bl",
      ox: -w0 / 2,
      oy: h0 / 2,
      bounds: {
        x: -w0 / 2 - pad,
        y: h0 / 2 + pad - cornerExtent,
        width: cornerExtent,
        height: cornerExtent,
      },
    },
    {
      tag: "br",
      ox: w0 / 2,
      oy: h0 / 2,
      bounds: {
        x: w0 / 2 + pad - cornerExtent,
        y: h0 / 2 + pad - cornerExtent,
        width: cornerExtent,
        height: cornerExtent,
      },
    },
  ] as const) {
    shapes.push({
      shape: "stamp",
      key: `corners-${region.tag}:${w0.toFixed(2)}x${h0.toFixed(2)}:${input.color}`,
      bounds: region.bounds,
      x: cx,
      y: cy,
      scaleX: state.s,
      scaleY: state.s,
      opacity: state.al,
      shapes: cornerDefs,
      ...(arm < fullArm
        ? {
            reveal: {
              kind: "corner" as const,
              corner: region.tag,
              originX: region.ox,
              originY: region.oy,
              radius: r0,
              arm,
              fullArm,
            },
          }
        : {}),
    });
  }

  if (input.strength > cfg.sheen.minStrength) {
    const phase =
      (((input.now - input.winStart + cfg.sheen.columnPhaseMs * input.reel) %
        cfg.sheen.everyMs) +
        cfg.sheen.everyMs) %
      cfg.sheen.everyMs;
    if (phase < cfg.sheen.durationMs) {
      const u = phase / cfg.sheen.durationMs;
      const bw = w0 * state.s;
      const bh = h0 * state.s;
      const bx = cx - bw / 2;
      const by = cy - bh / 2;
      const clipInset = cfg.sheen.clipInset * scale * state.s;
      const clipX = bx + clipInset;
      const clipY = by + clipInset;
      const clipW = Math.max(0, bw - 2 * clipInset);
      const clipH = Math.max(0, bh - 2 * clipInset);
      const bandW = cfg.sheen.bandWidthPerBox * w0 * state.s;
      const slope = cfg.sheen.slopePerBoxHeight * h0 * state.s;
      const left =
        bx +
        (cfg.sheen.travelStart +
          (cfg.sheen.travelEnd - cfg.sheen.travelStart) * u) *
          bw;
      shapes.push({
        shape: "rectangle",
        x: clipX,
        y: clipY,
        width: clipW,
        height: clipH,
        corner: Math.max(0, r0 * state.s - clipInset),
        fill: {
          kind: "linear",
          x0: left,
          y0: by,
          x1: left + bandW,
          y1: by + slope,
          stops: [
            { offset: 0, color: "#ffffff", opacity: 0 },
            { offset: 0.5, color: "#ffffff", opacity: cfg.sheen.alpha },
            { offset: 1, color: "#ffffff", opacity: 0 },
          ],
        },
        opacity: state.al,
        blend: "add",
      });
    }
  }
  return shapes;
}

function gildedFrameShapes(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  scale: number,
  base: readonly [number, number, number],
): Shape[] {
  const cfg = boxRules.gilded;
  const innerInset = cfg.innerInset * scale;
  const outerOutset = cfg.outerOutset * scale;
  return [
    {
      shape: "rectangle",
      x,
      y,
      width: w,
      height: h,
      corner: r,
      line: bevelGradient(x, y, w, h, base),
      lineWidth: cfg.mainWidth * scale,
      shadow: {
        color: "#000000",
        opacity: cfg.shadowAlpha,
        blur: cfg.shadowBlur * scale,
        offsetY: cfg.shadowOffsetY * scale,
      },
    },
    {
      shape: "rectangle",
      x: x + innerInset,
      y: y + innerInset,
      width: w - 2 * innerInset,
      height: h - 2 * innerInset,
      corner: Math.max(0, r - innerInset),
      line: bevelGradient(
        x + innerInset,
        y + innerInset,
        w - 2 * innerInset,
        h - 2 * innerInset,
        base,
        true,
      ),
      lineWidth: cfg.innerWidth * scale,
    },
    {
      shape: "rectangle",
      x: x - outerOutset,
      y: y - outerOutset,
      width: w + 2 * outerOutset,
      height: h + 2 * outerOutset,
      corner: r + outerOutset,
      line: cfg.outerColor,
      opacity: cfg.outerAlpha,
      lineWidth: cfg.outerWidth * scale,
    },
  ];
}

function cornersFrameShapes(
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  arm: number,
  scale: number,
  base: readonly [number, number, number],
): Shape[] {
  const cfg = boxRules.corners;
  const rivetR = cfg.rivet.radius * scale;
  const rivetInset = cfg.rivet.insetPerCorner * r + cfg.rivet.insetAdd * scale;
  const lightOffset = cfg.rivet.lightOffset * scale;
  const rivets: Shape[] = (
    [
      [x + rivetInset, y + rivetInset],
      [x + w - rivetInset, y + rivetInset],
      [x + w - rivetInset, y + h - rivetInset],
      [x + rivetInset, y + h - rivetInset],
    ] as const
  ).map(([rx, ry]) => ({
    shape: "ellipse",
    x: rx - rivetR,
    y: ry - rivetR,
    width: 2 * rivetR,
    height: 2 * rivetR,
    fill: {
      kind: "radial",
      x0: rx - lightOffset,
      y0: ry - lightOffset,
      r0: 0,
      x1: rx,
      y1: ry,
      r1: rivetR,
      stops: [
        { offset: 0, color: "#fffff5" },
        { offset: 0.5, color: gcol(base, 0.95) },
        { offset: 1, color: gcol(base, 0.35) },
      ],
    },
  }));

  return [
    {
      shape: "corners",
      x,
      y,
      width: w,
      height: h,
      corner: r,
      arm,
      line: bevelGradient(x, y, w, h, base),
      lineWidth: cfg.mainWidth * scale,
      lineCap: "round",
      lineJoin: "round",
      shadow: {
        color: "#000000",
        opacity: cfg.shadowAlpha,
        blur: cfg.shadowBlur * scale,
        offsetY: cfg.shadowOffsetY * scale,
      },
    },
    {
      shape: "corners",
      x,
      y,
      width: w,
      height: h,
      corner: r,
      arm,
      line: cfg.innerColor,
      opacity: cfg.innerAlpha,
      lineWidth: cfg.innerWidth * scale,
      lineCap: "round",
      lineJoin: "round",
    },
    ...rivets,
  ];
}
