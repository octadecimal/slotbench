use axum::{
    Extension,
    extract::{Path, Request, State},
    response::Response,
};
use emotiona_export::par_sheet::ParSheetOptions;
use serde::Deserialize;

use crate::{
    AppState, MAX_RESPONSE_BYTES,
    auth::CurrentAccount,
    par_sheet::{
        ParSheetDisposition, ParSheetFormat, RenderError, render_response, sanitize_stored_title,
        validate_request_title,
    },
};

use super::{
    Error, Result, blocking, body, check_owner, export::validate_source, input::digest, slot, store,
};

const MAX_PAR_SHEET_REQUEST_BYTES: usize = 4096;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RunParSheetInput {
    owner: String,
    input_digest: String,
    result_digest: String,
    format: ParSheetFormat,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    include_reel_strips: bool,
    #[serde(default)]
    include_payout_ledger: bool,
    #[serde(default)]
    include_visual_kit: bool,
    #[serde(default)]
    disposition: Option<ParSheetDisposition>,
}

pub(super) async fn run(
    State(state): State<AppState>,
    Extension(account): Extension<CurrentAccount>,
    Path(id): Path<String>,
    request: Request,
) -> Result<Response> {
    let input: RunParSheetInput = body(request, MAX_PAR_SHEET_REQUEST_BYTES).await?;
    check_owner(&input.owner, &account)?;
    validate_source(&id, &input.input_digest, &input.result_digest)?;
    let fallback_title =
        validate_request_title(input.title.as_deref()).map_err(|()| Error::Invalid)?;
    let permit = slot(&state)?;
    blocking(move || {
        let _permit = permit;
        store::debit_input(&state.auth, &account)?;
        render_run_par_sheet(
            &state,
            &account,
            &id,
            &input,
            fallback_title,
            MAX_RESPONSE_BYTES,
        )
    })
    .await
}

fn render_run_par_sheet(
    state: &AppState,
    account: &CurrentAccount,
    id: &str,
    input: &RunParSheetInput,
    fallback_title: Option<String>,
    max_response_bytes: usize,
) -> Result<Response> {
    // Pre-verify run state and artifact digests before acquiring a replay lease.
    store::load_par_sheet_context(
        &state.auth,
        account,
        id,
        &input.input_digest,
        &input.result_digest,
        None,
        false,
    )?;

    store::with_replay_lease(&state.auth, account, id, |evidence| {
        if digest(&evidence.input) != input.input_digest {
            return Err(Error::Conflict);
        }
        let context = store::load_par_sheet_context(
            &state.auth,
            account,
            id,
            &input.input_digest,
            &input.result_digest,
            Some(&evidence.checkpoint_digest),
            true,
        )?;
        let verified = state
            .generation_checkpoints
            .verified(&state.auth, account, evidence)?;
        if verified.result_report()? != context.result {
            return Err(Error::ExportBlocked(
                "Frozen result disagrees with deterministic replay.".into(),
            ));
        }
        let effective_title = context
            .saved_game_title
            .as_deref()
            .and_then(sanitize_stored_title)
            .or(fallback_title);
        let options = ParSheetOptions {
            include_reel_strips: input.include_reel_strips,
            include_payout_ledger: input.include_payout_ledger,
            include_visual_kit: input.include_visual_kit,
        };
        let mut sheet = verified.par_sheet(
            id,
            &input.input_digest,
            &input.result_digest,
            effective_title.as_deref(),
            options,
        )?;
        // A run without a linked saved editor still has a complete math sheet.
        if input.include_visual_kit
            && let Some(kit) = store::load_visual_kit(
                &state.auth,
                account,
                context.game_id.as_deref(),
                verified.revision_id(),
                &verified.symbol_ids(),
            )?
        {
            sheet = sheet.with_visuals(kit.to_par_sheet_visuals());
        }
        let response = render_response(&sheet, input.format, input.disposition, max_response_bytes)
            .map_err(|error| match error {
                RenderError::TooLarge => Error::ParSheetTooLarge,
                RenderError::Internal => Error::Corrupt,
            })?;
        store::confirm_par_sheet_artifacts(
            &state.auth,
            account,
            id,
            &input.input_digest,
            &input.result_digest,
            &context.checkpoint_digest,
        )?;
        Ok(response)
    })
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use axum::{http::StatusCode, response::IntoResponse as _};
    use serde_json::{json, value::RawValue};
    use tokio::sync::Semaphore;

    use super::*;
    use crate::{
        Auth,
        jobs::{generation, worker},
    };

    const TEST_RUN: &str = "00000000000000000000000000000042";

    #[test]
    fn run_par_sheet_returns_422_par_sheet_too_large_when_cap_exceeded() {
        let dir = tempfile::tempdir().unwrap();
        let auth = Auth::open(dir.path()).unwrap();
        auth.create_member("test", "test").unwrap();
        let session = auth.sign_in("test", "test", "local").unwrap();
        let account = auth.authenticate(&session.token).unwrap().unwrap();
        let draft = RawValue::from_string(
            json!({
                "version":1,"evaluatorVersion":1,"streamVersion":1,"id":"draft","modeId":"base",
                "modes":[{
                    "id":"base","symbols":["A"],"strips":[["A"],["A"],["A"],["A"],["A"]],
                    "lines":[{"id":"middle","rows":[1,1,1,1,1]}],
                    "awards":[{"symbolId":"A","count":5,"amount":["2"],"quantize":"exact"}]
                }]
            })
            .to_string(),
        )
        .unwrap();
        let prepared = generation::prepare(
            Some(&draft),
            None,
            serde_json::from_value(json!({
                "cap":"2000000","ranges":[],"exacts":[{"payout":"2000000",
                "probability":{"numerator":"1","denominator":"1"}}]
            }))
            .unwrap(),
            emotiona_contract::generation::Settings {
                seed_prefix: [0; 24],
                seed_budget: 1,
                evidence_seeds: 1,
                enumeration_limit: 1,
                max_retained: 1,
                retention_policy: Default::default(),
            },
            None,
        )
        .unwrap();
        store::enqueue_run(&auth, &account, TEST_RUN, prepared, None).unwrap();
        worker::tick(&auth, false, || true).unwrap();
        let input_digest = store::artifact(&auth, &account, TEST_RUN, "input", false)
            .unwrap()
            .0;
        let result_digest = store::artifact(&auth, &account, TEST_RUN, "result", false)
            .unwrap()
            .0;

        let state = AppState {
            auth,
            release: "test".into(),
            run_limit: Arc::new(Semaphore::new(2)),
            run_gate: None,
            generation_stub: false,
            generation_checkpoints: Arc::default(),
            searches: Default::default(),
        };

        for format in [
            ParSheetFormat::Json,
            ParSheetFormat::Markdown,
            ParSheetFormat::Csv,
            ParSheetFormat::Html,
        ] {
            let input = RunParSheetInput {
                owner: "test".into(),
                input_digest: input_digest.clone(),
                result_digest: result_digest.clone(),
                format,
                title: None,
                include_reel_strips: false,
                include_payout_ledger: false,
                include_visual_kit: false,
                disposition: None,
            };
            let err =
                render_run_par_sheet(&state, &account, TEST_RUN, &input, None, 64).unwrap_err();
            assert!(matches!(err, Error::ParSheetTooLarge));
            let response = err.into_response();
            assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        }
    }
}
