import { z } from 'zod';
import type { Arm } from '../tools/trial-layers.ts';

/** What every marker answers about each screen: true for a fault, null where the question doesn't apply. */
export const judged = Object.freeze(['reels', 'frameBehind', 'foregroundHidden', 'reelsHidden', 'layers', 'drift'] as const);
export type Judged = typeof judged[number];
/** Rows no marker sees. */
export type Row = Judged | 'built' | 'conceptCheck' | 'atRest';
export const rows: readonly Row[] = Object.freeze(['built', 'conceptCheck', ...judged, 'atRest']);

const answer = z.boolean().nullable();
export const Marks = z.strictObject({
  reels: answer, frameBehind: answer, foregroundHidden: answer, reelsHidden: answer, layers: answer, drift: answer,
  note: z.string(),
});
export type Marks = z.infer<typeof Marks>;

/** One method on one concept and seed. */
export type Outcome = {
  arm: Arm;
  /** The concept was made to have no frame. */
  frameless: boolean;
  /** Why the method's concept check turned the concept down. */
  refused?: string | undefined;
  /** Why there is no screen for any other reason. */
  failed?: string | undefined;
  screen?: {
    frameSeparated: boolean;
    /** Slice 2a's check at rest and with the reels moved half a cell. */
    reels: { rest: { passes: boolean; fits: boolean }; spin: { passes: boolean; fits: boolean } };
    /** Slice 3's count of pixels that no soft edge explains. Absent for the baseline, which repaints everything. */
    unexplained?: number | undefined;
  } | undefined;
  /** One entry for each marker. */
  marks: readonly Marks[];
};

/** `faulty` is undefined where the row doesn't apply. `split` says the markers disagreed, which counts as a fault. */
export type Verdict = { row: Row; faulty: boolean | undefined; split?: boolean };

export function score(outcome: Outcome): Verdict[] {
  const { arm, frameless, refused, failed, screen, marks } = outcome;
  if (Number(!!screen) + Number(refused !== undefined) + Number(failed !== undefined) !== 1) {
    throw new Error('Expected a screen, a refusal or a failure');
  }
  if (screen && marks.length < 2) throw new Error('A screen needs at least two markers');
  if (!screen && marks.length) throw new Error('Only a screen can be marked');
  if (arm === 'today' && refused !== undefined) throw new Error('The baseline has no concept check');
  const checked = arm !== 'today' && failed === undefined;
  const verdicts: Verdict[] = [
    { row: 'built', faulty: failed !== undefined },
    { row: 'conceptCheck', faulty: checked ? (refused !== undefined) !== frameless : undefined },
  ];
  for (const row of judged) {
    const answers = marks.map(mark => mark[row]);
    const asked = !!screen && (row !== 'reelsHidden' || screen.frameSeparated);
    if (asked && answers.includes(null)) throw new Error('A marker left out ' + row);
    const seen = asked && answers.includes(true);
    const measured = row === 'reels' && screen ? !screen.reels.rest.passes || !screen.reels.spin.passes : false;
    verdicts.push({ row, faulty: asked ? seen || measured : undefined, ...(seen && answers.includes(false) && { split: true }) });
  }
  verdicts.push({ row: 'atRest', faulty: screen?.unexplained === undefined ? undefined : screen.unexplained > 0 });
  return verdicts;
}

export type Count = { faults: number; of: number; split: number };

/** Counts for each method. Nothing is left out: every outcome adds to `runs` and to each row that applies to it. */
export function tally(outcomes: readonly Outcome[]) {
  const arms = new Map<Arm, { runs: number; screens: number; frameKept: number; misplaced: number; clean: number; rows: Record<Row, Count> }>();
  for (const outcome of outcomes) {
    const { arm, screen } = outcome;
    const counts = arms.get(arm) ?? { runs: 0, screens: 0, frameKept: 0, misplaced: 0, clean: 0,
      rows: Object.fromEntries(rows.map(row => [row, { faults: 0, of: 0, split: 0 }])) as Record<Row, Count> };
    arms.set(arm, counts);
    counts.runs++;
    const verdicts = score(outcome);
    if (screen) {
      counts.screens++;
      if (!screen.frameSeparated) counts.frameKept++;
      if (!screen.reels.rest.fits || !screen.reels.spin.fits) counts.misplaced++;
      if (!verdicts.some(({ faulty }) => faulty)) counts.clean++;
    }
    for (const { row, faulty, split } of verdicts) {
      if (faulty === undefined) continue;
      counts.rows[row].of++;
      if (faulty) counts.rows[row].faults++;
      if (split) counts.rows[row].split++;
    }
  }
  return arms;
}
