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

  it("keeps only the newest request once it works the costs out itself", async () => {
    const costs = createSizeCosts(() => {
      throw new Error("No workers here");
    });
    const asked = Array.from({ length: 5 }, () => costs.calculate(input()));
    await expect(Promise.all(asked)).resolves.toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      expected,
    ]);
  });

  it("starts no worker until a cost is asked for", () => {
    const fake = fakeWorker();
    let started = 0;
    const start = () => {
      started += 1;
      return fake.worker;
    };
    createSizeCosts(start).close();
    expect(started).toBe(0);
    const costs = createSizeCosts(start);
    void costs.calculate(input());
    void costs.calculate(input());
    expect(started).toBe(1);
  });

  it("answers nothing once closed", async () => {
    const fake = fakeWorker();
    const costs = createSizeCosts(() => fake.worker);
    void costs.calculate(input());
    costs.close();
    expect(fake.isTerminated()).toBe(true);
    await expect(costs.calculate(input())).resolves.toBeUndefined();
  });
});
