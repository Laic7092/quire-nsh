use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use nsh_core::prelude::blocking;
use sha2::{Digest, Sha256};
use zip::ZipArchive;

use crate::epub::{parse_epub, read_epub_chapter_plain, Archive, ArchiveIndex};
use crate::html::{data_url, strip_chapter_head};
use crate::meta::{clear_meta_cache, read_meta, write_meta, Meta};
use crate::pack::{pack_book, unpack_book};
use crate::txt::{parse_txt, txt_chapter_html_slice};

pub fn available() -> bool {
    true
}

struct Lru<K, V> {
    capacity: usize,
    tick: u64,
    entries: HashMap<K, (V, u64)>,
}

impl<K: Eq + std::hash::Hash + Clone, V: Clone> Lru<K, V> {
    fn new(capacity: usize) -> Self {
        Self {
            capacity,
            tick: 0,
            entries: HashMap::new(),
        }
    }

    fn get(&mut self, key: &K) -> Option<V> {
        if let Some((value, used)) = self.entries.get_mut(key) {
            *used = self.tick;
            self.tick += 1;
            Some(value.clone())
        } else {
            None
        }
    }

    fn put(&mut self, key: K, value: V) {
        self.tick += 1;
        self.entries.insert(key, (value, self.tick));
        while self.entries.len() > self.capacity {
            let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, used))| *used)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            self.entries.remove(&oldest);
        }
    }

    fn contains(&mut self, key: &K) -> bool {
        if let Some((_, used)) = self.entries.get_mut(key) {
            *used = self.tick;
            self.tick += 1;
            true
        } else {
            false
        }
    }

    fn retain<F: Fn(&K) -> bool>(&mut self, keep: F) {
        self.entries.retain(|key, _| keep(key));
    }
}

type ChapterData = (String, Option<String>);

static CHAPTER_CACHE: OnceLock<Mutex<Lru<(String, u32), ChapterData>>> = OnceLock::new();
static RESOURCE_CACHE: OnceLock<Mutex<Lru<(String, String), Vec<u8>>>> = OnceLock::new();
static SEARCH_CACHE: OnceLock<Mutex<Lru<(String, u32), String>>> = OnceLock::new();

fn chapter_cache() -> &'static Mutex<Lru<(String, u32), ChapterData>> {
    CHAPTER_CACHE.get_or_init(|| Mutex::new(Lru::new(12)))
}

fn resource_cache() -> &'static Mutex<Lru<(String, String), Vec<u8>>> {
    RESOURCE_CACHE.get_or_init(|| Mutex::new(Lru::new(96)))
}

fn search_cache() -> &'static Mutex<Lru<(String, u32), String>> {
    SEARCH_CACHE.get_or_init(|| Mutex::new(Lru::new(64)))
}

fn book_generations() -> &'static Mutex<HashMap<String, u64>> {
    static GENERATIONS: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    GENERATIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn book_generation(book_dir: &str) -> u64 {
    book_generations()
        .lock()
        .ok()
        .and_then(|map| map.get(book_dir).copied())
        .unwrap_or(0)
}

pub fn clear_book_cache(book_dir: &str) {
    clear_meta_cache(book_dir);
    let prefix = book_dir.to_string();
    if let Ok(mut map) = book_generations().lock() {
        let slot = map.entry(prefix.clone()).or_insert(0);
        *slot = slot.wrapping_add(1);
    }
    if let Ok(mut cache) = zip_cache().lock() {
        cache.remove(book_dir);
    }
    if let Ok(mut cache) = chapter_cache().lock() {
        cache.retain(|key| key.0 != prefix);
    }
    if let Ok(mut cache) = resource_cache().lock() {
        cache.retain(|key| key.0 != prefix);
    }
    if let Ok(mut cache) = search_cache().lock() {
        cache.retain(|key| key.0 != prefix);
    }
}

struct ZipSource {
    archive: ZipArchive<File>,
    index: Arc<ArchiveIndex>,
    cache_key: Option<String>,
}

static ZIP_CACHE: OnceLock<Mutex<HashMap<String, ZipSource>>> = OnceLock::new();

fn zip_cache() -> &'static Mutex<HashMap<String, ZipSource>> {
    ZIP_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn with_zip_source<R>(
    book_dir: &str,
    path: &Path,
    run: impl FnOnce(&mut ZipSource) -> R,
) -> Result<R, String> {
    let generation = book_generation(book_dir);
    let existing = zip_cache()
        .lock()
        .ok()
        .and_then(|mut cache| cache.remove(book_dir));
    let mut source = match existing {
        Some(source) => source,
        None => ZipSource::open(path, Some(book_dir.to_string()))?,
    };
    let result = run(&mut source);
    if book_generation(book_dir) == generation {
        if let Ok(mut cache) = zip_cache().lock() {
            if cache.len() >= 4 {
                cache.clear();
            }
            cache.insert(book_dir.to_string(), source);
        }
    }
    Ok(result)
}

impl ZipSource {
    fn open(path: &Path, cache_key: Option<String>) -> Result<Self, String> {
        let file = File::open(path).map_err(|error| format!("{}: {error}", path.display()))?;
        let archive = ZipArchive::new(file).map_err(|error| format!("ZIP: {error}"))?;
        let names: Vec<String> = (0..archive.len())
            .filter_map(|index| archive.name_for_index(index).map(str::to_string))
            .collect();
        let index = Arc::new(ArchiveIndex::new(names));
        Ok(Self {
            archive,
            index,
            cache_key,
        })
    }
}

impl Archive for ZipSource {
    fn names(&self) -> Vec<String> {
        self.index.all.clone()
    }

    fn read(&mut self, name: &str) -> Option<Vec<u8>> {
        let key = self.cache_key.as_ref().map(|dir| (dir.clone(), name.to_string()));
        if let Some(key) = key.as_ref() {
            if let Ok(mut cache) = resource_cache().lock() {
                if let Some(bytes) = cache.get(key) {
                    return Some(bytes);
                }
            }
        }
        let mut entry = self.archive.by_name(name).ok()?;
        let mut bytes = Vec::new();
        entry.read_to_end(&mut bytes).ok()?;
        if let Some(key) = key {
            if let Ok(mut cache) = resource_cache().lock() {
                cache.put(key, bytes.clone());
            }
        }
        Some(bytes)
    }

    fn read_prefix(&mut self, name: &str, limit: usize) -> Option<Vec<u8>> {
        let key = self.cache_key.as_ref().map(|dir| (dir.clone(), name.to_string()));
        if let Some(key) = key.as_ref() {
            if let Ok(mut cache) = resource_cache().lock() {
                if let Some(mut bytes) = cache.get(key) {
                    bytes.truncate(limit);
                    return Some(bytes);
                }
            }
        }
        let entry = self.archive.by_name(name).ok()?;
        let mut bytes = Vec::new();
        entry.take(limit as u64).read_to_end(&mut bytes).ok()?;
        Some(bytes)
    }

    fn has_nonempty(&mut self, name: &str) -> bool {
        self.archive
            .by_name(name)
            .map(|entry| entry.size() > 0)
            .unwrap_or(false)
    }
    fn cached_index(&self) -> Option<Arc<ArchiveIndex>> {
        Some(self.index.clone())
    }
}

fn source_kind(book_dir: &str, meta: &Meta) -> &'static str {
    let dir = Path::new(book_dir);
    let epub = dir.join("source.epub").exists();
    let txt = dir.join("source.txt").exists();
    if epub && !txt {
        "epub"
    } else if txt && !epub {
        "txt"
    } else if meta.format == "epub" {
        "epub"
    } else {
        "txt"
    }
}

fn read_chapter_internal(book_dir: &str, index: u32) -> Result<ChapterData, String> {
    let meta = read_meta(book_dir)?;
    match source_kind(book_dir, &meta) {
        "epub" => {
            let path = Path::new(book_dir).join("source.epub");
            with_zip_source(book_dir, &path, |archive| {
                read_epub_chapter_plain(archive, &meta, index as usize)
            })?
        }
        "txt" => {
            let chapter = meta
                .chapters
                .get(index as usize)
                .ok_or_else(|| "章节不存在".to_string())?;
            let start = chapter.start.unwrap_or(0);
            let end = chapter.end.unwrap_or(start);
            if end < start {
                return Err("章节区间无效".to_string());
            }
            let path = Path::new(book_dir).join("source.txt");
            let mut file = File::open(&path).map_err(|error| format!("{}: {error}", path.display()))?;
            file.seek(SeekFrom::Start(start))
                .map_err(|error| format!("{}: {error}", path.display()))?;
            let mut bytes = vec![0u8; (end - start) as usize];
            file.read_exact(&mut bytes)
                .map_err(|error| format!("{}: {error}", path.display()))?;
            let html = txt_chapter_html_slice(&bytes, meta.encoding.as_deref());
            Ok((html, None))
        }
        _ => Err("不支持的书籍格式".to_string()),
    }
}

pub fn read_chapter_plain(book_dir: &str, index: u32) -> Result<ChapterData, String> {
    let key = (book_dir.to_string(), index);
    if let Ok(mut cache) = chapter_cache().lock() {
        if let Some(value) = cache.get(&key) {
            return Ok(value);
        }
    }
    let value = read_chapter_internal(book_dir, index)?;
    if let Ok(mut cache) = chapter_cache().lock() {
        cache.put(key, value.clone());
    }
    Ok(value)
}

pub fn read_chapter(book_dir: String, index: i32) -> Result<String, String> {
    let index = index.max(0) as u32;
    let (html, css) = read_chapter_plain(&book_dir, index)?;
    serde_json::to_string(&serde_json::json!({ "html": html, "css": css }))
        .map_err(|error| error.to_string())
}

pub fn prefetch(book_dir: String, index: i32, total: i32) {
    let index = index.max(0) as u32;
    let total = total.max(0) as u32;
    let mut targets = Vec::new();
    if index + 1 < total {
        targets.push(index + 1);
    }
    if index > 0 {
        targets.push(index - 1);
    }
    if targets.is_empty() {
        return;
    }
    let generation = book_generation(&book_dir);
    let _ = std::thread::spawn(move || {
        for target in targets {
            if book_generation(&book_dir) != generation {
                break;
            }
            let key = (book_dir.clone(), target);
            if let Ok(mut cache) = chapter_cache().lock() {
                if cache.contains(&key) {
                    continue;
                }
            }
            if let Ok(value) = read_chapter_internal(&book_dir, target) {
                if book_generation(&book_dir) != generation {
                    break;
                }
                if let Ok(mut cache) = chapter_cache().lock() {
                    cache.put(key, value);
                }
            }
        }
    });
}

pub fn search_chapter(book_dir: String, index: i32) -> String {
    let index = index.max(0) as u32;
    let key = (book_dir.clone(), index);
    if let Ok(mut cache) = search_cache().lock() {
        if let Some(value) = cache.get(&key) {
            return value;
        }
    }
    let result = search_chapter_internal(&book_dir, index);
    if let Ok(mut cache) = search_cache().lock() {
        cache.put(key, result.clone());
    }
    result
}

fn search_chapter_internal(book_dir: &str, index: u32) -> String {
    let Ok(meta) = read_meta(book_dir) else {
        return "null".to_string();
    };
    let Some(chapter) = meta.chapters.get(index as usize) else {
        return "null".to_string();
    };
    let html = match source_kind(book_dir, &meta) {
        "epub" => {
            let path = Path::new(book_dir).join("source.epub");
            let src = chapter.src.clone().unwrap_or_default();
            let bytes = with_zip_source(book_dir, &path, |archive| archive.read(&src))
                .ok()
                .flatten();
            let Some(bytes) = bytes else {
                return "null".to_string();
            };
            strip_chapter_head(&String::from_utf8_lossy(&bytes))
        }
        "txt" => {
            let start = chapter.start.unwrap_or(0);
            let end = chapter.end.unwrap_or(start);
            if end < start {
                return "null".to_string();
            }
            let path = Path::new(book_dir).join("source.txt");
            let Ok(mut file) = File::open(&path) else {
                return "null".to_string();
            };
            if file.seek(SeekFrom::Start(start)).is_err() {
                return "null".to_string();
            }
            let mut bytes = vec![0u8; (end - start) as usize];
            if file.read_exact(&mut bytes).is_err() {
                return "null".to_string();
            }
            txt_chapter_html_slice(&bytes, meta.encoding.as_deref())
        }
        _ => return "null".to_string(),
    };
    if html.is_empty() {
        return "null".to_string();
    }
    quire_layout::api::extract_search_text(&html, &meta.format, &chapter.title)
}

pub fn extract_search_text(html: String, format: String, title: String) -> String {
    quire_layout::api::extract_search_text(&html, &format, &title)
}

fn copy_and_hash(src: &Path, dest: &Path) -> Result<String, String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
    }
    let mut input = File::open(src).map_err(|error| format!("{}: {error}", src.display()))?;
    let mut output = File::create(dest).map_err(|error| format!("{}: {error}", dest.display()))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = input.read(&mut buffer).map_err(|error| format!("{}: {error}", src.display()))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
        output.write_all(&buffer[..read]).map_err(|error| format!("{}: {error}", dest.display()))?;
    }
    output.flush().map_err(|error| format!("{}: {error}", dest.display()))?;
    Ok(hex(&hasher.finalize()))
}

fn write_and_hash(data: &[u8], dest: &Path) -> Result<String, String> {
    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent).map_err(|error| format!("{}: {error}", parent.display()))?;
    }
    let mut output = File::create(dest).map_err(|error| format!("{}: {error}", dest.display()))?;
    let mut hasher = Sha256::new();
    hasher.update(data);
    output.write_all(data).map_err(|error| format!("{}: {error}", dest.display()))?;
    output.flush().map_err(|error| format!("{}: {error}", dest.display()))?;
    Ok(hex(&hasher.finalize()))
}

fn hash_bytes(data: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data);
    hex(&hasher.finalize())
}

fn hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn sha256_file(path: String) -> Result<String, String> {
    let mut file = File::open(&path).map_err(|error| format!("{path}: {error}"))?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| format!("{path}: {error}"))?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    Ok(hex(&hasher.finalize()))
}

pub fn write_text(path: String, text: String) -> Result<(), String> {
    ensure_parent(&path)?;
    let result = fs::write(&path, text.as_bytes()).map_err(|error| format!("{path}: {error}"));
    if Path::new(&path).file_name().and_then(|name| name.to_str()) == Some("meta.json") {
        if let Some(parent) = Path::new(&path).parent() {
            if let Some(dir) = parent.to_str() {
                clear_meta_cache(dir);
            }
        }
    }
    result
}

pub fn write_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
    ensure_parent(&path)?;
    fs::write(&path, data).map_err(|error| format!("{path}: {error}"))
}

pub fn append_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
    ensure_parent(&path)?;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|error| format!("{path}: {error}"))?;
    file.write_all(&data).map_err(|error| format!("{path}: {error}"))
}

pub fn read_text_file(path: String) -> Result<String, String> {
    fs::read_to_string(&path).map_err(|error| format!("{path}: {error}"))
}

pub fn read_bytes_file(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|error| format!("{path}: {error}"))
}

pub fn copy_file(src: String, dest: String) -> Result<(), String> {
    ensure_parent(&dest)?;
    fs::copy(&src, &dest).map_err(|error| format!("{src}: {error}"))?;
    Ok(())
}

pub fn remove_file(path: String) {
    let _ = fs::remove_file(&path);
}

pub fn remove_dir(path: String) {
    clear_book_cache(&path);
    let _ = fs::remove_dir_all(&path);
}

fn ensure_parent(path: &str) -> Result<(), String> {
    if let Some(parent) = Path::new(path).parent() {
        fs::create_dir_all(parent).map_err(|error| format!("{path}: {error}"))?;
    }
    Ok(())
}

fn thumb_extension(mime: &str) -> &'static str {
    match mime.to_ascii_lowercase().as_str() {
        "image/png" => "png",
        "image/svg+xml" => "svg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        "image/bmp" => "bmp",
        "image/avif" => "avif",
        _ => "jpg",
    }
}

pub fn thumb_path(base: &str, mime: &str) -> String {
    format!("{base}.{}", thumb_extension(mime))
}

fn save_thumb_encoded(base: &str, mime: &str, bytes: &[u8]) -> Result<String, String> {
    let lower = mime.to_ascii_lowercase();
    let chosen = if lower.starts_with("image/") {
        lower
    } else {
        "image/jpeg".to_string()
    };
    let dest = thumb_path(base, &chosen);
    ensure_parent(&dest)?;
    fs::write(&dest, bytes).map_err(|error| format!("{dest}: {error}"))?;
    Ok(chosen)
}

pub fn save_cover_thumb(base: String, mime: String, bytes: Vec<u8>) -> Result<String, String> {
    save_thumb_encoded(&base, &mime, &bytes)
}

fn source_path_for(book_dir: &str, format: &str) -> PathBuf {
    Path::new(book_dir).join(if format == "epub" { "source.epub" } else { "source.txt" })
}

fn original_cover(book_dir: &str, meta: &Meta) -> Option<(String, Vec<u8>)> {
    if source_kind(book_dir, meta) != "epub" {
        return None;
    }
    let cover = meta.cover.as_ref()?;
    let image = meta.image_by_key(&cover.key)?;
    let path = image.path.as_deref().or(cover.path.as_deref())?;
    let source = source_path_for(book_dir, "epub");
    let mut archive = ZipSource::open(&source, None).ok()?;
    let bytes = archive.read(path)?;
    Some((cover.mime.clone(), bytes))
}

pub fn refresh_cover_thumb(book_dir: String, thumb_base: String) -> Result<String, String> {
    let meta = read_meta(&book_dir)?;
    let (mime, bytes) = original_cover(&book_dir, &meta).ok_or_else(|| "这本书没有封面".to_string())?;
    save_thumb_encoded(&thumb_base, &mime, &bytes)
}

pub fn read_cover(book_dir: String, thumb_base: String) -> Result<String, String> {
    let meta = read_meta(&book_dir)?;
    if let Some(cover) = meta.cover.as_ref() {
        let path = thumb_path(&thumb_base, &cover.mime);
        if let Ok(bytes) = fs::read(&path) {
            return Ok(serde_json::json!({
                "mime": cover.mime,
                "dataUrl": data_url(&cover.mime, &bytes),
            })
            .to_string());
        }
        if let Some((mime, bytes)) = original_cover(&book_dir, &meta) {
            return Ok(serde_json::json!({
                "mime": mime,
                "dataUrl": data_url(&mime, &bytes),
            })
            .to_string());
        }
    }
    Err("这本书没有封面".to_string())
}

fn import_name(name: &str) -> Result<(&'static str, String), String> {
    let lower = name.to_ascii_lowercase();
    let format = if lower.ends_with(".epub") {
        "epub"
    } else if lower.ends_with(".txt") {
        "txt"
    } else {
        return Err("只支持 EPUB 和 TXT 文件".to_string());
    };
    let file = name.rsplit(|c| c == '/' || c == '\\').next().unwrap_or(name);
    let stem = match file.rfind('.') {
        Some(dot) if dot > 0 => &file[..dot],
        _ => file,
    };
    let trimmed = stem.trim();
    let title = if trimmed.is_empty() {
        "未命名".to_string()
    } else {
        trimmed.to_string()
    };
    Ok((format, title))
}

fn finish_import(
    book_dir: &str,
    source_dest: &Path,
    format: &str,
    fallback_title: &str,
    hash: String,
    txt_bytes: Option<&[u8]>,
    title: Option<String>,
    author: Option<String>,
    thumb_base: &str,
) -> Result<String, String> {
    let (mut meta, cover_image) = match format {
        "epub" => {
            let mut archive = ZipSource::open(source_dest, None)?;
            parse_epub(&mut archive, fallback_title)?
        }
        "txt" => {
            if let Some(bytes) = txt_bytes {
                (parse_txt(bytes, fallback_title)?, None)
            } else {
                let bytes = fs::read(source_dest).map_err(|error| format!("{}: {error}", source_dest.display()))?;
                (parse_txt(&bytes, fallback_title)?, None)
            }
        }
        _ => return Err("只支持 EPUB 和 TXT 文件".to_string()),
    };
    if meta.title.trim().is_empty() {
        meta.title = fallback_title.to_string();
    }
    if let Some(title) = title {
        let trimmed = title.trim();
        if !trimmed.is_empty() {
            meta.title = trimmed.to_string();
        }
    }
    if let Some(author) = author {
        meta.author = author.trim().to_string();
    }
    meta.source_hash = Some(hash.clone());
    meta.content_hash = Some(hash);

    if meta.cover.is_some() {
        let image = cover_image.or_else(|| original_cover(book_dir, &meta));
        if let Some((mime, bytes)) = image {
            if let Ok(chosen) = save_thumb_encoded(thumb_base, &mime, &bytes) {
                if let Some(cover) = meta.cover.as_mut() {
                    cover.mime = chosen;
                }
            }
        }
    }
    write_meta(book_dir, &meta)?;
    let cover = meta
        .cover
        .as_ref()
        .map(|cover| serde_json::json!({ "key": cover.key, "mime": cover.mime }));
    serde_json::to_string(&serde_json::json!({
        "title": &meta.title,
        "author": &meta.author,
        "format": &meta.format,
        "chapters": meta.chapters.len(),
        "sourceHash": meta.source_hash.as_deref(),
        "contentHash": meta.content_hash.as_deref(),
        "cover": cover,
    }))
    .map_err(|error| error.to_string())
}

fn import_book_inner(
    book_dir: String,
    source_path: String,
    name: String,
    title: Option<String>,
    author: Option<String>,
    thumb_base: String,
) -> Result<String, String> {
    let (format, fallback_title) = import_name(&name)?;
    clear_book_cache(&book_dir);
    fs::create_dir_all(&book_dir).map_err(|error| format!("{book_dir}: {error}"))?;
    let source_dest = source_path_for(&book_dir, format);
    let source = Path::new(&source_path);
    let (hash, txt_bytes) = if source == source_dest.as_path() {
        if format == "txt" {
            let bytes = fs::read(source).map_err(|error| format!("{}: {error}", source.display()))?;
            let hash = hash_bytes(&bytes);
            (hash, Some(bytes))
        } else {
            (sha256_file(source_path.clone())?, None)
        }
    } else if format == "txt" {
        let bytes = fs::read(source).map_err(|error| format!("{}: {error}", source.display()))?;
        let hash = write_and_hash(&bytes, &source_dest)?;
        (hash, Some(bytes))
    } else {
        (copy_and_hash(source, &source_dest)?, None)
    };
    finish_import(
        &book_dir,
        &source_dest,
        format,
        &fallback_title,
        hash,
        txt_bytes.as_deref(),
        title,
        author,
        &thumb_base,
    )
}

fn import_book_bytes_inner(
    book_dir: String,
    data: Vec<u8>,
    name: String,
    title: Option<String>,
    author: Option<String>,
    thumb_base: String,
) -> Result<String, String> {
    let (format, fallback_title) = import_name(&name)?;
    clear_book_cache(&book_dir);
    fs::create_dir_all(&book_dir).map_err(|error| format!("{book_dir}: {error}"))?;
    let source_dest = source_path_for(&book_dir, format);
    let hash = write_and_hash(&data, &source_dest)?;
    let txt_bytes = if format == "txt" { Some(data.as_slice()) } else { None };
    finish_import(
        &book_dir,
        &source_dest,
        format,
        &fallback_title,
        hash,
        txt_bytes,
        title,
        author,
        &thumb_base,
    )
}

pub async fn import_book(
    book_dir: String,
    source_path: String,
    name: String,
    title: Option<String>,
    author: Option<String>,
    thumb_base: String,
) -> Result<String, String> {
    blocking(move || import_book_inner(book_dir, source_path, name, title, author, thumb_base))
        .await
        .map_err(|error| format!("导入任务失败: {error}"))?
}

pub async fn import_book_bytes(
    book_dir: String,
    data: Vec<u8>,
    name: String,
    title: Option<String>,
    author: Option<String>,
    thumb_base: String,
) -> Result<String, String> {
    blocking(move || import_book_bytes_inner(book_dir, data, name, title, author, thumb_base))
        .await
        .map_err(|error| format!("导入任务失败: {error}"))?
}

pub fn pack_book_js(meta_json: String, source: Vec<u8>) -> Vec<u8> {
    pack_book(&meta_json, &source)
}

pub fn unpack_meta_js(blob: Vec<u8>) -> Result<String, String> {
    unpack_book(&blob).map(|(meta, _)| meta)
}

pub fn unpack_source_js(blob: Vec<u8>) -> Result<Vec<u8>, String> {
    unpack_book(&blob).map(|(_, source)| source)
}

pub fn export_book(book_dir: String) -> Result<Vec<u8>, String> {
    let meta_path = Path::new(&book_dir).join("meta.json");
    let meta_json = fs::read_to_string(&meta_path).map_err(|error| format!("{}: {error}", meta_path.display()))?;
    let meta: Meta = serde_json::from_str(&meta_json).map_err(|error| error.to_string())?;
    let source_path = source_path_for(&book_dir, source_kind(&book_dir, &meta));
    let source = fs::read(&source_path).unwrap_or_default();
    Ok(pack_book(&meta_json, &source))
}

pub fn restore_book(book_dir: String, blob: Vec<u8>) -> Result<String, String> {
    let (meta_json, source) = unpack_book(&blob)?;
    let meta: Meta = serde_json::from_str(&meta_json).map_err(|_| "云端文件读不出来".to_string())?;
    clear_book_cache(&book_dir);
    fs::create_dir_all(&book_dir).map_err(|error| format!("{book_dir}: {error}"))?;
    write_meta(&book_dir, &meta)?;
    if !source.is_empty() {
        let kind = if source.starts_with(b"PK\x03\x04") || meta.format == "epub" {
            "epub"
        } else {
            "txt"
        };
        let dest = source_path_for(&book_dir, kind);
        fs::write(&dest, &source).map_err(|error| format!("{}: {error}", dest.display()))?;
    }
    Ok(meta_json)
}

pub fn read_font(book_dir: String, key: String) -> Result<Vec<u8>, String> {
    let meta = read_meta(&book_dir)?;
    let font = meta.font_by_key(&key).ok_or_else(|| "字体不存在".to_string())?;
    let path = font.path.clone().ok_or_else(|| "字体没有源条目".to_string())?;
    let source = source_path_for(&book_dir, source_kind(&book_dir, &meta));
    with_zip_source(&book_dir, &source, |archive| archive.read(&path))?
        .ok_or_else(|| "字体条目读不出来".to_string())
}

pub fn normalize_search_html(html: String, _chapter_src: String, _meta_json: String) -> Result<String, String> {
    Ok(crate::epub::normalize_chapter_html(&html))
}
