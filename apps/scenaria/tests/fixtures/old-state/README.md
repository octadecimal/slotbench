# Synthetic old-layout state fixture

`state/` is a checked-in synthetic old-layout state directory (`scenerra.sqlite`,
`scenerra.sqlite-wal`, and `art/`) used by `apps/scenaria/tests/carry-state.test.ts`. It keeps
the old database name as test data so Slice 9 does not rewrite it. `.gitattributes`
marks everything under `state/**` as binary so Git preserves exact bytes.

## How it was generated

1. Opened a fresh `scenerra.sqlite` in WAL mode and applied all `appMigrations`
   (`600` through `1904`).
2. Created one synthetic account and project (`Old Layout Garden`) and seeded
   synthetic 320x180 PNG artwork via `seedArtwork` from `apps/scenaria/tests/revision-fixture.ts`
   (including prop cutout masks `left-cutout` and `right-cutout`, shadow/glow
   effects, plate, frame, and concept) plus one extra masked variant
   (`left-masked-alt` / `left-cutout-extra`).
3. Recorded a multi-step scene history (`initialize`, `editScene`, `snapshot`,
   and `restore`) alongside jobs covering all nine `JobState` values
   (`completed`, `paused`, `interrupted`, `blocked`, `failed`, `cancelled`,
   `waiting`, `running`, and `queued`).
4. Disabled WAL auto-checkpointing (`PRAGMA wal_autocheckpoint = 0`), ran
   `PRAGMA wal_checkpoint(TRUNCATE)` so the base state sat in `scenerra.sqlite`,
   then committed one additional `editScene` revision (`walOnlyRevision`) and
   one additional queued job (`job-wal-only-queued`).
5. Copied `scenerra.sqlite`, `scenerra.sqlite-wal`, and `art/` into `state/`
   while the connections remained open so the final revision and queued job
   exist only in `scenerra.sqlite-wal`. Verified that opening `scenerra.sqlite`
   alone omits both records, then wrote the expected IDs, migrations, table row
   counts, and SHA-256 artwork digests to `manifest.json`.
