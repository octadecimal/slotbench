# Motion player demo

From the repository root, run `corepack pnpm exec nx run shared-motion:build`,
then `corepack pnpm --filter @slotbench/motion exec vite --port 5387`.
Open `http://localhost:5387/demo/`. Scrub the slider to compare a bending
picture with a rig made of two cut parts. The same slider seeks Big win through
two movements, a coin shower, a sheen and a frame sequence.

Run the Chromium checks with `corepack pnpm exec nx run shared-motion:e2e`.

`playMotion(scene, motion)` takes a validated document and the scene renderer's
bindings. Supply the pictures, the rig slots where the scene draws their rest
artwork, and the foreground slots returned from resolving clip places. Use
`resolvePlace` with the current scene layout for the boxes and element IDs.
The scene owns the bindings, textures, depth and clock. Use a new player after
replacing the scene's rig slots or the motion document.

```ts
// Animatica. Seek the same scheduled clip in either direction.
const preview = playMotion(scene, motion);
preview.play("Big win", 0, { position: { column: 0, row: 0 } });
preview.draw(720);
preview.draw(180);

// Mechanaria. Start two copies on the game clock, then stop one by its ID.
const player = playMotion(scene, motion);
const first = player.play("Big win", gameTime, {
  position: { column: 1, row: 0 },
});
player.play("Big win", gameTime, { position: { column: 2, row: 0 } });
player.draw(gameTime);
if (first !== undefined) player.stop(first);
```

Clip instances remain seekable until stopped. Call `draw` on the existing
render loop and call `destroy` before releasing the scene.

`createRigDrawing` takes a caller-owned Pixi container and textures, a rig,
and the visible layers in scene drawing order. Pass each layer's transform
from output pixels to the parent, along with its tint and opacity. Use
`draw(momentAt(...))` on the caller's clock and call `destroy()` to release
the meshes. The caller can reuse the textures after release.
