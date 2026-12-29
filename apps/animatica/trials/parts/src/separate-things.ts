import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  loadManifest,
  resolveAcceptedFinished,
  writeBytesAtomic,
} from "./card-turn.js";
import {
  buildSeparateThingPrompt,
  SEPARATE_THINGS_LIST,
  TWELVE_CHARACTERS,
} from "./fixed-set.js";

export const SEPARATE_THINGS_MANIFEST_REL = "separate-things/manifest.json";
export const SEPARATE_THINGS_RESULTS_REL = "separate-things/results.json";
export const SEPARATE_THINGS_REVIEW_HTML_REL = "separate-things/review.html";

export type SeparateThingResultRow = {
  id: string;
  characterId: string;
  characterName: string;
  cut: string;
  item: "prop" | "tail";
  thingLabel: string;
  seed: number;
  prompt: string;
  finishedRelPath: string;
  thingRelPath: string;
  outlineRelPath: string;
  thingStatus: string;
  outlineStatus: string;
  line: string;
};

export type SeparateThingsReport = {
  generatedAt: string;
  note: string;
  items: SeparateThingResultRow[];
};

function escapeHtml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/**
 * Build the separate-things comparison summary (purely informational; never affects
 * Stage B measurements, limits, or verdicts).
 */
export function buildSeparateThingsReport(
  outputDir: string,
  options?: {
    acceptedFinished?: Readonly<Record<string, string>>;
    nowMs?: number;
  },
): SeparateThingsReport {
  const manifestPath = join(outputDir, SEPARATE_THINGS_MANIFEST_REL);
  const manifest = loadManifest(manifestPath);
  const byId = new Map(TWELVE_CHARACTERS.map((c) => [c.id, c]));

  let accepted: Readonly<Record<string, string>> =
    options?.acceptedFinished ?? {};
  if (!options?.acceptedFinished) {
    try {
      const charIds = [
        ...new Set(SEPARATE_THINGS_LIST.map((t) => t.characterId)),
      ];
      accepted = resolveAcceptedFinished(outputDir, charIds);
    } catch {
      accepted = {};
    }
  }

  const items: SeparateThingResultRow[] = SEPARATE_THINGS_LIST.map((target) => {
    const ch = byId.get(target.characterId)!;
    const cut = `cut-${String(target.cutIdx)}`;
    const seed = ch.baseSeed + target.cutIdx * 1000;
    const prompt = buildSeparateThingPrompt(ch, target);
    const finishedRelPath = accepted[ch.id] ?? `stage-a/${ch.id}/finished.png`;
    const thingRelPath = `separate-things/${ch.id}/${cut}/thing.png`;
    const outlineRelPath = `separate-things/${ch.id}/${cut}/outline.png`;
    const thingEntry = manifest.entries[`separate-thing-${ch.id}-${cut}`];
    const outlineEntry =
      manifest.entries[`separate-thing-${ch.id}-${cut}-outline`];
    const thingStatus = thingEntry?.status ?? "not-run";
    const outlineStatus = outlineEntry?.status ?? "not-run";

    const statusText =
      thingStatus === "completed" && outlineStatus === "completed"
        ? "painted and outlined (one try); judge by eye beside the finished picture: same thing, whole, no hand or second thing"
        : thingStatus === "completed"
          ? `painted (one try), outline ${outlineStatus}`
          : `thing ${thingStatus}, outline ${outlineStatus}`;

    const line = `${ch.id} ${cut} — ${target.thingLabel} (seed ${String(seed)}): ${statusText}.`;

    return {
      id: target.id,
      characterId: ch.id,
      characterName: ch.name,
      cut,
      item: target.item,
      thingLabel: target.thingLabel,
      seed,
      prompt,
      finishedRelPath,
      thingRelPath,
      outlineRelPath,
      thingStatus,
      outlineStatus,
      line,
    };
  });

  return {
    generatedAt: new Date(options?.nowMs ?? Date.now()).toISOString(),
    note: "One try for each picture, from the accepted finished picture with each cutting picture's own seed. Judge by eye: is it the same thing, is it whole, is there a hand or a second thing in it.",
    items,
  };
}

/**
 * Write `separate-things/results.json` and `separate-things/review.html` showing
 * each of the six separate things beside its finished picture with one plain line.
 */
export function writeSeparateThingsReview(
  outputDir: string,
  options?: {
    acceptedFinished?: Readonly<Record<string, string>>;
    nowMs?: number;
  },
): SeparateThingsReport {
  const report = buildSeparateThingsReport(outputDir, options);
  writeBytesAtomic(
    join(outputDir, SEPARATE_THINGS_RESULTS_REL),
    JSON.stringify(report, null, 2),
  );

  const cards = report.items
    .map((item) => {
      const finHref = `../${item.finishedRelPath}`;
      const thingHref = `../${item.thingRelPath}`;
      const outlineHref = `../${item.outlineRelPath}`;
      const hasThing = existsSync(join(outputDir, item.thingRelPath));
      const hasOutline = existsSync(join(outputDir, item.outlineRelPath));
      return `    <section class="row">
      <h2>${escapeHtml(`${item.characterName} (${item.characterId} ${item.cut}) — ${item.thingLabel}`)}</h2>
      <p class="line">${escapeHtml(item.line)}</p>
      <div class="grid">
        <figure>
          <figcaption>Finished picture</figcaption>
          <img src="${escapeHtml(finHref)}" alt="${escapeHtml(`${item.characterName} finished`)}" />
        </figure>
        <figure>
          <figcaption>Separate thing (seed ${String(item.seed)})</figcaption>
          ${hasThing ? `<img src="${escapeHtml(thingHref)}" alt="${escapeHtml(item.thingLabel)}" />` : `<div class="missing">${escapeHtml(item.thingStatus)}</div>`}
        </figure>
        <figure>
          <figcaption>Outline</figcaption>
          ${hasOutline ? `<img src="${escapeHtml(outlineHref)}" alt="${escapeHtml(`${item.thingLabel} outline`)}" />` : `<div class="missing">${escapeHtml(item.outlineStatus)}</div>`}
        </figure>
      </div>
    </section>`;
    })
    .join("\n");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Separate held things and tails (6 pictures)</title>
  <style>
    body { font-family: system-ui, sans-serif; margin: 24px; background: #14171f; color: #eceff4; }
    h1 { font-size: 20px; margin: 0 0 8px; }
    .note { color: #b7c0d0; margin: 0 0 20px; }
    .row { border: 1px solid #2b3242; border-radius: 8px; padding: 16px; margin-bottom: 16px; background: #1b202b; }
    .row h2 { font-size: 16px; margin: 0 0 6px; }
    .line { margin: 0 0 12px; color: #d8dee9; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; }
    figure { margin: 0; background: #10131a; border: 1px solid #2b3242; border-radius: 6px; padding: 8px; }
    figcaption { font-size: 12px; color: #9aa5b8; margin-bottom: 6px; }
    img { width: 100%; height: auto; display: block; border-radius: 4px; background: #0c0e13; }
    .missing { height: 220px; display: flex; align-items: center; justify-content: center; color: #8c96a8; font-size: 13px; }
  </style>
</head>
<body>
  <h1>Held things and tails as pictures of their own</h1>
  <p class="note">${escapeHtml(report.note)}</p>
${cards}
</body>
</html>
`;

  writeBytesAtomic(join(outputDir, SEPARATE_THINGS_REVIEW_HTML_REL), html);
  return report;
}
