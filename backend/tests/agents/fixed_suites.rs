use super::*;

#[tokio::test(flavor = "multi_thread")]
async fn reordered_system_bricks_and_path_aliases_obey_the_actual_role() {
    let host = HerdrFixture::new("role scoped extensions");
    let root = TempDir::new("role scoped extensions");
    let mut config = config_with(&host, &root);
    config.base_directory = root.path().into();
    common::write_suite(&config.suites.directory, "reordered", json!({
        "name":"Reordered", "harness":"pi", "codemode":"only",
        "bricks":["pi-node-agent", "pi-chief-report", "pi-connect-argo"],
        "extensions":["lib/./extensions/pi-node-agent.mjs", "lib/extensions/../extensions/pi-chief-report.mjs",
            "lib/./extensions/pi-connect-argo.mjs", "lib/extensions/omp-node-agent.mjs",
            "personal/pi-node-agent.mjs", "./personal/pi-node-agent.mjs"],
        "skills":["${cwd}/skills", "${cwd}/missing"]
    }));
    let server = TestServer::start(&config).await;
    common::save_common(server.addr(), "pi", json!({
        "bricks":["pi-chief-report", "pi-model-cost", "pi-connect-argo"],
        "extensions":[root.path().join("lib/extensions/pi-node-agent.mjs"), "common-marker.mjs"]
    })).await;
    let task = save_task(&server, json!({"name":"Role", "harness":"pi", "model":"default",
        "thinking":"default", "suite":"reordered", "prompt":""})).await;
    let task_id = task["id"].as_str().unwrap();
    for directory in ["alpha", "beta"] {
        let cwd = root.path().join(directory);
        fs::create_dir_all(cwd.join("skills")).unwrap();
        let dock = register(&server, &cwd).await;
        let launch = accept_launch(&server, &dock, task_id, "check").await;
        wait_stage(&server, &launch, "succeeded").await;
        let start = calls_of_kind(&host, "agent_start").pop().unwrap();
        let args = start["args"].as_array().unwrap();
        let values = |flag: &str| args.windows(2).filter(|pair| pair[0] == flag)
            .map(|pair| pair[1].as_str().unwrap()).collect::<Vec<_>>();
        assert_eq!(values("--skill"), [cwd.join("skills").to_str().unwrap()]);
        let expected = ["lib/extensions/pi-herdr-agent-state.ts", "lib/extensions/pi-suite.mjs",
            "lib/extensions/pi-model-cost.mjs", "common-marker.mjs", "lib/extensions/pi-connect-argo.mjs", "personal/pi-node-agent.mjs"]
            .map(|entry| root.path().join(entry));
        let actual = values("--extension");
        assert_eq!(&actual[expected.len()..], ["builtin:mcp", "builtin:tool-search"]);
        for (entry, expected) in actual.iter().zip(expected) {
            assert!(same_path(Path::new(entry), &expected), "{actual:?}");
        }
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn no_feature_requires_pi_suite_but_not_delegation_files() {
    let host = HerdrFixture::new("required System files");
    let root = TempDir::new("required System files");
    let mut config = config_with(&host, &root);
    config.base_directory = root.path().into();
    let server = TestServer::start(&config).await;
    let (dock, task) = prepare_dock_and_task(&server, &root).await;
    let extensions = root.path().join("lib/extensions");
    for name in ["pi-chief-report.mjs", "pi-node-agent.mjs"] {
        fs::remove_file(extensions.join(name)).unwrap();
    }
    let request = json!({"taskId": task, "dock": dock, "harness":"pi", "suite":null,
        "agentNo":"abc123", "input":"check"});
    let accepted = launch_agent(&server, request.clone()).await;
    assert_eq!(accepted.status, 202, "{}", accepted.body);
    let launched: Value = serde_json::from_str(&accepted.body).unwrap();
    wait_stage(&server, launched["launchId"].as_str().unwrap(), "succeeded").await;
    let start = calls_of_kind(&host, "agent_start").pop().unwrap();
    let args = start["args"].as_array().unwrap();
    for flag in ["--no-extensions", "--no-skills", "--no-prompt-templates"] {
        assert!(args.contains(&json!(flag)), "{args:?}");
    }
    let config = args.windows(2).find(|pair| pair[0] == "--pi-suite-config").unwrap();
    let published: Value = serde_json::from_slice(&fs::read(config[1].as_str().unwrap()).unwrap()).unwrap();
    assert_eq!(published["codemode"], "on");
    fs::remove_file(extensions.join("pi-suite.mjs")).unwrap();
    let refused = launch_agent(&server, request).await;
    assert!(refused.body.contains("extension-entrypoint-invalid") && refused.body.contains("pi-suite"), "{}", refused.body);
    assert_eq!(calls_of_kind(&host, "agent_start").len(), 1);
    assert_eq!(host.tabs().len(), 1);
}
