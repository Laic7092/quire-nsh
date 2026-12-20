//! Native chapter splitting for Quire.
//!
//! Parses one chapter's HTML into a compact arena, cuts it into bounded
//! document segments with the same structural rules as the TypeScript engine,
//! and returns segment HTML plus stylesheet/anchor metadata. The TypeScript
//! reader only parses the segment it is about to display, so a huge chapter's
//! first screen no longer pays for building and splitting every DOM node.

use nsh_core::prelude::*;

#[native_module("quire-layout")]
fn native(registry: &mut Registry) {
    registry.module::<QuireLayout>();
}

/// Public Rust API for the reader UI crate: parse/split/layout/query one chapter.
pub mod api {
    use super::{flatflow, richflow};

    /// Builds the native text measurement requests for one chapter.
    pub fn measure_html(html: &str, options_json: &str) -> String {
        if let Some(output) = flatflow::measure_requests(html, options_json) {
            output
        } else {
            richflow::measure_requests(html, options_json)
        }
    }

    /// Completes layout with the native line boxes returned for the requests.
    pub fn layout_html_measured(
        html: &str,
        options_json: &str,
        measurements_json: &str,
    ) -> String {
        if let Some(output) = flatflow::layout_measured(html, options_json, measurements_json) {
            output
        } else {
            richflow::layout_html_measured(html, options_json, measurements_json)
        }
    }

    /// Image sources referenced by chapter HTML.
    pub fn image_sources(html: &str) -> String {
        richflow::image_sources(html)
    }

    /// Plain text / search blocks extracted from chapter HTML.
    pub fn search_text(html: &str, format: &str, title: &str) -> String {
        richflow::extract_search_text(html, format, title)
    }
}

/// Native chapter splitting entry point.
#[module]
pub struct QuireLayout;

#[module]
impl QuireLayout {
    /// Extracts searchable plain text and paragraph block spans natively.
    pub fn extract_search_text(html: String, format: String, title: String) -> String {
        richflow::extract_search_text(&html, &format, &title)
    }
}

mod split {
    const MAX_TREE_DEPTH: usize = 160;
    const MAX_TREE_NODES: usize = 120_000;

    const VOID_TAGS: &[&str] = &[
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
        "source", "track", "wbr",
    ];
    const RAW_TEXT_TAGS: &[&str] = &["script", "style", "title", "textarea"];
    const SKIPPED_TAGS: &[&str] = &[
        "style", "link", "script", "title", "meta", "base", "noscript", "template", "svg",
    ];
    const NAMED_ENTITIES: &[(&str, &str)] = &[
        ("amp", "&"),
        ("lt", "<"),
        ("gt", ">"),
        ("quot", "\""),
        ("apos", "'"),
        ("nbsp", "\u{a0}"),
        ("ldquo", "\u{201c}"),
        ("rdquo", "\u{201d}"),
        ("lsquo", "\u{2018}"),
        ("rsquo", "\u{2019}"),
        ("mdash", "\u{2014}"),
        ("ndash", "\u{2013}"),
        ("hellip", "\u{2026}"),
        ("middot", "\u{b7}"),
    ];

    #[derive(Clone)]
    pub(super) struct ArenaNode {
        pub(super) is_text: bool,
        pub(super) tag: String,
        pub(super) attrs: Vec<(String, String)>,
        pub(super) text: String,
        pub(super) children: Vec<usize>,
        pub(super) parent: Option<usize>,
    }

    pub(super) struct Arena {
        pub(super) nodes: Vec<ArenaNode>,
        pub(super) sheets: Vec<String>,
        has_anchors: bool,
    }

    pub(super) struct Parsed {
        pub(super) arena: Arena,
        pub(super) root: usize,
    }

    #[derive(Default)]
    struct TagDecor {
        attrs: Vec<(String, String)>,
        self_closing: bool,
        end: usize,
    }

    fn is_void(tag: &str) -> bool {
        VOID_TAGS.contains(&tag)
    }

    fn is_raw_text(tag: &str) -> bool {
        RAW_TEXT_TAGS.contains(&tag)
    }

    fn is_skipped(tag: &str) -> bool {
        SKIPPED_TAGS.contains(&tag)
    }

    fn append_text(arena: &mut Arena, stack: &[usize], text: &str, decode: bool) {
        if text.is_empty() || arena.nodes.len() - 1 >= MAX_TREE_NODES {
            return;
        }
        let value = if decode {
            decode_entities(text)
        } else {
            text.to_string()
        };
        if value.is_empty() {
            return;
        }
        let parent = *stack.last().unwrap();
        let id = arena.nodes.len();
        arena.nodes.push(ArenaNode {
            is_text: true,
            tag: String::new(),
            attrs: Vec::new(),
            text: value,
            children: Vec::new(),
            parent: Some(parent),
        });
        arena.nodes[parent].children.push(id);
    }

    fn append_element(
        arena: &mut Arena,
        stack: &mut Vec<usize>,
        tag: &str,
        attrs: Vec<(String, String)>,
        self_closing: bool,
        node_count: &mut usize,
    ) {
        if stack.len() >= MAX_TREE_DEPTH || *node_count >= MAX_TREE_NODES {
            return;
        }
        if arena.nodes.len() - 1 >= MAX_TREE_NODES {
            return;
        }
        if attrs
            .iter()
            .any(|(name, value)| (name == "id" || name == "name") && !value.is_empty())
        {
            arena.has_anchors = true;
        }
        let parent = *stack.last().unwrap();
        let id = arena.nodes.len();
        arena.nodes.push(ArenaNode {
            is_text: false,
            tag: tag.to_string(),
            attrs,
            text: String::new(),
            children: Vec::new(),
            parent: Some(parent),
        });
        arena.nodes[parent].children.push(id);
        *node_count += 1;
        if !is_void(tag) && !self_closing {
            stack.push(id);
        }
    }

    fn skip_html_space(html: &str, mut i: usize) -> usize {
        let bytes = html.as_bytes();
        while i < bytes.len() {
            if bytes[i].is_ascii_whitespace() {
                i += 1;
                continue;
            }
            match html[i..].chars().next() {
                Some(ch) if ch.is_whitespace() => i += ch.len_utf8(),
                _ => break,
            }
        }
        i
    }

    fn read_tag_name(html: &str, start: usize) -> Option<(String, usize)> {
        let bytes = html.as_bytes();
        let first = *bytes.get(start)?;
        if !first.is_ascii_alphabetic() {
            return None;
        }
        let mut i = start + 1;
        while i < bytes.len() {
            let byte = bytes[i];
            if byte.is_ascii_alphanumeric() || byte == b':' || byte == b'_' || byte == b'-' {
                i += 1;
            } else {
                break;
            }
        }
        Some((html[start..i].to_ascii_lowercase(), i - start))
    }

    fn read_tag(html: &str, start: usize) -> Option<TagDecor> {
        let mut attrs: Vec<(String, String)> = Vec::new();
        let bytes = html.as_bytes();
        let mut i = start;
        let self_closing = false;
        while i < html.len() {
            i = skip_html_space(html, i);
            if i >= html.len() {
                return None;
            }
            if bytes[i] == b'>' {
                return Some(TagDecor {
                    attrs,
                    self_closing,
                    end: i + 1,
                });
            }
            if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'>') {
                return Some(TagDecor {
                    attrs,
                    self_closing: true,
                    end: i + 2,
                });
            }
            let name_start = i;
            while i < html.len() {
                let ch = html[i..].chars().next()?;
                if ch.is_whitespace() || ch == '=' || ch == '/' || ch == '>' {
                    break;
                }
                i += ch.len_utf8();
            }
            let name = html[name_start..i].to_lowercase();
            if name.is_empty() {
                i += 1;
                continue;
            }
            i = skip_html_space(html, i);
            let mut value = String::new();
            if bytes.get(i) == Some(&b'=') {
                i = skip_html_space(html, i + 1);
                match bytes.get(i) {
                    Some(&quote @ (b'"' | b'\'')) => {
                        let end = html[i + 1..].find(quote as char)? + i + 1;
                        value = html[i + 1..end].to_string();
                        i = end + 1;
                    }
                    _ => {
                        let value_start = i;
                        while i < html.len() {
                            let ch = html[i..].chars().next()?;
                            if ch.is_whitespace() || ch == '>' {
                                break;
                            }
                            i += ch.len_utf8();
                        }
                        value = html[value_start..i].to_string();
                    }
                }
            }
            let decoded = decode_entities(&value);
            if !attrs.iter().any(|(existing, _)| existing == &name) {
                attrs.push((name, decoded));
            }
        }
        None
    }

    fn find_ci(haystack: &str, start: usize, needle_lower: &str) -> Option<usize> {
        let hay = haystack.as_bytes();
        let needle = needle_lower.as_bytes();
        if needle.is_empty() || hay.len() < needle.len() {
            return None;
        }
        let mut i = start;
        while i + needle.len() <= hay.len() {
            let mut matched = true;
            for offset in 0..needle.len() {
                if hay[i + offset].to_ascii_lowercase() != needle[offset] {
                    matched = false;
                    break;
                }
            }
            if matched {
                return Some(i);
            }
            i += 1;
        }
        None
    }

    fn read_raw_text(html: &str, start: usize, tag: &str) -> (String, usize) {
        let needle = format!("</{tag}");
        let at = find_ci(html, start, &needle);
        let Some(at) = at else {
            return (html[start..].to_string(), html.len());
        };
        let text = html[start..at].to_string();
        match html[at + needle.len()..].find('>') {
            Some(offset) => (text, at + needle.len() + offset + 1),
            None => (text, html.len()),
        }
    }

    fn find_matching_close(html: &str, start: usize, tag: &str) -> Option<usize> {
        let open = format!("<{tag}");
        let close = format!("</{tag}");
        let mut depth = 1usize;
        let mut i = start;
        loop {
            let next_open = find_ci(html, i, &open);
            let next_close = find_ci(html, i, &close);
            let next_close = next_close?;
            if let Some(next_open) = next_open {
                if next_open < next_close {
                    let after = html[next_open + open.len()..].chars().next();
                    if matches!(after, Some(ch) if ch.is_ascii_alphanumeric() || ch == ':' || ch == '-') {
                        i = next_open + open.len();
                        continue;
                    }
                    let Some(gt_offset) = html[next_open..].find('>') else {
                        return None;
                    };
                    let gt = next_open + gt_offset;
                    if !html[next_open..=gt].trim_end().ends_with("/>") {
                        depth += 1;
                    }
                    i = gt + 1;
                    continue;
                }
            }
            let after = html[next_close + close.len()..].chars().next();
            if matches!(after, Some(ch) if ch.is_ascii_alphanumeric() || ch == ':' || ch == '-') {
                i = next_close + close.len();
                continue;
            }
            let gt_offset = html[next_close..].find('>')?;
            let gt = next_close + gt_offset;
            depth -= 1;
            if depth == 0 {
                return Some(gt + 1);
            }
            i = gt + 1;
        }
    }

    fn close_through(stack: &mut Vec<usize>, arena: &Arena, targets: &[&str], boundaries: &[&str]) {
        for index in (1..stack.len()).rev() {
            let name = arena.nodes[stack[index]].tag.as_str();
            if targets.contains(&name) {
                stack.truncate(index);
                return;
            }
            if boundaries.contains(&name) {
                return;
            }
        }
    }

    fn is_p_closer(tag: &str) -> bool {
        matches!(
            tag,
            "address"
                | "article"
                | "aside"
                | "blockquote"
                | "div"
                | "dl"
                | "fieldset"
                | "figcaption"
                | "figure"
                | "footer"
                | "form"
                | "h1"
                | "h2"
                | "h3"
                | "h4"
                | "h5"
                | "h6"
                | "header"
                | "hr"
                | "main"
                | "nav"
                | "ol"
                | "p"
                | "pre"
                | "section"
                | "table"
                | "ul"
        )
    }

    fn is_block_boundary(tag: &str) -> bool {
        matches!(
            tag,
            "body"
                | "div"
                | "section"
                | "article"
                | "blockquote"
                | "table"
                | "ul"
                | "ol"
                | "dl"
                | "p"
        )
    }

    fn close_implicit(stack: &mut Vec<usize>, arena: &Arena, tag: &str) {
        if is_p_closer(tag) {
            for index in (1..stack.len()).rev() {
                let name = arena.nodes[stack[index]].tag.as_str();
                if name == "p" {
                    stack.truncate(index);
                    break;
                }
                if is_block_boundary(name) {
                    break;
                }
            }
        }
        if tag == "li" {
            close_through(stack, arena, &["li"], &["ul", "ol", "menu"]);
        }
        if tag == "dt" || tag == "dd" {
            close_through(stack, arena, &["dt", "dd"], &["dl"]);
        }
        if tag == "tr" {
            close_through(stack, arena, &["tr"], &["table", "tbody", "thead", "tfoot"]);
        }
        if tag == "td" || tag == "th" {
            close_through(
                stack,
                arena,
                &["td", "th"],
                &["tr", "table", "tbody", "thead", "tfoot"],
            );
        }
        if tag == "option" {
            while stack.len() > 1 && arena.nodes[*stack.last().unwrap()].tag == "option" {
                stack.pop();
            }
        }
    }

    fn unwrap_cdata(text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut i = 0usize;
        while let Some(rel) = text[i..].find("<![CDATA[") {
            let start = i + rel;
            out.push_str(&text[i..start]);
            let body_start = start + "<![CDATA[".len();
            if let Some(rel_end) = text[body_start..].find("]]>") {
                let end = body_start + rel_end;
                out.push_str(&text[body_start..end]);
                i = end + 3;
            } else {
                out.push_str(&text[body_start..]);
                i = text.len();
                break;
            }
        }
        if i < text.len() {
            out.push_str(&text[i..]);
        }
        out
    }

    /// Mirrors `mediaMatches(media)` with the default empty environment used by
    /// chapter parsing: only `print` / `speech` selectors can reject a sheet.
    fn media_matches_default(media: Option<&str>) -> bool {
        let text = media.unwrap_or("").trim().to_ascii_lowercase();
        if text.is_empty() {
            return true;
        }
        let clauses: Vec<&str> = text
            .split(',')
            .map(|part| part.trim())
            .filter(|part| !part.is_empty())
            .collect();
        if clauses.is_empty() {
            return true;
        }
        clauses.into_iter().any(|clause| {
            let mut body = clause;
            let negated = body.starts_with("not ") || body.starts_with("not\t");
            if negated {
                body = body[3..].trim_start();
            }
            let words: Vec<&str> = body.split_whitespace().collect();
            let has_screen = words.iter().any(|word| *word == "screen" || *word == "all");
            let only_print = words.iter().any(|word| *word == "print") && !has_screen;
            let only_speech = words.iter().any(|word| *word == "speech")
                && !words.iter().any(|word| *word == "screen" || *word == "all" || *word == "print");
            if only_print || only_speech {
                return negated;
            }
            true
        })
    }

    fn decode_entities(text: &str) -> String {
        if !text.contains('&') {
            return text.to_string();
        }
        let mut out = String::with_capacity(text.len());
        let mut i = 0usize;
        while let Some(rel) = text[i..].find('&') {
            let start = i + rel;
            out.push_str(&text[i..start]);
            let Some(rel_end) = text[start + 1..].find(';') else {
                out.push_str(&text[start..]);
                return out;
            };
            let end = start + 1 + rel_end;
            let name = &text[start + 1..end];
            let replacement = if let Some(rest) = name.strip_prefix('#') {
                let code = if let Some(hex) = rest.strip_prefix('x').or_else(|| rest.strip_prefix('X')) {
                    if !hex.is_empty() && hex.chars().all(|ch| ch.is_ascii_hexdigit()) {
                        u32::from_str_radix(hex, 16).ok()
                    } else {
                        None
                    }
                } else if !rest.is_empty() && rest.chars().all(|ch| ch.is_ascii_digit()) {
                    rest.parse::<u32>().ok()
                } else {
                    None
                };
                match code.and_then(char::from_u32) {
                    Some(ch) if code_ok(ch) => Some(ch.to_string()),
                    _ => None,
                }
            } else if !name.is_empty() && name.chars().all(|ch| ch.is_ascii_alphabetic()) {
                NAMED_ENTITIES
                    .iter()
                    .find(|(key, _)| *key == name)
                    .map(|(_, value)| (*value).to_string())
            } else {
                None
            };
            match replacement {
                Some(value) => {
                    out.push_str(&value);
                    i = end + 1;
                }
                None => {
                    out.push_str(&text[start..=end]);
                    i = end + 1;
                }
            }
        }
        if i < text.len() {
            out.push_str(&text[i..]);
        }
        out
    }

    fn code_ok(ch: char) -> bool {
        let code = ch as u32;
        code > 0 && code <= 0x10ffff
    }

    pub(super) struct RawBlock {
        pub tag: String,
        pub attrs: Vec<(String, String)>,
        pub text: String,
    }

    /// Uses the existing HTML DOM parser and extracts flat block text only when
    /// the chapter consists solely of leaf p/h1-h6 blocks (no inline markup,
    /// images, tables or wrappers). Returns None for anything richer.
    fn flat_blocks_fast(input: &str) -> Option<Vec<RawBlock>> {
        let html = input.strip_prefix('\u{feff}').unwrap_or(input);
        let bytes = html.as_bytes();
        let mut blocks = Vec::new();
        let mut i = 0usize;
        while i < html.len() {
            i = skip_html_space(html, i);
            if i >= html.len() {
                break;
            }
            if bytes[i] != b'<' {
                return None;
            }
            if html[i..].starts_with("<!--") {
                i = html[i + 4..].find("-->").map(|rel| i + 4 + rel + 3)?;
                continue;
            }
            if html[i..].starts_with("<![CDATA[") {
                return None;
            }
            if html[i..].starts_with("<!") {
                i = html[i + 2..].find('>').map(|rel| i + 2 + rel + 1)?;
                continue;
            }
            if html[i..].starts_with("<?") {
                i = html[i + 2..].find("?>").map(|rel| i + 2 + rel + 2)?;
                continue;
            }
            if bytes.get(i + 1) == Some(&b'/') {
                let close_end = html[i + 2..].find('>').map(|rel| i + 2 + rel + 1)?;
                i = close_end;
                continue;
            }
            // Fast path for the common `<p>text</p>` / heading block
            // without attributes: avoids the generic tag/attribute parser
            // allocations entirely.
            if bytes[i + 1].is_ascii_alphabetic() {
                let name_start = i + 1;
                let mut name_end = name_start;
                while name_end < bytes.len() {
                    let byte = bytes[name_end];
                    if byte.is_ascii_alphanumeric() || byte == b':' || byte == b'_' || byte == b'-' {
                        name_end += 1;
                    } else {
                        break;
                    }
                }
                let raw_tag = &html[name_start..name_end];
                let fast_tag = if raw_tag.eq_ignore_ascii_case("p") {
                    Some(("p", "</p"))
                } else if raw_tag.eq_ignore_ascii_case("h1") {
                    Some(("h1", "</h1"))
                } else if raw_tag.eq_ignore_ascii_case("h2") {
                    Some(("h2", "</h2"))
                } else if raw_tag.eq_ignore_ascii_case("h3") {
                    Some(("h3", "</h3"))
                } else if raw_tag.eq_ignore_ascii_case("h4") {
                    Some(("h4", "</h4"))
                } else if raw_tag.eq_ignore_ascii_case("h5") {
                    Some(("h5", "</h5"))
                } else if raw_tag.eq_ignore_ascii_case("h6") {
                    Some(("h6", "</h6"))
                } else {
                    None
                };
                if let Some((tag_name, close)) = fast_tag {
                    if bytes.get(name_end) == Some(&b'>') {
                        let inner_start = name_end + 1;
                        let close_at = match html[inner_start..].find(close) {
                            Some(rel) => inner_start + rel,
                            None => return None,
                        };
                        let inner = &html[inner_start..close_at];
                        if inner.contains('<') {
                            return None;
                        }
                        let after = close_at + close.len();
                        let gt = match html.as_bytes().get(after) {
                            Some(b'>') => after,
                            Some(byte) if byte.is_ascii_whitespace() => {
                                match html[after..].find('>') {
                                    Some(rel) => after + rel,
                                    None => return None,
                                }
                            }
                            _ => return None,
                        };
                        let text = if inner.contains('&') {
                            decode_entities(inner)
                        } else {
                            inner.to_string()
                        };
                        blocks.push(RawBlock {
                            tag: tag_name.to_string(),
                            attrs: Vec::new(),
                            text,
                        });
                        i = gt + 1;
                        continue;
                    }
                }
            }
            let (tag, name_len) = read_tag_name(html, i + 1)?;
            let parsed = read_tag(html, i + 1 + name_len)?;
            i = parsed.end;
            if tag == "style" || tag == "script" || tag == "title" || tag == "textarea" {
                let (_, end) = read_raw_text(html, i, &tag);
                i = end;
                continue;
            }
            if tag == "link" || is_void(&tag) {
                continue;
            }
            if is_skipped(&tag) {
                i = find_matching_close(html, i, &tag)?;
                continue;
            }
            if !matches!(tag.as_str(), "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6") {
                return None;
            }
            if parsed.self_closing {
                return None;
            }
            for (name, _) in &parsed.attrs {
                if !matches!(name.as_str(), "id" | "name" | "class") {
                    return None;
                }
            }
            let close = format!("</{tag}");
            let close_at = find_ci(html, i, &close)?;
            let inner = &html[i..close_at];
            if inner.contains('<') {
                return None;
            }
            let after_name = html[close_at + close.len()..].chars().next()?;
            if !after_name.is_whitespace() && after_name != '>' {
                return None;
            }
            let gt = html[close_at..].find('>').map(|rel| close_at + rel)?;
            let text = decode_entities(inner);
            blocks.push(RawBlock {
                tag,
                attrs: parsed.attrs,
                text,
            });
            i = gt + 1;
        }
        if blocks.is_empty() {
            None
        } else {
            Some(blocks)
        }
    }

    pub(super) fn flat_blocks(html: &str) -> Option<Vec<RawBlock>> {
        if let Some(fast) = flat_blocks_fast(html) {
            return Some(fast);
        }
        let parsed = parse_html(html);
        let arena = &parsed.arena;
        let mut blocks = Vec::new();
        fn walk(arena: &Arena, id: usize, blocks: &mut Vec<RawBlock>) -> bool {
            let node = &arena.nodes[id];
            if node.is_text {
                return node.text.trim().is_empty();
            }
            if node.tag == "#document" {
                for child in &node.children {
                    if !walk(arena, *child, blocks) {
                        return false;
                    }
                }
                return true;
            }
            if !matches!(
                node.tag.as_str(),
                "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
            ) {
                return false;
            }
            for (name, _) in &node.attrs {
                if !matches!(name.as_str(), "id" | "name" | "class") {
                    return false;
                }
            }
            let mut text = String::new();
            for child in &node.children {
                let child_node = &arena.nodes[*child];
                if !child_node.is_text {
                    return false;
                }
                text.push_str(&child_node.text);
            }
            blocks.push(RawBlock {
                tag: node.tag.clone(),
                attrs: node.attrs.clone(),
                text,
            });
            true
        }
        for child in &arena.nodes[parsed.root].children {
            if !walk(arena, *child, &mut blocks) {
                return None;
            }
        }
        if blocks.is_empty() {
            return None;
        }
        Some(blocks)
    }

    pub(super) fn parse_html(input: &str) -> Parsed {
        let html = input.strip_prefix('\u{feff}').unwrap_or(input);
        let mut arena = Arena {
            nodes: Vec::new(),
            sheets: Vec::new(),
            has_anchors: false,
        };
        arena.nodes.push(ArenaNode {
            is_text: false,
            tag: "#document".to_string(),
            attrs: Vec::new(),
            text: String::new(),
            children: Vec::new(),
            parent: None,
        });
        let mut stack = vec![0usize];
        let mut i = 0usize;
        let mut node_count = 0usize;
        let bytes = html.as_bytes();

        while i < html.len() {
            if bytes[i] != b'<' {
                let end = match html[i..].find('<') {
                    Some(rel) => i + rel,
                    None => html.len(),
                };
                let slice = html[i..end].to_string();
                append_text(&mut arena, &stack, &slice, true);
                i = end;
                continue;
            }
            if html[i..].starts_with("<!--") {
                i = match html[i + 4..].find("-->") {
                    Some(rel) => i + 4 + rel + 3,
                    None => html.len(),
                };
                continue;
            }
            if html[i..].starts_with("<![CDATA[") {
                match html[i + 9..].find("]]>") {
                    Some(rel) => {
                        let stop = i + 9 + rel;
                        let slice = html[i + 9..stop].to_string();
                        append_text(&mut arena, &stack, &slice, false);
                        i = stop + 3;
                    }
                    None => {
                        let slice = html[i + 9..].to_string();
                        append_text(&mut arena, &stack, &slice, false);
                        i = html.len();
                    }
                }
                continue;
            }
            if html[i..].starts_with("<!") {
                i = match html[i + 2..].find('>') {
                    Some(rel) => i + 2 + rel + 1,
                    None => html.len(),
                };
                continue;
            }
            if html[i..].starts_with("<?") {
                i = match html[i + 2..].find("?>") {
                    Some(rel) => i + 2 + rel + 2,
                    None => html.len(),
                };
                continue;
            }
            if bytes.get(i + 1) == Some(&b'/') {
                let (tag, _) = read_tag_name(html, i + 2)
                    .unwrap_or_else(|| (String::new(), 0));
                i = match html[i + 2..].find('>') {
                    Some(rel) => i + 2 + rel + 1,
                    None => html.len(),
                };
                if tag.is_empty() {
                    continue;
                }
                for index in (1..stack.len()).rev() {
                    if arena.nodes[stack[index]].tag == tag {
                        stack.truncate(index);
                        break;
                    }
                }
                continue;
            }
            let Some((tag, name_len)) = read_tag_name(html, i + 1) else {
                append_text(&mut arena, &stack, "<", true);
                i += 1;
                continue;
            };
            let Some(parsed) = read_tag(html, i + 1 + name_len) else {
                append_text(&mut arena, &stack, "<", true);
                i += 1;
                continue;
            };
            i = parsed.end;

            if tag == "style" {
                let (raw, end) = read_raw_text(html, i, "style");
                i = end;
                let media = parsed
                    .attrs
                    .iter()
                    .find(|(name, _)| name == "media")
                    .map(|(_, value)| value.as_str());
                if media_matches_default(media) {
                    arena.sheets.push(unwrap_cdata(&raw));
                }
                continue;
            }
            if tag == "link" {
                continue;
            }
            if is_raw_text(&tag) {
                let (raw, end) = read_raw_text(html, i, &tag);
                i = end;
                if tag == "textarea"
                    && arena.nodes[*stack.last().unwrap()].tag != "head"
                {
                    append_text(&mut arena, &stack, &raw, true);
                }
                continue;
            }
            if is_skipped(&tag) {
                if parsed.self_closing || is_void(&tag) {
                    continue;
                }
                if let Some(end) = find_matching_close(html, i, &tag) {
                    i = end;
                }
                continue;
            }

            if !parsed.self_closing {
                close_implicit(&mut stack, &arena, &tag);
            }
            append_element(
                &mut arena,
                &mut stack,
                &tag,
                parsed.attrs,
                parsed.self_closing,
                &mut node_count,
            );
        }

        Parsed { arena, root: 0 }
    }

}

mod flatflow;
mod measure;
mod richflow;
