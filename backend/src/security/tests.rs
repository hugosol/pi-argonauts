use super::*;
use axum::{
    body::{Body, to_bytes},
    extract::ConnectInfo,
    http::{Request, header},
    response::sse::{Event, Sse},
};
use serde_json::Value;
use std::time::Duration;
use std::{convert::Infallible, net::SocketAddr};
use tower::ServiceExt;

const HOST: &str = "127.0.0.1:18787";
const CONFIG: &str = "/api/config/source";
const EXCHANGE: &str = "/api/security/exchange";

fn request(method: &str, path: &str, host: &str, token: &str) -> axum::http::request::Builder {
    let peer: SocketAddr = "127.0.0.1:42000".parse().unwrap();
    let mut builder = Request::builder()
        .method(method)
        .uri(path)
        .header(header::HOST, host)
        .extension(ConnectInfo(peer));
    if !token.is_empty() {
        builder = builder.header(header::AUTHORIZATION, format!("Bearer {token}"));
    }
    builder
}

async fn send(app: &Router, req: axum::http::request::Builder, body: Option<Value>) -> Response {
    let request = match body {
        Some(value) => req
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(value.to_string())),
        None => req.body(Body::empty()),
    }
    .unwrap();
    app.clone().oneshot(request).await.unwrap()
}

async fn json_body(response: Response) -> Value {
    assert_eq!(response.status(), StatusCode::OK);
    serde_json::from_slice(&to_bytes(response.into_body(), 65536).await.unwrap()).unwrap()
}

async fn fixture(temporary: bool) -> (Arc<Access>, Router) {
    let db: tokio_rusqlite::Connection = rusqlite::Connection::open_in_memory().unwrap().into();
    db.call(|connection| -> rusqlite::Result<()> {
        connection.execute_batch(include_str!("../../database/schema.sql"))
    })
    .await
    .unwrap();
    let credentials = Credentials::load((!temporary).then(|| db.clone()))
        .await
        .unwrap();
    let remote = if temporary {
        None
    } else {
        Some(Remote::load(db, None, 18787).await.unwrap())
    };
    let access = Access::new(credentials, remote, 18787, temporary);
    let app = Router::new()
        .route(CONFIG, get(|| async { "config" }))
        .route("/api/sessions/focus", axum::routing::post(|| async { StatusCode::ACCEPTED }))
        .route("/api/model-login", get(|| async { "status" }).post(|_: Extension<LocalBrowser>| async { StatusCode::ACCEPTED }))
        .route(
            "/api/sessions/events",
            get(|| async {
                Sse::new(futures_util::stream::pending::<Result<Event, Infallible>>())
            })
            .post(|| async { StatusCode::ACCEPTED }),
        )
        .route(
            "/api/{*path}",
            axum::routing::any(|| async { StatusCode::NOT_FOUND }),
        )
        .fallback(|| async { "login page" });
    let app = access.clone().protect(app);
    (access, app)
}

async fn sign_in(access: &Access, app: &Router) -> String {
    let (key, _) = access.credentials.link(true).unwrap();
    let input = json!({"token":key,"label":"desktop"});
    let response = send(
        app,
        request("POST", EXCHANGE, HOST, ""),
        Some(input.clone()),
    )
    .await;
    let result = json_body(response).await;
    assert_eq!(result["temporary"], access.temporary);
    assert_eq!(
        send(app, request("POST", EXCHANGE, HOST, ""), Some(input))
            .await
            .status(),
        401
    );
    result["token"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn anonymous_and_foreign_requests_cannot_read_or_control() {
    let (access, app) = fixture(false).await;
    let landing = send(&app, request("GET", "/", HOST, ""), None).await;
    assert_eq!(landing.status(), 200);
    assert!(
        landing.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );
    let focus = "/api/sessions/focus";
    assert_eq!(send(&app, request("POST", focus, HOST, ""), None).await.status(), 401);
    let blocked = send(&app, request("GET", CONFIG, HOST, ""), None).await;
    assert_eq!(blocked.status(), 401);
    assert_eq!(blocked.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(blocked.headers()[header::REFERRER_POLICY], "no-referrer");
    assert_eq!(blocked.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    let token = sign_in(&access, &app).await;
    assert_eq!(
        send(&app, request("GET", CONFIG, HOST, &token), None)
            .await
            .status(),
        200
    );
    assert_eq!(send(&app, request("POST", focus, HOST, &token), None).await.status(), 202);
    for (name, value) in [
        ("Origin", "null"),
        ("Origin", "http://127.0.0.1:3000"),
        ("Host", HOST),
        ("Sec-Fetch-Site", "same-site"),
        ("X-Forwarded-For", "127.0.0.1"),
    ] {
        let req = request("GET", CONFIG, HOST, &token).header(name, value);
        assert_eq!(send(&app, req, None).await.status(), 403, "{name}");
    }
    assert_eq!(
        send(
            &app,
            request("GET", CONFIG, "other.example:18787", &token),
            None
        )
        .await
        .status(),
        403
    );
    let logout = request("POST", "/api/security/logout", HOST, &token)
        .header("Sec-Fetch-Site", "same-origin");
    assert_eq!(send(&app, logout, None).await.status(), 403);
    let oversized = request("POST", EXCHANGE, HOST, "").header("content-length", "3000000");
    assert_eq!(send(&app, oversized, None).await.status(), 413);
}

#[tokio::test]
async fn application_tokens_cannot_administer_security_and_revocation_ends_event_streams() {
    let (access, app) = fixture(false).await;
    let browser = sign_in(&access, &app).await;
    let api = json_body(
        send(
            &app,
            request("POST", "/api/security/tokens", HOST, &browser),
            Some(json!({"label":"script"})),
        )
        .await,
    )
    .await;
    let token = api["token"].as_str().unwrap();
    assert_eq!(
        send(&app, request("GET", CONFIG, HOST, token), None)
            .await
            .status(),
        200
    );
    for (method, path) in [
        ("GET", "/api/model-login"),
        ("POST", "/api/model-login"),
        ("GET", "/api/security/credentials"),
        ("POST", "/api/security/link"),
        ("POST", "/api/security/tokens"),
        ("POST", "/api/security/logout-all"),
    ] {
        assert_eq!(
            send(&app, request(method, path, HOST, token), None)
                .await
                .status(),
            403
        );
    }
    let path = "/api/sessions/events";
    assert_eq!(
        send(&app, request("GET", path, HOST, ""), None)
            .await
            .status(),
        401
    );
    assert_eq!(
        send(&app, request("POST", path, HOST, ""), None)
            .await
            .status(),
        202
    );
    assert_eq!(
        send(
            &app,
            request("POST", path, HOST, "").header("origin", "http://127.0.0.1:18787"),
            None
        )
        .await
        .status(),
        403
    );
    let stream = send(&app, request("GET", path, HOST, &browser), None).await;
    assert_eq!(stream.status(), 200);
    assert_eq!(
        send(
            &app,
            request("POST", "/api/security/logout-all", HOST, &browser),
            None
        )
        .await
        .status(),
        204
    );
    assert!(
        tokio::time::timeout(Duration::from_secs(1), to_bytes(stream.into_body(), 1024))
            .await
            .unwrap()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        send(&app, request("GET", CONFIG, HOST, &browser), None)
            .await
            .status(),
        401
    );
    assert_eq!(
        send(&app, request("GET", CONFIG, HOST, token), None)
            .await
            .status(),
        200
    );
}

#[tokio::test]
async fn remote_browser_cannot_administer_entry_or_register_agents() {
    let (access, app) = fixture(false).await;
    let token = sign_in(&access, &app).await;
    let path = "/api/security/remote";
    let input = json!({"mode":"custom", "port":8443, "origin":"https://private.example:8443"});
    let status = json_body(
        send(
            &app,
            request("PUT", path, HOST, &token),
            Some(input.clone()),
        )
        .await,
    )
    .await;
    assert_eq!(status["active"], true);
    let host = "private.example:8443";
    let stream = send(
        &app,
        request("GET", "/api/sessions/events", host, &token),
        None,
    )
    .await;
    assert_eq!(stream.status(), 200);
    let remote = |method, path| {
        request(method, path, host, &token)
            .header("origin", "https://private.example:8443")
            .header("x-forwarded-proto", "https")
    };
    assert_eq!(
        json_body(send(&app, remote("GET", "/api/security/me"), None).await).await["local"],
        false
    );
    assert_eq!(
        send(&app, remote("PUT", path), Some(input)).await.status(),
        403
    );
    assert_eq!(
        send(
            &app,
            request("POST", "/api/sessions/events", host, ""),
            None
        )
        .await
        .status(),
        403
    );
    assert_eq!(
        send(
            &app,
            request("GET", CONFIG, host, &token).header("origin", "http://private.example:8443"),
            None
        )
        .await
        .status(),
        403
    );
    let login = "/api/model-login";
    assert_eq!(send(&app, remote("GET", login), None).await.status(), 200);
    assert_eq!(send(&app, remote("POST", login), None).await.status(), 403);
    assert_eq!(send(&app, request("POST", login, HOST, &token), None).await.status(), 202);
    let off = json!({"mode":"off", "port":8443, "origin":null});
    assert_eq!(
        send(&app, request("PUT", path, HOST, &token), Some(off))
            .await
            .status(),
        200
    );
    assert!(
        tokio::time::timeout(Duration::from_secs(1), to_bytes(stream.into_body(), 1024))
            .await
            .unwrap()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        send(&app, request("GET", CONFIG, host, &token), None)
            .await
            .status(),
        403
    );
    assert_eq!(
        send(&app, request("GET", CONFIG, HOST, &token), None)
            .await
            .status(),
        200
    );
}

#[tokio::test]
async fn config_recovery_is_transient_and_exchange_attempts_are_bounded() {
    let (access, app) = fixture(true).await;
    let token = sign_in(&access, &app).await;
    assert_eq!(
        send(&app, request("GET", CONFIG, HOST, &token), None)
            .await
            .status(),
        200
    );
    assert_eq!(
        send(
            &app,
            request("POST", "/api/security/tokens", HOST, &token),
            Some(json!({"label":"no"}))
        )
        .await
        .status(),
        404
    );
    let (_, next) = fixture(true).await;
    assert_eq!(
        send(&next, request("GET", CONFIG, HOST, &token), None)
            .await
            .status(),
        401
    );
    for i in 0..21 {
        let response = send(
            &next,
            request("POST", EXCHANGE, HOST, ""),
            Some(json!({"token":"invalid","label":"t"})),
        )
        .await;
        assert_eq!(response.status(), if i < 20 { 401 } else { 429 });
    }
}
