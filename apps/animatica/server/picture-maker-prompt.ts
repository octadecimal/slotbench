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

const BURST_NEGATIVE_PROMPT = [
  ...DEFAULT_BURST_NEGATIVE_PROMPT.split(", ").filter(
    (phrase) => phrase !== "flat decal" && phrase !== "cartoon shape",
  ),
  "outlines",
  "dark outlines",
  "black outlines",
].join(", ");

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

  const subjectSentence = /[.!?]$/.test(subject) ? subject : `${subject}.`;
  if (input.kind === "turn") {
    // Look for lettering words, any digit ("a lucky 7") and common requests for a different view.
    const wantsText =
      /\d|\b(?:letters?|lettering|words?|text|numbers?|digits?|seven)\b/i.test(
        subject,
      );
    const wantsOtherView =
      /\b(?:profile|overhead|three[- ]quarter|isometric|tilted|(?:side|back|rear|top|bottom) view|from (?:the )?(?:side|back|rear|top|bottom|above|below))\b/i.test(
        subject,
      );
    const view = wantsOtherView ? "" : " in a straight front view";
    const textRule = wantsText ? "" : " No letters or numbers, no text.";
    return {
      ok: true,
      subject,
      style,
      prompt: `One object: ${subjectSentence} Center it${view}, fully visible with clear room around it on all sides. Isolate it on a plain flat cool gray background (#82898c), with no floor or cast shadow.${textRule} Style: ${style}`,
    };
  }

  const burstStyle = stripOutlinesForBurst(style);
  const styleClause = burstStyle.length > 0 ? ` Style: ${burstStyle}` : "";
  const excludedEffects = [];
  if (!/\b(?:fire|flames?)\b/i.test(subject)) excludedEffects.push("fire");
  if (!/\b(?:smoke|dust|ash|ashes)\b/i.test(subject)) {
    excludedEffects.push("gray smoke", "ashes");
  }
  const effectsRule =
    excludedEffects.length > 0 ? ` No ${excludedEffects.join(", no ")}.` : "";
  return {
    ok: true,
    subject,
    style,
    prompt: `One burst: ${subjectSentence} The center is empty black at first. Then the burst starts small and opens quickly outward in all directions. Pieces fly apart, then thin out and go out like light, leaving pure black. Fixed camera. At its largest the burst fills about two thirds of the picture, with wide empty black space on all four sides. Keep the entire burst inside the frame on a pure black background with no floor or horizon.${effectsRule} No text.${styleClause} ${BURST_NO_OUTLINES_SENTENCE}`,
    negativePrompt: BURST_NEGATIVE_PROMPT,
  };
}
