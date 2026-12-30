//! Browser actions use the same bundled SDK and active file as the running Agents.
mod worker;

use std::time::Duration;

use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, State, rejection::JsonRejection},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{Mutex, watch};

use super::Runtime;
use crate::{
    AppState, Config,
    config::{AuthMode, ModelLoginConfig},
    controllers::rejected,
    security::{Entry, LocalBrowser},
};
use worker::{Command, Reply, Worker};

pub(super) struct Login {
    pub(super) config: ModelLoginConfig,
    pending_mode: Mutex<Option<AuthMode>>,
    authorization: Mutex<Option<Authorization>>,
}

impl Login {
    pub(super) fn new(config: &Config) -> Self {
        Self {
            config: ModelLoginConfig::new(config),
            pending_mode: Mutex::new(None),
            authorization: Mutex::new(None),
        }
    }
}

pub(super) fn routes() -> Router<AppState> {
    Router::new()
        .route("/api/model-login", get(status).post(update))
        .layer(DefaultBodyLimit::max(16 * 1024))
}

#[derive(Clone, Copy)]
struct Problem(&'static str, &'static str);

const UNAVAILABLE: Problem = Problem("login-unavailable", "无法使用 pi-durable 登录，请检查 Node.js 和宿主文件。");
const TIMEOUT: Problem = Problem("login-timeout", "操作超时，请检查登录状态。");
const BUSY: Problem = Problem("login-busy", "已有 Codex 授权正在进行，请先完成或取消。");
const EXPIRED: Problem = Problem("login-expired", "本次授权已结束，请重新登录。");

impl IntoResponse for Problem {
    fn into_response(self) -> Response {
        let status = match self.0 {
            "login-unavailable" | "auth-file" | "proxy-configuration" => StatusCode::SERVICE_UNAVAILABLE,
            "login-busy" | "mode-save" => StatusCode::CONFLICT,
            "login-timeout" => StatusCode::GATEWAY_TIMEOUT,
            "borrowed" | "mode-readonly" => StatusCode::FORBIDDEN,
            _ => StatusCode::BAD_REQUEST,
        };
        rejected(status, self.0, self.1)
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Provider {
    id: String,
    name: String,
    api_key: bool,
    credential: Option<Credential>,
    models: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Credential {
    ApiKey,
    Oauth,
}

async fn status(State(state): State<AppState>, Extension(entry): Extension<Entry>) -> Json<Value> {
    let runtime = &state.pi_durable;
    let login = &runtime.login;
    let (mut providers, problem) = match Worker::run(runtime, Command::List).await {
        Ok(Reply::Done { providers }) => (providers, None),
        Ok(_) => (Vec::new(), Some(UNAVAILABLE.1)),
        Err(problem) => (Vec::new(), Some(problem.1)),
    };
    if !entry.local {
        providers.retain(|provider| provider.credential.is_some());
        for provider in &mut providers {
            provider.models.clear();
        }
    }
    let auth_file = login.config.display_file().filter(|_| entry.local);
    Json(json!({
        "mode": login.config.mode,
        "pendingMode": *login.pending_mode.lock().await,
        "local": entry.local,
        "canSwitch": entry.local && login.config.can_switch(),
        "authFile": auth_file,
        "providers": providers,
        "problem": problem,
    }))
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase", deny_unknown_fields)]
enum Action {
    Mode { mode: AuthMode },
    Key { provider: String, key: String, account_id: Option<String>, gateway_id: Option<String> },
    Logout { provider: String },
    Test { provider: String, model: String },
    Codex,
    Poll { id: String },
    Callback { id: String, url: String },
    Cancel { id: String },
}

type ResultBody = Result<Json<Value>, Problem>;

fn done() -> Json<Value> {
    Json(json!({"status":"done"}))
}

async fn update(
    State(state): State<AppState>,
    Extension(LocalBrowser(browser)): Extension<LocalBrowser>,
    body: Result<Json<Action>, JsonRejection>,
) -> ResultBody {
    let Json(action) = body.map_err(|_| Problem("invalid-request", "模型登录请求无效。"))?;
    let runtime = state.pi_durable;
    let login = &runtime.login;
    match action {
        Action::Mode { mode } => {
            if !login.config.can_switch() {
                return Err(Problem("mode-readonly", "当前部署无法保存凭据模式。"));
            }
            let mut pending = login.pending_mode.lock().await;
            if pending.unwrap_or(login.config.mode) != mode {
                login.config.save_mode(mode).await.map_err(|_| Problem("mode-save", "未能保存凭据模式，请检查本机配置是否已被修改或不可写。"))?;
                *pending = (mode != login.config.mode).then_some(mode);
            }
            return Ok(done());
        }
        Action::Test { provider, model } => {
            Worker::run(&runtime, Command::Test { provider, model }).await?;
            return Ok(done());
        }
        _ if login.config.mode != AuthMode::Managed => {
            return Err(Problem("borrowed", "借用模式下请在 Pi 中管理模型凭据。"));
        }
        _ => {}
    }

    let mut active = login.authorization.lock().await;
    let (id, command) = match action {
        Action::Poll { id } => (id, None),
        Action::Callback { id, url } => (id, Some(Command::Callback { url })),
        Action::Cancel { id } => (id, Some(Command::Cancel)),
        _ if active.as_ref().is_some_and(|a| !a.task.is_finished()) => return Err(BUSY),
        Action::Codex => {
            let id = crate::agent_host::secure_id().map_err(|_| UNAVAILABLE)?;
            let (flow, url) = Authorization::start(&runtime, browser, id.clone()).await?;
            *active = Some(flow);
            return Ok(Json(json!({"status":"pending", "id":id, "url":url})));
        }
        Action::Key { provider, key, account_id, gateway_id } => {
            Worker::run(&runtime, Command::Key { provider, key, account_id, gateway_id }).await?;
            return Ok(done());
        }
        Action::Logout { provider } => {
            Worker::run(&runtime, Command::Logout { provider }).await?;
            return Ok(done());
        }
        Action::Mode { .. } | Action::Test { .. } => unreachable!(),
    };
    let flow = active.as_mut().filter(|a| a.id == id && a.browser.same_channel(&browser)).ok_or(EXPIRED)?;
    let cancel = matches!(command, Some(Command::Cancel));
    if !flow.task.is_finished() {
        if let Some(command) = command {
            flow.input.try_send(command).map_err(|_| BUSY)?;
        }
        if !cancel {
            return Ok(Json(json!({"status":"pending", "id":id})));
        }
    }
    let result = (&mut flow.task).await;
    *active = None;
    match result.map_err(|_| UNAVAILABLE)? {
        Err(Problem("cancelled", _)) if cancel => Ok(done()),
        other => other.map(|_| done()),
    }
}

// The SDK owns localhost:1455. Only the initiating browser may finish this attempt.
struct Authorization {
    id: String,
    browser: watch::Receiver<bool>,
    input: tokio::sync::mpsc::Sender<Command>,
    task: tokio::task::JoinHandle<Result<(), Problem>>,
}

impl Authorization {
    async fn start(runtime: &Runtime, browser: watch::Receiver<bool>, id: String) -> Result<(Self, String), Problem> {
        let mut worker = Worker::start(runtime, Command::Codex)?;
        let Reply::Pending { url } = worker.next(Duration::from_secs(30)).await? else { return Err(UNAVAILABLE) };
        let (input, mut commands) = tokio::sync::mpsc::channel(1);
        let mut revoked = browser.clone();
        let task = tokio::spawn(async move {
            let deadline = tokio::time::sleep(Duration::from_secs(600));
            tokio::pin!(deadline);
            loop {
                let command = tokio::select! {
                    result = worker.receive() => return result.map(|_| ()),
                    _ = &mut deadline => return Err(TIMEOUT),
                    _ = revoked.wait_for(|value| *value) => return Err(EXPIRED),
                    command = commands.recv() => command.ok_or(EXPIRED)?,
                };
                let cancel = matches!(command, Command::Cancel);
                worker.send(command).await?;
                if cancel {
                    return worker.next(Duration::from_secs(3)).await.map(|_| ());
                }
            }
        });
        Ok((Self { id, browser, input, task }, url))
    }
}
