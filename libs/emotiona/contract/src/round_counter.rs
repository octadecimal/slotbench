//! Exact state-conditioned analysis and fast evaluation for bounded counters across paid rounds.
//!
//! When `gridEffects.roundCounter` is enabled on a cyclic `v8` base game without features or
//! repeats, every paid round carries a bounded counter in `0..threshold` (`0..=6`):
//! - Count visible active markers `m` on the initial revealed grid once.
//! - If `entry + m < threshold`: save `exit = entry + m`, evaluate the unconverted grid.
//! - If `entry + m >= threshold`: reset `exit = 0` (discarding excess), convert every active
//!   marker to `wildSymbolId` via Mystery (zero RNG draws), and evaluate the converted grid.

use std::collections::{BTreeMap, VecDeque};

use num_bigint::{BigInt, BigUint};
use num_rational::Ratio;
use num_traits::{One, Signed, Zero};
use serde::Serialize;

use crate::{
    Amount, Share,
    composed::{self, BASE_WAGER, MAX_CELLS, MAX_REELS},
    maximum_return::{FastRoundOutcome, RoundAward},
    resolution::ResolvedSnapshot,
    round::{RoundCounterState, RoundError},
    stream::{DrawStream, Seed},
    win_rules::fast::{EMPTY_SYM, FastWin},
};

pub use crate::grid_effects::{
    MAX_ROUND_COUNTER_COMBINATIONS, MAX_ROUND_COUNTER_PATH_CHECKS, ROUND_COUNTER_ACTION_ID,
    ROUND_COUNTER_THRESHOLD, RoundCounterConfig,
};

/// Complete exact enumeration and Markov stationary analysis for a round-counter snapshot.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoundCounterAnalysis {
    pub marker_symbol_id: String,
    pub wild_symbol_id: String,
    pub threshold: u32,
    pub total_combinations: u64,
    pub max_combined_award: Amount,
    pub period: u32,
    pub reachable_states: Vec<u32>,
    pub stationary_weights: Vec<Share>,
    pub transitions: Vec<Vec<Share>>,
    pub transition_counts: Vec<Vec<u64>>,
    pub state_mean_returns: Vec<Share>,
    pub state_hit_rates: Vec<Share>,
    pub state_conversion_rates: Vec<Share>,
    pub stationary_rtp: Share,
    pub stationary_hit_rate: Share,
    pub stationary_conversion_rate: Share,
    pub stationary_payouts: BTreeMap<Amount, Share>,
    #[serde(skip)]
    pub groups: Vec<BTreeMap<(u32, Amount), u64>>,
}

impl RoundCounterAnalysis {
    /// Validate that `cap` is a positive whole wager multiple covering the largest combined award.
    pub fn validate_cap(&self, cap: Option<Amount>) -> Result<Amount, RoundError> {
        let Some(cap) = cap else {
            return Err(RoundError::InvalidRules);
        };
        if cap.0 == 0 || cap.0 % BASE_WAGER.0 != 0 || cap < self.max_combined_award {
            return Err(RoundError::InvalidRules);
        }
        Ok(cap)
    }

    /// Exact rational probability of group `(exit, payout)` given `entry`.
    pub fn group_probability(&self, entry: u32, exit: u32, payout: Amount) -> Option<Share> {
        let count = *self.groups.get(entry as usize)?.get(&(exit, payout))?;
        Share::new(count, self.total_combinations)
    }

    /// All positive `(exit, payout) -> (count, exact_mass)` groups for a given `entry` state.
    pub fn positive_groups(&self, entry: u32) -> Vec<(u32, Amount, u64, Share)> {
        let Some(map) = self.groups.get(entry as usize) else {
            return Vec::new();
        };
        map.iter()
            .filter(|&(_, &count)| count > 0)
            .map(|(&(exit, payout), &count)| {
                (
                    exit,
                    payout,
                    count,
                    Share::new(count, self.total_combinations)
                        .expect("total_combinations is positive"),
                )
            })
            .collect()
    }
}

/// Exact single-pass stop enumeration and Markov stationary analysis for a round-counter snapshot.
pub fn enumerate_round_counter(
    snapshot: &ResolvedSnapshot,
) -> Result<RoundCounterAnalysis, &'static str> {
    let composed = snapshot
        .composed()
        .ok_or("roundCounter requires Evaluator 8 composed math")?;
    enumerate_resolved(composed)
}

pub(crate) fn enumerate_resolved(
    resolved: &composed::Resolved,
) -> Result<RoundCounterAnalysis, &'static str> {
    let rc = resolved
        .round_counter()
        .ok_or("snapshot does not configure roundCounter")?;
    let threshold = rc.threshold as usize;
    let fast = resolved.fast();
    let (strips, _) = fast
        .base_cyclic_strips()
        .ok_or("roundCounter requires cyclic strips")?;
    let marker_sym = fast
        .symbol_id(&rc.marker_symbol_id)
        .ok_or("unknown roundCounter marker symbol")?;
    let wild_sym = fast
        .symbol_id(&rc.wild_symbol_id)
        .ok_or("unknown roundCounter wild symbol")?;
    let dims = fast.dimensions();
    let active_mask = fast.active_mask();
    let inactive_mask = fast.inactive_mask();

    let mut total_combinations = 1_u64;
    for strip in strips {
        total_combinations = total_combinations
            .checked_mul(strip.len() as u64)
            .ok_or("roundCounter combinations overflow")?;
    }

    let mut transition_counts = vec![vec![0_u64; threshold]; threshold];
    let mut conversion_counts = vec![0_u64; threshold];
    let mut state_return_sums = vec![0_u128; threshold];
    let mut state_hit_counts = vec![0_u64; threshold];
    let mut groups: Vec<BTreeMap<(u32, Amount), u64>> = vec![BTreeMap::new(); threshold];
    let mut max_combined_award = 0_u64;

    let mut stops = [0_usize; MAX_REELS];
    let mut grid = [EMPTY_SYM; MAX_CELLS];
    let mut scratch_wins: Vec<FastWin> = Vec::with_capacity(32);

    loop {
        // Fill grid once per stop combination.
        let mut visible_markers = 0_usize;
        for (reel, strip) in strips.iter().enumerate() {
            let stop = stops[reel];
            let len = strip.len();
            let col_base = reel * dims.rows;
            for row in 0..dims.rows {
                let cell = col_base + row;
                let bit = 1_u64 << cell;
                if inactive_mask & bit != 0 {
                    grid[cell] = EMPTY_SYM;
                } else {
                    let sym = strip[(stop + row) % len];
                    grid[cell] = sym;
                    if sym == marker_sym {
                        visible_markers += 1;
                    }
                }
            }
        }

        // Score unconverted branch ONCE per reveal (only needed when at least one entry stays below threshold).
        let plain_payout = if visible_markers < threshold {
            fast.evaluate_base_grid(resolved, &grid, &mut scratch_wins)?
        } else {
            0
        };

        // Score converted branch ONCE per reveal (only needed when visible_markers > 0).
        let conv_payout = if visible_markers > 0 {
            let mut conv_grid = grid;
            let mut mask = active_mask;
            while mask != 0 {
                let cell = mask.trailing_zeros() as usize;
                mask &= mask - 1;
                if conv_grid[cell] == marker_sym {
                    conv_grid[cell] = wild_sym;
                }
            }
            fast.evaluate_base_grid(resolved, &conv_grid, &mut scratch_wins)?
        } else {
            plain_payout
        };

        // Accumulate transition counts and (exit, payout) groups for every entry state 0..threshold.
        for entry in 0..threshold {
            let converted = entry + visible_markers >= threshold;
            let (exit, payout) = if converted {
                conversion_counts[entry] = conversion_counts[entry]
                    .checked_add(1)
                    .ok_or("roundCounter conversion count overflow")?;
                (0_usize, conv_payout)
            } else {
                (entry + visible_markers, plain_payout)
            };
            if payout > max_combined_award {
                max_combined_award = payout;
            }
            transition_counts[entry][exit] = transition_counts[entry][exit]
                .checked_add(1)
                .ok_or("roundCounter transition count overflow")?;
            let group_count = groups[entry]
                .entry((exit as u32, Amount(payout)))
                .or_default();
            *group_count = group_count
                .checked_add(1)
                .ok_or("roundCounter group count overflow")?;
            state_return_sums[entry] = state_return_sums[entry]
                .checked_add(u128::from(payout))
                .ok_or("roundCounter aggregate payout overflow")?;
            if payout > 0 {
                state_hit_counts[entry] = state_hit_counts[entry]
                    .checked_add(1)
                    .ok_or("roundCounter hit count overflow")?;
            }
        }

        // Advance odometer.
        let mut carry = true;
        for reel in (0..dims.reels).rev() {
            stops[reel] += 1;
            if stops[reel] < strips[reel].len() {
                carry = false;
                break;
            }
            stops[reel] = 0;
        }
        if carry {
            break;
        }
    }

    // Build exact transition probabilities and verify unit row sums.
    let mut transitions = vec![Vec::with_capacity(threshold); threshold];
    for entry in 0..threshold {
        let row_count: u64 = transition_counts[entry].iter().sum();
        if row_count != total_combinations {
            return Err("roundCounter transition row sum mismatch");
        }
        for &count in &transition_counts[entry] {
            transitions[entry].push(
                Share::new(count, total_combinations).ok_or("invalid transition denominator")?,
            );
        }
    }

    // Reachable states from 0 (and verify conversion is reachable).
    let mut visited = vec![false; threshold];
    let mut depth = vec![0_u32; threshold];
    let mut queue = VecDeque::new();
    visited[0] = true;
    queue.push_back(0_usize);
    while let Some(u) = queue.pop_front() {
        for v in 0..threshold {
            if transition_counts[u][v] > 0 && !visited[v] {
                visited[v] = true;
                depth[v] = depth[u] + 1;
                queue.push_back(v);
            }
        }
    }
    let reachable: Vec<usize> = (0..threshold).filter(|&s| visited[s]).collect();
    if !reachable.iter().any(|&s| conversion_counts[s] > 0) {
        return Err("roundCounter threshold 7 is unreachable from zero");
    }

    // Because every conversion resets to 0 and positive marker count is reachable from 0,
    // every state in `reachable` can return to 0, forming a single finite irreducible recurrent class.
    // Compute exact period d = gcd { |depth[u] + 1 - depth[v]| : u, v in reachable, P[u][v] > 0 }.
    let mut period = 0_u32;
    for &u in &reachable {
        for &v in &reachable {
            if transition_counts[u][v] > 0 {
                let lhs = depth[u] + 1;
                let diff = lhs.abs_diff(depth[v]);
                period = gcd_u32(period, diff);
            }
        }
    }
    if period == 0 {
        period = 1;
    }

    // Solve exact rational stationary distribution pi^T P = pi^T, sum(pi) = 1 on `reachable`.
    let stationary_weights = solve_stationary_weights(
        threshold,
        &reachable,
        &transition_counts,
        total_combinations,
    )?;

    // Exact per-state mean return (in wager multiples), hit rate, and conversion rate.
    let mut state_mean_returns = Vec::with_capacity(threshold);
    let mut state_hit_rates = Vec::with_capacity(threshold);
    let mut state_conversion_rates = Vec::with_capacity(threshold);
    let wager_denom = BigUint::from(total_combinations) * BigUint::from(BASE_WAGER.0);
    for s in 0..threshold {
        state_mean_returns.push(
            Share::from_biguint(BigUint::from(state_return_sums[s]), wager_denom.clone())
                .ok_or("invalid mean return ratio")?,
        );
        state_hit_rates.push(
            Share::new(state_hit_counts[s], total_combinations).ok_or("invalid hit rate ratio")?,
        );
        state_conversion_rates.push(
            Share::new(conversion_counts[s], total_combinations)
                .ok_or("invalid conversion rate ratio")?,
        );
    }

    let mut stationary_rtp = Share::zero();
    let mut stationary_hit_rate = Share::zero();
    let mut stationary_conversion_rate = Share::zero();
    let mut stationary_payouts: BTreeMap<Amount, Share> = BTreeMap::new();

    for &s in &reachable {
        let pi = &stationary_weights[s];
        stationary_rtp = &stationary_rtp + &(pi * &state_mean_returns[s]);
        stationary_hit_rate = &stationary_hit_rate + &(pi * &state_hit_rates[s]);
        stationary_conversion_rate =
            &stationary_conversion_rate + &(pi * &state_conversion_rates[s]);
        for (&(_, payout), &count) in &groups[s] {
            if count == 0 {
                continue;
            }
            let cond = Share::new(count, total_combinations).ok_or("invalid group mass")?;
            let contrib = pi * &cond;
            let entry = stationary_payouts.entry(payout).or_insert_with(Share::zero);
            *entry = &*entry + &contrib;
        }
    }

    Ok(RoundCounterAnalysis {
        marker_symbol_id: rc.marker_symbol_id.clone(),
        wild_symbol_id: rc.wild_symbol_id.clone(),
        threshold: rc.threshold,
        total_combinations,
        max_combined_award: Amount(max_combined_award),
        period,
        reachable_states: reachable.into_iter().map(|s| s as u32).collect(),
        stationary_weights,
        transitions,
        transition_counts,
        state_mean_returns,
        state_hit_rates,
        state_conversion_rates,
        stationary_rtp,
        stationary_hit_rate,
        stationary_conversion_rate,
        stationary_payouts,
        groups,
    })
}

fn gcd_u32(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        (a, b) = (b, a % b);
    }
    a
}

fn solve_stationary_weights(
    threshold: usize,
    reachable: &[usize],
    transition_counts: &[Vec<u64>],
    total_combinations: u64,
) -> Result<Vec<Share>, &'static str> {
    let k = reachable.len();
    if k == 0 {
        return Err("no reachable roundCounter states");
    }
    if k == 1 {
        let mut weights = vec![Share::zero(); threshold];
        weights[reachable[0]] = Share::new(1, 1).expect("1/1");
        return Ok(weights);
    }

    let n = BigInt::from(total_combinations);
    let zero = Ratio::<BigInt>::zero();
    let one = Ratio::<BigInt>::one();

    // Augmented matrix M of size k x (k + 1):
    // Rows 0..k-1: sum_c (P[r_c][r_row] - delta(c, row)) * pi_c = 0
    // Row k-1:     sum_c 1 * pi_c = 1
    let mut mat = vec![vec![zero.clone(); k + 1]; k];
    for row in 0..(k - 1) {
        let target_state = reachable[row];
        for col in 0..k {
            let from_state = reachable[col];
            let mut coeff = Ratio::new(
                BigInt::from(transition_counts[from_state][target_state]),
                n.clone(),
            );
            if col == row {
                coeff -= &one;
            }
            mat[row][col] = coeff;
        }
    }
    for entry in mat[k - 1].iter_mut().take(k) {
        *entry = one.clone();
    }
    mat[k - 1][k] = one.clone();

    // Exact Gauss-Jordan elimination over Q.
    for col in 0..k {
        let pivot = (col..k)
            .find(|&row| !mat[row][col].is_zero())
            .ok_or("singular roundCounter stationary system")?;
        if pivot != col {
            mat.swap(col, pivot);
        }
        let pivot_val = mat[col][col].clone();
        for entry in &mut mat[col][col..=k] {
            *entry = &*entry / &pivot_val;
        }
        let pivot_row = mat[col][col..=k].to_vec();
        for (row_idx, row) in mat.iter_mut().enumerate() {
            if row_idx == col || row[col].is_zero() {
                continue;
            }
            let factor = row[col].clone();
            for (entry, pivot_entry) in row[col..=k].iter_mut().zip(&pivot_row) {
                let delta = &factor * pivot_entry;
                *entry = &*entry - &delta;
            }
        }
    }

    let mut weights = vec![Share::zero(); threshold];
    let mut sum = Share::zero();
    for (idx, &state) in reachable.iter().enumerate() {
        let val = &mat[idx][k];
        if !val.is_positive() {
            return Err("non-positive stationary weight on recurrent class");
        }
        let numer = val
            .numer()
            .to_biguint()
            .ok_or("invalid stationary numerator")?;
        let denom = val
            .denom()
            .to_biguint()
            .ok_or("invalid stationary denominator")?;
        let share = Share::from_biguint(numer, denom).ok_or("invalid stationary share")?;
        sum = &sum + &share;
        weights[state] = share;
    }
    if sum != Share::new(1, 1).expect("1/1") {
        return Err("stationary weights do not sum to 1");
    }
    Ok(weights)
}

/// Fast ledger-free evaluator for a single stateful round-counter spin, matching
/// `play_resolved_round_with_counter` bit-for-bit on payouts, state transition, and RNG draws.
pub fn fast_outcome_with_counter(
    snapshot: &ResolvedSnapshot,
    seed: Seed,
    cap: Amount,
    entry_counter: u32,
) -> Result<(FastRoundOutcome, RoundCounterState, u64), RoundError> {
    let resolved = snapshot
        .composed()
        .ok_or(RoundError::UnsupportedEvaluatorVersion)?;
    let rc = resolved.round_counter().ok_or(RoundError::InvalidState)?;
    if entry_counter >= rc.threshold {
        return Err(RoundError::InvalidState);
    }
    let analysis = resolved
        .try_round_counter_analysis()
        .map_err(|_| RoundError::InvalidRules)?
        .ok_or(RoundError::InvalidState)?;
    analysis.validate_cap(Some(cap))?;

    let fast = resolved.fast();
    let (strips, bounds) = fast.base_cyclic_strips().ok_or(RoundError::Evaluation(
        "roundCounter requires cyclic strips",
    ))?;
    let marker_sym = fast
        .symbol_id(&rc.marker_symbol_id)
        .ok_or(RoundError::Evaluation("unknown roundCounter marker symbol"))?;
    let wild_sym = fast
        .symbol_id(&rc.wild_symbol_id)
        .ok_or(RoundError::Evaluation("unknown roundCounter wild symbol"))?;

    let dims = fast.dimensions();
    let active_mask = fast.active_mask();
    let inactive_mask = fast.inactive_mask();

    let mut stream =
        DrawStream::new(snapshot.stream_version(), seed).map_err(RoundError::Stream)?;
    let mut stops = [0_usize; MAX_REELS];
    let mut draws = 0_u64;
    for (reel, &bound) in bounds.iter().enumerate() {
        stops[reel] = stream.draw(bound).map_err(RoundError::Stream)?.value as usize;
        draws += 1;
    }

    let mut grid = [EMPTY_SYM; MAX_CELLS];
    let mut visible = 0_u32;
    for (reel, strip) in strips.iter().enumerate() {
        let stop = stops[reel];
        let len = strip.len();
        let col_base = reel * dims.rows;
        for row in 0..dims.rows {
            let cell = col_base + row;
            let bit = 1_u64 << cell;
            if inactive_mask & bit != 0 {
                grid[cell] = EMPTY_SYM;
            } else {
                let sym = strip[(stop + row) % len];
                grid[cell] = sym;
                if sym == marker_sym {
                    visible += 1;
                }
            }
        }
    }

    let converted = entry_counter.saturating_add(visible) >= rc.threshold;
    let exit = if converted {
        0
    } else {
        entry_counter + visible
    };
    if converted {
        let mut mask = active_mask;
        while mask != 0 {
            let cell = mask.trailing_zeros() as usize;
            mask &= mask - 1;
            if grid[cell] == marker_sym {
                grid[cell] = wild_sym;
            }
        }
    }

    let mut scratch_wins: Vec<FastWin> = Vec::with_capacity(16);
    let payout = fast
        .evaluate_base_grid(resolved, &grid, &mut scratch_wins)
        .map_err(RoundError::Evaluation)?;
    let award = RoundAward(u128::from(payout));
    Ok((
        FastRoundOutcome {
            raw_award: award,
            credited_award: award,
            pool_eligible: true,
        },
        RoundCounterState {
            entry: entry_counter,
            visible,
            exit,
            converted,
        },
        draws,
    ))
}
