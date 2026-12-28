//! Explicit diagnostics only. Never enumerate a skill collection or execute a command.
use std::{env, fs, io, path::Path};
use crate::{environment::{BrickStatus, State}, paths::Roots, suites::{Inspection, Native, mcp_paths, package::Brick}, tasks::Harness};
use super::Source;

impl Brick {
    pub(in crate::suites) fn inspect(&self, id: &str, root: &Path, roots: &Roots, inspection: Inspection) -> BrickStatus {
        let check = inspection != Inspection::References;
        let mut issues = Vec::new();
        let mut dependencies = Vec::new();
        let pi = self.harnesses.contains(&Harness::Pi);
        for (label, source, entries) in [
            ("skills", Source::Skill, self.skills.as_slice()),
            ("extensions", Source::Extension, self.extensions.as_slice()),
            ("prompts", Source::Prompt, self.prompts.as_deref().unwrap_or_default()),
        ] {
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
        for (file, group, entries) in [
            ("mcp.json", Native::MCP_GROUP, &self.mcp_servers),
            ("lsp.json", Native::LSP_GROUP, &self.lsp_servers),
            ("dap.json", Native::DAP_GROUP, &self.dap_adapters),
        ] {
            let plugin = group == Native::MCP_GROUP && !pi;
            for field in mcp_paths::fields(group, entries, plugin, |_| Some(id)) {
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
