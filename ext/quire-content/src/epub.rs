use std::collections::{HashMap, HashSet};
use std::sync::{Arc, LazyLock};

use regex::Regex;

use crate::html::{
    attr, chapter_has_content, data_url, decode_component, first_heading, font_key,
    font_mime_of, html_to_text, image_dimensions, image_key, mime_of, replace_attr_value, resolve_href, resolve_path,
    strip_chapter_head, strip_fragment, svg_dimensions,
};
use crate::meta::{ChapterInfo, CoverInfo, FontInfo, ImageInfo, Meta, TocEntry};

pub trait Archive {
    fn names(&self) -> Vec<String>;
    fn read(&mut self, name: &str) -> Option<Vec<u8>>;
    fn read_prefix(&mut self, name: &str, limit: usize) -> Option<Vec<u8>> {
        self.read(name).map(|mut bytes| {
            bytes.truncate(limit);
            bytes
        })
    }
    fn has_nonempty(&mut self, name: &str) -> bool {
        self.read(name).map(|bytes| !bytes.is_empty()).unwrap_or(false)
    }
    fn cached_index(&self) -> Option<Arc<ArchiveIndex>> {
        None
    }
}

pub struct MapArchive {
    entries: HashMap<String, Vec<u8>>,
}

impl MapArchive {
    pub fn new(entries: HashMap<String, Vec<u8>>) -> Self {
        Self { entries }
    }
}

impl Archive for MapArchive {
    fn names(&self) -> Vec<String> {
        self.entries.keys().cloned().collect()
    }

    fn read(&mut self, name: &str) -> Option<Vec<u8>> {
        self.entries.get(name).cloned()
    }
}

pub(crate) struct ArchiveIndex {
    pub(crate) all: Vec<String>,
    exact: HashMap<String, String>,
    lower: HashMap<String, String>,
}

impl ArchiveIndex {
    pub(crate) fn new(names: Vec<String>) -> Self {
        let mut exact = HashMap::new();
        let mut lower = HashMap::new();
        for raw in &names {
            let clean = raw.trim_start_matches("./").trim_start_matches('/').to_string();
            exact.insert(clean.clone(), raw.clone());
            lower.insert(clean.to_lowercase(), raw.clone());
        }
        Self { all: names, exact, lower }
    }

    fn find(&self, name: &str) -> Option<String> {
        let clean = name.trim_start_matches("./").trim_start_matches('/');
        if let Some(found) = self.exact.get(clean).or_else(|| self.exact.get(name)) {
            return Some(found.clone());
        }
        let decoded = decode_component(clean);
        if let Some(found) = self.exact.get(&decoded) {
            return Some(found.clone());
        }
        self.lower.get(&decoded.to_lowercase()).cloned()
    }
}

fn read_text(archive: &mut dyn Archive, index: &ArchiveIndex, name: &str) -> Option<String> {
    let actual = index.find(name)?;
    let bytes = archive.read(&actual)?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn read_bytes(archive: &mut dyn Archive, index: &ArchiveIndex, name: &str) -> Option<Vec<u8>> {
    let actual = index.find(name)?;
    archive.read(&actual)
}

fn read_bytes_prefix(
    archive: &mut dyn Archive,
    index: &ArchiveIndex,
    name: &str,
    limit: usize,
) -> Option<Vec<u8>> {
    let actual = index.find(name)?;
    archive.read_prefix(&actual, limit)
}

fn has_nonempty(archive: &mut dyn Archive, index: &ArchiveIndex, name: &str) -> bool {
    let Some(actual) = index.find(name) else {
        return false;
    };
    archive.has_nonempty(&actual)
}

const IMAGE_HEAD_LIMIT: usize = 64 * 1024;

#[derive(Clone, Debug)]
struct ManifestItem {
    id: String,
    href: String,
    path: String,
    media_type: String,
    properties: String,
}

struct ParsedPackage {
    opf: String,
    title: String,
    author: String,
    manifest: Vec<ManifestItem>,
    spine: Vec<ManifestItem>,
    raw_toc: Vec<(String, String)>,
}

fn find_item(manifest: &[ManifestItem], id: &str) -> Option<ManifestItem> {
    manifest.iter().find(|item| item.id == id).cloned()
}

static ROOTFILE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<rootfile\b[^>]*>").unwrap());

fn find_opf(archive: &mut dyn Archive, index: &ArchiveIndex) -> Result<String, String> {
    let container = index
        .all
        .iter()
        .find(|name| name.eq_ignore_ascii_case("META-INF/container.xml"))
        .cloned();
    if let Some(name) = container {
        if let Some(text) = read_text(archive, index, &name) {
            if let Some(m) = ROOTFILE_RE.find(&text) {
                if let Some(full_path) = attr(m.as_str(), "full-path") {
                    let path = resolve_path("", &full_path);
                    if index.find(&path).is_some() {
                        return Ok(path);
                    }
                }
            }
        }
    }
    if let Some(candidate) = index
        .all
        .iter()
        .find(|name| name.to_lowercase().ends_with(".opf"))
        .cloned()
    {
        return Ok(candidate);
    }
    Err("EPUB 里找不到内容清单（.opf）".to_string())
}

fn text_of(xml: &str, re: &Regex) -> String {
    if let Some(caps) = re.captures(xml) {
        let raw = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        return html_to_text(raw)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
    }
    String::new()
}

fn is_html(media_type: &str, path: &str) -> bool {
    let kind = media_type.to_lowercase();
    if kind == "application/xhtml+xml" || kind == "text/html" {
        return true;
    }
    if !kind.is_empty() {
        return false;
    }
    let lower = path.to_lowercase();
    lower.ends_with(".xhtml") || lower.ends_with(".html") || lower.ends_with(".htm")
}

fn is_image(media_type: &str, path: &str) -> bool {
    media_type.to_lowercase().starts_with("image/") || mime_of(path).is_some()
}

fn read_epub_package(
    archive: &mut dyn Archive,
    index: &ArchiveIndex,
    fallback_title: &str,
) -> Result<ParsedPackage, String> {
    let opf_path = find_opf(archive, index)?;
    let opf = read_text(archive, index, &opf_path).ok_or_else(|| "EPUB 的内容清单（.opf）读不出来".to_string())?;
    static TITLE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<dc:title\b[^>]*>(.*?)</dc:title>").unwrap());
    static CREATOR_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<dc:creator\b[^>]*>(.*?)</dc:creator>").unwrap());
    let mut title = text_of(&opf, &TITLE_RE);
    if title.is_empty() {
        title = fallback_title.to_string();
    }
    let author = text_of(&opf, &CREATOR_RE);

    let mut manifest = Vec::new();
    static ITEM_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<item\b[^>]*>").unwrap());
    static SPINE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<spine\b[^>]*>").unwrap());
    static ITEMREF_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<itemref\b[^>]*>").unwrap());
    for m in ITEM_RE.find_iter(&opf) {
        let tag = m.as_str();
        let id = attr(tag, "id");
        let href = attr(tag, "href");
        let (Some(id), Some(href)) = (id, href) else {
            continue;
        };
        manifest.push(ManifestItem {
            id,
            href: href.clone(),
            path: resolve_path(&opf_path, &href),
            media_type: attr(tag, "media-type").unwrap_or_default(),
            properties: attr(tag, "properties").unwrap_or_default(),
        });
    }

    let spine_toc_id = SPINE_RE
        .find(&opf)
        .and_then(|m| attr(m.as_str(), "toc"));
    let manifest_by_id: HashMap<&str, usize> = manifest
        .iter()
        .enumerate()
        .map(|(index, item)| (item.id.as_str(), index))
        .collect();
    let mut spine = Vec::new();
    for m in ITEMREF_RE.find_iter(&opf) {
        let tag = m.as_str();
        let Some(idref) = attr(tag, "idref") else {
            continue;
        };
        if attr(tag, "linear").map(|value| value.eq_ignore_ascii_case("no")).unwrap_or(false) {
            continue;
        }
        if let Some(&index) = manifest_by_id.get(idref.as_str()) {
            spine.push(manifest[index].clone());
        }
    }
    if spine.is_empty() {
        spine = manifest
            .iter()
            .filter(|item| is_html(&item.media_type, &item.path))
            .cloned()
            .collect();
    }
    if spine.is_empty() {
        return Err("EPUB 里没有可读的章节".to_string());
    }

    let raw_toc = read_toc(archive, index, &manifest, spine_toc_id.as_deref());
    Ok(ParsedPackage {
        opf,
        title,
        author,
        manifest,
        spine,
        raw_toc,
    })
}

fn read_toc(
    archive: &mut dyn Archive,
    index: &ArchiveIndex,
    manifest: &[ManifestItem],
    spine_toc_id: Option<&str>,
) -> Vec<(String, String)> {
    if let Some(nav) = manifest
        .iter()
        .find(|item| item.properties.split_whitespace().any(|p| p == "nav"))
    {
        let pairs = read_nav(archive, index, nav);
        if !pairs.is_empty() {
            return pairs;
        }
    }
    let ncx = spine_toc_id
        .and_then(|id| find_item(manifest, id))
        .or_else(|| {
            manifest
                .iter()
                .find(|item| item.media_type.eq_ignore_ascii_case("application/x-dtbncx+xml"))
                .cloned()
        })
        .or_else(|| {
            manifest
                .iter()
                .find(|item| item.path.to_lowercase().ends_with(".ncx"))
                .cloned()
        });
    if let Some(ncx) = ncx {
        let pairs = read_ncx(archive, index, &ncx);
        if !pairs.is_empty() {
            return pairs;
        }
    }
    Vec::new()
}

fn read_nav(archive: &mut dyn Archive, index: &ArchiveIndex, item: &ManifestItem) -> Vec<(String, String)> {
    let Some(doc) = read_text(archive, index, &item.path) else {
        return Vec::new();
    };
    static NAV_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<nav\b[^>]*>.*?</nav\s*>").unwrap());
    static NAV_TOC_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?is)epub:type\s*=\s*["'][^"']*\btoc\b"#).unwrap());
    static LINK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<a\b[^>]*>.*?</a\s*>").unwrap());
    let navs: Vec<&str> = NAV_RE.find_iter(&doc).map(|m| m.as_str()).collect();
    let chosen = navs
        .iter()
        .find(|nav| NAV_TOC_RE.is_match(nav))
        .copied()
        .or_else(|| navs.first().copied())
        .unwrap_or(&doc);
    let mut out = Vec::new();
    for m in LINK_RE.find_iter(chosen) {
        let tag = m.as_str();
        let Some(href) = attr(tag, "href") else {
            continue;
        };
        let title = html_to_text(tag);
        if title.is_empty() {
            continue;
        }
        out.push((title, resolve_href(&item.path, &href)));
    }
    out
}

fn read_ncx(archive: &mut dyn Archive, index: &ArchiveIndex, item: &ManifestItem) -> Vec<(String, String)> {
    let Some(doc) = read_text(archive, index, &item.path) else {
        return Vec::new();
    };
    static MAP_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<navMap\b[^>]*>(.*?)</navMap\s*>").unwrap());
    static ENTRY_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<text\b[^>]*>(.*?)</text\s*>|<content\b[^>]*>").unwrap());
    let map = MAP_RE
        .captures(&doc)
        .and_then(|caps| caps.get(1))
        .map(|m| m.as_str())
        .unwrap_or(&doc);
    let mut out = Vec::new();
    let mut pending: Option<String> = None;
    for caps in ENTRY_RE.captures_iter(map) {
        let whole = caps.get(0).unwrap().as_str();
        if let Some(text) = caps.get(1) {
            let title = html_to_text(text.as_str());
            pending = (!title.is_empty()).then_some(title);
        } else if let Some(src) = attr(whole, "src") {
            if let Some(title) = pending.take() {
                out.push((title, resolve_href(&item.path, &src)));
            }
        }
    }
    out
}

fn media_matches_default(media: Option<&str>) -> bool {
    let text = media.unwrap_or("").trim().to_lowercase();
    if text.is_empty() {
        return true;
    }
    let clauses: Vec<&str> = text.split(',').map(str::trim).filter(|c| !c.is_empty()).collect();
    if clauses.is_empty() {
        return true;
    }
    clauses.into_iter().any(|clause| {
        let (negated, body) = match clause.strip_prefix("not ") {
            Some(rest) => (true, rest.trim()),
            None => (false, clause),
        };
        let has_print = body.split_whitespace().any(|w| w == "print");
        let has_screen = body.split_whitespace().any(|w| w == "screen" || w == "all");
        let has_speech = body.split_whitespace().any(|w| w == "speech");
        let only_print = has_print && !has_screen;
        let only_speech = has_speech && !has_screen && !has_print;
        if only_print || only_speech { negated } else { true }
    })
}

fn unquote_css(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn css_imports(css: &str) -> Vec<String> {
    static IMPORT_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^)\s;]+))\s*\)?([^;]*);?"#).unwrap()
    });
    let mut out = Vec::new();
    for caps in IMPORT_RE.captures_iter(css) {
        let href = unquote_css(
            caps.get(1)
                .or_else(|| caps.get(2))
                .or_else(|| caps.get(3))
                .map(|m| m.as_str())
                .unwrap_or(""),
        );
        let media = caps.get(4).map(|m| m.as_str()).unwrap_or("");
        if !href.is_empty() && media_matches_default(Some(media)) {
            out.push(href);
        }
    }
    out
}

#[derive(Clone)]
struct FontFace {
    family: String,
    srcs: Vec<(String, Option<String>)>,
    weight: String,
    style: String,
}

fn parse_font_faces(css: &str) -> Vec<FontFace> {
    static FACE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)@font-face\s*\{([^}]*)\}").unwrap());
    static SRC_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?i)url\(\s*([^)]+?)\s*\)(?:\s*format\(\s*["']?([^"')]+)["']?\s*\))?"#).unwrap()
    });
    let mut out = Vec::new();
    for caps in FACE_RE.captures_iter(css) {
        let body = caps.get(1).map(|m| m.as_str()).unwrap_or("");
        let decl = |name: &str| -> String {
            body.split(';')
                .filter_map(|part| part.split_once(':'))
                .find(|(key, _)| key.trim().eq_ignore_ascii_case(name))
                .map(|(_, value)| value.trim().to_string())
                .unwrap_or_default()
        };
        let family = unquote_css(decl("font-family").trim_matches(|c| c == '"' || c == '\''));
        if family.is_empty() {
            continue;
        }
        let src_text = decl("src");
        let mut srcs = Vec::new();
        for source in SRC_RE.captures_iter(&src_text) {
            let url = unquote_css(source.get(1).map(|m| m.as_str()).unwrap_or(""));
            if !url.is_empty() && !url.starts_with("data:") {
                srcs.push((url, source.get(2).map(|m| m.as_str().to_lowercase())));
            }
        }
        out.push(FontFace {
            family,
            srcs,
            weight: {
                let value = decl("font-weight");
                if value.is_empty() { "normal".to_string() } else { value }
            },
            style: {
                let value = decl("font-style");
                if value.is_empty() { "normal".to_string() } else { value }
            },
        });
    }
    out
}

#[derive(Clone, Debug)]
enum StyleSource {
    Inline(String),
    Link(String),
}

fn chapter_style_sources(raw: &str) -> Vec<StyleSource> {
    static SOURCE_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?is)<style\b([^>]*)>(.*?)</style\s*>|<link\b([^>]*?)/?>").unwrap());
    let mut out = Vec::new();
    for caps in SOURCE_RE.captures_iter(raw) {
        if let Some(text) = caps.get(2) {
            let open = format!("<style {}>", caps.get(1).map(|m| m.as_str()).unwrap_or(""));
            let media = attr(&open, "media");
            if !media_matches_default(media.as_deref()) {
                continue;
            }
            let content = text
                .as_str()
                .replace("<![CDATA[", "")
                .replace("]]>", "");
            if !content.is_empty() {
                out.push(StyleSource::Inline(content));
            }
            continue;
        }
        let open = format!("<link {}>", caps.get(3).map(|m| m.as_str()).unwrap_or(""));
        let rel = attr(&open, "rel").unwrap_or_default().to_lowercase();
        let href = attr(&open, "href");
        let media = attr(&open, "media");
        if rel.split_whitespace().any(|r| r == "stylesheet")
            && href.is_some()
            && media_matches_default(media.as_deref())
        {
            out.push(StyleSource::Link(href.unwrap()));
        }
    }
    out
}

fn collect_chapter_fonts(
    archive: &mut dyn Archive,
    index: &ArchiveIndex,
    meta_fonts: &mut Vec<FontInfo>,
    chapter_path: &str,
    raw: &str,
    css_cache: &mut HashMap<String, Option<String>>,
    seen: &mut HashSet<String>,
    font_paths: &mut HashSet<String>,
) {
    fn collect(
        css: &str,
        base: &str,
        depth: usize,
        archive: &mut dyn Archive,
        index: &ArchiveIndex,
        seen: &mut HashSet<String>,
        css_cache: &mut HashMap<String, Option<String>>,
        meta_fonts: &mut Vec<FontInfo>,
        font_paths: &mut HashSet<String>,
    ) {
        if depth > 8 {
            return;
        }
        for href in css_imports(css) {
            let path = resolve_path(base, &href);
            if !seen.insert(path.clone()) {
                continue;
            }
            let imported = if let Some(cached) = css_cache.get(&path) {
                cached.clone()
            } else {
                let text = read_text(archive, index, &path);
                css_cache.insert(path.clone(), text.clone());
                text
            };
            if let Some(imported) = imported {
                collect(
                    &imported,
                    &path,
                    depth + 1,
                    archive,
                    index,
                    seen,
                    css_cache,
                    meta_fonts,
                    font_paths,
                );
            }
        }
        for face in parse_font_faces(css) {
            for (url, format) in face.srcs {
                let path = resolve_path(base, &url);
                if font_paths.contains(&path) {
                    break;
                }
                let Some(mime) = font_mime_of(&path, format.as_deref()) else {
                    continue;
                };
                if has_nonempty(archive, index, &path) {
                    font_paths.insert(path.clone());
                    let key = font_key(&path);
                    if !meta_fonts.iter().any(|f| f.key == key) {
                        meta_fonts.push(FontInfo {
                            key,
                            mime: mime.to_string(),
                            family: face.family.clone(),
                            weight: face.weight.clone(),
                            style: face.style.clone(),
                            path: Some(path.clone()),
                        });
                    }
                    break;
                }
            }
        }
    }

    for source in chapter_style_sources(raw) {
        match source {
            StyleSource::Inline(text) => {
                collect(
                    &text,
                    chapter_path,
                    0,
                    archive,
                    index,
                    seen,
                    css_cache,
                    meta_fonts,
                    font_paths,
                );
            }
            StyleSource::Link(href) => {
                let path = resolve_path(chapter_path, &href);
                if !seen.insert(path.clone()) {
                    continue;
                }
                let css = if let Some(cached) = css_cache.get(&path) {
                    cached.clone()
                } else {
                    let text = read_text(archive, index, &path);
                    css_cache.insert(path.clone(), text.clone());
                    text
                };
                if let Some(css) = css {
                    collect(
                        &css,
                        &path,
                        0,
                        archive,
                        index,
                        seen,
                        css_cache,
                        meta_fonts,
                        font_paths,
                    );
                }
            }
        }
    }
}
fn chapter_image_sources(raw: &str, chapter_path: &str) -> Vec<(String, Option<String>)> {
    static IMG_TAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<(?:img|image)\b[^>]*>").unwrap());
    if !IMG_TAG_RE.is_match(raw) {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for m in IMG_TAG_RE.find_iter(raw) {
        let tag = m.as_str();
        let src = if tag.len() >= 4 && tag[..4].eq_ignore_ascii_case("<img") {
            attr(tag, "src")
        } else {
            attr(tag, "xlink:href").or_else(|| attr(tag, "href"))
        };
        let Some(src) = src else { continue };
        if src.starts_with("data:") {
            continue;
        }
        let path = resolve_path(chapter_path, &src);
        if !seen.insert(path.clone()) {
            continue;
        }
        out.push((path.clone(), mime_of(&path).map(str::to_string)));
    }
    out
}

fn cover_item(opf: &str, manifest: &[ManifestItem]) -> Option<ManifestItem> {
    static COVER_META_RE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"(?is)<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*>"#).unwrap());
    let meta_id = COVER_META_RE
        .find(opf)
        .and_then(|m| attr(m.as_str(), "content"));
    let by_meta = meta_id
        .as_deref()
        .and_then(|id| find_item(manifest, id))
        .filter(|item| is_image(&item.media_type, &item.path));
    if by_meta.is_some() {
        return by_meta;
    }
    let candidates: Vec<&ManifestItem> = manifest
        .iter()
        .filter(|item| is_image(&item.media_type, &item.path))
        .collect();
    if let Some(item) = candidates
        .iter()
        .find(|item| item.properties.split_whitespace().any(|p| p == "cover-image"))
    {
        return Some((*item).clone());
    }
    if let Some(item) = candidates.iter().find(|item| {
        item.id.eq_ignore_ascii_case("cover") || item.id.eq_ignore_ascii_case("cover-image")
    }) {
        return Some((*item).clone());
    }
    static COVER_PATH_RE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(^|/)cover\.(jpe?g|png|gif|webp|bmp)$").unwrap()
    });
    if let Some(item) = candidates.iter().find(|item| COVER_PATH_RE.is_match(&item.path)) {
        return Some((*item).clone());
    }
    None
}

pub fn parse_epub(
    archive: &mut dyn Archive,
    fallback_title: &str,
) -> Result<(Meta, Option<(String, Vec<u8>)>), String> {
    let names = archive.names();
    let index = ArchiveIndex::new(names);
    let parsed = read_epub_package(archive, &index, fallback_title)?;
    let mut titles_by_path: HashMap<String, String> = HashMap::new();
    for (title, href) in &parsed.raw_toc {
        titles_by_path
            .entry(strip_fragment(href).to_string())
            .or_insert_with(|| title.clone());
    }

    let mut images: Vec<ImageInfo> = Vec::new();
    let mut image_paths: HashMap<String, String> = HashMap::new();
    let mut fonts: Vec<FontInfo> = Vec::new();
    let mut cover: Option<CoverInfo> = None;
    let mut cover_image: Option<(String, Vec<u8>)> = None;

    if let Some(item) = cover_item(&parsed.opf, &parsed.manifest) {
        let mime = mime_of(&item.path)
            .map(str::to_string)
            .unwrap_or_else(|| item.media_type.clone());
        if mime.starts_with("image/") {
            if let Some(bytes) = read_bytes(archive, &index, &item.path) {
                if !bytes.is_empty() {
                    let key = image_key(&item.path);
                    let dims = image_dimensions(&bytes, &mime);
                    if !images.iter().any(|img| img.key == key) {
                        images.push(ImageInfo {
                            key: key.clone(),
                            mime: mime.clone(),
                            width: dims.map(|d| d.0),
                            height: dims.map(|d| d.1),
                            path: Some(item.path.clone()),
                        });
                    }
                    image_paths.insert(item.path.clone(), key.clone());
                    cover = Some(CoverInfo {
                        key,
                        mime: mime.clone(),
                        path: Some(item.path.clone()),
                    });
                    cover_image = Some((mime, bytes));
                }
            }
        }
    }

    let mut chapters: Vec<ChapterInfo> = Vec::new();
    let mut index_by_path: HashMap<String, u32> = HashMap::new();
    let mut css_cache: HashMap<String, Option<String>> = HashMap::new();
    let mut seen_css: HashSet<String> = HashSet::new();
    let mut font_paths: HashSet<String> = HashSet::new();

    for item in &parsed.spine {
        let Some(raw) = read_text(archive, &index, &item.path) else {
            continue;
        };
        collect_chapter_fonts(
            archive,
            &index,
            &mut fonts,
            &item.path,
            &raw,
            &mut css_cache,
            &mut seen_css,
            &mut font_paths,
        );
        let cleaned = strip_chapter_head(&raw);
        if !chapter_has_content(&cleaned) {
            continue;
        }
        for (path, mime) in chapter_image_sources(&raw, &item.path) {
            if image_paths.contains_key(&path) {
                continue;
            }
            let Some(mime) = mime else {
                image_paths.insert(path, String::new());
                continue;
            };
            let Some(head) = read_bytes_prefix(archive, &index, &path, IMAGE_HEAD_LIMIT) else {
                image_paths.insert(path, String::new());
                continue;
            };
            if head.is_empty() {
                image_paths.insert(path, String::new());
                continue;
            }
            let key = image_key(&path);
            let dims = image_dimensions(&head, &mime).or_else(|| {
                if mime.eq_ignore_ascii_case("image/jpeg")
                    || mime.eq_ignore_ascii_case("image/svg+xml")
                {
                    read_bytes(archive, &index, &path).and_then(|bytes| image_dimensions(&bytes, &mime))
                } else {
                    None
                }
            });
            images.push(ImageInfo {
                key: key.clone(),
                mime,
                width: dims.map(|d| d.0),
                height: dims.map(|d| d.1),
                path: Some(path.clone()),
            });
            image_paths.insert(path, key);
        }
        let chapter_index = chapters.len() as u32;
        index_by_path.insert(item.path.clone(), chapter_index);
        let title = titles_by_path
            .get(&item.path)
            .cloned()
            .filter(|t| !t.is_empty())
            .or_else(|| {
                let heading = first_heading(&cleaned);
                (!heading.is_empty()).then_some(heading)
            })
            .unwrap_or_else(|| format!("第 {} 章", chapter_index + 1));
        chapters.push(ChapterInfo {
            title,
            src: Some(item.path.clone()),
            start: None,
            end: None,
        });
    }
    if chapters.is_empty() {
        return Err("EPUB 里没有可读的章节".to_string());
    }
    let mut toc: Vec<TocEntry> = Vec::new();
    for (title, href) in &parsed.raw_toc {
        let Some(&chapter) = index_by_path.get(strip_fragment(href)) else {
            continue;
        };
        let anchor = href.find('#').map(|at| decode_component(&href[at + 1..]));
        if let Some(last) = toc.last() {
            if last.chapter == chapter && anchor.as_deref().unwrap_or("").is_empty() {
                continue;
            }
        }
        toc.push(TocEntry {
            title: title.clone(),
            chapter,
            anchor,
        });
    }
    if toc.is_empty() {
        for (i, chapter) in chapters.iter().enumerate() {
            toc.push(TocEntry {
                title: chapter.title.clone(),
                chapter: i as u32,
                anchor: None,
            });
        }
    }

    Ok((
        Meta {
            title: parsed.title,
            author: parsed.author,
            format: "epub".to_string(),
            toc,
            chapters,
            images,
            fonts,
            cover,
            encoding: None,
            source_hash: None,
            content_hash: None,
            online: None,
        },
        cover_image,
    ))
}

fn chapter_css(
    archive: &mut dyn Archive,
    index: &ArchiveIndex,
    chapter_path: &str,
    raw: &str,
) -> Option<String> {
    let mut sheets = Vec::new();
    let mut seen = HashSet::new();
    let mut css_cache: HashMap<String, Option<String>> = HashMap::new();

    fn collect(
        css: &str,
        base: &str,
        depth: usize,
        archive: &mut dyn Archive,
        index: &ArchiveIndex,
        seen: &mut HashSet<String>,
        sheets: &mut Vec<String>,
        css_cache: &mut HashMap<String, Option<String>>,
    ) {
        if depth > 8 {
            return;
        }
        for href in css_imports(css) {
            let path = resolve_path(base, &href);
            if !seen.insert(path.clone()) {
                continue;
            }
            let imported = if let Some(cached) = css_cache.get(&path) {
                cached.clone()
            } else {
                let text = read_text(archive, index, &path);
                css_cache.insert(path.clone(), text.clone());
                text
            };
            if let Some(imported) = imported {
                collect(&imported, &path, depth + 1, archive, index, seen, sheets, css_cache);
            }
        }
        sheets.push(css.to_string());
    }

    for source in chapter_style_sources(raw) {
        match source {
            StyleSource::Inline(text) => {
                collect(&text, chapter_path, 0, archive, index, &mut seen, &mut sheets, &mut css_cache)
            }
            StyleSource::Link(href) => {
                let path = resolve_path(chapter_path, &href);
                if !seen.insert(path.clone()) {
                    continue;
                }
                let css = if let Some(cached) = css_cache.get(&path) {
                    cached.clone()
                } else {
                    let text = read_text(archive, index, &path);
                    css_cache.insert(path.clone(), text.clone());
                    text
                };
                if let Some(css) = css {
                    collect(&css, &path, 0, archive, index, &mut seen, &mut sheets, &mut css_cache);
                }
            }
        }
    }
    let joined = sheets.join("\n");
    (!joined.is_empty()).then_some(joined)
}

fn rewrite_images(
    html: &str,
    chapter_src: &str,
    meta: &Meta,
    bytes_of: &mut dyn FnMut(&str) -> Option<Vec<u8>>,
) -> String {
    static TAG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<(img|image)\b[^>]*>").unwrap());
    TAG_RE.replace_all(html, |caps: &regex::Captures| {
        let tag = caps.get(0).map(|m| m.as_str()).unwrap_or("");
        let kind = caps.get(1).map(|m| m.as_str()).unwrap_or("img");
        let is_img = kind.eq_ignore_ascii_case("img");
        let attribute = if is_img {
            "src"
        } else if attr(tag, "xlink:href").is_some() {
            "xlink:href"
        } else {
            "href"
        };
        let Some(src) = attr(tag, attribute) else {
            return String::new();
        };
        if src.starts_with("data:") {
            return tag.to_string();
        }
        let resolved = resolve_path(chapter_src, &src);
        let key = image_key(&resolved);
        let Some(info) = meta.image_by_key(&key) else {
            return String::new();
        };
        let _ = bytes_of;
        let mut rewritten = replace_attr_value(tag, attribute, &format!("quire-img:{key}"));
        if info.width.is_some() && attr(&rewritten, "width").is_none() {
            rewritten = add_attr(&rewritten, &format!("width=\"{}\"", info.width.unwrap()));
        }
        if info.height.is_some() && attr(&rewritten, "height").is_none() {
            rewritten = add_attr(&rewritten, &format!("height=\"{}\"", info.height.unwrap()));
        }
        if is_img && attr(&rewritten, "alt").is_none() {
            rewritten = add_attr(&rewritten, "alt=\"\"");
        }
        rewritten
    })
    .into_owned()
}

fn add_attr(tag: &str, addition: &str) -> String {
    if let Some(pos) = tag.rfind('>') {
        let before = &tag[..pos];
        let after = &tag[pos + 1..];
        if let Some(stripped) = before.strip_suffix('/') {
            format!("{stripped} {addition}/>{after}")
        } else {
            format!("{before} {addition}>{after}")
        }
    } else {
        tag.to_string()
    }
}

pub fn inline_svg_images(html: &str) -> String {
    static SVG_CHECK_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<svg\b").unwrap());
    static SVG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<svg\b.*?</svg\s*>").unwrap());
    static SVG_OPEN_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^<svg\b").unwrap());
    if !SVG_CHECK_RE.is_match(html) {
        return html.to_string();
    }
    SVG_RE.replace_all(html, |caps: &regex::Captures| {
        let svg = caps.get(0).map(|m| m.as_str()).unwrap_or("");
        let source = if svg.contains("xmlns") {
            svg.to_string()
        } else {
            SVG_OPEN_RE.replace(svg, "<svg xmlns=\"http://www.w3.org/2000/svg\"").into_owned()
        };
        let dims = svg_dimensions(&source);
        let size = dims
            .map(|(w, h)| format!(" width=\"{w}\" height=\"{h}\""))
            .unwrap_or_default();
        format!(
            "<img src=\"{}\" alt=\"\"{size}>",
            data_url("image/svg+xml", source.as_bytes())
        )
    })
    .into_owned()
}

pub fn read_epub_chapter(archive: &mut dyn Archive, meta: &Meta, chapter_index: usize) -> Result<String, String> {
    let (html, css) = read_epub_chapter_plain(archive, meta, chapter_index)?;
    serde_json::to_string(&serde_json::json!({ "html": html, "css": css }))
        .map_err(|error| error.to_string())
}

pub fn read_epub_chapter_plain(
    archive: &mut dyn Archive,
    meta: &Meta,
    chapter_index: usize,
) -> Result<(String, Option<String>), String> {
    let chapter = meta
        .chapters
        .get(chapter_index)
        .ok_or_else(|| "章节不存在".to_string())?;
    let src = chapter.src.clone().unwrap_or_default();
    let index = archive
        .cached_index()
        .unwrap_or_else(|| Arc::new(ArchiveIndex::new(archive.names())));
    let Some(raw) = read_text(&mut *archive, &index, &src) else {
        return Err("章节条目读不出来".to_string());
    };
    let cleaned = strip_chapter_head(&raw);
    let mut html = rewrite_images(&cleaned, &src, meta, &mut |path| {
        read_bytes(&mut *archive, &index, path)
    });
    static KEY_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"quire-img:([^"'\s>]+)"#).unwrap());
    let keys: HashSet<String> = KEY_RE
        .captures_iter(&html)
        .filter_map(|caps| caps.get(1).map(|m| m.as_str().to_string()))
        .collect();
    if !keys.is_empty() {
        let urls: HashMap<String, String> = keys
            .into_iter()
            .map(|key| {
                let url = meta
                    .image_by_key(&key)
                    .and_then(|info| {
                        info.path
                            .as_deref()
                            .and_then(|path| read_bytes(&mut *archive, &index, path))
                            .map(|bytes| data_url(&info.mime, &bytes))
                    })
                    .unwrap_or_default();
                (key, url)
            })
            .collect();
        html = KEY_RE
            .replace_all(&html, |caps: &regex::Captures| {
                caps.get(1)
                    .and_then(|m| urls.get(m.as_str()))
                    .map(|url| url.as_str())
                    .unwrap_or("")
            })
            .into_owned();
    }
    html = inline_svg_images(&html);
    let css = chapter_css(&mut *archive, &index, &src, &raw);
    Ok((html, css))
}

pub fn normalize_chapter_html(html: &str) -> String {
    inline_svg_images(&strip_chapter_head(html))
}
