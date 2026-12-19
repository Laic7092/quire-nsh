// The shelf's persistence: the books' index and reading positions in the
// app's key-value storage, and a book's content as a small meta file, one
// file per chapter, and each image once. Opening a book reads its meta and
// the chapters the reader shows, never all of it.

import { colorScheme, Storage } from "nsh";
import { mkdir, readFile, readdir, rmdir, unlink, writeFile } from "fs/promises";
import { parseEpub } from "./epub";
import { decodeBytes, fromBase64, toBase64 } from "./text";
import { sha256Hex } from "./hash";
import { packBook } from "./pack";
import { findDuplicateBook } from "./dedupe";
import { parseTxt } from "./txt";
import { fetchOnlineChapterHtml } from "./legado/search";
import {
  DEFAULT_SETTINGS,
  DEFAULT_SHELF_VIEW,
  type BookContent,
  type BookCover,
  type BookFont,
  type BookFormat,
  type BookImage,
  type BookMeta,
  type BookText,
  type PageAnimation,
  type ReaderMode,
  type ReaderSettings,
  type ReaderTheme,
  type ReadingProgress,
  type OnlineBookRef,
  type ShelfView,
} from "./types";

const INDEX_KEY = "quire.index";
const SETTINGS_KEY = "quire.settings";
const SHELF_VIEW_KEY = "quire.shelf.view";
const BOOK_PREFIX = "quire.book.";
const PROGRESS_PREFIX = "quire.progress.";
const COVER_CACHE_PREFIX = "quire.cover.";

interface StoredImage {
  key: string;
  mime: string;
}

interface StoredFont {
  key: string;
  mime: string;
  family: string;
  weight: string;
  style: string;
}

interface StoredMeta {
  title: string;
  author: string;
  format: BookFormat;
  toc: BookText["toc"];
  chapters: { title: string; src?: string }[];
  images?: StoredImage[];
  fonts?: StoredFont[];
  cover?: StoredImage;
  online?: OnlineBookRef;
}

/** One chapter's derived search text, cached beside a book's content files. */
export interface StoredSearchChapter {
  version: number;
  plain: string;
  blocks: { id: string; start: number; end: number }[];
}

/** The books opened this session, by id, and the old ones still in one JSON. */
const open = new Map<string, BookText>();
const legacy = new Map<string, BookContent>();
const images = new Map<string, string>();

function bookDir(id: string): string | null {
  const dir = process.dataDir;
  return dir ? `${dir}/books/${id}` : null;
}

function legacyPath(id: string): string | null {
  const dir = process.dataDir;
  return dir ? `${dir}/books/${id}.json` : null;
}

function contentKey(id: string, part: string): string {
  return `${BOOK_PREFIX}${id}.${part}`;
}

async function tryReadFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

async function removeDir(path: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(path);
  } catch {
    return;
  }
  for (const name of names) {
    const full = `${path}/${name}`;
    try {
      await readdir(full);
      await removeDir(full);
    } catch {
      await unlink(full).catch(() => {});
    }
  }
  await rmdir(path).catch(() => {});
}

export async function loadLibrary(): Promise<BookMeta[]> {
  const raw = await Storage.getItem(INDEX_KEY);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((book): book is BookMeta => {
      const item = book as Partial<BookMeta> | null;
      return typeof item?.id === "string" && typeof item.title === "string";
    });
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

/** Writes a parsed book: its meta last, so a half-written one is not opened. */
export async function saveBook(id: string, content: BookContent): Promise<void> {
  const meta: StoredMeta = {
    title: content.title,
    author: content.author,
    format: content.format,
    toc: content.toc,
    chapters: content.chapters.map((chapter) => ({ title: chapter.title, src: chapter.src })),
    images: (content.images ?? []).map((image) => ({ key: image.key, mime: image.mime })),
    ...(content.fonts && content.fonts.length > 0
      ? {
          fonts: content.fonts.map((font) => ({
            key: font.key,
            mime: font.mime,
            family: font.family,
            weight: font.weight,
            style: font.style,
          })),
        }
      : {}),
  };
  if (content.cover) meta.cover = { key: content.cover.key, mime: content.cover.mime };
  const metaJson = JSON.stringify(meta);
  const dir = bookDir(id);

  if (dir) {
    await mkdir(`${dir}/img`, { recursive: true });
    if (content.fonts && content.fonts.length > 0) await mkdir(`${dir}/font`, { recursive: true });
    await writeInBatches(content.chapters, (chapter, index) =>
      writeFile(`${dir}/${index}.html`, chapter.html),
    );
    await writeInBatches(content.images ?? [], (image) =>
      writeFile(`${dir}/img/${image.key}`, image.data),
    );
    await writeInBatches(content.fonts ?? [], (font) =>
      writeFile(`${dir}/font/${font.key}`, font.data),
    );
    await writeFile(`${dir}/meta.json`, metaJson);
    return;
  }

  const written: string[] = [];
  try {
    await writeInBatches(content.chapters, async (chapter, index) => {
      const key = contentKey(id, `ch.${index}`);
      await Storage.setItem(key, chapter.html);
      written.push(key);
    });
    await writeInBatches(content.images ?? [], async (image) => {
      const key = contentKey(id, `img.${image.key}`);
      await Storage.setItem(key, `data:${image.mime};base64,${toBase64(image.data)}`);
      written.push(key);
    });
    await writeInBatches(content.fonts ?? [], async (font) => {
      const key = contentKey(id, `font.${font.key}`);
      await Storage.setItem(key, `data:${font.mime};base64,${toBase64(font.data)}`);
      written.push(key);
    });
    await Storage.setItem(contentKey(id, "meta"), metaJson);
  } catch (error) {
    for (const key of written) await Storage.removeItem(key).catch(() => {});
    throw error;
  }
}

/** A book's meta, and the old single-JSON layout read as one. */
export async function loadBook(id: string): Promise<BookText | null> {
  const cached = open.get(id);
  if (cached) return cached;

  let metaRaw: string | null = null;
  const dir = bookDir(id);
  if (dir) metaRaw = await tryReadFile(`${dir}/meta.json`);
  if (metaRaw === null) metaRaw = await Storage.getItem(contentKey(id, "meta"));
  if (metaRaw !== null) {
    const book = parseBookText(metaRaw);
    if (book) {
      open.set(id, book);
      return book;
    }
  }

  let legacyRaw: string | null = null;
  const oldPath = legacyPath(id);
  if (oldPath) legacyRaw = await tryReadFile(oldPath);
  if (legacyRaw === null) legacyRaw = await Storage.getItem(BOOK_PREFIX + id);
  if (legacyRaw === null) return null;
  const content = parseContent(legacyRaw);
  if (!content) return null;

  legacy.set(id, content);
  const book: BookText = {
    title: content.title,
    author: content.author,
    format: content.format,
    chapters: content.chapters.map(({ title, src }) => ({ title, src })),
    toc: content.toc,
    imageTypes: {},
    ...(content.fonts && content.fonts.length > 0 ? { fonts: content.fonts } : {}),
  };
  open.set(id, book);
  return book;
}

/** A book's cover as a data URL, or null when it has none. */
export async function loadCover(id: string): Promise<string | null> {
  const book = open.get(id) ?? (await loadBook(id));
  if (book?.cover) {
    const cacheKey = `${id}:${book.cover.key}`;
    let url = images.get(cacheKey);
    if (url === undefined) {
      url = await readImage(id, book.cover.key, book.cover.mime);
      images.set(cacheKey, url);
    }
    if (url) return url;
  }
  if (book?.online?.coverUrl) return book.online.coverUrl;
  // A cloud book has no content here yet: its cover came down on its own.
  return (await Storage.getItem(COVER_CACHE_PREFIX + id)) || null;
}

async function writeRawChapter(id: string, index: number, html: string): Promise<void> {
  const dir = bookDir(id);
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(`${dir}/${index}.html`, html);
    return;
  }
  await Storage.setItem(contentKey(id, `ch.${index}`), html);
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

/** One chapter's HTML, with its images as data URLs. */
export async function loadChapter(id: string, index: number): Promise<string> {
  const old = legacy.get(id);
  if (old) return old.chapters[index]?.html ?? "";

  const book = open.get(id) ?? (await loadBook(id));
  const dir = bookDir(id);
  let html: string | null = null;
  if (dir) html = await tryReadFile(`${dir}/${index}.html`);
  if (html === null) html = await Storage.getItem(contentKey(id, `ch.${index}`));
  if ((html === null || html.length === 0) && book?.online) {
    html = await loadOnlineChapter(id, book, index);
  }
  if (html === null) return "";

  return resolveImages(id, html, book?.imageTypes ?? {});
}

async function removeContentFiles(id: string, book: BookText | undefined): Promise<void> {
  const dir = bookDir(id);
  if (dir) {
    await removeDir(dir);
    const oldPath = legacyPath(id);
    if (oldPath) await unlink(oldPath).catch(() => {});
  }

  for (let i = 0; i < (book?.chapters.length ?? 0); i++) {
    await Storage.removeItem(contentKey(id, `ch.${i}`));
  }
  for (const key of Object.keys(book?.imageTypes ?? {})) {
    await Storage.removeItem(contentKey(id, `img.${key}`));
  }
  for (const font of book?.fonts ?? []) {
    await Storage.removeItem(contentKey(id, `font.${font.key}`));
  }
  await Storage.removeItem(contentKey(id, "meta"));
  await Storage.removeItem(BOOK_PREFIX + id);

  open.delete(id);
  legacy.delete(id);
  for (const key of Array.from(images.keys())) {
    if (key.startsWith(`${id}:`)) images.delete(key);
  }
}

export async function deleteContent(id: string): Promise<void> {
  await loadBook(id).catch(() => null);
  await removeContentFiles(id, open.get(id));
  await Storage.removeItem(PROGRESS_PREFIX + id);
  await Storage.removeItem(COVER_CACHE_PREFIX + id);
  await Storage.removeItem("quire.annotations." + id);
}

/** Removes the book's files from this device, keeping progress and cover. */
export async function releaseContent(id: string): Promise<void> {
  const cover = await readCoverBytes(id).catch(() => null);
  if (cover) await saveCachedCover(id, cover.mime, cover.bytes);
  await loadBook(id).catch(() => null);
  await removeContentFiles(id, open.get(id));
}

function parseBookText(raw: string): BookText | null {
  try {
    const parsed = JSON.parse(raw) as Partial<StoredMeta>;
    if (!parsed || !Array.isArray(parsed.chapters) || parsed.chapters.length === 0) return null;
    const imageTypes: Record<string, string> = {};
    for (const image of parsed.images ?? []) {
      if (image && typeof image.key === "string") imageTypes[image.key] = image.mime ?? "image/jpeg";
    }
    const fonts: BookFont[] = [];
    for (const font of parsed.fonts ?? []) {
      if (font && typeof font.key === "string" && typeof font.family === "string") {
        fonts.push({
          key: font.key,
          mime: font.mime ?? "font/ttf",
          family: font.family,
          weight: font.weight ?? "normal",
          style: font.style ?? "normal",
          data: new Uint8Array(0),
        });
      }
    }
    const cover = coverOf(parsed.cover);
    return {
      title: String(parsed.title ?? ""),
      author: String(parsed.author ?? ""),
      format: parsed.format === "epub" ? "epub" : "txt",
      chapters: parsed.chapters.map((chapter) => ({
        title: String(chapter?.title ?? ""),
        ...(chapter?.src ? { src: chapter.src } : {}),
      })),
      toc: Array.isArray(parsed.toc) ? parsed.toc : [],
      imageTypes,
      ...(fonts.length > 0 ? { fonts } : {}),
      ...(cover ? { cover } : {}),
      ...(parsed.online ? { online: parsed.online } : {}),
    };
  } catch {
    return null;
  }
}

function coverOf(value: StoredImage | undefined): BookCover | null {
  if (!value || typeof value.key !== "string" || typeof value.mime !== "string") return null;
  return { key: value.key, mime: value.mime };
}

/** The old layout: one JSON with every chapter and every image inlined. */
function parseContent(raw: string): BookContent | null {
  try {
    const parsed = JSON.parse(raw) as BookContent;
    if (!parsed || !Array.isArray(parsed.chapters) || parsed.chapters.length === 0) return null;
    if (!Array.isArray(parsed.toc)) parsed.toc = [];
    return parsed;
  } catch {
    return null;
  }
}

/** Replaces `quire-img:<key>` with the image's data URL, each image read once. */
async function resolveImages(
  id: string,
  html: string,
  types: Record<string, string>,
): Promise<string> {
  if (!html.includes("quire-img:")) return html;
  const keys = new Set<string>();
  for (const match of html.matchAll(/quire-img:([^"'\s>]+)/g)) keys.add(match[1]);
  for (const key of keys) {
    const cacheKey = `${id}:${key}`;
    let url = images.get(cacheKey);
    if (url === undefined) {
      url = await readImage(id, key, types[key] ?? "image/jpeg");
      images.set(cacheKey, url);
    }
    html = html.split(`quire-img:${key}`).join(url);
  }
  return html;
}

/** A chapter's original HTML, without resolving images or fetching online chapters. */
export async function readRawChapter(id: string, index: number): Promise<string> {
  const old = legacy.get(id);
  if (old) return old.chapters[index]?.html ?? "";
  const dir = bookDir(id);
  if (dir) {
    const html = await tryReadFile(`${dir}/${index}.html`);
    if (html !== null) return html;
  }
  return (await Storage.getItem(contentKey(id, `ch.${index}`))) ?? "";
}

function searchCachePath(id: string, index: number): string | null {
  const dir = bookDir(id);
  return dir ? `${dir}/search/${index}.json` : null;
}

/** Reads a chapter's derived search cache from the book's data directory. */
export async function loadSearchCache(
  id: string,
  index: number,
  version: number,
): Promise<StoredSearchChapter | null> {
  const path = searchCachePath(id, index);
  if (!path) return null;
  const raw = await tryReadFile(path);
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

/** Saves a chapter's derived search cache; failure is harmless. */
export async function saveSearchCache(
  id: string,
  index: number,
  record: StoredSearchChapter,
): Promise<void> {
  const path = searchCachePath(id, index);
  if (!path) return;
  try {
    await mkdir(`${bookDir(id)}/search`, { recursive: true });
    await writeFile(path, JSON.stringify(record));
  } catch {
    // The cache is only an optimization: a full disk or read-only data dir
    // must never break searching.
  }
}

async function readImageBytes(id: string, key: string, mime: string): Promise<Uint8Array | null> {
  const old = legacy.get(id);
  if (old) {
    const image = old.images?.find((item) => item.key === key);
    if (image) return image.data;
    if (old.cover?.key === key) return old.cover.data;
    return null;
  }
  const dir = bookDir(id);
  if (dir) {
    try {
      return await readFile(`${dir}/img/${key}`);
    } catch {
      // fall back to the key-value copy
    }
  }
  const stored = await Storage.getItem(contentKey(id, `img.${key}`));
  if (!stored) return null;
  const comma = stored.indexOf(",");
  const encoded = stored.startsWith("data:") && comma >= 0 ? stored.slice(comma + 1) : stored;
  try {
    return fromBase64(encoded);
  } catch {
    return null;
  }
}

/** The whole book as one value, for syncing it as a single content pack. */
export async function exportBookContent(id: string): Promise<BookContent | null> {
  const book = await loadBook(id);
  if (!book) return null;
  const old = legacy.get(id);
  if (old) {
    return {
      ...old,
      chapters: old.chapters.map((chapter) => ({ ...chapter })),
      toc: [...(old.toc ?? [])],
      ...(old.images ? { images: old.images.map((image) => ({ ...image })) } : {}),
      ...(old.cover ? { cover: { ...old.cover } } : {}),
    };
  }

  const chapters: BookContent["chapters"] = [];
  for (let index = 0; index < book.chapters.length; index++) {
    const info = book.chapters[index];
    chapters.push({
      title: info.title,
      ...(info.src ? { src: info.src } : {}),
      html: await readRawChapter(id, index),
    });
  }

  const fonts: BookFont[] = [];
  for (const font of book.fonts ?? []) {
    const bytes = await loadFontBytes(id, font.key);
    if (bytes) fonts.push({ ...font, data: bytes });
  }
  const images: BookImage[] = [];
  let cover: BookImage | undefined;
  for (const [key, mime] of Object.entries(book.imageTypes)) {
    const bytes = await readImageBytes(id, key, mime);
    if (!bytes) continue;
    const image: BookImage = { key, mime, data: bytes };
    images.push(image);
    if (book.cover?.key === key) cover = { key, mime: book.cover.mime, data: bytes };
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

/** A local book's cover bytes, for uploading beside the catalog. */
export async function readCoverBytes(
  id: string,
): Promise<{ mime: string; bytes: Uint8Array } | null> {
  await loadBook(id).catch(() => null);
  const old = legacy.get(id);
  if (old?.cover) return { mime: old.cover.mime, bytes: old.cover.data };
  const book = open.get(id);
  if (book?.cover) {
    const bytes = await readImageBytes(id, book.cover.key, book.cover.mime);
    if (bytes) return { mime: book.cover.mime, bytes };
  }
  // A cloud-only book may have a cover edited here, kept only in the cache.
  const cached = await Storage.getItem(COVER_CACHE_PREFIX + id);
  if (cached?.startsWith("data:")) {
    const comma = cached.indexOf(",");
    const semi = cached.indexOf(";");
    if (comma > 0) {
      const mime = semi > 5 && semi < comma ? cached.slice(5, semi) : "image/jpeg";
      try {
        return { mime, bytes: fromBase64(cached.slice(comma + 1)) };
      } catch {
        // malformed cache
      }
    }
  }
  return null;
}

/** Keeps a cloud book's cover on this device until its content is downloaded. */
export async function saveCachedCover(id: string, mime: string, bytes: Uint8Array): Promise<void> {
  await Storage.setItem(COVER_CACHE_PREFIX + id, `data:${mime};base64,${toBase64(bytes)}`);
}

export interface BookMetadataEdit {
  title: string;
  author: string;
  /** New cover bytes, null to remove the cover, absent to keep it. */
  cover?: { mime: string; bytes: Uint8Array } | null;
}

export interface BookMetadataResult {
  title: string;
  author: string;
  /** Absent when unchanged, null when removed, otherwise the cover to show. */
  cover?: BookCover | null;
  /** Updated online reference when editing the cover cleared its remote URL. */
  online?: OnlineBookRef;
}

/** Updates a book's title, author and cover in both the shelf-facing meta and the content meta. */
export async function updateBookMetadata(
  id: string,
  edit: BookMetadataEdit,
): Promise<BookMetadataResult> {
  await loadBook(id).catch(() => null);
  const book = open.get(id);
  const old = legacy.get(id);
  const dir = bookDir(id);
  const result: BookMetadataResult = { title: edit.title, author: edit.author };

  if (edit.cover === null) {
    result.cover = null;
    await Storage.removeItem(COVER_CACHE_PREFIX + id).catch(() => {});
    if (book) delete book.cover;
    if (old) delete old.cover;
  } else if (edit.cover) {
    const key = `cover-${Date.now().toString(36)}`;
    const cover: BookCover = { key, mime: edit.cover.mime };
    result.cover = cover;
    const dataUrl = `data:${edit.cover.mime};base64,${toBase64(edit.cover.bytes)}`;
    images.set(`${id}:${key}`, dataUrl);
    await saveCachedCover(id, edit.cover.mime, edit.cover.bytes);
    if (dir) {
      await mkdir(`${dir}/img`, { recursive: true });
      await writeFile(`${dir}/img/${key}`, edit.cover.bytes);
    } else {
      await Storage.setItem(contentKey(id, `img.${key}`), dataUrl);
    }
    if (book) {
      book.imageTypes[key] = edit.cover.mime;
      book.cover = cover;
    }
    if (old) {
      old.images = old.images ?? [];
      old.images.push({ key, mime: edit.cover.mime, data: edit.cover.bytes });
      old.cover = { key, mime: edit.cover.mime, data: edit.cover.bytes };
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
    const meta: StoredMeta = {
      title: book.title,
      author: book.author,
      format: book.format,
      toc: book.toc,
      chapters: book.chapters.map((chapter) => ({
        title: chapter.title,
        ...(chapter.src ? { src: chapter.src } : {}),
      })),
      images: Object.entries(book.imageTypes).map(([key, mime]) => ({ key, mime })),
      ...(book.fonts && book.fonts.length > 0
        ? {
            fonts: book.fonts.map((font) => ({
              key: font.key,
              mime: font.mime,
              family: font.family,
              weight: font.weight,
              style: font.style,
            })),
          }
        : {}),
      ...(book.cover ? { cover: { key: book.cover.key, mime: book.cover.mime } } : {}),
      ...(book.online ? { online: book.online } : {}),
    };
    const metaJson = JSON.stringify(meta);
    if (dir) {
      await mkdir(dir, { recursive: true });
      await writeFile(`${dir}/meta.json`, metaJson);
    } else {
      await Storage.setItem(contentKey(id, "meta"), metaJson);
    }
  }

  if (old) {
    old.title = edit.title;
    old.author = edit.author;
    const legacyJson = JSON.stringify(old);
    const oldPath = legacyPath(id);
    if (oldPath) await writeFile(oldPath, legacyJson);
    else await Storage.setItem(BOOK_PREFIX + id, legacyJson);
  }

  return result;
}

/** Reads an embedded font's bytes for registerFont(). */
export async function loadFontBytes(id: string, key: string): Promise<Uint8Array | null> {
  const book = open.get(id) ?? (await loadBook(id));
  const font = book?.fonts?.find((item) => item.key === key);
  if (font && font.data.length > 0) return font.data;
  const legacyBook = legacy.get(id);
  if (legacyBook?.fonts) {
    const found = legacyBook.fonts.find((item) => item.key === key);
    if (found) return found.data;
  }
  const dir = bookDir(id);
  if (dir) {
    try {
      return await readFile(`${dir}/font/${key}`);
    } catch {
      // fall back to the key-value copy
    }
  }
  const stored = await Storage.getItem(contentKey(id, `font.${key}`));
  if (!stored) return null;
  const comma = stored.indexOf(",");
  const encoded = stored.startsWith("data:") && comma >= 0 ? stored.slice(comma + 1) : stored;
  try {
    return fromBase64(encoded);
  } catch {
    return null;
  }
}

async function readImage(id: string, key: string, mime: string): Promise<string> {
  const dir = bookDir(id);
  if (dir) {
    try {
      const bytes = await readFile(`${dir}/img/${key}`);
      return `data:${mime};base64,${toBase64(bytes)}`;
    } catch {
      return "";
    }
  }
  return (await Storage.getItem(contentKey(id, `img.${key}`))) ?? "";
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
  // A phone in dark mode should open a book that belongs to it, not a white
  // page; the reader keeps the choice from then on.
  if (!raw) {
    return { ...DEFAULT_SETTINGS, theme: colorScheme() === "dark" ? "dark" : "light" };
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
    const theme: ReaderTheme =
      parsed.theme === "sepia" || parsed.theme === "dark" || parsed.theme === "light"
        ? parsed.theme
        : DEFAULT_SETTINGS.theme;
    const fontSize =
      typeof parsed.fontSize === "number"
        ? Math.min(30, Math.max(12, parsed.fontSize))
        : DEFAULT_SETTINGS.fontSize;
    const lineHeight =
      typeof parsed.lineHeight === "number"
        ? Math.min(2.4, Math.max(1.2, parsed.lineHeight))
        : DEFAULT_SETTINGS.lineHeight;
    const pageMargin =
      typeof parsed.pageMargin === "number" && Number.isFinite(parsed.pageMargin)
        ? Math.min(48, Math.max(8, Math.round(parsed.pageMargin)))
        : DEFAULT_SETTINGS.pageMargin;
    const paragraphSpacing =
      typeof parsed.paragraphSpacing === "number" && Number.isFinite(parsed.paragraphSpacing)
        ? Math.min(3, Math.max(0, parsed.paragraphSpacing))
        : DEFAULT_SETTINGS.paragraphSpacing;
    const mode: ReaderMode =
      parsed.mode === "paged" || parsed.mode === "scroll" ? parsed.mode : DEFAULT_SETTINGS.mode;
    const pageAnimation: PageAnimation =
      parsed.pageAnimation === "slide" || parsed.pageAnimation === "fade"
        ? parsed.pageAnimation
        : DEFAULT_SETTINGS.pageAnimation;
    const fontFamily =
      parsed.fontFamily === "serif" || parsed.fontFamily === "sans-serif" || parsed.fontFamily === "book"
        ? parsed.fontFamily
        : DEFAULT_SETTINGS.fontFamily;
    return { fontSize, lineHeight, pageMargin, paragraphSpacing, theme, mode, pageAnimation, fontFamily };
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
    const parsed = JSON.parse(raw) as Partial<ReadingProgress>;
    if (typeof parsed.chapter !== "number") return null;
    return {
      chapter: Math.max(0, Math.floor(parsed.chapter)),
      fraction: Math.min(1, Math.max(0, parsed.fraction ?? 0)),
      percent: Math.min(100, Math.max(0, parsed.percent ?? 0)),
      updatedAt: parsed.updatedAt ?? 0,
    };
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

/** Stores an online book's metadata and table of contents; chapters load on demand. */
export async function saveOnlineBook(input: {
  name: string;
  author: string;
  online: OnlineBookRef;
  chapters: { title: string; url: string }[];
}): Promise<BookMeta> {
  const id = newId();
  const meta: StoredMeta = {
    title: input.name,
    author: input.author,
    format: "txt",
    toc: input.chapters.map((chapter, index) => ({ title: chapter.title, chapter: index })),
    chapters: input.chapters.map((chapter) => ({ title: chapter.title, src: chapter.url })),
    online: input.online,
  };
  const metaJson = JSON.stringify(meta);
  const dir = bookDir(id);
  if (dir) {
    await mkdir(dir, { recursive: true });
    await writeFile(`${dir}/meta.json`, metaJson);
  } else {
    await Storage.setItem(contentKey(id, "meta"), metaJson);
  }
  open.delete(id);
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
    online: input.online,
  };
}

/** Parses a picked file and stores it, giving back what the shelf shows of it. */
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
