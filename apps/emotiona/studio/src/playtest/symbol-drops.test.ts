import { projectRoundTimeline, verifyArchive } from "@emotiona/consumer";
import { expect, it } from "vitest";
import definition from "../../../../../libs/emotiona/contract/tests/fixtures/symbol-drops-v8.json";
import goldenBase64 from "../../../../../libs/emotiona/export/tests/fixtures/run-v8-symbol-drops.tar?base64";
import { previewDefinition } from "../library/imports";
import { eventTitle, projectFrame } from "../round-player/frame";
import { readPlayback } from "../round-player/source";
import { playtestBeats } from "../verifier/round-motion";
import { buildPlaytestChoreography } from "./choreography";
import { stepMotion } from "./motion";

function golden() {
  const bytes = Uint8Array.from(atob(goldenBase64), (char) =>
    char.charCodeAt(0),
  );
  const verified = verifyArchive(bytes);
  if (!verified.ok || verified.archive.kind !== "run-package")
    throw new Error("expected a run package");
  const index = verified.archive.rounds.findIndex(
    (round) => round["total"] === "14000000",
  );
  return { archive: verified.archive, index };
}

function playback() {
  const { archive, index } = golden();
  const round = archive.rounds[index]!;
  return readPlayback({ kind: "natural", protocol: "seeded-v1", round });
}

it("steps Playtest through every board and highlights only paid lines", () => {
  const { steps } = buildPlaytestChoreography(
    {
      index: 0,
      seedTag: "00000000",
      payout: 14_000_000n,
      featureEntries: 0,
      snapshotId: "0".repeat(64),
      seed: [],
      playback: playback(),
    },
    previewDefinition(JSON.stringify(definition)),
  );
  const boards = steps.filter(({ motion }) =>
    motion?.operation.startsWith("symbol-"),
  );
  expect(boards.map(({ motion }) => motion!.operation)).toEqual([
    "symbol-leave",
    "symbol-fall",
    "symbol-leave",
    "symbol-fall",
    "symbol-leave",
    "symbol-fall",
  ]);
  expect(boards[0]?.chips.map(({ text }) => text)).toContain(
    "Collect ×1 collector · +3×",
  );
  expect(boards[0]?.hudBadge).toBe("Value symbols leave");
  expect(boards[1]?.hudBadge).toBe("Symbols fall");
  // The third board repeats the run that the second paid in full.
  expect(boards[3]?.winCells.size).toBe(0);
  expect(boards[1]?.winCells.size).toBe(4);
  const motions = boards.map((step) =>
    stepMotion(
      step,
      steps[steps.indexOf(step) - 1] ?? step,
      undefined,
      1,
      steps[steps.indexOf(step) + 1]?.motion?.operation,
    ).map(
      (beat) => beat.frame,
    ),
  );
  // The opening board shows its paid line before its value symbols leave.
  expect(motions[0]?.map(({ motionLabel }) => motionLabel)).toEqual([
    "Highlight paid lines",
    "Effect · Value symbols leave",
  ]);
  expect(motions[0]?.[0]?.winCells?.size).toBe(3);
  expect(motions[4]?.map(({ motionLabel }) => motionLabel)).toEqual([
    "Effect · Value symbols leave",
  ]);
  const falling = [...(motions[1]?.[0]?.cellMotions?.values() ?? [])];
  expect(falling.some(({ durationMs }) => durationMs > 0)).toBe(true);
});

it("names each drop in replay and animates the clear and the fall", () => {
  const { archive, index } = golden();
  const frames = projectRoundTimeline(archive, index);
  const titles = frames
    .filter(({ transformation }) => transformation)
    .map(({ title }) => title);
  expect(titles.slice(0, 2)).toEqual([
    "Value symbols leave · ×1 collector",
    "Symbols fall",
  ]);
  const labels = [...playtestBeats(frames, 1)].map(({ label }) => label);
  expect(labels).toContain("Effect · Value symbols leave");
  expect(labels).toContain("Effect · Symbols fall");
});

it("highlights only paid lines in the Studio round player", () => {
  const recorded = playback();
  const evaluations = recorded.events.filter(
    ({ payload }) => payload.kind === "win-rules-evaluated",
  );
  expect(
    evaluations.map((event) => projectFrame(recorded, event).positions.size),
  ).toEqual([3, 4, 0, 0]);
  const titles = recorded.events
    .filter(({ payload }) => payload.kind === "grid-transformed")
    .map(({ payload }) => eventTitle(payload));
  expect(titles.slice(0, 2)).toEqual([
    "Value symbols leave · ×1 collector",
    "Symbols fall",
  ]);
});
