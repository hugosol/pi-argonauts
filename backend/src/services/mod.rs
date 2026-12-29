mod job;
mod links;
mod runtime;
mod store;

use std::{convert::Infallible, sync::Arc};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{StatusCode, header},
    middleware::{self, Next},
    response::{
        IntoResponse, Response, Sse,
        sse::{Event, KeepAlive},
    },
    routing::{get, post, put},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::{
    AppState,
    controllers::{extractors::system::LocalBrowser, rejected, rejected_owned},
};
pub(crate) use runtime::Services;
use store::Config;

type Result<T, E = Error> = std::result::Result<T, E>;

enum Error {
    Invalid(&'static str),
    Proxy(&'static str),
    Conflict(&'static str),
    Failed(&'static str),
    Exit(u32),
    Missing,
    Storage,
}

impl IntoResponse for Error {
    fn into_response(self) -> Response {
        match self {
            Self::Invalid(message) => rejected(StatusCode::BAD_REQUEST, "invalid-service", message),
            Self::Proxy(message) => rejected(StatusCode::BAD_REQUEST, "service-proxy", message),
            Self::Conflict(message) => rejected(StatusCode::CONFLICT, "service-conflict", message),
            Self::Failed(message) => rejected(StatusCode::BAD_GATEWAY, "command-failed", message),
            Self::Exit(code) => {
                rejected_owned(StatusCode::BAD_GATEWAY, "command-exit", format!("命令退出码：{code}。"))
            }
            Self::Missing => rejected(StatusCode::NOT_FOUND, "service-not-found", "服务不存在。"),
            Self::Storage => rejected(
                StatusCode::INTERNAL_SERVER_ERROR,
                "service-storage",
                "读写服务配置失败。",
            ),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct View {
    id: String,
    #[serde(flatten)]
    config: Config,
    managed: bool,
    busy: bool,
    can_open: bool,
}

#[derive(Serialize)]
struct List {
    services: Vec<View>,
}

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/services", get(list).post(create))
        .route("/api/services/events", get(events))
        .route("/api/services/{id}", put(update).patch(update_proxy).delete(remove))
        .route("/api/services/{id}/start", post(start))
        .route("/api/services/{id}/stop", post(stop))
        .route("/api/services/{id}/links", post(open_links))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .layer(middleware::from_fn(browser_access))
}

// The LAN can manage commands. Unrelated sites opened in that browser cannot.
async fn browser_access(request: Request, next: Next) -> Response {
    let headers = request.headers();
    if headers
        .get("sec-fetch-site")
        .is_some_and(|v| v != "same-origin" && v != "none")
        || headers.get(header::ORIGIN).is_some_and(|origin| {
            let Some(host) = headers.get(header::HOST).and_then(|s| s.to_str().ok()) else {
                return true;
            };
            origin != format!("http://{host}").as_str() && origin != format!("https://{host}").as_str()
        })
    {
        return rejected(StatusCode::FORBIDDEN, "cross-origin", "请从主界面操作服务。");
    }
    let mut response = next.run(request).await;
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, header::HeaderValue::from_static("no-store"));
    response
}

async fn list(State(state): State<AppState>) -> Result<Json<List>> {
    let store = state.services;
    let services = store
        .all()
        .await?
        .into_iter()
        .map(|(id, config)| store.view(id, config))
        .collect();
    Ok(Json(List { services }))
}

async fn events(State(state): State<AppState>) -> Response {
    let mut rx = state.services.changed.subscribe();
    rx.mark_changed();
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.changed().await.ok()?;
        Some((Ok::<_, Infallible>(Event::default().data("changed")), rx))
    });
    Sse::new(stream).keep_alive(KeepAlive::default()).into_response()
}

async fn create(State(state): State<AppState>, Json(mut config): Json<Config>) -> Result<Json<Value>> {
    config.normalize()?;
    state.services.save(None, config).await?;
    Ok(Json(json!({})))
}

async fn update(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(mut config): Json<Config>,
) -> Result<Json<Value>> {
    config.normalize()?;
    apply_update(state.services, id, |mut previous| {
        previous.name.clone_from(&config.name);
        previous.description.clone_from(&config.description);
        let commands_changed = previous != config;
        (config, commands_changed)
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ProxyChange {
    use_proxy: bool,
}

async fn update_proxy(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(change): Json<ProxyChange>,
) -> Result<Json<Value>> {
    // Merge under the same reservation as command execution, never from a stale list row.
    apply_update(state.services, id, |mut current| {
        let changed = current.use_proxy != change.use_proxy;
        current.use_proxy = change.use_proxy;
        (current, changed)
    })
    .await
}

async fn apply_update(
    store: Arc<Services>,
    id: String,
    edit: impl FnOnce(Config) -> (Config, bool),
) -> Result<Json<Value>> {
    let op = store.claim(id.clone())?;
    let (config, commands_changed) = edit(store.get(id.clone()).await?);
    if commands_changed && op.managed() {
        return Err(Error::Conflict("托管中只能修改名称和说明。"));
    }
    tokio::spawn(async move {
        store.save(Some(id), config).await?;
        if commands_changed {
            op.clear_links();
        }
        Ok(Json(json!({})))
    })
    .await
    .map_err(|_| Error::Storage)?
}

async fn remove(State(state): State<AppState>, Path(id): Path<String>) -> Result<Json<Value>> {
    let store = state.services;
    let op = store.claim(id.clone())?;
    if op.managed() {
        return Err(Error::Conflict("请先停止托管进程。"));
    }
    tokio::spawn(async move {
        store.delete(id).await?;
        op.clear_links();
        Ok(Json(json!({})))
    })
    .await
    .map_err(|_| Error::Storage)?
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Empty {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Stop {
    confirm_unmanaged: bool,
}

enum Action {
    Start,
    Stop(Stop),
    Links(LocalBrowser),
}

async fn execute(store: Arc<Services>, id: String, action: Action) -> Result<Json<Value>> {
    let op = store.claim(id.clone())?;
    let config = store.get(id).await?;
    store.changed.send_replace(());
    // The command owns its reservation even if the requesting browser disconnects.
    tokio::task::spawn_blocking(move || {
        match action {
            Action::Start => op.start(&config)?,
            Action::Stop(stop) => op.stop(&config, stop.confirm_unmanaged)?,
            Action::Links(LocalBrowser(local)) => {
                let urls = op.links(config)?;
                let local_ips = links::local_ips(&urls);
                return Ok(Json(json!({ "urls": urls, "localBrowser": local, "localIps": local_ips })));
            }
        }
        Ok(Json(json!({})))
    })
    .await
    .map_err(|_| Error::Failed("未能确认命令执行结果。"))?
}

async fn start(State(state): State<AppState>, Path(id): Path<String>, _: Json<Empty>) -> Result<Json<Value>> {
    execute(state.services, id, Action::Start).await
}

async fn stop(State(state): State<AppState>, Path(id): Path<String>, Json(stop): Json<Stop>) -> Result<Json<Value>> {
    execute(state.services, id, Action::Stop(stop)).await
}

async fn open_links(
    State(state): State<AppState>,
    Path(id): Path<String>,
    browser: LocalBrowser,
    _: Json<Empty>,
) -> Result<Json<Value>> {
    execute(state.services, id, Action::Links(browser)).await
}
