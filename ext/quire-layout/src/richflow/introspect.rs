use crate::split::{parse_html, Arena};

use super::inline::utf16_len;
use super::json::push_json_string;
use super::output::find_body;
use super::style::get_attr;

pub(super) fn may_contain_image_tag(html: &str) -> bool {
    let bytes = html.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let rest = &bytes[i + 1..];
            let starts = |needle: &[u8]| {
                rest.len() >= needle.len()
                    && rest[..needle.len()]
                        .iter()
                        .zip(needle)
                        .all(|(a, b)| a.eq_ignore_ascii_case(b))
            };
            if starts(b"img") || starts(b"image") || starts(b"svg") {
                return true;
            }
        }
        i += 1;
    }
    false
}

pub(crate) fn image_sources(html: &str) -> String {
    if !may_contain_image_tag(html) {
        return "[]".to_string();
    }
    let parsed = parse_html(html);
    let arena = parsed.arena;
    let mut out: Vec<String> = Vec::new();
    fn visit(arena: &Arena, node_id: usize, out: &mut Vec<String>) {
        let node = &arena.nodes[node_id];
        if node.is_text {
            return;
        }
        if matches!(node.tag.as_str(), "img" | "image" | "svg") {
            if let Some(src) = get_attr(&node.attrs, "src") {
                if !src.is_empty() && !out.iter().any(|existing| existing == src) {
                    out.push(src.to_string());
                }
            }
        }
        for child in &node.children {
            visit(arena, *child, out);
        }
    }
    visit(&arena, 0, &mut out);
    let mut json = String::from("[");
    for (index, src) in out.iter().enumerate() {
        if index > 0 {
            json.push(',');
        }
        push_json_string(&mut json, src);
    }
    json.push(']');
    json
}

pub(super) fn collapse_search_text(text: &str) -> String {
    let mut out = String::new();
    let mut pending = false;
    for ch in text.chars() {
        if ch == '\u{00a0}' {
            if pending && !out.is_empty() {
                out.push(' ');
            }
            pending = false;
            out.push(ch);
        } else if ch.is_whitespace() {
            pending = true;
        } else {
            if pending && !out.is_empty() {
                out.push(' ');
            }
            pending = false;
            out.push(ch);
        }
    }
    out
}

pub(super) fn collect_inline_text(arena: &Arena, node_id: usize, out: &mut String) {
    let node = &arena.nodes[node_id];
    if node.is_text {
        out.push_str(&node.text);
        return;
    }
    if matches!(node.tag.as_str(), "style" | "script" | "head" | "title" | "noscript" | "template") {
        return;
    }
    if node.tag == "br" {
        out.push('\n');
        return;
    }
    for child in &node.children {
        collect_inline_text(arena, *child, out);
    }
}

pub(super) fn is_search_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "dt" | "dd" | "pre"
            | "blockquote" | "div" | "section" | "article" | "aside" | "figure"
            | "figcaption" | "td" | "th" | "caption"
    )
}

pub(super) fn has_block_descendant(arena: &Arena, node_id: usize) -> bool {
    let node = &arena.nodes[node_id];
    for child in &node.children {
        let child_node = &arena.nodes[*child];
        if !child_node.is_text && is_search_block_tag(&child_node.tag) {
            return true;
        }
        if !child_node.is_text && has_block_descendant(arena, *child) {
            return true;
        }
    }
    false
}

pub(crate) fn extract_search_text(html: &str, format: &str, title: &str) -> String {
    let mut input = html.to_string();
    if format == "txt" {
        input = format!("<h2>{}</h2>{}", title.replace('&', "&amp;").replace('<', "&lt;"), html);
    }
    let parsed = parse_html(&input);
    let arena = parsed.arena;
    let body = find_body(&arena).unwrap_or(0);
    let mut blocks: Vec<String> = Vec::new();
    fn visit(arena: &Arena, node_id: usize, blocks: &mut Vec<String>) {
        let node = &arena.nodes[node_id];
        if node.is_text {
            let collapsed = collapse_search_text(&node.text);
            if !collapsed.is_empty() {
                blocks.push(collapsed);
            }
            return;
        }
        if matches!(node.tag.as_str(), "style" | "script" | "head" | "title" | "noscript" | "template") {
            return;
        }
        if is_search_block_tag(&node.tag) {
            if !has_block_descendant(arena, node_id) {
                let mut text = String::new();
                collect_inline_text(arena, node_id, &mut text);
                let collapsed = collapse_search_text(&text);
                if !collapsed.is_empty() {
                    blocks.push(collapsed);
                }
                return;
            }
        }
        for child in &node.children {
            let child_node = &arena.nodes[*child];
            if !child_node.is_text && is_search_block_tag(&child_node.tag) && !has_block_descendant(arena, *child) {
                let mut text = String::new();
                collect_inline_text(arena, *child, &mut text);
                let collapsed = collapse_search_text(&text);
                if !collapsed.is_empty() {
                    blocks.push(collapsed);
                }
            } else {
                visit(arena, *child, blocks);
            }
        }
    }
    if body != 0 {
        let children = arena.nodes[body].children.clone();
        for child in children {
            visit(&arena, child, &mut blocks);
        }
    } else {
        visit(&arena, 0, &mut blocks);
    }
    let mut plain = String::new();
    let mut block_json = String::new();
    for (index, text) in blocks.iter().enumerate() {
        if index > 0 {
            plain.push('\n');
        }
        let start = utf16_len(&plain);
        plain.push_str(text);
        let end = utf16_len(&plain);
        if index > 0 {
            block_json.push(',');
        }
        block_json.push_str("[\"b");
        block_json.push_str(&(index + 1).to_string());
        block_json.push_str("\",");
        block_json.push_str(&start.to_string());
        block_json.push(',');
        block_json.push_str(&end.to_string());
        block_json.push(']');
    }
    let mut out = String::from("{\"plain\":");
    push_json_string(&mut out, &plain);
    out.push_str(",\"blocks\":[");
    out.push_str(&block_json);
    out.push_str("]}");
    out
}
