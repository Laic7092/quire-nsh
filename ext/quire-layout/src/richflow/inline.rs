use std::borrow::Cow;

use crate::split::Arena;

use super::css::NodeStyles;
use super::layout::Builder;
use super::style::{get_attr, Len, Settings, Style};
use super::types::InlineOut;

pub(super) fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

pub(super) fn has_inline_image(nodes: &[InlineOut]) -> bool {
    nodes.iter().any(|node| match node {
        InlineOut::Image { .. } => true,
        InlineOut::Group { children, .. } => has_inline_image(children),
        InlineOut::Ruby { base, .. } => has_inline_image(base),
        _ => false,
    })
}

pub(super) fn contains_image(arena: &Arena, node_id: usize) -> bool {
    let node = &arena.nodes[node_id];
    if node.is_text {
        return false;
    }
    if matches!(node.tag.as_str(), "img" | "svg" | "image")
        && get_attr(&node.attrs, "src").is_some()
    {
        return true;
    }
    node.children.iter().any(|child| contains_image(arena, *child))
}

pub(super) fn contains_block_child(arena: &Arena, node_styles: &NodeStyles, node_id: usize) -> bool {
    let node = &arena.nodes[node_id];
    for child in &node.children {
        let child_node = &arena.nodes[*child];
        if child_node.is_text {
            continue;
        }
        if let Some(style) = node_styles.styles[*child].as_deref() {
            if style.display == "none" {
                continue;
            }
            if matches!(
                style.display.as_str(),
                "block" | "list-item" | "table" | "table-row-group" | "table-header-group"
                    | "table-footer-group" | "table-row" | "table-caption"
            ) || style.display == "table-row"
            {
                return true;
            }
        }
        if contains_block_child(arena, node_styles, *child) {
            return true;
        }
    }
    false
}

pub(super) fn resolve_image_size(
    settings: &Settings,
    src: &str,
    attrs: &[(String, String)],
    style: &Style,
    available_width: f64,
    available_height: f64,
) -> (f64, f64) {
    let numeric_attr = |value: Option<&str>| -> Option<f64> {
        let raw = value?.trim();
        let lower: Cow<'_, str> = if raw.as_bytes().iter().any(|byte| byte.is_ascii_uppercase()) {
            Cow::Owned(raw.to_ascii_lowercase())
        } else {
            Cow::Borrowed(raw)
        };
        let cleaned = lower.strip_suffix("px").unwrap_or(&lower);
        cleaned.parse::<f64>().ok().filter(|n| n.is_finite() && *n > 0.0)
    };
    let attr_len = |value: Option<&str>, base: f64| -> Option<f64> {
        let raw = value?.trim();
        let lower: Cow<'_, str> = if raw.as_bytes().iter().any(|byte| byte.is_ascii_uppercase()) {
            Cow::Owned(raw.to_ascii_lowercase())
        } else {
            Cow::Borrowed(raw)
        };
        if let Some(rest) = lower.strip_suffix('%') {
            return rest.trim().parse::<f64>().ok().map(|n| n / 100.0 * base);
        }
        numeric_attr(Some(raw))
    };
    let resolve_height = |len: Len| -> f64 { len.px + len.pct * available_height };
    let attr_w = numeric_attr(get_attr(attrs, "width"));
    let attr_h = numeric_attr(get_attr(attrs, "height"));
    let fallback_intrinsic = match (attr_w, attr_h) {
        (Some(w), Some(h)) => (w, h),
        _ => (300.0, 150.0),
    };
    let measured = settings.image_sizes.get(src).copied();
    let intrinsic = match measured {
        Some((w, h)) if w > 0.0 && h > 0.0 => (w, h),
        _ => fallback_intrinsic,
    };
    let iw = intrinsic.0.max(1.0);
    let ih = intrinsic.1.max(1.0);
    let aspect = ih / iw;
    let style_w = style.width.map(|len| len.resolve(available_width).max(0.0));
    let style_h = style.height.map(|len| resolve_height(len).max(0.0));
    let mut box_w = style_w.or_else(|| attr_len(get_attr(attrs, "width"), available_width));
    let mut box_h = style_h.or_else(|| attr_len(get_attr(attrs, "height"), available_height));
    if let Some(w) = box_w {
        box_w = Some(w.max(0.0));
    }
    if let Some(h) = box_h {
        box_h = Some(h.max(0.0));
    }
    let (mut width, mut height) = match (box_w, box_h) {
        (Some(w), Some(h)) => {
            let fit = (w / iw).min(h / ih);
            (iw * fit, ih * fit)
        }
        (Some(w), None) => (w, w * aspect),
        (None, Some(h)) => (if aspect > 0.0 { h / aspect } else { iw }, h),
        (None, None) => (iw, ih),
    };
    width = width.max(1.0);
    height = height.max(1.0);
    let mut limit_w = available_width.max(1.0);
    if let Some(max_w) = style.max_width {
        let css_max = max_w.resolve(available_width);
        if css_max > 0.0 {
            limit_w = limit_w.min(css_max);
        }
    }
    let mut limit_h = settings.height.max(1.0).min(available_height.max(1.0));
    if let Some(max_h) = style.max_height {
        let css_max = resolve_height(max_h);
        if css_max > 0.0 {
            limit_h = limit_h.min(css_max);
        }
    }
    if width > limit_w {
        height *= limit_w / width;
        width = limit_w;
    }
    if height > limit_h {
        width *= limit_h / height;
        height = limit_h;
    }
    (width.max(1.0), height.max(1.0))
}

pub(super) fn style_for_node<'a>(
    node_styles: &'a NodeStyles,
    node_id: usize,
    fallback: &'a Style,
) -> &'a Style {
    node_styles.styles[node_id].as_deref().unwrap_or(fallback)
}

pub(super) fn inline_images_fit(
    node_id: usize,
    arena: &Arena,
    node_styles: &NodeStyles,
    settings: &Settings,
    available_width: f64,
    line_height: f64,
    fallback: &Style,
) -> bool {
    let node = &arena.nodes[node_id];
    if node.is_text {
        return true;
    }
    let style = style_for_node(node_styles, node_id, fallback);
    if style.display == "none" {
        return true;
    }
    if matches!(node.tag.as_str(), "img" | "svg" | "image") {
        if let Some(src) = get_attr(&node.attrs, "src") {
            let (w, h) = resolve_image_size(
                settings,
                src,
                &node.attrs,
                style,
                available_width,
                settings.height,
            );
            return h <= line_height + 0.5 && w <= line_height + 0.5;
        }
    }
    node.children
        .iter()
        .all(|child| inline_images_fit(*child, arena, node_styles, settings, available_width, line_height, style))
}

pub(super) struct InlineCtx {
    pub(super) pending_space: bool,
    pub(super) has_content: bool,
    pub(super) last_break: bool,
    pub(super) plain: String,
    pub(super) anchors: Vec<(String, usize)>,
}

pub(super) fn append_plain_and_text(
    out: &mut Vec<InlineOut>,
    ctx: &mut InlineCtx,
    value: &str,
    style_idx: usize,
) {
    if value.is_empty() {
        return;
    }
    if let Some(InlineOut::Text { text, style, highlight: None }) = out.last_mut() {
        if *style == style_idx {
            text.push_str(value);
            ctx.plain.push_str(value);
            return;
        }
    }
    out.push(InlineOut::Text {
        text: value.to_string(),
        style: style_idx,
        highlight: None,
    });
    ctx.plain.push_str(value);
}

pub(super) fn transform_text(value: &str, mode: &str) -> String {
    match mode {
        "uppercase" => value.to_uppercase(),
        "lowercase" => value.to_lowercase(),
        _ => value.to_string(),
    }
}

pub(super) fn append_text_node(
    raw: &str,
    style: &Style,
    style_idx: usize,
    out: &mut Vec<InlineOut>,
    ctx: &mut InlineCtx,
) {
    if raw.is_empty() {
        return;
    }
    let ws = style.white_space.as_str();
    let preserve = ws == "pre" || ws == "pre-wrap";
    if preserve {
        let value = transform_text(&raw.replace('\t', "    ").replace("\r\n", "\n").replace('\r', "\n"), &style.text_transform);
        if value.is_empty() {
            return;
        }
        append_plain_and_text(out, ctx, &value, style_idx);
        ctx.has_content = ctx.has_content || !value.trim().is_empty();
        ctx.last_break = value.ends_with('\n');
        return;
    }
    let mut buffer = String::new();
    let flush = |buffer: &mut String, out: &mut Vec<InlineOut>, ctx: &mut InlineCtx| {
        if buffer.is_empty() {
            return;
        }
        let value = transform_text(buffer, &style.text_transform);
        append_plain_and_text(out, ctx, &value, style_idx);
        ctx.has_content = ctx.has_content || !value.trim().is_empty();
        ctx.last_break = false;
        buffer.clear();
    };
    for ch in raw.chars() {
        if ch == '\u{00a0}' {
            if ctx.pending_space {
                if (ctx.has_content || !buffer.is_empty() || !ctx.plain.is_empty()) && !ctx.last_break {
                    buffer.push(' ');
                }
                ctx.pending_space = false;
            }
            buffer.push(ch);
            continue;
        }
        if ch.is_whitespace() {
            if ws == "pre-line" && ch == '\n' {
                flush(&mut buffer, out, ctx);
                if !ctx.last_break {
                    out.push(InlineOut::Br { style: style_idx });
                    ctx.plain.push('\n');
                    ctx.last_break = true;
                }
                ctx.pending_space = false;
                continue;
            }
            ctx.pending_space = true;
            continue;
        }
        if ctx.pending_space {
            if (ctx.has_content || !buffer.is_empty() || !ctx.plain.is_empty()) && !ctx.last_break {
                buffer.push(' ');
            }
            ctx.pending_space = false;
        }
        buffer.push(ch);
    }
    flush(&mut buffer, out, ctx);
}

#[allow(clippy::too_many_arguments)]
pub(super) fn visit_inline_node(
    node_id: usize,
    parent_style: &Style,
    parent_style_idx: usize,
    link_href: Option<&str>,
    arena: &Arena,
    node_styles: &NodeStyles,
    settings: &Settings,
    builder: &mut Builder,
    ctx: &mut InlineCtx,
    out: &mut Vec<InlineOut>,
) {
    let node = &arena.nodes[node_id];
    if node.is_text {
        append_text_node(&node.text, parent_style, parent_style_idx, out, ctx);
        return;
    }
    let style = node_styles.styles[node_id].as_deref().unwrap_or(parent_style);
    if style.display == "none" {
        return;
    }
    let style_idx = builder.intern_style(style);
    let tag = node.tag.as_str();
    if tag == "br" {
        out.push(InlineOut::Br { style: style_idx });
        ctx.plain.push('\n');
        ctx.pending_space = false;
        ctx.last_break = true;
        ctx.has_content = true;
        return;
    }
    if tag == "img" || (tag == "svg" && get_attr(&node.attrs, "src").is_some()) {
        if let Some(src) = get_attr(&node.attrs, "src") {
            let (width, height) = resolve_image_size(
                settings,
                src,
                &node.attrs,
                style,
                builder.current_width,
                settings.height,
            );
            let alt = get_attr(&node.attrs, "alt").unwrap_or("").to_string();
            if let Some(id) = get_attr(&node.attrs, "id").or_else(|| get_attr(&node.attrs, "name")) {
                if !id.is_empty() {
                    ctx.anchors.push((id.to_string(), utf16_len(&ctx.plain)));
                }
            }
            out.push(InlineOut::Image {
                src: src.to_string(),
                alt,
                width,
                height,
                style: style_idx,
            });
            ctx.plain.push('\u{fffc}');
            ctx.has_content = true;
            ctx.last_break = false;
            ctx.pending_space = false;
            return;
        }
    }
    if tag == "ruby" {
        let mut base = Vec::new();
        let mut rt = String::new();
        for child in &node.children {
            let child_node = &arena.nodes[*child];
            if !child_node.is_text && child_node.tag == "rt" {
                for rt_child in &child_node.children {
                    let rt_node = &arena.nodes[*rt_child];
                    if rt_node.is_text {
                        rt.push_str(&rt_node.text);
                    }
                }
                continue;
            }
            if !child_node.is_text && child_node.tag == "rp" {
                continue;
            }
            visit_inline_node(*child, style, style_idx, link_href, arena, node_styles, settings, builder, ctx, &mut base);
        }
        ctx.plain.push_str(&rt);
        out.push(InlineOut::Ruby { base, rt, style: style_idx });
        ctx.has_content = true;
        return;
    }
    if let Some(id) = get_attr(&node.attrs, "id").or_else(|| get_attr(&node.attrs, "name")) {
        if !id.is_empty() {
            ctx.anchors.push((id.to_string(), utf16_len(&ctx.plain)));
        }
    }
    let is_link = tag == "a" && get_attr(&node.attrs, "href").is_some();
    let href = if is_link {
        get_attr(&node.attrs, "href").map(|s| s.to_string())
    } else {
        None
    };
    let mut children = Vec::new();
    if let Some((pseudo_style, content)) = &node_styles.before[node_id] {
        let ps_idx = builder.intern_style(pseudo_style);
        append_text_node(content, pseudo_style, ps_idx, &mut children, ctx);
    }
    for child in &node.children {
        visit_inline_node(
            *child,
            style,
            style_idx,
            href.as_deref().or(link_href),
            arena,
            node_styles,
            settings,
            builder,
            ctx,
            &mut children,
        );
    }
    if let Some((pseudo_style, content)) = &node_styles.after[node_id] {
        let ps_idx = builder.intern_style(pseudo_style);
        append_text_node(content, pseudo_style, ps_idx, &mut children, ctx);
    }
    if !children.is_empty() {
        out.push(InlineOut::Group {
            style: style_idx,
            href,
            highlight: None,
            children,
        });
    }
}
