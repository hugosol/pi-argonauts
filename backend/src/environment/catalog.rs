use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

use anyhow::{Context, Result, ensure};
use regex::Regex;
use serde::Deserialize;
use toml::{Table, Value};

use crate::{config::setup::Manifest, paths::Roots};

#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
enum Entry {
    Command { command: String },
    File { entry: String },
}

impl Entry {
    fn parse(value: Value) -> Result<Self> {
        let entry = value.try_into::<Self>().map_err(|_| anyhow::anyhow!(
            "executable 必须同时指定 type 和对应的 command 或 entry，不能混用"
        ))?;
        match &entry {
            Self::Command { command } => ensure!(
                !command.is_empty() && command.trim() == command && !command.contains(['/', '\\', ':', '\0'])
                    && !matches!(command.as_str(), "." | "..") && !command.contains("${"),
                "executable.command 必须是命令名，不能包含路径或引用"
            ),
            Self::File { entry } => ensure!(!entry.trim().is_empty() && !entry.contains('\0'), "executable.entry 需要文件路径"),
        }
        Ok(entry)
    }

    fn resolve(&self, roots: &Roots, base: &Path) -> Result<PathBuf> {
        match self {
            Self::Command { command } => Ok(command.into()),
            Self::File { entry } => roots.resolve(Path::new(entry), base),
        }
    }
}

#[derive(Debug, Default, PartialEq)]
pub(super) struct Declaration {
    entry: Option<Entry>,
    pub check_params: Option<Vec<String>>,
    pub expect_pattern: Option<String>,
    pub dependencies: BTreeSet<String>,
    pub required: bool,
}

impl Declaration {
    fn parse(value: &Value) -> Result<Self> {
        let mut executable = value.clone();
        let fields = executable.as_table_mut().context("executable 必须是表")?;
        let check_params = fields.remove("check_params").map(|v| v.try_into::<Vec<String>>()).transpose()
            .map_err(|_| anyhow::anyhow!("check_params 必须是字符串数组"))?;
        if let Some(params) = &check_params {
            ensure!(!params.iter().any(|p| p.contains('\0')), "check_params 不能包含空字符");
        }
        let expect_pattern = fields.remove("expect_pattern").map(|v| v.try_into::<String>()).transpose()
            .map_err(|_| anyhow::anyhow!("expect_pattern 必须是字符串"))?;
        Ok(Self { entry: Some(Entry::parse(executable)?), check_params, expect_pattern, ..Self::default() })
    }
}

#[derive(Debug)]
pub(super) struct Dependency {
    pub sources: BTreeSet<Option<String>>,
    pub declaration: Declaration,
    pub pattern: Option<Regex>,
    pub entry: PathBuf,
    pub error: Option<String>,
    pub check_error: Option<String>,
}

#[derive(Default, Debug)]
pub(crate) struct Catalog {
    pub(super) dependencies: BTreeMap<String, Dependency>,
    pub(super) bricks: BTreeMap<String, Requirements>,
    pub(super) errors: Vec<String>,
}

#[derive(Default, Debug)]
pub(super) struct Requirements {
    pub keys: BTreeSet<String>,
    pub settings: Vec<String>,
    pub errors: Vec<String>,
    declared_settings: BTreeSet<String>,
}

impl Requirements {
    fn for_brick(file: &Manifest, roots: &Roots) -> Self {
        let mut group = Self { keys: file.dependencies.clone(), errors: file.errors.clone(), ..Self::default() };
        let mut references = Vec::new();
        for (key, value) in file.settings() {
            if !roots.0.get(&key).is_some_and(|setting| setting.value.is_ok()) {
                group.settings.push(key.clone());
            }
            if let Some(text) = value.as_str()
                && let Ok(Some(target)) = crate::paths::feature_reference(Path::new(text))
            {
                references.push((key.clone(), target));
            }
            group.declared_settings.insert(key);
        }
        // A derived setting cannot make a borrowed root available to a command or resource.
        loop {
            let before = group.declared_settings.len();
            for (key, target) in &references {
                if !group.declared_settings.contains(*target) && group.declared_settings.remove(key) {
                    group.errors.push(format!("配置 {key} 引用了本 Brick 未声明的 {target}"));
                }
            }
            if group.declared_settings.len() == before { break; }
        }
        group
    }
}

fn overrides<'a>(table: &'a Table, prefix: &str, entries: &mut BTreeMap<String, &'a Value>) {
    for (name, item) in table {
        let key = format!("{prefix}.{name}");
        if let Some(children) = item.as_table()
            && !children.is_empty() && !children.contains_key("executable") && children.values().all(Value::is_table)
        {
            overrides(children, &key, entries);
        } else {
            entries.insert(key, item);
        }
    }
}

fn local_entry(value: &Value) -> Result<Entry> {
    let executable = value.as_table().filter(|fields| fields.len() == 1)
        .and_then(|fields| fields.get("executable"))
        .context("本机只允许覆盖 executable，请先离线迁移旧的 path")?;
    Entry::parse(executable.clone())
}

pub(crate) fn valid_key(key: &str) -> bool {
    key.split('.').all(|part| {
        !part.is_empty() && part.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    })
}

pub(crate) fn core_reference(key: &str) -> bool {
    key.starts_with("core.") && valid_key(key)
}

impl Catalog {
    pub(crate) fn build(
        files: &[Manifest],
        roots: &Roots,
        local: Option<&Value>,
        local_dir: &Path,
        diagnostics: Option<&[crate::config::Diagnostic]>,
    ) -> Self {
        let mut catalog = Self::default();
        let mut issues = crate::config::setup::declaration_issues(files, diagnostics);
        let mut entries = BTreeMap::new();
        if let Some(local) = local {
            if let Some(table) = local.as_table() {
                for (scope, value) in table {
                    if let Some(group) = value.as_table().filter(|_| matches!(scope.as_str(), "core" | "features")) {
                        overrides(group, scope, &mut entries);
                    } else {
                        catalog.errors.push(format!("environment.{scope} 覆盖无效"));
                    }
                }
            } else {
                catalog.errors.push("environment 覆盖必须是表".into());
            }
        }
        for file in files {
            let mut brick = file.brick.as_ref().map(|_| Requirements::for_brick(file, roots));
            for (key, requirement) in &file.requirements {
                let Some(executable) = &requirement.executable else { continue };
                let (mut declaration, error) = match Declaration::parse(executable) {
                    Ok(declaration) => (declaration, None),
                    Err(error) => (Declaration::default(), Some(error.to_string())),
                };
                if let Some(group) = &mut brick {
                    if let Some(Entry::File { entry }) = &declaration.entry
                        && let Ok(Some(target)) = crate::paths::feature_reference(Path::new(entry))
                        && !group.declared_settings.contains(target)
                    {
                        group.errors.push(format!("依赖 {key} 引用了本 Brick 未声明的 {target}"));
                        continue;
                    }
                    group.keys.insert(key.clone());
                }
                declaration.required = requirement.required;
                declaration.dependencies.clone_from(&requirement.dependencies);
                if let Some(existing) = catalog.dependencies.get_mut(key) {
                    existing.sources.insert(file.brick.clone());
                    if error.is_some() || existing.declaration != declaration {
                        existing.error = Some("环境声明冲突，检测方式不一致".into());
                    }
                    continue;
                }
                let mut check_error = None;
                let pattern = declaration.expect_pattern.as_ref().and_then(|pattern| {
                    if declaration.check_params.is_none() {
                        check_error = Some("expect_pattern 必须与 check_params 一起使用".into());
                        return None;
                    }
                    Regex::new(pattern).map_err(|_| check_error = Some("expect_pattern 正则表达式无效".into())).ok()
                });
                let mut dependency = Dependency {
                    sources: BTreeSet::from([file.brick.clone()]),
                    declaration, pattern, entry: PathBuf::new(), error, check_error,
                };
                if dependency.error.is_none() && !entries.contains_key(key) {
                    let entry = dependency.declaration.entry.as_ref().unwrap();
                    match entry.resolve(roots, file.path.parent().unwrap()) {
                        Ok(path) => dependency.entry = path,
                        Err(error) => dependency.error = Some(error.to_string()),
                    }
                }
                catalog.dependencies.insert(key.clone(), dependency);
            }
            if let (Some(id), Some(mut group)) = (&file.brick, brick) {
                if let Some(messages) = issues.remove(file.path.to_string_lossy().as_ref()) {
                    group.errors.extend(messages);
                }
                for message in &mut group.errors {
                    *message = format!("{}：{message}", file.path.display());
                }
                catalog.errors.extend(group.errors.iter().cloned());
                catalog.bricks.insert(id.clone(), group);
            } else {
                catalog.errors.extend(file.errors.iter().map(|message| format!("{}：{message}", file.path.display())));
            }
        }
        // A standalone service configuration can omit the product manifest.
        if !files.iter().any(|f| f.brick.is_none() && f.requirements.iter().any(|(key, dep)| {
            key == "core.node" || core_reference(key) && dep.executable.is_some()
        })) {
            catalog.dependencies.insert(
                "core.node".into(),
                Dependency {
                    sources: BTreeSet::from([None]), declaration: Declaration::default(), pattern: None,
                    entry: "node".into(), error: None, check_error: None,
                },
            );
        }
        for (key, value) in entries {
            let Some(dependency) = catalog.dependencies.get_mut(&key) else {
                catalog.errors.push(format!("environment.{key}：没有对应的可执行程序声明，未采用本机覆盖"));
                continue;
            };
            if dependency.error.is_some() { continue; }
            match local_entry(value).and_then(|entry| entry.resolve(roots, local_dir)) {
                Ok(entry) => dependency.entry = entry,
                Err(error) => {
                    dependency.entry.clear();
                    dependency.error = Some(format!("environment.{key}.executable：{error}"));
                }
            }
        }
        catalog.validate_graph();
        catalog
    }

    fn validate_graph(&mut self) {
        let mut pending = BTreeMap::new();
        let mut consumers: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
        let mut ready = Vec::new();
        for (key, dep) in &self.dependencies {
            let needs = &dep.declaration.dependencies;
            if needs.is_empty() {
                ready.push(key.as_str());
            } else {
                pending.insert(key.as_str(), needs.len());
            }
            for prior in needs {
                consumers.entry(prior).or_default().push(key);
            }
        }
        while let Some(done) = ready.pop() {
            for next in consumers.remove(done).unwrap_or_default() {
                let count = pending.get_mut(next).unwrap();
                *count -= 1;
                if *count == 0 {
                    pending.remove(next);
                    ready.push(next);
                }
            }
        }
        let invalid: Vec<_> = pending.into_keys().map(str::to_owned).collect();
        for key in invalid {
            let missing = self.dependencies[&key]
                .declaration
                .dependencies
                .iter()
                .find(|k| !self.dependencies.contains_key(*k));
            let reason = missing
                .map(|k| format!("依赖 {k} 未声明"))
                .unwrap_or_else(|| "循环引用或间接依赖未声明".into());
            self.dependencies.get_mut(&key).unwrap().check_error.get_or_insert(reason);
        }
    }

    pub(crate) fn entry(&self, key: &str) -> Result<Option<PathBuf>> {
        let Some(dep) = self.dependencies.get(key) else { return Ok(None) };
        if let Some(error) = &dep.error {
            anyhow::bail!("environment.{key}：{error}");
        }
        Ok(Some(dep.entry.clone()))
    }

    pub(crate) fn command(&self, brick_id: Option<&str>, key: &str) -> Result<PathBuf> {
        if let Some(id) = brick_id && !core_reference(key) {
            ensure!(
                self.bricks.get(id).is_some_and(|group| group.keys.contains(key)),
                "Brick {id} 必须自行声明 environment.{key}"
            );
        }
        self.entry(key)?.with_context(|| format!("未声明 environment.{key}"))
    }

    pub(crate) fn check_setting(&self, brick_id: &str, key: &str) -> Result<()> {
        ensure!(
            self.bricks.get(brick_id).is_some_and(|group| group.declared_settings.contains(key)),
            "Brick {brick_id} 必须自行声明配置 {key}"
        );
        Ok(())
    }
}
