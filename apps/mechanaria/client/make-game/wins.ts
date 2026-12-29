import { defaultBoxColor } from "mechanaria-win-highlight-frontend";

/** Default timing, size limits, and movement strength for win presentation. */
export const winRules = {
  boxTime: 600,
  maxBoxesTime: 1200,
  limits: { medium: 3, big: 8 },
  lengths: { small: 1300, medium: 2200, big: 2700 },
  specialLookMs: 600,
  specialSignFadeMs: 300,
  strength: 1,
  boxKind: "gilded",
  boxColor: defaultBoxColor,
} as const;
