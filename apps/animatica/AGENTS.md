# Animatica instructions

Animatica is the suite's animation tool, between Scenaria and Mechanaria. It has no application code yet. Its marks live in [the brand library](../site/brand/animatica).

- The [foundation plan](../../docs/plans/animatica-foundation.md) has the owner's decisions, the shared motion format and the player.
- The [editor plan](../../docs/plans/animatica-studio.md) has the screens and the slices that build them.

## Follow the approved mockup

Animatica's interface follows the mockup that the owner approved. This is required for every change to a screen, whichever slice it belongs to.

- **Where:** [`docs/plans/mockups/animatica-studio/`](../../docs/plans/mockups/animatica-studio/NOTES.md). Each slice has its own file: `3.html`, `4.html`, `5.html`, `6.html`, `8.html`, `9.html`, `10.html`, `11.html`, `12.html` and `13.html`. They are copies of revision 4, with the SHA-256 `7995f632ab6a52041858155de8ffc2e9dc60fd54b84d3afd6e5a26782acff216`. `1.html` is the same page, as the start of the next revision.
- **Not made yet:** `14.html` to `17.html` and `19.html`. Those slices are blocked until the owner approves revision 5. Do not build them from revision 4. `18a.html` is also missing. Slice 17a of the editor plan makes it, and Slice 18a is blocked until the owner approves it.
- **The original and its captures** are in `C:\code\animatica-mockups\main-screen-r4-approved\`, on the laptop (Strix) and on Desktop. The trial's record is `C:\code\animatica-trial\results.md`, with SHA-256 `1a2699c3890b8a43c85ff2f072e46fc620fec97483ad0896b5e1367c8fe264d6`. Neither folder is in the repository, and both are read-only.
- **First step of every slice:** open its mockup file, and everything else that the slice or the brief names, and compare the checksums. If one cannot be opened or does not match, stop, report the path, the machine and what it was needed for, and wait. Never continue from memory, from the slice's text alone or from another revision. This is the repository's rule on [referenced material](../../AGENTS.md#referenced-material).
- **The rule** is [Approved mockups](../../AGENTS.md#approved-mockups) in the contributor instructions. The [editor plan](../../docs/plans/animatica-studio.md#the-approved-mockup) lists the states for each slice.
- **A slice is finished** only when its pull request has the capture pairs and a list of every visible deviation. Reviewers compare the implementation with the mockup. They fail a slice without the pairs, and one that was built without its referenced material.
- Earlier revisions and the trial's demo page are history. Never build from them.

## Local commands

Run these from the repository root.

| Command                                                          | Purpose                                                                      | Port |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------- | ---- |
| `corepack pnpm exec nx run animatica:dev --output-style=stream`  | Open a fresh copy of the game folder in `.copy` (Git-ignored). Safe to share | 5293 |
| `corepack pnpm exec nx run animatica:edit --output-style=stream` | Open the game's own folder. Never share this server; stop it when done       | 5294 |
| `corepack pnpm exec nx run animatica:build`                      | Build the browser app (server code is excluded)                              |      |
| `corepack pnpm exec nx run animatica:e2e`                        | Build the app and run the Chromium tests                                     | 5296 |

- **Share only `dev`.** Never share `edit`'s port, and stop `edit` when finished.
- `ANIMATICA_GAME_FOLDER` names another game folder, resolved from the repository root (defaults to `libs/mechanaria/games/pocket-lines`).
- To open the animated sample scene (`Starlight Meadow`, with clips of all four kinds and a portrait layout), run `ANIMATICA_GAME_FOLDER=apps/animatica/sample corepack pnpm exec nx run animatica:dev --output-style=stream` (in PowerShell: `$env:ANIMATICA_GAME_FOLDER = "apps/animatica/sample"; corepack pnpm exec nx run animatica:dev --output-style=stream`). Regenerate its made-up art with `node apps/animatica/sample/generate.mjs`.
- `ANIMATICA_PORT` moves `dev`, `ANIMATICA_EDIT_PORT` moves `edit`, and `ANIMATICA_E2E_PORT` moves the browser test port. `dev` and `edit` may not share a port, and Vite's own `--port` is refused.
