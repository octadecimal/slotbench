use super::{
    Adjacency, Between, Direction, Kind, Layout, Rule, Scope, Stack, WinRules, Within,
    line_qualifies,
    topology::{directions, reels_for},
};
use crate::{
    Award,
    composed::{ComposedLine, GridDimensions, MAX_CELLS, MAX_REELS},
};
use std::{cmp::Reverse, collections::HashMap};

pub(crate) const EMPTY_SYM: u16 = u16::MAX;

#[derive(Clone, Copy, Debug)]
pub(crate) struct FastWin {
    pub(crate) amount: u64,
    pub(crate) mask: u64,
}

#[derive(Debug)]
pub(crate) struct FastWinRules {
    dimensions: GridDimensions,
    active_mask: u64,
    num_syms: usize,
    between: Between,
    stack: Stack,
    has_any_mult: bool,
    has_grid_mult: bool,
    /// `matches[actual * num_syms + target]`
    matches: Vec<bool>,
    /// `match_factor[actual * num_syms + target]` for `Scope::Match` / `Scope::Substitution` (`1` otherwise).
    match_factor: Vec<u32>,
    /// `grid_mult_factor[actual]` for `Scope::Grid` (`1` otherwise).
    grid_mult_factor: Vec<u32>,
    /// `None` means fall back to `WinRules::evaluate_composed`.
    rules: Option<Vec<CompiledRule>>,
}

#[derive(Debug)]
enum CompiledRule {
    Line(CompiledLineRule),
    ScatterOrCount(CompiledScatterRule),
    Ways(CompiledWaysRule),
    PayOnceWays(CompiledPayOnceWaysRule),
    Cluster(Box<CompiledClusterRule>),
}

#[derive(Debug)]
struct CompiledPayOnceWaysRule {
    /// Qualifying symbols sorted in lexical (`u16`) order.
    qualifying: Vec<u16>,
    /// Exact-span award lookup indexed by `span` (`0` when `span < 3`).
    award_by_span: [u64; MAX_REELS + 1],
}

#[derive(Clone, Copy, Debug)]
struct FastLineAward {
    count: u8,
    amount: u64,
}

#[derive(Debug)]
struct CompiledLineRule {
    direction: Direction,
    within: Within,
    /// Each line's cell index `reel * rows + row` for `reel in 0..reels`, sorted by `line.id`.
    lines: Vec<[u8; MAX_REELS]>,
    /// Qualifying awards grouped by target symbol (`awards_by_sym[sym]`).
    awards_by_sym: Vec<Vec<FastLineAward>>,
    /// For each possible symbol on the first reel, which target symbols it can match
    /// (empty if none; `[sym]` if non-wild paying symbol; list of matching paying symbols if wild).
    first_reel_targets: Vec<Vec<u16>>,
}

#[derive(Debug)]
struct CompiledScatterRule {
    is_scatter: bool,
    within: Within,
    symbols: Vec<u16>,
    /// `(count, amount)` sorted ascending by `count`.
    awards: Vec<(u8, u64)>,
}

#[derive(Debug)]
struct CompiledWaysRule {
    within: Within,
    /// Qualifying paying symbols sorted in lexical (`u16`) order.
    qualifying: Vec<u16>,
    /// `(count, amount)` sorted ascending by `count`.
    awards: Vec<(u8, u64)>,
    /// `shared_wild[sym]` is true if `sym` is a wild matching >= 2 qualifying symbols under `HighestPerPath`.
    shared_wild: Vec<bool>,
    /// `uses_shared_wild[q_idx]` for each entry in `qualifying`.
    uses_shared_wild: Vec<bool>,
    /// Reel traversal orders for each direction in `directions(rule.direction)`.
    reel_orders: Vec<Vec<usize>>,
    /// Whether `Direction::Both` requires cross-direction deduplication.
    dedup_both: bool,
}

#[derive(Debug)]
struct CompiledClusterRule {
    within: Within,
    /// Qualifying paying symbols sorted in lexical (`u16`) order.
    qualifying: Vec<u16>,
    /// Minimum award count across `rule.awards` for early skip.
    min_award_count: usize,
    /// Exact-count base award lookup (`0` when no award matches that cluster size).
    award_by_count: [u64; MAX_CELLS + 1],
    /// Precomputed active adjacent cell bitmasks for each cell index `0..MAX_CELLS`.
    neighbors: [u64; MAX_CELLS],
    /// True when `within == HighestPerPath` and any wild matches >= 2 qualifying symbols.
    has_shared_wild: bool,
}

impl FastWinRules {
    pub(crate) fn compile(
        win_rules: &WinRules,
        lines: &[ComposedLine],
        awards: &[Award],
        dimensions: GridDimensions,
        layout: Option<&Layout>,
        sym_to_id: &HashMap<&str, u16>,
        num_syms: usize,
    ) -> Self {
        let mut active_mask = 0_u64;
        for pos in dimensions.positions() {
            if layout.is_none_or(|l| l.is_active(pos)) {
                active_mask |= dimensions.bit(pos);
            }
        }

        let mut matches = vec![false; num_syms * num_syms];
        for s in 0..num_syms {
            matches[s * num_syms + s] = true;
        }
        for wild in &win_rules.wilds {
            if let Some(&w_id) = sym_to_id.get(wild.symbol_id.as_str()) {
                let w = w_id as usize;
                for (&target_name, &t_id) in sym_to_id {
                    if !wild.excludes.iter().any(|ex| ex == target_name) {
                        matches[w * num_syms + t_id as usize] = true;
                    }
                }
            }
        }

        let mut match_factor = vec![1_u32; num_syms * num_syms];
        let mut grid_mult_factor = vec![1_u32; num_syms];
        let mut has_grid_mult = false;
        let has_any_mult = !win_rules.multipliers.is_empty();
        for bonus in &win_rules.multipliers {
            if let Some(&b_id) = sym_to_id.get(bonus.symbol_id.as_str()) {
                let b = b_id as usize;
                match bonus.scope {
                    Scope::Grid => {
                        grid_mult_factor[b] = bonus.factor;
                        has_grid_mult = true;
                    }
                    Scope::Match => {
                        for t in 0..num_syms {
                            match_factor[b * num_syms + t] = bonus.factor;
                        }
                    }
                    Scope::Substitution => {
                        for t in 0..num_syms {
                            if t != b {
                                match_factor[b * num_syms + t] = bonus.factor;
                            }
                        }
                    }
                }
            }
        }

        let fast_eligible = win_rules.rules.iter().all(|r| r.overlap && !r.exclusive)
            && win_rules.rules.iter().all(|r| {
                matches!(
                    r.kind,
                    Kind::Line | Kind::Scatter | Kind::Count | Kind::Cluster
                ) || (r.kind == Kind::Ways && (r.is_pay_once() || win_rules.can_collapse_ways(r)))
            });

        let compiled_rules = fast_eligible.then(|| {
            let mut sorted_lines: Vec<&ComposedLine> = lines.iter().collect();
            sorted_lines.sort_unstable_by(|a, b| a.id.cmp(&b.id));
            let line_cells: Vec<[u8; MAX_REELS]> = sorted_lines
                .iter()
                .map(|line| {
                    let mut arr = [0_u8; MAX_REELS];
                    for (reel, &row) in line.rows.iter().enumerate() {
                        arr[reel] = (reel * dimensions.rows + row) as u8;
                    }
                    arr
                })
                .collect();

            win_rules
                .rules
                .iter()
                .map(|rule| match rule.kind {
                    Kind::Line => CompiledRule::Line(compile_line_rule(
                        win_rules,
                        rule,
                        awards,
                        &line_cells,
                        sym_to_id,
                        num_syms,
                        &matches,
                    )),
                    Kind::Scatter | Kind::Count => CompiledRule::ScatterOrCount(
                        compile_scatter_rule(win_rules, rule, sym_to_id),
                    ),
                    Kind::Ways if rule.is_pay_once() => {
                        CompiledRule::PayOnceWays(compile_pay_once_ways_rule(rule, sym_to_id))
                    }
                    Kind::Ways => CompiledRule::Ways(compile_ways_rule(
                        win_rules, rule, dimensions, sym_to_id, num_syms,
                    )),
                    Kind::Cluster => CompiledRule::Cluster(Box::new(compile_cluster_rule(
                        win_rules,
                        rule,
                        dimensions,
                        active_mask,
                        sym_to_id,
                        num_syms,
                        &matches,
                    ))),
                    Kind::Pattern => unreachable!("checked by fast_eligible"),
                })
                .collect()
        });

        Self {
            dimensions,
            active_mask,
            num_syms,
            between: win_rules.between,
            stack: win_rules.stack,
            has_any_mult,
            has_grid_mult,
            matches,
            match_factor,
            grid_mult_factor,
            rules: compiled_rules,
        }
    }

    /// Evaluate the grid and append accepted wins in deterministic settlement order to `out`.
    /// Returns the union cell bitmask of all accepted winners.
    #[allow(clippy::too_many_arguments)]
    #[inline]
    pub(crate) fn evaluate(
        &self,
        grid: &[u16; MAX_CELLS],
        fallback_rules: &WinRules,
        fallback_lines: &[ComposedLine],
        fallback_awards: &[Award],
        fallback_layout: Option<&Layout>,
        global_symbols: &[String],
        out: &mut Vec<FastWin>,
    ) -> u64 {
        out.clear();
        let Some(rules) = &self.rules else {
            return self.evaluate_fallback(
                grid,
                fallback_rules,
                fallback_lines,
                fallback_awards,
                fallback_layout,
                global_symbols,
                out,
            );
        };

        let (grid_prod, grid_bonus_sum, max_grid_factor) = self.grid_scope_factors(grid);

        if rules.len() == 1 {
            self.eval_rule(
                &rules[0],
                grid,
                grid_prod,
                grid_bonus_sum,
                max_grid_factor,
                out,
            );
            let mut win_mask = 0_u64;
            for win in out.iter() {
                win_mask |= win.mask;
            }
            return win_mask;
        }

        // Multiple rules (at most 8).
        let mut ranges = [(0_usize, 0_usize); 8];
        let mut totals = [0_u128; 8];
        for (rule_idx, rule) in rules.iter().enumerate() {
            let start = out.len();
            self.eval_rule(rule, grid, grid_prod, grid_bonus_sum, max_grid_factor, out);
            let end = out.len();
            ranges[rule_idx] = (start, end);
            let mut sum = 0_u128;
            for win in &out[start..end] {
                sum += u128::from(win.amount);
            }
            totals[rule_idx] = sum;
        }

        let winner_rule = match self.between {
            Between::Sum => None,
            Between::Priority => (0..rules.len()).find(|&i| totals[i] > 0),
            Between::Highest => (0..rules.len())
                .filter(|&i| totals[i] > 0)
                .max_by_key(|&i| (totals[i], Reverse(i))),
        };

        if let Some(keep) = winner_rule {
            let (start, end) = ranges[keep];
            if start > 0 {
                out.copy_within(start..end, 0);
            }
            out.truncate(end - start);
        }

        let mut win_mask = 0_u64;
        for win in out.iter() {
            win_mask |= win.mask;
        }
        win_mask
    }

    #[allow(clippy::too_many_arguments)]
    #[cold]
    fn evaluate_fallback(
        &self,
        grid: &[u16; MAX_CELLS],
        win_rules: &WinRules,
        lines: &[ComposedLine],
        awards: &[Award],
        layout: Option<&Layout>,
        global_symbols: &[String],
        out: &mut Vec<FastWin>,
    ) -> u64 {
        let dims = self.dimensions;
        let dyn_grid: Vec<Vec<Option<&str>>> = (0..dims.reels)
            .map(|reel| {
                (0..dims.rows)
                    .map(|row| {
                        let sym = grid[reel * dims.rows + row];
                        if sym == EMPTY_SYM {
                            None
                        } else {
                            Some(global_symbols[sym as usize].as_str())
                        }
                    })
                    .collect()
            })
            .collect();
        let candidates = win_rules.evaluate_composed(lines, awards, dims, layout, &dyn_grid);
        let mut win_mask = 0_u64;
        for cand in candidates {
            if cand.accepted() {
                let mut mask = 0_u64;
                for &pos in &cand.positions {
                    mask |= dims.bit(pos);
                }
                win_mask |= mask;
                out.push(FastWin {
                    amount: cand.amount.0,
                    mask,
                });
            }
        }
        win_mask
    }

    #[inline]
    fn grid_scope_factors(&self, grid: &[u16; MAX_CELLS]) -> (u128, u128, u64) {
        if !self.has_grid_mult {
            return (1, 0, 1);
        }
        let mut grid_prod = 1_u128;
        let mut grid_bonus_sum = 0_u128;
        let mut max_grid_factor = 1_u64;
        let mut active = self.active_mask;
        while active != 0 {
            let idx = active.trailing_zeros() as usize;
            active &= active - 1;
            let sym = grid[idx];
            if sym != EMPTY_SYM {
                let f = self.grid_mult_factor[sym as usize];
                if f > 1 {
                    grid_prod *= u128::from(f);
                    grid_bonus_sum += u128::from(f - 1);
                    max_grid_factor = max_grid_factor.max(u64::from(f));
                }
            }
        }
        (grid_prod, grid_bonus_sum, max_grid_factor)
    }

    #[inline]
    fn cell_matches(&self, actual: u16, target: u16) -> bool {
        actual != EMPTY_SYM && self.matches[actual as usize * self.num_syms + target as usize]
    }

    #[inline]
    fn cell_factor(&self, actual: u16, target: u16) -> u64 {
        u64::from(self.match_factor[actual as usize * self.num_syms + target as usize])
    }

    #[inline]
    fn candidate_multiplier(
        &self,
        grid: &[u16; MAX_CELLS],
        mask: u64,
        symbol: u16,
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
    ) -> u64 {
        if !self.has_any_mult {
            return 1;
        }
        match self.stack {
            Stack::Highest => {
                let mut best = max_grid_factor;
                let mut m = mask;
                while m != 0 {
                    let idx = m.trailing_zeros() as usize;
                    m &= m - 1;
                    let f = self.cell_factor(grid[idx], symbol);
                    if f > best {
                        best = f;
                    }
                }
                best
            }
            Stack::AdditiveBonus => {
                let mut total = 1 + grid_bonus_sum;
                let mut m = mask;
                while m != 0 {
                    let idx = m.trailing_zeros() as usize;
                    m &= m - 1;
                    let f = self.cell_factor(grid[idx], symbol);
                    total += u128::from(f - 1);
                }
                total as u64
            }
            Stack::Product => {
                let mut prod = grid_prod;
                let mut m = mask;
                while m != 0 {
                    let idx = m.trailing_zeros() as usize;
                    m &= m - 1;
                    let f = self.cell_factor(grid[idx], symbol);
                    prod *= u128::from(f);
                }
                prod as u64
            }
        }
    }

    #[inline]
    fn eval_rule(
        &self,
        rule: &CompiledRule,
        grid: &[u16; MAX_CELLS],
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
        out: &mut Vec<FastWin>,
    ) {
        match rule {
            CompiledRule::Line(line_rule) => self.eval_line_rule(
                line_rule,
                grid,
                grid_prod,
                grid_bonus_sum,
                max_grid_factor,
                out,
            ),
            CompiledRule::ScatterOrCount(sc_rule) => self.eval_scatter_rule(
                sc_rule,
                grid,
                grid_prod,
                grid_bonus_sum,
                max_grid_factor,
                out,
            ),
            CompiledRule::Ways(ways_rule) => self.eval_ways_rule(
                ways_rule,
                grid,
                grid_prod,
                grid_bonus_sum,
                max_grid_factor,
                out,
            ),
            CompiledRule::PayOnceWays(pay_once_rule) => {
                self.eval_pay_once_ways_rule(pay_once_rule, grid, out)
            }
            CompiledRule::Cluster(cluster_rule) => self.eval_cluster_rule(
                cluster_rule,
                grid,
                grid_prod,
                grid_bonus_sum,
                max_grid_factor,
                out,
            ),
        }
    }

    #[inline]
    fn eval_line_rule(
        &self,
        rule: &CompiledLineRule,
        grid: &[u16; MAX_CELLS],
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
        out: &mut Vec<FastWin>,
    ) {
        let reels = self.dimensions.reels;
        let check_ltr = rule.direction != Direction::RightToLeft;
        let check_rtl = rule.direction != Direction::LeftToRight;

        match rule.within {
            Within::HighestPerPath => {
                for line in &rule.lines {
                    let mut best: Option<(u64, u8, u16, u64)> = None;
                    for dir_rtl in [false, true] {
                        if (!dir_rtl && !check_ltr) || (dir_rtl && !check_rtl) {
                            continue;
                        }
                        let first_cell = if dir_rtl { line[reels - 1] } else { line[0] };
                        let first_sym = grid[first_cell as usize];
                        if first_sym == EMPTY_SYM {
                            continue;
                        }
                        for &target in &rule.first_reel_targets[first_sym as usize] {
                            let mut prefix = 1_usize;
                            let mut mask = 1_u64 << first_cell;
                            let mut prefix_masks = [0_u64; MAX_REELS + 1];
                            prefix_masks[1] = mask;
                            while prefix < reels {
                                let cell = if dir_rtl {
                                    line[reels - 1 - prefix]
                                } else {
                                    line[prefix]
                                };
                                if self.cell_matches(grid[cell as usize], target) {
                                    prefix += 1;
                                    mask |= 1_u64 << cell;
                                    prefix_masks[prefix] = mask;
                                } else {
                                    break;
                                }
                            }
                            for award in &rule.awards_by_sym[target as usize] {
                                if usize::from(award.count) > prefix {
                                    break;
                                }
                                let award_mask = prefix_masks[usize::from(award.count)];
                                let mult = self.candidate_multiplier(
                                    grid,
                                    award_mask,
                                    target,
                                    grid_prod,
                                    grid_bonus_sum,
                                    max_grid_factor,
                                );
                                let amount = award.amount * mult;
                                let better = match best {
                                    None => true,
                                    Some((b_amt, b_cnt, b_sym, _)) => {
                                        (amount, award.count, Reverse(target))
                                            > (b_amt, b_cnt, Reverse(b_sym))
                                    }
                                };
                                if better {
                                    best = Some((amount, award.count, target, award_mask));
                                }
                            }
                        }
                    }
                    if let Some((amount, _, _, mask)) = best {
                        out.push(FastWin { amount, mask });
                    }
                }
            }
            Within::Highest => {
                let mut best: Option<(u64, u8, u16, usize, u64)> = None;
                for (line_idx, line) in rule.lines.iter().enumerate() {
                    for dir_rtl in [false, true] {
                        if (!dir_rtl && !check_ltr) || (dir_rtl && !check_rtl) {
                            continue;
                        }
                        let first_cell = if dir_rtl { line[reels - 1] } else { line[0] };
                        let first_sym = grid[first_cell as usize];
                        if first_sym == EMPTY_SYM {
                            continue;
                        }
                        for &target in &rule.first_reel_targets[first_sym as usize] {
                            let mut prefix = 1_usize;
                            let mut mask = 1_u64 << first_cell;
                            let mut prefix_masks = [0_u64; MAX_REELS + 1];
                            prefix_masks[1] = mask;
                            while prefix < reels {
                                let cell = if dir_rtl {
                                    line[reels - 1 - prefix]
                                } else {
                                    line[prefix]
                                };
                                if self.cell_matches(grid[cell as usize], target) {
                                    prefix += 1;
                                    mask |= 1_u64 << cell;
                                    prefix_masks[prefix] = mask;
                                } else {
                                    break;
                                }
                            }
                            for award in &rule.awards_by_sym[target as usize] {
                                if usize::from(award.count) > prefix {
                                    break;
                                }
                                let award_mask = prefix_masks[usize::from(award.count)];
                                let mult = self.candidate_multiplier(
                                    grid,
                                    award_mask,
                                    target,
                                    grid_prod,
                                    grid_bonus_sum,
                                    max_grid_factor,
                                );
                                let amount = award.amount * mult;
                                let better = match best {
                                    None => true,
                                    Some((b_amt, b_cnt, b_sym, b_line, _)) => {
                                        (amount, award.count, Reverse(target), Reverse(line_idx))
                                            > (b_amt, b_cnt, Reverse(b_sym), Reverse(b_line))
                                    }
                                };
                                if better {
                                    best =
                                        Some((amount, award.count, target, line_idx, award_mask));
                                }
                            }
                        }
                    }
                }
                if let Some((amount, _, _, _, mask)) = best {
                    out.push(FastWin { amount, mask });
                }
            }
            Within::Sum => {
                let mut seen: Vec<(u16, u64, u64)> = Vec::new();
                for line in &rule.lines {
                    seen.clear();
                    for dir_rtl in [false, true] {
                        if (!dir_rtl && !check_ltr) || (dir_rtl && !check_rtl) {
                            continue;
                        }
                        let first_cell = if dir_rtl { line[reels - 1] } else { line[0] };
                        let first_sym = grid[first_cell as usize];
                        if first_sym == EMPTY_SYM {
                            continue;
                        }
                        for &target in &rule.first_reel_targets[first_sym as usize] {
                            let mut prefix = 1_usize;
                            let mut mask = 1_u64 << first_cell;
                            let mut prefix_masks = [0_u64; MAX_REELS + 1];
                            prefix_masks[1] = mask;
                            while prefix < reels {
                                let cell = if dir_rtl {
                                    line[reels - 1 - prefix]
                                } else {
                                    line[prefix]
                                };
                                if self.cell_matches(grid[cell as usize], target) {
                                    prefix += 1;
                                    mask |= 1_u64 << cell;
                                    prefix_masks[prefix] = mask;
                                } else {
                                    break;
                                }
                            }
                            for award in &rule.awards_by_sym[target as usize] {
                                if usize::from(award.count) > prefix {
                                    break;
                                }
                                let award_mask = prefix_masks[usize::from(award.count)];
                                let key = (target, award_mask, award.amount);
                                if check_ltr && check_rtl {
                                    if seen.contains(&key) {
                                        continue;
                                    }
                                    seen.push(key);
                                }
                                let mult = self.candidate_multiplier(
                                    grid,
                                    award_mask,
                                    target,
                                    grid_prod,
                                    grid_bonus_sum,
                                    max_grid_factor,
                                );
                                out.push(FastWin {
                                    amount: award.amount * mult,
                                    mask: award_mask,
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    #[inline]
    fn eval_scatter_rule(
        &self,
        rule: &CompiledScatterRule,
        grid: &[u16; MAX_CELLS],
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
        out: &mut Vec<FastWin>,
    ) {
        let mut highest_best: Option<(u64, u8, u16, u64)> = None;
        for &sym in &rule.symbols {
            let mut pos_list = [0_u8; MAX_CELLS];
            let mut count = 0_usize;
            let mut active = self.active_mask;
            while active != 0 {
                let idx = active.trailing_zeros() as usize;
                active &= active - 1;
                if grid[idx] == sym {
                    pos_list[count] = idx as u8;
                    count += 1;
                }
            }
            if count == 0 {
                continue;
            }
            let mut sym_best: Option<(u64, u8, u64)> = None;
            for &(req, base_amount) in &rule.awards {
                let req_usize = usize::from(req);
                if count == req_usize || (rule.is_scatter && count > req_usize) {
                    let mut mask = 0_u64;
                    for &cell in &pos_list[..req_usize] {
                        mask |= 1_u64 << cell;
                    }
                    let mult = self.candidate_multiplier(
                        grid,
                        mask,
                        sym,
                        grid_prod,
                        grid_bonus_sum,
                        max_grid_factor,
                    );
                    let amount = base_amount * mult;
                    match rule.within {
                        Within::Sum => out.push(FastWin { amount, mask }),
                        Within::HighestPerPath => {
                            if sym_best
                                .is_none_or(|(b_amt, b_cnt, _)| (amount, req) > (b_amt, b_cnt))
                            {
                                sym_best = Some((amount, req, mask));
                            }
                        }
                        Within::Highest => {
                            if highest_best.is_none_or(|(b_amt, b_cnt, b_sym, _)| {
                                (amount, req, Reverse(sym)) > (b_amt, b_cnt, Reverse(b_sym))
                            }) {
                                highest_best = Some((amount, req, sym, mask));
                            }
                        }
                    }
                }
            }
            if rule.within == Within::HighestPerPath
                && let Some((amount, _, mask)) = sym_best
            {
                out.push(FastWin { amount, mask });
            }
        }
        if rule.within == Within::Highest
            && let Some((amount, _, _, mask)) = highest_best
        {
            out.push(FastWin { amount, mask });
        }
    }

    #[inline]
    fn eval_ways_rule(
        &self,
        rule: &CompiledWaysRule,
        grid: &[u16; MAX_CELLS],
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
        out: &mut Vec<FastWin>,
    ) {
        let dims = self.dimensions;
        let mut highest_best: Option<(u64, u8, u16, u64)> = None;
        let mut seen_both: Vec<(u16, u64, u64)> = Vec::new();

        for reel_order in &rule.reel_orders {
            struct Entry {
                sym: u16,
                award: u64,
                span: u8,
                cols: [[u8; 8]; MAX_REELS],
                lens: [u8; MAX_REELS],
                uses_shared_wild: bool,
            }
            let mut entries: Vec<Entry> = Vec::new();

            for (q_idx, &sym) in rule.qualifying.iter().enumerate() {
                let mut cols = [[0_u8; 8]; MAX_REELS];
                let mut lens = [0_u8; MAX_REELS];
                let mut span = 0_usize;
                for (step, &reel) in reel_order.iter().enumerate() {
                    let mut cnt = 0_usize;
                    let base = reel * dims.rows;
                    for row in 0..dims.rows {
                        let cell = base + row;
                        if (self.active_mask & (1_u64 << cell)) != 0
                            && self.cell_matches(grid[cell], sym)
                        {
                            cols[step][cnt] = cell as u8;
                            cnt += 1;
                        }
                    }
                    if cnt == 0 {
                        break;
                    }
                    lens[step] = cnt as u8;
                    span += 1;
                }
                if let Some(&(award_count, award_amount)) = rule
                    .awards
                    .iter()
                    .rev()
                    .find(|&&(cnt, _)| usize::from(cnt) <= span)
                {
                    entries.push(Entry {
                        sym,
                        award: award_amount,
                        span: award_count,
                        cols,
                        lens,
                        uses_shared_wild: rule.uses_shared_wild[q_idx],
                    });
                }
            }

            if rule.within == Within::Highest {
                for entry in &entries {
                    let span = usize::from(entry.span);
                    let mask = self.best_single_way_mask(
                        &entry.cols[..span],
                        &entry.lens[..span],
                        grid,
                        entry.sym,
                        max_grid_factor,
                    );
                    let mult = self.candidate_multiplier(
                        grid,
                        mask,
                        entry.sym,
                        grid_prod,
                        grid_bonus_sum,
                        max_grid_factor,
                    );
                    let amount = entry.award * mult;
                    if highest_best.is_none_or(|(b_amt, b_cnt, b_sym, _)| {
                        (amount, entry.span, Reverse(entry.sym)) > (b_amt, b_cnt, Reverse(b_sym))
                    }) {
                        highest_best = Some((amount, entry.span, entry.sym, mask));
                    }
                }
                continue;
            }

            entries.sort_unstable_by_key(|a| (Reverse(a.award), a.sym));
            let mut claimed_pure_wild_spans = 0_u16;

            for entry in &entries {
                let span = usize::from(entry.span);
                let (mut ways_count, mut mult_sum) = self.ways_dp_fast(
                    &entry.cols[..span],
                    &entry.lens[..span],
                    grid,
                    entry.sym,
                    grid_prod,
                    grid_bonus_sum,
                    max_grid_factor,
                );
                let mut subtract_pure_wild = false;
                if rule.within == Within::HighestPerPath && entry.uses_shared_wild {
                    let mut pw_cols = [[0_u8; 8]; MAX_REELS];
                    let mut pw_lens = [0_u8; MAX_REELS];
                    let mut has_pure_wild = true;
                    for s in 0..span {
                        let mut cnt = 0_usize;
                        for k in 0..usize::from(entry.lens[s]) {
                            let cell = entry.cols[s][k];
                            if rule.shared_wild[grid[cell as usize] as usize] {
                                pw_cols[s][cnt] = cell;
                                cnt += 1;
                            }
                        }
                        if cnt == 0 {
                            has_pure_wild = false;
                            break;
                        }
                        pw_lens[s] = cnt as u8;
                    }
                    let span_bit = 1_u16 << entry.span;
                    if has_pure_wild {
                        if claimed_pure_wild_spans & span_bit != 0 {
                            let (pw_ways, pw_mult) = self.ways_dp_fast(
                                &pw_cols[..span],
                                &pw_lens[..span],
                                grid,
                                entry.sym,
                                grid_prod,
                                grid_bonus_sum,
                                max_grid_factor,
                            );
                            ways_count -= pw_ways;
                            mult_sum -= pw_mult;
                            subtract_pure_wild = true;
                        } else {
                            claimed_pure_wild_spans |= span_bit;
                        }
                    }
                }
                if ways_count == 0 {
                    continue;
                }

                let mut mask = 0_u64;
                if subtract_pure_wild {
                    let mut reel_has_non_wild = [false; MAX_REELS];
                    let mut total_non_wild_reels = 0_usize;
                    for s in 0..span {
                        let has_nw = (0..usize::from(entry.lens[s]))
                            .any(|k| !rule.shared_wild[grid[entry.cols[s][k] as usize] as usize]);
                        reel_has_non_wild[s] = has_nw;
                        total_non_wild_reels += usize::from(has_nw);
                    }
                    for (s, &has_nw) in reel_has_non_wild.iter().enumerate().take(span) {
                        let other_has_nw = total_non_wild_reels > usize::from(has_nw);
                        for k in 0..usize::from(entry.lens[s]) {
                            let cell = entry.cols[s][k];
                            let is_sw = rule.shared_wild[grid[cell as usize] as usize];
                            if !is_sw || other_has_nw {
                                mask |= 1_u64 << cell;
                            }
                        }
                    }
                } else {
                    for s in 0..span {
                        for k in 0..usize::from(entry.lens[s]) {
                            mask |= 1_u64 << entry.cols[s][k];
                        }
                    }
                }

                if rule.dedup_both {
                    let key = (entry.sym, mask, entry.award);
                    if seen_both.contains(&key) {
                        continue;
                    }
                    seen_both.push(key);
                }

                let amount = entry.award * (mult_sum as u64);
                out.push(FastWin { amount, mask });
            }
        }

        if rule.within == Within::Highest
            && let Some((amount, _, _, mask)) = highest_best
        {
            out.push(FastWin { amount, mask });
        }
    }

    #[inline]
    fn eval_cluster_rule(
        &self,
        rule: &CompiledClusterRule,
        grid: &[u16; MAX_CELLS],
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
        out: &mut Vec<FastWin>,
    ) {
        match (rule.within, rule.has_shared_wild) {
            (Within::Sum, _) | (Within::HighestPerPath, false) => {
                self.visit_cluster_wins(
                    rule,
                    grid,
                    grid_prod,
                    grid_bonus_sum,
                    max_grid_factor,
                    |amount, _, _, mask| {
                        out.push(FastWin { amount, mask });
                    },
                );
            }
            (Within::Highest, _) => {
                let mut best: Option<(u64, u8, u16, u64)> = None;
                self.visit_cluster_wins(
                    rule,
                    grid,
                    grid_prod,
                    grid_bonus_sum,
                    max_grid_factor,
                    |amount, size, sym, mask| {
                        if best.is_none_or(|(b_amt, b_size, b_sym, _)| {
                            (amount, size, Reverse(sym)) > (b_amt, b_size, Reverse(b_sym))
                        }) {
                            best = Some((amount, size, sym, mask));
                        }
                    },
                );
                if let Some((amount, _, _, mask)) = best {
                    out.push(FastWin { amount, mask });
                }
            }
            (Within::HighestPerPath, true) => {
                let mut dedup = ClusterMaskDedup::new();
                self.visit_cluster_wins(
                    rule,
                    grid,
                    grid_prod,
                    grid_bonus_sum,
                    max_grid_factor,
                    |amount, _, sym, mask| {
                        dedup.insert(mask, amount, sym);
                    },
                );
                dedup.flush(out);
            }
        }
    }

    #[inline]
    fn visit_cluster_wins(
        &self,
        rule: &CompiledClusterRule,
        grid: &[u16; MAX_CELLS],
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
        mut on_win: impl FnMut(u64, u8, u16, u64),
    ) {
        for &sym in &rule.qualifying {
            let mut sym_mask = 0_u64;
            let mut active = self.active_mask;
            while active != 0 {
                let idx = active.trailing_zeros() as usize;
                active &= active - 1;
                if self.cell_matches(grid[idx], sym) {
                    sym_mask |= 1_u64 << idx;
                }
            }
            let mut rem = sym_mask;
            while (rem.count_ones() as usize) >= rule.min_award_count {
                let seed_bit = rem & rem.wrapping_neg();
                let mut comp = seed_bit;
                let mut frontier = seed_bit;
                rem &= !seed_bit;
                while frontier != 0 {
                    let mut next_frontier = 0_u64;
                    let mut f = frontier;
                    while f != 0 {
                        let idx = f.trailing_zeros() as usize;
                        f &= f - 1;
                        next_frontier |= rule.neighbors[idx];
                    }
                    frontier = next_frontier & rem;
                    comp |= frontier;
                    rem &= !frontier;
                }
                let size = comp.count_ones() as usize;
                let base_amount = rule.award_by_count[size];
                if base_amount == 0 {
                    continue;
                }
                let mult = self.candidate_multiplier(
                    grid,
                    comp,
                    sym,
                    grid_prod,
                    grid_bonus_sum,
                    max_grid_factor,
                );
                on_win(base_amount * mult, size as u8, sym, comp);
            }
        }
    }

    #[inline]
    fn eval_pay_once_ways_rule(
        &self,
        rule: &CompiledPayOnceWaysRule,
        grid: &[u16; MAX_CELLS],
        out: &mut Vec<FastWin>,
    ) {
        let reels = self.dimensions.reels;
        let rows = self.dimensions.rows;
        for &sym in &rule.qualifying {
            let mut span = 0_usize;
            let mut mask = 0_u64;
            for reel in 0..reels {
                let col_base = reel * rows;
                let mut reel_mask = 0_u64;
                for row in 0..rows {
                    let cell = col_base + row;
                    let bit = 1_u64 << cell;
                    if (self.active_mask & bit) != 0 && grid[cell] == sym {
                        reel_mask |= bit;
                    }
                }
                if reel_mask == 0 {
                    break;
                }
                mask |= reel_mask;
                span += 1;
            }
            let amount = rule.award_by_span[span];
            if amount > 0 {
                out.push(FastWin { amount, mask });
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    #[inline]
    fn ways_dp_fast(
        &self,
        cols: &[[u8; 8]],
        lens: &[u8],
        grid: &[u16; MAX_CELLS],
        symbol: u16,
        grid_prod: u128,
        grid_bonus_sum: u128,
        max_grid_factor: u64,
    ) -> (u64, u128) {
        let mut ways_count = 1_u64;
        for &len in lens {
            ways_count *= u64::from(len);
        }
        if !self.has_any_mult {
            return (ways_count, u128::from(ways_count));
        }
        let mult_sum = match self.stack {
            Stack::Product => {
                let mut prod = grid_prod;
                for (col, &len) in cols.iter().zip(lens) {
                    let mut sum = 0_u128;
                    for &cell in &col[..usize::from(len)] {
                        sum += u128::from(self.cell_factor(grid[cell as usize], symbol));
                    }
                    prod *= sum;
                }
                prod
            }
            Stack::AdditiveBonus => {
                let mut total = u128::from(ways_count) * (1 + grid_bonus_sum);
                for (col, &len) in cols.iter().zip(lens) {
                    let other_ways = ways_count / u64::from(len);
                    let mut bonus_sum = 0_u128;
                    for &cell in &col[..usize::from(len)] {
                        bonus_sum += u128::from(self.cell_factor(grid[cell as usize], symbol) - 1);
                    }
                    total += u128::from(other_ways) * bonus_sum;
                }
                total
            }
            Stack::Highest => {
                let mut dp = [0_u64; 17];
                dp[1] = 1;
                for (col, &len) in cols.iter().zip(lens) {
                    let mut next = [0_u64; 17];
                    for &cell in &col[..usize::from(len)] {
                        let f = self.cell_factor(grid[cell as usize], symbol) as usize;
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

    #[inline]
    fn best_single_way_mask(
        &self,
        cols: &[[u8; 8]],
        lens: &[u8],
        grid: &[u16; MAX_CELLS],
        symbol: u16,
        max_grid_factor: u64,
    ) -> u64 {
        let mut mask = 0_u64;
        if !self.has_any_mult {
            for col in cols {
                mask |= 1_u64 << col[0];
            }
            return mask;
        }
        match self.stack {
            Stack::Product | Stack::AdditiveBonus => {
                for (col, &len) in cols.iter().zip(lens) {
                    let mut best_cell = col[0];
                    let mut best_f = self.cell_factor(grid[best_cell as usize], symbol);
                    for &cell in &col[1..usize::from(len)] {
                        let f = self.cell_factor(grid[cell as usize], symbol);
                        if f > best_f {
                            best_f = f;
                            best_cell = cell;
                        }
                    }
                    mask |= 1_u64 << best_cell;
                }
            }
            Stack::Highest => {
                let span = cols.len();
                let mut reel_max = [1_u64; MAX_REELS];
                let mut global_max = max_grid_factor;
                for i in 0..span {
                    let mut m = 1_u64;
                    for &cell in &cols[i][..usize::from(lens[i])] {
                        let f = self.cell_factor(grid[cell as usize], symbol);
                        if f > m {
                            m = f;
                        }
                    }
                    reel_max[i] = m;
                    if m > global_max {
                        global_max = m;
                    }
                }
                let mut suffix_max = [0_u64; MAX_REELS];
                for i in (0..span.saturating_sub(1)).rev() {
                    suffix_max[i] = suffix_max[i + 1].max(reel_max[i + 1]);
                }
                let mut achieved = max_grid_factor >= global_max;
                for i in 0..span {
                    let chosen = if achieved || suffix_max[i] >= global_max {
                        cols[i][0]
                    } else {
                        let mut found = cols[i][0];
                        for &cell in &cols[i][..usize::from(lens[i])] {
                            if self.cell_factor(grid[cell as usize], symbol) >= global_max {
                                found = cell;
                                break;
                            }
                        }
                        found
                    };
                    if self.cell_factor(grid[chosen as usize], symbol) >= global_max {
                        achieved = true;
                    }
                    mask |= 1_u64 << chosen;
                }
            }
        }
        mask
    }
}

fn compile_line_rule(
    win_rules: &WinRules,
    rule: &Rule,
    awards: &[Award],
    line_cells: &[[u8; MAX_REELS]],
    sym_to_id: &HashMap<&str, u16>,
    num_syms: usize,
    matches: &[bool],
) -> CompiledLineRule {
    let mut awards_by_sym: Vec<Vec<FastLineAward>> = vec![Vec::new(); num_syms];
    for award in awards {
        if line_qualifies(rule, &award.symbol_id, award.count)
            && win_rules.own_pay(&award.symbol_id)
            && let Some(&sym_id) = sym_to_id.get(award.symbol_id.as_str())
        {
            awards_by_sym[sym_id as usize].push(FastLineAward {
                count: award.count as u8,
                amount: award.amount.0,
            });
        }
    }
    for list in &mut awards_by_sym {
        list.sort_unstable_by_key(|a| a.count);
    }

    let mut first_reel_targets = vec![Vec::new(); num_syms];
    for actual in 0..num_syms {
        for (target, list) in awards_by_sym.iter().enumerate() {
            if !list.is_empty() && matches[actual * num_syms + target] {
                first_reel_targets[actual].push(target as u16);
            }
        }
    }

    CompiledLineRule {
        direction: rule.direction,
        within: rule.within,
        lines: line_cells.to_vec(),
        awards_by_sym,
        first_reel_targets,
    }
}

fn compile_scatter_rule(
    win_rules: &WinRules,
    rule: &Rule,
    sym_to_id: &HashMap<&str, u16>,
) -> CompiledScatterRule {
    let mut symbols: Vec<u16> = rule
        .symbols
        .iter()
        .filter(|sym| win_rules.own_pay(sym))
        .filter_map(|sym| sym_to_id.get(sym.as_str()).copied())
        .collect();
    symbols.sort_unstable();
    let awards = rule
        .awards
        .iter()
        .map(|a| (a.count as u8, a.amount.0))
        .collect();
    CompiledScatterRule {
        is_scatter: rule.kind == Kind::Scatter,
        within: rule.within,
        symbols,
        awards,
    }
}

fn compile_pay_once_ways_rule(
    rule: &Rule,
    sym_to_id: &HashMap<&str, u16>,
) -> CompiledPayOnceWaysRule {
    let mut qualifying: Vec<u16> = rule
        .symbols
        .iter()
        .filter_map(|sym| sym_to_id.get(sym.as_str()).copied())
        .collect();
    qualifying.sort_unstable();
    let mut award_by_span = [0_u64; MAX_REELS + 1];
    for award in &rule.awards {
        if award.count <= MAX_REELS {
            award_by_span[award.count] = award.amount.0;
        }
    }
    CompiledPayOnceWaysRule {
        qualifying,
        award_by_span,
    }
}

fn compile_ways_rule(
    win_rules: &WinRules,
    rule: &Rule,
    dimensions: GridDimensions,
    sym_to_id: &HashMap<&str, u16>,
    num_syms: usize,
) -> CompiledWaysRule {
    let qualifying_strs: Vec<&String> = rule
        .symbols
        .iter()
        .filter(|sym| win_rules.own_pay(sym))
        .collect();
    let mut qualifying: Vec<u16> = qualifying_strs
        .iter()
        .filter_map(|sym| sym_to_id.get(sym.as_str()).copied())
        .collect();
    qualifying.sort_unstable();

    let mut shared_wild = vec![false; num_syms];
    if rule.within == Within::HighestPerPath {
        for wild in &win_rules.wilds {
            let count = qualifying_strs
                .iter()
                .filter(|sym| !wild.excludes.iter().any(|ex| ex == **sym))
                .count();
            if count >= 2
                && let Some(&w_id) = sym_to_id.get(wild.symbol_id.as_str())
            {
                shared_wild[w_id as usize] = true;
            }
        }
    }

    let uses_shared_wild: Vec<bool> = qualifying
        .iter()
        .map(|&q_id| {
            win_rules.wilds.iter().any(|wild| {
                sym_to_id
                    .get(wild.symbol_id.as_str())
                    .is_some_and(|&w_id| shared_wild[w_id as usize])
                    && qualifying_strs
                        .iter()
                        .find(|s| sym_to_id.get(s.as_str()) == Some(&q_id))
                        .is_some_and(|s| !wild.excludes.iter().any(|ex| ex == *s))
            })
        })
        .collect();

    let reel_orders = directions(rule.direction)
        .map(|dir| reels_for(dimensions.reels, dir))
        .collect();

    CompiledWaysRule {
        within: rule.within,
        qualifying,
        awards: rule
            .awards
            .iter()
            .map(|a| (a.count as u8, a.amount.0))
            .collect(),
        shared_wild,
        uses_shared_wild,
        reel_orders,
        dedup_both: rule.direction == Direction::Both,
    }
}

struct ClusterMaskDedup {
    inline: [(u64, u64, u16); 64],
    len: usize,
    spill: Option<Vec<(u64, u64, u16)>>,
}

impl ClusterMaskDedup {
    #[inline]
    fn new() -> Self {
        Self {
            inline: [(0, 0, 0); 64],
            len: 0,
            spill: None,
        }
    }

    #[inline]
    fn insert(&mut self, mask: u64, amount: u64, sym: u16) {
        if let Some(vec) = &mut self.spill {
            if let Some(entry) = vec.iter_mut().find(|e| e.0 == mask) {
                if (amount, Reverse(sym)) > (entry.1, Reverse(entry.2)) {
                    entry.1 = amount;
                    entry.2 = sym;
                }
            } else {
                vec.push((mask, amount, sym));
            }
            return;
        }
        if let Some(entry) = self.inline[..self.len].iter_mut().find(|e| e.0 == mask) {
            if (amount, Reverse(sym)) > (entry.1, Reverse(entry.2)) {
                entry.1 = amount;
                entry.2 = sym;
            }
        } else if self.len < self.inline.len() {
            self.inline[self.len] = (mask, amount, sym);
            self.len += 1;
        } else {
            let mut vec = Vec::with_capacity(self.inline.len() * 2);
            vec.extend_from_slice(&self.inline);
            vec.push((mask, amount, sym));
            self.spill = Some(vec);
        }
    }

    #[inline]
    fn flush(self, out: &mut Vec<FastWin>) {
        if let Some(vec) = self.spill {
            for (mask, amount, _) in vec {
                out.push(FastWin { amount, mask });
            }
        } else {
            for &(mask, amount, _) in &self.inline[..self.len] {
                out.push(FastWin { amount, mask });
            }
        }
    }
}

fn compile_cluster_rule(
    win_rules: &WinRules,
    rule: &Rule,
    dimensions: GridDimensions,
    active_mask: u64,
    sym_to_id: &HashMap<&str, u16>,
    num_syms: usize,
    matches: &[bool],
) -> CompiledClusterRule {
    let mut qualifying: Vec<u16> = rule
        .symbols
        .iter()
        .filter(|sym| win_rules.own_pay(sym))
        .filter_map(|sym| sym_to_id.get(sym.as_str()).copied())
        .collect();
    qualifying.sort_unstable();

    let mut award_by_count = [0_u64; MAX_CELLS + 1];
    let mut min_award_count = MAX_CELLS + 1;
    for award in &rule.awards {
        award_by_count[award.count] = award.amount.0;
        min_award_count = min_award_count.min(award.count);
    }

    let mut neighbors = [0_u64; MAX_CELLS];
    let adjacency = rule.adjacency.expect("validated cluster adjacency");
    for r1 in 0..dimensions.reels {
        for c1 in 0..dimensions.rows {
            let idx1 = r1 * dimensions.rows + c1;
            if active_mask & (1_u64 << idx1) == 0 {
                continue;
            }
            let mut mask = 0_u64;
            for r2 in r1.saturating_sub(1)..=(r1 + 1).min(dimensions.reels - 1) {
                for c2 in c1.saturating_sub(1)..=(c1 + 1).min(dimensions.rows - 1) {
                    let dx = r1.abs_diff(r2);
                    let dy = c1.abs_diff(c2);
                    let adjacent = match adjacency {
                        Adjacency::Orthogonal => dx + dy == 1,
                        Adjacency::Diagonal => dx.max(dy) == 1,
                    };
                    if adjacent {
                        mask |= 1_u64 << (r2 * dimensions.rows + c2);
                    }
                }
            }
            neighbors[idx1] = mask & active_mask;
        }
    }

    let has_shared_wild = rule.within == Within::HighestPerPath
        && win_rules.wilds.iter().any(|wild| {
            sym_to_id.get(wild.symbol_id.as_str()).is_some_and(|&w_id| {
                let w = w_id as usize;
                qualifying
                    .iter()
                    .filter(|&&q_id| matches[w * num_syms + q_id as usize])
                    .count()
                    >= 2
            })
        });

    CompiledClusterRule {
        within: rule.within,
        qualifying,
        min_award_count,
        award_by_count,
        neighbors,
        has_shared_wild,
    }
}
