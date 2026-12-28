use std::{fs, path::{Path, PathBuf}};
use serde_json::{Value, json};
use super::Suites;
use crate::{paths::Roots, tasks::{Harness, TaskError}};

struct Deployment(PathBuf);

impl Deployment {
    fn new() -> Self {
        let directory = std::env::temp_dir().join(format!("suite-check-{}", crate::agents::new_launch_id()));
        fs::create_dir(&directory).unwrap();
        Self(directory)
    }

    fn write(&self, file: &str, text: &str) {
        let path = self.0.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

impl Drop for Deployment {
    fn drop(&mut self) { fs::remove_dir_all(&self.0).unwrap(); }
}

#[test]
fn brick_commands_use_their_own_declaration_even_without_a_prior_check() {
    let d = Deployment::new();
    d.write("setup.toml", "[core.runner.executable]\ntype = 'command'\ncommand = 'run-tool'\n");
    d.write("settings.toml", "[features.tools]\nroot = 'tools'\n");
    d.write("bricks/owner/setup.toml", r#"[features.adapter.config]
features.tools.root = '/*unset*/'
[features.adapter.executable]
type = 'file'
entry = '${features.tools.root}/custom-adapter'
"#);
    d.write("suites/owner/suite.json", r#"{"name":"Debug","harness":"omp","bricks":["owner"]}"#);
    d.write("bricks/owner/brick.json", r#"{"name":"Debug","harnesses":["omp"],"skills":["missing-skill","${cwd}/optional"]}"#);
    d.write("suites/other/suite.json", r#"{"name":"Other","harness":"pi","bricks":["other"],"codemode":"on"}"#);
    d.write("bricks/other/brick.json", r#"{"name":"Other","harnesses":["pi","omp"]}"#);
    d.write("bricks/owner/dap.json", r#"{"adapters":{"debug":{"command":"${environment.features.adapter}"}}}"#);
    d.write("bricks/owner/lsp.json", r#"{"servers":{"tool":{"command":"${environment.core.runner}","args":["${port}"]}}}"#);
    d.write("bricks/other/mcp.json", r#"{"mcpServers":{"debug":{"command":"${environment.features.adapter}"}}}"#);
    let suites = Suites::new(d.0.join("suites"), d.0.join("generated"), d.0.clone());
    let roots = Roots::load_with_suites(&d.0.join("settings.toml"), &suites.directory).unwrap();
    let list = suites.list().unwrap();
    let owner = list.iter().find(|s| s.id == "owner").unwrap();
    let other = list.iter().find(|s| s.id == "other").unwrap();
    for result in [
        suites.prepare_environment(Some(other), Harness::Pi, &roots, &d.0).map(drop),
        suites.validate_environment(Some(other), Harness::Pi, &roots),
    ] {
        assert!(matches!(result, Err(TaskError::InvalidSuite(message)) if message.contains("features.adapter")));
    }
    assert!(!suites.generated_directory.exists());
    let (_, snapshot) = suites.environment_bricks(&roots, false).unwrap();
    let status = snapshot.iter().find(|s| s.id == "owner").unwrap();
    assert_eq!(status.dependencies, ["core.runner", "features.adapter"]);
    assert!(status.issues.is_empty(), "{:?}", status.issues);
    let status = snapshot.iter().find(|s| s.id == "other").unwrap();
    assert_eq!(status.dependencies, ["features.adapter"]);
    assert!(status.issues.iter().any(|issue| issue.contains("features.adapter")));
    let (_, checked) = suites.environment_bricks(&roots, true).unwrap();
    let status = checked.iter().find(|s| s.id == "owner").unwrap();
    assert!(status.issues.iter().any(|issue| issue.contains("missing-skill")));
    assert!(!status.issues.iter().any(|issue| issue.contains("optional")));

    let args = suites.prepare_environment(Some(owner), Harness::Omp, &roots, &d.0).unwrap();
    let plugin = Path::new(&args.windows(2).find(|pair| pair[0] == "--plugin-dir").unwrap()[1]);
    let document = |name: &str| serde_json::from_slice::<Value>(&fs::read(plugin.join(name)).unwrap()).unwrap();
    assert_eq!(document("dap.json")["adapters"]["debug"]["command"], json!(d.0.join("tools").join("custom-adapter")));
    assert_eq!(document("lsp.json")["servers"]["tool"], json!({"command":"run-tool", "args":["${port}"]}));

    d.write("settings.toml", "[environment.features.adapter.executable]\ntype='command'\ncommand='custom-debugger'");
    let overridden = Roots::load_with_suites(&d.0.join("settings.toml"), &suites.directory).unwrap();
    assert_eq!(overridden.environment_command(Some("owner"), "features.adapter").unwrap(), Path::new("custom-debugger"));
}

#[test]
fn suite_override_can_use_an_entry_that_another_brick_cannot_borrow() {
    let d = Deployment::new();
    d.write("settings.toml", "");
    d.write("bricks/provider/brick.json", r#"{"name":"Provider","harnesses":["omp"]}"#);
    d.write("bricks/provider/setup.toml", "[features.adapter.executable]\ntype='command'\ncommand='debug-adapter'");
    d.write("bricks/borrower/brick.json", r#"{"name":"Borrower","harnesses":["omp"]}"#);
    let adapter = r#"{"adapters":{"debug":{"command":"${environment.features.adapter}"}}}"#;
    d.write("bricks/borrower/dap.json", adapter);
    d.write("suites/debug/suite.json", r#"{"name":"Debug","harness":"omp","bricks":["borrower"]}"#);
    d.write("suites/debug/dap.json", adapter);
    let suites = Suites::new(d.0.join("suites"), d.0.join("generated"), d.0.clone());
    let roots = Roots::load_with_suites(&d.0.join("settings.toml"), &suites.directory).unwrap();
    let launch = || {
        let suite = suites.load("debug").unwrap();
        suites.prepare_environment(Some(&suite), Harness::Omp, &roots, &d.0)
    };
    let args = launch().unwrap();
    let dir = Path::new(&args.windows(2).find(|pair| pair[0] == "--plugin-dir").unwrap()[1]);
    let config: Value = serde_json::from_slice(&fs::read(dir.join("dap.json")).unwrap()).unwrap();
    assert_eq!(config["adapters"]["debug"]["command"], "debug-adapter");

    fs::remove_file(d.0.join("suites/debug/dap.json")).unwrap();
    suites.reload(None).unwrap();
    assert!(matches!(launch(), Err(TaskError::InvalidSuite(message))
        if message.contains("borrower") && message.contains("features.adapter")));
}

#[test]
fn only_whole_native_commands_accept_environment_references() {
    let d = Deployment::new();
    let suites = Suites::new(d.0.join("suites"), d.0.join("generated"), d.0.clone());
    d.write("bricks/tools/brick.json", r#"{"name":"Tools","harnesses":["omp"]}"#);
    for config in [
        json!({"command":"${environment.core.git}/suffix"}),
        json!({"command":"${environment.features..tool}"}),
        json!({"command":"${OMP_PLUGIN_ROOT}/${environment.core.git}"}),
        json!({"cwd":"${environment.core.git}"}),
        json!({"args":["${environment.core.git}"]}),
        json!({"env":{"TOOL":"${environment.core.git}"}}),
    ] {
        d.write("bricks/tools/mcp.json", &json!({"mcpServers":{"tool":config}}).to_string());
        suites.reload(None).unwrap();
        let warnings = suites.check_brick("tools", &Roots::default()).unwrap();
        assert!(warnings.iter().any(|message| message.contains("mcp.json") && message.contains("command")), "{config}: {warnings:?}");
    }
    d.write("bricks/tools/brick.json", r#"{"name":"Tools","harnesses":["omp"],"extensions":["${environment.core.git}"]}"#);
    d.write("bricks/tools/mcp.json", r#"{"mcpServers":{}}"#);
    suites.reload(None).unwrap();
    let warnings = suites.check_brick("tools", &Roots::default()).unwrap();
    assert!(warnings.iter().any(|message| message.contains("extensions")));
}
