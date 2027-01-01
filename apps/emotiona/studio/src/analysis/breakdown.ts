import {
  compareGenerationDiversity,
  generationRecord,
  invalidGeneration,
  isCount,
  maxOrdinal,
  readGenerationJson,
  requestGeneration,
  requireGenerationOwner,
} from "../runs/client";
import { readDiversityComparison } from "../runs/diversity";
import { conversionStages, maxComposedSteps } from "../round-contract/composed";
import { readSeededRound } from "../round-contract/seeded";
import {
  lessThan,
  product,
  sum,
  type AllocationFraction,
} from "../round-contract/allocation-fraction";
import type { Analysis } from "./evidence";
import type { SampleSelection } from "./sampling";

const zero = { numerator: 0n, denominator: 1n };
const hashPattern = /^[0-9a-f]{64}$/u;

export type RecordedEvent = { ordinal: number; sequence: number };

function array(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value) || value.length > maximum) invalidGeneration();
  return value as unknown[];
}

function integer(value: unknown, maximum: number) {
  if (!isCount(value, maximum)) invalidGeneration();
  return value;
}

function label(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 256)
    invalidGeneration();
  return value;
}

function ratio(value: unknown, probability = false): AllocationFraction {
  const { numerator, denominator } = generationRecord(value);
  const parse = (value: unknown) => {
    if (
      typeof value !== "string" ||
      value.length > 5000 ||
      !/^(0|[1-9][0-9]*)$/u.test(value)
    )
      invalidGeneration();
    return BigInt(value);
  };
  const n = parse(numerator);
  const d = parse(denominator);
  if (!d || (probability && n > d)) invalidGeneration();
  return { numerator: n, denominator: d };
}

function same(a: AllocationFraction, b: AllocationFraction) {
  return a.numerator * b.denominator === b.numerator * a.denominator;
}

function exact(summary: Analysis["final"], payout: string) {
  return summary.ranges
    .flatMap((range) => range.returns)
    .find((row) => row.payout.toString() === payout);
}

export function readBreakdown(
  input: unknown,
  { run }: SampleSelection,
  analysis: Analysis,
  payout: string,
) {
  const raw = generationRecord(input);
  if (
    raw.version !== 1 ||
    raw.inputDigest !== run.inputDigest ||
    raw.resultDigest !== run.resultDigest ||
    raw.payout !== (payout || null)
  )
    invalidGeneration();

  const wire = generationRecord(raw.breakdown);
  const coverage = ratio(wire.coverage, true);
  const missing = ratio(wire.missing, true);
  const unexamined = ratio(wire.unexamined, true);
  const creditedRtp = ratio(wire.creditedRtp);
  const unexaminedRtp = ratio(wire.unexaminedRtp);
  const finalRow = payout ? exact(analysis.final, payout) : undefined;
  const expectedCoverage = payout
    ? (finalRow?.probability ?? zero)
    : analysis.final.coverage;
  const expectedMass = payout
    ? exact(analysis.planned, payout)?.probability
    : { numerator: 1n, denominator: 1n };
  const expectedRtp = payout ? (finalRow?.rtp ?? zero) : analysis.final.rtp;
  if (
    !expectedMass ||
    !same(coverage, expectedCoverage) ||
    !same(creditedRtp, expectedRtp) ||
    !same(sum(coverage, missing), expectedMass) ||
    lessThan(coverage, unexamined)
  )
    invalidGeneration();

  const selectedOutcomes = new Map(
    [...analysis.outcomesByOrdinal].filter(
      ([, outcome]) => !payout || outcome.payout.toString() === payout,
    ),
  );
  const seeds = integer(wire.seeds, selectedOutcomes.size);
  if (seeds !== selectedOutcomes.size) invalidGeneration();
  const eventSequence = (value: unknown) => {
    const sequence = integer(value, maxComposedSteps + 1);
    if (!sequence) invalidGeneration();
    return sequence;
  };
  const references = (value: unknown) =>
    array(value, 3).map((candidate) => {
      const reference = generationRecord(candidate);
      const ordinal = integer(reference.ordinal, maxOrdinal);
      if (!selectedOutcomes.has(ordinal)) invalidGeneration();
      return { ordinal, sequence: eventSequence(reference.sequence) };
    });
  const contribution = (value: unknown) => {
    const row = generationRecord(value);
    return { rtp: ratio(row.rtp), events: references(row.events) };
  };
  const path = (value: unknown) => array(value, 17).map(label);
  const conversion = (value: unknown) => {
    const row = generationRecord(value);
    const stageProbability = array(row.stageProbability, conversionStages).map(
      (share) => ratio(share, true),
    );
    if (stageProbability.length !== conversionStages) invalidGeneration();
    return {
      stageProbability,
      spinsGrantedPerRound: ratio(row.spinsGrantedPerRound),
      crossings: references(row.crossings),
    };
  };
  const awardKeys = new Set<string>();
  const awards = array(wire.awards, 500_000).map((value) => {
    const [key, row] = array(value, 2);
    const award = generationRecord(key);
    const optional = (value: unknown) => (value === null ? null : label(value));
    const decoded = {
      mode: path(award.mode),
      rule: optional(award.rule),
      line: optional(award.line),
      symbol: optional(award.symbol),
    };
    const identity = JSON.stringify(decoded);
    if (awardKeys.has(identity)) invalidGeneration();
    awardKeys.add(identity);
    return { ...decoded, ...contribution(row) };
  });
  if (
    !same(
      awards.reduce((total, row) => sum(total, row.rtp), unexaminedRtp),
      creditedRtp,
    )
  )
    invalidGeneration();
  const allowedTags = new Set([
    "Wild substitution",
    "Shared wild",
    "Truncated award",
    "Original reel grid",
    "Shifted reel grid",
    "First line pay",
    "Longer-run difference",
    "Symbol collection",
    "Opening board",
    "Later boards",
  ]);
  const tags = array(wire.tags, allowedTags.size).map((value) => {
    const [key, row] = array(value, 2);
    const tag = label(key);
    if (!allowedTags.delete(tag)) invalidGeneration();
    return { label: tag, ...contribution(row) };
  });
  const features = array(wire.features, 128).map((value) => {
    const [key, item] = array(value, 2);
    const row = generationRecord(item);
    const entryProbability = ratio(row.entryProbability, true);
    const visitsPerRound = ratio(row.visitsPerRound);
    if (
      lessThan(visitsPerRound, entryProbability) ||
      lessThan(coverage, sum(entryProbability, unexamined))
    )
      invalidGeneration();
    return {
      path: path(key),
      entryProbability,
      visitsPerRound,
      retriggersPerRound: ratio(row.retriggersPerRound),
      resetsPerRound:
        row.resetsPerRound === undefined ? zero : ratio(row.resetsPerRound),
      rtp: ratio(row.rtp),
      entries: references(row.entries),
      retriggers: references(row.retriggers),
      resets: row.resets === undefined ? [] : references(row.resets),
      ...(row.conversion !== undefined && {
        conversion: conversion(row.conversion),
      }),
    };
  });
  const seen = new Set<number>();
  const fingerprints = new Set<string>();
  let unexaminedMass = zero;
  let unexaminedReturn = zero;
  const experiences = array(wire.experiences, seeds).map((value) => {
    const row = generationRecord(value);
    const fingerprint = label(row.fingerprint);
    let weight = zero;
    const events = array(row.events, seeds).map((candidate) => {
      const reference = generationRecord(candidate);
      const ordinal = integer(reference.ordinal, maxOrdinal);
      const outcome = selectedOutcomes.get(ordinal);
      if (!outcome || seen.has(ordinal)) invalidGeneration();
      seen.add(ordinal);
      const sequence =
        reference.sequence === null ? null : eventSequence(reference.sequence);
      weight = sum(weight, outcome.probability);
      if (sequence === null) {
        unexaminedMass = sum(unexaminedMass, outcome.probability);
        unexaminedReturn = sum(
          unexaminedReturn,
          product(outcome.probability, {
            numerator: outcome.payout,
            denominator: analysis.wager,
          }),
        );
      }
      return { ordinal, sequence };
    });
    const chance = ratio(row.chance, true);
    if (
      !hashPattern.test(fingerprint) ||
      fingerprints.has(fingerprint) ||
      !events.length ||
      !same(chance, weight)
    )
      invalidGeneration();
    fingerprints.add(fingerprint);
    return { fingerprint, events, chance };
  });
  if (
    seen.size !== seeds ||
    !same(unexaminedMass, unexamined) ||
    !same(unexaminedReturn, unexaminedRtp)
  )
    invalidGeneration();
  return {
    coverage,
    missing,
    unexamined,
    creditedRtp,
    unexaminedRtp,
    seeds,
    grids: integer(wire.grids, seeds),
    patterns: integer(wire.patterns, seeds),
    awards,
    tags,
    features,
    experiences,
  };
}

export async function loadBreakdown(
  selection: SampleSelection,
  analysis: Analysis,
  payout: string,
  signal: AbortSignal,
) {
  const {
    run: { id, inputDigest, resultDigest },
    owner,
  } = selection;
  const response = await requestGeneration(
    `/api/generation/jobs/${id}/breakdown`,
    signal,
    {
      owner,
      inputDigest,
      resultDigest,
      payout: payout || null,
    },
  );
  const report = readBreakdown(
    await readGenerationJson(response),
    selection,
    analysis,
    payout,
  );
  await requireGenerationOwner(owner, signal);
  return report;
}

export async function loadComparison(
  { owner, run: { id, inputDigest, resultDigest } }: SampleSelection,
  payout: string,
  signal: AbortSignal,
) {
  const data = await compareGenerationDiversity(
    id,
    { owner, inputDigest, resultDigest, payout },
    signal,
  );
  const comparison = readDiversityComparison(data);
  await requireGenerationOwner(owner, signal);
  return comparison;
}

export async function readRecordedRound(
  { owner, run: { id } }: SampleSelection,
  analysis: Analysis,
  reference: RecordedEvent,
  signal: AbortSignal,
) {
  const outcome = analysis.outcomesByOrdinal.get(reference.ordinal);
  if (!outcome?.traceHash) invalidGeneration();
  await requireGenerationOwner(owner, signal);
  const response = await requestGeneration(
    `/api/generation/jobs/${id}/trace/${reference.ordinal}`,
    signal,
  );
  const bytes = await response.arrayBuffer();
  if (bytes.byteLength > 8 * 1024 * 1024) invalidGeneration();
  // Match the generation contract's domain-separated hash of the exact ledger.
  const domain = new TextEncoder().encode("emotiona-lines-trace-v1\0");
  const preimage = new Uint8Array(domain.length + bytes.byteLength);
  preimage.set(domain);
  preimage.set(new Uint8Array(bytes), domain.length);
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", preimage),
  );
  const hash = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  if (hash !== outcome.traceHash) invalidGeneration();
  const raw: unknown = JSON.parse(new TextDecoder().decode(bytes));
  const { events } = readSeededRound(raw);
  if (
    generationRecord(raw).snapshotId !== analysis.mathHash ||
    events.at(-1)?.runningTotal !== outcome.payout ||
    !events[reference.sequence]
  )
    invalidGeneration();
  await requireGenerationOwner(owner, signal);
  return events;
}

export type Breakdown = Awaited<ReturnType<typeof loadBreakdown>>;
