// Plain text to a book: chapter headings found in the text (第…章 and its
// cousins), paragraphs one per line, and a fixed-size split for texts that
// name no chapters at all.

import { escapeHtml } from "./text";
import type { BookContent, Chapter } from "./types";

const CN_DIGITS = "0-9０-９零〇一二三四五六七八九十百千万亿两";
const CHAPTER_SUFFIX = "章节節回卷篇集部话話幕折";

const HEADING = new RegExp(
  "^(?:" +
    `第\\s*[${CN_DIGITS}]+\\s*[${CHAPTER_SUFFIX}]` +
    "|(?:序章|序言|序|楔子|引子|前言|写在前面|尾声|尾聲|后记|後記|终章|終章|大结局|大結局|番外[^\\n]{0,30}|" +
    "Chapter\\s+[0-9IVXLCivxlc]+[^\\n]{0,40}|CHAPTER\\s+[^\\n]{0,40}))" +
    "[^\\n]{0,40}$",
);

const FALLBACK_CHUNK = 9000;

/** A line a book site left around the text: a rule of equals signs, an ad. */
function isBannerLine(line: string): boolean {
  const text = line.trim();
  if (text.length === 0) return false;
  if (/^[=\-_*~·—]{5,}$/.test(text)) return true;
  return (
    text.length <= 100 &&
    /(更多.{0,6}小说|精校|电子书下载|txt下载|TXT下载|免费下载|无弹窗|请记住本站|https?:\/\/|www\.[a-z0-9-]+\.)/i.test(text)
  );
}

interface RawChapter {
  title: string;
  lines: string[];
}

function isHeading(line: string): boolean {
  if (line.length === 0 || line.length > 60) return false;
  if (/[。！？!?；;…"”’】」』]$/.test(line)) return false;
  return HEADING.test(line);
}

/** Splits the text into chapters by the headings it names. */
function splitChapters(text: string): RawChapter[] {
  const lines = text.split("\n");
  const chapters: RawChapter[] = [];
  let current: RawChapter | null = null;
  let before: string[] = [];

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, "");
    const trimmed = line.trim();
    if (isHeading(trimmed)) {
      if (current) chapters.push(current);
      current = { title: trimmed, lines: [] };
    } else if (current) {
      current.lines.push(line);
    } else {
      before.push(line);
    }
  }
  if (current) chapters.push(current);

  if (chapters.length === 0) return [];
  const preface = before.join("\n").trim();
  if (preface.replace(/\s+/g, "").length > 200) {
    chapters.unshift({ title: "前言", lines: before });
  }
  return chapters.filter((chapter) => chapter.lines.join("").trim().length > 0);
}

/** Chunks text with no chapter headings into readable pieces. */
function splitByLength(text: string): RawChapter[] {
  const lines = text.split("\n");
  const chapters: RawChapter[] = [];
  let lines_: string[] = [];
  let length = 0;
  let index = 1;

  const flush = () => {
    if (lines_.join("").trim().length === 0) {
      lines_ = [];
      length = 0;
      return;
    }
    chapters.push({ title: `第 ${index} 节`, lines: lines_ });
    index++;
    lines_ = [];
    length = 0;
  };

  for (const line of lines) {
    lines_.push(line);
    length += line.length + 1;
    if (length >= FALLBACK_CHUNK) flush();
  }
  flush();
  return chapters;
}

function toHtml(lines: string[]): string {
  const parts: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (line.length === 0) continue;
    parts.push(`<p>${escapeHtml(line)}</p>`);
  }
  return parts.join("\n");
}

const PREFACE_TITLE = "正文";

/** Turns the decoded text of a TXT book into chapters of HTML. */
export function parseTxt(text: string, fallbackTitle: string): BookContent {
  const normalized = text
    .replace(/\r\n?/g, "\n")
    .replace(/^\ufeff/, "")
    .replace(/\u0000/g, "");
  const cleaned = normalized
    .split("\n")
    .filter((line) => !isBannerLine(line))
    .join("\n");
  let raw = splitChapters(cleaned);
  if (raw.length === 0) {
    raw = splitByLength(cleaned);
    if (raw.length === 1) raw[0].title = PREFACE_TITLE;
  }

  const chapters: Chapter[] = raw
    .map((chapter) => ({
      title: chapter.title,
      html: toHtml(chapter.lines),
    }))
    .filter((chapter) => chapter.html.trim().length > 0);

  if (chapters.length === 0) {
    throw new Error("这个 TXT 文件是空的");
  }

  return {
    title: fallbackTitle,
    author: "",
    format: "txt",
    chapters,
    toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
  };
}
