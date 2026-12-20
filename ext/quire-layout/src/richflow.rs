//! Rich native DOM -> CSS cascade -> flow layout for EPUB chapters.
//!
//! This is the general path behind the flat fast path: it handles nested
//! blocks, inline runs, links, images, lists, tables, ruby, annotations,
//! pagination and the CSS subset EPUB books use.

use std::collections::HashMap;

use serde_json::Value;

use super::measure;
use super::split::{parse_html, Arena, ArenaNode};

#[derive(Clone, Copy, Default)]
struct Len {
    px: f64,
    pct: f64,
}

impl Len {
    fn px(value: f64) -> Self {
        Len { px: value, pct: 0.0 }
    }
    fn resolve(self, base: f64) -> f64 {
        self.px + self.pct * base
    }
}

#[derive(Clone)]
struct Style {
    display: String,
    visibility: String,
    position: String,
    float: String,
    color: String,
    background_color: Option<String>,
    opacity: f64,
    font_size: f64,
    line_height: f64,
    font_weight: u32,
    font_style: String,
    font_family: String,
    font_variant: String,
    font_feature_settings: String,
    letter_spacing: f64,
    text_align: String,
    text_indent: Len,
    text_transform: String,
    white_space: String,
    text_decoration_line: String,
    text_decoration_color: Option<String>,
    text_decoration_style: String,
    text_decoration_thickness: String,
    text_underline_offset: String,
    text_shadow: Option<String>,
    vertical_align: String,
    margin_top: Len,
    margin_right: Len,
    margin_bottom: Len,
    margin_left: Len,
    margin_top_auto: bool,
    margin_right_auto: bool,
    margin_bottom_auto: bool,
    margin_left_auto: bool,
    padding_top: Len,
    padding_right: Len,
    padding_bottom: Len,
    padding_left: Len,
    border_top_width: f64,
    border_right_width: f64,
    border_bottom_width: f64,
    border_left_width: f64,
    border_top_style: String,
    border_right_style: String,
    border_bottom_style: String,
    border_left_style: String,
    border_top_color: Option<String>,
    border_right_color: Option<String>,
    border_bottom_color: Option<String>,
    border_left_color: Option<String>,
    border_radius: f64,
    width: Option<Len>,
    height: Option<Len>,
    min_width: Option<Len>,
    max_width: Option<Len>,
    min_height: Option<Len>,
    max_height: Option<Len>,
    box_sizing: String,
    list_style_type: String,
    break_before: String,
    break_after: String,
    break_inside: String,
    orphans: u32,
    widows: u32,
    overflow: String,
    content: Option<String>,
    card: String,
    theme_dark: bool,
}

#[derive(Clone)]
struct Settings {
    width: f64,
    height: f64,
    paginate: bool,
    font_size: f64,
    line_height: f64,
    paragraph_spacing: f64,
    foreground: String,
    accent: String,
    card: String,
    font_family: String,
    theme_dark: bool,
    image_sizes: HashMap<String, (f64, f64)>,
    highlights: Vec<String>,
    highlight_color: String,
}

fn get_attr<'a>(attrs: &'a [(String, String)], name: &str) -> Option<&'a str> {
    attrs
        .iter()
        .find(|(key, _)| key == name)
        .map(|(_, value)| value.as_str())
}

fn parse_settings(options: &Value) -> Option<Settings> {
    let num = |name: &str| options.get(name).and_then(Value::as_f64);
    let width = num("width")?;
    let height = num("height")?;
    let font_size = num("fontSize")?;
    let line_height = num("lineHeight")?;
    if !(width > 0.0 && height > 0.0 && font_size > 0.0 && line_height > 0.0) {
        return None;
    }
    let palette = options.get("palette");
    let palette_str = |name: &str, fallback: &str| {
        palette
            .and_then(|value| value.get(name))
            .and_then(Value::as_str)
            .unwrap_or(fallback)
            .to_string()
    };
    let foreground = palette_str("foreground", "#111111");
    let background = palette_str("background", "#ffffff");
    let accent = palette_str("accent", "#2563eb");
    let card = palette_str("card", "#f3f4f6");
    let mut image_sizes = HashMap::new();
    if let Some(Value::Object(map)) = options.get("imageSizes") {
        for (key, value) in map {
            let w = value.get("width").and_then(Value::as_f64).unwrap_or(0.0);
            let h = value.get("height").and_then(Value::as_f64).unwrap_or(0.0);
            if w > 0.0 && h > 0.0 {
                image_sizes.insert(key.clone(), (w, h));
            }
        }
    }
    let mut highlights = Vec::new();
    if let Some(Value::Array(items)) = options.get("highlights") {
        for item in items {
            if let Some(text) = item.as_str() {
                if !text.trim().is_empty() {
                    highlights.push(text.trim().to_string());
                }
            }
        }
    }
    let highlight_color = options
        .get("highlightColor")
        .and_then(Value::as_str)
        .unwrap_or(if background == "#131316" { "#facc1555" } else { "#fde68a" })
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
        paragraph_spacing: num("paragraphSpacing").unwrap_or(0.0),
        foreground,
        accent,
        card,
        font_family: options
            .get("fontFamily")
            .and_then(Value::as_str)
            .unwrap_or("book")
            .to_string(),
        theme_dark: background == "#131316",
        image_sizes,
        highlights,
        highlight_color,
    })
}

fn base_style(settings: &Settings) -> Style {
    Style {
        display: "block".to_string(),
        visibility: "visible".to_string(),
        position: "static".to_string(),
        float: "none".to_string(),
        color: settings.foreground.clone(),
        background_color: None,
        opacity: 1.0,
        font_size: settings.font_size,
        line_height: (settings.font_size * settings.line_height).round().max(1.0),
        font_weight: 400,
        font_style: "normal".to_string(),
        font_family: String::new(),
        font_variant: String::new(),
        font_feature_settings: String::new(),
        letter_spacing: 0.0,
        text_align: "start".to_string(),
        text_indent: Len::default(),
        text_transform: "none".to_string(),
        white_space: "normal".to_string(),
        text_decoration_line: "none".to_string(),
        text_decoration_color: None,
        text_decoration_style: "solid".to_string(),
        text_decoration_thickness: "auto".to_string(),
        text_underline_offset: "auto".to_string(),
        text_shadow: None,
        vertical_align: "baseline".to_string(),
        margin_top: Len::default(),
        margin_right: Len::default(),
        margin_bottom: Len::default(),
        margin_left: Len::default(),
        margin_top_auto: false,
        margin_right_auto: false,
        margin_bottom_auto: false,
        margin_left_auto: false,
        padding_top: Len::default(),
        padding_right: Len::default(),
        padding_bottom: Len::default(),
        padding_left: Len::default(),
        border_top_width: 0.0,
        border_right_width: 0.0,
        border_bottom_width: 0.0,
        border_left_width: 0.0,
        border_top_style: "none".to_string(),
        border_right_style: "none".to_string(),
        border_bottom_style: "none".to_string(),
        border_left_style: "none".to_string(),
        border_top_color: None,
        border_right_color: None,
        border_bottom_color: None,
        border_left_color: None,
        border_radius: 0.0,
        width: None,
        height: None,
        min_width: None,
        max_width: None,
        min_height: None,
        max_height: None,
        box_sizing: "content-box".to_string(),
        list_style_type: "disc".to_string(),
        break_before: "auto".to_string(),
        break_after: "auto".to_string(),
        break_inside: "auto".to_string(),
        orphans: 2,
        widows: 2,
        overflow: "visible".to_string(),
        content: None,
        card: settings.card.clone(),
        theme_dark: settings.theme_dark,
    }
}

fn inherit_style(parent: &Style, settings: &Settings) -> Style {
    let mut style = base_style(settings);
    style.display = "inline".to_string();
    style.visibility = parent.visibility.clone();
    style.color = parent.color.clone();
    style.font_size = parent.font_size;
    style.line_height = parent.line_height;
    style.font_weight = parent.font_weight;
    style.font_style = parent.font_style.clone();
    style.font_family = parent.font_family.clone();
    style.font_variant = parent.font_variant.clone();
    style.font_feature_settings = parent.font_feature_settings.clone();
    style.letter_spacing = parent.letter_spacing;
    style.text_align = parent.text_align.clone();
    style.text_indent = parent.text_indent;
    style.text_transform = parent.text_transform.clone();
    style.white_space = parent.white_space.clone();
    style.text_decoration_line = parent.text_decoration_line.clone();
    style.text_decoration_color = parent.text_decoration_color.clone();
    style.text_decoration_style = parent.text_decoration_style.clone();
    style.text_decoration_thickness = parent.text_decoration_thickness.clone();
    style.text_underline_offset = parent.text_underline_offset.clone();
    style.text_shadow = parent.text_shadow.clone();
    style.list_style_type = parent.list_style_type.clone();
    style.orphans = parent.orphans;
    style.widows = parent.widows;
    style
}

fn is_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "html" | "body" | "div" | "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6"
            | "blockquote" | "pre" | "ul" | "ol" | "li" | "dl" | "dt" | "dd" | "figure"
            | "figcaption" | "section" | "article" | "aside" | "header" | "footer" | "main"
            | "nav" | "address" | "fieldset" | "form" | "hr" | "table" | "thead" | "tbody"
            | "tfoot" | "tr" | "td" | "th" | "caption" | "details" | "summary" | "center"
    )
}

fn ua_defaults(node: &ArenaNode, parent: &Style, settings: &Settings) -> Style {
    let mut style = inherit_style(parent, settings);
    let tag = node.tag.as_str();
    let display = match tag {
        "li" => "list-item",
        "table" => "table",
        "thead" => "table-header-group",
        "tbody" => "table-row-group",
        "tfoot" => "table-footer-group",
        "tr" => "table-row",
        "td" | "th" => "table-cell",
        "caption" => "table-caption",
        "img" | "svg" | "input" => "inline-block",
        "html" | "body" | "div" | "section" | "article" | "aside" | "header" | "footer"
        | "main" | "nav" | "address" | "fieldset" | "form" | "figure" | "figcaption"
        | "blockquote" | "pre" | "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "ul"
        | "ol" | "dl" | "dt" | "dd" | "hr" | "details" | "summary" | "center" => "block",
        _ => {
            if is_block_tag(tag) {
                "block"
            } else {
                "inline"
            }
        }
    };
    style.display = display.to_string();
    let em_base = style.font_size;
    let em = move |n: f64| Len::px(em_base * n);
    match tag {
        "strong" | "b" => {
            if style.font_weight < 600 {
                style.font_weight = 700;
            }
        }
        "em" | "i" | "cite" | "var" | "dfn" => style.font_style = "italic".to_string(),
        "u" | "ins" => style.text_decoration_line = "underline".to_string(),
        "s" | "strike" | "del" => style.text_decoration_line = "line-through".to_string(),
        "sup" => {
            style.vertical_align = "super".to_string();
            style.font_size = (style.font_size * 0.75).max(1.0);
        }
        "sub" => {
            style.vertical_align = "sub".to_string();
            style.font_size = (style.font_size * 0.75).max(1.0);
        }
        "small" => style.font_size = (style.font_size * 0.85).max(1.0),
        "big" => style.font_size *= 1.15,
        "mark" => {
            style.background_color = Some("#fde68a".to_string());
            style.color = "#111111".to_string();
        }
        "a" => {
            if get_attr(&node.attrs, "href").is_some() {
                style.color = settings.accent.clone();
                style.text_decoration_line = "underline".to_string();
            }
        }
        "code" | "kbd" | "samp" | "tt" => style.font_family = "monospace".to_string(),
        "pre" => {
            style.font_family = "monospace".to_string();
            style.white_space = "pre-wrap".to_string();
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "center" => style.text_align = "center".to_string(),
        "h1" => {
            style.font_weight = 700;
            style.font_size *= 2.0;
            style.margin_top = em(0.67);
            style.margin_bottom = em(0.67);
        }
        "h2" => {
            style.font_weight = 700;
            style.font_size *= 1.5;
            style.margin_top = em(0.83);
            style.margin_bottom = em(0.83);
        }
        "h3" => {
            style.font_weight = 700;
            style.font_size *= 1.17;
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "h4" => {
            style.font_weight = 700;
            style.margin_top = em(1.33);
            style.margin_bottom = em(1.33);
        }
        "h5" => {
            style.font_weight = 700;
            style.font_size *= 0.83;
            style.margin_top = em(1.67);
            style.margin_bottom = em(1.67);
        }
        "h6" => {
            style.font_weight = 700;
            style.font_size *= 0.67;
            style.margin_top = em(2.33);
            style.margin_bottom = em(2.33);
        }
        "p" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "blockquote" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
            style.margin_left = em(2.5);
            style.margin_right = em(2.5);
        }
        "ul" | "ol" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
            style.padding_left = em(2.5);
            style.list_style_type = if tag == "ol" { "decimal" } else { "disc" }.to_string();
        }
        "menu" => style.list_style_type = "disc".to_string(),
        "dl" => {
            style.margin_top = em(1.0);
            style.margin_bottom = em(1.0);
        }
        "dd" => style.margin_left = em(2.5),
        "hr" => {
            style.margin_top = em(0.5);
            style.margin_bottom = em(0.5);
            style.border_top_width = 1.0;
            style.border_top_style = "solid".to_string();
            style.border_top_color = Some("currentcolor".to_string());
        }
        "table" => {
            style.margin_top = em(0.5);
            style.margin_bottom = em(0.5);
        }
        "caption" => {
            style.text_align = "center".to_string();
            style.margin_bottom = em(0.3);
        }
        "td" | "th" => {
            style.padding_top = Len::px(1.0);
            style.padding_bottom = Len::px(1.0);
            style.padding_left = Len::px(2.0);
            style.padding_right = Len::px(2.0);
            if tag == "th" {
                style.font_weight = 700;
                style.text_align = "center".to_string();
            }
        }
        _ => {}
    }
    if get_attr(&node.attrs, "hidden").is_some() {
        style.display = "none".to_string();
    }
    if let Some(align) = get_attr(&node.attrs, "align") {
        let lower = align.trim().to_ascii_lowercase();
        if matches!(lower.as_str(), "center" | "right" | "left" | "justify") {
            style.text_align = lower;
        }
    }
    if let Some(bg) = get_attr(&node.attrs, "bgcolor") {
        style.background_color = Some(bg.to_string());
    }
    if let Some(color) = get_attr(&node.attrs, "color") {
        style.color = color.to_string();
    }
    style
}

// ---------------------------------------------------------------------------
// CSS selectors

#[derive(Clone)]
enum Pseudo {
    FirstChild,
    LastChild,
    OnlyChild,
    FirstOfType,
    LastOfType,
    Empty,
    Root,
    Link,
    Not(Box<Selector>),
    Is(Vec<Selector>),
    NthChild(i32, i32),
    NthLastChild(i32, i32),
    NthOfType(i32, i32),
}

#[derive(Clone)]
struct AttrTest {
    name: String,
    op: String,
    value: String,
    insensitive: bool,
}

#[derive(Clone, Default)]
struct Compound {
    tag: Option<String>,
    id: Option<String>,
    classes: Vec<String>,
    attrs: Vec<AttrTest>,
    pseudos: Vec<Pseudo>,
}

#[derive(Clone)]
struct Selector {
    compounds: Vec<Compound>,
    combinators: Vec<char>,
    specificity: u32,
    pseudo_elem: Option<String>,
}

fn split_top_level(text: &str, sep: char) -> Vec<String> {
    let mut out = Vec::new();
    let mut start = 0usize;
    let mut paren = 0i32;
    let mut bracket = 0i32;
    let mut quote = '\0';
    let mut chars = text.char_indices().peekable();
    while let Some((i, ch)) = chars.next() {
        if quote != '\0' {
            if ch == quote {
                quote = '\0';
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = ch,
            '(' => paren += 1,
            ')' => paren -= 1,
            '[' => bracket += 1,
            ']' => bracket -= 1,
            _ if ch == sep && paren == 0 && bracket == 0 => {
                out.push(text[start..i].to_string());
                start = i + ch.len_utf8();
            }
            _ => {}
        }
    }
    out.push(text[start..].to_string());
    out
}

fn read_ident(text: &str, start: usize) -> Option<(String, usize)> {
    let mut i = start;
    for (offset, ch) in text[start..].char_indices() {
        let ok = ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' || ch == '\\' || ch as u32 >= 0x80;
        if !ok {
            break;
        }
        i = start + offset + ch.len_utf8();
    }
    if i == start {
        None
    } else {
        Some((text[start..i].to_string(), i))
    }
}

fn skip_space(text: &str, mut i: usize) -> usize {
    while i < text.len() {
        let ch = text[i..].chars().next().unwrap();
        if ch.is_whitespace() {
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    i
}

fn find_close_paren(text: &str, open: usize) -> Option<usize> {
    let mut depth = 0i32;
    let mut quote = '\0';
    for (offset, ch) in text[open..].char_indices() {
        let i = open + offset;
        if quote != '\0' {
            if ch == quote {
                quote = '\0';
            }
            continue;
        }
        match ch {
            '"' | '\'' => quote = ch,
            '(' => depth += 1,
            ')' => {
                depth -= 1;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

fn parse_nth(text: &str) -> Option<(i32, i32)> {
    let compact: String = text.chars().filter(|ch| !ch.is_whitespace()).collect::<String>().to_ascii_lowercase();
    if compact == "odd" {
        return Some((2, 1));
    }
    if compact == "even" {
        return Some((2, 0));
    }
    if let Some((a_text, b_text)) = compact.split_once('n') {
        let a = if a_text.is_empty() || a_text == "+" {
            1
        } else if a_text == "-" {
            -1
        } else {
            a_text.parse::<i32>().ok()?
        };
        let b = if b_text.is_empty() {
            0
        } else {
            b_text.parse::<i32>().ok()?
        };
        return Some((a, b));
    }
    compact.parse::<i32>().ok().map(|b| (0, b))
}

fn parse_compound(text: &str, start: usize) -> Option<(Compound, usize, Option<String>, u32)> {
    let mut i = start;
    let mut compound = Compound::default();
    let mut specificity = 0u32;
    let mut pseudo_elem: Option<String> = None;
    if text[i..].starts_with('*') {
        i += 1;
    } else if let Some((ident, next)) = read_ident(text, i) {
        compound.tag = Some(ident.to_ascii_lowercase());
        specificity += 1;
        i = next;
    }
    let mut consumed = i > start;
    while i < text.len() {
        let ch = text[i..].chars().next().unwrap();
        match ch {
            '.' => {
                let (ident, next) = read_ident(text, i + 1)?;
                compound.classes.push(ident);
                specificity += 10;
                i = next;
                consumed = true;
            }
            '#' => {
                let (ident, next) = read_ident(text, i + 1)?;
                compound.id = Some(ident);
                specificity += 100;
                i = next;
                consumed = true;
            }
            '[' => {
                let close = text[i + 1..].find(']')? + i + 1;
                let inner = text[i + 1..close].trim();
                let mut op = "exists".to_string();
                let mut name_end = 0usize;
                for (offset, c) in inner.char_indices() {
                    if c == '=' || c == '~' || c == '|' || c == '^' || c == '$' || c == '*' {
                        break;
                    }
                    if !c.is_whitespace() {
                        name_end = offset + c.len_utf8();
                    }
                }
                let name = inner[..name_end].trim().to_ascii_lowercase();
                if name.is_empty() {
                    return None;
                }
                let rest = inner[name_end..].trim();
                let mut value = String::new();
                let mut insensitive = false;
                if !rest.is_empty() {
                    if rest.starts_with("~=") || rest.starts_with("|=") || rest.starts_with("^=") || rest.starts_with("$=") || rest.starts_with("*=") {
                        op = rest[..2].to_string();
                        value = rest[2..].trim().to_string();
                    } else if rest.starts_with('=') {
                        op = "=".to_string();
                        value = rest[1..].trim().to_string();
                    } else {
                        return None;
                    }
                    value = value.trim_end().to_string();
                    if value.len() >= 2 && ((value.starts_with('"') && value.ends_with('"')) || (value.starts_with('\'') && value.ends_with('\''))) {
                        value = value[1..value.len() - 1].to_string();
                    }
                    let lower = value.to_ascii_lowercase();
                    if lower.ends_with(" i") || lower.ends_with(" s") {
                        insensitive = lower.ends_with(" i");
                        value = value[..value.len() - 2].trim().to_string();
                    }
                }
                compound.attrs.push(AttrTest { name, op, value, insensitive });
                specificity += 10;
                i = close + 1;
                consumed = true;
            }
            ':' => {
                let double = text[i + 1..].starts_with(':');
                let mut at = i + if double { 2 } else { 1 };
                let (ident, next) = read_ident(text, at)?;
                let name = ident.to_ascii_lowercase();
                at = next;
                if double || matches!(name.as_str(), "before" | "after") {
                    if name == "before" || name == "after" {
                        pseudo_elem = Some(name);
                        i = at;
                        consumed = true;
                        continue;
                    }
                    return None;
                }
                match name.as_str() {
                    "first-child" => {
                        compound.pseudos.push(Pseudo::FirstChild);
                        specificity += 10;
                    }
                    "last-child" => {
                        compound.pseudos.push(Pseudo::LastChild);
                        specificity += 10;
                    }
                    "only-child" => {
                        compound.pseudos.push(Pseudo::OnlyChild);
                        specificity += 10;
                    }
                    "first-of-type" => {
                        compound.pseudos.push(Pseudo::FirstOfType);
                        specificity += 10;
                    }
                    "last-of-type" => {
                        compound.pseudos.push(Pseudo::LastOfType);
                        specificity += 10;
                    }
                    "empty" => {
                        compound.pseudos.push(Pseudo::Empty);
                        specificity += 10;
                    }
                    "root" => {
                        compound.pseudos.push(Pseudo::Root);
                        specificity += 10;
                    }
                    "link" | "any-link" => {
                        compound.pseudos.push(Pseudo::Link);
                        specificity += 10;
                    }
                    "not" | "is" | "where" => {
                        if text[at..].chars().next() != Some('(') {
                            return None;
                        }
                        let close = find_close_paren(text, at)?;
                        let inner_text = &text[at + 1..close];
                        let parts = split_top_level(inner_text, ',');
                        let mut inner = Vec::new();
                        let mut max_spec = 0u32;
                        for part in parts {
                            let trimmed = part.trim();
                            if trimmed.is_empty() {
                                continue;
                            }
                            let parsed = parse_selector(trimmed)?;
                            max_spec = max_spec.max(parsed.specificity);
                            inner.push(parsed);
                        }
                        if inner.is_empty() {
                            return None;
                        }
                        if name == "not" {
                            let one = inner.remove(0);
                            specificity += one.specificity;
                            compound.pseudos.push(Pseudo::Not(Box::new(one)));
                        } else if name == "is" {
                            specificity += max_spec;
                            compound.pseudos.push(Pseudo::Is(inner));
                        } else {
                            compound.pseudos.push(Pseudo::Is(inner));
                        }
                        at = close + 1;
                    }
                    "nth-child" | "nth-last-child" | "nth-of-type" | "nth-last-of-type" => {
                        if text[at..].chars().next() != Some('(') {
                            return None;
                        }
                        let close = find_close_paren(text, at)?;
                        let (a, b) = parse_nth(&text[at + 1..close])?;
                        let pseudo = match name.as_str() {
                            "nth-child" => Pseudo::NthChild(a, b),
                            "nth-last-child" => Pseudo::NthLastChild(a, b),
                            _ => Pseudo::NthOfType(a, b),
                        };
                        compound.pseudos.push(pseudo);
                        specificity += 10;
                        at = close + 1;
                    }
                    _ => return None,
                }
                i = at;
                consumed = true;
            }
            _ => break,
        }
    }
    if !consumed {
        return None;
    }
    Some((compound, i, pseudo_elem, specificity))
}

fn parse_selector(raw: &str) -> Option<Selector> {
    let input = raw.trim();
    if input.is_empty() || input.len() > 4096 {
        return None;
    }
    let mut compounds = Vec::new();
    let mut combinators = Vec::new();
    let mut specificity = 0u32;
    let mut pseudo_elem = None;
    let mut i = 0usize;
    while i < input.len() {
        i = skip_space(input, i);
        if i >= input.len() {
            break;
        }
        if !compounds.is_empty() {
            let ch = input[i..].chars().next().unwrap();
            if matches!(ch, '>' | '+' | '~') {
                combinators.push(ch);
                i = skip_space(input, i + 1);
            } else {
                combinators.push(' ');
            }
        }
        let (compound, next, pseudo, spec) = parse_compound(input, i)?;
        if !compound.tag.is_some() && compound.id.is_none() && compound.classes.is_empty() && compound.attrs.is_empty() && compound.pseudos.is_empty() {
            return None;
        }
        compounds.push(compound);
        specificity += spec;
        if pseudo.is_some() {
            pseudo_elem = pseudo;
        }
        i = next;
        if i < input.len() {
            let ch = input[i..].chars().next().unwrap();
            if !(ch.is_whitespace() || matches!(ch, '>' | '+' | '~')) {
                return None;
            }
        }
    }
    if compounds.is_empty() || compounds.len() > 32 || combinators.len() + 1 != compounds.len() {
        return None;
    }
    Some(Selector { compounds, combinators, specificity, pseudo_elem })
}

fn element_siblings<'a>(arena: &'a Arena, node_id: usize) -> Option<&'a [usize]> {
    let parent = arena.nodes[node_id].parent?;
    Some(&arena.nodes[parent].children)
}

fn attribute_matches(node: &ArenaNode, test: &AttrTest) -> bool {
    let actual = match get_attr(&node.attrs, &test.name) {
        Some(value) => value,
        None => return false,
    };
    if test.op == "exists" {
        return true;
    }
    let left = if test.insensitive { actual.to_ascii_lowercase() } else { actual.to_string() };
    let right = if test.insensitive { test.value.to_ascii_lowercase() } else { test.value.clone() };
    match test.op.as_str() {
        "=" => left == right,
        "~=" => left.split_whitespace().any(|part| part == right),
        "|=" => left == right || left.starts_with(&format!("{right}-")),
        "^=" => !right.is_empty() && left.starts_with(&right),
        "$=" => !right.is_empty() && left.ends_with(&right),
        "*=" => !right.is_empty() && left.contains(&right),
        _ => false,
    }
}

fn matches_pseudo(arena: &Arena, node_id: usize, pseudo: &Pseudo) -> bool {
    let node = &arena.nodes[node_id];
    match pseudo {
        Pseudo::Root => node.parent.map(|p| arena.nodes[p].tag == "#document").unwrap_or(true),
        Pseudo::Empty => node.children.iter().all(|child| {
            let child_node = &arena.nodes[*child];
            child_node.is_text && child_node.text.trim().is_empty()
        }),
        Pseudo::Link => {
            node.tag == "a" && get_attr(&node.attrs, "href").is_some()
        }
        Pseudo::Not(selector) => !matches_selector(arena, node_id, selector, true),
        Pseudo::Is(list) => list.iter().any(|selector| matches_selector(arena, node_id, selector, true)),
        Pseudo::FirstChild | Pseudo::LastChild | Pseudo::OnlyChild | Pseudo::NthChild(_, _) | Pseudo::NthLastChild(_, _) => {
            let Some(siblings) = element_siblings(arena, node_id) else {
                return false;
            };
            let elements: Vec<usize> = siblings
                .iter()
                .copied()
                .filter(|id| !arena.nodes[*id].is_text)
                .collect();
            let Some(pos) = elements.iter().position(|id| *id == node_id) else {
                return false;
            };
            let len = elements.len();
            match pseudo {
                Pseudo::FirstChild => pos == 0,
                Pseudo::LastChild => pos + 1 == len,
                Pseudo::OnlyChild => len == 1,
                Pseudo::NthChild(a, b) => nth_matches(pos as i32 + 1, *a, *b),
                Pseudo::NthLastChild(a, b) => nth_matches((len - pos) as i32, *a, *b),
                _ => false,
            }
        }
        Pseudo::FirstOfType | Pseudo::LastOfType | Pseudo::NthOfType(_, _) => {
            let Some(siblings) = element_siblings(arena, node_id) else {
                return false;
            };
            let elements: Vec<usize> = siblings
                .iter()
                .copied()
                .filter(|id| !arena.nodes[*id].is_text && arena.nodes[*id].tag == node.tag)
                .collect();
            let Some(pos) = elements.iter().position(|id| *id == node_id) else {
                return false;
            };
            match pseudo {
                Pseudo::FirstOfType => pos == 0,
                Pseudo::LastOfType => pos + 1 == elements.len(),
                Pseudo::NthOfType(a, b) => nth_matches(pos as i32 + 1, *a, *b),
                _ => false,
            }
        }
    }
}

fn nth_matches(index: i32, a: i32, b: i32) -> bool {
    if a == 0 {
        index == b
    } else {
        let diff = index - b;
        diff % a == 0 && diff / a >= 0
    }
}

fn matches_compound(arena: &Arena, node_id: usize, compound: &Compound) -> bool {
    let node = &arena.nodes[node_id];
    if node.is_text {
        return false;
    }
    if let Some(tag) = &compound.tag {
        if &node.tag != tag {
            return false;
        }
    }
    if let Some(id) = &compound.id {
        if get_attr(&node.attrs, "id") != Some(id.as_str()) {
            return false;
        }
    }
    if !compound.classes.is_empty() {
        let classes = get_attr(&node.attrs, "class").unwrap_or("");
        for class in &compound.classes {
            if !classes.split_whitespace().any(|name| name == class) {
                return false;
            }
        }
    }
    for attr in &compound.attrs {
        if !attribute_matches(node, attr) {
            return false;
        }
    }
    for pseudo in &compound.pseudos {
        if !matches_pseudo(arena, node_id, pseudo) {
            return false;
        }
    }
    true
}

fn matches_at(arena: &Arena, node_id: usize, selector: &Selector, index: usize) -> bool {
    if !matches_compound(arena, node_id, &selector.compounds[index]) {
        return false;
    }
    if index == 0 {
        return true;
    }
    let combinator = selector.combinators[index - 1];
    match combinator {
        '>' => {
            let Some(parent) = arena.nodes[node_id].parent else {
                return false;
            };
            !arena.nodes[parent].is_text && matches_at(arena, parent, selector, index - 1)
        }
        ' ' => {
            let mut cursor = arena.nodes[node_id].parent;
            while let Some(parent) = cursor {
                if !arena.nodes[parent].is_text && matches_at(arena, parent, selector, index - 1) {
                    return true;
                }
                cursor = arena.nodes[parent].parent;
            }
            false
        }
        '+' | '~' => {
            let Some(siblings) = element_siblings(arena, node_id) else {
                return false;
            };
            let Some(pos) = siblings.iter().position(|id| *id == node_id) else {
                return false;
            };
            if combinator == '+' {
                let mut cursor = pos;
                while cursor > 0 {
                    cursor -= 1;
                    let id = siblings[cursor];
                    if !arena.nodes[id].is_text {
                        return matches_at(arena, id, selector, index - 1);
                    }
                }
                false
            } else {
                let mut cursor = pos;
                while cursor > 0 {
                    cursor -= 1;
                    let id = siblings[cursor];
                    if !arena.nodes[id].is_text && matches_at(arena, id, selector, index - 1) {
                        return true;
                    }
                }
                false
            }
        }
        _ => false,
    }
}

fn matches_selector(arena: &Arena, node_id: usize, selector: &Selector, include_pseudo: bool) -> bool {
    if arena.nodes[node_id].is_text {
        return false;
    }
    if selector.pseudo_elem.is_some() && !include_pseudo {
        return false;
    }
    if let Some(last) = selector.compounds.last() {
        matches_at(arena, node_id, selector, selector.compounds.len() - 1) && !last.classes.is_empty() || matches_at(arena, node_id, selector, selector.compounds.len() - 1)
    } else {
        false
    }
}

fn selector_matches_element(arena: &Arena, node_id: usize, selector: &Selector, pseudo: Option<&str>) -> Option<u32> {
    let sel_pseudo = selector.pseudo_elem.as_deref();
    if sel_pseudo != pseudo {
        return None;
    }
    if matches_at(arena, node_id, selector, selector.compounds.len() - 1) {
        Some(selector.specificity)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Stylesheet parsing and cascade

#[derive(Clone)]
struct Decl {
    name: String,
    value: String,
    important: bool,
}

#[derive(Clone)]
struct Rule {
    selectors: Vec<Selector>,
    decls: Vec<Decl>,
    order: usize,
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

fn find_matching_brace(css: &str, open: usize) -> usize {
    let mut depth = 0i32;
    let mut quote = '\0';
    let mut i = open;
    while i < css.len() {
        let ch = css[i..].chars().next().unwrap();
        if quote != '\0' {
            if ch == quote {
                quote = '\0';
            }
            i += ch.len_utf8();
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = ch;
        } else if ch == '{' {
            depth += 1;
        } else if ch == '}' {
            depth -= 1;
            if depth == 0 {
                return i;
            }
        }
        i += ch.len_utf8();
    }
    css.len()
}

fn parse_decls(body: &str) -> Vec<Decl> {
    let mut out = Vec::new();
    for part in split_top_level(body, ';') {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Some(colon) = trimmed.find(':') else {
            continue;
        };
        let name = trimmed[..colon].trim().to_ascii_lowercase();
        let mut value = trimmed[colon + 1..].trim().to_string();
        if name.is_empty() || value.is_empty() {
            continue;
        }
        let lower = value.to_ascii_lowercase();
        let important = lower.ends_with("!important");
        if important {
            let cut = value.len() - "!important".len();
            value = value[..cut].trim().to_string();
        }
        out.push(Decl { name, value, important });
    }
    out
}

fn parse_rules_into(css: &str, settings: &Settings, rules: &mut Vec<Rule>, order: &mut usize) {
    let bytes = css.as_bytes();
    let mut i = 0usize;
    while i < css.len() {
        while i < css.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= css.len() {
            break;
        }
        if css[i..].starts_with('@') {
            let start = i;
            let mut at = i + 1;
            while at < css.len() {
                let ch = css[at..].chars().next().unwrap();
                if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
                    at += ch.len_utf8();
                } else {
                    break;
                }
            }
            let name = css[start + 1..at].to_ascii_lowercase();
            let prelude_start = at;
            while at < css.len() && bytes[at] != b'{' && bytes[at] != b';' {
                at += 1;
            }
            if at >= css.len() {
                break;
            }
            if bytes[at] == b';' {
                i = at + 1;
                continue;
            }
            let close = find_matching_brace(css, at);
            let body = &css[at + 1..close.min(css.len())];
            match name.as_str() {
                "media" => {
                    let prelude = css[prelude_start..at].trim();
                    if media_matches(prelude, settings) {
                        parse_rules_into(body, settings, rules, order);
                    }
                }
                "supports" | "layer" | "container" | "document" => {
                    parse_rules_into(body, settings, rules, order);
                }
                _ => {}
            }
            i = close + 1;
            continue;
        }
        let Some(open_rel) = css[i..].find('{') else {
            break;
        };
        let open = i + open_rel;
        let selector_text = css[i..open].trim();
        let close = find_matching_brace(css, open);
        let body = &css[open + 1..close.min(css.len())];
        i = close + 1;
        if selector_text.is_empty() {
            continue;
        }
        let mut selectors = Vec::new();
        for part in split_top_level(selector_text, ',') {
            if let Some(selector) = parse_selector(part.trim()) {
                selectors.push(selector);
            }
        }
        if selectors.is_empty() {
            continue;
        }
        let decls = parse_decls(body);
        if decls.is_empty() {
            continue;
        }
        rules.push(Rule { selectors, decls, order: *order });
        *order += 1;
    }
}

fn media_matches(media: &str, settings: &Settings) -> bool {
    let text = media.trim().to_ascii_lowercase();
    if text.is_empty() {
        return true;
    }
    let clauses: Vec<&str> = text.split(',').map(|part| part.trim()).filter(|part| !part.is_empty()).collect();
    if clauses.is_empty() {
        return true;
    }
    clauses.into_iter().any(|clause| {
        let mut body = clause;
        let negated = body.starts_with("not ");
        if negated {
            body = body[3..].trim_start();
        }
        let only_print = body.split_whitespace().any(|w| w == "print")
            && !body.split_whitespace().any(|w| w == "screen" || w == "all");
        let only_speech = body.split_whitespace().any(|w| w == "speech")
            && !body.split_whitespace().any(|w| w == "screen" || w == "all" || w == "print");
        if only_print || only_speech {
            return negated;
        }
        let mut ok = true;
        let bytes = body.as_bytes();
        let mut i = 0usize;
        while i < bytes.len() {
            if bytes[i] == b'(' {
                if let Some(rel) = body[i + 1..].find(')') {
                    let inner = &body[i + 1..i + 1 + rel];
                    if let Some((name, value)) = inner.split_once(':') {
                        let name = name.trim();
                        let value = value.trim();
                        if name == "prefers-color-scheme" {
                            let scheme = if settings.theme_dark { "dark" } else { "light" };
                            if value != scheme && value != "no-preference" {
                                ok = false;
                            }
                        } else if name == "max-width" {
                            let limit = parse_media_px(value);
                            if settings.width > limit {
                                ok = false;
                            }
                        } else if name == "min-width" {
                            let limit = parse_media_px(value);
                            if settings.width < limit {
                                ok = false;
                            }
                        } else if name == "max-height" {
                            let limit = parse_media_px(value);
                            if settings.height > limit {
                                ok = false;
                            }
                        } else if name == "min-height" {
                            let limit = parse_media_px(value);
                            if settings.height < limit {
                                ok = false;
                            }
                        }
                    }
                    i = i + 1 + rel + 1;
                    continue;
                }
            }
            i += 1;
        }
        if negated { !ok } else { ok }
    })
}

fn parse_media_px(value: &str) -> f64 {
    let trimmed = value.trim().to_ascii_lowercase();
    if let Some(rest) = trimmed.strip_suffix("em").or_else(|| trimmed.strip_suffix("rem")) {
        return rest.trim().parse::<f64>().unwrap_or(0.0) * 16.0;
    }
    if let Some(rest) = trimmed.strip_suffix("pt") {
        return rest.trim().parse::<f64>().unwrap_or(0.0) * 4.0 / 3.0;
    }
    if let Some(rest) = trimmed.strip_suffix("px") {
        return rest.trim().parse::<f64>().unwrap_or(0.0);
    }
    trimmed.parse::<f64>().unwrap_or(0.0)
}

fn parse_style_len(raw: &str, font_size: f64, root_font_size: f64, width: f64, height: f64) -> Option<Len> {
    let text = raw.trim().to_ascii_lowercase();
    if text == "0" {
        return Some(Len::default());
    }
    if text == "auto" {
        return None;
    }
    let split = text
        .char_indices()
        .find(|(_, ch)| !(ch.is_ascii_digit() || matches!(ch, '.' | '+' | '-')))
        .map(|(i, _)| i)
        .unwrap_or(text.len());
    let number = text[..split].parse::<f64>().ok()?;
    if !number.is_finite() {
        return None;
    }
    let unit = &text[split..];
    match unit {
        "" | "px" => Some(Len::px(number)),
        "pt" => Some(Len::px(number * 4.0 / 3.0)),
        "pc" => Some(Len::px(number * 16.0)),
        "in" => Some(Len::px(number * 96.0)),
        "cm" => Some(Len::px(number * 37.795_275_6)),
        "mm" => Some(Len::px(number * 3.779_527_56)),
        "em" => Some(Len::px(number * font_size)),
        "rem" => Some(Len::px(number * root_font_size)),
        "ex" => Some(Len::px(number * font_size * 0.5)),
        "ch" => Some(Len::px(number * font_size * 0.6)),
        "%" => Some(Len { px: 0.0, pct: number / 100.0 }),
        "vw" => Some(Len::px(number / 100.0 * width)),
        "vh" => Some(Len::px(number / 100.0 * height)),
        "vmin" => Some(Len::px(number / 100.0 * width.min(height))),
        "vmax" => Some(Len::px(number / 100.0 * width.max(height))),
        _ => None,
    }
}

fn parse_font_size(raw: &str, parent_size: f64, settings: &Settings) -> Option<f64> {
    let text = raw.trim().to_ascii_lowercase();
    let keyword = match text.as_str() {
        "xx-small" => 0.6,
        "x-small" => 0.7,
        "small" => 0.8,
        "medium" => 1.0,
        "large" => 1.2,
        "x-large" => 1.5,
        "xx-large" => 2.0,
        "smaller" => 0.85,
        "larger" => 1.2,
        _ => 0.0,
    };
    if keyword > 0.0 {
        return Some((parent_size * keyword).max(1.0));
    }
    let scale = settings.font_size / 16.0;
    let parsed = parse_style_len(&text, parent_size, settings.font_size, settings.width, settings.height)?;
    let size = if parsed.pct > 0.0 {
        parent_size * parsed.pct
    } else {
        parsed.px * scale
    };
    if size > 0.0 { Some(size) } else { None }
}

fn split_tokens(value: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut paren = 0i32;
    let mut quote = '\0';
    for ch in value.chars() {
        if quote != '\0' {
            current.push(ch);
            if ch == quote {
                quote = '\0';
            }
            continue;
        }
        match ch {
            '"' | '\'' => {
                quote = ch;
                current.push(ch);
            }
            '(' => {
                paren += 1;
                current.push(ch);
            }
            ')' => {
                paren -= 1;
                current.push(ch);
            }
            _ if ch.is_whitespace() && paren == 0 => {
                if !current.is_empty() {
                    out.push(std::mem::take(&mut current));
                }
            }
            _ => current.push(ch),
        }
    }
    if !current.is_empty() {
        out.push(current);
    }
    out
}

fn looks_like_color(token: &str) -> bool {
    let lower = token.trim().to_ascii_lowercase();
    lower.starts_with('#')
        || lower.starts_with("rgb(")
        || lower.starts_with("rgba(")
        || lower.starts_with("hsl(")
        || lower.starts_with("hsla(")
        || lower == "transparent"
        || lower == "currentcolor"
        || lower == "inherit"
        || matches!(
            lower.as_str(),
            "black" | "white" | "red" | "green" | "blue" | "gray" | "grey" | "yellow"
                | "orange" | "purple" | "pink" | "brown" | "silver" | "navy" | "teal"
                | "maroon" | "olive" | "lime" | "aqua" | "fuchsia" | "cyan" | "magenta"
        )
}

fn resolve_vars(value: &str, vars: &HashMap<String, String>, depth: usize) -> String {
    if depth > 8 || !value.contains("var(") {
        return value.to_string();
    }
    let mut out = String::new();
    let mut rest = value;
    while let Some(at) = rest.find("var(") {
        out.push_str(&rest[..at]);
        let after = &rest[at + 4..];
        let mut level = 1i32;
        let mut close = after.len();
        for (i, ch) in after.char_indices() {
            if ch == '(' {
                level += 1;
            } else if ch == ')' {
                level -= 1;
                if level == 0 {
                    close = i;
                    break;
                }
            }
        }
        let inner = &after[..close];
        let (name, fallback) = inner.split_once(',').map(|(a, b)| (a.trim(), b.trim())).unwrap_or((inner.trim(), ""));
        let replacement = vars.get(name).map(|s| s.as_str()).unwrap_or(fallback);
        out.push_str(&resolve_vars(replacement, vars, depth + 1));
        rest = if close + 1 <= after.len() { &after[close + 1..] } else { "" };
    }
    out.push_str(rest);
    resolve_vars(&out, vars, depth + 1)
}

fn parse_border_width(token: &str, settings: &Settings) -> Option<f64> {
    match token.trim().to_ascii_lowercase().as_str() {
        "thin" => Some(1.0),
        "medium" => Some(3.0),
        "thick" => Some(5.0),
        _ => parse_style_len(token, settings.font_size, settings.font_size, settings.width, settings.height)
            .map(|v| v.resolve(settings.width).max(0.0)),
    }
}

fn color_value(token: &str, current: &str) -> Option<Option<String>> {
    let lower = token.trim().to_ascii_lowercase();
    if lower == "inherit" || lower == "currentcolor" {
        return Some(Some(current.to_string()));
    }
    if lower == "transparent" || lower == "none" {
        return Some(None);
    }
    if looks_like_color(token) {
        return Some(Some(token.trim().to_string()));
    }
    None
}

fn expand_four<T: Clone>(parts: &[T]) -> [T; 4] {
    if parts.len() == 1 {
        [parts[0].clone(), parts[0].clone(), parts[0].clone(), parts[0].clone()]
    } else if parts.len() == 2 {
        [parts[0].clone(), parts[1].clone(), parts[0].clone(), parts[1].clone()]
    } else if parts.len() == 3 {
        [parts[0].clone(), parts[1].clone(), parts[2].clone(), parts[1].clone()]
    } else {
        [
            parts[0].clone(),
            parts.get(1).cloned().unwrap_or_else(|| parts[0].clone()),
            parts.get(2).cloned().unwrap_or_else(|| parts[0].clone()),
            parts.get(3).cloned().unwrap_or_else(|| parts[0].clone()),
        ]
    }
}

fn apply_decl(style: &mut Style, name: &str, raw: &str, parent: &Style, settings: &Settings) {
    let value = raw.trim();
    if value.is_empty() {
        return;
    }
    let lower = value.to_ascii_lowercase();
    let font_size = style.font_size;
    let length = |text: &str| parse_style_len(text, font_size, settings.font_size, settings.width, settings.height);
    let parent_length = |text: &str| parse_style_len(text, parent.font_size, settings.font_size, settings.width, settings.height);
    match name {
        "display" => {
            let mapped = match lower.as_str() {
                "flex" | "grid" | "flow-root" | "inline-flex" | "inline-grid" => "block",
                "inline-table" => "table",
                "contents" => "inline",
                "block" | "inline" | "inline-block" | "list-item" | "table" | "table-row"
                | "table-cell" | "table-caption" | "none" | "table-row-group"
                | "table-header-group" | "table-footer-group" => lower.as_str(),
                _ => return,
            };
            style.display = mapped.to_string();
        }
        "visibility" => {
            if lower == "hidden" || lower == "collapse" {
                style.visibility = "hidden".to_string();
            } else if lower == "visible" {
                style.visibility = "visible".to_string();
            }
        }
        "position" => {
            if matches!(lower.as_str(), "static" | "relative" | "absolute" | "fixed") {
                style.position = lower;
            }
        }
        "float" => {
            if matches!(lower.as_str(), "left" | "right" | "none") {
                style.float = lower;
            }
        }
        "color" => {
            if let Some(Some(color)) = color_value(value, &style.color) {
                style.color = color;
            }
        }
        "background-color" => {
            if let Some(color) = color_value(value, &style.color) {
                style.background_color = color;
            }
        }
        "background" => {
            let lower = value.to_ascii_lowercase();
            if lower == "none" || lower == "transparent" {
                style.background_color = None;
            } else if let Some(Some(color)) = color_value(value, &style.color) {
                style.background_color = Some(color);
            } else {
                for token in split_tokens(value) {
                    if let Some(Some(color)) = color_value(&token, &style.color) {
                        style.background_color = Some(color);
                        break;
                    }
                }
            }
        }
        "opacity" => {
            if let Ok(n) = value.parse::<f64>() {
                style.opacity = n.clamp(0.0, 1.0);
            }
        }
        "font-size" => {
            if let Some(size) = parse_font_size(value, parent.font_size, settings) {
                style.font_size = size;
            }
        }
        "line-height" => { /* reader typography applies its own line height */ }
        "font-weight" => match lower.as_str() {
            "normal" => style.font_weight = 400,
            "bold" => style.font_weight = 700,
            "bolder" => style.font_weight = if style.font_weight < 600 { 700 } else { 900 },
            "lighter" => style.font_weight = if style.font_weight < 600 { 300 } else { 400 },
            _ => {
                if let Ok(n) = value.parse::<u32>() {
                    if (1..=1000).contains(&n) {
                        style.font_weight = n;
                    }
                }
            }
        },
        "font-style" => {
            if lower == "italic" || lower.starts_with("oblique") {
                style.font_style = "italic".to_string();
            } else if lower == "normal" {
                style.font_style = "normal".to_string();
            }
        }
        "font-family" => style.font_family = value.to_string(),
        "font" => {
            let tokens = split_tokens(value);
            let mut i = 0usize;
            while i < tokens.len() {
                let token = tokens[i].to_ascii_lowercase();
                if token == "italic" || token.starts_with("oblique") {
                    style.font_style = "italic".to_string();
                } else if token == "bold" {
                    style.font_weight = 700;
                } else if token == "normal" || token == "small-caps" {
                    if token == "small-caps" {
                        style.font_variant = "small-caps".to_string();
                    }
                } else if let Ok(n) = token.parse::<u32>() {
                    if (100..=1000).contains(&n) {
                        style.font_weight = n;
                    }
                } else {
                    break;
                }
                i += 1;
            }
            if i < tokens.len() {
                let size_token = &tokens[i];
                let size_part = size_token.split('/').next().unwrap_or(size_token);
                if let Some(size) = parse_font_size(size_part, parent.font_size, settings) {
                    style.font_size = size;
                    i += 1;
                    if i < tokens.len() {
                        style.font_family = tokens[i..].join(" ");
                    }
                }
            }
        }
        "font-variant" => style.font_variant = value.to_string(),
        "font-feature-settings" => style.font_feature_settings = value.to_string(),
        "letter-spacing" => {
            if lower == "normal" {
                style.letter_spacing = 0.0;
            } else if let Some(len) = length(value) {
                style.letter_spacing = len.resolve(style.font_size);
            }
        }
        "text-align" => {
            if matches!(lower.as_str(), "center" | "right" | "left" | "justify" | "start" | "end") {
                style.text_align = lower;
            }
        }
        "text-indent" => {
            if let Some(len) = length(value) {
                style.text_indent = len;
            }
        }
        "text-transform" => {
            if matches!(lower.as_str(), "uppercase" | "lowercase" | "capitalize" | "none") {
                style.text_transform = lower;
            }
        }
        "white-space" => {
            if matches!(lower.as_str(), "pre" | "pre-wrap" | "pre-line" | "nowrap" | "normal") {
                style.white_space = lower;
            }
        }
        "text-decoration" | "text-decoration-line" => {
            let tokens = split_tokens(value);
            let mut lines = Vec::new();
            let mut color = None;
            let mut deco_style = None;
            for token in &tokens {
                let lower_token = token.to_ascii_lowercase();
                match lower_token.as_str() {
                    "none" => lines.clear(),
                    "underline" | "line-through" | "overline" => lines.push(lower_token),
                    "solid" | "double" | "dotted" | "dashed" | "wavy" => deco_style = Some(lower_token),
                    _ => {
                        if let Some(Some(c)) = color_value(token, &style.color) {
                            color = Some(c);
                        }
                    }
                }
            }
            if name == "text-decoration-line" {
                style.text_decoration_line = if lines.is_empty() { "none".to_string() } else { lines.join(" ") };
            } else if tokens.iter().any(|t| t.eq_ignore_ascii_case("none")) {
                style.text_decoration_line = "none".to_string();
            } else if !lines.is_empty() {
                style.text_decoration_line = lines.join(" ");
            }
            if let Some(c) = color {
                style.text_decoration_color = Some(c);
            }
            if let Some(s) = deco_style {
                style.text_decoration_style = s;
            }
        }
        "text-decoration-color" => {
            if let Some(color) = color_value(value, &style.color) {
                style.text_decoration_color = color;
            }
        }
        "text-decoration-style" => {
            if matches!(lower.as_str(), "solid" | "double" | "dotted" | "dashed" | "wavy") {
                style.text_decoration_style = lower;
            }
        }
        "text-decoration-thickness" => {
            if lower == "auto" || lower == "from-font" {
                style.text_decoration_thickness = lower;
            } else if let Some(len) = length(value) {
                style.text_decoration_thickness = format!("{}", len.resolve(style.font_size));
            }
        }
        "text-underline-offset" => {
            if lower == "auto" {
                style.text_underline_offset = lower;
            } else if let Some(len) = length(value) {
                style.text_underline_offset = format!("{}", len.resolve(style.font_size));
            }
        }
        "text-shadow" => {
            style.text_shadow = if lower == "none" { None } else { Some(value.to_string()) };
        }
        "vertical-align" => {
            if matches!(lower.as_str(), "baseline" | "super" | "sub" | "text-top" | "text-bottom" | "middle") {
                style.vertical_align = lower;
            } else if let Some(len) = length(value) {
                style.vertical_align = format!("{}", len.resolve(style.line_height));
            }
        }
        "margin" | "margin-inline" | "margin-block" => {
            let tokens = split_tokens(value);
            if tokens.is_empty() {
                return;
            }
            let mut expanded = if name == "margin" {
                expand_four(&tokens)
            } else if tokens.len() == 1 {
                [tokens[0].clone(), tokens[0].clone(), tokens[0].clone(), tokens[0].clone()]
            } else {
                [tokens[0].clone(), tokens[1].clone(), tokens[0].clone(), tokens[1].clone()]
            };
            if name == "margin" && tokens.len() > 4 {
                expanded = [tokens[0].clone(), tokens[0].clone(), tokens[0].clone(), tokens[0].clone()];
            }
            let sides = ["top", "right", "bottom", "left"];
            for (side, token) in sides.iter().zip(expanded.iter()) {
                if token.eq_ignore_ascii_case("auto") {
                    match *side {
                        "top" => style.margin_top_auto = true,
                        "right" => style.margin_right_auto = true,
                        "bottom" => style.margin_bottom_auto = true,
                        _ => style.margin_left_auto = true,
                    }
                } else if let Some(len) = length(token) {
                    match *side {
                        "top" => { style.margin_top = len; style.margin_top_auto = false; }
                        "right" => { style.margin_right = len; style.margin_right_auto = false; }
                        "bottom" => { style.margin_bottom = len; style.margin_bottom_auto = false; }
                        _ => { style.margin_left = len; style.margin_left_auto = false; }
                    }
                }
            }
        }
        "margin-top" | "margin-right" | "margin-bottom" | "margin-left" => {
            let side = &name[7..];
            if lower == "auto" {
                match side {
                    "top" => style.margin_top_auto = true,
                    "right" => style.margin_right_auto = true,
                    "bottom" => style.margin_bottom_auto = true,
                    _ => style.margin_left_auto = true,
                }
            } else if let Some(len) = length(value) {
                match side {
                    "top" => { style.margin_top = len; style.margin_top_auto = false; }
                    "right" => { style.margin_right = len; style.margin_right_auto = false; }
                    "bottom" => { style.margin_bottom = len; style.margin_bottom_auto = false; }
                    _ => { style.margin_left = len; style.margin_left_auto = false; }
                }
            }
        }
        "padding" | "padding-inline" | "padding-block" => {
            let tokens = split_tokens(value);
            if tokens.is_empty() {
                return;
            }
            let expanded = if name == "padding" {
                expand_four(&tokens)
            } else if tokens.len() == 1 {
                [tokens[0].clone(), tokens[0].clone(), tokens[0].clone(), tokens[0].clone()]
            } else {
                [tokens[0].clone(), tokens[1].clone(), tokens[0].clone(), tokens[1].clone()]
            };
            let sides = ["top", "right", "bottom", "left"];
            for (side, token) in sides.iter().zip(expanded.iter()) {
                if let Some(len) = length(token) {
                    match *side {
                        "top" => style.padding_top = len,
                        "right" => style.padding_right = len,
                        "bottom" => style.padding_bottom = len,
                        _ => style.padding_left = len,
                    }
                }
            }
        }
        "padding-top" | "padding-right" | "padding-bottom" | "padding-left" => {
            if let Some(len) = length(value) {
                match &name[8..] {
                    "top" => style.padding_top = len,
                    "right" => style.padding_right = len,
                    "bottom" => style.padding_bottom = len,
                    _ => style.padding_left = len,
                }
            }
        }
        "border" | "border-top" | "border-right" | "border-bottom" | "border-left" => {
            let sides: Vec<&str> = if name == "border" {
                vec!["top", "right", "bottom", "left"]
            } else {
                vec![&name[7..]]
            };
            let mut width: Option<f64> = None;
            let mut bstyle: Option<String> = None;
            let mut color: Option<Option<String>> = None;
            for token in split_tokens(value) {
                let lower_token = token.to_ascii_lowercase();
                if lower_token == "none" || lower_token == "hidden" {
                    bstyle = Some("none".to_string());
                    width = Some(0.0);
                } else if matches!(lower_token.as_str(), "solid" | "dashed" | "dotted" | "double" | "groove" | "ridge" | "inset" | "outset") {
                    bstyle = Some(lower_token);
                } else if let Some(w) = parse_border_width(&token, settings) {
                    width = Some(w);
                } else if let Some(c) = color_value(&token, &style.color) {
                    color = Some(c);
                }
            }
            for side in sides {
                match side {
                    "top" => {
                        if let Some(w) = width { style.border_top_width = w; }
                        if let Some(s) = &bstyle { style.border_top_style = s.clone(); }
                        if let Some(c) = &color { style.border_top_color = c.clone(); }
                    }
                    "right" => {
                        if let Some(w) = width { style.border_right_width = w; }
                        if let Some(s) = &bstyle { style.border_right_style = s.clone(); }
                        if let Some(c) = &color { style.border_right_color = c.clone(); }
                    }
                    "bottom" => {
                        if let Some(w) = width { style.border_bottom_width = w; }
                        if let Some(s) = &bstyle { style.border_bottom_style = s.clone(); }
                        if let Some(c) = &color { style.border_bottom_color = c.clone(); }
                    }
                    _ => {
                        if let Some(w) = width { style.border_left_width = w; }
                        if let Some(s) = &bstyle { style.border_left_style = s.clone(); }
                        if let Some(c) = &color { style.border_left_color = c.clone(); }
                    }
                }
            }
        }
        "border-width" => {
            let tokens = split_tokens(value);
            let expanded = expand_four(&tokens);
            let widths = [
                parse_border_width(&expanded[0], settings),
                parse_border_width(&expanded[1], settings),
                parse_border_width(&expanded[2], settings),
                parse_border_width(&expanded[3], settings),
            ];
            if let Some(w) = widths[0] { style.border_top_width = w; }
            if let Some(w) = widths[1] { style.border_right_width = w; }
            if let Some(w) = widths[2] { style.border_bottom_width = w; }
            if let Some(w) = widths[3] { style.border_left_width = w; }
        }
        "border-style" => {
            let tokens = split_tokens(&lower);
            let expanded = expand_four(&tokens);
            style.border_top_style = expanded[0].clone();
            style.border_right_style = expanded[1].clone();
            style.border_bottom_style = expanded[2].clone();
            style.border_left_style = expanded[3].clone();
        }
        "border-color" => {
            let tokens = split_tokens(value);
            let expanded = expand_four(&tokens);
            style.border_top_color = color_value(&expanded[0], &style.color).flatten();
            style.border_right_color = color_value(&expanded[1], &style.color).flatten();
            style.border_bottom_color = color_value(&expanded[2], &style.color).flatten();
            style.border_left_color = color_value(&expanded[3], &style.color).flatten();
        }
        "border-top-width" | "border-right-width" | "border-bottom-width" | "border-left-width" => {
            if let Some(w) = parse_border_width(value, settings) {
                match &name[7..name.len() - 6] {
                    "top" => style.border_top_width = w,
                    "right" => style.border_right_width = w,
                    "bottom" => style.border_bottom_width = w,
                    _ => style.border_left_width = w,
                }
            }
        }
        "border-top-style" | "border-right-style" | "border-bottom-style" | "border-left-style" => {
            match &name[7..name.len() - 6] {
                "top" => style.border_top_style = lower,
                "right" => style.border_right_style = lower,
                "bottom" => style.border_bottom_style = lower,
                _ => style.border_left_style = lower,
            }
        }
        "border-top-color" | "border-right-color" | "border-bottom-color" | "border-left-color" => {
            if let Some(c) = color_value(value, &style.color) {
                match &name[7..name.len() - 6] {
                    "top" => style.border_top_color = c,
                    "right" => style.border_right_color = c,
                    "bottom" => style.border_bottom_color = c,
                    _ => style.border_left_color = c,
                }
            }
        }
        "border-radius" => {
            if let Some(len) = length(value.split('/').next().unwrap_or(value)) {
                style.border_radius = len.resolve(style.font_size);
            }
        }
        "width" => {
            style.width = if lower == "auto" { None } else { length(value) };
        }
        "height" => {
            style.height = if lower == "auto" { None } else { length(value) };
        }
        "min-width" => style.min_width = if lower == "auto" { None } else { length(value) },
        "max-width" => style.max_width = if lower == "none" || lower == "auto" { None } else { length(value) },
        "min-height" => style.min_height = if lower == "auto" { None } else { length(value) },
        "max-height" => style.max_height = if lower == "none" || lower == "auto" { None } else { length(value) },
        "box-sizing" => {
            if lower == "border-box" || lower == "content-box" {
                style.box_sizing = lower;
            }
        }
        "list-style" | "list-style-type" | "list-style-position" => {
            if name == "list-style-position" {
                if lower == "inside" || lower == "outside" {
                    // list-style-position stored implicitly (markers stay outside)
                }
            } else {
                for token in split_tokens(&lower) {
                    if !token.starts_with("url(") && (token == "none" || token.chars().all(|c| c.is_ascii_alphabetic() || c == '-')) {
                        style.list_style_type = token;
                    }
                }
            }
        }
        "break-before" | "page-break-before" => {
            if matches!(lower.as_str(), "page" | "always" | "left" | "right" | "avoid" | "auto" | "avoid-page") {
                style.break_before = match lower.as_str() {
                    "always" => "page".to_string(),
                    "avoid-page" => "avoid".to_string(),
                    _ => lower,
                };
            }
        }
        "break-after" | "page-break-after" => {
            if matches!(lower.as_str(), "page" | "always" | "left" | "right" | "avoid" | "auto" | "avoid-page") {
                style.break_after = match lower.as_str() {
                    "always" => "page".to_string(),
                    "avoid-page" => "avoid".to_string(),
                    _ => lower,
                };
            }
        }
        "break-inside" | "page-break-inside" => {
            if matches!(lower.as_str(), "auto" | "avoid" | "avoid-page" | "avoid-column") {
                style.break_inside = if lower == "auto" { "auto".to_string() } else { "avoid".to_string() };
            }
        }
        "orphans" => {
            if let Ok(n) = value.parse::<u32>() {
                if n > 0 { style.orphans = n; }
            }
        }
        "widows" => {
            if let Ok(n) = value.parse::<u32>() {
                if n > 0 { style.widows = n; }
            }
        }
        "overflow" | "overflow-x" | "overflow-y" => {
            if matches!(lower.as_str(), "hidden" | "clip" | "scroll" | "auto") {
                style.overflow = "hidden".to_string();
            } else if lower == "visible" {
                style.overflow = "visible".to_string();
            }
        }
        "content" => {
            let mut out = String::new();
            for token in split_tokens(value) {
                let token = token.trim();
                if (token.starts_with('"') && token.ends_with('"')) || (token.starts_with('\'') && token.ends_with('\'')) {
                    if token.len() >= 2 {
                        out.push_str(&token[1..token.len() - 1]);
                    }
                } else if token == "open-quote" {
                    out.push('“');
                } else if token == "close-quote" {
                    out.push('”');
                }
            }
            style.content = Some(out);
        }
        _ => {
            let _ = parent_length;
        }
    }
}

fn collect_matched(arena: &Arena, node_id: usize, rules: &[Rule], pseudo: Option<&str>) -> Vec<(u8, u32, u64, Decl)> {
    let mut entries: Vec<(u8, u32, u64, Decl)> = Vec::new();
    for rule in rules {
        let mut best: Option<u32> = None;
        for selector in &rule.selectors {
            if let Some(spec) = selector_matches_element(arena, node_id, selector, pseudo) {
                best = Some(best.map_or(spec, |old| old.max(spec)));
            }
        }
        if let Some(spec) = best {
            for (index, decl) in rule.decls.iter().enumerate() {
                entries.push((
                    if decl.important { 1 } else { 0 },
                    spec,
                    (rule.order as u64) * 8192 + index as u64,
                    decl.clone(),
                ));
            }
        }
    }
    if pseudo.is_none() {
        if let Some(inline) = get_attr(&arena.nodes[node_id].attrs, "style") {
            for (index, decl) in parse_decls(inline).into_iter().enumerate() {
                entries.push((
                    if decl.important { 1 } else { 0 },
                    100_000,
                    2_000_000_000 + index as u64,
                    decl,
                ));
            }
        }
    }
    entries.sort_by(|a, b| (a.0, a.1, a.2).cmp(&(b.0, b.1, b.2)));
    entries
}

fn finish_style(style: &mut Style, node: &ArenaNode, parent: &Style, settings: &Settings, is_pseudo: bool) {
    if !is_pseudo {
        style.line_height = (style.font_size * settings.line_height).round().max(1.0);
        if settings.font_family != "book"
            && !matches!(node.tag.as_str(), "code" | "pre" | "kbd" | "samp" | "tt")
            && !settings.font_family.is_empty()
        {
            style.font_family = settings.font_family.clone();
        }
        if settings.paragraph_spacing > 0.0 && node.tag == "p" {
            let extra = (settings.font_size * settings.line_height).max(1.0) * settings.paragraph_spacing;
            style.margin_bottom = Len::px(style.margin_bottom.px + extra);
        }
        // Keep explicit colors readable against the reader theme.
        let parent_bg = parent.background_color.clone();
        let _ = parent_bg;
        if style.theme_dark {
            if style.background_color.is_some() {
                let lower = style.background_color.as_deref().unwrap_or("").to_ascii_lowercase();
                if matches!(lower.as_str(), "#fff" | "#ffffff" | "white") {
                    style.background_color = Some(style.card.clone());
                }
            }
        }
    }
}

struct NodeStyles {
    styles: Vec<Option<Style>>,
    before: Vec<Option<(Style, String)>>,
    after: Vec<Option<(Style, String)>>,
}

fn compute_styles(arena: &Arena, rules: &[Rule], settings: &Settings) -> NodeStyles {
    let len = arena.nodes.len();
    let mut out = NodeStyles {
        styles: vec![None; len],
        before: vec![None; len],
        after: vec![None; len],
    };
    let base = base_style(settings);
    let root_base = base.clone();
    fn visit(
        arena: &Arena,
        node_id: usize,
        rules: &[Rule],
        settings: &Settings,
        parent_style: &Style,
        parent_vars: &HashMap<String, String>,
        out: &mut NodeStyles,
        is_document: bool,
    ) {
        if arena.nodes[node_id].is_text {
            return;
        }
        let node = &arena.nodes[node_id];
        let style;
        let mut vars = parent_vars.clone();
        if is_document {
            style = parent_style.clone();
        } else if node.tag == "html" || node.tag == "body" {
            let mut s = ua_defaults(node, parent_style, settings);
            let entries = collect_matched(arena, node_id, rules, None);
            for (_, _, _, decl) in &entries {
                if decl.name.starts_with("--") {
                    vars.insert(decl.name.clone(), resolve_vars(&decl.value, &vars, 0));
                }
            }
            for (_, _, _, decl) in &entries {
                if decl.name.starts_with("--") {
                    continue;
                }
                let value = resolve_vars(&decl.value, &vars, 0);
                apply_decl(&mut s, &decl.name, &value, parent_style, settings);
            }
            finish_style(&mut s, node, parent_style, settings, false);
            style = s;
        } else {
            let mut s = ua_defaults(node, parent_style, settings);
            let entries = collect_matched(arena, node_id, rules, None);
            for (_, _, _, decl) in &entries {
                if decl.name.starts_with("--") {
                    vars.insert(decl.name.clone(), resolve_vars(&decl.value, &vars, 0));
                }
            }
            for (_, _, _, decl) in &entries {
                if decl.name.starts_with("--") {
                    continue;
                }
                let value = resolve_vars(&decl.value, &vars, 0);
                apply_decl(&mut s, &decl.name, &value, parent_style, settings);
            }
            finish_style(&mut s, node, parent_style, settings, false);
            // Pseudo elements before/after.
            for (pseudo_name, slot) in [("before", 0), ("after", 1)] {
                let entries = collect_matched(arena, node_id, rules, Some(pseudo_name));
                if entries.is_empty() {
                    continue;
                }
                let mut ps = inherit_style(&s, settings);
                ps.display = "inline".to_string();
                for (_, _, _, decl) in &entries {
                    let value = resolve_vars(&decl.value, &vars, 0);
                    apply_decl(&mut ps, &decl.name, &value, &s, settings);
                }
                ps.line_height = (ps.font_size * settings.line_height).round().max(1.0);
                let pseudo_content = ps.content.clone();
                if let Some(content) = pseudo_content {
                    if !content.is_empty() {
                        if slot == 0 {
                            out.before[node_id] = Some((ps, content));
                        } else {
                            out.after[node_id] = Some((ps, content));
                        }
                    }
                }
            }
            style = s;
        }
        out.styles[node_id] = Some(style.clone());
        for child in &node.children {
            visit(arena, *child, rules, settings, &style, &vars, out, false);
        }
    }
    visit(arena, 0, rules, settings, &root_base, &HashMap::new(), &mut out, true);
    out
}

// ---------------------------------------------------------------------------
// Inline content and measurement

#[derive(Clone)]
enum InlineOut {
    Text {
        text: String,
        style: usize,
        highlight: Option<String>,
    },
    Group {
        style: usize,
        href: Option<String>,
        highlight: Option<String>,
        children: Vec<InlineOut>,
    },
    Br {
        style: usize,
    },
    Image {
        src: String,
        alt: String,
        width: f64,
        height: f64,
        style: usize,
    },
    Ruby {
        base: Vec<InlineOut>,
        rt: String,
        style: usize,
    },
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
            // Split surrogate pairs only if explicitly requested (rare).
            out.push(ch);
        }
        units += len;
        if units >= to {
            break;
        }
    }
    out
}

fn inline_length(node: &InlineOut) -> usize {
    match node {
        InlineOut::Text { text, .. } => utf16_len(text),
        InlineOut::Br { .. } => 1,
        InlineOut::Image { .. } => 1,
        InlineOut::Ruby { base, rt, .. } => {
            base.iter().map(inline_length).sum::<usize>() + utf16_len(rt)
        }
        InlineOut::Group { children, .. } => children.iter().map(inline_length).sum(),
    }
}

fn has_inline_image(nodes: &[InlineOut]) -> bool {
    nodes.iter().any(|node| match node {
        InlineOut::Image { .. } => true,
        InlineOut::Group { children, .. } => has_inline_image(children),
        InlineOut::Ruby { base, .. } => has_inline_image(base),
        _ => false,
    })
}

fn contains_image(arena: &Arena, node_id: usize) -> bool {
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

fn contains_block_child(arena: &Arena, node_styles: &NodeStyles, node_id: usize) -> bool {
    let node = &arena.nodes[node_id];
    for child in &node.children {
        let child_node = &arena.nodes[*child];
        if child_node.is_text {
            continue;
        }
        if let Some(style) = &node_styles.styles[*child] {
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

fn resolve_image_size(
    settings: &Settings,
    src: &str,
    attrs: &[(String, String)],
    style: &Style,
    available_width: f64,
    available_height: f64,
) -> (f64, f64) {
    let numeric_attr = |value: Option<&str>| -> Option<f64> {
        let raw = value?.trim();
        let lower = raw.to_ascii_lowercase();
        let cleaned = lower.strip_suffix("px").unwrap_or(&lower);
        cleaned.parse::<f64>().ok().filter(|n| n.is_finite() && *n > 0.0)
    };
    let attr_len = |value: Option<&str>, base: f64| -> Option<f64> {
        let raw = value?.trim().to_ascii_lowercase();
        if let Some(rest) = raw.strip_suffix('%') {
            return rest.trim().parse::<f64>().ok().map(|n| n / 100.0 * base);
        }
        numeric_attr(Some(&raw))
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
    // CSS width:auto / height:auto are already None. If negative, clamp.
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

fn style_for_node<'a>(
    node_styles: &'a NodeStyles,
    node_id: usize,
    fallback: &'a Style,
) -> &'a Style {
    node_styles.styles[node_id].as_ref().unwrap_or(fallback)
}

fn inline_images_fit(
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

struct InlineCtx {
    pending_space: bool,
    has_content: bool,
    last_break: bool,
    plain: String,
    anchors: Vec<(String, usize)>,
    settings: Settings,
}

fn append_plain_and_text(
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

fn transform_text(value: &str, mode: &str) -> String {
    match mode {
        "uppercase" => value.to_uppercase(),
        "lowercase" => value.to_lowercase(),
        _ => value.to_string(),
    }
}

fn append_text_node(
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
fn visit_inline_node(
    node_id: usize,
    parent_style: &Style,
    parent_style_idx: usize,
    link_href: Option<&str>,
    arena: &Arena,
    node_styles: &NodeStyles,
    builder: &mut Builder,
    ctx: &mut InlineCtx,
    out: &mut Vec<InlineOut>,
) {
    let node = &arena.nodes[node_id];
    if node.is_text {
        append_text_node(&node.text, parent_style, parent_style_idx, out, ctx);
        return;
    }
    let style = node_styles.styles[node_id].as_ref().unwrap_or(parent_style);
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
                &ctx.settings,
                src,
                &node.attrs,
                style,
                builder.current_width,
                ctx.settings.height,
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
            visit_inline_node(*child, style, style_idx, link_href, arena, node_styles, builder, ctx, &mut base);
        }
        out.push(InlineOut::Ruby { base, rt: rt.clone(), style: style_idx });
        ctx.plain.push_str(&rt);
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

fn apply_highlights(
    nodes: Vec<InlineOut>,
    plain: &str,
    highlights: &[String],
    color: &str,
) -> Vec<InlineOut> {
    if highlights.is_empty() || plain.is_empty() {
        return nodes;
    }
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for text in highlights {
        let needle = text.trim();
        if needle.is_empty() {
            continue;
        }
        let mut search_from = 0usize;
        while let Some(found) = plain[search_from..].find(needle) {
            let byte_at = search_from + found;
            let start = utf16_len(&plain[..byte_at]);
            let end = start + utf16_len(needle);
            if !ranges.iter().any(|(rs, re)| start < *re && end > *rs) {
                ranges.push((start, end));
                break;
            }
            search_from = byte_at + needle.len();
            if search_from >= plain.len() {
                break;
            }
        }
    }
    if ranges.is_empty() {
        return nodes;
    }
    ranges.sort_by_key(|range| range.0);
    fn visit(nodes: Vec<InlineOut>, ranges: &[(usize, usize)], cursor: &mut usize, color: &str) -> Vec<InlineOut> {
        let mut out = Vec::new();
        for node in nodes {
            let start = *cursor;
            let end = start + inline_length(&node);
            *cursor = end;
            let overlapping: Vec<&(usize, usize)> = ranges
                .iter()
                .filter(|(rs, re)| *rs < end && *re > start)
                .collect();
            if overlapping.is_empty() {
                out.push(node);
                continue;
            }
            match node {
                InlineOut::Text { text, style, .. } => {
                    let len = utf16_len(&text);
                    let mut local = 0usize;
                    for (rs, re) in &overlapping {
                        let from = rs.saturating_sub(start).min(len);
                        let to = re.saturating_sub(start).min(len);
                        if to <= from {
                            continue;
                        }
                        if from > local {
                            let piece = slice_utf16(&text, local, from);
                            if !piece.is_empty() {
                                out.push(InlineOut::Text { text: piece, style, highlight: None });
                            }
                        }
                        let inner = slice_utf16(&text, from, to);
                        if !inner.is_empty() {
                            out.push(InlineOut::Text {
                                text: inner,
                                style,
                                highlight: Some(color.to_string()),
                            });
                        }
                        local = to;
                    }
                    if local < len {
                        let piece = slice_utf16(&text, local, len);
                        if !piece.is_empty() {
                            out.push(InlineOut::Text { text: piece, style, highlight: None });
                        }
                    }
                }
                InlineOut::Group { style, href, highlight, children } => {
                    let highlight = highlight.or_else(|| Some(color.to_string()));
                    let mut child_cursor = start;
                    let transformed = visit(children, ranges, &mut child_cursor, color);
                    out.push(InlineOut::Group {
                        style,
                        href,
                        highlight,
                        children: transformed,
                    });
                }
                other => out.push(other),
            }
        }
        out
    }
    let mut cursor = 0usize;
    visit(nodes, &ranges, &mut cursor, color)
}

// ---------------------------------------------------------------------------
// Builder output structures

struct MarkerOut {
    x: f64,
    y: f64,
    width: f64,
    text: String,
    style: usize,
}

struct BlockOut {
    id: String,
    tag: String,
    style: usize,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    line_height: f64,
    lines: Vec<LineOut>,
    plain: String,
    nodes: Vec<InlineOut>,
    marker: Option<MarkerOut>,
    hidden: bool,
    keep_with_next: bool,
    break_before: String,
    break_after: String,
    break_inside: String,
    orphans: u32,
    widows: u32,
}

#[derive(Clone)]
struct LineOut {
    y: f64,
    height: f64,
    start: usize,
    end: usize,
    text: String,
}

struct BoxOut {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    style: usize,
    hidden: bool,
}

struct ImageOut {
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    src: String,
    alt: String,
    href: Option<String>,
    style: usize,
    hidden: bool,
}

struct Unit {
    line: bool,
    y: f64,
    height: f64,
    block: usize,
    line_index: usize,
    line_count: usize,
    char_start: usize,
    char_end: usize,
    break_before: String,
    break_after: String,
    keep_with_next: bool,
    orphans: u32,
    widows: u32,
    avoid_group: Option<usize>,
}

#[derive(Clone)]
struct RequestOut {
    id: String,
    width: f64,
    style: usize,
    plain: String,
    nodes: Vec<InlineOut>,
}

enum MeasureMode {
    Collect,
    Measured(HashMap<String, measure::MeasuredBlock>),
}

struct Builder {
    styles: Vec<String>,
    style_map: HashMap<String, usize>,
    blocks: Vec<BlockOut>,
    boxes: Vec<BoxOut>,
    images: Vec<ImageOut>,
    anchors: Vec<(String, f64)>,
    units: Vec<Unit>,
    max_bottom: f64,
    current_width: f64,
    measure_mode: MeasureMode,
    requests: Vec<RequestOut>,
}

impl Builder {
    fn new(width: f64, measure_mode: MeasureMode) -> Self {
        Builder {
            styles: Vec::new(),
            style_map: HashMap::new(),
            blocks: Vec::new(),
            boxes: Vec::new(),
            images: Vec::new(),
            anchors: Vec::new(),
            units: Vec::new(),
            max_bottom: 1.0,
            current_width: width,
            measure_mode,
            requests: Vec::new(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn resolve_lines(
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

    fn intern_style(&mut self, style: &Style) -> usize {
        let json = style_json(style);
        if let Some(index) = self.style_map.get(&json) {
            return *index;
        }
        let index = self.styles.len();
        self.styles.push(json.clone());
        self.style_map.insert(json, index);
        index
    }

    fn note_bottom(&mut self, y: f64, height: f64) {
        let bottom = y + height;
        if bottom > self.max_bottom {
            self.max_bottom = bottom;
        }
    }
}

fn push_i64(out: &mut String, value: i64) {
    out.push_str(&value.to_string());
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

fn style_json(style: &Style) -> String {
    let mut out = String::with_capacity(900);
    out.push_str("{\"display\":");
    push_json_string(&mut out, &style.display);
    out.push_str(",\"visibility\":");
    push_json_string(&mut out, &style.visibility);
    out.push_str(",\"position\":");
    push_json_string(&mut out, &style.position);
    out.push_str(",\"float\":");
    push_json_string(&mut out, &style.float);
    out.push_str(",\"color\":");
    push_json_string(&mut out, &style.color);
    out.push_str(",\"backgroundColor\":");
    match &style.background_color {
        Some(color) => push_json_string(&mut out, color),
        None => out.push_str("null"),
    }
    out.push_str(",\"backgroundImage\":null,\"opacity\":");
    push_num(&mut out, style.opacity);
    out.push_str(",\"fontSize\":");
    push_num(&mut out, style.font_size);
    out.push_str(",\"lineHeight\":");
    push_num(&mut out, style.line_height);
    out.push_str(",\"fontWeight\":");
    push_i64(&mut out, style.font_weight as i64);
    out.push_str(",\"fontStyle\":");
    push_json_string(&mut out, &style.font_style);
    out.push_str(",\"fontFamily\":");
    push_json_string(&mut out, &style.font_family);
    out.push_str(",\"fontVariant\":");
    push_json_string(&mut out, &style.font_variant);
    out.push_str(",\"fontFeatureSettings\":");
    push_json_string(&mut out, &style.font_feature_settings);
    out.push_str(",\"letterSpacing\":");
    push_num(&mut out, style.letter_spacing);
    out.push_str(",\"textAlign\":");
    push_json_string(&mut out, &style.text_align);
    out.push_str(",\"textTransform\":");
    push_json_string(&mut out, &style.text_transform);
    out.push_str(",\"whiteSpace\":");
    push_json_string(&mut out, &style.white_space);
    out.push_str(",\"textIndent\":{\"px\":");
    push_num(&mut out, style.text_indent.px);
    out.push_str(",\"pct\":");
    push_num(&mut out, style.text_indent.pct);
    out.push_str("},\"textDecorationLine\":");
    push_json_string(&mut out, &style.text_decoration_line);
    out.push_str(",\"textDecorationColor\":");
    match &style.text_decoration_color {
        Some(color) => push_json_string(&mut out, color),
        None => out.push_str("null"),
    }
    out.push_str(",\"textDecorationStyle\":");
    push_json_string(&mut out, &style.text_decoration_style);
    out.push_str(",\"textDecorationThickness\":");
    if style.text_decoration_thickness == "auto" || style.text_decoration_thickness == "from-font" {
        match style.text_decoration_thickness.as_str() {
            "auto" => out.push_str("\"auto\""),
            _ => out.push_str("\"from-font\""),
        }
    } else {
        out.push_str(&style.text_decoration_thickness);
    }
    out.push_str(",\"textUnderlineOffset\":");
    if style.text_underline_offset == "auto" {
        out.push_str("\"auto\"");
    } else {
        out.push_str(&style.text_underline_offset);
    }
    out.push_str(",\"textShadow\":");
    match &style.text_shadow {
        Some(shadow) => push_json_string(&mut out, shadow),
        None => out.push_str("null"),
    }
    out.push_str(",\"verticalAlign\":");
    if matches!(style.vertical_align.as_str(), "baseline" | "super" | "sub" | "text-top" | "text-bottom" | "middle") {
        push_json_string(&mut out, &style.vertical_align);
    } else {
        out.push_str(&style.vertical_align);
    }
    out.push_str(",\"borderTopWidth\":");
    push_num(&mut out, style.border_top_width);
    out.push_str(",\"borderRightWidth\":");
    push_num(&mut out, style.border_right_width);
    out.push_str(",\"borderBottomWidth\":");
    push_num(&mut out, style.border_bottom_width);
    out.push_str(",\"borderLeftWidth\":");
    push_num(&mut out, style.border_left_width);
    out.push_str(",\"borderTopStyle\":");
    push_json_string(&mut out, &style.border_top_style);
    out.push_str(",\"borderRightStyle\":");
    push_json_string(&mut out, &style.border_right_style);
    out.push_str(",\"borderBottomStyle\":");
    push_json_string(&mut out, &style.border_bottom_style);
    out.push_str(",\"borderLeftStyle\":");
    push_json_string(&mut out, &style.border_left_style);
    out.push_str(",\"borderTopColor\":");
    match &style.border_top_color {
        Some(c) => push_json_string(&mut out, c),
        None => out.push_str("null"),
    }
    out.push_str(",\"borderRightColor\":");
    match &style.border_right_color {
        Some(c) => push_json_string(&mut out, c),
        None => out.push_str("null"),
    }
    out.push_str(",\"borderBottomColor\":");
    match &style.border_bottom_color {
        Some(c) => push_json_string(&mut out, c),
        None => out.push_str("null"),
    }
    out.push_str(",\"borderLeftColor\":");
    match &style.border_left_color {
        Some(c) => push_json_string(&mut out, c),
        None => out.push_str("null"),
    }
    out.push_str(",\"borderRadius\":");
    push_num(&mut out, style.border_radius);
    out.push_str(",\"overflow\":");
    push_json_string(&mut out, &style.overflow);
    out.push_str(",\"width\":");
    push_opt_len(&mut out, style.width);
    out.push_str(",\"height\":");
    push_opt_len(&mut out, style.height);
    out.push_str(",\"marginTop\":");
    push_len(&mut out, style.margin_top);
    out.push_str(",\"marginRight\":");
    push_len(&mut out, style.margin_right);
    out.push_str(",\"marginBottom\":");
    push_len(&mut out, style.margin_bottom);
    out.push_str(",\"marginLeft\":");
    push_len(&mut out, style.margin_left);
    out.push_str(",\"paddingTop\":");
    push_len(&mut out, style.padding_top);
    out.push_str(",\"paddingRight\":");
    push_len(&mut out, style.padding_right);
    out.push_str(",\"paddingBottom\":");
    push_len(&mut out, style.padding_bottom);
    out.push_str(",\"paddingLeft\":");
    push_len(&mut out, style.padding_left);
    out.push_str(",\"listStyleType\":");
    push_json_string(&mut out, &style.list_style_type);
    out.push('}');
    out
}

fn push_len(out: &mut String, len: Len) {
    out.push_str("{\"px\":");
    push_num(out, len.px);
    out.push_str(",\"pct\":");
    push_num(out, len.pct);
    out.push('}');
}

fn push_opt_len(out: &mut String, len: Option<Len>) {
    match len {
        Some(len) => push_len(out, len),
        None => out.push_str("null"),
    }
}

fn inline_json(node: &InlineOut, out: &mut String) {
    match node {
        InlineOut::Text { text, style, highlight } => {
            out.push_str("{\"type\":\"text\",\"text\":");
            push_json_string(out, text);
            out.push_str(",\"style\":");
            push_i64(out, *style as i64);
            if let Some(color) = highlight {
                out.push_str(",\"highlight\":");
                push_json_string(out, color);
            }
            out.push('}');
        }
        InlineOut::Group { style, href, highlight, children } => {
            out.push_str("{\"type\":\"group\",\"style\":");
            push_i64(out, *style as i64);
            if let Some(href) = href {
                out.push_str(",\"href\":");
                push_json_string(out, href);
            }
            if let Some(color) = highlight {
                out.push_str(",\"highlight\":");
                push_json_string(out, color);
            }
            out.push_str(",\"children\":[");
            for (index, child) in children.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                inline_json(child, out);
            }
            out.push_str("]}");
        }
        InlineOut::Br { style } => {
            out.push_str("{\"type\":\"br\",\"style\":");
            push_i64(out, *style as i64);
            out.push('}');
        }
        InlineOut::Image { src, alt, width, height, style } => {
            out.push_str("{\"type\":\"image\",\"src\":");
            push_json_string(out, src);
            out.push_str(",\"alt\":");
            push_json_string(out, alt);
            out.push_str(",\"width\":");
            push_num(out, *width);
            out.push_str(",\"height\":");
            push_num(out, *height);
            out.push_str(",\"style\":");
            push_i64(out, *style as i64);
            out.push('}');
        }
        InlineOut::Ruby { base, rt, style } => {
            out.push_str("{\"type\":\"ruby\",\"rt\":");
            push_json_string(out, rt);
            out.push_str(",\"style\":");
            push_i64(out, *style as i64);
            out.push_str(",\"base\":[");
            for (index, child) in base.iter().enumerate() {
                if index > 0 {
                    out.push(',');
                }
                inline_json(child, out);
            }
            out.push_str("]}");
        }
    }
}

// ---------------------------------------------------------------------------
// Layout

struct Cursor {
    y: f64,
    prev_margin_bottom: f64,
}

struct Metrics {
    margin_top: f64,
    margin_right: f64,
    margin_bottom: f64,
    margin_left: f64,
    margin_left_auto: bool,
    margin_right_auto: bool,
    padding_top: f64,
    padding_right: f64,
    padding_bottom: f64,
    padding_left: f64,
    border_top: f64,
    border_right: f64,
    border_bottom: f64,
    border_left: f64,
    width: f64,
    content_width: f64,
}

fn attr_length(raw: &str, base: f64) -> Option<f64> {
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

fn border_width(width: f64, style: &str) -> f64 {
    if style == "none" || style == "hidden" {
        0.0
    } else {
        width.max(0.0)
    }
}

fn box_metrics(style: &Style, attrs: &[(String, String)], parent_width: f64, is_root: bool) -> Metrics {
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

fn has_box_decoration(style: &Style) -> bool {
    style.background_color.is_some()
        || (style.border_top_width > 0.0 && style.border_top_style != "none" && style.border_top_style != "hidden")
        || (style.border_right_width > 0.0 && style.border_right_style != "none" && style.border_right_style != "hidden")
        || (style.border_bottom_width > 0.0 && style.border_bottom_style != "none" && style.border_bottom_style != "hidden")
        || (style.border_left_width > 0.0 && style.border_left_style != "none" && style.border_left_style != "hidden")
}

struct MarkerSpec {
    text: String,
    width: f64,
    style: Style,
}

fn to_alpha(mut value: i32) -> String {
    let mut out = String::new();
    while value > 0 {
        value -= 1;
        let ch = (b'a' + (value % 26) as u8) as char;
        out.insert(0, ch);
        value /= 26;
    }
    out
}

fn to_roman(mut value: i32) -> String {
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

fn to_chinese_number(value: i32) -> String {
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

fn marker_for_list(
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
fn layout_children(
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
    let parent_style = node_styles.styles[parent_id]
        .clone()
        .unwrap_or_else(|| base_style(settings));
    let parent_style_idx = builder.intern_style(&parent_style);
    let mut inline_buffer: Vec<usize> = Vec::new();
    let children = arena.nodes[parent_id].children.clone();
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
            &parent_style,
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
    for child_id in children {
        let child = &arena.nodes[child_id];
        if child.is_text {
            inline_buffer.push(child_id);
            continue;
        }
        let child_style = node_styles.styles[child_id]
            .as_ref()
            .unwrap_or_else(|| &parent_style);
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
            let marker_style = if is_list { &parent_style } else { child_style };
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

// flush_inline without the marker closure bug; callers use this wrapper.
#[allow(clippy::too_many_arguments)]
fn flush_inline_marked(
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
        settings: settings.clone(),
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
            builder,
            &mut ctx,
            &mut nodes,
        );
    }
    if let Some(href) = link_href {
        if !nodes.is_empty() {
            let mut link_style = parent_style.clone();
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
    let nodes = apply_highlights(nodes, &plain, &settings.highlights, &settings.highlight_color);
    let block_index = builder.blocks.len();
    let id = format!("b{}", block_index + 1);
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
fn layout_box(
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
        Some(style) => style.clone(),
        None => return,
    };
    if style.display == "none" {
        return;
    }
    let attrs = node.attrs.clone();
    let metrics = box_metrics(&style, &attrs, parent_width, node.tag == "body");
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
    let box_index = if has_box_decoration(&style) {
        let style_idx = builder.intern_style(&style);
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
    if let Some(id) = get_attr(&attrs, "id").or_else(|| get_attr(&attrs, "name")) {
        if !id.is_empty() {
            builder.anchors.push((id.to_string(), box_y));
        }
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
    let mut inner_height = explicit_height.unwrap_or(content_height);
    if let Some(min_height) = style.min_height {
        inner_height = inner_height.max(min_height.resolve(parent_width));
    }
    if let Some(max_height) = style.max_height {
        inner_height = inner_height.min(max_height.resolve(parent_width));
    }
    let pad_border_y = metrics.border_top
        + metrics.padding_top
        + metrics.padding_bottom
        + metrics.border_bottom;
    let box_height = (inner_height + pad_border_y).max(pad_border_y.min(1.0));
    if let Some(index) = box_index {
        builder.boxes[index].height = box_height;
    }
    if node.children.is_empty() && box_height > 0.5 {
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
fn layout_block_image(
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
        Some(style) => style.clone(),
        None => return,
    };
    let Some(src) = get_attr(&node.attrs, "src") else {
        return;
    };
    let attrs = node.attrs.clone();
    let metrics = box_metrics(&style, &attrs, parent_width, false);
    let size_width = (parent_width - metrics.margin_left - metrics.margin_right - metrics.padding_left - metrics.padding_right).max(1.0);
    let (image_width, image_height) = resolve_image_size(
        settings,
        src,
        &attrs,
        &style,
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
    let style_idx = builder.intern_style(&style);
    if has_box_decoration(&style) {
        builder.boxes.push(BoxOut {
            x: box_x,
            y,
            width: outer_width,
            height: draw_height,
            style: style_idx,
            hidden: style.visibility == "hidden",
        });
    }
    let id = get_attr(&attrs, "id")
        .or_else(|| get_attr(&attrs, "name"))
        .map(|s| s.to_string())
        .unwrap_or_else(|| format!("img{}", builder.images.len() + 1));
    if let Some(anchor_id) = get_attr(&attrs, "id").or_else(|| get_attr(&attrs, "name")) {
        if !anchor_id.is_empty() {
            builder.anchors.push((anchor_id.to_string(), y));
        }
    }
    let alt = get_attr(&attrs, "alt").unwrap_or("").to_string();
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
    let avoid_group = if style.break_inside == "avoid" {
        Some(1_000_000 + builder.units.len())
    } else {
        None
    };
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
    builder.note_bottom(y, draw_height);
    cursor.y = y + draw_height;
    cursor.prev_margin_bottom = metrics.margin_bottom;
}

#[allow(clippy::too_many_arguments)]
fn layout_rule(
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
        Some(style) => style.clone(),
        None => return,
    };
    let attrs = node.attrs.clone();
    let metrics = box_metrics(&style, &attrs, parent_width, false);
    let top_margin = cursor.prev_margin_bottom.max(metrics.margin_top);
    let y = cursor.y + top_margin;
    let height = style
        .border_top_width
        .max(style.height.map(|len| len.resolve(parent_width)).unwrap_or(0.0))
        .max(1.0);
    let width = (metrics.width - metrics.margin_left - metrics.margin_right).max(1.0);
    let style_idx = builder.intern_style(&style);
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
    builder.note_bottom(y, height);
    cursor.y = y + height;
    cursor.prev_margin_bottom = metrics.margin_bottom;
}

#[allow(clippy::too_many_arguments)]
fn layout_table(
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
    let style_idx = builder.intern_style(&style);
    let table_box_index = if has_box_decoration(&style) {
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
    if let Some(id) = get_attr(&attrs, "id").or_else(|| get_attr(&attrs, "name")) {
        if !id.is_empty() {
            builder.anchors.push((id.to_string(), table_y));
        }
    }
    // Collect rows and cells.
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

// ---------------------------------------------------------------------------
// Pagination

struct FragmentOut {
    block: usize,
    start_line: usize,
    end_line: usize,
    start: usize,
    end: usize,
    line_y: f64,
}

struct PageOut {
    start: f64,
    end: f64,
    height: f64,
    fragments: Vec<FragmentOut>,
}

fn paginate_units(units: &[Unit], blocks: &[BlockOut], page_height: f64) -> Vec<PageOut> {
    let height = page_height.max(1.0);
    let filtered: Vec<&Unit> = units.iter().filter(|unit| unit.height > 0.001).collect();
    if filtered.is_empty() {
        return vec![PageOut {
            start: 0.0,
            end: 0.0,
            height,
            fragments: Vec::new(),
        }];
    }
    let eps = 0.01;
    let mut pages = Vec::new();
    let mut index = 0usize;
    while index < filtered.len() {
        let start = filtered[index].y;
        let limit = start + height;
        let mut end = index;
        while end < filtered.len() {
            let unit = filtered[end];
            if end > index {
                let prev = filtered[end - 1];
                if matches!(unit.break_before.as_str(), "page" | "left" | "right")
                    || prev.break_after == "page"
                    || prev.break_after == "left"
                    || prev.break_after == "right"
                {
                    break;
                }
            }
            if unit.y + unit.height > limit + eps {
                break;
            }
            end += 1;
        }
        if end == index {
            end = index + 1;
        }
        let mut changed = true;
        let mut guard = 0usize;
        while changed && guard < 2000 {
            changed = false;
            guard += 1;
            if end <= index {
                break;
            }
            let last = filtered[end - 1];
            if let Some(next) = filtered.get(end) {
                if !matches!(next.break_before.as_str(), "page" | "left" | "right")
                {
                    if let (Some(ng), Some(lg)) = (next.avoid_group, last.avoid_group) {
                        if ng == lg && end - index > 1 {
                            let mut group_start = end - 1;
                            while group_start > index
                                && filtered[group_start - 1].avoid_group == Some(ng)
                            {
                                group_start -= 1;
                            }
                            if group_start > index {
                                end = group_start;
                                changed = true;
                                continue;
                            }
                        }
                    }
                }
                if last.keep_with_next {
                    let block_id = last.block;
                    let mut block_start = end - 1;
                    while block_start > index
                        && filtered[block_start - 1].line
                        && filtered[block_start - 1].block == block_id
                    {
                        block_start -= 1;
                    }
                    if block_start > index {
                        end = block_start;
                        changed = true;
                        continue;
                    }
                }
                if last.line && next.line && last.block == next.block {
                    let left_lines = last.line_index + 1;
                    let remaining = last.line_count.saturating_sub(left_lines);
                    let orphans = last.orphans.max(1) as usize;
                    let widows = last.widows.max(1) as usize;
                    if left_lines < orphans && end - index > 1 {
                        let mut block_start = end - 1;
                        while block_start > index
                            && filtered[block_start - 1].line
                            && filtered[block_start - 1].block == last.block
                        {
                            block_start -= 1;
                        }
                        if block_start > index {
                            end = block_start;
                            changed = true;
                            continue;
                        } else if let Some(extra) = filtered.get(end) {
                            if extra.y + extra.height <= limit + eps {
                                end += 1;
                                changed = true;
                                continue;
                            }
                        }
                    } else if remaining < widows {
                        let need = widows - remaining;
                        let mut block_start = end - 1;
                        while block_start > index
                            && filtered[block_start - 1].line
                            && filtered[block_start - 1].block == last.block
                        {
                            block_start -= 1;
                        }
                        let lines_this_page = end - block_start;
                        if lines_this_page.saturating_sub(need) >= orphans {
                            end -= need;
                            changed = true;
                            continue;
                        } else if block_start > index {
                            end = block_start;
                            changed = true;
                            continue;
                        }
                    }
                }
            }
        }
        let first = filtered[index];
        let last = filtered[end - 1];
        let mut fragments: Vec<FragmentOut> = Vec::new();
        for unit in &filtered[index..end] {
            if !unit.line {
                continue;
            }
            let line_y = blocks
                .get(unit.block)
                .and_then(|block| block.lines.get(unit.line_index))
                .map(|line| line.y)
                .unwrap_or(0.0);
            if let Some(last_fragment) = fragments.last_mut() {
                if last_fragment.block == unit.block
                    && last_fragment.end_line == unit.line_index
                {
                    last_fragment.end_line = unit.line_index + 1;
                    last_fragment.end = unit.char_end;
                    continue;
                }
            }
            fragments.push(FragmentOut {
                block: unit.block,
                start_line: unit.line_index,
                end_line: unit.line_index + 1,
                start: unit.char_start,
                end: unit.char_end,
                line_y,
            });
        }
        pages.push(PageOut {
            start: first.y,
            end: last.y + last.height,
            height,
            fragments,
        });
        index = end;
    }
    pages
}

// ---------------------------------------------------------------------------
// Output

fn serialize_output(
    settings: &Settings,
    builder: &Builder,
    width: f64,
    height: f64,
    pages: &[PageOut],
) -> String {
    let mut out = String::new();
    out.push_str("{\"rich\":true,\"ok\":true,\"width\":");
    push_num(&mut out, width);
    out.push_str(",\"height\":");
    push_num(&mut out, height);
    out.push_str(",\"styles\":[");
    for (index, style) in builder.styles.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(style);
    }
    out.push_str("],\"blocks\":[");
    for (index, block) in builder.blocks.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_string(&mut out, &block.id);
        out.push_str(",\"tag\":");
        push_json_string(&mut out, &block.tag);
        out.push_str(",\"style\":");
        push_i64(&mut out, block.style as i64);
        out.push_str(",\"x\":");
        push_num(&mut out, block.x);
        out.push_str(",\"y\":");
        push_num(&mut out, block.y);
        out.push_str(",\"width\":");
        push_num(&mut out, block.width);
        out.push_str(",\"height\":");
        push_num(&mut out, block.height);
        out.push_str(",\"lineHeight\":");
        push_num(&mut out, block.line_height);
        out.push_str(",\"plain\":");
        push_json_string(&mut out, &block.plain);
        out.push_str(",\"nodes\":[");
        for (node_index, node) in block.nodes.iter().enumerate() {
            if node_index > 0 {
                out.push(',');
            }
            inline_json(node, &mut out);
        }
        out.push_str("],\"lines\":[");
        for (line_index, line) in block.lines.iter().enumerate() {
            if line_index > 0 {
                out.push(',');
            }
            out.push('[');
            push_num(&mut out, line.y);
            out.push(',');
            push_num(&mut out, line.height);
            out.push(',');
            push_i64(&mut out, line.start as i64);
            out.push(',');
            push_i64(&mut out, line.end as i64);
            out.push(',');
            push_json_string(&mut out, &line.text);
            out.push(']');
        }
        out.push_str("],\"marker\":");
        match &block.marker {
            Some(marker) => {
                out.push_str("{\"x\":");
                push_num(&mut out, marker.x);
                out.push_str(",\"y\":");
                push_num(&mut out, marker.y);
                out.push_str(",\"width\":");
                push_num(&mut out, marker.width);
                out.push_str(",\"text\":");
                push_json_string(&mut out, &marker.text);
                out.push_str(",\"style\":");
                push_i64(&mut out, marker.style as i64);
                out.push('}');
            }
            None => out.push_str("null"),
        }
        out.push_str(",\"hidden\":");
        out.push_str(if block.hidden { "true" } else { "false" });
        out.push_str(",\"keepWithNext\":");
        out.push_str(if block.keep_with_next { "true" } else { "false" });
        out.push_str(",\"breakBefore\":");
        push_json_string(&mut out, &block.break_before);
        out.push_str(",\"breakAfter\":");
        push_json_string(&mut out, &block.break_after);
        out.push_str(",\"breakInside\":");
        push_json_string(&mut out, &block.break_inside);
        out.push_str(",\"orphans\":");
        push_i64(&mut out, block.orphans as i64);
        out.push_str(",\"widows\":");
        push_i64(&mut out, block.widows as i64);
        out.push('}');
    }
    out.push_str("],\"boxes\":[");
    for (index, box_out) in builder.boxes.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"x\":");
        push_num(&mut out, box_out.x);
        out.push_str(",\"y\":");
        push_num(&mut out, box_out.y);
        out.push_str(",\"width\":");
        push_num(&mut out, box_out.width);
        out.push_str(",\"height\":");
        push_num(&mut out, box_out.height);
        out.push_str(",\"style\":");
        push_i64(&mut out, box_out.style as i64);
        out.push_str(",\"hidden\":");
        out.push_str(if box_out.hidden { "true" } else { "false" });
        out.push('}');
    }
    out.push_str("],\"images\":[");
    for (index, image) in builder.images.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_string(&mut out, &image.id);
        out.push_str(",\"x\":");
        push_num(&mut out, image.x);
        out.push_str(",\"y\":");
        push_num(&mut out, image.y);
        out.push_str(",\"width\":");
        push_num(&mut out, image.width);
        out.push_str(",\"height\":");
        push_num(&mut out, image.height);
        out.push_str(",\"src\":");
        push_json_string(&mut out, &image.src);
        out.push_str(",\"alt\":");
        push_json_string(&mut out, &image.alt);
        out.push_str(",\"href\":");
        match &image.href {
            Some(href) => push_json_string(&mut out, href),
            None => out.push_str("null"),
        }
        out.push_str(",\"style\":");
        push_i64(&mut out, image.style as i64);
        out.push_str(",\"hidden\":");
        out.push_str(if image.hidden { "true" } else { "false" });
        out.push('}');
    }
    out.push_str("],\"anchors\":[");
    for (index, (key, y)) in builder.anchors.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push('[');
        push_json_string(&mut out, key);
        out.push(',');
        push_num(&mut out, *y);
        out.push(']');
    }
    out.push(']');
    if settings.paginate {
        out.push_str(",\"pages\":[");
        for (page_index, page) in pages.iter().enumerate() {
            if page_index > 0 {
                out.push(',');
            }
            out.push_str("{\"start\":");
            push_num(&mut out, page.start);
            out.push_str(",\"end\":");
            push_num(&mut out, page.end);
            out.push_str(",\"height\":");
            push_num(&mut out, page.height);
            out.push_str(",\"fragments\":[");
            for (fragment_index, fragment) in page.fragments.iter().enumerate() {
                if fragment_index > 0 {
                    out.push(',');
                }
                out.push('[');
                push_i64(&mut out, fragment.block as i64);
                out.push(',');
                push_i64(&mut out, fragment.start_line as i64);
                out.push(',');
                push_i64(&mut out, fragment.end_line as i64);
                out.push(',');
                push_i64(&mut out, fragment.start as i64);
                out.push(',');
                push_i64(&mut out, fragment.end as i64);
                out.push(',');
                push_num(&mut out, fragment.line_y);
                out.push(']');
            }
            out.push_str("]}");
        }
        out.push(']');
    }
    out.push('}');
    out
}

fn find_body(arena: &Arena) -> Option<usize> {
    fn find(arena: &Arena, node_id: usize) -> Option<usize> {
        let node = &arena.nodes[node_id];
        if node.is_text {
            return None;
        }
        if node.tag == "body" {
            return Some(node_id);
        }
        for child in &node.children {
            if let Some(found) = find(arena, *child) {
                return Some(found);
            }
        }
        None
    }
    find(arena, 0)
}

fn serialize_requests(settings: &Settings, builder: &Builder, width: f64, height: f64) -> String {
    let mut out = String::new();
    out.push_str("{\"ok\":true,\"rich\":true,\"width\":");
    push_num(&mut out, width);
    out.push_str(",\"height\":");
    push_num(&mut out, height);
    out.push_str(",\"styles\":[");
    for (index, style) in builder.styles.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str(style);
    }
    out.push_str("],\"requests\":[");
    for (index, request) in builder.requests.iter().enumerate() {
        if index > 0 {
            out.push(',');
        }
        out.push_str("{\"id\":");
        push_json_string(&mut out, &request.id);
        out.push_str(",\"width\":");
        push_num(&mut out, request.width);
        out.push_str(",\"style\":");
        push_i64(&mut out, request.style as i64);
        out.push_str(",\"plain\":");
        push_json_string(&mut out, &request.plain);
        out.push_str(",\"nodes\":[");
        for (node_index, node) in request.nodes.iter().enumerate() {
            if node_index > 0 {
                out.push(',');
            }
            inline_json(node, &mut out);
        }
        out.push_str("]}");
    }
    out.push_str("]}");
    let _ = settings;
    out
}

fn run_layout(html: &str, options_json: &str, measure_mode: MeasureMode) -> String {
    let result = (|| -> Option<String> {
        let options: Value = serde_json::from_str(options_json).ok()?;
        let settings = parse_settings(&options)?;
        let parsed = parse_html(html);
        let arena = parsed.arena;
        let mut rules = Vec::new();
        let mut order = 0usize;
        if let Some(Value::Array(sheets)) = options.get("sheets") {
            for sheet in sheets {
                if let Some(css) = sheet.as_str() {
                    parse_rules_into(&css_owned(css), &settings, &mut rules, &mut order);
                }
            }
        }
        let node_styles = compute_styles(&arena, &rules, &settings);
        let mut builder = Builder::new(settings.width, measure_mode);
        let body_id = find_body(&arena).unwrap_or(0);
        let mut cursor = Cursor { y: 0.0, prev_margin_bottom: 0.0 };
        if body_id != 0 {
            layout_box(
                body_id,
                0.0,
                settings.width,
                &mut cursor,
                None,
                &arena,
                &node_styles,
                &settings,
                &mut builder,
                None,
            );
        } else {
            // No body wrapper: treat document children as a virtual body.
            let base = node_styles.styles[0].clone().unwrap_or_else(|| base_style(&settings));
            let base_idx = builder.intern_style(&base);
            layout_children(
                0,
                0.0,
                settings.width,
                &mut cursor,
                None,
                &arena,
                &node_styles,
                &settings,
                &mut builder,
                None,
            );
            let _ = base_idx;
        }
        let height = builder.max_bottom.max(1.0);
        if matches!(builder.measure_mode, MeasureMode::Collect) {
            return Some(serialize_requests(&settings, &builder, settings.width, height));
        }
        let pages = if settings.paginate {
            paginate_units(&builder.units, &builder.blocks, settings.height)
        } else {
            Vec::new()
        };
        Some(serialize_output(&settings, &builder, settings.width, height, &pages))
    })();
    result.unwrap_or_else(|| "{\"ok\":false}".to_string())
}

pub(super) fn measure_requests(html: &str, options_json: &str) -> String {
    run_layout(html, options_json, MeasureMode::Collect)
}

pub(super) fn layout_html_measured(
    html: &str,
    options_json: &str,
    measurements_json: &str,
) -> String {
    run_layout(
        html,
        options_json,
        MeasureMode::Measured(measure::parse_measurements(measurements_json)),
    )
}

fn css_owned(css: &str) -> String {
    strip_comments(css)
}

// ---------------------------------------------------------------------------
// Auxiliary native queries: image sources and search text

fn may_contain_image_tag(html: &str) -> bool {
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

pub(super) fn image_sources(html: &str) -> String {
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

fn collapse_search_text(text: &str) -> String {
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

fn collect_inline_text(arena: &Arena, node_id: usize, out: &mut String) {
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

fn is_search_block_tag(tag: &str) -> bool {
    matches!(
        tag,
        "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "li" | "dt" | "dd" | "pre"
            | "blockquote" | "div" | "section" | "article" | "aside" | "figure"
            | "figcaption" | "td" | "th" | "caption"
    )
}

fn has_block_descendant(arena: &Arena, node_id: usize) -> bool {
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

pub(super) fn extract_search_text(html: &str, format: &str, title: &str) -> String {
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
        // Visit body children directly so a body wrapper is not treated as a block.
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
