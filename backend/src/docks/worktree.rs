use super::{DockError, Registry, check_available, contains_path, create, display_path, git, occupancy, same_path};
use crate::AppState;

pub(crate) enum Action {
    Create { branch: String },
    SetSource { source_dock_id: Option<String> },
    Delete { confirmed_path: String },
}

pub(crate) enum Error {
    Registry(DockError),
    Create(super::CreationError),
    Git(git::GitError),
    Blocked(String),
    Registration { path: String, error: DockError },
    Unregistration { path: String, error: DockError },
    TaskFailed,
}

pub(crate) async fn apply(state: &AppState, id: String, action: Action) -> Result<Registry, Error> {
    let state = state.clone();
    // 请求断开后仍须持有绑定资格，完成 Git 操作后的登记与监听更新。
    tokio::spawn(async move {
        let guard = state.docks.bindings.lock().await;
        let mut docks = state.docks.list().await.map_err(Error::Registry)?;
        let index = docks.iter().position(|dock| dock.id == id).ok_or(Error::Registry(DockError::NotRegistered))?;
        if let Action::Delete { confirmed_path } = &action {
            let dock = &docks[index];
            if !same_path(confirmed_path, &dock.path) {
                return Err(Error::Blocked("Dock 绑定已变化，请刷新列表并重新确认目录。".into()));
            }
            if let Some(child) = docks.iter().find(|other| other.id != dock.id && contains_path(&dock.path, &other.path)) {
                return Err(Error::Blocked(format!("工作树内还有 Dock {}，请先取消登记或改绑。", child.id)));
            }
            if occupancy::in_use(&state, dock).await {
                return Err(Error::Blocked("有 Agent 正在使用该工作树，请先结束相关 Agent。".into()));
            }
        }
        let updated = match action {
            Action::Create { branch } => {
                let (id, path, source) = tokio::task::spawn_blocking(move || {
                    let command = state.sync_state.command(state.git_timeout);
                    let dock = &docks[index];
                    let parent = state.create_parent_directory.map_err(|reason| Error::Create(super::CreationError::NotConfigured(reason)))?;
                    let prefix = dock.id.trim_end_matches(['/', '\\']);
                    let id = format!("{prefix}-{}", branch.replace('/', "-"));
                    let name = id.rsplit(['/', '\\']).next().unwrap();
                    let target = create::worktree_target(&parent, name)
                        .map_err(|error| Error::Create(super::CreationError::Create(error)))?;
                    let path = display_path(&target);
                    check_available(&docks, &id, &path).map_err(Error::Registry)?;
                    if super::would_cycle(&docks, &id, &dock.id) {
                        return Err(Error::Registry(DockError::SourceCycle));
                    }
                    git::add_worktree(&dock.path, std::path::Path::new(&path), &branch, command, &state.git_scheduler)
                        .map_err(Error::Git)?;
                    state.sync_state.invalidate(&git::WorktreeKey::registered(&path));
                    Ok((id, path, docks.swap_remove(index)))
                }).await.map_err(|_| Error::TaskFailed)??;
                state.docks.insert(id, &path, super::Placement::AfterSource(source)).await
                    .map_err(|error| Error::Registration { path, error })?
            }
            Action::SetSource { source_dock_id } => {
                let source = source_dock_id.as_deref().map(|id| {
                    docks.iter().position(|entry| entry.id == id).ok_or(Error::Registry(DockError::NotRegistered))
                }).transpose()?;
                let docks = tokio::task::spawn_blocking(move || {
                    let command = state.sync_state.command(state.git_timeout);
                    let source_path = source.map(|i| docks[i].path.as_str());
                    if !git::validate_worktree_source(&docks[index].path, source_path, command).map_err(Error::Git)? {
                        return Err(Error::Blocked("只能为关联工作树设置来源，来源须为同一仓库的另一个工作树根目录。".into()));
                    }
                    Ok(docks)
                }).await.map_err(|_| Error::TaskFailed)??;
                state.docks.change(move |db, registry| {
                    let entries = &mut registry.docks;
                    let dock = &docks[index];
                    if let Some(i) = source {
                        super::checked_source_index(entries, &dock.id, &docks[i])?;
                    }
                    let index = super::binding_index(entries, dock)?;
                    if entries[index].source_dock_id != source_dock_id {
                        super::store::set_source(db, &dock.id, source_dock_id.as_deref())?;
                        entries[index].source_dock_id = source_dock_id;
                    }
                    Ok(())
                }).await.map_err(Error::Registry)?
            }
            Action::Delete { .. } => {
                let dock = docks.swap_remove(index);
                let dock = tokio::task::spawn_blocking(move || {
                    let command = state.sync_state.command(state.git_timeout);
                    git::remove_worktree(&dock.path, command, &state.git_scheduler).map_err(Error::Git)?;
                    state.sync_state.invalidate(&git::WorktreeKey::registered(&dock.path));
                    Ok::<_, Error>(dock)
                }).await.map_err(|_| Error::TaskFailed)??;
                state.docks.remove(dock.id).await.map_err(|error| Error::Unregistration { path: dock.path, error })?
            }
        };
        drop(guard);
        state.dock_watch.reconcile(&updated.docks).await;
        Ok(updated)
    }).await.map_err(|_| Error::TaskFailed)?
}
