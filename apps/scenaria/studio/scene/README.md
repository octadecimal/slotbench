# Saved scene editor

After `npm run build`, use `node --import tsx tests/scene-preview.ts 4316`
in `apps/scenaria`. Open [Lantern garden](http://127.0.0.1:4316/scene.html).
The standalone preview seeds temporary SQLite and artwork, signs in a synthetic
owner internally and passes scene requests to the Nest revision endpoints.
Two tabs share the scene. Reloading reopens it with fresh undo and redo.
The ordinary static preview has no fixture API.

The server prints its PID and a private stop file path. Use Ctrl+C or create
that empty file to close just this instance and remove its temporary data.
The preview has no operator data or external generation. **Update right glow**
simulates a director edit. **Switch demo account** changes the injected
identity and hides the workspace until the original account returns.

## Spin

**Spin** scrolls the reels in place until **Stop**. It is only a view: it saves
nothing, adds no undo step and ends when a comparison or review opens. With
reduced motion, the reels hold half a cell down instead of moving.

To see it on whole slot screens, build and run
`node --import tsx tests/reels-preview.ts 4317`, then sign in as `artist` with
the password `test`. It has a curved frame, an ornate frame, two scenes in
three layers and a project with no reel mask. Add folders of pictures as further
arguments, as the script's first lines describe. The console prints its stop file.

## Three layers

A scene split from its concept has a Foreground, a Reels group and a Background.
The group holds the Frame, the runtime reels and the Panel behind them, so moving
Reels moves its Frame, symbols, mask and Panel together. A concept that couldn't
be separated has no Frame or no Panel, and that artwork stays in the Background.

- The tree alone sets the drawing order. Artists can hide, move, resize, lock,
  reorder and undo each layer like any other.
- `BuiltScene` accepts one Foreground, as a root, and one Panel, in the group that
  holds the runtime reels. Each is a full picture with a mask and no glow or shadow.
- Refining, retrying, masks and shapes are not offered for a Foreground or a Panel.
  One layer painted again alone would no longer match the others.
- `layerScene()` in `libs/scenaria/testing` is a small one with a picture worked out pixel by
  pixel. No build makes such a scene yet.

## Integration

- Create one `SceneController` per open document from `await session.api.open()`.
  Bind `revisions(request)` to the authenticated owner and project scene URL.
  The adapter supplies CSRF, JSON and a bounded request timeout. Reject on
  uncertain delivery and return the HTTP response for definite outcomes.
  Return 401, 403 and 404 responses intact so the controller can pause
  and retry the original request when access returns.
- A refresh in an open editor has a 30-second deadline including artwork
  preparation. If it expires, the editor goes offline and retains queued
  edits for retry. Late refresh results cannot replace those edits.
- Pass that same session to `SceneEditor`. Read the current stable account
  synchronously and notify subscribers on identity changes and automatic
  revisions. Keep immutable RGBA buffers available for the current and
  compared scenes. The renderer owns a fresh canvas on every mount.
- Use the Chat callback's selection and generation availability. Check
  `controller.dirty` before any in-app navigation that unmounts the editor.
  Closing or reloading loses unsaved work. The editor warns on browser exit.
- Local revision IDs represent optimistic edits only. Each queued request
  waits for its predecessor's real revision. Retry the identical request
  after a lost response. Edits may queue behind a named snapshot, while a
  restore blocks edits until its outcome is known. When the server rebases
  an edit, revalidate remaining independent edits against the receipt.
  Conflicts keep local edits visible until review.
  Restore preserves locks, and a confirmed restore or conflict resolution
  resets the manual stacks before any selected edits are applied.
