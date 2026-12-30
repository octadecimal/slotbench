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

/**
 * Strips outline promises from the scene's drawing description before building a burst request.
 * A burst is made on pure black and its transparency comes from brightness, so dark outlines
 * cannot survive there.
 */
export function stripOutlinesForBurst(style: string): string {
  return style
    .replace(
      /\b(?:with|and)\s+(?:(?:bold|thick|thin|crisp|dark|black|ink)\s+)*(?:outlines?|linework|line art)\b/gi,
      "",
    )
    .replace(
      /\b(?:bold|thick|thin|crisp|dark|black|ink)\s+(?:outlines?|linework|line art)\b/gi,
      "",
    )
    .replace(/\bwithout\s+outlines?(?:\s+or\s+shading)?\b/gi, (match) =>
      /shading/i.test(match) ? "without shading" : "",
    )
    .replace(/\s*,\s*,+/g, ",")
    .replace(/\s+([,.;])/g, "$1")
    .replace(/^\s*[,;]\s*|\s*[,;]\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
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
    prompt: `One sudden radial burst of ${subject}, centered in the middle, whole, with clear room around it on all sides, expanding quickly from the center and fading out at the end, fixed camera, isolated on a plain uniform pure black background, no floor, no text.${styleClause}`,
    negativePrompt: DEFAULT_BURST_NEGATIVE_PROMPT,
  };
}
