//! The tests of this package, built as one program: each program links its own copy of
//! the code it uses. Declare each new file here. CI fails for a file that is missing.

mod chat;
mod chat_new_games;
mod composed_conversion;
mod composed_drops;
mod composed_engine;
mod composed_hold_spin;
mod composed_optimization;
mod composed_wager_modes;
mod composed_wire;
mod compute_pool;
mod cyclic_lines;
mod free_spins;
mod genetic_optimization;
mod grid_effects;
mod independent_lines;
mod lines;
mod lines_feasibility;
mod lines_generation;
mod lines_optimization;
mod modes;
mod natural_base_lines;
mod parallel_discovery;
mod parallel_optimizer;
mod rebalanced_games;
mod resolution;
mod round_counter;
mod seeded_round;
mod showcase_starters;
mod topology;
mod wager_modes_feasibility_generation;
mod wager_modes_optimization;
mod win_rules;
