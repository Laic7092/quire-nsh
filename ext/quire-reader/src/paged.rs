use crate::chapter::{
    chapter_title, ensure_chapter_loaded, parse_chapter_update, typography_key, ChapterStore,
    EnsureOutcome,
};
use crate::measure::MeasureCoordinator;
use crate::render::{
    anchor_y, block_y, locate_selection, num, render_page_content, trimmed_selection,
    PageHandlers, Palette, RenderIndex,
};
use nsh_core::platform::Os;
use nsh_core::prelude::*;
use serde_json::{json, Value};
use std::cell::RefCell;
use std::rc::Rc;

#[derive(Clone, PartialEq, Props)]
pub struct PagedViewProps {
    pub title: Prop<SharedString>,
    pub chapters_json: Prop<SharedString>,
    pub chapter_update_json: Prop<SharedString>,
    pub format: Prop<SharedString>,
    pub settings_json: Prop<SharedString>,
    pub palette_json: Prop<SharedString>,
    pub annotations_json: Prop<SharedString>,
    pub jump_json: Prop<SharedString>,
    pub font_revision: Prop<u32>,
    pub tap_json: Prop<SharedString>,
}

#[derive(Event)]
pub enum PagedEvent {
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
    Annotation { id: SharedString },
    Turn,
    Chrome,
}

#[derive(Clone, PartialEq)]
struct PageEntry {
    chapter: u32,
    page_index: usize,
    page_count: usize,
    layout: Rc<Value>,
    index: Rc<RenderIndex>,
    start: f64,
    end: f64,
}

struct State {
    page: usize,
    chapter: u32,
    fraction: f64,
    pending_anchor: Option<String>,
    pending_target: Option<Value>,
    last_jump: i64,
    suppress_until: f64,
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
    let text_top = header_h + 6.0;
    let available = (height - header_h - footer_h - 12.0).max(1.0);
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

fn now_ms() -> f64 {
    nsh_core::time::unix_ms() as f64
}

fn chapter_page_entry(
    store: &Rc<RefCell<ChapterStore>>,
    chapter: u32,
    last: bool,
) -> Option<PageEntry> {
    let s = store.borrow();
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
        index: loaded.index.clone(),
        start: pg.0,
        end: pg.1,
    })
}

fn page_fraction(chapter: u32, chapter_count: u32, page_index: usize, page_count: usize) -> f64 {
    if page_count <= 1 {
        if chapter + 1 >= chapter_count { 1.0 } else { 0.0 }
    } else {
        page_index as f64 / (page_count - 1) as f64
    }
}

#[component]
pub fn PagedView(props: PagedViewProps, cx: Scope<PagedEvent>) -> impl IntoElement {
    let entries = signal::<Vec<PageEntry>>(Vec::new());
    let index = signal::<usize>(0);
    let width = signal::<f64>(0.0);
    let height = signal::<f64>(0.0);
    let building = signal::<bool>(true);
    let image_rev = signal::<u64>(0);
    let measure = MeasureCoordinator::new();
    let store = Rc::new(RefCell::new(ChapterStore::new()));
    {
        let raw = props.chapter_update_json.get_untracked();
        if let Some((seq, chapter, html)) = parse_chapter_update(&raw) {
            store.borrow_mut().apply_update(seq, chapter, html);
        }
    }
    let state = Rc::new(RefCell::new(State {
        page: usize::MAX,
        chapter: 0,
        fraction: 0.0,
        pending_anchor: None,
        pending_target: None,
        last_jump: 0,
        suppress_until: 0.0,
    }));

    let jump: Value = serde_json::from_str(&props.jump_json.get_untracked()).unwrap_or(Value::Null);
    {
        let mut st = state.borrow_mut();
        st.chapter = jump.get("chapter").and_then(Value::as_u64).unwrap_or(0) as u32;
        st.fraction = jump.get("fraction").and_then(Value::as_f64).unwrap_or(0.0);
        st.last_jump = jump.get("seq").and_then(Value::as_i64).unwrap_or(0);
    }

    let rebuild: Rc<dyn Fn()> = Rc::new({
        let st = state.clone();
        let store = store.clone();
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
            let font_revision = props.font_revision.get_untracked();
            let img_rev = image_rev.get_untracked();
            let settings: Value = serde_json::from_str(&settings_json).unwrap_or(Value::Null);
            let metrics = page_metrics(&settings, w, h);
            let content_width = metrics.content_width;
            let content_height = metrics.text_height;
            {
                let mut s = store.borrow_mut();
                s.typography_changed(
                    typography_key(&settings, content_width, content_height, font_revision, true),
                    &measure,
                );
                s.image_changed(img_rev, &measure);
            }
            let current_chapter = st.borrow().chapter.min(chapter_count - 1);
            let mut chapters_to_load = vec![current_chapter];
            if current_chapter > 0 {
                chapters_to_load.push(current_chapter - 1);
            }
            if current_chapter + 1 < chapter_count {
                chapters_to_load.push(current_chapter + 1);
            }
            for chapter in chapters_to_load {
                match ensure_chapter_loaded(
                    &store,
                    &measure,
                    image_rev,
                    &chapters,
                    &format,
                    &settings,
                    chapter,
                    content_width,
                    content_height,
                    true,
                ) {
                    EnsureOutcome::NeedText => cx.emit(PagedEvent::NeedChapter { chapter }),
                    EnsureOutcome::Waiting | EnsureOutcome::Ready => {}
                }
            }
            measure.poll();
            let mut s = st.borrow_mut();
            let chapter = s.chapter.min(chapter_count - 1);
            let loaded = store.borrow().layouts.get(&chapter).cloned();
            let Some(loaded) = loaded else {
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
                    index: loaded.index.clone(),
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
            cx.emit(PagedEvent::Position { chapter, fraction: current_fraction });
        }
    });

    {
        let props = props.clone();
        let st = state.clone();
        let rebuild = rebuild.clone();
        let entries = entries;
        let index = index;
        let width = width;
        let height = height;
        let layout_key = computed(move || {
            let settings: Value = serde_json::from_str(&props.settings_json.get())
                .unwrap_or(Value::Null);
            let w = width.get();
            let h = height.get();
            let metrics = page_metrics(&settings, w, h);
            typography_key(
                &settings,
                metrics.content_width,
                metrics.text_height,
                props.font_revision.get(),
                true,
            )
        });
        effect(move || {
            let _ = layout_key.get();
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
            rebuild();
        });
    }
    {
        let rebuild = rebuild.clone();
        effect(move || {
            let _ = image_rev.get();
            rebuild();
        });
    }
    {
        let props = props.clone();
        let store = store.clone();
        let rebuild = rebuild.clone();
        effect(move || {
            let raw = props.chapter_update_json.get();
            if let Some((seq, chapter, html)) = parse_chapter_update(&raw) {
                if store.borrow_mut().apply_update(seq, chapter, html) {
                    rebuild();
                }
            }
        });
    }
    {
        let props = props.clone();
        let rebuild = rebuild.clone();
        effect(move || {
            let _ = props.chapters_json.get();
            rebuild();
        });
    }
    {
        let rebuild = rebuild.clone();
        let measure = measure.clone();
        effect(move || {
            let _ = measure.tick.get();
            rebuild();
        });
    }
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
                    let store = store.clone();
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
                        let annotations: Value = serde_json::from_str(&props.annotations_json.get()).unwrap_or(Value::Null);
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
                            chapter_page_entry(&store, entry.chapter - 1, true)
                        } else {
                            None
                        };
                        let next_entry = if i + 1 < list.len() {
                            list.get(i + 1).cloned()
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
                        let build_page = |p: &PageEntry, active: bool, furniture: bool, x: &AnimatedNode, opacity: &AnimatedNode| -> AnyElement {
                            let entry = p.clone();
                            let page_content_height = (p.end - p.start).max(1.0) as f32;
                            let visible = p.index.page(p.page_index, p.start, p.end);
                            let page_blocks = visible.blocks.clone();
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
                                    let (selected, locate_start) = trimmed_selection(
                                        event.text.as_str(),
                                        event.start.map(|value| value as usize),
                                    );
                                    let (block_id, block_offset, end_block_id, end_block_offset) =
                                        match locate_selection(
                                            &selection_layout,
                                            &page_blocks,
                                            locate_start,
                                            &selected,
                                        ) {
                                            Some(anchor) => (
                                                anchor.block_id.into(),
                                                anchor.block_offset as f64,
                                                anchor.end_block_id.into(),
                                                anchor.end_block_offset as f64,
                                            ),
                                            None => (
                                                "".into(),
                                                -1.0,
                                                "".into(),
                                                -1.0,
                                            ),
                                        };
                                    cx.emit(PagedEvent::Selection {
                                        chapter: entry.chapter,
                                        text: event.text.clone().into(),
                                        start: event.start.map(|value| value as f64).unwrap_or(-1.0),
                                        block_id,
                                        block_offset,
                                        end_block_id,
                                        end_block_offset,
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
                            let st_action = state.clone();
                            let handlers = PageHandlers {
                                link: Rc::new(move |ch, url| {
                                    st_link.borrow_mut().suppress_until = now_ms() + 350.0;
                                    cx.emit(PagedEvent::Link { chapter: ch, url: url.into() });
                                }),
                                link_action: Rc::new(move |ch, url, action| {
                                    st_action.borrow_mut().suppress_until = now_ms() + 350.0;
                                    cx.emit(PagedEvent::LinkAction {
                                        chapter: ch,
                                        url: url.into(),
                                        action: action.into(),
                                    });
                                }),
                                image: Rc::new(move |src, alt| {
                                    cx.emit(PagedEvent::Image { src: src.into(), alt: alt.into() });
                                }),
                                annotation: Rc::new(move |id| {
                                    cx.emit(PagedEvent::Annotation { id: id.into() });
                                }),
                            };
                            let children = render_page_content(
                                &p.layout,
                                &visible,
                                p.start,
                                p.end,
                                &handlers,
                                p.chapter,
                                &palette,
                                &annotations,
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
                                let safe_top = safe_area().top.0 as f32;
                                layer = layer
                                    .child(
                                        view()
                                            .absolute()
                                            .left(px(0.0))
                                            .right(px(0.0))
                                            .top(px(0.0))
                                            .h(px(header_h as f32))
                                            .test_id(header_id)
                                            .child(
                                                view()
                                                    .absolute()
                                                    .left(px(0.0))
                                                    .right(px(0.0))
                                                    .top(px(safe_top + 6.0))
                                                    .h(px(38.0))
                                                    .items_center()
                                                    .justify_center()
                                                    .child(
                                                        text(props.title.get())
                                                            .allow_font_scaling(false)
                                                            .text_size(px(12.0))
                                                            .line_height(nsh_core::LineHeight::Points(px(16.0)))
                                                            .text_color(palette.muted),
                                                    ),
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
