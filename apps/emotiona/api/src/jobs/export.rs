mod staging;

use std::sync::{
    Arc,
    atomic::{AtomicBool, Ordering},
};

use axum::{
    Extension, Json, Router,
    body::{Body, Bytes},
    extract::{Path, Request, State},
    http::{
        HeaderValue, StatusCode,
        header::{CONTENT_DISPOSITION, CONTENT_TYPE, ETAG},
    },
    response::Response,
    routing::{get, post},
};
use emotiona_contract::compute::ComputePool;
use emotiona_export::{Kind, Origin, Supplements, visual_kit::VisualKitBundle};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    Error, Result, blocking, body, check_owner, generation::VerifiedProgress, slot, store, valid_id,
};
use crate::{AppState, Auth, auth::CurrentAccount};

pub(crate) use staging::migrate;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    owner: String,
    id: String,
    kind: Kind,
    input_digest: String,
    result_digest: String,
    #[serde(default)]
    supplements: Supplements,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Review {
    owner: String,
    input_digest: String,
    result_digest: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Released {
    id: String,
    kind: Kind,
    sha256: String,
    bytes: usize,
    expires_at: i64,
}

struct RequestLifetime(Arc<AtomicBool>);

impl Drop for RequestLifetime {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Release);
    }
}

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route(
            "/api/generation/jobs/{id}/package-readiness",
            post(readiness),
        )
        .route("/api/generation/jobs/{id}/packages", post(create))
        .route(
            "/api/generation/jobs/{run}/packages/{id}",
            get(download).delete(cancel),
        )
}

async fn readiness(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(run): Path<String>,
    request: Request,
) -> Result<Json<Value>> {
    let review: Review = body(request, 1024).await?;
    check_owner(&review.owner, &account)?;
    validate_source(&run, &review.input_digest, &review.result_digest)?;
    let permit = slot(&state)?;
    let evidence = blocking(move || {
        let _permit = permit;
        store::debit_input(&state.auth, &account)?;
        let inspect = || {
            staging::inspect(
                &state.auth,
                &account,
                &run,
                &review.input_digest,
                &review.result_digest,
            )
        };
        let source = inspect()?;
        let pool = state.generation_checkpoints.compute_pool();
        let trusted = verify_source(&source, pool)?;
        let mut proof = trusted.package_readiness(pool)?;
        let kit = match load_kit(&state.auth, &account, &source, &trusted) {
            // An invalid kit only blocks packages that ask for one.
            Err(Error::ExportBlocked(_)) => None,
            kit => kit?,
        };
        proof["visualKitAvailable"] = kit.is_some().into();
        proof["visualKitAssetCount"] = kit.map_or(0, |kit| kit.assets.len()).into();
        // The review can outlive the session or the retained evidence.
        inspect()?;
        Ok(proof)
    })
    .await?;
    Ok(Json(evidence))
}

pub(super) fn validate_source(run: &str, input_digest: &str, result_digest: &str) -> Result<()> {
    if !valid_id(run) || !staging::is_digest(input_digest) || !staging::is_digest(result_digest) {
        return Err(Error::Invalid);
    }
    Ok(())
}

fn verify_source(source: &staging::Source, pool: &ComputePool) -> Result<VerifiedProgress> {
    let trusted = VerifiedProgress::restore_with_pool(
        &source.input,
        &source.math_hash,
        source.cursor,
        &source.checkpoint,
        pool,
    )
    .map_err(|_| Error::ExportBlocked("Frozen run replay could not be verified.".into()))?;
    if trusted.result_report()? != source.result {
        return Err(Error::ExportBlocked(
            "Frozen result disagrees with deterministic replay.".into(),
        ));
    }
    Ok(trusted)
}

fn load_kit(
    auth: &Auth,
    account: &CurrentAccount,
    source: &staging::Source,
    trusted: &VerifiedProgress,
) -> Result<Option<VisualKitBundle>> {
    store::load_visual_kit(
        auth,
        account,
        source.game_id.as_deref(),
        trusted.revision_id(),
        &trusted.symbol_ids(),
    )
}

async fn create(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(run_id): Path<String>,
    request: Request,
) -> Result<(StatusCode, Json<Released>)> {
    let selection: Selection = body(request, 1024).await?;
    check_owner(&selection.owner, &account)?;
    validate_source(&run_id, &selection.input_digest, &selection.result_digest)?;
    if !valid_id(&selection.id) {
        return Err(Error::Invalid);
    }
    let permit = slot(&state)?;
    let lifetime = RequestLifetime(Arc::new(AtomicBool::new(false)));
    let cancelled = lifetime.0.clone();
    let released = blocking(move || {
        let _permit = permit;
        store::debit_input(&state.auth, &account)?;
        let pool = state.generation_checkpoints.compute_pool();
        let stage = staging::Stage::begin(&state.auth, &account, &run_id, &selection)?;
        let result = (|| {
            stage.check_live(&cancelled)?;
            let trusted = verify_source(&stage.source, pool)?;
            // Read the kit once. The reopened package must hold exactly this one.
            let kit = if selection.supplements.visual_kit {
                let kit = load_kit(&state.auth, &account, &stage.source, &trusted)?;
                Some(kit.ok_or_else(|| {
                    Error::ExportBlocked(
                        "This run has no linked saved game with a visual kit.".into(),
                    )
                })?)
            } else {
                None
            };
            let origin = Origin {
                run_id,
                revision_id: None,
                input_digest: selection.input_digest,
                result_digest: selection.result_digest,
            };
            let (origin, candidate) = trusted.stage_package(
                selection.kind,
                origin,
                selection.supplements,
                kit.as_ref(),
                stage.max_bytes,
            )?;
            stage.check_live(&cancelled)?;
            stage.write(&candidate)?;
            drop(candidate);

            let staged = stage.reopen()?;
            trusted.check_package(
                &staged,
                selection.kind,
                &origin,
                selection.supplements,
                kit.as_ref(),
                pool,
            )?;
            stage.check_live(&cancelled)?;
            stage.publish(&staged, &cancelled)
        })();
        if result.is_err() {
            stage.discard();
        }
        result
    })
    .await?;
    Ok((StatusCode::CREATED, Json(released)))
}

async fn download(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path((run, id)): Path<(String, String)>,
) -> Result<Response> {
    validate_path(&run, &id)?;
    let (hash, bytes) =
        blocking(move || staging::download(&state.auth, &account, &run, &id)).await?;
    let mut response = Response::new(Body::from(Bytes::from_owner(bytes)));
    response
        .headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static("application/x-tar"));
    response.headers_mut().insert(
        axum::http::header::CACHE_CONTROL,
        HeaderValue::from_static("no-store"),
    );
    response.headers_mut().insert(
        CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"emotiona-rounds.tar\""),
    );
    response.headers_mut().insert(
        ETAG,
        HeaderValue::from_str(&format!("\"{hash}\"")).map_err(|_| Error::Corrupt)?,
    );
    Ok(response)
}

async fn cancel(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path((run, id)): Path<(String, String)>,
) -> Result<StatusCode> {
    validate_path(&run, &id)?;
    blocking(move || staging::cancel(&state.auth, &account, &run, &id)).await?;
    Ok(StatusCode::NO_CONTENT)
}

fn validate_path(run: &str, id: &str) -> Result<()> {
    if !valid_id(run) || !valid_id(id) {
        return Err(Error::Missing);
    }
    Ok(())
}
