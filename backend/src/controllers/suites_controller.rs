use axum::{Json, extract::{Path, State}, response::{IntoResponse, Response}};
use crate::{AppState, suites::{self, CatalogAction, SuiteError}};
use super::{extractors::catalog::{BrickCheck, SuiteDelete, SuiteInput, SuiteReload}, responses::HttpError};

fn response(result: Result<impl serde::Serialize, SuiteError>) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(error) => HttpError(error).into_response(),
    }
}

pub(crate) async fn list(State(state): State<AppState>) -> Response {
    response(suites::listing(&state, CatalogAction::List))
}

pub(crate) async fn issues(State(state): State<AppState>) -> Response {
    response(state.suites.issues())
}

pub(crate) async fn reload(State(state): State<AppState>, _: SuiteReload) -> Response {
    change_fixed(state, |suites, db| suites.reload(Some(db))).await
}

pub(crate) async fn bricks(State(state): State<AppState>) -> Response {
    response(state.suites.brick_catalog())
}

pub(crate) async fn get(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    response(state.suites.editor(id))
}

pub(crate) async fn brick_setup(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    response(state.suites.brick_setup(&id))
}

pub(crate) async fn create(State(state): State<AppState>, SuiteInput(edit): SuiteInput) -> Response {
    response(suites::listing(&state, CatalogAction::Save(None, edit)))
}

pub(crate) async fn update(State(state): State<AppState>, Path(id): Path<String>, SuiteInput(edit): SuiteInput) -> Response {
    if suites::Suites::is_common(&id) {
        return change_fixed(state, move |suites, db| suites.save_common(db, &id, edit)).await;
    }
    response(suites::listing(&state, CatalogAction::Save(Some(&id), edit)))
}

// Publish on the SQLite worker, including when the requester disconnects during the commit.
async fn change_fixed(state: AppState, change: impl FnOnce(&suites::Suites, &rusqlite::Connection) -> Result<(), SuiteError> + Send + 'static) -> Response {
    let suites = state.suites.clone();
    let result = state.database.call(move |db| Ok::<_, rusqlite::Error>(change(&suites, db))).await;
    response(result.map_err(SuiteError::storage).and_then(|status| status).and_then(|_| suites::listing(&state, CatalogAction::List)))
}

pub(crate) async fn resolved_brick(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    let mut result = response(state.suites.resolved_brick(&id, state.tasks.roots()));
    result.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
    result
}

pub(crate) async fn check_brick(State(state): State<AppState>, Path(id): Path<String>, _: BrickCheck) -> Response {
    response(state.suites.check_brick(&id, state.tasks.roots()).map(|warnings| serde_json::json!({"warnings":warnings})))
}

pub(crate) async fn removal(State(state): State<AppState>, Path(id): Path<String>) -> Response {
    tokio::task::spawn_blocking(move || {
        let mut result = response(state.suites.removal(&id, &state.tasks));
        result.headers_mut().insert(axum::http::header::CACHE_CONTROL, axum::http::HeaderValue::from_static("no-store"));
        result
    }).await.unwrap_or_else(|_| axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

pub(crate) async fn delete(State(state): State<AppState>, Path(id): Path<String>, input: SuiteDelete) -> Response {
    tokio::task::spawn_blocking(move || {
        response(suites::listing(&state, CatalogAction::Delete { id: &id, revision: &input.revision }))
    }).await.unwrap_or_else(|_| axum::http::StatusCode::INTERNAL_SERVER_ERROR.into_response())
}
