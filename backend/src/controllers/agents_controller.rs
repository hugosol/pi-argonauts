use axum::{Json, extract::{State, Path, Query, Request}, http::StatusCode, response::{IntoResponse, Response}};
use crate::{AppState, agents, agents::history::tags::{DeleteTag, Directory, MemoRequest}};
use super::{rejected, extractors::{CommandJson, agents::{PreviewAgent, LaunchAgent}}, responses::HttpError};
pub(crate) async fn preview_agent(State(state): State<AppState>, input: CommandJson<agents::AgentPreviewRequest, PreviewAgent>) -> Response {
    let input = input.value;
    match agents::preview_agent(&state, input).await { Ok(view) => Json(view).into_response(), Err(error) => HttpError(error).into_response() }
}
pub(crate) async fn launch_agent(State(state): State<AppState>, input: CommandJson<agents::LaunchAgentRequest, LaunchAgent>) -> Response {
    let input = input.value;
    match agents::launch_agent(state, input).await { Ok(accepted) => (StatusCode::ACCEPTED, Json(accepted.view)).into_response(), Err(error) => HttpError(error.0).into_response() }
}
pub(crate) async fn get_agent_launch(State(state): State<AppState>, Path(id): Path<String>, request: Request) -> Response {
    if request.uri().query().is_some_and(|query| !query.is_empty()) {
        return rejected(StatusCode::BAD_REQUEST,"unexpected-parameters","创建状态读取不接受查询参数：目标只由路径中的发起标识决定。");
    }
    match state.agent_launches.get(&id).await {
        Some(view) => Json(view).into_response(),
        None => rejected(StatusCode::NOT_FOUND,"launch-not-found","找不到这次发起；它可能不属于当前后端实例。"),
    }
}
pub(crate) async fn resend_initial(State(state): State<AppState>, Path(id): Path<String>, request: Request) -> Response {
    if request.uri().query().is_some() || axum::body::to_bytes(request.into_body(), 0).await.is_err() {
        return rejected(StatusCode::BAD_REQUEST, "unexpected-parameters", "重新投递只使用本次发起的原始内容。");
    }
    match state.agent_launches.resend(&id, &state.sessions).await {
        Some(status) => Json(serde_json::json!({ "status": status })).into_response(),
        None => rejected(StatusCode::CONFLICT, "initial-input-unavailable", "本次发起没有可重新投递的初始指示。"),
    }
}
pub(crate) async fn get_history(State(state): State<AppState>, Query(query): Query<agents::history::HistoryQuery>) -> Response {
    match agents::history::get_history(&state, query).await { Ok(value) => Json(value).into_response(), Err(error) => HttpError(error).into_response() }
}
pub(crate) async fn put_memo(State(state): State<AppState>, Json(input): Json<MemoRequest>) -> Response {
    match Directory::Agent.save(&state, input).await {
        Ok(saved) => Json(saved).into_response(),
        Err(error) => HttpError(error).into_response(),
    }
}
pub(crate) async fn delete_tag(State(state): State<AppState>, Json(input): Json<DeleteTag>) -> Response {
    match Directory::Agent.delete(&state, input).await {
        Ok(saved) => Json(saved).into_response(),
        Err(error) => HttpError(error).into_response(),
    }
}
pub(crate) async fn post_resume(State(state): State<AppState>, Json(input): Json<agents::history::RecordSelector>) -> Response {
    match agents::resume::post_resume(state, input).await { Ok(value) => Json(value).into_response(), Err(error) => HttpError(error).into_response() }
}
