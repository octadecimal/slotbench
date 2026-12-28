import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { registerHooks } from "node:module";
import { test } from "node:test";

test("Node imports the built motion package", async () => {
  const entry = import.meta.resolve("@slotbench/motion");
  assert.match(entry, /\/dist\/index\.js$/);
  const hooks = registerHooks({
    load(url, context, nextLoad) {
      assert.doesNotMatch(url, /\/dist\/build(?:-[^/]+)?\.js$/);
      return nextLoad(url, context);
    },
  });
  let motionPackage;
  try {
    motionPackage = await import(entry);
  } finally {
    hooks.deregister();
  }
  const { motionChecksum, problems, readMotion } = motionPackage;
  const source = '{"schemaVersion":1,"rigs":[],"clips":[]}';
  const motion = readMotion(source);
  assert.deepEqual(problems(motion), []);
  assert.equal(
    await motionChecksum(motion),
    createHash("sha256").update(source).digest("hex"),
  );
});

test("Node exposes rig building through the separate build subpath", async () => {
  const entry = import.meta.resolve("@slotbench/motion/build");
  assert.match(entry, /\/dist\/build\.js$/);
  const { buildRig, placeJoints, refitRig } = await import(entry);
  for (const method of [buildRig, placeJoints, refitRig])
    assert.equal(typeof method, "function");
});
