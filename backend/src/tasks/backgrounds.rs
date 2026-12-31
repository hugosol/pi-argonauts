//! Task 自定义背景只来自选项目录旁的独立目录，和 Suite、Task 定义的有效性无关。
use std::{io, path::Path};

use serde::{Deserialize, Serialize};

use super::Tasks;
use crate::{docks::browse::is_link_like, files::FileAccess};

const MAX_ENTRIES: usize = 128;
const MAX_BACKGROUNDS: usize = 32;
const RESERVED: &[&str] = &[
    "default", "fortress", "forest", "harbor", "valley", "plains", "city", "snow", "desert",
];

#[derive(Default, Serialize)]
struct Catalog {
    backgrounds: Vec<Background>,
    issues: Vec<String>,
}

#[derive(Serialize)]
struct Background {
    id: String,
    #[serde(flatten)]
    manifest: Manifest,
    css: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    name: String,
    foreground: Foreground,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Foreground { Light, Dark }

impl Tasks {
    pub(crate) fn backgrounds(&self) -> impl Serialize {
        let root = self.metadata_file().with_file_name("task-backgrounds");
        let mut catalog = Catalog::default();
        let result = self.files.with(std::slice::from_ref(&root), |access| catalog.load(access, &root));
        if result.and_then(|result| result).is_err() {
            catalog.issues.push("无法读取 task-backgrounds，请检查目录权限，且不要使用链接或重解析点。".into());
        }
        catalog
    }
}

impl Catalog {
    fn load(&mut self, access: &FileAccess, root: &Path) -> io::Result<()> {
        access.check_directory_path(root)?;
        let mut entries = match access.read_dir_up_to(root, MAX_ENTRIES + 1) {
            Ok(entries) => entries,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(error) => return Err(error),
        };
        if entries.len() > MAX_ENTRIES {
            entries.truncate(MAX_ENTRIES);
            self.issues.push(format!("task-backgrounds 条目过多，只检查前 {MAX_ENTRIES} 项。"));
        }
        entries.sort_by_cached_key(|entry| entry.file_name());
        for entry in entries {
            if entry.file_type().is_ok_and(|kind| kind.is_file()) { continue; }
            let Ok(id) = entry.file_name().into_string() else {
                self.issues.push("自定义背景目录名不是有效的 UTF-8。".into());
                continue;
            };
            if !valid_id(&id) || RESERVED.contains(&id.as_str()) {
                self.issues.push(format!("自定义背景 {id:?} 的标识无效或已被内置卡面占用。"));
                continue;
            }
            match read_package(access, &entry.path()) {
                Ok(_) if self.backgrounds.len() == MAX_BACKGROUNDS => {
                    self.issues.push(format!("最多加载 {MAX_BACKGROUNDS} 个自定义背景。"));
                    break;
                }
                Ok((manifest, css)) => self.backgrounds.push(Background { id, manifest, css }),
                Err(reason) => self.issues.push(format!("自定义背景 {id}：{reason}")),
            }
        }
        Ok(())
    }
}

fn valid_id(id: &str) -> bool {
    id.len() <= 48 && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_'))
}

fn read_package(access: &FileAccess, directory: &Path) -> Result<(Manifest, String), &'static str> {
    if !access.symlink_metadata(directory).is_ok_and(|meta| meta.is_dir() && !is_link_like(&meta)) {
        return Err("需要可读的普通目录，不能使用链接或重解析点。");
    }
    let json = access.read_regular_text(&directory.join("background.json"), 4 * 1024)
        .map_err(|_| "background.json 必须是无链接的 UTF-8 文件，最多 4 KiB。")?;
    let mut manifest: Manifest = serde_json::from_str(&json)
        .map_err(|_| "background.json 只应包含 name 和 foreground（light 或 dark）。")?;
    let name = manifest.name.trim();
    if name.is_empty() || name.chars().count() > 48 || name.chars().any(char::is_control) {
        return Err("name 必须为 1 到 48 个字符，且不含控制字符。");
    }
    if name.len() != manifest.name.len() { manifest.name = name.to_owned(); }
    // CSS is JSON data only. The client parses and isolates it before rendering.
    let css = access.read_regular_text(&directory.join("style.css"), 32 * 1024)
        .map_err(|_| "style.css 必须是无链接的 UTF-8 文件，最多 32 KiB。")?;
    if css.trim().is_empty() { return Err("style.css 不能为空。"); }
    Ok((manifest, css))
}
