//! Deterministic, zero-script, print-ready HTML5 renderer for [`ParSheet`].

use std::{
    collections::{BTreeMap, btree_map::Entry},
    io::{self, Write},
};

use super::{
    DistributionSummary, FeatureBehaviorSpec, ModeSpec, ParSheet, ParSheetScope,
    SectionInheritance, SourceSpec, VerificationEligibility,
    format::{
        ABSENT, action_kind_label, active_distributions, adjacency_label, asset_summary,
        between_label, coverage_scope_label, direction_label, eligibility_label,
        event_capability_label, format_amount_multiple, format_award_multiple,
        format_decimal_share, format_inactive_cells, format_mode_path, format_multiplier_config,
        format_natural_status_note, format_one_in, format_opt_f64, format_opt_percent,
        format_opt_share_multiple_with_unit, format_patterns_summary, format_percent,
        format_rows_tuple, format_share_multiple, format_share_ratio, format_wager_mode_display,
        has_alternate_cost, hold_scope_label, inheritance_label, mult_scope_label,
        payout_status_label, paytable_counts, policy_kind_label, repeat_label,
        retention_policy_label, rule_kind_label, scope_code, scope_label, selection_label,
        stack_label, symbol_role_label, trigger_timing_label, with_base_unit, within_label,
    },
    modes::{
        cascade_multiplier_steps, conversion_description, marker_condition, reel_shift_description,
        symbol_drops_description,
    },
};

use crate::visual_kit::{ParSheetVisuals, is_valid_hex_color};

/// Embedded `<meta>` Content-Security-Policy (omits `frame-ancestors` per CSP meta spec).
pub const HTML_META_CSP: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'";

/// [`HTML_META_CSP`] for a sheet with visuals: artwork may load from `data:` URIs only.
pub const HTML_META_CSP_WITH_IMAGES: &str = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

/// Appended to [`STYLESHEET`] only when the sheet has visuals.
const VISUAL_STYLESHEET: &str = r#"
.masthead-logo {
  display: block;
  max-width: 220px;
  max-height: 72px;
  margin: 0 0 10px;
}
.swatch {
  display: inline-block;
  width: 11px;
  height: 11px;
  margin-right: 6px;
  border: 1px solid var(--rule-strong);
  border-radius: 3px;
  vertical-align: -1px;
}
.symbol-label {
  margin-left: 6px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: var(--muted);
  word-break: normal;
}
.symbol-art {
  display: block;
  width: 48px;
  height: 48px;
}
@media print {
  .swatch { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
}
"#;

const STYLESHEET: &str = r#"
:root {
  --paper: #fcfbf8;
  --surface: #ffffff;
  --ink: #18181b;
  --muted: #52525b;
  --rule: #e4e2dc;
  --rule-strong: #c8c4b8;
  --tint: #f4f2ec;
  --verified-bg: #e7f6ec;
  --verified-ink: #14532d;
  --dev-bg: #fef3c7;
  --dev-ink: #78350f;
  --draft-bg: #eef2ff;
  --draft-ink: #312e81;
  --blocked-bg: #fee2e2;
  --blocked-ink: #7f1d1d;
  --overridden-bg: #fff7ed;
  --overridden-ink: #9a3412;
  --disabled-bg: #f4f4f5;
  --disabled-ink: #52525b;
}
*, *::before, *::after { box-sizing: border-box; }
html { background: var(--paper); color: var(--ink); }
body {
  margin: 0;
  padding: 28px 24px 48px;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  font-size: 13.5px;
  line-height: 1.5;
  color: var(--ink);
  background: var(--paper);
}
.sheet {
  max-width: 1080px;
  margin: 0 auto;
  background: var(--surface);
  border: 1px solid var(--rule);
  border-radius: 6px;
  padding: 32px 36px;
  box-shadow: 0 1px 3px rgba(24, 24, 27, 0.05);
}
.masthead {
  border-bottom: 2px solid var(--ink);
  padding-bottom: 16px;
  margin-bottom: 24px;
}
.masthead-top {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--muted);
  margin: 0 0 4px;
}
h1 {
  margin: 0;
  font-size: 24px;
  line-height: 1.2;
  letter-spacing: -0.01em;
}
h2 {
  margin: 28px 0 12px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--rule-strong);
  font-size: 16px;
  letter-spacing: -0.005em;
}
h3 {
  margin: 18px 0 8px;
  font-size: 14px;
  color: var(--ink);
}
h4 {
  margin: 14px 0 6px;
  font-size: 12.5px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
}
p { margin: 0 0 10px; }
.identity-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--rule);
  font-size: 12px;
  color: var(--muted);
}
.identity-bar strong { color: var(--ink); font-weight: 600; }
.mono {
  font-family: "SFMono-Regular", Consolas, "Liberation Mono", Menlo, monospace;
  font-size: 0.92em;
  word-break: break-all;
}
.num {
  text-align: right;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.badge {
  display: inline-block;
  padding: 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  vertical-align: middle;
}
.badge-verified { background: var(--verified-bg); color: var(--verified-ink); }
.badge-development { background: var(--dev-bg); color: var(--dev-ink); }
.badge-draft { background: var(--draft-bg); color: var(--draft-ink); }
.badge-blocked { background: var(--blocked-bg); color: var(--blocked-ink); }
.pill {
  display: inline-block;
  padding: 1px 7px;
  border-radius: 4px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid var(--rule);
}
.pill-base { background: var(--tint); color: var(--ink); }
.pill-inherited { background: var(--surface); color: var(--muted); }
.pill-overridden { background: var(--overridden-bg); color: var(--overridden-ink); border-color: #fed7aa; }
.pill-disabled { background: var(--disabled-bg); color: var(--disabled-ink); }
.kpi-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 10px;
  margin: 0 0 20px;
}
.kpi-card {
  background: var(--paper);
  border: 1px solid var(--rule);
  border-radius: 5px;
  padding: 10px 12px;
}
.kpi-label {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: var(--muted);
  margin-bottom: 4px;
}
.kpi-value {
  font-size: 17px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  line-height: 1.25;
}
.kpi-sub {
  font-size: 11px;
  color: var(--muted);
  margin-top: 2px;
  font-variant-numeric: tabular-nums;
}
.callout {
  background: var(--tint);
  border-left: 3px solid var(--ink);
  padding: 9px 12px;
  margin: 0 0 14px;
  font-size: 12.5px;
}
.callout-warn {
  background: var(--blocked-bg);
  border-left-color: var(--blocked-ink);
  color: var(--blocked-ink);
}
.table-wrap {
  width: 100%;
  overflow-x: auto;
  margin: 0 0 14px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12.5px;
  font-variant-numeric: tabular-nums;
}
th, td {
  padding: 6px 8px;
  border-bottom: 1px solid var(--rule);
  text-align: left;
  vertical-align: top;
}
th {
  background: var(--tint);
  font-weight: 600;
  color: var(--ink);
  border-bottom: 1px solid var(--rule-strong);
  white-space: nowrap;
}
th.num { text-align: right; }
tbody tr:nth-child(even) td { background: rgba(244, 242, 236, 0.35); }
.mode-section {
  border-top: 1px solid var(--rule-strong);
  padding-top: 12px;
  margin-top: 18px;
}
.mode-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}
.mode-header h3 { margin: 0; }
.inheritance-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-bottom: 12px;
  font-size: 11.5px;
  color: var(--muted);
}
.meta-note {
  font-size: 12px;
  color: var(--muted);
  margin: 0 0 8px;
}
ul.reasons {
  margin: 4px 0 12px 18px;
  padding: 0;
}
.running-footer {
  margin-top: 32px;
  padding-top: 12px;
  border-top: 1px solid var(--rule-strong);
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px 16px;
  font-size: 11px;
  color: var(--muted);
}
@page {
  size: letter portrait;
  margin: 14mm 12mm 16mm 12mm;
}
@media print {
  html, body {
    background: #ffffff;
    padding: 0;
    font-size: 10.5pt;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .sheet {
    max-width: none;
    border: none;
    border-radius: 0;
    box-shadow: none;
    padding: 0;
  }
  .table-wrap { overflow: visible; }
  thead { display: table-header-group; }
  tfoot { display: table-footer-group; }
  tr, .kpi-card, .mode-header, .callout {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  h2, h3, h4 {
    break-after: avoid;
    page-break-after: avoid;
  }
  .running-footer {
    margin-top: 18pt;
  }
}
"#;

/// Escape every HTML-significant character (`&`, `<`, `>`, `"`, `'`) and strip unsafe control bytes.
#[cfg(test)]
pub(crate) fn escape_html(input: &str) -> String {
    let mut out = Vec::with_capacity(input.len());
    write_html_text(&mut out, input).expect("writing escaped HTML to Vec<u8> cannot fail");
    String::from_utf8(out).expect("escaped HTML is valid UTF-8")
}

fn write_html_text(writer: &mut impl Write, input: &str) -> io::Result<()> {
    for ch in input.chars() {
        match ch {
            '&' => writer.write_all(b"&amp;")?,
            '<' => writer.write_all(b"&lt;")?,
            '>' => writer.write_all(b"&gt;")?,
            '"' => writer.write_all(b"&quot;")?,
            '\'' => writer.write_all(b"&#39;")?,
            '\r' | '\n' | '\t' => writer.write_all(b" ")?,
            c if c.is_control() => {}
            other => {
                let mut buf = [0_u8; 4];
                writer.write_all(other.encode_utf8(&mut buf).as_bytes())?;
            }
        }
    }
    Ok(())
}

fn scope_badge_class(scope: ParSheetScope) -> &'static str {
    match scope {
        ParSheetScope::VerifiedRun => "badge badge-verified",
        ParSheetScope::DevelopmentRun => "badge badge-development",
        ParSheetScope::DraftSpec => "badge badge-draft",
    }
}

fn eligibility_badge_class(eligibility: VerificationEligibility) -> &'static str {
    match eligibility {
        VerificationEligibility::Verified => "badge badge-verified",
        VerificationEligibility::Development => "badge badge-development",
        VerificationEligibility::Blocked => "badge badge-blocked",
    }
}

fn inheritance_pill_class(state: SectionInheritance) -> &'static str {
    match state {
        SectionInheritance::Base => "pill pill-base",
        SectionInheritance::Inherited => "pill pill-inherited",
        SectionInheritance::Overridden => "pill pill-overridden",
        SectionInheritance::Disabled => "pill pill-disabled",
    }
}

/// Render a [`ParSheet`] into a deterministic, self-contained, zero-script print-ready HTML5 document.
pub fn render_html(sheet: &ParSheet) -> String {
    let mut buffer = Vec::with_capacity(16 * 1024);
    write_html(sheet, &mut buffer).expect("writing HTML to Vec<u8> cannot fail");
    String::from_utf8(buffer).expect("HTML renderer emits valid UTF-8")
}

/// Stream a [`ParSheet`] as deterministic, zero-script print-ready HTML5 into `writer`.
pub fn write_html(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let m = &sheet.metadata;

    writer.write_all(b"<!DOCTYPE html>\n<html lang=\"en\">\n<head>\n")?;
    writer.write_all(b"<meta charset=\"utf-8\">\n")?;
    writer
        .write_all(b"<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n")?;
    writeln!(
        writer,
        "<meta http-equiv=\"Content-Security-Policy\" content=\"{}\">",
        if sheet.visuals.is_some() {
            HTML_META_CSP_WITH_IMAGES
        } else {
            HTML_META_CSP
        }
    )?;
    writer.write_all("<title>PAR Sheet — ".as_bytes())?;
    write_html_text(writer, &m.title)?;
    writer.write_all(b"</title>\n<style>")?;
    writer.write_all(STYLESHEET.as_bytes())?;
    if sheet.visuals.is_some() {
        writer.write_all(VISUAL_STYLESHEET.as_bytes())?;
    }
    writer.write_all(b"</style>\n</head>\n<body>\n<main class=\"sheet\">\n")?;

    write_masthead(sheet, writer)?;
    write_kpi_strip(sheet, writer)?;
    write_identity_section(sheet, writer)?;
    if let Some(visuals) = &sheet.visuals {
        write_visuals_section(visuals, writer)?;
    }
    write_distributions_section(sheet, writer)?;
    write_tail_odds_section(sheet, writer)?;
    write_payout_bands_section(sheet, writer)?;

    if sheet.breakdown.is_some() {
        write_breakdown_section(sheet, writer)?;
    }
    if sheet.verification.is_some() {
        write_verification_section(sheet, writer)?;
    }
    if !sheet.features.is_empty() {
        write_features_section(sheet, writer)?;
    }

    write_modes_section(sheet, writer)?;
    write_payout_ledger_appendix(sheet, writer)?;
    write_reel_strips_appendix(sheet, writer)?;
    write_footer(sheet, writer)?;

    writer.write_all(b"</main>\n</body>\n</html>\n")
}

fn write_masthead(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let m = &sheet.metadata;
    writer.write_all(b"<header class=\"masthead\">\n<div class=\"masthead-top\">\n<div>\n")?;
    if let Some((_, logo)) = sheet.visuals.as_ref().and_then(ParSheetVisuals::logo) {
        writer.write_all(b"<img class=\"masthead-logo\" alt=\"Game logo\" src=\"")?;
        write_html_text(writer, &logo.data_uri())?;
        writer.write_all(b"\">\n")?;
    }
    writeln!(
        writer,
        "<p class=\"eyebrow\">Probability Accounting Report (PAR Sheet · Schema v{})</p>",
        sheet.schema_version
    )?;
    writer.write_all(b"<h1>")?;
    write_html_text(writer, &m.title)?;
    writer.write_all(b"</h1>\n</div>\n")?;
    writeln!(
        writer,
        "<span class=\"{}\" data-scope=\"{}\">{}</span>",
        scope_badge_class(sheet.scope),
        scope_code(sheet.scope),
        scope_label(sheet.scope)
    )?;
    writer.write_all(b"</div>\n<div class=\"identity-bar\">\n")?;
    writeln!(
        writer,
        "<span><strong>Evaluator:</strong> v{} (stream v{})</span>",
        m.evaluator_version, m.stream_version
    )?;
    writeln!(
        writer,
        "<span><strong>Grid:</strong> {}×{}</span>",
        m.dimensions.reels, m.dimensions.rows
    )?;
    let alt_cost = has_alternate_cost(sheet);
    if let Some(wager_mode) = &m.wager_mode {
        writer.write_all(b"<span><strong>Wager:</strong> ")?;
        write_html_text(writer, &format_wager_mode_display(wager_mode))?;
        writer.write_all(b"</span>")?;
    }
    writer.write_all(b"<span><strong>Cap:</strong> ")?;
    match m.cap_multiple.as_deref() {
        Some(cap) => write_html_text(writer, &with_base_unit(cap, alt_cost))?,
        None => writer.write_all(ABSENT.as_bytes())?,
    }
    writer.write_all(b"</span>")?;
    writer.write_all(b"<span><strong>mathHash:</strong> <span class=\"mono\">")?;
    write_html_text(writer, &m.math_hash)?;
    writer.write_all(b"</span></span>")?;
    writer.write_all(b"<span><strong>runHash:</strong> <span class=\"mono\">")?;
    match m.run_hash.as_deref() {
        Some(hash) => write_html_text(writer, hash)?,
        None => writer.write_all(ABSENT.as_bytes())?,
    }
    writer.write_all(b"</span></span>\n</div>\n</header>\n")
}

fn write_kpi_strip(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let dists = active_distributions(sheet);
    let primary = dists.last().copied();

    let alt_cost = has_alternate_cost(sheet);
    writer
        .write_all(b"<section class=\"kpi-grid\" aria-label=\"Key performance indicators\">\n")?;
    if let Some((_, label, s)) = primary {
        write_kpi_card(
            writer,
            &format!("{label} RTP"),
            &format_percent(&s.rtp),
            &format!("exact {}", format_share_ratio(&s.rtp)),
        )?;
        write_kpi_card(
            writer,
            "Hit Rate (>0×)",
            &format_percent(&s.hit_rate),
            &format!("profit {}", format_percent(&s.profit_rate)),
        )?;
        write_kpi_card(
            writer,
            "Volatility Index",
            &format_opt_f64(s.volatility_index, 4),
            &if alt_cost {
                format!("SD {} (× cost)", format_opt_f64(s.standard_deviation, 4))
            } else {
                format!("SD {}", format_opt_f64(s.standard_deviation, 4))
            },
        )?;
        write_kpi_card(
            writer,
            "Max Observed",
            &s.max_observed_multiple
                .as_deref()
                .map(|m| with_base_unit(m, alt_cost))
                .unwrap_or_else(|| ABSENT.to_owned()),
            &format!("Cap freq {}", format_opt_percent(s.cap_frequency.as_ref())),
        )?;
    } else {
        write_kpi_card(writer, "RTP", ABSENT, "Natural not enumerated")?;
        write_kpi_card(writer, "Hit Rate", ABSENT, "Run required")?;
        write_kpi_card(writer, "Volatility Index", ABSENT, "Run required")?;
        write_kpi_card(
            writer,
            "Cap",
            &sheet
                .metadata
                .cap_multiple
                .as_deref()
                .map(|c| with_base_unit(c, alt_cost))
                .unwrap_or_else(|| ABSENT.to_owned()),
            "Draft specification",
        )?;
    }

    if let Some(v) = &sheet.verification {
        write_kpi_card(
            writer,
            "Verification",
            eligibility_label(v.eligibility),
            &format!("{}/{} buckets", v.covered_buckets, v.total_buckets),
        )?;
    } else {
        write_kpi_card(
            writer,
            "Modes",
            &sheet.modes.len().to_string(),
            &format!("{} feature(s)", sheet.features.len()),
        )?;
    }
    writer.write_all(b"</section>\n")
}

fn write_kpi_card(writer: &mut impl Write, label: &str, value: &str, sub: &str) -> io::Result<()> {
    writer.write_all(b"<div class=\"kpi-card\"><div class=\"kpi-label\">")?;
    write_html_text(writer, label)?;
    writer.write_all(b"</div><div class=\"kpi-value\">")?;
    write_html_text(writer, value)?;
    writer.write_all(b"</div><div class=\"kpi-sub\">")?;
    write_html_text(writer, sub)?;
    writer.write_all(b"</div></div>\n")
}

fn write_kv_row(writer: &mut impl Write, key: &str, value: &str, mono: bool) -> io::Result<()> {
    writer.write_all(b"<tr><th>")?;
    write_html_text(writer, key)?;
    if mono {
        writer.write_all(b"</th><td class=\"mono\">")?;
    } else {
        writer.write_all(b"</th><td>")?;
    }
    write_html_text(writer, value)?;
    writer.write_all(b"</td></tr>\n")
}

fn write_identity_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let m = &sheet.metadata;
    writer.write_all(b"<section>\n<h2>Identity &amp; Specification</h2>\n<div class=\"table-wrap\"><table>\n<tbody>\n")?;
    write_kv_row(writer, "Title", &m.title, false)?;
    write_kv_row(writer, "Definition ID", &m.definition_id, true)?;
    write_kv_row(writer, "Base Mode", &m.base_mode_id, true)?;
    write_kv_row(
        writer,
        "Evaluator / Stream",
        &format!("v{} / v{}", m.evaluator_version, m.stream_version),
        false,
    )?;
    write_kv_row(
        writer,
        "Grid Dimensions",
        &format!("{} reels × {} rows", m.dimensions.reels, m.dimensions.rows),
        false,
    )?;
    if let Some(layout) = &m.layout {
        write_kv_row(
            writer,
            "Active Layout",
            &format!(
                "heights [{}], inactive {}, {} / {} active cells",
                format_rows_tuple(&layout.heights),
                format_inactive_cells(&layout.inactive),
                layout.active_cells,
                layout.total_cells
            ),
            false,
        )?;
    }
    let alt_cost = has_alternate_cost(sheet);
    if let Some(wager_mode) = &m.wager_mode {
        write_kv_row(
            writer,
            "Wager Mode",
            &format_wager_mode_display(wager_mode),
            false,
        )?;
        write_kv_row(
            writer,
            "Round Cost",
            &m.wager_multiple
                .as_deref()
                .map(|mult| format!("{mult} base"))
                .unwrap_or_else(|| ABSENT.to_owned()),
            false,
        )?;
    }
    write_kv_row(
        writer,
        "Maximum Return Cap",
        &m.cap_multiple
            .as_deref()
            .map(|c| with_base_unit(c, alt_cost))
            .unwrap_or_else(|| ABSENT.to_owned()),
        false,
    )?;
    write_kv_row(
        writer,
        "Maximum Return Policy",
        m.maximum_return_policy
            .map(|p| policy_kind_label(p.kind))
            .unwrap_or("hard-stop (default)"),
        false,
    )?;
    let caps = if m.required_event_capabilities.is_empty() {
        "none".to_owned()
    } else {
        m.required_event_capabilities
            .iter()
            .map(|c| event_capability_label(*c))
            .collect::<Vec<_>>()
            .join(", ")
    };
    write_kv_row(writer, "Required Event Capabilities", &caps, false)?;
    write_kv_row(writer, "Math Hash", &m.math_hash, true)?;
    write_kv_row(
        writer,
        "Plan Hash",
        m.plan_hash.as_deref().unwrap_or(ABSENT),
        true,
    )?;
    write_kv_row(
        writer,
        "Run Hash",
        m.run_hash.as_deref().unwrap_or(ABSENT),
        true,
    )?;
    write_kv_row(
        writer,
        "Distribution Hash",
        m.distribution_hash.as_deref().unwrap_or(ABSENT),
        true,
    )?;
    write_kv_row(
        writer,
        "Target Hash",
        m.target_hash.as_deref().unwrap_or(ABSENT),
        true,
    )?;
    if let Some(prov) = &m.provenance {
        write_kv_row(
            writer,
            "Run ID",
            prov.run_id.as_deref().unwrap_or(ABSENT),
            true,
        )?;
        write_kv_row(
            writer,
            "Revision ID",
            prov.revision_id.as_deref().unwrap_or(ABSENT),
            true,
        )?;
        write_kv_row(
            writer,
            "Input Digest",
            prov.input_digest.as_deref().unwrap_or(ABSENT),
            true,
        )?;
        write_kv_row(
            writer,
            "Result Digest",
            prov.result_digest.as_deref().unwrap_or(ABSENT),
            true,
        )?;
    }
    writer.write_all(b"</tbody>\n</table></div>\n</section>\n")
}

/// Write a color swatch. A value that is not `#rrggbb` never reaches a style attribute.
fn write_swatch(writer: &mut impl Write, color: &str) -> io::Result<()> {
    if is_valid_hex_color(color) {
        write!(
            writer,
            "<span class=\"swatch\" style=\"background:{color}\"></span>"
        )?;
    }
    Ok(())
}

/// Write a symbol ID, with its swatch and label when the kit names the symbol.
/// Artwork appears only in the catalog, so payloads never repeat per table.
fn write_symbol(
    writer: &mut impl Write,
    visuals: Option<&ParSheetVisuals>,
    id: &str,
) -> io::Result<()> {
    let Some(symbol) = visuals.and_then(|visuals| visuals.symbol(id)) else {
        return write_html_text(writer, id);
    };
    if let Some(color) = &symbol.color {
        write_swatch(writer, color)?;
    }
    write_html_text(writer, id)?;
    if symbol.name != id {
        writer.write_all(b"<span class=\"symbol-label\">")?;
        write_html_text(writer, &symbol.name)?;
        writer.write_all(b"</span>")?;
    }
    Ok(())
}

fn write_visuals_section(visuals: &ParSheetVisuals, writer: &mut impl Write) -> io::Result<()> {
    let theme = &visuals.theme_kit;
    writer.write_all(b"<section>\n<h2>Visual Theme &amp; Symbol Artwork</h2>\n<div class=\"table-wrap\"><table>\n<tbody>\n")?;
    write_kv_row(writer, "Preset", theme.preset_id.as_str(), false)?;
    write_kv_row(writer, "Symbol Frame", theme.symbol_frame.as_str(), false)?;
    write_kv_row(writer, "Badge Style", theme.badge_style.as_str(), false)?;
    write_kv_row(
        writer,
        "Default Artwork Fit",
        theme.default_artwork_fit.as_str(),
        false,
    )?;
    if let Some((id, logo)) = visuals.logo() {
        write_kv_row(writer, "Logo", &asset_summary(logo), false)?;
        write_kv_row(writer, "Logo SHA-256", id, true)?;
    }
    writer.write_all(b"</tbody>\n</table></div>\n<h3>Palette</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Token</th><th>Color</th></tr></thead>\n<tbody>\n")?;
    for (token, color) in theme.palette.entries() {
        write!(writer, "<tr><td>{token}</td><td class=\"mono\">")?;
        write_swatch(writer, color)?;
        write_html_text(writer, color)?;
        writer.write_all(b"</td></tr>\n")?;
    }
    writer.write_all(b"</tbody>\n</table></div>\n")?;

    if !visuals.symbols.is_empty() {
        writer.write_all(b"<h3>Symbol Catalog</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Artwork</th><th>Symbol</th><th>Name</th><th>Color</th><th>Icon</th><th>Details</th></tr></thead>\n<tbody>\n")?;
        // Symbols can share artwork. Embed each payload for its first symbol only.
        let mut shown: BTreeMap<&str, &str> = BTreeMap::new();
        for symbol in &visuals.symbols {
            let asset = symbol
                .asset_id
                .as_deref()
                .and_then(|id| Some((id, visuals.assets.get(id)?)));
            writer.write_all(b"<tr><td>")?;
            match asset {
                None => writer.write_all(ABSENT.as_bytes())?,
                Some((id, asset)) => match shown.entry(id) {
                    Entry::Occupied(first) => {
                        writer.write_all(b"Same as ")?;
                        write_html_text(writer, first.get())?;
                    }
                    Entry::Vacant(slot) => {
                        slot.insert(&symbol.id);
                        write!(
                            writer,
                            "<img class=\"symbol-art\" style=\"object-fit:{}\" alt=\"",
                            visuals.fit(symbol).as_str()
                        )?;
                        write_html_text(writer, &symbol.name)?;
                        writer.write_all(b"\" src=\"")?;
                        write_html_text(writer, &asset.data_uri())?;
                        writer.write_all(b"\">")?;
                    }
                },
            }
            writer.write_all(b"</td><td class=\"mono\">")?;
            write_html_text(writer, &symbol.id)?;
            writer.write_all(b"</td><td>")?;
            write_html_text(writer, &symbol.name)?;
            writer.write_all(b"</td><td class=\"mono\">")?;
            match &symbol.color {
                Some(color) => {
                    write_swatch(writer, color)?;
                    write_html_text(writer, color)?;
                }
                None => writer.write_all(ABSENT.as_bytes())?,
            }
            writer.write_all(b"</td><td>")?;
            write_html_text(writer, symbol.icon.as_deref().unwrap_or(ABSENT))?;
            writer.write_all(b"</td><td>")?;
            match asset {
                Some((id, asset)) => {
                    write_html_text(writer, &asset_summary(asset))?;
                    writer.write_all(b"<br><span class=\"mono\">")?;
                    write_html_text(writer, id)?;
                    writer.write_all(b"</span>")?;
                }
                None => writer.write_all(ABSENT.as_bytes())?,
            }
            writer.write_all(b"</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }
    writer.write_all(b"</section>\n")
}

fn write_distributions_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writer.write_all(b"<section>\n<h2>Distribution Summary</h2>\n<div class=\"callout\"><strong>Natural Distribution:</strong> ")?;
    write_html_text(writer, &format_natural_status_note(&sheet.natural))?;
    writer.write_all(b"</div>\n")?;

    let dists = active_distributions(sheet);
    if dists.is_empty() {
        writer.write_all(b"<p class=\"meta-note\">No complete distribution summary is available for this draft specification.</p>\n</section>\n")?;
        return Ok(());
    }

    writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th>Metric</th>")?;
    for &(_, label, _) in &dists {
        writer.write_all(b"<th class=\"num\">")?;
        write_html_text(writer, label)?;
        writer.write_all(b"</th>")?;
    }
    writer.write_all(b"</tr></thead>\n<tbody>\n")?;

    type DistributionMetric = (&'static str, fn(&DistributionSummary, bool) -> String);
    let alt_cost = has_alternate_cost(sheet);
    let rows: &[DistributionMetric] = &[
        ("Coverage", |s, _| format_percent(&s.coverage)),
        ("Missing Mass", |s, _| format_percent(&s.missing)),
        ("RTP", |s, _| format_percent(&s.rtp)),
        ("Exact RTP Ratio", |s, _| format_share_ratio(&s.rtp)),
        (
            if alt_cost {
                "Mean Return (× cost)"
            } else {
                "Mean Return"
            },
            |s, alt| format_opt_share_multiple_with_unit(s.mean.as_ref(), alt),
        ),
        ("Hit Rate (>0×)", |s, _| format_percent(&s.hit_rate)),
        (
            if alt_cost {
                "Profit Rate (>1× cost)"
            } else {
                "Profit Rate (>1×)"
            },
            |s, _| format_percent(&s.profit_rate),
        ),
        (
            if alt_cost {
                "Break-Even Rate (1× cost)"
            } else {
                "Break-Even Rate (1×)"
            },
            |s, _| format_percent(&s.break_even_rate),
        ),
        (
            if alt_cost {
                "Partial Return Rate (<1× cost)"
            } else {
                "Partial Return Rate (<1×)"
            },
            |s, _| format_percent(&s.partial_return_rate),
        ),
        ("Zero-Win Rate (0×)", |s, _| {
            format_percent(&s.zero_win_rate)
        }),
        (
            if alt_cost {
                "Standard Deviation (SD, × cost)"
            } else {
                "Standard Deviation (SD)"
            },
            |s, _| format_opt_f64(s.standard_deviation, 4),
        ),
        (
            if alt_cost {
                "Volatility Index (VI = 1.96 × SD, × cost)"
            } else {
                "Volatility Index (VI = 1.96 × SD)"
            },
            |s, _| format_opt_f64(s.volatility_index, 4),
        ),
        ("Coefficient of Variation (CV)", |s, _| {
            format_opt_f64(s.coefficient_of_variation, 4)
        }),
        ("Skewness", |s, _| format_opt_f64(s.skewness, 4)),
        (
            if alt_cost {
                "Median (P50, × base)"
            } else {
                "Median (P50)"
            },
            |s, alt| {
                s.quantiles
                    .map(|q| with_base_unit(&format_award_multiple(q.p50), alt))
                    .unwrap_or_else(|| ABSENT.to_owned())
            },
        ),
        (if alt_cost { "P95 (× base)" } else { "P95" }, |s, alt| {
            s.quantiles
                .map(|q| with_base_unit(&format_award_multiple(q.p95), alt))
                .unwrap_or_else(|| ABSENT.to_owned())
        }),
        (if alt_cost { "P99 (× base)" } else { "P99" }, |s, alt| {
            s.quantiles
                .map(|q| with_base_unit(&format_award_multiple(q.p99), alt))
                .unwrap_or_else(|| ABSENT.to_owned())
        }),
        (
            if alt_cost {
                "Max Observed Payout (× base)"
            } else {
                "Max Observed Payout"
            },
            |s, alt| {
                s.max_observed_multiple
                    .as_deref()
                    .map(|m| with_base_unit(m, alt))
                    .unwrap_or_else(|| ABSENT.to_owned())
            },
        ),
        ("Cap Frequency", |s, _| {
            format_opt_percent(s.cap_frequency.as_ref())
        }),
    ];

    for &(name, extract) in rows {
        writer.write_all(b"<tr><td>")?;
        write_html_text(writer, name)?;
        writer.write_all(b"</td>")?;
        for &(_, _, summary) in &dists {
            writer.write_all(b"<td class=\"num\">")?;
            write_html_text(writer, &extract(summary, alt_cost))?;
            writer.write_all(b"</td>")?;
        }
        writer.write_all(b"</tr>\n")?;
    }

    writer.write_all(b"</tbody>\n</table></div>\n</section>\n")
}

fn write_tail_odds_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let dists = active_distributions(sheet);
    if dists.is_empty() {
        return Ok(());
    }
    writer.write_all(b"<section>\n<h2>Tail Odds</h2>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Threshold</th>")?;
    for &(_, label, _) in &dists {
        writer.write_all(b"<th class=\"num\">")?;
        write_html_text(writer, &format!("{label} Prob"))?;
        writer.write_all(b"</th><th class=\"num\">")?;
        write_html_text(writer, &format!("{label} Odds"))?;
        writer.write_all(b"</th>")?;
    }
    writer.write_all(b"</tr></thead>\n<tbody>\n")?;

    let template = &dists[0].2.tail_odds;
    for (idx, item) in template.iter().enumerate() {
        writer.write_all(b"<tr><td>")?;
        write_html_text(writer, &item.label)?;
        writer.write_all(b"</td>")?;
        for &(_, _, summary) in &dists {
            if let Some(odd) = summary.tail_odds.get(idx) {
                writer.write_all(b"<td class=\"num\">")?;
                write_html_text(writer, &format_percent(&odd.probability))?;
                writer.write_all(b"</td><td class=\"num\">")?;
                write_html_text(writer, &format_one_in(odd.one_in.as_ref()))?;
                writer.write_all(b"</td>")?;
            } else {
                write!(
                    writer,
                    "<td class=\"num\">{ABSENT}</td><td class=\"num\">{ABSENT}</td>"
                )?;
            }
        }
        writer.write_all(b"</tr>\n")?;
    }

    writer.write_all(b"</tbody>\n</table></div>\n</section>\n")
}

fn write_payout_bands_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let dists = active_distributions(sheet);
    if dists.is_empty() {
        return Ok(());
    }
    let alt_cost = has_alternate_cost(sheet);
    let mean_header = if alt_cost {
        "Conditional Mean (× cost)"
    } else {
        "Conditional Mean"
    };
    writer.write_all(b"<section>\n<h2>Payout Bands</h2>\n")?;
    for &(_, label, summary) in &dists {
        writer.write_all(b"<h3>")?;
        write_html_text(writer, label)?;
        writeln!(
            writer,
            "</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Band</th><th class=\"num\">Outcomes</th><th class=\"num\">Probability</th><th class=\"num\">RTP Contribution</th><th class=\"num\">{mean_header}</th><th class=\"num\">Variance Share</th></tr></thead>\n<tbody>"
        )?;
        for band in &summary.payout_bands {
            writer.write_all(b"<tr><td>")?;
            write_html_text(writer, &band.label)?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write!(writer, "{}", band.outcome_count)?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&band.probability))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&band.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(
                writer,
                &format_opt_share_multiple_with_unit(band.mean.as_ref(), alt_cost),
            )?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_opt_percent(band.variance_share.as_ref()))?;
            writer.write_all(b"</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }
    writer.write_all(b"</section>\n")
}

fn write_breakdown_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let Some(bd) = &sheet.breakdown else {
        return Ok(());
    };
    writer.write_all(b"<section>\n<h2>RTP Breakdown &amp; Attribution</h2>\n<div class=\"table-wrap\"><table>\n<tbody>\n")?;
    write_kv_row(writer, "Coverage", &format_percent(&bd.coverage), false)?;
    write_kv_row(writer, "Missing Mass", &format_percent(&bd.missing), false)?;
    write_kv_row(
        writer,
        "Credited RTP",
        &format!(
            "{} ({})",
            format_percent(&bd.credited_rtp),
            format_share_ratio(&bd.credited_rtp)
        ),
        false,
    )?;
    write_kv_row(
        writer,
        "Diversity (Seeds / Grids / Patterns / Experiences)",
        &format!(
            "{} / {} / {} / {}",
            bd.seeds, bd.grids, bd.patterns, bd.experiences
        ),
        false,
    )?;
    write_kv_row(
        writer,
        "Unexamined Budget",
        &format!(
            "{} prob, {} RTP ({})",
            format_percent(&bd.unexamined_budget.probability),
            format_percent(&bd.unexamined_budget.rtp),
            if bd.unexamined_budget.is_complete {
                "complete"
            } else {
                "incomplete"
            }
        ),
        false,
    )?;
    writer.write_all(b"</tbody>\n</table></div>\n")?;

    if !bd.mode_rtp.is_empty() {
        writer.write_all(b"<h3>Mode RTP Attribution</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Mode Path</th><th class=\"num\">RTP</th><th class=\"num\">Exact Ratio</th><th class=\"num\">Share of RTP</th></tr></thead>\n<tbody>\n")?;
        for entry in &bd.mode_rtp {
            writer.write_all(b"<tr><td class=\"mono\">")?;
            write_html_text(writer, &format_mode_path(&entry.mode_path))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_share_ratio(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_opt_percent(entry.share_of_rtp.as_ref()))?;
            writer.write_all(b"</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    if !bd.feature_performance.is_empty() {
        let alt_cost = has_alternate_cost(sheet);
        let avg_win_header = if alt_cost {
            "Avg Win/Entry (× cost)"
        } else {
            "Avg Win/Entry"
        };
        writeln!(
            writer,
            "<h3>Feature Performance</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Feature Path</th><th class=\"num\">Entry Prob</th><th class=\"num\">1 in N</th><th class=\"num\">Visits/Round</th><th class=\"num\">Retriggers/Round</th><th class=\"num\">Resets/Round</th><th class=\"num\">RTP</th><th class=\"num\">{avg_win_header}</th></tr></thead>\n<tbody>"
        )?;
        for fp in &bd.feature_performance {
            writer.write_all(b"<tr><td class=\"mono\">")?;
            write_html_text(writer, &format_mode_path(&fp.mode_path))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&fp.entry_probability))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_one_in(fp.one_in.as_ref()))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_decimal_share(&fp.visits_per_round, 4))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_decimal_share(&fp.retriggers_per_round, 4))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_decimal_share(&fp.resets_per_round, 4))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&fp.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(
                writer,
                &format_opt_share_multiple_with_unit(fp.avg_win_per_entry.as_ref(), alt_cost),
            )?;
            writer.write_all(b"</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
        if bd
            .feature_performance
            .iter()
            .any(|fp| fp.conversion.is_some())
        {
            writer.write_all(b"<h3>Symbol Conversion</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Feature Path</th><th class=\"num\">Stage 1</th><th class=\"num\">Stage 2</th><th class=\"num\">Stage 3</th><th class=\"num\">Stage 4</th><th class=\"num\">Spins Granted/Round</th></tr></thead>\n<tbody>\n")?;
            for fp in &bd.feature_performance {
                let Some(conversion) = &fp.conversion else {
                    continue;
                };
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &format_mode_path(&fp.mode_path))?;
                for reach in &conversion.stage_probability {
                    writer.write_all(b"</td><td class=\"num\">")?;
                    write_html_text(writer, &format_percent(reach))?;
                }
                writer.write_all(b"</td><td class=\"num\">")?;
                write_html_text(
                    writer,
                    &format_decimal_share(&conversion.spins_granted_per_round, 4),
                )?;
                writer.write_all(b"</td></tr>\n")?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;
        }
    }

    if !bd.symbol_rtp.is_empty() {
        writer.write_all(b"<h3>Symbol RTP Attribution</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Symbol</th><th class=\"num\">RTP</th><th class=\"num\">Exact Ratio</th><th class=\"num\">Share of RTP</th></tr></thead>\n<tbody>\n")?;
        for entry in &bd.symbol_rtp {
            writer.write_all(b"<tr><td class=\"mono\">")?;
            write_symbol(writer, sheet.visuals.as_ref(), &entry.symbol_id)?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_share_ratio(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_opt_percent(entry.share_of_rtp.as_ref()))?;
            writer.write_all(b"</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    if !bd.rule_rtp.is_empty() {
        writer.write_all(b"<h3>Rule RTP Attribution</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Mode Path</th><th>Rule ID</th><th class=\"num\">RTP</th><th class=\"num\">Exact Ratio</th><th class=\"num\">Share of RTP</th></tr></thead>\n<tbody>\n")?;
        for entry in &bd.rule_rtp {
            writer.write_all(b"<tr><td class=\"mono\">")?;
            write_html_text(writer, &format_mode_path(&entry.mode_path))?;
            writer.write_all(b"</td><td class=\"mono\">")?;
            write_html_text(writer, entry.rule_id.as_deref().unwrap_or(ABSENT))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_share_ratio(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_opt_percent(entry.share_of_rtp.as_ref()))?;
            writer.write_all(b"</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    if !bd.tags.is_empty() {
        writer.write_all(b"<h3>Tag Contributions</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Tag</th><th class=\"num\">RTP</th><th class=\"num\">Exact Ratio</th><th class=\"num\">Share of RTP</th></tr></thead>\n<tbody>\n")?;
        for entry in &bd.tags {
            writer.write_all(b"<tr><td>")?;
            write_html_text(writer, &entry.tag)?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_share_ratio(&entry.rtp))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_opt_percent(entry.share_of_rtp.as_ref()))?;
            writer.write_all(b"</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    writer.write_all(b"</section>\n")
}

fn write_verification_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let Some(v) = &sheet.verification else {
        return Ok(());
    };
    writer.write_all(b"<section>\n<h2>Verification &amp; Eligibility</h2>\n<p><span class=\"")?;
    writer.write_all(eligibility_badge_class(v.eligibility).as_bytes())?;
    writer.write_all(b"\">")?;
    writer.write_all(eligibility_label(v.eligibility).as_bytes())?;
    writer.write_all(b"</span></p>\n<div class=\"table-wrap\"><table>\n<tbody>\n")?;
    write_kv_row(
        writer,
        "Searched Seeds / Budget",
        &format!("{} / {}", v.searched_seeds, v.seed_budget),
        false,
    )?;
    write_kv_row(
        writer,
        "Retained Seeds",
        &v.retained_seeds.to_string(),
        false,
    )?;
    write_kv_row(
        writer,
        "Unclassified Attempts",
        &v.unclassified_attempts.to_string(),
        false,
    )?;
    write_kv_row(
        writer,
        "Retention Policy",
        retention_policy_label(v.retention_policy),
        false,
    )?;
    write_kv_row(
        writer,
        "Saturated",
        if v.saturated { "yes" } else { "no" },
        false,
    )?;
    write_kv_row(
        writer,
        "Missing Probability",
        &format_percent(&v.missing_probability),
        false,
    )?;
    write_kv_row(
        writer,
        "Covered Buckets",
        &format!("{} / {}", v.covered_buckets, v.total_buckets),
        false,
    )?;
    write_kv_row(
        writer,
        "Pattern Pins / Diversity Fits",
        &format!(
            "{} / {}",
            if v.has_pattern_pins {
                "present"
            } else {
                "none"
            },
            if v.has_diversity_fits {
                "present"
            } else {
                "none"
            }
        ),
        false,
    )?;
    if let Some(mr) = &v.maximum_return {
        write_kv_row(
            writer,
            "Max Return Policy Stats",
            &format!(
                "{} — at/above: {}, over: {}, clipped: {}, excluded: {}, raw max: {}, credited max: {}",
                policy_kind_label(mr.policy.kind),
                mr.at_or_above_limit,
                mr.over_limit,
                mr.clipped,
                mr.excluded,
                mr.raw_maximum
                    .map(format_award_multiple)
                    .unwrap_or_else(|| ABSENT.to_owned()),
                mr.credited_maximum
                    .map(format_award_multiple)
                    .unwrap_or_else(|| ABSENT.to_owned()),
            ),
            false,
        )?;
    }
    writer.write_all(b"</tbody>\n</table></div>\n")?;

    if !v.blocking_reasons.is_empty() {
        writer.write_all(b"<div class=\"callout callout-warn\"><strong>Blocking Reasons</strong><ul class=\"reasons\">\n")?;
        for reason in &v.blocking_reasons {
            writer.write_all(b"<li>")?;
            write_html_text(writer, reason)?;
            writer.write_all(b"</li>\n")?;
        }
        writer.write_all(b"</ul></div>\n")?;
    }

    if !v.seed_shortfalls.is_empty() {
        writer.write_all(b"<h3>Seed Diversity Shortfalls</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Scope</th><th class=\"num\">Lower</th><th class=\"num\">Upper</th><th class=\"num\">Required Seeds</th><th class=\"num\">Actual Seeds</th></tr></thead>\n<tbody>\n")?;
        for sf in &v.seed_shortfalls {
            writer.write_all(b"<tr><td>")?;
            write_html_text(writer, coverage_scope_label(sf.scope))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_amount_multiple(sf.lower))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_amount_multiple(sf.upper))?;
            writeln!(
                writer,
                "</td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>",
                sf.required.0, sf.actual.0
            )?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    if !v.shortfalls.is_empty() {
        writer.write_all(b"<h3>Diversity Shortfalls</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Scope</th><th class=\"num\">Lower</th><th class=\"num\">Upper</th><th class=\"num\">Required (S/G/P/E)</th><th class=\"num\">Actual (S/G/P/E)</th></tr></thead>\n<tbody>\n")?;
        for sf in &v.shortfalls {
            writer.write_all(b"<tr><td>")?;
            write_html_text(writer, coverage_scope_label(sf.scope))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_amount_multiple(sf.lower))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_amount_multiple(sf.upper))?;
            writeln!(
                writer,
                "</td><td class=\"num\">{}/{}/{}/{}</td><td class=\"num\">{}/{}/{}/{}</td></tr>",
                sf.required.distinct_seeds,
                sf.required.grids,
                sf.required.patterns,
                sf.required.experiences,
                sf.actual.distinct_seeds,
                sf.actual.grids,
                sf.actual.patterns,
                sf.actual.experiences
            )?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    if !v.buckets.is_empty() {
        let alt_cost = has_alternate_cost(sheet);
        let payout_header = if alt_cost {
            "Payout (× base)"
        } else {
            "Payout"
        };
        writeln!(
            writer,
            "<h3>Bucket Coverage</h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th class=\"num\">{payout_header}</th><th class=\"num\">Probability</th><th class=\"num\">Retained Seeds</th><th class=\"num\">Minima (S/G/P/E)</th><th>Missing Status</th><th class=\"num\">Retention Cap</th><th>Saturated</th></tr></thead>\n<tbody>"
        )?;
        for b in &v.buckets {
            writer.write_all(b"<tr><td class=\"num\">")?;
            write_html_text(writer, &with_base_unit(&b.multiple, alt_cost))?;
            writer.write_all(b"</td><td class=\"num\">")?;
            write_html_text(writer, &format_percent(&b.probability))?;
            writeln!(
                writer,
                "</td><td class=\"num\">{}</td><td class=\"num\">{}/{}/{}/{}</td><td>{}</td><td class=\"num\">{}</td><td>{}</td></tr>",
                b.retained_seeds,
                b.diversity.distinct_seeds,
                b.diversity.grids,
                b.diversity.patterns,
                b.diversity.experiences,
                b.missing_status.map(payout_status_label).unwrap_or(ABSENT),
                b.retention_cap
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| ABSENT.to_owned()),
                if b.saturated { "yes" } else { "no" }
            )?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    writer.write_all(b"</section>\n")
}

fn write_features_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writer.write_all(b"<section>\n<h2>Feature Rules</h2>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Mode</th><th class=\"num\">Priority</th><th>Trigger</th><th>From Modes</th><th>Behavior</th><th class=\"num\">Initial Spins</th><th>Mechanics</th><th>Multiplier</th></tr></thead>\n<tbody>\n")?;
    for f in &sheet.features {
        let from_modes = f.trigger.from.join(", ");
        let (kind, spins, mechanics, mult) = match &f.behavior {
            FeatureBehaviorSpec::Additive {
                initial_spins,
                retrigger_threshold,
                retrigger_spins,
                multiplier,
            } => (
                "additive",
                *initial_spins,
                format!("retrigger: {retrigger_threshold}+ adds +{retrigger_spins} spins"),
                format_multiplier_config(multiplier),
            ),
            FeatureBehaviorSpec::SymbolConversion {
                initial_spins,
                stage_markers,
                stage_spins,
                sources,
                destination,
            } => (
                "symbol-conversion",
                *initial_spins,
                conversion_description(*stage_markers, *stage_spins, sources, destination),
                ABSENT.to_string(),
            ),
            FeatureBehaviorSpec::Reset {
                initial_spins,
                carry_trigger_holds,
                full_grid_bonus_multiple,
                multiplier,
                ..
            } => (
                "reset",
                *initial_spins,
                format!(
                    "carry trigger holds: {}, full-grid bonus: {}",
                    if *carry_trigger_holds { "yes" } else { "no" },
                    full_grid_bonus_multiple.as_deref().unwrap_or(ABSENT)
                ),
                format_multiplier_config(multiplier),
            ),
        };
        writer.write_all(b"<tr><td class=\"mono\">")?;
        write_html_text(writer, &f.mode_id)?;
        writeln!(writer, "</td><td class=\"num\">{}</td><td>", f.priority)?;
        write!(writer, "{}× ", f.trigger.entry_threshold)?;
        write_html_text(writer, &f.trigger.symbol_id)?;
        write!(
            writer,
            " ({})</td><td class=\"mono\">",
            trigger_timing_label(f.trigger.timing)
        )?;
        write_html_text(writer, &from_modes)?;
        writeln!(
            writer,
            "</td><td>{kind}</td><td class=\"num\">{spins}</td><td>"
        )?;
        write_html_text(writer, &mechanics)?;
        writer.write_all(b"</td><td>")?;
        write_html_text(writer, &mult)?;
        writer.write_all(b"</td></tr>\n")?;
    }
    writer.write_all(b"</tbody>\n</table></div>\n</section>\n")
}

fn write_modes_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writer.write_all(b"<section>\n<h2>Mode Configurations</h2>\n")?;
    if has_alternate_cost(sheet) {
        writer.write_all(
            "<p class=\"meta-note\">All paytable awards, rule awards, coin values, and full-grid bonuses are denominated in 1× base wager multiples (× base).</p>\n"
                .as_bytes(),
        )?;
    }
    for mode in &sheet.modes {
        write_single_mode(mode, sheet.visuals.as_ref(), writer)?;
    }
    writer.write_all(b"</section>\n")
}

fn write_inheritance_pill(
    writer: &mut impl Write,
    label: &str,
    state: Option<SectionInheritance>,
) -> io::Result<()> {
    writer.write_all(b"<span>")?;
    write_html_text(writer, label)?;
    writer.write_all(b": ")?;
    match state {
        Some(s) => {
            writeln!(
                writer,
                "<span class=\"{}\">{}</span></span>",
                inheritance_pill_class(s),
                inheritance_label(s)
            )
        }
        None => writeln!(
            writer,
            "<span class=\"pill pill-disabled\">{ABSENT}</span></span>"
        ),
    }
}

fn write_single_mode(
    mode: &ModeSpec,
    visuals: Option<&ParSheetVisuals>,
    writer: &mut impl Write,
) -> io::Result<()> {
    writer.write_all(b"<article class=\"mode-section\">\n<div class=\"mode-header\">\n<h3>Mode: <span class=\"mono\">")?;
    write_html_text(writer, &mode.mode_id)?;
    writer.write_all(b"</span></h3>\n")?;
    if mode.is_base {
        writer.write_all(b"<span class=\"pill pill-base\">Base Mode</span>\n")?;
    } else {
        writer.write_all(b"<span class=\"pill pill-overridden\">Feature Mode</span>\n")?;
    }
    writer.write_all(b"</div>\n<div class=\"inheritance-row\">\n")?;
    let inh = &mode.inheritance;
    write_inheritance_pill(writer, "Symbols", Some(inh.symbols))?;
    write_inheritance_pill(writer, "Source", Some(inh.source))?;
    write_inheritance_pill(writer, "Lines", Some(inh.lines))?;
    write_inheritance_pill(writer, "Awards", Some(inh.awards))?;
    write_inheritance_pill(writer, "Win Rules", Some(inh.win_rules))?;
    write_inheritance_pill(writer, "Grid Effects", inh.grid_effects)?;
    writer.write_all(b"</div>\n")?;

    match &mode.source {
        SourceSpec::Cyclic(matrix) => {
            writer.write_all(
                b"<h4>Reel Strip Matrix</h4>\n<p class=\"meta-note\">Strip lengths: [",
            )?;
            write_html_text(writer, &format_rows_tuple(&matrix.strip_lengths))?;
            writer.write_all("] · Total cycle: <span class=\"mono\">".as_bytes())?;
            write_html_text(writer, &matrix.total_cycle)?;
            writer.write_all(
                b"</span></p>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Symbol</th>",
            )?;
            for r in 0..matrix.strip_lengths.len() {
                write!(writer, "<th class=\"num\">Reel {}</th>", r + 1)?;
            }
            writer.write_all(b"<th class=\"num\">Total Stops</th></tr></thead>\n<tbody>\n")?;
            for row in &matrix.symbol_matrix {
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &row.symbol_id)?;
                writer.write_all(b"</td>")?;
                for (count, prob) in row.counts.iter().zip(&row.probabilities) {
                    write!(
                        writer,
                        "<td class=\"num\">{count} ({})</td>",
                        format_percent(prob)
                    )?;
                }
                writeln!(writer, "<td class=\"num\">{}</td></tr>", row.total_stops)?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;
        }
        SourceSpec::Independent(ind) => {
            writeln!(
                writer,
                "<h4>Independent Symbol Weights</h4>\n<p class=\"meta-note\">Total weight: <span class=\"mono\">{}</span></p>",
                ind.total_weight
            )?;
            writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th>Symbol</th><th class=\"num\">Weight</th><th class=\"num\">Probability</th><th class=\"num\">Exact Ratio</th><th class=\"num\">1 in N</th></tr></thead>\n<tbody>\n")?;
            for entry in &ind.weights {
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &entry.symbol_id)?;
                writeln!(
                    writer,
                    "</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>",
                    entry.weight,
                    format_percent(&entry.probability),
                    format_share_ratio(&entry.probability),
                    format_one_in(Some(&entry.one_in))
                )?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;
        }
    }

    if !mode.paytable.is_empty() {
        let counts = paytable_counts(&mode.paytable);
        writer.write_all(b"<h4>Paytable</h4>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Symbol</th><th>Roles</th>")?;
        for count in &counts {
            write!(writer, "<th class=\"num\">{count}-of-a-Kind</th>")?;
        }
        writer.write_all(b"</tr></thead>\n<tbody>\n")?;
        for row in &mode.paytable {
            writer.write_all(b"<tr><td class=\"mono\">")?;
            write_symbol(writer, visuals, &row.symbol_id)?;
            writer.write_all(b"</td><td>")?;
            if row.roles.is_empty() {
                writer.write_all(ABSENT.as_bytes())?;
            } else {
                let roles = row
                    .roles
                    .iter()
                    .map(|r| symbol_role_label(*r))
                    .collect::<Vec<_>>()
                    .join(", ");
                write_html_text(writer, &roles)?;
            }
            writer.write_all(b"</td>")?;
            for count in &counts {
                writer.write_all(b"<td class=\"num\">")?;
                match row.payouts.get(count) {
                    Some(p) => write_html_text(writer, &p.multiple)?,
                    None => writer.write_all(ABSENT.as_bytes())?,
                }
                writer.write_all(b"</td>")?;
            }
            writer.write_all(b"</tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    if !mode.lines.is_empty() {
        writer.write_all(b"<h4>Paylines</h4>\n<div class=\"table-wrap\"><table>\n<thead><tr><th>Line ID</th><th>Row Indices</th></tr></thead>\n<tbody>\n")?;
        for line in &mode.lines {
            writer.write_all(b"<tr><td class=\"mono\">")?;
            write_html_text(writer, &line.id)?;
            writer.write_all(b"</td><td class=\"mono\">[")?;
            write_html_text(writer, &format_rows_tuple(&line.rows))?;
            writer.write_all(b"]</td></tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }

    if let Some(wr) = &mode.win_rules {
        writeln!(
            writer,
            "<h4>Win Rules</h4>\n<p class=\"meta-note\">Between rules: <strong>{}</strong> · Multiplier stacking: <strong>{}</strong></p>",
            between_label(wr.between),
            stack_label(wr.stack)
        )?;
        if !wr.wilds.is_empty() {
            writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th>Wild Symbol</th><th>Excludes</th><th>Own Pay</th></tr></thead>\n<tbody>\n")?;
            for w in &wr.wilds {
                let excludes = if w.excludes.is_empty() {
                    "none".to_owned()
                } else {
                    w.excludes.join(", ")
                };
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &w.symbol_id)?;
                writer.write_all(b"</td><td class=\"mono\">")?;
                write_html_text(writer, &excludes)?;
                writeln!(
                    writer,
                    "</td><td>{}</td></tr>",
                    if w.own_pay { "yes" } else { "no" }
                )?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;
        }
        if !wr.multipliers.is_empty() {
            writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th>Multiplier Symbol</th><th class=\"num\">Factor</th><th>Scope</th></tr></thead>\n<tbody>\n")?;
            for mult in &wr.multipliers {
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &mult.symbol_id)?;
                writeln!(
                    writer,
                    "</td><td class=\"num\">{}×</td><td>{}</td></tr>",
                    mult.factor,
                    mult_scope_label(mult.scope)
                )?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;
        }
        if !wr.rules.is_empty() {
            writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th>Rule ID</th><th>Kind</th><th>Direction</th><th class=\"num\">Min</th><th class=\"num\">Priority</th><th>Within</th><th>Exclusive</th><th>Overlap</th><th>Symbols</th><th>Awards</th><th>Topology</th></tr></thead>\n<tbody>\n")?;
            for r in &wr.rules {
                let syms = if r.symbols.is_empty() {
                    "all".to_owned()
                } else {
                    r.symbols.join(", ")
                };
                let awards = if r.awards.is_empty() {
                    "mode paytable".to_owned()
                } else {
                    r.awards
                        .iter()
                        .map(|a| format!("{}={}", a.count, a.multiple))
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                let extra = match (r.adjacency, &r.patterns, r.pay_once) {
                    (Some(adj), Some(pats), _) => format!(
                        "adj: {}, patterns: {}",
                        adjacency_label(adj),
                        format_patterns_summary(pats)
                    ),
                    (Some(adj), None, _) => format!("adj: {}", adjacency_label(adj)),
                    (None, Some(pats), _) => format!("patterns: {}", format_patterns_summary(pats)),
                    (None, None, true) => "pay once per symbol".to_owned(),
                    (None, None, false) => ABSENT.to_owned(),
                };
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &r.id)?;
                writeln!(
                    writer,
                    "</td><td>{}</td><td>{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td>{}</td><td>{}</td><td>{}</td><td class=\"mono\">",
                    rule_kind_label(r.kind),
                    direction_label(r.direction),
                    r.minimum,
                    r.priority,
                    within_label(r.within),
                    if r.exclusive { "yes" } else { "no" },
                    if r.overlap { "yes" } else { "no" }
                )?;
                write_html_text(writer, &syms)?;
                writer.write_all(b"</td><td>")?;
                write_html_text(writer, &awards)?;
                writer.write_all(b"</td><td>")?;
                write_html_text(writer, &extra)?;
                writer.write_all(b"</td></tr>\n")?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;
        }
    }

    if let Some(ge) = &mode.grid_effects {
        let repeat_text = if ge.until_no_win {
            format!("{} (until no win)", repeat_label(ge.repeat))
        } else {
            repeat_label(ge.repeat).to_owned()
        };
        writeln!(
            writer,
            "<h4>Grid Effects</h4>\n<p class=\"meta-note\">Repeat: <strong>{}</strong> · Limit: <strong>{}</strong> · Refill total weight: <span class=\"mono\">{}</span></p>",
            repeat_text, ge.limit, ge.refill_total_weight
        )?;
        if !ge.cascade_multipliers.is_empty() {
            writeln!(
                writer,
                "<p class=\"meta-note\">Cascade multipliers: <strong>{}</strong> for each winning grid in turn. The last holds, and the next spin starts again.</p>",
                cascade_multiplier_steps(&ge.cascade_multipliers)
            )?;
        }
        if let Some(shift) = &ge.reel_shift {
            writer.write_all(b"<p class=\"meta-note\">")?;
            write_html_text(writer, &reel_shift_description(shift))?;
            writer.write_all(b"</p>\n")?;
        }
        if let Some(drops) = &ge.symbol_drops {
            writer.write_all(b"<p class=\"meta-note\">")?;
            write_html_text(writer, &symbol_drops_description(drops))?;
            writer.write_all(b"</p>\n")?;
        }
        if let Some(rc) = &ge.round_counter {
            writer.write_all(
                b"<p class=\"meta-note\">Paid-Round Counter: marker <span class=\"mono\">",
            )?;
            write_html_text(writer, &rc.marker_symbol_id)?;
            writer.write_all(b"</span> &rarr; wild <span class=\"mono\">")?;
            write_html_text(writer, &rc.wild_symbol_id)?;
            writeln!(
                writer,
                "</span> at threshold <strong>{}</strong> (states 0&ndash;{})</p>",
                rc.threshold,
                rc.threshold.saturating_sub(1)
            )?;
        }
        if !ge.refill.is_empty() {
            writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th>Refill Symbol</th><th class=\"num\">Weight</th><th class=\"num\">Probability</th></tr></thead>\n<tbody>\n")?;
            for entry in &ge.refill {
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &entry.symbol_id)?;
                writeln!(
                    writer,
                    "</td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>",
                    entry.weight,
                    format_percent(&entry.probability)
                )?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;
        }
        if !ge.actions.is_empty() {
            writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th>Action ID</th><th>Kind</th><th>Selection</th><th>Scope</th><th>Coin Values</th></tr></thead>\n<tbody>\n")?;
            for action in &ge.actions {
                let coin_summary = action
                    .coin_values
                    .as_ref()
                    .map(|cv| {
                        format!(
                            "EV {} ({} entries, wt {})",
                            format_share_multiple(&cv.expected_value),
                            cv.entries.len(),
                            cv.total_weight
                        )
                    })
                    .unwrap_or_else(|| ABSENT.to_owned());
                writer.write_all(b"<tr><td class=\"mono\">")?;
                write_html_text(writer, &action.id)?;
                writeln!(
                    writer,
                    "</td><td>{}</td><td class=\"mono\">",
                    action_kind_label(action.kind)
                )?;
                write_html_text(
                    writer,
                    &format!(
                        "{}{}",
                        selection_label(&action.select),
                        marker_condition(action.marker.as_deref())
                    ),
                )?;
                writeln!(
                    writer,
                    "</td><td>{}</td><td>",
                    action.scope.map(hold_scope_label).unwrap_or(ABSENT)
                )?;
                write_html_text(writer, &coin_summary)?;
                writer.write_all(b"</td></tr>\n")?;
            }
            writer.write_all(b"</tbody>\n</table></div>\n")?;

            for action in &ge.actions {
                if let Some(cv) = &action.coin_values {
                    writer.write_all(
                        "<p class=\"meta-note\"><strong>Coin Value Table — <span class=\"mono\">"
                            .as_bytes(),
                    )?;
                    write_html_text(writer, &action.id)?;
                    writeln!(
                        writer,
                        "</span>:</strong> EV {} (total weight {})</p>",
                        format_share_multiple(&cv.expected_value),
                        cv.total_weight
                    )?;
                    writer.write_all(b"<div class=\"table-wrap\"><table>\n<thead><tr><th class=\"num\">Value</th><th class=\"num\">Weight</th><th class=\"num\">Probability</th></tr></thead>\n<tbody>\n")?;
                    for entry in &cv.entries {
                        writer.write_all(b"<tr><td class=\"num\">")?;
                        write_html_text(writer, &entry.multiple)?;
                        writeln!(
                            writer,
                            "</td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>",
                            entry.weight,
                            format_percent(&entry.probability)
                        )?;
                    }
                    writer.write_all(b"</tbody>\n</table></div>\n")?;
                }
            }
        }
    }

    writer.write_all(b"</article>\n")
}

fn write_payout_ledger_appendix(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let ledgers: Vec<(&str, &DistributionSummary)> = active_distributions(sheet)
        .into_iter()
        .filter(|(_, _, s)| s.payout_ledger.is_some())
        .map(|(_, label, s)| (label, s))
        .collect();
    if ledgers.is_empty() {
        return Ok(());
    }
    let alt_cost = has_alternate_cost(sheet);
    let payout_header = if alt_cost {
        "Payout (× base)"
    } else {
        "Payout"
    };
    writer.write_all(b"<section>\n<h2>Appendix: Exact Payout Ledger</h2>\n")?;
    for (label, summary) in ledgers {
        let Some(entries) = &summary.payout_ledger else {
            continue;
        };
        writer.write_all(b"<h3>")?;
        write_html_text(writer, label)?;
        writeln!(writer, " ({} distinct payouts)</h3>", entries.len())?;
        writeln!(
            writer,
            "<div class=\"table-wrap\"><table>\n<thead><tr><th class=\"num\">{payout_header}</th><th class=\"num\">Amount (10^-6)</th><th class=\"num\">Probability</th><th class=\"num\">Exact Ratio</th><th class=\"num\">1 in N</th><th class=\"num\">RTP</th><th class=\"num\">Variance Share</th></tr></thead>\n<tbody>"
        )?;
        for entry in entries {
            writer.write_all(b"<tr><td class=\"num\">")?;
            write_html_text(writer, &with_base_unit(&entry.multiple, alt_cost))?;
            writeln!(
                writer,
                "</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td><td class=\"num\">{}</td></tr>",
                entry.payout.0,
                format_percent(&entry.probability),
                format_share_ratio(&entry.probability),
                format_one_in(Some(&entry.one_in)),
                format_percent(&entry.rtp),
                format_opt_percent(entry.variance_share.as_ref()),
            )?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }
    writer.write_all(b"</section>\n")
}

fn write_reel_strips_appendix(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let strip_modes: Vec<(&str, &[Vec<String>])> = sheet
        .modes
        .iter()
        .filter_map(|mode| match &mode.source {
            SourceSpec::Cyclic(matrix) => matrix
                .ordered_strips
                .as_deref()
                .map(|strips| (mode.mode_id.as_str(), strips)),
            SourceSpec::Independent(_) => None,
        })
        .collect();
    if strip_modes.is_empty() {
        return Ok(());
    }
    writer.write_all(b"<section>\n<h2>Appendix: Full Ordered Reel Strips</h2>\n")?;
    for (mode_id, strips) in strip_modes {
        writer.write_all(b"<h3>Mode: <span class=\"mono\">")?;
        write_html_text(writer, mode_id)?;
        writer.write_all(b"</span></h3>\n<div class=\"table-wrap\"><table>\n<thead><tr><th class=\"num\">Stop</th>")?;
        for r in 0..strips.len() {
            write!(writer, "<th>Reel {}</th>", r + 1)?;
        }
        writer.write_all(b"</tr></thead>\n<tbody>\n")?;
        let max_len = strips.iter().map(Vec::len).max().unwrap_or(0);
        for stop in 0..max_len {
            write!(writer, "<tr><td class=\"num\">{stop}</td>")?;
            for strip in strips {
                writer.write_all(b"<td class=\"mono\">")?;
                match strip.get(stop) {
                    Some(sym) => write_html_text(writer, sym)?,
                    None => writer.write_all(ABSENT.as_bytes())?,
                }
                writer.write_all(b"</td>")?;
            }
            writer.write_all(b"</tr>\n")?;
        }
        writer.write_all(b"</tbody>\n</table></div>\n")?;
    }
    writer.write_all(b"</section>\n")
}

fn write_footer(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let m = &sheet.metadata;
    writer.write_all(b"<footer class=\"running-footer\">\n<span>")?;
    writeln!(
        writer,
        "<span class=\"{}\">{}</span> · Schema v{}</span>",
        scope_badge_class(sheet.scope),
        scope_label(sheet.scope),
        sheet.schema_version
    )?;
    writer.write_all(b"<span>mathHash: <span class=\"mono\">")?;
    write_html_text(writer, &m.math_hash)?;
    writer.write_all(b"</span>")?;
    if let Some(run_hash) = m.run_hash.as_deref() {
        writer.write_all(" · runHash: <span class=\"mono\">".as_bytes())?;
        write_html_text(writer, run_hash)?;
        writer.write_all(b"</span>")?;
    }
    writer.write_all(b"</span>\n</footer>\n")
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn escapes_all_html_entities_and_control_chars() {
        let payload = "<script>alert(\"x\" & 'y')</script>\r\n\x00\x07";
        let escaped = escape_html(payload);
        assert_eq!(
            escaped,
            "&lt;script&gt;alert(&quot;x&quot; &amp; &#39;y&#39;)&lt;/script&gt;  "
        );
        assert!(!escaped.contains('<'));
        assert!(!escaped.contains('>'));
        assert!(!escaped.contains('"'));
        assert!(!escaped.contains('\''));
        assert!(!escaped.chars().any(char::is_control));
    }
}
