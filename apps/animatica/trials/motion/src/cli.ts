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
    "expected-sha256": { type: "string" },
    "hash-cache": { type: "string" },
    "base-url": { type: "string", default: "http://127.0.0.1:8080" },
    "comfy-url": { type: "string", default: "http://127.0.0.1:8188" },
    "cold-handoff": { type: "boolean", default: false },
    "state-dir": { type: "string", default: "runs/default" },
    "budget-minutes": { type: "string" },
    "max-tasks": { type: "string" },
  },
});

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
if (values["cold-handoff"]) {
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
