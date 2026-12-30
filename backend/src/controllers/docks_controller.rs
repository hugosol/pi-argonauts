use axum::{Json, body::to_bytes, extract::{Request, State}, http::StatusCode, response::{IntoResponse, Response}};
use serde::{Deserialize, Serialize};
use crate::{AppState, docks::{self, GroupChange, RegisteredDock, DockError}, scheduler::JsonObject};
use super::{rejected_owned, MAX_DOCK_REQUEST_BYTES, extractors::{CommandJson, docks::{DockPathRequest, UnregisterDock}}, responses::HttpError};
/// Dock 登记列表的响应：当前完整列表（登记与取消登记也返回同一形状）。
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DockCreationView<'a> {
    available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    parent_directory: Option<std::borrow::Cow<'a, str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<&'a str>,
}

#[derive(Debug, Serialize)]
struct DockListResponse<'a> {
    docks: Vec<RegisteredDock>,
    creation: DockCreationView<'a>,
}



#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DockIdRequest { id: String }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RegisterDockRequest {
    id: String,
    path: String,
    group: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateDockRequest {
    id: String,
    name: String,
    group: Option<String>,
}

impl super::extractors::CommandAction for GroupChange {
    const ACTION: &'static str = "调整 Dock 分组";
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DockOrder {
    ids: Vec<String>,
    #[serde(default, rename = "move", deserialize_with = "crate::agents::present_value")]
    movement: Option<JsonObject<GroupChange>>,
}

impl super::extractors::CommandAction for DockOrder {
    const ACTION: &'static str = "调整 Dock 顺序";
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct NewWorktree {
    id: String,
    branch: String,
}

impl super::extractors::CommandAction for NewWorktree {
    const ACTION: &'static str = "创建 Worktree";
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct WorktreeSource {
    id: String,
    #[serde(deserialize_with = "Option::<String>::deserialize")]
    source_dock_id: Option<String>,
}

impl super::extractors::CommandAction for WorktreeSource {
    const ACTION: &'static str = "设置来源 Dock";
}

pub(crate) async fn set_dock_group(State(state): State<AppState>, input: CommandJson<JsonObject<GroupChange>, GroupChange>) -> Response {
    dock_list_response(&state, state.docks.set_group(input.value.0).await)
}

pub(crate) async fn reorder_docks(State(state): State<AppState>, input: CommandJson<JsonObject<DockOrder>, DockOrder>) -> Response {
    let JsonObject(DockOrder { ids, movement }) = input.value;
    dock_list_response(&state, state.docks.reorder(ids, movement.map(|change| change.0)).await)
}

pub(crate) async fn create_worktree(State(state): State<AppState>, input: CommandJson<NewWorktree, NewWorktree>) -> Response {
    let NewWorktree { id, branch } = input.value;
    worktree_response(state, id, docks::worktree::Action::Create { branch }).await
}

pub(crate) async fn set_worktree_source(State(state): State<AppState>, input: CommandJson<WorktreeSource, WorktreeSource>) -> Response {
    let WorktreeSource { id, source_dock_id } = input.value;
    worktree_response(state, id, docks::worktree::Action::SetSource { source_dock_id }).await
}

pub(crate) async fn delete_worktree(State(state): State<AppState>, input: DockPathRequest) -> Response {
    worktree_response(state, input.id, docks::worktree::Action::Delete { confirmed_path: input.path }).await
}

async fn worktree_response(state: AppState, id: String, action: docks::worktree::Action) -> Response {
    match docks::worktree::apply(&state, id, action).await {
        Ok(docks) => dock_list_response(&state, Ok(docks)),
        Err(error) => HttpError(error).into_response(),
    }
}

/// “列出 Dock 登记”：读取后端持久保存的同一份列表，不经过任何页面缓存。
pub(crate) async fn list_docks(State(state): State<AppState>) -> Response {
    dock_list_response(&state, state.docks.list().await)
}

/// “登记 dock”：路径必须真实存在且是服务器上的绝对目录；只有持久化成功后返回成功。
pub(crate) async fn register_dock(State(state): State<AppState>, request: Request) -> Response {
    let input: RegisterDockRequest = match registration_request(request).await { Ok(input) => input, Err(error) => return error };
    dock_list_response(&state, docks::register_dock(&state, &input.id, &input.path, input.group).await)
}

pub(crate) async fn create_dock(State(state): State<AppState>, request: Request) -> Response {
    let input: CreateDockRequest = match registration_request(request).await { Ok(input) => input, Err(error) => return error };
    match docks::create_dock(&state, input.id, input.name, input.group).await {
        Ok(docks) => dock_list_response(&state, Ok(docks)),
        Err(error) => HttpError(error).into_response(),
    }
}

pub(crate) async fn unregister_dock(State(state): State<AppState>, input: CommandJson<DockIdRequest, UnregisterDock>) -> Response {
    let input = input.value;
    dock_list_response(&state, docks::unregister_dock(&state, &input.id).await)
}

pub(crate) async fn rebind_dock(State(state): State<AppState>, input: DockPathRequest) -> Response {
    dock_list_response(&state, docks::rebind_dock(&state, &input.id, &input.path).await)
}

async fn registration_request<T: serde::de::DeserializeOwned>(request: Request) -> Result<T, Response> {
    if request.uri().query().is_some_and(|query| !query.is_empty()) {
        return Err(rejected_owned(
            StatusCode::BAD_REQUEST,
            "unexpected-parameters",
            "登记 Dock 不接受查询参数：字段只来自请求体。".to_string(),
        ));
    }

    let (_, body) = request.into_parts();
    let bytes = to_bytes(body, MAX_DOCK_REQUEST_BYTES).await.map_err(|_| {
        rejected_owned(
            StatusCode::PAYLOAD_TOO_LARGE,
            "payload-too-large",
            "登记 Dock 的请求体超过 64KB 上限。".to_string(),
        )
    })?;
    let JsonObject(body) = serde_json::from_slice(&bytes).map_err(|error| {
        rejected_owned(
            StatusCode::BAD_REQUEST,
            "invalid-request",
            format!("无法解析登记 Dock 请求：{error}"),
        )
    })?;
    Ok(body)
}

/// 把登记操作的结果翻译成 HTTP 响应：成功返回当前完整列表与创建能力，失败不伪装成空列表。
fn dock_list_response(
    state: &AppState,
    result: Result<Vec<RegisteredDock>, DockError>,
) -> Response {
    match result {
        Ok(docks) => {
            let parent = state.create_parent_directory.as_deref().ok();
            let creation = DockCreationView {
                available: parent.is_some(),
                parent_directory: parent.map(|path| path.to_string_lossy()),
                reason: state.create_parent_directory.as_ref().err().map(AsRef::as_ref),
            };
            (StatusCode::OK, Json(DockListResponse { docks, creation })).into_response()
        }
        Err(error) => HttpError(error).into_response(),
    }
}





