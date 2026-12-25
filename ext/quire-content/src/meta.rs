use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TocEntry {
    pub title: String,
    pub chapter: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ChapterInfo {
    pub title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub src: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<u64>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImageInfo {
    pub key: String,
    pub mime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct FontInfo {
    pub key: String,
    pub mime: String,
    pub family: String,
    pub weight: String,
    pub style: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CoverInfo {
    pub key: String,
    pub mime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub author: String,
    pub format: String,
    #[serde(default)]
    pub toc: Vec<TocEntry>,
    #[serde(default)]
    pub chapters: Vec<ChapterInfo>,
    #[serde(default)]
    pub images: Vec<ImageInfo>,
    #[serde(default)]
    pub fonts: Vec<FontInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<CoverInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub online: Option<serde_json::Value>,
}

impl Meta {
    pub fn image_by_key(&self, key: &str) -> Option<&ImageInfo> {
        self.images.iter().find(|image| image.key == key)
    }

    pub fn image_by_path(&self, path: &str) -> Option<&ImageInfo> {
        self.images.iter().find(|image| image.path.as_deref() == Some(path))
    }

    pub fn font_by_key(&self, key: &str) -> Option<&FontInfo> {
        self.fonts.iter().find(|font| font.key == key)
    }
}

struct CachedMeta {
    mtime: u128,
    len: u64,
    meta: Arc<Meta>,
}

static META_CACHE: OnceLock<Mutex<HashMap<String, CachedMeta>>> = OnceLock::new();

fn meta_cache() -> &'static Mutex<HashMap<String, CachedMeta>> {
    META_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn clear_meta_cache(book_dir: &str) {
    if let Ok(mut cache) = meta_cache().lock() {
        cache.remove(book_dir);
    }
}

fn file_stamp(path: &std::path::Path) -> (u128, u64) {
    let Ok(metadata) = std::fs::metadata(path) else {
        return (0, 0);
    };
    let mtime = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    (mtime, metadata.len())
}

pub fn read_meta(book_dir: &str) -> Result<Arc<Meta>, String> {
    let path = std::path::Path::new(book_dir).join("meta.json");
    let (mtime, len) = file_stamp(&path);
    if mtime != 0 {
        if let Ok(cache) = meta_cache().lock() {
            if let Some(cached) = cache.get(book_dir) {
                if cached.mtime == mtime && cached.len == len {
                    return Ok(cached.meta.clone());
                }
            }
        }
    }
    let text = std::fs::read_to_string(&path).map_err(|error| format!("{}: {error}", path.display()))?;
    let meta: Meta = serde_json::from_str(&text).map_err(|error| format!("{}: {error}", path.display()))?;
    let meta = Arc::new(meta);
    if mtime != 0 {
        if let Ok(mut cache) = meta_cache().lock() {
            if cache.len() >= 64 {
                cache.clear();
            }
            cache.insert(
                book_dir.to_string(),
                CachedMeta {
                    mtime,
                    len,
                    meta: meta.clone(),
                },
            );
        }
    }
    Ok(meta)
}

pub fn write_meta(book_dir: &str, meta: &Meta) -> Result<(), String> {
    let path = std::path::Path::new(book_dir).join("meta.json");
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
    }
    let text = serde_json::to_string(meta).map_err(|error| error.to_string())?;
    std::fs::write(&path, text).map_err(|error| format!("{}: {error}", path.display()))?;
    clear_meta_cache(book_dir);
    Ok(())
}
