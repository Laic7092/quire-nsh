use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;

use crate::split::{Arena, ArenaNode};

use super::selector::*;
use super::style::{
    base_style, get_attr, inherit_style, ua_defaults, Len, Settings, Style,
};

#[derive(Clone)]
pub(super) struct Decl {
    pub(super) name: Arc<str>,
    pub(super) value: Arc<str>,
    pub(super) lower: Arc<str>,
    pub(super) important: bool,
}

#[derive(Clone)]
pub(super) struct Rule {
    pub(super) selectors: Vec<Selector>,
    pub(super) decls: Vec<Decl>,
    pub(super) order: usize,
}

pub(super) fn strip_comments(css: &str) -> String {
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

pub(super) fn find_matching_brace(css: &str, open: usize) -> usize {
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

pub(super) fn parse_decls(body: &str) -> Vec<Decl> {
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
        let lower = if important { value.to_ascii_lowercase() } else { lower };
        out.push(Decl {
            name: name.into(),
            value: value.into(),
            lower: lower.into(),
            important,
        });
    }
    out
}

pub(super) fn parse_rules_into(css: &str, settings: &Settings, rules: &mut Vec<Rule>, order: &mut usize) {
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

pub(super) fn media_matches(media: &str, settings: &Settings) -> bool {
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
                            if value == "dark" {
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

fn lower_cow(text: &str) -> Cow<'_, str> {
    if text.as_bytes().iter().any(|byte| byte.is_ascii_uppercase()) {
        Cow::Owned(text.to_ascii_lowercase())
    } else {
        Cow::Borrowed(text)
    }
}

pub(super) fn parse_media_px(value: &str) -> f64 {
    let trimmed = lower_cow(value.trim());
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

pub(super) fn parse_style_len(raw: &str, font_size: f64, root_font_size: f64, width: f64, height: f64) -> Option<Len> {
    let text = lower_cow(raw.trim());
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

pub(super) fn parse_font_size(raw: &str, parent_size: f64, settings: &Settings) -> Option<f64> {
    let text = lower_cow(raw.trim());
    let keyword = match text.as_ref() {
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

pub(super) fn split_tokens(value: &str) -> Vec<String> {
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

pub(super) fn looks_like_color(token: &str) -> bool {
    let lower = lower_cow(token.trim());
    lower.starts_with('#')
        || lower.starts_with("rgb(")
        || lower.starts_with("rgba(")
        || lower.starts_with("hsl(")
        || lower.starts_with("hsla(")
        || lower == "transparent"
        || lower == "currentcolor"
        || lower == "inherit"
        || matches!(
            lower.as_ref(),
            "black" | "white" | "red" | "green" | "blue" | "gray" | "grey" | "yellow"
                | "orange" | "purple" | "pink" | "brown" | "silver" | "navy" | "teal"
                | "maroon" | "olive" | "lime" | "aqua" | "fuchsia" | "cyan" | "magenta"
        )
}

pub(super) fn resolve_vars<'a>(value: &'a str, vars: &HashMap<String, String>, depth: usize) -> Cow<'a, str> {
    if depth > 8 || !value.contains("var(") {
        return Cow::Borrowed(value);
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
    if out.contains("var(") {
        Cow::Owned(resolve_vars(&out, vars, depth + 1).into_owned())
    } else {
        Cow::Owned(out)
    }
}

pub(super) fn parse_border_width(token: &str, settings: &Settings) -> Option<f64> {
    match lower_cow(token.trim()).as_ref() {
        "thin" => Some(1.0),
        "medium" => Some(3.0),
        "thick" => Some(5.0),
        _ => parse_style_len(token, settings.font_size, settings.font_size, settings.width, settings.height)
            .map(|v| v.resolve(settings.width).max(0.0)),
    }
}

pub(super) fn color_value(token: &str, current: &str) -> Option<Option<String>> {
    let lower = lower_cow(token.trim());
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

pub(super) fn expand_four<T: Clone>(parts: &[T]) -> [T; 4] {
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

pub(super) fn apply_decl(style: &mut Style, name: &str, value: &str, lower: &str, parent: &Style, settings: &Settings) {
    if value.is_empty() {
        return;
    }
    let font_size = style.font_size;
    let length = |text: &str| parse_style_len(text, font_size, settings.font_size, settings.width, settings.height);
    let parent_length = |text: &str| parse_style_len(text, parent.font_size, settings.font_size, settings.width, settings.height);
    match name {
        "display" => {
            let mapped = match lower {
                "flex" | "grid" | "flow-root" | "inline-flex" | "inline-grid" => "block",
                "inline-table" => "table",
                "contents" => "inline",
                "block" | "inline" | "inline-block" | "list-item" | "table" | "table-row"
                | "table-cell" | "table-caption" | "none" | "table-row-group"
                | "table-header-group" | "table-footer-group" => lower,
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
            if matches!(lower, "static" | "relative" | "absolute" | "fixed") {
                style.position = lower.to_string();
            }
        }
        "float" => {
            if matches!(lower, "left" | "right" | "none") {
                style.float = lower.to_string();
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
        "line-height" => {}
        "font-weight" => match lower {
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
            if matches!(lower, "center" | "right" | "left" | "justify" | "start" | "end") {
                style.text_align = lower.to_string();
            }
        }
        "text-indent" => {
            if let Some(len) = length(value) {
                style.text_indent = len;
            }
        }
        "text-transform" => {
            if matches!(lower, "uppercase" | "lowercase" | "capitalize" | "none") {
                style.text_transform = lower.to_string();
            }
        }
        "white-space" => {
            if matches!(lower, "pre" | "pre-wrap" | "pre-line" | "nowrap" | "normal") {
                style.white_space = lower.to_string();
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
            if matches!(lower, "solid" | "double" | "dotted" | "dashed" | "wavy") {
                style.text_decoration_style = lower.to_string();
            }
        }
        "text-decoration-thickness" => {
            if lower == "auto" || lower == "from-font" {
                style.text_decoration_thickness = lower.to_string();
            } else if let Some(len) = length(value) {
                style.text_decoration_thickness = format!("{}", len.resolve(style.font_size));
            }
        }
        "text-underline-offset" => {
            if lower == "auto" {
                style.text_underline_offset = lower.to_string();
            } else if let Some(len) = length(value) {
                style.text_underline_offset = format!("{}", len.resolve(style.font_size));
            }
        }
        "text-shadow" => {
            style.text_shadow = if lower == "none" { None } else { Some(value.to_string()) };
        }
        "vertical-align" => {
            if matches!(lower, "baseline" | "super" | "sub" | "text-top" | "text-bottom" | "middle") {
                style.vertical_align = lower.to_string();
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
            let tokens = split_tokens(lower);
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
                "top" => style.border_top_style = lower.to_string(),
                "right" => style.border_right_style = lower.to_string(),
                "bottom" => style.border_bottom_style = lower.to_string(),
                _ => style.border_left_style = lower.to_string(),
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
                style.box_sizing = lower.to_string();
            }
        }
        "list-style" | "list-style-type" | "list-style-position" => {
            if name == "list-style-position" {
                if lower == "inside" || lower == "outside" {
                }
            } else {
                for token in split_tokens(lower) {
                    if !token.starts_with("url(") && (token == "none" || token.chars().all(|c| c.is_ascii_alphabetic() || c == '-')) {
                        style.list_style_type = token;
                    }
                }
            }
        }
        "break-before" | "page-break-before" => {
            if matches!(lower, "page" | "always" | "left" | "right" | "avoid" | "auto" | "avoid-page") {
                style.break_before = match lower {
                    "always" => "page".to_string(),
                    "avoid-page" => "avoid".to_string(),
                    _ => lower.to_string(),
                };
            }
        }
        "break-after" | "page-break-after" => {
            if matches!(lower, "page" | "always" | "left" | "right" | "avoid" | "auto" | "avoid-page") {
                style.break_after = match lower {
                    "always" => "page".to_string(),
                    "avoid-page" => "avoid".to_string(),
                    _ => lower.to_string(),
                };
            }
        }
        "break-inside" | "page-break-inside" => {
            if matches!(lower, "auto" | "avoid" | "avoid-page" | "avoid-column") {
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
            if matches!(lower, "hidden" | "clip" | "scroll" | "auto") {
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

pub(super) struct RuleIndex {
    pub(super) by_tag: HashMap<String, Vec<usize>>,
    pub(super) by_id: HashMap<String, Vec<usize>>,
    pub(super) by_class: HashMap<String, Vec<usize>>,
    pub(super) universal: Vec<usize>,
    pub(super) has_pseudo: bool,
}

impl RuleIndex {
    fn build(rules: &[Rule]) -> Self {
        let mut index = RuleIndex {
            by_tag: HashMap::new(),
            by_id: HashMap::new(),
            by_class: HashMap::new(),
            universal: Vec::new(),
            has_pseudo: false,
        };
        for (rule_index, rule) in rules.iter().enumerate() {
            for selector in &rule.selectors {
                if selector.pseudo_elem.is_some() {
                    index.has_pseudo = true;
                }
                let Some(last) = selector.compounds.last() else {
                    continue;
                };
                if let Some(tag) = &last.tag {
                    index
                        .by_tag
                        .entry(tag.clone())
                        .or_default()
                        .push(rule_index);
                } else if let Some(id) = &last.id {
                    index
                        .by_id
                        .entry(id.clone())
                        .or_default()
                        .push(rule_index);
                } else if !last.classes.is_empty() {
                    for class in &last.classes {
                        index
                            .by_class
                            .entry(class.clone())
                            .or_default()
                            .push(rule_index);
                    }
                } else {
                    index.universal.push(rule_index);
                }
            }
        }
        index
    }

    fn candidates(&self, arena: &Arena, node_id: usize) -> Vec<usize> {
        let node = &arena.nodes[node_id];
        let mut out = self.universal.clone();
        if let Some(bucket) = self.by_tag.get(&node.tag) {
            out.extend(bucket.iter().copied());
        }
        if let Some(id) = get_attr(&node.attrs, "id") {
            if let Some(bucket) = self.by_id.get(id) {
                out.extend(bucket.iter().copied());
            }
        }
        if let Some(classes) = get_attr(&node.attrs, "class") {
            for class in classes.split_whitespace() {
                if let Some(bucket) = self.by_class.get(class) {
                    out.extend(bucket.iter().copied());
                }
            }
        }
        out.sort_unstable();
        out.dedup();
        out
    }
}

pub(super) fn collect_matched(
    arena: &Arena,
    node_id: usize,
    rules: &[Rule],
    index: &RuleIndex,
    pseudo: Option<&str>,
) -> Vec<(u8, u32, u64, Decl)> {
    if pseudo.is_some() && !index.has_pseudo {
        return Vec::new();
    }
    let mut entries: Vec<(u8, u32, u64, Decl)> = Vec::new();
    for rule_index in index.candidates(arena, node_id) {
        let rule = &rules[rule_index];
        let mut best: Option<u32> = None;
        for selector in &rule.selectors {
            if let Some(spec) = selector_matches_element(arena, node_id, selector, pseudo) {
                best = Some(best.map_or(spec, |old| old.max(spec)));
            }
        }
        if let Some(spec) = best {
            for (decl_index, decl) in rule.decls.iter().enumerate() {
                entries.push((
                    if decl.important { 1 } else { 0 },
                    spec,
                    (rule.order as u64) * 8192 + decl_index as u64,
                    decl.clone(),
                ));
            }
        }
    }
    if pseudo.is_none() {
        if let Some(inline) = get_attr(&arena.nodes[node_id].attrs, "style") {
            for (decl_index, decl) in parse_decls(inline).into_iter().enumerate() {
                entries.push((
                    if decl.important { 1 } else { 0 },
                    100_000,
                    2_000_000_000 + decl_index as u64,
                    decl,
                ));
            }
        }
    }
    entries.sort_by(|a, b| (a.0, a.1, a.2).cmp(&(b.0, b.1, b.2)));
    entries
}

pub(super) fn finish_style(style: &mut Style, node: &ArenaNode, _parent: &Style, settings: &Settings, is_pseudo: bool) {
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
    }
}

pub(super) struct NodeStyles {
    pub(super) styles: Vec<Option<Arc<Style>>>,
    pub(super) before: Vec<Option<(Style, String)>>,
    pub(super) after: Vec<Option<(Style, String)>>,
}

pub(super) fn local_vars(
    parent_vars: &HashMap<String, String>,
    entries: &[(u8, u32, u64, Decl)],
) -> Option<HashMap<String, String>> {
    if !entries.iter().any(|(_, _, _, decl)| decl.name.starts_with("--")) {
        return None;
    }
    let mut vars = parent_vars.clone();
    for (_, _, _, decl) in entries {
        if decl.name.starts_with("--") {
            vars.insert(decl.name.to_string(), resolve_vars(&decl.value, &vars, 0).into_owned());
        }
    }
    Some(vars)
}

pub(super) fn compute_styles(arena: &Arena, rules: &[Rule], settings: &Settings) -> NodeStyles {
    let len = arena.nodes.len();
    let mut out = NodeStyles {
        styles: vec![None; len],
        before: vec![None; len],
        after: vec![None; len],
    };
    let index = RuleIndex::build(rules);
    let base = base_style(settings);
    let root_base = base.clone();
    fn visit(
        arena: &Arena,
        node_id: usize,
        rules: &[Rule],
        index: &RuleIndex,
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
        let own_vars;
        if is_document {
            style = parent_style.clone();
            own_vars = None;
        } else {
            let mut s = ua_defaults(node, parent_style, settings);
            let entries = collect_matched(arena, node_id, rules, index, None);
            own_vars = local_vars(parent_vars, &entries);
            let vars = own_vars.as_ref().unwrap_or(parent_vars);
            for (_, _, _, decl) in &entries {
                if decl.name.starts_with("--") {
                    continue;
                }
                let value = resolve_vars(&decl.value, vars, 0);
                match &value {
                    Cow::Borrowed(_) => {
                        apply_decl(&mut s, &decl.name, &value, &decl.lower, parent_style, settings)
                    }
                    Cow::Owned(_) => {
                        let lower = value.to_ascii_lowercase();
                        apply_decl(&mut s, &decl.name, &value, &lower, parent_style, settings)
                    }
                }
            }
            finish_style(&mut s, node, parent_style, settings, false);
            if node.tag != "html" && node.tag != "body" {
                for (pseudo_name, slot) in [("before", 0), ("after", 1)] {
                    let entries = collect_matched(arena, node_id, rules, index, Some(pseudo_name));
                    if entries.is_empty() {
                        continue;
                    }
                    let mut ps = inherit_style(&s, settings);
                    ps.display = "inline".to_string();
                    for (_, _, _, decl) in &entries {
                        let value = resolve_vars(&decl.value, vars, 0);
                        match &value {
                            Cow::Borrowed(_) => {
                                apply_decl(&mut ps, &decl.name, &value, &decl.lower, &s, settings)
                            }
                            Cow::Owned(_) => {
                                let lower = value.to_ascii_lowercase();
                                apply_decl(&mut ps, &decl.name, &value, &lower, &s, settings)
                            }
                        }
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
            }
            style = s;
        }
        let style = Arc::new(style);
        out.styles[node_id] = Some(style.clone());
        let vars = own_vars.as_ref().unwrap_or(parent_vars);
        for child in &node.children {
            visit(arena, *child, rules, index, settings, &style, vars, out, false);
        }
    }
    visit(
        arena,
        0,
        rules,
        &index,
        settings,
        &root_base,
        &HashMap::new(),
        &mut out,
        true,
    );
    out
}

pub(super) fn css_owned(css: &str) -> String {
    strip_comments(css)
}
