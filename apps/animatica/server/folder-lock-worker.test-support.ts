import process from "node:process";
import { acquireFolderLock } from "./folder-lock.ts";

const [, , folder, mode] = process.argv;
if (!folder || !mode) {
  throw new Error("Expected folder and mode arguments.");
}

const waitMs = mode === "try" ? 0 : 100;
const result = await acquireFolderLock(folder, waitMs);
if (!result.ok) {
  process.send?.({ type: "busy" });
  process.exit(0);
}

process.send?.({ type: "acquired" });
if (mode === "hold") {
  // Stay alive holding the OS lock until killed by the parent test.
  await new Promise<void>(() => undefined);
}
await result.handle.release();
