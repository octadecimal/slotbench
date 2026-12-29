import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let sharedRoot: string | undefined;

export function setup() {
  sharedRoot = mkdtempSync(join(tmpdir(), "parts-shared-fixture-"));
  process.env["PARTS_SHARED_FIXTURE_ROOT"] = sharedRoot;
}

export function teardown() {
  if (sharedRoot) {
    rmSync(sharedRoot, { recursive: true, force: true });
    sharedRoot = undefined;
  }
}
