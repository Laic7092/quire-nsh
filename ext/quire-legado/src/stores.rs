use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rule_rt::{CacheStore, VariableStore};

fn read_map(path: &Option<PathBuf>) -> BTreeMap<String, String> {
    path.as_ref()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_map(path: &Option<PathBuf>, map: &BTreeMap<String, String>) {
    let Some(path) = path else {
        return;
    };
    if let Ok(text) = serde_json::to_string(map) {
        let _ = fs::write(path, text);
    }
}

pub struct PersistentVariables {
    path: Option<PathBuf>,
    entries: Mutex<BTreeMap<String, String>>,
}

impl PersistentVariables {
    pub fn new(dir: Option<&Path>) -> Self {
        let path = dir.map(|dir| dir.join("rule-rt-variables.json"));
        let entries = read_map(&path);
        Self {
            path,
            entries: Mutex::new(entries),
        }
    }

    fn key(namespace: &str, key: &str) -> String {
        format!("{namespace}\n{key}")
    }
}

impl VariableStore for PersistentVariables {
    fn get(&self, namespace: &str, key: &str) -> Option<String> {
        self.entries
            .lock()
            .ok()
            .and_then(|entries| entries.get(&Self::key(namespace, key)).cloned())
    }

    fn set(&self, namespace: &str, key: &str, value: &str) {
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.insert(Self::key(namespace, key), value.to_string());
        write_map(&self.path, &guard);
    }

    fn remove(&self, namespace: &str, key: &str) -> bool {
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let removed = guard.remove(&Self::key(namespace, key)).is_some();
        if removed {
            write_map(&self.path, &guard);
        }
        removed
    }

    fn list(&self, namespace: &str) -> std::collections::HashMap<String, String> {
        let prefix = format!("{namespace}\n");
        self.entries
            .lock()
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|(key, value)| {
                        key.strip_prefix(&prefix)
                            .map(|name| (name.to_string(), value.clone()))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
}

fn cookie_host(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|parsed| parsed.host_str().map(|host| host.to_ascii_lowercase()))
        .unwrap_or_else(|| url.trim().to_ascii_lowercase())
}

fn is_cookie_attribute(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "path" | "domain" | "expires" | "max-age" | "secure" | "httponly" | "samesite"
    )
}

pub struct CookieBank {
    path: Option<PathBuf>,
    entries: Mutex<BTreeMap<String, String>>,
}

impl CookieBank {
    pub fn new(dir: Option<&Path>) -> Self {
        let path = dir.map(|dir| dir.join("rule-rt-cookies.json"));
        let entries = read_map(&path);
        Self {
            path,
            entries: Mutex::new(entries),
        }
    }

    fn entry_key(source: &str, host: &str, name: &str) -> String {
        format!("{}\n{}\n{}", source.trim(), host, name)
    }

    fn host_prefix(source: &str, host: &str) -> String {
        format!("{}\n{}\n", source.trim(), host)
    }

    fn source_prefix(source: &str) -> String {
        format!("{}\n", source.trim())
    }

    pub fn header(&self, source: &str, url: &str) -> String {
        let host = cookie_host(url);
        let prefix = Self::host_prefix(source, &host);
        self.entries
            .lock()
            .map(|entries| {
                let mut pairs: Vec<&String> = entries
                    .keys()
                    .filter(|key| key.starts_with(&prefix))
                    .collect();
                pairs.sort();
                pairs
                    .into_iter()
                    .filter_map(|key| {
                        let name = key.strip_prefix(&prefix)?;
                        let value = entries.get(key)?;
                        Some(format!("{name}={value}"))
                    })
                    .collect::<Vec<_>>()
                    .join("; ")
            })
            .unwrap_or_default()
    }

    pub fn set(&self, source: &str, url: &str, cookie: &str) {
        let host = cookie_host(url);
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if cookie.trim().is_empty() {
            let host_prefix = Self::host_prefix(source, &host);
            guard.retain(|key, _| !key.starts_with(&host_prefix));
            write_map(&self.path, &guard);
            return;
        }
        for line in cookie.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            for part in line.split(';') {
                let Some((name, value)) = part.trim().split_once('=') else {
                    continue;
                };
                let name = name.trim();
                if name.is_empty() || is_cookie_attribute(name) {
                    continue;
                }
                let key = Self::entry_key(source, &host, name);
                let value = value.trim();
                if value.is_empty() {
                    guard.remove(&key);
                } else {
                    guard.insert(key, value.to_string());
                }
            }
        }
        write_map(&self.path, &guard);
    }

    pub fn clear_url(&self, source: &str, url: &str) {
        let host = cookie_host(url);
        let prefix = Self::host_prefix(source, &host);
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.retain(|key, _| !key.starts_with(&prefix));
        write_map(&self.path, &guard);
    }

    pub fn clear_source(&self, source: &str) {
        let prefix = Self::source_prefix(source);
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.retain(|key, _| !key.starts_with(&prefix));
        write_map(&self.path, &guard);
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct CacheEntry {
    value: String,
    expires_at_ms: Option<u64>,
    last_access: u64,
}

pub struct PersistentCache {
    path: Option<PathBuf>,
    capacity: usize,
    entries: Mutex<BTreeMap<String, CacheEntry>>,
    clock: Mutex<u64>,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().min(u128::from(u64::MAX)) as u64)
        .unwrap_or(0)
}

fn read_cache(path: &Option<PathBuf>) -> BTreeMap<String, CacheEntry> {
    path.as_ref()
        .and_then(|path| fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_cache(path: &Option<PathBuf>, map: &BTreeMap<String, CacheEntry>) {
    let Some(path) = path else {
        return;
    };
    if let Ok(text) = serde_json::to_string(map) {
        let _ = fs::write(path, text);
    }
}

impl PersistentCache {
    pub fn new(dir: Option<&Path>, capacity: usize) -> Self {
        let path = dir.map(|dir| dir.join("rule-rt-cache.json"));
        let mut entries = read_cache(&path);
        let now = now_ms();
        let before = entries.len();
        entries.retain(|_, slot| slot.expires_at_ms.is_none_or(|deadline| deadline > now));
        if entries.len() != before {
            write_cache(&path, &entries);
        }
        Self {
            path,
            capacity: capacity.max(1),
            entries: Mutex::new(entries),
            clock: Mutex::new(0),
        }
    }

    fn key(namespace: &str, key: &str) -> String {
        format!("{namespace}\n{key}")
    }

    fn next_clock(&self) -> u64 {
        let mut clock = self
            .clock
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *clock = clock.wrapping_add(1);
        *clock
    }
}

impl CacheStore for PersistentCache {
    fn get(&self, namespace: &str, key: &str) -> Option<String> {
        let lookup = Self::key(namespace, key);
        let now = now_ms();
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard
            .get(&lookup)
            .and_then(|slot| slot.expires_at_ms)
            .is_some_and(|deadline| deadline <= now)
        {
            guard.remove(&lookup);
            write_cache(&self.path, &guard);
            return None;
        }
        let clock = {
            let mut counter = self
                .clock
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            *counter = counter.wrapping_add(1);
            *counter
        };
        let slot = guard.get_mut(&lookup)?;
        slot.last_access = clock;
        Some(slot.value.clone())
    }

    fn set(&self, namespace: &str, key: &str, value: &str, ttl: Option<Duration>) {
        let lookup = Self::key(namespace, key);
        let now = now_ms();
        let clock = self.next_clock();
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.retain(|_, slot| slot.expires_at_ms.is_none_or(|deadline| deadline > now));
        if ttl.is_some_and(|duration| duration.is_zero()) {
            guard.remove(&lookup);
            write_cache(&self.path, &guard);
            return;
        }
        guard.insert(
            lookup,
            CacheEntry {
                value: value.to_string(),
                expires_at_ms: ttl.map(|duration| {
                    now.saturating_add(duration.as_millis().min(u128::from(u64::MAX)) as u64)
                }),
                last_access: clock,
            },
        );
        while guard.len() > self.capacity {
            let Some(oldest) = guard
                .iter()
                .min_by_key(|(_, slot)| slot.last_access)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            guard.remove(&oldest);
        }
        write_cache(&self.path, &guard);
    }

    fn remove(&self, namespace: &str, key: &str) -> bool {
        let lookup = Self::key(namespace, key);
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let removed = guard.remove(&lookup).is_some();
        if removed {
            write_cache(&self.path, &guard);
        }
        removed
    }

    fn clear(&self, namespace: &str) {
        let prefix = format!("{namespace}\n");
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let before = guard.len();
        guard.retain(|key, _| !key.starts_with(&prefix));
        if guard.len() != before {
            write_cache(&self.path, &guard);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_DIR: AtomicU64 = AtomicU64::new(1);

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "quire-legado-cache-test-{}-{}",
            std::process::id(),
            NEXT_DIR.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn persistent_cache_roundtrips_ttl_and_clear() {
        let dir = temp_dir();
        let cache = PersistentCache::new(Some(&dir), 4);
        cache.set("source:a", "one", "1", None);
        cache.set("source:a", "two", "2", Some(Duration::from_secs(60)));
        cache.set("source:b", "three", "3", None);
        assert_eq!(cache.get("source:a", "one").as_deref(), Some("1"));
        assert_eq!(cache.get("source:a", "two").as_deref(), Some("2"));
        assert_eq!(cache.get("source:b", "three").as_deref(), Some("3"));

        let reopened = PersistentCache::new(Some(&dir), 4);
        assert_eq!(reopened.get("source:a", "one").as_deref(), Some("1"));
        assert_eq!(reopened.get("source:a", "two").as_deref(), Some("2"));

        reopened.set("source:a", "two", "x", Some(Duration::ZERO));
        assert_eq!(reopened.remove("source:a", "two"), false);
        reopened.set("source:a", "expired", "x", Some(Duration::from_millis(1)));
        std::thread::sleep(Duration::from_millis(10));
        assert_eq!(reopened.get("source:a", "expired"), None);

        reopened.clear("source:a");
        assert_eq!(reopened.get("source:a", "one"), None);
        assert_eq!(reopened.get("source:b", "three").as_deref(), Some("3"));
        let _ = fs::remove_dir_all(&dir);
    }
}
