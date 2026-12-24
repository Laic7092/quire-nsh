import { Storage } from "nsh";
import { QuireContent } from "quire-content";
import { bookDir, bookStorage, coverCacheBase, readCoverThumb, removeCoverThumb, storageRoot, writeCoverThumb } from "./bookStorage";
import { fromBase64, toBase64 } from "./text";
import {
  encodeStoredMeta,
  parseBookMeta,
  parseReadingProgress,
  parseStoredMeta,
} from "./bookModel";
import { findDuplicateBook } from "./dedupe";
import { clearAnnotations } from "./annotations";
import { normalizeSettings } from "./settings";
import { fetchOnlineChapterHtml } from "./legado/search";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHELF_VIEW,
  type BookCover,
  type BookFormat,
  type BookMeta,
  type BookText,
  type ChapterPayload,
  type OnlineBookRef,
  type ReaderSettings,
  type ReadingProgress,
  type ShelfView,
} from "./types";

const INDEX_KEY = "quire.index";
const SETTINGS_KEY = "quire.settings";
const SHELF_VIEW_KEY = "quire.shelf.view";
const PROGRESS_PREFIX = "quire.progress.";

const open = new Map<string, BookText>();
const onlineChapters = new Map<string, string>();
const ONLINE_CACHE_LIMIT = 6;

function rememberOnline(key: string, html: string): void {
  if (onlineChapters.has(key)) onlineChapters.delete(key);
  onlineChapters.set(key, html);
  while (onlineChapters.size > ONLINE_CACHE_LIMIT) {
    const oldest = onlineChapters.keys().next().value;
    if (oldest === undefined) break;
    onlineChapters.delete(oldest);
  }
}

export function onlineChapterHtml(id: string, index: number): string | null {
  return onlineChapters.get(`${id}:${index}`) ?? null;
}

function clearOnlineCache(id: string): void {
  for (const key of Array.from(onlineChapters.keys())) {
    if (key.startsWith(`${id}:`)) onlineChapters.delete(key);
  }
}

function dataUrlOf(mime: string, bytes: Uint8Array): string {
  return `data:${mime};base64,${toBase64(bytes)}`;
}

function bookAvailable(): boolean {
  return storageRoot() !== null;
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
  const book = open.get(id) ?? (await loadBook(id).catch(() => null));
  if (book?.cover) {
    const cached = readCoverThumb(id, book.cover.mime);
    if (cached && cached.length > 0) return dataUrlOf(book.cover.mime, cached);
    const dir = bookDir(id);
    const base = coverCacheBase(id);
    if (dir && base && bookAvailable()) {
      try {
        const chosen = QuireContent.refreshCoverThumb(dir, base);
        if (chosen && chosen !== book.cover.mime) {
          const metaRaw = await bookStorage(id).readMeta();
          if (metaRaw) {
            const parsed = JSON.parse(metaRaw) as Record<string, unknown>;
            if (parsed.cover && typeof parsed.cover === "object") {
              parsed.cover = { ...(parsed.cover as Record<string, unknown>), mime: chosen };
              await bookStorage(id).writeMeta(JSON.stringify(parsed));
            }
          }
          book.cover = { ...book.cover, mime: chosen };
        }
        const generated = readCoverThumb(id, book.cover.mime);
        if (generated && generated.length > 0) return dataUrlOf(book.cover.mime, generated);
      } catch {
      }
    }
  }
  if (book?.online?.coverUrl) return book.online.coverUrl;
  return null;
}

async function loadOnlineChapter(id: string, book: BookText, index: number): Promise<string> {
  const online = book.online;
  const info = book.chapters[index];
  if (!online || !info?.src) return "";
  const key = `${id}:${index}`;
  const cached = onlineChapters.get(key);
  if (cached !== undefined) {
    return QuireContent.normalizeChapterHtml(cached, info.src, "{}");
  }
  try {
    const html = await fetchOnlineChapterHtml(
      online,
      book.title,
      book.author,
      index,
      info.title,
      info.src,
    );
    rememberOnline(key, html);
    return QuireContent.normalizeChapterHtml(html, info.src, "{}");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return `<p>章节加载失败：${message.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</p>`;
  }
}

export async function loadChapter(id: string, index: number): Promise<ChapterPayload> {
  const book = open.get(id) ?? (await loadBook(id));
  if (book?.online && !bookStorage(id).dir) {
    return { html: await loadOnlineChapter(id, book, index) };
  }
  if (book?.online) {
    const online = await loadOnlineChapter(id, book, index);
    if (online) return { html: online };
  }
  const dir = bookDir(id);
  if (!dir || !bookAvailable()) return { html: "" };
  try {
    const raw = QuireContent.readChapter(dir, index);
    const parsed = JSON.parse(raw) as { html?: string; css?: string | null };
    if (book) void QuireContent.prefetch(dir, index, book.chapters.length);
    return {
      html: parsed.html ?? "",
      ...(typeof parsed.css === "string" && parsed.css ? { css: parsed.css } : {}),
    };
  } catch {
    return { html: "" };
  }
}

async function removeContentFiles(id: string): Promise<void> {
  await bookStorage(id).removeContent();
  open.delete(id);
  clearOnlineCache(id);
}

export async function deleteContent(id: string): Promise<void> {
  await loadBook(id).catch(() => null);
  const book = open.get(id);
  await removeContentFiles(id);
  removeCoverThumb(id, book?.cover?.mime);
  await Storage.removeItem(PROGRESS_PREFIX + id);
  await clearAnnotations(id);
}

export async function releaseContent(id: string): Promise<void> {
  await removeContentFiles(id);
}

export async function loadFontBytes(id: string, key: string): Promise<Uint8Array | null> {
  const dir = bookDir(id);
  if (!dir || !bookAvailable()) return null;
  try {
    return QuireContent.readFont(dir, key);
  } catch {
    return null;
  }
}

export async function readCoverBytes(
  id: string,
): Promise<{ mime: string; bytes: Uint8Array } | null> {
  const book = await loadBook(id).catch(() => null);
  if (book?.cover) {
    const bytes = readCoverThumb(id, book.cover.mime);
    if (bytes && bytes.length > 0) return { mime: book.cover.mime, bytes };
    const dir = bookDir(id);
    const base = coverCacheBase(id);
    if (dir && base && bookAvailable()) {
      try {
        const raw = QuireContent.readCover(dir, base);
        const parsed = JSON.parse(raw) as { mime?: string; dataUrl?: string };
        if (parsed.mime && parsed.dataUrl) {
          const comma = parsed.dataUrl.indexOf(",");
          if (comma >= 0) {
            return { mime: parsed.mime, bytes: fromBase64(parsed.dataUrl.slice(comma + 1)) };
          }
        }
      } catch {
      }
    }
  }
  return null;
}

export async function saveCachedCover(id: string, mime: string, bytes: Uint8Array): Promise<void> {
  writeCoverThumb(id, mime, bytes);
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
  const storage = bookStorage(id);
  const metaRaw = await storage.readMeta().catch(() => null);
  const metaObj = metaRaw ? (JSON.parse(metaRaw) as Record<string, unknown>) : null;
  const result: BookMetadataResult = { title: edit.title, author: edit.author };

  if (edit.cover === null) {
    result.cover = null;
    removeCoverThumb(id);
    if (book) delete book.cover;
    if (metaObj) delete metaObj.cover;
  } else if (edit.cover) {
    const key = `cover-${Date.now().toString(36)}`;
    let mime = edit.cover.mime;
    const base = coverCacheBase(id);
    if (base && bookAvailable()) {
      try {
        mime = QuireContent.saveCoverThumb(base, edit.cover.mime, edit.cover.bytes) || mime;
      } catch {
        writeCoverThumb(id, mime, edit.cover.bytes);
      }
    } else {
      writeCoverThumb(id, mime, edit.cover.bytes);
    }
    const previous = book?.cover?.mime ?? (metaObj?.cover as { mime?: string } | undefined)?.mime;
    if (previous && previous !== mime) removeCoverThumb(id, previous);
    const cover: BookCover = { key, mime };
    result.cover = cover;
    if (metaObj) metaObj.cover = { key, mime };
    if (book) {
      book.images[key] = { mime };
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
  }
  if (metaObj) {
    metaObj.title = edit.title;
    metaObj.author = edit.author;
    if (edit.cover !== undefined && metaObj.online && typeof metaObj.online === "object") {
      const online = { ...(metaObj.online as Record<string, unknown>) };
      delete online.coverUrl;
      metaObj.online = online;
    }
    await storage.writeMeta(JSON.stringify(metaObj));
  }

  return result;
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
    let mime = input.cover.mime;
    const base = coverCacheBase(id);
    if (base && bookAvailable()) {
      try {
        mime = QuireContent.saveCoverThumb(base, input.cover.mime, input.cover.bytes) || mime;
      } catch {
        writeCoverThumb(id, mime, input.cover.bytes);
      }
    } else {
      writeCoverThumb(id, mime, input.cover.bytes);
    }
    cover = { key, mime };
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
  if (!bookAvailable()) throw new Error("当前平台不支持导入书籍");
  const temp = `${storageRoot()}/.import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${format}`;
  try {
    QuireContent.writeBytes(temp, bytes);
    return await importBookPath(name, temp, existingBooks, options);
  } finally {
    QuireContent.removeFile(temp);
  }
}

export async function importBookPath(
  name: string,
  path: string,
  existingBooks: BookMeta[] = [],
  options?: { title?: string; author?: string },
): Promise<BookMeta> {
  const format = formatOf(name);
  if (!format) throw new Error("只支持 EPUB 和 TXT 文件");
  if (!bookAvailable()) throw new Error("当前平台不支持导入书籍");
  const fallbackTitle = titleOf(name);

  const sourceHash = QuireContent.sha256File(path);
  const existingSource = findDuplicateBook(existingBooks, {
    title: fallbackTitle,
    author: "",
    sourceHash,
  });
  if (existingSource) throw new DuplicateBookError(existingSource, sourceHash);

  const id = newId();
  const storage = bookStorage(id);
  if (!storage.dir) throw new Error("没有可用的数据目录");
  const base = coverCacheBase(id);
  if (!base) throw new Error("没有可用的封面缓存目录");
  const optionsJson = JSON.stringify({
    ...(options?.title !== undefined ? { title: options.title } : {}),
    ...(options?.author !== undefined ? { author: options.author } : {}),
  });

  try {
    const metaJson = QuireContent.importBook(
      storage.dir,
      path,
      format,
      fallbackTitle,
      optionsJson,
      base,
    );
    const parsed = JSON.parse(metaJson) as {
      title?: string;
      author?: string;
      sourceHash?: string;
      contentHash?: string;
      cover?: BookCover;
      chapters?: unknown[];
    };
    const title = (parsed.title ?? fallbackTitle).trim() || fallbackTitle;
    const author = parsed.author ?? "";
    const contentHash = parsed.contentHash ?? parsed.sourceHash ?? sourceHash;
    const existing = findDuplicateBook(existingBooks, {
      title,
      author,
      contentHash,
      sourceHash,
    });
    if (existing) throw new DuplicateBookError(existing, contentHash);
    open.delete(id);

    return {
      id,
      title,
      author,
      format,
      chapters: parsed.chapters?.length ?? 0,
      addedAt: Date.now(),
      openedAt: 0,
      percent: 0,
      local: true,
      cloud: false,
      contentHash,
      sourceHash: parsed.sourceHash ?? sourceHash,
      ...(parsed.cover ? { cover: parsed.cover } : {}),
    };
  } catch (error) {
    await storage.removeContent().catch(() => {});
    removeCoverThumb(id);
    throw error;
  }
}

export async function importBookFile(
  name: string,
  file: File,
  existingBooks: BookMeta[] = [],
  options?: { title?: string; author?: string },
): Promise<BookMeta> {
  const format = formatOf(name);
  if (!format) throw new Error("只支持 EPUB 和 TXT 文件");
  if (!bookAvailable()) throw new Error("当前平台不支持导入书籍");
  const temp = `${storageRoot()}/.import-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}.${format}`;
  try {
    const chunkSize = 1024 * 1024;
    let first = true;
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const slice = file.slice(offset, Math.min(offset + chunkSize, file.size));
      const chunk = new Uint8Array(await slice.arrayBuffer());
      if (first) {
        QuireContent.writeBytes(temp, chunk);
        first = false;
      } else {
        QuireContent.appendBytes(temp, chunk);
      }
    }
    if (first) QuireContent.writeBytes(temp, new Uint8Array(0));
    return await importBookPath(name, temp, existingBooks, options);
  } finally {
    QuireContent.removeFile(temp);
  }
}
