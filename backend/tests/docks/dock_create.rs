//! 新建 Dock 的公开 HTTP interface。
//!
//! 期望值来自真实文件系统与真实 Git 命令：创建目录、初始化仓库与登记列表都必须能在测试进程之外
//! 直接观察到，不能只相信响应文字。

#[path = "../common/mod.rs"]
mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use common::{HttpResponse, TempDir, TestServer, get_over_tcp, post_json_over_tcp};
use serde_json::{Value, json};

fn config_with_creation(directory: &Path, parent: Option<&Path>) -> pi_argonauts::Config {
    let mut config = common::config(directory);
    config.docks.create_parent_directory = parent.map(Path::to_path_buf);
    config
}

fn docks_of(response: &HttpResponse) -> Vec<PathBuf> {
    assert_eq!(response.status, 200, "列表读取应成功：{}", response.body);
    let body: Value = serde_json::from_str(&response.body).expect("列表响应必须是 JSON");
    body["docks"]
        .as_array()
        .expect("docks 必须是数组")
        .iter()
        .map(|entry| PathBuf::from(entry["path"].as_str().expect("登记项必须有 path")))
        .collect()
}

fn assert_rejected(response: &HttpResponse, status: u16, code: &str) {
    assert_eq!(
        response.status, status,
        "拒绝状态码不符合预期：{}",
        response.body
    );
    let body: Value = serde_json::from_str(&response.body).expect("拒绝响应必须是 JSON");
    assert_eq!(body["code"], json!(code), "拒绝类别不符合预期：{body}");
    assert!(
        body["message"]
            .as_str()
            .is_some_and(|message| !message.is_empty()),
        "拒绝必须给出可读说明：{body}"
    );
}

#[tokio::test]
async fn listing_reports_creation_availability_and_explicit_parent() {
    let dir = TempDir::new("dock create availability");
    let parent = dir.path().join("bot-playground");
    fs::create_dir_all(&parent).expect("创建配置的父目录");
    let config = config_with_creation(dir.path(), Some(&parent));
    let server = TestServer::start(&config).await;

    let response = get_over_tcp(server.addr(), "/api/docks").await;
    assert_eq!(response.status, 200, "列表读取应成功：{}", response.body);
    let body: Value = serde_json::from_str(&response.body).expect("列表响应必须是 JSON");
    assert_eq!(body["creation"]["available"], json!(true));
    assert_eq!(
        body["creation"]["parentDirectory"],
        json!(parent.to_string_lossy()),
        "页面应能显示实际配置的创建父目录"
    );

    let unconfigured = TempDir::new("dock create unconfigured");
    let config = config_with_creation(unconfigured.path(), None);
    let server = TestServer::start(&config).await;
    let response = get_over_tcp(server.addr(), "/api/docks").await;
    assert_eq!(response.status, 200, "列表读取应成功：{}", response.body);
    let body: Value = serde_json::from_str(&response.body).expect("列表响应必须是 JSON");
    assert_eq!(
        body["creation"]["available"],
        json!(false),
        "未显式配置父目录时新增必须不可用"
    );
}

#[tokio::test]
async fn unresolved_dock_parent_disables_creation_until_reconfigured() {
    let dir = TempDir::new("dock create unresolved parent");
    let root = dir.path();
    let parent = root.join("private-parent");
    fs::create_dir(&parent).unwrap();
    let load = |value: &str| {
        let mut config = config_with_creation(root, None);
        config.agent_host = common::tui(Path::new(env!("CARGO_BIN_EXE_herdr-fixture")));
        config.docks.create_parent_directory = Some("${core.roots.dock_parent}/private-parent".into());
        common::load_local_config(config, root, &format!("core.roots.dock_parent = '{value}'"))
    };
    let request = json!({ "id": "created-dock", "name": "project" }).to_string();
    let server = TestServer::start(&load("/*unset*/")).await;
    let response = get_over_tcp(server.addr(), "/api/docks").await;
    assert!(docks_of(&response).is_empty());
    let body: Value = serde_json::from_str(&response.body).unwrap();
    assert_eq!(body["creation"]["available"], false);
    assert!(body["creation"]["reason"].as_str().unwrap().contains("core.roots.dock_parent"));

    let response = post_json_over_tcp(server.addr(), "/api/docks/create", &request).await;
    assert_rejected(&response, 400, "create-parent-not-configured");
    let body: Value = serde_json::from_str(&response.body).unwrap();
    let message = body["message"].as_str().unwrap();
    assert!(message.contains("docks.create_parent_directory") && message.contains("core.roots.dock_parent"), "{message}");
    assert!(!response.body.contains("private-parent"));
    assert!(!parent.join("project").exists());
    assert!(!root.join("project").exists());
    drop(server);

    let server = TestServer::start(&load(".")).await;
    let response = post_json_over_tcp(server.addr(), "/api/docks/create", &request).await;
    let docks = docks_of(&response);
    assert_eq!(docks.len(), 1);
    assert!(common::same_path(&docks[0], &parent.join("project")));
    assert!(parent.join("project/.git").is_dir());
}

#[tokio::test]
async fn creation_refuses_missing_configuration_invalid_names_existing_target_and_missing_parent() {
    let unconfigured = TempDir::new("dock create no config");
    let parent = unconfigured.path().join("parent");
    fs::create_dir_all(&parent).expect("创建父目录");
    let config = config_with_creation(unconfigured.path(), None);
    let server = TestServer::start(&config).await;
    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks/create",
            &json!({ "id": "created-dock", "name": "anything" }).to_string(),
        )
        .await,
        400,
        "create-parent-not-configured",
    );
    assert!(
        fs::read_dir(&parent).expect("读取父目录").next().is_none(),
        "未配置时不能创建任何目录"
    );
    drop(server);

    let dir = TempDir::new("dock create boundaries");
    let parent = dir.path().join("bot-playground");
    fs::create_dir_all(&parent).expect("创建配置的父目录");
    let config = config_with_creation(dir.path(), Some(&parent));
    let server = TestServer::start(&config).await;

    for group in ["", " whitespace", "trailing\t"] {
        let input = json!({"id":"bad-group", "name":"unused", "newGroup":{"name":group}});
        let response = post_json_over_tcp(server.addr(), "/api/docks/create", &input.to_string()).await;
        assert_rejected(&response, 400, "group-invalid");
        assert!(!parent.join("unused").exists());
        assert_eq!(common::dock_snapshot(&config.data_directory), json!([]));
    }
    for input in [
        json!({"id":"bad-request", "name":"unused", "group":"old"}),
        json!({"id":"bad-request", "name":"unused", "groupId":null, "newGroup":{"name":"conflict"}}),
        json!({"id":"bad-request", "name":"unused", "newGroup":{"name":"invalid", "style":null}}),
    ] {
        let response = post_json_over_tcp(server.addr(), "/api/docks/create", &input.to_string()).await;
        assert_rejected(&response, 400, "invalid-request");
    }
    for name in ["", "a/b", "a\\b", "..", "CON", "trailing."] {
        let response = post_json_over_tcp(
            server.addr(),
            "/api/docks/create",
            &json!({ "id": "created-dock", "name": name }).to_string(),
        )
        .await;
        let expected_code = if name.is_empty() {
            "name-required"
        } else {
            "invalid-name"
        };
        assert_rejected(&response, 400, expected_code);
    }
    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks/create",
            &json!({ "id": "created-dock", "name": "sneaky", "path": "C:\\outside" }).to_string(),
        )
        .await,
        400,
        "invalid-request",
    );
    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks/create?path=C%3A%5Coutside",
            &json!({ "id": "created-dock", "name": "sneaky" }).to_string(),
        )
        .await,
        400,
        "unexpected-parameters",
    );
    assert!(
        fs::read_dir(&parent).expect("读取父目录").next().is_none(),
        "非法名称或请求面不能留下任何目录"
    );

    let first = post_json_over_tcp(
        server.addr(),
        "/api/docks/create",
        &json!({ "id": "created-dock", "name": "taken" }).to_string(),
    )
    .await;
    assert_eq!(first.status, 200, "首次创建应成功：{}", first.body);
    let duplicate = post_json_over_tcp(
        server.addr(),
        "/api/docks/create",
        &json!({ "id": "another-dock", "name": "taken" }).to_string(),
    )
    .await;
    assert_rejected(&duplicate, 409, "name-already-exists");
    assert_eq!(
        fs::read_dir(&parent)
            .expect("读取父目录")
            .filter_map(Result::ok)
            .filter(|entry| entry.file_name() == "taken")
            .count(),
        1,
        "同名目录已存在时不能创建第二份或覆盖"
    );
    drop(server);

    let missing = TempDir::new("dock create missing parent");
    let missing_parent = missing.path().join("does-not-exist");
    let config = config_with_creation(missing.path(), Some(&missing_parent));
    let server = TestServer::start(&config).await;
    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks/create",
            &json!({ "id": "created-dock", "name": "project" }).to_string(),
        )
        .await,
        400,
        "create-parent-not-found",
    );
    assert!(!missing_parent.exists(), "创建父目录缺失时不能自动创建它");
}

#[tokio::test]
async fn registration_failure_keeps_created_directory_and_git_initialization() {
    let dir = TempDir::new("dock create registration failure");
    let parent = dir.path().join("bot-playground");
    fs::create_dir_all(&parent).expect("创建配置的父目录");
    let config = config_with_creation(dir.path(), Some(&parent));
    let server = TestServer::start(&config).await;
    common::runtime_connection(&config.data_directory).execute_batch(
        "CREATE TRIGGER block_registration BEFORE INSERT ON docks
         BEGIN SELECT RAISE(ABORT, 'blocked dock creation'); END;",
    ).unwrap();

    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks/create",
        &json!({ "id": "created-dock", "name": "kept-project", "newGroup": {"name":"Team"} }).to_string(),
    )
    .await;

    assert_rejected(&response, 500, "dock-registration-failed");
    let body: Value = serde_json::from_str(&response.body).expect("失败响应必须是 JSON");
    let message = body["message"].as_str().expect("失败必须有说明");
    let created = parent.join("kept-project");
    assert!(
        message.contains(&created.to_string_lossy().to_string()),
        "失败说明必须给出完整保留路径：{message}"
    );
    assert_eq!(common::dock_snapshot(&config.data_directory), json!([]));
    let listed = get_over_tcp(server.addr(), "/api/docks").await;
    assert_eq!(listed.status, 200, "{}", listed.body);
    let registry: Value = serde_json::from_str(&listed.body).unwrap();
    assert_eq!(registry["groups"], json!([]));
    assert_eq!(registry["groupOrder"], json!([null]));
    assert!(created.is_dir(), "登记失败不能撤销已经创建的目录");
    assert!(
        created.join(".git").is_dir(),
        "登记失败不能撤销已经完成的 git init"
    );
}

#[tokio::test]
async fn created_dock_joins_the_end_of_its_group_before_ungrouped_docks() {
    let dir = TempDir::new("dock grouped creation");
    let config = config_with_creation(dir.path(), Some(dir.path()));
    let server = TestServer::start(&config).await;
    let first = json!({"id":"first", "name":"first", "newGroup":{"name":"Team", "style":"corners"}});
    let response = post_json_over_tcp(server.addr(), "/api/docks/create", &first.to_string()).await;
    assert_eq!(response.status, 200, "{}", response.body);
    let initial: Value = serde_json::from_str(&response.body).unwrap();
    let team = initial["groups"][0]["id"].as_str().unwrap();
    assert_eq!(initial["groups"], json!([{"id":team, "name":"Team", "style":"corners"}]));
    assert_eq!(initial["docks"][0]["groupId"], team);
    for id in ["other", "last"] {
        let path = dir.path().join(id);
        fs::create_dir(&path).unwrap();
        let mut input = json!({"id":id, "path":path});
        if id == "other" { input["newGroup"] = json!({"name":"Other"}); }
        let response = post_json_over_tcp(server.addr(), "/api/docks", &input.to_string()).await;
        assert_eq!(response.status, 200, "{}", response.body);
    }
    let input = json!({"id":"created", "name":"new-project", "groupId":team});
    let response = post_json_over_tcp(server.addr(), "/api/docks/create", &input.to_string()).await;
    let paths = docks_of(&response);
    let expected = ["first", "new-project", "other", "last"].map(|name| dir.path().join(name));
    assert_eq!(paths.len(), expected.len());
    for (actual, expected) in paths.iter().zip(expected) {
        assert!(common::same_path(actual, &expected), "{actual:?} != {expected:?}");
    }
    let body: Value = serde_json::from_str(&response.body).unwrap();
    assert_eq!(body["docks"][1]["groupId"], team);
    assert_eq!(body["groupOrder"], json!([team, body["docks"][2]["groupId"], null]));
    let listed = get_over_tcp(server.addr(), "/api/docks").await;
    assert_eq!(serde_json::from_str::<Value>(&listed.body).unwrap(), body);
    assert_eq!(common::dock_snapshot(&config.data_directory), body["docks"]);
}

#[tokio::test]
async fn creates_dock_directory_initializes_git_and_registers_it() {
    let dir = TempDir::new("dock create success");
    let parent = dir.path().join("bot-playground");
    fs::create_dir_all(&parent).expect("创建配置的父目录");
    let config = config_with_creation(dir.path(), Some(&parent));
    let server = TestServer::start(&config).await;

    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks/create",
        &json!({ "id": "created-dock", "name": "new-project" }).to_string(),
    )
    .await;

    assert_eq!(response.status, 200, "新建 Dock 应成功：{}", response.body);
    let created = parent.join("new-project");
    assert!(created.is_dir(), "必须在配置父目录下创建直接子目录");
    assert!(created.join(".git").is_dir(), "创建后必须执行 git init");
    let listed = docks_of(&response);
    assert_eq!(listed.len(), 1, "成功响应必须包含当前完整登记列表");
    assert_eq!(
        fs::canonicalize(&listed[0]).expect("登记路径必须真实存在"),
        fs::canonicalize(&created).expect("新目录必须存在"),
        "成功响应必须包含新登记目录"
    );

    assert_eq!(
        common::dock_snapshot(&config.data_directory)[0]["path"],
        json!(created.to_string_lossy()),
        "登记必须在返回成功前持久化"
    );

    let git = Command::new("git")
        .args(["-C"])
        .arg(&created)
        .args(["rev-parse", "--is-inside-work-tree"])
        .output()
        .expect("必须能运行 git");
    assert!(git.status.success(), "git rev-parse 失败：{git:?}");
    assert_eq!(String::from_utf8_lossy(&git.stdout).trim(), "true");
}
