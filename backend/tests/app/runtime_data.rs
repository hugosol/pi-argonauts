//! S2/S3: real process starts, public HTTP operations and independently prepared disk evidence.
#[path = "../common/mod.rs"]
mod common;
#[cfg(windows)]
#[path = "worker_launch.rs"]
mod worker_launch;

use std::fs;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{HerdrFixture, HttpResponse, TempDir, get_over_tcp, post_json_over_tcp};
use serde_json::{Value, json};

struct Panel {
    child: Child,
    addr: SocketAddr,
    log: Arc<Mutex<Vec<u8>>>,
    readers: Vec<std::thread::JoinHandle<()>>,
}

fn command(root: &Path) -> Command {
    let mut command = backend_command(root, Path::new(env!("CARGO_BIN_EXE_pi-argonauts")));
    command.arg("--config").arg(root.join("pi-argonauts.toml"));
    command
}

fn backend_command(root: &Path, executable: &Path) -> Command {
    common::install_product_extensions(root);
    let metadata_dir = root.join("meta-data");
    fs::create_dir_all(&metadata_dir).unwrap();
    fs::write(
        metadata_dir.join("task-options.toml"),
        fs::read_to_string(common::test_metadata_file()).unwrap(),
    )
    .unwrap();
    let process_directory = root.join("unrelated process cwd");
    fs::create_dir_all(&process_directory).unwrap();
    let mut command = Command::new(executable);
    command
        .current_dir(process_directory)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    command
}

impl Panel {
    fn start(root: &Path, herdr: &HerdrFixture) -> Self {
        let panel = Self::start_backend(root);
        fs::write(herdr.path().join("launch_endpoint.txt"), panel.addr.to_string()).unwrap();
        panel
    }

    fn start_backend(root: &Path) -> Self {
        Self::spawn(&mut command(root))
    }

    fn spawn(command: &mut Command) -> Self {
        let mut child = command.spawn().expect("start real application");
        let log = Arc::new(Mutex::new(Vec::new()));
        let mut readers = Vec::new();
        for source in [
            Box::new(child.stdout.take().unwrap()) as Box<dyn std::io::Read + Send>,
            Box::new(child.stderr.take().unwrap()) as Box<dyn std::io::Read + Send>,
        ] {
            let log = Arc::clone(&log);
            readers.push(std::thread::spawn(move || {
                let mut source = source;
                let mut buffer = [0; 4096];
                while let Ok(n) = source.read(&mut buffer) {
                    if n == 0 {
                        break;
                    }
                    log.lock().unwrap().extend_from_slice(&buffer[..n]);
                }
            }));
        }
        let deadline = Instant::now() + Duration::from_secs(30);
        loop {
            let text = String::from_utf8_lossy(&log.lock().unwrap()).into_owned();
            if let Some(addr) = text.lines().find_map(|line| {
                line.split("http://")
                    .nth(1)?
                    .trim_end_matches('/')
                    .parse()
                    .ok()
            }) {
                return Self { child, addr, log, readers };
            }
            if let Some(status) = child.try_wait().unwrap() {
                panic!("application exited {status}: {text}");
            }
            if Instant::now() >= deadline {
                let _ = child.kill();
                let _ = child.wait();
                panic!("application did not start: {text}");
            }
            std::thread::sleep(Duration::from_millis(25));
        }
    }

    fn finish(mut self) -> String {
        self.child.kill().expect("stop owned backend");
        self.child.wait().expect("confirm owned backend exited");
        for reader in self.readers.drain(..) {
            reader.join().expect("drain owned backend output");
        }
        String::from_utf8_lossy(&self.log.lock().unwrap()).into_owned()
    }
}

impl Drop for Panel {
    fn drop(&mut self) {
        if !self.readers.is_empty() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn configure(root: &Path, herdr: &HerdrFixture, storage: Option<&str>) {
    let mut config = format!(
        "core.server.listen_addr = '127.0.0.1:0'\n\n\
         [mdns]\nenabled = false\n\n\
         [core.agent_host]\nactive = 'tui'\nimplementations.tui.entry = '{}'\nimplementations.tui.config = {{ workspace_name = 'bot-playground', executable = '{}' }}\n",
        common::repo_root().join("agent-host/herdr-tui/index.mts").display(),
        herdr.executable().display(),
    );
    if let Some(storage) = storage {
        config.push_str(&format!("\n[tasks]\nstorage_file = '{storage}'\n"));
    }
    fs::write(root.join("pi-argonauts.toml"), config).unwrap();
}

fn configure_delivery(root: &Path, herdr: &HerdrFixture) {
    fs::create_dir_all(root.join("backend/static")).unwrap();
    fs::write(root.join("backend/static/index.html"), "isolated deployment").unwrap();
    let roots = toml::Table::from_iter([
        ("project".into(), toml::Value::String(root.to_string_lossy().into_owned())),
        ("meta_data".into(), toml::Value::String("${core.roots.project}/meta-data".into())),
        ("data".into(), toml::Value::String("${core.roots.project}/.data".into())),
        ("dock_parent".into(), toml::Value::try_from(root).unwrap()),
    ]);
    let delivered = include_str!("../../../pi-argonauts.toml");
    let config: toml::Value = toml::from_str(delivered).unwrap();
    let local = json!({
        "core": {
            "server": {"listen_addr": "127.0.0.1:0"},
            "agent_host":common::tui(herdr.executable()),
            "roots": roots,
        },
        "mdns": {"enabled": false},
    });
    fs::write(root.join(config["local_file"].as_str().unwrap()), toml::to_string(&local).unwrap()).unwrap();
    fs::write(root.join("pi-argonauts.toml"), delivered).unwrap();
}

fn body(response: HttpResponse) -> Value {
    assert_eq!(response.status, 200, "{}", response.body);
    serde_json::from_str(&response.body).unwrap()
}

async fn save(panel: &Panel) -> Value {
    let input = json!({
        "name": "Fresh task", 
        "harness": "omp", "model": "default", "thinking": "default",
        "skill": null, "prompt": "fresh prompt\nsecond line"
    });
    body(post_json_over_tcp(panel.addr, "/api/tasks", &input.to_string()).await)["tasks"][0].clone()
}

async fn launch_agent(panel: &Panel, dock: &Path, task: &Value) -> Value {
    let preview = body(
        post_json_over_tcp(
            panel.addr,
            "/api/agents/preview",
            &json!({"dock": dock, "taskId": task["id"]}).to_string(),
        )
        .await,
    );
    let response = post_json_over_tcp(panel.addr, "/api/agents", &json!({
        "dock": dock, "taskId": task["id"], "agentNo": preview["agentNo"], "input": "new task"
    }).to_string()).await;
    assert_eq!(response.status, 202, "{}", response.body);
    let accepted: Value = serde_json::from_str(&response.body).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let view = body(
            get_over_tcp(
                panel.addr,
                &format!("/api/agents/{}", accepted["launchId"].as_str().unwrap()),
            )
            .await,
        );
        if view["stage"] == "succeeded" {
            return view;
        }
        assert_ne!(view["stage"], "failed", "{view}");
        assert!(Instant::now() < deadline, "{view}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
}

#[tokio::test]
async fn relocated_runtime_uses_only_configured_storage() {
    let root = TempDir::new("relocated runtime");
    let herdr = HerdrFixture::new("relocated runtime calls");
    configure(root.path(), &herdr, None);
    let config = root.path().join("pi-argonauts.toml");
    let raw = fs::read_to_string(&config).unwrap();
    fs::write(&config, format!("core.roots.data = 'separate runtime'\n{raw}")).unwrap();
    fs::create_dir_all(root.path().join(".data")).unwrap();
    fs::write(root.path().join(".data/tasks.json"), b"{\"tasks\":[]}\n").unwrap();
    fs::write(root.path().join("docks.json"), b"{\"docks\":[]}\n").unwrap();
    let panel = Panel::start(root.path(), &herdr);
    assert_eq!(body(get_over_tcp(panel.addr, "/api/tasks").await)["tasks"], json!([]));
    assert!(root.path().join("separate runtime/pi-argonauts.db").is_file());
    assert!(!root.path().join(".data/pi-argonauts.db").exists());
    assert!(!root.path().join("separate runtime/docks.json").exists());
    assert!(!root.path().join(".data/docks.json").exists());
    assert!(!root.path().join("meta-data/tasks.json").exists());
    assert!(root.path().join("docks.json").is_file());
    assert!(root.path().join(".data/tasks.json").is_file());
}

fn native_snapshot(root: &Path) -> std::collections::BTreeMap<PathBuf, Option<Vec<u8>>> {
    fn visit(root: &Path, dir: &Path, entries: &mut std::collections::BTreeMap<PathBuf, Option<Vec<u8>>>) {
        for entry in fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            let relative = path.strip_prefix(root).unwrap().to_path_buf();
            if path.is_dir() {
                entries.insert(relative, None);
                visit(root, &path, entries);
            } else {
                entries.insert(relative, Some(fs::read(path).unwrap()));
            }
        }
    }
    let mut entries = std::collections::BTreeMap::new();
    visit(root, root, &mut entries);
    entries
}

// P23/P25, S4: public launches leave the complete old native tree unchanged;
// the actual delivered executable is stopped/restarted, not an in-process store double.
#[tokio::test]
async fn default_and_delivered_launches_leave_old_native_tree_unchanged() {
    for delivered in [false, true] {
        let root = TempDir::new("runtime fresh launches");
        let herdr = HerdrFixture::new("runtime fresh launch calls");
        if delivered {
            configure_delivery(root.path(), &herdr);
        } else {
            configure(root.path(), &herdr, None);
        }
        let dock = root.path().join("dock");
        fs::create_dir(&dock).unwrap();
        assert!(!root.path().join(".data").exists());
        let panel = Panel::start(root.path(), &herdr);
        body(
            post_json_over_tcp(panel.addr, "/api/docks", &json!({"id": dock, "path": dock}).to_string()).await,
        );
        let task = save(&panel).await;
        assert!(root.path().join("meta-data/tasks.json").is_file());
        assert!(!root.path().join(".data/docks.json").exists());
        assert_eq!(common::dock_snapshot(&root.path().join(".data")), json!([{"id":dock,"path":dock}]));
        // P25/S4: legacy main + nested sidecar bytes and directory inventory are
        // independent literals, not files produced by the implementation.
        let native = root.path().join(".data/bot-sessions");
        fs::create_dir_all(native.join("old-session/records/empty")).unwrap();
        fs::write(native.join("old-session/context.jsonl"), b"{\"type\":\"session\",\"id\":\"old-native\"}\n").unwrap();
        fs::write(native.join("old-session/records/tool.bin"), b"\0old-sidecar\xff\r\n").unwrap();
        let before = native_snapshot(&native);
        let first = launch_agent(&panel, &dock, &task).await;
        let second = launch_agent(&panel, &dock, &task).await;
        assert_ne!(first["launchId"], second["launchId"]);
        assert!(first["agentId"].is_string() && second["agentId"].is_string());
        assert_ne!(first["agentId"], second["agentId"]);
        let data = root.path().join(".data");
        assert!(!data.join("session-history.json").exists());
        let stored = common::history_snapshot(&data);
        for agent in [&first, &second] {
            let session = stored["sessions"].as_array().unwrap().iter()
                .find(|entry| entry["agentId"] == agent["agentId"]).unwrap();
            assert_eq!(session["sourceTaskId"], task["id"]);
            assert_eq!(session["launchOptions"]["input"], "new task");
        }
        let starts: Vec<Value> = herdr
            .calls()
            .into_iter()
            .filter(|call| call["kind"] == "agent_start")
            .collect();
        assert_eq!(starts.len(), 2);
        for start in starts {
            common::assert_tui_environment(
                root.path(), "omp", start["args"].as_array().unwrap(), &["lib/extensions/omp-model-cost.mjs"],
            );
        }
        assert!(!root.path().join("bot-sessions").exists());
        assert_eq!(native_snapshot(&native), before, "P25: old main and sidecars unchanged");
        drop(panel);
        for _ in 0..2 {
            let restarted = Panel::start(root.path(), &herdr);
            assert_eq!(
                body(get_over_tcp(restarted.addr, "/api/tasks").await)["tasks"],
                json!([task.clone()])
            );
            assert_eq!(common::history_snapshot(&data), stored);
            assert_eq!(native_snapshot(&native), before, "P25: restart must not touch old native files");
        }
    }
}

#[tokio::test]
async fn default_and_explicit_task_locations_survive_two_restarts_without_legacy_fallback() {
    for explicit in [None, Some("private/tasks.json")] {
        let root = TempDir::new("runtime persistence restart");
        let herdr = HerdrFixture::new("runtime restart calls");
        configure(root.path(), &herdr, explicit);
        let dock = root.path().join("dock");
        fs::create_dir(&dock).unwrap();
        let storage = root
            .path()
            .join(explicit.unwrap_or("meta-data/tasks.json"));
        let session = storage
            .parent()
            .unwrap()
            .join("bot-sessions/new-session/context.jsonl");
        let saved = {
            let panel = Panel::start(root.path(), &herdr);
            body(post_json_over_tcp(panel.addr, "/api/docks", &json!({"id":dock,"path":dock}).to_string()).await);
            assert_eq!(
                body(get_over_tcp(panel.addr, "/api/tasks").await)["tasks"],
                json!([])
            );
            let saved = save(&panel).await;
            assert_eq!(saved["prompt"], "fresh prompt\nsecond line");
            assert!(storage.is_file());
            fs::create_dir_all(session.parent().unwrap()).unwrap();
            fs::write(&session, b"NEW SESSION\0\n").unwrap();
            saved
        };
        // Files outside the configured locations must not be used on restart.
        fs::write(
            root.path().join("bot-templates.json"),
            "invalid old task source",
        )
        .unwrap();
        fs::write(root.path().join("docks.json"), "invalid old dock source").unwrap();
        for _ in 0..2 {
            let restarted = Panel::start(root.path(), &herdr);
            assert_eq!(
                body(get_over_tcp(restarted.addr, "/api/tasks").await)["tasks"],
                json!([saved.clone()])
            );
            assert_eq!(
                body(
                    get_over_tcp(
                        restarted.addr,
                        &format!("/api/tasks/{}", saved["id"].as_str().unwrap())
                    )
                    .await
                )["task"],
                saved
            );
            assert_eq!(
                body(get_over_tcp(restarted.addr, "/api/docks").await)["docks"],
                json!([{"id":dock,"path": dock}])
            );
            assert_eq!(fs::read(&session).unwrap(), b"NEW SESSION\0\n");
        }
        fs::remove_file(&storage).unwrap();
        common::seed_docks(&root.path().join(".data"), json!([]));
        let restarted = Panel::start(root.path(), &herdr);
        assert_eq!(
            body(get_over_tcp(restarted.addr, "/api/tasks").await)["tasks"],
            json!([])
        );
        assert_eq!(
            body(get_over_tcp(restarted.addr, "/api/docks").await)["docks"],
            json!([])
        );
        assert_eq!(
            fs::read(root.path().join("bot-templates.json")).unwrap(),
            b"invalid old task source"
        );
        assert_eq!(
            fs::read(root.path().join("docks.json")).unwrap(),
            b"invalid old dock source"
        );
        if explicit.is_some() {
            assert!(!root.path().join(".data/tasks.json").exists());
        }
    }
}

#[tokio::test]
async fn missing_database_starts_empty_without_importing_or_restoring_history() {
    let root = TempDir::new("empty database startup");
    let herdr = HerdrFixture::new("empty database calls");
    configure(root.path(), &herdr, None);
    let data = root.path().join(".data");
    let database = data.join("pi-argonauts.db");
    let source = data.join("session-history.json");
    let archive = data.join("archive/session-history.20261217-153000.json");
    let legacy = br#"{"version":1,"agents":[{"agentId":"old","firstRecordedAt":1}],"sessions":[{"harness":"pi","sessionId":"old-native","agentId":"old","firstRecordedAt":1}]}"#;
    fs::create_dir(&data).unwrap();
    fs::write(&source, legacy).unwrap();

    for path in [&source, &archive] {
        if path == &archive {
            fs::remove_file(&database).unwrap();
            fs::create_dir(archive.parent().unwrap()).unwrap();
            fs::rename(&source, &archive).unwrap();
        }
        let panel = Panel::start(root.path(), &herdr);
        let history = body(get_over_tcp(panel.addr, "/api/agents/history").await);
        assert_eq!(history["total"], 0);
        assert_eq!(history["sessions"], json!([]));
        assert_eq!(common::history_snapshot(&data), json!({"version":1,"agents":[],"sessions":[]}));
        let db = rusqlite::Connection::open_with_flags(&database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0)).unwrap();
        assert_eq!(version, 11);
        assert_eq!(body(get_over_tcp(panel.addr, "/api/services").await), json!({"services":[]}));
        let settings: i64 = db.query_row("SELECT count(*) FROM settings", [], |row| row.get(0)).unwrap();
        assert_eq!(settings, 0);
        drop(db);
        common::AgentCredentials::register(panel.addr, "new-native", json!({"harness":"pi", "cwd":root.path()})).await;
        panel.finish();
        let stored = common::history_snapshot(&data);
        assert_eq!(stored["sessions"][0]["sessionId"], "new-native");
        assert_eq!(fs::read(path).unwrap(), legacy);
        assert_eq!(source.exists(), path == &source, "startup must not write legacy history");
    }
}

#[tokio::test]
async fn common_suites_keep_the_users_choice_across_restarts() {
    let root = TempDir::new("fixed Suite startup");
    let herdr = HerdrFixture::new("fixed Suite calls");
    configure(root.path(), &herdr, None);
    let database = root.path().join(".data/pi-argonauts.db");
    let read = |db: &rusqlite::Connection, harness: &str| -> Value {
        let files: String = db.query_row("SELECT files FROM common_suites WHERE harness = ?1", [harness], |row| row.get(0)).unwrap();
        let files: Value = serde_json::from_str(&files).unwrap();
        serde_json::from_str(files["suite.json"].as_str().unwrap()).unwrap()
    };
    let panel = Panel::start(root.path(), &herdr);
    let db = rusqlite::Connection::open_with_flags(&database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let mut pi = json!({"name":"Pi Common", "harness":"pi", "bricks":["pi-model-cost"], "skills":[], "extensions":[], "prompts":[]});
    let omp = json!({"name":"OMP Common", "harness":"omp", "bricks":["omp-model-cost"], "skills":[], "extensions":[]});
    assert_eq!(read(&db, "pi"), pi);
    assert_eq!(read(&db, "omp"), omp);
    drop(db);
    pi["bricks"] = json!([]);
    common::save_common(panel.addr, "pi", pi.clone()).await;
    panel.finish();
    for _ in 0..2 {
        Panel::start(root.path(), &herdr).finish();
        let db = rusqlite::Connection::open_with_flags(&database, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(read(&db, "pi"), pi);
        assert_eq!(read(&db, "omp"), omp);
    }
}

#[test]
fn startup_protects_a_previous_database_even_when_the_current_database_exists() {
    let root = TempDir::new("project rename");
    let herdr = HerdrFixture::new("project rename calls");
    configure(root.path(), &herdr, None);
    let data = root.path().join(".data");
    fs::create_dir(&data).unwrap();
    let old = data.join("herdr-bot.db");
    let new = data.join("pi-argonauts.db");
    fs::write(&old, b"original history").unwrap();
    let diagnostic = startup_failure(root.path());
    assert!(diagnostic.contains("herdr-bot.db") && diagnostic.contains("core.roots.data"), "{diagnostic}");
    assert!(!new.exists());
    common::seed_history(&data, json!({"agents": [], "sessions": []}));
    let before = fs::read(&new).unwrap();
    assert!(startup_failure(root.path()).contains("herdr-bot.db"));
    assert_eq!(fs::read(&old).unwrap(), b"original history");
    assert_eq!(fs::read(&new).unwrap(), before);
}

#[test]
fn startup_rejects_damaged_or_incompatible_database_without_replacing_it() {
    let root = TempDir::new("invalid database startup");
    let herdr = HerdrFixture::new("invalid database calls");
    configure(root.path(), &herdr, None);
    let data = root.path().join(".data");
    fs::create_dir(&data).unwrap();
    let database = data.join("pi-argonauts.db");
    let rejected = || {
        let before = fs::read(&database).unwrap();
        let diagnostic = startup_failure(root.path());
        assert!(diagnostic.contains("pi-argonauts.db"), "{diagnostic}");
        assert_eq!(fs::read(&database).unwrap(), before);
        diagnostic
    };
    fs::write(&database, b"not a SQLite database\0").unwrap();
    rejected();
    fs::remove_file(&database).unwrap();
    let db = rusqlite::Connection::open(&database).unwrap();
    db.execute_batch("CREATE TABLE unrelated(value TEXT); INSERT INTO unrelated VALUES ('preserve me');").unwrap();
    drop(db);
    rejected();
    rusqlite::Connection::open(&database).unwrap().pragma_update(None, "user_version", 1).unwrap();
    let diagnostic = rejected();
    assert!(diagnostic.contains("数据库结构版本 1"), "{diagnostic}");
    for damage in [
        "DROP INDEX sessions_by_agent; ALTER TABLE sessions DROP COLUMN last_connected_at",
        "DROP TABLE docks",
        "ALTER TABLE docks DROP COLUMN position",
        "DROP TABLE settings",
        "DROP TABLE services",
        "ALTER TABLE services DROP COLUMN use_proxy",
        "DROP TABLE common_suites",
        "ALTER TABLE common_suites DROP COLUMN files",
    ] {
        fs::remove_file(&database).unwrap();
        common::seed_history(&data, json!({
            "agents":[{"agentId":"preserve","firstRecordedAt":123}], "sessions":[]
        }));
        rusqlite::Connection::open(&database).unwrap().execute_batch(damage).unwrap();
        rejected();
    }
    for version in [2, 3, 4, 5, 6, 7, 8, 9, 10, 12] {
        rusqlite::Connection::open(&database).unwrap().pragma_update(None, "user_version", version).unwrap();
        let diagnostic = rejected();
        assert!(diagnostic.contains(&format!("数据库结构版本 {version}")), "{diagnostic}");
    }
}

// P47. Real files occupy directory/write targets. These errors must be observable at
// startup/save/create, and no controlled Herdr invocation may hide a failed session allocation.
#[tokio::test]
async fn runtime_directory_and_write_failures_are_not_reported_as_success() {
    let blocked = TempDir::new("runtime blocked directory");
    let herdr = HerdrFixture::new("runtime failure calls");
    configure(blocked.path(), &herdr, None);
    fs::write(blocked.path().join(".data"), "not a directory").unwrap();
    let output = command(blocked.path()).output().unwrap();
    assert!(!output.status.success());
    let diagnostic = String::from_utf8_lossy(&output.stderr);
    assert!(diagnostic.contains(".data"), "{diagnostic}");
    assert_eq!(
        fs::read(blocked.path().join(".data")).unwrap(),
        b"not a directory"
    );

    let root = TempDir::new("runtime blocked writes");
    configure(root.path(), &herdr, None);
    let panel = Panel::start(root.path(), &herdr);
    let dock = root.path().join("dock");
    fs::create_dir(&dock).unwrap();
    body(post_json_over_tcp(panel.addr, "/api/docks", &json!({"id": dock, "path": dock}).to_string()).await);
    let saved = save(&panel).await;
    fs::write(
        root.path().join(".data/bot-sessions"),
        "not a session directory",
    )
    .unwrap();
    let preview = body(
        post_json_over_tcp(
            panel.addr,
            "/api/agents/preview",
            &json!({"dock": dock, "taskId": saved["id"]}).to_string(),
        )
        .await,
    );
    let response = post_json_over_tcp(
        panel.addr,
        "/api/agents",
        &json!({
            "dock": dock, "taskId": saved["id"], "agentNo": preview["agentNo"], "input": "task"
        })
        .to_string(),
    )
    .await;
    assert_eq!(response.status, 202, "legacy native path is not a prerequisite: {}", response.body);
    let accepted: Value = serde_json::from_str(&response.body).unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        let view = body(get_over_tcp(panel.addr, &format!("/api/agents/{}", accepted["launchId"].as_str().unwrap())).await);
        if view["stage"] == "succeeded" { break; }
        assert_ne!(view["stage"], "failed", "{view}");
        assert!(Instant::now() < deadline, "{view}");
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert_eq!(fs::read(root.path().join(".data/bot-sessions")).unwrap(), b"not a session directory");

    let storage = root.path().join("meta-data/tasks.json");
    let original = fs::read(&storage).unwrap();
    let permissions = fs::metadata(&storage).unwrap().permissions();
    let mut readonly = permissions.clone();
    readonly.set_readonly(true);
    fs::set_permissions(&storage, readonly).unwrap();
    let response = post_json_over_tcp(panel.addr, "/api/tasks", &json!({
        "name": "must fail", "harness": "omp", "model": "default", "thinking": "default", "prompt": "new"
    }).to_string()).await;
    fs::set_permissions(&storage, permissions).unwrap();
    assert_eq!(response.status, 500, "{}", response.body);
    assert_eq!(fs::read(&storage).unwrap(), original);
    assert_eq!(
        body(get_over_tcp(panel.addr, "/api/tasks").await)["tasks"],
        json!([saved])
    );
}

// P42. Git itself determines candidates using the delivered ignore file, with no add
// or commit of runtime data. A missing .data rule exposes every seeded runtime/temporary file.
#[test]
fn delivered_ignore_rules_exclude_runtime_and_temporary_files_but_not_metadata() {
    let root = TempDir::new("runtime git candidates");
    fs::write(
        root.path().join(".gitignore"),
        include_bytes!("../../../.gitignore"),
    )
    .unwrap();
    let initialized = Command::new("git")
        .current_dir(root.path())
        .arg("init")
        .output()
        .unwrap();
    assert!(initialized.status.success());
    for file in [
        ".data/pi-argonauts.db",
        ".data/pi-argonauts.db-journal",
        ".data/pi-argonauts.db-wal",
        ".data/pi-argonauts.db-shm",
        ".data/docks.json",
        ".data/docks.json.tmp",
        ".data/tasks.json",
        ".data/tasks.json.tmp",
        ".data/bot-sessions/new/context.jsonl",
        "docks.json",
        "docks.json.tmp",
        "bot-templates.json",
        "bot-templates.json.tmp",
        "bot-sessions/old/context.jsonl",
        "meta-data/task-options.toml",
        "config.local.toml",
        "config.toml",
    ] {
        let path = root.path().join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, "isolated literal").unwrap();
    }
    let candidates = Command::new("git")
        .current_dir(root.path())
        .args([
            "-c",
            "core.excludesFile=",
            "ls-files",
            "--others",
            "--exclude-standard",
        ])
        .output()
        .unwrap();
    assert!(candidates.status.success());
    let text = String::from_utf8(candidates.stdout).unwrap();
    let paths: Vec<&str> = text.lines().collect();
    assert_eq!(paths, vec![".gitignore", "meta-data/task-options.toml"]);
}

async fn snapshot(panel: &Panel) -> Value {
    let mut connection =
        common::sse::SseConnection::open(panel.addr, "/api/sessions/events", &[]).await;
    let frame = connection.next_frame().await;
    frame.named("snapshot");
    frame.json()
}

#[tokio::test]
async fn session_identity_fork_groups_restart_revokes_admission_and_preserves_history() {
    let root = TempDir::new("isolated admission restart");
    let herdr = HerdrFixture::new("isolated admission restart");
    configure(root.path(), &herdr, None);
    let native_file = root.path().join("chief.jsonl");
    fs::write(&native_file, format!("{}\n", json!({"type":"session","id":"chief-native","cwd":root.path()}))).unwrap();
    herdr.set_behavior(json!({"native_session":{"source":"herdr:pi","agent":"pi","kind":"path","value":native_file}}));
    let panel = Panel::start(root.path(), &herdr);
    let dock = root.path();
    body(post_json_over_tcp(panel.addr, "/api/docks", &json!({"id":dock,"path":dock}).to_string()).await);
    let saved = body(post_json_over_tcp(panel.addr, "/api/tasks", &json!({
        "name":"Restart agent","taskType":"normal","harness":"pi","model":"default"
    }).to_string()).await);
    let created = launch_agent(&panel, dock, &saved["tasks"][0]).await;
    let old = herdr.agent_registration("chief-native");
    assert_eq!(created["agentId"], old.agent_id);
    let history = body(get_over_tcp(panel.addr, "/api/agents/history").await);
    assert_eq!(history["sessions"][0]["records"][0]["sessionId"], "chief-native");
    assert_eq!(snapshot(&panel).await["sessions"][0]["agentId"], old.agent_id);
    let calls = herdr.calls().len();
    let before_restart_log = panel.finish();

    let restarted = Panel::start(root.path(), &herdr);
    assert_eq!(snapshot(&restarted).await["sessions"], json!([]));
    assert_eq!(old.event(restarted.addr, "heartbeat", None).await.status, 401);
    assert_eq!(body(get_over_tcp(restarted.addr, "/api/agents/history").await), history);

    let fresh = common::AgentCredentials::register(restarted.addr, "chief-native", json!({
        "harness":"pi","cwd":dock,"sessionFile":native_file,"business":true
    })).await;
    assert_eq!(fresh.agent_id, old.agent_id);
    assert!(fresh.token != old.token, "restart must issue fresh credentials");
    assert_eq!(fresh.event(restarted.addr, "heartbeat", None).await.status, 200);
    // The ordinary startup workspace lookup is not a scan of harness processes.
    assert!(herdr.calls()[calls..].iter().all(|call| call["kind"] == "workspace_list"));
    let after_restart_log = restarted.finish();
    assert!(after_restart_log.contains("invalid-agent-credentials"), "rejected requests must reach the real backend log");
    for log in [&before_restart_log, &after_restart_log] {
        assert!(!log.contains(&old.token) && !log.contains(&fresh.token), "backend output leaked admission credentials");
    }
}

// P48. Establish real session/monitor/countdown intent and an externally blocked launch
// before stopping the process. Restart must not recover or replay any of these transient states.
#[tokio::test]
async fn real_restart_does_not_restore_registry_shutdown_intent_or_inflight_launch() {
    let root = TempDir::new("runtime transient lifecycle");
    let herdr = HerdrFixture::new("runtime transient calls");
    configure(root.path(), &herdr, None);
    let config_path = root.path().join("pi-argonauts.toml");
    let mut config = fs::read_to_string(&config_path).unwrap();
    // Never risk an actual machine shutdown during acceptance.
    config.push_str("\n[shutdown]\ncountdown_seconds = 4294967295\n");
    fs::write(&config_path, config).unwrap();
    let dock = root.path().join("dock");
    fs::create_dir(&dock).unwrap();
    let release = root.path().join("release-agent-start");
    herdr
        .set_behavior(json!({"agent_start_gate": {"wait_for_file": release, "timeout_ms": 30000}}));
    let panel = Panel::start(root.path(), &herdr);
    body(post_json_over_tcp(panel.addr, "/api/docks", &json!({"id": dock, "path": dock}).to_string()).await);
    let saved = save(&panel).await;
    let agent = common::AgentCredentials::register(
        panel.addr, "transient", json!({"cwd": dock, "harness": "pi"}),
    ).await;
    body(agent.event(panel.addr, "state", Some(json!({"value": "working"}))).await);
    let monitored = body(
        post_json_over_tcp(
            panel.addr,
            "/api/shutdown/monitor",
            &json!({
                "agentId": agent.agent_id, "selected": true
            })
            .to_string(),
        )
        .await,
    );
    assert_eq!(
        monitored["shutdown"]["monitoredAgentIds"],
        json!([agent.agent_id])
    );
    let first = snapshot(&panel).await;
    assert_eq!(first["sessions"][0]["agentId"], agent.agent_id);
    assert_eq!(first["sessions"][0]["sessionId"], "transient");
    let started = common::post_over_tcp(panel.addr, "/api/shutdown/start").await;
    assert_eq!(started.status, 200, "{}", started.body);
    assert_eq!(snapshot(&panel).await["shutdown"]["phase"], "counting-down");
    let preview = body(
        post_json_over_tcp(
            panel.addr,
            "/api/agents/preview",
            &json!({"dock": dock, "taskId": saved["id"]}).to_string(),
        )
        .await,
    );
    let response = post_json_over_tcp(
        panel.addr,
        "/api/agents",
        &json!({
            "dock": dock, "taskId": saved["id"], "agentNo": preview["agentNo"], "input": "task"
        })
        .to_string(),
    )
    .await;
    assert_eq!(response.status, 202, "{}", response.body);
    let accepted: Value = serde_json::from_str(&response.body).unwrap();
    assert!(
        common::wait_until(Duration::from_secs(10), || herdr
            .calls()
            .iter()
            .any(|call| call["kind"] == "agent_start"))
        .await
    );
    let launch_path = format!("/api/agents/{}", accepted["launchId"].as_str().unwrap());
    assert_eq!(
        body(get_over_tcp(panel.addr, &launch_path).await)["stage"],
        "starting"
    );
    drop(panel);
    fs::write(release, "release external fixture").unwrap();
    let calls = herdr.calls().len();
    let restarted = Panel::start(root.path(), &herdr);
    let current = snapshot(&restarted).await;
    // Accepted registration metadata persists independently of transient runtime state.
    let history = body(get_over_tcp(restarted.addr, "/api/agents/history").await);
    assert_eq!(history["sessions"].as_array().unwrap().len(), 1);
    let saved_agent = &history["sessions"][0];
    assert_eq!(saved_agent["agentId"], agent.agent_id);
    assert_eq!(saved_agent["records"].as_array().unwrap().len(), 1);
    assert_eq!(saved_agent["records"][0]["sessionId"], "transient");
    assert_eq!(saved_agent["records"][0]["cwd"], json!(dock));
    assert_eq!(current["sessions"], json!([]));
    assert_eq!(current["shutdown"]["phase"], "none");
    assert_eq!(current["shutdown"]["monitoredAgentIds"], json!([]));
    assert_eq!(
        get_over_tcp(restarted.addr, &launch_path).await.status,
        404
    );
    assert_eq!(
        herdr.calls().len(),
        calls,
        "restart replayed external launch"
    );

}

#[tokio::test]
async fn only_the_configured_dock_registry_is_read() {
    let root = TempDir::new("runtime existing dock target");
    let herdr = HerdrFixture::new("runtime existing target calls");
    configure(root.path(), &herdr, None);
    let old_dock = root.path().join("old dock");
    let new_dock = root.path().join("new dock");
    fs::create_dir(&old_dock).unwrap();
    fs::create_dir(&new_dock).unwrap();
    fs::write(old_dock.join("keep"), "old dock content").unwrap();
    fs::write(new_dock.join("keep"), "new dock content").unwrap();
    fs::write(root.path().join("docks.json"), json!({"docks":[{"id":"other","path":old_dock}]}).to_string()).unwrap();
    let data = root.path().join(".data");
    common::seed_docks(&data, json!([{"id":"target-dock","path":new_dock}]));
    let target = b"obsolete registry must not be parsed or overwritten";
    fs::write(data.join("docks.json"), target).unwrap();
    let panel = Panel::start(root.path(), &herdr);
    assert_eq!(
        body(get_over_tcp(panel.addr, "/api/docks").await)["docks"],
        json!([{"id":"target-dock","path": new_dock}])
    );
    assert!(root.path().join("docks.json").is_file(), "the old registration is user data, even when the target differs");
    assert_eq!(
        fs::read(root.path().join(".data/docks.json")).unwrap(),
        target.as_slice()
    );
    assert_eq!(
        fs::read(old_dock.join("keep")).unwrap(),
        b"old dock content"
    );
    assert_eq!(
        fs::read(new_dock.join("keep")).unwrap(),
        b"new dock content"
    );
}

fn startup_failure(root: &Path) -> String {
    let mut child = command(root).spawn().unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if child.try_wait().unwrap().is_some() { break; }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let output = child.wait_with_output().unwrap();
            panic!("startup unexpectedly accepted an invalid database: {}", String::from_utf8_lossy(&output.stderr));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    String::from_utf8_lossy(&output.stderr).into_owned()
}

// P53 (S1 + S4): seed offline files *before* starting the real process.
// Recursive collection, automatic import or a read fallback would disclose
// an archived identity or satisfy an otherwise missing execution reference.
#[tokio::test]
async fn behavior_and_map_backup_stays_offline_after_real_startup() {
    let root = TempDir::new("definition backup segregation");
    let herdr = HerdrFixture::new("definition backup calls");
    let root = root.path();
    configure(root, &herdr, None);
    let behaviors = root.join("meta-data/behaviors");
    let maps = root.join("meta-data/workflow-maps");
    let archive = root.join(".data");
    for path in [&behaviors, &maps, &archive.join("behaviors"), &archive.join("workflow-maps")] { fs::create_dir_all(path).unwrap(); }
    let live = json!({"id":"online","name":"Online draft","group":"published","when":"","description":"Just a draft","input_rule":"","output_rule":""});
    fs::write(behaviors.join("online.json"), live.to_string()).unwrap();
    fs::write(maps.join("online.json"), r#"{"title":"Online caller","description":"","variables":[],"nodes":{"check":{"title":"Check","behavior_id":"worker","input_message":"","dock":"node","blocked_by":[]}}}"#).unwrap();
    let worker = br#"{"id":"worker","name":"Archived worker","when":"","description":"","input_rule":"","output_rule":"","script":"archive-only.ts"}"#;
    let old_behavior = br#"{"id":"old-only","name":"Archived legacy","when":"","plan_guide":"old","node_guide":"old"}"#;
    let old_map = br#"{"title":"Archived definition","description":"","nodes":{}}"#;
    fs::write(archive.join("behaviors/worker.json"), worker).unwrap();
    fs::write(archive.join("behaviors/old-only.json"), old_behavior).unwrap();
    fs::write(archive.join("workflow-maps/archived.json"), old_map).unwrap();
    let archived_files = || [native_snapshot(&archive.join("behaviors")), native_snapshot(&archive.join("workflow-maps"))];
    let before = archived_files();
    let panel = Panel::start(root, &herdr);
    let mut listed = live;
    listed["visible"] = json!(true);
    assert_eq!(body(get_over_tcp(panel.addr, "/api/scheduler/behaviors").await), json!({"behaviors":[listed]}));
    assert_eq!(body(get_over_tcp(panel.addr, "/api/scheduler/maps").await)["files"], json!(["online.json"]));
    for id in ["worker", "old-only"] {
        let read = post_json_over_tcp(panel.addr, "/api/scheduler/behaviors/edit", &json!({"id":id}).to_string()).await;
        assert_eq!(read.status, 409, "{}", read.body);
    }
    let read = get_over_tcp(panel.addr, "/api/scheduler/maps/archived.json").await;
    assert!(read.status >= 400, "{}", read.body);
    let dock = json!({"id":"node","path":root});
    body(post_json_over_tcp(panel.addr, "/api/docks", &dock.to_string()).await);
    let task = json!({"name":"Manager","taskType":"manager","harness":"pi-durable","model":"default","thinking":"default","skill":null,"prompt":""});
    let task = body(post_json_over_tcp(panel.addr, "/api/tasks", &task.to_string()).await);
    let start = json!({"managerTaskId":task["tasks"][0]["id"],"dock":"node","userInput":"Do not launch"});
    let preflight = post_json_over_tcp(panel.addr, "/api/scheduler/maps/online.json/preflight", &start.to_string()).await;
    assert_eq!(preflight.status, 400, "{}", preflight.body);
    let problem: Value = serde_json::from_str(&preflight.body).unwrap();
    assert!(problem["issues"].as_array().unwrap().iter().any(|issue| issue["code"] == "node-target-invalid" && issue["behaviorId"] == "worker" && issue["nodeId"] == "check"), "{problem}");
    assert!(herdr.calls().is_empty());
    assert_eq!(archived_files(), before);
    assert_eq!(fs::read_dir(behaviors).unwrap().count(), 1);
    assert_eq!(fs::read_dir(maps).unwrap().count(), 1);
}

