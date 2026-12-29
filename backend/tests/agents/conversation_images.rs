#[path = "../common/mod.rs"]
mod common;

use std::fs;
use axum::{Router, body::{Body, to_bytes}, http::{Request, header}, response::Response};
use common::TempDir;
use tower::ServiceExt;

// Two frames with different pixel indices. Returning a decoded still loses the second frame.
const GIF: &[u8] = b"GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff\
    \x21\xf9\x04\0\x0a\0\0\0\x2c\0\0\0\0\x01\0\x01\0\0\x02\x02\x44\x01\0\
    \x21\xf9\x04\0\x0a\0\0\0\x2c\0\0\0\0\x01\0\x01\0\0\x02\x02\x4c\x01\0\x3b";

async fn get(app: &Router, src: &str, cwd: Option<&str>) -> Response {
    let mut query = form_urlencoded::Serializer::new(String::new());
    query.append_pair("src", src);
    if let Some(cwd) = cwd {
        query.append_pair("cwd", cwd);
    }
    let uri = format!("/api/conversation-images?{}", query.finish());
    app.clone().oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap()
}

async fn assert_image(response: Response, mime: &str, original: &[u8]) {
    assert_eq!(response.status(), 200, "original {mime}");
    assert_eq!(response.headers()[header::CONTENT_TYPE], mime);
    assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(response.headers()[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
    assert_eq!(to_bytes(response.into_body(), usize::MAX).await.unwrap(), original);
}

#[tokio::test]
async fn isolates_original_svg_and_rejects_other_documents_containing_svg() {
    let root = TempDir::new("conversation-svg");
    let app = pi_argonauts::app(&common::config(root.path()));
    let path = root.path().join("picture.svg");
    let src = path.to_str().unwrap();
    let original = br#"<?xml version="1.0"?><!-- diagram -->
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20">
            <script>alert(1)</script><image href="https://example.invalid/private.png"/>
            <rect width="20" height="20"/>
        </svg>"#;
    fs::write(&path, original).unwrap();
    let response = get(&app, src, None).await;
    assert_eq!(response.status(), 200);
    let csp = response.headers()[header::CONTENT_SECURITY_POLICY].to_str().unwrap();
    let directives: Vec<_> = csp.split(';').map(str::trim).collect();
    for required in ["sandbox", "default-src 'none'", "script-src 'none'"] {
        assert!(directives.contains(&required), "{csp}");
    }
    assert!(!csp.contains("'self'") && !csp.contains("http") && !csp.contains('*'));
    assert_image(response, "image/svg+xml", original).await;
    for document in [
        "<html><svg xmlns='http://www.w3.org/2000/svg'/></html>", "<svg xmlns='urn:not-svg'/>",
        "<svg xmlns='http://www.w3.org/2000/svg'>", "<svg/>unrelated text",
    ] {
        fs::write(&path, document).unwrap();
        assert_eq!(get(&app, src, None).await.status(), 415, "{document}");
    }
}

#[tokio::test]
async fn verifies_raster_content_instead_of_trusting_the_extension_or_magic_bytes() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let root = TempDir::new("conversation-types");
    let app = pi_argonauts::app(&common::config(root.path()));
    let file = root.path().join("renamed.png");
    let src = file.to_str().unwrap();
    let pictures: serde_json::Value = serde_json::from_str(include_str!("../sessions/conversation-pictures.json")).unwrap();
    for (kind, mime) in [
        ("png", "image/png"), ("apng", "image/png"), ("jpeg", "image/jpeg"), ("gif", "image/gif"),
        ("webp", "image/webp"), ("avif", "image/avif"), ("bmp", "image/bmp"), ("ico", "image/x-icon"),
    ] {
        let original = STANDARD.decode(pictures[kind].as_str().unwrap()).unwrap();
        fs::write(&file, &original).unwrap();
        assert_image(get(&app, src, None).await, mime, &original).await;
        fs::write(&file, &original[..16]).unwrap();
        assert_eq!(get(&app, src, None).await.status(), 415, "{kind} header without image");
    }
    fs::write(&file, b"private notes").unwrap();
    let rejected = get(&app, src, None).await;
    assert_eq!(rejected.status(), 415);
    assert!(to_bytes(rejected.into_body(), usize::MAX).await.unwrap().is_empty());
}

#[tokio::test]
async fn resolves_only_local_addresses_and_never_guesses_a_relative_base() {
    let root = TempDir::new("conversation-paths");
    let app = pi_argonauts::app(&common::config(root.path()));
    let cwd = root.path().to_str().unwrap();
    let name = "#1 + %20.gif";
    let path = root.path().join(name);
    fs::write(&path, GIF).unwrap();
    assert_image(get(&app, name, Some(cwd)).await, "image/gif", GIF).await;
    let nested = root.path().join("nested");
    fs::create_dir(&nested).unwrap();
    assert_eq!(get(&app, name, nested.to_str()).await.status(), 404);
    assert_image(get(&app, &format!("../{name}"), nested.to_str()).await, "image/gif", GIF).await;
    let base = cwd.replace('\\', "/").replace(' ', "%20");
    for authority in ["", "localhost"] {
        let uri = format!("file://{authority}/{}/%231%20+%20%2520.gif", base.trim_start_matches('/'));
        assert_image(get(&app, &uri, None).await, "image/gif", GIF).await;
    }
    assert_eq!(get(&app, cwd, None).await.status(), 404);
    assert_eq!(get(&app, name, None).await.status(), 400);
    assert_eq!(get(&app, name, Some("relative")).await.status(), 400);
    for invalid in [
        r"\\server\share", "//server/share", r"/\server\share", r"\\?\UNC\server\share",
        r"\\.\pipe\image", "file://server/share", "file:////server/share", "file:///%5C%5Cserver/share",
        "file:relative.gif", "https://example.invalid/image", "C:relative.gif",
    ] {
        assert_eq!(get(&app, invalid, Some(cwd)).await.status(), 400, "src: {invalid}");
        assert_eq!(get(&app, name, Some(invalid)).await.status(), 400, "cwd: {invalid}");
    }
    #[cfg(windows)]
    for invalid in [format!(r"\\?\{}", path.display()), format!("{}:stream", path.display()), "NUL.png".into()] {
        assert_eq!(get(&app, &invalid, Some(cwd)).await.status(), 400, "{invalid}");
    }
}

#[tokio::test]
async fn reads_the_current_image_outside_the_project_without_archiving_or_transcoding() {
    let root = TempDir::new("conversation-server");
    let app = pi_argonauts::app(&common::config(root.path()));
    let external = TempDir::new("conversation-external");
    let file = external.path().join("截图 %20 & + #.blob");
    let src = file.to_str().unwrap();
    fs::write(&file, GIF).unwrap();
    assert_image(get(&app, src, None).await, "image/gif", GIF).await;
    let mut changed = GIF.to_vec();
    changed[13] = 255; // Change a palette color without changing file length.
    fs::write(&file, &changed).unwrap();
    assert_image(get(&app, src, None).await, "image/gif", &changed).await;
    fs::remove_file(&file).unwrap();
    let missing = get(&app, src, None).await;
    assert_eq!(missing.status(), 404);
    assert_eq!(missing.headers()[header::CACHE_CONTROL], "no-store");
}
