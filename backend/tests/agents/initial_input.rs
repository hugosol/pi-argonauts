use super::*;
use pi_argonauts::clock::ManualClock;
use std::sync::Arc;

pub(super) const INPUT: &str = "Only this initial instruction";
pub(super) const SESSION: &str = "launch-native-session";

struct NoPowerOff;
impl pi_argonauts::PowerOff for NoPowerOff {
    fn power_off(&self) -> Result<(), pi_argonauts::PowerOffFailure> {
        panic!("Agent launch must not authorize power-off")
    }
}

pub(super) struct LaunchFixture {
    pub(super) server: TestServer,
    pub(super) host: HerdrFixture,
    pub(super) clock: Arc<ManualClock>,
    _storage: TempDir,
    pub(super) id: String,
    pub(super) report: Value,
    pub(super) app: bool,
}

impl LaunchFixture {
    pub(super) async fn start(app: bool, harness: &str, mut behavior: Value) -> Self {
        let host = HerdrFixture::new("initial-input");
        let storage = TempDir::new("initial-input-storage");
        behavior["manual_launch_events"] = json!(true);
        host.set_behavior(behavior);
        let clock = Arc::new(ManualClock::new());
        let mut config = config_with(&host, &storage);
        if app {
            fs::write(host.path().join("agent-app-mode"), "").unwrap();
            config.agent_host = crate::common::official_host("app", "bot-playground", host.executable(), host.executable());
        }
        let sessions = Arc::new(pi_argonauts::sessions::SessionsState::with_policy_and_clock(
            config.sessions.policy(), clock.clone(),
        ));
        let server = TestServer::start_app(pi_argonauts::app_with_sessions(&config, Arc::new(NoPowerOff), sessions)).await;
        let cwd = storage.path().join("alpha");
        fs::create_dir(&cwd).unwrap();
        let dock = register(&server, &cwd).await;
        let mut task = default_task();
        task["harness"] = json!(harness);
        let task = save_task(&server, task).await;
        let id = accept_launch(&server, &dock, task["id"].as_str().unwrap(), INPUT).await;
        let init = wait_stage(&server, &id, "initializing").await;
        assert_eq!(init["inputSubmitted"], false);
        let (launch, pid) = if app {
            let tabs = common::read_json_lines(&host.path().join("app-tabs.jsonl"));
            let request = &tabs[0]["request"];
            (request["env"]["PI_ARGONAUTS_LAUNCH_ID"].clone(), request["pid"].clone())
        } else {
            let correlations = common::read_json_lines(&host.path().join("tab-launches.jsonl"));
            (correlations[0]["launch"].clone(), common::read_json_lines(&host.path().join("started.jsonl"))[0]["pid"].clone())
        };
        let report = json!({"sessionId": SESSION, "data": {
            "launchId": launch, "harness": harness, "cwd": cwd, "pid": pid,
        }});
        Self { server, host, clock, _storage: storage, id, report, app }
    }

    pub(super) async fn event(&self, kind: &str) -> u16 {
        let mut report = self.report.clone();
        report["kind"] = json!(kind);
        self.send_event(report).await
    }

    pub(super) async fn send_event(&self, report: Value) -> u16 {
        post_json_over_tcp(self.server.addr(), "/api/sessions/events", &report.to_string()).await.status
    }

    pub(super) async fn ready(&self, port: u16) -> AgentCredentials {
        assert_eq!(self.event("launch_identity").await, 200);
        let data = &self.report["data"];
        let credentials = AgentCredentials::register(self.server.addr(), SESSION, json!({
            "harness": data["harness"], "cwd": data["cwd"], "pid": data["pid"], "sessionFile":data["sessionFile"],
            "launch":{"launchId":data["launchId"]}, "inputPort": port,
        })).await;
        assert_eq!(credentials.event(self.server.addr(), "heartbeat", None).await.status, 200);
        assert_eq!(self.event("launch_ready").await, 200);
        credentials
    }

    pub(super) async fn stage(&self, key: &str) -> Value {
        wait_stage(&self.server, &self.id, key).await
    }

    pub(super) fn assert_one_launch(&self) {
        if self.app {
            assert_eq!(common::read_json_lines(&self.host.path().join("app-tabs.jsonl")).len(), 1);
            assert!(calls_of_kind(&self.host, "agent_start").is_empty());
        } else {
            assert_eq!(self.host.tabs().len(), 1);
            assert_eq!(calls_of_kind(&self.host, "tab_create").len(), 1);
            assert_eq!(calls_of_kind(&self.host, "agent_start").len(), 1);
        }
    }
}

async fn waiting_to_retry(f: &LaunchFixture) {
    tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let view = launch_view(&f.server, &f.id).await;
            assert_eq!(view["stage"], "submitting", "{view}");
            if view["progress"]["retryCount"] == 1 {
                assert!(view["progress"]["lastError"].as_str().is_some_and(|s| !s.is_empty()));
                return;
            }
            tokio::task::yield_now().await;
        }
    }).await.expect("no retry status for an explicitly transient refusal");
}

#[tokio::test]
async fn viewer_can_reply_before_the_first_file_but_not_after_its_removal() {
    for (harness, with_path) in [("pi", true), ("omp", false)] {
        let mut f = LaunchFixture::start(false, harness, json!({})).await;
        let path = f._storage.path().join("first.jsonl");
        if with_path { f.report["data"]["sessionFile"] = json!(path); }
        let mut receiver = input_receiver::Receiver::start().await;
        let agent = f.ready(receiver.port()).await;
        assert_eq!(receiver.next().await.accept(&agent)["input"], INPUT);
        let launch = f.stage("succeeded").await;
        let addr = f.server.addr();
        let url = format!("/api/sessions/conversation?harness={harness}&sessionId={SESSION}");
        let page = get_over_tcp(addr, &url).await;
        assert_eq!(page.status, 200, "{}", page.body);
        assert_eq!(serde_json::from_str::<Value>(&page.body).unwrap(),
            json!({"cwd": f.report["data"]["cwd"], "messages": [], "hasMore": false}));
        let mut reply = launch["session"].clone();
        reply["text"] = json!("first reply");
        let payload = reply.to_string();
        let send = || post_json_over_tcp(addr, "/api/sessions/conversation", &payload);
        let (response, packet) = tokio::join!(send(), async { receiver.next().await.accept(&agent) });
        assert_eq!(serde_json::from_str::<Value>(&response.body).unwrap()["status"], "submitted");
        assert_eq!(packet["sessionId"], SESSION);
        assert_eq!(packet["input"], "first reply");
        assert!(!path.exists());
        if with_path {
            fs::write(&path, format!("{}\n", json!({"type":"session","version":3,"id":SESSION,"cwd":f.report["data"]["cwd"]}))).unwrap();
            assert_eq!(get_over_tcp(addr, &url).await.status, 200);
            fs::remove_file(&path).unwrap();
        } else {
            assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
        }
        assert_eq!(get_over_tcp(addr, &url).await.status, 404);
        assert_eq!(serde_json::from_str::<Value>(&send().await.body).unwrap()["status"], "unavailable");
        receiver.assert_empty();
    }
}

const BUSY: &[u8] = br#"{"status":"rejected","reason":"not ready","retryable":true}"#;

#[tokio::test]
async fn transient_refusal_retries_on_the_original_registration_after_half_a_second() {
    let f = LaunchFixture::start(false, "pi", json!({})).await;
    let mut receiver = input_receiver::Receiver::start().await;
    let agent = f.ready(receiver.port()).await;
    let first = receiver.next().await.respond(&agent, BUSY);
    waiting_to_retry(&f).await;
    f.clock.advance(Duration::from_millis(499));
    assert_eq!(launch_view(&f.server, &f.id).await["stage"], "submitting");
    receiver.assert_empty();
    f.clock.advance(Duration::from_millis(1));
    assert_eq!(receiver.next().await.accept(&agent), first);
    assert_eq!(f.stage("succeeded").await["inputSubmitted"], true);
    receiver.assert_empty();
    f.assert_one_launch();
}

#[tokio::test]
async fn startup_and_input_share_one_deadline_then_resend_is_a_separate_action() {
    let f = LaunchFixture::start(true, "pi", json!({})).await;
    let mut receiver = input_receiver::Receiver::start().await;
    f.clock.advance(Duration::from_millis(29_750));
    let agent = f.ready(receiver.port()).await;
    let original = receiver.next().await.respond(&agent, BUSY);
    waiting_to_retry(&f).await;
    f.clock.advance(Duration::from_millis(250));
    let failed = wait_stage_within(&f.server, &f.id, "failed", Duration::from_secs(2)).await;
    assert_eq!(failed["inputOutcome"], "rejected");
    assert_eq!(failed["canResend"], true);
    assert_eq!(failed["session"], json!({"harness":"pi", "sessionId":SESSION}));
    assert!(!failed.to_string().contains(INPUT));
    receiver.assert_empty();
    let path = format!("/api/agents/{}/resend", f.id);
    let (result, sent) = tokio::join!(common::post_over_tcp(f.server.addr(), &path), async { receiver.next().await.accept(&agent) });
    assert_eq!(sent, original);
    assert_eq!(result.status, 200);
    assert_eq!(serde_json::from_str::<Value>(&result.body).unwrap()["status"], "submitted");
    let after = launch_view(&f.server, &f.id).await;
    assert_eq!(after["stage"], "failed");
    assert_eq!(after["session"], failed["session"]);
    assert_ne!(common::post_over_tcp(f.server.addr(), &path).await.status, 200);
    receiver.assert_empty();
    f.assert_one_launch();
}

#[tokio::test]
async fn manual_resend_cannot_follow_a_replacement_registration_or_overlap_a_click() {
    let f = LaunchFixture::start(false, "omp", json!({})).await;
    let mut receiver = input_receiver::Receiver::start().await;
    let agent = f.ready(receiver.port()).await;
    let refusal = br#"{"status":"rejected","reason":"Missing Skill authorization"}"#;
    receiver.next().await.respond(&agent, refusal);
    assert_eq!(f.stage("failed").await["canResend"], true);
    let addr = f.server.addr();
    let path = format!("/api/agents/{}/resend", f.id);
    let (first, ()) = tokio::join!(common::post_over_tcp(addr, &path), async {
        let request = receiver.next().await;
        assert_eq!(common::post_over_tcp(addr, &path).await.status, 409);
        request.respond(&agent, refusal);
    });
    assert_eq!(first.status, 200);
    assert_eq!(agent.event(addr, "unregister", None).await.status, 200);
    let replacement = AgentCredentials::register(addr, SESSION, json!({
        "cwd":f.report["data"]["cwd"],"harness":"omp","inputPort":receiver.port()
    })).await;
    assert_eq!(replacement.agent_id, agent.agent_id);
    assert_eq!(common::post_over_tcp(addr, &path).await.status, 409);
    receiver.assert_empty();
    f.assert_one_launch();
}

#[tokio::test]
async fn delayed_receipt_at_deadline_is_unknown_and_never_auto_replayed() {
    let f = LaunchFixture::start(false, "omp", json!({})).await;
    let mut receiver = input_receiver::Receiver::start().await;
    f.clock.advance(Duration::from_secs(29));
    let _agent = f.ready(receiver.port()).await;
    let pending = receiver.next().await;
    f.clock.advance(Duration::from_secs(1));
    let failed = wait_stage_within(&f.server, &f.id, "failed", Duration::from_secs(2)).await;
    assert_eq!(failed["inputOutcome"], "unknown");
    assert_eq!(failed["inputSubmitted"], false);
    drop(pending);
    f.clock.advance(Duration::from_secs(5));
    assert_eq!(launch_view(&f.server, &f.id).await, failed);
    receiver.assert_empty();
}

// P21 (S2/S3, controlled App/core): a live launcher and the right launch
// envelope do not prove that the reporter is the child the launcher spawned.
#[tokio::test]
async fn app_requires_the_spawned_agent_not_the_bootstrap_process() {
    let mut f = LaunchFixture::start(true, "pi", json!({})).await;
    let pid = f.report["data"]["pid"].clone();
    let bootstrap = common::read_json_lines(&f.host.path().join("app-tabs.jsonl"))[0]["request"]["bootstrap"].clone();
    f.report["data"]["pid"] = bootstrap.clone();
    let data = &f.report["data"];
    let registration = |pid: u32| json!({"kind":"register", "sessionId":SESSION, "data":{
        "harness":"pi", "cwd":data["cwd"], "pid":pid,
        "launch":{"launchId":data["launchId"]},
        "forkSources":[{"kind":"root","sessionId":SESSION}]
    }});
    assert_eq!(f.send_event(registration(bootstrap.as_u64().unwrap() as u32)).await, 409);
    assert_eq!(f.event("launch_ready").await, 409);
    assert_eq!(f.event("launch_identity").await, 409);
    let view = f.stage("initializing").await;
    assert_eq!(view["harnessStartOutcome"], "started");
    assert!(view.get("agentId").is_none());
    let mut actual = f.report.clone();
    actual["data"]["pid"] = pid;
    actual["kind"] = json!("launch_identity");
    assert_eq!(f.send_event(actual.clone()).await, 200);
    let agent = f.host.register_input(f.server.addr(), SESSION, &actual["data"]).await;
    assert!(calls_of_kind(&f.host, "connect_input").is_empty());
    actual["kind"] = json!("launch_ready");
    assert_eq!(f.send_event(actual).await, 200);
    assert_eq!(f.stage("succeeded").await["agentId"], agent.agent_id);
    let inputs = calls_of_kind(&f.host, "connect_input");
    assert_eq!(inputs.len(), 1);
    assert_eq!(inputs[0]["input"], INPUT);
}

// S2/S3: a replay is not a second grant, nor a veto on the accepted owner
// while it is still waiting for ready. Check the original receiver and token.
#[tokio::test]
async fn replaying_a_managed_registration_cannot_cancel_the_verified_launch() {
    let f = LaunchFixture::start(false, "omp", json!({})).await;
    let addr = f.server.addr();
    let data = &f.report["data"];
    assert_eq!(f.event("launch_identity").await, 200);
    let mut receiver = input_receiver::Receiver::start().await;
    let registration = json!({
        "harness":"omp", "cwd":data["cwd"], "pid":data["pid"], "inputPort":receiver.port(),
        "launch":{"launchId":data["launchId"]},
        "forkSources":[{"kind":"root","sessionId":SESSION}]
    });
    let granted = AgentCredentials::register(addr, SESSION, registration.clone()).await;
    let replay = json!({"kind":"register", "sessionId":SESSION, "data":registration});
    let denied = post_json_over_tcp(addr, "/api/sessions/events", &replay.to_string()).await;
    assert_eq!(denied.status, 409);
    assert!(serde_json::from_str::<Value>(&denied.body).unwrap().get("token").is_none());
    assert_eq!(granted.event(addr, "heartbeat", None).await.status, 200);
    receiver.assert_empty();
    assert_eq!(f.event("launch_ready").await, 200);
    assert_eq!(receiver.next().await.accept(&granted)["input"], INPUT);
    assert_eq!(f.stage("succeeded").await["agentId"], granted.agent_id);
    receiver.assert_empty();
}

#[tokio::test(flavor = "multi_thread")]
async fn ah07_lost_receipt_keeps_the_admitted_session_and_warns_on_reconnect() {
    let f = LaunchFixture::start(false, "omp", json!({})).await;
    let mut receiver = input_receiver::Receiver::start().await;
    let agent = f.ready(receiver.port()).await;
    let addr = f.server.addr();
    let mut feed = SseConnection::open(addr, "/api/sessions/events", &[]).await;
    let initial = feed.next_frame_within(Duration::from_secs(2)).await.unwrap().json();
    assert_eq!(initial["sessions"][0]["agentId"], agent.agent_id);
    assert!(initial["sessions"][0].get("initialInputWarning").is_none());
    drop(receiver.next().await); // request reached the peer; no authenticated result
    let failed = f.stage("failed").await;
    assert_eq!(failed["inputOutcome"], "unknown");
    assert_eq!(failed["harnessStartOutcome"], "started");
    let warning = &failed["failure"]["message"];
    for fact in ["回执", "可能已发送", "不会自动重发"] { assert!(warning.as_str().unwrap().contains(fact)); }
    let update = feed.next_frame_within(Duration::from_secs(2)).await.expect("admitted session must publish its delivery warning").json();
    assert_eq!(update["session"]["initialInputWarning"], *warning);
    assert_eq!(agent.event(addr, "state", Some(json!({"value":"working", "roundSequence":1}))).await.status, 200);
    let mut reconnect = SseConnection::open(addr, "/api/sessions/events", &[]).await;
    let snapshot = reconnect.next_frame_within(Duration::from_secs(2)).await.unwrap().json();
    assert_eq!(snapshot["sessions"][0]["initialInputWarning"], *warning);
    assert_eq!(snapshot["sessions"][0]["state"], "working");
    assert_eq!(launch_view(&f.server, &f.id).await, failed);
    receiver.assert_empty();
    f.assert_one_launch();
    assert!(calls_of_kind(&f.host, "agent_prompt").is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn ah07_app_resume_after_initial_input_rejection_requires_releasing_the_agent() {
    let mut f = LaunchFixture::start(true, "pi", json!({})).await;
    let cwd = f.report["data"]["cwd"].clone();
    let native = Path::new(cwd.as_str().unwrap()).join("native.jsonl");
    fs::write(&native, format!("{}\n", json!({"type":"session","id":SESSION,"cwd":cwd}))).unwrap();
    f.report["data"]["sessionFile"] = json!(native);
    let mut receiver = input_receiver::Receiver::start().await;
    let registration = f.ready(receiver.port()).await;
    let request = receiver.next().await.respond(&registration, br#"{"status":"rejected","reason":"Missing Skill authorization"}"#);
    assert_eq!(request["input"], INPUT);
    let failed = f.stage("failed").await;
    assert_eq!(failed["agentId"], registration.agent_id);
    assert_eq!(failed["inputOutcome"], "rejected");
    assert_eq!(failed["harnessStartOutcome"], "started");
    let message = failed["failure"]["message"].as_str().unwrap();
    for fact in ["Missing Skill authorization", "未提交", "不会自动重发"] { assert!(message.contains(fact), "{message}"); }
    let address = f.server.addr();
    let history = get_over_tcp(address, "/api/agents/history").await;
    assert_eq!(history.status, 200, "{}", history.body);
    let history: Value = serde_json::from_str(&history.body).unwrap();
    let recorded = &history["sessions"][0];
    assert_eq!(recorded["agentId"], registration.agent_id);
    assert_eq!(recorded["records"].as_array().unwrap().len(), 1);
    assert_eq!(recorded["records"][0]["sessionId"], SESSION);
    assert_eq!(recorded["records"][0]["harness"], "pi");

    let request = registration.selection(SESSION, "pi").to_string();
    let occupied = post_json_over_tcp(address, "/api/agents/resume", &request).await;
    assert_eq!(occupied.status, 409, "{}", occupied.body);
    assert_eq!(serde_json::from_str::<Value>(&occupied.body).unwrap()["code"], "session-occupied");
    f.assert_one_launch();

    assert_eq!(registration.event(address, "unregister", None).await.status, 200);
    let pending = tokio::spawn(async move {
        post_json_over_tcp(address, "/api/agents/resume", &request).await
    });
    let tabs = || common::read_json_lines(&f.host.path().join("app-tabs.jsonl"));
    assert!(wait_until(Duration::from_secs(5), || tabs().len() == 2).await);
    let restored_tab = tabs().pop().unwrap();
    let argv = restored_tab["request"]["args"].as_array().unwrap();
    assert!(argv.windows(2).any(|args| args[0] == "--session" && args[1] == json!(native)));
    let report = json!({"kind":"launch_identity", "sessionId":SESSION, "data":{
        "launchId":restored_tab["request"]["env"]["PI_ARGONAUTS_LAUNCH_ID"], "harness":"pi", "cwd":cwd,
        "sessionFile":native, "pid":restored_tab["request"]["pid"],
    }});
    assert_eq!(f.send_event(report.clone()).await, 200);
    let new_registration = common::register_launch(address, SESSION, &report["data"]).await;
    assert_eq!(new_registration.agent_id, registration.agent_id);
    assert!(new_registration.token != registration.token, "Resume must issue fresh credentials");
    let response = tokio::time::timeout(Duration::from_secs(8), pending).await.unwrap().unwrap();
    assert_eq!(response.status, 200, "{}", response.body);
    let resumed: Value = serde_json::from_str(&response.body).unwrap();
    assert_eq!(resumed["outcome"], "restored", "{resumed}");
    let focus: Value = serde_json::from_slice(&fs::read(f.host.path().join("app-focused.json")).unwrap()).unwrap();
    assert_eq!(focus["pane"], restored_tab["pane"]);
    receiver.assert_empty();
    assert!(calls_of_kind(&f.host, "core_send").is_empty());
    assert_eq!(tabs().len(), 2);
    assert!(calls_of_kind(&f.host, "app_tab_close").is_empty());
}
