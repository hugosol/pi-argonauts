#[path = "../common/mod.rs"]
mod common;
#[path = "../common/input_receiver.rs"]
mod input_receiver;

use std::{fs, net::SocketAddr, path::Path};
use axum::{body::{Body, to_bytes}, extract::connect_info::MockConnectInfo, http::Request};
use common::{AgentCredentials, HttpResponse, TempDir, TestServer, get_over_tcp, post_json_over_tcp};
use input_receiver::Receiver;
use serde_json::{Value, json};
use tower::ServiceExt;

const URL: &str = "/api/sessions/conversation";
const SELECT: &str = "harness=pi&sessionId=shared";

fn header(id: &str) -> String {
    format!("{}\n", json!({"type":"session","version":3,"id":id,"cwd":"C:/work"}))
}

fn message(id: &str, parent: Option<&str>, role: &str, text: &str) -> String {
    format!("{}\n", json!({"type":"message","id":id,"parentId":parent,"message":{"role":role,"content":[{"type":"text","text":text}]}}))
}

async fn read(addr: SocketAddr, query: &str) -> HttpResponse {
    get_over_tcp(addr, &format!("{URL}?{query}")).await
}

fn body(response: HttpResponse, status: u16) -> Value {
    assert_eq!(response.status, status);
    serde_json::from_str(&response.body).unwrap()
}

async fn texts(addr: SocketAddr, query: &str) -> Vec<String> {
    let page = body(read(addr, query).await, 200);
    page["messages"].as_array().unwrap().iter().map(|m| m["text"].as_str().unwrap().to_owned()).collect()
}

async fn register(addr: SocketAddr, path: &Path, port: u16) -> AgentCredentials {
    AgentCredentials::register(addr, "shared", json!({"harness":"pi","cwd":"C:/work","sessionFile":path,"inputPort":port})).await
}

async fn viewer(addr: SocketAddr, command: Value, status: u16) -> Value {
    let response = post_json_over_tcp(addr, "/api/sessions/viewer", &command.to_string()).await;
    assert!(response.headers.iter().any(|(name, value)| name == "cache-control" && value == "no-store"));
    body(response, status)
}

fn open(harness: &str) -> Value {
    json!({"action":"open","harness":harness,"sessionId":"shared","displayName":"first name"})
}

async fn observe(addr: SocketAddr) -> (common::sse::SseConnection, Value) {
    let mut stream = common::sse::SseConnection::open(addr, "/api/sessions/events", &[]).await;
    let snapshot = stream.next_event("snapshot").await.json();
    (stream, snapshot)
}

async fn full_report(addr: SocketAddr, harness: &str, usage: Option<Value>) -> HttpResponse {
    let mut data = json!({
        "harness":harness, "cwd":"C:/work", "forkSources":[{"kind":"root","sessionId":"shared"}],
        "value":"idle", "roundSequence":0, "ready":true, "timestamp":10
    });
    if let Some(usage) = usage { data["contextUsage"] = usage; }
    let report = json!({"kind":"report", "sessionId":"shared", "data":data});
    post_json_over_tcp(addr, "/api/sessions/events", &report.to_string()).await
}

async fn compact_report(addr: SocketAddr, agent: &AgentCredentials, timestamp: u64, usage: Value) -> HttpResponse {
    agent.event(addr, "report", Some(json!({
        "value":"idle", "roundSequence":0, "ready":true, "timestamp":timestamp, "contextUsage":usage
    }))).await
}

#[tokio::test]
async fn viewer_context_usage_follows_current_provider_and_merged_budgets() {
    let root = TempDir::new("viewer-context-budgets");
    let host = common::HerdrFixture::new("viewer-budget-host");
    let local = json!({
        "core": {
            "agent_host":common::tui(host.executable()),
            "viewer":{"context_budget":{"deepseek":320000, "custom":900000}}
        },
        "tasks":{"metadata_file":common::test_metadata_file()}
    });
    fs::write(root.path().join("config.toml"), toml::to_string(&local).unwrap()).unwrap();
    let config = pi_argonauts::Config::from_toml_at(
        include_str!("../../../pi-argonauts.toml"), &root.path().join("pi-argonauts.toml"),
    ).unwrap();
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    let mut usage = json!({"tokens":300000, "contextWindow":400000, "provider":"openai-codex"});
    let mut forged = usage.clone();
    forged["budget"] = json!(1);
    assert_eq!(body(full_report(addr, "pi", Some(forged.clone())).await, 400)["code"], "invalid-event");
    let agent = AgentCredentials::from_registration(&full_report(addr, "pi", Some(usage.clone())).await);
    let opened = viewer(addr, open("pi"), 200).await;
    assert_eq!(opened["entries"][0]["contextUsage"], json!({
        "tokens":300000, "contextWindow":400000, "provider":"openai-codex", "budget":272000
    }));
    let (mut stream, _) = observe(addr).await;
    assert_eq!(body(compact_report(addr, &agent, 11, forged).await, 400)["code"], "invalid-event");
    for (timestamp, provider, budget) in [
        (11, Some("deepseek"), Some(320000)),
        (12, Some("custom"), Some(400000)),
        (13, Some("unknown"), None),
        (14, Some("another"), None),
        (15, None, None),
    ] {
        if let Some(name) = provider { usage["provider"] = json!(name); }
        else { usage.as_object_mut().unwrap().remove("provider"); }
        assert_eq!(compact_report(addr, &agent, timestamp, usage.clone()).await.status, 200);
        let mut expected = usage.clone();
        if let Some(limit) = budget { expected["budget"] = json!(limit); }
        assert_eq!(stream.next_event("viewer").await.json()["entries"][0]["contextUsage"], expected);
    }
}

#[tokio::test]
async fn viewer_context_usage_publishes_only_fresh_changes_and_keeps_drafts_and_history() {
    let root = TempDir::new("viewer-context-reports");
    let config = common::config(root.path());
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    let initial = json!({"tokens":500, "contextWindow":8192});
    let agent = AgentCredentials::from_registration(&full_report(addr, "pi", Some(initial.clone())).await);
    let opened = viewer(addr, open("pi"), 200).await;
    assert_eq!(opened["entries"][0]["contextUsage"], initial);
    let id = &opened["entries"][0]["id"];
    let draft = viewer(addr, json!({"action":"draft","id":id,"text":"keep me"}), 200).await;
    let (mut stream, first) = observe(addr).await;
    assert_eq!(first["viewer"], draft);
    assert!(first["sessions"][0].get("contextUsage").is_none());
    assert_eq!(full_report(addr, "pi", Some(Value::Null)).await.status, 409);
    let history = body(get_over_tcp(addr, "/api/agents/history").await, 200);
    assert!(!history.to_string().contains("contextUsage"));
    let _block = common::HistoryWriteBlock::new(&config.data_directory);
    for bad in [json!({"tokens":-1,"contextWindow":4096}), json!({"tokens":0,"contextWindow":0}),
        json!({"tokens":1.5,"contextWindow":4096}), json!({"tokens":null,"contextWindow":4096})] {
        assert_eq!(body(compact_report(addr, &agent, 11, bad).await, 400)["code"], "invalid-event");
    }
    let zero = json!({"tokens":0, "contextWindow":4096});
    assert_eq!(compact_report(addr, &agent, 11, zero.clone()).await.status, 200);
    let updated = stream.next_event("viewer").await.json();
    let mut expected = draft["entries"][0].clone();
    expected["contextUsage"] = zero.clone();
    assert_eq!(updated["entries"][0], expected);
    assert!(updated["revision"].as_u64().unwrap() > draft["revision"].as_u64().unwrap());
    assert_eq!(compact_report(addr, &agent, 12, zero).await.status, 200);
    for timestamp in [11, 12] {
        assert_eq!(compact_report(addr, &agent, timestamp, initial.clone()).await.status, 200);
    }
    assert_eq!(observe(addr).await.1["viewer"], updated);
    assert_eq!(compact_report(addr, &agent, 13, Value::Null).await.status, 200);
    let cleared = stream.next_event("viewer").await.json();
    expected.as_object_mut().unwrap().remove("contextUsage");
    assert_eq!(cleared["entries"][0], expected);
    assert_eq!(body(get_over_tcp(addr, "/api/agents/history").await, 200)["sessions"], history["sessions"]);
    viewer(addr, json!({"action":"remove","id":id,"confirmed":true}), 200).await;
    assert!(viewer(addr, open("pi"), 200).await["entries"][0].get("contextUsage").is_none());
}

#[tokio::test]
async fn viewer_context_usage_is_per_native_session_until_restart_or_fresh_admission() {
    use pi_argonauts::{clock::ManualClock, sessions::SessionsState, SessionPolicy};
    use std::{sync::Arc, time::Duration};
    let root = TempDir::new("viewer-context-lifetime");
    let config = common::config(root.path());
    let clock = Arc::new(ManualClock::new());
    let sessions = Arc::new(SessionsState::with_policy_and_clock(SessionPolicy::default(), clock.clone()));
    let app = pi_argonauts::app_with_sessions(&config, Arc::new(pi_argonauts::SystemPowerOff), sessions.clone());
    let server = TestServer::start_app(app).await;
    let addr = server.addr();
    let pi = json!({"tokens":250, "contextWindow":1000});
    let omp = json!({"tokens":900, "contextWindow":2000});
    let old = AgentCredentials::from_registration(&full_report(addr, "pi", Some(pi.clone())).await);
    assert_eq!(old.event(addr, "unregister", None).await.status, 200);
    let opened = viewer(addr, open("pi"), 200).await;
    assert_eq!(opened["entries"][0]["contextUsage"], pi);
    let both = viewer(addr, open("omp"), 200).await;
    assert!(both["entries"][0].get("contextUsage").is_none());
    let mut other = open("omp");
    other["sessionId"] = json!("other");
    viewer(addr, other, 200).await;
    AgentCredentials::from_registration(&full_report(addr, "omp", Some(omp.clone())).await);
    clock.advance(Duration::from_secs(11));
    sessions.scan_expired().await;
    let offline = observe(addr).await.1;
    assert_eq!(offline["sessions"][0]["online"], false);
    let entries = &offline["viewer"]["entries"];
    assert!(entries[0].get("contextUsage").is_none());
    assert_eq!(entries[1]["contextUsage"], omp);
    assert_eq!(entries[2]["contextUsage"], pi);
    clock.advance(Duration::from_secs(31));
    sessions.scan_expired().await;
    let expired = observe(addr).await.1;
    assert_eq!(expired["sessions"], json!([]));
    assert_eq!(expired["viewer"], offline["viewer"]);
    viewer(addr, json!({"action":"remove","id":entries[1]["id"],"confirmed":true}), 200).await;
    let reopened = viewer(addr, open("omp"), 200).await;
    assert_eq!(reopened["entries"][0]["contextUsage"], omp);
    let legacy = AgentCredentials::from_registration(&full_report(addr, "pi", None).await);
    assert_eq!(compact_report(addr, &old, 99, pi.clone()).await.status, 401);
    assert!(observe(addr).await.1["viewer"]["entries"][2].get("contextUsage").is_none());
    assert_eq!(compact_report(addr, &legacy, 11, pi.clone()).await.status, 200);
    assert_eq!(legacy.event(addr, "unregister", None).await.status, 200);
    assert_eq!(observe(addr).await.1["viewer"]["entries"][2]["contextUsage"], pi);
    AgentCredentials::register(addr, "shared", json!({"harness":"pi", "cwd":"C:/work"})).await;
    let fresh = observe(addr).await.1;
    assert!(fresh["viewer"]["entries"][2].get("contextUsage").is_none());
    assert_eq!(fresh["viewer"]["entries"][0]["contextUsage"], omp);
    drop(server);
    let restarted = TestServer::start(&config).await;
    assert!(viewer(restarted.addr(), open("omp"), 200).await["entries"][0].get("contextUsage").is_none());
}

#[tokio::test]
async fn viewer_uses_only_the_exact_native_history_cwd_without_a_registration() {
    let root = TempDir::new("viewer-history-cwd");
    let config = common::config(root.path());
    common::seed_history(&config.data_directory, json!({"sessions":[
        {"harness":"pi","sessionId":"shared","cwd":"C:/pi work","firstRecordedAt":1},
        {"harness":"omp","sessionId":"shared","cwd":"D:/omp","firstRecordedAt":2},
        {"harness":"pi","sessionId":"no-cwd","firstRecordedAt":3}
    ]}));
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    let (mut stream, first) = observe(addr).await;
    assert_eq!(first["sessions"], json!([]));
    let (pi, duplicate) = tokio::join!(viewer(addr, open("pi"), 200), viewer(addr, open("pi"), 200));
    assert_eq!(pi, duplicate);
    assert_eq!(pi["entries"].as_array().unwrap().len(), 1);
    assert_eq!(pi["entries"][0]["historyCwd"], "C:/pi work");
    assert_eq!(stream.next_event("viewer").await.json(), pi);
    let both = viewer(addr, open("omp"), 200).await;
    assert_eq!(both["entries"][0]["historyCwd"], "D:/omp");
    assert_eq!(both["entries"][1], pi["entries"][0]);
    assert_eq!(stream.next_event("viewer").await.json(), both);
    assert_eq!(observe(addr).await.1["viewer"], both);
    for id in ["no-cwd", "not-recorded"] {
        let mut request = open("pi");
        request["sessionId"] = json!(id);
        let opened = viewer(addr, request, 200).await;
        assert_eq!(opened["entries"][0]["sessionId"], id);
        assert!(opened["entries"][0].get("historyCwd").is_none());
    }
}

#[tokio::test]
async fn viewer_is_shared_until_restart_and_rejects_stale_edits_after_removal() {
    let root = TempDir::new("viewer-lifetime");
    let config = common::config(root.path());
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    let agent = AgentCredentials::register(addr, "shared", json!({"harness":"pi","cwd":"C:/work"})).await;
    let (mut stream, first) = observe(addr).await;
    let epoch = &first["viewer"]["epoch"];
    assert!(epoch.as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(first["viewer"]["entries"], json!([]));
    let pi = viewer(addr, open("pi"), 200).await;
    assert_eq!(pi["epoch"], *epoch);
    assert_eq!(stream.next_event("viewer").await.json(), pi);
    let id = &pi["entries"][0]["id"];
    let draft = viewer(addr, json!({"action":"draft","id":id,"text":"in progress","expected":""}), 200).await;
    assert_eq!(stream.next_event("viewer").await.json(), draft);
    assert!(draft["revision"].as_u64().unwrap() > pi["revision"].as_u64().unwrap());
    let note = json!({"action":"annotate","id":id,"messageId":"a","order":["Q1"],"label":"Q1","text":"yes"});
    let saved = viewer(addr, note.clone(), 200).await;
    assert_eq!(stream.next_event("viewer").await.json(), saved);
    assert_eq!(saved["entries"][0]["text"], "in progress");
    assert_eq!(saved["entries"][0]["annotations"], json!([{"messageId":"a","label":"Q1","text":"yes"}]));
    assert_eq!(viewer(addr, json!({"action":"draft","id":id,"text":"stale","expected":""}), 409).await, saved);
    let mut change = note.clone();
    change["text"] = json!(" ");
    change["expected"] = json!("no");
    assert_eq!(viewer(addr, change.clone(), 409).await, saved);
    assert_eq!(viewer(addr, json!({"action":"remove","id":id,"confirmed":false}), 409).await, saved);
    let close = json!({"action":"close","id":id});
    assert!(viewer(addr, close.clone(), 200).await["closeError"].as_str().is_some_and(|s| !s.is_empty()));
    assert_eq!(observe(addr).await.1["viewer"], saved);
    let both = viewer(addr, open("omp"), 200).await;
    assert_eq!(stream.next_event("viewer").await.json(), both);
    assert_eq!(both["entries"][0]["harness"], "omp");
    assert_eq!(both["entries"][1], saved["entries"][0]);
    let mut duplicate = open("pi");
    duplicate["displayName"] = json!("other name");
    assert_eq!(viewer(addr, duplicate, 200).await, both);
    assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
    stream.next_event("remove").await;
    drop(stream);
    let fresh = observe(addr).await.1;
    assert_eq!(fresh["sessions"], json!([]));
    assert_eq!(fresh["viewer"], both);
    change["expected"] = json!("yes");
    let cleared = viewer(addr, change, 200).await;
    assert_eq!(cleared["entries"][1]["annotations"], json!([]));
    assert_eq!(cleared["entries"][1]["draftVersion"], draft["entries"][0]["draftVersion"]);
    viewer(addr, note.clone(), 200).await;
    viewer(addr, json!({"action":"remove","id":id,"confirmed":true}), 200).await;
    let reopened = viewer(addr, open("pi"), 200).await;
    assert_ne!(reopened["entries"][0]["id"], *id);
    assert_eq!(reopened["entries"][0]["annotations"], json!([]));
    assert_eq!(reopened["entries"][0]["text"], "");
    assert_eq!(viewer(addr, note, 409).await, reopened);
    assert_eq!(viewer(addr, close, 409).await, reopened);
    let late = json!({"action":"draft","id":reopened["entries"][0]["id"],"text":"volatile draft"});
    viewer(addr, late.clone(), 200).await;
    drop(server);
    let restarted = TestServer::start(&config).await;
    let seed = observe(restarted.addr()).await.1;
    assert_ne!(seed["viewer"]["epoch"], *epoch);
    assert_eq!(seed["viewer"]["entries"], json!([]));
    let new = viewer(restarted.addr(), open("pi"), 200).await;
    assert_ne!(new["entries"][0]["id"], pi["entries"][0]["id"]);
    assert_eq!(viewer(restarted.addr(), late, 409).await, new);
}

#[tokio::test]
async fn viewer_collects_only_current_branch_answers_in_native_order_even_outside_the_page() {
    let root = TempDir::new("viewer-branch");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let file = root.path().join("omp.jsonl");
    let mut data = header("shared") + &message("z", None, "assistant", "Q8\nQ2\nQ5\nQ8");
    let mut parent = "z".to_owned();
    for n in 0..45 {
        let id = format!("m{n}");
        data.push_str(&message(&id, Some(&parent), "user", "more"));
        parent = id;
    }
    data.push_str(&message("a", Some(&parent), "assistant", "Q4"));
    data.push_str(&message("other", Some("a"), "assistant", "Q8"));
    fs::write(&file, &data).unwrap();
    let agent = AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","sessionFile":file})).await;
    assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
    let page = body(read(addr, "harness=omp&sessionId=shared").await, 200);
    assert_eq!(page["hasMore"], true);
    assert!(page["messages"].as_array().unwrap().iter().all(|m| m["id"] != "z"));
    let opened = viewer(addr, open("omp"), 200).await;
    let id = &opened["entries"][0]["id"];
    viewer(addr, json!({"action":"draft","id":id,"text":"prefix "}), 200).await;
    let answer = |label: &str, text: &str, expected: &str| json!({
        "action":"annotate","id":id,"messageId":"z","order":["Q8","Q2","Q5","Q8"],
        "label":label,"text":text,"expected":expected
    });
    viewer(addr, json!({"action":"annotate","id":id,"messageId":"a","order":["Q4"],"label":"Q4","text":"last"}), 200).await;
    viewer(addr, answer("Q5", "third", ""), 200).await;
    viewer(addr, json!({"action":"annotate","id":id,"messageId":"other","order":["Q8"],"label":"Q8","text":"saved"}), 200).await;
    viewer(addr, answer("Q2", "old", ""), 200).await;
    viewer(addr, answer("Q8", "early", ""), 200).await;
    let edited = viewer(addr, answer("Q8", "first", "early"), 200).await;
    assert_eq!(viewer(addr, answer("Q8", "stale", "early"), 409).await, edited);
    let mut remove = answer("Q2", "", "old");
    remove["order"] = json!(["Q5", "Q2"]);
    let deleted = viewer(addr, remove, 200).await;
    let notes = deleted["entries"][0]["annotations"].as_array().unwrap();
    let remaining: Vec<_> = notes.iter().filter(|n| n["messageId"] == "z").collect();
    assert_eq!(json!(remaining), json!([
        {"messageId":"z","label":"Q5","text":"third"},
        {"messageId":"z","label":"Q8","text":"first"}
    ]));
    viewer(addr, answer("Q2", "second", ""), 200).await;
    let collect = json!({"action":"collect","id":id});
    let (mut stream, initial) = observe(addr).await;
    let query = "harness=omp&sessionId=shared&limit=1";
    assert_eq!(message_ids(&body(read(addr, query).await, 200)), ["other"]);
    assert_eq!(observe(addr).await.1["viewer"], initial["viewer"]);
    fs::write(&file, header("wrong")).unwrap();
    assert_eq!(body(read(addr, query).await, 409)["code"], "identity");
    assert_eq!(viewer(addr, collect.clone(), 409).await, initial["viewer"]);
    let leaf = json!({"type":"session_activation","id":"late","parentId":"other","activeLeafId":"a"});
    fs::write(&file, format!("{data}{leaf}\n")).unwrap();
    let saved = viewer(addr, collect.clone(), 200).await;
    assert_eq!(stream.next_event("viewer").await.json(), saved);
    let entry = &saved["entries"][0];
    assert_eq!(entry["text"], "prefix \nQ8 first\nQ2 second\nQ5 third\nQ4 last\n");
    assert_eq!(entry["annotations"], json!([]));
    fs::write(&file, &data).unwrap();
    assert_eq!(message_ids(&body(read(addr, query).await, 200)), ["other"]);
    assert_eq!(viewer(addr, collect.clone(), 200).await, saved);
    let obsolete = json!({"action":"annotate","id":id,"messageId":"other","order":["Q8"],"label":"Q8","text":"new"});
    viewer(addr, obsolete.clone(), 200).await;
    fs::write(&file, format!("{data}{leaf}\n")).unwrap();
    let removed = viewer(addr, collect, 200).await;
    assert_eq!(removed["entries"], saved["entries"]);
    assert_eq!(viewer(addr, obsolete, 200).await, removed);
}

#[tokio::test]
async fn viewer_send_reserves_the_saved_version_and_late_receipts_cannot_erase_new_edits_or_reopenings() {
    let root = TempDir::new("viewer-send");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let file = root.path().join("pi.jsonl");
    fs::write(&file, header("shared") + &message("a", None, "assistant", "Q1")).unwrap();
    let mut peer = Receiver::start().await;
    let agent = register(addr, &file, peer.port()).await;
    let opened = viewer(addr, open("pi"), 200).await;
    let id = &opened["entries"][0]["id"];
    let draft = |text: &str| json!({"action":"draft","id":id,"text":text});
    let send = |snapshot: &Value| json!({"action":"send","id":id,"draftVersion":snapshot["entries"][0]["draftVersion"]});
    let saved = viewer(addr, draft(" first\n"), 200).await;
    assert_eq!(viewer(addr, send(&opened), 409).await, saved);
    peer.assert_empty();
    let (mut stream, _) = observe(addr).await;
    let (submitted, ()) = tokio::join!(viewer(addr, send(&saved), 200), async {
        let request = peer.next().await;
        let pending = stream.next_event("viewer").await.json();
        assert_eq!(pending["entries"][0]["receipt"], "pending");
        assert_eq!(viewer(addr, send(&saved), 409).await, pending);
        let newer = viewer(addr, draft("second"), 200).await;
        assert_eq!(newer["entries"][0]["receipt"], "pending");
        assert_eq!(stream.next_event("viewer").await.json(), newer);
        assert_eq!(viewer(addr, send(&newer), 409).await, newer);
        let annotated = viewer(addr, json!({"action":"annotate","id":id,"messageId":"a","order":["Q1"],"label":"Q1","text":"later"}), 200).await;
        assert_eq!(stream.next_event("viewer").await.json(), annotated);
        assert_eq!(request.accept(&agent)["input"], " first\n");
    });
    assert_eq!(stream.next_event("viewer").await.json(), submitted);
    assert_eq!(submitted["entries"][0]["receipt"], "submitted");
    assert_eq!(submitted["entries"][0]["text"], "second");
    assert_eq!(submitted["entries"][0]["annotations"][0]["text"], "later");
    assert_eq!(viewer(addr, send(&submitted), 409).await, submitted);
    peer.assert_empty();
    let clear = |id: &Value| json!({"action":"annotate","id":id,"messageId":"a","order":["Q1"],"label":"Q1","text":" "});
    let ready = viewer(addr, clear(id), 200).await;
    assert_eq!(ready["entries"][0]["annotations"], json!([]));
    for (result, status) in [("broken", "unknown"), (r#"{"status":"rejected","reason":"busy","retryable":true}"#, "rejected")] {
        let (failed, packet) = tokio::join!(viewer(addr, send(&submitted), 200), async { peer.next().await.respond(&agent, result.as_bytes()) });
        assert_eq!(packet["input"], "second");
        assert_eq!(failed["entries"][0]["receipt"], status);
        assert_eq!(failed["entries"][0]["text"], "second");
        assert_eq!(failed["entries"][0]["annotations"], ready["entries"][0]["annotations"]);
        peer.assert_empty();
    }
    let (cleared, packet) = tokio::join!(viewer(addr, send(&submitted), 200), async { peer.next().await.accept(&agent) });
    assert_eq!(packet["input"], "second");
    assert_eq!(cleared["entries"][0]["text"], "");
    assert_eq!(cleared["entries"][0]["annotations"], json!([]));
    assert_eq!(viewer(addr, send(&submitted), 409).await, cleared);
    let note = |id: &Value| json!({"action":"annotate","id":id,"messageId":"a","order":["Q1"],"label":"Q1","text":"again"});
    let annotated = viewer(addr, note(id), 200).await;
    assert_eq!(viewer(addr, json!({"action":"remove","id":id,"confirmed":false}), 409).await, annotated);
    viewer(addr, clear(id), 200).await;
    let last = viewer(addr, draft("last"), 200).await;
    let (late, reopened) = tokio::join!(viewer(addr, send(&last), 200), async {
        let request = peer.next().await;
        viewer(addr, json!({"action":"remove","id":id,"confirmed":true}), 200).await;
        let opened = viewer(addr, open("pi"), 200).await;
        let new_id = &opened["entries"][0]["id"];
        viewer(addr, note(new_id), 200).await;
        let fresh = viewer(addr, json!({"action":"draft","id":new_id,"text":"new draft"}), 200).await;
        assert_eq!(request.accept(&agent)["input"], "last");
        fresh
    });
    assert_eq!(late, reopened);
    assert_eq!(observe(addr).await.1["viewer"], reopened);
    assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
    let new = &reopened["entries"][0];
    let retry = json!({"action":"send","id":new["id"],"draftVersion":new["draftVersion"]});
    assert_eq!(viewer(addr, retry.clone(), 409).await, reopened);
    viewer(addr, clear(&new["id"]), 200).await;
    let offline = viewer(addr, retry, 200).await;
    assert_eq!(offline["entries"][0]["receipt"], "unavailable");
    assert_eq!(offline["entries"][0]["text"], "new draft");
    assert_eq!(offline["entries"][0]["annotations"], json!([]));
    peer.assert_empty();
}

#[tokio::test]
async fn viewer_send_blocks_stale_clients_and_keeps_notes_added_during_delivery() {
    let root = TempDir::new("viewer-note-versions");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let file = root.path().join("pi.jsonl");
    fs::write(&file, header("shared") + &message("root", None, "user", "start")
        + &message("side", Some("root"), "assistant", "Q1")
        + &message("main", Some("root"), "assistant", "Q1\nQ2\nQ3\nQ4\nQ5")).unwrap();
    let mut peer = Receiver::start().await;
    let agent = register(addr, &file, peer.port()).await;
    let other = viewer(addr, open("omp"), 200).await;
    let other_id = &other["entries"][0]["id"];
    let note = |id: &Value, msg: &str, label: &str, text: &str| json!({
        "action":"annotate","id":id,"messageId":msg,"label":label,"text":text,"order":["Q1","Q2","Q3","Q4","Q5"]
    });
    let untouched = viewer(addr, note(other_id, "main", "Q1", "other session"), 200).await;
    let opened = viewer(addr, open("pi"), 200).await;
    let id = &opened["entries"][0]["id"];
    let draft = viewer(addr, json!({"action":"draft","id":id,"text":"only this"}), 200).await;
    let saved = viewer(addr, note(id, "main", "Q1", "answer"), 200).await;
    let stale = json!({"action":"send","id":id,"draftVersion":draft["entries"][0]["draftVersion"]});
    assert_eq!(viewer(addr, stale, 409).await, saved);
    peer.assert_empty();
    let external = json!({"harness":"pi","sessionId":"shared","text":"outside viewer"}).to_string();
    let (result, packet) = tokio::join!(post_json_over_tcp(addr, URL, &external), async { peer.next().await.accept(&agent) });
    assert_eq!(body(result, 200)["status"], "submitted");
    assert_eq!(packet["input"], "outside viewer");
    assert_eq!(observe(addr).await.1["viewer"], saved);
    let collected = viewer(addr, json!({"action":"collect","id":id}), 200).await;
    assert_eq!(collected["entries"][1], untouched["entries"][0]);
    let send = json!({"action":"send","id":id,"draftVersion":collected["entries"][0]["draftVersion"]});
    let (done, ()) = tokio::join!(viewer(addr, send, 200), async {
        let pending = peer.next().await;
        assert_eq!(agent.event(addr, "state", Some(json!({"value":"working","roundSequence":1}))).await.status, 200);
        for label in ["Q1", "Q2", "Q3", "Q4"] {
            viewer(addr, note(id, "main", label, "original"), 200).await;
        }
        for (label, text) in [("Q2", "changed"), ("Q3", "edit"), ("Q3", "original"), ("Q4", ""), ("Q4", "original"), ("Q5", "new")] {
            viewer(addr, note(id, "main", label, text), 200).await;
        }
        assert_eq!(message_ids(&body(read(addr, SELECT).await, 200)), ["root", "main"]);
        assert_eq!(pending.accept(&agent)["input"], "only this\nQ1 answer\n");
    });
    assert_eq!(done["entries"][0]["text"], "");
    assert_eq!(done["entries"][0]["annotations"], json!([
        {"messageId":"main","label":"Q1","text":"original"},
        {"messageId":"main","label":"Q2","text":"changed"},
        {"messageId":"main","label":"Q3","text":"original"},
        {"messageId":"main","label":"Q4","text":"original"},
        {"messageId":"main","label":"Q5","text":"new"}
    ]));
    assert_eq!(done["entries"][1], untouched["entries"][0]);
    assert_eq!(observe(addr).await.1["viewer"], done);
}

#[tokio::test]
async fn viewer_refresh_discards_only_abandoned_answers_and_keeps_compacted_ancestors_across_sessions() {
    let root = TempDir::new("viewer-refresh");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let pi = root.path().join("pi.jsonl");
    let omp = root.path().join("omp.jsonl");
    let base = header("shared") + &message("root", None, "assistant", "Q1")
        + &message("main", Some("root"), "assistant", "Q1");
    fs::write(&pi, &base).unwrap();
    fs::write(&omp, &base).unwrap();
    let offline = AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","sessionFile":omp})).await;
    assert_eq!(offline.event(addr, "unregister", None).await.status, 200);
    let mut peer = Receiver::start().await;
    let agent = register(addr, &pi, peer.port()).await;
    let first = viewer(addr, open("omp"), 200).await;
    let other = &first["entries"][0]["id"];
    let both = viewer(addr, open("pi"), 200).await;
    let id = &both["entries"][0]["id"];
    let answer = |id: &Value, msg: &str, text: &str| json!({
        "action":"annotate","id":id,"messageId":msg,"order":["Q1"],"label":"Q1","text":text
    });
    let collect = |id: &Value| json!({"action":"collect","id":id});
    viewer(addr, answer(id, "main", "already collected"), 200).await;
    viewer(addr, answer(other, "main", "OMP"), 200).await;
    viewer(addr, json!({"action":"draft","id":id,"text":"Pi"}), 200).await;
    let draft = viewer(addr, collect(id), 200).await;
    viewer(addr, answer(id, "root", "ancestor"), 200).await;
    let saved = viewer(addr, answer(id, "main", "abandoned"), 200).await;
    let (mut stream, _) = observe(addr).await;
    fs::write(&pi, format!("{base}{{invalid\n")).unwrap();
    assert_eq!(body(read(addr, SELECT).await, 422)["code"], "invalid");
    assert_eq!(observe(addr).await.1["viewer"], saved);

    let compact = json!({"type":"compaction","id":"compact","parentId":"side","firstKeptEntryId":"side","summary":"summary"});
    let switched = format!("{base}{}{compact}\n", message("side", Some("root"), "assistant", "Q1"));
    fs::write(&pi, &switched).unwrap();
    let page = body(read(addr, &format!("{SELECT}&view=context&limit=1")).await, 200);
    assert_eq!(message_ids(&page), ["side"]);
    assert_eq!(page["compact"]["current"]["id"], "compact");
    let refreshed = stream.next_event("viewer").await.json();
    let entry = &refreshed["entries"][0];
    assert_eq!(entry["id"], *id);
    assert_eq!(entry["text"], "Pi\nQ1 already collected\n");
    assert_eq!(entry["draftVersion"], draft["entries"][0]["draftVersion"]);
    assert_eq!(entry["annotations"], json!([{"messageId":"root","label":"Q1","text":"ancestor"}]));
    assert_eq!(refreshed["entries"][1], saved["entries"][1]);
    let mut stale = answer(id, "main", "late");
    stale["expected"] = json!("abandoned");
    assert_eq!(viewer(addr, stale, 200).await, refreshed);
    assert_eq!(viewer(addr, answer(id, "main", "retry"), 200).await, refreshed);
    let blocked = json!({"action":"send","id":id,"draftVersion":entry["draftVersion"]});
    assert_eq!(viewer(addr, blocked, 409).await, refreshed);
    peer.assert_empty();

    fs::write(&pi, switched + &message("back", Some("main"), "user", "return")).unwrap();
    assert_eq!(message_ids(&body(read(addr, SELECT).await, 200)), ["root", "main", "back"]);
    assert_eq!(observe(addr).await.1["viewer"], refreshed);
    let ready = viewer(addr, collect(id), 200).await;
    assert_eq!(ready["entries"][0]["text"], "Pi\nQ1 already collected\nQ1 ancestor\n");
    let send = json!({"action":"send","id":id,"draftVersion":ready["entries"][0]["draftVersion"]});
    let (sent, ()) = tokio::join!(viewer(addr, send, 200), async {
        let request = peer.next().await;
        let collected = viewer(addr, collect(other), 200).await;
        assert_eq!(collected["entries"][1]["text"], "Q1 OMP\n");
        assert_eq!(request.accept(&agent)["input"], "Pi\nQ1 already collected\nQ1 ancestor\n");
    });
    assert_eq!(sent["entries"][0]["text"], "");
    assert_eq!(sent["entries"][1]["text"], "Q1 OMP\n");
    assert_eq!(sent["entries"][1]["annotations"], json!([]));
    peer.assert_empty();
}

#[tokio::test]
async fn viewer_finishes_native_send_after_the_requesting_browser_disconnects() {
    let root = TempDir::new("viewer-disconnect");
    let app = pi_argonauts::app(&common::config(root.path()));
    let server = TestServer::start_app(app.clone()).await;
    let addr = server.addr();
    let file = root.path().join("pi.jsonl");
    fs::write(&file, header("shared")).unwrap();
    let mut peer = Receiver::start().await;
    let agent = register(addr, &file, peer.port()).await;
    let opened = viewer(addr, open("pi"), 200).await;
    let id = &opened["entries"][0]["id"];
    let saved = viewer(addr, json!({"action":"draft","id":id,"text":"once"}), 200).await;
    let (mut stream, _) = observe(addr).await;
    let command = json!({"action":"send","id":id,"draftVersion":saved["entries"][0]["draftVersion"]});
    let request = Request::post("/api/sessions/viewer").header("content-type", "application/json")
        .body(Body::from(command.to_string())).unwrap();
    let caller = tokio::spawn(app.oneshot(request));
    let held = peer.next().await;
    assert_eq!(stream.next_event("viewer").await.json()["entries"][0]["receipt"], "pending");
    caller.abort();
    assert!(caller.await.unwrap_err().is_cancelled());
    assert_eq!(held.accept(&agent)["input"], "once");
    let completed = stream.next_event("viewer").await.json();
    assert_eq!(completed["entries"][0]["receipt"], "submitted");
    assert_eq!(completed["entries"][0]["text"], "");
    assert_eq!(viewer(addr, command, 409).await, completed);
    peer.assert_empty();
}

#[tokio::test]
async fn reads_only_known_exact_native_files_even_ungrouped_and_after_restart() {
    let root = TempDir::new("reader-catalog");
    let config = common::config(root.path());
    let server = TestServer::start(&config).await;
    let pi = root.path().join("one.jsonl");
    let omp = root.path().join("two.jsonl");
    let contents = header("shared") + &message("p", None, "user", "before admission");
    fs::write(&pi, &contents).unwrap();
    fs::write(&omp, format!("{{\"type\":\"title\",\"title\":\"other\"}}\n{}{}", header("shared"), message("q", None, "user", "OMP only"))).unwrap();
    let addr = server.addr();
    let unknown = read(addr, SELECT).await;
    assert_eq!(unknown.status, 404);
    let event = json!({"kind":"register","sessionId":"shared","data":{"harness":"pi","cwd":"C:/work","sessionFile":pi}});
    assert_eq!(body(post_json_over_tcp(addr, "/api/sessions/events", &event.to_string()).await, 409)["code"], "session-ungrouped");
    AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","sessionFile":omp})).await;
    assert_eq!(texts(addr, SELECT).await, ["before admission"]);
    assert_eq!(texts(addr, "harness=omp&sessionId=shared").await, ["OMP only"]);
    assert_eq!(read(addr, &format!("{SELECT}&sessionFile=two.jsonl")).await.status, 400);
    assert_eq!(fs::read_to_string(&pi).unwrap(), contents);
    drop(server);
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    assert_eq!(texts(addr, SELECT).await, ["before admission"]);
    fs::rename(&pi, root.path().join("newer.jsonl")).unwrap();
    assert_eq!(body(read(addr, SELECT).await, 404)["code"], "missing");
    assert!(!pi.exists());
    fs::write(&pi, header("wrong") + &message("secret", None, "user", "NEVER READ")).unwrap();
    let denied = body(read(addr, SELECT).await, 409);
    assert_eq!(denied["code"], "identity");
    assert!(!denied.to_string().contains("NEVER READ"));
    let db = fs::read(config.data_directory.join("pi-argonauts.db")).unwrap();
    assert!(!db.windows(b"before admission".len()).any(|w| w == b"before admission"));
}

#[tokio::test]
async fn native_images_keep_block_order_and_image_only_messages_count_for_paging() {
    let root = TempDir::new("reader-images");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let gif = "R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";
    let photo = json!({"type":"image","mimeType":"image/png","data":png});
    let icon = json!({"type":"image","mimeType":"image/gif","data":gif});
    let question = json!({"type":"message","id":"q","parentId":null,"message":{"role":"user","content":[photo]}});
    let call = json!({"type":"message","id":"call","parentId":"q","message":{"role":"assistant","content":[
        {"type":"toolCall","id":"id1","name":"read","arguments":{"path":"private"}}
    ]}});
    let tool = json!({"type":"message","id":"tool","parentId":"call","message":{
        "role":"toolResult","toolName":"read","toolCallId":"id1","isError":false,"timestamp":1770000000000u64,
        "details":{"path":"private","image":photo},"content":[
            {"type":"text","text":"private"},icon,photo,
            {"type":"image","mimeType":"image/png","data":png,"hidden":true},icon
        ]
    }});
    let reply = json!({"type":"message","id":"a","parentId":"tool","message":{"role":"assistant","content":[
        {"type":"text","text":"看\u{1d11e}"}, icon, photo, {"type":"thinking","thinking":"private"},
        {"type":"text","text":"右"}, icon, {"type":"text","text":"尾"}
    ]}});
    for harness in ["pi", "omp"] {
        let file = root.path().join(format!("{harness}.jsonl"));
        fs::write(&file, format!("{}{question}\n{call}\n{tool}\n{reply}\n", header(harness))).unwrap();
        AgentCredentials::register(addr, harness, json!({"harness":harness,"cwd":"C:/work","sessionFile":file})).await;
        let query = format!("harness={harness}&sessionId={harness}");
        let latest = body(read(addr, &format!("{query}&limit=1")).await, 200);
        assert_eq!(latest["hasMore"], true);
        let page = body(read(addr, &query).await, 200);
        assert_eq!(page["messages"], json!([
            {"id":"q","role":"user","text":"","timestamp":null,"images":[
                {"offset":0,"src":format!("data:image/png;base64,{png}")}
            ]},
            {"id":"a","role":"assistant","text":"看\u{1d11e}右尾","timestamp":null,"images":[
                {"offset":3,"src":format!("data:image/gif;base64,{gif}")},
                {"offset":3,"src":format!("data:image/png;base64,{png}")},
                {"offset":4,"src":format!("data:image/gif;base64,{gif}")}
            ]}
        ]));
        assert_eq!(latest["messages"], json!([page["messages"][1]]));
        let two = body(read(addr, &format!("{query}&limit=2")).await, 200);
        assert_eq!(two["hasMore"], false);
        assert_eq!(two["messages"], page["messages"]);
    }
}

#[tokio::test]
async fn native_user_images_keep_utf16_offsets_among_visible_text_only() {
    let root = TempDir::new("reader-user-images");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let svg = "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxIiBoZWlnaHQ9IjEiPjxwYXRoIGQ9Ik0wIDBIMVYxSDBaIi8+PC9zdmc+";
    let chart = json!({"type":"image","mimeType":"image/svg+xml","data":svg});
    let user = json!({"type":"message","id":"u","parentId":null,"message":{"role":"user","content":[
        {"type":"text","text":"\u{1d11e}"}, chart, {"type":"text","text":"private","display":false},
        {"type":"text","text":"图"}, chart
    ]}});
    for harness in ["pi", "omp"] {
        let file = root.path().join(format!("{harness}.jsonl"));
        fs::write(&file, format!("{}{user}\n", header(harness))).unwrap();
        AgentCredentials::register(addr, harness, json!({"harness":harness,"cwd":"C:/work","sessionFile":file})).await;
        let page = body(read(addr, &format!("harness={harness}&sessionId={harness}")).await, 200);
        assert_eq!(page["messages"][0]["text"], "\u{1d11e}图");
        assert_eq!(page["messages"][0]["images"], json!([
            {"offset":2,"src":format!("data:image/svg+xml;base64,{svg}")},
            {"offset":3,"src":format!("data:image/svg+xml;base64,{svg}")}
        ]));
    }
}

#[tokio::test]
async fn omp_blob_sources_follow_the_native_store_even_when_the_blob_is_missing() {
    let root = TempDir::new("reader-omp-blob");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let agent = root.path().join("profile").join("agent");
    let bucket = agent.join("sessions").join("--C--work--");
    fs::create_dir_all(&bucket).unwrap();
    let file = bucket.join("2026-01-02T03-04-05-000Z_shared.jsonl");
    let digest = "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460";
    let photo = json!({"type":"image","mimeType":"image/png","data":format!("blob:sha256:{digest}")});
    let user = json!({"type":"message","id":"u","parentId":null,"message":{"role":"user","content":[
        {"type":"text","text":"看图"}, photo,
        {"type":"image","mimeType":"image/png","data":format!("blob:sha256:{digest}.png")}, photo
    ]}});
    let tool = json!({"type":"message","id":"t","parentId":"u","message":{
        "role":"toolResult","toolCallId":"id1","toolName":"read","isError":false,"content":[
            {"type":"text","text":"private"}, photo
        ]
    }});
    let reply = json!({"type":"message","id":"a","parentId":"t","message":{"role":"assistant","content":[
        {"type":"image","data":photo["data"]},{"type":"text","text":"![图](result.png)"}
    ]}});
    fs::write(&file, format!("{{\"type\":\"title\",\"title\":\"OMP\"}}\n{}{user}\n{tool}\n{reply}\n", header("shared"))).unwrap();
    AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/resumed","sessionFile":file})).await;
    let page = body(read(addr, "harness=omp&sessionId=shared").await, 200);
    let src = agent.join("blobs").join(digest);
    assert_eq!(page["messages"], json!([
        {"id":"u","role":"user","text":"看图","timestamp":null,"images":[{"offset":2,"src":src},{"offset":2,"src":src}]},
        {"id":"a","role":"assistant","text":"![图](result.png)","timestamp":null,"images":[{"offset":0,"src":src}]}
    ]));
}

#[tokio::test]
async fn replaces_open_pages_on_branch_change_and_rejects_broken_files_as_a_whole() {
    let root = TempDir::new("reader-branch");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let file = root.path().join("session.jsonl");
    let data = json!({"harness":"pi","cwd":"C:/work","sessionFile":file});
    AgentCredentials::register(addr, "shared", data).await;
    let base = header("shared") + &message("a", None, "user", "same") + &message("b", Some("a"), "user", "same");
    let old = base.clone() + &message("c", Some("b"), "assistant", "old");
    fs::write(&file, &old).unwrap();
    let page = body(read(addr, &format!("{SELECT}&limit=2")).await, 200);
    assert_eq!(page["hasMore"], true);
    assert_eq!(page["messages"][0]["id"], "b");
    assert_eq!(page["messages"][1]["text"], "old");
    assert_eq!(texts(addr, &format!("{SELECT}&limit=2&from=a")).await, ["same","same","old"]);
    let fresh = message("d", Some("a"), "assistant", "new");
    fs::write(&file, format!("{old}{}", &fresh[..12])).unwrap();
    assert_eq!(texts(addr, SELECT).await, ["same","same","old"]);
    fs::write(&file, format!("{old}{fresh}")).unwrap();
    assert_eq!(texts(addr, &format!("{SELECT}&limit=4&from=b")).await, ["same","new"]);
    fs::write(&file, base.replace("same", "edit")).unwrap();
    assert_eq!(texts(addr, SELECT).await, ["edit","edit"]);
    fs::write(&file, &base).unwrap();
    assert_eq!(texts(addr, SELECT).await, ["same","same"]);
    for (line, error) in [("{broken\n".to_owned(), "invalid"), (message("c", Some("missing"), "user", "bad"), "branch"),
        (message("c", Some("d"), "user", "cycle") + &message("d", Some("c"), "assistant", "cycle"), "branch")] {
        let broken = format!("{base}{line}");
        fs::write(&file, &broken).unwrap();
        let rejected = body(read(addr, SELECT).await, 422);
        assert_eq!(rejected["code"], error);
        assert!(rejected.get("messages").is_none());
        assert_eq!(fs::read_to_string(&file).unwrap(), broken);
    }
}

#[tokio::test]
async fn distinguishes_missing_unlocated_unreadable_and_verified_empty_files() {
    let root = TempDir::new("reader-unavailable");
    let config = common::config(root.path());
    let file = root.path().join("missing.jsonl");
    common::seed_history(&config.data_directory, json!({"agents":[],"sessions":[
        {"harness":"pi","sessionId":"shared","cwd":"C:/work","sessionFile":file,"startupIdentityPath":file,"firstRecordedAt":1},
        {"harness":"pi","sessionId":"none","cwd":"C:/work","firstRecordedAt":2},
        {"harness":"pi","sessionId":"directory","cwd":"C:/work","sessionFile":root.path(),"firstRecordedAt":3}
    ]}));
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    assert_eq!(body(read(addr, "harness=pi&sessionId=none").await, 404)["code"], "unlocated");
    assert_eq!(body(read(addr, "harness=pi&sessionId=directory").await, 422)["code"], "unreadable");
    assert_eq!(body(read(addr, SELECT).await, 404)["code"], "pending");
    fs::write(&file, header("shared") + &message("a", None, "assistant", "Q1")).unwrap();
    let opened = viewer(addr, open("pi"), 200).await;
    let id = &opened["entries"][0]["id"];
    let saved = viewer(addr, json!({"action":"annotate","id":id,"messageId":"a","order":["Q1"],"label":"Q1","text":"keep"}), 200).await;
    assert_eq!(saved["entries"][0]["annotations"][0]["text"], "keep");
    fs::remove_file(&file).unwrap();
    assert_eq!(body(read(addr, SELECT).await, 404)["code"], "pending");
    assert_eq!(viewer(addr, json!({"action":"collect","id":id}), 409).await, saved);
    fs::write(&file, header("shared")).unwrap();
    assert_eq!(body(read(addr, SELECT).await, 200), json!({"cwd":"C:/work","messages":[],"hasMore":false}));
    assert_eq!(observe(addr).await.1["viewer"]["entries"][0]["annotations"], json!([]));
}

#[tokio::test]
async fn omp_leaf_projects_only_visible_ancestry_through_compaction_and_reset() {
    let root = TempDir::new("reader-omp");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let file = root.path().join("omp.jsonl");
    AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","sessionFile":file})).await;
    let select = "harness=omp&sessionId=shared";
    let journal = header("shared") + r#"{"type":"message","id":"q","parentId":null,"message":{"role":"user","content":"原始问题","timestamp":1770000000000}}
{"type":"message","id":"a","parentId":"q","message":{"role":"assistant","content":[{"type":"thinking","thinking":"SECRET"},{"type":"text","text":"回答\n"},{"type":"toolCall","name":"SECRET"},{"type":"text","text":"下文"}]}}
{"type":"message","id":"tool","parentId":"a","message":{"role":"toolResult","content":"SECRET"}}
{"type":"compaction","id":"c","parentId":"tool","summary":"SECRET"}
{"type":"context_reset","id":"r","parentId":"c"}
{"type":"message","id":"i","parentId":"r","message":{"role":"user","synthetic":true,"content":"SECRET"}}
{"type":"custom_message","id":"x","parentId":"i","customType":"skill-prompt","attribution":"agent","content":"SECRET"}
{"type":"custom_message","id":"s","parentId":"x","customType":"skill-prompt","attribution":"user","details":{"name":"check","args":"补充"},"content":"SECRET"}
{"type":"custom_message","id":"p","parentId":"s","customType":"collab-prompt","attribution":"user","content":"协作"}
{"type":"message","id":"b","parentId":"p","message":{"role":"assistant","content":"新回答"}}
"#;
    for prefix in ["", "{\"type\":\"title\",\"title\":\"OMP\"}\n"] {
        let source = format!("{prefix}{journal}");
        fs::write(&file, &source).unwrap();
        let page = body(read(addr, select).await, 200);
        assert!(!page.to_string().contains("SECRET"));
        assert_eq!(page["messages"][0], json!({"role":"user","text":"原始问题","id":"q","timestamp":1770000000000u64}));
        assert_eq!(page["messages"][1]["role"], "assistant");
        assert!(page["messages"][1]["timestamp"].is_null());
        assert_eq!(texts(addr, select).await, ["原始问题","回答\n下文","/skill:check 补充","协作","新回答"]);
        for (leaf, expected) in [(json!("a"), vec!["原始问题", "回答\n下文"]), (Value::Null, vec![]),
            (json!("gone"), vec!["原始问题","回答\n下文","/skill:check 补充","协作","新回答"])] {
            let activation = json!({"type":"session_activation","id":"late","parentId":"b","activeLeafId":leaf});
            fs::write(&file, format!("{source}{activation}\n")).unwrap();
            assert_eq!(texts(addr, select).await, expected);
        }
    }
}

#[tokio::test]
async fn retained_offline_registration_cannot_receive_even_without_an_expiry_scan() {
    use pi_argonauts::{clock::ManualClock, sessions::SessionsState, SessionPolicy};
    use std::{sync::Arc, time::Duration};
    let root = TempDir::new("reader-expiry");
    let clock = Arc::new(ManualClock::new());
    let sessions = SessionsState::with_policy_and_clock(SessionPolicy::default(), clock.clone());
    let app = pi_argonauts::app_with_sessions(&common::config(root.path()), Arc::new(pi_argonauts::SystemPowerOff), Arc::new(sessions));
    let server = TestServer::start_app(app).await;
    let addr = server.addr();
    let mut peer = Receiver::start().await;
    let path = root.path().join("session.jsonl");
    fs::write(&path, header("shared") + &message("u", None, "user", "仍可阅读")).unwrap();
    let agent = AgentCredentials::register(addr, "shared", json!({
        "harness":"pi","cwd":"C:/resumed","sessionFile":path,"inputPort":peer.port()
    })).await;
    assert_eq!(body(read(addr, SELECT).await, 200)["cwd"], "C:/resumed");
    clock.advance(Duration::from_secs(11));
    let payload = json!({"harness":"pi","sessionId":"shared","text":"追问"}).to_string();
    assert_eq!(body(post_json_over_tcp(addr, URL, &payload).await, 200)["status"], "unavailable");
    peer.assert_empty();
    assert_eq!(texts(addr, SELECT).await, ["仍可阅读"]);
    assert_eq!(body(read(addr, SELECT).await, 200)["cwd"], "C:/work");
    assert_eq!(agent.event(addr, "heartbeat", None).await.status, 200);
    let (response, packet) = tokio::join!(post_json_over_tcp(addr, URL, &payload), async { peer.next().await.accept(&agent) });
    assert_eq!(packet["input"], "追问");
    assert_eq!(body(response, 200)["status"], "submitted");
}

#[tokio::test]
async fn web_reply_rechecks_exact_identity_and_never_retries_or_invents_a_message() {
    let root = TempDir::new("reader-send");
    let config = common::config(root.path());
    let app = pi_argonauts::app(&config);
    let server = TestServer::start_app(app.clone()).await;
    let addr = server.addr();
    let lan = app.layer(MockConnectInfo("192.0.2.123:49152".parse::<SocketAddr>().unwrap()));
    let mut peer = Receiver::start().await;
    let other = Receiver::start().await;
    let path = root.path().join("session.jsonl");
    let agent = register(addr, &path, peer.port()).await;
    let fork = AgentCredentials::register(addr, "fork", json!({"harness":"pi","cwd":"C:/work","inputPort":other.port(),
        "forkSources":[{"kind":"fork","sessionId":"fork","parentSessionId":"shared"}]})).await;
    assert_eq!(agent.agent_id, fork.agent_id);
    AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","inputPort":other.port()})).await;
    let text = "  行一\n行二\n";
    let payload = json!({"harness":"pi","sessionId":"shared","text":text}).to_string();
    let send = || post_json_over_tcp(addr, URL, &payload);
    assert_eq!(body(send().await, 200)["status"], "unavailable");
    let saved = header("shared") + &message("a", None, "user", "saved");
    fs::write(&path, &saved).unwrap();
    let response = lan.clone().oneshot(Request::get(format!("{URL}?{SELECT}")).body(Body::empty()).unwrap()).await.unwrap();
    assert_eq!(response.status(), 200);
    let page = String::from_utf8(to_bytes(response.into_body(), 8192).await.unwrap().to_vec()).unwrap();
    assert!(page.contains("saved") && !page.contains(&agent.token));
    for bad in [header("someone-else"), format!("{saved}bad\n")] {
        fs::write(&path, bad).unwrap();
        assert_eq!(body(send().await, 200)["status"], "unavailable");
    }
    peer.assert_empty();
    fs::write(&path, &saved).unwrap();
    assert_eq!(agent.event(addr, "state", Some(json!({"value":"working","roundSequence":1}))).await.status, 200);
    let request = Request::post(URL).header("content-type", "application/json").body(Body::from(payload.clone())).unwrap();
    let (response, packet) = tokio::join!(lan.oneshot(request), async { peer.next().await.accept(&agent) });
    assert_eq!(packet, json!({"agentId":agent.agent_id,"harness":"pi","sessionId":"shared","input":text}));
    let result = to_bytes(response.unwrap().into_body(), 1024).await.unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&result).unwrap(), json!({"status":"submitted"}));
    assert_eq!(texts(addr, SELECT).await, ["saved"]);
    for (receipt, expected) in [(r#"{"status":"rejected","reason":"busy","retryable":true}"#, "rejected"), ("garbled", "unknown")] {
        let (response, packet) = tokio::join!(send(), async { peer.next().await.respond(&agent, receipt.as_bytes()) });
        assert_eq!(packet["input"], text);
        assert_eq!(body(response, 200)["status"], expected);
    }
    let (response, held) = tokio::join!(send(), async {
        let request = peer.next().await;
        tokio::time::pause();
        tokio::time::advance(std::time::Duration::from_secs(21)).await;
        request
    });
    tokio::time::resume();
    assert_eq!(body(response, 200)["status"], "unknown");
    drop(held);
    peer.assert_empty();
    let (response, ()) = tokio::join!(send(), async { drop(peer.next().await) });
    assert_eq!(body(response, 200)["status"], "unknown");
    assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
    assert_eq!(body(send().await, 200)["status"], "unavailable");
    assert_eq!(texts(addr, SELECT).await, ["saved"]);
    let registered = AgentCredentials::register(addr, "shared", json!({"harness":"pi","cwd":"C:/work","sessionFile":path})).await;
    assert_eq!(body(send().await, 200)["status"], "unavailable");
    assert_eq!(registered.event(addr, "unregister", None).await.status, 200);
    let current = register(addr, &path, peer.port()).await;
    assert_eq!(agent.event(addr, "heartbeat", None).await.status, 401);
    let (response, _) = tokio::join!(send(), async { peer.next().await.accept(&current) });
    assert_eq!(body(response, 200)["status"], "submitted");
    peer.assert_empty();
    other.assert_empty();
    assert_eq!(fs::read_to_string(path).unwrap(), saved);
}

fn message_ids(page: &Value) -> Vec<&str> {
    page["messages"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect()
}

#[tokio::test]
async fn compact_views_follow_the_branch_across_pages_and_offline_reopens() {
    let root = TempDir::new("compact-pi");
    let config = common::config(root.path());
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    let path = root.path().join("pi.jsonl");
    let base = header("shared") + r#"{"type":"message","id":"A","parentId":null,"message":{"role":"user","content":"before admission"}}
{"type":"compaction","id":"first","parentId":"A","firstKeptEntryId":"A","summary":"PRIVATE old"}
{"type":"message","id":"B","parentId":"first","message":{"role":"assistant","content":"B"}}
{"type":"message","id":"C","parentId":"B","message":{"role":"user","content":"C"}}
{"type":"compaction","id":"side","parentId":"C","timestamp":"2030-01-01T00:00:00Z","firstKeptEntryId":"C","summary":"PRIVATE other branch"}
{"type":"branch_summary","id":"branch","parentId":"C","summary":"PRIVATE branch"}
{"type":"message","id":"D","parentId":"branch","message":{"role":"user","content":[{"type":"image","mimeType":"image/png","data":"aW1hZ2U="}]}}
{"type":"message","id":"E","parentId":"D","message":{"role":"assistant","content":[{"type":"thinking","thinking":"PRIVATE reasoning"},{"type":"text","text":"answer"},{"type":"toolCall","arguments":{"key":"PRIVATE arguments"}}]}}
{"type":"message","id":"tool","parentId":"E","message":{"role":"toolResult","content":"PRIVATE result"}}
"#;
    let summary = "# Saved decision\n\n- Keep this line.\n";
    let timestamp = "2026-11-24T10:00:01.500Z";
    let k = json!({"type":"compaction","id":"K","parentId":"tool","firstKeptEntryId":"D","timestamp":timestamp,
        "tokensBefore":45000,"summary":summary,"systemMessage":{"content":"PRIVATE prompt"}});
    let original = format!("{base}{k}\n{}", message("F", Some("K"), "assistant", "new"));
    fs::write(&path, &original).unwrap();
    let agent = AgentCredentials::register(addr, "shared", json!({"harness":"pi","cwd":"C:/work","sessionFile":path})).await;
    let context = format!("{SELECT}&view=context");
    let page = body(read(addr, &context).await, 200);
    assert_eq!(message_ids(&page), ["D", "E", "F"]);
    assert_eq!(page["hasMore"], false);
    assert_eq!(page["compact"], json!({"firstKeptMessageId":"D","lastKeptMessageId":"E",
        "current":{"id":"K","timestamp":timestamp,"tokensBefore":45000,"summary":summary,"mode":"default"}}));
    assert_eq!(page["messages"][0]["images"][0]["src"], "data:image/png;base64,aW1hZ2U=");
    assert_eq!(page["messages"][1]["text"], "answer");
    assert!(!page.to_string().contains("PRIVATE"));
    let limited = body(read(addr, &format!("{context}&limit=1&from=A")).await, 200);
    assert_eq!(message_ids(&limited), ["F"]);
    assert_eq!(limited["hasMore"], true);
    assert_eq!(limited["compact"], page["compact"]);
    let full = body(read(addr, SELECT).await, 200);
    assert_eq!(body(read(addr, &format!("{SELECT}&view=full")).await, 200), full);
    assert_eq!(message_ids(&full), ["A", "B", "C", "D", "E", "F"]);
    assert_eq!(full["compact"], json!({"firstKeptMessageId":"D","lastKeptMessageId":"E","markers":[
        {"id":"first","beforeMessageId":"B"},{"id":"K","beforeMessageId":"F","timestamp":timestamp}]}));
    assert!(!full.to_string().contains("PRIVATE"));
    assert!(!full.to_string().contains("Saved decision"));
    assert_eq!(full["messages"][3]["images"], page["messages"][0]["images"]);
    for m in full["messages"].as_array().unwrap() {
        assert_eq!(m.get("kept"), matches!(m["id"].as_str(), Some("D" | "E")).then_some(&Value::Bool(true)));
    }
    let recent = body(read(addr, &format!("{SELECT}&view=full&limit=2")).await, 200);
    assert_eq!(message_ids(&recent), ["E", "F"]);
    assert_eq!(recent["compact"]["firstKeptMessageId"], "D");
    assert_eq!(recent["compact"]["markers"], json!([{"id":"K","beforeMessageId":"F","timestamp":timestamp}]));
    let expanded = body(read(addr, &format!("{SELECT}&view=full&limit=2&from=D")).await, 200);
    assert_eq!(message_ids(&expanded), ["D", "E", "F"]);
    assert_eq!(expanded["compact"], recent["compact"]);
    assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
    assert_eq!(body(read(addr, &context).await, 200), page);
    drop(server);
    let server = TestServer::start(&config).await;
    let addr = server.addr();
    assert_eq!(body(read(addr, &context).await, 200), page);
    let moved = root.path().join("moved.jsonl");
    fs::rename(&path, &moved).unwrap();
    assert_eq!(body(read(addr, &context).await, 404)["code"], "missing");
    fs::rename(&moved, &path).unwrap();
    assert_eq!(body(read(addr, &context).await, 200), page);
    assert_eq!(fs::read_to_string(&path).unwrap(), original);
    for entry in fs::read_dir(&config.data_directory).unwrap() {
        let path = entry.unwrap().path();
        if !path.is_file() { continue; }
        let bytes = fs::read(path).unwrap();
        assert!(!bytes.windows(b"Saved decision".len()).any(|w| w == b"Saved decision"));
    }
}

#[tokio::test]
async fn compact_snap_statistics_never_return_archive_contents_or_instructions() {
    let root = TempDir::new("compact-snap");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let path = root.path().join("omp.jsonl");
    let base = header("shared") + &message("A", None, "user", "question")
        + &message("hidden", Some("A"), "toolResult", "PRIVATE result")
        + &message("B", Some("hidden"), "assistant", "answer");
    fs::write(&path, &base).unwrap();
    AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","sessionFile":path})).await;
    let query = "harness=omp&sessionId=shared&view=context";
    let plain = body(read(addr, query).await, 200);
    assert_eq!(message_ids(&plain), ["A", "B"]);
    assert!(plain.get("compact").is_none());
    let mut k = json!({"type":"compaction","id":"K","parentId":"B","method":"snapcompact","firstKeptEntryId":"hidden",
        "tokensBefore":39000,"summary":"PRIVATE archive instructions","shortSummary":"PRIVATE short",
        "preserveData":{"snapcompact":{"totalChars":1200,"truncatedChars":80,"text":"PRIVATE archive",
            "frames":[{"data":"PRIVATE bitmap"},{"data":"PRIVATE second"}]}}});
    fs::write(&path, format!("{base}{k}\n")).unwrap();
    let page = body(read(addr, query).await, 200);
    assert_eq!(message_ids(&page), ["B"]);
    assert_eq!(page["compact"], json!({"firstKeptMessageId":"B","lastKeptMessageId":"B",
        "current":{"id":"K","mode":"snapcompact","tokensBefore":39000,"frames":2,"characters":1200,"truncated":80}}));
    assert!(!page.to_string().contains("PRIVATE"));
    k["preserveData"]["snapcompact"] = json!({"frames":[],"totalChars":-1,"truncatedChars":0});
    k["tokensBefore"] = json!("PRIVATE");
    k["timestamp"] = json!("PRIVATE bad date");
    fs::write(&path, format!("{base}{k}\n")).unwrap();
    let empty = body(read(addr, query).await, 200);
    assert_eq!(empty["compact"]["current"], json!({"id":"K","mode":"snapcompact","frames":0,"truncated":0}));
    k.as_object_mut().unwrap().remove("preserveData");
    fs::write(&path, format!("{base}{k}\n")).unwrap();
    assert_eq!(body(read(addr, query).await, 200)["compact"]["current"], json!({"id":"K","mode":"snapcompact"}));
    k["method"] = json!("soft");
    k["summary"] = json!("## Written summary");
    fs::write(&path, format!("{base}{k}\n")).unwrap();
    assert_eq!(body(read(addr, query).await, 200)["compact"]["current"], json!({"id":"K","mode":"soft","summary":"## Written summary"}));
    k.as_object_mut().unwrap().remove("method");
    k["summary"] = json!({"text":"PRIVATE"});
    fs::write(&path, format!("{base}{k}\n")).unwrap();
    assert_eq!(body(read(addr, query).await, 200)["compact"]["current"], json!({"id":"K"}));
}

#[tokio::test]
async fn compact_unknown_ranges_show_full_branch_but_do_not_bypass_identity_or_branch_errors() {
    let root = TempDir::new("compact-ranges");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let path = root.path().join("omp.jsonl");
    let base = header("shared") + &message("A", None, "user", "one") + &message("side", Some("A"), "user", "PRIVATE side")
        + "{\"type\":\"compaction\",\"id\":\"old\",\"parentId\":\"A\",\"firstKeptEntryId\":\"A\",\"summary\":\"PRIVATE old\"}\n"
        + &message("B", Some("old"), "assistant", "two");
    fs::write(&path, &base).unwrap();
    AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","sessionFile":path})).await;
    for fields in [json!({}), json!({"firstKeptEntryId":"missing"}), json!({"firstKeptEntryId":"side"}),
        json!({"firstKeptEntryId":"after"}), json!({"firstKeptEntryId":"B","preserveData":{
            "openaiRemoteCompaction":{"provider":"openai","replacementHistory":[{"content":"PRIVATE"}]}}}),
        json!({"firstKeptEntryId":"B"})] {
        let mut k = json!({"type":"compaction","id":"K","parentId":"B","summary":"PRIVATE unreliable"});
        k.as_object_mut().unwrap().extend(fields.as_object().unwrap().clone());
        let reset = json!({"type":"reset_boundary","id":"reset","parentId":"K"});
        let mut data = format!("{base}{k}\n");
        let parent = if fields == json!({"firstKeptEntryId":"B"}) {
            data.push_str(&format!("{reset}\n"));
            "reset"
        } else { "K" };
        data.push_str(&message("after", Some(parent), "user", "three"));
        fs::write(&path, data).unwrap();
        for view in ["context", "full"] {
            let query = format!("harness=omp&sessionId=shared&view={view}");
            let page = body(read(addr, &query).await, 200);
            assert_eq!(message_ids(&page), ["A", "B", "after"]);
            assert!(page["compact"]["fallback"].as_str().is_some_and(|reason| !reason.is_empty()));
            assert_eq!(page["compact"]["markers"], json!([{"id":"old","beforeMessageId":"B"},{"id":"K","beforeMessageId":"after"}]));
            assert!(page["compact"].get("current").is_none());
            assert!(page["compact"].get("firstKeptMessageId").is_none());
            assert!(!page.to_string().contains("PRIVATE"));
        }
    }
    for view in ["context", "full"] {
        let query = format!("harness=omp&sessionId=shared&view={view}");
        fs::write(&path, header("other")).unwrap();
        assert_eq!(body(read(addr, &query).await, 409)["code"], "identity");
        fs::write(&path, base.clone() + &message("bad", Some("missing"), "user", "PRIVATE")).unwrap();
        assert_eq!(body(read(addr, &query).await, 422)["code"], "branch");
    }
}

#[tokio::test]
async fn compact_trailing_and_consecutive_records_distinguish_no_visible_range_from_unknown() {
    let root = TempDir::new("compact-empty");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let path = root.path().join("pi.jsonl");
    let base = header("shared") + &message("A", None, "assistant", "one")
        + &message("tool", Some("A"), "toolResult", "PRIVATE");
    fs::write(&path, &base).unwrap();
    AgentCredentials::register(addr, "shared", json!({"harness":"pi","cwd":"C:/work","sessionFile":path})).await;
    let select = format!("{SELECT}&view=context");
    let first = json!({"type":"compaction","id":"first","parentId":"tool","firstKeptEntryId":"tool"});
    let last = json!({"type":"compaction","id":"last","parentId":"first","firstKeptEntryId":"last","summary":"none retained"});
    for (data, id, markers) in [(format!("{base}{first}\n"), "first", json!([{"id":"first"}])),
        (format!("{base}{first}\n{last}\n"), "last", json!([{"id":"first"},{"id":"last"}]))] {
        fs::write(&path, data).unwrap();
        let page = body(read(addr, &select).await, 200);
        assert_eq!(page["messages"], json!([]));
        assert_eq!(page["hasMore"], false);
        assert_eq!(page["compact"]["current"]["id"], id);
        assert!(page["compact"].get("firstKeptMessageId").is_none());
        let full = body(read(addr, SELECT).await, 200);
        assert_eq!(message_ids(&full), ["A"]);
        assert_eq!(full["compact"], json!({"markers":markers}));
        assert!(full["messages"][0].get("kept").is_none());
    }
}

#[tokio::test]
async fn compact_collection_includes_earlier_answers_and_discards_off_branch_edits() {
    let root = TempDir::new("compact-notes");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let path = root.path().join("pi.jsonl");
    let base = header("shared") + &message("early", None, "assistant", "Q2")
        + &message("side", Some("early"), "assistant", "Q3")
        + &message("recent", Some("early"), "assistant", "Q8");
    fs::write(&path, &base).unwrap();
    AgentCredentials::register(addr, "shared", json!({"harness":"pi","cwd":"C:/work","sessionFile":path})).await;
    let opened = viewer(addr, open("pi"), 200).await;
    let id = &opened["entries"][0]["id"];
    viewer(addr, json!({"action":"draft","id":id,"text":"draft"}), 200).await;
    for (msg, label, text) in [("recent", "Q8", "last"), ("side", "Q3", "aside"), ("early", "Q2", "first")] {
        viewer(addr, json!({"action":"annotate","id":id,"messageId":msg,"order":[label],"label":label,"text":text}), 200).await;
    }
    let k = json!({"type":"compaction","id":"K","parentId":"recent","firstKeptEntryId":"recent"});
    fs::write(&path, format!("{base}{k}\n")).unwrap();
    for view in ["full", "context"] {
        let page = body(read(addr, &format!("{SELECT}&limit=1&view={view}")).await, 200);
        assert_eq!(message_ids(&page), ["recent"]);
        assert_eq!(page["hasMore"], view == "full");
        let saved = observe(addr).await.1;
        assert_eq!(saved["viewer"]["entries"][0]["annotations"], json!([
            {"messageId":"recent","label":"Q8","text":"last"},
            {"messageId":"early","label":"Q2","text":"first"}
        ]));
    }
    let collect = json!({"action":"collect","id":id});
    let result = viewer(addr, collect.clone(), 200).await;
    assert_eq!(result["entries"][0]["text"], "draft\nQ2 first\nQ8 last\n");
    assert_eq!(result["entries"][0]["annotations"], json!([]));
    assert_eq!(viewer(addr, collect, 200).await, result);
}

#[tokio::test]
async fn compact_refresh_waits_for_a_complete_record_and_follows_omp_leaf_changes() {
    use std::io::Write;

    let root = TempDir::new("compact-append");
    let server = TestServer::start(&common::config(root.path())).await;
    let addr = server.addr();
    let path = root.path().join("omp.jsonl");
    fs::write(&path, header("shared") + &message("A", None, "user", "one")
        + &message("other", Some("A"), "assistant", "other branch")
        + &message("B", Some("A"), "assistant", "two")).unwrap();
    AgentCredentials::register(addr, "shared", json!({"harness":"omp","cwd":"C:/work","sessionFile":path})).await;
    let query = "harness=omp&sessionId=shared&view=context";
    let original = body(read(addr, query).await, 200);
    assert_eq!(message_ids(&original), ["A", "B"]);
    let mut file = fs::OpenOptions::new().append(true).open(&path).unwrap();
    let k = json!({"type":"compaction","id":"K","parentId":"B","firstKeptEntryId":"B","summary":"saved"});
    write!(file, "{k}").unwrap();
    assert_eq!(body(read(addr, query).await, 200), original);
    writeln!(file).unwrap();
    let compacted = body(read(addr, query).await, 200);
    assert_eq!(message_ids(&compacted), ["B"]);
    assert_eq!(compacted["compact"]["current"], json!({"id":"K","summary":"saved"}));
    let switch = json!({"type":"session_activation","id":"switch","parentId":"K","activeLeafId":"other"});
    writeln!(file, "{switch}").unwrap();
    let changed = body(read(addr, query).await, 200);
    assert_eq!(message_ids(&changed), ["A", "other"]);
    assert!(changed.get("compact").is_none());
    let back = json!({"type":"session_activation","id":"back","parentId":"other","activeLeafId":"K"});
    writeln!(file, "{back}").unwrap();
    assert_eq!(body(read(addr, query).await, 200), compacted);
}
