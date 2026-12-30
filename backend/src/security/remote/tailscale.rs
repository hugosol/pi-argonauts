use std::{path::PathBuf, process::Stdio, time::Duration};

use anyhow::{Context, Result, ensure};
use serde_json::{Map, Value};
use tokio::{
    io::AsyncReadExt,
    process::Command,
    time::{sleep, timeout},
};

use crate::environment::probe::{self, ProcessTree};

const UNREADABLE: &str = "无法读取 Tailscale 状态，请检查本机服务和 CLI 权限。";
const STOPPED: &str = "Tailscale Serve 未启动或已退出，请检查 HTTPS 端口和使用权限。";
const CHANGED: &str = "设备域名与保存值不符。请核对网络，确认后关闭再重新开启远程入口。";
const INVALID_RULES: &str = "无法确认 Tailscale Serve 配置，未接管任何转发。";

pub(super) struct Cli {
    path: Option<PathBuf>,
    target: String,
}

pub(super) struct Lease {
    process: ProcessTree,
    session: String,
}

impl Lease {
    pub(super) async fn ended(lease: &mut Option<Self>) {
        if let Some(lease) = lease {
            let _ = lease.process.child.wait().await;
        } else {
            std::future::pending::<()>().await;
        }
    }
}

pub(super) struct Device {
    pub(super) domain: String,
    https: bool,
}

pub(super) fn valid_domain(name: &str) -> bool {
    name.ends_with(".ts.net")
        && !name.bytes().any(|c| c.is_ascii_uppercase())
        && super::dns_name(name)
}

fn dns(name: &str) -> &str {
    name.strip_suffix('.').unwrap_or(name)
}

impl Device {
    fn parse(raw: &Value) -> Result<Self> {
        let this = &raw["Self"];
        ensure!(
            raw["BackendState"] == "Running" && this["Online"] != false,
            "请在本机登录并连接 Tailscale。"
        );
        let domain = dns(this["DNSName"].as_str().unwrap_or_default()).to_ascii_lowercase();
        ensure!(
            raw["CurrentTailnet"]["MagicDNSEnabled"] != false && valid_domain(&domain),
            "请启用 MagicDNS，并确认设备有完整的 ts.net 域名。"
        );
        let https = raw["CertDomains"].as_array().is_some_and(|names| {
            names
                .iter()
                .filter_map(Value::as_str)
                .any(|name| dns(name).eq_ignore_ascii_case(&domain))
        });
        Ok(Self { domain, https })
    }

    fn verify(&self, pinned: &str) -> Result<()> {
        ensure!(self.domain == pinned, CHANGED);
        ensure!(
            self.https,
            "请在 Tailscale 管理页的 DNS 设置中启用 HTTPS Certificates，稍后刷新。"
        );
        Ok(())
    }
}

// A background listener or even one additional path on the same origin is a conflict.
// Return the unique foreground session ID so a replacement cannot pass subsequent checks.
fn inspect(raw: &Value, domain: &str, port: u16, target: &str) -> Result<Option<String>> {
    if raw.is_null() {
        return Ok(None);
    }
    fn field<'a>(
        object: &'a Value,
        key: &str,
        empty: &'a Map<String, Value>,
    ) -> Result<&'a Map<String, Value>> {
        match object.get(key) {
            None => Ok(empty),
            Some(value) => value.as_object().context(INVALID_RULES),
        }
    }
    let empty = Map::new();
    let port_key = port.to_string();
    let address = format!("{domain}:{port}");
    let on_port = |key: &str| {
        key.rsplit_once(':')
            .is_some_and(|(_, suffix)| suffix == port_key)
    };
    let mut matched = None;
    let foreground = field(raw, "Foreground", &empty)?;
    for (id, config) in
        std::iter::once((None, raw)).chain(foreground.iter().map(|(key, value)| (Some(key), value)))
    {
        ensure!(
            config.is_object()
                && id.is_none_or(|id| !id.is_empty() && config.get("Foreground").is_none()),
            INVALID_RULES
        );
        let tcp = field(config, "TCP", &empty)?.get(&port_key);
        let web = field(config, "Web", &empty)?;
        let count = web.keys().filter(|key| on_port(key)).count();
        let funnel = field(config, "AllowFunnel", &empty)?
            .iter()
            .any(|(key, value)| on_port(key) && value.as_bool() != Some(false));
        if tcp.is_none() && count == 0 && !funnel {
            continue;
        }
        let handlers = web
            .get(&address)
            .and_then(|entry| entry["Handlers"].as_object());
        ensure!(
            !funnel
                && id.is_some()
                && matched.is_none()
                && count == 1
                && tcp.and_then(Value::as_object).is_some_and(
                    |entry| entry.len() == 1 && entry.get("HTTPS") == Some(&Value::Bool(true))
                )
                && handlers.is_some_and(|entries| entries.len() == 1
                    && entries
                        .get("/")
                        .and_then(Value::as_object)
                        .is_some_and(|root| root.len() == 1
                            && root.get("Proxy").and_then(Value::as_str) == Some(target))),
            "HTTPS 端口 {port} 已有 Serve 或 Funnel 规则，未接管原转发。请检查 tailscale serve status 或更换端口。"
        );
        matched = id.cloned();
    }
    Ok(matched)
}

impl Cli {
    pub(super) fn new(path: Option<PathBuf>, local_port: u16) -> Self {
        Self {
            path,
            target: format!("http://127.0.0.1:{local_port}"),
        }
    }

    fn spawn(&self, args: &[&str], stdout: Stdio) -> Result<ProcessTree> {
        let path = self
            .path
            .as_ref()
            .context("未找到 Tailscale，请检查 core.tailscale 并重启服务。")?;
        let mut cmd = Command::new(path);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(stdout)
            .stderr(Stdio::null())
            .kill_on_drop(true);
        probe::spawn(cmd).context("无法启动 Tailscale，请检查 core.tailscale 入口和执行权限。")
    }

    async fn json(&self, args: &[&str]) -> Result<Value> {
        const LIMIT: u64 = 1024 * 1024;
        let mut tree = self.spawn(args, Stdio::piped())?;
        let read = async {
            let mut bytes = Vec::new();
            let out = tree.child.stdout.take().context(UNREADABLE)?;
            out.take(LIMIT + 1)
                .read_to_end(&mut bytes)
                .await
                .context(UNREADABLE)?;
            ensure!(
                bytes.len() as u64 <= LIMIT,
                "Tailscale 状态输出超过 1 MiB。"
            );
            ensure!(
                tree.child.wait().await.context(UNREADABLE)?.success(),
                UNREADABLE
            );
            serde_json::from_slice(&bytes).context(UNREADABLE)
        };
        timeout(Duration::from_secs(5), read)
            .await
            .context("读取 Tailscale 状态超时。")?
    }

    pub(super) async fn device(&self) -> Result<Device> {
        Device::parse(&self.json(&["status", "--json", "--peers=false"]).await?)
    }

    async fn rules(&self, domain: &str, port: u16) -> Result<Option<String>> {
        let raw = self.json(&["serve", "status", "--json"]).await?;
        inspect(&raw, domain, port, &self.target)
    }

    pub(super) async fn check(
        &self,
        domain: &str,
        port: u16,
        lease: &mut Option<Lease>,
    ) -> Result<()> {
        let check = async {
            let inspect = async {
                self.device().await?.verify(domain)?;
                self.rules(domain, port).await
            };
            if let Some(owned) = lease {
                let session = tokio::select! {
                    biased;
                    _ = owned.process.child.wait() => anyhow::bail!(STOPPED),
                    result = inspect => result?,
                };
                ensure!(
                    session.as_ref() == Some(&owned.session),
                    "Tailscale Serve 转发已变更，已停止本实例的转发。"
                );
                return Ok(());
            }
            ensure!(
                inspect.await?.is_none(),
                "HTTPS 端口 {port} 已被其他 Serve 会话占用，未接管原转发。"
            );
            // Foreground Serve releases its own rule when its IPC connection closes. Never use off/reset.
            let mut process = self.spawn(
                &["serve", &format!("--https={port}"), &self.target],
                Stdio::null(),
            )?;
            for _ in 0..12 {
                tokio::select! {
                    _ = process.child.wait() => anyhow::bail!(STOPPED),
                    _ = sleep(Duration::from_millis(350)) => (),
                }
                if let Some(session) = self.rules(domain, port).await? {
                    self.device().await?.verify(domain)?;
                    ensure!(
                        process.child.try_wait().context(STOPPED)?.is_none(),
                        STOPPED
                    );
                    *lease = Some(Lease { process, session });
                    return Ok(());
                }
            }
            anyhow::bail!(STOPPED)
        };
        timeout(Duration::from_secs(12), check)
            .await
            .context("核对 Tailscale HTTPS 转发超时。")?
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_listener_must_be_exclusively_https_at_the_pinned_root() {
        let host = "desk.tail.ts.net";
        let target = "http://127.0.0.1:18787";
        let route = json!({
            "TCP": {"8443":{"HTTPS":true}},
            "Web": {"desk.tail.ts.net:8443":{"Handlers":{"/":{"Proxy":target}}}}
        });
        let occupied = json!({"Foreground":{"a":route}});
        let read = |raw: &Value| inspect(raw, host, 8443, target);
        assert!(
            read(&json!({"TCP":{"443":{"HTTPS":true}}}))
                .unwrap()
                .is_none()
        );
        assert_eq!(read(&occupied).unwrap().as_deref(), Some("a"));
        assert!(inspect(&occupied, host, 8443, "http://127.0.0.1:9999").is_err());
        let mut mixed = route.clone();
        mixed["Web"]["desk.tail.ts.net:8443"]["Handlers"]["/other"] = json!({"Text":"shared"});
        for conflict in [
            json!({"Foreground":{"a":route, "b":route}}),
            json!({"Foreground":{"a":mixed}}),
            json!({"Foreground":{"a":route}, "AllowFunnel":{"desk.tail.ts.net:8443":true}}),
            json!({"TCP":{"8443":{"TCPForward":"localhost:80"}}}),
            json!({"Web":{"other.tail.ts.net:8443":{}}}),
            json!({"Foreground":[route]}),
            json!({"TCP":true}),
            route,
        ] {
            assert!(read(&conflict).is_err(), "{conflict}");
        }
    }

    #[test]
    fn certificate_permission_must_cover_the_online_device() {
        let mut device = json!({"BackendState":"Running", "Self":{"DNSName":"Desk.Tail.TS.net."},
            "CertDomains":["other.tail.ts.net"]});
        assert!(
            Device::parse(&device)
                .unwrap()
                .verify("desk.tail.ts.net")
                .is_err()
        );
        device["CertDomains"] = json!(["desk.tail.ts.net"]);
        Device::parse(&device)
            .unwrap()
            .verify("desk.tail.ts.net")
            .unwrap();
        device["Self"]["Online"] = json!(false);
        assert!(Device::parse(&device).is_err());
        device["Self"]["Online"] = json!(true);
        device["CurrentTailnet"] = json!({"MagicDNSEnabled":false});
        assert!(Device::parse(&device).is_err());
        for invalid in [
            "desk",
            "desk.ts.net.evil",
            "name..ts.net",
            "-bad.ts.net",
            "x.ts.net/path",
        ] {
            assert!(!valid_domain(invalid));
        }
    }
}
