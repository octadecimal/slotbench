import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { buffer, json } from "node:stream/consumers";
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
  loadImageCount: number;
  files: Map<string, string[]>;
  menus: Record<string, string[]>;
  uploadStatus: number;
  dropUpload: boolean;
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
  historyData: Record<string, unknown> | undefined;
  viewStatus: number;
  dropView: boolean;
  viewChunked: boolean;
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
  const connected = Promise.withResolvers<{
    clientId: string | null;
    send(value: unknown): Promise<void>;
    drop(): void;
    disconnected: Promise<void>;
  }>();

  const fake: FakeConfig = {
    missingNode: "",
    notFoundPath: "",
    redirectPath: "",
    redirectTarget: "",
    objectInfoPayloadBytes: 0,
    loadImageCount: 0,
    files: new Map<string, string[]>([
      ["rmbg", BACKGROUND_REMOVAL_FILES.map((entry) => entry.file)],
      ["checkpoints", ["model.safetensors"]],
    ]),
    menus: {
      ckpt_name: ["model.safetensors"],
      model: [BACKGROUND_REMOVAL_MODEL],
      sampler_name: ["euler"],
      scheduler: ["simple"],
    },
    uploadStatus: 200,
    dropUpload: false,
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
    historyData: undefined,
    viewStatus: 200,
    dropView: false,
    viewChunked: false,
    viewContentLengthOverride: undefined,
    pictures,
    format,
    wsRedirect: false,
  };

  const server = createServer((req, res) => {
    void serve(req, res);
  });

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
      if (fake.objectInfoPayloadBytes > 0) {
        res.end(
          JSON.stringify({
            [name]: {
              input: {
                required: {
                  pad: [[`${"x".repeat(fake.objectInfoPayloadBytes)}`]],
                },
              },
            },
          }),
        );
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

    if (url.pathname === `/history/${PROMPT_ID}`) {
      polled.resolve();
      if (fake.historyOversize) {
        const huge = JSON.stringify({ pad: "a".repeat(600 * 1024) });
        res.end(huge);
        return;
      }
      if (fake.pending || !lastSubmission) {
        res.end("{}");
        return;
      }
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
          PROMPT_ID,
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
      const payload: Record<string, unknown> = { [PROMPT_ID]: record };
      if (fake.historyExtraKey) payload["extra"] = record;
      res.end(JSON.stringify(payload));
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
    requests,
    uploads,
    submitted: submitted.promise,
    polled: polled.promise,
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

async function makeWebp(
  width: number,
  height: number,
  rgb: [number, number, number] = [60, 120, 180],
) {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: rgb[0], g: rgb[1], b: rgb[2], alpha: 1 },
    },
  })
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
  it("enforces one trusted bare origin from configuration and rejects user, password, path, query, fragment, and non-http schemes", () => {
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
    ];
    for (const bad of badOrigins) {
      expect(() => createImageHost(bad)).toThrowError(ImageHostError);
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

    // Upload redirect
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
        kind: "failed",
      });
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

    // WebSocket progress redirect
    {
      const server = await startFakeHost([png], "png", true);
      server.fake.wsRedirect = true;
      server.fake.redirectTarget = trap.origin.replace("http:", "ws:") + "/ws";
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
      const result = await host.run(
        job,
        new AbortController().signal,
        () => {},
      );
      expect(result.pictures).toHaveLength(1);
    }

    expect(trap.hits).toEqual([]);
  });

  it("bounds JSON and picture replies by Content-Length and streaming size before reading past the limit", async () => {
    const png = await makePng(32, 32);

    // Oversized /object_info JSON (non-LoadImage) fails discovery
    {
      const server = await startFakeHost([png]);
      server.fake.objectInfoPayloadBytes = 600 * 1024;
      const host = createImageHost(server.origin);
      expect(await host.probe({ nodes: ["KSampler"] })).toBe("offline");
    }

    // Large LoadImage menu fits under 16 MiB limit
    {
      const server = await startFakeHost([png]);
      server.fake.loadImageCount = 12_000;
      const host = createImageHost(server.origin);
      expect(await host.probe({ nodes: ["LoadImage"] })).toBe("ready");
    }

    // Oversized /history JSON interrupts
    {
      const server = await startFakeHost([png]);
      server.fake.historyOversize = true;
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
      });
    }

    // Oversized picture via Content-Length header (rejected before reading) and via chunked stream
    for (const chunked of [false, true]) {
      const oversize = Buffer.alloc(600 * 1024, 0xaa);
      const server = await startFakeHost([oversize]);
      server.fake.viewChunked = chunked;
      if (!chunked) server.fake.viewContentLengthOverride = 2 * 1024 * 1024;
      const host = createImageHost(server.origin);
      const job = defineImageHostJob({
        prefix: "job_",
        requirements: simpleRequirements,
        output: {
          node: "8",
          pictures: 1,
          format: "png",
          size: { width: 32, height: 32 },
          maxFileBytes: 256 * 1024,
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

    // Cumulative multi-picture byte limit enforced across pictures
    {
      const big = Buffer.alloc(150 * 1024);
      png.copy(big);
      const server = await startFakeHost([png, png, png]);
      server.fake.pictures = [png, png, png];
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

    // Untrusted host replies on /prompt, /upload/image, and /history
    const badHostReplies: Array<Partial<FakeConfig>> = [
      { wrongPromptId: "../other" },
      { wrongPromptId: "http://127.0.0.1:9999/evil" },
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
  });

  it("leaves the shared queue alone when cancelled before or after submission", async () => {
    const png = await makePng(32, 32);
    const server = await startFakeHost([png]);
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

    // Abort while polling after submission
    const controller = new AbortController();
    const pending = host.run(job, controller.signal);
    await server.submitted;
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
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

  it("runs a large sheet over 8 MiB within the 32 MiB library ceiling and supports WebP output", async () => {
    // 1) WebP output job
    const webp = await makeWebp(64, 48, [12, 34, 56]);
    {
      const server = await startFakeHost([webp], "webp");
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

    // 2) Large PNG sheet > 8 MiB (proves per-job limit up to 32 MiB works)
    const width = 2048;
    const height = 1536;
    const noisy = Buffer.alloc(width * height * 4);
    let state = 123456789;
    for (let i = 0; i < noisy.length; i += 4) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      noisy[i] = state & 0xff;
      noisy[i + 1] = (state >>> 8) & 0xff;
      noisy[i + 2] = (state >>> 16) & 0xff;
      noisy[i + 3] = 255;
    }
    const largePng = await sharp(noisy, { raw: { width, height, channels: 4 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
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

  it("refuses jobs exceeding library ceilings at definition time", async () => {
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

  it("reports correlated WebSocket sampler progress and clears on disconnect", async () => {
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
    await socket.send({
      type: "progress",
      data: { value: 9, max: 4, prompt_id: PROMPT_ID, node: "6" },
    });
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

  it("provides the shared background-removal workflow with dependency checks and alpha extraction", async () => {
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

    expect(await host.checkDependencies(backgroundRemovalRequirements)).toEqual(
      {
        status: "ready",
        missingFiles: [],
      },
    );

    server.fake.files.set("rmbg", []);
    const missing = await host.checkDependencies(backgroundRemovalRequirements);
    expect(missing.status).toBe("missing_dependency");
    expect(missing.missingFiles).toEqual(
      BACKGROUND_REMOVAL_FILES.map((f) => f.file),
    );
    server.fake.files.set(
      "rmbg",
      BACKGROUND_REMOVAL_FILES.map((f) => f.file),
    );

    const sourceRgba = new Uint8Array(size.width * size.height * 4);
    for (let i = 0; i < sourceRgba.length; i += 4) {
      sourceRgba.set([10, 90, 180, 255], i);
    }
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
});
