import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { z } from "zod";
import type { Movement, Rig } from "@slotbench/motion";
import { buildRig, type PixelPicture } from "@slotbench/motion/build";
import { CHANGE_REQUESTS, FIXED_CASES, PICTURE_PAIRS } from "./fixed-set.js";
import { extractRequestFromPrompt } from "./prompts.js";
import { buildFixedReport } from "./report.js";
import { validateAndRepairClip } from "./scoring.js";
import { getSubject, SUBJECTS, subjectImageAbsPath } from "./subjects.js";
import type { GenerationWay } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, "..", "..", "..", "..", "..");
const WARMUP_ASSETS_DIR = join(HERE, "..", "warmup-assets");

export type PublicJudgeItem = {
  itemId: string;
  subjectName: string;
  request: string;
  rig: Rig;
  imageUrls: Record<string, string>;
  versions: { slotId: string; clip: Movement | null }[];
};

export type JudgeKeyEntry = {
  roundIndex: number;
  itemId: string;
  sourceKind: "model" | "hand-written";
  modelId?: string;
  way?: GenerationWay;
  caseId?: string;
  slots: Record<string, { versionIndex: number; taskId?: string }>;
};

export type PublicJudgeRound = {
  roundIndex: number;
  optional?: boolean;
  items: PublicJudgeItem[];
};

export type SavedAnswer = {
  itemId: string;
  keptSlots: string[];
  none: boolean;
  updatedAt: string;
};

export type Tab2Overrides = {
  joints: Record<string, { id: string; name: string; x: number; y: number }[]>;
  pairs: Record<string, string[]>;
};

function shuffle<T>(arr: readonly T[]): T[] {
  const out = [...arr];
  for (let i = out.length - 1; i > 0; i--) {
    const j = randomInt(0, i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

const SLOTS = ["A", "B", "C", "D"] as const;

async function buildMascotRig(): Promise<{
  rig: Rig;
  subjectName: string;
  imageUrls: Record<string, string>;
}> {
  const imgPath = join(WARMUP_ASSETS_DIR, "mascot-before.webp");
  const { data, info } = await sharp(imgPath)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const px: PixelPicture = {
    width: info.width,
    height: info.height,
    data: new Uint8Array(data),
  };
  const built = buildRig({
    variant: {
      id: "warmup-mascot-base",
      assetId: "warmup-mascot",
      sourceId: "warmup-mascot",
      crop: {
        source: { width: px.width, height: px.height },
        region: { x: 0, y: 0, width: px.width, height: px.height },
        output: { width: px.width, height: px.height },
      },
      pivot: { x: px.width / 2, y: px.height / 2 },
    },
    picture: px,
    target: { kind: "symbol", id: "warmup-mascot" },
    bones: [
      {
        id: "body",
        name: "Body",
        joint: { x: 384, y: 405 },
        tip: { x: 384, y: 278 },
      },
      {
        id: "head",
        name: "Head",
        parentId: "body",
        joint: { x: 384, y: 267 },
        tip: { x: 384, y: 112 },
      },
      {
        id: "arm",
        name: "Arm",
        parentId: "body",
        joint: { x: 477, y: 308 },
        tip: { x: 315, y: 375 },
      },
      {
        id: "tail",
        name: "Tail",
        parentId: "body",
        joint: { x: 472, y: 548 },
        tip: { x: 612, y: 450 },
      },
    ],
  });
  return {
    rig: built.rig,
    subjectName: "Drawn Mascot",
    imageUrls: { "warmup-mascot": "/assets/warmup/mascot-before.webp" },
  };
}

function makeHandWrittenMascotVersions(rig: Rig): Movement[] {
  const base = (
    id: string,
    length: number,
    amp: number,
    easing: Movement["easing"],
  ): Movement => ({
    kind: "movement",
    id,
    name: id,
    target: rig.target,
    length,
    strength: 1,
    hold: 0,
    easing,
    loop: { start: 0, end: length },
    whole: [
      { at: 0, pose: [0, 0, 0, 1, 1] },
      { at: 0.5, pose: [0, -14 * amp, 0, 1, 1] },
      { at: 1, pose: [0, 0, 0, 1, 1] },
    ],
    bones: [
      {
        boneId: "arm",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 0.5, pose: [0, 0, -0.35 * amp, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
      },
      {
        boneId: "tail",
        keys: [
          { at: 0, pose: [0, 0, 0, 1, 1] },
          { at: 0.5, pose: [0, 0, 0.28 * amp, 1, 1] },
          { at: 1, pose: [0, 0, 0, 1, 1] },
        ],
      },
    ],
  });
  return [
    base("hw-mascot-1", 1000, 0.8, "soft"),
    base("hw-mascot-2", 1200, 1.1, "bouncy"),
    base("hw-mascot-3", 900, 1.3, "snappy"),
    base("hw-mascot-4", 1400, 0.6, "even"),
  ];
}

function subjectImageUrls(subjectId: string): Record<string, string> {
  const s = getSubject(subjectId);
  const urls: Record<string, string> = {};
  urls[s.rig.variant.sourceId] =
    `/assets/${s.imageRelPath.replace(/^docs\/plans\/evidence\/animatica-foundation\/motion-trial\//, "")}`;
  for (const p of s.partImageRelPaths ?? []) {
    urls[p.id] =
      `/assets/${p.relPath.replace(/^docs\/plans\/evidence\/animatica-foundation\/motion-trial\//, "")}`;
  }
  return urls;
}

export async function prepareJudgeData(options: {
  mode: "fixed" | "warmup";
  fixedDir?: string;
  warmupDir?: string;
  stateDir: string;
}): Promise<{
  rounds: PublicJudgeRound[];
  keyEntries: JudgeKeyEntry[];
}> {
  mkdirSync(options.stateDir, { recursive: true });
  const itemsPath = join(options.stateDir, "judge-public-items.json");
  const keyPath = join(options.stateDir, "judge-key.json");
  if (existsSync(itemsPath) && existsSync(keyPath)) {
    const cached = z
      .object({
        rounds: z.array(z.custom<PublicJudgeRound>()),
      })
      .parse(JSON.parse(readFileSync(itemsPath, "utf8")));
    const keyEntries = z
      .array(z.custom<JudgeKeyEntry>())
      .parse(JSON.parse(readFileSync(keyPath, "utf8")));
    return { ...cached, keyEntries };
  }

  type RawGroup = {
    subjectName: string;
    request: string;
    rig: Rig;
    imageUrls: Record<string, string>;
    sourceKind: "model" | "hand-written";
    modelId?: string;
    way?: GenerationWay;
    caseId?: string;
    clips: { clip: Movement | null; versionIndex: number; taskId?: string }[];
  };

  const rawRounds: { optional: boolean; groups: RawGroup[] }[] = [];

  if (options.mode === "warmup") {
    const groups: RawGroup[] = [];
    const mascot = await buildMascotRig();
    const warmupRoot =
      options.warmupDir ?? join(HERE, "..", "runs", "warmup-2");
    const modelCandidates = [
      "Qwen3-VL-8B-Instruct",
      "Qwen3.5-2B",
      "Qwen4-35B-A3B",
    ];

    for (const modelId of modelCandidates) {
      const logPath = join(warmupRoot, modelId, "warmup-results.jsonl");
      if (!existsSync(logPath)) continue;
      const lines = readFileSync(logPath, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .map((l) =>
          z
            .object({
              taskId: z.string(),
              prompt: z.string().optional(),
              rawResponse: z.string(),
              valid: z.boolean(),
            })
            .parse(JSON.parse(l)),
        );

      for (const way of ["direct", "moves"] as const) {
        for (const reqId of ["loop", "single-move", "part-only"] as const) {
          const clips: {
            clip: Movement;
            versionIndex: number;
            taskId?: string;
          }[] = [];
          let reqText = "";
          for (let v = 0; v < 4; v++) {
            const match = lines.find(
              (l) =>
                l.taskId.startsWith(`warmup:${modelId}:${way}:t`) &&
                l.taskId.endsWith(`:${reqId}:v${v}`),
            );
            if (match?.prompt && !reqText) {
              reqText = extractRequestFromPrompt(match.prompt) ?? "";
            }
            if (!match || !match.valid) continue;
            const val = validateAndRepairClip(
              match.rawResponse,
              mascot.rig,
              `wu-${way}-${reqId}-${v}`,
              `wu-${way}-${reqId}-${v}`,
              way,
            );
            if (val.valid && val.clip?.kind === "movement") {
              clips.push({
                clip: val.clip,
                versionIndex: v,
                taskId: match.taskId,
              });
            }
          }
          if (clips.length === 4) {
            groups.push({
              subjectName: mascot.subjectName,
              request: reqText || reqId,
              rig: mascot.rig,
              imageUrls: mascot.imageUrls,
              sourceKind: "model",
              modelId,
              way,
              caseId: reqId,
              clips,
            });
          }
        }
      }
      if (groups.length > 0) break;
    }

    // Mix in hand-written mascot clips
    const hwClips = makeHandWrittenMascotVersions(mascot.rig);
    groups.push({
      subjectName: mascot.subjectName,
      request: "looping idle breathing and gentle tail sway",
      rig: mascot.rig,
      imageUrls: mascot.imageUrls,
      sourceKind: "hand-written",
      clips: hwClips.map((clip, i) => ({ clip, versionIndex: i })),
    });
    rawRounds.push({ optional: false, groups });
  } else {
    const fixedRoot = options.fixedDir ?? join(HERE, "..", "runs", "fixed");
    const report = buildFixedReport({
      fixedDir: fixedRoot,
      ...(options.warmupDir ? { warmupDir: options.warmupDir } : {}),
    });

    const makeHwGroups = (suffix: string): RawGroup[] => {
      const hw: RawGroup[] = [];
      for (const trialSubjId of [
        "emerald-crown",
        "clockwork-owl",
        "coral-knight",
        "treasure-chest",
      ] as const) {
        const subj = getSubject(trialSubjId);
        const matchingChgs = CHANGE_REQUESTS.filter(
          (c) => c.subjectId === trialSubjId && c.kind === "movement",
        );
        const baseClip =
          suffix === "b" && matchingChgs.length > 1
            ? matchingChgs[1]?.baseDocument.clips.find(
                (c): c is Movement => c.kind === "movement",
              )
            : matchingChgs[0]?.baseDocument.clips.find(
                (c): c is Movement => c.kind === "movement",
              );
        if (!baseClip) continue;
        const hwVersions: Movement[] = [0.8, 1.0, 1.25, 1.4].map((s, idx) => ({
          ...baseClip,
          id: `hw-${trialSubjId}-${suffix}-${idx}`,
          strength: Number((baseClip.strength * s).toFixed(2)),
        }));
        hw.push({
          subjectName: subj.name,
          request:
            FIXED_CASES.find((c) => c.subjectId === trialSubjId)?.request ??
            "Subtle idle motion",
          rig: subj.rig,
          imageUrls: subjectImageUrls(subj.id),
          sourceKind: "hand-written",
          clips: hwVersions.map((clip, i) => ({ clip, versionIndex: i })),
        });
      }
      return hw;
    };

    const buildPairGroups = (
      pair: { modelId: string; way: GenerationWay },
      allowPartialInvalid: boolean,
    ): RawGroup[] => {
      const roundGroups: RawGroup[] = [];
      const genPath = join(
        fixedRoot,
        pair.modelId,
        "generate",
        "results.jsonl",
      );
      if (!existsSync(genPath)) return [];
      const lines = readFileSync(genPath, "utf8")
        .split(/\r?\n/)
        .filter((l) => l.trim().length > 0)
        .map((l) =>
          z
            .object({
              taskId: z.string(),
              prompt: z.string().optional(),
              caseId: z.string().optional(),
              way: z.enum(["direct", "moves"]).optional(),
              versionIndex: z.number().optional(),
              rawResponse: z.string(),
              repairedResponse: z.string().optional(),
              valid: z.boolean(),
            })
            .parse(JSON.parse(l)),
        );
      for (const fc of FIXED_CASES) {
        const subj = getSubject(fc.subjectId);
        const clips: {
          clip: Movement | null;
          versionIndex: number;
          taskId?: string;
        }[] = [];
        let reqFromPrompt = "";
        for (let v = 0; v < 4; v++) {
          const rec = lines.find(
            (l) =>
              l.caseId === fc.id && l.way === pair.way && l.versionIndex === v,
          );
          if (rec?.prompt && !reqFromPrompt) {
            reqFromPrompt = extractRequestFromPrompt(rec.prompt) ?? "";
          }
          if (!rec || !rec.valid) {
            if (allowPartialInvalid) {
              clips.push({
                clip: null,
                versionIndex: v,
                ...(rec?.taskId ? { taskId: rec.taskId } : {}),
              });
            }
            continue;
          }
          const val = validateAndRepairClip(
            rec.repairedResponse ?? rec.rawResponse,
            subj.rig,
            `${fc.id}-v${v}`,
            `${fc.id}-v${v}`,
            pair.way,
          );
          if (val.valid && val.clip?.kind === "movement") {
            clips.push({ clip: val.clip, versionIndex: v, taskId: rec.taskId });
          } else if (allowPartialInvalid) {
            clips.push({
              clip: null,
              versionIndex: v,
              taskId: rec.taskId,
            });
          }
        }
        if (clips.length === 4) {
          roundGroups.push({
            subjectName: subj.name,
            request: reqFromPrompt || fc.request,
            rig: subj.rig,
            imageUrls: subjectImageUrls(subj.id),
            sourceKind: "model",
            modelId: pair.modelId,
            way: pair.way,
            caseId: fc.id,
            clips,
          });
        }
      }
      return roundGroups;
    };

    for (const pair of report.selectedPairs) {
      const rg = buildPairGroups(pair, true);
      if (rg.length > 0) {
        rawRounds.push({
          optional: false,
          groups: [...rg, ...makeHwGroups("a")],
        });
      }
    }

    // Optional Round 2: if only 35B moves passed, include 35B direct as optional Round 2
    const has35BMoves =
      report.selectedPairs.length === 1 &&
      report.selectedPairs[0]?.modelId === "Qwen4-35B-A3B" &&
      report.selectedPairs[0]?.way === "moves";
    if (has35BMoves) {
      const optRg = buildPairGroups(
        { modelId: "Qwen4-35B-A3B", way: "direct" },
        true,
      );
      if (optRg.length > 0) {
        rawRounds.push({
          optional: true,
          groups: [...optRg, ...makeHwGroups("b")],
        });
      }
    }
  }

  const rounds: PublicJudgeRound[] = [];
  const keyEntries: JudgeKeyEntry[] = [];

  rawRounds.forEach((roundEntry, roundIndex) => {
    const shuffledGroups = shuffle(roundEntry.groups);
    const items: PublicJudgeItem[] = [];
    shuffledGroups.forEach((g, idx) => {
      const itemId = `r${roundIndex + 1}-item-${String(idx + 1).padStart(2, "0")}`;
      const shuffledClips = shuffle(g.clips);
      const versions: { slotId: string; clip: Movement | null }[] = [];
      const slotMap: Record<string, { versionIndex: number; taskId?: string }> =
        {};
      shuffledClips.forEach((entry, sIdx) => {
        const slotId = SLOTS[sIdx]!;
        versions.push({ slotId, clip: entry.clip });
        slotMap[slotId] = {
          versionIndex: entry.versionIndex,
          ...(entry.taskId ? { taskId: entry.taskId } : {}),
        };
      });
      items.push({
        itemId,
        subjectName: g.subjectName,
        request: g.request,
        rig: g.rig,
        imageUrls: g.imageUrls,
        versions,
      });
      keyEntries.push({
        roundIndex,
        itemId,
        sourceKind: g.sourceKind,
        ...(g.modelId ? { modelId: g.modelId } : {}),
        ...(g.way ? { way: g.way } : {}),
        ...(g.caseId ? { caseId: g.caseId } : {}),
        slots: slotMap,
      });
    });
    rounds.push({
      roundIndex,
      ...(roundEntry.optional ? { optional: true } : {}),
      items,
    });
  });

  writeFileSync(itemsPath, JSON.stringify({ rounds }, null, 2), "utf8");
  writeFileSync(keyPath, JSON.stringify(keyEntries, null, 2), "utf8");
  return { rounds, keyEntries };
}

const INDEX_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Motion Check</title>
<style>
  :root {
    --bg: #f6f7f9;
    --card: #ffffff;
    --text: #16181d;
    --muted: #5a6270;
    --border: #d8dde6;
    --accent: #1f6feb;
    --accent-bg: #e8f1ff;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    background: var(--bg);
    color: var(--text);
  }
  .wrap {
    max-width: 1240px;
    margin: 0 auto;
    padding: 12px 16px 28px;
  }
  .tabs {
    display: flex;
    gap: 8px;
    margin-bottom: 12px;
    flex-wrap: wrap;
  }
  .tab-btn {
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 14px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    min-height: 40px;
  }
  .tab-btn.active {
    background: var(--text);
    color: #fff;
    border-color: var(--text);
  }
  .notice {
    background: #fff8e1;
    border: 1px solid #f0d78c;
    color: #5c4500;
    padding: 10px 12px;
    border-radius: 8px;
    margin-bottom: 12px;
    font-size: 14px;
  }
  .topbar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 14px;
    margin-bottom: 12px;
  }
  .progress {
    font-size: 15px;
    font-weight: 700;
  }
  .controls {
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
  }
  .nav-btn {
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    border-radius: 8px;
    padding: 8px 14px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    min-height: 40px;
  }
  .request-box {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 12px 14px;
    margin-bottom: 12px;
  }
  .subject-name {
    font-size: 13px;
    font-weight: 700;
    color: var(--muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
  }
  .request-text {
    font-size: 18px;
    font-weight: 600;
    margin-top: 4px;
  }
  .versions-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 12px;
    margin-bottom: 14px;
  }
  @media (max-width: 767px) {
    .wrap { padding: 8px 10px 20px; }
    .versions-grid {
      grid-template-columns: repeat(2, 1fr);
      gap: 8px;
    }
    .request-text { font-size: 16px; }
  }
  .version-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .stage-host {
    width: 100%;
    aspect-ratio: 1 / 1;
    background: #eef1f6;
    border-radius: 8px;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .keep-btn {
    width: 100%;
    min-height: 44px;
    border: 2px solid var(--border);
    background: var(--card);
    color: var(--text);
    border-radius: 8px;
    font-size: 15px;
    font-weight: 700;
    cursor: pointer;
  }
  .keep-btn.selected {
    border-color: var(--accent);
    background: var(--accent-bg);
    color: #0b49ad;
  }
  .bottom-actions {
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .next-full-btn {
    width: 100%;
    min-height: 48px;
    border: none;
    background: var(--accent);
    color: #fff;
    border-radius: 10px;
    font-size: 16px;
    font-weight: 700;
    cursor: pointer;
  }
  .none-btn {
    width: 100%;
    min-height: 44px;
    padding: 8px 18px;
    border: 2px solid var(--border);
    background: var(--card);
    color: var(--text);
    border-radius: 8px;
    font-size: 15px;
    font-weight: 700;
    cursor: pointer;
  }
  .none-btn.selected {
    border-color: #b42318;
    background: #fef3f2;
    color: #b42318;
  }
  .judge-hint {
    font-size: 14px;
    font-weight: 600;
    color: var(--muted);
    margin: 0 0 10px;
  }
  .start-card, .done-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 20px;
    max-width: 600px;
    margin: 16px auto;
  }
  .start-card h1, .done-card h1 { margin: 0 0 10px; font-size: 22px; }
  .start-card p { margin: 0 0 12px; font-size: 15px; line-height: 1.5; color: var(--text); }
  .done-list { list-style: none; padding: 0; margin: 14px 0 0; display: flex; flex-direction: column; gap: 8px; }
  .done-row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    padding: 10px 12px;
    border: 1px solid var(--border);
    border-radius: 8px;
    cursor: pointer;
    background: #fafbfc;
  }
  .tab2-heading { font-size: 18px; margin: 16px 0 10px; }
  .tab2-grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
    gap: 12px;
  }
  .tab2-card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .tab2-title { font-weight: 700; font-size: 15px; }
  .joint-canvas-wrap {
    position: relative;
    width: 100%;
    aspect-ratio: 1 / 1;
    background: #eef1f6;
    border-radius: 8px;
    overflow: hidden;
    cursor: crosshair;
  }
  .joint-img { width: 100%; height: 100%; display: block; object-fit: contain; }
  .joint-dots { position: absolute; inset: 0; pointer-events: none; }
  .joint-dot {
    position: absolute;
    width: 10px;
    height: 10px;
    margin: -5px 0 0 -5px;
    border-radius: 50%;
    background: #e11d48;
    border: 2px solid #fff;
  }
  .joint-dot.active { background: #1f6feb; width: 14px; height: 14px; margin: -7px 0 0 -7px; }
  .joint-select { padding: 6px; border-radius: 6px; border: 1px solid var(--border); }
  .pair-imgs { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
  .pair-img { width: 100%; aspect-ratio: 1 / 1; object-fit: contain; background: #eef1f6; border-radius: 6px; }
  .pair-textarea { width: 100%; font-family: inherit; font-size: 13px; padding: 6px; border: 1px solid var(--border); border-radius: 6px; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="tabs">
      <button id="tab-judge" class="tab-btn active" type="button">Judge Motions</button>
      <button id="tab-optional" class="tab-btn" type="button" style="display:none">Correct Joints &amp; Changes (Optional)</button>
    </div>

    <div id="panel-start" class="start-card" style="display:none">
      <h1>Motion check</h1>
      <p>Judge the movement, not the drawing. Bends are normal because the figures aren't cut into parts yet.</p>
      <p id="start-estimate"></p>
      <p>Every tap is saved right away, and you can stop at any time.</p>
      <button id="btn-start" class="next-full-btn" type="button">Start</button>
    </div>

    <div id="panel-judge" style="display:none">
      <div class="topbar">
        <div id="progress-line" class="progress">Loading...</div>
        <div class="controls">
          <button id="btn-play-pause" class="nav-btn" type="button">Pause</button>
          <button id="btn-replay" class="nav-btn" type="button">Replay</button>
          <button id="btn-prev" class="nav-btn" type="button">Prev</button>
        </div>
      </div>

      <div class="request-box">
        <div id="case-subject" class="subject-name"></div>
        <div id="case-request" class="request-text"></div>
      </div>

      <p class="judge-hint">Which would you keep after a small adjustment? Tap all that fit.</p>

      <div id="versions-grid" class="versions-grid"></div>

      <div class="bottom-actions">
        <button id="btn-next" class="next-full-btn" type="button" style="display:none">Next</button>
        <button id="btn-none" class="none-btn" type="button">None worth keeping</button>
      </div>
    </div>

    <div id="panel-done" class="done-card" style="display:none">
      <h1>Done, thank you</h1>
      <button id="btn-another-round" class="next-full-btn" type="button" style="display:none">Another round?</button>
      <ul id="done-list" class="done-list"></ul>
    </div>

    <div id="panel-optional" style="display:none">
      <div id="tab2-content"></div>
    </div>
  </div>
  <script type="module" src="/judge-client.js"></script>
</body>
</html>`;

export async function startJudgeServer(options: {
  port: number;
  mode: "fixed" | "warmup";
  fixedDir?: string;
  warmupDir?: string;
  stateDir: string;
}): Promise<{ server: Server; url: string }> {
  const { rounds } = await prepareJudgeData({
    mode: options.mode,
    ...(options.fixedDir ? { fixedDir: options.fixedDir } : {}),
    ...(options.warmupDir ? { warmupDir: options.warmupDir } : {}),
    stateDir: options.stateDir,
  });

  const answersPath = join(options.stateDir, "judge-answers.json");
  const loadAnswers = (): Record<string, SavedAnswer> =>
    existsSync(answersPath)
      ? z
          .record(z.string(), z.custom<SavedAnswer>())
          .parse(JSON.parse(readFileSync(answersPath, "utf8")))
      : {};

  const tab2Path = join(options.stateDir, "judge-tab2.json");
  const loadTab2 = (): Tab2Overrides =>
    existsSync(tab2Path)
      ? z
          .object({
            joints: z.record(
              z.string(),
              z.array(
                z.object({
                  id: z.string(),
                  name: z.string(),
                  x: z.number(),
                  y: z.number(),
                }),
              ),
            ),
            pairs: z.record(z.string(), z.array(z.string())),
          })
          .parse(JSON.parse(readFileSync(tab2Path, "utf8")))
      : { joints: {}, pairs: {} };

  const clientJsPath = join(HERE, "judge-client.js");
  const motionTrialEvidenceDir = join(
    REPO_ROOT,
    "docs",
    "plans",
    "evidence",
    "animatica-foundation",
    "motion-trial",
  );

  const server = createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";

    if (req.method === "GET" && urlPath === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(INDEX_HTML);
      return;
    }

    if (req.method === "GET" && urlPath === "/judge-client.js") {
      if (!existsSync(clientJsPath)) {
        res.writeHead(404);
        res.end("judge-client.js not built");
        return;
      }
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
      });
      res.end(readFileSync(clientJsPath));
      return;
    }

    if (req.method === "GET" && urlPath === "/api/cases") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(
        JSON.stringify({
          rounds,
          answers: loadAnswers(),
        }),
      );
      return;
    }

    if (req.method === "POST" && urlPath === "/api/judge") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try {
          const parsed = z
            .object({
              itemId: z.string(),
              keptSlots: z.array(z.string()),
              none: z.boolean(),
            })
            .parse(JSON.parse(body));
          const answers = loadAnswers();
          const saved: SavedAnswer = {
            itemId: parsed.itemId,
            keptSlots: parsed.none ? [] : parsed.keptSlots,
            none: parsed.none,
            updatedAt: new Date().toISOString(),
          };
          answers[parsed.itemId] = saved;
          writeFileSync(answersPath, JSON.stringify(answers, null, 2), "utf8");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify(saved));
        } catch (err) {
          res.writeHead(400);
          res.end(err instanceof Error ? err.message : "Bad request");
        }
      });
      return;
    }

    if (req.method === "GET" && urlPath === "/api/tab2") {
      const overrides = loadTab2();
      const subjects = SUBJECTS.map((s) => ({
        id: s.id,
        name: s.name,
        imageUrl: `/assets/${s.imageRelPath.replace(/^docs\/plans\/evidence\/animatica-foundation\/motion-trial\//, "")}`,
        markedJoints:
          overrides.joints[s.id] ??
          s.markedJoints.map((j) => ({
            id: j.id,
            name: j.name,
            x: j.joint.x,
            y: j.joint.y,
          })),
      }));
      const pairs = PICTURE_PAIRS.map((pp) => ({
        id: pp.id,
        subjectName: pp.subjectName,
        beforeUrl: `/assets/${pp.beforeRelPath.replace(/^docs\/plans\/evidence\/animatica-foundation\/motion-trial\//, "")}`,
        afterUrl: `/assets/${pp.afterRelPath.replace(/^docs\/plans\/evidence\/animatica-foundation\/motion-trial\//, "")}`,
        listedChanges: overrides.pairs[pp.id] ?? [...pp.listedChanges],
      }));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ subjects, pairs }));
      return;
    }

    if (req.method === "POST" && urlPath === "/api/tab2/joints") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try {
          const parsed = z
            .object({
              subjectId: z.string(),
              markedJoints: z.array(
                z.object({
                  id: z.string(),
                  name: z.string(),
                  x: z.number(),
                  y: z.number(),
                }),
              ),
            })
            .parse(JSON.parse(body));
          const overrides = loadTab2();
          overrides.joints[parsed.subjectId] = parsed.markedJoints;
          writeFileSync(tab2Path, JSON.stringify(overrides, null, 2), "utf8");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.writeHead(400);
          res.end(err instanceof Error ? err.message : "Bad request");
        }
      });
      return;
    }

    if (req.method === "POST" && urlPath === "/api/tab2/pairs") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        try {
          const parsed = z
            .object({
              pairId: z.string(),
              listedChanges: z.array(z.string()),
            })
            .parse(JSON.parse(body));
          const overrides = loadTab2();
          overrides.pairs[parsed.pairId] = parsed.listedChanges;
          writeFileSync(tab2Path, JSON.stringify(overrides, null, 2), "utf8");
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true }));
        } catch (err) {
          res.writeHead(400);
          res.end(err instanceof Error ? err.message : "Bad request");
        }
      });
      return;
    }

    if (req.method === "GET" && urlPath.startsWith("/assets/")) {
      const rel = urlPath.slice("/assets/".length);
      if (rel.includes("..")) {
        res.writeHead(403);
        res.end();
        return;
      }
      const absPath = rel.startsWith("warmup/")
        ? join(WARMUP_ASSETS_DIR, rel.slice("warmup/".length))
        : join(motionTrialEvidenceDir, rel);
      if (!existsSync(absPath)) {
        res.writeHead(404);
        res.end();
        return;
      }
      const ct = absPath.endsWith(".webp")
        ? "image/webp"
        : absPath.endsWith(".png")
          ? "image/png"
          : "application/octet-stream";
      res.writeHead(200, { "Content-Type": ct });
      res.end(readFileSync(absPath));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolveReady) => {
    server.listen(options.port, "127.0.0.1", () => resolveReady());
  });
  void subjectImageAbsPath;
  return { server, url: `http://127.0.0.1:${options.port}` };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "4173" },
      mode: { type: "string", default: "warmup" },
      "fixed-dir": { type: "string" },
      "warmup-dir": { type: "string" },
      "state-dir": {
        type: "string",
        default: "apps/animatica/trials/motion/runs/judge-preview",
      },
    },
  });
  const { url } = await startJudgeServer({
    port: Number(values.port),
    mode: values.mode === "fixed" ? "fixed" : "warmup",
    ...(values["fixed-dir"] ? { fixedDir: resolve(values["fixed-dir"]) } : {}),
    ...(values["warmup-dir"]
      ? { warmupDir: resolve(values["warmup-dir"]) }
      : {}),
    stateDir: resolve(values["state-dir"]),
  });
  console.log(`Judge page listening at ${url}`);
}
