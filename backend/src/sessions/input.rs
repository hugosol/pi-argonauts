//! Direct connect-argo input. The port is routing information, not proof of
//! ownership: only the current registration can read the input or acknowledge it.
use std::{net::{Ipv4Addr, SocketAddrV4}, time::Duration};

use aes_gcm::{Aes256Gcm, AeadInPlace, KeyInit, aead::{Aead, OsRng, Payload, rand_core::RngCore}};
use axum::{body::{Body, to_bytes}, http::{Request, StatusCode}};
use hyper::client::conn::http1;
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::net::TcpStream;

use super::{AgentStamp, Inner, SessionRow, SessionsState};

const REQUEST_LIMIT: usize = 8 * 1024 * 1024;
const RESPONSE_LIMIT: usize = 64 * 1024;
const TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Clone, Copy)]
pub enum Recipient<'a> {
    Agent(&'a str),
    /// Business admission only. Callers remain responsible for role authorization.
    Business(&'a str),
    Session { harness: &'a str, session_id: &'a str },
}

#[derive(Debug, PartialEq, Eq)]
pub enum InputError {
    Unavailable,
    Rejected,
    Unknown,
}

// Cap the serialized body, including JSON escapes, before allocating beyond
// the receiver budget. The nonce is already present; reserve room for the tag.
struct Envelope(Vec<u8>);

impl std::io::Write for Envelope {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        if bytes.len() > REQUEST_LIMIT - 16 - self.0.len() {
            return Err(std::io::ErrorKind::FileTooLarge.into());
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> std::io::Result<()> { Ok(()) }
}

#[derive(Clone, Copy)]
enum Destination<'a> {
    Current(Recipient<'a>),
    Launch(AgentStamp),
    Conversation(AgentStamp, Option<&'a str>),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Selection {
    #[serde(skip)]
    stamp: AgentStamp,
    agent_id: String,
    harness: String,
    session_id: String,
}

impl Selection {
    fn new(row: &SessionRow) -> Self {
        Self {
            stamp: row.stamp, agent_id: row.agent_id.clone(),
            harness: row.harness.clone(), session_id: row.session_id.clone(),
        }
    }
}

#[derive(Clone, Copy, Serialize)]
#[serde(untagged)]
pub(crate) enum Input<'a> {
    Text(&'a str),
    Skill { name: &'a str, args: &'a str, instructions: &'a str },
}

#[derive(Serialize)]
struct Message<'a> {
    #[serde(flatten)]
    target: &'a Selection,
    input: Input<'a>,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub(crate) enum Receipt {
    Submitted,
    Rejected { reason: String, #[serde(default)] retryable: bool },
    Unknown,
}

// Retain a failed manual delivery only for the lifetime of its exact registration.
pub(super) struct PendingInput {
    launch_id: String,
    text: String,
    skill: Option<(String, String)>,
}

impl PendingInput {
    fn input(&self) -> Input<'_> {
        match &self.skill {
            Some((name, args)) => Input::Skill { name, args, instructions: &self.text },
            None => Input::Text(&self.text),
        }
    }
}

impl SessionsState {
    pub(crate) async fn retain_initial(&self, stamp: AgentStamp, launch_id: String, input: Input<'_>) -> bool {
        let mut inner = self.inner.lock().await;
        let Some(row) = inner.rows.get_mut(&stamp.generation).filter(|row| row.stamp == stamp && row.input_port.is_some()) else {
            return false;
        };
        let (text, skill) = match input {
            Input::Text(text) => (text, None),
            Input::Skill { name, args, instructions } => (instructions, Some((name.to_owned(), args.to_owned()))),
        };
        row.pending_input = Some(PendingInput { launch_id, text: text.to_owned(), skill });
        true
    }

    pub(crate) async fn resend_initial(&self, launch_id: &str) -> Option<&'static str> {
        let (stamp, pending) = {
            let mut inner = self.inner.lock().await;
            let row = inner.rows.values_mut().find(|row| row.pending_input.as_ref().is_some_and(|p| p.launch_id == launch_id))?;
            (row.stamp, row.pending_input.take()?)
        };
        let status = match self.send(Destination::Launch(stamp), pending.input(), || true).await {
            Ok(Receipt::Submitted) => "submitted",
            Ok(Receipt::Rejected { .. }) | Err(InputError::Rejected) => "rejected",
            Ok(Receipt::Unknown) | Err(InputError::Unknown) => "unknown",
            Err(InputError::Unavailable) => "unavailable",
        };
        let mut inner = self.inner.lock().await;
        if let Some(row) = inner.rows.get_mut(&stamp.generation).filter(|row| row.stamp == stamp) {
            if status == "submitted" {
                row.initial_input_warning = None;
                self.hub.publish(super::Observation::SessionUpsert(row.view(self.now(), self.policy)));
            } else {
                row.pending_input = Some(pending);
            }
        }
        Some(status)
    }

    fn recipient<'a>(&self, inner: &'a Inner, destination: Destination<'_>) -> Option<&'a SessionRow> {
        // Select before checking availability: a retained business admission
        // or an ambiguous group must never fall through to another session.
        match destination {
            Destination::Launch(stamp) => inner.rows.get(&stamp.generation).filter(|row| row.stamp == stamp),
            Destination::Conversation(stamp, file) => inner.rows.get(&stamp.generation)
                .filter(|row| row.stamp == stamp && row.session_file.as_deref() == file),
            Destination::Current(recipient) => match recipient {
                Recipient::Agent(id) => inner.target_row(id),
                Recipient::Business(id) => inner.business_row(id),
                Recipient::Session { harness, session_id } => inner.rows.values().find(|row| row.is_native(harness, session_id)),
            },
        }
    }

    fn input_port(&self, row: &SessionRow, stamp: AgentStamp) -> Option<u16> {
        row.input_port.filter(|_| row.stamp == stamp && self.policy.is_online(row.last_seen, self.now())).map(Into::into)
    }

    /// Success means that the receiver invoked native input, not that a model
    /// answered. Unknown outcomes must not be replayed.
    pub async fn send_input(&self, recipient: Recipient<'_>, text: &str) -> Result<(), InputError> {
        self.send_input_if(recipient, text, || true).await
    }

    /// Commit role authorization only after connecting and rechecking the exact registration.
    pub(crate) async fn send_input_if(&self, recipient: Recipient<'_>, text: &str, authorize: impl FnOnce() -> bool) -> Result<(), InputError> {
        self.send_text(Destination::Current(recipient), text, authorize).await
    }

    pub(super) async fn reply(&self, stamp: AgentStamp, file: Option<&str>, text: &str) -> Result<(), InputError> {
        self.send_text(Destination::Conversation(stamp, file), text, || true).await
    }

    async fn send_text(&self, destination: Destination<'_>, text: &str, authorize: impl FnOnce() -> bool) -> Result<(), InputError> {
        match self.send(destination, Input::Text(text), authorize).await? {
            Receipt::Submitted => Ok(()),
            Receipt::Rejected { .. } => Err(InputError::Rejected),
            Receipt::Unknown => Err(InputError::Unknown),
        }
    }

    pub(crate) async fn send_current(&self, recipient: Recipient<'_>, input: Input<'_>) -> Result<Receipt, InputError> {
        self.submit(input, self.now() + TIMEOUT, || Some(Destination::Current(recipient)),
            |_| std::future::ready(())).await
    }

    pub(crate) async fn send_initial<F: Future<Output = ()>>(
        &self, input: Input<'_>, deadline: std::time::Instant,
        admission: impl Fn() -> Option<AgentStamp>, on_retry: impl Fn(&'static str) -> F,
    ) -> Result<Receipt, InputError> {
        self.submit(input, deadline, || admission().map(Destination::Launch), on_retry).await
    }

    /// Resolve the current recipient at first submission, then pin its exact
    /// registration across the whole retry budget, including connection setup.
    async fn submit<'a, F: Future<Output = ()>>(
        &self, input: Input<'_>, deadline: std::time::Instant,
        destination: impl Fn() -> Option<Destination<'a>>, on_retry: impl Fn(&'static str) -> F,
    ) -> Result<Receipt, InputError> {
        use crate::clock::sleep_until;
        let mut selected = None;
        let clock = self.clock.as_ref();
        loop {
            let Some(destination) = destination() else { break Err(InputError::Unavailable) };
            if self.now() >= deadline { break Err(InputError::Unavailable); }
            let mut sent = false;
            let attempt = async {
                let result = self.deliver(destination, &mut selected, input, || {
                    sent = self.now() < deadline;
                    sent
                }).await;
                let retry = match (&result, &selected) {
                    (Ok(Receipt::Rejected { retryable: true, .. }), _) => Some("接收端暂时无法接受输入"),
                    (Err(InputError::Unavailable), Some(selection)) => {
                        let inner = self.inner.lock().await;
                        self.recipient(&inner, destination).and_then(|row| self.input_port(row, selection.stamp))
                            .map(|_| "输入连接暂时不可用")
                    }
                    _ => None,
                };
                (result, retry)
            };
            let (result, retry) = tokio::select! {
                biased;
                () = sleep_until(clock, deadline) => break Err(if sent { InputError::Unknown } else { InputError::Unavailable }),
                outcome = attempt => outcome,
            };
            let Some(reason) = retry else { break result };
            let retry_at = self.now() + Duration::from_millis(500);
            on_retry(reason).await;
            sleep_until(clock, retry_at.min(deadline)).await;
            if self.now() >= deadline { break result; }
        }
    }

    async fn send(&self, destination: Destination<'_>, input: Input<'_>, authorize: impl FnOnce() -> bool) -> Result<Receipt, InputError> {
        tokio::time::timeout(TIMEOUT, self.deliver(destination, &mut None, input, authorize)).await.unwrap_or(Err(InputError::Unknown))
    }

    async fn deliver(&self, destination: Destination<'_>, selected: &mut Option<Selection>, input: Input<'_>, authorize: impl FnOnce() -> bool) -> Result<Receipt, InputError> {
        use InputError::*;
        let (address, stamp, key, target) = {
            let inner = self.inner.lock().await;
            let row = self.recipient(&inner, destination).ok_or(Unavailable)?;
            let selection = selected.get_or_insert_with(|| Selection::new(row));
            let port = self.input_port(row, selection.stamp).ok_or(Unavailable)?;
            (SocketAddrV4::new(Ipv4Addr::LOCALHOST, port), row.stamp, Sha256::digest(&row.token), &*selection)
        };
        let cipher = Aes256Gcm::new(&key);
        let mut nonce = [0; 12];
        OsRng.try_fill_bytes(&mut nonce).map_err(|_| Rejected)?;
        let mut envelope = Envelope(nonce.to_vec());
        serde_json::to_writer(&mut envelope, &Message { target, input }).map_err(|_| Rejected)?;
        let Envelope(mut body) = envelope;
        let tag = cipher.encrypt_in_place_detached((&nonce).into(), b"connect-argo/input/v1", &mut body[12..])
            .map_err(|_| Rejected)?;
        body.extend_from_slice(&tag);
        let request = Request::post("/input").header("host", address.to_string())
            .header("content-type", "application/octet-stream").header("connection", "close")
            .body(Body::from(body)).map_err(|_| Rejected)?;

        // No pool, proxy, DNS lookup, redirects or retries. Drive this one
        // connection in the caller's future so timeout also closes the socket.
        let socket = TcpStream::connect(address).await.map_err(|_| Unavailable)?;
        let (mut sender, connection) = http1::handshake(TokioIo::new(socket)).await.map_err(|_| Unavailable)?;
        let pending = {
            let inner = self.inner.lock().await;
            if self.recipient(&inner, destination).and_then(|row| self.input_port(row, stamp)).is_none() || !authorize() {
                return Err(Unavailable);
            }
            sender.send_request(request)
        };
        let receive = async {
            let response = pending.await.map_err(|_| Unknown)?;
            if response.status() != StatusCode::OK { return Err(Unknown); }
            to_bytes(Body::new(response.into_body()), RESPONSE_LIMIT).await.map_err(|_| Unknown)
        };
        tokio::pin!(receive);
        let bytes = tokio::select! {
            result = &mut receive => result,
            _ = connection => receive.await,
        }?;
        let (iv, ciphertext) = bytes.split_at_checked(12).ok_or(Unknown)?;
        let aad = [b"connect-argo/result/v1".as_slice(), &nonce].concat();
        let plain = cipher.decrypt(iv.into(), Payload { msg: ciphertext, aad: &aad }).map_err(|_| Unknown)?;
        let mut receipt = serde_json::from_slice(&plain).map_err(|_| Unknown)?;
        if let Receipt::Rejected { reason, .. } = &mut receipt {
            let inner = self.inner.lock().await;
            let row = inner.rows.get(&stamp.generation);
            if reason.trim().is_empty() || row.is_none_or(|row| reason.contains(&row.token)) {
                *reason = "接收端拒绝调用原生输入接口".into();
            }
        }
        Ok(receipt)
    }
}
