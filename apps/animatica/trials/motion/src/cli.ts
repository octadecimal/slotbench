import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  buildLlamaServerArgs,
  createFakeProvider,
  createLlamaProvider,
  getModelSettingsForModel,
  handoffAndLoadModel,
  runColdBenchmark,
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
    "expected-sha256": { type: "string" },
    "hash-cache": { type: "string" },
    "base-url": { type: "string", default: "http://127.0.0.1:8080" },
    "comfy-url": { type: "string", default: "http://127.0.0.1:8188" },
    "comfy-checkpoint": { type: "string" },
    "cold-handoff": { type: "boolean", default: false },
    "cold-benchmark": { type: "boolean", default: false },
    "warmup-only": { type: "boolean", default: false },
    "start-server": { type: "boolean", default: false },
    "llama-bin": {
      type: "string",
      default: "C:/code/animatica-models/llama-b13368/llama-server.exe",
    },
    temperature: { type: "string" },
    "max-tokens": { type: "string" },
    "ctx-size": { type: "string" },
    "gpu-layers": { type: "string" },
    "cpu-moe": { type: "boolean" },
    "n-cpu-moe": { type: "string" },
    thinking: { type: "boolean" },
    "extra-args": { type: "string" },
    "state-dir": { type: "string", default: "runs/default" },
    "budget-minutes": { type: "string", default: "10" },
    "max-tasks": { type: "string" },
    only: { type: "string" },
    ways: { type: "string" },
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

async function waitForLlamaReady(
  baseUrl: string,
  proc: ChildProcess,
  timeoutMs = 120_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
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
  mkdirSync(values["state-dir"], { recursive: true });
  serverLog = "";
  const proc = spawn(values["llama-bin"], serverArgs, {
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
  writeFileSync(
    join(values["state-dir"], "server-props.json"),
    JSON.stringify(verification, null, 2),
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
  if (values["cold-benchmark"]) {
    const bench = await runColdBenchmark({
      comfyUrl: values["comfy-url"],
      ...(values["comfy-checkpoint"]
        ? { comfyCheckpoint: values["comfy-checkpoint"] }
        : {}),
      llamaBaseUrl: values["base-url"],
      modelId: values.model,
      modelPath: values["model-path"],
      ...(values["hash-cache"] ? { hashCachePath: values["hash-cache"] } : {}),
      ...(values["expected-sha256"]
        ? { expectedSha256: values["expected-sha256"] }
        : {}),
      modelSettings,
      stateDir: values["state-dir"],
      startLlamaServer: startServer,
      stopLlamaServer: stopServer,
      ...(values["warmup-only"] ? { warmupOnly: true } : {}),
    });
    console.log(
      JSON.stringify({
        checkpoint: bench.checkpoint,
        llamaColdMs: bench.llamaColdMs,
        comfyColdMs: bench.comfyColdMs,
        validCount: bench.batchRecords.filter((r) => r.valid).length,
      }),
    );
  } else {
    const provider =
      values.provider === "llama"
        ? await createLlamaProvider({
            modelId: values.model,
            modelPath: values["model-path"],
            ...(values["hash-cache"]
              ? { hashCachePath: values["hash-cache"] }
              : {}),
            ...(values["expected-sha256"]
              ? { expectedSha256: values["expected-sha256"] }
              : {}),
            baseUrl: values["base-url"],
            modelSettings,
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
    });

    console.log(
      JSON.stringify({
        freezeHash: summary.freezeHash,
        completedNow: summary.completedNow,
        totalCompleted: summary.totalCompleted,
        stoppedByBudget: summary.stoppedByBudget,
        validCount: summary.records.filter((r) => r.valid).length,
      }),
    );
  }
} finally {
  await stopServer();
}
