use super::*;

fn raw(editor: &Value) -> Value {
    serde_json::from_str(editor["files"]["suite.json"]["text"].as_str().unwrap()).unwrap()
}

fn paths(composition: &Value, kind: &str) -> Vec<String> {
    composition[kind].as_array().unwrap().iter().map(|entry| entry["path"].as_str().unwrap().to_owned()).collect()
}

#[tokio::test]
async fn only_features_are_selectable_and_fixed_identities_are_protected() {
    let root = TempDir::new("fixed identities");
    let config = config(&root);
    let server = TestServer::start(&config).await;
    let list = get(&server, "/api/suites").await;
    assert_eq!(list["suites"].as_array().unwrap().len(), 4);
    assert!(list.get("fixedExtensions").is_none());
    assert_eq!(get(&server, "/api/tasks").await["options"]["suites"], json!([]));
    for host in ["pi", "omp"] {
        for kind in ["system", "common"] {
            let id = format!("{host}-{kind}");
            let path = format!("/api/suites/{id}");
            let editor = get(&server, &path).await;
            let mut value = raw(&editor);
            assert_eq!(editor["suiteType"], kind);
            assert_eq!(value["harness"], host);
            assert!(value.get("codemode").is_none());
            if kind == "common" {
                assert_eq!(value["bricks"], json!([format!("{host}-model-cost")]));
                for (key, text) in [("description", "Custom"), ("icon", "knight"), ("icon", "")] {
                    let mut changed = value.clone();
                    changed[key] = json!(text);
                    api(&server, "PUT", &path, Some(definition(&id, changed, &Value::Null)), 400).await;
                }
            } else {
                let entries = editor["composition"]["extensions"].as_array().unwrap();
                for capability in ["connect-argo", "herdr-agent-state", "node-agent", "chief-report"] {
                    assert!(entries.iter().any(|e| e["brickId"] == format!("{host}-{capability}") && e["condition"].is_string()));
                }
                api(&server, "PUT", &path, Some(definition(&id, value.clone(), &Value::Null)), 400).await;
            }
            api(&server, "POST", "/api/suites", Some(definition(&id, value.clone(), &Value::Null)), 400).await;
            api(&server, "DELETE", &path, Some(json!({"revision":"old"})), 400).await;
            value["name"] = json!("Renamed");
            api(&server, "PUT", &path, Some(definition(&id, value, &Value::Null)), 400).await;
            assert_eq!(get(&server, &path).await, editor);
        }
    }
    for field in ["suiteType", "storage", "owner"] {
        let fake = json!({"name":"Fake","harness":"omp",(field):"system"});
        api(&server, "POST", "/api/suites", Some(definition("fake", fake, &Value::Null)), 400).await;
    }
    assert!(!config.suites.directory.exists());
}

#[tokio::test]
async fn common_replaces_whole_drafts_and_recomposes_only_loaded_definitions() {
    let root = TempDir::new("shared drafts");
    let config = config(&root);
    for id in ["a", "b", "c"] {
        write_brick(&root, id, json!({"name":id,"harnesses":["pi"],"skills":[id,"${cwd}/skills"],"prompts":["x"]}), Value::Null);
    }
    let feature = json!({"name":"Work","harness":"pi","codemode":"only","bricks":["c","a"],"skills":["own","x"]});
    let dir = write_suite(&config.suites.directory, "work", feature.clone());
    write_suite(&config.suites.directory, "other", json!({"name":"Other","harness":"pi","codemode":"on"}));
    let original = fs::read(dir.join("suite.json")).unwrap();
    let server = TestServer::start(&config).await;
    let path = "/api/suites/pi-common";
    let before = get(&server, path).await;
    let hash = &before["files"]["suite.json"]["hash"];
    let mut first = definition("pi-common", json!({"name":"Pi Common","harness":"pi","bricks":["a","b","a","c"]}), hash);
    first["files"]["mcp.json"] = json!({"text":"{\"mcpServers\":{\"first\":{}}}","hash":null});
    api(&server, "PUT", path, Some(first), 200).await;
    let first = get(&server, path).await;
    assert_eq!(paths(&first["composition"], "skills"), ["b","${cwd}/skills","a","c"]);
    assert_eq!(raw(&first)["bricks"], json!(["a","b","a","c"]));
    write_brick(&root, "a", json!({"name":"A","harnesses":["pi"],"skills":["external"]}), Value::Null);
    let second = json!({"name":"Pi Common","harness":"pi","bricks":["a","b"],"skills":["shared"],"prompts":["x","y"]});
    api(&server, "PUT", path, Some(definition("pi-common", second.clone(), hash)), 200).await;
    assert!(get(&server, path).await["files"].get("mcp.json").is_none());
    let work = get(&server, "/api/suites/work").await;
    let combined = &work["effectiveComposition"];
    assert_eq!(paths(combined, "skills"), ["b","${cwd}/skills","shared","c","a","own","x"]);
    assert_eq!(paths(combined, "prompts"), ["x","y"]);
    assert_eq!(combined["skills"][0]["suiteId"], "pi-common");
    assert_eq!(combined["skills"][4]["suiteId"], "work");
    assert_eq!(combined["skills"][4]["brickId"], "a");
    assert_eq!(raw(&work), feature);
    assert_eq!(fs::read(dir.join("suite.json")).unwrap(), original);
    let other = get(&server, "/api/suites/other").await;
    assert_eq!(paths(&other["effectiveComposition"], "skills"), ["a","${cwd}/skills","b","shared"]);
    definitions::reload(&server).await;
    assert!(paths(&get(&server, "/api/suites/other").await["effectiveComposition"], "skills").contains(&"external".to_owned()));
    drop(server);
    let server = TestServer::start(&config).await;
    assert_eq!(raw(&get(&server, path).await), second);
    let empty = json!({"name":"Pi Common","harness":"pi"});
    api(&server, "PUT", path, Some(definition("pi-common", empty.clone(), hash)), 200).await;
    drop(server);
    let server = TestServer::start(&config).await;
    assert_eq!(raw(&get(&server, path).await), empty);
    assert_eq!(raw(&get(&server, "/api/suites/omp-common").await)["bricks"], json!(["omp-model-cost"]));
}

#[tokio::test]
async fn invalid_common_is_isolated_without_repairing_its_original_bytes() {
    let root = TempDir::new("common broken row");
    let config = config(&root);
    write_suite(&config.suites.directory, "work", json!({"harness":"omp","name":"Work","skills":["feature"]}));
    let server = TestServer::start(&config).await;
    let database = rusqlite::Connection::open(config.data_directory.join("pi-argonauts.db")).unwrap();
    let broken = json!({"suite.json":"{invalid JSON", "mcp.json":"unreadable"}).to_string();
    database.execute("UPDATE common_suites SET files=?1 WHERE harness='omp'", [&broken]).unwrap();
    let list = definitions::reload(&server).await;
    assert!(list["errors"].as_array().unwrap().iter().any(|error| error["id"] == "omp-common"));
    let common = get(&server, "/api/suites/omp-common").await;
    assert_eq!(common["files"]["suite.json"]["text"], "{invalid JSON");
    let work = get(&server, "/api/suites/work").await;
    let combined = &work["effectiveComposition"];
    assert_eq!(paths(combined, "skills"), ["feature"]);
    let paths = paths(combined, "extensions");
    assert!(paths.iter().any(|e| e.ends_with("omp-connect-argo.mjs")));
    assert!(!paths.iter().any(|e| e.contains("model-cost")));
    assert_eq!(database.query_row("SELECT files FROM common_suites WHERE harness='omp'", [], |row| row.get::<_,String>(0)).unwrap(), broken);
}

#[tokio::test]
async fn native_winners_replace_whole_entries_and_a_shared_package_uses_the_recipients_common() {
    let first = TempDir::new("sender");
    let second = TempDir::new("recipient");
    let sender = config(&first);
    let recipient = config(&second);
    let package = write_suite(&sender.suites.directory, "debug", json!({"harness":"omp","name":"Debug","bricks":["debugger"]}));
    let groups = [("lsp.json","servers","lspServers"),("dap.json","adapters","dapAdapters"),("mcp.json","mcpServers","mcpServers")];
    for (file, key, _) in groups {
        fs::write(package.join(file), json!({(key):{"replace":{"command":"feature"}}}).to_string()).unwrap();
    }
    for (root, deployment, marker) in [(&first,&sender,"sender-only"),(&second,&recipient,"recipient-only")] {
        write_brick(root, "debugger", json!({"name":"Debugger","harnesses":["omp"],"skills":["brick-content"]}), Value::Null);
        if marker == "recipient-only" {
            let target = deployment.suites.directory.join("debug");
            fs::create_dir_all(&target).unwrap();
            for entry in fs::read_dir(&package).unwrap() {
                let entry = entry.unwrap();
                let bytes = fs::read(entry.path()).unwrap();
                let text = std::str::from_utf8(&bytes).unwrap();
                assert!(!text.contains("sender-only") && !text.contains("brick-content") && !text.contains("omp-connect-argo"));
                fs::write(target.join(entry.file_name()), bytes).unwrap();
            }
        }
        let server = TestServer::start(deployment).await;
        let mut common = definition("omp-common", json!({"name":"OMP Common","harness":"omp","skills":[marker]}), &Value::Null);
        for (file, key, _) in groups {
            let doc = json!({(key):{"replace":{"command":"old","args":["old"]},"keep":{"command":marker}}});
            common["files"][file] = json!({"text":doc.to_string(),"hash":null});
        }
        api(&server, "PUT", "/api/suites/omp-common", Some(common), 200).await;
        let editor = get(&server, "/api/suites/debug").await;
        let effective = &editor["effectiveComposition"];
        assert_eq!(paths(effective, "skills"), [marker,"brick-content"]);
        for (_, _, key) in groups {
            assert_eq!(effective[key]["keep"], json!({"suiteId":"omp-common","config":{"command":marker}}));
            assert_eq!(effective[key]["replace"], json!({"suiteId":"debug","config":{"command":"feature"}}));
        }
    }
}

#[tokio::test]
async fn common_skips_invalid_bricks_and_builtin_collisions_never_replace_product_entries() {
    let root = TempDir::new("common faults");
    let config = config(&root);
    for (id, host) in [("good","omp"),("wrong","pi"),("omp-connect-argo","omp"),("borrowed","omp")] {
        let servers = if id == "borrowed" { json!({"cmd":{"command":"${environment.features.private}"}}) } else { Value::Null };
        write_brick(&root, id, json!({"name":id,"harnesses":[host],"skills":[id]}), servers);
    }
    let path = root.path().join("bricks/omp-connect-argo/brick.json");
    let original = fs::read(&path).unwrap();
    fs::write(path.with_file_name("setup.md"), "shadowed instructions").unwrap();
    let server = TestServer::start(&config).await;
    assert_eq!(get(&server, "/api/bricks/omp-connect-argo/setup").await, json!({"files":{}}));
    assert_eq!(api(&server, "POST", "/api/bricks/omp-connect-argo/check", None, 200).await, json!({"warnings":[]}));
    let list = get(&server, "/api/bricks").await;
    assert_eq!(list["errors"][0]["id"], "omp-connect-argo");
    let builtin = list["bricks"].as_array().unwrap().iter().find(|b| b["id"] == "omp-connect-argo").unwrap();
    assert_eq!(builtin["brickType"], "builtin");
    assert_eq!(builtin["extensions"], json!(["lib/extensions/omp-connect-argo.mjs"]));
    assert_eq!(fs::read(path).unwrap(), original);
    let value = json!({"name":"OMP Common","harness":"omp","bricks":["wrong","missing","borrowed","good"],"skills":["own"]});
    let url = "/api/suites/omp-common";
    api(&server, "PUT", url, Some(definition("omp-common", value.clone(), &Value::Null)), 200).await;
    let editor = get(&server, url).await;
    assert_eq!(raw(&editor), value);
    assert_eq!(paths(&editor["composition"], "skills"), ["borrowed","good","own"]);
    assert_eq!(editor["composition"]["mcpServers"]["cmd"]["brickId"], "borrowed");
    let errors = editor["brickError"].as_str().unwrap();
    assert!(errors.contains("wrong") && errors.contains("missing"), "{editor}");
    assert!(!errors.contains("borrowed"), "{editor}");
    let result = api(&server, "POST", "/api/bricks/borrowed/check", None, 200).await;
    assert!(result["warnings"].as_array().unwrap().iter().any(|w| w.as_str().unwrap().contains("features.private")), "{result}");
}
