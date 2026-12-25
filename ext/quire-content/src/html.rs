use std::borrow::Cow;
use std::sync::LazyLock;

use base64_simd_free::encode as b64;
use regex::Regex;

pub mod base64_simd_free {
    pub fn encode(bytes: &[u8]) -> String {
        const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity((bytes.len() + 2) / 3 * 4);
        let mut i = 0;
        while i + 3 <= bytes.len() {
            let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8) | bytes[i + 2] as u32;
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
            out.push(TABLE[(n & 63) as usize] as char);
            i += 3;
        }
        let left = bytes.len() - i;
        if left == 1 {
            let n = (bytes[i] as u32) << 16;
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            out.push('=');
            out.push('=');
        } else if left == 2 {
            let n = ((bytes[i] as u32) << 16) | ((bytes[i + 1] as u32) << 8);
            out.push(TABLE[((n >> 18) & 63) as usize] as char);
            out.push(TABLE[((n >> 12) & 63) as usize] as char);
            out.push(TABLE[((n >> 6) & 63) as usize] as char);
            out.push('=');
        }
        out
    }

    pub fn decode(text: &str) -> Vec<u8> {
        let mut out = Vec::with_capacity(text.len() * 3 / 4);
        let mut buf = 0u32;
        let mut bits = 0u32;
        for byte in text.bytes() {
            let value = match byte {
                b'A'..=b'Z' => byte - b'A',
                b'a'..=b'z' => byte - b'a' + 26,
                b'0'..=b'9' => byte - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                _ => continue,
            } as u32;
            buf = (buf << 6) | value;
            bits += 6;
            if bits >= 8 {
                bits -= 8;
                out.push((buf >> bits) as u8);
                buf &= (1 << bits) - 1;
            }
        }
        out
    }
}

pub fn escape_html(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for ch in text.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn decode_entities(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = String::with_capacity(text.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            if let Some(semi_rel) = text[i..].find(';') {
                if semi_rel > 0 && semi_rel <= 12 {
                    let name = &text[i + 1..i + semi_rel];
                    let replacement = if let Some(rest) = name.strip_prefix("#x").or_else(|| name.strip_prefix("#X")) {
                        u32::from_str_radix(rest, 16).ok().and_then(char::from_u32)
                    } else if let Some(rest) = name.strip_prefix('#') {
                        rest.parse::<u32>().ok().and_then(char::from_u32)
                    } else {
                        match name {
                            "amp" => Some('&'),
                            "lt" => Some('<'),
                            "gt" => Some('>'),
                            "quot" => Some('"'),
                            "apos" => Some('\''),
                            "nbsp" => Some('\u{a0}'),
                            "ldquo" => Some('\u{201c}'),
                            "rdquo" => Some('\u{201d}'),
                            "lsquo" => Some('\u{2018}'),
                            "rsquo" => Some('\u{2019}'),
                            "mdash" => Some('\u{2014}'),
                            "ndash" => Some('\u{2013}'),
                            "hellip" => Some('\u{2026}'),
                            "middot" => Some('\u{b7}'),
                            _ => None,
                        }
                    };
                    if let Some(ch) = replacement {
                        out.push(ch);
                        i += semi_rel + 1;
                        continue;
                    }
                }
            }
        }
        let ch = text[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

fn starts_with_ascii_ci(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.len() >= needle.len()
        && bytes[..needle.len()]
            .iter()
            .zip(needle)
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
}

fn find_ascii_ci(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    if needle.is_empty() {
        return Some(0);
    }
    if haystack.len() < needle.len() {
        return None;
    }
    haystack
        .windows(needle.len())
        .position(|window| window.iter().zip(needle).all(|(a, b)| a.eq_ignore_ascii_case(b)))
}

pub fn html_to_text(html: &str) -> String {
    let mut stripped = String::with_capacity(html.len());
    let bytes = html.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'<' {
            let rest = &bytes[i..];
            if starts_with_ascii_ci(rest, b"<!--") {
                if let Some(end) = find_ascii_ci(&bytes[i + 4..], b"-->") {
                    stripped.push(' ');
                    i = i + 4 + end + 3;
                    continue;
                }
            }
            if starts_with_ascii_ci(rest, b"<script") || starts_with_ascii_ci(rest, b"<style") {
                let (tag_len, close) = if starts_with_ascii_ci(rest, b"<script") {
                    (6usize, b"</script".as_slice())
                } else {
                    (5usize, b"</style".as_slice())
                };
                if let Some(close_rel) = find_ascii_ci(&bytes[i..], close) {
                    let after = i + close_rel + tag_len + 2;
                    if after < bytes.len() {
                        if let Some(gt) = bytes[after..].iter().position(|&b| b == b'>') {
                            stripped.push(' ');
                            i = after + gt + 1;
                            continue;
                        }
                    }
                }
            }
            if let Some(gt) = bytes[i..].iter().position(|&b| b == b'>') {
                stripped.push(' ');
                i = i + gt + 1;
                continue;
            }
        }
        let ch = html[i..].chars().next().unwrap();
        stripped.push(ch);
        i += ch.len_utf8();
    }
    let decoded = decode_entities(&stripped);
    let mut out = String::with_capacity(decoded.len());
    let mut space_pending = false;
    for line in decoded.split('\n') {
        let mut line_out = String::new();
        let mut last_space = false;
        for ch in line.chars() {
            if ch == ' ' || ch == '\t' || ch == '\u{a0}' {
                if !last_space {
                    line_out.push(' ');
                    last_space = true;
                }
            } else {
                line_out.push(ch);
                last_space = false;
            }
        }
        let trimmed = line_out.trim();
        if !out.is_empty() {
            if !trimmed.is_empty() || !space_pending {
                out.push('\n');
            }
            space_pending = false;
        }
        out.push_str(trimmed);
        if trimmed.is_empty() {
            space_pending = true;
        }
    }
    out
}

fn attr_span(tag: &str, name: &str) -> Option<(usize, usize)> {
    let bytes = tag.as_bytes();
    let needle = name.as_bytes();
    if needle.is_empty() {
        return None;
    }
    let mut from = 0usize;
    while from + needle.len() <= bytes.len() {
        let rel = find_ascii_ci(&bytes[from..], needle)?;
        let at = from + rel;
        let before_ok = at == 0 || matches!(bytes[at - 1], b' ' | b'\t' | b'\n' | b'\r' | b'/' | b'<');
        let after = at + needle.len();
        let mut j = after;
        while j < bytes.len() && matches!(bytes[j], b' ' | b'\t' | b'\n' | b'\r') {
            j += 1;
        }
        if before_ok && j < bytes.len() && bytes[j] == b'=' {
            j += 1;
            while j < bytes.len() && matches!(bytes[j], b' ' | b'\t' | b'\n' | b'\r') {
                j += 1;
            }
            if j < bytes.len() {
                let quote = bytes[j];
                if quote == b'"' || quote == b'\'' {
                    let start = j + 1;
                    if let Some(end_rel) = tag[start..].find(quote as char) {
                        return Some((start, start + end_rel));
                    }
                } else {
                    let start = j;
                    let mut end = start;
                    while end < bytes.len()
                        && !matches!(bytes[end], b' ' | b'\t' | b'\n' | b'\r' | b'>')
                    {
                        end += 1;
                    }
                    return Some((start, end));
                }
            }
        }
        from = at + needle.len();
    }
    None
}

pub fn attr(tag: &str, name: &str) -> Option<String> {
    attr_span(tag, name).map(|(start, end)| decode_entities(&tag[start..end]))
}

pub fn replace_attr_value(tag: &str, name: &str, value: &str) -> String {
    if let Some((start, end)) = attr_span(tag, name) {
        let mut out = String::with_capacity(tag.len() + value.len());
        out.push_str(&tag[..start]);
        out.push_str(value);
        out.push_str(&tag[end..]);
        out
    } else {
        tag.to_string()
    }
}

pub fn decode_component(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(byte) = u8::from_str_radix(&value[i + 1..i + 3], 16) {
                out.push(byte);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn resolve_path(base_file: &str, href: &str) -> String {
    let clean = href.split('#').next().unwrap_or("").split('?').next().unwrap_or("");
    let decoded = decode_component(clean);
    if is_external(&decoded) {
        return decoded;
    }
    let mut parts: Vec<String> = base_file
        .split('/')
        .map(str::to_string)
        .collect();
    parts.pop();
    for part in decoded.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            parts.pop();
        } else {
            parts.push(part.to_string());
        }
    }
    parts
        .into_iter()
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join("/")
}

pub fn resolve_href(base_file: &str, href: &str) -> String {
    let (before, fragment) = match href.find('#') {
        Some(at) => (&href[..at], &href[at..]),
        None => (href, ""),
    };
    let clean = before.split('?').next().unwrap_or("");
    let path = if clean.is_empty() {
        base_file.to_string()
    } else {
        resolve_path(base_file, clean)
    };
    format!("{path}{fragment}")
}

pub fn is_external(value: &str) -> bool {
    if value.starts_with("//") {
        return true;
    }
    let bytes = value.as_bytes();
    if bytes.is_empty() || !bytes[0].is_ascii_alphabetic() {
        return false;
    }
    let mut i = 1;
    while i < bytes.len() {
        let b = bytes[i];
        if b.is_ascii_alphanumeric() || matches!(b, b'+' | b'.' | b'-') {
            i += 1;
        } else {
            return b == b':';
        }
    }
    false
}

pub fn strip_fragment(href: &str) -> &str {
    href.split('#').next().unwrap_or(href)
}

static BODY_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<body\b[^>]*>(.*?)</body\s*>").unwrap());
static HEAD_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<head\b[^>]*>.*?</head\s*>").unwrap());
static SCRIPT_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<script\b[^>]*>.*?</script\s*>").unwrap());
static SCRIPT_SELF_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<script\b[^>]*/>").unwrap());
static STYLE_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?is)<style\b[^>]*>.*?</style\s*>").unwrap());
static LINK_CSS_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?is)<link\b[^>]*\brel\s*=\s*["'][^"']*\bstylesheet\b[^"']*["'][^>]*>"#).unwrap());
static IMG_RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<img\b").unwrap());
static HEADING_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)<h[1-3]\b[^>]*>(.*?)</h[1-3]\s*>").unwrap());

pub fn strip_chapter_head(xhtml: &str) -> String {
    let mut out = Cow::Borrowed(xhtml);
    if let Some(body) = BODY_RE.captures(xhtml).and_then(|caps| caps.get(1)) {
        out = Cow::Owned(body.as_str().to_string());
    } else if HEAD_RE.is_match(xhtml) {
        out = Cow::Owned(HEAD_RE.replace_all(xhtml, "").into_owned());
    }
    for re in [&*SCRIPT_RE, &*SCRIPT_SELF_RE, &*STYLE_RE, &*LINK_CSS_RE] {
        if re.is_match(&out) {
            out = Cow::Owned(re.replace_all(&out, "").into_owned());
        }
    }
    out.into_owned()
}

pub fn chapter_has_content(cleaned: &str) -> bool {
    let plain = html_to_text(cleaned);
    plain.chars().any(|c| !c.is_whitespace()) || IMG_RE.is_match(cleaned)
}

pub fn first_heading(html: &str) -> String {
    if let Some(caps) = HEADING_RE.captures(html) {
        let text = html_to_text(&caps[1]).split_whitespace().collect::<Vec<_>>().join(" ");
        if !text.is_empty() && text.chars().count() <= 80 {
            return text;
        }
    }
    String::new()
}

pub fn key_of(path: &str, fallback_ext: &str) -> String {
    let mut hash: u32 = 2166136261;
    for unit in path.encode_utf16() {
        hash = (hash ^ unit as u32).wrapping_mul(16777619);
    }
    let ext = path
        .rsplit('/')
        .next()
        .unwrap_or(path)
        .rsplit_once('.')
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_else(|| fallback_ext.to_string());
    let len = path.encode_utf16().count();
    format!("{}-{}.{}", radix36(hash), len, ext)
}

fn radix36(mut value: u32) -> String {
    if value == 0 {
        return "0".to_string();
    }
    const DIGITS: &[u8; 36] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    let mut buf = Vec::new();
    while value > 0 {
        buf.push(DIGITS[(value % 36) as usize]);
        value /= 36;
    }
    buf.reverse();
    String::from_utf8(buf).unwrap()
}

pub fn image_key(path: &str) -> String {
    key_of(path, "img")
}

pub fn font_key(path: &str) -> String {
    key_of(path, "font")
}

pub fn mime_of(path: &str) -> Option<&'static str> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "bmp" => Some("image/bmp"),
        "svg" => Some("image/svg+xml"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

pub fn font_mime_of(path: &str, format: Option<&str>) -> Option<&'static str> {
    let ext = path.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
    match ext.as_str() {
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        _ => match format {
            Some("woff2") => Some("font/woff2"),
            Some("woff") => Some("font/woff"),
            Some("opentype") => Some("font/otf"),
            Some("truetype") => Some("font/ttf"),
            _ => None,
        },
    }
}

pub fn data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", b64(bytes))
}

pub fn svg_dimensions(svg: &str) -> Option<(u32, u32)> {
    let lower = svg.to_ascii_lowercase();
    let start = lower.find("<svg")?;
    let end_rel = svg[start..].find('>')?;
    let tag = &svg[start..start + end_rel + 1];
    let number = |value: Option<String>| -> Option<f32> {
        let raw = value?;
        let digits: String = raw
            .trim()
            .chars()
            .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-')
            .collect();
        let n = digits.parse::<f32>().ok()?;
        (n.is_finite() && n > 0.0).then_some(n)
    };
    let mut width = number(attr(tag, "width"));
    let mut height = number(attr(tag, "height"));
    if width.is_none() || height.is_none() {
        if let Some(view_box) = attr(tag, "viewbox").or_else(|| attr(tag, "viewBox")) {
            let parts: Vec<f32> = view_box
                .split(|c: char| c.is_whitespace() || c == ',')
                .filter_map(|part| part.parse::<f32>().ok())
                .collect();
            if parts.len() == 4 && parts[2] > 0.0 && parts[3] > 0.0 {
                match (width, height) {
                    (None, None) => {
                        width = Some(parts[2]);
                        height = Some(parts[3]);
                    }
                    (None, Some(h)) => width = Some(h * parts[2] / parts[3]),
                    (Some(w), None) => height = Some(w * parts[3] / parts[2]),
                    _ => {}
                }
            }
        }
    }
    Some((width?.round() as u32, height?.round() as u32))
}

pub fn image_dimensions(bytes: &[u8], mime: &str) -> Option<(u32, u32)> {
    let m = mime.to_ascii_lowercase();
    if m == "image/png" && bytes.len() >= 24 {
        let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return (width > 0 && height > 0).then_some((width, height));
    }
    if m == "image/gif" && bytes.len() >= 10 {
        let width = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let height = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return (width > 0 && height > 0).then_some((width, height));
    }
    if m == "image/jpeg" {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xff {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            if marker == 0xd8 || marker == 0x01 || (0xd0..=0xd7).contains(&marker) {
                i += 2;
                continue;
            }
            let length = ((bytes[i + 2] as usize) << 8) | bytes[i + 3] as usize;
            if matches!(marker, 0xc0..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf)
                && i + 8 < bytes.len()
            {
                let height = ((bytes[i + 5] as u32) << 8) | bytes[i + 6] as u32;
                let width = ((bytes[i + 7] as u32) << 8) | bytes[i + 8] as u32;
                return (width > 0 && height > 0).then_some((width, height));
            }
            if length < 2 {
                break;
            }
            i += 2 + length;
        }
        return None;
    }
    if m == "image/webp" && bytes.len() >= 30 {
        let chunk = &bytes[12..16];
        if chunk == b"VP8X" {
            let width = 1 + (bytes[24] as u32 | (bytes[25] as u32) << 8 | (bytes[26] as u32) << 16);
            let height = 1 + (bytes[27] as u32 | (bytes[28] as u32) << 8 | (bytes[29] as u32) << 16);
            return Some((width, height));
        }
        if chunk == b"VP8 " {
            let width = ((bytes[26] as u32) | (bytes[27] as u32) << 8) & 0x3fff;
            let height = ((bytes[28] as u32) | (bytes[29] as u32) << 8) & 0x3fff;
            return (width > 0 && height > 0).then_some((width, height));
        }
    }
    if m == "image/bmp" && bytes.len() >= 26 {
        let width = i32::from_le_bytes([bytes[18], bytes[19], bytes[20], bytes[21]]).unsigned_abs();
        let height = i32::from_le_bytes([bytes[22], bytes[23], bytes[24], bytes[25]]).unsigned_abs();
        return (width > 0 && height > 0).then_some((width, height));
    }
    if m == "image/svg+xml" {
        return svg_dimensions(&String::from_utf8_lossy(bytes));
    }
    None
}
