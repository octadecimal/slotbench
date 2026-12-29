/**
 * Generates the Starlight Meadow sample game folder for Animatica dev and tests.
 * Uses only Node built-ins and sharp (already in apps/animatica devDependencies).
 * Run: node apps/animatica/sample/generate.mjs
 */
import { createHash } from "node:crypto";
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { MotionDocument } from "@slotbench/motion";

const require = createRequire(join(import.meta.dirname, "../package.json"));
const sharp = require("sharp");

const root = import.meta.dirname;
const sceneDir = join(root, "scene");
const artDir = join(sceneDir, "art");
const assetsDir = join(root, "assets");
const imagesDir = join(assetsDir, "images");

await mkdir(artDir, { recursive: true });
await mkdir(imagesDir, { recursive: true });

// Remove stale motion files so only the current checksummed file exists.
for (const entry of await readdir(sceneDir)) {
  if (/^motion-[0-9a-f]+\.json$/.test(entry)) {
    await rm(join(sceneDir, entry));
  }
}

async function svgToPng(svg, width, height) {
  return sharp(Buffer.from(svg, "utf8"))
    .resize(width, height)
    .png({ compressionLevel: 9 })
    .toBuffer();
}

async function makeSilhouetteMask(pngBuffer, blurSigma) {
  const { data, info } = await sharp(pngBuffer)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const white = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i += 4) {
    white[i] = 255;
    white[i + 1] = 255;
    white[i + 2] = 255;
    white[i + 3] = data[i + 3];
  }
  let img = sharp(white, {
    raw: { width: info.width, height: info.height, channels: 4 },
  });
  if (blurSigma > 0) img = img.blur(blurSigma);
  return img.png({ compressionLevel: 9 }).toBuffer();
}

async function makeSolidGrayMask(width, height, svg) {
  const { data } = await sharp(Buffer.from(svg, "utf8"))
    .resize(width, height)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const gray = Buffer.alloc(width * height * 4);
  for (let i = 0; i < data.length; i += 4) {
    const v = data[i];
    gray[i] = v;
    gray[i + 1] = v;
    gray[i + 2] = v;
    gray[i + 3] = 255;
  }
  return sharp(gray, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9 })
    .toBuffer();
}

const manifestImages = {};
async function savePicture(id, buffer) {
  await writeFile(join(artDir, `${id}.png`), buffer);
  await writeFile(join(imagesDir, `${id}.png`), buffer);
  manifestImages[id] = { levels: [{ file: `images/${id}.png` }] };
}

// ---------- 1. Backgrounds (landscape 1280x720 and portrait 720x1280) ----------
function makeBgSvg(w, h, moonX, moonY, horizonY) {
  const stars = [
    [0.08, 0.14, 2.5],
    [0.18, 0.08, 1.8],
    [0.27, 0.2, 2.2],
    [0.39, 0.09, 1.6],
    [0.52, 0.12, 2.4],
    [0.64, 0.07, 1.8],
    [0.74, 0.18, 2.1],
    [0.88, 0.25, 2.3],
    [0.93, 0.12, 1.7],
    [0.14, 0.34, 1.6],
    [0.83, 0.36, 1.9],
    [0.45, 0.24, 1.5],
  ]
    .map(
      ([fx, fy, r]) =>
        `<circle cx="${(fx * w).toFixed(1)}" cy="${(fy * h).toFixed(1)}" r="${r}" fill="#fff7dc" opacity="0.85"/>`,
    )
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="#141638"/>
        <stop offset="52%" stop-color="#2e295c"/>
        <stop offset="82%" stop-color="#6c4569"/>
        <stop offset="100%" stop-color="#23373b"/>
      </linearGradient>
      <radialGradient id="moonglow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#fff4cc" stop-opacity="0.45"/>
        <stop offset="100%" stop-color="#fff4cc" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="${w}" height="${h}" fill="url(#sky)"/>
    ${stars}
    <circle cx="${moonX}" cy="${moonY}" r="${Math.round(w * 0.11)}" fill="url(#moonglow)"/>
    <circle cx="${moonX}" cy="${moonY}" r="${Math.round(w * 0.038)}" fill="#fff2c2"/>
    <circle cx="${moonX - Math.round(w * 0.015)}" cy="${moonY - Math.round(w * 0.008)}" r="${Math.round(w * 0.034)}" fill="#20214a"/>
    <path d="M0 ${horizonY} Q${w * 0.22} ${horizonY - 85} ${w * 0.48} ${horizonY - 25} T${w} ${horizonY - 10} L${w} ${h} L0 ${h} Z" fill="#252c4e"/>
    <path d="M0 ${horizonY + 50} Q${w * 0.3} ${horizonY - 15} ${w * 0.62} ${horizonY + 35} T${w} ${horizonY + 20} L${w} ${h} L0 ${h} Z" fill="#1b433b"/>
    <path d="M0 ${horizonY + 110} Q${w * 0.4} ${horizonY + 75} ${w} ${horizonY + 100} L${w} ${h} L0 ${h} Z" fill="#15352e"/>
  </svg>`;
}

await savePicture(
  "bg-land-1",
  await svgToPng(makeBgSvg(1280, 720, 1080, 108, 520), 1280, 720),
);
await savePicture(
  "bg-port-1",
  await svgToPng(makeBgSvg(720, 1280, 585, 130, 960), 720, 1280),
);

// ---------- 2. Reel panel, mask, frame, and overlay ----------
// Grid opening in landscape: x=290, y=104, width=680, height=408 (5 cols x 3 rows, 136x136 each)
const panelSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="408" viewBox="0 0 680 408">
  <defs>
    <linearGradient id="pbg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#19132c"/>
      <stop offset="100%" stop-color="#241b3d"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="680" height="408" rx="18" fill="url(#pbg)"/>
  ${[1, 2, 3, 4].map((c) => `<line x1="${c * 136}" y1="12" x2="${c * 136}" y2="396" stroke="#3c2f63" stroke-width="2" opacity="0.65"/>`).join("")}
  ${[1, 2].map((r) => `<line x1="12" y1="${r * 136}" x2="668" y2="${r * 136}" stroke="#3c2f63" stroke-width="2" opacity="0.45"/>`).join("")}
</svg>`;
const panelPng = await svgToPng(panelSvg, 680, 408);
await savePicture("reel-panel-1", panelPng);
await savePicture(
  "reel-panel-mask",
  await makeSolidGrayMask(
    680,
    408,
    `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="408"><rect width="680" height="408" fill="#000"/><rect x="0" y="0" width="680" height="408" rx="18" fill="#fff"/></svg>`,
  ),
);

// Reel clip mask in landscape size (1280x720)
await savePicture(
  "reel-mask",
  await makeSolidGrayMask(
    1280,
    720,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#000"/><rect x="290" y="104" width="680" height="408" rx="16" fill="#fff"/></svg>`,
  ),
);

const overlaySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="680" height="408" viewBox="0 0 680 408">
  <defs>
    <linearGradient id="gloss" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.16"/>
      <stop offset="22%" stop-color="#ffffff" stop-opacity="0.02"/>
      <stop offset="84%" stop-color="#000000" stop-opacity="0"/>
      <stop offset="100%" stop-color="#000000" stop-opacity="0.22"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="680" height="408" rx="16" fill="url(#gloss)"/>
</svg>`;
await savePicture("reel-overlay-1", await svgToPng(overlaySvg, 680, 408));

const frameSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="724" height="452" viewBox="0 0 724 452">
  <defs>
    <linearGradient id="wood" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#c48a46"/>
      <stop offset="50%" stop-color="#8b5526"/>
      <stop offset="100%" stop-color="#5d3516"/>
    </linearGradient>
  </defs>
  <path fill-rule="evenodd" d="M24 0 H700 A24 24 0 0 1 724 24 V428 A24 24 0 0 1 700 452 H24 A24 24 0 0 1 0 428 V24 A24 24 0 0 1 24 0 Z M34 22 A14 14 0 0 0 22 34 V418 A14 14 0 0 0 34 430 H690 A14 14 0 0 0 702 418 V34 A14 14 0 0 0 690 22 Z" fill="url(#wood)"/>
  <rect x="6" y="6" width="712" height="440" rx="20" fill="none" stroke="#ffd87a" stroke-width="4" opacity="0.9"/>
  <rect x="20" y="20" width="684" height="412" rx="15" fill="none" stroke="#45240d" stroke-width="4"/>
  <circle cx="24" cy="24" r="6" fill="#ffe699"/>
  <circle cx="700" cy="24" r="6" fill="#ffe699"/>
  <circle cx="24" cy="428" r="6" fill="#ffe699"/>
  <circle cx="700" cy="428" r="6" fill="#ffe699"/>
</svg>`;
await savePicture("reel-frame-1", await svgToPng(frameSvg, 724, 452));

// ---------- 3. Props: Pip the Fox (animated), Hanging Lantern (animated), Stone Signpost (still) ----------
async function savePropWithEffects(id, png) {
  await savePicture(id, png);
  await savePicture(`${id}-shadow`, await makeSilhouetteMask(png, 4));
  await savePicture(`${id}-glow`, await makeSilhouetteMask(png, 7));
}

const guardianSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="340" viewBox="0 0 240 340">
  <!-- tail -->
  <path d="M168 258 C222 246 232 178 192 162 C172 186 170 224 152 244 Z" fill="#e57a3c" stroke="#7a3414" stroke-width="4"/>
  <path d="M192 162 C216 172 222 194 210 210 C198 196 188 188 180 182 Z" fill="#fff3de"/>
  <!-- legs & boots -->
  <rect x="78" y="266" width="32" height="54" rx="14" fill="#6b3b22"/>
  <rect x="128" y="266" width="32" height="54" rx="14" fill="#6b3b22"/>
  <rect x="70" y="304" width="44" height="22" rx="11" fill="#352a48"/>
  <rect x="124" y="304" width="44" height="22" rx="11" fill="#352a48"/>
  <!-- body & cloak -->
  <path d="M64 176 Q118 148 172 176 L182 276 Q118 294 54 276 Z" fill="#2d7b85" stroke="#18474e" stroke-width="4"/>
  <path d="M90 176 Q118 196 146 176 L150 264 Q118 274 86 264 Z" fill="#f2dfc2"/>
  <circle cx="118" cy="206" r="7" fill="#ffd25e"/>
  <circle cx="118" cy="236" r="7" fill="#ffd25e"/>
  <!-- arms -->
  <path d="M68 188 Q40 224 56 254" stroke="#e57a3c" stroke-width="24" stroke-linecap="round" fill="none"/>
  <path d="M168 188 Q196 224 180 254" stroke="#e57a3c" stroke-width="24" stroke-linecap="round" fill="none"/>
  <!-- ears -->
  <path d="M70 98 L58 34 L106 70 Z" fill="#e57a3c" stroke="#7a3414" stroke-width="4" stroke-linejoin="round"/>
  <path d="M72 86 L67 52 L96 74 Z" fill="#ffd7b5"/>
  <path d="M166 98 L178 34 L130 70 Z" fill="#e57a3c" stroke="#7a3414" stroke-width="4" stroke-linejoin="round"/>
  <path d="M164 86 L169 52 L140 74 Z" fill="#ffd7b5"/>
  <!-- head -->
  <ellipse cx="118" cy="116" rx="58" ry="50" fill="#e57a3c" stroke="#7a3414" stroke-width="4"/>
  <path d="M64 126 Q118 110 172 126 Q158 164 118 166 Q78 164 64 126 Z" fill="#fff3de"/>
  <circle cx="96" cy="112" r="7.5" fill="#231712"/>
  <circle cx="140" cy="112" r="7.5" fill="#231712"/>
  <circle cx="93" cy="109" r="2.5" fill="#ffffff"/>
  <circle cx="137" cy="109" r="2.5" fill="#ffffff"/>
  <ellipse cx="118" cy="130" rx="10" ry="7" fill="#231712"/>
  <path d="M106 142 Q118 152 130 142" stroke="#231712" stroke-width="3.5" fill="none" stroke-linecap="round"/>
  <!-- scarf -->
  <path d="M72 158 Q118 184 164 158 L170 178 Q118 204 66 178 Z" fill="#de6d9d" stroke="#7f2b50" stroke-width="3"/>
</svg>`;
await savePropWithEffects("guardian-1", await svgToPng(guardianSvg, 240, 340));

const lanternSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="220" viewBox="0 0 160 220">
  <defs>
    <radialGradient id="lglow" cx="50%" cy="52%" r="48%">
      <stop offset="0%" stop-color="#fff7c2"/>
      <stop offset="65%" stop-color="#ffb838"/>
      <stop offset="100%" stop-color="#d46b14"/>
    </radialGradient>
  </defs>
  <line x1="80" y1="0" x2="80" y2="54" stroke="#c89e5a" stroke-width="6"/>
  <path d="M48 56 Q80 34 112 56 Z" fill="#5e3a20" stroke="#2d190c" stroke-width="3"/>
  <rect x="44" y="56" width="72" height="106" rx="22" fill="url(#lglow)" stroke="#5e3a20" stroke-width="6"/>
  <line x1="66" y1="58" x2="66" y2="160" stroke="#704524" stroke-width="3" opacity="0.65"/>
  <line x1="94" y1="58" x2="94" y2="160" stroke="#704524" stroke-width="3" opacity="0.65"/>
  <rect x="52" y="160" width="56" height="16" rx="6" fill="#5e3a20"/>
  <path d="M80 176 L72 204 L80 212 L88 204 Z" fill="#de6d9d"/>
</svg>`;
await savePropWithEffects("lantern-1", await svgToPng(lanternSvg, 160, 220));

const signpostSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="170" height="190" viewBox="0 0 170 190">
  <rect x="74" y="42" width="22" height="140" rx="6" fill="#70584c" stroke="#3c2d26" stroke-width="4"/>
  <path d="M18 52 L142 52 L160 76 L142 100 L18 100 Z" fill="#9a8274" stroke="#3c2d26" stroke-width="4" stroke-linejoin="round"/>
  <line x1="36" y1="70" x2="128" y2="70" stroke="#ece2d8" stroke-width="5" stroke-linecap="round"/>
  <line x1="36" y1="84" x2="104" y2="84" stroke="#d5c6ba" stroke-width="4" stroke-linecap="round"/>
  <ellipse cx="85" cy="180" rx="44" ry="8" fill="#17382f" opacity="0.7"/>
</svg>`;
await savePropWithEffects("signpost-1", await svgToPng(signpostSvg, 170, 190));

// ---------- 4. Foreground (with maskId) ----------
const fgSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="120" viewBox="0 0 1280 120">
  <path d="M0 78 Q180 48 360 74 T760 66 T1120 72 T1280 62 L1280 120 L0 120 Z" fill="#112e24"/>
  ${[
    [88, 72, "#ff9ec2"],
    [235, 82, "#ffe08a"],
    [410, 76, "#b9a4ff"],
    [590, 84, "#ff9ec2"],
    [765, 74, "#ffe08a"],
    [945, 82, "#b9a4ff"],
    [1140, 72, "#ff9ec2"],
  ]
    .map(
      ([x, y, c]) =>
        `<g transform="translate(${x} ${y})"><line x1="0" y1="0" x2="0" y2="42" stroke="#2d7a4a" stroke-width="5"/>${[
          0, 72, 144, 216, 288,
        ]
          .map(
            (a) =>
              `<ellipse transform="rotate(${a})" cy="-11" rx="7" ry="11" fill="${c}"/>`,
          )
          .join("")}<circle r="6" fill="#fff6d1"/></g>`,
    )
    .join("")}
</svg>`;
const fgPng = await svgToPng(fgSvg, 1280, 120);
await savePicture("fg-flowers-1", fgPng);
await savePicture(
  "fg-flowers-mask",
  await makeSolidGrayMask(
    1280,
    120,
    `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="120"><rect width="1280" height="120" fill="#fff"/></svg>`,
  ),
);

// ---------- 5. Symbols (128x128 each) + soft shadows ----------
async function saveSymbol(id, svg) {
  const png = await svgToPng(svg, 128, 128);
  await savePicture(`${id}-1`, png);
  const shadow = await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><ellipse cx="64" cy="96" rx="40" ry="14" fill="#07040f" opacity="0.45"/></svg>`,
      "utf8",
    ),
  )
    .blur(5)
    .png({ compressionLevel: 9 })
    .toBuffer();
  await savePicture(`${id}-sh-1`, shadow);
}

await saveSymbol(
  "sym-crown",
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <path d="M20 90 L14 38 L44 62 L64 24 L84 62 L114 38 L108 90 Z" fill="#ffd25e" stroke="#8a4c0b" stroke-width="5" stroke-linejoin="round"/>
    <rect x="20" y="88" width="88" height="16" rx="6" fill="#e59a24" stroke="#8a4c0b" stroke-width="4"/>
    <circle cx="64" cy="70" r="8" fill="#de6d9d"/>
    <circle cx="38" cy="74" r="6" fill="#7fdcf0"/>
    <circle cx="90" cy="74" r="6" fill="#7fdcf0"/>
  </svg>`,
);

await saveSymbol(
  "sym-jar",
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <rect x="30" y="34" width="68" height="72" rx="18" fill="#2c3e6b" stroke="#9ec4ff" stroke-width="4"/>
    <circle cx="64" cy="72" r="22" fill="#ffe680" opacity="0.85"/>
    <circle cx="52" cy="60" r="6" fill="#fffbe0"/>
    <circle cx="76" cy="78" r="5" fill="#fffbe0"/>
    <rect x="38" y="20" width="52" height="16" rx="6" fill="#a8683a" stroke="#5a3318" stroke-width="4"/>
  </svg>`,
);

await saveSymbol(
  "sym-crystal",
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <polygon points="64,14 102,56 64,114 26,56" fill="#a594ff" stroke="#42328c" stroke-width="5" stroke-linejoin="round"/>
    <polygon points="64,14 102,56 64,66" fill="#d3caff"/>
    <polygon points="64,14 26,56 64,66" fill="#826ef2"/>
  </svg>`,
);

await saveSymbol(
  "sym-berry",
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    ${[
      [48, 52],
      [64, 46],
      [80, 52],
      [42, 70],
      [58, 68],
      [74, 68],
      [86, 70],
      [52, 86],
      [64, 88],
      [76, 86],
      [64, 102],
    ]
      .map(
        ([x, y]) =>
          `<circle cx="${x}" cy="${y}" r="13" fill="#d94173" stroke="#7d193d" stroke-width="3"/><circle cx="${x - 3}" cy="${y - 4}" r="3" fill="#ffb8d0"/>`,
      )
      .join("")}
    <path d="M64 38 Q36 40 32 24 Q50 20 58 28 Q56 14 64 8 Q72 14 70 28 Q78 20 96 24 Q92 40 64 38 Z" fill="#4fae5e" stroke="#225e32" stroke-width="3"/>
  </svg>`,
);

await saveSymbol(
  "sym-acorn",
  `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">
    <path d="M36 56 H92 Q94 98 64 112 Q34 98 36 56 Z" fill="#c98544" stroke="#6b3d20" stroke-width="4"/>
    <path d="M50 66 Q50 86 58 96" stroke="#f0be82" stroke-width="6" fill="none" stroke-linecap="round"/>
    <path d="M28 58 Q28 24 64 24 T100 58 Q64 70 28 58 Z" fill="#7a4c28" stroke="#472811" stroke-width="4"/>
    <path d="M64 24 Q64 14 74 10" stroke="#472811" stroke-width="6" fill="none" stroke-linecap="round"/>
  </svg>`,
);

// ---------- 6. Frames clip sheet: 8-frame spinning coin (512x64, 8 columns of 64x64) ----------
const coinWidths = [1, 0.78, 0.44, 0.14, 0.34, 0.7, 0.94, 1];
const coinSheetSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="64" viewBox="0 0 512 64">
  ${coinWidths
    .map((w, i) => {
      const cx = i * 64 + 32;
      const rx = (22 * w + 3).toFixed(1);
      const fill = i > 2 && i < 6 ? "#d98a1c" : "#ffc73a";
      const inner =
        w > 0.35
          ? `<ellipse cx="${cx}" cy="32" rx="${(13 * w).toFixed(1)}" ry="14" fill="#fff2b5" stroke="#b5700f" stroke-width="2"/>`
          : "";
      return `<ellipse cx="${cx}" cy="32" rx="${rx}" ry="24" fill="${fill}" stroke="#8d5208" stroke-width="3"/>${inner}`;
    })
    .join("")}
</svg>`;
await savePicture("coin-spin-sheet", await svgToPng(coinSheetSvg, 512, 64));

// ---------- 7. Helper to build a smooth grid mesh for a single-part rig ----------
function buildGridMesh(width, height, cols, rows, weightFn) {
  const vertices = [];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const x = Number(((c / cols) * width).toFixed(2));
      const y = Number(((r / rows) * height).toFixed(2));
      vertices.push([x, y, weightFn(x, y)]);
    }
  }
  const indices = [];
  const stride = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i0 = r * stride + c;
      const i1 = i0 + 1;
      const i2 = i0 + stride;
      const i3 = i2 + 1;
      indices.push(i0, i1, i3, i0, i3, i2);
    }
  }
  return { vertices, indices };
}

function makeVariant(id, assetId, width, height, pivot, extra = {}) {
  return {
    id,
    assetId,
    sourceId: id,
    crop: {
      source: { width, height },
      region: { x: 0, y: 0, width, height },
      output: { width, height },
    },
    pivot,
    ...extra,
  };
}

const variants = [
  makeVariant("bg-land-1", "meadow-bg", 1280, 720, { x: 640, y: 360 }),
  makeVariant("bg-port-1", "meadow-bg", 720, 1280, { x: 360, y: 640 }),
  makeVariant(
    "reel-panel-1",
    "reel-panel",
    680,
    408,
    { x: 340, y: 204 },
    { maskId: "reel-panel-mask" },
  ),
  makeVariant("reel-overlay-1", "reel-overlay", 680, 408, { x: 340, y: 204 }),
  makeVariant("reel-frame-1", "reel-frame", 724, 452, { x: 362, y: 226 }),
  makeVariant(
    "guardian-1",
    "guardian",
    240,
    340,
    { x: 118, y: 318 },
    { effects: { shadow: "guardian-1-shadow", glow: "guardian-1-glow" } },
  ),
  makeVariant(
    "lantern-1",
    "lantern",
    160,
    220,
    { x: 80, y: 8 },
    { effects: { shadow: "lantern-1-shadow", glow: "lantern-1-glow" } },
  ),
  makeVariant(
    "signpost-1",
    "signpost",
    170,
    190,
    { x: 85, y: 178 },
    { effects: { shadow: "signpost-1-shadow", glow: "signpost-1-glow" } },
  ),
  makeVariant(
    "fg-flowers-1",
    "foreground",
    1280,
    120,
    { x: 640, y: 120 },
    { maskId: "fg-flowers-mask" },
  ),
  makeVariant("sym-crown-1", "sym-crown", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-crown-sh-1", "sym-crown-sh", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-jar-1", "sym-jar", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-jar-sh-1", "sym-jar-sh", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-crystal-1", "sym-crystal", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-crystal-sh-1", "sym-crystal-sh", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-berry-1", "sym-berry", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-berry-sh-1", "sym-berry-sh", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-acorn-1", "sym-acorn", 128, 128, { x: 64, y: 64 }),
  makeVariant("sym-acorn-sh-1", "sym-acorn-sh", 128, 128, { x: 64, y: 64 }),
];
const variantById = Object.fromEntries(variants.map((v) => [v.id, v]));

// ---------- 8. Motion document with all 4 clip kinds ----------
const guardianRig = {
  target: { kind: "element", id: "guardian" },
  variant: variantById["guardian-1"],
  bones: [
    { id: "body", name: "Body", joint: { x: 118, y: 268 } },
    { id: "head", name: "Head", parentId: "body", joint: { x: 118, y: 162 } },
    { id: "tail", name: "Tail", parentId: "body", joint: { x: 162, y: 248 } },
  ],
  parts: [
    {
      id: "whole",
      pictureId: "guardian-1",
      region: { x: 0, y: 0, width: 240, height: 340 },
      mesh: buildGridMesh(240, 340, 6, 8, (x, y) => {
        if (y <= 155) return [["head", 1]];
        if (y <= 185) {
          const h = Number(((185 - y) / 30).toFixed(4));
          const b = Number((1 - h).toFixed(4));
          return h > 0 && b > 0
            ? [
                ["head", h],
                ["body", b],
              ]
            : h > 0
              ? [["head", 1]]
              : [["body", 1]];
        }
        if (x >= 175 && y <= 270) {
          const t = Number(Math.min(1, (x - 165) / 45).toFixed(4));
          const b = Number((1 - t).toFixed(4));
          return t > 0 && b > 0
            ? [
                ["tail", t],
                ["body", b],
              ]
            : t > 0
              ? [["tail", 1]]
              : [["body", 1]];
        }
        return [["body", 1]];
      }),
    },
  ],
};

const lanternRig = {
  target: { kind: "element", id: "lantern" },
  variant: variantById["lantern-1"],
  bones: [{ id: "hang", name: "Lantern", joint: { x: 80, y: 8 } }],
  parts: [
    {
      id: "whole",
      pictureId: "lantern-1",
      region: { x: 0, y: 0, width: 160, height: 220 },
      mesh: buildGridMesh(160, 220, 4, 5, () => [["hang", 1]]),
    },
  ],
};

function makeSymbolRig(symId, variantId) {
  return {
    target: { kind: "symbol", id: symId },
    variant: variantById[variantId],
    bones: [{ id: "root", name: "Whole", joint: { x: 64, y: 64 } }],
    parts: [
      {
        id: "whole",
        pictureId: variantId,
        region: { x: 0, y: 0, width: 128, height: 128 },
        mesh: buildGridMesh(128, 128, 4, 4, () => [["root", 1]]),
      },
    ],
  };
}

const motion = {
  schemaVersion: 1,
  rigs: [
    guardianRig,
    lanternRig,
    makeSymbolRig("crown", "sym-crown-1"),
    makeSymbolRig("jar", "sym-jar-1"),
    makeSymbolRig("crystal", "sym-crystal-1"),
  ],
  clips: [
    {
      kind: "movement",
      id: "guardian-idle",
      name: "idle",
      target: { kind: "element", id: "guardian" },
      length: 2800,
      strength: 1,
      hold: 0,
      easing: "even",
      loop: { start: 0, end: 2800 },
      bones: [
        {
          boneId: "body",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 0.5, pose: [0, -2, 0.015, 0.99, 1.02] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
        },
        {
          boneId: "head",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 0.35, pose: [0, -2, 0.055, 1, 1] },
            { at: 0.72, pose: [0, 1, -0.045, 1, 1] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
        },
        {
          boneId: "tail",
          keys: [
            { at: 0, pose: [0, 0, -0.08, 1, 1] },
            { at: 0.5, pose: [0, 0, 0.14, 1, 1] },
            { at: 1, pose: [0, 0, -0.08, 1, 1] },
          ],
        },
      ],
    },
    {
      kind: "movement",
      id: "guardian-cheer",
      name: "cheer",
      target: { kind: "element", id: "guardian" },
      length: 1400,
      strength: 1,
      hold: 0,
      easing: "bouncy",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.25, pose: [0, -24, -0.05, 0.96, 1.06] },
        { at: 0.55, pose: [0, 0, 0.04, 1.04, 0.95] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
      bones: [
        {
          boneId: "head",
          keys: [
            { at: 0, pose: [0, 0, 0, 1, 1] },
            { at: 0.4, pose: [0, -4, 0.12, 1, 1] },
            { at: 1, pose: [0, 0, 0, 1, 1] },
          ],
        },
      ],
    },
    {
      kind: "movement",
      id: "lantern-idle",
      name: "idle",
      target: { kind: "element", id: "lantern" },
      length: 3400,
      strength: 1,
      hold: 0,
      easing: "even",
      loop: { start: 0, end: 3400 },
      bones: [
        {
          boneId: "hang",
          keys: [
            { at: 0, pose: [0, 0, -0.085, 1, 1] },
            { at: 0.5, pose: [0, 0, 0.085, 1, 1] },
            { at: 1, pose: [0, 0, -0.085, 1, 1] },
          ],
        },
      ],
    },
    {
      kind: "movement",
      id: "crown-idle",
      name: "idle",
      target: { kind: "symbol", id: "crown" },
      length: 2200,
      strength: 1,
      hold: 0,
      easing: "soft",
      loop: { start: 0, end: 2200 },
      whole: [
        { at: 0, pose: [0, 0, -0.05, 1, 1] },
        { at: 0.5, pose: [0, -5, 0.05, 1.04, 1.04] },
        { at: 1, pose: [0, 0, -0.05, 1, 1] },
      ],
      bones: [],
    },
    {
      kind: "movement",
      id: "crown-win",
      name: "win",
      target: { kind: "symbol", id: "crown" },
      length: 1000,
      strength: 1,
      hold: 0,
      easing: "bouncy",
      whole: [
        { at: 0, pose: [0, 0, 0, 1, 1] },
        { at: 0.45, pose: [0, -14, 0.14, 1.15, 1.15] },
        { at: 1, pose: [0, 0, 0, 1, 1] },
      ],
      bones: [],
    },
    {
      kind: "movement",
      id: "jar-idle",
      name: "idle",
      target: { kind: "symbol", id: "jar" },
      length: 2600,
      strength: 1,
      hold: 0,
      easing: "soft",
      loop: { start: 0, end: 2600 },
      whole: [
        { at: 0, pose: [0, 0, 0.04, 0.98, 1.02] },
        { at: 0.5, pose: [0, -4, -0.04, 1.04, 0.97] },
        { at: 1, pose: [0, 0, 0.04, 0.98, 1.02] },
      ],
      bones: [],
    },
    {
      kind: "movement",
      id: "crystal-idle",
      name: "idle",
      target: { kind: "symbol", id: "crystal" },
      length: 3000,
      strength: 1,
      hold: 0,
      easing: "soft",
      loop: { start: 0, end: 3000 },
      whole: [
        { at: 0, pose: [0, 0, -0.04, 1, 1] },
        { at: 0.5, pose: [0, -4, 0.04, 1.05, 1.05] },
        { at: 1, pose: [0, 0, -0.04, 1, 1] },
      ],
      bones: [],
    },
    {
      kind: "effect",
      id: "scene-fireflies",
      name: "idle",
      place: { kind: "screen" },
      length: null,
      recipe: {
        kind: "particles",
        emission: { kind: "stream", rate: 6 },
        life: [2800, 4800],
        speed: [12, 34],
        angle: [-2.4, -0.7],
        drag: 0.15,
        gravity: -4,
        spin: [-0.8, 0.8],
        spread: [1100, 560],
        size: [
          [0, 6],
          [0.4, 14],
          [1, 5],
        ],
        opacity: [
          [0, 0],
          [0.25, 0.85],
          [0.75, 0.7],
          [1, 0],
        ],
        color: [
          [0, 0xfff4b0],
          [0.6, 0xffd25e],
          [1, 0xff9ec2],
        ],
        sprite: { kind: "shape", shape: "star" },
      },
    },
    {
      kind: "effect",
      id: "frame-sheen",
      name: "sheen",
      place: { kind: "element", id: "reel-frame" },
      length: 4200,
      recipe: {
        kind: "sheen",
        angle: 0.35,
        width: 0.18,
        color: 0xfff0c2,
        opacity: 0.55,
        period: 4200,
      },
    },
    {
      kind: "frames",
      id: "coin-spin",
      name: "coin spin",
      place: { kind: "reel", column: 2, row: 1 },
      length: 800,
      sheet: "coin-spin-sheet",
      count: 8,
      columns: 8,
      fps: 12,
      repeat: true,
    },
    {
      kind: "sequence",
      id: "big-win",
      name: "big win",
      length: 2600,
      blocks: [
        {
          id: "b-crown",
          clipId: "crown-win",
          start: 0,
          length: 1000,
          place: { kind: "reel", column: 2, row: 1 },
        },
        {
          id: "b-guardian",
          clipId: "guardian-cheer",
          start: 200,
          length: 1400,
        },
        {
          id: "b-coins",
          clipId: "coin-spin",
          start: 400,
          length: 1600,
        },
        {
          id: "b-sheen",
          clipId: "frame-sheen",
          start: 100,
          length: 2200,
        },
      ],
      markers: [
        { name: "impact", at: 400 },
        { name: "settle", at: 2200 },
      ],
    },
  ],
};

const parsedMotion = MotionDocument.parse(motion);
const motionCompact = JSON.stringify(parsedMotion);
const motionSha = createHash("sha256")
  .update(motionCompact, "utf8")
  .digest("hex");
const motionFile = `motion-${motionSha.slice(0, 8)}.json`;
await writeFile(
  join(sceneDir, motionFile),
  `${JSON.stringify(parsedMotion, null, 2)}\n`,
  "utf8",
);

// ---------- 9. BuiltScene JSON ----------
const p = (x, y, extra = {}) => ({
  position: { x, y },
  scaleX: 1,
  scaleY: 1,
  rotation: 0,
  visible: true,
  opacity: 1,
  ...extra,
});

const scene = {
  projectId: "starlight-meadow",
  sceneId: "starlight-meadow",
  state: "built",
  schemaVersion: 1,
  revisionId: "1",
  hierarchy: {
    roots: [
      "foreground",
      "guardian",
      "lantern",
      "signpost",
      "reels-group",
      "meadow-bg",
    ],
    elements: [
      {
        id: "foreground",
        name: "Meadow flowers",
        kind: "foreground",
        assetId: "foreground",
        variantId: "fg-flowers-1",
      },
      {
        id: "guardian",
        name: "Pip the fox",
        kind: "prop",
        assetId: "guardian",
        variantId: "guardian-1",
        children: ["guardian-art", "guardian-glow", "guardian-shadow"],
      },
      { id: "guardian-art", name: "artwork", kind: "artwork" },
      { id: "guardian-glow", name: "glow", kind: "glow", tint: "#ffd25e" },
      {
        id: "guardian-shadow",
        name: "shadow",
        kind: "shadow",
        tint: "#080614",
      },
      {
        id: "lantern",
        name: "Hanging lantern",
        kind: "prop",
        assetId: "lantern",
        variantId: "lantern-1",
        children: ["lantern-art", "lantern-glow", "lantern-shadow"],
      },
      { id: "lantern-art", name: "artwork", kind: "artwork" },
      { id: "lantern-glow", name: "glow", kind: "glow", tint: "#ffc857" },
      { id: "lantern-shadow", name: "shadow", kind: "shadow", tint: "#090612" },
      {
        id: "signpost",
        name: "Stone signpost",
        kind: "prop",
        assetId: "signpost",
        variantId: "signpost-1",
        children: ["signpost-art", "signpost-glow", "signpost-shadow"],
      },
      { id: "signpost-art", name: "artwork", kind: "artwork" },
      { id: "signpost-glow", name: "glow", kind: "glow", tint: "#ffffff" },
      {
        id: "signpost-shadow",
        name: "shadow",
        kind: "shadow",
        tint: "#090612",
      },
      {
        id: "reels-group",
        name: "Reels",
        kind: "group",
        children: ["reel-frame", "reel-overlay", "reel-cells", "reel-panel"],
      },
      {
        id: "reel-frame",
        name: "Reel frame",
        kind: "frame",
        assetId: "reel-frame",
        variantId: "reel-frame-1",
      },
      {
        id: "reel-overlay",
        name: "Reel glass",
        kind: "overlay",
        assetId: "reel-overlay",
        variantId: "reel-overlay-1",
      },
      { id: "reel-cells", name: "Cells", kind: "reels" },
      {
        id: "reel-panel",
        name: "Reel panel",
        kind: "panel",
        assetId: "reel-panel",
        variantId: "reel-panel-1",
      },
      {
        id: "meadow-bg",
        name: "Night meadow",
        kind: "background",
        assetId: "meadow-bg",
        variantId: "bg-land-1",
      },
    ],
  },
  layouts: {
    landscape: {
      size: { width: 1280, height: 720 },
      safeArea: { x: 0, y: 0, width: 1280, height: 720 },
      placements: {
        foreground: p(640, 720),
        guardian: p(1124, 650),
        "guardian-art": p(0, 0),
        "guardian-glow": p(0, 0, { visible: true, opacity: 0.22 }),
        "guardian-shadow": p(4, 10, { visible: true, opacity: 0.42 }),
        lantern: p(142, 0),
        "lantern-art": p(0, 0),
        "lantern-glow": p(0, 0, { visible: true, opacity: 0.42 }),
        "lantern-shadow": p(6, 10, { visible: true, opacity: 0.25 }),
        signpost: p(144, 646),
        "signpost-art": p(0, 0),
        "signpost-glow": p(0, 0, { visible: false, opacity: 0 }),
        "signpost-shadow": p(4, 8, { visible: true, opacity: 0.35 }),
        "reels-group": p(0, 0),
        "reel-frame": p(630, 308),
        "reel-overlay": p(630, 308),
        "reel-cells": p(0, 0),
        "reel-panel": p(630, 308),
        "meadow-bg": p(640, 360),
      },
    },
    portrait: {
      size: { width: 720, height: 1280 },
      safeArea: { x: 0, y: 0, width: 720, height: 1280 },
      pictures: { "meadow-bg": "bg-port-1" },
      placements: {
        foreground: p(360, 1280, { scaleX: 0.65, scaleY: 0.85 }),
        guardian: p(526, 1170, { scaleX: 1.08, scaleY: 1.08 }),
        "guardian-art": p(0, 0),
        "guardian-glow": p(0, 0, { visible: true, opacity: 0.22 }),
        "guardian-shadow": p(4, 10, { visible: true, opacity: 0.42 }),
        lantern: p(150, 0, { scaleX: 1.05, scaleY: 1.05 }),
        "lantern-art": p(0, 0),
        "lantern-glow": p(0, 0, { visible: true, opacity: 0.42 }),
        "lantern-shadow": p(6, 10, { visible: true, opacity: 0.25 }),
        signpost: p(144, 1120, { visible: false }),
        "signpost-art": p(0, 0),
        "signpost-glow": p(0, 0, { visible: false, opacity: 0 }),
        "signpost-shadow": p(4, 8, { visible: false, opacity: 0.35 }),
        "reels-group": p(-217.5, 290, { scaleX: 0.916667, scaleY: 0.916667 }),
        "reel-frame": p(630, 308),
        "reel-overlay": p(630, 308),
        "reel-cells": p(0, 0),
        "reel-panel": p(630, 308),
        "meadow-bg": p(360, 640),
      },
    },
  },
  grid: {
    opening: { x: 290, y: 104, width: 680, height: 408 },
    columns: 5,
    rows: 3,
    symbols: [
      "acorn",
      "jar",
      "crown",
      "crystal",
      "berry",
      "crown",
      "crown",
      "crown",
      "jar",
      "crystal",
      "berry",
      "crystal",
      "acorn",
      "crown",
      "jar",
    ],
    maskId: "reel-mask",
    symbolScale: 0.86,
  },
  variants,
  symbols: [
    {
      id: "crown",
      name: "Golden crown",
      assetId: "sym-crown",
      variantId: "sym-crown-1",
      shadow: { assetId: "sym-crown-sh", variantId: "sym-crown-sh-1" },
    },
    {
      id: "jar",
      name: "Firefly jar",
      assetId: "sym-jar",
      variantId: "sym-jar-1",
      shadow: { assetId: "sym-jar-sh", variantId: "sym-jar-sh-1" },
    },
    {
      id: "crystal",
      name: "Star crystal",
      assetId: "sym-crystal",
      variantId: "sym-crystal-1",
      shadow: { assetId: "sym-crystal-sh", variantId: "sym-crystal-sh-1" },
    },
    {
      id: "berry",
      name: "Night berry",
      assetId: "sym-berry",
      variantId: "sym-berry-1",
      shadow: { assetId: "sym-berry-sh", variantId: "sym-berry-sh-1" },
    },
    {
      id: "acorn",
      name: "Oak acorn",
      assetId: "sym-acorn",
      variantId: "sym-acorn-1",
      shadow: { assetId: "sym-acorn-sh", variantId: "sym-acorn-sh-1" },
    },
  ],
  animation: {
    motion: motionSha,
    pictures: ["coin-spin-sheet"],
    fitted: [
      { target: { kind: "element", id: "guardian" }, variant: "guardian-1" },
      { target: { kind: "element", id: "lantern" }, variant: "lantern-1" },
      { target: { kind: "symbol", id: "crown" }, variant: "sym-crown-1" },
      { target: { kind: "symbol", id: "jar" }, variant: "sym-jar-1" },
      { target: { kind: "symbol", id: "crystal" }, variant: "sym-crystal-1" },
    ],
  },
};

await writeFile(
  join(sceneDir, "scene.json"),
  `${JSON.stringify(scene, null, 2)}\n`,
  "utf8",
);
await writeFile(
  join(assetsDir, "manifest.json"),
  `${JSON.stringify({ images: manifestImages, sounds: {} }, null, 2)}\n`,
  "utf8",
);
await writeFile(
  join(root, "game.json"),
  `${JSON.stringify({ id: "starlight-meadow", title: "Starlight Meadow" }, null, 2)}\n`,
  "utf8",
);

console.log(
  `Generated Starlight Meadow sample (${motionFile}, sha=${motionSha})`,
);
