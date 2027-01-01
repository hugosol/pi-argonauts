use std::{collections::HashMap, io::SeekFrom, ops::Range};

use serde::{Deserialize, Serialize, de::IgnoredAny};
use serde_json::value::RawValue;

use super::{ReadError, Source};

#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Compact {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub first_kept_message_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_kept_message_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) current: Option<Current>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub(super) markers: Vec<Marker>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Marker {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    timestamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    before_message_id: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Current {
    #[serde(flatten)]
    marker: Marker,
    #[serde(skip_serializing_if = "Option::is_none")]
    mode: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tokens_before: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summary: Option<String>,
    #[serde(flatten)]
    stats: Stats,
}

#[derive(Clone, Copy, Debug, Default, Serialize)]
struct Stats {
    #[serde(skip_serializing_if = "Option::is_none")]
    frames: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    characters: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    truncated: Option<u64>,
}

// Borrow optional fields independently. A damaged statistic must not hide the
// boundary, and the index must not own frame data, archive text or summaries.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Native<'a> {
    #[serde(borrow)]
    first_kept_entry_id: Option<&'a RawValue>,
    timestamp: Option<&'a RawValue>,
    method: Option<&'a RawValue>,
    tokens_before: Option<&'a RawValue>,
    summary: Option<&'a RawValue>,
    preserve_data: Option<&'a RawValue>,
    provider_replay_through_entry_id: Option<&'a RawValue>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Preserved<'a> {
    #[serde(borrow)]
    snapcompact: Option<&'a RawValue>,
    openai_remote_compaction: Option<&'a RawValue>,
    anthropic_compaction: Option<&'a RawValue>,
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Archive<'a> {
    #[serde(borrow)]
    frames: Option<&'a RawValue>,
    total_chars: Option<&'a RawValue>,
    truncated_chars: Option<&'a RawValue>,
}

fn field<'a, T: Deserialize<'a>>(value: Option<&'a RawValue>) -> Option<T> {
    serde_json::from_str(value?.get()).ok()
}

fn count(value: Option<&RawValue>) -> Option<u64> {
    field(value).filter(|&n| n <= 9_007_199_254_740_991)
}

enum Retention {
    From(String),
    After(String),
    None,
    Unknown,
    Replacement,
}

pub(super) struct Compaction {
    id: String,
    timestamp: Option<String>,
    mode: Option<&'static str>,
    tokens_before: Option<u64>,
    summary: Option<Range<u64>>,
    stats: Stats,
    retention: Retention,
}

impl Compaction {
    pub fn parse(bytes: &[u8], start: u64, id: &str, harness: &str) -> Result<Self, ReadError> {
        let native: Native = serde_json::from_slice(bytes).map_err(|_| ReadError::Invalid)?;
        let omp = harness == "omp";
        let preserved: Preserved = field(native.preserve_data).unwrap_or_default();
        let retention = match field::<String>(native.first_kept_entry_id) {
            _ if omp && preserved.openai_remote_compaction.is_some() => Retention::Replacement,
            Some(key) if !omp && key == id => Retention::None,
            Some(key) if key.is_empty() && omp && preserved.anthropic_compaction.is_some() => {
                match native.provider_replay_through_entry_id {
                    None => Retention::None,
                    Some(raw) => field(Some(raw)).map_or(Retention::Unknown, Retention::After),
                }
            }
            Some(key) if !key.is_empty() => Retention::From(key),
            _ => Retention::Unknown,
        };
        let mode = match (harness, field::<&str>(native.method)) {
            ("pi", _) => Some("default"),
            ("omp", Some("snapcompact")) => Some("snapcompact"),
            ("omp", Some("soft")) => Some("soft"),
            _ => None,
        };
        let mut stats = Stats::default();
        let summary = if omp && (mode == Some("snapcompact") || preserved.snapcompact.is_some()) {
            let archive: Archive = field(preserved.snapcompact).unwrap_or_default();
            stats = Stats {
                frames: field::<Vec<IgnoredAny>>(archive.frames).map(|frames| frames.len()),
                characters: count(archive.total_chars),
                truncated: count(archive.truncated_chars),
            };
            None
        } else {
            // RawValue borrows the quoted JSON string inside this exact input line.
            native.summary.filter(|raw| raw.get().starts_with('"')).map(|raw| {
                let offset = start + (raw.get().as_ptr() as usize - bytes.as_ptr() as usize) as u64;
                offset..offset + raw.get().len() as u64
            })
        };
        Ok(Self {
            id: id.to_owned(),
            timestamp: field::<String>(native.timestamp).filter(|s| chrono::DateTime::parse_from_rfc3339(s).is_ok()),
            tokens_before: count(native.tokens_before), mode, summary, stats, retention,
        })
    }

    pub fn kept_start(&self, prior: &[usize], by_id: &HashMap<String, usize>) -> Result<usize, &'static str> {
        let locate = |id: &String| by_id.get(id).and_then(|key| prior.iter().rposition(|i| i == key))
            .ok_or("保留起点不在压缩前的当前分支上。已显示完整对话。");
        match &self.retention {
            Retention::From(id) => locate(id),
            Retention::After(id) => locate(id).map(|i| i + 1),
            Retention::None => Ok(prior.len()),
            Retention::Unknown => Err("压缩记录缺少有效的保留起点。已显示完整对话。"),
            Retention::Replacement => Err("宿主替换了对话历史，无法确定保留范围。已显示完整对话。"),
        }
    }

    pub fn marker(&self, before_message_id: Option<String>) -> Marker {
        Marker { id: self.id.clone(), timestamp: self.timestamp.clone(), before_message_id }
    }

    pub fn current(&self, file: &mut dyn Source, bytes: &mut Vec<u8>) -> Result<Current, ReadError> {
        let summary = if let Some(span) = &self.summary {
            file.seek(SeekFrom::Start(span.start))?;
            bytes.resize((span.end - span.start) as usize, 0);
            file.read_exact(bytes)?;
            serde_json::from_slice::<String>(bytes).ok().filter(|text| !text.trim().is_empty())
        } else { None };
        Ok(Current {
            marker: self.marker(None), mode: self.mode, tokens_before: self.tokens_before, summary, stats: self.stats,
        })
    }
}
