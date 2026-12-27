use std::{
    collections::HashMap,
    ffi::OsStr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};

use tokio::sync::watch;

use super::{
    Error, Result,
    job::Job,
    links::{self, Links},
    store::{Config, Mode},
};

use crate::windows_owned_runtime::ChildEnvironment;

const EXIT_WAIT: Duration = Duration::from_secs(5);

fn proxy_environment(proxy: &str) -> ChildEnvironment {
    let mut bypass = std::env::var_os("NO_PROXY").unwrap_or_default();
    for host in ["localhost", "127.0.0.1", "::1", "[::1]"] {
        if bypass.to_str().is_some_and(|s| s.split(',').any(|entry| entry.trim().eq_ignore_ascii_case(host))) {
            continue;
        }
        if !bypass.is_empty() {
            bypass.push(",");
        }
        bypass.push(host);
    }
    ChildEnvironment::with_overrides(&[
        ("HTTP_PROXY", OsStr::new(proxy)),
        ("HTTPS_PROXY", OsStr::new(proxy)),
        ("NODE_USE_ENV_PROXY", OsStr::new("1")),
        ("NO_PROXY", &bypass),
    ])
}

#[derive(Default)]
struct Runtime {
    busy: bool,
    jobs: Vec<Arc<Job>>,
    output: Option<Arc<Links>>,
}

impl Runtime {
    fn managed(&self) -> bool {
        !self.jobs.is_empty()
    }
    fn idle(&self) -> bool {
        !self.busy && !self.managed() && self.output.is_none()
    }
}

pub(crate) struct Services {
    pub db: tokio_rusqlite::Connection,
    pub changed: watch::Sender<()>,
    base: PathBuf,
    proxy: Result<String, &'static str>,
    states: Mutex<HashMap<String, Runtime>>,
}

impl Services {
    pub fn new(db: tokio_rusqlite::Connection, config: &crate::Config) -> Self {
        let proxy = match config.proxy.as_deref() {
            _ if config.feature_error("core.server.proxy").is_some() => Err("core.server.proxy 配置无效，请检查代理地址。"),
            None => Err("请先配置 core.server.proxy 或取消勾选「使用代理」。"),
            Some(url) if url.split_once("://").is_some_and(|(scheme, _)| scheme.eq_ignore_ascii_case("http")) => {
                Ok(url.to_owned())
            }
            Some(_) => Err("Service 仅支持 HTTP 代理，请检查 core.server.proxy。"),
        };
        Self {
            db,
            base: config.base_directory.clone(),
            proxy,
            states: Mutex::default(),
            changed: watch::Sender::new(()),
        }
    }

    pub(super) fn view(&self, id: String, config: Config) -> super::View {
        let states = self.states.lock().unwrap();
        let state = states.get(&id);
        let can_open = match config.url_mode {
            Mode::None => false,
            Mode::Fixed | Mode::Command => true,
            Mode::Output => state
                .and_then(|s| s.output.as_ref())
                .is_some_and(|links| links.available()),
        };
        super::View {
            id,
            config,
            managed: state.is_some_and(Runtime::managed),
            busy: state.is_some_and(|s| s.busy),
            can_open,
        }
    }

    pub(super) fn claim(self: &Arc<Self>, id: String) -> Result<Operation> {
        let mut states = self.states.lock().unwrap();
        let state = states.entry(id.clone()).or_default();
        if state.busy {
            return Err(Error::Conflict("该服务正在执行操作，请稍后再试。"));
        }
        state.busy = true;
        Ok(Operation {
            services: self.clone(),
            id,
        })
    }
}

impl Drop for Services {
    fn drop(&mut self) {
        // A job waiter also has a handle. Release owned trees on app teardown,
        // not just when Windows closes every handle at process exit.
        for state in self.states.get_mut().unwrap().values() {
            for job in &state.jobs {
                let _ = job.terminate(EXIT_WAIT);
            }
        }
    }
}

pub(super) struct Operation {
    services: Arc<Services>,
    id: String,
}

impl Drop for Operation {
    fn drop(&mut self) {
        let mut states = self.services.states.lock().unwrap();
        let state = states.get_mut(&self.id).unwrap();
        state.busy = false;
        if state.idle() {
            states.remove(&self.id);
        }
        self.services.changed.send_replace(());
    }
}

impl Operation {
    fn with<T>(&self, update: impl FnOnce(&mut Runtime) -> T) -> T {
        update(self.services.states.lock().unwrap().get_mut(&self.id).unwrap())
    }

    pub fn clear_links(&self) {
        self.with(|state| state.output = None);
    }

    pub fn managed(&self) -> bool {
        self.with(|state| state.managed())
    }

    fn track(&self, job: Arc<Job>) {
        self.with(|state| state.jobs.push(job.clone()));
        let owner = Arc::downgrade(&self.services);
        let id = self.id.clone();
        std::thread::spawn(move || {
            if job.wait_empty().is_err() {
                return;
            }
            if let Some(services) = owner.upgrade() {
                let mut states = services.states.lock().unwrap();
                if let Some(state) = states.get_mut(&id) {
                    state.jobs.retain(|j| !Arc::ptr_eq(j, &job));
                    if state.idle() {
                        states.remove(&id);
                    }
                }
                services.changed.send_replace(());
            }
        });
    }

    fn run(&self, config: &Config, command: &str, action: Command) -> Result<()> {
        let environment = match (config.use_proxy, &self.services.proxy) {
            (false, _) => None,
            (true, Ok(proxy)) => Some(proxy_environment(proxy)),
            (true, Err(_)) if matches!(action, Command::Stop) => None,
            (true, Err(message)) => return Err(Error::Proxy(message)),
        };
        if matches!(action, Command::Start) {
            self.clear_links();
        }
        let cwd = self.services.base.join(&config.working_directory);
        let capture = match &action {
            Command::Start if config.url_mode == Mode::Output => {
                let output = Arc::new(Links::default());
                self.with(|state| state.output = Some(output.clone()));
                Some((output, links::pattern(&config.url_pattern)?))
            }
            Command::Links(links) => Some((links.clone(), links::pattern(&config.url_pattern)?)),
            _ => None,
        };
        let (job, stdout, stderr) = Job::spawn(command, &cwd, environment.as_ref())
            .map_err(|_| Error::Failed("未能启动命令，请检查工作目录和命令。"))?;
        let job = Arc::new(job);
        let drained = links::drain([stdout, stderr], capture, &self.services.changed);
        let timeout = match action {
            Command::Start => Duration::from_millis(350),
            Command::Stop | Command::Links(_) => Duration::from_secs(15),
        };
        let exit = job
            .wait_root(timeout)
            .map_err(|_| Error::Failed("无法确认命令执行结果。"))?;
        if !matches!(action, Command::Stop) && job.active().map_err(|_| Error::Failed("无法确认进程归属。"))?
        {
            self.track(job);
        }
        match exit {
            Some(0) => {
                if !matches!(action, Command::Stop) {
                    links::finish(drained);
                }
                Ok(())
            }
            None if matches!(action, Command::Start) => Ok(()),
            None => Err(Error::Failed("命令未在规定时间内完成。")),
            Some(code) => Err(Error::Exit(code)),
        }
    }

    pub fn start(&self, config: &Config) -> Result<()> {
        if self.managed() {
            return Err(Error::Conflict("已有托管进程，不能重复启动。"));
        }
        self.run(config, &config.start_command, Command::Start)
    }

    pub fn stop(&self, config: &Config, confirmed: bool) -> Result<()> {
        // A queued exit notification must not authorize an unconfirmed external stop.
        let owned = self.with(|state| {
            let mut live = Vec::new();
            for job in &state.jobs {
                if job.active().map_err(|_| Error::Failed("无法确认进程归属。"))? {
                    live.push(job.clone());
                }
            }
            Ok::<_, Error>(live)
        })?;
        if owned.is_empty() {
            if config.stop_command.is_empty() {
                return Err(Error::Conflict("没有托管进程或停止命令。"));
            }
            if !confirmed {
                return Err(Error::Conflict("未托管的服务需要确认后才能执行停止命令。"));
            }
        } else if confirmed {
            return Err(Error::Conflict("服务托管状态已变化，请重新确认。"));
        }
        let result = if config.stop_command.is_empty() {
            Ok(())
        } else {
            self.run(config, &config.stop_command, Command::Stop)
        };
        for job in &owned {
            if job.active().unwrap_or(true) {
                job.terminate(EXIT_WAIT)
                    .map_err(|_| Error::Failed("未能确认托管进程全部退出。"))?;
            }
        }
        self.with(|state| {
            state.jobs.clear();
            state.output = None;
        });
        result
    }

    pub fn links(&self, config: Config) -> Result<Vec<String>> {
        match config.url_mode {
            Mode::None => Err(Error::Invalid("未设置网页地址。")),
            Mode::Fixed => Ok(config.urls),
            Mode::Output => self
                .with(|state| state.output.clone())
                .ok_or(Error::Conflict("尚未获得启动链接。"))?
                .urls(),
            Mode::Command => {
                let output = Arc::new(Links::default());
                self.run(&config, &config.url_command, Command::Links(output.clone()))?;
                output.urls()
            }
        }
    }
}

enum Command {
    Start,
    Stop,
    Links(Arc<Links>),
}
