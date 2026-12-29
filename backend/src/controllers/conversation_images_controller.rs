//! ADR 0047: conversation images are local files, not Dock resources or archived copies.

use std::{borrow::Cow, fs, io::{BufRead, BufReader, Read}, path::{Component, Path, PathBuf}};
use image::ImageFormat;
use crate::docks::browse::is_link_like;
use axum::{
    extract::Query,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Deserialize;

#[derive(Deserialize)]
pub(crate) struct ImageRequest {
    src: String,
    cwd: Option<String>,
}

pub(crate) async fn read(Query(request): Query<ImageRequest>) -> Response {
    let response = match tokio::task::spawn_blocking(move || read_local(request)).await {
        Ok(Ok((mime, bytes))) => ([(header::CONTENT_TYPE, mime)], bytes).into_response(),
        Ok(Err(status)) => status.into_response(),
        Err(_) => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    };
    // Keep SVG styling and embedded pixels, but no scripts, network access or same-origin privileges.
    ([
        (header::CACHE_CONTROL, "no-store"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::REFERRER_POLICY, "no-referrer"),
        (header::CONTENT_SECURITY_POLICY,
            "sandbox; default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src data:; \
             base-uri 'none'; form-action 'none'; frame-ancestors 'none'"),
    ], response).into_response()
}

fn read_local(request: ImageRequest) -> Result<(&'static str, Vec<u8>), StatusCode> {
    let path = local_path(&request.src, request.cwd.as_deref()).ok_or(StatusCode::BAD_REQUEST)?;
    // Check from the volume down: even stat'ing a child of a junction can reach a share.
    let mut current = PathBuf::new();
    for component in path.components() {
        current.push(component);
        if matches!(component, Component::Normal(_)) {
            #[cfg(windows)]
            if crate::docks::browse::is_windows_device_name(component.as_os_str().to_str().unwrap_or_default()) {
                return Err(StatusCode::BAD_REQUEST);
            }
            let meta = fs::symlink_metadata(&current).map_err(|_| StatusCode::NOT_FOUND)?;
            if is_link_like(&meta) || (current == path && !meta.is_file()) {
                return Err(StatusCode::NOT_FOUND);
            }
        }
    }
    // Reject unrelated files before buffering them. Validate the very bytes we return,
    // not a second read of a path that may already have been replaced.
    let mut reader = BufReader::new(fs::File::open(path).map_err(|_| StatusCode::NOT_FOUND)?);
    let head = reader.fill_buf().map_err(|_| StatusCode::NOT_FOUND)?;
    let raster = match head.get(4..12) {
        Some(b"ftypavif" | b"ftypavis" | b"ftypmif1") => Some(ImageFormat::Avif),
        _ if head.starts_with(b"\xef\xbb\xbf") || matches!(head.trim_ascii_start().first(), None | Some(b'<')) => None,
        _ => Some(image::guess_format(head).map_err(|_| StatusCode::UNSUPPORTED_MEDIA_TYPE)?),
    };
    let mut bytes = Vec::new();
    reader.read_to_end(&mut bytes).map_err(|_| StatusCode::NOT_FOUND)?;
    let Some(format) = raster else {
        let text = std::str::from_utf8(&bytes).map_err(|_| StatusCode::UNSUPPORTED_MEDIA_TYPE)?;
        let document = roxmltree::Document::parse(text).map_err(|_| StatusCode::UNSUPPORTED_MEDIA_TYPE)?;
        if !document.root_element().has_tag_name(("http://www.w3.org/2000/svg", "svg")) {
            return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
        }
        return Ok(("image/svg+xml", bytes));
    };
    let valid = match format {
        ImageFormat::Ico => ico::IconDir::read(std::io::Cursor::new(&bytes))
            .is_ok_and(|icons| icons.entries().iter().any(|icon| icon.decode().is_ok())),
        ImageFormat::Avif => zenavif_parse::AvifParser::from_bytes(&bytes)
            .is_ok_and(|parser| parser.primary_metadata().is_ok()),
        _ => image::load_from_memory_with_format(&bytes, format).is_ok(),
    };
    if !valid {
        return Err(StatusCode::UNSUPPORTED_MEDIA_TYPE);
    }
    Ok((format.to_mime_type(), bytes))
}

fn local_path(src: &str, cwd: Option<&str>) -> Option<PathBuf> {
    // Query already decoded the filesystem spelling. Only file: has another escaping layer.
    let uri = src.get(..5).is_some_and(|scheme| scheme.eq_ignore_ascii_case("file:"));
    let src = if uri { file_uri_path(&src[5..])? } else { Cow::Borrowed(src) };
    let path = Path::new(src.as_ref());
    let cwd = cwd.filter(|s| !s.is_empty()).map(Path::new);
    if cwd.is_some_and(|base| !local_absolute(base)) {
        return None;
    }
    if path.is_absolute() {
        return local_absolute(path).then(|| path.to_owned());
    }
    if uri || src.is_empty() || src.starts_with(['/', '\\']) || src.contains(':') {
        return None;
    }
    Some(cwd?.join(path))
}

fn file_uri_path(uri: &str) -> Option<Cow<'_, str>> {
    let uri = uri.split(['?', '#']).next()?;
    let path = if let Some(rest) = uri.strip_prefix("//") {
        let end = rest.find('/')?;
        if end != 0 && !rest[..end].eq_ignore_ascii_case("localhost") {
            return None;
        }
        &rest[end..]
    } else {
        uri
    };
    #[cfg(windows)]
    let path = path.strip_prefix('/').unwrap_or(path);
    percent_encoding::percent_decode_str(path).decode_utf8().ok()
}

#[cfg(not(windows))]
fn local_absolute(path: &Path) -> bool {
    path.is_absolute() && !matches!(path.as_os_str().as_encoded_bytes().get(1), Some(b'/' | b'\\'))
}

#[cfg(windows)]
fn local_absolute(path: &Path) -> bool {
    use std::path::Prefix;
    use windows_sys::Win32::{Storage::FileSystem::GetDriveTypeW, System::WindowsProgramming::{
        DRIVE_CDROM, DRIVE_FIXED, DRIVE_RAMDISK, DRIVE_REMOVABLE,
    }};
    let Some(Component::Prefix(prefix)) = path.components().next() else { return false; };
    let Prefix::Disk(letter) = prefix.kind() else { return false; };
    if !path.is_absolute() || path.as_os_str().as_encoded_bytes()[2..].contains(&b':') {
        return false;
    }
    let root = [letter as u16, b':' as u16, b'\\' as u16, 0];
    // SAFETY: root is a NUL-terminated drive root, live for the call.
    matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, DRIVE_FIXED | DRIVE_REMOVABLE | DRIVE_CDROM | DRIVE_RAMDISK)
}
