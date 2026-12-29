import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { buildRigFromDir, FIXED_RIGBUILD_OPTIONS } from "./rigbuild.js";

const DEFAULT_PARTS_2_ROOT = "C:\\code\\animatica-character-parts-2";

async function readRgba(path: string): Promise<Uint8Array> {
  const buf = await sharp(path).ensureAlpha().raw().toBuffer();
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export async function verifyFrozenCharacters(
  parts2Root = DEFAULT_PARTS_2_ROOT,
): Promise<
  Array<{
    character: string;
    partsChecked: number;
    swapsChecked: number;
    rigEqual: boolean;
    pixelEqual: boolean;
  }>
> {
  const results = [];
  for (const character of ["frog-soft2", "raccoon-soft2"] as const) {
    const dir = join(parts2Root, character);
    if (!existsSync(dir)) {
      throw new Error(`Missing frozen folder: ${dir}`);
    }

    const outputs = await buildRigFromDir(dir, FIXED_RIGBUILD_OPTIONS);
    const expectedRig = JSON.stringify(
      JSON.parse(readFileSync(join(dir, "rig.json"), "utf8")),
    );
    const rigEqual = JSON.stringify(outputs.rig) === expectedRig;

    let pixelEqual = true;
    const expectedOriginal = await readRgba(join(dir, "original.png"));
    if (Buffer.compare(outputs.original, expectedOriginal) !== 0) {
      pixelEqual = false;
    }

    const partEntries = Object.entries(outputs.parts);
    for (const [partId, buf] of partEntries) {
      const expectedPart = await readRgba(join(dir, "parts", `${partId}.png`));
      if (Buffer.compare(buf, expectedPart) !== 0) {
        pixelEqual = false;
      }
    }

    const swapEntries = Object.entries(outputs.headSwaps);
    for (const [swapId, buf] of swapEntries) {
      const expectedSwap = await readRgba(
        join(dir, `parts-head-${swapId}.png`),
      );
      if (Buffer.compare(buf, expectedSwap) !== 0) {
        pixelEqual = false;
      }
    }

    if (!rigEqual || !pixelEqual) {
      throw new Error(
        `Frozen comparison failed for ${character}: rigEqual=${rigEqual}, pixelEqual=${pixelEqual}`,
      );
    }

    results.push({
      character,
      partsChecked: partEntries.length,
      swapsChecked: swapEntries.length,
      rigEqual,
      pixelEqual,
    });
  }
  return results;
}

const isEntry =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isEntry) {
  const root = process.argv[2] ?? DEFAULT_PARTS_2_ROOT;
  const res = await verifyFrozenCharacters(root);
  console.log(JSON.stringify(res, null, 2));
}
