use nsh_core::EllipsizeMode;
use nsh_core::LineHeight;
use nsh_base::{context_menu, menu_item, MenuButtonItem};
use nsh_core::prelude::*;
use serde_json::Value;
use std::rc::Rc;
use std::str::FromStr;

#[derive(Clone)]
pub struct Palette {
    pub muted: Hsla,
    pub background: Hsla,
    pub foreground: Hsla,
    pub accent: Hsla,
    pub card: Hsla,
    pub dark: bool,
}

impl Palette {
    pub fn from_json(v: &Value) -> Self {
        let color = |key: &str, fallback: u32| {
            v.get(key)
                .and_then(Value::as_str)
                .and_then(|s| Hsla::from_str(s).ok())
                .unwrap_or_else(|| Hsla::from(rgb(fallback)))
        };
        let background_raw = v
            .get("background")
            .and_then(Value::as_str)
            .unwrap_or("#ffffff");
        Self {
            muted: color("muted", 0x71717a),
            background: color("background", 0xffffff),
            foreground: color("foreground", 0x1b1b1f),
            accent: color("accent", 0x2563eb),
            card: color("card", 0xf6f6f7),
            dark: background_raw.eq_ignore_ascii_case("#131316"),
        }
    }

    pub fn light() -> Self {
        Self::from_json(&Value::Null)
    }
}

#[derive(Clone)]
pub struct PageHandlers {
    pub link: Rc<dyn Fn(u32, String)>,
    pub link_action: Rc<dyn Fn(u32, String, String)>,
    pub image: Rc<dyn Fn(String, String)>,
}

impl PageHandlers {
    pub fn noop() -> Self {
        Self {
            link: Rc::new(|_, _| {}),
            link_action: Rc::new(|_, _, _| {}),
            image: Rc::new(|_, _| {}),
        }
    }
}

fn link_context_menu(
    trigger: impl IntoElement + 'static,
    chapter: u32,
    url: &str,
    handlers: &PageHandlers,
) -> AnyElement {
    let open_label = if url.starts_with('#') {
        "跳转到此处"
    } else if url.starts_with("http://")
        || url.starts_with("https://")
        || url.starts_with("www.")
        || url.starts_with("//")
        || url.starts_with("mailto:")
        || url.starts_with("tel:")
    {
        "打开链接"
    } else {
        "跳转到此处"
    };
    let url = url.to_string();
    let h_select = handlers.clone();
    let url_select = url.clone();
    let h_open = handlers.clone();
    let url_open = url.clone();
    let h_copy = handlers.clone();
    context_menu()
        .trigger(trigger)
        .popup_class(Some(SharedString::from(
            "min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg",
        )))
        .items(vec![
            MenuButtonItem::new("open", open_label),
            MenuButtonItem::new("copy", "复制链接"),
        ])
        .on_select(move |id: &SharedString| {
            (h_select.link_action)(chapter, url_select.clone(), id.to_string());
        })
        .child(
            menu_item()
                .test_id("link-menu-open")
                .app_class(Some(SharedString::from(
                    "rounded-lg px-3 py-2 active:bg-muted",
                )))
                .on_select(move || {
                    (h_open.link_action)(chapter, url_open.clone(), "open".into());
                })
                .child(text(open_label)),
        )
        .child(
            menu_item()
                .test_id("link-menu-copy")
                .app_class(Some(SharedString::from(
                    "rounded-lg px-3 py-2 active:bg-muted",
                )))
                .on_select(move || {
                    (h_copy.link_action)(chapter, url.clone(), "copy".into());
                })
                .child(text("复制链接")),
        )
        .into_element()
}

pub fn num(v: &Value, key: &str, fallback: f64) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(fallback)
}

fn parse_color(raw: &str, palette: &Palette) -> Option<Hsla> {
    match raw {
        "quire:foreground" => Some(palette.foreground),
        "quire:accent" => Some(palette.accent),
        "quire:card" => Some(palette.card),
        _ => Hsla::from_str(raw).ok(),
    }
}

fn color_of(v: &Value, key: &str, palette: &Palette) -> Option<Hsla> {
    let raw = v.get(key).and_then(Value::as_str)?;
    if key == "backgroundColor"
        && palette.dark
        && matches!(raw.to_ascii_lowercase().as_str(), "#fff" | "#ffffff" | "white")
    {
        return Some(palette.card);
    }
    parse_color(raw, palette)
}

#[derive(Clone, PartialEq)]
struct HighlightNeedle {
    text: String,
    block_id: Option<String>,
    block_offset: Option<usize>,
}

#[derive(Clone)]
struct ChapterHighlights {
    needles: Vec<HighlightNeedle>,
    color: Hsla,
}

fn add_range(ranges: &mut Vec<(usize, usize)>, start: usize, end: usize) -> bool {
    if end <= start {
        return false;
    }
    if ranges.iter().any(|(rs, re)| start < *re && end > *rs) {
        return false;
    }
    ranges.push((start, end));
    true
}

fn find_text_range(plain: &str, needle: &str, ranges: &mut Vec<(usize, usize)>) {
    if needle.is_empty() {
        return;
    }
    let mut from = 0usize;
    while from < plain.len() {
        let Some(found) = plain[from..].find(needle) else {
            break;
        };
        let byte_at = from + found;
        let start = utf16_len(&plain[..byte_at]);
        let end = start + utf16_len(needle);
        if add_range(ranges, start, end) {
            return;
        }
        from = byte_at + needle.len();
    }
}

impl ChapterHighlights {
    fn from_annotations(
        annotations: &Value,
        chapter: u32,
        palette: &Palette,
        raw: &Value,
    ) -> Self {
        let block_ids: Vec<&str> = raw
            .get("blocks")
            .and_then(Value::as_array)
            .map(|blocks| {
                blocks
                    .iter()
                    .filter_map(|block| block.get("id").and_then(Value::as_str))
                    .collect()
            })
            .unwrap_or_default();
        let mut needles: Vec<HighlightNeedle> = Vec::new();
        if let Some(list) = annotations.as_array() {
            for item in list {
                let ch = item
                    .get("chapter")
                    .and_then(Value::as_u64)
                    .unwrap_or(u64::MAX) as u32;
                if ch != chapter {
                    continue;
                }
                let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
                if kind != "highlight" && kind != "note" {
                    continue;
                }
                let text = item
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if text.is_empty() {
                    continue;
                }
                let anchored = match item.get("blockId").and_then(Value::as_str) {
                    Some(id)
                        if !id.is_empty() && block_ids.iter().any(|known| *known == id) =>
                    {
                        Some(id)
                    }
                    _ => None,
                };
                let needle = HighlightNeedle {
                    text: text.to_string(),
                    block_id: anchored.map(str::to_string),
                    block_offset: if anchored.is_some() {
                        item.get("blockOffset")
                            .and_then(Value::as_u64)
                            .map(|offset| offset as usize)
                    } else {
                        None
                    },
                };
                if !needles.contains(&needle) {
                    needles.push(needle);
                }
            }
        }
        let highlight = if palette.dark { "#facc1555" } else { "#fde68a" };
        let color = Hsla::from_str(highlight)
            .unwrap_or_else(|_| Hsla::from(rgb(0xfde68a)));
        Self { needles, color }
    }

    fn ranges(&self, plain: &str, block_id: &str) -> Vec<(usize, usize)> {
        if self.needles.is_empty() || plain.is_empty() {
            return Vec::new();
        }
        let mut ranges: Vec<(usize, usize)> = Vec::new();
        for needle in &self.needles {
            let text_len = utf16_len(&needle.text);
            if text_len == 0 {
                continue;
            }
            match needle.block_id.as_deref() {
                Some(id) if id == block_id => {
                    if let Some(offset) = needle.block_offset {
                        let end = offset.saturating_add(text_len);
                        if end <= utf16_len(plain)
                            && slice_utf16(plain, offset, end) == needle.text
                        {
                            add_range(&mut ranges, offset, end);
                            continue;
                        }
                    }
                    find_text_range(plain, &needle.text, &mut ranges);
                }
                Some(_) => {}
                None => find_text_range(plain, &needle.text, &mut ranges),
            }
        }
        ranges.sort_by_key(|range| range.0);
        ranges
    }
}

fn utf16_len(text: &str) -> usize {
    text.encode_utf16().count()
}

fn slice_utf16(text: &str, from: usize, to: usize) -> String {
    if to <= from {
        return String::new();
    }
    let mut out = String::new();
    let mut units = 0usize;
    for ch in text.chars() {
        let len = ch.len_utf16();
        if units >= from && units + len <= to {
            out.push(ch);
        } else if units < to && units + len > from {
            out.push(ch);
        }
        units += len;
        if units >= to {
            break;
        }
    }
    out
}

fn push_rendered_text(
    value: &str,
    out: &mut Vec<u16>,
    map: &mut Vec<usize>,
    plain_offset: &mut usize,
) {
    for unit in value.encode_utf16() {
        out.push(unit);
        map.push(*plain_offset);
        *plain_offset += 1;
    }
}

fn collect_rendered(
    nodes: &[Value],
    out: &mut Vec<u16>,
    map: &mut Vec<usize>,
    plain_offset: &mut usize,
) {
    for node in nodes {
        match node.get("type").and_then(Value::as_str).unwrap_or("text") {
            "text" => {
                let content = node.get("text").and_then(Value::as_str).unwrap_or("");
                push_rendered_text(content, out, map, plain_offset);
            }
            "br" => {
                out.push('\n' as u16);
                map.push(*plain_offset);
                *plain_offset += 1;
            }
            "image" => {
                *plain_offset += 1;
            }
            "ruby" => {
                let base = node
                    .get("base")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                collect_rendered(base, out, map, plain_offset);
                let rt = node.get("rt").and_then(Value::as_str).unwrap_or("");
                push_rendered_text(rt, out, map, plain_offset);
            }
            "group" => {
                let children = node
                    .get("children")
                    .and_then(Value::as_array)
                    .map(Vec::as_slice)
                    .unwrap_or(&[]);
                collect_rendered(children, out, map, plain_offset);
            }
            _ => {}
        }
    }
}

fn rendered_block_units(block: &Value, plain: &str) -> (Vec<u16>, Vec<usize>) {
    let mut rendered = Vec::new();
    let mut map = Vec::new();
    let mut plain_offset = 0usize;
    if let Some(nodes) = block.get("nodes").and_then(Value::as_array) {
        collect_rendered(nodes, &mut rendered, &mut map, &mut plain_offset);
    } else {
        push_rendered_text(plain, &mut rendered, &mut map, &mut plain_offset);
    }
    (rendered, map)
}

fn find_occurrences(haystack: &[u16], needle: &[u16]) -> Vec<usize> {
    let mut out = Vec::new();
    if needle.is_empty() || needle.len() > haystack.len() {
        return out;
    }
    let last = haystack.len() - needle.len();
    for index in 0..=last {
        if &haystack[index..index + needle.len()] == needle {
            out.push(index);
        }
    }
    out
}

pub fn locate_selection(
    raw: &Value,
    block_indices: &[usize],
    start: Option<usize>,
    text: &str,
) -> Option<(String, usize)> {
    let needle: Vec<u16> = text.encode_utf16().collect();
    if needle.is_empty() {
        return None;
    }
    let blocks = raw.get("blocks").and_then(Value::as_array)?;
    let mut best: Option<(usize, String, usize)> = None;
    let mut candidates = 0usize;
    let mut cursor = 0usize;
    for &index in block_indices {
        let Some(block) = blocks.get(index) else {
            continue;
        };
        let id = block
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if id.is_empty() {
            continue;
        }
        let plain = block.get("plain").and_then(Value::as_str).unwrap_or("");
        let plain_units: Vec<u16> = plain.encode_utf16().collect();
        let (rendered, map) = rendered_block_units(block, plain);
        let rendered_len = rendered.len();
        for local in find_occurrences(&rendered, &needle) {
            let view_offset = cursor + local;
            let mut plain_offset = map.get(local).copied().unwrap_or(0);
            if slice_utf16(plain, plain_offset, plain_offset + needle.len()) != text {
                let closest = find_occurrences(&plain_units, &needle)
                    .into_iter()
                    .min_by_key(|candidate| candidate.abs_diff(plain_offset));
                let Some(found) = closest else {
                    continue;
                };
                plain_offset = found;
            }
            if slice_utf16(plain, plain_offset, plain_offset + needle.len()) != text {
                continue;
            }
            candidates += 1;
            match start {
                Some(target) => {
                    let distance = view_offset.abs_diff(target);
                    if best
                        .as_ref()
                        .map_or(true, |(best_distance, _, _)| distance < *best_distance)
                    {
                        best = Some((distance, id.clone(), plain_offset));
                    }
                }
                None => {
                    best = if candidates == 1 {
                        Some((0, id.clone(), plain_offset))
                    } else {
                        None
                    };
                }
            }
        }
        cursor += rendered_len;
    }
    match start {
        Some(_) => best.map(|(_, id, offset)| (id, offset)),
        None if candidates == 1 => best.map(|(_, id, offset)| (id, offset)),
        None => None,
    }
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

fn inline_style(style: &Value, palette: &Palette) -> InlineParams {
    InlineParams {
        size: num(style, "fontSize", 18.0).max(1.0) as f32,
        line: num(style, "lineHeight", 27.0).max(1.0) as f32,
        weight: num(style, "fontWeight", 400.0).clamp(100.0, 900.0) as u16,
        color: color_of(style, "color", palette),
        family: style
            .get("fontFamily")
            .and_then(Value::as_str)
            .map(str::to_string),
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

fn push_text_piece(
    out: &mut Vec<AnyElement>,
    content: &str,
    params: &InlineParams,
    background: Option<Hsla>,
) {
    if content.is_empty() {
        return;
    }
    let mut el = apply_style(text(content.to_string()), params, false);
    if let Some(color) = background {
        el = el.bg(color);
    }
    out.push(el.into_element());
}

#[allow(clippy::too_many_arguments)]
fn render_inline(
    nodes: &[Value],
    styles: &[Value],
    link: Option<&str>,
    handlers: &PageHandlers,
    chapter: u32,
    palette: &Palette,
    ranges: &[(usize, usize)],
    highlight: Option<Hsla>,
    cursor: &mut usize,
) -> Vec<AnyElement> {
    let mut out: Vec<AnyElement> = Vec::new();
    for node in nodes {
        let kind = node.get("type").and_then(Value::as_str).unwrap_or("text");
        let style_value = node
            .get("style")
            .and_then(Value::as_u64)
            .and_then(|i| styles.get(i as usize))
            .unwrap_or(&Value::Null);
        let params = inline_style(style_value, palette);
        let node_highlight = node
            .get("highlight")
            .and_then(Value::as_str)
            .and_then(|raw| parse_color(raw, palette));
        match kind {
            "text" => {
                let content = node.get("text").and_then(Value::as_str).unwrap_or("");
                if content.is_empty() {
                    continue;
                }
                let start = *cursor;
                let len = utf16_len(content);
                let end = start + len;
                *cursor = end;
                let overlapping: Vec<&(usize, usize)> = ranges
                    .iter()
                    .filter(|(rs, re)| *rs < end && *re > start)
                    .collect();
                if overlapping.is_empty() {
                    push_text_piece(
                        &mut out,
                        content,
                        &params,
                        node_highlight.or(highlight),
                    );
                    continue;
                }
                let mut local = 0usize;
                for (rs, re) in overlapping {
                    let from = rs.saturating_sub(start).min(len);
                    let to = re.saturating_sub(start).min(len);
                    if to <= from {
                        continue;
                    }
                    if from > local {
                        let piece = slice_utf16(content, local, from);
                        push_text_piece(&mut out, &piece, &params, node_highlight);
                    }
                    let inner = slice_utf16(content, from, to);
                    push_text_piece(
                        &mut out,
                        &inner,
                        &params,
                        node_highlight.or(highlight),
                    );
                    local = to;
                }
                if local < len {
                    let piece = slice_utf16(content, local, len);
                    push_text_piece(&mut out, &piece, &params, node_highlight);
                }
            }
            "br" => {
                *cursor += 1;
                out.push(text("\n").into_element());
            }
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
                let kids = render_inline(
                    children,
                    styles,
                    active,
                    handlers,
                    chapter,
                    palette,
                    ranges,
                    highlight.or(node_highlight),
                    cursor,
                );
                let mut el = apply_style(text(""), &params, false);
                if let Some(c) = node_highlight {
                    el = el.bg(c);
                }
                for child in kids {
                    el = el.child(child);
                }
                if let Some(h) = href {
                    let url = h.to_string();
                    let press_url = url.clone();
                    let h1 = handlers.clone();
                    el = el
                        .on_press(move || (h1.link)(chapter, press_url.clone()))
                        .role(AccessibilityRole::Link);
                    out.push(link_context_menu(el, chapter, &url, handlers));
                } else {
                    out.push(el.into_element());
                }
            }
            "image" => {
                *cursor += 1;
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
                    let press_url = url.clone();
                    let h1 = handlers.clone();
                    el = el
                        .on_press(move || (h1.link)(chapter, press_url.clone()))
                        .role(AccessibilityRole::Link);
                    out.push(link_context_menu(el, chapter, &url, handlers));
                    continue;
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
                let base = render_inline(
                    base_nodes,
                    styles,
                    link,
                    handlers,
                    chapter,
                    palette,
                    ranges,
                    highlight,
                    cursor,
                );
                *cursor += utf16_len(rt);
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
    node.get("href")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
}

fn block_indent(style: &Value, width: f64) -> f64 {
    let Some(indent) = style.get("textIndent") else {
        return 0.0;
    };
    let px_value = num(indent, "px", 0.0);
    let pct = num(indent, "pct", 0.0);
    (px_value + pct * width).max(0.0)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_text_block(
    style: &Value,
    styles: &[Value],
    nodes: Option<&[Value]>,
    plain: &str,
    width: f64,
    handlers: &PageHandlers,
    chapter: u32,
    palette: &Palette,
    highlight: Option<Hsla>,
    ranges: &[(usize, usize)],
) -> Text {
    let params = inline_style(style, palette);
    let indent = block_indent(style, width);
    let mut el = match nodes {
        Some(nodes) => {
            let mut root = apply_style(text(""), &params, true);
            let mut cursor = 0usize;
            for child in render_inline(
                nodes,
                styles,
                None,
                handlers,
                chapter,
                palette,
                ranges,
                highlight,
                &mut cursor,
            ) {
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

fn box_view(
    style: &Value,
    palette: &Palette,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> View {
    let mut el = view()
        .absolute()
        .left(px(x as f32))
        .top(px(y as f32))
        .w(px(w.max(1.0) as f32))
        .h(px(h.max(1.0) as f32));
    if let Some(c) = color_of(style, "backgroundColor", palette) {
        el = el.bg(c);
    }
    let radius = num(style, "borderRadius", 0.0) as f32;
    if radius > 0.0 {
        el = el.rounded(px(radius));
    }
    el
}

#[derive(Clone, Default, PartialEq)]
pub struct VisiblePrimitives {
    pub boxes: Vec<usize>,
    pub images: Vec<usize>,
    pub blocks: Vec<usize>,
}

#[derive(Clone, PartialEq)]
struct IndexEntry {
    index: usize,
    y: f64,
    bottom: f64,
}

#[derive(Clone, Default, PartialEq)]
struct PrimitiveIndex {
    entries: Vec<IndexEntry>,
    prefix_max_bottom: Vec<f64>,
}

impl PrimitiveIndex {
    fn build(raw: &Value, key: &str) -> Self {
        let mut entries = Vec::new();
        if let Some(items) = raw.get(key).and_then(Value::as_array) {
            for (index, item) in items.iter().enumerate() {
                let y = num(item, "y", 0.0);
                let h = num(item, "height", 0.0).max(0.0);
                entries.push(IndexEntry {
                    index,
                    y,
                    bottom: y + h,
                });
            }
        }
        entries.sort_by(|a, b| a.y.total_cmp(&b.y));
        let mut prefix_max_bottom = Vec::with_capacity(entries.len());
        let mut max_bottom = f64::NEG_INFINITY;
        for entry in &entries {
            max_bottom = max_bottom.max(entry.bottom);
            prefix_max_bottom.push(max_bottom);
        }
        Self {
            entries,
            prefix_max_bottom,
        }
    }

    fn range(&self, start: f64, end: f64) -> Vec<usize> {
        if self.entries.is_empty() || end <= start {
            return Vec::new();
        }
        let hi = self.entries.partition_point(|entry| entry.y < end);
        if hi == 0 {
            return Vec::new();
        }
        let lo = self.prefix_max_bottom[..hi]
            .partition_point(|max_bottom| *max_bottom <= start)
            .min(hi);
        let mut out: Vec<usize> = self.entries[lo..hi]
            .iter()
            .filter(|entry| entry.bottom > start)
            .map(|entry| entry.index)
            .collect();
        out.sort_unstable();
        out
    }
}

#[derive(Clone, Default, PartialEq)]
pub struct RenderIndex {
    boxes: PrimitiveIndex,
    images: PrimitiveIndex,
    blocks: PrimitiveIndex,
    pages: Vec<VisiblePrimitives>,
}

impl RenderIndex {
    pub fn build(raw: &Value, pages: &[(f64, f64)]) -> Self {
        let boxes = PrimitiveIndex::build(raw, "boxes");
        let images = PrimitiveIndex::build(raw, "images");
        let blocks = PrimitiveIndex::build(raw, "blocks");
        let page_buckets = pages
            .iter()
            .map(|(start, end)| VisiblePrimitives {
                boxes: boxes.range(*start, *end),
                images: images.range(*start, *end),
                blocks: blocks.range(*start, *end),
            })
            .collect();
        Self {
            boxes,
            images,
            blocks,
            pages: page_buckets,
        }
    }

    pub fn page(&self, page_index: usize, start: f64, end: f64) -> VisiblePrimitives {
        self.pages.get(page_index).cloned().unwrap_or_else(|| VisiblePrimitives {
            boxes: self.boxes.range(start, end),
            images: self.images.range(start, end),
            blocks: self.blocks.range(start, end),
        })
    }

    pub fn range(&self, start: f64, end: f64) -> VisiblePrimitives {
        VisiblePrimitives {
            boxes: self.boxes.range(start, end),
            images: self.images.range(start, end),
            blocks: self.blocks.range(start, end),
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn render_page_content(
    raw: &Value,
    visible: &VisiblePrimitives,
    page_start: f64,
    page_end: f64,
    handlers: &PageHandlers,
    chapter: u32,
    palette: &Palette,
    annotations: &Value,
) -> Vec<AnyElement> {
    let mut out: Vec<AnyElement> = Vec::new();
    let styles = raw
        .get("styles")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let highlights = ChapterHighlights::from_annotations(annotations, chapter, palette, raw);

    if let Some(boxes) = raw.get("boxes").and_then(Value::as_array) {
        for &index in &visible.boxes {
            let Some(b) = boxes.get(index) else {
                continue;
            };
            let x = num(b, "x", 0.0);
            let y = num(b, "y", 0.0);
            let h = num(b, "height", 0.0);
            let si = b.get("style").and_then(Value::as_u64).unwrap_or(0) as usize;
            let style = styles.get(si).unwrap_or(&Value::Null);
            let mut v = box_view(style, palette, x, y - page_start, num(b, "width", 0.0), h);
            if b.get("hidden").and_then(Value::as_bool).unwrap_or(false) {
                v = v.opacity(0.0);
            }
            out.push(v.into_element());
        }
    }

    if let Some(images) = raw.get("images").and_then(Value::as_array) {
        for &index in &visible.images {
            let Some(im) = images.get(index) else {
                continue;
            };
            let x = num(im, "x", 0.0);
            let y = num(im, "y", 0.0);
            let h = num(im, "height", 0.0);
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
                let press_url = url.clone();
                let h1 = handlers.clone();
                el = el
                    .on_press(move || (h1.link)(chapter, press_url.clone()))
                    .role(AccessibilityRole::Link);
                out.push(link_context_menu(el, chapter, &url, handlers));
                continue;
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
        for &index in &visible.blocks {
            let Some(block) = blocks.get(index) else {
                continue;
            };
            let x = num(block, "x", 0.0);
            let y = num(block, "y", 0.0);
            let si = block.get("style").and_then(Value::as_u64).unwrap_or(0) as usize;
            let style = styles.get(si).unwrap_or(&Value::Null);
            let width = num(block, "width", 0.0).max(1.0);
            let hidden = block.get("hidden").and_then(Value::as_bool).unwrap_or(false);
            let nodes = block
                .get("nodes")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let plain = block.get("plain").and_then(Value::as_str).unwrap_or("");
            let block_id = block.get("id").and_then(Value::as_str).unwrap_or("");
            let ranges = highlights.ranges(plain, block_id);
            let highlight_color = if ranges.is_empty() { None } else { Some(highlights.color) };
            let mut el = build_text_block(
                style,
                styles,
                Some(nodes),
                plain,
                width,
                handlers,
                chapter,
                palette,
                highlight_color,
                &ranges,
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
                let marker_params = inline_style(marker_style, palette);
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
    out
}

pub fn layout_page_ranges(raw: &Value) -> Vec<(f64, f64)> {
    let mut out = Vec::new();
    if let Some(pages) = raw.get("pages").and_then(Value::as_array) {
        for page in pages {
            out.push((num(page, "start", 0.0), num(page, "end", 0.0)));
        }
    }
    out
}

pub fn anchor_y(raw: &Value, anchor: &str) -> Option<f64> {
    for pair in raw.get("anchors").and_then(Value::as_array)? {
        let tuple = pair.as_array()?;
        if tuple.first()?.as_str()? == anchor {
            return tuple.get(1)?.as_f64();
        }
    }
    None
}

pub fn block_y(raw: &Value, block_id: &str, offset: usize) -> Option<f64> {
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
    None
}


#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn primitive_index_returns_only_visible_blocks() {
        let blocks: Vec<Value> = (0..120)
            .map(|index| json!({"y": index as f64 * 31.0, "height": 31.0}))
            .collect();
        let raw = json!({"blocks": blocks});
        let index = RenderIndex::build(&raw, &[(0.0, 900.0), (900.0, 1800.0)]);
        let first = index.range(0.0, 1344.0);
        assert!(first.blocks.contains(&0));
        assert!(first.blocks.iter().all(|block| *block < 50));
        assert!(!first.blocks.contains(&119));
        let second_page = index.page(1, 900.0, 1800.0);
        assert!(!second_page.blocks.contains(&0));
        assert!(second_page.blocks.contains(&29));
    }

    #[test]
    fn anchored_highlights_target_block_and_offset() {
        let raw = json!({
            "blocks": [
                {"id": "b1", "plain": "重复 重复"},
                {"id": "b2", "plain": "重复结束"}
            ]
        });
        let annotations = json!([
            {"kind": "highlight", "chapter": 0, "text": "重复", "blockId": "b1", "blockOffset": 3},
            {"kind": "highlight", "chapter": 0, "text": "重复", "blockId": "b2", "blockOffset": 0}
        ]);
        let highlights =
            ChapterHighlights::from_annotations(&annotations, 0, &Palette::light(), &raw);
        assert_eq!(highlights.ranges("重复 重复", "b1"), vec![(3, 5)]);
        assert_eq!(highlights.ranges("重复结束", "b2"), vec![(0, 2)]);
    }

    #[test]
    fn highlight_anchors_fall_back_when_invalid_or_missing() {
        let raw = json!({
            "blocks": [
                {"id": "b1", "plain": "a x a"}
            ]
        });
        let annotations = json!([
            {"kind": "highlight", "chapter": 0, "text": "x", "blockId": "b1", "blockOffset": 4},
            {"kind": "highlight", "chapter": 0, "text": "a", "blockId": "gone", "blockOffset": 1}
        ]);
        let highlights =
            ChapterHighlights::from_annotations(&annotations, 0, &Palette::light(), &raw);
        assert_eq!(highlights.ranges("a x a", "b1"), vec![(0, 1), (2, 3)]);
    }

    #[test]
    fn locate_selection_uses_visible_text_offset_and_images() {
        let raw = json!({
            "blocks": [
                {
                    "id": "b1",
                    "plain": "海风起 海风落",
                    "nodes": [{"type": "text", "text": "海风起 海风落"}]
                },
                {
                    "id": "b2",
                    "plain": "再遇海风",
                    "nodes": [{"type": "text", "text": "再遇海风"}]
                },
                {
                    "id": "b3",
                    "plain": "图\u{fffc}海风",
                    "nodes": [
                        {"type": "text", "text": "图"},
                        {"type": "image", "src": "x", "alt": ""},
                        {"type": "text", "text": "海风"}
                    ]
                }
            ]
        });
        let blocks = vec![0usize, 1, 2];
        assert_eq!(locate_selection(&raw, &blocks, Some(4), "海风"), Some(("b1".into(), 4)));
        assert_eq!(locate_selection(&raw, &blocks, Some(9), "海风"), Some(("b2".into(), 2)));
        assert_eq!(locate_selection(&raw, &blocks, Some(12), "海风"), Some(("b3".into(), 2)));
        assert_eq!(locate_selection(&raw, &blocks, Some(13), "海风"), Some(("b3".into(), 2)));
        assert_eq!(locate_selection(&raw, &blocks, None, "海风"), None);
    }

}
