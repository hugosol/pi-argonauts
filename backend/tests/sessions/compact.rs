use super::*;
use common::AgentCredentials;

mod control;

fn report(timestamp: u64, status: &str, sequence: u64) -> Value {
    json!({"value":"working", "roundSequence":4, "ready":true, "timestamp":timestamp,
        "compactStatus":status, "compactSequence":sequence})
}

async fn admit(server: &ReportServer) -> AgentCredentials {
    let mut data = report(1, "idle", 0);
    data["cwd"] = json!("C:/work");
    data["harness"] = json!("omp");
    data["forkSources"] = json!([{"kind":"root", "sessionId":"native"}]);
    data["compactModes"] = json!(["soft", "snapcompact"]);
    let event = json!({"kind":"report", "sessionId":"native", "data":data});
    AgentCredentials::from_registration(&post_json_over_tcp(server.addr(), EVENTS, &event.to_string()).await)
}

fn observation(row: &Value, agent: &AgentCredentials, status: &str, sequence: u64) {
    assert_eq!(row["agentId"], agent.agent_id);
    assert_eq!(row["harness"], "omp");
    assert_eq!(row["sessionId"], "native");
    assert_eq!(row["compactModes"], json!(["soft", "snapcompact"]));
    assert_eq!(row["compactStatus"], status);
    assert_eq!(row["compactSequence"], sequence);
    assert_eq!(row["state"], "working");
    assert_eq!(row["roundSequence"], 4);
}

#[tokio::test]
async fn only_new_reports_advance_compact_on_both_streams_without_completing_a_round() {
    let server = ReportServer::start().await;
    let agent = admit(&server).await;
    assert_accepted(&server.monitor(&agent, true).await);
    let mut clients = [server.observe().await, server.observe().await];
    for client in &clients { observation(&client.first_sessions()[0], &agent, "idle", 0); }
    let publish = |data| agent.event(server.addr(), "report", Some(data));
    for (time, status, sequence) in [(2,"compacting",0), (4,"idle",1), (7,"idle",2)] {
        assert_accepted(&publish(report(time, status, sequence)).await);
        for client in &mut clients {
            let view = client.session_upsert_within("native", true, Duration::from_secs(2)).await;
            observation(&view, &agent, status, sequence);
        }
        assert_accepted(&publish(report(time, "idle", 20)).await);
        assert_accepted(&publish(report(time - 1, "compacting", 10)).await);
        assert_accepted(&publish(report(time + 1, status, sequence)).await);
    }
    let snapshot = server.observe().await;
    observation(&snapshot.first_sessions()[0], &agent, "idle", 2);
    assert_eq!(snapshot.first_shutdown()["phase"], "none");
    assert_eq!(monitored_ids(&snapshot.first_shutdown()), [agent.agent_id.clone()]);
    assert_eq!(server.double.calls(), 0);
    let mut done = report(9, "idle", 2);
    done["value"] = json!("awaiting-input");
    assert_accepted(&publish(done).await);
    for client in &mut clients {
        let view = client.session_upsert_within("native", true, Duration::from_secs(2)).await;
        assert_eq!(view["state"], "awaiting-input");
    }
    assert_eq!(server.observe().await.first_shutdown()["phase"], "counting-down");
    assert_eq!(server.double.calls(), 0);
}

#[tokio::test]
async fn heartbeat_preserves_long_compact_until_offline_then_only_the_current_admission_recovers() {
    let server = ReportServer::start().await;
    let agent = admit(&server).await;
    let mut client = server.observe().await;
    for time in 2..=6 {
        server.advance(Duration::from_secs(9));
        assert_accepted(&agent.event(server.addr(), "report", Some(report(time, "compacting", 0))).await);
    }
    let changed = client.session_upsert_within("native", true, Duration::from_secs(2)).await;
    observation(&changed, &agent, "compacting", 0);
    observation(&server.read_sessions().await[0], &agent, "compacting", 0);
    server.advance(Duration::from_secs(11));
    server.maintain().await;
    let offline = client.session_upsert_within("native", false, Duration::from_secs(2)).await;
    assert!(offline.get("compactStatus").is_none());
    assert_accepted(&agent.event(server.addr(), "report", Some(report(7, "idle", 1))).await);
    let recovered = client.session_upsert_within("native", true, Duration::from_secs(2)).await;
    observation(&recovered, &agent, "idle", 1);
    server.advance(Duration::from_secs(41));
    server.maintain().await;
    assert!(server.read_sessions().await.is_empty());
    let current = admit(&server).await;
    assert_eq!(agent.agent_id, current.agent_id);
    let obsolete = agent.event(server.addr(), "report", Some(report(100, "compacting", 2))).await;
    assert_rejected(&obsolete, 401, "invalid-agent-credentials");
    observation(&server.read_sessions().await[0], &current, "idle", 0);
}
