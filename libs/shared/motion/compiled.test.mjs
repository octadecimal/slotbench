import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

test("Node imports the built motion package", async () => {
  const entry = import.meta.resolve("@slotbench/motion");
  assert.match(entry, /\/dist\/index\.js$/);
  const { motionChecksum, problems, readMotion } = await import(entry);
  const source = '{"schemaVersion":1,"rigs":[],"clips":[]}';
  const motion = readMotion(source);
  assert.deepEqual(problems(motion), []);
  assert.equal(
    await motionChecksum(motion),
    createHash("sha256").update(source).digest("hex"),
  );
});
