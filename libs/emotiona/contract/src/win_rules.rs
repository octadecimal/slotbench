pub(crate) mod fast;
pub mod topology;

pub use topology::{Adjacency, EVALUATOR_VERSION as TOPOLOGY_EVALUATOR_VERSION, Layout};
use topology::{directions, present, read_layout, reels_for};

use crate::{
    Amount, Award, Definition,
    composed::{ComposedLine, DEFAULT_DIMENSIONS, GridDimensions},
    independent::CellDraws,
    lines::{reveal_sequence, reveal_step},
    require,
    resolution::{Object, valid_id},
};
use serde::{Deserialize, Deserializer, Serialize};
use std::{
    cmp::Reverse,
    collections::{BTreeMap, BTreeSet},
};

pub const EVALUATOR_VERSION: u32 = 4;
const MAX_CANDIDATES: usize = 4_000;
type Grid<'a> = [[&'a str; 3]; 5];
type Position = [usize; 2];

#[derive(Clone, Copy)]
struct LineRef<'a> {
    id: &'a str,
    rows: &'a [usize],
}

macro_rules! choices {
    ($name:ident { $($variant:ident),+ $(,)? }) => {
        #[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
        #[serde(rename_all = "kebab-case")]
        pub enum $name { $($variant),+ }
    };
}

choices!(Between {
    Sum,
    Highest,
    Priority
});
choices!(Stack {
    Highest,
    AdditiveBonus,
    Product
});
choices!(Kind {
    Line,
    Scatter,
    Count,
    Ways,
    Pattern,
    Cluster
});
choices!(Direction {
    LeftToRight,
    RightToLeft,
    Both
});
choices!(Within {
    HighestPerPath,
    Highest,
    Sum
});
choices!(Scope {
    Match,
    Substitution,
    Grid
});

fn objects<'de, D: Deserializer<'de>, T: Deserialize<'de>>(input: D) -> Result<Vec<T>, D::Error> {
    Vec::<Object<T>>::deserialize(input)
        .map(|items| items.into_iter().map(|Object(item)| item).collect())
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WinRules {
    between: Between,
    stack: Stack,
    #[serde(deserialize_with = "objects")]
    wilds: Vec<Wild>,
    #[serde(deserialize_with = "objects")]
    multipliers: Vec<Multiplier>,
    #[serde(deserialize_with = "objects")]
    rules: Vec<Rule>,
    #[serde(
        default,
        deserialize_with = "read_layout",
        skip_serializing_if = "Option::is_none"
    )]
    layout: Option<Layout>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Wild {
    pub symbol_id: String,
    pub excludes: Vec<String>,
    pub own_pay: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Multiplier {
    pub symbol_id: String,
    pub factor: u32,
    pub scope: Scope,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Rule {
    pub id: String,
    pub kind: Kind,
    pub direction: Direction,
    pub minimum: usize,
    pub priority: u16,
    pub exclusive: bool,
    pub overlap: bool,
    pub within: Within,
    pub symbols: Vec<String>,
    #[serde(deserialize_with = "objects")]
    pub awards: Vec<GridAward>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub adjacency: Option<Adjacency>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub patterns: Option<Vec<Vec<Position>>>,
    #[serde(
        default,
        rename = "payOnce",
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub pay_once: Option<bool>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct GridAward {
    pub count: usize,
    pub amount: Amount,
}

impl WinRules {
    pub fn between(&self) -> Between {
        self.between
    }

    pub fn stack(&self) -> Stack {
        self.stack
    }

    pub fn wilds(&self) -> &[Wild] {
        &self.wilds
    }

    pub fn multipliers(&self) -> &[Multiplier] {
        &self.multipliers
    }

    pub fn rules(&self) -> &[Rule] {
        &self.rules
    }

    pub fn layout(&self) -> Option<&Layout> {
        self.layout.as_ref()
    }

    pub(crate) fn has_topology_rules(&self) -> bool {
        self.rules.iter().any(Rule::is_topology)
    }

    pub fn has_pay_once(&self) -> bool {
        self.rules.iter().any(Rule::is_pay_once)
    }

    pub fn is_pay_once(&self) -> bool {
        !self.rules.is_empty() && self.rules.iter().all(Rule::is_pay_once)
    }

    pub(crate) fn has_line_rule(&self) -> bool {
        self.rules.iter().any(|rule| rule.kind == Kind::Line)
    }

    pub(crate) fn has_non_line_awards(&self) -> bool {
        self.rules
            .iter()
            .any(|rule| rule.kind != Kind::Line && !rule.awards.is_empty())
    }

    /// Returns all non-line rule awards sorted by `(rule_id, count)`.
    pub(crate) fn non_line_awards(&self) -> Vec<(String, usize, Amount)> {
        let mut out = Vec::new();
        for rule in &self.rules {
            if rule.kind != Kind::Line {
                for award in &rule.awards {
                    out.push((rule.id.clone(), award.count, award.amount));
                }
            }
        }
        out.sort_unstable_by(|a, b| (a.0.as_str(), a.1).cmp(&(b.0.as_str(), b.1)));
        out
    }

    /// Clones these rules, updates matching non-line `rule.awards`, and re-normalizes.
    pub(crate) fn with_patched_awards(
        &self,
        definition: &Definition,
        updates: &BTreeMap<(String, usize), Amount>,
    ) -> Result<Self, &'static str> {
        let mut next = self.clone();
        for rule in &mut next.rules {
            if rule.kind != Kind::Line {
                for award in &mut rule.awards {
                    if let Some(&amount) = updates.get(&(rule.id.clone(), award.count)) {
                        award.amount = amount;
                    }
                }
            }
        }
        next.normalize(definition)?;
        Ok(next)
    }

    /// Clones these rules, updates matching non-line `rule.awards`, and re-normalizes for `v8`.
    pub(crate) fn with_patched_awards_v8(
        &self,
        symbols: &[String],
        lines: &[ComposedLine],
        awards: &[Award],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        updates: &BTreeMap<(String, usize), Amount>,
    ) -> Result<Self, &'static str> {
        let mut next = self.clone();
        for rule in &mut next.rules {
            if rule.kind != Kind::Line {
                for award in &mut rule.awards {
                    if let Some(&amount) = updates.get(&(rule.id.clone(), award.count)) {
                        award.amount = amount;
                    }
                }
            }
        }
        next.normalize_for_v8(symbols, lines, awards, dimensions, layout, 1)?;
        Ok(next)
    }

    pub(crate) fn version(&self) -> u32 {
        if self.layout.is_some() {
            TOPOLOGY_EVALUATOR_VERSION
        } else {
            EVALUATOR_VERSION
        }
    }

    pub(crate) fn active_cells(&self) -> [bool; 15] {
        std::array::from_fn(|cell| {
            self.layout()
                .is_none_or(|layout| layout.is_active([cell / 3, cell % 3]))
        })
    }

    fn positions_for<'a>(
        &'a self,
        dimensions: GridDimensions,
        layout: Option<&'a Layout>,
    ) -> impl Iterator<Item = Position> + 'a {
        dimensions
            .positions()
            .filter(move |&position| layout.is_none_or(|layout| layout.is_active(position)))
    }

    pub(crate) fn normalize(&mut self, definition: &Definition) -> Result<(), &'static str> {
        self.normalize_with_multiplier(definition, 1)
    }

    pub(crate) fn normalize_with_multiplier(
        &mut self,
        definition: &Definition,
        multiplier: u32,
    ) -> Result<(), &'static str> {
        if let Some(layout) = &mut self.layout {
            layout.normalize()?;
        }
        let layout = self.layout.clone();
        let lines: Vec<ComposedLine> = definition
            .lines
            .iter()
            .map(|line| ComposedLine {
                id: line.id.clone(),
                rows: line.rows.to_vec(),
            })
            .collect();
        self.normalize_inner(
            &definition.symbols,
            &lines,
            &definition.awards,
            DEFAULT_DIMENSIONS,
            layout.as_ref(),
            multiplier,
            false,
        )
    }

    pub(crate) fn normalize_for_v8(
        &mut self,
        symbols: &[String],
        lines: &[ComposedLine],
        awards: &[Award],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        multiplier: u32,
    ) -> Result<(), &'static str> {
        require(
            self.layout.is_none(),
            "Layout belongs at top level in v8 composed math",
        )?;
        self.normalize_inner(symbols, lines, awards, dimensions, layout, multiplier, true)
    }

    fn can_collapse_ways(&self, rule: &Rule) -> bool {
        if rule.kind != Kind::Ways || rule.is_pay_once() || !self.rules.iter().all(|r| r.overlap) {
            return false;
        }
        match rule.within {
            Within::Sum | Within::Highest => true,
            Within::HighestPerPath => self.highest_per_path_ways_collapsible(rule),
        }
    }

    /// True when `Within::HighestPerPath` Ways collapse is mathematically exact:
    /// either <=1 qualifying symbol / no wilds match multiple symbols, OR all
    /// wilds matching >=2 qualifying symbols have identical exclusions over the
    /// rule's symbols and no wild in `rule.symbols` has `own_pay: true` with a
    /// `Scope::Substitution` multiplier.
    fn highest_per_path_ways_collapsible(&self, rule: &Rule) -> bool {
        let qualifying: Vec<&String> = rule
            .symbols
            .iter()
            .filter(|symbol| self.own_pay(symbol))
            .collect();
        if qualifying.len() <= 1 || self.wilds.is_empty() {
            return true;
        }
        let mut shared_mask: Option<Vec<bool>> = None;
        for wild in &self.wilds {
            let matches_vec: Vec<bool> = qualifying
                .iter()
                .map(|sym| !wild.excludes.iter().any(|ex| ex == *sym))
                .collect();
            let count = matches_vec.iter().filter(|&&m| m).count();
            if count <= 1 {
                continue;
            }
            if wild.own_pay
                && qualifying.contains(&&wild.symbol_id)
                && self
                    .multipliers
                    .iter()
                    .any(|m| m.symbol_id == wild.symbol_id && m.scope == Scope::Substitution)
            {
                return false;
            }
            match &shared_mask {
                None => shared_mask = Some(matches_vec),
                Some(existing) if existing != &matches_vec => return false,
                Some(_) => {}
            }
        }
        true
    }

    #[allow(clippy::too_many_arguments)]
    fn normalize_inner(
        &mut self,
        symbols: &[String],
        lines: &[ComposedLine],
        awards: &[Award],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        multiplier: u32,
        v8: bool,
    ) -> Result<(), &'static str> {
        let cell_count = match layout {
            Some(layout) => layout.positions_for(dimensions).count(),
            None => dimensions.cells(),
        };
        let enabled = |id: &String| symbols.contains(id);
        let references = |ids: &mut Vec<String>| {
            ids.sort_unstable();
            require(
                ids.windows(2).all(|pair| pair[0] != pair[1]) && ids.iter().all(enabled),
                "Win Rules need unique enabled symbols",
            )
        };
        self.wilds
            .sort_unstable_by(|a, b| a.symbol_id.cmp(&b.symbol_id));
        self.multipliers
            .sort_unstable_by(|a, b| a.symbol_id.cmp(&b.symbol_id));
        require(
            self.wilds
                .windows(2)
                .all(|pair| pair[0].symbol_id != pair[1].symbol_id)
                && self
                    .multipliers
                    .windows(2)
                    .all(|pair| pair[0].symbol_id != pair[1].symbol_id),
            "Duplicate wild or multiplier symbol",
        )?;
        for wild in &mut self.wilds {
            require(enabled(&wild.symbol_id), "Unknown wild symbol")?;
            references(&mut wild.excludes)?;
        }
        for bonus in &self.multipliers {
            require(
                enabled(&bonus.symbol_id) && (2..=16).contains(&bonus.factor),
                "Invalid multiplier symbol or factor (2–16)",
            )?;
        }
        require(
            (1..=8).contains(&self.rules.len()),
            "Configure one to eight win rules",
        )?;
        self.rules.sort_unstable_by(|a, b| {
            (Reverse(a.priority), &a.id).cmp(&(Reverse(b.priority), &b.id))
        });
        let mut ids = BTreeSet::new();
        for rule in &mut self.rules {
            require(
                valid_id(&rule.id) && ids.insert(rule.id.clone()),
                "Invalid or duplicate rule ID",
            )?;
            if !v8 {
                require(
                    rule.pay_once.is_none(),
                    "Pay once per symbol is supported only in v8 composed math",
                )?;
            }
            if rule.pay_once.is_some() {
                require(
                    rule.kind == Kind::Ways,
                    "Pay once per symbol is supported only for Ways rules",
                )?;
            }
            if rule.pay_once == Some(false) {
                rule.pay_once = None;
            }
            references(&mut rule.symbols)?;
            let limit = if matches!(rule.kind, Kind::Line | Kind::Ways) {
                dimensions.reels
            } else {
                cell_count
            };
            require(
                (1..=limit).contains(&rule.minimum),
                "Invalid minimum match count",
            )?;
            if rule.kind == Kind::Line {
                require(rule.awards.is_empty(), "Line rules use the paytable")?;
                require(
                    layout.is_none_or(|layout| {
                        lines.iter().all(|line| {
                            line.rows
                                .iter()
                                .enumerate()
                                .all(|(reel, &row)| layout.is_active([reel, row]))
                        })
                    }),
                    "Enabled paylines must use active cells",
                )?;
            } else {
                require(
                    !rule.symbols.is_empty()
                        && (rule.kind == Kind::Ways || rule.direction == Direction::LeftToRight)
                        && !rule.awards.is_empty(),
                    "Grid rules need qualifying symbols and awards",
                )?;
                rule.awards.sort_unstable_by_key(|award| award.count);
                require(
                    rule.awards
                        .windows(2)
                        .all(|pair| pair[0].count != pair[1].count)
                        && rule.awards.iter().all(|award| {
                            (rule.minimum..=limit).contains(&award.count) && award.amount.0 > 0
                        }),
                    "Grid awards need unique qualifying counts and positive amounts",
                )?;
            }
            rule.normalize_topology(layout, dimensions, v8)?;
        }
        if self.has_pay_once() {
            require(
                self.wilds.is_empty(),
                "Pay once per symbol cannot be combined with wilds",
            )?;
            require(
                self.multipliers.is_empty(),
                "Pay once per symbol cannot be combined with symbol multipliers",
            )?;
            require(
                self.between == Between::Sum,
                "Pay once per symbol requires summing across rules",
            )?;
            require(
                self.is_pay_once(),
                "Pay once per symbol cannot be combined with other win rules",
            )?;
            require(
                dimensions.reels >= 3,
                "Pay once per symbol requires at least 3 reels",
            )?;
            let mut seen_symbols = BTreeSet::new();
            for rule in &self.rules {
                require(
                    rule.kind == Kind::Ways && rule.direction == Direction::LeftToRight,
                    "Pay once per symbol requires left-to-right Ways",
                )?;
                require(
                    rule.minimum == 3,
                    "Pay once per symbol requires minimum 3 consecutive reels",
                )?;
                require(
                    rule.within == Within::Sum,
                    "Pay once per symbol requires summing within the rule",
                )?;
                require(
                    rule.overlap && !rule.exclusive,
                    "Pay once per symbol requires overlap allowed and no exclusivity",
                )?;
                require(
                    rule.awards.len() == dimensions.reels - 2
                        && rule
                            .awards
                            .iter()
                            .enumerate()
                            .all(|(i, award)| award.count == i + 3 && award.amount.0 > 0),
                    "Pay once per symbol requires one positive award for every span from 3 through reel count",
                )?;
                for symbol in &rule.symbols {
                    require(
                        seen_symbols.insert(symbol.as_str()),
                        "Pay once per symbol requires disjoint symbol groups across rules",
                    )?;
                }
            }
        }
        require(
            self.work_for(lines.len(), awards, dimensions, layout, v8) <= MAX_CANDIDATES,
            "Win Rules exceed the 4000 candidate limit",
        )?;
        let factor = |grid: bool| {
            self.multipliers
                .iter()
                .filter(|bonus| !grid || bonus.scope == Scope::Grid)
                .map(|bonus| u128::from(bonus.factor))
                .max()
                .unwrap_or(1)
        };
        let grid_factor = factor(true);
        let match_factor = factor(false);
        let scale = |count: u32| -> Option<u128> {
            match self.stack {
                Stack::Highest => Some(match_factor),
                Stack::AdditiveBonus => {
                    let match_part = u128::from(count).checked_mul(match_factor - 1)?;
                    let grid_part =
                        u128::from(cell_count as u32 - count).checked_mul(grid_factor - 1)?;
                    1_u128.checked_add(match_part)?.checked_add(grid_part)
                }
                Stack::Product => match_factor
                    .checked_pow(count)?
                    .checked_mul(grid_factor.checked_pow(cell_count as u32 - count)?),
            }
        };
        let max_budget = u128::from(u64::MAX / u64::from(multiplier));
        for rule in &self.rules {
            let max_ways_for_count = |count: usize| -> Option<u128> {
                if !v8 || rule.kind != Kind::Ways || rule.is_pay_once() {
                    return Some(1);
                }
                let mut best = 1_u128;
                for dir in directions(rule.direction) {
                    let counts = match layout {
                        Some(layout) => layout.directional_counts(dimensions, dir),
                        None => vec![dimensions.rows; dimensions.reels],
                    };
                    let mut prod = 1_u128;
                    for &c in &counts[..count] {
                        prod = prod.checked_mul(c as u128)?;
                    }
                    if prod > best {
                        best = prod;
                    }
                }
                Some(best)
            };
            for (count, amount) in self.amounts_for(rule, awards) {
                let s = scale(count as u32)
                    .ok_or("A multiplied award can exceed the exact payout limit")?;
                let w = max_ways_for_count(count)
                    .ok_or("A multiplied award can exceed the exact payout limit")?;
                let total = u128::from(amount.0)
                    .checked_mul(s)
                    .and_then(|v| v.checked_mul(w))
                    .ok_or("A multiplied award can exceed the exact payout limit")?;
                require(
                    total <= max_budget,
                    "A multiplied award can exceed the exact payout limit",
                )?;
            }
        }
        Ok(())
    }

    fn amounts_for<'a>(
        &'a self,
        rule: &'a Rule,
        awards: &'a [Award],
    ) -> impl Iterator<Item = (usize, Amount)> + 'a {
        awards
            .iter()
            .filter(|award| {
                rule.kind == Kind::Line && line_qualifies(rule, &award.symbol_id, award.count)
            })
            .map(|award| (award.count, award.amount))
            .chain(rule.awards.iter().map(|award| (award.count, award.amount)))
    }

    pub(crate) fn work(&self, definition: &Definition) -> usize {
        self.work_for(
            definition.lines.len(),
            &definition.awards,
            DEFAULT_DIMENSIONS,
            self.layout(),
            false,
        )
    }

    pub(crate) fn work_for(
        &self,
        line_count: usize,
        awards: &[Award],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        v8: bool,
    ) -> usize {
        self.rules
            .iter()
            .map(|rule| {
                if rule.kind == Kind::Line {
                    self.amounts_for(rule, awards)
                        .count()
                        .saturating_mul(line_count)
                        .saturating_mul(if rule.direction == Direction::Both {
                            2
                        } else {
                            1
                        })
                } else if rule.is_topology() {
                    let collapsed = v8 && self.can_collapse_ways(rule);
                    rule.topology_work(layout, dimensions, collapsed)
                } else {
                    rule.awards.len().saturating_mul(rule.symbols.len())
                }
            })
            .fold(0_usize, usize::saturating_add)
            .max(1)
    }

    #[allow(clippy::too_many_arguments)]
    fn candidates_for<'a>(
        &'a self,
        lines: &[LineRef<'_>],
        awards: &'a [Award],
        dimensions: GridDimensions,
        layout: Option<&'a Layout>,
        grid: &[Vec<Option<&str>>],
        rule: &'a Rule,
        v8: bool,
        all_rules_overlap: bool,
    ) -> Vec<Candidate> {
        if rule.is_topology() {
            let collapse_ways = v8 && self.can_collapse_ways(rule);
            return self.topology_candidates_for(
                dimensions,
                layout,
                grid,
                rule,
                collapse_ways,
                all_rules_overlap,
            );
        }
        let mut candidates = Vec::new();
        if rule.kind == Kind::Line {
            let mut sorted_lines: Vec<LineRef<'_>> = lines.to_vec();
            sorted_lines.sort_unstable_by_key(|line| line.id);
            for line in sorted_lines {
                for direction in [Direction::LeftToRight, Direction::RightToLeft] {
                    if rule.direction != Direction::Both && rule.direction != direction {
                        continue;
                    }
                    for award in awards {
                        let symbol = &award.symbol_id;
                        if !line_qualifies(rule, symbol, award.count) || !self.own_pay(symbol) {
                            continue;
                        }
                        let positions: Vec<_> = (0..award.count)
                            .map(|offset| {
                                let reel = if direction == Direction::LeftToRight {
                                    offset
                                } else {
                                    dimensions.reels - 1 - offset
                                };
                                [reel, line.rows[reel]]
                            })
                            .collect();
                        if positions.iter().all(|&[reel, row]| {
                            grid.get(reel)
                                .and_then(|col| col.get(row))
                                .and_then(|cell| *cell)
                                .is_some_and(|actual| self.matches(actual, symbol))
                        }) {
                            candidates.push(self.candidate_for(
                                dimensions,
                                layout,
                                rule,
                                grid,
                                Some(line.id),
                                symbol,
                                positions,
                                award.amount,
                            ));
                        }
                    }
                }
            }
        } else {
            for symbol in &rule.symbols {
                if !self.own_pay(symbol) {
                    continue;
                }
                let positions: Vec<_> = self
                    .positions_for(dimensions, layout)
                    .filter(|&[reel, row]| {
                        grid.get(reel)
                            .and_then(|col| col.get(row))
                            .and_then(|cell| *cell)
                            == Some(symbol.as_str())
                    })
                    .collect();
                for award in &rule.awards {
                    if positions.len() == award.count
                        || (rule.kind == Kind::Scatter && positions.len() > award.count)
                    {
                        candidates.push(self.candidate_for(
                            dimensions,
                            layout,
                            rule,
                            grid,
                            None,
                            symbol,
                            positions[..award.count].to_vec(),
                            award.amount,
                        ));
                    }
                }
            }
        }
        candidates
    }

    fn cell_match_factor(&self, actual: &str, symbol: &str) -> u64 {
        self.multipliers
            .iter()
            .find(|bonus| bonus.symbol_id == actual)
            .map_or(1, |bonus| match bonus.scope {
                Scope::Grid => 1,
                Scope::Match => u64::from(bonus.factor),
                Scope::Substitution => {
                    if actual != symbol {
                        u64::from(bonus.factor)
                    } else {
                        1
                    }
                }
            })
    }

    fn grid_scope_bonuses(
        &self,
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        grid: &[Vec<Option<&str>>],
    ) -> (Vec<Bonus>, u128, u128, u64) {
        let mut bonuses = Vec::new();
        let mut grid_prod = 1_u128;
        let mut grid_bonus_sum = 0_u128;
        let mut max_grid_factor = 1_u64;
        for position @ [reel, row] in self.positions_for(dimensions, layout) {
            if let Some(actual) = grid
                .get(reel)
                .and_then(|col| col.get(row))
                .and_then(|cell| *cell)
                && let Some(bonus) = self
                    .multipliers
                    .iter()
                    .find(|b| b.symbol_id == actual && b.scope == Scope::Grid)
            {
                let f = u64::from(bonus.factor);
                bonuses.push(Bonus {
                    position,
                    factor: bonus.factor,
                });
                grid_prod *= u128::from(f);
                grid_bonus_sum += u128::from(f - 1);
                max_grid_factor = max_grid_factor.max(f);
            }
        }
        (bonuses, grid_prod, grid_bonus_sum, max_grid_factor)
    }

    fn ways_dp(
        &self,
        active_cols: &[Vec<Position>],
        grid: &[Vec<Option<&str>>],
        symbol: &str,
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
    ) -> (u64, u128) {
        if active_cols.is_empty() || active_cols.iter().any(Vec::is_empty) {
            return (0, 0);
        }
        let ways_count: u64 = active_cols.iter().map(|col| col.len() as u64).product();
        let factor = |[reel, row]: Position| -> u64 {
            let actual = grid[reel][row].expect("matched cell is Some");
            self.cell_match_factor(actual, symbol)
        };
        let mult_sum = match self.stack {
            Stack::Product => {
                let mut prod = grid_prod;
                for col in active_cols {
                    let sum: u128 = col.iter().map(|&pos| u128::from(factor(pos))).sum();
                    prod *= sum;
                }
                prod
            }
            Stack::AdditiveBonus => {
                let mut total = u128::from(ways_count) * (1 + grid_bonus_sum);
                for col in active_cols {
                    let other_ways = ways_count / (col.len() as u64);
                    let bonus_sum: u128 = col.iter().map(|&pos| u128::from(factor(pos) - 1)).sum();
                    total += u128::from(other_ways) * bonus_sum;
                }
                total
            }
            Stack::Highest => {
                let mut dp = [0_u64; 17];
                dp[1] = 1;
                for col in active_cols {
                    let mut next = [0_u64; 17];
                    for &pos in col {
                        let f = factor(pos) as usize;
                        for (m, &cnt) in dp.iter().enumerate().skip(1) {
                            if cnt > 0 {
                                next[m.max(f)] += cnt;
                            }
                        }
                    }
                    dp = next;
                }
                dp.iter()
                    .enumerate()
                    .skip(1)
                    .map(|(m, &cnt)| u128::from(cnt) * u128::from((m as u64).max(max_grid_factor)))
                    .sum()
            }
        };
        (ways_count, mult_sum)
    }

    fn best_single_way(
        &self,
        active_cols: &[Vec<Position>],
        grid: &[Vec<Option<&str>>],
        symbol: &str,
        max_grid_factor: u64,
    ) -> Vec<Position> {
        // Keep active_cols in traversal order (L->R or R->L) so tie-breaks pick the
        // lexicographically first positions vector in the exact same order as v6.
        let factor = |[reel, row]: Position| -> u64 {
            let actual = grid[reel][row].expect("matched cell is Some");
            self.cell_match_factor(actual, symbol)
        };
        match self.stack {
            Stack::Product | Stack::AdditiveBonus => active_cols
                .iter()
                .map(|col| {
                    let mut best_pos = col[0];
                    let mut best_f = factor(best_pos);
                    for &pos in &col[1..] {
                        let f = factor(pos);
                        if f > best_f {
                            best_f = f;
                            best_pos = pos;
                        }
                    }
                    best_pos
                })
                .collect(),
            Stack::Highest => {
                let reel_max: Vec<u64> = active_cols
                    .iter()
                    .map(|col| col.iter().map(|&p| factor(p)).max().unwrap_or(1))
                    .collect();
                let global_max = reel_max.iter().copied().fold(max_grid_factor, u64::max);
                let mut suffix_max = vec![0_u64; active_cols.len()];
                for i in (0..active_cols.len().saturating_sub(1)).rev() {
                    suffix_max[i] = suffix_max[i + 1].max(reel_max[i + 1]);
                }
                let mut achieved = max_grid_factor >= global_max;
                let mut chosen = Vec::with_capacity(active_cols.len());
                for (i, col) in active_cols.iter().enumerate() {
                    let pick = if achieved || suffix_max[i] >= global_max {
                        col[0]
                    } else {
                        *col.iter()
                            .find(|&&pos| factor(pos) >= global_max)
                            .expect("reel has achieving cell")
                    };
                    if factor(pick) >= global_max {
                        achieved = true;
                    }
                    chosen.push(pick);
                }
                chosen
            }
        }
    }

    fn ways_candidates_collapsed(
        &self,
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        grid: &[Vec<Option<&str>>],
        rule: &Rule,
    ) -> Vec<Candidate> {
        let active_positions: Vec<Position> = self.positions_for(dimensions, layout).collect();
        let (grid_bonuses, grid_prod, grid_bonus_sum, max_grid_factor) =
            self.grid_scope_bonuses(dimensions, layout, grid);

        // Determine shared wild symbols for HighestPerPath pure-wild deduplication.
        let qualifying: Vec<&String> = rule
            .symbols
            .iter()
            .filter(|symbol| self.own_pay(symbol))
            .collect();
        let shared_wild_ids: BTreeSet<&str> = if rule.within == Within::HighestPerPath {
            self.wilds
                .iter()
                .filter(|wild| {
                    qualifying
                        .iter()
                        .filter(|sym| !wild.excludes.iter().any(|ex| ex == **sym))
                        .count()
                        >= 2
                })
                .map(|wild| wild.symbol_id.as_str())
                .collect()
        } else {
            BTreeSet::new()
        };

        let mut candidates = Vec::new();
        for direction in directions(rule.direction) {
            let reel_order = reels_for(dimensions.reels, direction);

            struct SymbolWays<'a> {
                symbol: &'a str,
                award: Amount,
                span: usize,
                cols: Vec<Vec<Position>>,
                uses_shared_wild: bool,
            }

            let mut entries = Vec::new();
            for &symbol in &qualifying {
                let columns: Vec<Vec<Position>> = reel_order
                    .iter()
                    .map(|&reel| {
                        active_positions
                            .iter()
                            .copied()
                            .filter(|&[col, row]| {
                                col == reel
                                    && grid[col][row]
                                        .is_some_and(|actual| self.matches(actual, symbol))
                            })
                            .collect()
                    })
                    .collect();
                let span = columns.iter().take_while(|col| !col.is_empty()).count();
                if let Some(award) = rule.awards.iter().rev().find(|award| award.count <= span) {
                    let cols = columns[..award.count].to_vec();
                    let uses_shared_wild = !shared_wild_ids.is_empty()
                        && shared_wild_ids.iter().any(|&w| self.matches(w, symbol));
                    entries.push(SymbolWays {
                        symbol: symbol.as_str(),
                        award: award.amount,
                        span: award.count,
                        cols,
                        uses_shared_wild,
                    });
                }
            }

            if rule.within == Within::Highest {
                for entry in entries {
                    let chosen =
                        self.best_single_way(&entry.cols, grid, entry.symbol, max_grid_factor);
                    let mut cand = self.candidate_for(
                        dimensions,
                        layout,
                        rule,
                        grid,
                        None,
                        entry.symbol,
                        chosen,
                        entry.award,
                    );
                    cand.ways = Some(1);
                    candidates.push(cand);
                }
                continue;
            }

            // Rank entries by (Reverse(award), symbol) so pure-wild deduplication awards
            // shared pure-wild ways to the highest-ranked symbol at each span.
            entries.sort_by(|a, b| (Reverse(a.award), a.symbol).cmp(&(Reverse(b.award), b.symbol)));
            let mut claimed_pure_wild_spans = BTreeSet::<usize>::new();

            for entry in entries {
                let (mut ways_count, mut mult_sum) = self.ways_dp(
                    &entry.cols,
                    grid,
                    entry.symbol,
                    grid_prod,
                    grid_bonus_sum,
                    max_grid_factor,
                );
                let mut subtract_pure_wild = false;
                if rule.within == Within::HighestPerPath && entry.uses_shared_wild {
                    let pure_wild_cols: Vec<Vec<Position>> = entry
                        .cols
                        .iter()
                        .map(|col| {
                            col.iter()
                                .copied()
                                .filter(|&[c, r]| {
                                    grid[c][r]
                                        .is_some_and(|actual| shared_wild_ids.contains(actual))
                                })
                                .collect()
                        })
                        .collect();
                    let has_pure_wild = pure_wild_cols.iter().all(|col| !col.is_empty());
                    if has_pure_wild && !claimed_pure_wild_spans.insert(entry.span) {
                        let (pw_ways, pw_mult) = self.ways_dp(
                            &pure_wild_cols,
                            grid,
                            entry.symbol,
                            grid_prod,
                            grid_bonus_sum,
                            max_grid_factor,
                        );
                        ways_count -= pw_ways;
                        mult_sum -= pw_mult;
                        subtract_pure_wild = true;
                    }
                }
                if ways_count == 0 {
                    continue;
                }

                // Exact union of cells participating in at least one paid way.
                let mut positions: Vec<Position> = if subtract_pure_wild {
                    let reel_has_non_wild: Vec<bool> = entry
                        .cols
                        .iter()
                        .map(|col| {
                            col.iter().any(|&[c, r]| {
                                grid[c][r].is_some_and(|actual| !shared_wild_ids.contains(actual))
                            })
                        })
                        .collect();
                    let total_non_wild_reels = reel_has_non_wild.iter().filter(|&&b| b).count();
                    let mut union = Vec::new();
                    for (idx, col) in entry.cols.iter().enumerate() {
                        let other_reel_has_non_wild =
                            total_non_wild_reels > usize::from(reel_has_non_wild[idx]);
                        for &pos @ [c, r] in col {
                            let is_shared_wild =
                                grid[c][r].is_some_and(|actual| shared_wild_ids.contains(actual));
                            if !is_shared_wild || other_reel_has_non_wild {
                                union.push(pos);
                            }
                        }
                    }
                    union
                } else {
                    entry.cols.iter().flatten().copied().collect()
                };
                positions.sort_unstable();
                positions.dedup();

                // Collect unique bonuses from participating cells + grid-scoped bonuses.
                let mut bonuses = grid_bonuses.clone();
                for &pos @ [reel, row] in &positions {
                    if let Some(actual) = grid[reel][row]
                        && let Some(bonus) = self
                            .multipliers
                            .iter()
                            .find(|b| b.symbol_id == actual && b.scope != Scope::Grid)
                    {
                        let qualifies = bonus.scope == Scope::Match
                            || (bonus.scope == Scope::Substitution && actual != entry.symbol);
                        if qualifies {
                            bonuses.push(Bonus {
                                position: pos,
                                factor: bonus.factor,
                            });
                        }
                    }
                }
                bonuses.sort_unstable_by_key(|b| b.position);
                bonuses.dedup_by_key(|b| b.position);

                let mult_u64 = u64::try_from(mult_sum).expect("validated ways multiplier fits u64");
                let amount_u64 = entry
                    .award
                    .0
                    .checked_mul(mult_u64)
                    .expect("validated ways award fits u64");
                candidates.push(Candidate {
                    id: String::new(),
                    rule_id: rule.id.clone(),
                    line_id: None,
                    symbol_id: entry.symbol.to_owned(),
                    positions,
                    base: entry.award,
                    bonuses,
                    multiplier: Amount(mult_u64),
                    amount: Amount(amount_u64),
                    disposition: Disposition::Accepted,
                    ways: Some(ways_count),
                });
            }
        }
        candidates
    }

    fn own_pay(&self, symbol: &str) -> bool {
        self.wilds
            .iter()
            .find(|wild| wild.symbol_id == symbol)
            .is_none_or(|wild| wild.own_pay)
    }

    fn matches(&self, actual: &str, symbol: &str) -> bool {
        actual == symbol
            || self.wilds.iter().any(|wild| {
                wild.symbol_id == actual && !wild.excludes.iter().any(|id| id == symbol)
            })
    }

    #[allow(clippy::too_many_arguments)]
    fn candidate_for(
        &self,
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        rule: &Rule,
        grid: &[Vec<Option<&str>>],
        line: Option<&str>,
        symbol: &str,
        positions: Vec<Position>,
        base: Amount,
    ) -> Candidate {
        let cell_mask = mask_for(dimensions, &positions);
        let mut bonuses = Vec::new();
        for position @ [reel, row] in self.positions_for(dimensions, layout) {
            let Some(actual) = grid
                .get(reel)
                .and_then(|col| col.get(row))
                .and_then(|cell| *cell)
            else {
                continue;
            };
            let matched = cell_mask & dimensions.bit(position) != 0;
            if let Some(bonus) = self
                .multipliers
                .iter()
                .find(|bonus| bonus.symbol_id == actual)
            {
                let qualifies = match bonus.scope {
                    Scope::Grid => true,
                    Scope::Match => matched,
                    Scope::Substitution => matched && actual != symbol,
                };
                if qualifies {
                    bonuses.push(Bonus {
                        position,
                        factor: bonus.factor,
                    });
                }
            }
        }
        let factors = bonuses.iter().map(|bonus| u64::from(bonus.factor));
        let multiplier = match self.stack {
            Stack::Highest => factors.max().unwrap_or(1),
            Stack::AdditiveBonus => 1 + factors.map(|factor| factor - 1).sum::<u64>(),
            Stack::Product => factors.product(),
        };
        Candidate {
            id: String::new(),
            rule_id: rule.id.clone(),
            line_id: line.map(str::to_owned),
            symbol_id: symbol.to_owned(),
            positions,
            base,
            bonuses,
            multiplier: Amount(multiplier),
            amount: Amount(base.0 * multiplier),
            disposition: Disposition::Accepted,
            ways: None,
        }
    }

    pub fn evaluate(&self, definition: &Definition, grid: &Grid<'_>) -> Vec<Candidate> {
        let lines: Vec<LineRef<'_>> = definition
            .lines
            .iter()
            .map(|line| LineRef {
                id: line.id.as_str(),
                rows: &line.rows,
            })
            .collect();
        let dyn_grid: Vec<Vec<Option<&str>>> = grid
            .iter()
            .map(|col| {
                col.iter()
                    .map(|&s| if s.is_empty() { None } else { Some(s) })
                    .collect()
            })
            .collect();
        self.evaluate_inner(
            &lines,
            &definition.awards,
            DEFAULT_DIMENSIONS,
            self.layout(),
            &dyn_grid,
            false,
        )
    }

    pub fn evaluate_composed(
        &self,
        lines: &[ComposedLine],
        awards: &[Award],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        grid: &[Vec<Option<&str>>],
    ) -> Vec<Candidate> {
        let line_refs: Vec<LineRef<'_>> = lines
            .iter()
            .map(|line| LineRef {
                id: line.id.as_str(),
                rows: &line.rows,
            })
            .collect();
        self.evaluate_inner(&line_refs, awards, dimensions, layout, grid, true)
    }

    fn evaluate_inner(
        &self,
        lines: &[LineRef<'_>],
        awards: &[Award],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        grid: &[Vec<Option<&str>>],
        v8: bool,
    ) -> Vec<Candidate> {
        let mut trace = Vec::new();
        let mut used = Vec::<(usize, u64)>::new();
        let all_rules_overlap = self.rules.iter().all(|r| r.overlap);
        for (rule_index, rule) in self.rules.iter().enumerate() {
            let mut candidates = self.candidates_for(
                lines,
                awards,
                dimensions,
                layout,
                grid,
                rule,
                v8,
                all_rules_overlap,
            );
            let collapsed_ways = v8 && self.can_collapse_ways(rule);
            candidates.sort_by(|a, b| rank(a).cmp(&rank(b)));
            let mut best = BTreeMap::new();
            let mut matches = BTreeSet::new();
            let mut occupied = 0_u64;
            for candidate in &mut candidates {
                let cells = mask_for(dimensions, &candidate.positions);
                let path = if rule.is_topology() {
                    if collapsed_ways && rule.within != Within::Highest {
                        (candidate.symbol_id.as_str(), cells)
                    } else {
                        ("", cells)
                    }
                } else {
                    (
                        candidate.line_id.as_deref().unwrap_or(&candidate.symbol_id),
                        0,
                    )
                };
                let group = if rule.within == Within::Highest {
                    ("", 0)
                } else {
                    path
                };
                candidate.disposition =
                    if !matches.insert((path, &candidate.symbol_id, cells, candidate.base)) {
                        Disposition::Duplicate
                    } else if let Some(&amount) = best.get(&group) {
                        if amount == candidate.amount {
                            Disposition::StableTie
                        } else {
                            Disposition::LowerAward
                        }
                    } else if used
                        .iter()
                        .any(|&(index, _)| rule.exclusive || self.rules[index].exclusive)
                    {
                        Disposition::Exclusive
                    } else if used.iter().any(|&(index, other)| {
                        (!rule.overlap || !self.rules[index].overlap) && other & cells != 0
                    }) || (!rule.overlap && occupied & cells != 0)
                    {
                        Disposition::Overlap
                    } else {
                        if rule.within != Within::Sum {
                            best.insert(group, candidate.amount);
                        }
                        occupied |= cells;
                        Disposition::Accepted
                    };
            }
            if occupied != 0 {
                used.push((rule_index, occupied));
            }
            trace.extend(candidates);
        }
        // Resolve across rules after within-rule selection and priority conflicts.
        let mut totals = vec![0_u128; self.rules.len()];
        for (rule_index, rule) in self.rules.iter().enumerate() {
            totals[rule_index] = trace
                .iter()
                .filter(|candidate| candidate.accepted() && candidate.rule_id == rule.id)
                .map(|candidate| u128::from(candidate.amount.0))
                .sum();
        }
        let paying_rules = totals.iter().enumerate().filter(|&(_, total)| *total > 0);
        let winner = match self.between {
            Between::Sum => None,
            Between::Priority => paying_rules.map(|(index, _)| index).next(),
            Between::Highest => paying_rules
                .max_by_key(|&(index, total)| (total, Reverse(index)))
                .map(|(index, _)| index),
        }
        .map(|index| &self.rules[index].id);
        for (index, candidate) in trace.iter_mut().enumerate() {
            candidate.id = format!("win-{index}");
            if candidate.accepted() && winner.is_some_and(|winner| winner != &candidate.rule_id) {
                candidate.disposition = Disposition::OtherRule;
            }
        }
        trace
    }
}

fn line_qualifies(rule: &Rule, symbol: &str, count: usize) -> bool {
    count >= rule.minimum && (rule.symbols.is_empty() || rule.symbols.iter().any(|id| id == symbol))
}

fn mask_for(dimensions: GridDimensions, positions: &[Position]) -> u64 {
    positions
        .iter()
        .fold(0_u64, |mask, &position| mask | dimensions.bit(position))
}

fn rank(candidate: &Candidate) -> (Reverse<Amount>, Reverse<usize>, &str, Option<&str>) {
    (
        Reverse(candidate.amount),
        Reverse(candidate.positions.len()),
        &candidate.symbol_id,
        candidate.line_id.as_deref(),
    )
}

choices!(Disposition {
    Accepted,
    Duplicate,
    StableTie,
    LowerAward,
    Exclusive,
    Overlap,
    OtherRule
});

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub id: String,
    pub rule_id: String,
    pub line_id: Option<String>,
    pub symbol_id: String,
    pub positions: Vec<Position>,
    pub base: Amount,
    bonuses: Vec<Bonus>,
    multiplier: Amount,
    pub amount: Amount,
    disposition: Disposition,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ways: Option<u64>,
}

impl Candidate {
    pub fn accepted(&self) -> bool {
        self.disposition == Disposition::Accepted
    }
}

#[derive(Clone, Debug, Serialize)]
struct Bonus {
    position: Position,
    factor: u32,
}

pub(crate) struct RuleRound<'a> {
    rules: &'a WinRules,
    cells: Option<CellDraws<'a>>,
}

impl<'a> RuleRound<'a> {
    pub(crate) fn new(definition: &'a Definition, rules: &'a WinRules) -> Self {
        Self {
            rules,
            cells: CellDraws::new(definition),
        }
    }
}

impl crate::round::Evaluation for RuleRound<'_> {
    fn version(&self) -> u32 {
        self.rules.version()
    }

    fn step(
        &self,
        context: &crate::round::Context<'_>,
    ) -> Result<Option<crate::round::Effect>, &'static str> {
        use crate::round::{Effect, Payload};
        if let Some(effect) = reveal_step(context, self.cells.as_ref())? {
            return Ok(Some(effect));
        }
        let events = context.events();
        if let Payload::GridRevealed { columns, .. } | Payload::CellsRevealed { columns, .. } =
            &events[events.len() - 1].payload
        {
            let grid: [[&str; 3]; 5] = std::array::from_fn(|reel| {
                std::array::from_fn(|row| {
                    columns
                        .get(reel)
                        .and_then(|col| col.get(row))
                        .and_then(|cell| cell.as_deref())
                        .unwrap_or("")
                })
            });
            return Ok(Some(Effect::EvaluateWinRules {
                candidates: self.rules.evaluate(context.definition(), &grid),
            }));
        }
        let Some(Payload::WinRulesEvaluated { candidates }) = events
            .get(reveal_sequence(self.cells.is_some()) + 1)
            .map(|event| &event.payload)
        else {
            return Err("missing Win Rules trace");
        };
        let next = match &events[events.len() - 1].payload {
            Payload::WinRulesEvaluated { .. } => 0,
            Payload::AwardApplied { id, .. } => {
                id.strip_prefix("win-")
                    .and_then(|index| index.parse::<usize>().ok())
                    .ok_or("invalid Win Rules credit")?
                    + 1
            }
            _ => return Err("unexpected Win Rules event"),
        };
        Ok(Some(
            candidates[next..]
                .iter()
                .find(|candidate| candidate.accepted())
                .map_or(Effect::Finish, |candidate| Effect::Credit {
                    id: candidate.id.clone(),
                    amount: candidate.amount,
                }),
        ))
    }
}

pub fn total(candidates: &[Candidate]) -> u128 {
    candidates
        .iter()
        .filter(|candidate| candidate.accepted())
        .map(|candidate| u128::from(candidate.amount.0))
        .sum()
}
