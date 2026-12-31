import {
  computeSizeCosts,
  type SizeCosts,
  type SizeCostsInput,
} from "@slotbench/animatica-document";
import { BuiltScene } from "@slotbench/scene";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { createSizeCosts, type CostsWorker } from "./size-costs.ts";

const scene = BuiltScene.parse(
  JSON.parse(
    readFileSync(
      resolve(import.meta.dirname, "../sample/scene/scene.json"),
      "utf8",
    ),
  ),
);
const input = (): SizeCostsInput => ({
  scene,
  motion: undefined,
  pictureFiles: {},
});
const expected = computeSizeCosts(scene, undefined, {});

function fakeWorker() {
  const sent: SizeCostsInput[] = [];
  const listeners = new Map<string, (event: MessageEvent<SizeCosts>) => void>();
  let terminated = false;
  const worker: CostsWorker = {
    postMessage(message) {
      sent.push(message);
    },
    addEventListener(
      type: string,
      listener: (event: MessageEvent<SizeCosts>) => void,
    ) {
      listeners.set(type, listener);
    },
    terminate() {
      terminated = true;
    },
  };
  return {
    worker,
    sent,
    isTerminated: () => terminated,
    answer(costs: SizeCosts) {
      listeners.get("message")?.(new MessageEvent("message", { data: costs }));
    },
    fail() {
      const event = new MessageEvent<SizeCosts>("error", { cancelable: true });
      listeners.get("error")?.(event);
      return event.defaultPrevented;
    },
  };
}

const answer = (rigsBytes: number): SizeCosts => ({ ...expected, rigsBytes });

describe("size costs from a worker", () => {
  it("runs one request at a time and lets only the newest wait", async () => {
    const fake = fakeWorker();
    const costs = createSizeCosts(() => fake.worker);
    const first = costs.calculate(input());
    const second = costs.calculate(input());
    const newest = input();
    const third = costs.calculate(newest);
    await expect(second).resolves.toBeUndefined();
    expect(fake.sent).toHaveLength(1);
    fake.answer(answer(1));
    await expect(first).resolves.toEqual(answer(1));
    expect(fake.sent[1]).toBe(newest);
    fake.answer(answer(3));
    await expect(third).resolves.toEqual(answer(3));
  });

  it("works the costs out itself after the worker fails", async () => {
    const fake = fakeWorker();
    const costs = createSizeCosts(() => fake.worker);
    const first = costs.calculate(input());
    const second = costs.calculate(input());
    expect(fake.fail()).toBe(true);
    await expect(first).resolves.toBeUndefined();
    await expect(second).resolves.toEqual(expected);
    await expect(costs.calculate(input())).resolves.toEqual(expected);
    expect(fake.isTerminated()).toBe(true);
    expect(fake.sent).toHaveLength(1);
  });

  it("works the costs out itself when no worker can start", async () => {
    const costs = createSizeCosts(() => {
      throw new Error("No workers here");
    });
    await expect(costs.calculate(input())).resolves.toEqual(expected);
  });

  it("answers nothing once closed", async () => {
    const fake = fakeWorker();
    const costs = createSizeCosts(() => fake.worker);
    costs.close();
    expect(fake.isTerminated()).toBe(true);
    await expect(costs.calculate(input())).resolves.toBeUndefined();
  });
});
