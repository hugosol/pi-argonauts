#[path = "../common/mod.rs"]
mod common;
use common::TempDir;
use pi_argonauts::docks::{Docks, GroupTarget, NewGroup};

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
    let team = GroupTarget::New(NewGroup { name: "Team".into(), style: None });
    let registered = docks.register("plain ID without namespace restriction", old.to_str().unwrap(), Some(team)).await.unwrap();
    let group_id = &registered.groups[0].id;
    assert_eq!(registered.groups[0].name, "Team");
    let before = docks.resolve("plain ID without namespace restriction").await.unwrap();
    let rebound = docks.rebind("plain ID without namespace restriction", new.to_str().unwrap()).await.unwrap();
    assert_eq!(rebound.docks[0].group_id.as_ref(), Some(group_id));
    assert_eq!(rebound.groups[0].id, *group_id);
    assert_eq!(rebound.group_order, registered.group_order);
    assert_ne!(docks.resolve("plain ID without namespace restriction").await.unwrap(), before);
    let missing = data.path().join("not-created");
    assert!(docks.rebind("plain ID without namespace restriction", missing.to_str().unwrap()).await.is_err());
    assert!(!missing.exists());
    assert_eq!(docks.rebind("unknown", new.to_str().unwrap()).await.unwrap_err().code(), "not-registered");
}

#[tokio::test]
async fn invalid_persisted_groups_are_never_rewritten() {
    for damage in [
        "UPDATE dock_groups SET name = ' padded' WHERE id = 'a'",
        "UPDATE dock_groups SET name = '' WHERE id = 'b'",
        "UPDATE dock_groups SET style = 'unknown' WHERE id = 'b'",
        "UPDATE dock_groups SET position = 0 WHERE id = 'b'",
        "UPDATE dock_groups SET position = 2 WHERE id = 'b'",
        "INSERT INTO settings VALUES ('dockUngroupedPosition', '3')",
        "INSERT INTO settings VALUES ('dockUngroupedPosition', '1.5')",
        "PRAGMA foreign_keys = OFF; UPDATE docks SET group_id = 'missing'",
    ] {
        let data = TempDir::new("dock invalid persisted group");
        let db = common::runtime_connection(data.path());
        db.execute_batch("INSERT INTO dock_groups VALUES ('a', 'Alpha', 'diamond', 0), ('b', 'Beta', 'ring', 1)").unwrap();
        common::seed_docks(data.path(), serde_json::json!([{"id":"one", "path":data.path(), "groupId":"a"}]));
        db.execute_batch(damage).unwrap();
        let original = common::dock_snapshot(data.path());
        let version = || db.query_row("PRAGMA data_version", [], |row| row.get::<_, i64>(0)).unwrap();
        let before = version();
        let docks = Docks::new(common::runtime_connection(data.path()).into());
        assert_eq!(docks.list().await.unwrap_err().code(), "registry-corrupt", "{damage}");
        assert_eq!(docks.unregister("one").await.unwrap_err().code(), "registry-corrupt", "{damage}");
        assert_eq!(common::dock_snapshot(data.path()), original);
        assert_eq!(version(), before, "{damage}");
    }
}

#[tokio::test]
async fn invalid_persisted_bindings_are_never_rewritten() {
    let data = TempDir::new("dock invalid persisted bindings");
    let docks = Docks::new(common::runtime_connection(data.path()).into());
    let path = data.path().join("project");
    for original in [
        serde_json::json!([{"id":"", "path":path, "groupId":null}]),
        serde_json::json!([{"id":"one", "path":" ", "groupId":null}]),
        serde_json::json!([{"id":"one", "path":path, "sourceDockId":" invalid", "groupId":null}]),
        serde_json::json!([{"id":"one", "path":path, "groupId":null}, {"id":"two", "path":path, "groupId":null}]),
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
