//! One owner serializes SQLite changes and foreground Serve sessions, independent of HTTP cancellation.
mod tailscale;
#[cfg(test)]
mod tests;

use std::{net::IpAddr, path::PathBuf, sync::Arc, time::Duration};

use anyhow::{Context, Result, ensure};
use axum::http::uri::Authority;
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_rusqlite::Connection;

use tailscale::{Cli, Lease};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Off,
    Tailscale,
    Custom,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    mode: Mode,
    port: u16,
    origin: Option<String>,
}

#[derive(Clone, Serialize)]
pub(super) struct Status {
    mode: Mode,
    port: u16,
    origin: Option<String>,
    active: bool,
    message: String,
}

// A saved Tailscale choice always names a device. Never learn a replacement identity on restart.
#[derive(Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
enum Settings {
    Off { port: u16 },
    Tailscale { port: u16, domain: String },
    Custom { port: u16, origin: String },
}

impl Settings {
    fn decode(value: &str) -> Result<Self> {
        let settings: Self = serde_json::from_str(value)?;
        let port = match &settings {
            Self::Off { port } => port,
            Self::Custom { origin, port } => {
                ensure!(custom_origin(origin)? == *origin, "代理来源无效");
                port
            }
            Self::Tailscale { domain, port } => {
                ensure!(tailscale::valid_domain(domain), "设备域名无效");
                port
            }
        };
        ensure!(*port != 0, "端口不能为 0");
        Ok(settings)
    }

    fn status(&self) -> Status {
        match self {
            Self::Off { port } => Status {
                mode: Mode::Off,
                port: *port,
                origin: None,
                active: false,
                message: "远程入口已关闭。".into(),
            },
            Self::Custom { port, origin } => Status {
                mode: Mode::Custom,
                port: *port,
                origin: Some(origin.clone()),
                active: true,
                message: "已允许此 HTTPS 来源，请自行管理同机代理和证书。".into(),
            },
            Self::Tailscale { port, domain } => Status {
                mode: Mode::Tailscale,
                port: *port,
                origin: Some(https(domain, *port)),
                active: false,
                message: "正在检查 Tailscale 和 HTTPS 转发。".into(),
            },
        }
    }
}

fn https(host: &str, port: u16) -> String {
    if port == 443 {
        format!("https://{host}")
    } else {
        format!("https://{host}:{port}")
    }
}

fn dns_name(host: &str) -> bool {
    host.len() <= 253
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'-')
        })
}

fn custom_origin(input: &str) -> Result<String> {
    const INVALID: &str =
        "请填写唯一的外部 HTTPS 来源，例如 https://argo.example:8443，不含账号、路径、查询或片段。";
    let (scheme, rest) = input.trim().split_once("://").context(INVALID)?;
    let rest = rest.strip_suffix('/').unwrap_or(rest);
    ensure!(
        scheme.eq_ignore_ascii_case("https") && !rest.contains(['@', '/', '?', '#', '\\', '%']),
        INVALID
    );
    let authority = rest.parse::<Authority>().context(INVALID)?;
    let name = authority.host();
    let port = if rest.len() == name.len() {
        443
    } else {
        authority.port_u16().context(INVALID)?
    };
    ensure!(port != 0, INVALID);
    let host = if let Ok(ip) = name.trim_matches(['[', ']']).parse::<IpAddr>() {
        ensure!(ip.is_ipv6() == name.starts_with('['), INVALID);
        let canonical = ip.to_canonical();
        ensure!(
            !canonical.is_loopback() && !canonical.is_unspecified(),
            INVALID
        );
        match ip {
            IpAddr::V4(ip) => ip.to_string(),
            IpAddr::V6(ip) => format!("[{ip}]"),
        }
    } else {
        let name = name.to_ascii_lowercase();
        // Browsers interpret numeric final labels as IPv4, including short and hexadecimal forms.
        let last = name.rsplit('.').next().unwrap();
        ensure!(
            dns_name(&name)
                && name != "localhost"
                && !name.ends_with(".localhost")
                && !last.bytes().all(|c| c.is_ascii_digit())
                && !last
                    .strip_prefix("0x")
                    .is_some_and(|hex| hex.bytes().all(|c| c.is_ascii_hexdigit())),
            INVALID
        );
        name
    };
    Ok(https(&host, port))
}

pub(super) struct Remote {
    requests: mpsc::Sender<Request>,
    status: watch::Receiver<Status>,
}

struct Request {
    update: Option<Update>,
    reply: oneshot::Sender<Result<Status>>,
}

impl Remote {
    pub(super) async fn load(
        db: Connection,
        cli: Option<PathBuf>,
        local_port: u16,
    ) -> Result<Arc<Self>> {
        let saved = db
            .call(|db| {
                db.query_row(
                    "SELECT value FROM settings WHERE key = 'remote_access'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .optional()
            })
            .await?;
        let decoded = saved.as_deref().map(Settings::decode).transpose();
        let invalid = decoded.is_err();
        let settings = decoded
            .unwrap_or_default()
            .unwrap_or(Settings::Off { port: 8443 });
        let mut initial = settings.status();
        if invalid {
            initial.message = "已保存的远程入口设置无效，已关闭远程入口。请在本机重新设置。".into();
        }
        let (publish, status) = watch::channel(initial);
        let (requests, receiver) = mpsc::channel(1);
        let mut owner = Owner {
            db,
            cli: Cli::new(cli, local_port),
            settings,
            lease: None,
        };
        tokio::spawn(async move {
            // Closing the service also cancels in-flight probes and drops the foreground process tree.
            tokio::select! {
                _ = publish.closed() => (),
                _ = owner.run(receiver, &publish) => (),
            }
        });
        Ok(Arc::new(Self { requests, status }))
    }

    pub(super) fn origin(&self) -> Option<String> {
        let status = self.status.borrow();
        if status.active && !self.requests.is_closed() {
            status.origin.clone()
        } else {
            None
        }
    }

    pub(super) async fn wait_until_closed(&self, origin: &str) {
        let mut status = self.status.clone();
        let _ = status
            .wait_for(|s| !s.active || s.origin.as_deref() != Some(origin))
            .await;
    }

    pub(super) fn status(&self) -> Status {
        let mut status = self.status.borrow().clone();
        if self.requests.is_closed() {
            status.active = false;
            status.message = "远程入口管理已停止，请重启服务。".into();
        }
        status
    }

    async fn request(&self, update: Option<Update>) -> Result<Status> {
        let (reply, response) = oneshot::channel();
        ensure!(
            self.requests.send(Request { update, reply }).await.is_ok(),
            "远程入口管理已停止"
        );
        response.await.context("远程入口管理已停止")?
    }

    pub(super) async fn update(self: &Arc<Self>, input: Update) -> Result<Status> {
        self.request(Some(input)).await
    }

    pub(super) async fn refresh(self: &Arc<Self>) -> Status {
        self.request(None).await.unwrap_or_else(|_| self.status())
    }
}

struct Owner {
    db: Connection,
    cli: Cli,
    settings: Settings,
    lease: Option<Lease>,
}

impl Owner {
    async fn save(&mut self, input: Update, publish: &watch::Sender<Status>) -> Result<()> {
        let port = input.port;
        ensure!(port != 0, "HTTPS 端口须在 1 到 65535 之间。");
        let next = match input.mode {
            Mode::Off => Settings::Off { port },
            Mode::Custom => Settings::Custom {
                port,
                origin: custom_origin(input.origin.as_deref().context("请填写外部 HTTPS 来源。")?)?,
            },
            Mode::Tailscale => {
                let domain = match &self.settings {
                    Settings::Tailscale { domain, .. } => domain.clone(),
                    _ => self.cli.device().await?.domain,
                };
                Settings::Tailscale { port, domain }
            }
        };
        let value = serde_json::to_string(&next)?;
        self.db
            .call(move |db| {
                db.execute(
                    "INSERT INTO settings (key, value) VALUES ('remote_access', ?1)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    [value],
                )
            })
            .await
            .context("无法保存远程入口设置。")?;
        if self.settings != next || self.lease.is_none() {
            publish.send_replace(next.status());
            self.lease = None;
            self.settings = next;
        }
        Ok(())
    }

    async fn run(
        &mut self,
        mut requests: mpsc::Receiver<Request>,
        publish: &watch::Sender<Status>,
    ) {
        let mut next_check = tokio::time::Instant::now();
        loop {
            let reply = tokio::select! {
                biased;
                _ = Lease::ended(&mut self.lease) => {
                    self.lease = None;
                    publish.send_modify(|status| {
                        status.active = false;
                        status.message = "Tailscale Serve 已退出，将自动重试。".into();
                    });
                    next_check = tokio::time::Instant::now() + Duration::from_secs(15);
                    continue;
                }
                request = requests.recv() => {
                    let Some(Request { update, reply }) = request else { return };
                    if let Some(input) = update
                        && let Err(error) = self.save(input, publish).await
                    {
                        let _ = reply.send(Err(error));
                        continue;
                    }
                    Some(reply)
                }
                _ = tokio::time::sleep_until(next_check), if matches!(self.settings, Settings::Tailscale { .. }) => None,
            };
            if let Settings::Tailscale { port, domain } = &self.settings {
                let result = self.cli.check(domain, *port, &mut self.lease).await;
                if result.is_err() {
                    self.lease = None;
                }
                publish.send_modify(|status| {
                    status.active = result.is_ok();
                    status.message = match result {
                        Ok(()) => "Tailscale HTTPS 转发已就绪。".into(),
                        Err(error) => error.to_string(),
                    };
                });
                next_check = tokio::time::Instant::now()
                    + Duration::from_secs(if self.lease.is_some() { 30 } else { 15 });
            }
            if let Some(reply) = reply {
                let _ = reply.send(Ok(publish.borrow().clone()));
            }
        }
    }
}
