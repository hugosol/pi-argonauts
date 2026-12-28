use std::{collections::BTreeMap, io, path::Path, sync::Arc};
use serde::Serialize;
use super::{brick::{self, Brick, Bricks}, definition, fixed, is_link_like, valid_id, FileAccess, Package, Part, Suite, SuiteError, SuiteErrorKind, SuiteType, Suites};
use crate::suites::BrokenSuite;

// A saved package is never reconstructed from its expanded resources.
pub(super) struct Loaded {
    pub source: Package,
    references: Vec<String>,
    layer: Option<Suite>,
    pub suite: Result<Arc<Suite>, SuiteError>,
    pub effective: Option<Arc<Suite>>,
    pub warning: Option<String>,
}

impl Loaded {
    fn load(id: &str, source: Package, bricks: &Bricks) -> Self {
        let mut references = Vec::new();
        let mut warning = None;
        let mut layer = None;
        let suite = (|| {
            let raw = source.0.get(&Part::Suite).ok_or_else(|| SuiteError::invalid("缺少 suite.json。"))?;
            let declared = definition(raw)?;
            references.extend_from_slice(declared.bricks());
            let mut suite = source.parse(id, declared)?;
            match suite.validate_references(bricks) {
                Ok(errors) if !errors.is_empty() => warning = Some(errors.join("\n")),
                Err(error) => {
                    warning = Some(error.message.clone());
                    return Err(error);
                }
                _ => {}
            }
            let own = suite.compose(&[], bricks);
            layer = Some(suite);
            Ok(own)
        })();
        Self { source, references, layer, suite, effective: None, warning }
    }

    fn fixed(fixed: &fixed::Fixed, system: bool, bricks: &Bricks) -> Self {
        let (id, name) = if system { (fixed.system, fixed.system_name) } else { (fixed.common, fixed.common_name) };
        let ids: Vec<_> = fixed::BUILTINS.iter().filter(|b| system && b.harness == fixed.harness && b.condition.is_some()).map(|b| b.id).collect();
        let mut value = serde_json::json!({"name":name, "harness":fixed.harness, "bricks":ids, "skills":[], "extensions":[]});
        if fixed.harness == crate::tasks::Harness::Pi { value["prompts"] = serde_json::json!([]); }
        let text = value.to_string();
        Self::load(id, Package(BTreeMap::from([(Part::Suite, text)])), bricks)
    }
}

pub(in crate::suites) struct Catalog {
    pub(in crate::suites) bricks: Arc<Bricks>,
    pub(super) suites: BTreeMap<String, Result<Loaded, SuiteError>>,
    collisions: Vec<BrokenSuite>,
    brick_conflicts: Vec<String>,
}

impl Catalog {
    pub(in crate::suites) fn read(access: &FileAccess, directory: &Path, db: Option<&rusqlite::Connection>) -> Result<Self, SuiteError> {
        let mut bricks = brick::read_bricks(access, directory)?;
        let mut brick_conflicts = Vec::new();
        for entry in fixed::BUILTINS {
            if bricks.insert(entry.id.to_owned(), Ok(Arc::new(Brick::builtin(entry)))).is_some() {
                brick_conflicts.push(entry.id.to_owned());
            }
        }
        let mut catalog = Self { bricks: Arc::new(bricks), suites: BTreeMap::new(), collisions: Vec::new(), brick_conflicts };
        for host in &fixed::HOSTS {
            let system = Loaded::fixed(host, true, &catalog.bricks);
            catalog.suites.insert(host.system.to_owned(), Ok(system));
            let common = catalog.read_common(host, db)?;
            catalog.install_common(host, common);
        }
        access.check_directory_path(directory).map_err(SuiteError::storage)?;
        let entries = match access.read_dir(directory) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(catalog),
            Err(e) => return Err(SuiteError::storage(e)),
        };
        for entry in entries {
            let Ok(id) = entry.file_name().into_string() else { continue };
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) { continue; }
            if SuiteType::of(&id) != SuiteType::Feature {
                catalog.collisions.push(BrokenSuite { id, message: "外部目录不能覆盖固定 Suite。".into() });
                continue;
            }
            let dir = entry.path();
            let loaded = (|| {
                if is_link_like(&access.symlink_metadata(&dir).map_err(SuiteError::storage)?) {
                    return Err(SuiteError::invalid("Suite 目录不能是链接。"));
                }
                let package = Package::read(access, &dir)?;
                valid_id(&id)?;
                Ok(catalog.feature(&id, package))
            })();
            if !matches!(&loaded, Err(error) if matches!(error.kind, SuiteErrorKind::NotFound)) {
                catalog.suites.insert(id, loaded);
            }
        }
        Ok(catalog)
    }

    fn read_common(&self, host: &fixed::Fixed, db: Option<&rusqlite::Connection>) -> Result<Loaded, SuiteError> {
        let empty = || Loaded::fixed(host, false, &self.bricks);
        let Some(db) = db else { return Ok(empty()); };
        use rusqlite::OptionalExtension;
        let text: Option<String> = db.query_row("SELECT files FROM common_suites WHERE harness = ?1", [host.harness.label()], |row| row.get(0))
            .optional().map_err(SuiteError::storage)?;
        let package = text.as_deref().ok_or_else(|| "缺少 Common 记录。".to_owned())
            .and_then(|text| serde_json::from_str(text).map_err(|e| e.to_string()));
        let mut loaded = match package {
            Ok(source) => Loaded::load(host.common, source, &self.bricks),
            Err(message) => {
                let mut fallback = empty();
                fallback.warning = Some(message);
                return Ok(fallback);
            }
        };
        if let Err(error) = &loaded.suite {
            let mut fallback = empty();
            fallback.warning = Some(error.message.clone());
            fallback.references = loaded.references;
            if loaded.source.0.contains_key(&Part::Suite) { fallback.source = loaded.source; }
            loaded = fallback;
        }
        Ok(loaded)
    }

    fn fixed_layer(&self, id: &str) -> &Suite {
        self.suites[id].as_ref().unwrap().layer.as_ref().unwrap()
    }

    pub(super) fn feature(&self, id: &str, source: Package) -> Loaded {
        let mut loaded = Loaded::load(id, source, &self.bricks);
        if let Some(layer) = &loaded.layer {
            let host = fixed::host(layer.harness());
            loaded.effective = Some(layer.compose(&[self.fixed_layer(host.system), self.fixed_layer(host.common)], &self.bricks));
        }
        loaded
    }

    fn install_common(&mut self, host: &fixed::Fixed, mut common: Loaded) {
        let system = self.fixed_layer(host.system).clone();
        let layer = common.layer.as_ref().unwrap();
        common.effective = Some(layer.compose(&[&system], &self.bricks));
        for entry in self.suites.values_mut().filter_map(|entry| entry.as_mut().ok()) {
            if let Some(feature) = &entry.layer && feature.suite_type == SuiteType::Feature && feature.harness() == host.harness {
                entry.effective = Some(feature.compose(&[&system, layer], &self.bricks));
            }
        }
        self.suites.insert(host.common.to_owned(), Ok(common));
    }

    pub(super) fn entry(&self, id: &str) -> Result<&Loaded, SuiteError> {
        valid_id(id)?;
        self.suites.get(id).ok_or_else(SuiteError::not_found)?.as_ref().map_err(Clone::clone)
    }

    fn entries(&self) -> impl Iterator<Item = (&str, Result<&Arc<Suite>, &SuiteError>)> {
        self.suites.iter().map(|(id, entry)| (id.as_str(), entry.as_ref().and_then(|entry| entry.suite.as_ref())))
    }

    fn errors(&self) -> Vec<BrokenSuite> {
        let mut errors = self.collisions.clone();
        for (id, entry) in &self.suites {
            let message = match entry {
                Err(error) => Some(&error.message),
                Ok(loaded) => loaded.suite.as_ref().err().map(|e| &e.message).or(loaded.warning.as_ref()),
            };
            if let Some(message) = message { errors.push(BrokenSuite { id: id.clone(), message: message.clone() }); }
        }
        errors
    }

    fn users(&self) -> BTreeMap<&str, Vec<String>> {
        let mut users = BTreeMap::<&str, Vec<String>>::new();
        for (id, loaded) in &self.suites {
            let Ok(loaded) = loaded else { continue };
            for brick in &loaded.references {
                let list = users.entry(brick).or_default();
                if list.last() != Some(id) { list.push(id.clone()); }
            }
        }
        users
    }

    fn brick_errors(&self, users: &BTreeMap<&str, Vec<String>>) -> Vec<BrickIssue> {
        let mut errors: Vec<_> = self.bricks.iter().filter_map(|(id, item)| item.as_ref().err().map(|message| BrickIssue {
            id: id.clone(), message: message.clone(), suites: users.get(id.as_str()).cloned().unwrap_or_default(),
        })).collect();
        errors.extend(self.brick_conflicts.iter().map(|id| BrickIssue {
            id: id.clone(), message: "外部 Brick 与 Builtin Brick 重号，引用仍使用内置定义。".into(), suites: Vec::new(),
        }));
        errors
    }
}

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum BrickType { Builtin, Feature }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct BrickEntry {
    id: String,
    brick_type: BrickType,
    #[serde(skip_serializing_if = "Option::is_none")]
    condition: Option<&'static str>,
    #[serde(flatten)]
    definition: Arc<Brick>,
    suites: Vec<String>,
}

#[derive(Serialize)]
struct BrickIssue {
    id: String,
    message: String,
    suites: Vec<String>,
}

#[derive(Serialize)]
pub(crate) struct BrickCatalog {
    bricks: Vec<BrickEntry>,
    errors: Vec<BrickIssue>,
}

#[derive(Serialize)]
pub(crate) struct Issues {
    suites: Vec<BrokenSuite>,
    bricks: Vec<BrickIssue>,
}

impl Suites {
    pub(crate) fn reload(&self, db: Option<&rusqlite::Connection>) -> Result<(), SuiteError> {
        self.files.with(&[self.directory.clone(), self.directory.with_file_name("bricks")], |access| {
            let next = Catalog::read(access, &self.directory, db);
            let status = next.as_ref().map(|_| ()).map_err(Clone::clone);
            *self.catalog.write().unwrap() = next;
            status
        }).map_err(SuiteError::storage)?
    }

    pub(crate) fn save_common(&self, db: &rusqlite::Connection, target: &str, edit: super::Edit) -> Result<(), SuiteError> {
        if edit.id != target { return Err(SuiteError::invalid("编辑不能更改 Suite ID。")); }
        let host = fixed::HOSTS.iter().find(|host| host.common == target).ok_or_else(SuiteError::not_found)?;
        let package = Package(edit.files.into_iter().filter_map(|(part, change)| {
            (part == Part::Suite || !change.text.trim().is_empty()).then_some((part, change.text))
        }).collect());
        self.files.with(std::slice::from_ref(&self.directory), |_| {
            let loaded = self.with_catalog(|catalog| Ok(Loaded::load(target, package, &catalog.bricks)))?;
            loaded.suite.as_ref().map_err(Clone::clone)?;
            let text = serde_json::to_string(&loaded.source).map_err(SuiteError::storage)?;
            db.execute("INSERT INTO common_suites (harness, files) VALUES (?1, ?2) ON CONFLICT(harness) DO UPDATE SET files = excluded.files",
                [host.harness.label(), &text]).map_err(SuiteError::storage)?;
            self.catalog.write().unwrap().as_mut().map_err(|e| e.clone())?.install_common(host, loaded);
            Ok(())
        }).map_err(SuiteError::storage)?
    }

    pub(in crate::suites) fn with_catalog<T>(&self, read: impl FnOnce(&Catalog) -> Result<T, SuiteError>) -> Result<T, SuiteError> {
        let catalog = self.catalog.read().unwrap();
        read(catalog.as_ref().map_err(Clone::clone)?)
    }

    pub(in crate::suites) fn load(&self, id: &str) -> Result<Arc<Suite>, SuiteError> {
        self.with_catalog(|catalog| {
            let entry = catalog.entry(id)?;
            entry.effective.as_ref().map_or_else(|| entry.suite.clone(), |suite| Ok(suite.clone()))
        })
    }

    pub fn list(&self) -> Result<Vec<Arc<Suite>>, SuiteError> {
        self.with_catalog(|catalog| Ok(catalog.entries().filter_map(|(_, value)| value.ok())
            .filter(|suite| suite.suite_type == SuiteType::Feature).cloned().collect()))
    }

    pub(in crate::suites) fn listing(&self) -> Result<(Vec<Arc<Suite>>, Vec<BrokenSuite>), SuiteError> {
        self.with_catalog(|catalog| {
            let mut suites: Vec<_> = catalog.entries().filter_map(|(_, value)| value.ok().cloned()).collect();
            suites.sort_by_key(|suite| suite.suite_type != SuiteType::Feature);
            Ok((suites, catalog.errors()))
        })
    }

    pub(crate) fn brick_catalog(&self) -> Result<BrickCatalog, SuiteError> {
        self.with_catalog(|catalog| {
            let mut users = catalog.users();
            let errors = catalog.brick_errors(&users);
            let mut bricks = Vec::new();
            for (id, item) in catalog.bricks.iter() {
                let Ok(definition) = item else { continue };
                let suites = users.remove(id.as_str()).unwrap_or_default();
                let builtin = fixed::BUILTINS.iter().find(|b| b.id == id);
                let brick_type = if builtin.is_some() { BrickType::Builtin } else { BrickType::Feature };
                bricks.push(BrickEntry { id: id.clone(), definition: definition.clone(), suites, brick_type, condition: builtin.and_then(|b| b.condition) });
            }
            Ok(BrickCatalog { bricks, errors })
        })
    }

    pub(crate) fn issues(&self) -> Result<Issues, SuiteError> {
        self.with_catalog(|catalog| Ok(Issues { suites: catalog.errors(), bricks: catalog.brick_errors(&catalog.users()) }))
    }
}
