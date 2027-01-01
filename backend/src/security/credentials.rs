use std::{
    collections::HashMap,
    fmt::Write,
    sync::{Arc, Mutex},
    time::Duration,
};

use anyhow::{Result, ensure};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use tokio::{
    sync::{Mutex as AsyncMutex, watch},
    time::Instant,
};
use tokio_rusqlite::Connection;

use crate::clock::{Clock, SystemClock};

const PREFIX: &str = "security.credential.";
const LINK_LIFETIME: Duration = Duration::from_secs(10 * 60);
const BROWSER_IDLE_SECONDS: i64 = 400 * 24 * 60 * 60;
const TOUCH_SECONDS: i64 = 60;

fn now() -> i64 {
    (SystemClock.unix_millis() / 1000) as i64
}

fn random_hex<const N: usize>() -> Result<String> {
    let mut bytes = [0; N];
    getrandom::getrandom(&mut bytes)
        .map_err(|error| anyhow::anyhow!("生成随机凭据失败：{error}"))?;
    let mut text = String::with_capacity(2 * N);
    for byte in bytes {
        write!(text, "{byte:02x}")?;
    }
    Ok(text)
}

#[derive(Clone)]
pub(super) struct Principal {
    pub id: String,
    pub api: bool,
    pub revoked: watch::Receiver<bool>,
}

#[derive(Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Browser,
    Api,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Record {
    id: String,
    kind: Kind,
    label: String,
    created_at: i64,
    last_used_at: i64,
}

impl Record {
    fn active(&self, time: i64) -> bool {
        self.kind == Kind::Api || time.saturating_sub(self.last_used_at) < BROWSER_IDLE_SECONDS
    }
}

#[derive(Deserialize, Serialize)]
struct Stored {
    #[serde(flatten)]
    record: Record,
    hash: [u8; 32],
}

struct Entry {
    stored: Stored,
    saved_at: i64,
    revoked: watch::Sender<bool>,
}

type Entries = HashMap<String, Entry>;

fn publish(entries: &mut Entries, stored: Stored) {
    entries.insert(
        stored.record.id.clone(),
        Entry {
            saved_at: stored.record.last_used_at,
            stored,
            revoked: watch::channel(false).0,
        },
    );
}

fn load_entries(db: &mut rusqlite::Connection) -> Result<Entries> {
    let mut statement = db.prepare("SELECT key, value FROM settings WHERE key GLOB ?1")?;
    let mut rows = statement.query([format!("{PREFIX}*")])?;
    let mut entries = Entries::new();
    let time = now();
    while let Some(row) = rows.next()? {
        let stored: Stored = serde_json::from_str(row.get_ref(1)?.as_str()?)?;
        ensure!(
            row.get_ref(0)?.as_str()?.strip_prefix(PREFIX) == Some(stored.record.id.as_str()),
            "登录记录标识不一致"
        );
        if stored.record.active(time) {
            publish(&mut entries, stored);
        }
    }
    Ok(entries)
}

fn checked_label(label: &str) -> Result<String> {
    ensure!(
        !label.trim().is_empty() && label.len() <= 256 && !label.chars().any(char::is_control),
        "凭据名称无效"
    );
    Ok(label.trim().to_owned())
}

fn issue(
    entries: &mut Entries,
    db: Option<&rusqlite::Connection>,
    kind: Kind,
    label: String,
) -> Result<String> {
    let prefix = match kind {
        Kind::Browser => "web_",
        Kind::Api => "api_",
    };
    let id = random_hex::<16>()?;
    let token = format!("{prefix}{id}.{}", random_hex::<32>()?);
    let time = now();
    let stored = Stored {
        record: Record {
            id,
            kind,
            label,
            created_at: time,
            last_used_at: time,
        },
        hash: Sha256::digest(&token).into(),
    };
    if let Some(db) = db {
        db.execute(
            "INSERT INTO settings (key, value) VALUES (?1, ?2)",
            [
                format!("{PREFIX}{}", stored.record.id),
                serde_json::to_string(&stored)?,
            ],
        )?;
    }
    publish(entries, stored);
    Ok(token)
}

struct Link {
    hash: [u8; 32],
    deadline: Instant,
}

pub(super) struct Credentials {
    db: Option<Connection>,
    entries: Arc<AsyncMutex<Entries>>,
    // The terminal and the security page rotate independently. Neither grant survives a restart.
    links: Arc<Mutex<[Option<Link>; 2]>>,
}

impl Credentials {
    pub(super) async fn load(db: Option<Connection>) -> Result<Self> {
        let entries = match &db {
            Some(db) => db.call_raw(load_entries).await??,
            None => Entries::new(),
        };
        Ok(Self {
            db,
            entries: Arc::new(AsyncMutex::new(entries)),
            links: Arc::default(),
        })
    }

    // Move the guard to the SQLite worker: even if an HTTP request is cancelled after dispatch,
    // the durable change, the in-memory view and revocation notifications stay in the same order.
    async fn change<T: Send + 'static>(
        &self,
        apply: impl FnOnce(&mut Entries, Option<&rusqlite::Connection>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let mut entries = self.entries.clone().lock_owned().await;
        match &self.db {
            Some(db) => db.call_raw(move |db| apply(&mut entries, Some(db))).await?,
            None => apply(&mut entries, None),
        }
    }

    pub(super) fn link(&self, owner: bool) -> Result<(String, i64)> {
        let token = random_hex::<32>()?;
        let link = Link {
            hash: Sha256::digest(&token).into(),
            deadline: Instant::now() + LINK_LIFETIME,
        };
        self.links.lock().unwrap()[usize::from(owner)] = Some(link);
        Ok((token, now() + LINK_LIFETIME.as_secs() as i64))
    }

    pub(super) async fn exchange(&self, token: &str, label: &str) -> Result<Option<String>> {
        let hash: [u8; 32] = Sha256::digest(token).into();
        let links = Arc::clone(&self.links);
        let label = checked_label(label)?;
        self.change(move |entries, db| {
            let slot = links.lock().unwrap().iter().position(|slot| {
                slot.as_ref().is_some_and(|link| {
                    Instant::now() < link.deadline && bool::from(link.hash.ct_eq(&hash))
                })
            });
            let Some(slot) = slot else { return Ok(None) };
            let token = issue(entries, db, Kind::Browser, label)?;
            // Another exchange cannot race us, but a new link may have been issued during the write.
            let current = &mut links.lock().unwrap()[slot];
            if current
                .as_ref()
                .is_some_and(|link| bool::from(link.hash.ct_eq(&hash)))
            {
                *current = None;
            }
            Ok(Some(token))
        })
        .await
    }

    pub(super) async fn issue_api(&self, label: &str) -> Result<String> {
        let label = checked_label(label)?;
        self.change(move |entries, db| issue(entries, db, Kind::Api, label))
            .await
    }

    pub(super) async fn authenticate(&self, token: &str) -> Result<Option<Principal>> {
        self.authenticate_at(token, now()).await
    }

    async fn authenticate_at(&self, token: &str, time: i64) -> Result<Option<Principal>> {
        // Only the public identifier is used for lookup. The digest binds the entire bearer,
        // including the prefix; the stored kind, not the caller's prefix, grants access.
        let Some((id, _)) = token.get(4..).and_then(|rest| rest.split_once('.')) else {
            return Ok(None);
        };
        let mut entries = self.entries.lock().await;
        let Some(entry) = entries.get_mut(id) else {
            return Ok(None);
        };
        let hash: [u8; 32] = Sha256::digest(token).into();
        if !bool::from(entry.stored.hash.ct_eq(&hash)) {
            return Ok(None);
        }
        let record = &mut entry.stored.record;
        if !record.active(time) {
            entry.revoked.send_replace(true);
            entries.remove(id);
            return Ok(None);
        }
        if time.saturating_sub(entry.saved_at) >= TOUCH_SECONDS
            && let Some(db) = &self.db
        {
            let key = format!("{PREFIX}{id}");
            let changed = db
                .call_raw(move |db| {
                    db.execute(
                "UPDATE settings SET value = json_set(value, '$.lastUsedAt', ?2) WHERE key = ?1",
                rusqlite::params![key, time],
            )
                })
                .await??;
            ensure!(changed == 1, "登录记录不存在");
            entry.saved_at = time;
        }
        record.last_used_at = record.last_used_at.max(time);
        Ok(Some(Principal {
            id: record.id.clone(),
            api: record.kind == Kind::Api,
            revoked: entry.revoked.subscribe(),
        }))
    }

    pub(super) async fn list(&self) -> Vec<Record> {
        let entries = self.entries.lock().await;
        let time = now();
        let mut records: Vec<_> = entries
            .values()
            .map(|entry| &entry.stored.record)
            .filter(|record| record.active(time))
            .cloned()
            .collect();
        records.sort_unstable_by(|a, b| {
            b.created_at
                .cmp(&a.created_at)
                .then_with(|| a.id.cmp(&b.id))
        });
        records
    }

    pub(super) async fn revoke(&self, id: &str) -> Result<bool> {
        let id = id.to_owned();
        self.change(move |entries, db| {
            if let Some(db) = db {
                db.execute(
                    "DELETE FROM settings WHERE key = ?1",
                    [format!("{PREFIX}{id}")],
                )?;
            }
            let Some(entry) = entries.remove(&id) else {
                return Ok(false);
            };
            entry.revoked.send_replace(true);
            Ok(true)
        })
        .await
    }

    pub(super) async fn revoke_browsers(&self) -> Result<()> {
        let links = Arc::clone(&self.links);
        self.change(move |entries, db| {
            if let Some(db) = db {
                db.execute("DELETE FROM settings WHERE key GLOB ?1 AND json_extract(value, '$.kind') = 'browser'",
                    [format!("{PREFIX}*")])?;
            }
            // Account recovery also cancels a pending grant issued by a logged-in browser.
            // The independent terminal grant remains available for local recovery.
            links.lock().unwrap()[0] = None;
            entries.retain(|_, entry| {
                if entry.stored.record.kind == Kind::Api {
                    return true;
                }
                entry.revoked.send_replace(true);
                false
            });
            Ok(())
        }).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn database() -> Result<Connection> {
        let db = rusqlite::Connection::open_in_memory()?;
        db.execute_batch(include_str!("../../database/schema.sql"))?;
        Ok(db.into())
    }

    async fn login(store: &Credentials, label: &str) -> Result<String> {
        let (link, _) = store.link(true)?;
        Ok(store.exchange(&link, label).await?.unwrap())
    }

    #[tokio::test(start_paused = true)]
    async fn links_rotate_independently_expire_and_never_authenticate_directly() -> Result<()> {
        let store = Credentials::load(None).await?;
        let (old, _) = store.link(true)?;
        let (device, _) = store.link(false)?;
        let (owner, _) = store.link(true)?;
        assert!(store.exchange(&old, "lost").await?.is_none());
        assert!(store.authenticate(&owner).await?.is_none());
        assert!(store.exchange(&device, " ").await.is_err());
        assert!(store.issue_api("bad\nname").await.is_err());
        assert!(store.issue_api(&"汉".repeat(86)).await.is_err());
        let token = store.exchange(&device, "phone").await?.unwrap();
        tokio::time::advance(Duration::from_secs(600)).await;
        assert!(store.exchange(&owner, "late").await?.is_none());
        assert!(store.authenticate(&token).await?.is_some());
        assert!(
            Credentials::load(None)
                .await?
                .authenticate(&token)
                .await?
                .is_none()
        );
        Ok(())
    }

    #[tokio::test]
    async fn concurrent_exchange_commits_one_login_and_never_stores_the_secret() -> Result<()> {
        let db = database()?;
        let store = Credentials::load(Some(db.clone())).await?;
        let (link, _) = store.link(true)?;
        let (left, right) =
            tokio::join!(store.exchange(&link, "one"), store.exchange(&link, "two"));
        let (left, right) = (left?, right?);
        assert_ne!(left.is_some(), right.is_some());
        let token = left.or(right).unwrap();
        let secret = token.split_once('.').unwrap().1;
        let value: String = db
            .call_raw(|db| db.query_row("SELECT value FROM settings", [], |row| row.get(0)))
            .await??;
        assert!(!value.contains(secret) && !value.contains(&link));
        let records = serde_json::to_value(store.list().await)?;
        assert_eq!(records[0]["kind"], "browser");
        assert!(records[0].get("hash").is_none() && !records.to_string().contains(secret));
        assert!(
            store
                .authenticate(&token.replacen("web_", "api_", 1))
                .await?
                .is_none()
        );
        assert!(store.exchange(&token, "replay").await?.is_none());
        drop(store);
        let restarted = Credentials::load(Some(db)).await?;
        assert!(restarted.authenticate(&token).await?.is_some());
        Ok(())
    }

    #[tokio::test]
    async fn failed_writes_neither_consume_a_grant_nor_publish_a_revocation() -> Result<()> {
        let db = database()?;
        let store = Credentials::load(Some(db.clone())).await?;
        let browser = login(&store, "existing").await?;
        let active = store.authenticate(&browser).await?.unwrap();
        let (link, _) = store.link(false)?;
        db.call_raw(|db| db.pragma_update(None, "query_only", true))
            .await??;
        assert!(store.exchange(&link, "new").await.is_err());
        assert!(store.revoke(&active.id).await.is_err());
        assert!(!*active.revoked.borrow());
        db.call_raw(|db| db.pragma_update(None, "query_only", false))
            .await??;
        assert!(store.exchange(&link, "new").await?.is_some());
        assert!(store.authenticate(&browser).await?.is_some());
        Ok(())
    }

    #[tokio::test]
    async fn individual_and_bulk_revocation_disconnect_only_selected_principals_and_survive_restart()
    -> Result<()> {
        let db = database()?;
        let store = Credentials::load(Some(db.clone())).await?;
        let first = login(&store, "first").await?;
        let other = login(&store, "other").await?;
        let api = store.issue_api("automation").await?;
        let a = store.authenticate(&first).await?.unwrap();
        let b = store.authenticate(&other).await?.unwrap();
        let script = store.authenticate(&api).await?.unwrap();
        assert!(script.api && !a.api && !b.api);
        assert!(store.revoke(&a.id).await?);
        assert!(*a.revoked.borrow() && !*b.revoked.borrow() && !*script.revoked.borrow());
        assert!(store.authenticate(&first).await?.is_none());
        let (device, _) = store.link(false)?;
        let (owner, _) = store.link(true)?;
        store.revoke_browsers().await?;
        assert!(*b.revoked.borrow() && !*script.revoked.borrow());
        assert!(store.exchange(&device, "lost device").await?.is_none());
        assert!(store.exchange(&owner, "recovery").await?.is_some());
        drop(store);
        let restarted = Credentials::load(Some(db.clone())).await?;
        assert!(restarted.authenticate(&first).await?.is_none());
        assert!(restarted.authenticate(&other).await?.is_none());
        let active = restarted.authenticate(&api).await?.unwrap();
        assert!(restarted.revoke(&active.id).await?);
        assert!(*active.revoked.borrow());
        assert!(
            Credentials::load(Some(db))
                .await?
                .authenticate(&api)
                .await?
                .is_none()
        );
        Ok(())
    }

    #[tokio::test]
    async fn browser_idle_limit_slides_across_restart_and_api_tokens_do_not_expire() -> Result<()> {
        let db = database()?;
        let store = Credentials::load(Some(db.clone())).await?;
        let browser = login(&store, "browser").await?;
        let created = store.list().await[0].created_at;
        let api = store.issue_api("script").await?;
        let almost = created + 400 * 86_400 - 1;
        assert!(store.authenticate_at(&browser, almost).await?.is_some());
        assert!(store.authenticate_at(&browser, almost + 1).await?.is_some());
        drop(store);
        let restarted = Credentials::load(Some(db)).await?;
        let saved = restarted
            .list()
            .await
            .into_iter()
            .find(|r| r.kind == Kind::Browser)
            .unwrap();
        assert_eq!(
            saved.last_used_at, almost,
            "a burst does not issue a write per request"
        );
        let next = almost + 400 * 86_400 - 1;
        let active = restarted.authenticate_at(&browser, next).await?.unwrap();
        let deadline = next + 400 * 86_400;
        assert!(
            restarted
                .authenticate_at(&browser, deadline)
                .await?
                .is_none()
        );
        assert!(*active.revoked.borrow());
        assert!(
            restarted
                .authenticate_at(&api, deadline)
                .await?
                .unwrap()
                .api
        );
        Ok(())
    }
}
