//! Native DOM -> CSS cascade -> flow layout for simple flat chapters.
//!
//! Flattens leaf block text into styled flow boxes, measures lines with the
//! platform text measurer, and lays out the vertical flow and page plan. The
//! JSON bridge is written directly into strings to keep the dev build fast.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::Value;

use super::split::{flat_blocks, RawBlock};

struct BlockStyle {
    font_size: f64,
    line_height: f64,
    font_weight: u32,
    font_style: String,
    color: String,
    font_family: String,
    text_align: String,
    text_indent_px: f64,
    margin_top: f64,
    margin_right: f64,
    margin_bottom: f64,
    margin_left: f64,
}

impl BlockStyle {
    fn full_style_json(&self) -> String {
        let mut out = String::with_capacity(420);
        out.push_str("{\"fontFamily\":");
        push_json_string(&mut out, &self.font_family);
        out.push_str(",\"fontWeight\":");
        push_str_num(&mut out, self.font_weight as f64);
        out.push_str(",\"fontSize\":");
        push_num(&mut out, self.font_size);
        out.push_str(",\"lineHeight\":");
        push_num(&mut out, self.line_height);
        out.push_str(",\"fontStyle\":");
        push_json_string(&mut out, &self.font_style);
        out.push_str(",\"color\":");
        push_json_string(&mut out, &self.color);
        out.push_str(",\"letterSpacing\":0,\"textAlign\":");
        push_json_string(&mut out, &self.text_align);
        out.push_str(",\"textTransform\":\"none\",\"textDecorationLine\":\"none\",\"textDecorationColor\":null,\"textDecorationStyle\":\"solid\",\"textDecorationThickness\":\"auto\",\"textUnderlineOffset\":\"auto\",\"textShadow\":null,\"fontVariant\":\"\",\"fontFeatureSettings\":\"\",\"verticalAlign\":\"baseline\",\"visibility\":\"visible\",\"textIndent\":{\"px\":");
        push_num(&mut out, self.text_indent_px);
        out.push_str(",\"pct\":0},\"backgroundColor\":null,\"borderRadius\":0}");
        out
    }
}

struct FlowBlock {
    tag: String,
    attrs: Vec<(String, String)>,
    plain: String,
    style: Arc<BlockStyle>,
    style_index: usize,
    keep_with_next: bool,
}

struct FlowPlan {
    blocks: Vec<FlowBlock>,
    full_styles: Vec<String>,
    width: f64,
    height: f64,
    paginate: bool,
}

struct Settings {
    width: f64,
    height: f64,
    paginate: bool,
    font_size: f64,
    line_height: f64,
    paragraph_spacing: f64,
    foreground: String,
}

fn parse_settings(options: &Value) -> Option<Settings> {
    let get_num = |name: &str| options.get(name).and_then(Value::as_f64);
    let width = get_num("width")?;
    let height = get_num("height")?;
    let font_size = get_num("fontSize")?;
    let line_height = get_num("lineHeight")?;
    if !(width > 0.0 && height > 0.0 && font_size > 0.0 && line_height > 0.0) {
        return None;
    }
    let family = options
        .get("fontFamily")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !family.is_empty() && family != "book" {
        return None;
    }
    let foreground = options
        .get("palette")
        .and_then(|palette| palette.get("foreground"))
        .and_then(Value::as_str)
        .unwrap_or("#111111")
        .to_string();
    Some(Settings {
        width,
        height,
        paginate: options
            .get("paginate")
            .and_then(Value::as_bool)
            .unwrap_or(true),
        font_size,
        line_height,
        paragraph_spacing: get_num("paragraphSpacing").unwrap_or(0.0),
        foreground,
    })
}

#[derive(Clone)]
struct Selector {
    tag: Option<String>,
    id: Option<String>,
    classes: Vec<String>,
    specificity: u64,
}

struct Rule {
    selectors: Vec<Selector>,
    decls: Vec<(String, String)>,
    order: usize,
}

fn parse_ident(text: &str, mut i: usize) -> Option<(String, usize)> {
    let start = i;
    let bytes = text.as_bytes();
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' || b >= 0x80 {
            i += 1;
        } else {
            break;
        }
    }
    if i == start {
        return None;
    }
    Some((text[start..i].to_ascii_lowercase(), i))
}

fn parse_selector(raw: &str) -> Option<Selector> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    if text.chars().any(|ch| {
        ch.is_whitespace()
            || matches!(
                ch,
                '>' | '+' | '~' | ':' | '[' | '(' | ')' | ',' | '*'
            )
    }) {
        return None;
    }
    let bytes = text.as_bytes();
    let mut i = 0usize;
    let mut tag: Option<String> = None;
    if bytes[0] != b'.' && bytes[0] != b'#' {
        let (name, next) = parse_ident(text, i)?;
        tag = Some(name);
        i = next;
    }
    let mut id: Option<String> = None;
    let mut classes = Vec::new();
    while i < bytes.len() {
        match bytes[i] {
            b'.' => {
                let (name, next) = parse_ident(text, i + 1)?;
                classes.push(name);
                i = next;
            }
            b'#' => {
                let (name, next) = parse_ident(text, i + 1)?;
                if id.is_some() {
                    return None;
                }
                id = Some(name);
                i = next;
            }
            _ => return None,
        }
    }
    let specificity = if id.is_some() { 1_000_000 } else { 0 }
        + classes.len() as u64 * 1_000
        + if tag.is_some() { 1 } else { 0 };
    Some(Selector {
        tag,
        id,
        classes,
        specificity,
    })
}

fn strip_comments(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let bytes = css.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'/' && bytes.get(i + 1) == Some(&b'*') {
            if let Some(rel) = css[i + 2..].find("*/") {
                i += 2 + rel + 2;
                continue;
            }
            break;
        }
        let ch = css[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn parse_css_text(joined: &str) -> Option<Vec<Rule>> {
    let css = strip_comments(joined);
    if css.contains('@') {
        return None;
    }
    let mut rules = Vec::new();
    let mut order = 0usize;
    let bytes = css.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let open = css[i..].find('{')? + i;
        let selector_text = &css[i..open];
        let close = css[open + 1..].find('}')? + open + 1;
        let body = &css[open + 1..close];
        let mut selectors = Vec::new();
        for part in selector_text.split(',') {
            selectors.push(parse_selector(part)?);
        }
        if selectors.is_empty() {
            return None;
        }
        let mut decls = Vec::new();
        for part in body.split(';') {
            let part = part.trim();
            if part.is_empty() {
                continue;
            }
            let colon = part.find(':')?;
            let name = part[..colon].trim().to_ascii_lowercase();
            let mut value = part[colon + 1..].trim().to_string();
            if value.to_ascii_lowercase().ends_with("!important") {
                let cut = value.len() - "!important".len();
                value = value[..cut].trim().to_string();
            }
            if !matches!(
                name.as_str(),
                "margin"
                    | "margin-top"
                    | "margin-right"
                    | "margin-bottom"
                    | "margin-left"
                    | "text-indent"
                    | "text-align"
                    | "font-size"
                    | "font-weight"
                    | "font-style"
                    | "line-height"
            ) {
                return None;
            }
            decls.push((name, value));
        }
        rules.push(Rule {
            selectors,
            decls,
            order,
        });
        order += 1;
        i = close + 1;
    }
    Some(rules)
}

static CSS_CACHE: OnceLock<Mutex<HashMap<String, Arc<Vec<Rule>>>>> = OnceLock::new();

fn parse_css_cached(sheets: &[String]) -> Option<Arc<Vec<Rule>>> {
    let joined = sheets.join("\n");
    let cache = CSS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache.lock() {
        if let Some(rules) = guard.get(&joined) {
            return Some(rules.clone());
        }
        if let Some(rules) = parse_css_text(&joined) {
            let shared = Arc::new(rules);
            if guard.len() >= 16 {
                guard.clear();
            }
            guard.insert(joined, shared.clone());
            return Some(shared);
        }
        return None;
    }
    parse_css_text(&joined).map(Arc::new)
}

fn rule_specificity(rule: &Rule, tag: &str, classes: &[String], id: Option<&str>) -> Option<u64> {
    let mut best: Option<u64> = None;
    for selector in &rule.selectors {
        if let Some(required_tag) = &selector.tag {
            if required_tag != tag {
                continue;
            }
        }
        if let Some(required_id) = &selector.id {
            if id != Some(required_id.as_str()) {
                continue;
            }
        }
        if selector
            .classes
            .iter()
            .any(|class| !classes.iter().any(|have| have == class))
        {
            continue;
        }
        best = Some(best.map_or(selector.specificity, |old| old.max(selector.specificity)));
    }
    best
}

fn parse_length(raw: &str, font_size: f64, width: f64) -> Option<f64> {
    let text = raw.trim();
    if text == "0" {
        return Some(0.0);
    }
    if let Some(value) = text.strip_suffix("px") {
        return value.trim().parse::<f64>().ok();
    }
    if let Some(value) = text.strip_suffix("em") {
        return value
            .trim()
            .parse::<f64>()
            .ok()
            .map(|number| number * font_size);
    }
    if let Some(value) = text.strip_suffix('%') {
        return value
            .trim()
            .parse::<f64>()
            .ok()
            .map(|number| number / 100.0 * width);
    }
    None
}

fn parse_font_size(raw: &str, parent_font_size: f64) -> Option<f64> {
    let text = raw.trim();
    if let Some(value) = text.strip_suffix("px") {
        return value.trim().parse::<f64>().ok();
    }
    if let Some(value) = text.strip_suffix("em") {
        return value
            .trim()
            .parse::<f64>()
            .ok()
            .map(|number| number * parent_font_size);
    }
    if let Some(value) = text.strip_suffix('%') {
        return value
            .trim()
            .parse::<f64>()
            .ok()
            .map(|number| number / 100.0 * parent_font_size);
    }
    None
}

fn parse_weight(raw: &str) -> Option<u32> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "normal" => Some(400),
        "bold" => Some(700),
        other => {
            let value = other.parse::<u32>().ok()?;
            if (1..=1000).contains(&value) {
                Some(value)
            } else {
                None
            }
        }
    }
}

fn apply_margin(style: &mut BlockStyle, value: &str, width: f64) -> Option<()> {
    let parts: Vec<&str> = value.split_whitespace().collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let mut values = [0.0f64; 4];
    for (index, part) in parts.iter().enumerate() {
        values[index] = parse_length(part, style.font_size, width)?;
    }
    let (top, right, bottom, left) = match parts.len() {
        1 => (values[0], values[0], values[0], values[0]),
        2 => (values[0], values[1], values[0], values[1]),
        3 => (values[0], values[1], values[2], values[1]),
        _ => (values[0], values[1], values[2], values[3]),
    };
    style.margin_top = top;
    style.margin_right = right;
    style.margin_bottom = bottom;
    style.margin_left = left;
    Some(())
}

fn apply_decl(
    style: &mut BlockStyle,
    name: &str,
    value: &str,
    width: f64,
    parent_font_size: f64,
) -> Option<()> {
    match name {
        "margin" => apply_margin(style, value, width)?,
        "margin-top" => style.margin_top = parse_length(value, style.font_size, width)?,
        "margin-right" => style.margin_right = parse_length(value, style.font_size, width)?,
        "margin-bottom" => style.margin_bottom = parse_length(value, style.font_size, width)?,
        "margin-left" => style.margin_left = parse_length(value, style.font_size, width)?,
        "text-indent" => style.text_indent_px = parse_length(value, style.font_size, width)?,
        "text-align" => {
            let value = value.trim().to_ascii_lowercase();
            if !matches!(
                value.as_str(),
                "left" | "center" | "right" | "justify" | "start" | "end"
            ) {
                return None;
            }
            style.text_align = value;
        }
        "font-size" => style.font_size = parse_font_size(value, parent_font_size)?,
        "font-weight" => style.font_weight = parse_weight(value)?,
        "font-style" => {
            let value = value.trim().to_ascii_lowercase();
            style.font_style = if value.starts_with("italic") || value.starts_with("oblique") {
                "italic".to_string()
            } else if value == "normal" {
                "normal".to_string()
            } else {
                return None;
            };
        }
        "line-height" => {}
        _ => return None,
    }
    Some(())
}

fn normalize_plain(raw: &str) -> Option<String> {
    if raw.contains('\u{00a0}') {
        return None;
    }
    let mut out = String::with_capacity(raw.len());
    let mut pending_space = false;
    for ch in raw.chars() {
        if ch.is_whitespace() {
            if !out.is_empty() {
                pending_space = true;
            }
        } else {
            if pending_space {
                out.push(' ');
                pending_space = false;
            }
            out.push(ch);
        }
    }
    Some(out)
}

fn normalize_plain_owned(text: String) -> Option<String> {
    if text.as_bytes().iter().any(|byte| *byte <= b' ' || *byte == 0xc2) {
        if text.contains('\u{00a0}') {
            return None;
        }
        return normalize_plain(&text);
    }
    Some(text)
}

fn compute_style(block: &RawBlock, rules: &[Rule], settings: &Settings) -> Option<BlockStyle> {
    let tag = block.tag.as_str();
    let root_font = settings.font_size;
    let mut style = BlockStyle {
        font_size: root_font,
        line_height: root_font * settings.line_height,
        font_weight: 400,
        font_style: "normal".to_string(),
        color: settings.foreground.clone(),
        font_family: String::new(),
        text_align: "start".to_string(),
        text_indent_px: 0.0,
        margin_top: 0.0,
        margin_right: 0.0,
        margin_bottom: 0.0,
        margin_left: 0.0,
    };
    match tag {
        "p" => {
            style.margin_top = style.font_size;
            style.margin_bottom = style.font_size;
        }
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
            let (scale, top, bottom) = match tag {
                "h1" => (2.0, 0.67, 0.67),
                "h2" => (1.5, 0.83, 0.83),
                "h3" => (1.17, 1.0, 1.0),
                "h4" => (1.0, 1.33, 1.33),
                "h5" => (0.83, 1.67, 1.67),
                _ => (0.67, 2.33, 2.33),
            };
            style.font_size = root_font * scale;
            style.font_weight = 700;
            style.margin_top = style.font_size * top;
            style.margin_bottom = style.font_size * bottom;
        }
        _ => return None,
    }
    let mut classes: Vec<String> = Vec::new();
    let mut id: Option<String> = None;
    for (name, value) in &block.attrs {
        if name == "id" {
            id = Some(value.clone());
        } else if name == "name" && id.is_none() {
            id = Some(value.clone());
        } else if name == "class" {
            classes.extend(value.split_whitespace().map(|item| item.to_string()));
        }
    }
    let mut entries: Vec<(u64, usize, &str, &str)> = Vec::new();
    for rule in rules {
        if let Some(spec) = rule_specificity(rule, tag, &classes, id.as_deref()) {
            for (decl_index, (name, value)) in rule.decls.iter().enumerate() {
                entries.push((
                    spec,
                    rule.order * 8192 + decl_index,
                    name.as_str(),
                    value.as_str(),
                ));
            }
        }
    }
    entries.sort_by_key(|(spec, order, _, _)| (*spec, *order));
    for (_, _, name, value) in entries {
        apply_decl(&mut style, name, value, settings.width, root_font)?;
    }
    if tag == "p" && settings.paragraph_spacing > 0.0 {
        let extra = (root_font * settings.line_height).max(1.0) * settings.paragraph_spacing;
        style.margin_bottom += extra;
    }
    style.line_height = (style.font_size * settings.line_height).round().max(1.0);
    Some(style)
}

fn push_i64(out: &mut String, value: i64) {
    const TWO: &[u8; 200] = b"00010203040506070809101112131415161718192021222324252627282930313233343536373839404142434445464748495051525354555657585960616263646566676869707172737475767778798081828384858687888990919293949596979899";
    if value == 0 {
        out.push('0');
        return;
    }
    let mut v = value;
    if v < 0 {
        out.push('-');
        if let Some(positive) = v.checked_neg() {
            v = positive;
        } else {
            out.push_str("9223372036854775808");
            return;
        }
    }
    let mut buf = [0u8; 24];
    let mut at = buf.len();
    while v >= 100 {
        let pair = ((v % 100) as usize) * 2;
        v /= 100;
        at -= 2;
        buf[at] = TWO[pair];
        buf[at + 1] = TWO[pair + 1];
    }
    if v < 10 {
        at -= 1;
        buf[at] = b'0' + v as u8;
    } else {
        let pair = (v as usize) * 2;
        at -= 2;
        buf[at] = TWO[pair];
        buf[at + 1] = TWO[pair + 1];
    }
    for &byte in &buf[at..] {
        out.push(byte as char);
    }
}

fn push_num(out: &mut String, value: f64) {
    let v = if value.is_finite() { value } else { 0.0 };
    let scaled = (v.abs() * 10_000.0).round() as i64;
    if v < 0.0 && scaled != 0 {
        out.push('-');
    }
    let int = scaled / 10_000;
    let frac = scaled % 10_000;
    push_i64(out, int);
    if frac != 0 {
        out.push('.');
        let mut digits = [0u8; 4];
        let mut rem = frac;
        for index in (0..4).rev() {
            digits[index] = b'0' + (rem % 10) as u8;
            rem /= 10;
        }
        let mut end = 4usize;
        while end > 0 && digits[end - 1] == b'0' {
            end -= 1;
        }
        for &digit in &digits[..end] {
            out.push(digit as char);
        }
    }
}

fn push_str_num(out: &mut String, value: f64) {
    push_num(out, value);
}

fn push_json_string(out: &mut String, text: &str) {
    out.push('"');
    let bytes = text.as_bytes();
    let mut start = 0usize;
    for index in 0..bytes.len() {
        let byte = bytes[index];
        if byte == b'"' || byte == b'\\' || byte < 0x20 {
            if start < index {
                out.push_str(&text[start..index]);
            }
            match byte {
                b'"' => out.push_str("\\\""),
                b'\\' => out.push_str("\\\\"),
                b'\n' => out.push_str("\\n"),
                b'\r' => out.push_str("\\r"),
                b'\t' => out.push_str("\\t"),
                _ => {
                    out.push_str("\\u00");
                    const HEX: &[u8; 16] = b"0123456789abcdef";
                    out.push(HEX[(byte >> 4) as usize] as char);
                    out.push(HEX[(byte & 0x0f) as usize] as char);
                }
            }
            start = index + 1;
        }
    }
    if start < bytes.len() {
        out.push_str(&text[start..]);
    }
    out.push('"');
}

struct PreparedOptions {
    settings: Settings,
    rules: Arc<Vec<Rule>>,
}

static OPTIONS_CACHE: OnceLock<Mutex<HashMap<String, Arc<PreparedOptions>>>> = OnceLock::new();

fn load_options(options_json: &str) -> Option<Arc<PreparedOptions>> {
    let cache = OPTIONS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = cache.lock() {
        if let Some(options) = guard.get(options_json) {
            return Some(options.clone());
        }
        let parsed = (|| -> Option<PreparedOptions> {
            let options: Value = serde_json::from_str(options_json).ok()?;
            let settings = parse_settings(&options)?;
            let sheet_values = options.get("sheets")?.as_array()?;
            let mut sheets = Vec::with_capacity(sheet_values.len());
            for value in sheet_values {
                sheets.push(value.as_str()?.to_string());
            }
            let rules = parse_css_cached(&sheets)?;
            Some(PreparedOptions { settings, rules })
        })()?;
        let shared = Arc::new(parsed);
        if guard.len() >= 16 {
            guard.clear();
        }
        guard.insert(options_json.to_string(), shared.clone());
        return Some(shared);
    }
    None
}

fn style_cache_key(tag: &str, attrs: &[(String, String)]) -> String {
    let mut key = tag.to_string();
    for (name, value) in attrs {
        key.push('\0');
        key.push_str(name);
        key.push('=');
        key.push_str(value);
    }
    key
}

#[derive(Clone)]
struct StyleCacheEntry {
    style: Arc<BlockStyle>,
    full_style_index: usize,
}

fn build_plan(html: &str, options_json: &str) -> Option<FlowPlan> {
    let prepared_options = load_options(options_json)?;
    let settings = &prepared_options.settings;
    let raw_blocks: Vec<RawBlock> = flat_blocks(html)?;
    let rules = &prepared_options.rules;
    let mut blocks = Vec::with_capacity(raw_blocks.len());
    let mut full_styles: Vec<String> = Vec::new();
    let mut style_cache: HashMap<String, StyleCacheEntry> = HashMap::new();
    for raw in raw_blocks.into_iter() {
        let RawBlock { tag, attrs, text } = raw;
        let plain = normalize_plain_owned(text)?;
        let attrs_key = if attrs.is_empty() {
            None
        } else {
            Some(style_cache_key(&tag, &attrs))
        };
        let lookup_key = attrs_key.as_deref().unwrap_or(tag.as_str());
        let cached = if let Some(entry) = style_cache.get(lookup_key) {
            entry.clone()
        } else {
            let raw = RawBlock {
                tag: tag.clone(),
                attrs: attrs.clone(),
                text: String::new(),
            };
            let style = Arc::new(compute_style(&raw, rules, settings)?);
            let full_style_json = style.full_style_json();
            let full_style_index = if let Some(existing) =
                full_styles.iter().position(|item| *item == full_style_json)
            {
                existing
            } else {
                let at = full_styles.len();
                full_styles.push(full_style_json);
                at
            };
            let entry = StyleCacheEntry {
                style,
                full_style_index,
            };
            style_cache.insert(lookup_key.to_string(), entry.clone());
            entry
        };
        let keep_with_next = matches!(
            tag.as_str(),
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
        );
        blocks.push(FlowBlock {
            tag,
            attrs,
            plain,
            style: cached.style,
            style_index: cached.full_style_index,
            keep_with_next,
        });
    }
    Some(FlowPlan {
        blocks,
        full_styles,
        width: settings.width,
        height: settings.height,
        paginate: settings.paginate,
    })
}

fn options_have_highlights(options_json: &str) -> bool {
    serde_json::from_str::<Value>(options_json)
        .ok()
        .and_then(|value| {
            value
                .get("highlights")
                .and_then(Value::as_array)
                .map(|items| !items.is_empty())
        })
        .unwrap_or(false)
}

fn serialize_requests(plan: &FlowPlan) -> String {
    let mut out = String::new();
    out.push_str("{\"ok\":true,\"rich\":false,\"width\":");
    push_num(&mut out, plan.width);
    out.push_str(",\"height\":");
    push_num(&mut out, plan.height);
    out.push_str(",\"styles\":[");
    for (index, style) in plan.full_styles.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(style);
    }
    out.push_str("],\"requests\":[");
    let mut first = true;
    for (index, block) in plan.blocks.iter().enumerate() {
        if block.plain.is_empty() {
            continue;
        }
        if !first {
            out.push(',');
        }
        first = false;
        let width = (plan.width - block.style.margin_left - block.style.margin_right).max(0.0);
        let id = format!("b{}", index + 1);
        out.push_str("{\"id\":");
        push_json_string(&mut out, &id);
        out.push_str(",\"width\":");
        push_num(&mut out, width);
        out.push_str(",\"style\":");
        push_i64(&mut out, block.style_index as i64);
        out.push_str(",\"plain\":");
        push_json_string(&mut out, &block.plain);
        out.push('}');
    }
    out.push_str("]}");
    out
}

pub(super) fn measure_requests(html: &str, options_json: &str) -> Option<String> {
    if options_have_highlights(options_json) {
        return None;
    }
    let plan = build_plan(html, options_json)?;
    Some(serialize_requests(&plan))
}

pub(super) fn layout_measured(
    html: &str,
    options_json: &str,
    measurements_json: &str,
) -> Option<String> {
    if options_have_highlights(options_json) {
        return None;
    }
    let plan = build_plan(html, options_json)?;
    let measured = super::measure::parse_measurements(measurements_json);
    let mut measurements: Vec<Option<CompactMeasure>> = Vec::with_capacity(plan.blocks.len());
    for (index, block) in plan.blocks.iter().enumerate() {
        if block.plain.is_empty() {
            measurements.push(None);
            continue;
        }
        let id = format!("b{}", index + 1);
        let lines = if let Some(found) = measured.get(&id) {
            found
                .lines
                .iter()
                .map(|line| ParsedLine {
                    y: line.y,
                    height: line.height,
                    start: line.start,
                    end: line.end,
                })
                .collect::<Vec<_>>()
        } else {
            vec![ParsedLine {
                y: 0.0,
                height: block.style.line_height.max(1.0),
                start: 0,
                end: block.plain.encode_utf16().count(),
            }]
        };
        let height = measured
            .get(&id)
            .map(|found| found.height)
            .unwrap_or(block.style.line_height.max(1.0));
        measurements.push(Some(CompactMeasure { lines, height }));
    }
    finish_plan(&plan, measurements)
}

struct ParsedLine {
    y: f64,
    height: f64,
    start: usize,
    end: usize,
}

struct LineUnit {
    y: f64,
    height: f64,
    block: usize,
    line_index: usize,
    line_count: usize,
    char_start: usize,
    char_end: usize,
    keep_with_next: bool,
}

struct CompactMeasure {
    lines: Vec<ParsedLine>,
    height: f64,
}

fn paginate_lines_json(units: &[LineUnit], page_height: f64) -> String {
    let height = page_height.max(1.0);
    let mut out = String::from("[");
    if units.is_empty() {
        out.push_str("[0,0,");
        push_num(&mut out, height);
        out.push_str(",-1,0,0,-1,0,0]");
        out.push(']');
        return out;
    }
    let eps = 0.01;
    let mut pages = 0usize;
    let mut index = 0usize;
    while index < units.len() {
        let start = units[index].y;
        let limit = start + height;
        let mut end = index;
        while end < units.len() {
            let unit = &units[end];
            let bottom = unit.y + unit.height;
            if bottom > limit + eps {
                break;
            }
            end += 1;
        }
        if end == index {
            end = index + 1;
        }
        let mut changed = true;
        while changed {
            changed = false;
            if end <= index {
                break;
            }
            let last = &units[end - 1];
            let next = units.get(end);
            if let Some(next) = next {
                if last.keep_with_next {
                    let mut block_start = end - 1;
                    while block_start > index && units[block_start - 1].block == last.block {
                        block_start -= 1;
                    }
                    if block_start > index {
                        end = block_start;
                        changed = true;
                        continue;
                    }
                }
                if last.block == next.block {
                    let left_lines = last.line_index + 1;
                    let remaining = last.line_count.saturating_sub(left_lines);
                    let orphans = 2usize;
                    let widows = 2usize;
                    if left_lines < orphans && end - index > 1 {
                        let mut block_start = end - 1;
                        while block_start > index && units[block_start - 1].block == last.block {
                            block_start -= 1;
                        }
                        if block_start > index {
                            end = block_start;
                            changed = true;
                        } else if let Some(extra) = units.get(end) {
                            if extra.y + extra.height <= limit + eps {
                                end += 1;
                                changed = true;
                            }
                        }
                    } else if remaining < widows {
                        let need = widows - remaining;
                        let mut block_start = end - 1;
                        while block_start > index && units[block_start - 1].block == last.block {
                            block_start -= 1;
                        }
                        let lines_this_page = end - block_start;
                        if lines_this_page - need >= orphans.max(1) {
                            end -= need;
                            changed = true;
                        } else if block_start > index {
                            end = block_start;
                            changed = true;
                        }
                    }
                }
            }
        }
        let first = &units[index];
        let last = &units[end - 1];
        if pages > 0 {
            out.push(',');
        }
        pages += 1;
        out.push('[');
        push_num(&mut out, first.y);
        out.push(',');
        push_num(&mut out, last.y + last.height);
        out.push(',');
        push_num(&mut out, height);
        out.push(',');
        push_i64(&mut out, first.block as i64);
        out.push(',');
        push_i64(&mut out, first.line_index as i64);
        out.push(',');
        push_i64(&mut out, first.char_start as i64);
        out.push(',');
        push_i64(&mut out, last.block as i64);
        out.push(',');
        push_i64(&mut out, last.line_index as i64 + 1);
        out.push(',');
        push_i64(&mut out, last.char_end as i64);
        out.push(']');
        index = end;
    }
    out.push(']');
    out
}

fn finish_plan(
    plan: &FlowPlan,
    mut measurements: Vec<Option<CompactMeasure>>,
) -> Option<String> {
    let mut output = String::new();
    let width = plan.width;
    let mut cursor_y = 0.0f64;
    let mut prev_margin_bottom = 0.0f64;
    let mut blocks_json = String::with_capacity(plan.blocks.len() * 120);
    blocks_json.push('[');
    let mut line_units: Vec<LineUnit> = Vec::with_capacity(plan.blocks.len() * 2);
    for (block_index, block) in plan.blocks.iter().enumerate() {
        if block_index > 0 {
            blocks_json.push(',');
        }
        let box_x = block.style.margin_left;
        let box_width =
            (width - block.style.margin_left - block.style.margin_right).max(0.0);
        let collapsed_top = prev_margin_bottom.max(block.style.margin_top);
        let box_y = cursor_y + collapsed_top;
        let mut text_height = 0.0f64;
        let mut block_line_count = 0usize;
        if !block.plain.is_empty() {
            let lh = block.style.line_height.max(1.0);
            let measure = measurements[block_index].take().unwrap_or_else(|| CompactMeasure {
                lines: vec![ParsedLine {
                    y: 0.0,
                    height: lh,
                    start: 0,
                    end: block.plain.encode_utf16().count(),
                }],
                height: lh,
            });
            let measured_height = measure.height;
            let mut lines = measure.lines;
            for (index, line) in lines.iter_mut().enumerate() {
                if line.y == 0.0 {
                    line.y = index as f64 * lh;
                }
                if !(line.height > 0.0) {
                    line.height = lh;
                }
            }
            text_height = if measured_height > 0.0 {
                measured_height
            } else {
                lines
                    .iter()
                    .map(|line| line.y + line.height)
                    .fold(0.0, f64::max)
            };
            let line_count = lines.len();
            block_line_count = line_count;
            for (line_index, line) in lines.iter().enumerate() {
                let line_h = line.height.max(1.0);
                line_units.push(LineUnit {
                    y: box_y + line.y,
                    height: line_h,
                    block: block_index,
                    line_index,
                    line_count,
                    char_start: line.start,
                    char_end: line.end,
                    keep_with_next: block.keep_with_next && line_index + 1 == line_count,
                });
            }
        }
        blocks_json.push('[');
        push_json_string(&mut blocks_json, &block.tag);
        blocks_json.push(',');
        push_i64(&mut blocks_json, block.style_index as i64);
        blocks_json.push(',');
        push_num(&mut blocks_json, box_x);
        blocks_json.push(',');
        push_num(&mut blocks_json, box_y);
        blocks_json.push(',');
        push_num(&mut blocks_json, box_width);
        blocks_json.push(',');
        push_num(&mut blocks_json, text_height);
        blocks_json.push(',');
        blocks_json.push_str(if block.keep_with_next { "true" } else { "false" });
        blocks_json.push(',');
        push_json_string(&mut blocks_json, &block.plain);
        blocks_json.push_str(",[");
        let mut first_anchor = true;
        for (name, value) in &block.attrs {
            if (name == "id" || name == "name") && !value.is_empty() {
                if !first_anchor {
                    blocks_json.push(',');
                }
                first_anchor = false;
                push_json_string(&mut blocks_json, value);
            }
        }
        blocks_json.push_str("],");
        push_i64(&mut blocks_json, block_line_count as i64);
        blocks_json.push(']');
        cursor_y = box_y + text_height;
        prev_margin_bottom = block.style.margin_bottom;
    }
    blocks_json.push(']');
    output.push_str("{\"ok\":true,\"width\":");
    push_num(&mut output, width);
    output.push_str(",\"height\":");
    push_num(&mut output, cursor_y.max(1.0));
    output.push_str(",\"styles\":[");
    for (index, style) in plan.full_styles.iter().enumerate() {
        if index > 0 {
            output.push(',');
        }
        output.push_str(style);
    }
    output.push_str("],\"blocks\":");
    output.push_str(&blocks_json);
    if plan.paginate {
        output.push_str(",\"pages\":");
        output.push_str(&paginate_lines_json(&line_units, plan.height));
    }
    output.push('}');
    Some(output)
}
