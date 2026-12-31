//! Determinism, security, cross-evaluator golden/structural, and streaming tests
//! for the Markdown, CSV, and print-ready HTML PAR sheet renderers.

use std::io::{self, Write};

use emotiona_contract::{
    Amount, Share,
    feasibility::{DiversityMinima, ExactTarget, PlanInput},
    generation::{Generation, RetentionPolicy, Settings},
    resolution::resolve_lines,
};
use serde_json::json;

use super::{
    HTML_META_CSP, HTML_META_CSP_WITH_IMAGES, ParSheet, ParSheetOptions, ParSheetScope,
    TagContribution, render_csv, render_html, render_markdown, write_csv, write_html,
    write_markdown,
};

fn share(n: u64, d: u64) -> Share {
    Share::new(n, d).unwrap()
}

/// Strict RFC-4180 CSV parser used to verify structural validity and cell values.
/// Enforces `\r\n` line endings (never bare `\n` or `\r` outside quoted fields).
fn parse_rfc4180_csv(input: &str) -> Vec<Vec<String>> {
    let bytes = input.as_bytes();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut i = 0;

    while i < bytes.len() {
        let mut field = String::new();
        if bytes[i] == b'"' {
            i += 1;
            let mut closed = false;
            while i < bytes.len() {
                if bytes[i] == b'"' {
                    if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                        field.push('"');
                        i += 2;
                    } else {
                        i += 1;
                        closed = true;
                        break;
                    }
                } else {
                    let ch = input[i..].chars().next().unwrap();
                    field.push(ch);
                    i += ch.len_utf8();
                }
            }
            assert!(closed, "unterminated quoted CSV field near byte {i}");
        } else {
            while i < bytes.len() && bytes[i] != b',' && bytes[i] != b'\r' && bytes[i] != b'\n' {
                assert_ne!(
                    bytes[i], b'"',
                    "unescaped quote inside unquoted CSV field near byte {i}"
                );
                let ch = input[i..].chars().next().unwrap();
                field.push(ch);
                i += ch.len_utf8();
            }
        }
        row.push(field);

        if i < bytes.len() && bytes[i] == b',' {
            i += 1;
            if i == bytes.len() {
                row.push(String::new());
            }
        } else if i < bytes.len() && bytes[i] == b'\r' {
            assert!(
                i + 1 < bytes.len() && bytes[i + 1] == b'\n',
                "bare CR without LF in CSV near byte {i}"
            );
            i += 2;
            rows.push(std::mem::take(&mut row));
        } else if i < bytes.len() && bytes[i] == b'\n' {
            panic!("bare LF without CR in RFC-4180 CSV near byte {i}");
        } else {
            panic!("CSV output must terminate with CRLF");
        }
    }
    assert!(row.is_empty());
    rows
}

fn find_csv_section<'a>(
    rows: &'a [Vec<String>],
    marker: &str,
) -> (&'a [String], &'a [Vec<String>]) {
    let start = rows
        .iter()
        .position(|r| r.len() == 1 && r[0] == marker)
        .unwrap_or_else(|| panic!("missing CSV section {marker}"));
    let header = &rows[start + 1];
    let mut end = start + 2;
    while end < rows.len() && !(rows[end].len() == 1 && rows[end][0].is_empty()) {
        assert_eq!(
            rows[end].len(),
            header.len(),
            "column count mismatch in CSV section {marker} row {end}: {:?}",
            rows[end]
        );
        end += 1;
    }
    (header.as_slice(), &rows[start + 2..end])
}

/// Count unescaped `|` delimiters on a Markdown table line.
fn count_unescaped_pipes(line: &str) -> usize {
    let mut count = 0;
    let mut escaped = false;
    for ch in line.chars() {
        if escaped {
            escaped = false;
        } else if ch == '\\' {
            escaped = true;
        } else if ch == '|' {
            count += 1;
        }
    }
    count
}

fn assert_markdown_tables_well_formed(md: &str) {
    let mut expected_pipes: Option<usize> = None;
    for (idx, line) in md.lines().enumerate() {
        assert!(
            !line.chars().any(char::is_control),
            "control character leaked into Markdown line {}: {:?}",
            idx + 1,
            line
        );
        if line.starts_with('|') {
            assert!(
                line.ends_with('|'),
                "Markdown table line {} missing trailing pipe: {}",
                idx + 1,
                line
            );
            let pipes = count_unescaped_pipes(line);
            match expected_pipes {
                None => expected_pipes = Some(pipes),
                Some(exp) => assert_eq!(
                    pipes,
                    exp,
                    "Markdown table pipe count mismatch on line {}: {}",
                    idx + 1,
                    line
                ),
            }
        } else {
            expected_pipes = None;
        }
    }
}

fn build_v1_sheet(options: ParSheetOptions, cap: Option<Amount>) -> ParSheet {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "hand-v1",
        "modeId": "base",
        "presentation": { "label": "Hand Calc V1", "layout": "5x3" },
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "C", "D"],
            "strips": [["A", "B", "C", "D"], ["A"], ["A"], ["A"], ["A"]],
            "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
            "awards": [
                { "symbolId": "B", "count": 1, "amount": ["0.5"], "quantize": "exact" },
                { "symbolId": "C", "count": 1, "amount": ["1.0"], "quantize": "exact" },
                { "symbolId": "D", "count": 1, "amount": ["4.0"], "quantize": "exact" }
            ]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    ParSheet::from_snapshot(&snapshot, None, cap, 100, options).unwrap()
}

fn build_v6_sheet() -> ParSheet {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 6,
        "streamVersion": 1,
        "id": "v6-topology",
        "modeId": "base",
        "modes": [{
            "id": "base",
            "symbols": ["A", "B", "W"],
            "strips": [["A", "B"], ["A", "W"], ["A"], ["B"], ["B"]],
            "lines": [],
            "awards": []
        }],
        "winRules": {
            "between": "sum",
            "stack": "product",
            "wilds": [{ "symbolId": "W", "excludes": [], "ownPay": false }],
            "multipliers": [{ "symbolId": "W", "factor": 2, "scope": "match" }],
            "layout": {
                "heights": [2, 3, 2, 3, 2],
                "inactive": [[1, 2]]
            },
            "rules": [
                {
                    "id": "ways-a",
                    "kind": "ways",
                    "direction": "left-to-right",
                    "minimum": 3,
                    "priority": 20,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["A"],
                    "awards": [{ "count": 3, "amount": "1000000" }]
                },
                {
                    "id": "cluster-b",
                    "kind": "cluster",
                    "direction": "left-to-right",
                    "minimum": 4,
                    "priority": 10,
                    "exclusive": false,
                    "overlap": true,
                    "within": "sum",
                    "symbols": ["B"],
                    "awards": [{ "count": 4, "amount": "2000000" }],
                    "adjacency": "orthogonal"
                }
            ]
        }
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    ParSheet::from_snapshot(
        &snapshot,
        Some("Ways & Cluster V6"),
        None,
        100,
        ParSheetOptions::default(),
    )
    .unwrap()
}

fn build_v8_run_sheet(options: ParSheetOptions) -> ParSheet {
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "v8-composed-par",
        "modeId": "base",
        "dimensions": { "reels": 4, "rows": 2 },
        "modes": [
            {
                "id": "base",
                "symbols": ["A", "B", "COIN", "S"],
                "independentWeights": [["A", 25], ["B", 20], ["COIN", 30], ["S", 25]],
                "lines": [{ "id": "top", "rows": [0, 0, 0, 0] }],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["1.0"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["0.5"], "quantize": "exact" }
                ],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [{
                        "id": "lines",
                        "kind": "line",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "highest-per-path",
                        "symbols": [],
                        "awards": []
                    }]
                },
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 2,
                    "refill": [["A", 1], ["B", 1]],
                    "actions": [{
                        "id": "base-collect",
                        "kind": "collect",
                        "select": { "kind": "symbol", "id": "COIN" },
                        "values": [["500000", 1], ["1500000", 3]]
                    }]
                }
            },
            {
                "id": "free-spins",
                "parent": "base",
                "independentWeights": [["A", 40], ["B", 20], ["S", 40]],
                "awards": [
                    { "symbolId": "A", "count": 3, "amount": ["2.0"], "quantize": "exact" },
                    { "symbolId": "B", "count": 3, "amount": ["1.0"], "quantize": "exact" }
                ],
                "gridEffects": null
            },
            {
                "id": "hold-spin",
                "parent": "base",
                "independentWeights": [["A", 40], ["COIN", 60]],
                "gridEffects": {
                    "repeat": "none",
                    "limit": 0,
                    "actions": [{
                        "id": "lock-coin",
                        "kind": "lock",
                        "select": { "kind": "symbol", "id": "COIN" },
                        "values": [["1000000", 2], ["5000000", 1]],
                        "scope": "feature"
                    }]
                }
            }
        ],
        "features": [
            {
                "modeId": "free-spins",
                "priority": 20,
                "trigger": {
                    "symbolId": "S",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 2,
                    "retriggerThreshold": 3,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 2,
                        "increment": 1,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            },
            {
                "modeId": "hold-spin",
                "priority": 10,
                "trigger": {
                    "symbolId": "COIN",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "reset",
                    "initialSpins": 2,
                    "carryTriggerHolds": true,
                    "fullGridBonus": "25000000",
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            }
        ]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();

    let cap = Amount(500_000_000);
    let settings = Settings {
        seed_prefix: [7; 24],
        seed_budget: 64,
        evidence_seeds: 32,
        enumeration_limit: 100,
        max_retained: 64,
        retention_policy: RetentionPolicy::PerBucket,
    };
    let mut observed = std::collections::BTreeSet::new();
    for i in 0..32_u32 {
        let mut seed = [0_u8; 32];
        seed[..24].copy_from_slice(&settings.seed_prefix);
        seed[24..].copy_from_slice(&u64::from(i).to_be_bytes());
        let round = emotiona_contract::round::play_resolved_round(
            &snapshot,
            seed,
            snapshot.default_rules(Some(cap)),
        )
        .unwrap();
        if let Some(p) = round.allocation_payout() {
            observed.insert(p);
        }
    }
    let count = observed.len() as u64;
    let plan = PlanInput {
        cap,
        hit_rate: None,
        rtp: None,
        exacts: observed
            .iter()
            .map(|&payout| ExactTarget {
                payout,
                probability: share(1, count),
                minima: DiversityMinima::default(),
            })
            .collect(),
        ranges: vec![],
    };
    let run = Generation::prepare(&snapshot, &plan, settings).unwrap();
    let mut discovery = run.start();
    run.scan(&mut discovery, 0..64).unwrap();
    ParSheet::from_run(
        &snapshot,
        &run,
        &discovery,
        Some("Composed V8 Run"),
        None,
        options,
    )
    .unwrap()
}

#[test]
fn byte_for_byte_determinism_across_v1_v6_and_v8() {
    let sheets = [
        build_v1_sheet(ParSheetOptions::default(), None),
        build_v1_sheet(
            ParSheetOptions {
                include_reel_strips: true,
                include_payout_ledger: true,
                include_visual_kit: false,
            },
            Some(Amount(4_000_000)),
        ),
        build_v6_sheet(),
        build_v8_run_sheet(ParSheetOptions::default()),
    ];

    for sheet in &sheets {
        let md1 = render_markdown(sheet);
        let md2 = render_markdown(sheet);
        assert_eq!(md1.as_bytes(), md2.as_bytes(), "Markdown not deterministic");
        assert_markdown_tables_well_formed(&md1);

        let csv1 = render_csv(sheet);
        let csv2 = render_csv(sheet);
        assert_eq!(csv1.as_bytes(), csv2.as_bytes(), "CSV not deterministic");
        let parsed = parse_rfc4180_csv(&csv1);
        assert!(!parsed.is_empty());

        let html1 = render_html(sheet);
        let html2 = render_html(sheet);
        assert_eq!(html1.as_bytes(), html2.as_bytes(), "HTML not deterministic");
        assert!(html1.starts_with("<!DOCTYPE html>"));
        assert!(html1.contains(HTML_META_CSP));
        assert!(!html1.to_ascii_lowercase().contains("<script"));
    }
}

#[test]
fn html_escapes_xss_payloads_and_embeds_exact_csp_meta() {
    let mut sheet = build_v8_run_sheet(ParSheetOptions::default());
    let xss_title =
        r#"<script>alert("xss")</script> & 'onload'="alert(1)" <img src=x onerror=alert(2)>"#;
    sheet.metadata.title = xss_title.to_owned();
    sheet.metadata.definition_id = "<svg/onload=alert(3)>".to_owned();
    sheet.metadata.cap_multiple = Some("<script>alert(1)</script>".to_owned());
    sheet.modes[0].mode_id = "base\" onclick=\"alert(4)".to_owned();
    sheet.modes[0].paytable[0].symbol_id = "<script>S</script>".to_owned();
    if let Some(bd) = &mut sheet.breakdown {
        bd.tags.push(TagContribution {
            tag: "<b>tag'&\"</b>".to_owned(),
            rtp: share(1, 10),
            share_of_rtp: Some(share(1, 5)),
        });
    }
    if let Some(ver) = &mut sheet.verification {
        ver.blocking_reasons
            .push("<script>evil()</script>".to_owned());
    }

    let html = render_html(&sheet);
    assert!(!html.to_ascii_lowercase().contains("<script"));

    // Exact CSP meta tag in <head>, without frame-ancestors
    let expected_meta =
        format!("<meta http-equiv=\"Content-Security-Policy\" content=\"{HTML_META_CSP}\">");
    let head_end = html.find("</head>").expect("missing </head>");
    assert!(html[..head_end].contains(&expected_meta));
    assert!(!html[..head_end].contains("frame-ancestors"));

    // Parse every HTML tag in the document and verify zero <script>, zero <img>/<svg>,
    // zero inline event handlers (`on*`), and zero `javascript:` attributes.
    let mut rest = html.as_str();
    while let Some(open) = rest.find('<') {
        rest = &rest[open + 1..];
        let close = rest.find('>').expect("unclosed HTML tag");
        let tag = rest[..close].to_ascii_lowercase();
        assert!(!tag.starts_with("script"), "found script tag: <{tag}>");
        assert!(!tag.starts_with("img"), "found injected img tag: <{tag}>");
        assert!(!tag.starts_with("svg"), "found injected svg tag: <{tag}>");
        assert!(!tag.contains("onload="), "found onload attribute: <{tag}>");
        assert!(
            !tag.contains("onerror="),
            "found onerror attribute: <{tag}>"
        );
        assert!(
            !tag.contains("onclick="),
            "found onclick attribute: <{tag}>"
        );
        assert!(
            !tag.contains("javascript:"),
            "found javascript: URI in tag: <{tag}>"
        );
        rest = &rest[close + 1..];
    }

    // Escaped content is visibly preserved as literal text
    assert!(html.contains("&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;"));
    assert!(html.contains("&lt;img src=x onerror=alert(2)&gt;"));
    assert!(html.contains("&#39;onload&#39;=&quot;alert(1)&quot;"));
    assert!(html.contains("&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert!(html.contains("&lt;b&gt;tag&#39;&amp;&quot;&lt;/b&gt;"));

    // Print CSS & typography essentials
    assert!(html.contains("@page"));
    assert!(html.contains("@media print"));
    assert!(html.contains("thead { display: table-header-group; }"));
    assert!(html.contains("break-inside: avoid;"));
    assert!(html.contains("font-variant-numeric: tabular-nums;"));
    assert!(!html.contains("position: running("));
    assert!(html.contains("mathHash:"));
    assert!(html.contains("runHash:"));
}

#[test]
fn csv_neutralizes_formulas_and_preserves_signed_numeric_cells() {
    // Construct a game with valid_id-legal leading-minus identifiers AND negative skewness:
    // Reel 0: [A, B, B, B] (len 4) -> middle row gives 0x (1/4) and 2x (3/4).
    // Mean = 1.5, third central moment is negative -> skewness = -2/sqrt(3) ≈ -1.154701!
    let draft = json!({
        "version": 1,
        "evaluatorVersion": 1,
        "streamVersion": 1,
        "id": "-neg-skew-game",
        "modeId": "-base-mode",
        "modes": [{
            "id": "-base-mode",
            "symbols": ["-zero", "-win"],
            "strips": [["-zero", "-win", "-win", "-win"], ["-zero"], ["-zero"], ["-zero"], ["-zero"]],
            "lines": [{ "id": "-mid-line", "rows": [1, 1, 1, 1, 1] }],
            "awards": [
                { "symbolId": "-win", "count": 1, "amount": ["2.0"], "quantize": "exact" }
            ]
        }]
    });
    let snapshot = resolve_lines(&draft.to_string()).unwrap();
    let mut sheet = ParSheet::from_snapshot(
        &snapshot,
        Some("raw"),
        Some(Amount(2_000_000)),
        100,
        ParSheetOptions {
            include_reel_strips: true,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
    )
    .unwrap();
    // Bypass `from_snapshot` title trimming to verify the CSV renderer itself neutralizes
    // leading spaces + tab + formula char.
    sheet.metadata.title = "   \t=CMD|' /C calc'!A0".to_owned();

    // Also test comma + quote + newline + Unicode whitespace + control/formula payloads
    sheet.metadata.provenance = Some(super::ParSheetProvenance {
        run_id: Some("\u{00A0}\x00=1+1".to_owned()),
        revision_id: Some("\u{00A0}\tfoo".to_owned()),
        input_digest: Some("@IMPORT(\"http://evil\")".to_owned()),
        result_digest: Some("Title, \"Quoted\"".to_owned()),
    });
    sheet.metadata.plan_hash = Some("=SUM(A1:A5)".to_owned());
    sheet.metadata.run_hash = Some(" \n+1+1".to_owned());

    let csv = render_csv(&sheet);
    let rows = parse_rfc4180_csv(&csv);

    // 1. Metadata text cells are neutralized
    let (_, meta) = find_csv_section(&rows, "[METADATA]");
    let meta_val = |k: &str| {
        meta.iter()
            .find(|r| r[0] == k)
            .map(|r| r[1].as_str())
            .unwrap_or_else(|| panic!("missing metadata key {k}"))
    };
    assert_eq!(meta_val("title"), "'   \t=CMD|' /C calc'!A0");
    assert_eq!(meta_val("definition_id"), "'-neg-skew-game");
    assert_eq!(meta_val("base_mode_id"), "'-base-mode");
    assert_eq!(meta_val("plan_hash"), "'=SUM(A1:A5)");
    assert_eq!(meta_val("run_hash"), "' \n+1+1");
    assert_eq!(meta_val("run_id"), "'\u{00A0}\x00=1+1");
    assert_eq!(meta_val("revision_id"), "'\u{00A0}\tfoo");
    assert_eq!(meta_val("input_digest"), "'@IMPORT(\"http://evil\")");
    assert_eq!(meta_val("result_digest"), "Title, \"Quoted\"");

    // 2. Leading-minus identifiers in mode/reel/paytable/payline/ordered-strip tables are neutralized
    let (_, modes) = find_csv_section(&rows, "[MODES]");
    assert_eq!(modes[0][0], "'-base-mode");

    let (_, paylines) = find_csv_section(&rows, "[MODE_PAYLINES]");
    assert_eq!(paylines[0][0], "'-base-mode");
    assert_eq!(paylines[0][1], "'-mid-line");

    let (_, strips) = find_csv_section(&rows, "[ORDERED_REEL_STRIPS]");
    assert_eq!(strips[0][0], "'-base-mode");
    assert_eq!(strips[0][3], "'-zero");
    assert_eq!(strips[1][3], "'-win");

    // 3. Negative skewness numeric cell is UNCORRUPTED (starts with '-', NOT "'-")
    let (dist_hdr, dist_rows) = find_csv_section(&rows, "[DISTRIBUTIONS]");
    let skew_idx = dist_hdr.iter().position(|h| h == "skewness").unwrap();
    let skew_val = &dist_rows[0][skew_idx];
    assert!(
        skew_val.starts_with('-'),
        "expected negative numeric skewness without leading apostrophe, got {skew_val:?}"
    );
    let parsed_skew: f64 = skew_val
        .parse()
        .expect("skewness must parse cleanly as f64");
    assert!((parsed_skew - (-2.0 / 3.0_f64.sqrt())).abs() < 1e-5);
}

#[test]
fn markdown_escapes_pipes_newlines_and_controls_in_all_untrusted_fields() {
    let mut sheet = build_v1_sheet(ParSheetOptions::default(), None);
    sheet.metadata.title = "Title | Pipe\n## Injected\r\n`tick` <script>\x00\x07\x7F".to_owned();
    sheet.modes[0].mode_id = "base|mode\nline2".to_owned();
    sheet.modes[0].lines[0].id = "mid|line\t1".to_owned();

    let md = render_markdown(&sheet);
    assert_markdown_tables_well_formed(&md);
    assert!(md.starts_with("# PAR Sheet: Title \\| Pipe ## Injected \\`tick\\` &lt;script&gt;\n"));
    assert!(!md.contains("<script>"));
    assert!(md.contains("base\\|mode line2"));
    assert!(md.contains("mid\\|line 1"));
}

#[test]
fn absent_option_metrics_render_as_em_dash_in_md_and_html_and_empty_in_csv() {
    // DraftSpec without cap: cap is None, Cap tail row is omitted, >=5x has one_in == None.
    let sheet_nocap = build_v1_sheet(ParSheetOptions::default(), None);
    assert_eq!(sheet_nocap.scope, ParSheetScope::DraftSpec);

    let md = render_markdown(&sheet_nocap);
    let html = render_html(&sheet_nocap);
    let csv = render_csv(&sheet_nocap);

    // Absent Cap & hashes render as em-dash in Markdown and HTML
    assert!(md.contains("| Maximum Return Cap"));
    assert!(md.contains("| Cap Frequency"));
    assert!(md.contains("| >=5×"));
    assert!(md.contains("—"));
    let tail_start = md.find("## Tail Odds").expect("missing Tail Odds section");
    let bands_start = md
        .find("## Payout Bands")
        .expect("missing Payout Bands section");
    let tail_section = &md[tail_start..bands_start];
    assert!(!tail_section.contains("| Cap "));
    assert!(!md.contains("Appendix: Exact Payout Ledger"));
    assert!(!md.contains("Appendix: Full Ordered Reel Strips"));

    assert!(html.contains("Draft Math Spec — unverified"));
    assert!(html.contains("—"));
    assert!(!html.contains("Appendix: Exact Payout Ledger"));
    assert!(!html.contains("Appendix: Full Ordered Reel Strips"));

    let rows = parse_rfc4180_csv(&csv);
    let (tail_hdr, tail_rows) = find_csv_section(&rows, "[TAIL_ODDS]");
    let one_in_idx = tail_hdr.iter().position(|h| h == "one_in").unwrap();
    let ge5 = tail_rows.iter().find(|r| r[1] == ">=5×").unwrap();
    assert_eq!(ge5[one_in_idx], "");
    assert!(tail_rows.iter().all(|r| r[1] != "Cap"));
    assert!(
        !rows
            .iter()
            .any(|r| r.len() == 1 && r[0] == "[PAYOUT_LEDGER]")
    );
    assert!(
        !rows
            .iter()
            .any(|r| r.len() == 1 && r[0] == "[ORDERED_REEL_STRIPS]")
    );
}

#[test]
fn cross_evaluator_renders_include_v1_appendices_v6_topology_and_v8_inheritance() {
    // 1. v1 with appendices enabled
    let v1_full = build_v1_sheet(
        ParSheetOptions {
            include_reel_strips: true,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
        Some(Amount(4_000_000)),
    );
    let md_v1 = render_markdown(&v1_full);
    let html_v1 = render_html(&v1_full);
    let csv_v1 = render_csv(&v1_full);
    assert!(md_v1.contains("## Appendix: Exact Payout Ledger"));
    assert!(md_v1.contains("## Appendix: Full Ordered Reel Strips"));
    assert!(md_v1.contains("| Cap"));
    assert!(html_v1.contains("Appendix: Exact Payout Ledger"));
    assert!(html_v1.contains("Appendix: Full Ordered Reel Strips"));
    let csv_v1_rows = parse_rfc4180_csv(&csv_v1);
    let (_, ledger_rows) = find_csv_section(&csv_v1_rows, "[PAYOUT_LEDGER]");
    assert_eq!(ledger_rows.len(), 4);
    let (_, strip_rows) = find_csv_section(&csv_v1_rows, "[ORDERED_REEL_STRIPS]");
    assert_eq!(strip_rows.len(), 8); // 4 + 1 + 1 + 1 + 1 stops

    // 2. v6 Ways & Cluster irregular layout
    let v6 = build_v6_sheet();
    let md_v6 = render_markdown(&v6);
    let html_v6 = render_html(&v6);
    let csv_v6 = render_csv(&v6);
    assert!(md_v6.contains("heights [2, 3, 2, 3, 2], inactive (1,2), 11 / 15 active cells"));
    assert!(md_v6.contains("ways-a"));
    assert!(md_v6.contains("cluster-b"));
    assert!(md_v6.contains("adj: orthogonal"));
    assert!(html_v6.contains("11 / 15 active cells"));
    assert!(html_v6.contains("cluster-b"));
    let csv_v6_rows = parse_rfc4180_csv(&csv_v6);
    let (_, wr_rows) = find_csv_section(&csv_v6_rows, "[MODE_WIN_RULES]");
    assert_eq!(wr_rows.len(), 2);

    // 3. v8 Composable Free Spins + Grid Effects + Hold & Spin with inheritance callouts
    let v8 = build_v8_run_sheet(ParSheetOptions::default());
    let md_v8 = render_markdown(&v8);
    let html_v8 = render_html(&v8);
    let csv_v8 = render_csv(&v8);
    for doc in [&md_v8, &html_v8] {
        assert!(doc.contains("free-spins"));
        assert!(doc.contains("hold-spin"));
        assert!(doc.contains("base-collect"));
        assert!(doc.contains("lock-coin"));
        assert!(doc.contains("inherited"));
        assert!(doc.contains("overridden"));
        assert!(doc.contains("disabled"));
        assert!(doc.contains("25×")); // Hold & Spin full-grid bonus
        assert!(doc.contains("Feature Performance"));
        assert!(doc.contains("Verification"));
    }
    let csv_v8_rows = parse_rfc4180_csv(&csv_v8);
    let (_, modes) = find_csv_section(&csv_v8_rows, "[MODES]");
    assert_eq!(modes.len(), 3);
    assert_eq!(modes[0][7], "base"); // base grid_effects
    assert_eq!(modes[1][7], "disabled"); // free-spins gridEffects: null
    assert_eq!(modes[2][7], "overridden"); // hold-spin gridEffects overridden
    let (_, coins) = find_csv_section(&csv_v8_rows, "[MODE_COIN_VALUES]");
    assert_eq!(coins.len(), 4); // 2 base-collect + 2 lock-coin entries
}

/// Bounded writer simulating Slice 3's incremental `MAX_RESPONSE_BYTES` enforcement.
struct BoundedWriter {
    limit: usize,
    written: usize,
}

impl Write for BoundedWriter {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.written + buf.len() > self.limit {
            return Err(io::Error::new(
                io::ErrorKind::WriteZero,
                "par_sheet_too_large",
            ));
        }
        self.written += buf.len();
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[test]
fn streaming_writers_enforce_byte_caps_incrementally() {
    let sheet = build_v8_run_sheet(ParSheetOptions::default());

    for (name, render_fn) in [
        (
            "markdown",
            write_markdown as fn(&ParSheet, &mut BoundedWriter) -> io::Result<()>,
        ),
        (
            "csv",
            write_csv as fn(&ParSheet, &mut BoundedWriter) -> io::Result<()>,
        ),
        (
            "html",
            write_html as fn(&ParSheet, &mut BoundedWriter) -> io::Result<()>,
        ),
    ] {
        let mut tiny = BoundedWriter {
            limit: 128,
            written: 0,
        };
        let err = render_fn(&sheet, &mut tiny).expect_err(&format!(
            "{name} writer should fail when exceeding 128-byte cap"
        ));
        assert_eq!(err.kind(), io::ErrorKind::WriteZero);
        assert!(tiny.written <= 128);

        let mut generous = BoundedWriter {
            limit: 8 * 1024 * 1024,
            written: 0,
        };
        render_fn(&sheet, &mut generous)
            .unwrap_or_else(|e| panic!("{name} writer failed under 8 MiB cap: {e}"));
        assert!(generous.written > 128);
    }
}

#[test]
fn alternate_wager_par_renderers_label_base_vs_cost_and_escape_wager_ids() {
    let win_rules = json!({
        "between": "sum",
        "stack": "highest",
        "wilds": [],
        "multipliers": [],
        "rules": [{
            "id": "paylines",
            "kind": "line",
            "direction": "left-to-right",
            "minimum": 1,
            "priority": 10,
            "exclusive": false,
            "overlap": true,
            "within": "highest-per-path",
            "symbols": [],
            "awards": []
        }]
    });

    // 100x Buy Bonus Free Spins with leading-minus valid_id (`-buy-fs`) to test CSV formula neutralization
    // alongside unambiguous `× base` vs `× cost` unit labeling across Markdown, CSV, and HTML.
    let buy_draft = json!({
        "version": 1,
        "evaluatorVersion": 8,
        "streamVersion": 1,
        "id": "render-buy-100x",
        "modeId": "base",
        "dimensions": { "reels": 5, "rows": 3 },
        "wagerMode": {
            "kind": "buy-bonus",
            "id": "-buy-fs",
            "cost": "100000000",
            "featureModeId": "-free-spins"
        },
        "modes": [
            {
                "id": "base",
                "symbols": ["L", "M", "H", "S"],
                "strips": [["L", "S"], ["L"], ["L"], ["L"], ["L"]],
                "lines": [{ "id": "mid", "rows": [1, 1, 1, 1, 1] }],
                "awards": [
                    { "symbolId": "L", "count": 1, "amount": ["25"], "quantize": "exact" },
                    { "symbolId": "M", "count": 1, "amount": ["50"], "quantize": "exact" },
                    { "symbolId": "H", "count": 1, "amount": ["100"], "quantize": "exact" }
                ],
                "winRules": win_rules
            },
            {
                "id": "-free-spins",
                "parent": "base",
                "independentWeights": [["L", 35], ["M", 35], ["H", 20], ["S", 10]]
            }
        ],
        "features": [{
            "modeId": "-free-spins",
            "priority": 10,
            "trigger": {
                "symbolId": "S",
                "from": ["base"],
                "entryThreshold": 3,
                "timing": "initial"
            },
            "behavior": {
                "kind": "additive",
                "initialSpins": 2,
                "retriggerThreshold": 15,
                "retriggerSpins": 1,
                "multiplier": {
                    "initial": 1,
                    "increment": 0,
                    "stepOn": "spin",
                    "resetPerSpin": false,
                    "multiplyCoins": false
                }
            }
        }]
    });
    let snap = resolve_lines(&buy_draft.to_string()).unwrap();
    let cap = Amount(200_000_000);
    // 50x (1/4), 100x (1/2), 150x (1/4) -> exact RTP = (50/4 + 100/2 + 150/4) / 100 = 100/100 = 100%
    let plan = PlanInput {
        cap,
        hit_rate: Some(share(1, 1)),
        rtp: Some(share(1, 1)),
        exacts: vec![
            ExactTarget {
                payout: Amount(50_000_000),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(100_000_000),
                probability: share(1, 2),
                minima: DiversityMinima::default(),
            },
            ExactTarget {
                payout: Amount(150_000_000),
                probability: share(1, 4),
                minima: DiversityMinima::default(),
            },
        ],
        ranges: vec![],
    };
    let settings = Settings {
        seed_prefix: [0x77; 24],
        seed_budget: 256,
        evidence_seeds: 128,
        enumeration_limit: 100,
        max_retained: 256,
        retention_policy: RetentionPolicy::GlobalLimit,
    };
    let run = Generation::prepare(&snap, &plan, settings).unwrap();
    let mut disc = run.start();
    run.scan(&mut disc, 0..256).unwrap();
    let sheet = ParSheet::from_run(
        &snap,
        &run,
        &disc,
        Some("Buy Bonus 100x Run"),
        None,
        ParSheetOptions {
            include_reel_strips: false,
            include_payout_ledger: true,
            include_visual_kit: false,
        },
    )
    .unwrap();

    // 1. Markdown checks
    let md = render_markdown(&sheet);
    assert_eq!(md, render_markdown(&sheet));
    assert_markdown_tables_well_formed(&md);
    assert!(md.contains("| Wager Mode"));
    assert!(md.contains("Buy Bonus (-buy-fs, 100× base → -free-spins)"));
    assert!(md.contains("| Round Cost"));
    assert!(md.contains("100× base"));
    assert!(md.contains("200× base")); // cap
    assert!(md.contains("Mean Return (× cost)"));
    assert!(md.contains("1.0000× cost"));
    assert!(md.contains("Profit Rate (>1× cost)"));
    assert!(md.contains("Break-Even Rate (1× cost)"));
    assert!(md.contains("Partial Return Rate (<1× cost)"));
    assert!(md.contains("Standard Deviation (SD, × cost)"));
    assert!(md.contains("Volatility Index (VI = 1.96 × SD, × cost)"));
    assert!(md.contains("Median (P50, × base)"));
    assert!(md.contains("Max Observed Payout (× base)"));
    assert!(md.contains(">=1× cost"));
    assert!(md.contains("<1× cost"));
    assert!(md.contains("Conditional Mean (× cost)"));
    assert!(md.contains("Avg Win/Entry (× cost)"));
    assert!(md.contains("Payout (× base)"));
    assert!(md.contains("alternate-wager"));

    // 2. HTML checks (zero-script CSP + explicit × base / × cost labeling)
    let html = render_html(&sheet);
    assert_eq!(html, render_html(&sheet));
    assert!(html.contains(HTML_META_CSP));
    assert!(!html.to_ascii_lowercase().contains("<script"));
    assert!(html.contains("Buy Bonus (-buy-fs, 100× base → -free-spins)"));
    assert!(html.contains("Mean Return (× cost)"));
    assert!(html.contains("1.0000× cost"));
    assert!(html.contains("200× base"));
    assert!(html.contains("Conditional Mean (× cost)"));
    assert!(html.contains("Avg Win/Entry (× cost)"));
    assert!(html.contains("Payout (× base)"));
    assert!(html.contains("alternate-wager"));

    // 3. CSV checks (RFC-4180 + formula-safe escaping of leading `-` wager mode IDs)
    let csv = render_csv(&sheet);
    assert_eq!(csv, render_csv(&sheet));
    let rows = parse_rfc4180_csv(&csv);
    let (_, meta) = find_csv_section(&rows, "[METADATA]");
    let meta_val = |k: &str| {
        meta.iter()
            .find(|r| r[0] == k)
            .map(|r| r[1].as_str())
            .unwrap_or_else(|| panic!("missing metadata key {k}"))
    };
    assert_eq!(meta_val("wager_mode_kind"), "buy-bonus");
    assert_eq!(meta_val("wager_mode_id"), "'-buy-fs");
    assert_eq!(meta_val("wager_feature_mode_id"), "'-free-spins");
    assert_eq!(meta_val("wager_amount"), "100000000");
    assert_eq!(meta_val("wager_multiple"), "100× base");
    assert_eq!(meta_val("cap_multiple"), "200× base");
    assert!(meta_val("required_event_capabilities").contains("alternate-wager"));

    let (_, tail_rows) = find_csv_section(&rows, "[TAIL_ODDS]");
    assert!(tail_rows.iter().any(|r| r[1] == ">=1× cost"));
    let (_, band_rows) = find_csv_section(&rows, "[PAYOUT_BANDS]");
    assert!(band_rows.iter().any(|r| r[1] == "<1× cost"));
    let (_, ledger_rows) = find_csv_section(&rows, "[PAYOUT_LEDGER]");
    assert!(ledger_rows.iter().any(|r| r[2] == "100× base"));

    // 4. Standard 1x Markdown, CSV, and HTML omit wager-mode rows and cost unit suffixes completely!
    let base_v1 = build_v1_sheet(ParSheetOptions::default(), Some(Amount(4_000_000)));
    let base_md = render_markdown(&base_v1);
    let base_html = render_html(&base_v1);
    let base_csv = render_csv(&base_v1);
    for doc in [&base_md, &base_html] {
        assert!(!doc.contains("Wager Mode"));
        assert!(!doc.contains("Round Cost"));
        assert!(!doc.contains("× cost"));
        assert!(!doc.contains("× base"));
    }
    assert!(base_md.contains("Profit Rate (>1×)"));
    assert!(base_md.contains(">=1×"));
    assert!(base_html.contains("Profit Rate (&gt;1×)"));
    assert!(base_html.contains("&gt;=1×"));
    let base_csv_rows = parse_rfc4180_csv(&base_csv);
    let (_, base_meta) = find_csv_section(&base_csv_rows, "[METADATA]");
    assert!(!base_meta.iter().any(|r| r[0].starts_with("wager_")));
    assert!(!base_meta.iter().any(|r| r[0] == "multiple_units"));
}

fn sha256_hex(bytes: &[u8]) -> String {
    crate::visual_kit::sha256_hex(bytes)
}

/// SHA-256 of every `[JSON, Markdown, CSV, HTML]` rendering, recorded before
/// visual-kit support existed.
#[test]
fn non_visual_sheets_stay_byte_identical_to_pre_visual_kit_output() {
    let full = ParSheetOptions {
        include_reel_strips: true,
        include_payout_ledger: true,
        include_visual_kit: false,
    };
    let sheets = [
        build_v1_sheet(ParSheetOptions::default(), None),
        build_v1_sheet(full, Some(Amount(4_000_000))),
        build_v6_sheet(),
        build_v8_run_sheet(ParSheetOptions::default()),
    ];
    let expected = [
        [
            "5d248ec3194b4405a59cb8506f0eb26fd6cb6be3467f493aab334c94d2055806",
            "561a47df7b5e07ae30a20ea8080c20204b4c3e70df256c3f4e12872b8dee92c4",
            "20a103c2a385acd7a198ec8da134749b90d3ad74288b214090b81af421cd3efb",
            "15f522b6cde1a669a81e179ef61c423afa67178829b5f055b87d66bb9f53d4d7",
        ],
        [
            "6da16ffe3fccd0d862e2ae2f6bfe5d815b8ac432f9d7dcef9eabf001c12936e3",
            "5211a5b2fc400ad754e48ea53f163c0fbe84dc1017a283d06aa26c815d352cc8",
            "dec63c4f2f89361c16270ba0ca9f74373cf0a19abc6d2aba93a33dda45499fd5",
            "3513ad36c3cbc93e113a389e03668fc8d8a479717b517484fdb27e8eba89dd21",
        ],
        [
            "0715e02fe2719ddaa63f390f8bbffca5bd974424c2c7800e2d8a5efa9e2f2ae1",
            "cba0b1308d401769452c444c91c8fa98a9bd35220d2634ef534393cbf71736e2",
            "a9255c0951c1b6dc0c008859362f610e768b89b830062bc760b5327a0ecd5f16",
            "cd9ac8cf0e28750ed8877cbca214f11ad9f156e4d48198154dfa5449c1c0495a",
        ],
        [
            "897d826e8700a3da1ca8aecae4873c8facbf10156ec9b96236211bc92d164a6c",
            "f5715360b6e399d4b12c527266e9922d24159a965fed5bc177728b7c35f6f53e",
            "79dfc497f001fe83e870d30257cc6fc64930d03e573c25586cb5834d5044b785",
            "88c9cef579a9df06a8394f1b2462e96309b21b77131f5b9b8f3a2dcbd9f5289e",
        ],
    ];
    for (sheet, expected) in sheets.iter().zip(expected) {
        assert_eq!(render_digests(sheet), expected);
    }
}

fn render_digests(sheet: &ParSheet) -> [String; 4] {
    [
        serde_json::to_string(sheet).unwrap(),
        render_markdown(sheet),
        render_csv(sheet),
        render_html(sheet),
    ]
    .map(|text| sha256_hex(text.as_bytes()))
}

/// The committed version 9 archive: a composed run with a logo and three symbols.
const V9_PACKAGE: &[u8] = include_bytes!("../../tests/fixtures/run-v9-visual-kit.tar");

fn v9_sheet(include_visual_kit: bool) -> ParSheet {
    let package = crate::read_run_package(V9_PACKAGE, None).unwrap();
    let options = ParSheetOptions {
        include_visual_kit,
        ..Default::default()
    };
    ParSheet::from_run_package(&package, Some("Visual"), options).unwrap()
}

#[test]
fn run_package_visuals_appear_only_when_requested() {
    let plain = v9_sheet(false);
    let visual = v9_sheet(true);
    assert!(plain.visuals.is_none());
    let package = crate::read_run_package(V9_PACKAGE, None).unwrap();
    assert_eq!(
        visual.visuals,
        package.visual_kit.map(|kit| kit.to_par_sheet_visuals())
    );

    // The two added keys are the whole JSON difference.
    let mut json = serde_json::to_value(&visual).unwrap();
    assert_eq!(json["options"]["includeVisualKit"], true);
    json["options"]
        .as_object_mut()
        .unwrap()
        .remove("includeVisualKit");
    json.as_object_mut().unwrap().remove("visuals");
    assert_eq!(json, serde_json::to_value(&plain).unwrap());
    let plain_json = serde_json::to_string(&plain).unwrap();
    assert!(!plain_json.contains("\"visuals\"") && !plain_json.contains("includeVisualKit"));

    // A package without a kit renders normally even when asked for one.
    let v8 = include_bytes!("../../tests/fixtures/run-v8-composed-per-bucket.tar");
    let package = crate::read_run_package(v8.as_slice(), None).unwrap();
    let sheet = ParSheet::from_run_package(&package, None, visual.options).unwrap();
    assert!(sheet.visuals.is_none());
    assert!(render_html(&sheet).contains(HTML_META_CSP));
}

#[test]
fn visual_sheets_embed_each_payload_once() {
    let sheet = v9_sheet(true);
    let visuals = sheet.visuals.as_ref().unwrap();
    let html = render_html(&sheet);
    assert_eq!(visuals.assets.len(), 4);
    assert_eq!(html.matches("<img ").count(), 4);
    for asset in visuals.assets.values() {
        assert_eq!(html.matches(&asset.data_uri()).count(), 1);
    }
    let (masthead, body) = html.split_once("</header>").unwrap();
    assert_eq!(masthead.matches("<img class=\"masthead-logo\"").count(), 1);
    let (_, catalog) = body
        .split_once("<h2>Visual Theme &amp; Symbol Artwork</h2>")
        .unwrap();
    let (catalog, tables) = catalog.split_once("</section>").unwrap();
    assert_eq!(catalog.matches("<img class=\"symbol-art\"").count(), 3);
    assert!(catalog.contains("object-fit:cover") && catalog.contains("object-fit:contain"));
    assert!(tables.contains(
        "<td class=\"mono\"><span class=\"swatch\" style=\"background:#f7d06b\"></span>A<span class=\"symbol-label\">Ace</span></td>"
    ));
    assert!(html.contains(&format!("content=\"{HTML_META_CSP_WITH_IMAGES}\"")));
    assert!(!html.contains(HTML_META_CSP));
    assert!(!html.contains("<script"));

    // Text formats describe artwork but never carry it.
    let markdown = render_markdown(&sheet);
    let csv = render_csv(&sheet);
    let json = serde_json::to_string(&sheet).unwrap();
    for (id, asset) in &visuals.assets {
        assert!(!markdown.contains(&asset.data_base64));
        assert!(!csv.contains(&asset.data_base64));
        assert!(markdown.contains(id) && csv.contains(id));
        assert_eq!(json.matches(&asset.data_base64).count(), 1);
    }
    assert!(markdown.contains("## Visual Theme & Symbol Artwork\n"));
    assert!(markdown.contains("emerald-velvet") && markdown.contains("#3dd6a3"));
    let rows = parse_rfc4180_csv(&csv);
    let (_, theme) = find_csv_section(&rows, "[VISUAL_THEME]");
    assert!(theme.contains(&vec!["preset_id".to_owned(), "emerald-velvet".to_owned()]));
    assert!(theme.contains(&vec!["palette.cabinetBg".to_owned(), "#0c1a16".to_owned()]));
    let (header, symbols) = find_csv_section(&rows, "[SYMBOL_VISUALS]");
    assert_eq!(header.len(), 10);
    assert_eq!(symbols.len(), 3);
    assert_eq!(symbols[0][..4], ["A", "Ace", "#f7d06b", "A"]);
    assert_eq!(symbols[0][5..8], ["image/webp", "16", "16"]);
    assert_eq!(symbols[0][9], "cover");
    assert_eq!(symbols[2][0], "_GEM.1");
}

#[test]
fn shared_artwork_is_embedded_for_its_first_symbol_only() {
    let mut sheet = v9_sheet(true);
    let visuals = sheet.visuals.as_mut().unwrap();
    let shared = visuals.symbols[0].asset_id.clone();
    visuals.symbols[1].asset_id = shared.clone();
    let uri = visuals.assets[&shared.unwrap()].data_uri();
    let html = render_html(&sheet);
    assert_eq!(html.matches(&uri).count(), 1);
    assert!(html.contains("<td>Same as A</td>"));
}

#[test]
fn hostile_visual_labels_are_neutralized_in_every_format() {
    let mut sheet = v9_sheet(true);
    let visuals = sheet.visuals.as_mut().unwrap();
    visuals.symbols[0].name = "=HYPERLINK(\"http://x\",\"y\")".into();
    visuals.symbols[0].icon = Some("@SUM(A1)".into());
    visuals.symbols[1].name = "\"><script>alert(1)</script>|`x`".into();
    visuals.symbols[1].color = Some("red\" onload=\"x".into());
    visuals.symbols[2].id = "-GEM".into();
    visuals.theme_kit.palette.cell_bg = "url(http://x)".into();

    let html = render_html(&sheet);
    assert!(!html.contains("<script") && !html.contains("onload=\"x"));
    assert!(!html.contains("background:url") && !html.contains("background:red"));

    let markdown = render_markdown(&sheet);
    assert!(!markdown.contains("<script"));
    assert!(markdown.contains("&lt;script&gt;alert(1)&lt;/script&gt;\\|\\`x\\`"));

    let rows = parse_rfc4180_csv(&render_csv(&sheet));
    let (_, symbols) = find_csv_section(&rows, "[SYMBOL_VISUALS]");
    assert_eq!(symbols[0][1], "'=HYPERLINK(\"http://x\",\"y\")");
    assert_eq!(symbols[0][3], "'@SUM(A1)");
    assert_eq!(symbols[2][0], "'-GEM");
}

#[test]
fn a_feature_inherits_grid_effects_from_a_base_that_lists_cascade_multipliers() {
    let sheet = |child: serde_json::Value| {
        let draft = json!({
            "version": 1,
            "evaluatorVersion": 8,
            "streamVersion": 1,
            "id": "cascade-multiplier-sheet",
            "modeId": "base",
            "dimensions": { "reels": 3, "rows": 1 },
            "modes": [{
                "id": "base",
                "symbols": ["A", "X"],
                "strips": [["A", "X"], ["A"], ["A"]],
                "lines": [],
                "awards": [],
                "winRules": {
                    "between": "sum",
                    "stack": "highest",
                    "wilds": [],
                    "multipliers": [],
                    "rules": [{
                        "id": "pay-a",
                        "kind": "ways",
                        "direction": "left-to-right",
                        "minimum": 3,
                        "priority": 10,
                        "exclusive": false,
                        "overlap": true,
                        "within": "sum",
                        "symbols": ["A"],
                        "awards": [{ "count": 3, "amount": "10000000" }]
                    }]
                },
                "gridEffects": {
                    "repeat": "cascade",
                    "limit": 4,
                    "cascadeMultipliers": [1, 2, 3, 5],
                    "refill": [["A", 1]],
                    "actions": []
                }
            }, child],
            "features": [{
                "modeId": "free",
                "priority": 1,
                "trigger": {
                    "symbolId": "A",
                    "from": ["base"],
                    "entryThreshold": 3,
                    "timing": "initial"
                },
                "behavior": {
                    "kind": "additive",
                    "initialSpins": 2,
                    "retriggerThreshold": 3,
                    "retriggerSpins": 1,
                    "multiplier": {
                        "initial": 1,
                        "increment": 0,
                        "stepOn": "spin",
                        "resetPerSpin": false,
                        "multiplyCoins": false
                    }
                }
            }]
        });
        let snapshot = resolve_lines(&draft.to_string()).unwrap();
        ParSheet::from_snapshot(&snapshot, None, None, 100, ParSheetOptions::default()).unwrap()
    };

    for (child, expected, word) in [
        (
            json!({ "id": "free", "parent": "base" }),
            super::SectionInheritance::Inherited,
            "inherited",
        ),
        (
            json!({ "id": "free", "parent": "base", "gridEffects": {
                "repeat": "cascade", "limit": 2, "refill": [["A", 1]], "actions": []
            }}),
            super::SectionInheritance::Overridden,
            "overridden",
        ),
        (
            json!({ "id": "free", "parent": "base", "gridEffects": null }),
            super::SectionInheritance::Disabled,
            "disabled",
        ),
    ] {
        let sheet = sheet(child);
        assert_eq!(sheet.modes[1].inheritance.grid_effects, Some(expected));
        if let Some(grid) = &sheet.modes[1].grid_effects {
            assert!(grid.cascade_multipliers.is_empty());
        }
        let csv = parse_rfc4180_csv(&render_csv(&sheet));
        let (_, modes) = find_csv_section(&csv, "[MODES]");
        assert_eq!(modes[1][7], word);
        for document in [render_markdown(&sheet), render_html(&sheet)] {
            assert!(document.contains(word), "{word} missing");
        }
    }
}
