//! Pure-Rust paged reading surface: chapter layout, page plans, input and
//! native page rendering all stay in Rust.

use crate::measure::{MeasureCoordinator, PendingLayout};
use crate::render::{
    anchor_y, block_y, layout_page_ranges, num, render_page_content, PageHandlers, Palette,
};
use nsh_core::platform::Os;
use nsh_core::prelude::*;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

#[derive(Clone, PartialEq, Props)]
pub struct PagedViewProps {
    /// Book title.
    pub title: Prop<SharedString>,
    /// Chapters metadata JSON.
    pub chapters_json: Prop<SharedString>,
    /// Loaded chapter HTML keyed by chapter index JSON.
    pub chapters_text_json: Prop<SharedString>,
    /// Book format: txt or epub.
    pub format: Prop<SharedString>,
    /// Chapter source revision.
    pub revision: Prop<u32>,
    /// Reader settings JSON.
    pub settings_json: Prop<SharedString>,
    /// Reader palette JSON.
    pub palette_json: Prop<SharedString>,
    /// Annotations JSON.
    pub annotations_json: Prop<SharedString>,
    /// Annotation revision.
    pub annotation_revision: Prop<u32>,
    /// Initial place JSON.
    pub start_json: Prop<SharedString>,
    /// Latest jump request JSON.
    pub jump_json: Prop<SharedString>,
    /// Font registration revision.
    pub font_revision: Prop<u32>,
    /// Latest surface tap request `{ seq, x }` JSON.
    pub tap_json: Prop<SharedString>,
}

#[derive(Event)]
pub enum PagedEvent {
    /// Reading position changed.
    Position { chapter: u32, fraction: f64 },
    /// A chapter's text is needed.
    NeedChapter { chapter: u32 },
    /// A link was tapped.
    Link { chapter: u32, url: SharedString },
    /// A link was long pressed.
    LinkLongPress { chapter: u32, url: SharedString },
    /// An image was tapped.
    Image { src: SharedString, alt: SharedString },
    /// Text selection changed.
    Selection { chapter: u32, text: SharedString, start: f64 },
    /// Highlight action.
    Highlight { chapter: u32 },
    /// Note action.
    Note { chapter: u32 },
    /// A page turned.
    Turn,
    /// The middle of the page was tapped.
    Chrome,
}

#[derive(Clone)]
struct LoadedChapter {
    raw: String,
    layout: Rc<Value>,
    pages: Vec<(f64, f64, f64)>,
}

#[derive(Clone, PartialEq)]
struct PageEntry {
    chapter: u32,
    page_index: usize,
    page_count: usize,
    layout: Rc<Value>,
    start: f64,
    end: f64,
}


struct State {
    layouts: HashMap<u32, LoadedChapter>,
    pending: HashMap<u32, PendingLayout>,
    image_sizes: HashMap<String, (f64, f64)>,
    size_loading: HashSet<String>,
    page: usize,
    chapter: u32,
    fraction: f64,
    pending_anchor: Option<String>,
    pending_target: Option<Value>,
    last_jump: i64,
    last_metrics: String,
    last_annotations: String,
    last_annotation_revision: u32,
    last_font_revision: u32,
    last_image_rev: u64,
    suppress_until: f64,
}

struct AnimState {
    token: u64,
    active: bool,
    dir: i32,
}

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

pub(super) fn chapter_title(chapters: &Value, index: u32) -> String {
    chapters
        .get(index as usize)
        .and_then(|c| c.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

struct PageMetrics {
    margin: f64,
    content_width: f64,
    header_h: f64,
    footer_h: f64,
    text_top: f64,
    text_height: f64,
}

fn page_metrics(settings: &Value, width: f64, height: f64) -> PageMetrics {
    let margin = num(settings, "pageMargin", 20.0)
        .clamp(8.0, 48.0)
        .min(width * 0.25);
    let content_width = (width - margin * 2.0).max(1.0);
    let body_line = (num(settings, "fontSize", 18.0) * num(settings, "lineHeight", 1.7))
        .round()
        .max(1.0);
    let header_h = safe_area().top.0 as f64 + 44.0;
    let footer_h = safe_area().bottom.0 as f64 + 50.0;
    let text_top = header_h + 10.0;
    let available = (height - header_h - footer_h - 20.0).max(1.0);
    let rows = (available / body_line).floor();
    let text_height = if rows >= 1.0 {
        rows * body_line
    } else {
        available
    };
    PageMetrics {
        margin,
        content_width,
        header_h,
        footer_h,
        text_top,
        text_height,
    }
}

fn screen_radius(width: f64, height: f64) -> f32 {
    let safe = safe_area();
    let phone = width.min(height) <= 520.0;
    match os() {
        Os::Ios => {
            if phone {
                if safe.top.0 as f64 >= 44.0 || safe.bottom.0 as f64 >= 34.0 {
                    44.0
                } else {
                    0.0
                }
            } else if safe.top.0 as f64 > 0.0 {
                18.0
            } else {
                0.0
            }
        }
        Os::Android => {
            if phone && safe.top.0 as f64 > 20.0 {
                28.0
            } else {
                0.0
            }
        }
        _ => 0.0,
    }
}

pub(super) fn layout_options(
    settings: &Value,
    palette: &Value,
    annotations: &Value,
    chapter: u32,
    width: f64,
    height: f64,
    sheets: &[String],
    image_sizes: &HashMap<String, (f64, f64)>,
    paginate: bool,
) -> String {
    let mut highlights = Vec::new();
    if let Some(list) = annotations.as_array() {
        for item in list {
            let ch = item.get("chapter").and_then(Value::as_u64).unwrap_or(u64::MAX) as u32;
            if ch != chapter {
                continue;
            }
            let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
            if kind != "highlight" && kind != "note" {
                continue;
            }
            let text = item.get("text").and_then(Value::as_str).unwrap_or("").trim();
            if !text.is_empty() {
                highlights.push(text.to_string());
            }
        }
    }
    let mut sizes = serde_json::Map::new();
    for (src, (w, h)) in image_sizes {
        sizes.insert(src.clone(), json!({"width": w, "height": h}));
    }
    let background = palette.get("background").and_then(Value::as_str).unwrap_or("#ffffff");
    let highlight_color = if background.eq_ignore_ascii_case("#131316") {
        "#facc1555"
    } else {
        "#fde68a"
    };
    json!({
        "width": width,
        "height": height,
        "fontSize": num(settings, "fontSize", 18.0),
        "lineHeight": num(settings, "lineHeight", 1.7),
        "paragraphSpacing": num(settings, "paragraphSpacing", 0.0),
        "fontFamily": settings.get("fontFamily").and_then(Value::as_str).unwrap_or("book"),
        "palette": {
            "foreground": palette.get("foreground").and_then(Value::as_str).unwrap_or("#1b1b1f"),
            "background": background,
            "accent": palette.get("accent").and_then(Value::as_str).unwrap_or("#2563eb"),
            "card": palette.get("card").and_then(Value::as_str).unwrap_or("#f6f6f7"),
        },
        "sheets": sheets,
        "paginate": paginate,
        "highlights": highlights,
        "highlightColor": highlight_color,
        "imageSizes": sizes,
    })
    .to_string()
}

fn now_ms() -> f64 {
    nsh_core::time::unix_ms() as f64
}

fn chapter_page_entry(state: &Rc<RefCell<State>>, chapter: u32, last: bool) -> Option<PageEntry> {
    let s = state.borrow();
    let loaded = s.layouts.get(&chapter)?;
    let count = loaded.pages.len().max(1);
    if loaded.pages.is_empty() {
        return None;
    }
    let p = if last { count - 1 } else { 0 };
    let pg = loaded.pages.get(p)?;
    Some(PageEntry {
        chapter,
        page_index: p,
        page_count: count,
        layout: loaded.layout.clone(),
        start: pg.0,
        end: pg.1,
    })
}

fn page_fraction(chapter: u32, chapter_count: u32, page_index: usize, page_count: usize) -> f64 {
    if page_count <= 1 {
        // A one-page chapter has no internal page range; only the final
        // chapter is complete on its sole page.
        if chapter + 1 >= chapter_count { 1.0 } else { 0.0 }
    } else {
        page_index as f64 / (page_count - 1) as f64
    }
}

fn install_layout(
    st: &Rc<RefCell<State>>,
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
    let rich = parsed.get("rich").and_then(Value::as_bool).unwrap_or(false);
    let pages_list = parsed
        .get("pages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let pages = layout_page_ranges(&parsed)
        .into_iter()
        .enumerate()
        .map(|(i, (start, end))| {
            let p = pages_list.get(i);
            let page_h = if rich {
                p.map(|x| num(x, "height", end - start))
                    .unwrap_or(end - start)
            } else {
                p.and_then(Value::as_array)
                    .and_then(|t| t.get(2))
                    .and_then(Value::as_f64)
                    .unwrap_or(end - start)
            };
            (start, end.max(start + 1.0), page_h)
        })
        .collect::<Vec<_>>();
    let sources_raw = quire_layout::api::image_sources(html);
    let sources: Vec<String> = serde_json::from_str(&sources_raw).unwrap_or_default();
    let mut missing = Vec::new();
    {
        let mut s = st.borrow_mut();
        for src in sources {
            if !s.image_sizes.contains_key(&src) && s.size_loading.insert(src.clone()) {
                missing.push(src);
            }
        }
    }
    if !missing.is_empty() {
        let st2 = st.clone();
        set_timeout(std::time::Duration::from_millis(0), move || {
            for src in &missing {
                let st3 = st2.clone();
                let src = src.clone();
                spawn(async move {
                    let answer = nsh_core::element::image_size(src.clone());
                    let size = answer.await.ok();
                    let mut s = st3.borrow_mut();
                    s.size_loading.remove(&src);
                    s.image_sizes.insert(
                        src,
                        size.map(|z| (z.width.0 as f64, z.height.0 as f64))
                            .unwrap_or((0.0, 0.0)),
                    );
                    let settled = s.size_loading.is_empty();
                    drop(s);
                    if settled {
                        image_rev.set(image_rev.get_untracked() + 1);
                    }
                });
            }
        });
    }
    st.borrow_mut().layouts.insert(
        chapter,
        LoadedChapter {
            raw,
            layout: Rc::new(parsed),
            pages,
        },
    );
}

/// Native paged reading surface.
#[component]
pub fn PagedView(props: PagedViewProps, cx: Scope<PagedEvent>) -> impl IntoElement {
    let entries = signal::<Vec<PageEntry>>(Vec::new());
    let index = signal::<usize>(0);
    let width = signal::<f64>(0.0);
    let height = signal::<f64>(0.0);
    let building = signal::<bool>(true);
    let image_rev = signal::<u64>(0);
    let measure = MeasureCoordinator::new();
    let state = Rc::new(RefCell::new(State {
        layouts: HashMap::new(),
        pending: HashMap::new(),
        image_sizes: HashMap::new(),
        size_loading: HashSet::new(),
        page: usize::MAX,
        chapter: 0,
        fraction: 0.0,
        pending_anchor: None,
        pending_target: None,
        last_jump: 0,
        last_metrics: String::new(),
        last_annotations: String::new(),
        last_annotation_revision: u32::MAX,
        last_font_revision: u32::MAX,
        last_image_rev: u64::MAX,
        suppress_until: 0.0,
    }));

    let start: Value = serde_json::from_str(&props.start_json.get_untracked()).unwrap_or(Value::Null);
    {
        let mut st = state.borrow_mut();
        st.chapter = start.get("chapter").and_then(Value::as_u64).unwrap_or(0) as u32;
        st.fraction = start.get("fraction").and_then(Value::as_f64).unwrap_or(0.0);
        let jump: Value = serde_json::from_str(&props.jump_json.get_untracked()).unwrap_or(Value::Null);
        st.last_jump = jump.get("seq").and_then(Value::as_i64).unwrap_or(0);
    }

    let rebuild: Rc<dyn Fn()> = Rc::new({
        let st = state.clone();
        let props = props.clone();
        let entries = entries;
        let index = index;
        let width = width;
        let height = height;
        let building = building;
        let image_rev = image_rev;
        let measure = measure.clone();
        let cx = cx;
        move || {
            let chapters: Value = serde_json::from_str(&props.chapters_json.get_untracked()).unwrap_or(json!([]));
            let chapter_count = chapters.as_array().map(|a| a.len()).unwrap_or(0) as u32;
            if chapter_count == 0 {
                return;
            }
            let w = width.get_untracked();
            let h = height.get_untracked();
            if w < 10.0 || h < 10.0 {
                return;
            }
            let format = props.format.get_untracked().to_string();
            let settings_json = props.settings_json.get_untracked().to_string();
            let palette_json = props.palette_json.get_untracked().to_string();
            let annotations_json = props.annotations_json.get_untracked().to_string();
            let annotation_revision = props.annotation_revision.get_untracked();
            let font_revision = props.font_revision.get_untracked();
            let img_rev = image_rev.get_untracked();
            let metrics = format!("{settings_json}|{palette_json}|{w}|{h}");
            let current_chapter = st.borrow().chapter.min(chapter_count - 1);
            let reset_layouts = {
                let mut s = st.borrow_mut();
                let changed = s.last_metrics != metrics
                    || s.last_annotations != annotations_json
                    || s.last_annotation_revision != annotation_revision
                    || s.last_font_revision != font_revision
                    || s.last_image_rev != img_rev;
                if changed {
                    s.layouts.clear();
                    s.pending.clear();
                    s.last_metrics = metrics;
                    s.last_annotations = annotations_json.clone();
                    s.last_annotation_revision = annotation_revision;
                    s.last_font_revision = font_revision;
                    s.last_image_rev = img_rev;
                }
                changed
            };
            if reset_layouts {
                measure.cancel_all();
            }
            let settings: Value = serde_json::from_str(&settings_json).unwrap_or(Value::Null);
            let palette: Value = serde_json::from_str(&palette_json).unwrap_or(Value::Null);
            let annotations: Value = serde_json::from_str(&annotations_json).unwrap_or(Value::Null);
            let metrics = page_metrics(&settings, w, h);
            let content_width = metrics.content_width;
            let content_height = metrics.text_height;
            let mut chapters_to_load = vec![current_chapter];
            if current_chapter > 0 {
                chapters_to_load.push(current_chapter - 1);
            }
            if current_chapter + 1 < chapter_count {
                chapters_to_load.push(current_chapter + 1);
            }
            let texts: Value = serde_json::from_str(&props.chapters_text_json.get_untracked()).unwrap_or(json!({}));
            for chapter in chapters_to_load {
                let raw = texts
                    .get(chapter.to_string())
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if raw.is_empty() {
                    cx.emit(PagedEvent::NeedChapter { chapter });
                    continue;
                }
                let need_layout = {
                    let s = st.borrow();
                    !s.layouts.get(&chapter).map(|c| c.raw == raw).unwrap_or(false)
                };
                if !need_layout {
                    continue;
                }
                let pending = st.borrow().pending.get(&chapter).cloned();
                if let Some(pending) = pending {
                    if pending.raw != raw {
                        st.borrow_mut().pending.remove(&chapter);
                    } else if let Some(measurements) = measure.take_ready(pending.job_id) {
                        let raw_layout = quire_layout::api::layout_html_measured(
                            &pending.html,
                            &pending.options,
                            &measurements,
                        );
                        install_layout(&st, image_rev, chapter, raw, &pending.html, raw_layout);
                        st.borrow_mut().pending.remove(&chapter);
                        continue;
                    } else {
                        continue;
                    }
                }
                let (html, sheets) = chapter_html(&format, &chapter_title(&chapters, chapter), &raw);
                let sizes = st.borrow().image_sizes.clone();
                let options = layout_options(
                    &settings,
                    &palette,
                    &annotations,
                    chapter,
                    content_width,
                    content_height,
                    &sheets,
                    &sizes,
                    true,
                );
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
                        st.borrow_mut().pending.insert(
                            chapter,
                            PendingLayout {
                                raw,
                                html,
                                options,
                                job_id,
                            },
                        );
                    } else {
                        let raw_layout = quire_layout::api::layout_html_measured(
                            &html,
                            &options,
                            "{}",
                        );
                        install_layout(&st, image_rev, chapter, raw, &html, raw_layout);
                    }
                } else {
                    let raw_layout =
                        quire_layout::api::layout_html_measured(&html, &options, "{}");
                    install_layout(&st, image_rev, chapter, raw, &html, raw_layout);
                }
            }
            measure.poll();
            let mut s = st.borrow_mut();
            let chapter = s.chapter.min(chapter_count - 1);
            let Some(loaded) = s.layouts.get(&chapter).cloned() else {
                return;
            };
            let count = loaded.pages.len().max(1);
            let mut page = s.page;
            if let Some(anchor) = s.pending_anchor.clone() {
                if let Some(y) = anchor_y(&loaded.layout, &anchor) {
                    if let Some((p, _)) = loaded.pages.iter().enumerate().find(|(_, pg)| y < pg.1 - 0.5) {
                        page = p;
                    }
                }
                s.pending_anchor = None;
            } else if let Some(target) = s.pending_target.take() {
                if let Some(block) = target.get("blockId").and_then(Value::as_str) {
                    let off = target.get("blockOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
                    if let Some(y) = block_y(&loaded.layout, block, off) {
                        if let Some((p, _)) = loaded.pages.iter().enumerate().find(|(_, pg)| y < pg.1 - 0.5) {
                            page = p;
                        }
                    }
                }
            }
            if page >= count {
                page = if s.fraction <= 0.0 {
                    0
                } else {
                    ((s.fraction * count as f64).floor() as usize).min(count - 1)
                };
            }
            s.page = page;
            s.fraction = page_fraction(chapter, chapter_count, page, count);
            let list = (0..count)
                .map(|p| PageEntry {
                    chapter,
                    page_index: p,
                    page_count: count,
                    layout: loaded.layout.clone(),
                    start: loaded.pages[p].0,
                    end: loaded.pages[p].1,
                })
                .collect::<Vec<_>>();
            let page = s.page;
            let current_fraction = s.fraction;
            drop(s);
            entries.set(list);
            index.set(page);
            building.set(false);
            if chapter > 0 {
                cx.emit(PagedEvent::NeedChapter { chapter: chapter - 1 });
            }
            if chapter + 1 < chapter_count {
                cx.emit(PagedEvent::NeedChapter { chapter: chapter + 1 });
            }
            cx.emit(PagedEvent::Position { chapter, fraction: current_fraction });
        }
    });

    // Layout tracking.
    {
        let props = props.clone();
        let st = state.clone();
        let rebuild = rebuild.clone();
        let entries = entries;
        let index = index;
        let width = width;
        let height = height;
        let image_rev = image_rev;
        effect(move || {
            let _ = props.revision.get();
            let _ = props.chapters_text_json.get();
            let settings = props.settings_json.get();
            let palette = props.palette_json.get();
            let annotations = props.annotations_json.get();
            let _ = props.annotation_revision.get();
            let _ = props.font_revision.get();
            let _ = width.get();
            let _ = height.get();
            let _ = image_rev.get();
            // A typography change keeps the currently visible page's place.
            if let Some(entry) = entries.get_untracked().get(index.get_untracked()).cloned() {
                let chapter_count = serde_json::from_str::<Value>(&props.chapters_json.get_untracked())
                    .ok()
                    .and_then(|value| value.as_array().map(|items| items.len() as u32))
                    .unwrap_or(1)
                    .max(1);
                let mut s = st.borrow_mut();
                if s.fraction <= 0.0 || s.page == 0 {
                    s.fraction = page_fraction(
                        entry.chapter,
                        chapter_count,
                        entry.page_index,
                        entry.page_count,
                    );
                }
            }
            let _ = (&settings, &palette, &annotations);
            rebuild();
        });
    }
    // Native measurement progress wakes layout again.
    {
        let rebuild = rebuild.clone();
        let measure = measure.clone();
        effect(move || {
            let _ = measure.tick.get();
            rebuild();
        });
    }
    // Jump requests.
    {
        let props = props.clone();
        let st = state.clone();
        let rebuild = rebuild.clone();
        let entries = entries;
        let index = index;
        let building = building;
        effect(move || {
            let jump_str = props.jump_json.get();
            let jump: Value = serde_json::from_str(&jump_str).unwrap_or(Value::Null);
            let seq = jump.get("seq").and_then(Value::as_i64).unwrap_or(0);
            if seq == st.borrow().last_jump {
                return;
            }
            let chapter = jump.get("chapter").and_then(Value::as_u64).unwrap_or(0) as u32;
            let fraction = jump.get("fraction").and_then(Value::as_f64).unwrap_or(0.0);
            {
                let mut s = st.borrow_mut();
                s.last_jump = seq;
                s.chapter = chapter;
                s.fraction = fraction;
                s.page = usize::MAX;
                s.pending_anchor = jump.get("anchor").and_then(Value::as_str).map(str::to_string);
                s.pending_target = jump.get("target").cloned();
            }
            entries.set(Vec::new());
            index.set(0);
            building.set(true);
            cx.emit(PagedEvent::NeedChapter { chapter });
            rebuild();
        });
    }

    let palette = Palette::from_json(&serde_json::from_str(&props.palette_json.get_untracked()).unwrap_or(Value::Null));
    let settings = serde_json::from_str::<Value>(&props.settings_json.get_untracked()).unwrap_or(Value::Null);
    let fade_animation = settings.get("pageAnimation").and_then(Value::as_str) == Some("fade");

    let turn: Rc<dyn Fn(i32) -> bool> = Rc::new({
        let st = state.clone();
        let entries = entries;
        let index = index;
        let building = building;
        let width = width;
        let props = props.clone();
        let cx = cx;
        let rebuild = rebuild.clone();
        move |dir: i32| {
            if building.get_untracked() {
                return false;
            }
            let list = entries.get_untracked();
            if list.is_empty() {
                return false;
            }
            let cur = index.get_untracked().min(list.len() - 1);
            let entry = list[cur].clone();
            let next = if dir > 0 {
                if cur + 1 < list.len() {
                    Some(cur + 1)
                } else {
                    None
                }
            } else if cur > 0 {
                Some(cur - 1)
            } else {
                None
            };
            if let Some(target) = next {
                let e = list[target].clone();
                index.set(target);
                let mut s = st.borrow_mut();
                s.page = e.page_index;
                let chapter_count = serde_json::from_str::<Value>(&props.chapters_json.get_untracked())
                    .ok()
                    .and_then(|value| value.as_array().map(|items| items.len() as u32))
                    .unwrap_or(1)
                    .max(1);
                s.fraction = page_fraction(e.chapter, chapter_count, e.page_index, e.page_count);
                let fraction = s.fraction;
                drop(s);
                cx.emit(PagedEvent::Position { chapter: e.chapter, fraction });
                return true;
            }
            let chapters: Value = serde_json::from_str(&props.chapters_json.get_untracked()).unwrap_or(json!([]));
            let count = chapters.as_array().map(|a| a.len()).unwrap_or(0) as u32;
            if dir > 0 && entry.chapter + 1 < count {
                let next_ch = entry.chapter + 1;
                {
                    let mut s = st.borrow_mut();
                    s.chapter = next_ch;
                    s.fraction = 0.0;
                    s.page = usize::MAX;
                    s.pending_anchor = None;
                    s.pending_target = None;
                }
                entries.set(Vec::new());
                index.set(0);
                building.set(true);
                rebuild();
                cx.emit(PagedEvent::NeedChapter { chapter: next_ch });
                return true;
            }
            if dir < 0 && entry.chapter > 0 {
                let prev = entry.chapter - 1;
                {
                    let mut s = st.borrow_mut();
                    s.chapter = prev;
                    s.fraction = 1.0;
                    s.page = usize::MAX;
                    s.pending_anchor = None;
                    s.pending_target = None;
                }
                entries.set(Vec::new());
                index.set(0);
                building.set(true);
                rebuild();
                cx.emit(PagedEvent::NeedChapter { chapter: prev });
                return true;
            }
            false
        }
    });

    let pan_x = animated_value(0.0);
    let fade_value = animated_value(1.0);
    let turning = signal::<bool>(false);
    let anim = Rc::new(RefCell::new(AnimState {
        token: 0,
        active: false,
        dir: 0,
    }));

    // Rapid taps settle the running animation to its target first so every
    // tap commits exactly one page.
    let settle: Rc<dyn Fn()> = Rc::new({
        let anim = anim.clone();
        let turn = turn.clone();
        let pan_x = pan_x;
        let turning = turning;
        move || {
            let dir = {
                let mut a = anim.borrow_mut();
                if !a.active {
                    return;
                }
                a.token += 1;
                a.active = false;
                let dir = a.dir;
                a.dir = 0;
                dir
            };
            pan_x.stop();
            pan_x.set(0.0);
            turning.set(false);
            if dir != 0 {
                turn(dir);
            }
        }
    });

    let animate: Rc<dyn Fn(i32, f32) -> bool> = Rc::new({
        let anim = anim.clone();
        let entries = entries;
        let index = index;
        let building = building;
        let props = props.clone();
        let width = width;
        let pan_x = pan_x;
        let turn = turn.clone();
        let turning = turning;
        move |dir: i32, duration: f32| -> bool {
            if building.get_untracked() {
                return false;
            }
            let list = entries.get_untracked();
            if list.is_empty() {
                return false;
            }
            let cur = index.get_untracked().min(list.len() - 1);
            let entry = list[cur].clone();
            let valid = if dir > 0 {
                if cur + 1 < list.len() {
                    true
                } else {
                    let chapters: Value = serde_json::from_str(&props.chapters_json.get_untracked()).unwrap_or(json!([]));
                    let count = chapters.as_array().map(|a| a.len()).unwrap_or(0) as u32;
                    entry.chapter + 1 < count
                }
            } else if cur > 0 {
                true
            } else {
                entry.chapter > 0
            };
            if !valid {
                return false;
            }
            let w = width.get_untracked().max(1.0) as f32;
            let target = -(dir as f32) * w;
            let token = {
                let mut a = anim.borrow_mut();
                a.token += 1;
                a.active = true;
                a.dir = dir;
                a.token
            };
            turning.set(true);
            pan_x.stop();
            let turn2 = turn.clone();
            let anim2 = anim.clone();
            let pan2 = pan_x;
            let turning2 = turning;
            spawn(async move {
                let _ = pan2
                    .timing(target, duration.max(1.0), Easing::Curve(Curve::Cubic, EaseMode::Out))
                    .await;
                {
                    let mut a = anim2.borrow_mut();
                    if a.token != token || !a.active {
                        return;
                    }
                    a.active = false;
                    a.dir = 0;
                    a.token += 1;
                }
                turn2(dir);
                pan2.set(0.0);
                turning2.set(false);
            });
            true
        }
    });

    // Taps on the outer quarters turn a page with the same 200 ms animation
    // as a swipe; rapid taps settle the running animation to its target first
    // so every tap advances exactly one page.
    {
        let props = props.clone();
        let building = building;
        let width = width;
        let cx = cx;
        let settle = settle.clone();
        let animate = animate.clone();
        let last_tap = signal::<i64>(0);
        effect(move || {
            let raw = props.tap_json.get();
            let value: Value = serde_json::from_str(&raw).unwrap_or(Value::Null);
            let seq = value.get("seq").and_then(Value::as_i64).unwrap_or(0);
            if seq == last_tap.get_untracked() {
                return;
            }
            last_tap.set(seq);
            if building.get_untracked() {
                return;
            }
            let x = value.get("x").and_then(Value::as_f64).unwrap_or(0.0);
            let w = width.get_untracked();
            if w > 1.0 && x > 0.0 && x < w * 0.25 {
                settle();
                animate(-1, 200.0);
                cx.emit(PagedEvent::Turn);
            } else if w > 1.0 && x > w * 0.75 {
                settle();
                animate(1, 200.0);
                cx.emit(PagedEvent::Turn);
            } else {
                cx.emit(PagedEvent::Chrome);
            }
        });
    }

    let pan_start = {
        let settle = settle.clone();
        let building = building;
        let turning = turning;
        let cx = cx;
        move |_event: &PanEvent| {
            if building.get_untracked() {
                return;
            }
            settle();
            turning.set(true);
            cx.emit(PagedEvent::Turn);
        }
    };
    let pan_end = {
        let width = width;
        let building = building;
        let pan_x = pan_x;
        let turning = turning;
        let animate = animate.clone();
        move |event: &PanEvent| {
            if building.get_untracked() {
                pan_x.stop();
                pan_x.set(0.0);
                turning.set(false);
                return;
            }
            if event.cancelled {
                spawn(async move {
                    pan_x
                        .timing(0.0, 160.0, Easing::Curve(Curve::Cubic, EaseMode::Out))
                        .await;
                    turning.set(false);
                });
                return;
            }
            let w = width.get_untracked().max(1.0);
            let dx = event.translation.x.0 as f64;
            let vx = event.velocity_x as f64;
            let threshold = (w * 0.2).max(36.0);
            let dir = if dx <= -threshold || (vx < -350.0 && dx < -8.0) {
                1
            } else if dx >= threshold || (vx > 350.0 && dx > 8.0) {
                -1
            } else {
                0
            };
            if dir == 0 {
                spawn(async move {
                    pan_x
                        .timing(0.0, 160.0, Easing::Curve(Curve::Cubic, EaseMode::Out))
                        .await;
                    turning.set(false);
                });
                return;
            }
            let remaining = w - dx.abs().min(w);
            let speed = vx.abs().max(900.0);
            let duration = ((remaining / speed) * 1000.0).clamp(130.0, 230.0) as f32;
            if !animate(dir, duration) {
                spawn(async move {
                    pan_x
                        .timing(0.0, 160.0, Easing::Curve(Curve::Cubic, EaseMode::Out))
                        .await;
                    turning.set(false);
                });
            }
        }
    };

    let content_width = signal::<f64>(0.0);
    let content_height = signal::<f64>(0.0);

    let mut root = view()
        .flex_1()
        .relative()
        .overflow_hidden()
        .on_layout({
            let width = width;
            let height = height;
            let rebuild = rebuild.clone();
            move |bounds: &Bounds<Points>| {
                let w = bounds.size.width.0 as f64;
                let h = bounds.size.height.0 as f64;
                let changed = (w - width.get_untracked()).abs() > 0.5 || (h - height.get_untracked()).abs() > 0.5;
                if changed && w > 1.0 && h > 1.0 {
                    width.set(w);
                    height.set(h);
                    rebuild();
                }
            }
        })
        .child(
            view()
                .absolute()
                .left(px(0.0))
                .top(px(0.0))
                .right(px(0.0))
                .bottom(px(0.0))
                .overflow_hidden()
                .test_id("reader-scroll")
                .pan_values(Some(&pan_x), None)
                .on_pan_start(pan_start)
                .on_pan_end(pan_end)
                .on_layout({
                    let content_width = content_width;
                    let content_height = content_height;
                    move |b: &Bounds<Points>| {
                        content_width.set(b.size.width.0 as f64);
                        content_height.set(b.size.height.0 as f64);
                    }
                })
                .child(dynamic({
                    let entries = entries;
                    let index = index;
                    let building = building;
                    let palette = palette.clone();
                    let props = props.clone();
                    let state = state.clone();
                    let fade_animation = fade_animation;
                    let pan_x = pan_x;
                    let fade_value = fade_value;
                    let turning = turning;
                    let content_width = content_width;
                    let content_height = content_height;
                    move || {
                        let list = entries.get();
                        let i = index.get().min(list.len().saturating_sub(1));
                        let building_now = building.get();
                        let entry = if building_now { None } else { list.get(i).cloned() };
                        let Some(entry) = entry else {
                            return view()
                                .flex_1()
                                .items_center()
                                .justify_center()
                                .child(text("正在排版…").text_color(palette.muted))
                                .into_element();
                        };
                        let turning_on = turning.get();
                        let w = content_width.get().max(1.0);
                        let h = content_height.get().max(1.0);
                        let live_settings: Value = serde_json::from_str(&props.settings_json.get()).unwrap_or(Value::Null);
                        let palette = Palette::from_json(&serde_json::from_str(&props.palette_json.get()).unwrap_or(Value::Null));
                        let live_fade = live_settings
                            .get("pageAnimation")
                            .and_then(Value::as_str)
                            .map(|a| a == "fade")
                            .unwrap_or(fade_animation);
                        let metrics = page_metrics(&live_settings, w, h);
                        let margin = metrics.margin;
                        let header_h = metrics.header_h;
                        let footer_h = metrics.footer_h;
                        let text_top = metrics.text_top;
                        let text_height = metrics.text_height;
                        let chapters: Value = serde_json::from_str(&props.chapters_json.get()).unwrap_or(json!([]));
                        let wf = w as f32;
                        let prev_entry = if i > 0 {
                            list.get(i - 1).cloned()
                        } else if entry.chapter > 0 {
                            chapter_page_entry(&state, entry.chapter - 1, true)
                        } else {
                            None
                        };
                        let next_entry = if i + 1 < list.len() {
                            list.get(i + 1).cloned()
                        } else {
                            chapter_page_entry(&state, entry.chapter + 1, false)
                        };
                        let active_x = pan_x.mul(if live_fade { 0.0 } else { 1.0 });
                        let active_opacity = fade_value.mul(1.0);
                        let prev_x = if live_fade {
                            pan_x.mul(0.0)
                        } else {
                            pan_x.mul(0.12).sub(wf * 0.12)
                        };
                        let prev_opacity = pan_x.interpolate(&[0.0, wf], &[0.0, 1.0]);
                        let next_x = if live_fade {
                            pan_x.mul(0.0)
                        } else {
                            pan_x.mul(0.12).add(wf * 0.12)
                        };
                        let next_opacity = pan_x.interpolate(&[-wf, 0.0], &[1.0, 0.0]);
                        let cx = cx;
                        let state = state.clone();
                        let build_page = |p: &PageEntry, active: bool, furniture: bool, x: &AnimatedNode, opacity: &AnimatedNode| -> AnyElement {
                            let entry = p.clone();
                            let page_content_height = (p.end - p.start).max(1.0) as f32;
                            let mut page_text = view()
                                .absolute()
                                .left(px(margin as f32))
                                .top(px(text_top as f32))
                                .w(px(metrics.content_width as f32))
                                .h(px(text_height as f32))
                                .overflow_hidden()
                                .selectable(true)
                                .on_text_selection_change(move |event: &TextSelectionEvent| {
                                    cx.emit(PagedEvent::Selection {
                                        chapter: entry.chapter,
                                        text: event.text.clone().into(),
                                        start: event.start.unwrap_or(0) as f64,
                                    });
                                })
                                .selection_menu(vec![
                                    nsh_core::element::desktop::MenuItem::new("高亮").on_select(move || {
                                        cx.emit(PagedEvent::Highlight { chapter: entry.chapter });
                                    }),
                                    nsh_core::element::desktop::MenuItem::new("笔记").on_select(move || {
                                        cx.emit(PagedEvent::Note { chapter: entry.chapter });
                                    }),
                                ]);
                            if active {
                                page_text = page_text.test_id("page-text");
                            }
                            let st_link = state.clone();
                            let st_long = state.clone();
                            let handlers = PageHandlers {
                                link: Rc::new(move |ch, url| {
                                    st_link.borrow_mut().suppress_until = now_ms() + 350.0;
                                    cx.emit(PagedEvent::Link { chapter: ch, url: url.into() });
                                }),
                                link_long: Rc::new(move |ch, url| {
                                    st_long.borrow_mut().suppress_until = now_ms() + 350.0;
                                    cx.emit(PagedEvent::LinkLongPress { chapter: ch, url: url.into() });
                                }),
                                image: Rc::new(move |src, alt| {
                                    cx.emit(PagedEvent::Image { src: src.into(), alt: alt.into() });
                                }),
                            };
                            let children = render_page_content(
                                &p.layout,
                                p.start,
                                p.end,
                                &handlers,
                                p.chapter,
                            );
                            if !children.is_empty() {
                                let mut content = view()
                                    .absolute()
                                    .left(px(0.0))
                                    .top(px(0.0))
                                    .w(px(metrics.content_width as f32))
                                    .h(px(page_content_height))
                                    .overflow_hidden();
                                for child in children {
                                    content = content.child(child);
                                }
                                page_text = page_text.child(content);
                            }
                            let page_percent = {
                                let count = p.page_count.max(1);
                                let ch_count_int = chapters.as_array().map(|a| a.len()).unwrap_or(1).max(1) as u32;
                                let fraction = page_fraction(p.chapter, ch_count_int, p.page_index, count);
                                (((p.chapter as f64 + fraction) / ch_count_int as f64) * 100.0)
                                    .clamp(0.0, 100.0)
                                    .round()
                            };
                            let header_id = if active { "reader-page-header" } else { "reader-page-header-idle" };
                            let footer_id = if active { "reader-page-footer" } else { "reader-page-footer-idle" };
                            let page_id = if active { "reader-page" } else { "reader-page-idle" };
                            let percent_id = if active { "reader-percent" } else { "reader-percent-idle" };
                            let title_id = if active { "reader-page-title" } else { "reader-page-title-idle" };
                            let radius = screen_radius(w, h);
                            let mut layer = view()
                                .absolute()
                                .left(px(0.0))
                                .top(px(0.0))
                                .w(px(w as f32))
                                .h(px(h as f32))
                                .overflow_hidden()
                                .bg(palette.background)
                                .bind_translate_x(x)
                                .bind_opacity(opacity)
                                .test_id(if active { "page-layer" } else { "page-layer-idle" })
                                .child(page_text);
                            if radius > 0.0 {
                                layer = layer
                                    .rounded(px(radius))
                                    .border_curve(BorderCurve::Continuous);
                            }
                            if active && turning_on && !live_fade {
                                let dark = palette.background == Hsla::from(rgb(0x131316));
                                let (ring, soft) = if dark {
                                    (Hsla::from(rgba(0xffffff24)), Hsla::from(rgba(0x0000008c)))
                                } else {
                                    (Hsla::from(rgba(0x0000001a)), Hsla::from(rgba(0x00000047)))
                                };
                                layer = layer.shadow([
                                    BoxShadow {
                                        offset_x: px(0.0),
                                        offset_y: px(0.0),
                                        blur: px(0.0),
                                        spread: px(1.0),
                                        color: ring.into(),
                                        inset: false,
                                    },
                                    BoxShadow {
                                        offset_x: px(0.0),
                                        offset_y: px(0.0),
                                        blur: px(28.0),
                                        spread: px(0.0),
                                        color: soft.into(),
                                        inset: false,
                                    },
                                ]);
                            }
                            if furniture {
                                layer = layer
                                    .child(
                                        view()
                                            .absolute()
                                            .left(px(0.0))
                                            .right(px(0.0))
                                            .top(px(0.0))
                                            .h(px(header_h as f32))
                                            .items_center()
                                            .justify_center()
                                            .test_id(header_id)
                                            .child(
                                                text(props.title.get())
                                                    .allow_font_scaling(false)
                                                    .text_size(px(12.0))
                                                    .line_height(nsh_core::LineHeight::Points(px(16.0)))
                                                    .text_color(palette.muted),
                                            ),
                                    )
                                    .child(
                                        view()
                                            .absolute()
                                            .left(px(0.0))
                                            .right(px(0.0))
                                            .bottom(px(0.0))
                                            .h(px(footer_h as f32))
                                            .flex_row()
                                            .items_center()
                                            .justify_center()
                                            .gap_2()
                                            .test_id(footer_id)
                                            .child(
                                                text(chapter_title(&chapters, p.chapter))
                                                    .allow_font_scaling(false)
                                                    .test_id(title_id)
                                                    .text_size(px(12.0))
                                                    .text_color(palette.muted),
                                            )
                                            .child(
                                                text(format!("{} / {}", p.page_index + 1, p.page_count))
                                                    .allow_font_scaling(false)
                                                    .test_id(page_id)
                                                    .text_size(px(12.0))
                                                    .text_color(palette.muted),
                                            )
                                            .child(
                                                text(format!("{page_percent}%"))
                                                    .allow_font_scaling(false)
                                                    .test_id(percent_id)
                                                    .text_size(px(12.0))
                                                    .text_color(palette.muted),
                                            ),
                                    );
                            }
                            if !active {
                                layer = layer.pointer_events(PointerEvents::None);
                            }
                            layer.into_element()
                        };
                        let mut stack = view()
                            .absolute()
                            .left(px(0.0))
                            .top(px(0.0))
                            .w(px(w as f32))
                            .h(px(h as f32));
                        if live_fade {
                            stack = stack.child(build_page(&entry, true, true, &active_x, &active_opacity));
                            if let Some(prev) = &prev_entry {
                                stack = stack.child(build_page(prev, false, turning_on, &prev_x, &prev_opacity));
                            }
                            if let Some(next) = &next_entry {
                                stack = stack.child(build_page(next, false, turning_on, &next_x, &next_opacity));
                            }
                        } else {
                            if let Some(prev) = &prev_entry {
                                stack = stack.child(build_page(prev, false, turning_on, &prev_x, &prev_opacity));
                            }
                            if let Some(next) = &next_entry {
                                stack = stack.child(build_page(next, false, turning_on, &next_x, &next_opacity));
                            }
                            stack = stack.child(build_page(&entry, true, true, &active_x, &active_opacity));
                        }
                        stack.into_element()
                    }
                })),
        );
    root = root.child(measure.measure_layer());
    // On iOS the left edge belongs to the stack's swipe-back gesture; leave
    // it out of the page pan so the swipe still pops the reader.
    if os() == Os::Ios {
        root = root.child(
            view()
                .absolute()
                .left(px(0.0))
                .top(px(0.0))
                .bottom(px(0.0))
                .w(px(20.0))
                .z_index(10),
        );
    }
    root
}

