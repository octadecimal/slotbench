import { expect, it } from "vitest";
import { eventIcon } from "./index.ts";

it("gives an icon for a kind it knows, and a plain one for any other", () => {
  expect(eventIcon("grid-revealed")).toBe("el-reels");
  expect(eventIcon("grid-transformed")).toBe("down");
  expect(eventIcon("meteor-strike")).toBe("dash");
  expect(eventIcon("constructor")).toBe("dash");
});
