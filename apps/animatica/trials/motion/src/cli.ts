import { spawn, type ChildProcess } from "node:child_process";
import { parseArgs } from "node:util";
import {
  createFakeProvider,
  createLlamaProvider,
  DEFAULT_MODEL_SETTINGS,
  handoffAndLoadModel,
  runTrial,
} from "./runner.js";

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
    "cold-handoff": { type: "boolean", default: false },
    "start-server": { type: "boolean", default: false },
    "llama-bin": {
      type: "string",
      default: "C:/code/animatica-models/llama-b13368/llama-server.exe",
    },
    "extra-args": { type: "string", default: "" },
    "state-dir": { type: "string", default: "runs/default" },
    "budget-minutes": { type: "string" },
    "max-tasks": { type: "string" },
  },
});

async function waitForLlamaReady(baseUrl: string, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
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
const stopServer = () => {
  if (serverProc && !serverProc.killed) {
    serverProc.kill("SIGTERM");
    serverProc = undefined;
  }
};
process.on("SIGINT", () => {
  stopServer();
  process.exit(130);
});
process.on("SIGTERM", () => {
  stopServer();
  process.exit(143);
});

try {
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
          modelSettings: DEFAULT_MODEL_SETTINGS,
        })
      : createFakeProvider(values.model, DEFAULT_MODEL_SETTINGS);

  let coldStartBeginMs: number | undefined;
  if (values["start-server"]) {
    const args = [
      "--host",
      "127.0.0.1",
      "--port",
      new URL(values["base-url"]).port || "8080",
      "--model",
      values["model-path"],
      "--ctx-size",
      String(DEFAULT_MODEL_SETTINGS.ctxSize),
      ...(values["mmproj-path"] ? ["--mmproj", values["mmproj-path"]] : []),
      ...(values["extra-args"]
        ? values["extra-args"].split(",").filter(Boolean)
        : []),
    ];
    serverProc = spawn(values["llama-bin"], args, { stdio: "ignore" });
    await waitForLlamaReady(values["base-url"]);
  } else if (values["cold-handoff"]) {
    const handoff = await handoffAndLoadModel({
      comfyUrl: values["comfy-url"],
      llamaUrl: values["base-url"],
      modelId: values.model,
    });
    coldStartBeginMs = handoff.coldStartBeginMs;
  }

  const summary = await runTrial({
    provider,
    stateDir: values["state-dir"],
    ...(coldStartBeginMs !== undefined ? { coldStartBeginMs } : {}),
    ...(values["budget-minutes"] !== undefined
      ? { budgetMinutes: Number(values["budget-minutes"]) }
      : {}),
    ...(values["max-tasks"] !== undefined
      ? { maxTasks: Number(values["max-tasks"]) }
      : {}),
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
} finally {
  stopServer();
}
