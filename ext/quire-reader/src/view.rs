use crate::chapter::{
    apply_chapter_json, chapter_has_text, ensure_chapter_loaded, now_ms, typography_key,
    ChapterStore, EnsureOutcome, LoadedChapter,
};
use crate::host::{
    bind_chapter_effects, bind_measure_and_image_effects, chapter_count, json_or_null,
    page_handlers, page_margin, parse_jump, ReaderAction,
};
use crate::measure::MeasureCoordinator;
use crate::render::{
    anchor_y, block_y, render_page_content, selection_payload, PageHandlers, Palette,
    RenderIndex, VisiblePrimitives,
};
use nsh_core::platform::Os;
use nsh_core::prelude::*;
use quire_content::metrics;
use quire_layout::model::LayoutOutput;
use serde_json::Value;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

const ROW_PADDING_TOP: f64 = 16.0;
const ROW_PADDING_BOTTOM: f64 = 16.0;
const DEFAULT_LAYOUT_HEIGHT: f64 = 800.0;
const RENDER_CHUNK: f64 = 512.0;
const RENDER_BEHIND: f64 = 1024.0;
const RENDER_AHEAD: f64 = 2048.0;
const PRELOAD_DISTANCE: f64 = 3000.0;
const HEADER_HEIGHT: f64 = 44.0;
const FOOTER_HEIGHT: f64 = 30.0;

#[derive(Clone, PartialEq, Props)]
pub struct ReaderViewProps {
    pub title: Prop<SharedString>,
    pub book_dir: Prop<SharedString>,
    pub chapters_json: Prop<SharedString>,
    pub chapter_update_json: Prop<SharedString>,
    pub format: Prop<SharedString>,
    pub settings_json: Prop<SharedString>,
    pub palette_json: Prop<SharedString>,
    pub annotations_json: Prop<SharedString>,
    pub jump_json: Prop<SharedString>,
    pub command_json: Prop<SharedString>,
    pub font_revision: Prop<u32>,
}

#[derive(Event)]
pub enum ReaderEvent {
    Position { chapter: u32, fraction: f64 },
    NeedChapter { chapter: u32 },
    Link { chapter: u32, url: SharedString },
    LinkAction { chapter: u32, url: SharedString, action: SharedString },
    Image { src: SharedString, alt: SharedString },
    Selection {
        chapter: u32,
        text: SharedString,
        start: f64,
        block_id: SharedString,
        block_offset: f64,
        end_block_id: SharedString,
        end_block_offset: f64,
    },
    Highlight { chapter: u32 },
    Note { chapter: u32 },
    AnnotationAction { id: SharedString, action: SharedString },
    Turn,
    Chrome,
}

#[derive(Clone, PartialEq)]
struct ChapterRow {
    chapter: u32,
    layout: Rc<LayoutOutput>,
    index: Rc<RenderIndex>,
    height: f64,
    offset: f64,
}

impl ChapterRow {
    fn new(chapter: u32, loaded: &LoadedChapter, offset: f64) -> Self {
        let height = loaded.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
        Self {
            chapter,
            layout: loaded.layout.clone(),
            index: loaded.index.clone(),
            height,
            offset,
        }
    }
}

struct ChunkSlot {
    top: f64,
    bottom: f64,
    active: Signal<bool>,
}

type ChunkMap = Rc<RefCell<HashMap<u32, Rc<Vec<ChunkSlot>>>>>;

#[derive(Clone, PartialEq)]
struct PageEntry {
    chapter: u32,
    page_index: usize,
    page_count: usize,
    layout: Rc<LayoutOutput>,
    index: Rc<RenderIndex>,
    start: f64,
    end: f64,
}

struct AnimState {
    token: u64,
    active: bool,
    dir: i32,
}

struct PageMetrics {
    margin: f64,
    content_width: f64,
    header_h: f64,
    footer_h: f64,
    text_top: f64,
    text_height: f64,
}

struct ReaderState {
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
    last_command: i64,
    scroll_y: f64,
    viewport_h: f64,
    last_chapter: u32,
    last_fraction: f64,
    suppress_until: f64,
    scroll_seq: u64,
    scroll_target: Option<f64>,
}

impl ReaderState {
    fn set_chapter(&mut self, chapter: u32, fraction: f64) {
        self.chapter = chapter;
        self.fraction = fraction;
        self.window_lo = chapter;
        self.window_hi = chapter;
        self.want_next = false;
        self.want_prev = false;
        self.pending_scroll = None;
        self.pending_anchor = None;
        self.pending_target = None;
        self.scroll_target = None;
        self.scroll_seq = self.scroll_seq.wrapping_add(1);
    }
}

fn settings_mode(settings: &Value) -> &str {
    settings
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("scroll")
}

fn page_metrics(settings: &Value, width: f64, height: f64) -> PageMetrics {
    let safe = safe_area();
    let margin = page_margin(settings).min(width * 0.25);
    let content_width = (width - margin * 2.0).max(1.0);
    let header_h = safe.top.0 as f64 + HEADER_HEIGHT;
    let footer_h = safe.bottom.0 as f64 + FOOTER_HEIGHT;
    let text_top = header_h;
    let text_height = (height - header_h - footer_h).max(1.0);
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
        Os::Ios if phone && (safe.top.0 as f64 >= 44.0 || safe.bottom.0 as f64 >= 34.0) => 44.0,
        Os::Ios if !phone && safe.top.0 > 0.0 => 18.0,
        Os::Android if phone && safe.top.0 as f64 > 20.0 => 28.0,
        _ => 0.0,
    }
}

fn loaded_page_ranges(loaded: &LoadedChapter) -> Vec<(f64, f64)> {
    quire_layout::pager::page_ranges(&loaded.layout.flow, loaded.reference_height)
        .into_iter()
        .map(|page| (page.start, page.end.max(page.start + 1.0)))
        .collect()
}

fn page_entry(
    store: &Rc<RefCell<ChapterStore>>,
    chapter: u32,
    index: usize,
) -> Option<PageEntry> {
    let s = store.borrow();
    let loaded = s.layouts.get(&chapter)?;
    let pages = loaded_page_ranges(loaded);
    let count = pages.len().max(1);
    let p = index.min(count - 1);
    let (start, end) = *pages.get(p)?;
    Some(PageEntry {
        chapter,
        page_index: p,
        page_count: count,
        layout: loaded.layout.clone(),
        index: loaded.index.clone(),
        start,
        end,
    })
}

fn chapter_page_entry(
    store: &Rc<RefCell<ChapterStore>>,
    chapter: u32,
    last: bool,
) -> Option<PageEntry> {
    let count = {
        let s = store.borrow();
        let loaded = s.layouts.get(&chapter)?;
        loaded_page_ranges(loaded).len().max(1)
    };
    page_entry(store, chapter, if last { count - 1 } else { 0 })
}

struct PageStep {
    chapter: u32,
    page: Option<usize>,
    fraction: f64,
}

fn page_step(
    st: &Rc<RefCell<ReaderState>>,
    store: &Rc<RefCell<ChapterStore>>,
    page_index: Signal<usize>,
    dir: i32,
    total: u32,
) -> Option<PageStep> {
    let entry = page_entry(store, st.borrow().chapter, page_index.get_untracked())?;
    let page = if dir > 0 {
        if entry.page_index + 1 < entry.page_count {
            Some(entry.page_index + 1)
        } else if entry.chapter + 1 < total {
            return Some(PageStep { chapter: entry.chapter + 1, page: None, fraction: 0.0 });
        } else {
            return None;
        }
    } else if entry.page_index > 0 {
        Some(entry.page_index - 1)
    } else if entry.chapter > 0 {
        return Some(PageStep { chapter: entry.chapter - 1, page: None, fraction: 1.0 });
    } else {
        return None;
    };
    let page = page?;
    Some(PageStep {
        chapter: entry.chapter,
        page: Some(page),
        fraction: page_fraction(entry.chapter, total, page, entry.page_count),
    })
}

fn layout_spec(
    settings: &Value,
    width: f64,
    height: f64,
    viewport_h: f64,
    font_revision: u32,
) -> (f64, f64, f64, String) {
    if settings_mode(settings) == "paged" {
        let metrics = page_metrics(settings, width, height);
        let key = typography_key(settings, metrics.content_width, metrics.text_height, font_revision);
        return (metrics.margin, metrics.content_width, metrics.text_height, key);
    }
    let margin = page_margin(settings);
    let content_width = (width - margin * 2.0).max(1.0);
    let layout_height = if viewport_h > 1.0 { viewport_h.round() } else { DEFAULT_LAYOUT_HEIGHT };
    let key = typography_key(settings, content_width, layout_height, font_revision);
    (margin, content_width, layout_height, key)
}

fn page_fraction(chapter: u32, chapter_count: u32, page_index: usize, page_count: usize) -> f64 {
    if page_count <= 1 {
        if chapter + 1 >= chapter_count { 1.0 } else { 0.0 }
    } else {
        page_index as f64 / (page_count - 1) as f64
    }
}


fn place_y(layout: &LayoutOutput, anchor: Option<&str>, target: Option<&Value>) -> Option<f64> {
    if let Some(target) = target {
        if let Some(block) = target.get("blockId").and_then(Value::as_str) {
            let off = target.get("blockOffset").and_then(Value::as_u64).unwrap_or(0) as usize;
            if let Some(y) = block_y(layout, block, off) {
                return Some(y);
            }
        }
    }
    anchor.and_then(|anchor| anchor_y(layout, anchor))
}

fn page_for_y(pages: &[(f64, f64)], y: f64) -> usize {
    pages
        .iter()
        .position(|(_, end)| y < end - 0.5)
        .unwrap_or_else(|| pages.len().saturating_sub(1))
}

fn reader_handlers(state: Rc<RefCell<ReaderState>>, cx: Scope<ReaderEvent>) -> PageHandlers {
    page_handlers(
        move || state.borrow_mut().suppress_until = now_ms() + 350.0,
        move |action| match action {
            ReaderAction::Link { chapter, url } => cx.emit(ReaderEvent::Link { chapter, url }),
            ReaderAction::LinkAction { chapter, url, action } => {
                cx.emit(ReaderEvent::LinkAction { chapter, url, action });
            }
            ReaderAction::Image { src, alt } => cx.emit(ReaderEvent::Image { src, alt }),
            ReaderAction::AnnotationAction { id, action } => {
                cx.emit(ReaderEvent::AnnotationAction { id, action });
            }
        },
    )
}

fn selection_menu(cx: Scope<ReaderEvent>, chapter: u32) -> Vec<nsh_core::element::desktop::MenuItem> {
    let cx1 = cx;
    let cx2 = cx;
    vec![
        nsh_core::element::desktop::MenuItem::new("高亮")
            .on_select(move || cx1.emit(ReaderEvent::Highlight { chapter })),
        nsh_core::element::desktop::MenuItem::new("笔记")
            .on_select(move || cx2.emit(ReaderEvent::Note { chapter })),
    ]
}

fn emit_selection(
    cx: Scope<ReaderEvent>,
    chapter: u32,
    layout: &LayoutOutput,
    blocks: &[usize],
    event: &TextSelectionEvent,
) {
    let payload = selection_payload(layout, blocks, event);
    cx.emit(ReaderEvent::Selection {
        chapter,
        text: payload.text,
        start: payload.start,
        block_id: payload.block_id,
        block_offset: payload.block_offset,
        end_block_id: payload.end_block_id,
        end_block_offset: payload.end_block_offset,
    });
}

fn snap_back(pan_x: AnimatedValue, turning: Signal<bool>) {
    spawn(async move {
        let _ = pan_x
            .timing(0.0, 160.0, Easing::Curve(Curve::Cubic, EaseMode::Out))
            .await;
        turning.set(false);
    });
}

fn update_render_chunks(rows: &[ChapterRow], chunks: &ChunkMap, y: f64, viewport: f64) {
    let lo = y - RENDER_BEHIND;
    let hi = y + viewport.max(1.0) + RENDER_AHEAD;
    let map = chunks.borrow();
    for row in rows {
        let Some(slots) = map.get(&row.chapter) else {
            continue;
        };
        let content_abs = row.offset + ROW_PADDING_TOP;
        for slot in slots.iter() {
            let active = content_abs + slot.bottom > lo && content_abs + slot.top < hi;
            if active == slot.active.get_untracked() {
                continue;
            }
            if active {
                metrics::record_chunk_activation();
            }
            slot.active.set(active);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn content_slice(
    layout: &LayoutOutput,
    visible: &VisiblePrimitives,
    start: f64,
    end: f64,
    top: f64,
    width: f64,
    height: f64,
    clip: bool,
    handlers: &PageHandlers,
    chapter: u32,
    palette: &Palette,
    annotations: &Value,
) -> Option<AnyElement> {
    let children = render_page_content(
        layout, visible, start, end, handlers, chapter, palette, annotations,
    );
    if children.is_empty() {
        return None;
    }
    let mut content = view()
        .absolute()
        .left(px(0.0))
        .top(px(top as f32))
        .w(px(width as f32))
        .h(px(height.max(1.0) as f32));
    if clip {
        content = content.overflow_hidden();
    }
    for child in children {
        content = content.child(child);
    }
    Some(content.into_element())
}

#[component]
pub fn ReaderView(props: ReaderViewProps, cx: Scope<ReaderEvent>) -> impl IntoElement {
    let rows = signal::<Vec<ChapterRow>>(Vec::new());
    let owner = Owner::current();
    let chunk_map: ChunkMap = Rc::new(RefCell::new(HashMap::new()));
    let surface_w = signal::<f64>(0.0);
    let surface_h = signal::<f64>(0.0);
    let rebuild_tick = signal::<u64>(0);
    let image_rev = signal::<u64>(0);
    let pan_x = animated_value(0.0);
    let fade_value = animated_value(1.0);
    let turning = signal::<bool>(false);
    let anim = Rc::new(RefCell::new(AnimState {
        token: 0,
        active: false,
        dir: 0,
    }));
    let measure = MeasureCoordinator::new();
    let scroller = element_ref();
    let store = Rc::new(RefCell::new(ChapterStore::new()));
    {
        let raw = props.chapter_update_json.get_untracked();
        apply_chapter_json(&store, &raw);
    }
    let initial_paged = {
        let settings = json_or_null(&props.settings_json.get_untracked());
        settings_mode(&settings) == "paged"
    };
    let initial_jump = parse_jump(&props.jump_json.get_untracked());
    let initial_phase = if initial_paged {
        if chapter_has_text(&store, initial_jump.chapter) {
            2
        } else {
            1
        }
    } else {
        0
    };
    let phase = signal::<u8>(initial_phase);
    let page_index = signal::<usize>(usize::MAX);
    let state = Rc::new(RefCell::new(ReaderState {
        chapter: initial_jump.chapter,
        fraction: initial_jump.fraction,
        window_lo: initial_jump.chapter,
        window_hi: initial_jump.chapter,
        chapter_count: 0,
        want_next: false,
        want_prev: false,
        pending_scroll: if initial_paged { None } else { Some(initial_jump.fraction) },
        pending_anchor: initial_jump.anchor,
        pending_target: initial_jump.target,
        last_jump: initial_jump.seq,
        last_command: 0,
        scroll_y: 0.0,
        viewport_h: 0.0,
        last_chapter: u32::MAX,
        last_fraction: -1.0,
        suppress_until: 0.0,
        scroll_seq: 0,
        scroll_target: None,
    }));

    let rebuild: Rc<dyn Fn()> = Rc::new({
        let st = state.clone();
        let store = store.clone();
        let props = props.clone();
        let rows = rows;
        let chunk_map = chunk_map.clone();
        let surface_w = surface_w;
        let surface_h = surface_h;
        let phase = phase;
        let image_rev = image_rev;
        let rebuild_tick = rebuild_tick;
        let page_index = page_index;
        let owner = owner;
        let measure = measure.clone();
        let cx = cx;
        let scroller = scroller;
        move || {
            let chapters = json_or_null(&props.chapters_json.get_untracked());
            let total_chapters = chapter_count(&chapters);
            if total_chapters == 0 {
                return;
            }
            let w = surface_w.get_untracked();
            let h = surface_h.get_untracked();
            if w < 20.0 || h < 10.0 {
                return;
            }
            let settings = json_or_null(&props.settings_json.get_untracked());
            let paged = settings_mode(&settings) == "paged";
            let format = props.format.get_untracked().to_string();
            let book_dir = props.book_dir.get_untracked().to_string();
            let font_revision = props.font_revision.get_untracked();
            let img_rev = image_rev.get_untracked();
            let fallback_h = if paged { h } else { st.borrow().viewport_h };
            let (margin, content_width, layout_height, typo_key) =
                layout_spec(&settings, w, h, fallback_h, font_revision);
            let typo_changed = store
                .borrow_mut()
                .typography_changed(typo_key, &measure);
            store.borrow_mut().image_changed(img_rev, &measure);
            st.borrow_mut().chapter_count = total_chapters;
            let focus = st.borrow().chapter.min(total_chapters - 1);
            if typo_changed {
                let mut s = st.borrow_mut();
                let fraction = s.fraction;
                s.set_chapter(focus, fraction);
                if !paged {
                    s.pending_scroll = Some(fraction);
                }
                drop(s);
                if paged {
                    page_index.set(usize::MAX);
                }
            }
            let (chapter, lo_now, hi_now) = {
                let s = st.borrow();
                (
                    s.chapter.min(total_chapters - 1),
                    s.window_lo.min(total_chapters - 1),
                    s.window_hi.min(total_chapters - 1),
                )
            };
            let mut to_load = vec![chapter];
            if chapter > 0 {
                to_load.push(chapter - 1);
            }
            if chapter + 1 < total_chapters {
                to_load.push(chapter + 1);
            }
            if !paged && chapter + 2 < total_chapters {
                to_load.push(chapter + 2);
            }
            if lo_now > 0 {
                to_load.push(lo_now - 1);
            }
            if hi_now + 1 < total_chapters {
                to_load.push(hi_now + 1);
            }
            to_load.sort_unstable();
            to_load.dedup();
            for ch in to_load {
                if let EnsureOutcome::NeedText = ensure_chapter_loaded(
                    &store,
                    &measure,
                    image_rev,
                    &book_dir,
                    &chapters,
                    &format,
                    &settings,
                    ch,
                    content_width,
                    layout_height,
                ) {
                    cx.emit(ReaderEvent::NeedChapter { chapter: ch });
                }
            }
            measure.poll();
            let focus = st.borrow().chapter.min(total_chapters - 1);
            if !store.borrow().layouts.contains_key(&focus) {
                let next_phase = if chapter_has_text(&store, focus) { 2 } else { 1 };
                if phase.get_untracked() != next_phase {
                    phase.set(next_phase);
                }
                return;
            }
            if paged {
                let loaded = store.borrow().layouts.get(&focus).cloned().unwrap();
                let pages = loaded_page_ranges(&loaded);
                let count = pages.len().max(1);
                let mut s = st.borrow_mut();
                let mut page = page_index.get_untracked();
                if let Some(y) = place_y(
                    &loaded.layout,
                    s.pending_anchor.as_deref(),
                    s.pending_target.as_ref(),
                ) {
                    page = page_for_y(&pages, y);
                }
                if page >= count {
                    page = if s.fraction <= 0.0 {
                        0
                    } else {
                        ((s.fraction * count as f64).floor() as usize).min(count - 1)
                    };
                }
                page = page.min(count - 1);
                let fraction = page_fraction(focus, total_chapters, page, count);
                s.set_chapter(focus, fraction);
                s.scroll_y = ROW_PADDING_TOP + pages[page].0;
                drop(s);
                let list = vec![ChapterRow::new(focus, &loaded, 0.0)];
                if rows.get_untracked() != list {
                    rows.set(list);
                }
                if page_index.get_untracked() != page {
                    page_index.set(page);
                }
                if phase.get_untracked() != 0 {
                    phase.set(0);
                }
                cx.emit(ReaderEvent::Position { chapter: focus, fraction });
                return;
            }
            let viewport_now = {
                let vh = st.borrow().viewport_h;
                if vh > 1.0 { vh } else { h }
            };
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
                let layouts = store.borrow();
                let row_h = |ch: u32| {
                    layouts
                        .layouts
                        .get(&ch)
                        .map(|l| l.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM)
                };
                let near_top = s.scroll_y <= PRELOAD_DISTANCE || s.want_prev;
                if s.window_lo > 0 && (pending_now || near_top) {
                    let prev = s.window_lo - 1;
                    if let Some(hh) = row_h(prev) {
                        if !pending_now {
                            preserve_target = Some(s.scroll_y + hh);
                        }
                        s.window_lo = prev;
                        s.want_prev = false;
                    } else {
                        prev_missing = Some(prev);
                    }
                }
                let mut planned_y = s.scroll_target.map(|t| t.max(s.scroll_y)).unwrap_or(s.scroll_y);
                if pending_now {
                    let focus_offset: f64 = (s.window_lo..focus).filter_map(row_h).sum();
                    let focus_height = row_h(focus).unwrap_or(0.0);
                    let mut placed = layouts.layouts.get(&focus).and_then(|loaded| {
                        place_y(
                            &loaded.layout,
                            s.pending_anchor.as_deref(),
                            s.pending_target.as_ref(),
                        )
                        .map(|y| focus_offset + ROW_PADDING_TOP + y)
                    });
                    if placed.is_none() {
                        if let Some(fraction) = s.pending_scroll {
                            placed = Some(
                                focus_offset
                                    + fraction.clamp(0.0, 1.0)
                                        * (focus_height - viewport_now).max(0.0),
                            );
                        }
                    }
                    if let Some(y) = placed {
                        planned_y = y.max(0.0);
                    }
                }
                let target = planned_y + viewport_now + PRELOAD_DISTANCE;
                let mut total: f64 = (s.window_lo..=s.window_hi).filter_map(row_h).sum();
                while s.window_hi + 1 < total_chapters && total < target {
                    let next = s.window_hi + 1;
                    if let Some(hh) = row_h(next) {
                        total += hh;
                        s.window_hi = next;
                        s.want_next = false;
                    } else {
                        next_missing = Some(next);
                        break;
                    }
                }
            }
            if let Some(prev) = prev_missing {
                cx.emit(ReaderEvent::NeedChapter { chapter: prev });
            }
            if let Some(next) = next_missing {
                let has_text = store.borrow().texts.contains_key(&next);
                if !has_text {
                    cx.emit(ReaderEvent::NeedChapter { chapter: next });
                } else if !store.borrow().pending.contains_key(&next) {
                    schedule_more = true;
                }
            }
            if schedule_more {
                rebuild_tick.set(rebuild_tick.get_untracked() + 1);
            }
            let mut s = st.borrow_mut();
            let lo = s.window_lo;
            let hi = s.window_hi.min(total_chapters - 1);
            let mut list = Vec::new();
            let mut offset = 0.0;
            for ch in lo..=hi {
                let loaded = store.borrow().layouts.get(&ch).cloned();
                let Some(loaded) = loaded else {
                    break;
                };
                let row = ChapterRow::new(ch, &loaded, offset);
                offset += row.height;
                list.push(row);
            }
            let pending = s.pending_scroll.take();
            let jumped =
                pending.is_some() || s.pending_anchor.is_some() || s.pending_target.is_some();
            let had_pending = jumped || preserve_target.is_some();
            let anchor = s.pending_anchor.take();
            let target = s.pending_target.take();
            let viewport = s.viewport_h;
            let focus_row = list.iter().find(|r| r.chapter == focus).cloned();
            drop(s);
            if list.is_empty() {
                return;
            }
            if rows.get_untracked() != list {
                {
                    let mut map = chunk_map.borrow_mut();
                    map.clear();
                    for row in &list {
                        let layout_height =
                            (row.height - ROW_PADDING_TOP - ROW_PADDING_BOTTOM).max(1.0);
                        let count = ((layout_height / RENDER_CHUNK).ceil() as usize).max(1);
                        let slots = (0..count)
                            .map(|index| {
                                let top = index as f64 * RENDER_CHUNK;
                                let bottom = ((index + 1) as f64 * RENDER_CHUNK)
                                    .min(layout_height);
                                ChunkSlot {
                                    top,
                                    bottom,
                                    active: owner.run(|| signal::<bool>(false)),
                                }
                            })
                            .collect::<Vec<_>>();
                        map.insert(row.chapter, Rc::new(slots));
                    }
                }
                rows.set(list.clone());
            }
            if phase.get_untracked() != 0 {
                phase.set(0);
            }
            if !had_pending {
                let (sy, vp) = {
                    let s = st.borrow();
                    (s.scroll_y, s.viewport_h.max(1.0))
                };
                let active = list
                    .iter()
                    .find(|r| sy + 1.0 < r.offset + r.height)
                    .unwrap_or(list.last().unwrap());
                let scrollable = (active.height - vp).max(1.0);
                let local = ((sy - active.offset) / scrollable).clamp(0.0, 1.0);
                let mut s = st.borrow_mut();
                if s.last_chapter != active.chapter || (local - s.last_fraction).abs() > 0.002 {
                    s.last_chapter = active.chapter;
                    s.last_fraction = local;
                    s.chapter = active.chapter;
                    s.fraction = local;
                    drop(s);
                    cx.emit(ReaderEvent::Position {
                        chapter: active.chapter,
                        fraction: local,
                    });
                }
            }
            if let Some(row) = focus_row.as_ref() {
                let mut desired =
                    place_y(&row.layout, anchor.as_deref(), target.as_ref())
                        .map(|y| row.offset + ROW_PADDING_TOP + y);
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
                    let total = list.last().map(|r| r.offset + r.height).unwrap_or(0.0);
                    let max_scroll = (total - viewport.max(1.0)).max(0.0);
                    let raw = y.max(0.0);
                    let at_end = list.last().map_or(true, |r| r.chapter + 1 >= total_chapters);
                    let y = if at_end || raw <= max_scroll {
                        raw.min(max_scroll)
                    } else {
                        raw
                    };
                    {
                        let mut s = st.borrow_mut();
                        let already_there =
                            (s.scroll_y - y).abs() < 0.5 && s.scroll_target.is_none();
                        s.scroll_seq = s.scroll_seq.wrapping_add(1);
                        s.scroll_target = if already_there { None } else { Some(y) };
                        s.scroll_y = y;
                    }
                    scroller.scroll_to(Point::new(px(0.0), px(y as f32)), false);
                }
            }
            if let Some(target) = st.borrow().scroll_target {
                scroller.scroll_to(Point::new(px(0.0), px(target as f32)), false);
            } else {
                let sy = st.borrow().scroll_y;
            }
            let final_y = st.borrow().scroll_target.unwrap_or_else(|| st.borrow().scroll_y);
            update_render_chunks(&list, &chunk_map, final_y, viewport_now);
            if jumped && focus_row.is_some() {
                cx.emit(ReaderEvent::Position {
                    chapter: focus,
                    fraction: pending.unwrap_or(0.0),
                });
            }
        }
    });
    let turn: Rc<dyn Fn(i32) -> bool> = Rc::new({
        let st = state.clone();
        let store = store.clone();
        let page_index = page_index;
        let phase = phase;
        let props = props.clone();
        let cx = cx;
        let rebuild = rebuild.clone();
        move |dir: i32| {
            if phase.get_untracked() != 0 {
                return false;
            }
            let chapters = json_or_null(&props.chapters_json.get_untracked());
            let total = chapter_count(&chapters).max(1);
            let Some(step) = page_step(&st, &store, page_index, dir, total) else {
                return false;
            };
            if let Some(page) = step.page {
                page_index.set(page);
                st.borrow_mut().fraction = step.fraction;
                cx.emit(ReaderEvent::Position {
                    chapter: step.chapter,
                    fraction: step.fraction,
                });
                return true;
            }
            st.borrow_mut().set_chapter(step.chapter, step.fraction);
            page_index.set(usize::MAX);
            phase.set(1);
            rebuild();
            cx.emit(ReaderEvent::NeedChapter {
                chapter: step.chapter,
            });
            true
        }
    });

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
        let st = state.clone();
        let store = store.clone();
        let page_index = page_index;
        let phase = phase;
        let props = props.clone();
        let surface_w = surface_w;
        let pan_x = pan_x;
        let turn = turn.clone();
        let turning = turning;
        move |dir: i32, duration: f32| -> bool {
            if phase.get_untracked() != 0 {
                return false;
            }
            let chapters = json_or_null(&props.chapters_json.get_untracked());
            let total = chapter_count(&chapters);
            if page_step(&st, &store, page_index, dir, total).is_none() {
                return false;
            }
            let w = surface_w.get_untracked().max(1.0) as f32;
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

    bind_measure_and_image_effects(&measure, image_rev, rebuild.clone());
    {
        let rebuild = rebuild.clone();
        effect(move || {
            let _ = rebuild_tick.get();
            rebuild();
        });
    }
    {
        let props = props.clone();
        let rebuild = rebuild.clone();
        let surface_w = surface_w;
        let surface_h = surface_h;
        let layout_key = computed(move || {
            let settings = json_or_null(&props.settings_json.get());
            let w = surface_w.get();
            let h = surface_h.get();
            layout_spec(&settings, w, h, h, props.font_revision.get()).3
        });
        effect(move || {
            let _ = layout_key.get();
            rebuild();
        });
    }
    bind_chapter_effects(
        props.chapter_update_json,
        props.chapters_json,
        store.clone(),
        rebuild.clone(),
    );
    {
        let props = props.clone();
        let st = state.clone();
        let rebuild = rebuild.clone();
        let page_index = page_index;
        let phase = phase;
        let cx = cx;
        effect(move || {
            let jump = parse_jump(&props.jump_json.get());
            if jump.seq == st.borrow().last_jump {
                return;
            }
            let chapter = jump.chapter;
            let paged_now = {
                let settings = json_or_null(&props.settings_json.get_untracked());
                settings_mode(&settings) == "paged"
            };
            {
                let mut s = st.borrow_mut();
                s.last_jump = jump.seq;
                s.set_chapter(chapter, jump.fraction);
                s.pending_anchor = jump.anchor;
                s.pending_target = jump.target;
                s.pending_scroll = if paged_now { None } else { Some(jump.fraction) };
            }
            if paged_now {
                page_index.set(usize::MAX);
                phase.set(1);
            }
            cx.emit(ReaderEvent::NeedChapter { chapter });
            rebuild();
        });
    }

    let pan_start: Rc<dyn Fn(&PanEvent)> = Rc::new({
        let settle = settle.clone();
        let phase = phase;
        let turning = turning;
        let cx = cx;
        move |_event: &PanEvent| {
            if phase.get_untracked() != 0 {
                return;
            }
            settle();
            turning.set(true);
            cx.emit(ReaderEvent::Turn);
        }
    });
    let pan_end: Rc<dyn Fn(&PanEvent)> = Rc::new({
        let surface_w = surface_w;
        let phase = phase;
        let pan_x = pan_x;
        let turning = turning;
        let animate = animate.clone();
        move |event: &PanEvent| {
            if phase.get_untracked() != 0 {
                pan_x.stop();
                pan_x.set(0.0);
                turning.set(false);
                return;
            }
            if event.cancelled {
                snap_back(pan_x, turning);
                return;
            }
            let w = surface_w.get_untracked().max(1.0);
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
                snap_back(pan_x, turning);
                return;
            }
            let remaining = w - dx.abs().min(w);
            let speed = vx.abs().max(900.0);
            let duration = ((remaining / speed) * 1000.0).clamp(130.0, 230.0) as f32;
            if !animate(dir, duration) {
                snap_back(pan_x, turning);
            }
        }
    });

    {
        let props = props.clone();
        let st = state.clone();
        let rows = rows;
        let chunk_map = chunk_map.clone();
        let rebuild = rebuild.clone();
        let scroller = scroller;
        let phase = phase;
        effect(move || {
            let raw = props.command_json.get();
            let value = json_or_null(&raw);
            let seq = value.get("seq").and_then(Value::as_i64).unwrap_or(0);
            if seq == 0 || seq == st.borrow().last_command {
                return;
            }
            let kind = value.get("kind").and_then(Value::as_str).unwrap_or("");
            let building_now = phase.get_untracked() != 0;
            if kind == "scroll" {
                let delta = value.get("delta").and_then(Value::as_f64).unwrap_or(0.0);
                if delta == 0.0 {
                    return;
                }
                let mut s = st.borrow_mut();
                s.last_command = seq;
                let viewport = s.viewport_h.max(1.0);
                let list = rows.get_untracked();
                let total = list.last().map(|r| r.offset + r.height).unwrap_or(0.0);
                let max_y = (total - viewport).max(0.0);
                let target = (s.scroll_y + delta * viewport).clamp(0.0, max_y);
                s.scroll_y = target;
                s.scroll_target = Some(target);
                s.scroll_seq = s.scroll_seq.wrapping_add(1);
                let near_edge = (delta > 0.0
                    && target + PRELOAD_DISTANCE >= max_y
                    && s.window_hi + 1 < s.chapter_count)
                    || (delta < 0.0 && target <= PRELOAD_DISTANCE && s.window_lo > 0);
                drop(s);
                update_render_chunks(&list, &chunk_map, target, viewport);
                scroller.scroll_to(Point::new(px(0.0), px(target as f32)), false);
                if near_edge {
                    rebuild();
                }
                return;
            }
            if building_now {
                return;
            }
            let mut s = st.borrow_mut();
            s.last_command = seq;
            drop(s);
            if kind == "turn" {
                let dir = value.get("dir").and_then(Value::as_i64).unwrap_or(0);
                if dir == 0 {
                    return;
                }
                settle();
                animate(if dir < 0 { -1 } else { 1 }, 200.0);
                cx.emit(ReaderEvent::Turn);
            } else if kind == "tap" {
                let x = value.get("x").and_then(Value::as_f64).unwrap_or(0.0);
                let w = surface_w.get_untracked();
                if w > 1.0 && x > 0.0 && x < w * 0.25 {
                    settle();
                    animate(-1, 200.0);
                    cx.emit(ReaderEvent::Turn);
                } else if w > 1.0 && x > w * 0.75 {
                    settle();
                    animate(1, 200.0);
                    cx.emit(ReaderEvent::Turn);
                } else {
                    cx.emit(ReaderEvent::Chrome);
                }
            }
        });
    }

    let scroll_inset = {
        let safe = safe_area();
        EdgeInsets {
            top: px(safe.top.0),
            right: px(0.0),
            bottom: px(safe.bottom.0),
            left: px(0.0),
        }
    };

    let on_scroll: Rc<dyn Fn(&ScrollEvent)> = Rc::new({
        let st = state.clone();
        let scroller = scroller;
        let rows = rows;
        let chunk_map = chunk_map.clone();
        let rebuild = rebuild.clone();
        let cx = cx;
        move |event: &ScrollEvent| {
            let y = event.offset.y.0 as f64;
            let content_h = event.content_size.height.0 as f64;
            let viewport_event = event.size.height.0 as f64;
            let list = rows.get_untracked();
            if list.is_empty() {
                return;
            }
            let total: f64 = list.last().map(|r| r.offset + r.height).unwrap_or(0.0);
            let viewport = st.borrow().viewport_h.max(1.0).max(viewport_event);
            update_render_chunks(&list, &chunk_map, y, viewport);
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
                let mut s = st.borrow_mut();
                s.scroll_y = y;
                return;
            }
            let center = y + 1.0;
            let at_bottom = total > viewport + 0.5 && y + viewport + 0.5 >= total;
            let current_chapter = st.borrow().chapter;
            let row = if at_bottom {
                list.last().unwrap()
            } else if total <= viewport + 0.5 {
                list.iter()
                    .find(|r| r.chapter == current_chapter)
                    .unwrap_or_else(|| &list[0])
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
            let (notify, need_rebuild) = {
                let mut s = st.borrow_mut();
                s.scroll_y = y;
                let chapter_changed = s.last_chapter != u32::MAX && s.last_chapter != row.chapter;
                let notify =
                    s.last_chapter != row.chapter || (local - s.last_fraction).abs() > 0.002;
                s.chapter = row.chapter;
                s.fraction = local;
                if notify {
                    s.last_chapter = row.chapter;
                    s.last_fraction = local;
                }
                let count = s.chapter_count;
                let want = y + viewport + PRELOAD_DISTANCE >= total && s.window_hi + 1 < count;
                let want_prev = y <= PRELOAD_DISTANCE && s.window_lo > 0;
                let mut need_rebuild = chapter_changed;
                if want && !s.want_next {
                    s.want_next = true;
                    need_rebuild = true;
                }
                if want_prev && !s.want_prev {
                    s.want_prev = true;
                    need_rebuild = true;
                }
                (notify, need_rebuild)
            };
            if notify {
                cx.emit(ReaderEvent::Position {
                    chapter: row.chapter,
                    fraction: local,
                });
            }
            if need_rebuild {
                rebuild();
            }
        }
    });

    let paged_mode = computed({
        let props = props.clone();
        move || settings_mode(&json_or_null(&props.settings_json.get())) == "paged"
    });
    let rebuild_for_layout = rebuild.clone();
    let layout_state = state.clone();
    view()
        .flex_1()
        .relative()
        .overflow_hidden()
        .on_layout(move |bounds: &Bounds<Points>| {
            let w = bounds.size.width.0 as f64;
            let h = bounds.size.height.0 as f64;
            if w <= 1.0 || h <= 1.0 {
                return;
            }
            let width_changed = (w - surface_w.get_untracked()).abs() > 0.5;
            let height_changed = (h - surface_h.get_untracked()).abs() > 0.5;
            if width_changed || height_changed {
                surface_w.set(w);
                surface_h.set(h);
                layout_state.borrow_mut().viewport_h = h;
                rebuild_for_layout();
            }
        })
        .child(dynamic({
            let props = props.clone();
            let rows = rows;
            let chunk_map = chunk_map.clone();
                    let surface_w = surface_w;
            let surface_h = surface_h;
            let state = state.clone();
            let store = store.clone();
            let page_index = page_index;
            let phase = phase;
            let pan_x = pan_x;
            let fade_value = fade_value;
            let turning = turning;
            let pan_start = pan_start;
            let pan_end = pan_end;
            let on_scroll = on_scroll;
            let scroller = scroller;
            let cx = cx;
            let paged_mode = paged_mode;
            let scroll_props = props.clone();
            move || {
                if !paged_mode.get() {
                    let rows_inner = rows;
                    let chunk_map_inner = chunk_map.clone();
                    let state_inner = state.clone();
                    let props_inner = props.clone();
                    let cx_inner = cx;
                    let on_scroll = on_scroll.clone();
                    let inner = dynamic(move || {
                        let list = rows_inner.get();
                        let palette =
                            Palette::from_json(&json_or_null(&props_inner.palette_json.get()));
                        let annotations = json_or_null(&props_inner.annotations_json.get());
                        let live_settings = json_or_null(&props_inner.settings_json.get());
                        let margin = page_margin(&live_settings);
                        let handlers = reader_handlers(state_inner.clone(), cx_inner);
                        let mut out: Vec<AnyElement> = Vec::new();
                        for row in list {
                            let layout_height =
                                (row.height - ROW_PADDING_TOP - ROW_PADDING_BOTTOM).max(1.0);
                            let layout_width = row.layout.width.max(1.0);
                            let slots = chunk_map_inner.borrow().get(&row.chapter).cloned();
                            let mut chunk_children: Vec<AnyElement> = Vec::new();
                            if let Some(slots) = slots {
                                for slot in slots.iter() {
                                    let active = slot.active;
                                    let top = slot.top;
                                    let bottom = slot.bottom;
                                    let chunk_row = row.clone();
                                    let chunk_palette = palette.clone();
                                    let chunk_annotations = annotations.clone();
                                    let chunk_handlers = handlers.clone();
                                    let chunk = dynamic(move || {
                                        if !active.get() {
                                            return view().into_element();
                                        }
                                        let visible = chunk_row.index.range(top, bottom);
                                        content_slice(
                                            &chunk_row.layout,
                                            &visible,
                                            top,
                                            bottom,
                                            top,
                                            layout_width,
                                            bottom - top,
                                            false,
                                            &chunk_handlers,
                                            chunk_row.chapter,
                                            &chunk_palette,
                                            &chunk_annotations,
                                        )
                                        .unwrap_or_else(|| view().into_element())
                                    });
                                    chunk_children.push(chunk.into_element());
                                }
                            }
                            let content_root = view()
                                .relative()
                                .w(px(layout_width as f32))
                                .h(px(layout_height as f32))
                                .children(chunk_children)
                                .into_element();
                            let selection_row = row.clone();
                            let mut selectable = view()
                                .flex_none()
                                .w_full()
                                .selectable(true)
                                .test_id(&format!("chapter-select-{}", row.chapter))
                                .on_text_selection_change(move |event: &TextSelectionEvent| {
                                    let blocks: Vec<usize> =
                                        (0..selection_row.layout.blocks.len()).collect();
                                    emit_selection(
                                        cx_inner,
                                        selection_row.chapter,
                                        &selection_row.layout,
                                        &blocks,
                                        event,
                                    );
                                })
                                .selection_menu(selection_menu(cx_inner, row.chapter));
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
                                        .child(content_root)
                                        .into_element(),
                                );
                            selectable = selectable.child(row_view.into_element());
                            out.push(selectable.into_element());
                        }
                        view().flex_col().children(out).into_element()
                    });
                    let phase_props = scroll_props.clone();
                    return view()
                        .flex_1()
                        .relative()
                        .child(
                            scroll()
                                .flex_1()
                                .test_id("reader-scroll")
                                .content_inset(scroll_inset)
                                .element_ref(&scroller)
                                .on_scroll(move |event: &ScrollEvent| on_scroll(event))
                                .child(view().flex_col().child(inner)),
                        )
                        .child(dynamic(move || {
                            let state = phase.get();
                            if state == 0 {
                                return view().into_element();
                            }
                            let palette = Palette::from_json(&json_or_null(
                                &phase_props.palette_json.get(),
                            ));
                            let label = if state == 1 { "正在加载…" } else { "正在排版…" };
                            view()
                                .absolute()
                                .left(px(0.0))
                                .top(px(0.0))
                                .right(px(0.0))
                                .bottom(px(0.0))
                                .bg(palette.background)
                                .items_center()
                                .justify_center()
                                .pointer_events(PointerEvents::None)
                                .child(text(label).text_color(palette.muted))
                                .into_element()
                        }))
                        .into_element();
                }

                let current_rows = rows.get();
                let phase_now = phase.get();
                let page_now = page_index.get();
                let chapter_now = current_rows
                    .first()
                    .map(|row| row.chapter)
                    .unwrap_or_else(|| state.borrow().chapter);
                let entry = if phase_now == 0 && page_now != usize::MAX {
                    page_entry(&store, chapter_now, page_now)
                } else {
                    None
                };
                let Some(entry) = entry else {
                    let palette = Palette::from_json(&json_or_null(&props.palette_json.get()));
                    let label = if phase_now == 1 { "正在加载…" } else { "正在排版…" };
                    return view()
                        .flex_1()
                        .items_center()
                        .justify_center()
                        .child(text(label).text_color(palette.muted))
                        .into_element();
                };
                let turning_on = turning.get();
                let w = surface_w.get().max(1.0);
                let h = surface_h.get().max(1.0);
                let live_settings = json_or_null(&props.settings_json.get());
                let palette = Palette::from_json(&json_or_null(&props.palette_json.get()));
                let annotations = json_or_null(&props.annotations_json.get());
                let metrics = page_metrics(&live_settings, w, h);
                let margin = metrics.margin;
                let header_h = metrics.header_h;
                let footer_h = metrics.footer_h;
                let text_top = metrics.text_top;
                let text_height = metrics.text_height;
                let chapters = json_or_null(&props.chapters_json.get());
                let total_chapters = chapter_count(&chapters).max(1);
                let live_fade = live_settings
                    .get("pageAnimation")
                    .and_then(Value::as_str)
                    .map(|a| a == "fade")
                    .unwrap_or(false);
                let wf = w as f32;
                let radius = screen_radius(w, h);
                let safe_top = safe_area().top.0 as f32;
                let safe_bottom = safe_area().bottom.0 as f32;
                let prev_entry = if entry.page_index > 0 {
                    page_entry(&store, entry.chapter, entry.page_index - 1)
                } else if entry.chapter > 0 {
                    chapter_page_entry(&store, entry.chapter - 1, true)
                } else {
                    None
                };
                let next_entry = if entry.page_index + 1 < entry.page_count {
                    page_entry(&store, entry.chapter, entry.page_index + 1)
                } else {
                    chapter_page_entry(&store, entry.chapter + 1, false)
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
                let handlers = reader_handlers(state, cx);
                let build_page = |p: &PageEntry,
                                  active: bool,
                                  furniture: bool,
                                  x: &AnimatedNode,
                                  opacity: &AnimatedNode|
                 -> AnyElement {
                    let chapter = p.chapter;
                    let page_content_height = (p.end - p.start).max(1.0) as f32;
                    let visible = p.index.range(p.start, p.end);
                    let selection_blocks = visible.blocks.clone();
                    let selection_layout = p.layout.clone();
                    let mut page_text = view()
                        .absolute()
                        .left(px(margin as f32))
                        .top(px(text_top as f32))
                        .w(px(metrics.content_width as f32))
                        .h(px(text_height as f32))
                        .overflow_hidden()
                        .selectable(true)
                        .on_text_selection_change(move |event: &TextSelectionEvent| {
                            emit_selection(cx, chapter, &selection_layout, &selection_blocks, event);
                        })
                        .selection_menu(selection_menu(cx, chapter));
                    if active {
                        page_text = page_text.test_id("page-text");
                    }
                    if let Some(content) = content_slice(
                        &p.layout,
                        &visible,
                        p.start,
                        p.end,
                        0.0,
                        metrics.content_width,
                        page_content_height as f64,
                        true,
                        &handlers,
                        p.chapter,
                        &palette,
                        &annotations,
                    ) {
                        page_text = page_text.child(content);
                    }
                    let fraction = page_fraction(
                        p.chapter,
                        total_chapters,
                        p.page_index,
                        p.page_count.max(1),
                    );
                    let page_percent = (((p.chapter as f64 + fraction)
                        / total_chapters as f64)
                        * 100.0)
                        .clamp(0.0, 100.0)
                        .round();
                    let idle = if active { "" } else { "-idle" };
                    let header_id = format!("reader-page-header{idle}");
                    let footer_id = format!("reader-page-footer{idle}");
                    let page_id = format!("reader-page{idle}");
                    let percent_id = format!("reader-percent{idle}");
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
                        layer = layer.rounded(px(radius)).border_curve(BorderCurve::Continuous);
                    }
                    if active && turning_on && !live_fade {
                        let dark = palette.background == Hsla::from(rgb(0x131316));
                        let (ring, soft) = if dark {
                            (Hsla::from(rgba(0xffffff24)), Hsla::from(rgba(0x0000008c)))
                        } else {
                            (Hsla::from(rgba(0x0000001a)), Hsla::from(rgba(0x00000047)))
                        };
                        layer = layer.shadow([
                            BoxShadow { offset_x: px(0.0), offset_y: px(0.0), blur: px(0.0), spread: px(1.0), color: ring.into(), inset: false },
                            BoxShadow { offset_x: px(0.0), offset_y: px(0.0), blur: px(28.0), spread: px(0.0), color: soft.into(), inset: false },
                        ]);
                    }
                    if furniture {
                        let header = view()
                            .absolute()
                            .left(px(0.0))
                            .right(px(0.0))
                            .top(px(0.0))
                            .h(px(header_h as f32))
                            .pt(px(safe_top))
                            .items_center()
                            .justify_center()
                            .test_id(&header_id)
                            .child(
                                text(props.title.get())
                                    .allow_font_scaling(false)
                                    .text_size(px(12.0))
                                    .line_height(nsh_core::LineHeight::Points(px(16.0)))
                                    .text_color(palette.muted),
                            );
                        let footer = view()
                            .absolute()
                            .left(px(0.0))
                            .right(px(0.0))
                            .bottom(px(0.0))
                            .h(px(footer_h as f32))
                            .pb(px(safe_bottom))
                            .flex_row()
                            .items_center()
                            .justify_center()
                            .gap_2()
                            .test_id(&footer_id)
                            .child(
                                text(format!("{} / {}", p.page_index + 1, p.page_count))
                                    .allow_font_scaling(false)
                                    .test_id(&page_id)
                                    .text_size(px(12.0))
                                    .text_color(palette.muted),
                            )
                            .child(
                                text(format!("{page_percent}%"))
                                    .allow_font_scaling(false)
                                    .test_id(&percent_id)
                                    .text_size(px(12.0))
                                    .text_color(palette.muted),
                            );
                        layer = layer.child(header).child(footer);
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
                let active_layer = || build_page(&entry, true, true, &active_x, &active_opacity);
                if live_fade {
                    stack = stack.child(active_layer());
                }
                if let Some(prev) = &prev_entry {
                    stack = stack.child(build_page(prev, false, turning_on, &prev_x, &prev_opacity));
                }
                if let Some(next) = &next_entry {
                    stack = stack.child(build_page(next, false, turning_on, &next_x, &next_opacity));
                }
                if !live_fade {
                    stack = stack.child(active_layer());
                }
                let ps = pan_start.clone();
                let pe = pan_end.clone();
                let stage = view()
                    .absolute()
                    .left(px(0.0))
                    .top(px(0.0))
                    .right(px(0.0))
                    .bottom(px(0.0))
                    .overflow_hidden()
                    .test_id("reader-scroll")
                    .pan_values(Some(&pan_x), None)
                    .on_pan_start(move |event: &PanEvent| ps(event))
                    .on_pan_end(move |event: &PanEvent| pe(event))
                    .child(stack);
                let mut root = view().flex_1().relative().overflow_hidden().child(stage);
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
                root.into_element()
            }
        }))
        .child(measure.measure_layer())
}
