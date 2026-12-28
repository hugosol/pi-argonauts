//! Only cwd-relative skill entries are optional at launch.
mod cache;
mod check;
mod system;

use crate::tasks::catalog::{ExtensionScope, ResolvedEnvConfig};
use system::System;

use std::path::{Path, PathBuf};
use anyhow::{Context, Result};
use crate::{paths::Roots, tasks::{Harness, TaskError}};
use super::{Definition, Suite, Suites, pi};
use cache::Assembly;

#[derive(Clone, Copy)]
pub(super) enum Source { Skill, Extension, Prompt }

impl Source {
    fn resolve(self, entry: &str, brick: Option<&str>, roots: &Roots, base: &Path, cwd: Option<&Path>) -> Result<Option<PathBuf>> {
        let path = Path::new(entry);
        if matches!(self, Self::Skill) && let Some(("cwd", suffix)) = crate::paths::expression(path)? {
            let Some(cwd) = cwd else { return Ok(None); };
            let path = crate::paths::absolute(Path::new(suffix), cwd)?;
            return Ok(path.try_exists()?.then_some(path));
        }
        if let Some(id) = brick {
            roots.check_brick_path(id, path)?;
            return roots.resolve(path, base).map(Some).with_context(|| format!("Brick「{id}」{entry}"));
        }
        roots.resolve(path, base).map(Some)
    }
}

impl Suite {
    fn sources(&self) -> impl Iterator<Item = (Source, &[String])> {
        let prompts = match &self.definition {
            Definition::Pi { prompts, .. } => Some((Source::Prompt, prompts.as_slice())),
            Definition::Omp { .. } => None,
        };
        [(Source::Skill, self.skills()), (Source::Extension, self.extensions())].into_iter().chain(prompts)
    }

    fn assembly_error(&self, error: anyhow::Error) -> TaskError {
        TaskError::InvalidSuite(format!("Suite「{}」资源装配失败：{error:#}", self.id()))
    }
}

impl Suites {
    #[cfg(test)]
    pub(crate) fn validate_environment(&self, suite: Option<&Suite>, harness: Harness, roots: &Roots) -> Result<(), TaskError> {
        let Some(suite) = suite else { return Ok(()); };
        suite.require_harness(harness)?;
        for (source, entries) in suite.sources() {
            for (index, entry) in entries.iter().enumerate() {
                source.resolve(entry, suite.origins.path_brick(source, index), roots, &self.root, None)
                    .map_err(|error| suite.assembly_error(error))?;
            }
        }
        for document in suite.documents() {
            for field in document.fields() {
                field.resolve(roots, &self.root).map_err(|error| suite.assembly_error(error))?;
            }
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn prepare_environment(&self, suite: Option<&Suite>, harness: Harness, roots: &Roots, cwd: &Path) -> Result<Vec<String>, TaskError> {
        let Some(suite) = suite else { return Ok(Vec::new()); };
        suite.require_harness(harness)?;
        self.assemble(suite, roots, cwd, true, None).map_err(|error| suite.assembly_error(error))
    }

    pub(crate) fn managed_environment(
        &self, suite: &Suite, roots: &Roots, cwd: &Path, scope: ExtensionScope, tui: bool, publish: bool,
    ) -> Result<ResolvedEnvConfig, TaskError> {
        let system = System::new(&self.root, suite, scope, tui)?;
        let suite_args = self.assemble(suite, roots, cwd, publish, Some(&system))
            .map_err(|error| suite.assembly_error(error))?;
        Ok(ResolvedEnvConfig { suite_args, connect_argo_entrypoint: system.connect_argo_entrypoint })
    }

    fn assemble(&self, suite: &Suite, roots: &Roots, cwd: &Path, publish: bool, system: Option<&System>) -> Result<Vec<String>> {
        let mut files = Vec::new();
        match &suite.definition {
            Definition::Pi { codemode, .. } => {
                let mcp = suite.documents().next().map(|doc| doc.resolve(roots, &self.root)).transpose()?;
                files.push(("pi-suite.json", pi::config(&codemode.unwrap_or(super::Codemode::On), mcp.as_deref())?));
            }
            Definition::Omp { .. } => {
                for document in suite.documents() {
                    let value = document.resolve(roots, &self.root)?;
                    files.push((document.file, serde_json::to_string(value.as_ref())?));
                }
            }
        }
        let assembly = Assembly::new(self, suite.id(), files, publish);
        let mut args = Vec::new();
        for (source, entries) in suite.sources() {
            let flag = match source {
                Source::Skill => {
                    args.push("--no-skills".into());
                    "--skill"
                }
                Source::Extension => {
                    if (suite.native.lsp.is_some() || suite.native.dap.is_some()) && let Some(output) = &assembly {
                        args.extend(["--plugin-dir".into(), output.path.to_string_lossy().into_owned()]);
                    }
                    "--extension"
                }
                Source::Prompt => {
                    pi::add_builtins(&mut args);
                    args.push("--no-prompt-templates".into());
                    "--prompt-template"
                }
            };
            let start = args.len();
            args.reserve(2 * entries.len());
            for (index, entry) in entries.iter().enumerate() {
                let brick = suite.origins.path_brick(source, index);
                let Some(path) = source.resolve(entry, brick, roots, &self.root, Some(cwd))
                    .with_context(|| format!("{flag} {entry}"))? else { continue; };
                let mut path = path.to_string_lossy();
                if matches!(source, Source::Extension) {
                    if let Some(entry) = system.and_then(|system| system.builtin(&path)) {
                        if !entry.enabled { continue; }
                        path = std::borrow::Cow::Borrowed(&entry.path);
                    }
                    if args[start..].chunks_exact(2).any(|pair| pair[1] == path) { continue; }
                }
                args.extend([flag.into(), path.into_owned()]);
            }
        }
        if let Some(output) = assembly {
            if publish {
                output.publish(&self.files).with_context(|| output.path.display().to_string())?;
            }
            if suite.harness() == Harness::Pi {
                args.extend(["--pi-suite-config".into(), output.path.join("pi-suite.json").to_string_lossy().into_owned()]);
            } else if suite.native.mcp.is_some() {
                args.extend(["--extension".into(), output.path.join("mcp").to_string_lossy().into_owned()]);
            }
        }
        Ok(args)
    }
}

