import { expect, it } from "vitest";
import { lengthOf, useName } from "./index.ts";

it("writes a length, with a tenth under a second", () => {
  expect([0, 0.01, 0.3, 0.94, 0.96, 2, 92.4, 599.6].map(lengthOf)).toEqual([
    "0:00",
    "0:00.1",
    "0:00.3",
    "0:00.9",
    "0:01",
    "0:02",
    "1:32",
    "10:00",
  ]);
});

it("names a use", () => {
  const target = { kind: "game" } as const;
  expect(useName({ by: "scene", title: "main", target })).toBe(
    "main · while on stage",
  );
  expect(
    useName({ by: "module", title: "Reels", part: "Stop sound", target }),
  ).toBe("Reels · Stop sound");
});
