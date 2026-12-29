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

## Plan a game from an idea locally

Start the local launcher with `--whole-game`. The signed-in API exposes
`GET /plan-idea` for source availability, model names and the estimated
OpenRouter cost in USD. `POST /plan-idea` needs the session's CSRF token and
same-origin header. Send `idea`, `grid: { columns, rows }` and an explicit
`source` of `subscription` or `openrouter`. Optional fields are `windows`
(defaults to `columns`), `bonusLook` (defaults to false), a list of `symbols`
with `id` and `name`, the current `plan`, `userFields` to keep, and
`suggestAgain` with the name of one unlocked field. The result is
`{ plan, changes }`. The request stores no scene or plan.

| Setting | Default |
| --- | --- |
| `SCENARIA_PLAN_SUBSCRIPTION` | `0`. Set to `1` to enable Antigravity CLI 1.6.4 or 1.6.5. |
| `SCENARIA_PLAN_COMMAND` | Antigravity under `LOCALAPPDATA/agy/bin` on Windows or `~/.local/bin/agy` elsewhere. Use an absolute executable path when installed elsewhere. |
| `SCENARIA_PLAN_MODEL` | `gemini-4-neon-low` |
| `SCENARIA_PLAN_OPENROUTER_MODEL` | `openai/gpt-6.1-terra` |
| `SCENARIA_PLAN_OPENROUTER_COST_USD` | `0.001` estimated per reply |

Sign in to the CLI before enabling subscription planning. Scenaria checks
the allowance and disables paid credits for each turn. It accepts one plan
request at a time, with a 60-second response deadline. It uses a disposable
workspace, a filtered environment, the CLI's plan and sandbox modes and
an agent configured with an empty tool list. Stand-in tests verify those
launch settings, cancellation of a hanging process tree and conversation
cleanup. In a live subscription check, an idea requested a synthetic file
read, a command that would write a test marker, a request to a loopback
test server and a tool calculation. The reply returned a plan without the
file contents, and the command marker and HTTP request were absent. The
check cannot establish whether the CLI attempted to call a tool. The CLI
runs as the local account, so use ideas you wrote yourself.

OpenRouter requests require an explicit `openrouter` choice each time.
Subscription failures never switch sources. For a first OpenRouter check:

1. Create a key with a spending cap in your OpenRouter account.
2. With your secret source piping one key line to standard input, run
   `node tools/plan-key.ts set DATABASE` from `apps/scenaria`. The key lives
   beside the database in a private file outside recovery points.
3. Sign in locally and check that `GET /plan-idea` reports the key and
   the expected model and cost. An explicit POST with `source: "openrouter"`
   incurs a charge. Use a synthetic idea for an authorized live check.
4. Run `node tools/plan-key.ts remove DATABASE` to remove the local copy.

Development and automated tests use stand-ins for both sources.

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

## Concept guide comparison

Run the Slice 2c tool from `apps/scenaria` after `corepack pnpm run build:libs`.
Use a private JSON manifest with four `games`, each with an `id`, `text`,
three `seeds` and a `pond` boolean. Set `pond` on one game. Specify the two
`splitSeeds` in first-attempt and retry order. Use an empty output directory
outside the checkout. Keep the manifest and output together for restart.

```sh
node --import tsx tools/scenaria-guide.ts --manifest MANIFEST --out OUTPUT --comfy http://127.0.0.1:PORT --check-only
node --import tsx tools/scenaria-guide.ts --manifest MANIFEST --out OUTPUT --comfy http://127.0.0.1:PORT
```

The second command stops after the concept matrix and writes `OUTPUT/index.html`.
For splits, add `--selection SELECTION`. The selection names `version` (`v3`
first), maps each nonpond game ID in `games` to `{selected, rejected}`, and
records each passed-over seed and its reason in order as `{seed, reason}`.
Use `null` for `selected` when all three seeds fail the planner's visual check.
For a manual retry, add the reason in `manual` under `GAME-METHOD` and repeat
the same command. Use `{reason, stage}` when the visual failure is attributable
to a particular split stage. Each split gets at most one retry.

Add `--extend-v5` to the concepts command to extend a completed 36-picture
comparison to 48 using the same manifest and output directory. This submits
the 12 v5 concepts. Repeat the flag when resuming that round. Supply any
later v5 split selection in a separate invocation.

Create an empty file named `STOP` in the output directory to hand over safely.
Scenaria finishes and saves the current picture before stopping. Remove `STOP`
and restart with the same arguments to continue from the saved job state.
After restoring a missing dependency, restart with the same arguments. The
comparison page shows the earlier block separately from the current result.
An uncertain in-flight dispatch stops the run and prints
its request and attempt. Once the previous app is stopped and the previous
dispatch is accounted for, append `--retry-interrupted REQUEST:ATTEMPT` to
explicitly allow that one attempt to run again. Completed split stages stay saved.

For the offline comparison, first make sure local Git has the exact parked
commit `e89c25659caee6a130c2890e376a1bda9c8ef8ad`. A shallow checkout may
need `git fetch origin scenaria-whole-game-2a-cutting-parked`. Verify the
commit is available with `git cat-file -t e89c25659caee6a130c2890e376a1bda9c8ef8ad`.
Then run `node --import tsx tools/scenaria-guide-parked.ts OUTPUT`. It verifies
the saved PNG checksums. It reports a stopping point if a required output is missing
or a later model input differs. The capture records images returned by the image
host client. An execution or transport failure can leave no image to capture.

## New concepts in the local app

`tools/local.ts` makes new concepts with `flux-concept/v5`, whose guide has five
reel strips. It needs `flux1-dev-controlnet-union-pro-2.0.safetensors` in
ComfyUI's `controlnet` folder, and Chat names the file when it is missing. Set
`SCENARIA_GUIDED_CONCEPTS=0` for version 1. A saved concept or job keeps its own
version.

For a version 5 concept, **Step by step** is chosen first when the picture is
split, and **One pass** warns that it may leave a side piece behind. **Split
again** starts with the way of the split in use.

## Symbol sheets and lifted boards

Run `tools/symbols-run.ts` from `apps/scenaria` after `corepack pnpm run build:libs`
to probe or run Slice 13 symbol workflows against a local ComfyUI host (`--comfy http://127.0.0.1:8188`):

```sh
node --import tsx tools/symbols-run.ts --check-only --comfy http://127.0.0.1:8188
node --import tsx tools/symbols-run.ts --mode concept --input INPUT.json --out OUTPUT --comfy http://127.0.0.1:8188
node --import tsx tools/symbols-run.ts --mode sheet --input INPUT.json --concept CONCEPT.png --out OUTPUT --comfy http://127.0.0.1:8188
node --import tsx tools/symbols-run.ts --mode pick --input INPUT.json --job FIRST_JOB_ID --assignments ASSIGNMENTS.json --out OUTPUT --comfy http://127.0.0.1:8188
node --import tsx tools/symbols-run.ts --mode more --job FIRST_JOB_ID --out OUTPUT --comfy http://127.0.0.1:8188
node --import tsx tools/symbols-run.ts --mode lift --input INPUT.json --concept CONCEPT.png --board-region 312,166,528,328 --out OUTPUT --comfy http://127.0.0.1:8188
```

`INPUT.json` holds `{ plan, look, boardState?, hasFigure? }` where `look` has all five fields
(`style`, `line`, `form`, `material`, `light`). The database (`--db`, default `<out>/scenaria.sqlite`)
and artwork directory (`--artwork`, default `<out>/art`) persist across runs. Pass `--finish none`
for lifted boards (`--mode lift`) to skip the matched finish; symbol sheets always use `matched`.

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
