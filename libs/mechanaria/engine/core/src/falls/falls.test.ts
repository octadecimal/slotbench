import { describe, expect, it } from "vitest";
import { fallSources } from "./index.ts";

describe("fallSources", () => {
  it("lets what stays sink to the bottom and brings the new from above", () => {
    // Reel 0 loses its middle cell, reel 1 all three, reel 2 none.
    expect(
      fallSources(3, 3, [
        [0, 1],
        [1, 0],
        [1, 2],
        [1, 1],
      ]),
    ).toEqual([
      [-1, 0, 2],
      [-3, -2, -1],
      [0, 1, 2],
    ]);
  });

  it("counts a cell that two wins name once", () => {
    expect(
      fallSources(1, 3, [
        [0, 2],
        [0, 2],
      ]),
    ).toEqual([[-1, 0, 1]]);
  });
});
