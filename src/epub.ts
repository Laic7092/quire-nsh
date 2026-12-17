// EPUB to a book: the ZIP, its container, the OPF package (metadata, manifest,
// spine), the table of contents in EPUB 3's navigation document or EPUB 2's
// NCX, and each chapter's XHTML with its images kept as references.

import { ZipFile, loadInflate } from "./zip";
import { attr, escapeAttr, htmlToText, resolvePath } from "./text";
import { cssImports } from "./css";
import { parseChapter, renderChapter } from "./htmlcss";
import type { BookContent, BookImage, Chapter, TocEntry } from "./types";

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
};

const MAX_IMAGE_BYTES = 1_500_000;
const MAX_COVER_BYTES = 900_000;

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
  const budget = { left: 6_000_000 };
  const cover = await readCover(opf, manifest, zip, imageKeys, images, budget);
  const cssCache = new Map<string, string | null>();
  for (const item of spine) {
    const raw = await zip.readText(item.path);
    if (raw === null) continue;
    const parsed = parseChapter(raw);
    const sheets: string[] = [];
    const seen = new Set<string>();
    for (const source of parsed.sources) {
      if (source.kind === "inline") {
        await loadCssSheet(source.text, item.path, zip, sheets, seen, 0, cssCache);
      } else {
        const path = resolvePath(item.path, source.href);
        if (seen.has(path)) continue;
        seen.add(path);
        const css = await readCss(path, zip, cssCache);
        if (css !== null) {
          await loadCssSheet(css, path, zip, sheets, seen, 0, cssCache);
        }
      }
    }
    const body = renderChapter(parsed, sheets);
    const plain = htmlToText(body).replace(/\s+/g, "");
    const hasImage = /<img\b/i.test(body);
    if (plain.length === 0 && !hasImage) continue;
    const html = await rewriteImages(body, item.path, zip, imageKeys, images, budget);
    const title_ = titlesByPath.get(item.path) || firstHeading(html) || `第 ${chapters.length + 1} 章`;
    indexByPath.set(item.path, chapters.length);
    chapters.push({ title: title_, html, src: item.path });
  }
  if (chapters.length === 0) throw new Error("EPUB 里没有可读的章节");

  const toc: TocEntry[] = [];
  for (const pair of rawToc) {
    const index = indexByPath.get(stripFragment(pair.href));
    if (index === undefined) continue;
    const last = toc[toc.length - 1];
    if (last && last.chapter === index) continue;
    toc.push({ title: pair.title, chapter: index });
  }
  if (toc.length === 0) {
    chapters.forEach((chapter, index) => toc.push({ title: chapter.title, chapter: index }));
  }

  return { title, author, format: "epub", chapters, toc, images, ...(cover ? { cover } : {}) };
}

/** The cover the package names (EPUB 3's `cover-image`, EPUB 2's meta), or one named like one. */
async function readCover(
  opf: string,
  manifest: Map<string, ManifestItem>,
  zip: ZipFile,
  keys: Map<string, string>,
  images: BookImage[],
  budget: { left: number },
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
  if (!item || budget.left <= 0) return undefined;
  const mime = mimeOf(item.path) ?? item.mediaType;
  if (!mime.startsWith("image/")) return undefined;
  const bytes = await zip.read(item.path);
  if (!bytes || bytes.length === 0 || bytes.length > MAX_COVER_BYTES || bytes.length > budget.left) {
    return undefined;
  }
  const cover: BookImage = { key: imageKey(item.path), mime, data: bytes };
  keys.set(item.path, cover.key);
  images.push(cover);
  budget.left -= bytes.length;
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
    pairs.push({ title, href: resolvePath(item.path, href) });
  }
  return pairs;
}

async function readNcx(zip: ZipFile, item: ManifestItem): Promise<TocPair[]> {
  const doc = await zip.readText(item.path);
  if (!doc) return [];
  const pairs: TocPair[] = [];
  let pending: string | null = null;
  for (const match of doc.matchAll(/<text\b[^>]*>([\s\S]*?)<\/text\s*>|<content\b[^>]*>/gi)) {
    if (match[1] !== undefined) {
      pending = htmlToText(match[1]);
      if (!pending) pending = null;
    } else {
      const src = attr(match[0], "src");
      if (!src || pending === null) continue;
      pairs.push({ title: pending, href: resolvePath(item.path, src) });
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
) {
  if (depth > 8) return;
  for (const href of cssImports(css)) {
    const path = resolvePath(base, href);
    if (seen.has(path)) continue;
    seen.add(path);
    const imported = await readCss(path, zip, cache);
    if (imported !== null) {
      await loadCssSheet(imported, path, zip, sheets, seen, depth + 1, cache);
    }
  }
  sheets.push(css);
}

async function rewriteImages(
  html: string,
  path: string,
  zip: ZipFile,
  keys: Map<string, string>,
  images: BookImage[],
  budget: { left: number },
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
      if (mime && budget.left > 0) {
        const bytes = await zip.read(resolved);
        if (bytes && bytes.length > 0 && bytes.length <= MAX_IMAGE_BYTES && bytes.length <= budget.left) {
          key = imageKey(resolved);
          images.push({ key, mime, data: bytes });
          budget.left -= bytes.length;
        }
      }
      keys.set(resolved, key);
    }
    if (!key) {
      replacements.set(tag, "");
      continue;
    }
    const alt = attr(tag, "alt") ?? "";
    replacements.set(tag, `<img src="quire-img:${key}" alt="${escapeAttr(alt)}">`);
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
