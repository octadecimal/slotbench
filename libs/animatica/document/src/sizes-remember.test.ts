import type { MotionDocument } from "@slotbench/motion";
import { BuiltScene } from "@slotbench/scene";
import type * as Pako from "pako";
import { gzip } from "pako";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it, vi } from "vitest";
import { computeSizeTotals } from "./sizes.js";

vi.mock("pako", async (original) => {
  const pako = await original<typeof Pako>();
  return { ...pako, gzip: vi.fn(pako.gzip) };
});

const scene = BuiltScene.parse(
  JSON.parse(
    readFileSync(
      resolve(
        import.meta.dirname,
        "../../../shared/scene/fixtures/whole-game.json",
      ),
      "utf8",
    ),
  ),
);

const motion = (length: number): MotionDocument => ({
  schemaVersion: 1,
  rigs: [],
  clips: [
    { kind: "sequence", id: "s", name: "s", length, blocks: [], markers: [] },
  ],
});

it("compresses each motion document for the total only once", () => {
  const bytes = (length: number) =>
    computeSizeTotals(scene, motion(length), {}).motionBytes;
  const first = bytes(1000);
  bytes(2000);
  // The same content again, as a save publishes it and Undo returns to it.
  expect(bytes(1000)).toBe(first);
  expect(gzip).toHaveBeenCalledTimes(2);
});
