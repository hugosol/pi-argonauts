//! Public Suite package API and the editable bytes in a deployment directory.
#[path = "../common/mod.rs"]
mod common;
mod definitions;
mod fixed;

use common::{TempDir, TestServer, request_json_over_tcp, write_suite};
use serde_json::{Value, json};
use std::fs;

fn features(list: &Value) -> Value {
    Value::Array(list["suites"].as_array().unwrap().iter().filter(|s| s["suiteType"] == "feature").cloned().collect())
}

fn external_bricks(list: &Value) -> Value {
    Value::Array(list["bricks"].as_array().unwrap().iter().filter(|b| b["brickType"] == "feature").cloned().collect())
}

fn config(root: &TempDir) -> pi_argonauts::Config {
    let mut config = common::config(root.path());
    config.base_directory = root.path().to_owned();
    config.suites.directory = root.path().join("portable packages");
    config.tasks.storage_file = root.path().join("tasks.json");
    config
}

async fn api(server: &TestServer, method: &str, path: &str, body: Option<Value>, status: u16) -> Value {
    let payload = body.map(|value| value.to_string());
    let reply = request_json_over_tcp(server.addr(), method, path, payload.as_deref()).await;
    assert_eq!(reply.status, status, "{method} {path}: {}", reply.body);
    serde_json::from_str(&reply.body).unwrap()
}

async fn get(server: &TestServer, path: &str) -> Value {
    api(server, "GET", path, None, 200).await
}

fn definition(id: &str, value: Value, hash: &Value) -> Value {
    json!({"id":id, "files":{"suite.json":{"text":value.to_string(), "hash":hash}}})
}

fn write_brick(root: &TempDir, id: &str, definition: Value, servers: Value) {
    let dir = root.path().join("bricks").join(id);
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("brick.json"), definition.to_string()).unwrap();
    if !servers.is_null() {
        fs::write(dir.join("mcp.json"), json!({"mcpServers": servers}).to_string()).unwrap();
    }
}

#[tokio::test]
async fn brick_catalog_includes_unused_and_damaged_entries_and_reports_actual_references() {
    let root = TempDir::new("brick catalog");
    let config = config(&root);
    let sources = json!([
        {"role":"upstream","url":"https://example.org/tool#readme"},
        {"role":"adaptation","url":"http://localhost:8080/fork?ref=main"},
        {"role":"upstream","url":"https://example.org/another"}
    ]);
    write_brick(&root, "free", json!({"name":"Unused","harnesses":["pi"],"sources":sources,"description":"Not selected","icon":"staff"}), Value::Null);
    write_brick(&root, "tool", json!({"name":"Tool","harnesses":["omp"]}), json!({"search":{"command":"shared"}}));
    write_brick(&root, "broken", json!({"name":"Broken","harnesses":["omp"],"bricks":["tool"]}), Value::Null);
    for id in ["user", "copy"] {
        let refs = if id == "user" { vec!["tool"] } else { vec![] };
        let dir = write_suite(&config.suites.directory, id, json!({"harness":"omp","name":"Tools","bricks":refs}));
        fs::write(dir.join("mcp.json"), r#"{"mcpServers":{"search":{"command":"own"}}}"#).unwrap();
    }
    let server = TestServer::start(&config).await;
    let list = get(&server, "/api/bricks").await;
    assert_eq!(external_bricks(&list), json!([
        {"id":"free","brickType":"feature","name":"Unused","harnesses":["pi"],"sources":sources,"description":"Not selected","icon":"staff","skills":[],"extensions":[],"prompts":[],"lspServers":{},"dapAdapters":{},"mcpServers":{},"suites":[]},
        {"id":"tool","brickType":"feature","name":"Tool","harnesses":["omp"],"sources":[],"skills":[],"extensions":[],"prompts":[],"lspServers":{},"dapAdapters":{},"mcpServers":{"search":{"command":"shared"}},"suites":["user"]}
    ]));
    assert_eq!(list["errors"][0]["id"], "broken");
    assert_eq!(list["errors"][0]["suites"], json!([]));
    assert!(list["errors"][0]["message"].as_str().unwrap().contains("brick.json"));
}

#[tokio::test]
async fn resolved_brick_keeps_failed_and_deferred_fields_without_changing_the_loaded_catalog() {
    let root = TempDir::new("Brick resolution snapshot");
    let base = root.path();
    write_brick(&root, "writer", json!({
        "name":"Writer", "harnesses":["pi"],
        "skills":["${core.roots.missing}/skills", "${cwd}/local", "shared"],
        "extensions":["absent.ts"], "prompts":["review.md"]
    }), json!({"tool":{
        "command":"${core.roots.missing}/tool", "cwd":"work",
        "args":["./literal", "${cwd}"], "env":{"DIR":"${core.roots.missing}"}
    }}));
    let server = TestServer::start(&config(&root)).await;
    let before = get(&server, "/api/bricks").await;
    fs::write(base.join("bricks/writer/brick.json"), "{broken").unwrap();
    let resolved = get(&server, "/api/bricks/writer/resolved").await;
    assert_eq!(resolved["skills"], json!(["${core.roots.missing}/skills", "${cwd}/local", base.join("shared")]));
    assert_eq!(resolved["extensions"], json!([base.join("absent.ts")]));
    assert_eq!(resolved["prompts"], json!([base.join("review.md")]));
    assert_eq!(resolved["mcpServers"], json!({"tool":{
        "command":"${core.roots.missing}/tool", "cwd":base.join("work"),
        "args":["./literal", "${cwd}"], "env":{"DIR":"${core.roots.missing}"}
    }}));
    let issues = resolved["issues"].as_array().unwrap();
    assert_eq!(issues.len(), 3, "{resolved}");
    assert!(issues.iter().any(|i| i["resource"] == "skills" && i["index"] == 0 && i["deferred"] != true
        && i["message"].as_str().unwrap().contains("core.roots.missing")), "{resolved}");
    assert!(issues.iter().any(|i| i["resource"] == "skills" && i["index"] == 1 && i["deferred"] == true
        && i["message"].as_str().unwrap().contains("发起时确定")), "{resolved}");
    assert!(issues.iter().any(|i| i["resource"] == "mcpServers" && i.get("index").is_none()
        && i["message"].as_str().unwrap().contains("mcpServers.tool.command")), "{resolved}");
    assert_eq!(get(&server, "/api/bricks").await, before);
}

#[tokio::test]
async fn resolved_brick_applies_dependency_overrides_and_native_path_rules() {
    let root = TempDir::new("Brick native paths");
    let base = root.path();
    let dir = base.join("bricks/tools");
    write_brick(&root, "tools", json!({"name":"Tools", "harnesses":["omp"]}), json!({
        "tool":{"command":"${environment.features.runner}", "cwd":"${features.runner.workspace}"},
        "plugin":{"command":"${OMP_PLUGIN_ROOT}/start"}
    }));
    fs::write(dir.join("setup.toml"), r#"[features.runner.executable]
type = 'command'
command = 'default-runner'
[features.runner.config]
features.runner.workspace = 'default-work'
"#).unwrap();
    fs::write(dir.join("lsp.json"), r#"{"servers":{"lang":{"command":"language-server","cwd":"src"}}}"#).unwrap();
    fs::write(dir.join("dap.json"), r#"{"adapters":{"debug":{"command":"./debugger","cwd":"src","args":["${port}"]}}}"#).unwrap();
    let config = common::load_local_config(config(&root), base, r#"
features.runner.workspace = 'selected-work'
[environment.features.runner.executable]
type = 'file'
entry = 'selected-runner.exe'
"#);
    let server = TestServer::start(&config).await;
    let resolved = get(&server, "/api/bricks/tools/resolved").await;
    assert_eq!(resolved["issues"], json!([]), "{resolved}");
    assert_eq!(resolved["mcpServers"], json!({
        "tool":{"command":base.join("selected-runner.exe"), "cwd":base.join("selected-work")},
        "plugin":{"command":"${OMP_PLUGIN_ROOT}/start"}
    }));
    assert_eq!(resolved["lspServers"], json!({"lang":{"command":"language-server", "cwd":base.join("src")}}));
    assert_eq!(resolved["dapAdapters"], json!({"debug":{"command":base.join("debugger"), "cwd":"src", "args":["${port}"]}}));
}

#[tokio::test]
async fn resolved_brick_includes_builtin_resources_and_rejects_unknown_ids() {
    let root = TempDir::new("Builtin Brick resolution");
    let server = TestServer::start(&config(&root)).await;
    let builtin = get(&server, "/api/bricks/omp-connect-argo/resolved").await;
    assert_eq!(builtin["extensions"], json!([root.path().join("lib").join("extensions").join("omp-connect-argo.mjs")]));
    assert_eq!(builtin["issues"], json!([]));
    for key in ["skills", "prompts"] { assert_eq!(builtin[key], json!([])); }
    for key in ["mcpServers", "lspServers", "dapAdapters"] { assert_eq!(builtin[key], json!({})); }
    let missing = api(&server, "GET", "/api/bricks/unknown/resolved", None, 404).await;
    assert_eq!(missing["code"], "brick-not-found");
}

#[tokio::test]
async fn invalid_brick_sources_only_block_suites_that_reference_them() {
    let root = TempDir::new("Brick sources");
    let config = config(&root);
    let cases = [
        ("null-list", Value::Null),
        ("not-list", json!({"role":"upstream","url":"https://example.org"})),
        ("positional", json!([["upstream","https://example.org"]])),
        ("extra-field", json!([{"role":"upstream","url":"https://example.org","label":"Tool"}])),
        ("no-role", json!([{"url":"https://example.org"}])),
        ("unknown-role", json!([{"role":"fork","url":"https://example.org"}])),
        ("object-role", json!([{"role":{"upstream":null},"url":"https://example.org"}])),
        ("no-url", json!([{"role":"upstream"}])),
        ("empty", json!([{"role":"upstream","url":""}])),
        ("relative", json!([{"role":"upstream","url":"/repo"}])),
        ("no-host", json!([{"role":"upstream","url":"https://:443/repo"}])),
        ("bad-host", json!([{"role":"upstream","url":"https://[not-ip]/"}])),
        ("bad-port", json!([{"role":"upstream","url":"https://example.org:99999/"}])),
        ("whitespace", json!([{"role":"upstream","url":"https://example.org/#bad link"}])),
        ("backslash", json!([{"role":"upstream","url":"https://example.org/\\repo"}])),
        ("unsafe", json!([
            {"role":"upstream","url":"https://example.org"},
            {"role":"adaptation","url":"javascript:alert(1)"}
        ])),
    ];
    for (id, sources) in &cases {
        write_brick(&root, id, json!({"name":id,"harnesses":["pi"],"sources":sources}), Value::Null);
    }
    write_brick(&root, "legacy", json!({"name":"Legacy","harnesses":["pi"],"source":"https://example.org"}), Value::Null);
    write_brick(&root, "valid", json!({"name":"Valid","harnesses":["pi"],"sources":[]}), Value::Null);
    write_suite(&config.suites.directory, "work", json!({"harness":"pi","codemode":"on","name":"Work","bricks":["unsafe"]}));
    write_suite(&config.suites.directory, "safe", json!({"harness":"pi","codemode":"on","name":"Safe","bricks":["valid"]}));

    let server = TestServer::start(&config).await;
    let catalog = get(&server, "/api/bricks").await;
    let external = external_bricks(&catalog);
    let bricks = external.as_array().unwrap();
    assert_eq!(bricks.len(), 1, "{catalog}");
    assert_eq!(bricks[0]["id"], "valid");
    assert_eq!(bricks[0]["sources"], json!([]));
    let errors = catalog["errors"].as_array().unwrap();
    for id in cases.iter().map(|(id, _)| *id).chain(["legacy"]) {
        let issue = errors.iter().find(|error| error["id"] == id).unwrap_or_else(|| panic!("{id}: {catalog}"));
        assert_eq!(issue["suites"], if id == "unsafe" { json!(["work"]) } else { json!([]) });
    }
    let list = get(&server, "/api/suites").await;
    assert_eq!(list["suites"][0]["id"], "safe");
    assert_eq!(list["errors"][0]["id"], "work");
}

#[tokio::test]
async fn brick_resources_are_composed_but_not_copied_into_the_editable_suite() {
    let root = TempDir::new("shared brick");
    let config = config(&root);
    write_brick(&root, "ok-use", json!({"name":"Desktop", "icon":"future-compass", "harnesses":["pi","omp"],"skills":["./desktop"]}),
        json!({"ok-use":{"command":"python","args":["-m","ok_use"]}}));
    let raw = json!({"name":"Tools", "harness":"omp", "bricks":["ok-use"]});
    write_suite(&config.suites.directory, "work", raw.clone());
    let server = TestServer::start(&config).await;
    let catalog = get(&server, "/api/bricks").await;
    let bricks = external_bricks(&catalog);
    assert_eq!(bricks[0]["icon"], "future-compass", "{catalog}");
    assert_eq!(bricks[0]["suites"], json!(["work"]));
    let editor = get(&server, "/api/suites/work").await;
    assert_eq!(editor["composition"], json!({
        "skills":[{"path":"./desktop","brickId":"ok-use","suiteId":"work"}],
        "extensions":[], "prompts":[], "lspServers":{}, "dapAdapters":{},
        "mcpServers":{"ok-use":{"config":{"command":"python","args":["-m","ok_use"]},"brickId":"ok-use","suiteId":"work"}}
    }), "{editor}");
    assert_eq!(serde_json::from_str::<Value>(editor["files"]["suite.json"]["text"].as_str().unwrap()).unwrap(), raw);
    assert!(editor["files"].get("mcp.json").is_none());
    let list = get(&server, "/api/suites").await;
    assert_eq!(list["suites"][0]["skills"], json!(["./desktop"]));
    assert_eq!(list["nativeNames"]["work"]["mcp"], json!(["ok-use"]));
    assert!(!list.to_string().contains("python"));
}

#[tokio::test]
async fn composition_keeps_path_order_and_reports_only_the_winning_native_declaration() {
    let root = TempDir::new("Brick composition");
    let config = config(&root);
    write_brick(&root, "shared", json!({
        "name":"Shared", "harnesses":["omp","pi"], "skills":["team"], "extensions":["one.ts", "both.ts"]
    }), json!({"tool":{"command":"original", "args":["old"]}}));
    write_brick(&root, "debug", json!({
        "name":"Debug", "harnesses":["omp"], "skills":["team"], "extensions":["both.ts"]
    }), json!({"tool":{"command":"replacement"}}));
    let debug = root.path().join("bricks/debug");
    fs::write(debug.join("lsp.json"), r#"{"servers":{"lang":{"command":"service"}}}"#).unwrap();
    fs::write(debug.join("dap.json"), r#"{"adapters":{"native":{"command":"old","args":["discard"]}}}"#).unwrap();
    write_brick(&root, "writer", json!({"name":"Writer","harnesses":["pi"],"prompts":["review.md"]}), Value::Null);
    let package = write_suite(&config.suites.directory, "dev", json!({
        "name":"Dev", "harness":"omp", "bricks":["shared", "debug"], "skills":["mine"], "extensions":["one.ts"]
    }));
    fs::write(package.join("dap.json"), r#"{"adapters":{"native":{"command":"suite"}},"extra":true}"#).unwrap();
    write_suite(&config.suites.directory, "write", json!({
        "name":"Write", "harness":"pi", "codemode":"only", "bricks":["writer"], "prompts":["review.md"]
    }));
    let server = TestServer::start(&config).await;
    let catalog = get(&server, "/api/bricks").await;
    let bricks = catalog["bricks"].as_array().unwrap();
    let debug = bricks.iter().find(|brick| brick["id"] == "debug").unwrap();
    assert_eq!(debug["extensions"], json!(["both.ts"]));
    assert_eq!(debug["lspServers"], json!({"lang":{"command":"service"}}));
    assert_eq!(debug["dapAdapters"], json!({"native":{"command":"old", "args":["discard"]}}));
    assert_eq!(bricks.iter().find(|b| b["id"] == "writer").unwrap()["prompts"], json!(["review.md"]));
    let dev = get(&server, "/api/suites/dev").await;
    assert_eq!(dev["composition"], json!({
        "skills":[{"path":"team","brickId":"shared","suiteId":"dev"},{"path":"mine","suiteId":"dev"}],
        "extensions":[{"path":"one.ts","brickId":"shared","suiteId":"dev"},{"path":"both.ts","brickId":"shared","suiteId":"dev"}],
        "prompts":[],
        "mcpServers":{"tool":{"config":{"command":"replacement"},"brickId":"debug","suiteId":"dev"}},
        "lspServers":{"lang":{"config":{"command":"service"},"brickId":"debug","suiteId":"dev"}},
        "dapAdapters":{"native":{"config":{"command":"suite"},"suiteId":"dev"}}
    }), "{dev}");
    let write = get(&server, "/api/suites/write").await;
    assert_eq!(write["composition"]["prompts"], json!([{"path":"review.md","brickId":"writer","suiteId":"write"}]));
    let list = get(&server, "/api/suites").await;
    assert_eq!(list["nativeNames"]["dev"], json!({"mcp":["tool"], "lsp":["lang"], "dap":["native"]}));
    assert_eq!(list["suites"][0]["extensions"], json!(["one.ts", "both.ts"]));
    assert_eq!(list["suites"][1]["prompts"], json!(["review.md"]));
}

#[tokio::test]
async fn bricks_reject_host_specific_resources_duplicates_and_suite_only_options() {
    let root = TempDir::new("Brick validation");
    let config = config(&root);
    let cases = [
        ("null-icon", json!(["pi"]), "icon", Value::Null),
        ("multiple-icons", json!(["omp"]), "icon", json!(["staff", "orb"])),
        ("omp-prompts", json!(["omp"]), "prompts", json!(["p.md"])),
        ("dual-prompts", json!(["pi","omp"]), "prompts", json!(["p.md"])),
        ("pi-lsp", json!(["pi"]), "lsp.json", json!({"servers":{"x":{}}})),
        ("pi-dap", json!(["pi"]), "dap.json", json!({"adapters":{"x":{}}})),
        ("dual-lsp", json!(["omp","pi"]), "lsp.json", json!({"servers":{"x":{}}})),
        ("dual-dap", json!(["pi","omp"]), "dap.json", json!({"adapters":{"x":{}}})),
        ("codemode", json!(["pi"]), "codemode", json!("on")),
        ("skills", json!(["omp"]), "skills", json!(["a", "a"])),
        ("extensions", json!(["pi"]), "extensions", json!(["b", "b"])),
        ("prompts", json!(["pi"]), "prompts", json!(["c", "c"])),
        ("mcp-options", json!(["omp"]), "mcp.json", json!({"mcpServers":{}, "extra":true})),
        ("lsp-options", json!(["omp"]), "lsp.json", json!({"servers":{}, "extra":true})),
        ("dap-options", json!(["omp"]), "dap.json", json!({"adapters":{}, "extra":true})),
    ];
    for (id, hosts, key, value) in &cases {
        let mut brick = json!({"name":id,"harnesses":hosts});
        if !key.ends_with(".json") { brick[*key] = value.clone(); }
        write_brick(&root, id, brick, Value::Null);
        if key.ends_with(".json") {
            fs::write(root.path().join("bricks").join(id).join(key), value.to_string()).unwrap();
        }
    }
    let server = TestServer::start(&config).await;
    let catalog = get(&server, "/api/bricks").await;
    assert_eq!(external_bricks(&catalog), json!([]));
    let errors = catalog["errors"].as_array().unwrap();
    for (id, _, _, _) in cases {
        assert!(errors.iter().any(|error| error["id"] == id && error["suites"] == json!([])), "{id}: {catalog}");
    }
}

#[tokio::test]
async fn saves_use_loaded_bricks_and_leave_external_changes_until_reload() {
    let root = TempDir::new("Suite definition snapshots");
    let config = config(&root);
    let shared = json!({"name":"Shared","harnesses":["omp"],"extensions":["loaded.ts"]});
    write_brick(&root, "shared", shared.clone(), Value::Null);
    let package = write_suite(&config.suites.directory, "a", json!({"name":"Original","harness":"omp"}));
    write_suite(&config.suites.directory, "b", json!({"name":"Before","harness":"omp"}));
    let server = TestServer::start(&config).await;
    let original = get(&server, "/api/suites/a").await;
    let external = r#"{"mcpServers":{"outside":{"command":"external"}}}"#;
    fs::write(package.join("mcp.json"), external).unwrap();
    fs::write(root.path().join("bricks/shared/brick.json"), "{broken").unwrap();
    write_brick(&root, "unused", json!({"name":"Invalid","harnesses":[]}), Value::Null);
    write_suite(&config.suites.directory, "b", json!({"name":"After","harness":"omp"}));
    let selected = json!({"name":"Changed","harness":"omp","bricks":["shared"]});
    let change = definition("a", selected.clone(), &original["files"]["suite.json"]["hash"]);
    let saved = api(&server, "PUT", "/api/suites/a", Some(change), 200).await;
    assert_eq!(saved["suites"][0]["extensions"], json!(["loaded.ts"]));
    assert_eq!(saved["suites"][1]["name"], "Before");
    assert!(get(&server, "/api/suites/a").await["files"].get("mcp.json").is_none());
    assert_eq!(fs::read_to_string(package.join("mcp.json")).unwrap(), external);
    let create = definition("c", selected, &Value::Null);
    api(&server, "POST", "/api/suites", Some(create), 200).await;
    assert_eq!(external_bricks(&get(&server, "/api/bricks").await)[0]["suites"], json!(["a","c"]));
    let issues = "/api/suite-definitions/issues";
    assert_eq!(get(&server, issues).await, json!({"suites":[], "bricks":[]}));

    let reloaded = definitions::reload(&server).await;
    assert_eq!(reloaded, get(&server, "/api/suites").await);
    assert_eq!(features(&reloaded), json!([{"suiteType":"feature","id":"b","name":"After","harness":"omp","skills":[],"extensions":[]}]));
    let errors = get(&server, issues).await;
    assert_eq!(errors["suites"], reloaded["errors"]);
    assert_eq!(errors["suites"][0]["id"], "a");
    assert_eq!(errors["suites"][1]["id"], "c");
    assert_eq!(errors["bricks"], get(&server, "/api/bricks").await["errors"]);
    assert_eq!(errors["bricks"][0]["id"], "shared");
    assert_eq!(errors["bricks"][0]["suites"], json!(["a","c"]));
    assert_eq!(errors["bricks"][1]["id"], "unused");
    assert_eq!(errors["bricks"][1]["suites"], json!([]));
    assert_eq!(get(&server, "/api/suites/a").await["files"]["mcp.json"]["text"], external);

    write_brick(&root, "shared", shared, Value::Null);
    let preview = get(&server, "/api/suites/c/removal").await;
    api(&server, "DELETE", "/api/suites/c", Some(json!({"revision":preview["revision"]})), 200).await;
    assert_eq!(get(&server, issues).await["bricks"][0]["suites"], json!(["a"]));
    let repaired = definitions::reload(&server).await;
    assert_eq!(repaired["errors"], json!([]));
    assert_eq!(repaired["nativeNames"]["a"]["mcp"], json!(["outside"]));
    assert_eq!(external_bricks(&get(&server, "/api/bricks").await)[0]["suites"], json!(["a"]));
}

#[tokio::test]
async fn broken_brick_references_block_selection_but_keep_the_suite_repairable() {
    let root = TempDir::new("brick repair");
    let config = config(&root);
    let raw = json!({"name":"Work","harness":"omp","bricks":["tools"]});
    write_suite(&config.suites.directory, "work", raw.clone());
    write_suite(&config.suites.directory, "safe", json!({"name":"Safe","harness":"omp"}));
    let server = TestServer::start(&config).await;
    let dir = root.path().join("bricks/tools");
    for issue in ["missing", "brick.json", "mcp.json", "pi only"] {
        match issue {
            "missing" => (),
            "pi only" => write_brick(&root, "tools", json!({"name":"Tools","harnesses":["pi"]}),json!({})),
            file => {
                write_brick(&root, "tools", json!({"name":"Tools","harnesses":["omp"]}),json!({}));
                fs::write(dir.join(file), "{").unwrap();
            }
        }
        if issue != "missing" { definitions::reload(&server).await; }
        let list = get(&server, "/api/suites").await;
        assert_eq!(list["errors"][0]["id"], "work", "{issue}: {list}");
        assert_eq!(list["suites"][0]["id"], "safe");
        let options = get(&server, "/api/tasks").await;
        assert_eq!(options["options"]["suites"], features(&list));
        let editor = get(&server, "/api/suites/work").await;
        let error = editor["brickError"].as_str().unwrap();
        assert!(error.contains("work") && error.contains("tools"), "{error}");
        assert!(editor.get("composition").is_none());
        let change = definition("work", raw.clone(), &editor["files"]["suite.json"]["hash"]);
        api(&server, "PUT", "/api/suites/work", Some(change), 400).await;
    }
    let editor = get(&server, "/api/suites/work").await;
    let change = definition("work", json!({"name":"Work","harness":"omp"}), &editor["files"]["suite.json"]["hash"]);
    let repaired = api(&server, "PUT", "/api/suites/work", Some(change), 200).await;
    assert_eq!(repaired["errors"], json!([]));
    assert_eq!(repaired["suites"][1]["id"], "work");
}

#[tokio::test]
async fn malformed_packages_are_isolated_and_raw_text_can_be_repaired_without_migration() {
    let root = TempDir::new("isolated Suite packages");
    let config = config(&root);
    let directory = &config.suites.directory;
    let good = write_suite(directory, "Good_1", json!({"name":"Tools", "harness":"omp"}));
    let mcp = r#"{"mcpServers":{"private":{"command":"sensitive-program"}}}"#;
    fs::write(good.join("mcp.json"), mcp).unwrap();
    let broken = directory.join("broken");
    fs::create_dir(&broken).unwrap();
    let damaged = "{\r\n  \"name\":\"待修复\", BROKEN\r\n";
    fs::write(broken.join("suite.json"), damaged).unwrap();
    let native = write_suite(directory, "bad-native", json!({"name":"Tools", "harness":"omp"}));
    fs::write(native.join("dap.json"), "{not valid JSON").unwrap();
    let unreadable = write_suite(directory, "invalid-utf8", json!({"name":"Tools", "harness":"omp"}));
    fs::write(unreadable.join("mcp.json"), [0xff, 0xfe]).unwrap();
    fs::create_dir(directory.join("assets")).unwrap();
    fs::write(directory.join("assets/lsp.json"), "not a package").unwrap();
    fs::write(directory.join("suites.json"), "not a catalog").unwrap();
    let server = TestServer::start(&config).await;
    let list = get(&server, "/api/suites").await;
    let valid = json!([{"suiteType":"feature","id":"Good_1","name":"Tools","harness":"omp","skills":[],"extensions":[]}]);
    assert_eq!(features(&list), valid);
    assert_eq!(list["nativeNames"], json!({"Good_1":{"mcp":["private"]}}));
    let errors = list["errors"].as_array().unwrap();
    assert_eq!(errors.len(), 3, "{list}");
    for (id, file) in [("broken", "suite.json"), ("bad-native", "dap.json"), ("invalid-utf8", "mcp.json")] {
        let error = errors.iter().find(|error| error["id"] == id).unwrap();
        assert!(error["message"].as_str().unwrap().contains(file), "{error}");
    }
    let tasks = get(&server, "/api/tasks").await;
    assert_eq!(tasks["options"]["suites"], valid);
    assert!(tasks["options"].get("mcp").is_none());
    assert!(tasks["options"].get("nativeNames").is_none());
    for key in ["mcp", "lsp", "dap", "extensions"] {
        assert!(list.get(key).is_none(), "{list}");
    }
    assert!(!tasks.to_string().contains("sensitive-program"));
    assert!(!list.to_string().contains("sensitive-program"));
    let raw = get(&server, "/api/suites/broken").await;
    assert_eq!(raw["id"], "broken");
    assert_eq!(raw["files"]["suite.json"]["text"], damaged);
    assert!(raw["files"]["suite.json"]["hash"].is_string());
    assert_eq!(fs::read_to_string(directory.join("suites.json")).unwrap(), "not a catalog");
    assert_eq!(fs::read(unreadable.join("mcp.json")).unwrap(), [0xff, 0xfe]);
    assert!(!config.suites.generated_directory.exists());
    let repair = definition("broken", json!({"name":"Tools","harness":"pi","codemode":"only"}), &raw["files"]["suite.json"]["hash"]);
    let repaired = api(&server, "PUT", "/api/suites/broken", Some(repair), 200).await;
    assert!(repaired["suites"].as_array().unwrap().contains(&json!({
        "suiteType":"feature","id":"broken","name":"Tools","harness":"pi","codemode":"only","skills":[],"extensions":[],"prompts":[]
    })));
    let raw = get(&server, "/api/suites/bad-native").await;
    assert_eq!(raw["files"]["dap.json"]["text"], "{not valid JSON");
    let remove = json!({"id":"bad-native", "files":{"dap.json":{"hash":raw["files"]["dap.json"]["hash"], "text":""}}});
    let repaired = api(&server, "PUT", "/api/suites/bad-native", Some(remove), 200).await;
    assert_eq!(repaired["errors"].as_array().unwrap().len(), 1);
    assert_eq!(repaired["errors"][0]["id"], "invalid-utf8");
    assert!(!native.join("dap.json").exists());
    assert_eq!(fs::read_to_string(good.join("mcp.json")).unwrap(), mcp);
}

#[tokio::test]
async fn setup_returns_only_existing_setup_text_and_requires_a_brick() {
    let root = TempDir::new("Brick setup documents");
    let config = config(&root);
    let suite = write_suite(&config.suites.directory, "tools", json!({"name":"Tools", "harness":"omp"}));
    fs::write(suite.join("setup.md"), "not a Brick document").unwrap();
    let server = TestServer::start(&config).await;
    for (method, route) in [("GET", "/api/suites/tools/setup"), ("POST", "/api/suites/tools/check")] {
        assert_eq!(api(&server, method, route, None, 404).await["code"], "unknown-endpoint");
    }
    let path = "/api/bricks/tools/setup";
    api(&server, "GET", path, None, 404).await;
    api(&server, "POST", "/api/bricks/tools/check", None, 404).await;
    write_brick(&root, "tools", json!({"name":"Tools", "harnesses":["omp"]}), Value::Null);
    definitions::reload(&server).await;
    let package = root.path().join("bricks/tools");
    fs::write(package.join("private.md"), "not a setup file").unwrap();
    let catalog = get(&server, "/api/bricks").await;
    assert_eq!(get(&server, path).await, json!({"files":{}}));
    assert!(!package.join("setup.toml").exists());
    assert!(!package.join("setup.md").exists());

    fs::write(package.join("setup.toml"), "").unwrap();
    assert_eq!(get(&server, path).await, json!({"files":{"setup.toml":""}}));
    let toml = "# 待修复\r\n[broken\r\n";
    let markdown = "初始化  \r\n\t保留缩进\r\n";
    fs::write(package.join("setup.toml"), toml).unwrap();
    fs::write(package.join("setup.md"), markdown).unwrap();
    assert_eq!(get(&server, path).await, json!({"files":{"setup.toml":toml,"setup.md":markdown}}));
    assert_eq!(get(&server, "/api/bricks").await, catalog);
    for file in ["setup.toml", "setup.md"] {
        let dir = package.join(file);
        fs::remove_file(&dir).unwrap();
        fs::create_dir(&dir).unwrap();
        api(&server, "GET", path, None, 400).await;
        fs::remove_dir(dir).unwrap();
    }
    api(&server, "GET", "/api/bricks/bad.id/setup", None, 400).await;
    api(&server, "POST", "/api/bricks/bad.id/check", None, 400).await;
}

#[tokio::test]
async fn package_edits_preserve_raw_native_bytes_and_delete_only_managed_files() {
    let root = TempDir::new("raw native documents");
    let config = config(&root);
    let server = TestServer::start(&config).await;
    let suite = "{\n  \"name\": \"调试\", \"harness\": \"omp\"\n}\n";
    let mcp = "{\r\n  \"mcpServers\": {\"tool\": {\"command\": \"my-tool\"}}, \"extra\": 1\r\n}\r\n";
    let lsp = r#"{ "servers": {"rust": {"future": [1,2]}}, "more": true }"#;
    let dap = r#"{"adapters":{"rust":{"command":"./debug","native":{"extra":true}}}}"#;
    let payload = json!({"id":"tools", "files":{
        "suite.json":{"text":suite,"hash":null}, "mcp.json":{"text":mcp,"hash":null},
        "lsp.json":{"text":lsp,"hash":null}, "dap.json":{"text":dap,"hash":null}
    }});
    let list = api(&server, "POST", "/api/suites", Some(payload.clone()), 200).await;
    assert_eq!(list, get(&server, "/api/suites").await);
    assert_eq!(list["nativeNames"], json!({"tools":{"mcp":["tool"],"lsp":["rust"],"dap":["rust"]}}));
    assert_eq!(features(&list), json!([{"suiteType":"feature","id":"tools","name":"调试","harness":"omp","skills":[],"extensions":[]}]));
    assert_eq!(list["errors"], json!([]));
    api(&server, "POST", "/api/suites", Some(payload), 409).await;
    let path = "/api/suites/tools";
    let package = config.suites.directory.join("tools");
    fs::create_dir(package.join("skills")).unwrap();
    fs::write(package.join("skills/SKILL.md"), "owned by user").unwrap();
    fs::write(package.join("private.json"), "unmanaged").unwrap();
    let raw = get(&server, path).await;
    assert_eq!(raw["files"].as_object().unwrap().len(), 4);
    for (file, text) in [("suite.json", suite), ("mcp.json", mcp), ("lsp.json", lsp), ("dap.json", dap)] {
        assert_eq!(raw["files"][file]["text"], text);
        assert!(raw["files"][file]["hash"].is_string());
        assert_eq!(fs::read_to_string(package.join(file)).unwrap(), text);
    }
    let update = json!({"id":"tools", "files":{"lsp.json":{"text":"", "hash":raw["files"]["lsp.json"]["hash"]}}});
    let removed = api(&server, "PUT", path, Some(update), 200).await;
    assert_eq!(removed["nativeNames"], json!({"tools":{"mcp":["tool"],"dap":["rust"]}}));
    assert!(!package.join("lsp.json").exists());
    assert!(get(&server, path).await["files"].get("lsp.json").is_none());
    let edited = "{ \"servers\": {}, \"extra\": \"新配置\" }\n";
    let add = json!({"id":"tools", "files":{"lsp.json":{"text":edited,"hash":null}}});
    let empty = api(&server, "PUT", path, Some(add), 200).await;
    assert_eq!(empty["nativeNames"], removed["nativeNames"]);
    assert_eq!(fs::read_to_string(package.join("lsp.json")).unwrap(), edited);
    assert_eq!(fs::read_to_string(package.join("suite.json")).unwrap(), suite);
    assert_eq!(fs::read_to_string(package.join("mcp.json")).unwrap(), mcp);
    assert_eq!(fs::read_to_string(package.join("dap.json")).unwrap(), dap);
    for file in ["tasks.json", "setup.toml", "setup.md"] {
        assert!(!package.join(file).exists(), "created {file} without a declaration");
    }
    fs::write(package.join("tasks.json"), r#"{"tasks":[]}"#).unwrap();
    fs::write(package.join("setup.toml"), "[features.debug.config]\nfeatures.brick.dap.debug = '/*unset*/'\n").unwrap();
    fs::write(package.join("setup.md"), "Install the debugger.").unwrap();
    let preview = get(&server, "/api/suites/tools/removal").await;
    assert_eq!(preview["removed"], json!([]));
    assert_eq!(preview["retained"], json!([]));
    assert_eq!(preview["unreadable"], json!([]));
    let revision = preview["revision"].as_str().unwrap();
    assert!(!revision.is_empty());
    api(&server, "DELETE", path, None, 400).await;
    api(&server, "DELETE", path, Some(json!({})), 400).await;
    assert_eq!(fs::read_to_string(package.join("suite.json")).unwrap(), suite);
    fs::write(package.join("setup.toml"), "# edited after preview").unwrap();
    fs::write(package.join("setup.md"), "Updated instructions").unwrap();
    let deleted = api(&server, "DELETE", path, Some(json!({"revision":revision})), 200).await;
    assert_eq!(features(&deleted), json!([]));
    assert_eq!(deleted["errors"], json!([]));
    assert_eq!(deleted["fixedExtensions"], list["fixedExtensions"]);
    assert!(deleted.get("nativeNames").is_none());
    api(&server, "GET", path, None, 404).await;
    for file in ["suite.json", "mcp.json", "lsp.json", "dap.json", "tasks.json"] {
        assert!(!package.join(file).exists());
    }
    assert_eq!(fs::read_to_string(package.join("setup.toml")).unwrap(), "# edited after preview");
    assert_eq!(fs::read_to_string(package.join("setup.md")).unwrap(), "Updated instructions");
    assert_eq!(fs::read_to_string(package.join("private.json")).unwrap(), "unmanaged");
    assert_eq!(fs::read_to_string(package.join("skills/SKILL.md")).unwrap(), "owned by user");
}

#[tokio::test]
async fn removal_rejects_non_regular_managed_paths_before_deleting_any_files() {
    let root = TempDir::new("protected Suite files");
    let config = config(&root);
    let server = TestServer::start(&config).await;
    for (index, blocked) in ["tasks.json", "lsp.json", "dap.json"].iter().enumerate() {
        let id = format!("protected-{index}");
        let package = write_suite(&config.suites.directory, &id, json!({"name":"Protected", "harness":"omp"}));
        let definition = fs::read(package.join("suite.json")).unwrap();
        let mcp = r#"{"mcpServers":{}}"#;
        fs::write(package.join("mcp.json"), mcp).unwrap();
        definitions::reload(&server).await;
        let path = format!("/api/suites/{id}");
        let preview = get(&server, &format!("{path}/removal")).await;
        let dir = package.join(blocked);
        fs::create_dir(&dir).unwrap();
        fs::write(dir.join("keep"), "private").unwrap();
        let deletion = json!({"revision":preview["revision"].as_str().unwrap()});
        let error = api(&server, "DELETE", &path, Some(deletion), 400).await;
        assert_eq!(error["code"], "invalid-suite");
        assert_eq!(fs::read(package.join("suite.json")).unwrap(), definition);
        assert_eq!(fs::read_to_string(package.join("mcp.json")).unwrap(), mcp);
        assert_eq!(fs::read_to_string(dir.join("keep")).unwrap(), "private");
    }
}

#[tokio::test]
async fn file_hashes_detect_stale_edits_before_any_write_and_allow_independent_changes() {
    let root = TempDir::new("per file Suite conflicts");
    let config = config(&root);
    let package = write_suite(&config.suites.directory, "a", json!({"harness":"omp","name":"One"}));
    let server = TestServer::start(&config).await;
    let path = "/api/suites/a";
    let original = get(&server, path).await;
    let rename = definition("a", json!({"harness":"omp","name":"Two"}), &original["files"]["suite.json"]["hash"]);
    let add = json!({"id":"a", "files":{"mcp.json":{"text":"{\"mcpServers\":{}}", "hash":null}}});
    let (first, second) = tokio::join!(
        api(&server, "PUT", path, Some(rename.clone()), 200),
        api(&server, "PUT", path, Some(add.clone()), 200)
    );
    assert_eq!(first["suites"][0]["name"], "Two");
    assert_eq!(second["errors"], json!([]));
    let latest = get(&server, path).await;
    assert_eq!(latest["files"]["suite.json"]["text"], rename["files"]["suite.json"]["text"]);
    assert_eq!(latest["files"]["mcp.json"]["text"], add["files"]["mcp.json"]["text"]);
    let mut batch = definition("a", json!({"harness":"omp","name":"Never saved"}), &latest["files"]["suite.json"]["hash"]);
    batch["files"]["mcp.json"] = json!({"text":"", "hash":latest["files"]["mcp.json"]["hash"]});
    batch["files"]["dap.json"] = json!({"text":"{\"adapters\":{}}", "hash":null});
    // A whitespace-only change is still an external edit to raw bytes.
    let outside = "{\"mcpServers\":{}}\n";
    fs::write(package.join("mcp.json"), outside).unwrap();
    let missing_hash = json!({"id":"a","files":{"lsp.json":{"text":"{\"servers\":{}}"}}});
    api(&server, "PUT", path, Some(missing_hash), 400).await;
    assert_eq!(get(&server, path).await, latest);
    for draft in [rename, add, batch] {
        let conflict = api(&server, "PUT", path, Some(draft), 409).await;
        assert_eq!(conflict["code"], "suite-conflict");
        assert!(!conflict["message"].as_str().unwrap().is_empty());
        assert_eq!(get(&server, path).await, latest);
    }
    assert_eq!(fs::read_to_string(package.join("mcp.json")).unwrap(), outside);
    definitions::reload(&server).await;
    let external = get(&server, path).await;
    assert_ne!(external["files"]["mcp.json"]["hash"], latest["files"]["mcp.json"]["hash"]);
    let mut overwrite = definition("a", json!({"harness":"omp","name":"Three"}), &latest["files"]["suite.json"]["hash"]);
    overwrite["files"]["mcp.json"] = external["files"]["mcp.json"].clone();
    fs::remove_file(package.join("mcp.json")).unwrap();
    api(&server, "PUT", path, Some(overwrite), 409).await;
    assert!(!package.join("mcp.json").exists());
    assert_eq!(get(&server, path).await["files"]["suite.json"], latest["files"]["suite.json"]);
}

#[tokio::test]
async fn same_version_concurrent_edits_have_one_winner() {
    let root = TempDir::new("concurrent Suite saves");
    let config = config(&root);
    write_suite(&config.suites.directory, "a", json!({"harness":"omp","name":"Original"}));
    let server = TestServer::start(&config).await;
    let path = "/api/suites/a";
    let saved = get(&server, path).await;
    let edit = |name: &str| definition("a", json!({"harness":"omp","name":name}), &saved["files"]["suite.json"]["hash"]).to_string();
    let a = edit("First");
    let b = edit("Second");
    let (left, right) = tokio::join!(
        request_json_over_tcp(server.addr(), "PUT", path, Some(&a)),
        request_json_over_tcp(server.addr(), "PUT", path, Some(&b))
    );
    let winner = match (left.status, right.status) {
        (200, 409) => "First",
        (409, 200) => "Second",
        _ => panic!("{left:?} {right:?}"),
    };
    assert_eq!(get(&server, "/api/suites").await["suites"][0]["name"], winner);
}

#[tokio::test]
async fn suite_ids_are_harness_independent_but_validated_on_reads_and_writes() {
    let root = TempDir::new("Suite identifier boundaries");
    let config = config(&root);
    let server = TestServer::start(&config).await;
    assert_eq!(features(&get(&server, "/api/suites").await), json!([]));
    assert!(!config.suites.directory.exists());
    let omp = json!({"name":"Shared","harness":"omp"});
    let pi = json!({"name":"Shared","harness":"pi","codemode":"only"});
    for id in ["", " ", "../escape", "folder/name", "folder\\name", "tools.name", "工具"] {
        api(&server, "POST", "/api/suites", Some(definition(id, omp.clone(), &Value::Null)), 400).await;
    }
    assert!(!root.path().join("escape").exists());
    for (id, value) in [("Plain_1-pi", &omp), ("other-omp", &pi)] {
        let create = definition(id, value.clone(), &Value::Null);
        let list = api(&server, "POST", "/api/suites", Some(create), 200).await;
        let suite = list["suites"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap();
        assert_eq!(suite["name"], "Shared");
        assert_eq!(suite["harness"], value["harness"]);
    }
    let path = "/api/suites/Plain_1-pi";
    let before = get(&server, path).await;
    let hash = &before["files"]["suite.json"]["hash"];
    for draft in [definition("other-omp", omp, hash), definition("Plain_1-pi", pi, hash)] {
        api(&server, "PUT", path, Some(draft), 400).await;
    }
    assert_eq!(get(&server, path).await, before);
    let mut escape = json!({"id":"Plain_1-pi", "files":{}});
    for file in ["../suite.json", "other.txt", "private.json", "sub/suite.json", "setup.toml", "setup.md"] {
        escape["files"] = json!({(file):{"text":"{}","hash":null}});
        api(&server, "PUT", path, Some(escape.clone()), 400).await;
    }
    assert!(!config.suites.directory.join("suite.json").exists());
    assert_eq!(get(&server, path).await, before);
}

#[tokio::test]
async fn feature_metadata_survives_composition_edits_and_reload_without_changing_resources() {
    let root = TempDir::new("Feature metadata");
    let config = config(&root);
    write_brick(&root, "shared", json!({
        "name":"Shared", "harnesses":["pi","omp"], "icon":"staff", "description":"Brick", "skills":["shared"]
    }), Value::Null);
    let server = TestServer::start(&config).await;
    for (id, icon) in [("pi", "samurai"), ("omp", "future-class")] {
        let path = format!("/api/suites/{id}");
        let mut value = json!({
            "name":"Review", "harness":id, "icon":icon, "description":"  代码审查\n<本地>  ", "bricks":["shared"]
        });
        if id == "pi" { value["codemode"] = json!("on"); }
        let created = api(&server, "POST", "/api/suites", Some(definition(id, value.clone(), &Value::Null)), 200).await;
        let suite = created["suites"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap();
        assert_eq!(suite["icon"], icon);
        assert_eq!(suite["description"], value["description"]);
        assert_eq!(suite["skills"], json!(["shared"]));
        let before = get(&server, &path).await;
        value["description"] = json!("更新场景");
        let edit = definition(id, value.clone(), &before["files"]["suite.json"]["hash"]);
        api(&server, "PUT", &path, Some(edit), 200).await;
        definitions::reload(&server).await;
        let after = get(&server, &path).await;
        assert_eq!(after["files"]["suite.json"]["text"], value.to_string());
        assert_eq!(after["composition"], before["composition"]);
        assert_eq!(after["effectiveComposition"], before["effectiveComposition"]);
        let tasks = get(&server, "/api/tasks").await;
        let option = tasks["options"]["suites"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap();
        assert_eq!(option["description"], value["description"]);
        assert_eq!(option["icon"], icon);
    }
}

#[tokio::test]
async fn suite_rejects_wrong_harness_fields_and_legacy_wire_shape() {
    let root = TempDir::new("strict portable definitions");
    let config = config(&root);
    let server = TestServer::start(&config).await;
    let omp = json!({"name":"Tools","harness":"omp", "skills":["individual skill", "set"]});
    let pi = json!({"name":"Tools","harness":"pi","codemode":"only", "skills":["a/b"], "prompts":["template.md"]});
    for (id, value) in [("omp", &omp), ("pi", &pi)] {
        let list = api(&server, "POST", "/api/suites", Some(definition(id, value.clone(), &Value::Null)), 200).await;
        let saved = list["suites"].as_array().unwrap().iter().find(|s| s["id"] == id).unwrap();
        assert_eq!(saved["skills"], value["skills"]);
        assert_eq!(saved["prompts"], value["prompts"]);
    }
    let mut missing = pi.clone();
    missing.as_object_mut().unwrap().remove("codemode");
    let mut invalid = vec![("pi", missing)];
    for (id, key, value) in [
        ("omp", "name", json!(" \t")), ("omp", "id", json!("omp")), ("omp", "harness", json!("other")),
        ("omp", "skills", json!([{"kind":"skill", "path":"file"}])), ("pi", "skills", json!([""])),
        ("pi", "skills", json!({"pi":[]})), ("omp", "extensions", json!([42])),
        ("omp", "prompts", json!([])), ("omp", "codemode", json!("on")),
        ("omp", "description", json!({})), ("pi", "description", Value::Null),
        ("omp", "icon", Value::Null), ("pi", "icon", json!(["knight"])),
        ("pi", "codemode", json!(null)), ("pi", "codemode", json!("off")), ("pi", "codemode", json!(false)),
        ("pi", "prompts", json!([{}])), ("pi", "lsp", json!([])), ("omp", "dap", json!([])),
        ("omp", "mcp", json!(["central"])), ("omp", "harnesses", json!(["omp"])),
        ("pi", "skills", json!(["a", "a"])), ("omp", "extensions", json!(["a", "a"])),
        ("pi", "prompts", json!(["a", "a"])),
    ] {
        let mut draft = if id == "omp" { omp.clone() } else { pi.clone() };
        draft[key] = value;
        invalid.push((id, draft));
    }
    for (id, draft) in invalid {
        let path = format!("/api/suites/{id}");
        let before = get(&server, &path).await;
        let update = definition(id, draft.clone(), &before["files"]["suite.json"]["hash"]);
        let create = definition("invalid", draft, &Value::Null);
        for (method, url, payload) in [("POST", "/api/suites", create), ("PUT", path.as_str(), update)] {
            let error = api(&server, method, url, Some(payload), 400).await;
            assert_eq!(error["code"], "invalid-suite");
        }
        assert_eq!(get(&server, &path).await, before);
    }
    assert!(!config.suites.directory.join("invalid/suite.json").exists());
    let before = get(&server, "/api/suites/pi").await;
    let mut on = pi;
    on["codemode"] = json!("on");
    let update = definition("pi", on, &before["files"]["suite.json"]["hash"]);
    let list = api(&server, "PUT", "/api/suites/pi", Some(update), 200).await;
    assert!(list["suites"].as_array().unwrap().iter().any(|s| s["id"] == "pi" && s["codemode"] == "on"));
}

#[tokio::test]
async fn invalid_native_documents_do_not_publish_a_partial_package() {
    let root = TempDir::new("native document types");
    let config = config(&root);
    let server = TestServer::start(&config).await;
    for (harness, file, text) in [
        ("omp", "mcp.json", "{"), ("pi", "mcp.json", "{}"),
        ("omp", "mcp.json", r#"{"mcpServers":{"tool":null}}"#),
        ("omp", "lsp.json", r#"{"servers":[{}]}"#), ("omp", "dap.json", r#"{"adapters":{"a":false}}"#),
        ("pi", "lsp.json", r#"{"servers":{}}"#), ("pi", "dap.json", r#"{"adapters":{}}"#),
    ] {
        let mut suite = json!({"name":"Tools","harness":harness});
        if harness == "pi" { suite["codemode"] = json!("on"); }
        let mut payload = definition("invalid", suite, &Value::Null);
        payload["files"][file] = json!({"text":text, "hash":null});
        api(&server, "POST", "/api/suites", Some(payload), 400).await;
        let package = config.suites.directory.join("invalid");
        assert!(!package.join(file).exists());
        assert!(!package.join("suite.json").exists());
    }
    let package = write_suite(&config.suites.directory, "tools", json!({"name":"Keep","harness":"omp"}));
    definitions::reload(&server).await;
    let before = get(&server, "/api/suites/tools").await;
    let mut draft = definition("tools", json!({"name":"Discard","harness":"omp"}), &before["files"]["suite.json"]["hash"]);
    draft["files"]["mcp.json"] = json!({"text":"not JSON", "hash":null});
    api(&server, "PUT", "/api/suites/tools", Some(draft), 400).await;
    assert_eq!(get(&server, "/api/suites/tools").await, before);
    assert!(!package.join("mcp.json").exists());
    let remove = json!({"id":"tools", "files":{"suite.json":{"text":"", "hash":before["files"]["suite.json"]["hash"]}}});
    api(&server, "PUT", "/api/suites/tools", Some(remove), 400).await;
    assert_eq!(get(&server, "/api/suites/tools").await, before);
}

#[tokio::test]
async fn native_file_edits_require_same_host() {
    let root = TempDir::new("Suite mutation origin");
    let config = config(&root);
    let server = TestServer::start(&config).await;
    let create = definition("tools", json!({"name":"Tools","harness":"omp"}), &Value::Null).to_string();
    let edit = json!({"id":"tools","files":{"mcp.json":{"text":"{\"mcpServers\":{}}","hash":null}}}).to_string();
    let origin = format!("http://{}", server.addr());
    for (method, path, body, file) in [("POST", "/api/suites", create, "suite.json"), ("PUT", "/api/suites/tools", edit, "mcp.json")] {
        let request = |host| common::request_json_with_origin(server.addr(), method, path, Some(&body), Some(host));
        let rejected = request("http://foreign.example").await;
        assert_eq!(rejected.status, 403, "{}", rejected.body);
        let file = config.suites.directory.join("tools").join(file);
        assert!(!file.exists());
        let accepted = request(&origin).await;
        assert_eq!(accepted.status, 200, "{}", accepted.body);
        assert!(file.is_file());
    }
}

#[tokio::test]
async fn environment_checks_each_brick_once_without_hosts_or_suite_resources() {
    use std::time::Duration;
    let root = TempDir::new("Brick dependency reports");
    let config = config(&root);
    fs::write(root.path().join("setup.toml"), r#"[core.node.executable]
type = 'command'
command = 'node'
[core.pi.executable]
type = 'file'
entry = 'missing-pi.exe'
"#).unwrap();
    let marker = root.path().join("probes");
    let setup = format!(r#"[features.runner.executable]
type = 'command'
command = 'node'
check_params = ['-e', 'require("node:fs").appendFileSync(process.argv[1], "checked")', {}]
[features.runner.config]
features.runner.workspace = 'tools'
"#, json!(marker));
    fs::create_dir(root.path().join("tools")).unwrap();
    for id in ["shared", "unused"] {
        write_brick(&root, id, json!({"name":id,"harnesses":["pi","omp"]}), json!({
            "tool":{"command":"${environment.features.runner}","cwd":"${features.runner.workspace}"}
        }));
        fs::write(root.path().join("bricks").join(id).join("setup.toml"), &setup).unwrap();
    }
    write_brick(&root, "undeclared", json!({
        "name":"Missing ownership", "harnesses":["omp"], "skills":["${features.runner.workspace}"]
    }), Value::Null);
    for id in ["first", "second"] {
        write_suite(&config.suites.directory, id, json!({
            "name":id,"harness":"omp","bricks":["shared"],"skills":["missing-suite-resource"]
        }));
    }
    let config = common::load_local_config(config, root.path(), "features.runner.workspace = 'tools'");
    let server = TestServer::start(&config).await;
    let initial = get(&server, "/api/config/environment").await;
    assert!(initial.get("suites").is_none());
    let bricks = initial["bricks"].as_array().unwrap();
    let ids: Vec<_> = bricks.iter().map(|b| b["id"].as_str().unwrap()).collect();
    assert!(ids.windows(2).all(|pair| pair[0] < pair[1]), "{ids:?}");
    let catalog = get(&server, "/api/bricks").await;
    let mut expected: Vec<_> = catalog["bricks"].as_array().unwrap().iter().map(|b| b["id"].as_str().unwrap()).collect();
    expected.sort_unstable();
    assert_eq!(ids, expected);
    assert!(ids.contains(&"omp-connect-argo"));
    let runner = initial["dependencies"].as_array().unwrap().iter().find(|d| d["key"] == "features.runner").unwrap();
    assert_eq!(runner["sources"], json!(["shared", "unused"]));
    assert_eq!(runner["thirdParty"], true);
    assert_eq!(get(&server, "/api/bricks/unused/setup").await["files"]["setup.toml"], setup);
    assert_eq!(api(&server, "POST", "/api/bricks/unused/check", None, 200).await, json!({"warnings":[]}));
    let undeclared = api(&server, "POST", "/api/bricks/undeclared/check", None, 200).await;
    assert!(undeclared["warnings"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().contains("features.runner.workspace")), "{undeclared}");
    assert!(!marker.exists());

    assert!(initial["confirmation"].is_string());
    let confirmed = json!({"confirmation":initial["confirmation"]});
    let started = api(&server, "POST", "/api/config/environment/check", Some(confirmed), 200).await;
    assert_eq!(started["bricks"], initial["bricks"]);
    assert!(started.get("suites").is_none());
    let done = tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let report = get(&server, "/api/config/environment").await;
            if report["running"] == false { break report; }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }).await.expect("environment check did not finish");
    assert_eq!(fs::read_to_string(marker).unwrap(), "checked");
    assert!(done["dependencies"].as_array().unwrap().iter().any(|d| d["key"] == "core.pi" && d["state"] == "failed"), "{done}");
    let results = done["bricks"].as_array().unwrap();
    assert_eq!(results.iter().map(|b| b["id"].as_str().unwrap()).collect::<Vec<_>>(), ids);
    for id in ["shared", "unused"] {
        let brick = results.iter().find(|b| b["id"] == id).unwrap();
        assert_eq!(*brick, json!({"id":id,"name":id,"dependencies":["features.runner"],"issues":[],"state":"passed"}));
    }
    let invalid = results.iter().find(|b| b["id"] == "undeclared").unwrap();
    assert_eq!(invalid["state"], "invalid", "{invalid}");
    assert!(invalid["issues"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().contains("features.runner.workspace")), "{invalid}");
}

#[tokio::test]
async fn malformed_brick_setup_keeps_resources_but_requires_restart_to_repair_dependencies() {
    let root = TempDir::new("invalid Brick setup");
    let config = config(&root);
    write_brick(&root, "tools", json!({"name":"Tools","harnesses":["omp"],"skills":["before"]}), Value::Null);
    let setup = root.path().join("bricks/tools/setup.toml");
    fs::write(&setup, "[features.partial.executable]\ntype='command'\ncommand='node'\n[broken").unwrap();
    fs::create_dir(root.path().join("before")).unwrap();
    fs::create_dir(root.path().join("after")).unwrap();
    write_suite(&config.suites.directory, "work", json!({"name":"Work","harness":"omp","bricks":["tools"]}));
    let config = common::load_local_config(config, root.path(), "");
    let server = TestServer::start(&config).await;
    let check = "/api/bricks/tools/check";
    let warnings = api(&server, "POST", check, None, 200).await;
    assert!(warnings["warnings"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().contains("TOML")), "{warnings}");
    let report = get(&server, "/api/config/environment").await;
    assert!(!report["dependencies"].as_array().unwrap().iter().any(|d| d["key"] == "features.partial"));
    assert!(report["bricks"].as_array().unwrap().iter().any(|b| b["id"] == "tools" && b["state"] == "invalid"));
    let suite = get(&server, "/api/suites/work").await;
    assert_eq!(suite["composition"]["skills"][0], json!({"brickId":"tools","suiteId":"work","path":"before"}));

    fs::write(&setup, "[features.repaired.executable]\ntype='command'\ncommand='node'").unwrap();
    write_brick(&root, "tools", json!({"name":"Tools","harnesses":["omp"],"skills":["after"]}), Value::Null);
    definitions::reload(&server).await;
    let updated = get(&server, "/api/suites/work").await;
    assert_eq!(updated["composition"]["skills"][0]["path"], "after");
    assert_eq!(api(&server, "POST", check, None, 200).await, warnings);
    drop(server);
    let restarted = pi_argonauts::Config::load(&root.path().join("pi-argonauts.toml")).unwrap();
    let server = TestServer::start(&restarted).await;
    assert_eq!(api(&server, "POST", check, None, 200).await, json!({"warnings":[]}));
    let report = get(&server, "/api/config/environment").await;
    let tools = report["bricks"].as_array().unwrap().iter().find(|b| b["id"] == "tools").unwrap();
    assert_eq!(tools["dependencies"], json!(["features.repaired"]));
}

#[tokio::test]
async fn check_reports_only_saved_declared_paths_and_never_generates_or_rewrites_files() {
    let root = TempDir::new("Brick path checks");
    let config = config(&root);
    write_brick(&root, "checked", json!({
        "name":"Checks", "harnesses":["pi"], "skills":["existing", "missing-skills"],
        "extensions":["missing-extension.ts"], "prompts":["missing-template.md"]
    }), Value::Null);
    fs::create_dir_all(root.path().join("existing/broken/SKILL.md")).unwrap();
    fs::write(root.path().join("bricks/checked/missing-extension.ts"), "not a fallback").unwrap();
    write_suite(&config.suites.directory, "work", json!({
        "name":"Work", "harness":"pi", "codemode":"on", "bricks":["checked"], "skills":["other-missing"]
    }));
    let server = TestServer::start(&config).await;
    let path = "/api/bricks/checked/check";
    let before = get(&server, "/api/bricks").await;
    api(&server, "POST", path, Some(json!({"files":{}})), 400).await;
    api(&server, "POST", &format!("{path}?probe=true"), None, 400).await;
    let result = api(&server, "POST", path, None, 200).await;
    let warnings = result["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 3, "{result}");
    for missing in ["missing-skills", "missing-extension.ts", "missing-template.md"] {
        assert!(warnings.iter().any(|warning| warning.as_str().unwrap().contains(missing)), "{result}");
    }
    assert_eq!(get(&server, "/api/bricks").await, before);
    fs::create_dir(root.path().join("missing-skills")).unwrap();
    fs::write(root.path().join("missing-extension.ts"), "").unwrap();
    fs::write(root.path().join("missing-template.md"), "").unwrap();
    assert_eq!(api(&server, "POST", path, None, 200).await, json!({"warnings":[]}));
    assert!(!config.suites.generated_directory.exists());
    assert_eq!(get(&server, "/api/bricks").await, before);
}

#[tokio::test]
async fn cwd_skills_are_unbound_during_checks_and_do_not_define_a_machine_root() {
    let root = TempDir::new("Brick cwd scope");
    let config = config(&root);
    let entry = "${cwd}/project";
    write_brick(&root, "checked", json!({
        "name":"Checks", "harnesses":["pi"], "skills":[entry, "${cwd}", "${cwd}bad"],
        "extensions":[entry], "prompts":[entry]
    }), json!({"tool":{"cwd":entry,"args":[entry]}}));
    let roots = root.path().join("roots.toml");
    fs::write(&roots, format!("[core.roots]\nproject = '{entry}'\n")).unwrap();
    let roots = pi_argonauts::paths::Roots::load(&roots).unwrap();
    let error = roots.resolve(std::path::Path::new("${core.roots.project}"), root.path()).unwrap_err();
    assert!(error.to_string().contains("core.roots.project → cwd"), "{error}");
    let server = TestServer::start(&config).await;
    let result = api(&server, "POST", "/api/bricks/checked/check", None, 200).await;
    let warnings = result["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 4, "{result}");
    for field in ["skills「${cwd}bad」", "extensions", "prompts", "tool.cwd"] {
        assert!(warnings.iter().any(|warning| warning.as_str().unwrap().contains(field)), "{result}");
    }
}

#[tokio::test]
async fn check_reports_native_commands_unresolved_roots_and_malformed_files_without_executing() {
    let root = TempDir::new("native configuration diagnostics");
    let config = config(&root);
    write_brick(&root, "tools", json!({"name":"Tools", "harnesses":["omp"]}), json!({
        "tool":{"cwd":"missing-work", "args":["./literal"]}
    }));
    let package = root.path().join("bricks/tools");
    fs::write(package.join("lsp.json"), r#"{"servers":{"rust":{"command":"./missing-lsp.exe"}}}"#).unwrap();
    fs::write(package.join("dap.json"), r#"{"adapters":{"debug":{"command":"${core.roots.unbound}/adapter.exe"}}}"#).unwrap();
    let server = TestServer::start(&config).await;
    let path = "/api/bricks/tools/check";
    let result = api(&server, "POST", path, None, 200).await;
    let warnings = result["warnings"].as_array().unwrap();
    assert_eq!(warnings.len(), 3, "{result}");
    for text in ["missing-work", "missing-lsp.exe", "core.roots.unbound"] {
        assert!(warnings.iter().any(|warning| warning.as_str().unwrap().contains(text)), "{result}");
    }
    fs::write(package.join("dap.json"), "{broken").unwrap();
    assert_eq!(api(&server, "POST", path, None, 200).await, result);
    definitions::reload(&server).await;
    let result = api(&server, "POST", path, None, 200).await;
    assert!(result["warnings"].as_array().unwrap().iter().any(|warning| warning.as_str().unwrap().contains("dap.json")));
    assert_eq!(fs::read_to_string(package.join("dap.json")).unwrap(), "{broken");
    assert!(!config.suites.generated_directory.exists());
}

