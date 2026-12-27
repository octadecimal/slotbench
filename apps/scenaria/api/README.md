# Private project API

Build with `npm run build`. Provision accounts on the server by piping one
password line from a secret source into
`node dist/node/apps/scenaria/api/provision.js DATABASE USERNAME`. Use a local SQLite
file under a private directory. The command accepts 15–1024 characters from
standard input, refuses interactive echo and never replaces an account.
Usernames use 1–64 ASCII letters, digits, dots, hyphens or underscores and
are stored in lowercase. There is no registration endpoint.

The API and provisioning command each retry database opening and migration
up to three times on SQLite BUSY, including extended BUSY codes. They wait
10, 20 and 40 ms between attempts in addition to SQLite's own lock wait.
Other errors propagate immediately. Startup retries never repeat account
creation or request handling.

Run `node dist/node/apps/scenaria/api/server.js` behind a same-origin HTTPS proxy. Set
`SCENARIA_DATABASE` to the same file, `SCENARIA_ORIGIN` to the exact HTTPS
origin without a trailing slash, and `SCENARIA_SESSION_KEY` to a persistent
secret containing 32 random bytes encoded as hex. Listen on loopback using
`PORT` (default 3000). Stop with Ctrl+C. The sign-in limits count attempts
per minute per normalized name (6) and per direct peer (30). A reverse proxy
shares that peer budget. Forwarded addresses are ignored.

## Client sequence

1. GET `/session` for `{ account, csrfToken }`. The account is null until
   sign-in. Keep both HTTP-only cookies in the same cookie jar and send
   `X-CSRF-Token` and the exact Origin on each mutation. Anonymous and
   signed-in sessions use separate cookies so a delayed anonymous response
   cannot overwrite a newer sign-in.
2. POST `/session` with JSON `{ username, password }`. Use the returned
   account and **new** token. Sessions expire after eight hours.
3. POST `/projects` with JSON `{ requestId, name }`. A retry returns the
   original `{ projectId, sceneId, name }`. A different name for the same
   request ID returns 409. GET `/projects` lists your projects newest first.
   GET `/projects/:projectId` returns one or 404.
4. DELETE `/session` revokes the submitted session on the server. Its 204
   response leaves cookies untouched so it cannot clear a newer sign-in
   from another tab. A revoked cookie grants no access. Discard account
   state on logout or 401 and call GET `/session` for the current account
   and CSRF token. If the revoked cookie is still present, the response
   starts a guest session.

## Integration

Use [appMigrations](../../../libs/scenaria/migrations/index.ts) for API, provisioning
and worker startup. Append migrations to the shared list. Migration
600 creates the account, session, project and scene identity tables. For
protected commands, use `requireAccount` and `ownedProject` in the same
snapshot or write transaction as the protected data. Never accept an owner
from the client. Call `createProject` in the initial job transaction and
enqueue only when it returns `created: true`. Projects start unbuilt.

## Scene revisions

All routes below start with `/projects/:projectId/scene`. Use the session
and mutation headers above. Scope pending edits to the signed-in account.

| Request | Body and result |
| --- | --- |
| GET | Returns `{ scene, cursor }` in one read. Start with empty undo and redo stacks. |
| POST `/commands` | Send `{ command, confirmation? }` with an [EditCommand](../../../libs/scenaria/scene/commands.ts). Save the returned `scene` and keep the guarded `inverse` in memory for manual undo. |
| GET `/history` | Latest first. Each point includes its kind, time in milliseconds, actor, command ID, revision ID and changes. |
| POST `/history` | Send `{ commandId, expectedRevision, name }` to label the current revision. Returns the named point. |
| GET `/history/:revisionId` | Returns `current`, `target` and ordered restore `changes`. An empty array means no restorable differences. `changes: null` marks a valid, view-only snapshot. |
| POST `/restore` | Send a fresh `commandId`, the reviewed current ID as `expectedRevision` and the target `revisionId`. Replace local state with the returned `scene` and clear undo and redo. |

History can display archived artwork absent from the current variant catalog.
Full side-by-side comparison requires matching canvas sizes. If the current
edit commands cannot restore a snapshot, disable Restore. A direct restore
request for that snapshot still returns 409.

An edit receipt includes `rebased: true` if the server applied it on a newer
revision. Review any remaining buffered lock overrides again, even when
intervening edits left the scene looking identical.

Retry the same input with the same command ID after a lost response. A 409
with `code: conflict` includes the saved scene. Stop replay and review it.
If a stale manual edit hits a lock, review the saved scene before issuing
a new command. For a current manual command, a 409 with `code: locked`
requires explicit consent to resend that command with its `confirmation`.

Selecting an ID absent from the scene's variant catalog without supplying
a variant record returns 409. A supplied record that passes scene validation
but fails to match registered artwork in this project returns 404. A missing
history target or inaccessible project also returns 404.

Manual saves appear as one restore point after 30 seconds idle. A prompt,
named point or restore closes a manual group immediately. Revisions remain
available by ID, including those inside a group. A restore commits a new
revision and retains newer artwork in the variant catalog. The comparison
shows both documents, but the proposed changes and restore preserve current
locks. A protected change blocks the entire restore. To change a lock, send
an explicit `SetLock` edit and compare again against the new head.

The worker calls [initialize or editScene](../../../libs/scenaria/revisions/index.ts)
with its current transaction and trusted owner and project IDs. Check the
claim and read the frozen approval in that transaction. The approval's
`conceptId` identifies the project artwork file at the approved source size.
Pass `{ actor: 'director', promptId }` for an automatic edit. Keep provider
work outside the transaction. A competing artwork choice must stay a
candidate for review. Never retry it by changing its expected revision.

In `apps/scenaria`, run `npm run build:scene` and
`node --test tests/private-projects.test.ts tests/revisions.test.ts tests/revision-api.test.ts` for disposable database,
CLI and HTTP checks. The test loads the decorator compiler for Nest only.

## Jobs, Chat and reconnection

Set `SCENARIA_ARTWORK_ROOT` to the worker's private artwork directory. It
defaults to the database path with `.artwork` appended. The API, hosted dev
server and worker refuse to start while `ORIGIN`, `SESSION_KEY`,
`DEV_GENERATION_USER`, `DATABASE`, `ARTWORK_ROOT` or `COMFY_ORIGIN` is still
set with the `SCENERRA_` prefix, even beside the new name. Remove the old
entry.

Use the complete
`appMigrations` list on every connection. The job repository is independent
of Nest. In a transaction that already checked access and the relevant
draft or revision, call `submitJob`. During guarded worker publication use
`publishResult` for public references and `appendChat` for director messages
and summaries. Never expose the internal checkpoint as a result.

Call `reportIssue(tx, projectId, jobId, { elementId, text })` in the same
transaction for each issue. It allocates a fresh `issueId` for every
published report, even when a later pass or retry finds the same flaw.
The retry input's `issueId` only identifies the original report. Reusing
it for a new report would roll back publication. Reuse the request ID
when replaying a request.

All paths below are relative to `/projects/:projectId`. Use the
[shared schemas](../../../libs/scenaria/contracts/jobs.ts) and
[client](../../../libs/scenaria/job-client/index.ts). Abort the subscription and discard
state on logout, project switch, denial or account change.

- POST `/jobs` queues a concept request for an existing project. For example,
  `{"requestId":"garden","payload":{"kind":"concept","prompt":"A garden at sunset","dimensions":{"width":320,"height":180},"references":[]}}`.
  Identical requests return the existing job. Changed inputs under that ID
  return 409. Domain handlers own creation, frozen approval, refinement and
  candidate selection. Browser input cannot bypass those checks by posting
  a build or a worker payload here.
- GET `/jobs` returns jobs, the latest Chat page and their shared cursor.
  GET `/jobs/:id` returns one job including public results and any interruption
  warning. Fetch older Chat with GET `/chat?before=SEQUENCE&limit=50`.
  Pages are chronological, with a null `before` at the beginning.
- POST `/jobs/:id/control` takes `{"kind":"pause"}`, resume or cancel.
  After an interruption show the warning. Only after confirmation send
  `{"kind":"retry","attempt":1,"acknowledged":true}` or dismiss with
  `{"kind":"dismiss","attempt":1}`. Use the displayed attempt. For a completed
  job's flagged element use `{"kind":"retryElement","requestId":"fix","issueId":"flag","elementId":"left"}`.
  A build preview alone cannot be retried. Blocked, failed or cancelled
  work with a usable saved pass qualifies. Reuse the same request ID to retrieve the
  retry. Only one retry can be active per project, source job and element.
  A new request for any report on that element returns 409 while a retry
  is queued, waiting, running, paused or interrupted. Resolve an interruption
  first. Once the retry completes, fails, is blocked or is cancelled, use a
  new request ID to retry the same report or a different one. Earlier IDs
  still retrieve their original jobs.
- GET `/events?after=CURSOR` streams ordered project events. Last-Event-ID
  takes precedence. Ignore sequences already seen. On a gap, reset event
  or stream error fetch a fresh snapshot, then subscribe after its cursor.
  Refresh individual jobs on progress events for details such as the retry
  warning. Never POST to reconnect. On shutdown, the API gives event
  readers one second to drain before closing stalled connections.
- GET `/files/:id` reads a private original, derivative or mask by file ID.
  Keep the API behind a same-origin proxy with SSE buffering disabled.

See [executable examples](../tests/jobs.test.ts) for the frozen approval,
build progress, refinement, selection and restart contracts.

## Persisted concepts

Use the [concept schemas](../../../libs/scenaria/contracts/concepts.ts) and the session
headers above. POST `/concepts` with a [SubmitJob](../../../libs/scenaria/contracts/jobs.ts)
creates a project, unbuilt scene, initial prompt and job in one transaction.
For example, send `{"requestId":"tea","payload":{"kind":"concept","prompt":"A floating tea garden","dimensions":{"width":1152,"height":672},"references":[]}}`.
Retry with the same ID and inputs to recover the same project and job.
Use the existing project jobs endpoint for alternatives. The current
[text-only workflow](../../../libs/scenaria/provider/README.md) needs empty generation
references and dimensions in multiples of 16.

The following routes start with `/projects/:projectId/concepts`.

- GET returns `ConceptState`. Keep each direction's draft separate. Read the
  painting from the project file endpoint using `plan.conceptId`. Source
  pixels omit provider metadata. Check the estimated regions in `uncertain`,
  including the reel opening. Reload on concept or result events.
- POST `/draft` with the complete `ConceptDraft` including the **stored**
  revision, immutable identities and source dimensions. Use the returned
  revision for further edits. References must be files in this project.
- POST `/confirm` with `ConfirmPlan` after saving. A stale plan or competing
  approval returns 409. Reload before retrying. Without a build handler
  the approval is frozen with a null job. With `createApi({ …, buildEnabled:
  true })`, confirming queues one build, including on explicit reconfirmation
  of an approval saved while disabled. An opening without room for all four
  frame rails returns 400 before a build is queued. Reuse the same request ID.
  A plan of Foreground, Reels and Background needs a `method`, the way to split
  the concept, and any other plan refuses one (and where splitting is on,
  confirms nothing without a method). See [splitting a concept](#splitting-a-concept).
- POST `/edit` with `{ approvalId }` only when `current.canEdit` is true.
  Before initialization, reopen an approval that has no job or a blocked,
  cancelled or failed build. Correct the draft, save and confirm with a
  new request ID. Previous attempts retain their results. After initialization
  use element retries.
- POST `/project` with `ConceptProject` (`{ requestId, conceptId }`) when
  concept splitting is enabled, creating a new project in the same account
  with a validated copy of the concept picture, its prompt, a three-layer
  plan and a completed concept job without generating artwork. Reuse the same
  `requestId` for the same source project and concept to recover the created
  project; reusing it for another concept or project returns 409. Missing or
  damaged source artwork or disabled splitting returns 400.

### Splitting a concept

In the local app, the launcher passes `checkModels`, the worker's check of a
workflow's models, to `createApi`, which requires a loopback origin and adds
`splitMethods: true` to the session. In hosted private-dev, `splitConcepts: true`
enables splitting for the configured generation account only without `checkModels`.
Without either grant, the app offers no methods and `/confirm` refuses one with 400.

GET `/concepts/methods` answers `MethodStatuses`: each method is `ready`,
`missing` with a `reason` to show, or `unknown` (with `checked: false` when
`checkModels` is absent, or because ComfyUI doesn't answer).
Read it each time the choice opens. `/confirm` checks the chosen method again.
If a model is missing it returns 409 with the reason in `message` and the method
in `missing`, and the editor then asks again. A repeated confirmation that starts
nothing isn't checked, so a lost reply can be recovered. One that names another
method than the approval is refused with 409.

A finished scene that shows a split can be split again. Under `/projects/:project`:

- POST `/splits` with `{ requestId, method }` queues a `splitAgain` job for the
  scene's approved concept and returns it. A missing model answers 409 as
  above, and so does a second split while one is going. An app that doesn't split,
  or a scene without a split, answers 400. The scene stays as it is.
- GET `/splits` returns `splits`, every finished one from the oldest, `repairs`,
  the same for each corrected edge or filled area, and `last`, how the scene last showed its
  Frame and Panel.
- POST `/splits/repairs` with `{ requestId, revisionId, layer, marks }` queues a
  `repairSplit` job that corrects the edge of the `foreground`, the `frame` or the
  `reels` in the split that the revision shows. The marks are Keep and Remove
  strokes in the concept's pixels. A scene that shows other layers by now answers
  409. Marks that cover too much, and a layer the split doesn't have, answer 400.
  Sign-in and ownership are checked first, with 401 and 404.
  It needs no image model, and the scene stays as it is.
- With `fill: true`, `/splits/repairs` paints a hidden area of the `background`,
  the `panel` or the `frame` instead. The Keep strokes mark it. Marks with
  nothing hidden under them and a missing model answer 400 with the reason in
  `message`, before a job starts. An app that doesn't split answers 400 too.

To show one, send the `SwapSplit` edit that
[swapTo](../../../libs/scenaria/scene/swap.ts) makes from that answer to
`/commands`. The server refuses it unless every layer and the mask are those of
one finished split of this project, or one of its `repairs`. A repair is
accepted only while the scene shows the split `of` that it corrects, or another
of its repairs. Undo, Redo and History can bring back one the scene has shown.

Dispatch concept jobs to [conceptHandler](../worker/concepts.ts) with the
trusted concept provider. Use the layer provider only for layer operations.
In the build handler call [currentApproval](../../../libs/scenaria/concepts/index.ts)
with the running job in the publication transaction. An absent approval
means the claim or snapshot is stale. Never initialize twice.

Run `npm run build:scene` and `node --test tests/concepts.test.ts` for synthetic coverage. Outside CI,
with an authorized, idle loopback ComfyUI origin in `SCENARIA_COMFY_ORIGIN`,
run `npm run build:scene` and `node tools/check-concept-recovery.mjs` to submit one public tea-garden prompt,
close the API during generation, then verify the same job, direction and
original bytes on restart. It uses a disposable database and artwork root.
ComfyUI retains its normal output and history.

## Guided correction and prompted variants

All paths use the project session and CSRF rules above. These handlers are
for one selected prop or one flagged element. The live editor connection
belongs to slice 20. See the [HTTP and worker examples](../tests/refinements.test.ts).

- GET `/comparisons` returns the trusted local capability, eligible
  revision, element and variant triples, and the surface-only limit.
  Figures and structural changes are unsupported. The caller declares
  intent explicitly because the scene has no figure tag.
- POST `/comparisons` takes [SubmitComparison](../../../libs/scenaria/contracts/jobs.ts).
  Send one eligible triple, `intent: "appearance"`, a prompt and a new
  project-scoped `actionId`. The receipt lists Structure Control then
  Kontext, with distinct job and request IDs. Both use the original
  registered prop and one server seed. Different workflows may generate
  different noise. A replay of the same action returns the original receipt
  even after edits. Reusing its ID with different inputs conflicts.
- Read `comparisons` in the jobs snapshot after reconnect. Match each
  job and Chat entry by `comparisonId` to the receipt's `request.actionId`.
  Keep both job openings in storage. Pass combined pages to
  [groupComparisonPrompts](../../../libs/scenaria/job-client/index.ts) for display.
  A `comparisonIssue` retains the warning without offering an element
  retry. Owners can still pause, cancel or dismiss after the API opts out.
  Resuming, retrying interrupted work and applying a candidate require the
  API opt-in. A terminal member cannot be replaced or upgraded.
- The API and creative worker each require their own `localComparison: true`.
  Both exclude the single-family harness. The API requires loopback outside
  private dev. The worker requires a loopback provider. Neither packaged server
  enables comparisons. To test without models or private data, run
  `npm run build:scene` and `node --test --test-name-pattern="comparison " tests/refinements.test.ts`.
  After `npm run build`, run `npm run test:browser -- redesign.spec.ts -g "paired API"`
  to exercise the packaged route and reconnect with the synthetic provider.
  For an interactive synthetic API, after `npm run build`, use
  `node tests/redesign-preview.ts 4493 comparison`
  and sign in as `artist` with password `test`. Use the HTTP action above.
  The editor button and real-model launcher belong to slice 5.
- In the empty Desktop trial, the API and worker instead opt in separately
  with `localControl: true`. GET `/comparisons` advertises `intent: "material"`
  for this mode. POST the same target and prompt with that explicit intent.
  The action ID is also the sole job's request ID. The receipt contains one
  `flux-control/v1` member. Only identical payloads replay. A fresh action for
  this prop waits for settlement. The two trial grants are mutually exclusive
  and cannot authorize each other's jobs. Ordinary prompts stay on their
  existing routes.
- POST `/refinements` takes [SubmitRefinement](../../../libs/scenaria/contracts/jobs.ts).
  Use the selected instance, variant and current saved revision. For a mask
  send the variant's full `sourceId` and `maskId` alongside the payload.
  Points are in source pixels. Keep can expand the crop. For a prompt omit
  both IDs. The server resolves them from the immutable artwork.
- A single whole-prop color instruction such as `Make this cobalt blue`,
  `Recolor the entire prop red` or `Paint it #008080` selects `guided-color/v1`
  for a registered 1:1 cutout with a mask and lighting. The worker maps the
  median visible tone to the requested hue, weighting pixels by coverage.
  Flat artwork takes the exact target. Black and white paint reserve contrast
  for shading. Coverage, contact, shadow and glow stay fixed.
  This affects every visible part, including trim and pedestals. It cannot
  recover details missing from the selected cutout.
  [Supported names and instructions](../../../libs/scenaria/refinements/color.ts) are
  deliberately narrow. Requests like `Make the handle red`, `Blue glass`,
  unknown colors and multi-part designs go to the image provider, where
  shape and color can vary.
- Fresh generated prop designs with registered masks use `flux-variant/v4`.
  The frozen `designInput` identifies the variant and mask used to isolate
  the reference. A new prompt on an applied design uses that selection as
  its reference. A repeat keeps its saved workflow and
  inputs even after Apply. An explicit upgrade follows earlier repeats of
  the same operation back to the registered mask when available. The candidate
  records `settings.designVariantId` and the exact conditioning text in
  `settings.settings.positivePrompt`. Version 4 also records
  `settings.settings.restoredSupportPixels`. Inspect the candidate's details,
  angle and contact before applying it.
- The [synthetic redesign harness](../tests/redesign-preview.ts) can
  inject a fixed family and seed plan into a loopback API. For example,
  after building, run `node tests/redesign-preview.ts 4393 flux-control`
  and use the synthetic artist account. The harness also opts its worker
  into the trial methods. The API selects the family before checking for
  direct color and freezes the workflow, model, processing, seed and
  registered input. Neither server entry point opts in. A restored job
  grants no permission to run a trial.
- Both routes keep the exact prompt and use the same queued `regenerate`
  request format. Read `workflow` to distinguish them. Local color works
  while the provider is offline. Its artwork records provider `local`, model
  `none`, no seed and the input cutout ID, target hex and original tone source
  in `settings.color`. Each recolor uses that pre-color source through later
  mask edits, including any areas revealed by Keep. A generated design
  starts a new tone source.
  A new full source carries only the current mask's color into later brush
  edits. If you remove an area and recolor the remaining prop, Keep brings
  back that area's original pixels. Repeating a flagged color operation
  uses that same input cutout. An explicit `regenerate` strategy requests
  image generation from the reported artwork.
- POST `/jobs/:id/control` with `retryElement` uses the saved issue inputs.
  Omit `strategy` to repeat the operation. A plate accepts `reconstruct`
  (local fill) or `inpaint` (new empty scene from the reference). Props
  and frames accept `extract` or `regenerate`. For missing rails, choose
  `regenerate` to request new frame artwork with the registered crop and
  clear reel opening. A blocked cell rejects the result. Suspected rail
  loss or a smooth background patch flags the new candidate for review.
  Build Scene saves independent scenery (`flux-scenery/v1`) first, then
  generates the frame and props separately (`flux-artwork/v2`). **Local
  fill** (`reconstruct`, `flux-plate/v6`) uses the concept as a reference and
  retains scenery outside the removal rectangles. **Regenerate entire
  background** (`inpaint`, `flux-empty/v2`) uses the reference to produce a
  new candidate for the whole scene. All three store an `inpaint` operation.
  The frozen workflow specifies the method and version. Retrying the saved
  method keeps its version unless explicitly upgraded.
- GET `/refinements/:jobId` returns the job, frozen operation and workflow,
  base revision, element, `blockedReason`, `canUpgrade` and warning. For an
  element retry, `retry` holds the saved source job, issue, element and any
  strategy choice. For a direct refinement it is null. Use these identifiers
  even if the original issue is on an earlier Chat page. Show
  the warning if blocked. Only offer upgrades when `canUpgrade` is true. With
  explicit consent only, submit a fresh request ID with `workflow` set to
  `latest` and `upgradeOf` set to the blocked job ID. Preserve its operation
  and, for a retry, the exact issue, source job and strategy. Reuse the same
  request ID and original revision if the response is lost. A direct prompt
  must still refer to the saved source and crop. A non-null `upgradedBy`
  identifies a live or completed replacement and retires the warning.
  Cancellation, failure or blocking releases that request for another explicit
  upgrade with a fresh ID. An independent request, even one with the same
  inputs, leaves the blocked job unchanged.

  The editor keeps unconfirmed commands in memory while the project stays
  open. Retrying the same inputs on the same variant replays the original
  command even after a placement edit. If the first write never reached the
  server and the revision changed, that replay can return 409. Review the
  new scene before submitting again. A replay that returns a cancelled,
  failed or blocked job confirms the earlier outcome. Keep the draft and
  wait for explicit resubmission with a new request ID. After reopening or
  changing the target or inputs, check progress and Chat for the earlier job
  before resubmitting.
- GET `/candidates/:variantId` with the job result's variant ID returns
  `artwork.variant`, the effective comparison `pivot`, the base target,
  `currentRevision` and `current` variant ID. Read the cutout and effects via the private
  file routes. Compare using the current placements. A tight crop warrants
  edge inspection. A design change may leave colors or materials unchanged.
  New prop pivots and contact shadows use the same silhouette support.
  The support uses alpha of at least 128. If the cutout never reaches 128,
  the pivot uses half the peak alpha rounded up and there is no contact
  shadow. Small stray islands and short,
  narrow edge projections are filtered from the contact calculation.
  Pivots account for nearby feet at slightly different heights. Inspect
  alignment before applying a design, especially when a translucent foot
  falls below the threshold or a detached mask region resembles a foot.
- Mask corrections and re-extractions from the same source keep the
  current source pixels in place across crop changes, including when
  the original pivot came from an older contact rule. A pivot set or
  reset on the candidate takes precedence. Reset uses its inferred pivot.
  Local color, mask corrections and extractions map the current pivot
  across crops sharing a tone source, including retries of earlier flags.
  Generated designs use their own measured base. If a correction moved
  the measured base away from the placement anchor, comparison and Apply
  carry that offset into the design. For example, a Keep stroke that
  restores a lower support also lowers the floor for the next design.
  An explicit pivot on the selected prop sets the anchor instead. Color
  and mask edits keep that choice on the source art. Only a change in
  measured contact carries over to the replacement. A pivot set or reset
  on the design still wins. An unapplied design superseded by another
  selection uses its submission anchor for comparison. Apply still requires
  the original selection. Check the design itself. Aligning
  its base cannot supply missing details or recover an omitted support.
  Saved pivots are unchanged. When switching from an older design with
  a pivot below its visible base, the new design can appear lower. Adjust
  the pivot or move the prop once if needed.
- POST `/candidates/apply` takes `ApplyCandidate`. Set `revisionId` to the
  `currentRevision` just compared and `variantId` to `current`. Include the
  target element ID, candidate ID and a fresh request ID. Replay with
  the same ID. Save the returned inverse for manual undo. A 409 preserves
  both versions. Reload before another choice. For a lock, resend with
  the returned confirmation only after explicit one-time approval. Use the scene's
  SetPivot command to adjust registration and SelectVariant to switch back.

In the worker's job dispatcher route `refine` and saved layer retries to
[refinementHandler and refinementResolver](../worker/refinements.ts).
Pass the latter to `layerProvider` with the same database and artwork root.
The queue's guarded settlement publishes the immutable files, result and
any edge issue together. The runner quarantines uncommitted batches.
No worker may apply a candidate automatically.

Update the worker and recovery tools before enabling new submissions on
the API. Older builds cannot read specs containing `color` or `designInput`. Once these jobs
exist, keep compatible readers even after completion or restore a verified
pre-change backup, which loses subsequent work.
