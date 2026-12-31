use super::{Candidate, Direction, Kind, Position, Rule, WinRules};
use crate::{
    composed::{DEFAULT_DIMENSIONS, GridDimensions},
    require,
    resolution::Object,
};
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::BTreeSet;

pub const EVALUATOR_VERSION: u32 = 6;
const MAX_PATTERNS: usize = 32;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Layout {
    pub(crate) heights: Vec<usize>,
    pub(crate) inactive: Vec<Position>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Adjacency {
    Orthogonal,
    Diagonal,
}

pub(super) fn read_layout<'de, D: Deserializer<'de>>(input: D) -> Result<Option<Layout>, D::Error> {
    Object::deserialize(input).map(|Object(layout)| Some(layout))
}

pub(super) fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

impl Layout {
    pub fn full(dimensions: GridDimensions) -> Self {
        Self {
            heights: vec![dimensions.rows; dimensions.reels],
            inactive: Vec::new(),
        }
    }

    pub fn is_active(&self, [reel, row]: Position) -> bool {
        self.heights.get(reel).is_some_and(|&height| row < height)
            && !self.inactive.contains(&[reel, row])
    }

    pub fn heights(&self) -> &[usize] {
        &self.heights
    }

    pub fn inactive(&self) -> &[Position] {
        &self.inactive
    }

    pub(crate) fn positions_for(
        &self,
        dimensions: GridDimensions,
    ) -> impl Iterator<Item = Position> + '_ {
        dimensions
            .positions()
            .filter(|&position| self.is_active(position))
    }

    pub(super) fn normalize(&mut self) -> Result<(), &'static str> {
        self.normalize_for(DEFAULT_DIMENSIONS)
    }

    pub(crate) fn normalize_for(&mut self, dimensions: GridDimensions) -> Result<(), &'static str> {
        dimensions.validate()?;
        require(
            self.heights.len() == dimensions.reels
                && self
                    .heights
                    .iter()
                    .all(|height| (1..=dimensions.rows).contains(height)),
            "Layout heights must match grid dimensions",
        )?;
        self.inactive.sort_unstable();
        require(
            self.inactive.windows(2).all(|pair| pair[0] != pair[1])
                && self
                    .inactive
                    .iter()
                    .all(|&[reel, row]| self.heights.get(reel).is_some_and(|&height| row < height)),
            "Inactive cells must be unique and inside the layout",
        )?;
        require(
            (0..dimensions.reels).all(|reel| {
                self.positions_for(dimensions)
                    .any(|[column, _]| reel == column)
            }),
            "Keep at least one active cell on each reel",
        )
    }

    pub(super) fn directional_counts(
        &self,
        dimensions: GridDimensions,
        direction: Direction,
    ) -> Vec<usize> {
        reels_for(dimensions.reels, direction)
            .into_iter()
            .map(|reel| {
                self.positions_for(dimensions)
                    .filter(|&[col, _]| col == reel)
                    .count()
            })
            .collect()
    }
}

impl Rule {
    pub fn is_pay_once(&self) -> bool {
        self.pay_once == Some(true)
    }

    pub(super) fn is_topology(&self) -> bool {
        matches!(self.kind, Kind::Ways | Kind::Pattern | Kind::Cluster)
    }

    pub(super) fn normalize_topology(
        &mut self,
        layout: Option<&Layout>,
        dimensions: GridDimensions,
        v8_layout_optional: bool,
    ) -> Result<(), &'static str> {
        require(
            (self.kind == Kind::Pattern) == self.patterns.is_some()
                && (self.kind == Kind::Cluster) == self.adjacency.is_some(),
            "Patterns need geometry and clusters need explicit adjacency",
        )?;
        if self.is_topology() && !v8_layout_optional {
            require(layout.is_some(), "Topology rules require an active layout")?;
        }
        let is_active = |cell: Position| match layout {
            Some(layout) => layout.is_active(cell),
            None => cell[0] < dimensions.reels && cell[1] < dimensions.rows,
        };
        if let Some(patterns) = &mut self.patterns {
            require(
                (1..=MAX_PATTERNS).contains(&patterns.len()),
                "Configure 1–32 patterns per rule",
            )?;
            for cells in patterns.iter_mut() {
                cells.sort_unstable();
                require(
                    !cells.is_empty()
                        && cells.iter().all(|&cell| is_active(cell))
                        && cells.windows(2).all(|pair| pair[0] != pair[1])
                        && self.awards.iter().any(|award| award.count == cells.len()),
                    "Each pattern needs distinct active cells and an award at its size",
                )?;
            }
            patterns.sort_unstable();
            require(
                patterns.windows(2).all(|pair| pair[0] != pair[1]),
                "Duplicate pattern geometry",
            )?;
        }
        Ok(())
    }

    pub(super) fn topology_work(
        &self,
        layout: Option<&Layout>,
        dimensions: GridDimensions,
        collapsed_ways: bool,
    ) -> usize {
        let cell_count = match layout {
            Some(layout) => layout.positions_for(dimensions).count(),
            None => dimensions.cells(),
        };
        let per_symbol = match self.kind {
            Kind::Ways if self.is_pay_once() => 1,
            Kind::Ways if collapsed_ways => directions(self.direction).count(),
            Kind::Ways => directions(self.direction)
                .map(|direction| {
                    let counts = match layout {
                        Some(layout) => layout.directional_counts(dimensions, direction),
                        None => vec![dimensions.rows; dimensions.reels],
                    };
                    self.awards
                        .iter()
                        .map(|award| {
                            counts[..award.count]
                                .iter()
                                .fold(1_usize, |acc, &c| acc.saturating_mul(c))
                        })
                        .fold(0_usize, usize::saturating_add)
                })
                .fold(0_usize, usize::saturating_add),
            Kind::Cluster => self
                .awards
                .iter()
                .map(|award| cell_count / award.count)
                .sum(),
            Kind::Pattern => self.patterns.as_ref().map_or(0, Vec::len),
            _ => unreachable!("only topology rules have topology work"),
        };
        per_symbol.saturating_mul(self.symbols.len())
    }
}

pub(super) fn reels_for(reels: usize, direction: Direction) -> Vec<usize> {
    if direction == Direction::RightToLeft {
        (0..reels).rev().collect()
    } else {
        (0..reels).collect()
    }
}

pub(super) fn directions(configured: Direction) -> impl Iterator<Item = Direction> {
    [Direction::LeftToRight, Direction::RightToLeft]
        .into_iter()
        .filter(move |&direction| configured == Direction::Both || configured == direction)
}

impl WinRules {
    fn pay_once_candidates(
        &self,
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        grid: &[Vec<Option<&str>>],
        rule: &Rule,
    ) -> Vec<Candidate> {
        let mut candidates = Vec::new();
        for symbol in &rule.symbols {
            let mut span = 0_usize;
            let mut positions = Vec::new();
            for reel in 0..dimensions.reels {
                let start_len = positions.len();
                for row in 0..dimensions.rows {
                    let pos = [reel, row];
                    if layout.is_some_and(|l| !l.is_active(pos)) {
                        continue;
                    }
                    if grid
                        .get(reel)
                        .and_then(|col| col.get(row))
                        .and_then(|cell| *cell)
                        == Some(symbol.as_str())
                    {
                        positions.push(pos);
                    }
                }
                if positions.len() == start_len {
                    break;
                }
                span += 1;
            }
            if span >= rule.minimum
                && let Some(award) = rule.awards.iter().find(|award| award.count == span)
            {
                candidates.push(self.candidate_for(
                    dimensions,
                    layout,
                    rule,
                    grid,
                    None,
                    symbol,
                    positions,
                    award.amount,
                ));
            }
        }
        candidates
    }

    pub(super) fn topology_candidates_for(
        &self,
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        grid: &[Vec<Option<&str>>],
        rule: &Rule,
        collapse_ways: bool,
        all_rules_overlap: bool,
    ) -> Vec<Candidate> {
        if rule.kind == Kind::Ways && rule.is_pay_once() {
            return self.pay_once_candidates(dimensions, layout, grid, rule);
        }
        if rule.kind == Kind::Ways && collapse_ways && all_rules_overlap {
            return self.ways_candidates_collapsed(dimensions, layout, grid, rule);
        }
        let mut candidates = Vec::new();
        let active_positions: Vec<Position> = match layout {
            Some(layout) => layout.positions_for(dimensions).collect(),
            None => dimensions.positions().collect(),
        };
        for symbol in rule.symbols.iter().filter(|symbol| self.own_pay(symbol)) {
            let matches = |[reel, row]: Position| {
                grid.get(reel)
                    .and_then(|col| col.get(row))
                    .and_then(|cell| *cell)
                    .is_some_and(|actual| self.matches(actual, symbol))
            };
            let matched: Vec<_> = active_positions
                .iter()
                .copied()
                .filter(|&cell| matches(cell))
                .collect();
            let mut add = |cells, amount| {
                candidates.push(
                    self.candidate_for(dimensions, layout, rule, grid, None, symbol, cells, amount),
                );
            };
            match rule.kind {
                Kind::Ways => {
                    for direction in directions(rule.direction) {
                        let columns: Vec<Vec<Position>> = reels_for(dimensions.reels, direction)
                            .into_iter()
                            .map(|reel| {
                                matched
                                    .iter()
                                    .copied()
                                    .filter(|cell| cell[0] == reel)
                                    .collect::<Vec<_>>()
                            })
                            .collect();
                        let span = columns
                            .iter()
                            .take_while(|column| !column.is_empty())
                            .count();
                        if let Some(award) =
                            rule.awards.iter().rev().find(|award| award.count <= span)
                        {
                            ways(&columns[..award.count], &mut Vec::new(), &mut |cells| {
                                add(cells, award.amount)
                            });
                        }
                    }
                }
                Kind::Pattern => {
                    for cells in rule
                        .patterns
                        .iter()
                        .flatten()
                        .filter(|cells| cells.iter().all(|&cell| matches(cell)))
                    {
                        if let Some(award) =
                            rule.awards.iter().find(|award| award.count == cells.len())
                        {
                            add(cells.clone(), award.amount);
                        }
                    }
                }
                Kind::Cluster => {
                    let adjacency = rule.adjacency.expect("validated cluster adjacency");
                    for cells in components(&matched, adjacency) {
                        if let Some(award) =
                            rule.awards.iter().find(|award| award.count == cells.len())
                        {
                            add(cells, award.amount);
                        }
                    }
                }
                _ => unreachable!("only topology rules generate topology candidates"),
            }
        }
        candidates
    }

    pub(crate) fn project_grid<'a>(
        &self,
        grid: &'a [[String; 3]; 5],
    ) -> Option<[[Option<&'a str>; 3]; 5]> {
        let layout = self.layout()?;
        Some(std::array::from_fn(|reel| {
            std::array::from_fn(|row| {
                layout
                    .is_active([reel, row])
                    .then_some(grid[reel][row].as_str())
            })
        }))
    }
}

pub(super) fn ways(
    columns: &[Vec<Position>],
    selected: &mut Vec<Position>,
    add: &mut impl FnMut(Vec<Position>),
) {
    if let Some((column, rest)) = columns.split_first() {
        for &cell in column {
            selected.push(cell);
            ways(rest, selected, add);
            selected.pop();
        }
    } else {
        add(selected.clone());
    }
}

fn components(matched: &[Position], adjacency: Adjacency) -> Vec<Vec<Position>> {
    let mut remaining: BTreeSet<_> = matched.iter().copied().collect();
    let mut components = Vec::new();
    while let Some(first) = remaining.pop_first() {
        let mut component = vec![first];
        let mut index = 0;
        while let Some(&[reel, row]) = component.get(index) {
            remaining.retain(|&cell @ [column, position]| {
                let dx = reel.abs_diff(column);
                let dy = row.abs_diff(position);
                let adjacent = match adjacency {
                    Adjacency::Orthogonal => dx + dy == 1,
                    Adjacency::Diagonal => dx.max(dy) == 1,
                };
                if adjacent {
                    component.push(cell);
                }
                !adjacent
            });
            index += 1;
        }
        component.sort_unstable();
        components.push(component);
    }
    components
}
