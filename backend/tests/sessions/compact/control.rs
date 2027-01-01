use super::*;
use common::{OpenJsonRequest, process::Process};
use input_receiver::Receiver;

const COMPACT: &str = "/api/sessions/compact";
const REPLY: &str = "/api/sessions/conversation";

fn request(harness: &str, id: &str, mode: &str) -> String {
    json!({"harness":harness, "sessionId":id, "mode":mode}).to_string()
}

fn receipt(response: HttpResponse) -> Value {
    assert_eq!(response.status, 200, "{}", response.body);
    serde_json::from_str(&response.body).unwrap()
}

async fn submit(addr: SocketAddr, body: &str) -> Value {
    receipt(post_json_over_tcp(addr, COMPACT, body).await)
}

async fn update(addr: SocketAddr, owner: &AgentCredentials, time: u64, value: &str, status: &str) {
    let mut snapshot = report(time, status, 0);
    snapshot["value"] = json!(value);
    assert_accepted(&owner.event(addr, "report", Some(snapshot)).await);
}

#[tokio::test]
async fn only_main_interface_may_submit_a_typed_mode_to_the_registered_port() {
    let root = common::TempDir::new("compact-security");
    let config = root.path().join("pi-argonauts.toml");
    std::fs::write(&config, format!("core.server.port = 0\n[core.roots]\nproject = '{}'\n[suites]\ndirectory = 'suites'\n[tasks]\nmetadata_file = '{}'\n",
        common::repo_root().display(), common::test_metadata_file().display())).unwrap();
    let server = Process::from_config(&config);
    let addr = server.addr();
    let mut peer = Receiver::start().await;
    let owner = AgentCredentials::register(addr, "self", json!({"harness":"pi","cwd":"C:/work",
        "inputPort":peer.port(),"compactModes":["default"]})).await;
    update(addr, &owner, 1, "idle", "idle").await;
    let body = request("pi", "self", "default");
    for (origin, code) in [(None, 401), (Some("https://untrusted.invalid"), 403)] {
        let denied = common::request_json_with_origin(addr, "POST", COMPACT, Some(&body), origin).await;
        assert_eq!(denied.status, code);
    }
    assert_eq!(owner.request(addr, "POST", COMPACT, Some(&body)).await.status, 401);
    for invalid in [request("pi", "self", "/compact"), request("pi", "self", "soft"),
        request("pi-durable", "self", "default"),
        json!({"harness":"pi","sessionId":"self","mode":"default","input":"/compact"}).to_string(),
        json!({"harness":"pi","sessionId":"self","mode":"default","inputPort":peer.port()}).to_string()] {
        let response = post_json_over_tcp(addr, COMPACT, &invalid).await;
        assert_eq!(response.status, 400, "{}", response.body);
    }
    peer.assert_empty();
    let (response, packet) = tokio::join!(submit(addr, &body), async { peer.next_at("/compact").await.accept(&owner) });
    assert_eq!(response, json!({"status":"submitted"}));
    assert_eq!(packet, json!({"agentId":owner.agent_id,"harness":"pi","sessionId":"self","mode":"default"}));
    peer.assert_empty();
}

#[tokio::test]
async fn required_modes_and_synced_work_are_independent_of_observing_compact() {
    let server = ReportServer::start().await;
    let addr = server.addr();
    let mut peer = Receiver::start().await;
    let path = server._storage.path().join("native.jsonl");
    std::fs::write(&path, "{\"type\":\"session\",\"version\":3,\"id\":\"native\",\"cwd\":\"C:/work\"}\n").unwrap();
    let body = request("omp", "native", "soft");
    let reply = json!({"harness":"omp","sessionId":"native","text":"reply"}).to_string();
    let send = || post_json_over_tcp(addr, REPLY, &reply);
    for modes in [None, Some(json!([])), Some(json!(["soft"])), Some(json!(["snapcompact"])), Some(json!(["snapcompact", "soft"]))] {
        let mut data = json!({"harness":"omp", "cwd":"C:/work", "inputPort":peer.port(), "sessionFile":path});
        let capable = modes.as_ref().is_some_and(|m| m.as_array().unwrap().len() == 2);
        if let Some(modes) = modes { data["compactModes"] = modes; }
        let owner = AgentCredentials::register(addr, "native", data).await;
        assert_eq!(submit(addr, &body).await["status"], "unavailable");
        assert_accepted(&server.state(&owner, "idle").await);
        if !capable {
            assert_eq!(submit(addr, &body).await["status"], "unavailable");
            let (response, packet) = tokio::join!(send(), async { peer.next().await.accept(&owner) });
            assert_eq!(receipt(response)["status"], "submitted");
            assert_eq!(packet["input"], "reply");
        } else {
            let (response, packet) = tokio::join!(submit(addr, &body), async { peer.next_at("/compact").await.accept(&owner) });
            assert_eq!(response["status"], "submitted");
            assert_eq!(packet, json!({"agentId":owner.agent_id,"harness":"omp","sessionId":"native","mode":"soft"}));
            update(addr, &owner, 1, "working", "idle").await;
            assert_eq!(submit(addr, &body).await["status"], "rejected");
            update(addr, &owner, 2, "idle", "compacting").await;
            assert_eq!(submit(addr, &body).await["status"], "rejected");
            assert_eq!(receipt(send().await)["status"], "rejected");
            update(addr, &owner, 3, "awaiting-input", "idle").await;
            let (response, _) = tokio::join!(submit(addr, &body), async { peer.next_at("/compact").await.accept(&owner) });
            assert_eq!(response["status"], "submitted");
            server.advance(Duration::from_secs(11));
            assert_eq!(submit(addr, &body).await["status"], "unavailable");
        }
        assert_accepted(&server.unregister(&owner).await);
        peer.assert_empty();
    }
}

#[tokio::test]
async fn same_agent_can_submit_to_two_sessions_but_not_twice_to_one() {
    let server = ReportServer::start().await;
    let addr = server.addr();
    let mut peer = Receiver::start().await;
    let mut data = json!({"harness":"pi", "cwd":"C:/work", "inputPort":peer.port(), "compactModes":["default"]});
    let a = AgentCredentials::register(addr, "a", data.clone()).await;
    data["forkSources"] = json!([{"kind":"fork", "sessionId":"b", "parentSessionId":"a"}]);
    let b = AgentCredentials::register(addr, "b", data).await;
    assert_eq!(a.agent_id, b.agent_id);
    for owner in [&a, &b] { update(addr, owner, 1, "idle", "idle").await; }
    let first = request("pi", "a", "default");
    let second = request("pi", "b", "default");
    let client = OpenJsonRequest::submit(addr, COMPACT, &first).await;
    let pending = peer.next_at("/compact").await;
    assert_eq!(submit(addr, &first).await["status"], "rejected");
    let (other, packet) = tokio::join!(submit(addr, &second), async { peer.next_at("/compact").await.accept(&b) });
    assert_eq!(packet["sessionId"], "b");
    assert_eq!(other["status"], "submitted");
    client.abort();
    update(addr, &a, 2, "idle", "compacting").await;
    assert_eq!(pending.accept(&a)["sessionId"], "a");
    assert_eq!(submit(addr, &first).await["status"], "rejected");
    let rows = server.read_sessions().await;
    assert_eq!(session_of(&rows, "a")["compactStatus"], "compacting");
    assert_eq!(session_of(&rows, "b")["compactStatus"], "idle");
    peer.assert_empty();
}

#[tokio::test]
async fn one_native_session_keeps_its_submission_slot_until_ack_even_if_readmitted() {
    let server = ReportServer::start().await;
    let addr = server.addr();
    let mut peer = Receiver::start().await;
    let port = peer.port();
    let register = || AgentCredentials::register(addr, "same", json!({"harness":"pi", "cwd":"C:/work",
        "inputPort":port, "compactModes":["default"]}));
    let previous = register().await;
    update(addr, &previous, 1, "idle", "idle").await;
    let body = request("pi", "same", "default");
    let request = OpenJsonRequest::submit(addr, COMPACT, &body).await;
    let held = peer.next_at("/compact").await;
    assert_accepted(&server.unregister(&previous).await);
    let current = register().await;
    update(addr, &current, 1, "idle", "idle").await;
    let duplicate = tokio::time::timeout(Duration::from_secs(2), submit(addr, &body)).await.unwrap();
    assert_eq!(duplicate["status"], "rejected");
    peer.assert_empty();
    held.accept(&previous);
    assert_eq!(receipt(request.response().await)["status"], "submitted");
    let (result, packet) = tokio::join!(submit(addr, &body), async { peer.next_at("/compact").await.accept(&current) });
    assert_eq!(result["status"], "submitted");
    assert_eq!(packet["sessionId"], "same");
}

#[tokio::test]
async fn a_connection_in_progress_cannot_cross_a_session_switch_expiry_or_new_compact() {
    use tokio::io::AsyncReadExt;
    for change in ["offline", "recovered", "switch", "back", "working", "compacting"] {
        let server = ReportServer::start().await;
        let addr = server.addr();
        let listener = common::reserve_high_loopback();
        listener.set_nonblocking(true).unwrap();
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        let replacement = Receiver::start().await;
        let mut data = json!({"harness":"pi","cwd":"C:/work", "inputPort":listener.local_addr().unwrap().port(), "compactModes":["default"]});
        let agent = AgentCredentials::register(addr, "a", data.clone()).await;
        update(addr, &agent, 1, "idle", "idle").await;
        let post = Request::post(COMPACT).header("content-type", "application/json")
            .body(Body::from(request("pi", "a", "default"))).unwrap();
        // Hold the UI request while its selected transport connects, before it can write.
        let mut submission = std::pin::pin!(server.app.clone().oneshot(post));
        let mut context = std::task::Context::from_waker(std::task::Waker::noop());
        assert!(submission.as_mut().poll(&mut context).is_pending());
        let (mut socket, _) = tokio::time::timeout(Duration::from_secs(2), listener.accept()).await.unwrap().unwrap();
        match change {
            "offline" => server.advance(Duration::from_secs(11)),
            "recovered" => {
                server.advance(Duration::from_secs(11));
                update(addr, &agent, 2, "idle", "idle").await;
            }
            "working" => update(addr, &agent, 2, "working", "idle").await,
            "compacting" => update(addr, &agent, 2, "idle", "compacting").await,
            _ => {
                assert_accepted(&server.unregister(&agent).await);
                data["inputPort"] = json!(replacement.port());
                let b = AgentCredentials::register(addr, "b", data.clone()).await;
                if change == "back" {
                    assert_accepted(&server.unregister(&b).await);
                    let current = AgentCredentials::register(addr, "a", data).await;
                    update(addr, &current, 1, "idle", "idle").await;
                }
            }
        }
        let response = tokio::time::timeout(Duration::from_secs(2), submission).await.unwrap().unwrap();
        let bytes = axum::body::to_bytes(response.into_body(), 4096).await.unwrap();
        let result: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(result["status"], if matches!(change, "working" | "compacting") { "rejected" } else { "unavailable" });
        assert_eq!(socket.read(&mut [0]).await.unwrap(), 0);
        replacement.assert_empty();
    }
}

#[tokio::test]
async fn snapcompact_refusal_and_lost_ack_never_retry_fall_back_or_leak_routing_facts() {
    let server = ReportServer::start().await;
    let addr = server.addr();
    let mut peer = Receiver::start().await;
    let path = server._storage.path().join("private.jsonl");
    let owner = AgentCredentials::register(addr, "self", json!({"harness":"omp", "cwd":"C:/work", "sessionFile":path,
        "inputPort":peer.port(), "compactModes":["soft", "snapcompact"]})).await;
    update(addr, &owner, 1, "idle", "idle").await;
    let before = server.read_sessions().await;
    let body = request("omp", "self", "snapcompact");
    let reason = "snapcompact needs a vision-capable model";
    for (status, detail) in [("rejected", reason.to_owned()), ("rejected", "Already compacted".into()), ("unavailable", "Not available".into()),
        ("rejected", owner.token.clone()), ("rejected", path.display().to_string()), ("rejected", format!("127.0.0.1:{}", peer.port()))] {
        let result = json!({"status":status,"reason":detail,"retryable":true}).to_string();
        let (response, packet) = tokio::join!(submit(addr, &body), async { peer.next_at("/compact").await.respond(&owner, result.as_bytes()) });
        assert_eq!(packet, json!({"agentId":owner.agent_id,"harness":"omp","sessionId":"self","mode":"snapcompact"}));
        assert_eq!(response["status"], status);
        assert!(response.get("retryable").is_none());
        if detail == reason || detail == "Already compacted" { assert_eq!(response["reason"], detail); }
        else if status == "rejected" { assert!(response["reason"].as_str().is_none_or(|s| !s.contains(&detail))); }
    }
    let (response, ()) = tokio::join!(submit(addr, &body), async { drop(peer.next_at("/compact").await) });
    assert_eq!(response, json!({"status":"unknown"}));
    assert_eq!(server.read_sessions().await, before);
    peer.assert_empty();
}
