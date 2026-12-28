//! Brick declarations are read from disk, never from an expanded editor payload.
use std::{collections::BTreeMap, path::Path};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use super::{BrokenSuite, Suites, definition, Definition, FileAccess, Native, Part, Suite, SuiteError, native, read_text, valid_id};
use crate::tasks::Harness;

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Brick {
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<String>,
    harnesses: Vec<Harness>,
    #[serde(default)]
    skills: Vec<String>,
    #[serde(skip_deserializing, rename = "mcpServers")]
    servers: Map<String, Value>,
}

impl Brick {
    fn read(access: &FileAccess, directory: &Path, id: &str) -> Result<Self, SuiteError> {
        valid_id(id).map_err(|_| SuiteError::invalid("Brick ID 无效。"))?;
        let dir = directory.with_file_name("bricks").join(id);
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
        if brick.skills.iter().any(|entry| entry.trim().is_empty() || entry.contains("${environment.")) {
            return Err(SuiteError::invalid("brick.json 的 skills 不能包含空路径或环境依赖引用。"));
        }
        let text = read_text(access, &dir, Part::Mcp.name())?;
        if let Some(mut doc) = native(Part::Mcp, Native::MCP_GROUP, text.as_ref())? {
            let Value::Object(servers) = doc[Native::MCP_GROUP].take() else { unreachable!() };
            brick.servers = servers;
        }
        Ok(brick)
    }
}

#[derive(Serialize)]
pub(crate) struct BrickCatalog {
    bricks: Vec<Entry>,
    errors: Vec<BrokenSuite>,
}

#[derive(Serialize)]
struct Entry {
    id: String,
    #[serde(flatten)]
    definition: Brick,
    suites: Vec<String>,
}

impl Suites {
    pub(crate) fn brick_catalog(&self) -> Result<BrickCatalog, SuiteError> {
        let paths = self.resource_paths();
        self.files.with(&paths, |access| {
            let mut catalog = BrickCatalog { bricks: vec![], errors: vec![] };
            let directories = package_ids(access, &paths[1])?;
            if directories.is_empty() { return Ok(catalog); }
            // Read references, not surviving resources: a later override can hide an entire Brick.
            let mut users = BTreeMap::<String, Vec<String>>::new();
            for id in package_ids(access, &self.directory)? {
                let Ok(dir) = self.package_directory(access, &id) else { continue };
                let Ok(Some(raw)) = read_text(access, &dir, "suite.json") else { continue };
                let Ok(suite) = definition(&raw) else { continue };
                for key in suite.bricks() {
                    let list = users.entry(key.clone()).or_default();
                    if list.last() != Some(&id) { list.push(id.clone()); }
                }
            }
            for id in directories {
                match Brick::read(access, &self.directory, &id) {
                    Ok(definition) => catalog.bricks.push(Entry { suites: users.remove(&id).unwrap_or_default(), id, definition }),
                    Err(error) => catalog.errors.push(BrokenSuite { id, message: error.message }),
                }
            }
            Ok(catalog)
        }).map_err(SuiteError::storage)?
    }
}

fn package_ids(access: &FileAccess, root: &Path) -> Result<Vec<String>, SuiteError> {
    access.check_directory_path(root).map_err(SuiteError::storage)?;
    let mut ids: Vec<_> = match access.read_dir(root) {
        Ok(entries) => entries.into_iter().filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter_map(|entry| entry.file_name().into_string().ok()).collect(),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(e) => return Err(SuiteError::storage(e)),
    };
    ids.sort_unstable();
    Ok(ids)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Composition {
    skills: Vec<Skill>,
    mcp_servers: BTreeMap<String, Server>,
}

#[derive(Serialize)]
struct Skill {
    path: String,
    #[serde(rename = "brickId", skip_serializing_if = "Option::is_none")]
    brick_id: Option<String>,
}

#[derive(Serialize)]
struct Server {
    config: Value,
    #[serde(rename = "brickId", skip_serializing_if = "Option::is_none")]
    brick_id: Option<String>,
}

impl Suite {
    pub(super) fn compose(mut self, access: &FileAccess, directory: &Path) -> Result<Self, SuiteError> {
        if self.definition.bricks().is_empty() { return Ok(self); }
        let mut skills = Vec::new();
        let mut servers = Map::new();
        for (index, id) in self.definition.bricks().iter().enumerate() {
            let brick = Brick::read(access, directory, id).map_err(|e| SuiteError::invalid(format!("Suite「{}」引用的 Brick「{id}」：{}", self.id, e.message)))?;
            if !brick.harnesses.contains(&self.harness()) {
                return Err(SuiteError::invalid(format!("Suite「{}」引用的 Brick「{id}」不适用于 {}。", self.id, self.harness().label())));
            }
            self.origins.directories.push(directory.with_file_name("bricks").join(id));
            skills.extend(brick.skills);
            self.origins.skills.resize(skills.len(), index);
            for (name, config) in brick.servers {
                self.origins.mcp.insert(name.clone(), index);
                servers.insert(name, config);
            }
        }
        let (Definition::Pi { skills: own, .. } | Definition::Omp { skills: own, .. }) = &mut self.definition;
        if !skills.is_empty() {
            skills.append(own);
            *own = skills;
        }
        if !servers.is_empty() {
            let doc = self.native.mcp.get_or_insert_with(|| Value::Object(Map::new()));
            if let Value::Object(own) = doc[Native::MCP_GROUP].take() {
                for (name, config) in own {
                    self.origins.mcp.remove(&name);
                    servers.insert(name, config);
                }
            }
            doc[Native::MCP_GROUP] = Value::Object(servers);
        }
        Ok(self)
    }

    pub(super) fn composition(self) -> Composition {
        let (Definition::Pi { skills, bricks, .. } | Definition::Omp { skills, bricks, .. }) = self.definition;
        let skills = skills.into_iter().enumerate().map(|(index, path)| Skill {
            path, brick_id: self.origins.skills.get(index).map(|&i| bricks[i].clone()),
        }).collect();
        let mut mcp_servers = BTreeMap::new();
        if let Some(mut doc) = self.native.mcp && let Value::Object(servers) = doc[Native::MCP_GROUP].take() {
            for (name, config) in servers {
                let brick_id = self.origins.mcp.get(&name).map(|&i| bricks[i].clone());
                mcp_servers.insert(name, Server { config, brick_id });
            }
        }
        Composition { skills, mcp_servers }
    }
}
