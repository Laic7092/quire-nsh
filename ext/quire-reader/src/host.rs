use std::cell::RefCell;
use std::rc::Rc;

use nsh_core::prelude::*;
use serde_json::Value;

use crate::chapter::{apply_chapter_json, ChapterStore};
use crate::measure::MeasureCoordinator;
use crate::render::{num, PageHandlers};

pub(crate) struct Jump {
    pub chapter: u32,
    pub fraction: f64,
    pub anchor: Option<String>,
    pub target: Option<Value>,
    pub seq: i64,
}

pub(crate) fn json_or_null(raw: &str) -> Value {
    serde_json::from_str(raw).unwrap_or(Value::Null)
}

pub(crate) fn parse_jump(raw: &str) -> Jump {
    let value = json_or_null(raw);
    Jump {
        chapter: value.get("chapter").and_then(Value::as_u64).unwrap_or(0) as u32,
        fraction: value.get("fraction").and_then(Value::as_f64).unwrap_or(0.0),
        anchor: value.get("anchor").and_then(Value::as_str).map(str::to_string),
        target: value.get("target").cloned(),
        seq: value.get("seq").and_then(Value::as_i64).unwrap_or(0),
    }
}

pub(crate) fn chapter_count(chapters: &Value) -> u32 {
    chapters.as_array().map(|items| items.len() as u32).unwrap_or(0)
}

pub(crate) fn page_margin(settings: &Value) -> f64 {
    num(settings, "pageMargin", 20.0).clamp(8.0, 48.0)
}

pub(crate) fn bind_measure_and_image_effects(
    measure: &MeasureCoordinator,
    image_rev: Signal<u64>,
    rebuild: Rc<dyn Fn()>,
) {
    {
        let measure = measure.clone();
        let rebuild = rebuild.clone();
        effect(move || {
            let _ = measure.tick.get();
            rebuild();
        });
    }
    effect(move || {
        let _ = image_rev.get();
        rebuild();
    });
}

pub(crate) fn bind_chapter_effects(
    chapter_update_json: Prop<SharedString>,
    chapters_json: Prop<SharedString>,
    store: Rc<RefCell<ChapterStore>>,
    rebuild: Rc<dyn Fn()>,
) {
    {
        let store = store.clone();
        let rebuild = rebuild.clone();
        effect(move || {
            let raw = chapter_update_json.get();
            if apply_chapter_json(&store, &raw) {
                rebuild();
            }
        });
    }
    effect(move || {
        let _ = chapters_json.get();
        rebuild();
    });
}

pub(crate) enum ReaderAction {
    Link {
        chapter: u32,
        url: SharedString,
    },
    LinkAction {
        chapter: u32,
        url: SharedString,
        action: SharedString,
    },
    Image {
        src: SharedString,
        alt: SharedString,
    },
    AnnotationAction {
        id: SharedString,
        action: SharedString,
    },
}

pub(crate) fn page_handlers<M, E>(mark_interaction: M, emit: E) -> PageHandlers
where
    M: Fn() + 'static,
    E: Fn(ReaderAction) + 'static,
{
    let mark = Rc::new(mark_interaction);
    let emit = Rc::new(emit);
    let mark_menu: Rc<dyn Fn()> = mark.clone();
    let mark_link = mark.clone();
    let emit_link = emit.clone();
    let mark_action = mark.clone();
    let mark_annotation = mark.clone();
    let emit_action = emit.clone();
    let emit_image = emit.clone();
    let emit_annotation = emit;
    PageHandlers {
        link: Rc::new(move |ch, url| {
            (mark_link)();
            emit_link(ReaderAction::Link {
                chapter: ch,
                url: url.into(),
            });
        }),
        link_action: Rc::new(move |ch, url, action| {
            (mark_action)();
            emit_action(ReaderAction::LinkAction {
                chapter: ch,
                url: url.into(),
                action: action.into(),
            });
        }),
        image: Rc::new(move |src, alt| {
            emit_image(ReaderAction::Image {
                src: src.into(),
                alt: alt.into(),
            });
        }),
        annotation_action: Rc::new(move |id, action| {
            (mark_annotation)();
            emit_annotation(ReaderAction::AnnotationAction {
                id: id.into(),
                action: action.into(),
            });
        }),
        mark_interaction: mark_menu,
    }
}

