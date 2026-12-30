//! 共享观察流：会话、关机状态与 viewer 走同一条只读 SSE 长连接。
//!
//! 首帧包含三份快照。会话增量沿用 `upsert` / `remove`，`shutdown` 和 `viewer` 各自携带完整状态。
//! 读路径先订阅再取快照，写入都在各自的状态锁内发布。客户端按 viewer 版本丢弃已包含在快照里的变化。
//! 订阅者落后太多（[`RecvError::Lagged`]）时丢弃错过的增量、重发一帧完整快照，读连接不追赶历史。
//!
//! 时间编码只有一种：截止时间与服务端时间都是**服务端时钟的 Unix 毫秒**。前端据此对齐自己与后端的
//! 时钟偏差，后端到期执行只按自己的时钟推进。

use futures_util::stream;
use tokio::sync::broadcast;
use tokio::sync::broadcast::error::RecvError;

use crate::AppState;
use crate::shutdown::ShutdownView;
use crate::sessions::SessionView;

pub use super::viewer::ViewerSnapshot;
use std::sync::Arc;

/// 每帧对应一个独立的状态变化。
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Observation {
    /// 某个会话被建行或发生了变化。
    SessionUpsert(SessionView),
    /// 某个会话被注销。
    SessionRemove { agent_id: String, harness: String, session_id: String },
    /// 关机状态发生变化：携带**完整**关机状态，而不是差分。
    Shutdown(ShutdownView),
    Viewer(Arc<ViewerSnapshot>),
}

/// 每个订阅者的有界帧缓冲：落后太多时丢弃增量（读路径用重发快照收敛），不拖慢写入方。
const FRAME_BUFFER: usize = 64;

/// 共享观察流的发布端：会话表与关机安排都往这里发帧，读路径从这里订阅。
///
/// 通道由一方创建、另一方共享；发布发生在各自的状态锁内，因此帧顺序与可见变化的发生顺序一致。
pub struct Hub {
    tx: broadcast::Sender<Observation>,
}

impl Hub {
    /// 空通道：还没有任何订阅者，也没有任何可见变化。
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(FRAME_BUFFER);
        Self { tx }
    }

    /// 订阅可见变化。每个读连接各有一条独立的有界缓冲。
    pub fn subscribe(&self) -> broadcast::Receiver<Observation> {
        self.tx.subscribe()
    }

    /// 发布一帧。发送是同步的、不跨 `.await`，因此在状态锁内调用不会把锁带进等待。
    pub(crate) fn publish(&self, frame: Observation) {
        // 没有订阅者时发送失败，那只意味着没有人在看：可见变化本身照常留在状态里。
        let _ = self.tx.send(frame);
    }
}

impl Default for Hub {
    fn default() -> Self {
        Self::new()
    }
}

/// Typed observation data; the HTTP adapter alone chooses SSE framing.
pub(crate) enum ObservationEvent {
    Snapshot { sessions: Vec<SessionView>, shutdown: ShutdownView, viewer: Arc<ViewerSnapshot> },
    Change(Observation),
}

/// Subscribe before the immediate snapshot; recover lag with the current complete view.
pub(crate) async fn observe(state: &AppState) -> impl futures_util::Stream<Item = ObservationEvent> + Send + use<> {
    let sessions = state.sessions.clone();
    let shutdown = state.shutdown.clone();
    let viewer = state.viewer.clone();
    // 先订阅、再取首帧：订阅之前的可见变化都在快照里，之后的都会作为帧送达。
    let receiver = sessions.observation().subscribe();
    let first = (sessions.snapshot().await, shutdown.snapshot().await, viewer.snapshot());
    stream::unfold((receiver, Some(first)), move |(mut receiver, pending)| {
        let sessions = sessions.clone();
        let shutdown = shutdown.clone();
        let viewer = viewer.clone();
        async move {
            let (views, shutdown_view, viewer) = match pending {
                Some(snapshot) => snapshot,
                None => match receiver.recv().await {
                    Ok(frame) => {
                        return Some((ObservationEvent::Change(frame), (receiver, None)));
                    }
                    Err(RecvError::Lagged(_)) => {
                        receiver = receiver.resubscribe();
                        (sessions.snapshot().await, shutdown.snapshot().await, viewer.snapshot())
                    }
                    Err(RecvError::Closed) => return None,
                },
            };
            Some((
                ObservationEvent::Snapshot { sessions: views, shutdown: shutdown_view, viewer },
                (receiver, None),
            ))
        }
    })
}
