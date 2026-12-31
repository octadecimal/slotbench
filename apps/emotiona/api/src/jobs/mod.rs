mod analysis;
mod export;
mod generation;
mod history;
mod input;
mod link;
mod optimizer;
mod par_sheet;
mod playtest;
pub(crate) mod retention;
mod sampling;
mod store;
#[cfg(test)]
mod tests;
mod worker;

pub(crate) use export::migrate as migrate_exports;
pub(crate) use input::valid_id as valid_run_id;
pub(crate) use link::{LinkResult, MAX_LINKED_RUNS, link_run};
pub(crate) use retention::migrate;
pub(crate) use store::{
    EPHEMERAL_TOTAL_QUEUED, EPHEMERAL_TOTAL_ROWS, TOTAL_BATCHES_PER_MINUTE,
    TOTAL_INPUTS_PER_MINUTE, TOTAL_QUEUED, TOTAL_ROWS,
};
pub(crate) use worker::{
    Checkpoints, CheckpointsSnapshot, INSTALLATION_SLOTS, WARM_CHECKPOINTS, run,
};

use axum::{
    Extension, Json, Router,
    body::to_bytes,
    extract::{Path, Query, Request, State},
    http::{
        HeaderMap, HeaderValue, StatusCode,
        header::{CACHE_CONTROL, CONTENT_TYPE, ETAG},
    },
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{get, post},
};
use emotiona_contract::{
    feasibility::{Blocker, PlanInput},
    generation::checkpoint_lists,
};
use serde::Deserialize;

use crate::{ApiError, AppState, Auth, auth::CurrentAccount};

use self::input::{Driver, MAX_BODY, Submission, valid_id};

pub(crate) type Result<T> = std::result::Result<T, Error>;

#[derive(Debug)]
pub(crate) enum Error {
    Invalid,
    InvalidWeights(&'static str),
    Unauthenticated,
    WrongOwner,
    Missing,
    Conflict,
    GameArchived,
    Infeasible(Vec<Blocker>),
    SampleUnavailable(&'static str),
    RoundFailed {
        message: &'static str,
        detail: Box<crate::RoundFailureDetail>,
    },
    ExportBlocked(String),
    ExportSize,
    ParSheetTooLarge,
    Limit(&'static str),
    IncompatibleCheckpoint,
    Corrupt,
    ResponseTooLarge,
    Storage(String),
}

impl From<rusqlite::Error> for Error {
    fn from(error: rusqlite::Error) -> Self {
        Self::Storage(error.to_string())
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Self::Storage(error.to_string())
    }
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        let (status, code, message) = match self {
            Self::Invalid => (
                StatusCode::BAD_REQUEST,
                "invalid_job_input",
                "Send valid v1 job input.",
            ),
            Self::InvalidWeights(message) => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "invalid_pattern_weights",
                message,
            ),
            Self::Unauthenticated => (
                StatusCode::UNAUTHORIZED,
                "unauthenticated",
                "Sign in to continue.",
            ),
            Self::WrongOwner => (
                StatusCode::CONFLICT,
                "job_owner_changed",
                "Sign back in as the account that opened this job.",
            ),
            Self::Missing => (
                StatusCode::NOT_FOUND,
                "job_not_found",
                "The job or artifact was not found.",
            ),
            Self::Conflict => (
                StatusCode::CONFLICT,
                "job_conflict",
                "The job cannot be changed by this request.",
            ),
            Self::GameArchived => (
                StatusCode::CONFLICT,
                "game_archived",
                "Restore the archived game before starting new jobs.",
            ),
            Self::Infeasible(blockers) => {
                return (
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(serde_json::json!({
                        "error": {
                            "code": "infeasible_generation",
                            "message": "The generation plan could not be frozen.",
                            "path": "plan"
                        },
                        "blockers": blockers
                    })),
                )
                    .into_response();
            }
            Self::ExportBlocked(reason) => {
                return ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "package_verification_failed",
                    &reason,
                    None,
                )
                .into_response();
            }
            Self::SampleUnavailable(message) => {
                return ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "sample_unavailable",
                    message,
                    None,
                )
                .into_response();
            }
            Self::RoundFailed { message, detail } => {
                return ApiError::new(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "sample_unavailable",
                    message,
                    Some("round"),
                )
                .with_round_failure(*detail)
                .into_response();
            }
            Self::ExportSize => (
                StatusCode::PAYLOAD_TOO_LARGE,
                "package_too_large",
                "The export exceeds its available staging allowance or the archive size limit.",
            ),
            Self::ParSheetTooLarge => (
                StatusCode::UNPROCESSABLE_ENTITY,
                "par_sheet_too_large",
                crate::par_sheet::PAR_SHEET_TOO_LARGE_MESSAGE,
            ),
            Self::Limit(reason) => {
                let status = if reason == "input_bytes" {
                    StatusCode::PAYLOAD_TOO_LARGE
                } else {
                    StatusCode::TOO_MANY_REQUESTS
                };
                return ApiError::new(
                    status,
                    "job_capacity",
                    "Generation capacity has been reached.",
                    Some(reason),
                )
                .into_response();
            }
            Self::IncompatibleCheckpoint => (
                StatusCode::CONFLICT,
                "incompatible_checkpoint",
                "This optimizer checkpoint uses an older format and cannot be resumed. Start a new optimization run.",
            ),
            Self::Corrupt => return ApiError::internal().into_response(),
            Self::ResponseTooLarge => return crate::round_response_too_large().into_response(),
            Self::Storage(error) => {
                eprintln!("generation job storage: {error}");
                return ApiError::internal().into_response();
            }
        };
        ApiError::new(status, code, message, None).into_response()
    }
}

pub(crate) fn routes() -> Router<AppState> {
    Router::new()
        .merge(export::routes())
        .route("/api/generation/history", get(run_history))
        .route("/api/generation/history/{id}/bookmark", post(bookmark))
        .route("/api/generation/jobs", post(enqueue))
        .route("/api/generation/jobs/{id}", get(status))
        .route("/api/generation/jobs/{id}/cancel", post(cancel))
        .route("/api/generation/jobs/{id}/stop", post(stop))
        .route("/api/generation/jobs/{id}/pause", post(pause))
        .route("/api/generation/jobs/{id}/resume", post(resume))
        .route("/api/generation/jobs/{id}/extend", post(extend))
        .route("/api/generation/jobs/{id}/retry", post(retry))
        .route("/api/generation/jobs/{id}/reclassify", post(reclassify))
        .route(
            "/api/generation/jobs/{id}/refine-weights",
            post(refine_weights),
        )
        .route("/api/generation/jobs/{id}/diversity", post(diversity))
        .route("/api/generation/jobs/{id}/compatible", get(compatible))
        .route("/api/generation/jobs/{id}/progress", get(progress))
        .route("/api/generation/jobs/{id}/analysis", get(analysis::natural))
        .route(
            "/api/generation/jobs/{id}/breakdown",
            post(analysis::breakdown),
        )
        .route("/api/generation/jobs/{id}/sample", post(sampling::sample))
        .route(
            "/api/generation/jobs/{id}/playtest",
            post(playtest::playtest),
        )
        .route("/api/generation/jobs/{id}/par-sheet", post(par_sheet::run))
        .route("/api/generation/jobs/{id}/trace/{ordinal}", get(trace))
        .route("/api/generation/jobs/{id}/kept-seeds", get(kept_seeds))
        .route("/api/generation/jobs/{id}/{kind}", get(artifact))
}

pub(crate) async fn cache_control(request: Request, next: Next) -> Response {
    let path = crate::normalized_path(request.uri().path());
    let private = path == "/api/generation/jobs"
        || path.starts_with("/api/generation/jobs/")
        || path == "/api/generation/history"
        || path.starts_with("/api/generation/history/");
    let mut response = next.run(request).await;
    if private {
        let value = if response.headers().contains_key(ETAG) {
            "private, no-store, no-transform"
        } else {
            "private, no-store"
        };
        response
            .headers_mut()
            .insert(CACHE_CONTROL, HeaderValue::from_static(value));
    }
    response
}

async fn run_history(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
) -> Result<Json<history::History>> {
    blocking(move || history::list(&state.auth, &account).map(Json)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Bookmark {
    owner: String,
    keep: bool,
}

async fn bookmark(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<StatusCode> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let input: Bookmark = body(request, 512).await?;
    check_owner(&input.owner, &account)?;
    blocking(move || history::bookmark(&state.auth, &account, &id, input.keep)).await?;
    Ok(StatusCode::NO_CONTENT)
}

async fn body<T: serde::de::DeserializeOwned>(request: Request, limit: usize) -> Result<T> {
    let bytes = to_bytes(request.into_body(), limit)
        .await
        .map_err(|_| Error::Limit("input_bytes"))?;
    if bytes.iter().find(|byte| !byte.is_ascii_whitespace()) != Some(&b'{') {
        return Err(Error::Invalid);
    }
    serde_json::from_slice(&bytes).map_err(|_| Error::Invalid)
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| Error::Storage(error.to_string()))?
}

fn check_owner(expected: &str, current: &CurrentAccount) -> Result<()> {
    if expected != current.username {
        return Err(Error::WrongOwner);
    }
    Ok(())
}

async fn enqueue(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    request: Request,
) -> Result<(StatusCode, Json<store::Job>)> {
    let input: Submission = body(request, MAX_BODY).await?;
    check_owner(&input.owner, &account)?;
    input.validate()?;
    if !state.generation_stub && matches!(input.driver, None | Some(Driver::Stub)) {
        return Err(Error::Missing);
    }
    let permit = slot(&state)?;
    blocking(move || {
        let _permit = permit;
        store::debit_input(&state.auth, &account)?;
        let job = if matches!(input.driver, Some(Driver::Generation)) {
            let settings =
                serde_json::from_str(input.settings.get()).map_err(|_| Error::Invalid)?;
            let revision = input
                .revision
                .map(|revision| {
                    if !crate::request::valid_game_id(&revision.game_id)
                        || !crate::request::valid_game_id(&revision.revision_id)
                    {
                        return Err(Error::Invalid);
                    }
                    store::revision(&state.auth, &account, &input.id, revision)
                })
                .transpose()?;
            let mut prepared = generation::prepare(
                input.draft.as_deref(),
                revision,
                input.plan.ok_or(Error::Invalid)?,
                settings,
                input.sweep,
            )?;
            prepared.job.ephemeral = input.ephemeral;
            let initial_cursor = prepared.cursor;
            let initial_checkpoint = prepared.checkpoint.clone();
            let initial_progress = prepared.initial_progress.take();
            let job = store::enqueue_run_for_game(
                &state.auth,
                &account,
                &input.id,
                prepared,
                None,
                input.game_id.as_deref(),
            )?;
            if job.cursor == initial_cursor
                && let Some(bytes) = initial_progress
            {
                let digest =
                    input::checkpoint_digest(&job.input_digest, job.cursor, &initial_checkpoint);
                state
                    .generation_checkpoints
                    .remember_progress(digest, bytes);
            }
            job
        } else {
            let job = store::enqueue(
                &state.auth,
                &account,
                &input.id,
                input.prepare()?,
                input.game_id.as_deref(),
            )?;
            if job.driver.as_deref() == Some(optimizer::OPTIMIZER_V2_DRIVER) {
                state
                    .generation_checkpoints
                    .touch_heartbeat(&job.id, state.auth.now_secs());
            }
            job
        };
        Ok((StatusCode::ACCEPTED, Json(job)))
    })
    .await
}

fn slot(state: &AppState) -> Result<tokio::sync::OwnedSemaphorePermit> {
    state
        .run_limit
        .clone()
        .try_acquire_owned()
        .map_err(|_| Error::Limit("worker_slots"))
}

async fn status(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
) -> Result<Json<store::Job>> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    blocking(move || {
        let mut job = store::get(&state.auth, &account, &id, state.generation_stub)?;
        let rate = state.generation_checkpoints.rounds_per_second(&job.id);
        if job.driver.as_deref() == Some(optimizer::OPTIMIZER_V2_DRIVER) {
            state
                .generation_checkpoints
                .touch_heartbeat(&job.id, state.auth.now_secs());
            job.evals_per_second = rate;
        } else {
            job.rounds_per_second = rate;
        }
        Ok(Json(job))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Control {
    owner: String,
}

async fn cancel(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<store::Job>> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let control: Control = body(request, 1024).await?;
    check_owner(&control.owner, &account)?;
    blocking(move || store::cancel(&state.auth, &account, &id, state.generation_stub).map(Json))
        .await
}

async fn stop(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<store::Job>> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let control: Control = body(request, 1024).await?;
    check_owner(&control.owner, &account)?;
    blocking(move || store::stop_optimizer(&state.auth, &account, &id).map(Json)).await
}

async fn pause(
    State(auth): State<Auth>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<store::Job>> {
    set_paused(auth, account, id, request, true).await
}

async fn resume(
    State(auth): State<Auth>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Json<store::Job>> {
    set_paused(auth, account, id, request, false).await
}

async fn set_paused(
    auth: Auth,
    account: CurrentAccount,
    id: String,
    request: Request,
    paused: bool,
) -> Result<Json<store::Job>> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let control: Control = body(request, 1024).await?;
    check_owner(&control.owner, &account)?;
    blocking(move || store::pause(&auth, &account, &id, paused).map(Json)).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ExtensionInput {
    owner: String,
    id: String,
    seed_budget: u32,
    max_retained: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RetryInput {
    owner: String,
    id: String,
    seed_budget: Option<u32>,
    max_retained: Option<u32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ReclassifyInput {
    owner: String,
    id: String,
    math_hash: String,
    plan: PlanInput,
}

async fn extend(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(source): Path<String>,
    request: Request,
) -> Result<(StatusCode, Json<store::Job>)> {
    let input: ExtensionInput = body(request, 1024).await?;
    check_owner(&input.owner, &account)?;
    let action = generation::Action::Extend {
        seed_budget: input.seed_budget,
        max_retained: input.max_retained,
    };
    follow(state, account, source, input.id, action).await
}

async fn retry(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(source): Path<String>,
    request: Request,
) -> Result<(StatusCode, Json<store::Job>)> {
    let input: RetryInput = body(request, 1024).await?;
    check_owner(&input.owner, &account)?;
    let action = match (input.seed_budget, input.max_retained) {
        (Some(seed_budget), max_retained) => generation::Action::Extend {
            seed_budget,
            max_retained,
        },
        (None, None) => generation::Action::Retry,
        (None, Some(_)) => return Err(Error::Invalid),
    };
    follow(state, account, source, input.id, action).await
}

async fn reclassify(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(source): Path<String>,
    request: Request,
) -> Result<(StatusCode, Json<store::Job>)> {
    let input: ReclassifyInput = body(request, MAX_BODY).await?;
    check_owner(&input.owner, &account)?;
    let action = generation::Action::Reclassify {
        plan: input.plan,
        math_hash: input.math_hash,
    };
    follow(state, account, source, input.id, action).await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WeightInput {
    owner: String,
    id: String,
    input_digest: String,
    result_digest: String,
    payout: emotiona_contract::Amount,
    pins: std::collections::BTreeMap<String, u16>,
}

async fn refine_weights(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(source): Path<String>,
    request: Request,
) -> Result<(StatusCode, Json<store::Job>)> {
    let input: WeightInput = body(request, MAX_BODY).await?;
    check_owner(&input.owner, &account)?;
    if !valid_id(&source) || !valid_id(&input.id) || source == input.id {
        return Err(Error::Invalid);
    }
    let permit = slot(&state)?;
    blocking(move || {
        let _permit = permit;
        store::debit_input(&state.auth, &account)?;
        let (evidence, result) = weight_source(
            &state,
            &account,
            &source,
            &input.input_digest,
            &input.result_digest,
        )?;
        let prepared = generation::refine(
            &evidence,
            &result,
            input.payout,
            input.pins,
            state.generation_checkpoints.compute_pool(),
        )?;
        let job = store::enqueue_run(&state.auth, &account, &input.id, prepared, Some(&evidence))?;
        Ok((StatusCode::ACCEPTED, Json(job)))
    })
    .await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DiversityInput {
    owner: String,
    id: Option<String>,
    input_digest: String,
    result_digest: String,
    payout: emotiona_contract::Amount,
    preferences: Option<emotiona_contract::generation::FitPreferences>,
    #[serde(default)]
    reset: bool,
}

async fn diversity(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(source): Path<String>,
    request: Request,
) -> Result<Response> {
    let input: DiversityInput = body(request, MAX_BODY).await?;
    check_owner(&input.owner, &account)?;
    if !valid_id(&source)
        || input
            .id
            .as_ref()
            .is_some_and(|id| !valid_id(id) || id == &source)
    {
        return Err(Error::Invalid);
    }
    let action = match (&input.id, input.preferences, input.reset) {
        (None, preferences, false) => generation::FitAction::Compare(preferences),
        (Some(_), Some(preferences), false) => generation::FitAction::Save(preferences),
        (Some(_), None, true) => generation::FitAction::Reset,
        _ => return Err(Error::Invalid),
    };
    let permit = slot(&state)?;
    blocking(move || {
        let _permit = permit;
        store::debit_input(&state.auth, &account)?;
        let (evidence, result) = weight_source(
            &state,
            &account,
            &source,
            &input.input_digest,
            &input.result_digest,
        )?;
        let fitted = generation::fit(
            &evidence,
            &result,
            input.payout,
            action,
            state.generation_checkpoints.compute_pool(),
        )?;
        store::confirm_analysis_artifacts(
            &state.auth,
            &account,
            &source,
            &input.input_digest,
            &input.result_digest,
        )?;
        match fitted {
            generation::FitResult::Comparison(comparison) => Ok(Json(comparison).into_response()),
            generation::FitResult::Prepared(prepared) => {
                let id = input.id.ok_or(Error::Invalid)?;
                let job =
                    store::enqueue_run(&state.auth, &account, &id, *prepared, Some(&evidence))?;
                Ok((StatusCode::ACCEPTED, Json(job)).into_response())
            }
        }
    })
    .await
}

fn weight_source(
    state: &AppState,
    account: &CurrentAccount,
    source: &str,
    input_digest: &str,
    result_digest: &str,
) -> Result<(store::Evidence, Vec<u8>)> {
    let evidence = store::evidence(&state.auth, account, source)?;
    let (stored_digest, result) = store::artifact(&state.auth, account, source, "result", false)?;
    store::confirm_analysis_artifacts(&state.auth, account, source, input_digest, result_digest)?;
    if input::digest(&evidence.input) != input_digest || stored_digest != result_digest {
        return Err(Error::Conflict);
    }
    Ok((evidence, result))
}

async fn follow(
    state: AppState,
    account: CurrentAccount,
    source: String,
    id: String,
    action: generation::Action,
) -> Result<(StatusCode, Json<store::Job>)> {
    if !valid_id(&source) || !valid_id(&id) || source == id {
        return Err(Error::Invalid);
    }
    let permit = slot(&state)?;
    blocking(move || {
        let _permit = permit;
        store::debit_input(&state.auth, &account)?;
        let evidence = store::evidence(&state.auth, &account, &source)?;
        if evidence.job.expires_at.is_none() {
            return Err(Error::Conflict);
        }
        let warm = state
            .generation_checkpoints
            .get_warm(&evidence.checkpoint_digest);
        let mut prepared = generation::follow(
            &evidence,
            action,
            warm.as_deref(),
            state.generation_checkpoints.compute_pool(),
        )?;
        let initial_cursor = prepared.cursor;
        let initial_checkpoint = prepared.checkpoint.clone();
        let initial_progress = prepared.initial_progress.take();
        let job = store::enqueue_run(&state.auth, &account, &id, prepared, Some(&evidence))?;
        if job.cursor == initial_cursor
            && let Some(bytes) = initial_progress
        {
            let digest =
                input::checkpoint_digest(&job.input_digest, job.cursor, &initial_checkpoint);
            state
                .generation_checkpoints
                .remember_progress(digest, bytes);
        }
        Ok((StatusCode::ACCEPTED, Json(job)))
    })
    .await
}

async fn compatible(
    State(auth): State<Auth>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
) -> Result<Json<Vec<store::Job>>> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    blocking(move || store::compatible(&auth, &account, &id).map(Json)).await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ProgressQuery {
    since: Option<u32>,
}

async fn progress(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    Query(query): Query<ProgressQuery>,
) -> Result<impl IntoResponse> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    // Permit-free, owner/digest-verified read path for `lines-optimizer-v2`.
    // Never acquires a `run_limit` worker permit or joins `generation_runs`.
    let auth = state.auth.clone();
    let acct = account.clone();
    let job_id = id.clone();
    match blocking(move || store::lookup_progress_driver(&auth, &acct, &job_id)).await? {
        store::ProgressLookup::OptimizerV2(snapshot) => {
            state
                .generation_checkpoints
                .touch_heartbeat(&id, state.auth.now_secs());
            let rate = state.generation_checkpoints.rounds_per_second(&id);
            let bytes =
                blocking(move || optimizer::progress_v2(&snapshot, query.since, rate)).await?;
            return json_artifact(&input::digest(&bytes), bytes);
        }
        store::ProgressLookup::Missing => return Err(Error::Missing),
        store::ProgressLookup::OtherDriver => {}
    }
    inspect(state, account, id).await
}

async fn trace(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path((id, ordinal)): Path<(String, u32)>,
) -> Result<impl IntoResponse> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    // Refuse a seed the run has not kept before it can wait for a slot.
    let (auth, acct, job_id) = (state.auth.clone(), account.clone(), id.clone());
    blocking(move || {
        let evidence = store::evidence(&auth, &acct, &job_id)?;
        match checkpoint_lists(&evidence.checkpoint, ordinal) {
            Ok(true) => Ok(()),
            Ok(false) => Err(Error::Missing),
            Err(_) => Err(Error::Corrupt),
        }
    })
    .await?;
    let permit = state
        .generation_checkpoints
        .replay_slot(&state.run_limit)
        .await?;
    let bytes = blocking(move || {
        let _permit = permit;
        store::with_replay_lease(&state.auth, &account, &id, |evidence| {
            state
                .generation_checkpoints
                .evidence(&state.auth, &account, evidence, Some(ordinal))
        })
    })
    .await?;
    json_artifact(&input::digest(&bytes), bytes)
}

/// The latest kept seeds of a finished run with their award splits. Progress
/// lists them while the run searches; the result document never does.
async fn kept_seeds(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
) -> Result<impl IntoResponse> {
    if !valid_id(&id) {
        return Err(Error::Missing);
    }
    let (warm, acct, job_id) = (state.clone(), account.clone(), id.clone());
    let listed = blocking(move || {
        let (digest, _) =
            store::artifact(&warm.auth, &acct, &job_id, "result", warm.generation_stub)?;
        let evidence = store::evidence(&warm.auth, &acct, &job_id)?;
        warm.generation_checkpoints
            .get_warm(&evidence.checkpoint_digest)
            .map(|verified| verified.kept_seeds(&digest))
            .transpose()
    })
    .await?;
    if let Some(bytes) = listed {
        return json_artifact(&input::digest(&bytes), bytes);
    }
    let permit = state
        .generation_checkpoints
        .replay_slot(&state.run_limit)
        .await?;
    let bytes = blocking(move || {
        let _permit = permit;
        store::with_replay_lease(&state.auth, &account, &id, |evidence| {
            let (digest, result) =
                store::artifact(&state.auth, &account, &id, "result", state.generation_stub)?;
            generation::kept_seeds(
                &evidence,
                &digest,
                &result,
                state.generation_checkpoints.compute_pool(),
            )
        })
    })
    .await?;
    json_artifact(&input::digest(&bytes), bytes)
}

async fn inspect(
    state: AppState,
    account: CurrentAccount,
    id: String,
) -> Result<(HeaderMap, Vec<u8>)> {
    // Serve precomputed `/progress` reports for warm checkpoints without
    // consuming a `run_limit` worker permit. Cold misses still acquire a slot
    // before replaying `0..cursor`.
    let auth = state.auth.clone();
    let acct = account.clone();
    let job_id = id.clone();
    let checkpoints = state.generation_checkpoints.clone();
    if let Some(bytes) = blocking(move || {
        let evidence = store::evidence(&auth, &acct, &job_id)?;
        Ok(checkpoints.get_progress(&evidence.checkpoint_digest))
    })
    .await?
    {
        return json_artifact(&input::digest(&bytes), bytes.to_vec());
    }
    let permit = slot(&state)?;
    let bytes = blocking(move || {
        let _permit = permit;
        let evidence = store::evidence(&state.auth, &account, &id)?;
        let bytes = state
            .generation_checkpoints
            .evidence(&state.auth, &account, evidence, None)?;
        store::get(&state.auth, &account, &id, state.generation_stub)?;
        Ok(bytes)
    })
    .await?;
    json_artifact(&input::digest(&bytes), bytes)
}

async fn artifact(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path((id, kind)): Path<(String, String)>,
) -> Result<impl IntoResponse> {
    if !valid_id(&id) || !matches!(kind.as_str(), "input" | "result") {
        return Err(Error::Missing);
    }
    let (digest, bytes) =
        blocking(move || store::artifact(&state.auth, &account, &id, &kind, state.generation_stub))
            .await?;
    json_artifact(&digest, bytes)
}

fn json_artifact(digest: &str, bytes: Vec<u8>) -> Result<(HeaderMap, Vec<u8>)> {
    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    let tag = HeaderValue::from_str(&format!("\"{digest}\"")).map_err(|_| Error::Corrupt)?;
    headers.insert(ETAG, tag);
    Ok((headers, bytes))
}
