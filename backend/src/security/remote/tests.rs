use std::fs;

use serde_json::json;

use super::*;

async fn database() -> Connection {
    let db = Connection::open_in_memory().await.unwrap();
    db.call(|db| {
        db.execute_batch("CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
    })
    .await
    .unwrap();
    db
}

fn update(mode: Mode, port: u16, origin: Option<&str>) -> Update {
    Update {
        mode,
        port,
        origin: origin.map(str::to_owned),
    }
}

#[test]
fn custom_proxy_accepts_only_single_unambiguous_external_https_origins() {
    assert_eq!(
        custom_origin("https://Argo.Example:443/").unwrap(),
        "https://argo.example"
    );
    assert_eq!(
        custom_origin("https://[2001:db8::1]:8443").unwrap(),
        "https://[2001:db8::1]:8443"
    );
    for invalid in [
        "http://example.org",
        "https://example.org/other",
        "https://example.org/../",
        "https://example.org?",
        "https://example.org/#login=x",
        "https://user@example.org",
        "https://example.org:0",
        "https://example.org:65536",
        "https://*.example.org",
        "https://127.0.0.1:18787",
        "https://127.1",
        "https://0x7f000001",
        "https://[::1]",
        "https://[::ffff:127.0.0.1]",
        "https://foo.localhost",
        "https://host\\evil",
        "https://host%2fevil",
    ] {
        assert!(custom_origin(invalid).is_err(), "{invalid}");
    }
}

#[tokio::test]
async fn only_saved_and_validated_origins_survive_restart() {
    let db = database().await;
    let remote = Remote::load(db.clone(), None, 18787).await.unwrap();
    let expected = Some("https://argo.example:9443");
    remote
        .update(update(Mode::Custom, 8443, expected))
        .await
        .unwrap();
    assert!(
        remote
            .update(update(Mode::Custom, 8443, Some("http://example.org")))
            .await
            .is_err()
    );
    assert!(
        remote
            .update(update(Mode::Tailscale, 8443, None))
            .await
            .is_err()
    );
    assert_eq!(remote.origin().as_deref(), expected);
    drop(remote);
    let remote = Remote::load(db.clone(), None, 18787).await.unwrap();
    assert_eq!(remote.origin().as_deref(), expected);
    remote.update(update(Mode::Off, 8443, None)).await.unwrap();
    assert!(remote.origin().is_none());
    drop(remote);
    let remote = Remote::load(db.clone(), None, 18787).await.unwrap();
    assert!(remote.origin().is_none());
    drop(remote);
    db.call(|db| {
        db.execute(
            "UPDATE settings SET value = ?1",
            [r#"{"mode":"custom","port":8443,"origin":"http://argo.example"}"#],
        )
    })
    .await
    .unwrap();
    let remote = Remote::load(db, None, 18787).await.unwrap();
    assert!(!remote.status().active);
    assert!(remote.status().message.contains("无效"));
    assert!(remote.origin().is_none());
}

// Only the isolated script below receives commands. It cannot listen on a port or touch Tailscale.
struct Script(PathBuf);

impl Script {
    fn new() -> Self {
        let dir =
            std::env::temp_dir().join(format!("argo serve {}", crate::agents::new_launch_id()));
        fs::create_dir(&dir).unwrap();
        let script = Self(dir);
        fs::write(
            script.0.join("fixture.cjs"),
            r#"
const fs = require('node:fs');
const path = require('node:path');
const file = name => path.join(__dirname, name);
const args = process.argv.slice(2).join(' ');
if (args === 'status --json --peers=false') {
    process.stdout.write(fs.readFileSync(file('device')));
} else if (args === 'serve status --json') {
    process.stdout.write(fs.existsSync(file('owned')) || fs.existsSync(file('occupied'))
        ? fs.readFileSync(file('rules')) : '{}');
} else if (args === 'serve --https=8443 http://127.0.0.1:18787') {
    fs.appendFileSync(file('owned'), 'start');
    setInterval(() => { if (fs.existsSync(file('stop'))) process.exit(0); }, 50);
} else {
    fs.writeFileSync(file('unexpected'), args);
    process.exit(1);
}
"#,
        )
        .unwrap();
        #[cfg(windows)]
        fs::write(script.path(), "@node \"%~dp0fixture.cjs\" %*\r\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::write(
                script.path(),
                "#!/bin/sh\nexec node \"${0%/*}/fixture.cjs\" \"$@\"\n",
            )
            .unwrap();
            fs::set_permissions(script.path(), fs::Permissions::from_mode(0o700)).unwrap();
        }
        script.device("desk.tail.ts.net", true);
        script.rules("original");
        script
    }

    fn path(&self) -> PathBuf {
        self.0.join(if cfg!(windows) {
            "controlled CLI.CmD"
        } else {
            "controlled CLI"
        })
    }

    fn device(&self, domain: &str, https: bool) {
        let certs = if https { vec![domain] } else { Vec::new() };
        self.write(
            "device",
            json!({
                "BackendState":"Running", "Self":{"DNSName":format!("{domain}."), "Online":true},
                "CurrentTailnet":{"MagicDNSEnabled":true}, "CertDomains":certs
            }),
        );
    }

    fn rules(&self, session: &str) {
        self.write("rules", json!({"Foreground": {(session): {
            "TCP":{"8443":{"HTTPS":true}},
            "Web":{"desk.tail.ts.net:8443":{"Handlers":{"/":{"Proxy":"http://127.0.0.1:18787"}}}}
        }}}));
    }

    fn write(&self, name: &str, value: serde_json::Value) {
        fs::write(self.0.join(name), value.to_string()).unwrap();
    }
}

impl Drop for Script {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

async fn changed(remote: &Remote) -> Status {
    let mut status = remote.status.clone();
    tokio::time::timeout(Duration::from_secs(6), status.changed())
        .await
        .unwrap()
        .unwrap();
    status.borrow_and_update().clone()
}

#[tokio::test]
async fn conflicting_session_is_never_adopted_and_restart_cannot_repin_the_device() {
    let script = Script::new();
    script.write("occupied", json!(true));
    let db = database().await;
    let remote = Remote::load(db.clone(), Some(script.path()), 18787)
        .await
        .unwrap();
    let status = remote
        .update(update(Mode::Tailscale, 8443, None))
        .await
        .unwrap();
    assert!(!status.active);
    assert!(status.message.contains("8443"));
    assert_eq!(
        status.origin.as_deref(),
        Some("https://desk.tail.ts.net:8443")
    );
    assert!(remote.origin().is_none());
    drop(remote);
    fs::remove_file(script.0.join("occupied")).unwrap();
    script.device("desk.other.ts.net", true);
    let remote = Remote::load(db, Some(script.path()), 18787).await.unwrap();
    assert!(changed(&remote).await.message.contains("域名"));
    assert!(
        !remote
            .update(update(Mode::Tailscale, 443, None))
            .await
            .unwrap()
            .active
    );
    assert_eq!(
        remote.status().origin.as_deref(),
        Some("https://desk.tail.ts.net")
    );
    assert!(remote.origin().is_none());
    assert!(!script.0.join("owned").exists());
    assert!(!script.0.join("unexpected").exists());
}

#[tokio::test]
async fn verifies_https_session_identity_and_child_liveness() {
    let script = Script::new();
    script.device("desk.tail.ts.net", false);
    let remote = Remote::load(database().await, Some(script.path()), 18787)
        .await
        .unwrap();
    let status = remote
        .update(update(Mode::Tailscale, 8443, None))
        .await
        .unwrap();
    assert!(!status.active);
    assert!(status.message.contains("HTTPS Certificates"));
    assert!(!script.0.join("owned").exists());
    script.device("desk.tail.ts.net", true);
    assert!(remote.refresh().await.active);
    assert_eq!(
        remote.origin().as_deref(),
        Some("https://desk.tail.ts.net:8443")
    );
    assert!(remote.refresh().await.active);
    assert_eq!(fs::read_to_string(script.0.join("owned")).unwrap(), "start");
    script.rules("replaced");
    assert!(!remote.refresh().await.active);
    assert!(remote.origin().is_none());
    fs::remove_file(script.0.join("owned")).unwrap();
    assert!(remote.refresh().await.active);
    let mut status = remote.status.clone();
    status.mark_unchanged();
    script.write("stop", json!(true));
    tokio::time::timeout(Duration::from_secs(5), status.changed())
        .await
        .unwrap()
        .unwrap();
    assert!(!status.borrow().active);
    assert!(remote.origin().is_none());
    fs::remove_file(script.0.join("owned")).unwrap();
    fs::remove_file(script.0.join("stop")).unwrap();
    // Skip the retry delay only; the controlled subprocesses run against real time.
    tokio::time::pause();
    tokio::time::advance(Duration::from_secs(16)).await;
    tokio::time::resume();
    tokio::time::timeout(Duration::from_secs(6), status.changed())
        .await
        .unwrap()
        .unwrap();
    assert!(status.borrow().active);
    remote.update(update(Mode::Off, 8443, None)).await.unwrap();
    assert!(remote.origin().is_none());
    assert!(!script.0.join("unexpected").exists());
}

#[cfg(windows)]
#[tokio::test]
async fn batch_path_cannot_expand_environment_or_add_commands() {
    let script = Script::new();
    for name in ["%PATH%.cmd", "serve&other.BAT", "serve!var!.cmd"] {
        let cli = Cli::new(Some(script.0.join(name)), 18787);
        let error = cli.device().await.err().unwrap();
        assert_eq!(
            error.downcast_ref::<std::io::Error>().unwrap().kind(),
            std::io::ErrorKind::InvalidInput
        );
    }
}
