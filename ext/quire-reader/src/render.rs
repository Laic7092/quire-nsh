//! Rendering native layout JSON directly with NSH text/image primitives.
//! Pages are clipped views of the chapter's continuous flow; inline spans
//! keep their computed styles, links, images, ruby and highlights.

use nsh_core::EllipsizeMode;
use nsh_core::LineHeight;
use nsh_core::prelude::*;
use serde_json::Value;
use std::rc::Rc;
use std::str::FromStr;

#[derive(Clone)]
pub struct Palette {
    pub muted: Hsla,
    pub background: Hsla,
}

impl Palette {
    pub fn from_json(v: &Value) -> Self {
        let color = |key: &str, fallback: u32| {
            v.get(key)
                .and_then(Value::as_str)
                .and_then(|s| Hsla::from_str(s).ok())
                .unwrap_or_else(|| Hsla::from(rgb(fallback)))
        };
        let _ = (color("foreground", 0x1b1b1f), color("accent", 0x2563eb));
        Self {
            muted: color("muted", 0x71717a),
            background: color("background", 0xffffff),
        }
    }
}

#[derive(Clone)]
pub struct PageHandlers {
    pub link: Rc<dyn Fn(u32, String)>,
    pub link_long: Rc<dyn Fn(u32, String)>,
    pub image: Rc<dyn Fn(String, String)>,
}

impl PageHandlers {
    pub fn noop() -> Self {
        Self {
            link: Rc::new(|_, _| {}),
            link_long: Rc::new(|_, _| {}),
            image: Rc::new(|_, _| {}),
        }
    }
}

pub fn num(v: &Value, key: &str, fallback: f64) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(fallback)
}

pub fn color_of(v: &Value, key: &str) -> Option<Hsla> {
    v.get(key)
        .and_then(Value::as_str)
        .and_then(|s| Hsla::from_str(s).ok())
}

struct InlineParams {
    size: f32,
    line: f32,
    weight: u16,
    color: Option<Hsla>,
    family: Option<String>,
    letter: f32,
    align: String,
    italic: bool,
    deco: String,
    vertical: String,
}

fn inline_style(style: &Value) -> InlineParams {
    InlineParams {
        size: num(style, "fontSize", 18.0).max(1.0) as f32,
        line: num(style, "lineHeight", 27.0).max(1.0) as f32,
        weight: num(style, "fontWeight", 400.0).clamp(100.0, 900.0) as u16,
        color: color_of(style, "color"),
        family: style.get("fontFamily").and_then(Value::as_str).map(str::to_string),
        letter: num(style, "letterSpacing", 0.0) as f32,
        align: style
            .get("textAlign")
            .and_then(Value::as_str)
            .unwrap_or("left")
            .to_string(),
        italic: style.get("fontStyle").and_then(Value::as_str) == Some("italic"),
        deco: style
            .get("textDecorationLine")
            .and_then(Value::as_str)
            .unwrap_or("none")
            .to_string(),
        vertical: style
            .get("verticalAlign")
            .and_then(Value::as_str)
            .unwrap_or("baseline")
            .to_string(),
    }
}

fn apply_style(mut el: Text, p: &InlineParams, include_block: bool) -> Text {
    el = el
        .text_size(px(p.size))
        .line_height(LineHeight::Points(px(p.line)))
        .font_weight(FontWeight(p.weight));
    if let Some(c) = p.color {
        el = el.text_color(c);
    }
    if let Some(f) = &p.family {
        if !f.is_empty() {
            el = el.font_family(f.clone());
        }
    }
    if p.letter != 0.0 {
        el = el.letter_spacing(px(p.letter));
    }
    if include_block {
        match p.align.as_str() {
            "center" => el = el.text_center(),
            "right" | "end" => el = el.text_right(),
            "justify" => el = el.text_justify(),
            _ => {}
        }
    }
    if p.italic {
        el = el.italic();
    }
    if p.deco.contains("underline") && p.deco.contains("line-through") {
        el = el.underline().line_through();
    } else if p.deco.contains("underline") {
        el = el.underline();
    } else if p.deco.contains("line-through") {
        el = el.line_through();
    }
    match p.vertical.as_str() {
        "super" => el = el.align_text_top(),
        "sub" => el = el.align_text_bottom(),
        "text-top" => el = el.align_text_top(),
        "text-bottom" => el = el.align_text_bottom(),
        "middle" => el = el.align_middle(),
        _ => {}
    }
    el
}

fn render_inline(
    nodes: &[Value],
    styles: &[Value],
    link: Option<&str>,
    handlers: &PageHandlers,
    chapter: u32,
) -> Vec<AnyElement> {
    let mut out: Vec<AnyElement> = Vec::new();
    for node in nodes {
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("text");
        let style_value = node
            .get("style")
            .and_then(Value::as_u64)
            .and_then(|i| styles.get(i as usize))
            .unwrap_or(&Value::Null);
        let params = inline_style(style_value);
        let highlight = node.get("highlight").and_then(Value::as_str).unwrap_or("");
        match kind {
            "text" => {
                let content = node.get("text").and_then(Value::as_str).unwrap_or("");
                if content.is_empty() {
                    continue;
                }
                let mut el = apply_style(text(content.to_string()), &params, false);
                if !highlight.is_empty() {
                    if let Some(c) = Hsla::from_str(highlight).ok() {
                        el = el.bg(c);
                    }
                }
                out.push(el.into_element());
            }
            "br" => out.push(text("\n").into_element()),
            "group" => {
                let href = node
                    .get("href")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty());
                let active = href.or(link);
                let children = node
                    .get("children")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let kids = render_inline(children, styles, active, handlers, chapter);
                let mut el = apply_style(text(""), &params, false);
                if !highlight.is_empty() {
                    if let Some(c) = Hsla::from_str(highlight).ok() {
                        el = el.bg(c);
                    }
                }
                for child in kids {
                    el = el.child(child);
                }
                if let Some(h) = href {
                    let url = h.to_string();
                    let url_long = url.clone();
                    let h1 = handlers.clone();
                    let h2 = handlers.clone();
                    el = el
                        .on_press(move || (h1.link)(chapter, url.clone()))
                        .on_long_press(move || (h2.link_long)(chapter, url_long.clone()))
                        .on_context_menu({
                            let h3 = handlers.clone();
                            let url3 = h.to_string();
                            move |_: &ContextMenuEvent| (h3.link_long)(chapter, url3.clone())
                        });
                }
                out.push(el.into_element());
            }
            "image" => {
                let src = node.get("src").and_then(Value::as_str).unwrap_or("").to_string();
                let alt = node.get("alt").and_then(Value::as_str).unwrap_or("").to_string();
                let width = num(node, "width", 1.0).max(1.0) as f32;
                let height = num(node, "height", 1.0).max(1.0) as f32;
                let mut el = image(src.clone())
                    .w(px(width))
                    .h(px(height))
                    .object_fit(ResizeMode::Contain);
                if !alt.is_empty() {
                    el = el.label(alt.clone());
                }
                if let Some(h) = link.or(href_of(node)) {
                    let url = h.to_string();
                    let url_long = url.clone();
                    let url_ctx = url.clone();
                    let h1 = handlers.clone();
                    let h2 = handlers.clone();
                    let h3 = handlers.clone();
                    el = el
                        .on_press(move || (h1.link)(chapter, url.clone()))
                        .on_long_press(move || (h2.link_long)(chapter, url_long.clone()))
                        .on_context_menu(move |_: &ContextMenuEvent| (h3.link_long)(chapter, url_ctx.clone()));
                } else {
                    let src2 = src.clone();
                    let alt2 = alt.clone();
                    let h = handlers.clone();
                    el = el.on_press(move || (h.image)(src2.clone(), alt2.clone()));
                }
                out.push(el.into_element());
            }
            "ruby" => {
                let base_nodes = node
                    .get("base")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let rt = node.get("rt").and_then(Value::as_str).unwrap_or("");
                let base = render_inline(base_nodes, styles, link, handlers, chapter);
                let mut base_text = apply_style(text(""), &params, false);
                for child in base {
                    base_text = base_text.child(child);
                }
                let rt_size = (params.size * 0.52).max(6.0);
                let rt_text = text(rt.to_string())
                    .allow_font_scaling(false)
                    .text_size(px(rt_size))
                    .line_height(LineHeight::Points(px((rt_size * 1.05).max(6.0))));
                let rt_text = if let Some(c) = params.color {
                    rt_text.text_color(c)
                } else {
                    rt_text
                };
                out.push(
                    view()
                        .flex_col()
                        .items_center()
                        .child(base_text)
                        .child(rt_text)
                        .into_element(),
                );
            }
            _ => {}
        }
    }
    out
}

fn href_of(node: &Value) -> Option<&str> {
    node.get("href").and_then(Value::as_str).filter(|s| !s.is_empty())
}

fn block_indent(style: &Value, width: f64) -> f64 {
    let Some(indent) = style.get("textIndent") else {
        return 0.0;
    };
    let px_value = num(indent, "px", 0.0);
    let pct = num(indent, "pct", 0.0);
    (px_value + pct * width).max(0.0)
}

/// Builds one block of text exactly as it will be drawn. Measurement passes
/// and pages use this same builder, so native line boxes always match.
pub(crate) fn build_text_block(
    style: &Value,
    styles: &[Value],
    nodes: Option<&[Value]>,
    plain: &str,
    width: f64,
    handlers: &PageHandlers,
    chapter: u32,
) -> Text {
    let params = inline_style(style);
    let indent = block_indent(style, width);
    let mut el = match nodes {
        Some(nodes) => {
            let mut root = apply_style(text(""), &params, true);
            for child in render_inline(nodes, styles, None, handlers, chapter) {
                root = root.child(child);
            }
            root
        }
        None => apply_style(text(plain.to_string()), &params, true),
    };
    if indent > 0.0 {
        el = el.text_indent(px(indent as f32));
    }
    el.w(px(width.max(1.0) as f32))
}

fn box_view(style: &Value, x: f64, y: f64, w: f64, h: f64) -> View {
    let mut el = view()
        .absolute()
        .left(px(x as f32))
        .top(px(y as f32))
        .w(px(w.max(1.0) as f32))
        .h(px(h.max(1.0) as f32));
    if let Some(c) = color_of(style, "backgroundColor") {
        el = el.bg(c);
    }
    let radius = num(style, "borderRadius", 0.0) as f32;
    if radius > 0.0 {
        el = el.rounded(px(radius));
    }
    el
}

pub fn render_page_content(
    raw: &Value,
    page_start: f64,
    page_end: f64,
    handlers: &PageHandlers,
    chapter: u32,
) -> Vec<AnyElement> {
    let rich = raw.get("rich").and_then(Value::as_bool).unwrap_or(false);
    let mut out: Vec<AnyElement> = Vec::new();
    if rich {
        let styles = raw
            .get("styles")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        if let Some(boxes) = raw.get("boxes").and_then(Value::as_array) {
            for b in boxes {
                let x = num(b, "x", 0.0);
                let y = num(b, "y", 0.0);
                let h = num(b, "height", 0.0);
                if y + h <= page_start || y >= page_end {
                    continue;
                }
                let si = b.get("style").and_then(Value::as_u64).unwrap_or(0) as usize;
                let style = styles.get(si).unwrap_or(&Value::Null);
                let mut v = box_view(style, x, y - page_start, num(b, "width", 0.0), h);
                if b.get("hidden").and_then(Value::as_bool).unwrap_or(false) {
                    v = v.opacity(0.0);
                }
                out.push(v.into_element());
            }
        }
        if let Some(images) = raw.get("images").and_then(Value::as_array) {
            for im in images {
                let x = num(im, "x", 0.0);
                let y = num(im, "y", 0.0);
                let h = num(im, "height", 0.0);
                if y + h <= page_start || y >= page_end {
                    continue;
                }
                let src = im.get("src").and_then(Value::as_str).unwrap_or("").to_string();
                let alt = im.get("alt").and_then(Value::as_str).unwrap_or("").to_string();
                let href = im.get("href").and_then(Value::as_str).filter(|s| !s.is_empty());
                let w = num(im, "width", 1.0).max(1.0);
                let mut el = image(src.clone())
                    .absolute()
                    .left(px(x as f32))
                    .top(px((y - page_start) as f32))
                    .w(px(w as f32))
                    .h(px(h.max(1.0) as f32))
                    .object_fit(ResizeMode::Contain);
                if !alt.is_empty() {
                    el = el.label(alt.clone());
                }
                if let Some(href) = href {
                    let url = href.to_string();
                    let url_long = url.clone();
                    let url_ctx = url.clone();
                    let h1 = handlers.clone();
                    let h2 = handlers.clone();
                    let h3 = handlers.clone();
                    el = el
                        .on_press(move || (h1.link)(chapter, url.clone()))
                        .on_long_press(move || (h2.link_long)(chapter, url_long.clone()))
                        .on_context_menu(move |_: &ContextMenuEvent| (h3.link_long)(chapter, url_ctx.clone()));
                } else {
                    let src2 = src.clone();
                    let alt2 = alt.clone();
                    let h = handlers.clone();
                    el = el.on_press(move || (h.image)(src2.clone(), alt2.clone()));
                }
                if im.get("hidden").and_then(Value::as_bool).unwrap_or(false) {
                    el = el.opacity(0.0);
                }
                out.push(el.into_element());
            }
        }
        if let Some(blocks) = raw.get("blocks").and_then(Value::as_array) {
            for block in blocks {
                let x = num(block, "x", 0.0);
                let y = num(block, "y", 0.0);
                let h = num(block, "height", 0.0);
                if y + h <= page_start || y >= page_end {
                    continue;
                }
                let si = block.get("style").and_then(Value::as_u64).unwrap_or(0) as usize;
                let style = styles.get(si).unwrap_or(&Value::Null);
                let width = num(block, "width", 0.0).max(1.0);
                let hidden = block.get("hidden").and_then(Value::as_bool).unwrap_or(false);
                let nodes = block
                    .get("nodes")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                let mut el = build_text_block(
                    style,
                    styles,
                    Some(nodes),
                    "",
                    width,
                    handlers,
                    chapter,
                )
                .absolute()
                .left(px(x as f32))
                .top(px((y - page_start) as f32));
                if hidden {
                    el = el.opacity(0.0);
                }
                if let Some(marker) = block.get("marker").filter(|marker| !marker.is_null()) {
                    let my = num(marker, "y", 0.0);
                    let mi = marker.get("style").and_then(Value::as_u64).unwrap_or(0) as usize;
                    let marker_style = styles.get(mi).unwrap_or(&Value::Null);
                    let marker_params = inline_style(marker_style);
                    if my + marker_params.line as f64 > page_start && my < page_end {
                        let marker_text = marker.get("text").and_then(Value::as_str).unwrap_or("");
                        let mut marker_el = apply_style(
                            text(marker_text.to_string()),
                            &marker_params,
                            false,
                        )
                        .allow_font_scaling(false)
                        .text_right()
                        .absolute()
                        .left(px(num(marker, "x", 0.0) as f32))
                        .top(px((my - page_start) as f32))
                        .w(px(num(marker, "width", 1.0).max(1.0) as f32))
                        .number_of_lines(1u32)
                        .text_overflow(EllipsizeMode::Clip);
                        if hidden {
                            marker_el = marker_el.opacity(0.0);
                        }
                        out.push(marker_el.into_element());
                    }
                }
                out.push(el.into_element());
            }
        }
    } else {
        let styles = raw
            .get("styles")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        if let Some(blocks) = raw.get("blocks").and_then(Value::as_array) {
            for block in blocks {
                let Some(tuple) = block.as_array() else { continue };
                let style_idx = tuple.get(1).and_then(Value::as_u64).unwrap_or(0) as usize;
                let x = tuple.get(2).and_then(Value::as_f64).unwrap_or(0.0);
                let y = tuple.get(3).and_then(Value::as_f64).unwrap_or(0.0);
                let width = tuple.get(4).and_then(Value::as_f64).unwrap_or(1.0).max(1.0);
                let h = tuple.get(5).and_then(Value::as_f64).unwrap_or(0.0);
                if y + h <= page_start || y >= page_end {
                    continue;
                }
                let style = styles.get(style_idx).unwrap_or(&Value::Null);
                let plain = tuple.get(7).and_then(Value::as_str).unwrap_or("");
                let el = build_text_block(
                    style,
                    styles,
                    None,
                    plain,
                    width,
                    handlers,
                    chapter,
                )
                .absolute()
                .left(px(x as f32))
                .top(px((y - page_start) as f32));
                out.push(el.into_element());
            }
        }
    }
    out
}

pub fn layout_page_ranges(raw: &Value) -> Vec<(f64, f64)> {
    let rich = raw.get("rich").and_then(Value::as_bool).unwrap_or(false);
    let mut out = Vec::new();
    if let Some(pages) = raw.get("pages").and_then(Value::as_array) {
        for page in pages {
            if rich {
                out.push((num(page, "start", 0.0), num(page, "end", 0.0)));
            } else if let Some(tuple) = page.as_array() {
                let start = tuple.get(0).and_then(Value::as_f64).unwrap_or(0.0);
                let end = tuple.get(1).and_then(Value::as_f64).unwrap_or(0.0);
                out.push((start, end));
            }
        }
    }
    out
}

pub fn anchor_y(raw: &Value, anchor: &str) -> Option<f64> {
    let rich = raw.get("rich").and_then(Value::as_bool).unwrap_or(false);
    if rich {
        for pair in raw.get("anchors").and_then(Value::as_array)? {
            let tuple = pair.as_array()?;
            if tuple.first()?.as_str()? == anchor {
                return tuple.get(1)?.as_f64();
            }
        }
    } else {
        for block in raw.get("blocks").and_then(Value::as_array)? {
            let tuple = block.as_array()?;
            let y = tuple.get(3)?.as_f64()?;
            if let Some(anchors) = tuple.get(8).and_then(Value::as_array) {
                if anchors.iter().any(|v| v.as_str() == Some(anchor)) {
                    return Some(y);
                }
            }
        }
    }
    None
}

pub fn block_y(raw: &Value, block_id: &str, offset: usize) -> Option<f64> {
    let rich = raw.get("rich").and_then(Value::as_bool).unwrap_or(false);
    if rich {
        for block in raw.get("blocks").and_then(Value::as_array)? {
            if block.get("id").and_then(Value::as_str) != Some(block_id) {
                continue;
            }
            let y = num(block, "y", 0.0);
            if let Some(lines) = block.get("lines").and_then(Value::as_array) {
                for line in lines {
                    let tuple = line.as_array()?;
                    let start = tuple.get(2)?.as_u64()? as usize;
                    let end = tuple.get(3)?.as_u64()? as usize;
                    if offset >= start && offset < end {
                        return Some(y + tuple.get(0)?.as_f64()?);
                    }
                }
            }
            return Some(y);
        }
        return None;
    }
    let raw_blocks = raw.get("blocks")?.as_array()?;
    let index = raw_blocks.iter().position(|b| {
        b.as_array()
            .and_then(|t| t.first())
            .and_then(Value::as_str)
            .map(|id| id == block_id)
            .unwrap_or(false)
    })?;
    let tuple = raw_blocks[index].as_array()?;
    let y = tuple.get(3)?.as_f64()?;
    let plain_len = tuple.get(7)?.as_str()?.encode_utf16().count().max(1);
    let line_count = tuple.get(9)?.as_u64()?.max(1) as usize;
    let line = ((offset.min(plain_len) * line_count) / plain_len).min(line_count - 1);
    let height = tuple.get(5)?.as_f64()?;
    Some(y + (height * line as f64 / line_count as f64))
}
