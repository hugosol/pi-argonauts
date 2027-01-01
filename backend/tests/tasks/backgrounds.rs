use std::{fs, path::{Path, PathBuf}};

use serde_json::{Value, json};

use super::{TempDir, TestServer, common, config_with_tasks, get_over_tcp, ok_body, post_json_over_tcp};

const ROUTE: &str = "/api/task-backgrounds";
const MANIFEST: &str = r#"{"name":"星空","foreground":"light"}"#;

async fn start(root: &Path) -> (TestServer, PathBuf) {
    let mut config = config_with_tasks(&root.join("tasks.json"));
    let metadata = root.join("custom");
    fs::create_dir(&metadata).unwrap();
    config.tasks.metadata_file = metadata.join("options.toml");
    fs::copy(common::test_metadata_file(), &config.tasks.metadata_file).unwrap();
    (TestServer::start(&config).await, metadata.join("task-backgrounds"))
}

fn package(root: &Path, id: &str, manifest: &str, css: impl AsRef<[u8]>) {
    let dir = root.join(id);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("background.json"), manifest).unwrap();
    fs::write(dir.join("style.css"), css).unwrap();
}

async fn catalog(server: &TestServer) -> Value {
    ok_body(&get_over_tcp(server.addr(), ROUTE).await)
}

#[tokio::test]
async fn reloads_only_beside_task_metadata_and_serves_css_as_json() {
    let dir = TempDir::new("task background location");
    let (server, root) = start(dir.path()).await;
    package(&dir.path().join("task-backgrounds"), "wrong", MANIFEST, "beside Tasks");
    package(&dir.path().join("suites/demo/task-backgrounds"), "wrong", MANIFEST, "in Suite");
    assert_eq!(catalog(&server).await, json!({"backgrounds":[],"issues":[]}));
    assert!(!root.exists());

    let css = ".background { background: #123; }\n";
    package(&root, "starfield", MANIFEST, css);
    package(&root, "lights", r#"{"name":" 浮光 ","foreground":"dark"}"#, "/* 原文 */");
    fs::write(root.join("lights/private.txt"), "not a background").unwrap();
    assert_eq!(catalog(&server).await, json!({"backgrounds":[
        {"id":"lights","name":"浮光","foreground":"dark","css":"/* 原文 */"},
        {"id":"starfield","name":"星空","foreground":"light","css":css}
    ],"issues":[]}));
    fs::remove_dir_all(root.join("lights")).unwrap();
    let changed = ".background { background: url('relative.png'); }";
    fs::write(root.join("starfield/style.css"), changed).unwrap();
    assert_eq!(catalog(&server).await, json!({"backgrounds":[
        {"id":"starfield","name":"星空","foreground":"light","css":changed}
    ],"issues":[]}));
    assert_eq!(post_json_over_tcp(server.addr(), ROUTE, "{}").await.status, 405);
}

#[tokio::test]
async fn bad_packages_do_not_hide_valid_siblings_or_expose_link_targets() {
    let dir = TempDir::new("task background packages");
    let (server, root) = start(dir.path()).await;
    for id in ["default", "fortress", "forest", "harbor", "valley", "plains", "city", "snow", "desert", "bad.id"] {
        package(&root, id, MANIFEST, "reserved");
    }
    package(&root, "empty", r#"{"name":" ","foreground":"light"}"#, "bad");
    package(&root, "invalid", r#"{"name":"A","foreground":"red"}"#, "bad");
    package(&root, "extra", r#"{"name":"A","foreground":"light","css":"../other"}"#, "bad");
    package(&root, "huge", &format!("{MANIFEST:4097}"), "bad");
    package(&root, "oversize", MANIFEST, vec![b'x'; 32769]);
    package(&root, "binary", MANIFEST, [0xff]);
    package(&root, "blank", MANIFEST, " \n ");
    package(&root, "broken", "{", "bad");
    package(&root, "missing", MANIFEST, "bad");
    fs::remove_file(root.join("missing/style.css")).unwrap();
    let secret = dir.path().join("outside.css");
    fs::write(&secret, "private data").unwrap();
    fs::create_dir(root.join("linked")).unwrap();
    fs::write(root.join("linked/background.json"), MANIFEST).unwrap();
    fs::hard_link(&secret, root.join("linked/style.css")).unwrap();
    let css = "x".repeat(32768);
    let exact = format!("{MANIFEST}{}", " ".repeat(4096 - MANIFEST.len()));
    package(&root, "valid-1_ok", &exact, &css);
    let result = catalog(&server).await;
    assert_eq!(result["backgrounds"], json!([
        {"id":"valid-1_ok","name":"星空","foreground":"light","css":css}
    ]));
    let issues = result["issues"].as_array().unwrap();
    assert_eq!(issues.len(), 20, "{issues:?}");
    assert!(issues.iter().all(Value::is_string));
    assert!(!result.to_string().contains("private data"));
    fs::write(root.join("broken/background.json"), MANIFEST).unwrap();
    assert_eq!(catalog(&server).await["backgrounds"][0]["id"], "broken");
}

#[tokio::test]
async fn bounds_packages_in_id_order_and_reports_overflow() {
    let dir = TempDir::new("task background limit");
    let (server, root) = start(dir.path()).await;
    for number in (0..33).rev() {
        package(&root, &format!("scene{number:02}"), MANIFEST, "/* CSS */");
    }
    let result = catalog(&server).await;
    let items = result["backgrounds"].as_array().unwrap();
    assert_eq!(items.len(), 32);
    assert_eq!(items[0]["id"], "scene00");
    assert_eq!(items[31]["id"], "scene31");
    assert!(result["issues"][0].as_str().unwrap().contains("32"));
}

#[cfg(windows)]
#[tokio::test]
async fn rejects_windows_junctions_at_the_catalog_and_package_roots() {
    let dir = TempDir::new("task background junctions");
    let (server, root) = start(dir.path()).await;
    let outside = dir.path().join("outside");
    package(&outside, "private", MANIFEST, "secret CSS");
    let junction = |link: &Path, target: &Path| {
        let status = std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command",
                "New-Item -ItemType Junction -Path $env:LINK -Target $env:TARGET -ErrorAction Stop | Out-Null"])
            .env("LINK", link).env("TARGET", target).status().unwrap();
        assert!(status.success());
    };
    junction(&root, &outside);
    let result = catalog(&server).await;
    assert_eq!(result["backgrounds"], json!([]));
    assert!(result["issues"][0].is_string());
    fs::remove_dir(&root).unwrap();
    package(&root, "local", MANIFEST, "local CSS");
    junction(&root.join("redirect"), &outside.join("private"));
    let result = catalog(&server).await;
    assert_eq!(result["backgrounds"], json!([
        {"id":"local","name":"星空","foreground":"light","css":"local CSS"}
    ]));
    assert!(result["issues"][0].as_str().unwrap().contains("redirect"));
    assert!(!result.to_string().contains("secret CSS"));
}
