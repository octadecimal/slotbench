# Shared SQLite persistence

Use Node 24.10 or later for the built-in `node:sqlite` transaction authorizer.
Run `npm --prefix libs/scenaria/persistence test` from the repository root. The standalone
Node tests create disposable databases and fork two local processes. They need
no application services or external packages.

## API and worker startup

Import from `libs/scenaria/persistence/src/index.ts`. Each process opens its own connection
with `openDatabase(path)` to the same local file. Call `db.migrate(migrations)`
before serving work and `db.close()` on shutdown. Pass the complete list of
`{ id, sql }` migrations to both processes, or an empty list for the journal
alone. IDs are unique positive safe integers. The runner sorts numerically,
checks previously applied IDs and SQL against the list, and applies the new
suffix atomically. Add new IDs above the last applied ID. Keep applied SQL
unchanged.

Connections enforce foreign keys and use WAL. Write lock acquisition and
initial WAL setup each have a two-second busy budget. Handle contention at
the caller. The library never retries a repository callback.

## Repository boundaries

Pass the same `Transaction` to all writes for one command. Use trusted SQL,
bind inputs as positional parameters and leave transaction control to the
library. Throw to roll back. Callbacks are synchronous and their handles expire
on return. Keep provider calls and other slow work outside transactions.

```ts
db.write((tx) => {
  saveProject(tx, project);
  enqueueJob(tx, job);
  appendEvent(tx, project.id, serializedEvent);
});
```

Use `db.read` for a consistent snapshot. Read the authorized state and
`latestSequence(snapshot, projectId)` together. The cursor starts at zero.
In a fresh read, `eventsAfter(snapshot, projectId, cursor)` returns later
`{ sequence, payload }` records in ascending order. Advance the cursor only
through events the consumer has processed. Check access and validate event
payloads in the calling layer. The journal stores opaque text.
