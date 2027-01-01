# Studio consumer archives

The server produces seeded v2 through v9 archives. Use `read_run_package` to verify and
read one, or run the consumer example with `--run`.

~~~sh
cargo run --locked -p emotiona-export --example inspect -- --run emotiona-rounds.tar 0
~~~

## Seeded archives

The archive starts with the same five USTAR paths and ordering as v1. The manifest
limit is 256 KiB. Each entry keeps the same length and SHA-256 checks. Records
use compact JSON with sorted object keys and one final LF, except
`definition.json`, which uses the engine's canonical executable math bytes
and a final LF. Their SHA-256 before the LF is the snapshot's math identity
and covers the pinned evaluator and stream versions.

Versions 2–5 allow evaluators 1 (cyclic Lines), 3 (independent cells) and 4
(win rules). Feature evaluators use v7, with capabilities declared in the
manifest. Version 6 is reserved for fitted distributions.

| Path | Seeded archive contents |
| --- | --- |
| `manifest.json` | Archive version, package kind, run and revision provenance, input and result artifact digests, math/plan/run identities, file digests, exact mass/hit probability/RTP, counts and `seedShortfalls`. |
| `definition.json` | Executable Lines math, including resolved symbol sources and win rules when configured. |
| `targets.json` | Frozen allocation, generation settings and the complete run checkpoint. The allocation includes cap, payout probabilities and mandatory diversity requirements. |
| `pool.ndjson` | Ordinal, 32-byte seed, payout in millionths of the wager, and exact unconditional weight. Rows are ordered by payout and then by ordinal. |
| `events.ndjson` | One complete generated round per pool row, in the same order. Playback can use the recorded sequence, including grid reveals, award deltas and running totals. |
| `math-report.json` (optional) | Exact odds and the payout-weight distribution recomputed from the pool. |
| `replay-evidence.json` (optional) | Round and event counts, plus SHA-256 fingerprints of the checkpoint and event ledger. |
| `visual-kit.json` (v9 only) | Theme palette and tokens, plus the name, color, icon and artwork reference of each symbol, and an optional logo. |
| `assets/<sha256>.<png, webp or svg>` (v9 only) | Artwork referenced by `visual-kit.json`, named by its own SHA-256. |

V2 contains exactly the five core entries. V3 adds at least one optional entry
after them in the order shown. The manifest includes its length and digest.
The reader checks each optional entry against the verified core data. Leave
both optional files unchecked for consumers that expect v2.

V4 binds the maximum return policy in the definition, manifest statistics,
and per-round raw and credited awards. V5 through v7 also carry this evidence
when the definition configures a policy.

V5 adds `patternPins` to `targets.json` for manually refined pools. It maps
each refined exact payout to replay pattern fingerprints and their pinned
conditional shares in basis points. A pattern's pinned share is split evenly
among its seeds. Automatic seeds split the remaining share evenly. The reader
replays the checkpoint, verifies the pins against the represented patterns and
recomputes every pool row's weight. The same two optional entries are available.

V5 also requires a manifest `distributionHash`. It is the SHA-256 of the domain
`emotiona-lines-refined-distribution-v1` followed by a NUL byte and compact JSON
for `[runHash, patternPins]`. Serialize payout keys in numeric order and
fingerprint keys in lexical order. The reader recomputes the distribution hash
from the restored run and its pins. The run hash still identifies discovery
and its checkpoint.

V6 adds `diversityFits` to `targets.json`. Its numeric payout keys identify
fitted exact buckets. Each value contains `preferences` with the fit priorities
and mandatory experience minimum shares in basis points, plus `units` keyed
by retained seed ordinal. The units are positive integers and sum to 1,000,000
in each fitted bucket. Multiply a seed's fraction of these units by the
conditional share left over after `patternPins`. Pinned seeds still divide
their pattern's share evenly. The reader checks every ordinal, mandatory
minimum and exact pool weight against the restored checkpoint.

For v6 and fitted v7 archives, the SHA-256 domain is
`emotiona-lines-fitted-distribution-v1` followed by a NUL byte and compact JSON
for `[runHash, patternPins, diversityFits]`. Unpinned runs use an empty object
for pins. Numeric payout and ordinal keys use numeric order. The fit uses
sampled natural evidence, while its stored weights and payout mass are exact.

### Feature archives (v7)

`requiredEventCapabilities` is the ordered list for the evaluator in the
frozen definition. It describes the event contract even when a particular
seed reaches the cap before entering a feature or applying a grid action.

| Evaluator | Required event capabilities in manifest order |
| --- | --- |
| 5 · Free Spins | `feature-transitions`, `scoped-variables` |
| 6 · Win-rule topology | `topology-win-rules` |
| 7 · Grid effects | `topology-win-rules`, `grid-transformations` |

A v8 game whose Collect actions name a marker also declares `scaled-collect`.
See [marker collect](../../shared/emotiona-consumer/README.md#marker-collect).

A v8 game with reel shift declares `reel-shift` alongside `grid-transformations`.
The deterministic replay checks the initial stops, the reels that moved, and the evaluation and credits for each played grid. See [reel shift](../../shared/emotiona-consumer/README.md#reel-shift).

A v8 game with symbol drops declares `symbol-drops` alongside `grid-transformations`. Its `symbol-leave` and `symbol-fall` events need neither `scaled-collect` nor `reel-shift`. The deterministic replay rebuilds every board, credit and fall. See [symbol drops](../../shared/emotiona-consumer/README.md#symbol-drops).

A v8 game whose Free Spins convert symbol types declares `symbol-conversion` alongside `feature-transitions`, `scoped-variables` and `grid-transformations`, even without Grid Effects. Deterministic replay checks marker progress, added spins and every converted grid. See [symbol conversion](../../shared/emotiona-consumer/README.md#symbol-conversion).

Readers need v7 support and every declared capability before playing the
rounds. The reader checks the exact list against the frozen evaluator,
then verifies the complete ledger. It rejects unknown evaluator versions,
unknown capabilities, and a capability list on v2–5. V7 retains the same
core files and can carry optional reports, pattern pins, and maximum return
evidence together. Pinned weights and policy evidence each retain their
own identity checks.

### Visual kit archives (v9)

Any seeded archive becomes v9 when it carries a visual kit, whatever its
evaluator, retention policy or wager. V9 keeps the core files, capabilities
and identity checks that the same run has without a kit. The kit is
presentation only and never enters the math, plan, run or distribution hash.
Exports without a kit keep their v2 through v8 version and exact bytes.

`visual-kit.json` is required in v9 and follows any optional reports. Assets
come last, sorted by path, and `manifest.files` lists every file. The reader
rejects these files in v2 through v8. In v9 it checks that:

- The kit is canonical JSON with valid colors and sorted, unique symbol IDs,
  and every symbol appears in at least one mode of the definition.
- There are at most 32 assets of 256 KiB each and 4 MiB in total.
- Each asset's bytes match its file name, its manifest digest, and the type
  and dimensions in the kit. SVG must already be in sanitized form.
- The kit references every asset, and every reference has an asset.

### Playback

For playback, follow `modePath`, apply `variable-set` within its round,
feature or spin scope, and use `grid-transformed.after` as the next grid.
The transformation links to refill draws by event sequence. Use each
`award-applied` credit and completion reason from the ledger. A hard-cap
stop can end inside the feature path. Capped continuation finishes the
feature while recording the raw and credited awards separately.

Weights and odds use reduced rational values with decimal-string numerators
and denominators. The reader reopens the definition, restores the checkpoint,
and checks every serialized event against deterministic replay. It recomputes
exact payout mass, hit probability and mean gross return from the pool rows.
`seedShortfalls` records the scope, payout bounds, required count and actual
count for each allocation with missing distinct seeds. A Verified package
has an empty list. Development can disclose seed shortfalls while meeting all
mandatory grid, pattern and experience minima. Both kinds require every
positive allocation to carry its full frozen probability.

The plan hash identifies the frozen allocation, including executable math
identity, cap and diversity requirements. The run hash includes that plan
hash and the frozen generation settings. The manifest's input and result
digests identify the source artifacts via their strong ETags. The server
separately checks the owner's job-bound input digest and the checkpoint
digest before authorizing release.

## Server release

An authenticated owner sends `POST /api/generation/jobs/{run}/packages` with
`{owner, id, kind, inputDigest, resultDigest}`. The package ID is a
client-generated string of 32 lowercase hexadecimal digits. `kind` is
`verified` or `development`. Use the SHA-256 values from the source run's
`input` and `result` ETags without their surrounding quotes. A successful
response returns `{id, kind, sha256, bytes, expiresAt}` after private staging
and a second verification of the stored bytes. `expiresAt` is a Unix timestamp
in seconds. Packages expire 15 minutes after staging begins. Before encoding,
the server reserves the available shared generation allowance, bounded by
2 MiB per owner and 16 MiB installation-wide, including retained generation
jobs and exports. The server shrinks the reservation to the exact archive
length when it stores the candidate. An oversized candidate returns 413.
When storage is fully reserved, admission returns 429. Concurrent requests
can retry after the active staging reservation shrinks or is released.

`GET /api/generation/jobs/{run}/packages/{id}` returns the authenticated
attachment with a strong SHA-256 ETag. `DELETE` at the same path cancels
staging or revokes future downloads. An issued response pins its copy until
it is consumed or dropped, with an expiring lease for recovery after a
process failure. A missing or inaccessible package returns 404. A stale
artifact digest returns 409. A failed release check returns 422.

## Illustrative archive v1

The Rust reader accepts a byte stream and optionally returns one round for playback. It checks the entire archive before returning a result, including rounds the caller did not select. It has no Studio, database, or network dependency.

## Run the consumer example

From the repository root, run the example against the checked-in [golden archive](examples/fixtures/lines-v1.tar).

~~~sh
cargo run --locked -p emotiona-export --example inspect -- libs/emotiona/export/examples/fixtures/lines-v1.tar win
cargo run --locked -p emotiona-export --example inspect -- libs/emotiona/export/examples/fixtures/lines-v1.tar loss
~~~

Omit the round ID to inspect only the package and odds. The example works with the same 5×3 grid and two rounds as the [Foundation Lines vectors](../contract/tests/fixtures/README.md). Expect a hit probability of 1/4 and mean gross return of 2,750,000/4 millionths of the wager (68.75%). The winning grid starts with five amber symbols across the top. The example prints credits of 2,000,000 and 750,000, then a gross return of 2,750,000. The losing round has a gross return of 0.

## Container

Use uncompressed POSIX USTAR with these five regular files in order. The reader consumes the stream directly and writes no files.

| Path | Content | Maximum bytes |
| --- | --- | ---: |
| `manifest.json` | Version, provenance, file integrity and numeric evidence | 16,384 |
| `definition.json` | Foundation Lines resolved snapshot and its nested definition | 1,048,576 |
| `targets.json` | Versioned illustrative payout mix | 1,048,576 |
| `pool.ndjson` | One weight and seed per round | 16,777,216 |
| `events.ndjson` | One complete Foundation Lines round per line | 134,217,728 |

Each 512-byte USTAR header uses magic `ustar` plus NUL, version `00`, type `0`, and a valid unsigned header checksum. Store the exact path in the name field followed by zero fill. The prefix, linkname and reserved padding must be zero. Encode the positive entry size as eleven octal digits followed by NUL. The reader ignores file ownership, permissions and timestamps. Each body has zero padding up to the next 512-byte block. Follow the final body and its padding with exactly two zero blocks and EOF. Links, extensions, sparse files, alternate paths, compression and extra entries are outside this version of the format.

Manifest file lengths and digests describe the bodies only, including their final LF and excluding TAR headers and padding. Use lowercase SHA-256 hex with all 64 digits. These digests establish internal byte integrity. Trust in the run producer and a comparison to the frozen run belong to the release gate.

## JSON encoding

Every body is UTF-8 and every JSON record ends with exactly one LF. The three JSON files contain one record each. NDJSON files contain one record per line. Each NDJSON line, including LF, is limited to 262,144 bytes.

Use compact JSON with all object keys sorted lexicographically by UTF-8 bytes, with no whitespace outside strings. Encode Unicode scalar values literally except for quotation marks, backslashes and U+0000 through U+001F. Use the short escapes for backspace, tab, LF, form feed and CR, and lowercase four-digit `\u` escapes for the other characters in that range. Duplicate keys, alternate escape spellings, unknown or missing fields, and arrays in place of named objects are invalid.

Bare JSON numbers are reserved for unsigned 32-bit integers such as versions, ordinals, indices and counts within the Lines definition. Use digits without leading zeroes, signs, fractions or exponents. Record amounts, weights, lengths, seeds and summary counts are strings of unsigned decimal digits without leading zeroes. Zero is `"0"`. They fit `u64`, except `weightedReturn`, which fits `u128`. IDs start with an ASCII letter or digit, may also contain hyphens or underscores, and have a maximum length of 80 bytes.

## Manifest and provenance

The manifest requires these fields.

| Field | Required value or fields |
| --- | --- |
| `version` | `1` |
| `kind` | `"illustrative"` |
| `files` | Four objects, one for each body after the manifest, in container order. Each has `path`, `bytes`, and `sha256`. |
| `provenance` | `runId`, `revisionId`, `definitionId`, `snapshotId`, `definitionVersion`, `snapshotVersion`, `evaluatorVersion`, `streamId`, `streamVersion`, `roundVersion`. The five versions are independently `1`. The stream ID is `"fixture"`. |
| `evidence` | `roundCount`, `eventCount`, `totalWeight`, `hitWeight`, `weightedReturn`. |

Definition and snapshot IDs and versions must agree with the decoded snapshot. Round IDs are unique in the pool and every event record must point back to the same snapshot. The fixture stream identity names hand-written inputs. Its seeds are distinct example identifiers. The manifest records a revision ID and run ID. Writer verification will compare these claims with trusted provenance.

## Pool, targets and events

Each pool record carries `roundId`, `seed`, `weight`, and `return`. The pool has 1 to 100,000 records, unique seeds and round IDs, and strictly positive weights. Weight divided by the sum of weights gives exact probability. For a given return, group all weights of rounds with that return. Sum weights for nonzero returns to get `hitWeight`. Sum weight times return to get `weightedReturn`. Divide those two totals separately by `totalWeight` to get the hit rate and mean gross return in millionths of the wager. The reader derives these quantities and compares the manifest's counts and totals.

The target section requires `version: 1`, `kind: "illustrative"`, and `payouts`. Each element of `payouts` contains `return` and `weight`, with returns in strictly ascending numeric order. This example binds the target rows to the illustrative pool distribution. The next slice owns the frozen allocation schema, required tolerances, and checks against the trusted run.

Each event record is a [Foundation Lines round](../contract/tests/fixtures/README.md), in the same order as its matching pool record. For v1 the definition allows 1 to 256 symbols, five nonempty strips with at most 8,192 stops each, at most 243 lines, and at most 1,280 paytable entries. The reader checks unique IDs, mode paths, grid and win references, award credits in recorded win order, and the running sum of the award ledger. It also checks the round's gross return against the pool. To render, display the recorded columns and apply the recorded credits. Determining which wins should have been emitted and replaying random draws are release-gate responsibilities.

The golden archive contains the unmodified snapshot and round values from the Foundation vectors, encoded as canonical JSON. Its added pool inputs are weights 1 and 3 and example seeds 0 and 1. `read_package` can also be called directly with any Rust `Read` implementation, as shown in the [integration tests](tests/suite/consumer.rs).
