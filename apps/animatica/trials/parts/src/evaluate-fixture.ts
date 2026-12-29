import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { z } from "zod";
import { runCli } from "./cli.js";
import {
  computeInputChecksums,
  loadManifest,
  saveManifest,
  sha256File,
  writeBytesAtomic,
} from "./card-turn.js";
import { prepareComfyJob } from "./comfy-requests.js";
import {
  buildStageBJobs,
  TWELVE_CHARACTERS,
  type CharacterDef,
  type StageBComfyJobSpec,
} from "./fixed-set.js";
import {
  computeLlamaJointsRequestHash,
  DEFAULT_JOINTS_MODEL,
} from "./joints.js";
import { CHARACTER_KINDS, getSlice10BonesForKind } from "./kinds.js";
import {
  getPicturePresence,
  sealHandMarks,
  type HandMarksAbsentEntry,
  type HandMarksFile,
} from "./marks.js";
import { parseAndWriteComfyResult } from "./result-io.js";

export type SyntheticFigureGeom = {
  size: number;
  headCx: number;
  headCy: number;
  headR: number;
  bodyX0: number;
  bodyX1: number;
  bodyY0: number;
  bodyY1: number;
  leftX0: number;
  leftX1: number;
  rightX0: number;
  rightX1: number;
  armY0: number;
  armY1: number;
  tailX0: number;
  tailX1: number;
  tailY0: number;
  tailY1: number;
  propX0: number;
  propX1: number;
  neck: [number, number];
  leftShoulder: [number, number];
  rightShoulder: [number, number];
  tailRoot: [number, number];
  narrowLeftArm: [number, number, number, number];
};

export const GEOM_64: SyntheticFigureGeom = {
  size: 64,
  headCx: 32,
  headCy: 12,
  headR: 10,
  bodyX0: 19,
  bodyX1: 45,
  bodyY0: 22,
  bodyY1: 52,
  leftX0: 4,
  leftX1: 18,
  rightX0: 46,
  rightX1: 60,
  armY0: 25,
  armY1: 34,
  tailX0: 26,
  tailX1: 38,
  tailY0: 53,
  tailY1: 62,
  propX0: 0,
  propX1: 3,
  neck: [32, 22],
  leftShoulder: [17, 29],
  rightShoulder: [47, 29],
  tailRoot: [32, 52],
  narrowLeftArm: [14, 24, 18, 38],
};

export const GEOM_80: SyntheticFigureGeom = {
  size: 80,
  headCx: 40,
  headCy: 16,
  headR: 12,
  bodyX0: 26,
  bodyX1: 54,
  bodyY0: 28,
  bodyY1: 65,
  leftX0: 6,
  leftX1: 25,
  rightX0: 55,
  rightX1: 74,
  armY0: 32,
  armY1: 42,
  tailX0: 34,
  tailX1: 46,
  tailY0: 66,
  tailY1: 75,
  propX0: 1,
  propX1: 5,
  neck: [40, 28],
  leftShoulder: [24, 37],
  rightShoulder: [56, 37],
  tailRoot: [40, 65],
  narrowLeftArm: [20, 30, 25, 48],
};

/** Exact 128x128 geometry where the figure runs from y=14 to y=112 (exact 99 px height). */
export const GEOM_128: SyntheticFigureGeom = {
  size: 128,
  headCx: 64,
  headCy: 30,
  headR: 16,
  bodyX0: 46,
  bodyX1: 82,
  bodyY0: 44,
  bodyY1: 112,
  leftX0: 18,
  leftX1: 45,
  rightX0: 83,
  rightX1: 110,
  armY0: 48,
  armY1: 60,
  tailX0: 56,
  tailX1: 72,
  tailY0: 113,
  tailY1: 122,
  propX0: 6,
  propX1: 17,
  neck: [64, 44],
  leftShoulder: [42, 54],
  rightShoulder: [86, 54],
  tailRoot: [64, 112],
  narrowLeftArm: [38, 45, 45, 65],
};

export function rectPoly(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): Array<[number, number]> {
  const pts: Array<[number, number]> = [];
  const lerp = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
  for (let i = 0; i < 3; i++) pts.push([lerp(x0, x1, i / 3), y0]);
  for (let i = 0; i < 3; i++) pts.push([x1, lerp(y0, y1, i / 3)]);
  for (let i = 0; i < 3; i++) pts.push([lerp(x1, x0, i / 3), y1]);
  for (let i = 0; i < 3; i++) pts.push([x0, lerp(y1, y0, i / 3)]);
  return pts;
}

export function circlePoly(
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

export function makeSealedMarksForGeom(params: {
  geom: SyntheticFigureGeom;
  outDir: string;
  ch: CharacterDef;
  imageRelPath: string;
  mode: "full" | "joints-only";
  markedAt: string;
  orderIndex: number;
  leftArmOverride?: Array<[number, number]>;
  absent?: HandMarksAbsentEntry[];
}) {
  const { geom } = params;
  const [leftId, rightId] = CHARACTER_KINDS[params.ch.kind].limbPair;
  const absentTail = params.absent?.some((a) => a.item === "tail") ?? false;
  const absentProp = params.absent?.some((a) => a.item === "prop") ?? false;
  const showTail = params.ch.hasTail && !absentTail;
  const showProp = params.ch.hasProp && !absentProp;

  const joints: Record<string, [number, number]> = {
    neck: [...geom.neck],
    "left-shoulder": [...geom.leftShoulder],
    "right-shoulder": [...geom.rightShoulder],
    ...(showTail ? { "tail-root": [...geom.tailRoot] } : {}),
  };
  const parts: Record<string, Array<[number, number]>> | undefined =
    params.mode === "full"
      ? {
          head: circlePoly(geom.headCx, geom.headCy - 2, geom.headR),
          body: rectPoly(geom.bodyX0, geom.bodyY0, geom.bodyX1, geom.bodyY1),
          [leftId]:
            params.leftArmOverride ??
            rectPoly(geom.leftX0, geom.armY0, geom.leftX1, geom.armY1),
          [rightId]: rectPoly(
            geom.rightX0,
            geom.armY0,
            geom.rightX1,
            geom.armY1,
          ),
          ...(showTail
            ? {
                tail: rectPoly(
                  geom.tailX0,
                  geom.tailY0,
                  geom.tailX1,
                  geom.tailY1,
                ),
              }
            : {}),
          ...(showProp
            ? {
                prop: rectPoly(
                  geom.propX0,
                  geom.armY0,
                  geom.propX1,
                  geom.armY1,
                ),
              }
            : {}),
        }
      : undefined;

  return sealHandMarks({
    characterId: params.ch.id,
    mode: params.mode,
    imageRelPath: params.imageRelPath,
    imageSha256: sha256File(join(params.outDir, params.imageRelPath)),
    width: geom.size,
    height: geom.size,
    orderIndex: params.orderIndex,
    markedAt: params.markedAt,
    correctedOnce: true,
    ...(params.mode === "full" && showProp ? { carryingArm: leftId } : {}),
    ...(params.absent && params.absent.length > 0
      ? { absent: params.absent }
      : {}),
    ...(parts ? { parts } : {}),
    joints,
  });
}

async function renderMaskPng(
  size: number,
  pred: (x: number, y: number) => boolean,
  rgb = false,
): Promise<Buffer> {
  const ch = rgb ? 3 : 1;
  const buf = Buffer.alloc(size * size * ch);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (pred(x, y)) {
        const i = (y * size + x) * ch;
        buf[i] = 255;
        if (rgb) {
          buf[i + 1] = 180;
          buf[i + 2] = 120;
        }
      }
    }
  }
  return sharp(buf, { raw: { width: size, height: size, channels: ch } })
    .png()
    .toBuffer();
}

export async function createSyntheticStageBServers(
  geom: SyntheticFigureGeom = GEOM_80,
) {
  const inHead = (x: number, y: number) =>
    Math.hypot(x - geom.headCx, y - geom.headCy) <= geom.headR;
  const inBody = (x: number, y: number) =>
    x >= geom.bodyX0 &&
    x <= geom.bodyX1 &&
    y >= geom.bodyY0 &&
    y <= geom.bodyY1;
  const inLeft = (x: number, y: number) =>
    x >= geom.leftX0 && x < geom.bodyX0 && y >= geom.armY0 && y <= geom.armY1;
  const inRight = (x: number, y: number) =>
    x > geom.bodyX1 && x <= geom.rightX1 && y >= geom.armY0 && y <= geom.armY1;
  const inNoHead = (x: number, y: number) =>
    inBody(x, y) || inLeft(x, y) || inRight(x, y);
  const inFig = (x: number, y: number) => inHead(x, y) || inNoHead(x, y);
  const inTailStrip = (x: number, y: number) =>
    x >= geom.tailX0 &&
    x <= geom.tailX1 &&
    y >= geom.tailY0 &&
    y <= geom.tailY1;

  const [
    pngPose,
    pngNoHead,
    pngOutline,
    pngNoHeadOutline,
    pngHeadMask,
    pngBodyMask,
    pngLeftMask,
    pngRightMask,
    pngTailMask,
    pngEmpty,
  ] = await Promise.all([
    renderMaskPng(geom.size, inFig, true),
    renderMaskPng(geom.size, inNoHead, true),
    renderMaskPng(geom.size, inFig, false),
    renderMaskPng(geom.size, inNoHead, false),
    renderMaskPng(geom.size, inHead, false),
    renderMaskPng(geom.size, inBody, false),
    renderMaskPng(geom.size, inLeft, false),
    renderMaskPng(geom.size, inRight, false),
    renderMaskPng(geom.size, inTailStrip, false),
    renderMaskPng(geom.size, () => false, false),
  ]);

  const uploadedKind = new Map<string, "pose" | "nohead">();
  const filePayloads = new Map<string, Buffer>();
  const historyRecords: Record<string, unknown> = {};
  const llamaRequestedBones: string[][] = [];
  const submittedPrompts: Array<{
    promptText: string;
    seed: number | null;
    samDetectCount: number;
    isBiRefNet: boolean;
  }> = [];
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
        let seed: number | null = null;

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
          if (node.class_type === "KSampler") {
            const s = node.inputs["seed"];
            if (typeof s === "number") seed = s;
          }
          if (node.class_type === "LoadImage") {
            const im = node.inputs["image"];
            if (typeof im === "string") loadImgName = im;
          }
          if (node.class_type === "SAM3_Detect") samDetectCount++;
          if (node.class_type === "BiRefNetRMBG") isBiRefNet = true;
        }
        submittedPrompts.push({
          promptText,
          seed,
          samDetectCount,
          isBiRefNet,
        });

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

  const normPt = (pt: [number, number]) => ({
    x: Math.round((pt[0] / geom.size) * 1000),
    y: Math.round((pt[1] / geom.size) * 1000),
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
        llamaRequestedBones.push(boneNames);

        const coordByName = (name: string): { x: number; y: number } => {
          const low = name.toLowerCase();
          if (low === "body") return normPt([geom.headCx, geom.bodyY1]);
          if (low === "head") return normPt(geom.neck);
          if (low.startsWith("left")) return normPt(geom.leftShoulder);
          if (low.startsWith("right")) return normPt(geom.rightShoulder);
          return normPt(geom.tailRoot);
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
    llamaRequestedBones,
    getLlamaRequests: () => llamaRequestedBones.length,
    submittedPrompts,
    close: () => {
      comfyServer.close();
      llamaServer.close();
    },
  };
}

export const EvidenceSchema = z.object({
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
  absentSummary: z
    .object({
      tail: z.object({
        item: z.literal("tail"),
        absentCount: z.number(),
        expectedCuttingPictures: z.number(),
        expectedAllPictures: z.number(),
        pictures: z.array(
          z.object({
            picture: z.string(),
            marksPath: z.string(),
            why: z.string(),
          }),
        ),
      }),
      prop: z.object({
        item: z.literal("prop"),
        absentCount: z.number(),
        expectedCuttingPictures: z.number(),
        expectedAllPictures: z.number(),
        pictures: z.array(
          z.object({
            picture: z.string(),
            marksPath: z.string(),
            why: z.string(),
          }),
        ),
      }),
    })
    .optional(),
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

export type ParsedEvidence = z.infer<typeof EvidenceSchema>;

export function asEvidence(output: unknown): ParsedEvidence {
  return EvidenceSchema.parse(output);
}

export function findRow(ev: ParsedEvidence, rowId: string) {
  const row = ev.rows.find((r) => r.rowId === rowId);
  if (!row) throw new Error(`Missing expected row ${rowId}`);
  return row;
}

export type PreparedFixtureMeta = {
  markIso: string;
  markOrderByRel: Record<string, number>;
  pngEmptyBase64: string;
};

/**
 * Build one complete prepared Stage B output directory for the given characters & geometry
 * (all Stage A accepted, cutting, changed, marks, joints, parts, and per-way look verdicts).
 */
export async function buildPreparedStageBDir(params: {
  outDir: string;
  geom: SyntheticFigureGeom;
  characters: readonly CharacterDef[];
  absentByMarksRel?: Readonly<Record<string, HandMarksAbsentEntry[]>>;
}): Promise<PreparedFixtureMeta> {
  const { outDir, geom, characters } = params;
  const cardStopPath = join(outDir, "card-stop.txt");
  const servers = await createSyntheticStageBServers(geom);
  try {
    const manifestPath = join(outDir, "manifest.json");
    const manifest = loadManifest(manifestPath);
    const accepted: Record<string, { try: 1; sha256: string }> = {};
    for (const ch of characters) {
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
      editOutputSize: geom.size,
      stepDeg: 60,
      silent: true,
    };

    const isAllTwelve = characters.length === TWELVE_CHARACTERS.length;
    if (isAllTwelve) {
      if (
        (await runCli(["cutting-pictures", outDir], cliOpts)).exitCode !== 0
      ) {
        throw new Error("fixture cutting-pictures failed");
      }
      if (
        (await runCli(["changed-pictures", outDir], cliOpts)).exitCode !== 0
      ) {
        throw new Error("fixture changed-pictures failed");
      }
    } else {
      for (const ch of characters) {
        if (
          (
            await runCli(
              ["cutting-pictures", outDir, "--character", ch.id],
              cliOpts,
            )
          ).exitCode !== 0
        ) {
          throw new Error(`fixture cutting-pictures failed for ${ch.id}`);
        }
        if (
          (
            await runCli(
              ["changed-pictures", outDir, "--character", ch.id],
              cliOpts,
            )
          ).exitCode !== 0
        ) {
          throw new Error(`fixture changed-pictures failed for ${ch.id}`);
        }
      }
    }

    const markIso = new Date().toISOString();
    let markOrder = 0;
    const markOrderByRel: Record<string, number> = {};
    for (const ch of characters) {
      const finMarksRel = `stage-a/${ch.id}/marks.json`;
      markOrderByRel[finMarksRel] = markOrder;
      writeFileSync(
        join(outDir, finMarksRel),
        JSON.stringify(
          makeSealedMarksForGeom({
            geom,
            outDir,
            ch,
            imageRelPath: `stage-a/${ch.id}/finished.png`,
            mode: "joints-only",
            markedAt: markIso,
            orderIndex: markOrder++,
          }),
        ),
      );
      for (const cutIdx of [1, 2] as const) {
        const cutRel = `stage-b/${ch.id}/cut-${cutIdx}`;
        const poseRel = `${cutRel}/pose-1.png`;
        const cutMarksRel = `${cutRel}/marks.json`;
        markOrderByRel[cutMarksRel] = markOrder;
        const absent = params.absentByMarksRel?.[cutMarksRel];
        writeFileSync(
          join(outDir, cutMarksRel),
          JSON.stringify(
            makeSealedMarksForGeom({
              geom,
              outDir,
              ch,
              imageRelPath: poseRel,
              mode: "full",
              markedAt: markIso,
              orderIndex: markOrder++,
              ...(absent ? { absent } : {}),
            }),
          ),
        );
      }
      for (const redrawIdx of [1, 2] as const) {
        const redrawRel = `stage-b/${ch.id}/redraw-${redrawIdx}`;
        const redMarksRel = `${redrawRel}/marks.json`;
        markOrderByRel[redMarksRel] = markOrder;
        writeFileSync(
          join(outDir, redMarksRel),
          JSON.stringify(
            makeSealedMarksForGeom({
              geom,
              outDir,
              ch,
              imageRelPath: `${redrawRel}/changed.png`,
              mode: "joints-only",
              markedAt: markIso,
              orderIndex: markOrder++,
            }),
          ),
        );
      }
    }

    await new Promise<void>((r) => setTimeout(r, 20));
    if (isAllTwelve) {
      if ((await runCli(["check-marks", outDir], cliOpts)).exitCode !== 0) {
        throw new Error("fixture check-marks failed");
      }
      if ((await runCli(["joints", outDir], cliOpts)).exitCode !== 0) {
        throw new Error("fixture joints failed");
      }
      if ((await runCli(["parts", outDir], cliOpts)).exitCode !== 0) {
        throw new Error("fixture parts failed");
      }
    } else {
      for (const ch of characters) {
        if (
          (await runCli(["check-marks", outDir, "--character", ch.id], cliOpts))
            .exitCode !== 0
        ) {
          throw new Error(`fixture check-marks failed for ${ch.id}`);
        }
        if (
          (await runCli(["joints", outDir, "--character", ch.id], cliOpts))
            .exitCode !== 0
        ) {
          throw new Error(`fixture joints failed for ${ch.id}`);
        }
        if (
          (await runCli(["parts", outDir, "--character", ch.id], cliOpts))
            .exitCode !== 0
        ) {
          throw new Error(`fixture parts failed for ${ch.id}`);
        }
      }
    }

    // Record per-way look verdicts tied to each way's exact parts checksum
    const lookIso = new Date().toISOString();
    const recordLooks = (ch: CharacterDef, ev: ParsedEvidence) => {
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
              findRow(ev, `${ch.id}:${sub}:${rowKey}`).details,
            ).expectedPartsSha256;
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
        }
      }
    };

    if (isAllTwelve) {
      const preEv = asEvidence(
        (await runCli(["evaluate", outDir], cliOpts)).output,
      );
      for (const ch of characters) recordLooks(ch, preEv);
    } else {
      for (const ch of characters) {
        const preEv = asEvidence(
          (await runCli(["evaluate", outDir, "--character", ch.id], cliOpts))
            .output,
        );
        recordLooks(ch, preEv);
      }
    }

    return {
      markIso,
      markOrderByRel,
      pngEmptyBase64: servers.pngEmpty.toString("base64"),
    };
  } finally {
    servers.close();
  }
}

/**
 * Fast deterministic fixture seeder: writes the exact same verified Stage A/B files,
 * sealed marks, Slice 10 joints, Slice 9 masks, per-way look verdicts, and manifest
 * entries (with real `sha256`, `inputChecksums`, `requestHash`, `outputFiles`, and
 * blind timestamps) WITHOUT spawning HTTP servers or 48x 768x768 sharp PNG resizes.
 * Every artifact still passes `EvidenceDoor` in full with zero shortcuts.
 */
export async function seedPreparedStageBDirFast(params: {
  outDir: string;
  geom: SyntheticFigureGeom;
  characters: readonly CharacterDef[];
  absentByMarksRel?: Readonly<Record<string, HandMarksAbsentEntry[]>>;
}): Promise<PreparedFixtureMeta> {
  const { outDir, geom, characters } = params;
  const inHead = (x: number, y: number) =>
    Math.hypot(x - geom.headCx, y - geom.headCy) <= geom.headR;
  const inBody = (x: number, y: number) =>
    x >= geom.bodyX0 &&
    x <= geom.bodyX1 &&
    y >= geom.bodyY0 &&
    y <= geom.bodyY1;
  const inLeft = (x: number, y: number) =>
    x >= geom.leftX0 && x < geom.bodyX0 && y >= geom.armY0 && y <= geom.armY1;
  const inRight = (x: number, y: number) =>
    x > geom.bodyX1 && x <= geom.rightX1 && y >= geom.armY0 && y <= geom.armY1;
  const inNoHead = (x: number, y: number) =>
    inBody(x, y) || inLeft(x, y) || inRight(x, y);
  const inFig = (x: number, y: number) => inHead(x, y) || inNoHead(x, y);
  const inTailStrip = (x: number, y: number) =>
    x >= geom.tailX0 &&
    x <= geom.tailX1 &&
    y >= geom.tailY0 &&
    y <= geom.tailY1;

  const [
    pngPose,
    pngNoHead,
    pngOutline,
    pngNoHeadOutline,
    pngHeadMask,
    pngBodyMask,
    pngLeftMask,
    pngRightMask,
    pngTailMask,
    pngEmpty,
  ] = await Promise.all([
    renderMaskPng(geom.size, inFig, true),
    renderMaskPng(geom.size, inNoHead, true),
    renderMaskPng(geom.size, inFig, false),
    renderMaskPng(geom.size, inNoHead, false),
    renderMaskPng(geom.size, inHead, false),
    renderMaskPng(geom.size, inBody, false),
    renderMaskPng(geom.size, inLeft, false),
    renderMaskPng(geom.size, inRight, false),
    renderMaskPng(geom.size, inTailStrip, false),
    renderMaskPng(geom.size, () => false, false),
  ]);

  const decodeRgba = async (png: Buffer) => {
    const { data } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  };
  const [rgbaHead, rgbaBody, rgbaLeft, rgbaRight, rgbaTail] = await Promise.all(
    [
      decodeRgba(pngHeadMask),
      decodeRgba(pngBodyMask),
      decodeRgba(pngLeftMask),
      decodeRgba(pngRightMask),
      decodeRgba(pngTailMask),
    ],
  );
  const maskPicEntries = [
    { filename: "head.png", bytes: pngHeadMask, rgba: rgbaHead },
    { filename: "body.png", bytes: pngBodyMask, rgba: rgbaBody },
    { filename: "left.png", bytes: pngLeftMask, rgba: rgbaLeft },
    { filename: "right.png", bytes: pngRightMask, rgba: rgbaRight },
    { filename: "tail.png", bytes: pngTailMask, rgba: rgbaTail },
  ];

  const poseTimeIso = "2026-12-28T22:00:00.000Z";
  const markIso = "2026-12-28T22:05:00.000Z";
  const methodStartIso = "2026-12-28T22:10:00.000Z";
  const methodEndIso = "2026-12-28T22:10:01.000Z";
  const lookIso = "2026-12-28T22:15:00.000Z";
  const nativeSize = { width: geom.size, height: geom.size };

  const manifestPath = join(outDir, "manifest.json");
  const manifest = loadManifest(manifestPath);
  const accepted: Record<string, { try: 1; sha256: string }> = {};
  const acceptedPaths: Record<string, string> = {};

  for (const ch of characters) {
    const rel = `stage-a/${ch.id}/finished.png`;
    const fin = join(outDir, rel);
    mkdirSync(dirname(fin), { recursive: true });
    writeFileSync(fin, pngPose);
    const sha = sha256File(fin);
    manifest.entries[`stage-a-${ch.id}`] = {
      jobId: `stage-a-${ch.id}`,
      backend: "comfy",
      status: "completed",
      outputPath: rel,
      sha256: sha,
      nativeSize,
      seed: ch.baseSeed,
      durationSeconds: 1,
      startedAt: poseTimeIso,
      completedAt: poseTimeIso,
    };
    accepted[ch.id] = { try: 1, sha256: sha };
    acceptedPaths[ch.id] = rel;
  }
  writeFileSync(
    join(outDir, "accepted.json"),
    JSON.stringify(accepted, null, 2),
  );

  // Build all Stage B jobs for the selected characters
  const allStageBJobs = characters.flatMap((ch) =>
    buildStageBJobs(acceptedPaths, ch.id),
  );

  // 1. Write cutting-pose, changed-color, changed-pose, and their outlines FIRST (before marks)
  const poseKinds = new Set([
    "cutting-pose",
    "changed-color",
    "changed-pose",
    "outline",
  ]);
  const writeComfySimple = async (
    job: StageBComfyJobSpec,
    bytes: Buffer,
    startedAt: string,
    completedAt: string,
  ) => {
    const destPath = join(outDir, job.outputRelPath);
    const prepared = await prepareComfyJob({
      job,
      outputDir: outDir,
      attemptPrefix: "seed-",
      editOutputSize: geom.size,
    });
    writeBytesAtomic(destPath, bytes);
    manifest.entries[job.jobId] = {
      jobId: job.jobId,
      kind: job.kind,
      backend: "comfy",
      status: "completed",
      outputPath: job.outputRelPath,
      sha256: sha256File(destPath),
      nativeSize: prepared.nativeSize,
      inputChecksums: prepared.inputChecksums,
      requestHash: prepared.requestHash,
      pendingPrefix: "seed-",
      seed: job.seed,
      durationSeconds: 1,
      startedAt,
      completedAt,
    };
  };

  for (const job of allStageBJobs) {
    if (job.backend !== "comfy" || !poseKinds.has(job.kind)) continue;
    const bytes = job.kind === "outline" ? pngOutline : pngPose;
    await writeComfySimple(job, bytes, poseTimeIso, poseTimeIso);
  }

  // 2. Write all sealed marks (blind window: strictly after poseTimeIso, strictly before methodStartIso)
  let markOrder = 0;
  const markOrderByRel: Record<string, number> = {};
  const marksByRel = new Map<string, HandMarksFile>();
  for (const ch of characters) {
    const finMarksRel = `stage-a/${ch.id}/marks.json`;
    markOrderByRel[finMarksRel] = markOrder;
    const finMarks = makeSealedMarksForGeom({
      geom,
      outDir,
      ch,
      imageRelPath: `stage-a/${ch.id}/finished.png`,
      mode: "joints-only",
      markedAt: markIso,
      orderIndex: markOrder++,
    });
    writeBytesAtomic(join(outDir, finMarksRel), JSON.stringify(finMarks));
    marksByRel.set(finMarksRel, finMarks);

    for (const cutIdx of [1, 2] as const) {
      const cutRel = `stage-b/${ch.id}/cut-${cutIdx}`;
      const cutMarksRel = `${cutRel}/marks.json`;
      markOrderByRel[cutMarksRel] = markOrder;
      const absent = params.absentByMarksRel?.[cutMarksRel];
      const cutMarks = makeSealedMarksForGeom({
        geom,
        outDir,
        ch,
        imageRelPath: `${cutRel}/pose-1.png`,
        mode: "full",
        markedAt: markIso,
        orderIndex: markOrder++,
        ...(absent ? { absent } : {}),
      });
      writeBytesAtomic(join(outDir, cutMarksRel), JSON.stringify(cutMarks));
      marksByRel.set(cutMarksRel, cutMarks);
    }

    for (const redrawIdx of [1, 2] as const) {
      const redrawRel = `stage-b/${ch.id}/redraw-${redrawIdx}`;
      const redMarksRel = `${redrawRel}/marks.json`;
      markOrderByRel[redMarksRel] = markOrder;
      const redMarks = makeSealedMarksForGeom({
        geom,
        outDir,
        ch,
        imageRelPath: `${redrawRel}/changed.png`,
        mode: "joints-only",
        markedAt: markIso,
        orderIndex: markOrder++,
      });
      writeBytesAtomic(join(outDir, redMarksRel), JSON.stringify(redMarks));
      marksByRel.set(redMarksRel, redMarks);
    }
  }

  // 3. Write all Slice 10 joints JSONs (before find-parts-points which depends on them)
  const ptForBone = (boneId: string): [number, number] => {
    if (boneId === "body") return [geom.headCx, geom.bodyY1];
    if (boneId === "head") return [...geom.neck];
    if (boneId.startsWith("left")) return [...geom.leftShoulder];
    if (boneId.startsWith("right")) return [...geom.rightShoulder];
    return [...geom.tailRoot];
  };
  for (const job of allStageBJobs) {
    if (job.backend !== "llama") continue;
    const m = marksByRel.get(job.marksRequirement.marksRelPath);
    const presence = getPicturePresence(job.character, m);
    const bones = getSlice10BonesForKind(job.character.kind, presence.hasTail);
    const rawJoints: Record<string, [number, number]> = {};
    const joints: Record<string, [number, number]> = {};
    for (const b of CHARACTER_KINDS[job.character.kind].bones) {
      if (!b.required && !(presence.hasTail && b.id === "tail")) continue;
      const pt = ptForBone(b.id);
      rawJoints[b.promptName] = pt;
      joints[b.jointId] = pt;
    }
    const destPath = join(outDir, job.outputRelPath);
    writeBytesAtomic(
      destPath,
      JSON.stringify(
        {
          model: DEFAULT_JOINTS_MODEL,
          seed: job.seed,
          width: geom.size,
          height: geom.size,
          joints,
          rawJoints,
        },
        null,
        2,
      ),
    );
    const requestHash = computeLlamaJointsRequestHash({
      characterName: job.character.name,
      characterKind: job.character.kind,
      bones,
      seed: job.seed,
      nativeSize,
      model: DEFAULT_JOINTS_MODEL,
    });
    manifest.entries[job.jobId] = {
      jobId: job.jobId,
      kind: job.kind,
      backend: "llama",
      status: "completed",
      outputPath: job.outputRelPath,
      sha256: sha256File(destPath),
      nativeSize,
      inputChecksums: computeInputChecksums(outDir, job.requiredInputs),
      requestHash,
      seed: job.seed,
      durationSeconds: 1,
      startedAt: methodStartIso,
      completedAt: methodEndIso,
    };
  }

  // 4. Write all parts-extraction ComfyUI outputs (find-head, nohead, nohead-outline, headonly, find-tail, find-parts-*)
  for (const job of allStageBJobs) {
    if (job.backend !== "comfy" || poseKinds.has(job.kind)) continue;
    const m = job.marksRequirement
      ? marksByRel.get(job.marksRequirement.marksRelPath)
      : undefined;
    const presence = getPicturePresence(job.character, m);
    if (job.kind === "find-tail" && !presence.hasTail) continue;

    if (job.kind === "find-parts-names" || job.kind === "find-parts-points") {
      const destPath = join(outDir, job.outputRelPath);
      const prepared = await prepareComfyJob({
        job,
        outputDir: outDir,
        attemptPrefix: "seed-",
        editOutputSize: geom.size,
        pictureHasTail: presence.hasTail,
      });
      const count = presence.hasTail ? 5 : 4;
      const pictures = maskPicEntries.slice(0, count).map((p) => ({
        filename: p.filename,
        format: "png" as const,
        bytes: p.bytes,
        rgba: p.rgba,
        size: nativeSize,
      }));
      const written = await parseAndWriteComfyResult({
        job,
        result: {
          promptId: `seed-${job.jobId}`,
          clientId: "seed",
          pictures,
        },
        outputDir: outDir,
        destPath,
        nativeSize,
        ...(prepared.findPartsInput
          ? { findPartsInput: prepared.findPartsInput }
          : {}),
      });
      manifest.entries[job.jobId] = {
        jobId: job.jobId,
        kind: job.kind,
        backend: "comfy",
        status: "completed",
        outputPath: job.outputRelPath,
        ...(written.outputFiles ? { outputFiles: written.outputFiles } : {}),
        sha256: sha256File(destPath),
        nativeSize: prepared.nativeSize,
        inputChecksums: prepared.inputChecksums,
        requestHash: prepared.requestHash,
        pendingPrefix: "seed-",
        seed: job.seed,
        durationSeconds: 1,
        startedAt: methodStartIso,
        completedAt: methodEndIso,
      };
      continue;
    }

    const bytes =
      job.kind === "find-head"
        ? pngHeadMask
        : job.kind === "find-tail"
          ? pngTailMask
          : job.kind === "nohead"
            ? pngNoHead
            : job.kind === "nohead-outline"
              ? pngNoHeadOutline
              : pngPose;
    await writeComfySimple(job, bytes, methodStartIso, methodEndIso);
  }

  saveManifest(manifestPath, manifest);

  // 5. Compute exact per-way parts checksums once per unique (kind, hasTail, hasAbsent)
  //    representative and write look-verdict*.json for all characters.
  const cliOpts = { stepDeg: 140, silent: true };
  const shaByCombo = new Map<
    string,
    { trial: string; names: string; points: string }
  >();
  const comboKeyFor = (ch: CharacterDef, cutIdx: 1 | 2): string => {
    const m = marksByRel.get(
      `stage-b/${ch.id}/cut-${String(cutIdx)}/marks.json`,
    );
    const pres = getPicturePresence(ch, m);
    return `${ch.kind}:${String(pres.hasTail)}:${String(pres.hasProp)}`;
  };
  const extractShas = (ch: CharacterDef, ev: ParsedEvidence, cutIdx: 1 | 2) => {
    const sub = `cut-${String(cutIdx)}`;
    const readSha = (rowKey: string) =>
      z
        .object({
          expectedPartsSha256: z.string().regex(/^[0-9a-f]{64}$/),
        })
        .parse(findRow(ev, `${ch.id}:${sub}:${rowKey}`).details)
        .expectedPartsSha256;
    return {
      trial: readSha("parts-look"),
      names: readSha("slice9-find-parts-names"),
      points: readSha("slice9-find-parts-points"),
    };
  };

  for (const ch of characters) {
    const needChar = ([1, 2] as const).some(
      (cutIdx) => !shaByCombo.has(comboKeyFor(ch, cutIdx)),
    );
    if (needChar) {
      const preEv = asEvidence(
        (await runCli(["evaluate", outDir, "--character", ch.id], cliOpts))
          .output,
      );
      for (const cutIdx of [1, 2] as const) {
        const key = comboKeyFor(ch, cutIdx);
        if (!shaByCombo.has(key)) {
          shaByCombo.set(key, extractShas(ch, preEv, cutIdx));
        }
      }
    }
    for (const cutIdx of [1, 2] as const) {
      const sub = `cut-${String(cutIdx)}`;
      const cutRel = `stage-b/${ch.id}/${sub}`;
      const shas = shaByCombo.get(comboKeyFor(ch, cutIdx))!;
      for (const [sha, fileName, label] of [
        [shas.trial, "look-verdict.json", "parts-look"],
        [
          shas.names,
          "look-verdict-slice9-names.json",
          "slice9-find-parts-names",
        ],
        [
          shas.points,
          "look-verdict-slice9-points.json",
          "slice9-find-parts-points",
        ],
      ] as const) {
        writeFileSync(
          join(outDir, `${cutRel}/${fileName}`),
          JSON.stringify({
            imageSha256: sha,
            passed: true,
            reviewer: "owner",
            lookedAt: lookIso,
            sentence: `Clean ${label} parts.`,
          }),
        );
      }
    }
  }

  return {
    markIso,
    markOrderByRel,
    pngEmptyBase64: pngEmpty.toString("base64"),
  };
}

/**
 * Prepare ONE shared 12-character 80x80 fixture directory once per Vitest run
 * (synchronized across worker threads via atomic mkdir lock inside PARTS_SHARED_FIXTURE_ROOT),
 * then copy it into a fresh temp directory for the caller so independent test files run in parallel
 * without rebuilding all 12 characters anew.
 */
export async function clonePrepared12CharFixture(prefix: string): Promise<{
  outDir: string;
  meta: PreparedFixtureMeta;
  pngEmpty: Buffer;
  cleanup: () => void;
}> {
  const sharedRoot = process.env["PARTS_SHARED_FIXTURE_ROOT"];
  const baseDir = sharedRoot
    ? join(sharedRoot, "twelve-char-64")
    : mkdtempSync(join(tmpdir(), "parts-twelve-local-"));
  const metaPath = join(baseDir, ".fixture-meta.json");
  const lockDir = `${baseDir}.lock`;

  if (sharedRoot) {
    let ownsLock = false;
    while (!existsSync(metaPath)) {
      try {
        mkdirSync(lockDir, { recursive: false });
        ownsLock = true;
        break;
      } catch (err) {
        if (
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          err.code === "EEXIST"
        ) {
          await new Promise<void>((r) => setTimeout(r, 100));
          continue;
        }
        throw err;
      }
    }
    if (ownsLock) {
      try {
        if (!existsSync(metaPath)) {
          mkdirSync(baseDir, { recursive: true });
          const meta = await seedPreparedStageBDirFast({
            outDir: baseDir,
            geom: GEOM_64,
            characters: TWELVE_CHARACTERS,
          });
          writeFileSync(metaPath, JSON.stringify(meta));
        }
      } finally {
        rmSync(lockDir, { recursive: true, force: true });
      }
    }
  } else {
    const meta = await seedPreparedStageBDirFast({
      outDir: baseDir,
      geom: GEOM_64,
      characters: TWELVE_CHARACTERS,
    });
    writeFileSync(metaPath, JSON.stringify(meta));
  }

  const meta = z
    .object({
      markIso: z.string(),
      markOrderByRel: z.record(z.string(), z.number()),
      pngEmptyBase64: z.string(),
    })
    .parse(JSON.parse(readFileSync(metaPath, "utf8")));

  const outDir = mkdtempSync(join(tmpdir(), prefix));
  cpSync(baseDir, outDir, { recursive: true });
  rmSync(join(outDir, ".fixture-meta.json"), { force: true });

  return {
    outDir,
    meta,
    pngEmpty: Buffer.from(meta.pngEmptyBase64, "base64"),
    cleanup: () => {
      rmSync(outDir, { recursive: true, force: true });
      if (!sharedRoot) {
        rmSync(baseDir, { recursive: true, force: true });
      }
    },
  };
}
