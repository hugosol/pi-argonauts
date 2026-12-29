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
    let path = file.path.filter(|path| Path::new(path).is_absolute()).ok_or(Error::Unlocated)?;
    let sessions = &state.sessions;
    let runtime_cwd = {
        let inner = sessions.inner.lock().await;
        let row = inner.rows.values().find(|row| row.is_native(&harness, &session_id));
        if let Some(current) = row.and_then(|row| row.session_file.as_ref())
            && !same_launch_path(current, &path)
        {
            return Err(Error::Read(ReadError::Identity));
        }
        row.filter(|row| sessions.policy.is_online(row.last_seen, sessions.now())).map(|row| row.cwd.clone())
    };
    let mut page = state.history.reader.read(path.into(), harness, session_id, limit, from).await.map_err(|error| match error {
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
