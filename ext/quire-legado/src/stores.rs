use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use rule_rt::{CookieStore, VariableStore};
use serde_json::Value;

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
                    .filter_map(|(key, value)| key.strip_prefix(&prefix).map(|name| (name.to_string(), value.clone())))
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
                let mut pairs: Vec<&String> = entries.keys().filter(|key| key.starts_with(&prefix)).collect();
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

    pub fn records(&self, source: &str) -> Vec<Value> {
        let prefix = Self::source_prefix(source);
        self.entries
            .lock()
            .map(|entries| {
                entries
                    .iter()
                    .filter_map(|(key, value)| {
                        let rest = key.strip_prefix(&prefix)?;
                        let (host, name) = rest.split_once('\n')?;
                        Some(serde_json::json!({
                            "name": name,
                            "value": value,
                            "domain": host,
                            "path": "/",
                            "secure": false,
                            "httpOnly": false,
                        }))
                    })
                    .collect()
            })
            .unwrap_or_default()
    }
}

pub struct ScopedCookies {
    pub source: String,
    pub bank: Arc<CookieBank>,
}

impl CookieStore for ScopedCookies {
    fn cookie_header(&self, url: &str) -> String {
        self.bank.header(&self.source, url)
    }

    fn set_cookie(&self, url: &str, cookie: &str) {
        self.bank.set(&self.source, url, cookie);
    }

    fn clear_cookies(&self, url: &str) {
        self.bank.clear_url(&self.source, url);
    }
}
