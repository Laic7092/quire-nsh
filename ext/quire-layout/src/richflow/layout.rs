use std::collections::HashMap;

use crate::measure;
use crate::split::Arena;

use super::css::NodeStyles;
use super::inline::{
    contains_block_child, contains_image, has_inline_image, inline_images_fit, resolve_image_size,
    utf16_len, visit_inline_node, InlineCtx,
};
use super::json::style_json;
use super::output::paginate_units;
use super::plan::{
    BlockMarkerPlan, BlockPlan, BoxPlan, ImagePlan, LayoutPlan, PlanNode, RulePlan,
    TableCellPlan, TablePlan, TableRowPlan,
};
use super::style::{base_style, get_attr, Len, Settings, Style};
use super::types::{
    BlockOut, BoxOut, Cursor, ImageOut, InlineOut, LayoutOutput, LineOut, MarkerOut, Metrics,
    RequestOut, Unit,
};

pub(super) enum MeasureMode {
    Collect,
    Measured(HashMap<String, measure::MeasuredBlock>),
}

pub(super) struct Builder {
    pub(super) styles: Vec<Style>,
    pub(super) style_map: HashMap<String, usize>,
    pub(super) blocks: Vec<BlockOut>,
    pub(super) block_seq: usize,
    pub(super) boxes: Vec<BoxOut>,
    pub(super) images: Vec<ImageOut>,
    pub(super) anchors: Vec<(String, f64)>,
    pub(super) units: Vec<Unit>,
    pub(super) max_bottom: f64,
    pub(super) current_width: f64,
    pub(super) measure_mode: MeasureMode,
    pub(super) requests: Vec<RequestOut>,
    pub(super) plan_stack: Vec<Vec<PlanNode>>,
    pub(super) plan_roots: Vec<PlanNode>,
    pub(super) image_seq: usize,
}

impl Builder {
    pub(super) fn new(width: f64, measure_mode: MeasureMode) -> Self {
        Builder {
            styles: Vec::new(),
            style_map: HashMap::new(),
            blocks: Vec::new(),
            block_seq: 0,
            boxes: Vec::new(),
            images: Vec::new(),
            anchors: Vec::new(),
            units: Vec::new(),
            max_bottom: 1.0,
            current_width: width,
            measure_mode,
            requests: Vec::new(),
            plan_stack: Vec::new(),
            plan_roots: Vec::new(),
            image_seq: 0,
        }
    }

    pub(super) fn plan_begin(&mut self) {
        if self.collecting() {
            self.plan_stack.push(Vec::new());
        }
    }

    pub(super) fn plan_push(&mut self, node: PlanNode) {
        if self.collecting() {
            if let Some(frame) = self.plan_stack.last_mut() {
                frame.push(node);
            } else {
                self.plan_roots.push(node);
            }
        }
    }

    pub(super) fn plan_end_container(&mut self, make: impl FnOnce(Vec<PlanNode>) -> PlanNode) {
        if self.collecting() {
            if let Some(children) = self.plan_stack.pop() {
                self.plan_push(make(children));
            }
        }
    }

    pub(super) fn plan_take_frame(&mut self) -> Vec<PlanNode> {
        self.plan_stack.pop().unwrap_or_default()
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn resolve_lines(
        &mut self,
        id: &str,
        plain: &str,
        style: &Style,
        style_idx: usize,
        width: f64,
        nodes: &[InlineOut],
    ) -> Option<(Vec<LineOut>, f64)> {
        match &mut self.measure_mode {
            MeasureMode::Collect => {
                let line_height = style.line_height.max(1.0);
                self.requests.push(RequestOut {
                    id: id.to_string(),
                    width,
                    style: style_idx,
                    plain: plain.to_string(),
                    nodes: nodes.to_vec(),
                });
                Some((
                    vec![LineOut {
                        y: 0.0,
                        height: line_height,
                        start: 0,
                        end: utf16_len(plain),
                        text: String::new(),
                    }],
                    line_height,
                ))
            }
            MeasureMode::Measured(map) => {
                let line_height = style.line_height.max(1.0);
                let Some(measured) = map.get(id) else {
                    return Some((
                        vec![LineOut {
                            y: 0.0,
                            height: line_height,
                            start: 0,
                            end: utf16_len(plain),
                            text: String::new(),
                        }],
                        line_height,
                    ));
                };
                let mut lines: Vec<LineOut> = measured
                    .lines
                    .iter()
                    .map(|line| LineOut {
                        y: line.y,
                        height: if line.height > 0.0 {
                            line.height
                        } else {
                            line_height
                        },
                        start: line.start,
                        end: line.end,
                        text: line.text.clone(),
                    })
                    .collect();
                if lines.is_empty() {
                    lines.push(LineOut {
                        y: 0.0,
                        height: line_height,
                        start: 0,
                        end: utf16_len(plain),
                        text: String::new(),
                    });
                }
                let height = if measured.height > 0.0 {
                    measured.height
                } else {
                    lines
                        .iter()
                        .map(|line| line.y + line.height)
                        .fold(line_height, f64::max)
                };
                Some((lines, height))
            }
        }
    }

    pub(super) fn intern_style(&mut self, style: &Style) -> usize {
        let json = style_json(style);
        if let Some(index) = self.style_map.get(json) {
            return *index;
        }
        let index = self.styles.len();
        self.styles.push(style.clone());
        self.style_map.insert(json.to_string(), index);
        index
    }

    pub(super) fn collecting(&self) -> bool {
        matches!(self.measure_mode, MeasureMode::Collect)
    }

    pub(super) fn note_bottom(&mut self, y: f64, height: f64) {
        let bottom = y + height;
        if bottom > self.max_bottom {
            self.max_bottom = bottom;
        }
    }
}
pub(super) fn attr_length(raw: &str, base: f64) -> Option<f64> {
    let text = raw.trim().to_ascii_lowercase();
    if text.is_empty() {
        return None;
    }
    if let Some(rest) = text.strip_suffix('%') {
        return rest.trim().parse::<f64>().ok().map(|n| n / 100.0 * base);
    }
    let cleaned = text.strip_suffix("px").unwrap_or(&text);
    cleaned.parse::<f64>().ok()
}

pub(super) fn border_width(width: f64, style: &str) -> f64 {
    if style == "none" || style == "hidden" {
        0.0
    } else {
        width.max(0.0)
    }
}

pub(super) fn box_metrics(style: &Style, attrs: &[(String, String)], parent_width: f64, is_root: bool) -> Metrics {
    let margin_top = style.margin_top.resolve(parent_width);
    let margin_right = style.margin_right.resolve(parent_width);
    let margin_bottom = style.margin_bottom.resolve(parent_width);
    let margin_left = style.margin_left.resolve(parent_width);
    let padding_top = style.padding_top.resolve(parent_width).max(0.0);
    let padding_right = style.padding_right.resolve(parent_width).max(0.0);
    let padding_bottom = style.padding_bottom.resolve(parent_width).max(0.0);
    let padding_left = style.padding_left.resolve(parent_width).max(0.0);
    let border_top = border_width(style.border_top_width, &style.border_top_style);
    let border_right = border_width(style.border_right_width, &style.border_right_style);
    let border_bottom = border_width(style.border_bottom_width, &style.border_bottom_style);
    let border_left = border_width(style.border_left_width, &style.border_left_style);
    let pad_border_x = padding_left + padding_right + border_left + border_right;
    let available = (parent_width - margin_left - margin_right).max(0.0);
    let mut css_width: Option<f64> = None;
    if let Some(width) = style.width {
        css_width = Some(width.resolve(parent_width).max(0.0));
    } else if let Some(raw) = get_attr(attrs, "width") {
        css_width = attr_length(raw, parent_width);
    }
    let mut width = if let Some(css_width) = css_width {
        if style.box_sizing == "border-box" {
            css_width
        } else {
            css_width + pad_border_x
        }
    } else {
        available
    };
    if let Some(min_width) = style.min_width {
        width = width.max(min_width.resolve(parent_width));
    }
    if let Some(max_width) = style.max_width {
        width = width.min(max_width.resolve(parent_width));
    }
    width = width.max(pad_border_x.min(available));
    let _ = is_root;
    let content_width = (width - pad_border_x).max(1.0);
    Metrics {
        margin_top,
        margin_right,
        margin_bottom,
        margin_left,
        margin_left_auto: style.margin_left_auto,
        margin_right_auto: style.margin_right_auto,
        padding_top,
        padding_right,
        padding_bottom,
        padding_left,
        border_top,
        border_right,
        border_bottom,
        border_left,
        width,
        content_width,
    }
}

pub(super) fn has_box_decoration(style: &Style) -> bool {
    style.background_color.is_some()
        || (style.border_top_width > 0.0 && style.border_top_style != "none" && style.border_top_style != "hidden")
        || (style.border_right_width > 0.0 && style.border_right_style != "none" && style.border_right_style != "hidden")
        || (style.border_bottom_width > 0.0 && style.border_bottom_style != "none" && style.border_bottom_style != "hidden")
        || (style.border_left_width > 0.0 && style.border_left_style != "none" && style.border_left_style != "hidden")
}

pub(super) struct MarkerSpec {
    pub(super) text: String,
    pub(super) width: f64,
    pub(super) style: Style,
}

pub(super) fn to_alpha(mut value: i32) -> String {
    let mut out = String::new();
    while value > 0 {
        value -= 1;
        let ch = (b'a' + (value % 26) as u8) as char;
        out.insert(0, ch);
        value /= 26;
    }
    out
}

pub(super) fn to_roman(mut value: i32) -> String {
    let table: [(i32, &str); 13] = [
        (1000, "M"), (900, "CM"), (500, "D"), (400, "CD"), (100, "C"), (90, "XC"),
        (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I"),
    ];
    let mut out = String::new();
    for (n, sym) in table {
        while value >= n {
            out.push_str(sym);
            value -= n;
        }
    }
    out
}

pub(super) fn to_chinese_number(value: i32) -> String {
    let digits = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
    if value <= 0 {
        return value.to_string();
    }
    if value < 10 {
        return digits[value as usize].to_string();
    }
    if value < 20 {
        return format!("十{}", if value == 10 { "" } else { digits[(value - 10) as usize] });
    }
    if value < 100 {
        let tens = value / 10;
        let ones = value % 10;
        return format!(
            "{}十{}",
            digits[tens as usize],
            if ones > 0 { digits[ones as usize] } else { "" }
        );
    }
    value.to_string()
}

pub(super) fn marker_for_list(
    arena: &Arena,
    list_id: Option<usize>,
    list_style: &Style,
    index: usize,
) -> Option<MarkerSpec> {
    let list_node = list_id.map(|id| &arena.nodes[id]);
    let is_ordered = list_node.map(|node| node.tag == "ol").unwrap_or(list_style.list_style_type == "decimal");
    let kind = if is_ordered && list_style.list_style_type == "disc" {
        "decimal".to_string()
    } else {
        list_style.list_style_type.clone()
    };
    if kind == "none" {
        return None;
    }
    let start = list_node
        .and_then(|node| get_attr(&node.attrs, "start"))
        .and_then(|value| value.trim().parse::<i32>().ok())
        .unwrap_or(1);
    let n = start + index as i32;
    let text = match kind.as_str() {
        "circle" => "◦".to_string(),
        "square" => "▪".to_string(),
        "disc" => "•".to_string(),
        "lower-alpha" | "lower-latin" => format!("{}.", to_alpha(n).to_lowercase()),
        "upper-alpha" | "upper-latin" => format!("{}.", to_alpha(n).to_uppercase()),
        "lower-roman" => format!("{}.", to_roman(n).to_lowercase()),
        "upper-roman" => format!("{}.", to_roman(n).to_uppercase()),
        "decimal-leading-zero" => format!("{:02}.", n),
        "cjk-ideographic" | "japanese-formal" | "japanese-informal" => to_chinese_number(n),
        _ => format!("{}.", n),
    };
    let width = (list_style.font_size * 1.4).max(12.0);
    Some(MarkerSpec {
        text,
        width,
        style: list_style.clone(),
    })
}

#[allow(clippy::too_many_arguments)]
pub(super) fn layout_children(
    parent_id: usize,
    content_x: f64,
    content_width: f64,
    cursor: &mut Cursor,
    link_href: Option<&str>,
    arena: &Arena,
    node_styles: &NodeStyles,
    settings: &Settings,
    builder: &mut Builder,
    mut marker: Option<MarkerSpec>,
) {
    let fallback_style = base_style(settings);
    let parent_style = node_styles.styles[parent_id]
        .as_deref()
        .unwrap_or(&fallback_style);
    let parent_style_idx = builder.intern_style(parent_style);
    let mut inline_buffer: Vec<usize> = Vec::new();
    let children = &arena.nodes[parent_id].children;
    let is_list = matches!(arena.nodes[parent_id].tag.as_str(), "ul" | "ol" | "menu");
    let mut list_index = 0usize;
    let flush = |inline_buffer: &mut Vec<usize>,
                 cursor: &mut Cursor,
                 builder: &mut Builder,
                 marker: &mut Option<MarkerSpec>| {
        if inline_buffer.is_empty() {
            return;
        }
        let buffer = std::mem::take(inline_buffer);
        flush_inline_marked(
            &buffer,
            parent_id,
            parent_style,
            parent_style_idx,
            content_x,
            content_width,
            cursor,
            link_href,
            arena,
            node_styles,
            settings,
            builder,
            marker,
        );
    };
    for &child_id in children.iter() {
        let child = &arena.nodes[child_id];
        if child.is_text {
            inline_buffer.push(child_id);
            continue;
        }
        let child_style = node_styles.styles[child_id]
            .as_deref()
            .unwrap_or(parent_style);
        if child_style.display == "none" {
            continue;
        }
        let tag = child.tag.as_str();
        let display = child_style.display.as_str();
        let is_table = tag == "table" || display == "table";
        let is_block = matches!(
            display,
            "block" | "list-item" | "table" | "table-row-group" | "table-header-group"
                | "table-footer-group" | "table-row" | "table-caption"
        ) || is_table;
        let line_height = parent_style.line_height.max(1.0);
        let has_image = !is_block && contains_image(arena, child_id);
        let fits_line = !has_image
            || inline_images_fit(
                child_id,
                arena,
                node_styles,
                settings,
                content_width,
                line_height,
                &parent_style,
            );
        let block_link = tag == "a"
            && get_attr(&child.attrs, "href").is_some()
            && (is_block || !fits_line || contains_block_child(arena, node_styles, child_id));
        if block_link {
            flush(&mut inline_buffer, cursor, builder, &mut marker);
            let href = get_attr(&child.attrs, "href");
            layout_children(
                child_id,
                content_x,
                content_width,
                cursor,
                href,
                arena,
                node_styles,
                settings,
                builder,
                marker.take(),
            );
            continue;
        }
        if !is_block && fits_line {
            inline_buffer.push(child_id);
            continue;
        }
        flush(&mut inline_buffer, cursor, builder, &mut marker);
        if is_table {
            layout_table(
                child_id,
                content_x,
                content_width,
                cursor,
                arena,
                node_styles,
                settings,
                builder,
                marker.take(),
            );
            continue;
        }
        if matches!(tag, "img" | "svg" | "image") && get_attr(&child.attrs, "src").is_some() {
            layout_block_image(
                child_id,
                content_x,
                content_width,
                cursor,
                link_href,
                arena,
                node_styles,
                settings,
                builder,
            );
            continue;
        }
        if tag == "hr" {
            layout_rule(
                child_id,
                content_x,
                content_width,
                cursor,
                arena,
                node_styles,
                settings,
                builder,
            );
            continue;
        }
        let child_marker = if tag == "li" || display == "list-item" {
            let marker_style = if is_list { parent_style } else { child_style };
            let created = if let Some(existing) = marker.take() {
                Some(existing)
            } else {
                let list_node = if is_list { Some(parent_id) } else { None };
                marker_for_list(arena, list_node, marker_style, list_index)
            };
            if is_list {
                list_index += 1;
            }
            created
        } else {
            marker.take()
        };
        layout_box(
            child_id,
            content_x,
            content_width,
            cursor,
            link_href,
            arena,
            node_styles,
            settings,
            builder,
            child_marker,
        );
    }
    flush(&mut inline_buffer, cursor, builder, &mut marker);
}

#[allow(clippy::too_many_arguments)]
pub(super) fn flush_inline_marked(
    buffer: &[usize],
    parent_id: usize,
    parent_style: &Style,
    parent_style_idx: usize,
    x: f64,
    width: f64,
    cursor: &mut Cursor,
    link_href: Option<&str>,
    arena: &Arena,
    node_styles: &NodeStyles,
    settings: &Settings,
    builder: &mut Builder,
    pending_marker: &mut Option<MarkerSpec>,
) {
    if buffer.is_empty() {
        return;
    }
    builder.current_width = width;
    let mut ctx = InlineCtx {
        pending_space: false,
        has_content: false,
        last_break: false,
        plain: String::new(),
        anchors: Vec::new(),
    };
    let mut nodes = Vec::new();
    for node_id in buffer {
        visit_inline_node(
            *node_id,
            parent_style,
            parent_style_idx,
            link_href,
            arena,
            node_styles,
            settings,
            builder,
            &mut ctx,
            &mut nodes,
        );
    }
    if let Some(href) = link_href {
        if !nodes.is_empty() {
            let mut link_style = parent_style.clone();
            link_style.json_cache = std::sync::OnceLock::new();
            link_style.background_color = None;
            link_style.padding_top = Len::default();
            link_style.padding_right = Len::default();
            link_style.padding_bottom = Len::default();
            link_style.padding_left = Len::default();
            link_style.border_radius = 0.0;
            let link_style_idx = builder.intern_style(&link_style);
            nodes = vec![InlineOut::Group {
                style: link_style_idx,
                href: Some(href.to_string()),
                highlight: None,
                children: nodes,
            }];
        }
    }
    let plain = ctx.plain.trim_end_matches(|c: char| c.is_whitespace()).to_string();
    if plain.is_empty() && !has_inline_image(&nodes) {
        return;
    }
    let block_index = builder.block_seq;
    let id = format!("b{}", block_index + 1);
    if matches!(builder.measure_mode, MeasureMode::Collect) {
        let tag = arena.nodes[parent_id].tag.clone();
        let keep_with_next = matches!(tag.as_str(), "h1" | "h2" | "h3" | "h4" | "h5" | "h6");
        let line_height = parent_style.line_height.max(1.0);
        let marker = pending_marker.take().map(|spec| {
            let style_idx = builder.intern_style(&spec.style);
            BlockMarkerPlan {
                style: style_idx,
                x: x - spec.width - (parent_style.font_size * 0.2).round(),
                width: spec.width,
                text: spec.text,
            }
        });
        builder.plan_push(PlanNode::Block(BlockPlan {
            id: id.clone(),
            tag,
            style: parent_style_idx,
            x,
            width,
            line_height,
            plain: plain.clone(),
            nodes: nodes.clone(),
            marker,
            anchors: ctx.anchors.clone(),
            hidden: parent_style.visibility == "hidden",
            keep_with_next,
            break_before: parent_style.break_before.clone(),
            break_after: parent_style.break_after.clone(),
            break_inside: parent_style.break_inside.clone(),
            orphans: parent_style.orphans.max(1),
            widows: parent_style.widows.max(1),
        }));
        builder.requests.push(RequestOut {
            id,
            width,
            style: parent_style_idx,
            plain,
            nodes,
        });
        builder.block_seq += 1;
        let block_y = cursor.y;
        builder.note_bottom(block_y, line_height);
        cursor.y = block_y + line_height;
        cursor.prev_margin_bottom = 0.0;
        return;
    }
    builder.block_seq += 1;
    let Some((lines, height)) = builder.resolve_lines(
        &id,
        &plain,
        parent_style,
        parent_style_idx,
        width,
        &nodes,
    ) else {
        return;
    };
    if lines.is_empty() {
        return;
    }
    let block_y = cursor.y;
    let line_height = parent_style.line_height.max(1.0);
    let tag = arena.nodes[parent_id].tag.clone();
    let keep_with_next = matches!(tag.as_str(), "h1" | "h2" | "h3" | "h4" | "h5" | "h6");
    let break_before = parent_style.break_before.clone();
    let break_after = parent_style.break_after.clone();
    let break_inside = parent_style.break_inside.clone();
    let orphans = parent_style.orphans.max(1);
    let widows = parent_style.widows.max(1);
    let marker = pending_marker.take().map(|spec| {
        let style_idx = builder.intern_style(&spec.style);
        let marker_x = x - spec.width - (parent_style.font_size * 0.2).round();
        let marker_y = block_y + lines.first().map(|line| line.y).unwrap_or(0.0);
        MarkerOut {
            x: marker_x,
            y: marker_y,
            width: spec.width,
            text: spec.text,
            style: style_idx,
        }
    });
    builder.blocks.push(BlockOut {
        id,
        tag,
        style: parent_style_idx,
        x,
        y: block_y,
        width,
        height,
        line_height,
        lines: lines.clone(),
        plain: plain.clone(),
        nodes,
        marker,
        hidden: parent_style.visibility == "hidden",
        keep_with_next,
        break_before: break_before.clone(),
        break_after: break_after.clone(),
        break_inside: break_inside.clone(),
        orphans,
        widows,
    });
    for (anchor_id, offset) in &ctx.anchors {
        let line = lines
            .iter()
            .find(|line| *offset >= line.start && *offset < line.end)
            .or_else(|| lines.last());
        let y = block_y + line.map(|line| line.y).unwrap_or(0.0);
        builder.anchors.push((anchor_id.clone(), y));
    }
    let avoid_group = if break_inside == "avoid" { Some(block_index) } else { None };
    for (line_index, line) in lines.iter().enumerate() {
        builder.units.push(Unit {
            line: true,
            y: block_y + line.y,
            height: line.height.max(1.0),
            block: block_index,
            line_index,
            line_count: lines.len(),
            char_start: line.start,
            char_end: line.end,
            break_before: if line_index == 0 {
                break_before.clone()
            } else {
                "auto".to_string()
            },
            break_after: if line_index + 1 == lines.len() {
                break_after.clone()
            } else {
                "auto".to_string()
            },
            keep_with_next: keep_with_next && line_index + 1 == lines.len(),
            orphans,
            widows,
            avoid_group,
        });
    }
    builder.note_bottom(block_y, height);
    cursor.y = block_y + height;
    cursor.prev_margin_bottom = 0.0;
}

#[allow(clippy::too_many_arguments)]
pub(super) fn layout_box(
    node_id: usize,
    parent_x: f64,
    parent_width: f64,
    cursor: &mut Cursor,
    link_href: Option<&str>,
    arena: &Arena,
    node_styles: &NodeStyles,
    settings: &Settings,
    builder: &mut Builder,
    marker: Option<MarkerSpec>,
) {
    let node = &arena.nodes[node_id];
    let style = match &node_styles.styles[node_id] {
        Some(style) => style,
        None => return,
    };
    if style.display == "none" {
        return;
    }
    let attrs = &node.attrs;
    let metrics = box_metrics(style, attrs, parent_width, node.tag == "body");
    let mut box_x = parent_x + metrics.margin_left;
    let width = metrics.width;
    if style.width.is_some() || get_attr(&attrs, "width").is_some() {
        if metrics.margin_left_auto && metrics.margin_right_auto {
            box_x = parent_x + ((parent_width - width) / 2.0).max(0.0);
        } else if metrics.margin_left_auto {
            box_x = parent_x + (parent_width - width - metrics.margin_right).max(0.0);
        }
    }
    if box_x < parent_x {
        box_x = parent_x;
    }
    let collapsed_top = cursor.prev_margin_bottom.max(metrics.margin_top);
    let box_y = cursor.y + collapsed_top;
    let content_x = box_x + metrics.border_left + metrics.padding_left;
    let content_y = box_y + metrics.border_top + metrics.padding_top;
    let mut child_cursor = Cursor {
        y: content_y,
        prev_margin_bottom: 0.0,
    };
    let collecting = builder.collecting();
    let decorated = has_box_decoration(style);
    let box_style_idx = if decorated {
        Some(builder.intern_style(style))
    } else {
        None
    };
    let anchor_ids: Vec<String> = get_attr(attrs, "id")
        .or_else(|| get_attr(attrs, "name"))
        .filter(|id| !id.is_empty())
        .map(|id| vec![id.to_string()])
        .unwrap_or_default();
    let box_index = if decorated && !collecting {
        let style_idx = box_style_idx.unwrap();
        let index = builder.boxes.len();
        builder.boxes.push(BoxOut {
            x: box_x,
            y: box_y,
            width,
            height: 0.0,
            style: style_idx,
            hidden: style.visibility == "hidden",
        });
        Some(index)
    } else {
        None
    };
    if !collecting {
        for anchor_id in &anchor_ids {
            builder.anchors.push((anchor_id.clone(), box_y));
        }
    }
    if collecting {
        builder.plan_begin();
    }
    layout_children(
        node_id,
        content_x,
        metrics.content_width,
        &mut child_cursor,
        link_href,
        arena,
        node_styles,
        settings,
        builder,
        marker,
    );
    let content_height = (child_cursor.y - content_y).max(0.0);
    let explicit_height = style
        .height
        .map(|len| len.resolve(parent_width).max(0.0))
        .or_else(|| get_attr(&attrs, "height").and_then(|raw| attr_length(raw, parent_width)));
    let min_height = style.min_height.map(|len| len.resolve(parent_width));
    let max_height = style.max_height.map(|len| len.resolve(parent_width));
    let mut inner_height = explicit_height.unwrap_or(content_height);
    if let Some(min_height) = min_height {
        inner_height = inner_height.max(min_height);
    }
    if let Some(max_height) = max_height {
        inner_height = inner_height.min(max_height);
    }
    let pad_border_y = metrics.border_top
        + metrics.padding_top
        + metrics.padding_bottom
        + metrics.border_bottom;
    let box_height = (inner_height + pad_border_y).max(pad_border_y.min(1.0));
    if collecting {
        let children = builder.plan_take_frame();
        builder.plan_push(PlanNode::Box(BoxPlan {
            x: box_x,
            width,
            content_x,
            content_width: metrics.content_width,
            margin_top: metrics.margin_top,
            margin_bottom: metrics.margin_bottom,
            border_top: metrics.border_top,
            padding_top: metrics.padding_top,
            padding_bottom: metrics.padding_bottom,
            border_bottom: metrics.border_bottom,
            explicit_height,
            min_height,
            max_height,
            style: box_style_idx,
            hidden: style.visibility == "hidden",
            anchors: anchor_ids,
            children,
            empty: node.children.is_empty(),
            keep_with_next: matches!(node.tag.as_str(), "h1" | "h2" | "h3" | "h4" | "h5" | "h6"),
            break_before: style.break_before.clone(),
            break_after: style.break_after.clone(),
            break_inside: style.break_inside.clone(),
        }));
        builder.note_bottom(box_y, box_height);
        cursor.y = box_y + box_height.max(1.0);
        cursor.prev_margin_bottom = metrics.margin_bottom;
        return;
    }
    if let Some(index) = box_index {
        builder.boxes[index].height = box_height;
    }
    if node.children.is_empty() && box_height > 0.5 && !collecting {
        let avoid_group = if style.break_inside == "avoid" {
            Some(1_000_000 + builder.units.len())
        } else {
            None
        };
        builder.units.push(Unit {
            line: false,
            y: box_y,
            height: box_height,
            block: usize::MAX,
            line_index: 0,
            line_count: 0,
            char_start: 0,
            char_end: 0,
            break_before: style.break_before.clone(),
            break_after: style.break_after.clone(),
            keep_with_next: matches!(node.tag.as_str(), "h1" | "h2" | "h3" | "h4" | "h5" | "h6"),
            orphans: 1,
            widows: 1,
            avoid_group,
        });
    }
    builder.note_bottom(box_y, box_height);
    cursor.y = box_y + box_height;
    cursor.prev_margin_bottom = metrics.margin_bottom;
}

#[allow(clippy::too_many_arguments)]
pub(super) fn layout_block_image(
    node_id: usize,
    parent_x: f64,
    parent_width: f64,
    cursor: &mut Cursor,
    link_href: Option<&str>,
    arena: &Arena,
    node_styles: &NodeStyles,
    settings: &Settings,
    builder: &mut Builder,
) {
    let node = &arena.nodes[node_id];
    let style = match &node_styles.styles[node_id] {
        Some(style) => style,
        None => return,
    };
    let Some(src) = get_attr(&node.attrs, "src") else {
        return;
    };
    let attrs = &node.attrs;
    let metrics = box_metrics(style, attrs, parent_width, false);
    let size_width = (parent_width - metrics.margin_left - metrics.margin_right - metrics.padding_left - metrics.padding_right).max(1.0);
    let (image_width, image_height) = resolve_image_size(
        settings,
        src,
        attrs,
        style,
        size_width,
        settings.height,
    );
    let top_margin = cursor.prev_margin_bottom.max(metrics.margin_top);
    let y = cursor.y + top_margin;
    let outer_width = image_width
        + metrics.padding_left
        + metrics.padding_right
        + metrics.border_left
        + metrics.border_right;
    let align_center = (metrics.margin_left_auto && metrics.margin_right_auto) || style.text_align == "center";
    let align_right = style.text_align == "right" || style.text_align == "end" || style.float == "right";
    let mut box_x = parent_x + metrics.margin_left;
    if align_center {
        box_x = parent_x + ((parent_width - outer_width) / 2.0).max(0.0);
    } else if align_right {
        box_x = parent_x + (parent_width - outer_width - metrics.margin_right).max(0.0);
    }
    let draw_x = box_x + metrics.border_left + metrics.padding_left;
    let draw_y = y + metrics.border_top + metrics.padding_top;
    let draw_height = image_height
        + metrics.padding_top
        + metrics.padding_bottom
        + metrics.border_top
        + metrics.border_bottom;
    let collecting = builder.collecting();
    let decorated = has_box_decoration(style);
    let style_idx = builder.intern_style(style);
    if collecting {
        builder.image_seq += 1;
        let id = get_attr(attrs, "id")
            .or_else(|| get_attr(attrs, "name"))
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("img{}", builder.image_seq));
        let anchor_ids: Vec<String> = get_attr(attrs, "id")
            .or_else(|| get_attr(attrs, "name"))
            .filter(|anchor_id| !anchor_id.is_empty())
            .map(|anchor_id| vec![anchor_id.to_string()])
            .unwrap_or_default();
        builder.plan_push(PlanNode::Image(ImagePlan {
            id,
            x: box_x,
            outer_width,
            draw_x,
            draw_y_offset: metrics.border_top + metrics.padding_top,
            draw_height,
            width: image_width,
            height: image_height,
            src: src.to_string(),
            alt: get_attr(attrs, "alt").unwrap_or("").to_string(),
            href: link_href.map(|s| s.to_string()),
            margin_top: metrics.margin_top,
            margin_bottom: metrics.margin_bottom,
            style: style_idx,
            decorated,
            hidden: style.visibility == "hidden",
            anchors: anchor_ids,
            break_before: style.break_before.clone(),
            break_after: style.break_after.clone(),
            avoid: style.break_inside == "avoid",
        }));
        builder.note_bottom(y, draw_height);
        cursor.y = y + draw_height;
        cursor.prev_margin_bottom = metrics.margin_bottom;
        return;
    }
    if decorated {
        builder.boxes.push(BoxOut {
            x: box_x,
            y,
            width: outer_width,
            height: draw_height,
            style: style_idx,
            hidden: style.visibility == "hidden",
        });
    }
    if !collecting {
        let id = get_attr(attrs, "id")
            .or_else(|| get_attr(attrs, "name"))
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("img{}", builder.images.len() + 1));
        if let Some(anchor_id) = get_attr(attrs, "id").or_else(|| get_attr(attrs, "name")) {
            if !anchor_id.is_empty() {
                builder.anchors.push((anchor_id.to_string(), y));
            }
        }
        let alt = get_attr(attrs, "alt").unwrap_or("").to_string();
        builder.images.push(ImageOut {
            id,
            x: draw_x,
            y: draw_y,
            width: image_width,
            height: image_height,
            src: src.to_string(),
            alt,
            href: link_href.map(|s| s.to_string()),
            style: style_idx,
            hidden: style.visibility == "hidden",
        });
    }
    let avoid_group = if style.break_inside == "avoid" {
        Some(1_000_000 + builder.units.len())
    } else {
        None
    };
    if !collecting {
        builder.units.push(Unit {
        line: false,
        y,
        height: draw_height,
        block: usize::MAX,
        line_index: 0,
        line_count: 0,
        char_start: 0,
        char_end: 0,
        break_before: style.break_before.clone(),
        break_after: style.break_after.clone(),
        keep_with_next: false,
        orphans: 1,
        widows: 1,
        avoid_group,
        });
    }
    builder.note_bottom(y, draw_height);
    cursor.y = y + draw_height;
    cursor.prev_margin_bottom = metrics.margin_bottom;
}

#[allow(clippy::too_many_arguments)]
pub(super) fn layout_rule(
    node_id: usize,
    parent_x: f64,
    parent_width: f64,
    cursor: &mut Cursor,
    arena: &Arena,
    node_styles: &NodeStyles,
    _settings: &Settings,
    builder: &mut Builder,
) {
    let node = &arena.nodes[node_id];
    let style = match &node_styles.styles[node_id] {
        Some(style) => style,
        None => return,
    };
    let attrs = &node.attrs;
    let metrics = box_metrics(style, attrs, parent_width, false);
    let top_margin = cursor.prev_margin_bottom.max(metrics.margin_top);
    let y = cursor.y + top_margin;
    let height = style
        .border_top_width
        .max(style.height.map(|len| len.resolve(parent_width)).unwrap_or(0.0))
        .max(1.0);
    let width = (metrics.width - metrics.margin_left - metrics.margin_right).max(1.0);
    let collecting = builder.collecting();
    let style_idx = builder.intern_style(style);
    if collecting {
        builder.plan_push(PlanNode::Rule(RulePlan {
            x: parent_x + metrics.margin_left,
            width,
            height,
            margin_top: metrics.margin_top,
            margin_bottom: metrics.margin_bottom,
            style: style_idx,
            hidden: style.visibility == "hidden",
            break_before: style.break_before.clone(),
            break_after: style.break_after.clone(),
            avoid: style.break_inside == "avoid",
        }));
        builder.note_bottom(y, height);
        cursor.y = y + height;
        cursor.prev_margin_bottom = metrics.margin_bottom;
        return;
    }
    if !collecting {
        builder.boxes.push(BoxOut {
            x: parent_x + metrics.margin_left,
            y,
            width,
            height,
            style: style_idx,
            hidden: style.visibility == "hidden",
        });
        let avoid_group = if style.break_inside == "avoid" {
            Some(1_000_000 + builder.units.len())
        } else {
            None
        };
        builder.units.push(Unit {
            line: false,
            y,
            height,
            block: usize::MAX,
            line_index: 0,
            line_count: 0,
            char_start: 0,
            char_end: 0,
            break_before: style.break_before.clone(),
            break_after: style.break_after.clone(),
            keep_with_next: false,
            orphans: 1,
            widows: 1,
            avoid_group,
        });
    }
    builder.note_bottom(y, height);
    cursor.y = y + height;
    cursor.prev_margin_bottom = metrics.margin_bottom;
}

#[allow(clippy::too_many_arguments)]
pub(super) fn layout_table(
    node_id: usize,
    parent_x: f64,
    parent_width: f64,
    cursor: &mut Cursor,
    arena: &Arena,
    node_styles: &NodeStyles,
    settings: &Settings,
    builder: &mut Builder,
    _marker: Option<MarkerSpec>,
) {
    let node = &arena.nodes[node_id];
    let style = match &node_styles.styles[node_id] {
        Some(style) => style.clone(),
        None => return,
    };
    let attrs = node.attrs.clone();
    let metrics = box_metrics(&style, &attrs, parent_width, false);
    let top_margin = cursor.prev_margin_bottom.max(metrics.margin_top);
    let table_y = cursor.y + top_margin;
    let table_x = parent_x + metrics.margin_left;
    let table_width = metrics.width;
    let content_x = table_x + metrics.border_left + metrics.padding_left;
    let content_width = metrics.content_width;
    let collecting = builder.collecting();
    let style_idx = builder.intern_style(&style);
    let table_decorated = has_box_decoration(&style);
    let table_box_index = if table_decorated && !collecting {
        let index = builder.boxes.len();
        builder.boxes.push(BoxOut {
            x: table_x,
            y: table_y,
            width: table_width,
            height: 0.0,
            style: style_idx,
            hidden: style.visibility == "hidden",
        });
        Some(index)
    } else {
        None
    };
    let table_anchors: Vec<String> = get_attr(&attrs, "id")
        .or_else(|| get_attr(&attrs, "name"))
        .filter(|id| !id.is_empty())
        .map(|id| vec![id.to_string()])
        .unwrap_or_default();
    if !collecting {
        for id in &table_anchors {
            builder.anchors.push((id.clone(), table_y));
        }
    }
    struct RowInfo {
        id: usize,
        _header: bool,
        cells: Vec<usize>,
    }
    fn collect_rows(arena: &Arena, node_id: usize, in_header: bool, out: &mut Vec<RowInfo>) {
        let node = &arena.nodes[node_id];
        if node.is_text {
            return;
        }
        if node.tag == "tr" {
            let cells = node
                .children
                .iter()
                .copied()
                .filter(|id| {
                    let child = &arena.nodes[*id];
                    !child.is_text && matches!(child.tag.as_str(), "td" | "th")
                })
                .collect();
            out.push(RowInfo { id: node_id, _header: in_header, cells });
            return;
        }
        if node.tag == "caption" {
            return;
        }
        let header = in_header || node.tag == "thead";
        for child in &node.children {
            let child_node = &arena.nodes[*child];
            if !child_node.is_text && matches!(child_node.tag.as_str(), "tr" | "thead" | "tbody" | "tfoot") {
                collect_rows(arena, *child, header, out);
            }
        }
    }
    let mut rows = Vec::new();
    for child in &node.children {
        let child_node = &arena.nodes[*child];
        if !child_node.is_text && matches!(child_node.tag.as_str(), "tr" | "thead" | "tbody" | "tfoot") {
            collect_rows(arena, *child, false, &mut rows);
        }
    }
    let max_cols = rows
        .iter()
        .map(|row| {
            row.cells
                .iter()
                .map(|id| {
                    get_attr(&arena.nodes[*id].attrs, "colspan")
                        .and_then(|v| v.parse::<usize>().ok())
                        .unwrap_or(1)
                        .max(1)
                })
                .sum::<usize>()
        })
        .max()
        .unwrap_or(0)
        .max(1);
    let col_width = content_width / max_cols as f64;
    if collecting {
        let mut table_rows = Vec::new();
        for row in &rows {
            let row_style = node_styles.styles[row.id]
                .clone()
                .unwrap_or_else(|| style.clone());
            let row_decorated = has_box_decoration(&row_style);
            let row_style_idx = if row_decorated {
                builder.intern_style(&row_style)
            } else {
                0
            };
            let mut cell_x = content_x;
            let mut cells = Vec::new();
            for cell_id in &row.cells {
                let cell = &arena.nodes[*cell_id];
                let cell_style = node_styles.styles[*cell_id]
                    .clone()
                    .unwrap_or_else(|| row_style.clone());
                let colspan = get_attr(&cell.attrs, "colspan")
                    .and_then(|v| v.parse::<usize>().ok())
                    .unwrap_or(1)
                    .max(1)
                    .min(max_cols);
                let cell_width = col_width * colspan as f64;
                let cell_metrics = box_metrics(&cell_style, &cell.attrs, cell_width, false);
                let cell_content_x = cell_x + cell_metrics.border_left + cell_metrics.padding_left;
                let cell_content_y = table_y + cell_metrics.border_top + cell_metrics.padding_top;
                let mut cell_cursor = Cursor {
                    y: cell_content_y,
                    prev_margin_bottom: 0.0,
                };
                let cell_decorated = has_box_decoration(&cell_style);
                let cell_style_idx = if cell_decorated {
                    builder.intern_style(&cell_style)
                } else {
                    0
                };
                builder.plan_begin();
                layout_children(
                    *cell_id,
                    cell_content_x,
                    cell_metrics.content_width,
                    &mut cell_cursor,
                    None,
                    arena,
                    node_styles,
                    settings,
                    builder,
                    None,
                );
                let children = builder.plan_take_frame();
                let explicit_height = cell_style
                    .height
                    .map(|len| len.resolve(cell_width))
                    .unwrap_or(0.0);
                let cell_anchors: Vec<String> = get_attr(&cell.attrs, "id")
                    .or_else(|| get_attr(&cell.attrs, "name"))
                    .filter(|id| !id.is_empty())
                    .map(|id| vec![id.to_string()])
                    .unwrap_or_default();
                cells.push(TableCellPlan {
                    anchors: cell_anchors,
                    x: cell_x,
                    width: cell_width,
                    content_x: cell_content_x,
                    content_width: cell_metrics.content_width,
                    border_top: cell_metrics.border_top,
                    padding_top: cell_metrics.padding_top,
                    border_bottom: cell_metrics.border_bottom,
                    padding_bottom: cell_metrics.padding_bottom,
                    explicit_height,
                    style: cell_style_idx,
                    decorated: cell_decorated,
                    hidden: cell_style.visibility == "hidden",
                    children,
                });
                cell_x += cell_width;
            }
            table_rows.push(TableRowPlan {
                style: row_style_idx,
                line_height: row_style.line_height.max(1.0),
                decorated: row_decorated,
                hidden: row_style.visibility == "hidden",
                anchors: Vec::new(),
                avoid: row_style.break_inside == "avoid",
                cells,
            });
        }
        builder.plan_push(PlanNode::Table(TablePlan {
            x: table_x,
            width: table_width,
            content_x,
            content_width,
            margin_top: metrics.margin_top,
            margin_bottom: metrics.margin_bottom,
            border_top: metrics.border_top,
            padding_top: metrics.padding_top,
            padding_bottom: metrics.padding_bottom,
            border_bottom: metrics.border_bottom,
            style: style_idx,
            decorated: table_decorated,
            hidden: style.visibility == "hidden",
            anchors: table_anchors,
            break_before: style.break_before.clone(),
            break_after: style.break_after.clone(),
            avoid: style.break_inside == "avoid",
            rows: table_rows,
        }));
        builder.note_bottom(table_y, 1.0);
        cursor.y = table_y + 1.0;
        cursor.prev_margin_bottom = metrics.margin_bottom;
        return;
    }
    let mut row_y = table_y + metrics.border_top + metrics.padding_top;
    let table_avoid_group = if style.break_inside == "avoid" {
        Some(1_000_000 + builder.units.len())
    } else {
        None
    };
    let row_count = rows.len();
    for (row_index, row) in rows.iter().enumerate() {
        let row_style = node_styles.styles[row.id]
            .clone()
            .unwrap_or_else(|| style.clone());
        let row_box_index = if has_box_decoration(&row_style) {
            let idx = builder.boxes.len();
            let sidx = builder.intern_style(&row_style);
            builder.boxes.push(BoxOut {
                x: content_x,
                y: row_y,
                width: content_width,
                height: 0.0,
                style: sidx,
                hidden: row_style.visibility == "hidden",
            });
            Some(idx)
        } else {
            None
        };
        let mut cell_x = content_x;
        let mut cell_boxes: Vec<(usize, f64)> = Vec::new();
        let mut row_height = 0.0f64;
        for cell_id in &row.cells {
            let cell = &arena.nodes[*cell_id];
            let cell_style = node_styles.styles[*cell_id]
                .clone()
                .unwrap_or_else(|| row_style.clone());
            let colspan = get_attr(&cell.attrs, "colspan")
                .and_then(|v| v.parse::<usize>().ok())
                .unwrap_or(1)
                .max(1)
                .min(max_cols);
            let cell_width = col_width * colspan as f64;
            let cell_metrics = box_metrics(&cell_style, &cell.attrs, cell_width, false);
            let cell_content_x = cell_x + cell_metrics.border_left + cell_metrics.padding_left;
            let cell_content_y = row_y + cell_metrics.border_top + cell_metrics.padding_top;
            let mut cell_cursor = Cursor {
                y: cell_content_y,
                prev_margin_bottom: 0.0,
            };
            let cell_box_idx = if has_box_decoration(&cell_style) {
                let sidx = builder.intern_style(&cell_style);
                let idx = builder.boxes.len();
                builder.boxes.push(BoxOut {
                    x: cell_x,
                    y: row_y,
                    width: cell_width,
                    height: 0.0,
                    style: sidx,
                    hidden: cell_style.visibility == "hidden",
                });
                Some(idx)
            } else {
                None
            };
            if let Some(id) = get_attr(&cell.attrs, "id").or_else(|| get_attr(&cell.attrs, "name")) {
                if !id.is_empty() {
                    builder.anchors.push((id.to_string(), row_y));
                }
            }
            layout_children(
                *cell_id,
                cell_content_x,
                cell_metrics.content_width,
                &mut cell_cursor,
                None,
                arena,
                node_styles,
                settings,
                builder,
                None,
            );
            let content_height = (cell_cursor.y - cell_content_y).max(0.0);
            let explicit_height = cell_style.height.map(|len| len.resolve(cell_width)).unwrap_or(0.0);
            let cell_height = (content_height.max(explicit_height)
                + cell_metrics.border_top
                + cell_metrics.padding_top
                + cell_metrics.padding_bottom
                + cell_metrics.border_bottom)
                .max(1.0);
            if let Some(idx) = cell_box_idx {
                builder.boxes[idx].height = cell_height;
                cell_boxes.push((idx, cell_height));
            }
            row_height = row_height.max(cell_height);
            cell_x += cell_width;
        }
        if row_height <= 0.0 {
            row_height = row_style.line_height.max(1.0);
        }
        for (idx, _) in cell_boxes {
            builder.boxes[idx].height = row_height;
        }
        let row_avoid = table_avoid_group.or_else(|| {
            if row_style.break_inside == "avoid" {
                Some(1_000_000 + builder.units.len())
            } else {
                None
            }
        });
        builder.units.push(Unit {
            line: false,
            y: row_y,
            height: row_height,
            block: usize::MAX,
            line_index: 0,
            line_count: 0,
            char_start: 0,
            char_end: 0,
            break_before: if row_index == 0 { style.break_before.clone() } else { "auto".to_string() },
            break_after: if row_index + 1 == row_count { style.break_after.clone() } else { "auto".to_string() },
            keep_with_next: false,
            orphans: 1,
            widows: 1,
            avoid_group: row_avoid,
        });
        if let Some(idx) = row_box_index {
            builder.boxes[idx].height = row_height;
        }
        row_y += row_height;
    }
    let table_height = (row_y - table_y + metrics.border_bottom + metrics.padding_bottom).max(1.0);
    if let Some(idx) = table_box_index {
        builder.boxes[idx].height = table_height;
    }
    builder.note_bottom(table_y, table_height);
    cursor.y = table_y + table_height;
    cursor.prev_margin_bottom = metrics.margin_bottom;
}

pub(super) fn apply_plan(
    plan: &LayoutPlan,
    measurements: HashMap<String, measure::MeasuredBlock>,
) -> LayoutOutput {
    let mut builder = Builder::new(plan.width, MeasureMode::Measured(measurements));
    builder.styles = plan.styles.clone();
    let mut cursor = Cursor {
        y: 0.0,
        prev_margin_bottom: 0.0,
    };
    for node in &plan.nodes {
        replay_node(node, &mut cursor, &mut builder, plan);
    }
    let height = builder.max_bottom.max(1.0);
    let pages = if plan.paginate {
        paginate_units(&builder.units, &builder.blocks, plan.height)
    } else {
        Vec::new()
    };
    LayoutOutput {
        width: plan.width,
        height,
        styles: builder.styles,
        blocks: builder.blocks,
        boxes: builder.boxes,
        images: builder.images,
        anchors: builder.anchors,
        pages,
        paginate: plan.paginate,
    }
}

fn replay_node(node: &PlanNode, cursor: &mut Cursor, builder: &mut Builder, plan: &LayoutPlan) {
    match node {
        PlanNode::Block(block) => replay_block(block, cursor, builder, plan),
        PlanNode::Box(container) => replay_box(container, cursor, builder, plan),
        PlanNode::Image(image) => replay_image(image, cursor, builder),
        PlanNode::Rule(rule) => replay_rule(rule, cursor, builder),
        PlanNode::Table(table) => replay_table(table, cursor, builder, plan),
    }
}

fn replay_block(block: &BlockPlan, cursor: &mut Cursor, builder: &mut Builder, plan: &LayoutPlan) {
    let Some(style) = plan.styles.get(block.style) else {
        return;
    };
    let Some((lines, height)) = builder.resolve_lines(
        &block.id,
        &block.plain,
        style,
        block.style,
        block.width,
        &block.nodes,
    ) else {
        return;
    };
    if lines.is_empty() {
        return;
    }
    let block_y = cursor.y;
    let block_index = builder.blocks.len();
    let marker = block.marker.as_ref().map(|spec| MarkerOut {
        x: spec.x,
        y: block_y + lines.first().map(|line| line.y).unwrap_or(0.0),
        width: spec.width,
        text: spec.text.clone(),
        style: spec.style,
    });
    builder.blocks.push(BlockOut {
        id: block.id.clone(),
        tag: block.tag.clone(),
        style: block.style,
        x: block.x,
        y: block_y,
        width: block.width,
        height,
        line_height: block.line_height,
        lines: lines.clone(),
        plain: block.plain.clone(),
        nodes: block.nodes.clone(),
        marker,
        hidden: block.hidden,
        keep_with_next: block.keep_with_next,
        break_before: block.break_before.clone(),
        break_after: block.break_after.clone(),
        break_inside: block.break_inside.clone(),
        orphans: block.orphans,
        widows: block.widows,
    });
    for (anchor_id, offset) in &block.anchors {
        let line = lines
            .iter()
            .find(|line| *offset >= line.start && *offset < line.end)
            .or_else(|| lines.last());
        let y = block_y + line.map(|line| line.y).unwrap_or(0.0);
        builder.anchors.push((anchor_id.clone(), y));
    }
    let avoid_group = if block.break_inside == "avoid" {
        Some(block_index)
    } else {
        None
    };
    for (line_index, line) in lines.iter().enumerate() {
        builder.units.push(Unit {
            line: true,
            y: block_y + line.y,
            height: line.height.max(1.0),
            block: block_index,
            line_index,
            line_count: lines.len(),
            char_start: line.start,
            char_end: line.end,
            break_before: if line_index == 0 {
                block.break_before.clone()
            } else {
                "auto".to_string()
            },
            break_after: if line_index + 1 == lines.len() {
                block.break_after.clone()
            } else {
                "auto".to_string()
            },
            keep_with_next: block.keep_with_next && line_index + 1 == lines.len(),
            orphans: block.orphans,
            widows: block.widows,
            avoid_group,
        });
    }
    builder.note_bottom(block_y, height);
    cursor.y = block_y + height;
    cursor.prev_margin_bottom = 0.0;
}

fn replay_box(plan_box: &BoxPlan, cursor: &mut Cursor, builder: &mut Builder, plan: &LayoutPlan) {
    let box_y = cursor.y + cursor.prev_margin_bottom.max(plan_box.margin_top);
    let content_y = box_y + plan_box.border_top + plan_box.padding_top;
    let mut child_cursor = Cursor {
        y: content_y,
        prev_margin_bottom: 0.0,
    };
    for child in &plan_box.children {
        replay_node(child, &mut child_cursor, builder, plan);
    }
    let content_height = (child_cursor.y - content_y).max(0.0);
    let mut inner_height = plan_box.explicit_height.unwrap_or(content_height);
    if let Some(min_height) = plan_box.min_height {
        inner_height = inner_height.max(min_height);
    }
    if let Some(max_height) = plan_box.max_height {
        inner_height = inner_height.min(max_height);
    }
    let pad_border_y = plan_box.border_top
        + plan_box.padding_top
        + plan_box.padding_bottom
        + plan_box.border_bottom;
    let box_height = (inner_height + pad_border_y).max(pad_border_y.min(1.0));
    if let Some(style) = plan_box.style {
        builder.boxes.push(BoxOut {
            x: plan_box.x,
            y: box_y,
            width: plan_box.width,
            height: box_height,
            style,
            hidden: plan_box.hidden,
        });
    }
    for anchor_id in &plan_box.anchors {
        builder.anchors.push((anchor_id.clone(), box_y));
    }
    if plan_box.empty && box_height > 0.5 {
        let avoid_group = if plan_box.break_inside == "avoid" {
            Some(1_000_000 + builder.units.len())
        } else {
            None
        };
        builder.units.push(Unit {
            line: false,
            y: box_y,
            height: box_height,
            block: usize::MAX,
            line_index: 0,
            line_count: 0,
            char_start: 0,
            char_end: 0,
            break_before: plan_box.break_before.clone(),
            break_after: plan_box.break_after.clone(),
            keep_with_next: plan_box.keep_with_next,
            orphans: 1,
            widows: 1,
            avoid_group,
        });
    }
    builder.note_bottom(box_y, box_height);
    cursor.y = box_y + box_height;
    cursor.prev_margin_bottom = plan_box.margin_bottom;
}

fn replay_image(image: &ImagePlan, cursor: &mut Cursor, builder: &mut Builder) {
    let y = cursor.y + cursor.prev_margin_bottom.max(image.margin_top);
    if image.decorated {
        builder.boxes.push(BoxOut {
            x: image.x,
            y,
            width: image.outer_width,
            height: image.draw_height,
            style: image.style,
            hidden: image.hidden,
        });
    }
    for anchor_id in &image.anchors {
        builder.anchors.push((anchor_id.clone(), y));
    }
    builder.images.push(ImageOut {
        id: image.id.clone(),
        x: image.draw_x,
        y: y + image.draw_y_offset,
        width: image.width,
        height: image.height,
        src: image.src.clone(),
        alt: image.alt.clone(),
        href: image.href.clone(),
        style: image.style,
        hidden: image.hidden,
    });
    let avoid_group = if image.avoid {
        Some(1_000_000 + builder.units.len())
    } else {
        None
    };
    builder.units.push(Unit {
        line: false,
        y,
        height: image.draw_height,
        block: usize::MAX,
        line_index: 0,
        line_count: 0,
        char_start: 0,
        char_end: 0,
        break_before: image.break_before.clone(),
        break_after: image.break_after.clone(),
        keep_with_next: false,
        orphans: 1,
        widows: 1,
        avoid_group,
    });
    builder.note_bottom(y, image.draw_height);
    cursor.y = y + image.draw_height;
    cursor.prev_margin_bottom = image.margin_bottom;
}

fn replay_rule(rule: &RulePlan, cursor: &mut Cursor, builder: &mut Builder) {
    let y = cursor.y + cursor.prev_margin_bottom.max(rule.margin_top);
    builder.boxes.push(BoxOut {
        x: rule.x,
        y,
        width: rule.width,
        height: rule.height,
        style: rule.style,
        hidden: rule.hidden,
    });
    let avoid_group = if rule.avoid {
        Some(1_000_000 + builder.units.len())
    } else {
        None
    };
    builder.units.push(Unit {
        line: false,
        y,
        height: rule.height,
        block: usize::MAX,
        line_index: 0,
        line_count: 0,
        char_start: 0,
        char_end: 0,
        break_before: rule.break_before.clone(),
        break_after: rule.break_after.clone(),
        keep_with_next: false,
        orphans: 1,
        widows: 1,
        avoid_group,
    });
    builder.note_bottom(y, rule.height);
    cursor.y = y + rule.height;
    cursor.prev_margin_bottom = rule.margin_bottom;
}

fn replay_table(table: &TablePlan, cursor: &mut Cursor, builder: &mut Builder, plan: &LayoutPlan) {
    let table_y = cursor.y + cursor.prev_margin_bottom.max(table.margin_top);
    let table_box_index = if table.decorated {
        let index = builder.boxes.len();
        builder.boxes.push(BoxOut {
            x: table.x,
            y: table_y,
            width: table.width,
            height: 0.0,
            style: table.style,
            hidden: table.hidden,
        });
        Some(index)
    } else {
        None
    };
    for anchor_id in &table.anchors {
        builder.anchors.push((anchor_id.clone(), table_y));
    }
    let table_avoid_group = if table.avoid {
        Some(1_000_000 + builder.units.len())
    } else {
        None
    };
    let row_count = table.rows.len();
    let mut row_y = table_y + table.border_top + table.padding_top;
    for (row_index, row) in table.rows.iter().enumerate() {
        let row_box_index = if row.decorated {
            let index = builder.boxes.len();
            builder.boxes.push(BoxOut {
                x: table.content_x,
                y: row_y,
                width: table.content_width,
                height: 0.0,
                style: row.style,
                hidden: row.hidden,
            });
            Some(index)
        } else {
            None
        };
        let mut row_height = 0.0f64;
        let mut cell_box_indices = Vec::new();
        for cell in &row.cells {
            let cell_content_y = row_y + cell.border_top + cell.padding_top;
            let cell_box_index = if cell.decorated {
                let index = builder.boxes.len();
                builder.boxes.push(BoxOut {
                    x: cell.x,
                    y: row_y,
                    width: cell.width,
                    height: 0.0,
                    style: cell.style,
                    hidden: cell.hidden,
                });
                Some(index)
            } else {
                None
            };
            for anchor_id in &cell.anchors {
                builder.anchors.push((anchor_id.clone(), row_y));
            }
            let mut cell_cursor = Cursor {
                y: cell_content_y,
                prev_margin_bottom: 0.0,
            };
            for child in &cell.children {
                replay_node(child, &mut cell_cursor, builder, plan);
            }
            let content_height = (cell_cursor.y - cell_content_y).max(0.0);
            let cell_height = (content_height.max(cell.explicit_height)
                + cell.border_top
                + cell.padding_top
                + cell.padding_bottom
                + cell.border_bottom)
                .max(1.0);
            if let Some(index) = cell_box_index {
                builder.boxes[index].height = cell_height;
                cell_box_indices.push(index);
            }
            row_height = row_height.max(cell_height);
        }
        if row_height <= 0.0 {
            row_height = row.line_height.max(1.0);
        }
        for index in cell_box_indices {
            builder.boxes[index].height = row_height;
        }
        let row_avoid = table_avoid_group.or_else(|| {
            if row.avoid {
                Some(1_000_000 + builder.units.len())
            } else {
                None
            }
        });
        builder.units.push(Unit {
            line: false,
            y: row_y,
            height: row_height,
            block: usize::MAX,
            line_index: 0,
            line_count: 0,
            char_start: 0,
            char_end: 0,
            break_before: if row_index == 0 {
                table.break_before.clone()
            } else {
                "auto".to_string()
            },
            break_after: if row_index + 1 == row_count {
                table.break_after.clone()
            } else {
                "auto".to_string()
            },
            keep_with_next: false,
            orphans: 1,
            widows: 1,
            avoid_group: row_avoid,
        });
        if let Some(index) = row_box_index {
            builder.boxes[index].height = row_height;
        }
        row_y += row_height;
    }
    let table_height =
        (row_y - table_y + table.border_bottom + table.padding_bottom).max(1.0);
    if let Some(index) = table_box_index {
        builder.boxes[index].height = table_height;
    }
    builder.note_bottom(table_y, table_height);
    cursor.y = table_y + table_height;
    cursor.prev_margin_bottom = table.margin_bottom;
}
