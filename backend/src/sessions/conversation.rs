use std::path::Path;

use crate::{AppState, agent_host::launch::same_launch_path};
use super::{input::InputError, reader::{Page, ReadError}};

pub(crate) enum Error {
    Unknown,
    Unlocated,
    Pending,
    Read(ReadError),
}

pub(crate) async fn read(
    state: &AppState, harness: String, session_id: String, limit: usize, from: Option<String>,
) -> Result<Page, Error> {
    if !matches!(harness.as_str(), "pi" | "omp") {
        return Err(Error::Unknown);
    }
    // Registration saves the same catalog record before publishing the session,
    // including when no Agent group could be established.
    let file = state.history.native_file(harness.clone(), session_id.clone()).await
        .map_err(|_| Error::Read(ReadError::Unreadable))?.ok_or(Error::Unknown)?;
    let sessions = &state.sessions;
    let (runtime_cwd, pending) = {
        let inner = sessions.inner.lock().await;
        let row = inner.rows.values().find(|row| row.is_native(&harness, &session_id));
        if let (Some(current), Some(path)) = (row.and_then(|row| row.session_file.as_ref()), &file.path)
            && !same_launch_path(current, path)
        {
            return Err(Error::Read(ReadError::Identity));
        }
        let online = row.filter(|row| sessions.policy.is_online(row.last_seen, sessions.now()));
        let pending = online.filter(|row| row.awaiting_file && row.session_file == file.path).map(|row| row.stamp);
        (online.map(|row| row.cwd.clone()), pending)
    };
    let result = match file.path {
        Some(path) if Path::new(&path).is_absolute() => state.history.reader.read(path.into(), harness, session_id, limit, from).await,
        None if pending.is_some() => Err(ReadError::Missing),
        _ => return Err(Error::Unlocated),
    };
    // Only the original, ready registration can stand in for a not-yet-created file.
    if let Some(stamp) = pending {
        let mut inner = sessions.inner.lock().await;
        if let Some(row) = inner.rows.get_mut(&stamp.generation).filter(|row| row.stamp == stamp && row.awaiting_file) {
            if matches!(result, Err(ReadError::Missing)) && sessions.policy.is_online(row.last_seen, sessions.now()) {
                return Ok(Page { cwd: row.cwd.clone(), messages: Vec::new(), has_more: false });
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

pub(crate) async fn reply(state: &AppState, harness: String, session_id: String, text: &str) -> Result<(), InputError> {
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
    read(state, harness, session_id, 0, None).await.map_err(|_| InputError::Unavailable)?;
    sessions.reply(stamp, file.as_deref(), text).await
}
