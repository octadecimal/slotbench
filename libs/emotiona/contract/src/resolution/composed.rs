use super::{
    AuthorAward, AuthorLine, Bounded, Draft, MAX_SYMBOLS, Mode, ModeGridEffects, Object,
    ResolvedSnapshot, inheritance, inherited, valid_id,
};
use crate::{
    Amount, Award, Definition, Snapshot,
    composed::{
        self, COMPOSED_MATH_TAG, ComposedLine, ComposedModeDefinition, DEFAULT_DIMENSIONS,
        EVALUATOR_VERSION as COMPOSED_VERSION, FeatureConfig, GridDimensions, MAX_AWARDS_V8,
        MAX_BYTES_V8, MAX_FEATURES, MAX_LINES_V8, MAX_REELS, ModeSource, WagerMode,
    },
    grid_effects, independent, require,
    stream::STREAM_VERSION,
    win_rules::{Layout, WinRules},
};
use serde::{Deserialize, Deserializer, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};

#[derive(Serialize)]
#[serde(untagged)]
enum CanonicalSourceOut<'a> {
    Cyclic(&'a [Vec<String>]),
    Independent {
        #[serde(rename = "independentWeights")]
        weights: &'a [(String, u32)],
    },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SparseOverrideOut<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    symbols: Option<&'a [String]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<CanonicalSourceOut<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    lines: Option<Vec<(&'a str, &'a [usize])>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    awards: Option<Vec<(&'a str, usize, String)>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    win_rules: Option<&'a WinRules>,
    #[serde(skip_serializing_if = "Option::is_none")]
    grid_effects: Option<Option<&'a grid_effects::Config>>,
}

fn canonical_source_out(source: &ModeSource) -> CanonicalSourceOut<'_> {
    match source {
        ModeSource::Cyclic(strips) => CanonicalSourceOut::Cyclic(strips),
        ModeSource::Independent(weights) => CanonicalSourceOut::Independent { weights },
    }
}

fn canonical_lines_out(lines: &[ComposedLine]) -> Vec<(&str, &[usize])> {
    lines
        .iter()
        .map(|line| (line.id.as_str(), line.rows.as_slice()))
        .collect()
}

fn canonical_awards_out(awards: &[Award]) -> Vec<(&str, usize, String)> {
    awards
        .iter()
        .map(|award| {
            (
                award.symbol_id.as_str(),
                award.count,
                award.amount.0.to_string(),
            )
        })
        .collect()
}

pub(crate) fn encode_composed_math(
    resolved: &composed::Resolved,
    stream_version: u32,
) -> Result<Vec<u8>, String> {
    let base = &resolved.base;
    let base_tuple = (
        &base.mode_id,
        &base.symbols,
        canonical_source_out(&base.source),
        canonical_lines_out(&base.lines),
        canonical_awards_out(&base.awards),
        &base.win_rules,
        base.grid_effects.as_ref(),
    );
    let feature_grid_effects = resolved.feature_base_grid_effects();
    let feature_overrides: Vec<(&str, SparseOverrideOut<'_>)> = resolved
        .feature_modes
        .iter()
        .map(|mode| {
            let sparse = SparseOverrideOut {
                symbols: (mode.symbols != base.symbols).then_some(mode.symbols.as_slice()),
                source: (mode.source != base.source).then(|| canonical_source_out(&mode.source)),
                lines: (mode.lines != base.lines).then(|| canonical_lines_out(&mode.lines)),
                awards: (mode.awards != base.awards).then(|| canonical_awards_out(&mode.awards)),
                win_rules: (mode.win_rules != base.win_rules).then_some(&mode.win_rules),
                grid_effects: (mode.grid_effects != feature_grid_effects)
                    .then_some(mode.grid_effects.as_ref()),
            };
            (mode.mode_id.as_str(), sparse)
        })
        .collect();
    let bytes = match &resolved.wager_mode {
        None => serde_json::to_vec(&(
            COMPOSED_MATH_TAG,
            COMPOSED_VERSION,
            stream_version,
            resolved.dimensions,
            resolved.layout.as_ref(),
            base_tuple,
            feature_overrides,
            &resolved.features,
        )),
        Some(wager_mode) => serde_json::to_vec(&(
            COMPOSED_MATH_TAG,
            COMPOSED_VERSION,
            stream_version,
            resolved.dimensions,
            resolved.layout.as_ref(),
            base_tuple,
            feature_overrides,
            &resolved.features,
            wager_mode,
        )),
    }
    .map_err(|error| error.to_string())?;
    require(
        bytes.len() <= MAX_BYTES_V8,
        "canonical math exceeds byte limit",
    )?;
    Ok(bytes)
}

fn build_snapshot(
    draft_id: String,
    math_hash: String,
    dimensions: GridDimensions,
    base: &ComposedModeDefinition,
) -> Snapshot {
    let (strips, independent_weights) = match &base.source {
        ModeSource::Cyclic(s) if dimensions == DEFAULT_DIMENSIONS && s.len() == 5 => {
            (std::array::from_fn(|i| s[i].clone()), None)
        }
        ModeSource::Cyclic(_) => (Default::default(), None),
        ModeSource::Independent(w) => (Default::default(), Some(w.clone())),
    };
    let lines = if dimensions == DEFAULT_DIMENSIONS {
        base.lines
            .iter()
            .filter_map(|line| {
                let rows: [usize; 5] = line.rows.as_slice().try_into().ok()?;
                Some(crate::Line {
                    id: line.id.clone(),
                    rows,
                })
            })
            .collect()
    } else {
        Vec::new()
    };
    Snapshot {
        version: 1,
        id: math_hash,
        evaluator_version: COMPOSED_VERSION,
        definition: Definition {
            version: 1,
            id: draft_id,
            mode_id: base.mode_id.clone(),
            symbols: base.symbols.clone(),
            strips,
            independent_weights,
            lines,
            awards: base.awards.clone(),
        },
    }
}

fn validate_composed_mode(
    mode: &mut ComposedModeDefinition,
    dimensions: GridDimensions,
    layout: Option<&Layout>,
) -> Result<(), &'static str> {
    require(valid_id(&mode.mode_id), "invalid mode ID")?;
    require(
        !mode.symbols.is_empty() && mode.symbols.iter().all(|id| valid_id(id)),
        "invalid symbol IDs",
    )?;
    mode.symbols.sort_unstable();
    require(
        mode.symbols.windows(2).all(|pair| pair[0] != pair[1]),
        "invalid symbol IDs",
    )?;

    match &mut mode.source {
        ModeSource::Cyclic(strips) => {
            require(strips.len() == dimensions.reels, "invalid strip")?;
            require(
                strips.iter().all(|strip| {
                    !strip.is_empty() && strip.iter().all(|symbol| mode.symbols.contains(symbol))
                }),
                "invalid strip",
            )?;
        }
        ModeSource::Independent(weights) => {
            weights.sort_unstable();
            independent::validate(weights, &mode.symbols)?;
            independent::normalize(weights);
        }
    }

    require(mode.lines.len() <= MAX_LINES_V8, "too many lines")?;
    mode.lines.sort_unstable_by(|a, b| a.id.cmp(&b.id));
    let mut geometries = HashSet::new();
    require(
        mode.lines.windows(2).all(|pair| pair[0].id != pair[1].id)
            && mode.lines.iter().all(|line| {
                valid_id(&line.id)
                    && line.rows.len() == dimensions.reels
                    && line.rows.iter().all(|&row| row < dimensions.rows)
                    && geometries.insert(line.rows.as_slice())
            }),
        "invalid lines",
    )?;

    require(mode.awards.len() <= MAX_AWARDS_V8, "too many awards")?;
    mode.awards
        .sort_unstable_by(|a, b| (&a.symbol_id, a.count).cmp(&(&b.symbol_id, b.count)));
    require(
        mode.awards
            .windows(2)
            .all(|pair| (&pair[0].symbol_id, pair[0].count) != (&pair[1].symbol_id, pair[1].count))
            && mode.awards.iter().all(|award| {
                mode.symbols.contains(&award.symbol_id)
                    && (1..=dimensions.reels).contains(&award.count)
                    && award.amount.0 > 0
            }),
        "invalid awards",
    )?;

    // The largest cascade multiplier counts against the base award bounds.
    let largest_multiplier = mode
        .grid_effects
        .as_ref()
        .map_or(1, grid_effects::Config::largest_cascade_multiplier)
        .max(1);
    mode.win_rules.normalize_for_v8(
        &mode.symbols,
        &mode.lines,
        &mode.awards,
        dimensions,
        layout,
        largest_multiplier,
    )?;

    if let Some(grid) = &mut mode.grid_effects {
        grid.normalize_for_v8(&mode.symbols, dimensions, layout)?;
        if grid.is_until_no_win() {
            require(
                mode.win_rules.is_pay_once(),
                "untilNoWin cascades require payOnce win rules",
            )?;
        }
    }

    Ok(())
}

fn resolve_mode_from_draft(
    draft: &Draft,
    modes: &BTreeMap<&str, &Mode>,
    mode_id: &str,
    dimensions: GridDimensions,
    layout: Option<&Layout>,
    feature: bool,
) -> Result<ComposedModeDefinition, &'static str> {
    let chain = inheritance(mode_id, modes)?;
    let symbols = inherited(&chain, |mode| mode.symbols.as_ref())?.0.clone();
    let source_mode = chain
        .iter()
        .find(|mode| mode.strips.is_some() || mode.independent_weights.is_some())
        .ok_or("missing inherited math")?;
    let source = if let Some(weights) = &source_mode.independent_weights {
        ModeSource::Independent(weights.0.clone())
    } else if let Some(strips) = &source_mode.strips {
        ModeSource::Cyclic(strips.0.iter().map(|s| s.0.clone()).collect())
    } else {
        return Err("missing inherited math");
    };
    let lines_raw = &inherited(&chain, |mode| mode.lines.as_ref())?.0;
    let lines: Vec<ComposedLine> = lines_raw
        .iter()
        .map(|Object(AuthorLine { id, rows })| ComposedLine {
            id: id.clone(),
            rows: rows.0.iter().map(|&r| r as usize).collect(),
        })
        .collect();
    let awards_raw = &inherited(&chain, |mode| mode.awards.as_ref())?.0;
    let awards: Vec<Award> = awards_raw
        .iter()
        .map(
            |Object(AuthorAward {
                 symbol_id,
                 count,
                 amount,
                 quantize,
             })| {
                Ok(Award {
                    symbol_id: symbol_id.clone(),
                    count: *count as usize,
                    amount: super::exact::award(&amount.0, *quantize)?,
                })
            },
        )
        .collect::<Result<Vec<_>, &'static str>>()?;

    let win_rules = chain
        .iter()
        .find_map(|mode| mode.win_rules.as_ref().map(|Object(r)| r.clone()))
        .or_else(|| draft.win_rules.as_ref().map(|Object(r)| r.clone()))
        .ok_or("Evaluator 8 requires Win Rules")?;

    let own = chain.iter().find_map(|mode| match &mode.grid_effects {
        ModeGridEffects::Inherit => None,
        ModeGridEffects::Disabled => Some((mode, None)),
        ModeGridEffects::Override(config) => Some((mode, Some(config))),
    });
    let mut grid_effects = match own {
        Some((_, config)) => config.cloned(),
        None => draft.grid_effects.as_ref().map(|Object(c)| c.clone()),
    };
    if feature && let Some(config) = &grid_effects {
        // A feature takes over the base settings without their cascade
        // multipliers, and cannot list its own.
        if let Some((owner, _)) = own {
            let base_chain = inheritance(&draft.mode_id, modes)?;
            require(
                !config.lists_cascade_multipliers()
                    || base_chain.iter().any(|mode| mode.id == owner.id),
                "cascadeMultipliers are allowed only in the base mode",
            )?;
        }
        config.check_cascade_multipliers()?;
        grid_effects = Some(config.without_cascade_multipliers());
    }

    let mut mode = ComposedModeDefinition {
        mode_id: mode_id.to_owned(),
        symbols,
        source,
        lines,
        awards,
        win_rules,
        grid_effects,
    };
    validate_composed_mode(&mut mode, dimensions, layout)?;
    Ok(mode)
}

pub(super) fn resolve_draft_v8(draft: Draft) -> Result<ResolvedSnapshot, String> {
    require(
        draft.free_spins.is_none(),
        "Evaluator 8 uses features instead of legacy freeSpins",
    )?;
    let dimensions = draft
        .dimensions
        .as_ref()
        .map_or(DEFAULT_DIMENSIONS, |Object(dims)| *dims);
    dimensions.validate()?;

    let mut layout = draft.layout.as_ref().map(|Object(l)| l.clone());
    if let Some(l) = &mut layout {
        l.normalize_for(dimensions)?;
    }

    let mut modes_map = BTreeMap::new();
    for Object(mode) in &draft.modes.0 {
        require(valid_id(&mode.id), "invalid mode ID")?;
        require(
            mode.strips.is_none() || mode.independent_weights.is_none(),
            "mixed Lines sources",
        )?;
        require(
            modes_map.insert(mode.id.as_str(), mode).is_none(),
            "duplicate mode ID",
        )?;
    }
    for &id in modes_map.keys() {
        inheritance(id, &modes_map)?;
    }

    let base = resolve_mode_from_draft(
        &draft,
        &modes_map,
        &draft.mode_id,
        dimensions,
        layout.as_ref(),
        false,
    )?;

    let mut features: Vec<FeatureConfig> = draft
        .features
        .as_ref()
        .map_or_else(Vec::new, |Bounded(list)| {
            list.iter().map(|Object(f)| f.clone()).collect()
        });

    let mut feature_modes = Vec::with_capacity(features.len());
    let mut seen = HashSet::new();
    for feature in &features {
        require(
            seen.insert(feature.mode_id.as_str()),
            "duplicate feature mode ID",
        )?;
        feature_modes.push(resolve_mode_from_draft(
            &draft,
            &modes_map,
            &feature.mode_id,
            dimensions,
            layout.as_ref(),
            true,
        )?);
    }

    composed::normalize_features(
        &mut features,
        &base,
        &mut feature_modes,
        dimensions,
        layout.as_ref(),
    )?;

    let wager_mode = draft.wager_mode.map(|Object(mode)| mode);
    composed::validate_wager_mode(wager_mode.as_ref(), &base, &feature_modes, &features)?;
    composed::validate_base_grid_options(&base, &feature_modes, &features, wager_mode.as_ref())?;
    composed::validate_symbol_drops(&base, dimensions, layout.as_ref())?;
    composed::validate_round_counter(
        &base,
        &feature_modes,
        &features,
        wager_mode.as_ref(),
        dimensions,
        layout.as_ref(),
    )?;

    let resolved_composed = composed::Resolved {
        dimensions,
        layout,
        base,
        feature_modes,
        features,
        wager_mode,
        fast: std::sync::OnceLock::new(),
        round_counter_analysis: std::sync::OnceLock::new(),
    };

    let canonical_math = encode_composed_math(&resolved_composed, draft.stream_version)?;
    let math_hash = format!("{:x}", Sha256::digest(&canonical_math));
    let snapshot = build_snapshot(
        draft.id,
        math_hash.clone(),
        dimensions,
        &resolved_composed.base,
    );

    let resolved = ResolvedSnapshot {
        snapshot,
        stream_version: draft.stream_version,
        canonical_math,
        math_hash,
        presentation: draft.presentation.map(|Object(value)| value),
        target_hash: draft.target_hash,
        win_rules: None,
        free_spins: None,
        grid_effects: None,
        composed: Some(resolved_composed),
        maximum_return_policy: None,
    };

    match draft.maximum_return_policy {
        Some(Object(policy)) => super::bind_maximum_return(resolved, policy),
        None => Ok(resolved),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IndependentSourceIn {
    independent_weights: Bounded<(String, u32), MAX_SYMBOLS>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CanonicalSourceIn {
    Cyclic(Bounded<Bounded<String, { super::MAX_STOPS }>, MAX_REELS>),
    Independent(Object<IndependentSourceIn>),
}

impl CanonicalSourceIn {
    fn into_mode_source(self, symbols: &[String]) -> Result<ModeSource, &'static str> {
        match self {
            Self::Cyclic(strips) => Ok(ModeSource::Cyclic(
                strips.0.into_iter().map(|s| s.0).collect(),
            )),
            Self::Independent(Object(src)) => {
                let weights = src.independent_weights.0;
                independent::validate(&weights, symbols)?;
                let mut normalized = weights.clone();
                independent::normalize(&mut normalized);
                require(weights == normalized, "noncanonical independent weights")?;
                Ok(ModeSource::Independent(weights))
            }
        }
    }
}

type CanonicalBaseModeIn = (
    String,
    Bounded<String, MAX_SYMBOLS>,
    CanonicalSourceIn,
    Bounded<(String, Bounded<usize, MAX_REELS>), MAX_LINES_V8>,
    Bounded<(String, usize, Amount), MAX_AWARDS_V8>,
    Object<WinRules>,
    Option<Object<grid_effects::Config>>,
);

#[derive(Default)]
enum CanonicalGridOverrideIn {
    #[default]
    Absent,
    Disabled,
    Present(grid_effects::Config),
}

impl<'de> Deserialize<'de> for CanonicalGridOverrideIn {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let opt = Option::<Object<grid_effects::Config>>::deserialize(deserializer)?;
        Ok(match opt {
            None => Self::Disabled,
            Some(Object(config)) => Self::Present(config),
        })
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SparseOverrideIn {
    #[serde(default)]
    symbols: Option<Bounded<String, MAX_SYMBOLS>>,
    #[serde(default)]
    source: Option<CanonicalSourceIn>,
    #[serde(default)]
    lines: Option<Bounded<(String, Bounded<usize, MAX_REELS>), MAX_LINES_V8>>,
    #[serde(default)]
    awards: Option<Bounded<(String, usize, Amount), MAX_AWARDS_V8>>,
    #[serde(default, deserialize_with = "super::present_object")]
    win_rules: Option<Object<WinRules>>,
    #[serde(default)]
    grid_effects: CanonicalGridOverrideIn,
}

struct CanonicalComposedMathIn {
    tag: String,
    version: u32,
    stream_version: u32,
    dimensions: Object<GridDimensions>,
    layout: Option<Object<Layout>>,
    base: CanonicalBaseModeIn,
    overrides: Bounded<(String, Object<SparseOverrideIn>), MAX_FEATURES>,
    features: Bounded<Object<FeatureConfig>, MAX_FEATURES>,
    wager_mode: Option<Object<WagerMode>>,
}

impl<'de> Deserialize<'de> for CanonicalComposedMathIn {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        use serde::de::{Error, IgnoredAny, SeqAccess, Visitor};
        use std::fmt;

        struct TupleVisitor;

        impl<'de> Visitor<'de> for TupleVisitor {
            type Value = CanonicalComposedMathIn;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an 8- or 9-element composed canonical math tuple")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut seq: A) -> Result<Self::Value, A::Error> {
                let tag = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(0, &self))?;
                let version = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(1, &self))?;
                let stream_version = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(2, &self))?;
                let dimensions = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(3, &self))?;
                let layout = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(4, &self))?;
                let base = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(5, &self))?;
                let overrides = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(6, &self))?;
                let features = seq
                    .next_element()?
                    .ok_or_else(|| A::Error::invalid_length(7, &self))?;
                // Optional 9th element: Object<WagerMode> strictly rejects `null`
                // while returning Ok(None) when the 8-element tuple ends cleanly.
                let wager_mode = seq.next_element::<Object<WagerMode>>()?;
                if seq.next_element::<IgnoredAny>()?.is_some() {
                    return Err(A::Error::invalid_length(10, &self));
                }
                Ok(CanonicalComposedMathIn {
                    tag,
                    version,
                    stream_version,
                    dimensions,
                    layout,
                    base,
                    overrides,
                    features,
                    wager_mode,
                })
            }
        }

        deserializer.deserialize_seq(TupleVisitor)
    }
}

pub(super) fn read_canonical_composed(bytes: &[u8]) -> Result<ResolvedSnapshot, String> {
    require(
        bytes.len() <= MAX_BYTES_V8,
        "canonical math exceeds byte limit",
    )?;
    let CanonicalComposedMathIn {
        tag,
        version,
        stream_version,
        dimensions: Object(dimensions),
        layout: layout_opt,
        base: (mode_id, symbols, source_in, lines_in, awards_in, Object(win_rules), grid_opt),
        overrides: overrides_in,
        features: features_in,
        wager_mode: wager_mode_opt,
    } = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;

    require(
        tag == COMPOSED_MATH_TAG && version == COMPOSED_VERSION && stream_version == STREAM_VERSION,
        "unsupported composed canonical math version",
    )?;
    dimensions.validate()?;

    let mut layout = layout_opt.map(|Object(l)| l);
    if let Some(l) = &mut layout {
        l.normalize_for(dimensions)?;
    }

    let base_symbols = symbols.0;
    require(base_symbols.is_sorted(), "unordered canonical math")?;
    let base_source = source_in.into_mode_source(&base_symbols)?;
    let base_lines: Vec<ComposedLine> = lines_in
        .0
        .into_iter()
        .map(|(id, rows)| ComposedLine { id, rows: rows.0 })
        .collect();
    let base_awards: Vec<Award> = awards_in
        .0
        .into_iter()
        .map(|(symbol_id, count, amount)| Award {
            symbol_id,
            count,
            amount,
        })
        .collect();
    let mut base = ComposedModeDefinition {
        mode_id,
        symbols: base_symbols,
        source: base_source,
        lines: base_lines,
        awards: base_awards,
        win_rules,
        grid_effects: grid_opt.map(|Object(c)| c),
    };
    validate_composed_mode(&mut base, dimensions, layout.as_ref())?;

    let feature_base_grid = base
        .grid_effects
        .as_ref()
        .map(grid_effects::Config::without_cascade_multipliers);
    let mut feature_modes = Vec::with_capacity(overrides_in.0.len());
    for (feat_mode_id, Object(ov)) in overrides_in.0 {
        require(
            valid_id(&feat_mode_id) && feat_mode_id != base.mode_id,
            "invalid feature mode ID",
        )?;
        let feat_symbols = match ov.symbols {
            Some(Bounded(syms)) => {
                require(
                    syms != base.symbols,
                    "redundant equal-to-base symbols override",
                )?;
                syms
            }
            None => base.symbols.clone(),
        };
        let feat_source = match ov.source {
            Some(src) => {
                let parsed = src.into_mode_source(&feat_symbols)?;
                require(
                    parsed != base.source,
                    "redundant equal-to-base source override",
                )?;
                parsed
            }
            None => base.source.clone(),
        };
        let feat_lines = match ov.lines {
            Some(Bounded(ls)) => {
                let parsed: Vec<ComposedLine> = ls
                    .into_iter()
                    .map(|(id, rows)| ComposedLine { id, rows: rows.0 })
                    .collect();
                require(
                    parsed != base.lines,
                    "redundant equal-to-base lines override",
                )?;
                parsed
            }
            None => base.lines.clone(),
        };
        let feat_awards = match ov.awards {
            Some(Bounded(aw)) => {
                let parsed: Vec<Award> = aw
                    .into_iter()
                    .map(|(symbol_id, count, amount)| Award {
                        symbol_id,
                        count,
                        amount,
                    })
                    .collect();
                require(
                    parsed != base.awards,
                    "redundant equal-to-base awards override",
                )?;
                parsed
            }
            None => base.awards.clone(),
        };
        let feat_win_rules = match ov.win_rules {
            Some(Object(mut wr)) => {
                wr.normalize_for_v8(
                    &feat_symbols,
                    &feat_lines,
                    &feat_awards,
                    dimensions,
                    layout.as_ref(),
                    1,
                )?;
                require(
                    wr != base.win_rules,
                    "redundant equal-to-base winRules override",
                )?;
                wr
            }
            None => base.win_rules.clone(),
        };
        let feat_grid_effects = match ov.grid_effects {
            CanonicalGridOverrideIn::Absent => feature_base_grid.clone(),
            CanonicalGridOverrideIn::Disabled => {
                require(
                    base.grid_effects.is_some(),
                    "redundant equal-to-base gridEffects override",
                )?;
                None
            }
            CanonicalGridOverrideIn::Present(mut cfg) => {
                cfg.normalize_for_v8(&feat_symbols, dimensions, layout.as_ref())?;
                require(
                    !cfg.lists_cascade_multipliers(),
                    "cascadeMultipliers are allowed only in the base mode",
                )?;
                require(
                    feature_base_grid.as_ref() != Some(&cfg),
                    "redundant equal-to-base gridEffects override",
                )?;
                Some(cfg)
            }
        };

        let mut mode = ComposedModeDefinition {
            mode_id: feat_mode_id,
            symbols: feat_symbols,
            source: feat_source,
            lines: feat_lines,
            awards: feat_awards,
            win_rules: feat_win_rules,
            grid_effects: feat_grid_effects,
        };
        validate_composed_mode(&mut mode, dimensions, layout.as_ref())?;
        feature_modes.push(mode);
    }

    require(
        feature_modes
            .windows(2)
            .all(|pair| pair[0].mode_id < pair[1].mode_id),
        "unordered or duplicate feature modes",
    )?;

    let mut features: Vec<FeatureConfig> = features_in.0.into_iter().map(|Object(f)| f).collect();
    composed::normalize_features(
        &mut features,
        &base,
        &mut feature_modes,
        dimensions,
        layout.as_ref(),
    )?;

    let wager_mode = wager_mode_opt.map(|Object(mode)| mode);
    composed::validate_wager_mode(wager_mode.as_ref(), &base, &feature_modes, &features)?;
    composed::validate_base_grid_options(&base, &feature_modes, &features, wager_mode.as_ref())?;
    composed::validate_symbol_drops(&base, dimensions, layout.as_ref())?;
    composed::validate_round_counter(
        &base,
        &feature_modes,
        &features,
        wager_mode.as_ref(),
        dimensions,
        layout.as_ref(),
    )?;

    let resolved_composed = composed::Resolved {
        dimensions,
        layout,
        base,
        feature_modes,
        features,
        wager_mode,
        fast: std::sync::OnceLock::new(),
        round_counter_analysis: std::sync::OnceLock::new(),
    };

    let canonical_math = encode_composed_math(&resolved_composed, stream_version)?;
    require(canonical_math == bytes, "noncanonical math bytes")?;

    let math_hash = format!("{:x}", Sha256::digest(bytes));
    let snapshot = build_snapshot(
        math_hash.clone(),
        math_hash.clone(),
        dimensions,
        &resolved_composed.base,
    );

    Ok(ResolvedSnapshot {
        snapshot,
        stream_version,
        canonical_math,
        math_hash,
        presentation: None,
        target_hash: None,
        win_rules: None,
        free_spins: None,
        grid_effects: None,
        composed: Some(resolved_composed),
        maximum_return_policy: None,
    })
}
