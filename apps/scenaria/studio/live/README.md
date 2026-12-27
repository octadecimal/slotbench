# Live scene editor

## Workbench comparison demo

In `apps/scenaria`, run `npm run build:scene` and
`node --import tsx tests/workbench-preview.ts 4335`
with an unused port. Open the URL labeled **Scenaria Workbench synthetic demo**.
The demo bundles the real Workbench with the Saffron Quay fixture. It serves
read-only fixture artwork, candidates, blocked workflow details, and scene history.
It uses the study's raster artwork and starts with the fixture's saved Stone urn
result. Its service has no database or generation worker.

1. Press `/`, type `oxblood` and open the Left lantern match. Choose **Compare
   Kontext** and check that its tight-crop warning accompanies **Apply Kontext**.
2. Switch to **Compare Structure Control**, use **In scene** at 2× and move the
   comparison divider. Open **Method details** from the pair, then use **Show in
   Chat**. The same method and preview should remain active, including at widths
   where one side pane fits.
3. Collapse and reopen the panes using `[` and `]`. Check the zoom and divider,
   choose **Keep original**, load **Earlier messages** to see 66 projected entries,
   and choose **Back to latest**. The scene should still show the original Left
   lantern and the saved Stone urn result.

Stop with Ctrl+C or create the exact empty stop file printed at launch. If shared
through the preview relay, unshare that port when the demo ends.

## Live refinement demo

Run `npm run build` and `node --import tsx tests/live-preview.ts 4320`
in `apps/scenaria`. Open [Scenaria](http://127.0.0.1:4320/) and
sign in as `artist` with password `test`. Choose **Lantern garden**.
The demo uses synthetic artwork in a temporary project. It runs the
private API, event stream and refinement worker locally. The image
provider supplies a synthetic raster. New concept generation is unavailable.

- Open **Check the left edge** in Chat or the flag beside **Left lantern**.
  Move the comparison divider and use **Zoom**.
- Choose **Refine cutout**, mark an area to keep or remove, then choose
  **Refine marked area**. You can also enter a prompt for a new variant.
- Compare the result in isolation or in the scene. **Apply candidate**
  changes the selected prop. **Undo** restores its previous artwork.
  A second tab shows saved changes. The account `other` with password
  `test` starts with no projects.

Use Ctrl+C or create the empty stop file printed at startup to close just
this instance and remove its temporary data.

## Integration

[Live](Live.tsx) opens the first built revision after approval and keeps a
single [scene controller](../scene/README.md) through subsequent job and
revision events. Fetch private artwork through the current project session.
Clear the decoded images when that session ends.

`LiveScene` reads, sends and keeps everything through its
[`DocumentSession`](session.ts) and a narrow job client. Keep requests and
browser storage behind them, because a tour runs the same editor on an
[in-memory sample](../tours/sample.ts) that must not reach a project.

Use the shared Chat history for issue links, including earlier pages.
Use Compare concept to review the assembly. Use source coordinates for
corrections and compare each candidate with its registered effects.
For a refinement, [the candidate endpoint](../../api/README.md#guided-correction-and-prompted-variants)
provides the current revision, variant and effective pivot for comparison.
Require another comparison after a revision change. Retry uncertain Apply
receipts with the original IDs. Keep lock consent bound to that request.

## Build scenes from the concept

The launcher below also starts the local app with an empty Home:

```powershell
npm run build
npm run trial:redesign -- --empty-start --port 4495 --comfy http://127.0.0.1:8199
```

A new concept then gets a plan of Foreground, Reels and Background, and **Build
Scene** asks **How to split the picture**. It needs FLUX.1 dev, FLUX.1 Kontext
and, for Combined and One pass, Qwen-Image-Layered in that ComfyUI. The choice
names what is missing. The finished scene then offers **Split again** and, once
that is done, **Compare splits**, both in [splits.tsx](splits.tsx). **Refine** on the
Foreground, the Frame or Runtime reels corrects that layer's edge from marks on
the concept, in [repair.tsx](repair.tsx). It needs no image model. **Local fill** on the Background, the Panel or the Frame
paints a hidden area that the artist marks. A Frame needs FLUX.1 Kontext for it and
the other two FLUX.1 dev. Follow the material trial's notes on a private provider
and workspace. Its two trial flags turn the split off, because that trial needs
separate props.

## New scene material trial

Build once and use the dedicated offline provider setup below, with a fresh
private directory for input, output, temp, user and cache. Use an unused
loopback port separate from any shared provider. Set `HF_HOME`, `TORCH_HOME`
and `XDG_CACHE_HOME` to private cache directories, keep offline mode on and
verify the installed checkpoint, Union Pro 2.0 and BiRefNet files first.

```powershell
npm run build
npm run trial:redesign -- --empty-start --api-trial --worker-trial --port 4495 --comfy http://127.0.0.1:8199
```

Match the provider port to the one you started. Sign in as `artist` with
password `test`. This mode starts with empty Home in a separate marked
`%LOCALAPPDATA%\Scenaria-MaterialTrial` directory. An absolute `--workspace`
must be new or created in this mode. Stop with `q` and Enter. Restart with
the same arguments to reopen saved projects. Keep private artwork off relays.

Generate a concept and inspect its breakdown and exact grid. Name the props,
confirm Build Scene and wait for editable artwork. Previews alone cannot be
redesigned. Check flagged crops, repair if needed and select a saved masked
prop. Enter a material change under Refine and use **Try Structure Control**.
**Generate variant** keeps its usual behavior. The API flag enables the action
and the worker flag independently enables dispatch. Both default off.

Compare the saved result in scene and isolated. **Keep original** leaves
it available. **Apply Structure Control** requires the reviewed Original
and current placement. After edits, compare again. After Apply, use Undo or
**Restore Original** to return. Reopen the project to find saved comparisons.
An explicit new prompt after settlement keeps earlier results. If a dependency
is missing, fix it before starting another action. Offline work can be
cancelled and uncertain submissions need acknowledgement before retry.

## Desktop redesign trial

Use the trial with a dedicated ComfyUI process bound to IPv4 loopback. The
launcher seeds **Redesign baseline**, a built synthetic scene with a registered
masked **Left lantern**. Its database, session key and artwork live together
in `%LOCALAPPDATA%\Scenaria-RedesignTrial` by default. To use another
workspace, supply an absolute `--workspace` path to a new directory or one
created by this launcher. Keep the trial and ComfyUI ports on Desktop private.

For a portable Windows installation, set `$comfy` to your ComfyUI directory
and start the isolated provider in a PowerShell window. Select an unused port
and keep the same directory for this session. This uses the installed checkpoints
and RMBG node with offline caches.

```powershell
$comfy = 'C:\path\to\ComfyUI_windows_portable'
$trial = Join-Path $env:LOCALAPPDATA 'Scenaria-RedesignComfy'
foreach ($name in 'input', 'output', 'temp', 'user') {
  New-Item -ItemType Directory -Force (Join-Path $trial $name) | Out-Null
}
$env:HF_HUB_OFFLINE = '1'
$env:TRANSFORMERS_OFFLINE = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
Push-Location $comfy
try {
  & .\python_embeded\python.exe -s ComfyUI/main.py --windows-standalone-build --listen 127.0.0.1 --port 8197 --input-directory "$trial/input" --output-directory "$trial/output" --temp-directory "$trial/temp" --user-directory "$trial/user" --database-url sqlite:///:memory: --disable-all-custom-nodes --whitelist-custom-nodes ComfyUI-RMBG --disable-api-nodes
} finally {
  Pop-Location
}
```

From the Scenaria checkout, build and start the trial in a second terminal.
Run the build again after changing revisions so the packaged API and editor
match the worker source in the checkout.

```powershell
corepack pnpm install --frozen-lockfile
npm run build
npm run trial:redesign -- --api-trial --worker-trial --comfy http://127.0.0.1:8197
```

Open [the local trial](http://127.0.0.1:4494) and sign in as `artist` with
password `test`. Open **Redesign baseline**, select **Left lantern** and enter
a surface prompt such as “Give the left lantern alternating cobalt and ivory
enamel stripes.” Use **Compare both**. Compare either ready method, drag the
divider and switch between **In scene** and **Isolated**. Use **Keep original**
to exit review. To replace the artwork, compare a ready method and use its
**Apply** button. After reopening the project, find the saved methods in the
Inspector. Use **Restore Original** to prepare to apply the other method.

The launcher also routes material prompts to Structure Control by default. Enter
a prompt such as “Give the lantern a weathered bronze finish” and check that
the composer says **Will run: Structure Control**, then use **Generate variant**.
Exact whole-prop colors run offline. Routing needs the whole prompt to describe
only a material. Added parts, other colors, lighting, patterns, figures and any
unrecognized wording stay on the standard variant. This needs the Union Pro 2.0 ControlNet in
the trial ComfyUI; without it, material jobs block and Original stays. The packaged
API and worker servers never enable this routing.

`--api-trial` advertises and accepts comparisons. `--worker-trial` grants the
worker permission to dispatch their jobs. Each option defaults to off.
With only `--api-trial`, submitted comparisons block. Restart the launcher
with both flags and use **Start a new comparison** to run a new pair.
Use `--port` for an alternate editor port. The editor and API bind to
`127.0.0.1`, and the browser uses the editor origin for sign-in and API calls.
To stop cleanly, type `q` and press Enter in the launcher or use Ctrl+C. Stop
the dedicated ComfyUI process in its own terminal once its queue is idle.
Rerun the launcher with the same workspace to reopen your saved scene,
comparison prompts and results, or resume an interrupted fixture setup. If
startup was interrupted before the workspace key was written, pass a new
`--workspace` path and keep the incomplete directory for inspection.

To reopen an older trial directory directly without moving it, pass its
absolute path with `--workspace`, for example
`--workspace "$env:LOCALAPPDATA\Scenerra-RedesignTrial"` (or
`"$env:LOCALAPPDATA\Scenerra-MaterialTrial"` with `--empty-start`). To carry an
older trial directory over to the new default name, stop the launcher and its
ComfyUI process, copy the directory to a new private directory with the new name
(`Scenaria-RedesignTrial` or `Scenaria-MaterialTrial`), compare the files, and
open the copy. Never rename it in place, and keep the original directory as a
backup.
