import { Storage } from "nsh";
import { exists, readFile } from "fs/promises";
import { QuireEpub } from "quire-epub";
import { parseEpub } from "./epub";
import { inlineSvgImages, prepareChapter } from "./chapterPipeline";
import { extractEpubImages, importEpubFiles, nativeEpubAvailable } from "./nativeEpub";
import { decodeBytes } from "./text";
import { bookStorage, bytesFromDataUrl, dataUrlOf } from "./bookStorage";
import { sha256Hex } from "./hash";
import { packBook } from "./pack";
import { findDuplicateBook } from "./dedupe";
import { parseTxt } from "./txt";
import { fetchOnlineChapterHtml } from "./legado/search";
import { encodeStoredMeta, parseBookMeta, parseReadingProgress, parseStoredMeta, storedMetaOfBook } from "./bookModel";
import { clearAnnotations } from "./annotations";
import { normalizeSettings } from "./settings";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHELF_VIEW,
  type BookContent,
  type BookCover,
  type BookFont,
  type BookFormat,
  type BookImage,
  type BookImageInfo,
  type BookMeta,
  type BookText,
  type ChapterPayload,
  type ReaderSettings,
  type ReadingProgress,
  type OnlineBookRef,
  type ShelfView,
} from "./types";

const INDEX_KEY = "quire.index";
const SETTINGS_KEY = "quire.settings";
const SHELF_VIEW_KEY = "quire.shelf.view";
const PROGRESS_PREFIX = "quire.progress.";
const COVER_CACHE_PREFIX = "quire.cover.";

export interface StoredSearchChapter {
  version: number;
  plain: string;
  blocks: { id: string; start: number; end: number }[];
}

const open = new Map<string, BookText>();
const images = new Map<string, string>();
const IMAGE_CACHE_LIMIT = 96;

function cacheImage(key: string, url: string): void {
  if (images.has(key)) images.delete(key);
  images.set(key, url);
  while (images.size > IMAGE_CACHE_LIMIT) {
    const oldest = images.keys().next().value;
    if (oldest === undefined) break;
    images.delete(oldest);
  }
}

export async function loadLibrary(): Promise<BookMeta[]> {
  const raw = await Storage.getItem(INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(parseBookMeta)
      .filter((book): book is BookMeta => book !== null);
  } catch {
    return [];
  }
}

export async function saveLibrary(books: BookMeta[]): Promise<void> {
  await Storage.setItem(INDEX_KEY, JSON.stringify(books));
}

async function writeInBatches<T>(
  items: readonly T[],
  write: (item: T, index: number) => Promise<void>,
  batchSize = 8,
): Promise<void> {
  for (let start = 0; start < items.length; start += batchSize) {
    const end = Math.min(items.length, start + batchSize);
    await Promise.all(
      items.slice(start, end).map((item, offset) => write(item, start + offset)),
    );
  }
}

export async function saveBook(id: string, content: BookContent): Promise<void> {
  const storage = bookStorage(id);
  const metaJson = encodeStoredMeta({
    title: content.title,
    author: content.author,
    format: content.format,
    toc: content.toc,
    chapters: content.chapters,
    images: (content.images ?? []).map((image) => ({
      key: image.key,
      mime: image.mime,
      ...(image.width ? { width: image.width } : {}),
      ...(image.height ? { height: image.height } : {}),
    })),
    ...(content.fonts ? { fonts: content.fonts } : {}),
    ...(content.cover ? { cover: { key: content.cover.key, mime: content.cover.mime } } : {}),
  });
  try {
    await writeInBatches(content.chapters, async (chapter, index) => {
      await storage.writeChapter(index, chapter.html);
      if (chapter.css) await storage.writeCss(index, chapter.css);
    });
    await writeInBatches(content.images ?? [], (image) =>
      storage.writeBytes("img", image.key, image.data, image.mime),
    );
    await writeInBatches(content.fonts ?? [], (font) =>
      storage.writeBytes("font", font.key, font.data, font.mime),
    );
    await storage.writeMeta(metaJson);
  } catch (error) {
    await storage.removeContent(parseStoredMeta(metaJson) ?? undefined).catch(() => {});
    throw error;
  }
}

export async function loadBook(id: string): Promise<BookText | null> {
  const cached = open.get(id);
  if (cached) return cached;

  const metaRaw = await bookStorage(id).readMeta();
  if (metaRaw === null) return null;
  const book = parseStoredMeta(metaRaw);
  if (!book) return null;
  open.set(id, book);
  return book;
}

export async function loadCover(id: string): Promise<string | null> {
  const book = open.get(id) ?? (await loadBook(id));
  if (book?.cover) {
    const cacheKey = `${id}:${book.cover.key}`;
    let url = images.get(cacheKey);
    if (url === undefined) {
      url = await readImage(id, book.cover.key, book.cover.mime);
      cacheImage(cacheKey, url);
    }
    if (url) return url;
  }
  const cached = await Storage.getItem(COVER_CACHE_PREFIX + id);
  if (cached) return cached;
  if (book?.online?.coverUrl) {
    try {
      const response = await fetch(book.online.coverUrl);
      if (response.ok) {
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (bytes.length > 0) {
          const header = response.headers.get("content-type") ?? "";
          const mime = header.split(";")[0].trim() || "image/jpeg";
          await saveCachedCover(id, mime, bytes);
          return dataUrlOf(mime, bytes);
        }
      }
    } catch {
    }
    return book.online.coverUrl;
  }
  return null;
}

async function writeRawChapter(id: string, index: number, html: string): Promise<void> {
  await bookStorage(id).writeChapter(index, html);
}

async function loadOnlineChapter(id: string, book: BookText, index: number): Promise<string> {
  const online = book.online;
  const info = book.chapters[index];
  if (!online || !info?.src) return "";
  try {
    const html = await fetchOnlineChapterHtml(
      online,
      book.title,
      book.author,
      index,
      info.title,
      info.src,
    );
    await writeRawChapter(id, index, html).catch(() => {});
    return html;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `<p>章节加载失败：${message.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`;
  }
}

async function readChapterCss(id: string, index: number): Promise<string | null> {
  return bookStorage(id).readCss(index);
}

export async function loadChapter(id: string, index: number): Promise<ChapterPayload> {
  const book = open.get(id) ?? (await loadBook(id));
  let html = await bookStorage(id).readChapter(index);
  if ((html === null || html.length === 0) && book?.online) {
    html = await loadOnlineChapter(id, book, index);
  }
  if (html === null) return { html: "" };
  const imageInfo = book?.images ?? {};
  if (book?.online) return { html: inlineSvgImages(await resolveImages(id, html, imageInfo)) };

  const css = await readChapterCss(id, index);
  const src = book?.chapters[index]?.src;
  const prepared = prepareChapter(html, css, src, imageInfo);
  return { ...prepared, html: inlineSvgImages(await resolveImages(id, prepared.html, imageInfo)) };
}

async function removeContentFiles(id: string, book: BookText | undefined): Promise<void> {
  await bookStorage(id).removeContent(book);
  open.delete(id);
  for (const key of Array.from(images.keys())) {
    if (key.startsWith(`${id}:`)) images.delete(key);
  }
}

export async function deleteContent(id: string): Promise<void> {
  await loadBook(id).catch(() => null);
  await removeContentFiles(id, open.get(id));
  await Storage.removeItem(PROGRESS_PREFIX + id);
  await Storage.removeItem(COVER_CACHE_PREFIX + id);
  await clearAnnotations(id);
}

export async function releaseContent(id: string): Promise<void> {
  const cover = await readCoverBytes(id).catch(() => null);
  if (cover) await saveCachedCover(id, cover.mime, cover.bytes);
  await loadBook(id).catch(() => null);
  await removeContentFiles(id, open.get(id));
}

async function resolveImages(
  id: string,
  html: string,
  imageInfo: Record<string, BookImageInfo>,
): Promise<string> {
  if (!html.includes("quire-img:")) return html;
  const keys = new Set<string>();
  for (const match of html.matchAll(/quire-img:([^"'\s>]+)/g)) keys.add(match[1]);
  await ensureImages(id, keys, imageInfo);
  for (const key of keys) {
    const cacheKey = `${id}:${key}`;
    let url = images.get(cacheKey);
    if (url === undefined) {
      url = await readImage(id, key, imageInfo[key]?.mime ?? "image/jpeg");
      cacheImage(cacheKey, url);
    }
    html = html.split(`quire-img:${key}`).join(url);
  }
  return html;
}

export async function readRawChapter(id: string, index: number): Promise<string> {
  return (await bookStorage(id).readChapter(index)) ?? "";
}

export async function loadSearchCache(
  id: string,
  index: number,
  version: number,
): Promise<StoredSearchChapter | null> {
  const raw = await bookStorage(id).readSearch(index);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredSearchChapter>;
    if (parsed.version !== version || typeof parsed.plain !== "string") return null;
    if (!Array.isArray(parsed.blocks)) return null;
    const blocks: StoredSearchChapter["blocks"] = [];
    for (const block of parsed.blocks) {
      if (
        !block ||
        typeof block.id !== "string" ||
        typeof block.start !== "number" ||
        typeof block.end !== "number"
      ) {
        return null;
      }
      blocks.push({ id: block.id, start: block.start, end: block.end });
    }
    return { version: parsed.version, plain: parsed.plain, blocks };
  } catch {
    return null;
  }
}

export async function saveSearchCache(
  id: string,
  index: number,
  record: StoredSearchChapter,
): Promise<void> {
  await bookStorage(id).writeSearch(index, JSON.stringify(record));
}

async function ensureImages(
  id: string,
  keys: Iterable<string>,
  info: Record<string, BookImageInfo>,
): Promise<void> {
  const dir = bookStorage(id).dir;
  if (!dir || !nativeEpubAvailable()) return;
  const source = `${dir}/source.epub`;
  if (!(await exists(source).catch(() => false))) return;
  const missing: { key: string; path: string }[] = [];
  for (const key of keys) {
    const path = info[key]?.path;
    if (!path) continue;
    if (await exists(`${dir}/img/${key}`).catch(() => false)) continue;
    missing.push({ key, path });
  }
  if (missing.length === 0) return;
  await extractEpubImages(source, `${dir}/img`, missing);
}

async function readImageBytes(id: string, key: string, mime: string): Promise<Uint8Array | null> {
  const storage = bookStorage(id);
  const bytes = await storage.readBytes("img", key, mime);
  if (bytes) return bytes;
  if (!storage.dir) return null;
  await ensureImages(id, [key], open.get(id)?.images ?? {}).catch(() => {});
  return storage.readBytes("img", key, mime);
}

export async function exportBookContent(id: string): Promise<BookContent | null> {
  const book = await loadBook(id);
  if (!book) return null;

  const chapters: BookContent["chapters"] = [];
  for (let index = 0; index < book.chapters.length; index++) {
    const info = book.chapters[index];
    const css = await readChapterCss(id, index);
    chapters.push({
      title: info.title,
      ...(info.src ? { src: info.src } : {}),
      html: await readRawChapter(id, index),
      ...(css ? { css } : {}),
    });
  }

  const fonts: BookFont[] = [];
  for (const font of book.fonts ?? []) {
    const bytes = await loadFontBytes(id, font.key);
    if (bytes) fonts.push({ ...font, data: bytes });
  }
  const images: BookImage[] = [];
  let cover: BookImage | undefined;
  for (const [key, info] of Object.entries(book.images)) {
    const bytes = await readImageBytes(id, key, info.mime);
    if (!bytes) continue;
    const image: BookImage = {
      key,
      mime: info.mime,
      ...(info.width ? { width: info.width } : {}),
      ...(info.height ? { height: info.height } : {}),
      data: bytes,
    };
    images.push(image);
    if (book.cover?.key === key) {
      cover = { ...image, mime: book.cover.mime };
    }
  }
  if (book.cover && !cover) {
    const bytes = await readImageBytes(id, book.cover.key, book.cover.mime);
    if (bytes) {
      cover = { key: book.cover.key, mime: book.cover.mime, data: bytes };
      if (!images.some((image) => image.key === cover!.key)) images.push(cover);
    }
  }

  return {
    title: book.title,
    author: book.author,
    format: book.format,
    chapters,
    toc: book.toc,
    images,
    ...(fonts.length > 0 ? { fonts } : {}),
    ...(cover ? { cover } : {}),
  };
}

export async function readCoverBytes(
  id: string,
): Promise<{ mime: string; bytes: Uint8Array } | null> {
  await loadBook(id).catch(() => null);
  const book = open.get(id);
  if (book?.cover) {
    const bytes = await readImageBytes(id, book.cover.key, book.cover.mime);
    if (bytes) return { mime: book.cover.mime, bytes };
  }
  const cached = await Storage.getItem(COVER_CACHE_PREFIX + id);
  if (cached?.startsWith("data:")) {
    const comma = cached.indexOf(",");
    const semi = cached.indexOf(";");
    const mime = semi > 5 && semi < comma ? cached.slice(5, semi) : "image/jpeg";
    const bytes = bytesFromDataUrl(cached);
    if (bytes) return { mime, bytes };
  }
  return null;
}

export async function saveCachedCover(id: string, mime: string, bytes: Uint8Array): Promise<void> {
  await Storage.setItem(COVER_CACHE_PREFIX + id, dataUrlOf(mime, bytes));
}

export interface BookMetadataEdit {
  title: string;
  author: string;
  cover?: { mime: string; bytes: Uint8Array } | null;
}

export interface BookMetadataResult {
  title: string;
  author: string;
  cover?: BookCover | null;
  online?: OnlineBookRef;
}

export async function updateBookMetadata(
  id: string,
  edit: BookMetadataEdit,
): Promise<BookMetadataResult> {
  await loadBook(id).catch(() => null);
  const book = open.get(id);
  const result: BookMetadataResult = { title: edit.title, author: edit.author };

  if (edit.cover === null) {
    result.cover = null;
    await Storage.removeItem(COVER_CACHE_PREFIX + id).catch(() => {});
    if (book) delete book.cover;
  } else if (edit.cover) {
    const key = `cover-${Date.now().toString(36)}`;
    const cover: BookCover = { key, mime: edit.cover.mime };
    result.cover = cover;
    cacheImage(`${id}:${key}`, dataUrlOf(edit.cover.mime, edit.cover.bytes));
    await saveCachedCover(id, edit.cover.mime, edit.cover.bytes);
    await bookStorage(id).writeBytes("img", key, edit.cover.bytes, edit.cover.mime);
    if (book) {
      book.images[key] = { mime: edit.cover.mime };
      book.cover = cover;
    }
  }

  if (book) {
    book.title = edit.title;
    book.author = edit.author;
    if (edit.cover !== undefined && book.online?.coverUrl) {
      const { coverUrl: _drop, ...rest } = book.online;
      book.online = rest;
      result.online = rest;
    }
    await bookStorage(id).writeMeta(JSON.stringify(storedMetaOfBook(book)));
  }

  return result;
}

export async function loadFontBytes(id: string, key: string): Promise<Uint8Array | null> {
  const book = open.get(id) ?? (await loadBook(id));
  const font = book?.fonts?.find((item) => item.key === key);
  if (font && font.data.length > 0) return font.data;
  return bookStorage(id).readBytes("font", key, font?.mime ?? "font/ttf");
}

async function readImage(id: string, key: string, mime: string): Promise<string> {
  const bytes = await readImageBytes(id, key, mime);
  return bytes ? dataUrlOf(mime, bytes) : "";
}

export async function loadShelfView(): Promise<ShelfView> {
  const raw = await Storage.getItem(SHELF_VIEW_KEY);
  if (!raw) return { ...DEFAULT_SHELF_VIEW };
  try {
    const parsed = JSON.parse(raw) as Partial<ShelfView>;
    const layout = parsed.layout === "list" ? "list" : "grid";
    const sort =
      parsed.sort === "title" || parsed.sort === "author" || parsed.sort === "manual"
        ? parsed.sort
        : "recent";
    return { layout, sort };
  } catch {
    return { ...DEFAULT_SHELF_VIEW };
  }
}

export async function saveShelfView(view: ShelfView): Promise<void> {
  await Storage.setItem(SHELF_VIEW_KEY, JSON.stringify(view));
}

export async function loadSettings(): Promise<ReaderSettings> {
  const raw = await Storage.getItem(SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    return normalizeSettings(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export async function saveSettings(settings: ReaderSettings): Promise<void> {
  await Storage.setItem(SETTINGS_KEY, JSON.stringify(settings));
}

export async function loadProgress(id: string): Promise<ReadingProgress | null> {
  const raw = await Storage.getItem(PROGRESS_PREFIX + id);
  if (!raw) return null;
  try {
    return parseReadingProgress(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function saveProgress(id: string, progress: ReadingProgress): Promise<void> {
  await Storage.setItem(PROGRESS_PREFIX + id, JSON.stringify(progress));
}

function formatOf(name: string): BookFormat | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".epub")) return "epub";
  if (lower.endsWith(".txt")) return "txt";
  return null;
}

function titleOf(name: string): string {
  const file = name.split("/").pop() ?? name;
  const dot = file.lastIndexOf(".");
  return (dot > 0 ? file.slice(0, dot) : file).trim() || "未命名";
}

function newId(): string {
  return `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export async function saveOnlineBook(input: {
  name: string;
  author: string;
  online: OnlineBookRef;
  chapters: { title: string; url: string }[];
  cover?: { mime: string; bytes: Uint8Array };
}): Promise<BookMeta> {
  const id = newId();
  const storage = bookStorage(id);
  let cover: BookCover | undefined;
  if (input.cover) {
    const key = `cover-${Date.now().toString(36)}`;
    cover = { key, mime: input.cover.mime };
    await storage.writeBytes("img", key, input.cover.bytes, input.cover.mime);
  }
  const metaJson = encodeStoredMeta({
    title: input.name,
    author: input.author,
    format: "txt",
    toc: input.chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
    chapters: input.chapters.map((chapter) => ({ title: chapter.title, src: chapter.url })),
    images: cover ? [{ key: cover.key, mime: cover.mime }] : [],
    ...(cover ? { cover } : {}),
    online: input.online,
  });
  await storage.writeMeta(metaJson);
  open.delete(id);
  const online: OnlineBookRef = {
    ...input.online,
    ...(input.chapters.length > 0
      ? {
          chapters: input.chapters.map((chapter) => ({
            title: chapter.title,
            url: chapter.url,
          })),
        }
      : {}),
  };
  return {
    id,
    title: input.name,
    author: input.author,
    format: "txt",
    chapters: input.chapters.length,
    addedAt: Date.now(),
    openedAt: 0,
    percent: 0,
    local: true,
    cloud: false,
    ...(cover ? { cover } : {}),
    online,
  };
}

export async function ensureOnlineBook(book: BookMeta): Promise<BookMeta> {
  const online = book.online;
  if (!online) return book;
  const existing = await loadBook(book.id).catch(() => null);
  if (existing) return { ...book, local: true };
  const chapters = (online.chapters ?? []).map((chapter, index) => ({
    title: chapter.title || "未命名章节",
    src: chapter.url || `#${index}`,
  }));
  const metaJson = encodeStoredMeta({
    title: book.title,
    author: book.author,
    format: book.format,
    toc: chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
    chapters,
    images: book.cover ? [{ key: book.cover.key, mime: book.cover.mime }] : [],
    ...(book.cover ? { cover: book.cover } : {}),
    online,
  });
  await bookStorage(book.id).writeMeta(metaJson);
  open.delete(book.id);
  return { ...book, local: true };
}

export class DuplicateBookError extends Error {
  book: BookMeta;
  contentHash: string;
  constructor(book: BookMeta, contentHash: string) {
    super(`《${book.title}》已经在书架里了`);
    this.name = "DuplicateBookError";
    this.book = book;
    this.contentHash = contentHash;
  }
}

export async function importBook(
  name: string,
  bytes: Uint8Array,
  existingBooks: BookMeta[] = [],
  options?: { title?: string; author?: string },
): Promise<BookMeta> {
  const format = formatOf(name);
  if (!format) throw new Error("只支持 EPUB 和 TXT 文件");
  const fallbackTitle = titleOf(name);

  let content: BookContent;
  if (format === "epub") {
    content = await parseEpub(bytes, fallbackTitle);
  } else {
    const decoded = decodeBytes(bytes);
    content = parseTxt(decoded.text, fallbackTitle);
  }

  if (content.chapters.length === 0) throw new Error("这本书里没有能读的内容");
  if (!content.title.trim()) content.title = fallbackTitle;
  if (options?.title?.trim()) content.title = options.title.trim();
  if (options?.author !== undefined) content.author = options.author.trim();

  const contentHash = await sha256Hex(packBook(content));
  const sourceHash = await sha256Hex(bytes);
  const existing = findDuplicateBook(existingBooks, {
    title: content.title,
    author: content.author,
    contentHash,
    sourceHash,
  });
  if (existing) throw new DuplicateBookError(existing, contentHash);

  const id = newId();
  await saveBook(id, content);

  return {
    id,
    title: content.title,
    author: content.author,
    format,
    chapters: content.chapters.length,
    addedAt: Date.now(),
    openedAt: 0,
    percent: 0,
    local: true,
    cloud: false,
    contentHash,
    sourceHash,
    ...(content.cover ? { cover: { key: content.cover.key, mime: content.cover.mime } } : {}),
  };
}

export async function importBookPath(
  name: string,
  path: string,
  existingBooks: BookMeta[] = [],
  options?: { title?: string; author?: string },
): Promise<BookMeta> {
  const format = formatOf(name);
  if (!format) throw new Error("只支持 EPUB 和 TXT 文件");
  const fallbackTitle = titleOf(name);

  if (format === "epub" && process.dataDir && nativeEpubAvailable()) {
    const id = newId();
    const storage = bookStorage(id);
    if (!storage.dir) throw new Error("没有可用的数据目录");
    const dir = storage.dir;
    try {
      const prepared = await importEpubFiles(path, dir, fallbackTitle);
      let title = prepared.title.trim() || fallbackTitle;
      let author = prepared.author;
      if (options?.title?.trim()) title = options.title.trim();
      if (options?.author !== undefined) author = options.author.trim();
      const contentHash = prepared.sourceHash;
      const sourceHash = prepared.sourceHash;
      const existing = findDuplicateBook(existingBooks, {
        title,
        author,
        contentHash,
        sourceHash,
      });
      if (existing) throw new DuplicateBookError(existing, contentHash);

      const metaJson = encodeStoredMeta({
        title,
        author,
        format: "epub",
        toc: prepared.toc,
        chapters: prepared.chapters,
        images: prepared.images,
        fonts: prepared.fonts,
        ...(prepared.cover ? { cover: prepared.cover } : {}),
      });
      await bookStorage(id).writeMeta(metaJson);
      open.delete(id);
      return {
        id,
        title,
        author,
        format: "epub",
        chapters: prepared.chapters.length,
        addedAt: Date.now(),
        openedAt: 0,
        percent: 0,
        local: true,
        cloud: false,
        contentHash,
        sourceHash,
        ...(prepared.cover ? { cover: prepared.cover } : {}),
      };
    } catch (error) {
      await storage.removeContent(undefined).catch(() => {});
      throw error;
    }
  }

  const bytes = await readFile(path);
  return importBook(name, bytes, existingBooks, options);
}

export async function importBookFile(
  name: string,
  file: File,
  existingBooks: BookMeta[] = [],
  options?: { title?: string; author?: string },
): Promise<BookMeta> {
  const format = formatOf(name);
  if (format === "epub" && process.dataDir && nativeEpubAvailable()) {
    const temp = `${process.dataDir}/.import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.epub`;
    try {
      const chunkSize = 1024 * 1024;
      let first = true;
      for (let offset = 0; offset < file.size; offset += chunkSize) {
        const slice = file.slice(offset, Math.min(offset + chunkSize, file.size));
        const bytes = new Uint8Array(await slice.arrayBuffer());
        if (first) {
          QuireEpub.writeBytes(temp, bytes);
          first = false;
        } else {
          QuireEpub.appendBytes(temp, bytes);
        }
      }
      if (first) QuireEpub.writeBytes(temp, new Uint8Array(0));
      return await importBookPath(name, temp, existingBooks, options);
    } finally {
      QuireEpub.removeFile(temp);
    }
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return importBook(name, bytes, existingBooks, options);
}
