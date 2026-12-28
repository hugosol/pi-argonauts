use std::{fs::File, io::Read, path::{Path, PathBuf}, sync::OnceLock};
use crate::{suites::{Suite, Suites, builtins}, tasks::{Harness, TaskError, catalog::ExtensionScope}};

pub(super) struct System {
    entries: Vec<Entry>,
    pub(super) connect_argo_entrypoint: String,
}

pub(super) struct Entry {
    pub(super) path: String,
    pub(super) enabled: bool,
    canonical: OnceLock<Option<PathBuf>>,
}

fn is_connect(id: &str) -> bool {
    matches!(id, "omp-connect-argo" | "pi-connect-argo")
}

fn product_path(root: &Path, relative: &str) -> Result<String, TaskError> {
    let path = crate::paths::absolute(Path::new(relative), root)
        .map_err(|error| TaskError::InvalidSuite(format!("{relative}：{error}")))?;
    path.into_os_string().into_string().map_err(|_| TaskError::InvalidSuite(format!("{relative} 入口不是 UTF-8 路径。")))
}

fn check_file(id: &'static str, path: &str) -> Result<(), TaskError> {
    File::open(path).and_then(|mut file| file.read_exact(&mut [0])).map_err(|error| {
        let problem = if error.kind() == std::io::ErrorKind::NotFound { "不存在" } else { "无法读取" };
        TaskError::InvalidExtension { id, reason: format!("必需扩展「{id}」入口 {path} {problem}：{error}。") }
    })
}

impl Suites {
    pub(crate) fn native_connect(&self, harness: Harness) -> Result<String, TaskError> {
        let (id, relative) = builtins(harness).find(|(id, _)| is_connect(id))
            .ok_or_else(|| TaskError::InvalidSuite(format!("{} 缺少必需的 connect-argo。", harness.label())))?;
        let path = product_path(&self.root, relative)?;
        check_file(id, &path)?;
        Ok(path)
    }
}

impl System {
    pub(super) fn new(root: &Path, suite: &Suite, scope: ExtensionScope, tui: bool) -> Result<Self, TaskError> {
        let mut entries = Vec::with_capacity(crate::suites::fixed::BUILTINS.len());
        let mut connect = None;
        for builtin in crate::suites::fixed::BUILTINS {
            let enabled = builtin.harness == suite.harness() && scope.applies_to(builtin.id, tui);
            let path = product_path(root, builtin.path)?;
            if enabled && builtin.condition.is_some() {
                if !suite.extensions().iter().any(|entry| entry == builtin.path) {
                    return Err(TaskError::InvalidSuite(format!("System Suite 缺少必需扩展「{}」。", builtin.id)));
                }
                check_file(builtin.id, &path)?;
                if is_connect(builtin.id) { connect = Some(path.clone()); }
            }
            entries.push(Entry { path, enabled, canonical: OnceLock::new() });
        }
        let connect_argo_entrypoint = connect.ok_or_else(|| TaskError::InvalidSuite("System Suite 缺少必需的 connect-argo。".into()))?;
        Ok(Self { entries, connect_argo_entrypoint })
    }

    // Only product identity needs link resolution. Ordinary resources are never deduplicated by file identity.
    pub(super) fn builtin(&self, path: &str) -> Option<&Entry> {
        if let Some(entry) = self.entries.iter().find(|entry| entry.path == path) { return Some(entry); }
        #[cfg(windows)]
        if let Some(entry) = self.entries.iter().find(|entry| entry.path.eq_ignore_ascii_case(path)) { return Some(entry); }
        let canonical = Path::new(path).canonicalize().ok()?;
        self.entries.iter().find(|entry| entry.canonical.get_or_init(|| Path::new(&entry.path).canonicalize().ok()).as_ref() == Some(&canonical))
    }
}
