import { ZipFile, loadInflate } from "./zip";
import {
  attr,
  decodeComponent,
  htmlToText,
  resolveHref,
  resolvePath,
} from "./text";
import { stripChapterHead } from "./chapterPipeline";
import { imageDimensions, imageKey } from "./imageSize";
import type { BookContent, BookFont, BookImage, Chapter, TocEntry } from "./types";

export interface ManifestItem {
  id: string;
  href: string;
  path: string;
  mediaType: string;
  properties: string;
}

export interface TocPair {
  title: string;
  href: string;
}

export interface EpubArchive {
  names(): string[];
  has(name: string): boolean;
  readText(name: string): Promise<string | null>;
  read(name: string): Promise<Uint8Array | null>;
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

export interface ParsedEpubPackage {
  opfPath: string;
  opf: string;
  title: string;
  author: string;
  manifest: Map<string, ManifestItem>;
  spine: ManifestItem[];
  rawToc: TocPair[];
}

export function tocTitlesByPath(rawToc: readonly TocPair[]): Map<string, string> {
  const titles = new Map<string, string>();
  for (const pair of rawToc) {
    const key = stripFragment(pair.href);
    if (!titles.has(key)) titles.set(key, pair.title);
  }
  return titles;
}

export function buildToc(
  rawToc: readonly TocPair[],
  indexByPath: ReadonlyMap<string, number>,
  chapters: readonly { title: string }[],
): TocEntry[] {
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
  return toc;
}

export function chapterTitleOf(
  titlesByPath: ReadonlyMap<string, string>,
  path: string,
  cleanedHtml: string,
  index: number,
): string {
  return titlesByPath.get(path) || firstHeading(cleanedHtml) || `第 ${index + 1} 章`;
}

export function chapterHasContent(cleanedHtml: string): boolean {
  const plain = htmlToText(cleanedHtml).replace(/\s+/g, "");
  return plain.length > 0 || /<img\b/i.test(cleanedHtml);
}

export async function readEpubPackage(
  archive: EpubArchive,
  fallbackTitle: string,
): Promise<ParsedEpubPackage> {
  const opfPath = await findOpfPath(archive);
  const opf = await archive.readText(opfPath);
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

  const rawToc = await readToc(archive, manifest, spineTocId);
  return { opfPath, opf, title, author, manifest, spine, rawToc };
}

export async function parseEpub(bytes: Uint8Array, fallbackTitle: string): Promise<BookContent> {
  const zip = new ZipFile(bytes, await loadInflate());
  const { opf, title, author, manifest, spine, rawToc } = await readEpubPackage(zip, fallbackTitle);
  const titlesByPath = tocTitlesByPath(rawToc);

  const chapters: Chapter[] = [];
  const indexByPath = new Map<string, number>();
  const imageKeys = new Map<string, string>();
  const images: BookImage[] = [];
  const fonts: BookFont[] = [];
  const fontKeys = new Set<string>();
  const cover = await readCover(opf, manifest, zip, imageKeys, images);
  const cssCache = new Map<string, string | null>();
  for (const item of spine) {
    const raw = await zip.readText(item.path);
    if (raw === null) continue;
    const sheets = await collectChapterSheets(
      raw,
      item.path,
      zip,
      cssCache,
      fontKeys,
      async (path, mime, face) => {
        const bytes = await zip.read(path);
        if (!bytes || bytes.length === 0) return false;
        fonts.push({
          key: fontKey(path),
          mime,
          family: face.family,
          weight: face.weight,
          style: face.style,
          data: bytes,
        });
        return true;
      },
    );
    const cleaned = stripChapterHead(raw);
    if (!chapterHasContent(cleaned)) continue;
    await collectImages(raw, item.path, zip, imageKeys, images);
    indexByPath.set(item.path, chapters.length);
    chapters.push({
      title: chapterTitleOf(titlesByPath, item.path, cleaned, chapters.length),
      html: raw,
      ...(sheets.length > 0 ? { css: sheets.join("\n") } : {}),
      src: item.path,
    });
  }
  if (chapters.length === 0) throw new Error("EPUB 里没有可读的章节");

  const toc = buildToc(rawToc, indexByPath, chapters);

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

export function coverItem(
  opf: string,
  manifest: Map<string, ManifestItem>,
): ManifestItem | undefined {
  const metaTag = opf.match(/<meta\b[^>]*\bname\s*=\s*["']cover["'][^>]*>/i);
  const metaId = metaTag ? attr(metaTag[0], "content") : null;
  const byMeta = metaId ? manifest.get(metaId) : undefined;
  const candidates = Array.from(manifest.values()).filter((item) => isImage(item.mediaType, item.path));
  return (
    (byMeta && isImage(byMeta.mediaType, byMeta.path) ? byMeta : undefined) ??
    candidates.find((candidate) => candidate.properties.split(/\s+/).includes("cover-image")) ??
    candidates.find((candidate) => /^cover(-image)?$/i.test(candidate.id)) ??
    candidates.find((candidate) => /(^|\/)cover\.(jpe?g|png|gif|webp|bmp)$/i.test(candidate.path))
  );
}

async function readCover(
  opf: string,
  manifest: Map<string, ManifestItem>,
  zip: EpubArchive,
  keys: Map<string, string>,
  images: BookImage[],
): Promise<BookImage | undefined> {
  const item = coverItem(opf, manifest);
  if (!item) return undefined;
  const mime = mimeOf(item.path) ?? item.mediaType;
  if (!mime.startsWith("image/")) return undefined;
  const bytes = await zip.read(item.path);
  if (!bytes || bytes.length === 0) return undefined;
  const key = imageKey(item.path);
  const dims = imageDimensions(bytes, mime);
  const cover: BookImage = {
    key,
    mime,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
    data: bytes,
  };
  keys.set(item.path, cover.key);
  images.push(cover);
  return cover;
}

async function findOpfPath(zip: EpubArchive): Promise<string> {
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

export async function readToc(zip: EpubArchive, manifest: Map<string, ManifestItem>, spineTocId: string | null): Promise<TocPair[]> {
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

async function readNav(zip: EpubArchive, item: ManifestItem): Promise<TocPair[]> {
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

async function readNcx(zip: EpubArchive, item: ManifestItem): Promise<TocPair[]> {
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

export function stripFragment(href: string): string {
  return href.split("#")[0];
}

function textOf(xml: string, pattern: RegExp): string {
  const match = xml.match(pattern);
  return match ? htmlToText(match[1]).replace(/\s+/g, " ").trim() : "";
}

export function firstHeading(html: string): string {
  const match = html.match(/<h[1-3]\b[^>]*>([\s\S]*?)<\/h[1-3]\s*>/i);
  const text = match ? htmlToText(match[1]).replace(/\s+/g, " ").trim() : "";
  return text.length > 0 && text.length <= 80 ? text : "";
}

export interface ChapterStyleSource {
  kind: "inline" | "link";
  text?: string;
  href?: string;
}

export function mediaMatchesDefault(media: string | undefined): boolean {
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

export function cssImports(css: string): string[] {
  const out: string[] = [];
  const re = /@import\s+(?:url\(\s*)?(?:"([^"]+)"|'([^']+)'|([^)\s;]+))\s*\)?([^;]*);?/gi;
  for (const match of css.matchAll(re)) {
    const href = unquoteCss(match[1] ?? match[2] ?? match[3] ?? "");
    const media = (match[4] ?? "").trim();
    if (href && mediaMatchesDefault(media)) out.push(href);
  }
  return out;
}

export interface ParsedFontFace {
  family: string;
  srcs: { url: string; format?: string }[];
  weight: string;
  style: string;
}

export function parseFontFaces(css: string): ParsedFontFace[] {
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

export function chapterStyleSources(raw: string): ChapterStyleSource[] {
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

export async function readCss(
  path: string,
  zip: EpubArchive,
  cache: Map<string, string | null>,
): Promise<string | null> {
  if (cache.has(path)) return cache.get(path) ?? null;
  const css = await zip.readText(path);
  cache.set(path, css);
  return css;
}

export type EpubFontHandler = (
  path: string,
  mime: string,
  face: ParsedFontFace,
) => Promise<boolean> | boolean;

export async function collectChapterSheets(
  raw: string,
  chapterPath: string,
  archive: EpubArchive,
  cache: Map<string, string | null>,
  fontPaths: Set<string>,
  onFont: EpubFontHandler,
): Promise<string[]> {
  const sheets: string[] = [];
  const seen = new Set<string>();

  const collect = async (css: string, base: string, depth: number): Promise<void> => {
    if (depth > 8) return;
    for (const href of cssImports(css)) {
      const path = resolvePath(base, href);
      if (seen.has(path)) continue;
      seen.add(path);
      const imported = await readCss(path, archive, cache);
      if (imported !== null) await collect(imported, path, depth + 1);
    }
    for (const face of parseFontFaces(css)) {
      for (const source of face.srcs) {
        const path = resolvePath(base, source.url);
        if (fontPaths.has(path)) break;
        const mime = fontMimeOf(path, source.format);
        if (!mime) continue;
        if (await onFont(path, mime, face)) {
          fontPaths.add(path);
          break;
        }
      }
    }
    sheets.push(css);
  };

  for (const source of chapterStyleSources(raw)) {
    if (source.kind === "inline") {
      if (source.text) await collect(source.text, chapterPath, 0);
      continue;
    }
    if (!source.href) continue;
    const path = resolvePath(chapterPath, source.href);
    if (seen.has(path)) continue;
    seen.add(path);
    const css = await readCss(path, archive, cache);
    if (css !== null) await collect(css, path, 0);
  }
  return sheets;
}

export function fontMimeOf(path: string, format?: string): string | null {
  const extension = (path.split(".").pop() ?? "").toLowerCase();
  if (FONT_MIME[extension]) return FONT_MIME[extension];
  if (format === "woff2") return "font/woff2";
  if (format === "woff") return "font/woff";
  if (format === "opentype") return "font/otf";
  if (format === "truetype") return "font/ttf";
  return null;
}

export function fontKey(path: string): string {
  let hash = 2166136261;
  for (let i = 0; i < path.length; i++) hash = Math.imul(hash ^ path.charCodeAt(i), 16777619);
  const extension = (path.split(".").pop() ?? "font").toLowerCase();
  return `${(hash >>> 0).toString(36)}-${path.length}.${extension}`;
}

export interface ChapterImageSource {
  path: string;
  mime: string | null;
}

export function chapterImageSources(raw: string, chapterPath: string): ChapterImageSource[] {
  if (!/<(?:img|image)\b/i.test(raw)) return [];
  const out: ChapterImageSource[] = [];
  const seen = new Set<string>();
  for (const match of raw.matchAll(/<(?:img|image)\b[^>]*>/gi)) {
    const tag = match[0];
    const src = /^<img\b/i.test(tag)
      ? attr(tag, "src")
      : attr(tag, "xlink:href") ?? attr(tag, "href");
    if (!src || src.startsWith("data:")) continue;
    const path = resolvePath(chapterPath, src);
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, mime: mimeOf(path) });
  }
  return out;
}

async function collectImages(
  raw: string,
  chapterPath: string,
  archive: EpubArchive,
  keys: Map<string, string>,
  images: BookImage[],
): Promise<void> {
  for (const source of chapterImageSources(raw, chapterPath)) {
    if (keys.has(source.path)) continue;
    if (!source.mime) {
      keys.set(source.path, "");
      continue;
    }
    const bytes = await archive.read(source.path);
    if (!bytes || bytes.length === 0) {
      keys.set(source.path, "");
      continue;
    }
    const key = imageKey(source.path);
    keys.set(source.path, key);
    const dims = imageDimensions(bytes, source.mime);
    images.push({
      key,
      mime: source.mime,
      ...(dims ? { width: dims.width, height: dims.height } : {}),
      data: bytes,
    });
  }
}

export function isImage(mediaType: string, path: string): boolean {
  return mediaType.toLowerCase().startsWith("image/") || mimeOf(path) !== null;
}

export function mimeOf(path: string): string | null {
  const extension = (path.split(".").pop() ?? "").toLowerCase();
  return IMAGE_MIME[extension] ?? null;
}
