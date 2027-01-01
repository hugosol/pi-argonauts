use std::{collections::HashMap, sync::{Arc, Mutex}};

use serde::{Deserialize, Serialize};
use crate::{AppState, agent_host::launch::ContextUsage, config::ViewerConfig};
use super::{conversation::{self, Receipt}, observation::{Hub, Observation}};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", rename_all_fields = "camelCase", deny_unknown_fields)]
pub(crate) enum Command {
    Open { harness: String, session_id: String, display_name: String },
    Remove { id: String, confirmed: bool },
    Close { id: String },
    Draft { id: String, text: String, expected: Option<String> },
    Annotate {
        id: String, message_id: Arc<str>, label: String, text: String,
        order: Vec<String>, expected: Option<String>,
    },
    Collect { id: String },
    Send { id: String, draft_version: u64 },
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Note {
    message_id: Arc<str>,
    label: String,
    text: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
struct ViewerContextUsage {
    #[serde(flatten)]
    reading: ContextUsage,
    #[serde(skip_serializing_if = "Option::is_none")]
    budget: Option<std::num::NonZeroU64>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    id: Arc<str>,
    harness: Arc<str>,
    session_id: Arc<str>,
    display_name: Arc<str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    history_cwd: Option<Arc<str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context_usage: Option<ViewerContextUsage>,
    text: Arc<String>,
    draft_version: u64,
    annotations: Arc<Vec<Arc<Note>>>,
    receipt: Option<Receipt>,
    #[serde(skip)]
    closing: bool,
}

impl Entry {
    fn draft(&mut self, text: String) -> bool {
        if self.text.as_str() == text { return false; }
        self.text = Arc::new(text);
        self.draft_version += 1;
        if self.receipt != Some(Receipt::Pending) { self.receipt = None; }
        true
    }

    fn annotate(&mut self, note: Note, order: &[String], expected: Option<String>) -> Result<bool, ()> {
        let mut ranks = HashMap::with_capacity(order.len());
        for (i, label) in order.iter().enumerate() {
            ranks.entry(label).or_insert(i);
        }
        if !ranks.contains_key(&note.label) { return Err(()); }
        let rank = |n: &Arc<Note>| ranks.get(&n.label).copied().unwrap_or(usize::MAX);

        // Keep each message contiguous. Labels absent from this rendering retain their relative order.
        let start = self.annotations.iter().position(|n| n.message_id == note.message_id).unwrap_or(self.annotations.len());
        let mut end = start + self.annotations[start..].iter().take_while(|n| n.message_id == note.message_id).count();
        let notes = &self.annotations[start..end];
        let position = notes.iter().position(|n| n.label == note.label);
        let old = position.map(|i| notes[i].as_ref());
        if expected.is_some_and(|text| text != old.map_or("", |n| n.text.as_str())) { return Err(()); }
        if note.text.trim().is_empty() {
            let Some(i) = position else { return Ok(false); };
            Arc::make_mut(&mut self.annotations).remove(start + i);
            end -= 1;
        } else if old == Some(&note) {
            if notes.is_sorted_by_key(rank) { return Ok(false); }
        } else if let Some(i) = position {
            Arc::make_mut(&mut self.annotations)[start + i] = Arc::new(note);
        } else {
            Arc::make_mut(&mut self.annotations).insert(end, Arc::new(note));
            end += 1;
        }
        Arc::make_mut(&mut self.annotations)[start..end].sort_by_key(rank);
        Ok(true)
    }

    fn collect(&mut self, ids: &[Arc<str>]) -> bool {
        let notes = std::mem::take(&mut self.annotations);
        if ids.is_empty() { return !notes.is_empty(); }
        let order: HashMap<_, _> = ids.iter().enumerate().map(|(i, id)| (id.as_ref(), i)).collect();
        let mut answers: Vec<_> = notes.iter().filter_map(|note| {
            order.get(note.message_id.as_ref()).map(|&rank| (rank, note))
        }).collect();
        answers.sort_by_key(|(rank, _)| *rank);
        let mut text = self.text.to_string();
        if !text.is_empty() && !text.ends_with('\n') { text.push('\n'); }
        for (_, note) in answers {
            text.push_str(&note.label);
            text.push(' ');
            text.push_str(&note.text);
            text.push('\n');
        }
        self.draft(text)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ViewerSnapshot {
    epoch: Arc<str>,
    revision: u64,
    entries: Vec<Arc<Entry>>,
}

impl ViewerSnapshot {
    fn position(&self, harness: &str, session_id: &str) -> Option<usize> {
        self.entries.iter().position(|entry| entry.harness.as_ref() == harness && entry.session_id.as_ref() == session_id)
    }

    fn entry(&self, id: &str) -> Option<&Arc<Entry>> {
        self.entries.iter().find(|entry| entry.id.as_ref() == id)
    }

    fn edit(&mut self, id: &str) -> Result<&mut Entry, ()> {
        self.entries.iter_mut().find(|entry| entry.id.as_ref() == id).map(Arc::make_mut).ok_or(())
    }
}

#[derive(Serialize)]
#[serde(untagged, rename_all_fields = "camelCase")]
pub(crate) enum Response {
    Snapshot(Arc<ViewerSnapshot>),
    CloseError { close_error: &'static str },
}

struct ViewerState {
    current: Arc<ViewerSnapshot>,
    // Readings outlive both the registration and the open entry, but not the server.
    usage: HashMap<&'static str, HashMap<String, ContextUsage>>,
}

pub(crate) struct Viewer {
    state: Mutex<ViewerState>,
    hub: Arc<Hub>,
    config: Arc<ViewerConfig>,
}

impl Viewer {
    pub(crate) fn new(hub: Arc<Hub>, config: Arc<ViewerConfig>) -> std::io::Result<Self> {
        let epoch = crate::agent_host::secure_id()?.into();
        Ok(Self {
            state: Mutex::new(ViewerState {
                current: Arc::new(ViewerSnapshot { epoch, revision: 0, entries: Vec::new() }),
                usage: HashMap::from([("pi", HashMap::new()), ("omp", HashMap::new())]),
            }),
            hub,
            config,
        })
    }

    pub(crate) fn snapshot(&self) -> Arc<ViewerSnapshot> {
        Arc::clone(&self.state.lock().unwrap().current)
    }

    fn publish(&self, current: &mut Arc<ViewerSnapshot>) {
        Arc::make_mut(current).revision += 1;
        self.hub.publish(Observation::Viewer(Arc::clone(current)));
    }

    fn update(&self, change: impl FnOnce(&mut ViewerSnapshot) -> Result<bool, ()>) -> Result<Arc<ViewerSnapshot>, Arc<ViewerSnapshot>> {
        let current = &mut self.state.lock().unwrap().current;
        match change(Arc::make_mut(current)) {
            Err(()) => return Err(Arc::clone(current)),
            Ok(false) => {}
            Ok(true) => self.publish(current),
        }
        Ok(Arc::clone(current))
    }

    fn viewer_usage(&self, reading: &ContextUsage) -> ViewerContextUsage {
        let budget = reading.provider.as_deref()
            .and_then(|provider| self.config.context_budget.get(provider))
            .map(|&limit| limit.min(reading.context_window));
        ViewerContextUsage { reading: reading.clone(), budget }
    }

    pub(super) fn set_context_usage(&self, harness: &str, session_id: &str, usage: Option<ContextUsage>) {
        let mut state = self.state.lock().unwrap();
        let ViewerState { current, usage: readings } = &mut *state;
        let readings = readings.get_mut(harness).expect("validated native harness");
        match usage {
            Some(value) => match readings.get_mut(session_id) {
                Some(old) if *old == value => return,
                Some(old) => *old = value,
                None => { readings.insert(session_id.to_owned(), value); }
            },
            None => if readings.remove(session_id).is_none() { return; },
        }
        let Some(index) = current.position(harness, session_id) else { return; };
        let snapshot = Arc::make_mut(current);
        Arc::make_mut(&mut snapshot.entries[index]).context_usage = readings.get(session_id).map(|reading| self.viewer_usage(reading));
        self.publish(current);
    }

    async fn open(
        &self, history: &crate::agents::history::History, harness: String, session_id: String, display_name: String,
    ) -> Result<Arc<ViewerSnapshot>, Arc<ViewerSnapshot>> {
        {
            let state = self.state.lock().unwrap();
            if !state.usage.contains_key(harness.as_str()) || session_id.trim().is_empty() {
                return Err(Arc::clone(&state.current));
            }
            if state.current.position(&harness, &session_id).is_some() { return Ok(Arc::clone(&state.current)); }
        }
        let harness: Arc<str> = harness.into();
        let session_id: Arc<str> = session_id.into();
        // History is only a display hint. Another client may open the session during the lookup.
        let history_cwd = history.native_cwd(Arc::clone(&harness), Arc::clone(&session_id)).await
            .unwrap_or_default().filter(|cwd| !cwd.trim().is_empty());
        let mut state = self.state.lock().unwrap();
        if state.current.position(&harness, &session_id).is_some() { return Ok(Arc::clone(&state.current)); }
        let context_usage = state.usage[harness.as_ref()].get(session_id.as_ref()).map(|reading| self.viewer_usage(reading));
        let snapshot = Arc::make_mut(&mut state.current);
        snapshot.entries.insert(0, Arc::new(Entry {
            id: format!("{}-{}", snapshot.epoch, snapshot.revision + 1).into(),
            harness, session_id, display_name: display_name.into(), history_cwd, context_usage,
            text: Arc::default(), draft_version: 0, annotations: Arc::default(), receipt: None, closing: false,
        }));
        self.publish(&mut state.current);
        Ok(Arc::clone(&state.current))
    }

    async fn close(&self, sessions: &super::SessionsState, id: &str) -> Result<Response, Arc<ViewerSnapshot>> {
        let (harness, session_id) = {
            let current = self.update(|snapshot| {
                let entry = snapshot.edit(id)?;
                if entry.closing { return Err(()); }
                entry.closing = true;
                Ok(false)
            })?;
            let entry = current.entry(id).unwrap();
            (Arc::clone(&entry.harness), Arc::clone(&entry.session_id))
        };
        if let Err(close_error) = sessions.close_native(&harness, &session_id).await {
            self.update(|snapshot| {
                snapshot.edit(id)?.closing = false;
                Ok(false)
            })?;
            return Ok(Response::CloseError { close_error });
        }
        self.update(|snapshot| {
            snapshot.entries.retain(|entry| entry.id.as_ref() != id);
            Ok(true)
        }).map(Response::Snapshot)
    }

    pub(super) fn view_id(&self, harness: &str, session_id: &str) -> Option<Arc<str>> {
        let current = &self.state.lock().unwrap().current;
        current.position(harness, session_id).map(|i| Arc::clone(&current.entries[i].id))
    }

    pub(super) fn reconcile(&self, id: &str, read: &super::reader::Verified<super::reader::Page>) {
        let current = &mut self.state.lock().unwrap().current;
        let Some(entry) = current.entry(id) else { return; };
        if entry.annotations.iter().all(|note| read.contains(&note.message_id)) { return; }
        let target = Arc::make_mut(current).edit(id).unwrap();
        Arc::make_mut(&mut target.annotations).retain(|note| read.contains(&note.message_id));
        self.publish(current);
    }

    async fn collect(&self, state: &AppState, id: &str) -> Result<Arc<ViewerSnapshot>, Arc<ViewerSnapshot>> {
        let entry = {
            let current = self.snapshot();
            let Some(entry) = current.entry(id) else { return Err(current); };
            if entry.annotations.is_empty() { return Ok(current); }
            Arc::clone(entry)
        };
        let ids = entry.annotations.iter().map(|note| Arc::clone(&note.message_id)).collect();
        let read = conversation::annotated(state, entry.harness.to_string(), entry.session_id.to_string(), ids)
            .await.map_err(|_| self.snapshot())?;
        // Append to the latest draft, but never consume edits made during the lookup.
        self.update(|snapshot| {
            let target = snapshot.edit(id)?;
            if !Arc::ptr_eq(&entry.annotations, &target.annotations) { return Err(()); }
            Ok(target.collect(&read.value))
        })
    }
}

pub(crate) async fn execute(state: AppState, command: Command) -> Result<Response, Arc<ViewerSnapshot>> {
    let viewer = &state.viewer;
    let snapshot = match command {
        Command::Open { harness, session_id, display_name } => viewer.open(&state.history, harness, session_id, display_name).await,
        Command::Remove { id, confirmed } => viewer.update(|snapshot| {
            let position = snapshot.entries.iter().position(|entry| entry.id.as_ref() == id).ok_or(())?;
            let entry = &snapshot.entries[position];
            if entry.closing || (!confirmed && (!entry.text.is_empty() || !entry.annotations.is_empty())) { return Err(()); }
            snapshot.entries.remove(position);
            Ok(true)
        }),
        Command::Close { id } => {
            return tokio::spawn(async move { state.viewer.close(&state.sessions, &id).await })
                .await.expect("native close task panicked");
        }
        Command::Draft { id, text, expected } => viewer.update(|snapshot| {
            let entry = snapshot.edit(&id)?;
            if expected.is_some_and(|old| old != entry.text.as_str()) { return Err(()); }
            Ok(entry.draft(text))
        }),
        Command::Annotate { id, message_id, label, text, order, expected } => {
            if message_id.trim().is_empty() || label.trim().is_empty() { return Err(viewer.snapshot()); }
            let current = viewer.snapshot();
            let Some(entry) = current.entry(&id) else { return Err(current); };
            let known = entry.annotations.iter().any(|note| note.message_id == message_id);
            let branch = if known { None } else {
                conversation::branch(&state, &entry.harness, &entry.session_id).await.map_err(|_| viewer.snapshot())?
            };
            drop(current);
            viewer.update(|snapshot| {
                let target = snapshot.edit(&id)?;
                if branch.as_ref().is_some_and(|read| !read.contains(&message_id)) { return Ok(false); }
                if known && !target.annotations.iter().any(|note| note.message_id == message_id) { return Err(()); }
                target.annotate(Note { message_id, label, text }, &order, expected)
            })
        }
        Command::Collect { id } => viewer.collect(&state, &id).await,
        Command::Send { id, draft_version } => {
            let pending = viewer.update(|snapshot| {
                let entry = snapshot.edit(&id)?;
                if entry.draft_version != draft_version || !entry.annotations.is_empty() || entry.receipt == Some(Receipt::Pending) {
                    return Err(());
                }
                entry.receipt = Some(Receipt::Pending);
                Ok(true)
            })?;
            let sent = Arc::clone(pending.entry(&id).unwrap());
            drop(pending);
            // The native request and receipt belong to the server even if the HTTP caller disconnects.
            tokio::spawn(async move {
                let receipt = conversation::reply(&state, sent.harness.to_string(), sent.session_id.to_string(), &sent.text).await;
                state.viewer.update(|snapshot| {
                    let Ok(entry) = snapshot.edit(&id) else { return Ok(false); };
                    if receipt == Receipt::Submitted && entry.draft_version == draft_version { entry.draft(String::new()); }
                    entry.receipt = Some(receipt);
                    Ok(true)
                })
            }).await.expect("native reply task panicked")
        }
    }?;
    Ok(Response::Snapshot(snapshot))
}
