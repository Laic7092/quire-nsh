use super::style::{Len, Style};
use super::types::InlineOut;

pub(super) fn push_i64(out: &mut String, value: i64) {
    out.push_str(&value.to_string());
}

pub(super) fn push_num(out: &mut String, value: f64) {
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

pub(super) fn push_json_string(out: &mut String, text: &str) {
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

pub(super) fn style_json(style: &Style) -> &str {
    style.json_cache.get_or_init(|| build_style_json(style)).as_str()
}

fn build_style_json(style: &Style) -> String {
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

pub(super) fn push_len(out: &mut String, len: Len) {
    out.push_str("{\"px\":");
    push_num(out, len.px);
    out.push_str(",\"pct\":");
    push_num(out, len.pct);
    out.push('}');
}

pub(super) fn push_opt_len(out: &mut String, len: Option<Len>) {
    match len {
        Some(len) => push_len(out, len),
        None => out.push_str("null"),
    }
}

pub(super) fn inline_json(node: &InlineOut, out: &mut String) {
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
