// Turns chapter/article text from a source rule into reader HTML.

import { escapeHtml } from "../text";

/**
 * Rule output is sometimes HTML (`@html`, webView output) and sometimes plain
 * text with line breaks. Keep real HTML for `TextView` to parse; wrap plain
 * text in paragraphs so line breaks survive.
 */
export function bodyToHtml(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const cleaned = trimmed
    .replace(/<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "")
    .trim();
  if (/<\/?[a-z][^>]*>/i.test(cleaned)) return cleaned;
  return cleaned
    .replace(/\r\n?/g, "\n")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join("");
}
