import {
  FRAMES_SUBJECT_MAX_CHARS,
  SCENE_ART_FIELD_MAX_CHARS,
  type FramesKind,
} from "@slotbench/animatica-document";
import { DEFAULT_BURST_NEGATIVE_PROMPT } from "@slotbench/pictures";

export interface BuildFramesPromptInput {
  readonly kind: FramesKind;
  readonly subject: string;
  readonly style: string;
}

export type BuildFramesPromptResult =
  | {
      readonly ok: true;
      readonly subject: string;
      readonly style: string;
      readonly prompt: string;
      readonly negativePrompt?: string;
    }
  | {
      readonly ok: false;
      readonly message: string;
    };

export const BURST_NO_OUTLINES_SENTENCE =
  "Everything is made of light and color, without outlines.";

export const BURST_NEGATIVE_PROMPT = `${DEFAULT_BURST_NEGATIVE_PROMPT}, outlines, dark outlines, black outlines`;

/**
 * Strips outline phrases (positive or negative, with describing words and "with"/"without"/"no"/"in black")
 * from the scene's drawing description before building a burst request, preserving adjacent light and color
 * instructions and leaving no loose dangling words behind.
 * A burst is made on pure black and its transparency comes from brightness, so dark outlines cannot survive.
 */
export function stripOutlinesForBurst(style: string): string {
  const adj =
    "(?:heavy|bold|thick|thin|crisp|sharp|clean|fine|strong|dark|black|ink|inked|drawn|painted|hand-drawn|comic|cartoon|cel|solid|colored|coloured|hard|soft|visible|distinct|deep|charcoal)";
  const noun =
    "(?:outlines?|linework|line\\s+art|ink\\s+lines?|contour\\s+lines?|contours?)";
  const inColor = `(?:\\s+in\\s+(?:${adj}\\s+)*(?:black|ink|charcoal|brown|dark|color|colour)(?:\\s+ink)?)`;

  return (
    style
      // Preserve "without shading" in "without outlines or shading".
      .replace(
        new RegExp(
          `\\bwithout\\s+(?:${adj}\\s+)*${noun}\\s+or\\s+shading\\b`,
          "gi",
        ),
        "without shading",
      )
      // Remove "outlined in <color/adjectives>" (with optional leading with/without/no/and/adverbs).
      .replace(
        new RegExp(
          `\\b(?:(?:with|without|no|and)\\s+)?(?:(?:heavily|boldly|thickly|thinly|darkly|crisply|clearly|strongly|cleanly)\\s+)?outlined(?:${inColor})?\\b`,
          "gi",
        ),
        "",
      )
      // Remove "[with|without|no|and] <adjectives>* <outline-noun> [in black/ink]".
      .replace(
        new RegExp(
          `\\b(?:(?:with|without|no|and)\\s+)?(?:${adj}\\s+)*${noun}(?:${inColor})?\\b`,
          "gi",
        ),
        "",
      )
      // Remove any dangling connector left before punctuation or end of text.
      .replace(/\b(?:with|without|no|and)\s*(?=[,.;]|$)/gi, "")
      .replace(/\s*,\s*,+/g, ",")
      .replace(/\s+([,.;])/g, "$1")
      .replace(/^\s*[,;.]\s*|\s*[,;]\s*$/g, "")
      .replace(/\s{2,}/g, " ")
      .trim()
  );
}

/**
 * Single pure function that builds the full image-host prompt from kind, subject,
 * and how the scene is drawn. Refuses empty or over-limit text before anything is sent.
 */
export function buildFramesPrompt(
  input: BuildFramesPromptInput,
): BuildFramesPromptResult {
  const subject = input.subject.trim();
  const style = input.style.trim();

  if (subject.length === 0) {
    return { ok: false, message: "Describe what should be made first." };
  }
  if (subject.length > FRAMES_SUBJECT_MAX_CHARS) {
    return {
      ok: false,
      message: `Keep the description within ${FRAMES_SUBJECT_MAX_CHARS.toString()} characters.`,
    };
  }
  if (style.length === 0) {
    return {
      ok: false,
      message: "Describe how this scene is drawn before making pictures.",
    };
  }
  if (style.length > SCENE_ART_FIELD_MAX_CHARS) {
    return {
      ok: false,
      message: `Keep how the scene is drawn within ${SCENE_ART_FIELD_MAX_CHARS.toString()} characters.`,
    };
  }

  if (input.kind === "turn") {
    return {
      ok: true,
      subject,
      style,
      prompt: `A single ${subject}, centered in the middle, whole, with clear room around it on all sides, seen straight from the front, isolated on a plain flat cool gray background (#82898c), no floor, no cast shadow, no text. Style: ${style}`,
    };
  }

  const burstStyle = stripOutlinesForBurst(style);
  const styleClause = burstStyle.length > 0 ? ` Style: ${burstStyle}` : "";
  return {
    ok: true,
    subject,
    style,
    prompt: `One sudden radial burst of ${subject}, centered in the middle, whole, with clear room around it on all sides, expanding quickly from the center and fading out at the end, fixed camera, isolated on a plain uniform pure black background, no floor, no text.${styleClause} ${BURST_NO_OUTLINES_SENTENCE}`,
    negativePrompt: BURST_NEGATIVE_PROMPT,
  };
}
