import {
  CanvasTextMetrics,
  Container,
  ImageSource,
  Rectangle,
  Sprite,
  Text,
  TextStyle,
  Texture,
} from "pixi.js";

const atlasResolution = 2;
const glyphPadX = 3;
const glyphPadTop = 0;
const glyphPadBottom = 0;
const digitRe = /\p{Nd}/u;
// Any RTL letter, directional mark, or combining mark can reorder or join across
// characters; those amounts are drawn as a whole with ordinary Pixi Text.
const complexScriptRe =
  /[\u0590-\u08FF\u200E\u200F\u202A-\u202E\u2066-\u2069]|\p{M}/u;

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
  const rtl = complexScriptRe.test(words);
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

function isInvisibleToken(token: string): boolean {
  return (
    token.replace(/[\s\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, "") === ""
  );
}

/** Queries the locale's own Intl.NumberFormat for its ten digits and number punctuation. */
function localeNumberTokens(locale?: string): readonly string[] {
  const tokens: string[] = [];
  try {
    const nf = new Intl.NumberFormat(locale, { useGrouping: true });
    for (let d = 0; d <= 9; d++) {
      for (const ch of nf.format(d)) tokens.push(ch);
    }
    for (const part of nf.formatToParts(-1234567.89)) {
      if (
        part.type === "group" ||
        part.type === "decimal" ||
        part.type === "minusSign" ||
        part.type === "plusSign"
      ) {
        for (const ch of part.value) tokens.push(ch);
      }
    }
  } catch {
    // Unknown locale tag: fall back to the default formatter so ASCII digits stay ready.
    for (let d = 0; d <= 9; d++) tokens.push(String(d));
  }
  return tokens;
}

export interface DigitTextLayer {
  readonly container: Container;
  readonly style: TextStyle;
  readonly write: (words: string) => void;
  readonly prepare: (sample: string, locale?: string) => void;
  readonly restore: () => void;
  readonly size: () => { readonly width: number; readonly height: number };
  readonly textures: () => readonly Texture[];
  readonly destroy: () => void;
}

/**
 * Draws formatted currency amounts from one pre-baked glyph atlas (resolution 2) so
 * count-up steps create and upload zero GPU textures while matching Pixi Text's font,
 * weight, kerning, width, height, and alignment. Whenever an amount uses RTL/combining
 * shaping, contains any sign not in the ready atlas, or atlas preparation fails, the
 * whole amount falls back to an internal ordinary Pixi Text node.
 */
export function createDigitText(options: {
  readonly size: number;
  readonly color: string;
  readonly side: number;
  readonly maxTextureSize?: number | (() => number) | undefined;
  readonly onTextureBuilt?: (textures: readonly Texture[]) => boolean | void;
}): DigitTextLayer {
  const { size, color, side, onTextureBuilt } = options;
  const maxTextureSizeOption = options.maxTextureSize;
  const getMaxTextureSize: () => number =
    typeof maxTextureSizeOption === "function"
      ? maxTextureSizeOption
      : () => maxTextureSizeOption ?? 4096;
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
  let knownTokens = new Set<string>();
  let glyphs = new Map<string, GlyphEntry>();
  let kerning = new Map<string, number>();
  let atlasTexture: Texture | undefined;
  let fallbackText: Text | undefined;
  let usingFallback = false;
  let lineHeight = size;
  let currentWidth = 1;
  let currentHeight = size;
  let lastWords = "";
  let preparedArgs:
    | { readonly sample: string; readonly locale: string | undefined }
    | undefined;
  let destroyed = false;

  const clearAtlas = () => {
    for (const sp of pool) {
      sp.visible = false;
      sp.texture = Texture.EMPTY;
    }
    inner.visible = false;
    for (const entry of glyphs.values()) {
      entry.texture?.destroy(false);
    }
    glyphs.clear();
    knownTokens.clear();
    kerning.clear();
    atlasTexture?.destroy(true);
    atlasTexture = undefined;
  };

  const sameTokenSet = (
    a: ReadonlySet<string>,
    b: ReadonlySet<string>,
  ): boolean => {
    if (a.size !== b.size) return false;
    for (const item of a) {
      if (!b.has(item)) return false;
    }
    return true;
  };

  const ensureFallbackText = (): Text => {
    if (!fallbackText) {
      fallbackText = new Text({
        visible: false,
        anchor: { x: side, y: 0.5 },
        resolution: atlasResolution,
        style,
      });
      container.addChild(fallbackText);
    }
    return fallbackText;
  };

  const rebuildAtlas = (candidateTokens: ReadonlySet<string>) => {
    if (
      destroyed ||
      candidateTokens.size === 0 ||
      typeof document === "undefined"
    ) {
      return;
    }
    const measureCanvas = document.createElement("canvas");
    const mCtx = measureCanvas.getContext("2d");
    if (!mCtx) {
      throw new Error("2D canvas context unavailable for digit atlas.");
    }
    mCtx.font = fontString;

    const sampleMetrics = CanvasTextMetrics.measureText("0", style);
    const { ascent, fontSize } = sampleMetrics.fontProperties;
    const rawLineHeight = sampleMetrics.lineHeight;
    const linePositionYShift = Math.max(0, (rawLineHeight - fontSize) / 2);
    const baselineY = ascent + linePositionYShift;
    const nextLineHeight = Math.max(1, sampleMetrics.height);
    const cellH = Math.ceil(nextLineHeight + glyphPadTop + glyphPadBottom);

    const tokenList = [...candidateTokens];
    const advances = new Map<string, number>();
    const layoutInfo: {
      readonly token: string;
      readonly advance: number;
      readonly left: number;
      readonly cellW: number;
      readonly visible: boolean;
    }[] = [];

    let totalAtlasW = 0;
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

    const nextKerning = new Map<string, number>();
    for (const a of tokenList) {
      if (a === "") continue;
      const advA = advances.get(a) ?? 0;
      for (const b of tokenList) {
        if (b === "") continue;
        const advB = advances.get(b) ?? 0;
        const pairW = mCtx.measureText(a + b).width;
        const k = pairW - advA - advB;
        if (Math.abs(k) > 1e-4) {
          nextKerning.set(`${a}\0${b}`, k);
        }
      }
    }

    const atlasW = Math.max(1, Math.ceil(totalAtlasW));
    const pixelW = atlasW * atlasResolution;
    const pixelH = (cellH + 1) * atlasResolution;
    const maxTextureSize = getMaxTextureSize();
    if (pixelW > maxTextureSize || pixelH > maxTextureSize) {
      clearAtlas();
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.width = pixelW;
    // Keep one transparent guard row below the glyph frames so linear sampling at the
    // bottom edge blends to zero instead of repeating the last row via CLAMP_TO_EDGE.
    canvas.height = pixelH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("2D canvas context unavailable for digit atlas drawing.");
    }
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

    const source = new ImageSource({
      resource: canvas,
      resolution: atlasResolution,
      autoGenerateMipmaps: false,
    });
    const nextAtlasTexture = new Texture({ source });
    const nextGlyphs = new Map<string, GlyphEntry>();
    const createdSubs: Texture[] = [];
    try {
      let frameX = 0;
      for (const item of layoutInfo) {
        if (!item.visible) {
          nextGlyphs.set(item.token, {
            token: item.token,
            advance: item.advance,
            left: 0,
            texture: undefined,
          });
          continue;
        }
        const sub = new Texture({
          source,
          frame: new Rectangle(frameX, 0, item.cellW, cellH),
        });
        createdSubs.push(sub);
        nextGlyphs.set(item.token, {
          token: item.token,
          advance: item.advance,
          left: item.left,
          texture: sub,
        });
        frameX += item.cellW;
      }
    } catch (error) {
      for (const sub of createdSubs) sub.destroy(false);
      nextAtlasTexture.destroy(true);
      throw error;
    }

    if (onTextureBuilt) {
      let uploaded: boolean | void;
      try {
        uploaded = onTextureBuilt([nextAtlasTexture]);
      } catch (error) {
        for (const sub of createdSubs) sub.destroy(false);
        nextAtlasTexture.destroy(true);
        throw error;
      }
      if (uploaded === false) {
        for (const sub of createdSubs) sub.destroy(false);
        nextAtlasTexture.destroy(true);
        clearAtlas();
        return;
      }
    }

    // Commit only after every glyph texture is ready and uploaded, then release the prior atlas.
    for (const sp of pool) {
      sp.visible = false;
      sp.texture = Texture.EMPTY;
    }
    const oldAtlas = atlasTexture;
    const oldSubTextures = [...glyphs.values()]
      .map((g) => g.texture)
      .filter((t): t is Texture => t !== undefined);
    knownTokens = new Set(candidateTokens);
    glyphs = nextGlyphs;
    kerning = nextKerning;
    atlasTexture = nextAtlasTexture;
    lineHeight = nextLineHeight;

    for (const sub of oldSubTextures) sub.destroy(false);
    oldAtlas?.destroy(true);
  };

  const replaceTokens = (tokens: readonly string[]) => {
    const next = new Set<string>();
    for (const token of tokens) {
      if (token !== "") next.add(token);
    }
    if (atlasTexture && sameTokenSet(knownTokens, next)) return;
    rebuildAtlas(next);
  };

  const collectSampleTokens = (sample: string, locale?: string): string[] => {
    const parsed = parseAmountTokens(sample);
    const needed: string[] = [];
    if (parsed.prefix) needed.push(parsed.prefix);
    if (parsed.suffixSpace) needed.push(parsed.suffixSpace);
    if (parsed.suffixBody) needed.push(parsed.suffixBody);
    needed.push(...localeNumberTokens(locale));
    for (const ch of parsed.numeric) needed.push(ch);
    // Common separators and minus sign so crossing 1,000 or a negative value stays in the atlas.
    needed.push(",", ".", "\u00a0", "\u202f", "'", "-");
    return needed;
  };

  const writeFallback = (words: string) => {
    for (const sp of pool) sp.visible = false;
    inner.visible = false;
    const text = ensureFallbackText();
    text.text = words;
    text.visible = true;
    usingFallback = true;
    text.scale.set(1);
    currentWidth = Math.max(1, text.width);
    currentHeight = Math.max(1, text.height);
    container.visible = true;
  };

  const renderWords = (words: string) => {
    if (destroyed) return;
    lastWords = words;
    if (words === "") {
      container.label = "";
      container.visible = false;
      inner.visible = false;
      usingFallback = false;
      for (const sp of pool) sp.visible = false;
      if (fallbackText) fallbackText.visible = false;
      return;
    }
    container.label = words;
    if (complexScriptRe.test(words)) {
      writeFallback(words);
      return;
    }
    const parsed = parseAmountTokens(words);
    const tokens: string[] = [];
    if (parsed.prefix) tokens.push(parsed.prefix);
    tokens.push(...parsed.numeric);
    if (parsed.suffixSpace) tokens.push(parsed.suffixSpace);
    if (parsed.suffixBody) tokens.push(parsed.suffixBody);

    // Every sign must exist in the ready atlas; if anything is missing (e.g. preparation
    // failed, texture limit exceeded, or an unseen sign arrived), draw the entire amount
    // as ordinary Pixi Text.
    if (
      !atlasTexture ||
      tokens.length === 0 ||
      tokens.some((t) => t !== "" && !glyphs.has(t))
    ) {
      writeFallback(words);
      return;
    }

    if (fallbackText) fallbackText.visible = false;
    usingFallback = false;
    inner.visible = true;

    let x = 0;
    let prevToken: string | undefined;
    let used = 0;
    for (const token of tokens) {
      if (token === "") continue;
      const entry = glyphs.get(token)!;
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
    const measured = CanvasTextMetrics.measureText(words, style);
    currentWidth = Math.max(1, measured.width > 0 ? measured.width : x);
    currentHeight = Math.max(
      1,
      measured.height > 0 ? measured.height : lineHeight,
    );
    inner.position.set(
      -side * Math.ceil(currentWidth),
      -0.5 * Math.ceil(currentHeight),
    );
    container.visible = true;
  };

  return {
    container,
    style,
    prepare(sample: string, locale?: string) {
      if (destroyed) return;
      if (sample === "" || complexScriptRe.test(sample)) {
        preparedArgs = undefined;
        clearAtlas();
        if (lastWords !== "") renderWords(lastWords);
        return;
      }
      preparedArgs = { sample, locale };
      replaceTokens(collectSampleTokens(sample, locale));
      if (lastWords !== "") renderWords(lastWords);
    },
    restore() {
      if (destroyed) return;
      if (atlasTexture) {
        const limit = getMaxTextureSize();
        if (
          atlasTexture.source.pixelWidth > limit ||
          atlasTexture.source.pixelHeight > limit
        ) {
          clearAtlas();
          if (lastWords !== "") renderWords(lastWords);
          return;
        }
        if (onTextureBuilt) {
          let uploaded: boolean | void;
          try {
            uploaded = onTextureBuilt([atlasTexture]);
          } catch (error) {
            clearAtlas();
            if (lastWords !== "") renderWords(lastWords);
            throw error;
          }
          if (uploaded === false) {
            clearAtlas();
            if (lastWords !== "") renderWords(lastWords);
          }
        }
        return;
      }
      if (!preparedArgs) return;
      replaceTokens(
        collectSampleTokens(preparedArgs.sample, preparedArgs.locale),
      );
      if (lastWords !== "") renderWords(lastWords);
    },
    write: renderWords,
    size: () => {
      if (usingFallback && fallbackText && !fallbackText.destroyed) {
        return {
          width: Math.max(1, fallbackText.width),
          height: Math.max(1, fallbackText.height),
        };
      }
      return { width: currentWidth, height: currentHeight };
    },
    textures: () => (atlasTexture ? [atlasTexture] : []),
    destroy() {
      if (destroyed) return;
      destroyed = true;
      preparedArgs = undefined;
      for (const entry of glyphs.values()) {
        entry.texture?.destroy(false);
      }
      glyphs.clear();
      atlasTexture?.destroy(true);
      atlasTexture = undefined;
      fallbackText = undefined;
      pool.length = 0;
      if (!container.destroyed) container.destroy({ children: true });
    },
  };
}
