import { attr, resolvePath, toBase64 } from "./text";
import { imageKey, svgDimensions } from "./imageSize";
import type { BookImageInfo, ChapterPayload } from "./types";

export function stripChapterHead(xhtml: string): string {
  return xhtml
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, "")
    .replace(/<script\b[^>]*\/>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, "")
    .replace(/<link\b[^>]*\brel\s*=\s*["'][^"']*\bstylesheet\b[^"']*["'][^>]*>/gi, "");
}

export function inlineSvgImages(html: string): string {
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
  return html.replace(/<(img|image)\b[^>]*>/gi, (tag, kind: string) => {
    const isImg = kind.toLowerCase() === "img";
    const attribute = isImg
      ? "src"
      : /\bxlink:href\s*=/i.test(tag)
        ? "xlink:href"
        : "href";
    const src = attr(tag, attribute);
    if (!src) return "";
    if (src.startsWith("data:")) return tag;
    const resolved = resolvePath(chapterSrc ?? "", src);
    const key = imageKey(resolved);
    const info = images[key];
    if (!info) return "";
    let rewritten = tag.replace(
      new RegExp(`\\b${attribute}\\s*=\\s*("[^"]*"|'[^']*'|[^\\s>]+)`, "i"),
      `${attribute}="quire-img:${key}"`,
    );
    if (info.width && !/\bwidth\s*=/i.test(rewritten)) {
      rewritten = rewritten.replace(/\s*(\/?)>$/, ` width="${info.width}"$1>`);
    }
    if (info.height && !/\bheight\s*=/i.test(rewritten)) {
      rewritten = rewritten.replace(/\s*(\/?)>$/, ` height="${info.height}"$1>`);
    }
    if (isImg && !/\balt\s*=/i.test(rewritten)) {
      rewritten = rewritten.replace(/\s*(\/?)>$/, ` alt=""$1>`);
    }
    return rewritten;
  });
}

export function prepareChapter(
  rawHtml: string,
  css: string | null,
  chapterSrc: string | undefined,
  images: Record<string, BookImageInfo>,
): ChapterPayload {
  let html = stripChapterHead(rawHtml);
  html = rewriteImages(html, chapterSrc, images);
  return css ? { html, css } : { html };
}
