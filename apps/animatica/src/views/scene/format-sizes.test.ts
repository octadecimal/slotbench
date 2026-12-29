import { describe, expect, it } from "vitest";
import { formatKb, formatOverBudget } from "./format-sizes.js";

describe("formatKb", () => {
  it('shows "under 0.1 KB" below 0.05 KB (50 B)', () => {
    expect(formatKb(0)).toBe("under 0.1 KB");
    expect(formatKb(49)).toBe("under 0.1 KB");
    expect(formatKb(50)).toBe("0.1 KB");
    expect(formatKb(1234)).toBe("1.2 KB");
    expect(formatKb(10500)).toBe("11 KB");
  });
});

describe("formatOverBudget", () => {
  it('shows "under 0.01 MB" for 1 byte up to 4999 bytes over budget', () => {
    expect(formatOverBudget(1)).toBe("under 0.01 MB");
    expect(formatOverBudget(4999)).toBe("under 0.01 MB");
    expect(formatOverBudget(5000)).toBe("0.01 MB");
    expect(formatOverBudget(110_000)).toBe("0.11 MB");
  });
});
