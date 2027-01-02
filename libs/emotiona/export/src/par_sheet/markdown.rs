//! Deterministic GitHub Flavored Markdown renderer for [`ParSheet`].

use std::io::{self, Write};

use super::{
    DistributionSummary, FeatureBehaviorSpec, ModeSpec, ParSheet, SourceSpec,
    format::{
        ABSENT, action_kind_label, active_distributions, adjacency_label, asset_summary,
        between_label, coverage_scope_label, direction_label, eligibility_label,
        event_capability_label, format_amount_multiple, format_award_multiple,
        format_decimal_share, format_inactive_cells, format_multiplier_config,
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

use crate::visual_kit::ParSheetVisuals;

#[derive(Clone, Copy)]
enum Align {
    Left,
    Right,
}

/// Escape untrusted text for safe single-line Markdown table cells, headings, and list items.
///
/// Neutralizes newlines, tabs, C0/DEL/C1 control characters, table pipes, backslashes, backticks,
/// and raw HTML angle brackets so user-authored titles, labels, tags, and identifiers cannot break
/// GFM structure or inject HTML.
pub(crate) fn escape_markdown(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                out.push(' ');
            }
            '\n' | '\t' => out.push(' '),
            c if c.is_control() => {}
            '\\' => out.push_str("\\\\"),
            '|' => out.push_str("\\|"),
            '`' => out.push_str("\\`"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            other => out.push(other),
        }
    }
    out
}

fn escape_mode_path(path: &[String]) -> String {
    path.iter()
        .map(|segment| escape_markdown(segment))
        .collect::<Vec<_>>()
        .join(" → ")
}

fn write_aligned_table(
    writer: &mut impl Write,
    headers: &[String],
    aligns: &[Align],
    rows: &[Vec<String>],
) -> io::Result<()> {
    debug_assert_eq!(headers.len(), aligns.len());
    let cols = headers.len();
    let mut widths: Vec<usize> = headers.iter().map(|h| h.chars().count().max(3)).collect();
    for row in rows {
        debug_assert_eq!(row.len(), cols);
        for (idx, cell) in row.iter().enumerate() {
            let len = cell.chars().count();
            if len > widths[idx] {
                widths[idx] = len;
            }
        }
    }

    write_padded_row(writer, headers, aligns, &widths)?;

    writer.write_all(b"|")?;
    for (idx, align) in aligns.iter().enumerate() {
        let w = widths[idx];
        writer.write_all(b" ")?;
        match align {
            Align::Left => {
                writer.write_all(b":")?;
                write_dashes(writer, w.saturating_sub(1).max(2))?;
            }
            Align::Right => {
                write_dashes(writer, w.saturating_sub(1).max(2))?;
                writer.write_all(b":")?;
            }
        }
        writer.write_all(b" |")?;
    }
    writer.write_all(b"\n")?;

    for row in rows {
        write_padded_row(writer, row, aligns, &widths)?;
    }
    writer.write_all(b"\n")
}

fn write_dashes(writer: &mut impl Write, count: usize) -> io::Result<()> {
    const CHUNK: &[u8] = b"--------------------------------";
    let mut remaining = count;
    while remaining >= CHUNK.len() {
        writer.write_all(CHUNK)?;
        remaining -= CHUNK.len();
    }
    if remaining > 0 {
        writer.write_all(&CHUNK[..remaining])?;
    }
    Ok(())
}

fn write_spaces(writer: &mut impl Write, count: usize) -> io::Result<()> {
    const CHUNK: &[u8] = b"                                ";
    let mut remaining = count;
    while remaining >= CHUNK.len() {
        writer.write_all(CHUNK)?;
        remaining -= CHUNK.len();
    }
    if remaining > 0 {
        writer.write_all(&CHUNK[..remaining])?;
    }
    Ok(())
}

fn write_padded_row(
    writer: &mut impl Write,
    cells: &[String],
    aligns: &[Align],
    widths: &[usize],
) -> io::Result<()> {
    writer.write_all(b"|")?;
    for (idx, cell) in cells.iter().enumerate() {
        let pad = widths[idx].saturating_sub(cell.chars().count());
        writer.write_all(b" ")?;
        match aligns[idx] {
            Align::Left => {
                writer.write_all(cell.as_bytes())?;
                write_spaces(writer, pad)?;
            }
            Align::Right => {
                write_spaces(writer, pad)?;
                writer.write_all(cell.as_bytes())?;
            }
        }
        writer.write_all(b" |")?;
    }
    writer.write_all(b"\n")
}

fn write_streaming_header(
    writer: &mut impl Write,
    headers: &[&str],
    aligns: &[Align],
) -> io::Result<()> {
    writer.write_all(b"|")?;
    for h in headers {
        write!(writer, " {h} |")?;
    }
    writer.write_all(b"\n|")?;
    for align in aligns {
        match align {
            Align::Left => writer.write_all(b" :--- |")?,
            Align::Right => writer.write_all(b" ---: |")?,
        }
    }
    writer.write_all(b"\n")
}

/// Render a [`ParSheet`] into deterministic GitHub Flavored Markdown.
pub fn render_markdown(sheet: &ParSheet) -> String {
    let mut buffer = Vec::with_capacity(8 * 1024);
    write_markdown(sheet, &mut buffer).expect("writing Markdown to Vec<u8> cannot fail");
    String::from_utf8(buffer).expect("Markdown renderer emits valid UTF-8")
}

/// Stream a [`ParSheet`] as deterministic GitHub Flavored Markdown into `writer`.
pub fn write_markdown(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writeln!(
        writer,
        "# PAR Sheet: {}\n",
        escape_markdown(&sheet.metadata.title)
    )?;
    writeln!(
        writer,
        "**Scope:** {} (`{}`) · **Schema:** v{}\n",
        scope_label(sheet.scope),
        scope_code(sheet.scope),
        sheet.schema_version
    )?;

    write_metadata_section(sheet, writer)?;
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

    Ok(())
}

fn write_metadata_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writeln!(writer, "## Identity & Specification\n")?;
    let m = &sheet.metadata;
    let mut rows: Vec<Vec<String>> = vec![
        vec!["Title".into(), escape_markdown(&m.title)],
        vec![
            "Scope".into(),
            format!(
                "{} (`{}`)",
                scope_label(sheet.scope),
                scope_code(sheet.scope)
            ),
        ],
        vec!["Definition ID".into(), escape_markdown(&m.definition_id)],
        vec!["Base Mode".into(), escape_markdown(&m.base_mode_id)],
        vec![
            "Evaluator Version".into(),
            format!("v{}", m.evaluator_version),
        ],
        vec!["Stream Version".into(), format!("v{}", m.stream_version)],
        vec![
            "Grid Dimensions".into(),
            format!("{} reels × {} rows", m.dimensions.reels, m.dimensions.rows),
        ],
    ];

    if let Some(layout) = &m.layout {
        rows.push(vec![
            "Active Layout".into(),
            format!(
                "heights [{}], inactive {}, {} / {} active cells",
                format_rows_tuple(&layout.heights),
                format_inactive_cells(&layout.inactive),
                layout.active_cells,
                layout.total_cells
            ),
        ]);
    }

    let alt_cost = has_alternate_cost(sheet);
    if let Some(wager_mode) = &m.wager_mode {
        rows.push(vec![
            "Wager Mode".into(),
            escape_markdown(&format_wager_mode_display(wager_mode)),
        ]);
        rows.push(vec![
            "Round Cost".into(),
            m.wager_multiple
                .as_deref()
                .map(|mult| format!("{mult} base"))
                .unwrap_or_else(|| ABSENT.to_owned()),
        ]);
    }

    rows.push(vec![
        "Maximum Return Cap".into(),
        m.cap_multiple
            .as_deref()
            .map(|c| with_base_unit(c, alt_cost))
            .unwrap_or_else(|| ABSENT.to_owned()),
    ]);
    rows.push(vec![
        "Maximum Return Policy".into(),
        m.maximum_return_policy
            .map(|p| policy_kind_label(p.kind).to_owned())
            .unwrap_or_else(|| "hard-stop (default)".to_owned()),
    ]);

    let caps = if m.required_event_capabilities.is_empty() {
        "none".to_owned()
    } else {
        m.required_event_capabilities
            .iter()
            .map(|c| event_capability_label(*c))
            .collect::<Vec<_>>()
            .join(", ")
    };
    rows.push(vec!["Required Event Capabilities".into(), caps]);
    rows.push(vec!["Math Hash".into(), escape_markdown(&m.math_hash)]);
    rows.push(vec![
        "Plan Hash".into(),
        m.plan_hash
            .as_deref()
            .map(escape_markdown)
            .unwrap_or_else(|| ABSENT.to_owned()),
    ]);
    rows.push(vec![
        "Run Hash".into(),
        m.run_hash
            .as_deref()
            .map(escape_markdown)
            .unwrap_or_else(|| ABSENT.to_owned()),
    ]);
    rows.push(vec![
        "Distribution Hash".into(),
        m.distribution_hash
            .as_deref()
            .map(escape_markdown)
            .unwrap_or_else(|| ABSENT.to_owned()),
    ]);
    rows.push(vec![
        "Target Hash".into(),
        m.target_hash
            .as_deref()
            .map(escape_markdown)
            .unwrap_or_else(|| ABSENT.to_owned()),
    ]);

    if let Some(prov) = &m.provenance {
        rows.push(vec![
            "Run ID".into(),
            prov.run_id
                .as_deref()
                .map(escape_markdown)
                .unwrap_or_else(|| ABSENT.to_owned()),
        ]);
        rows.push(vec![
            "Revision ID".into(),
            prov.revision_id
                .as_deref()
                .map(escape_markdown)
                .unwrap_or_else(|| ABSENT.to_owned()),
        ]);
        rows.push(vec![
            "Input Digest".into(),
            prov.input_digest
                .as_deref()
                .map(escape_markdown)
                .unwrap_or_else(|| ABSENT.to_owned()),
        ]);
        rows.push(vec![
            "Result Digest".into(),
            prov.result_digest
                .as_deref()
                .map(escape_markdown)
                .unwrap_or_else(|| ABSENT.to_owned()),
        ]);
    }

    write_aligned_table(
        writer,
        &["Field".into(), "Value".into()],
        &[Align::Left, Align::Left],
        &rows,
    )
}

fn write_visuals_section(visuals: &ParSheetVisuals, writer: &mut impl Write) -> io::Result<()> {
    writeln!(writer, "## Visual Theme & Symbol Artwork\n")?;
    let theme = &visuals.theme_kit;
    let mut rows = vec![
        vec!["Preset".into(), escape_markdown(theme.preset_id.as_str())],
        vec!["Symbol Frame".into(), theme.symbol_frame.as_str().into()],
        vec!["Badge Style".into(), theme.badge_style.as_str().into()],
        vec![
            "Default Artwork Fit".into(),
            theme.default_artwork_fit.as_str().into(),
        ],
    ];
    if let Some((id, logo)) = visuals.logo() {
        rows.push(vec!["Logo".into(), escape_markdown(&asset_summary(logo))]);
        rows.push(vec!["Logo SHA-256".into(), escape_markdown(id)]);
    }
    let left = |count| vec![Align::Left; count];
    write_aligned_table(writer, &["Field".into(), "Value".into()], &left(2), &rows)?;

    writeln!(writer, "### Palette\n")?;
    let palette: Vec<_> = theme
        .palette
        .entries()
        .into_iter()
        .map(|(token, color)| vec![token.to_owned(), escape_markdown(color)])
        .collect();
    write_aligned_table(
        writer,
        &["Token".into(), "Color".into()],
        &left(2),
        &palette,
    )?;

    if visuals.symbols.is_empty() {
        return Ok(());
    }
    writeln!(writer, "### Symbol Catalog\n")?;
    let text = |value: Option<&str>| value.map_or_else(|| ABSENT.to_owned(), escape_markdown);
    let symbols: Vec<_> = visuals
        .symbols
        .iter()
        .map(|symbol| {
            let asset = symbol
                .asset_id
                .as_ref()
                .and_then(|id| visuals.assets.get(id));
            vec![
                escape_markdown(&symbol.id),
                escape_markdown(&symbol.name),
                text(symbol.color.as_deref()),
                text(symbol.icon.as_deref()),
                text(asset.map(asset_summary).as_deref()),
                text(asset.map(|_| visuals.fit(symbol).as_str())),
                text(symbol.asset_id.as_deref()),
            ]
        })
        .collect();
    write_aligned_table(
        writer,
        &[
            "Symbol".into(),
            "Name".into(),
            "Color".into(),
            "Icon".into(),
            "Artwork".into(),
            "Fit".into(),
            "Asset SHA-256".into(),
        ],
        &left(7),
        &symbols,
    )
}

fn write_distributions_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writeln!(writer, "## Distribution Summary\n")?;
    writeln!(
        writer,
        "**Natural Distribution:** {}\n",
        format_natural_status_note(&sheet.natural)
    )?;

    let dists = active_distributions(sheet);
    if dists.is_empty() {
        writeln!(
            writer,
            "_No complete distribution summary is available for this draft specification._\n"
        )?;
        return Ok(());
    }

    let mut headers = vec!["Metric".to_owned()];
    let mut aligns = vec![Align::Left];
    for &(_, label, _) in &dists {
        headers.push(label.to_owned());
        aligns.push(Align::Right);
    }

    let alt_cost = has_alternate_cost(sheet);
    let build_row = |name: &str, f: &dyn Fn(&DistributionSummary) -> String| -> Vec<String> {
        let mut row = Vec::with_capacity(1 + dists.len());
        row.push(name.to_owned());
        for &(_, _, summary) in &dists {
            row.push(f(summary));
        }
        row
    };

    let rows = vec![
        build_row("Coverage", &|s| format_percent(&s.coverage)),
        build_row("Missing Mass", &|s| format_percent(&s.missing)),
        build_row("RTP", &|s| format_percent(&s.rtp)),
        build_row("Exact RTP Ratio", &|s| format_share_ratio(&s.rtp)),
        build_row(
            if alt_cost {
                "Mean Return (× cost)"
            } else {
                "Mean Return"
            },
            &|s| format_opt_share_multiple_with_unit(s.mean.as_ref(), alt_cost),
        ),
        build_row("Hit Rate (>0×)", &|s| format_percent(&s.hit_rate)),
        build_row(
            if alt_cost {
                "Profit Rate (>1× cost)"
            } else {
                "Profit Rate (>1×)"
            },
            &|s| format_percent(&s.profit_rate),
        ),
        build_row(
            if alt_cost {
                "Break-Even Rate (1× cost)"
            } else {
                "Break-Even Rate (1×)"
            },
            &|s| format_percent(&s.break_even_rate),
        ),
        build_row(
            if alt_cost {
                "Partial Return Rate (<1× cost)"
            } else {
                "Partial Return Rate (<1×)"
            },
            &|s| format_percent(&s.partial_return_rate),
        ),
        build_row("Zero-Win Rate (0×)", &|s| format_percent(&s.zero_win_rate)),
        build_row(
            if alt_cost {
                "Standard Deviation (SD, × cost)"
            } else {
                "Standard Deviation (SD)"
            },
            &|s| format_opt_f64(s.standard_deviation, 4),
        ),
        build_row(
            if alt_cost {
                "Volatility Index (VI = 1.96 × SD, × cost)"
            } else {
                "Volatility Index (VI = 1.96 × SD)"
            },
            &|s| format_opt_f64(s.volatility_index, 4),
        ),
        build_row("Coefficient of Variation (CV)", &|s| {
            format_opt_f64(s.coefficient_of_variation, 4)
        }),
        build_row("Skewness", &|s| format_opt_f64(s.skewness, 4)),
        build_row(
            if alt_cost {
                "Median (P50, × base)"
            } else {
                "Median (P50)"
            },
            &|s| {
                s.quantiles
                    .map(|q| with_base_unit(&format_award_multiple(q.p50), alt_cost))
                    .unwrap_or_else(|| ABSENT.to_owned())
            },
        ),
        build_row(if alt_cost { "P95 (× base)" } else { "P95" }, &|s| {
            s.quantiles
                .map(|q| with_base_unit(&format_award_multiple(q.p95), alt_cost))
                .unwrap_or_else(|| ABSENT.to_owned())
        }),
        build_row(if alt_cost { "P99 (× base)" } else { "P99" }, &|s| {
            s.quantiles
                .map(|q| with_base_unit(&format_award_multiple(q.p99), alt_cost))
                .unwrap_or_else(|| ABSENT.to_owned())
        }),
        build_row(
            if alt_cost {
                "Max Observed Payout (× base)"
            } else {
                "Max Observed Payout"
            },
            &|s| {
                s.max_observed_multiple
                    .as_deref()
                    .map(|m| with_base_unit(m, alt_cost))
                    .unwrap_or_else(|| ABSENT.to_owned())
            },
        ),
        build_row("Cap Frequency", &|s| {
            format_opt_percent(s.cap_frequency.as_ref())
        }),
    ];

    write_aligned_table(writer, &headers, &aligns, &rows)
}

fn write_tail_odds_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let dists = active_distributions(sheet);
    if dists.is_empty() {
        return Ok(());
    }
    writeln!(writer, "## Tail Odds\n")?;

    let mut headers = vec!["Threshold".to_owned()];
    let mut aligns = vec![Align::Left];
    for &(_, label, _) in &dists {
        headers.push(format!("{label} Prob"));
        headers.push(format!("{label} Odds"));
        aligns.push(Align::Right);
        aligns.push(Align::Right);
    }

    let template = &dists[0].2.tail_odds;
    let mut rows = Vec::with_capacity(template.len());
    for (idx, item) in template.iter().enumerate() {
        let mut row = Vec::with_capacity(1 + dists.len() * 2);
        row.push(item.label.clone());
        for &(_, _, summary) in &dists {
            if let Some(odd) = summary.tail_odds.get(idx) {
                row.push(format_percent(&odd.probability));
                row.push(format_one_in(odd.one_in.as_ref()));
            } else {
                row.push(ABSENT.to_owned());
                row.push(ABSENT.to_owned());
            }
        }
        rows.push(row);
    }

    write_aligned_table(writer, &headers, &aligns, &rows)
}

fn write_payout_bands_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let dists = active_distributions(sheet);
    if dists.is_empty() {
        return Ok(());
    }
    writeln!(writer, "## Payout Bands\n")?;

    let alt_cost = has_alternate_cost(sheet);
    let headers = vec![
        "Band".to_owned(),
        "Outcomes".to_owned(),
        "Probability".to_owned(),
        "RTP Contribution".to_owned(),
        if alt_cost {
            "Conditional Mean (× cost)"
        } else {
            "Conditional Mean"
        }
        .to_owned(),
        "Variance Share".to_owned(),
    ];
    let aligns = [
        Align::Left,
        Align::Right,
        Align::Right,
        Align::Right,
        Align::Right,
        Align::Right,
    ];

    for &(_, label, summary) in &dists {
        writeln!(writer, "### {label}\n")?;
        let rows: Vec<Vec<String>> = summary
            .payout_bands
            .iter()
            .map(|band| {
                vec![
                    band.label.clone(),
                    band.outcome_count.to_string(),
                    format_percent(&band.probability),
                    format_percent(&band.rtp),
                    format_opt_share_multiple_with_unit(band.mean.as_ref(), alt_cost),
                    format_opt_percent(band.variance_share.as_ref()),
                ]
            })
            .collect();
        write_aligned_table(writer, &headers, &aligns, &rows)?;
    }

    Ok(())
}

fn write_breakdown_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let Some(bd) = &sheet.breakdown else {
        return Ok(());
    };
    writeln!(writer, "## RTP Breakdown & Attribution\n")?;

    let overview_rows = vec![
        vec!["Coverage".into(), format_percent(&bd.coverage)],
        vec!["Missing Mass".into(), format_percent(&bd.missing)],
        vec![
            "Credited RTP".into(),
            format!(
                "{} ({})",
                format_percent(&bd.credited_rtp),
                format_share_ratio(&bd.credited_rtp)
            ),
        ],
        vec!["Retained Seeds".into(), bd.seeds.to_string()],
        vec!["Distinct Grids".into(), bd.grids.to_string()],
        vec!["Distinct Patterns".into(), bd.patterns.to_string()],
        vec!["Distinct Experiences".into(), bd.experiences.to_string()],
        vec![
            "Unexamined Budget".into(),
            format!(
                "{} prob, {} RTP ({})",
                format_percent(&bd.unexamined_budget.probability),
                format_percent(&bd.unexamined_budget.rtp),
                if bd.unexamined_budget.is_complete {
                    "complete"
                } else {
                    "incomplete"
                }
            ),
        ],
    ];
    write_aligned_table(
        writer,
        &["Metric".into(), "Value".into()],
        &[Align::Left, Align::Right],
        &overview_rows,
    )?;

    if !bd.mode_rtp.is_empty() {
        writeln!(writer, "### Mode RTP Attribution\n")?;
        let rows: Vec<Vec<String>> = bd
            .mode_rtp
            .iter()
            .map(|entry| {
                vec![
                    escape_mode_path(&entry.mode_path),
                    format_percent(&entry.rtp),
                    format_share_ratio(&entry.rtp),
                    format_opt_percent(entry.share_of_rtp.as_ref()),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &[
                "Mode Path".into(),
                "RTP".into(),
                "Exact Ratio".into(),
                "Share of RTP".into(),
            ],
            &[Align::Left, Align::Right, Align::Right, Align::Right],
            &rows,
        )?;
    }

    if !bd.feature_performance.is_empty() {
        let alt_cost = has_alternate_cost(sheet);
        writeln!(writer, "### Feature Performance\n")?;
        let rows: Vec<Vec<String>> = bd
            .feature_performance
            .iter()
            .map(|fp| {
                vec![
                    escape_mode_path(&fp.mode_path),
                    format_percent(&fp.entry_probability),
                    format_one_in(fp.one_in.as_ref()),
                    format_decimal_share(&fp.visits_per_round, 4),
                    format_decimal_share(&fp.retriggers_per_round, 4),
                    format_decimal_share(&fp.resets_per_round, 4),
                    format_percent(&fp.rtp),
                    format_opt_share_multiple_with_unit(fp.avg_win_per_entry.as_ref(), alt_cost),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &[
                "Feature Path".into(),
                "Entry Prob".into(),
                "1 in N".into(),
                "Visits/Round".into(),
                "Retriggers/Round".into(),
                "Resets/Round".into(),
                "RTP".into(),
                if alt_cost {
                    "Avg Win/Entry (× cost)"
                } else {
                    "Avg Win/Entry"
                }
                .into(),
            ],
            &[
                Align::Left,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
            ],
            &rows,
        )?;
    }

    let conversion_rows: Vec<Vec<String>> = bd
        .feature_performance
        .iter()
        .filter_map(|fp| {
            let conversion = fp.conversion.as_ref()?;
            let mut row = vec![escape_mode_path(&fp.mode_path)];
            row.extend(conversion.stage_probability.iter().map(format_percent));
            row.push(format_decimal_share(&conversion.spins_granted_per_round, 4));
            Some(row)
        })
        .collect();
    if !conversion_rows.is_empty() {
        writeln!(writer, "### Symbol Conversion\n")?;
        write_aligned_table(
            writer,
            &[
                "Feature Path".into(),
                "Stage 1".into(),
                "Stage 2".into(),
                "Stage 3".into(),
                "Stage 4".into(),
                "Spins Granted/Round".into(),
            ],
            &[
                Align::Left,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
            ],
            &conversion_rows,
        )?;
    }

    if !bd.symbol_rtp.is_empty() {
        writeln!(writer, "### Symbol RTP Attribution\n")?;
        let rows: Vec<Vec<String>> = bd
            .symbol_rtp
            .iter()
            .map(|entry| {
                vec![
                    escape_markdown(&entry.symbol_id),
                    format_percent(&entry.rtp),
                    format_share_ratio(&entry.rtp),
                    format_opt_percent(entry.share_of_rtp.as_ref()),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &[
                "Symbol".into(),
                "RTP".into(),
                "Exact Ratio".into(),
                "Share of RTP".into(),
            ],
            &[Align::Left, Align::Right, Align::Right, Align::Right],
            &rows,
        )?;
    }

    if !bd.rule_rtp.is_empty() {
        writeln!(writer, "### Rule RTP Attribution\n")?;
        let rows: Vec<Vec<String>> = bd
            .rule_rtp
            .iter()
            .map(|entry| {
                vec![
                    escape_mode_path(&entry.mode_path),
                    entry
                        .rule_id
                        .as_deref()
                        .map(escape_markdown)
                        .unwrap_or_else(|| ABSENT.to_owned()),
                    format_percent(&entry.rtp),
                    format_share_ratio(&entry.rtp),
                    format_opt_percent(entry.share_of_rtp.as_ref()),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &[
                "Mode Path".into(),
                "Rule ID".into(),
                "RTP".into(),
                "Exact Ratio".into(),
                "Share of RTP".into(),
            ],
            &[
                Align::Left,
                Align::Left,
                Align::Right,
                Align::Right,
                Align::Right,
            ],
            &rows,
        )?;
    }

    if !bd.tags.is_empty() {
        writeln!(writer, "### Tag Contributions\n")?;
        let rows: Vec<Vec<String>> = bd
            .tags
            .iter()
            .map(|entry| {
                vec![
                    escape_markdown(&entry.tag),
                    format_percent(&entry.rtp),
                    format_share_ratio(&entry.rtp),
                    format_opt_percent(entry.share_of_rtp.as_ref()),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &[
                "Tag".into(),
                "RTP".into(),
                "Exact Ratio".into(),
                "Share of RTP".into(),
            ],
            &[Align::Left, Align::Right, Align::Right, Align::Right],
            &rows,
        )?;
    }

    Ok(())
}

fn write_verification_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    let Some(v) = &sheet.verification else {
        return Ok(());
    };
    writeln!(writer, "## Verification & Eligibility\n")?;

    let mut rows = vec![
        vec![
            "Eligibility".into(),
            eligibility_label(v.eligibility).to_owned(),
        ],
        vec![
            "Searched Seeds".into(),
            format!("{} / {}", v.searched_seeds, v.seed_budget),
        ],
        vec!["Retained Seeds".into(), v.retained_seeds.to_string()],
        vec![
            "Unclassified Attempts".into(),
            v.unclassified_attempts.to_string(),
        ],
        vec![
            "Retention Policy".into(),
            retention_policy_label(v.retention_policy).to_owned(),
        ],
        vec![
            "Saturated".into(),
            if v.saturated { "yes" } else { "no" }.to_owned(),
        ],
        vec![
            "Missing Probability".into(),
            format_percent(&v.missing_probability),
        ],
        vec![
            "Covered Buckets".into(),
            format!("{} / {}", v.covered_buckets, v.total_buckets),
        ],
        vec![
            "Pattern Pins".into(),
            if v.has_pattern_pins {
                "present"
            } else {
                "none"
            }
            .to_owned(),
        ],
        vec![
            "Diversity Fits".into(),
            if v.has_diversity_fits {
                "present"
            } else {
                "none"
            }
            .to_owned(),
        ],
    ];

    if let Some(max_ret) = &v.maximum_return {
        rows.push(vec![
            "Max Return Policy Stats".into(),
            format!(
                "{} — at/above limit: {}, over limit: {}, clipped: {}, excluded: {}, raw max: {}, credited max: {}",
                policy_kind_label(max_ret.policy.kind),
                max_ret.at_or_above_limit,
                max_ret.over_limit,
                max_ret.clipped,
                max_ret.excluded,
                max_ret
                    .raw_maximum
                    .map(format_award_multiple)
                    .unwrap_or_else(|| ABSENT.to_owned()),
                max_ret
                    .credited_maximum
                    .map(format_award_multiple)
                    .unwrap_or_else(|| ABSENT.to_owned()),
            ),
        ]);
    }

    write_aligned_table(
        writer,
        &["Check".into(), "Result".into()],
        &[Align::Left, Align::Left],
        &rows,
    )?;

    if !v.blocking_reasons.is_empty() {
        writeln!(writer, "### Blocking Reasons\n")?;
        for reason in &v.blocking_reasons {
            writeln!(writer, "- {}", escape_markdown(reason))?;
        }
        writer.write_all(b"\n")?;
    }

    if !v.seed_shortfalls.is_empty() {
        writeln!(writer, "### Seed Diversity Shortfalls\n")?;
        let rows: Vec<Vec<String>> = v
            .seed_shortfalls
            .iter()
            .map(|sf| {
                vec![
                    coverage_scope_label(sf.scope).to_owned(),
                    format_amount_multiple(sf.lower),
                    format_amount_multiple(sf.upper),
                    sf.required.0.to_string(),
                    sf.actual.0.to_string(),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &[
                "Scope".into(),
                "Lower".into(),
                "Upper".into(),
                "Required Seeds".into(),
                "Actual Seeds".into(),
            ],
            &[
                Align::Left,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
            ],
            &rows,
        )?;
    }

    if !v.shortfalls.is_empty() {
        writeln!(writer, "### Diversity Shortfalls\n")?;
        let rows: Vec<Vec<String>> = v
            .shortfalls
            .iter()
            .map(|sf| {
                vec![
                    coverage_scope_label(sf.scope).to_owned(),
                    format_amount_multiple(sf.lower),
                    format_amount_multiple(sf.upper),
                    format!(
                        "{}/{}/{}/{}",
                        sf.required.distinct_seeds,
                        sf.required.grids,
                        sf.required.patterns,
                        sf.required.experiences
                    ),
                    format!(
                        "{}/{}/{}/{}",
                        sf.actual.distinct_seeds,
                        sf.actual.grids,
                        sf.actual.patterns,
                        sf.actual.experiences
                    ),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &[
                "Scope".into(),
                "Lower".into(),
                "Upper".into(),
                "Required (S/G/P/E)".into(),
                "Actual (S/G/P/E)".into(),
            ],
            &[
                Align::Left,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
            ],
            &rows,
        )?;
    }

    if !v.buckets.is_empty() {
        let alt_cost = has_alternate_cost(sheet);
        writeln!(writer, "### Bucket Coverage\n")?;
        write_streaming_header(
            writer,
            &[
                if alt_cost {
                    "Payout (× base)"
                } else {
                    "Payout"
                },
                "Probability",
                "Retained Seeds",
                "Minima (S/G/P/E)",
                "Missing Status",
                "Retention Cap",
                "Saturated",
            ],
            &[
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Left,
                Align::Right,
                Align::Left,
            ],
        )?;
        for b in &v.buckets {
            writeln!(
                writer,
                "| {} | {} | {} | {}/{}/{}/{} | {} | {} | {} |",
                escape_markdown(&with_base_unit(&b.multiple, alt_cost)),
                format_percent(&b.probability),
                b.retained_seeds,
                b.diversity.distinct_seeds,
                b.diversity.grids,
                b.diversity.patterns,
                b.diversity.experiences,
                b.missing_status.map(payout_status_label).unwrap_or(ABSENT),
                b.retention_cap
                    .map(|c| c.to_string())
                    .unwrap_or_else(|| ABSENT.to_owned()),
                if b.saturated { "yes" } else { "no" },
            )?;
        }
        writer.write_all(b"\n")?;
    }

    Ok(())
}

fn write_features_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writeln!(writer, "## Feature Rules\n")?;
    let rows: Vec<Vec<String>> = sheet
        .features
        .iter()
        .map(|f| {
            let from_modes = f
                .trigger
                .from
                .iter()
                .map(|m| escape_markdown(m))
                .collect::<Vec<_>>()
                .join(", ");
            let (kind, spins, details, mult) = match &f.behavior {
                FeatureBehaviorSpec::Additive {
                    initial_spins,
                    retrigger_threshold,
                    retrigger_spins,
                    multiplier,
                } => (
                    "additive",
                    initial_spins.to_string(),
                    format!("retrigger: {retrigger_threshold}+ adds +{retrigger_spins} spins"),
                    format_multiplier_config(multiplier),
                ),
                FeatureBehaviorSpec::Reset {
                    initial_spins,
                    carry_trigger_holds,
                    full_grid_bonus_multiple,
                    multiplier,
                    ..
                } => {
                    let bonus = full_grid_bonus_multiple.as_deref().unwrap_or(ABSENT);
                    (
                        "reset",
                        initial_spins.to_string(),
                        format!(
                            "carry trigger holds: {}, full-grid bonus: {bonus}",
                            if *carry_trigger_holds { "yes" } else { "no" }
                        ),
                        format_multiplier_config(multiplier),
                    )
                }
                FeatureBehaviorSpec::SymbolConversion {
                    initial_spins,
                    stage_markers,
                    stage_spins,
                    sources,
                    destination,
                } => (
                    "symbol-conversion",
                    initial_spins.to_string(),
                    escape_markdown(&conversion_description(
                        *stage_markers,
                        *stage_spins,
                        sources,
                        destination,
                    )),
                    ABSENT.to_string(),
                ),
            };
            vec![
                escape_markdown(&f.mode_id),
                f.priority.to_string(),
                format!(
                    "{}× {} ({})",
                    f.trigger.entry_threshold,
                    escape_markdown(&f.trigger.symbol_id),
                    trigger_timing_label(f.trigger.timing)
                ),
                from_modes,
                kind.to_owned(),
                spins,
                details,
                mult,
            ]
        })
        .collect();

    write_aligned_table(
        writer,
        &[
            "Mode".into(),
            "Priority".into(),
            "Trigger".into(),
            "From Modes".into(),
            "Behavior".into(),
            "Initial Spins".into(),
            "Mechanics".into(),
            "Multiplier".into(),
        ],
        &[
            Align::Left,
            Align::Right,
            Align::Left,
            Align::Left,
            Align::Left,
            Align::Right,
            Align::Left,
            Align::Left,
        ],
        &rows,
    )
}

fn write_modes_section(sheet: &ParSheet, writer: &mut impl Write) -> io::Result<()> {
    writeln!(writer, "## Mode Configurations\n")?;
    if has_alternate_cost(sheet) {
        writeln!(
            writer,
            "_All paytable awards, rule awards, coin values, and full-grid bonuses are denominated in 1× base wager multiples (× base)._\n"
        )?;
    }
    for mode in &sheet.modes {
        write_single_mode(mode, writer)?;
    }
    Ok(())
}

fn write_single_mode(mode: &ModeSpec, writer: &mut impl Write) -> io::Result<()> {
    let badge = if mode.is_base {
        "Base Mode"
    } else {
        "Feature Mode"
    };
    writeln!(
        writer,
        "### Mode: {} ({badge})\n",
        escape_markdown(&mode.mode_id)
    )?;

    let inh = &mode.inheritance;
    let inh_rows = vec![vec![
        inheritance_label(inh.symbols).to_owned(),
        inheritance_label(inh.source).to_owned(),
        inheritance_label(inh.lines).to_owned(),
        inheritance_label(inh.awards).to_owned(),
        inheritance_label(inh.win_rules).to_owned(),
        inh.grid_effects
            .map(|g| inheritance_label(g).to_owned())
            .unwrap_or_else(|| ABSENT.to_owned()),
    ]];
    write_aligned_table(
        writer,
        &[
            "Symbols".into(),
            "Source".into(),
            "Lines".into(),
            "Awards".into(),
            "Win Rules".into(),
            "Grid Effects".into(),
        ],
        &[
            Align::Left,
            Align::Left,
            Align::Left,
            Align::Left,
            Align::Left,
            Align::Left,
        ],
        &inh_rows,
    )?;

    match &mode.source {
        SourceSpec::Cyclic(matrix) => {
            writeln!(
                writer,
                "#### Reel Strip Matrix\n\n**Strip Lengths:** [{}] · **Total Cycle:** {}\n",
                format_rows_tuple(&matrix.strip_lengths),
                matrix.total_cycle
            )?;
            let mut headers = vec!["Symbol".to_owned()];
            let mut aligns = vec![Align::Left];
            for r in 0..matrix.strip_lengths.len() {
                headers.push(format!("Reel {}", r + 1));
                aligns.push(Align::Right);
            }
            headers.push("Total Stops".to_owned());
            aligns.push(Align::Right);

            let rows: Vec<Vec<String>> = matrix
                .symbol_matrix
                .iter()
                .map(|row| {
                    let mut cells = Vec::with_capacity(2 + row.counts.len());
                    cells.push(escape_markdown(&row.symbol_id));
                    for (count, prob) in row.counts.iter().zip(&row.probabilities) {
                        cells.push(format!("{count} ({})", format_percent(prob)));
                    }
                    cells.push(row.total_stops.to_string());
                    cells
                })
                .collect();
            write_aligned_table(writer, &headers, &aligns, &rows)?;
        }
        SourceSpec::Independent(ind) => {
            writeln!(
                writer,
                "#### Independent Symbol Weights\n\n**Total Weight:** {}\n",
                ind.total_weight
            )?;
            let rows: Vec<Vec<String>> = ind
                .weights
                .iter()
                .map(|entry| {
                    vec![
                        escape_markdown(&entry.symbol_id),
                        entry.weight.to_string(),
                        format_percent(&entry.probability),
                        format_share_ratio(&entry.probability),
                        format_one_in(Some(&entry.one_in)),
                    ]
                })
                .collect();
            write_aligned_table(
                writer,
                &[
                    "Symbol".into(),
                    "Weight".into(),
                    "Probability".into(),
                    "Exact Ratio".into(),
                    "1 in N".into(),
                ],
                &[
                    Align::Left,
                    Align::Right,
                    Align::Right,
                    Align::Right,
                    Align::Right,
                ],
                &rows,
            )?;
        }
    }

    if !mode.paytable.is_empty() {
        writeln!(writer, "#### Paytable\n")?;
        let counts = paytable_counts(&mode.paytable);
        let mut headers = vec!["Symbol".to_owned(), "Roles".to_owned()];
        let mut aligns = vec![Align::Left, Align::Left];
        for count in &counts {
            headers.push(format!("{count}-of-a-Kind"));
            aligns.push(Align::Right);
        }
        let rows: Vec<Vec<String>> = mode
            .paytable
            .iter()
            .map(|row| {
                let mut cells = Vec::with_capacity(2 + counts.len());
                cells.push(escape_markdown(&row.symbol_id));
                let roles = if row.roles.is_empty() {
                    ABSENT.to_owned()
                } else {
                    row.roles
                        .iter()
                        .map(|r| symbol_role_label(*r))
                        .collect::<Vec<_>>()
                        .join(", ")
                };
                cells.push(roles);
                for count in &counts {
                    cells.push(
                        row.payouts
                            .get(count)
                            .map(|p| p.multiple.clone())
                            .unwrap_or_else(|| ABSENT.to_owned()),
                    );
                }
                cells
            })
            .collect();
        write_aligned_table(writer, &headers, &aligns, &rows)?;
    }

    if !mode.lines.is_empty() {
        writeln!(writer, "#### Paylines\n")?;
        let rows: Vec<Vec<String>> = mode
            .lines
            .iter()
            .map(|line| {
                vec![
                    escape_markdown(&line.id),
                    format!("[{}]", format_rows_tuple(&line.rows)),
                ]
            })
            .collect();
        write_aligned_table(
            writer,
            &["Line ID".into(), "Row Indices".into()],
            &[Align::Left, Align::Left],
            &rows,
        )?;
    }

    if let Some(wr) = &mode.win_rules {
        writeln!(
            writer,
            "#### Win Rules\n\n**Between Rules:** {} · **Multiplier Stacking:** {}\n",
            between_label(wr.between),
            stack_label(wr.stack)
        )?;
        if !wr.wilds.is_empty() {
            let rows: Vec<Vec<String>> = wr
                .wilds
                .iter()
                .map(|w| {
                    let excludes = if w.excludes.is_empty() {
                        "none".to_owned()
                    } else {
                        w.excludes
                            .iter()
                            .map(|s| escape_markdown(s))
                            .collect::<Vec<_>>()
                            .join(", ")
                    };
                    vec![
                        escape_markdown(&w.symbol_id),
                        excludes,
                        if w.own_pay { "yes" } else { "no" }.to_owned(),
                    ]
                })
                .collect();
            write_aligned_table(
                writer,
                &["Wild Symbol".into(), "Excludes".into(), "Own Pay".into()],
                &[Align::Left, Align::Left, Align::Left],
                &rows,
            )?;
        }
        if !wr.multipliers.is_empty() {
            let rows: Vec<Vec<String>> = wr
                .multipliers
                .iter()
                .map(|m| {
                    vec![
                        escape_markdown(&m.symbol_id),
                        format!("{}×", m.factor),
                        mult_scope_label(m.scope).to_owned(),
                    ]
                })
                .collect();
            write_aligned_table(
                writer,
                &["Multiplier Symbol".into(), "Factor".into(), "Scope".into()],
                &[Align::Left, Align::Right, Align::Left],
                &rows,
            )?;
        }
        if !wr.rules.is_empty() {
            let rows: Vec<Vec<String>> = wr
                .rules
                .iter()
                .map(|r| {
                    let syms = if r.symbols.is_empty() {
                        "all".to_owned()
                    } else {
                        r.symbols
                            .iter()
                            .map(|s| escape_markdown(s))
                            .collect::<Vec<_>>()
                            .join(", ")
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
                        (None, Some(pats), _) => {
                            format!("patterns: {}", format_patterns_summary(pats))
                        }
                        (None, None, true) => "pay once per symbol".to_owned(),
                        (None, None, false) => ABSENT.to_owned(),
                    };
                    vec![
                        escape_markdown(&r.id),
                        rule_kind_label(r.kind).to_owned(),
                        direction_label(r.direction).to_owned(),
                        r.minimum.to_string(),
                        r.priority.to_string(),
                        within_label(r.within).to_owned(),
                        if r.exclusive { "yes" } else { "no" }.to_owned(),
                        if r.overlap { "yes" } else { "no" }.to_owned(),
                        syms,
                        awards,
                        extra,
                    ]
                })
                .collect();
            write_aligned_table(
                writer,
                &[
                    "Rule ID".into(),
                    "Kind".into(),
                    "Direction".into(),
                    "Min".into(),
                    "Priority".into(),
                    "Within".into(),
                    "Exclusive".into(),
                    "Overlap".into(),
                    "Symbols".into(),
                    "Awards".into(),
                    "Topology".into(),
                ],
                &[
                    Align::Left,
                    Align::Left,
                    Align::Left,
                    Align::Right,
                    Align::Right,
                    Align::Left,
                    Align::Left,
                    Align::Left,
                    Align::Left,
                    Align::Left,
                    Align::Left,
                ],
                &rows,
            )?;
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
            "#### Grid Effects\n\n**Repeat:** {} · **Limit:** {} · **Refill Total Weight:** {}\n",
            repeat_text, ge.limit, ge.refill_total_weight
        )?;
        if !ge.cascade_multipliers.is_empty() {
            writeln!(
                writer,
                "**Cascade multipliers:** {} for each winning grid in turn. The last holds, and the next spin starts again.\n",
                cascade_multiplier_steps(&ge.cascade_multipliers)
            )?;
        }
        if let Some(shift) = &ge.reel_shift {
            writeln!(
                writer,
                "{}\n",
                escape_markdown(&reel_shift_description(shift))
            )?;
        }
        if let Some(drops) = &ge.symbol_drops {
            writeln!(
                writer,
                "{}\n",
                escape_markdown(&symbol_drops_description(drops))
            )?;
        }
        if let Some(rc) = &ge.round_counter {
            writeln!(
                writer,
                "**Paid-Round Counter:** marker `{}` → wild `{}` at threshold {} (states 0–{})\n",
                escape_markdown(&rc.marker_symbol_id),
                escape_markdown(&rc.wild_symbol_id),
                rc.threshold,
                rc.threshold.saturating_sub(1)
            )?;
        }
        if !ge.refill.is_empty() {
            let rows: Vec<Vec<String>> = ge
                .refill
                .iter()
                .map(|entry| {
                    vec![
                        escape_markdown(&entry.symbol_id),
                        entry.weight.to_string(),
                        format_percent(&entry.probability),
                    ]
                })
                .collect();
            write_aligned_table(
                writer,
                &[
                    "Refill Symbol".into(),
                    "Weight".into(),
                    "Probability".into(),
                ],
                &[Align::Left, Align::Right, Align::Right],
                &rows,
            )?;
        }
        if !ge.actions.is_empty() {
            let rows: Vec<Vec<String>> = ge
                .actions
                .iter()
                .map(|a| {
                    let coin_ev = a
                        .coin_values
                        .as_ref()
                        .map(|cv| {
                            format!(
                                "EV {} ({} entries, total wt {})",
                                format_share_multiple(&cv.expected_value),
                                cv.entries.len(),
                                cv.total_weight
                            )
                        })
                        .unwrap_or_else(|| ABSENT.to_owned());
                    vec![
                        escape_markdown(&a.id),
                        action_kind_label(a.kind).to_owned(),
                        escape_markdown(&format!(
                            "{}{}",
                            selection_label(&a.select),
                            marker_condition(a.marker.as_deref())
                        )),
                        a.scope
                            .map(|s| hold_scope_label(s).to_owned())
                            .unwrap_or_else(|| ABSENT.to_owned()),
                        coin_ev,
                    ]
                })
                .collect();
            write_aligned_table(
                writer,
                &[
                    "Action ID".into(),
                    "Kind".into(),
                    "Selection".into(),
                    "Scope".into(),
                    "Coin Values".into(),
                ],
                &[
                    Align::Left,
                    Align::Left,
                    Align::Left,
                    Align::Left,
                    Align::Left,
                ],
                &rows,
            )?;

            for action in &ge.actions {
                if let Some(cv) = &action.coin_values {
                    writeln!(
                        writer,
                        "##### Coin Value Table: {} (EV {}, Total Weight {})\n",
                        escape_markdown(&action.id),
                        format_share_multiple(&cv.expected_value),
                        cv.total_weight
                    )?;
                    let rows: Vec<Vec<String>> = cv
                        .entries
                        .iter()
                        .map(|e| {
                            vec![
                                e.multiple.clone(),
                                e.weight.to_string(),
                                format_percent(&e.probability),
                            ]
                        })
                        .collect();
                    write_aligned_table(
                        writer,
                        &["Value".into(), "Weight".into(), "Probability".into()],
                        &[Align::Right, Align::Right, Align::Right],
                        &rows,
                    )?;
                }
            }
        }
    }

    Ok(())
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
    writeln!(writer, "## Appendix: Exact Payout Ledger\n")?;
    for (label, summary) in ledgers {
        let Some(entries) = &summary.payout_ledger else {
            continue;
        };
        writeln!(writer, "### {label} ({} distinct payouts)\n", entries.len())?;
        write_streaming_header(
            writer,
            &[
                if alt_cost {
                    "Payout (× base)"
                } else {
                    "Payout"
                },
                "Amount (10^-6)",
                "Probability",
                "Exact Ratio",
                "1 in N",
                "RTP",
                "Variance Share",
            ],
            &[
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
                Align::Right,
            ],
        )?;
        for entry in entries {
            writeln!(
                writer,
                "| {} | {} | {} | {} | {} | {} | {} |",
                with_base_unit(&entry.multiple, alt_cost),
                entry.payout.0,
                format_percent(&entry.probability),
                format_share_ratio(&entry.probability),
                format_one_in(Some(&entry.one_in)),
                format_percent(&entry.rtp),
                format_opt_percent(entry.variance_share.as_ref()),
            )?;
        }
        writer.write_all(b"\n")?;
    }

    Ok(())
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

    writeln!(writer, "## Appendix: Full Ordered Reel Strips\n")?;
    for (mode_id, strips) in strip_modes {
        writeln!(writer, "### Mode: {}\n", escape_markdown(mode_id))?;
        let max_len = strips.iter().map(Vec::len).max().unwrap_or(0);
        writer.write_all(b"| Stop |")?;
        for r in 0..strips.len() {
            write!(writer, " Reel {} |", r + 1)?;
        }
        writer.write_all(b"\n| ---: |")?;
        for _ in 0..strips.len() {
            writer.write_all(b" :--- |")?;
        }
        writer.write_all(b"\n")?;
        for stop in 0..max_len {
            write!(writer, "| {stop} |")?;
            for strip in strips {
                match strip.get(stop) {
                    Some(sym) => write!(writer, " {} |", escape_markdown(sym))?,
                    None => write!(writer, " {ABSENT} |")?,
                }
            }
            writer.write_all(b"\n")?;
        }
        writer.write_all(b"\n")?;
    }

    Ok(())
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    #[test]
    fn escapes_pipes_newlines_backticks_html_and_controls() {
        let raw = "Evil | Title\r\n## Heading\nLine\t`code`\\path<script>\x00\x07\x7F\u{0085}";
        let escaped = escape_markdown(raw);
        assert!(!escaped.contains('\n'));
        assert!(!escaped.contains('\r'));
        assert!(!escaped.contains('\t'));
        assert!(!escaped.chars().any(char::is_control));
        assert_eq!(
            escaped,
            "Evil \\| Title ## Heading Line \\`code\\`\\\\path&lt;script&gt;"
        );
    }
}
