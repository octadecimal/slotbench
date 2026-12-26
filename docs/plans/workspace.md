# The first editable scene

**Status:** proposed
**Area:** Scenaria

The owner requested this plan on 20 December 2026 after reviewing the
[design brief](../scenaria/design/README.md) and three workspace studies. All slices
are proposals. This plan authorizes no implementation or deployment.

[Planning index](../plans.md)

Pull request numbers below 200 in this plan belong to [the old repository](https://github.com/octadecimal/scenaria).

**Goal** An artist can turn a prompt into a scene, move one prop, hide the
other, correct a cutout, ask for a different version and come back tomorrow
to keep editing. Repeat the entire journey with a new theme in Scenerra.

## Why

The six assisted experiments in [D10](../scenaria/design/README.md#d10--decomposition-evidence)
show why the test starts with a real prompt. The Temple painting had two rows
when three were requested. Segmentation missed both braziers. Filling behind
them changed the paving and columns. A separate study recovered hidden pixels
exactly only when given a known background. Moonlit Cove kept all 15 cells
clear after manual alignment. In Aurora Palace, a new owl silhouette could
match better while details still drifted, and an isolated gown edit could
miss its requested color.

These results support preserving source art, measuring openings and keeping
a clean background. They leave the quality of a newly generated background
and repeatability across themes open. The repository starts with design
evidence and a pinned planning command. There is no application to extend.

## Decisions

The numbers below match the owner's [design record](../scenaria/design/README.md).
The dates record the choices. Scope follows D8–9 and D40–49. Long-term
directions constrain the data model without adding all their UI to this batch.

1. **D1** (19 Dec 2026) Start on Home, create from a prompt, review one concept first and adjust the breakdown before Build Scene.
2. **D2** (19 Dec 2026) Give manual edits priority, show progress and retain prompts, provenance and superseded variants.
3. **D3** (19 Dec 2026) Place Project, Hierarchy and Chat left of the canvas and Inspector right. Start the plan expanded and preserve the comparison split.
4. **D4** (19 Dec 2026) Share art between future layouts and give each layout its own placement and visibility.
5. **D5** (19 Dec 2026) Share linked art deliberately and review updates across projects.
6. **D6** (19 Dec 2026) Self-host projects and jobs. Start with ComfyUI behind a provider boundary.
7. **D7** (19 Dec 2026) Follow Studio's control proportions with the brighter Ember palette in Scenerra.
8. **D8** (19 Dec 2026) Prove the loop through real generation, approval, PixiJS editing, saving and reopening.
9. **D9** (19 Dec 2026) Test a background, frame, named runtime reels and two independent props. Accept a corrected hierarchy.

D10 records experiments. The decisions continue with rendering and editing.

11. **D11** (19 Dec 2026) Render by hierarchy and sibling order with inherited transforms, opacity and visibility.
12. **D12** (19 Dec 2026) Share parentage and allow future layout-specific ordering.
13. **D13** (19 Dec 2026) Position relative to the safe area by default.
14. **D14** (19 Dec 2026) Plan for visual authoring of responsive constraints.
15. **D15** (20 Dec 2026) Build new scenes from an independently generated clean background, frame and props. Offer extraction, local fill and reference-guided generation as explicit artist repairs.
16. **D16** (19 Dec 2026) Guide mask refinement with Keep and Remove marks. Preserve the mask.
17. **D17** (19 Dec 2026) Link separate editable shadows and glow to the prop.
18. **D18** (19 Dec 2026) Select groups first, descend with double-click, ascend with Escape and select directly with Ctrl-click.
19. **D19** (19 Dec 2026) Default artwork changes to the selected instance.
20. **D20** (19 Dec 2026) Infer adjustable pivots and keep the anchor in place when switching variants.
21. **D21** (19 Dec 2026) End in the editor with a Chat summary and whole-scene or focused comparison.
22. **D22** (19 Dec 2026) Show the concept until a usable composition exists, then allow edits during refinement.
23. **D23** (19 Dec 2026) Undo manual changes independently of automatic updates.
24. **D24** (19 Dec 2026) Group prompt changes and support selective revert.
25. **D25** (19 Dec 2026) Explain overlapping restores and preserve alternatives for comparison.
26. **D26** (19 Dec 2026) Review additions to another layout before applying them by default.
27. **D27** (19 Dec 2026) Ask whether to hide or delete across layouts by default.
28. **D28** (19 Dec 2026) Try fitting a new element before rearranging existing artwork.
29. **D29** (19 Dec 2026) Support full, artwork and layout locks.
30. **D30** (19 Dec 2026) Allow one explicit manual adjustment without removing a lock.
31. **D31** (19 Dec 2026) Keep imperfect usable results editable and offer Refine or Retry on flagged elements.
32. **D32** (19 Dec 2026) Retry assembly blockers first and cosmetic flaws after a whole first pass.
33. **D33** (20 Dec 2026) Toggle the original and an exact reel preview before building.
34. **D34** (20 Dec 2026) Link chosen groups across future scenes.
35. **D35** (20 Dec 2026) Override individual shared properties locally.
36. **D36** (20 Dec 2026) Own shared components at project level.
37. **D37** (20 Dec 2026) Propose links in the related scene's build plan.
38. **D38** (20 Dec 2026) Let the engine trigger reusable overlays.
39. **D39** (20 Dec 2026) Defer dynamic text.
40. **D40** (20 Dec 2026) Finish one orientation before adding the second.
41. **D41** (20 Dec 2026) Move, resize, hide, correct and generate a new variant for a selected prop without disturbing the rest.
42. **D42** (20 Dec 2026) Finish with editable saved work. Portable export follows later.
43. **D43** (20 Dec 2026) Continue Build Scene through browser closure and API restart. Defer worker crash recovery.
44. **D44** (20 Dec 2026) Start with the desktop editor.
45. **D45** (20 Dec 2026) Support multiple projects with one editable scene each.
46. **D46** (20 Dec 2026) Reuse one provisional symbol set from concept through editing.
47. **D47** (20 Dec 2026) Test a familiar theme and a fresh prompt the owner chooses during testing.
48. **D48** (20 Dec 2026) Require both journeys entirely through Scenerra. Allow in-app guidance and retries.
49. **D49** (20 Dec 2026) Refine on the existing canvas and inspect the cutout alone and in place.
50. **D50** (20 Dec 2026) Keep repositories separate until the Studio batch finishes.
51. **D51** (20 Dec 2026) Later evolve Emotiona's Nx workspace and retain both histories.
52. **D52** (20 Dec 2026) Run the API and one TypeScript worker independently with a persistent queue.
53. **D53** (20 Dec 2026) Use NestJS for the API and keep shared logic framework independent.
54. **D54** (20 Dec 2026) Defer specialized Rust services.
55. **D55** (20 Dec 2026) Host development on the VPS with private worker access limited to Desktop ComfyUI.
56. **D56** (20 Dec 2026) Wait in the queue while ComfyUI is offline, allow cancellation and resume automatically.
57. **D57** (20 Dec 2026) Restrict each project, its art and its jobs to its owner.
58. **D58** (20 Dec 2026) Share SQLite behind repositories.
59. **D59** (20 Dec 2026) Resolve stable variant IDs to VPS files and back up privately to R2 with history intact.
60. **D60** (20 Dec 2026) Store complete versioned scene JSON separately from project, artwork and job metadata.
61. **D61** (20 Dec 2026) Start fresh manual undo and redo stacks on reopen.
62. **D62** (20 Dec 2026) Autosave, group idle manual edits and retain separate prompt and named restore points.
63. **D63** (20 Dec 2026) Give individual elements order overrides when the second layout arrives.
64. **D64** (20 Dec 2026) Use HTTP commands and SSE with persisted catch-up and no resubmission.
65. **D65** (20 Dec 2026) Validate shared TypeScript boundaries with Zod.
66. **D66** (20 Dec 2026) Use the same typed, attributed, lock-aware scene commands for artists and the art director.
67. **D67** (20 Dec 2026) Buffer loaded-scene edits in the open tab during short outages and surface conflicts.
68. **D68** (20 Dec 2026) Let the worker control execution and consult the art director at defined points.
69. **D69** (20 Dec 2026) Curate and version one tested ComfyUI workflow per supported operation.
70. **D70** (20 Dec 2026) Default to the recorded version, allow explicit upgrades and warn before switching.
71. **D71** (20 Dec 2026) Start with independent Scenerra accounts.
72. **D72** (20 Dec 2026) Provision accounts by server CLI and let artists sign in through Scenerra.
73. **D73** (20 Dec 2026) Compare the usable composition first and inspect only suspect elements while editing remains available.

## Proposed architecture

Use strict TypeScript in this repository. The React editor uses Tailwind,
shadcn/Radix, Hookstate, TanStack Router and an independent PixiJS renderer.
One local UI import path keeps a future move possible. The browser calls
only NestJS. Both processes read and write through the same repositories.
The worker alone can call a configured ComfyUI service. No release,
infrastructure change or external account access follows from this plan.

The proposed defaults below are reversible.

- Start in Landscape with a 5 × 3 example. Store an explicit grid, symbol
  arrangement and opening in scene coordinates. Let the artist correct the
  measured rectangle. Render the preview and runtime placeholder from this
  one specification. Keep the painting unchanged.
- Keep immutable inputs and results by ID. A project has a scene identity
  from creation and a current revision only after the first usable build.
  A built scene owns an ordered tree and one map of placements by layout.
  An instance selects an asset variant. Each variant retains its source,
  registration point, mask if any and generation record. The UI owns the
  viewport, pending commands, focus and selection.
- Record a command ID, expected revision, target and changed fields. Derive
  actor and owner on the server. Commit the result, revision and event in
  one transaction. A repeated request returns its prior result. Revalidate
  against current state before accepting late work. A move can coexist
  with replacement art. A competing art choice leaves a candidate only.
- Use a bounded art director for this loop. Derive an editable proposal
  from explicit grid and subject regions, analyze actual pixels and return
  typed decisions with evidence. Pass real text and images to the image
  workflows. Use explicit actions in Chat. Home sends the initial prompt,
  Explore sends variation text and a selected prop chip targets a variant
  prompt. Label the send action with its operation. Only Build Scene or
  its in-chat button can open confirmation. Never infer approval from text.
  Preserve unsupported drafts and explain the available actions.
  General conversation, subscription-backed agent harnesses and hosted
  inference remain separate open questions. Before either integration,
  check supported interfaces, eligibility, privacy and cost limits separately
  for personal and hosted use. Assume no paid API, borrowed session or
  automatic fallback. Revisit the approach if the two runs show that the
  bounded checks cannot support the artist.
- Defer phone access, the second layout, responsive constraints, generated
  symbols, Studio math and imports, export, Spine, animation, multiple scenes,
  component libraries, team UI, branches, multi-target prompt revert,
  autonomous agents and repository migration. Keep the earlier direction
  for these features in the design brief.

## Integration and verification

Start 4 and 4a together. After 4, start 1, 5, 9 and 17 in parallel.
Once both foundations land, 6, 7 and 8 can start together. Prioritize 9
and 10 for early evidence on real images. The first three IDs preserve
the approved studies.
Screen slices use synthetic inputs and callback tests independent of the
server. The API and worker can exercise real repositories before the UI is
connected. Join those paths in 15, 16 and 20, prove the full journey in 22
and exercise the packaged applications in 21a.
Only start prerequisites appear in the fields below.

Each slice owns the named modules and their tests. Keep the editor, API
and worker in separate app directories. Place shared schemas, scene logic,
rendering, persistence and provider code in separate libraries. Slice 4
owns the initial tools and shared primitives. Slice 13 publishes the wire
contracts that let UI and worker features proceed independently. Slice 22
owns the final app wiring. Keep unfinished features out of normal routes.
Coordinate changes to manifests, migration registration and CI at integration.

For each behavior start with a focused failing check. Extend the PR check
with lint, strict types, unit and integration tests, builds and applicable
browser journeys. Keep plan and offline mockup validation. Use synthetic
projects, fake providers and ephemeral storage in CI. Exercise curated
workflows separately in a trusted test environment. Check in synthetic inputs,
setup instructions and sanitized workflow definitions with explicit dependency
versions. A clean checkout must support offline tests after dependency
installation, without a study archive or prior project history. Do not expose
private art, prompts, provider endpoints or credentials to PR jobs or logs.

## Slices

### Slice 1: Ember workspace

- **Status:** merged in #11
- **Depends on:** Slice 4
- **Merge:** on green

Added the Ember desktop Home and scene workspace with recent projects, a
prompt-driven synthetic concept, resizable panels and artwork comparison.
The original contracts harness remains available at `/contracts`.

Rules:

- Use the shared Ember controls for focus, panel hints and field errors.
- Supply content through the Project, Hierarchy, Chat, canvas and Inspector
  slots. Keep the comparison split controlled by the calling screen.
- Keep examples synthetic and verify the workspace at 1280 and 1440 px.

### Slice 2: Concept review

- **Status:** merged in #17
- **Depends on:** Slice 1
- **Merge:** on green

Added concept comparison, editable build plans and explicit confirmation
to the Ember workspace. The synthetic `/concept-review` preview records the
approved request locally and uses the shared grid and provisional symbols.

Rules:

- Keep a draft per concept and preserve the comparison split across switches.
- Store corrections in source pixels. Preserve individual prop IDs in groups.
- Only Build Scene in the toolbar or Chat opens confirmation. Reject invalid
  plans and invalidate confirmation when the reviewed inputs change.

### Slice 3: Production review

- **Status:** merged in #18
- **Depends on:** Slice 1
- **Merge:** on green

Added a synthetic production review at `/production-review` with staged
assembly, guided cutout correction and variant comparison. The artist can
inspect a cutout alone or in place and restore the original.

Rules:

- Keep the canvas mounted and preserve the comparison split across views.
- Map brush paths and footprints into full source pixels, including areas
  outside the original crop. Preserve registration when previewing changes.
- Bind each request to its submitted instance and artwork. Ignore cancelled
  results and apply a candidate only on explicit selection.

### Slice 4: Executable contracts and test host

- **Status:** merged in #4
- **Merge:** on green

Added strict TypeScript builds, shared Zod schemas and a browser harness
for synthetic scenes. The PR check exercises the contracts, fake image
operations and fixture selection alongside plan and mockup validation.

Rules:

- Parse shared documents and events with the schemas in `libs/scenaria/contracts`.
- Read roots and children frontmost first. Resolve each prop's shadow and
  glow masks from its selected variant and local placements from its layout.
- Use `libs/scenaria/testing` for synthetic fixtures and fake operations in tests.

### Slice 4a: Shared SQLite transactions

- **Status:** merged in #3
- **Merge:** after testing

The API and worker can use the [persistence library](../../libs/scenaria/persistence/README.md)
to migrate one SQLite file, commit related writes together and replay
project events in order. Temporary-file tests cover competing processes,
rollback and visibility across a commit.

Rules:

- Register the same complete migration list in both processes. Append higher
  IDs and keep applied SQL unchanged.
- Pass one synchronous transaction handle through all repository writes and
  event appends for a command. Validate payloads in the calling layer.
- Read state and the project cursor in one snapshot, then replay events
  strictly after that cursor in a fresh snapshot.

### Slice 5: Scene commands and manual undo

- **Status:** merged in #12
- **Depends on:** Slice 4
- **Merge:** on green

The [scene library](../../libs/scenaria/scene/index.ts) validates initialization and
edits for both actors. It returns guarded inverses for manual undo and
evaluates registered sprites and reel cells for rendering and comparison.

Rules:

- Supply the trusted actor and fresh revision separately from the command.
  Confirm a locked manual edit only for the reviewed command and base.
- Keep artist inverses in the session. Apply each against the current
  revision and surface conflicts when the affected fields changed.
- Use the shared scene library for edits and drawing. Sprite transforms
  already include inherited placement, the safe area and pivot registration.
  Apply each transform once.

### Slice 6: Private projects and sign-in

- **Status:** merged in #13
- **Depends on:** Slice 4, Slice 4a
- **Merge:** on green

Added CLI account provisioning, expiring NestJS sessions and private project
creation, listing and reopening. Each project starts with a separate scene ID.
See the [API guide](../../apps/scenaria/api/README.md) for setup and request details.

Rules:

- Check session and project ownership in the same snapshot or transaction as
  protected data. Never derive ownership from client input.
- Register `projectMigrations` from `libs/scenaria/projects`. Call `createProject` in
  the initial job transaction and enqueue only for a newly created project.
- Send the exact Origin and the current CSRF token for every mutation.
  Replace the token after sign-in and discard account state on logout or 401.

### Slice 7: Immutable artwork storage

- **Status:** merged in #9
- **Depends on:** Slice 4, Slice 4a
- **Merge:** on green

The [artwork store](../../libs/scenaria/artwork/README.md) preserves original bytes,
derivatives, masks and generation records by project and variant ID. It
verifies and publishes files together before committing their references.

Rules:

- Register `artworkMigrations` in the shared list. Use the authorized project
  and stable IDs for every lookup, including history and generation inputs.
- Publish a new ID for each variant. Use the synchronous commit callback
  for related writes that must roll back with the artwork metadata.
- Stop all writers before quarantining interrupted batches during recovery.

### Slice 8: Durable worker queue

- **Status:** merged in #7
- **Depends on:** Slice 4, Slice 4a
- **Merge:** on green

The [SQLite queue](../../libs/scenaria/queue/README.md) stores project jobs,
checkpoints and progress events. The worker runs one step per turn,
waits for offline providers and interrupts uncertain dispatches.

Rules:

- Submit matching payloads under the same project and request ID. Register
  queue migration 800 with the shared migration list at integration.
- Keep provider work outside transactions. Check the current claim, revision
  and locks in the transaction that publishes each checkpoint.
- Allow two retries per operation and six per job for confirmed failures or
  rejected results. Require an acknowledged warning and matching attempt
  to retry interrupted work, or dismiss it to retain saved steps.

### Slice 9: Prompt to concept image

- **Status:** merged in #8
- **Depends on:** Slice 4
- **Merge:** on green

The [worker provider](../../libs/scenaria/provider/README.md) generates a concept
from text with the tested ComfyUI workflow `flux-concept/v1`. It validates
the returned image and records the prompt, composition instructions and
actual settings separately.

Rules:

- Configure the origin in the worker. Probe the recorded workflow before
  dispatch and require an explicit choice to upgrade it.
- Use `runWithProvenance` once to obtain the result, original PNG and
  generation record together. Keep the PNG and its metadata private.
- Treat uncertain replies as interrupted. Never resubmit automatically
  or interrupt the shared ComfyUI queue on cancellation.

### Slice 10: Layer and revision workflows

- **Status:** merged in #25
- **Depends on:** Slice 9
- **Merge:** on green

The [layer provider](../../libs/scenaria/provider/README.md#layers-and-revisions)
extracts registered cutouts, refines masks, generates variants and offers
two plate strategies. [Engineering runs](../../libs/scenaria/provider/layer-proof.md)
show where plate reconstruction and automatic masking need correction.
Human assessment is still outstanding. No waiver or artist acceptance
has been recorded. The tested variants changed ornament but missed
requested colors and materials. Slice 19 still needs to verify prompt
adherence independently.

Rules:

- Resolve authorized source pixels, masks and openings in the worker.
  Probe recorded workflows and upgrade only by explicit choice.
- Preserve the unmasked source, crop, alpha, processing versions and
  registered effects together. Keep generated variants separate.
- Inspect hidden areas and frame clearance. A new plate can change the
  scene. Engineering runs do not replace artist acceptance.

### Slice 11: Transactional revisions and history

- **Status:** merged in #28
- **Depends on:** Slice 5, Slice 6, Slice 7
- **Merge:** on green

The [revision repository](../../libs/scenaria/revisions/index.ts) saves approved scenes
and owner edits with command receipts and project events. The
[API](../../apps/scenaria/api/README.md#scene-revisions) groups manual saves after
30 seconds idle and supports prompt points, named snapshots and restore.

Rules:

- Use `appMigrations` from `libs/scenaria/migrations` for all application entry points.
- Pass the current transaction and trusted owner and project to scene writes.
  Verify the worker claim and frozen approval in that same transaction.
- Retry identical commands with their original IDs. Compare and restore
  against the reviewed head. Restore preserves current locks. Change locks
  explicitly and keep manual undo and redo in the editor session.

### Slice 12: PixiJS scene and exact reels

- **Status:** merged in #21
- **Depends on:** Slice 5
- **Merge:** on green

The [PixiJS renderer](../../libs/scenaria/renderer/README.md) draws the exact concept
overlay and editable scene with the same provisional symbols. The synthetic
preview at `/renderer.html` exercises cropping, isolation, comparison and
registered artwork changes.

Rules:

- Supply immutable straight RGBA bytes by variant, effect or concept ID.
  Use the evaluated sprite matrices directly for drawing and picking.
- Use the latest render's hit test in canvas pixels. It returns the path
  from root to leaf so the editor can choose the selection depth.
- Keep the frame separate from the named reel container. Pass the same
  grid to concept review and the built scene.

### Slice 13: Job commands and reconnection

- **Status:** merged in #26
- **Depends on:** Slice 6, Slice 7, Slice 8
- **Merge:** on green

The [private API](../../apps/scenaria/api/README.md#jobs-chat-and-reconnection)
serves job commands, artwork, paged Chat and project events. The
[browser client](../../libs/scenaria/job-client/index.ts) reconnects to existing
work after interruption or an API restart.

Rules:

- Use the [wire contracts](../../libs/scenaria/contracts/jobs.ts) and the same
  request ID for a replay. Show the interruption warning before retry.
  Retry a flagged element only against a saved result.
- Use `submitJob`, `appendChat` and `publishResult` in the associated
  command or guarded publication transaction. Keep claims, reservations
  and checkpoints private.
- Use `reportIssue` for a fresh `issueId` on every report, even for the
  same flaw on a later pass or retry. The retry input's `issueId` only
  locates the original report.
- Allow one active retry per project, source job and element across all
  reports. Resolve interrupted work before starting another retry. After
  completion, a new request ID can retry the same report. Replaying an
  earlier request ID returns its original job.
- Subscribe after the snapshot cursor and fetch state again on gaps.
  Never submit on reconnect. Abort and clear state on access loss.

### Slice 14: Persisted concept choices

- **Status:** merged in #45
- **Depends on:** Slice 9, Slice 13
- **Merge:** on green

The [concept API](../../apps/scenaria/api/README.md#persisted-concepts) creates a
project from one prompt and keeps each generated direction and editable
plan. Confirmation freezes the selected painting, grid, hierarchy and
references for one build.

Rules:

- Retry the first prompt with its original request ID. Save the draft
  with its stored revision and confirm with the returned revision.
- Dispatch concept jobs through [conceptHandler](../../apps/scenaria/worker/concepts.ts).
  Enable build submission only with the build handler installed.
- Check [currentApproval](../../libs/scenaria/concepts/index.ts) in the worker's
  publication transaction. Before initialization, reopen an unsubmitted
  approval or a blocked, cancelled or failed build. Use a fresh request
  ID for the corrected build.

### Slice 15: Home to approval

- **Status:** merged in #44
- **Depends on:** Slice 2, Slice 12, Slice 13
- **Merge:** on green

Home lists the signed-in artist's projects and starts one direction from
a prompt. The [editor](../../apps/scenaria/studio/home/Review.tsx) reopens Chat and
jobs, compares alternatives and previews exact reels before saving the
adjusted plan and confirming its revision.

Rules:

- Keep both session cookies in the browser and replace the CSRF token on
  sign-in. Abort project requests and streams on account or route changes.
- Reconnect with reads only. Reconcile uncertain job controls against the
  saved attempt and reuse the request ID for an explicit replay.
- Keep local edits per direction. Invalidate stale confirmation and submit
  the revision returned by the draft save with the original image size.

### Slice 16: Edits that survive reopening

- **Status:** merged in #43
- **Depends on:** Slice 1, Slice 11, Slice 12
- **Merge:** on green

The [saved scene editor](../../apps/scenaria/studio/scene/README.md) connects Ember
and PixiJS to revision saves, History and whole-scene restore. Artists can
edit nested layers, compare conflicts and keep selected changes after an outage.

Rules:

- Bind each open controller to one owner and project. Inject the revision
  client, artwork, current account and automatic change notifications.
- Pause generation during outages. Warn before leaving with pending edits.
  Retry unchanged requests in order only for the original account.
- Review conflicts before reapplying selected edits with fresh IDs and lock
  consent. Confirm discarded work. Reopen and restore with empty manual stacks.

### Slice 17: Visual assessment and repair decisions

- **Status:** merged in #10
- **Depends on:** Slice 4
- **Merge:** on green

Added pure RGBA checks for extraction, placement pivots, plate repairs,
frame clearance and registered composition differences. Synthetic image
pairs exercise defect localization and the limits of automatic repair.

Rules:

- Use `libs/scenaria/assessment` with registered images. Findings use source pixels
  and pivots use crop output pixels.
- Prioritize holes and blocked cells. The worker controls execution and
  retries. Exclude the grid and known artist changes from visual comparison.
- Offer Compare and Retry for uncertain or unavailable checks. Always
  inspect unknown hidden content and keep usable scenes editable.

### Slice 18: Build Scene orchestration

- **Status:** merged in #49
- **Depends on:** Slice 10, Slice 11, Slice 13, Slice 17
- **Merge:** on green

The [build worker](../../apps/scenaria/worker/build.md) publishes layer previews
and initializes the editable scene as soon as the approved composition
fits. The worker reports asset defects while artists continue editing.
New builds save an independently generated clean plate first, then generate
the frame and props separately using the approved theme, style and element
roles. Extraction, local fill and reference guidance remain available as
explicit repairs. A future change to the new-scene default requires a matched comparison against a
successful plate-first build for art fidelity, revealed background,
editability and manual interventions.
The [Harbor and Desert checks](../../apps/scenaria/worker/build.md#generated-image-assessment)
document historical misses in faint frame outlines and lost rail material.
Artist assessment of the current build remains open.

The restored generation default follows Moonlit Cove. The recorded studies
used different scenes and levels of assistance. Use them as feasibility
baselines and keep the current synthetic checks separate from artist assessment.

| Method and input | Manual steps in the study | Measured result and trade-off |
| --- | --- | --- |
| Study 3, independent text-to-image from a shared written brief | Choose a frame, measure its opening, reframe the plate, flip a prop and add contact effects. | The exact grid cleared all 15 cells. Moving and hiding props left intact scenery. The assembly differed from the concept. |
| Studies 1 and 2, extraction and fill from flat images | Select and correct crop masks. In Study 1, combine fills and repair the paving and architecture by hand. | Retained visible artwork could be moved. In the controlled Study 2 image, both fills changed over 64% of the hidden pixels by more than 16 levels in at least one RGB channel. |
| Study 4, reference-guided generation from approved concept crops | Select and correct masks and use concept pixels and a mirrored rail where visible detail mattered. | Reference guidance improved silhouette overlap for two props. Fine artwork still varied and the assembly needed manual work. |

For a future change to the default, use the same approved directions and
grid for both methods on the same scenes. Record the inputs and manual
interventions. Inspect art fidelity against the concept, the exposed plate
after the same prop moves, and which components remain independently editable.

Rules:

- Stage worker artwork before settlement and publish its references with
  the active claim and domain guard in one transaction. Never scan for
  orphan files while writers are active.
- Keep the first build revision for comparison and issue retries. A
  preview alone cannot authorize an element retry. Forward the worker's
  stopped callback so an exhausted build can return to Edit Plan.
- Keep the approved concept and initial composition available for
  comparison. Save explicit repairs as candidates and respect edits and locks.

### Slice 19: Guided correction and prompted variants

- **Status:** merged in #46
- **Depends on:** Slice 10, Slice 11, Slice 13
- **Merge:** on green

The [refinement API](../../apps/scenaria/api/README.md#guided-correction-and-prompted-variants)
queues full-source mask corrections, prompted prop designs and flagged
layer retries. The [worker](../../apps/scenaria/worker/refinements.ts) preserves
registered artwork for comparison until the artist chooses Apply.

Rules:

- Freeze the target revision, source, mask and operation at submission.
  Reuse recorded workflow versions unless the artist chooses latest.
- Compare at the current placement. Use the candidate's pivot and both
  effect masks together. Inspect tight edges and check the design itself.
- Apply through the candidate endpoint with the current IDs just compared.
  Keep the inverse for undo. Switch registered variants by ID.

### Slice 20: Live production and refinement

- **Status:** merged in #56
- **Depends on:** Slice 3, Slice 15, Slice 16
- **Merge:** on green

The [live editor](../../apps/scenaria/studio/live/README.md) keeps the approved
concept and asset previews available until the first editable revision.
Artists can inspect flagged areas, refine a cutout and compare replacements
without leaving the canvas.

Rules:

- Reopen from saved state and events. Never submit new work on reconnect.
  Use the server’s Edit plan permission before initialization. Afterward,
  retry individual elements and require consent for workflow upgrades.
- Keep the controller and private artwork with the signed-in project.
  Warn before discarding unsaved edits and clear private state on access loss.
- Wait for a saved scene before generating. Use Compare concept for the
  assembly and Compare candidate for a retry or refinement. Compare the
  candidate again after a revision change.
- Apply through the candidate endpoint. Reuse the request ID on an uncertain
  retry and record the confirmed inverse once for manual undo.

### Slice 21: Hosted service and restore rehearsal

- **Status:** merged in #38
- **Depends on:** Slice 8, Slice 11
- **Merge:** on green

The [hosted service templates and recovery guide](../../apps/scenaria/hosted/README.md)
cover independent API and worker processes, a disposable egress check and
verified database and artwork recovery points.

Rules:

- Run the worker under its own unprivileged UID. Require the matching
  Desktop service grant and host rules before either service starts.
- Use the SQLite snapshot as the immutable file inventory. Verify the
  downloaded point including historical artwork before publishing it.
- Restore offline to an empty private directory. Leave jobs disabled and
  uncertain dispatches interrupted until an operator reviews them.

### Slice 21a: Packaged recovery check

- **Status:** merged in #99 and #138
- **Depends on:** Slice 21, Slice 22
- **Merge:** on green

The **Packaged recovery rehearsal** workflow runs the built editor, API and
worker under Slice 21's service units against a local provider double with
disposable data. It restores a recovery point, shows current and history-only
artwork in the browser, denies the second account, checks provider access from
both units and saves a scene with the worker and provider offline.

Rules:

- Keep restored jobs paused and the worker stopped until an operator reviews
  them.
- Run the rehearsal only on a fresh disposable runner. It changes no live
  host.

### Slice 22: Two complete creative journeys

- **Status:** in progress
- **Depends on:** Slice 14, Slice 18, Slice 19, Slice 20
- **Merge:** after testing

Picked for a build from merged Plan PR https://github.com/octadecimal/scenerra/pull/1 (2669704a30abe8053e2595dbba2151d6d4fec76e) on 2026-12-20.

**Outcome** Full-stack browser tests and two real artist runs prove the
complete creative journey (D8–9, D47–48).

See the [verification report](../scenaria/journey-verification.md) for measured results
and the open live acceptance steps.

The engineering delivery covers packaged worker verification, deterministic
browser journeys, pixel and recovery checks, and the artist checklist. Both
artist journeys remain open. On 24 December 2026, scripted rehearsals of both
themes completed every UI step with default element names, after each layer
request was limited to the part of the prompt it should paint. The remaining
appearance failures carry forward to later iteration.

Own end-to-end fixtures, the integrated acceptance checklist and test report.
Connect 14's real approval to 18's build and 19's refinement through 20.
Run browser automation with a deterministic provider in CI. Compare worker
and PixiJS output on the same synthetic scene, including pivots, effects and
all reel cells. Exercise API restart, provider offline and brief connection
loss separately. Verify opening, editing and saving while Desktop is absent.

Use a trusted test stack with the real provider for both acceptance runs.
Start with a familiar theme such as Temple of the Sun. The owner supplies
a fresh second theme at test time. For each, use only Scenerra's UI.

1. Submit a new prompt from Home. Review the actual generated concept,
   toggle the exact grid, correct the breakdown and approve Build Scene.
2. Inspect the complete background alone and then the five roles together.
   Check all cells against the frame. Move and resize one prop and hide the
   other. Inspect both revealed areas for holes, duplicates and lighting
   remnants. Confirm linked effects follow their parent.
3. Guide an extraction with Keep and Remove. Inspect both views and apply.
   Prompt the selected prop for a visible change. Compare the result, check
   the requested change by eye and switch back and forth. The anchor stays
   fixed and everything outside the edited group's old and new footprints
   stays unchanged.
4. Save, close, reopen from Home and edit again. Confirm the same artwork,
   masks, hierarchy, order, grid, placement, visibility, original and new
   variants. Confirm the prompt log, flags and completion summary survive.
   Check the two projects remain independent.

**Verify** Record pass or failure per step, relevant workflow versions,
retry counts, corrections and visible differences without publishing private
inputs. Require acceptable art and successful isolation on both themes.
A script, external repair, prepared result or artist use of ComfyUI invalidates
that run. Identify the missing capability, address it and repeat the affected
journey. A green simulation alone leaves acceptance open.

## Considered and set aside

- Using only extraction for new scenes keeps visible details close to the
  concept and requires reconstructing hidden pixels. Generating a clean
  background and separate artwork from the approved art direction preserves
  complete coverage and can change the composition or the look of an element.
- A single API process would simplify local startup but stop active generation
  on restart. One database-backed worker isolates that lifetime without a
  separate queue service.
- A general agent could interpret more requests but would add unresolved
  inference, privacy and cost decisions. Test the bounded director with real
  prompts and explicit artist corrections first.

## Risks

- A plausible plate can still change architecture or light. Compare the
  exposed regions at full size with both props absent. Retry reconstruction
  or regenerate the background before accepting distracting changes.
- Pixel tests cannot establish taste or prompt fidelity. Record those judgments
  independently. Two themes demonstrate the loop, with no reliability claim
  for arbitrary themes or untested model configurations.
- A provider may lack a required workflow, model or permitted use. Report
  that capability gap and keep existing projects editable. Confirm usage
  rights before distribution. Avoid silent provider changes or paid retries.
- Keep SQLite transactions short. Watch contention, queue delays and storage
  growth. Preserve all history-referenced artwork and rehearse recovery before
  relying on backups. Automatic worker crash recovery remains out of scope.
