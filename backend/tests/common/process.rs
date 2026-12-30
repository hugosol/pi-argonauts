//! Real backend processes only. A bare TestServer never registers a login.

use std::collections::BTreeMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Write};
use std::net::{Ipv4Addr, SocketAddr};
use std::path::Path;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const SIGN_IN: &str = "[pi-argonauts] Sign in (10 min): http://127.0.0.1:";
const EXCHANGE: &str = "/api/security/exchange";

fn listener_port(line: &str) -> Option<&str> {
    let message = line.strip_prefix("[pi-argonauts] ")?;
    // Config-only startup includes its diagnostic before the listening marker;
    // the recording shutdown shell reports the same address in Chinese.
    let port = message.split_once("Listening on http://127.0.0.1:").map(|(_, port)| port)
        .or_else(|| message.strip_prefix("监听：http://127.0.0.1:"))?;
    port.strip_suffix('/')
}

// The TCP helpers also serve in-process routers and simultaneous child processes.
// Scope credentials to the exact owned listener, and redeem only on the first UI
// call: startup/Trigger tests must be able to observe effects before any HTTP.
enum Credential {
    Link(String),
    Bearer(Arc<str>),
}

type Login = Arc<tokio::sync::Mutex<Credential>>;
static LOGINS: Mutex<BTreeMap<SocketAddr, Login>> = Mutex::new(BTreeMap::new());

pub(super) async fn authorization(addr: SocketAddr, method: &str, path: &str) -> Option<Arc<str>> {
    if !path.starts_with("/api/") || path == EXCHANGE || path.starts_with("/api/tools/")
        || (method == "POST" && (path == "/api/sessions/events" || path.starts_with("/api/workflow/node/")
            || path.starts_with("/api/chief/") && path != "/api/chief/release"))
    {
        return None;
    }
    let login = LOGINS.lock().unwrap().get(&addr).cloned()?;
    let mut credential = login.lock().await;
    match &*credential {
        Credential::Bearer(header) => Some(Arc::clone(header)),
        Credential::Link(token) => {
            let body = serde_json::json!({"token":token,"label":"Rust process test"}).to_string();
            let response = super::request_json_with_headers(addr, "POST", EXCHANGE, Some(&body), "").await;
            assert_eq!(response.status, 200, "main interface login exchange failed");
            #[derive(serde::Deserialize)]
            struct Exchange<'a> {
                token: &'a str,
            }
            let exchange: Exchange<'_> = serde_json::from_str(&response.body).ok().expect("login response");
            assert!(!exchange.token.is_empty() && exchange.token.bytes().all(|b| b.is_ascii_graphic()));
            let header: Arc<str> = format!("Authorization: Bearer {}\r\n", exchange.token).into();
            *credential = Credential::Bearer(Arc::clone(&header));
            Some(header)
        }
    }
}

pub struct Process {
    pub child: Child,
    pub addr: SocketAddr,
    log: Arc<Mutex<String>>,
    readers: Vec<JoinHandle<()>>,
}

impl Process {
    pub fn from_config(config: &Path) -> Self {
        Self::launch(
            Command::new(env!("CARGO_BIN_EXE_pi-argonauts"))
                .current_dir(super::repo_root()).arg("--config").arg(config).stderr(Stdio::piped()),
            Duration::from_secs(30),
        )
    }

    pub fn launch(command: &mut Command, timeout: Duration) -> Self {
        Self::launch_logged(command, timeout, None)
    }

    pub fn launch_logged(command: &mut Command, timeout: Duration, mut output: Option<File>) -> Self {
        let child = command.stdin(Stdio::null()).stdout(Stdio::piped()).spawn().expect("start owned backend");
        let mut process = Self {
            child,
            addr: (Ipv4Addr::LOCALHOST, 0).into(),
            log: Arc::default(),
            readers: Vec::new(),
        };
        if let Some(stderr) = process.child.stderr.take() {
            let log = Arc::clone(&process.log);
            process.readers.push(thread::spawn(move || {
                for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                    if !line.contains("#login=") {
                        append(&log, &line);
                    }
                }
            }));
        }
        let log = Arc::clone(&process.log);
        let stdout = process.child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        process.readers.push(thread::spawn(move || {
            let mut link = None;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if let Some((port, token)) = line.strip_prefix(SIGN_IN).and_then(|url| url.split_once("/#login=")) {
                    link = Some((port.to_owned(), token.to_owned()));
                }
                // Never copy a startup or renewed login URL (local or remote) to logs.
                if line.contains("#login=") { continue; }
                if let Some(file) = &mut output {
                    writeln!(file, "{line}").expect("write backend stdout");
                } else {
                    append(&log, &line);
                }
                if let Some(port) = listener_port(&line) {
                    let (login_port, token) = link.take().expect("missing one-time sign-in link");
                    assert!(port == login_port && !token.is_empty(), "invalid one-time sign-in link");
                    let _ = tx.send((port.parse::<u16>().expect("listener port"), token));
                }
            }
        }));
        let (port, token) = rx.recv_timeout(timeout).unwrap_or_else(|error| {
            panic!("backend did not announce its local listener: {error}: {}", process.log_text())
        });
        process.addr.set_port(port);
        let login = Arc::new(tokio::sync::Mutex::new(Credential::Link(token)));
        let previous = LOGINS.lock().unwrap().insert(process.addr, login);
        assert!(previous.is_none(), "listener already owned by a running process");
        process
    }

    pub fn addr(&self) -> SocketAddr { self.addr }

    pub async fn anonymous(&self, method: &str, path: &str) -> super::HttpResponse {
        super::request_json_with_headers(self.addr, method, path, None, "").await
    }

    pub fn log_text(&self) -> String { self.log.lock().unwrap().clone() }

    pub fn is_running(&mut self) -> bool { self.child.try_wait().unwrap().is_none() }

    pub fn stop(&mut self) -> ExitStatus {
        self.detach();
        self.child.kill().expect("stop owned backend");
        self.child.wait().expect("confirm owned backend exit")
    }

    pub fn finish(mut self) -> String {
        self.stop();
        self.drain();
        std::mem::take(&mut *self.log.lock().unwrap())
    }

    fn detach(&mut self) {
        if self.addr.port() != 0 {
            LOGINS.lock().unwrap().remove(&self.addr);
            self.addr.set_port(0);
        }
    }

    fn drain(&mut self) {
        for reader in self.readers.drain(..) {
            let result = reader.join();
            if !thread::panicking() { result.expect("drain backend output"); }
        }
    }
}

impl Drop for Process {
    fn drop(&mut self) {
        self.detach();
        if self.child.try_wait().is_ok_and(|status| status.is_none()) {
            let _ = self.child.kill();
            let result = self.child.wait();
            if !thread::panicking() {
                assert!(!result.expect("confirm owned backend exit").success(), "expected forced backend exit");
            }
        }
        self.drain();
    }
}

fn append(log: &Mutex<String>, line: &str) {
    let mut log = log.lock().unwrap();
    log.push_str(line);
    log.push('\n');
}
