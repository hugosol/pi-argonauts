use std::path::Path;

use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags};

use crate::files::FileStore;

const SCHEMA: &str = include_str!("../database/schema.sql");
const VERSION: i64 = 13;

fn validate_existing_tables(db: &Connection) -> rusqlite::Result<()> {
    db.prepare("SELECT name, color FROM agent_tags LIMIT 0")?;
    db.prepare("SELECT agent_id, tag_name FROM agent_tag_links LIMIT 0")?;
    db.prepare("SELECT name, color FROM inner_agent_tags LIMIT 0")?;
    db.prepare("SELECT agent_id, tag_name FROM inner_agent_tag_links LIMIT 0")?;
    db.prepare("SELECT agents.agent_id, sessions.session_id, sessions.last_connected_at FROM agents, sessions LIMIT 0")?;
    db.prepare("SELECT agent_id, conversation_id, name, dock_id, first_recorded_at, memo FROM inner_agents LIMIT 0")?;
    db.prepare("SELECT key, value FROM settings LIMIT 0")?;
    db.prepare("SELECT harness, files FROM common_suites LIMIT 0")?;
    db.prepare(
        "SELECT id, name, description, working_directory, start_command, stop_command, \
         url_mode, urls, url_command, url_pattern, use_proxy FROM services LIMIT 0",
    )?;
    db.prepare("SELECT id, name, style, position FROM dock_groups LIMIT 0")?;
    db.prepare("SELECT id, path, source_dock_id, group_id, position FROM docks LIMIT 0")?;
    Ok(())
}

/// Open before binding the listener. Only a new database gets initialized;
/// opening a damaged or incompatible database must never recreate its tables.
pub fn open(directory: &Path) -> Result<Connection> {
    open_database(directory, true)
}

pub(crate) fn open_existing(directory: &Path) -> Result<Connection> {
    open_database(directory, false)
}

fn open_database(directory: &Path, create: bool) -> Result<Connection> {
    let path = directory.join("pi-argonauts.db");
    FileStore
        .with(&[directory.to_owned()], |files| -> Result<Connection> {
            files.check_directory_path(directory)?;
            if create {
                files.create_dir_all(directory)?;
            }
            ensure!(
                !files.try_exists(&directory.join("herdr-bot.db"))?,
                "发现不支持的数据库 herdr-bot.db。为保护历史记录，服务拒绝启动。请备份数据并核对 core.roots.data 指向的目录。"
            );
            let existing = files.try_exists(&path)?;
            ensure!(existing || create, "运行数据库尚未创建");
            let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            if existing {
                let metadata = files.symlink_metadata(&path)?;
                ensure!(
                    metadata.is_file() && !crate::docks::browse::is_link_like(&metadata),
                    "数据库必须是普通文件，不能是链接或重解析点"
                );
            } else {
                flags |= OpenFlags::SQLITE_OPEN_CREATE;
            }
            let mut db = Connection::open_with_flags(&path, flags)?;
            db.pragma_update(None, "foreign_keys", true)?;
            if !existing {
                let transaction = db.transaction()?;
                transaction.execute_batch(SCHEMA)?;
                transaction.commit()?;
            }
            let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
            ensure!(version == VERSION, "不支持的数据库结构版本 {version}，需要版本 {VERSION}");
            validate_existing_tables(&db)?;
            Ok(db)
        })?
        .with_context(|| format!("打开运行数据库失败：{}", path.display()))
}
