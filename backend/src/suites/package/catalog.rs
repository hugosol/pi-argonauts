use std::{collections::BTreeMap, io, path::Path, sync::Arc};

use serde::Serialize;

use super::{brick::{self, Brick, Bricks}, definition, is_link_like, valid_id, FileAccess, Package, Part, Suite, SuiteError, SuiteErrorKind, Suites};
use crate::suites::BrokenSuite;

// Retain the editable source separately: composing must never flatten Brick entries into a save.
pub(super) struct Loaded {
    pub source: Package,
    references: Vec<String>,
    pub suite: Result<Arc<Suite>, SuiteError>,
    pub reference_error: bool,
}

impl Loaded {
    pub(super) fn load(id: &str, source: Package, bricks: &Bricks) -> Self {
        let mut references = Vec::new();
        let mut reference_error = false;
        let suite = (|| {
            let raw = source.0.get(&Part::Suite).ok_or_else(|| SuiteError::invalid("缺少 suite.json。"))?;
            let declared = definition(raw)?;
            references.extend_from_slice(declared.bricks());
            let suite = source.parse(id, declared)?;
            let composed = suite.compose(bricks);
            reference_error = composed.is_err();
            composed.map(Arc::new)
        })();
        Self { source, references, suite, reference_error }
    }
}

pub(in crate::suites) struct Catalog {
    pub(super) bricks: Bricks,
    pub(super) suites: BTreeMap<String, Result<Loaded, SuiteError>>,
}

impl Catalog {
    pub(in crate::suites) fn read(access: &FileAccess, directory: &Path) -> Result<Self, SuiteError> {
        let bricks = brick::read_bricks(access, directory)?;
        let mut catalog = Self { bricks, suites: BTreeMap::new() };
        access.check_directory_path(directory).map_err(SuiteError::storage)?;
        let entries = match access.read_dir(directory) {
            Ok(entries) => entries,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(catalog),
            Err(e) => return Err(SuiteError::storage(e)),
        };
        for entry in entries {
            let Ok(id) = entry.file_name().into_string() else { continue };
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) { continue; }
            let dir = entry.path();
            let loaded = (|| {
                if is_link_like(&access.symlink_metadata(&dir).map_err(SuiteError::storage)?) {
                    return Err(SuiteError::invalid("Suite 目录不能是链接。"));
                }
                let package = Package::read(access, &dir)?;
                valid_id(&id)?;
                Ok(Loaded::load(&id, package, &catalog.bricks))
            })();
            if !matches!(&loaded, Err(error) if matches!(error.kind, SuiteErrorKind::NotFound)) {
                catalog.suites.insert(id, loaded);
            }
        }
        Ok(catalog)
    }

    pub(super) fn entry(&self, id: &str) -> Result<&Loaded, SuiteError> {
        valid_id(id)?;
        self.suites.get(id).ok_or_else(SuiteError::not_found)?.as_ref().map_err(Clone::clone)
    }

    fn entries(&self) -> impl Iterator<Item = (&str, Result<&Arc<Suite>, &SuiteError>)> {
        self.suites.iter().map(|(id, entry)| (id.as_str(), entry.as_ref().and_then(|entry| entry.suite.as_ref())))
    }

    fn errors(&self) -> Vec<BrokenSuite> {
        self.entries().filter_map(|(id, result)| result.err().map(|error| BrokenSuite {
            id: id.to_owned(), message: error.message.clone(),
        })).collect()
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
}

#[derive(Serialize)]
struct BrickEntry {
    id: String,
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
    // All catalog writers first coordinate the Suite directory through FileStore.
    pub(crate) fn reload(&self) -> Result<(), SuiteError> {
        self.files.with(&[self.directory.clone(), self.directory.with_file_name("bricks")], |access| {
            let next = Catalog::read(access, &self.directory);
            let status = next.as_ref().map(|_| ()).map_err(Clone::clone);
            *self.catalog.write().unwrap() = next;
            status
        }).map_err(SuiteError::storage)?
    }

    pub(super) fn with_catalog<T>(&self, read: impl FnOnce(&Catalog) -> Result<T, SuiteError>) -> Result<T, SuiteError> {
        let catalog = self.catalog.read().unwrap();
        read(catalog.as_ref().map_err(Clone::clone)?)
    }

    pub(in crate::suites) fn load(&self, id: &str) -> Result<Arc<Suite>, SuiteError> {
        self.with_catalog(|catalog| catalog.entry(id)?.suite.clone())
    }

    pub fn list(&self) -> Result<Vec<Arc<Suite>>, SuiteError> {
        self.with_catalog(|catalog| Ok(catalog.entries().filter_map(|(_, value)| value.ok().cloned()).collect()))
    }

    pub(in crate::suites) fn listing(&self) -> Result<(Vec<Arc<Suite>>, Vec<BrokenSuite>), SuiteError> {
        self.with_catalog(|catalog| Ok((catalog.entries().filter_map(|(_, value)| value.ok().cloned()).collect(), catalog.errors())))
    }

    pub(crate) fn brick_catalog(&self) -> Result<BrickCatalog, SuiteError> {
        self.with_catalog(|catalog| {
            let mut users = catalog.users();
            let mut bricks = Vec::new();
            let mut errors = Vec::new();
            for (id, brick) in &catalog.bricks {
                let suites = users.remove(id.as_str()).unwrap_or_default();
                match brick {
                    Ok(definition) => bricks.push(BrickEntry { id: id.clone(), definition: definition.clone(), suites }),
                    Err(message) => errors.push(BrickIssue { id: id.clone(), message: message.clone(), suites }),
                }
            }
            Ok(BrickCatalog { bricks, errors })
        })
    }

    pub(crate) fn issues(&self) -> Result<Issues, SuiteError> {
        self.with_catalog(|catalog| {
            let mut users = None;
            let bricks = catalog.bricks.iter().filter_map(|(id, item)| item.as_ref().err().map(|message| BrickIssue {
                id: id.clone(), message: message.clone(),
                suites: users.get_or_insert_with(|| catalog.users()).remove(id.as_str()).unwrap_or_default(),
            })).collect();
            Ok(Issues { suites: catalog.errors(), bricks })
        })
    }
}
