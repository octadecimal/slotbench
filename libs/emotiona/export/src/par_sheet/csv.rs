//! Deterministic RFC-4180 multi-section CSV renderer for [`ParSheet`].

use std::{
    borrow::Cow,
    io::{self, Write},
};

use super::{
    DistributionSummary, FeatureBehaviorSpec, NaturalDistribution, ParSheet, SourceSpec,
    format::{
        action_kind_label, active_distributions, adjacency_label, between_label,
        coverage_scope_label, direction_label, eligibility_code, event_capability_label,
        format_amount_multiple, format_award_multiple, format_decimal_share, format_f64,
        format_inactive_cells, format_mode_path, format_multiplier_config, format_patterns_summary,
        format_percent_number, format_rows_tuple, format_share_ratio, has_alternate_cost,
        hold_scope_label, inheritance_label, mult_scope_label, payout_status_label,
        policy_kind_label, repeat_label, retention_policy_label, rule_kind_label, scope_code,
        selection_label, stack_label, symbol_role_label, trigger_timing_label,
        wager_mode_kind_label, with_base_unit, within_label,
    },
    modes::{
        cascade_multiplier_steps, marker_condition, reel_shift_description,
        symbol_drops_description,
    },
};

use crate::visual_kit::ParSheetVisuals;

enum Cell<'a> {
    /// Known-safe static schema label, enum token, or formatted numeric label.
    Label(&'a str),
    /// Owned known-safe formatted label (e.g. wager multiple `4×`, numeric tuple).
    OwnedLabel(String),
    /// Untrusted free-text or identifier cell; always formula-neutralized.
    Text(&'a str),
    /// Owned untrusted free-text or identifier cell; always formula-neutralized.
    OwnedText(String),
    /// Genuinely numeric cell (including signed numbers like negative skewness); never prefixed.
    Numeric(String),
    /// Absent / empty value.
    Empty,
}

fn is_formula_trigger(ch: char) -> bool {
    matches!(ch, '=' | '+' | '-' | '@' | '\t' | '\r' | '\n')
}

/// Returns `true` when `value` could be interpreted as a spreadsheet formula or leading control
/// sequence by Excel, LibreOffice Calc, or Google Sheets.
pub(crate) fn needs_formula_neutralization(value: &str) -> bool {
    for ch in value.chars() {
        if is_formula_trigger(ch) || ch.is_control() {
            return true;
        }
        if !ch.is_whitespace() {
            return false;
        }
    }
    false
}

/// Neutralize a free-text or identifier CSV cell by prefixing `'` when formula-triggering.
pub(crate) fn neutralize_csv_text(value: &str) -> Cow<'_, str> {
    if needs_formula_neutralization(value) {
        let mut prefixed = String::with_capacity(value.len() + 1);
        prefixed.push('\'');
        prefixed.push_str(value);
        Cow::Owned(prefixed)
    } else {
        Cow::Borrowed(value)
    }
}

fn write_quoted_field(writer: &mut impl Write, raw: &str) -> io::Result<()> {
    let needs_quotes = raw
        .bytes()
        .any(|b| matches!(b, b',' | b'"' | b'\r' | b'\n' | b'\t'))
        || raw.starts_with(' ')
        || raw.ends_with(' ');
    if !needs_quotes {
        return writer.write_all(raw.as_bytes());
    }
    writer.write_all(b"\"")?;
    let mut first = true;
    for part in raw.split('"') {
        if !first {
            writer.write_all(b"\"\"")?;
        }
        first = false;
        writer.write_all(part.as_bytes())?;
    }
    writer.write_all(b"\"")
}

fn write_row(writer: &mut impl Write, cells: &[Cell<'_>]) -> io::Result<()> {
    for (idx, cell) in cells.iter().enumerate() {
        if idx > 0 {
            writer.write_all(b",")?;
        }
        match cell {
            Cell::Label(s) => write_quoted_field(writer, s)?,
            Cell::OwnedLabel(s) => write_quoted_field(writer, s)?,
            Cell::Text(s) => {
                let safe = neutralize_csv_text(s);
                write_quoted_field(writer, safe.as_ref())?;
            }
            Cell::OwnedText(s) => {
                let safe = neutralize_csv_text(s);
                write_quoted_field(writer, safe.as_ref())?;
            }
            Cell::Numeric(s) => write_quoted_field(writer, s)?,
            Cell::Empty => {}
        }
    }
    writer.write_all(b"\r\n")
}

fn write_section_header(
    writer: &mut impl Write,
    first_section: &mut bool,
    section: &str,
    columns: &[&str],
) -> io::Result<()> {
    if !*first_section {
        writer.write_all(b"\r\n")?;
    }
    *first_section = false;
    write_row(writer, &[Cell::Label(section)])?;
    let header_cells: Vec<Cell<'_>> = columns.iter().map(|c| Cell::Label(c)).collect();
    write_row(writer, &header_cells)
}

fn opt_text(value: Option<&str>) -> Cell<'_> {
    match value {
        Some(v) => Cell::Text(v),
        None => Cell::Empty,
    }
}

fn opt_numeric_f64(value: Option<f64>, decimals: usize) -> Cell<'static> {
    match value {
        Some(v) => Cell::Numeric(format_f64(v, decimals)),
        None => Cell::Empty,
    }
}

fn opt_numeric_percent(value: Option<&emotiona_contract::Share>) -> Cell<'static> {
    match value {
        Some(s) => Cell::Numeric(format_percent_number(s)),
        None => Cell::Empty,
    }
}

fn opt_numeric_share(value: Option<&emotiona_contract::Share>, decimals: usize) -> Cell<'static> {
    match value {
        Some(s) => Cell::Numeric(format_decimal_share(s, decimals)),
        None => Cell::Empty,
    }
}

/// Render a [`ParSheet`] into a deterministic RFC-4180 multi-section CSV workbook.
pub fn render_csv(sheet: &ParSheet) -> String {
    let mut buffer = Vec::with_capacity(8 * 1024);
    write_csv(sheet, &mut buffer).expect("writing CSV to Vec<u8> cannot fail");
    String::from_utf8(buffer).expect("CSV renderer emits valid UTF-8")
}

/// Stream a [`ParSheet`] as a deterministic RFC-4180 multi-section CSV workbook into `writer`.
pub fn write_csv(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let mut first_section = true;

    write_metadata_section(sheet, writer, &mut first_section)?;
    if let Some(visuals) = &sheet.visuals {
        write_visuals_sections(visuals, writer, &mut first_section)?;
    }
    write_distributions_section(sheet, writer, &mut first_section)?;
    write_tail_odds_section(sheet, writer, &mut first_section)?;
    write_payout_bands_section(sheet, writer, &mut first_section)?;
    write_breakdown_sections(sheet, writer, &mut first_section)?;
    write_verification_sections(sheet, writer, &mut first_section)?;
    write_features_section(sheet, writer, &mut first_section)?;
    write_conversion_section(sheet, writer, &mut first_section)?;
    write_modes_sections(sheet, writer, &mut first_section)?;
    write_payout_ledger_section(sheet, writer, &mut first_section)?;
    write_ordered_reel_strips_section(sheet, writer, &mut first_section)?;

    Ok(())
}

fn write_metadata_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    write_section_header(writer, first_section, "[METADATA]", &["field", "value"])?;
    let m = &sheet.metadata;
    write_row(
        writer,
        &[
            Cell::Label("schema_version"),
            Cell::Numeric(sheet.schema_version.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[Cell::Label("scope"), Cell::Label(scope_code(sheet.scope))],
    )?;
    write_row(writer, &[Cell::Label("title"), Cell::Text(&m.title)])?;
    write_row(
        writer,
        &[Cell::Label("definition_id"), Cell::Text(&m.definition_id)],
    )?;
    write_row(
        writer,
        &[Cell::Label("base_mode_id"), Cell::Text(&m.base_mode_id)],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("evaluator_version"),
            Cell::Numeric(m.evaluator_version.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("stream_version"),
            Cell::Numeric(m.stream_version.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("reels"),
            Cell::Numeric(m.dimensions.reels.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("rows"),
            Cell::Numeric(m.dimensions.rows.to_string()),
        ],
    )?;
    if let Some(layout) = &m.layout {
        write_row(
            writer,
            &[
                Cell::Label("layout_heights"),
                Cell::OwnedLabel(format_rows_tuple(&layout.heights)),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("layout_inactive"),
                Cell::OwnedLabel(format_inactive_cells(&layout.inactive)),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("layout_active_cells"),
                Cell::Numeric(layout.active_cells.to_string()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("layout_total_cells"),
                Cell::Numeric(layout.total_cells.to_string()),
            ],
        )?;
    }
    let alt_cost = has_alternate_cost(sheet);
    if let Some(wager_mode) = &m.wager_mode {
        write_row(
            writer,
            &[
                Cell::Label("wager_mode_kind"),
                Cell::Label(wager_mode_kind_label(wager_mode)),
            ],
        )?;
        write_row(
            writer,
            &[Cell::Label("wager_mode_id"), Cell::Text(wager_mode.id())],
        )?;
        if let Some(feature_mode_id) = wager_mode.feature_mode_id() {
            write_row(
                writer,
                &[
                    Cell::Label("wager_feature_mode_id"),
                    Cell::Text(feature_mode_id),
                ],
            )?;
        }
        write_row(
            writer,
            &[
                Cell::Label("wager_amount"),
                Cell::Numeric(wager_mode.cost().0.to_string()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("wager_multiple"),
                Cell::OwnedLabel(format!(
                    "{} base",
                    format_amount_multiple(wager_mode.cost())
                )),
            ],
        )?;
        if alt_cost {
            write_row(
                writer,
                &[
                    Cell::Label("multiple_units"),
                    Cell::Label(
                        "payouts and cap in base wager multiples (× base); return moments, bands, and tail odds in paid wager multiples (× cost)",
                    ),
                ],
            )?;
        }
    }
    write_row(
        writer,
        &[
            Cell::Label("cap_amount"),
            m.cap
                .map(|c| Cell::Numeric(c.0.to_string()))
                .unwrap_or(Cell::Empty),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("cap_multiple"),
            m.cap_multiple
                .as_deref()
                .map(|c| {
                    if alt_cost {
                        Cell::OwnedLabel(with_base_unit(c, true))
                    } else {
                        Cell::Label(c)
                    }
                })
                .unwrap_or(Cell::Empty),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("maximum_return_policy"),
            Cell::Label(
                m.maximum_return_policy
                    .map(|p| policy_kind_label(p.kind))
                    .unwrap_or("hard-stop"),
            ),
        ],
    )?;
    let caps = m
        .required_event_capabilities
        .iter()
        .map(|c| event_capability_label(*c))
        .collect::<Vec<_>>()
        .join(";");
    write_row(
        writer,
        &[
            Cell::Label("required_event_capabilities"),
            if caps.is_empty() {
                Cell::Empty
            } else {
                Cell::OwnedLabel(caps)
            },
        ],
    )?;
    write_row(
        writer,
        &[Cell::Label("math_hash"), Cell::Text(&m.math_hash)],
    )?;
    write_row(
        writer,
        &[Cell::Label("plan_hash"), opt_text(m.plan_hash.as_deref())],
    )?;
    write_row(
        writer,
        &[Cell::Label("run_hash"), opt_text(m.run_hash.as_deref())],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("distribution_hash"),
            opt_text(m.distribution_hash.as_deref()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("target_hash"),
            opt_text(m.target_hash.as_deref()),
        ],
    )?;
    if let Some(prov) = &m.provenance {
        write_row(
            writer,
            &[Cell::Label("run_id"), opt_text(prov.run_id.as_deref())],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("revision_id"),
                opt_text(prov.revision_id.as_deref()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("input_digest"),
                opt_text(prov.input_digest.as_deref()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("result_digest"),
                opt_text(prov.result_digest.as_deref()),
            ],
        )?;
    }
    Ok(())
}

fn write_visuals_sections(
    visuals: &ParSheetVisuals,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    write_section_header(writer, first_section, "[VISUAL_THEME]", &["field", "value"])?;
    let theme = &visuals.theme_kit;
    let mut field =
        |name: &str, value: &str| write_row(writer, &[Cell::Label(name), Cell::Text(value)]);
    field("preset_id", theme.preset_id.as_str())?;
    field("symbol_frame", theme.symbol_frame.as_str())?;
    field("badge_style", theme.badge_style.as_str())?;
    field("default_artwork_fit", theme.default_artwork_fit.as_str())?;
    for (token, color) in theme.palette.entries() {
        field(&format!("palette.{token}"), color)?;
    }
    if let Some((id, logo)) = visuals.logo() {
        field("logo_asset_id", id)?;
        field("logo_mime_type", logo.mime_type.as_str())?;
        field("logo_width", &logo.width.to_string())?;
        field("logo_height", &logo.height.to_string())?;
        field("logo_bytes", &logo.bytes.to_string())?;
    }

    if visuals.symbols.is_empty() {
        return Ok(());
    }
    write_section_header(
        writer,
        first_section,
        "[SYMBOL_VISUALS]",
        &[
            "symbol_id",
            "name",
            "color",
            "icon",
            "asset_id",
            "mime_type",
            "width",
            "height",
            "bytes",
            "fit",
        ],
    )?;
    for symbol in &visuals.symbols {
        let asset = symbol
            .asset_id
            .as_ref()
            .and_then(|id| visuals.assets.get(id));
        let number = |value: Option<String>| value.map_or(Cell::Empty, Cell::Numeric);
        write_row(
            writer,
            &[
                Cell::Text(&symbol.id),
                Cell::Text(&symbol.name),
                opt_text(symbol.color.as_deref()),
                opt_text(symbol.icon.as_deref()),
                opt_text(symbol.asset_id.as_deref()),
                opt_text(asset.map(|asset| asset.mime_type.as_str())),
                number(asset.map(|asset| asset.width.to_string())),
                number(asset.map(|asset| asset.height.to_string())),
                number(asset.map(|asset| asset.bytes.to_string())),
                opt_text(asset.map(|_| visuals.fit(symbol).as_str())),
            ],
        )?;
    }
    Ok(())
}

fn write_distributions_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    write_section_header(
        writer,
        first_section,
        "[DISTRIBUTIONS]",
        &[
            "distribution",
            "status",
            "combinations",
            "clipped_at_cap",
            "uncapped_max_multiple",
            "coverage_pct",
            "missing_pct",
            "rtp_pct",
            "rtp_ratio",
            "mean_multiple",
            "hit_rate_pct",
            "profit_rate_pct",
            "break_even_rate_pct",
            "partial_return_rate_pct",
            "zero_win_rate_pct",
            "variance_ratio",
            "standard_deviation",
            "volatility_index",
            "coefficient_of_variation",
            "skewness",
            "p50_multiple",
            "p95_multiple",
            "p99_multiple",
            "max_observed_multiple",
            "cap_frequency_pct",
        ],
    )?;

    let alt_cost = has_alternate_cost(sheet);
    match &sheet.natural {
        NaturalDistribution::Enumerated {
            combinations,
            clipped_at_cap,
            uncapped_maximum,
            summary,
        } => {
            write_distribution_row(
                writer,
                "natural",
                "enumerated",
                Some(combinations.as_str()),
                Some(*clipped_at_cap),
                uncapped_maximum.map(|u| with_base_unit(&format_award_multiple(u), alt_cost)),
                Some(summary.as_ref()),
                alt_cost,
            )?;
        }
        NaturalDistribution::MultiSpin { .. } => {
            write_distribution_row(
                writer,
                "natural",
                "multi-spin",
                None,
                None,
                None,
                None,
                alt_cost,
            )?;
        }
        NaturalDistribution::CombinationLimitExceeded { combinations, .. } => {
            write_distribution_row(
                writer,
                "natural",
                "combination-limit-exceeded",
                Some(combinations.as_str()),
                None,
                None,
                None,
                alt_cost,
            )?;
        }
        NaturalDistribution::UnsupportedEvaluator { .. } => {
            write_distribution_row(
                writer,
                "natural",
                "unsupported-evaluator",
                None,
                None,
                None,
                None,
                alt_cost,
            )?;
        }
    }

    if let Some(planned) = &sheet.planned {
        write_distribution_row(
            writer,
            "planned",
            "summary",
            None,
            None,
            None,
            Some(planned),
            alt_cost,
        )?;
    }
    if let Some(final_pool) = &sheet.final_pool {
        write_distribution_row(
            writer,
            "final-pool",
            "summary",
            None,
            None,
            None,
            Some(final_pool),
            alt_cost,
        )?;
    }

    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn write_distribution_row(
    writer: &mut impl Write,
    name: &str,
    status: &str,
    combinations: Option<&str>,
    clipped_at_cap: Option<bool>,
    uncapped_max: Option<String>,
    summary: Option<&DistributionSummary>,
    alt_cost: bool,
) -> io::Result<()> {
    let Some(s) = summary else {
        return write_row(
            writer,
            &[
                Cell::Label(name),
                Cell::Label(status),
                combinations
                    .map(|c| Cell::Numeric(c.to_owned()))
                    .unwrap_or(Cell::Empty),
                clipped_at_cap
                    .map(|b| Cell::Label(if b { "true" } else { "false" }))
                    .unwrap_or(Cell::Empty),
                uncapped_max.map(Cell::OwnedLabel).unwrap_or(Cell::Empty),
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
                Cell::Empty,
            ],
        );
    };

    write_row(
        writer,
        &[
            Cell::Label(name),
            Cell::Label(status),
            combinations
                .map(|c| Cell::Numeric(c.to_owned()))
                .unwrap_or(Cell::Empty),
            clipped_at_cap
                .map(|b| Cell::Label(if b { "true" } else { "false" }))
                .unwrap_or(Cell::Empty),
            uncapped_max.map(Cell::OwnedLabel).unwrap_or(Cell::Empty),
            Cell::Numeric(format_percent_number(&s.coverage)),
            Cell::Numeric(format_percent_number(&s.missing)),
            Cell::Numeric(format_percent_number(&s.rtp)),
            Cell::Numeric(format_share_ratio(&s.rtp)),
            opt_numeric_share(s.mean.as_ref(), 6),
            Cell::Numeric(format_percent_number(&s.hit_rate)),
            Cell::Numeric(format_percent_number(&s.profit_rate)),
            Cell::Numeric(format_percent_number(&s.break_even_rate)),
            Cell::Numeric(format_percent_number(&s.partial_return_rate)),
            Cell::Numeric(format_percent_number(&s.zero_win_rate)),
            s.variance
                .as_ref()
                .map(|v| Cell::Numeric(format_share_ratio(v)))
                .unwrap_or(Cell::Empty),
            opt_numeric_f64(s.standard_deviation, 6),
            opt_numeric_f64(s.volatility_index, 6),
            opt_numeric_f64(s.coefficient_of_variation, 6),
            opt_numeric_f64(s.skewness, 6),
            s.quantiles
                .map(|q| Cell::OwnedLabel(with_base_unit(&format_award_multiple(q.p50), alt_cost)))
                .unwrap_or(Cell::Empty),
            s.quantiles
                .map(|q| Cell::OwnedLabel(with_base_unit(&format_award_multiple(q.p95), alt_cost)))
                .unwrap_or(Cell::Empty),
            s.quantiles
                .map(|q| Cell::OwnedLabel(with_base_unit(&format_award_multiple(q.p99), alt_cost)))
                .unwrap_or(Cell::Empty),
            s.max_observed_multiple
                .as_deref()
                .map(|m| {
                    if alt_cost {
                        Cell::OwnedLabel(with_base_unit(m, true))
                    } else {
                        Cell::Label(m)
                    }
                })
                .unwrap_or(Cell::Empty),
            opt_numeric_percent(s.cap_frequency.as_ref()),
        ],
    )
}

fn write_tail_odds_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    let dists = active_distributions(sheet);
    if dists.is_empty() {
        return Ok(());
    }
    write_section_header(
        writer,
        first_section,
        "[TAIL_ODDS]",
        &[
            "distribution",
            "threshold",
            "threshold_amount",
            "inclusive",
            "probability_pct",
            "probability_ratio",
            "one_in",
        ],
    )?;
    for (code, _, summary) in dists {
        for odd in &summary.tail_odds {
            write_row(
                writer,
                &[
                    Cell::Label(code),
                    Cell::Label(&odd.label),
                    Cell::Numeric(odd.threshold.0.to_string()),
                    Cell::Label(if odd.inclusive { "true" } else { "false" }),
                    Cell::Numeric(format_percent_number(&odd.probability)),
                    Cell::Numeric(format_share_ratio(&odd.probability)),
                    opt_numeric_share(odd.one_in.as_ref(), 4),
                ],
            )?;
        }
    }
    Ok(())
}

fn write_payout_bands_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    let dists = active_distributions(sheet);
    if dists.is_empty() {
        return Ok(());
    }
    write_section_header(
        writer,
        first_section,
        "[PAYOUT_BANDS]",
        &[
            "distribution",
            "band",
            "lower_amount",
            "upper_exclusive_amount",
            "outcome_count",
            "probability_pct",
            "probability_ratio",
            "rtp_pct",
            "rtp_ratio",
            "mean_multiple",
            "variance_share_pct",
        ],
    )?;
    for (code, _, summary) in dists {
        for band in &summary.payout_bands {
            write_row(
                writer,
                &[
                    Cell::Label(code),
                    Cell::Label(&band.label),
                    Cell::Numeric(band.lower.0.to_string()),
                    band.upper_exclusive
                        .map(|u| Cell::Numeric(u.0.to_string()))
                        .unwrap_or(Cell::Empty),
                    Cell::Numeric(band.outcome_count.to_string()),
                    Cell::Numeric(format_percent_number(&band.probability)),
                    Cell::Numeric(format_share_ratio(&band.probability)),
                    Cell::Numeric(format_percent_number(&band.rtp)),
                    Cell::Numeric(format_share_ratio(&band.rtp)),
                    opt_numeric_share(band.mean.as_ref(), 6),
                    opt_numeric_percent(band.variance_share.as_ref()),
                ],
            )?;
        }
    }
    Ok(())
}

fn write_breakdown_sections(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    let Some(bd) = &sheet.breakdown else {
        return Ok(());
    };
    write_section_header(
        writer,
        first_section,
        "[BREAKDOWN_OVERVIEW]",
        &["metric", "value"],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("coverage_pct"),
            Cell::Numeric(format_percent_number(&bd.coverage)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("missing_pct"),
            Cell::Numeric(format_percent_number(&bd.missing)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("credited_rtp_pct"),
            Cell::Numeric(format_percent_number(&bd.credited_rtp)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("credited_rtp_ratio"),
            Cell::Numeric(format_share_ratio(&bd.credited_rtp)),
        ],
    )?;
    write_row(
        writer,
        &[Cell::Label("seeds"), Cell::Numeric(bd.seeds.to_string())],
    )?;
    write_row(
        writer,
        &[Cell::Label("grids"), Cell::Numeric(bd.grids.to_string())],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("patterns"),
            Cell::Numeric(bd.patterns.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("experiences"),
            Cell::Numeric(bd.experiences.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("unexamined_probability_pct"),
            Cell::Numeric(format_percent_number(&bd.unexamined_budget.probability)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("unexamined_rtp_pct"),
            Cell::Numeric(format_percent_number(&bd.unexamined_budget.rtp)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("unexamined_complete"),
            Cell::Label(if bd.unexamined_budget.is_complete {
                "true"
            } else {
                "false"
            }),
        ],
    )?;

    if !bd.mode_rtp.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[BREAKDOWN_MODES]",
            &["mode_path", "rtp_pct", "rtp_ratio", "share_of_rtp_pct"],
        )?;
        for entry in &bd.mode_rtp {
            write_row(
                writer,
                &[
                    Cell::OwnedText(format_mode_path(&entry.mode_path)),
                    Cell::Numeric(format_percent_number(&entry.rtp)),
                    Cell::Numeric(format_share_ratio(&entry.rtp)),
                    opt_numeric_percent(entry.share_of_rtp.as_ref()),
                ],
            )?;
        }
    }

    if !bd.feature_performance.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[BREAKDOWN_FEATURES]",
            &[
                "mode_path",
                "entry_probability_pct",
                "one_in",
                "visits_per_round",
                "retriggers_per_round",
                "resets_per_round",
                "rtp_pct",
                "avg_win_per_entry_multiple",
            ],
        )?;
        for fp in &bd.feature_performance {
            write_row(
                writer,
                &[
                    Cell::OwnedText(format_mode_path(&fp.mode_path)),
                    Cell::Numeric(format_percent_number(&fp.entry_probability)),
                    opt_numeric_share(fp.one_in.as_ref(), 4),
                    Cell::Numeric(format_decimal_share(&fp.visits_per_round, 6)),
                    Cell::Numeric(format_decimal_share(&fp.retriggers_per_round, 6)),
                    Cell::Numeric(format_decimal_share(&fp.resets_per_round, 6)),
                    Cell::Numeric(format_percent_number(&fp.rtp)),
                    opt_numeric_share(fp.avg_win_per_entry.as_ref(), 6),
                ],
            )?;
        }
    }

    if bd
        .feature_performance
        .iter()
        .any(|fp| fp.conversion.is_some())
    {
        write_section_header(
            writer,
            first_section,
            "[BREAKDOWN_CONVERSION]",
            &[
                "mode_path",
                "stage_1_pct",
                "stage_2_pct",
                "stage_3_pct",
                "stage_4_pct",
                "spins_granted_per_round",
            ],
        )?;
        for fp in &bd.feature_performance {
            let Some(conversion) = &fp.conversion else {
                continue;
            };
            let mut row = vec![Cell::OwnedText(format_mode_path(&fp.mode_path))];
            row.extend(
                conversion
                    .stage_probability
                    .iter()
                    .map(|reach| Cell::Numeric(format_percent_number(reach))),
            );
            row.push(Cell::Numeric(format_decimal_share(
                &conversion.spins_granted_per_round,
                6,
            )));
            write_row(writer, &row)?;
        }
    }

    if !bd.symbol_rtp.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[BREAKDOWN_SYMBOLS]",
            &["symbol_id", "rtp_pct", "rtp_ratio", "share_of_rtp_pct"],
        )?;
        for entry in &bd.symbol_rtp {
            write_row(
                writer,
                &[
                    Cell::Text(&entry.symbol_id),
                    Cell::Numeric(format_percent_number(&entry.rtp)),
                    Cell::Numeric(format_share_ratio(&entry.rtp)),
                    opt_numeric_percent(entry.share_of_rtp.as_ref()),
                ],
            )?;
        }
    }

    if !bd.rule_rtp.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[BREAKDOWN_RULES]",
            &[
                "mode_path",
                "rule_id",
                "rtp_pct",
                "rtp_ratio",
                "share_of_rtp_pct",
            ],
        )?;
        for entry in &bd.rule_rtp {
            write_row(
                writer,
                &[
                    Cell::OwnedText(format_mode_path(&entry.mode_path)),
                    opt_text(entry.rule_id.as_deref()),
                    Cell::Numeric(format_percent_number(&entry.rtp)),
                    Cell::Numeric(format_share_ratio(&entry.rtp)),
                    opt_numeric_percent(entry.share_of_rtp.as_ref()),
                ],
            )?;
        }
    }

    if !bd.awards.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[BREAKDOWN_AWARDS]",
            &[
                "mode_path",
                "rule_id",
                "line_id",
                "symbol_id",
                "rtp_pct",
                "rtp_ratio",
                "share_of_rtp_pct",
            ],
        )?;
        for entry in &bd.awards {
            write_row(
                writer,
                &[
                    Cell::OwnedText(format_mode_path(&entry.mode_path)),
                    opt_text(entry.rule_id.as_deref()),
                    opt_text(entry.line_id.as_deref()),
                    opt_text(entry.symbol_id.as_deref()),
                    Cell::Numeric(format_percent_number(&entry.rtp)),
                    Cell::Numeric(format_share_ratio(&entry.rtp)),
                    opt_numeric_percent(entry.share_of_rtp.as_ref()),
                ],
            )?;
        }
    }

    if !bd.tags.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[BREAKDOWN_TAGS]",
            &["tag", "rtp_pct", "rtp_ratio", "share_of_rtp_pct"],
        )?;
        for entry in &bd.tags {
            write_row(
                writer,
                &[
                    Cell::Text(&entry.tag),
                    Cell::Numeric(format_percent_number(&entry.rtp)),
                    Cell::Numeric(format_share_ratio(&entry.rtp)),
                    opt_numeric_percent(entry.share_of_rtp.as_ref()),
                ],
            )?;
        }
    }

    Ok(())
}

fn write_verification_sections(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    let Some(v) = &sheet.verification else {
        return Ok(());
    };
    write_section_header(writer, first_section, "[VERIFICATION]", &["field", "value"])?;
    write_row(
        writer,
        &[
            Cell::Label("eligibility"),
            Cell::Label(eligibility_code(v.eligibility)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("searched_seeds"),
            Cell::Numeric(v.searched_seeds.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("seed_budget"),
            Cell::Numeric(v.seed_budget.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("retained_seeds"),
            Cell::Numeric(v.retained_seeds.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("unclassified_attempts"),
            Cell::Numeric(v.unclassified_attempts.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("retention_policy"),
            Cell::Label(retention_policy_label(v.retention_policy)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("saturated"),
            Cell::Label(if v.saturated { "true" } else { "false" }),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("missing_probability_pct"),
            Cell::Numeric(format_percent_number(&v.missing_probability)),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("covered_buckets"),
            Cell::Numeric(v.covered_buckets.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("total_buckets"),
            Cell::Numeric(v.total_buckets.to_string()),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("has_pattern_pins"),
            Cell::Label(if v.has_pattern_pins { "true" } else { "false" }),
        ],
    )?;
    write_row(
        writer,
        &[
            Cell::Label("has_diversity_fits"),
            Cell::Label(if v.has_diversity_fits {
                "true"
            } else {
                "false"
            }),
        ],
    )?;

    if let Some(mr) = &v.maximum_return {
        write_row(
            writer,
            &[
                Cell::Label("max_return_policy"),
                Cell::Label(policy_kind_label(mr.policy.kind)),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("max_return_at_or_above_limit"),
                Cell::Numeric(mr.at_or_above_limit.to_string()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("max_return_over_limit"),
                Cell::Numeric(mr.over_limit.to_string()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("max_return_clipped"),
                Cell::Numeric(mr.clipped.to_string()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("max_return_excluded"),
                Cell::Numeric(mr.excluded.to_string()),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("max_return_raw_maximum"),
                mr.raw_maximum
                    .map(|a| Cell::OwnedLabel(format_award_multiple(a)))
                    .unwrap_or(Cell::Empty),
            ],
        )?;
        write_row(
            writer,
            &[
                Cell::Label("max_return_credited_maximum"),
                mr.credited_maximum
                    .map(|a| Cell::OwnedLabel(format_award_multiple(a)))
                    .unwrap_or(Cell::Empty),
            ],
        )?;
    }

    if !v.blocking_reasons.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[VERIFICATION_BLOCKING_REASONS]",
            &["index", "reason"],
        )?;
        for (idx, reason) in v.blocking_reasons.iter().enumerate() {
            write_row(
                writer,
                &[Cell::Numeric(idx.to_string()), Cell::Text(reason)],
            )?;
        }
    }

    if !v.seed_shortfalls.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[VERIFICATION_SEED_SHORTFALLS]",
            &[
                "scope",
                "lower_multiple",
                "upper_multiple",
                "required_seeds",
                "actual_seeds",
            ],
        )?;
        for sf in &v.seed_shortfalls {
            write_row(
                writer,
                &[
                    Cell::Label(coverage_scope_label(sf.scope)),
                    Cell::OwnedLabel(format_amount_multiple(sf.lower)),
                    Cell::OwnedLabel(format_amount_multiple(sf.upper)),
                    Cell::Numeric(sf.required.0.to_string()),
                    Cell::Numeric(sf.actual.0.to_string()),
                ],
            )?;
        }
    }

    if !v.shortfalls.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[VERIFICATION_DIVERSITY_SHORTFALLS]",
            &[
                "scope",
                "lower_multiple",
                "upper_multiple",
                "required_seeds",
                "actual_seeds",
                "required_grids",
                "actual_grids",
                "required_patterns",
                "actual_patterns",
                "required_experiences",
                "actual_experiences",
            ],
        )?;
        for sf in &v.shortfalls {
            write_row(
                writer,
                &[
                    Cell::Label(coverage_scope_label(sf.scope)),
                    Cell::OwnedLabel(format_amount_multiple(sf.lower)),
                    Cell::OwnedLabel(format_amount_multiple(sf.upper)),
                    Cell::Numeric(sf.required.distinct_seeds.to_string()),
                    Cell::Numeric(sf.actual.distinct_seeds.to_string()),
                    Cell::Numeric(sf.required.grids.to_string()),
                    Cell::Numeric(sf.actual.grids.to_string()),
                    Cell::Numeric(sf.required.patterns.to_string()),
                    Cell::Numeric(sf.actual.patterns.to_string()),
                    Cell::Numeric(sf.required.experiences.to_string()),
                    Cell::Numeric(sf.actual.experiences.to_string()),
                ],
            )?;
        }
    }

    if !v.buckets.is_empty() {
        write_section_header(
            writer,
            first_section,
            "[VERIFICATION_BUCKETS]",
            &[
                "payout_amount",
                "payout_multiple",
                "probability_pct",
                "probability_ratio",
                "retained_seeds",
                "min_seeds",
                "min_grids",
                "min_patterns",
                "min_experiences",
                "missing_status",
                "retention_cap",
                "saturated",
            ],
        )?;
        for b in &v.buckets {
            write_row(
                writer,
                &[
                    Cell::Numeric(b.payout.0.to_string()),
                    Cell::Label(&b.multiple),
                    Cell::Numeric(format_percent_number(&b.probability)),
                    Cell::Numeric(format_share_ratio(&b.probability)),
                    Cell::Numeric(b.retained_seeds.to_string()),
                    Cell::Numeric(b.diversity.distinct_seeds.to_string()),
                    Cell::Numeric(b.diversity.grids.to_string()),
                    Cell::Numeric(b.diversity.patterns.to_string()),
                    Cell::Numeric(b.diversity.experiences.to_string()),
                    b.missing_status
                        .map(|s| Cell::Label(payout_status_label(s)))
                        .unwrap_or(Cell::Empty),
                    b.retention_cap
                        .map(|c| Cell::Numeric(c.to_string()))
                        .unwrap_or(Cell::Empty),
                    Cell::Label(if b.saturated { "true" } else { "false" }),
                ],
            )?;
        }
    }

    Ok(())
}

fn write_features_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    if sheet.features.is_empty() {
        return Ok(());
    }
    write_section_header(
        writer,
        first_section,
        "[FEATURES]",
        &[
            "mode_id",
            "priority",
            "trigger_symbol_id",
            "trigger_from",
            "entry_threshold",
            "timing",
            "behavior_kind",
            "initial_spins",
            "retrigger_threshold",
            "retrigger_spins",
            "carry_trigger_holds",
            "full_grid_bonus_multiple",
            "multiplier",
        ],
    )?;
    for f in &sheet.features {
        let from_joined = f.trigger.from.join(";");
        match &f.behavior {
            FeatureBehaviorSpec::Additive {
                initial_spins,
                retrigger_threshold,
                retrigger_spins,
                multiplier,
            } => {
                write_row(
                    writer,
                    &[
                        Cell::Text(&f.mode_id),
                        Cell::Numeric(f.priority.to_string()),
                        Cell::Text(&f.trigger.symbol_id),
                        Cell::OwnedText(from_joined),
                        Cell::Numeric(f.trigger.entry_threshold.to_string()),
                        Cell::Label(trigger_timing_label(f.trigger.timing)),
                        Cell::Label("additive"),
                        Cell::Numeric(initial_spins.to_string()),
                        Cell::Numeric(retrigger_threshold.to_string()),
                        Cell::Numeric(retrigger_spins.to_string()),
                        Cell::Empty,
                        Cell::Empty,
                        Cell::OwnedLabel(format_multiplier_config(multiplier)),
                    ],
                )?;
            }
            FeatureBehaviorSpec::SymbolConversion { initial_spins, .. } => {
                write_row(
                    writer,
                    &[
                        Cell::Text(&f.mode_id),
                        Cell::Numeric(f.priority.to_string()),
                        Cell::Text(&f.trigger.symbol_id),
                        Cell::OwnedText(from_joined),
                        Cell::Numeric(f.trigger.entry_threshold.to_string()),
                        Cell::Label(trigger_timing_label(f.trigger.timing)),
                        Cell::Label("symbol-conversion"),
                        Cell::Numeric(initial_spins.to_string()),
                        Cell::Empty,
                        Cell::Empty,
                        Cell::Empty,
                        Cell::Empty,
                        Cell::Empty,
                    ],
                )?;
            }
            FeatureBehaviorSpec::Reset {
                initial_spins,
                carry_trigger_holds,
                full_grid_bonus_multiple,
                multiplier,
                ..
            } => {
                write_row(
                    writer,
                    &[
                        Cell::Text(&f.mode_id),
                        Cell::Numeric(f.priority.to_string()),
                        Cell::Text(&f.trigger.symbol_id),
                        Cell::OwnedText(from_joined),
                        Cell::Numeric(f.trigger.entry_threshold.to_string()),
                        Cell::Label(trigger_timing_label(f.trigger.timing)),
                        Cell::Label("reset"),
                        Cell::Numeric(initial_spins.to_string()),
                        Cell::Empty,
                        Cell::Empty,
                        Cell::Label(if *carry_trigger_holds {
                            "true"
                        } else {
                            "false"
                        }),
                        full_grid_bonus_multiple
                            .as_deref()
                            .map(Cell::Label)
                            .unwrap_or(Cell::Empty),
                        Cell::OwnedLabel(format_multiplier_config(multiplier)),
                    ],
                )?;
            }
        }
    }
    Ok(())
}

fn write_conversion_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    let conversions: Vec<_> = sheet
        .features
        .iter()
        .filter_map(|f| match &f.behavior {
            FeatureBehaviorSpec::SymbolConversion {
                stage_markers,
                stage_spins,
                sources,
                destination,
                ..
            } => Some((f, stage_markers, stage_spins, sources, destination)),
            FeatureBehaviorSpec::Additive { .. } | FeatureBehaviorSpec::Reset { .. } => None,
        })
        .collect();
    if conversions.is_empty() {
        return Ok(());
    }
    write_section_header(
        writer,
        first_section,
        "[SYMBOL_CONVERSION]",
        &[
            "mode_id",
            "stage_markers",
            "stage_spins",
            "sources_in_order",
            "destination",
        ],
    )?;
    for (f, stage_markers, stage_spins, sources, destination) in conversions {
        write_row(
            writer,
            &[
                Cell::Text(&f.mode_id),
                Cell::Numeric(stage_markers.to_string()),
                Cell::Numeric(stage_spins.to_string()),
                Cell::OwnedText(sources.join(";")),
                Cell::Text(destination),
            ],
        )?;
    }
    Ok(())
}

fn write_modes_sections(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    write_section_header(
        writer,
        first_section,
        "[MODES]",
        &[
            "mode_id",
            "is_base",
            "symbols_inheritance",
            "source_inheritance",
            "lines_inheritance",
            "awards_inheritance",
            "win_rules_inheritance",
            "grid_effects_inheritance",
            "source_kind",
            "total_cycle_or_weight",
            "symbol_count",
            "payline_count",
        ],
    )?;
    for mode in &sheet.modes {
        let (source_kind, total_val) = match &mode.source {
            SourceSpec::Cyclic(m) => ("cyclic", m.total_cycle.clone()),
            SourceSpec::Independent(i) => ("independent", i.total_weight.to_string()),
        };
        write_row(
            writer,
            &[
                Cell::Text(&mode.mode_id),
                Cell::Label(if mode.is_base { "true" } else { "false" }),
                Cell::Label(inheritance_label(mode.inheritance.symbols)),
                Cell::Label(inheritance_label(mode.inheritance.source)),
                Cell::Label(inheritance_label(mode.inheritance.lines)),
                Cell::Label(inheritance_label(mode.inheritance.awards)),
                Cell::Label(inheritance_label(mode.inheritance.win_rules)),
                mode.inheritance
                    .grid_effects
                    .map(|g| Cell::Label(inheritance_label(g)))
                    .unwrap_or(Cell::Empty),
                Cell::Label(source_kind),
                Cell::Numeric(total_val),
                Cell::Numeric(mode.symbols.len().to_string()),
                Cell::Numeric(mode.lines.len().to_string()),
            ],
        )?;
    }

    // Cyclic reel strip stop matrices
    let has_cyclic = sheet
        .modes
        .iter()
        .any(|m| matches!(m.source, SourceSpec::Cyclic(_)));
    if has_cyclic {
        write_section_header(
            writer,
            first_section,
            "[MODE_REEL_MATRIX]",
            &[
                "mode_id",
                "symbol_id",
                "reel_index",
                "strip_length",
                "stop_count",
                "probability_pct",
                "probability_ratio",
                "total_stops_across_reels",
            ],
        )?;
        for mode in &sheet.modes {
            if let SourceSpec::Cyclic(matrix) = &mode.source {
                for row in &matrix.symbol_matrix {
                    for (reel_idx, ((&count, prob), &strip_len)) in row
                        .counts
                        .iter()
                        .zip(&row.probabilities)
                        .zip(&matrix.strip_lengths)
                        .enumerate()
                    {
                        write_row(
                            writer,
                            &[
                                Cell::Text(&mode.mode_id),
                                Cell::Text(&row.symbol_id),
                                Cell::Numeric((reel_idx + 1).to_string()),
                                Cell::Numeric(strip_len.to_string()),
                                Cell::Numeric(count.to_string()),
                                Cell::Numeric(format_percent_number(prob)),
                                Cell::Numeric(format_share_ratio(prob)),
                                Cell::Numeric(row.total_stops.to_string()),
                            ],
                        )?;
                    }
                }
            }
        }
    }

    // Independent weights
    let has_independent = sheet
        .modes
        .iter()
        .any(|m| matches!(m.source, SourceSpec::Independent(_)));
    if has_independent {
        write_section_header(
            writer,
            first_section,
            "[MODE_INDEPENDENT_WEIGHTS]",
            &[
                "mode_id",
                "symbol_id",
                "weight",
                "total_weight",
                "probability_pct",
                "probability_ratio",
                "one_in",
            ],
        )?;
        for mode in &sheet.modes {
            if let SourceSpec::Independent(ind) = &mode.source {
                for entry in &ind.weights {
                    write_row(
                        writer,
                        &[
                            Cell::Text(&mode.mode_id),
                            Cell::Text(&entry.symbol_id),
                            Cell::Numeric(entry.weight.to_string()),
                            Cell::Numeric(ind.total_weight.to_string()),
                            Cell::Numeric(format_percent_number(&entry.probability)),
                            Cell::Numeric(format_share_ratio(&entry.probability)),
                            Cell::Numeric(format_decimal_share(&entry.one_in, 4)),
                        ],
                    )?;
                }
            }
        }
    }

    // Paytables
    let has_paytable = sheet.modes.iter().any(|m| !m.paytable.is_empty());
    if has_paytable {
        write_section_header(
            writer,
            first_section,
            "[MODE_PAYTABLE]",
            &[
                "mode_id",
                "symbol_id",
                "roles",
                "count",
                "amount",
                "multiple",
            ],
        )?;
        for mode in &sheet.modes {
            for row in &mode.paytable {
                let roles = row
                    .roles
                    .iter()
                    .map(|r| symbol_role_label(*r))
                    .collect::<Vec<_>>()
                    .join(";");
                if row.payouts.is_empty() {
                    write_row(
                        writer,
                        &[
                            Cell::Text(&mode.mode_id),
                            Cell::Text(&row.symbol_id),
                            if roles.is_empty() {
                                Cell::Empty
                            } else {
                                Cell::OwnedLabel(roles)
                            },
                            Cell::Empty,
                            Cell::Empty,
                            Cell::Empty,
                        ],
                    )?;
                } else {
                    for (&count, payout) in &row.payouts {
                        write_row(
                            writer,
                            &[
                                Cell::Text(&mode.mode_id),
                                Cell::Text(&row.symbol_id),
                                if roles.is_empty() {
                                    Cell::Empty
                                } else {
                                    Cell::Label(&roles)
                                },
                                Cell::Numeric(count.to_string()),
                                Cell::Numeric(payout.amount.0.to_string()),
                                Cell::Label(&payout.multiple),
                            ],
                        )?;
                    }
                }
            }
        }
    }

    // Paylines
    let has_lines = sheet.modes.iter().any(|m| !m.lines.is_empty());
    if has_lines {
        write_section_header(
            writer,
            first_section,
            "[MODE_PAYLINES]",
            &["mode_id", "line_id", "rows"],
        )?;
        for mode in &sheet.modes {
            for line in &mode.lines {
                write_row(
                    writer,
                    &[
                        Cell::Text(&mode.mode_id),
                        Cell::Text(&line.id),
                        Cell::OwnedLabel(format_rows_tuple(&line.rows)),
                    ],
                )?;
            }
        }
    }

    // Win rules, wilds, multipliers
    let has_win_rules = sheet.modes.iter().any(|m| m.win_rules.is_some());
    if has_win_rules {
        let has_wilds = sheet
            .modes
            .iter()
            .any(|m| m.win_rules.as_ref().is_some_and(|w| !w.wilds.is_empty()));
        if has_wilds {
            write_section_header(
                writer,
                first_section,
                "[MODE_WILDS]",
                &["mode_id", "symbol_id", "excludes", "own_pay"],
            )?;
            for mode in &sheet.modes {
                if let Some(wr) = &mode.win_rules {
                    for w in &wr.wilds {
                        let excludes = w.excludes.join(";");
                        write_row(
                            writer,
                            &[
                                Cell::Text(&mode.mode_id),
                                Cell::Text(&w.symbol_id),
                                if excludes.is_empty() {
                                    Cell::Empty
                                } else {
                                    Cell::OwnedText(excludes)
                                },
                                Cell::Label(if w.own_pay { "true" } else { "false" }),
                            ],
                        )?;
                    }
                }
            }
        }

        let has_mults = sheet.modes.iter().any(|m| {
            m.win_rules
                .as_ref()
                .is_some_and(|w| !w.multipliers.is_empty())
        });
        if has_mults {
            write_section_header(
                writer,
                first_section,
                "[MODE_MULTIPLIERS]",
                &["mode_id", "symbol_id", "factor", "scope"],
            )?;
            for mode in &sheet.modes {
                if let Some(wr) = &mode.win_rules {
                    for mult in &wr.multipliers {
                        write_row(
                            writer,
                            &[
                                Cell::Text(&mode.mode_id),
                                Cell::Text(&mult.symbol_id),
                                Cell::Numeric(mult.factor.to_string()),
                                Cell::Label(mult_scope_label(mult.scope)),
                            ],
                        )?;
                    }
                }
            }
        }

        write_section_header(
            writer,
            first_section,
            "[MODE_WIN_RULES]",
            &[
                "mode_id",
                "between",
                "stack",
                "rule_id",
                "kind",
                "direction",
                "minimum",
                "priority",
                "exclusive",
                "overlap",
                "within",
                "symbols",
                "awards",
                "adjacency",
                "patterns",
            ],
        )?;
        for mode in &sheet.modes {
            if let Some(wr) = &mode.win_rules {
                for r in &wr.rules {
                    let syms = r.symbols.join(";");
                    let awards = r
                        .awards
                        .iter()
                        .map(|a| format!("{}={}", a.count, a.multiple))
                        .collect::<Vec<_>>()
                        .join(";");
                    write_row(
                        writer,
                        &[
                            Cell::Text(&mode.mode_id),
                            Cell::Label(between_label(wr.between)),
                            Cell::Label(stack_label(wr.stack)),
                            Cell::Text(&r.id),
                            Cell::Label(if r.pay_once {
                                "ways (pay-once)"
                            } else {
                                rule_kind_label(r.kind)
                            }),
                            Cell::Label(direction_label(r.direction)),
                            Cell::Numeric(r.minimum.to_string()),
                            Cell::Numeric(r.priority.to_string()),
                            Cell::Label(if r.exclusive { "true" } else { "false" }),
                            Cell::Label(if r.overlap { "true" } else { "false" }),
                            Cell::Label(within_label(r.within)),
                            if syms.is_empty() {
                                Cell::Empty
                            } else {
                                Cell::OwnedText(syms)
                            },
                            if awards.is_empty() {
                                Cell::Empty
                            } else {
                                Cell::OwnedLabel(awards)
                            },
                            r.adjacency
                                .map(|a| Cell::Label(adjacency_label(a)))
                                .unwrap_or(Cell::Empty),
                            r.patterns
                                .as_deref()
                                .map(|p| Cell::OwnedLabel(format_patterns_summary(p)))
                                .unwrap_or(Cell::Empty),
                        ],
                    )?;
                }
            }
        }
    }

    // Grid effects, refill weights, coin values
    let has_round_counter = sheet.modes.iter().any(|m| {
        m.grid_effects
            .as_ref()
            .and_then(|g| g.round_counter.as_ref())
            .is_some()
    });
    if has_round_counter {
        write_section_header(
            writer,
            first_section,
            "[MODE_ROUND_COUNTER]",
            &["mode_id", "marker_symbol_id", "wild_symbol_id", "threshold"],
        )?;
        for mode in &sheet.modes {
            if let Some(rc) = mode
                .grid_effects
                .as_ref()
                .and_then(|g| g.round_counter.as_ref())
            {
                write_row(
                    writer,
                    &[
                        Cell::Text(&mode.mode_id),
                        Cell::Text(&rc.marker_symbol_id),
                        Cell::Text(&rc.wild_symbol_id),
                        Cell::Numeric(rc.threshold.to_string()),
                    ],
                )?;
            }
        }
    }

    let has_grid_effects = sheet.modes.iter().any(|m| m.grid_effects.is_some());
    if has_grid_effects {
        write_section_header(
            writer,
            first_section,
            "[MODE_GRID_EFFECTS]",
            &[
                "mode_id",
                "repeat",
                "limit",
                "refill_total_weight",
                "action_id",
                "action_kind",
                "selection",
                "scope",
                "coin_total_weight",
                "coin_expected_value",
            ],
        )?;
        for mode in &sheet.modes {
            if let Some(ge) = &mode.grid_effects {
                let mut repeat_cell = if ge.until_no_win {
                    "cascade (until-no-win)".to_owned()
                } else {
                    repeat_label(ge.repeat).to_owned()
                };
                if !ge.cascade_multipliers.is_empty() {
                    repeat_cell = format!(
                        "{repeat_cell} (multipliers {})",
                        cascade_multiplier_steps(&ge.cascade_multipliers)
                    );
                }
                if ge.actions.is_empty() {
                    if let Some(shift) = &ge.reel_shift {
                        repeat_cell = reel_shift_description(shift);
                    }
                    if let Some(drops) = &ge.symbol_drops {
                        repeat_cell = symbol_drops_description(drops);
                    }
                    write_row(
                        writer,
                        &[
                            Cell::Text(&mode.mode_id),
                            Cell::Text(&repeat_cell),
                            Cell::Numeric(ge.limit.to_string()),
                            Cell::Numeric(ge.refill_total_weight.to_string()),
                            Cell::Empty,
                            Cell::Empty,
                            Cell::Empty,
                            Cell::Empty,
                            Cell::Empty,
                            Cell::Empty,
                        ],
                    )?;
                } else {
                    for action in &ge.actions {
                        write_row(
                            writer,
                            &[
                                Cell::Text(&mode.mode_id),
                                Cell::Text(&repeat_cell),
                                Cell::Numeric(ge.limit.to_string()),
                                Cell::Numeric(ge.refill_total_weight.to_string()),
                                Cell::Text(&action.id),
                                Cell::Label(action_kind_label(action.kind)),
                                Cell::OwnedText(format!(
                                    "{}{}",
                                    selection_label(&action.select),
                                    marker_condition(action.marker.as_deref())
                                )),
                                action
                                    .scope
                                    .map(|s| Cell::Label(hold_scope_label(s)))
                                    .unwrap_or(Cell::Empty),
                                action
                                    .coin_values
                                    .as_ref()
                                    .map(|cv| Cell::Numeric(cv.total_weight.to_string()))
                                    .unwrap_or(Cell::Empty),
                                action
                                    .coin_values
                                    .as_ref()
                                    .map(|cv| {
                                        Cell::Numeric(format_decimal_share(&cv.expected_value, 6))
                                    })
                                    .unwrap_or(Cell::Empty),
                            ],
                        )?;
                    }
                }
            }
        }

        let has_refill = sheet.modes.iter().any(|m| {
            m.grid_effects
                .as_ref()
                .is_some_and(|g| !g.refill.is_empty())
        });
        if has_refill {
            write_section_header(
                writer,
                first_section,
                "[MODE_REFILL_WEIGHTS]",
                &[
                    "mode_id",
                    "symbol_id",
                    "weight",
                    "probability_pct",
                    "probability_ratio",
                ],
            )?;
            for mode in &sheet.modes {
                if let Some(ge) = &mode.grid_effects {
                    for entry in &ge.refill {
                        write_row(
                            writer,
                            &[
                                Cell::Text(&mode.mode_id),
                                Cell::Text(&entry.symbol_id),
                                Cell::Numeric(entry.weight.to_string()),
                                Cell::Numeric(format_percent_number(&entry.probability)),
                                Cell::Numeric(format_share_ratio(&entry.probability)),
                            ],
                        )?;
                    }
                }
            }
        }

        let has_coins = sheet.modes.iter().any(|m| {
            m.grid_effects
                .as_ref()
                .is_some_and(|g| g.actions.iter().any(|a| a.coin_values.is_some()))
        });
        if has_coins {
            write_section_header(
                writer,
                first_section,
                "[MODE_COIN_VALUES]",
                &[
                    "mode_id",
                    "action_id",
                    "amount",
                    "multiple",
                    "weight",
                    "probability_pct",
                    "probability_ratio",
                ],
            )?;
            for mode in &sheet.modes {
                if let Some(ge) = &mode.grid_effects {
                    for action in &ge.actions {
                        if let Some(cv) = &action.coin_values {
                            for entry in &cv.entries {
                                write_row(
                                    writer,
                                    &[
                                        Cell::Text(&mode.mode_id),
                                        Cell::Text(&action.id),
                                        Cell::Numeric(entry.amount.0.to_string()),
                                        Cell::Label(&entry.multiple),
                                        Cell::Numeric(entry.weight.to_string()),
                                        Cell::Numeric(format_percent_number(&entry.probability)),
                                        Cell::Numeric(format_share_ratio(&entry.probability)),
                                    ],
                                )?;
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(())
}

fn write_payout_ledger_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
    let ledgers: Vec<(&str, &DistributionSummary)> = active_distributions(sheet)
        .into_iter()
        .filter(|(_, _, s)| s.payout_ledger.is_some())
        .map(|(code, _, s)| (code, s))
        .collect();
    if ledgers.is_empty() {
        return Ok(());
    }
    write_section_header(
        writer,
        first_section,
        "[PAYOUT_LEDGER]",
        &[
            "distribution",
            "payout_amount",
            "multiple",
            "probability_pct",
            "probability_ratio",
            "one_in",
            "rtp_pct",
            "rtp_ratio",
            "variance_share_pct",
        ],
    )?;
    let alt_cost = has_alternate_cost(sheet);
    for (code, summary) in ledgers {
        if let Some(entries) = &summary.payout_ledger {
            for entry in entries {
                write_row(
                    writer,
                    &[
                        Cell::Label(code),
                        Cell::Numeric(entry.payout.0.to_string()),
                        if alt_cost {
                            Cell::OwnedLabel(with_base_unit(&entry.multiple, true))
                        } else {
                            Cell::Label(&entry.multiple)
                        },
                        Cell::Numeric(format_percent_number(&entry.probability)),
                        Cell::Numeric(format_share_ratio(&entry.probability)),
                        Cell::Numeric(format_decimal_share(&entry.one_in, 4)),
                        Cell::Numeric(format_percent_number(&entry.rtp)),
                        Cell::Numeric(format_share_ratio(&entry.rtp)),
                        opt_numeric_percent(entry.variance_share.as_ref()),
                    ],
                )?;
            }
        }
    }
    Ok(())
}

fn write_ordered_reel_strips_section(
    sheet: &ParSheet,
    writer: &mut impl Write,
    first_section: &mut bool,
) -> io::Result<()> {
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
    write_section_header(
        writer,
        first_section,
        "[ORDERED_REEL_STRIPS]",
        &["mode_id", "reel_index", "stop_index", "symbol_id"],
    )?;
    for (mode_id, strips) in strip_modes {
        for (reel_idx, strip) in strips.iter().enumerate() {
            for (stop_idx, sym) in strip.iter().enumerate() {
                write_row(
                    writer,
                    &[
                        Cell::Text(mode_id),
                        Cell::Numeric((reel_idx + 1).to_string()),
                        Cell::Numeric(stop_idx.to_string()),
                        Cell::Text(sym),
                    ],
                )?;
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn formula_neutralization_catches_leading_and_whitespace_prefixed_triggers() {
        for payload in [
            "=SUM(A1)",
            "+cmd|' /C calc'!A0",
            "-wild",
            "-1+1",
            "@SUM(1,2)",
            "\t=1+1",
            "\r=1+1",
            "\n=1+1",
            "   =SUM(A1)",
            "  \tfoo",
            " \n+1",
            "\u{00A0}=1+1",
            "\u{00A0}\x00=1+1",
            "\u{00A0}\tfoo",
            "\x00=1+1",
        ] {
            assert!(
                needs_formula_neutralization(payload),
                "expected neutralization for {payload:?}"
            );
            assert!(neutralize_csv_text(payload).starts_with('\''));
        }
        for safe in ["", "Normal Title", "HIGH_1", "free-spins", "A-B"] {
            assert!(
                !needs_formula_neutralization(safe),
                "unexpected neutralization for {safe:?}"
            );
        }
    }
}
