//! HTTP adapters for shared definitions; business operations remain in scheduler.
use axum::{Json, response::{IntoResponse, Response}};
use crate::scheduler::{self, behaviors::{BehaviorIdentity, BehaviorDelete, BehaviorSave}};

use super::{extractors::catalog::{BehaviorList, NewDraft}, responses::HttpError};

fn result<T: serde::Serialize>(value: Result<T, scheduler::DirectoryError>) -> Response {
    match value {
        Ok(value) => Json(value).into_response(),
        Err(error) => HttpError(error).into_response(),
    }
}

pub async fn list_behaviors(axum::extract::State(state): axum::extract::State<crate::AppState>, _: BehaviorList) -> Response {
    result(scheduler::behaviors::list_behaviors(state).await)
}

pub(crate) async fn list_chief_behaviors(axum::extract::State(state): axum::extract::State<crate::AppState>, _: BehaviorList) -> Response {
    result(scheduler::behaviors::list_behaviors(state).await.map(|mut catalog| {
        catalog.behaviors.retain(|behavior| behavior.visible);
        catalog
    }))
}

pub async fn check_behavior_delete(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
    Json(identity): Json<BehaviorIdentity>,
) -> Response {
    result(scheduler::behaviors::check_behavior_delete(state, identity).await)
}

pub async fn delete_behavior(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
    Json(target): Json<BehaviorDelete>,
) -> Response {
    result(scheduler::behaviors::delete_behavior(state, target).await)
}

pub async fn new_behavior(_: NewDraft) -> Response {
    Json(scheduler::behaviors::new_behavior()).into_response()
}

pub async fn edit_behavior(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
    Json(identity): Json<BehaviorIdentity>,
) -> Response {
    result(scheduler::behaviors::edit_behavior(state, identity).await)
}

pub async fn save_behavior(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
    Json(draft): Json<BehaviorSave>,
) -> Response {
    result(scheduler::behaviors::save_behavior(state, draft).await)
}

pub(crate) async fn set_behavior_group(
    axum::extract::State(state): axum::extract::State<crate::AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    Json(input): Json<crate::tasks::GroupInput>,
) -> Response {
    result(scheduler::behaviors::set_behavior_group(state, id, input).await)
}

