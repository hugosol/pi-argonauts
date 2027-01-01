use std::{
    collections::HashMap,
    fs::Metadata,
    hash::{DefaultHasher, Hasher},
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    ops::Range,
    path::Path,
    sync::Arc,
    time::SystemTime,
};
use same_file::Handle;
use serde::Deserialize;
use serde_json::{Value, value::RawValue};
use super::{Page, ReadError, View, compact::{Compact, Compaction}, visible};
use ReadError::{Branch, Invalid};

pub(super) struct Snapshot {
    pub handle: Handle,
    pub index: Index,
}

struct Record {
    parent: Option<usize>,
    item: Item,
    on_branch: bool,
}

enum Item {
    Message { span: Range<u64>, assistant: bool },
    Compact(Box<Compaction>),
    Reset,
    Hidden,
}

// Borrow the body, which can contain large images. Only message records need a role.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry<'a> {
    #[serde(rename = "type")]
    kind: String,
    id: Option<Value>,
    #[serde(default, deserialize_with = "crate::agents::present_value")]
    parent_id: Option<Value>,
    #[serde(default, deserialize_with = "crate::agents::present_value")]
    active_leaf_id: Option<Value>,
    #[serde(borrow)]
    message: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct MessageRole {
    role: String,
}

#[derive(PartialEq)]
struct Header {
    cwd: String,
    end: u64,
    version: Option<u64>,
}

pub(super) struct Index {
    header: Header,
    size: u64,
    modified: SystemTime,
    fingerprint: u64,
    // Offset after the last newline, not the observed size of a partial write.
    end: u64,
    records: Vec<Record>,
    by_id: HashMap<String, usize>,
    linear: bool,
    branch: Vec<usize>,
    last_self: Option<usize>,
}

fn nonempty(field: Option<&Value>) -> Option<&str> {
    field.and_then(Value::as_str).filter(|s| !s.trim().is_empty())
}

fn header(file: &mut impl Read, harness: &str, session_id: &str) -> Result<Header, ReadError> {
    // Same prefix boundary as agent_host::identity, on the handle used for the rest of this read.
    let mut lines = BufReader::new(file.take(64 * 1024));
    let mut bytes = Vec::new();
    let mut end = 0;
    loop {
        bytes.clear();
        end += lines.read_until(b'\n', &mut bytes)? as u64;
        if bytes.last() != Some(&b'\n') { return Err(Invalid); }
        if bytes.iter().all(u8::is_ascii_whitespace) { continue; }
        let value: Value = serde_json::from_slice(&bytes).map_err(|_| Invalid)?;
        match value.get("type").and_then(Value::as_str) {
            Some("title") if harness == "omp" => continue,
            Some("session") => {
                let id = nonempty(value.get("id")).ok_or(Invalid)?;
                if id != session_id { return Err(ReadError::Identity); }
                let cwd = nonempty(value.get("cwd")).ok_or(Invalid)?.to_owned();
                let version = value.get("version").map(|v| v.as_u64().ok_or(Invalid)).transpose()?;
                return Ok(Header { cwd, end, version });
            }
            _ => return Err(Invalid),
        }
    }
}

// Guard both ends of the previously observed byte range. A larger file with a
// different prefix or append boundary is a rewrite, not an append.
fn fingerprint(file: &mut (impl Read + Seek), size: u64) -> Result<u64, ReadError> {
    let mut hasher = DefaultHasher::new();
    let mut buf = [0; 4096];
    let chunk = buf.len() as u64;
    let head = size.min(chunk);
    for span in [0..head, head.max(size.saturating_sub(chunk))..size] {
        if span.is_empty() { continue; }
        file.seek(SeekFrom::Start(span.start))?;
        let part = &mut buf[..(span.end - span.start) as usize];
        file.read_exact(part)?;
        hasher.write(part);
    }
    Ok(hasher.finish())
}

impl Index {
    pub(super) fn open(
        previous: Option<Snapshot>, handle: &Handle, metadata: &Metadata,
        file: &mut (impl Read + Seek), harness: &str, session_id: &str,
    ) -> Result<Self, ReadError> {
        let size = metadata.len();
        let modified = metadata.modified()?;
        let header = header(&mut file.by_ref().take(size), harness, session_id)?;
        let previous = previous.filter(|old| {
            old.handle == *handle && old.index.header == header &&
                (size > old.index.size || (size == old.index.size && modified == old.index.modified))
        });
        let mut index = match previous {
            Some(old) if fingerprint(file, old.index.size)? == old.index.fingerprint => {
                if old.index.size == size { return Ok(old.index); }
                old.index
            }
            _ => Self {
                end: header.end, header, size, modified, fingerprint: 0,
                records: Vec::new(), by_id: HashMap::new(), linear: false, branch: Vec::new(), last_self: None,
            },
        };
        index.size = size;
        index.modified = modified;
        index.fingerprint = fingerprint(file, size)?;
        file.seek(SeekFrom::Start(index.end))?;
        index.extend(BufReader::new(file.take(size - index.end)), harness)?;
        Ok(index)
    }

    fn extend(&mut self, mut lines: impl BufRead, harness: &str) -> Result<(), ReadError> {
        let initial = self.records.len();
        let mut forward = Vec::new();
        let mut bytes = Vec::new();
        let mut captured = None;
        let mut leaf = self.branch.last().copied();
        loop {
            bytes.clear();
            let length = lines.read_until(b'\n', &mut bytes)?;
            if bytes.last() != Some(&b'\n') { break; }
            let start = self.end;
            self.end += length as u64;
            if bytes.iter().all(u8::is_ascii_whitespace) { continue; }
            let entry: Entry = serde_json::from_slice(&bytes).map_err(|_| Invalid)?;
            if matches!(entry.kind.as_str(), "session" | "title") || entry.kind.trim().is_empty() { return Err(Invalid); }
            let n = self.records.len();
            let id = entry.id;
            let unindexed = nonempty(id.as_ref()).is_none();
            if n == 0 {
                // V1 has no tree. OMP also accepts an entirely unindexed newer journal.
                self.linear = self.header.version == Some(1) ||
                    (unindexed && (self.header.version.is_none() || harness == "omp"));
            }
            let (id, parent) = if self.linear {
                if self.header.version != Some(1) && !unindexed { return Err(Invalid); }
                (legacy_id(start), n.checked_sub(1))
            } else {
                let Some(Value::String(id)) = id else { return Err(Invalid); };
                if unindexed { return Err(Invalid); }
                let parent = match entry.parent_id {
                    Some(Value::Null) => None,
                    Some(Value::String(key)) => self.by_id.get(&key).copied().or_else(|| {
                        forward.push((n, key));
                        None
                    }),
                    _ => return Err(Branch),
                };
                (id, parent)
            };
            let item = match entry.kind.as_str() {
                "compaction" => Item::Compact(Box::new(Compaction::parse(&bytes, start, &id, harness)?)),
                "reset_boundary" | "context_reset" => Item::Reset,
                "custom_message" => Item::Message { span: start..self.end, assistant: false },
                "message" => {
                    let body = entry.message.ok_or(Invalid)?;
                    let MessageRole { role } = serde_json::from_str(body.get()).map_err(|_| Invalid)?;
                    match role.as_str() {
                        "user" | "assistant" | "custom" => Item::Message { span: start..self.end, assistant: role == "assistant" },
                        _ if role.trim().is_empty() => return Err(Invalid),
                        _ => Item::Hidden,
                    }
                }
                _ => Item::Hidden,
            };
            // OMP late usage can preserve another branch, or explicitly clear it.
            captured = None;
            leaf = match entry.active_leaf_id.filter(|_| harness == "omp") {
                Some(Value::Null) => None,
                Some(Value::String(key)) if key != id => {
                    captured = Some(key);
                    None
                }
                None | Some(Value::String(_)) => {
                    self.last_self = Some(n);
                    Some(n)
                }
                _ => return Err(Invalid),
            };
            if self.by_id.insert(id, n).is_some() { return Err(Branch); }
            self.records.push(Record { parent, item, on_branch: false });
        }
        if !forward.is_empty() { self.resolve_parents(initial, forward)?; }
        if let Some(key) = captured {
            leaf = self.by_id.get(&key).copied().or(self.last_self);
        }
        // Append only the new tail in the common case. A branch switch that
        // bypasses the previous leaf replaces the path all the way to the root.
        let previous = self.branch.last().copied();
        let mut start = self.branch.len();
        while leaf != previous {
            let Some(i) = leaf else {
                for old in self.branch.drain(..start) { self.records[old].on_branch = false; }
                start = 0;
                break;
            };
            self.branch.push(i);
            leaf = self.records[i].parent;
        }
        self.branch[start..].reverse();
        for &i in &self.branch[start..] { self.records[i].on_branch = true; }
        Ok(())
    }

    pub(super) fn contains(&self, id: &str) -> bool {
        self.by_id.get(id).is_some_and(|&i| {
            let record = &self.records[i];
            record.on_branch && matches!(record.item, Item::Message { assistant: true, .. })
        })
    }

    fn resolve_parents(&mut self, initial: usize, forward: Vec<(usize, String)>) -> Result<(), ReadError> {
        for (child, key) in forward {
            self.records[child].parent = Some(*self.by_id.get(&key).ok_or(Branch)?);
        }
        // A cycle needs a forward edge. Older records were checked before this append.
        let mut visited = vec![None; self.records.len() - initial];
        for start in initial..self.records.len() {
            let mut next = Some(start);
            while let Some(i) = next.filter(|&i| i >= initial) {
                let mark = &mut visited[i - initial];
                if *mark == Some(start) { return Err(Branch); }
                if mark.is_some() { break; }
                *mark = Some(start);
                next = self.records[i].parent;
            }
        }
        Ok(())
    }

    fn message(
        &self, i: usize, file: &mut dyn super::Source, harness: &str, path: &Path, bytes: &mut Vec<u8>,
    ) -> Result<Option<super::Message>, ReadError> {
        let Item::Message { span, .. } = &self.records[i].item else { return Ok(None); };
        file.seek(SeekFrom::Start(span.start))?;
        bytes.resize((span.end - span.start) as usize, 0);
        file.read_exact(bytes)?;
        let mut entry: Value = serde_json::from_slice(bytes).map_err(|_| Invalid)?;
        if self.linear { entry["id"] = Value::String(legacy_id(span.start)); }
        let id = nonempty(entry.get("id")).ok_or(Invalid)?;
        if self.by_id.get(id) != Some(&i) { return Err(Branch); }
        Ok(visible::message(&entry, harness, path))
    }

    pub(super) fn annotated(
        &self, file: &mut dyn super::Source, harness: &str, path: &Path, ids: Vec<Arc<str>>,
    ) -> Result<Vec<Arc<str>>, ReadError> {
        let mut candidates: HashMap<_, _> = ids.into_iter().filter_map(|id| {
            self.by_id.get(id.as_ref()).map(|&i| (i, id))
        }).collect();
        let mut bytes = Vec::new();
        let mut ordered = Vec::new();
        for &i in &self.branch {
            if candidates.is_empty() { break; }
            if let Some(id) = candidates.remove(&i)
                && self.message(i, file, harness, path, &mut bytes)?.is_some_and(|message| message.role == "assistant")
            {
                ordered.push(id);
            }
        }
        Ok(ordered)
    }

    pub(super) fn page(
        &self, file: &mut dyn super::Source, harness: &str, path: &Path, view: View, limit: usize, from: Option<&str>,
    ) -> Result<Page, ReadError> {
        let mut page = Page { cwd: self.header.cwd.clone(), messages: Vec::new(), has_more: false, compact: None };
        if limit == 0 { return Ok(page); }
        let mut bytes = Vec::new();
        let mut kept = 0..0;
        let mut start = 0;
        let latest = self.branch.iter().enumerate().rev().find_map(|(pos, &i)| match &self.records[i].item {
            Item::Compact(entry) => Some((pos, entry)),
            _ => None,
        });
        let mut compact = Compact::default();
        if let Some((end, entry)) = latest {
            if self.branch[end + 1..].iter().any(|&i| matches!(self.records[i].item, Item::Reset)) {
                compact.fallback = Some("压缩后上下文已重置。已显示完整对话。");
            } else {
                match entry.kept_start(&self.branch[..end], &self.by_id) {
                    Ok(first) => {
                        kept = first..end;
                        if view == View::Context {
                            start = first;
                            compact.current = Some(entry.current(file, &mut bytes)?);
                        }
                    }
                    Err(reason) => compact.fallback = Some(reason),
                }
            }
        }
        let mut anchor = from.and_then(|id| self.by_id.get(id).copied())
            .filter(|&i| matches!(self.records[i].item, Item::Message { .. }) && self.branch[start..].contains(&i));
        let mut retained = None;
        let mut unread = 0;
        for (pos, &i) in self.branch.iter().enumerate().skip(start).rev() {
            if let Item::Compact(entry) = &self.records[i].item {
                if compact.current.is_none() {
                    compact.markers.push(entry.marker(page.messages.last().map(|msg| msg.id.clone())));
                }
                continue;
            }
            let include = anchor.is_some() || page.messages.len() < limit;
            if anchor == Some(i) { anchor = None; }
            let Some(mut message) = self.message(i, file, harness, path, &mut bytes)? else { continue; };
            if !include {
                page.has_more = true;
                unread = pos + 1;
                break;
            }
            if kept.contains(&pos) {
                let n = page.messages.len();
                retained.get_or_insert(n..n).end = n + 1;
                message.kept = view == View::Full;
            }
            page.messages.push(message);
        }
        if let Some(range) = retained {
            let kept_messages = &page.messages[range];
            compact.first_kept_message_id = kept_messages.last().map(|m| m.id.clone());
            compact.last_kept_message_id = kept_messages.first().map(|m| m.id.clone());
        }
        // The jump target is global even when the page starts after the kept
        // interval. Probe only its unseen edges, using the same visibility rules.
        if unread > kept.start {
            let mut earlier = self.branch[kept.start..unread.min(kept.end)].iter().filter_map(|&i| {
                self.message(i, file, harness, path, &mut bytes).transpose().map(|m| m.map(|m| m.id))
            });
            if let Some(first) = earlier.next().transpose()? {
                if compact.last_kept_message_id.is_none() {
                    compact.last_kept_message_id = Some(earlier.next_back().transpose()?.unwrap_or_else(|| first.clone()));
                }
                compact.first_kept_message_id = Some(first);
            }
        }
        compact.markers.reverse();
        page.compact = latest.map(|_| compact);
        page.messages.reverse();
        Ok(page)
    }
}

fn legacy_id(offset: u64) -> String { format!("v1-{offset}") }
