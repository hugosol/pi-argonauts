//! Collect every declaration before deciding which local keys can be written.
mod discovery;
pub(crate) use discovery::read;

#[derive(Default)]
pub(crate) struct Manifest {
    pub path: std::path::PathBuf,
    pub brick: Option<String>,
    pub requirements: BTreeMap<String, Requirement>,
    pub dependencies: std::collections::BTreeSet<String>,
    pub errors: Vec<String>,
}

impl Manifest {
    pub(crate) fn settings(&self) -> BTreeMap<String, &Value> {
        fn add<'a>(settings: &mut BTreeMap<String, &'a Value>, key: String, value: &'a Value) {
            match value {
                Value::Table(table) => {
                    for (name, child) in table {
                        add(settings, field_key(&key, name), child);
                    }
                    return;
                }
                Value::Array(items) => {
                    for (index, child) in items.iter().enumerate() {
                        add(settings, format!("{key}[{index}]"), child);
                    }
                }
                _ => {}
            }
            settings.insert(key, value);
        }

        let mut settings = BTreeMap::new();
        for requirement in self.requirements.values() {
            for (scope, value) in &requirement.config {
                add(&mut settings, scope.clone(), value);
            }
        }
        settings
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Requirement {
    #[serde(default)]
    pub required: bool,
    #[serde(default)]
    pub dependencies: std::collections::BTreeSet<String>,
    #[serde(default)]
    pub config: Table,
    // Validate executable fields separately so a bad entry can't suppress config diagnostics.
    pub executable: Option<Value>,
}
mod edit;
#[cfg(test)]
mod tests;

use std::{collections::BTreeMap, fmt, io, path::Path};

use anyhow::{Context, Result};
use toml::{Table, Value};

use super::{
    Diagnostic,
    view::{Comparison, field_key, safe_value},
};
use crate::{
    files::{FileStore, PublishMode},
    docks::browse::is_link_like,
};

#[derive(Debug)]
pub(super) struct InvalidLocal;

impl fmt::Display for InvalidLocal {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("本机配置 TOML 格式错误，未写入。")
    }
}
impl std::error::Error for InvalidLocal {}

type Source<'a> = (&'a str, &'a Value);
type Declarations<'a> = BTreeMap<Vec<&'a str>, Declaration<'a>>;

#[derive(Default)]
struct Declaration<'a> {
    sources: Vec<Source<'a>>,
    owner: Option<&'a str>,
    owner_conflict: bool,
    required: bool,
}

struct Change<'a> {
    path: Vec<&'a str>,
    key: String,
    value: &'a Value,
    fill: bool,
}

#[cfg(test)]
fn compile(
    main_dir: &Path,
    suites: Option<&Path>,
    local_path: &Path,
    original: Option<&str>,
    report: &mut Vec<Diagnostic>,
) -> Result<String> {
    let files = read(main_dir, suites, report);
    apply(&files, &Table::new(), local_path, original, report)
}

pub(crate) fn declaration_issues(files: &[Manifest], report: Option<&[Diagnostic]>) -> BTreeMap<String, Vec<String>> {
    let mut issues = BTreeMap::<String, Vec<String>>::new();
    if !files.iter().any(|file| file.brick.is_some() && file.requirements.values().any(|r| !r.config.is_empty())) {
        return issues;
    }
    // Read-only callers do not run the local publication plan at startup.
    let mut readonly = Vec::new();
    let report = match report {
        Some(report) => report,
        None => {
            plan(files, "", None, &mut readonly);
            &readonly
        }
    };
    for item in report {
        if item.key.is_empty() || !matches!(item.kind, "conflict" | "error") { continue; }
        for (source, _) in &item.sources {
            let messages = issues.entry(source.clone()).or_default();
            let message = format!("{}：{}", item.key, item.message);
            if messages.last() != Some(&message) {
                messages.push(message);
            }
        }
    }
    issues
}

pub(super) fn describe(files: &[Manifest], local_path: &Path, report: &mut Vec<Diagnostic>) {
    plan(files, &local_path.to_string_lossy(), None, report);
}

pub(super) fn apply(
    files: &[Manifest], main: &Table, local_path: &Path, original: Option<&str>, report: &mut Vec<Diagnostic>,
) -> Result<String> {
    use super::{keys::{AUTH_FILE, AUTH_MODE}, model_login::{PI_FILE, field}};

    let raw = original.unwrap_or_default();
    let local = toml::from_str::<Table>(raw).map(Value::Table).map_err(|_| InvalidLocal);
    let file = local_path.to_string_lossy();
    let mut changes = plan(files, &file, local.as_ref().ok(), report);
    let local = local?;
    // Decide before publishing any setup keys. Even an empty existing local file
    // belongs to a deployment that has not granted credential management rights.
    let mode = field(local.as_table().unwrap(), AUTH_MODE).filter(|v| !unset(v))
        .or_else(|| field(main, AUTH_MODE));
    let borrowed = mode.map_or(original.is_some() || field(main, AUTH_FILE).is_some(), |v| v.as_str() == Some("borrowed"));
    let borrowed_mode = Value::String("borrowed".into());
    let pi_file = Value::String(PI_FILE.into());
    changes.retain_mut(|change| {
        let key = change.key.as_str();
        // Don't shadow a deployment setting with a machine-local default.
        if matches!(key, AUTH_FILE | AUTH_MODE | "core.agent.harnesses.pi")
            && !change.fill && field(main, key).is_some()
        {
            return false;
        }
        if borrowed && matches!(key, AUTH_FILE | AUTH_MODE) {
            change.value = if key == AUTH_MODE { &borrowed_mode } else { &pi_file };
        }
        true
    });
    if changes.is_empty() {
        return Ok(raw.to_owned());
    }

    let result = edit::apply(raw, &changes)?;
    publish(local_path, original, &result).context("本机配置发布失败，请重新读取文件。")?;
    for change in changes {
        let (kind, message) =
            if change.fill { ("filled", "已填入初始值。") } else { ("added", "已新增本机配置。") };
        let source = [(&*file, change.value)];
        report.push(diagnostic(kind, &change.key, message, &source));
        if unset(change.value) {
            report.push(diagnostic("unset", &change.key, "请填写本机配置。", &source));
        }
    }
    Ok(result)
}

fn collect<'a>(
    file: &'a str, owner: &'a str, required: bool, table: &'a Table,
    path: &mut Vec<&'a str>, declarations: &mut Declarations<'a>,
) {
    for (name, value) in table {
        path.push(name);
        let declaration = declarations.entry(path.clone()).or_default();
        declaration.sources.push((file, value));
        if let Value::Table(children) = value {
            collect(file, owner, required, children, path, declarations);
        } else {
            declaration.owner_conflict |= *declaration.owner.get_or_insert(owner) != owner;
            declaration.required |= required;
        }
        path.pop();
    }
}

fn diagnostic(kind: &'static str, key: &str, message: &str, sources: &[Source<'_>]) -> Diagnostic {
    Diagnostic {
        kind,
        key: key.into(),
        message: message.into(),
        sources: sources.iter().map(|(file, value)| {
            // A structural conflict involves a branch, not its nested declaration metadata.
            let shown = if value.is_table() { "[table]".into() } else { safe_value(key, value) };
            ((*file).into(), shown)
        }).collect(),
        comparison: None,
    }
}

fn unset(value: &Value) -> bool {
    value.as_str() == Some(super::keys::UNSET)
}

// TOML permits NaN even inside arrays of tables. IEEE equality alone would
// make two identical declarations conflict and flag every subsequent restart.
fn equal(left: &Value, right: &Value) -> bool {
    match (left, right) {
        (Value::Float(a), Value::Float(b)) => a == b || (a.is_nan() && b.is_nan()),
        (Value::Array(a), Value::Array(b)) => a.len() == b.len() && a.iter().zip(b).all(|(x, y)| equal(x, y)),
        (Value::Table(a), Value::Table(b)) => {
            a.len() == b.len() && a.iter().all(|(k, x)| b.get(k).is_some_and(|y| equal(x, y)))
        }
        _ => left == right,
    }
}

fn plan<'a>(
    files: &'a [Manifest],
    local_file: &str,
    local: Option<&Value>,
    report: &mut Vec<Diagnostic>,
) -> Vec<Change<'a>> {
    let mut declarations = Declarations::new();
    for file in files {
        for (key, requirement) in &file.requirements {
            collect(file.path.to_str().unwrap(), key, requirement.required, &requirement.config, &mut Vec::new(), &mut declarations);
        }
    }
    let mut changes = Vec::new();
    // Raw segment ordering keeps every descendant adjacent to its parent,
    // including quoted names that contain dots or look like array indexes.
    let mut blocked: Option<(Vec<&str>, bool)> = None;
    let file: std::sync::Arc<str> = local_file.into();
    for (path, Declaration { sources, required, owner_conflict, .. }) in declarations {
        let key = path.iter().fold(String::new(), |parent, name| field_key(&parent, name));
        if super::keys::runtime_key(&key) {
            continue;
        }
        let table = sources.iter().any(|(_, value)| value.is_table());
        let leaf = sources.iter().any(|(_, value)| !value.is_table());
        let ancestor = blocked.as_ref().filter(|(prefix, _)| path.starts_with(prefix));
        let skipped = ancestor.is_some();
        let mut actual = sources.iter().map(|(_, value)| *value).filter(|value| !unset(value));
        let initial = actual.next().unwrap_or(sources[0].1);
        let differing = !table && actual.any(|value| !equal(initial, value));
        let current = local.and_then(|root| path.iter().try_fold(root, |value, name| value.get(*name)));
        if leaf {
            let conflict = owner_conflict || table || differing || ancestor.is_some_and(|(_, conflict)| *conflict);
            let overridden = !conflict && current.is_some_and(|value| {
                !value.is_table() && !unset(value) && !equal(initial, value)
            });
            let mut source = diagnostic("source", &key, "配置声明来源。", &sources);
            source.comparison = Some(Box::new(Comparison::new(file.clone(), required, overridden, conflict)));
            report.push(source);
        }
        if table && leaf {
            report.push(diagnostic("conflict", &key, "配置声明冲突：同一键同时声明为表和值。", &sources));
            if !skipped {
                blocked = Some((path, true));
            }
            continue;
        }
        if owner_conflict || differing {
            let message = if owner_conflict { "配置声明冲突：同一配置键归属不同依赖。" } else { "配置声明冲突：初始值不同。" };
            report.push(diagnostic("conflict", &key, message, &sources));
            continue;
        }
        if skipped {
            continue;
        }
        if local.is_none() { continue; }
        if let Some(value) = current
            && table != value.is_table()
        {
            let mut error =
                diagnostic("error", &key, "本机配置的表和值结构与声明不兼容，已保留原结构。", &sources);
            error.sources.push((local_file.into(), safe_value(&key, value)));
            report.push(error);
            blocked = Some((path, false));
            continue;
        }
        if table {
            continue;
        }
        match current {
            Some(value) if !unset(value) => {
                if !unset(initial) && !equal(initial, value) {
                    let mut info = diagnostic("override", &key, "本机配置已覆盖声明的初始值。", &sources);
                    info.sources.push((local_file.into(), safe_value(&key, value)));
                    report.push(info);
                }
            }
            Some(value) if unset(initial) => {
                report.push(diagnostic("unset", &key, "请填写本机配置。", &[(local_file, value)]));
            }
            _ => changes.push(Change { path, key, value: initial, fill: current.is_some() }),
        }
    }
    changes
}

pub(super) fn save_login(
    path: &Path, expected: &super::model_login::Settings, desired: &super::model_login::Settings,
) -> Result<()> {
    let original = match FileStore.read_to_string(path) {
        Ok(raw) => Some(raw),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error.into()),
    };
    let raw = original.as_deref().unwrap_or_default();
    let local = super::keys::parse(raw)?;
    anyhow::ensure!(&super::model_login::Settings::read(&local) == expected, "登录配置已更改，请重启后重试。");
    let mut changes = Vec::new();
    for (key, value) in desired.fields() {
        let Some(value) = value else { continue; };
        let current = super::model_login::field(&local, key);
        if current == Some(value) { continue; }
        anyhow::ensure!(current.is_none_or(|v| v.as_str().is_some()), "登录配置格式无效。");
        changes.push(Change { path: key.split('.').collect(), key: key.into(), value, fill: current.is_some() });
    }
    if changes.is_empty() { return Ok(()); }
    let result = edit::apply(raw, &changes)?;
    publish(path, original.as_deref(), &result)?;
    Ok(())
}

fn publish(path: &Path, original: Option<&str>, result: &str) -> io::Result<()> {
    let directory = path.parent().ok_or_else(|| io::Error::other("本机配置路径无效。"))?;
    FileStore.with(&[path.to_path_buf()], |access| {
        access.check_directory_path(directory)?;
        let mode = if original.is_some() {
            PublishMode::Replace
        } else {
            access.create_dir_all(directory)?;
            PublishMode::Create
        };
        access.publish_checked(
            path,
            result.as_bytes(),
            mode,
            |access| {
                access.check_directory_path(directory)?;
                match access.symlink_metadata(path) {
                    Ok(meta) if meta.is_file() && !is_link_like(&meta) => {
                        if let Some(raw) = original
                            && access.read(path)? == raw.as_bytes()
                        {
                            return Ok(());
                        }
                    }
                    Err(e) if e.kind() == io::ErrorKind::NotFound && original.is_none() => return Ok(()),
                    Err(e) => return Err(e),
                    Ok(_) => {}
                }
                Err(io::Error::other("本机配置已更改，不能覆盖。"))
            },
            |e| e,
        )
    })?
}
