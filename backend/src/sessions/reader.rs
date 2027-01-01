//! Read one verified native file without opening a Harness or persisting conversation text.

mod compact;
mod index;
mod visible;

use std::{collections::HashMap, fs::File, io, path::PathBuf, sync::{Arc, Mutex}, time::Duration};
use serde::Serialize;
use serde_json::Value;
use tokio::{sync::Mutex as AsyncMutex, time::Instant};
use index::Snapshot;

#[derive(Debug, Serialize)]
pub(crate) struct Message {
    pub id: String,
    pub role: &'static str,
    pub text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<Image>,
    pub timestamp: Option<Value>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub kept: bool,
}

#[derive(Debug, Serialize)]
pub(crate) struct Image {
    // JavaScript slices the projected text in UTF-16 code units.
    pub offset: usize,
    pub src: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    pub cwd: String,
    pub messages: Vec<Message>,
    pub has_more: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compact: Option<compact::Compact>,
}

#[derive(Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum View {
    #[default]
    Full,
    Context,
}

#[derive(Debug)]
pub(crate) enum ReadError { Missing, Unreadable, Identity, Invalid, Branch }

impl From<io::Error> for ReadError {
    fn from(error: io::Error) -> Self {
        if error.kind() == io::ErrorKind::NotFound { Self::Missing } else { Self::Unreadable }
    }
}

const IDLE: Duration = Duration::from_secs(120);
const MAX_SESSIONS: usize = 8;

struct Slot {
    expires: Instant,
    snapshot: Arc<AsyncMutex<Option<Snapshot>>>,
}

#[derive(Default)]
pub(crate) struct Reader {
    cache: Mutex<HashMap<(PathBuf, String, String), Slot>>,
    #[cfg(test)]
    bytes_read: std::sync::atomic::AtomicU64,
}

trait Source: io::Read + io::Seek {}
impl<T: io::Read + io::Seek> Source for T {}

// Keep the file's verified index locked until the caller commits its viewer change.
// A later read must not publish a branch switch before this selection is applied.
pub(super) struct Verified<T> {
    pub value: T,
    snapshot: tokio::sync::OwnedMutexGuard<Option<Snapshot>>,
}

impl<T> Verified<T> {
    pub fn contains(&self, id: &str) -> bool {
        self.snapshot.as_ref().unwrap().index.contains(id)
    }
}

impl Reader {
    pub(super) async fn read(
        self: &Arc<Self>, path: PathBuf, harness: String, session_id: String, view: View, limit: usize, from: Option<String>,
    ) -> Result<Verified<Page>, ReadError> {
        self.query(path, harness, session_id, move |index, file, harness, path| {
            index.page(file, harness, path, view, limit, from.as_deref())
        }).await
    }

    pub(super) async fn branch(
        self: &Arc<Self>, path: PathBuf, harness: String, session_id: String,
    ) -> Result<Verified<()>, ReadError> {
        let key = (path, harness, session_id);
        let snapshot = self.slot(&key).lock_owned().await;
        if snapshot.is_some() { return Ok(Verified { value: (), snapshot }); }
        drop(snapshot);
        self.query(key.0, key.1, key.2, |_, _, _, _| Ok(())).await
    }

    pub(super) async fn annotated(
        self: &Arc<Self>, path: PathBuf, harness: String, session_id: String, ids: Vec<Arc<str>>,
    ) -> Result<Verified<Vec<Arc<str>>>, ReadError> {
        self.query(path, harness, session_id, move |index, file, harness, path| {
            index.annotated(file, harness, path, ids)
        }).await
    }

    async fn query<T: Send + 'static>(
        self: &Arc<Self>, path: PathBuf, harness: String, session_id: String,
        select: impl FnOnce(&index::Index, &mut dyn Source, &str, &std::path::Path) -> Result<T, ReadError> + Send + 'static,
    ) -> Result<Verified<T>, ReadError> {
        let key = (path, harness, session_id);
        let mut snapshot = self.slot(&key).lock_owned().await;
        #[cfg(test)]
        let reader = Arc::clone(self);
        tokio::task::spawn_blocking(move || {
            // Never put an index back after a failed or partially applied append.
            let (path, harness, session_id) = key;
            let previous = snapshot.take();
            let handle = same_file::Handle::from_file(File::open(&path)?)?;
            let file = handle.as_file();
            let metadata = file.metadata()?;
            if !metadata.is_file() { return Err(ReadError::Unreadable); }
            #[cfg(test)]
            let file = tests::Meter { file, bytes: &reader.bytes_read };
            let mut source = file;
            let index = index::Index::open(previous, &handle, &metadata, &mut source, &harness, &session_id)?;
            let selection = select(&index, &mut source, &harness, &path)?;
            let current = same_file::Handle::from_path(&path)?;
            let after = current.as_file().metadata()?;
            if current != handle || after.len() < metadata.len()
                || (after.len() == metadata.len() && after.modified()? != metadata.modified()?)
            {
                return Err(ReadError::Unreadable);
            }
            *snapshot = Some(Snapshot { handle, index });
            Ok(Verified { value: selection, snapshot })
        }).await.map_err(|_| ReadError::Unreadable)?
    }

    fn slot(self: &Arc<Self>, key: &(PathBuf, String, String)) -> Arc<AsyncMutex<Option<Snapshot>>> {
        let mut cache = self.cache.lock().unwrap();
        let expires = Instant::now() + IDLE;
        if let Some(slot) = cache.get_mut(key) {
            slot.expires = expires;
            return Arc::clone(&slot.snapshot);
        }
        if cache.is_empty() {
            let owner = Arc::downgrade(self);
            tokio::spawn(async move {
                let mut deadline = expires;
                loop {
                    tokio::time::sleep_until(deadline).await;
                    let Some(reader) = owner.upgrade() else { return; };
                    let mut cache = reader.cache.lock().unwrap();
                    let now = Instant::now();
                    cache.retain(|_, slot| {
                        if slot.expires <= now && Arc::strong_count(&slot.snapshot) > 1 { slot.expires = now + IDLE; }
                        slot.expires > now
                    });
                    let Some(next) = cache.values().map(|slot| slot.expires).min() else { return; };
                    deadline = next;
                }
            });
        }
        // A busy slot serializes verification and viewer commits for that native file.
        while cache.len() >= MAX_SESSIONS {
            let idle = cache.iter().filter(|(_, slot)| Arc::strong_count(&slot.snapshot) == 1);
            let Some((key, _)) = idle.min_by_key(|(_, slot)| slot.expires) else { break; };
            let oldest = key.clone();
            cache.remove(&oldest);
        }
        let snapshot = Arc::default();
        cache.insert(key.clone(), Slot { expires, snapshot: Arc::clone(&snapshot) });
        snapshot
    }
}

#[cfg(test)]
mod tests {
    pub(super) struct Meter<'a> {
        pub file: &'a File,
        pub bytes: &'a std::sync::atomic::AtomicU64,
    }

    impl io::Read for Meter<'_> {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            let count = io::Read::read(&mut self.file, out)?;
            self.bytes.fetch_add(count as u64, Ordering::Relaxed);
            Ok(count)
        }
    }

    impl io::Seek for Meter<'_> {
        fn seek(&mut self, position: io::SeekFrom) -> io::Result<u64> {
            io::Seek::seek(&mut self.file, position)
        }
    }

    use super::*;
    use serde_json::json;
    use std::{fs, io::Write, sync::atomic::Ordering};

    const HEADER: &str = "{\"type\":\"session\",\"version\":3,\"id\":\"s\",\"cwd\":\"C:/work\"}\n";
    const TITLE: &str = "{\"type\":\"title\",\"title\":\"test\"}   \r\n";

    struct History(PathBuf);

    impl History {
        fn new() -> Self {
            loop {
                let dir = std::env::temp_dir().join(format!("native-reader-{}", crate::agents::new_launch_id()));
                match fs::create_dir(&dir) {
                    Ok(()) => return Self(dir.join("s.jsonl")),
                    Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
                    Err(error) => panic!("{error}"),
                }
            }
        }

        fn write(&self, text: &str) { fs::write(&self.0, text).unwrap(); }

        fn append(&self, text: &str) {
            fs::OpenOptions::new().append(true).open(&self.0).unwrap().write_all(text.as_bytes()).unwrap();
        }

        async fn read(&self, reader: &Arc<Reader>, harness: &str, limit: usize, from: Option<&str>) -> Result<Page, ReadError> {
            reader.read(self.0.clone(), harness.into(), "s".into(), View::Full, limit, from.map(str::to_owned)).await.map(|read| read.value)
        }
    }

    impl Drop for History {
        fn drop(&mut self) { fs::remove_dir_all(self.0.parent().unwrap()).unwrap(); }
    }

    fn user(id: &str, parent: Option<&str>, text: &str) -> String {
        format!("{}\n", json!({"type":"message", "id":id, "parentId":parent, "message":{"role":"user","content":text}}))
    }

    fn ids(page: &Page) -> Vec<&str> { page.messages.iter().map(|m| m.id.as_str()).collect() }

    #[tokio::test]
    async fn pi_refresh_replaces_abandoned_branch_and_keeps_ancestors_through_resets() {
        let file = History::new();
        let reader = Arc::new(Reader::default());
        file.write(HEADER);
        file.append(&user("root", None, "question"));
        file.append(r#"{"type":"message","id":"old","parentId":"root","message":{"role":"assistant","content":[{"type":"text","text":"old"}]}}
"#);
        assert_eq!(ids(&file.read(&reader, "pi", 40, None).await.unwrap()), ["root", "old"]);
        file.append(r#"{"type":"model_change","id":"model","parentId":"root"}
{"type":"message","id":"tool","parentId":"model","message":{"role":"toolResult","content":[]}}
{"type":"message","id":"new","parentId":"tool","message":{"role":"assistant","content":[{"type":"text","text":"replacement"}]}}
{"type":"compaction","id":"compact","parentId":"new","summary":"not an answer"}
{"type":"reset_boundary","id":"reset","parentId":"compact"}
{"type":"message","id":"q2","parentId":"reset","message":{"role":"user","content":"question"}}
{"type":"message","id":"a2","parentId":"q2","message":{"role":"assistant","content":[{"type":"text","text":"answer"}]}}
{"type":"custom","id":"final","parentId":"a2","activeLeafId":"old"}
"#);
        let latest = file.read(&reader, "pi", 2, Some("old")).await.unwrap();
        assert_eq!(ids(&latest), ["q2", "a2"]);
        assert!(latest.has_more);
        let refreshed = file.read(&reader, "pi", 2, Some("root")).await.unwrap();
        assert_eq!(ids(&refreshed), ["root", "new", "q2", "a2"]);
        assert!(!refreshed.has_more);
    }

    #[tokio::test]
    async fn omp_restores_self_captured_cleared_and_dangling_leaves() {
        for title in ["", TITLE] {
            let file = History::new();
            let reader = Arc::new(Reader::default());
            file.write(&format!("{title}{HEADER}"));
            file.append(&user("a", None, "first"));
            file.append(&user("b", None, "second"));
            assert_eq!(ids(&file.read(&reader, "omp", 10, None).await.unwrap()), ["b"]);
            for (id, leaf, expected) in [("c", json!("a"), vec!["a"]), ("d", Value::Null, vec![]), ("e", json!("gone"), vec!["b"])] {
                file.append(&format!("{}\n", json!({"type":"model_usage", "id":id, "parentId":"b", "activeLeafId":leaf})));
                assert_eq!(ids(&file.read(&reader, "omp", 10, None).await.unwrap()), expected);
            }
            file.append(r#"{"type":"custom","id":"selected","parentId":"a","activeLeafId":"selected"}
{"type":"custom","id":"late","parentId":"b","activeLeafId":"removed"}
"#);
            assert_eq!(ids(&file.read(&reader, "omp", 10, None).await.unwrap()), ["a"]);
        }
    }

    #[tokio::test]
    async fn omp_paging_counts_user_collaboration_but_skips_injections() {
        let file = History::new();
        let reader = Arc::new(Reader::default());
        file.write(HEADER);
        file.append(r#"{"type":"custom_message","id":"input","parentId":null,"customType":"collab-prompt","attribution":"user","display":true,"content":"first"}
{"type":"custom_message","id":"injected","parentId":"input","customType":"collab-prompt","attribution":"agent","display":true,"content":"ignored"}
{"type":"message","id":"next","parentId":"injected","message":{"role":"custom","customType":"collab-prompt","attribution":"user","display":true,"content":"second"}}
"#);
        let page = file.read(&reader, "omp", 1, None).await.unwrap();
        assert_eq!(ids(&page), ["next"]);
        assert!(page.has_more);
        let all = file.read(&reader, "omp", 2, None).await.unwrap();
        assert_eq!(ids(&all), ["input", "next"]);
        assert!(!all.has_more);
    }

    #[tokio::test]
    async fn legacy_linear_history_has_stable_paging_without_migrating_the_file() {
        for (harness, version) in [("pi", ""), ("omp", ",\"version\":3")] {
            let file = History::new();
            let reader = Arc::new(Reader::default());
            let original = format!("{{\"type\":\"session\",\"id\":\"s\",\"cwd\":\"work\"{version}}}\n");
            let entry = "{\"type\":\"message\",\"message\":{\"role\":\"user\",\"content\":\"identical\"}}\n";
            let original = original + entry + entry;
            file.write(&original);
            let latest = file.read(&reader, harness, 1, None).await.unwrap();
            assert!(latest.has_more);
            let page = file.read(&reader, harness, 2, None).await.unwrap();
            assert!(!page.has_more);
            assert_eq!(page.messages[1].id, latest.messages[0].id);
            assert_ne!(page.messages[0].id, page.messages[1].id);
            assert_eq!(fs::read_to_string(&file.0).unwrap(), original);
        }
    }

    #[tokio::test]
    async fn partial_tail_waits_for_newline_even_when_split_inside_utf8() {
        let file = History::new();
        let reader = Arc::new(Reader::default());
        let partial = user("b", Some("a"), "完成");
        let cut = partial.find('完').unwrap() + 1;
        file.write(&(HEADER.to_owned() + &user("a", None, "first")));
        let mut writer = fs::OpenOptions::new().append(true).open(&file.0).unwrap();
        writer.write_all(&partial.as_bytes()[..cut]).unwrap();
        assert_eq!(ids(&file.read(&reader, "pi", 40, None).await.unwrap()), ["a"]);
        writer.write_all(&partial.as_bytes()[cut..partial.len() - 1]).unwrap();
        assert_eq!(ids(&file.read(&reader, "pi", 40, None).await.unwrap()), ["a"]);
        writer.write_all(b"\n").unwrap();
        assert_eq!(ids(&file.read(&reader, "pi", 40, None).await.unwrap()), ["a", "b"]);
        assert_eq!(ids(&file.read(&reader, "pi", 40, None).await.unwrap()), ["a", "b"]);
    }

    #[tokio::test]
    async fn invalid_records_or_broken_parent_chains_block_reads_and_verification() {
        let file = History::new();
        let reader = Arc::new(Reader::default());
        for (bad, branch) in [
            ("{bad json}\n".to_owned(), false),
            ("{\"type\":\"message\",\"id\":\"x\",\"parentId\":null}\n".to_owned(), false),
            (user("a", None, "duplicate"), true),
            (user("x", Some("missing"), "orphan"), true),
            (user("x", Some("y"), "cycle") + &user("y", Some("x"), "cycle"), true),
        ] {
            let original = HEADER.to_owned() + &user("a", None, "saved") + &bad + &user("z", Some("a"), "later");
            file.write(&original);
            for limit in [40, 0] {
                let error = file.read(&reader, "pi", limit, None).await.unwrap_err();
                assert!(matches!((branch, error), (true, ReadError::Branch) | (false, ReadError::Invalid)));
            }
            assert_eq!(fs::read_to_string(&file.0).unwrap(), original);
        }
        file.write(&(HEADER.to_owned() + &user("child", Some("root"), "child") + &user("root", None, "root") + &user("end", Some("child"), "end")));
        assert_eq!(ids(&file.read(&reader, "omp", 40, None).await.unwrap()), ["root", "child", "end"]);
    }

    #[tokio::test]
    async fn rechecks_identity_and_rebuilds_after_rewrite_truncation_or_replacement() {
        let file = History::new();
        let reader = Arc::new(Reader::default());
        assert!(matches!(file.read(&reader, "pi", 40, None).await, Err(ReadError::Missing)));
        assert!(!file.0.exists());
        for bad in [String::new(), HEADER.replace("C:/work", " "), TITLE.to_owned() + HEADER] {
            file.write(&bad);
            assert!(file.read(&reader, "pi", 40, None).await.is_err());
        }
        file.write(HEADER);
        assert!(file.read(&reader, "pi", 40, None).await.unwrap().messages.is_empty());
        file.append(&user("a", None, "one"));
        file.append(&user("b", Some("a"), "two"));
        assert_eq!(ids(&file.read(&reader, "pi", 2, None).await.unwrap()), ["a", "b"]);
        let verified = file.read(&reader, "pi", 0, None).await.unwrap();
        assert!(verified.messages.is_empty());
        file.write(&(HEADER.to_owned() + &user("a", None, "new") + &user("b", Some("a"), "two")));
        assert_eq!(file.read(&reader, "pi", 2, None).await.unwrap().messages[0].text, "new");
        let shorter = HEADER.to_owned() + &user("x", None, "replaced");
        file.write(&shorter);
        assert_eq!(ids(&file.read(&reader, "pi", 2, Some("a")).await.unwrap()), ["x"]);
        file.append("{broken}\n");
        assert!(matches!(file.read(&reader, "pi", 0, None).await, Err(ReadError::Invalid)));
        file.write(&shorter);
        assert_eq!(ids(&file.read(&reader, "pi", 2, None).await.unwrap()), ["x"]);
        fs::rename(&file.0, file.0.with_extension("old")).unwrap();
        file.write(&HEADER.replace("\"s\"", "\"other\""));
        assert!(matches!(file.read(&reader, "pi", 0, None).await, Err(ReadError::Identity)));
        fs::remove_file(&file.0).unwrap();
        assert!(matches!(file.read(&reader, "pi", 40, None).await, Err(ReadError::Missing)));
    }

    #[tokio::test(start_paused = true)]
    async fn incremental_access_and_idle_release_across_long_sessions() {
        let files = [History::new(), History::new()];
        let reader = Arc::new(Reader::default());
        let mut original = HEADER.to_owned();
        for i in 0..120 {
            let parent = (i > 0).then(|| format!("m{}", i - 1));
            original.push_str(&user(&format!("m{i}"), parent.as_deref(), &"x".repeat(4096)));
        }
        for file in &files {
            file.write(&original);
            reader.bytes_read.store(0, Ordering::Relaxed);
            let first = file.read(&reader, "pi", 40, None).await.unwrap();
            assert_eq!(ids(&first), (80..120).map(|i| format!("m{i}")).collect::<Vec<_>>());
            assert!(first.has_more);
            let cold = reader.bytes_read.swap(0, Ordering::Relaxed);
            assert!(cold >= original.len() as u64);
            file.append(&user("m120", Some("m119"), "new"));
            let next = file.read(&reader, "pi", 40, Some("m80")).await.unwrap();
            assert_eq!(ids(&next), (80..=120).map(|i| format!("m{i}")).collect::<Vec<_>>());
            let warm = reader.bytes_read.swap(0, Ordering::Relaxed);
            eprintln!("native reader bytes: file={}, cold={cold}, append={warm}", original.len());
            assert!(warm < original.len() as u64 / 2);
            let older = file.read(&reader, "pi", 80, None).await.unwrap();
            assert_eq!(ids(&older), (41..=120).map(|i| format!("m{i}")).collect::<Vec<_>>());
            assert!(older.has_more);
            let all = file.read(&reader, "pi", 160, None).await.unwrap();
            assert_eq!(ids(&all), (0..=120).map(|i| format!("m{i}")).collect::<Vec<_>>());
            assert!(!all.has_more);
        }
        tokio::time::sleep(IDLE * 2).await;
        assert!(reader.cache.lock().unwrap().is_empty());
        for file in &files {
            reader.bytes_read.store(0, Ordering::Relaxed);
            assert_eq!(ids(&file.read(&reader, "pi", 1, None).await.unwrap()), ["m120"]);
            let reopened = reader.bytes_read.load(Ordering::Relaxed);
            eprintln!("native reader bytes after idle: {reopened}");
            assert!(reopened >= original.len() as u64);
        }
    }
}
