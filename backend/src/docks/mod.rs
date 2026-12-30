//! Dock 登记列表：由后端在共享数据库中持久保存，电脑与手机共享同一份列表。
//!
//! 登记列表是**服务器**状态，不是浏览器的收藏夹：读取、登记与取消登记都经后端完成，取消登记只移除
//! 登记项，不删除目录或文件。登记项将稳定的用户 ID 绑定到服务器上的绝对目录路径；它可以是普通目录，也可以是一个
//! Git 工作树的根目录。新建操作按目录、Git 初始化、登记顺序保留部分效果；不扫描、聚合嵌套仓库。
//!

pub mod browse;
pub mod create;
pub mod git;
mod occupancy;
mod store;
pub mod watch;
pub(crate) mod worktree;

use std::collections::{HashMap, HashSet};

use std::fs;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};

/// 本机 Dock 绑定。来源只按 ID 引用，取消来源登记不删除这条引用。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct RegisteredDock {
    pub id: String,
    pub path: String,
    #[serde(rename = "sourceDockId", skip_serializing_if = "Option::is_none")]
    pub source_dock_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
}

enum Placement {
    Group(Option<String>),
    AfterSource(RegisteredDock),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct GroupChange {
    id: String,
    #[serde(deserialize_with = "Option::<String>::deserialize")]
    group: Option<String>,
}

impl GroupChange {
    fn apply(self, docks: &mut [RegisteredDock]) -> Result<Option<usize>, DockError> {
        check_group(self.group.as_deref())?;
        let index = docks.iter().position(|dock| dock.id == self.id).ok_or(DockError::NotRegistered)?;
        if docks[index].group == self.group { return Ok(None); }
        docks[index].group = self.group;
        Ok(Some(index))
    }
}

/// 一次 Dock 登记请求的明确失败类别。
#[derive(Debug)]
pub enum DockError {
    IdRequired,
    /// 没有填写路径。
    Required,
    /// 路径不是绝对路径：Dock 指服务器上的目录，不能相对进程工作目录猜测。
    NotAbsolute,
    /// 路径在服务器上不存在。
    NotFound,
    /// 路径存在但不是目录。
    NotADirectory,
    /// 路径存在但无法访问（权限、坏的链接目标等）。
    Inaccessible(io::Error),
    AlreadyRegistered(String),
    DirectoryRegistered(String),
    InvalidOrder,
    InvalidGroup,
    SourceCycle,
    /// 要取消的目录不在登记列表中。
    NotRegistered,
    /// 无法读取登记列表。
    Unreadable(io::Error),
    /// 登记列表内容不合法。
    Corrupt(String),
    /// 无法保存登记列表，原登记列表保持不变。
    WriteFailed(io::Error),
}

impl DockError {
    /// 机器可读的失败类别码。
    pub fn code(&self) -> &'static str {
        match self {
            Self::IdRequired => "dock-id-required",
            Self::Required => "path-required",
            Self::NotAbsolute => "path-not-absolute",
            Self::NotFound => "path-not-found",
            Self::NotADirectory => "not-a-directory",
            Self::Inaccessible(_) => "path-inaccessible",
            Self::AlreadyRegistered(_) => "already-registered",
            Self::DirectoryRegistered(_) => "directory-already-registered",
            Self::InvalidOrder => "invalid-dock-order",
            Self::InvalidGroup => "group-invalid",
            Self::SourceCycle => "worktree-source-cycle",
            Self::NotRegistered => "not-registered",
            Self::Unreadable(_) => "registry-unreadable",
            Self::Corrupt(_) => "registry-corrupt",
            Self::WriteFailed(_) => "registry-write-failed",
        }
    }

    /// 面向使用者的说明；存储类错误明确说明原登记列表未被修改。
    pub fn message(&self) -> String {
        match self {
            Self::IdRequired => "请填写稳定的 Dock ID（建议 namespace/name）；ID 不能重复。".to_string(),
            Self::Required => "请填写服务器上的目录路径。".to_string(),
            Self::NotAbsolute => "Dock 路径必须是服务器上的绝对路径。".to_string(),
            Self::NotFound => "该路径在服务器上不存在。".to_string(),
            Self::NotADirectory => "该路径不是目录。".to_string(),
            Self::Inaccessible(error) => format!("无法访问该路径：{error}"),
            Self::AlreadyRegistered(id) => format!("该 Dock ID 已登记：{id}。如需更换本机目录请使用重新绑定。"),
            Self::DirectoryRegistered(id) => format!("该目录已登记为 Dock：{id}。"),
            Self::InvalidOrder => "排序必须包含当前全部 Dock，每个 Dock 只能出现一次。同组 Dock 必须相邻，未分组的 Dock 排在最后。".to_string(),
            Self::InvalidGroup => "分组名称不能为空或包含首尾空白。".to_string(),
            Self::SourceCycle => "来源 Dock 不能直接或间接指向自身。".to_string(),
            Self::NotRegistered => "该 Dock ID 未在本机登记绑定。".to_string(),
            Self::Unreadable(error) => {
                format!("读取 Dock 登记列表失败：{error}。原登记列表未被修改。")
            }
            Self::Corrupt(reason) => {
                format!("Dock 登记列表内容已损坏：{reason}。原登记列表未被修改。")
            }
            Self::WriteFailed(error) => {
                format!("保存 Dock 登记列表失败：{error}。原登记列表未被修改。")
            }
        }
    }
}

pub struct Docks {
    db: tokio_rusqlite::Connection,
    // Git 操作期间不能改绑或取消登记，但不占用数据库连接。
    bindings: tokio::sync::Mutex<()>,
}

impl Docks {
    pub fn new(db: tokio_rusqlite::Connection) -> Self {
        Self { db, bindings: tokio::sync::Mutex::new(()) }
    }

    /// 登记一个真实存在的服务器目录；成功返回登记后的完整列表。
    pub async fn register(&self, id: &str, input: &str, group: Option<String>) -> Result<Vec<RegisteredDock>, DockError> {
        check_group(group.as_deref())?;
        let _guard = self.bindings.lock().await;
        self.insert(checked_id(id)?, input, Placement::Group(group)).await
    }

    async fn insert(&self, id: String, input: &str, placement: Placement) -> Result<Vec<RegisteredDock>, DockError> {
        let path = canonical_candidate(input)?;
        self.change(move |db, docks| {
            check_available(docks, &id, &path)?;
            let (index, source_dock_id, group) = match placement {
                Placement::AfterSource(source) => {
                    let index = checked_source_index(docks, &id, &source)?;
                    (index + 1, Some(source.id), docks[index].group.clone())
                }
                Placement::Group(group) => (group_end(docks, group.as_deref()), None, group),
            };
            let dock = RegisteredDock { id, path, source_dock_id, group };
            if index < docks.len() { store::make_room(db, index)?; }
            store::insert(db, &dock, index)?;
            docks.insert(index, dock);
            Ok(())
        }).await
    }

    pub(crate) async fn set_group(&self, change: GroupChange) -> Result<Vec<RegisteredDock>, DockError> {
        self.change(move |db, docks| {
            if let Some(from) = change.apply(docks)? {
                let dock = docks.remove(from);
                let to = group_end(docks, dock.group.as_deref());
                docks.insert(to, dock);
                for position in from.min(to)..=from.max(to) {
                    store::place(db, &docks[position], position)?;
                }
            }
            Ok(())
        }).await
    }

    pub(crate) async fn reorder(&self, ids: Vec<String>, movement: Option<GroupChange>) -> Result<Vec<RegisteredDock>, DockError> {
        self.change(move |db, docks| {
            if ids.len() != docks.len() { return Err(DockError::InvalidOrder); }
            let mut positions: HashMap<_, _> = ids.into_iter().enumerate().map(|(to, id)| (id, (to, 0))).collect();
            for (from, dock) in docks.iter().enumerate() {
                let (_, original) = positions.get_mut(&dock.id).ok_or(DockError::InvalidOrder)?;
                *original = from;
            }
            let regrouped = movement.map(|change| change.apply(docks)).transpose()?.flatten();
            docks.sort_unstable_by_key(|dock| positions[&dock.id].0);
            if !valid_group_order(docks) { return Err(DockError::InvalidOrder); }
            for dock in docks.iter() {
                let (to, from) = positions[&dock.id];
                if from != to || regrouped == Some(from) {
                    store::place(db, dock, to)?;
                }
            }
            Ok(())
        }).await
    }

    /// Rebind an existing immutable ID without creating a directory.
    pub async fn rebind(&self, id: &str, input: &str) -> Result<Vec<RegisteredDock>, DockError> {
        let id = checked_id(id)?;
        let _guard = self.bindings.lock().await;
        let candidate = canonical_candidate(input)?;
        self.change(move |db, docks| {
            let index = docks.iter().position(|entry| entry.id == id).ok_or(DockError::NotRegistered)?;
            check_directory(docks, &id, &candidate)?;
            if docks[index].path != candidate {
                store::rebind(db, &id, &candidate)?;
                docks[index].path = candidate;
            }
            Ok(())
        }).await
    }

    pub async fn resolve(&self, id: &str) -> Result<String, DockError> {
        let docks = self.list().await?;
        docks.into_iter().find(|entry| entry.id == id).map(|entry| entry.path).ok_or(DockError::NotRegistered)
    }

    /// 取消一个登记；不检查目录是否仍然存在，也不删除任何目录或文件。
    pub async fn unregister(&self, input: &str) -> Result<Vec<RegisteredDock>, DockError> {
        let _guard = self.bindings.lock().await;
        let id = input.trim();
        if id.is_empty() { return Err(DockError::Required); }
        self.remove(id.to_owned()).await
    }

    async fn remove(&self, id: String) -> Result<Vec<RegisteredDock>, DockError> {
        self.change(move |db, docks| {
            let index = docks.iter().position(|dock| dock.id == id).ok_or(DockError::NotRegistered)?;
            docks.remove(index);
            store::remove(db, &id, index, docks.len())
        }).await
    }
}

fn check_group(group: Option<&str>) -> Result<(), DockError> {
    if !crate::tasks::valid_group(group) { return Err(DockError::InvalidGroup); }
    Ok(())
}

fn group_end(docks: &[RegisteredDock], group: Option<&str>) -> usize {
    let Some(name) = group else { return docks.len(); };
    match docks.iter().rposition(|dock| dock.group.as_deref() == Some(name)) {
        Some(index) => index + 1,
        None => docks.partition_point(|dock| dock.group.is_some()),
    }
}

fn valid_group_order(docks: &[RegisteredDock]) -> bool {
    let mut seen = HashSet::new();
    let mut groups = docks.chunk_by(|a, b| a.group == b.group);
    while let Some(entries) = groups.next() {
        let Some(name) = entries[0].group.as_deref() else { return groups.next().is_none(); };
        if !seen.insert(name) { return false; }
    }
    true
}

fn check_directory(docks: &[RegisteredDock], id: &str, path: &str) -> Result<(), DockError> {
    let key = path_key(path);
    if let Some(existing) = docks.iter().find(|dock| dock.id != id && path_key(&dock.path) == key) {
        return Err(DockError::DirectoryRegistered(existing.id.clone()));
    }
    Ok(())
}

fn check_available(docks: &[RegisteredDock], id: &str, path: &str) -> Result<(), DockError> {
    if docks.iter().any(|dock| dock.id == id) {
        return Err(DockError::AlreadyRegistered(id.to_owned()));
    }
    check_directory(docks, id, path)
}

pub(crate) fn would_cycle(docks: &[RegisteredDock], id: &str, source_id: &str) -> bool {
    let mut current = source_id;
    // 先比较 ID，再查登记。新工作树可能复用已取消登记的来源 ID。
    for _ in 0..=docks.len() {
        if current == id { return true; }
        let Some(next) = docks.iter().find(|dock| dock.id == current).and_then(|dock| dock.source_dock_id.as_deref()) else {
            return false;
        };
        current = next;
    }
    true
}

fn binding_index(docks: &[RegisteredDock], binding: &RegisteredDock) -> Result<usize, DockError> {
    docks.iter().position(|dock| dock.id == binding.id && dock.path == binding.path).ok_or(DockError::NotRegistered)
}

fn checked_source_index(docks: &[RegisteredDock], id: &str, source: &RegisteredDock) -> Result<usize, DockError> {
    let index = binding_index(docks, source)?;
    if would_cycle(docks, id, &source.id) { return Err(DockError::SourceCycle); }
    Ok(index)
}

fn validate(docks: &[RegisteredDock]) -> Result<(), DockError> {
    let mut seen = HashSet::with_capacity(docks.len());
    let mut paths = HashSet::with_capacity(docks.len());
    for entry in docks {
        if entry.path.trim().is_empty() {
            return Err(DockError::Corrupt("登记项缺少路径".to_string()));
        }
        if entry.id.trim().is_empty() || entry.id != entry.id.trim() {
            return Err(DockError::Corrupt("登记项需要非空 Dock ID；旧登记格式不受支持，请显式提供路径和 Dock ID".to_string()));
        }
        if entry.source_dock_id.as_deref().is_some_and(|id| id.is_empty() || id != id.trim()) {
            return Err(DockError::Corrupt("来源 Dock ID 无效".to_string()));
        }
        if !crate::tasks::valid_group(entry.group.as_deref()) {
            return Err(DockError::Corrupt("Dock 分组名称无效".to_string()));
        }
        if !seen.insert(&entry.id) {
            return Err(DockError::Corrupt("登记项包含重复 Dock ID".to_string()));
        }
        if !paths.insert(path_key(&entry.path)) {
            return Err(DockError::Corrupt("同一目录不能登记为多个 Dock".to_string()));
        }
    }
    if !valid_group_order(docks) {
        return Err(DockError::Corrupt("同组 Dock 必须相邻，未分组的 Dock 必须排在最后".to_string()));
    }
    Ok(())
}

fn checked_id(input: &str) -> Result<String, DockError> {
    let id = input.trim();
    if id.is_empty() { return Err(DockError::IdRequired); }
    Ok(id.to_owned())
}

/// 校验并规范化一个待登记路径：必须是服务器上的绝对、真实存在的目录。
fn canonical_candidate(input: &str) -> Result<String, DockError> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err(DockError::Required);
    }

    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Err(DockError::NotAbsolute);
    }

    let metadata = fs::metadata(path).map_err(|error| match error.kind() {
        io::ErrorKind::NotFound => DockError::NotFound,
        _ => DockError::Inaccessible(error),
    })?;
    if !metadata.is_dir() {
        return Err(DockError::NotADirectory);
    }

    let canonical = fs::canonicalize(path).map_err(DockError::Inaccessible)?;
    Ok(display_path(&canonical))
}

/// Windows 的 `canonicalize` 返回 `\\?\C:\…` 形式；存回用户可读的普通绝对路径。
pub(crate) fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    if let Some(rest) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = text.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        text
    }
}

/// 路径身份：Windows 上大小写不敏感，结尾分隔符不影响同一性。
pub(crate) fn path_key(path: &str) -> String {
    let trimmed = path.trim();
    let trimmed = if trimmed.len() > 3 {
        trimmed.trim_end_matches(['\\', '/'])
    } else {
        trimmed
    };
    if cfg!(windows) {
        // 同一目录可能以 `/` 或 `\` 书写；登记身份按 Windows 的大小写与分隔符规则比较。
        trimmed.replace('/', "\\").to_lowercase()
    } else {
        trimmed.to_string()
    }
}

pub(crate) fn same_path(left: &str, right: &str) -> bool {
    path_key(left) == path_key(right)
}

fn contains_path(root: &str, candidate: &str) -> bool {
    Path::new(&path_key(candidate)).starts_with(path_key(root))
}

#[derive(Debug)]
pub(crate) enum LookupError { Registry(DockError), Browse(browse::BrowseError) }

pub(crate) async fn registered_dock(state: &crate::AppState, requested: &str) -> Result<String, LookupError> {
    let docks = state.docks.list().await.map_err(LookupError::Registry)?;
    state.dock_watch.reconcile(&docks).await;
    browse::registered_root(&docks, requested).map(str::to_owned).map_err(LookupError::Browse)
}

/// Server-installed folder opener. Receives only the checked, absolute Windows folder path.
#[derive(Clone)]
pub struct ExplorerLauncher(pub std::sync::Arc<dyn Fn(String) -> io::Result<()> + Send + Sync>);

#[cfg(windows)]
fn explore_folder(folder: &str) -> io::Result<()> {
    use windows_sys::Win32::{
        System::Com::{COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize},
        UI::{
            Shell::{SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW, ShellExecuteExW},
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    };

    // Give the Shell a folder, not an explorer.exe command line. This worker has no message loop.
    let path: Vec<u16> = folder.encode_utf16().chain([0]).collect();
    let mut request = SHELLEXECUTEINFOW {
        cbSize: size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        lpVerb: windows_sys::w!("explore"),
        lpFile: path.as_ptr(),
        nShow: SW_SHOWNORMAL,
        ..Default::default()
    };
    // SAFETY: Both terminated strings live through the call. Balance each successful COM
    // initialization on this same thread, including S_FALSE, after capturing the OS error.
    unsafe {
        let hr = CoInitializeEx(std::ptr::null(), (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32);
        if hr < 0 {
            return Err(io::Error::other(format!("初始化 Windows Shell 失败：{hr:#x}")));
        }
        let result = if ShellExecuteExW(&mut request) == 0 {
            Err(io::Error::last_os_error())
        } else {
            Ok(())
        };
        CoUninitialize();
        result
    }
}

#[cfg(not(windows))]
fn explore_folder(_: &str) -> io::Result<()> {
    Err(io::ErrorKind::Unsupported.into())
}

pub(crate) enum OpenRootError {
    Registry(DockError),
    Root(browse::BrowseError),
    Launch(io::Error),
}

pub(crate) async fn open_root(
    docks: &Docks,
    id: &str,
    launcher: Option<ExplorerLauncher>,
) -> Result<(), OpenRootError> {
    if id.trim().is_empty() {
        return Err(OpenRootError::Registry(DockError::IdRequired));
    }
    let root = docks.resolve(id).await.map_err(OpenRootError::Registry)?;
    tokio::task::spawn_blocking(move || {
        // A saved binding can use forward slashes. The Shell needs native separators without \\?\.
        let canonical = browse::checked_root(&root).map_err(OpenRootError::Root)?;
        let folder = display_path(&canonical);
        match launcher {
            Some(ExplorerLauncher(launch)) => launch(folder),
            None => explore_folder(&folder),
        }.map_err(OpenRootError::Launch)
    })
    .await
    .map_err(|error| OpenRootError::Launch(io::Error::other(error)))?
}

pub(crate) enum CreationError {
    Registry(DockError), NotConfigured(std::sync::Arc<str>), Create(create::CreateDockError), TaskFailed,
    Registration { path: String, error: DockError },
}

pub(crate) async fn create_dock(state: &crate::AppState, id: String, name: String, group: Option<String>) -> Result<Vec<RegisteredDock>, CreationError> {
    let id = checked_id(&id).map_err(CreationError::Registry)?;
    check_group(group.as_deref()).map_err(CreationError::Registry)?;
    let _guard = state.docks.bindings.lock().await;
    let docks = state.docks.list().await.map_err(CreationError::Registry)?;
    if docks.iter().any(|dock| dock.id == id) { return Err(CreationError::Registry(DockError::AlreadyRegistered(id))); }
    let parent = state.create_parent_directory.clone().map_err(CreationError::NotConfigured)?;
    let timeout = state.git_timeout;
    let sync_state = state.sync_state.clone();
    let created = tokio::task::spawn_blocking(move || create::create_and_init(&parent, &name, sync_state.command(timeout))).await
        .map_err(|_| CreationError::TaskFailed)?.map_err(CreationError::Create)?;
    let path = display_path(&created);
    let docks = state.docks.insert(id, &path, Placement::Group(group)).await.map_err(|error| CreationError::Registration { path, error })?;
    drop(_guard);
    state.dock_watch.reconcile(&docks).await;
    Ok(docks)
}

pub(crate) async fn register_dock(state: &crate::AppState, id: &str, path: &str, group: Option<String>) -> Result<Vec<RegisteredDock>, DockError> {
    let docks = state.docks.register(id, path, group).await?;
    state.dock_watch.reconcile(&docks).await;
    Ok(docks)
}

pub(crate) async fn rebind_dock(state: &crate::AppState, id: &str, path: &str) -> Result<Vec<RegisteredDock>, DockError> {
    let docks = state.docks.rebind(id, path).await?;
    state.dock_watch.reconcile(&docks).await;
    Ok(docks)
}

pub(crate) async fn unregister_dock(state: &crate::AppState, id: &str) -> Result<Vec<RegisteredDock>, DockError> {
    let docks = state.docks.unregister(id).await?;
    state.dock_watch.reconcile(&docks).await;
    Ok(docks)
}
