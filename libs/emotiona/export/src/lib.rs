//! Bounded readers for Studio consumer archives.

mod archive;
pub mod par_sheet;
mod playback;
pub mod round_counter;
mod run;
pub mod visual_kit;
mod wire;

pub use par_sheet::{
    ParSheet, ParSheetError, ParSheetMetadata, ParSheetOptions, ParSheetProvenance, ParSheetScope,
    render_csv, render_html, render_markdown, write_csv, write_html, write_markdown,
};
pub use round_counter::{
    MAX_SEARCH_PER_STATE, ROUND_COUNTER_ARCHIVE_VERSION, RoundCounterGroupSpec,
    RoundCounterPackage, RoundCounterPackageSettings, RoundCounterPoolRound, RoundCounterStateSpec,
    RoundCounterStateTable, encode_round_counter_package, encode_round_counter_run,
    read_round_counter_package,
};
pub use run::{
    EventCapability, Kind, Origin, OversizedRound, RunPackage, RunPoolRound, SeedShortfall,
    Supplements, VISUAL_KIT_VERSION, VerifiedVisualKit, check_run_eligibility, encode_run_package,
    encode_run_package_with_supplements, encode_run_package_with_visual_kit,
    find_oversized_retained_rounds, max_record_bytes, read_run_package, read_run_package_with_pool,
    required_event_capabilities,
};
pub use wire::{PoolRound, Provenance};

use emotiona_contract::{Round, Snapshot};
use std::collections::{BTreeMap, HashSet};
use std::io::{self, BufReader, Read};
use wire::{FILES, File, FileEvidence, MANIFEST, MAX_ROUNDS, Manifest, Targets};

#[derive(Debug)]
pub struct Package {
    pub provenance: Provenance,
    pub snapshot: Snapshot,
    pub pool: Vec<PoolRound>,
    pub payout_weights: BTreeMap<u64, u64>,
    pub total_weight: u64,
    pub hit_weight: u64,
    /// Sum of weight times gross return in millionths of the original wager.
    pub weighted_return: u128,
    pub event_count: u64,
    pub round: Option<Round>,
}

/// Validate the entire archive and optionally return one round for playback.
/// The selected round is only returned after all records and digests pass.
pub fn read_package(mut archive: impl Read, round_id: Option<&str>) -> io::Result<Package> {
    let mut entry = archive::entry(&mut archive, MANIFEST.path, MANIFEST.limit)?;
    let manifest: Manifest = json_entry(&mut entry)?;
    entry.finish(None)?;
    manifest.validate()?;

    let mut entry = listed_entry(&mut archive, &FILES[0], &manifest.files[0])?;
    let snapshot: Snapshot = json_entry(&mut entry)?;
    entry.finish(Some(&manifest.files[0].sha256))?;
    manifest.validate_snapshot(&snapshot)?;

    let mut entry = listed_entry(&mut archive, &FILES[1], &manifest.files[1])?;
    let targets: Targets = json_entry(&mut entry)?;
    entry.finish(Some(&manifest.files[1].sha256))?;
    require(
        targets.version == 1 && targets.kind == manifest.kind,
        "unsupported target section",
    )?;

    let mut entry = listed_entry(&mut archive, &FILES[2], &manifest.files[2])?;
    let pool = read_pool(&mut entry, manifest.evidence.round_count.0 as usize)?;
    entry.finish(Some(&manifest.files[2].sha256))?;

    let mut entry = listed_entry(&mut archive, &FILES[3], &manifest.files[3])?;
    let (round, event_count) = read_rounds(&mut entry, &pool, &snapshot, round_id)?;
    entry.finish(Some(&manifest.files[3].sha256))?;
    archive::finish(archive)?;

    let (total_weight, payout_weights) = sum_weights(&pool)?;
    let hit_weight = total_weight - payout_weights.get(&0).copied().unwrap_or(0);
    // The weight sum fits u64. A weighted sum of u64 returns is at most
    // total_weight * u64::MAX, so it fits u128.
    let weighted_return = payout_weights
        .iter()
        .map(|(&payout, &weight)| u128::from(payout) * u128::from(weight))
        .sum();
    let evidence = manifest.evidence;
    require(
        evidence.total_weight.0 == total_weight
            && evidence.hit_weight.0 == hit_weight
            && evidence.weighted_return == weighted_return
            && evidence.event_count.0 == event_count,
        "manifest evidence disagrees with delivered records",
    )?;
    require(
        targets.payouts.len() == payout_weights.len()
            && targets
                .payouts
                .iter()
                .zip(&payout_weights)
                .all(|(target, (&payout, &weight))| {
                    target.gross_return.0 == payout && target.weight.0 == weight
                }),
        "illustrative target payouts disagree with delivered records",
    )?;
    require(
        round_id.is_none() || round.is_some(),
        "selected round is absent",
    )?;
    Ok(Package {
        provenance: manifest.provenance,
        snapshot,
        pool,
        payout_weights,
        total_weight,
        hit_weight,
        weighted_return,
        event_count,
        round,
    })
}

fn listed_entry<'a>(
    archive: &'a mut impl Read,
    file: &File,
    evidence: &FileEvidence,
) -> io::Result<archive::Entry<'a>> {
    listed_entry_path(archive, file.path, file.limit, evidence)
}

fn listed_entry_path<'a>(
    archive: &'a mut impl Read,
    path: &str,
    limit: u64,
    evidence: &FileEvidence,
) -> io::Result<archive::Entry<'a>> {
    let entry = archive::entry(archive, path, limit)?;
    require(
        entry.size == evidence.bytes.0,
        format!("wrong length for {path}"),
    )?;
    Ok(entry)
}

fn json_entry<T: wire::Record>(entry: &mut archive::Entry<'_>) -> io::Result<T> {
    let mut buffer = Vec::new();
    entry.read_to_end(&mut buffer)?;
    wire::canonical_json(&buffer)
}

fn read_pool(entry: &mut impl Read, expected_count: usize) -> io::Result<Vec<PoolRound>> {
    let mut reader = BufReader::new(entry);
    let mut buffer = Vec::new();
    let mut pool = Vec::new();
    while let Some(record) = wire::next_record::<PoolRound>(&mut reader, &mut buffer)? {
        require(
            pool.len() < expected_count && pool.len() < MAX_ROUNDS,
            "too many pool records",
        )?;
        require(
            wire::valid_id(&record.round_id) && record.weight.0 != 0,
            "invalid pool record",
        )?;
        pool.push(record);
    }
    require(pool.len() == expected_count, "wrong pool record count")?;
    let mut ids = HashSet::new();
    let mut seeds = HashSet::new();
    require(
        pool.iter()
            .all(|row| ids.insert(&row.round_id) && seeds.insert(row.seed.0)),
        "duplicate pool ID or seed",
    )?;
    Ok(pool)
}

fn read_rounds(
    entry: &mut impl Read,
    pool: &[PoolRound],
    snapshot: &Snapshot,
    selected: Option<&str>,
) -> io::Result<(Option<Round>, u64)> {
    let mut reader = BufReader::new(entry);
    let mut buffer = Vec::new();
    let mut found = None;
    let mut event_count = 0;
    for row in pool {
        let round: Round = wire::next_record(&mut reader, &mut buffer)?
            .ok_or_else(|| invalid("missing round record"))?;
        playback::validate_round(&round, row, snapshot)?;
        event_count += round.events.len() as u64;
        if selected == Some(&round.id) {
            found = Some(round);
        }
    }
    require(
        wire::next_record::<Round>(&mut reader, &mut buffer)?.is_none(),
        "extra round record",
    )?;
    Ok((found, event_count))
}

fn sum_weights(pool: &[PoolRound]) -> io::Result<(u64, BTreeMap<u64, u64>)> {
    let mut total = 0_u64;
    let mut payouts = BTreeMap::new();
    for row in pool {
        total = total
            .checked_add(row.weight.0)
            .ok_or_else(|| invalid("pool weight sum overflow"))?;
        *payouts.entry(row.gross_return.0).or_default() += row.weight.0;
    }
    Ok((total, payouts))
}

fn require(condition: bool, message: impl std::fmt::Display) -> io::Result<()> {
    if condition {
        Ok(())
    } else {
        Err(invalid(message))
    }
}

fn invalid(message: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.to_string())
}
