//! The only network boundary for both the normal and configuration-only applications.
mod credentials;
mod policy;
mod remote;

use std::{io::BufRead, sync::Arc, time::Instant};

use anyhow::Result;
use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::{delete, get, post},
};
use serde::Deserialize;
use serde_json::json;
use tokio::{net::TcpListener, sync::Semaphore};

use self::{credentials::Credentials, remote::Remote};
use crate::{AppState, Config, config::ConfigOnly};

#[derive(Clone, Copy)]
pub(crate) struct Entry {
    pub(crate) local: bool,
}

#[derive(Clone)]
pub(crate) struct LocalBrowser(pub(crate) tokio::sync::watch::Receiver<bool>);

struct Access {
    credentials: Credentials,
    remote: Option<Arc<Remote>>,
    local_origin: String,
    localhost: String,
    temporary: bool,
    attempts: std::sync::Mutex<(Instant, u32)>,
    expensive: Semaphore,
    streams: Arc<Semaphore>,
}

impl Access {
    fn new(
        credentials: Credentials,
        remote: Option<Arc<Remote>>,
        port: u16,
        temporary: bool,
    ) -> Arc<Self> {
        let suffix = if port == 80 {
            String::new()
        } else {
            format!(":{port}")
        };
        Arc::new(Self {
            credentials,
            remote,
            local_origin: format!("http://127.0.0.1{suffix}"),
            localhost: format!("http://localhost{suffix}"),
            temporary,
            attempts: std::sync::Mutex::new((Instant::now(), 0)),
            expensive: Semaphore::new(8),
            streams: Arc::new(Semaphore::new(64)),
        })
    }

    fn owner_link(&self) -> Result<()> {
        let (secret, _) = self.credentials.link(true)?;
        println!(
            "[pi-argonauts] Sign in (10 min): {}/#login={secret}",
            self.local_origin
        );
        if let Some(origin) = self.remote.as_ref().and_then(|r| r.origin()) {
            println!("[pi-argonauts] Remote sign in (10 min): {origin}/#login={secret}");
        }
        Ok(())
    }

    // Recovery is a command on the owner's existing process console, never an HTTP route.
    fn start(self: Arc<Self>, app: Router) -> Result<Router> {
        self.owner_link()?;
        println!("[pi-argonauts] Type login here to renew the single-use sign-in link.");
        let access = Arc::downgrade(&self);
        std::thread::Builder::new()
            .name("login-console".into())
            .spawn(move || {
                for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                    if line.trim() != "login" {
                        continue;
                    }
                    let Some(access) = access.upgrade() else {
                        break;
                    };
                    if access.owner_link().is_err() {
                        eprintln!("[pi-argonauts] 无法签发登录链接。");
                    }
                }
            })?;
        Ok(self.protect(app))
    }

    fn protect(self: Arc<Self>, app: Router) -> Router {
        let mut routes = Router::new()
            .route("/api/security/exchange", post(exchange))
            .route("/api/security/me", get(me))
            .route("/api/security/logout", post(logout));
        if self.remote.is_some() {
            routes = routes
                .route("/api/security/credentials", get(list))
                .route("/api/security/credentials/{id}", delete(revoke))
                .route("/api/security/logout-all", post(logout_all))
                .route("/api/security/tokens", post(create_token))
                .route("/api/security/link", post(create_link))
                .route(
                    "/api/security/remote",
                    get(remote_status).put(update_remote),
                )
                .route("/api/security/remote/refresh", post(refresh_remote));
        }
        let routes = routes
            .layer(DefaultBodyLimit::max(8192))
            .with_state(self.clone());
        policy::secure(app.merge(routes), self)
    }
}

/// Attach after binding so host checks and sign-in links use the actual port, including port zero.
pub async fn normal(
    app: Router,
    state: &AppState,
    config: &Config,
    listener: &TcpListener,
) -> Result<Router> {
    let port = listener.local_addr()?.port();
    let credentials = Credentials::load(Some(state.database.clone())).await?;
    let remote = Remote::load(state.database.clone(), config.tailscale_executable(), port).await?;
    Access::new(credentials, Some(remote), port, false).start(app)
}

/// A bad configuration must not create a new login database at a guessed path.
pub async fn config_only(page: ConfigOnly, listener: &TcpListener) -> Result<Router> {
    let db = page
        .security_directory()
        .filter(|path| path.join("pi-argonauts.db").is_file())
        .and_then(|path| crate::database::open_existing(&path).ok());
    let credentials = if let Some(db) = db {
        Credentials::load(Some(db.into())).await.ok()
    } else {
        None
    };
    let temporary = credentials.is_none();
    let credentials = match credentials {
        Some(credentials) => credentials,
        None => {
            eprintln!("[pi-argonauts] 持久登录不可用。仅允许本机临时登录查看配置，重启失效。");
            Credentials::load(None).await?
        }
    };
    Access::new(credentials, None, listener.local_addr()?.port(), temporary)
        .start(page.into_router())
}

type Session = State<Arc<Access>>;
#[derive(Clone)]
struct LoginId(String);

fn error(status: StatusCode, message: &'static str) -> Response {
    (status, Json(json!({"message": message}))).into_response()
}
fn unauthorized() -> Response {
    error(StatusCode::UNAUTHORIZED, "请使用有效的登录链接重新登录。")
}
fn denied() -> Response {
    error(StatusCode::FORBIDDEN, "此入口不允许该请求。")
}
fn unavailable(_: anyhow::Error) -> Response {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "安全设置操作失败，请检查本机运行数据。",
    )
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Exchange {
    token: String,
    label: String,
}

fn valid_label(label: &str) -> bool {
    !label.trim().is_empty() && label.len() <= 256 && !label.contains(char::is_control)
}

async fn exchange(State(access): Session, Json(input): Json<Exchange>) -> Response {
    if !valid_label(&input.label) {
        return error(StatusCode::BAD_REQUEST, "请填写有效的浏览器名称。");
    }
    match access
        .credentials
        .exchange(&input.token, input.label.trim())
        .await
    {
        Ok(Some(token)) => {
            Json(json!({"token":token, "temporary":access.temporary})).into_response()
        }
        Ok(None) => unauthorized(),
        Err(err) => unavailable(err),
    }
}

async fn me(
    State(access): Session,
    Extension(entry): Extension<Entry>,
    Extension(id): Extension<LoginId>,
) -> Response {
    Json(json!({"id":id.0, "local":entry.local, "temporary":access.temporary, "configOnly":access.remote.is_none()})).into_response()
}
async fn list(State(access): Session) -> Response {
    Json(json!({"credentials": access.credentials.list().await})).into_response()
}
async fn logout(State(access): Session, Extension(id): Extension<LoginId>) -> Response {
    revoke(State(access), Path(id.0)).await
}
async fn revoke(State(access): Session, Path(id): Path<String>) -> Response {
    match access.credentials.revoke(&id).await {
        Ok(true) => StatusCode::NO_CONTENT.into_response(),
        Ok(false) => error(StatusCode::NOT_FOUND, "该凭据已不存在。"),
        Err(err) => unavailable(err),
    }
}
async fn logout_all(State(access): Session) -> Response {
    match access.credentials.revoke_browsers().await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(err) => unavailable(err),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Label {
    label: String,
}
async fn create_token(State(access): Session, Json(input): Json<Label>) -> Response {
    if !valid_label(&input.label) {
        return error(StatusCode::BAD_REQUEST, "请填写有效的凭据名称。");
    }
    match access.credentials.issue_api(input.label.trim()).await {
        Ok(token) => Json(json!({"token":token})).into_response(),
        Err(err) => unavailable(err),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Link {
    remote: bool,
}
async fn create_link(State(access): Session, Json(input): Json<Link>) -> Response {
    let external;
    let origin = if input.remote {
        external = access.remote.as_ref().and_then(|r| r.origin());
        let Some(origin) = external.as_deref() else {
            return error(StatusCode::CONFLICT, "远程入口尚未就绪。");
        };
        origin
    } else {
        &access.local_origin
    };
    match access.credentials.link(false) {
        Ok((token, expires)) => {
            Json(json!({"url":format!("{origin}/#login={token}"),"expiresAt":expires}))
                .into_response()
        }
        Err(err) => unavailable(err),
    }
}
async fn remote_status(State(access): Session) -> Response {
    let Some(remote) = &access.remote else {
        return denied();
    };
    Json(remote.status()).into_response()
}
async fn update_remote(
    State(access): Session,
    Extension(entry): Extension<Entry>,
    Json(input): Json<remote::Update>,
) -> Response {
    let Some(remote) = &access.remote else {
        return denied();
    };
    if !entry.local {
        return denied();
    }
    match remote.update(input).await {
        Ok(status) => Json(status).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"message":err.to_string()})),
        )
            .into_response(),
    }
}
async fn refresh_remote(State(access): Session, Extension(entry): Extension<Entry>) -> Response {
    let Some(remote) = &access.remote else {
        return denied();
    };
    if !entry.local {
        return denied();
    }
    Json(remote.refresh().await).into_response()
}

#[cfg(test)]
mod tests;
