import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { z } from "zod";
import type { Movement, Rig } from "@slotbench/motion";
import { buildRig, type PixelPicture } from "@slotbench/motion/build";
import type { MoveName } from "./moves.js";
import { extractRequestFromPrompt } from "./prompts.js";
import { validateAndRepairClip } from "./scoring.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const WARMUP_ASSETS_DIR = join(HERE, "..", "warmup-assets");

const WarmupRowSchema = z
  .object({
    taskId: z.string(),
    prompt: z.string(),
    rawResponse: z.string(),
    valid: z.boolean(),
    still: z.boolean().optional(),
  })
  .passthrough();
type WarmupRow = z.infer<typeof WarmupRowSchema>;

type SlotState =
  | { status: "ok"; clip: Movement; still: boolean; moveLabel?: string }
  | { status: "invalid"; moveLabel?: string }
  | { status: "unasked" };

const REQUEST_IDS = ["loop", "single-move", "part-only"] as const;

const MODELS = [
  { id: "Qwen3.5-2B", label: "Small model (2B)" },
  { id: "Qwen3-VL-8B-Instruct", label: "Middle model (8B)" },
  { id: "Qwen4-35B-A3B", label: "Large model (35B)" },
] as const;

const MOVE_PLAIN_NAMES: Record<MoveName, string> = {
  idle_breathe: "Gentle breathing",
  idle_sway: "Idle sway",
  idle_float: "Gentle float",
  hop: "Hop",
  squash_stretch: "Squash and stretch",
  tremble: "Tremble",
  nod: "Head nod",
  wave: "Wave",
  spin_wobble: "Spin wobble",
  bounce_win: "Celebration bounce",
  land_impact: "Heavy landing",
  peek_lean: "Peek lean",
  shimmer_pulse: "Shimmer pulse",
  swing_pendulum: "Pendulum swing",
  flutter: "Flutter",
  bow: "Forward bow",
  cheer_raise: "Victory raise",
  recoil: "Startled recoil",
  wiggle: "Wiggle",
  taunt_tilt: "Curious tilt",
  slump: "Sad slump",
  pop_in: "Pop in",
  gallop_bob: "Gallop bob",
  gust_bend: "Wind bend",
  victory_flare: "Victory flare",
};

function plainMoveLabel(rawResponse: string): string | undefined {
  try {
    const parsed = z
      .object({
        move: z.string().optional(),
        secondaryMove: z.string().optional(),
      })
      .parse(JSON.parse(rawResponse));
    const isMoveName = (s: string): s is MoveName => s in MOVE_PLAIN_NAMES;
    const primary =
      parsed.move && isMoveName(parsed.move)
        ? MOVE_PLAIN_NAMES[parsed.move]
        : undefined;
    const secondary =
      parsed.secondaryMove && isMoveName(parsed.secondaryMove)
        ? MOVE_PLAIN_NAMES[parsed.secondaryMove]
        : undefined;
    if (primary && secondary) return `${primary} + ${secondary}`;
    return primary;
  } catch {
    return undefined;
  }
}

async function buildMascotRig(): Promise<{
  rig: Rig;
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
    imageUrls: { "warmup-mascot": "/assets/warmup/mascot-before.webp" },
  };
}

function readRows(path: string): WarmupRow[] {
  if (!existsSync(path)) return [];
  return readFileSync(path, "utf8")
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0)
    .map((l) => WarmupRowSchema.parse(JSON.parse(l)));
}

const FIRST_LOOK_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>First look</title>
<style>
  :root {
    --bg: #f6f7f9;
    --card: #ffffff;
    --text: #16181d;
    --muted: #5a6270;
    --border: #d8dde6;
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
    padding: 16px 16px 36px;
  }
  h1 { margin: 0 0 6px; font-size: 24px; }
  .intro { margin: 0 0 14px; color: var(--muted); font-size: 15px; line-height: 1.45; }
  .switch-bar { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 18px; }
  .switch-btn {
    border: 1px solid var(--border);
    background: var(--card);
    color: var(--text);
    border-radius: 8px;
    padding: 10px 16px;
    font-size: 14px;
    font-weight: 600;
    cursor: pointer;
    min-height: 44px;
  }
  .switch-btn.active {
    background: var(--text);
    color: #fff;
    border-color: var(--text);
  }
  .req-block {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px;
    margin-bottom: 16px;
  }
  .req-heading { margin: 0 0 12px; font-size: 18px; }
  .model-row { margin-bottom: 14px; }
  .model-row:last-child { margin-bottom: 0; }
  .model-label { font-size: 14px; font-weight: 700; color: var(--muted); margin-bottom: 6px; }
  .versions-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
  }
  @media (max-width: 767px) {
    .wrap { padding: 10px 10px 24px; }
    .versions-grid { grid-template-columns: repeat(2, 1fr); gap: 8px; }
  }
  .version-card {
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 6px;
    background: #fafbfc;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .stage-host {
    width: 100%;
    aspect-ratio: 1 / 1;
    background: #eef1f6;
    border-radius: 6px;
    overflow: hidden;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .empty-msg {
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
    text-align: center;
    padding: 8px;
  }
  .empty-msg.unasked {
    color: #8a94a6;
  }
  .move-label {
    font-size: 13px;
    font-weight: 600;
    color: var(--text);
    text-align: center;
  }
  .still-note {
    font-size: 12px;
    font-weight: 700;
    color: #9a3412;
    background: #ffedd5;
    border-radius: 4px;
    padding: 3px 6px;
    text-align: center;
  }
  .not-good {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px 18px;
    margin-top: 18px;
  }
  .large-note { margin: 0 0 10px; font-size: 14px; font-weight: 600; color: var(--text); }
  .not-good h2 { margin: 0 0 8px; font-size: 17px; }
  .not-good ul { margin: 0; padding-left: 20px; line-height: 1.5; font-size: 14px; }
</style>
</head>
<body>
  <div class="wrap">
    <h1>First look</h1>
    <p class="intro">Three AI models on your own computer turned a sentence into motion. These are practice clips. In the real test you judge without knowing which model made what. The figure isn't cut into parts yet, so arms, legs and tail pull on their neighbours.</p>
    <div class="switch-bar">
      <button id="switch-direct" class="switch-btn active" type="button">Written from scratch</button>
      <button id="switch-moves" class="switch-btn" type="button">Picked from known moves</button>
    </div>
    <div id="blocks-host"></div>
    <section class="not-good">
      <p id="large-model-note" class="large-note"></p>
      <h2>Not good yet</h2>
      <ul id="not-good-list"></ul>
    </section>
  </div>
  <script type="module" src="/first-look-client.js"></script>
</body>
</html>`;

export async function startFirstLookServer(options: {
  port: number;
  warmup3Dir: string;
  warmup2Dir: string;
}): Promise<{ server: Server; url: string }> {
  const { rig, imageUrls } = await buildMascotRig();

  const sourceRows = new Map<string, { temp: string; rows: WarmupRow[] }>();
  sourceRows.set("Qwen3.5-2B:direct", {
    temp: "0.7",
    rows: readRows(
      join(options.warmup2Dir, "Qwen3.5-2B", "warmup-results.jsonl"),
    ),
  });
  sourceRows.set("Qwen3.5-2B:moves", {
    temp: "0.7",
    rows: readRows(
      join(options.warmup2Dir, "Qwen3.5-2B", "warmup-results.jsonl"),
    ),
  });
  sourceRows.set("Qwen3-VL-8B-Instruct:direct", {
    temp: "0.7",
    rows: readRows(
      join(options.warmup3Dir, "Qwen3-VL-8B-Instruct", "warmup-results.jsonl"),
    ),
  });
  sourceRows.set("Qwen3-VL-8B-Instruct:moves", {
    temp: "0.7",
    rows: readRows(
      join(options.warmup3Dir, "Qwen3-VL-8B-Instruct", "warmup-results.jsonl"),
    ),
  });
  sourceRows.set("Qwen4-35B-A3B:direct", {
    temp: "0.7",
    rows: readRows(
      join(options.warmup3Dir, "Qwen4-35B-A3B", "warmup-results.jsonl"),
    ),
  });

  const w3Moves35B = readRows(
    join(options.warmup3Dir, "Qwen4-35B-A3B", "warmup-results.jsonl"),
  ).filter((r) => r.taskId.includes(":moves:t0.7:"));
  const w2Rows35B = readRows(
    join(options.warmup2Dir, "Qwen4-35B-A3B", "warmup-results.jsonl"),
  );
  const w2Moves35B02 = w2Rows35B.filter((r) =>
    r.taskId.includes(":moves:t0.2:"),
  );
  sourceRows.set(
    "Qwen4-35B-A3B:moves",
    w3Moves35B.length === 12
      ? { temp: "0.7", rows: w3Moves35B }
      : w2Moves35B02.length === 12
        ? { temp: "0.2", rows: w2Moves35B02 }
        : { temp: "0.7", rows: w2Rows35B },
  );

  const buildBlocks = (way: "direct" | "moves") =>
    REQUEST_IDS.map((reqId) => {
      let heading = "";
      const rows = MODELS.map((m) => {
        const src = sourceRows.get(`${m.id}:${way}`) ?? {
          temp: "0.7",
          rows: [],
        };
        const versions: SlotState[] = [0, 1, 2, 3].map((v) => {
          const match = src.rows.find(
            (r) =>
              r.taskId === `warmup:${m.id}:${way}:t${src.temp}:${reqId}:v${v}`,
          );
          if (!match) return { status: "unasked" };
          if (!heading) {
            heading = extractRequestFromPrompt(match.prompt) ?? reqId;
          }
          const moveLabel =
            way === "moves" ? plainMoveLabel(match.rawResponse) : undefined;
          if (!match.valid) {
            return {
              status: "invalid",
              ...(moveLabel ? { moveLabel } : {}),
            };
          }
          const safeId = `fl-${m.id.replace(/[^a-zA-Z0-9_-]/g, "-")}-${way}-${reqId}-${v}`;
          const val = validateAndRepairClip(
            match.rawResponse,
            rig,
            safeId,
            safeId,
            way,
          );
          if (!val.valid || val.clip?.kind !== "movement") {
            return {
              status: "invalid",
              ...(moveLabel ? { moveLabel } : {}),
            };
          }
          return {
            status: "ok",
            clip: val.clip,
            still: Boolean(match.still),
            ...(moveLabel ? { moveLabel } : {}),
          };
        });
        return { label: m.label, versions };
      });
      return { id: reqId, heading: heading || reqId, rows };
    });

  const payload = {
    rig,
    imageUrls,
    ways: {
      direct: buildBlocks("direct"),
      moves: buildBlocks("moves"),
    },
    largeModelNote:
      "Large model: All four hops jump and land with a squash. Three crouch first, and one moves forward.",
    notGoodYet: [
      "Small model: 5 of the 12 motions it wrote from scratch are unusable or don't move.",
      "Only one of the large model's four hops goes forward, as the sentence asks.",
      "The known moves have no hop that goes forward, so those hops stay in place.",
      "When the tail wags, the legs swing along. That needs a figure cut into parts.",
    ],
  };

  const clientJsPath = join(HERE, "first-look-client.js");
  const server = createServer((req, res) => {
    const urlPath = (req.url ?? "/").split("?")[0] ?? "/";
    if (req.method === "GET" && urlPath === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(FIRST_LOOK_HTML);
      return;
    }
    if (req.method === "GET" && urlPath === "/first-look-client.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
      });
      res.end(readFileSync(clientJsPath));
      return;
    }
    if (req.method === "GET" && urlPath === "/api/first-look") {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
      return;
    }
    if (
      req.method === "GET" &&
      urlPath === "/assets/warmup/mascot-before.webp"
    ) {
      res.writeHead(200, { "Content-Type": "image/webp" });
      res.end(readFileSync(join(WARMUP_ASSETS_DIR, "mascot-before.webp")));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolveReady) => {
    server.listen(options.port, "127.0.0.1", () => resolveReady());
  });
  return { server, url: `http://127.0.0.1:${options.port}` };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const { values } = parseArgs({
    options: {
      port: { type: "string", default: "4174" },
      "warmup3-dir": {
        type: "string",
        default: "C:/code/animatica-briefs/first-look-data/warmup-3",
      },
      "warmup2-dir": {
        type: "string",
        default: "C:/code/animatica-briefs/first-look-data/warmup-2",
      },
    },
  });
  const { url } = await startFirstLookServer({
    port: Number(values.port),
    warmup3Dir: resolve(values["warmup3-dir"]),
    warmup2Dir: resolve(values["warmup2-dir"]),
  });
  console.log(`First look page listening at ${url}`);
}
