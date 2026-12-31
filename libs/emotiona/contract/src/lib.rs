use serde::{Deserialize, Serialize, Serializer};
use std::collections::HashSet;

pub mod chat;
pub mod composed;
pub mod compute;
pub mod feasibility;
pub mod free_spins;
pub mod generation;
pub mod grid_effects;
pub mod independent;
pub mod lines;
pub mod maximum_return;
pub mod optimization;
pub mod resolution;
pub mod round;
pub mod round_counter;
pub mod stream;
pub mod win_rules;

pub mod modes;

pub use feasibility::Share;

/// Exact millionths of the original total wager in the v1 wire contract.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, PartialOrd, Ord)]
#[serde(try_from = "String")]
pub struct Amount(pub u64);

impl Serialize for Amount {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(&self.0)
    }
}

impl TryFrom<String> for Amount {
    type Error = &'static str;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        require(
            !value.is_empty()
                && value.bytes().all(|byte| byte.is_ascii_digit())
                && (value.len() == 1 || !value.starts_with('0')),
            "invalid amount",
        )?;
        value.parse().map(Self).map_err(|_| "invalid amount")
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Definition {
    pub version: u32,
    pub id: String,
    pub mode_id: String,
    pub symbols: Vec<String>,
    #[serde(default)]
    pub strips: [Vec<String>; 5],
    pub independent_weights: Option<Vec<(String, u32)>>,
    pub lines: Vec<Line>,
    pub awards: Vec<Award>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Line {
    pub id: String,
    pub rows: [usize; 5],
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Award {
    pub symbol_id: String,
    pub count: usize,
    pub amount: Amount,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Snapshot {
    pub version: u32,
    pub id: String,
    pub evaluator_version: u32,
    pub definition: Definition,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Round {
    pub version: u32,
    pub id: String,
    pub snapshot_id: String,
    pub wager: Amount,
    pub events: Vec<Event>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    pub id: String,
    pub sequence: usize,
    pub mode_path: Vec<String>,
    pub delta: Amount,
    pub running_total: Amount,
    pub payload: Payload,
}

#[derive(Debug, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Payload {
    RoundStarted {},
    GridRevealed {
        stops: [usize; 5],
        columns: Box<[[String; 3]; 5]>,
    },
    WinsEvaluated {
        wins: Vec<Win>,
    },
    AwardApplied {
        line_id: String,
    },
    RoundCompleted {},
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Win {
    pub line_id: String,
    pub symbol_id: String,
    pub positions: Vec<[usize; 2]>,
    pub amount: Amount,
}

impl Snapshot {
    pub fn validate(&self) -> Result<(), &'static str> {
        let definition = &self.definition;
        require(
            self.version == 1 && definition.version == 1,
            "unsupported version",
        )?;
        require(
            [&self.id, &definition.id, &definition.mode_id]
                .iter()
                .all(|id| !id.is_empty()),
            "empty ID",
        )?;
        require(
            unique_ids(definition.symbols.iter().map(String::as_str)),
            "invalid symbol IDs",
        )?;
        match (&definition.independent_weights, self.evaluator_version) {
            (None, lines::LINES_EVALUATOR_VERSION) => require(
                definition.strips.iter().all(|strip| {
                    !strip.is_empty()
                        && strip
                            .iter()
                            .all(|symbol| definition.symbols.contains(symbol))
                }),
                "invalid strip",
            )?,
            (Some(weights), independent::EVALUATOR_VERSION) => {
                require(
                    definition.strips.iter().all(Vec::is_empty),
                    "mixed Lines sources",
                )?;
                independent::validate(weights, &definition.symbols)?;
            }
            _ => return Err("unsupported version or Lines source"),
        }
        let mut geometries = HashSet::new();
        require(
            unique_ids(definition.lines.iter().map(|line| line.id.as_str()))
                && definition.lines.iter().all(|line| {
                    geometries.insert(line.rows) && line.rows.iter().all(|&row| row < 3)
                }),
            "invalid lines",
        )?;
        let mut award_keys = HashSet::new();
        require(
            definition.awards.iter().all(|award| {
                definition.symbols.contains(&award.symbol_id)
                    && (1..=5).contains(&award.count)
                    && award.amount.0 > 0
                    && award_keys.insert((&award.symbol_id, award.count))
            }),
            "invalid awards",
        )
    }
}

impl Round {
    pub fn validate(&self, snapshot: &Snapshot) -> Result<(), &'static str> {
        snapshot.validate()?;
        require(
            snapshot.evaluator_version == 1,
            "unsupported legacy evaluator",
        )?;
        require(self.version == 1, "unsupported version")?;
        require(
            !self.id.is_empty() && self.snapshot_id == snapshot.id,
            "invalid round ID or snapshot reference",
        )?;
        require(self.wager == Amount(1_000_000), "invalid total wager")?;
        let definition = &snapshot.definition;
        let [
            Event {
                payload: Payload::RoundStarted {},
                ..
            },
            Event {
                payload: Payload::GridRevealed { stops, columns },
                ..
            },
            Event {
                payload: Payload::WinsEvaluated { wins },
                ..
            },
            credits @ ..,
            Event {
                payload: Payload::RoundCompleted {},
                ..
            },
        ] = self.events.as_slice()
        else {
            return Err("invalid event order");
        };

        require(
            stops
                .iter()
                .zip(columns.iter())
                .zip(&definition.strips)
                .all(|((&stop, column), strip)| {
                    stop < strip.len()
                        && column
                            .iter()
                            .zip(strip.iter().cycle().skip(stop))
                            .all(|(shown, expected)| shown == expected)
                }),
            "grid disagrees with cyclic stops",
        )?;
        require(
            unique_ids(wins.iter().map(|win| win.line_id.as_str()))
                && wins
                    .iter()
                    .all(|win| definition.lines.iter().any(|line| line.id == win.line_id))
                && wins.len() == credits.len(),
            "invalid win credits",
        )?;
        for line in &definition.lines {
            validate_line(
                definition,
                columns,
                line,
                wins.iter().find(|win| win.line_id == line.id),
            )?;
        }
        for (win, credit) in wins.iter().zip(credits) {
            require(
                matches!(&credit.payload, Payload::AwardApplied { line_id } if line_id == &win.line_id)
                    && credit.delta == win.amount,
                "invalid award credit",
            )?;
        }

        require(
            unique_ids(self.events.iter().map(|event| event.id.as_str())),
            "invalid event IDs",
        )?;
        let mut total = 0_u64;
        for (sequence, event) in self.events.iter().enumerate() {
            total = total
                .checked_add(event.delta.0)
                .ok_or("award total overflow")?;
            require(
                event.sequence == sequence
                    && event.mode_path == [definition.mode_id.as_str()]
                    && event.running_total == Amount(total)
                    && (event.delta.0 == 0
                        || matches!(event.payload, Payload::AwardApplied { .. })),
                "invalid event ledger",
            )?;
        }
        Ok(())
    }
}

fn validate_line(
    definition: &Definition,
    columns: &[[String; 3]; 5],
    line: &Line,
    win: Option<&Win>,
) -> Result<(), &'static str> {
    let symbol = &columns[0][line.rows[0]];
    let prefix = columns
        .iter()
        .zip(line.rows)
        .take_while(|(column, row)| &column[*row] == symbol)
        .count();
    let award = definition
        .awards
        .iter()
        .filter(|award| &award.symbol_id == symbol && award.count <= prefix)
        .max_by_key(|award| (award.amount, award.count));
    let (Some(win), Some(award)) = (win, award) else {
        return require(
            win.is_none() && award.is_none(),
            "missing or unexpected line win",
        );
    };
    require(
        &win.symbol_id == symbol
            && win.amount == award.amount
            && win.positions.len() == award.count
            && win
                .positions
                .iter()
                .enumerate()
                .all(|(reel, position)| *position == [reel, line.rows[reel]]),
        "invalid winning positions or award",
    )
}

fn unique_ids<'a>(mut ids: impl Iterator<Item = &'a str>) -> bool {
    let mut seen = HashSet::new();
    ids.all(|id| !id.is_empty() && seen.insert(id))
}

fn require(condition: bool, message: &'static str) -> Result<(), &'static str> {
    condition.then_some(()).ok_or(message)
}
