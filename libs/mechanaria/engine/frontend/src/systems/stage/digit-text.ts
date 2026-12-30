import {
  CanvasTextMetrics,
  Container,
  ImageSource,
  Rectangle,
  Sprite,
  TextStyle,
  Texture,
} from "pixi.js";

const atlasResolution = 2;
const glyphPadX = 3;
const glyphPadTop = 0;
const glyphPadBottom = 0;
const digitRe = /\p{Nd}/u;
const rtlRe = /[\u0590-\u08FF\u200F\u202B\u202E\u2067]/u;

interface GlyphEntry {
  readonly token: string;
  readonly advance: number;
  readonly left: number;
  readonly texture: Texture | undefined;
}

interface ParsedAmount {
  readonly prefix: string;
  readonly numeric: readonly string[];
  readonly suffixSpace: string;
  readonly suffixBody: string;
  readonly rtl: boolean;
}

const leadingSpaceRe = /^([\s\u00a0]+)(.*)$/su;

/** Splits a formatted money string into prefix affix, individual numeric chars, and suffix affix. */
export function parseAmountTokens(words: string): ParsedAmount {
  const chars = [...words];
  let firstDigit = -1;
  let lastDigit = -1;
  for (let i = 0; i < chars.length; i++) {
    if (digitRe.test(chars[i]!)) {
      if (firstDigit < 0) firstDigit = i;
      lastDigit = i;
    }
  }
  const rtl = rtlRe.test(words);
  if (firstDigit < 0) {
    return {
      prefix: words,
      numeric: [],
      suffixSpace: "",
      suffixBody: "",
      rtl,
    };
  }
  const rawSuffix = chars.slice(lastDigit + 1).join("");
  const match = leadingSpaceRe.exec(rawSuffix);
  return {
    prefix: chars.slice(0, firstDigit).join(""),
    numeric: chars.slice(firstDigit, lastDigit + 1),
    suffixSpace: match ? match[1]! : "",
    suffixBody: match ? match[2]! : rawSuffix,
    rtl,
  };
}

/** Returns all 10 digits (0..9) in the same Unicode decimal numbering system as `digitChar`. */
function decimalDigitsFor(digitChar: string): readonly string[] {
  const cp = digitChar.codePointAt(0);
  if (cp === undefined) {
    return ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
  }
  // Every Unicode decimal digit block (Nd) is a contiguous 10-codepoint range aligned to its zero.
  let zero = 0x30;
  if (cp >= 0x30 && cp <= 0x39) zero = 0x30;
  else if (cp >= 0x0660 && cp <= 0x0669) zero = 0x0660;
  else if (cp >= 0x06f0 && cp <= 0x06f9) zero = 0x06f0;
  else if (cp >= 0x0966 && cp <= 0x096f) zero = 0x0966;
  else {
    return ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"];
  }
  return Array.from({ length: 10 }, (_, i) => String.fromCodePoint(zero + i));
}

function isInvisibleToken(token: string): boolean {
  return (
    token.replace(/[\s\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "") === ""
  );
}

/**
 * Probes Canvas2D BiDi layout once for an RTL currency string to determine whether the
 * trailing currency affix renders visually to the left or right of the numeric digits.
 */
function probeRtlSuffixOnLeft(
  font: string,
  prefix: string,
  suffixSpace: string,
  suffixBody: string,
): boolean {
  if (typeof document === "undefined" || isInvisibleToken(suffixBody)) {
    return false;
  }
  const suffix = `${suffixSpace}${suffixBody}`;
  const probe = document.createElement("canvas");
  probe.width = 400;
  probe.height = 48;
  const ctx = probe.getContext("2d", { willReadFrequently: true });
  if (!ctx) return false;
  ctx.font = font;
  ctx.fillStyle = "#ffffff";
  ctx.textBaseline = "top";
  const measureInkLeft = (text: string) => {
    ctx.clearRect(0, 0, probe.width, probe.height);
    ctx.fillText(text, 20, 4);
    const data = ctx.getImageData(0, 0, probe.width, probe.height).data;
    for (let x = 0; x < probe.width; x++) {
      for (let y = 0; y < probe.height; y++) {
        if (data[(y * probe.width + x) * 4 + 3]! > 20) return x;
      }
    }
    return 0;
  };
  const leftShort = measureInkLeft(`${prefix}1${suffix}`);
  ctx.clearRect(0, 0, probe.width, probe.height);
  ctx.fillText(`${prefix}111${suffix}`, 20, 4);
  const aLeft = ctx.getImageData(leftShort, 0, 18, probe.height).data;
  ctx.clearRect(0, 0, probe.width, probe.height);
  ctx.fillText(`${prefix}888${suffix}`, 20, 4);
  const bLeft = ctx.getImageData(leftShort, 0, 18, probe.height).data;
  let digitChangedAtLeft = 0;
  for (let i = 3; i < aLeft.length; i += 4) {
    if (Math.abs(aLeft[i]! - bLeft[i]!) > 30) digitChangedAtLeft++;
  }
  return digitChangedAtLeft === 0;
}

export interface DigitTextLayer {
  readonly container: Container;
  readonly style: TextStyle;
  readonly write: (words: string) => void;
  readonly prepare: (sample: string) => void;
  readonly size: () => { readonly width: number; readonly height: number };
  readonly textures: () => readonly Texture[];
  readonly destroy: () => void;
}

/**
 * Draws formatted currency amounts from one pre-baked glyph atlas (resolution 2) so
 * count-up steps create and upload zero GPU textures while matching Pixi Text's font,
 * weight, kerning, width, height, and vertical alignment.
 */
export function createDigitText(options: {
  readonly size: number;
  readonly color: string;
  readonly side: number;
  readonly onTextureBuilt?: (textures: readonly Texture[]) => void;
}): DigitTextLayer {
  const { size, color, side, onTextureBuilt } = options;
  const style = new TextStyle({
    fontFamily: "system-ui, sans-serif",
    fontWeight: "bold",
    fontSize: size,
    fill: color,
  });
  const fontFamily = Array.isArray(style.fontFamily)
    ? style.fontFamily.join(", ")
    : style.fontFamily;
  const fontString = `${style.fontWeight} ${style.fontSize}px ${fontFamily}`;

  const container = new Container();
  container.visible = false;
  const inner = new Container();
  container.addChild(inner);

  const pool: Sprite[] = [];
  const knownTokens = new Set<string>();
  const glyphs = new Map<string, GlyphEntry>();
  const kerning = new Map<string, number>();
  const rtlOrderCache = new Map<string, boolean>();
  let atlasTexture: Texture | undefined;
  let lineHeight = size;
  let currentWidth = 1;
  let currentHeight = size;
  let destroyed = false;

  const rebuildAtlas = () => {
    if (
      destroyed ||
      knownTokens.size === 0 ||
      typeof document === "undefined"
    ) {
      return;
    }
    const measureCanvas = document.createElement("canvas");
    const mCtx = measureCanvas.getContext("2d");
    if (!mCtx) return;
    mCtx.font = fontString;

    const sampleMetrics = CanvasTextMetrics.measureText("0", style);
    const { ascent, fontSize } = sampleMetrics.fontProperties;
    const rawLineHeight = sampleMetrics.lineHeight;
    const linePositionYShift = Math.max(0, (rawLineHeight - fontSize) / 2);
    const baselineY = ascent + linePositionYShift;
    lineHeight = Math.ceil(Math.max(1, sampleMetrics.height));

    const tokenList = [...knownTokens];
    const advances = new Map<string, number>();
    const layoutInfo: {
      readonly token: string;
      readonly advance: number;
      readonly left: number;
      readonly cellW: number;
      readonly visible: boolean;
    }[] = [];

    let totalAtlasW = 0;
    const cellH = Math.ceil(lineHeight + glyphPadTop + glyphPadBottom);

    for (const token of tokenList) {
      const m = mCtx.measureText(token);
      const advance = m.width;
      advances.set(token, advance);
      const visible = !isInvisibleToken(token);
      if (!visible) {
        layoutInfo.push({ token, advance, left: 0, cellW: 0, visible: false });
        continue;
      }
      const left =
        Math.ceil(Math.max(0, m.actualBoundingBoxLeft || 0)) + glyphPadX;
      const right =
        Math.ceil(Math.max(advance, m.actualBoundingBoxRight || advance)) +
        glyphPadX;
      const cellW = Math.max(1, left + right);
      layoutInfo.push({ token, advance, left, cellW, visible: true });
      totalAtlasW += cellW;
    }

    // Precompute pairwise kerning once across the small alphabet (~15 tokens).
    kerning.clear();
    for (const a of tokenList) {
      if (a === "") continue;
      const advA = advances.get(a) ?? 0;
      for (const b of tokenList) {
        if (b === "") continue;
        const advB = advances.get(b) ?? 0;
        const pairW = mCtx.measureText(a + b).width;
        const k = pairW - advA - advB;
        if (Math.abs(k) > 1e-4) {
          kerning.set(`${a}\0${b}`, k);
        }
      }
    }

    const oldAtlas = atlasTexture;
    const oldSubTextures = [...glyphs.values()]
      .map((g) => g.texture)
      .filter((t): t is Texture => t !== undefined);
    glyphs.clear();

    const atlasW = Math.max(1, Math.ceil(totalAtlasW));
    const canvas = document.createElement("canvas");
    canvas.width = atlasW * atlasResolution;
    // Keep one transparent guard row below the glyph frames so linear sampling at the
    // bottom edge blends to zero instead of repeating the last row via CLAMP_TO_EDGE.
    canvas.height = (cellH + 1) * atlasResolution;
    const ctx = canvas.getContext("2d");
    if (ctx) {
      ctx.scale(atlasResolution, atlasResolution);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, atlasW, cellH);
      ctx.clip();
      ctx.font = fontString;
      ctx.fillStyle = color;
      ctx.textBaseline = "alphabetic";
      let cursorX = 0;
      for (const item of layoutInfo) {
        if (!item.visible) continue;
        ctx.fillText(item.token, cursorX + item.left, glyphPadTop + baselineY);
        cursorX += item.cellW;
      }
      ctx.restore();
    }

    const source = new ImageSource({
      resource: canvas,
      resolution: atlasResolution,
      autoGenerateMipmaps: false,
    });
    atlasTexture = new Texture({ source });

    let cursorX = 0;
    for (const item of layoutInfo) {
      if (!item.visible) {
        glyphs.set(item.token, {
          token: item.token,
          advance: item.advance,
          left: 0,
          texture: undefined,
        });
        continue;
      }
      const sub = new Texture({
        source,
        frame: new Rectangle(cursorX, 0, item.cellW, cellH),
      });
      glyphs.set(item.token, {
        token: item.token,
        advance: item.advance,
        left: item.left,
        texture: sub,
      });
      cursorX += item.cellW;
    }

    for (const sub of oldSubTextures) sub.destroy(false);
    oldAtlas?.destroy(true);

    onTextureBuilt?.([atlasTexture]);
  };

  const ensureTokens = (tokens: readonly string[]) => {
    let added = false;
    for (const token of tokens) {
      if (token !== "" && !knownTokens.has(token)) {
        knownTokens.add(token);
        added = true;
      }
    }
    if (added) rebuildAtlas();
  };

  const collectSampleTokens = (sample: string): string[] => {
    const parsed = parseAmountTokens(sample);
    const needed: string[] = [];
    if (parsed.prefix) needed.push(parsed.prefix);
    if (parsed.suffixSpace) needed.push(parsed.suffixSpace);
    if (parsed.suffixBody) needed.push(parsed.suffixBody);
    const firstDigit = parsed.numeric.find((c) => digitRe.test(c));
    needed.push(...decimalDigitsFor(firstDigit ?? "0"));
    for (const ch of parsed.numeric) {
      if (!digitRe.test(ch)) needed.push(ch);
    }
    // Always include common separators so a growing amount crossing 1,000 never adds a new token.
    needed.push(",", ".", "\u00a0", "-");
    return needed;
  };

  const visualTokensFor = (words: string): readonly string[] => {
    const parsed = parseAmountTokens(words);
    if (!parsed.rtl) {
      const out: string[] = [];
      if (parsed.prefix) out.push(parsed.prefix);
      out.push(...parsed.numeric);
      if (parsed.suffixSpace) out.push(parsed.suffixSpace);
      if (parsed.suffixBody) out.push(parsed.suffixBody);
      return out;
    }
    const cacheKey = `${parsed.prefix}\0${parsed.suffixSpace}\0${parsed.suffixBody}`;
    let suffixOnLeft = rtlOrderCache.get(cacheKey);
    if (suffixOnLeft === undefined) {
      suffixOnLeft = probeRtlSuffixOnLeft(
        fontString,
        parsed.prefix,
        parsed.suffixSpace,
        parsed.suffixBody,
      );
      rtlOrderCache.set(cacheKey, suffixOnLeft);
    }
    const out: string[] = [];
    if (suffixOnLeft) {
      if (parsed.suffixBody) out.push(parsed.suffixBody);
      if (parsed.suffixSpace) out.push(parsed.suffixSpace);
      if (parsed.prefix) out.push(parsed.prefix);
      out.push(...parsed.numeric);
    } else {
      if (parsed.prefix) out.push(parsed.prefix);
      out.push(...parsed.numeric);
      if (parsed.suffixSpace) out.push(parsed.suffixSpace);
      if (parsed.suffixBody) out.push(parsed.suffixBody);
    }
    return out;
  };

  return {
    container,
    style,
    prepare(sample: string) {
      if (destroyed || sample === "") return;
      ensureTokens(collectSampleTokens(sample));
      // Also warm RTL visual ordering if this locale uses RTL marks.
      if (rtlRe.test(sample)) {
        visualTokensFor(sample);
      }
    },
    write(words: string) {
      if (destroyed) return;
      if (words === "") {
        container.label = "";
        container.visible = false;
        for (const sp of pool) sp.visible = false;
        return;
      }
      container.label = words;
      const tokens = visualTokensFor(words);
      // If any token is unseen (e.g. session changed before prepare), add all 10 digits + this string's tokens once.
      if (tokens.some((t) => t !== "" && !glyphs.has(t))) {
        ensureTokens(collectSampleTokens(words));
      }

      let x = 0;
      let prevToken: string | undefined;
      let used = 0;
      for (const token of tokens) {
        if (token === "") continue;
        const entry = glyphs.get(token);
        if (!entry) continue;
        if (prevToken !== undefined) {
          x += kerning.get(`${prevToken}\0${token}`) ?? 0;
        }
        if (entry.texture) {
          let sprite = pool[used];
          if (!sprite) {
            sprite = new Sprite();
            inner.addChild(sprite);
            pool.push(sprite);
          }
          sprite.texture = entry.texture;
          sprite.position.set(x - entry.left, -glyphPadTop);
          sprite.visible = true;
          used++;
        }
        x += entry.advance;
        prevToken = token;
      }
      for (let i = used; i < pool.length; i++) {
        pool[i]!.visible = false;
      }
      currentWidth = Math.max(1, x);
      currentHeight = Math.max(1, lineHeight);
      inner.position.set(-side * Math.ceil(currentWidth), -0.5 * currentHeight);
      container.visible = true;
    },
    size: () => ({ width: currentWidth, height: currentHeight }),
    textures: () => (atlasTexture ? [atlasTexture] : []),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      for (const entry of glyphs.values()) {
        entry.texture?.destroy(false);
      }
      glyphs.clear();
      atlasTexture?.destroy(true);
      atlasTexture = undefined;
      pool.length = 0;
      if (!container.destroyed) container.destroy({ children: true });
    },
  };
}
