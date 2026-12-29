import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { buffer, json } from "node:stream/consumers";
import { setTimeout as delay } from "node:timers/promises";
import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  BACKGROUND_REMOVAL_FILES,
  BACKGROUND_REMOVAL_MODEL,
  backgroundRemovalRequirements,
  createImageHost,
  defineImageHostJob,
  IMAGE_HOST_LIMITS,
  ImageHostError,
  removeBackground,
  type ImageFormat,
  type ImageHostGraph,
  type ImageHostProgress,
} from "./index.js";

const PROMPT_ID = "d83b2e11-396c-45c0-b919-a448e999aab9";
const OTHER_PROMPT_ID = "11111111-1111-4111-8111-111111111111";
const SECRET_PROMPT = "SECRET_PROMPT_SENTINEL_987654";

const SubmissionSchema = z.object({
  client_id: z.string(),
  prompt: z.record(
    z.string(),
    z.object({
      class_type: z.string(),
      inputs: z.record(z.string(), z.unknown()),
    }),
  ),
});

interface FakeConfig {
  missingNode: string;
  notFoundPath: string;
  redirectPath: string;
  redirectTarget: string;
  objectInfoPayloadBytes: number;
  objectInfoChunked: boolean;
  loadImagePayloadBytes: number;
  loadImageChunked: boolean;
  loadImageCount: number;
  files: Map<string, string[]>;
  dropModelFolder: string;
  menus: Record<string, string[]>;
  uploadStatus: number;
  dropUpload: boolean;
  stallUpload: boolean;
  badUploadName: boolean;
  badUploadSubfolder: boolean;
  badUploadType: boolean;
  promptStatus: number;
  dropPrompt: boolean;
  wrongPromptId: string;
  pending: boolean;
  historyStatus: string;
  historyCompleted: boolean;
  historyExtraKey: boolean;
  historyWrongClient: boolean;
  historyMutateGraph: boolean;
  historyExtraOutputNode: boolean;
  historyFilenameOverride: string;
  historySubfolderOverride: string;
  historyTypeOverride: string;
  historyDuplicateFile: boolean;
  historyOversize: boolean;
  historyOversizeChunked: boolean;
  historyData: Record<string, unknown> | undefined;
  viewStatus: number;
  dropView: boolean;
  viewChunked: boolean;
  viewSlowChunks: boolean;
  viewContentLengthOverride: number | undefined;
  pictures: Buffer[];
  format: ImageFormat;
  wsRedirect: boolean;
}

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function startTrapServer() {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(`${req.method ?? "GET"} ${req.url ?? "/"}`);
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("trap");
  });
  server.on("upgrade", (req, socket) => {
    hits.push(`WS ${req.url ?? "/"}`);
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return { origin: `http://127.0.0.1:${addr.port}`, hits };
}

async function streamSlowly(
  res: ServerResponse,
  payload: Buffer,
  chunkSize: number,
  onBytesSent: (bytes: number) => void,
) {
  let offset = 0;
  while (offset < payload.byteLength && !res.destroyed && !res.writableEnded) {
    const end = Math.min(offset + chunkSize, payload.byteLength);
    res.write(payload.subarray(offset, end));
    offset = end;
    onBytesSent(offset);
    await delay(5);
  }
  if (!res.destroyed && !res.writableEnded) res.end();
}

async function startFakeHost(
  pictures: Buffer[],
  format: ImageFormat = "png",
  enableWs = false,
) {
  const requests: Array<{ method: string; url: URL }> = [];
  const uploads: Array<{ name: string; bytes: Buffer }> = [];
  let lastSubmission: z.infer<typeof SubmissionSchema> | undefined;
  const submitted = Promise.withResolvers<z.infer<typeof SubmissionSchema>>();
  const polled = Promise.withResolvers<void>();
  const wsUpgradeAttempted = Promise.withResolvers<void>();
  const connected = Promise.withResolvers<{
    clientId: string | null;
    send(value: unknown): Promise<void>;
    drop(): void;
    disconnected: Promise<void>;
  }>();
  const metrics = {
    wsUpgradeAttempts: 0,
    jsonBytesSent: 0,
    viewBytesSent: 0,
  };

  const fake: FakeConfig = {
    missingNode: "",
    notFoundPath: "",
    redirectPath: "",
    redirectTarget: "",
    objectInfoPayloadBytes: 0,
    objectInfoChunked: false,
    loadImagePayloadBytes: 0,
    loadImageChunked: false,
    loadImageCount: 0,
    files: new Map<string, string[]>([
      ["rmbg", BACKGROUND_REMOVAL_FILES.map((entry) => entry.file)],
      ["checkpoints", ["model.safetensors"]],
    ]),
    dropModelFolder: "",
    menus: {
      ckpt_name: ["model.safetensors"],
      model: [BACKGROUND_REMOVAL_MODEL],
      sampler_name: ["euler"],
      scheduler: ["simple"],
    },
    uploadStatus: 200,
    dropUpload: false,
    stallUpload: false,
    badUploadName: false,
    badUploadSubfolder: false,
    badUploadType: false,
    promptStatus: 200,
    dropPrompt: false,
    wrongPromptId: "",
    pending: false,
    historyStatus: "success",
    historyCompleted: true,
    historyExtraKey: false,
    historyWrongClient: false,
    historyMutateGraph: false,
    historyExtraOutputNode: false,
    historyFilenameOverride: "",
    historySubfolderOverride: "",
    historyTypeOverride: "output",
    historyDuplicateFile: false,
    historyOversize: false,
    historyOversizeChunked: false,
    historyData: undefined,
    viewStatus: 200,
    dropView: false,
    viewChunked: false,
    viewSlowChunks: false,
    viewContentLengthOverride: undefined,
    pictures,
    format,
    wsRedirect: false,
  };

  const server = createServer((req, res) => {
    void serve(req, res);
  });

  function buildHistoryRecord(
    id: string,
  ): Record<string, Record<string, unknown>> {
    assert.ok(lastSubmission);
    const { client_id, prompt } = lastSubmission;
    const saveNode = prompt["8"]!;
    const runPrefix = String(saveNode.inputs.filename_prefix);
    const images = fake.pictures.map((_, i) => ({
      filename:
        fake.historyFilenameOverride ||
        `${runPrefix}_${String(i + 1).padStart(5, "0")}_.${fake.format}`,
      type: fake.historyTypeOverride,
      subfolder: fake.historySubfolderOverride,
    }));
    if (fake.historyDuplicateFile && images.length > 0) {
      images[images.length - 1] = { ...images[0]! };
    }
    const outputNodes = fake.historyData ? ["8", "9"] : ["8"];
    if (fake.historyExtraOutputNode) outputNodes.push("99");
    const outputs: Record<string, unknown> = { "8": { images } };
    if (fake.historyData) outputs["9"] = fake.historyData;
    if (fake.historyExtraOutputNode) outputs["99"] = { images: [] };
    const record = {
      prompt: [
        1,
        id,
        fake.historyMutateGraph ? {} : prompt,
        { client_id: fake.historyWrongClient ? "other" : client_id },
        outputNodes,
      ],
      status: {
        completed: fake.historyCompleted,
        status_str: fake.historyStatus,
      },
      outputs,
    };
    const payload: Record<string, Record<string, unknown>> = { [id]: record };
    if (fake.historyExtraKey) payload["extra"] = record;
    return payload;
  }

  async function serve(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push({ method: req.method ?? "GET", url });

    if (fake.redirectPath && url.pathname.startsWith(fake.redirectPath)) {
      res.writeHead(302, { Location: fake.redirectTarget || "/escaped" });
      res.end();
      return;
    }
    if (fake.notFoundPath && url.pathname === fake.notFoundPath) {
      res.writeHead(404).end();
      return;
    }

    res.setHeader("Content-Type", "application/json");
    if (url.pathname.startsWith("/object_info/")) {
      const name = url.pathname.split("/").at(-1)!;
      if (name === "LoadImage" && fake.loadImagePayloadBytes > 0) {
        const body = Buffer.from(
          JSON.stringify({
            LoadImage: {
              input: {
                required: {
                  image: [["x".repeat(fake.loadImagePayloadBytes)]],
                },
              },
            },
          }),
        );
        if (fake.loadImageChunked) {
          res.writeHead(200, { "Content-Type": "application/json" });
          await streamSlowly(res, body, 512 * 1024, (sent) => {
            metrics.jsonBytesSent = sent;
          });
          return;
        }
        res.setHeader("Content-Length", String(body.byteLength));
        res.end(body);
        return;
      }
      if (fake.objectInfoPayloadBytes > 0) {
        const body = Buffer.from(
          JSON.stringify({
            [name]: {
              input: {
                required: {
                  ...Object.fromEntries(
                    Object.entries(fake.menus).map(([key, list]) => [
                      key,
                      [list],
                    ]),
                  ),
                  pad: [[`${"x".repeat(fake.objectInfoPayloadBytes)}`]],
                },
              },
            },
          }),
        );
        if (fake.objectInfoChunked) {
          res.writeHead(200, { "Content-Type": "application/json" });
          await streamSlowly(res, body, 32 * 1024, (sent) => {
            metrics.jsonBytesSent = sent;
          });
          return;
        }
        res.setHeader("Content-Length", String(body.byteLength));
        res.end(body);
        return;
      }
      if (name === fake.missingNode) {
        res.end("{}");
        return;
      }
      const image =
        name === "LoadImage"
          ? [
              Array<string>(fake.loadImageCount).fill(
                "sample_" + "a".repeat(36) + ".png",
              ),
            ]
          : [];
      const required = {
        image,
        ...Object.fromEntries(
          Object.entries(fake.menus).map(([key, list]) => [key, [list]]),
        ),
      };
      res.end(JSON.stringify({ [name]: { input: { required } } }));
      return;
    }

    if (url.pathname.startsWith("/models/")) {
      const folder = url.pathname.slice("/models/".length);
      if (fake.dropModelFolder === folder) {
        req.socket.destroy();
        return;
      }
      const list = fake.files.get(folder);
      if (!list) {
        res.writeHead(404).end();
        return;
      }
      res.end(JSON.stringify(list));
      return;
    }

    if (url.pathname === "/upload/image" && req.method === "POST") {
      const rawBody = await buffer(req);
      const form = await new Response(rawBody, {
        headers: { "Content-Type": req.headers["content-type"]! },
      }).formData();
      const image = form.get("image");
      assert.ok(image instanceof File);
      uploads.push({
        name: image.name,
        bytes: Buffer.from(await image.arrayBuffer()),
      });
      if (fake.stallUpload) {
        return;
      }
      if (fake.dropUpload) {
        req.socket.destroy();
        return;
      }
      res.statusCode = fake.uploadStatus;
      res.end(
        JSON.stringify({
          name: fake.badUploadName ? "other.png" : image.name,
          subfolder: fake.badUploadSubfolder ? "sub" : "",
          type: fake.badUploadType ? "output" : "input",
        }),
      );
      return;
    }

    if (url.pathname === "/prompt" && req.method === "POST") {
      lastSubmission = SubmissionSchema.parse(await json(req));
      submitted.resolve(lastSubmission);
      if (fake.dropPrompt) {
        req.socket.destroy();
        return;
      }
      if (fake.promptStatus !== 200) {
        res.writeHead(fake.promptStatus).end(JSON.stringify({ error: "bad" }));
        return;
      }
      res.end(
        JSON.stringify({
          prompt_id: fake.wrongPromptId || PROMPT_ID,
          number: 1,
          node_errors: {},
        }),
      );
      return;
    }

    // Also answer non-UUID history paths when wrongPromptId is configured, so removing
    // the UUID check on prompt_id would actually reach this handler and fail the test.
    if (
      (fake.wrongPromptId &&
        (url.pathname === `/history/${fake.wrongPromptId}` ||
          url.pathname === "/other")) ||
      url.pathname === `/history/${PROMPT_ID}`
    ) {
      polled.resolve();
      const id = fake.wrongPromptId || PROMPT_ID;
      if (fake.historyOversize) {
        const record = buildHistoryRecord(id);
        const huge = Buffer.from(
          JSON.stringify({
            ...record,
            [id]: {
              ...record[id],
              pad: "a".repeat(600 * 1024),
            },
          }),
        );
        if (fake.historyOversizeChunked) {
          res.writeHead(200, { "Content-Type": "application/json" });
          await streamSlowly(res, huge, 32 * 1024, (sent) => {
            metrics.jsonBytesSent = sent;
          });
          return;
        }
        res.setHeader("Content-Length", String(huge.byteLength));
        res.end(huge);
        return;
      }
      if (fake.pending || !lastSubmission) {
        res.end("{}");
        return;
      }
      res.end(JSON.stringify(buildHistoryRecord(id)));
      return;
    }

    if (url.pathname === "/view") {
      if (fake.dropView) {
        req.socket.destroy();
        return;
      }
      const match = url.searchParams
        .get("filename")
        ?.match(/_(\d+)_\.(?:png|webp)$/);
      const index = match ? Number(match[1]) - 1 : 0;
      const body = fake.pictures[index] ?? fake.pictures[0] ?? Buffer.alloc(0);
      if (fake.viewStatus !== 200) {
        res.writeHead(fake.viewStatus).end();
        return;
      }
      res.setHeader(
        "Content-Type",
        fake.format === "webp" ? "image/webp" : "image/png",
      );
      if (fake.viewContentLengthOverride !== undefined) {
        res.setHeader("Content-Length", String(fake.viewContentLengthOverride));
        res.writeHead(200);
        res.write(body.subarray(0, 64));
        res.end();
        return;
      }
      if (fake.viewSlowChunks) {
        res.writeHead(200);
        await streamSlowly(res, body, 16 * 1024, (sent) => {
          metrics.viewBytesSent = sent;
        });
        return;
      }
      if (fake.viewChunked) {
        res.writeHead(200);
        const half = Math.floor(body.byteLength / 2);
        res.write(body.subarray(0, half));
        res.end(body.subarray(half));
        return;
      }
      res.setHeader("Content-Length", String(body.byteLength));
      res.end(body);
      return;
    }

    res.writeHead(404).end();
  }

  if (enableWs) {
    server.on("upgrade", (req, socket) => {
      socket.on("error", () => {});
      metrics.wsUpgradeAttempts++;
      wsUpgradeAttempted.resolve();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (fake.wsRedirect) {
        socket.write(
          `HTTP/1.1 302 Found\r\nLocation: ${fake.redirectTarget || "ws://127.0.0.1:1/trap"}\r\n\r\n`,
        );
        socket.destroy();
        return;
      }
      const key = req.headers["sec-websocket-key"];
      if (url.pathname !== "/ws" || typeof key !== "string") {
        socket.destroy();
        return;
      }
      const accept = createHash("sha1")
        .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          "Sec-WebSocket-Accept: " +
          accept +
          "\r\n\r\n",
      );
      const disconnected = Promise.withResolvers<void>();
      socket.once("end", () => {
        disconnected.resolve();
        socket.end();
      });
      socket.once("close", () => disconnected.resolve());
      cleanups.push(() => {
        socket.destroy();
      });
      connected.resolve({
        clientId: url.searchParams.get("clientId"),
        disconnected: disconnected.promise,
        drop: () => socket.destroy(),
        send(value) {
          const bytes = Buffer.from(JSON.stringify(value));
          const header =
            bytes.length < 126
              ? Buffer.from([0x81, bytes.length])
              : Buffer.from([0x81, 126, bytes.length >> 8, bytes.length & 255]);
          return new Promise<void>((resolve, reject) =>
            socket.write(Buffer.concat([header, bytes]), (error) =>
              error ? reject(error) : resolve(),
            ),
          );
        },
      });
    });
  }

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  return {
    origin: `http://127.0.0.1:${addr.port}`,
    fake,
    metrics,
    requests,
    uploads,
    submitted: submitted.promise,
    polled: polled.promise,
    wsUpgradeAttempted: wsUpgradeAttempted.promise,
    connected: connected.promise,
  };
}

async function makePng(
  width: number,
  height: number,
  rgb: [number, number, number] = [40, 80, 120],
) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: rgb[0], g: rgb[1], b: rgb[2], alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

async function makeNoisyPng(width: number, height: number) {
  const noisy = Buffer.alloc(width * height * 4);
  let state = 123456789;
  for (let i = 0; i < noisy.length; i += 4) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    noisy[i] = state & 0xff;
    noisy[i + 1] = (state >>> 8) & 0xff;
    noisy[i + 2] = (state >>> 16) & 0xff;
    noisy[i + 3] = 255;
  }
  return sharp(noisy, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 0 })
    .toBuffer();
}

async function makeWebp(
  width: number,
  height: number,
  options: {
    rgb?: [number, number, number];
    alpha?: number;
    lossless?: boolean;
    channels?: 3 | 4;
  } = {},
) {
  const rgb = options.rgb ?? [60, 120, 180];
  const channels = options.channels ?? 4;
  const image = sharp({
    create: {
      width,
      height,
      channels,
      background:
        channels === 4
          ? { r: rgb[0], g: rgb[1], b: rgb[2], alpha: options.alpha ?? 1 }
          : { r: rgb[0], g: rgb[1], b: rgb[2] },
    },
  });
  return image.webp(options.lossless ? { lossless: true } : {}).toBuffer();
}

async function makeAnimatedWebp(width: number, height: number) {
  const frame1 = await makePng(width, height, [255, 0, 0]);
  const frame2 = await makePng(width, height, [0, 0, 255]);
  return sharp([frame1, frame2], { join: { animated: true } })
    .webp()
    .toBuffer();
}

function simpleGraph(runPrefix: string, extraNode?: string): ImageHostGraph {
  return {
    "1": {
      class_type: "CheckpointLoaderSimple",
      inputs: { ckpt_name: "model.safetensors" },
    },
    "2": {
      class_type: "CLIPTextEncode",
      inputs: { text: SECRET_PROMPT },
    },
    "6": {
      class_type: "KSampler",
      inputs: {
        seed: 42,
        steps: 4,
        sampler_name: "euler",
        scheduler: "simple",
      },
    },
    "8": {
      class_type: "SaveImage",
      inputs: { images: ["6", 0], filename_prefix: runPrefix },
    },
    ...(extraNode
      ? {
          [extraNode]: {
            class_type: "SaveScores",
            inputs: { source: ["6", 0] },
          },
        }
      : {}),
  };
}

const simpleRequirements = {
  nodes: ["CheckpointLoaderSimple", "CLIPTextEncode", "KSampler", "SaveImage"],
  menuChecks: [
    {
      node: "CheckpointLoaderSimple",
      input: "ckpt_name",
      value: "model.safetensors",
      kind: "file" as const,
    },
    {
      node: "KSampler",
      input: "sampler_name",
      value: "euler",
      kind: "option" as const,
    },
    {
      node: "KSampler",
      input: "scheduler",
      value: "simple",
      kind: "option" as const,
    },
  ],
  modelFiles: [{ folder: "checkpoints", file: "model.safetensors" }],
};

describe("image-host security rules", () => {
  it("enforces one trusted bare origin from configuration and rejects user, password, path, query, fragment, backslash, and non-http schemes", () => {
    const badOrigins = [
      "",
      "not-a-url",
      "ftp://127.0.0.1:8188",
      "file:///etc/passwd",
      "ws://127.0.0.1:8188",
      "http://user@127.0.0.1:8188",
      "http://user:pass@127.0.0.1:8188",
      "http://@127.0.0.1:8188",
      "http://127.0.0.1:8188/api",
      "http://127.0.0.1:8188/a/..",
      "http://127.0.0.1:8188/?x=1",
      "http://127.0.0.1:8188/#hash",
      "http://127.0.0.1:8188/ ",
      "http://localhost\\..",
      "http://127.0.0.1:8188\\escape",
    ];
    for (const bad of badOrigins) {
      expect(() => createImageHost(bad), bad).toThrowError(ImageHostError);
      try {
        createImageHost(bad);
      } catch (error) {
        assert.ok(error instanceof ImageHostError);
        expect(error.kind).toBe("failed");
        if (bad.length > 3) {
          expect(error.message).not.toContain(bad);
        }
      }
    }
    expect(() => createImageHost("http://127.0.0.1:8188")).not.toThrow();
    expect(() => createImageHost("https://127.0.0.1:8188/")).not.toThrow();
  });

  it("refuses any address or unknown field supplied inside a job definition", () => {
    const base = {
      prefix: "job_",
      requirements: simpleRequirements,
      output: {
        node: "8",
        pictures: 1,
        format: "png" as const,
        size: { width: 32, height: 32 },
        maxFileBytes: 1024 * 1024,
      },
      graph: (runPrefix: string) => simpleGraph(runPrefix),
    };
    for (const extra of [
      { endpoint: "http://127.0.0.1:9999" },
      { origin: "http://127.0.0.1:9999" },
      { url: "http://127.0.0.1:9999" },
    ]) {
      expect(() => defineImageHostJob({ ...base, ...extra })).toThrowError(
        ImageHostError,
      );
    }
  });

  it("refuses redirects on discovery, upload, submission, history polling, picture download, and progress WebSocket", async () => {
    const trap = await startTrapServer();
    const png = await makePng(32, 32);

    // Discovery redirects (/object_info and /models)
    for (const redirectPath of ["/object_info/", "/models/"]) {
      const server = await startFakeHost([png]);
      server.fake.redirectPath = redirectPath;
      server.fake.redirectTarget = `${trap.origin}/escaped`;
      const host = createImageHost(server.origin);
      expect(await host.probe(simpleRequirements)).toBe("offline");
    }

    // Upload redirect is refused and classified as unavailable before submission
    {
      const server = await startFakeHost([png]);
      server.fake.redirectPath = "/upload/image";
      server.fake.redirectTarget = `${trap.origin}/upload`;
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        uploads: [{ bytes: png }],
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "unavailable",
      });
      expect(server.requests.some((r) => r.url.pathname === "/prompt")).toBe(
        false,
      );
    }

    // Submission (/prompt), polling (/history/), and download (/view) redirects
    for (const [redirectPath, expectedKind] of [
      ["/prompt", "interrupted"],
      ["/history/", "interrupted"],
      ["/view", "failed"],
    ] as const) {
      const server = await startFakeHost([png]);
      server.fake.redirectPath = redirectPath;
      server.fake.redirectTarget = `${trap.origin}/escape`;
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: expectedKind,
      });
    }

    // WebSocket progress redirect: prove upgrade was actually attempted and trap was never contacted
    {
      const server = await startFakeHost([png], "png", true);
      server.fake.wsRedirect = true;
      server.fake.pending = true;
      server.fake.redirectTarget = trap.origin.replace("http:", "ws:") + "/ws";
      const host = createImageHost(server.origin, { timeoutMs: 4000 });
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      const running = host.run(job, new AbortController().signal, () => {});
      await server.wsUpgradeAttempted;
      await delay(50);
      server.fake.pending = false;
      const result = await running;
      expect(server.metrics.wsUpgradeAttempts).toBe(1);
      expect(result.pictures).toHaveLength(1);
    }

    expect(trap.hits).toEqual([]);
  });

  it("bounds JSON and picture replies by Content-Length and stops streaming early past the limit", async () => {
    const png = await makePng(32, 32);

    // Oversized valid /object_info JSON (Content-Length and chunked streaming)
    for (const chunked of [false, true]) {
      const server = await startFakeHost([png]);
      server.fake.objectInfoPayloadBytes = 768 * 1024;
      server.fake.objectInfoChunked = chunked;
      const host = createImageHost(server.origin);
      expect(await host.probe({ nodes: ["KSampler"] })).toBe("offline");
      if (chunked) {
        expect(server.metrics.jsonBytesSent).toBeGreaterThan(
          IMAGE_HOST_LIMITS.maxJsonBytes,
        );
        expect(server.metrics.jsonBytesSent).toBeLessThan(768 * 1024);
      }
    }

    // Large LoadImage menu > 512 KiB fits under 16 MiB limit; > 16 MiB is refused
    {
      const server = await startFakeHost([png]);
      server.fake.loadImageCount = 15_000;
      const host = createImageHost(server.origin);
      expect(await host.probe({ nodes: ["LoadImage"] })).toBe("ready");
    }
    for (const chunked of [false, true]) {
      const server = await startFakeHost([png]);
      server.fake.loadImagePayloadBytes =
        IMAGE_HOST_LIMITS.loadImageInfoBytes + 2 * 1024 * 1024;
      server.fake.loadImageChunked = chunked;
      const host = createImageHost(server.origin);
      expect(await host.probe({ nodes: ["LoadImage"] })).toBe("offline");
      if (chunked) {
        expect(server.metrics.jsonBytesSent).toBeGreaterThan(
          IMAGE_HOST_LIMITS.loadImageInfoBytes,
        );
        expect(server.metrics.jsonBytesSent).toBeLessThan(
          server.fake.loadImagePayloadBytes,
        );
      }
    }

    // Oversized valid /history JSON (Content-Length and chunked streaming) interrupts and stops early
    for (const chunked of [false, true]) {
      const server = await startFakeHost([png]);
      server.fake.historyOversize = true;
      server.fake.historyOversizeChunked = chunked;
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "interrupted",
        message: "Image host response too large",
      });
      if (chunked) {
        expect(server.metrics.jsonBytesSent).toBeGreaterThan(
          IMAGE_HOST_LIMITS.maxJsonBytes,
        );
        expect(server.metrics.jsonBytesSent).toBeLessThan(600 * 1024);
      }
    }

    // Valid PNG larger than maxFileBytes: rejected by Content-Length AND stopped early when chunked
    const validOversizePng = await makeNoisyPng(320, 320);
    expect(validOversizePng.byteLength).toBeGreaterThan(350 * 1024);
    for (const slowChunked of [false, true]) {
      const server = await startFakeHost([validOversizePng]);
      server.fake.viewSlowChunks = slowChunked;
      if (!slowChunked) {
        server.fake.viewContentLengthOverride = validOversizePng.byteLength;
      }
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 320, height: 320 },
          maxFileBytes: 128 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "failed",
        message: "Image host response too large",
      });
      if (slowChunked) {
        expect(server.metrics.viewBytesSent).toBeGreaterThan(128 * 1024);
        expect(server.metrics.viewBytesSent).toBeLessThan(
          validOversizePng.byteLength,
        );
      }
    }

    // Cumulative multi-picture byte limit enforced across pictures
    {
      const server = await startFakeHost([png, png, png]);
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 3,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: png.byteLength + 10,
          maxTotalBytes: png.byteLength * 2,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "failed",
      });
    }
  });

  it("never trusts host file names, node IDs, prompt IDs, or unsafe job prefixes/node names as paths or addresses", async () => {
    const png = await makePng(32, 32);

    // Unsafe job prefixes (regex metacharacters, path separators, reserved names)
    for (const badPrefix of [
      "",
      "-leading",
      ".hidden",
      "../escape",
      "a/b",
      "a\\b",
      "bad.dot",
      "bad*star",
      "bad(group)",
      "bad+plus",
      "bad[class]",
      "bad space",
      "CON",
      "nul",
      "a".repeat(33),
    ]) {
      expect(() =>
        defineImageHostJob({
          prefix: badPrefix,
          requirements: simpleRequirements,
          output: {
            node: "8",
            pictures: 1,
            format: "png",
            size: { width: 32, height: 32 },
            maxFileBytes: 1024 * 1024,
          },
          graph: (runPrefix) => simpleGraph(runPrefix),
        }),
      ).toThrowError(ImageHostError);
    }

    // Unsafe requirement node or folder names rejected before any network call
    {
      const server = await startFakeHost([png]);
      const host = createImageHost(server.origin);
      await expect(host.probe({ nodes: ["../secret"] })).rejects.toThrowError(
        ImageHostError,
      );
      await expect(
        host.probe({
          nodes: ["KSampler"],
          modelFiles: [{ folder: "../etc", file: "passwd" }],
        }),
      ).rejects.toThrowError(ImageHostError);
      await expect(
        host.probe({
          nodes: ["KSampler"],
          modelFiles: [
            { folder: "checkpoints", file: "../escape.safetensors" },
          ],
        }),
      ).rejects.toThrowError(ImageHostError);
      expect(server.requests).toEqual([]);
    }

    // Non-UUID prompt_id is rejected before any /history or traversed path request is ever sent
    for (const badPromptId of [
      "../other",
      "not-a-uuid",
      "http://127.0.0.1:9999/evil",
    ]) {
      const server = await startFakeHost([png]);
      server.fake.wrongPromptId = badPromptId;
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
        badPromptId,
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "interrupted",
      });
      expect(
        server.requests.map((r) => r.url.pathname),
        badPromptId,
      ).toEqual(["/prompt"]);
    }

    // Untrusted host replies on /history never trigger /view
    const badHostReplies: Array<Partial<FakeConfig>> = [
      { historyExtraKey: true },
      { historyWrongClient: true },
      { historyMutateGraph: true },
      { historyExtraOutputNode: true },
      { historyFilenameOverride: "../secret_00001_.png" },
      { historyFilenameOverride: "http://evil.invalid/x.png" },
      { historyFilenameOverride: "other_00001_.png" },
      { historySubfolderOverride: ".." },
      { historyTypeOverride: "input" },
    ];
    for (const patch of badHostReplies) {
      const server = await startFakeHost([png]);
      Object.assign(server.fake, patch);
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toBeInstanceOf(ImageHostError);
      expect(server.requests.some((r) => r.url.pathname === "/view")).toBe(
        false,
      );
    }

    // Bad upload acknowledgement fails before /prompt
    for (const patch of [
      { badUploadName: true },
      { badUploadSubfolder: true },
      { badUploadType: true },
    ]) {
      const server = await startFakeHost([png]);
      Object.assign(server.fake, patch);
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        uploads: [{ bytes: png }],
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "failed",
      });
      expect(server.requests.some((r) => r.url.pathname === "/prompt")).toBe(
        false,
      );
    }
  });

  it("rejects duplicate filenames, too few pictures, and too many pictures before downloading", async () => {
    const png = await makePng(32, 32);
    const cases = [
      { name: "too few", pictures: [png], duplicate: false },
      { name: "too many", pictures: [png, png, png, png], duplicate: false },
      { name: "duplicate filename", pictures: [png, png], duplicate: true },
    ] as const;

    for (const scenario of cases) {
      const server = await startFakeHost([...scenario.pictures]);
      server.fake.historyDuplicateFile = scenario.duplicate;
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: { min: 2, max: 3 },
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
        scenario.name,
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "failed",
        message: "Unexpected workflow output",
      });
      expect(
        server.requests.some((r) => r.url.pathname === "/view"),
        scenario.name,
      ).toBe(false);
    }
  });

  it("submits once and marks lost replies, timeouts, and transient download errors as interrupted without retrying", async () => {
    const png = await makePng(32, 32);
    const interruptedCases: Array<{
      name: string;
      patch: Partial<FakeConfig>;
      timeoutMs?: number;
    }> = [
      { name: "dropped prompt reply", patch: { dropPrompt: true } },
      { name: "prompt 503", patch: { promptStatus: 503 } },
      { name: "pending timeout", patch: { pending: true }, timeoutMs: 250 },
      { name: "unconfirmed completion", patch: { historyCompleted: false } },
      { name: "dropped view reply", patch: { dropView: true } },
      { name: "view 408", patch: { viewStatus: 408 } },
      { name: "view 429", patch: { viewStatus: 429 } },
      { name: "view 503", patch: { viewStatus: 503 } },
    ];
    for (const scenario of interruptedCases) {
      const server = await startFakeHost([png]);
      Object.assign(server.fake, scenario.patch);
      const host = createImageHost(
        server.origin,
        scenario.timeoutMs ? { timeoutMs: scenario.timeoutMs } : {},
      );
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
        scenario.name,
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "interrupted",
      });
      expect(
        server.requests.filter((r) => r.url.pathname === "/prompt"),
        scenario.name,
      ).toHaveLength(1);
    }

    // Upload timeout: interrupted when job sets its own timeoutMs; unavailable when it does not
    {
      const server = await startFakeHost([png]);
      server.fake.stallUpload = true;
      const host = createImageHost(server.origin, { timeoutMs: 200 });
      const withOwnTimeout = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        timeoutMs: 300_000,
        uploads: [{ bytes: png }],
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(withOwnTimeout, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "interrupted",
        message: "Workflow request timed out",
      });
      expect(server.uploads).toHaveLength(1);
      expect(
        server.requests.filter((r) => r.url.pathname === "/prompt"),
      ).toHaveLength(0);
    }
    {
      const server = await startFakeHost([png]);
      server.fake.stallUpload = true;
      const host = createImageHost(server.origin, { timeoutMs: 200 });
      const withoutOwnTimeout = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        uploads: [{ bytes: png }],
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(withoutOwnTimeout, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "unavailable",
      });
      expect(server.uploads).toHaveLength(1);
      expect(
        server.requests.filter((r) => r.url.pathname === "/prompt"),
      ).toHaveLength(0);
    }
  });

  it("leaves the shared queue alone and closes the progress socket when cancelled", async () => {
    const png = await makePng(32, 32);
    const server = await startFakeHost([png], "png", true);
    server.fake.pending = true;
    const host = createImageHost(server.origin, { timeoutMs: 5000 });
    const job = defineImageHostJob({
      prefix: "job_",
      requirements: simpleRequirements,
      output: {
        node: "8",
        pictures: 1,
        format: "png",
        size: { width: 32, height: 32 },
        maxFileBytes: 1024 * 1024,
      },
      graph: (runPrefix) => simpleGraph(runPrefix),
    });

    // Abort before starting
    await expect(host.run(job, AbortSignal.abort())).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(server.requests).toEqual([]);

    // Abort while polling after submission with an open progress socket
    const controller = new AbortController();
    const pending = host.run(job, controller.signal, () => {});
    const [socket] = await Promise.all([server.connected, server.submitted]);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await Promise.race([
      socket.disconnected,
      delay(2000).then(() => {
        throw new Error("Progress socket did not close on cancel");
      }),
    ]);
    expect(
      server.requests.some(
        (r) =>
          r.url.pathname.includes("interrupt") ||
          r.url.pathname.includes("queue") ||
          r.method === "DELETE",
      ),
    ).toBe(false);
  });

  it("never leaks the host address or submitted graph in any error message", async () => {
    const png = await makePng(32, 32);
    const failurePatches: Array<{
      patch: Partial<FakeConfig>;
      timeoutMs?: number;
    }> = [
      { patch: { uploadStatus: 413 } },
      { patch: { uploadStatus: 503 } },
      { patch: { dropUpload: true } },
      { patch: { promptStatus: 400 } },
      { patch: { promptStatus: 503 } },
      { patch: { dropPrompt: true } },
      { patch: { pending: true }, timeoutMs: 200 },
      { patch: { historyStatus: "error" } },
      { patch: { viewStatus: 404 } },
      { patch: { viewStatus: 504 } },
      { patch: { dropView: true } },
      { patch: { pictures: [png.subarray(0, 60)] } },
      { patch: { pictures: [await makePng(16, 16)] } },
    ];
    for (const { patch, timeoutMs } of failurePatches) {
      const server = await startFakeHost([png]);
      Object.assign(server.fake, patch);
      const port = new URL(server.origin).port;
      const host = createImageHost(
        server.origin,
        timeoutMs ? { timeoutMs } : {},
      );
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 1024 * 1024,
        },
        uploads: [{ bytes: png }],
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      let caught: unknown;
      try {
        await host.run(job, new AbortController().signal);
      } catch (error) {
        caught = error;
      }
      assert.ok(caught instanceof ImageHostError);
      const message = caught.message;
      expect(message).not.toContain("127.0.0.1");
      expect(message).not.toContain(port);
      expect(message).not.toContain("http://");
      expect(message).not.toContain(SECRET_PROMPT);
      expect(message).not.toContain("CheckpointLoaderSimple");
    }
  });
});

describe("image-host job limits, formats, multi-picture, multi-upload, progress, and background removal", () => {
  it("runs a 16-picture PNG job within its declared limits", async () => {
    const frames = await Promise.all(
      Array.from({ length: 16 }, (_, i) => makePng(32, 32, [i * 10, 80, 160])),
    );
    const server = await startFakeHost(frames, "png");
    const host = createImageHost(server.origin);
    const job = defineImageHostJob({
      prefix: "burst_",
      requirements: simpleRequirements,
      output: {
        node: "8",
        pictures: 16,
        format: "png",
        size: { width: 32, height: 32 },
        maxFileBytes: 512 * 1024,
      },
      graph: (runPrefix) => simpleGraph(runPrefix),
    });
    const result = await host.run(job, new AbortController().signal);
    expect(result.pictures).toHaveLength(16);
    expect(result.pictures[0]!.rgba[0]).toBe(0);
    expect(result.pictures[15]!.rgba[0]).toBe(150);
  });

  it("validates WebP signature, static container formats (VP8, VP8L, VP8X), header dimensions, and refuses animated WebP", async () => {
    // Static VP8 (lossy opaque), VP8L (lossless), and VP8X (extended with alpha)
    const lossy = await makeWebp(64, 48, { channels: 3 });
    const lossless = await makeWebp(64, 48, { lossless: true });
    const extended = await makeWebp(64, 48, { alpha: 0.5 });
    expect(lossy.subarray(12, 16).toString()).toBe("VP8 ");
    expect(lossless.subarray(12, 16).toString()).toBe("VP8L");
    expect(extended.subarray(12, 16).toString()).toBe("VP8X");

    for (const sample of [lossy, lossless, extended]) {
      const server = await startFakeHost([sample], "webp");
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "sheet_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "webp",
          size: { width: 64, height: 48 },
          maxFileBytes: 32 * 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      const result = await host.run(job, new AbortController().signal);
      expect(result.pictures).toHaveLength(1);
      expect(result.pictures[0]!.format).toBe("webp");
      expect(result.pictures[0]!.size).toEqual({ width: 64, height: 48 });
      expect(result.pictures[0]!.rgba.byteLength).toBe(64 * 48 * 4);
    }

    // Valid lossless WebP with byte 0 altered must be rejected by the WebP signature check
    // (keeping the VP8L chunk and valid dimensions intact so only !isWebpMagic catches it).
    {
      const corruptedMagic = Buffer.from(lossless);
      corruptedMagic[0] = 0x58; // 'X' instead of 'R'
      const server = await startFakeHost([corruptedMagic], "webp");
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "sheet_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "webp",
          size: { width: 64, height: 48 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "failed",
        message: "Unexpected workflow format or dimensions",
      });
    }

    // PNG bytes returned for a WebP job must also be rejected before decode
    {
      const pngBytes = await makePng(64, 48);
      const server = await startFakeHost([pngBytes], "webp");
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "sheet_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "webp",
          size: { width: 64, height: 48 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "failed",
        message: "Unexpected workflow format or dimensions",
      });
    }

    // Larger WebP rejected by the header size check before sharp's pixel limit
    {
      const largerWebp = await makeWebp(96, 48, { lossless: true });
      const server = await startFakeHost([largerWebp], "webp");
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "sheet_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "webp",
          size: { width: 64, height: 48 },
          maxFileBytes: 1024 * 1024,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      });
      await expect(
        host.run(job, new AbortController().signal),
      ).rejects.toMatchObject({
        name: "ImageHostError",
        kind: "failed",
        message: "Unexpected workflow format or dimensions",
      });
    }

    // Animated WebP must be refused both by the VP8X animation flag and by the ANIM/ANMF chunk scan
    {
      const animated = await makeAnimatedWebp(32, 32);
      expect(animated.subarray(12, 16).toString()).toBe("VP8X");
      expect((animated[20]! & 0x02) !== 0).toBe(true);
      const animatedWithoutFlag = Buffer.from(animated);
      animatedWithoutFlag[20] = animatedWithoutFlag[20]! & ~0x02;
      expect((animatedWithoutFlag[20] & 0x02) === 0).toBe(true);
      expect(animatedWithoutFlag.includes(Buffer.from("ANIM"))).toBe(true);

      for (const sample of [animated, animatedWithoutFlag]) {
        const server = await startFakeHost([sample], "webp");
        const host = createImageHost(server.origin);
        const job = defineImageHostJob({
          prefix: "sheet_",
          requirements: simpleRequirements,
          output: {
            node: "8",
            pictures: 1,
            format: "webp",
            size: { width: 32, height: 32 },
            maxFileBytes: 1024 * 1024,
          },
          graph: (runPrefix) => simpleGraph(runPrefix),
        });
        await expect(
          host.run(job, new AbortController().signal),
        ).rejects.toMatchObject({
          name: "ImageHostError",
          kind: "failed",
          message: "Unexpected workflow format or dimensions",
        });
      }
    }
  });

  it("runs a large sheet over 8 MiB within the 32 MiB library ceiling", async () => {
    const width = 2048;
    const height = 1536;
    const largePng = await makeNoisyPng(width, height);
    expect(largePng.byteLength).toBeGreaterThan(8 * 1024 * 1024);
    expect(largePng.byteLength).toBeLessThan(IMAGE_HOST_LIMITS.maxFileBytes);
    const server = await startFakeHost([largePng], "png");
    const host = createImageHost(server.origin);
    const job = defineImageHostJob({
      prefix: "sheet_",
      requirements: simpleRequirements,
      output: {
        node: "8",
        pictures: 1,
        format: "png",
        size: { width, height },
        maxFileBytes: IMAGE_HOST_LIMITS.maxFileBytes,
      },
      graph: (runPrefix) => simpleGraph(runPrefix),
    });
    const result = await host.run(job, new AbortController().signal);
    expect(result.pictures).toHaveLength(1);
    expect(result.pictures[0]!.bytes.byteLength).toBe(largePng.byteLength);
  });

  it("supports multiple uploads, variable picture counts, and an optional dataNode for scores", async () => {
    const png = await makePng(32, 32);
    const mask = await makePng(32, 32, [255, 255, 255]);
    const server = await startFakeHost([png, mask], "png");
    server.fake.historyData = { scores: [0.94, 0.87] };
    const host = createImageHost(server.origin);
    const job = defineImageHostJob({
      prefix: "parts_",
      requirements: simpleRequirements,
      output: {
        node: "8",
        dataNode: "9",
        pictures: { min: 1, max: 4 },
        format: "png",
        size: { width: 32, height: 32 },
        maxFileBytes: 1024 * 1024,
      },
      uploads: [{ bytes: png }, { suffix: "_mask", bytes: mask }],
      graph: (runPrefix) => simpleGraph(runPrefix, "9"),
    });
    const result = await host.run(job, new AbortController().signal);
    expect(server.uploads).toHaveLength(2);
    expect(server.uploads[0]!.name).toBe(`parts_${result.clientId}.png`);
    expect(server.uploads[1]!.name).toBe(`parts_${result.clientId}_mask.png`);
    expect(result.pictures).toHaveLength(2);
    expect(result.data).toEqual({ scores: [0.94, 0.87] });
  });

  it("refuses jobs exceeding library ceilings (including total upload budget and graph JSON size) at definition time", async () => {
    const png = await makePng(16, 16);
    const baseOutput = {
      node: "8",
      pictures: 1 as number | { min: number; max: number },
      format: "png" as const,
      size: { width: 32, height: 32 },
      maxFileBytes: 1024 * 1024,
    };

    // > 64 pictures
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: { ...baseOutput, pictures: IMAGE_HOST_LIMITS.maxPictures + 1 },
        graph: (runPrefix) => simpleGraph(runPrefix),
      }),
    ).toThrowError(ImageHostError);

    // > 32 MiB file
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          ...baseOutput,
          maxFileBytes: IMAGE_HOST_LIMITS.maxFileBytes + 1,
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      }),
    ).toThrowError(ImageHostError);

    // Total decoded pixel budget exceeded (64 * 1024 * 1024 = 67M > 33.5M)
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          ...baseOutput,
          pictures: 64,
          size: { width: 1024, height: 1024 },
        },
        graph: (runPrefix) => simpleGraph(runPrefix),
      }),
    ).toThrowError(ImageHostError);

    // Side > 4096
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: { ...baseOutput, size: { width: 4097, height: 16 } },
        graph: (runPrefix) => simpleGraph(runPrefix),
      }),
    ).toThrowError(ImageHostError);

    // Total upload budget exceeded (3 x 24 MiB = 72 MiB > 64 MiB, while each is <= 32 MiB)
    const upload24MiB = Buffer.alloc(24 * 1024 * 1024);
    png.copy(upload24MiB);
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: baseOutput,
        uploads: [
          { bytes: upload24MiB },
          { suffix: "_a", bytes: upload24MiB },
          { suffix: "_b", bytes: upload24MiB },
        ],
        graph: (runPrefix) => simpleGraph(runPrefix),
      }),
    ).toThrowError("Job upload byte budget exceeded");

    // Graph JSON too large to fit inside /history maxJsonBytes with envelope room:
    // 440 KiB of plain ASCII is accepted; 200 KiB of Cyrillic UTF-8 (~600 KiB ASCII-escaped as \uXXXX) is refused.
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: baseOutput,
        graph: (runPrefix) => ({
          ...simpleGraph(runPrefix),
          "2": {
            class_type: "CLIPTextEncode",
            inputs: { text: "a".repeat(440 * 1024) },
          },
        }),
      }),
    ).not.toThrow();

    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: baseOutput,
        graph: (runPrefix) => ({
          ...simpleGraph(runPrefix),
          "2": {
            class_type: "CLIPTextEncode",
            inputs: { text: "ж".repeat(100 * 1024) }, // 200 KiB UTF-8, 600 KiB ASCII-escaped
          },
        }),
      }),
    ).toThrowError("Workflow graph exceeds size limit");

    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: baseOutput,
        graph: (runPrefix) => ({
          ...simpleGraph(runPrefix),
          "2": {
            class_type: "CLIPTextEncode",
            inputs: { text: "a".repeat(IMAGE_HOST_LIMITS.maxGraphJsonBytes) },
          },
        }),
      }),
    ).toThrowError("Workflow graph exceeds size limit");

    // Invalid upload bytes (not PNG)
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: baseOutput,
        uploads: [{ bytes: Buffer.from("not a png") }],
        graph: (runPrefix) => simpleGraph(runPrefix),
      }),
    ).toThrowError(ImageHostError);

    // Duplicate upload suffixes
    expect(() =>
      defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: baseOutput,
        uploads: [{ bytes: png }, { bytes: png }],
        graph: (runPrefix) => simpleGraph(runPrefix),
      }),
    ).toThrowError(ImageHostError);
  });

  it("reports correlated WebSocket sampler progress, ignores other jobs and nodes, and clears on disconnect", async () => {
    const png = await makePng(32, 32);
    const server = await startFakeHost([png], "png", true);
    server.fake.pending = true;
    const host = createImageHost(server.origin, { timeoutMs: 4000 });
    const job = defineImageHostJob({
      prefix: "prog_",
      requirements: simpleRequirements,
      output: {
        node: "8",
        pictures: 1,
        format: "png",
        size: { width: 32, height: 32 },
        maxFileBytes: 1024 * 1024,
      },
      graph: (runPrefix) => simpleGraph(runPrefix),
    });
    const seen: Array<ImageHostProgress | null> = [];
    const gotStep = Promise.withResolvers<void>();
    const cleared = Promise.withResolvers<void>();
    const running = host.run(job, AbortSignal.timeout(4000), (progress) => {
      seen.push(progress);
      if (progress?.step === 2) gotStep.resolve();
      if (progress === null) cleared.resolve();
    });
    const [socket] = await Promise.all([server.connected, server.polled]);
    // Progress from another job (different prompt_id) must be ignored
    await socket.send({
      type: "progress",
      data: { value: 1, max: 4, prompt_id: OTHER_PROMPT_ID, node: "6" },
    });
    // Progress from a different node on the same job must be ignored
    await socket.send({
      type: "progress",
      data: { value: 1, max: 4, prompt_id: PROMPT_ID, node: "7" },
    });
    // Out-of-bounds progress (value > max) must be ignored
    await socket.send({
      type: "progress",
      data: { value: 9, max: 4, prompt_id: PROMPT_ID, node: "6" },
    });
    // Valid progress for this job & sampler node
    await socket.send({
      type: "progress",
      data: { value: 2, max: 4, prompt_id: PROMPT_ID, node: "6" },
    });
    await gotStep.promise;
    socket.drop();
    await cleared.promise;
    server.fake.pending = false;
    const result = await running;
    expect(result.pictures).toHaveLength(1);
    expect(seen).toEqual([{ step: 2, total: 4 }, null]);
  });

  it("queries a node-scoped model folder only when its node exists on the host", async () => {
    const png = await makePng(16, 16);

    // Missing node + broken /models/rmbg -> missing_dependency (not offline), no /models/rmbg request
    {
      const server = await startFakeHost([png]);
      server.fake.missingNode = "BiRefNetRMBG";
      server.fake.dropModelFolder = "rmbg";
      const host = createImageHost(server.origin);
      expect(
        await host.checkDependencies(backgroundRemovalRequirements),
      ).toEqual({
        status: "missing_dependency",
        missingFiles: [],
      });
      expect(
        server.requests.some((r) => r.url.pathname === "/models/rmbg"),
      ).toBe(false);
    }

    // Missing node + empty /models/rmbg -> missing_dependency with empty missingFiles, no /models/rmbg request
    {
      const server = await startFakeHost([png]);
      server.fake.missingNode = "BiRefNetRMBG";
      server.fake.files.set("rmbg", []);
      const host = createImageHost(server.origin);
      expect(
        await host.checkDependencies(backgroundRemovalRequirements),
      ).toEqual({
        status: "missing_dependency",
        missingFiles: [],
      });
      expect(
        server.requests.some((r) => r.url.pathname === "/models/rmbg"),
      ).toBe(false);
    }
  });

  it("provides the shared background-removal workflow with pre-dispatch dependency checks and alpha extraction", async () => {
    const size = { width: 16, height: 16 };
    const maskGray = new Uint8Array(size.width * size.height);
    for (let y = 4; y < 12; y++) {
      maskGray.fill(200, y * size.width + 4, y * size.width + 12);
    }
    const maskPng = await sharp(maskGray, {
      raw: { ...size, channels: 1 },
    })
      .png()
      .toBuffer();

    const server = await startFakeHost([maskPng], "png");
    const host = createImageHost(server.origin);
    const sourceRgba = new Uint8Array(size.width * size.height * 4);
    for (let i = 0; i < sourceRgba.length; i += 4) {
      sourceRgba.set([10, 90, 180, 255], i);
    }

    expect(await host.checkDependencies(backgroundRemovalRequirements)).toEqual(
      {
        status: "ready",
        missingFiles: [],
      },
    );

    // Missing model files block removeBackground before uploading or submitting
    server.fake.files.set("rmbg", []);
    const missing = await host.checkDependencies(backgroundRemovalRequirements);
    expect(missing.status).toBe("missing_dependency");
    expect(missing.missingFiles).toEqual(
      BACKGROUND_REMOVAL_FILES.map((f) => f.file),
    );
    await expect(
      removeBackground(
        host,
        { rgba: sourceRgba, size, prefix: "cut_" },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      name: "ImageHostError",
      kind: "missing_dependency",
    });
    expect(
      server.requests.some(
        (r) =>
          r.url.pathname === "/upload/image" || r.url.pathname === "/prompt",
      ),
    ).toBe(false);

    server.fake.files.set(
      "rmbg",
      BACKGROUND_REMOVAL_FILES.map((f) => f.file),
    );

    const result = await removeBackground(
      host,
      { rgba: sourceRgba, size, prefix: "cut_" },
      new AbortController().signal,
    );
    expect(result.alpha[0]).toBe(0);
    expect(result.alpha[6 * size.width + 6]).toBe(200);
    expect(result.rgba[3]).toBe(0);
    expect(result.rgba[(6 * size.width + 6) * 4 + 3]).toBe(200);
    expect(result.rgba[0]).toBe(10);
    expect(result.rgba[1]).toBe(90);
    expect(result.rgba[2]).toBe(180);
  });

  it("supports modern COMBO menu format alongside legacy list format and still reports absent entries", async () => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/object_info/UpscaleModelLoader") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            UpscaleModelLoader: {
              input: {
                required: {
                  model_name: [
                    "COMBO",
                    { multiselect: false, options: ["4x-UltraSharp.pth"] },
                  ],
                },
              },
            },
          }),
        );
        return;
      }
      if (url.pathname === "/models/upscale_models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(["4x-UltraSharp.pth"]));
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const origin = `http://127.0.0.1:${addr.port}`;
    try {
      const host = createImageHost(origin);
      const ready = await host.checkDependencies({
        nodes: ["UpscaleModelLoader"],
        menuChecks: [
          {
            node: "UpscaleModelLoader",
            input: "model_name",
            value: "4x-UltraSharp.pth",
            kind: "file",
          },
        ],
        modelFiles: [
          {
            folder: "upscale_models",
            file: "4x-UltraSharp.pth",
            node: "UpscaleModelLoader",
          },
        ],
      });
      expect(ready.status).toBe("ready");
      expect(ready.missingFiles).toEqual([]);

      const missing = await host.checkDependencies({
        nodes: ["UpscaleModelLoader"],
        menuChecks: [
          {
            node: "UpscaleModelLoader",
            input: "model_name",
            value: "missing-model.pth",
            kind: "file",
          },
        ],
        modelFiles: [
          {
            folder: "upscale_models",
            file: "missing-model.pth",
            node: "UpscaleModelLoader",
          },
        ],
      });
      expect(missing.status).toBe("missing_dependency");
      expect(missing.missingFiles).toEqual(["missing-model.pth"]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
