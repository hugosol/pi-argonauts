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
use super::{Page, ReadError, visible};
use ReadError::{Branch, Invalid};

pub(super) struct Snapshot {
    pub handle: Handle,
    pub index: Index,
}

struct Record {
    parent: Option<usize>,
    message: Option<Range<u64>>,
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
    leaf: Option<usize>,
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
                records: Vec::new(), by_id: HashMap::new(), linear: false, leaf: None, last_self: None,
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
        loop {
            bytes.clear();
            let length = lines.read_until(b'\n', &mut bytes)?;
            if bytes.last() != Some(&b'\n') { break; }
            let start = self.end;
            self.end += length as u64;
            if bytes.iter().all(u8::is_ascii_whitespace) { continue; }
            let entry: Entry = serde_json::from_slice(&bytes).map_err(|_| Invalid)?;
            let message = match entry.kind.as_str() {
                "session" | "title" => return Err(Invalid),
                "custom_message" => Some(start..self.end),
                "message" => {
                    let body = entry.message.ok_or(Invalid)?;
                    let MessageRole { role } = serde_json::from_str(body.get()).map_err(|_| Invalid)?;
                    match role.as_str() {
                        "user" | "assistant" | "custom" => Some(start..self.end),
                        _ if role.trim().is_empty() => return Err(Invalid),
                        _ => None,
                    }
                }
                kind if kind.trim().is_empty() => return Err(Invalid),
                _ => None,
            };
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
            // OMP late usage can preserve another branch, or explicitly clear it.
            captured = None;
            self.leaf = match entry.active_leaf_id.filter(|_| harness == "omp") {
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
            self.records.push(Record { parent, message });
        }
        if !forward.is_empty() { self.resolve_parents(initial, forward)?; }
        if let Some(key) = captured {
            self.leaf = self.by_id.get(&key).copied().or(self.last_self);
        }
        Ok(())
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

    fn branch(&self) -> impl Iterator<Item = usize> + '_ {
        std::iter::successors(self.leaf, |&i| self.records[i].parent)
    }

    fn message(
        &self, i: usize, file: &mut dyn super::Source, harness: &str, path: &Path, bytes: &mut Vec<u8>,
    ) -> Result<Option<super::Message>, ReadError> {
        let Some(span) = &self.records[i].message else { return Ok(None); };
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
        for i in self.branch() {
            if candidates.is_empty() { break; }
            if let Some(id) = candidates.remove(&i)
                && self.message(i, file, harness, path, &mut bytes)?.is_some_and(|message| message.role == "assistant")
            {
                ordered.push(id);
            }
        }
        ordered.reverse();
        Ok(ordered)
    }

    pub(super) fn page(
        &self, file: &mut dyn super::Source, harness: &str, path: &Path, limit: usize, from: Option<&str>,
    ) -> Result<Page, ReadError> {
        let mut messages = Vec::new();
        let mut has_more = false;
        if limit != 0 {
            let mut anchor = from.and_then(|id| self.by_id.get(id).copied())
                .filter(|&i| self.records[i].message.is_some() && self.branch().any(|j| j == i));
            let mut bytes = Vec::new();
            for i in self.branch() {
                let include = anchor.is_some() || messages.len() < limit;
                if anchor == Some(i) { anchor = None; }
                if let Some(message) = self.message(i, file, harness, path, &mut bytes)? {
                    if !include { has_more = true; break; }
                    messages.push(message);
                }
            }
            messages.reverse();
        }
        Ok(Page { cwd: self.header.cwd.clone(), messages, has_more })
    }
}

fn legacy_id(offset: u64) -> String { format!("v1-{offset}") }
