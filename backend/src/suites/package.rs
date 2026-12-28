use std::{collections::BTreeMap, io, path::{Path, PathBuf}};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

mod removal;
mod brick;
mod catalog;

pub(super) use brick::Origins;
pub(super) use catalog::Catalog;

use super::{Definition, Native, Suite, SuiteError, SuiteErrorKind, SuiteType, Suites, fixed};
use crate::{files::{FileAccess, PublishMode}, docks::browse::is_link_like};

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd, Serialize, Deserialize)]
enum Part {
    #[serde(rename = "mcp.json")] Mcp,
    #[serde(rename = "lsp.json")] Lsp,
    #[serde(rename = "dap.json")] Dap,
    // Publish the required document last. A directory alone is not a Suite.
    #[serde(rename = "suite.json")] Suite,
}

impl Part {
    const ALL: [Self; 4] = [Self::Mcp, Self::Lsp, Self::Dap, Self::Suite];

    fn name(self) -> &'static str {
        match self { Self::Suite => "suite.json", Self::Mcp => "mcp.json", Self::Lsp => "lsp.json", Self::Dap => "dap.json" }
    }
}

fn package_file(access: &FileAccess, directory: &Path, name: &str) -> Result<Option<PathBuf>, SuiteError> {
    let path = directory.join(name);
    match access.symlink_metadata(&path) {
        Ok(meta) if meta.is_file() && !is_link_like(&meta) => Ok(Some(path)),
        Ok(_) => Err(SuiteError::invalid(format!("{name} 必须是普通文件。"))),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(SuiteError::storage(format!("{}：{e}", path.display()))),
    }
}

fn read_text(access: &FileAccess, directory: &Path, name: &str) -> Result<Option<String>, SuiteError> {
    let Some(path) = package_file(access, directory, name)? else { return Ok(None) };
    access.read_to_string(&path).map(Some).map_err(|e| SuiteError::storage(format!("{}：{e}", path.display())))
}

pub fn valid_id(id: &str) -> Result<(), SuiteError> {
    let reserved = matches!(id.to_ascii_uppercase().as_bytes(), b"CON" | b"AUX" | b"PRN" | b"NUL" | [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']);
    if reserved || id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return Err(SuiteError::invalid("Suite ID 只能包含英文字母、数字、连字符和下划线，不能使用设备保留名。"));
    }
    Ok(())
}

fn definition(text: &str) -> Result<Definition, SuiteError> {
    serde_json::from_str(text).map_err(|e| SuiteError::invalid(format!("suite.json：{e}")))
}

fn native(part: Part, key: &str, text: Option<&String>) -> Result<Option<Value>, SuiteError> {
    let Some(text) = text else { return Ok(None) };
    let value: Value = serde_json::from_str(text).map_err(|e| SuiteError::invalid(format!("{}：{e}", part.name())))?;
    let Some(entries) = value.get(key).and_then(Value::as_object).filter(|map| map.values().all(Value::is_object)) else {
        return Err(SuiteError::invalid(format!("{} 的 {key} 必须是由配置对象组成的对象。", part.name())));
    };
    for (field, item) in value.as_object().unwrap() {
        if field != key && references_environment(item) {
            return Err(SuiteError::invalid(format!("{} 的 {field} 不支持环境依赖引用。", part.name())));
        }
    }
    for (id, entry) in entries {
        for (field, item) in entry.as_object().unwrap() {
            if field == "command" && item.as_str().and_then(super::mcp_paths::environment_key).is_some() { continue; }
            if references_environment(item) {
                return Err(SuiteError::invalid(format!("{} 的 {id}.{field}：环境依赖引用只能作为 command 的完整值。", part.name())));
            }
        }
    }
    Ok(Some(value))
}

fn references_environment(value: &Value) -> bool {
    match value {
        Value::String(text) => text.contains("${environment."),
        Value::Array(items) => items.iter().any(references_environment),
        Value::Object(items) => items.values().any(references_environment),
        _ => false,
    }
}

#[derive(Clone, Default, Serialize, Deserialize)]
struct Package(BTreeMap<Part, String>);

impl Package {
    fn read(access: &FileAccess, dir: &Path) -> Result<Self, SuiteError> {
        let mut files = BTreeMap::new();
        for part in Part::ALL.into_iter().rev() {
            match read_text(access, dir, part.name())? {
                Some(text) => { files.insert(part, text); }
                None if part == Part::Suite => return Err(SuiteError::not_found()),
                None => {}
            }
        }
        Ok(Self(files))
    }

    fn parse(&self, id: &str, definition: Definition) -> Result<Suite, SuiteError> {
        let suite = Suite {
            id: id.to_owned(),
            suite_type: SuiteType::of(id),
            definition,
            origins: Default::default(),
            native: Native {
                mcp: native(Part::Mcp, Native::MCP_GROUP, self.0.get(&Part::Mcp))?,
                lsp: native(Part::Lsp, Native::LSP_GROUP, self.0.get(&Part::Lsp))?,
                dap: native(Part::Dap, Native::DAP_GROUP, self.0.get(&Part::Dap))?,
            },
        };
        suite.validate()?;
        Ok(suite)
    }
}

#[derive(Serialize)]
pub(crate) struct Editor {
    id: String,
    #[serde(rename = "suiteType")]
    suite_type: SuiteType,
    #[serde(rename = "effectiveComposition", skip_serializing_if = "Option::is_none")]
    effective_composition: Option<brick::Composition>,
    files: BTreeMap<Part, Source>,
    #[serde(skip_serializing_if = "Option::is_none")]
    composition: Option<brick::Composition>,
    #[serde(rename = "brickError", skip_serializing_if = "Option::is_none")]
    brick_error: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Setup {
    files: BTreeMap<&'static str, String>,
}

#[derive(Serialize)]
struct Source { text: String, hash: String }

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Edit {
    id: String,
    files: BTreeMap<Part, Change>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Change {
    text: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    hash: Option<String>,
}

fn hash(text: &str) -> String { format!("{:x}", Sha256::digest(text.as_bytes())) }

fn stale(part: Part) -> SuiteError {
    SuiteError::conflict("suite-conflict", format!("{} 已在外部更改，请重新加载定义后再保存。", part.name()))
}

fn check_revision(part: Part, current: Option<&String>, expected: Option<&str>) -> Result<(), SuiteError> {
    if current.map(|text| hash(text)).as_deref() != expected {
        return Err(stale(part));
    }
    Ok(())
}

impl Suites {
    fn package_directory(&self, access: &FileAccess, id: &str) -> Result<PathBuf, SuiteError> {
        valid_id(id)?;
        if SuiteType::of(id) != SuiteType::Feature { return Err(SuiteError::invalid("固定 Suite 没有可操作的文件包。")); }
        let dir = self.directory.join(id);
        access.check_directory_path(&dir).map_err(SuiteError::storage)?;
        #[cfg(windows)]
        if let Ok(actual) = access.canonicalize(&dir) {
            if actual.file_name() != dir.file_name() { return Err(SuiteError::not_found()); }
        }
        Ok(dir)
    }

    fn source(&self, access: &FileAccess, id: &str) -> Result<Package, SuiteError> {
        Package::read(access, &self.package_directory(access, id)?)
    }


    pub(crate) fn setup(&self, id: &str) -> Result<Setup, SuiteError> {
        self.files.with(std::slice::from_ref(&self.directory), |access| {
            let dir = self.package_directory(access, id)?;
            package_file(access, &dir, Part::Suite.name())?.ok_or_else(SuiteError::not_found)?;
            let mut files = BTreeMap::new();
            for name in ["setup.toml", "setup.md"] {
                if let Some(text) = read_text(access, &dir, name)? {
                    files.insert(name, text);
                }
            }
            Ok(Setup { files })
        }).map_err(SuiteError::storage)?
    }

    pub(crate) fn editor(&self, id: String) -> Result<Editor, SuiteError> {
        self.with_catalog(|catalog| {
            let entry = catalog.entry(&id)?;
            let files = entry.source.0.iter().map(|(&part, text)| (part, Source { hash: hash(text), text: text.clone() })).collect();
            let suite_type = SuiteType::of(&id);
            let composition = entry.suite.as_ref().ok().map(|suite| suite.composition());
            let effective_composition = entry.effective.as_ref().filter(|_| suite_type == SuiteType::Feature).map(|suite| suite.composition());
            Ok(Editor { id, suite_type, files, composition, effective_composition, brick_error: entry.warning.clone() })
        })
    }

    pub(crate) fn save(&self, target: Option<&str>, edit: Edit) -> Result<(), SuiteError> {
        let Edit { id, files } = edit;
        valid_id(&id)?;
        if SuiteType::of(&id) != SuiteType::Feature { return Err(SuiteError::invalid("不能创建或覆盖固定 Suite。")); }
        if target.is_some_and(|value| value != id) { return Err(SuiteError::invalid("编辑不能更改 Suite ID。")); }
        let dir = self.directory.join(&id);
        self.files.with(std::slice::from_ref(&self.directory), |access| {
            let mut package = if target.is_some() {
                self.package_directory(access, &id)?;
                self.with_catalog(|catalog| Ok(catalog.entry(&id)?.source.clone()))?
            } else {
                access.check_directory_path(&self.directory).map_err(SuiteError::storage)?;
                if self.with_catalog(|catalog| Ok(catalog.suites.contains_key(&id)))? || access.try_exists(&dir).map_err(SuiteError::storage)? {
                    return Err(SuiteError::conflict("suite-exists", "Suite ID 已存在。"));
                }
                Package::default()
            };
            let previous = package.0.get(&Part::Suite).and_then(|s| definition(s).ok()).map(|d| d.harness());
            let mut changes = Vec::new();
            for (part, change) in files {
                let current = package.0.get(&part);
                check_revision(part, current, change.hash.as_deref())?;
                if target.is_some() {
                    let disk = read_text(access, &dir, part.name())?;
                    if disk.as_ref() != current {
                        return Err(stale(part));
                    }
                }
                if part != Part::Suite && change.text.trim().is_empty() {
                    if package.0.remove(&part).is_none() { continue; }
                } else {
                    if current == Some(&change.text) { continue; }
                    package.0.insert(part, change.text);
                }
                changes.push((part, change.hash));
            }
            let loaded = self.with_catalog(|catalog| Ok(catalog.feature(&id, package)))?;
            let suite = loaded.suite.as_ref().map_err(Clone::clone)?;
            let package = &loaded.source;
            if previous.is_some_and(|harness| harness != suite.harness()) {
                return Err(SuiteError::invalid("编辑不能更改 Suite 宿主。"));
            }
            if target.is_none() {
                access.create_dir_all(&self.directory).map_err(SuiteError::storage)?;
                let staging = self.directory.join(format!(".new-{}", crate::agents::new_launch_id()));
                access.create_dir(&staging).map_err(SuiteError::storage)?;
                let publish = || {
                    for (part, text) in &package.0 {
                        access.create(staging.join(part.name()), text.as_bytes())?;
                    }
                    access.rename_directory(&staging, &dir)
                };
                publish().map_err(|error| match access.remove_dir_all(&staging) {
                    Ok(()) => SuiteError::storage(error),
                    Err(cleanup) => SuiteError::storage(format!("{error}；清理新建目录失败：{cleanup}")),
                })?;
            } else {
                let mut published = Vec::new();
                for (part, expected) in changes {
                    let path = dir.join(part.name());
                    let check = |access: &FileAccess| check_revision(part, read_text(access, &dir, part.name())?.as_ref(), expected.as_deref());
                    let result = if let Some(text) = package.0.get(&part) {
                        let mode = if expected.is_none() { PublishMode::Create } else { PublishMode::Replace };
                        access.publish_checked(&path, text.as_bytes(), mode, check, SuiteError::storage)
                    } else {
                        check(access).and_then(|_| access.remove_file(&path).map_err(SuiteError::storage))
                    };
                    if let Err(mut error) = result {
                        if !published.is_empty() {
                            error.message.push_str(&format!(" 已保存 {}，请重新加载定义。", published.join("、")));
                        }
                        return Err(error);
                    }
                    published.push(part.name());
                }
            }
            self.catalog.write().unwrap().as_mut().map_err(|e| e.clone())?.suites.insert(id, Ok(loaded));
            Ok(())
        }).map_err(SuiteError::storage)?
    }

    pub(crate) fn check(&self, id: &str, roots: &crate::paths::Roots) -> Result<Vec<String>, SuiteError> {
        let snapshot = self.with_catalog(|catalog| {
            let entry = catalog.entry(id)?;
            let suite = entry.effective.as_ref().map_or_else(|| entry.suite.clone(), |suite| Ok(suite.clone()))?;
            Ok((suite, entry.warning.clone()))
        });
        match snapshot {
            Ok((suite, warning)) => {
                let mut warnings = suite.warnings(&self.root, roots, super::Inspection::Standalone);
                warnings.extend(warning);
                Ok(warnings)
            }
            Err(error) if matches!(error.kind, SuiteErrorKind::Invalid) => Ok(vec![error.message]),
            Err(error) => Err(error),
        }
    }
}
