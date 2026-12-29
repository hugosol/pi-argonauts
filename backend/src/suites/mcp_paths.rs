//! Native argv, env, URLs and nested defaults are opaque to Suite path resolution.
use std::{borrow::Cow, path::{Path, PathBuf}};
use anyhow::{Context, Result};
use serde_json::{Map, Value};
use crate::{paths::Roots, tasks::Harness};
use super::{Native, Origins, Suite};

pub(super) const MCP: &str = "mcp/.mcp.json";

pub(super) fn uses_plugin_root(text: &str) -> bool {
    text.contains("${OMP_PLUGIN_ROOT}") || text.contains("${CLAUDE_PLUGIN_ROOT}")
}

pub(super) fn environment_key(text: &str) -> Option<&str> {
    let key = text.strip_prefix("${environment.")?.strip_suffix('}')?;
    let (scope, _) = key.split_once('.')?;
    (matches!(scope, "core" | "features") && crate::environment::valid_key(key)).then_some(key)
}

pub(super) struct Document<'a> {
    origins: &'a Origins,
    pub file: &'static str,
    group: &'static str,
    value: &'a Value,
    plugin: bool,
}

impl Suite {
    pub(super) fn documents(&self) -> impl Iterator<Item = Document<'_>> {
        [
            (MCP, Native::MCP_GROUP, &self.native.mcp),
            ("lsp.json", Native::LSP_GROUP, &self.native.lsp),
            ("dap.json", Native::DAP_GROUP, &self.native.dap),
        ].into_iter().filter_map(|(file, group, value)| Some(Document {
            origins: &self.origins, file, group, value: value.as_ref()?, plugin: file == MCP && self.harness() == Harness::Omp,
        }))
    }
}

pub(super) struct Field<'a> {
    brick_id: Option<&'a str>,
    pub id: &'a str,
    pub key: &'static str,
    pub text: &'a str,
    pub environment: Option<&'a str>,
}

impl Field<'_> {
    pub fn replacement(&self, roots: &Roots, base: &Path) -> Result<Option<Value>> {
        let path = self.resolve(roots, base)?;
        let text = path.to_string_lossy();
        Ok((text != self.text).then(|| Value::String(text.into_owned())))
    }

    pub fn resolve(&self, roots: &Roots, base: &Path) -> Result<PathBuf> {
        let result = if let Some(key) = self.environment {
            roots.environment_command(self.brick_id, key)
        } else {
            let path = Path::new(self.text);
            if let Some(id) = self.brick_id {
                roots.check_brick_path(id, path)?;
            }
            if self.key == "command" { roots.command(path, base) } else { roots.resolve(path, base) }
        };
        match self.brick_id {
            Some(id) => result.with_context(|| format!("Brick「{id}」{}", self.text)),
            None => result,
        }
    }
}

pub(super) fn fields<'a>(
    group: &'static str, entries: &'a Map<String, Value>, plugin: bool,
    owner: impl Fn(&str) -> Option<&'a str> + 'a,
) -> impl Iterator<Item = Field<'a>> {
    let keys: &[&str] = if group == Native::DAP_GROUP { &["command"] } else { &["command", "cwd"] };
    entries.iter().flat_map(move |(id, config)| {
        let brick_id = owner(id);
        keys.iter().filter_map(move |&key| {
            let text = config.get(key)?.as_str()?;
            if plugin && uses_plugin_root(text) { return None; }
            let environment = if key == "command" { environment_key(text) } else { None };
            Some(Field { brick_id, id, key, text, environment })
        })
    })
}

impl<'a> Document<'a> {
    pub fn fields(&self) -> impl Iterator<Item = Field<'a>> {
        let Self { group, origins, value, plugin, .. } = *self;
        fields(group, value[group].as_object().unwrap(), plugin, move |id| origins.native_brick(group, id))
    }

    pub fn resolve(&self, roots: &Roots, base: &Path) -> Result<Cow<'a, Value>> {
        let mut document = Cow::Borrowed(self.value);
        for field in self.fields() {
            if let Some(value) = field.replacement(roots, base)
                .with_context(|| format!("{} {}.{}", self.file, field.id, field.key))? {
                document.to_mut()[self.group][field.id][field.key] = value;
            }
        }
        Ok(document)
    }
}
