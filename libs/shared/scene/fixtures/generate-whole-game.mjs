import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const here = dirname(fileURLToPath(import.meta.url));
const outImages = join(here, "whole-game");
mkdirSync(outImages, { recursive: true });

// Deterministic CRC32 for PNG chunks.
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}
function encodePng(width, height, pixel) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    const row = y * (width * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixel(x, y);
      const i = row + 1 + x * 4;
      raw[i] = r;
      raw[i + 1] = g;
      raw[i + 2] = b;
      raw[i + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const imageMap = {};
function writePng(id, file, width, height, pixel) {
  imageMap[id] = `whole-game/${file}`;
  writeFileSync(join(outImages, file), encodePng(width, height, pixel));
}

// 1. Backgrounds (landscape 320x180, portrait 180x320, bonus landscape 320x180)
writePng("bg-land-1", "bg-landscape.png", 320, 180, (x, y) => {
  const margin = x < 20 || x >= 300 || y < 10 || y >= 170;
  return margin ? [18, 28, 42, 255] : [32 + (y >> 2), 54 + (x >> 3), 92, 255];
});
writePng("bg-port-1", "bg-portrait.png", 180, 320, (x, y) => {
  const margin = x < 10 || x >= 170 || y < 20 || y >= 300;
  return margin ? [18, 28, 42, 255] : [36 + (x >> 2), 52 + (y >> 3), 96, 255];
});
writePng("bg-bonus-1", "bg-bonus.png", 320, 180, (x, y) => {
  const margin = x < 20 || x >= 300 || y < 10 || y >= 170;
  return margin ? [44, 18, 36, 255] : [96 + (y >> 2), 38 + (x >> 3), 78, 255];
});

// 2. Nine-window reel mask (320x180) and overlay (150x108)
const opening = { x: 64, y: 34, width: 150, height: 108 };
const cellW = opening.width / 3;
const cellH = opening.height / 3;
function nineWindowMask(x, y) {
  const rx = x - opening.x;
  const ry = y - opening.y;
  if (rx < 0 || ry < 0 || rx >= opening.width || ry >= opening.height) return 0;
  const lx = rx % cellW;
  const ly = ry % cellH;
  const dx = Math.min(lx - 3, cellW - 4 - lx);
  const dy = Math.min(ly - 3, cellH - 4 - ly);
  const d = Math.min(dx, dy);
  if (d < 0) return 0;
  if (d === 0) return 85;
  if (d === 1) return 170;
  return 255;
}
writePng("wg-reel-mask", "reel-mask.png", 320, 180, (x, y) => {
  const v = nineWindowMask(x, y);
  return [v, v, v, 255];
});
writePng("overlay-1", "overlay.png", opening.width, opening.height, (x, y) => {
  if (x < 2 || x >= opening.width - 2 || y < 2 || y >= opening.height - 2) {
    return [0, 0, 0, 0];
  }
  const lx = x % cellW;
  const ly = y % cellH;
  const edge = lx < 6 || lx >= cellW - 6 || ly < 6 || ly >= cellH - 6;
  return edge ? [10, 12, 20, 160] : [0, 0, 0, 0];
});

// 3. Frame (166x124) & Frame shadow (176x132)
writePng("frame-1", "frame.png", 166, 124, (x, y) => {
  if (x < 2 || x >= 164 || y < 2 || y >= 122) return [0, 0, 0, 0];
  const inner = x >= 8 && x < 158 && y >= 8 && y < 116;
  if (inner) return [0, 0, 0, 0];
  const border = x < 4 || x >= 162 || y < 4 || y >= 120;
  return border ? [230, 190, 90, 255] : [140, 82, 34, 255];
});
writePng("frame-shadow-1", "frame-shadow.png", 176, 132, (x, y) => {
  if (x < 2 || x >= 174 || y < 2 || y >= 130) return [0, 0, 0, 0];
  const inner = x >= 14 && x < 162 && y >= 14 && y < 118;
  return inner ? [0, 0, 0, 0] : [0, 0, 0, 140];
});

// 4. Host prop (44x72) + landscape shadow (56x28) + portrait shadow (40x48) + bonus portrait shadow (40x48)
writePng("host-1", "host.png", 44, 72, (x, y) => {
  if (x < 2 || x >= 42 || y < 2 || y >= 70) return [0, 0, 0, 0];
  const dx = x - 22;
  const dy = y - 22;
  if (dx * dx + dy * dy <= 14 * 14) return [240, 195, 150, 255];
  if (y >= 34 && x >= 8 && x < 36) return [45, 135, 175, 255];
  return [0, 0, 0, 0];
});
writePng("host-shadow-land-1", "host-shadow-land.png", 56, 28, (x, y) => {
  if (x < 2 || x >= 54 || y < 2 || y >= 26) return [0, 0, 0, 0];
  const dx = (x - 27.5) / 25;
  const dy = (y - 13.5) / 11;
  return dx * dx + dy * dy <= 1 ? [12, 16, 24, 170] : [0, 0, 0, 0];
});
writePng("host-shadow-port-1", "host-shadow-port.png", 40, 48, (x, y) => {
  if (x < 2 || x >= 38 || y < 2 || y >= 46) return [0, 0, 0, 0];
  const dx = (x - 19.5) / 17;
  const dy = (y - 23.5) / 21;
  return dx * dx + dy * dy <= 1 ? [16, 12, 28, 185] : [0, 0, 0, 0];
});
writePng(
  "host-shadow-port-bonus-1",
  "host-shadow-port-bonus.png",
  40,
  48,
  (x, y) => {
    if (x < 2 || x >= 38 || y < 2 || y >= 46) return [0, 0, 0, 0];
    const dx = (x - 19.5) / 17;
    const dy = (y - 23.5) / 21;
    return dx * dx + dy * dy <= 1 ? [48, 14, 36, 190] : [0, 0, 0, 0];
  },
);

// 5. Logo prop (96x28, no shadow, no glow)
writePng("logo-1", "logo.png", 96, 28, (x, y) => {
  if (x < 2 || x >= 94 || y < 2 || y >= 26) return [0, 0, 0, 0];
  const border = x < 4 || x >= 92 || y < 4 || y >= 24;
  return border ? [255, 224, 128, 255] : [180, 44, 64, 255];
});

// 6. Spin prop (36x36, today's form with mask + shadow + glow)
function inCircle(x, y, cx, cy, r) {
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}
writePng("spin-1", "spin.png", 36, 36, (x, y) =>
  inCircle(x, y, 17.5, 17.5, 14) ? [60, 195, 110, 255] : [0, 0, 0, 0],
);
writePng("spin-mask", "spin-mask.png", 36, 36, (x, y) =>
  inCircle(x, y, 17.5, 17.5, 14) ? [255, 255, 255, 255] : [0, 0, 0, 255],
);
writePng("spin-shadow-1", "spin-shadow.png", 36, 36, (x, y) =>
  inCircle(x, y, 17.5, 17.5, 15) ? [255, 255, 255, 180] : [0, 0, 0, 0],
);
writePng("spin-glow-1", "spin-glow.png", 36, 36, (x, y) =>
  inCircle(x, y, 17.5, 17.5, 15) ? [255, 255, 255, 140] : [0, 0, 0, 0],
);

// 7. Four symbols + shadows (clear borders, one with dot, one non-square, one huge, one not in grid)
writePng("sym-dot-1", "sym-dot.png", 48, 48, (x, y) =>
  inCircle(x, y, 24, 24, 20)
    ? inCircle(x, y, 24, 24, 17)
      ? [230, 80, 70, 255]
      : [255, 230, 140, 255]
    : [0, 0, 0, 0],
);
writePng("sym-dot-bonus-1", "sym-dot-bonus.png", 48, 48, (x, y) =>
  inCircle(x, y, 24, 24, 20) ? [250, 200, 50, 255] : [0, 0, 0, 0],
);
writePng("sym-dot-sh-1", "sym-dot-shadow.png", 48, 48, (x, y) =>
  inCircle(x, y, 23.5, 23.5, 21) ? [0, 0, 0, 140] : [0, 0, 0, 0],
);

writePng("sym-tall-1", "sym-tall.png", 32, 64, (x, y) => {
  if (x < 3 || x >= 29 || y < 3 || y >= 61) return [0, 0, 0, 0];
  const border = x < 5 || x >= 27 || y < 5 || y >= 59;
  return border ? [210, 240, 255, 255] : [55, 155, 225, 255];
});
writePng("sym-tall-sh-1", "sym-tall-shadow.png", 40, 68, (x, y) =>
  x >= 2 && x < 38 && y >= 2 && y < 66 ? [0, 0, 0, 130] : [0, 0, 0, 0],
);

writePng("sym-big-1", "sym-big.png", 120, 120, (x, y) =>
  inCircle(x, y, 60, 60, 56)
    ? inCircle(x, y, 60, 60, 50)
      ? [165, 85, 220, 255]
      : [245, 215, 255, 255]
    : [0, 0, 0, 0],
);
writePng("sym-big-sh-1", "sym-big-shadow.png", 140, 140, (x, y) =>
  inCircle(x, y, 70, 70, 66) ? [0, 0, 0, 150] : [0, 0, 0, 0],
);

writePng("sym-scatter-1", "sym-scatter.png", 48, 48, (x, y) => {
  const d = Math.abs(x - 24) + Math.abs(y - 24);
  if (d > 20) return [0, 0, 0, 0];
  return d > 17 ? [255, 255, 255, 255] : [255, 200, 40, 255];
});
writePng("sym-scatter-sh-1", "sym-scatter-shadow.png", 56, 56, (x, y) => {
  const d = Math.abs(x - 28) + Math.abs(y - 28);
  return d <= 24 ? [0, 0, 0, 140] : [0, 0, 0, 0];
});

const place = (x, y, scaleX = 1, scaleY = 1) => ({
  position: { x, y },
  scaleX,
  scaleY,
  rotation: 0,
  visible: true,
  opacity: 1,
});

const variant = (id, assetId, width, height, px, py, extra = {}) => ({
  id,
  assetId,
  sourceId: id,
  crop: {
    source: { width, height },
    region: { x: 0, y: 0, width, height },
    output: { width, height },
  },
  pivot: { x: px, y: py },
  ...extra,
});

const wholeGame = {
  projectId: "whole-game",
  sceneId: "whole-game",
  state: "built",
  schemaVersion: 1,
  revisionId: "wg-1",
  hierarchy: {
    roots: ["logo", "host", "spin", "reels-group", "bg"],
    elements: [
      {
        id: "logo",
        name: "Logo",
        kind: "prop",
        assetId: "logo",
        variantId: "logo-1",
        children: ["logo-art"],
      },
      { id: "logo-art", name: "Logo artwork", kind: "artwork" },
      {
        id: "host",
        name: "Host",
        kind: "prop",
        assetId: "host",
        variantId: "host-1",
        children: ["host-art", "host-shadow"],
      },
      { id: "host-art", name: "Host artwork", kind: "artwork" },
      {
        id: "host-shadow",
        name: "Host shadow",
        kind: "shadow",
        tint: "#ffffff",
        assetId: "host-shadow",
        variantId: "host-shadow-land-1",
      },
      {
        id: "spin",
        name: "Spin button",
        kind: "prop",
        assetId: "spin",
        variantId: "spin-1",
        children: ["spin-art", "spin-glow", "spin-shadow"],
      },
      { id: "spin-art", name: "Spin artwork", kind: "artwork" },
      { id: "spin-glow", name: "Spin glow", kind: "glow", tint: "#ffd070" },
      {
        id: "spin-shadow",
        name: "Spin shadow",
        kind: "shadow",
        tint: "#081018",
      },
      {
        id: "reels-group",
        name: "Reels group",
        kind: "group",
        children: ["frame", "overlay", "reels", "frame-shadow"],
      },
      {
        id: "frame",
        name: "Frame",
        kind: "frame",
        assetId: "frame",
        variantId: "frame-1",
      },
      {
        id: "overlay",
        name: "Cell overlay",
        kind: "overlay",
        assetId: "overlay",
        variantId: "overlay-1",
      },
      { id: "reels", name: "Reels", kind: "reels" },
      {
        id: "frame-shadow",
        name: "Frame shadow",
        kind: "shadow",
        tint: "#101820",
        assetId: "frame-shadow",
        variantId: "frame-shadow-1",
        castBy: "frame",
      },
      {
        id: "bg",
        name: "Background",
        kind: "background",
        assetId: "bg",
        variantId: "bg-land-1",
      },
    ],
  },
  layouts: {
    landscape: {
      size: { width: 320, height: 180 },
      safeArea: { x: 20, y: 10, width: 280, height: 160 },
      placements: {
        logo: place(139, 14),
        "logo-art": place(0, 0),
        host: place(250, 128),
        "host-art": place(0, 0),
        "host-shadow": place(4, 2),
        spin: place(258, 136),
        "spin-art": place(0, 0),
        "spin-glow": place(0, 0),
        "spin-shadow": place(2, 3),
        "reels-group": place(0, 0),
        frame: place(119, 78),
        overlay: place(119, 78),
        reels: place(0, 0),
        "frame-shadow": place(123, 82),
        bg: place(140, 80),
      },
    },
    portrait: {
      size: { width: 180, height: 320 },
      safeArea: { x: 10, y: 20, width: 160, height: 280 },
      placements: {
        logo: place(80, 24),
        "logo-art": place(0, 0),
        host: place(38, 250),
        "host-art": place(0, 0),
        "host-shadow": place(-4, 6),
        spin: place(122, 248),
        "spin-art": place(0, 0),
        "spin-glow": place(0, 0),
        "spin-shadow": place(2, 3),
        "reels-group": place(-27.1, 54, 0.9, 0.9),
        frame: place(119, 78),
        overlay: place(119, 78),
        reels: place(0, 0),
        "frame-shadow": place(123, 82),
        bg: place(80, 140),
      },
      pictures: {
        bg: "bg-port-1",
        "host-shadow": "host-shadow-port-1",
      },
    },
  },
  grid: {
    opening,
    columns: 3,
    rows: 3,
    symbols: [
      "sym.dot",
      "sym_tall",
      "sym-big",
      "sym_tall",
      "sym-big",
      "sym.dot",
      "sym-big",
      "sym.dot",
      "sym_tall",
    ],
    maskId: "wg-reel-mask",
    symbolScale: 0.85,
  },
  variants: [
    variant("bg-land-1", "bg", 320, 180, 160, 90),
    variant("bg-port-1", "bg", 180, 320, 90, 160),
    variant("bg-bonus-1", "bg", 320, 180, 160, 90),
    variant("frame-1", "frame", 166, 124, 83, 62),
    variant("frame-shadow-1", "frame-shadow", 176, 132, 88, 66),
    variant("overlay-1", "overlay", 150, 108, 75, 54),
    variant("host-1", "host", 44, 72, 22, 68),
    variant("host-shadow-land-1", "host-shadow", 56, 28, 28, 14),
    variant("host-shadow-port-1", "host-shadow", 40, 48, 16, 24),
    variant("host-shadow-port-bonus-1", "host-shadow", 40, 48, 16, 24),
    variant("logo-1", "logo", 96, 28, 48, 14),
    variant("spin-1", "spin", 36, 36, 18, 18, {
      maskId: "spin-mask",
      effects: { shadow: "spin-shadow-1", glow: "spin-glow-1" },
    }),
    variant("sym-dot-1", "sym-dot", 48, 48, 24, 24),
    variant("sym-dot-bonus-1", "sym-dot", 48, 48, 24, 24),
    variant("sym-dot-sh-1", "sym-dot-sh", 48, 48, 24, 24),
    variant("sym-tall-1", "sym-tall", 32, 64, 16, 32),
    variant("sym-tall-sh-1", "sym-tall-sh", 40, 68, 20, 34),
    variant("sym-big-1", "sym-big", 120, 120, 60, 60),
    variant("sym-big-sh-1", "sym-big-sh", 140, 140, 52, 68),
    variant("sym-scatter-1", "sym-scatter", 48, 48, 24, 24),
    variant("sym-scatter-sh-1", "sym-scatter-sh", 56, 56, 28, 28),
  ],
  symbols: [
    {
      id: "sym.dot",
      name: "Dot emblem",
      assetId: "sym-dot",
      variantId: "sym-dot-1",
      shadow: { assetId: "sym-dot-sh", variantId: "sym-dot-sh-1" },
    },
    {
      id: "sym_tall",
      name: "Tall gem",
      assetId: "sym-tall",
      variantId: "sym-tall-1",
      shadow: { assetId: "sym-tall-sh", variantId: "sym-tall-sh-1" },
      scale: 0.9,
    },
    {
      id: "sym-big",
      name: "Big orb",
      assetId: "sym-big",
      variantId: "sym-big-1",
      shadow: { assetId: "sym-big-sh", variantId: "sym-big-sh-1" },
      scale: 1.3,
    },
    {
      id: "sym_scatter",
      name: "Scatter star",
      assetId: "sym-scatter",
      variantId: "sym-scatter-1",
      shadow: { assetId: "sym-scatter-sh", variantId: "sym-scatter-sh-1" },
    },
  ],
  looks: [
    {
      id: "bonus",
      name: "Bonus",
      pictures: { bg: "bg-bonus-1" },
      portraitPictures: { "host-shadow": "host-shadow-port-bonus-1" },
      tints: { bg: "#b0c8ff", frame: "#ffd080", reels: "#ffe8b0" },
      symbols: [
        { id: "sym.dot", variantId: "sym-dot-bonus-1" },
        { id: "sym_tall", tint: "#80d0ff" },
      ],
    },
  ],
  animation: {
    motion: "a".repeat(64),
    pictures: ["bg-land-1", "host-1"],
    fitted: [
      { target: { kind: "element", id: "host" }, variant: "host-1" },
      {
        target: { kind: "symbol", id: "sym.dot" },
        look: "bonus",
        variant: "sym-dot-bonus-1",
      },
    ],
  },
};

function formatJson(value, indent = 0) {
  if (Array.isArray(value)) {
    const inline = `[${value.map((item) => JSON.stringify(item)).join(", ")}]`;
    if (
      value.every((item) => typeof item !== "object" || item === null) &&
      indent + inline.length <= 80
    ) {
      return inline;
    }
    const pad = " ".repeat(indent + 2);
    const close = " ".repeat(indent);
    return `[\n${value.map((item) => `${pad}${formatJson(item, indent + 2)}`).join(",\n")}\n${close}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    const inline = `{ ${entries.map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(", ")} }`;
    if (
      entries.every(([, v]) => typeof v !== "object" || v === null) &&
      indent + inline.length <= 80
    ) {
      return inline;
    }
    const pad = " ".repeat(indent + 2);
    const close = " ".repeat(indent);
    return `{\n${entries.map(([k, v]) => `${pad}${JSON.stringify(k)}: ${formatJson(v, indent + 2)}`).join(",\n")}\n${close}}`;
  }
  return JSON.stringify(value);
}

writeFileSync(join(here, "whole-game.json"), formatJson(wholeGame) + "\n");
writeFileSync(
  join(here, "whole-game-images.json"),
  formatJson(imageMap) + "\n",
);
