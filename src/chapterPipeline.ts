// The chapter presentation pipeline: raw stored XHTML plus its extracted CSS
// becomes the HTML the reader lays out. Strategies live here, never in the
// stored source markup, so every open applies the current policy.

import { attr, resolvePath, toBase64 } from "./text";
import { packChapterCss } from "./chaptercss";
import { imageKey, svgDimensions } from "./imageSize";
import type { BookImageInfo } from "./types";

export function stripChapterHead(xhtml: string): string {
  return xhtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<link\b[^>]*\brel\s*=\s*["'][^"']*\bstylesheet\b[^"']*["'][^>]*>/gi, "");
}

/** Turns inline <svg> drawings into image data URLs the native Image can show. */
function inlineSvgs(html: string): string {
  if (!/<svg\b/i.test(html)) return html;
  return html.replace(/<svg\b[\s\S]*?<\/svg\s*>/gi, (svg) => {
    const source = svg.includes("xmlns")
      ? svg
      : svg.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
    try {
      const bytes = new TextEncoder().encode(source);
      const dims = svgDimensions(source);
      const size = dims ? ` width="${dims.width}" height="${dims.height}"` : "";
      return `<img src="data:image/svg+xml;base64,${toBase64(bytes)}" alt=""${size}>`;
    } catch {
      return "";
    }
  });
}

function rewriteImages(
  html: string,
  chapterSrc: string | undefined,
  images: Record<string, BookImageInfo>,
): string {
  const tags = Array.from(html.matchAll(/<img\b[^>]*>/gi), (match) => match[0]);
  const replacements = new Map<string, string>();

  for (const tag of tags) {
    if (replacements.has(tag)) continue;
    const src = attr(tag, "src");
    if (!src) {
      replacements.set(tag, "");
      continue;
    }
    if (src.startsWith("data:")) {
      replacements.set(tag, tag);
      continue;
    }
    const resolved = resolvePath(chapterSrc ?? "", src);
    const key = imageKey(resolved);
    const info = images[key];
    if (!info) {
      replacements.set(tag, "");
      continue;
    }
    let rewritten = tag.replace(/\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, `src="quire-img:${key}"`);
    if (info.width && !/\bwidth\s*=/i.test(rewritten)) {
      rewritten = rewritten.replace(/\s*(\/?)>$/, ` width="${info.width}"$1>`);
    }
    if (info.height && !/\bheight\s*=/i.test(rewritten)) {
      rewritten = rewritten.replace(/\s*(\/?)>$/, ` height="${info.height}"$1>`);
    }
    if (!/\balt\s*=/i.test(rewritten)) {
      rewritten = rewritten.replace(/\s*(\/?)>$/, ` alt=""$1>`);
    }
    replacements.set(tag, rewritten);
  }

  return html.replace(/<img\b[^>]*>/gi, (tag) => replacements.get(tag) ?? "");
}

/** Applies the current presentation policy to a raw stored chapter. */
export function prepareChapter(
  rawHtml: string,
  css: string | null,
  chapterSrc: string | undefined,
  images: Record<string, BookImageInfo>,
): string {
  let html = stripChapterHead(rawHtml);
  html = inlineSvgs(html);
  html = rewriteImages(html, chapterSrc, images);
  return packChapterCss(html, css ? [css] : []);
}
