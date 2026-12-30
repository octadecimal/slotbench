import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BORDERS_CSS } from "./page-borders.ts";
import { CHROME_CSS } from "./page-chrome.ts";
import { LOADING_CSS } from "./page-loading.ts";
import { ROUNDS_CSS } from "./page-rounds.ts";
import { findCssBackdropFilters } from "./page-style-audit.ts";

describe("overlay backdrop-filter audit", () => {
  it("flags backdrop-filter and -webkit-backdrop-filter in overlay CSS", () => {
    const offendingCss = `
      .ds-corner-btn::before {
        background: rgba(11, 15, 20, 0.66);
        backdrop-filter: blur(8px);
        -webkit-backdrop-filter: blur(8px);
      }
    `;
    const violations = findCssBackdropFilters(offendingCss);
    expect(violations.length).toBeGreaterThanOrEqual(2);
    expect(violations.some((v) => v.includes("backdrop-filter"))).toBe(true);
  });

  it("allows plain dark grounds and none", () => {
    const cleanCss = `
      .ds-corner-btn::before {
        background: rgba(11, 15, 20, 0.66);
        backdrop-filter: none;
      }
    `;
    expect(findCssBackdropFilters(cleanCss)).toEqual([]);
  });

  it("confirms none of the page overlays or stylesheets blur or filter behind the canvas", () => {
    const pageCss = readFileSync(
      new URL("./page.css", import.meta.url),
      "utf8",
    );
    expect(findCssBackdropFilters(pageCss)).toEqual([]);
    expect(findCssBackdropFilters(LOADING_CSS)).toEqual([]);
    expect(findCssBackdropFilters(CHROME_CSS)).toEqual([]);
    expect(findCssBackdropFilters(BORDERS_CSS)).toEqual([]);
    expect(findCssBackdropFilters(ROUNDS_CSS)).toEqual([]);
  });
});
