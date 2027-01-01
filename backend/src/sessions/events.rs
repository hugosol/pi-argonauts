use serde::{Deserialize, Serialize};

use crate::{
    AppState,
    agent_host::{HostError, OwnerEvidence, launch::{LaunchCorrelation, LaunchRole, Phase, Report, ReportSnapshot, StatusUpdate}, secure_id},
    agents::history::{Entry, ForkSource, RecordedGroup, RecordSelector, Registration},
    tasks::{Harness, catalog::ExecutionRole},
};

use super::{Credentials, Observation, SessionRow, StateValue};

#[derive(Deserialize)]
#[serde(untagged, rename_all_fields = "camelCase", deny_unknown_fields)]
pub(crate) enum SessionReport {
    Full { session_id: String, data: FullReport },
    Compact { agent_id: String, data: CompactReport },
}

#[derive(Deserialize)]
pub(crate) struct FullReport {
    #[serde(flatten)]
    snapshot: ReportSnapshot,
    #[serde(flatten)]
    registration: RegisterData,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CompactReport {
    #[serde(flatten)]
    snapshot: ReportSnapshot,
    #[serde(default, deserialize_with = "reported_name")]
    session_name: Option<Option<String>>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(crate) enum SessionEvent {
    Report(SessionReport),
    Register { session_id: String, data: RegisterData },
    Heartbeat { agent_id: String, #[serde(default)] data: HeartbeatData },
    State { agent_id: String, data: StateData },
    Session { agent_id: String, data: SessionData },
    Unregister { agent_id: String },
    #[serde(rename = "launch_identity")]
    LaunchIdentity { session_id: String, data: Report },
    #[serde(rename = "launch_ready")]
    LaunchReady { session_id: String, data: Report },
    #[serde(rename = "launch_ended")]
    LaunchEnded { session_id: String, data: Report },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegisterData {
    #[serde(flatten)]
    native: NativeFacts,
    #[serde(default, deserialize_with = "input_port")]
    input_port: Option<std::num::NonZeroU16>,
    #[serde(default)]
    compact_modes: std::sync::Arc<[super::CompactMode]>,
    launch: Option<LaunchCorrelation>,
    #[serde(default)]
    business: bool,
    #[serde(default)]
    fork_sources: Vec<ForkSource>,
    #[serde(flatten)]
    extra: std::collections::BTreeMap<String, serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionData {
    session_id: String,
    #[serde(flatten)]
    native: NativeFacts,
    #[serde(flatten)]
    extra: std::collections::BTreeMap<String, serde::de::IgnoredAny>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NativeFacts {
    cwd: String,
    harness: String,
    #[serde(default, deserialize_with = "reported_name")]
    session_name: Option<Option<String>>,
    session_file: Option<String>,
    model: Option<String>,
    pid: Option<u32>,
}

// Omitted means the host could not read the name. Null or blank explicitly clears it.
fn reported_name<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Option<String>>, D::Error> {
    let name = Option::<String>::deserialize(d)?;
    Ok(Some(name.filter(|s| !s.trim().is_empty())))
}

// Absence means reporting only. An explicit null, zero or address is not a port.
fn input_port<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<std::num::NonZeroU16>, D::Error> {
    std::num::NonZeroU16::deserialize(d).map(Some)
}

impl NativeFacts {
    fn validate(&self, session_id: &str) -> Result<(), SessionEventError> {
        if session_id.trim().is_empty() || self.cwd.trim().is_empty() || !matches!(self.harness.as_str(), "omp" | "pi") {
            return Err(SessionEventError::InvalidNativeSession);
        }
        Ok(())
    }

    fn registration(&self, session_id: &str) -> Registration {
        Registration {
            session_id: session_id.into(), harness: self.harness.clone(), cwd: self.cwd.clone(),
            session_name: self.session_name.clone(), session_file: self.session_file.clone(),
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct HeartbeatData {
    value: Option<StateValue>,
    round_sequence: Option<u64>,
    #[serde(default, deserialize_with = "reported_name")]
    session_name: Option<Option<String>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct StateData { value: StateValue, round_sequence: Option<u64> }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RegisterAccepted {
    outcome: &'static str,
    agent_id: String,
    token: String,
    online_count: usize,
    history_saved: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum SessionEventAccepted {
    Registered(RegisterAccepted),
    Accepted { outcome: &'static str },
}

#[derive(Debug)]
pub(crate) enum SessionEventError {
    Forbidden,
    InvalidCredentials,
    Offline,
    InvalidNativeSession,
    LaunchMismatch,
    SessionOccupied,
    AgentOccupied,
    HistorySaveFailed,
    RoleConflict,
    RoleUnverified,
    Ungrouped,
    EntropyUnavailable,
    Chief(Box<crate::chief::Error>),
}

impl SessionEventError {
    fn reject_launch(&self, admission: Option<&crate::agent_host::launch::Admission>) {
        if let Some(admission) = admission && let Some((code, message)) = self.launch_denial() {
            admission.reject(HostError::AgentAdmission { code, message });
        }
    }

    pub(crate) fn launch_denial(&self) -> Option<(&'static str, &'static str)> {
        match self {
            Self::SessionOccupied => Some(("session-occupied", "该原生会话仍有登记。")),
            Self::AgentOccupied => Some(("agent-occupied", "该 Agent 仍有业务登记。")),
            Self::HistorySaveFailed => Some(("history-save-failed", "无法保存本次原生会话记录；未授予接入资格。")),
            Self::RoleConflict => Some(("agent-role-conflict", "本次发起的预期业务角色与已有 Agent 关联冲突；原角色保留，未授予接入资格。")),
            Self::RoleUnverified => Some(("agent-role-unverified", "无法核实已有 Agent 的业务关联；未授予接入资格。")),
            _ => None,
        }
    }

}

pub(crate) async fn accept_event(state: AppState, event: SessionEvent, credentials: Option<Credentials<'_>>) -> Result<SessionEventAccepted, SessionEventError> {
    let launch = match event {
        SessionEvent::LaunchIdentity { session_id, data } => (session_id, data, Phase::Identity),
        SessionEvent::LaunchReady { session_id, data } => (session_id, data, Phase::Ready),
        SessionEvent::LaunchEnded { session_id, data } => (session_id, data, Phase::Ended),
        SessionEvent::Register { session_id, data } => return register(state, credentials, session_id, data, None).await,
        SessionEvent::Report(SessionReport::Full { session_id, data }) => {
            return register(state, credentials, session_id, data.registration, Some(data.snapshot)).await;
        }
        event => {
            let credentials = credentials.ok_or(SessionEventError::InvalidCredentials)?;
            apply(&state, event, credentials).await?;
            state.shutdown.sessions_changed().await;
            return Ok(SessionEventAccepted::Accepted { outcome: "accepted" });
        }
    };
    if credentials.is_some() { return Err(SessionEventError::InvalidCredentials); }
    state.launches.accept(launch.0, launch.1, launch.2).await
        .map_err(|_| SessionEventError::LaunchMismatch)?;
    Ok(SessionEventAccepted::Accepted { outcome: "accepted" })
}

async fn verify_launch_role(state: &AppState, agent_id: &str, role: LaunchRole, harness: Harness) -> Result<(), SessionEventError> {
    let chief = state.chief.is_known(agent_id).map_err(|_| SessionEventError::RoleUnverified)?;
    if chief && !matches!(role, LaunchRole::Chief) { return Err(SessionEventError::RoleConflict); }
    let delegated = state.delegations.sender(agent_id).map_err(|_| SessionEventError::RoleUnverified)?.is_some();
    if delegated { return Err(SessionEventError::RoleConflict); }
    let association = state.runs.agent_association(state, agent_id, None, harness).await
        .map_err(|error| { eprintln!("cannot verify managed Agent role: {error}"); SessionEventError::RoleUnverified })?;
    if association.is_some_and(|association| !matches!(role, LaunchRole::Standalone) || association.role != ExecutionRole::Standalone) {
        return Err(SessionEventError::RoleConflict);
    }
    Ok(())
}

async fn register(
    state: AppState, credentials: Option<Credentials<'_>>, session_id: String, data: RegisterData, snapshot: Option<ReportSnapshot>,
) -> Result<SessionEventAccepted, SessionEventError> {
    // First admission is not a way for an old connection to get a new token.
    if credentials.is_some() { return Err(SessionEventError::InvalidCredentials); }
    // A dropped HTTP response must not cancel publication after SQLite accepts the connection.
    tokio::spawn(async move { register_native(&state, session_id, data, snapshot).await })
        .await.expect("session registration task panicked")
}

async fn register_native(
    state: &AppState, session_id: String, data: RegisterData, snapshot: Option<ReportSnapshot>,
) -> Result<SessionEventAccepted, SessionEventError> {
    let RegisterData { native, input_port, compact_modes, launch, fork_sources, extra, business } = data;
    if !extra.is_empty() { return Err(SessionEventError::InvalidNativeSession); }
    native.validate(&session_id)?;
    let admission = match launch {
        Some(launch) => Some(state.launches.admission(launch, OwnerEvidence {
            id: &session_id, kind: &native.harness, cwd: &native.cwd,
            pid: native.pid.ok_or(SessionEventError::LaunchMismatch)?, file: native.session_file.as_deref(),
        }, snapshot.is_some()).await.map_err(|_| SessionEventError::LaunchMismatch)?),
        None => None,
    };
    let accepted = {
        let _membership = state.chief.membership.lock().await;
        if admission.as_ref().is_some_and(|admission| !admission.begin_registration(snapshot.as_ref())) {
            return Err(SessionEventError::LaunchMismatch);
        }
        if state.sessions.inner.lock().await.rows.values().any(|row| row.is_native(&native.harness, &session_id)) {
            SessionEventError::SessionOccupied.reject_launch(admission.as_ref());
            return Err(SessionEventError::SessionOccupied);
        }
        let qualified = async {
            let registration = native.registration(&session_id);
            let RecordedGroup { agent_id, is_new, session_name, launch_title } = match &admission {
                Some(admission) => admission.save_history(&state.history, registration, fork_sources).await,
                None => state.history.record(registration, fork_sources, Entry::Register).await,
            }.map_err(|_| SessionEventError::HistorySaveFailed)?.ok_or(SessionEventError::Ungrouped)?;
            if admission.as_ref().is_some_and(|admission| admission.business() != business) {
                return Err(SessionEventError::RoleConflict);
            }
            if business && state.sessions.inner.lock().await.business_row(&agent_id).is_some() { return Err(SessionEventError::AgentOccupied); }
            if business && !is_new && let Some(role) = admission.as_ref().and_then(|admission| admission.role()) {
                let harness = if native.harness == "pi" { Harness::Pi } else { Harness::Omp };
                verify_launch_role(state, &agent_id, role, harness).await?;
            }
            let token = secure_id().map_err(|_| SessionEventError::EntropyUnavailable)?;
            Ok((agent_id, token, session_name, launch_title))
        }.await;
        let (agent_id, token, session_name, launch_title) = qualified.inspect_err(|error| error.reject_launch(admission.as_ref()))?;
        let stamp = {
            let mut inner = state.sessions.inner.lock().await;
            let generation = inner.next_generation;
            inner.next_generation += 1;
            super::AgentStamp { generation, native_revision: 0 }
        };
        // Collection may precede admission. Only a confirmed registration advances its time.
        let chief = admission.as_ref().filter(|a| a.restores_chief()).map(|_| state.chief.clone());
        let clock = state.sessions.clock();
        let (native, session_id, agent_id, managed) = state.database.call_raw(move |db| {
            let tx = crate::agents::history::stage_connection(db, &native.harness, &session_id, clock.as_ref())
                .map_err(|_| SessionEventError::HistorySaveFailed)
                .inspect_err(|error| error.reject_launch(admission.as_ref()))?;
            let managed = admission.map(|a| a.confirm(&agent_id, stamp).ok_or(SessionEventError::LaunchMismatch)).transpose()?;
            let save = || tx.commit().map_err(|_| SessionEventError::HistorySaveFailed);
            let saved = match chief {
                Some(chief) => chief.register_after(&agent_id, save)
                    .map_err(|error| SessionEventError::Chief(Box::new(error))).and_then(|result| result),
                None => save(),
            };
            if let Err(error) = saved {
                if let Some(registration) = managed { registration.revoke(); }
                return Err(error);
            }
            Ok((native, session_id, agent_id, managed))
        }).await.map_err(|_| SessionEventError::HistorySaveFailed)??;
        let mut inner = state.sessions.inner.lock().await;
        let now = state.sessions.now();
        let mut registration = match managed {
            Some(managed) => {
                if let Some(pid) = native.pid { inner.retired_targets.remove(&pid); }
                managed
            }
            None => crate::agent_host::launch::InstanceRegistration::attached(native.pid.and_then(|pid| {
                let std::collections::hash_map::Entry::Occupied(entry) = inner.retired_targets.entry(pid) else { return None; };
                let candidate = entry.get();
                if candidate.kind != native.harness || candidate.target.ended()
                    || state.sessions.policy.is_expired(candidate.released_at, now) { return None; }
                Some(entry.remove().target as std::sync::Arc<dyn crate::agent_host::host::LaunchProof>)
            })),
        };
        if let Some(snapshot) = &snapshot { registration.observe(snapshot); }
        let row = SessionRow {
            agent_id: agent_id.clone(), token: token.clone(), registration, business, input_port,
            compact_modes, compact: snapshot.as_ref().map(Into::into).unwrap_or_default(),
            pending_input: None, initial_input_warning: None, host_control_warning: None,
            session_id, cwd: native.cwd, session_name, launch_title, harness: native.harness,
            session_file: native.session_file, awaiting_file: false, model: native.model, pid: native.pid,
            last_seen: now, online_since: now, online: true, registered_at: now, stamp,
        };
        state.viewer.set_context_usage(&row.harness, &row.session_id, snapshot.and_then(|s| s.context_usage));
        let view = row.view(now, state.sessions.policy);
        let old = inner.rows.insert(stamp.generation, row);
        debug_assert!(old.is_none());
        state.sessions.hub.publish(Observation::SessionUpsert(view));
        let online_count = inner.rows.values().filter(|row| state.sessions.policy.is_online(row.last_seen, now)).count();
        RegisterAccepted { outcome: "registered", agent_id, token, online_count, history_saved: true }
    };
    state.shutdown.sessions_changed().await;
    Ok(SessionEventAccepted::Registered(accepted))
}

async fn apply(state: &AppState, event: SessionEvent, credentials: Credentials<'_>) -> Result<(), SessionEventError> {
    enum Change { Status(StatusUpdate, Option<Option<String>>), Session(SessionData), Remove }
    let (agent_id, online_required, change) = match event {
        SessionEvent::Report(SessionReport::Compact { agent_id, data }) => {
            (agent_id, false, Change::Status(StatusUpdate::Report(data.snapshot), data.session_name))
        }
        SessionEvent::Heartbeat { agent_id, data } => {
            (agent_id, false, Change::Status(StatusUpdate::Legacy(data.value, data.round_sequence), data.session_name))
        }
        SessionEvent::State { agent_id, data } => {
            (agent_id, true, Change::Status(StatusUpdate::Legacy(Some(data.value), data.round_sequence), None))
        }
        SessionEvent::Session { agent_id, data } => (agent_id, true, Change::Session(data)),
        SessionEvent::Unregister { agent_id } => (agent_id, false, Change::Remove),
        _ => unreachable!("bootstrap events handled separately"),
    };
    if credentials.agent_id != agent_id { return Err(SessionEventError::InvalidCredentials); }
    let _business_authorization_guard = match change {
        Change::Session(_) | Change::Remove => Some(state.chief.membership.lock().await),
        Change::Status(..) => None,
    };
    let sessions = &state.sessions;
    let mut inner = sessions.inner.lock().await;
    let now = sessions.now();
    let generation = sessions.checked(&inner, credentials, now, online_required)?.stamp.generation;
    if matches!(change, Change::Remove) {
        let row = inner.rows.remove(&generation).expect("authorized row");
        if let Some(target) = row.registration.release_target() && let Some(pid) = row.pid {
            inner.retired_targets.insert(pid, super::RetiredTarget { kind: row.harness.clone(), target, released_at: now });
        }
        sessions.hub.publish(Observation::SessionRemove { agent_id, harness: row.harness, session_id: row.session_id });
        return Ok(());
    }
    let row = inner.rows.get_mut(&generation).expect("authorized row");
    let recovered = !sessions.policy.is_online(row.last_seen, now);
    let mut changed = recovered;
    match change {
        Change::Status(mut update, session_name) => {
            if !row.registration.accepts(&update) { return Ok(()); }
            if let Some(name) = session_name && name != row.session_name {
                state.history.refresh_name(RecordSelector { agent_id: agent_id.clone(), harness: row.harness.clone(), session_id: row.session_id.clone() }, Some(name.clone())).await
                    .map_err(|_| SessionEventError::HistorySaveFailed)?.ok_or(SessionEventError::Ungrouped)?;
                row.session_name = name;
                changed = true;
            }
            if let StatusUpdate::Report(snapshot) = &mut update {
                let compact = super::CompactObservation::from(&*snapshot);
                changed |= row.compact != compact;
                row.compact = compact;
                state.viewer.set_context_usage(&row.harness, &row.session_id, snapshot.context_usage.take());
            }
            changed |= row.registration.report(update);
        }
        Change::Session(SessionData { session_id, native, extra }) => {
            if !extra.is_empty() { return Err(SessionEventError::InvalidNativeSession); }
            native.validate(&session_id)?;
            // Updating metadata cannot move a live token to another native identity.
            if !row.is_native(&native.harness, &session_id) {
                return Err(SessionEventError::InvalidNativeSession);
            }
            let saved = state.history.record(native.registration(&session_id), Vec::new(), Entry::Register).await
                .map_err(|_| SessionEventError::HistorySaveFailed)?.ok_or(SessionEventError::Ungrouped)?;
            changed |= row.cwd != native.cwd || row.session_name != saved.session_name || row.model != native.model;
            if row.pid != native.pid || row.session_file != native.session_file { row.awaiting_file = false; }
            if row.pid != native.pid {
                row.stamp.native_revision += 1;
                row.pending_input = None;
                changed |= !row.compact_modes.is_empty() || row.compact != Default::default();
                row.compact_modes = Default::default();
                row.compact = Default::default();
                changed |= row.initial_input_warning.take().is_some();
                changed |= row.input_port.take().is_some();
                changed |= row.registration.instance().status() != Default::default();
                changed |= row.registration.herdr_tab_title.is_some();
                if row.registration.controllable().is_some() {
                    row.host_control_warning = Some("会话进程已变化，原终端的定位和关闭已不可用。请手动检查终端。");
                    changed = true;
                }
                row.registration.revoke();
                row.registration = crate::agent_host::launch::InstanceRegistration::attached(None);
            }
            row.cwd = native.cwd;
            row.session_name = saved.session_name;
            row.session_file = native.session_file;
            row.model = native.model;
            row.pid = native.pid;
        }
        Change::Remove => unreachable!(),
    }
    if recovered { row.online_since = now; }
    row.last_seen = now;
    row.online = true;
    if changed { sessions.hub.publish(Observation::SessionUpsert(row.view(now, sessions.policy))); }
    Ok(())
}
