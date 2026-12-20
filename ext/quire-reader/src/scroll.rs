//! Pure-Rust seamless scrolling view: chapters sit in a native scroll view;
//! each chapter is laid out once and only the visible primitive range is
//! mounted, so a huge chapter stays virtual without any TSX in the loop.

use crate::measure::{MeasureCoordinator, PendingLayout};
use crate::paged::{chapter_html, chapter_title, layout_options};
use crate::render::{anchor_y, block_y, layout_page_ranges, num, render_page_content, PageHandlers, Palette};
use nsh_core::prelude::*;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const ROW_PADDING_TOP: f64 = 24.0;
const ROW_PADDING_BOTTOM: f64 = 40.0;
const DEFAULT_LAYOUT_HEIGHT: f64 = 800.0;

#[derive(Clone, PartialEq, Props)]
pub struct ScrollViewProps {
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
}

#[derive(Event)]
pub enum ScrollViewEvent {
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
}

#[derive(Clone, PartialEq)]
struct ScrollRow {
    chapter: u32,
    layout: Rc<Value>,
    height: f64,
    offset: f64,
}

struct ScrollChapter {
    raw: String,
    layout: Rc<Value>,
    height: f64,
}


struct ScrollState {
    layouts: HashMap<u32, ScrollChapter>,
    pending: HashMap<u32, PendingLayout>,
    image_sizes: HashMap<String, (f64, f64)>,
    size_loading: HashSet<String>,
    chapter: u32,
    fraction: f64,
    window_lo: u32,
    window_hi: u32,
    chapter_count: u32,
    want_next: bool,
    want_prev: bool,
    pending_scroll: Option<f64>,
    pending_anchor: Option<String>,
    pending_target: Option<Value>,
    last_jump: i64,
    last_metrics: String,
    last_annotations: String,
    last_annotation_revision: u32,
    last_font_revision: u32,
    last_image_rev: u64,
    scroll_y: f64,
    last_scroll_y: f64,
    viewport_h: f64,
    last_chapter: u32,
    last_fraction: f64,
    suppress_until: f64,
    /// Invalidates pending programmatic scroll retries.
    scroll_seq: u64,
    /// The target a programmatic scroll is still trying to reach.
    scroll_target: Option<f64>,
}

fn now_ms() -> f64 {
    nsh_core::time::unix_ms() as f64
}

fn install_layout(
    st: &Rc<RefCell<ScrollState>>,
    image_rev: Signal<u64>,
    ch: u32,
    raw: String,
    html: &str,
    raw_layout: String,
) {
    let parsed: Value = serde_json::from_str(&raw_layout).unwrap_or(Value::Null);
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        return;
    }
    let height = num(&parsed, "height", 1.0).max(1.0);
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
        ch,
        ScrollChapter {
            raw,
            layout: Rc::new(parsed),
            height,
        },
    );
}

/// Native seamless scrolling reading surface.
#[component]
pub fn ScrollView(props: ScrollViewProps, cx: Scope<ScrollViewEvent>) -> impl IntoElement {
    let rows = signal::<Vec<ScrollRow>>(Vec::new());
    let list_width = signal::<f64>(0.0);
    let scroll_y = signal::<f64>(0.0);
    let viewport_sig = signal::<f64>(0.0);
    let rebuild_tick = signal::<u64>(0);
    let image_rev = signal::<u64>(0);
    let measure = MeasureCoordinator::new();
    let scroller = element_ref();
    let state = Rc::new(RefCell::new(ScrollState {
        layouts: HashMap::new(),
        pending: HashMap::new(),
        image_sizes: HashMap::new(),
        size_loading: HashSet::new(),
        chapter: 0,
        fraction: 0.0,
        window_lo: 0,
        window_hi: 0,
        chapter_count: 0,
        want_next: false,
        want_prev: false,
        pending_scroll: Some(0.0),
        pending_anchor: None,
        pending_target: None,
        last_jump: 0,
        last_metrics: String::new(),
        last_annotations: String::new(),
        last_annotation_revision: u32::MAX,
        last_font_revision: u32::MAX,
        last_image_rev: 0,
        scroll_y: 0.0,
        last_scroll_y: 0.0,
        viewport_h: 0.0,
        last_chapter: u32::MAX,
        last_fraction: -1.0,
        suppress_until: 0.0,
        scroll_seq: 0,
        scroll_target: None,
    }));
    {
        let start: Value =
            serde_json::from_str(&props.start_json.get_untracked()).unwrap_or(Value::Null);
        let jump: Value =
            serde_json::from_str(&props.jump_json.get_untracked()).unwrap_or(Value::Null);
        let mut s = state.borrow_mut();
        s.chapter = start.get("chapter").and_then(Value::as_u64).unwrap_or(0) as u32;
        s.fraction = start.get("fraction").and_then(Value::as_f64).unwrap_or(0.0);
        s.window_lo = s.chapter;
        s.window_hi = s.chapter;
        s.pending_scroll = Some(s.fraction);
        s.last_jump = jump.get("seq").and_then(Value::as_i64).unwrap_or(0);
    }

    let rebuild: Rc<dyn Fn()> = Rc::new({
        let st = state.clone();
        let props = props.clone();
        let rows = rows;
        let list_width = list_width;
        let image_rev = image_rev;
        let rebuild_tick = rebuild_tick;
        let measure = measure.clone();
        let cx = cx;
        let scroller = scroller;
        let scroll_y = scroll_y;
        move || {
            let chapters: Value =
                serde_json::from_str(&props.chapters_json.get_untracked()).unwrap_or(json!([]));
            let chapter_count = chapters.as_array().map(|a| a.len()).unwrap_or(0) as u32;
            if chapter_count == 0 {
                return;
            }
            let w = list_width.get_untracked();
            if w < 20.0 {
                return;
            }
            let format = props.format.get_untracked().to_string();
            let settings_json = props.settings_json.get_untracked().to_string();
            let palette_json = props.palette_json.get_untracked().to_string();
            let annotations_json = props.annotations_json.get_untracked().to_string();
            let annotation_revision = props.annotation_revision.get_untracked();
            let font_revision = props.font_revision.get_untracked();
            let img_rev = image_rev.get_untracked();
            let settings: Value = serde_json::from_str(&settings_json).unwrap_or(Value::Null);
            let palette: Value = serde_json::from_str(&palette_json).unwrap_or(Value::Null);
            let annotations: Value =
                serde_json::from_str(&annotations_json).unwrap_or(Value::Null);
            let margin = num(&settings, "pageMargin", 20.0).clamp(8.0, 48.0);
            let content_width = (w - margin * 2.0).max(1.0);
            let layout_height = {
                let h = st.borrow().viewport_h;
                if h > 1.0 { h.round() } else { DEFAULT_LAYOUT_HEIGHT }
            };
            let metrics = format!("{settings_json}|{palette_json}|{content_width}|{layout_height}");
            let reset_layouts = {
                let mut s = st.borrow_mut();
                let changed = s.last_metrics != metrics
                    || s.last_annotations != annotations_json
                    || s.last_annotation_revision != annotation_revision
                    || s.last_font_revision != font_revision
                    || s.last_image_rev != img_rev;
                if changed {
                    let focus = s.chapter;
                    s.layouts.clear();
                    s.pending.clear();
                    s.window_lo = focus;
                    s.window_hi = focus;
                    s.want_next = false;
                    s.want_prev = false;
                    s.pending_scroll = Some(s.fraction);
                    s.pending_anchor = None;
                    s.pending_target = None;
                    s.scroll_seq = s.scroll_seq.wrapping_add(1);
                    s.scroll_target = None;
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
            let texts: Value =
                serde_json::from_str(&props.chapters_text_json.get_untracked())
                    .unwrap_or(json!({}));
            st.borrow_mut().chapter_count = chapter_count;
            let (chapter, lo_now, hi_now) = {
                let s = st.borrow();
                (
                    s.chapter.min(chapter_count - 1),
                    s.window_lo.min(chapter_count - 1),
                    s.window_hi.min(chapter_count - 1),
                )
            };
            let mut to_load: Vec<u32> = Vec::new();
            let mut want_chapter = |ch: u32| {
                if ch < chapter_count && !to_load.contains(&ch) {
                    to_load.push(ch);
                }
            };
            if chapter > 0 {
                want_chapter(chapter - 1);
            }
            want_chapter(chapter);
            if chapter + 1 < chapter_count {
                want_chapter(chapter + 1);
            }
            if lo_now > 0 {
                want_chapter(lo_now - 1);
            }
            if hi_now + 1 < chapter_count {
                want_chapter(hi_now + 1);
            }
            let mut missing_any = false;
            for ch in to_load {
                let raw = texts
                    .get(ch.to_string())
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if raw.is_empty() {
                    cx.emit(ScrollViewEvent::NeedChapter { chapter: ch });
                    missing_any = true;
                    continue;
                }
                let need = {
                    let s = st.borrow();
                    !s.layouts.get(&ch).map(|c| c.raw == raw).unwrap_or(false)
                };
                if !need {
                    continue;
                }
                let pending = st.borrow().pending.get(&ch).cloned();
                if let Some(pending) = pending {
                    if pending.raw != raw {
                        st.borrow_mut().pending.remove(&ch);
                    } else if let Some(measurements) = measure.take_ready(pending.job_id) {
                        let raw_layout = quire_layout::api::layout_html_measured(
                            &pending.html,
                            &pending.options,
                            &measurements,
                        );
                        install_layout(&st, image_rev, ch, raw, &pending.html, raw_layout);
                        st.borrow_mut().pending.remove(&ch);
                        continue;
                    } else {
                        continue;
                    }
                }
                let (html, sheets) = chapter_html(&format, &chapter_title(&chapters, ch), &raw);
                let sizes = st.borrow().image_sizes.clone();
                let options = layout_options(
                    &settings,
                    &palette,
                    &annotations,
                    ch,
                    content_width,
                    layout_height,
                    &sheets,
                    &sizes,
                    false,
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
                            ch,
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
                        install_layout(&st, image_rev, ch, raw, &html, raw_layout);
                    }
                } else {
                    let raw_layout =
                        quire_layout::api::layout_html_measured(&html, &options, "{}");
                    install_layout(&st, image_rev, ch, raw, &html, raw_layout);
                }
            }
            measure.poll();
            let focus = st.borrow().chapter.min(chapter_count - 1);
            // Focus's layout must exist before rows can be placed.
            if !st.borrow().layouts.contains_key(&focus) {
                return;
            }
            let viewport_now = st.borrow().viewport_h.max(1.0);
            let pending_now = {
                let s = st.borrow();
                s.pending_scroll.is_some()
                    || s.pending_anchor.is_some()
                    || s.pending_target.is_some()
            };
            let mut preserve_target: Option<f64> = None;
            let mut prev_missing: Option<u32> = None;
            let mut next_missing: Option<u32> = None;
            let mut schedule_more = false;
            {
                let mut s = st.borrow_mut();
                if s.window_lo > focus {
                    s.window_lo = focus;
                }
                if s.window_hi < focus {
                    s.window_hi = focus;
                }
                // Keep a previous chapter mounted whenever we land at the
                // start of a chapter, so an upward swipe can always reach it.
                let near_top = s.scroll_y <= 32.0 || s.want_prev;
                if s.window_lo > 0 && (pending_now || near_top) {
                    let prev = s.window_lo - 1;
                    if let Some(loaded) = s.layouts.get(&prev) {
                        let h = loaded.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
                        if !pending_now {
                            preserve_target = Some(s.scroll_y + h);
                        }
                        s.window_lo = prev;
                        s.want_prev = false;
                    } else {
                        prev_missing = Some(prev);
                    }
                }
                // Extend ahead until there is at least a screen and some
                // overscan below the current reading position, so a short
                // chapter never ends at an unscrollable edge.
                let mut planned_y = match s.scroll_target {
                    Some(target) => target.max(s.scroll_y),
                    None => s.scroll_y,
                };
                if pending_now {
                    let focus_offset: f64 = (s.window_lo..focus)
                        .filter_map(|ch| s.layouts.get(&ch))
                        .map(|l| l.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM)
                        .sum();
                    let focus_height = s
                        .layouts
                        .get(&focus)
                        .map(|l| l.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM)
                        .unwrap_or(0.0);
                    let focus_layout = s.layouts.get(&focus).map(|l| l.layout.clone());
                    let mut placed = None;
                    if let Some(target) = s.pending_target.as_ref() {
                        if let (Some(layout), Some(block)) =
                            (focus_layout.as_ref(), target.get("blockId").and_then(Value::as_str))
                        {
                            let off =
                                target.get("blockOffset").and_then(Value::as_u64).unwrap_or(0)
                                    as usize;
                            if let Some(y) = block_y(layout, block, off) {
                                placed = Some(focus_offset + ROW_PADDING_TOP + y);
                            }
                        }
                    }
                    if placed.is_none() {
                        if let (Some(layout), Some(anchor)) =
                            (focus_layout.as_ref(), s.pending_anchor.as_ref())
                        {
                            if let Some(y) = anchor_y(layout, anchor) {
                                placed = Some(focus_offset + ROW_PADDING_TOP + y);
                            }
                        }
                    }
                    if placed.is_none() {
                        if let Some(fraction) = s.pending_scroll {
                            let scrollable = (focus_height - viewport_now).max(0.0);
                            placed = Some(focus_offset + fraction.clamp(0.0, 1.0) * scrollable);
                        }
                    }
                    if let Some(y) = placed {
                        planned_y = y.max(0.0);
                    }
                }
                let target = planned_y + viewport_now + 600.0;
                let mut total = 0.0;
                for ch in s.window_lo..=s.window_hi {
                    if let Some(loaded) = s.layouts.get(&ch) {
                        total += loaded.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
                    }
                }
                while s.window_hi + 1 < chapter_count && total < target {
                    let next = s.window_hi + 1;
                    if let Some(loaded) = s.layouts.get(&next) {
                        total += loaded.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
                        s.window_hi = next;
                        s.want_next = false;
                    } else {
                        next_missing = Some(next);
                        break;
                    }
                }
            }
            if let Some(prev) = prev_missing {
                cx.emit(ScrollViewEvent::NeedChapter { chapter: prev });
            }
            if let Some(next) = next_missing {
                let ready = texts
                    .get(next.to_string())
                    .and_then(Value::as_str)
                    .map(|raw| !raw.is_empty())
                    .unwrap_or(false);
                if !ready {
                    cx.emit(ScrollViewEvent::NeedChapter { chapter: next });
                } else if !st.borrow().pending.contains_key(&next) {
                    // The raw chapter just became available after the load
                    // pass above: rebuild once more to lay it out and extend.
                    // A pending native measurement wakes us through `tick`.
                    schedule_more = true;
                }
            }
            if schedule_more {
                rebuild_tick.set(rebuild_tick.get_untracked() + 1);
            }
            let mut s = st.borrow_mut();
            let lo = s.window_lo;
            let hi = s.window_hi.min(chapter_count - 1);
            let mut list = Vec::new();
            let mut offset = 0.0;
            for ch in lo..=hi {
                let Some(loaded) = s.layouts.get(&ch) else {
                    break;
                };
                let height = loaded.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
                list.push(ScrollRow {
                    chapter: ch,
                    layout: loaded.layout.clone(),
                    height,
                    offset,
                });
                offset += height;
            }
            let pending = s.pending_scroll.take();
            let had_pending = pending.is_some()
                || s.pending_anchor.is_some()
                || s.pending_target.is_some()
                || preserve_target.is_some();
            let anchor = s.pending_anchor.take();
            let target = s.pending_target.take();
            let viewport = s.viewport_h;
            let focus_row = list.iter().find(|r| r.chapter == focus).cloned();
            drop(s);
            if list.is_empty() {
                return;
            }
            rows.set(list.clone());
            if !had_pending {
                let (sy, vp) = {
                    let s = st.borrow();
                    (s.scroll_y, s.viewport_h.max(1.0))
                };
                let center = sy + 1.0;
                let active = list
                    .iter()
                    .find(|r| center < r.offset + r.height)
                    .unwrap_or(list.last().unwrap());
                let scrollable = (active.height - viewport.max(1.0)).max(1.0);
                let local = ((sy - active.offset) / scrollable).clamp(0.0, 1.0);
                let mut s = st.borrow_mut();
                if s.last_chapter != active.chapter || (local - s.last_fraction).abs() > 0.002 {
                    s.last_chapter = active.chapter;
                    s.last_fraction = local;
                    s.chapter = active.chapter;
                    s.fraction = local;
                    drop(s);
                    cx.emit(ScrollViewEvent::Position {
                        chapter: active.chapter,
                        fraction: local,
                    });
                }
            }
            if let Some(row) = focus_row {
                let mut desired = None;
                if let Some(target) = target {
                    if let Some(block) = target.get("blockId").and_then(Value::as_str) {
                        let off =
                            target.get("blockOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
                        if let Some(y) = block_y(&row.layout, block, off) {
                            desired = Some(row.offset + ROW_PADDING_TOP + y);
                        }
                    }
                }
                if desired.is_none() {
                    if let Some(anchor) = anchor {
                        if let Some(y) = anchor_y(&row.layout, &anchor) {
                            desired = Some(row.offset + ROW_PADDING_TOP + y);
                        }
                    }
                }
                if desired.is_none() {
                    if let Some(fraction) = pending {
                        let scrollable = (row.height - viewport.max(1.0)).max(0.0);
                        desired = Some(row.offset + fraction * scrollable);
                    }
                }
                if let Some(y) = preserve_target {
                    desired = Some(y);
                }
                if let Some(y) = desired {
                    let total = list
                        .last()
                        .map(|r| r.offset + r.height)
                        .unwrap_or(0.0);
                    let max_scroll = (total - viewport.max(1.0)).max(0.0);
                    let raw = y.max(0.0);
                    let at_end = list
                        .last()
                        .map_or(true, |r| r.chapter + 1 >= chapter_count);
                    // Clamp when the whole tail is mounted; otherwise the
                    // target may still need rows that are loading below, and
                    // clamping to today's partial height would leave the
                    // chapter start above the viewport (or below it).
                    let y = if at_end || raw <= max_scroll {
                        raw.min(max_scroll)
                    } else {
                        raw
                    };
                    let seq = {
                        let mut s = st.borrow_mut();
                        let already_there =
                            (s.scroll_y - y).abs() < 0.5 && s.scroll_target.is_none();
                        s.scroll_seq = s.scroll_seq.wrapping_add(1);
                        s.scroll_target = if already_there { None } else { Some(y) };
                        s.scroll_y = y;
                        s.scroll_seq
                    };
                    scroll_y.set(y);
                    // Send the target in the same commit that mounts the rows.
                    // If the rows are not measured yet the scroll view reports
                    // it through `on_scroll`, which chases `scroll_target`
                    // until it lands (see below). A newer jump or layout bumps
                    // `scroll_seq`, cancelling any older target.
                    scroller.scroll_to(Point::new(px(0.0), px(y as f32)), false);
                }
            }
            // If an earlier jump is still waiting for the rows that give the
            // target its full height, re-send it after every layout pass until
            // `on_scroll` reports it landed.
            if let Some(target) = st.borrow().scroll_target {
                scroller.scroll_to(Point::new(px(0.0), px(target as f32)), false);
            }
            if missing_any {
                // Missing neighbours will trigger another revision pass.
            }
            let _ = (&annotations, &layout_page_ranges);
        }
    });

    // Native measurement progress wakes layout again.
    {
        let rebuild = rebuild.clone();
        let measure = measure.clone();
        effect(move || {
            let _ = measure.tick.get();
            rebuild();
        });
    }

    // Continue filling the viewport after a layout pass extended the window.
    {
        let rebuild = rebuild.clone();
        let tick = rebuild_tick;
        effect(move || {
            let _ = tick.get();
            rebuild();
        });
    }

    // Layout/reactive effects.
    {
        let props = props.clone();
        let rebuild = rebuild.clone();
        let width = list_width;
        let image_rev = image_rev;
        let st = state.clone();
        effect(move || {
            let _ = props.revision.get();
            let _ = props.chapters_text_json.get();
            let _ = props.settings_json.get();
            let _ = props.palette_json.get();
            let _ = props.annotations_json.get();
            let _ = props.annotation_revision.get();
            let _ = props.font_revision.get();
            let _ = width.get();
            let _ = image_rev.get();
            let _ = st.borrow().chapter;
            rebuild();
        });
    }
    {
        let props = props.clone();
        let st = state.clone();
        let rebuild = rebuild.clone();
        let cx = cx;
        effect(move || {
            let jump_raw = props.jump_json.get();
            let jump: Value = serde_json::from_str(&jump_raw).unwrap_or(Value::Null);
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
                s.window_lo = chapter;
                s.window_hi = chapter;
                s.want_next = false;
                s.want_prev = false;
                s.pending_scroll = Some(fraction);
                s.pending_anchor = jump.get("anchor").and_then(Value::as_str).map(str::to_string);
                s.pending_target = jump.get("target").cloned();
                s.scroll_seq = s.scroll_seq.wrapping_add(1);
                s.scroll_target = None;
            }
            cx.emit(ScrollViewEvent::NeedChapter { chapter });
            rebuild();
        });
    }

    let palette = Palette::from_json(
        &serde_json::from_str(&props.palette_json.get_untracked()).unwrap_or(Value::Null),
    );
    // Scroll handler: update place and ask for the next chapter near the end.
    let on_scroll = {
        let st = state.clone();
        let scroller = scroller;
        let rows = rows;
        let scroll_y = scroll_y;
        let rebuild = rebuild.clone();
        let cx = cx;
        move |event: &ScrollEvent| {
            let y = event.offset.y.0 as f64;
            let content_h = event.content_size.height.0 as f64;
            let viewport_event = event.size.height.0 as f64;
            scroll_y.set(y);
            let list = rows.get_untracked();
            if list.is_empty() {
                return;
            }
            let total: f64 = list.last().map(|r| r.offset + r.height).unwrap_or(0.0);
            let viewport = st.borrow().viewport_h.max(1.0).max(viewport_event);
            // A programmatic scroll scheduled before the rows committed: once
            // the scroll view reports enough content, keep chasing the target
            // until it is actually reached.
            let mut retry: Option<(u64, f64)> = None;
            {
                let mut s = st.borrow_mut();
                if let Some(target) = s.scroll_target {
                    let max_y = (content_h - viewport_event.max(1.0)).max(0.0);
                    if max_y + 1.5 >= target && (y - target).abs() <= 1.5 {
                        s.scroll_target = None;
                        s.scroll_seq = s.scroll_seq.wrapping_add(1);
                    } else if max_y > 0.5 {
                        let effective = target.min(max_y).max(0.0);
                        if (y - effective).abs() > 1.5 {
                            retry = Some((s.scroll_seq, effective));
                        }
                    }
                }
            }
            if let Some((seq, target)) = retry {
                let active = {
                    let s = st.borrow();
                    s.scroll_seq == seq && s.scroll_target.is_some()
                };
                if active {
                    scroller.scroll_to(Point::new(px(0.0), px(target as f32)), false);
                }
            }
            if st.borrow().scroll_target.is_some() {
                // A jump is still being chased as the rows around it mount.
                // Keep the physical offset current for culling/layout, but do
                // not report the half-way position as the reading place.
                let mut s = st.borrow_mut();
                s.last_scroll_y = y;
                s.scroll_y = y;
                return;
            }
            let center = y + 1.0;
            // A short final chapter can sit entirely in the last viewport
            // without ever reaching the top edge. Reading progress at the
            // bottom belongs to that chapter, and a chapter shorter than the
            // viewport counts as finished once the bottom is reached.
            let at_bottom = total > viewport + 0.5 && y + viewport + 0.5 >= total;
            let row = if at_bottom {
                list.last().unwrap()
            } else {
                list.iter()
                    .find(|r| center < r.offset + r.height)
                    .unwrap_or(list.last().unwrap())
            };
            let scrollable = (row.height - viewport.max(1.0)).max(1.0);
            let local = if at_bottom {
                ((y + viewport - row.offset) / row.height.max(1.0)).clamp(0.0, 1.0)
            } else {
                ((y - row.offset) / scrollable).clamp(0.0, 1.0)
            };
            let mut s = st.borrow_mut();
            let previous_y = s.last_scroll_y;
            s.last_scroll_y = y;
            s.scroll_y = y;
            s.chapter = row.chapter;
            s.fraction = local;
            if s.last_chapter != row.chapter || (local - s.last_fraction).abs() > 0.002 {
                s.last_chapter = row.chapter;
                s.last_fraction = local;
                drop(s);
                cx.emit(ScrollViewEvent::Position {
                    chapter: row.chapter,
                    fraction: local,
                });
            } else {
                drop(s);
            }
            let s = st.borrow();
            let _ = previous_y;
            let near_bottom = y + viewport + 600.0 >= total;
            let near_top = y <= 32.0;
            let hi = s.window_hi;
            let lo = s.window_lo;
            let count = s.chapter_count;
            let want = near_bottom && hi + 1 < count;
            let want_prev = near_top && lo > 0;
            drop(s);
            if want {
                st.borrow_mut().want_next = true;
                rebuild();
            }
            if want_prev {
                st.borrow_mut().want_prev = true;
                rebuild();
            }
        }
    };

    let scroll_inset = {
        let safe = safe_area();
        EdgeInsets {
            top: px(safe.top.0),
            right: px(0.0),
            bottom: px(safe.bottom.0),
            left: px(0.0),
        }
    };

    let scroll_view = scroll()
        .flex_1()
        .test_id("reader-scroll")
        .content_inset(scroll_inset)
        .element_ref(&scroller)
        .on_scroll(on_scroll)
        .on_layout({
            let width = list_width;
            let viewport_sig = viewport_sig;
            let st = state.clone();
            let rebuild = rebuild.clone();
            move |bounds: &Bounds<Points>| {
                let w = bounds.size.width.0 as f64;
                let h = bounds.size.height.0 as f64;
                st.borrow_mut().viewport_h = h;
                let old_h = viewport_sig.get_untracked();
                viewport_sig.set(h);
                let width_changed = (w - width.get_untracked()).abs() > 0.5 && w > 1.0;
                if width_changed {
                    width.set(w);
                }
                if width_changed || (h - old_h).abs() > 0.5 {
                    rebuild();
                }
            }
        })
        .child(
            view()
                .flex_col()
                .child(dynamic({
                    let rows = rows;
                    let scroll_y = scroll_y;
                    let viewport_sig = viewport_sig;
                    let palette = palette.clone();
                    let props = props.clone();
                    let state = state.clone();
                    let cx = cx;
                    move || {
                        let list = rows.get();
                        let palette = Palette::from_json(
                            &serde_json::from_str(&props.palette_json.get()).unwrap_or(Value::Null),
                        );
                        let live_settings: Value = serde_json::from_str(&props.settings_json.get()).unwrap_or(Value::Null);
                        let margin = num(&live_settings, "pageMargin", 20.0).clamp(8.0, 48.0);
                        let mut out: Vec<AnyElement> = Vec::new();
                        for row in list {
                            let layout_height = (row.height - ROW_PADDING_TOP - ROW_PADDING_BOTTOM)
                                .max(1.0);
                            let layout_width = num(&row.layout, "width", 1.0).max(1.0);
                            let palette = palette.clone();
                            let props = props.clone();
                            let state = state.clone();
                            let cx = cx;
                            let visible = dynamic({
                                let row = row.clone();
                                let palette = palette.clone();
                                let props = props.clone();
                                let state = state.clone();
                                let viewport_sig = viewport_sig;
                                let scroll_y = scroll_y;
                                let cx = cx;
                                move || {
                                    let y = scroll_y.get();
                                    let viewport = viewport_sig.get().max(1.0);
                                    let local_top = y - row.offset - ROW_PADDING_TOP;
                                    let top = (local_top - 500.0).max(0.0);
                                    let bottom = (local_top + viewport + 500.0).min(layout_height);
                                    if bottom <= top {
                                        return view().into_element();
                                    }
                                    let handlers = PageHandlers {
                                        link: {
                                            let st = state.clone();
                                            Rc::new(move |ch, url| {
                                                st.borrow_mut().suppress_until = now_ms() + 350.0;
                                                cx.emit(ScrollViewEvent::Link {
                                                    chapter: ch,
                                                    url: url.into(),
                                                });
                                            })
                                        },
                                        link_long: {
                                            let st = state.clone();
                                            Rc::new(move |ch, url| {
                                                st.borrow_mut().suppress_until = now_ms() + 350.0;
                                                cx.emit(ScrollViewEvent::LinkLongPress {
                                                    chapter: ch,
                                                    url: url.into(),
                                                });
                                            })
                                        },
                                        image: Rc::new(move |src, alt| {
                                            cx.emit(ScrollViewEvent::Image {
                                                src: src.into(),
                                                alt: alt.into(),
                                            });
                                        }),
                                    };
                                    let children = render_page_content(
                                        &row.layout,
                                        top,
                                        bottom,
                                        &handlers,
                                        row.chapter,
                                    );
                                    let mut content = view()
                                        .absolute()
                                        .left(px(0.0))
                                        .top(px(top as f32))
                                        .w(px(layout_width as f32))
                                        .h(px((bottom - top).max(1.0) as f32));
                                    for child in children {
                                        content = content.child(child);
                                    }
                                    content.into_element()
                                }
                            });
                            let mut selectable = view()
                                .flex_none()
                                .w_full()
                                .selectable(true)
                                .test_id(&format!("chapter-select-{}", row.chapter))
                                .on_text_selection_change({
                                    let cx = cx;
                                    let chapter = row.chapter;
                                    move |event: &TextSelectionEvent| {
                                        cx.emit(ScrollViewEvent::Selection {
                                            chapter,
                                            text: event.text.clone().into(),
                                            start: event.start.unwrap_or(0) as f64,
                                        });
                                    }
                                })
                                .selection_menu({
                                    let cx1 = cx;
                                    let cx2 = cx;
                                    let chapter = row.chapter;
                                    vec![
                                        nsh_core::element::desktop::MenuItem::new("高亮")
                                            .on_select(move || {
                                                cx1.emit(ScrollViewEvent::Highlight { chapter });
                                            }),
                                        nsh_core::element::desktop::MenuItem::new("笔记")
                                            .on_select(move || {
                                                cx2.emit(ScrollViewEvent::Note { chapter });
                                            }),
                                    ]
                                });
                            let row_view = view()
                                .w_full()
                                .h(px(row.height as f32))
                                .flex_col()
                                .pt(px(ROW_PADDING_TOP as f32))
                                .pb(px(ROW_PADDING_BOTTOM as f32))
                                .px(px(margin as f32))
                                .test_id(&format!("chapter-row-{}", row.chapter))
                                .child(
                                    view()
                                        .relative()
                                        .w(px(layout_width as f32))
                                        .h(px(layout_height as f32))
                                        .child(visible)
                                        .into_element(),
                                );
                            // Wrap in selectable view to keep chapter selection.
                            selectable = selectable.child(row_view.into_element());
                            out.push(selectable.into_element());
                        }
                        view().flex_col().children(out).into_element()
                    }
                })),
        );
    view()
        .flex_1()
        .relative()
        .child(scroll_view)
        .child(measure.measure_layer())
}
