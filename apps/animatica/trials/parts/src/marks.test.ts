import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import {
  applyAbsentToMarksDir,
  checkHandMarks,
  computeMarksSha256,
  findDuplicateJsonKeys,
  getPicturePresence,
  readAndVerifyMarksFile,
  renderGridPicture,
  renderMarksOverlay,
  sealHandMarks,
  validateMarksOrderBatch,
  type HandMarksPayload,
} from "./marks.js";

function makePolygonPoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  count = 12,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    pts.push([
      Math.round(cx + Math.cos(a) * rx),
      Math.round(cy + Math.sin(a) * ry),
    ]);
  }
  return pts;
}

function makeRectPolygon(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Array<[number, number]> {
  const xm1 = Math.round(x0 + (x1 - x0) / 3);
  const xm2 = Math.round(x0 + ((x1 - x0) * 2) / 3);
  const ym1 = Math.round(y0 + (y1 - y0) / 3);
  const ym2 = Math.round(y0 + ((y1 - y0) * 2) / 3);
  return [
    [x0, y0],
    [xm1, y0],
    [xm2, y0],
    [x1, y0],
    [x1, ym1],
    [x1, ym2],
    [x1, y1],
    [xm2, y1],
    [xm1, y1],
    [x0, y1],
    [x0, ym2],
    [x0, ym1],
  ];
}

describe("unified marks reader, overlap depth, kind checks, and overlays", () => {
  it("validates sealed full and joints-only marks and rejects bad JSON, seal, pose, time, kind, and degenerate polygons", async () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-marks-chk-"));
    try {
      const basePath = join(dir, "base.png");
      await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 4,
          background: { r: 40, g: 45, b: 55, alpha: 255 },
        },
      })
        .png()
        .toFile(basePath);
      const imageSha256 = createHash("sha256")
        .update(readFileSync(basePath))
        .digest("hex");

      const payload: HandMarksPayload = {
        characterId: "04-rabbit-cook",
        mode: "full",
        imageRelPath: "base.png",
        imageSha256,
        width: 256,
        height: 256,
        orderIndex: 0,
        markedAt: "2026-12-28T22:00:00Z",
        correctedOnce: true,
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-arm": makePolygonPoints(70, 120, 18, 10, 12),
          "right-arm": makePolygonPoints(186, 120, 18, 10, 12),
        },
        joints: {
          neck: [128, 65],
          "left-shoulder": [95, 115],
          "right-shoulder": [161, 115],
        },
      };

      const sealed = sealHandMarks(payload);
      const marksPath = join(dir, "marks.json");
      writeFileSync(marksPath, JSON.stringify(sealed, null, 2));

      const ok = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "marks.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
        expectedNotBeforeIso: "2026-12-28T21:59:00Z",
      });
      expect(ok.valid).toBe(true);

      // Missing marks file
      const missingRes = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "missing-marks.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
      });
      expect(missingRes.valid).toBe(false);
      expect(missingRes.errors[0]).toContain("missing marks file");

      // Non-JSON marks file ("not json")
      writeFileSync(join(dir, "bad.json"), "not json");
      const badJsonRes = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "bad.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
      });
      expect(badJsonRes.valid).toBe(false);
      expect(badJsonRes.errors[0]).toContain("invalid JSON");

      // Marked before pose creation time
      const tooEarly = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "marks.json",
        expectedCharacterId: "04-rabbit-cook",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: false,
        expectedNotBeforeIso: "2026-12-28T22:01:00Z",
      });
      expect(tooEarly.valid).toBe(false);
      expect(tooEarly.errors.join(" ")).toContain(
        "precedes pose creation time",
      );

      // Wrong expected pose / character / mode
      const wrongPose = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "marks.json",
        expectedCharacterId: "05-short-viking",
        expectedKind: "upright",
        expectedMode: "joints-only",
        expectedImageRelPath: "other.png",
        requireTail: false,
        requireProp: false,
      });
      expect(wrongPose.valid).toBe(false);
      expect(wrongPose.errors.join(" ")).toContain("characterId mismatch");
      expect(wrongPose.errors.join(" ")).toContain("mode mismatch");
      expect(wrongPose.errors.join(" ")).toContain("imageRelPath mismatch");

      // Tampered checksum fails
      expect(
        (await checkHandMarks({ ...sealed, marksSha256: "b".repeat(64) }))
          .valid,
      ).toBe(false);

      // Invalid timestamps fail
      expect(
        (
          await checkHandMarks(
            sealHandMarks({ ...payload, markedAt: "not-a-date" }),
          )
        ).valid,
      ).toBe(false);
      expect(
        (await checkHandMarks(sealHandMarks({ ...payload, markedAt: "2026" })))
          .valid,
      ).toBe(false);

      // 12 copies of one point fails (degenerate polygon)
      const degen = sealHandMarks({
        ...payload,
        parts: {
          ...payload.parts,
          head: Array.from({ length: 12 }, () => [50, 50] as [number, number]),
        },
      });
      expect((await checkHandMarks(degen)).valid).toBe(false);

      // Nonexistent image fails when baseDir is provided
      const missingImg = sealHandMarks({
        ...payload,
        imageRelPath: "missing.png",
      });
      expect((await checkHandMarks(missingImg, { baseDir: dir })).valid).toBe(
        false,
      );

      // requireTail checks both tail-root joint and tail part; requireProp checks prop
      expect((await checkHandMarks(sealed, { requireTail: true })).valid).toBe(
        false,
      );
      expect((await checkHandMarks(sealed, { requireProp: true })).valid).toBe(
        false,
      );

      // Bird & four-legs kinds enforce wings and front legs from the single kind table
      const birdMarks = sealHandMarks({
        ...payload,
        characterId: "03-pirate-parrot",
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-wing": makePolygonPoints(70, 120, 18, 10, 12),
          "right-wing": makePolygonPoints(186, 120, 18, 10, 12),
        },
      });
      expect((await checkHandMarks(birdMarks, { kind: "bird" })).valid).toBe(
        true,
      );
      // Four-legs marks missing front legs fail
      const missingFrontLegs = sealHandMarks({
        ...payload,
        characterId: "06-tabby-cat",
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
        },
      });
      expect(
        (await checkHandMarks(missingFrontLegs, { kind: "four-legs" })).valid,
      ).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects identical polygons and overlaps > 12 px while allowing <= 12 px overlap (Finding 7)", async () => {
    const basePayload: Omit<HandMarksPayload, "parts"> = {
      characterId: "05-short-viking",
      mode: "full",
      imageRelPath: "pose-1.png",
      imageSha256: "a".repeat(64),
      width: 256,
      height: 256,
      orderIndex: 0,
      markedAt: "2026-12-28T22:00:00Z",
      correctedOnce: true,
      joints: {
        neck: [128, 60],
        "left-shoulder": [90, 110],
        "right-shoulder": [166, 110],
      },
    };

    // Four identical valid polygons MUST fail
    const samePoly = makePolygonPoints(128, 128, 30, 30, 12);
    const identical = sealHandMarks({
      ...basePayload,
      parts: {
        head: samePoly,
        body: samePoly,
        "left-arm": samePoly,
        "right-arm": samePoly,
      },
    });
    const identicalRes = await checkHandMarks(identical);
    expect(identicalRes.valid).toBe(false);

    // Two 50x100 rectangles overlapping by 20 pixels MUST fail
    const overlap20 = sealHandMarks({
      ...basePayload,
      parts: {
        head: makeRectPolygon(20, 20, 70, 120),
        body: makeRectPolygon(50, 20, 100, 120),
        "left-arm": makeRectPolygon(130, 20, 170, 60),
        "right-arm": makeRectPolygon(180, 20, 220, 60),
      },
    });
    const res20 = await checkHandMarks(overlap20);
    expect(res20.valid).toBe(false);
    expect(res20.errors.join(" ")).toContain("overlaps neighboring");

    // 12-pixel overlap (exact limit) MUST pass
    const overlap12 = sealHandMarks({
      ...basePayload,
      parts: {
        head: makeRectPolygon(20, 20, 70, 120),
        body: makeRectPolygon(58, 20, 108, 120),
        "left-arm": makeRectPolygon(130, 20, 170, 60),
        "right-arm": makeRectPolygon(180, 20, 220, 60),
      },
    });
    expect((await checkHandMarks(overlap12)).valid).toBe(true);

    // 13-pixel overlap (just outside limit) MUST fail
    const overlap13 = sealHandMarks({
      ...basePayload,
      parts: {
        head: makeRectPolygon(20, 20, 70, 120),
        body: makeRectPolygon(57, 20, 107, 120),
        "left-arm": makeRectPolygon(130, 20, 170, 60),
        "right-arm": makeRectPolygon(180, 20, 220, 60),
      },
    });
    expect((await checkHandMarks(overlap13)).valid).toBe(false);
  });

  it("renders a 64px grid picture and an overlay PNG", async () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-marks-"));
    try {
      const basePath = join(dir, "base.png");
      const gridPath = join(dir, "grid.png");
      const overlayPath = join(dir, "overlay.png");

      await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 4,
          background: { r: 40, g: 45, b: 55, alpha: 255 },
        },
      })
        .png()
        .toFile(basePath);

      const gridBuf = await renderGridPicture(basePath, gridPath, 64);
      expect((await sharp(gridBuf).metadata()).width).toBe(256);

      const sealed = sealHandMarks({
        characterId: "04-rabbit-cook",
        mode: "full",
        imageRelPath: "base.png",
        imageSha256: "c".repeat(64),
        width: 256,
        height: 256,
        orderIndex: 0,
        markedAt: "2026-12-28T22:00:00Z",
        correctedOnce: false,
        parts: {
          head: makePolygonPoints(128, 50, 24, 24, 12),
          body: makePolygonPoints(128, 140, 30, 50, 12),
          "left-arm": makePolygonPoints(70, 120, 18, 10, 12),
          "right-arm": makePolygonPoints(186, 120, 18, 10, 12),
        },
        joints: {
          neck: [128, 76],
          "left-shoulder": [98, 115],
          "right-shoulder": [158, 115],
        },
      });

      const overlayBuf = await renderMarksOverlay(
        basePath,
        sealed,
        overlayPath,
      );
      expect((await sharp(overlayBuf).metadata()).height).toBe(256);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("enforces blind timestamp windows, non-future markedAt, duplicate JSON keys, alias collisions, unique orderIndex, and prop carryingArm (C2 points 9 & 11)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-marks-c2-"));
    try {
      const basePath = join(dir, "base.png");
      await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 4,
          background: { r: 40, g: 45, b: 55, alpha: 255 },
        },
      })
        .png()
        .toFile(basePath);
      const imageSha256 = createHash("sha256")
        .update(readFileSync(basePath))
        .digest("hex");

      const basePayload: HandMarksPayload = {
        characterId: "01-fox-wizard",
        mode: "full",
        imageRelPath: "base.png",
        imageSha256,
        width: 256,
        height: 256,
        orderIndex: 2,
        markedAt: "2026-12-28T22:00:00Z",
        correctedOnce: true,
        carryingArm: "left-arm",
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-arm": makePolygonPoints(70, 120, 18, 10, 12),
          "right-arm": makePolygonPoints(186, 120, 18, 10, 12),
          prop: makePolygonPoints(30, 120, 12, 12, 12),
        },
        joints: {
          neck: [128, 65],
          "left-shoulder": [95, 115],
          "right-shoulder": [161, 115],
        },
      };

      const fixedNow = Date.parse("2026-12-28T22:10:00Z");

      // Valid blind window + valid carryingArm passes
      const okSealed = sealHandMarks(basePayload);
      const okRes = await checkHandMarks(okSealed, {
        baseDir: dir,
        kind: "upright",
        requireProp: true,
        expectedNotBeforeIso: "2026-12-28T21:55:00Z",
        expectedNotAfterIso: "2026-12-28T22:05:00Z",
        nowMs: fixedNow,
      });
      expect(okRes.valid).toBe(true);

      // Point 9: Future markedAt rejected
      const futureSealed = sealHandMarks({
        ...basePayload,
        markedAt: "2035-01-01T00:00:00Z",
      });
      const futureRes = await checkHandMarks(futureSealed, {
        baseDir: dir,
        kind: "upright",
        requireProp: true,
        nowMs: fixedNow,
      });
      expect(futureRes.valid).toBe(false);
      expect(futureRes.errors.join(" ")).toContain("in the future");

      // Point 9: markedAt AFTER method run time rejected
      const afterMethodRes = await checkHandMarks(okSealed, {
        baseDir: dir,
        kind: "upright",
        requireProp: true,
        expectedNotBeforeIso: "2026-12-28T21:55:00Z",
        expectedNotAfterIso: "2026-12-28T21:59:00Z",
        nowMs: fixedNow,
      });
      expect(afterMethodRes.valid).toBe(false);
      expect(afterMethodRes.errors.join(" ")).toContain(
        "not older than method start time",
      );

      // Point 9: Duplicate joint alias (Head + neck) rejected
      const aliasDup = sealHandMarks({
        ...basePayload,
        joints: {
          ...basePayload.joints,
          Head: [128, 66],
        },
      });
      const aliasRes = await checkHandMarks(aliasDup, {
        baseDir: dir,
        kind: "upright",
        requireProp: true,
        nowMs: fixedNow,
      });
      expect(aliasRes.valid).toBe(false);
      expect(aliasRes.errors.join(" ")).toContain("duplicate joint");

      // Point 9: Raw duplicate JSON key rejected before JSON.parse silently drops the first
      const rawDupText = JSON.stringify(okSealed).replace(
        '"neck":[128,65]',
        '"neck":[128,65],"neck":[120,60]',
      );
      expect(findDuplicateJsonKeys(rawDupText)).toContain("neck");
      writeFileSync(join(dir, "dup-key.json"), rawDupText);
      const dupKeyRes = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "dup-key.json",
        expectedCharacterId: "01-fox-wizard",
        expectedKind: "upright",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: false,
        requireProp: true,
        nowMs: fixedNow,
      });
      expect(dupKeyRes.valid).toBe(false);
      expect(dupKeyRes.errors.join(" ")).toContain("duplicate JSON keys");

      // Point 9: Unique & in-range orderIndex batch validation
      const batchErrs = validateMarksOrderBatch(
        [
          { path: "a/marks.json", orderIndex: 3 },
          { path: "b/marks.json", orderIndex: 3 },
          { path: "c/marks.json", orderIndex: 999 },
        ],
        60,
      );
      expect(batchErrs.get("a/marks.json")?.join(" ")).toContain(
        "duplicate orderIndex",
      );
      expect(batchErrs.get("b/marks.json")?.join(" ")).toContain(
        "duplicate orderIndex",
      );
      expect(batchErrs.get("c/marks.json")?.join(" ")).toContain(
        "out of range",
      );
      expect(
        validateMarksOrderBatch(
          [
            { path: "a/marks.json", orderIndex: 0 },
            { path: "b/marks.json", orderIndex: 1 },
          ],
          60,
        ).size,
      ).toBe(0);

      // Point 11: Missing carryingArm on prop character refused; invalid carryingArm refused; sealed under marksSha256
      const withoutCarrying: HandMarksPayload = { ...basePayload };
      delete withoutCarrying.carryingArm;
      const missingCarryingRes = await checkHandMarks(
        sealHandMarks(withoutCarrying),
        { baseDir: dir, kind: "upright", requireProp: true, nowMs: fixedNow },
      );
      expect(missingCarryingRes.valid).toBe(false);
      expect(missingCarryingRes.errors.join(" ")).toContain("carryingArm");

      const badCarryingRes = await checkHandMarks(
        sealHandMarks({ ...basePayload, carryingArm: "head" }),
        { baseDir: dir, kind: "upright", requireProp: true, nowMs: fixedNow },
      );
      expect(badCarryingRes.valid).toBe(false);
      expect(badCarryingRes.errors.join(" ")).toContain("carryingArm");

      // Tampering carryingArm without re-sealing invalidates marksSha256
      const tamperedCarrying = await checkHandMarks(
        { ...okSealed, carryingArm: "right-arm" },
        { baseDir: dir, kind: "upright", requireProp: true, nowMs: fixedNow },
      );
      expect(tamperedCarrying.valid).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("validates absent items, keeps checksums without absent, rejects absent+marked or disallowed absent, and applies absent.json", async () => {
    const dir = mkdtempSync(join(tmpdir(), "parts-marks-absent-"));
    try {
      const basePath = join(dir, "base.png");
      await sharp({
        create: {
          width: 256,
          height: 256,
          channels: 4,
          background: { r: 40, g: 45, b: 55, alpha: 255 },
        },
      })
        .png()
        .toFile(basePath);
      const imageSha256 = createHash("sha256")
        .update(readFileSync(basePath))
        .digest("hex");
      const fixedNow = Date.parse("2026-12-29T10:00:00Z");

      const baseCatPayload: HandMarksPayload = {
        characterId: "06-tabby-cat",
        mode: "full",
        imageRelPath: "base.png",
        imageSha256,
        width: 256,
        height: 256,
        orderIndex: 1,
        markedAt: "2026-12-29T03:00:00Z",
        correctedOnce: true,
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-front-leg": makePolygonPoints(70, 120, 18, 10, 12),
          "right-front-leg": makePolygonPoints(186, 120, 18, 10, 12),
        },
        joints: {
          neck: [128, 65],
          "left-shoulder": [95, 115],
          "right-shoulder": [161, 115],
        },
      };

      // Checksum without absent matches raw payload JSON without any absent key
      const sealedWithoutAbsent = sealHandMarks(baseCatPayload);
      expect("absent" in sealedWithoutAbsent).toBe(false);
      expect(sealedWithoutAbsent.marksSha256).toBe(
        computeMarksSha256(baseCatPayload),
      );

      // Without absent, missing tail is refused
      expect(
        (
          await checkHandMarks(sealedWithoutAbsent, {
            baseDir: dir,
            kind: "four-legs",
            requireTail: true,
            requireProp: false,
            nowMs: fixedNow,
          })
        ).valid,
      ).toBe(false);

      // With absent: [{ item: "tail", why }], cat without tail passes and getPicturePresence reports hasTail=false
      const catAbsentTail = sealHandMarks({
        ...baseCatPayload,
        absent: [
          {
            item: "tail",
            why: "Painter stood the cat upright and omitted the tail.",
          },
        ],
      });
      expect(
        getPicturePresence({ hasTail: true, hasProp: false }, catAbsentTail)
          .hasTail,
      ).toBe(false);
      expect(
        (
          await checkHandMarks(catAbsentTail, {
            baseDir: dir,
            kind: "four-legs",
            requireTail: true,
            requireProp: false,
            nowMs: fixedNow,
          })
        ).valid,
      ).toBe(true);

      // Absent tail + marked tail-root joint or tail part is refused
      const absentTailWithJoint = sealHandMarks({
        ...baseCatPayload,
        absent: [{ item: "tail", why: "No tail visible in the picture." }],
        joints: { ...baseCatPayload.joints, "tail-root": [128, 180] },
      });
      const resTailJoint = await checkHandMarks(absentTailWithJoint, {
        baseDir: dir,
        kind: "four-legs",
        requireTail: true,
        nowMs: fixedNow,
      });
      expect(resTailJoint.valid).toBe(false);
      expect(resTailJoint.errors.join(" ")).toContain("tail-root");

      const absentTailWithPart = sealHandMarks({
        ...baseCatPayload,
        absent: [{ item: "tail", why: "No tail visible in the picture." }],
        parts: {
          ...baseCatPayload.parts,
          tail: makePolygonPoints(180, 180, 14, 14, 12),
        },
      });
      const resTailPart = await checkHandMarks(absentTailWithPart, {
        baseDir: dir,
        kind: "four-legs",
        requireTail: true,
        nowMs: fixedNow,
      });
      expect(resTailPart.valid).toBe(false);
      expect(resTailPart.errors.join(" ")).toContain('part "tail"');

      // Absent prop needs no carryingArm; absent prop WITH carryingArm or prop part is refused
      const gardenerAbsentProp = sealHandMarks({
        ...baseCatPayload,
        characterId: "07-gardener-woman",
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-arm": makePolygonPoints(70, 120, 18, 10, 12),
          "right-arm": makePolygonPoints(186, 120, 18, 10, 12),
        },
        absent: [
          {
            item: "prop",
            why: "Both hands are empty; lantern was omitted.",
          },
        ],
      });
      expect(
        (
          await checkHandMarks(gardenerAbsentProp, {
            baseDir: dir,
            kind: "upright",
            requireTail: false,
            requireProp: true,
            nowMs: fixedNow,
          })
        ).valid,
      ).toBe(true);

      const absentPropWithCarry = sealHandMarks({
        ...baseCatPayload,
        characterId: "07-gardener-woman",
        carryingArm: "left-arm",
        parts: {
          head: makePolygonPoints(128, 40, 20, 20, 12),
          body: makePolygonPoints(128, 140, 25, 45, 14),
          "left-arm": makePolygonPoints(70, 120, 18, 10, 12),
          "right-arm": makePolygonPoints(186, 120, 18, 10, 12),
        },
        absent: [{ item: "prop", why: "Hands empty." }],
      });
      expect(
        (
          await checkHandMarks(absentPropWithCarry, {
            baseDir: dir,
            kind: "upright",
            requireTail: false,
            requireProp: true,
            nowMs: fixedNow,
          })
        ).valid,
      ).toBe(false);

      // Disallowed absent (character has no tail / no prop) and duplicate absent entries refused
      expect(
        (
          await checkHandMarks(catAbsentTail, {
            baseDir: dir,
            kind: "four-legs",
            requireTail: false,
            requireProp: false,
            nowMs: fixedNow,
          })
        ).valid,
      ).toBe(false);

      const dupAbsent = {
        ...baseCatPayload,
        absent: [
          { item: "tail", why: "reason one" },
          { item: "tail", why: "reason two" },
        ],
        marksSha256: "a".repeat(64),
      };
      expect(
        (
          await checkHandMarks(dupAbsent, {
            kind: "four-legs",
            requireTail: true,
          })
        ).valid,
      ).toBe(false);

      // applyAbsentToMarksDir updates only files with `absent`, re-seals cleanly, skips notes
      writeFileSync(
        join(dir, "cat-marks.json"),
        JSON.stringify(sealedWithoutAbsent, null, 2),
      );
      const absentFile = join(dir, "absent.json");
      writeFileSync(
        absentFile,
        JSON.stringify(
          [
            {
              marks: "cat-marks.json",
              absent: ["tail"],
              why: "Omitted tail in cutting pose.",
            },
            {
              marks: "other-note.json",
              note: "Informational note only.",
            },
          ],
          null,
          2,
        ),
      );
      const applied = applyAbsentToMarksDir(dir, absentFile);
      expect(applied.updated).toHaveLength(1);
      expect(applied.skippedNotes).toBe(1);
      const verified = await readAndVerifyMarksFile({
        baseDir: dir,
        marksRelPath: "cat-marks.json",
        expectedCharacterId: "06-tabby-cat",
        expectedKind: "four-legs",
        expectedMode: "full",
        expectedImageRelPath: "base.png",
        requireTail: true,
        requireProp: false,
        nowMs: fixedNow,
      });
      expect(verified.valid).toBe(true);
      if (verified.valid) {
        expect(verified.marks.absent).toEqual([
          { item: "tail", why: "Omitted tail in cutting pose." },
        ]);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
