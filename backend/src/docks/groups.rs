use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};

use super::{DockError, Docks, RegisteredDock, store::{self, write_failed}};

pub(super) const STYLES: [&str; 5] = ["diamond", "chevron", "ring", "corners", "checker"];

#[derive(Debug, Serialize)]
pub struct DockGroup {
    pub id: String,
    pub name: String,
    pub style: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Registry {
    pub groups: Vec<DockGroup>,
    pub group_order: Vec<Option<String>>,
    pub docks: Vec<RegisteredDock>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewGroup {
    pub name: String,
    #[serde(default, deserialize_with = "crate::agents::present_value")]
    pub style: Option<String>,
}

pub enum GroupTarget {
    Existing(String),
    New(NewGroup),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct GroupChange {
    pub id: String,
    #[serde(deserialize_with = "Option::<String>::deserialize")]
    pub group_id: Option<String>,
}

fn set_slot(db: &Connection, slot: usize) -> Result<(), DockError> {
    db.execute("INSERT INTO settings (key, value) VALUES ('dockUngroupedPosition', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [slot.to_string()]).map_err(write_failed)?;
    Ok(())
}

impl Registry {
    fn check_name(&self, name: &str, except: Option<&str>) -> Result<(), DockError> {
        if !crate::tasks::valid_group(Some(name)) { return Err(DockError::InvalidGroup); }
        if self.groups.iter().any(|g| g.name == name && Some(g.id.as_str()) != except) {
            return Err(DockError::DuplicateGroup);
        }
        Ok(())
    }

    pub(super) fn check_target(&self, target: &Option<GroupTarget>) -> Result<(), DockError> {
        match target {
            Some(GroupTarget::New(group)) => {
                self.check_name(&group.name, None)?;
                if group.style.as_deref().is_some_and(|s| !STYLES.contains(&s)) { return Err(DockError::InvalidStyle); }
            }
            Some(GroupTarget::Existing(id)) if !self.groups.iter().any(|g| &g.id == id) => return Err(DockError::MissingGroup),
            _ => {}
        }
        Ok(())
    }

    pub(super) fn target(&mut self, db: &Connection, target: Option<GroupTarget>) -> Result<Option<String>, DockError> {
        self.check_target(&target)?;
        let new = match target {
            None => return Ok(None),
            Some(GroupTarget::Existing(id)) => return Ok(Some(id)),
            Some(GroupTarget::New(group)) => group,
        };
        let style = new.style.unwrap_or_else(|| STYLES.into_iter()
            .find(|s| !self.groups.iter().any(|g| g.style == *s))
            .unwrap_or(STYLES[self.groups.len() % STYLES.len()]).to_owned());
        let id: String = db.query_row("INSERT INTO dock_groups (id, name, style, position) VALUES (lower(hex(randomblob(16))), ?, ?, ?) RETURNING id",
            params![new.name, style, self.groups.len()], |row| row.get(0)).map_err(write_failed)?;
        let at_end = self.group_order.last() == Some(&None);
        let index = self.group_order.len() - usize::from(at_end);
        self.group_order.insert(index, Some(id.clone()));
        self.groups.push(DockGroup { id: id.clone(), name: new.name, style });
        if at_end { set_slot(db, self.groups.len())?; }
        Ok(Some(id))
    }

    pub(super) fn group_end(&self, id: Option<&str>) -> usize {
        let after: HashSet<_> = self.group_order.iter().map(Option::as_deref).rev().take_while(|g| *g != id).collect();
        self.docks.partition_point(|d| !after.contains(&d.group_id.as_deref()))
    }

    pub(super) fn local_position(&self, index: usize, group: Option<&str>) -> usize {
        self.docks[..index].iter().rev().take_while(|d| d.group_id.as_deref() == group).count()
    }

    fn save_order(&mut self, db: &Connection) -> Result<(), DockError> {
        let ranks: HashMap<_, _> = self.group_order.iter().enumerate().map(|(i, id)| (id.as_deref(), i)).collect();
        if ranks.len() != self.groups.len() + 1 || self.group_order.len() != ranks.len()
            || !ranks.contains_key(&None) || self.groups.iter().any(|g| !ranks.contains_key(&Some(g.id.as_str()))) {
            return Err(DockError::InvalidOrder);
        }
        self.groups.sort_unstable_by_key(|g| ranks[&Some(g.id.as_str())]);
        self.docks.sort_by_key(|d| ranks[&d.group_id.as_deref()]);
        let mut update = db.prepare_cached("UPDATE dock_groups SET position = ?1 WHERE id = ?2 AND position != ?1").map_err(write_failed)?;
        for (i, group) in self.groups.iter().enumerate() {
            update.execute(params![i, group.id]).map_err(write_failed)?;
        }
        set_slot(db, ranks[&None])
    }
}

impl Docks {
    pub(crate) async fn create_group(&self, group: NewGroup) -> Result<Registry, DockError> {
        self.change(move |db, registry| {
            registry.target(db, Some(GroupTarget::New(group)))?;
            Ok(())
        }).await
    }

    pub(crate) async fn edit_group(&self, id: String, name: String, style: String) -> Result<Registry, DockError> {
        self.change(move |db, registry| {
            registry.check_name(&name, Some(&id))?;
            if !STYLES.contains(&style.as_str()) { return Err(DockError::InvalidStyle); }
            let group = registry.groups.iter_mut().find(|g| g.id == id).ok_or(DockError::MissingGroup)?;
            db.execute("UPDATE dock_groups SET name = ?, style = ? WHERE id = ?", params![name, style, id]).map_err(write_failed)?;
            group.name = name;
            group.style = style;
            Ok(())
        }).await
    }

    pub(crate) async fn delete_group(&self, id: String) -> Result<Registry, DockError> {
        self.change(move |db, registry| {
            let index = registry.groups.iter().position(|g| g.id == id).ok_or(DockError::MissingGroup)?;
            registry.groups.remove(index);
            // Append members after existing ungrouped entries even if the removed group preceded them.
            let mut position = registry.docks.iter().filter(|d| d.group_id.is_none()).count();
            let end = registry.group_end(Some(&id));
            let count = registry.local_position(end, Some(&id));
            for dock in &mut registry.docks[end - count..end] {
                dock.group_id = None;
                store::place(db, dock, position)?;
                position += 1;
            }
            registry.docks[end - count..].rotate_left(count);
            registry.group_order.retain(|g| g.as_ref() != Some(&id));
            db.execute("DELETE FROM dock_groups WHERE id = ?", [id]).map_err(write_failed)?;
            registry.save_order(db)
        }).await
    }

    pub(crate) async fn order_groups(&self, order: Vec<Option<String>>) -> Result<Registry, DockError> {
        self.change(move |db, registry| {
            registry.group_order = order;
            registry.save_order(db)
        }).await
    }

    pub(crate) async fn set_group(&self, id: String, target: Option<GroupTarget>) -> Result<Registry, DockError> {
        self.change(move |db, registry| {
            let from = registry.docks.iter().position(|d| d.id == id).ok_or(DockError::NotRegistered)?;
            let group = registry.target(db, target)?;
            if registry.docks[from].group_id == group { return Ok(()); }
            let mut dock = registry.docks.remove(from);
            let old = registry.local_position(from, dock.group_id.as_deref());
            db.execute("UPDATE docks SET position = position - 1 WHERE group_id IS ? AND position > ?", params![dock.group_id, old]).map_err(write_failed)?;
            dock.group_id = group;
            let to = registry.group_end(dock.group_id.as_deref());
            store::place(db, &dock, registry.local_position(to, dock.group_id.as_deref()))?;
            registry.docks.insert(to, dock);
            Ok(())
        }).await
    }

    pub(crate) async fn reorder(&self, ids: Vec<String>, movement: Option<GroupChange>) -> Result<Registry, DockError> {
        self.change(move |db, registry| {
            let docks = &mut registry.docks;
            if ids.len() != docks.len() { return Err(DockError::InvalidOrder); }
            let mut order: HashMap<_, _> = ids.iter().enumerate().map(|(i, id)| (id.as_str(), (i, 0))).collect();
            for group in docks.chunk_by(|a, b| a.group_id == b.group_id) {
                for (position, dock) in group.iter().enumerate() {
                    order.get_mut(dock.id.as_str()).ok_or(DockError::InvalidOrder)?.1 = position;
                }
            }
            let ranks: HashMap<_, _> = registry.group_order.iter().enumerate().map(|(i, id)| (id.as_deref(), i)).collect();
            let mut moved = None;
            if let Some(change) = movement {
                if !ranks.contains_key(&change.group_id.as_deref()) { return Err(DockError::MissingGroup); }
                let dock = docks.iter_mut().find(|d| d.id == change.id).ok_or(DockError::NotRegistered)?;
                if dock.group_id != change.group_id {
                    dock.group_id = change.group_id;
                    moved = Some(change.id);
                }
            }
            docks.sort_unstable_by_key(|d| order[d.id.as_str()].0);
            let mut previous = None;
            for group in docks.chunk_by(|a, b| a.group_id == b.group_id) {
                let rank = ranks[&group[0].group_id.as_deref()];
                if previous.is_some_and(|p| p >= rank) { return Err(DockError::InvalidOrder); }
                previous = Some(rank);
                for (position, dock) in group.iter().enumerate() {
                    if order[dock.id.as_str()].1 != position || moved.as_ref() == Some(&dock.id) {
                        store::place(db, dock, position)?;
                    }
                }
            }
            Ok(())
        }).await
    }
}
