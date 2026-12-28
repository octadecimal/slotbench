import { z } from "zod";
import { Clip } from "./clip.js";
import { Rig } from "./rig.js";

export const MotionDocument = z.strictObject({
  schemaVersion: z.literal(1),
  rigs: z.array(Rig),
  clips: z.array(Clip),
});
export type MotionDocument = z.infer<typeof MotionDocument>;

export function readMotion(input: unknown): MotionDocument {
  const value: unknown = typeof input === "string" ? JSON.parse(input) : input;
  if (typeof value === "object" && value !== null && "schemaVersion" in value) {
    const version = value.schemaVersion;
    if (typeof version === "number" && version !== 1) {
      throw new Error(`Unsupported motion schema version: ${version}`);
    }
  }
  return MotionDocument.parse(value);
}

export async function motionChecksum(motion: MotionDocument): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify(MotionDocument.parse(motion)),
  );
  const checksum = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(checksum), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
