use std::path::{Path, PathBuf};

use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;
use toml::{Table, Value};

use super::{Config, keys::{AUTH_FILE, AUTH_MODE, BORROWED_AUTH_FILE}, setup};
use crate::{docks::browse::is_link_like, files::{self, FileStore}};

pub(super) const PI_FILE: &str = "${core.agent.harnesses.pi}/auth.json";
const MANAGED_FILE: &str = "${core.roots.data}/pi-durable/auth.json";

#[derive(Clone, Copy, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthMode {
    Managed,
    // A file without an explicit grant of management rights is always borrowed.
    #[default]
    Borrowed,
}

pub(super) fn field<'a>(table: &'a Table, key: &str) -> Option<&'a Value> {
    let mut parts = key.split('.');
    let first = table.get(parts.next()?)?;
    parts.try_fold(first, |value, name| value.get(name))
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Settings {
    mode: Option<Value>,
    file: Option<Value>,
    remembered: Option<Value>,
}

impl Settings {
    pub(super) fn read(table: &Table) -> Self {
        Self {
            mode: field(table, AUTH_MODE).cloned(),
            file: field(table, AUTH_FILE).cloned(),
            remembered: field(table, BORROWED_AUTH_FILE).cloned(),
        }
    }

    pub(super) fn fields(&self) -> [(&'static str, Option<&Value>); 3] {
        [(AUTH_MODE, self.mode.as_ref()), (AUTH_FILE, self.file.as_ref()), (BORROWED_AUTH_FILE, self.remembered.as_ref())]
    }
}

#[derive(Clone, Debug, Default)]
pub(super) struct Source {
    pub main: Settings,
    pub local: Settings,
}

pub(crate) struct ModelLoginConfig {
    pub(crate) mode: AuthMode,
    active: Option<PathBuf>,
    sensitive: bool,
    managed: PathBuf,
    pi: Option<PathBuf>,
    borrowed: Option<PathBuf>,
    expression: String,
    local: Option<PathBuf>,
    saved: Mutex<Settings>,
}

impl ModelLoginConfig {
    pub(crate) fn new(config: &Config) -> Self {
        let durable = config.pi_durable.as_ref();
        let mode = durable.map_or_else(|| {
            match config.roots.0.get(AUTH_MODE).and_then(|s| s.value.as_ref().ok()).and_then(Value::as_str) {
                Some("managed") => AuthMode::Managed,
                _ => AuthMode::Borrowed,
            }
        }, |d| d.auth_mode);
        let source = &config.source.login;
        let (local, main) = match mode {
            AuthMode::Borrowed => (&source.local.file, &source.main.file),
            AuthMode::Managed => (&source.local.remembered, &source.main.remembered),
        };
        let base = &config.base_directory;
        // A private path can be used by the runtime without publishing its resolved value.
        let private_path = |key: &str| {
            let setting = config.roots.0.get(key)?;
            crate::paths::path_value(setting.value.as_ref().ok()?.as_str()?, &setting.base, false).ok()
        };
        let pi = private_path("core.agent.harnesses.pi").map(|dir| dir.join("auth.json"));
        let active = durable.map(|d| d.auth_file.clone());
        let raw = local.as_ref().or(main.as_ref()).and_then(Value::as_str);
        let borrowed = match mode {
            AuthMode::Borrowed => active.clone(),
            AuthMode::Managed if raw.is_some() => private_path(BORROWED_AUTH_FILE),
            AuthMode::Managed => pi.clone(),
        };
        // A literal from a different directory would change meaning in local_file.
        // References keep their own source bases and can be restored verbatim.
        let mut expression = raw.unwrap_or(PI_FILE);
        if local.is_none() && !expression.starts_with("${") && Path::new(expression).is_relative()
            && config.local_file.as_deref().and_then(Path::parent) != Some(base)
            && let Some(absolute) = borrowed.as_deref().and_then(Path::to_str)
        {
            expression = absolute;
        }
        Self {
            mode, active, sensitive: config.roots.sensitive(AUTH_FILE),
            managed: config.data_directory.join("pi-durable/auth.json"), pi,
            expression: expression.to_owned(), borrowed, local: config.local_file.clone(),
            saved: Mutex::new(source.local.clone()),
        }
    }

    pub(crate) fn display_file(&self) -> Option<&Path> {
        self.active.as_deref().filter(|_| !self.sensitive)
    }

    pub(crate) fn can_switch(&self) -> bool {
        self.local.is_some() && (self.mode == AuthMode::Borrowed || self.borrowed.is_some())
    }

    pub(crate) fn check_path(&self) -> Result<()> {
        let active = self.active.as_deref().context("模型凭据文件路径未配置。")?;
        if self.mode == AuthMode::Managed {
            ensure!(active == self.managed, "自管模式必须使用运行数据目录下的 pi-durable/auth.json。");
            self.check_managed()?;
        }
        Ok(())
    }

    fn check_managed(&self) -> Result<()> {
        let path = &self.managed;
        let mut paths = vec![path.clone()];
        if let Some(pi) = &self.pi { paths.push(pi.clone()); }
        if let Some(borrowed) = &self.borrowed && self.borrowed != self.pi { paths.push(borrowed.clone()); }
        FileStore.with(&paths, |access| -> Result<()> {
            access.check_directory_path(path.parent().unwrap())?;
            let exists = access.try_exists(path)?;
            if exists {
                let meta = access.symlink_metadata(path)?;
                ensure!(meta.is_file() && !is_link_like(&meta), "自管凭据文件不能是链接或目录。");
            }
            let identity = files::resolved(path)?;
            for other in &paths[1..] {
                ensure!(identity != files::resolved(other)?
                    && !(exists && access.try_exists(other)? && same_file::is_same_file(path, other)?),
                    "自管凭据文件不能与 Pi 或借用的凭据文件相同。");
            }
            Ok(())
        })?
    }

    pub(crate) async fn save_mode(&self, mode: AuthMode) -> Result<()> {
        let local = self.local.as_deref().context("未指定本机配置文件。")?;
        if mode != self.mode {
            ensure!(self.can_switch(), "未配置可借用的凭据文件。");
            if mode == AuthMode::Managed { self.check_managed()?; }
        }
        let mut saved = self.saved.lock().await;
        let file = match mode {
            AuthMode::Managed => MANAGED_FILE,
            AuthMode::Borrowed => &self.expression,
        };
        let desired = Settings {
            mode: Some(Value::try_from(mode)?),
            file: Some(Value::String(file.into())),
            remembered: (self.expression != PI_FILE || saved.remembered.is_some())
                .then(|| Value::String(self.expression.clone())),
        };
        setup::save_login(local, &saved, &desired)?;
        *saved = desired;
        Ok(())
    }
}
