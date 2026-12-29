import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { runCli } from "./cli.js";
import { TWELVE_CHARACTERS, type CharacterDef } from "./fixed-set.js";
import { CHARACTER_KINDS } from "./kinds.js";
import { sealHandMarks } from "./marks.js";
import { loadManifest, saveManifest, sha256File } from "./runner.js";

const N = 128;

const inHead = (x: number, y: number) => Math.hypot(x - 64, y - 30) <= 16;
const inBody = (x: number, y: number) =>
  x >= 46 && x <= 82 && y >= 44 && y <= 112;
const inLeft = (x: number, y: number) =>
  x >= 18 && x < 46 && y >= 48 && y <= 60;
const inRight = (x: number, y: number) =>
  x > 82 && x <= 110 && y >= 48 && y <= 60;
const inNoHead = (x: number, y: number) =>
  inBody(x, y) || inLeft(x, y) || inRight(x, y);
const inFig = (x: number, y: number) => inHead(x, y) || inNoHead(x, y);
const inTailStrip = (x: number, y: number) =>
  x >= 56 && x <= 72 && y >= 113 && y <= 122;

async function renderMaskPng(
  pred: (x: number, y: number) => boolean,
  rgb = false,
): Promise<Buffer> {
  const ch = rgb ? 3 : 1;
  const buf = Buffer.alloc(N * N * ch);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      if (pred(x, y)) {
        const i = (y * N + x) * ch;
        buf[i] = 255;
        if (rgb) {
          buf[i + 1] = 180;
          buf[i + 2] = 120;
        }
      }
    }
  }
  return sharp(buf, { raw: { width: N, height: N, channels: ch } })
    .png()
    .toBuffer();
}

function rectPoly(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Array<[number, number]> {
  // 12 vertices (3 segments per side) to satisfy HandMarksPayloadSchema >= 12 points
  const pts: Array<[number, number]> = [];
  const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
  for (let i = 0; i < 3; i++) pts.push([lerp(x0, x1, i / 3), y0]);
  for (let i = 0; i < 3; i++) pts.push([x1, lerp(y0, y1, i / 3)]);
  for (let i = 0; i < 3; i++) pts.push([lerp(x1, x0, i / 3), y1]);
  for (let i = 0; i < 3; i++) pts.push([x0, lerp(y1, y0, i / 3)]);
  return pts;
}

function circlePoly(
  cx: number,
  cy: number,
  r: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    pts.push([
      Math.round(cx + Math.cos(a) * r),
      Math.round(cy + Math.sin(a) * r),
    ]);
  }
  return pts;
}

function makeSealedMarks(params: {
  outDir: string;
  ch: CharacterDef;
  imageRelPath: string;
  mode: "full" | "joints-only";
  markedAt: string;
  orderIndex: number;
  leftArmOverride?: Array<[number, number]>;
}) {
  const [leftId, rightId] = CHARACTER_KINDS[params.ch.kind].limbPair;
  const joints: Record<string, [number, number]> = {
    neck: [64, 44],
    "left-shoulder": [42, 54],
    "right-shoulder": [86, 54],
    ...(params.ch.hasTail ? { "tail-root": [64, 112] } : {}),
  };
  const parts: Record<string, Array<[number, number]>> | undefined =
    params.mode === "full"
      ? {
          head: circlePoly(64, 28, 16),
          body: rectPoly(46, 44, 82, 112),
          [leftId]: params.leftArmOverride ?? rectPoly(18, 48, 45, 60),
          [rightId]: rectPoly(83, 48, 110, 60),
          ...(params.ch.hasTail ? { tail: rectPoly(56, 113, 72, 122) } : {}),
          ...(params.ch.hasProp ? { prop: rectPoly(6, 48, 17, 60) } : {}),
        }
      : undefined;

  return sealHandMarks({
    characterId: params.ch.id,
    mode: params.mode,
    imageRelPath: params.imageRelPath,
    imageSha256: sha256File(join(params.outDir, params.imageRelPath)),
    width: N,
    height: N,
    orderIndex: params.orderIndex,
    markedAt: params.markedAt,
    correctedOnce: true,
    ...(params.mode === "full" && params.ch.hasProp
      ? { carryingArm: leftId }
      : {}),
    ...(parts ? { parts } : {}),
    joints,
  });
}

async function createSyntheticStageBServers() {
  const pngPose = await renderMaskPng(inFig, true);
  const pngNoHead = await renderMaskPng(inNoHead, true);
  const pngOutline = await renderMaskPng(inFig, false);
  const pngNoHeadOutline = await renderMaskPng(inNoHead, false);
  const pngHeadMask = await renderMaskPng(inHead, false);
  const pngBodyMask = await renderMaskPng(inBody, false);
  const pngLeftMask = await renderMaskPng(inLeft, false);
  const pngRightMask = await renderMaskPng(inRight, false);
  const pngTailMask = await renderMaskPng(inTailStrip, false);
  const pngEmpty = await renderMaskPng(() => false, false);

  const uploadedKind = new Map<string, "pose" | "nohead">();
  const filePayloads = new Map<string, Buffer>();
  const historyRecords: Record<string, unknown> = {};
  let submitted = 0;

  const comfyServer = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/queue") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      return;
    }
    if (url.startsWith("/object_info/")) {
      const nodeName = decodeURIComponent(url.slice("/object_info/".length));
      const reqByNode: Record<string, Record<string, unknown>> = {
        CheckpointLoaderSimple: {
          ckpt_name: [
            ["flux1-dev-fp8.safetensors", "sam3.1_multiplex_fp16.safetensors"],
          ],
        },
        UNETLoader: {
          unet_name: [["flux1-dev-kontext_fp8_scaled.safetensors"]],
        },
        BiRefNetRMBG: { model: [["BiRefNet-general"]] },
        LoadImage: { image: [["input.png"]] },
      };
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          [nodeName]: { input: { required: reqByNode[nodeName] ?? {} } },
        }),
      );
      return;
    }
    if (url.startsWith("/models/checkpoints")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          "flux1-dev-fp8.safetensors",
          "sam3.1_multiplex_fp16.safetensors",
        ]),
      );
      return;
    }
    if (url.startsWith("/models/rmbg")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify([
          "BiRefNet/BiRefNet-general.safetensors",
          "BiRefNet/birefnet.py",
          "BiRefNet/BiRefNet_config.py",
          "BiRefNet/config.json",
        ]),
      );
      return;
    }
    if (url.startsWith("/models/diffusion_models")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(["flux1-dev-kontext_fp8_scaled.safetensors"]));
      return;
    }
    if (url === "/upload/image" && req.method === "POST") {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks);
        const text = raw.toString("latin1");
        const m = /filename="([^"]+)"/.exec(text);
        const filename = m?.[1] ?? "input.png";
        uploadedKind.set(filename, raw.includes(pngNoHead) ? "nohead" : "pose");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({ name: filename, subfolder: "", type: "input" }),
        );
      });
      return;
    }
    if (url === "/prompt" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => {
        body += String(c);
      });
      req.on("end", () => {
        submitted++;
        const parsed = z
          .object({
            client_id: z.string().optional(),
            prompt: z.record(
              z.string(),
              z.object({
                class_type: z.string(),
                inputs: z.record(z.string(), z.unknown()),
              }),
            ),
          })
          .parse(JSON.parse(body));
        const graph = parsed.prompt;

        let saveNodeId = "8";
        let prefix = "out";
        let promptText = "";
        let loadImgName = "";
        let samDetectCount = 0;
        let isBiRefNet = false;

        for (const [nodeId, node] of Object.entries(graph)) {
          if (node.class_type === "SaveImage") {
            saveNodeId = nodeId;
            const fp = node.inputs["filename_prefix"];
            if (typeof fp === "string") prefix = fp;
          }
          if (node.class_type === "CLIPTextEncode") {
            const t = node.inputs["text"];
            if (typeof t === "string" && t.length > 0) promptText = t;
          }
          if (node.class_type === "LoadImage") {
            const im = node.inputs["image"];
            if (typeof im === "string") loadImgName = im;
          }
          if (node.class_type === "SAM3_Detect") samDetectCount++;
          if (node.class_type === "BiRefNetRMBG") isBiRefNet = true;
        }

        const images: Array<{
          filename: string;
          subfolder: string;
          type: string;
        }> = [];
        const addFile = (idx: number, payload: Buffer) => {
          const filename = `${prefix}_${String(idx).padStart(5, "0")}_.png`;
          filePayloads.set(filename, payload);
          images.push({ filename, subfolder: "", type: "output" });
        };

        if (saveNodeId === "99") {
          // Slice 9 find-parts: order matches CHARACTER_KINDS[kind].parts (head, body, left, right, [tail])
          const masks = [
            pngHeadMask,
            pngBodyMask,
            pngLeftMask,
            pngRightMask,
            pngTailMask,
          ];
          for (let i = 0; i < samDetectCount; i++) {
            addFile(i + 1, masks[i] ?? pngBodyMask);
          }
        } else if (samDetectCount === 1) {
          addFile(1, promptText === "tail" ? pngTailMask : pngHeadMask);
        } else if (isBiRefNet) {
          const srcKind = uploadedKind.get(loadImgName);
          addFile(1, srcKind === "nohead" ? pngNoHeadOutline : pngOutline);
        } else if (promptText.includes("Remove the head")) {
          addFile(1, pngNoHead);
        } else {
          addFile(1, pngPose);
        }

        const id = `00000000-0000-4000-8000-${String(submitted).padStart(12, "0")}`;
        historyRecords[id] = {
          prompt: [
            0,
            id,
            graph,
            { client_id: parsed.client_id ?? "c" },
            [saveNodeId],
          ],
          status: { completed: true, status_str: "success" },
          outputs: { [saveNodeId]: { images } },
        };
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: id }));
      });
      return;
    }
    if (url === "/history") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(historyRecords));
      return;
    }
    if (url.startsWith("/history/")) {
      const id = decodeURIComponent(url.slice("/history/".length));
      const rec = historyRecords[id];
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(rec ? { [id]: rec } : {}));
      return;
    }
    if (url.startsWith("/view")) {
      const filename =
        new URL(url, "http://127.0.0.1").searchParams.get("filename") ?? "";
      const payload = filePayloads.get(filename);
      if (!payload) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.writeHead(200, { "Content-Type": "image/png" });
      res.end(payload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  const llamaServer = createServer((req, res) => {
    if (req.url === "/v1/chat/completions" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => {
        body += String(c);
      });
      req.on("end", () => {
        const parsed = z
          .object({
            response_format: z.object({
              json_schema: z.object({
                schema: z.object({
                  properties: z.object({
                    joints: z.object({
                      items: z.object({
                        properties: z.object({
                          name: z.object({ enum: z.array(z.string()) }),
                        }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          })
          .parse(JSON.parse(body));
        const boneNames =
          parsed.response_format.json_schema.schema.properties.joints.items
            .properties.name.enum;

        const coordByName = (name: string): { x: number; y: number } => {
          const low = name.toLowerCase();
          if (low === "body") return { x: 500, y: 875 };
          if (low === "head") return { x: 500, y: 344 };
          if (low.startsWith("left")) return { x: 328, y: 422 };
          if (low.startsWith("right")) return { x: 672, y: 422 };
          return { x: 500, y: 875 }; // Tail (64, 112)
        };

        const joints = boneNames.map((name) => ({
          name,
          ...coordByName(name),
        }));
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ joints }) } }],
          }),
        );
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((r) => comfyServer.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => llamaServer.listen(0, "127.0.0.1", r));
  const cAddr = comfyServer.address();
  const lAddr = llamaServer.address();
  if (
    !cAddr ||
    typeof cAddr === "string" ||
    !lAddr ||
    typeof lAddr === "string"
  ) {
    throw new Error("Bad server address");
  }

  return {
    comfyUrl: `http://127.0.0.1:${cAddr.port}`,
    llamaUrl: `http://127.0.0.1:${lAddr.port}`,
    pngPose,
    pngEmpty,
    close: () => {
      comfyServer.close();
      llamaServer.close();
    },
  };
}

const EvidenceSchema = z.object({
  outputDir: z.string(),
  generatedAt: z.string(),
  status: z.enum(["complete", "incomplete"]),
  allMeasuredPassed: z.boolean(),
  summary: z.object({
    totalRows: z.number(),
    measuredRows: z.number(),
    passedRows: z.number(),
    failedRows: z.number(),
    cantBeMeasuredRows: z.number(),
    notNeededRows: z.number(),
    notMeasuredRows: z.number(),
  }),
  rows: z.array(
    z.object({
      rowId: z.string(),
      characterId: z.string(),
      subject: z.string(),
      measurement: z.string(),
      value: z.union([z.number(), z.string(), z.boolean(), z.null()]),
      limit: z.string(),
      status: z.enum([
        "pass",
        "fail",
        "can't be measured",
        "not needed",
        "not measured",
      ]),
      reason: z.string().optional(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  ),
});

type ParsedEvidence = z.infer<typeof EvidenceSchema>;

function asEvidence(output: unknown): ParsedEvidence {
  return EvidenceSchema.parse(output);
}

function findRow(ev: ParsedEvidence, rowId: string) {
  const row = ev.rows.find((r) => r.rowId === rowId);
  if (!row) throw new Error(`Missing expected row ${rowId}`);
  return row;
}

describe("Finding 20 & evaluate: full 12-character Stage B CLI run and single-fault matrix", () => {
  it("runs all 12 characters through real CLI commands to complete evidence.json (exit 0) and catches every single fault", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-full-evaluate-"));
    const backupDir = mkdtempSync(join(tmpdir(), "parts-full-backup-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    const servers = await createSyntheticStageBServers();

    try {
      // Seed all 12 finished pictures + Stage A manifest entries + accepted.json
      const manifestPath = join(outDir, "manifest.json");
      const manifest = loadManifest(manifestPath);
      const accepted: Record<string, { try: 1; sha256: string }> = {};
      for (const ch of TWELVE_CHARACTERS) {
        const rel = `stage-a/${ch.id}/finished.png`;
        const fin = join(outDir, rel);
        mkdirSync(dirname(fin), { recursive: true });
        writeFileSync(fin, servers.pngPose);
        const sha = sha256File(fin);
        manifest.entries[`stage-a-${ch.id}`] = {
          jobId: `stage-a-${ch.id}`,
          backend: "comfy",
          status: "completed",
          outputPath: rel,
          sha256: sha,
          seed: ch.baseSeed,
          durationSeconds: 1,
          completedAt: "2026-12-28T22:00:00Z",
        };
        accepted[ch.id] = { try: 1, sha256: sha };
      }
      saveManifest(manifestPath, manifest);
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify(accepted, null, 2),
      );

      const cliOpts = {
        comfyUrl: servers.comfyUrl,
        llamaUrl: servers.llamaUrl,
        cardStopPath,
        gpuTurnDir: join(outDir, "gpu-turn"),
        editOutputSize: N,
        stepDeg: 60,
        silent: true,
      };

      // 1. Real CLI card commands for all 12 characters
      expect(
        (await runCli(["cutting-pictures", outDir], cliOpts)).exitCode,
      ).toBe(0);
      expect(
        (await runCli(["changed-pictures", outDir], cliOpts)).exitCode,
      ).toBe(0);

      // Seal hand marks for all 60 poses + visual look verdicts for all 24 cutting poses
      // Timestamp is strictly AFTER cutting/changed poses, NOT in the future, and BEFORE joints/parts run.
      const markIso = new Date().toISOString();
      let markOrder = 0;
      const markOrderByRel = new Map<string, number>();
      for (const ch of TWELVE_CHARACTERS) {
        const finMarksRel = `stage-a/${ch.id}/marks.json`;
        const finOrd = markOrder++;
        markOrderByRel.set(finMarksRel, finOrd);
        writeFileSync(
          join(outDir, finMarksRel),
          JSON.stringify(
            makeSealedMarks({
              outDir,
              ch,
              imageRelPath: `stage-a/${ch.id}/finished.png`,
              mode: "joints-only",
              markedAt: markIso,
              orderIndex: finOrd,
            }),
          ),
        );
        for (const cutIdx of [1, 2] as const) {
          const cutRel = `stage-b/${ch.id}/cut-${cutIdx}`;
          const poseRel = `${cutRel}/pose-1.png`;
          const cutMarksRel = `${cutRel}/marks.json`;
          const cutOrd = markOrder++;
          markOrderByRel.set(cutMarksRel, cutOrd);
          writeFileSync(
            join(outDir, cutMarksRel),
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch,
                imageRelPath: poseRel,
                mode: "full",
                markedAt: markIso,
                orderIndex: cutOrd,
              }),
            ),
          );
          writeFileSync(
            join(outDir, `${cutRel}/look-verdict.json`),
            JSON.stringify({
              imageSha256: sha256File(join(outDir, poseRel)),
              passed: true,
              reviewer: "owner",
              lookedAt: markIso,
              sentence: "Clean synthetic silhouette parts.",
            }),
          );
        }
        for (const redrawIdx of [1, 2] as const) {
          const redrawRel = `stage-b/${ch.id}/redraw-${redrawIdx}`;
          const redMarksRel = `${redrawRel}/marks.json`;
          const redOrd = markOrder++;
          markOrderByRel.set(redMarksRel, redOrd);
          writeFileSync(
            join(outDir, redMarksRel),
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch,
                imageRelPath: `${redrawRel}/changed.png`,
                mode: "joints-only",
                markedAt: markIso,
                orderIndex: redOrd,
              }),
            ),
          );
        }
      }

      // Ensure subsequent method runs record startedAt > markIso
      await new Promise<void>((r) => setTimeout(r, 20));
      expect((await runCli(["check-marks", outDir], cliOpts)).exitCode).toBe(0);
      expect((await runCli(["joints", outDir], cliOpts)).exitCode).toBe(0);
      expect((await runCli(["parts", outDir], cliOpts)).exitCode).toBe(0);

      // Run evaluate before recording per-way look verdicts -> incomplete (missing looks) and reports exact expectedPartsSha256 for all 3 ways
      const preLookRes = await runCli(["evaluate", outDir], cliOpts);
      expect(preLookRes.exitCode).toBe(1);
      const preLookEv = asEvidence(preLookRes.output);
      const lookIso = new Date().toISOString();
      for (const ch of TWELVE_CHARACTERS) {
        for (const cutIdx of [1, 2] as const) {
          const sub = `cut-${cutIdx}`;
          const cutRel = `stage-b/${ch.id}/${sub}`;
          const writeLook = (rowKey: string, fileName: string) => {
            const row = findRow(preLookEv, `${ch.id}:${sub}:${rowKey}`);
            const sha = z
              .object({
                expectedPartsSha256: z.string().regex(/^[0-9a-f]{64}$/),
              })
              .parse(row.details).expectedPartsSha256;
            writeFileSync(
              join(outDir, `${cutRel}/${fileName}`),
              JSON.stringify({
                imageSha256: sha,
                passed: true,
                reviewer: "owner",
                lookedAt: lookIso,
                sentence: `Clean ${rowKey} parts.`,
              }),
            );
          };
          writeLook("parts-look", "look-verdict.json");
          writeLook(
            "slice9-find-parts-names",
            "look-verdict-slice9-names.json",
          );
          writeLook(
            "slice9-find-parts-points",
            "look-verdict-slice9-points.json",
          );
        }
      }

      // 2. Full evaluate on clean 12-character output -> exitCode 0, complete, all 416 rows passing
      const fullRes = await runCli(["evaluate", outDir], cliOpts);
      expect(fullRes.exitCode).toBe(0);
      const fullEv = asEvidence(fullRes.output);
      expect(fullEv.status).toBe("complete");
      expect(fullEv.rows.filter((r) => r.status !== "pass")).toEqual([]);
      expect(fullEv.allMeasuredPassed).toBe(true);
      expect(fullEv.summary.totalRows).toBe(416);
      expect(fullEv.summary.notMeasuredRows).toBe(0);
      expect(fullEv.summary.cantBeMeasuredRows).toBe(0);
      expect(fullEv.summary.failedRows).toBe(0);
      expect(existsSync(join(outDir, "evidence.json"))).toBe(true);

      // Verify hand-checkable numbers across upright, bird (wings), and four-legs (front legs)
      for (const id of ["01-fox-wizard", "03-pirate-parrot", "06-tabby-cat"]) {
        expect(findRow(fullEv, `${id}:cut-1:rest-difference`).value).toBe(0);
        expect(findRow(fullEv, `${id}:cut-1:unclaimed-pixels`).value).toBe(0);
        expect(findRow(fullEv, `${id}:cut-1:in-place`).value).toBe(0);
        expect(findRow(fullEv, `${id}:cut-1:body-stump`).status).toBe("pass");
        expect(findRow(fullEv, `${id}:cut-1:gaps`).status).toBe("pass");
        expect(
          findRow(fullEv, `${id}:cut-1:slice9-find-parts-names`).status,
        ).toBe("pass");
        expect(
          findRow(fullEv, `${id}:cut-1:slice9-find-parts-points`).status,
        ).toBe("pass");
        const refitRow = findRow(
          fullEv,
          `${id}:cut-1-vs-cut-2:refit-outline-rect`,
        );
        expect(refitRow.value).toBe(0);
        expect(refitRow.details).toHaveProperty("maxNewGapPlace");
        expect(refitRow.details).toHaveProperty("markedMaxNewGapPlace");
        expect(
          findRow(fullEv, `${id}:redraw-1:refit-slice10-model`).value,
        ).toBe(0);
      }
      expect(
        findRow(fullEv, "cohort:all-36-pairs:refit-limit-outline-rect").status,
      ).toBe("pass");
      expect(
        findRow(fullEv, "cohort:all-36-pairs:refit-limit-slice10-model").status,
      ).toBe("pass");
      expect(findRow(fullEv, "cohort:kind-decision:upright").value).toBe(16);
      expect(findRow(fullEv, "cohort:kind-decision:upright").status).toBe(
        "pass",
      );
      expect(findRow(fullEv, "cohort:kind-decision:bird").value).toBe(4);
      expect(findRow(fullEv, "cohort:kind-decision:four-legs").value).toBe(4);
      expect(findRow(fullEv, "cohort:better-way:upright").value).toBe("trial");
      expect(findRow(fullEv, "cohort:better-way:bird").value).toBe("trial");
      expect(findRow(fullEv, "cohort:better-way:four-legs").value).toBe(
        "trial",
      );

      // Helper to run an isolated single-file fault (optionally also backing up manifest.json) and restore afterwards
      const withFault = async (
        relPath: string,
        mutate: (absPath: string) => void,
        check: (res: { exitCode: number; ev: ParsedEvidence }) => void,
        characterFilter?: string,
      ) => {
        const abs = join(outDir, relPath);
        const bak = join(backupDir, relPath.replaceAll("/", "__"));
        const manBak = join(backupDir, "manifest.json.bak");
        copyFileSync(abs, bak);
        copyFileSync(manifestPath, manBak);
        try {
          mutate(abs);
          const args = characterFilter
            ? ["evaluate", outDir, "--character", characterFilter]
            : ["evaluate", outDir];
          const res = await runCli(args, cliOpts);
          check({ exitCode: res.exitCode, ev: asEvidence(res.output) });
        } finally {
          copyFileSync(bak, abs);
          copyFileSync(manBak, manifestPath);
        }
      };

      // Fault 1: nonexistent directory -> exit 1, incomplete, all 416 rows not measured
      const missingRes = await runCli(
        ["evaluate", join(outDir, "nonexistent-dir")],
        cliOpts,
      );
      expect(missingRes.exitCode).toBe(1);
      const missingEv = asEvidence(missingRes.output);
      expect(missingEv.status).toBe("incomplete");
      expect(missingEv.summary.notMeasuredRows).toBe(416);

      // Fault 5a (Point 5): broken manifest.json -> exit 1, 0 measured rows
      await withFault(
        "manifest.json",
        (p) => writeFileSync(p, "{not valid manifest"),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(ev.summary.measuredRows).toBe(0);
          expect(ev.summary.notMeasuredRows).toBe(416);
        },
      );

      // Fault 5b (Point 5): replaced outline.png (checksum mismatch against manifest) -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/outline.png",
        (p) => writeFileSync(p, servers.pngEmpty),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5c (Point 5): wrong-size 64x64 outline substituted -> not measured
      const smallPng = await sharp({
        create: {
          width: 64,
          height: 64,
          channels: 4,
          background: { r: 255, g: 255, b: 255, alpha: 255 },
        },
      })
        .png()
        .toBuffer();
      await withFault(
        "stage-b/01-fox-wizard/cut-1/outline.png",
        (p) => writeFileSync(p, smallPng),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5d (Point 5): cut-1/slice10-joints.json copied over cut-2/slice10-joints.json -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-2/slice10-joints.json",
        (p) =>
          copyFileSync(
            join(outDir, "stage-b/01-fox-wizard/cut-1/slice10-joints.json"),
            p,
          ),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-2:joint-errors-slice10").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5e (Point 5): missing scheduled headonly-1.png -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/headonly-1.png",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 5f (Point 5): missing scheduled find-tail.png on tailed character -> not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/find-tail.png",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 2: broken marks.json ("not json") -> exit 1, incomplete, cut-1 + pair + cohort not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/marks.json",
        (p) => writeFileSync(p, "not json"),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
          expect(
            findRow(ev, "cohort:all-36-pairs:refit-limit-outline-rect").status,
          ).toBe("not measured");
        },
      );

      // Fault 3: missing changed picture -> exit 1, incomplete, redraw-1 + cohort not measured
      await withFault(
        "stage-b/03-pirate-parrot/redraw-1/changed.png",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "03-pirate-parrot:redraw-1:refit-outline-rect").status,
          ).toBe("not measured");
          expect(
            findRow(ev, "cohort:all-36-pairs:refit-limit-outline-rect").status,
          ).toBe("not measured");
        },
      );

      // Fault 4a (Point 6): missing look-verdict.json on full run withholds ALL 8 cohort rows (limits, decisions, better-way)
      await withFault(
        "stage-b/01-fox-wizard/cut-1/look-verdict.json",
        (p) => unlinkSync(p),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(findRow(ev, "01-fox-wizard:cut-1:parts-look").status).toBe(
            "not measured",
          );
          for (const cohortId of [
            "cohort:all-36-pairs:refit-limit-outline-rect",
            "cohort:all-36-pairs:refit-limit-slice10-model",
            "cohort:kind-decision:upright",
            "cohort:kind-decision:bird",
            "cohort:kind-decision:four-legs",
            "cohort:better-way:upright",
            "cohort:better-way:bird",
            "cohort:better-way:four-legs",
          ]) {
            expect(findRow(ev, cohortId).status).toBe("not measured");
            expect(findRow(ev, cohortId).value).toBeNull();
          }
        },
      );

      // Fault 4b: incomplete look-verdict.json ({ passed: true }) -> exit 1, parts-look not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/look-verdict.json",
        (p) => writeFileSync(p, JSON.stringify({ passed: true })),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(findRow(ev, "01-fox-wizard:cut-1:parts-look").status).toBe(
            "not measured",
          );
        },
        "01-fox-wizard",
      );

      // Fault 5: legitimately empty/transparent head mask (manifest sha256 updated so it enters the door) ->
      // exit 0 (every row IS measured!), complete, allMeasuredPassed = false, parts-missed & gaps FAIL (Finding 13)
      await withFault(
        "stage-b/06-tabby-cat/cut-1/find-head.png",
        (p) => {
          writeFileSync(p, servers.pngEmpty);
          const m = loadManifest(manifestPath);
          m.entries["stage-b-06-tabby-cat-cut-1-find-head"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(0);
          expect(ev.status).toBe("complete");
          expect(ev.allMeasuredPassed).toBe(false);
          expect(ev.summary.notMeasuredRows).toBe(0);
          const missed = findRow(ev, "06-tabby-cat:cut-1:parts-missed");
          expect(missed.status).toBe("fail");
          expect(missed.reason).toContain("empty-head");
          expect(findRow(ev, "06-tabby-cat:cut-1:gaps").status).toBe("fail");
          expect(
            findRow(ev, "06-tabby-cat:cut-1:rest-difference").status,
          ).not.toBe("not measured");
          expect(findRow(ev, "06-tabby-cat:cut-1:in-place").status).not.toBe(
            "not measured",
          );
        },
        "06-tabby-cat",
      );

      // Fault 6 (Finding 8): missing optional tail in verified Slice 10 joints still passes decision,
      // while EvidenceDoor rejects downstream find-parts-points whose input checksum changed.
      await withFault(
        "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
        (p) => {
          const obj = z
            .object({
              joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(p, "utf8")));
          delete obj.joints["tail-root"];
          writeFileSync(p, JSON.stringify(obj, null, 2));
          const m = loadManifest(manifestPath);
          m.entries["stage-b-01-fox-wizard-cut-1-joints"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:joint-errors-slice10").status,
          ).toBe("pass");
          expect(
            findRow(ev, "01-fox-wizard:cut-1:slice9-find-parts-points").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 7 (Point 7): Slice 9 parts all marked "unclear" (or all pointed at body) MUST FAIL (never pass!)
      await withFault(
        "stage-b/01-fox-wizard/cut-1/find-parts-names.json",
        (p) => {
          const obj = z
            .object({
              parts: z.array(z.object({ state: z.string() }).passthrough()),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(p, "utf8")));
          for (const part of obj.parts) part.state = "unclear";
          writeFileSync(p, JSON.stringify(obj, null, 2));
          const m = loadManifest(manifestPath);
          m.entries["stage-b-01-fox-wizard-cut-1-find-parts-names"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(0);
          expect(ev.status).toBe("complete");
          expect(ev.allMeasuredPassed).toBe(false);
          const s9 = findRow(ev, "01-fox-wizard:cut-1:slice9-find-parts-names");
          expect(s9.status).toBe("fail");
          expect(s9.reason).toContain("unclear");
        },
        "01-fox-wizard",
      );

      // Fault 8 (Point 8 + Review-4 point 7): narrow marked arm inside 12 px seam band on non-prop character
      // -> "can't be measured", exitCode 0, status "complete", allMeasuredPassed = false,
      // AND full 12-char kind sums ARE still published (counting picture as not passed and naming it)!
      await withFault(
        "stage-b/02-brass-robot/cut-1/marks.json",
        (p) => {
          const ch1 = TWELVE_CHARACTERS[1]!;
          const rel = "stage-b/02-brass-robot/cut-1/marks.json";
          writeFileSync(
            p,
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch: ch1,
                imageRelPath: "stage-b/02-brass-robot/cut-1/pose-1.png",
                mode: "full",
                markedAt: markIso,
                orderIndex: markOrderByRel.get(rel) ?? 6,
                // 7x20 = 140 px^2 (>= 100 area) arm right next to body (x=46) -> 0 eligible pixels outside 12 px seam band
                leftArmOverride: rectPoly(38, 45, 45, 65),
              }),
            ),
          );
          const newSha = sha256File(p);
          const m = loadManifest(manifestPath);
          for (const entry of Object.values(m.entries)) {
            if (entry.inputChecksums && rel in entry.inputChecksums) {
              entry.inputChecksums[rel] = newSha;
            }
          }
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(0);
          expect(ev.status).toBe("complete");
          expect(ev.allMeasuredPassed).toBe(false);
          expect(ev.summary.cantBeMeasuredRows).toBeGreaterThanOrEqual(1);
          expect(
            findRow(ev, "02-brass-robot:cut-1:wrong-part-share").status,
          ).toBe("can't be measured");
          expect(findRow(ev, "02-brass-robot:cut-1:parts-look").status).toBe(
            "not needed",
          );
          const uprightDec = findRow(ev, "cohort:kind-decision:upright");
          expect(uprightDec.status).toBe("pass");
          expect(uprightDec.value).toBe(15);
          expect(
            z
              .object({ cantBeMeasuredPictures: z.array(z.string()) })
              .parse(uprightDec.details).cantBeMeasuredPictures,
          ).toContain("02-brass-robot:cut-1");
          expect(findRow(ev, "cohort:better-way:upright").status).toBe("pass");
        },
      );

      // Fault 9a (Point 9): resealed marks dated 2035 -> exit 1, not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/marks.json",
        (p) => {
          const ch0 = TWELVE_CHARACTERS[0]!;
          const rel = "stage-b/01-fox-wizard/cut-1/marks.json";
          writeFileSync(
            p,
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch: ch0,
                imageRelPath: "stage-b/01-fox-wizard/cut-1/pose-1.png",
                mode: "full",
                markedAt: "2035-01-01T00:00:00Z",
                orderIndex: markOrderByRel.get(rel) ?? 1,
              }),
            ),
          );
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 9b (Point 9): resealed marks with out-of-range orderIndex 999 -> exit 1, not measured
      await withFault(
        "stage-b/01-fox-wizard/cut-1/marks.json",
        (p) => {
          const ch0 = TWELVE_CHARACTERS[0]!;
          writeFileSync(
            p,
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch: ch0,
                imageRelPath: "stage-b/01-fox-wizard/cut-1/pose-1.png",
                mode: "full",
                markedAt: markIso,
                orderIndex: 999,
              }),
            ),
          );
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(
            findRow(ev, "01-fox-wizard:cut-1:rest-difference").status,
          ).toBe("not measured");
        },
        "01-fox-wizard",
      );

      // Fault 10 (Finding 16): empty redraw-2 outline -> unmeasurable pair -> exit 1, cohort limit withheld
      await withFault(
        "stage-b/08-mouse-waistcoat/redraw-2/outline.png",
        (p) => {
          writeFileSync(p, servers.pngEmpty);
          const m = loadManifest(manifestPath);
          m.entries["stage-b-08-mouse-waistcoat-redraw-2-outline"]!.sha256 =
            sha256File(p);
          saveManifest(manifestPath, m);
        },
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "08-mouse-waistcoat:redraw-2:refit-outline-rect")
              .status,
          ).toBe("not measured");
          const cohortRow = findRow(
            ev,
            "cohort:all-36-pairs:refit-limit-outline-rect",
          );
          expect(cohortRow.status).toBe("not measured");
          expect(cohortRow.value).toBeNull();
        },
      );

      // Fault 11: broken slice10-joints.json on redraw-1 -> exit 1, incomplete, refit-slice10-model not measured
      await withFault(
        "stage-b/02-brass-robot/redraw-1/slice10-joints.json",
        (p) => writeFileSync(p, "{broken"),
        ({ exitCode, ev }) => {
          expect(exitCode).toBe(1);
          expect(ev.status).toBe("incomplete");
          expect(
            findRow(ev, "02-brass-robot:redraw-1:refit-slice10-model").status,
          ).toBe("not measured");
        },
        "02-brass-robot",
      );
    } finally {
      servers.close();
      rmSync(outDir, { recursive: true, force: true });
      rmSync(backupDir, { recursive: true, force: true });
    }
  }, 300_000);

  it("catches all Review-4 re-check cases through the real evaluate command (Points 1-5, 7-9)", async () => {
    const outDir = mkdtempSync(join(tmpdir(), "parts-review4-cases-"));
    const backupDir = mkdtempSync(join(tmpdir(), "parts-review4-bak-"));
    const cardStopPath = join(outDir, "card-stop.txt");
    const servers = await createSyntheticStageBServers();

    try {
      // Seed 2 characters: 01-fox-wizard (upright, hasTail=true) and 02-brass-robot (upright, hasTail=false)
      const chars = [TWELVE_CHARACTERS[0]!, TWELVE_CHARACTERS[1]!];
      const manifestPath = join(outDir, "manifest.json");
      const manifest = loadManifest(manifestPath);
      const accepted: Record<string, { try: 1; sha256: string }> = {};
      for (const ch of chars) {
        const rel = `stage-a/${ch.id}/finished.png`;
        const fin = join(outDir, rel);
        mkdirSync(dirname(fin), { recursive: true });
        writeFileSync(fin, servers.pngPose);
        const sha = sha256File(fin);
        manifest.entries[`stage-a-${ch.id}`] = {
          jobId: `stage-a-${ch.id}`,
          backend: "comfy",
          status: "completed",
          outputPath: rel,
          sha256: sha,
          seed: ch.baseSeed,
          durationSeconds: 1,
          completedAt: "2026-12-28T22:00:00Z",
        };
        accepted[ch.id] = { try: 1, sha256: sha };
      }
      saveManifest(manifestPath, manifest);
      writeFileSync(
        join(outDir, "accepted.json"),
        JSON.stringify(accepted, null, 2),
      );

      const cliOpts = {
        comfyUrl: servers.comfyUrl,
        llamaUrl: servers.llamaUrl,
        cardStopPath,
        gpuTurnDir: join(outDir, "gpu-turn"),
        editOutputSize: N,
        stepDeg: 60,
        silent: true,
      };

      for (const ch of chars) {
        expect(
          (
            await runCli(
              ["cutting-pictures", outDir, "--character", ch.id],
              cliOpts,
            )
          ).exitCode,
        ).toBe(0);
        expect(
          (
            await runCli(
              ["changed-pictures", outDir, "--character", ch.id],
              cliOpts,
            )
          ).exitCode,
        ).toBe(0);
      }

      const markIso = new Date().toISOString();
      let ord = 0;
      const ordByRel = new Map<string, number>();
      for (const ch of chars) {
        const finRel = `stage-a/${ch.id}/marks.json`;
        ordByRel.set(finRel, ord);
        writeFileSync(
          join(outDir, finRel),
          JSON.stringify(
            makeSealedMarks({
              outDir,
              ch,
              imageRelPath: `stage-a/${ch.id}/finished.png`,
              mode: "joints-only",
              markedAt: markIso,
              orderIndex: ord++,
            }),
          ),
        );
        for (const cutIdx of [1, 2] as const) {
          const cutRel = `stage-b/${ch.id}/cut-${cutIdx}`;
          const mRel = `${cutRel}/marks.json`;
          ordByRel.set(mRel, ord);
          writeFileSync(
            join(outDir, mRel),
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch,
                imageRelPath: `${cutRel}/pose-1.png`,
                mode: "full",
                markedAt: markIso,
                orderIndex: ord++,
              }),
            ),
          );
          writeFileSync(
            join(outDir, `${cutRel}/look-verdict.json`),
            JSON.stringify({
              imageSha256: sha256File(join(outDir, `${cutRel}/pose-1.png`)),
              passed: true,
              reviewer: "owner",
              lookedAt: markIso,
              sentence: "Clean synthetic silhouette parts.",
            }),
          );
        }
        for (const redrawIdx of [1, 2] as const) {
          const redrawRel = `stage-b/${ch.id}/redraw-${redrawIdx}`;
          const mRel = `${redrawRel}/marks.json`;
          ordByRel.set(mRel, ord);
          writeFileSync(
            join(outDir, mRel),
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch,
                imageRelPath: `${redrawRel}/changed.png`,
                mode: "joints-only",
                markedAt: markIso,
                orderIndex: ord++,
              }),
            ),
          );
        }
      }

      await new Promise<void>((r) => setTimeout(r, 20));
      for (const ch of chars) {
        expect(
          (await runCli(["joints", outDir, "--character", ch.id], cliOpts))
            .exitCode,
        ).toBe(0);
        expect(
          (await runCli(["parts", outDir, "--character", ch.id], cliOpts))
            .exitCode,
        ).toBe(0);
      }

      // Record per-way look verdicts tied to each way's exact parts checksum (Review-4 point 1)
      const lookIso2 = new Date().toISOString();
      for (const ch of chars) {
        const pre = asEvidence(
          (await runCli(["evaluate", outDir, "--character", ch.id], cliOpts))
            .output,
        );
        for (const cutIdx of [1, 2] as const) {
          const sub = `cut-${cutIdx}`;
          const cutRel = `stage-b/${ch.id}/${sub}`;
          for (const [rowKey, fileName] of [
            ["parts-look", "look-verdict.json"],
            ["slice9-find-parts-names", "look-verdict-slice9-names.json"],
            ["slice9-find-parts-points", "look-verdict-slice9-points.json"],
          ] as const) {
            const sha = z
              .object({
                expectedPartsSha256: z.string().regex(/^[0-9a-f]{64}$/),
              })
              .parse(
                findRow(pre, `${ch.id}:${sub}:${rowKey}`).details,
              ).expectedPartsSha256;
            writeFileSync(
              join(outDir, `${cutRel}/${fileName}`),
              JSON.stringify({
                imageSha256: sha,
                passed: true,
                reviewer: "owner",
                lookedAt: lookIso2,
                sentence: `Clean ${rowKey} parts.`,
              }),
            );
          }
        }
        // Baseline for this character is now 100% passing (exit 0)
        const baseCheck = await runCli(
          ["evaluate", outDir, "--character", ch.id],
          cliOpts,
        );
        expect(baseCheck.exitCode).toBe(0);
        expect(asEvidence(baseCheck.output).allMeasuredPassed).toBe(true);
      }

      const withBackup = async (
        relPaths: readonly string[],
        fn: () => Promise<void>,
      ) => {
        const saved: Array<{ abs: string; bak: string; existed: boolean }> = [];
        const all = [...new Set([...relPaths, "manifest.json"])];
        for (const rel of all) {
          const abs = join(outDir, rel);
          const bak = join(backupDir, rel.replaceAll("/", "__"));
          const existed = existsSync(abs);
          if (existed) copyFileSync(abs, bak);
          saved.push({ abs, bak, existed });
        }
        try {
          await fn();
        } finally {
          for (const s of saved) {
            if (s.existed) copyFileSync(s.bak, s.abs);
            else if (existsSync(s.abs)) unlinkSync(s.abs);
          }
        }
      };

      // Point 1: Swapping Slice 9 head and body masks (with updated checksums & manifest) MUST NOT pass!
      await withBackup(
        [
          "stage-b/02-brass-robot/cut-1/find-parts-names.json",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/head-claimed.png",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/body-claimed.png",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/head-exclusive.png",
          "stage-b/02-brass-robot/cut-1/find-parts-names-masks/body-exclusive.png",
        ],
        async () => {
          const fpPath = join(
            outDir,
            "stage-b/02-brass-robot/cut-1/find-parts-names.json",
          );
          const fp = z
            .object({
              parts: z.array(
                z
                  .object({
                    name: z.string(),
                    claimedMaskRelPath: z.string(),
                    claimedMaskSha256: z.string(),
                    exclusiveMaskRelPath: z.string(),
                    exclusiveMaskSha256: z.string(),
                  })
                  .passthrough(),
              ),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(fpPath, "utf8")));
          const headP = fp.parts.find((p) => p.name === "head")!;
          const bodyP = fp.parts.find((p) => p.name === "body")!;
          const hcPath = join(outDir, headP.claimedMaskRelPath);
          const bcPath = join(outDir, bodyP.claimedMaskRelPath);
          const hePath = join(outDir, headP.exclusiveMaskRelPath);
          const bePath = join(outDir, bodyP.exclusiveMaskRelPath);
          const hcBytes = readFileSync(hcPath);
          const bcBytes = readFileSync(bcPath);
          const heBytes = readFileSync(hePath);
          const beBytes = readFileSync(bePath);
          writeFileSync(hcPath, bcBytes);
          writeFileSync(bcPath, hcBytes);
          writeFileSync(hePath, beBytes);
          writeFileSync(bePath, heBytes);
          headP.claimedMaskSha256 = sha256File(hcPath);
          bodyP.claimedMaskSha256 = sha256File(bcPath);
          headP.exclusiveMaskSha256 = sha256File(hePath);
          bodyP.exclusiveMaskSha256 = sha256File(bePath);
          writeFileSync(fpPath, JSON.stringify(fp, null, 2));
          const m = loadManifest(manifestPath);
          const ent =
            m.entries["stage-b-02-brass-robot-cut-1-find-parts-names"]!;
          ent.sha256 = sha256File(fpPath);
          if (ent.outputFiles) {
            ent.outputFiles[headP.claimedMaskRelPath] = headP.claimedMaskSha256;
            ent.outputFiles[bodyP.claimedMaskRelPath] = bodyP.claimedMaskSha256;
            ent.outputFiles[headP.exclusiveMaskRelPath] =
              headP.exclusiveMaskSha256;
            ent.outputFiles[bodyP.exclusiveMaskRelPath] =
              bodyP.exclusiveMaskSha256;
          }
          saveManifest(manifestPath, m);

          const res = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(res.exitCode).toBe(1);
          const ev = asEvidence(res.output);
          const s9Row = findRow(
            ev,
            "02-brass-robot:cut-1:slice9-find-parts-names",
          );
          expect(s9Row.status).toBe("not measured");
          expect(s9Row.reason).toContain("imageSha256 mismatch");
        },
      );

      // Point 2: Malformed Slice 9 corrections -> not measured (exit 1); 1 correction -> fail (not pass);
      // trial 1 correction -> fail AND parts-look becomes "not needed" even when look-verdict.json is deleted
      await withBackup(
        [
          "stage-b/02-brass-robot/cut-1/corrections.json",
          "stage-b/02-brass-robot/cut-1/look-verdict.json",
          "stage-b/02-brass-robot/cut-1/corrections-slice9-names.json",
          "stage-b/02-brass-robot/cut-1/corrections-slice9-points.json",
        ],
        async () => {
          writeFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/corrections.json"),
            JSON.stringify({ correctionCount: 1 }),
          );
          unlinkSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/look-verdict.json"),
          );
          writeFileSync(
            join(
              outDir,
              "stage-b/02-brass-robot/cut-1/corrections-slice9-names.json",
            ),
            "{broken",
          );
          writeFileSync(
            join(
              outDir,
              "stage-b/02-brass-robot/cut-1/corrections-slice9-points.json",
            ),
            JSON.stringify({ correctionCount: 1 }),
          );
          const res = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(res.exitCode).toBe(1);
          const ev = asEvidence(res.output);
          expect(findRow(ev, "02-brass-robot:cut-1:corrections").status).toBe(
            "fail",
          );
          expect(findRow(ev, "02-brass-robot:cut-1:parts-look").status).toBe(
            "not needed",
          );
          expect(
            findRow(ev, "02-brass-robot:cut-1:slice9-find-parts-names").status,
          ).toBe("not measured");
          expect(
            findRow(ev, "02-brass-robot:cut-1:slice9-find-parts-points").status,
          ).toBe("fail");
        },
      );

      // Point 3: 99-px character with 10-px joint error stays 10/99 when headonly is removed, and is withheld when outline is removed
      await withBackup(
        [
          "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
          "stage-b/01-fox-wizard/cut-1/headonly-1.png",
          "stage-b/01-fox-wizard/cut-1/outline.png",
        ],
        async () => {
          // inFig runs from y=14 (head cy=30, r=16) to y=112 (body y1=112) => exact height 99 px!
          // Shift neck by +10 px in slice10-joints.json and update manifest sha256.
          const jPath = join(
            outDir,
            "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
          );
          const jObj = z
            .object({
              joints: z.record(z.string(), z.tuple([z.number(), z.number()])),
            })
            .passthrough()
            .parse(JSON.parse(readFileSync(jPath, "utf8")));
          jObj.joints["neck"] = [64, 54]; // marked neck is [64, 44] => 10 px error
          writeFileSync(jPath, JSON.stringify(jObj, null, 2));
          const m = loadManifest(manifestPath);
          m.entries["stage-b-01-fox-wizard-cut-1-joints"]!.sha256 =
            sha256File(jPath);
          saveManifest(manifestPath, m);

          // Remove headonly-1.png: joint-errors-slice10 MUST still use 99 px (10/99 = 0.10101), NOT 128 px (0.078125)
          unlinkSync(
            join(outDir, "stage-b/01-fox-wizard/cut-1/headonly-1.png"),
          );
          const resNoHeadOnly = await runCli(
            ["evaluate", outDir, "--character", "01-fox-wizard"],
            cliOpts,
          );
          const evNoHeadOnly = asEvidence(resNoHeadOnly.output);
          const jRow = findRow(
            evNoHeadOnly,
            "01-fox-wizard:cut-1:joint-errors-slice10",
          );
          expect(jRow.status).toBe("pass");
          expect(Number(jRow.value)).toBeCloseTo(10 / 99, 5);

          // Point 4a: removing headonly-1.png MUST also make cut-1-vs-cut-2 refits "not measured" (no single-body fallback!)
          expect(
            findRow(
              evNoHeadOnly,
              "01-fox-wizard:cut-1-vs-cut-2:refit-outline-rect",
            ).status,
          ).toBe("not measured");
          expect(
            findRow(
              evNoHeadOnly,
              "01-fox-wizard:cut-1-vs-cut-2:refit-slice10-model",
            ).status,
          ).toBe("not measured");

          // Remove outline.png: joint-errors-slice10 MUST be "not measured" (never fall back to 128 px canvas)
          unlinkSync(join(outDir, "stage-b/01-fox-wizard/cut-1/outline.png"));
          const resNoOutline = await runCli(
            ["evaluate", outDir, "--character", "01-fox-wizard"],
            cliOpts,
          );
          expect(
            findRow(
              asEvidence(resNoOutline.output),
              "01-fox-wizard:cut-1:joint-errors-slice10",
            ).status,
          ).toBe("not measured");
        },
      );

      // Point 4b: removing cut-1/find-tail.png (tailed char) -> cut-1-vs-cut-2 refits not measured;
      // removing cut-1/slice10-joints.json -> BOTH Slice 9 rows not measured;
      // adding unscheduled find-tail.png to tailless char (02-brass-robot) -> error naming find-tail.png
      await withBackup(
        [
          "stage-b/01-fox-wizard/cut-1/find-tail.png",
          "stage-b/01-fox-wizard/cut-1/slice10-joints.json",
          "stage-b/02-brass-robot/cut-1/find-tail.png",
        ],
        async () => {
          unlinkSync(join(outDir, "stage-b/01-fox-wizard/cut-1/find-tail.png"));
          const evNoTail = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "01-fox-wizard"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(evNoTail, "01-fox-wizard:cut-1-vs-cut-2:refit-outline-rect")
              .status,
          ).toBe("not measured");

          unlinkSync(
            join(outDir, "stage-b/01-fox-wizard/cut-1/slice10-joints.json"),
          );
          const evNoJoints = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "01-fox-wizard"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(evNoJoints, "01-fox-wizard:cut-1:slice9-find-parts-names")
              .status,
          ).toBe("not measured");
          expect(
            findRow(evNoJoints, "01-fox-wizard:cut-1:slice9-find-parts-points")
              .status,
          ).toBe("not measured");

          // Add unscheduled find-tail.png to tailless 02-brass-robot
          writeFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/find-tail.png"),
            servers.pngPose,
          );
          const resExtraTail = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(resExtraTail.exitCode).toBe(1);
          const evExtraTail = asEvidence(resExtraTail.output);
          const rExtra = findRow(
            evExtraTail,
            "02-brass-robot:cut-1:rest-difference",
          );
          expect(rExtra.status).toBe("not measured");
          expect(rExtra.reason).toContain("find-tail.png");
        },
      );

      // Point 5: breaking manifest.json AFTER a good run MUST overwrite evidence.json on disk with incomplete
      await withBackup(["manifest.json"], async () => {
        writeFileSync(
          join(outDir, "evidence.json"),
          JSON.stringify({ status: "complete", stale: true }),
        );
        writeFileSync(manifestPath, "{broken manifest");
        const res = await runCli(
          ["evaluate", outDir, "--character", "02-brass-robot"],
          cliOpts,
        );
        expect(res.exitCode).toBe(1);
        const onDisk = asEvidence(
          JSON.parse(readFileSync(join(outDir, "evidence.json"), "utf8")),
        );
        expect(onDisk.status).toBe("incomplete");
        expect(onDisk.summary.notMeasuredRows).toBe(onDisk.summary.totalRows);
      });

      // Point 7: head mask covering the entire figure -> in-place has status "can't be measured" & parts-look is "not needed"
      await withBackup(
        [
          "stage-b/02-brass-robot/cut-1/find-head.png",
          "stage-b/02-brass-robot/cut-1/look-verdict.json",
        ],
        async () => {
          const fhPath = join(
            outDir,
            "stage-b/02-brass-robot/cut-1/find-head.png",
          );
          copyFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/outline.png"),
            fhPath,
          );
          const m = loadManifest(manifestPath);
          m.entries["stage-b-02-brass-robot-cut-1-find-head"]!.sha256 =
            sha256File(fhPath);
          saveManifest(manifestPath, m);
          unlinkSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/look-verdict.json"),
          );

          const res = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          const ev = asEvidence(res.output);
          expect(findRow(ev, "02-brass-robot:cut-1:in-place").status).toBe(
            "can't be measured",
          );
          expect(findRow(ev, "02-brass-robot:cut-1:parts-look").status).toBe(
            "not needed",
          );
        },
      );

      // Point 8: changed jobId/seed in manifest AND copied cut-1 joints to cut-2 with updated sha256 MUST fail verification
      await withBackup(
        ["stage-b/02-brass-robot/cut-2/slice10-joints.json"],
        async () => {
          // 8a: change entry.jobId and entry.seed in manifest
          const m1 = loadManifest(manifestPath);
          const e1 = m1.entries["stage-b-02-brass-robot-cut-1-joints"]!;
          e1.jobId = "stage-b-02-brass-robot-cut-2-joints";
          e1.seed = m1.entries["stage-b-02-brass-robot-cut-2-joints"]!.seed;
          saveManifest(manifestPath, m1);
          const ev8a = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "02-brass-robot"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(ev8a, "02-brass-robot:cut-1:joint-errors-slice10").status,
          ).toBe("not measured");
        },
      );
      await withBackup(
        ["stage-b/02-brass-robot/cut-2/slice10-joints.json"],
        async () => {
          // 8b: copy cut-1/slice10-joints.json over cut-2/slice10-joints.json and update manifest sha256
          const c2Path = join(
            outDir,
            "stage-b/02-brass-robot/cut-2/slice10-joints.json",
          );
          copyFileSync(
            join(outDir, "stage-b/02-brass-robot/cut-1/slice10-joints.json"),
            c2Path,
          );
          const m2 = loadManifest(manifestPath);
          m2.entries["stage-b-02-brass-robot-cut-2-joints"]!.sha256 =
            sha256File(c2Path);
          saveManifest(manifestPath, m2);
          const ev8b = asEvidence(
            (
              await runCli(
                ["evaluate", outDir, "--character", "02-brass-robot"],
                cliOpts,
              )
            ).output,
          );
          expect(
            findRow(ev8b, "02-brass-robot:cut-2:joint-errors-slice10").status,
          ).toBe("not measured");
          expect(
            findRow(ev8b, "02-brass-robot:cut-1-vs-cut-2:refit-slice10-model")
              .status,
          ).toBe("not measured");
        },
      );

      // Point 9: marks dated 5 ms before a 10 ms method job's end (5 ms AFTER start) MUST be rejected
      await withBackup(
        ["stage-b/02-brass-robot/cut-1/marks.json"],
        async () => {
          const m = loadManifest(manifestPath);
          const jEnt = m.entries["stage-b-02-brass-robot-cut-1-joints"]!;
          const endMs = Date.parse(jEnt.completedAt);
          const startMs = endMs - 10;
          jEnt.startedAt = new Date(startMs).toISOString();
          jEnt.durationSeconds = 0.01;
          saveManifest(manifestPath, m);

          const midIso = new Date(endMs - 5).toISOString();
          const mRel = "stage-b/02-brass-robot/cut-1/marks.json";
          const mAbs = join(outDir, mRel);
          writeFileSync(
            mAbs,
            JSON.stringify(
              makeSealedMarks({
                outDir,
                ch: TWELVE_CHARACTERS[1]!,
                imageRelPath: "stage-b/02-brass-robot/cut-1/pose-1.png",
                mode: "full",
                markedAt: midIso,
                orderIndex: ordByRel.get(mRel) ?? 6,
              }),
            ),
          );
          const newSha = sha256File(mAbs);
          const m2 = loadManifest(manifestPath);
          for (const ent of Object.values(m2.entries)) {
            if (ent.inputChecksums && mRel in ent.inputChecksums) {
              ent.inputChecksums[mRel] = newSha;
            }
          }
          saveManifest(manifestPath, m2);

          const res9 = await runCli(
            ["evaluate", outDir, "--character", "02-brass-robot"],
            cliOpts,
          );
          expect(res9.exitCode).toBe(1);
          expect(
            findRow(
              asEvidence(res9.output),
              "02-brass-robot:cut-1:rest-difference",
            ).status,
          ).toBe("not measured");
        },
      );
    } finally {
      servers.close();
      rmSync(outDir, { recursive: true, force: true });
      rmSync(backupDir, { recursive: true, force: true });
    }
  }, 60_000);
});
