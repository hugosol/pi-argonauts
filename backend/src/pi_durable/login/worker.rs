use std::{
    io::{self, BufRead, BufReader, PipeWriter, Read, Write},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tokio::{sync::mpsc, task::spawn_blocking, time::timeout};

use super::{Problem, Provider, Runtime, TIMEOUT, UNAVAILABLE};
use crate::{config::AuthMode, node::resolve_node, windows_owned_runtime::WindowsOwnedRuntime};
use crate::pi_durable::{MAX_FRAME, encode_command};

#[derive(Serialize)]
#[serde(tag = "action", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub(super) enum Command {
    List,
    Key { provider: String, key: String, account_id: Option<String>, gateway_id: Option<String> },
    Logout { provider: String },
    Test { provider: String, model: String },
    Codex,
    Callback { url: String },
    Cancel,
}

#[derive(Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub(super) enum Reply {
    Pending { url: String },
    Done { #[serde(default)] providers: Vec<Provider> },
    Error { code: String },
}

fn problem(code: &str) -> Problem {
    match code {
        "auth-file" => Problem("auth-file", "无法读写凭据文件，请检查文件内容和访问权限。"),
        "auth-invalid" => Problem("auth-invalid", "凭据缺失或无效，请检查模型服务登录。"),
        "invalid-key" => Problem("invalid-key", "请输入有效的 API Key 原文，不支持命令或环境变量引用。"),
        "unknown-provider" => Problem("unknown-provider", "该服务商不支持此登录方式。"),
        "unknown-model" => Problem("unknown-model", "请重新选择该服务商的可用模型。"),
        "test-failed" => Problem("test-failed", "连接测试失败，请检查凭据、模型权限和网络。"),
        "login-failed" => Problem("login-failed", "登录未完成，请检查网络和授权结果。"),
        "cancelled" => Problem("cancelled", "已取消授权。"),
        "invalid-callback" => Problem("invalid-callback", "回调地址无效或与本次授权不匹配，请重新登录。"),
        "proxy-configuration" => Problem("proxy-configuration", "请检查 core.server.proxy 的 HTTP 代理配置。"),
        _ => UNAVAILABLE,
    }
}

pub(super) struct Worker {
    process: WindowsOwnedRuntime,
    replies: mpsc::Receiver<Reply>,
}

impl Worker {
    pub(super) async fn run(runtime: &Runtime, command: Command) -> Result<Reply, Problem> {
        let mut worker = Self::start(runtime, command)?;
        match worker.next(Duration::from_secs(90)).await? {
            done @ Reply::Done { .. } => Ok(done),
            _ => Err(UNAVAILABLE),
        }
    }

    pub(super) fn start(runtime: &Runtime, command: Command) -> Result<Self, Problem> {
        let config = runtime.config.as_ref().ok_or(Problem("auth-file", "未配置凭据文件，请设置 Pi 目录或切换到自管模式。"))?;
        runtime.login.config.check_path().map_err(|_| Problem("auth-file", "凭据路径不安全，请检查本机配置，不要让自管文件与借用文件重合。"))?;
        let executable = resolve_node(&config.node).ok_or(UNAVAILABLE)?;
        let cli = &runtime.cli;
        let proxy = if matches!(command, Command::Test { .. } | Command::Codex) {
            runtime.proxy.as_ref().map_err(|_| problem("proxy-configuration"))?.as_deref()
        } else {
            None
        };
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Init<'a> {
            command: &'static str,
            auth_file: &'a std::path::Path,
            managed: bool,
            proxy: Option<&'a str>,
            #[serde(flatten)]
            action: Command,
        }
        let bytes = encode_command(&Init {
            command: "model-login",
            auth_file: &config.auth_file,
            managed: config.auth_mode == AuthMode::Managed,
            proxy,
            action: command,
        }).map_err(|_| UNAVAILABLE)?;
        let mut process = WindowsOwnedRuntime::spawn(&executable, cli.parent().ok_or(UNAVAILABLE)?, &[cli.as_os_str()])
            .map_err(|_| UNAVAILABLE)?;
        let mut stderr = process.stderr.take().unwrap();
        spawn_blocking(move || io::copy(&mut stderr, &mut io::sink()));
        let mut input = process.stdin.as_ref().unwrap().try_clone().map_err(|_| UNAVAILABLE)?;
        let mut reader = BufReader::new(process.stdout.take().unwrap());
        let (tx, replies) = mpsc::channel(1);
        // Keep the Job in the async owner so cancellation closes the pipes even during a blocked read.
        spawn_blocking(move || {
            if input.write_all(&bytes).is_err() { return; }
            drop(bytes);
            drop(input);
            let mut line = Vec::new();
            loop {
                line.clear();
                if reader.by_ref().take(MAX_FRAME).read_until(b'\n', &mut line).is_err() || line.last() != Some(&b'\n') { break; }
                let Ok(reply) = serde_json::from_slice::<Reply>(&line) else { break };
                let pending = matches!(reply, Reply::Pending { .. });
                if tx.blocking_send(reply).is_err() || !pending { break; }
            }
        });
        Ok(Self { process, replies })
    }

    pub(super) async fn receive(&mut self) -> Result<Reply, Problem> {
        match self.replies.recv().await.ok_or(UNAVAILABLE)? {
            Reply::Error { code } => Err(problem(&code)),
            reply => Ok(reply),
        }
    }

    pub(super) async fn next(&mut self, limit: Duration) -> Result<Reply, Problem> {
        timeout(limit, self.receive()).await.map_err(|_| TIMEOUT)?
    }

    pub(super) async fn send(&self, command: Command) -> Result<(), Problem> {
        let mut stdin: PipeWriter = self.process.stdin.as_ref().unwrap().try_clone().map_err(|_| UNAVAILABLE)?;
        let bytes = encode_command(&command).map_err(|_| UNAVAILABLE)?;
        timeout(Duration::from_secs(5), spawn_blocking(move || stdin.write_all(&bytes)))
            .await.map_err(|_| TIMEOUT)?.map_err(|_| UNAVAILABLE)?.map_err(|_| UNAVAILABLE)
    }
}
