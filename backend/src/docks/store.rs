use std::io;

use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};

use super::{DockError, Docks, RegisteredDock, validate};
use super::groups::{DockGroup, Registry, STYLES};

fn unreadable(error: rusqlite::Error) -> DockError {
    DockError::Unreadable(io::Error::other(error))
}

pub(super) fn write_failed(error: rusqlite::Error) -> DockError {
    DockError::WriteFailed(io::Error::other(error))
}

fn read(db: &Connection) -> Result<Registry, DockError> {
    let mut groups = Vec::new();
    let mut order = Vec::new();
    let mut statement = db.prepare_cached("SELECT id, name, style, position FROM dock_groups ORDER BY position").map_err(unreadable)?;
    let mut rows = statement.query([]).map_err(unreadable)?;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let group = DockGroup {
            id: row.get(0).map_err(unreadable)?,
            name: row.get(1).map_err(unreadable)?,
            style: row.get(2).map_err(unreadable)?,
        };
        if row.get::<_, i64>(3).map_err(unreadable)? != groups.len() as i64
            || group.id.trim().is_empty() || !crate::tasks::valid_group(Some(&group.name))
            || !STYLES.contains(&group.style.as_str()) {
            return Err(DockError::Corrupt("Dock 分组或顺序无效".into()));
        }
        order.push(Some(group.id.clone()));
        groups.push(group);
    }
    let slot = db.query_row("SELECT value FROM settings WHERE key = 'dockUngroupedPosition'", [], |row| row.get::<_, String>(0))
        .optional().map_err(unreadable)?.map_or(Some(groups.len()), |value| serde_json::from_str::<usize>(&value).ok())
        .filter(|&n| n <= groups.len()).ok_or_else(|| DockError::Corrupt("未分组位置无效".into()))?;
    order.insert(slot, None);
    // Double the ordinal to fit an ungrouped slot before any group, including the first.
    let mut statement = db.prepare_cached(
        "SELECT d.id, d.path, d.source_dock_id, d.group_id, d.position, g.position FROM docks d
         LEFT JOIN dock_groups g ON g.id = d.group_id
         ORDER BY coalesce(2 * g.position, 2 * ? - 1), d.position",
    ).map_err(unreadable)?;
    let mut rows = statement.query([slot]).map_err(unreadable)?;
    let mut docks: Vec<RegisteredDock> = Vec::new();
    let mut next = 0;
    while let Some(row) = rows.next().map_err(unreadable)? {
        let group_id = row.get::<_, Option<String>>(3).map_err(unreadable)?;
        if group_id.is_some() && row.get::<_, Option<i64>>(5).map_err(unreadable)?.is_none() {
            return Err(DockError::Corrupt("Dock 指向不存在的分组".into()));
        }
        if docks.last().is_some_and(|prev| prev.group_id != group_id) { next = 0; }
        if row.get::<_, i64>(4).map_err(unreadable)? != next {
            return Err(DockError::Corrupt("Dock 组内位置必须从 0 开始且连续".into()));
        }
        next += 1;
        docks.push(RegisteredDock {
            id: row.get(0).map_err(unreadable)?,
            path: row.get(1).map_err(unreadable)?,
            source_dock_id: row.get(2).map_err(unreadable)?,
            group_id,
        });
    }
    validate(&docks)?;
    Ok(Registry { groups, group_order: order, docks })
}

pub(super) fn insert(db: &Connection, dock: &RegisteredDock, position: usize) -> Result<(), DockError> {
    db.execute("UPDATE docks SET position = position + 1 WHERE group_id IS ? AND position >= ?", params![dock.group_id, position]).map_err(write_failed)?;
    db.execute("INSERT INTO docks (id, path, source_dock_id, group_id, position) VALUES (?, ?, ?, ?, ?)",
        params![dock.id, dock.path, dock.source_dock_id, dock.group_id, position]).map_err(write_failed)?;
    Ok(())
}

pub(super) fn remove(db: &Connection, dock: &RegisteredDock, position: usize) -> Result<(), DockError> {
    db.execute("DELETE FROM docks WHERE id = ?", [&dock.id]).map_err(write_failed)?;
    db.execute("UPDATE docks SET position = position - 1 WHERE group_id IS ? AND position > ?", params![dock.group_id, position]).map_err(write_failed)?;
    Ok(())
}

pub(super) fn place(db: &Connection, dock: &RegisteredDock, position: usize) -> Result<(), DockError> {
    db.prepare_cached("UPDATE docks SET group_id = ?, position = ? WHERE id = ?")
        .map_err(write_failed)?
        .execute(params![dock.group_id, position, dock.id]).map_err(write_failed)?;
    Ok(())
}

pub(super) fn rebind(db: &Connection, id: &str, path: &str) -> Result<(), DockError> {
    db.execute("UPDATE docks SET path = ? WHERE id = ?", [path, id]).map_err(write_failed)?;
    Ok(())
}

pub(super) fn set_source(db: &Connection, id: &str, source: Option<&str>) -> Result<(), DockError> {
    db.execute("UPDATE docks SET source_dock_id = ? WHERE id = ?", params![source, id]).map_err(write_failed)?;
    Ok(())
}

impl Docks {
    pub async fn list(&self) -> Result<Vec<RegisteredDock>, DockError> {
        Ok(self.snapshot().await?.docks)
    }

    pub(crate) async fn snapshot(&self) -> Result<Registry, DockError> {
        self.db.call_raw(|db| {
            let tx = db.transaction().map_err(unreadable)?;
            let registry = read(&tx)?;
            tx.commit().map_err(unreadable)?;
            Ok(registry)
        }).await.map_err(|error| DockError::Unreadable(io::Error::other(error)))?
    }

    pub(super) async fn change(
        &self,
        change: impl FnOnce(&Connection, &mut Registry) -> Result<(), DockError> + Send + 'static,
    ) -> Result<Registry, DockError> {
        self.db.call_raw(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(write_failed)?;
            let mut registry = read(&tx)?;
            change(&tx, &mut registry)?;
            tx.commit().map_err(write_failed)?;
            Ok(registry)
        }).await.map_err(|error| DockError::WriteFailed(io::Error::other(error)))?
    }
}
