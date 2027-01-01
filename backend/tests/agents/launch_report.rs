use super::*;
use super::initial_input::{INPUT, LaunchFixture, SESSION};

const EVENTS: &str = "/api/sessions/events";
const FOCUS: &str = "/api/sessions/focus";

async fn focus(f: &LaunchFixture, target: &Value, status: u16) -> Value {
    let reply = post_json_over_tcp(f.server.addr(), FOCUS, &target.to_string()).await;
    assert_eq!(reply.status, status, "{}", reply.body);
    let result: Value = serde_json::from_str(&reply.body).unwrap();
    if status == 200 {
        assert_eq!(result, json!({"focused":true}));
    } else {
        assert!(result["message"].as_str().is_some_and(|message| !message.trim().is_empty()));
        assert!(result["code"].is_string());
    }
    result
}

fn full(f: &LaunchFixture, port: u16, ready: bool) -> Value {
    let native = &f.report["data"];
    json!({"kind":"report", "sessionId":SESSION, "data":{
        "harness":native["harness"], "cwd":native["cwd"], "pid":native["pid"],
        "launch":{"launchId":native["launchId"]}, "inputPort":port,
        "forkSources":[{"kind":"root", "sessionId":SESSION}],
        "value":"idle", "roundSequence":0, "ready":ready, "timestamp":1.25,
    }})
}

async fn grant(f: &LaunchFixture, report: &Value) -> AgentCredentials {
    let response = post_json_over_tcp(f.server.addr(), EVENTS, &report.to_string()).await;
    let agent = AgentCredentials::from_registration(&response);
    let receipt: Value = serde_json::from_str(&response.body).unwrap();
    assert_eq!(receipt["outcome"], "registered");
    assert_eq!(receipt["historySaved"], true);
    agent
}

async fn deny_replay(f: &LaunchFixture, report: &Value) {
    let response = post_json_over_tcp(f.server.addr(), EVENTS, &report.to_string()).await;
    assert_eq!(response.status, 409);
    assert!(serde_json::from_str::<Value>(&response.body).unwrap().get("token").is_none());
}

async fn compact(f: &LaunchFixture, agent: &AgentCredentials, data: Value) {
    let response = agent.event(f.server.addr(), "report", Some(data)).await;
    assert_eq!(response.status, 200);
    assert_eq!(serde_json::from_str::<Value>(&response.body).unwrap(), json!({"outcome":"accepted"}));
}

async fn session(f: &LaunchFixture, agent: &AgentCredentials) -> Value {
    let mut feed = SseConnection::open(f.server.addr(), EVENTS, &[]).await;
    let snapshot = feed.next_frame_within(Duration::from_secs(2)).await.unwrap().json();
    let view = snapshot["sessions"].as_array().unwrap().iter().find(|s| s["agentId"] == agent.agent_id).unwrap();
    for private in ["token", "inputPort", "timestamp", "retryCount", "lastError", "launch", "ready"] {
        assert!(view.get(private).is_none(), "session exposed {private}");
    }
    view.clone()
}

#[tokio::test]
async fn full_report_retains_ready_but_only_the_owners_compact_report_releases_input() {
    let f = LaunchFixture::start(false, "omp", json!({})).await;
    let addr = f.server.addr();
    let mut receiver = input_receiver::Receiver::start().await;
    let mut report = full(&f, receiver.port(), true);
    report["data"]["retryCount"] = json!(2);
    report["data"]["lastError"] = json!("timeout");
    let owner = grant(&f, &report).await;
    deny_replay(&f, &report).await;
    let replay = owner.request(addr, "POST", EVENTS, Some(&report.to_string())).await;
    assert_eq!(replay.status, 401);
    assert!(serde_json::from_str::<Value>(&replay.body).unwrap().get("token").is_none());
    assert_eq!(session(&f, &owner).await["state"], "idle");
    let progress = &launch_view(&f.server, &f.id).await["progress"];
    for key in ["nativeIdentity", "registered", "inputReady"] { assert_eq!(progress[key], true); }
    assert_eq!(progress["admitted"], false);
    assert_eq!(progress["retryCount"], 2);
    assert!(!progress["lastError"].as_str().unwrap().is_empty());

    let other = grant(&f, &json!({"kind":"report", "sessionId":"other", "data":{
        "harness":"omp", "cwd":f.report["data"]["cwd"], "inputPort":receiver.port(),
        "forkSources":[{"kind":"root","sessionId":"other"}],
        "value":"idle", "roundSequence":0, "ready":false, "timestamp":0,
    }})).await;
    let data = json!({"value":"working", "roundSequence":1, "timestamp":2, "ready":true});
    let forged = json!({"kind":"report", "agentId":owner.agent_id, "data":data});
    assert_eq!(f.send_event(forged.clone()).await, 401);
    assert_eq!(other.request(addr, "POST", EVENTS, Some(&forged.to_string())).await.status, 401);
    compact(&f, &other, data).await;
    assert_eq!(session(&f, &other).await["state"], "working");
    assert_eq!(session(&f, &owner).await["state"], "idle");
    assert_eq!(owner.event(addr, "heartbeat", None).await.status, 200);
    assert_eq!(launch_view(&f.server, &f.id).await["progress"]["admitted"], false);
    receiver.assert_empty();

    let mut feed = SseConnection::open(addr, EVENTS, &[]).await;
    let before = feed.next_event("snapshot").await.json();
    assert!(before["sessions"].as_array().unwrap().iter().all(|row| row.get("canClose").is_none() && row.get("focusId").is_none()));
    assert_eq!(before["sessions"][0]["herdrTabTitle"], f.host.tabs()[0]["label"]);
    assert!(before["sessions"][1].get("herdrTabTitle").is_none());
    compact(&f, &owner, json!({"value":"idle", "roundSequence":0, "timestamp":2, "ready":false})).await;
    let admitted = feed.next_event("upsert").await.json();
    assert_eq!(admitted["session"]["sessionId"], SESSION);
    assert_eq!(admitted["session"]["canClose"], true);
    assert!(admitted["session"]["focusId"].is_string());
    assert_eq!(receiver.next().await.accept(&owner)["input"], INPUT);
    assert_eq!(f.stage("succeeded").await["agentId"], owner.agent_id);
    deny_replay(&f, &report).await;
    compact(&f, &owner, json!({"value":"working", "roundSequence":2, "timestamp":3, "ready":true})).await;
    assert_eq!(session(&f, &owner).await["roundSequence"], 2);
    receiver.assert_empty();
    f.assert_one_launch();
}

#[tokio::test]
async fn viewer_compact_uses_the_managed_registration_without_relaunching_or_replaying_input() {
    let f = LaunchFixture::start(false, "pi", json!({})).await;
    let mut receiver = input_receiver::Receiver::start().await;
    let mut report = full(&f, receiver.port(), true);
    report["data"]["compactModes"] = json!(["default"]);
    let agent = grant(&f, &report).await;
    compact(&f, &agent, json!({"value":"idle","roundSequence":0,"ready":true,"timestamp":2})).await;
    assert_eq!(receiver.next().await.accept(&agent)["input"], INPUT);
    assert_eq!(f.stage("succeeded").await["agentId"], agent.agent_id);
    let before = session(&f, &agent).await;
    let request = json!({"harness":"pi","sessionId":SESSION,"mode":"default"}).to_string();
    let (response, packet) = tokio::join!(
        post_json_over_tcp(f.server.addr(), "/api/sessions/compact", &request),
        async { receiver.next_at("/compact").await.accept(&agent) }
    );
    assert_eq!(packet, json!({"agentId":agent.agent_id,"harness":"pi","sessionId":SESSION,"mode":"default"}));
    assert_eq!(serde_json::from_str::<Value>(&response.body).unwrap(), json!({"status":"submitted"}));
    assert_eq!(session(&f, &agent).await, before);
    receiver.assert_empty();
    f.assert_one_launch();
}

#[tokio::test]
async fn herdr_focus_uses_the_created_tab_after_rename_and_checks_the_current_host_owner() {
    for (app, harness) in [(false, "omp"), (true, "pi")] {
        let f = LaunchFixture::start(app, harness, json!({})).await;
        let mut receiver = input_receiver::Receiver::start().await;
        let agent = f.ready(receiver.port()).await;
        receiver.next().await.accept(&agent);
        f.stage("succeeded").await;
        let tab = if app { common::read_json_lines(&f.host.path().join("app-tabs.jsonl")).remove(0) }
            else { f.host.tabs().remove(0) };
        let title = if app { &tab["options"]["name"] } else { &tab["label"] };
        assert!(title.as_str().is_some_and(|name| name.starts_with("[审查] alpha")));
        let original = session(&f, &agent).await;
        let calls = f.host.calls();
        assert_eq!(agent.event(f.server.addr(), "heartbeat", Some(json!({"sessionName":"renamed"}))).await.status, 200);
        let view = session(&f, &agent).await;
        assert_eq!(f.host.calls(), calls, "renaming or observing must not poll the host");
        assert_eq!(view["displayName"], "renamed");
        assert_eq!(view["herdrTabTitle"], *title);
        assert_eq!(view["focusId"], original["focusId"]);
        assert!(view["focusId"].is_string());
        let command = json!({"harness":harness,"sessionId":SESSION,"focusId":view["focusId"]});
        let mut invalid = command.clone();
        invalid["tab"] = json!("another-tab");
        focus(&f, &invalid, 400).await;
        let mut other = command.clone();
        other["harness"] = json!(if app { "omp" } else { "pi" });
        focus(&f, &other, 409).await;
        f.clock.advance(Duration::from_secs(11));
        let offline = session(&f, &agent).await;
        assert_eq!(offline["herdrTabTitle"], *title);
        assert!(offline.get("focusId").is_none());
        assert_eq!(focus(&f, &command, 409).await["code"], "session-offline");
        assert_eq!(agent.event(f.server.addr(), "heartbeat", None).await.status, 200);
        if app {
            f.host.set_behavior(json!({"change_app_core":true}));
            focus(&f, &command, 502).await;
            assert!(!f.host.path().join("app-focused.json").exists());
            f.host.set_behavior(json!({}));
        }
        focus(&f, &command, 200).await;
        if app {
            let focused: Value = serde_json::from_slice(&fs::read(f.host.path().join("app-focused.json")).unwrap()).unwrap();
            assert_eq!(focused["pane"], tab["pane"]);
        } else {
            let focuses = calls_of_kind(&f.host, "agent_focus");
            assert_eq!(focuses.len(), 1);
            assert_eq!(focuses[0]["argv"], json!(["tab", "focus", tab["tab_id"]]));
        }
        f.assert_one_launch();
        receiver.assert_empty();
    }
}

#[tokio::test]
async fn herdr_focus_cannot_follow_a_switch_or_replacement_of_the_same_native_session() {
    let mut f = LaunchFixture::start(false, "omp", json!({})).await;
    let file = f.host.path().join("focus.jsonl");
    let header = |id: &str| fs::write(&file, format!("{}\n", json!({"type":"session", "id":id, "cwd":"C:/work"}))).unwrap();
    header(SESSION);
    f.report["data"]["sessionFile"] = json!(file);
    let mut receiver = input_receiver::Receiver::start().await;
    let agent = f.ready(receiver.port()).await;
    receiver.next().await.accept(&agent);
    f.stage("succeeded").await;
    let addr = f.server.addr();
    let original = session(&f, &agent).await;
    let command = json!({"harness":"omp","sessionId":SESSION,"focusId":original["focusId"]});
    header("different");
    assert_eq!(focus(&f, &command, 409).await["code"], "focus-unverified");
    header(SESSION);
    let gate = common::file_gate::Gate::new(&file);
    let pending = common::OpenJsonRequest::submit(addr, FOCUS, &command.to_string()).await;
    assert!(wait_until(Duration::from_secs(3), || gate.reached()).await);
    assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
    let native = json!({"harness":"omp", "cwd":f.report["data"]["cwd"], "pid":f.report["data"]["pid"]});
    let switched = AgentCredentials::register(addr, "switched", native.clone()).await;
    assert_eq!(switched.event(addr, "heartbeat", None).await.status, 200);
    drop(gate);
    assert_eq!(pending.response().await.status, 409);
    let current = session(&f, &switched).await;
    assert_eq!(current["herdrTabTitle"], original["herdrTabTitle"]);
    assert!(current["focusId"].is_string());
    assert_ne!(current["focusId"], original["focusId"]);
    focus(&f, &command, 409).await;
    assert_eq!(switched.event(addr, "unregister", None).await.status, 200);
    let replacement = AgentCredentials::register(addr, SESSION, native).await;
    assert_eq!(replacement.event(addr, "heartbeat", None).await.status, 200);
    let fresh = session(&f, &replacement).await;
    assert_ne!(fresh["focusId"], original["focusId"]);
    focus(&f, &command, 409).await;
    assert!(calls_of_kind(&f.host, "agent_focus").is_empty());
    focus(&f, &json!({"harness":"omp", "sessionId":SESSION, "focusId":fresh["focusId"]}), 200).await;
    assert_eq!(calls_of_kind(&f.host, "agent_focus").len(), 1);
    f.assert_one_launch();
}

#[tokio::test]
async fn only_a_newer_ready_snapshot_can_finish_a_delayed_launch() {
    let f = LaunchFixture::start(true, "pi", json!({})).await;
    let mut receiver = input_receiver::Receiver::start().await;
    let report = full(&f, receiver.port(), false);
    let mut wrong_owner = report.clone();
    wrong_owner["data"]["pid"] = common::read_json_lines(&f.host.path().join("app-tabs.jsonl"))[0]["request"]["bootstrap"].clone();
    deny_replay(&f, &wrong_owner).await;
    for (key, bad) in [("timestamp", json!(-1)), ("lastError", json!("private message")), ("retryCount", json!(-1))] {
        let mut invalid = report.clone();
        invalid["data"][key] = bad;
        assert_eq!(f.send_event(invalid).await, 400);
    }
    let owner = grant(&f, &report).await;
    compact(&f, &owner, json!({"value":"working", "roundSequence":2, "ready":false, "timestamp":4.5, "sessionName":"current"})).await;
    for timestamp in [3.5, 4.5] {
        compact(&f, &owner, json!({"value":"idle", "roundSequence":9, "ready":true, "timestamp":timestamp, "sessionName":"stale"})).await;
    }
    let view = session(&f, &owner).await;
    assert_eq!(view["state"], "working");
    assert_eq!(view["roundSequence"], 2);
    assert_eq!(view["sessionName"], "current");
    assert_eq!(launch_view(&f.server, &f.id).await["progress"]["inputReady"], false);
    receiver.assert_empty();
    compact(&f, &owner, json!({"value":"idle", "roundSequence":2, "ready":true, "timestamp":5})).await;
    assert_eq!(receiver.next().await.accept(&owner)["input"], INPUT);
    assert_eq!(f.stage("succeeded").await["agentId"], owner.agent_id);
    receiver.assert_empty();
}

#[tokio::test]
async fn late_compact_report_recovers_the_session_but_cannot_revive_the_launch() {
    let f = LaunchFixture::start(false, "omp", json!({})).await;
    let receiver = input_receiver::Receiver::start().await;
    let report = full(&f, receiver.port(), true);
    let owner = grant(&f, &report).await;
    f.clock.advance(Duration::from_secs(30));
    let failed = f.stage("failed").await;
    assert_eq!(failed["failure"]["code"], "registration-unconfirmed");
    deny_replay(&f, &report).await;
    compact(&f, &owner, json!({"value":"working", "roundSequence":1, "timestamp":2, "ready":true})).await;
    let view = session(&f, &owner).await;
    assert_eq!(view["online"], true);
    assert_eq!(view["state"], "working");
    assert_eq!(launch_view(&f.server, &f.id).await, failed);
    receiver.assert_empty();
}
