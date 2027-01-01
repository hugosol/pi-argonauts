use std::collections::{BTreeSet, HashSet};

use anyhow::Result;
use rusqlite::{Connection, params};
use serde::{Deserialize, Deserializer, Serialize, de::Error as _};

use crate::{AppState, agents::Error};

#[derive(Clone, Copy)]
pub(crate) enum Directory { Agent, Console }

#[derive(Serialize)]
pub(crate) struct Tag {
    name: String,
    color: String,
    count: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MemoRequest {
    agent_id: String,
    memo: String,
    tags: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct DeleteTag { name: String }

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Saved {
    #[serde(flatten)]
    memo: Option<MemoRequest>,
    tag_library: Vec<Tag>,
}

fn name(raw: String) -> Result<String, &'static str> {
    let value = raw.trim();
    if value.is_empty() || value.chars().count() > 32
        || value.contains(['\0', '\r', '\n', '\u{b}', '\u{c}', '\u{85}', '\u{2028}', '\u{2029}'])
    {
        return Err("标签名须为 1 至 32 个字符，不能换行。");
    }
    Ok(if raw.len() == value.len() { raw } else { value.to_owned() })
}

// Keep the filter as one bound SQL value, even for names containing commas or quotes.
pub(crate) fn filter<'de, D: Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    let raw = String::deserialize(input)?;
    let tags: Vec<String> = serde_json::from_str(&raw).map_err(D::Error::custom)?;
    if tags.is_empty() { return Ok(None); }
    let names = tags.into_iter().map(name).collect::<Result<Vec<_>, _>>().map_err(D::Error::custom)?;
    serde_json::to_string(&names).map(Some).map_err(D::Error::custom)
}

impl Directory {
    fn prefix(self) -> &'static str {
        match self { Self::Agent => "", Self::Console => "inner_" }
    }

    fn library(self, db: &Connection) -> rusqlite::Result<Vec<Tag>> {
        let p = self.prefix();
        let mut stmt = db.prepare_cached(&format!(
            "SELECT t.name, t.color, count(l.tag_name) AS uses FROM {p}agent_tags t
             LEFT JOIN {p}agent_tag_links l ON l.tag_name=t.name
             GROUP BY t.name ORDER BY uses DESC, t.name"
        ))?;
        stmt.query_map([], |r| Ok(Tag { name: r.get(0)?, color: r.get(1)?, count: r.get(2)? }))?.collect()
    }

    pub(crate) fn load_page<'a>(self, db: &Connection, rows: impl Iterator<Item = (Option<&'a str>, &'a mut Vec<String>)>) -> Result<Vec<Tag>> {
        let library = self.library(db)?;
        if library.is_empty() { return Ok(library); }
        let (ids, mut targets): (Vec<_>, Vec<_>) = rows.filter_map(|(id, tags)| Some((id?, tags))).unzip();
        if !ids.is_empty() {
            let p = self.prefix();
            let mut stmt = db.prepare_cached(&format!(
                "SELECT page.key, l.tag_name FROM json_each(?) page
                 CROSS JOIN {p}agent_tag_links l ON l.agent_id=page.value ORDER BY page.key, l.rowid"
            ))?;
            let mut links = stmt.query([serde_json::to_string(&ids)?])?;
            while let Some(link) = links.next()? {
                targets[link.get::<_, usize>(0)?].push(link.get(1)?);
            }
        }
        Ok(library)
    }

    pub(crate) async fn save(self, state: &AppState, mut request: MemoRequest) -> Result<Saved, Error> {
        request.tags = request.tags.into_iter().map(name).collect::<Result<_, _>>()
            .map_err(|message| Error::Invalid("invalid-tag", message.into()))?;
        if request.tags.len() > 1 {
            let mut seen = HashSet::new();
            request.tags.retain(|tag| seen.insert(tag.to_ascii_lowercase()));
        }
        let p = self.prefix();
        state.history.db.call(move |db| -> Result<_> {
            let tx = db.transaction()?;
            let update = format!("UPDATE {p}agents SET memo=? WHERE agent_id=?");
            if tx.execute(&update, params![request.memo, request.agent_id])? == 0 {
                return Ok(None);
            }
            tx.execute(&format!("DELETE FROM {p}agent_tag_links WHERE agent_id=?"), [&request.agent_id])?;
            if !request.tags.is_empty() {
                self.assign(&tx, &mut request)?;
            }
            let tag_library = self.library(&tx)?;
            tx.commit()?;
            Ok(Some(Saved { memo: Some(request), tag_library }))
        }).await.map_err(|error| Error::Internal("history-save-failed", format!("保存备注与标签失败：{error}")))?
            .ok_or_else(|| Error::NotFound("unknown-agent", "找不到所选历史 Agent。".into()))
    }

    fn assign(self, db: &Connection, request: &mut MemoRequest) -> Result<()> {
        let p = self.prefix();
        let names = serde_json::to_string(&request.tags)?;
        let mut missing = Vec::new();
        let mut stmt = db.prepare_cached(&format!(
            "SELECT j.key, t.name FROM json_each(?) j LEFT JOIN {p}agent_tags t ON t.name=j.value"
        ))?;
        let mut rows = stmt.query([&names])?;
        while let Some(row) = rows.next()? {
            let index: usize = row.get(0)?;
            if let Some(canonical) = row.get(1)? {
                request.tags[index] = canonical;
            } else {
                missing.push(index);
            }
        }
        if !missing.is_empty() {
            let mut used = BTreeSet::new();
            let mut colors = db.prepare_cached(&format!("SELECT color FROM {p}agent_tags"))?;
            let mut rows = colors.query([])?;
            while let Some(row) = rows.next()? {
                let rgb = u32::from_str_radix(row.get_ref(0)?.as_str()?.trim_start_matches('#'), 16)?;
                used.insert((hue(rgb), rgb));
            }
            let mut create = db.prepare_cached(&format!("INSERT INTO {p}agent_tags (name, color) VALUES (?, ?)"))?;
            for index in missing {
                create.execute(params![request.tags[index], new_color(&mut used)?])?;
            }
        }
        db.execute(&format!("INSERT INTO {p}agent_tag_links (agent_id, tag_name)
            SELECT ?, t.name FROM json_each(?) j JOIN {p}agent_tags t ON t.name=j.value ORDER BY j.key"),
            params![request.agent_id, names])?;
        Ok(())
    }

    pub(crate) async fn delete(self, state: &AppState, request: DeleteTag) -> Result<Saved, Error> {
        let tag = name(request.name).map_err(|message| Error::Invalid("invalid-tag", message.into()))?;
        let p = self.prefix();
        state.history.db.call(move |db| -> rusqlite::Result<_> {
            let tx = db.transaction()?;
            let deleted = tx.execute(&format!("DELETE FROM {p}agent_tags WHERE name=?1 AND NOT EXISTS
                (SELECT 1 FROM {p}agent_tag_links WHERE tag_name=?1)"), [&tag])?;
            if deleted == 0 {
                let exists: bool = tx.query_row(&format!("SELECT EXISTS(SELECT 1 FROM {p}agent_tags WHERE name=?)"), [&tag], |r| r.get(0))?;
                return Ok(Err(if exists {
                    Error::Conflict("tag-in-use", "仍有 Agent 使用此标签。".into())
                } else {
                    Error::NotFound("unknown-tag", "找不到所选标签。".into())
                }));
            }
            let tag_library = self.library(&tx)?;
            tx.commit()?;
            Ok(Ok(Saved { memo: None, tag_library }))
        }).await.map_err(|error| Error::Internal("history-save-failed", format!("删除标签失败：{error}")))?
    }
}

fn hue(rgb: u32) -> i32 {
    let [_, r, g, b] = rgb.to_be_bytes().map(f32::from);
    (3.0_f32.sqrt() * (g - b)).atan2(2.0 * r - g - b).to_degrees().round() as i32
}

// Choose a vivid random candidate far from its nearest neighbours on the hue circle.
fn new_color(used: &mut BTreeSet<(i32, u32)>) -> Result<String> {
    loop {
        let mut bytes = [0; 192];
        getrandom::getrandom(&mut bytes).map_err(|e| anyhow::anyhow!("生成标签颜色失败：{e}"))?;
        let candidates = bytes.chunks_exact(3).filter_map(|c| {
            let high = c[0].max(c[1]).max(c[2]);
            let low = c[0].min(c[1]).min(c[2]);
            if low < 32 || high > 232 || high - low < 92 { return None; }
            let rgb = u32::from_be_bytes([0, c[0], c[1], c[2]]);
            let key = (hue(rgb), rgb);
            (!used.contains(&key)).then_some(key)
        });
        if let Some(key) = candidates.max_by_key(|&key| {
            let left = used.range(..key).next_back().or_else(|| used.last());
            let right = used.range(key..).next().or_else(|| used.first());
            left.into_iter().chain(right).map(|&(h, _)| {
                let d = (h - key.0).abs();
                d.min(360 - d)
            }).min()
        }) {
            used.insert(key);
            return Ok(format!("#{:06X}", key.1));
        }
    }
}
