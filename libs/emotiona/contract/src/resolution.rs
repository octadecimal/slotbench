mod composed;
mod exact;

pub(crate) use composed::encode_composed_math;

use crate::{Amount, Award, Definition, Line, Snapshot, require};
use crate::{
    composed::{
        self as composed_model, BASE_WAGER, EVALUATOR_VERSION as COMPOSED_VERSION, FeatureConfig,
        GridDimensions, MAX_AWARDS_V8, MAX_BYTES_V8, MAX_FEATURES, MAX_LINES_V8, MAX_REELS,
        MAX_STEPS_V8, WagerMode,
    },
    free_spins::{self, EVALUATOR_VERSION as FREE_SPINS_VERSION},
    grid_effects::{self, EVALUATOR_VERSION as GRID_EFFECTS_VERSION},
    maximum_return::MaximumReturnPolicy,
    round::{MAX_STEPS, Rules},
    stream::STREAM_VERSION,
    win_rules::{
        EVALUATOR_VERSION as WIN_RULES_VERSION, Layout, TOPOLOGY_EVALUATOR_VERSION, WinRules,
    },
};
use crate::{independent, lines::LINES_EVALUATOR_VERSION};
use exact::Quantize;
use serde::{
    Deserialize, Deserializer, Serialize,
    de::{Error, IgnoredAny, MapAccess, SeqAccess, Visitor, value::MapAccessDeserializer},
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fmt, marker::PhantomData};

const MAX_BYTES: usize = 256 * 1024;
const MAX_MODES: usize = 32;
const MAX_CHAIN: usize = 16;
const MAX_SYMBOLS: usize = 128;
const MAX_STOPS: usize = 4096;
const MAX_LINES: usize = 243;
const MAX_AWARDS: usize = MAX_SYMBOLS * 5;
const MAX_TOKENS: usize = 31;

struct Bounded<T, const N: usize>(Vec<T>);

// Derived serde structs also accept positional arrays. This wire format only
// accepts objects, so enter their derived visitors through the map boundary.
pub(crate) struct Object<T>(pub(crate) T);

impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Fields<T>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>> Visitor<'de> for Fields<T> {
            type Value = Object<T>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a resolution object")
            }

            fn visit_map<A: MapAccess<'de>>(self, input: A) -> Result<Self::Value, A::Error> {
                T::deserialize(MapAccessDeserializer::new(input)).map(Object)
            }
        }

        deserializer.deserialize_map(Fields(PhantomData))
    }
}

impl<'de, T: Deserialize<'de>, const N: usize> Deserialize<'de> for Bounded<T, N> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Sequence<T, const N: usize>(PhantomData<T>);

        impl<'de, T: Deserialize<'de>, const N: usize> Visitor<'de> for Sequence<T, N> {
            type Value = Bounded<T, N>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(formatter, "an array of at most {N} entries")
            }

            fn visit_seq<A: SeqAccess<'de>>(self, mut input: A) -> Result<Self::Value, A::Error> {
                let mut items = Vec::new();
                while items.len() < N {
                    let Some(item) = input.next_element()? else {
                        return Ok(Bounded(items));
                    };
                    items.push(item);
                }
                if input.next_element::<IgnoredAny>()?.is_some() {
                    return Err(A::Error::custom("array exceeds resolution limit"));
                }
                Ok(Bounded(items))
            }
        }

        deserializer.deserialize_seq(Sequence(PhantomData))
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Draft {
    version: u32,
    evaluator_version: u32,
    stream_version: u32,
    id: String,
    mode_id: String,
    modes: Bounded<Object<Mode>, MAX_MODES>,
    presentation: Option<Object<Presentation>>,
    target_hash: Option<String>,
    #[serde(default, deserialize_with = "present_object")]
    dimensions: Option<Object<GridDimensions>>,
    #[serde(default, deserialize_with = "present_object")]
    layout: Option<Object<Layout>>,
    #[serde(default, deserialize_with = "present_object")]
    win_rules: Option<Object<WinRules>>,
    #[serde(default, deserialize_with = "present_object")]
    free_spins: Option<Object<free_spins::Config>>,
    #[serde(default, deserialize_with = "present_object")]
    grid_effects: Option<Object<grid_effects::Config>>,
    #[serde(default, deserialize_with = "present_features")]
    features: Option<Bounded<Object<FeatureConfig>, MAX_FEATURES>>,
    #[serde(default, deserialize_with = "present_object")]
    wager_mode: Option<Object<WagerMode>>,
    #[serde(default, deserialize_with = "present_object")]
    maximum_return_policy: Option<Object<MaximumReturnPolicy>>,
}

fn present_features<'de, D: Deserializer<'de>>(
    input: D,
) -> Result<Option<Bounded<Object<FeatureConfig>, MAX_FEATURES>>, D::Error> {
    Bounded::deserialize(input).map(Some)
}

fn present_object<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Option<Object<T>>, D::Error> {
    Object::deserialize(input).map(Some)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Presentation {
    pub label: String,
    pub layout: String,
}

#[derive(Default)]
enum ModeGridEffects {
    #[default]
    Inherit,
    Disabled,
    Override(grid_effects::Config),
}

impl<'de> Deserialize<'de> for ModeGridEffects {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Option::<Object<grid_effects::Config>>::deserialize(deserializer)?;
        Ok(match value {
            None => Self::Disabled,
            Some(Object(config)) => Self::Override(config),
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Mode {
    id: String,
    parent: Option<String>,
    symbols: Option<Bounded<String, MAX_SYMBOLS>>,
    strips: Option<Bounded<Bounded<String, MAX_STOPS>, MAX_REELS>>,
    #[serde(rename = "independentWeights")]
    independent_weights: Option<Bounded<(String, u32), MAX_SYMBOLS>>,
    lines: Option<Bounded<Object<AuthorLine>, MAX_LINES_V8>>,
    awards: Option<Bounded<Object<AuthorAward>, MAX_AWARDS_V8>>,
    #[serde(rename = "winRules", default, deserialize_with = "present_object")]
    win_rules: Option<Object<WinRules>>,
    #[serde(rename = "gridEffects", default)]
    grid_effects: ModeGridEffects,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AuthorLine {
    id: String,
    rows: Bounded<u32, MAX_REELS>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AuthorAward {
    symbol_id: String,
    count: u32,
    amount: Bounded<String, MAX_TOKENS>,
    quantize: Quantize,
}

#[derive(Debug)]
pub struct ResolvedSnapshot {
    snapshot: Snapshot,
    stream_version: u32,
    canonical_math: Vec<u8>,
    math_hash: String,
    presentation: Option<Presentation>,
    target_hash: Option<String>,
    win_rules: Option<WinRules>,
    free_spins: Option<free_spins::Resolved>,
    grid_effects: Option<grid_effects::Config>,
    composed: Option<composed_model::Resolved>,
    maximum_return_policy: Option<MaximumReturnPolicy>,
}

impl ResolvedSnapshot {
    pub fn composed(&self) -> Option<&composed_model::Resolved> {
        self.composed.as_ref()
    }

    pub fn has_until_no_win(&self) -> bool {
        self.composed
            .as_ref()
            .is_some_and(composed_model::Resolved::has_until_no_win)
    }

    pub fn round_counter(&self) -> Option<&grid_effects::RoundCounterConfig> {
        self.composed
            .as_ref()
            .and_then(composed_model::Resolved::round_counter)
    }

    pub fn has_round_counter(&self) -> bool {
        self.round_counter().is_some()
    }

    pub fn wager(&self) -> Amount {
        self.composed
            .as_ref()
            .map_or(BASE_WAGER, composed_model::Resolved::wager)
    }

    pub fn wager_mode(&self) -> Option<&WagerMode> {
        self.composed
            .as_ref()
            .and_then(composed_model::Resolved::wager_mode)
    }

    pub fn is_multi_spin(&self) -> bool {
        self.free_spins.is_some()
            || self.grid_effects.is_some()
            || self
                .composed
                .as_ref()
                .is_some_and(composed_model::Resolved::is_multi_spin)
    }

    pub fn default_step_limit(&self) -> u32 {
        if self.snapshot.evaluator_version == COMPOSED_VERSION {
            MAX_STEPS_V8
        } else {
            MAX_STEPS
        }
    }

    pub fn default_rules(&self, cap: Option<Amount>) -> Rules {
        Rules {
            step_limit: self.default_step_limit(),
            cap,
        }
    }

    pub fn maximum_return_policy(&self) -> Option<MaximumReturnPolicy> {
        self.maximum_return_policy
    }

    pub fn grid_effects(&self) -> Option<&grid_effects::Config> {
        self.grid_effects.as_ref()
    }

    pub fn free_spins(&self) -> Option<&free_spins::Resolved> {
        self.free_spins.as_ref()
    }

    pub fn win_rules(&self) -> Option<&WinRules> {
        self.win_rules.as_ref()
    }

    pub fn snapshot(&self) -> &Snapshot {
        &self.snapshot
    }

    pub fn stream_version(&self) -> u32 {
        self.stream_version
    }

    pub fn canonical_math(&self) -> &[u8] {
        &self.canonical_math
    }

    pub fn math_hash(&self) -> &str {
        &self.math_hash
    }

    pub fn presentation(&self) -> Option<&Presentation> {
        self.presentation.as_ref()
    }

    pub fn target_hash(&self) -> Option<&str> {
        self.target_hash.as_deref()
    }
}

pub(crate) fn valid_id(id: &str) -> bool {
    (1..=64).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.-".contains(&byte))
}

fn inheritance<'a>(
    id: &'a str,
    modes: &BTreeMap<&str, &'a Mode>,
) -> Result<Vec<&'a Mode>, &'static str> {
    let mut chain: Vec<&Mode> = Vec::new();
    let mut next = Some(id);
    while let Some(id) = next {
        require(
            !chain.iter().any(|mode| mode.id == id),
            "cyclic inheritance",
        )?;
        require(chain.len() < MAX_CHAIN, "inheritance exceeds depth limit")?;
        let mode = *modes.get(id).ok_or("unknown mode reference")?;
        chain.push(mode);
        next = mode.parent.as_deref();
    }
    Ok(chain)
}

fn inherited<'a, T>(
    chain: &[&'a Mode],
    field: impl Fn(&'a Mode) -> Option<&'a T>,
) -> Result<&'a T, &'static str> {
    chain
        .iter()
        .find_map(|mode| field(mode))
        .ok_or("missing inherited math")
}

fn definition(draft: &Draft, mode_id: &str) -> Result<Definition, &'static str> {
    let mut modes = BTreeMap::new();
    for Object(mode) in &draft.modes.0 {
        require(valid_id(&mode.id), "invalid mode ID")?;
        require(
            mode.win_rules.is_none() && matches!(mode.grid_effects, ModeGridEffects::Inherit),
            "per-mode winRules and gridEffects require Evaluator 8",
        )?;
        require(
            mode.strips.is_none() || mode.independent_weights.is_none(),
            "mixed Lines sources",
        )?;
        if let Some(strips) = &mode.strips {
            require(strips.0.len() == 5, "invalid strip")?;
        }
        if let Some(lines) = &mode.lines {
            require(
                lines.0.len() <= MAX_LINES
                    && lines.0.iter().all(|Object(line)| line.rows.0.len() == 5),
                "invalid lines",
            )?;
        }
        if let Some(awards) = &mode.awards {
            require(
                awards.0.len() <= MAX_AWARDS,
                "array exceeds resolution limit",
            )?;
        }
        require(
            modes.insert(mode.id.as_str(), mode).is_none(),
            "duplicate mode ID",
        )?;
    }
    for &id in modes.keys() {
        inheritance(id, &modes)?;
    }
    let chain = inheritance(mode_id, &modes)?;
    let symbols = &inherited(&chain, |mode| mode.symbols.as_ref())?.0;
    let source = chain
        .iter()
        .find(|mode| mode.strips.is_some() || mode.independent_weights.is_some())
        .ok_or("missing inherited math")?;
    let lines = &inherited(&chain, |mode| mode.lines.as_ref())?.0;
    let awards = &inherited(&chain, |mode| mode.awards.as_ref())?.0;
    require(
        symbols.iter().all(|id| valid_id(id))
            && lines.iter().all(|Object(line)| valid_id(&line.id)),
        "invalid math ID",
    )?;

    let mut symbols = symbols.clone();
    symbols.sort_unstable();
    let independent_weights = if let Some(weights) = &source.independent_weights {
        let mut weights = weights.0.clone();
        weights.sort_unstable();
        independent::validate(&weights, &symbols)?;
        independent::normalize(&mut weights);
        Some(weights)
    } else {
        None
    };
    let mut lines: Vec<_> = lines
        .iter()
        .map(|Object(line)| {
            let rows: [usize; 5] = [
                line.rows.0[0] as usize,
                line.rows.0[1] as usize,
                line.rows.0[2] as usize,
                line.rows.0[3] as usize,
                line.rows.0[4] as usize,
            ];
            Line {
                id: line.id.clone(),
                rows,
            }
        })
        .collect();
    lines.sort_unstable_by(|left, right| left.id.cmp(&right.id));
    let mut awards = awards
        .iter()
        .map(|Object(award)| {
            Ok(Award {
                symbol_id: award.symbol_id.clone(),
                count: award.count as usize,
                amount: exact::award(&award.amount.0, award.quantize)?,
            })
        })
        .collect::<Result<Vec<_>, &'static str>>()?;
    awards.sort_unstable_by(|left, right| {
        (&left.symbol_id, left.count).cmp(&(&right.symbol_id, right.count))
    });

    Ok(Definition {
        version: draft.version,
        id: draft.id.clone(),
        mode_id: mode_id.to_owned(),
        symbols,
        strips: source
            .strips
            .as_ref()
            .map_or_else(Default::default, |strips| {
                std::array::from_fn(|index| strips.0[index].0.clone())
            }),
        independent_weights,
        lines,
        awards,
    })
}

fn canonical_math(snapshot: &Snapshot, stream: u32) -> serde_json::Result<Vec<u8>> {
    let definition = &snapshot.definition;
    let lines: Vec<_> = definition
        .lines
        .iter()
        .map(|line| (&line.id, line.rows))
        .collect();
    let awards: Vec<_> = definition
        .awards
        .iter()
        .map(|award| (&award.symbol_id, award.count, award.amount.0.to_string()))
        .collect();
    #[derive(Serialize)]
    #[serde(untagged)]
    enum Source<'a> {
        Cyclic(&'a [Vec<String>; 5]),
        Independent {
            #[serde(rename = "independentWeights")]
            weights: &'a [(String, u32)],
        },
    }
    let source = match &definition.independent_weights {
        Some(weights) => Source::Independent { weights },
        None => Source::Cyclic(&definition.strips),
    };
    serde_json::to_vec(&(
        "emotiona-lines-math",
        snapshot.version,
        definition.version,
        snapshot.evaluator_version,
        stream,
        &definition.mode_id,
        &definition.symbols,
        source,
        lines,
        awards,
    ))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IndependentSource {
    independent_weights: Bounded<(String, u32), MAX_SYMBOLS>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum CanonicalSource {
    Cyclic([Bounded<String, MAX_STOPS>; 5]),
    Independent(Object<IndependentSource>),
}

#[derive(Deserialize)]
struct CanonicalMath(
    String,
    u32,
    u32,
    u32,
    u32,
    String,
    Bounded<String, MAX_SYMBOLS>,
    CanonicalSource,
    Bounded<(String, [usize; 5]), MAX_LINES>,
    Bounded<(String, usize, Amount), MAX_AWARDS>,
);

const RULES_MATH_TAG: &str = "emotiona-win-rules-math";
const FREE_SPINS_MATH_TAG: &str = "emotiona-free-spins-math";
const GRID_EFFECTS_MATH_TAG: &str = "emotiona-grid-effects-math";

fn bind_grid_effects(
    mut base: ResolvedSnapshot,
    mut config: grid_effects::Config,
) -> Result<ResolvedSnapshot, String> {
    let rules = base.win_rules().ok_or("Grid effects require Win Rules")?;
    config.normalize(&base.snapshot.definition, rules)?;
    let math = serde_json::from_slice::<&serde_json::value::RawValue>(&base.canonical_math)
        .map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec(&(GRID_EFFECTS_MATH_TAG, GRID_EFFECTS_VERSION, math, &config))
        .map_err(|error| error.to_string())?;
    require(
        bytes.len() <= MAX_BYTES,
        "canonical math exceeds byte limit",
    )?;
    base.math_hash = format!("{:x}", Sha256::digest(&bytes));
    base.snapshot.id.clone_from(&base.math_hash);
    base.snapshot.evaluator_version = GRID_EFFECTS_VERSION;
    base.canonical_math = bytes;
    base.grid_effects = Some(config);
    Ok(base)
}

const MAXIMUM_RETURN_MATH_TAG: &str = "emotiona-maximum-return-math";

fn bind_maximum_return(
    mut resolved: ResolvedSnapshot,
    policy: MaximumReturnPolicy,
) -> Result<ResolvedSnapshot, String> {
    let base = serde_json::from_slice::<&serde_json::value::RawValue>(&resolved.canonical_math)
        .map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec(&(MAXIMUM_RETURN_MATH_TAG, base, policy))
        .map_err(|error| error.to_string())?;
    let max_bytes = if resolved.composed.is_some() {
        MAX_BYTES_V8
    } else {
        MAX_BYTES
    };
    require(
        bytes.len() <= max_bytes,
        "canonical math exceeds byte limit",
    )?;
    resolved.math_hash = format!("{:x}", Sha256::digest(&bytes));
    resolved.snapshot.id.clone_from(&resolved.math_hash);
    resolved.canonical_math = bytes;
    resolved.maximum_return_policy = Some(policy);
    Ok(resolved)
}

fn bind_rules(base: &[u8], rules: &WinRules) -> Result<Vec<u8>, String> {
    let base = serde_json::from_slice::<&serde_json::value::RawValue>(base)
        .map_err(|error| error.to_string())?;
    serde_json::to_vec(&(RULES_MATH_TAG, rules.version(), base, rules))
        .map_err(|error| error.to_string())
}

fn bind_free_spins(
    mut base: ResolvedSnapshot,
    feature: Snapshot,
    config: free_spins::Config,
) -> Result<ResolvedSnapshot, String> {
    require(
        base.snapshot.evaluator_version == WIN_RULES_VERSION,
        "Free Spins require evaluator 4 Win Rules",
    )?;
    let multiplier = config.validate(&base.snapshot.definition, &feature.definition)?;
    base.win_rules
        .as_mut()
        .ok_or("Free Spins require Win Rules")?
        .normalize_with_multiplier(&feature.definition, multiplier)?;
    let feature_math =
        canonical_math(&feature, base.stream_version).map_err(|error| error.to_string())?;
    let raw = serde_json::value::RawValue::from_string;
    let base_math = raw(String::from_utf8(base.canonical_math).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())?;
    let feature_math = raw(String::from_utf8(feature_math).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec(&(
        FREE_SPINS_MATH_TAG,
        FREE_SPINS_VERSION,
        base_math,
        feature_math,
        &config,
    ))
    .map_err(|error| error.to_string())?;
    require(
        bytes.len() <= MAX_BYTES,
        "canonical math exceeds byte limit",
    )?;
    base.math_hash = format!("{:x}", Sha256::digest(&bytes));
    base.snapshot.id.clone_from(&base.math_hash);
    base.snapshot.evaluator_version = FREE_SPINS_VERSION;
    base.canonical_math = bytes;
    base.free_spins = Some(free_spins::Resolved {
        config,
        definition: feature.definition,
    });
    Ok(base)
}

/// Reopens canonical v1 executable math without the authoring document.
/// The definition ID is set to the math digest because authoring provenance is
/// absent from this format. Mode and event-path identities are retained.
pub fn read_canonical_lines(bytes: &[u8]) -> Result<ResolvedSnapshot, String> {
    require(
        bytes.len() <= MAX_BYTES_V8,
        "canonical math exceeds byte limit",
    )?;
    if bytes.starts_with(br#"["emotiona-composed-math","#) {
        return composed::read_canonical_composed(bytes);
    }
    if bytes.starts_with(br#"["emotiona-maximum-return-math","#) {
        let (tag, base, Object(policy)): (
            &str,
            &serde_json::value::RawValue,
            Object<MaximumReturnPolicy>,
        ) = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
        require(
            tag == MAXIMUM_RETURN_MATH_TAG
                && !base
                    .get()
                    .starts_with(r#"["emotiona-maximum-return-math","#),
            "nested maximum return policy",
        )?;
        let mut resolved =
            bind_maximum_return(read_canonical_lines(base.get().as_bytes())?, policy)?;
        require(resolved.canonical_math == bytes, "noncanonical math bytes")?;
        resolved
            .snapshot
            .definition
            .id
            .clone_from(&resolved.math_hash);
        return Ok(resolved);
    }
    require(
        bytes.len() <= MAX_BYTES,
        "canonical math exceeds byte limit",
    )?;
    if bytes.starts_with(br#"["emotiona-grid-effects-math","#) {
        let (tag, version, base, Object(config)): (
            String,
            u32,
            &serde_json::value::RawValue,
            Object<grid_effects::Config>,
        ) = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
        require(
            tag == GRID_EFFECTS_MATH_TAG
                && version == GRID_EFFECTS_VERSION
                && base.get().starts_with(r#"["emotiona-win-rules-math","#),
            "unsupported grid effects math version",
        )?;
        let base = read_canonical_lines(base.get().as_bytes())?;
        let mut resolved = bind_grid_effects(base, config)?;
        require(resolved.canonical_math == bytes, "noncanonical math bytes")?;
        resolved
            .snapshot
            .definition
            .id
            .clone_from(&resolved.math_hash);
        return Ok(resolved);
    }
    if bytes.starts_with(br#"["emotiona-free-spins-math","#) {
        let (tag, version, base, feature, Object(config)): (
            String,
            u32,
            &serde_json::value::RawValue,
            &serde_json::value::RawValue,
            Object<free_spins::Config>,
        ) = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
        require(
            tag == FREE_SPINS_MATH_TAG
                && version == FREE_SPINS_VERSION
                && base.get().starts_with(r#"["emotiona-win-rules-math","#)
                && feature.get().starts_with(r#"["emotiona-lines-math","#),
            "unsupported Free Spins math version",
        )?;
        let base = read_canonical_lines(base.get().as_bytes())?;
        let feature = read_canonical_lines(feature.get().as_bytes())?;
        let mut resolved = bind_free_spins(base, feature.snapshot, config)?;
        require(resolved.canonical_math == bytes, "noncanonical math bytes")?;
        resolved
            .snapshot
            .definition
            .id
            .clone_from(&resolved.math_hash);
        return Ok(resolved);
    }
    if bytes.starts_with(br#"["emotiona-win-rules-math","#) {
        let (tag, evaluator, base, Object(mut rules)): (
            String,
            u32,
            &serde_json::value::RawValue,
            Object<WinRules>,
        ) = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
        require(
            tag == RULES_MATH_TAG
                && evaluator == rules.version()
                && base.get().starts_with(r#"["emotiona-lines-math","#),
            "unsupported Win Rules math version",
        )?;
        let mut resolved = read_canonical_lines(base.get().as_bytes())?;
        rules.normalize(&resolved.snapshot.definition)?;
        require(
            bind_rules(&resolved.canonical_math, &rules)? == bytes,
            "noncanonical math bytes",
        )?;
        resolved.math_hash = format!("{:x}", Sha256::digest(bytes));
        resolved.snapshot.id.clone_from(&resolved.math_hash);
        resolved
            .snapshot
            .definition
            .id
            .clone_from(&resolved.math_hash);
        resolved.snapshot.evaluator_version = evaluator;
        resolved.canonical_math = bytes.to_vec();
        resolved.win_rules = Some(rules);
        return Ok(resolved);
    }
    let CanonicalMath(
        tag,
        version,
        definition_version,
        evaluator_version,
        stream_version,
        mode_id,
        symbols,
        source,
        lines,
        awards,
    ) = serde_json::from_slice(bytes).map_err(|error| error.to_string())?;
    require(
        tag == "emotiona-lines-math"
            && (version, definition_version, stream_version) == (1, 1, STREAM_VERSION),
        "unsupported canonical math version",
    )?;
    require(
        valid_id(&mode_id)
            && symbols.0.iter().all(|id| valid_id(id))
            && lines.0.iter().all(|(id, _)| valid_id(id)),
        "invalid math ID",
    )?;
    require(
        symbols.0.is_sorted()
            && lines.0.is_sorted_by_key(|(id, _)| id)
            && awards.0.is_sorted_by_key(|(id, count, _)| (id, *count)),
        "unordered canonical math",
    )?;
    let math_hash = format!("{:x}", Sha256::digest(bytes));
    let (strips, independent_weights) = match source {
        CanonicalSource::Cyclic(strips) => (strips.map(|strip| strip.0), None),
        CanonicalSource::Independent(Object(source)) => {
            let weights = source.independent_weights.0;
            independent::validate(&weights, &symbols.0)?;
            let mut normalized = weights.clone();
            independent::normalize(&mut normalized);
            require(weights == normalized, "noncanonical independent weights")?;
            (Default::default(), Some(weights))
        }
    };
    let snapshot = Snapshot {
        version,
        id: math_hash.clone(),
        evaluator_version,
        definition: Definition {
            version: definition_version,
            id: math_hash.clone(),
            mode_id,
            symbols: symbols.0,
            strips,
            independent_weights,
            lines: lines
                .0
                .into_iter()
                .map(|(id, rows)| Line { id, rows })
                .collect(),
            awards: awards
                .0
                .into_iter()
                .map(|(symbol_id, count, amount)| Award {
                    symbol_id,
                    count,
                    amount,
                })
                .collect(),
        },
    };
    snapshot.validate()?;
    require(
        canonical_math(&snapshot, stream_version).map_err(|error| error.to_string())? == bytes,
        "noncanonical math bytes",
    )?;
    Ok(ResolvedSnapshot {
        snapshot,
        stream_version,
        canonical_math: bytes.to_vec(),
        math_hash,
        presentation: None,
        target_hash: None,
        win_rules: None,
        free_spins: None,
        grid_effects: None,
        composed: None,
        maximum_return_policy: None,
    })
}

/// Resolves bounded v1 Lines authoring JSON into executable math and an immutable identity.
pub fn resolve_lines(json: &str) -> Result<ResolvedSnapshot, String> {
    require(json.len() <= MAX_BYTES_V8, "draft exceeds byte limit")?;
    let Object(draft): Object<Draft> =
        serde_json::from_str(json).map_err(|error| error.to_string())?;
    require(valid_id(&draft.id), "invalid definition ID")?;
    if let Some(Object(value)) = &draft.presentation {
        require(
            value.label.len() <= 1024 && value.layout.len() <= 1024,
            "presentation exceeds byte limit",
        )?;
    }
    if let Some(hash) = &draft.target_hash {
        require(
            hash.len() == 64
                && hash
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte)),
            "invalid target hash",
        )?;
    }
    if draft.evaluator_version == COMPOSED_VERSION {
        require(
            draft.version == 1 && draft.stream_version == STREAM_VERSION,
            "unsupported version",
        )?;
        return composed::resolve_draft_v8(draft);
    }
    require(json.len() <= MAX_BYTES, "draft exceeds byte limit")?;
    require(
        draft.dimensions.is_none()
            && draft.layout.is_none()
            && draft.features.is_none()
            && draft.wager_mode.is_none(),
        "dimensions, top-level layout, features, and wagerMode require Evaluator 8",
    )?;
    require(
        draft.version == 1
            && draft.stream_version == STREAM_VERSION
            && matches!(
                (
                    draft.evaluator_version,
                    draft.win_rules.is_some(),
                    draft.free_spins.is_some(),
                    draft.grid_effects.is_some()
                ),
                (
                    LINES_EVALUATOR_VERSION | independent::EVALUATOR_VERSION,
                    false,
                    false,
                    false
                ) | (
                    WIN_RULES_VERSION | TOPOLOGY_EVALUATOR_VERSION,
                    true,
                    false,
                    false
                ) | (FREE_SPINS_VERSION, true, true, false)
                    | (GRID_EFFECTS_VERSION, true, false, true)
            ),
        "unsupported version",
    )?;
    let mut snapshot = resolve_source(&draft, &draft.mode_id)?;
    require(
        draft.win_rules.is_some() || draft.evaluator_version == snapshot.evaluator_version,
        "unsupported version or Lines source",
    )?;
    let feature = draft
        .free_spins
        .as_ref()
        .map(|Object(config)| resolve_source(&draft, &config.mode_id))
        .transpose()?;
    let mut canonical_math =
        canonical_math(&snapshot, draft.stream_version).map_err(|error| error.to_string())?;
    let mut win_rules = draft.win_rules.map(|Object(rules)| rules);
    if let Some(rules) = &mut win_rules {
        let expected = match draft.evaluator_version {
            FREE_SPINS_VERSION => WIN_RULES_VERSION,
            GRID_EFFECTS_VERSION => rules.version(),
            version => version,
        };
        require(
            rules.version() == expected,
            "Evaluator 6 requires a layout, and evaluators 4 and 5 use the original grid",
        )?;
        rules.normalize(&snapshot.definition)?;
        canonical_math = bind_rules(&canonical_math, rules)?;
        snapshot.evaluator_version = rules.version();
    }
    let math_hash = format!("{:x}", Sha256::digest(&canonical_math));
    snapshot.id = math_hash.clone();
    let resolved = ResolvedSnapshot {
        snapshot,
        stream_version: draft.stream_version,
        canonical_math,
        math_hash,
        presentation: draft.presentation.map(|Object(value)| value),
        target_hash: draft.target_hash,
        win_rules,
        free_spins: None,
        grid_effects: None,
        composed: None,
        maximum_return_policy: None,
    };
    let resolved = match (draft.free_spins, feature, draft.grid_effects) {
        (Some(Object(config)), Some(feature), None) => bind_free_spins(resolved, feature, config)?,
        (None, None, Some(Object(config))) => bind_grid_effects(resolved, config)?,
        _ => resolved,
    };
    match draft.maximum_return_policy {
        Some(Object(policy)) => bind_maximum_return(resolved, policy),
        None => Ok(resolved),
    }
}

fn resolve_source(draft: &Draft, mode_id: &str) -> Result<Snapshot, &'static str> {
    let definition = definition(draft, mode_id)?;
    let evaluator_version = if definition.independent_weights.is_some() {
        independent::EVALUATOR_VERSION
    } else {
        LINES_EVALUATOR_VERSION
    };
    let snapshot = Snapshot {
        version: 1,
        id: draft.id.clone(),
        evaluator_version,
        definition,
    };
    snapshot.validate()?;
    Ok(snapshot)
}
