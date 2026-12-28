import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  buildLlamaServerArgs,
  CardStopError,
  createFakeProvider,
  createLlamaProvider,
  DEFAULT_STOP_FILE,
  getModelSettingsForModel,
  getOrComputeModelHash,
  handoffAndLoadModel,
  isStopRequested,
  probeThinkingOff,
  runColdBenchmark,
  runHandoverBenchmark,
  runPreflightCheck,
  runTrial,
  verifyLlamaServerState,
} from "./runner.js";
import type { ModelSettings } from "./types.js";

const { values } = parseArgs({
  options: {
    provider: { type: "string", default: "fake" },
    model: { type: "string", default: "fake-model-v1" },
    "model-path": { type: "string", default: "" },
    "mmproj-path": { type: "string", default: "" },
    "extra-model-paths": { type: "string", default: "" },
    "expected-sha256": { type: "string" },
    "hash-cache": { type: "string" },
    "hash-models": { type: "boolean", default: false },
    "preflight-warmup": { type: "boolean", default: false },
    "base-url": { type: "string", default: "http://127.0.0.1:8080" },
    "comfy-url": { type: "string", default: "http://127.0.0.1:8188" },
    "comfy-checkpoint": { type: "string" },
    "cold-handoff": { type: "boolean", default: false },
    "cold-benchmark": { type: "boolean", default: false },
    "handover-benchmark": { type: "boolean", default: false },
    way: { type: "string" },
    "warmup-only": { type: "boolean", default: false },
    "start-server": { type: "boolean", default: false },
    "llama-bin": {
      type: "string",
      default: "C:/code/animatica-models/llama-b13368/llama-server.exe",
    },
    "nvidia-smi-bin": {
      type: "string",
      default: "nvidia-smi",
    },
    temperature: { type: "string" },
    "max-tokens": { type: "string" },
    "ctx-size": { type: "string" },
    "gpu-layers": { type: "string" },
    parallel: { type: "string" },
    "image-min-tokens": { type: "string" },
    "cpu-moe": { type: "boolean" },
    "n-cpu-moe": { type: "string" },
    thinking: { type: "boolean" },
    "extra-args": { type: "string" },
    "state-dir": { type: "string", default: "runs/default" },
    "budget-minutes": { type: "string", default: "10" },
    "max-tasks": { type: "string" },
    only: { type: "string" },
    ways: { type: "string" },
    "stop-file": { type: "string", default: DEFAULT_STOP_FILE },
    "stop-poll-ms": { type: "string", default: "2000" },
  },
});

const overrides: Partial<ModelSettings> = {};
if (values.temperature !== undefined) {
  overrides.temperature = Number(values.temperature);
}
if (values["max-tokens"] !== undefined) {
  overrides.maxTokens = Number(values["max-tokens"]);
}
if (values["ctx-size"] !== undefined) {
  overrides.ctxSize = Number(values["ctx-size"]);
}
if (values["gpu-layers"] !== undefined) {
  overrides.gpuLayers =
    values["gpu-layers"] === "all" ? "all" : Number(values["gpu-layers"]);
}
if (values.parallel !== undefined) {
  overrides.parallel = Number(values.parallel);
}
if (values["image-min-tokens"] !== undefined) {
  overrides.imageMinTokens = Number(values["image-min-tokens"]);
}
if (values["cpu-moe"] !== undefined) {
  overrides.cpuMoe = values["cpu-moe"];
}
if (values["n-cpu-moe"] !== undefined) {
  overrides.nCpuMoe = Number(values["n-cpu-moe"]);
}
if (values.thinking !== undefined) {
  overrides.thinking = values.thinking;
}
if (values["extra-args"] !== undefined) {
  overrides.extraArgs = values["extra-args"].split(",").filter(Boolean);
}

const baseSettings = getModelSettingsForModel(values.model, overrides);
const serverArgs =
  values.provider === "llama"
    ? buildLlamaServerArgs({
        port: new URL(values["base-url"]).port || "8080",
        modelPath: values["model-path"],
        ...(values["mmproj-path"] ? { mmprojPath: values["mmproj-path"] } : {}),
        modelSettings: baseSettings,
      })
    : undefined;
const modelSettings: ModelSettings = {
  ...baseSettings,
  ...(serverArgs ? { serverArgs } : {}),
};

const stopFile = values["stop-file"];
const stopPollMs = Number(values["stop-poll-ms"]);

async function waitForLlamaReady(
  baseUrl: string,
  proc: ChildProcess,
  timeoutMs = 120_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isStopRequested(stopFile)) {
      throw new CardStopError(stopFile);
    }
    if (proc.exitCode !== null) {
      throw new Error(
        `llama-server exited prematurely with code ${proc.exitCode}`,
      );
    }
    try {
      const res = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(2000),
      });
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`llama-server did not become ready within ${timeoutMs} ms`);
}

let serverProc: ChildProcess | undefined;
let serverLog = "";

async function startServer(): Promise<void> {
  if (!serverArgs) {
    throw new Error("Cannot start llama-server without llama provider args");
  }
  if (isStopRequested(stopFile)) {
    throw new CardStopError(stopFile);
  }
  mkdirSync(values["state-dir"], { recursive: true });
  serverLog = "";
  const llamaBin = values["llama-bin"];
  const isNodeScript = /\.(mjs|js)$/i.test(llamaBin);
  const proc = isNodeScript
    ? spawn(process.execPath, [llamaBin, ...serverArgs], {
        stdio: ["ignore", "pipe", "pipe"],
      })
    : spawn(llamaBin, serverArgs, {
        stdio: ["ignore", "pipe", "pipe"],
      });
  serverProc = proc;
  proc.stdout?.on("data", (chunk: Buffer) => {
    serverLog += chunk.toString("utf8");
  });
  proc.stderr?.on("data", (chunk: Buffer) => {
    serverLog += chunk.toString("utf8");
  });
  await waitForLlamaReady(values["base-url"], proc);
  writeFileSync(
    join(values["state-dir"], "llama-server.log"),
    serverLog,
    "utf8",
  );
  const verification = await verifyLlamaServerState({
    baseUrl: values["base-url"],
    logText: serverLog,
    modelSettings,
  });
  const thinkingCheck = !modelSettings.thinking
    ? await probeThinkingOff({
        baseUrl: values["base-url"],
        modelId: values.model,
        modelSettings,
      })
    : null;
  writeFileSync(
    join(values["state-dir"], "server-props.json"),
    JSON.stringify({ ...verification, thinkingCheck }, null, 2),
    "utf8",
  );
}

async function stopServer(): Promise<void> {
  const proc = serverProc;
  if (!proc) return;
  serverProc = undefined;
  if (proc.exitCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL");
      } catch {
        // Already exited
      }
      resolve();
    }, 5000);
    proc.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      proc.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

process.on("SIGINT", () => {
  void stopServer().finally(() => process.exit(130));
});
process.on("SIGTERM", () => {
  void stopServer().finally(() => process.exit(143));
});

const turnStartMs = Date.now();

try {
  const extraModelPaths = [
    ...(values["mmproj-path"] ? [values["mmproj-path"]] : []),
    ...values["extra-model-paths"].split(",").filter(Boolean),
  ];

  if (values["preflight-warmup"]) {
    const port = Number(new URL(values["base-url"]).port || "8080");
    const runsDir = values["state-dir"];
    const cachePath =
      values["hash-cache"] ?? join(runsDir, "model-hashes.json");
    const q2 = [
      "C:\\code\\animatica-models\\unsloth\\Qwen3.5-2B-GGUF\\Qwen3.5-2B-Q4_K_M.gguf",
      "C:\\code\\animatica-models\\unsloth\\Qwen3.5-2B-GGUF\\mmproj-F16.gguf",
    ];
    const q8 = [
      "C:\\code\\animatica-models\\Qwen\\Qwen3-VL-8B-Instruct-GGUF\\Qwen3VL-8B-Instruct-Q4_K_M.gguf",
      "C:\\code\\animatica-models\\Qwen\\Qwen3-VL-8B-Instruct-GGUF\\mmproj-Qwen3VL-8B-Instruct-F16.gguf",
    ];
    const q35 = [
      "C:\\code\\animatica-models\\unsloth\\Qwen4-35B-A3B-GGUF\\UD-IQ4_XS\\Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf",
      "C:\\code\\animatica-models\\unsloth\\Qwen4-35B-A3B-GGUF\\mmproj-F16.gguf",
      "C:\\code\\animatica-models\\unsloth\\Qwen4-35B-A3B-GGUF\\UD-IQ4_XS\\Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf",
    ];
    const preflight = await runPreflightCheck({
      llamaBin: values["llama-bin"],
      nvidiaSmiBin: values["nvidia-smi-bin"],
      hashCachePath: cachePath,
      pieces: [
        {
          name: "piece-1-Qwen3.5-2B-warmup",
          modelFiles: q2,
          stateDir: join(runsDir, "Qwen3.5-2B"),
          port,
          requireCachedHashes: false,
        },
        {
          name: "piece-2-Qwen3.5-2B-cold",
          modelFiles: q2,
          stateDir: join(runsDir, "Qwen3.5-2B-cold"),
          port,
          requireCachedHashes: true,
        },
        {
          name: "piece-3-Qwen3-VL-8B-Instruct-warmup",
          modelFiles: q8,
          stateDir: join(runsDir, "Qwen3-VL-8B-Instruct"),
          port,
          requireCachedHashes: false,
        },
        {
          name: "piece-4-Qwen3-VL-8B-Instruct-cold",
          modelFiles: q8,
          stateDir: join(runsDir, "Qwen3-VL-8B-Instruct-cold"),
          port,
          requireCachedHashes: true,
        },
        {
          name: "piece-5-Qwen4-35B-A3B-warmup",
          modelFiles: q35,
          stateDir: join(runsDir, "Qwen4-35B-A3B"),
          port,
          requireCachedHashes: false,
        },
        {
          name: "piece-6-Qwen4-35B-A3B-cold",
          modelFiles: q35,
          stateDir: join(runsDir, "Qwen4-35B-A3B-cold"),
          port,
          requireCachedHashes: true,
        },
      ],
    });
    console.log(JSON.stringify(preflight, null, 2));
    if (!preflight.ok) {
      process.exitCode = 1;
    }
  } else if (values["hash-models"]) {
    const cachePath =
      values["hash-cache"] ?? join(values["state-dir"], "model-hashes.json");
    const approvedFiles = [
      {
        path: "C:/code/animatica-models/unsloth/Qwen3.5-2B-GGUF/Qwen3.5-2B-Q4_K_M.gguf",
        expectedSha256:
          "aaf42c8b7c3cab2bf3d69c355048d4a0ee9973d48f16c731c0520ee914699223",
      },
      {
        path: "C:/code/animatica-models/unsloth/Qwen3.5-2B-GGUF/mmproj-F16.gguf",
        expectedSha256:
          "7035e9cb8d7c6a9681d07eef9a364783e86ea4cd73faab2eabb4f43a101830c7",
      },
      {
        path: "C:/code/animatica-models/Qwen/Qwen3-VL-8B-Instruct-GGUF/Qwen3VL-8B-Instruct-Q4_K_M.gguf",
        expectedSha256:
          "67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2",
      },
      {
        path: "C:/code/animatica-models/Qwen/Qwen3-VL-8B-Instruct-GGUF/mmproj-Qwen3VL-8B-Instruct-F16.gguf",
        expectedSha256:
          "ca524100ebf825c9a870db1c580d03879e0da0ab2541697e2458e64891cf9d38",
      },
      {
        path: "C:/code/animatica-models/unsloth/Qwen4-35B-A3B-GGUF/UD-IQ4_XS/Qwen4-35B-A3B-UD-IQ4_XS-00001-of-00002.gguf",
        expectedSha256:
          "9ac1d6d207656af457571f7acd06896f0af1a71c40cd14ea1c99d2c1d2bd1832",
      },
      {
        path: "C:/code/animatica-models/unsloth/Qwen4-35B-A3B-GGUF/UD-IQ4_XS/Qwen4-35B-A3B-UD-IQ4_XS-00002-of-00002.gguf",
        expectedSha256:
          "419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4",
      },
      {
        path: "C:/code/animatica-models/unsloth/Qwen4-35B-A3B-GGUF/mmproj-F16.gguf",
        expectedSha256:
          "3805de49141d2695d7d399ec67766b9f9d9b5f7b00050c1f3e78b3793be77ac6",
      },
    ];
    const results: { path: string; sha256: string; matched: boolean }[] = [];
    for (const f of approvedFiles) {
      const sha256 = await getOrComputeModelHash({
        modelPath: f.path,
        cachePath,
        expectedSha256: f.expectedSha256,
        retryOnMismatch: true,
      });
      results.push({ path: f.path, sha256, matched: true });
    }
    console.log(JSON.stringify({ cachePath, results }, null, 2));
  } else {
    const queryGpuMem = () => {
      try {
        const bin = values["nvidia-smi-bin"];
        const args = [
          "--query-gpu=memory.used",
          "--format=csv,noheader,nounits",
        ];
        const out = /\.(mjs|js)$/i.test(bin)
          ? execFileSync(process.execPath, [bin, ...args], {
              encoding: "utf8",
              timeout: 5000,
            })
          : execFileSync(bin, args, { encoding: "utf8", timeout: 5000 });
        const n = Number(out.trim().split(/\r?\n/)[0]?.trim());
        return Promise.resolve(Number.isFinite(n) ? n : null);
      } catch {
        return Promise.resolve(null);
      }
    };

    if (values["handover-benchmark"]) {
      const res = await runHandoverBenchmark({
        comfyUrl: values["comfy-url"],
        ...(values["comfy-checkpoint"]
          ? { comfyCheckpoint: values["comfy-checkpoint"] }
          : {}),
        stateDir: values["state-dir"],
        stopFile,
        startLlamaServer: startServer,
        stopLlamaServer: stopServer,
        queryGpuMemoryUsedMb: queryGpuMem,
      });
      console.log(JSON.stringify(res));
    } else if (values["cold-benchmark"]) {
      const coldWay = values.way
        ? z.enum(["direct", "moves"]).parse(values.way)
        : undefined;
      const bench = await runColdBenchmark({
        comfyUrl: values["comfy-url"],
        ...(values["comfy-checkpoint"]
          ? { comfyCheckpoint: values["comfy-checkpoint"] }
          : {}),
        llamaBaseUrl: values["base-url"],
        modelId: values.model,
        modelPath: values["model-path"],
        ...(extraModelPaths.length > 0 ? { extraModelPaths } : {}),
        ...(values["hash-cache"]
          ? { hashCachePath: values["hash-cache"] }
          : {}),
        ...(values["expected-sha256"]
          ? { expectedSha256: values["expected-sha256"] }
          : {}),
        requireCachedHash: true,
        modelSettings,
        stateDir: values["state-dir"],
        ...(coldWay ? { way: coldWay } : {}),
        stopFile,
        startLlamaServer: startServer,
        stopLlamaServer: stopServer,
        queryGpuMemoryUsedMb: queryGpuMem,
        ...(values["warmup-only"] ? { warmupOnly: true } : {}),
      });
      console.log(
        JSON.stringify({
          checkpoint: bench.checkpoint,
          way: coldWay ?? "direct",
          vramWaitMs: bench.vramWaitMs,
          llamaColdMs: bench.llamaColdMs,
          comfyColdMs: bench.comfyColdMs,
          validCount: bench.batchRecords.filter((r) => r.valid).length,
        }),
      );
    } else {
      if (values.provider === "llama") {
        const port = Number(new URL(values["base-url"]).port || "8080");
        const preflight = await runPreflightCheck({
          ...(values["start-server"] ? { llamaBin: values["llama-bin"] } : {}),
          ...(values["hash-cache"]
            ? { hashCachePath: values["hash-cache"] }
            : {}),
          pieces: [
            {
              name: values.model,
              modelFiles: [values["model-path"], ...extraModelPaths],
              stateDir: values["state-dir"],
              ...(values["start-server"] ? { port } : {}),
              requireCachedHashes: Boolean(values["hash-cache"]),
            },
          ],
        });
        if (!preflight.ok) {
          throw new Error(
            `Preflight check failed:\n${preflight.errors.join("\n")}`,
          );
        }
      }
      const provider =
        values.provider === "llama"
          ? await createLlamaProvider({
              modelId: values.model,
              modelPath: values["model-path"],
              ...(extraModelPaths.length > 0 ? { extraModelPaths } : {}),
              ...(values["hash-cache"]
                ? { hashCachePath: values["hash-cache"] }
                : {}),
              ...(values["expected-sha256"]
                ? { expectedSha256: values["expected-sha256"] }
                : {}),
              ...(values["cold-handoff"] ? { requireCachedHash: true } : {}),
              baseUrl: values["base-url"],
              modelSettings,
              stopFile,
              stopPollMs,
            })
          : createFakeProvider(values.model, modelSettings);

      let coldStartBeginMs: number | undefined;
      if (values["start-server"]) {
        await startServer();
      } else if (values["cold-handoff"]) {
        const handoff = await handoffAndLoadModel({
          comfyUrl: values["comfy-url"],
          llamaUrl: values["base-url"],
          modelId: values.model,
        });
        coldStartBeginMs = handoff.coldStartBeginMs;
      }

      const OnlySchema = z.array(
        z.enum(["generate", "change", "joints", "pair-diff"]),
      );
      const WaysSchema = z.array(z.enum(["direct", "moves"]));
      const onlyList = values.only
        ? OnlySchema.parse(values.only.split(",").filter(Boolean))
        : undefined;
      const waysList = values.ways
        ? WaysSchema.parse(values.ways.split(",").filter(Boolean))
        : undefined;

      const summary = await runTrial({
        provider,
        stateDir: values["state-dir"],
        budgetStartMs: turnStartMs,
        ...(coldStartBeginMs !== undefined ? { coldStartBeginMs } : {}),
        ...(values["budget-minutes"] !== undefined
          ? { budgetMinutes: Number(values["budget-minutes"]) }
          : {}),
        ...(values["max-tasks"] !== undefined
          ? { maxTasks: Number(values["max-tasks"]) }
          : {}),
        ...(onlyList ? { only: onlyList } : {}),
        ...(waysList ? { ways: waysList } : {}),
        stopFile,
      });

      console.log(
        JSON.stringify({
          freezeHash: summary.freezeHash,
          completedNow: summary.completedNow,
          totalCompleted: summary.totalCompleted,
          stoppedByBudget: summary.stoppedByBudget,
          loopMismatches: summary.loopMismatches,
          validCount: summary.records.filter((r) => r.valid).length,
          stillCount: summary.records.filter((r) => r.still).length,
        }),
      );
    }
  }
} catch (err) {
  if (err instanceof CardStopError) {
    console.error("stopped: the card is asked for");
    process.exitCode = 5;
  } else {
    throw err;
  }
} finally {
  await stopServer();
}
