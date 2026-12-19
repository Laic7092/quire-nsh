// EPUB to a book: the ZIP, its container, the OPF package (metadata, manifest,
// spine), the table of contents in EPUB 3's navigation document or EPUB 2's
// NCX, and each chapter's XHTML with its images kept as references.

import { ZipFile, loadInflate } from "./zip";
import {
  attr,
  decodeComponent,
  escapeAttr,
  htmlToText,
  resolveHref,
  resolvePath,
  toBase64,
} from "./text";
import { packChapterCss } from "./chaptercss";
import type { BookContent, BookFont, BookImage, Chapter, TocEntry } from "./types";

interface ManifestItem {
  id: string;
  href: string;
  path: string;
  mediaType: string;
  properties: string;
}

interface TocPair {
  title: string;
  href: string;
}

const IMAGE_MIME: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

const FONT_MIME: Record<string, string> = {
  ttf: "font/ttf",
  otf: "font/otf",
  woff: "font/woff",
  woff2: "font/woff2",
};

export async function parseEpub(bytes: Uint8Array, fallbackTitle: string): Promise<BookContent> {
  const zip = new ZipFile(bytes, await loadInflate());
  const opfPath = await findOpfPath(zip);
  const opf = await zip.readText(opfPath);
  if (!opf) throw new Error("EPUB 的内容清单（.opf）读不出来");

  const title = textOf(opf, /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/i) || fallbackTitle;
  const author = textOf(opf, /<dc:creator\b[^>]*>([\s\S]*?)<\/dc:creator>/i);

  const manifest = new Map<string, ManifestItem>();
  for (const match of opf.matchAll(/<item\b[^>]*>/gi)) {
    const tag = match[0];
    const id = attr(tag, "id");
    const href = attr(tag, "href");
    if (!id || !href) continue;
    manifest.set(id, {
      id,
      href,
      path: resolvePath(opfPath, href),
      mediaType: attr(tag, "media-type") ?? "",
      properties: attr(tag, "properties") ?? "",
    });
  }

  const spineTag = opf.match(/<spine\b[^>]*>/i);
  const spineTocId = spineTag ? attr(spineTag[0], "toc") : null;
  const spine: ManifestItem[] = [];
  for (const match of opf.matchAll(/<itemref\b[^>]*>/gi)) {
    const idref = attr(match[0], "idref");
    if (!idref) continue;
    if ((attr(match[0], "linear") ?? "").toLowerCase() === "no") continue;
    const item = manifest.get(idref);
    if (item) spine.push(item);
  }
  if (spine.length === 0) {
    for (const item of manifest.values()) {
      if (isHtml(item.mediaType, item.path)) spine.push(item);
    }
  }
  if (spine.length === 0) throw new Error("EPUB 里没有可读的章节");

  const rawToc = await readToc(zip, manifest, spineTocId);
  const titlesByPath = new Map<string, string>();
  for (const pair of rawToc) {
    const key = stripFragment(pair.href);
    if (!titlesByPath.has(key)) titlesByPath.set(key, pair.title);
  }

  const chapters: Chapter[] = [];
  const indexByPath = new Map<string, number>();
  const imageKeys = new Map<string, string>();
  const images: BookImage[] = [];
  const fonts: BookFont[] = [];
  const fontKeys = new Set<string>();
  const imageDimsByKey = new Map<string, { width: number; height: number }>();
  const cover = await readCover(opf, manifest, zip, imageKeys, images);
  const cssCache = new Map<string, string | null>();
  for (const item of spine) {
    const raw = await zip.readText(item.path);
    if (raw === null) continue;
    const sheets: string[] = [];
    const seen = new Set<string>();
    for (const source of chapterStyleSources(raw)) {
      if (source.kind === "inline") {
        if (!source.text) continue;
        await loadCssSheet(source.text, item.path, zip, sheets, seen, 0, cssCache, fonts, fontKeys);
      } else {
        if (!source.href) continue;
        const path = resolvePath(item.path, source.href);
        if (seen.has(path)) continue;
        seen.add(path);
        const css = await readCss(path, zip, cssCache);
        if (css !== null) {
          await loadCssSheet(css, path, zip, sheets, seen, 0, cssCache, fonts, fontKeys);
        }
      }
    }
    const cleaned = stripChapterHead(raw);
    const plain = htmlToText(cleaned).replace(/\s+/g, "");
    const hasImage = /<img\b/i.test(cleaned);
    if (plain.length === 0 && !hasImage) continue;
    // Store the chapter with its source markup and stylesheets preserved so
    // the reader's own layout engine can apply the full CSS box model.
    const prepared = inlineSvgs(cleaned);
    const rewritten = await rewriteImages(prepared, item.path, zip, imageKeys, images, imageDimsByKey);
    const html = packChapterCss(rewritten, sheets);
    const title_ =
      titlesByPath.get(item.path) ||
      firstHeading(cleaned) ||
      firstHeading(html) ||
      `第 ${chapters.length + 1} 章`;
    indexByPath.set(item.path, chapters.length);
    chapters.push({ title: title_, html, src: item.path });
  }
  if (chapters.length === 0) throw new Error("EPUB 里没有可读的章节");

  const toc: TocEntry[] = [];
  for (const pair of rawToc) {
    const index = indexByPath.get(stripFragment(pair.href));
    if (index === undefined) continue;
    const hash = pair.href.indexOf("#");
    const anchor = hash >= 0 ? decodeComponent(pair.href.slice(hash + 1)) : "";
    const last = toc[toc.length - 1];
    if (last && last.chapter === index && !anchor) continue;
    toc.push({ title: pair.title, chapter: index, ...(anchor ? { anchor } : {}) });
  }
  if (toc.length === 0) {
    chapters.forEach((chapter, index) => toc.push({ title: chapter.title, chapter: index }));
  }

  return {
    title,
    author,
    format: "epub",
    chapters,
    toc,
    images,
    ...(cover ? { cover } : {}),
    ...(fonts.length > 0 ? { fonts } : {}),
  };
}

/** The cover the package names (EPUB 3's `cover-image`, EPUB 2's meta), or one named like one. */
async function readCover(
  opf: string,
  manifest: Map<string, ManifestItem>,
  zip: ZipFile,
  keys: Map<string, string>,
  images: BookImage[],
): Promise<BookImage | undefined> {
  const metaTag = opf.match(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*>/i);
  const metaId = metaTag ? attr(metaTag[0], "content") : null;
  const byMeta = metaId ? manifest.get(metaId) : undefined;
  const candidates = Array.from(manifest.values()).filter((item) => isImage(item.mediaType, item.path));
  const item =
    (byMeta && isImage(byMeta.mediaType, byMeta.path) ? byMeta : undefined) ??
    candidates.find((candidate) => candidate.properties.split(/\s+/).includes("cover-image")) ??
    candidates.find((candidate) => /^cover(-image)?$/i.test(candidate.id)) ??
    candidates.find((candidate) => /(^|\/)cover\.(jpe?g|png|gif|webp|bmp)$/i.test(candidate.path));
  if (!item) return undefined;
  const mime = mimeOf(item.path) ?? item.mediaType;
  if (!mime.startsWith("image/")) return undefined;
  const bytes = await zip.read(item.path);
  if (!bytes || bytes.length === 0) return undefined;
  const cover: BookImage = { key: imageKey(item.path), mime, data: bytes };
  keys.set(item.path, cover.key);
  images.push(cover);
  return cover;
}

async function findOpfPath(zip: ZipFile): Promise<string> {
  const containerName = zip.names().find((name) => name.toLowerCase() === "meta-inf/container.xml");
  const container = containerName ? await zip.readText(containerName) : null;
  if (container) {
    const match = container.match(/<rootfile\b[^>]*>/i);
    const fullPath = match ? attr(match[0], "full-path") : null;
    if (fullPath) {
      const path = resolvePath("", fullPath);
      if (zip.has(path)) return path;
    }
  }
  const candidate = zip.names().find((name) => name.toLowerCase().endsWith(".opf"));
  if (candidate) return candidate;
  throw new Error("EPUB 里找不到内容清单（.opf）");
}

function isHtml(mediaType: string, path: string): boolean {
  const type = mediaType.toLowerCase();
  if (type === "application/xhtml+xml" || type === "text/html") return true;
  if (type.length > 0) return false;
  return /\.x?html?$/i.test(path);
}

async function readToc(zip: ZipFile, manifest: Map<string, ManifestItem>, spineTocId: string | null): Promise<TocPair[]> {
  const items = Array.from(manifest.values());
  const nav = items.find((item) => item.properties.split(/\s+/).includes("nav"));
  if (nav) {
    const pairs = await readNav(zip, nav);
    if (pairs.length > 0) return pairs;
  }

  const ncx =
    (spineTocId ? manifest.get(spineTocId) : undefined) ??
    items.find((item) => item.mediaType.toLowerCase() === "application/x-dtbncx+xml") ??
    items.find((item) => item.path.toLowerCase().endsWith(".ncx"));
  if (ncx) {
    const pairs = await readNcx(zip, ncx);
    if (pairs.length > 0) return pairs;
  }

  return [];
}

async function readNav(zip: ZipFile, item: ManifestItem): Promise<TocPair[]> {
  const doc = await zip.readText(item.path);
  if (!doc) return [];
  const navs = Array.from(doc.matchAll(/<nav\b[^>]*>[\s\S]*?<\/nav\s*>/gi)).map((match) => match[0]);
  const chosen =
    navs.find((nav) => /epub:type\s*=\s*["'][^"']*\btoc\b/i.test(nav)) ?? navs[0] ?? doc;

  const pairs: TocPair[] = [];
  for (const match of chosen.matchAll(/<a\b[^>]*>[\s\S]*?<\/a\s*>/gi)) {
    const href = attr(match[0], "href");
    if (!href) continue;
    const title = htmlToText(match[0]);
    if (!title) continue;
    pairs.push({ title, href: resolveHref(item.path, href) });
  }
  return pairs;
}

async function readNcx(zip: ZipFile, item: ManifestItem): Promise<TocPair[]> {
  const doc = await zip.readText(item.path);
  if (!doc) return [];
  const map = doc.match(/<navMap\b[^>]*>([\s\S]*?)<\/navMap\s*>/i)?.[1] ?? doc;
  const pairs: TocPair[] = [];
  let pending: string | null = null;
  for (const match of map.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text\s*>|<content\b[^>]*>/gi)) {
    if (match[1] !== undefined) {
      pending = htmlToText(match[1]);
      if (!pending) pending = null;
    } else {
      const src = attr(match[0], "src");
      if (!src || pending === null) continue;
      pairs.push({ title: pending, href: resolveHref(item.path, src) });
      pending = null;
    }
  }
  return pairs;
}

function stripFragment(href: string): string {
  return href.split("#")[0];
}

function textOf(xml: string, pattern: RegExp): string {
  const match = xml.match(pattern);
  return match ? htmlToText(match[1]).replace(/\s+/g, " ").trim() : "";
}

function firstHeading(html: string): string {
  const match = html.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]\s*>/i);
  const text = match ? htmlToText(match[1]).replace(/\s+/g, " ").trim() : "";
  return text.length > 0 && text.length <= 80 ? text : "";
}

interface ChapterStyleSource {
  kind: "inline" | "link";
  text?: string;
  href?: string;
}

function mediaMatchesDefault(media: string | undefined): boolean {
  const text = (media ?? "").trim().toLowerCase();
  if (!text) return true;
  const clauses = text.split(",").map((part) => part.trim()).filter(Boolean);
  if (clauses.length === 0) return true;
  return clauses.some((clause) => {
    let body = clause;
    const negated = /^not\s+/.test(body);
    if (negated) body = body.replace(/^not\s+/, "");
    const onlyPrint = /\bprint\b/.test(body) && !/\b(screen|all)\b/.test(body);
    const onlySpeech = /\bspeech\b/.test(body) && !/\b(screen|all|print)\b/.test(body);
    return onlyPrint || onlySpeech ? negated : true;
  });
}

function unquoteCss(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function cssImports(css: string): string[] {
  const out: string[] = [];
  const re = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^)\s;]+))\s*\)?([^;]*);?/gi;
  for (const match of css.matchAll(re)) {
    const href = unquoteCss(match[1] ?? match[2] ?? match[3] ?? "");
    const media = (match[4] ?? "").trim();
    if (href && mediaMatchesDefault(media)) out.push(href);
  }
  return out;
}

interface ParsedFontFace {
  family: string;
  srcs: { url: string; format?: string }[];
  weight: string;
  style: string;
}

function parseFontFaces(css: string): ParsedFontFace[] {
  const out: ParsedFontFace[] = [];
  for (const match of css.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
    const body = match[1];
    const decl = (name: string) => {
      const found = body.match(new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, "i"));
      return found ? found[1].trim() : "";
    };
    const family = unquoteCss(decl("font-family").replace(/^["']|["']$/g, ""));
    if (!family) continue;
    const srcText = decl("src");
    const srcs: { url: string; format?: string }[] = [];
    for (const source of srcText.matchAll(/url\(\s*([^)]+?)\s*\)(?:\s*format\(\s*["']?([^"')]+)["']?\s*\))?/gi)) {
      const url = unquoteCss(source[1]);
      if (url && !url.startsWith("data:")) {
        srcs.push({ url, ...(source[2] ? { format: source[2].toLowerCase() } : {}) });
      }
    }
    out.push({
      family,
      srcs,
      weight: decl("font-weight") || "normal",
      style: decl("font-style") || "normal",
    });
  }
  return out;
}

function chapterStyleSources(raw: string): ChapterStyleSource[] {
  const out: ChapterStyleSource[] = [];
  const re = /<style\b([^>]*)>([\s\S]*?)<\/style\s*>|<link\b([^>]*?)\/?>/gi;
  for (const match of raw.matchAll(re)) {
    if (match[2] !== undefined) {
      const open = `<style ${match[1] ?? ""}>`;
      const media = attr(open, "media") ?? undefined;
      if (!mediaMatchesDefault(media)) continue;
      const text = match[2].replace(/<!\[CDATA\[/g, "").replace(/\]\]>/g, "");
      if (text) out.push({ kind: "inline", text });
      continue;
    }
    const open = `<link ${match[3] ?? ""}>`;
    const rel = (attr(open, "rel") ?? "").toLowerCase().split(/\s+/);
    const href = attr(open, "href");
    const media = attr(open, "media") ?? undefined;
    if (rel.includes("stylesheet") && href && mediaMatchesDefault(media)) {
      out.push({ kind: "link", href });
    }
  }
  return out;
}

async function readCss(
  path: string,
  zip: ZipFile,
  cache: Map<string, string | null>,
): Promise<string | null> {
  if (cache.has(path)) return cache.get(path) ?? null;
  const css = await zip.readText(path);
  cache.set(path, css);
  return css;
}

async function loadCssSheet(
  css: string,
  base: string,
  zip: ZipFile,
  sheets: string[],
  seen: Set<string>,
  depth: number,
  cache: Map<string, string | null>,
  fonts?: BookFont[],
  fontKeys?: Set<string>,
) {
  if (depth > 8) return;
  for (const href of cssImports(css)) {
    const path = resolvePath(base, href);
    if (seen.has(path)) continue;
    seen.add(path);
    const imported = await readCss(path, zip, cache);
    if (imported !== null) {
      await loadCssSheet(imported, path, zip, sheets, seen, depth + 1, cache, fonts, fontKeys);
    }
  }
  if (fonts && fontKeys) {
    for (const face of parseFontFaces(css)) {
      for (const source of face.srcs) {
        const path = resolvePath(base, source.url);
        if (fontKeys.has(path)) break;
        const bytes = await zip.read(path);
        if (!bytes || bytes.length === 0) continue;
        const mime = fontMimeOf(path, source.format);
        if (!mime) continue;
        fontKeys.add(path);
        fonts.push({
          key: fontKey(path),
          mime,
          family: face.family,
          weight: face.weight,
          style: face.style,
          data: bytes,
        });
        break;
      }
    }
  }
  sheets.push(css);
}

function fontMimeOf(path: string, format?: string): string | null {
  const extension = (path.split(".").pop() ?? "").toLowerCase();
  if (FONT_MIME[extension]) return FONT_MIME[extension];
  if (format === "woff2") return "font/woff2";
  if (format === "woff") return "font/woff";
  if (format === "opentype") return "font/otf";
  if (format === "truetype") return "font/ttf";
  return null;
}

function fontKey(path: string): string {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
  const extension = (path.split(".").pop() ?? "font").toLowerCase();
  return `${(hash >>> 0).toString(36)}-${path.length}.${extension}`;
}

/** Removes scripts/styles/stylesheet links from the stored chapter markup. */
function stripChapterHead(xhtml: string): string {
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

function svgDimensions(svg: string): { width: number; height: number } | null {
  const open = svg.match(/<svg\b[^>]*>/i);
  if (!open) return null;
  const widthAttr = attr(open[0], "width");
  const heightAttr = attr(open[0], "height");
  const viewBox = attr(open[0], "viewBox");
  const num = (value: string | null) => {
    if (!value) return null;
    const match = value.match(/^\s*([+-]?\d*\.?\d+)(px|pt)?\s*$/i);
    if (!match) return null;
    const n = Number(match[1]);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  let width = num(widthAttr);
  let height = num(heightAttr);
  if ((!width || !height) && viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      if (!width && !height) {
        width = parts[2];
        height = parts[3];
      } else if (!width && height) width = height * (parts[2] / parts[3]);
      else if (width && !height) height = width * (parts[3] / parts[2]);
    }
  }
  return width && height ? { width: Math.round(width), height: Math.round(height) } : null;
}

function imageDimensions(bytes: Uint8Array, mime: string): { width: number; height: number } | null {
  const m = mime.toLowerCase();
  if (m === "image/png" && bytes.length >= 24) {
    const width = readU32(bytes, 16);
    const height = readU32(bytes, 20);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (m === "image/gif" && bytes.length >= 10) {
    const width = bytes[6] | (bytes[7] << 8);
    const height = bytes[8] | (bytes[9] << 8);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  if (m === "image/jpeg") {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      const length = (bytes[i + 2] << 8) | bytes[i + 3];
      if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
        if (i + 8 < bytes.length) {
          const height = (bytes[i + 5] << 8) | bytes[i + 6];
          const width = (bytes[i + 7] << 8) | bytes[i + 8];
          return width > 0 && height > 0 ? { width, height } : null;
        }
      }
      if (length < 2) break;
      i += 2 + length;
    }
    return null;
  }
  if (m === "image/webp" && bytes.length >= 30) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === "VP8X") {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width, height };
    }
    if (chunk === "VP8 ") {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      return width > 0 && height > 0 ? { width, height } : null;
    }
  }
  if (m === "image/svg+xml") {
    try {
      return svgDimensions(new TextDecoder().decode(bytes));
    } catch {
      return null;
    }
  }
  if (m === "image/bmp" && bytes.length >= 26) {
    const width = bytes[18] | (bytes[19] << 8) | (bytes[20] << 16) | (bytes[21] << 24);
    const heightRaw = bytes[22] | (bytes[23] << 8) | (bytes[24] << 16) | (bytes[25] << 24);
    const height = Math.abs(heightRaw);
    return width > 0 && height > 0 ? { width, height } : null;
  }
  return null;
}

function readU32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
}

async function rewriteImages(
  html: string,
  path: string,
  zip: ZipFile,
  keys: Map<string, string>,
  images: BookImage[],
  imageDimsByKey: Map<string, { width: number; height: number }>,
): Promise<string> {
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
    const resolved = resolvePath(path, src);
    let key = keys.get(resolved);
    if (key === undefined) {
      key = "";
      const mime = mimeOf(resolved);
      if (mime) {
        const bytes = await zip.read(resolved);
        if (bytes && bytes.length > 0) {
          key = imageKey(resolved);
          images.push({ key, mime, data: bytes });
          const dims = imageDimensions(bytes, mime);
          if (dims) imageDimsByKey.set(key, dims);
        }
      }
      keys.set(resolved, key);
    }
    if (!key) {
      replacements.set(tag, "");
      continue;
    }
    let rewritten = tag.replace(/\bsrc\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, `src="quire-img:${key}"`);
    const dims = imageDimsByKey.get(key);
    if (dims) {
      if (!/\bwidth\s*=/i.test(rewritten)) {
        rewritten = rewritten.replace(/\s*(\/?)>$/, ` width="${dims.width}"$1>`);
      }
      if (!/\bheight\s*=/i.test(rewritten)) {
        rewritten = rewritten.replace(/\s*(\/?)>$/, ` height="${dims.height}"$1>`);
      }
    }
    if (!/\balt\s*=/i.test(rewritten)) {
      rewritten = rewritten.replace(/\s*(\/?)>$/, ` alt=""$1>`);
    }
    replacements.set(tag, rewritten);
  }

  return html.replace(/<img\b[^>]*>/gi, (tag) => replacements.get(tag) ?? "");
}

function isImage(mediaType: string, path: string): boolean {
  return mediaType.toLowerCase().startsWith("image/") || mimeOf(path) !== null;
}

function mimeOf(path: string): string | null {
  const extension = (path.split(".").pop() ?? "").toLowerCase();
  return IMAGE_MIME[extension] ?? null;
}

/** A stable name for an image path, so the same picture is kept once. */
function imageKey(path: string): string {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
  const extension = (path.split(".").pop() ?? "img").toLowerCase();
  return `${(hash >>> 0).toString(36)}-${path.length}.${extension}`;
}
