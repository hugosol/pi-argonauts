#![cfg(windows)]

#[path = "../common/mod.rs"]
mod common;

use axum::{
    Router,
    body::{Body, to_bytes},
    http::Request,
};
use serde_json::{Value, json};
use std::{fs, time::Duration};
use tower::ServiceExt;

async fn request(app: &Router, method: &str, route: &str, body: Value, status: u16) -> Value {
    let request = Request::builder()
        .uri(format!("/api/services{route}"))
        .method(method)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let actual = response.status();
    let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
    assert_eq!(actual, status, "{}", String::from_utf8_lossy(&bytes));
    serde_json::from_slice(&bytes).unwrap()
}

async fn list(app: &Router) -> Value {
    request(app, "GET", "", Value::Null, 200).await["services"].take()
}

fn definition(dir: &common::TempDir) -> Value {
    json!({"name":"service", "description":"", "workingDirectory":dir.path(),
        "startCommand":"echo started", "stopCommand":"", "useProxy":false, "urlMode":"none",
        "urls":[], "urlCommand":"", "urlPattern":""})
}

#[tokio::test]
async fn owns_descendants_after_launcher_exit_and_never_runs_an_unconfirmed_external_stop() {
    let dir = common::TempDir::new("service children");
    let app = pi_argonauts::app(&common::config(dir.path()));
    fs::write(
        dir.path().join("child.cjs"),
        "require('fs').writeFileSync('pid',String(process.pid));setInterval(()=>{},10000)",
    )
    .unwrap();
    fs::write(
        dir.path().join("start script.bat"),
        "@echo off\r\nstart \"\" /b node child.cjs\r\n",
    )
    .unwrap();
    let mut config = definition(&dir);
    config["startCommand"] = json!("\"start script.bat\"");
    config["stopCommand"] = json!("echo stopped>>stops");
    request(&app, "POST", "", config.clone(), 200).await;
    let route = format!("/{}", list(&app).await[0]["id"].as_str().unwrap());
    let start = format!("{route}/start");
    let stop = format!("{route}/stop");
    let no = json!({"confirmUnmanaged":false});
    request(&app, "POST", &stop, no.clone(), 409).await;
    assert!(!dir.path().join("stops").exists());
    request(&app, "POST", &start, json!({}), 200).await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while !dir.path().join("pid").is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    let pid = fs::read_to_string(dir.path().join("pid")).unwrap().parse().unwrap();
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_SYNCHRONIZE, WaitForSingleObject};
    // SAFETY: Pin the child created by this isolated fixture, not a later PID lookup.
    let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
    assert!(!handle.is_null());
    let child = unsafe { OwnedHandle::from_raw_handle(handle) };
    assert_eq!(list(&app).await[0]["managed"], true);
    request(&app, "POST", &start, json!({}), 409).await;
    request(&app, "DELETE", &route, Value::Null, 409).await;
    config["name"] = json!("renamed");
    request(&app, "PUT", &route, config.clone(), 200).await;
    config["useProxy"] = json!(true);
    request(&app, "PUT", &route, config.clone(), 409).await;
    request(&app, "PATCH", &route, json!({"useProxy":true}), 409).await;
    assert_eq!(list(&app).await[0]["useProxy"], false);
    config["useProxy"] = json!(false);
    config["stopCommand"] = json!("echo changed");
    request(&app, "PUT", &route, config, 409).await;
    request(&app, "POST", &stop, no, 200).await;
    assert_eq!(unsafe { WaitForSingleObject(child.as_raw_handle(), 0) }, 0);
    assert_eq!(list(&app).await[0]["managed"], false);
    request(&app, "POST", &stop, json!({"confirmUnmanaged":true}), 200).await;
    assert_eq!(fs::read_to_string(dir.path().join("stops")).unwrap().lines().count(), 2);
    request(&app, "PATCH", &route, json!({"useProxy":true}), 200).await;
    let updated = list(&app).await;
    assert_eq!(updated[0]["useProxy"], true);
    assert_eq!(updated[0]["name"], "renamed");
    assert_eq!(updated[0]["stopCommand"], "echo stopped>>stops");
    request(&app, "DELETE", &route, Value::Null, 200).await;
    assert_eq!(list(&app).await, json!([]));
}

#[tokio::test]
async fn service_proxy_overrides_only_opted_in_command_trees() {
    // Give this backend a known inherited environment without changing concurrent tests.
    if std::env::var_os("SERVICE_PROXY_TEST_CHILD").is_none() {
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", std::thread::current().name().unwrap(), "--nocapture"])
            .env("SERVICE_PROXY_TEST_CHILD", "1")
            .env("http_proxy", "http://127.0.0.1:51001")
            .env("HTTPS_PROXY", "http://127.0.0.1:51002")
            .env("NODE_USE_ENV_PROXY", "0")
            .env("NO_PROXY", "internal.test,localhost")
            .status().unwrap();
        assert!(status.success());
        return;
    }
    let dir = common::TempDir::new("service proxy");
    let mut config = common::config(dir.path());
    config.proxy = Some("http://127.0.0.1:51003".into());
    let app = pi_argonauts::app(&config);
    fs::write(dir.path().join("observe.cjs"), r#"
        const {HTTP_PROXY, HTTPS_PROXY, NODE_USE_ENV_PROXY, NO_PROXY} = process.env
        require('fs').writeFileSync(process.argv[2], JSON.stringify([HTTP_PROXY, HTTPS_PROXY, NODE_USE_ENV_PROXY, NO_PROXY]))
        console.log('http://localhost:51004/')
    "#).unwrap();
    let mut service = definition(&dir);
    service["useProxy"] = json!(true);
    service["startCommand"] = json!("node observe.cjs start.json");
    service["stopCommand"] = json!("node observe.cjs stop.json");
    service["urlMode"] = json!("command");
    service["urlCommand"] = json!("node observe.cjs link.json");
    request(&app, "POST", "", service.clone(), 200).await;
    service["name"] = json!("inherited");
    service["useProxy"] = json!(false);
    service["urlCommand"] = json!("node observe.cjs inherited.json");
    request(&app, "POST", "", service, 200).await;
    let rows = list(&app).await;
    assert_eq!(rows[0]["useProxy"], true);
    let route = format!("/{}", rows[0]["id"].as_str().unwrap());
    let other = format!("/{}/links", rows[1]["id"].as_str().unwrap());
    request(&app, "POST", &format!("{route}/start"), json!({}), 200).await;
    let links = format!("{route}/links");
    let (opened, _) = tokio::join!(
        request(&app, "POST", &links, json!({}), 200),
        request(&app, "POST", &other, json!({}), 200),
    );
    assert_eq!(opened["urls"], json!(["http://localhost:51004/"]));
    tokio::time::timeout(Duration::from_secs(5), async {
        while list(&app).await[0]["managed"] != false {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.unwrap();
    request(&app, "POST", &format!("{route}/stop"), json!({"confirmUnmanaged":true}), 200).await;
    let observed = |name: &str| serde_json::from_slice::<Value>(&fs::read(dir.path().join(name)).unwrap()).unwrap();
    for file in ["start.json", "stop.json", "link.json"] {
        let env = observed(file);
        assert_eq!(env[0], "http://127.0.0.1:51003");
        assert_eq!(env[1], env[0]);
        assert_eq!(env[2], "1");
        for host in ["internal.test", "localhost", "127.0.0.1", "::1"] {
            assert_eq!(env[3].as_str().unwrap().split(',').filter(|&s| s == host).count(), 1);
        }
    }
    assert_eq!(observed("inherited.json"), json!([
        "http://127.0.0.1:51001", "http://127.0.0.1:51002", "0", "internal.test,localhost"
    ]));
}

#[tokio::test]
async fn unavailable_service_proxy_blocks_start_and_link_commands_but_not_stop_or_fixed_links() {
    for proxy in [None, Some("http://private@127.0.0.1:51001"), Some("socks5://127.0.0.1:51001"), Some("socks5h://127.0.0.1:51001")] {
        let dir = common::TempDir::new("service proxy configuration");
        let mut config = common::config(dir.path());
        if let Some(url) = proxy {
            config = common::load_local_config(config, dir.path(), &format!("core.server.proxy = '{url}'"));
        }
        let app = pi_argonauts::app(&config);
        let mut service = definition(&dir);
        service["useProxy"] = json!(true);
        service["startCommand"] = json!("echo start>unexpected");
        service["stopCommand"] = json!("echo stop>stopped");
        service["urlMode"] = json!("command");
        service["urlCommand"] = json!("echo links>unexpected");
        request(&app, "POST", "", service.clone(), 200).await;
        let route = format!("/{}", list(&app).await[0]["id"].as_str().unwrap());
        for action in ["start", "links"] {
            let error = request(&app, "POST", &format!("{route}/{action}"), json!({}), 400).await;
            assert_eq!(error["code"], "service-proxy");
            assert!(error["message"].as_str().unwrap().contains("core.server.proxy"));
            assert!(!error.to_string().contains("private"));
        }
        assert!(!dir.path().join("unexpected").exists());
        request(&app, "POST", &format!("{route}/stop"), json!({"confirmUnmanaged":true}), 200).await;
        assert!(dir.path().join("stopped").is_file());
        service["urlMode"] = json!("fixed");
        service["urls"] = json!(["http://localhost:51004/"]);
        request(&app, "PUT", &route, service.clone(), 200).await;
        let links = request(&app, "POST", &format!("{route}/links"), json!({}), 200).await;
        assert_eq!(links["urls"], service["urls"]);
    }
}

#[tokio::test]
async fn link_context_distinguishes_browsers_using_the_same_lan_hostname() {
    use axum::extract::ConnectInfo;
    use std::net::SocketAddr;

    let dir = common::TempDir::new("service browser");
    let app = pi_argonauts::app(&common::config(dir.path()));
    let mut service = definition(&dir);
    service["urlMode"] = json!("fixed");
    service["urls"] = json!(["http://my-streaming.local:51004/", "https://192.0.2.2/"]);
    request(&app, "POST", "", service.clone(), 200).await;
    let rows = list(&app).await;
    let route = format!("/api/services/{}/links", rows[0]["id"].as_str().unwrap());
    for (peer, local) in [("127.0.0.1:51001", true), ("192.0.2.1:51002", false)] {
        let request = Request::post(&route)
            .extension(ConnectInfo(peer.parse::<SocketAddr>().unwrap()))
            .header("host", "pi-argonauts.local:51003")
            .header("origin", "http://pi-argonauts.local:51003")
            .header("content-type", "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let response = app.clone().oneshot(request).await.unwrap();
        assert_eq!(response.status(), 200);
        let result: Value = serde_json::from_slice(&to_bytes(response.into_body(), 65536).await.unwrap()).unwrap();
        assert_eq!(result["localBrowser"], local);
        assert_eq!(result["localIps"], json!([]));
        assert_eq!(result["urls"], service["urls"]);
    }
}

#[tokio::test]
async fn dynamic_urls_are_returned_only_on_demand_and_are_never_saved() {
    let dir = common::TempDir::new("service urls");
    let mut config = common::config(dir.path());
    config.proxy = Some("HTTP://127.0.0.1:51003".into());
    let app = pi_argonauts::app(&config);
    let mut service = definition(&dir);
    service["useProxy"] = json!(true);
    service["urlMode"] = json!("output");
    service["startCommand"] = json!("links.cmd");
    fs::write(dir.path().join("links.cmd"), "@echo off\r\necho Open http://localhost:1234/sign-in/#private-test\r\necho https://example.invalid/a 1>&2\r\necho https://example.invalid/a\r\n").unwrap();
    request(&app, "POST", "", service.clone(), 200).await;
    let route = format!("/{}", list(&app).await[0]["id"].as_str().unwrap());
    let links = format!("{route}/links");
    request(&app, "POST", &format!("{route}/start"), json!({}), 200).await;
    let view = list(&app).await;
    assert_eq!(view[0]["canOpen"], true);
    assert!(!view.to_string().contains("private-test"));
    let opened = request(&app, "POST", &links, json!({}), 200).await;
    let urls = opened["urls"].as_array().unwrap();
    assert_eq!(urls.len(), 2);
    assert!(urls.contains(&json!("http://localhost:1234/sign-in/#private-test")));
    assert!(urls.contains(&json!("https://example.invalid/a")));
    drop(app);
    let app = pi_argonauts::app(&config);
    assert_eq!(list(&app).await[0]["canOpen"], false);
    service["urlMode"] = json!("command");
    service["urlCommand"] = json!("links.cmd");
    service["urlPattern"] = json!(r"Open (https?://\S+)");
    request(&app, "PUT", &route, service.clone(), 200).await;
    let opened = request(&app, "POST", &links, json!({}), 200).await;
    assert_eq!(opened["urls"], json!(["http://localhost:1234/sign-in/#private-test"]));
    // Command completion and the last process leaving its Job are separate events.
    tokio::time::timeout(Duration::from_secs(5), async {
        while list(&app).await[0]["managed"] != false {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("link command left a process behind");
    service["urlPattern"] = json!("(");
    request(&app, "PUT", &route, service.clone(), 400).await;
    service["urlMode"] = json!("fixed");
    service["urls"] = json!(["javascript:void(0)"]);
    request(&app, "PUT", &route, service.clone(), 400).await;
    service["urls"] = json!(["http://localhost:1234/", "https://example.invalid/"]);
    request(&app, "PUT", &route, service.clone(), 200).await;
    assert_eq!(
        request(&app, "POST", &links, json!({}), 200).await["urls"],
        service["urls"]
    );
}

#[tokio::test]
async fn link_commands_can_start_a_tree_and_natural_exit_does_not_release_other_services() {
    let dir = common::TempDir::new("independent services");
    let app = pi_argonauts::app(&common::config(dir.path()));
    fs::write(dir.path().join("wait.cjs"), "const fs=require('fs');const id=process.argv[2];fs.writeFileSync(id,'');setInterval(()=>{if(!fs.existsSync(id))process.exit(0)},30)").unwrap();
    let mut first = definition(&dir);
    first["startCommand"] = json!("node wait.cjs first");
    let mut second = definition(&dir);
    second["name"] = json!("link");
    second["urlMode"] = json!("command");
    second["urlCommand"] = json!("start \"\" /b node wait.cjs second & echo http://localhost:1234/");
    request(&app, "POST", "", first, 200).await;
    request(&app, "POST", "", second, 200).await;
    let rows = list(&app).await;
    let first = rows[0]["id"].as_str().unwrap();
    let second = rows[1]["id"].as_str().unwrap();
    request(&app, "POST", &format!("/{first}/start"), json!({}), 200).await;
    request(&app, "POST", &format!("/{second}/links"), json!({}), 200).await;
    let rows = list(&app).await;
    assert_eq!(rows[0]["managed"], true);
    assert_eq!(rows[1]["managed"], true);
    tokio::time::timeout(Duration::from_secs(5), async {
        while !dir.path().join("first").is_file() || !dir.path().join("second").is_file() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        fs::remove_file(dir.path().join("first")).unwrap();
        while list(&app).await[0]["managed"] != false {
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(list(&app).await[1]["managed"], true);
    request(
        &app,
        "POST",
        &format!("/{second}/stop"),
        json!({"confirmUnmanaged":false}),
        200,
    )
    .await;
    assert_eq!(list(&app).await[1]["managed"], false);
}
