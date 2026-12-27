use std::{sync::{Arc, Mutex}, time::Instant};

use serde::{Deserialize, Serialize};

use super::{AgentLaunch, Task};

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Progress {
    native_identity: bool,
    registered: bool,
    admitted: bool,
    input_ready: bool,
    input_required: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    retry_count: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_error: Option<String>,
}

/// Native reports may race the host reply. Store their first verified times, not
/// the order in which the launch task happens to observe them.
pub(crate) type NativeEvents = Mutex<NativeTimes>;

#[derive(Clone, Copy, Debug, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub(crate) enum ReportError { Timeout, Transport, Http, InvalidReceipt }

#[derive(Clone, Copy, Debug, Default)]
pub(crate) struct NativeTimes {
    pub(crate) identity: Option<Instant>,
    pub(crate) registration: Option<Instant>,
    pub(crate) ready: Option<Instant>,
    pub(crate) report_retries: u32,
    pub(crate) report_error: Option<ReportError>,
}

#[derive(Clone, Debug)]
pub(super) struct Trace {
    start: Instant,
    prepared: Instant,
    pub(super) events: Arc<NativeEvents>,
    pub(super) host: Option<Instant>,
    pub(super) admitted: Option<Instant>,
    pub(super) submitting: Option<Instant>,
    pub(super) input_required: Option<bool>,
    input_retries: u32,
    input_error: Option<&'static str>,
}

impl Trace {
    pub(super) fn new(start: Instant, send: bool) -> Self {
        Self {
            start, prepared: Instant::now(), events: Arc::default(),
            host: None, admitted: None, submitting: None,
            input_required: if send { None } else { Some(false) },
            input_retries: 0, input_error: None,
        }
    }

    pub(super) fn deadline(&self) -> Instant {
        self.start + crate::agent_host::launch::READY_TIMEOUT
    }

    pub(super) fn retry_input(&mut self, reason: &'static str) {
        self.input_retries += 1;
        self.input_error = Some(reason);
    }

    pub(super) fn progress(&self) -> Progress {
        let events = self.events.lock().unwrap();
        let (count, reason) = if self.submitting.is_some() {
            (self.input_retries, self.input_error)
        } else {
            (events.report_retries, events.report_error.map(|error| match error {
                ReportError::Timeout => "状态上报超时",
                ReportError::Transport => "状态上报连接中断",
                ReportError::InvalidReceipt => "状态上报回执无效",
                ReportError::Http => "状态上报暂时失败",
            }))
        };
        Progress {
            native_identity: events.identity.is_some(),
            registered: events.registration.is_some(),
            admitted: self.admitted.is_some(),
            input_ready: events.ready.is_some(),
            input_required: self.input_required,
            retry_count: (count != 0).then_some(count),
            last_error: reason.map(str::to_owned),
        }
    }

    pub(super) fn log(&self, task: &Task, send: bool, view: &AgentLaunch) {
        let ms = |at: Instant| at.duration_since(self.start).as_millis();
        let events = *self.events.lock().unwrap();
        let total = ms(Instant::now());
        let failed_at = view.failure.as_ref().map(|failure| {
            use super::FailureStage;
            match failure.stage {
                FailureStage::Workspace => "workspace",
                FailureStage::Tab => "tab",
                FailureStage::Submit => "submission",
                FailureStage::Start if view.admission_timed_out && events.identity.is_none() => "nativeIdentity",
                FailureStage::Start if view.admission_timed_out && events.registration.is_none() => "registration",
                FailureStage::Start if view.admission_timed_out || failure.code == "registration-unconfirmed" => "admission",
                FailureStage::Start if self.admitted.is_some() => "inputReady",
                FailureStage::Start => "hostLaunch",
            }
        });
        let record = serde_json::json!({
            "event": "agent_launch", "launchId": view.launch_id, "harness": task.harness.label(),
            "suite": task.env.suite, "sendInitialMessage": send, "stage": view.stage,
            "inputRequired": self.input_required, "inputSubmitted": view.input_submitted,
            "failureCode": view.failure.as_ref().map(|failure| &failure.code),
            "failedAt": failed_at,
            "inputOutcome": view.input_outcome,
            "reportRetries": events.report_retries, "lastReportError": events.report_error,
            "inputRetries": self.input_retries, "lastInputError": self.input_error,
            "ms": {
                "prepare": ms(self.prepared), "hostLaunch": self.host.map(ms),
                "nativeIdentity": events.identity.map(ms),
                "registration": events.registration.map(ms),
                "admission": self.admitted.map(ms), "inputReady": events.ready.map(ms),
                "submissionStart": self.submitting.map(ms), "submission": self.submitting.map(|_| total),
                "total": total,
            },
        });
        use std::io::Write;
        let _ = writeln!(std::io::stderr().lock(), "{record}");
    }
}
