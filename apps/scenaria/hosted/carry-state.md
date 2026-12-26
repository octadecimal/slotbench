# Carrying old state and restoring older recovery points

`apps/scenaria/hosted/carry-state.ts` (built to `dist/node/apps/scenaria/hosted/carry-state.js`)
is an offline operator command that copies a stopped old-layout state directory
(`scenerra.sqlite` plus any `-wal`, `-shm` or `-journal` sidecars and `art/`)
into a fresh, empty private directory with the new database file name
(`scenaria.sqlite`).

The API, worker and online backup/restore code never call this command.
Operators use it for the live move in Switch 2 and whenever an older recovery
point must be restored. Keep this command available while any old-format
recovery point is retained.

## Command

From a built release, with all writers stopped on the source directory and an
empty private target directory (`chmod 0700`):

```sh
node dist/node/apps/scenaria/hosted/carry-state.js <SOURCE_DIR> <TARGET_DIR>
```

The command:

1. Validates that `<SOURCE_DIR>` is a directory containing `scenerra.sqlite`,
   no `scenaria.sqlite` or `scenaria.sqlite-*` files, and no unexpected
   top-level entries beyond `scenerra.sqlite`, its sidecars, `art/` and
   `jobs.disabled`; that `<TARGET_DIR>` is an existing empty directory not
   overlapping `<SOURCE_DIR>`; and that neither contains symbolic links, hard
   links or special files. It snapshots every source entry's metadata before
   copying and rechecks it immediately before publishing, refusing if the
   source changed during the copy.
2. Stages a private copy of `scenerra.sqlite` together with any present
   `-wal`, `-shm` or `-journal` files inside a hidden staging directory under
   `<TARGET_DIR>`. It opens only that private staged copy and uses SQLite's
   backup function to write `scenaria.sqlite`, preserving committed WAL work
   without ever renaming a database away from its sidecars or modifying the
   source.
3. Copies `art/` while verifying every file's SHA-256 digest against the source
   and checking every `artwork_files` record and decoded image dimensions.
   Standard output reports both the artwork files referenced by the database
   and the total artwork files copied so any unreferenced files are visible.
4. Runs `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, checks
   `schema_migrations` against the release's migration history, and compares
   `schema_migrations`, `sqlite_schema`, per-table row counts and artwork
   inventory between the staged source copy and `scenaria.sqlite`. When the
   database is at the current schema, it also runs recovery's full inventory
   and journal integrity validation.
5. After the comparison passes, applies recovery's job handling to
   `scenaria.sqlite`: pauses `queued` and `waiting` jobs, marks `running` jobs
   `interrupted`, rechecks integrity and journal consistency, and reports every
   changed job on standard output.
6. Checkpoints and closes `scenaria.sqlite` cleanly with no leftover sidecars,
   then publishes only after every check succeeds: writes `jobs.disabled` into
   `<TARGET_DIR>` first (even when the source had none), renames `art/` into
   place and syncs `<TARGET_DIR>`, and renames `scenaria.sqlite` last.

The published files and directories belong to the invoking user with private
modes (`0600` for files and `0700` for directories). Before starting any
service against `<TARGET_DIR>`, apply the target installation's group and
permissions following
[shared storage preparation](README.md#prepare-shared-storage-before-either-unit-starts).

On any refusal, verification failure or interruption before publish, the source
bytes, ownership and modes stay unchanged and no usable `scenaria.sqlite` is
published in `<TARGET_DIR>`. Discard any interrupted target directory and start
again in a fresh empty private directory.

## Restoring an old-format recovery point

Old recovery points store `<point>/scenerra.sqlite` and immutable artwork
objects. Never rewrite or delete retained recovery points.

1. **Archive old readers before Switch 2.** GitHub Actions artifacts expire
   after 14 days, so Switch 2 archives the last old release (its ZIP, SHA-256
   digest, commit SHA, provenance and pinned Node runtime) before the first
   held merge. Check coverage of every retained recovery point format before
   switching. If the last old reader cannot restore an older retained point
   (for example because of an earlier schema or reader contract), retain that
   point's matching older release reader as well and verify its offline upgrade
   path on a disposable copy before switching.
2. **Restore the untouched point with the archived old release.** Create an
   empty private directory (`chmod 0700`) and run the archived old release's
   restore command against the untouched recovery point:

   ```sh
   node <ARCHIVED_OLD_RELEASE>/dist/node/apps/hosted/r2.js restore "$OLD_RESTORE_DIR" "$POINT_ID"
   ```

   Keep the recovery point untouched in private storage.
3. **Translate the restored copy offline.** Create a second empty private
   directory (`chmod 0700`) and run the new release's carry command:

   ```sh
   node <NEW_RELEASE>/dist/node/apps/scenaria/hosted/carry-state.js "$OLD_RESTORE_DIR" "$NEW_TARGET_DIR"
   ```

   Inspect the reported migration count, table counts, artwork verification and
   every changed job. Keep `$OLD_RESTORE_DIR` untouched until offline checks
   pass.
4. **Open and verify offline with the new release.** Keep `jobs.disabled` in
   place and all ingress and worker services stopped. Apply the target
   installation's shared storage ownership and modes (including any sidecars
   created when SQLite opens the database). Open `$NEW_TARGET_DIR/scenaria.sqlite`
   and `$NEW_TARGET_DIR/art` offline with the new release. If the restored
   point predates the current schema, verify the offline migration on a
   disposable copy first before touching any target copy. Recheck SQLite
   integrity, foreign keys, sign-in, project history, masks and both current
   and archived artwork, and preserve any newer state separately before a
   cutover.
5. **Keep restored work disabled.** `jobs.disabled` blocks the worker from
   starting automatically, and every copied `queued` or `waiting` job is
   `paused` while every `running` job is `interrupted`. Never replay restored
   work automatically. An interrupted job requires an explicit acknowledged
   retry, a paused job requires an explicit resume, and removing `jobs.disabled`
   or starting the worker requires separate operational authorization.
