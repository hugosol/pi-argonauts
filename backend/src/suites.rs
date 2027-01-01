//! Suite identity comes from the directory. Native documents are launch inputs,
//! not part of the Task catalog or the editable suite.json document.
mod assembly;
mod fixed;
pub use fixed::SuiteType;
pub(crate) use fixed::builtins;
mod pi;
mod mcp_paths;
mod package;
#[cfg(test)]
mod tests;

use std::{collections::{BTreeMap, HashSet}, path::PathBuf, sync::{Arc, RwLock}};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::{AppState, files::FileStore, tasks::{Harness, TaskError}};
pub use package::valid_id;
pub(crate) use package::Edit;
use package::{Catalog, Origins};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Codemode { On, Only }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "harness", rename_all = "lowercase", deny_unknown_fields)]
pub enum Definition {
    Omp {
        name: String,
        #[serde(default, deserialize_with = "crate::agents::present_value", skip_serializing_if = "Option::is_none")]
        description: Option<Arc<str>>,
        #[serde(default, deserialize_with = "crate::agents::present_value", skip_serializing_if = "Option::is_none")]
        icon: Option<Arc<str>>,
        #[serde(default)] skills: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")] bricks: Vec<String>,
        #[serde(default)] extensions: Vec<String>,
    },
    Pi {
        name: String,
        #[serde(default, deserialize_with = "crate::agents::present_value", skip_serializing_if = "Option::is_none")]
        description: Option<Arc<str>>,
        #[serde(default, deserialize_with = "crate::agents::present_value", skip_serializing_if = "Option::is_none")]
        icon: Option<Arc<str>>,
        #[serde(default)] skills: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")] bricks: Vec<String>,
        #[serde(default)] extensions: Vec<String>,
        #[serde(default)] prompts: Vec<String>,
        #[serde(default, deserialize_with = "crate::agents::present_value", skip_serializing_if = "Option::is_none")]
        codemode: Option<Codemode>,
    },
}

#[derive(Debug, Clone, Default)]
struct Native {
    mcp: Option<Value>,
    lsp: Option<Value>,
    dap: Option<Value>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Suite {
    pub id: String,
    #[serde(rename = "suiteType")]
    pub suite_type: SuiteType,
    #[serde(flatten)]
    pub definition: Definition,
    #[serde(skip)]
    native: Native,
    #[serde(skip)]
    origins: Origins,
}

pub struct Suites {
    pub directory: PathBuf,
    pub generated_directory: PathBuf,
    root: PathBuf,
    files: FileStore,
    catalog: RwLock<Result<Catalog, SuiteError>>,
}

#[derive(Debug, Clone)]
pub enum SuiteErrorKind { Invalid, Storage, NotFound, Conflict }

#[derive(Debug, Clone)]
pub struct SuiteError {
    pub kind: SuiteErrorKind,
    pub code: &'static str,
    pub message: String,
}

impl SuiteError {
    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Self { kind: SuiteErrorKind::Invalid, code: "invalid-suite", message: message.into() }
    }
    pub(crate) fn storage(error: impl std::fmt::Display) -> Self {
        Self { kind: SuiteErrorKind::Storage, code: "suite-storage-failed", message: format!("Suite 存储操作失败：{error}") }
    }
    fn not_found() -> Self {
        Self { kind: SuiteErrorKind::NotFound, code: "suite-not-found", message: "目标 Suite 不存在，可能已被删除。".into() }
    }
    fn brick_not_found() -> Self {
        Self { kind: SuiteErrorKind::NotFound, code: "brick-not-found", message: "目标 Brick 不存在。".into() }
    }
    fn conflict(code: &'static str, message: impl Into<String>) -> Self {
        Self { kind: SuiteErrorKind::Conflict, code, message: message.into() }
    }
}

impl Definition {
    fn bricks(&self) -> &[String] {
        match self { Self::Omp { bricks, .. } | Self::Pi { bricks, .. } => bricks }
    }
    fn harness(&self) -> Harness {
        match self { Self::Omp { .. } => Harness::Omp, Self::Pi { .. } => Harness::Pi }
    }
}

impl Suite {
    fn id(&self) -> &str { &self.id }
    fn harness(&self) -> Harness { self.definition.harness() }
    fn skills(&self) -> &[String] {
        match &self.definition { Definition::Omp { skills, .. } | Definition::Pi { skills, .. } => skills }
    }
    fn extensions(&self) -> &[String] {
        match &self.definition { Definition::Omp { extensions, .. } | Definition::Pi { extensions, .. } => extensions }
    }
    fn require_harness(&self, harness: Harness) -> Result<(), TaskError> {
        if self.harness() != harness {
            return Err(TaskError::InvalidSuite(format!("Suite「{}」不适用于 {}；请明确重选或取消选择。", self.id, harness.label())));
        }
        Ok(())
    }
    fn validate(&self) -> Result<(), SuiteError> {
        let (name, description, icon) = match &self.definition {
            Definition::Omp { name, description, icon, .. } => (name, description, icon),
            Definition::Pi { name, description, icon, prompts, codemode, .. } => {
                if codemode.is_some() != (self.suite_type == SuiteType::Feature) {
                    return Err(SuiteError::invalid("仅 Pi Feature Suite 必须声明 codemode。"));
                }
                if self.native.lsp.is_some() || self.native.dap.is_some() {
                    return Err(SuiteError::invalid("Pi Suite 不支持 lsp.json 或 dap.json。"));
                }
                validate_entries("suite.json", "prompts", prompts)?;
                (name, description, icon)
            }
        };
        if self.suite_type != SuiteType::Feature && (description.is_some() || icon.is_some()) {
            return Err(SuiteError::invalid("仅 Feature Suite 可设置 description 和 icon。"));
        }
        if self.suite_type == SuiteType::Common {
            let fixed = fixed::host(self.harness());
            if self.id != fixed.common || name != fixed.common_name {
                return Err(SuiteError::invalid("不能更改 Common Suite 的名称或宿主。"));
            }
        }
        if name.trim().is_empty() { return Err(SuiteError::invalid("suite.json 的名称不能为空。")); }
        if name.contains("${environment.") { return Err(SuiteError::invalid("suite.json 的名称不支持环境依赖引用。")); }
        validate_entries("suite.json", "skills", self.skills())?;
        validate_entries("suite.json", "extensions", self.extensions())
    }
}

fn validate_entries(file: &str, name: &str, entries: &[String]) -> Result<(), SuiteError> {
    if entries.iter().any(|entry| entry.contains("${environment.")) {
        return Err(SuiteError::invalid(format!("{file} 的 {name} 不支持环境依赖引用。")));
    }
    let mut seen = HashSet::new();
    if entries.iter().any(|value| value.trim().is_empty() || !seen.insert(value)) {
        return Err(SuiteError::invalid(format!("{file} 的 {name} 声明不能包含空值或重复项。")));
    }
    Ok(())
}

impl Suites {
    pub fn new(directory: PathBuf, generated_directory: PathBuf, root: PathBuf) -> Self {
        Self::from_sources(directory, generated_directory, root, None)
    }

    pub(crate) fn from_sources(directory: PathBuf, generated_directory: PathBuf, root: PathBuf, db: Option<&rusqlite::Connection>) -> Self {
        let files = FileStore::default();
        let catalog = files.with(&[directory.clone(), directory.with_file_name("bricks")], |access| {
            Catalog::read(access, &directory, db)
        }).map_err(SuiteError::storage).and_then(|catalog| catalog);
        Self { directory, generated_directory, root, files, catalog: RwLock::new(catalog) }
    }

    pub(crate) fn is_common(id: &str) -> bool { SuiteType::of(id) == SuiteType::Common }

    pub(crate) fn resolve_selection(&self, id: Option<&str>, harness: Harness) -> Result<Option<Arc<Suite>>, TaskError> {
        let id = match id {
            None if harness == Harness::PiDurable => return Ok(None),
            None => fixed::host(harness).common,
            Some(id) if SuiteType::of(id) == SuiteType::Feature => id,
            Some(_) => return Err(TaskError::InvalidSuite("只能选择 Feature Suite。".into())),
        };
        let suite = self.load(id).map_err(|error| TaskError::InvalidSuite(format!("Suite「{id}」：{}", error.message)))?;
        suite.require_harness(harness)?;
        Ok(Some(suite))
    }

}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Inspection { References, Resources, Standalone }

pub(crate) fn is_builtin_brick(id: &str) -> bool {
    fixed::BUILTINS.iter().any(|entry| entry.id == id)
}

#[derive(Clone)]
pub(crate) struct BrickSnapshot(Arc<package::Bricks>);

impl Suites {
    fn brick_snapshot(&self) -> Result<BrickSnapshot, SuiteError> {
        self.with_catalog(|catalog| Ok(BrickSnapshot(catalog.bricks.clone())))
    }

    pub(crate) fn check_brick(&self, id: &str, roots: &crate::paths::Roots) -> Result<Vec<String>, SuiteError> {
        valid_id(id)?;
        let snapshot = self.brick_snapshot()?;
        match snapshot.0.get(id).ok_or_else(SuiteError::brick_not_found)? {
            Ok(brick) => Ok(brick.inspect(id, &self.root, roots, Inspection::Standalone).issues),
            Err(message) => Ok(vec![message.clone()]),
        }
    }

    pub(crate) fn has_snapshot(&self, snapshot: &BrickSnapshot) -> bool {
        self.with_catalog(|catalog| Ok(Arc::ptr_eq(&catalog.bricks, &snapshot.0))).unwrap_or(false)
    }

    pub(crate) fn environment_bricks(&self, roots: &crate::paths::Roots, check: bool)
        -> Result<(BrickSnapshot, Vec<crate::environment::BrickStatus>), SuiteError>
    {
        use crate::environment::{BrickStatus, State};
        let snapshot = self.brick_snapshot()?;
        let mode = if check { Inspection::Resources } else { Inspection::References };
        let statuses = snapshot.0.iter().map(|(id, entry)| match entry {
            Ok(brick) => brick.inspect(id, &self.root, roots, mode),
            Err(message) => BrickStatus {
                name: id.clone(), id: id.clone(), dependencies: Vec::new(), issues: vec![message.clone()], state: State::Invalid,
            },
        }).collect();
        Ok((snapshot, statuses))
    }
}

#[derive(Clone, Serialize)]
struct BrokenSuite { id: String, message: String }

#[derive(Serialize)]
struct NativeNames {
    #[serde(skip_serializing_if = "Vec::is_empty")] mcp: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")] lsp: Vec<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")] dap: Vec<String>,
}

impl Native {
    const MCP_GROUP: &str = "mcpServers";
    const LSP_GROUP: &str = "servers";
    const DAP_GROUP: &str = "adapters";

    fn names(&self) -> Option<NativeNames> {
        fn keys(document: &Option<Value>, group: &str) -> Vec<String> {
            let Some(document) = document else { return Vec::new() };
            document[group].as_object().unwrap().keys().cloned().collect()
        }
        let mcp = keys(&self.mcp, Self::MCP_GROUP);
        let lsp = keys(&self.lsp, Self::LSP_GROUP);
        let dap = keys(&self.dap, Self::DAP_GROUP);
        if mcp.is_empty() && lsp.is_empty() && dap.is_empty() { return None; }
        Some(NativeNames { mcp, lsp, dap })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SuiteList {
    suites: Vec<Arc<Suite>>,
    errors: Vec<BrokenSuite>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    native_names: BTreeMap<String, NativeNames>,
}

pub(crate) enum CatalogAction<'a> {
    List,
    Save(Option<&'a str>, Edit),
    Delete { id: &'a str, revision: &'a str },
}

pub(crate) fn listing(state: &AppState, action: CatalogAction<'_>) -> Result<SuiteList, SuiteError> {
    match action {
        CatalogAction::List => {},
        CatalogAction::Save(target, edit) => state.suites.save(target, edit)?,
        CatalogAction::Delete { id, revision } => state.suites.delete(id, revision, &state.tasks)?,
    }
    let (suites, errors) = state.suites.listing()?;
    let native_names = suites.iter().filter_map(|suite| {
        let names = suite.native.names()?;
        Some((suite.id.clone(), names))
    }).collect();
    Ok(SuiteList { suites, errors, native_names })
}
