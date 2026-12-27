use axum::{http::StatusCode, response::Response};

use super::rejected;

pub(crate) async fn unknown_api_request() -> Response {
    rejected(StatusCode::NOT_FOUND, "unknown-endpoint", "该接口路径不存在。")
}
