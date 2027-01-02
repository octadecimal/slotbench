use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};

use crate::{
    Amount,
    composed::{self, FeatureBehavior, ModeSource},
    free_spins, independent, lines,
    resolution::{ResolvedSnapshot, encode_composed_math, read_canonical_lines},
    round::play_resolved_round_bounded,
    stream::Seed,
};

use super::{Metrics, Rejection, Settings};

#[derive(Debug, Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Variants {
    Strip {
        reel: usize,
        min: usize,
        max: usize,
        #[serde(default)]
        limits: Vec<ArrangementLimit>,
        patches: Vec<StripPatch>,
    },
    Weights {
        feature: bool,
        symbol_id: String,
        weights: Vec<(String, u32)>,
        min: u32,
        max: u32,
        values: Vec<u32>,
    },
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ArrangementLimit {
    pub symbol_id: String,
    pub min_separation: usize,
    pub max_stack: usize,
    pub max_visible: usize,
}

#[derive(Clone, Debug, Default, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(deny_unknown_fields)]
pub struct StripPatch {
    pub length: usize,
    pub stops: Vec<(usize, String)>,
}

impl Variants {
    pub(super) fn len(&self) -> usize {
        match self {
            Self::Strip { patches, .. } => patches.len(),
            Self::Weights { values, .. } => values.len(),
        }
    }

    pub(super) fn valid(&self, source: &ResolvedSnapshot, settings: &Settings) -> bool {
        if self.len() >= 64
            || !settings.awards.is_empty()
            || !settings.counts.is_empty()
            || !settings.ties.is_empty()
            || !settings.award_order.is_empty()
        {
            return false;
        }
        let definition = &source.snapshot().definition;
        let version = source.snapshot().evaluator_version;
        match self {
            Self::Strip {
                reel,
                min,
                max,
                limits,
                patches,
            } => {
                version == lines::LINES_EVALUATOR_VERSION
                    && definition.strips.get(*reel).is_some_and(|strip| {
                        (1..=4096).contains(min)
                            && (*min..=4096).contains(max)
                            && (*min..=*max).contains(&strip.len())
                            && respects_limits(strip, limits)
                    })
                    && limits.len() <= definition.symbols.len()
                    && limits.iter().all(|limit| {
                        definition.symbols.contains(&limit.symbol_id)
                            && limit.min_separation < 4096
                            && (1..=4096).contains(&limit.max_stack)
                            && limit.max_visible <= 3
                    })
                    && patches.iter().all(|patch| patch.stops.len() <= 128)
                    && settings.stop_locks.iter().all(|lock| {
                        definition
                            .strips
                            .get(lock.reel)
                            .is_some_and(|strip| lock.stop < strip.len())
                    })
                    && settings.count_locks.iter().all(|lock| {
                        definition.symbols.contains(&lock.symbol_id)
                            && definition.strips.get(lock.reel).is_some_and(|strip| {
                                strip.iter().filter(|id| **id == lock.symbol_id).count()
                                    == lock.count as usize
                            })
                    })
            }
            Self::Weights {
                feature,
                symbol_id,
                weights,
                min,
                max,
                values,
            } => {
                let selected = if *feature && version == free_spins::EVALUATOR_VERSION {
                    source.free_spins().map(|feature| {
                        (
                            feature.definition.symbols.as_slice(),
                            feature.definition.independent_weights.as_ref(),
                        )
                    })
                } else if *feature && version == composed::EVALUATOR_VERSION {
                    source
                        .composed()
                        .and_then(first_free_spins_mode)
                        .map(|(_, mode)| {
                            (
                                mode.symbols.as_slice(),
                                match &mode.source {
                                    ModeSource::Independent(w) => Some(w),
                                    ModeSource::Cyclic(_) => None,
                                },
                            )
                        })
                } else if !feature && version == independent::EVALUATOR_VERSION {
                    Some((
                        definition.symbols.as_slice(),
                        definition.independent_weights.as_ref(),
                    ))
                } else if !feature && version == composed::EVALUATOR_VERSION {
                    source.composed().map(|comp| {
                        (
                            comp.base.symbols.as_slice(),
                            match &comp.base.source {
                                ModeSource::Independent(w) => Some(w),
                                ModeSource::Cyclic(_) => None,
                            },
                        )
                    })
                } else {
                    None
                };
                selected.is_some_and(|(symbols, current_weights)| {
                    weights.len() <= symbols.len()
                        && weights.windows(2).all(|pair| pair[0].0 < pair[1].0)
                        && weights.iter().all(|(id, weight)| {
                            symbols.contains(id) && *weight <= independent::MAX_WEIGHT
                        })
                        && min <= max
                        && *max <= independent::MAX_WEIGHT
                        && weights
                            .iter()
                            .any(|(id, weight)| id == symbol_id && (*min..=*max).contains(weight))
                        && values.iter().all(|value| (*min..=*max).contains(value))
                        && normalized_weights(weights).as_ref() == current_weights
                })
            }
        }
    }

    pub(super) fn materialize(
        &self,
        source: &ResolvedSnapshot,
        settings: &Settings,
        iteration: usize,
    ) -> Result<ResolvedSnapshot, Rejection> {
        let invalid = Rejection::InvalidSnapshot;
        if iteration == 0 {
            return read_canonical_lines(source.canonical_math()).map_err(|_| invalid);
        }
        let definition = &source.snapshot().definition;
        let bytes = match self {
            Self::Strip {
                reel,
                min,
                max,
                limits,
                patches,
            } => {
                let patch = patches.get(iteration - 1).ok_or(invalid)?;
                let mut strips = definition.strips.clone();
                let original = &definition.strips[*reel];
                let strip = &mut strips[*reel];
                if !(*min..=*max).contains(&patch.length) {
                    return Err(Rejection::ReelCountBounds);
                }
                strip.resize(patch.length, String::new());
                let mut seen = BTreeSet::new();
                for (stop, symbol) in &patch.stops {
                    if !seen.insert(*stop) {
                        return Err(invalid);
                    }
                    strip.get_mut(*stop).ok_or(invalid)?.clone_from(symbol);
                }
                if !keeps_arrangement_scope(original, strip)
                    || !respects_limits(strip, limits)
                    || settings.stop_locks.iter().any(|lock| {
                        lock.reel == *reel
                            && strip.get(lock.stop) != definition.strips[*reel].get(lock.stop)
                    })
                    || settings.count_locks.iter().any(|lock| {
                        lock.reel == *reel
                            && strip.iter().filter(|id| **id == lock.symbol_id).count()
                                != lock.count as usize
                    })
                {
                    return Err(Rejection::ReelCountBounds);
                }
                with_source(source.canonical_math(), &strips).ok_or(invalid)?
            }
            Self::Weights {
                feature,
                symbol_id,
                weights,
                values,
                ..
            } => {
                let value = *values.get(iteration - 1).ok_or(invalid)?;
                let mut weights = weights.clone();
                weights
                    .iter_mut()
                    .find(|(id, _)| id == symbol_id)
                    .ok_or(invalid)?
                    .1 = value;
                let weights = normalized_weights(&weights).ok_or(invalid)?;
                if let Some(comp) = source.composed() {
                    let mut base = comp.base.clone();
                    let mut feature_modes = comp.feature_modes.clone();
                    let mut features = comp.features.clone();
                    if *feature {
                        let (mode_id, _) = first_free_spins_mode(comp).ok_or(invalid)?;
                        feature_modes
                            .iter_mut()
                            .find(|mode| mode.mode_id == mode_id)
                            .ok_or(invalid)?
                            .source = ModeSource::Independent(weights);
                    } else {
                        base.source = ModeSource::Independent(weights);
                    }
                    composed::normalize_features(
                        &mut features,
                        &base,
                        &mut feature_modes,
                        comp.dimensions,
                        comp.layout.as_ref(),
                    )
                    .map_err(|_| invalid)?;
                    let next_resolved = composed::Resolved {
                        dimensions: comp.dimensions,
                        layout: comp.layout.clone(),
                        base,
                        feature_modes,
                        features,
                        wager_mode: comp.wager_mode.clone(),
                        fast: std::sync::OnceLock::new(),
                        round_counter_analysis: std::sync::OnceLock::new(),
                    };
                    let composed_bytes =
                        encode_composed_math(&next_resolved, source.stream_version())
                            .map_err(|_| invalid)?;
                    return read_canonical_lines(&composed_bytes).map_err(|_| invalid);
                }
                let new_source = serde_json::json!({ "independentWeights": weights });
                if *feature {
                    let [tag, version, base, mode, config]: [&RawValue; 5] =
                        serde_json::from_slice(source.canonical_math()).map_err(|_| invalid)?;
                    let mode = with_source(mode.get().as_bytes(), &new_source).ok_or(invalid)?;
                    serde_json::value::to_raw_value(&(tag, version, base, mode, config))
                        .map_err(|_| invalid)?
                } else {
                    with_source(source.canonical_math(), &new_source).ok_or(invalid)?
                }
            }
        };
        read_canonical_lines(bytes.get().as_bytes()).map_err(|_| invalid)
    }
}

fn keeps_arrangement_scope(original: &[String], candidate: &[String]) -> bool {
    if original.len() != candidate.len() {
        let shared = original.len().min(candidate.len());
        return original[..shared] == candidate[..shared];
    }
    let mut before: Vec<_> = original.iter().collect();
    let mut after: Vec<_> = candidate.iter().collect();
    before.sort_unstable();
    after.sort_unstable();
    before == after
}

pub(super) fn normalized_weights(weights: &[(String, u32)]) -> Option<Vec<(String, u32)>> {
    let mut positive: Vec<_> = weights
        .iter()
        .filter(|(_, weight)| *weight > 0)
        .cloned()
        .collect();
    if positive.is_empty() {
        return None;
    }
    independent::normalize(&mut positive);
    Some(positive)
}

fn with_source(bytes: &[u8], source: &impl Serialize) -> Option<Box<RawValue>> {
    let [
        tag,
        version,
        definition,
        evaluator,
        stream,
        mode,
        symbols,
        _,
        lines,
        awards,
    ]: [&RawValue; 10] = serde_json::from_slice(bytes).ok()?;
    serde_json::value::to_raw_value(&(
        tag, version, definition, evaluator, stream, mode, symbols, source, lines, awards,
    ))
    .ok()
}

pub(super) fn respects_limits(strip: &[String], limits: &[ArrangementLimit]) -> bool {
    respects_limits_with_rows(strip, limits, 3)
}

pub(super) fn respects_limits_with_rows(
    strip: &[String],
    limits: &[ArrangementLimit],
    rows: usize,
) -> bool {
    limits.iter().all(|rule| {
        let mut positions = strip
            .iter()
            .enumerate()
            .filter_map(|(i, id)| (id == &rule.symbol_id).then_some(i));
        let Some(first) = positions.next() else {
            return true;
        };
        let size = strip.len();
        let mut previous = first;
        let mut stack = 1;
        let mut leading = 0;
        for stop in positions {
            let gap = stop - previous;
            if gap <= rule.min_separation {
                return false;
            }
            if gap == 1 {
                stack += 1;
            } else {
                if leading == 0 {
                    leading = stack;
                }
                stack = 1;
            }
            if stack > rule.max_stack {
                return false;
            }
            previous = stop;
        }
        let wrap = size - previous + first;
        wrap > rule.min_separation
            && (wrap != 1 || leading + stack <= rule.max_stack)
            && (rule.max_visible >= rows
                || (0..size).all(|start| {
                    (0..rows)
                        .filter(|offset| strip[(start + offset) % size] == rule.symbol_id)
                        .count()
                        <= rule.max_visible
                }))
    })
}

pub(super) fn seeds(settings: &Settings) -> Vec<Seed> {
    (0..settings.samples)
        .map(|index| {
            Sha256::new()
                .chain_update(b"emotiona-fit-round-v1")
                .chain_update(settings.sample_seed)
                .chain_update(index.to_be_bytes())
                .finalize()
                .into()
        })
        .collect()
}

pub(super) fn measure(
    snapshot: &ResolvedSnapshot,
    seeds: &[Seed],
    cap: Amount,
) -> Option<(Metrics, BTreeSet<Amount>)> {
    let mut payouts = BTreeSet::new();
    let (mut total_units, mut hits) = (0, 0);
    let rules = snapshot.default_rules(Some(cap));
    let max_bytes = if snapshot.composed().is_some() {
        2 * 1024 * 1024
    } else {
        512 * 1024
    };
    for &seed in seeds {
        let round = play_resolved_round_bounded(snapshot, seed, rules, max_bytes).ok()?;
        let payout = round.allocation_payout()?;
        total_units += u128::from(payout.0);
        hits += u32::from(payout.0 != 0);
        payouts.insert(payout);
    }
    Some((
        Metrics::basic(seeds.len() as u32, hits, total_units, payouts.len())
            .with_wager(snapshot.wager()),
        payouts,
    ))
}

fn first_free_spins_mode(
    comp: &composed::Resolved,
) -> Option<(&str, &composed::ComposedModeDefinition)> {
    comp.features.iter().find_map(|feat| {
        (!matches!(feat.behavior, FeatureBehavior::Reset { .. })).then(|| {
            let mode = comp
                .mode(&feat.mode_id)
                .expect("validated composed feature mode");
            (feat.mode_id.as_str(), mode)
        })
    })
}
