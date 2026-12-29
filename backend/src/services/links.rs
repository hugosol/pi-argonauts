use std::{
    io::{self, BufRead, BufReader, PipeReader, Read},
    net::IpAddr,
    sync::{Arc, LazyLock, Mutex, mpsc},
    time::Duration,
};

use axum::http::Uri;
use regex::Regex;
use tokio::sync::watch;

use super::{Error, Result};

static URL: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?i)https?://[^\s<>"'`\x00-\x1f]+"#).unwrap());

pub(super) fn valid(url: &str) -> bool {
    let Ok(uri) = url.split('#').next().unwrap().parse::<Uri>() else {
        return false;
    };
    matches!(uri.scheme_str(), Some("http" | "https"))
        && uri.host().is_some_and(|s| !s.is_empty())
        && !url.contains(['\\', '\r', '\n', '\t', ' '])
}

// Only disclose interface addresses that already occur in the requested links.
pub(super) fn local_ips(urls: &[String]) -> Vec<IpAddr> {
    let mut interfaces = None;
    let mut local = Vec::new();
    for url in urls {
        let Some(ip) = url.split('#').next().and_then(|s| s.parse::<Uri>().ok())
            .and_then(|uri| uri.host()?.trim_matches(['[', ']']).parse::<IpAddr>().ok())
        else { continue };
        if ip.is_loopback() || ip.is_unspecified() || local.contains(&ip) {
            continue;
        }
        let addresses = interfaces.get_or_insert_with(|| if_addrs::get_if_addrs().unwrap_or_default());
        if addresses.iter().any(|interface| interface.ip() == ip) {
            local.push(ip);
        }
    }
    local
}

pub(super) fn pattern(value: &str) -> Result<Regex> {
    if value.is_empty() {
        return Ok(URL.clone());
    }
    Regex::new(value).map_err(|_| Error::Invalid("地址匹配规则不是有效的正则表达式。"))
}

#[derive(Default)]
pub(super) struct Links(Mutex<Vec<String>>);

impl Links {
    pub fn available(&self) -> bool {
        !self.0.lock().unwrap().is_empty()
    }

    pub fn urls(&self) -> Result<Vec<String>> {
        let urls = self.0.lock().unwrap();
        if urls.is_empty() {
            return Err(Error::Failed("未获取到网页地址。"));
        }
        Ok(urls.clone())
    }

    fn extract(&self, pattern: &Regex, line: &str) -> bool {
        let mut changed = false;
        for hit in pattern.captures_iter(line) {
            let value = hit.get(1).unwrap_or_else(|| hit.get(0).unwrap()).as_str();
            let url = value.trim_end_matches(['.', ',', ';', '!', '。', '，', '；']);
            let url = if url.ends_with(')') && !url.contains('(') {
                &url[..url.len() - 1]
            } else {
                url
            };
            if !valid(url) {
                continue;
            }
            let mut urls = self.0.lock().unwrap();
            if urls.len() >= 64 {
                break;
            }
            if !urls.iter().any(|item| item == url) {
                changed |= urls.is_empty();
                urls.push(url.to_owned());
            }
        }
        changed
    }
}

// Descendants can outlive CMD and keep its pipes open. Drain independently of the
// operation lifetime; retain only links from the startup portion, never the log.
pub(super) fn drain(
    pipes: [PipeReader; 2],
    capture: Option<(Arc<Links>, Regex)>,
    changed: &watch::Sender<()>,
) -> mpsc::Receiver<()> {
    let (done, drained) = mpsc::channel();
    for pipe in pipes {
        let capture = capture.clone();
        let changed = changed.clone();
        let done = done.clone();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(pipe);
            if let Some((links, pattern)) = capture {
                let mut line = Vec::new();
                let mut startup = reader.by_ref().take(1024 * 1024);
                while let Ok(count) = startup.by_ref().take(65536).read_until(b'\n', &mut line) {
                    if count == 0 {
                        break;
                    }
                    if count < 65536 && links.extract(&pattern, &String::from_utf8_lossy(&line)) {
                        changed.send_replace(());
                    }
                    line.clear();
                }
            }
            let _ = io::copy(&mut reader, &mut io::sink());
            drop(done);
        });
    }
    drained
}

pub(super) fn finish(drained: mpsc::Receiver<()>) {
    let _ = drained.recv_timeout(Duration::from_millis(300));
}
