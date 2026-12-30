//! Dock 登记列表的公开 HTTP interface（S2）。
//!
//! 通过真实 HTTP 请求登记、校验路径与列出，再用独立创建的目录和数据库里的登记项核对结果。

#[path = "../common/mod.rs"]
mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};

use common::{HttpResponse, TempDir, TestServer, get_over_tcp, post_json_over_tcp};
use serde_json::{Value, json};

/// 响应里的登记路径（按出现顺序）。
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

/// 期望值是独立创建的真实目录：路径比较先各自 canonicalize，避免大小写与分隔符差异。
fn assert_same_directories(actual: &[PathBuf], expected: &[PathBuf]) {
    let canonical = |paths: &[PathBuf]| {
        paths
            .iter()
            .map(|path| fs::canonicalize(path).expect("被比较的目录必须真实存在"))
            .collect::<Vec<_>>()
    };
    assert_eq!(canonical(actual), canonical(expected));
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
async fn registers_an_existing_directory_and_rejects_ineligible_paths() {
    let dir = TempDir::new("dock register");
    let dock = dir.path().join("project");
    fs::create_dir_all(&dock).expect("创建待登记目录");
    fs::write(dock.join("note.txt"), "hello").expect("写入目录内容");
    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;

    let old_request = json!({"id": "old", "path": dock}).to_string();
    assert_eq!(post_json_over_tcp(server.addr(), "/api/zones", &old_request).await.status, 404);

    assert_eq!(
        docks_of(&get_over_tcp(server.addr(), "/api/docks").await),
        Vec::<PathBuf>::new()
    );

    // 登记一个真实存在的普通目录。
    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks",
        &json!({ "id": dock, "path": dock }).to_string(),
    )
    .await;
    assert_eq!(response.status, 200, "登记应成功：{}", response.body);
    assert_same_directories(&docks_of(&response), &[dock.clone()]);

    let persisted = common::dock_snapshot(&config.data_directory);
    assert_eq!(persisted.as_array().unwrap().len(), 1);
    assert_eq!(persisted[0]["id"], json!(dock));
    assert_same_directories(
        &[PathBuf::from(persisted[0]["path"].as_str().unwrap())],
        std::slice::from_ref(&dock),
    );

    // 第二个独立调用者（另一条 TCP 连接）读取同一份列表。
    assert_same_directories(
        &docks_of(&get_over_tcp(server.addr(), "/api/docks").await),
        &[dock.clone()],
    );

    // 同一个 ID 即使换一个目录也明确拒绝，不产生第二项。
    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks",
            &json!({ "id": dock, "path": dir.path() }).to_string(),
        )
        .await,
        409,
        "already-registered",
    );

    // 非法输入逐类明确失败。
    assert_rejected(
        &post_json_over_tcp(server.addr(), "/api/docks", &json!({"id":"", "path":dock}).to_string()).await,
        400,
        "dock-id-required",
    );
    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks",
            &json!({ "id": dir.path().join("missing"), "path": dir.path().join("missing") }).to_string(),
        )
        .await,
        400,
        "path-not-found",
    );

    let file = dir.path().join("plain.txt");
    fs::write(&file, "not a directory").expect("创建普通文件");
    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks",
            &json!({ "id": file, "path": file }).to_string(),
        )
        .await,
        400,
        "not-a-directory",
    );

    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks",
            &json!({ "id": "relative/project", "path": "relative/project" }).to_string(),
        )
        .await,
        400,
        "path-not-absolute",
    );

    assert_rejected(
        &post_json_over_tcp(
            server.addr(),
            "/api/docks",
            &json!({ "id": "blank-path", "path": "   " }).to_string(),
        )
        .await,
        400,
        "path-required",
    );

    // 所有拒绝都没有改变已持久化的列表。
    assert_same_directories(
        &docks_of(&get_over_tcp(server.addr(), "/api/docks").await),
        &[dock.clone()],
    );
}

#[tokio::test]
async fn register_and_rebind_report_the_owner_of_an_occupied_directory_even_through_aliases() {
    let dir = TempDir::new("dock directory aliases");
    let project = dir.path().join("project");
    let other = dir.path().join("other");
    let alias = dir.path().join("alias");
    fs::create_dir(&project).unwrap();
    fs::create_dir(&other).unwrap();
    #[cfg(windows)]
    assert!(Command::new("cmd").args(["/C", "mklink", "/J"])
        .arg(&alias).arg(&project).status().unwrap().success());
    #[cfg(unix)]
    std::os::unix::fs::symlink(&project, &alias).unwrap();

    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;
    for (id, path) in [("team/project", &project), ("other", &other)] {
        let input = json!({"id":id, "path":path}).to_string();
        let response = post_json_over_tcp(server.addr(), "/api/docks", &input).await;
        assert_eq!(response.status, 200, "{}", response.body);
    }
    let before = common::dock_snapshot(&config.data_directory);
    for (method, id, path, code) in [
        ("POST", "team/project", &project, "already-registered"),
        ("POST", "second-id", &project, "directory-already-registered"),
        ("POST", "second-id", &alias, "directory-already-registered"),
        ("PUT", "other", &project, "directory-already-registered"),
        ("PUT", "other", &alias, "directory-already-registered"),
    ] {
        let input = json!({"id":id, "path":path}).to_string();
        let response = common::request_json_over_tcp(server.addr(), method, "/api/docks", Some(&input)).await;
        assert_rejected(&response, 409, code);
        let error: Value = serde_json::from_str(&response.body).unwrap();
        assert_eq!(error["existingId"], "team/project");
        assert_eq!(common::dock_snapshot(&config.data_directory), before);
    }
    assert_same_directories(&docks_of(&get_over_tcp(server.addr(), "/api/docks").await), &[project, other]);
}

async fn assert_group_change(server: &TestServer, method: &str, route: &str, input: Value, expected: &[(&str, Option<&str>)]) {
    let response = common::request_json_over_tcp(server.addr(), method, route, Some(&input.to_string())).await;
    assert_eq!(response.status, 200, "{input}: {}", response.body);
    let result: Value = serde_json::from_str(&response.body).unwrap();
    assert!(result["creation"]["available"].is_boolean());
    let entries = result["docks"].as_array().unwrap();
    assert_eq!(entries.len(), expected.len(), "{result}");
    for (entry, &(id, group)) in entries.iter().zip(expected) {
        assert_eq!(entry["id"], id, "{result}");
        assert_eq!(entry.get("group").map(|value| value.as_str().unwrap()), group, "{result}");
    }
    let listed = get_over_tcp(server.addr(), "/api/docks").await;
    assert_eq!(serde_json::from_str::<Value>(&listed.body).unwrap(), result);
}

#[tokio::test]
async fn groups_append_in_user_order_and_only_changed_members_move() {
    let dir = TempDir::new("dock manual groups");
    for id in ["a", "b", "c", "loose"] { fs::create_dir(dir.path().join(id)).unwrap(); }
    let config = common::config(dir.path());
    common::seed_docks(&config.data_directory, json!([{"id":"loose", "path":dir.path().join("loose")} ]));
    let server = TestServer::start(&config).await;
    let loose = ("loose", None);
    let a = ("a", Some("release"));
    let b = ("b", Some("Release"));
    let c = ("c", Some("release"));
    let register = |(id, group): (&str, Option<&str>)| json!({"id":id, "path":dir.path().join(id), "group":group});
    assert_group_change(&server, "POST", "/api/docks", register(a), &[a, loose]).await;
    assert_group_change(&server, "POST", "/api/docks", register(b), &[a, b, loose]).await;
    assert_group_change(&server, "POST", "/api/docks", register(c), &[a, c, b, loose]).await;

    let group = "/api/docks/group";
    assert_group_change(&server, "PUT", group, json!({"id":"a", "group":"release"}), &[a, c, b, loose]).await;
    let moved = ("a", Some("Release"));
    assert_group_change(&server, "PUT", group, json!({"id":"a", "group":"Release"}), &[c, b, moved, loose]).await;
    let new = ("c", Some("new group"));
    assert_group_change(&server, "PUT", group, json!({"id":"c", "group":"new group"}), &[b, moved, new, loose]).await;
    assert_group_change(&server, "PUT", group, json!({"id":"a", "group":null}), &[b, new, loose, ("a", None)]).await;
    assert_group_change(&server, "DELETE", "/api/docks", json!({"id":"b"}), &[new, loose, ("a", None)]).await;
    assert_group_change(&server, "POST", "/api/docks", json!({"id":"b", "path":dir.path().join("b")}),
        &[new, loose, ("a", None), ("b", None)]).await;
    let stored = common::dock_snapshot(&config.data_directory);
    assert_eq!(stored[0]["group"], "new group");
    assert!(stored.as_array().unwrap()[1..].iter().all(|entry| entry.get("group").is_none()));
    drop(server);
    let restarted = TestServer::start(&config).await;
    let list = get_over_tcp(restarted.addr(), "/api/docks").await;
    assert_eq!(serde_json::from_str::<Value>(&list.body).unwrap()["docks"], stored);
}

#[tokio::test]
async fn order_moves_one_member_and_rejects_split_groups_without_partial_writes() {
    let dir = TempDir::new("dock atomic group moves");
    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;
    let a = ("a", Some("A"));
    let b = ("b", Some("A"));
    let c = ("c", Some("C"));
    let d = ("d", None);
    for (id, group) in [a, b, c, d] {
        let path = dir.path().join(id);
        fs::create_dir(&path).unwrap();
        let response = post_json_over_tcp(server.addr(), "/api/docks", &json!({"id":id, "path":path, "group":group}).to_string()).await;
        assert_eq!(response.status, 200, "{}", response.body);
    }
    let before = common::dock_snapshot(&config.data_directory);
    let order = "/api/docks/order";
    let group = "/api/docks/group";
    let ids = ["a", "b", "c", "d"];
    for (route, input, status, code) in [
        (group, json!({"id":"a"}), 400, "invalid-request"),
        (group, json!({"id":"a", "group":1}), 400, "invalid-request"),
        (group, json!({"id":"a", "group":""}), 400, "group-invalid"),
        (group, json!({"id":"a", "group":" leading"}), 400, "group-invalid"),
        (group, json!({"id":"unknown", "group":null}), 404, "not-registered"),
        (order, json!({"ids":["a","c","b","d"]}), 409, "invalid-dock-order"),
        (order, json!({"ids":["a","b","d","c"]}), 409, "invalid-dock-order"),
        (order, json!({"ids":ids, "move":{"id":"a", "group":"C"}}), 409, "invalid-dock-order"),
        (order, json!({"ids":ids, "move":{"id":"a", "group":null}}), 409, "invalid-dock-order"),
        (order, json!({"ids":["a","c","c","d"], "move":{"id":"a", "group":"C"}}), 409, "invalid-dock-order"),
        (order, json!({"ids":ids, "move":{"id":"unknown", "group":"C"}}), 404, "not-registered"),
        (order, json!({"ids":ids, "move":{"id":"b", "group":"trailing "}}), 400, "group-invalid"),
        (order, json!({"ids":ids, "move":{"id":"b"}}), 400, "invalid-request"),
        (order, json!({"ids":ids, "move":null}), 400, "invalid-request"),
        (order, json!({"ids":ids, "move":[{"id":"b", "group":"C"}, {"id":"c", "group":"A"}]}), 400, "invalid-request"),
    ] {
        let response = common::request_json_over_tcp(server.addr(), "PUT", route, Some(&input.to_string())).await;
        assert_rejected(&response, status, code);
        assert_eq!(common::dock_snapshot(&config.data_directory), before, "{input}");
    }
    let rejected = json!({"id":"extra", "path":dir.path(), "group":" "});
    assert_rejected(&post_json_over_tcp(server.addr(), "/api/docks", &rejected.to_string()).await, 400, "group-invalid");
    assert_eq!(common::dock_snapshot(&config.data_directory), before);

    assert_group_change(&server, "PUT", order, json!({"ids":["c","b","a","d"]}), &[c, b, a, d]).await;
    let movement = json!({"ids":["a","c","b","d"], "move":{"id":"a", "group":"C"}});
    assert_group_change(&server, "PUT", order, movement, &[("a", Some("C")), c, b, d]).await;
    let ungroup = json!({"ids":["b","c","a","d"], "move":{"id":"a", "group":null}});
    assert_group_change(&server, "PUT", order, ungroup, &[b, c, ("a", None), d]).await;
}

#[tokio::test]
async fn reorder_rolls_back_after_multiple_writes_and_skips_unchanged_docks() {
    let dir = TempDir::new("dock transactional reorder");
    let config = common::config(dir.path());
    let before = json!([
        {"id":"a", "path":dir.path().join("a"), "group":"A"},
        {"id":"b", "path":dir.path().join("b"), "group":"B", "sourceDockId":"a"},
        {"id":"fixed", "path":dir.path().join("fixed")},
    ]);
    common::seed_docks(&config.data_directory, before.clone());
    let server = TestServer::start(&config).await;
    let db = common::runtime_connection(&config.data_directory);
    // 两项都已移动后才失败。RAISE(FAIL) 本身不会回滚已写入的行。
    db.execute_batch(
        "CREATE TRIGGER fail_reorder AFTER UPDATE OF position ON docks
         WHEN (SELECT position FROM docks WHERE id = 'a') = 1
          AND (SELECT position FROM docks WHERE id = 'b') = 0
         BEGIN SELECT RAISE(FAIL, 'interrupted reorder'); END;
         CREATE TRIGGER protect_update BEFORE UPDATE ON docks WHEN OLD.id = 'fixed'
         BEGIN SELECT RAISE(ABORT, 'updated unchanged dock'); END;
         CREATE TRIGGER protect_delete BEFORE DELETE ON docks WHEN OLD.id = 'fixed'
         BEGIN SELECT RAISE(ABORT, 'deleted unchanged dock'); END;
         CREATE TRIGGER protect_insert BEFORE INSERT ON docks WHEN NEW.id = 'fixed'
         BEGIN SELECT RAISE(ABORT, 'replaced unchanged dock'); END;",
    ).unwrap();
    let order = json!({"ids":["b","a","fixed"], "move":{"id":"a", "group":"B"}});
    let response = common::request_json_over_tcp(
        server.addr(), "PUT", "/api/docks/order", Some(&order.to_string()),
    ).await;
    assert_rejected(&response, 500, "registry-write-failed");
    assert_eq!(common::dock_snapshot(&config.data_directory), before);
    let listed = get_over_tcp(server.addr(), "/api/docks").await;
    assert_eq!(serde_json::from_str::<Value>(&listed.body).unwrap()["docks"], before);

    db.execute_batch("DROP TRIGGER fail_reorder").unwrap();
    assert_group_change(&server, "PUT", "/api/docks/order", order, &[
        ("b", Some("B")), ("a", Some("B")), ("fixed", None),
    ]).await;
    let stored = common::dock_snapshot(&config.data_directory);
    assert_eq!(stored[0], before[1]);
    assert_eq!(stored[1], json!({"id":"a", "path":dir.path().join("a"), "group":"B"}));
    assert_eq!(stored[2], before[2]);
}

#[tokio::test]
async fn ordering_requires_a_complete_permutation_of_the_current_dock_ids() {
    let dir = TempDir::new("dock invalid order");
    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;
    for id in ["alpha", "beta"] {
        let path = dir.path().join(id);
        fs::create_dir(&path).unwrap();
        let input = json!({"id":id, "path":path}).to_string();
        let response = post_json_over_tcp(server.addr(), "/api/docks", &input).await;
        assert_eq!(response.status, 200, "{}", response.body);
    }
    let before = common::dock_snapshot(&config.data_directory);
    for request in [
        json!({}),
        json!({"ids":"beta,alpha"}),
        json!({"ids":["beta", 1]}),
        json!({"ids":[]}),
        json!({"ids":["beta"]}),
        json!({"ids":["beta", "beta"]}),
        json!({"ids":["beta", "unknown"]}),
        json!({"ids":["beta", "alpha", "extra"]}),
    ] {
        let response = common::request_json_over_tcp(
            server.addr(), "PUT", "/api/docks/order", Some(&request.to_string()),
        ).await;
        assert!(!(200..300).contains(&response.status), "{request}: {}", response.body);
        let error: Value = serde_json::from_str(&response.body).unwrap();
        assert!(error["code"].is_string() && error["message"].is_string(), "{error}");
        assert_eq!(common::dock_snapshot(&config.data_directory), before, "{request}");
    }
    assert_same_directories(
        &docks_of(&get_over_tcp(server.addr(), "/api/docks").await),
        &[dir.path().join("alpha"), dir.path().join("beta")],
    );
}

/// 一个真实初始化的 Git 工作树根目录可以登记；普通目录登记不初始化 Git，也不扫描、聚合嵌套仓库。
#[tokio::test]
async fn registers_a_real_git_worktree_root_without_initializing_or_aggregating_repositories() {
    let dir = TempDir::new("dock git root");

    // 普通目录：登记之后不得凭空出现 .git。
    let plain = dir.path().join("plain");
    fs::create_dir_all(&plain).expect("创建普通目录");

    // 真实 Git 工作树根目录。
    let repository = dir.path().join("repository");
    fs::create_dir_all(&repository).expect("创建仓库目录");
    let initialized = Command::new("git")
        .args(["init", "--quiet"])
        .arg(&repository)
        .status()
        .expect("运行 git init");
    assert!(initialized.success(), "git init 必须成功");

    // 一个包含嵌套仓库的父目录：登记父目录只登记它自己，不聚合嵌套仓库。
    let parent = dir.path().join("parent");
    let nested = parent.join("nested");
    fs::create_dir_all(&nested).expect("创建嵌套仓库目录");
    let initialized = Command::new("git")
        .args(["init", "--quiet"])
        .arg(&nested)
        .status()
        .expect("运行 git init");
    assert!(initialized.success(), "嵌套 git init 必须成功");

    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;

    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks",
        &json!({ "id": plain, "path": plain }).to_string(),
    )
    .await;
    assert_eq!(response.status, 200, "普通目录应可登记：{}", response.body);
    assert!(!plain.join(".git").exists(), "登记普通目录不得初始化 Git");

    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks",
        &json!({ "id": repository, "path": repository }).to_string(),
    )
    .await;
    assert_eq!(
        response.status, 200,
        "真实 Git 工作树根目录应可登记：{}",
        response.body
    );

    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks",
        &json!({ "id": parent, "path": parent }).to_string(),
    )
    .await;
    assert_eq!(response.status, 200, "父目录应可登记：{}", response.body);
    assert_same_directories(&docks_of(&response), &[plain, repository, parent.clone()]);

    // 嵌套仓库没有被单独登记，也没有被当作第二个 Dock 聚合进来。
    let listed = docks_of(&get_over_tcp(server.addr(), "/api/docks").await);
    assert_eq!(listed.len(), 3, "登记列表只包含被明确登记的三个目录");
    let nested_canonical = fs::canonicalize(&nested).expect("嵌套仓库存在");
    assert!(
        !listed.iter().any(|path| fs::canonicalize(path)
            .map(|path| path == nested_canonical)
            .unwrap_or(false)),
        "嵌套仓库不得被自动登记"
    );
}

/// 取消登记只移除登记项，不删除目录或文件；目录已被外部删除时也仍可取消登记。
#[tokio::test]
async fn unregistering_keeps_every_directory_and_file_intact() {
    let dir = TempDir::new("dock unregister");
    let dock = dir.path().join("keep");
    let nested = dock.join("nested");
    fs::create_dir_all(&nested).expect("创建待登记目录");
    fs::write(dock.join("note.txt"), "keep this content").expect("写入文件");
    fs::write(nested.join("inner.txt"), "nested content").expect("写入嵌套文件");
    let before_note = fs::read(dock.join("note.txt")).expect("取消登记前读取文件");
    let before_inner = fs::read(nested.join("inner.txt")).expect("取消登记前读取嵌套文件");

    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;

    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks",
        &json!({ "id": dock, "path": dock }).to_string(),
    )
    .await;
    assert_eq!(response.status, 200, "登记应成功：{}", response.body);

    let response = common::request_json_over_tcp(server.addr(), "DELETE", "/api/docks", Some(&json!({ "id": dock }).to_string()))
    .await;
    assert_eq!(response.status, 200, "取消登记应成功：{}", response.body);
    assert_eq!(docks_of(&response), Vec::<PathBuf>::new());

    // 独立读取原来的目录与文件：取消登记没有删除、也没有改动任何内容。
    assert!(dock.is_dir(), "取消登记不得删除目录");
    assert_eq!(
        fs::read(dock.join("note.txt")).expect("原文件仍可读取"),
        before_note,
        "取消登记前后的文件内容必须逐字节相同"
    );
    assert_eq!(
        fs::read(nested.join("inner.txt")).expect("嵌套文件仍可读取"),
        before_inner,
        "取消登记前后的嵌套文件内容必须逐字节相同"
    );

    // 重复取消登记是明确拒绝，不是静默成功。
    assert_rejected(
        &common::request_json_over_tcp(server.addr(), "DELETE", "/api/docks", Some(&json!({ "id": dock }).to_string()))
        .await,
        404,
        "not-registered",
    );

    // 目录在登记后被外部删除：取消登记仍然只处理登记项，不要求目录还存在。
    let vanished = dir.path().join("vanished");
    fs::create_dir_all(&vanished).expect("创建第二个目录");
    let response = post_json_over_tcp(
        server.addr(),
        "/api/docks",
        &json!({ "id": vanished, "path": vanished }).to_string(),
    )
    .await;
    assert_eq!(
        response.status, 200,
        "第二个目录应可登记：{}",
        response.body
    );
    fs::remove_dir(&vanished).expect("外部删除目录");
    let response = common::request_json_over_tcp(server.addr(), "DELETE", "/api/docks", Some(&json!({ "id": vanished }).to_string()))
    .await;
    assert_eq!(
        response.status, 200,
        "目录已不存在时仍应能取消登记：{}",
        response.body
    );
    assert_eq!(docks_of(&response), Vec::<PathBuf>::new());
}

/// 受测的真实交付进程：启动后从 stdout 取得它实际监听的端口。
struct Panel {
    child: Child,
    port: u16,
}

impl Panel {
    fn start(config_path: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_pi-argonauts"))
            .current_dir(common::repo_root())
            .arg("--config")
            .arg(config_path)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("启动 pi-argonauts 进程");

        let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        for source in [
            Box::new(child.stdout.take().expect("stdout")) as Box<dyn std::io::Read + Send>,
            Box::new(child.stderr.take().expect("stderr")) as Box<dyn std::io::Read + Send>,
        ] {
            let log = std::sync::Arc::clone(&log);
            std::thread::spawn(move || {
                let mut source = source;
                let mut buffer = [0_u8; 4096];
                loop {
                    match source.read(&mut buffer) {
                        Ok(0) | Err(_) => break,
                        Ok(read) => log
                            .lock()
                            .expect("读取日志")
                            .extend_from_slice(&buffer[..read]),
                    }
                }
            });
        }

        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        let port = loop {
            let text = String::from_utf8_lossy(&log.lock().expect("读取日志")).into_owned();
            if let Some(port) = text.lines().find_map(|line| {
                let rest = line.split("http://").nth(1)?;
                rest.trim_end_matches('/')
                    .rsplit(':')
                    .next()?
                    .parse::<u16>()
                    .ok()
            }) {
                break port;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "pi-argonauts 没有在 30 秒内打印监听端口：{text}"
            );
            std::thread::sleep(std::time::Duration::from_millis(25));
        };

        Self { child, port }
    }

    fn addr(&self) -> std::net::SocketAddr {
        std::net::SocketAddr::from(([127, 0, 0, 1], self.port))
    }
}

impl Drop for Panel {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// 写一份隔离真实进程的配置：回环临时端口、关闭 mDNS。
fn write_process_config(dir: &TempDir) -> PathBuf {
    let config_path = dir.path().join("pi-argonauts.toml");
    fs::write(
        &config_path,
        format!(
            "core.server.listen_addr = \"127.0.0.1:0\"\n\n\
             [mdns]\nenabled = false\n\n\
             [core.roots]\nproject = '{project}'\ndata = '.'\n\n\
             [tasks]\nmetadata_file = '{metadata}'\n",
            metadata = common::test_metadata_file().display(),
            project = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap().display(),
        ),
    )
    .expect("写临时配置");
    config_path
}

/// 两个独立调用者读取同一列表；真实进程重启后列表仍在（不以同页缓存或模拟重启作为证据）。
#[tokio::test]
async fn two_callers_share_the_registry_and_it_survives_a_real_process_restart() {
    let dir = TempDir::new("dock process restart");
    let dock = dir.path().join("shared-project");
    fs::create_dir_all(&dock).expect("创建待登记目录");
    fs::write(dock.join("note.txt"), "shared content").expect("写入目录内容");
    let config_path = write_process_config(&dir);

    // 第一个真实进程：登记后由两条独立 TCP 连接读取同一份列表。
    let first = Panel::start(&config_path);
    let response = post_json_over_tcp(
        first.addr(),
        "/api/docks",
        &json!({ "id": dock, "path": dock }).to_string(),
    )
    .await;
    assert_eq!(response.status, 200, "登记应成功：{}", response.body);
    let other = dir.path().join("second");
    fs::create_dir(&other).unwrap();
    let added = post_json_over_tcp(
        first.addr(), "/api/docks", &json!({"id":"second", "path":other}).to_string(),
    ).await;
    assert_same_directories(&docks_of(&added), &[dock.clone(), other.clone()]);
    let order = json!({"ids":["second", dock], "move":{"id":"second", "group":"shared"}}).to_string();
    let reordered = common::request_json_over_tcp(first.addr(), "PUT", "/api/docks/order", Some(&order)).await;
    assert!((200..300).contains(&reordered.status), "{}", reordered.body);
    let result: Value = serde_json::from_str(&reordered.body).unwrap();
    let previous: Value = serde_json::from_str(&added.body).unwrap();
    assert_eq!(result["creation"], previous["creation"]);
    assert_eq!(result["docks"][0]["id"], "second");
    assert_eq!(result["docks"][0]["group"], "shared");
    assert_eq!(result["docks"][1]["id"], json!(dock));
    let expected = [other, dock.clone()];
    for _ in 0..2 {
        let listed = get_over_tcp(first.addr(), "/api/docks").await;
        assert_same_directories(&docks_of(&listed), &expected);
        assert_eq!(serde_json::from_str::<Value>(&listed.body).unwrap(), result);
    }
    drop(first);

    // 同一个配置文件启动的第二个真实进程：登记顺序和绑定都来自磁盘。
    let restarted = Panel::start(&config_path);
    let listed = get_over_tcp(restarted.addr(), "/api/docks").await;
    assert_same_directories(&docks_of(&listed), &expected);
    assert_eq!(serde_json::from_str::<Value>(&listed.body).unwrap(), result);

    // 重启后的进程仍可取消登记，且取消后原目录与文件未受影响。
    let response = common::request_json_over_tcp(restarted.addr(), "DELETE", "/api/docks", Some(&json!({ "id": dock }).to_string()))
    .await;
    assert_eq!(response.status, 200, "取消登记应成功：{}", response.body);
    assert_eq!(
        fs::read_to_string(dock.join("note.txt")).expect("原文件仍可读"),
        "shared content"
    );
}

async fn assert_registry_error_across_restart(dir: &TempDir, code: &str, assert_intact: impl Fn()) {
    let dock = dir.path().join("candidate");
    fs::create_dir(&dock).unwrap();
    let config_path = write_process_config(dir);
    let panel = Panel::start(&config_path);
    let list = get_over_tcp(panel.addr(), "/api/docks").await;
    assert_rejected(&list, 500, code);
    let body: Value = serde_json::from_str(&list.body).unwrap();
    assert!(body.get("docks").is_none(), "读取失败不得伪装成空列表：{body}");

    let input = json!({"id": "candidate", "path": dock}).to_string();
    let response = post_json_over_tcp(panel.addr(), "/api/docks", &input).await;
    assert_rejected(&response, 500, code);
    assert_intact();
    drop(panel);

    let restarted = Panel::start(&config_path);
    assert_rejected(&get_over_tcp(restarted.addr(), "/api/docks").await, 500, code);
    assert_intact();
}

#[tokio::test]
async fn corrupt_registry_is_reported_and_never_overwritten() {
    let dir = TempDir::new("dock corrupt registry");
    let corrupt = json!([{"id":"broken", "path":dir.path(), "group":""}]);
    common::seed_docks(dir.path(), corrupt.clone());
    assert_registry_error_across_restart(&dir, "registry-corrupt", || {
        assert_eq!(common::dock_snapshot(dir.path()), corrupt);
    }).await;
}

#[tokio::test]
async fn unreadable_registry_is_reported_and_never_overwritten() {
    let dir = TempDir::new("dock unreadable registry");
    common::seed_docks(dir.path(), json!([{"id":"sentinel", "path":dir.path()}]));
    let db = common::runtime_connection(dir.path());
    // 查询能通过启动时的结构检查，读取第一条登记时才触发 SQLite 整数溢出。
    db.execute_batch(
        "ALTER TABLE docks RENAME TO saved_docks;
         CREATE VIEW docks AS
         SELECT id, path, source_dock_id, group_name, abs(-9223372036854775808) AS position
         FROM saved_docks;",
    ).unwrap();
    assert_registry_error_across_restart(&dir, "registry-unreadable", || {
        let path: String = db.query_row("SELECT path FROM saved_docks WHERE id = 'sentinel'", [], |row| row.get(0)).unwrap();
        assert_eq!(Path::new(&path), dir.path());
    }).await;
}

#[tokio::test]
async fn write_failure_is_reported_and_keeps_the_previous_registry() {
    let dir = TempDir::new("dock write failure");
    let first = dir.path().join("first");
    let second = dir.path().join("second");
    fs::create_dir_all(&first).expect("创建第一个目录");
    fs::create_dir_all(&second).expect("创建第二个目录");

    let config_path = write_process_config(&dir);
    let panel = Panel::start(&config_path);
    let response = post_json_over_tcp(
        panel.addr(),
        "/api/docks",
        &json!({ "id": first, "path": first }).to_string(),
    )
    .await;
    assert_eq!(response.status, 200, "第一次登记应成功：{}", response.body);
    let before = common::dock_snapshot(dir.path());
    common::runtime_connection(dir.path()).execute_batch(
        "CREATE TRIGGER block_registration BEFORE INSERT ON docks
         BEGIN SELECT RAISE(ABORT, 'blocked registration'); END;",
    ).unwrap();
    let response = post_json_over_tcp(
        panel.addr(),
        "/api/docks",
        &json!({ "id": second, "path": second }).to_string(),
    )
    .await;
    assert_rejected(&response, 500, "registry-write-failed");
    assert_eq!(common::dock_snapshot(dir.path()), before);
    let listed = docks_of(&get_over_tcp(panel.addr(), "/api/docks").await);
    assert_same_directories(&listed, &[first.clone()]);
    drop(panel);

    // 重启后读取到的仍是写入失败之前的列表。
    let restarted = Panel::start(&config_path);
    assert_same_directories(
        &docks_of(&get_over_tcp(restarted.addr(), "/api/docks").await),
        &[first],
    );
}
