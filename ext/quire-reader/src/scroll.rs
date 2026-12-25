use crate::chapter::{
    apply_chapter_json, chapter_has_text, ensure_chapter_loaded, now_ms, typography_key,
    ChapterStore, EnsureOutcome,
};
use crate::host::{
    bind_chapter_effects, bind_measure_and_image_effects, chapter_count, json_or_null,
    page_handlers, page_margin, parse_jump, ReaderAction,
};
use crate::measure::MeasureCoordinator;
use crate::render::{
    anchor_y, block_y, render_page_content, selection_payload, Palette, RenderIndex,
};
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
const RENDER_OVERSCAN: f64 = 500.0;
const RENDER_BEHIND: f64 = 1024.0;
const RENDER_AHEAD: f64 = 2048.0;
const PRELOAD_DISTANCE: f64 = 3000.0;

#[derive(Clone, PartialEq, Props)]
pub struct ScrollViewProps {
    pub book_dir: Prop<SharedString>,
    pub chapters_json: Prop<SharedString>,
    pub chapter_update_json: Prop<SharedString>,
    pub format: Prop<SharedString>,
    pub settings_json: Prop<SharedString>,
    pub palette_json: Prop<SharedString>,
    pub annotations_json: Prop<SharedString>,
    pub jump_json: Prop<SharedString>,
    pub scroll_by_json: Prop<SharedString>,
    pub font_revision: Prop<u32>,
}

#[derive(Event)]
pub enum ScrollViewEvent {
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
}

#[derive(Clone, PartialEq)]
struct ScrollRow {
    chapter: u32,
    layout: Rc<LayoutOutput>,
    index: Rc<RenderIndex>,
    height: f64,
    offset: f64,
}

struct ChunkSlot {
    top: f64,
    bottom: f64,
    active: Signal<bool>,
}

type ChunkMap = Rc<RefCell<HashMap<u32, Rc<Vec<ChunkSlot>>>>>;

struct ScrollState {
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
    last_scroll_by: i64,
    scroll_y: f64,
    last_scroll_y: f64,
    viewport_h: f64,
    last_chapter: u32,
    last_fraction: f64,
    suppress_until: f64,
    scroll_seq: u64,
    scroll_target: Option<f64>,
}

fn update_render_window(
    render_lo: Signal<f64>,
    render_hi: Signal<f64>,
    y: f64,
    viewport: f64,
) {
    let lo = ((y - RENDER_OVERSCAN).max(0.0) / RENDER_CHUNK).floor() * RENDER_CHUNK;
    let hi = ((y + viewport.max(1.0) + RENDER_OVERSCAN) / RENDER_CHUNK).ceil() * RENDER_CHUNK;
    if (render_lo.get_untracked() - lo).abs() > 0.5 {
        render_lo.set(lo);
    }
    if (render_hi.get_untracked() - hi).abs() > 0.5 {
        render_hi.set(hi);
    }
}

fn update_render_chunks(rows: &[ScrollRow], chunks: &ChunkMap, y: f64, viewport: f64) {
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
            if active && !slot.active.get_untracked() {
                metrics::record_chunk_activation();
                slot.active.set(true);
            }
        }
    }
    for row in rows {
        let Some(slots) = map.get(&row.chapter) else {
            continue;
        };
        let content_abs = row.offset + ROW_PADDING_TOP;
        for slot in slots.iter() {
            let active = content_abs + slot.bottom > lo && content_abs + slot.top < hi;
            if !active && slot.active.get_untracked() {
                slot.active.set(false);
            }
        }
    }
}

#[component]
pub fn ScrollView(props: ScrollViewProps, cx: Scope<ScrollViewEvent>) -> impl IntoElement {
    let rows = signal::<Vec<ScrollRow>>(Vec::new());
    let owner = Owner::current();
    let chunk_map: ChunkMap = Rc::new(RefCell::new(HashMap::new()));
    let list_width = signal::<f64>(0.0);
    let render_lo = signal::<f64>(0.0);
    let render_hi = signal::<f64>(0.0);
    let rebuild_tick = signal::<u64>(0);
    let placeholder = signal::<u8>(0);
    let image_rev = signal::<u64>(0);
    let measure = MeasureCoordinator::new();
    let scroller = element_ref();
    let store = Rc::new(RefCell::new(ChapterStore::new()));
    {
        let raw = props.chapter_update_json.get_untracked();
        apply_chapter_json(&store, &raw);
    }
    let state = Rc::new(RefCell::new(ScrollState {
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
        last_scroll_by: 0,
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
        let jump = parse_jump(&props.jump_json.get_untracked());
        let mut s = state.borrow_mut();
        s.chapter = jump.chapter;
        s.fraction = jump.fraction;
        s.window_lo = s.chapter;
        s.window_hi = s.chapter;
        s.pending_scroll = Some(s.fraction);
        s.pending_anchor = jump.anchor;
        s.pending_target = jump.target;
        s.last_jump = jump.seq;
    }

    let rebuild: Rc<dyn Fn()> = Rc::new({
        let st = state.clone();
        let store = store.clone();
        let props = props.clone();
        let rows = rows;
        let list_width = list_width;
        let placeholder = placeholder;
        let image_rev = image_rev;
        let rebuild_tick = rebuild_tick;
        let render_lo = render_lo;
        let render_hi = render_hi;
        let owner = owner;
        let chunk_map = chunk_map.clone();
        let measure = measure.clone();
        let cx = cx;
        let scroller = scroller;
        move || {
            let chapters = json_or_null(&props.chapters_json.get_untracked());
            let chapter_count = chapter_count(&chapters);
            if chapter_count == 0 {
                return;
            }
            let w = list_width.get_untracked();
            if w < 20.0 {
                return;
            }
            let format = props.format.get_untracked().to_string();
            let book_dir = props.book_dir.get_untracked().to_string();
            let settings_json = props.settings_json.get_untracked().to_string();
            let font_revision = props.font_revision.get_untracked();
            let img_rev = image_rev.get_untracked();
            let settings = json_or_null(&settings_json);
            let margin = page_margin(&settings);
            let content_width = (w - margin * 2.0).max(1.0);
            let layout_height = {
                let h = st.borrow().viewport_h;
                if h > 1.0 { h.round() } else { DEFAULT_LAYOUT_HEIGHT }
            };
            let typo_changed = {
                let mut cache = store.borrow_mut();
                cache.typography_changed(
                    typography_key(&settings, content_width, layout_height, font_revision, false),
                    &measure,
                )
            };
            if typo_changed {
                let mut s = st.borrow_mut();
                let focus = s.chapter;
                s.window_lo = focus;
                s.window_hi = focus;
                s.want_next = false;
                s.want_prev = false;
                s.pending_scroll = Some(s.fraction);
                s.pending_anchor = None;
                s.pending_target = None;
                s.scroll_seq = s.scroll_seq.wrapping_add(1);
                s.scroll_target = None;
            }
            store.borrow_mut().image_changed(img_rev, &measure);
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
            if chapter + 2 < chapter_count {
                want_chapter(chapter + 2);
            }
            if lo_now > 0 {
                want_chapter(lo_now - 1);
            }
            if hi_now + 1 < chapter_count {
                want_chapter(hi_now + 1);
            }
            let mut missing_any = false;
            for ch in to_load {
                match ensure_chapter_loaded(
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
                    false,
                ) {
                    EnsureOutcome::NeedText => {
                        cx.emit(ScrollViewEvent::NeedChapter { chapter: ch });
                        missing_any = true;
                    }
                    EnsureOutcome::Waiting | EnsureOutcome::Ready => {}
                }
            }
            measure.poll();
            let focus = st.borrow().chapter.min(chapter_count - 1);
            let loaded_focus = store.borrow().layouts.contains_key(&focus);
            let next_placeholder = if loaded_focus {
                0
            } else if chapter_has_text(&store, focus) {
                2
            } else {
                1
            };
            if placeholder.get_untracked() != next_placeholder {
                placeholder.set(next_placeholder);
            }
            if !loaded_focus {
                return;
            }
            let viewport_h = st.borrow().viewport_h;
            let viewport_now = if viewport_h > 1.0 { viewport_h } else { DEFAULT_LAYOUT_HEIGHT };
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
                let near_top = s.scroll_y <= PRELOAD_DISTANCE || s.want_prev;
                if s.window_lo > 0 && (pending_now || near_top) {
                    let prev = s.window_lo - 1;
                    let prev_height = store
                        .borrow()
                        .layouts
                        .get(&prev)
                        .map(|l| l.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM);
                    if let Some(h) = prev_height {
                        if !pending_now {
                            preserve_target = Some(s.scroll_y + h);
                        }
                        s.window_lo = prev;
                        s.want_prev = false;
                    } else {
                        prev_missing = Some(prev);
                    }
                }
                let mut planned_y = match s.scroll_target {
                    Some(target) => target.max(s.scroll_y),
                    None => s.scroll_y,
                };
                if pending_now {
                    let focus_offset: f64 = (s.window_lo..focus)
                        .filter_map(|ch| store.borrow().layouts.get(&ch).cloned())
                        .map(|l| l.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM)
                        .sum();
                    let focus_height = store
                        .borrow()
                        .layouts
                        .get(&focus)
                        .map(|l| l.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM)
                        .unwrap_or(0.0);
                    let focus_layout = store
                        .borrow()
                        .layouts
                        .get(&focus)
                        .map(|l| l.layout.clone());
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
                let target = planned_y + viewport_now + PRELOAD_DISTANCE;
                let mut total = 0.0;
                for ch in s.window_lo..=s.window_hi {
                    if let Some(loaded) = store.borrow().layouts.get(&ch) {
                        total += loaded.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
                    }
                }
                while s.window_hi + 1 < chapter_count && total < target {
                    let next = s.window_hi + 1;
                    let next_height = store
                        .borrow()
                        .layouts
                        .get(&next)
                        .map(|l| l.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM);
                    if let Some(h) = next_height {
                        total += h;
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
                let has_text = store.borrow().texts.contains_key(&next);
                if !has_text {
                    cx.emit(ScrollViewEvent::NeedChapter { chapter: next });
                } else if !store.borrow().pending.contains_key(&next) {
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
                let loaded = store.borrow().layouts.get(&ch).cloned();
                let Some(loaded) = loaded else {
                    break;
                };
                let height = loaded.height + ROW_PADDING_TOP + ROW_PADDING_BOTTOM;
                list.push(ScrollRow {
                    chapter: ch,
                    layout: loaded.layout.clone(),
                    index: loaded.index.clone(),
                    height,
                    offset,
                });
                offset += height;
            }
            let pending = s.pending_scroll.take();
            let jumped = pending.is_some() || s.pending_anchor.is_some() || s.pending_target.is_some();
            let had_pending = jumped || preserve_target.is_some();
            let anchor = s.pending_anchor.take();
            let target = s.pending_target.take();
            let viewport = s.viewport_h;
            let focus_row = list.iter().find(|r| r.chapter == focus).cloned();
            let has_focus = focus_row.is_some();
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
                        let mut slots = Vec::with_capacity(count);
                        for index in 0..count {
                            let top = index as f64 * RENDER_CHUNK;
                            let bottom = ((index + 1) as f64 * RENDER_CHUNK).min(layout_height);
                            slots.push(ChunkSlot {
                                top,
                                bottom,
                                active: owner.run(|| signal::<bool>(false)),
                            });
                        }
                        map.insert(row.chapter, Rc::new(slots));
                    }
                }
                rows.set(list.clone());
            }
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
                    let _ = seq;
                    update_render_window(render_lo, render_hi, y, viewport_now);
                    scroller.scroll_to(Point::new(px(0.0), px(y as f32)), false);
                }
            }
            if let Some(target) = st.borrow().scroll_target {
                scroller.scroll_to(Point::new(px(0.0), px(target as f32)), false);
            } else {
                let sy = st.borrow().scroll_y;
                update_render_window(render_lo, render_hi, sy, viewport_now);
            }
            let final_y = {
                let s = st.borrow();
                s.scroll_target.unwrap_or(s.scroll_y)
            };
            update_render_chunks(&list, &chunk_map, final_y, viewport_now);
            if jumped && has_focus {
                cx.emit(ScrollViewEvent::Position {
                    chapter: focus,
                    fraction: pending.unwrap_or(0.0),
                });
            }
            let _ = missing_any;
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
        let layout_state = state.clone();
        let layout_key = computed(move || {
            let settings = json_or_null(&props.settings_json.get());
            let margin = page_margin(&settings);
            let w = list_width.get();
            let content_width = (w - margin * 2.0).max(1.0);
            let height = {
                let h = layout_state.borrow().viewport_h;
                if h > 1.0 { h.round() } else { DEFAULT_LAYOUT_HEIGHT }
            };
            typography_key(
                &settings,
                content_width,
                height,
                props.font_revision.get(),
                false,
            )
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
        let cx = cx;
        effect(move || {
            let jump = parse_jump(&props.jump_json.get());
            if jump.seq == st.borrow().last_jump {
                return;
            }
            let chapter = jump.chapter;
            {
                let mut s = st.borrow_mut();
                s.last_jump = jump.seq;
                s.chapter = chapter;
                s.fraction = jump.fraction;
                s.window_lo = chapter;
                s.window_hi = chapter;
                s.want_next = false;
                s.want_prev = false;
                s.pending_scroll = Some(jump.fraction);
                s.pending_anchor = jump.anchor;
                s.pending_target = jump.target;
                s.scroll_seq = s.scroll_seq.wrapping_add(1);
                s.scroll_target = None;
            }
            cx.emit(ScrollViewEvent::NeedChapter { chapter });
            rebuild();
        });
    }

    {
        let props = props.clone();
        let st = state.clone();
        let rows = rows;
        let chunk_map = chunk_map.clone();
        let render_lo = render_lo;
        let render_hi = render_hi;
        let rebuild = rebuild.clone();
        let scroller = scroller;
        effect(move || {
            let value = json_or_null(&props.scroll_by_json.get());
            let seq = value.get("seq").and_then(Value::as_i64).unwrap_or(0);
            let delta = value.get("delta").and_then(Value::as_f64).unwrap_or(0.0);
            if seq == 0 || delta == 0.0 {
                return;
            }
            let mut s = st.borrow_mut();
            if s.last_scroll_by == seq {
                return;
            }
            s.last_scroll_by = seq;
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
            update_render_window(render_lo, render_hi, target, viewport);
            update_render_chunks(&list, &chunk_map, target, viewport);
            scroller.scroll_to(Point::new(px(0.0), px(target as f32)), false);
            if near_edge {
                rebuild();
            }
        });
    }

    let on_scroll = {
        let st = state.clone();
        let scroller = scroller;
        let rows = rows;
        let chunk_map = chunk_map.clone();
        let render_lo = render_lo;
        let render_hi = render_hi;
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
            update_render_window(render_lo, render_hi, y, viewport);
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
                s.last_scroll_y = y;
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
            let mut s = st.borrow_mut();
            let previous_y = s.last_scroll_y;
            s.last_scroll_y = y;
            s.scroll_y = y;
            let chapter_changed = s.last_chapter != u32::MAX && s.last_chapter != row.chapter;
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
            let near_bottom = y + viewport + PRELOAD_DISTANCE >= total;
            let near_top = y <= PRELOAD_DISTANCE;
            let hi = s.window_hi;
            let lo = s.window_lo;
            let count = s.chapter_count;
            let want = near_bottom && hi + 1 < count;
            let want_prev = near_top && lo > 0;
            drop(s);
            let mut need_rebuild = chapter_changed;
            {
                let mut s = st.borrow_mut();
                if want && !s.want_next {
                    s.want_next = true;
                    need_rebuild = true;
                }
                if want_prev && !s.want_prev {
                    s.want_prev = true;
                    need_rebuild = true;
                }
            }
            if need_rebuild {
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
            let st = state.clone();
            let rebuild = rebuild.clone();
            move |bounds: &Bounds<Points>| {
                let w = bounds.size.width.0 as f64;
                let h = bounds.size.height.0 as f64;
                let old_h = {
                    let mut s = st.borrow_mut();
                    let old = s.viewport_h;
                    s.viewport_h = h;
                    old
                };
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
                    let chunk_map = chunk_map.clone();
                    let render_lo = render_lo;
                    let render_hi = render_hi;
                    let props = props.clone();
                    let state = state.clone();
                    let cx = cx;
                    move || {
                        let list = rows.get();
                        let palette = Palette::from_json(&json_or_null(&props.palette_json.get()));
                        let annotations = json_or_null(&props.annotations_json.get());
                        let live_settings = json_or_null(&props.settings_json.get());
                        let margin = page_margin(&live_settings);
                        let mut out: Vec<AnyElement> = Vec::new();
                        for row in list {
                            let layout_height = (row.height - ROW_PADDING_TOP - ROW_PADDING_BOTTOM)
                                .max(1.0);
                            let layout_width = row.layout.width.max(1.0);
                            let handler_state = state.clone();
                            let handlers = page_handlers(
                                move || {
                                    handler_state.borrow_mut().suppress_until =
                                        now_ms() + 350.0;
                                },
                                move |action| match action {
                                    ReaderAction::Link { chapter, url } => {
                                        cx.emit(ScrollViewEvent::Link { chapter, url });
                                    }
                                    ReaderAction::LinkAction {
                                        chapter,
                                        url,
                                        action,
                                    } => {
                                        cx.emit(ScrollViewEvent::LinkAction {
                                            chapter,
                                            url,
                                            action,
                                        });
                                    }
                                    ReaderAction::Image { src, alt } => {
                                        cx.emit(ScrollViewEvent::Image { src, alt });
                                    }
                                    ReaderAction::AnnotationAction { id, action } => {
                                        cx.emit(ScrollViewEvent::AnnotationAction {
                                            id,
                                            action,
                                        });
                                    }
                                },
                            );
                            let slots = chunk_map.borrow().get(&row.chapter).cloned();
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
                                        let children = render_page_content(
                                            &chunk_row.layout,
                                            &visible,
                                            top,
                                            bottom,
                                            &chunk_handlers,
                                            chunk_row.chapter,
                                            &chunk_palette,
                                            &chunk_annotations,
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
                            let selection_layout_height = layout_height;
                            let mut selectable = view()
                                .flex_none()
                                .w_full()
                                .selectable(true)
                                .test_id(&format!("chapter-select-{}", row.chapter))
                                .on_text_selection_change({
                                    let cx = cx;
                                    move |event: &TextSelectionEvent| {
                                        let abs_lo = render_lo.get_untracked();
                                        let abs_hi = render_hi.get_untracked();
                                        let content_abs = selection_row.offset + ROW_PADDING_TOP;
                                        let top = (abs_lo - content_abs).max(0.0);
                                        let bottom =
                                            (abs_hi - content_abs).min(selection_layout_height);
                                        let blocks = if bottom > top {
                                            selection_row.index.range(top, bottom).blocks
                                        } else {
                                            Vec::new()
                                        };
                                        let payload = selection_payload(
                                            &selection_row.layout,
                                            &blocks,
                                            event,
                                        );
                                        cx.emit(ScrollViewEvent::Selection {
                                            chapter: selection_row.chapter,
                                            text: payload.text,
                                            start: payload.start,
                                            block_id: payload.block_id,
                                            block_offset: payload.block_offset,
                                            end_block_id: payload.end_block_id,
                                            end_block_offset: payload.end_block_offset,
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
                                        .child(content_root)
                                        .into_element(),
                                );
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
        .child(dynamic({
            let placeholder = placeholder;
            let props = props.clone();
            move || {
                let state = placeholder.get();
                if state == 0 {
                    return view().into_element();
                }
                let palette = Palette::from_json(&json_or_null(&props.palette_json.get()));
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
            }
        }))
        .child(measure.measure_layer())
}
