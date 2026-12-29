//! Only explicit checks touch the filesystem. Neither checks nor previews execute commands.
use std::{env, fs, io, path::Path};
use serde_json::{Map, Value, json};
use crate::{environment::{BrickStatus, State}, paths::Roots, suites::{Inspection, Native, SuiteError, Suites, mcp_paths, package::Brick, valid_id}, tasks::Harness};
use super::Source;

struct BrickDocument<'a> {
    file: &'static str,
    resource: &'static str,
    group: &'static str,
    entries: &'a Map<String, Value>,
    plugin: bool,
}

impl BrickDocument<'_> {
    fn fields<'a>(&'a self, id: &'a str) -> impl Iterator<Item = mcp_paths::Field<'a>> {
        mcp_paths::fields(self.group, self.entries, self.plugin, move |_| Some(id))
    }
}

impl Suites {
    pub(crate) fn resolved_brick(&self, id: &str, roots: &Roots) -> Result<Value, SuiteError> {
        valid_id(id)?;
        let snapshot = self.brick_snapshot()?;
        let brick = snapshot.0.get(id).ok_or_else(SuiteError::brick_not_found)?
            .as_ref().map_err(SuiteError::invalid)?;
        let mut resources = Map::new();
        let mut issues = Vec::new();
        for (resource, source, entries) in brick.path_groups() {
            let paths = entries.iter().enumerate().map(|(index, entry)| {
                match source.resolve(entry, Some(id), roots, &self.root, None) {
                    Ok(Some(path)) => return Value::String(path.to_string_lossy().into_owned()),
                    Ok(None) => issues.push(json!({"resource": resource, "index": index, "deferred": true, "message": "发起时确定"})),
                    Err(error) => issues.push(json!({"resource": resource, "index": index, "message": format!("{error:#}")})),
                }
                Value::String(entry.clone())
            }).collect();
            resources.insert(resource.into(), Value::Array(paths));
        }
        for doc in brick.documents() {
            let mut entries = doc.entries.clone();
            for field in doc.fields(id) {
                match field.replacement(roots, &self.root) {
                    Ok(Some(value)) => entries.get_mut(field.id).unwrap()[field.key] = value,
                    Ok(None) => {}
                    Err(error) => issues.push(json!({
                        "resource": doc.resource,
                        "message": format!("{}.{}.{}：{error:#}", doc.group, field.id, field.key),
                    })),
                }
            }
            resources.insert(doc.resource.into(), Value::Object(entries));
        }
        resources.insert("issues".into(), Value::Array(issues));
        Ok(Value::Object(resources))
    }
}

impl Brick {
    fn path_groups(&self) -> [(&'static str, Source, &[String]); 3] {
        [
            ("skills", Source::Skill, &self.skills),
            ("extensions", Source::Extension, &self.extensions),
            ("prompts", Source::Prompt, self.prompts.as_deref().unwrap_or_default()),
        ]
    }

    fn documents(&self) -> [BrickDocument<'_>; 3] {
        [
            BrickDocument { file: "mcp.json", resource: "mcpServers", group: Native::MCP_GROUP,
                entries: &self.mcp_servers, plugin: !self.harnesses.contains(&Harness::Pi) },
            BrickDocument { file: "lsp.json", resource: "lspServers", group: Native::LSP_GROUP, entries: &self.lsp_servers, plugin: false },
            BrickDocument { file: "dap.json", resource: "dapAdapters", group: Native::DAP_GROUP, entries: &self.dap_adapters, plugin: false },
        ]
    }

    pub(in crate::suites) fn inspect(&self, id: &str, root: &Path, roots: &Roots, inspection: Inspection) -> BrickStatus {
        let check = inspection != Inspection::References;
        let mut issues = Vec::new();
        let mut dependencies = Vec::new();
        let pi = self.harnesses.contains(&Harness::Pi);
        for (label, source, entries) in self.path_groups() {
            let file_only = matches!(source, Source::Extension) && pi;
            for entry in entries {
                match source.resolve(entry, Some(id), roots, root, None) {
                    Ok(None) => continue,
                    Err(error) => issues.push(format!("{label}「{entry}」：{error:#}")),
                    Ok(Some(_)) if !check => continue,
                    Ok(Some(path)) => if let Err(error) = readable(&path, file_only) {
                        issues.push(format!("{label}「{entry}」{}：{error}", path.display()));
                    },
                }
            }
        }
        for doc in self.documents() {
            let file = doc.file;
            for field in doc.fields(id) {
                if let Some(key) = field.environment { dependencies.push(key.to_owned()); }
                let problem = match field.resolve(roots, root) {
                    Err(error) => format!("{error:#}"),
                    Ok(_) if !check || (field.environment.is_some() && inspection == Inspection::Resources) => continue,
                    Ok(path) if field.key == "command" => {
                        if command_available(&path) { continue; }
                        format!("未找到可执行程序：{}", path.display())
                    }
                    Ok(path) => match fs::read_dir(&path) {
                        Ok(_) => continue,
                        Err(error) => format!("{}：{error}", path.display()),
                    },
                };
                issues.push(format!("{file} {}.{}「{}」：{problem}", field.id, field.key, field.text));
            }
        }
        let mut status = BrickStatus { id: id.to_owned(), name: self.name.clone(), dependencies, issues, state: State::Unchecked };
        status.include_manifest(&roots.1);
        status
    }
}

fn readable(path: &Path, file_only: bool) -> io::Result<()> {
    let metadata = fs::metadata(path)?;
    if metadata.is_file() { return fs::File::open(path).map(drop); }
    if !file_only && metadata.is_dir() { return fs::read_dir(path).map(drop); }
    Err(io::Error::other(if file_only { "需要具体文件入口" } else { "需要文件或目录" }))
}

fn command_available(path: &Path) -> bool {
    if path.is_absolute() { return executable(path); }
    env::var_os("PATH").is_some_and(|dirs| {
        env::split_paths(&dirs).filter(|dir| dir.is_absolute()).any(|dir| executable(&dir.join(path)))
    })
}

#[cfg(windows)]
fn executable(path: &Path) -> bool {
    let extensions = env::var("PATHEXT").unwrap_or_else(|_| ".COM;.EXE;.BAT;.CMD".into());
    extensions.split(';').filter_map(|ext| ext.strip_prefix('.')).any(|ext| {
        if path.extension().and_then(|suffix| suffix.to_str()).is_some_and(|suffix| suffix.eq_ignore_ascii_case(ext)) {
            return path.is_file();
        }
        let mut candidate = path.as_os_str().to_owned();
        candidate.push(".");
        candidate.push(ext);
        Path::new(&candidate).is_file()
    })
}

#[cfg(unix)]
fn executable(path: &Path) -> bool {
    use std::os::unix::fs::PermissionsExt;
    fs::metadata(path).is_ok_and(|metadata| metadata.is_file() && metadata.permissions().mode() & 0o111 != 0)
}
