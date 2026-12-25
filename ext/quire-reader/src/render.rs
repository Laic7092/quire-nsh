use nsh_core::EllipsizeMode;
use nsh_core::LineHeight;
use nsh_base::{context_menu, menu, menu_button, menu_item, submenu, MenuButtonItem};
use nsh_core::prelude::*;
use nsh_core::platform::Os;
use nsh_core::AccessibilityActionDef;
use quire_layout::model::{BlockOut, InlineOut, LayoutOutput, Style};
use serde_json::Value;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::str::FromStr;

use quire_content::metrics;

#[derive(Clone)]
pub struct Palette {
    pub muted: Hsla,
    pub background: Hsla,
    pub foreground: Hsla,
    pub accent: Hsla,
    pub card: Hsla,
    pub dark: bool,
    colors: Rc<RefCell<HashMap<String, Hsla>>>,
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
            colors: Rc::new(RefCell::new(HashMap::new())),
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
    pub annotation_action: Rc<dyn Fn(String, String)>,
    pub mark_interaction: Rc<dyn Fn()>,
}

impl PageHandlers {
    pub fn noop() -> Self {
        Self {
            link: Rc::new(|_, _| {}),
            link_action: Rc::new(|_, _, _| {}),
            image: Rc::new(|_, _| {}),
            annotation_action: Rc::new(|_, _| {}),
            mark_interaction: Rc::new(|| {}),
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

fn annotation_label(text: &str) -> String {
    let trimmed = text.trim();
    let mut out = String::new();
    for (index, ch) in trimmed.chars().enumerate() {
        if index >= 14 {
            out.push('…');
            break;
        }
        out.push(ch);
    }
    out
}

fn annotation_action_items(
    id: &str,
    has_note: bool,
    handlers: &PageHandlers,
) -> Vec<AnyElement> {
    let actions = [
        ("copy", "复制"),
        ("note", if has_note { "编辑笔记" } else { "添加笔记" }),
        ("delete", "删除"),
    ];
    let mut drawn_items = Vec::new();
    for (action, label) in actions {
        let destructive = action == "delete";
        let handler = handlers.clone();
        let item_id = id.to_string();
        let action_name = action.to_string();
        let class = if destructive {
            "rounded-lg px-3 py-2 text-destructive active:bg-muted"
        } else {
            "rounded-lg px-3 py-2 active:bg-muted"
        };
        let test_id = format!("annotation-menu-{action}");
        drawn_items.push(
            menu_item()
                .test_id(test_id.as_str())
                .app_class(Some(SharedString::from(class)))
                .on_select(move || {
                    (handler.annotation_action)(item_id.clone(), action_name.clone());
                })
                .child(text(label))
                .into_element(),
        );
    }
    drawn_items
}

fn annotation_menu(
    trigger: impl IntoElement + nsh_core::element::Interactive + 'static,
    annotations: &[(String, String, bool)],
    handlers: &PageHandlers,
) -> AnyElement {
    let mut drawn_items = Vec::new();
    let mut system_items = Vec::new();
    let mut lookup: HashMap<String, (String, String)> = HashMap::new();
    for (index, (id, snippet, has_note)) in annotations.iter().enumerate() {
        let children = annotation_action_items(id, *has_note, handlers);
        let actions = [
            ("copy", "复制"),
            ("note", if *has_note { "编辑笔记" } else { "添加笔记" }),
            ("delete", "删除"),
        ];
        let mut entries = Vec::new();
        for (action, label) in actions {
            let key = format!("{}:{}", index, action);
            lookup.insert(key.clone(), (id.clone(), action.to_string()));
            let mut item = MenuButtonItem::new(key, label);
            if action == "delete" {
                item = item.destructive(true);
            }
            entries.push(item);
        }
        if annotations.len() == 1 {
            drawn_items.extend(children);
            system_items.extend(entries);
        } else {
            let label = annotation_label(snippet);
            let mut sub = submenu().trigger(text(label.clone()));
            for child in children {
                sub = sub.child(child);
            }
            drawn_items.push(sub.into_element());
            system_items.push(MenuButtonItem::submenu(label, entries));
        }
    }
    let mark = handlers.mark_interaction.clone();
    if !matches!(os(), Os::Ios | Os::Android) {
        return menu()
            .trigger(trigger.on_press(move || mark()))
            .popup_class(Some(SharedString::from(
                "min-w-40 rounded-xl border border-border bg-card p-1 shadow-lg",
            )))
            .children(drawn_items)
            .into_element();
    }
    let handler = handlers.clone();
    menu_button()
        .items(system_items)
        .on_select(move |id: &SharedString| {
            if let Some((ann_id, action)) = lookup.get(id.as_str()) {
                (handler.annotation_action)(ann_id.clone(), action.clone());
            }
        })
        .child(trigger.on_press(move || mark()))
        .into_element()
}

pub fn num(v: &Value, key: &str, fallback: f64) -> f64 {
    v.get(key).and_then(Value::as_f64).unwrap_or(fallback)
}

fn parse_color(raw: &str, palette: &Palette) -> Option<Hsla> {
    match raw {
        "quire:foreground" => return Some(palette.foreground),
        "quire:accent" => return Some(palette.accent),
        "quire:card" => return Some(palette.card),
        _ => {}
    }
    if let Ok(cache) = palette.colors.try_borrow() {
        if let Some(color) = cache.get(raw) {
            return Some(*color);
        }
    }
    let parsed = Hsla::from_str(raw).ok()?;
    if let Ok(mut cache) = palette.colors.try_borrow_mut() {
        cache.insert(raw.to_string(), parsed);
    }
    Some(parsed)
}

fn background_color(style: &Style, palette: &Palette) -> Option<Hsla> {
    let raw = style.background_color.as_deref()?;
    if palette.dark && matches!(raw.to_ascii_lowercase().as_str(), "#fff" | "#ffffff" | "white") {
        return Some(palette.card);
    }
    parse_color(raw, palette)
}

#[derive(Clone)]
pub(crate) struct HighlightRange {
    start: usize,
    end: usize,
    id: String,
    text: String,
    has_note: bool,
}

#[derive(Clone)]
struct ChapterHighlights {
    ranges: HashMap<String, Vec<HighlightRange>>,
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

fn parse_offset(value: Option<&Value>) -> Option<usize> {
    let number = value?.as_f64()?;
    if !number.is_finite() || number < 0.0 {
        return None;
    }
    Some(number.floor() as usize)
}

fn push_range(
    map: &mut HashMap<String, Vec<HighlightRange>>,
    block_id: &str,
    start: usize,
    end: usize,
    id: &str,
    text: &str,
    has_note: bool,
) {
    if block_id.is_empty() || end <= start {
        return;
    }
    let list = map.entry(block_id.to_string()).or_default();
    if list
        .iter()
        .any(|range| start < range.end && end > range.start)
    {
        return;
    }
    list.push(HighlightRange {
        start,
        end,
        id: id.to_string(),
        text: text.to_string(),
        has_note,
    });
}

impl ChapterHighlights {
    fn from_annotations(
        annotations: &Value,
        chapter: u32,
        palette: &Palette,
        layout: &LayoutOutput,
    ) -> Self {
        let highlight = if palette.dark { "#facc1555" } else { "#fde68a" };
        let color =
            Hsla::from_str(highlight).unwrap_or_else(|_| Hsla::from(rgb(0xfde68a)));
        let Some(list) = annotations.as_array() else {
            return Self {
                ranges: HashMap::new(),
                color,
            };
        };
        let has_chapter_annotation = list.iter().any(|item| {
            let ch = item
                .get("chapter")
                .and_then(Value::as_u64)
                .unwrap_or(u64::MAX) as u32;
            if ch != chapter {
                return false;
            }
            let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
            if kind != "highlight" && kind != "note" {
                return false;
            }
            !item
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .is_empty()
        });
        if !has_chapter_annotation {
            return Self {
                ranges: HashMap::new(),
                color,
            };
        }
        let blocks = &layout.blocks;
        let mut entries: Vec<(&str, &str)> = Vec::with_capacity(blocks.len());
        let mut block_index: HashMap<String, usize> = HashMap::new();
        for (index, block) in blocks.iter().enumerate() {
            let id = block.id.as_str();
            let plain = block.plain.as_str();
            if !id.is_empty() {
                block_index.insert(id.to_string(), index);
            }
            entries.push((id, plain));
        }
        let mut ranges: HashMap<String, Vec<HighlightRange>> = HashMap::new();
        {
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
                let id = item.get("id").and_then(Value::as_str).unwrap_or("");
                let has_note = item
                    .get("note")
                    .and_then(Value::as_str)
                    .map(|note| !note.trim().is_empty())
                    .unwrap_or(false);
                let start = match (
                    item.get("blockId").and_then(Value::as_str),
                    parse_offset(item.get("blockOffset")),
                ) {
                    (Some(block_id), Some(offset))
                        if block_index.contains_key(block_id) =>
                    {
                        Some((block_id.to_string(), offset))
                    }
                    _ => None,
                };
                let end = match (
                    item.get("endBlockId").and_then(Value::as_str),
                    parse_offset(item.get("endBlockOffset")),
                ) {
                    (Some(block_id), Some(offset))
                        if block_index.contains_key(block_id) =>
                    {
                        Some((block_id.to_string(), offset))
                    }
                    _ => None,
                };
                if let (Some((start_id, start_off)), Some((end_id, end_off))) =
                    (&start, &end)
                {
                    let si = block_index[start_id];
                    let ei = block_index[end_id];
                    let (_, start_plain) = entries[si];
                    let (_, end_plain) = entries[ei];
                    if si == ei {
                        let len = utf16_len(start_plain);
                        if *end_off > *start_off
                            && *end_off <= len
                            && slice_utf16(start_plain, *start_off, *end_off) == text
                        {
                            push_range(&mut ranges, start_id, *start_off, *end_off, id, text, has_note);
                            continue;
                        }
                        let mut found = Vec::new();
                        find_text_range(start_plain, text, &mut found);
                        if let Some((a, b)) = found.first() {
                            push_range(&mut ranges, start_id, *a, *b, id, text, has_note);
                        }
                        continue;
                    }
                    if si < ei {
                        let start_len = utf16_len(start_plain);
                        let end_len = utf16_len(end_plain);
                        if *start_off <= start_len && *end_off <= end_len {
                            push_range(&mut ranges, start_id, *start_off, start_len, id, text, has_note);
                            for middle in (si + 1)..ei {
                                let (mid_id, mid_plain) = entries[middle];
                                push_range(
                                &mut ranges,
                                mid_id,
                                0,
                                utf16_len(mid_plain),
                                id,
                                text,
                                has_note,
                            );
                            }
                            push_range(&mut ranges, end_id, 0, *end_off, id, text, has_note);
                            continue;
                        }
                    }
                }
                if let Some((start_id, start_off)) = &start {
                    let si = block_index[start_id];
                    let (_, plain) = entries[si];
                    let len = utf16_len(plain);
                    let text_len = utf16_len(text);
                    if *start_off + text_len <= len
                        && slice_utf16(plain, *start_off, *start_off + text_len) == text
                    {
                        push_range(
                            &mut ranges,
                            start_id,
                            *start_off,
                            *start_off + text_len,
                            id,
                            text,
                            has_note,
                        );
                        continue;
                    }
                    let mut found = Vec::new();
                    find_text_range(plain, text, &mut found);
                    if let Some((a, b)) = found.first() {
                        push_range(&mut ranges, start_id, *a, *b, id, text, has_note);
                    }
                    continue;
                }
                for (block_id, plain) in &entries {
                    if block_id.is_empty() {
                        continue;
                    }
                    let mut found = Vec::new();
                    find_text_range(plain, text, &mut found);
                    if let Some((a, b)) = found.first() {
                        push_range(&mut ranges, block_id, *a, *b, id, text, has_note);
                    }
                }
            }
        }
        for list in ranges.values_mut() {
            list.sort_by_key(|range| range.start);
        }
        Self { ranges, color }
    }

    fn ranges(&self, block_id: &str) -> &[HighlightRange] {
        self.ranges
            .get(block_id)
            .map(Vec::as_slice)
            .unwrap_or(&[])
    }
}

fn block_annotations(ranges: &[HighlightRange]) -> Vec<(String, String, bool)> {
    let mut out: Vec<(String, String, bool)> = Vec::new();
    for range in ranges {
        if range.id.is_empty() || range.id == "__search-mark" {
            continue;
        }
        if out.iter().any(|(id, _, _)| id == &range.id) {
            continue;
        }
        out.push((range.id.clone(), range.text.clone(), range.has_note));
    }
    out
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
    nodes: &[InlineOut],
    out: &mut Vec<u16>,
    map: &mut Vec<usize>,
    plain_offset: &mut usize,
) {
    for node in nodes {
        match node {
            InlineOut::Text { text, .. } => push_rendered_text(text, out, map, plain_offset),
            InlineOut::Br { .. } => {
                out.push('\n' as u16);
                map.push(*plain_offset);
                *plain_offset += 1;
            }
            InlineOut::Image { .. } => {
                *plain_offset += 1;
            }
            InlineOut::Ruby { base, rt, .. } => {
                collect_rendered(base, out, map, plain_offset);
                push_rendered_text(rt, out, map, plain_offset);
            }
            InlineOut::Group { children, .. } => {
                collect_rendered(children, out, map, plain_offset);
            }
        }
    }
}

fn rendered_block_units(block: &BlockOut, plain: &str) -> (Vec<u16>, Vec<usize>) {
    let mut rendered = Vec::new();
    let mut map = Vec::new();
    let mut plain_offset = 0usize;
    if block.nodes.is_empty() {
        push_rendered_text(plain, &mut rendered, &mut map, &mut plain_offset);
    } else {
        collect_rendered(&block.nodes, &mut rendered, &mut map, &mut plain_offset);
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

#[derive(Clone, Debug, PartialEq)]
pub struct SelectionAnchor {
    pub block_id: String,
    pub block_offset: usize,
    pub end_block_id: String,
    pub end_block_offset: usize,
}

pub fn trimmed_selection(
    text: &str,
    start: Option<usize>,
) -> (String, Option<usize>) {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return (String::new(), start);
    }
    let leading_bytes = text.len() - text.trim_start().len();
    let leading_units = utf16_len(&text[..leading_bytes]);
    (trimmed.to_string(), start.map(|value| value + leading_units))
}

pub struct SelectionPayload {
    pub text: SharedString,
    pub start: f64,
    pub block_id: SharedString,
    pub block_offset: f64,
    pub end_block_id: SharedString,
    pub end_block_offset: f64,
}

pub fn selection_payload(
    layout: &LayoutOutput,
    block_indices: &[usize],
    event: &TextSelectionEvent,
) -> SelectionPayload {
    let (selected, locate_start) =
        trimmed_selection(event.text.as_str(), event.start.map(|value| value as usize));
    match locate_selection(layout, block_indices, locate_start, &selected) {
        Some(anchor) => SelectionPayload {
            text: event.text.clone().into(),
            start: event.start.map(|value| value as f64).unwrap_or(-1.0),
            block_id: anchor.block_id.into(),
            block_offset: anchor.block_offset as f64,
            end_block_id: anchor.end_block_id.into(),
            end_block_offset: anchor.end_block_offset as f64,
        },
        None => SelectionPayload {
            text: event.text.clone().into(),
            start: event.start.map(|value| value as f64).unwrap_or(-1.0),
            block_id: "".into(),
            block_offset: -1.0,
            end_block_id: "".into(),
            end_block_offset: -1.0,
        },
    }
}

struct VisibleBlock {
    id: String,
    plain: String,
    plain_units: Vec<u16>,
    rendered: Vec<u16>,
    map: Vec<usize>,
    y: f64,
    height: f64,
}

impl VisibleBlock {
    fn plain_len(&self) -> usize {
        self.plain_units.len()
    }
}

fn collect_visible_blocks(layout: &LayoutOutput, block_indices: &[usize]) -> Vec<VisibleBlock> {
    let blocks = &layout.blocks;
    let mut out = Vec::new();
    for &index in block_indices {
        let Some(block) = blocks.get(index) else {
            continue;
        };
        if block.id.is_empty() {
            continue;
        }
        let plain = block.plain.clone();
        let plain_units: Vec<u16> = plain.encode_utf16().collect();
        let (rendered, map) = rendered_block_units(block, &plain);
        out.push(VisibleBlock {
            id: block.id.clone(),
            plain,
            plain_units,
            rendered,
            map,
            y: block.y,
            height: block.height,
        });
    }
    out
}

fn selection_separator(prev: &VisibleBlock, next: &VisibleBlock) -> &'static str {
    if prev.y < next.y + next.height && next.y < prev.y + prev.height {
        "\t"
    } else if next.y - (prev.y + prev.height) >= 8.0 {
        "\n\n"
    } else {
        "\n"
    }
}

fn push_unique_anchor(candidates: &mut Vec<(SelectionAnchor, usize)>, anchor: SelectionAnchor, distance: usize) {
    if let Some(existing) = candidates.iter_mut().find(|(value, _)| *value == anchor) {
        if distance < existing.1 {
            existing.1 = distance;
        }
        return;
    }
    candidates.push((anchor, distance));
}

pub fn locate_selection(
    layout: &LayoutOutput,
    block_indices: &[usize],
    start: Option<usize>,
    text: &str,
) -> Option<SelectionAnchor> {
    if text.is_empty() {
        return None;
    }
    let blocks = collect_visible_blocks(layout, block_indices);
    if blocks.is_empty() {
        return None;
    }
    let needle: Vec<u16> = text.encode_utf16().collect();
    if needle.is_empty() {
        return None;
    }
    let text_len = needle.len();
    let mut single: Vec<(SelectionAnchor, usize)> = Vec::new();
    let mut copy_cursor = 0usize;
    for (block_index, block) in blocks.iter().enumerate() {
        if block_index > 0 {
            copy_cursor += selection_separator(&blocks[block_index - 1], block).encode_utf16().count();
        }
        let rendered_len = block.rendered.len();
        let mut local_offset = 0usize;
        while local_offset + text_len <= rendered_len {
            if block.rendered[local_offset..local_offset + text_len] != needle[..] {
                local_offset += 1;
                continue;
            }
            let plain_start = block.map.get(local_offset).copied().unwrap_or(0);
            let mut offset = plain_start;
            if slice_utf16(&block.plain, offset, offset + text_len) != text {
                let plain_occurrences = find_occurrences(&block.plain_units, &needle);
                let chosen = plain_occurrences
                    .into_iter()
                    .min_by_key(|candidate| candidate.abs_diff(offset));
                let Some(found) = chosen else {
                    local_offset += 1;
                    continue;
                };
                offset = found;
            }
            if slice_utf16(&block.plain, offset, offset + text_len) != text {
                local_offset += 1;
                continue;
            }
            let anchor = SelectionAnchor {
                block_id: block.id.clone(),
                block_offset: offset,
                end_block_id: block.id.clone(),
                end_block_offset: offset + text_len,
            };
            let distance = match start {
                Some(target) => (copy_cursor + local_offset).abs_diff(target),
                None => 0,
            };
            push_unique_anchor(&mut single, anchor, distance);
            local_offset += 1;
        }
        copy_cursor += rendered_len;
    }
    if !single.is_empty() {
        if start.is_some() {
            return single
                .into_iter()
                .min_by_key(|(_, distance)| *distance)
                .map(|(anchor, _)| anchor);
        }
        return if single.len() == 1 {
            single.into_iter().next().map(|(anchor, _)| anchor)
        } else {
            None
        };
    }
    let mut cross: Vec<(SelectionAnchor, usize)> = Vec::new();
    for separator_kind in 0..5 {
        let mut units: Vec<u16> = Vec::new();
        let mut positions: Vec<Option<(usize, usize)>> = Vec::new();
        for (block_index, block) in blocks.iter().enumerate() {
            if block_index > 0 {
                let separator = match separator_kind {
                    0 => selection_separator(&blocks[block_index - 1], block),
                    1 => "\n",
                    2 => "\n\n",
                    3 => "\t",
                    _ => "",
                };
                for unit in separator.encode_utf16() {
                    units.push(unit);
                    positions.push(None);
                }
            }
            for (unit_index, unit) in block.rendered.iter().enumerate() {
                units.push(*unit);
                positions.push(Some((
                    block_index,
                    block.map.get(unit_index).copied().unwrap_or(0),
                )));
            }
        }
        if needle.len() > units.len() {
            continue;
        }
        let mut local_offset = 0usize;
        while local_offset + text_len <= units.len() {
            if units[local_offset..local_offset + text_len] != needle[..] {
                local_offset += 1;
                continue;
            }
            let last_index = local_offset + text_len - 1;
            let first = positions[local_offset];
            let last = positions[last_index];
            if let (Some((start_block, start_plain)), Some((end_block, end_plain))) = (first, last) {
                if start_block < end_block {
                    let start_block_ref = &blocks[start_block];
                    let end_block_ref = &blocks[end_block];
                    let end_offset = end_plain + 1;
                    if start_plain < start_block_ref.plain_len()
                        && end_plain < end_block_ref.plain_len()
                    {
                        let anchor = SelectionAnchor {
                            block_id: start_block_ref.id.clone(),
                            block_offset: start_plain,
                            end_block_id: end_block_ref.id.clone(),
                            end_block_offset: end_offset,
                        };
                        let distance = match start {
                            Some(target) => local_offset.abs_diff(target),
                            None => 0,
                        };
                        push_unique_anchor(&mut cross, anchor, distance);
                    }
                }
            }
            local_offset += 1;
        }
    }
    if cross.is_empty() {
        return None;
    }
    if start.is_some() {
        return cross
            .into_iter()
            .min_by_key(|(_, distance)| *distance)
            .map(|(anchor, _)| anchor);
    }
    if cross.len() == 1 {
        cross.into_iter().next().map(|(anchor, _)| anchor)
    } else {
        None
    }
}

struct InlineParams<'a> {
    size: f32,
    line: f32,
    weight: u16,
    color: Option<Hsla>,
    family: Option<&'a str>,
    letter: f32,
    align: &'a str,
    italic: bool,
    deco: &'a str,
    vertical: &'a str,
}

fn inline_style<'a>(style: &'a Style, palette: &Palette) -> InlineParams<'a> {
    InlineParams {
        size: style.font_size.max(1.0) as f32,
        line: style.line_height.max(1.0) as f32,
        weight: style.font_weight.clamp(100, 900) as u16,
        color: parse_color(&style.color, palette),
        family: if style.font_family.is_empty() {
            None
        } else {
            Some(style.font_family.as_str())
        },
        letter: style.letter_spacing as f32,
        align: &style.text_align,
        italic: style.font_style == "italic",
        deco: &style.text_decoration_line,
        vertical: &style.vertical_align,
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
    if let Some(f) = p.family {
        if !f.is_empty() {
            el = el.font_family(f.to_string());
        }
    }
    if p.letter != 0.0 {
        el = el.letter_spacing(px(p.letter));
    }
    if include_block {
        match p.align {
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
    match p.vertical {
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
    nodes: &[InlineOut],
    styles: &[Style],
    link: Option<&str>,
    handlers: &PageHandlers,
    chapter: u32,
    palette: &Palette,
    ranges: &[HighlightRange],
    range_color: Option<Hsla>,
    inherited: Option<Hsla>,
    cursor: &mut usize,
) -> Vec<AnyElement> {
    let mut out: Vec<AnyElement> = Vec::new();
    for node in nodes {
        match node {
            InlineOut::Text { text: content, style, highlight } => {
                let Some(style_value) = styles.get(*style) else {
                    continue;
                };
                let params = inline_style(style_value, palette);
                let node_highlight = highlight
                    .as_deref()
                    .and_then(|raw| parse_color(raw, palette));
                let base_highlight = node_highlight.or(inherited);
                if content.is_empty() {
                    continue;
                }
                let start = *cursor;
                let len = utf16_len(content);
                let end = start + len;
                *cursor = end;
                if ranges.is_empty() {
                    push_text_piece(&mut out, content, &params, base_highlight);
                    continue;
                }
                let overlapping: Vec<&HighlightRange> = ranges
                    .iter()
                    .filter(|range| range.start < end && range.end > start)
                    .collect();
                if overlapping.is_empty() {
                    push_text_piece(&mut out, content, &params, base_highlight);
                    continue;
                }
                let mut local = 0usize;
                for range in overlapping {
                    let from = range.start.saturating_sub(start).min(len);
                    let to = range.end.saturating_sub(start).min(len);
                    if to <= from {
                        continue;
                    }
                    if from > local {
                        let piece = slice_utf16(content, local, from);
                        push_text_piece(&mut out, &piece, &params, base_highlight);
                    }
                    let inner = slice_utf16(content, from, to);
                    push_text_piece(
                        &mut out,
                        &inner,
                        &params,
                        base_highlight.or(range_color),
                    );
                    local = to;
                }
                if local < len {
                    let piece = slice_utf16(content, local, len);
                    push_text_piece(&mut out, &piece, &params, base_highlight);
                }
            }
            InlineOut::Br { .. } => {
                *cursor += 1;
                out.push(text("\n").into_element());
            }
            InlineOut::Group { style, href, highlight, children } => {
                let Some(style_value) = styles.get(*style) else {
                    continue;
                };
                let params = inline_style(style_value, palette);
                let node_highlight = highlight
                    .as_deref()
                    .and_then(|raw| parse_color(raw, palette));
                let base_highlight = node_highlight.or(inherited);
                let href = href.as_deref().filter(|s| !s.is_empty());
                let active = href.or(link);
                let kids = render_inline(
                    children,
                    styles,
                    active,
                    handlers,
                    chapter,
                    palette,
                    ranges,
                    range_color,
                    base_highlight,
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
            InlineOut::Image { src, alt, width, height, style } => {
                if styles.get(*style).is_none() {
                    continue;
                }
                *cursor += 1;
                let src = src.clone();
                let alt = alt.clone();
                let width = width.max(1.0) as f32;
                let height = height.max(1.0) as f32;
                let mut el = image(src.clone())
                    .w(px(width))
                    .h(px(height))
                    .object_fit(ResizeMode::Contain);
                if !alt.is_empty() {
                    el = el.label(alt.clone());
                }
                if let Some(h) = link {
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
            InlineOut::Ruby { base, rt, style } => {
                let Some(style_value) = styles.get(*style) else {
                    continue;
                };
                let params = inline_style(style_value, palette);
                let base_highlight = inherited;
                let base = render_inline(
                    base,
                    styles,
                    link,
                    handlers,
                    chapter,
                    palette,
                    ranges,
                    range_color,
                    base_highlight,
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
        }
    }
    out
}

fn block_indent(style: &Style, width: f64) -> f64 {
    (style.text_indent.px + style.text_indent.pct * width).max(0.0)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_text_block(
    style: &Style,
    styles: &[Style],
    nodes: Option<&[InlineOut]>,
    plain: &str,
    width: f64,
    handlers: &PageHandlers,
    chapter: u32,
    palette: &Palette,
    ranges: &[HighlightRange],
    range_color: Option<Hsla>,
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
                range_color,
                None,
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
    style: &Style,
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
    if let Some(c) = background_color(style, palette) {
        el = el.bg(c);
    }
    let radius = style.border_radius as f32;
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
    fn build(items: impl Iterator<Item = (f64, f64)>) -> Self {
        let mut entries: Vec<IndexEntry> = items
            .enumerate()
            .map(|(index, (y, h))| {
                let height = h.max(0.0);
                IndexEntry {
                    index,
                    y,
                    bottom: y + height,
                }
            })
            .collect();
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
    pub fn build(layout: &LayoutOutput, pages: &[(f64, f64)]) -> Self {
        let boxes = PrimitiveIndex::build(layout.boxes.iter().map(|b| (b.y, b.height)));
        let images = PrimitiveIndex::build(layout.images.iter().map(|im| (im.y, im.height)));
        let blocks = PrimitiveIndex::build(layout.blocks.iter().map(|b| (b.y, b.height)));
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
    layout: &LayoutOutput,
    visible: &VisiblePrimitives,
    page_start: f64,
    page_end: f64,
    handlers: &PageHandlers,
    chapter: u32,
    palette: &Palette,
    annotations: &Value,
) -> Vec<AnyElement> {
    let render_start = std::time::Instant::now();
    let mut out: Vec<AnyElement> = Vec::new();
    let styles = &layout.styles;
    let highlights = ChapterHighlights::from_annotations(annotations, chapter, palette, layout);

    for &index in &visible.boxes {
        let Some(b) = layout.boxes.get(index) else {
            continue;
        };
        let Some(style) = styles.get(b.style) else {
            continue;
        };
        let mut v = box_view(style, palette, b.x, b.y - page_start, b.width, b.height);
        if b.hidden {
            v = v.opacity(0.0);
        }
        out.push(v.into_element());
    }

    for &index in &visible.images {
        let Some(im) = layout.images.get(index) else {
            continue;
        };
        let src = im.src.clone();
        let alt = im.alt.clone();
        let href = im.href.as_deref().filter(|s| !s.is_empty());
        let w = im.width.max(1.0);
        let mut el = image(src.clone())
            .absolute()
            .left(px(im.x as f32))
            .top(px((im.y - page_start) as f32))
            .w(px(w as f32))
            .h(px(im.height.max(1.0) as f32))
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
        if im.hidden {
            el = el.opacity(0.0);
        }
        out.push(el.into_element());
    }

    for &index in &visible.blocks {
        let Some(block) = layout.blocks.get(index) else {
            continue;
        };
        let Some(style) = styles.get(block.style) else {
            continue;
        };
        let width = block.width.max(1.0);
        let hidden = block.hidden;
        let ranges = highlights.ranges(&block.id);
        let range_color = if ranges.is_empty() {
            None
        } else {
            Some(highlights.color)
        };
        let mut block_el = build_text_block(
            style,
            styles,
            Some(block.nodes.as_slice()),
            &block.plain,
            width,
            handlers,
            chapter,
            palette,
            ranges,
            range_color,
        );
        if let Some(marker) = &block.marker {
            let marker_params = match styles.get(marker.style) {
                Some(marker_style) => inline_style(marker_style, palette),
                None => {
                    let _ = marker;
                    out.push(block_el.absolute().left(px(block.x as f32)).top(px((block.y - page_start) as f32)).into_element());
                    continue;
                }
            };
            let my = marker.y;
            if my + marker_params.line as f64 > page_start && my < page_end {
                let mut marker_el = apply_style(
                    text(marker.text.to_string()),
                    &marker_params,
                    false,
                )
                .allow_font_scaling(false)
                .text_right()
                .absolute()
                .left(px(marker.x as f32))
                .top(px((my - page_start) as f32))
                .w(px(marker.width.max(1.0) as f32))
                .number_of_lines(1u32)
                .text_overflow(EllipsizeMode::Clip);
                if hidden {
                    marker_el = marker_el.opacity(0.0);
                }
                out.push(marker_el.into_element());
            }
        }
        let annotations = block_annotations(ranges);
        if !annotations.is_empty() {
            let mut actions: Vec<AccessibilityActionDef> = Vec::new();
            let mut action_lookup: HashMap<String, (String, String)> = HashMap::new();
            for (id, snippet, has_note) in &annotations {
                let prefix = if annotations.len() > 1 {
                    format!("{}：", annotation_label(snippet))
                } else {
                    String::new()
                };
                let entries = [
                    ("copy", "复制"),
                    ("note", if *has_note { "编辑笔记" } else { "添加笔记" }),
                    ("delete", "删除"),
                ];
                for (action, label) in entries {
                    let name = format!("annotation:{}:{}", id, action);
                    action_lookup.insert(name.clone(), (id.clone(), action.to_string()));
                    actions.push(AccessibilityActionDef {
                        name: name.into(),
                        label: Some(format!("{}{}", prefix, label).into()),
                    });
                }
            }
            let handler = handlers.clone();
            block_el = block_el
                .accessibility_actions(actions)
                .on_accessibility_action(move |name: &str| {
                    if let Some((id, action)) = action_lookup.get(name) {
                        (handler.annotation_action)(id.clone(), action.clone());
                    }
                });
        }
        if annotations.is_empty() {
            let mut el = block_el
                .absolute()
                .left(px(block.x as f32))
                .top(px((block.y - page_start) as f32));
            if hidden {
                el = el.opacity(0.0);
            }
            out.push(el.into_element());
        } else {
            let mut holder = view()
                .absolute()
                .left(px(block.x as f32))
                .top(px((block.y - page_start) as f32))
                .w(px(width as f32));
            if hidden {
                holder = holder.opacity(0.0);
            }
            holder = holder.child(annotation_menu(block_el, &annotations, handlers));
            out.push(holder.into_element());
        }
    }
    metrics::record_render(&render_start, out.len());
    out
}

pub fn layout_page_ranges(layout: &LayoutOutput) -> Vec<(f64, f64)> {
    layout.pages.iter().map(|page| (page.start, page.end)).collect()
}

pub fn anchor_y(layout: &LayoutOutput, anchor: &str) -> Option<f64> {
    layout
        .anchors
        .iter()
        .find(|(key, _)| key == anchor)
        .map(|(_, y)| *y)
}

pub fn block_y(layout: &LayoutOutput, block_id: &str, offset: usize) -> Option<f64> {
    for block in &layout.blocks {
        if block.id != block_id {
            continue;
        }
        for line in &block.lines {
            if offset >= line.start && offset < line.end {
                return Some(block.y + line.y);
            }
        }
        return Some(block.y);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use quire_layout::model::{BlockOut, InlineOut, LayoutOutput};
    use serde_json::json;

    fn block(id: &str, plain: &str) -> BlockOut {
        BlockOut {
            id: id.to_string(),
            tag: "p".to_string(),
            style: 0,
            x: 0.0,
            y: 0.0,
            width: 0.0,
            height: 0.0,
            line_height: 0.0,
            lines: Vec::new(),
            plain: plain.to_string(),
            nodes: Vec::new(),
            marker: None,
            hidden: false,
            keep_with_next: false,
            break_before: "auto".to_string(),
            break_after: "auto".to_string(),
            break_inside: "auto".to_string(),
            orphans: 1,
            widows: 1,
        }
    }

    fn text_block(id: &str, plain: &str, nodes: Vec<InlineOut>) -> BlockOut {
        let mut value = block(id, plain);
        value.nodes = nodes;
        value
    }

    fn layout_with_blocks(blocks: Vec<BlockOut>) -> LayoutOutput {
        LayoutOutput {
            blocks,
            ..LayoutOutput::default()
        }
    }

    fn range_pairs(highlights: &ChapterHighlights, block_id: &str) -> Vec<(usize, usize)> {
        highlights
            .ranges(block_id)
            .iter()
            .map(|range| (range.start, range.end))
            .collect()
    }

    #[test]
    fn primitive_index_returns_only_visible_blocks() {
        let blocks: Vec<BlockOut> = (0..120)
            .map(|index| {
                let mut value = block(&format!("b{index}"), "");
                value.y = index as f64 * 31.0;
                value.height = 31.0;
                value
            })
            .collect();
        let raw = layout_with_blocks(blocks);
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
        let raw = layout_with_blocks(vec![block("b1", "重复 重复"), block("b2", "重复结束")]);
        let annotations = json!([
            {"kind": "highlight", "chapter": 0, "text": "重复", "blockId": "b1", "blockOffset": 3},
            {"kind": "highlight", "chapter": 0, "text": "重复", "blockId": "b2", "blockOffset": 0}
        ]);
        let highlights =
            ChapterHighlights::from_annotations(&annotations, 0, &Palette::light(), &raw);
        assert_eq!(range_pairs(&highlights, "b1"), vec![(3, 5)]);
        assert_eq!(range_pairs(&highlights, "b2"), vec![(0, 2)]);
    }

    #[test]
    fn highlight_anchors_fall_back_when_invalid_or_missing() {
        let raw = layout_with_blocks(vec![block("b1", "a x a")]);
        let annotations = json!([
            {"kind": "highlight", "chapter": 0, "text": "x", "blockId": "b1", "blockOffset": 4},
            {"kind": "highlight", "chapter": 0, "text": "a", "blockId": "gone", "blockOffset": 1}
        ]);
        let highlights =
            ChapterHighlights::from_annotations(&annotations, 0, &Palette::light(), &raw);
        assert_eq!(range_pairs(&highlights, "b1"), vec![(0, 1), (2, 3)]);
    }

    #[test]
    fn locate_selection_uses_visible_text_offset_and_images() {
        let raw = layout_with_blocks(vec![
            text_block("b1", "海风起 海风落", vec![InlineOut::Text {
                text: "海风起 海风落".to_string(),
                style: 0,
                highlight: None,
            }]),
            text_block("b2", "再遇海风", vec![InlineOut::Text {
                text: "再遇海风".to_string(),
                style: 0,
                highlight: None,
            }]),
            text_block("b3", "图\u{fffc}海风", vec![
                InlineOut::Text { text: "图".to_string(), style: 0, highlight: None },
                InlineOut::Image { src: "x".to_string(), alt: String::new(), width: 1.0, height: 1.0, style: 0 },
                InlineOut::Text { text: "海风".to_string(), style: 0, highlight: None },
            ]),
        ]);
        let blocks = vec![0usize, 1, 2];
        let anchor = |block: &str, offset: usize, end_block: &str, end: usize| SelectionAnchor {
            block_id: block.into(),
            block_offset: offset,
            end_block_id: end_block.into(),
            end_block_offset: end,
        };
        assert_eq!(
            locate_selection(&raw, &blocks, Some(4), "海风"),
            Some(anchor("b1", 4, "b1", 6))
        );
        assert_eq!(
            locate_selection(&raw, &blocks, Some(10), "海风"),
            Some(anchor("b2", 2, "b2", 4))
        );
        assert_eq!(
            locate_selection(&raw, &blocks, Some(14), "海风"),
            Some(anchor("b3", 2, "b3", 4))
        );
        assert_eq!(
            locate_selection(&raw, &blocks, Some(13), "海风"),
            Some(anchor("b3", 2, "b3", 4))
        );
        assert_eq!(locate_selection(&raw, &blocks, None, "海风"), None);
    }

    #[test]
    fn locate_selection_spans_multiple_blocks() {
        let raw = layout_with_blocks(vec![
            text_block("b1", "海风起", vec![InlineOut::Text { text: "海风起".to_string(), style: 0, highlight: None }]),
            text_block("b2", "中间句", vec![InlineOut::Text { text: "中间句".to_string(), style: 0, highlight: None }]),
            text_block("b3", "海风落", vec![InlineOut::Text { text: "海风落".to_string(), style: 0, highlight: None }]),
        ]);
        let blocks = vec![0usize, 1, 2];
        let expected = SelectionAnchor {
            block_id: "b1".into(),
            block_offset: 1,
            end_block_id: "b3".into(),
            end_block_offset: 2,
        };
        assert_eq!(
            locate_selection(&raw, &blocks, Some(1), "风起\n中间句\n海风"),
            Some(expected.clone())
        );
        assert_eq!(
            locate_selection(&raw, &blocks, Some(1), "风起中间句海风"),
            Some(expected.clone())
        );
        let (trimmed, start) = trimmed_selection(" 风起 ", Some(0));
        assert_eq!(trimmed, "风起");
        assert_eq!(start, Some(1));
    }

    #[test]
    fn locate_selection_spans_blocks_with_layout_breaks() {
        let mut b1 = text_block("b1", "风起", vec![InlineOut::Text { text: "风起".to_string(), style: 0, highlight: None }]);
        b1.y = 0.0; b1.height = 30.0; b1.width = 80.0;
        let mut b2 = text_block("b2", "中间句", vec![InlineOut::Text { text: "中间句".to_string(), style: 0, highlight: None }]);
        b2.y = 50.0; b2.height = 30.0; b2.width = 80.0;
        let mut b3 = text_block("b3", "海风", vec![InlineOut::Text { text: "海风".to_string(), style: 0, highlight: None }]);
        b3.y = 80.0; b3.height = 30.0; b3.width = 80.0;
        let mut b4 = text_block("b4", "同排", vec![InlineOut::Text { text: "同排".to_string(), style: 0, highlight: None }]);
        b4.y = 0.0; b4.height = 30.0; b4.width = 80.0;
        let raw = layout_with_blocks(vec![b1, b2, b3, b4]);
        let expected = SelectionAnchor {
            block_id: "b1".into(),
            block_offset: 1,
            end_block_id: "b3".into(),
            end_block_offset: 2,
        };
        assert_eq!(
            locate_selection(&raw, &[0, 1, 2], Some(1), "起\n\n中间句\n海风"),
            Some(expected)
        );
        let row = SelectionAnchor {
            block_id: "b1".into(),
            block_offset: 0,
            end_block_id: "b4".into(),
            end_block_offset: 2,
        };
        assert_eq!(
            locate_selection(&raw, &[0, 3], Some(0), "风起\t同排"),
            Some(row)
        );
    }

    #[test]
    fn highlights_render_across_block_boundaries() {
        let raw = layout_with_blocks(vec![block("b1", "海风起"), block("b2", "中间句"), block("b3", "海风落")]);
        let annotations = json!([
            {
                "id": "h1",
                "kind": "highlight",
                "chapter": 0,
                "text": "风起\n中间句\n海风",
                "blockId": "b1",
                "blockOffset": 1,
                "endBlockId": "b3",
                "endBlockOffset": 2
            }
        ]);
        let highlights =
            ChapterHighlights::from_annotations(&annotations, 0, &Palette::light(), &raw);
        assert_eq!(range_pairs(&highlights, "b1"), vec![(1, 3)]);
        assert_eq!(range_pairs(&highlights, "b2"), vec![(0, 3)]);
        assert_eq!(range_pairs(&highlights, "b3"), vec![(0, 2)]);
        assert_eq!(highlights.ranges("b1")[0].id, "h1");
    }
}
