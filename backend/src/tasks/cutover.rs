use std::{collections::BTreeMap, sync::{Arc, RwLock}};

use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};

use super::{Harness, Task, TaskError, catalog::{Catalog, ModelOption}};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    enabled: bool,
    model: String,
    thinking: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Options {
    cutover_thinking: BTreeMap<String, Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cutover: Option<View>,
}

#[derive(Debug, Serialize)]
struct View {
    #[serde(flatten)]
    selection: Selection,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn common_levels(model: &ModelOption) -> impl Iterator<Item = &String> {
    let levels = |harness: Harness| model.thinking.get(harness.label()).map(Vec::as_slice).unwrap_or_default();
    let pi = levels(Harness::Pi);
    let durable = levels(Harness::PiDurable);
    levels(Harness::Omp).iter().filter(move |level| {
        #[cfg(windows)]
        if !crate::pi_durable::supported_thinking(level) { return false; }
        pi.contains(level) && durable.contains(level)
    })
}

impl Options {
    pub(super) fn new(catalog: &Catalog, current: Option<Selection>) -> Self {
        let cutover_thinking = catalog.models.iter().filter_map(|model| {
            let levels: Vec<_> = common_levels(model).cloned().collect();
            (!levels.is_empty()).then(|| (model.id.clone(), levels))
        }).collect();
        let cutover = current.map(|selection| {
            let error = selection.validate(catalog).err().map(|error| error.message());
            View { selection, error }
        });
        Self { cutover_thinking, cutover }
    }
}

impl Selection {
    fn validate(&self, catalog: &Catalog) -> Result<(), TaskError> {
        if catalog.models.iter().find(|model| model.id == self.model)
            .is_some_and(|model| common_levels(model).any(|level| level == &self.thinking)) {
            Ok(())
        } else {
            Err(TaskError::InvalidCutover(format!(
                "Cutover 的模型「{}」和思考级别「{}」须同时适用于 Pi、OMP 和 pi-durable，请重新选择。",
                self.model, self.thinking,
            )))
        }
    }
}

pub(crate) struct Cutover {
    db: tokio_rusqlite::Connection,
    current: RwLock<Option<Selection>>,
}

impl Cutover {
    pub(crate) fn load(db: &rusqlite::Connection) -> anyhow::Result<Option<Selection>> {
        let value = db.query_row("SELECT value FROM settings WHERE key = 'model_cutover'", [], |row| row.get::<_, String>(0)).optional()?;
        Ok(value.as_deref().map(serde_json::from_str).transpose()?)
    }

    pub(crate) fn new(db: tokio_rusqlite::Connection, selection: Option<Selection>) -> Self {
        Self { db, current: RwLock::new(selection) }
    }

    pub(crate) fn current(&self) -> Option<Selection> {
        self.current.read().unwrap().clone()
    }

    pub(crate) async fn save(self: &Arc<Self>, selection: Selection, catalog: &Catalog) -> Result<(), TaskError> {
        if selection.enabled || !self.current.read().unwrap().as_ref().is_some_and(|last| {
            last.model == selection.model && last.thinking == selection.thinking
        }) {
            selection.validate(catalog)?;
        }
        let store = Arc::clone(self);
        self.db.call(move |db| -> anyhow::Result<()> {
            db.execute("INSERT INTO settings (key, value) VALUES ('model_cutover', ?1)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value", [serde_json::to_string(&selection)?])?;
            // Publish on the SQLite worker so concurrent saves and cancelled HTTP requests cannot reorder updates.
            *store.current.write().unwrap() = Some(selection);
            Ok(())
        }).await.map_err(|error| TaskError::CutoverWriteFailed(error.to_string()))
    }

    pub(crate) fn apply(&self, task: &mut Task, catalog: &Catalog) -> Result<(), TaskError> {
        let current = self.current.read().unwrap();
        if let Some(selection) = current.as_ref().filter(|choice| choice.enabled) {
            selection.validate(catalog)?;
            task.trigger.model.clone_from(&selection.model);
            task.trigger.thinking.clone_from(&selection.thinking);
        }
        Ok(())
    }
}
