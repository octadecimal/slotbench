import { z } from "zod";
import {
  check,
  soundIdSchema,
  type Checked,
  type Problem,
} from "../contract/index.ts";

const nonBlankText = z
  .string()
  .min(1)
  .regex(/\S/, "Must contain at least one non-space character.");

const recordedRoundButtonSchema = z.strictObject({
  round: z
    .string()
    .regex(/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/)
    .describe("Name of a recorded round in math/rounds without .json."),
  label: nonBlankText.describe("Plain-text button label shown to the player."),
});

export const pageSchema = z
  .strictObject({
    $schema: z.string().optional(),
    schemaVersion: z.literal(1).optional(),
    maxFrameRate: z
      .number()
      .finite()
      .min(30)
      .max(240)
      .optional()
      .describe("Optional frame rate limit for the page, from 30 to 240."),
    maxSharpness: z
      .strictObject({
        phone: z
          .number()
          .finite()
          .min(1)
          .max(3)
          .optional()
          .describe("Sharpness limit for phones and tablets, from 1 to 3."),
        desktop: z
          .number()
          .finite()
          .min(1)
          .max(3)
          .optional()
          .describe("Sharpness limit for computers, from 1 to 3."),
      })
      .optional()
      .describe("Optional sharpness limits per device class."),
    loading: z
      .union([
        z.boolean(),
        z.strictObject({
          poweredBy: z
            .boolean()
            .optional()
            .describe(
              "Show the 'Powered by Mechanaria' badge on the loading screen. Defaults to true.",
            ),
        }),
      ])
      .optional()
      .describe("Optional loading screen before the first visible frame."),
    borders: z
      .boolean()
      .optional()
      .describe(
        "Show blurred darker borders from the scene background around the fitted canvas.",
      ),
    fullscreen: z
      .boolean()
      .optional()
      .describe(
        "Show the full-screen toggle button when the browser supports it.",
      ),
    credit: z
      .boolean()
      .optional()
      .describe("Show the fixed Slotbench credit link in the top-left corner."),
    info: z
      .strictObject({
        title: nonBlankText.describe("Plain-text heading of the info window."),
        summary: nonBlankText
          .optional()
          .describe("Plain-text opening paragraph of the info window."),
        points: z
          .array(nonBlankText)
          .min(1)
          .optional()
          .describe("Plain-text bullet points shown in the info window."),
      })
      .optional()
      .describe("Optional info button and small text window."),
    controls: z
      .boolean()
      .optional()
      .describe(
        "Lay the shared interface over the game: balance, bet, win, Spin, Auto, sound, full screen and the menu. The game then has none of its own, and `fullscreen` and `credit` are part of the interface.",
      ),
    spinSound: soundIdSchema
      .optional()
      .describe(
        "With `controls`: the sound of the game's bank that Spin plays, once for each spin that it asks for.",
      ),
    recordedRounds: z
      .array(recordedRoundButtonSchema)
      .min(1)
      .max(6)
      .optional()
      .describe(
        "Optional buttons shown only on a standalone page to play named recorded rounds.",
      ),
    noIndex: z
      .boolean()
      .optional()
      .describe(
        "Ask search engines not to index a standalone page. Defaults to true.",
      ),
  })
  .meta({ title: "Page document" });

export type Page = z.infer<typeof pageSchema>;
export type PageInfo = NonNullable<Page["info"]>;
export type RecordedRoundButton = z.infer<typeof recordedRoundButtonSchema>;

export interface PageFeatures {
  readonly loading: { readonly poweredBy: boolean } | undefined;
  readonly borders: boolean;
  readonly fullscreen: boolean;
  readonly credit: boolean;
  readonly info: PageInfo | undefined;
  readonly controls: boolean;
  readonly recordedRounds: readonly RecordedRoundButton[] | undefined;
  readonly noIndex: boolean;
}

/** Resolves which optional page parts are enabled by a `page.json` document. */
export function pageFeatures(page: Page | undefined): PageFeatures {
  const loading =
    page?.loading === true
      ? { poweredBy: true }
      : typeof page?.loading === "object"
        ? { poweredBy: page.loading.poweredBy ?? true }
        : undefined;
  return {
    loading,
    borders: page?.borders === true,
    fullscreen: page?.fullscreen === true,
    credit: page?.credit === true,
    info: page?.info,
    controls: page?.controls === true,
    recordedRounds: page?.recordedRounds,
    noIndex: page?.noIndex ?? true,
  };
}

/** Checks a `page.json` document against its schema. */
export function checkPage(json: unknown): Checked<Page> {
  const checked = check(pageSchema, json);
  if (!checked.ok) return checked;
  const problems: Problem[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of (checked.value.recordedRounds ?? []).entries()) {
    if (seen.has(entry.round)) {
      problems.push({
        rule: "schema",
        at: `recordedRounds/${index}/round`,
        message: `Duplicate recorded round "${entry.round}".`,
      });
    }
    seen.add(entry.round);
  }
  return problems.length > 0 ? { ok: false, problems } : checked;
}
