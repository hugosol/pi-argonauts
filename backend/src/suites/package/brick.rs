//! Only the definition loader reads Brick files. Composition uses the loaded directory.
use std::{collections::BTreeMap, path::Path, sync::Arc};

use axum::http::Uri;
use serde::{Deserialize, Serialize, de::IntoDeserializer};
use serde_json::{Map, Value, json};

use super::{Definition, FileAccess, Native, Part, Suite, SuiteError, native, read_text, valid_id};
use crate::{suites::{fixed, validate_entries}, tasks::Harness};

pub(in crate::suites) type Bricks = BTreeMap<String, Result<Arc<Brick>, String>>;

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum SourceRole {
    Upstream,
    Adaptation,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct BrickSource {
    #[serde(deserialize_with = "source_role")]
    role: SourceRole,
    #[serde(deserialize_with = "source_url")]
    url: String,
}

// Serde also accepts a unit variant as an object, such as {"upstream": null}.
fn source_role<'de, D: serde::Deserializer<'de>>(d: D) -> Result<SourceRole, D::Error> {
    SourceRole::deserialize(String::deserialize(d)?.into_deserializer())
}

fn source_url<'de, D: serde::Deserializer<'de>>(d: D) -> Result<String, D::Error> {
    let url = String::deserialize(d)?;
    if !valid_source_url(&url) {
        return Err(serde::de::Error::custom("sources 的 url 必须是含主机名的 HTTP 或 HTTPS 地址。"));
    }
    Ok(url)
}

fn valid_source_url(url: &str) -> bool {
    if url.chars().any(|c| c == '\\' || c.is_whitespace() || c.is_control()) { return false; }
    let Ok(uri) = url.split('#').next().unwrap().parse::<Uri>() else { return false };
    let (Some("http" | "https"), Some(authority)) = (uri.scheme_str(), uri.authority()) else { return false };
    let host = authority.host();
    if host.is_empty() { return false; }
    if let Some(ip) = host.strip_prefix('[') {
        if !ip.strip_suffix(']').is_some_and(|s| s.parse::<std::net::Ipv6Addr>().is_ok()) { return false; }
    }
    // Uri accepts a non-numeric or out-of-range port, but a browser cannot open it.
    authority.as_str().rsplit('@').next() == Some(host)
        || authority.port().is_some_and(|port| port.as_str().bytes().all(|b| b.is_ascii_digit()))
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(in crate::suites) struct Brick {
    pub(in crate::suites) name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, deserialize_with = "present_value", skip_serializing_if = "Option::is_none")]
    icon: Option<std::borrow::Cow<'static, str>>,
    #[serde(default, deserialize_with = "crate::scheduler::object_array")]
    sources: Vec<BrickSource>,
    pub(in crate::suites) harnesses: Vec<Harness>,
    #[serde(default)]
    pub(in crate::suites) skills: Vec<String>,
    #[serde(default)]
    pub(in crate::suites) extensions: Vec<String>,
    #[serde(default, deserialize_with = "present_value")]
    pub(in crate::suites) prompts: Option<Vec<String>>,
    #[serde(skip_deserializing)]
    pub(in crate::suites) mcp_servers: Map<String, Value>,
    #[serde(skip_deserializing)]
    pub(in crate::suites) lsp_servers: Map<String, Value>,
    #[serde(skip_deserializing)]
    pub(in crate::suites) dap_adapters: Map<String, Value>,
}

// Omission is allowed, but an explicit null is not a declaration.
fn present_value<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

pub(super) fn read_bricks(access: &FileAccess, directory: &Path) -> Result<Bricks, SuiteError> {
    let root = directory.with_file_name("bricks");
    access.check_directory_path(&root).map_err(SuiteError::storage)?;
    let entries = match access.read_dir(&root) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Bricks::new()),
        Err(e) => return Err(SuiteError::storage(e)),
    };
    let mut bricks = Bricks::new();
    for entry in entries {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) { continue; }
        let Ok(id) = entry.file_name().into_string() else { continue };
        let result = Brick::read(access, &root, &id).map(Arc::new).map_err(|e| e.message);
        bricks.insert(id, result);
    }
    Ok(bricks)
}

impl Brick {
    pub(super) fn builtin(entry: &fixed::Builtin) -> Self {
        Self {
            name: entry.id.to_owned(), description: None, icon: Some(entry.icon.into()),
            sources: Vec::new(), harnesses: vec![entry.harness],
            skills: Vec::new(), extensions: vec![entry.path.to_owned()], prompts: Some(Vec::new()),
            mcp_servers: Map::new(), lsp_servers: Map::new(), dap_adapters: Map::new(),
        }
    }

    fn read(access: &FileAccess, root: &Path, id: &str) -> Result<Self, SuiteError> {
        valid_id(id).map_err(|_| SuiteError::invalid("Brick ID 无效。"))?;
        let dir = root.join(id);
        access.check_directory_path(&dir).map_err(SuiteError::storage)?;
        #[cfg(windows)]
        if let Ok(actual) = access.canonicalize(&dir) && actual.file_name() != dir.file_name() {
            return Err(SuiteError::invalid("Brick ID 与目录名不匹配。"));
        }
        let raw = read_text(access, &dir, "brick.json")?.ok_or_else(|| SuiteError::invalid("缺少 brick.json。"))?;
        let mut brick: Self = serde_json::from_str(&raw).map_err(|e| SuiteError::invalid(format!("brick.json：{e}")))?;
        if brick.name.trim().is_empty() || brick.harnesses.is_empty() || brick.harnesses.contains(&Harness::PiDurable) {
            return Err(SuiteError::invalid("brick.json 需要名称和适用宿主（pi 或 omp）。"));
        }
        if brick.prompts.is_some() && brick.harnesses.contains(&Harness::Omp) {
            return Err(SuiteError::invalid("brick.json 的 prompts 仅适用于 Pi 单宿主 Brick。"));
        }
        validate_entries("brick.json", "skills", &brick.skills)?;
        validate_entries("brick.json", "extensions", &brick.extensions)?;
        validate_entries("brick.json", "prompts", brick.prompts.get_or_insert_default())?;
        for (part, group, target) in [
            (Part::Mcp, Native::MCP_GROUP, &mut brick.mcp_servers),
            (Part::Lsp, Native::LSP_GROUP, &mut brick.lsp_servers),
            (Part::Dap, Native::DAP_GROUP, &mut brick.dap_adapters),
        ] {
            let text = read_text(access, &dir, part.name())?;
            if text.is_some() && part != Part::Mcp && brick.harnesses.contains(&Harness::Pi) {
                return Err(SuiteError::invalid(format!("{} 仅适用于 OMP 单宿主 Brick。", part.name())));
            }
            let Some(mut doc) = native(part, group, text.as_ref())? else { continue };
            if let Some(field) = doc.as_object().unwrap().keys().find(|field| field.as_str() != group) {
                return Err(SuiteError::invalid(format!("Brick 的 {} 只能包含 {group}，不支持顶层字段 {field}。", part.name())));
            }
            let Value::Object(entries) = doc[group].take() else { unreachable!() };
            *target = entries;
        }
        Ok(brick)
    }
}

impl Suite {
    pub(super) fn validate_references(&mut self, bricks: &Bricks) -> Result<Vec<String>, SuiteError> {
        let common = self.suite_type == super::SuiteType::Common;
        let harness = self.harness();
        let mut errors = Vec::new();
        let (Definition::Pi { bricks: ids, .. } | Definition::Omp { bricks: ids, .. }) = &mut self.definition;
        ids.retain(|id| {
            let reason = match bricks.get(id) {
                None => Some("缺少 brick.json。".to_owned()),
                Some(Err(message)) => Some(message.clone()),
                Some(Ok(brick)) if !brick.harnesses.contains(&harness) => Some(format!("不适用于 {}。", harness.label())),
                _ => None,
            };
            if let Some(reason) = reason {
                errors.push(format!("Suite「{}」引用的 Brick「{id}」：{reason}", self.id));
                false
            } else { true }
        });
        if !common && !errors.is_empty() { return Err(SuiteError::invalid(errors.join("\n"))); }
        Ok(errors)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Origin {
    suite_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    brick_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    condition: Option<&'static str>,
}

#[derive(Debug, Default, Clone)]
pub(in crate::suites) struct Origins {
    skills: Vec<Arc<Origin>>,
    extensions: Vec<Arc<Origin>>,
    prompts: Vec<Arc<Origin>>,
    mcp: BTreeMap<String, Arc<Origin>>,
    lsp: BTreeMap<String, Arc<Origin>>,
    dap: BTreeMap<String, Arc<Origin>>,
}

impl Origins {
    pub(in crate::suites) fn path_brick(&self, source: crate::suites::assembly::Source, index: usize) -> Option<&str> {
        use crate::suites::assembly::Source;
        let entries = match source {
            Source::Skill => &self.skills,
            Source::Extension => &self.extensions,
            Source::Prompt => &self.prompts,
        };
        entries[index].brick_id.as_deref()
    }

    pub(in crate::suites) fn native_brick(&self, group: &str, id: &str) -> Option<&str> {
        let entries = match group {
            Native::MCP_GROUP => &self.mcp,
            Native::LSP_GROUP => &self.lsp,
            Native::DAP_GROUP => &self.dap,
            _ => unreachable!(),
        };
        entries[id].brick_id.as_deref()
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Composition {
    skills: Vec<PathEntry>,
    extensions: Vec<PathEntry>,
    prompts: Vec<PathEntry>,
    mcp_servers: BTreeMap<String, NativeEntry>,
    lsp_servers: BTreeMap<String, NativeEntry>,
    dap_adapters: BTreeMap<String, NativeEntry>,
}

#[derive(Serialize)]
struct PathEntry {
    path: String,
    #[serde(flatten)]
    origin: Arc<Origin>,
}

#[derive(Serialize)]
struct NativeEntry {
    config: Value,
    #[serde(flatten)]
    origin: Arc<Origin>,
}

struct Resources<'a> {
    origin: Arc<Origin>,
    skills: &'a [String],
    extensions: &'a [String],
    prompts: &'a [String],
    mcp: Option<&'a Map<String, Value>>,
    lsp: Option<&'a Map<String, Value>>,
    dap: Option<&'a Map<String, Value>>,
}

fn paths<'a>(sources: &[Resources<'a>], select: fn(&Resources<'a>) -> &'a [String], origins: &mut Vec<Arc<Origin>>) -> Vec<String> {
    let mut seen = std::collections::HashSet::new();
    let mut result = Vec::new();
    for source in sources {
        for path in select(source) {
            if seen.insert(path) {
                result.push(path.clone());
                origins.push(source.origin.clone());
            }
        }
    }
    result
}

fn merge<'a>(sources: &[Resources<'a>], group: &str, select: fn(&Resources<'a>) -> Option<&'a Map<String, Value>>,
    origins: &mut BTreeMap<String, Arc<Origin>>) -> Option<Value> {
    let mut result = None;
    for source in sources.iter().rev() {
        let Some(entries) = select(source) else { continue };
        let additions = if source.origin.brick_id.is_some() {
            if entries.is_empty() { continue; }
            entries
        } else {
            let doc = result.get_or_insert_with(|| json!({(group):{}}));
            for (key, value) in entries {
                if key != group && doc.get(key).is_none() { doc[key] = value.clone(); }
            }
            entries[group].as_object().unwrap()
        };
        let doc = result.get_or_insert_with(|| json!({(group):{}}));
        let target = doc[group].as_object_mut().unwrap();
        for (name, value) in additions {
            if target.contains_key(name) { continue; }
            target.insert(name.clone(), value.clone());
            origins.insert(name.clone(), source.origin.clone());
        }
    }
    result
}

impl Suite {
    pub(super) fn compose(&self, earlier: &[&Suite], bricks: &Bricks) -> Arc<Suite> {
        let layers = earlier.iter().copied().chain(std::iter::once(self));
        let mut seen = std::collections::HashSet::new();
        let mut sources = Vec::new();
        for layer in layers.rev() {
            let origin = |brick: Option<&String>| Arc::new(Origin {
                suite_id: layer.id.clone(), brick_id: brick.cloned(),
                condition: brick.and_then(|id| fixed::BUILTINS.iter().find(|b| b.id == id).and_then(|b| b.condition)),
            });
            sources.push(Resources {
                origin: origin(None), skills: layer.skills(), extensions: layer.extensions(),
                prompts: match &layer.definition { Definition::Pi { prompts, .. } => prompts, _ => &[] },
                mcp: layer.native.mcp.as_ref().and_then(Value::as_object),
                lsp: layer.native.lsp.as_ref().and_then(Value::as_object),
                dap: layer.native.dap.as_ref().and_then(Value::as_object),
            });
            for id in layer.definition.bricks().iter().rev() {
                if !seen.insert(id) { continue; }
                let brick = bricks[id].as_ref().expect("validated Brick reference");
                sources.push(Resources {
                    origin: origin(Some(id)), skills: &brick.skills, extensions: &brick.extensions,
                    prompts: brick.prompts.as_deref().unwrap_or_default(),
                    mcp: Some(&brick.mcp_servers), lsp: Some(&brick.lsp_servers), dap: Some(&brick.dap_adapters),
                });
            }
        }
        sources.reverse();
        let mut origins = Origins::default();
        let mut definition = self.definition.clone();
        let (Definition::Pi { skills, extensions, .. } | Definition::Omp { skills, extensions, .. }) = &mut definition;
        *skills = paths(&sources, |r| r.skills, &mut origins.skills);
        *extensions = paths(&sources, |r| r.extensions, &mut origins.extensions);
        if let Definition::Pi { prompts, .. } = &mut definition {
            *prompts = paths(&sources, |r| r.prompts, &mut origins.prompts);
        }
        let native = Native {
            mcp: merge(&sources, Native::MCP_GROUP, |r| r.mcp, &mut origins.mcp),
            lsp: merge(&sources, Native::LSP_GROUP, |r| r.lsp, &mut origins.lsp),
            dap: merge(&sources, Native::DAP_GROUP, |r| r.dap, &mut origins.dap),
        };
        Arc::new(Suite { id: self.id.clone(), suite_type: self.suite_type, definition, native, origins })
    }

    pub(super) fn composition(&self) -> Composition {
        let paths = |entries: &[String], origins: &[Arc<Origin>]| entries.iter().zip(origins)
            .map(|(path, origin)| PathEntry { path: path.clone(), origin: origin.clone() }).collect();
        let native = |doc: &Option<Value>, group: &str, origins: &BTreeMap<String, Arc<Origin>>| {
            origins.iter().map(|(id, origin)| (id.clone(), NativeEntry {
                config: doc.as_ref().unwrap()[group][id].clone(), origin: origin.clone(),
            })).collect()
        };
        Composition {
            skills: paths(self.skills(), &self.origins.skills),
            extensions: paths(self.extensions(), &self.origins.extensions),
            prompts: match &self.definition {
                Definition::Pi { prompts, .. } => paths(prompts, &self.origins.prompts),
                Definition::Omp { .. } => Vec::new(),
            },
            mcp_servers: native(&self.native.mcp, Native::MCP_GROUP, &self.origins.mcp),
            lsp_servers: native(&self.native.lsp, Native::LSP_GROUP, &self.origins.lsp),
            dap_adapters: native(&self.native.dap, Native::DAP_GROUP, &self.origins.dap),
        }
    }
}
