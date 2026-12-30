#[path = "../common/mod.rs"]
mod common;
use common::TempDir;
use pi_argonauts::docks::Docks;

#[tokio::test]
async fn stable_ids_can_share_a_display_name_but_not_a_directory() {
    let data = TempDir::new("dock stable identities");
    let docks = Docks::new(common::runtime_connection(data.path()).into());
    let directory = data.path().to_str().unwrap();
    let nested = data.path().join("project");
    std::fs::create_dir(&nested).unwrap();
    docks.register("person/project", directory, None).await.unwrap();
    assert_eq!(docks.register("other/project", directory, None).await.unwrap_err().code(), "directory-already-registered");
    docks.register("other/project", nested.to_str().unwrap(), None).await.unwrap();
    assert_eq!(docks.list().await.unwrap().len(), 2);
    assert_eq!(docks.register("person/project", directory, None).await.unwrap_err().code(), "already-registered");
    assert_eq!(docks.register(" ", directory, None).await.unwrap_err().code(), "dock-id-required");
    docks.unregister("person/project").await.unwrap();
    assert!(data.path().is_dir());
    assert_eq!(docks.list().await.unwrap()[0].id, "other/project");
    docks.rebind("other/project", directory).await.unwrap();
    assert!(common::same_path(std::path::Path::new(&docks.resolve("other/project").await.unwrap()), data.path()));
}

#[tokio::test]
async fn rebinding_changes_only_existing_id_and_never_creates_directories() {
    let data = TempDir::new("dock rebind");
    let docks = Docks::new(common::runtime_connection(data.path()).into());
    let old = data.path().join("old");
    let new = data.path().join("new");
    std::fs::create_dir(&old).unwrap();
    std::fs::create_dir(&new).unwrap();
    docks.register("plain ID without namespace restriction", old.to_str().unwrap(), Some("Team".into())).await.unwrap();
    let before = docks.resolve("plain ID without namespace restriction").await.unwrap();
    let rebound = docks.rebind("plain ID without namespace restriction", new.to_str().unwrap()).await.unwrap();
    assert_eq!(rebound[0].group.as_deref(), Some("Team"));
    assert_ne!(docks.resolve("plain ID without namespace restriction").await.unwrap(), before);
    let missing = data.path().join("not-created");
    assert!(docks.rebind("plain ID without namespace restriction", missing.to_str().unwrap()).await.is_err());
    assert!(!missing.exists());
    assert_eq!(docks.rebind("unknown", new.to_str().unwrap()).await.unwrap_err().code(), "not-registered");
}

#[tokio::test]
async fn invalid_persisted_groups_are_never_rewritten() {
    let data = TempDir::new("dock invalid persisted group");
    let docks = Docks::new(common::runtime_connection(data.path()).into());
    for groups in [
        [Some(" A"), Some("B"), Some("C")],
        [Some("A"), Some(""), None],
        [Some("A"), Some("B"), Some("A")],
        [Some("A"), None, Some("C")],
    ] {
        let entries: Vec<_> = groups.into_iter().enumerate().map(|(index, group)| {
            let id = index.to_string();
            let mut entry = serde_json::json!({"id":id, "path":data.path().join(&id)});
            if let Some(group) = group { entry["group"] = group.into(); }
            entry
        }).collect();
        let original = serde_json::Value::Array(entries);
        common::seed_docks(data.path(), original.clone());
        assert_eq!(docks.list().await.unwrap_err().code(), "registry-corrupt");
        assert_eq!(docks.unregister("0").await.unwrap_err().code(), "registry-corrupt");
        assert_eq!(common::dock_snapshot(data.path()), original);
    }
}

#[tokio::test]
async fn invalid_persisted_bindings_are_never_rewritten() {
    let data = TempDir::new("dock invalid persisted bindings");
    let docks = Docks::new(common::runtime_connection(data.path()).into());
    let path = data.path().join("project");
    for original in [
        serde_json::json!([{"id":"", "path":path}]),
        serde_json::json!([{"id":"one", "path":" "}]),
        serde_json::json!([{"id":"one", "path":path, "sourceDockId":" invalid"}]),
        serde_json::json!([{"id":"one", "path":path}, {"id":"two", "path":path}]),
    ] {
        common::seed_docks(data.path(), original.clone());
        assert_eq!(docks.list().await.unwrap_err().code(), "registry-corrupt");
        let error = docks.register("explicit/id", data.path().to_str().unwrap(), None).await.unwrap_err();
        assert_eq!(error.code(), "registry-corrupt");
        assert_eq!(common::dock_snapshot(data.path()), original);
    }
}

#[tokio::test]
async fn invalid_positions_cannot_be_silently_renumbered() {
    let data = TempDir::new("dock invalid positions");
    let db = common::runtime_connection(data.path());
    let docks = Docks::new(common::runtime_connection(data.path()).into());
    common::seed_docks(data.path(), serde_json::json!([
        {"id":"first", "path":data.path().join("first")},
        {"id":"second", "path":data.path().join("second")},
    ]));
    for position in [-1, 0, 2] {
        db.execute("UPDATE docks SET position = ? WHERE id = 'second'", [position]).unwrap();
        assert_eq!(docks.list().await.unwrap_err().code(), "registry-corrupt");
        assert_eq!(docks.unregister("second").await.unwrap_err().code(), "registry-corrupt");
        let stored: i32 = db.query_row("SELECT position FROM docks WHERE id = 'second'", [], |row| row.get(0)).unwrap();
        assert_eq!(stored, position);
    }
}
