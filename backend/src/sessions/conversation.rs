use std::path::Path;

use crate::{AppState, agent_host::launch::same_launch_path};
use super::{input::InputError, reader::{Page, ReadError}};

pub(crate) enum Error {
    Unknown,
    Unlocated,
    Pending,
    Read(ReadError),
}

struct Source {
    file: crate::agents::history::NativeFile,
    runtime_cwd: Option<String>,
    pending: Option<super::AgentStamp>,
}

async fn locate(state: &AppState, harness: &str, session_id: &str) -> Result<Source, Error> {
    if !matches!(harness, "pi" | "omp") {
        return Err(Error::Unknown);
    }
    // Registration saves the same catalog record before publishing the session,
    // including when no Agent group could be established.
    let file = state.history.native_file(harness.to_owned(), session_id.to_owned()).await
        .map_err(|_| Error::Read(ReadError::Unreadable))?.ok_or(Error::Unknown)?;
    let sessions = &state.sessions;
    let (runtime_cwd, pending) = {
        let inner = sessions.inner.lock().await;
        let row = inner.rows.values().find(|row| row.is_native(harness, session_id));
        if let (Some(current), Some(path)) = (row.and_then(|row| row.session_file.as_ref()), &file.path)
            && !same_launch_path(current, path)
        {
            return Err(Error::Read(ReadError::Identity));
        }
        let online = row.filter(|row| sessions.policy.is_online(row.last_seen, sessions.now()));
        let pending = online.filter(|row| row.awaiting_file && row.session_file == file.path).map(|row| row.stamp);
        (online.map(|row| row.cwd.clone()), pending)
    };
    if file.path.as_ref().is_some_and(|path| !Path::new(path).is_absolute()) { return Err(Error::Unlocated); }
    Ok(Source { file, runtime_cwd, pending })
}

pub(super) async fn branch(
    state: &AppState, harness: &str, session_id: &str,
) -> Result<Option<super::reader::Verified<()>>, Error> {
    let source = match locate(state, harness, session_id).await {
        Ok(source) => source,
        Err(Error::Unknown | Error::Unlocated) => return Ok(None),
        Err(error) => return Err(error),
    };
    let Some(path) = source.file.path else { return Ok(None); };
    match state.history.reader.branch(path.into(), harness.to_owned(), session_id.to_owned()).await {
        Ok(branch) => Ok(Some(branch)),
        Err(ReadError::Missing) if source.pending.is_some() || source.file.startup_identity => Ok(None),
        Err(error) => Err(Error::Read(error)),
    }
}

pub(super) async fn annotated(
    state: &AppState, harness: String, session_id: String, ids: Vec<std::sync::Arc<str>>,
) -> Result<super::reader::Verified<Vec<std::sync::Arc<str>>>, Error> {
    let source = locate(state, &harness, &session_id).await?;
    let path = source.file.path.ok_or(Error::Unlocated)?;
    state.history.reader.annotated(path.into(), harness, session_id, ids).await.map_err(Error::Read)
}

pub(crate) async fn read(
    state: &AppState, harness: String, session_id: String, view: super::reader::View, limit: usize, from: Option<String>,
) -> Result<Page, Error> {
    // A zero-limit delivery check verifies identity, not a viewer refresh.
    let id = if limit == 0 { None } else { state.viewer.view_id(&harness, &session_id) };
    let Source { file, runtime_cwd, pending } = locate(state, &harness, &session_id).await?;
    let sessions = &state.sessions;
    let result = match file.path {
        Some(path) => {
            state.history.reader.read(path.into(), harness, session_id, view, limit, from).await.map(|read| {
                if let Some(id) = id { state.viewer.reconcile(&id, &read); }
                read.value
            })
        }
        None if pending.is_some() => Err(ReadError::Missing),
        _ => return Err(Error::Unlocated),
    };
    // Only the original, ready registration can stand in for a not-yet-created file.
    if let Some(stamp) = pending {
        let mut inner = sessions.inner.lock().await;
        if let Some(row) = inner.rows.get_mut(&stamp.generation).filter(|row| row.stamp == stamp && row.awaiting_file) {
            if matches!(result, Err(ReadError::Missing)) && sessions.policy.is_online(row.last_seen, sessions.now()) {
                return Ok(Page { cwd: row.cwd.clone(), messages: Vec::new(), has_more: false, compact: None });
            }
            row.awaiting_file = false;
        }
    }
    let mut page = result.map_err(|error| match error {
        ReadError::Missing if file.startup_identity => Error::Pending,
        other => Error::Read(other),
    })?;
    if let Some(cwd) = runtime_cwd { page.cwd = cwd; }
    Ok(page)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Receipt { Pending, Submitted, Rejected, Unknown, Unavailable }

pub(crate) async fn reply(state: &AppState, harness: String, session_id: String, text: &str) -> Receipt {
    match deliver(state, harness, session_id, text).await {
        Ok(()) => Receipt::Submitted,
        Err(InputError::Rejected) => Receipt::Rejected,
        Err(InputError::Unknown) => Receipt::Unknown,
        Err(InputError::Unavailable) => Receipt::Unavailable,
    }
}

async fn deliver(state: &AppState, harness: String, session_id: String, text: &str) -> Result<(), InputError> {
    if text.trim().is_empty() {
        return Err(InputError::Rejected);
    }
    let sessions = &state.sessions;
    let (stamp, file) = {
        let inner = sessions.inner.lock().await;
        let row = inner.rows.values().find(|row| row.is_native(&harness, &session_id))
            .filter(|row| row.input_port.is_some() && sessions.policy.is_online(row.last_seen, sessions.now()))
            .ok_or(InputError::Unavailable)?;
        (row.stamp, row.session_file.clone())
    };
    read(state, harness, session_id, super::reader::View::Full, 0, None).await.map_err(|_| InputError::Unavailable)?;
    sessions.reply(stamp, file.as_deref(), text).await
}
