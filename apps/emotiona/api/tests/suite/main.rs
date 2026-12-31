//! The tests of this package, built as one program: each program links its own copy of
//! the code it uses. Declare each new file here. CI fails for a file that is missing.

#[path = "../common/mod.rs"]
mod common;

mod accounts;
mod admin;
mod admin_ops;
mod auth;
mod changelog;
mod chat;
mod chat_openrouter;
mod chat_worker;
mod composed_v8;
mod compute_pool;
mod connect;
mod cross_model_compare;
mod export;
mod feature_test;
mod game_assets;
mod games;
mod generation_jobs;
mod lines_feasibility;
mod lines_scenario;
mod par_sheet;
mod playtest;
mod reels;
mod replay;
mod round_counter;
mod service;
mod serving;
mod symbols;
mod visual_kit_export;
mod wager_modes;
