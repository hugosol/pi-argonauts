use super::*;
use super::initial_input::{LaunchFixture, SESSION};
use std::net::SocketAddr;

const VIEWER: &str = "/api/sessions/viewer";

fn response(reply: HttpResponse, status: u16) -> Value {
    assert_eq!(reply.status, status, "{}", reply.body);
    serde_json::from_str(&reply.body).unwrap()
}

async fn viewer(addr: SocketAddr, command: Value) -> Value {
    response(post_json_over_tcp(addr, VIEWER, &command.to_string()).await, 200)
}

async fn open(addr: SocketAddr, harness: &str, session: &str) -> Value {
    viewer(addr, json!({"action":"open", "harness":harness, "sessionId":session, "displayName":session})).await
}

async fn snapshot(addr: SocketAddr) -> Value {
    let mut feed = SseConnection::open(addr, "/api/sessions/events", &[]).await;
    feed.next_event("snapshot").await.json()
}

fn assert_close_error(reply: &Value) {
    assert_eq!(reply.as_object().unwrap().len(), 1, "{reply}");
    assert!(reply["closeError"].as_str().is_some_and(|reason| !reason.trim().is_empty()), "{reply}");
}

#[tokio::test]
async fn closes_only_the_selected_working_fork_once_after_confirmation() {
    let f = input_fixture("viewer fork close").await;
    let addr = f.server.addr();
    let task = save_task(&f.server, default_task()).await;
    let mut entries = Vec::new();
    for session in ["root", "fork"] {
        let source = if session == "root" { json!({"kind":"root", "sessionId":"root"}) }
            else { json!({"kind":"fork", "sessionId":"fork", "parentSessionId":"root"}) };
        f.herdr.set_behavior(json!({"native_session":{"agent":"omp", "kind":"id", "value":session, "source":"herdr:omp"},
            "fork_sources":[source]}));
        let id = accept_launch(&f.server, &f.dock, task["id"].as_str().unwrap(), "").await;
        wait_stage(&f.server, &id, "succeeded").await;
        entries.push(open(addr, "omp", session).await["entries"][0].clone());
    }
    let root = f.herdr.agent_registration("root");
    let fork = f.herdr.agent_registration("fork");
    assert_eq!(root.agent_id, fork.agent_id);
    assert_eq!(fork.event(addr, "state", Some(json!({"value":"working"}))).await.status, 200);
    let id = &entries[1]["id"];
    let saved = viewer(addr, json!({"action":"draft", "id":id, "text":"unsent"})).await;
    let release = f.herdr.path().join("confirm");
    f.herdr.set_behavior(json!({"tab_close_gate":{"wait_for_file":release}}));
    let command = json!({"action":"close", "id":id}).to_string();
    let request = common::OpenJsonRequest::submit(addr, VIEWER, &command).await;
    let reached = wait_until(Duration::from_secs(5), || !calls_of_kind(&f.herdr, "tab_close").is_empty()).await;
    let duplicate = tokio::time::timeout(Duration::from_secs(2), post_json_over_tcp(addr, VIEWER, &command)).await;
    fs::write(release, "").unwrap();
    let closed = response(request.response().await, 200);
    assert!(reached);
    assert_eq!(response(duplicate.unwrap(), 409), saved);
    assert_eq!(closed["entries"], json!([entries[0]]));
    assert_eq!(closed["revision"], saved["revision"].as_u64().unwrap() + 1);
    let calls = calls_of_kind(&f.herdr, "tab_close");
    assert_eq!(calls.len(), 1);
    assert_eq!(calls[0]["target"], f.herdr.tabs()[1]["tab_id"]);
    assert!(calls_of_kind(&f.herdr, "agent_focus").is_empty());
    let after = snapshot(addr).await;
    assert_eq!(after["viewer"], closed);
    assert_eq!(after["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(after["sessions"][0]["sessionId"], "root");
    assert_eq!(after["sessions"][0]["canClose"], true);
    let history = response(get_over_tcp(addr, "/api/agents/history").await, 200);
    assert_eq!(history["sessions"][0]["records"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn refused_close_preserves_notes_and_draft_and_allows_retry() {
    let f = input_fixture("viewer refused close").await;
    let addr = f.server.addr();
    f.herdr.set_behavior(json!({"native_session":{"agent":"omp", "source":"herdr:omp", "kind":"id", "value":"shared"}}));
    launch_with(&f, default_task(), "", "succeeded").await;
    let other = open(addr, "pi", "shared").await;
    assert_close_error(&viewer(addr, json!({"action":"close", "id":other["entries"][0]["id"]})).await);
    assert!(calls_of_kind(&f.herdr, "tab_close").is_empty());
    let current = open(addr, "omp", "shared").await;
    let id = &current["entries"][0]["id"];
    viewer(addr, json!({"action":"draft", "id":id, "text":"keep me"})).await;
    let saved = viewer(addr, json!({"action":"annotate", "id":id, "messageId":"a", "order":["Q1"], "label":"Q1", "text":"answer"})).await;
    f.herdr.set_behavior(json!({"fail_tab_close":true}));
    let close = json!({"action":"close", "id":id});
    assert_close_error(&viewer(addr, close.clone()).await);
    assert_eq!(calls_of_kind(&f.herdr, "tab_close").len(), 1);
    assert_eq!(snapshot(addr).await["viewer"], saved);
    f.herdr.set_behavior(json!({}));
    assert_eq!(viewer(addr, close).await["entries"], other["entries"]);
    assert_eq!(calls_of_kind(&f.herdr, "tab_close").len(), 2);
}

#[tokio::test]
async fn offline_mismatched_and_switched_admissions_never_receive_close() {
    let mut f = LaunchFixture::start(false, "omp", json!({})).await;
    let addr = f.server.addr();
    let file = f.host.path().join("current.jsonl");
    let write_header = |id: &str| fs::write(&file, format!("{}\n", json!({"type":"session", "id":id, "cwd":"C:/work"}))).unwrap();
    write_header(SESSION);
    f.report["data"]["sessionFile"] = json!(file);
    let mut receiver = input_receiver::Receiver::start().await;
    let owner = f.ready(receiver.port()).await;
    receiver.next().await.accept(&owner);
    f.stage("succeeded").await;
    let saved = open(addr, "omp", SESSION).await;
    let close = json!({"action":"close", "id":saved["entries"][0]["id"]});
    f.clock.advance(Duration::from_secs(11));
    assert_close_error(&viewer(addr, close.clone()).await);
    assert_eq!(owner.event(addr, "heartbeat", None).await.status, 200);
    write_header("different");
    assert_close_error(&viewer(addr, close.clone()).await);
    write_header(SESSION);

    // Hold the native identity read while the process moves to another session in the same Agent.
    let gate = common::file_gate::Gate::new(&file);
    let pending = common::OpenJsonRequest::submit(addr, VIEWER, &close.to_string()).await;
    assert!(wait_until(Duration::from_secs(3), || gate.reached()).await);
    let switched = tokio::time::timeout(Duration::from_secs(2), async {
        assert_eq!(owner.event(addr, "unregister", None).await.status, 200);
        let next = AgentCredentials::register(addr, "switched", json!({
            "harness":"omp", "cwd":f.report["data"]["cwd"], "pid":f.report["data"]["pid"],
            "forkSources":[{"kind":"fork", "sessionId":"switched", "parentSessionId":SESSION}]
        })).await;
        assert_eq!(next.agent_id, owner.agent_id);
        next.event(addr, "heartbeat", None).await.status
    }).await;
    drop(gate);
    assert_eq!(switched.unwrap(), 200);
    assert_close_error(&response(pending.response().await, 200));
    assert_close_error(&viewer(addr, close).await);
    let after = snapshot(addr).await;
    assert_eq!(after["viewer"], saved);
    assert_eq!(after["sessions"][0]["sessionId"], "switched");
    assert_eq!(after["sessions"][0]["canClose"], true);
    assert!(calls_of_kind(&f.host, "tab_close").is_empty());
}
