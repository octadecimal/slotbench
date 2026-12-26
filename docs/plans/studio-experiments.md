# Studio revisions and experiments

**Status:** complete
**Area:** Emotiona

Part of the [Studio 1.x design](../emotiona/studio-design/README.md).

[Planning index](../plans.md) · [Integration and ownership](../emotiona/studio-design/roadmap.md)

**Goal** Save and compare reproducible studies and reuse validated components.

## Why

Changing a paytable can change feature flow. Previous results must remain attributable even when the draft moves on.

## Decisions

1. Keep drafts, immutable revisions, jobs and results distinct. (2026-12-15)
2. Preserve private ownership and original saves. Support comparison, parameter sweeps and reusable components. (2026-12-15)
3. Revision and result consumers should require the frozen mathematical identity and version tuple before reusing evidence. Target-dependent evidence also requires matching target identity. Access to revision material is granted by current game ownership or a live revision share, never by a digest. (2026-12-15, [#171](https://github.com/octadecimal/emotiona/pull/171))
4. Reserve bytes and acquire leases through the shared owner-scoped ledger in the same immediate write transaction as the operation that needs them. Honor leases during collection and keep expired summaries separate from reusable evidence. Verified run selection carries the strong SHA-256 digests of both authorized artifacts and requires fresh terminal evidence. (2026-12-15, [#201](https://github.com/octadecimal/emotiona/pull/201))
5. Verify artifact identity and comparison compatibility before showing deltas. Retain sweep provenance alongside immutable job inputs. The server verifies the reference hash on the center point and records the submitted source hash on the other points. Require current-revision consent and use the normal paytable validator for adoption. (2026-12-16, [#209](https://github.com/octadecimal/emotiona/pull/209))

## Slices

### Slice 1: Revision persistence

- **Status:** merged in #171
- **Depends on:** studio-foundation/2
- **Merge:** on green

The [games service](../emotiona/studio-design/revisions.md) persists versioned Lines drafts, immutable named revisions and their versioned mathematical dependencies. Studio's original saves and public game links continue to use the existing workspace protocol.

Rules:

- Autosave carries the last acknowledged draft version. Retry a lost response with the identical operation and ID. A stale version requires reading and reconciling the latest draft before saving again.
- Freeze original source and exact resolved math when naming a revision. Deduplicate source and canonical math within the game and keep parent links within that game.
- Require frozen math identity and versions to reuse dependent evidence. Require a matching target identity for target-dependent evidence too. Presentation edits preserve math identity.
- Guard drafts and history by game ownership. Guard shared revision material and new copies by the game's current audience and the revision share. A digest does not grant access.
- Revoking a share or making its game private blocks future reads and copies. Previously authorized copies are independent private drafts.

### Slice 2: History and retention

- **Status:** merged in #201
- **Depends on:** Slice 1, studio-shell/1, studio-generation/3
- **Merge:** on green

Saved Lines drafts reopen in the opt-in editor with the stage, selection, and chosen revision restored in the browser. Members can compare named revisions, validate and undo selective adoption, fork private drafts, copy shared revisions, and see run provenance, availability, measured storage, and quota.

Rules:

- Compare the latest draft after a stale save or naming attempt. A fork or shared copy starts as an independent private draft.
- Terminal artifacts normally expire after 24 hours. Protect bookmarks, live jobs, and active replay or download leases. Admit new heavy work only when the shared ledger can reserve its bytes.
- Keep the latest 256 expired summaries per account by creation order. Reserve an archived ID while its summary exists. Expired summaries cannot supply verified replay or export evidence.
- Verified run selection requires fresh owner-authorized terminal artifacts and carries both strong artifact digests.

### Slice 3: Compare Runs and Parameter Sweep

- **Status:** merged in #209
- **Depends on:** Slice 2, studio-analysis/1
- **Merge:** on green

**Changes for members** Compare two runs or explore a parameter without overwriting your game.

The opt-in Analyze views compare independently verified generation artifacts and run a three-point sweep of one paytable award. Comparisons align wager units, execution versions, reel models, maximum return policies, methods, and represented pool coverage. Generation history records each submitted point alongside its immutable input. It distinguishes the verified center from the client-reported source for other points.

Sweeps freeze the allocation and seed settings across isolated copies, preview their search budget, and reproduce the center by matching both artifact digests. Applied complete-round targets require explicit approval to sweep payout targets only for the current revision. Completed alternatives can be adopted through the normal paytable validator only against the unchanged source draft. Adoption preserves locked neighbors and can be undone.

### Slice 4: Personal library and imports

- **Status:** merged in #204
- **Depends on:** Slice 2, studio-game/7
- **Merge:** on green

Added the [personal library](../../apps/emotiona/studio/src/library/library.tsx) to Studio's draft chooser and saved history. Members can save a draft or an authorized shared revision as a private template, fork it, or reuse selected components after mapping symbols and previewing the result.

Rules:

- A template freezes its source at creation. Forks and imported drafts are independent private copies. Saving an owned draft as a template keeps its original revision or import provenance without extending access to the source. Saving a template from another member's revision requires an active share at the time of the copy.
- Preview complete versioned Studio definitions or supported Lines authoring definitions. CSV and pasted sheet values for ordered stops and paytables use explicit column units. Reject duplicate entries, missing references, formulas and unsupported definition settings before applying a change.
- Validate and apply selected components as one undoable draft edit. Move reel weights and constraints with their strips. Require enabled destinations for active reel and pay references, and preserve the destination's enabled state when copying symbol settings. Reject reel changes that would make a reachable Free Spins trigger unreachable on its active source. Use the complete template to carry feature settings.
