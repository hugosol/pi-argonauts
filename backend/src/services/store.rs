use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};

use super::{Error, Result, Services, links};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    None,
    Fixed,
    Output,
    Command,
}

#[derive(PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Config {
    pub name: String,
    pub description: String,
    pub working_directory: String,
    pub use_proxy: bool,
    pub start_command: String,
    pub stop_command: String,
    pub url_mode: Mode,
    pub urls: Vec<String>,
    pub url_command: String,
    pub url_pattern: String,
}

impl Config {
    pub fn normalize(&mut self) -> Result<()> {
        for value in [
            &mut self.name,
            &mut self.description,
            &mut self.working_directory,
            &mut self.start_command,
            &mut self.stop_command,
            &mut self.url_command,
            &mut self.url_pattern,
        ] {
            if value.contains('\0') {
                return Err(Error::Invalid("配置不能包含空字符。"));
            }
            *value = value.trim().to_owned();
        }
        if self.name.is_empty() || self.start_command.is_empty() {
            return Err(Error::Invalid("请填写服务名称和启动命令。"));
        }
        if self.url_mode != Mode::Fixed {
            self.urls.clear();
        }
        if self.url_mode != Mode::Command {
            self.url_command.clear();
        }
        match self.url_mode {
            Mode::Command if self.url_command.is_empty() => return Err(Error::Invalid("请填写获取链接命令。")),
            Mode::Output | Mode::Command => {
                links::pattern(&self.url_pattern)?;
            }
            Mode::Fixed => {
                self.url_pattern.clear();
                let mut urls = Vec::new();
                for url in &self.urls {
                    let url = url.trim();
                    if !links::valid(url) {
                        return Err(Error::Invalid("网页地址必须是完整的 HTTP 或 HTTPS 地址。"));
                    }
                    if !urls.iter().any(|saved| saved == url) {
                        urls.push(url.to_owned());
                    }
                }
                if urls.is_empty() {
                    return Err(Error::Invalid("请填写网页地址。"));
                }
                self.urls = urls;
            }
            Mode::None => self.url_pattern.clear(),
        }
        Ok(())
    }
}

const SELECT: &str = "SELECT id, name, description, working_directory, start_command, stop_command,
    url_mode, urls, url_command, url_pattern, use_proxy FROM services";

fn read(row: &Row<'_>) -> rusqlite::Result<Config> {
    let url_mode = match row.get_ref(6)?.as_str()? {
        "none" => Mode::None,
        "fixed" => Mode::Fixed,
        "output" => Mode::Output,
        "command" => Mode::Command,
        _ => return Err(rusqlite::Error::InvalidQuery),
    };
    let urls = serde_json::from_str(row.get_ref(7)?.as_str()?).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(7, rusqlite::types::Type::Text, Box::new(error))
    })?;
    Ok(Config {
        name: row.get(1)?,
        description: row.get(2)?,
        working_directory: row.get(3)?,
        start_command: row.get(4)?,
        stop_command: row.get(5)?,
        url_mode,
        urls,
        url_command: row.get(8)?,
        url_pattern: row.get(9)?,
        use_proxy: row.get(10)?,
    })
}

impl Services {
    pub(super) async fn all(&self) -> Result<Vec<(String, Config)>> {
        self.db
            .call(|db| -> rusqlite::Result<Vec<_>> {
                db.prepare_cached(&format!("{SELECT} ORDER BY rowid"))?
                    .query_map([], |row| Ok((row.get::<_, String>(0)?, read(row)?)))?
                    .collect()
            })
            .await
            .map_err(|_| Error::Storage)
    }

    pub(super) async fn get(&self, id: String) -> Result<Config> {
        self.db
            .call(move |db| {
                db.prepare_cached(&format!("{SELECT} WHERE id = ?"))?
                    .query_row([id], read)
                    .optional()
            })
            .await
            .map_err(|_| Error::Storage)?
            .ok_or(Error::Missing)
    }

    pub(super) async fn save(&self, id: Option<String>, config: Config) -> Result<()> {
        self.db.call(move |db: &mut Connection| -> anyhow::Result<()> {
            let mode = match config.url_mode {
                Mode::None => "none", Mode::Fixed => "fixed", Mode::Output => "output", Mode::Command => "command",
            };
            let urls = serde_json::to_string(&config.urls)?;
            let sql = if id.is_some() {
                "UPDATE services SET name=?1, description=?2, working_directory=?3, start_command=?4,
                stop_command=?5, url_mode=?6, urls=?7, url_command=?8, url_pattern=?9, use_proxy=?10 WHERE id=?11"
            } else {
                "INSERT INTO services (name,description,working_directory,start_command,stop_command,
                url_mode,urls,url_command,url_pattern,use_proxy,id) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,coalesce(?11,lower(hex(randomblob(16)))))"
            };
            let mut statement = db.prepare_cached(sql)?;
            let values = params![config.name, config.description, config.working_directory, config.start_command,
                                 config.stop_command, mode, urls, config.url_command, config.url_pattern, config.use_proxy, id];
            anyhow::ensure!(statement.execute(values)? == 1);
            Ok(())
        }).await.map_err(|_| Error::Storage)?;
        self.changed.send_replace(());
        Ok(())
    }

    pub(super) async fn delete(&self, id: String) -> Result<()> {
        self.db
            .call(move |db| db.execute("DELETE FROM services WHERE id=?", [id]))
            .await
            .map_err(|_| Error::Storage)?;
        self.changed.send_replace(());
        Ok(())
    }
}
