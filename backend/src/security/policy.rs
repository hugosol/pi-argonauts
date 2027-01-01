use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    Router,
    body::Body,
    extract::{ConnectInfo, MatchedPath, Request, State},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::Response,
};
use futures_util::StreamExt;
use tower_http::{
    limit::RequestBodyLimitLayer, set_header::SetResponseHeaderLayer,
    timeout::RequestBodyTimeoutLayer,
};

use super::{Access, Entry, LoginId, denied, error, unauthorized, unavailable};

const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' blob:; \
    img-src 'self' data: blob: https: http:; font-src 'self' data: blob:; media-src data: blob:; \
    frame-src 'self'; frame-ancestors 'none'; connect-src 'self'; worker-src 'self'; \
    base-uri 'self'; form-action 'none'";

pub(super) fn secure(app: Router, access: Arc<Access>) -> Router {
    // Apply after every merge, including Config and ServeDir. Do not replace the stricter
    // sandbox policy carried by individual Dock and conversation resources.
    app.layer(RequestBodyTimeoutLayer::new(Duration::from_secs(15)))
        .layer(RequestBodyLimitLayer::new(2 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(access, admit))
        .layer(SetResponseHeaderLayer::overriding(
            header::CACHE_CONTROL,
            HeaderValue::from_static("no-store"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ))
        .layer(SetResponseHeaderLayer::overriding(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            header::CONTENT_SECURITY_POLICY,
            HeaderValue::from_static(CSP),
        ))
}

fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut values = headers.get_all(name).iter();
    let first = values.next()?.to_str().ok()?;
    values.next().is_none().then_some(first)
}

fn entry(access: &Access, request: &Request) -> Option<Entry> {
    let ConnectInfo(peer) = request.extensions().get::<ConnectInfo<SocketAddr>>()?;
    if !peer.ip().is_loopback() || request.uri().authority().is_some() {
        return None;
    }
    let headers = request.headers();
    let host = single(headers, "host")?;
    let remote;
    let origin = if access.local_origin[7..].eq_ignore_ascii_case(host) {
        &access.local_origin
    } else if access.localhost[7..].eq_ignore_ascii_case(host) {
        &access.localhost
    } else {
        remote = access.remote.as_ref()?.origin()?;
        if !remote.strip_prefix("https://")?.eq_ignore_ascii_case(host) {
            return None;
        }
        &remote
    };
    let local = origin.starts_with("http://");
    if local
        && headers.keys().any(|key| {
            matches!(key.as_str(), "forwarded" | "x-real-ip")
                || key.as_str().starts_with("x-forwarded-")
                || key.as_str().starts_with("tailscale-")
        })
    {
        return None;
    }
    if headers.contains_key("x-forwarded-proto")
        && single(headers, "x-forwarded-proto") != Some("https")
    {
        return None;
    }
    if headers.contains_key(header::ORIGIN) {
        if single(headers, "origin")? != origin {
            return None;
        }
    } else if !matches!(
        *request.method(),
        Method::GET | Method::HEAD | Method::OPTIONS
    ) && headers.contains_key("sec-fetch-site")
    {
        return None;
    }
    if headers.contains_key("sec-fetch-site")
        && !matches!(single(headers, "sec-fetch-site")?, "same-origin" | "none")
    {
        // A link or QR may navigate to the public landing page, never directly to data.
        if request.method() != Method::GET
            || request.uri().path() != "/"
            || single(headers, "sec-fetch-mode")? != "navigate"
            || single(headers, "sec-fetch-dest")? != "document"
        {
            return None;
        }
    }
    Some(Entry { local })
}

// Exact method + matched route template. Some GETs on the very same paths are UI reads.
fn native(method: &Method, path: &str) -> bool {
    match *method {
        Method::POST => matches!(
            path,
            "/api/sessions/events"
                | "/api/workflow/node/context"
                | "/api/workflow/node/approve"
                | "/api/workflow/node/report"
                | "/api/chief/qualify"
                | "/api/chief/delegations/preview"
                | "/api/chief/delegations"
                | "/api/chief/delivery/context"
                | "/api/chief/delivery/approve"
                | "/api/chief/delivery/report"
                | "/api/chief/reports"
                | "/api/chief/reports/{id}/receive"
                | "/api/chief/reports/{id}/resend"
                | "/api/chief/reports/{id}/view"
        ),
        Method::GET => path.starts_with("/api/tools/"),
        _ => false,
    }
}

fn overloaded() -> Response {
    error(StatusCode::TOO_MANY_REQUESTS, "当前操作过多，请稍后再试。")
}

async fn admit(State(access): State<Arc<Access>>, mut request: Request, next: Next) -> Response {
    let Some(entry) = entry(&access, &request) else {
        return denied();
    };
    request.extensions_mut().insert(entry);
    let Some(route) = request.extensions().get::<MatchedPath>() else {
        // Only the packaged UI is public. A missing route template must never open an API.
        if request.uri().path().starts_with("/api/") {
            return denied();
        }
        return next.run(request).await;
    };
    let path = route.as_str();
    if native(request.method(), path) {
        if !entry.local
            || request.headers().contains_key(header::ORIGIN)
            || request.headers().contains_key("sec-fetch-site")
        {
            return denied();
        }
        // Existing extractors verify the registration, credentials and business role.
        return next.run(request).await;
    }
    if path == "/api/security/exchange" {
        {
            let mut attempts = access.attempts.lock().unwrap();
            if attempts.0.elapsed() >= Duration::from_secs(60) {
                *attempts = (std::time::Instant::now(), 0);
            }
            if attempts.1 >= 20 {
                return overloaded();
            }
            attempts.1 += 1;
        }
        return next.run(request).await;
    }
    let Some(token) =
        single(request.headers(), "authorization").and_then(|value| value.strip_prefix("Bearer "))
    else {
        return unauthorized();
    };
    let principal = match access.credentials.authenticate(token).await {
        Ok(Some(p)) => p,
        Ok(None) => return unauthorized(),
        Err(err) => return unavailable(err),
    };
    if principal.api && (path.starts_with("/api/security/") || access.remote.is_none()) {
        return denied();
    }
    let model_login = path == "/api/model-login";
    if model_login && (principal.api || (!entry.local && request.method() == Method::POST)) {
        return denied();
    }
    let expensive = model_login || path.starts_with("/api/docks/git-")
        || matches!(
            path,
            "/api/docks/tree"
                | "/api/docks/diff"
                | "/api/docks/commit"
                | "/api/docks/sync"
                | "/api/docks/check-remote"
                | "/api/agents"
                | "/api/agents/resume"
                | "/api/sessions/focus"
                | "/api/workflow/launches/{id}/commit"
        );
    let _slot = if expensive {
        let Ok(slot) = access.expensive.try_acquire() else {
            return overloaded();
        };
        Some(slot)
    } else {
        None
    };
    let timeout = if expensive { 1800 } else { 120 };
    let stream_entry = if !entry.local && request.method() == Method::GET {
        access.remote.clone().zip(
            single(request.headers(), "host")
                .map(|host| format!("https://{}", host.to_ascii_lowercase())),
        )
    } else {
        None
    };
    if model_login && entry.local {
        request.extensions_mut().insert(super::LocalBrowser(principal.revoked.clone()));
    }
    request.extensions_mut().insert(LoginId(principal.id));
    // Bound time to response headers only: a live event stream has a separate lifetime.
    let Ok(response) = tokio::time::timeout(Duration::from_secs(timeout), next.run(request)).await
    else {
        return error(
            StatusCode::GATEWAY_TIMEOUT,
            "请求超时，请检查实际操作结果。",
        );
    };
    if !response
        .headers()
        .get(header::CONTENT_TYPE)
        .is_some_and(|v| v.as_bytes().starts_with(b"text/event-stream"))
    {
        return response;
    }
    let Ok(slot) = access.streams.clone().try_acquire_owned() else {
        return overloaded();
    };
    let mut revoked = principal.revoked;
    let stop = async move {
        let _slot = slot;
        let revoked = revoked.wait_for(|value| *value);
        if let Some((remote, origin)) = stream_entry {
            tokio::select! {
                _ = revoked => (),
                _ = remote.wait_until_closed(&origin) => (),
            }
        } else {
            let _ = revoked.await;
        }
    };
    response.map(|body| Body::from_stream(body.into_data_stream().take_until(stop)))
}
