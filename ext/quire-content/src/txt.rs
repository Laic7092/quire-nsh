use std::borrow::Cow;

use crate::html::escape_html;
use crate::meta::{ChapterInfo, Meta, TocEntry};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Encoding {
    Utf8,
    Utf16Le,
    Utf16Be,
    Gb18030,
}

impl Encoding {
    pub fn name(self) -> &'static str {
        match self {
            Encoding::Utf8 => "utf-8",
            Encoding::Utf16Le => "utf-16le",
            Encoding::Utf16Be => "utf-16be",
            Encoding::Gb18030 => "gb18030",
        }
    }

    pub fn parse(name: &str) -> Self {
        match name.to_ascii_lowercase().as_str() {
            "utf-16le" => Encoding::Utf16Le,
            "utf-16be" => Encoding::Utf16Be,
            "gb18030" | "gbk" => Encoding::Gb18030,
            _ => Encoding::Utf8,
        }
    }

    fn decode(self, bytes: &[u8]) -> String {
        match self {
            Encoding::Utf8 => String::from_utf8_lossy(bytes).into_owned(),
            Encoding::Utf16Le => {
                let (text, _) = encoding_rs::UTF_16LE.decode_without_bom_handling(bytes);
                text.into_owned()
            }
            Encoding::Utf16Be => {
                let (text, _) = encoding_rs::UTF_16BE.decode_without_bom_handling(bytes);
                text.into_owned()
            }
            Encoding::Gb18030 => {
                let (text, _) = encoding_rs::GB18030.decode_without_bom_handling(bytes);
                text.into_owned()
            }
        }
    }
}

pub fn detect_encoding(bytes: &[u8]) -> (Encoding, usize) {
    if bytes.len() >= 3 && bytes[0] == 0xef && bytes[1] == 0xbb && bytes[2] == 0xbf {
        return (Encoding::Utf8, 3);
    }
    if bytes.len() >= 2 && bytes[0] == 0xff && bytes[1] == 0xfe {
        return (Encoding::Utf16Le, 2);
    }
    if bytes.len() >= 2 && bytes[0] == 0xfe && bytes[1] == 0xff {
        return (Encoding::Utf16Be, 2);
    }
    if std::str::from_utf8(bytes).is_ok() {
        return (Encoding::Utf8, 0);
    }
    (Encoding::Gb18030, 0)
}

pub fn decode_bytes(bytes: &[u8]) -> (String, Encoding) {
    let (encoding, bom) = detect_encoding(bytes);
    (encoding.decode(&bytes[bom..]), encoding)
}

struct RawLine {
    start: usize,
    end: usize,
}

fn raw_lines(bytes: &[u8], encoding: Encoding, bom: usize) -> Vec<RawLine> {
    let mut lines = Vec::new();
    if matches!(encoding, Encoding::Utf16Le | Encoding::Utf16Be) {
        let unit = 2usize;
        let mut i = bom;
        while i + 1 < bytes.len() {
            let start = i;
            while i + 1 < bytes.len() {
                let code = if encoding == Encoding::Utf16Le {
                    u16::from_le_bytes([bytes[i], bytes[i + 1]])
                } else {
                    u16::from_be_bytes([bytes[i], bytes[i + 1]])
                };
                if code == 0x0a || code == 0x0d {
                    break;
                }
                i += unit;
            }
            let end = i;
            let mut next = i;
            if end < bytes.len() - 1 {
                let code = if encoding == Encoding::Utf16Le {
                    u16::from_le_bytes([bytes[end], bytes[end + 1]])
                } else {
                    u16::from_be_bytes([bytes[end], bytes[end + 1]])
                };
                next += unit;
                if code == 0x0d && next + 1 < bytes.len() {
                    let code2 = if encoding == Encoding::Utf16Le {
                        u16::from_le_bytes([bytes[next], bytes[next + 1]])
                    } else {
                        u16::from_be_bytes([bytes[next], bytes[next + 1]])
                    };
                    if code2 == 0x0a {
                        next += unit;
                    }
                }
            }
            lines.push(RawLine { start, end });
            i = next;
        }
        return lines;
    }

    let mut i = bom;
    while i < bytes.len() {
        let start = i;
        while i < bytes.len() && bytes[i] != b'\n' && bytes[i] != b'\r' {
            i += 1;
        }
        let end = i;
        let mut next = i;
        if next < bytes.len() {
            if bytes[next] == b'\r' && next + 1 < bytes.len() && bytes[next + 1] == b'\n' {
                next += 2;
            } else {
                next += 1;
            }
        }
        lines.push(RawLine { start, end });
        i = next;
    }
    lines
}

fn line_text<'a>(bytes: &'a [u8], encoding: Encoding, line: &RawLine) -> Cow<'a, str> {
    let slice = &bytes[line.start..line.end];
    match encoding {
        Encoding::Utf8 => {
            if !slice.contains(&0) {
                if let Ok(text) = std::str::from_utf8(slice) {
                    return Cow::Borrowed(text);
                }
            }
            Cow::Owned(String::from_utf8_lossy(slice).replace('\0', ""))
        }
        _ => Cow::Owned(encoding.decode(slice).replace('\0', "")),
    }
}

fn is_banner_line(line: &str) -> bool {
    let text = line.trim();
    if text.is_empty() {
        return false;
    }
    if text.chars().count() >= 5
        && text
            .chars()
            .all(|c| matches!(c, '=' | '-' | '_' | '*' | '~' | '·' | '—'))
    {
        return true;
    }
    if text.chars().count() <= 100 {
        let lower = text.to_lowercase();
        for needle in [
            "更多",
            "精校",
            "电子书下载",
            "txt下载",
            "免费下载",
            "无弹窗",
            "请记住本站",
            "http://",
            "https://",
            "www.",
        ] {
            if needle == "更多" {
                if let Some(at) = lower.find("更多") {
                    if lower[at + 6..].contains("小说") {
                        return true;
                    }
                }
            } else if lower.contains(needle) {
                return true;
            }
        }
    }
    false
}

fn is_heading(line: &str) -> bool {
    let count = line.chars().count();
    if count == 0 || count > 60 {
        return false;
    }
    if line.ends_with(|c: char| matches!(c, '。' | '！' | '？' | '!' | '?' | '；' | ';' | '…' | '"' | '”' | '’' | '】' | '」' | '』')) {
        return false;
    }
    const CN_DIGITS: &str = "0123456789０１２３４５６７８９零〇一二三四五六七八九十百千万亿两";
    const SUFFIX: &str = "章节節回卷篇集部话話幕折";
    if let Some(rest) = line.strip_prefix('第') {
        let trimmed = rest.trim_start();
        let mut chars = trimmed.chars();
        let mut found_digit = false;
        let mut consumed = 0usize;
        while let Some(c) = chars.clone().next() {
            if CN_DIGITS.contains(c) {
                found_digit = true;
                consumed += c.len_utf8();
                chars.next();
            } else {
                break;
            }
        }
        if found_digit {
            let after = trimmed[consumed..].trim_start();
            if let Some(first) = after.chars().next() {
                if SUFFIX.contains(first) {
                    if count <= 40 + 1 {
                        return true;
                    }
                }
            }
        }
    }
    for prefix in [
        "序章", "序言", "序", "楔子", "引子", "前言", "写在前面", "尾声", "尾聲", "后记", "後記",
        "终章", "終章", "大结局", "大結局", "番外",
    ] {
        if line.starts_with(prefix) && count <= prefix.chars().count() + 30 {
            return true;
        }
    }
    for prefix in ["Chapter", "CHAPTER"] {
        if let Some(rest) = line.strip_prefix(prefix) {
            let rest = rest.trim_start();
            let first = rest.chars().next();
            if let Some(first) = first {
                if first.is_ascii_alphanumeric() || "IVXLCivxlc".contains(first) {
                    if rest.chars().count() <= 40 {
                        return true;
                    }
                }
            }
        }
    }
    false
}

struct RawChapter {
    title: String,
    lines: Vec<(usize, usize)>,
}

fn push_line(target: &mut Vec<(usize, usize)>, line: &RawLine) {
    target.push((line.start, line.end));
}

fn split_chapters(bytes: &[u8], encoding: Encoding, lines: &[RawLine]) -> Vec<RawChapter> {
    const FALLBACK_CHUNK: usize = 9000;
    let mut chapters: Vec<RawChapter> = Vec::new();
    let mut current: Option<RawChapter> = None;
    let mut before: Vec<(usize, usize)> = Vec::new();
    let mut fallback: Vec<RawChapter> = Vec::new();
    let mut fallback_lines: Vec<(usize, usize)> = Vec::new();
    let mut fallback_length = 0usize;
    let mut fallback_index = 1u32;

    fn flush_fallback(
        chapters: &mut Vec<RawChapter>,
        lines: &mut Vec<(usize, usize)>,
        length: &mut usize,
        index: &mut u32,
    ) {
        if lines.is_empty() {
            return;
        }
        chapters.push(RawChapter {
            title: format!("第 {} 节", *index),
            lines: std::mem::take(lines),
        });
        *index += 1;
        *length = 0;
    }

    for line in lines {
        let text = line_text(bytes, encoding, line);
        if is_banner_line(&text) {
            continue;
        }
        let trimmed = text.trim();
        let chars = trimmed.chars().count();
        fallback_lines.push((line.start, line.end));
        fallback_length += chars + 1;
        if fallback_length >= FALLBACK_CHUNK {
            flush_fallback(
                &mut fallback,
                &mut fallback_lines,
                &mut fallback_length,
                &mut fallback_index,
            );
        }
        if is_heading(trimmed) {
            if let Some(chapter) = current.take() {
                chapters.push(chapter);
            }
            current = Some(RawChapter {
                title: trimmed.to_string(),
                lines: Vec::new(),
            });
        } else if let Some(chapter) = current.as_mut() {
            push_line(&mut chapter.lines, line);
        } else {
            push_line(&mut before, line);
        }
    }
    flush_fallback(
        &mut fallback,
        &mut fallback_lines,
        &mut fallback_length,
        &mut fallback_index,
    );
    if fallback.len() == 1 {
        fallback[0].title = "正文".to_string();
    }
    if let Some(chapter) = current.take() {
        chapters.push(chapter);
    }
    chapters.retain(|chapter| {
        let len = chapter.lines.iter().map(|(s, e)| e.saturating_sub(*s)).sum::<usize>();
        len > 0
    });
    if chapters.is_empty() {
        return fallback;
    }
    let before_chars = before
        .iter()
        .map(|(s, e)| e.saturating_sub(*s))
        .sum::<usize>();
    if before_chars > 200 {
        chapters.insert(
            0,
            RawChapter {
                title: "前言".to_string(),
                lines: before,
            },
        );
    }
    chapters
}

fn bounds_of(lines: &[(usize, usize)]) -> Option<(u64, u64)> {
    let first = lines.first()?;
    let last = lines.last()?;
    Some((first.0 as u64, last.1 as u64))
}

pub fn parse_txt(bytes: &[u8], fallback_title: &str) -> Result<Meta, String> {
    let (encoding, bom) = detect_encoding(bytes);
    let lines = raw_lines(bytes, encoding, bom);
    let raw = split_chapters(bytes, encoding, &lines);
    let mut chapters = Vec::new();
    for chapter in raw {
        let Some((start, end)) = bounds_of(&chapter.lines) else {
            continue;
        };
        chapters.push(ChapterInfo {
            title: chapter.title,
            src: None,
            start: Some(start),
            end: Some(end),
        });
    }
    if chapters.is_empty() {
        return Err("这个 TXT 文件是空的".to_string());
    }
    let toc = chapters
        .iter()
        .enumerate()
        .map(|(index, chapter)| TocEntry {
            title: chapter.title.clone(),
            chapter: index as u32,
            anchor: None,
        })
        .collect();
    Ok(Meta {
        title: fallback_title.to_string(),
        author: String::new(),
        format: "txt".to_string(),
        toc,
        chapters,
        images: Vec::new(),
        fonts: Vec::new(),
        cover: None,
        encoding: Some(encoding.name().to_string()),
        source_hash: None,
        content_hash: None,
        online: None,
    })
}

pub fn txt_chapter_html_slice(bytes: &[u8], encoding: Option<&str>) -> String {
    let encoding = encoding.map(Encoding::parse).unwrap_or(Encoding::Utf8);
    let text = encoding.decode(bytes);
    let mut parts = Vec::new();
    for raw in text.split('\n') {
        let line = raw.trim();
        if line.is_empty() || is_banner_line(line) {
            continue;
        }
        parts.push(format!("<p>{}</p>", escape_html(line)));
    }
    parts.join("\n")
}

pub fn txt_chapter_html(bytes: &[u8], meta: &Meta, chapter_index: usize) -> Result<String, String> {
    let chapter = meta
        .chapters
        .get(chapter_index)
        .ok_or_else(|| "章节不存在".to_string())?;
    let start = chapter.start.unwrap_or(0) as usize;
    let end = chapter.end.unwrap_or(start as u64) as usize;
    if start > bytes.len() || end > bytes.len() || start > end {
        return Err("章节区间无效".to_string());
    }
    Ok(txt_chapter_html_slice(
        &bytes[start..end],
        meta.encoding.as_deref(),
    ))
}
