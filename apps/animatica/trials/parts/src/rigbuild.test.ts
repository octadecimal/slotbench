import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { buildRigFromDir } from "./rigbuild.js";

const PARTS_2_ROOT = "C:\\code\\animatica-character-parts-2";

async function readRgba(path: string): Promise<Uint8Array> {
  const buf = await sharp(path).ensureAlpha().raw().toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

describe("rigbuild TypeScript port", () => {
  it.each(["frog-soft2", "raccoon-soft2"] as const)(
    "matches %s pixel-for-pixel and rig.json-for-rig.json",
    async (character) => {
      const dir = join(PARTS_2_ROOT, character);
      expect(existsSync(dir)).toBe(true);

      const outputs = await buildRigFromDir(dir, {
        soft: true,
        besideRadius: 0,
      });

      const expectedRig: unknown = JSON.parse(
        readFileSync(join(dir, "rig.json"), "utf8"),
      );
      expect(outputs.rig).toEqual(expectedRig);

      const expectedOriginal = await readRgba(join(dir, "original.png"));
      expect(Buffer.compare(outputs.original, expectedOriginal)).toBe(0);

      for (const [partId, buf] of Object.entries(outputs.parts)) {
        const expectedPart = await readRgba(
          join(dir, "parts", `${partId}.png`),
        );
        expect(Buffer.compare(buf, expectedPart)).toBe(0);
      }

      for (const [swapId, buf] of Object.entries(outputs.headSwaps)) {
        const expectedSwap = await readRgba(
          join(dir, `parts-head-${swapId}.png`),
        );
        expect(Buffer.compare(buf, expectedSwap)).toBe(0);
      }
    },
    30_000,
  );
});
