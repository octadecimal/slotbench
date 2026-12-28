import { expect, it } from "vitest";
import { createMemory } from "./memory.ts";

it("keeps an unanswered spin when another math opens in the same tab", () => {
  const stored = new Map<string, string>();
  const storage = () => ({
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
  });
  const forMath = (id: string) =>
    createMemory(
      storage,
      (error) => {
        throw error;
      },
      id.repeat(64),
    );
  const first = {
    sessionId: "a".repeat(32),
    asked: { requestId: "request-1", bet: "100" },
  };
  forMath("a").write(first);
  forMath("b").write({ sessionId: "b".repeat(32) });
  expect(forMath("a").read()).toEqual(first);
});
