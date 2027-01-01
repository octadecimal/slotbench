//! Symbol drops: the rule that both `Evaluator 8` engines and resolution share.
//!
//! A tile is identified by its strip stop, so a run of line matches is known by
//! the stops of its first three tiles in whatever row they now sit.

use super::{ComposedModeDefinition, GridDimensions, MAX_REELS, MAX_ROWS, ModeSource};
use crate::{
    require,
    win_rules::{Direction, Kind, Layout, Within},
};

const MAX_DROPS: usize = 32;

/// The strip stop of the tile in every cell, reel by reel from the top.
#[derive(Clone, Copy, Debug)]
pub(crate) struct Tiles {
    stops: [[u32; MAX_ROWS]; MAX_REELS],
    rows: usize,
}

impl Tiles {
    pub(crate) fn empty(rows: usize) -> Self {
        Self {
            stops: [[0; MAX_ROWS]; MAX_REELS],
            rows,
        }
    }

    pub(crate) fn reveal(&mut self, reel: usize, stop: u32, len: usize) {
        for (row, tile) in self.stops[reel][..self.rows].iter_mut().enumerate() {
            *tile = ((stop as usize + row) % len) as u32;
        }
    }

    pub(crate) fn stop(&self, reel: usize, row: usize) -> usize {
        self.stops[reel][row] as usize
    }

    pub(crate) fn trio(&self, row: usize) -> [u32; 3] {
        std::array::from_fn(|reel| self.stops[reel][row])
    }

    /// Removes the rows set in `removed`, lets the rest fall and fills the reel
    /// from the stops above its previous top stop. Returns that stop and the new
    /// one, or nothing when the reel did not move.
    pub(crate) fn fall(&mut self, reel: usize, removed: u8, len: usize) -> Option<[usize; 2]> {
        let count = removed.count_ones() as usize;
        if count == 0 {
            return None;
        }
        let old = self.stops[reel];
        let previous = old[0] as usize;
        let top = (previous + len - count % len) % len;
        let column = &mut self.stops[reel];
        for (row, tile) in column[..count].iter_mut().enumerate() {
            *tile = ((top + row) % len) as u32;
        }
        let staying = (0..self.rows).filter(|row| removed & (1 << row) == 0);
        for (tile, row) in column[count..self.rows].iter_mut().zip(staying) {
            *tile = old[row];
        }
        Some([previous, top])
    }
}

/// The full line award already requested for each winning trio of this spin.
#[derive(Debug, Default)]
pub(crate) struct Trios(Vec<([u32; 3], u64)>);

impl Trios {
    /// What a run of this trio still owes: a longer run pays the difference and
    /// a shorter or equal one pays nothing.
    pub(crate) fn claim(&mut self, trio: [u32; 3], award: u64) -> u64 {
        match self.0.iter_mut().find(|(key, _)| *key == trio) {
            Some((_, paid)) => {
                let due = award.saturating_sub(*paid);
                *paid = (*paid).max(award);
                due
            }
            None => {
                self.0.push((trio, award));
                award
            }
        }
    }
}

/// What a cell means to the drop rule.
pub(crate) enum Cell {
    Value(u64),
    Collector,
    Staying,
}

/// The value symbols that are due to leave a board together.
pub(crate) struct Leaving {
    /// The rows each reel loses.
    pub(crate) removed: [u8; MAX_REELS],
    pub(crate) subtotal: u64,
    pub(crate) collectors: u32,
}

impl Leaving {
    /// Nothing leaves a board without value symbols, nor, when symbols leave
    /// only once collected, a board without a collector.
    pub(crate) fn find(
        dimensions: GridDimensions,
        only_when_collected: bool,
        cell: impl Fn(usize, usize) -> Cell,
    ) -> Option<Self> {
        let mut found = Self {
            removed: [0; MAX_REELS],
            subtotal: 0,
            collectors: 0,
        };
        for [reel, row] in dimensions.positions() {
            match cell(reel, row) {
                // At most 64 cells of at most 10^12 units each.
                Cell::Value(value) => {
                    found.subtotal += value;
                    found.removed[reel] |= 1 << row;
                }
                Cell::Collector => found.collectors += 1,
                Cell::Staying => {}
            }
        }
        let any = found.removed.iter().any(|&rows| rows != 0);
        (any && (found.collectors > 0 || !only_when_collected)).then_some(found)
    }

    pub(crate) fn collected(&self) -> u64 {
        self.subtotal * u64::from(self.collectors)
    }
}

/// How many times one reel removes value symbols when it starts at `stop`.
fn drops_from(strip: &[bool], stop: usize, rows: usize) -> usize {
    let mut tiles = Tiles::empty(rows);
    tiles.reveal(0, stop as u32, strip.len());
    let mut drops = 0;
    loop {
        let removed = (0..rows).fold(0_u8, |mask, row| {
            mask | u8::from(strip[tiles.stop(0, row)]) << row
        });
        if tiles.fall(0, removed, strip.len()).is_none() {
            return drops;
        }
        drops += 1;
    }
}

/// The checks that need the whole base mode. The drop limit names the reel,
/// stop and count, so this returns its own message.
pub(crate) fn validate_symbol_drops(
    base: &ComposedModeDefinition,
    dimensions: GridDimensions,
    layout: Option<&Layout>,
) -> Result<(), String> {
    let Some(drops) = base
        .grid_effects
        .as_ref()
        .and_then(|config| config.symbol_drops())
    else {
        return Ok(());
    };
    require(
        dimensions.reels >= 3,
        "symbolDrops needs at least three reels",
    )?;
    require(
        layout.is_none_or(|layout| dimensions.positions().all(|pos| layout.is_active(pos))),
        "symbolDrops needs every cell active",
    )?;
    let rules = base.win_rules.rules();
    require(
        matches!(
            rules,
            [rule] if rule.kind == Kind::Line
                && rule.direction == Direction::LeftToRight
                && rule.minimum == 3
                && rule.within == Within::HighestPerPath
                && rule.overlap
                && !rule.exclusive
        ),
        "symbolDrops needs one left-to-right Line rule with minimum 3, \
         the highest award per line, overlap and no exclusivity",
    )?;
    require(
        base.win_rules.wilds().is_empty() && base.win_rules.multipliers().is_empty(),
        "symbolDrops excludes wilds and symbol multipliers",
    )?;
    require(
        base.lines
            .iter()
            .all(|line| line.rows.windows(2).all(|pair| pair[0] == pair[1])),
        "symbolDrops needs paylines that stay on one row",
    )?;
    require(
        base.awards.iter().all(|award| award.count >= 3),
        "symbolDrops excludes awards for one or two matches",
    )?;
    // Awards are sorted by symbol and then by run length.
    require(
        base.awards
            .windows(2)
            .all(|pair| pair[0].symbol_id != pair[1].symbol_id || pair[0].amount <= pair[1].amount),
        "symbolDrops excludes awards that fall as a run grows",
    )?;
    require(
        base.awards
            .iter()
            .all(|award| drops.value(&award.symbol_id).is_none()),
        "symbol drop value symbols cannot have line awards",
    )?;
    let ModeSource::Cyclic(strips) = &base.source else {
        return Err("symbolDrops requires cyclic strips".to_owned());
    };
    for (reel, strip) in strips.iter().enumerate() {
        let values: Vec<bool> = strip
            .iter()
            .map(|symbol| drops.value(symbol).is_some())
            .collect();
        if values.iter().filter(|&&value| !value).count() < dimensions.rows {
            return Err(format!(
                "symbolDrops needs at least {} staying stops on reel {}",
                dimensions.rows,
                reel + 1,
            ));
        }
        for stop in 0..strip.len() {
            let count = drops_from(&values, stop, dimensions.rows);
            if count > MAX_DROPS {
                return Err(format!(
                    "symbolDrops allows {MAX_DROPS} drops, but reel {} from stop {stop} needs {count}",
                    reel + 1,
                ));
            }
        }
    }
    Ok(())
}
