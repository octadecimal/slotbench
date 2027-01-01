use axum::{
    Json, Router,
    body::{Body, Bytes, to_bytes},
    extract::{FromRef, Request, State},
    http::{
        HeaderMap, HeaderValue, Method, StatusCode,
        header::{ALLOW, CACHE_CONTROL, CONTENT_LENGTH, CONTENT_TYPE, RETRY_AFTER, VARY},
    },
    middleware,
    response::{IntoResponse, Response},
    routing::{any, get, post},
};
use emotiona_contract::compute::ComputePool;
use emotiona_core::{
    RunError,
    comparison::compare,
    evaluate_with_trace, plan,
    search::{SearchError, search},
    swaps::{SwapError, apply_swaps, evaluate_edited},
};
use percent_encoding::percent_decode_str;
use serde::Serialize;
use std::{
    error::Error as _,
    fmt, io,
    net::SocketAddr,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, sync::Semaphore};
use tower::ServiceExt as _;
use tower_http::services::{ServeDir, ServeFile};

mod auth;
mod bundle;
mod changelog;
mod chat;
mod request;
mod response;
mod site;
mod v2;
mod v3;

mod games;
mod jobs;
mod lines_feasibility;
mod lines_scenario;
mod ops;
mod par_sheet;
mod playtest;
mod round_counter;
mod seeded_round;

pub use auth::{AccountSummary, Auth, AuthError, Clock, Role};
pub use chat::{ChatConfig, KeySecret, WorkerAccess};
use site::Site;

const MAX_REQUEST_BYTES: usize = 64 * 1024;
const MAX_V8_REQUEST_BYTES: usize = 1024 * 1024 + 64 * 1024;
const MAX_RESPONSE_BYTES: usize = 8 * 1024 * 1024;
const MAX_SYMBOL_FILE_BYTES: usize = 16 * 1024 * 1024;
/// Seconds a client should wait before resending a request that got `service_busy`.
pub const RETRY_AFTER_SECONDS: u32 = 1;

/// How the service is assembled.
#[derive(Clone, Debug)]
pub struct Config {
    /// Directory holding the built Studio. `None` serves the API only.
    pub static_dir: Option<PathBuf>,
    /// Release label reported by `/api/health`.
    pub release: String,
    /// One permit per run that may compute at the same time.
    pub run_limit: Arc<Semaphore>,
    /// The account store.
    pub auth: Auth,
    /// Enables synthetic generation only for a local test installation.
    pub generation_stub: bool,
    /// The one bounded pool that heavy engine work runs on. With `None`,
    /// [`serve`] builds a default pool and [`try_app`] stays single-threaded, so
    /// a new `Config` never spawns a thread.
    pub compute_pool: Option<Arc<ComputePool>>,
    /// Who is offered the chat, and its sources. The default offers it to the
    /// root account alone, with no source.
    pub chat: ChatConfig,
    /// Test hook, called on the blocking thread once a run holds its permit and
    /// before it computes. Production never sets it.
    #[doc(hidden)]
    pub run_gate: Option<RunGate>,
}

/// A callback that tests use to hold a run at a known point.
#[derive(Clone)]
pub struct RunGate(Arc<dyn Fn() + Send + Sync>);

impl RunGate {
    pub fn new(gate: impl Fn() + Send + Sync + 'static) -> Self {
        Self(Arc::new(gate))
    }
}

impl fmt::Debug for RunGate {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("RunGate(..)")
    }
}

impl Config {
    /// The API alone, with the default release and run limit.
    pub fn new(auth: Auth) -> Self {
        Self {
            static_dir: None,
            release: "dev".into(),
            run_limit: Arc::new(Semaphore::new(default_run_limit() as usize)),
            auth,
            generation_stub: false,
            compute_pool: None,
            chat: ChatConfig::default(),
            run_gate: None,
        }
    }
}

/// One fewer than the available cores, but at least one.
pub fn default_run_limit() -> u32 {
    std::thread::available_parallelism()
        .map_or(1, |cores| cores.get().saturating_sub(1).max(1))
        .try_into()
        .unwrap_or(u32::MAX)
}

#[derive(Clone)]
struct AppState {
    auth: Auth,
    release: Arc<str>,
    run_limit: Arc<Semaphore>,
    run_gate: Option<RunGate>,
    generation_stub: bool,
    generation_checkpoints: Arc<jobs::Checkpoints>,
    searches: Arc<round_counter::Searches>,
}

impl FromRef<AppState> for Auth {
    fn from_ref(state: &AppState) -> Self {
        state.auth.clone()
    }
}

impl AppState {
    fn acquire_run(&self) -> Result<tokio::sync::OwnedSemaphorePermit, ApiError> {
        let permit = acquire_run(self.run_limit.clone())?;
        enter_run(self.run_gate.as_ref());
        Ok(permit)
    }
}

fn acquire_run(limit: Arc<Semaphore>) -> Result<tokio::sync::OwnedSemaphorePermit, ApiError> {
    limit.try_acquire_owned().map_err(|_| ApiError::busy())
}

fn enter_run(gate: Option<&RunGate>) {
    if let Some(RunGate(gate)) = gate {
        gate();
    }
}

/// Serves `config` on `listener` until `shutdown` resolves, then drains.
///
/// Draining stops accepting connections, lets in-flight requests finish and
/// waits for every run to return its slot, including runs whose client has
/// gone. It counts the slots as `config.run_limit` holds them when this is
/// called, so pass a limit with no slot in use. Returns `Ok(true)` when the
/// drain finished within `drain` of the signal and `Ok(false)` when it did not.
pub async fn serve(
    listener: TcpListener,
    mut config: Config,
    shutdown: impl Future<Output = ()> + Send + 'static,
    drain: Duration,
) -> io::Result<bool> {
    let run_limit = config.run_limit.clone();
    let generation_auth = config.auth.clone();
    let generation_stub = config.generation_stub;
    let slots = u32::try_from(run_limit.available_permits()).unwrap_or(u32::MAX);
    let (stop_sent, stopped) = tokio::sync::oneshot::channel();
    let compute_pool = config
        .compute_pool
        .take()
        .unwrap_or_else(|| Arc::new(ComputePool::default_bounded()));
    let checkpoints = Arc::new(jobs::Checkpoints::new(compute_pool));
    let chat_stop = chat::Stop::default();
    config.chat.stop = chat_stop.clone();
    let router = app_with_checkpoints(config, checkpoints.clone())?;
    let server = axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(async move {
        shutdown.await;
        eprintln!("draining");
        // Answers waiting chat messages at once, so they never delay the drain.
        chat_stop.stop();
        let _ = stop_sent.send(());
    });
    let drained = async {
        server.await?;
        let _all_runs = run_limit
            .acquire_many(slots)
            .await
            .map_err(io::Error::other)?;
        Ok::<(), io::Error>(())
    };
    let deadline = async {
        match stopped.await {
            Ok(()) => tokio::time::sleep(drain).await,
            Err(_) => std::future::pending().await,
        }
    };
    let generation = jobs::run(
        generation_auth,
        run_limit.clone(),
        generation_stub,
        checkpoints,
    );
    tokio::select! {
        result = drained => result.map(|()| true),
        () = deadline => Ok(false),
        () = generation => unreachable!("generation worker runs until the server stops"),
    }
}

/// Checks that the built Studio in `dir` can be served: it needs the Vite
/// manifest and the `sign-in.html`, `verify.html` and `connect.html` entries that
/// say what signed-out visitors may fetch. The error reads `invalid EMOTIONA_STATIC_DIR: ...`.
pub fn check_static_dir(dir: &Path) -> io::Result<()> {
    Site::load(dir).map(drop)
}

/// Builds the service, or says why the static dir cannot be served.
///
/// Pass `config.run_limit` with no pre-acquired permits so startup records the
/// full semaphore capacity for ops telemetry.
pub fn try_app(mut config: Config) -> io::Result<Router> {
    let compute_pool = config
        .compute_pool
        .take()
        .unwrap_or_else(|| Arc::new(ComputePool::single_threaded()));
    app_with_checkpoints(config, Arc::new(jobs::Checkpoints::new(compute_pool)))
}

pub(crate) fn app_with_checkpoints(
    config: Config,
    generation_checkpoints: Arc<jobs::Checkpoints>,
) -> io::Result<Router> {
    let site = config
        .static_dir
        .as_deref()
        .map(Site::load)
        .transpose()?
        .map(Arc::new);
    let guard = middleware::from_fn_with_state(
        auth::http::Guard::new(config.auth.clone(), site.clone()),
        auth::http::guard,
    );
    let guard = tower::ServiceBuilder::new()
        .layer(middleware::from_fn(games::cache_control))
        .layer(guard);
    let started_at = config.auth.now_secs();
    let run_limit_capacity =
        u32::try_from(config.run_limit.available_permits()).unwrap_or(u32::MAX);
    let chat = chat::routes(config.chat, config.auth.clone());
    let state = AppState {
        auth: config.auth,
        release: config.release.into(),
        run_limit: config.run_limit,
        run_gate: config.run_gate,
        generation_stub: config.generation_stub,
        generation_checkpoints,
        searches: Arc::default(),
    };
    let router = Router::new()
        .route(
            changelog::PATH,
            changelog::route(config.static_dir.as_deref(), &state.release),
        )
        .route("/api/health", get(health).fallback(get_only))
        .route("/api/auth/login", post(auth::http::login))
        .route("/api/auth/logout", post(auth::http::logout))
        .route("/api/auth/me", get(auth::http::me).fallback(get_only))
        .route(
            "/api/auth/password",
            post(auth::admin::change_password).fallback(auth::admin::post_only),
        )
        .route(
            "/api/admin/accounts",
            get(auth::admin::list)
                .post(auth::admin::create)
                .fallback(auth::admin::get_or_post_only),
        )
        .route(
            "/api/admin/accounts/{username}/disable",
            post(auth::admin::disable).fallback(auth::admin::post_only),
        )
        .route(
            "/api/admin/accounts/{username}/enable",
            post(auth::admin::enable).fallback(auth::admin::post_only),
        )
        .route(
            "/api/admin/accounts/{username}/password",
            post(auth::admin::reset_password).fallback(auth::admin::post_only),
        )
        .route(
            "/api/admin/accounts/{username}/sessions/revoke",
            post(auth::admin::revoke_sessions).fallback(auth::admin::post_only),
        )
        .route(ops::PATH, ops::route(started_at, run_limit_capacity))
        .route("/api/v1/plan", post(plan_request))
        .route("/api/v1/runs", post(run_request))
        .route("/api/v1/search", post(search_request))
        .route("/api/v1/swaps", post(swap_request))
        .route("/api/v1/compare", post(compare_request))
        .route("/api/v1/export", post(export_request))
        .route("/api/v1/replay", post(replay_request))
        .route("/api/v2/forecast", post(v2::forecast))
        .route("/api/v2/plan", post(v2::plan))
        .route("/api/v2/runs", post(v2::run))
        .route("/api/v2/detail", post(v2::detail))
        .route("/api/v2/swaps", post(v2::swaps))
        .route("/api/v2/search", post(v2::search))
        .route("/api/v2/compare", post(v2::compare))
        .route("/api/v2/export", post(v2::export))
        .route("/api/v2/replay", post(v2::replay))
        .route("/api/v3/forecast", post(v3::forecast))
        .route("/api/v3/plan", post(v3::plan))
        .route("/api/v3/runs", post(v3::run))
        .route("/api/v3/detail", post(v3::detail))
        .route("/api/v3/swaps", post(v3::swaps))
        .route("/api/v3/search", post(v3::search))
        .route("/api/v3/compare", post(v3::compare))
        .route("/api/v3/export", post(v3::export))
        .route("/api/v3/replay", post(v3::replay))
        .route(
            "/api/studio/lines-feasibility",
            post(lines_feasibility::check),
        )
        .route("/api/games", get(games::context).post(games::operation))
        .merge(games::asset_routes())
        .merge(lines_scenario::routes())
        .route("/api/studio/seeded-round", post(seeded_round::replay))
        .route("/api/studio/feature-test", post(seeded_round::test_feature))
        .route("/api/studio/playtest/natural", post(playtest::natural))
        .route("/api/studio/par-sheet", post(par_sheet::draft))
        .merge(round_counter::routes())
        .route("/api", any(unknown_api_route))
        .route("/api/", any(unknown_api_route))
        .route("/api/{*path}", any(unknown_api_route))
        .method_not_allowed_fallback(|| async {
            ApiError::new(
                StatusCode::METHOD_NOT_ALLOWED,
                "invalid_run_spec",
                "Send a POST request to this endpoint.",
                None,
            )
        });
    let router = match (config.static_dir, site) {
        (Some(dir), Some(site)) => {
            let files = Arc::new(StaticFiles::new(&dir, site));
            router.fallback(move |request: Request| async move { files.serve(request).await })
        }
        _ => router,
    };
    let router = router
        .merge(jobs::routes())
        .merge(chat)
        .with_state(state)
        .layer(guard)
        .layer(middleware::from_fn(jobs::cache_control));
    Ok(router.layer(middleware::from_fn(changelog::private_responses)))
}

/// The service for a static dir that is known to be valid.
///
/// # Panics
///
/// Panics when `config.static_dir` is set but cannot be served; see [`try_app`].
pub fn app(config: Config) -> Router {
    try_app(config).expect("the static dir can be served")
}

/// The answer to any other method on an endpoint that only reads.
async fn get_only() -> Response {
    let mut response = ApiError::new(
        StatusCode::METHOD_NOT_ALLOWED,
        "method_not_allowed",
        "Send a GET request to this endpoint.",
        None,
    )
    .into_response();
    response
        .headers_mut()
        .insert(ALLOW, HeaderValue::from_static("GET, HEAD"));
    response
}

/// The segments of `path` after percent-escapes are decoded and empty and `.`
/// segments are dropped. `ServeDir` decodes and normalizes the same way, so a
/// path written as `/%61pi`, `//api` or `/./api` means `/api`, and every gate
/// that classifies a path must look at this form.
fn path_segments(path: &str) -> Vec<String> {
    percent_decode_str(path)
        .decode_utf8_lossy()
        .split('/')
        .filter(|segment| !segment.is_empty() && *segment != ".")
        .map(str::to_owned)
        .collect()
}

/// `path` as `/a/b` in its normalized form.
fn normalized_path(path: &str) -> String {
    format!("/{}", path_segments(path).join("/"))
}

/// The normalized `/api/...` path when the first segment of `path` is `api`.
/// Such a path must be caught before it reaches the disk or the guard's
/// exemptions.
fn api_path(path: &str) -> Option<String> {
    let segments = path_segments(path);
    (segments.first().map(String::as_str) == Some("api"))
        .then(|| format!("/{}", segments.join("/")))
}

/// Requires exactly one `Content-Type` header naming `application/json`.
fn require_json(headers: &HeaderMap) -> Result<(), ApiError> {
    let mut content_types = headers.get_all(CONTENT_TYPE).iter();
    let content_type = content_types
        .next()
        .and_then(|header| header.to_str().ok())
        .and_then(|value| value.parse::<mime::Mime>().ok());
    if content_types.next().is_some()
        || !content_type.is_some_and(|value| value.essence_str() == "application/json")
    {
        return Err(ApiError::new(
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "unsupported_media_type",
            "Send application/json with a UTF-8 body.",
            None,
        ));
    }
    Ok(())
}

#[derive(Serialize)]
struct Health<'a> {
    status: &'static str,
    release: &'a str,
}

async fn health(State(state): State<AppState>) -> Result<Response, ApiError> {
    let mut response = encode(&Health {
        status: "ok",
        release: &state.release,
    })?;
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

/// The built Studio. Hashed assets are immutable, everything else is
/// revalidated, and unknown client routes get the index page.
///
/// A request without a session gets only the sign-in page and the files listed
/// in [`Site`]. Studio's pages and code need a session.
struct StaticFiles {
    assets: ServeDir,
    pages: ServeDir<ServeFile>,
    site: Arc<Site>,
}

fn plain_not_found() -> Response {
    let mut response = StatusCode::NOT_FOUND.into_response();
    response
        .headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// Unversioned install resources needed before the visitor signs in.
fn is_install_file(path: &str) -> bool {
    matches!(
        path,
        "/manifest.webmanifest"
            | "/emotiona-192.png"
            | "/emotiona-512.png"
            | "/emotiona-maskable-512.png"
            | "/emotiona-touch-192.png"
    )
}

impl StaticFiles {
    fn new(dir: &Path, site: Arc<Site>) -> Self {
        Self {
            assets: ServeDir::new(dir),
            pages: ServeDir::new(dir).fallback(ServeFile::new(dir.join("index.html"))),
            site,
        }
    }

    /// The sign-in page, for a GET or a HEAD.
    fn sign_in_page(&self, method: &Method) -> Response {
        let page = self.site.sign_in_page();
        let mut response = if *method == Method::HEAD {
            Response::new(Body::empty())
        } else {
            Response::new(Body::from(page.clone()))
        };
        let headers = response.headers_mut();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        headers.insert(CONTENT_LENGTH, page.len().into());
        headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
        headers.insert(VARY, HeaderValue::from_static("Cookie"));
        response
    }

    /// The public offline verifier page, for a GET or a HEAD.
    fn verify_page(&self, method: &Method) -> Response {
        Self::public_page(self.site.verify_page(), method, "no-cache")
    }

    /// The public page that OpenRouter returns to, for a GET or a HEAD. Its
    /// address holds a sign-in code, so no cache may keep it.
    fn connect_page(&self, method: &Method) -> Response {
        Self::public_page(self.site.connect_page(), method, "no-store")
    }

    /// A page that is the same with and without a session.
    fn public_page(page: &Bytes, method: &Method, cache: &'static str) -> Response {
        let mut response = if *method == Method::HEAD {
            Response::new(Body::empty())
        } else {
            Response::new(Body::from(page.clone()))
        };
        let headers = response.headers_mut();
        headers.insert(
            CONTENT_TYPE,
            HeaderValue::from_static("text/html; charset=utf-8"),
        );
        headers.insert(CONTENT_LENGTH, page.len().into());
        headers.insert(CACHE_CONTROL, HeaderValue::from_static(cache));
        response
    }

    async fn serve(&self, request: Request) -> Response {
        if let Some(path) = api_path(request.uri().path()) {
            return unknown_api(&path).into_response();
        }
        let segments = path_segments(request.uri().path());
        let first = segments.first().map(String::as_str);
        let normalized = format!("/{}", segments.join("/"));
        let install_file = is_install_file(&normalized);
        // The build's own bookkeeping is for nobody.
        if first == Some(".vite") {
            return plain_not_found();
        }
        let reads = matches!(*request.method(), Method::GET | Method::HEAD);
        if reads {
            if Site::is_verify_page(&normalized) {
                return self.verify_page(request.method());
            }
            if Site::is_connect_page(&normalized) {
                return self.connect_page(request.method());
            }
            let signed_in = auth::http::has_session(&request);
            if !signed_in && !install_file && !self.site.is_public(&normalized) {
                return if first == Some("assets") {
                    plain_not_found()
                } else {
                    self.sign_in_page(request.method())
                };
            }
            if normalized == "/sign-in" {
                return self.sign_in_page(request.method());
            }
        }
        let is_asset = request.uri().path().starts_with("/assets/");
        let served = if is_asset || install_file {
            self.assets
                .clone()
                .oneshot(request)
                .await
                .map(|r| r.map(Body::new))
        } else {
            self.pages
                .clone()
                .oneshot(request)
                .await
                .map(|r| r.map(Body::new))
        };
        let Ok(mut response) = served; // `ServeDir` never fails.
        let found = response.status().is_success() || response.status() == StatusCode::NOT_MODIFIED;
        if found && normalized == "/manifest.webmanifest" {
            response.headers_mut().insert(
                CONTENT_TYPE,
                HeaderValue::from_static("application/manifest+json"),
            );
        }
        let cache_control = match (found, is_asset) {
            (true, true) => Some("public, max-age=31536000, immutable"),
            (true, false) => Some("no-cache"),
            (false, true) => Some("no-store"),
            (false, false) => None,
        };
        if let Some(value) = cache_control {
            response
                .headers_mut()
                .insert(CACHE_CONTROL, HeaderValue::from_static(value));
        }
        if reads && !is_asset {
            // The same page URL is Studio for a session and sign-in without one.
            response
                .headers_mut()
                .insert(VARY, HeaderValue::from_static("Cookie"));
        }
        response
    }
}

async fn plan_request(request: Request) -> Result<Response, ApiError> {
    handle(request, None, None, |body| {
        let spec = request::decode(body)?;
        encode(&response::Plan::from(plan(&spec)?))
    })
    .await
}

async fn run_request(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle(request, Some(state.run_limit), state.run_gate, |body| {
        let spec = request::decode(body)?;
        let mut draw_buckets = Vec::with_capacity(spec.budget as usize);
        let run = evaluate_with_trace(&spec, |bucket| draw_buckets.push(bucket))?;
        encode(&response::Run::new(run, draw_buckets))
    })
    .await
}

async fn search_request(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle(request, Some(state.run_limit), state.run_gate, |body| {
        let spec = request::decode(body)?;
        let result = search(&spec).map_err(|error| match error {
            SearchError::InvalidRun(error) => ApiError::from(error),
            SearchError::BudgetBelowPool { .. } => ApiError::new(
                StatusCode::UNPROCESSABLE_ENTITY,
                "budget_below_pool",
                "Raise the draw budget or reduce the retained pool size before testing changed odds.",
                Some("/budget"),
            ),
        })?;
        encode(&response::Search::from(result))
    })
    .await
}

async fn swap_request(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle(request, Some(state.run_limit), state.run_gate, |body| {
        let (spec, swaps) = request::decode_swaps(body)?;
        let result = apply_swaps(&spec, &swaps).map_err(swap_error)?;
        encode(&response::Swaps {
            shuffled_seeds: result.shuffled_seeds,
            fingerprint: result.fingerprint,
        })
    })
    .await
}

async fn compare_request(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle(request, Some(state.run_limit), state.run_gate, |body| {
        let (active, baseline) = request::decode_compare(body)?;
        let active = evaluate_edited(&active.spec, &active.swaps)
            .map_err(|error| swap_error(error).under("/active"))?;
        let baseline = evaluate_edited(&baseline.spec, &baseline.swaps)
            .map_err(|error| swap_error(error).under("/baseline"))?;
        encode(&response::Comparison::new(
            compare(&active, &baseline),
            &active,
            &baseline,
        ))
    })
    .await
}

fn swap_error(error: SwapError) -> ApiError {
    match error {
        SwapError::Run(error) => ApiError::from(error).under_spec(),
        SwapError::InvalidPair { index } => ApiError::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_swap",
            "Choose a retained seed and a discarded seed from the same payout bucket.",
            Some(&format!("/swaps/{index}")),
        ),
    }
}

async fn export_request(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle(
        request,
        Some(state.run_limit),
        state.run_gate,
        bundle::export,
    )
    .await
}

async fn replay_request(
    State(state): State<AppState>,
    request: Request,
) -> Result<Response, ApiError> {
    handle_with_limit(
        request,
        Some(state.run_limit),
        state.run_gate,
        MAX_RESPONSE_BYTES,
        bundle::replay,
    )
    .await
}

async fn handle(
    request: Request,
    run_limit: Option<Arc<Semaphore>>,
    run_gate: Option<RunGate>,
    calculate: impl FnOnce(&[u8]) -> Result<Response, ApiError> + Send + 'static,
) -> Result<Response, ApiError> {
    handle_with_limit(request, run_limit, run_gate, MAX_REQUEST_BYTES, calculate).await
}

async fn handle_with_limit(
    request: Request,
    run_limit: Option<Arc<Semaphore>>,
    run_gate: Option<RunGate>,
    request_limit: usize,
    calculate: impl FnOnce(&[u8]) -> Result<Response, ApiError> + Send + 'static,
) -> Result<Response, ApiError> {
    require_json(request.headers())?;
    let body = to_bytes(request.into_body(), request_limit)
        .await
        .map_err(|error| {
            if error
                .source()
                .is_some_and(|cause| cause.is::<http_body_util::LengthLimitError>())
            {
                ApiError::new(
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "request_too_large",
                    if request_limit == MAX_REQUEST_BYTES {
                        "Send only the run inputs in a body of at most 64 KiB."
                    } else if request_limit == MAX_V8_REQUEST_BYTES {
                        "Send the game draft and request inputs in a body of at most 1 MiB + 64 KiB."
                    } else if request_limit == MAX_SYMBOL_FILE_BYTES {
                        "Open an Emotiona symbol JSON file of at most 16 MiB."
                    } else {
                        "Open an Emotiona JSON file of at most 8 MiB."
                    },
                    None,
                )
            } else {
                ApiError::internal()
            }
        })?;

    // The permit moves into the blocking task, so a run keeps its slot until it
    // finishes even if the client disconnects and this future is dropped.
    let permit = run_limit.map(acquire_run).transpose()?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        enter_run(run_gate.as_ref());
        calculate(&body)
    })
    .await
    .map_err(|_| ApiError::internal())?
}

fn encode(value: &impl Serialize) -> Result<Response, ApiError> {
    let bytes = serde_json::to_vec(value).map_err(|_| ApiError::internal())?;
    if bytes.len() > MAX_RESPONSE_BYTES {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "response_too_large",
            "Retry with a smaller draw budget or pool size.",
            None,
        ));
    }
    Ok(([(CONTENT_TYPE, "application/json")], bytes).into_response())
}

fn round_response_too_large() -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "response_too_large",
        "The complete round exceeds the response size limit.",
        None,
    )
}

fn encode_round(round: &impl Serialize) -> Result<Vec<u8>, serde_json::Error> {
    encode_round_with_limit(round, MAX_RESPONSE_BYTES)
}

fn encode_round_with_limit(
    round: &impl Serialize,
    max_bytes: usize,
) -> Result<Vec<u8>, serde_json::Error> {
    struct BoundedBody {
        bytes: Vec<u8>,
        max_bytes: usize,
    }

    impl io::Write for BoundedBody {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if bytes.len() > self.max_bytes - self.bytes.len() {
                return Err(io::Error::other("round response exceeds the byte limit"));
            }
            self.bytes.extend_from_slice(bytes);
            Ok(bytes.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    let mut body = BoundedBody {
        bytes: Vec::new(),
        max_bytes,
    };
    serde_json::to_writer(&mut body, round)?;
    Ok(body.bytes)
}

async fn unknown_api_route(request: Request) -> ApiError {
    unknown_api(request.uri().path())
}

fn unknown_api(path: &str) -> ApiError {
    let mut segments = path.split('/').skip(2);
    if let (Some(version), Some(operation), None) =
        (segments.next(), segments.next(), segments.next())
        && !version.is_empty()
        && match operation {
            "forecast" | "detail" => !matches!(version, "v2" | "v3"),
            "plan" | "runs" | "swaps" | "export" | "replay" | "compare" | "search" => {
                !matches!(version, "v1" | "v2" | "v3")
            }
            _ => false,
        }
    {
        return ApiError::new(
            StatusCode::NOT_FOUND,
            "unsupported_api_version",
            "Use the operation's supported API version.",
            None,
        );
    }
    ApiError::new(
        StatusCode::NOT_FOUND,
        "invalid_run_spec",
        "Use a documented API route, such as /api/v1/plan or /api/v2/forecast.",
        None,
    )
}

#[derive(Debug)]
struct ApiError {
    status: StatusCode,
    body: ErrorBody,
    retry_after: Option<u32>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RoundFailureDetail {
    pub(crate) reason: &'static str,
    pub(crate) math_hash: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) seed_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) session_ref: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) spin_index: Option<u32>,
}

pub(crate) fn seed_hex(seed: emotiona_contract::stream::Seed) -> String {
    let mut out = String::with_capacity(64);
    for byte in seed {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

pub(crate) fn log_round_failure(endpoint: &str, detail: &RoundFailureDetail) {
    eprintln!(
        "round_failure endpoint={endpoint} reason={} math_hash={} seed_ref={} session_ref={} spin_index={}",
        detail.reason,
        detail.math_hash,
        detail.seed_ref.as_deref().unwrap_or("-"),
        detail.session_ref.as_deref().unwrap_or("-"),
        detail
            .spin_index
            .map_or_else(|| "-".to_owned(), |idx| idx.to_string()),
    );
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    code: &'static str,
    message: String,
    path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bucket: Option<usize>,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    unsupported_quota: Option<Box<UnsupportedQuota>>,
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    round_failure: Option<Box<RoundFailureDetail>>,
}

#[derive(Debug, Serialize)]
struct UnsupportedQuota {
    key: String,
    support: &'static str,
}

impl ApiError {
    fn new(
        status: StatusCode,
        code: &'static str,
        message: impl Into<String>,
        path: Option<&str>,
    ) -> Self {
        Self {
            status,
            body: ErrorBody {
                code,
                message: message.into(),
                path: path.map(str::to_owned),
                bucket: None,
                unsupported_quota: None,
                round_failure: None,
            },
            retry_after: None,
        }
    }

    fn with_round_failure(mut self, detail: RoundFailureDetail) -> Self {
        self.body.round_failure = Some(Box::new(detail));
        self
    }

    fn malformed_json() -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "malformed_json",
            "Send a single valid JSON value with unique property names.",
            None,
        )
    }

    fn invalid_spec(path: impl AsRef<str>) -> Self {
        Self::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_run_spec",
            "Correct the indicated field to match the v1 run specification.",
            Some(path.as_ref()),
        )
    }

    fn under(mut self, prefix: &str) -> Self {
        self.body.path = self.body.path.map(|path| format!("{prefix}{path}"));
        self
    }

    fn under_spec(self) -> Self {
        self.under("/spec")
    }

    fn mismatched_game_ids() -> Self {
        Self::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "mismatched_game_ids",
            "Choose a baseline run from the same game as the active run.",
            Some("/baseline/gameId"),
        )
    }

    fn busy() -> Self {
        let mut error = Self::new(
            StatusCode::SERVICE_UNAVAILABLE,
            "service_busy",
            "The service is busy with other runs. Retry after a short wait.",
            None,
        );
        error.retry_after = Some(RETRY_AFTER_SECONDS);
        error
    }

    fn unauthenticated() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "unauthenticated",
            "Sign in to use Emotiona.",
            None,
        )
    }

    fn forbidden_origin() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "forbidden_origin",
            "Send this request from Emotiona itself.",
            None,
        )
    }

    fn forbidden() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Only the root account can manage accounts.",
            None,
        )
    }

    fn invalid_request() -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "invalid_request",
            "Send a JSON object with exactly the documented fields.",
            None,
        )
    }

    fn invalid_username() -> Self {
        Self::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_username",
            "Use 1-32 characters of a-z, 0-9, '.', '_' or '-', starting with a letter or digit.",
            None,
        )
    }

    fn invalid_password() -> Self {
        Self::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "invalid_password",
            "Use a password of 1-1024 bytes.",
            None,
        )
    }

    fn username_taken() -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "username_taken",
            "That username is already taken.",
            None,
        )
    }

    fn account_not_found() -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "account_not_found",
            "No account has that username.",
            None,
        )
    }

    fn root_protected() -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "root_protected",
            "The root account cannot be changed here.",
            None,
        )
    }

    fn incorrect_password() -> Self {
        Self::new(
            StatusCode::FORBIDDEN,
            "incorrect_password",
            "The current password is incorrect.",
            None,
        )
    }

    fn credentials_changed() -> Self {
        Self::new(
            StatusCode::CONFLICT,
            "credentials_changed",
            "The password or account changed during this request. Sign in again.",
            None,
        )
    }

    fn invalid_login() -> Self {
        Self::new(
            StatusCode::BAD_REQUEST,
            "invalid_login",
            "Send a JSON object with a username and a password.",
            None,
        )
    }

    fn invalid_credentials() -> Self {
        Self::new(
            StatusCode::UNAUTHORIZED,
            "invalid_credentials",
            "The username or password is incorrect.",
            None,
        )
    }

    fn too_many_attempts(retry_after_seconds: u64) -> Self {
        let mut error = Self::new(
            StatusCode::TOO_MANY_REQUESTS,
            "too_many_attempts",
            "Too many sign-in attempts. Try again later.",
            None,
        );
        error.retry_after = Some(u32::try_from(retry_after_seconds).unwrap_or(u32::MAX));
        error
    }

    fn internal() -> Self {
        Self::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "internal_error",
            "Retry the request or report the failure if it persists.",
            None,
        )
    }
}

impl From<RunError> for ApiError {
    fn from(error: RunError) -> Self {
        let (code, message, path, bucket) = match error {
            RunError::EmptyPool => (
                "empty_pool",
                "Request at least one retained seed.",
                Some("/poolSize"),
                None,
            ),
            RunError::InfeasibleTargets => (
                "infeasible_targets",
                "Revise the RTP and hit targets or pool size.",
                None,
                None,
            ),
            RunError::InvalidQuotaTotal => (
                "invalid_quota_total",
                "Make the fixed counts total the pool size or use fitted quotas.",
                Some("/quotas/counts"),
                None,
            ),
            RunError::InvalidThresholds => (
                "invalid_thresholds",
                "Use nondecreasing probabilities in [0, 1] ending at 1.",
                Some("/thresholds"),
                None,
            ),
            RunError::UnsuppliedQuota { bucket } => (
                "unsupplied_quota",
                "Give the affected bucket positive probability or remove its quota.",
                Some("/thresholds"),
                Some(bucket),
            ),
            RunError::EstimateOverflow => (
                "estimate_overflow",
                "Increase the limiting bucket's probability or reduce its quota.",
                Some("/thresholds"),
                None,
            ),
            RunError::SeedRangeOverflow => (
                "seed_range_overflow",
                "Lower the starting seed or draw budget.",
                Some("/seed"),
                None,
            ),
        };
        let mut result = Self::new(StatusCode::UNPROCESSABLE_ENTITY, code, message, path);
        result.body.bucket = bucket;
        result
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let mut response = (self.status, Json(ErrorEnvelope { error: self.body })).into_response();
        if let Some(seconds) = self.retry_after {
            response.headers_mut().insert(RETRY_AFTER, seconds.into());
        }
        response
    }
}

#[derive(Serialize)]
struct ErrorEnvelope {
    error: ErrorBody,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn limits_serialized_response_inclusively() {
        // A valid v1 response fits under the cap even at both maximum array lengths.
        // Exercise the same encoder directly to cover the exact enforced boundary.
        let value = "a".repeat(MAX_RESPONSE_BYTES - 2);
        let response = encode(&value).unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[CONTENT_TYPE], "application/json");
        let error = encode(&(value + "a")).unwrap_err();
        assert_eq!(error.status, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(error.body.code, "response_too_large");
    }
}
