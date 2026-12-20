//! Shared chapter pipeline for both reading views: chapter HTML preparation,
//! measurement scheduling, layout installation, exact invalidation and the
//! y-indexed render cache. `PagedView` and `ScrollView` only keep the state
//! that differs between paging and scrolling.

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use nsh_core::prelude::*;
use serde_json::{json, Value};

use crate::measure::MeasureCoordinator;
use crate::render::{layout_page_ranges, num, RenderIndex};

pub(super) fn decode_base64(data: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(data.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0u32;
    for byte in data.bytes() {
        let value = match byte {
            b'A'..=b'Z' => byte - b'A',
            b'a'..=b'z' => byte - b'a' + 26,
            b'0'..=b'9' => byte - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\r' | b'\n' | b' ' => continue,
            _ => return None,
        };
        buf = (buf << 6) | value as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}

pub(super) fn unpack_chapter_css(html: &str) -> (String, Vec<String>) {
    const MARK: &str = "quire-css:";
    if !html.contains(MARK) {
        return (html.to_string(), Vec::new());
    }
    let mut cleaned = String::with_capacity(html.len());
    let mut sheets = Vec::new();
    let mut rest = html;
    while let Some(start) = rest.find("<!--") {
        cleaned.push_str(&rest[..start]);
        let after = &rest[start + 4..];
        if let Some(trimmed) = after.trim_start().strip_prefix(MARK) {
            if let Some(end) = trimmed.find("-->") {
                let data = trimmed[..end].trim();
                if let Some(bytes) = decode_base64(data) {
                    if let Ok(css) = String::from_utf8(bytes) {
                        if !css.is_empty() {
                            sheets.push(css);
                        }
                    }
                }
                rest = &trimmed[end + 3..];
                continue;
            }
        }
        cleaned.push_str("<!--");
        rest = after;
    }
    cleaned.push_str(rest);
    (cleaned, sheets)
}

fn escape_html(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            _ => out.push(c),
        }
    }
    out
}

fn extract_inline_styles(html: &str) -> (String, Vec<String>) {
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut sheets = Vec::new();
    let mut cursor = 0usize;
    loop {
        let Some(rel_start) = lower[cursor..].find("<style") else {
            out.push_str(&html[cursor..]);
            break;
        };
        let start = cursor + rel_start;
        let Some(open_end_rel) = lower[start..].find('>') else {
            out.push_str(&html[cursor..]);
            break;
        };
        let content_start = start + open_end_rel + 1;
        let Some(close_rel) = lower[content_start..].find("</style") else {
            out.push_str(&html[cursor..]);
            break;
        };
        let content_end = content_start + close_rel;
        out.push_str(&html[cursor..start]);
        let css = html[content_start..content_end].trim();
        if !css.is_empty() {
            sheets.push(css.to_string());
        }
        let Some(close_end_rel) = lower[content_end..].find('>') else {
            out.push_str(&html[cursor..]);
            break;
        };
        cursor = content_end + close_end_rel + 1;
    }
    (out, sheets)
}

pub(super) fn chapter_html(format: &str, title: &str, raw: &str) -> (String, Vec<String>) {
    let (html, mut sheets) = unpack_chapter_css(raw);
    let (html, inline_sheets) = extract_inline_styles(&html);
    sheets.extend(inline_sheets);
    if format != "txt" {
        return (html, sheets);
    }
    sheets.push(
        "body{margin:0}p{margin:0;text-indent:2em;text-align:justify}h2{margin:0 0 1em 0;text-align:left}"
            .to_string(),
    );
    let body = format!("<h2>{}</h2>{html}", escape_html(title));
    (body, sheets)
}

/// Reads the incremental chapter payload the TSX shell pushes when a chapter
/// finishes loading: `{ seq, chapter, html }`.
pub(super) fn parse_chapter_update(raw: &str) -> Option<(i64, u32, String)> {
    let value: Value = serde_json::from_str(raw).ok()?;
    let chapter = value.get("chapter").and_then(Value::as_u64)? as u32;
    let html = value.get("html").and_then(Value::as_str)?.to_string();
    let seq = value.get("seq").and_then(Value::as_i64).unwrap_or(0);
    Some((seq, chapter, html))
}

pub(super) fn chapter_title(chapters: &Value, index: u32) -> String {
    chapters
        .get(index as usize)
        .and_then(|c| c.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

pub(super) fn layout_options(
    settings: &Value,
    width: f64,
    height: f64,
    sheets: &[String],
    image_sizes: &HashMap<String, (f64, f64)>,
    paginate: bool,
) -> String {
    let mut sizes = serde_json::Map::new();
    for (src, (w, h)) in image_sizes {
        sizes.insert(src.clone(), json!({"width": w, "height": h}));
    }
    json!({
        "width": width,
        "height": height,
        "fontSize": num(settings, "fontSize", 18.0),
        "lineHeight": num(settings, "lineHeight", 1.7),
        "paragraphSpacing": num(settings, "paragraphSpacing", 0.0),
        "fontFamily": settings.get("fontFamily").and_then(Value::as_str).unwrap_or("book"),
        "sheets": sheets,
        "paginate": paginate,
        "imageSizes": sizes,
    })
    .to_string()
}

/// Everything in the reader's typography that changes geometry. Theme,
/// page-turn animation and annotations are deliberately absent: they repaint
/// the existing layout instead of invalidating it.
pub(super) fn typography_key(
    settings: &Value,
    width: f64,
    height: f64,
    font_revision: u32,
    paginate: bool,
) -> String {
    format!(
        "{}|{}|{}|{}|{}|{}|{}|{}",
        num(settings, "fontSize", 18.0),
        num(settings, "lineHeight", 1.7),
        num(settings, "paragraphSpacing", 0.0),
        settings
            .get("fontFamily")
            .and_then(Value::as_str)
            .unwrap_or("book"),
        width,
        height,
        font_revision,
        paginate,
    )
}

#[derive(Clone)]
pub(super) struct LoadedChapter {
    pub raw: String,
    pub layout: Rc<Value>,
    pub index: Rc<RenderIndex>,
    pub pages: Vec<(f64, f64, f64)>,
    pub height: f64,
    pub sources: Vec<String>,
}

#[derive(Clone)]
pub(super) struct PendingChapter {
    pub raw: String,
    pub html: String,
    pub options: String,
    pub job_id: u64,
    pub sources: Vec<String>,
}

pub(super) struct ChapterStore {
    pub texts: HashMap<u32, String>,
    pub layouts: HashMap<u32, LoadedChapter>,
    pub pending: HashMap<u32, PendingChapter>,
    pub image_sizes: HashMap<String, (f64, f64)>,
    pub size_loading: HashSet<String>,
    pub dirty_image_sources: HashSet<String>,
    pub last_chapter_seq: i64,
    last_typography: String,
    last_image_rev: u64,
}

impl ChapterStore {
    pub fn new() -> Self {
        Self {
            texts: HashMap::new(),
            layouts: HashMap::new(),
            pending: HashMap::new(),
            image_sizes: HashMap::new(),
            size_loading: HashSet::new(),
            dirty_image_sources: HashSet::new(),
            last_chapter_seq: 0,
            last_typography: String::new(),
            last_image_rev: u64::MAX,
        }
    }

    /// Applies one incrementally delivered chapter. Only the chapter whose
    /// HTML actually changed loses its layout; the others stay cached.
    pub fn apply_update(&mut self, seq: i64, chapter: u32, html: String) -> bool {
        if seq != 0 && seq <= self.last_chapter_seq {
            return false;
        }
        if seq != 0 {
            self.last_chapter_seq = seq;
        }
        if self.texts.get(&chapter).map(|old| *old == html).unwrap_or(false) {
            return false;
        }
        self.texts.insert(chapter, html);
        let stale_layout = self
            .layouts
            .get(&chapter)
            .map(|loaded| {
                loaded.raw
                    != self
                        .texts
                        .get(&chapter)
                        .map(String::as_str)
                        .unwrap_or("")
            })
            .unwrap_or(false);
        if stale_layout {
            self.layouts.remove(&chapter);
        }
        if self.pending.contains_key(&chapter) {
            self.pending.remove(&chapter);
        }
        true
    }

    pub fn typography_changed(
        &mut self,
        key: String,
        measure: &MeasureCoordinator,
    ) -> bool {
        if self.last_typography == key {
            return false;
        }
        self.last_typography = key;
        let had_work = !self.layouts.is_empty() || !self.pending.is_empty();
        self.layouts.clear();
        self.pending.clear();
        if had_work {
            measure.cancel_all();
        }
        true
    }

    pub fn image_changed(
        &mut self,
        image_rev: u64,
        measure: &MeasureCoordinator,
    ) -> bool {
        if self.last_image_rev == image_rev {
            return false;
        }
        self.last_image_rev = image_rev;
        if self.dirty_image_sources.is_empty() {
            return false;
        }
        let dirty = std::mem::take(&mut self.dirty_image_sources);
        let affected = |sources: &[String]| sources.iter().any(|src| dirty.contains(src));
        let before_layouts = self.layouts.len();
        self.layouts.retain(|_, loaded| !affected(&loaded.sources));
        let mut abandoned = Vec::new();
        self.pending.retain(|_, pending| {
            if affected(&pending.sources) {
                abandoned.push(pending.job_id);
                false
            } else {
                true
            }
        });
        if !abandoned.is_empty() {
            measure.abandon(&abandoned);
        }
        self.layouts.len() != before_layouts || !abandoned.is_empty()
    }

    pub fn note_image_size(&mut self, src: String, size: (f64, f64)) {
        self.image_sizes.insert(src.clone(), size);
        self.dirty_image_sources.insert(src);
    }
}

pub(super) enum EnsureOutcome {
    /// The chapter HTML has not arrived from the TSX shell yet.
    NeedText,
    /// A measurement batch is still in flight; a later tick will install it.
    Waiting,
    /// The layout is installed and usable.
    Ready,
}

#[allow(clippy::too_many_arguments)]
pub(super) fn ensure_chapter_loaded(
    store: &Rc<RefCell<ChapterStore>>,
    measure: &MeasureCoordinator,
    image_rev: Signal<u64>,
    chapters: &Value,
    format: &str,
    settings: &Value,
    chapter: u32,
    width: f64,
    height: f64,
    paginate: bool,
) -> EnsureOutcome {
    let raw = {
        let s = store.borrow();
        match s.texts.get(&chapter) {
            Some(raw) if !raw.is_empty() => raw.clone(),
            _ => return EnsureOutcome::NeedText,
        }
    };
    if store
        .borrow()
        .layouts
        .get(&chapter)
        .map(|loaded| loaded.raw == raw)
        .unwrap_or(false)
    {
        return EnsureOutcome::Ready;
    }
    let pending = store.borrow().pending.get(&chapter).cloned();
    if let Some(pending) = pending {
        if pending.raw != raw {
            store.borrow_mut().pending.remove(&chapter);
            measure.abandon(&[pending.job_id]);
        } else if let Some(measurements) = measure.take_ready(pending.job_id) {
            let raw_layout = quire_layout::api::layout_html_measured(
                &pending.html,
                &pending.options,
                &measurements,
            );
            store.borrow_mut().pending.remove(&chapter);
            install_layout(store, image_rev, chapter, raw, &pending.html, raw_layout);
            return EnsureOutcome::Ready;
        } else {
            return EnsureOutcome::Waiting;
        }
    }
    let (html, sheets) = chapter_html(format, &chapter_title(chapters, chapter), &raw);
    let sizes = store.borrow().image_sizes.clone();
    let options = layout_options(settings, width, height, &sheets, &sizes, paginate);
    let request_raw = quire_layout::api::measure_html(&html, &options);
    let request: Value = serde_json::from_str(&request_raw).unwrap_or(Value::Null);
    if request.get("ok").and_then(Value::as_bool) == Some(true) {
        let has_requests = request
            .get("requests")
            .and_then(Value::as_array)
            .map(|items| !items.is_empty())
            .unwrap_or(false);
        if has_requests {
            let job_id = measure.enqueue(request);
            let sources_raw = quire_layout::api::image_sources(&html);
            let sources: Vec<String> = serde_json::from_str(&sources_raw).unwrap_or_default();
            store.borrow_mut().pending.insert(
                chapter,
                PendingChapter {
                    raw,
                    html,
                    options,
                    job_id,
                    sources,
                },
            );
            return EnsureOutcome::Waiting;
        }
    }
    let raw_layout = quire_layout::api::layout_html_measured(&html, &options, "{}");
    install_layout(store, image_rev, chapter, raw, &html, raw_layout);
    EnsureOutcome::Ready
}

fn install_layout(
    store: &Rc<RefCell<ChapterStore>>,
    image_rev: Signal<u64>,
    chapter: u32,
    raw: String,
    html: &str,
    raw_layout: String,
) {
    let parsed: Value = serde_json::from_str(&raw_layout).unwrap_or(Value::Null);
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        return;
    }
    let pages_list = parsed.get("pages").and_then(Value::as_array);
    let ranges = layout_page_ranges(&parsed);
    let pages = ranges
        .iter()
        .enumerate()
        .map(|(i, (start, end))| {
            let page_h = pages_list
                .and_then(|list| list.get(i))
                .map(|page| num(page, "height", end - start))
                .unwrap_or(end - start);
            (*start, end.max(start + 1.0), page_h)
        })
        .collect::<Vec<_>>();
    let height = num(&parsed, "height", 1.0).max(1.0);
    let index = Rc::new(RenderIndex::build(&parsed, &ranges));
    let sources_raw = quire_layout::api::image_sources(html);
    let sources: Vec<String> = serde_json::from_str(&sources_raw).unwrap_or_default();
    let mut missing = Vec::new();
    {
        let mut s = store.borrow_mut();
        for src in &sources {
            if !s.image_sizes.contains_key(src) && s.size_loading.insert(src.clone()) {
                missing.push(src.clone());
            }
        }
    }
    if !missing.is_empty() {
        let st = store.clone();
        set_timeout(std::time::Duration::from_millis(0), move || {
            for src in missing {
                let st = st.clone();
                spawn(async move {
                    let answer = nsh_core::element::image_size(src.clone());
                    let size = answer.await.ok();
                    let mut s = st.borrow_mut();
                    s.size_loading.remove(&src);
                    s.note_image_size(
                        src,
                        size.map(|z| (z.width.0 as f64, z.height.0 as f64))
                            .unwrap_or((0.0, 0.0)),
                    );
                    drop(s);
                    image_rev.set(image_rev.get_untracked() + 1);
                });
            }
        });
    }
    store.borrow_mut().layouts.insert(
        chapter,
        LoadedChapter {
            raw,
            layout: Rc::new(parsed),
            index,
            pages,
            height,
            sources,
        },
    );
}
