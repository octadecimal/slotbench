import { mustPass } from "../contract/index.ts";
import { checkPage, pageFeatures } from "./page.ts";
import { describe, expect, it } from "vitest";

describe("page.json", () => {
  it("accepts empty and valid page settings", () => {
    expect(mustPass("The page", checkPage({}))).toEqual({});
    expect(
      mustPass(
        "The page",
        checkPage({
          schemaVersion: 1,
          maxFrameRate: 60,
          maxSharpness: { phone: 1.5, desktop: 2.5 },
          loading: { poweredBy: true },
          borders: true,
          fullscreen: true,
          credit: true,
          info: {
            title: "Sample Six",
            summary: "A six-symbol sample game.",
            points: [
              "Runs on Mechanaria.",
              "Adapts to portrait and landscape.",
            ],
          },
          recordedRounds: [
            { round: "big-win", label: "Big win" },
            { round: "feature", label: "Special win" },
          ],
          noIndex: false,
        }),
      ),
    ).toEqual({
      schemaVersion: 1,
      maxFrameRate: 60,
      maxSharpness: { phone: 1.5, desktop: 2.5 },
      loading: { poweredBy: true },
      borders: true,
      fullscreen: true,
      credit: true,
      info: {
        title: "Sample Six",
        summary: "A six-symbol sample game.",
        points: ["Runs on Mechanaria.", "Adapts to portrait and landscape."],
      },
      recordedRounds: [
        { round: "big-win", label: "Big win" },
        { round: "feature", label: "Special win" },
      ],
      noIndex: false,
    });
  });

  it("resolves omitted parts as disabled and standalone noIndex as true by default", () => {
    expect(pageFeatures(undefined)).toEqual({
      loading: undefined,
      borders: false,
      fullscreen: false,
      credit: false,
      info: undefined,
      controls: false,
      recordedRounds: undefined,
      noIndex: true,
    });
    expect(pageFeatures({ loading: true })).toMatchObject({
      loading: { poweredBy: true },
      borders: false,
    });
    expect(pageFeatures({ loading: false })).toMatchObject({
      loading: undefined,
    });
    expect(pageFeatures({ loading: { poweredBy: false } })).toMatchObject({
      loading: { poweredBy: false },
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

  it("refuses blank info text, empty points, or unknown info fields by name", () => {
    expect(() =>
      mustPass("The page", checkPage({ info: { title: "   " } })),
    ).toThrow(/info\/title/);
    expect(() =>
      mustPass("The page", checkPage({ info: { title: "Ok", summary: "" } })),
    ).toThrow(/info\/summary/);
    expect(() =>
      mustPass("The page", checkPage({ info: { title: "Ok", points: [] } })),
    ).toThrow(/info\/points/);
    expect(() =>
      mustPass(
        "The page",
        checkPage({ info: { title: "Ok", points: ["  "] } }),
      ),
    ).toThrow(/info\/points\/0/);
    expect(() =>
      mustPass("The page", checkPage({ info: { title: "Ok", html: "<b>" } })),
    ).toThrow(/info/);
  });

  it("refuses invalid, empty, or duplicate recordedRounds entries by name", () => {
    expect(() =>
      mustPass("The page", checkPage({ recordedRounds: [] })),
    ).toThrow(/recordedRounds/);
    expect(() =>
      mustPass(
        "The page",
        checkPage({
          recordedRounds: [{ round: "../escape", label: "Big win" }],
        }),
      ),
    ).toThrow(/recordedRounds\/0\/round/);
    expect(() =>
      mustPass(
        "The page",
        checkPage({
          recordedRounds: [{ round: "big-win", label: "   " }],
        }),
      ),
    ).toThrow(/recordedRounds\/0\/label/);
    expect(() =>
      mustPass(
        "The page",
        checkPage({
          recordedRounds: [
            { round: "big-win", label: "Big win" },
            { round: "big-win", label: "Again" },
          ],
        }),
      ),
    ).toThrow(/recordedRounds\/1\/round.*Duplicate/);
  });

  it("refuses unknown fields", () => {
    expect(() => mustPass("The page", checkPage({ extra: true }))).toThrow();
    expect(() =>
      mustPass("The page", checkPage({ loading: { extra: true } })),
    ).toThrow();
  });
});
