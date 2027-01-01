use std::convert::Infallible;
use axum::{Json, extract::{Query, State}, http::{HeaderMap, StatusCode}, response::{IntoResponse, Response, sse::{Event, KeepAlive, Sse}}};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use crate::sessions::{conversation, reader::ReadError, viewer::{self, ViewerSnapshot}};
use std::sync::Arc;
use super::{extractors::system::{LocalSessionSource, SessionEventBody}, responses::HttpError};
use crate::{AppState, sessions::{self, SessionView, observation::{Observation, ObservationEvent}}, shutdown::ShutdownView};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ConversationQuery {
    harness: String,
    session_id: String,
    limit: Option<usize>,
    from: Option<String>,
    #[serde(default)]
    view: sessions::reader::View,
}

pub(crate) async fn conversation(State(state): State<AppState>, Query(query): Query<ConversationQuery>) -> Response {
    use conversation::Error::{Pending, Read, Unknown, Unlocated};
    let limit = query.limit.unwrap_or(40).max(1);
    let result = conversation::read(&state, query.harness, query.session_id, query.view, limit, query.from).await;
    let response = match result {
        Ok(page) => Json(page).into_response(),
        Err(error) => {
            let (status, code, message) = match error {
                Unknown => (StatusCode::NOT_FOUND, "unknown", "未找到这条原生会话记录。"),
                Unlocated => (StatusCode::NOT_FOUND, "unlocated", "未记录可核验的原生会话文件路径。"),
                Pending => (StatusCode::NOT_FOUND, "pending", "启动时尚未落盘，当前找不到会话文件。请在终端产生消息后刷新，或检查文件是否已移动。"),
                Read(ReadError::Missing) => (StatusCode::NOT_FOUND, "missing", "原生会话文件不存在或已移动。"),
                Read(ReadError::Unreadable) => (StatusCode::UNPROCESSABLE_ENTITY, "unreadable", "无法读取原生会话记录，请检查文件和访问权限。"),
                Read(ReadError::Identity) => (StatusCode::CONFLICT, "identity", "原生会话身份与保存的记录不符。"),
                Read(ReadError::Invalid) => (StatusCode::UNPROCESSABLE_ENTITY, "invalid", "原生会话文件损坏，无法解析完整记录。"),
                Read(ReadError::Branch) => (StatusCode::UNPROCESSABLE_ENTITY, "branch", "原生会话分支异常，无法还原完整对话。"),
            };
            super::rejected(status, code, message)
        }
    };
    ([(axum::http::header::CACHE_CONTROL, "no-store")], response).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Reply {
    harness: String,
    session_id: String,
    text: String,
}

pub(crate) async fn reply(State(state): State<AppState>, Json(request): Json<Reply>) -> Response {
    let status = conversation::reply(&state, request.harness, request.session_id, &request.text).await;
    Json(serde_json::json!({"status": status})).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Focus {
    harness: String,
    session_id: String,
    focus_id: String,
}

pub(crate) async fn focus(
    State(state): State<AppState>, request: Result<Json<Focus>, axum::extract::rejection::JsonRejection>,
) -> Response {
    use crate::{agent_host::HostError, sessions::ControlError::*};
    let Ok(Json(request)) = request else {
        return super::rejected(StatusCode::BAD_REQUEST, "invalid-focus", "请指定当前会话和对应的定位标识。");
    };
    let result = state.sessions.focus_native(&request.harness, &request.session_id, &request.focus_id).await;
    let (status, code, message) = match result {
        Ok(()) => return Json(serde_json::json!({"focused":true})).into_response(),
        Err(Offline) => (StatusCode::CONFLICT, "session-offline", "会话已离线或已切换，未发送定位命令。"),
        Err(Unavailable) => (StatusCode::CONFLICT, "focus-unavailable", "登记已变化或当前会话没有可定位的 Herdr Tab。"),
        Err(Unverified) => (StatusCode::CONFLICT, "focus-unverified", "无法核实该会话的原生身份或进程归属，未发送定位命令。"),
        Err(Changed | Host(HostError::NativeSessionMismatch)) => (StatusCode::CONFLICT, "session-changed", "核验期间会话已变化或离线，未发送定位命令。"),
        Err(Host(HostError::CommandFailed { .. })) => (StatusCode::BAD_GATEWAY, "focus-refused", "Herdr 无法确认目标或定位结果，请检查服务主机上的终端。"),
        Err(Host(_)) => (StatusCode::BAD_GATEWAY, "focus-unconfirmed", "无法确认定位结果，请检查服务主机上的 Herdr。"),
    };
    super::rejected(status, code, message)
}

pub(crate) async fn viewer(
    State(state): State<AppState>, request: Result<Json<viewer::Command>, axum::extract::rejection::JsonRejection>,
) -> Response {
    let response = match request {
        Err(error) => error.into_response(),
        Ok(Json(command)) => match viewer::execute(state, command).await {
            Ok(result) => Json(result).into_response(),
            Err(snapshot) => (StatusCode::CONFLICT, Json(snapshot)).into_response(),
        },
    };
    ([(axum::http::header::CACHE_CONTROL, "no-store")], response).into_response()
}

pub(crate) async fn post_session_event(State(state): State<AppState>, _: LocalSessionSource, headers: HeaderMap, SessionEventBody(event): SessionEventBody) -> Response {
    let credentials = match super::extractors::system::credentials(&headers) {
        Ok(credentials) => credentials,
        Err(error) => return HttpError(error).into_response(),
    };
    match sessions::accept_event(state, event, credentials).await {
        Ok(accepted) => ([(axum::http::header::CACHE_CONTROL, "no-store")], Json(accepted)).into_response(),
        Err(error) => HttpError(error).into_response(),
    }
}

/// 重连提示：每次（重）连的**首帧**带上它，浏览器断线后约 2s 重新连上。
///
/// 首帧是快照，提示就挂在同一帧上（SSE 允许 `retry` 与 `event`/`data` 同帧），于是「第一帧必为
/// `snapshot`」与「首帧带重连提示」同时成立，不需要先发一帧什么也不带的控制帧。
const SSE_RETRY: std::time::Duration = std::time::Duration::from_secs(2);

/// 长连接的 keep-alive 间隔：没有帧可推时约每 15s 发一个注释帧，只读连接不被中间设备掐断。
///
/// keep-alive 只是心跳，不携带任何内容，也不是命名事件：页面不因它改变视图。
const SSE_KEEP_ALIVE: std::time::Duration = std::time::Duration::from_secs(15);

/// 命名事件 `snapshot`：每次（重）连的第一帧，会话、关机状态与 viewer 的全量视图。
const SNAPSHOT_EVENT: &str = "snapshot";

/// 命名事件 `upsert`：某个会话被建行、注销之外地发生了变化。
const UPSERT_EVENT: &str = "upsert";

/// 命名事件 `remove`：某个会话被注销。
const REMOVE_EVENT: &str = "remove";

/// 命名事件 `shutdown`：关机状态发生了变化（携带完整关机状态）。
const SHUTDOWN_EVENT: &str = "shutdown";

const VIEWER_EVENT: &str = "viewer";

/// 连接和落后恢复都发送同一份完整快照。
#[derive(Debug, Serialize)]
struct SnapshotData {
    /// 全部会话的视图，按注册顺序升序。
    sessions: Vec<SessionView>,
    /// 当前完整的关机状态。
    shutdown: ShutdownView,
    viewer: Arc<ViewerSnapshot>,
}

/// `upsert` 帧的内容：变化后的那**一个**会话视图。
#[derive(Debug, Serialize)]
struct UpsertData {
    /// 变化后的会话视图。
    session: SessionView,
}

/// `remove` 帧的内容：被注销的会话身份。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct RemoveData {
    agent_id: String,
    harness: String,
    session_id: String,
}

/// `shutdown` 帧的内容：完整关机状态（与首帧里的那一份同一形状）。
#[derive(Debug, Serialize)]
struct ShutdownData {
    /// 当前完整的关机状态。
    shutdown: ShutdownView,
}

/// 帧流的一项：帧的组装不可能失败，因此流的错误类型是 [`Infallible`]。
fn stream_item(event: Event) -> Result<Event, Infallible> {
    Ok(event)
}

/// 组装一帧命名事件。
///
/// viewer 自带版本号，观察流不依赖 `id:` 游标字段。
fn named_event(name: &'static str, data: &impl Serialize) -> Event {
    Event::default()
        .event(name)
        .json_data(data)
        .expect("观察帧只含字符串、数字与布尔，序列化不会失败")
}

/// 把写入侧发布的一帧增量转成下发帧。
fn frame_event(frame: Observation) -> Event {
    match frame {
        Observation::SessionUpsert(view) => {
            named_event(UPSERT_EVENT, &UpsertData { session: view })
        }
        Observation::SessionRemove { agent_id, harness, session_id } => {
            named_event(REMOVE_EVENT, &RemoveData { agent_id, harness, session_id })
        }
        Observation::Viewer(view) => named_event(VIEWER_EVENT, &view),
        Observation::Shutdown(view) => {
            named_event(SHUTDOWN_EVENT, &ShutdownData { shutdown: view })
        }
    }
}

/// 把一份快照转成下发帧。
///
/// 首帧与「订阅者落后太多」的重发走的是同一个形状，因此重连与重发在页面上是同一条收敛路径。
fn snapshot_event(sessions: Vec<SessionView>, shutdown: ShutdownView, viewer: Arc<ViewerSnapshot>) -> Event {
    named_event(SNAPSHOT_EVENT, &SnapshotData { sessions, shutdown, viewer }).retry(SSE_RETRY)
}

pub(crate) async fn sse_observation(State(state): State<AppState>) -> Response {
    let stream = sessions::observation::observe(&state).await.map(|event| stream_item(match event {
        ObservationEvent::Snapshot { sessions, shutdown, viewer } => snapshot_event(sessions, shutdown, viewer),
        ObservationEvent::Change(frame) => frame_event(frame),
    }));
    Sse::new(stream).keep_alive(KeepAlive::new().interval(SSE_KEEP_ALIVE)).into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Compact {
    harness: String,
    session_id: String,
    mode: sessions::CompactMode,
}

pub(crate) async fn compact(
    State(state): State<AppState>, request: Result<Json<Compact>, axum::extract::rejection::JsonRejection>,
) -> Response {
    use sessions::CompactMode::*;
    if let Ok(Json(Compact { harness, session_id, mode })) = request
        && !session_id.trim().is_empty()
        && matches!((harness.as_str(), mode), ("pi", Default) | ("omp", Soft | SnapCompact))
    {
        return Json(state.sessions.compact(harness, session_id, mode).await).into_response();
    }
    super::rejected(StatusCode::BAD_REQUEST, "invalid-compact", "请指定原生会话和对应的压缩方式。")
}
