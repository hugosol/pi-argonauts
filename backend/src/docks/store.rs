use std::io;

use rusqlite::{Connection, TransactionBehavior, params};

use super::{DockError, Docks, RegisteredDock, validate};

fn unreadable(error: rusqlite::Error) -> DockError {
    DockError::Unreadable(io::Error::other(error))
}

fn write_failed(error: rusqlite::Error) -> DockError {
    DockError::WriteFailed(io::Error::other(error))
}

fn read(db: &Connection) -> Result<Vec<RegisteredDock>, DockError> {
    let mut statement = db.prepare_cached(
        "SELECT id, path, source_dock_id, group_name, position FROM docks ORDER BY position",
    ).map_err(unreadable)?;
    let mut rows = statement.query([]).map_err(unreadable)?;
    let mut docks = Vec::new();
    while let Some(row) = rows.next().map_err(unreadable)? {
        let position: i64 = row.get(4).map_err(unreadable)?;
        if usize::try_from(position) != Ok(docks.len()) {
            return Err(DockError::Corrupt("Dock 排序位置必须从 0 开始且连续".into()));
        }
        docks.push(RegisteredDock {
            id: row.get(0).map_err(unreadable)?,
            path: row.get(1).map_err(unreadable)?,
            source_dock_id: row.get(2).map_err(unreadable)?,
            group: row.get(3).map_err(unreadable)?,
        });
    }
    validate(&docks)?;
    Ok(docks)
}

pub(super) fn insert(db: &Connection, dock: &RegisteredDock, position: usize) -> Result<(), DockError> {
    db.prepare_cached("INSERT INTO docks (id, path, source_dock_id, group_name, position) VALUES (?, ?, ?, ?, ?)")
        .map_err(write_failed)?
        .execute(params![dock.id, dock.path, dock.source_dock_id, dock.group, position]).map_err(write_failed)?;
    Ok(())
}

pub(super) fn make_room(db: &Connection, position: usize) -> Result<(), DockError> {
    db.execute("UPDATE docks SET position = position + 1 WHERE position >= ?", [position]).map_err(write_failed)?;
    Ok(())
}

pub(super) fn remove(db: &Connection, id: &str, position: usize, remaining: usize) -> Result<(), DockError> {
    db.execute("DELETE FROM docks WHERE id = ?", [id]).map_err(write_failed)?;
    if position < remaining {
        db.execute("UPDATE docks SET position = position - 1 WHERE position > ?", [position]).map_err(write_failed)?;
    }
    Ok(())
}

pub(super) fn place(db: &Connection, dock: &RegisteredDock, position: usize) -> Result<(), DockError> {
    db.prepare_cached("UPDATE docks SET group_name = ?, position = ? WHERE id = ?")
        .map_err(write_failed)?
        .execute(params![dock.group, position, dock.id]).map_err(write_failed)?;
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
        self.db.call_raw(|db| read(db)).await.map_err(|error| DockError::Unreadable(io::Error::other(error)))?
    }

    pub(super) async fn change(
        &self,
        change: impl FnOnce(&Connection, &mut Vec<RegisteredDock>) -> Result<(), DockError> + Send + 'static,
    ) -> Result<Vec<RegisteredDock>, DockError> {
        self.db.call_raw(move |db| {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(write_failed)?;
            let mut docks = read(&tx)?;
            change(&tx, &mut docks)?;
            tx.commit().map_err(write_failed)?;
            Ok(docks)
        }).await.map_err(|error| DockError::WriteFailed(io::Error::other(error)))?
    }
}
