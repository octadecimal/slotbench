# Durable worker queue

Import the repository from [index.ts](index.ts) and the worker loop from
[runner.ts](../../../apps/scenaria/worker/runner.ts). Exercise them in
`apps/scenaria` with `npm run build:libs` and
`node --test tests/queue.test.ts tests/queue-contention.test.ts` on Node
24.10 or newer. The tests use
temporary SQLite files, independent processes and synthetic images.

## Submitting and controlling jobs

Include `queueMigrations` (ID 800) in the same complete migration list on
both connections when wiring the apps. The queue has no HTTP or provider
dependency. In one synchronous write transaction, check access, validate
the project and payload, then call `enqueue(tx, projectId, requestId, payload)`.
Reusing the same request and JSON data returns the existing job. Keep
binary assets outside the queue and store their immutable IDs. Read
`getJob` or `projectJobs` and the journal cursor in the same snapshot.
Journal payloads are the event part of the shared envelope. The job records
are internal, including the provider claim token.

Use `controlJob` in an authorized write transaction. Pause takes effect
before dispatch or after the active step. Cancellation immediately revokes
publication rights. For an interrupted job, display `retryWarning` and
require explicit acknowledgement with the observed attempt number to
retry. Dismissal cancels the job and retains the last checkpoint.

## Running one worker

Pass an independent migrated database connection, an ImageOperations
adapter, a trusted handler and a shutdown signal to `runWorker`. It drains
one step at a time, polling when idle. Abort the loop signal to stop after
the current turn. A hard worker crash does not trigger automatic replay.

- Derive the next operation in `input` from the immutable request, last
  checkpoint and optional `retryContext`. For a local assessment, return
  `{ local: async () => decision }`. It runs outside the transaction and
  uses the same publication guards. It skips the probe, dispatch and
  `prepare`, so a worker can run it with an undefined provider.
- Each operation reserves the job while probing. Pause and cancel revoke
  that reservation immediately. The worker rechecks ownership and records
  `running` together before dispatch. Each dispatch gets a fresh ID.
  If contention prevents dispatch, the worker releases its reservation.
  If cleanup also fails, another worker can replace the token once the
  probe timeout plus ten seconds has elapsed. Only queued or waiting jobs
  are eligible. Running jobs never expire or restart automatically.
  The optional `probe(workflow, signal)` distinguishes offline providers
  from unknown workflows and missing dependencies, which block the job.
  Older adapters can still use `available`.
- A provider can throw an error with kind `missing_dependency` if a required
  dependency disappears at the pre-upload recheck. The job already holds a
  running claim but no workflow has been dispatched for that step. Block
  the job with the same reason as a failed dependency probe.
- An offline probe or provider error with kind `unavailable` (confirmed
  no dispatch) waits with exponential backoff from one second to one
  minute. Repeated offline probes leave the journal unchanged.
- Return provider error kind `failed` only for confirmed failures. A lost
  reply, unknown error or dispatch timeout interrupts the attempt.
- In `prepare`, stage pixels outside the transaction. Return `reject` for
  a rejected result, `blocked` to stop, or `advance` with a complete JSON
  checkpoint and progress. Progress 1 commits the final result. Confirmed
  failures and rejected results allow two retries per step and six per job.
  A rejection may carry JSON `retryContext`, such as a revised region.
  The worker retains it separately from the last successful checkpoint
  until the next advance.
- On exhaustion, a handler may return an advance from `exhausted(job)`
  to skip an optional operation. The same publication guards apply and
  the job keeps its retry count. Otherwise the job fails unless
  `stopped(tx, job, now)` returns `blocked`. For a blocked outcome the
  queue calls `stopped(tx, job, now, reason)` with the current reservation
  or running claim and the optional reason supplied by the step.
- In `canPublish`, read the current revision and locks through the supplied
  snapshot. Return false to block stale work. In synchronous `publish`,
  commit related references and revisions using the supplied transaction.
  The worker checks claim ownership in that same write transaction and
  commits the checkpoint and journal entry with those writes. Unexpected
  handler errors interrupt the job and propagate to the host.
- When SQLite reports busy before a reservation callback, the worker
  retries after 10, 20 and 40 ms, then returns to idle polling. A standalone
  `runTurn` without a shutdown signal reports exhausted reservation attempts
  to its caller. Read-only cancellation polls can retry a busy query in a
  fresh snapshot until the operation deadline.
- While waiting to save a known outcome, keep it in memory and retry lock
  acquisition with delays capped at 250 ms in addition to SQLite's own
  wait. Graceful shutdown waits for this step to commit or lose its claim.
  The worker never replays a write callback, provider call or preparation.
  A failed publication still interrupts the attempt.
