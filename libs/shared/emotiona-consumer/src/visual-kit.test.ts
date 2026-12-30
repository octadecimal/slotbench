import { resolveObjectURL } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MAX_ASSET_BYTES,
  MAX_GAME_ASSETS,
  MAX_GAME_ASSET_BYTES,
  MAX_VISUAL_KIT_MANIFEST_BYTES,
  assetToDataUri,
  crc32Ieee,
  createVisualKitObjectUrls,
  encodeCanonicalJsonLine,
  encodeUtf8,
  parseVisualKitManifest,
  themeKitCssVars,
  validateCanonicalSvg,
  validatePng,
  validateWebp,
  type JsonObject,
  type VisualKitAsset,
} from "./index.js";
import { checkAssetEvidence } from "./visual-kit.js";

type Chunk = readonly [tag: string, data: readonly number[]];

function concat(...parts: readonly (readonly number[] | Uint8Array)[]) {
  return Uint8Array.from(parts.flatMap((part) => [...part]));
}

function uint32(value: number, littleEndian = false): number[] {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, littleEndian);
  return [...bytes];
}

// --- PNG ---------------------------------------------------------------------

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(...chunks: readonly Chunk[]): Uint8Array {
  return concat(
    PNG_SIGNATURE,
    ...chunks.map(([tag, data]) => {
      const body = concat(encodeUtf8(tag), data);
      return concat(uint32(data.length), body, uint32(crc32Ieee(body)));
    }),
  );
}

function ihdr(width = 16, height = 8, bitDepth = 8, colorType = 6): Chunk {
  return [
    "IHDR",
    [...uint32(width), ...uint32(height), bitDepth, colorType, 0, 0, 0],
  ];
}

const IDAT: Chunk = ["IDAT", [1, 2, 3]];
const IEND: Chunk = ["IEND", []];
const PLTE: Chunk = ["PLTE", [0, 0, 0, 255, 255, 255]];

describe("PNG validator", () => {
  it("matches the published CRC-32 check value", () => {
    expect(crc32Ieee(encodeUtf8("123456789"))).toBe(0xcbf43926);
  });

  it.each([
    ["truecolor", png(ihdr(), IDAT, IEND)],
    ["indexed color", png(ihdr(16, 8, 1, 3), PLTE, IDAT, IEND)],
    ["ancillary chunks", png(ihdr(), ["tEXt", [65]], IDAT, IDAT, IEND)],
  ])("accepts %s", (_name, bytes) => {
    expect(validatePng(bytes)).toEqual({ width: 16, height: 8 });
  });

  it.each([
    ["empty input", new Uint8Array(), /empty/],
    ["oversized input", new Uint8Array(MAX_ASSET_BYTES + 1), /exceeds/],
    ["bad signature", png(ihdr(), IDAT, IEND).fill(0, 0, 1), /signature/],
    [
      "trailing polyglot",
      concat(png(ihdr(), IDAT, IEND), encodeUtf8("<script>")),
      /trailing bytes/,
    ],
    ["APNG", png(ihdr(), ["acTL", []], IDAT, IEND), /animated/],
    ["APNG fcTL", png(ihdr(), ["fcTL", [0]], IDAT, IEND), /animated/],
    ["APNG fdAT", png(ihdr(), IDAT, ["fdAT", [0]], IEND), /animated/],
    [
      "non-empty IEND",
      png(ihdr(), IDAT, ["IEND", [0]]),
      /IEND chunk must have length 0/,
    ],
    ["unknown critical chunk", png(ihdr(), ["ABCD", []], IDAT, IEND), /crit/],
    ["missing IHDR", png(IDAT, IEND), /IHDR/],
    ["missing IDAT", png(ihdr(), IEND), /IDAT/],
    ["empty IDAT", png(ihdr(), ["IDAT", []], IEND), /IDAT/],
    ["missing IEND", png(ihdr(), IDAT), /IEND/],
    ["split IDAT", png(ihdr(), IDAT, ["tIME", []], IDAT, IEND), /contiguous/],
    ["missing palette", png(ihdr(16, 8, 1, 3), IDAT, IEND), /PLTE/],
    ["late palette", png(ihdr(), IDAT, PLTE, IEND), /PLTE/],
    ["grayscale palette", png(ihdr(16, 8, 8, 0), PLTE, IDAT, IEND), /PLTE/],
    ["invalid color type", png(ihdr(16, 8, 8, 5), IDAT, IEND), /color_type/],
    ["zero width", png(ihdr(0), IDAT, IEND), /dimensions/],
    ["oversized height", png(ihdr(16, 1025), IDAT, IEND), /dimensions/],
  ])("rejects %s", (_name, bytes, message) => {
    expect(() => validatePng(bytes)).toThrow(message);
  });

  it("rejects a corrupted CRC", () => {
    const bytes = png(ihdr(), IDAT, IEND);
    bytes[bytes.length - 1]! ^= 1;
    expect(() => validatePng(bytes)).toThrow(/CRC-32/);
  });
});

// --- WebP --------------------------------------------------------------------

function webp(...chunks: readonly Chunk[]): Uint8Array {
  const body = concat(
    encodeUtf8("WEBP"),
    ...chunks.map(([tag, data]) =>
      concat(
        encodeUtf8(tag),
        uint32(data.length, true),
        data,
        data.length % 2 === 1 ? [0] : [],
      ),
    ),
  );
  return concat(encodeUtf8("RIFF"), uint32(body.length, true), body);
}

function vp8(width = 16, height = 8): Chunk {
  return [
    "VP8 ",
    [
      ...[0x10, 0, 0, 0x9d, 0x01, 0x2a],
      ...[width & 0xff, width >> 8, height & 0xff, height >> 8],
    ],
  ];
}

function vp8l(width = 16, height = 8, version = 0): Chunk {
  const bits = (width - 1) | ((height - 1) << 14) | (version << 29);
  return ["VP8L", [0x2f, ...uint32(bits >>> 0, true), 0]];
}

function vp8x(flags = 0, width = 16, height = 8): Chunk {
  return [
    "VP8X",
    [
      ...[flags, 0, 0, 0],
      ...uint32(width - 1, true).slice(0, 3),
      ...uint32(height - 1, true).slice(0, 3),
    ],
  ];
}

const ALPH: Chunk = ["ALPH", [0, 1]];
const ALPHA_FLAG = 0x10;

describe("WebP validator", () => {
  it.each([
    ["lossy VP8", webp(vp8())],
    [
      "minimal VP8 keyframe control",
      webp(["VP8 ", [0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a, 16, 0, 8, 0]]),
    ],
    ["lossless VP8L", webp(vp8l())],
    ["extended VP8", webp(vp8x(), vp8())],
    ["extended VP8 with alpha", webp(vp8x(ALPHA_FLAG), ALPH, vp8())],
    ["extended VP8L with alpha", webp(vp8x(ALPHA_FLAG), vp8l())],
  ])("accepts %s", (_name, bytes) => {
    expect(validateWebp(bytes)).toEqual({ width: 16, height: 8 });
  });

  it.each([
    ["animation flag", webp(vp8x(0x02), vp8()), /animat/],
    ["ANIM chunk", webp(vp8x(), ["ANIM", []], vp8()), /animat/],
    ["ANMF chunk", webp(vp8x(), ["ANMF", []], vp8()), /animat/],
    ["ALPH with VP8L", webp(vp8x(ALPHA_FLAG), ALPH, vp8l()), /ALPH/],
    ["ALPH without the flag", webp(vp8x(), ALPH, vp8()), /alpha flag/],
    ["alpha flag without ALPH", webp(vp8x(ALPHA_FLAG), vp8()), /ALPH/],
    [
      "ALPH after VP8 bitstream",
      webp(vp8x(ALPHA_FLAG), vp8(), ALPH),
      /ALPH chunk must precede VP8 bitstream/,
    ],
    [
      "non-adjacent ALPH before VP8",
      webp(vp8x(ALPHA_FLAG), ALPH, ["EXIF", []], vp8()),
      /ALPH chunk must immediately precede VP8 chunk/,
    ],
    ["reserved flag bits", webp(vp8x(0x01), vp8()), /reserved/],
    ["canvas mismatch", webp(vp8x(0, 17), vp8()), /do not match/],
    ["two bitstreams", webp(vp8x(), vp8(), vp8l()), /multiple/],
    ["no bitstream", webp(vp8x()), /missing VP8/],
    ["extra chunk after VP8", webp(vp8(), ["EXIF", []]), /only one chunk/],
    [
      "VP8 non-keyframe",
      webp(["VP8 ", [0x11, 0, 0, 0x9d, 0x01, 0x2a, 16, 0, 8, 0]]),
      /not a keyframe/,
    ],
    [
      "VP8 first partition overrun",
      webp(["VP8 ", [0x20, 0, 0, 0x9d, 0x01, 0x2a, 16, 0, 8, 0]]),
      /first partition exceeds chunk length/,
    ],
    [
      "VP8 corrupted start code",
      webp(["VP8 ", [0x10, 0, 0, 0x9d, 0x01, 0x2b, 16, 0, 8, 0]]),
      /start code/,
    ],
    ["unsupported VP8L version", webp(vp8l(16, 8, 1)), /version/],
    ["oversized width", webp(vp8(1025)), /dimensions/],
    ["trailing bytes", concat(webp(vp8()), [0]), /RIFF size/],
    ["wrong container", encodeUtf8("RIFFxxxxWAVE"), /header/],
  ])("rejects %s", (_name, bytes, message) => {
    expect(() => validateWebp(bytes)).toThrow(message);
  });

  it("rejects odd-sized WebP chunks with non-zero or missing alignment padding", () => {
    const nonZeroPad = webp(["VP8 ", [...vp8()[1], 0]]);
    nonZeroPad[nonZeroPad.length - 1] = 1;
    expect(() => validateWebp(nonZeroPad)).toThrow(
      /alignment padding byte must be zero/,
    );

    const oddBody = concat(
      encodeUtf8("WEBP"),
      encodeUtf8("VP8 "),
      uint32(11, true),
      vp8()[1],
      [0],
    );
    const missingPad = concat(
      encodeUtf8("RIFF"),
      uint32(oddBody.length, true),
      oddBody,
    );
    expect(() => validateWebp(missingPad)).toThrow(
      /missing even-alignment padding byte/,
    );
  });
});

// --- SVG ---------------------------------------------------------------------

const XMLNS = "http://www.w3.org/2000/svg";

/** Canonical root around `body`, which must itself be canonical. */
function svg(body: string): string {
  return `<svg height="24" viewBox="0 0 24 24" width="24" xmlns="${XMLNS}">${body}</svg>`;
}

function check(text: string) {
  return validateCanonicalSvg(encodeUtf8(text));
}

describe("canonical SVG validator", () => {
  it.each([
    ["shape", svg('<path d="M12 2 22 12z" fill="#72e0d1"/>')],
    [
      "gradient, clip path, and mask",
      svg(
        '<defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient><clipPath id="c"><circle r="4"/></clipPath><mask id="m"><rect height="2" width="2"/></mask></defs><g clip-path="url(#c)" mask="url(#m)"><rect fill="url(#g)" height="5" width="5"/></g>',
      ),
    ],
    [
      "compact arc flags and transforms",
      svg('<path d="M0 0a1 1 0 01 5 5" transform="scale(2), rotate(1,2,3)"/>'),
    ],
  ])("accepts %s", (_name, text) => {
    expect(check(text)).toEqual({ width: 24, height: 24 });
  });

  // Values as Rust formats them: `{}` up to 32 characters, then `{:e}`.
  it.each(["-1.5 0.25 10 3", "0.0000001 0 1 1", "1e-31 0 1 1"])(
    "accepts the canonical viewBox %s",
    (viewBox) => {
      const text = `<svg height="1" viewBox="${viewBox}" width="1" xmlns="${XMLNS}"/>`;
      expect(check(text)).toEqual({ width: 1, height: 1 });
    },
  );

  it.each([
    ["byte order mark", `\ufeff${svg("<g/>")}`],
    ["XML declaration", `<?xml version="1.0"?>${svg("<g/>")}`],
    ["comment", svg("<!-- note --><g/>")],
    ["doctype", `<!DOCTYPE svg>${svg("<g/>")}`],
    ["CDATA", svg("<![CDATA[x]]>")],
    ["metadata element", svg("<title>Gem</title>")],
    ["text content", svg("<g>text</g>")],
    ["whitespace between elements", svg("<g/> <g/>")],
    ["trailing newline", `${svg("<g/>")}\n`],
    ["unsorted attributes", svg('<rect width="1" height="1"/>')],
    ["single quotes", svg("<rect height='1'/>")],
    ["unneeded entity", svg('<rect fill="&#x72;ed"/>')],
    ["untrimmed value", svg('<rect fill=" red"/>')],
    ["expanded empty element", svg("<g></g>")],
    [
      "noncanonical viewBox number",
      svg("<g/>").replace("0 0 24 24", "0 0 24.0 24"),
    ],
    ["missing width", svg("<g/>").replace(' width="24"', "")],
    ["missing xmlns", svg("<g/>").replace(` xmlns="${XMLNS}"`, "")],
  ])("rejects noncanonical input: %s", (_name, text) => {
    expect(() => check(text)).toThrow(/invalid SVG artwork/);
  });

  it.each([
    ["<script>", svg("<script>alert(1)</script>")],
    ["<foreignObject>", svg("<foreignObject/>")],
    ["<use>", svg('<use href="#a"/>')],
    ["nested <svg>", svg("<svg/>")],
    ["onload", svg("<g/>").replace("<svg ", '<svg onload="alert(1)" ')],
    ["ONCLICK", svg('<rect ONCLICK="alert(1)"/>')],
    ["style", svg('<rect style="fill:red"/>')],
    ["href", svg('<g href="#a"/>')],
    ["namespaced attribute", svg('<g xlink:href="#a"/>')],
    ["external paint", svg('<rect fill="url(http://evil.example/a)"/>')],
    ["split script URI", svg('<rect fill="java script:alert(1)"/>')],
    ["control reference", svg('<rect fill="&#9;red"/>')],
    ["surrogate reference", svg('<rect id="a&#xD800;"/>')],
    ["Kelvin sign in a color name", svg('<rect fill="blac\u212a"/>')],
    ["stop outside a gradient", svg('<stop offset="0"/>')],
    ["duplicate id", svg('<g id="a"/><g id="a"/>')],
    ["unresolved reference", svg('<rect fill="url(#a)"/>')],
    ["wrong reference kind", svg('<clipPath id="c"/><rect fill="url(#c)"/>')],
    ["self-cyclic clipPath", svg('<clipPath clip-path="url(#a)" id="a"/>')],
    [
      "mutually cyclic clipPaths",
      svg(
        '<clipPath id="a"><g clip-path="url(#b)"/></clipPath><clipPath id="b"><g clip-path="url(#a)"/></clipPath>',
      ),
    ],
    ["path without a move", svg('<path d="L1 1"/>')],
    ["negative arc radius", svg('<path d="M0 0A-1 1 0 0 1 5 5"/>')],
    ["odd point count", svg('<polygon points="0 0 1"/>')],
    ["unknown transform", svg('<g transform="expression(1)"/>')],
    ["trailing transform comma", svg('<g transform="scale(1) ,"/>')],
    ["rgb channel above 255", svg('<rect fill="rgb(256,0,0)"/>')],
    ["oversized root", svg("<g/>").replace('width="24"', 'width="1025"')],
    ["17 levels", svg("<g>".repeat(15) + "<g/>" + "</g>".repeat(15))],
    ["513 elements", svg("<g/>".repeat(512))],
  ])("rejects unsafe or invalid content: %s", (_name, text) => {
    expect(() => check(text)).toThrow(/invalid SVG artwork|dimensions/);
  });

  it("accepts the nesting and element limits themselves", () => {
    check(svg("<g>".repeat(14) + "<g/>" + "</g>".repeat(14)));
    check(svg("<g/>".repeat(511)));
  });

  it("rejects invalid UTF-8", () => {
    expect(() => validateCanonicalSvg(Uint8Array.of(0x3c, 0xff))).toThrow(
      /UTF-8/,
    );
  });

  // Quadratic matching would take minutes and fail through the test timeout.
  it.each([
    ["transform", (run: string) => `translate(1)${run}!`],
    ["stroke-dasharray", (run: string) => `1${run}!`],
    ["d", (run: string) => `M0 0${run}!`],
  ])("rejects a long whitespace run in %s quickly", (name, value) => {
    const text = svg(`<path ${name}="${value(" ".repeat(250_000))}"/>`);
    expect(() => check(text)).toThrow(/invalid SVG artwork/);
  });
});

// --- Manifest ----------------------------------------------------------------

const ASSET_ID = "ab".repeat(32);

function assetRef(overrides: JsonObject = {}): JsonObject {
  return {
    assetId: ASSET_ID,
    path: `assets/${ASSET_ID}.png`,
    mimeType: "image/png",
    width: 16,
    height: 16,
    ...overrides,
  };
}

const PALETTE = {
  cabinetBg: "#000001",
  cabinetBorder: "#000002",
  reelBg: "#000003",
  cellBg: "#000004",
  cellBorder: "#000005",
  accentColor: "#000006",
  winGlowColor: "#000007",
  featureAccentColor: "#000008",
};

const THEME_KIT = {
  presetId: "custom",
  palette: PALETTE,
  symbolFrame: "pill",
  badgeStyle: "glass",
  defaultArtworkFit: "contain",
};

function manifest(overrides: JsonObject = {}): JsonObject {
  return { version: 1, themeKit: THEME_KIT, symbols: [], ...overrides };
}

function withSymbol(overrides: JsonObject): JsonObject {
  return manifest({ symbols: [{ id: "A", name: "Ace", ...overrides }] });
}

function parse(value: JsonObject) {
  return parseVisualKitManifest(encodeCanonicalJsonLine(value));
}

describe("visual-kit.json parser", () => {
  it("returns every field and leaves absent optional fields out", () => {
    const value = manifest({
      logo: assetRef(),
      symbols: [
        { id: "-A", name: "Dash" },
        {
          id: "_GEM.1",
          name: "😀".repeat(120),
          color: "#aabbcc",
          icon: "◆",
          artwork: assetRef({ fit: "cover" }),
        },
      ],
    });
    expect(parse(value)).toStrictEqual(value);
  });

  it.each([
    ["unknown field", manifest({ extra: 1 })],
    ["unsupported version", manifest({ version: 2 })],
    ["null logo", manifest({ logo: null })],
    ["null color", withSymbol({ color: null })],
    ["null icon", withSymbol({ icon: null })],
    ["null artwork", withSymbol({ artwork: null })],
    ["null fit", withSymbol({ artwork: assetRef({ fit: null }) })],
    ["uppercase color", withSymbol({ color: "#AABBCC" })],
    [
      "short palette color",
      manifest({
        themeKit: { ...THEME_KIT, palette: { ...PALETTE, reelBg: "#fff" } },
      }),
    ],
    [
      "unknown preset",
      manifest({ themeKit: { ...THEME_KIT, presetId: "neon" } }),
    ],
    ["invalid symbol ID", withSymbol({ id: "a b" })],
    ["empty symbol ID", withSymbol({ id: "" })],
    ["65-character symbol ID", withSymbol({ id: "A".repeat(65) })],
    ["blank name", withSymbol({ name: "\u0085\u00a0" })],
    ["control in name", withSymbol({ name: "a\u0000" })],
    ["121-character name", withSymbol({ name: "😀".repeat(121) })],
    ["65-character icon", withSymbol({ icon: "a".repeat(65) })],
    [
      "duplicate symbols",
      manifest({
        symbols: [
          { id: "A", name: "A" },
          { id: "A", name: "A" },
        ],
      }),
    ],
    [
      "unsorted symbols",
      manifest({
        symbols: [
          { id: "B", name: "B" },
          { id: "A", name: "A" },
        ],
      }),
    ],
    ["uppercase asset ID", manifest({ logo: assetRef({ assetId: "AB" }) })],
    [
      "path traversal",
      manifest({ logo: assetRef({ path: `assets/../${ASSET_ID}.png` }) }),
    ],
    [
      "extension that disagrees with the MIME type",
      manifest({ logo: assetRef({ mimeType: "image/webp" }) }),
    ],
    [
      "unsupported MIME type",
      manifest({ logo: assetRef({ mimeType: "image/gif" }) }),
    ],
    ["zero width", manifest({ logo: assetRef({ width: 0 }) })],
    ["oversized height", manifest({ logo: assetRef({ height: 1025 }) })],
  ])("rejects %s", (_name, value) => {
    expect(() => parse(value)).toThrow();
  });

  it("requires canonical bytes", () => {
    const canonical = encodeCanonicalJsonLine(manifest());
    parseVisualKitManifest(canonical);
    const bom = [0xef, 0xbb, 0xbf];
    for (const bytes of [
      canonical.subarray(0, -1),
      concat(canonical, [0x0a]),
      concat(bom, canonical),
      encodeUtf8(`${JSON.stringify(manifest())}\n`),
      new Uint8Array(MAX_VISUAL_KIT_MANIFEST_BYTES + 1),
    ]) {
      expect(() => parseVisualKitManifest(bytes)).toThrow();
    }
  });
});

describe("listed asset bounds", () => {
  const file = (index: number, bytes = 1) => {
    const sha256 = index.toString(16).padStart(64, "0");
    return { path: `assets/${sha256}.svg`, bytes, sha256 };
  };
  const files = (count: number, bytes?: number) =>
    Array.from({ length: count }, (_, index) => file(index, bytes));

  it("accepts exactly the count and total size limits", () => {
    checkAssetEvidence(files(MAX_GAME_ASSETS));
    checkAssetEvidence(files(16, MAX_GAME_ASSET_BYTES / 16));
  });

  it.each([
    ["too many assets", files(MAX_GAME_ASSETS + 1), /too many/],
    ["too many bytes", files(17, MAX_GAME_ASSET_BYTES / 16), /total size/],
    ["unsorted assets", [file(2), file(1)], /sorted/],
    ["duplicate assets", [file(1), file(1)], /unique/],
    [
      "unknown extension",
      [{ ...file(1), path: `assets/${file(1).sha256}.gif` }],
      /digest/,
    ],
    ["another file", [{ ...file(1), path: "notes.txt" }], /digest/],
    ["hash mismatch", [{ ...file(1), sha256: file(2).sha256 }], /digest/],
  ])("rejects %s", (_name, listed, message) => {
    expect(() => {
      checkAssetEvidence(listed);
    }).toThrow(message);
  });
});

// --- Rendering helpers -------------------------------------------------------

function kitAsset(id: string, bytes: Uint8Array): VisualKitAsset {
  return {
    assetId: id,
    path: `assets/${id}.png`,
    mimeType: "image/png",
    width: 1,
    height: 1,
    bytes,
  };
}

describe("rendering helpers", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("encodes a data URI for assets longer than one chunk", () => {
    const bytes = Uint8Array.from({ length: 20_001 }, (_, i) => i % 256);
    expect(assetToDataUri({ mimeType: "image/webp", bytes })).toBe(
      `data:image/webp;base64,${Buffer.from(bytes).toString("base64")}`,
    );
  });

  it("creates one blob URL per asset and revokes each once", async () => {
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");
    // A subarray proves that only the asset's own bytes reach the blob.
    const backing = Uint8Array.of(9, 1, 2, 9);
    const { urls, revoke } = createVisualKitObjectUrls({
      assets: new Map([
        ["a", kitAsset("a", backing.subarray(1, 3))],
        ["b", kitAsset("b", Uint8Array.of(3))],
      ]),
    });
    expect([...urls.keys()]).toEqual(["a", "b"]);
    const blob = resolveObjectURL(urls.get("a")!)!;
    expect(blob.type).toBe("image/png");
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
      Uint8Array.of(1, 2),
    );

    revoke();
    revoke();
    expect(revokeObjectURL.mock.calls.map(([url]) => url)).toEqual([
      ...urls.values(),
    ]);
    expect(resolveObjectURL(urls.get("a")!)).toBeUndefined();
  });

  it("releases earlier URLs when a later one fails", () => {
    vi.spyOn(URL, "createObjectURL")
      .mockReturnValueOnce("blob:first")
      .mockImplementationOnce(() => {
        throw new Error("no more URLs");
      });
    const revokeObjectURL = vi.spyOn(URL, "revokeObjectURL");
    const assets = new Map(
      ["a", "b"].map((id) => [id, kitAsset(id, Uint8Array.of(1))]),
    );
    expect(() => createVisualKitObjectUrls({ assets })).toThrow("no more URLs");
    expect(revokeObjectURL.mock.calls).toEqual([["blob:first"]]);
  });

  it("maps the palette to Studio's custom property names", () => {
    expect(themeKitCssVars(parse(manifest()).themeKit)).toEqual({
      "--tk-cabinet-bg": "#000001",
      "--tk-cabinet-border": "#000002",
      "--tk-reel-bg": "#000003",
      "--tk-cell-bg": "#000004",
      "--tk-cell-border": "#000005",
      "--tk-accent": "#000006",
      "--tk-win-glow": "#000007",
      "--tk-feature-accent": "#000008",
    });
  });
});
