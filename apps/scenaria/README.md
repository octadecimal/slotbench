# Scenaria
Prompt-driven scene creation and art direction for slot games.

The hosted development instance is at
[www.scenaria.app](https://www.scenaria.app). The
[edge runbook](hosted/dev/EDGE.md) lists the earlier addresses that
redirect there.

The [first editable scene](../../docs/plans/workspace.md) is the proposed milestone.
An artist generates a concept, builds an editable scene, refines a prop and
reopens the project with both versions of the artwork intact.

- The [design brief](../../docs/scenaria/design/README.md) records product decisions and
  what the six feasibility studies established.
- The [workspace studies](../../docs/plans/mockups/workspace/README.md) demonstrate
  the interactions offline with simulated results.
- The [planning index](../../docs/plans.md) lists plans. See the
  [contributor guide](AGENTS.md) for validation commands.

## Local contract checks

Set up the workspace as the [root README](../../README.md#setup) says. Then
install this app's Chromium headless shell once. Every command in this guide
runs in `apps/scenaria`.

```sh
corepack pnpm exec playwright install --with-deps chromium --only-shell
```

The following checks work offline after installation. Playwright starts a
private preview on loopback port 4284 and closes it after the journey.

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run test:browser
```

The normal editor at `/` uses the same-origin session, project and concept
APIs. To try it after building with only synthetic data, run
`node --import tsx tests/home-preview.ts 4315` and sign in at the printed
URL with `artist` and password `test`. Use `second` for a separate account.
The in-memory preview accepts example prompts, serves garden artwork and
stops at approval. Reload to restore a project. Stop with Ctrl+C.

For the standalone fixtures, run `npm run preview` after building. Open
`/workspace` for a prompt-driven synthetic concept and the
sample Moonlit Garden project. Open the project to resize the panels and
compare the background with the composition. At `/contracts`, switch between
five roles, a nested group and an unbuilt scene. Expand **Validated JSON** to
inspect the selected document. Both screens use local fixtures. Stop the
preview with Ctrl+C.

## Export a scene to a game folder

To copy a built scene and its referenced pictures into a Mechanaria game
folder, run from `apps/scenaria`:

```sh
node tools/export-scene.ts --db <sqlite-path> --artwork <artwork-dir> --owner <owner-id> --project <project-id> --game <game-dir>
```

Pass `--scene-name <name>` to target a specific key in `game.json`'s `scenes`
map (defaults to the scene's `sceneId`). The target
game folder must be a Git repository with all existing export targets committed
and clean (Git serves as undo). Unused manifest entries are listed for manual
removal and never deleted automatically. `assets/manifest.json` is published
last so an interrupted write keeps prior manifest references valid; files marked
`--assume-unchanged`, mid-rename disk faults, and concurrent editors are out of
scope. The command opens the
database read-only, leaves the database and artwork folder unchanged, writes
workspace-formatted JSON files, and prints each picture's lineage models,
workflows, and license status.

## Shared boundaries

- [Contracts](../../libs/scenaria/contracts/index.ts) exports Zod values and inferred types
  under the same names. Parse unknown inputs at the boundary. The
  [API](api/index.ts) exposes parsers and the [worker](worker/index.ts)
  checks operation requests and correlated results. Neither starts a service.
- In version 1, ordered roots and child IDs are frontmost first. A root's
  anchor position is relative to the top-left corner of the layout's safe
  area (D13). Child positions are relative to their parent. Pivots use
  cropped output pixels and rotations use radians.
- At identity, `grid.opening` is already in scene pixels. Apply the reels'
  world transform, including ancestors, once relative to their rest pose.
  Do not add the safe-area offset again. For example, an opening at (60, 30)
  stays there at rest even if the safe area starts at (10, 5). Moving a
  parent 8 pixels right moves the opening to (68, 30). Symbols are row-major.
- Variants sharing a `sourceId` must agree on the immutable source dimensions.
  Their crop regions and output sizes can differ.
  Each prop has ordered artwork, glow and shadow children. Effect tint belongs
  to the sprite, local transform and opacity to its layout placement, and
  both alpha mask IDs to the bound variant. File existence and ownership
  need a repository lookup outside the document schema.
- [Browser-safe fixtures](../../libs/scenaria/testing/index.ts) supply a frozen-plan example,
  scene factories and RGBA images keyed by ID. Node tests import the
  [fake provider](../../libs/scenaria/testing/operations.ts) for `garden` version `v1`
  directly so its PNG encoder stays out of the editor.
