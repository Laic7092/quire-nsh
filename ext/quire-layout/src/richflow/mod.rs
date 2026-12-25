use std::collections::HashMap;
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::Value;

use super::measure;
use super::split::parse_html;

use self::css::{compute_styles, css_owned, parse_rules_into, NodeStyles};
use self::layout::{apply_plan, layout_box, layout_children, Builder, MeasureMode};
use self::plan::LayoutPlan;
use self::types::{Cursor, LayoutOutput, MeasureOutput, PageOut};
use self::output::{find_body, paginate_units, serialize_output, serialize_requests};
use self::style::{base_style, parse_settings, Settings};

mod css;
mod inline;
mod introspect;
mod json;
mod layout;
mod output;
pub(super) mod plan;
mod selector;
pub mod style;
pub mod types;

pub(super) use introspect::{extract_search_text, image_sources};

struct PreparedChapter {
    arena: crate::split::Arena,
    node_styles: NodeStyles,
    settings: Settings,
}

static PREPARED_CACHE: OnceLock<Mutex<HashMap<(u64, usize, usize), Arc<PreparedChapter>>>> =
    OnceLock::new();

fn prepared_key(html: &str, options_json: &str) -> (u64, usize, usize) {
    let mut hasher = DefaultHasher::new();
    html.hash(&mut hasher);
    options_json.hash(&mut hasher);
    (hasher.finish(), html.len(), options_json.len())
}

fn prepare_chapter(html: &str, options_json: &str) -> Option<Arc<PreparedChapter>> {
    let key = prepared_key(html, options_json);
    let cache = PREPARED_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(prepared) = guard.get(&key) {
            return Some(prepared.clone());
        }
    }
    let options: Value = serde_json::from_str(options_json).ok()?;
    let settings = parse_settings(&options)?;
    let parsed = parse_html(html);
    let mut rules = Vec::new();
    let mut order = 0usize;
    if let Some(Value::Array(sheets)) = options.get("sheets") {
        for sheet in sheets {
            if let Some(css) = sheet.as_str() {
                parse_rules_into(&css_owned(css), &settings, &mut rules, &mut order);
            }
        }
    }
    let node_styles = compute_styles(&parsed.arena, &rules, &settings);
    let prepared = Arc::new(PreparedChapter {
        arena: parsed.arena,
        node_styles,
        settings,
    });
    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= 16 {
            guard.clear();
        }
        guard.insert(key, prepared.clone());
    }
    Some(prepared)
}

enum RunOutput {
    Requests(MeasureOutput, Arc<LayoutPlan>),
    Layout(LayoutOutput),
}

fn run_layout(html: &str, options_json: &str, measure_mode: MeasureMode) -> Option<RunOutput> {
    let prepared = prepare_chapter(html, options_json)?;
    let settings = &prepared.settings;
    let arena = &prepared.arena;
    let node_styles = &prepared.node_styles;
    let mut builder = Builder::new(settings.width, measure_mode);
    let body_id = find_body(arena).unwrap_or(0);
    let mut cursor = Cursor { y: 0.0, prev_margin_bottom: 0.0 };
    if body_id != 0 {
        layout_box(
            body_id,
            0.0,
            settings.width,
            &mut cursor,
            None,
            arena,
            node_styles,
            settings,
            &mut builder,
            None,
        );
    } else {
        let fallback = base_style(settings);
        let base = node_styles.styles[0].as_deref().unwrap_or(&fallback);
        let base_idx = builder.intern_style(base);
        layout_children(
            0,
            0.0,
            settings.width,
            &mut cursor,
            None,
            arena,
            node_styles,
            settings,
            &mut builder,
            None,
        );
        let _ = base_idx;
    }
    let height = builder.max_bottom.max(1.0);
    let width = settings.width;
    let paginate = settings.paginate;
    let page_height = settings.height;
    match builder.measure_mode {
        MeasureMode::Collect => {
            let styles = builder.styles.clone();
            let plan = Arc::new(LayoutPlan {
                width,
                height: page_height,
                paginate,
                styles,
                nodes: std::mem::take(&mut builder.plan_roots),
            });
            Some(RunOutput::Requests(
                MeasureOutput {
                    rich: true,
                    width,
                    height,
                    styles: builder.styles,
                    requests: builder.requests,
                },
                plan,
            ))
        }
        MeasureMode::Measured(_) => {
            let pages: Vec<PageOut> = if paginate {
                paginate_units(&builder.units, &builder.blocks, page_height)
            } else {
                Vec::new()
            };
            Some(RunOutput::Layout(LayoutOutput {
                width,
                height,
                styles: builder.styles,
                blocks: builder.blocks,
                boxes: builder.boxes,
                images: builder.images,
                anchors: builder.anchors,
                pages,
                paginate,
            }))
        }
    }
}

pub(super) fn measure_requests_typed(html: &str, options_json: &str) -> Option<MeasureOutput> {
    measure_requests_planned(html, options_json).map(|(output, _)| output)
}

pub(super) fn measure_requests_planned(
    html: &str,
    options_json: &str,
) -> Option<(MeasureOutput, Arc<LayoutPlan>)> {
    match run_layout(html, options_json, MeasureMode::Collect)? {
        RunOutput::Requests(output, plan) => Some((output, plan)),
        RunOutput::Layout(_) => None,
    }
}

pub(super) fn measure_requests(html: &str, options_json: &str) -> String {
    match measure_requests_typed(html, options_json) {
        Some(output) => serialize_requests(&output),
        None => "{\"ok\":false}".to_string(),
    }
}

pub(super) fn layout_planned_typed(
    plan: &LayoutPlan,
    measurements: HashMap<String, measure::MeasuredBlock>,
) -> LayoutOutput {
    apply_plan(plan, measurements)
}

pub(super) fn layout_measured_typed(
    html: &str,
    options_json: &str,
    measurements: HashMap<String, measure::MeasuredBlock>,
) -> Option<LayoutOutput> {
    let (_, plan) = measure_requests_planned(html, options_json)?;
    Some(apply_plan(&plan, measurements))
}

pub(super) fn layout_html_measured(
    html: &str,
    options_json: &str,
    measurements_json: &str,
) -> String {
    let measurements = measure::parse_measurements(measurements_json);
    match layout_measured_typed(html, options_json, measurements) {
        Some(layout) => serialize_output(&layout),
        None => "{\"ok\":false}".to_string(),
    }
}
