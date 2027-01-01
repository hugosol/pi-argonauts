use std::{fs, path::PathBuf};

use super::{Diagnostic, InvalidLocal, compile};

struct Deployment(PathBuf);

impl Deployment {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!("setup-{}", crate::agents::new_launch_id()));
        fs::create_dir(&path).unwrap();
        fs::create_dir(path.join("bricks")).unwrap();
        Self(path)
    }

    fn write(&self, file: &str, text: &str) {
        let path = self.0.join(file);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    fn run(&self) -> (String, Vec<Diagnostic>) {
        let local = self.0.join("local.toml");
        let original = match fs::read_to_string(&local) {
            Ok(raw) => Some(raw),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => panic!("{e}"),
        };
        let mut report = Vec::new();
        let raw =
            compile(&self.0, Some(&self.0.join("suites")), &local, original.as_deref(), &mut report).unwrap();
        if !raw.is_empty() {
            assert_eq!(fs::read_to_string(local).unwrap(), raw);
        }
        (raw, report)
    }
}

impl Drop for Deployment {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

fn keys<'a>(report: &'a [Diagnostic], kind: &str) -> Vec<&'a str> {
    report.iter().filter(|d| d.kind == kind).map(|d| d.key.as_str()).collect()
}

#[test]
fn setup_never_creates_or_fills_the_listener_url() {
    let deployment = Deployment::new();
    deployment.write("setup.toml", "core.values.config.core.values.api_url = '/*unset*/'\ncore.values.config.core.values.label = 'local'\n");
    let (raw, report) = deployment.run();
    assert_eq!(keys(&report, "added"), ["core.values.label"]);
    assert!(!raw.contains("api_url"));
    assert!(!report.iter().any(|item| item.key == "core.values.api_url"));

    let original = "core.values.api_url = '/*unset*/' # retained until migration\n";
    deployment.write("local.toml", original);
    deployment.write("setup.toml", "core.values.config.core.values.api_url = 'http://127.0.0.1:1'\n");
    let (raw, report) = deployment.run();
    assert_eq!(raw, original);
    assert!(report.is_empty());
}

#[test]
fn shipped_setup_keeps_toolkit_optional_and_preserves_local_choices() {
    let d = Deployment::new();
    d.write("setup.toml", include_str!("../../../../setup.toml"));
    d.write("local.toml", "core.agent.toolkit = 'tools'\ncore.agent.harnesses.pi = 'pi'\n");
    let (raw, report) = d.run();
    let local: toml::Table = toml::from_str(&raw).unwrap();
    let agent = &local["core"]["agent"];
    assert_eq!(agent["toolkit"].as_str(), Some("tools"));
    assert_eq!(agent["harnesses"]["pi"].as_str(), Some("pi"));
    assert_eq!(agent["harnesses"]["omp"].as_str(), Some("/*unset*/"));
    assert_eq!(agent["pi-durable"]["auth_mode"].as_str(), Some("borrowed"));
    assert_eq!(agent["pi-durable"]["auth_file"].as_str(), Some("${core.agent.harnesses.pi}/auth.json"));
    let sources = keys(&report, "source");
    assert!(local["core"].get("operations").is_none());
    assert!(agent["pi-durable"].get("native_workflow").is_none());
    assert_eq!(local["features"]["cleanup"]["temp"].as_str(), Some("/*unset*/"));
    assert_eq!(local["features"]["roots"]["myhub"].as_str(), Some("/*unset*/"));
    for key in ["core.agent.toolkit", "core.roots.dock_parent", "core.server.proxy"] {
        assert!(sources.contains(&key), "{key}");
    }
    let marked: Vec<_> = report.iter().filter(|item| item.kind == "source")
        .filter(|item| serde_json::to_value(item).unwrap()["comparison"]["required"].as_bool().unwrap())
        .map(|item| item.key.as_str()).collect();
    assert_eq!(marked, ["core.agent.harnesses.pi"]);
    assert!(!raw.contains("required") && !raw.contains("dependencies") && !raw.contains("environment"));
}

fn login_config(d: &Deployment) -> crate::config::Config {
    use crate::config::{Config, Startup};
    let Startup::Normal(config) = Config::load_for_startup(&d.0.join("main.toml")).unwrap() else {
        panic!("login configuration blocked startup");
    };
    *config
}

#[tokio::test]
async fn login_upgrades_even_empty_local_files_without_requiring_pi() {
    use crate::config::{AuthMode, ModelLoginConfig};
    let d = Deployment::new();
    d.write("main.toml", "local_file = 'local.toml'\ncore.roots.data = 'runtime'\n");
    d.write("local.toml", "");
    d.write("setup.toml", include_str!("../../../../setup.toml"));
    let config = login_config(&d);
    let login = ModelLoginConfig::new(&config);
    assert_eq!(login.mode, AuthMode::Borrowed);
    assert!(config.pi_durable.is_none() && config.node.is_some());
    assert!(config.feature_error("core.agent.pi-durable.auth_file").unwrap().contains("core.agent.harnesses.pi"));
    assert!(login.can_switch());
    login.save_mode(AuthMode::Managed).await.unwrap();
    login.save_mode(AuthMode::Borrowed).await.unwrap();
    assert!(login_config(&d).pi_durable.is_none());
    login.save_mode(AuthMode::Managed).await.unwrap();
    let managed = login_config(&d);
    assert_eq!(managed.pi_durable.as_ref().unwrap().auth_file, d.0.join("runtime/pi-durable/auth.json"));
    let login = ModelLoginConfig::new(&managed);
    assert_eq!(login.mode, AuthMode::Managed);
    login.check_path().unwrap();
    assert!(!login.can_switch());
    assert!(login.save_mode(AuthMode::Borrowed).await.is_err());
    assert!(!d.0.join("runtime").exists());
}

#[tokio::test]
async fn login_preserves_custom_expression_and_unrelated_edits_and_rejects_stale_mode_changes() {
    use crate::config::{AuthMode, ModelLoginConfig};
    let d = Deployment::new();
    d.write("main.toml", "local_file = 'machine/local.toml'\ncore.roots.custom = 'external'\n");
    d.write("setup.toml", include_str!("../../../../setup.toml"));
    d.write("machine/local.toml", "[core.agent.pi-durable]\r\nauth_file = '${core.roots.custom}/own.json' # keep\r\n");
    d.write("external/own.json", "{}\n");
    let local = d.0.join("machine/local.toml");
    let config = login_config(&d);
    let login = ModelLoginConfig::new(&config);
    assert_eq!(login.mode, AuthMode::Borrowed);
    let upgraded = fs::read_to_string(&local).unwrap();
    assert!(upgraded.contains("auth_file = '${core.roots.custom}/own.json' # keep\r\n"));
    let edit = "shutdown.countdown_seconds = 12 # independent edit\r\n";
    fs::write(&local, format!("{edit}{upgraded}")).unwrap();
    login.save_mode(AuthMode::Managed).await.unwrap();
    assert_eq!(config.pi_durable.as_ref().unwrap().auth_file, d.0.join("external/own.json"));
    let managed = login_config(&d);
    let active = ModelLoginConfig::new(&managed);
    assert_eq!(active.mode, AuthMode::Managed);
    assert!(active.can_switch());
    active.check_path().unwrap();
    active.save_mode(AuthMode::Borrowed).await.unwrap();
    let restored = fs::read_to_string(&local).unwrap();
    assert!(restored.contains(edit) && restored.contains(" # keep\r\n"));
    let document: toml::Table = toml::from_str(&restored).unwrap();
    assert_eq!(document["core"]["agent"]["pi-durable"]["auth_file"].as_str(), Some("${core.roots.custom}/own.json"));
    assert_eq!(login_config(&d).pi_durable.unwrap().auth_file, d.0.join("external/own.json"));
    assert!(login.save_mode(AuthMode::Managed).await.is_err());
    assert_eq!(fs::read_to_string(&local).unwrap(), restored);
    assert_eq!(fs::read_to_string(d.0.join("external/own.json")).unwrap(), "{}\n");
    assert!(!d.0.join(".data/pi-durable/auth.json").exists());
}

#[tokio::test]
async fn login_restores_main_relative_file_when_local_settings_live_elsewhere() {
    use crate::config::{AuthMode, ModelLoginConfig};
    let d = Deployment::new();
    d.write("main.toml", "local_file = 'machine/local.toml'\ncore.agent.pi-durable.auth_file = 'custom.json'\n");
    d.write("setup.toml", include_str!("../../../../setup.toml"));
    let config = login_config(&d);
    let login = ModelLoginConfig::new(&config);
    assert_eq!(login.mode, AuthMode::Borrowed);
    assert_eq!(config.pi_durable.unwrap().auth_file, d.0.join("custom.json"));
    login.save_mode(AuthMode::Managed).await.unwrap();
    ModelLoginConfig::new(&login_config(&d)).save_mode(AuthMode::Borrowed).await.unwrap();
    assert_eq!(login_config(&d).pi_durable.unwrap().auth_file, d.0.join("custom.json"));
}

#[tokio::test]
async fn login_can_revert_a_pending_switch_without_a_setup_manifest() {
    use crate::config::{AuthMode, ModelLoginConfig};
    let d = Deployment::new();
    d.write("main.toml", "local_file = 'local.toml'\ncore.agent.harnesses.pi = 'pi'\n");
    d.write("local.toml", "core.agent.pi-durable = { auth_mode = 'managed', auth_file = '${core.roots.data}/pi-durable/auth.json' }\n");
    let login = ModelLoginConfig::new(&login_config(&d));
    assert!(login.can_switch());
    login.save_mode(AuthMode::Borrowed).await.unwrap();
    assert_eq!(login.mode, AuthMode::Managed);
    assert_eq!(login_config(&d).pi_durable.unwrap().auth_file, d.0.join("pi/auth.json"));
    login.save_mode(AuthMode::Managed).await.unwrap();
    let restored = login_config(&d).pi_durable.unwrap();
    assert_eq!(restored.auth_mode, AuthMode::Managed);
    assert_eq!(restored.auth_file, d.0.join(".data/pi-durable/auth.json"));
}

#[tokio::test]
async fn login_rejects_pi_aliases_and_remembered_hard_links_before_credential_access() {
    use crate::config::{AuthMode, ModelLoginConfig};
    let d = Deployment::new();
    d.write("main.toml", "local_file = 'local.toml'\n");
    let managed = "[core.agent.pi-durable]\nauth_mode = 'managed'\nauth_file = '${core.roots.data}/pi-durable/auth.json'\n";
    for alias in [".data/sub/../pi-durable", #[cfg(windows)] ".DATA/PI-DURABLE"] {
        d.write("local.toml", &format!("core.agent.harnesses.pi = '{alias}'\n{managed}"));
        assert!(ModelLoginConfig::new(&login_config(&d)).check_path().is_err(), "{alias}");
    }
    d.write("local.toml", "[core.agent.pi-durable]\nauth_mode = 'managed'\nauth_file = 'arbitrary.json'\n");
    assert!(ModelLoginConfig::new(&login_config(&d)).check_path().is_err());
    d.write("local.toml", &format!("{managed}borrowed_auth_file = 'external.json'\n"));
    let login = ModelLoginConfig::new(&login_config(&d));
    login.check_path().unwrap();
    d.write("external.json", "{}");
    fs::create_dir_all(d.0.join(".data/pi-durable")).unwrap();
    fs::hard_link(d.0.join("external.json"), d.0.join(".data/pi-durable/auth.json")).unwrap();
    assert!(login.check_path().is_err());
    login.save_mode(AuthMode::Borrowed).await.unwrap();
    let borrowed = ModelLoginConfig::new(&login_config(&d));
    borrowed.check_path().unwrap();
    assert!(borrowed.save_mode(AuthMode::Managed).await.is_err());
    assert_eq!(login_config(&d).pi_durable.unwrap().auth_mode, AuthMode::Borrowed);
}

#[test]
fn shipped_suites_resolve_from_their_bricks_and_share_local_choices() {
    use crate::{
        paths::Roots,
        suites::{Definition, Suites},
        tasks::Harness,
    };
    use std::collections::BTreeSet;

    let shipped = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../meta-data/suites");
    let combined = Deployment::new();
    let mut pending = BTreeSet::new();
    for id in [
        "rust-omp",
        "pstack-grilling-suite-omp",
        "auto-research",
        "browse-pi",
        "code-implementation-omp",
        "codebase-exploration-omp",
        "codebase-exploration-pi",
        "daily-work-omp",
        "impeccable-omp",
        "mengto-omp",
        "modern-web-guidance-omp",
        "ok-use-omp",
        "ok-use-pi",
        "pi-codemode-pi",
        "scrapling-pi",
        "taste-skill-omp",
        "web-access-pi",
    ] {
        let single = Deployment::new();
        let source = shipped.join(id);
        let definition: serde_json::Value = serde_json::from_slice(&fs::read(source.join("suite.json")).unwrap()).unwrap();
        if let Some(bricks) = definition["bricks"].as_array() {
            for brick in bricks {
                let relative = PathBuf::from("bricks").join(brick.as_str().unwrap());
                let origin = shipped.parent().unwrap().join(&relative);
                let destination = single.0.join(&relative);
                fs::create_dir_all(&destination).unwrap();
                for file in ["brick.json", "mcp.json", "lsp.json", "dap.json", "setup.toml"] {
                    if origin.join(file).is_file() {
                        fs::copy(origin.join(file), destination.join(file)).unwrap();
                    }
                }
                if origin.join("setup.toml").is_file() {
                    fs::create_dir_all(combined.0.join(&relative)).unwrap();
                    fs::copy(origin.join("setup.toml"), combined.0.join(relative).join("setup.toml")).unwrap();
                }
            }
        }
        let (raw, report) = single.run();
        assert!(keys(&report, "error").is_empty(), "{id}: {report:?}");
        let unset = keys(&report, "unset");
        pending.extend(unset.iter().map(|key| key.to_string()));
        let mut local = toml::Value::Table(toml::from_str(&raw).unwrap());
        assert!(!unset.contains(&"features.roots.myhub") && !unset.contains(&"features.cleanup.temp"));
        if id == "codebase-exploration-omp" {
            assert!(unset.contains(&"features.brick.skills.zephinel"));
        }
        // Stand in for the recipient filling local paths, leaving derived expressions untouched.
        for key in keys(&report, "added") {
            let value = key.split('.').fold(&mut local, |table, k| table.get_mut(k).unwrap());
            let expected = match key {
                "features.brick.skills.matt_pocock_skills" => "${features.brick.skills.matt_pocock}/skills",
                "features.brick.skills.wayfinder_skills" => "${features.brick.skills.wayfinder}/skills",
                _ => "/*unset*/",
            };
            assert_eq!(value.as_str(), Some(expected), "{id}: {key}");
            if expected == "/*unset*/" {
                assert!(unset.contains(&key), "{id}: {key}");
                *value = match key {
                    "features.brick.lsp.jdtls" => "tools/jdtls.cmd",
                    "features.brick.lsp.pyright" => "tools/pyright-langserver.cmd",
                    "features.brick.lsp.typescript_language_server" => "tools/typescript-language-server.cmd",
                    _ => "tools",
                }
                .into();
            }
        }
        assert!(local.get("environment").is_none(), "{id}: {raw}");
        single.write("setup.toml", include_str!("../../../../setup.toml"));
        single.write(
            "filled.toml",
            &format!("core.agent.toolkit = 'toolkit'\ncore.server.proxy = 'http://127.0.0.1:8080'\n{}", toml::to_string(&local).unwrap()),
        );
        let directory = single.0.join("suites");
        fs::create_dir_all(directory.join(id)).unwrap();
        for file in ["suite.json", "mcp.json", "lsp.json", "dap.json"] {
            if source.join(file).is_file() {
                fs::copy(source.join(file), directory.join(id).join(file)).unwrap();
            }
        }
        let roots = Roots::load_with_suites(&single.0.join("filled.toml"), &directory).unwrap();
        let suites = Suites::new(directory, single.0.join("generated"), single.0.clone());
        let list = suites.list().unwrap();
        let Some(suite) = list.iter().find(|suite| suite.id == id) else { panic!("无法加载 {id}") };
        let harness = match suite.definition {
            Definition::Omp { .. } => Harness::Omp,
            Definition::Pi { .. } => Harness::Pi,
        };
        suites.validate_environment(Some(suite), harness, &roots).unwrap();
    }

    let (raw, report) = combined.run();
    assert!(keys(&report, "conflict").is_empty() && keys(&report, "error").is_empty(), "{report:?}");
    let (again, restarted) = combined.run();
    assert_eq!(again, raw);
    assert!(keys(&restarted, "added").is_empty() && keys(&restarted, "filled").is_empty());
    let expected: Vec<_> = pending.iter().map(String::as_str).collect();
    for diagnostics in [&report, &restarted] {
        let mut actual = keys(diagnostics, "unset");
        actual.sort_unstable();
        assert_eq!(actual, expected);
    }
}

#[test]
fn fills_only_missing_and_exact_placeholders_and_never_replaces_a_clean_file() {
    let d = Deployment::new();
    d.write(
        "setup.toml",
        r#"
        [core.toolkit]
        required = true
        [core.toolkit.config]
        core.agent.toolkit = "/*unset*/"
        [features.defaults.config]
        features.missing = 0
        features.unknown = "/*unset*/"
        features.keep = "/*unset*/"
        features.fill = false
        features.empty = "default"
        features.zero = 1
        features.no = true
        features.list = [1]
        features.near = "default"
        features.derived = "${core.agent.toolkit}/index.js"
    "#,
    );
    d.write(
        "bricks/one/setup.toml",
        r#"
        [features.defaults.config]
        features.fill = "/*unset*/"
        features.missing = 0
        features.unknown = "/*unset*/"
    "#,
    );
    d.write(
        "local.toml",
        r#"[features]
        unknown = '/*unset*/'
        keep = 18
        fill = '/*unset*/' # fill here
        empty = ''
        zero = 0
        no = false
        list = []
        near = ' /*unset*/'
        unrelated = 0xC0FFEE
    "#,
    );
    let (raw, report) = d.run();
    let result: toml::Table = toml::from_str(&raw).unwrap();
    assert_eq!(result["core"]["agent"]["toolkit"].as_str(), Some("/*unset*/"));
    let features = &result["features"];
    assert_eq!(features["missing"].as_integer(), Some(0));
    assert_eq!(features["derived"].as_str(), Some("${core.agent.toolkit}/index.js"));
    assert_eq!(features["keep"].as_integer(), Some(18));
    assert!(raw.contains("fill = false # fill here"));
    assert!(raw.contains("empty = ''\n        zero = 0\n        no = false\n        list = []"));
    assert!(raw.contains("near = ' /*unset*/'\n        unrelated = 0xC0FFEE"));
    assert_eq!(keys(&report, "added"), ["core.agent.toolkit", "features.derived", "features.missing"]);
    assert_eq!(keys(&report, "filled"), ["features.fill"]);
    assert_eq!(
        keys(&report, "override"),
        ["features.empty", "features.list", "features.near", "features.no", "features.zero"]
    );
    let mut unset = keys(&report, "unset");
    unset.sort();
    assert_eq!(unset, ["core.agent.toolkit", "features.unknown"]);
    let source = report.iter().find(|d| d.kind == "source" && d.key == "features.missing").unwrap();
    assert_eq!(source.sources.len(), 2);
    assert!(source.sources.iter().all(|(file, value)| file.ends_with("setup.toml") && value == "0"));

    let local = d.0.join("local.toml");
    let timestamp = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
    fs::File::options().write(true).open(&local).unwrap().set_modified(timestamp).unwrap();
    let (again, report) = d.run();
    assert_eq!(raw, again);
    assert_eq!(fs::metadata(local).unwrap().modified().unwrap(), timestamp);
    assert!(keys(&report, "added").is_empty() && keys(&report, "filled").is_empty());
    for item in report.iter().filter(|item| item.kind == "source") {
        let json = serde_json::to_value(item).unwrap();
        assert_eq!(json["comparison"]["required"], item.key == "core.agent.toolkit", "{}", item.key);
    }
}

#[test]
fn declaration_conflicts_are_order_independent_and_distinct_from_local_structure() {
    let d = Deployment::new();
    let a = r#"[features.shared.config.features]
        missing = false
        placeholder = 12
        assigned = 12
        branch = 'leaf'
        array = [1, 2]
        expr = '${core.a}'
        rows = [{ x = 1, y = 2 }]
        blocked.nested = 'no'
        local_table = 1
        good = true
        [[features.shared.config.features.steps]]
        name = 'a'
    "#;
    let b = r#"[features.shared.config.features]
        missing = 0
        placeholder = 12.0
        assigned = 15
        branch.nested = 1
        array = [2, 1]
        expr = '${core.b}'
        rows = [{ y = 2, x = 1 }]
        good = '/*unset*/'
        [[features.shared.config.features.steps]]
        name = 'b'
    "#;
    let original = "[features]\nplaceholder = '/*unset*/'\nassigned = 12\nblocked = 0\nlocal_table = { x = 2 }\n";
    let mut outputs = Vec::new();
    for (one, two) in [(a, b), (b, a)] {
        d.write("local.toml", original);
        d.write("bricks/a/setup.toml", one);
        d.write("bricks/b/setup.toml", two);
        let (raw, report) = d.run();
        assert_eq!(
            keys(&report, "conflict"),
            [
                "features.array",
                "features.assigned",
                "features.branch",
                "features.expr",
                "features.missing",
                "features.placeholder",
                "features.steps"
            ]
        );
        assert_eq!(keys(&report, "error"), ["features.blocked", "features.local_table"]);
        assert!(keys(&report, "unset").is_empty() && keys(&report, "override").is_empty());
        assert!(report.iter().filter(|d| d.kind == "conflict").all(|d| d.sources.len() == 2));
        let result: toml::Table = toml::from_str(&raw).unwrap();
        let features = &result["features"];
        assert_eq!(features["placeholder"].as_str(), Some("/*unset*/"));
        assert_eq!(features["assigned"].as_integer(), Some(12));
        assert_eq!(features["blocked"].as_integer(), Some(0));
        assert_eq!(features["local_table"]["x"].as_integer(), Some(2));
        assert_eq!(features["good"].as_bool(), Some(true));
        assert_eq!(features["rows"][0]["y"].as_integer(), Some(2));
        for absent in ["missing", "branch", "array", "expr", "steps"] {
            assert!(features.get(absent).is_none());
        }
        outputs.push(raw);
    }
    assert_eq!(outputs[0], outputs[1]);
}

#[test]
fn retains_dotted_inline_and_implicit_table_layout_and_literal_segments() {
    let d = Deployment::new();
    d.write("local.toml", "# header\r\nfeatures.'a.b' = '/*unset*/' # literal\r\nkeep   = 1\r\nfeatures.a.b = 2\r\n[features.extra.child] # notes\r\nobj = { sub.x = '/*unset*/', untouched=3 }\r\nempty = {}\r\n[core] # last");
    d.write(
        "setup.toml",
        r#"
        features.layout.config.features.'a.b' = 1
        features.layout.config.features.a.b = 2
        features.layout.config.features.a.c = 3
        features.layout.config.features.extra.other = true
        features.layout.config.features.extra.child.obj = { sub.x = 4, sub.y = 5, new = 6 }
        features.layout.config.features.extra.child.empty = { one = 1, two = 2 }
        core.item.config.core.item = 7
        features.layout.config.features.measurement.value = 8
        [features.layout.config.features.group]
        required = true
    "#,
    );
    let (raw, report) = d.run();
    assert!(raw.contains("# header\r\nfeatures.'a.b' = 1 # literal\r\nkeep   = 1\r\nfeatures.a.b = 2\r\n"));
    assert!(raw.contains("sub.x = 4, untouched=3 }"));
    assert!(!raw.replace("\r\n", "").contains('\n'));
    assert!(keys(&report, "filled").contains(&r#"features["a.b"]"#));
    let result: toml::Table = toml::from_str(&raw).unwrap();
    assert_eq!(result["features"]["a"]["c"].as_integer(), Some(3));
    let extra = &result["features"]["extra"];
    assert_eq!(extra["other"].as_bool(), Some(true));
    assert_eq!(extra["child"]["obj"]["sub"]["y"].as_integer(), Some(5));
    assert_eq!(extra["child"]["obj"]["new"].as_integer(), Some(6));
    assert_eq!(extra["child"]["empty"]["two"].as_integer(), Some(2));
    assert_eq!(result["core"]["item"].as_integer(), Some(7));
    assert_eq!(result["features"]["measurement"]["value"].as_integer(), Some(8));
    assert_eq!(result["features"]["group"]["required"].as_bool(), Some(true));
}

#[test]
fn required_marks_all_owned_settings_but_not_dependencies_or_references() {
    let d = Deployment::new();
    d.write(
        "setup.toml",
        r#"
        [core.client]
        required = true
        dependencies = ["core.runtime"]
        [core.client.executable]
        type = "command"
        command = "client-cli"
        [core.client.config]
        core.paths.client = "/*unset*/"
        core.agent.module = "${core.paths.runtime}/module"
        [core.runtime.executable]
        type = "command"
        command = "runtime"
        [core.runtime.config]
        core.paths.runtime = "tools"
        core.options = { value = 42, required = true }
    "#,
    );
    let (raw, report) = d.run();
    assert!(keys(&report, "error").is_empty(), "{report:?}");
    assert_eq!(
        keys(&report, "source"),
        ["core.agent.module", "core.options.required", "core.options.value", "core.paths.client", "core.paths.runtime"]
    );
    for item in report.iter().filter(|item| item.kind == "source") {
        let required = matches!(item.key.as_str(), "core.paths.client" | "core.agent.module");
        assert_eq!(serde_json::to_value(item).unwrap()["comparison"]["required"], required, "{}", item.key);
    }
    let local: toml::Table = toml::from_str(&raw).unwrap();
    assert_eq!(local["core"]["paths"]["client"].as_str(), Some("/*unset*/"));
    assert_eq!(local["core"]["agent"]["module"].as_str(), Some("${core.paths.runtime}/module"));
    assert_eq!(local["core"]["options"]["value"].as_integer(), Some(42));
    assert_eq!(local["core"]["options"]["required"].as_bool(), Some(true));
}

#[test]
fn distinct_owners_conflict_even_when_their_initial_values_agree() {
    let d = Deployment::new();
    d.write(
        "setup.toml",
        "[features.one.config]\nfeatures.paths.shared = 'same'\nfeatures.paths.first = 1",
    );
    d.write(
        "bricks/demo/setup.toml",
        "[features.two.config]\nfeatures.paths.shared = 'same'\nfeatures.paths.second = 2",
    );
    let (raw, report) = d.run();
    assert_eq!(keys(&report, "conflict"), ["features.paths.shared"]);
    let conflict = report.iter().find(|item| item.kind == "conflict").unwrap();
    assert!(conflict.message.contains("不同依赖"));
    assert_eq!(conflict.sources.len(), 2);
    let local: toml::Table = toml::from_str(&raw).unwrap();
    let paths = &local["features"]["paths"];
    assert!(paths.get("shared").is_none());
    assert_eq!(paths["first"].as_integer(), Some(1));
    assert_eq!(paths["second"].as_integer(), Some(2));

    d.write("local.toml", "features.paths.shared = 'local'");
    let (raw, report) = d.run();
    assert_eq!(keys(&report, "conflict"), ["features.paths.shared"]);
    assert!(keys(&report, "override").is_empty());
    let local: toml::Table = toml::from_str(&raw).unwrap();
    assert_eq!(local["features"]["paths"]["shared"].as_str(), Some("local"));
}

#[test]
fn invalid_dependencies_report_the_source_and_keep_valid_siblings() {
    for (path, key, declaration) in [
        ("setup.toml", "core.tool", "required = 'yes'\nconfig.core.path = 'private-text'"),
        ("setup.toml", "core.tool", "required = true"),
        ("setup.toml", "core.tool", "typo = 0\nconfig.core.path = 'private-text'"),
        ("setup.toml", "core.tool", "config.features.path = 'private-text'"),
        ("setup.toml", "core.tool", "dependencies = ['features.demo']\nconfig.core.path = 'private-text'"),
        ("setup.toml", "features.tool", "required = true\nconfig.features.path = 'private-text'"),
        ("bricks/demo/setup.toml", "features.tool", "required = true\nconfig.features.path = 'private-text'"),
        ("bricks/demo/setup.toml", "features.tool", "config.core.path = 'private-text'"),
        ("bricks/demo/setup.toml", "features.tool", "config.path = 'private-text'"),
        ("bricks/demo/setup.toml", "core.tool", "config.core.path = 'private-text'"),
    ] {
        let d = Deployment::new();
        d.write(path, &format!("[{key}]\n{declaration}\n[features.good.config]\nfeatures.ready = 1"));
        let (raw, report) = d.run();
        assert_eq!(keys(&report, "source"), ["features.ready"], "{declaration}: {report:?}");
        let error = report.iter().find(|d| d.kind == "error").unwrap();
        assert_eq!(std::path::Path::new(&error.sources[0].0), d.0.join(path));
        assert!(error.message.contains(key));
        assert!(!serde_json::to_string(&report).unwrap().contains("private-text"));
        assert_eq!(toml::from_str::<toml::Table>(&raw).unwrap()["features"]["ready"].as_integer(), Some(1));
        assert!(!raw.contains("private-text"));
    }
}

#[test]
fn only_bricks_can_list_extra_core_dependencies_at_the_top_level() {
    let d = Deployment::new();
    d.write("setup.toml", "dependencies = ['core.git']\n[core.git.executable]\ntype = 'command'\ncommand = 'git'");
    d.write("bricks/one/setup.toml", "dependencies = ['core.git']\nfeatures.one.config.features.one = 1");
    d.write("bricks/two/setup.toml", "dependencies = ['core.git']\nfeatures.two.config.features.two = 2");
    d.write("bricks/bad/setup.toml", "dependencies = ['features.one']");
    let (_, report) = d.run();
    assert_eq!(keys(&report, "added"), ["features.one", "features.two"]);
    let errors: Vec<_> = report.iter().filter(|item| item.kind == "error").collect();
    assert_eq!(errors.len(), 2, "{report:?}");
    for path in ["setup.toml", "bricks/bad/setup.toml"] {
        assert!(errors.iter().any(|item| std::path::Path::new(&item.sources[0].0) == d.0.join(path)
            && item.message.contains("dependencies")));
    }
}

#[test]
fn legacy_sections_require_offline_migration_and_publish_nothing() {
    for path in ["setup.toml", "bricks/demo/setup.toml"] {
        for legacy in ["[config.features]\nold = { value = 1, required = false }", "[environment.features.tool]\nprobe = []"] {
            let d = Deployment::new();
            d.write(path, &format!("{legacy}\n[features.other.config]\nfeatures.other = 1"));
            let (raw, report) = d.run();
            assert!(raw.is_empty() && keys(&report, "source").is_empty(), "{report:?}");
            let error = report.iter().find(|item| item.kind == "error").unwrap();
            assert_eq!(std::path::Path::new(&error.sources[0].0), d.0.join(path));
            for term in ["迁移", "core", "features"] {
                assert!(error.message.contains(term), "{}", error.message);
            }
        }
    }
}

#[test]
fn required_sources_hide_sensitive_values_and_survive_an_unreadable_local_file() {
    let d = Deployment::new();
    d.write("setup.toml", "[core.credentials]\nrequired = true\nconfig.core.values.token = 'private-text'");
    let mut report = Vec::new();
    let files = super::read(&d.0, None, &mut report);
    super::describe(&files, &d.0.join("local.toml"), &mut report);
    assert!(!d.0.join("local.toml").exists());
    let (raw, written) = d.run();
    assert_eq!(toml::from_str::<toml::Table>(&raw).unwrap()["core"]["values"]["token"].as_str(), Some("private-text"));
    for diagnostics in [&report, &written] {
        assert_eq!(keys(diagnostics, "source"), ["core.values.token"]);
        let source = diagnostics.iter().find(|item| item.kind == "source").unwrap();
        assert_eq!(source.sources[0].1, "[redacted]");
        assert_eq!(serde_json::to_value(source).unwrap()["comparison"]["required"], true);
        assert!(!serde_json::to_string(diagnostics).unwrap().contains("private-text"));
    }
}

#[test]
fn isolates_invalid_sources_and_recomputes_without_removing_local_choices() {
    let d = Deployment::new();
    d.write("suites/good/setup.toml", "features.sample.config.features.bad = 7");
    d.write("bricks/pi-connect-argo/setup.toml", "features.sample.config.features.bad = 8");
    d.write("setup.toml", "features.sample.config.features.bad = 1\nextra = 'not allowed'");
    d.write("bricks/bad/setup.toml", "features.sample.config.features.api_token = 'broken-secret' ]");
    d.write("bricks/over/setup.toml", "features.sample.config.features.bad = 2\nfeatures.sample.config.core.bad = true");
    d.write("bricks/bad.id/setup.toml", "features.sample.config.features.bad = 3");
    d.write("bricks/other/nested/setup.toml", "features.sample.config.features.bad = 4");
    d.write("bricks/empty/setup.toml", "");
    d.write("bricks/legacy/setup.toml", "[features]\nbad = 6");
    d.write("bricks/good/setup.md", "features.sample.config.features.bad = 5");
    d.write("bricks/good/setup.toml", "features.sample.config.features.api_token = 'private-value'");
    let (raw, report) = d.run();
    let result: toml::Table = toml::from_str(&raw).unwrap();
    assert_eq!(result["features"]["api_token"].as_str(), Some("private-value"));
    assert!(result.get("core").is_none() && result["features"].get("bad").is_none());
    let serialized = serde_json::to_string(&report).unwrap();
    assert!(!serialized.contains("broken-secret") && !serialized.contains("private-value"));
    for path in ["setup.toml", "bricks/bad/setup.toml", "bricks/over/setup.toml", "bricks/legacy/setup.toml", "bricks/bad.id"] {
        assert!(
            report
                .iter()
                .any(|diag| diag.kind == "error" && std::path::Path::new(&diag.sources[0].0) == d.0.join(path))
        );
    }
    d.write("local.toml", "");
    assert_eq!(d.run().0, raw);
    fs::remove_dir_all(d.0.join("bricks")).unwrap();
    let (again, report) = d.run();
    assert_eq!(again, raw);
    assert!(!report.iter().any(|d| d.kind == "error" && d.sources[0].0.ends_with("bricks")));
    assert!(keys(&report, "source").is_empty());
    d.write("bricks", "not a directory");
    let (_, report) = d.run();
    assert!(report.iter().any(|d| d.kind == "error" && d.sources[0].0.ends_with("bricks")));
}

#[test]
fn malformed_or_unreadable_brick_manifests_cannot_hide_or_supply_requirements() {
    use crate::{paths::Roots, suites::Suites};

    let d = Deployment::new();
    let directory = d.0.join("packages");
    fs::create_dir(&directory).unwrap();
    d.write("settings.toml", "");
    for id in ["broken", "unreadable", "working"] {
        d.write(&format!("bricks/{id}/brick.json"), r#"{"name":"Tool","harnesses":["omp"]}"#);
    }
    d.write("bricks/broken/setup.toml", "features.bad.executable={type='command',command='bad'}\n[broken");
    fs::create_dir(d.0.join("bricks/unreadable/setup.toml")).unwrap();
    d.write("bricks/working/setup.toml", "features.tool.executable={type='command',command='tool'}");
    d.write("packages/working/setup.toml", "features.tool.executable={type='command',command='legacy'}");
    d.write("bricks/omp-connect-argo/setup.toml", "features.tool.executable={type='command',command='spoof'}");

    let roots = Roots::load_with_suites(&d.0.join("settings.toml"), &directory).unwrap();
    assert!(roots.environment_command(None, "features.bad").is_err());
    assert_eq!(roots.environment_command(Some("working"), "features.tool").unwrap(), PathBuf::from("tool"));
    let suites = Suites::new(directory, d.0.join("generated"), d.0.clone());
    for (id, message) in [("broken", "TOML"), ("unreadable", "普通文件")] {
        let warnings = suites.check_brick(id, &roots).unwrap();
        assert!(warnings.iter().any(|warning| warning.contains(message)), "{id}: {warnings:?}");
    }
}

#[test]
fn local_assignments_do_not_hide_conflicts_in_brick_checks() {
    use crate::{paths::Roots, suites::Suites};

    let d = Deployment::new();
    let directory = d.0.join("suites");
    fs::create_dir(&directory).unwrap();
    d.write("settings.toml", "features.tool = 'local'");
    for id in ["a", "b"] {
        d.write(&format!("bricks/{id}/brick.json"), r#"{"name":"Tool","harnesses":["omp"]}"#);
        d.write(&format!("bricks/{id}/setup.toml"), &format!("features.tool.config.features.tool = '{id}'"));
    }
    let roots = Roots::load_with_suites(&d.0.join("settings.toml"), &directory).unwrap();
    let suites = Suites::new(directory, d.0.join("generated"), d.0.clone());
    assert_eq!(roots.resolve(std::path::Path::new("${features.tool}"), &d.0).unwrap(), d.0.join("local"));
    for id in ["a", "b"] {
        let warnings = suites.check_brick(id, &roots).unwrap();
        assert!(warnings.iter().any(|s| s.contains("features.tool") && s.contains("冲突")), "{id}: {warnings:?}");
    }
}

#[test]
fn brick_references_cannot_borrow_other_declarations_or_undeclared_local_values() {
    use crate::paths::Roots;
    use std::path::Path;

    let d = Deployment::new();
    d.write("settings.toml", "features.tools.root = 'tools'\nfeatures.private = 'local'\nfeatures.bin = '${features.tools.root}/bin'");
    d.write("bricks/indirect/setup.toml", r#"
        features.derived.config.features.bin = '${features.tools.root}/bin'
        features.derived.executable = {type='file',entry='${features.bin}/worker'}
    "#);
    d.write("bricks/provider/setup.toml", r#"
        features.adapter.config.features.tools.root = '/*unset*/'
        features.adapter.executable = {type='file',entry='${features.tools.root}/adapter'}
    "#);
    d.write("bricks/borrower/setup.toml", r#"
        features.adapter.executable = {type='file',entry='${features.tools.root}/adapter'}
    "#);
    let roots = Roots::load_with_suites(&d.0.join("settings.toml"), &d.0.join("suites")).unwrap();
    let path = Path::new("${features.tools.root}/skills");
    assert_eq!(roots.environment_command(Some("provider"), "features.adapter").unwrap(), d.0.join("tools/adapter"));
    assert!(roots.environment_command(Some("borrower"), "features.adapter").is_err());
    assert!(roots.environment_command(Some("indirect"), "features.derived").is_err());
    assert!(roots.check_brick_path("indirect", Path::new("${features.bin}")).is_err());
    roots.check_brick_path("provider", path).unwrap();
    assert!(roots.check_brick_path("borrower", path).is_err());
    assert!(roots.check_brick_path("provider", Path::new("${features.private}")).is_err());
    roots.check_brick_path("borrower", Path::new("${core.agent.toolkit}/extension")).unwrap();
    roots.check_brick_path("borrower", Path::new("${cwd}/skills")).unwrap();
}

#[test]
fn empty_manifests_need_no_file_and_failed_creation_reports_no_additions() {
    let d = Deployment::new();
    d.write("bricks/blank/setup.toml", "# nothing to configure\n");
    let local = d.0.join("local.toml");
    let (raw, report) = d.run();
    assert!(raw.is_empty() && report.is_empty());
    assert!(!local.exists());

    d.write("setup.toml", "features.x.config.features.x = '/*unset*/'");
    d.write("not-a-directory", "keep");
    let mut report = Vec::new();
    let target = d.0.join("not-a-directory/local.toml");
    let error = compile(&d.0, None, &target, None, &mut report).unwrap_err();
    assert!(!error.is::<InvalidLocal>());
    assert_eq!(fs::read_to_string(d.0.join("not-a-directory")).unwrap(), "keep");
    assert_eq!(keys(&report, "source"), ["features.x"]);
    assert!(keys(&report, "added").is_empty() && keys(&report, "unset").is_empty());
}

#[cfg(unix)]
#[test]
fn linked_brick_directory_and_linked_manifest_cannot_supply_values() {
    use std::os::unix::fs::symlink;
    let d = Deployment::new();
    d.write("outside/setup.toml", "features.crossed.config.features.crossed = true");
    fs::create_dir(d.0.join("bricks/linkedfile")).unwrap();
    symlink(d.0.join("outside"), d.0.join("bricks/linkeddir")).unwrap();
    symlink(d.0.join("outside/setup.toml"), d.0.join("bricks/linkedfile/setup.toml")).unwrap();
    d.write("bricks/valid/setup.toml", "features.good.config.features.good = 1");
    let (raw, report) = d.run();
    let result: toml::Table = toml::from_str(&raw).unwrap();
    assert_eq!(result["features"]["good"].as_integer(), Some(1));
    assert!(result["features"].get("crossed").is_none());
    for path in ["bricks/linkeddir", "bricks/linkedfile/setup.toml"] {
        assert!(
            report
                .iter()
                .any(|diag| diag.kind == "error" && std::path::Path::new(&diag.sources[0].0) == d.0.join(path))
        );
    }
}

#[test]
fn invalid_local_or_changed_revision_never_publishes_planned_values() {
    let d = Deployment::new();
    d.write("setup.toml", "core.path.config.core.path = 'new'\nfeatures.unset.config.features.unset = '/*unset*/'");
    let local = d.0.join("local.toml");
    for (observed, disk, malformed) in [
        (None, "external = true", false),
        (Some(""), "external = true", false),
        (Some("core.path = '/*unset*/'"), "core.path = 'external'", false),
        (Some("api_token = 'private' ]"), "api_token = 'private' ]", true),
    ] {
        d.write("local.toml", disk);
        let mut report = Vec::new();
        let err = compile(&d.0, None, &local, observed, &mut report).unwrap_err();
        assert_eq!(err.is::<InvalidLocal>(), malformed);
        assert!(!format!("{err:?}{report:?}").contains("private"));
        assert_eq!(fs::read_to_string(&local).unwrap(), disk);
        assert!(keys(&report, "added").is_empty() && keys(&report, "filled").is_empty());
        assert!(keys(&report, "unset").is_empty());
        assert!(keys(&report, "source").contains(&"core.path"));
    }
}
