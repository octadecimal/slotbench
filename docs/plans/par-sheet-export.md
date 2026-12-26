# Human-readable PAR sheet export

**Status:** complete
**Area:** Emotiona

Completed on Dec 18, 2026. Built on the merged `Evaluator 8` (`emotiona-composed-math`) foundation to deliver deterministic, human-readable PAR sheets in Markdown, CSV, and print-ready HTML/PDF for any Emotiona game draft, retained Generation run, or exported consumer archive. All four slices merged on Dec 18, 2026 (#359, #373, #383, and #393).

[Planning index](../plans.md) · [Studio export and verification](studio-export.md) · [Per-mode overrides and composable Free Spins × Grid Effects](composable-modes-and-effects.md) · [Mathematics and execution](../emotiona/studio-design/math.md)

**Goal** Designers, studios, clients, and compliance reviewers can inspect a complete, mathematically authoritative PAR sheet inside Studio Export and export deterministic **Markdown (`.md`)**, **CSV (`.csv`)**, and **print-ready HTML (`.html`) / Print-to-PDF** documents for both unverified math drafts and verified Generation runs across all evaluators (`v1`, `v3`–`v8`).

## Why

1. **Consumer archives are machine-only:** [crates/emotiona-export](../../libs/emotiona/export/src/lib.rs) produces verified USTAR `.tar` bundles for downstream runtimes, and `examples/inspect.rs` prints only basic totals. Reviewers and clients have no human-readable math specification showing reels, paytables, feature rules, tail odds, and RTP attribution in one authoritative document.
2. **Composable `Evaluator 8` games need unified multi-mode documentation:** With [composable-modes-and-effects](composable-modes-and-effects.md) complete, a single game can combine Base Game, Free Spins, Grid Effects, irregular layouts, and Hold & Spin with per-mode overrides and inheritance. Documenting those modes manually drifts out of sync with `mathHash`.
3. **Exact distribution math currently lives only in the browser:** [apps/studio/src/analysis/report.ts](../../apps/emotiona/studio/src/analysis/report.ts) computes exact rational variance, standard deviation, CV, skewness, quantiles, and payout bands in TypeScript, leaving Rust exports and CLI inspection without reusable exact statistics or classic PAR Volatility Index (`1.96 × SD`) and tail-odds tables.
4. **Drafts have no pre-generation spec export:** Teams often review a game's symbol math, reel weights, paytable, feature rules, and exact single-spin enumeration before running a full Generation job, yet Export currently gates everything behind a retained Generation run.

## Decisions

1. **Merge policy (owner, Dec 18, 2026):** All slices in this plan use `- **Merge:** on green` once authorized and CI passes on the current PR head.
2. **Independent reviews (owner, Dec 18, 2026; updated Dec 18, 2026):** Originally directed Claude Opus (`claude-opus-5-5` on `providerInstanceId: "antigravity"`, `thought_level: "high"`). After Antigravity third-party quota exhaustion for `claude-opus-5-5`, the owner authorized fresh-context `gemini-4-neon` (`thought_level: "high"`, `providerInstanceId: "antigravity"`, disclosed as same-provider review rather than cross-provider) for plan and implementation slice reviews.
3. **Cleanest design without backwards-compatibility shims (owner, Dec 18, 2026):** Prefer clean, canonical Rust-authoritative schemas and APIs without legacy shims, while keeping existing verified `.tar` consumer archive wire formats (`v2`–`v8`) and `read_run_package` verification intact.
4. **Parallel-work boundary with Showcase Starters #9 (Dec 18, 2026):** Keep edits strictly within `crates/emotiona-contract` (read-only inspection accessors), `crates/emotiona-export`, `crates/emotiona-api`, `apps/studio/src/export/`, minimal optional `gameTitle` plumbing in `apps/studio/src/studio-preview/{registry.ts,shell.tsx}`, `apps/studio/src/tour-v1/catalog.ts`, and `apps/studio/e2e/studio-par-sheet.spec.ts`. Never touch `apps/studio/src/studio-preview/production.ts` or starter fixture files.

## Architecture and shared contracts

- **Single Rust source of truth:** `crates/emotiona-export/src/par_sheet/` owns the canonical `ParSheet` IR (`schemaVersion: 1`), exact rational statistics (`num-bigint`, `num-rational`, `num-traits` added to `crates/emotiona-export/Cargo.toml` from existing `Cargo.lock` entries — zero new external crates), and all three renderers (`markdown.rs`, `csv.rs`, `html.rs`). Studio never duplicates PAR math or document formatting in TypeScript.
- **Byte-for-byte determinism:** Canonical `ParSheet` payloads and rendered `.md`/`.csv`/`.html` outputs omit wall-clock timestamps, default `includeReelStrips: false` and `includePayoutLedger: false` unconditionally, and use deterministic map ordering (`BTreeMap`), so identical inputs yield identical bytes and strong SHA-256 `ETag` digests across calls, machines, and golden tests.
- **Three document scopes:** `draft-spec` (snapshot only, optional exact natural enumeration), `verified-run` (all mandatory checks and seed diversity minima met), and `development-run` (complete math and deterministic replay with disclosed distinct-seed shortfalls).
- **Zero-script CSP-safe HTML & Print-to-PDF:** Server-rendered HTML contains zero `<script>` tags, strict HTML escaping, an embedded `<meta http-equiv="Content-Security-Policy" ...>` tag, and embedded print CSS (`@page`, `@media print`, `tabular-nums`, repeating `<thead>`, `break-inside: avoid`), printing via an off-screen `blob:` `<iframe>` in Studio without popups, `dangerouslySetInnerHTML`, or server-side headless browsers.

## Slices

### Slice 1: `ParSheet` canonical IR, exact rational statistics, and `v1`, `v3`–`v8` extraction

- **Status:** merged in #359
- **Merge:** on green
- **Depends on:** composable-modes-and-effects/9

Exposed read-only inspection accessors across `emotiona-contract` and `RunPackage` (without changing `.tar` archive bytes), and added `emotiona_export::par_sheet` with the deterministic `schemaVersion: 1` `ParSheet` IR, exact common-denominator rational `DistributionSummary` statistics, uniform `v1`/`v3`–`v8` per-mode extraction, Natural/Planned/Pool/Breakdown/Verification sections, and `from_snapshot`, `from_run`, and `from_run_package` builders.

Rules:

- Build all PAR sheet views, renderers, CLI output, and HTTP API responses directly from `emotiona_export::par_sheet::ParSheet` (`from_snapshot`, `from_run`, or `from_run_package`) rather than recomputing PAR statistics or decoding snapshots elsewhere.
- Keep `ParSheetOptions::default()` (`include_reel_strips: false`, `include_payout_ledger: false`) as the unconditional default, omit wall-clock timestamps, and preserve `BTreeMap` deterministic ordering across all renderers and serializers.
- Treat `Option` metrics (`volatility_index`, `standard_deviation`, `coefficient_of_variation`, `skewness`, `quantiles`, `cap_frequency`, `TailOdd.one_in`, `FeaturePerformance.one_in`, `FeaturePerformance.avg_win_per_entry`, and `NaturalDistribution::Enumerated` vs. non-enumerated variants) as absent rather than coercing them to zero; `ReelStripMatrix.total_cycle` and `NaturalDistribution` combination counts are decimal strings to avoid `u64` and JS precision overflow.
- Keep `.tar` consumer archive wire formats untouched; `RunPackage` exposes the already-verified `snapshot`, `allocation`, and `settings` in memory and `ParSheet::from_run_package` delegates directly to `ParSheet::from_run`.

### Slice 2: Deterministic Markdown, CSV, and print-ready HTML renderers + CLI inspection

- **Status:** merged in #373
- **Merge:** on green
- **Depends on:** Slice 1

Added streaming `io::Write` renderers (`write_markdown`/`render_markdown`, `write_csv`/`render_csv`, `write_html`/`render_html`) in `emotiona_export::par_sheet` covering every `ParSheet` section with strict Markdown/HTML escaping, zero-script `<meta>` CSP and print-ready CSS (`@page`, `@media print`, `tabular-nums`), RFC-4180 CSV formula neutralization, and `--par-sheet [markdown|csv|html|json]` CLI inspection on `examples/inspect.rs`.

Rules:

- Stream Markdown, CSV, and HTML HTTP responses in Slice 3 directly through `emotiona_export::par_sheet::{write_markdown, write_csv, write_html}` into a bounded `io::Write` cap rather than buffering unbounded strings first.
- Keep HTML documents strictly zero-script with the embedded `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'">` (omitting `frame-ancestors` in `<meta>` while Slice 3 adds `frame-ancestors 'self'` in the HTTP CSP header).
- Preserve typed text-cell formula neutralization in CSV (prefixing `'` on leading or whitespace-prefixed `=`, `+`, `-`, `@`, `\t`, `\r`, `\n`, or control characters while leaving signed numeric cells uncorrupted) and `"—"` for absent `Option` metrics in Markdown and HTML.
- Keep `examples/inspect.rs` backwards-compatible with `<v1.tar> [round-id]` and `--run <tar> [ordinal]`; `--par-sheet` defaults to Markdown and `ParSheetOptions::default()`.

### Slice 3: Authenticated Run and Draft PAR sheet HTTP API endpoints

- **Status:** merged in #383
- **Merge:** on green
- **Depends on:** Slice 2

Added authenticated `POST /api/generation/jobs/{id}/par-sheet` (verified/development retained runs with replay-lease, digest, `result_report`, and visibility-checked saved-game title resolution) and `POST /api/studio/par-sheet` (`v1`, `v3`–`v8` `DraftSpec` math specifications) serving deterministic `json`, `markdown`, `csv`, and `html` PAR sheets streamed through a shared `8 MiB` bounded writer with strong SHA-256 `ETag` and security headers.

Rules:

- `POST /api/generation/jobs/{id}/par-sheet` (`4096`-byte body cap) accepts `{ owner, inputDigest, resultDigest, format, title?, includeReelStrips?, includePayoutLedger?, disposition? }` (`camelCase`, `deny_unknown_fields`, `includeReelStrips`/`includePayoutLedger` default `false`, `title <= 160` chars), resolves the authoritative saved-game title exclusively through `source_game_id` + `games::store::read::accessible_game` (falling back to sanitized request `title`, snapshot presentation label, or `definitionId`), and returns `401 unauthenticated`, `400 invalid_job_input`, `404 job_not_found`, `409 job_owner_changed` / `job_conflict` (stale digests), `413 job_capacity` (`input_bytes`), `422 package_verification_failed`, `422 par_sheet_too_large`, or `429 job_capacity`.
- `POST /api/studio/par-sheet` (`1 MiB + 64 KiB` body cap via `handle_with_limit`, registered before `/api/{*path}` behind `auth::http::guard`) accepts `{ draft, format, title?, cap?, enumerationLimit?, includeReelStrips?, includePayoutLedger?, disposition? }` (`cap` as positive decimal `Amount` string in millionths of the wager or `null`, `enumerationLimit` in `1..=10_000` defaulting to `10_000`, `title <= 160` chars), and returns `401 unauthenticated`, `400 malformed_json`, `413 request_too_large`, `422 invalid_par_sheet_request` / `invalid_par_sheet_title` / `invalid_par_sheet_cap` / `invalid_enumeration_limit` / `invalid_par_sheet_draft` / `unsupported_par_sheet_evaluator` / `par_sheet_enumeration_overflow` / `par_sheet_too_large`, or `503 service_busy`.
- Both endpoints emit `Content-Type` (`application/json`, `text/markdown; charset=utf-8`, `text/csv; charset=utf-8`, or `text/html; charset=utf-8`), `Cache-Control: private, no-store, no-transform`, `X-Content-Type-Options: nosniff`, strong quoted SHA-256 `ETag: "<64-lowercase-hex>"` over the exact response bytes, safe ASCII-slug `Content-Disposition: <inline|attachment>; filename="<slug>-par-sheet.<ext>"` (defaulting to `inline` for `json` and `attachment` for `markdown`/`csv`/`html`), and `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'` on `format: "html"` only.
- Enforce the `8 MiB` (`MAX_RESPONSE_BYTES`) output cap incrementally via a bounded `io::Write` across `serde_json::to_writer`, `write_markdown`, `write_csv`, and `write_html`, mapping overflows to `422 par_sheet_too_large` rather than `500 response_too_large`.

### Slice 4: Studio Export PAR sheet preview, format downloads, Print/PDF flow, and E2E

- **Status:** merged in #393
- **Merge:** on green
- **Depends on:** Slice 3

Added the trust-boundary PAR sheet client (`par-sheet-client.ts`), compact multi-section `ParSheetWorkspace` view (`par-sheet-view.tsx`) and dedicated `<StageInspector title="PAR sheet export">` right rail in Studio Export, optional `gameTitle` plumbing through `EditorProps`, `[data-tour="export-tab-par-sheet"]` registration, and unit + Playwright desktop/phone E2E coverage for both unverified Draft Math Specs and verified `v8` Runs.

Rules:

- Validate every `ParSheet` JSON response at the trust boundary (`readParSheet`) and verify the strong quoted SHA-256 `ETag` over exact response bytes before triggering `.md`/`.csv`/`.html` downloads, clipboard Markdown copy, or Print / Save PDF; surface `422 par_sheet_too_large` inline with guidance to disable `Full reel strips` or `Exact payout ledger`.
- Keep `"Readiness"` as the default landing tab in Export for both `run === null` and retained runs, clamp run-only tabs (`Package`, `Round replay`) back to `"Readiness"` when `run` becomes `null`, preserve `"PAR sheet"` across `null <-> run` selection changes, and keep `<DraftNotice>` mounted on Run PAR sheets.
- Print verified zero-script HTML via a temporary off-screen `blob:` `<iframe>` (`position: fixed; width: 0; height: 0; border: 0; opacity: 0; pointer-events: none; aria-hidden="true"`, without `display: none`, `hidden`, or restrictive `sandbox`) invoking `contentWindow.print()` only after `iframe.onload` and cleaning up + revoking the `blob:` URL on `afterprint`, abort/unmount, or fallback timeout.
- Render absent `Option` metrics as `"—"` rather than coercing to `0`, keep `includeReelStrips` and `includePayoutLedger` defaulting to `false`, and preserve zero unintended desktop scroll (`1440×800`) and phone `>= 44px` touch targets with zero horizontal overflow (`390×844`).

## Considered and set aside

- **Server-side headless Chromium PDF generation:** Rejected because it adds heavy runtime dependencies and sandbox/memory attack surface on the VPS, whereas deterministic zero-script print-ready HTML paired with browser Print-to-PDF (`@page` + off-screen `blob:` `<iframe>`) delivers crisp vector PDFs with zero server bloat.
- **Client-side TypeScript PAR sheet calculation and formatting:** Rejected because duplicating exact rational math, `v1`, `v3`–`v8` snapshot decoding, and three renderers in TypeScript risks drift against Rust `mathHash` and breaks CLI/API parity.
- **Bundling rendered PAR sheets inside existing `.tar` archive manifests:** Set aside to avoid bumping or complicating verified consumer archive versions (`v2`–`v8`); PAR sheets are derived on demand from verified runs or reopened `.tar` archives instead.

## Risks

- **Exact rational denominator blow-up on large pools or irregular weights:** Mitigated in Slice 1 by computing moments over a single common denominator `D` (matching `analysis/report.ts`) and converting high-bit ratios to normalized floating/decimal representations via leading-53-bit scaling rather than full decimal expansion.
- **HTML XSS or spreadsheet CSV formula injection from user-authored titles, symbol IDs, or labels:** Mitigated in Slice 2 with strict HTML entity escaping plus zero-script `<meta>` and HTTP CSP (`default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`) and RFC-4180 CSV formula neutralization across all free-text and identifier cells, verified by dedicated adversarial tests.
- **Cross-account title leakage via `game_id` / `revision.game_id`:** Mitigated in Slice 3 by querying `games::store::read::accessible_game` under the authenticated account's visibility rules before using a stored title.
- **Response size spikes when full reel strips and large payout ledgers are enabled:** Mitigated by defaulting `includeReelStrips` and `includePayoutLedger` to `false`, enforcing `MAX_RESPONSE_BYTES` (`8 MiB`) incrementally via a bounded writer with a 4xx `par_sheet_too_large` error, and surfacing clear inline messaging in Studio.
- **Tour or desktop layout regressions in Export:** Mitigated in Slice 4 by registering `export-tab-par-sheet` in `tour-v1/catalog.ts`, keeping `Readiness` as the default tab (clamping run-only tabs when `run === null`), isolating collapsible appendices behind `<details>`, and running `studio-tour.spec.ts` and `studio-feature-export.spec.ts` alongside the new E2E spec.
