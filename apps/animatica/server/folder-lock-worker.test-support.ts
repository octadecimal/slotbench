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
  // Keep the test worker alive until killed by the parent (since the lock itself is unref'd).
  setInterval(() => undefined, 60_000);
} else if (mode === "hold-unref") {
  // Do nothing else — verify the unref'd lock does not keep this process alive.
} else {
  await result.handle.release();
}
