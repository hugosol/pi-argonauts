use std::{io, path::{Path, PathBuf}};

use toml::Table;

use super::{Diagnostic, Manifest};
use crate::{
    docks::browse::is_link_like,
    environment::core_reference,
    files::{FileAccess, FileStore},
    suites::{is_builtin_brick, valid_id},
};

pub(crate) fn read(main_dir: &Path, suites: Option<&Path>, report: &mut Vec<Diagnostic>) -> Vec<Manifest> {
    let mut files = Vec::new();
    let root = FileStore
        .with(&[main_dir.to_path_buf()], |access| {
            access.check_directory_path(main_dir)?;
            manifest(access, main_dir, None, &mut files, report);
            Ok(())
        })
        .and_then(|result| result);
    if let Err(error) = root {
        problem(report, main_dir, format!("部署根配置声明发现不完整：{error}"));
    }
    let Some(suites) = suites else { return files };
    let directory = suites.with_file_name("bricks");
    let bricks = FileStore
        .with(std::slice::from_ref(&directory), |access| {
            access.check_directory_path(&directory)?;
            let mut entries = match access.read_dir(&directory) {
                Ok(entries) => entries,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error),
            };
            entries.sort_by_cached_key(|entry| entry.file_name());
            for entry in entries {
                let path = entry.path();
                match access.symlink_metadata(&path) {
                    Ok(meta) if is_link_like(&meta) => {
                        problem(report, &path, "Brick 目录不能是链接或重解析点。");
                        continue;
                    }
                    Ok(meta) if !meta.is_dir() => continue,
                    Ok(_) => {}
                    Err(error) => {
                        problem(report, &path, format!("Brick 配置声明发现不完整：{error}"));
                        continue;
                    }
                }
                let Some(id) = entry.file_name().into_string().ok().filter(|id| valid_id(id).is_ok()) else {
                    problem(report, &path, "Brick ID 无效，未读取配置声明。");
                    continue;
                };
                if is_builtin_brick(&id) {
                    problem(report, &path, "与内置 Brick 重号，未读取配置声明。");
                    continue;
                }
                manifest(access, &path, Some(id), &mut files, report);
            }
            Ok(())
        })
        .and_then(|result| result);
    if let Err(error) = bricks {
        problem(report, &directory, format!("Brick 配置声明发现不完整：{error}"));
    }
    files
}

fn manifest(
    access: &FileAccess,
    directory: &Path,
    brick: Option<String>,
    files: &mut Vec<Manifest>,
    report: &mut Vec<Diagnostic>,
) {
    let path = directory.join("setup.toml");
    let file = match read_table(access, &path) {
        Ok(None) => return,
        Ok(Some(table)) => Manifest::parse(path, brick, table),
        Err(error) => Manifest { path, brick, errors: vec![error], ..Manifest::default() },
    };
    for error in &file.errors {
        problem(report, &file.path, error);
    }
    files.push(file);
}

fn read_table(access: &FileAccess, path: &Path) -> Result<Option<Table>, String> {
    match access.symlink_metadata(path) {
        Ok(meta) if meta.is_file() && !is_link_like(&meta) => {}
        Ok(_) => return Err("配置声明必须是普通文件，不能是链接或重解析点。".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("无法检查配置声明：{error}")),
    }
    let raw = access.read_to_string(path).map_err(|error| format!("无法读取配置声明：{error}"))?;
    toml::from_str(&raw).map(Some).map_err(|error| {
        let line = error.span().map(|span| raw.as_bytes()[..span.start].iter().filter(|&&b| b == b'\n').count() + 1);
        let location = line.map(|n| format!("第 {n} 行")).unwrap_or_default();
        format!("配置声明{location} TOML 格式错误，已忽略整份文件。")
    })
}

impl Manifest {
    pub(crate) fn parse(path: PathBuf, brick: Option<String>, mut table: Table) -> Self {
        let mut file = Self { path, brick, ..Self::default() };
        if table.keys().any(|key| !matches!(key.as_str(), "core" | "features" | "dependencies")) {
            file.errors.push("请离线迁移 setup.toml，依赖声明只允许 core 和 features 分组，已忽略整份文件。".into());
            return file;
        }
        if let Some(value) = table.remove("dependencies") {
            match value.try_into::<std::collections::BTreeSet<String>>() {
                Ok(keys) if file.brick.is_some() && keys.iter().all(|k| core_reference(k)) => file.dependencies = keys,
                _ => file.errors.push("只有 Brick 可以在顶层用 dependencies 引用 core 依赖".into()),
            }
        }
        for (scope, value) in table {
            let toml::Value::Table(group) = value else {
                file.errors.push(format!("{scope} 必须是表"));
                continue;
            };
            file.group(&scope, &scope, group);
        }
        file
    }

    fn group(&mut self, scope: &str, prefix: &str, group: Table) {
        for (name, item) in group {
            let key = format!("{prefix}.{name}");
            if name.contains('.') || !crate::environment::valid_key(&name) {
                self.errors.push(format!("依赖键 {key} 无效"));
                continue;
            }
            if scope == "core" && self.brick.is_some() {
                self.errors.push(format!("Brick 只能声明 features，不能声明 {key} 或设置 required = true"));
                continue;
            }
            let toml::Value::Table(fields) = item else {
                self.errors.push(format!("依赖 {key} 必须是表"));
                continue;
            };
            if !fields.is_empty() && fields.iter().all(|(k, v)| {
                v.is_table() && !matches!(k.as_str(), "config" | "executable" | "dependencies" | "required")
            }) {
                self.group(scope, &key, fields);
                continue;
            }
            match requirement(scope, fields) {
                Ok(declaration) => { self.requirements.insert(key, declaration); }
                Err(error) => self.errors.push(format!("依赖 {key}：{error}")),
            }
        }
    }
}

fn requirement(scope: &str, fields: Table) -> Result<super::Requirement, &'static str> {
    if fields.get("required").is_some_and(|v| !v.is_bool()) {
        return Err("required 必须是布尔值");
    }
    let declaration = toml::Value::Table(fields).try_into::<super::Requirement>()
        .map_err(|_| "只允许 config、executable、required 和 dependencies，请检查字段类型")?;
    if declaration.required && scope != "core" {
        return Err("只有部署根的 core 可以声明 required = true");
    }
    if !declaration.dependencies.is_empty() && (scope != "core" || !declaration.dependencies.iter().all(|k| core_reference(k))) {
        return Err("dependencies 仅允许核心依赖引用其他核心依赖");
    }
    if declaration.config.iter().any(|(k, v)| k != scope || !v.is_table()) {
        return Err("config 下必须使用同一分组的完整配置键（core 或 features）");
    }
    if declaration.executable.is_none() && declaration.config.is_empty() {
        return Err("至少需要 config 或 executable");
    }
    Ok(declaration)
}

fn problem(report: &mut Vec<Diagnostic>, path: &Path, message: impl Into<String>) {
    report.push(Diagnostic {
        kind: "error",
        key: String::new(),
        message: message.into(),
        sources: vec![(path.to_string_lossy().into_owned(), String::new())],
        comparison: None,
    });
}
