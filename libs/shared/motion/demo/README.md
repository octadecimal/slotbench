# Motion rig demo

From the repository root, run `corepack pnpm exec nx run shared-motion:build`,
then `corepack pnpm --filter @slotbench/motion exec vite --port 5387`.
Open `http://localhost:5387/demo/`. Scrub the slider to compare a bending
picture with a rig made of two cut parts. Their shadows and glows follow.

Run the Chromium checks with `corepack pnpm exec nx run shared-motion:e2e`.

`createRigDrawing` takes a caller-owned Pixi container and textures, a rig,
and the visible layers in scene drawing order. Pass each layer's transform
from output pixels to the parent, along with its tint and opacity. Use
`draw(momentAt(...))` on the caller's clock and call `destroy()` to release
the meshes. The caller can reuse the textures after release.
