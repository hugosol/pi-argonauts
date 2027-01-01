//! Dock 登记列表的公开 HTTP interface（S2）。
//!
//! 通过真实 HTTP 请求登记、校验路径与列出，再用独立创建的目录和数据库里的登记项核对结果。

#[path = "../common/mod.rs"]
mod common;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use common::process::Process;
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

const DOCKS: &str = "/api/docks";
const GROUPS: &str = "/api/docks/groups";
const GROUP_ORDER: &str = "/api/docks/groups/order";
const MEMBERSHIP: &str = "/api/docks/group";
const ORDER: &str = "/api/docks/order";

async fn registry(server: &TestServer) -> Value {
    let listed = get_over_tcp(server.addr(), DOCKS).await;
    assert_eq!(listed.status, 200, "{}", listed.body);
    serde_json::from_str(&listed.body).unwrap()
}

async fn change(server: &TestServer, method: &str, route: &str, input: Value) -> Value {
    let response = common::request_json_over_tcp(server.addr(), method, route, Some(&input.to_string())).await;
    assert_eq!(response.status, 200, "{input}: {}", response.body);
    let result: Value = serde_json::from_str(&response.body).unwrap();
    assert!(result["creation"]["available"].is_boolean());
    assert_eq!(registry(server).await, result, "{input}");
    result
}

fn assert_members(result: &Value, expected: &[(&str, Option<&str>)]) {
    let entries = result["docks"].as_array().unwrap();
    assert_eq!(entries.len(), expected.len(), "{result}");
    for (entry, &(id, group)) in entries.iter().zip(expected) {
        assert_eq!(entry["id"], id, "{result}");
        assert_eq!(entry.get("groupId"), Some(&json!(group)), "{result}");
        assert!(entry.get("group").is_none(), "{result}");
    }
}

async fn assert_group_change(server: &TestServer, method: &str, route: &str, input: Value, expected: &[(&str, Option<&str>)]) {
    assert_members(&change(server, method, route, input).await, expected);
}

fn group_id<'a>(snapshot: &'a Value, name: &str) -> &'a str {
    let group = snapshot["groups"].as_array().unwrap().iter().find(|group| group["name"] == name).unwrap();
    group["id"].as_str().filter(|id| !id.is_empty()).unwrap()
}

#[tokio::test]
async fn groups_append_in_user_order_and_only_changed_members_move() {
    let dir = TempDir::new("dock manual groups");
    for id in ["a", "b", "c", "loose"] { fs::create_dir(dir.path().join(id)).unwrap(); }
    let config = common::config(dir.path());
    common::seed_docks(&config.data_directory, json!([{"id":"loose", "path":dir.path().join("loose")} ]));
    let server = TestServer::start(&config).await;
    let loose = ("loose", None);
    let empty = change(&server, "POST", GROUPS, json!({"name":"release"})).await;
    let lower = group_id(&empty, "release");
    assert_eq!(empty["groups"], json!([{"id":lower, "name":"release", "style":"diamond"}]));
    assert_eq!(empty["groupOrder"], json!([lower, null]));
    assert_members(&empty, &[loose]);
    let a = ("a", Some(lower));
    let c = ("c", Some(lower));
    let register = |id: &str| json!({"id":id, "path":dir.path().join(id), "groupId":lower});
    assert_group_change(&server, "POST", DOCKS, register("a"), &[a, loose]).await;
    let other = change(&server, "POST", DOCKS, json!({
        "id":"b", "path":dir.path().join("b"), "newGroup":{"name":"Release"}
    })).await;
    let upper = group_id(&other, "Release");
    assert_ne!(lower, upper);
    let b = ("b", Some(upper));
    assert_members(&other, &[a, b, loose]);
    assert_group_change(&server, "POST", DOCKS, register("c"), &[a, c, b, loose]).await;
    let edited = change(&server, "PUT", GROUPS, json!({"id":lower, "name":"Ready", "style":"ring"})).await;
    assert_eq!(group_id(&edited, "Ready"), lower);
    assert_eq!(edited["groupOrder"], json!([lower, upper, null]));
    assert_members(&edited, &[a, c, b, loose]);
    assert_group_change(&server, "PUT", MEMBERSHIP, json!({"id":"a", "groupId":lower}), &[a, c, b, loose]).await;
    let moved = ("a", Some(upper));
    assert_group_change(&server, "PUT", MEMBERSHIP, json!({"id":"a", "groupId":upper}), &[c, b, moved, loose]).await;
    let inline = change(&server, "PUT", MEMBERSHIP, json!({"id":"c", "newGroup":{"name":"new group"}})).await;
    let new_id = group_id(&inline, "new group");
    let new = ("c", Some(new_id));
    assert_members(&inline, &[b, moved, new, loose]);
    assert_group_change(&server, "PUT", MEMBERSHIP, json!({"id":"a", "groupId":null}), &[b, new, loose, ("a", None)]).await;
    assert_group_change(&server, "DELETE", DOCKS, json!({"id":"b"}), &[new, loose, ("a", None)]).await;
    let result = change(&server, "POST", DOCKS, json!({"id":"b", "path":dir.path().join("b")})).await;
    assert_members(&result, &[new, loose, ("a", None), ("b", None)]);
    assert_eq!(result["groupOrder"], json!([lower, upper, new_id, null]));
    let groups = result["groups"].as_array().unwrap();
    assert_eq!(groups.len(), 3);
    assert!(groups.contains(&json!({"id":lower, "name":"Ready", "style":"ring"})));
    assert!(groups.contains(&json!({"id":upper, "name":"Release", "style":"chevron"})));
    assert!(groups.contains(&json!({"id":new_id, "name":"new group", "style":"diamond"})));
    assert_eq!(common::dock_snapshot(&config.data_directory), result["docks"]);
    drop(server);
    let restarted = TestServer::start(&config).await;
    assert_eq!(registry(&restarted).await, result);
}

#[tokio::test]
async fn group_order_includes_empty_groups_and_keeps_the_hidden_ungrouped_slot() {
    let dir = TempDir::new("dock group order");
    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;
    let first = change(&server, "POST", GROUPS, json!({"name":"First"})).await;
    let second = change(&server, "POST", GROUPS, json!({"name":"Second"})).await;
    let empty = change(&server, "POST", GROUPS, json!({"name":"Empty"})).await;
    let left = group_id(&first, "First");
    let right = group_id(&second, "Second");
    let spare = group_id(&empty, "Empty");
    let a = ("a", Some(left));
    let b = ("b", Some(left));
    let c = ("c", Some(right));
    let loose = ("loose", None);
    for (id, group) in [a, b, c, loose] {
        let path = dir.path().join(id);
        fs::create_dir(&path).unwrap();
        change(&server, "POST", DOCKS, json!({"id":id, "path":path, "groupId":group})).await;
    }
    change(&server, "PUT", ORDER, json!({"ids":["b","a","c","loose"]})).await;
    for (order, members) in [
        (json!([null, left, right, spare]), [loose, b, a, c]),
        (json!([spare, right, left, null]), [c, b, a, loose]),
        (json!([right, null, spare, left]), [c, loose, b, a]),
    ] {
        let result = change(&server, "PUT", GROUP_ORDER, json!({"groupOrder":order})).await;
        assert_eq!(result["groupOrder"], order);
        assert_members(&result, &members);
        assert_eq!(common::dock_snapshot(&config.data_directory), result["docks"]);
    }
    let hidden = change(&server, "PUT", MEMBERSHIP, json!({"id":"loose", "groupId":spare})).await;
    assert_members(&hidden, &[c, ("loose", Some(spare)), b, a]);
    assert_eq!(hidden["groupOrder"], json!([right, null, spare, left]));
    drop(server);
    let server = TestServer::start(&config).await;
    assert_eq!(registry(&server).await, hidden);
    let restored = change(&server, "PUT", MEMBERSHIP, json!({"id":"loose", "groupId":null})).await;
    assert_members(&restored, &[c, loose, b, a]);
    let db = common::runtime_connection(&config.data_directory);
    db.execute_batch(
        "CREATE TRIGGER block_delete BEFORE DELETE ON dock_groups
         WHEN (SELECT group_id FROM docks WHERE id = 'c') IS NULL
         BEGIN SELECT RAISE(FAIL, 'interrupted group deletion'); END;",
    ).unwrap();
    let input = json!({"id":right}).to_string();
    let blocked = common::request_json_over_tcp(server.addr(), "DELETE", GROUPS, Some(&input)).await;
    assert_rejected(&blocked, 500, "registry-write-failed");
    assert_eq!(registry(&server).await, restored);
    assert_eq!(common::dock_snapshot(&config.data_directory), restored["docks"]);
    db.execute_batch("DROP TRIGGER block_delete").unwrap();
    let deleted = change(&server, "DELETE", GROUPS, json!({"id":right})).await;
    assert_eq!(deleted["groupOrder"], json!([null, spare, left]));
    assert_members(&deleted, &[loose, ("c", None), b, a]);
    let rebound = change(&server, "PUT", DOCKS, json!({"id":"b", "path":dir.path()})).await;
    assert_eq!(rebound["groupOrder"], deleted["groupOrder"]);
    assert_eq!(rebound["groups"], deleted["groups"]);
    assert_members(&rebound, &[loose, ("c", None), b, a]);
    assert!(common::same_path(Path::new(rebound["docks"][2]["path"].as_str().unwrap()), dir.path()));
}

#[tokio::test]
async fn automatic_styles_fill_unused_choices_before_cycling_and_allow_manual_reuse() {
    let dir = TempDir::new("dock group styles");
    let server = TestServer::start(&common::config(dir.path())).await;
    let styles = ["diamond", "chevron", "ring", "corners", "checker", "diamond", "chevron"];
    for (index, style) in styles.into_iter().enumerate() {
        let name = format!("Group {index}");
        let result = change(&server, "POST", GROUPS, json!({"name":name})).await;
        let group = result["groups"].as_array().unwrap().iter().find(|g| g["name"] == name).unwrap();
        assert_eq!(group["style"], style);
        assert_members(&result, &[]);
    }
    let before = registry(&server).await;
    let result = change(&server, "POST", GROUPS, json!({"name":"Manual", "style":"chevron"})).await;
    let groups = result["groups"].as_array().unwrap();
    assert!(groups.iter().any(|g| g["name"] == "Manual" && g["style"] == "chevron"));
    for group in before["groups"].as_array().unwrap() {
        assert!(groups.contains(group));
    }
}

#[tokio::test]
async fn stale_group_ids_and_invalid_mutations_cannot_change_the_registry_or_create_directories() {
    let dir = TempDir::new("dock stale group");
    let mut config = common::config(dir.path());
    config.docks.create_parent_directory = Some(dir.path().to_path_buf());
    let server = TestServer::start(&config).await;
    let path = dir.path().join("registered");
    fs::create_dir(&path).unwrap();
    let original = change(&server, "POST", DOCKS, json!({"id":"one", "path":path, "newGroup":{"name":"Team"}})).await;
    let stale = group_id(&original, "Team");
    let target = change(&server, "POST", GROUPS, json!({"name":"Empty"})).await;
    let empty = group_id(&target, "Empty");
    // Another connection deletes the target and recreates its name before the old form is submitted.
    let deleted = change(&server, "DELETE", GROUPS, json!({"id":stale})).await;
    assert_members(&deleted, &[("one", None)]);
    let before = change(&server, "POST", GROUPS, json!({"name":"Team"})).await;
    let team = group_id(&before, "Team");
    assert_ne!(stale, team);
    assert_eq!(before["groupOrder"], json!([empty, team, null]));
    for (method, route, input, status, code) in [
        ("POST", DOCKS, json!({"id":"extra", "path":dir.path(), "groupId":stale}), 404, "group-not-found"),
        ("POST", "/api/docks/create", json!({"id":"extra", "name":"unused", "groupId":stale}), 404, "group-not-found"),
        ("PUT", MEMBERSHIP, json!({"id":"one", "groupId":stale}), 404, "group-not-found"),
        ("PUT", ORDER, json!({"ids":["one"], "move":{"id":"one", "groupId":stale}}), 404, "group-not-found"),
        ("PUT", GROUPS, json!({"id":stale, "name":"Replaced", "style":"ring"}), 404, "group-not-found"),
        ("DELETE", GROUPS, json!({"id":stale}), 404, "group-not-found"),
        ("DELETE", GROUPS, json!({"id":null}), 400, "invalid-request"),
        ("POST", DOCKS, json!({"id":"extra", "path":dir.path(), "group":"Team"}), 400, "invalid-request"),
        ("POST", DOCKS, json!({"id":"extra", "path":dir.path(), "groupId":null, "newGroup":{"name":"New"}}), 400, "invalid-request"),
        ("POST", DOCKS, json!({"id":"extra", "path":dir.path(), "newGroup":{"name":" "}}), 400, "group-invalid"),
        ("POST", DOCKS, json!({"id":"extra", "path":dir.path(), "newGroup":{"name":"Team"}}), 409, "group-duplicate"),
        ("POST", GROUPS, json!({"name":"Team"}), 409, "group-duplicate"),
        ("POST", GROUPS, json!({"name":"Team "}), 400, "group-invalid"),
        ("POST", GROUPS, json!({"name":"Other", "style":"custom"}), 400, "group-style-invalid"),
        ("PUT", GROUPS, json!({"id":empty, "name":"Team", "style":"ring"}), 409, "group-duplicate"),
        ("PUT", GROUPS, json!({"id":empty, "name":"Other", "style":"custom"}), 400, "group-style-invalid"),
    ] {
        let response = common::request_json_over_tcp(server.addr(), method, route, Some(&input.to_string())).await;
        assert_rejected(&response, status, code);
        assert_eq!(registry(&server).await, before, "{method} {route}: {input}");
    }
    for invalid in [
        json!([empty, team]), json!([empty, null]), json!([empty, null, null]),
        json!([empty, empty, null]), json!([empty, stale, null]), json!([empty, null, team, stale]),
    ] {
        let input = json!({"groupOrder":invalid}).to_string();
        let response = common::request_json_over_tcp(server.addr(), "PUT", GROUP_ORDER, Some(&input)).await;
        assert_rejected(&response, 409, "invalid-dock-order");
        assert_eq!(registry(&server).await, before, "{input}");
    }
    assert!(!dir.path().join("unused").exists());
    assert_eq!(common::dock_snapshot(&config.data_directory), before["docks"]);
}

#[tokio::test]
async fn order_moves_one_member_and_rejects_split_groups_without_partial_writes() {
    let dir = TempDir::new("dock atomic group moves");
    let config = common::config(dir.path());
    let server = TestServer::start(&config).await;
    let first = change(&server, "POST", GROUPS, json!({"name":"A"})).await;
    let second = change(&server, "POST", GROUPS, json!({"name":"C"})).await;
    let left = group_id(&first, "A");
    let right = group_id(&second, "C");
    let a = ("a", Some(left));
    let b = ("b", Some(left));
    let c = ("c", Some(right));
    let d = ("d", None);
    for (id, group) in [a, b, c, d] {
        let path = dir.path().join(id);
        fs::create_dir(&path).unwrap();
        change(&server, "POST", DOCKS, json!({"id":id, "path":path, "groupId":group})).await;
    }
    let before = registry(&server).await;
    let ids = ["a", "b", "c", "d"];
    for (route, input, status, code) in [
        (MEMBERSHIP, json!({"id":"a"}), 400, "invalid-request"),
        (MEMBERSHIP, json!({"id":"a", "groupId":1}), 400, "invalid-request"),
        (MEMBERSHIP, json!({"id":"a", "group":"C"}), 400, "invalid-request"),
        (MEMBERSHIP, json!({"id":"a", "groupId":right, "newGroup":{"name":"New"}}), 400, "invalid-request"),
        (MEMBERSHIP, json!({"id":"a", "newGroup":{"name":""}}), 400, "group-invalid"),
        (MEMBERSHIP, json!({"id":"a", "newGroup":{"name":" leading"}}), 400, "group-invalid"),
        (MEMBERSHIP, json!({"id":"unknown", "groupId":null}), 404, "not-registered"),
        (ORDER, json!({"ids":["a","c","b","d"]}), 409, "invalid-dock-order"),
        (ORDER, json!({"ids":["a","b","d","c"]}), 409, "invalid-dock-order"),
        (ORDER, json!({"ids":["c","a","b","d"]}), 409, "invalid-dock-order"),
        (ORDER, json!({"ids":ids, "move":{"id":"a", "groupId":right}}), 409, "invalid-dock-order"),
        (ORDER, json!({"ids":ids, "move":{"id":"a", "groupId":null}}), 409, "invalid-dock-order"),
        (ORDER, json!({"ids":["a","c","c","d"], "move":{"id":"a", "groupId":right}}), 409, "invalid-dock-order"),
        (ORDER, json!({"ids":ids, "move":{"id":"unknown", "groupId":right}}), 404, "not-registered"),
        (ORDER, json!({"ids":ids, "move":{"id":"b", "groupId":"C"}}), 404, "group-not-found"),
        (ORDER, json!({"ids":ids, "move":{"id":"b", "group":"C"}}), 400, "invalid-request"),
        (ORDER, json!({"ids":ids, "move":{"id":"b", "newGroup":{"name":"Other"}}}), 400, "invalid-request"),
        (ORDER, json!({"ids":ids, "move":{"id":"b"}}), 400, "invalid-request"),
        (ORDER, json!({"ids":ids, "move":null}), 400, "invalid-request"),
        (ORDER, json!({"ids":ids, "move":[{"id":"b", "groupId":right}, {"id":"c", "groupId":left}]}), 400, "invalid-request"),
    ] {
        let response = common::request_json_over_tcp(server.addr(), "PUT", route, Some(&input.to_string())).await;
        assert_rejected(&response, status, code);
        assert_eq!(registry(&server).await, before, "{input}");
        assert_eq!(common::dock_snapshot(&config.data_directory), before["docks"], "{input}");
    }

    assert_group_change(&server, "PUT", ORDER, json!({"ids":["b","a","c","d"]}), &[b, a, c, d]).await;
    let movement = json!({"ids":["b","c","a","d"], "move":{"id":"a", "groupId":right}});
    assert_group_change(&server, "PUT", ORDER, movement, &[b, c, ("a", Some(right)), d]).await;
    let back = json!({"ids":["a","b","c","d"], "move":{"id":"a", "groupId":left}});
    assert_group_change(&server, "PUT", ORDER, back, &[a, b, c, d]).await;
    let ungroup = json!({"ids":["b","c","a","d"], "move":{"id":"a", "groupId":null}});
    assert_group_change(&server, "PUT", ORDER, ungroup, &[b, c, ("a", None), d]).await;
}

#[tokio::test]
async fn reorder_rolls_back_after_multiple_writes_and_skips_unchanged_docks() {
    let dir = TempDir::new("dock transactional reorder");
    let config = common::config(dir.path());
    let db = common::runtime_connection(&config.data_directory);
    db.execute_batch("INSERT INTO dock_groups VALUES ('A', 'Alpha', 'diamond', 0), ('B', 'Beta', 'ring', 1)").unwrap();
    let before = json!([
        {"id":"a", "path":dir.path().join("a"), "groupId":"A"},
        {"id":"b", "path":dir.path().join("b"), "groupId":"B", "sourceDockId":"a"},
        {"id":"fixed", "path":dir.path().join("fixed"), "groupId":null},
    ]);
    common::seed_docks(&config.data_directory, before.clone());
    let server = TestServer::start(&config).await;
    // 两项都已移动后才失败。RAISE(FAIL) 本身不会回滚已写入的行。
    db.execute_batch(
        "CREATE TRIGGER fail_reorder AFTER UPDATE OF position ON docks
         WHEN (SELECT position FROM docks WHERE id = 'a') = 1
          AND (SELECT group_id FROM docks WHERE id = 'b') = 'A'
         BEGIN SELECT RAISE(FAIL, 'interrupted reorder'); END;
         CREATE TRIGGER protect_update BEFORE UPDATE ON docks WHEN OLD.id = 'fixed'
         BEGIN SELECT RAISE(ABORT, 'updated unchanged dock'); END;
         CREATE TRIGGER protect_delete BEFORE DELETE ON docks WHEN OLD.id = 'fixed'
         BEGIN SELECT RAISE(ABORT, 'deleted unchanged dock'); END;
         CREATE TRIGGER protect_insert BEFORE INSERT ON docks WHEN NEW.id = 'fixed'
         BEGIN SELECT RAISE(ABORT, 'replaced unchanged dock'); END;",
    ).unwrap();
    let order = json!({"ids":["b","a","fixed"], "move":{"id":"b", "groupId":"A"}});
    let response = common::request_json_over_tcp(
        server.addr(), "PUT", "/api/docks/order", Some(&order.to_string()),
    ).await;
    assert_rejected(&response, 500, "registry-write-failed");
    assert_eq!(common::dock_snapshot(&config.data_directory), before);
    let listed = get_over_tcp(server.addr(), "/api/docks").await;
    assert_eq!(serde_json::from_str::<Value>(&listed.body).unwrap()["docks"], before);

    db.execute_batch("DROP TRIGGER fail_reorder").unwrap();
    assert_group_change(&server, "PUT", "/api/docks/order", order, &[
        ("b", Some("A")), ("a", Some("A")), ("fixed", None),
    ]).await;
    let stored = common::dock_snapshot(&config.data_directory);
    assert_eq!(stored[0], json!({"id":"b", "path":dir.path().join("b"), "groupId":"A", "sourceDockId":"a"}));
    assert_eq!(stored[1], before[0]);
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

/// 写一份隔离真实进程的配置：回环临时端口。
fn write_process_config(dir: &TempDir) -> PathBuf {
    let config_path = dir.path().join("pi-argonauts.toml");
    fs::write(
        &config_path,
        format!(
            "core.server.port = 0\n\n\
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
    let first = Process::from_config(&config_path);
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
    let created = post_json_over_tcp(first.addr(), GROUPS, &json!({"name":"shared"}).to_string()).await;
    assert_eq!(created.status, 200, "{}", created.body);
    let snapshot: Value = serde_json::from_str(&created.body).unwrap();
    let shared = group_id(&snapshot, "shared");
    let order = json!({"ids":["second", dock], "move":{"id":"second", "groupId":shared}}).to_string();
    let reordered = common::request_json_over_tcp(first.addr(), "PUT", "/api/docks/order", Some(&order)).await;
    assert!((200..300).contains(&reordered.status), "{}", reordered.body);
    let result: Value = serde_json::from_str(&reordered.body).unwrap();
    let previous: Value = serde_json::from_str(&added.body).unwrap();
    assert_eq!(result["creation"], previous["creation"]);
    assert_eq!(result["docks"][0]["id"], "second");
    assert_eq!(result["docks"][0]["groupId"], shared);
    assert_eq!(result["groupOrder"], json!([shared, null]));
    assert_eq!(result["groups"], snapshot["groups"]);
    assert_eq!(result["docks"][1]["id"], json!(dock));
    let expected = [other, dock.clone()];
    for _ in 0..2 {
        let listed = get_over_tcp(first.addr(), "/api/docks").await;
        assert_same_directories(&docks_of(&listed), &expected);
        assert_eq!(serde_json::from_str::<Value>(&listed.body).unwrap(), result);
    }
    drop(first);

    // 同一个配置文件启动的第二个真实进程：登记顺序和绑定都来自磁盘。
    let restarted = Process::from_config(&config_path);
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
    let panel = Process::from_config(&config_path);
    let list = get_over_tcp(panel.addr(), "/api/docks").await;
    assert_rejected(&list, 500, code);
    let body: Value = serde_json::from_str(&list.body).unwrap();
    assert!(body.get("docks").is_none(), "读取失败不得伪装成空列表：{body}");

    let input = json!({"id": "candidate", "path": dock}).to_string();
    let response = post_json_over_tcp(panel.addr(), "/api/docks", &input).await;
    assert_rejected(&response, 500, code);
    assert_intact();
    drop(panel);

    let restarted = Process::from_config(&config_path);
    assert_rejected(&get_over_tcp(restarted.addr(), "/api/docks").await, 500, code);
    assert_intact();
}

#[tokio::test]
async fn corrupt_registry_is_reported_and_never_overwritten() {
    let dir = TempDir::new("dock corrupt registry");
    let db = common::runtime_connection(dir.path());
    db.execute_batch("INSERT INTO dock_groups VALUES ('broken-group', '', 'diamond', 0)").unwrap();
    let corrupt = json!([{"id":"broken", "path":dir.path(), "groupId":"broken-group"}]);
    common::seed_docks(dir.path(), corrupt.clone());
    assert_registry_error_across_restart(&dir, "registry-corrupt", || {
        assert_eq!(common::dock_snapshot(dir.path()), corrupt);
        let name: String = db.query_row("SELECT name FROM dock_groups WHERE id = 'broken-group'", [], |row| row.get(0)).unwrap();
        assert_eq!(name, "");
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
         SELECT id, path, source_dock_id, group_id, abs(-9223372036854775808) AS position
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
    let panel = Process::from_config(&config_path);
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
        &json!({ "id": second, "path": second, "newGroup": {"name":"Partial"} }).to_string(),
    )
    .await;
    assert_rejected(&response, 500, "registry-write-failed");
    assert_eq!(common::dock_snapshot(dir.path()), before);
    let current = get_over_tcp(panel.addr(), DOCKS).await;
    let snapshot: Value = serde_json::from_str(&current.body).unwrap();
    assert_eq!(snapshot["groups"], json!([]));
    assert_eq!(snapshot["groupOrder"], json!([null]));
    let listed = docks_of(&current);
    assert_same_directories(&listed, &[first.clone()]);
    drop(panel);

    // 重启后读取到的仍是写入失败之前的列表。
    let restarted = Process::from_config(&config_path);
    assert_same_directories(
        &docks_of(&get_over_tcp(restarted.addr(), "/api/docks").await),
        &[first],
    );
}
