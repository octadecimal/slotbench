# Motion player demo

From the repository root, run `corepack pnpm exec nx run shared-motion:build`,
then `corepack pnpm --filter @slotbench/motion exec vite --port 5387`.
Open `http://localhost:5387/demo/`. Scrub the slider to compare a bending
picture with a rig made of two cut parts. The same slider seeks Big win through
two movements, a coin shower, a sheen and a frame sequence. The win interrupts
the kite's idle movement and blends back when the sequence ends.

Run the Chromium checks with `corepack pnpm exec nx run shared-motion:e2e`.

`playMotion(scene, motion)` draws on WebGL. Supply a validated motion document,
the scene layout, pictures, and slots for rigs, unrigged artwork and foreground
draws. Call `update(motion)` after changing the document or scene bindings.
Clip instances keep their IDs and times across changes.

Glow radius uses artwork output pixels. Return artwork in those same local
coordinates. A half-size texture uses resolution `0.5` so its local dimensions
still match the artwork output.

Pack each sheet on a grid with at least two transparent pixels on all four
edges of every picture at full size. Full-size and half-size sheet dimensions
must both divide evenly into whole cells.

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

Use `stop(id, time)` for a timed stop that remains seekable and can blend back
to the previous movement. Use `stop(id)` for a snap. A forward-only game clock
can call `forget(time)` to release expired playings after their blend window.
Call `destroy` before releasing the scene's containers and pictures.

`createRigDrawing` takes a caller-owned Pixi container and textures, a rig,
and the visible layers in scene drawing order. Pass each layer's transform
from output pixels to the parent, along with its tint and opacity. Use
`draw(momentAt(...))` on the caller's clock and call `destroy()` to release
the meshes. The caller can reuse the textures after release.
