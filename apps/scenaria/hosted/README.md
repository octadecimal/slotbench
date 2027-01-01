# Hosted development and recovery rehearsal

This is an operator template. Nothing here installs a service, edits a host
firewall, joins a tailnet or deploys an artifact. Those operations and live
R2 access need separate authorization.

## Rehearse with synthetic data

1. On Node 24.10+ with dependencies installed, run `npm run build:libs` and
   `node --test tests/hosted.test.ts tests/hosting-policy.test.ts tests/recovery-*.test.ts`
   in `apps/scenaria`. A worker
   connection publishes a scene and job result. An in-memory private object
   store takes the backup while another connection queues a later job.
   Check that only the captured jobs return, the owner can reopen the scene,
   a second account cannot and an older catalog's unique file decodes.
2. The same test removes the historical object, removes the source file,
   damages an upload and swaps database bytes. Each must fail. Only the
   intact point gets a completion record. The integrity tests also reject
   missing projects, orphaned results and cross-project revisions, including
   a damaged restore with a matching database digest. The history tests
   check each receipt before grouping, verify chat and retry links against
   the journal and jobs, and reopen current and superseded concept approvals.
3. On a disposable Linux runner with Node, iproute2, util-linux, iptables,
   ip6tables and passwordless sudo, use `bash tests/hosted-network.sh`.
   CI runs this in the `scenaria` job. It creates a new network namespace
   with only loopback, stands in for tailscale0 with that interface and
   checks two listening ports before filtering. Only the worker UID can
   reach the service afterward. Inserting an earlier accept must fail the
   preflight. The namespace exits with the test.

## Single VPS layout

Follow the release and Litestream practices referenced in
[the design brief](../../../docs/scenaria/design/README.md). Keep a versioned, root-owned
build under `/opt/scenaria/current` separate from persistent storage and
credentials. Rehearse the same artifact in development before any separately
approved promotion. The editor at `/` uses the packaged API and creative
worker. The worker template runs `dist/node/apps/scenaria/worker/server.js`.
The
`scenaria_recovery` job in the [CI workflow](../../../.github/workflows/ci.yml)
rehearses a restore of the built editor, API and worker on a disposable
runner.

Serve the static editor through a private IPv4 HTTPS proxy on the VPS.
Forward same-origin API and SSE routes without buffering to 127.0.0.1:3000.
Use a private browser grant and a loopback proxy such as tailnet Serve.
Expose neither the data directory nor a proxy route to the provider.
The browser never calls Desktop. Opening and saving need only the API.

Review [the API unit](scenaria-api.service) and [the single worker unit](scenaria-worker.service)
independently. Use dedicated non-login users with distinct stable UIDs and
only the shared `scenaria-data` group. Both need group read/write access to
local `/var/lib/scenaria` (2770), its `scenaria.sqlite` with WAL sidecars and
`art/` directory. Use the shared app migrations. Give neither user access
to the other's secrets or permission to change code, policy or units.
Root-only `/etc/scenaria/api.env` contains just SCENARIA_ORIGIN and
SCENARIA_SESSION_KEY as specified in [the API guide](../api/README.md).
The worker reads SCENARIA_COMFY_ORIGIN from its own environment. SIGTERM
must signal the worker loop, allow the current turn to settle and then
close SQLite. Never restart the worker with the API or kill it on a short
stop timer. Investigate a stuck writer before forcing shutdown.

### Prepare shared storage before either unit starts

Repeat these steps after initial database provisioning and after each
restore. Keep both services stopped and all SQLite connections closed.
An umask can remove permissions but cannot add group write access.
The recovery command deliberately creates private files.

1. Confirm the selected data directory belongs to this installation and
   contains only its own database, sidecars and artwork. Keep a restored
   `jobs.disabled` marker in place.
2. Set the group of the data directory, database and artwork tree to
   `scenaria-data`. Set the directory and artwork subdirectories to
   `2770` so new entries inherit the group. Give restored artwork files
   mode `0660`.
3. Set `scenaria.sqlite` to mode `0660` explicitly. If
   `scenaria.sqlite-wal` or `scenaria.sqlite-shm` exists, set its group
   to `scenaria-data` and mode to `0660` too. Never remove sidecars to
   repair permissions. Verify the group and mode when SQLite recreates them.
4. In the packaged rehearsal (21a), use disposable data to commit a test
   write as each service identity and read it back as the other. Repeat
   after restore and after a clean close and reopen. Keep generation paused.

## Egress preflight

Use a dedicated IPv4 tailnet address for Desktop. The following example
is synthetic. Root-only `/etc/scenaria/provider.env` contains one line.

```text
SCENARIA_COMFY_ORIGIN=http://100.90.80.70:8188
```

The only effective outgoing grant for the dedicated VPS tag must be
exactly the following, substituting the configured address and port.

```json
{"grants":[{"src":["tag:scenaria-vps"],"dst":["100.90.80.70"],"ip":["tcp:8188"]}]}
```

Check all additive grants, ACLs, tags and wildcard defaults in the control
plane. Only after verification, supply that effective subset as a root-owned
`/etc/scenaria/effective-grant.json`. Invalidate it on policy changes. It
is an operator attestation, not a live control-plane query. Keep both units
stopped if the effective policy cannot be verified.

`node dist/node/apps/scenaria/hosted/policy.js render` prints the required leading
filter OUTPUT rules, without applying them. Use the same iptables backend
for inspection and enforcement. The first IPv4 rule allows only the
worker UID, tailscale0, configured Desktop IP and TCP port. The next drops
all other traffic to that address. Drop tailnet IPv6 to prevent a second
route. Do not place an established-connection exception ahead of these
rules. Account for the drop when designing browser ingress. A direct TCP
response to the Desktop address would also be blocked.

The privileged preflight in both templates reads the actual ordered rules
and checks identities, endpoint and grant before each start. Missing rules,
unsupported output formats or missing configuration stop startup. Keep the
files and rules stable while running. Stop both services before changing
them and repeat the check afterward. The preflight neither contacts
ComfyUI nor requires it to be online.

## Recovery points

Use a dedicated private R2 bucket with public access, custom domains and
public Workers disabled. Confirm privacy independently. The backup identity
alone needs bucket-scoped object access and private temporary space for a
snapshot and complete read-back. Grant that identity directory traversal
and read access to the artwork, `scenaria.sqlite`, `scenaria.sqlite-wal`
and `scenaria.sqlite-shm`. Use read-only ACLs that also cover newly created
files. Keep credentials out of artifacts, service environments, logs
and CI. Supply R2_ACCOUNT (32 lowercase hex digits), R2_BUCKET,
R2_ACCESS_KEY, R2_SECRET_KEY and R2_PRIVATE=yes to the recovery process
through a protected secret source. The flag records that privacy was checked.
Use AWS CLI v2 with conditional PutObject support in /usr/local/bin or
/usr/bin. A single object must fit in one PUT. No fallback provider is used.

After separate operational authorization, the commands from a built release are

```sh
node dist/node/apps/scenaria/hosted/r2.js backup /var/lib/scenaria
node dist/node/apps/scenaria/hosted/r2.js restore "$EMPTY_PRIVATE_DIRECTORY" "$POINT_ID"
```

Schedule this read-only backup while at least one service has the database
open and both sidecars are present and readable. A clean shutdown can
remove them. The backup identity cannot recreate them in a read-only
directory. Defer the backup until the API or worker reopens the database
and verify access again. The online SQLite backup
includes committed WAL state. The copied database pins the immutable file
inventory and hashes. Keep all referenced files available throughout.
Each UUID prefix has a database object, separate art objects by batch and
slot, and a final point.json with capture time, database digest and file
count. The command returns a point ID only after downloading and checking
the database and all files, including history. Retain complete prefixes as
a unit. Ignore incomplete prefixes. A continuous Litestream replica can
supplement these snapshots, but its latest database alone cannot establish
a matching artwork point.

Restore only into a fresh, empty private directory with no concurrent
writers or services. Keep the source and prior working tree untouched.
The restore rechecks the digest, integrity, migrations, ownership-scoped
revision references and every image via the artwork adapter. It pauses
queued and waiting jobs, interrupts uncertain dispatches and writes
`jobs.disabled` before publishing the database. Never promote partial output.
Repeat [shared storage preparation](#prepare-shared-storage-before-either-unit-starts),
revoke stale sessions before any
live cutover, and verify both current and earlier artwork offline. Keep the
worker disabled until separate operational authorization and a decision
on interrupted work. Never replay an uncertain dispatch automatically.

### Refinement history

Upgrade schema 1900 to 1902 **worker first**. Before an authorized upgrade,
take and verify a recovery point. Let the old worker finish its turn and
stop it gracefully. Start the new worker and confirm its migrations have
completed before updating the API independently. The API already running
on 1900 can keep writing its original retry format during this interval.
Migration 1902 identifies those writes so the new worker and recovery
reader can resolve both the reported artwork and the original mask.
On correction retries the worker keeps the mask source in `inputVariantId`
for that API and saves the report target in `reportedVariantId`. Recovery
also accepts earlier records with the mask source in `maskVariantId` and
the report target in `inputVariantId`. For a plate submitted and applied
through the older API, the worker preserves the pivot at submission.
The updated API follows later adjustments, including a reset or Undo
on the original plate, unless the artist set or reset the candidate pivot.

Scene receipts cannot distinguish Undo from Redo or a manual command
that exactly matches the preceding adjustment's guarded inverse. Such
a match cancels the adjustment. For example, nudge a candidate from its
default pivot, reset it, then Undo and Redo the reset. Redo can look like
undoing the nudge, so a later Apply may remap the pivot. An ordinary reset
or an unguarded edit back to the same coordinates counts as an explicit choice.

API-first upgrades are unsupported. A 1900 worker cannot parse the new
mask retry inputs. After migration, older binaries also reject the newer
migration history at startup. Prefer a forward fix. If rollback is required,
stop both services independently and restore a verified pre-upgrade point
with the matching older release into a fresh directory. Preserve the newer
data separately and reconcile changes since that point before cutover.

Backup and restore check each frozen request against its job, saved revision,
artwork and candidate result. Migration 1901 marks existing specs on their
jobs and marks new ones when inserted. A missing marked spec fails recovery.
For older snapshots, an explicit layer retry strategy or workflow, or a
candidate checkpoint with refinement provenance, also identifies a lost spec.
Before migration 1901, a plain pending job with a missing spec can look
identical to a legitimate job from before migration 1900. Recovery retains
these unmarked jobs without inventing inputs. Inspect them before resuming.

### Carrying old state and older recovery points

To copy a stopped old-layout state directory into an empty private target with
`scenaria.sqlite`, or to restore and translate an older recovery point without
modifying the stored point, follow [the old-state carry guide](carry-state.md).

### Whole-game scene format rollout

Before anything writes a scene with the new shared-scene parts (`layouts.portrait`,
`grid.symbolScale`, `symbols`, `looks`, `animation`, `overlay`, own-picture
`shadow`/`glow`, or a `prop` without a plain shadow and glow) or stores any
whole-game job, try, pick, chat action, or piece initialization record (`step`
jobs with `GamePlan` (including `artStyle`, `colors`, `conceptSymbols`, optional `idea`
and the `columns` window kind) and areas, `symbolSheet` and `enlargeBoard` operations, `tries` results with measures and `pick` (including `pick.replacesRequestId` and `symbols`),
`step` and `pickTry` chat actions, and `InitializeFromPieces` receipts), all of
the following must run the release that includes Slices 1 to 4 of the shared
scene format and Slices 4 to 8, 8a, 13, 13b and 21a of the whole-game plan
(commit `bb45a794523f6b827a9f517069068f3e7f6a41cb` / PR #901 `a51a17a5` or a later
one, which is the rollback floor; those commits predate Slice 21a and already carry the compatible stored schemas and readers):

- the hosted app;
- the hosted worker, which runs from its own copy that no deployment replaces
  (updating it is a server step that requires the owner's approval);
- each local Scenaria installation and its worker.

A stored scene with a lamp, a sun, a piece marked lit, or a ground setting
requires shared scene format Slices 9 and 9b and Scenaria whole-game Slice 6a
on the hosted app, the separately installed worker, and every local app and
worker that reads it. Slice 6b adds demo-only lamp tying/untying and tied-lamp
dragging without changing the stored scene format (`BuiltScene`), so Slice 6a /
format 9+9b readers can still read saved 6b scene documents. The regular
rollout is unchanged: regular local builds have `wholeGame` on and
`sceneLighting` off, while hosted builds keep both `wholeGame` and
`sceneLighting` off. Demo-only histories or backups that contain a Slice 6b
`SetSceneLight` receipt with `carrier` (tying or untying a `lit` prop) require
Slice 6b to replay or restore, because Slice 6a's strict `SetSceneLight`
schema rejects `carrier`. Slice 6c updates the shared lamp pool fade and halo
cap, adds the ground ring UI, and extends `SetSceneLight` `carrier` with
optional `position` and `layout` for atomic hanging-carrier drags without
changing `BuiltScene`; demo-only histories or backups containing
`carrier.position` require Slice 6c to replay or restore. Slice 6d adds the
optional `night` field (`amount`, `tint`, `reels`) as the last field of
`BuiltScene` and the `SetSceneNight` edit command (guarded by `wholeGame` and
`sceneLighting`); scenes or histories containing `night` or `SetSceneNight`
require Slice 6d to read, replay, or restore. The lighting editor
is enabled in the isolated demonstration only. The check on a physical phone
belongs to Slice 10 of the
[shared scene format](../../../docs/plans/shared-scene-format.md#slice-10-mechanaria-shows-the-light),
before a player sees a light. Use the measurement page for it. From the repository
root, run the following and open <http://127.0.0.1:4320/>. The server uses synthetic pictures.

```sh
corepack pnpm --filter scenaria exec vite build tools/scene-light --outDir ../../dist/scene-light
corepack pnpm --filter scenaria exec vite preview tools/scene-light --outDir ../../dist/scene-light --host 127.0.0.1 --port 4320 --strictPort
```

The page opens in lamp mode. Select **Sun and frame** to measure six pieces and a frame under a turning sun.

### Portrait row height

Shared scene format [Slice 12](../../../docs/plans/shared-scene-format.md#slice-12-rows-of-their-own-height-in-portrait)
adds optional `layouts.portrait.rowScale`. Once a scene or an edit with this field
is stored, every Scenaria app, worker and recovery reader needs this release or
later. Earlier readers reject the document. Scenaria has no control that sets
the field, and this release needs no migration or worker update.
