use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

use nsh_core::prelude::*;
use serde_json::{json, Value};

use crate::measure::MeasureCoordinator;
use crate::render::{num, RenderIndex};
use quire_content::metrics;
use quire_layout::model::{LayoutOutput, LayoutPlan};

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

fn find_ascii_ci(haystack: &[u8], needle: &[u8], from: usize) -> Option<usize> {
    if from >= haystack.len() || haystack.len() - from < needle.len() {
        return None;
    }
    haystack[from..]
        .windows(needle.len())
        .position(|window| window.iter().zip(needle).all(|(a, b)| a.eq_ignore_ascii_case(b)))
        .map(|rel| from + rel)
}

fn extract_inline_styles(html: &str) -> (String, Vec<String>) {
    let bytes = html.as_bytes();
    let mut out = String::with_capacity(html.len());
    let mut sheets = Vec::new();
    let mut cursor = 0usize;
    loop {
        let Some(start) = find_ascii_ci(bytes, b"<style", cursor) else {
            out.push_str(&html[cursor..]);
            break;
        };
        let Some(open_end) = bytes[start..].iter().position(|&b| b == b'>').map(|rel| start + rel) else {
            out.push_str(&html[cursor..]);
            break;
        };
        let content_start = open_end + 1;
        let Some(content_end) = find_ascii_ci(bytes, b"</style", content_start) else {
            out.push_str(&html[cursor..]);
            break;
        };
        out.push_str(&html[cursor..start]);
        let css = html[content_start..content_end].trim();
        if !css.is_empty() {
            sheets.push(css.to_string());
        }
        let Some(close_end) = bytes[content_end..].iter().position(|&b| b == b'>').map(|rel| content_end + rel) else {
            out.push_str(&html[cursor..]);
            break;
        };
        cursor = close_end + 1;
    }
    (out, sheets)
}

pub(super) fn chapter_html(format: &str, title: &str, text: &ChapterText) -> (String, Vec<String>) {
    let (html, inline_sheets) = extract_inline_styles(&text.html);
    let mut sheets = Vec::new();
    if let Some(css) = text.css.as_ref() {
        if !css.is_empty() {
            sheets.push(css.clone());
        }
    }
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

pub(super) fn now_ms() -> f64 {
    nsh_core::time::unix_ms() as f64
}

pub(super) fn apply_chapter_json(
    store: &Rc<RefCell<ChapterStore>>,
    raw: &str,
) -> bool {
    let Ok(value) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    if let Some(items) = value.get("updates").and_then(Value::as_array) {
        let mut applied = false;
        for item in items {
            if let Some((seq, chapter, text)) = parse_chapter_value(item) {
                applied |= store.borrow_mut().apply_update(seq, chapter, text);
            }
        }
        return applied;
    }
    match parse_chapter_value(&value) {
        Some((seq, chapter, text)) => store.borrow_mut().apply_update(seq, chapter, text),
        None => false,
    }
}

fn parse_chapter_value(value: &Value) -> Option<(i64, u32, ChapterText)> {
    let chapter = value.get("chapter").and_then(Value::as_u64)? as u32;
    let html = value.get("html").and_then(Value::as_str)?.to_string();
    let css = value
        .get("css")
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .map(str::to_string);
    let seq = value.get("seq").and_then(Value::as_i64).unwrap_or(0);
    Some((seq, chapter, ChapterText { html, css }))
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

#[derive(Clone, PartialEq)]
pub(super) struct ChapterText {
    pub html: String,
    pub css: Option<String>,
}

#[derive(Clone)]
pub(super) struct LoadedChapter {
    pub raw: Rc<ChapterText>,
    pub layout: Rc<LayoutOutput>,
    pub index: Rc<RenderIndex>,
    pub pages: Vec<(f64, f64, f64)>,
    pub height: f64,
    pub sources: Vec<String>,
}

#[derive(Clone)]
pub(super) struct PendingChapter {
    pub raw: Rc<ChapterText>,
    pub html: String,
    pub options: String,
    pub plan: std::sync::Arc<LayoutPlan>,
    pub job_id: u64,
    pub sources: Vec<String>,
    pub queued: std::time::Instant,
}

pub(super) struct ChapterStore {
    pub texts: HashMap<u32, Rc<ChapterText>>,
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

    pub fn apply_update(&mut self, seq: i64, chapter: u32, text: ChapterText) -> bool {
        if seq != 0 && seq <= self.last_chapter_seq {
            return false;
        }
        if seq != 0 {
            self.last_chapter_seq = seq;
        }
        if self
            .texts
            .get(&chapter)
            .map(|old| old.as_ref() == &text)
            .unwrap_or(false)
        {
            return false;
        }
        let text = Rc::new(text);
        self.texts.insert(chapter, text);
        let stale_layout = self
            .layouts
            .get(&chapter)
            .map(|loaded| {
                self.texts
                    .get(&chapter)
                    .map(|current| loaded.raw != *current)
                    .unwrap_or(false)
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
    NeedText,
    Waiting,
    Ready,
}

pub(super) fn chapter_has_text(store: &Rc<RefCell<ChapterStore>>, chapter: u32) -> bool {
    store
        .borrow()
        .texts
        .get(&chapter)
        .map(|text| !text.html.is_empty())
        .unwrap_or(false)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn ensure_chapter_loaded(
    store: &Rc<RefCell<ChapterStore>>,
    measure: &MeasureCoordinator,
    image_rev: Signal<u64>,
    book_dir: &str,
    chapters: &Value,
    format: &str,
    settings: &Value,
    chapter: u32,
    width: f64,
    height: f64,
    paginate: bool,
) -> EnsureOutcome {
    let missing = !store
        .borrow()
        .texts
        .get(&chapter)
        .map(|text| !text.html.is_empty())
        .unwrap_or(false);
    if missing && !book_dir.is_empty() {
        let read_start = std::time::Instant::now();
        let read = quire_content::read_chapter_plain(book_dir, chapter);
        metrics::record_chapter_read(&read_start);
        let Ok((html, css)) = read else {
            return EnsureOutcome::NeedText;
        };
        let total = chapters.as_array().map(|items| items.len() as i32).unwrap_or(0);
        quire_content::prefetch(book_dir.to_string(), chapter as i32, total);
        let text = Rc::new(ChapterText {
            html,
            css: css.filter(|value| !value.is_empty()),
        });
        let mut s = store.borrow_mut();
        if let Some(pending) = s.pending.remove(&chapter) {
            measure.abandon(&[pending.job_id]);
        }
        s.layouts.remove(&chapter);
        s.texts.insert(chapter, text);
    }
    let raw = {
        let s = store.borrow();
        match s.texts.get(&chapter) {
            Some(text) if !text.html.is_empty() => text.clone(),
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
            metrics::record_measure_wait(&pending.queued);
            let layout_start = std::time::Instant::now();
            let raw_layout =
                quire_layout::api::layout_planned_typed(&pending.plan, measurements);
            metrics::record_layout_apply(&layout_start);
            store.borrow_mut().pending.remove(&chapter);
            install_layout(
                store,
                image_rev,
                chapter,
                raw,
                &pending.html,
                raw_layout,
                Some(pending.sources),
            );
            return EnsureOutcome::Ready;
        } else {
            return EnsureOutcome::Waiting;
        }
    }
    let (html, sheets) = chapter_html(format, &chapter_title(chapters, chapter), &raw);
    let options = {
        let s = store.borrow();
        layout_options(settings, width, height, &sheets, &s.image_sizes, paginate)
    };
    let plan_start = std::time::Instant::now();
    let planned = quire_layout::api::measure_html_planned(&html, &options);
    metrics::record_measure_plan(&plan_start);
    if let Some((request, plan)) = planned {
        if !request.requests.is_empty() {
            let job_id = measure.enqueue(request);
            let sources_raw = quire_layout::api::image_sources(&html);
            let sources: Vec<String> = serde_json::from_str(&sources_raw).unwrap_or_default();
            store.borrow_mut().pending.insert(
                chapter,
                PendingChapter {
                    raw,
                    html,
                    options,
                    plan,
                    job_id,
                    sources,
                    queued: std::time::Instant::now(),
                },
            );
            return EnsureOutcome::Waiting;
        }
        let layout_start = std::time::Instant::now();
        let raw_layout = quire_layout::api::layout_planned_typed(
            &plan,
            std::collections::HashMap::new(),
        );
        metrics::record_layout_apply(&layout_start);
        install_layout(store, image_rev, chapter, raw, &html, raw_layout, None);
        return EnsureOutcome::Ready;
    }
    EnsureOutcome::Ready
}

fn install_layout(
    store: &Rc<RefCell<ChapterStore>>,
    image_rev: Signal<u64>,
    chapter: u32,
    raw: Rc<ChapterText>,
    html: &str,
    layout: LayoutOutput,
    sources: Option<Vec<String>>,
) {
    let ranges = layout
        .pages
        .iter()
        .map(|page| (page.start, page.end))
        .collect::<Vec<_>>();
    let pages = layout
        .pages
        .iter()
        .map(|page| (page.start, page.end.max(page.start + 1.0), page.height))
        .collect::<Vec<_>>();
    let height = layout.height.max(1.0);
    let index_start = std::time::Instant::now();
    let index = Rc::new(RenderIndex::build(&layout, &ranges));
    metrics::record_render_index(&index_start);
    let sources = sources.unwrap_or_else(|| {
        let sources_raw = quire_layout::api::image_sources(html);
        serde_json::from_str(&sources_raw).unwrap_or_default()
    });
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
            layout: Rc::new(layout),
            index,
            pages,
            height,
            sources,
        },
    );
}
