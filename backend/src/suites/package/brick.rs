//! Only the definition loader reads Brick files. Composition uses the loaded directory.
use std::{collections::BTreeMap, path::Path, sync::Arc};

use axum::http::Uri;
use serde::{Deserialize, Serialize, de::IntoDeserializer};
use serde_json::{Map, Value, json};

use super::{Definition, FileAccess, Native, Part, Suite, SuiteError, native, read_text, valid_id};
use crate::{suites::validate_entries, tasks::Harness};

pub(super) type Bricks = BTreeMap<String, Result<Arc<Brick>, String>>;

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
pub(super) struct Brick {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, deserialize_with = "crate::scheduler::object_array")]
    sources: Vec<BrickSource>,
    harnesses: Vec<Harness>,
    #[serde(default)]
    skills: Vec<String>,
    #[serde(default)]
    extensions: Vec<String>,
    #[serde(default, deserialize_with = "declared_prompts")]
    prompts: Option<Vec<String>>,
    #[serde(skip_deserializing)]
    mcp_servers: Map<String, Value>,
    #[serde(skip_deserializing)]
    lsp_servers: Map<String, Value>,
    #[serde(skip_deserializing)]
    dap_adapters: Map<String, Value>,
}

// A present field must be an array, even when empty. Only omission is host-neutral.
fn declared_prompts<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Vec<String>>, D::Error> {
    Vec::deserialize(d).map(Some)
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

// Indices refer to suite.json's bricks array. Suite-owned entries have no index.
#[derive(Debug, Default, Clone)]
pub(in crate::suites) struct Origins {
    skills: Vec<usize>,
    extensions: Vec<usize>,
    prompts: Vec<usize>,
    mcp: BTreeMap<String, usize>,
    lsp: BTreeMap<String, usize>,
    dap: BTreeMap<String, usize>,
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
    #[serde(rename = "brickId", skip_serializing_if = "Option::is_none")]
    brick_id: Option<String>,
}

#[derive(Serialize)]
struct NativeEntry {
    config: Value,
    #[serde(rename = "brickId", skip_serializing_if = "Option::is_none")]
    brick_id: Option<String>,
}

fn prepend(own: &mut Vec<String>, bricks: &[&Brick], paths: fn(&Brick) -> &[String]) -> Vec<usize> {
    let count: usize = bricks.iter().map(|brick| paths(brick).len()).sum();
    if count == 0 { return Vec::new(); }
    let mut origins = Vec::with_capacity(count);
    let mut combined = Vec::with_capacity(count + own.len());
    for (index, brick) in bricks.iter().enumerate() {
        combined.extend_from_slice(paths(brick));
        origins.resize(combined.len(), index);
    }
    combined.append(own);
    *own = combined;
    origins
}

fn merge_native(doc: &mut Option<Value>, group: &str, bricks: &[&Brick], entries: fn(&Brick) -> &Map<String, Value>) -> BTreeMap<String, usize> {
    let mut origins = BTreeMap::new();
    // The Suite wins, then the last Brick. Copy only the winning configuration.
    for (index, brick) in bricks.iter().enumerate().rev() {
        let additions = entries(brick);
        if additions.is_empty() { continue; }
        let doc = doc.get_or_insert_with(|| json!({(group): {}}));
        let target = doc[group].as_object_mut().unwrap();
        for (name, config) in additions {
            if target.contains_key(name) { continue; }
            target.insert(name.clone(), config.clone());
            origins.insert(name.clone(), index);
        }
    }
    origins
}

impl Suite {
    pub(super) fn compose(mut self, bricks: &Bricks) -> Result<Self, SuiteError> {
        let ids = self.definition.bricks();
        if ids.is_empty() { return Ok(self); }
        let mut selected = Vec::with_capacity(ids.len());
        for id in ids {
            let invalid = |message: &str| SuiteError::invalid(format!("Suite「{}」引用的 Brick「{id}」：{message}", self.id));
            let brick = bricks.get(id).ok_or_else(|| invalid("缺少 brick.json。"))?.as_deref().map_err(|e| invalid(e))?;
            if !brick.harnesses.contains(&self.harness()) {
                return Err(SuiteError::invalid(format!("Suite「{}」引用的 Brick「{id}」不适用于 {}。", self.id, self.harness().label())));
            }
            selected.push(brick);
        }
        let (Definition::Pi { skills, extensions, .. } | Definition::Omp { skills, extensions, .. }) = &mut self.definition;
        self.origins.skills = prepend(skills, &selected, |b| &b.skills);
        self.origins.extensions = prepend(extensions, &selected, |b| &b.extensions);
        if let Definition::Pi { prompts, .. } = &mut self.definition {
            self.origins.prompts = prepend(prompts, &selected, |b| b.prompts.as_deref().unwrap_or_default());
        }
        self.origins.mcp = merge_native(&mut self.native.mcp, Native::MCP_GROUP, &selected, |b| &b.mcp_servers);
        self.origins.lsp = merge_native(&mut self.native.lsp, Native::LSP_GROUP, &selected, |b| &b.lsp_servers);
        self.origins.dap = merge_native(&mut self.native.dap, Native::DAP_GROUP, &selected, |b| &b.dap_adapters);
        Ok(self)
    }

    pub(super) fn composition(&self) -> Composition {
        let ids = self.definition.bricks();
        let paths = |entries: &[String], origins: &[usize]| {
            entries.iter().enumerate().map(|(index, path)| PathEntry {
                path: path.clone(), brick_id: origins.get(index).map(|&i| ids[i].clone()),
            }).collect()
        };
        let native = |doc: &Option<Value>, group: &str, origins: &BTreeMap<String, usize>| {
            let Some(doc) = doc else { return BTreeMap::new() };
            doc[group].as_object().unwrap().iter().map(|(name, config)| {
                let brick_id = origins.get(name).map(|&i| ids[i].clone());
                (name.clone(), NativeEntry { config: config.clone(), brick_id })
            }).collect()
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
