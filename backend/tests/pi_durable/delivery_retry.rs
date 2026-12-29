use super::*;

const BUSY: &[u8] = br#"{"status":"rejected","reason":"not ready","retryable":true}"#;

#[tokio::test]
async fn split_dispatch_retries_only_the_selected_registration() {
    for end in [false, true] {
        let setup = SchedulerFixture::with_driver(SPLIT);
        let host = HerdrFixture::new("node-delivery-retry");
        prepare(&setup, &host, end, !end);
        let (server, agent, owner) = launch(&setup, &host).await;
        let started = script_evidence(&setup, "started.json").await;
        assert_eq!(started["ok"], true, "{started}");
        let registration = &read_json_lines(&host.path().join("agent-registrations.jsonl"))[0];
        let session = registration["sessionId"].as_str().unwrap();
        let original = host.agent_registration(session);
        let addr = server.addr();
        assert_eq!(original.event(addr, "unregister", None).await.status, 200);
        let mut receiver = input_receiver::Receiver::start().await;
        let data = json!({
            "harness":if end {"pi"} else {"omp"}, "cwd":setup.fixture.path("dock"),
            "inputPort":receiver.port(), "business":!end,
        });
        let current = AgentCredentials::register(addr, session, data.clone()).await;
        assert_eq!(current.agent_id, original.agent_id);
        fs::write(setup.fixture.path("dock/submit"), "").unwrap();
        let first = receiver.next().await.respond(&current, BUSY);
        let retry = receiver.next().await;
        if end {
            // Replace the registration before releasing the next rejection.
            // Even the same Agent, native session and port cannot inherit an
            // automatic retry made under another registration's credentials.
            assert_eq!(current.event(addr, "unregister", None).await.status, 200);
            let replacement = AgentCredentials::register(addr, session, data).await;
            assert_eq!(replacement.agent_id, current.agent_id);
            assert_eq!(retry.respond(&current, BUSY), first);
        } else {
            assert_eq!(retry.accept(&current), first);
        }
        let result = script_evidence(&setup, "outcomes.json").await;
        if end {
            assert_eq!(result["first"]["ok"], false, "{result}");
            assert!(result["first"]["error"]["message"].as_str().unwrap().contains("work not submitted"), "{result}");
            assert_eq!(result["replay"]["error"], result["first"]["error"]);
        } else {
            for stage in ["first", "replay"] {
                assert_eq!(result[stage]["ok"], true, "{result}");
                assert_eq!(result[stage]["value"]["agentId"], current.agent_id);
            }
        }
        receiver.assert_empty();
        assert!(!host.calls().iter().any(|call| matches!(call["kind"].as_str(), Some("connect_input" | "agent_prompt"))));
        release(server, agent, owner).await;
    }
}
