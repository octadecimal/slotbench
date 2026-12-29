import { mustPass } from "../contract/index.ts";
import { checkPage } from "./page.ts";
import { describe, expect, it } from "vitest";

describe("page.json", () => {
  it("accepts empty and valid page settings", () => {
    expect(mustPass("The page", checkPage({}))).toEqual({});
    expect(
      mustPass(
        "The page",
        checkPage({
          maxFrameRate: 60,
          maxSharpness: { phone: 1.5, desktop: 2.5 },
        }),
      ),
    ).toEqual({
      maxFrameRate: 60,
      maxSharpness: { phone: 1.5, desktop: 2.5 },
    });
  });

  it("refuses maxFrameRate under 30, over 240, or not a number by name", () => {
    for (const bad of [29, 241, "60", null]) {
      expect(() =>
        mustPass("The page", checkPage({ maxFrameRate: bad })),
      ).toThrow(/maxFrameRate/);
    }
  });

  it("refuses maxSharpness under 1, over 3, or not a number by name", () => {
    for (const bad of [0.9, 3.1, "2", null]) {
      expect(() =>
        mustPass("The page", checkPage({ maxSharpness: { phone: bad } })),
      ).toThrow(/maxSharpness\/phone/);
      expect(() =>
        mustPass("The page", checkPage({ maxSharpness: { desktop: bad } })),
      ).toThrow(/maxSharpness\/desktop/);
    }
  });

  it("refuses unknown fields", () => {
    expect(() =>
      mustPass("The page", checkPage({ extra: true })),
    ).toThrow();
  });
});
