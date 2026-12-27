import { parseArgs } from "node:util";
import { createFakeProvider, createLlamaProvider, runTrial } from "./runner.js";

const { values } = parseArgs({
  options: {
    provider: { type: "string", default: "fake" },
    model: { type: "string", default: "fake-model-v1" },
    "model-path": { type: "string", default: "" },
    "base-url": { type: "string", default: "http://127.0.0.1:8080" },
    "state-dir": { type: "string", default: "runs/default" },
    "budget-minutes": { type: "string" },
    "max-tasks": { type: "string" },
  },
});

const provider =
  values.provider === "llama"
    ? createLlamaProvider({
        modelId: values.model,
        modelPath: values["model-path"],
        baseUrl: values["base-url"],
      })
    : createFakeProvider(values.model);

const summary = await runTrial({
  provider,
  stateDir: values["state-dir"],
  ...(values["budget-minutes"] !== undefined
    ? { budgetMinutes: Number(values["budget-minutes"]) }
    : {}),
  ...(values["max-tasks"] !== undefined
    ? { maxTasks: Number(values["max-tasks"]) }
    : {}),
});

console.log(
  JSON.stringify({
    completedNow: summary.completedNow,
    totalCompleted: summary.totalCompleted,
    stoppedByBudget: summary.stoppedByBudget,
    validCount: summary.records.filter((r) => r.valid).length,
  }),
);
