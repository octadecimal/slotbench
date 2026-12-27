import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { problems, readMotion, type Movement } from "@slotbench/motion";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import { compileMoveSelection, MOVE_NAMES } from "./moves.js";
import { createFakeProvider, runTrial } from "./runner.js";
import {
  scoreChangeRequest,
  scoreFourVersionsDifferVisibly,
  scoreJoints,
  scorePicturePair,
  validateAndRepairClip,
} from "./scoring.js";
import { getSubject, SUBJECTS } from "./subjects.js";

describe("Stage A fixed set and schemas", () => {
  it("has 8 subjects (4 trial, 4 new), 24 cases, 30 change requests (6 effect), and 12 picture pairs", () => {
    expect(SUBJECTS).toHaveLength(8);
    expect(SUBJECTS.filter((s) => s.source === "trial")).toHaveLength(4);
    expect(SUBJECTS.filter((s) => s.source !== "trial")).toHaveLength(4);
    expect(FIXED_CASES).toHaveLength(24);
    expect(CHANGE_REQUESTS).toHaveLength(30);
    expect(CHANGE_REQUESTS.filter((c) => c.kind === "effect")).toHaveLength(6);
    expect(PICTURE_PAIRS).toHaveLength(12);
    expect(
      PICTURE_PAIRS.filter((p) => p.source === "trial-redraw"),
    ).toHaveLength(6);
    expect(PICTURE_PAIRS.filter((p) => p.source === "made-up")).toHaveLength(6);
  });

  it("all 8 subject rigs and 30 change request base documents pass readMotion and problems", () => {
    for (const s of SUBJECTS) {
      const doc = readMotion({ schemaVersion: 1, rigs: [s.rig], clips: [] });
      expect(problems(doc)).toEqual([]);
    }
    for (const req of CHANGE_REQUESTS) {
      const doc = readMotion(req.baseDocument);
      expect(problems(doc)).toEqual([]);
    }
  });

  it("compiles all 25 known moves to valid Movement clips", () => {
    expect(MOVE_NAMES).toHaveLength(25);
    const subj = getSubject("clockwork-owl");
    for (const move of MOVE_NAMES) {
      const clip = compileMoveSelection(
        {
          move,
          boneIds: [subj.rig.bones[1]!.id],
          lengthMs: 1200,
          holdMs: 100,
          strength: 1,
          easing: "soft",
          loop: false,
        },
        subj.rig,
        `clip-${move}`,
        move,
      );
      const doc = readMotion({
        schemaVersion: 1,
        rigs: [subj.rig],
        clips: [clip],
      });
      expect(problems(doc)).toEqual([]);
    }
  });
});

describe("Scoring rules", () => {
  it("allows at most one automatic repair and rejects unfixable clips", () => {
    const subj = getSubject("gen-scarab");
    const fenced =
      "```json\n" +
      JSON.stringify({
        length: 1000,
        strength: 1,
        hold: 0,
        easing: "soft",
        bones: [
          {
            boneId: "crest",
            keys: [
              { at: 0, pose: [0, 0, 0, 1, 1] },
              { at: 1, pose: [0, 0, 0.2, 1, 1] },
            ],
          },
        ],
      }) +
      "\n```";
    const ok = validateAndRepairClip(fenced, subj.rig, "c1", "c1", "direct");
    expect(ok.valid).toBe(true);
    expect(ok.repairCount).toBe(1);

    const bad = validateAndRepairClip(
      "{not json",
      subj.rig,
      "c2",
      "c2",
      "direct",
    );
    expect(bad.valid).toBe(false);
  });

  it("detects when 4 versions differ visibly vs when two are identical", () => {
    const subj = getSubject("emerald-crown");
    const clips: Movement[] = [0, 1, 2, 3].map((v) =>
      compileMoveSelection(
        {
          move: MOVE_NAMES[v * 4]!,
          boneIds: ["crown"],
          lengthMs: 900 + v * 300,
          holdMs: 0,
          strength: 0.8 + v * 0.25,
          easing: "soft",
          loop: false,
        },
        subj.rig,
        `v${v}`,
        `v${v}`,
      ),
    );
    expect(scoreFourVersionsDifferVisibly(subj.rig, clips)).toBe(true);
    expect(
      scoreFourVersionsDifferVisibly(subj.rig, [
        clips[0]!,
        clips[0]!,
        clips[2]!,
        clips[3]!,
      ]),
    ).toBe(false);
  });

  it("fails change requests that mutate another clip", () => {
    const req = CHANGE_REQUESTS[0]!;
    const modified = structuredClone(req.baseDocument);
    const target = modified.clips[0];
    const companion = modified.clips[1];
    if (target?.kind === "movement") target.length = 2400;
    if (companion?.kind === "movement") companion.length = 9999; // forbidden mutation of another clip
    const res = scoreChangeRequest(req, modified);
    expect(res.passed).toBe(false);
    expect(res.changedOtherClip).toBe(true);
  });

  it("normalizes joint distance by bounding-box height and checks picture pair recall", () => {
    const subj = getSubject("gen-scarab");
    const perfect = subj.markedJoints.map((j) => ({
      name: j.name,
      x: j.joint.x,
      y: j.joint.y,
    }));
    const worseBaseline = subj.markedJoints.map((j) => ({
      name: j.name,
      joint: { x: j.joint.x + 40, y: j.joint.y },
    }));
    const jointScore = scoreJoints(
      subj.markedJoints,
      perfect,
      worseBaseline,
      subj.bbox,
    );
    expect(jointScore.modelMeanNorm).toBe(0);
    expect(jointScore.beatsBaseline).toBe(true);

    const pair = PICTURE_PAIRS[0]!;
    const pairScore = scorePicturePair(pair, [...pair.listedChanges]);
    expect(pairScore.passed).toBe(true);
    expect(pairScore.recall).toBe(1);
    expect(pairScore.falseChanges).toBe(0);
  });
});

describe("Resumable runner with fake model", () => {
  it("stops on task/budget limit, resumes without repeating finished cases, and completes all tasks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "motion-trial-"));
    try {
      const provider = createFakeProvider();
      const part1 = await runTrial({
        provider,
        stateDir: dir,
        maxTasks: 15,
      });
      expect(part1.completedNow).toBe(15);
      expect(part1.stoppedByBudget).toBe(true);

      const part2 = await runTrial({
        provider,
        stateDir: dir,
      });
      // Total tasks: 24*4*2 (192) + 30 + 8 + 12 = 242
      expect(part2.totalCompleted).toBe(242);
      expect(part2.completedNow).toBe(242 - 15);
      expect(part2.stoppedByBudget).toBe(false);
      expect(part2.records.filter((r) => !r.valid)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
