pub(crate) mod sessions_controller;
pub(crate) mod conversation_images_controller;
pub(crate) mod suites_controller;
pub(crate) mod runs_controller;
pub(crate) mod behaviors_controller;
pub(crate) mod scheduler_controller;
pub(crate) mod trigger_controller;
pub(crate) mod agents_controller;
pub(crate) mod chief_controller;
pub(crate) mod chief_delegation_controller;
pub(crate) mod chief_topology_controller;
pub(crate) mod chief_reports_controller;
pub(crate) mod server_controller;
pub(crate) mod config_controller;
pub(crate) mod shutdown_controller;
pub(crate) mod docks_controller;
pub(crate) mod tasks_controller;
pub(crate) mod dock_browser_controller;
pub(crate) mod dock_reader_controller;
pub(crate) mod dock_git_controller;
pub(crate) mod dock_watch_controller;

pub(crate) mod extractors;
pub(crate) mod responses;

use axum::{Json, http::StatusCode, response::{IntoResponse, Response}};
use serde::Serialize;
const MAX_REQUEST_BODY_BYTES: usize = 8 * 1024;
pub(crate) const MAX_DOCK_REQUEST_BYTES: usize = 64 * 1024;
const MAX_TASK_REQUEST_BYTES: usize = 1024 * 1024;
#[derive(Debug, Serialize)]
struct RejectedResponse {
    code: &'static str,
    /// 面向使用者的说明。
    message: &'static str,
}

#[derive(Serialize)]
struct OwnedRejection { code: &'static str, message: String }
pub(crate) fn rejected(status: StatusCode, code: &'static str, message: &'static str) -> Response {
    eprintln!("[pi-argonauts] 请求被拒绝：{code}（HTTP {}）", status.as_u16());
    (status, Json(RejectedResponse { code, message })).into_response()
}

pub(crate) fn rejected_owned(status: StatusCode, code: &'static str, message: String) -> Response {
    (status, Json(OwnedRejection { code, message })).into_response()
}
