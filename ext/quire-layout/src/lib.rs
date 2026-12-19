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
    registry.register::<TextMetricsBridge>();
}

/// Captures the platform text measurer for synchronous native flow layout.
#[component]
pub fn TextMetricsBridge() -> impl IntoElement {
    let measurer = nsh_core::element::text_measurer();
    flatflow::set_platform_measurer(move |font: &str, text: &str| measurer(font, text).0);
    view()
}

/// Public Rust API for the reader UI crate: parse/split/layout/query one chapter.
pub mod api {
    use super::{flatflow, richflow, split};

    /// Runs the native flat/rich layout pipeline for chapter HTML.
    pub fn layout_html(html: &str, options_json: &str) -> String {
        flatflow::layout_html(html, options_json)
    }

    /// Splits chapter HTML into a native plan and returns its metadata JSON.
    pub fn split_chapter(html: &str) -> Result<serde_json::Value, String> {
        split::split_chapter(html)
    }

    /// Layout of one segment of a native split plan.
    pub fn layout_segment(plan_id: u32, index: u32, options_json: &str) -> String {
        split::with_segment_html(plan_id, index, |html| {
            flatflow::layout_html(html, options_json)
        })
        .unwrap_or_default()
    }

    /// Copies one segment's HTML out of a split plan.
    pub fn segment_html(plan_id: u32, index: u32) -> String {
        split::with_segment_html(plan_id, index, |html| html.to_string()).unwrap_or_default()
    }

    /// Image sources referenced by chapter HTML.
    pub fn image_sources(html: &str) -> String {
        richflow::image_sources(html)
    }

    /// Image sources referenced by a split-plan segment.
    pub fn segment_image_sources(plan_id: u32, index: u32) -> String {
        split::with_segment_html(plan_id, index, |html| richflow::image_sources(html))
            .unwrap_or_else(|| "[]".to_string())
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
    /// Splits chapter HTML into bounded independent segment documents.
    pub fn split_chapter(html: String) -> Result<String, String> {
        let result = split::split_chapter(&html)?;
        serde_json::to_string(&result).map_err(|error| error.to_string())
    }

    /// Serializes one already-split segment and releases it from the plan.
    pub fn take_segment(plan_id: u32, index: u32) -> String {
        split::take_segment(plan_id, index)
    }

    /// Small stable FNV-1a fingerprint of a chapter's UTF-16 text.
    pub fn content_key(text: String) -> String {
        split::content_key(&text)
    }

    /// Parses, measures, lays out and paginates a flat chapter in one call.
    pub fn flat_flow_layout(html: String, options_json: String) -> String {
        flatflow::layout_html(&html, &options_json)
    }

    /// Runs the self-measured flat pipeline for a segment in a split plan.
    pub fn flat_flow_layout_segment(
        plan_id: u32,
        index: u32,
        options_json: String,
    ) -> String {
        split::with_segment_html(plan_id, index, |html| {
            flatflow::layout_html(html, &options_json)
        })
        .unwrap_or_default()
    }

    /// Returns the image sources referenced by a chapter's markup.
    pub fn flat_flow_images(html: String) -> String {
        richflow::image_sources(&html)
    }

    /// Returns the image sources referenced by a split-plan segment.
    pub fn flat_flow_images_segment(plan_id: u32, index: u32) -> String {
        split::with_segment_html(plan_id, index, |html| richflow::image_sources(html))
            .unwrap_or_default()
    }

    /// Extracts searchable plain text and paragraph block spans natively.
    pub fn extract_search_text(html: String, format: String, title: String) -> String {
        richflow::extract_search_text(&html, &format, &title)
    }

    /// Extracts searchable plain text from one split-plan segment.
    pub fn extract_search_text_segment(
        plan_id: u32,
        index: u32,
        format: String,
        title: String,
    ) -> String {
        split::with_segment_html(plan_id, index, |html| {
            richflow::extract_search_text(html, &format, &title)
        })
        .unwrap_or_default()
    }
}

mod split {
    use std::collections::{HashMap, VecDeque};
    use std::sync::{Mutex, OnceLock};

    use serde_json::{Value, json};

    const MAX_SEGMENT_WEIGHT: usize = 3200;
    const ELEMENT_WEIGHT: usize = 100;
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

    #[derive(Clone)]
    struct PlanNode {
        chars: usize,
        kind: PlanNodeKind,
    }

    #[derive(Clone)]
    enum PlanNodeKind {
        /// Shared reference into the parsed arena; never cloned for normal blocks.
        Arena(usize),
        /// A slice of an oversized text node.
        Piece(String),
        /// A cloned wrapper shell (the elements cut by the segmenter).
        Shell {
            tag: String,
            attrs: Vec<(String, String)>,
            children: Vec<PlanNode>,
        },
    }

    #[derive(Clone, Copy)]
    struct NodeMeta {
        weight: usize,
        chars: usize,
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

    enum StoredPlan {
        Tree {
            arena: Arena,
            segments: Vec<Option<PlanNode>>,
        },
        Flat {
            segments: Vec<Option<String>>,
        },
    }

    struct PlanStore {
        next_id: u32,
        order: VecDeque<u32>,
        plans: HashMap<u32, StoredPlan>,
    }

    static PLAN_STORE: OnceLock<Mutex<PlanStore>> = OnceLock::new();

    fn plan_store() -> &'static Mutex<PlanStore> {
        PLAN_STORE.get_or_init(|| {
            Mutex::new(PlanStore {
                next_id: 1,
                order: VecDeque::new(),
                plans: HashMap::new(),
            })
        })
    }

    fn insert_plan(plan: StoredPlan) -> Result<u32, String> {
        let mut store = plan_store()
            .lock()
            .map_err(|_| "layout plan lock poisoned".to_string())?;
        while store.plans.len() >= 48 {
            let Some(oldest) = store.order.pop_front() else {
                break;
            };
            store.plans.remove(&oldest);
        }
        let id = store.next_id;
        store.next_id = store.next_id.wrapping_add(1).max(1);
        store.order.push_back(id);
        store.plans.insert(id, plan);
        Ok(id)
    }

    fn store_plan(arena: Arena, segments: Vec<PlanNode>) -> Result<u32, String> {
        insert_plan(StoredPlan::Tree {
            arena,
            segments: segments.into_iter().map(Some).collect(),
        })
    }

    fn store_flat_plan(segments: Vec<String>) -> Result<u32, String> {
        insert_plan(StoredPlan::Flat {
            segments: segments.into_iter().map(Some).collect(),
        })
    }

    pub fn take_segment(plan_id: u32, index: u32) -> String {
        let Ok(mut store) = plan_store().lock() else {
            return String::new();
        };
        let Some(plan) = store.plans.get_mut(&plan_id) else {
            return String::new();
        };
        match plan {
            StoredPlan::Tree { segments, .. } => {
                let Some(slot) = segments.get_mut(index as usize) else {
                    return String::new();
                };
                let Some(segment) = slot.take() else {
                    return String::new();
                };
                let Some(plan) = store.plans.get(&plan_id) else {
                    return String::new();
                };
                let StoredPlan::Tree { arena, .. } = plan else {
                    return String::new();
                };
                let mut out = String::new();
                serialize_node(arena, &segment, &mut out);
                out
            }
            StoredPlan::Flat { segments } => segments
                .get_mut(index as usize)
                .and_then(Option::take)
                .unwrap_or_default(),
        }
    }

    pub fn with_segment_html<R>(
        plan_id: u32,
        index: u32,
        f: impl FnOnce(&str) -> R,
    ) -> Option<R> {
        let store = plan_store().lock().ok()?;
        let plan = store.plans.get(&plan_id)?;
        match plan {
            StoredPlan::Flat { segments } => {
                let html = segments.get(index as usize)?.as_deref()?;
                Some(f(html))
            }
            StoredPlan::Tree { arena, segments } => {
                let segment = segments.get(index as usize)?.as_ref()?;
                let mut out = String::new();
                serialize_node(arena, segment, &mut out);
                Some(f(&out))
            }
        }
    }

    fn arena_node(id: usize, arena: &Arena, out: &mut String) {
        let node = &arena.nodes[id];
        if node.is_text {
            escape_html_into(&node.text, out);
            return;
        }
        if node.tag == "#document" {
            for child in &node.children {
                arena_node(*child, arena, out);
            }
            return;
        }
        out.push('<');
        out.push_str(&node.tag);
        for (name, value) in &node.attrs {
            out.push(' ');
            out.push_str(name);
            out.push_str("=\"");
            escape_attr_into(value, out);
            out.push('"');
        }
        out.push('>');
        if is_void(&node.tag) {
            return;
        }
        for child in &node.children {
            arena_node(*child, arena, out);
        }
        out.push_str("</");
        out.push_str(&node.tag);
        out.push('>');
    }

    fn shell_from_arena(arena: &Arena, id: usize) -> PlanNode {
        let node = &arena.nodes[id];
        if node.is_text {
            let chars = utf16_len(&node.text);
            return PlanNode {
                chars,
                kind: PlanNodeKind::Piece(node.text.clone()),
            };
        }
        PlanNode {
            chars: 0,
            kind: PlanNodeKind::Shell {
                tag: node.tag.clone(),
                attrs: node.attrs.clone(),
                children: Vec::new(),
            },
        }
    }

    fn serialize_node(arena: &Arena, node: &PlanNode, out: &mut String) {
        match &node.kind {
            PlanNodeKind::Arena(id) => arena_node(*id, arena, out),
            PlanNodeKind::Piece(text) => escape_html_into(text, out),
            PlanNodeKind::Shell { tag, attrs, children } => {
                if tag == "#document" {
                    for child in children {
                        serialize_node(arena, child, out);
                    }
                    return;
                }
                out.push('<');
                out.push_str(tag);
                for (name, value) in attrs {
                    out.push(' ');
                    out.push_str(name);
                    out.push_str("=\"");
                    escape_attr_into(value, out);
                    out.push('"');
                }
                out.push('>');
                if is_void(tag) {
                    return;
                }
                for child in children {
                    serialize_node(arena, child, out);
                }
                out.push_str("</");
                out.push_str(tag);
                out.push('>');
            }
        }
    }

    fn scan_arena(
        arena: &Arena,
        id: usize,
        segment: usize,
        anchors: &mut HashMap<String, usize>,
        anchor_order: &mut Vec<(String, usize)>,
    ) {
        let node = &arena.nodes[id];
        if node.is_text {
            return;
        }
        scan_attrs(&node.attrs, segment, anchors, anchor_order);
        for child in &node.children {
            scan_arena(arena, *child, segment, anchors, anchor_order);
        }
    }

    fn scan_node(
        arena: &Arena,
        node: &PlanNode,
        segment: usize,
        anchors: &mut HashMap<String, usize>,
        anchor_order: &mut Vec<(String, usize)>,
    ) {
        match &node.kind {
            PlanNodeKind::Arena(id) => scan_arena(arena, *id, segment, anchors, anchor_order),
            PlanNodeKind::Piece(_) => {}
            PlanNodeKind::Shell { attrs, children, .. } => {
                scan_attrs(attrs, segment, anchors, anchor_order);
                for child in children {
                    scan_node(arena, child, segment, anchors, anchor_order);
                }
            }
        }
    }

    fn scan_attrs(
        attrs: &[(String, String)],
        segment: usize,
        anchors: &mut HashMap<String, usize>,
        anchor_order: &mut Vec<(String, usize)>,
    ) {
        if let Some(anchor) = attrs
            .iter()
            .find(|(name, _)| name == "id" || name == "name")
            .map(|(_, value)| value)
            .filter(|value| !value.is_empty())
        {
            if !anchors.contains_key(anchor) {
                anchors.insert(anchor.clone(), segment);
                anchor_order.push((anchor.clone(), segment));
            }
        }
    }

    fn utf16_len(text: &str) -> usize {
        if text.is_ascii() {
            return text.len();
        }
        // Every UTF-8 lead byte is one UTF-16 code unit, except a 4-byte
        // sequence (a supplementary code point), which is a surrogate pair.
        let mut units = 0usize;
        for &byte in text.as_bytes() {
            if byte & 0xc0 != 0x80 {
                units += if byte >= 0xf0 { 2 } else { 1 };
            }
        }
        units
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

    fn split_utf16_pieces(text: &str, size: usize) -> Vec<String> {
        let total = utf16_len(text);
        if total <= size {
            return vec![text.to_string()];
        }
        let mut pieces = Vec::new();
        let mut current = String::new();
        let mut current_units = 0usize;
        for ch in text.chars() {
            let units = ch.len_utf16();
            if current_units > 0 && current_units + units > size {
                pieces.push(std::mem::take(&mut current));
                current_units = 0;
            }
            if units > size && current_units == 0 {
                // Keep a surrogate pair intact if a caller asks for a tiny slice.
                current.push(ch);
                pieces.push(std::mem::take(&mut current));
                current_units = 0;
                continue;
            }
            current.push(ch);
            current_units += units;
        }
        if !current.is_empty() {
            pieces.push(current);
        }
        pieces
    }

    fn node_meta(arena: &Arena, id: usize, cache: &mut [Option<NodeMeta>]) -> NodeMeta {
        if let Some(meta) = cache[id] {
            return meta;
        }
        let node = &arena.nodes[id];
        let meta = if node.is_text {
            let chars = utf16_len(&node.text);
            NodeMeta {
                weight: chars,
                chars,
            }
        } else {
            let mut weight = ELEMENT_WEIGHT;
            let mut chars = 0usize;
            for child in &node.children {
                let child_meta = node_meta(arena, *child, cache);
                weight += child_meta.weight;
                chars += child_meta.chars;
            }
            NodeMeta { weight, chars }
        };
        cache[id] = Some(meta);
        meta
    }

    fn split_text_node(text: &str, budget: usize) -> Vec<PlanNode> {
        let size = budget.max(200);
        split_utf16_pieces(text, size)
            .into_iter()
            .map(|piece| {
                let chars = utf16_len(&piece);
                PlanNode {
                    chars,
                    kind: PlanNodeKind::Piece(piece),
                }
            })
            .collect()
    }

    fn split_node(
        arena: &Arena,
        id: usize,
        budget: usize,
        cache: &mut [Option<NodeMeta>],
    ) -> Vec<PlanNode> {
        let node = &arena.nodes[id];
        if node.is_text {
            return split_text_node(&node.text, budget);
        }
        let meta = node_meta(arena, id, cache);
        if meta.weight <= budget {
            return vec![PlanNode {
                chars: meta.chars,
                kind: PlanNodeKind::Arena(id),
            }];
        }
        if node.children.is_empty() {
            return vec![shell_from_arena(arena, id)];
        }

        let inner_budget = budget.saturating_sub(ELEMENT_WEIGHT).max(ELEMENT_WEIGHT + 100);
        let mut groups: Vec<Vec<PlanNode>> = Vec::new();
        let mut current: Vec<PlanNode> = Vec::new();
        let mut current_weight = 0usize;
        let flush = |groups: &mut Vec<Vec<PlanNode>>,
                     current: &mut Vec<PlanNode>,
                     current_weight: &mut usize| {
            if !current.is_empty() {
                groups.push(std::mem::take(current));
                *current_weight = 0;
            }
        };

        for child in &node.children {
            let child_meta = node_meta(arena, *child, cache);
            if child_meta.weight <= inner_budget {
                if !current.is_empty() && current_weight + child_meta.weight > inner_budget {
                    flush(&mut groups, &mut current, &mut current_weight);
                }
                current.push(PlanNode {
                    chars: child_meta.chars,
                    kind: PlanNodeKind::Arena(*child),
                });
                current_weight += child_meta.weight;
                continue;
            }
            flush(&mut groups, &mut current, &mut current_weight);
            for piece in split_node(arena, *child, inner_budget, cache) {
                groups.push(vec![piece]);
            }
        }
        flush(&mut groups, &mut current, &mut current_weight);
        if groups.is_empty() {
            groups.push(Vec::new());
        }
        groups
            .into_iter()
            .map(|children| {
                let chars = children.iter().map(|child| child.chars).sum();
                PlanNode {
                    chars,
                    kind: PlanNodeKind::Shell {
                        tag: node.tag.clone(),
                        attrs: node.attrs.clone(),
                        children,
                    },
                }
            })
            .collect()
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

    fn escape_html_into(text: &str, out: &mut String) {
        for ch in text.chars() {
            match ch {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                _ => out.push(ch),
            }
        }
    }

    fn escape_attr_into(text: &str, out: &mut String) {
        for ch in text.chars() {
            match ch {
                '&' => out.push_str("&amp;"),
                '<' => out.push_str("&lt;"),
                '>' => out.push_str("&gt;"),
                '"' => out.push_str("&quot;"),
                '\'' => out.push_str("&#39;"),
                _ => out.push(ch),
            }
        }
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

    fn find_tag<'a>(arena: &'a Arena, id: usize, tag: &str) -> Option<usize> {
        let node = &arena.nodes[id];
        if node.is_text {
            return None;
        }
        if node.tag == tag {
            return Some(id);
        }
        for child in &node.children {
            if arena.nodes[*child].is_text {
                continue;
            }
            if let Some(found) = find_tag(arena, *child, tag) {
                return Some(found);
            }
        }
        None
    }

    pub fn content_key(text: &str) -> String {
        let bytes = text.as_bytes();
        let len = bytes.len();
        let mut hash = 0xcbf29ce484222325u64;
        let mut i = 0usize;
        let mut chunks = bytes.chunks_exact(32);
        for chunk in &mut chunks {
            let w0 = u64::from_le_bytes([
                chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
            ]);
            let w1 = u64::from_le_bytes([
                chunk[8], chunk[9], chunk[10], chunk[11], chunk[12], chunk[13], chunk[14], chunk[15],
            ]);
            let w2 = u64::from_le_bytes([
                chunk[16], chunk[17], chunk[18], chunk[19], chunk[20], chunk[21], chunk[22], chunk[23],
            ]);
            let w3 = u64::from_le_bytes([
                chunk[24], chunk[25], chunk[26], chunk[27], chunk[28], chunk[29], chunk[30], chunk[31],
            ]);
            let mixed = w0.wrapping_mul(0x9e3779b97f4a7c15)
                ^ w1.rotate_left(13)
                ^ w2.wrapping_mul(0xbf58476d1ce4e5b9)
                ^ w3.rotate_left(29);
            hash ^= mixed;
            hash = hash.wrapping_mul(0x100000001b3);
            i += 32;
        }
        let rest = &bytes[i..];
        let mut j = 0usize;
        while j + 8 <= rest.len() {
            let word = u64::from_le_bytes([
                rest[j], rest[j + 1], rest[j + 2], rest[j + 3],
                rest[j + 4], rest[j + 5], rest[j + 6], rest[j + 7],
            ]);
            hash ^= word;
            hash = hash.wrapping_mul(0x100000001b3);
            j += 8;
        }
        while j < rest.len() {
            hash ^= rest[j] as u64;
            hash = hash.wrapping_mul(0x100000001b3);
            j += 1;
        }
        format!("{:x}-{:x}", len, hash)
    }

    pub fn split_chapter(html: &str) -> Result<Value, String> {
        if let Some(result) = split_chapter_flat(html) {
            return Ok(result);
        }
        split_chapter_full(html)
    }

    const FLAT_INNER_BUDGET: usize = MAX_SEGMENT_WEIGHT - ELEMENT_WEIGHT;

    struct FlatBlock {
        start: usize,
        end: usize,
        weight: usize,
        chars: usize,
        anchors: Vec<String>,
    }

    fn tag_name_end(html: &str, start: usize) -> usize {
        let bytes = html.as_bytes();
        let mut i = start;
        while i < bytes.len() {
            let byte = bytes[i];
            if byte.is_ascii_alphanumeric() || byte == b':' || byte == b'_' || byte == b'-' {
                i += 1;
            } else {
                break;
            }
        }
        i
    }

    fn scan_tag_end(html: &str, start: usize) -> Option<(usize, bool)> {
        let bytes = html.as_bytes();
        let mut i = start;
        let mut quote = 0u8;
        let mut last_non_space = 0u8;
        while i < bytes.len() {
            let byte = bytes[i];
            if quote != 0 {
                if byte == quote {
                    quote = 0;
                }
                i += 1;
                continue;
            }
            match byte {
                b'"' | b'\'' => {
                    quote = byte;
                    last_non_space = byte;
                }
                b'>' => return Some((i + 1, last_non_space == b'/')),
                _ => {
                    if !byte.is_ascii_whitespace() {
                        last_non_space = byte;
                    }
                }
            }
            i += 1;
        }
        None
    }

    fn eq_tag(name: &str, expected: &str) -> bool {
        name.eq_ignore_ascii_case(expected)
    }

    fn is_flat_block_tag(name: &str) -> bool {
        const TAGS: &[&str] = &[
            "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "section", "article",
            "blockquote", "pre", "figure", "figcaption", "dl", "dt", "dd", "ul", "ol",
            "li", "table", "header", "footer", "nav", "aside", "main", "form", "fieldset",
        ];
        TAGS.iter().any(|tag| eq_tag(name, tag))
    }

    fn is_flat_wrapper_tag(name: &str) -> bool {
        eq_tag(name, "html")
            || eq_tag(name, "head")
            || eq_tag(name, "body")
            || eq_tag(name, "thead")
            || eq_tag(name, "tbody")
            || eq_tag(name, "tfoot")
            || eq_tag(name, "tr")
    }

    fn contains_ci_text(haystack: &str, needle: &str) -> bool {
        let hay = haystack.as_bytes();
        let needle = needle.as_bytes();
        if needle.is_empty() || hay.len() < needle.len() {
            return false;
        }
        for start in 0..=hay.len() - needle.len() {
            let mut ok = true;
            for offset in 0..needle.len() {
                if !hay[start + offset].eq_ignore_ascii_case(&needle[offset]) {
                    ok = false;
                    break;
                }
            }
            if ok {
                return true;
            }
        }
        false
    }

    fn has_anchor_hint(tag: &str) -> bool {
        contains_ci_text(tag, "id") || contains_ci_text(tag, "name")
    }

    fn scan_anchor_attrs(tag: &str, out: &mut Vec<String>) {
        let bytes = tag.as_bytes();
        let len = bytes.len();
        let mut i = 1usize;
        while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' && bytes[i] != b'/' {
            i += 1;
        }
        while i < len {
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            if i >= len || bytes[i] == b'>' || bytes[i] == b'/' {
                break;
            }
            let name_start = i;
            while i < len
                && !bytes[i].is_ascii_whitespace()
                && bytes[i] != b'='
                && bytes[i] != b'>'
                && bytes[i] != b'/'
            {
                i += 1;
            }
            let name = &tag[name_start..i];
            while i < len && bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            let mut value = "";
            if i < len && bytes[i] == b'=' {
                i += 1;
                while i < len && bytes[i].is_ascii_whitespace() {
                    i += 1;
                }
                if i < len && (bytes[i] == b'"' || bytes[i] == b'\'') {
                    let quote = bytes[i];
                    i += 1;
                    let value_start = i;
                    while i < len && bytes[i] != quote {
                        i += 1;
                    }
                    value = &tag[value_start..i];
                    if i < len {
                        i += 1;
                    }
                } else {
                    let value_start = i;
                    while i < len && !bytes[i].is_ascii_whitespace() && bytes[i] != b'>' {
                        i += 1;
                    }
                    value = &tag[value_start..i];
                }
            }
            if (eq_tag(name, "id") || eq_tag(name, "name")) && !value.is_empty() {
                let decoded = decode_entities(value);
                if !decoded.is_empty() {
                    out.push(decoded);
                }
            }
        }
    }

    fn add_text_chars(text: &str, out: &mut usize) {
        if text.as_bytes().contains(&b'&') {
            *out += utf16_len(&decode_entities(text));
        } else {
            *out += utf16_len(text);
        }
    }

    fn scan_flat_block_content(
        html: &str,
        start: usize,
        tag_name: &str,
        anchors: &mut Vec<String>,
    ) -> Option<(usize, usize, usize)> {
        let mut pos = start;
        let mut chars = 0usize;
        let mut inline_weight = 0usize;
        let bytes = html.as_bytes();
        while pos < html.len() {
            let Some(rel) = html[pos..].find('<') else {
                return None;
            };
            let lt = pos + rel;
            if lt > pos {
                add_text_chars(&html[pos..lt], &mut chars);
            }
            if html[lt..].starts_with("<!--") {
                pos = match html[lt + 4..].find("-->") {
                    Some(end) => lt + 4 + end + 3,
                    None => html.len(),
                };
                continue;
            }
            if html[lt..].starts_with("<![CDATA[") {
                return None;
            }
            if html[lt..].starts_with("<!") {
                pos = match html[lt + 2..].find('>') {
                    Some(end) => lt + 2 + end + 1,
                    None => html.len(),
                };
                continue;
            }
            if html[lt..].starts_with("<?") {
                pos = match html[lt + 2..].find("?>") {
                    Some(end) => lt + 2 + end + 2,
                    None => html.len(),
                };
                continue;
            }
            if bytes.get(lt + 1) == Some(&b'/') {
                let mut name_start = lt + 2;
                while bytes.get(name_start).is_some_and(|b| b.is_ascii_whitespace()) {
                    name_start += 1;
                }
                if !bytes.get(name_start).is_some_and(|b| b.is_ascii_alphabetic()) {
                    return None;
                }
                let name_end = tag_name_end(html, name_start);
                let name = &html[name_start..name_end];
                let (end, _) = scan_tag_end(html, name_end)?;
                if eq_tag(name, tag_name) {
                    return Some((end, chars, inline_weight));
                }
                if is_flat_block_tag(name) || is_flat_wrapper_tag(name) {
                    return None;
                }
                pos = end;
                continue;
            }
            let name_start = lt + 1;
            if !bytes.get(name_start).is_some_and(|b| b.is_ascii_alphabetic()) {
                return None;
            }
            let name_end = tag_name_end(html, name_start);
            let name = &html[name_start..name_end];
            let (end, _) = scan_tag_end(html, name_end)?;
            if is_flat_block_tag(name) || is_flat_wrapper_tag(name) {
                return None;
            }
            if eq_tag(name, "style")
                || eq_tag(name, "script")
                || eq_tag(name, "title")
                || eq_tag(name, "textarea")
                || eq_tag(name, "noscript")
                || eq_tag(name, "template")
                || eq_tag(name, "svg")
            {
                return None;
            }
            inline_weight += ELEMENT_WEIGHT;
            if has_anchor_hint(&html[lt..end]) {
                scan_anchor_attrs(&html[lt..end], anchors);
            }
            pos = end;
        }
        None
    }

    fn split_chapter_flat(html: &str) -> Option<Value> {
        let bytes = html.as_bytes();
        let len = html.len();
        let mut blocks: Vec<FlatBlock> = Vec::new();
        let mut sheets: Vec<String> = Vec::new();
        let mut i = 0usize;
        while i < len {
            if bytes[i] != b'<' {
                let end = match html[i..].find('<') {
                    Some(rel) => i + rel,
                    None => len,
                };
                if !html[i..end].chars().all(char::is_whitespace) {
                    return None;
                }
                i = end;
                continue;
            }
            if html[i..].starts_with("<!--") {
                i = match html[i + 4..].find("-->") {
                    Some(rel) => i + 4 + rel + 3,
                    None => len,
                };
                continue;
            }
            if html[i..].starts_with("<![CDATA[") {
                return None;
            }
            if html[i..].starts_with("<!") {
                i = match html[i + 2..].find('>') {
                    Some(rel) => i + 2 + rel + 1,
                    None => len,
                };
                continue;
            }
            if html[i..].starts_with("<?") {
                i = match html[i + 2..].find("?>") {
                    Some(rel) => i + 2 + rel + 2,
                    None => len,
                };
                continue;
            }
            if bytes.get(i + 1) == Some(&b'/') {
                return None;
            }
            let name_start = i + 1;
            if !bytes.get(name_start).is_some_and(|b| b.is_ascii_alphabetic()) {
                return None;
            }
            let name_end = tag_name_end(html, name_start);
            let name = &html[name_start..name_end];
            if eq_tag(name, "style") {
                let parsed = read_tag(html, name_end)?;
                let (raw, end) = read_raw_text(html, parsed.end, "style");
                let media = parsed
                    .attrs
                    .iter()
                    .find(|(attr, _)| attr == "media")
                    .map(|(_, value)| value.as_str());
                if media_matches_default(media) {
                    sheets.push(unwrap_cdata(&raw));
                }
                i = end;
                continue;
            }
            if eq_tag(name, "link") || eq_tag(name, "meta") || eq_tag(name, "base") {
                let (end, _) = scan_tag_end(html, name_end)?;
                i = end;
                continue;
            }
            if eq_tag(name, "script") || eq_tag(name, "title") {
                let (end, _) = scan_tag_end(html, name_end)?;
                let lower = name.to_ascii_lowercase();
                let (_, end) = read_raw_text(html, end, &lower);
                i = end;
                continue;
            }
            if is_flat_wrapper_tag(name) {
                return None;
            }
            if eq_tag(name, "hr") {
                let (end, _) = scan_tag_end(html, name_end)?;
                let mut anchors = Vec::new();
                if has_anchor_hint(&html[i..end]) {
                    scan_anchor_attrs(&html[i..end], &mut anchors);
                }
                blocks.push(FlatBlock {
                    start: i,
                    end,
                    weight: ELEMENT_WEIGHT,
                    chars: 0,
                    anchors,
                });
                i = end;
                continue;
            }
            if !is_flat_block_tag(name) {
                return None;
            }
            let (open_end, self_closing) = scan_tag_end(html, name_end)?;
            let mut anchors = Vec::new();
            if has_anchor_hint(&html[i..open_end]) {
                scan_anchor_attrs(&html[i..open_end], &mut anchors);
            }
            if self_closing {
                let block = FlatBlock {
                    start: i,
                    end: open_end,
                    weight: ELEMENT_WEIGHT,
                    chars: 0,
                    anchors,
                };
                blocks.push(block);
                i = open_end;
                continue;
            }
            let (close_end, text_chars, inline_weight) =
                scan_flat_block_content(html, open_end, name, &mut anchors)?;
            let weight = ELEMENT_WEIGHT + text_chars + inline_weight;
            if weight > FLAT_INNER_BUDGET {
                return None;
            }
            blocks.push(FlatBlock {
                start: i,
                end: close_end,
                weight,
                chars: text_chars,
                anchors,
            });
            i = close_end;
        }
        if blocks.is_empty() {
            return None;
        }
        let mut segments: Vec<String> = Vec::new();
        let mut segment_chars: Vec<usize> = Vec::new();
        let mut anchors: HashMap<String, usize> = HashMap::new();
        let mut anchor_order: Vec<(String, usize)> = Vec::new();
        let mut current = String::new();
        let mut current_weight = 0usize;
        let mut current_chars = 0usize;
        let mut segment_index = 0usize;
        for block in blocks {
            if current_weight > 0 && current_weight + block.weight > FLAT_INNER_BUDGET {
                segments.push(std::mem::take(&mut current));
                segment_chars.push(current_chars);
                current_chars = 0;
                current_weight = 0;
                segment_index += 1;
            }
            for anchor in block.anchors {
                if !anchors.contains_key(&anchor) {
                    anchors.insert(anchor.clone(), segment_index);
                    anchor_order.push((anchor, segment_index));
                }
            }
            current.push_str(&html[block.start..block.end]);
            current_chars += block.chars;
            current_weight += block.weight;
        }
        if current_weight > 0 {
            segments.push(current);
            segment_chars.push(current_chars);
        }
        if segments.is_empty() {
            return None;
        }
        let count = segments.len();
        let total: usize = segment_chars.iter().sum();
        let id = store_flat_plan(segments).ok()?;
        Some(json!({
            "id": id,
            "sheets": sheets,
            "count": count,
            "anchors": anchor_order,
            "chars": segment_chars,
            "total": total,
        }))
    }

    pub fn split_chapter_full(html: &str) -> Result<Value, String> {
        let Parsed { arena, root } = parse_html(html);

        let Some(body) = find_tag(&arena, root, "body").or(Some(root)) else {
            return Err("missing body".to_string());
        };

        // Ancestor chain from the document root down to (excluding) body.
        let mut ancestors: Vec<usize> = Vec::new();
        let mut cursor = arena.nodes[body].parent;
        while let Some(parent) = cursor {
            if parent == root {
                break;
            }
            ancestors.push(parent);
            cursor = arena.nodes[parent].parent;
        }
        ancestors.reverse();

        let mut cache = vec![None; arena.nodes.len()];
        let body_parts = split_node(&arena, body, MAX_SEGMENT_WEIGHT, &mut cache);

        let mut segments: Vec<PlanNode> = Vec::with_capacity(body_parts.len());
        for part in body_parts {
            let segment = if body == root {
                part
            } else {
                let mut current = part;
                for ancestor_id in ancestors.iter().rev() {
                    let shell = shell_from_arena(&arena, *ancestor_id);
                    let child_chars = current.chars;
                    current = match shell.kind {
                        PlanNodeKind::Shell { tag, attrs, .. } => PlanNode {
                            chars: child_chars,
                            kind: PlanNodeKind::Shell {
                                tag,
                                attrs,
                                children: vec![current],
                            },
                        },
                        _ => current,
                    };
                }
                current
            };
            segments.push(segment);
        }

        let mut anchors: HashMap<String, usize> = HashMap::new();
        let mut anchor_order: Vec<(String, usize)> = Vec::new();
        if arena.has_anchors {
            for (index, segment) in segments.iter().enumerate() {
                scan_node(&arena, segment, index, &mut anchors, &mut anchor_order);
            }
        }
        let chars: Vec<usize> = segments.iter().map(|segment| segment.chars).collect();
        let total: usize = chars.iter().sum();
        let count = segments.len();
        let sheets = arena.sheets.clone();
        let id = store_plan(arena, segments)?;

        Ok(json!({
            "id": id,
            "sheets": sheets,
            "count": count,
            "anchors": anchor_order,
            "chars": chars,
            "total": total,
        }))
    }
}

mod flatflow;
mod richflow;
