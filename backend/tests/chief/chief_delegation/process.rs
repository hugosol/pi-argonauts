use super::{Duration, fs, json};
// Included by the delegation S2 target; this host owns no product behavior.
pub(super) struct TestServer {
    backend: crate::common::process::Process,
}
impl TestServer {
    pub(super) async fn start(config: &pi_argonauts::Config) -> Self {
        use std::process::Command;
        static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let index = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let root = config.tasks.storage_file.parent().unwrap();
        let config_file = root.join(format!("process-{index}.toml"));
        let stderr = root.join(format!("stderr-{index}.log"));
        let stdout = root.join(format!("stdout-{index}.log"));
        let mut input = json!({
            "static_directory":config.static_directory,
            "core": {
                "server": {"port":0},
                "roots":{"data":config.data_directory},
                "agent_host":config.agent_host
            },
            "tasks":{"storage_file":config.tasks.storage_file,"metadata_file":config.tasks.metadata_file},
            "scheduler":{"behavior_directory":config.scheduler.behavior_directory,"map_directory":config.scheduler.map_directory,
                "run_instructions":root.join("run-guide.md")},
            "suites":{"directory":config.suites.directory}
        });
        if let Some(local) = &config.local_file {
            input["local_file"] = json!(local);
        }
        fs::write(&config_file, toml::to_string(&input).unwrap()).unwrap();
        let backend = crate::common::process::Process::launch_logged(
            Command::new(env!("CARGO_BIN_EXE_pi-argonauts"))
                .args(["--config"])
                .arg(config_file)
                .current_dir(root)
                .env("HOME", root)
                .env("USERPROFILE", root)
                .env("APPDATA", root.join("appdata"))
                .env("LOCALAPPDATA", root.join("localappdata"))
                .env("XDG_CONFIG_HOME", root.join("xdg-config"))
                .env("XDG_DATA_HOME", root.join("xdg-data"))
                .env("XDG_STATE_HOME", root.join("xdg-state"))
                .env("XDG_CACHE_HOME", root.join("xdg-cache"))
                .env_remove("HERDR_FIXTURE_DIR")
                .env_remove("PI_ARGONAUTS_FIXTURE_RECORD_DIR")
                .stderr(fs::File::create(&stderr).unwrap()),
            Duration::from_secs(30),
            Some(fs::File::create(stdout).unwrap()),
        );
        fs::write(
            crate::common::host_executable(config).with_file_name("launch_endpoint.txt"),
            backend.addr.to_string(),
        )
        .unwrap();
        eprintln!(
            "delegation S2 backend pid={} addr={} logs={}",
            backend.child.id(),
            backend.addr,
            root.display()
        );
        Self { backend }
    }
    pub(super) fn addr(&self) -> std::net::SocketAddr {
        self.backend.addr
    }
}
impl Drop for TestServer {
    fn drop(&mut self) {
        let child = &mut self.backend.child;
        let mut errors = Vec::new();
        if child.try_wait().is_ok_and(|status| status.is_none()) {
            #[cfg(windows)]
            {
                let result = std::process::Command::new("taskkill")
                    .args(["/PID", &child.id().to_string(), "/T", "/F"])
                    .output();
                // taskkill can report a short-lived descendant disappearing
                // while still terminating our backend successfully. Confirm the
                // owned Child handle, never a later lookup of its reusable PID.
                let deadline = std::time::Instant::now() + Duration::from_secs(5);
                let exited = loop {
                    match child.try_wait() {
                        Ok(Some(_)) => break true,
                        Ok(None) if std::time::Instant::now() < deadline => {
                            std::thread::sleep(Duration::from_millis(10));
                        }
                        Ok(None) => break false,
                        Err(error) => {
                            errors.push(format!("backend exit confirmation: {error}"));
                            break false;
                        }
                    }
                };
                if !exited {
                    errors.push(format!("owned backend did not exit after process tree termination: {result:?}"));
                    if let Err(error) = child.kill() {
                        errors.push(format!("backend kill: {error}"));
                    }
                } else if !result.as_ref().is_ok_and(|output| output.status.success()) {
                    eprintln!("owned backend exit confirmed after taskkill diagnostic: {result:?}");
                }
            }
            #[cfg(not(windows))]
            if let Err(error) = child.kill() {
                errors.push(format!("backend kill: {error}"));
            }
        }
        if let Err(error) = child.wait() {
            errors.push(format!("backend wait: {error}"));
        }
        eprintln!("delegation S2 backend exited pid={} cleanup={errors:?}", child.id());
        if std::thread::panicking() {
            eprintln!("preserving original test failure; cleanup={errors:?}");
        } else {
            assert!(errors.is_empty(), "{errors:?}");
        }
    }
}
